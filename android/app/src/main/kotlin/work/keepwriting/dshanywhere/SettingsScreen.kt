package work.keepwriting.dshanywhere

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.ui.semantics.Role
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import work.keepwriting.core.HarnessUrl
import work.keepwriting.core.SetupCheck
import work.keepwriting.core.TunnelStateMachine

/**
 * 设置页：查看与修改 harness URL。实时校验（非法禁用保存并显示原因）；「保存」先做与
 * 首次设置页相同的连通验证（android-setup-verify：tailnet 地址要求隧道已连接、地址
 * 可达），失败在地址下显示原因且不保存；通过才保存、返回主页面并把原始地址交给主页面
 * 加载一次；取消或返回不修改配置。下方为 Tailscale 卡片与应用更新卡片。
 */
@Composable
fun SettingsScreen(graph: AppGraph, onSaved: () -> Unit, onCancelled: () -> Unit) {
    // 绑定家里电脑（phone-home-access）叠在设置页上；绑定途中界面重建后接着显示
    var binding by remember { mutableStateOf(graph.homeBinding.busy) }
    if (binding) {
        HomeBindScreen(graph, onDone = { binding = false; onCancelled() }, onClose = { binding = false })
        return
    }
    val bound = graph.homeBound
    var input by remember(bound) { mutableStateOf(graph.cleanUrl.orEmpty()) }
    var saveError by remember { mutableStateOf(false) }
    var verifying by remember { mutableStateOf(false) }
    var stage by remember { mutableStateOf<SetupCheck.Stage?>(null) }
    var failure by remember { mutableStateOf<SetupCheck.Result?>(null) }
    val errorCategory = remember(input) { HarnessUrl.errorCategory(input) }
    val inputPresent = input.isNotBlank()
    val tunnel = graph.tunnel
    val scope = rememberCoroutineScope()

    // App 打开设置页时按需启动隧道（未配置时不触碰 tsnet）。
    LaunchedEffect(Unit) { tunnel.ensureUp() }

    Surface(modifier = Modifier.fillMaxSize()) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                // 设置页内容（地址 + Tailscale + 诊断 + 更新）在小屏/弹键盘时超过一屏，
                // 必须可滚动，否则底部内容（应用更新等）永远看不到。
                .verticalScroll(rememberScrollState())
                .padding(24.dp),
            verticalArrangement = Arrangement.Center,
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            // 页级返回：与系统返回键同语义（onCancelled），设置页覆盖整个外壳时
            // 手势导航之外也要有可见的退出口。
            Row(
                modifier = Modifier.fillMaxWidth().widthIn(max = 480.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                TextButton(onClick = onCancelled) { Text(stringResource(R.string.back)) }
            }
            Text(stringResource(R.string.settings_title), style = MaterialTheme.typography.headlineMedium)
            // 页头统一：标题字阶与子页 PageHeader 一致（android-settings-polish）
            Spacer(Modifier.height(24.dp))
            Column(modifier = Modifier.fillMaxWidth().widthIn(max = 480.dp)) { HomeCard(graph, onBind = { binding = true }) }
            if (!bound) {
            OutlinedTextField(
                value = input,
                onValueChange = {
                    input = it
                    saveError = false
                    failure = null
                },
                label = { Text(stringResource(R.string.settings_url_label)) },
                isError = (inputPresent && errorCategory != null) || (failure != null && failure !is SetupCheck.Result.Ok),
                enabled = !verifying,
                modifier = Modifier
                    .fillMaxWidth()
                    .widthIn(max = 480.dp),
                singleLine = true,
            )
            if (inputPresent && errorCategory != null) {
                Spacer(Modifier.height(4.dp))
                Text(
                    stringResource(categoryMessage(errorCategory)),
                    color = MaterialTheme.colorScheme.error,
                    style = MaterialTheme.typography.bodySmall,
                )
            }
            Column(modifier = Modifier.fillMaxWidth().widthIn(max = 480.dp)) {
                when (val f = failure) {
                    SetupCheck.Result.MissingKey -> ErrorLine(stringResource(R.string.settings_verify_missing_tunnel))
                    is SetupCheck.Result.TunnelFailed ->
                        ErrorLine(stringResource(R.string.settings_verify_tunnel_failed, tunnelStateText(f.state)))
                    is SetupCheck.Result.Unreachable -> {
                        ErrorLine(stringResource(reasonMessage(f.reason)))
                        ErrorLine(stringResource(verifyHint(input)))
                    }
                    else -> {}
                }
            }
            Spacer(Modifier.height(16.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                OutlinedButton(onClick = onCancelled) {
                    Text(stringResource(R.string.settings_cancel))
                }
                Button(
                    onClick = {
                        // 同一帧内连点：重组禁用按钮之前只受理第一次。
                        if (verifying) return@Button
                        failure = null
                        saveError = false
                        verifying = true
                        scope.launch {
                            // 设置页的地址区没有 key 输入：隧道由下方 Tailscale 卡片管理。
                            val result = withContext(Dispatchers.IO) { graph.verifySetup(input, "") { stage = it } }
                            verifying = false
                            stage = null
                            if (result is SetupCheck.Result.Ok) {
                                try {
                                    graph.save(input)
                                    onSaved()
                                } catch (_: Exception) {
                                    saveError = true
                                }
                            } else {
                                failure = result
                            }
                        }
                    },
                    enabled = errorCategory == null && inputPresent && !verifying,
                ) {
                    Text(stringResource(R.string.settings_save))
                }
            }
            if (verifying) {
                Spacer(Modifier.height(12.dp))
                VerifyProgress(stage)
            }
            if (saveError) {
                Spacer(Modifier.height(8.dp))
                Text(
                    stringResource(R.string.save_failed),
                    color = MaterialTheme.colorScheme.error,
                    style = MaterialTheme.typography.bodyMedium,
                )
            }
            Spacer(Modifier.height(32.dp))
            }
            TunnelCard(tunnel)
            Spacer(Modifier.height(24.dp))
            AppearanceCard(graph.phone)
            LanguageCard(graph.phone)
            NoticeBannerCard(graph.noticePrefs)
            if (!bound) DiagnosticsCard(graph.diagnostics)
            OfflineCacheCard(graph)
            if (bound) OldWayCard(graph) else UpdateSourceCard(graph.updates)
            Spacer(Modifier.height(24.dp))
            UpdateCard(graph.updates)
        }
    }
}

/** 绑定家里电脑后，原来手工填写的更新源与诊断地址折叠在这里：保留、可改，但在解除绑定之前不使用。 */
@Composable
private fun OldWayCard(graph: AppGraph) {
    var open by remember { mutableStateOf(false) }
    Column(modifier = Modifier.fillMaxWidth().widthIn(max = 480.dp).padding(top = 12.dp)) {
        work.keepwriting.dshanywhere.ui.components.SectionCard {
            work.keepwriting.dshanywhere.ui.components.SettingsRow(
                title = tr("旧的连接方式", "Old connection settings"),
                value = if (open) tr("收起", "Hide") else tr("展开", "Show"),
                hint = tr("已绑定家里电脑，这些设置暂不使用；解除绑定后恢复", "Not used while bound to your home computer. They apply again after unbinding"),
                valueWidth = 48.dp,
                onClick = { open = !open },
            )
        }
        if (open) {
            graph.savedOldUrl()?.let {
                Text(tr("原来的地址：$it", "Previous address: $it"), style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp))
            }
            Spacer(Modifier.height(12.dp))
            DiagnosticsCard(graph.diagnostics)
            Spacer(Modifier.height(12.dp))
            UpdateSourceCard(graph.updates)
        }
    }
}

/** 应用更新卡片：当前版本、检查更新、新版本下载与安装（android-self-update）。 */
@Composable
private fun UpdateCard(updates: UpdateManager) {
    val context = LocalContext.current
    // 通知权限（API 33+）：点击下载时至多请求一次，结果不影响下载（拒绝时设置页仍可手动安装）。
    val notificationPermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {}
    val pm = context.packageManager
    @Suppress("DEPRECATION")
    val currentVersion = try { pm.getPackageInfo(context.packageName, 0).versionName ?: "?" } catch (_: Exception) { "?" }
    Card(modifier = Modifier
        .fillMaxWidth()
        .widthIn(max = 480.dp)) {
        Column(modifier = Modifier.padding(16.dp)) {
            Text(stringResource(R.string.update_title), style = MaterialTheme.typography.titleMedium)
            Spacer(Modifier.height(4.dp))
            Text(
                stringResource(R.string.update_current_version, currentVersion),
                style = MaterialTheme.typography.bodySmall,
            )
            Spacer(Modifier.height(8.dp))
            when (updates.state) {
                UpdateManager.State.CHECKING -> Text(stringResource(R.string.update_check), style = MaterialTheme.typography.bodyMedium)
                UpdateManager.State.UP_TO_DATE -> Text(stringResource(R.string.update_up_to_date), style = MaterialTheme.typography.bodyMedium)
                UpdateManager.State.AVAILABLE -> {
                    Text(stringResource(R.string.update_available, updates.availableVersion ?: "?"), style = MaterialTheme.typography.bodyMedium)
                    Spacer(Modifier.height(8.dp))
                    Button(onClick = {
                        if (Build.VERSION.SDK_INT >= 33) {
                            val granted = ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) ==
                                PackageManager.PERMISSION_GRANTED
                            if (updates.claimNotificationPermissionRequest(granted)) {
                                notificationPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
                            }
                        }
                        updates.download()
                    }) { Text(stringResource(R.string.update_download)) }
                }
                UpdateManager.State.DOWNLOADING -> {
                    Text(
                        stringResource(R.string.update_downloading, (updates.downloadProgress * 100).toInt()),
                        style = MaterialTheme.typography.bodyMedium,
                    )
                    Spacer(Modifier.height(4.dp))
                    LinearProgressIndicator(
                        progress = { updates.downloadProgress },
                        modifier = Modifier.fillMaxWidth(),
                    )
                    if (updates.resumeRestart) {
                        Spacer(Modifier.height(4.dp))
                        Text(updateResumeRestartNotice(), style = MaterialTheme.typography.bodySmall)
                    }
                }
                UpdateManager.State.READY_TO_INSTALL -> Button(onClick = { updates.promptInstall() }) {
                    Text(stringResource(R.string.update_install))
                }
                UpdateManager.State.FAILED -> Text(
                    stringResource(R.string.update_failed) + tr("：", ": ") + updates.failureReason,
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.error,
                )
                UpdateManager.State.IDLE -> {}
            }
            Spacer(Modifier.height(8.dp))
            OutlinedButton(onClick = { updates.check() }, enabled = updates.state != UpdateManager.State.CHECKING) {
                Text(stringResource(R.string.update_check))
            }
        }
    }
}

/** 应用更新源卡片（自托管 latest.json 契约）：默认 GitHub；填自托管源后
 *  检查与下载都走该地址（tailnet 目标经内嵌隧道），GitHub 不可达的网络可用。 */
@Composable
private fun UpdateSourceCard(updates: UpdateManager) {
    var endpointInput by remember { mutableStateOf("") }
    var saveError by remember { mutableStateOf(false) }
    val inputValid = remember(endpointInput) {
        work.keepwriting.core.DiagEndpoint.validate(endpointInput) != null
    }
    Card(modifier = Modifier
        .fillMaxWidth()
        .widthIn(max = 480.dp)) {
        Column(modifier = Modifier.padding(16.dp)) {
            Text(stringResource(R.string.update_source_title), style = MaterialTheme.typography.titleMedium)
            Spacer(Modifier.height(4.dp))
            val configured = updates.updateSourceEndpoint
            if (configured == null) {
                Text(stringResource(R.string.update_source_unconfigured), style = MaterialTheme.typography.bodyMedium)
                Spacer(Modifier.height(8.dp))
                OutlinedTextField(
                    value = endpointInput,
                    onValueChange = {
                        endpointInput = it
                        saveError = false
                    },
                    label = { Text(stringResource(R.string.update_source_label)) },
                    isError = endpointInput.isNotBlank() && !inputValid,
                    modifier = Modifier.fillMaxWidth(),
                    singleLine = true,
                )
                if (endpointInput.isNotBlank() && !inputValid) {
                    Spacer(Modifier.height(4.dp))
                    Text(
                        stringResource(R.string.diag_endpoint_invalid),
                        color = MaterialTheme.colorScheme.error,
                        style = MaterialTheme.typography.bodySmall,
                    )
                }
                Spacer(Modifier.height(8.dp))
                Button(
                    onClick = {
                        if (updates.saveUpdateSource(endpointInput) == null) saveError = true
                        else endpointInput = ""
                    },
                    enabled = endpointInput.isNotBlank() && inputValid,
                ) { Text(stringResource(R.string.diag_save)) }
            } else {
                Text(configured, style = MaterialTheme.typography.bodySmall)
                Spacer(Modifier.height(8.dp))
                OutlinedButton(onClick = { updates.clearUpdateSource() }) {
                    Text(stringResource(R.string.diag_clear))
                }
            }
            if (saveError) {
                Spacer(Modifier.height(8.dp))
                Text(
                    stringResource(R.string.diag_save_failed),
                    color = MaterialTheme.colorScheme.error,
                    style = MaterialTheme.typography.bodySmall,
                )
            }
        }
    }
}

/** 外观（dsbot-phone-prefs）：跟随系统 / 浅色 / 深色，即时生效并本机保存。 */
@Composable
private fun AppearanceCard(phone: PhonePrefsStore) {
    ChoiceCard(
        title = tr("外观", "Appearance"),
        options = listOf(
            work.keepwriting.core.PhonePrefs.Appearance.SYSTEM to tr("跟随系统", "System default"),
            work.keepwriting.core.PhonePrefs.Appearance.LIGHT to tr("浅色", "Light"),
            work.keepwriting.core.PhonePrefs.Appearance.DARK to tr("深色", "Dark"),
        ),
        selected = phone.appearance,
        onSelect = { phone.chooseAppearance(it) },
    )
}

/** 语言（dsbot-phone-prefs）：跟随系统 / 简体中文 / English，即时生效并本机保存。 */
@Composable
private fun LanguageCard(phone: PhonePrefsStore) {
    ChoiceCard(
        title = tr("语言", "Language"),
        options = listOf(
            work.keepwriting.core.PhonePrefs.Language.SYSTEM to tr("跟随系统", "System default"),
            work.keepwriting.core.PhonePrefs.Language.ZH to "简体中文",
            work.keepwriting.core.PhonePrefs.Language.EN to "English",
        ),
        selected = phone.language,
        onSelect = { phone.chooseLanguage(it) },
    )
}

@Composable
private fun <T> ChoiceCard(title: String, options: List<Pair<T, String>>, selected: T, onSelect: (T) -> Unit) {
    // 设置族统一分组：标题在卡外（SectionTitle 同款字阶）、选项行收进共享 SectionCard（android-settings-polish）
    Column(modifier = Modifier.fillMaxWidth().padding(top = 12.dp)) {
        Text(title, style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary, modifier = Modifier.padding(horizontal = 4.dp))
        work.keepwriting.dshanywhere.ui.components.SectionCard {
            // 整行一个单选目标（读屏只读一次「单选按钮」），圆点本身不另设点击
            Column(modifier = Modifier.fillMaxWidth().selectableGroup()) {
                for ((value, label) in options) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier.fillMaxWidth().selectable(
                            selected = value == selected,
                            role = Role.RadioButton,
                            onClick = { onSelect(value) },
                        ).padding(horizontal = 12.dp, vertical = 14.dp),
                    ) {
                        androidx.compose.material3.RadioButton(selected = value == selected, onClick = null)
                        Text(label, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(start = 16.dp))
                    }
                }
            }
        }
    }
}

/** 「应用内提醒」开关（dsbot-notices-banner）：本机偏好，默认开，关闭后不再显示提醒横幅。 */
@Composable
private fun NoticeBannerCard(prefs: android.content.SharedPreferences) {
    var enabled by remember { mutableStateOf(prefs.getBoolean(NOTICE_BANNER_KEY, true)) }
    Card(modifier = Modifier.fillMaxWidth().padding(top = 16.dp)) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(16.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text(tr("应用内提醒", "In-app notices"), style = MaterialTheme.typography.titleMedium)
                Text(
                    tr("停在一个聊天时，其他 Bot 提问、审批、回复或完成任务会在顶部短暂提示", "While you are in one chat, briefly show at the top when other Bots ask, need approval, reply or finish a task"),
                    style = MaterialTheme.typography.bodySmall,
                )
            }
            androidx.compose.material3.Switch(
                checked = enabled,
                onCheckedChange = {
                    enabled = it
                    prefs.edit().putBoolean(NOTICE_BANNER_KEY, it).apply()
                },
            )
        }
    }
}

/** 诊断上报卡片（diagnostics-reporting）：默认未配置零行为；粘贴 pca https 端点开启，可清除。 */
@Composable
private fun DiagnosticsCard(diagnostics: DiagnosticsManager) {
    var endpointInput by remember { mutableStateOf("") }
    var saveError by remember { mutableStateOf(false) }
    val inputValid = remember(endpointInput) {
        work.keepwriting.core.DiagEndpoint.validate(endpointInput) != null
    }
    Card(modifier = Modifier
        .fillMaxWidth()
        .widthIn(max = 480.dp)) {
        Column(modifier = Modifier.padding(16.dp)) {
            Text(stringResource(R.string.diag_title), style = MaterialTheme.typography.titleMedium)
            Spacer(Modifier.height(4.dp))
            val configured = diagnostics.configured
            if (configured == null) {
                Text(stringResource(R.string.diag_state_unconfigured), style = MaterialTheme.typography.bodyMedium)
                Spacer(Modifier.height(8.dp))
                OutlinedTextField(
                    value = endpointInput,
                    onValueChange = {
                        endpointInput = it
                        saveError = false
                    },
                    label = { Text(stringResource(R.string.diag_endpoint_label)) },
                    isError = endpointInput.isNotBlank() && !inputValid,
                    modifier = Modifier.fillMaxWidth(),
                    singleLine = true,
                )
                if (endpointInput.isNotBlank() && !inputValid) {
                    Spacer(Modifier.height(4.dp))
                    Text(
                        stringResource(R.string.diag_endpoint_invalid),
                        color = MaterialTheme.colorScheme.error,
                        style = MaterialTheme.typography.bodySmall,
                    )
                }
                Spacer(Modifier.height(8.dp))
                Button(
                    onClick = {
                        if (diagnostics.saveEndpoint(endpointInput) == null) saveError = true
                        else endpointInput = ""
                    },
                    enabled = endpointInput.isNotBlank() && inputValid,
                ) { Text(stringResource(R.string.diag_save)) }
            } else {
                Text(configured, style = MaterialTheme.typography.bodySmall)
                Spacer(Modifier.height(8.dp))
                OutlinedButton(onClick = { diagnostics.clearEndpoint() }) {
                    Text(stringResource(R.string.diag_clear))
                }
            }
            if (saveError) {
                Spacer(Modifier.height(8.dp))
                Text(
                    stringResource(R.string.diag_save_failed),
                    color = MaterialTheme.colorScheme.error,
                    style = MaterialTheme.typography.bodySmall,
                )
            }
        }
    }
}

/** Tailscale 卡片：状态与节点名展示，未配置/需要key/失败时可粘贴 key 连接，可清除。 */
@Composable
private fun TunnelCard(tunnel: TunnelManager) {
    var keyInput by remember { mutableStateOf("") }
    val stateText = when (tunnel.state) {
        TunnelStateMachine.State.NOT_CONFIGURED -> stringResource(R.string.tunnel_state_not_configured)
        TunnelStateMachine.State.CONNECTING -> stringResource(R.string.tunnel_state_connecting)
        TunnelStateMachine.State.CONNECTED -> stringResource(R.string.tunnel_state_connected)
        TunnelStateMachine.State.NEEDS_KEY -> stringResource(R.string.tunnel_state_needs_key)
        TunnelStateMachine.State.FAILED -> stringResource(R.string.tunnel_state_failed)
    }
    Card(modifier = Modifier
        .fillMaxWidth()
        .widthIn(max = 480.dp)) {
        Column(modifier = Modifier.padding(16.dp)) {
            Text(stringResource(R.string.tunnel_title), style = MaterialTheme.typography.titleMedium)
            Spacer(Modifier.height(4.dp))
            Text(
                stringResource(R.string.tunnel_node_label, tunnel.nodeName),
                style = MaterialTheme.typography.bodySmall,
            )
            Spacer(Modifier.height(4.dp))
            Text(stateText, style = MaterialTheme.typography.bodyMedium)
            if (tunnel.state == TunnelStateMachine.State.FAILED && tunnel.failureReason.isNotEmpty()) {
                Text(
                    tunnel.failureReason,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.error,
                )
            }
            if (tunnel.state != TunnelStateMachine.State.CONNECTED) {
                Spacer(Modifier.height(8.dp))
                OutlinedTextField(
                    value = keyInput,
                    onValueChange = { keyInput = it },
                    label = { Text(stringResource(R.string.tunnel_key_hint)) },
                    // key 不回显（密码型），也不进任何日志。
                    visualTransformation = PasswordVisualTransformation(),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                    modifier = Modifier.fillMaxWidth(),
                    singleLine = true,
                )
                Spacer(Modifier.height(8.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    OutlinedButton(
                        onClick = { tunnel.clear(); keyInput = "" },
                        enabled = tunnel.state != TunnelStateMachine.State.NOT_CONFIGURED,
                    ) { Text(stringResource(R.string.tunnel_clear)) }
                    Button(
                        onClick = { tunnel.connectWithKey(keyInput); keyInput = "" },
                        enabled = keyInput.isNotBlank() && tunnel.state != TunnelStateMachine.State.CONNECTING,
                    ) { Text(stringResource(R.string.tunnel_connect)) }
                }
            } else {
                Spacer(Modifier.height(8.dp))
                OutlinedButton(onClick = { tunnel.clear() }) { Text(stringResource(R.string.tunnel_clear)) }
            }
        }
    }
}

/**
 * 离线缓存卡（offline-cache-manage）：占用文字 + 「清除缓存」。清除是破坏性的：先 AlertDialog 确认，
 * 说明只清缓存内容（地址、偏好与排队发送的消息不受影响）、离线查看中清除后要重新联网才能再看；
 * 确认后清库并 VACUUM（写线程）、通知在役连接收尾，占用随之刷新。
 * 卡内另显示离线附件与语音队列的占用并提供「清除附件与语音队列」（offline-media-outbox）：只删本源媒体排队行
 * （发送中的跳过）与暂存文件，不动文字队列、离线缓存、地址与偏好。
 */
@Composable
private fun OfflineCacheCard(graph: AppGraph) {
    var usage by remember { mutableStateOf<Long?>(null) }
    var confirming by remember { mutableStateOf(false) }
    var mediaUsage by remember { mutableStateOf<Long?>(null) }
    var confirmingMedia by remember { mutableStateOf(false) }
    // 打开设置页时读一次占用（文件大小读取在写线程，回调用写快照状态）
    LaunchedEffect(Unit) { graph.offlineCacheUsageBytes { usage = it } }
    LaunchedEffect(Unit) { graph.offlineMediaQueueUsageBytes { mediaUsage = it } }
    Column(modifier = Modifier.fillMaxWidth().padding(top = 12.dp)) {
        Text(
            tr("离线缓存", "Offline cache"),
            style = MaterialTheme.typography.labelLarge,
            color = MaterialTheme.colorScheme.primary,
            modifier = Modifier.padding(horizontal = 4.dp),
        )
        work.keepwriting.dshanywhere.ui.components.SectionCard {
            Column(modifier = Modifier.fillMaxWidth()) {
                work.keepwriting.dshanywhere.ui.components.SettingsRow(
                    title = tr("占用", "Usage"),
                    value = offlineCacheUsageText(usage),
                    hint = tr("聊天页、图片与附件和消息索引的本地缓存", "Local cache of chat pages, images and attachments, and the message index"),
                )
                // 离线附件与语音队列（offline-media-outbox）：与上面的离线缓存是两套占用，分别显示避免混淆
                work.keepwriting.dshanywhere.ui.components.SettingsRow(
                    title = tr("离线附件与语音队列", "Offline attachment and voice queue"),
                    value = offlineCacheUsageText(mediaUsage),
                    hint = tr("离线排队的附件与录音，联网发送后自动删除；上限 512MiB", "Attachments and recordings queued while offline; deleted automatically once sent. 512MiB limit"),
                )
                // 「移动网络预取媒体」（all-chat-offline-cache-and-prefetch）：默认关；聊天文字始终预取，不受此开关影响
                SwitchRow(
                    label = tr("移动网络预取媒体", "Prefetch media on mobile networks"),
                    hint = tr(
                        "关闭时，图片等媒体只在不限量网络（如 Wi-Fi）预取；聊天文字始终预取",
                        "When off, images and other media are prefetched only on unmetered networks such as Wi-Fi; chat text is always prefetched",
                    ),
                    on = graph.phone.prefetchMediaOnMobile,
                    enabled = true,
                    onChange = { graph.phone.choosePrefetchMediaOnMobile(it) },
                )
                Row(
                    modifier = Modifier.fillMaxWidth().padding(start = 12.dp, end = 12.dp, bottom = 10.dp),
                    horizontalArrangement = Arrangement.End,
                ) {
                    OutlinedButton(onClick = { confirmingMedia = true }, modifier = Modifier.padding(end = 8.dp)) {
                        Text(tr("清除附件与语音队列", "Clear attachment and voice queue"))
                    }
                    OutlinedButton(onClick = { confirming = true }) { Text(tr("清除缓存", "Clear cache")) }
                }
            }
        }
    }
    if (confirming) {
        AlertDialog(
            onDismissRequest = { confirming = false },
            title = { Text(tr("清除离线缓存？", "Clear offline cache?")) },
            text = {
                Text(
                    tr(
                        "将删除本机保存的全部离线内容（聊天页、图片与附件、消息索引）。地址、偏好与排队发送的消息不受影响。离线查看中清除后，需要重新联网才能再查看。",
                        "This deletes all offline content saved on this device (chat pages, images and attachments, and the message index). Your address, preferences and queued messages are kept. If cleared while offline, you must reconnect before offline content is available again.",
                    ),
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    confirming = false
                    usage = null
                    graph.clearOfflineCache()
                    // 清除排在写线程，随后的占用读取排在它后面，读到的是清空后的值
                    graph.offlineCacheUsageBytes { usage = it }
                }) { Text(tr("清除", "Clear"), color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = {
                TextButton(onClick = { confirming = false }) { Text(tr("取消", "Cancel")) }
            },
        )
    }
    if (confirmingMedia) {
        AlertDialog(
            onDismissRequest = { confirmingMedia = false },
            title = { Text(tr("清除附件与语音队列？", "Clear attachment and voice queue?")) },
            text = {
                Text(
                    tr(
                        "将删除本机离线排队的全部附件与录音（未发送的也删，正在发送的保留）。排队的文字消息、离线缓存、地址与偏好不受影响。",
                        "This deletes all attachments and recordings queued offline on this device (including unsent ones; items currently sending are kept). Queued text messages, the offline cache, your address and preferences are not affected.",
                    ),
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    confirmingMedia = false
                    mediaUsage = null
                    graph.clearOfflineMediaQueue()
                    // 清除排在写线程，随后的占用读取排在它后面，读到的是清空后的值
                    graph.offlineMediaQueueUsageBytes { mediaUsage = it }
                }) { Text(tr("清除", "Clear"), color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = {
                TextButton(onClick = { confirmingMedia = false }) { Text(tr("取消", "Cancel")) }
            },
        )
    }
}

/** 占用文字：B / KB / MB（一位小数）。 */
private fun offlineCacheUsageText(bytes: Long?): String {
    if (bytes == null) return tr("读取中…", "Calculating…")
    if (bytes <= 0L) return "0 B"
    val kb = bytes / 1024.0
    if (kb < 1.0) return "$bytes B"
    val mb = kb / 1024.0
    return if (mb < 1.0) {
        String.format(java.util.Locale.ROOT, "%.1f KB", kb)
    } else {
        String.format(java.util.Locale.ROOT, "%.1f MB", mb)
    }
}
