package work.keepwriting.dshanywhere

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import work.keepwriting.core.BotManage
import work.keepwriting.core.DsbotApi
import work.keepwriting.core.Json
import work.keepwriting.core.LocalAgents

/*
 * 本地 Agent（dsbot-local-agents）：检测到的 Agent CLI（刷新、登录命令）、自定义 ACP Agent（新增、修改、删除）与
 * 各 Agent 的可用模型。不在 state 中：列表经只读通道按需读取，增改删经写通道，成功后重读列表（同网页端）。
 */

private sealed interface LaLoad {
    data object Loading : LaLoad
    data class Ok(val view: LocalAgents.View) : LaLoad
    data class Failed(val text: String, val unsupported: Boolean) : LaLoad
}

private sealed interface LaModels {
    data object Loading : LaModels
    data class Ok(val models: List<LocalAgents.Model>) : LaModels
    data class Failed(val text: String) : LaModels
}

/** 0.4.7 订阅配额展开行状态（dsbot047-local-agent-quota）。 */
private sealed interface LaQuota {
    data object Loading : LaQuota
    data class Ok(val quota: LocalAgents.Quota) : LaQuota
    data class Failed(val text: String) : LaQuota
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun LocalAgentsPage(api: ManageApi) {
    val clipboard = LocalClipboardManager.current
    var load by remember { mutableStateOf<LaLoad>(LaLoad.Loading) }
    var refreshing by remember { mutableStateOf(false) }
    var round by remember { mutableIntStateOf(0) }
    var error by remember { mutableStateOf<String?>(null) }
    var editing by remember { mutableStateOf<String?>(null) } // "new" 或自定义 Agent id
    var removing by remember { mutableStateOf<LocalAgents.Custom?>(null) }
    // 0.4.3 配置档表单：baseRoute 与既有条目（null=新增）；profileRemoving 为待删除条目
    var profileForm by remember { mutableStateOf<Pair<String, LocalAgents.Profile?>?>(null) }
    var profileRemoving by remember { mutableStateOf<LocalAgents.Profile?>(null) }
    var copied by remember { mutableStateOf<String?>(null) }
    val models = remember { mutableStateMapOf<String, LaModels>() }
    val quotas = remember { mutableStateMapOf<String, LaQuota>() }
    // 列表读取的代次：重读与刷新的应答不可取消、可能乱序到达，只采用最新一次（评审发现：旧应答后到会让已删除项复现）
    val gen = remember { intArrayOf(0) }
    val R = LocalAgents.Requests

    fun apply(r: DsbotApi.Result) {
        load = when (r) {
            is DsbotApi.Result.Ok -> LocalAgents.decode(r.value)?.let { LaLoad.Ok(it) } ?: LaLoad.Failed(tr("服务端应答无法识别", "The server answer could not be read"), false)
            is DsbotApi.Result.BotError -> LaLoad.Failed(BotManage.errorText(r.code, r.message), r.code == "bot/not-found")
            is DsbotApi.Result.Failure -> LaLoad.Failed(BotManage.errorText(null, null), false)
        }
    }
    LaunchedEffect(round) {
        val mine = ++gen[0]
        api.read("local-agents", R.list()) { if (mine == gen[0]) apply(it) }
    }
    fun refresh() {
        if (refreshing) return
        refreshing = true
        error = null
        val mine = ++gen[0]
        api.read("local-agent-refresh", R.refresh()) { r ->
            refreshing = false
            if (mine != gen[0]) return@read
            if (r is DsbotApi.Result.Ok) {
                // 服务端已清模型缓存与登录探测：页面里的模型与「已复制」提示一并失效
                models.clear()
                copied = null
                apply(r)
            } else {
                error = (r as? DsbotApi.Result.BotError)?.let { BotManage.errorText(it.code, it.message) } ?: BotManage.errorText(null, null)
            }
        }
    }
    fun toggleModels(route: String) {
        if (models.containsKey(route)) { models.remove(route); return }
        models[route] = LaModels.Loading
        api.read("local-agent-models", R.models(route)) { r ->
            if (!models.containsKey(route)) return@read
            models[route] = when (r) {
                is DsbotApi.Result.Ok -> LaModels.Ok(LocalAgents.models(r.value))
                is DsbotApi.Result.BotError -> LaModels.Failed(BotManage.errorText(r.code, r.message))
                is DsbotApi.Result.Failure -> LaModels.Failed(BotManage.errorText(null, null))
            }
        }
    }

    /** 0.4.7 配额读取：refresh=true 绕过服务端 60 秒缓存（刷新按钮用）。 */
    fun loadQuota(route: String, refresh: Boolean) {
        quotas[route] = LaQuota.Loading
        api.read("local-agent-quota", R.quota(route, refresh)) { r ->
            if (!quotas.containsKey(route)) return@read
            quotas[route] = when (r) {
                is DsbotApi.Result.Ok -> LocalAgents.decodeQuota(r.value)?.let { LaQuota.Ok(it) }
                    ?: LaQuota.Failed(tr("服务端应答无法识别", "The server answer could not be read"))
                is DsbotApi.Result.BotError -> LaQuota.Failed(BotManage.errorText(r.code, r.message))
                is DsbotApi.Result.Failure -> LaQuota.Failed(BotManage.errorText(null, null))
            }
        }
    }
    fun toggleQuota(route: String) {
        if (quotas.containsKey(route)) { quotas.remove(route); return }
        loadQuota(route, refresh = false)
    }

    /** 配置档写端点成功后直接采用应答视图（add/update 回单条目，remove 回整表），不整页重扫慢端点；
     * 同时推进读取代次，作废仍在途的旧列表应答（设计决策 profiles-response-view 的另一半）。 */
    fun applyProfileResult(r: DsbotApi.Result, removed: Boolean) {
        val l = load
        if (l !is LaLoad.Ok) return
        gen[0]++
        when {
            removed -> {
                val next = ((r as? DsbotApi.Result.Ok)?.value as? Json.Value.Array)?.items?.mapNotNull(LocalAgents::decodeProfile) ?: return
                load = LaLoad.Ok(l.view.copy(profiles = next))
            }
            else -> {
                val p = (r as? DsbotApi.Result.Ok)?.value?.let(LocalAgents::decodeProfile) ?: return
                load = LaLoad.Ok(l.view.copy(profiles = (l.view.profiles.filterNot { it.route == p.route } + p).sortedBy { it.id }))
            }
        }
    }

    Column(modifier = Modifier.fillMaxSize().verticalScroll(rememberScrollState()).imePadding()) {
        Hint2(tr("运行在电脑上的 Agent CLI；Bot 可在详情的模型选择中选用它们。", "Agent CLIs running on the computer. Bots can use them from the model picker in their details."))
        when (val l = load) {
            LaLoad.Loading -> work.keepwriting.dshanywhere.ui.components.ListSkeleton()
            is LaLoad.Failed -> {
                if (l.unsupported) Text(tr("此远端不支持本地 Agent。", "This server does not offer local agents."), modifier = Modifier.padding(16.dp))
                else {
                    ErrorLine(l.text) {}
                    TextButton(onClick = { load = LaLoad.Loading; round++ }, modifier = Modifier.padding(horizontal = 8.dp)) { Text(tr("重试", "Try again")) }
                }
            }
            is LaLoad.Ok -> {
                val view = l.view
                if (!view.available) {
                    Text(tr("这个 DSH 无法注册本地 Agent。", "This DSH cannot register local agent routes."), modifier = Modifier.padding(16.dp))
                    return@Column
                }
                ErrorLine(error) { error = null }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    SectionTitle(tr("检测到的 Agent", "Detected agents"))
                    TextButton(onClick = ::refresh, enabled = !refreshing) { Text(if (refreshing) tr("正在检测…", "Detecting…") else tr("刷新", "Refresh")) }
                }
                if (view.detected.isEmpty()) Hint2(tr("没有找到 Agent CLI", "No agent CLIs found"))
                for (d in view.detected) {
                    Column(modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(d.name, style = MaterialTheme.typography.bodyLarge)
                            LocalAgents.shortVersion(d.version).takeIf { it.isNotEmpty() }?.let { Text("  $it", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                            LocalAgents.signInText(d)?.let {
                                Text(
                                    "  · $it", style = MaterialTheme.typography.bodySmall,
                                    color = if (d.signedIn == true) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.error,
                                )
                            }
                        }
                        d.path?.let { Text(it, style = MaterialTheme.typography.bodySmall, fontFamily = FontFamily.Monospace, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                        if (LocalAgents.canSignIn(d)) {
                            val cmd = d.signIn!!
                            Text(tr("在电脑终端运行以登录：", "Run this in a terminal on the computer to sign in: ") + cmd, style = MaterialTheme.typography.bodySmall)
                            TextButton(onClick = { clipboard.setText(AnnotatedString(cmd)); copied = d.route }) {
                                Text(if (copied == d.route) tr("已复制登录命令", "Sign-in command copied") else tr("复制登录命令", "Copy sign-in command"))
                            }
                        }
                        ModelsRow(models[d.route]) { toggleModels(d.route) }
                        if (d.supportsQuota) QuotaRow(quotas[d.route], onToggle = { toggleQuota(d.route) }, onRefresh = { loadQuota(d.route, refresh = true) })
                        if (d.supportsProfiles) {
                            // 0.4.3 配置档：该 CLI 的独立账号/目录实例（路由 local-<cli>@<id>）
                            val cliProfiles = view.profiles.filter { it.baseRoute == d.route }
                            Text(
                                tr("配置档（${cliProfiles.size}）", "Profiles (${cliProfiles.size})"),
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.padding(top = 4.dp),
                            )
                            for (p in cliProfiles) {
                                ProfileRow(p, api, onRename = { profileForm = d.route to p }, onRemove = { profileRemoving = p })
                            }
                            if (profileForm?.first == d.route) {
                                ProfileForm(d.route, profileForm?.second, api, onClose = { profileForm = null }, onSaved = { r, removed -> profileForm = null; applyProfileResult(r, removed) })
                            } else {
                                TextButton(onClick = { profileForm = d.route to null }, enabled = "la:profile-add:${d.route}" !in api.inFlight) {
                                    Text(tr("＋ 新增配置档", "+ Add profile"))
                                }
                            }
                        }
                    }
                    HorizontalDivider(modifier = Modifier.padding(horizontal = 16.dp))
                }
                // 其 CLI 当前未检测到的配置档（如 CLI 被卸载）：仍可改名与删除
                val orphan = view.profiles.filter { p -> view.detected.none { it.route == p.baseRoute } }
                if (orphan.isNotEmpty()) {
                    SectionTitle(tr("其他配置档", "Other profiles"))
                    for (p in orphan) {
                        ProfileRow(p, api, onRename = { profileForm = p.baseRoute to p }, onRemove = { profileRemoving = p })
                    }
                    if (profileForm != null && orphan.any { it.baseRoute == profileForm!!.first } && view.detected.none { it.route == profileForm!!.first }) {
                        ProfileForm(profileForm!!.first, profileForm!!.second, api, onClose = { profileForm = null }, onSaved = { r, removed -> profileForm = null; applyProfileResult(r, removed) })
                    }
                }

                Row(verticalAlignment = Alignment.CenterVertically) {
                    SectionTitle(tr("自定义 Agent", "Custom agents"))
                    if (editing != "new") TextButton(onClick = { editing = "new" }) { Text(tr("＋ 添加", "+ Add agent")) }
                }
                if (view.custom.isEmpty() && editing != "new") Hint2(tr("按命令添加兼容 ACP 的 Agent。", "ACP-compatible agents, added by command."))
                for (c in view.custom) {
                    if (editing == c.id) {
                        AgentForm(c, api, "la:update:${c.id}", onClose = { editing = null }, onSaved = { editing = null; c.route?.let { models.remove(it) }; round++ }) { n, cmd, a -> R.update(c.id, n, cmd, a) to "local-agent-update" }
                        continue
                    }
                    Column(modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(c.name, style = MaterialTheme.typography.bodyLarge, modifier = Modifier.weight(1f))
                            if (!c.available) Text(tr("不可用", "Unavailable"), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                        }
                        Text(LocalAgents.commandLine(c), style = MaterialTheme.typography.bodySmall, fontFamily = FontFamily.Monospace, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            TextButton(onClick = { editing = c.id }) { Text(tr("编辑", "Edit")) }
                            TextButton(onClick = { removing = c }, enabled = "la:remove:${c.id}" !in api.inFlight) { Text(tr("删除", "Remove"), color = MaterialTheme.colorScheme.error) }
                        }
                        c.route?.let { route -> ModelsRow(models[route]) { toggleModels(route) } }
                    }
                    HorizontalDivider(modifier = Modifier.padding(horizontal = 16.dp))
                }
                if (editing == "new") {
                    AgentForm(null, api, "la:add", onClose = { editing = null }, onSaved = { editing = null; round++ }) { n, cmd, a -> R.add(n, cmd, a) to "local-agent-add" }
                }
            }
        }
    }
    removing?.let { c ->
        ConfirmDialog(
            title = tr("删除「${c.name}」？", "Remove \"${c.name}\"?"),
            text = tr("使用它的 Bot 需要另选模型。", "Bots that use it will need another model."),
            confirm = tr("删除", "Remove"),
            onConfirm = {
                error = null
                api.action("la:remove:${c.id}", "local-agent-remove", R.remove(c.id), { c.route?.let { models.remove(it) }; round++ }) { error = it }
            },
            onDismiss = { removing = null },
        )
    }
    profileRemoving?.let { p ->
        ConfirmDialog(
            title = tr("删除配置档「${p.name}」？", "Remove the profile \"${p.name}\"?"),
            text = tr("使用它的 Bot 需要另选模型；删除后这个 id 不能再用，需要换新 id。", "Bots that use it will need another model; the ID cannot be reused afterwards."),
            confirm = tr("删除", "Remove"),
            onConfirm = {
                error = null
                api.actionRaw(
                    "la:profile-remove:${p.route}", "local-agent-profile-remove", R.profileRemove(p.baseRoute, p.id),
                ) { r ->
                    profileRemoving = null
                    if (r is DsbotApi.Result.Ok) applyProfileResult(r, removed = true)
                    else error = (r as? DsbotApi.Result.BotError)?.let { BotManage.errorText(it.code, it.message) } ?: BotManage.errorText(null, null)
                }
            },
            onDismiss = { profileRemoving = null },
        )
    }
}

/** 配置档条目行（0.4.3）：名称、id 与路由、只读目录（customConfigDir 优先标注自设）、env 只显示键名。 */
@Composable
private fun ProfileRow(p: LocalAgents.Profile, api: ManageApi, onRename: () -> Unit, onRemove: () -> Unit) {
    Column(modifier = Modifier.fillMaxWidth().padding(vertical = 2.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(p.displayName.ifEmpty { p.name }, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
            if (!p.available) Text(tr("  不可用", "  Unavailable"), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
            else if (p.signedIn == false) Text(tr("  未登录", "  Not signed in"), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
        }
        Text(
            "${p.id} · ${p.route}",
            style = MaterialTheme.typography.bodySmall, fontFamily = FontFamily.Monospace, color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        p.customConfigDir?.let {
            Text(tr("自设目录：", "Custom folder: ") + it, style = MaterialTheme.typography.bodySmall, fontFamily = FontFamily.Monospace, color = MaterialTheme.colorScheme.onSurfaceVariant)
        } ?: p.configDir?.let {
            Text(tr("目录（宿主托管）：", "Folder (host-managed): ") + it, style = MaterialTheme.typography.bodySmall, fontFamily = FontFamily.Monospace, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        if (p.env.isNotEmpty()) {
            // env 取值可能含敏感变量：只显示键名
            Text(tr("env 键：", "env keys: ") + p.env.keys.joinToString("、"), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            TextButton(onClick = onRename, enabled = "la:profile-update:${p.route}" !in api.inFlight) { Text(tr("改名", "Rename")) }
            TextButton(onClick = onRemove, enabled = "la:profile-remove:${p.route}" !in api.inFlight) { Text(tr("删除", "Remove"), color = MaterialTheme.colorScheme.error) }
        }
    }
}

/** 配置档新增/改名表单（0.4.3）：手机端只填 id（新增可留空由名称生成）与名称；configDir/env 不在手机端编辑。 */
@Composable
private fun ProfileForm(
    baseRoute: String,
    initial: LocalAgents.Profile?,
    api: ManageApi,
    onClose: () -> Unit,
    onSaved: (DsbotApi.Result, removed: Boolean) -> Unit,
) {
    val R = LocalAgents.Requests
    // 评审 S2-1：表单状态以 initial 为键——同一 CLI 下切换改名对象（或新增↔改名）时必须重置草稿，
    // 否则会把上一个条目遗留的名称保存到新选中的条目上
    var id by remember(initial) { mutableStateOf(initial?.id.orEmpty()) }
    var name by remember(initial) { mutableStateOf(initial?.name.orEmpty()) }
    var error by remember(initial) { mutableStateOf<String?>(null) }
    val adding = initial == null
    val key = if (adding) "la:profile-add:$baseRoute" else "la:profile-update:${initial!!.route}"
    val endpoint = if (adding) "local-agent-profile-add" else "local-agent-profile-update"
    val busy = key in api.inFlight
    val problem = LocalAgents.profileProblem(if (adding) id else initial!!.id, name)
    Column(modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp)) {
        if (adding) {
            OutlinedTextField(
                id, { id = it }, label = { Text(tr("id（留空按名称生成）", "ID (from the name if empty)")) }, singleLine = true, enabled = !busy,
                keyboardOptions = KeyboardOptions(autoCorrectEnabled = false), modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 2.dp),
            )
        }
        OutlinedTextField(
            name, { name = it.take(LocalAgents.PROFILE_NAME_MAX) }, label = { Text(tr("名称", "Name")) }, singleLine = true, enabled = !busy,
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 2.dp),
        )
        if (problem != null && (name.isNotEmpty() || id.isNotEmpty())) Hint2(problem)
        ErrorLine(error) { error = null }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.padding(horizontal = 12.dp)) {
            TextButton(onClick = onClose, enabled = !busy) { Text(tr("取消", "Cancel")) }
            OutlinedButton(onClick = {
                error = null
                val payload = if (adding) R.profileAdd(baseRoute, id, name) else R.profileUpdate(baseRoute, initial!!.id, name)
                api.actionRaw(key, endpoint, payload) { r ->
                    when (r) {
                        is DsbotApi.Result.Ok -> onSaved(r, false)
                        is DsbotApi.Result.BotError -> error = BotManage.errorText(r.code, r.message)
                        is DsbotApi.Result.Failure -> error = BotManage.errorText(null, null)
                    }
                }
            }, enabled = problem == null && !busy) { Text(if (busy) tr("保存中…", "Saving…") else tr("保存", "Save")) }
        }
    }
}

@Composable
private fun Hint2(text: String) {
    Text(text, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp))
}

/** 「可用模型」展开行：首次展开会让电脑启动该 CLI 询问。 */
@Composable
private fun ModelsRow(state: LaModels?, onToggle: () -> Unit) {
    TextButton(onClick = onToggle) { Text(if (state == null) tr("查看可用模型", "Show models") else tr("收起模型", "Hide models")) }
    when (state) {
        null -> Unit
        LaModels.Loading -> Text(tr("正在询问…（首次会在电脑上启动它）", "Asking… (starts it on the computer the first time)"), style = MaterialTheme.typography.bodySmall)
        is LaModels.Failed -> Text(state.text, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
        is LaModels.Ok -> Text(
            if (state.models.isEmpty()) tr("没有可用模型", "No models") else state.models.joinToString("、") { it.name },
            style = MaterialTheme.typography.bodySmall,
        )
    }
}

/** 0.4.7 配额展开行（dsbot047-local-agent-quota）：组/窗口只读展示 + 刷新；unsupported/error 可读降级。 */
@Composable
private fun QuotaRow(state: LaQuota?, onToggle: () -> Unit, onRefresh: () -> Unit) {
    TextButton(onClick = onToggle) { Text(if (state == null) tr("配额", "Quota") else tr("收起配额", "Hide quota")) }
    when (state) {
        null -> Unit
        LaQuota.Loading -> Text(tr("正在读取…", "Reading…"), style = MaterialTheme.typography.bodySmall)
        is LaQuota.Failed -> Text(state.text, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
        is LaQuota.Ok -> {
            val q = state.quota
            Column(modifier = Modifier.fillMaxWidth().padding(vertical = 2.dp)) {
                LocalAgents.quotaStatusText(q)?.let {
                    Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                for (g in q.groups) {
                    Text(g.label, style = MaterialTheme.typography.bodyMedium)
                    g.description?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                    for (w in g.windows) {
                        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth().padding(vertical = 2.dp)) {
                            Text(w.window, style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(1f))
                            if (w.disabled) {
                                Text(tr("已禁用", "Disabled"), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                            } else {
                                val f = w.remainingFraction
                                if (f != null) {
                                    androidx.compose.material3.LinearProgressIndicator(
                                        progress = { f.coerceIn(0.0, 1.0).toFloat() },
                                        modifier = Modifier.padding(horizontal = 8.dp).width(96.dp),
                                    )
                                    Text("${(f.coerceIn(0.0, 1.0) * 100).toInt()}%", style = MaterialTheme.typography.bodySmall)
                                } else {
                                    Text(tr("余量未知", "Unknown"), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                }
                            }
                        }
                        w.resetAt?.let { Text(tr("重置于 ", "Resets at ") + formatQuotaTime(it), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                    }
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    q.fetchedAt?.let { Text(tr("取于 ", "Fetched at ") + formatQuotaTime(it), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                    TextButton(onClick = onRefresh) { Text(tr("刷新", "Refresh")) }
                }
            }
        }
    }
}

/** resetAt/fetchedAt（ISO 8601）→ 本地时间 MM-dd HH:mm；解析失败原样显示。 */
private fun formatQuotaTime(iso: String): String = try {
    java.time.format.DateTimeFormatter.ofPattern("MM-dd HH:mm").format(
        java.time.Instant.parse(iso).atZone(java.time.ZoneId.systemDefault()),
    )
} catch (e: Exception) {
    iso
}

/** 新增或修改自定义 Agent（网页端 AgentForm）：名称、命令、参数；本地校验后发送，成功后 [onSaved]。 */
@Composable
private fun AgentForm(
    initial: LocalAgents.Custom?,
    api: ManageApi,
    key: String,
    onClose: () -> Unit,
    onSaved: () -> Unit,
    body: (String, String, String) -> Pair<String, String>,
) {
    var name by remember { mutableStateOf(initial?.name.orEmpty()) }
    var command by remember { mutableStateOf(initial?.command.orEmpty()) }
    var args by remember { mutableStateOf(initial?.args.orEmpty().joinToString(" ")) }
    var error by remember { mutableStateOf<String?>(null) }
    val busy = key in api.inFlight
    val problem = LocalAgents.formProblem(name, command, args)
    Column(modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp)) {
        OutlinedTextField(name, { name = it.take(LocalAgents.NAME_MAX) }, label = { Text(tr("名称", "Name")) }, singleLine = true, enabled = !busy, modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 2.dp))
        OutlinedTextField(command, { command = it }, label = { Text(tr("命令", "Command")) }, placeholder = { Text("my-agent") }, singleLine = true, enabled = !busy,
            keyboardOptions = KeyboardOptions(autoCorrectEnabled = false), modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 2.dp))
        OutlinedTextField(args, { args = it }, label = { Text(tr("参数", "Arguments")) }, placeholder = { Text("acp") }, singleLine = true, enabled = !busy,
            keyboardOptions = KeyboardOptions(autoCorrectEnabled = false), modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 2.dp))
        if (problem != null && (name.isNotEmpty() || command.isNotEmpty())) Hint2(problem)
        ErrorLine(error) { error = null }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.padding(horizontal = 12.dp)) {
            TextButton(onClick = onClose, enabled = !busy) { Text(tr("取消", "Cancel")) }
            OutlinedButton(onClick = {
                error = null
                val (payload, endpoint) = body(name, command, args)
                api.action(key, endpoint, payload, { onSaved() }) { error = it }
            }, enabled = problem == null && !busy) { Text(if (busy) tr("保存中…", "Saving…") else tr("保存", "Save")) }
        }
    }
}
