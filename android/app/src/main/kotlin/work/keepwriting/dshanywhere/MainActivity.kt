package work.keepwriting.dshanywhere

import android.os.Bundle
import android.webkit.CookieManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.compose.ui.graphics.toArgb
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import work.keepwriting.core.PhonePrefs
import work.keepwriting.dshanywhere.ui.theme.AppTheme
import work.keepwriting.dshanywhere.ui.theme.deepSeekPalette
import work.keepwriting.dshanywhere.ui.theme.teamColorScheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier

/**
 * 入口 Activity：按配置状态路由——无有效配置进首次设置页，有效配置进原生骨架（dsbot-native-shell）。
 * 返回键优先级：骨架内导航后退 > 设置页返回骨架 > 系统默认（退出）。
 */
class MainActivity : ComponentActivity() {
    private enum class Screen { FirstRun, Main, Settings }

    private lateinit var graph: AppGraph

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // 进程内单例：Activity 重建复用在役代理桥与更新状态。
        graph = AppGraph.get(applicationContext)
        // 冷启动即视为回到前台（background-sync）：在途的后台同步据此让出，由前台连接接管；加载只执行一次
        graph.appForeground = true
        graph.ensureLoaded()
        // 隧道按需启动（未配置时不触碰 tsnet；已连接时幂等直返）——
        // 重启后凭持久状态自动重连（tunnel-reconnect-after-restart）。
        graph.tunnel.ensureUp()
        // 启动后静默检查更新（每进程一次，失败不打扰；android-self-update）。
        graph.updates.checkOnStartup()
        // 通知点击冷启动路径：消费 INSTALL_READY action（通知 → 点击 → 调起安装器）。
        // 只在首次创建时消费：界面重建（savedInstanceState 非空）与从最近任务重新进入
        // （启动意图仍是 INSTALL_READY）都不得再次调起安装器或授权页。
        if (savedInstanceState == null &&
            (intent.flags and android.content.Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) == 0
        ) {
            handleInstallReady(intent)
        }
        setContent {
            // 手机本机外观与语言（dsbot-phone-prefs）：明暗配色（Android 12+ 动态配色）与按语言本地化的资源
            val phone = graph.phone
            val dark = PhonePrefs.isDark(phone.appearance, androidx.compose.foundation.isSystemInDarkTheme())
            val baseContext = androidx.compose.ui.platform.LocalContext.current
            // 团队偏好（dsbot-prefs-theme）：有团队主题时配色取主题与强调色，明暗仍按本机外观；
            // 自定义主题（dsbot043-appearance）按 prefs.themes 的明暗两套呈现；
            // 未连接统一 DeepSeek 品牌主题（unconnected-theme），不再走系统动态配色/Material 默认色
            val team = graph.teamPrefs
            val scheme = when {
                team != null -> teamColorScheme(work.keepwriting.core.TeamPrefs.palette(team, dark, graph.userThemes), dark)
                else -> teamColorScheme(deepSeekPalette(dark), dark)
            }
            // 系统栏跟随应用外观（而非主题父类或系统）：图标明暗随之切换，否则浅色页上白图标、深色页上黑图标不可读；
            // Android 15 以下不强制沉浸，栏底色同步为界面底色（15+ 栏透明、这两项设置无效）
            val barColor = scheme.background.toArgb()
            androidx.compose.runtime.SideEffect {
                if (android.os.Build.VERSION.SDK_INT < android.os.Build.VERSION_CODES.VANILLA_ICE_CREAM) {
                    @Suppress("DEPRECATION")
                    window.statusBarColor = barColor
                    @Suppress("DEPRECATION")
                    window.navigationBarColor = barColor
                }
                androidx.core.view.WindowCompat.getInsetsController(window, window.decorView).apply {
                    isAppearanceLightStatusBars = !dark
                    isAppearanceLightNavigationBars = !dark
                }
            }
            val lang = phone.lang
            val localized = remember(lang, baseContext) { localizedContext(baseContext, lang) }
            androidx.compose.runtime.CompositionLocalProvider(androidx.compose.ui.platform.LocalContext provides localized) {
            AppTheme(colorScheme = scheme, dark = dark) {
                // 聊天布局、动画与 Enter 行为按团队偏好（dsbot-prefs-theme）；未连接时为缺省
                androidx.compose.runtime.CompositionLocalProvider(LocalTeamPrefs provides (team ?: work.keepwriting.core.TeamPrefs.DEFAULT)) {
                Surface(modifier = Modifier.fillMaxSize()) {
                    var screen by remember {
                        mutableStateOf(
                            when {
                                graph.configState != AppGraph.ConfigState.Ready -> Screen.FirstRun
                                // 绑定途中界面被重建：回到设置页，由它接着显示绑定进度
                                graph.homeBinding.busy -> Screen.Settings
                                else -> Screen.Main
                            },
                        )
                    }
                    when (screen) {
                        Screen.FirstRun -> FirstRunScreen(graph, onComplete = { screen = Screen.Main })
                        else -> Box(modifier = Modifier.fillMaxSize()) {
                            // 外壳单实例、设置期间保持组合（叠加而非替换）：返回栈与连接
                            // 状态在设置期间保留，返回即回原骨架页面（settings-entry-reachable）。
                            NativeShell(
                                graph,
                                covered = screen == Screen.Settings,
                                onOpenSettings = { screen = Screen.Settings },
                                onNeedSetup = { screen = Screen.FirstRun },
                            )
                            if (screen == Screen.Settings) {
                                SettingsScreen(
                                    graph,
                                    onSaved = {
                                        // 保存成功：requestReload 重读磁盘并递增 reloadTick，
                                        // 外壳的 LaunchedEffect(reloadTick) 驱动重新走连接流程。
                                        graph.requestReload()
                                        screen = Screen.Main
                                    },
                                    onCancelled = { screen = Screen.Main },
                                )
                            }
                        }
                    }
                    BackHandler(enabled = screen == Screen.Settings) { screen = Screen.Main }
                }
                }
            }
            }
        }
    }

    /** 按界面语言覆盖资源（values / values-en）的 Context：其余行为仍委托给 Activity。 */
    private fun localizedContext(base: android.content.Context, lang: work.keepwriting.core.ChatBars.Lang): android.content.Context {
        val config = android.content.res.Configuration(base.resources.configuration)
        config.setLocale(if (lang == work.keepwriting.core.ChatBars.Lang.EN) java.util.Locale.ENGLISH else java.util.Locale.SIMPLIFIED_CHINESE)
        val res = base.createConfigurationContext(config).resources
        return object : android.content.ContextWrapper(base) {
            override fun getResources(): android.content.res.Resources = res
        }
    }

    override fun onStart() {
        super.onStart()
        graph.activity = this
        graph.updates.appInForeground = true
        // 后台同步（background-sync）：前台期间由前台连接负责同步；保证周期任务已登记，并在进程内监听网络可用
        graph.appForeground = true
        SyncScheduler.ensureScheduled(applicationContext)
        SyncScheduler.ensureNetworkCallback(applicationContext)
    }

    override fun onStop() {
        super.onStop()
        if (graph.activity === this) graph.activity = null
        graph.updates.appInForeground = false
        graph.updates.onLeftForeground()
        // 退到后台（background-sync）：预先登记一次带联网约束的即时同步——进程被杀后联网恢复仍可由系统唤醒
        graph.appForeground = false
        graph.enqueueBackgroundSyncNow()
        CookieManager.getInstance().flush()
        // 离开 App：之后回来时清理本 App 复制的设备码与登录链接（dsbot-connectors-mail）
        SensitiveClipboard.onLeave()
    }

    override fun onNewIntent(intent: android.content.Intent) {
        super.onNewIntent(intent)
        handleInstallReady(intent)
    }

    override fun onResume() {
        super.onResume()
        graph.phone.refreshLang() // 跟随系统时，系统语言可能在后台被改
        // 启动与回到前台不跳转任何权限页：「安装未知应用」只在调起安装器时按需引导，
        // 从授权页返回后由更新管理器决定是否调起（未授权不再跳转）；通知权限在设置页
        // 点击下载时至多请求一次。
        graph.updates.onResumed()
    }

    /** 窗口取得焦点：离开过 App 后回来时，清掉本 App 复制、仍留在剪贴板的设备码与登录链接（dsbot-connectors-mail）。
     * 须在取得焦点后读剪贴板：ON_RESUME 时尚无焦点，Android 10+ 会拒绝访问。 */
    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) SensitiveClipboard.onFocus(this)
    }

    override fun onPause() {
        super.onPause()
        // 会话 cookie 持久化双保险：进入后台即落盘，强杀后 cookie 仍在
        // （另一处在 NativeSession 建会话成功后的原子写）。
        CookieManager.getInstance().flush()
    }

    private fun handleInstallReady(intent: android.content.Intent?) {
        if (intent?.action == UpdateManager.ACTION_INSTALL_READY) {
            graph.updates.promptInstall()
        }
    }
}
