package work.keepwriting.dshanywhere

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Checkbox
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import work.keepwriting.core.ApiAccess
import work.keepwriting.core.GroupManage
import work.keepwriting.core.Json
import work.keepwriting.core.SecretsSettings

/*
 * 外部 API（dsbot043-api-access，取代 0.4.3 上已删除的 MCP 访问）：
 * 1) 状态卡：开关与端口（api-set，只发改动键）、OpenAI 兼容与局域网暴露状态、运行地址复制、
 *    运行/出错/只读说明（对齐 client.js statusHint）；手机端不提供监听地址（局域网暴露）修改；
 * 2) 令牌列表（prefix 缩写，绝无明文）与二次确认吊销（api-token-revoke）；新建令牌只允许低风险
 *    scope 与公开目标（api-token-create，设计决策 phone-write-scope）：成功后一次性显示明文——
 *    只放在本页 remember 内存状态（不用 rememberSaveable，离开页面即丢弃），经 SensitiveClipboard
 *    复制并清理，显示期间 FLAG_SECURE；高风险 scope 与私有 Bot 不提供（电脑端操作）；
 * 3) 审计日志（api-audit，READS）：默认 50 条分页向上加载更早（offset 递增），只读宿主仍可查看；
 *    不提供清空（api-audit-clear 电脑端操作）。
 * 写操作单次发出、在途禁用（api:* 前缀）、不自动重试；成功后采用返回视图（adopt-returned-view）。
 * 令牌明文只出现在令牌卡，不进日志、诊断上报与任何持久存储。
 */

private const val KEY_SET = "api:set"
private const val KEY_CREATE = "api:create"
private const val KEY_REVOKE = "api:revoke:"
private const val AUDIT_PAGE = 50

/** 任一外部 API 写操作在途（与网页端单一 busy 一致：在途期间整页写控件禁用，避免后到的旧视图覆盖另一次修改）。 */
private fun apiBusy(api: ManageApi): Boolean = api.inFlight.any { it.startsWith("api:") }

private fun timeText(ms: Long?): String? = ms?.let {
    java.text.DateFormat.getDateTimeInstance(java.text.DateFormat.MEDIUM, java.text.DateFormat.SHORT).format(java.util.Date(it))
}

@Composable
private fun Note(text: String, color: androidx.compose.ui.graphics.Color = MaterialTheme.colorScheme.onSurfaceVariant) {
    Text(text, style = MaterialTheme.typography.bodySmall, color = color, modifier = Modifier.padding(horizontal = 16.dp, vertical = 2.dp))
}

@Composable
private fun CopyButton(label: String, text: String) {
    val context = LocalContext.current
    var copied by remember { mutableStateOf(false) }
    TextButton(onClick = {
        val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        cm.setPrimaryClip(ClipData.newPlainText(label, text))
        copied = true
    }) { Text(if (copied) tr("已复制", "Copied") else label) }
}

/** 一次性令牌卡：显示期间禁止截屏；复制经敏感剪贴板（离开 App 后清理）。 */
@Composable
private fun TokenCard(name: String, token: ApiAccess.SecretToken, onDismiss: () -> Unit) {
    SecureWhileShown()
    val context = LocalContext.current
    var copied by remember(token) { mutableStateOf(false) }
    Surface(
        color = MaterialTheme.colorScheme.tertiaryContainer,
        shape = MaterialTheme.shapes.small,
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
    ) {
        Column(modifier = Modifier.padding(12.dp)) {
            Text(
                tr("现在复制 $name 的令牌，它只显示这一次。", "Copy the token for $name now. It is shown once."),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onTertiaryContainer,
            )
            // 不可长按选择：明文只能经 SensitiveClipboard 复制（离开 App 后清理），不走系统普通剪贴板
            Text(
                token.value,
                style = MaterialTheme.typography.bodySmall,
                fontFamily = FontFamily.Monospace,
                color = MaterialTheme.colorScheme.onTertiaryContainer,
                modifier = Modifier.padding(vertical = 6.dp),
            )
            Row(horizontalArrangement = Arrangement.End, modifier = Modifier.fillMaxWidth()) {
                TextButton(onClick = onDismiss) { Text(tr("完成", "Done")) }
                TextButton(onClick = {
                    SensitiveClipboard.copy(context, token.value)
                    copied = true
                }) { Text(if (copied) tr("已复制", "Copied") else tr("复制", "Copy")) }
            }
            Text(
                tr("离开 App 后剪贴板中的令牌会被清除；离开本页后令牌不再显示。", "The token is cleared from the clipboard after you leave the app, and is not shown again after you leave this page."),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onTertiaryContainer,
            )
        }
    }
}

@Composable
private fun ScopeBox(label: String, checked: Boolean, enabled: Boolean, onToggle: () -> Unit) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier.fillMaxWidth()
            .toggleable(value = checked, enabled = enabled, role = Role.Checkbox, onValueChange = { onToggle() })
            .padding(start = 32.dp, end = 16.dp, top = 2.dp, bottom = 2.dp),
    ) {
        Checkbox(checked = checked, onCheckedChange = null, enabled = enabled)
        Text(label, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(start = 8.dp))
    }
}

/** 一枚令牌：名称、prefix 缩写与摘要行；展开后提供二次确认吊销。 */
@Composable
private fun TokenItem(token: ApiAccess.TokenMeta, busy: Boolean, readOnly: Boolean, onRevoke: () -> Unit) {
    var expanded by remember { mutableStateOf(false) }
    var confirming by remember { mutableStateOf(false) }
    val used = timeText(token.lastUsedAt)
    val hint = (used?.let { tr("最近使用 $it", "Last used $it") } ?: tr("从未使用", "Never used")) +
        " · " + ApiAccess.tokenHint(token)
    val badges = buildList {
        add(token.prefix + "…")
        if (token.paused) add(tr("已暂停", "Paused"))
    }.joinToString(" · ")
    ValueRow(token.name, badges, hint = hint) { expanded = !expanded }
    if (!expanded) return
    if (token.expiresAt != null) Note(tr("到期时间 ${timeText(token.expiresAt) ?: ""}", "Expires ${timeText(token.expiresAt) ?: ""}"))
    Row(horizontalArrangement = Arrangement.End, modifier = Modifier.fillMaxWidth().padding(horizontal = 8.dp)) {
        TextButton(enabled = !busy && !readOnly, onClick = { confirming = true }) { Text(tr("吊销令牌", "Revoke"), color = MaterialTheme.colorScheme.error) }
    }
    if (confirming) {
        ConfirmDialog(
            title = tr("吊销 ${token.name}？", "Revoke ${token.name}?"),
            text = tr(
                "它的令牌会立即失效，使用该令牌的外部程序将无法再访问 DS Bot。令牌无法找回，之后只能新建。",
                "Its token stops working at once, and programs using it can no longer reach DS Bot. The token cannot be recovered; you would need to create a new one.",
            ),
            confirm = tr("吊销", "Revoke"),
            onConfirm = onRevoke,
            onDismiss = { confirming = false },
        )
    }
    HorizontalDivider(modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp))
}

/** 新建令牌表单：名称 + 低风险 scope 勾选 + 目标范围（selected 勾选公开 Bot/群 或 all_public）。 */
@Composable
private fun CreateTokenForm(
    state: Json.Value.Object?,
    busy: Boolean,
    readOnly: Boolean,
    onCreate: (name: String, scopes: List<String>, targetScope: String, botIds: List<String>, roomIds: List<String>) -> Unit,
) {
    var name by remember { mutableStateOf("") }
    var scopes by remember { mutableStateOf(ApiAccess.DEFAULT_SCOPES) }
    var allPublic by remember { mutableStateOf(false) }
    var botIds by remember { mutableStateOf(listOf<String>()) }
    var roomIds by remember { mutableStateOf(listOf<String>()) }
    val normalized = ApiAccess.normalizeName(name)
    val publicBots = remember(state) { GroupManage.bots(state).filter { !it.isPrivate } }
    val rooms = remember(state) {
        ((state?.members?.get("rooms") as? Json.Value.Array)?.items ?: emptyList()).mapNotNull { v ->
            val o = v as? Json.Value.Object ?: return@mapNotNull null
            val id = (o.members["id"] as? Json.Value.StringValue)?.value?.takeIf { it.isNotBlank() } ?: return@mapNotNull null
            id to ((o.members["name"] as? Json.Value.StringValue)?.value?.takeIf { it.isNotBlank() } ?: id)
        }
    }
    Column {
        OutlinedTextField(
            value = name,
            onValueChange = { name = it },
            label = { Text(tr("名称", "Name")) },
            placeholder = { Text(tr("如 CI 脚本", "e.g. CI script")) },
            singleLine = true,
            enabled = !busy && !readOnly,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Text, capitalization = KeyboardCapitalization.None, autoCorrectEnabled = false),
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp),
        )
        Note(tr("权限范围", "Scopes"))
        for (scope in ApiAccess.LOW_RISK_SCOPES) key("s:$scope") {
            ScopeBox(scope, scope in scopes, !busy && !readOnly) {
                scopes = if (scope in scopes) scopes - scope else scopes + scope
            }
        }
        Note(
            tr("高风险权限（approval、team:manage）与私有 Bot 授权只在电脑上的网页端操作。", "High-risk scopes (approval, team:manage) and private Bot access are granted from the web app on the computer only."),
        )
        Note(tr("目标范围", "Target scope"))
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.fillMaxWidth()
                .toggleable(value = allPublic, enabled = !busy && !readOnly, role = Role.Checkbox, onValueChange = { allPublic = it })
                .padding(start = 32.dp, end = 16.dp, top = 2.dp, bottom = 2.dp),
        ) {
            Checkbox(checked = allPublic, onCheckedChange = null, enabled = !busy && !readOnly)
            Text(tr("全部公开 Bot 与群", "All non-private Bots and groups"), style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(start = 8.dp))
        }
        if (!allPublic) {
            if (publicBots.isEmpty() && rooms.isEmpty()) {
                Note(tr("团队里还没有可选的 Bot 或群。", "No Bots or groups to choose from yet."))
            }
            Note(tr("Bot", "Bots"))
            for (bot in publicBots) key("b:" + bot.id) {
                ScopeBox(bot.name, bot.id in botIds, !busy && !readOnly) {
                    botIds = if (bot.id in botIds) botIds - bot.id else botIds + bot.id
                }
            }
            Note(tr("群聊", "Group chats"))
            if (rooms.isEmpty()) Note(tr("团队里还没有群。", "No groups yet."))
            for ((id, label) in rooms) key("r:$id") {
                ScopeBox(label, id in roomIds, !busy && !readOnly) {
                    roomIds = if (id in roomIds) roomIds - id else roomIds + id
                }
            }
        }
        Row(horizontalArrangement = Arrangement.End, modifier = Modifier.fillMaxWidth().padding(horizontal = 8.dp)) {
            TextButton(
                enabled = !busy && !readOnly && normalized != null && scopes.isNotEmpty(),
                onClick = {
                    val n = normalized ?: return@TextButton
                    onCreate(n, scopes, if (allPublic) "all_public" else "selected", if (allPublic) emptyList() else botIds, if (allPublic) emptyList() else roomIds)
                },
            ) { Text(tr("创建令牌", "Create token")) }
        }
    }
}

@Composable
fun ApiAccessPage(state: Json.Value.Object?, api: ManageApi) {
    // 写端点返回的视图在下一份 state 到来前直接采用（连接层成功后会补取 state；补取失败或晚到时页面不回退）。
    var returned by remember(state) { mutableStateOf<ApiAccess.View?>(null) }
    val fromState = remember(state) { ApiAccess.view(state) }
    val view = returned ?: fromState
    var error by remember { mutableStateOf<String?>(null) }
    val readOnly = remember(state, view) { view?.status == "readonly" || SecretsSettings.readOnlyReason(state) != null }
    // 一次性令牌：只在本页内存中（离开页面即丢弃），不用 rememberSaveable；第一项为名称，第二项为 keyId（吊销后令牌卡随之消失）。
    var created by remember { mutableStateOf<Triple<String, String?, ApiAccess.SecretToken>?>(null) }
    // 审计分页：entries 已加载条目（新到旧），loaded 为累计条数（下一页的 offset）。
    var auditOpen by remember { mutableStateOf(false) }
    var auditEntries by remember { mutableStateOf(listOf<ApiAccess.AuditEntry>()) }
    var auditTotal by remember { mutableIntStateOf(0) }
    var auditLoaded by remember { mutableIntStateOf(0) }
    var auditError by remember { mutableStateOf<String?>(null) }
    var auditBusy by remember { mutableStateOf(false) }
    // 最近一次读取是否失败：错误文案可被关掉，但失败状态保留（提供重试、不误显「还没有记录」），直到一次成功读取
    var auditFailed by remember { mutableStateOf(false) }

    fun write(key: String, endpoint: String, payload: String, onView: (Json.Value) -> Unit = { v -> ApiAccess.decodeValue(v)?.let { returned = it } }) {
        error = null
        api.action(key, endpoint, payload, onView) { error = it }
    }

    fun loadAudit(offset: Int) {
        auditBusy = true
        auditError = null
        api.read(ApiAccess.AUDIT, ApiAccess.Requests.audit(AUDIT_PAGE, offset)) { r ->
            auditBusy = false
            when (r) {
                is work.keepwriting.core.DsbotApi.Result.Ok -> {
                    val decoded = ApiAccess.decodeAudit(r.value)
                    if (decoded == null) {
                        auditFailed = true
                        auditError = tr("读取审计日志失败。", "Could not read the audit log.")
                        return@read
                    }
                    auditFailed = false
                    auditTotal = decoded.total.toInt()
                    auditEntries = if (offset == 0) decoded.entries else auditEntries + decoded.entries
                    auditLoaded = offset + decoded.entries.size
                }
                is work.keepwriting.core.DsbotApi.Result.BotError -> {
                    auditFailed = true
                    auditError = r.message.takeIf { r.code != "bot/internal" && it.isNotBlank() }
                        ?: tr("读取审计日志失败。", "Could not read the audit log.")
                }
                else -> {
                    auditFailed = true
                    auditError = tr("读取审计日志失败。", "Could not read the audit log.")
                }
            }
        }
    }

    // 打开审计区时加载第一页；审计读取走只读通道，只读宿主同样可用
    LaunchedEffect(auditOpen) {
        if (auditOpen && auditEntries.isEmpty() && !auditBusy) loadAudit(0)
    }

    Column(modifier = Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
        Text(
            tr("外部 API", "External API"),
            style = MaterialTheme.typography.titleLarge,
            modifier = Modifier.padding(start = 16.dp, end = 16.dp, top = 16.dp),
        )
        Note(
            tr(
                "让运行 DS Bot 的电脑上的外部程序经统一 API 网关与 Bot 和群对话。每枚令牌只能访问给它开放的范围；局域网暴露与高风险权限请在电脑上的网页端操作。",
                "Let external programs on the computer that runs DS Bot talk to Bots and groups over the unified API gateway. Each token reaches only what it was granted; LAN exposure and high-risk permissions are managed from the web app on the computer.",
            ),
        )
        if (view == null) {
            Text(tr("此远端不支持外部 API。", "This server does not offer the external API."), modifier = Modifier.padding(16.dp))
            return@Column
        }
        ErrorLine(error) { error = null }
        val busy = apiBusy(api)
        val status = ApiAccess.status(view)

        SectionTitle(tr("本地 API 服务器", "Local API server"))
        SwitchRow(tr("外部 API 服务器", "External API server"), null, view.enabled, !busy && !readOnly) { on ->
            write(KEY_SET, ApiAccess.SET, ApiAccess.Requests.setEnabled(on))
        }
        Note(
            when (val s = status) {
                is ApiAccess.Status.Readonly -> tr("只读窗口：API 由主窗口提供。", "Read-only window: the API is served by the primary window.")
                is ApiAccess.Status.Error -> s.message
                is ApiAccess.Status.Running -> tr("运行于 ${s.baseUrl ?: ""}", "Running at ${s.baseUrl ?: ""}")
                ApiAccess.Status.Off -> tr("已关闭，外部程序无法访问 DS Bot。", "Off. External programs cannot reach DS Bot.")
            },
            if (status is ApiAccess.Status.Error) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
        )
        if (readOnly) Note(tr("只读宿主：修改需在持有团队的窗口或电脑上操作。", "Read-only host: make changes from the window or computer that holds the team."))

        var port by remember(view.port) { mutableStateOf(view.port.toString()) }
        val portIssue = if (port != view.port.toString() && ApiAccess.parsePort(port) == null) {
            tr("端口须为 0–${ApiAccess.PORT_MAX} 的整数（0 表示随机）。", "The port must be a whole number from 0 to ${ApiAccess.PORT_MAX} (0 picks a random port).")
        } else {
            null
        }
        OutlinedTextField(
            value = port,
            onValueChange = { port = it.take(5) },
            label = { Text(tr("端口", "Port")) },
            singleLine = true,
            enabled = !busy && !readOnly,
            isError = portIssue != null,
            supportingText = portIssue?.let { { Text(it) } },
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number, capitalization = KeyboardCapitalization.None, autoCorrectEnabled = false),
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp),
        )
        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth().padding(end = 8.dp)) {
            Text(
                tr("监听地址 ${view.host}（修改监听地址请在电脑上操作）。", "Listening on ${view.host} (change the listen address on the computer)."),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.weight(1f).padding(horizontal = 16.dp),
            )
            TextButton(enabled = !busy && !readOnly && ApiAccess.canSavePort(port, view), onClick = {
                ApiAccess.parsePort(port)?.let { write(KEY_SET, ApiAccess.SET, ApiAccess.Requests.setPort(it)) }
            }) { Text(tr("保存", "Save")) }
        }
        Note(
            if (view.lanExposed) {
                tr("已暴露到局域网（${view.host}）。", "Exposed on the local network (${view.host}).")
            } else {
                tr("只监听本机回环地址，局域网内其他设备不能连接。", "Loopback only; other devices on the network cannot connect.")
            },
            if (view.lanExposed) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
        )
        if (view.running) {
            SectionTitle(tr("端点地址", "Endpoints"))
            for ((label, url) in listOfNotNull(
                tr("Base URL", "Base URL") to view.baseUrl,
                tr("MCP URL", "MCP URL") to view.mcpUrl,
                (tr("OpenAI 兼容", "OpenAI-compatible") to view.openaiUrl).takeIf { view.openaiCompat },
            )) {
                url?.let {
                    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                        SelectionContainer(modifier = Modifier.weight(1f).padding(horizontal = 16.dp)) {
                            Text(it, style = MaterialTheme.typography.bodySmall, fontFamily = FontFamily.Monospace)
                        }
                        CopyButton(label, it)
                    }
                }
            }
        }

        SectionTitle(tr("访问令牌", "Access tokens"))
        created?.takeIf { (_, keyId, _) -> keyId == null || view.tokens.any { it.keyId == keyId } }?.let { (name, _, token) ->
            TokenCard(name, token) { created = null }
        }
        if (!readOnly) {
            CreateTokenForm(state, busy, readOnly) { name, scopes, targetScope, botIds, roomIds ->
                created = null
                write(KEY_CREATE, ApiAccess.TOKEN_CREATE, ApiAccess.Requests.create(name, scopes, targetScope, botIds, roomIds)) { v ->
                    val result = ApiAccess.decodeCreated(v)
                    result?.view?.let { returned = it }
                    val t = result?.token
                    if (t != null) {
                        created = Triple(result.meta?.name ?: name, result.meta?.keyId, t)
                    } else {
                        error = tr(
                            "令牌已创建，但没有收到它的明文。请吊销该令牌后重新创建。",
                            "The token was created, but its plaintext did not arrive. Revoke it and create it again.",
                        )
                    }
                }
            }
        }
        if (view.tokens.isEmpty()) {
            Note(tr("还没有令牌。", "No tokens yet."))
        }
        for (token in view.tokens) key(token.keyId) {
            TokenItem(token, busy, readOnly) {
                write(KEY_REVOKE + token.keyId, ApiAccess.TOKEN_REVOKE, ApiAccess.Requests.revoke(token.keyId))
            }
        }

        SectionTitle(tr("最近的 API 活动", "Recent API activity"))
        Note(tr("审计日志只记录元数据（不含令牌与消息内容）。", "The audit log records metadata only (never tokens or message text)."))
        if (!auditOpen) {
            Row(horizontalArrangement = Arrangement.End, modifier = Modifier.fillMaxWidth().padding(horizontal = 8.dp)) {
                TextButton(onClick = { auditOpen = true }) { Text(tr("显示", "Show")) }
            }
        } else {
            InfoLine(auditError, error = true) { auditError = null }
            if (auditFailed && !auditBusy) {
                Row(horizontalArrangement = Arrangement.End, modifier = Modifier.fillMaxWidth().padding(horizontal = 8.dp)) {
                    TextButton(onClick = { loadAudit(auditLoaded) }) { Text(tr("重试", "Retry")) }
                }
            }
            if (auditEntries.isEmpty() && !auditBusy && !auditFailed) {
                Note(tr("还没有 API 请求记录。", "No API requests recorded yet."))
            }
            for (entry in auditEntries) {
                Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 2.dp)) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(ApiAccess.auditLine(entry), style = MaterialTheme.typography.bodySmall)
                        Text(
                            ApiAccess.auditHint(entry) + " · " + (timeText(entry.time) ?: ""),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    Text(
                        entry.status.toString(),
                        style = MaterialTheme.typography.labelMedium,
                        color = if (entry.statusError) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
            Row(horizontalArrangement = Arrangement.End, modifier = Modifier.fillMaxWidth().padding(horizontal = 8.dp)) {
                if (auditLoaded < auditTotal) {
                    TextButton(enabled = !auditBusy, onClick = { loadAudit(auditLoaded) }) {
                        Text(if (auditBusy) tr("读取中…", "Loading…") else tr("加载更早（${auditLoaded}/${auditTotal}）", "Load earlier (${auditLoaded}/${auditTotal})"))
                    }
                } else if (auditEntries.isNotEmpty()) {
                    Text(
                        tr("已到最早", "No earlier entries"),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
                    )
                }
            }
        }
    }
}
