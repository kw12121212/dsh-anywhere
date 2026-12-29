package work.keepwriting.core.spike

import work.keepwriting.core.HarnessUrl
import work.keepwriting.core.Json
import work.keepwriting.core.SessionAuth
import work.keepwriting.core.Socks5Dialer
import work.keepwriting.core.TailnetRouting
import java.net.Socket
import java.nio.file.Files
import java.nio.file.Path
import java.util.Collections
import kotlin.system.exitProcess

/**
 * DS-Bot API spike（dsbot-api-spike）：用真实 dsh 验证 Android 原生调用 DS-Bot API
 * 的完整路径。复用 core 的 Socks5Dialer/TailnetRouting/HarnessUrl/SessionAuth——
 * 拨号原语、token 剥离与 401 判定都与生产路径同源。
 *
 * 环境变量（全部不回显原文）：
 *   DSH_SPIKE_TARGET   必填：dsh-url 输出的带 token tailscale 地址
 *   DSH_SPIKE_SOCKS5   可选：SOCKS5 代理 user:pass@host:port（RFC1929 认证）；
 *                      缺省时 tailnet 目标走平台直连（WSL 本机 tailscale 场景）
 *   DSH_SPIKE_DUMP     可选：dump 目录；"1" = 仓库外临时目录；缺省不落盘
 *   DSH_SPIKE_SEND     可选："1" 时对第一个主 Bot 发送一条 "hi" 验证 send 与
 *                      message/stream 事件（会触发真实模型调用，默认关闭）
 *   DSH_SPIKE_FEED_MS  可选：feed 订阅窗口毫秒（默认：开 send 时 90 秒，否则 25 秒）
 *
 * 退出码：0 = 全部通过；1 = 存在 FAIL；2 = 用法/环境错误。
 */
private var failures = 0
private var dumpDir: Path? = null

fun main() {
    val target = System.getenv("DSH_SPIKE_TARGET")
        ?: run {
            System.err.println("缺少 DSH_SPIKE_TARGET（dsh-url 输出的带 token 地址；不回显）")
            exitProcess(2)
        }
    if (!HarnessUrl.hasToken(target)) {
        System.err.println("DSH_SPIKE_TARGET 查询参数中没有 token（应为 dsh-url 的原始输出）")
        exitProcess(2)
    }
    val base = HarnessUrl.normalize(target)
    val socks5 = System.getenv("DSH_SPIKE_SOCKS5")
    val sendEnabled = System.getenv("DSH_SPIKE_SEND") == "1"
    val feedMs = System.getenv("DSH_SPIKE_FEED_MS")?.toLongOrNull()
        ?: if (sendEnabled) 90_000L else 25_000L

    dumpDir = when (val d = System.getenv("DSH_SPIKE_DUMP")) {
        null, "" -> null
        "1" -> Files.createTempDirectory("dsh-spike-dump-").also {
            info("dump", "原始响应（脱敏后）写入临时目录 ${it}（仓库外，不提交）")
        }
        else -> Files.createDirectories(Path.of(d))
    }

    // 拨号：有 SOCKS5 时 tailnet 目标走代理（复用生产 Socks5Dialer），其余直连。
    val dial: (String, Int) -> Socket = if (socks5 != null) {
        val at = socks5.lastIndexOf('@')
        if (at <= 0 || !socks5.contains(':')) {
            System.err.println("DSH_SPIKE_SOCKS5 形态应为 user:pass@host:port（Socks5Dialer 走 RFC1929 认证）")
            exitProcess(2)
        }
        val auth = socks5.substring(0, at)
        val host = socks5.substring(at + 1).substringBefore(':')
        val port = socks5.substring(at + 1).substringAfter(':').toIntOrNull()
        if (host.isEmpty() || port == null || !auth.contains(':')) {
            System.err.println("DSH_SPIKE_SOCKS5 形态应为 user:pass@host:port")
            exitProcess(2)
        }
        info("dial", "tailnet 目标经 SOCKS5 $host:$port；其余直连")
        val d = Socks5Dialer(host, port, auth.substringBefore(':'), auth.substringAfter(':'))
        TailnetRouting.splitDial(tailnet = d::connect)
    } else {
        info("dial", "未配置 SOCKS5：全部直连（WSL 本机 tailscale 场景）；Host=${uriOf(base).host}")
        TailnetRouting.splitDial(tailnet = TailnetRouting::directConnect)
    }
    val http = SpikeHttp(dial)

    // ---- 1. 带 token 地址建立 dsh-auth 会话 ----
    val jar = mutableMapOf<String, String>() // name -> value（只在内存）
    fun jarHeader(): String? = jar.entries.joinToString("; ") { "${it.key}=${it.value}" }.ifEmpty { null }
    var tokenStatus = -1
    var redirects = 0
    var url = target
    try {
        while (true) {
            val res = http.request("GET", url, listOfNotNull(jarHeader()?.let { "Cookie" to it }))
            res.headers.filter { it.first.equals("Set-Cookie", ignoreCase = true) }.forEach { (_, v) ->
                val name = v.substringBefore('=').trim()
                val value = v.substringAfter('=', "").substringBefore(';').trim()
                if (name.isNotEmpty() && value.isNotEmpty()) jar[name] = value
                dump("01-auth-setcookie-${jar.size}", Sanitize.setCookieLine(v))
            }
            if (res.status in 301..308 && redirects < 5) {
                val loc = res.header("Location")
                if (!loc.isNullOrEmpty()) {
                    dump("01-auth-redirect-$redirects", "Location: ${Sanitize.url(loc)}")
                    url = resolve(base, loc)
                    redirects++
                    continue
                }
            }
            tokenStatus = res.status
            dump("01-auth-final", "status=${res.status} redirects=$redirects\nbody=${Sanitize.plain(res.bodyText(), "page")}")
            break
        }
    } catch (e: Exception) {
        fail("auth-token-session", "请求失败: ${e.javaClass.simpleName} ${Sanitize.plain(e.message ?: "", "err")}")
        exitProcess(1)
    }
    val authCookies = jar.keys.filter { it.startsWith("dsh-auth") }
    if (tokenStatus == 200 && authCookies.isNotEmpty()) {
        // cookie 名含随机成分，与值一样按凭据形态对待：只报数量，不报名
        pass("auth-token-session", "HTTP 200；取得 dsh-auth 会话 cookie ×${authCookies.size}（名称与值均不回显），重定向 $redirects 次")
    } else {
        fail("auth-token-session", "终态 HTTP $tokenStatus，dsh-auth cookie 数=${authCookies.size}")
    }
    val cookieHeader = jar.entries.joinToString("; ") { "${it.key}=${it.value}" }
    val jsonHeaders = listOf("Cookie" to cookieHeader, "Content-Type" to "application/json")

    // normalize 产出的根路径带尾部 "/"，直接拼接会出现 "//api/bot"——dsh 的 /api 前缀
    // 路由要求路径以 "/api/" 开头，双斜杠会静默落到 SPA 静态兜底（POST→405 GET,HEAD）。
    val apiBase = base.trimEnd('/')

    fun post(endpoint: String, payload: String, headers: List<Pair<String, String>> = jsonHeaders): SpikeHttp.Response =
        http.request("POST", "$apiBase/api/bot", headers, "{\"endpoint\":\"$endpoint\",\"payload\":$payload}".toByteArray(Charsets.UTF_8))

    // ---- 2. state 全量 ----
    var revision: String? = null
    var liveKey: String? = null
    var firstBotId: String? = null
    var firstBotSession: String? = null
    var firstRoomId: String? = null
    var allBotIds: List<String> = emptyList()
    val stateRes = post("state", "{\"locale\":\"zh-CN\"}")
    dumpJson("02-state-full", stateRes)
    val stateVal = parseOk("api-state-full", stateRes)
    if (stateVal != null) {
        val obj = stateVal as? Json.Value.Object
        revision = (obj?.members?.get("revision") as? Json.Value.NumberValue)?.raw
            ?: (obj?.members?.get("revision") as? Json.Value.StringValue)?.value
        liveKey = (obj?.members?.get("liveKey") as? Json.Value.StringValue)?.value
        val bots = obj?.members?.get("bots") as? Json.Value.Array
        val rooms = obj?.members?.get("rooms") as? Json.Value.Array
        firstBotId = bots?.items?.firstOrNull()?.let { (it as? Json.Value.Object)?.members?.get("id") as? Json.Value.StringValue }?.value
        firstBotSession = bots?.items?.firstOrNull()?.let { (it as? Json.Value.Object)?.members?.get("sessionId") as? Json.Value.StringValue }?.value
        allBotIds = bots?.items?.mapNotNull { ((it as? Json.Value.Object)?.members?.get("id") as? Json.Value.StringValue)?.value }.orEmpty()
        firstRoomId = rooms?.items?.firstOrNull()?.let { (it as? Json.Value.Object)?.members?.get("id") as? Json.Value.StringValue }?.value
        val topKeys = obj?.members?.keys?.joinToString(",") ?: ""
        if (revision != null && bots != null && rooms != null) {
            pass("api-state-full", "revision=$revision；bots=${bots.items.size}、rooms=${rooms.items.size}；顶层键: $topKeys")
        } else {
            fail("api-state-full", "结构缺失：revision/bots/rooms 不全（revision=$revision）")
        }
    }

    // ---- 3. state 增量（since / live → unchanged）----
    if (revision != null) {
        // 活跃团队的 revision 会被其它客户端并发推进（lesson since-live-toctou-18fcd3）：
        // 响应带新 revision 且与请求的不同时，更新 revision/liveKey 后用新 revision 重试（首次之外至多 5 次）；
        // 仅当响应 revision 与请求相同（或缺失）且仍无 unchanged=true 时 FAIL，不把「缺 unchanged」放宽为通过。
        // 重试循环内自行解析响应（状态码/JSON/ok），不得调用会在非 200 或 ok!=true 时立即 fail(...) 的
        // parseOk(...)；循环结束后只输出恰好 1 条 PASS 或 1 条 FAIL。
        val maxRetries = 5
        class DeltaRead(
            val status: Int,
            val ok: Boolean?,
            val revision: String?,
            val unchanged: Boolean?,
            val liveKey: String?,
            val keys: Set<String>?,
            val hasValue: Boolean,
            val parseError: String?,
        )
        fun readDelta(res: SpikeHttp.Response): DeltaRead {
            if (res.status != 200) return DeltaRead(res.status, null, null, null, null, null, false, null)
            val root = Json.parse(res.bodyText()) as? Json.Value.Object
                ?: return DeltaRead(res.status, null, null, null, null, null, false, "响应不是合法 JSON 对象")
            val ok = (root.members["ok"] as? Json.Value.BoolValue)?.value
            val value = root.members["value"] as? Json.Value.Object
                ?: return DeltaRead(res.status, ok, null, null, null, null, false, "返回结构无 value 对象")
            val rev = (value.members["revision"] as? Json.Value.NumberValue)?.raw
                ?: (value.members["revision"] as? Json.Value.StringValue)?.value
            return DeltaRead(
                status = res.status,
                ok = ok,
                revision = rev,
                unchanged = (value.members["unchanged"] as? Json.Value.BoolValue)?.value,
                liveKey = (value.members["liveKey"] as? Json.Value.StringValue)?.value,
                keys = value.members.keys.toSet(),
                hasValue = true,
                parseError = null,
            )
        }
        fun postDelta(body: String, dumpName: String): DeltaRead {
            val res = post("state", body)
            dumpJson(dumpName, res)
            return readDelta(res)
        }
        fun deltaFailure(d: DeltaRead, reqRev: String?, attempts: Int): String {
            val detail = when {
                d.parseError != null -> d.parseError
                d.status != 200 -> "HTTP ${d.status}（期望 200）"
                !d.hasValue -> "返回结构无 value 对象"
                d.ok != true -> "ok=${d.ok}（期望 true）"
                else -> "unchanged=${d.unchanged}（期望 true；revision 未变化）"
            }
            return "尝试 $attempts 次；请求 revision=$reqRev，响应 revision=${d.revision ?: "<缺>"}；$detail"
        }

        // api-state-since：用当前已知 revision 发 since；revision 被并发推进则更新后重试
        var sinceAttempts = 0
        var sinceReqRev: String? = null
        var sinceRes: DeltaRead? = null
        while (true) {
            sinceAttempts++
            sinceReqRev = revision
            val d = postDelta("{\"since\":${revision!!}}", "03-state-since")
            sinceRes = d
            if (d.status == 200 && d.ok == true && d.hasValue && d.unchanged == true) break
            if (d.status == 200 && d.ok == true && d.hasValue && d.revision != null && d.revision != sinceReqRev && sinceAttempts <= maxRetries) {
                revision = d.revision
                if (d.liveKey != null) liveKey = d.liveKey
                continue
            }
            break
        }
        val sd = sinceRes!!
        if (sd.status == 200 && sd.ok == true && sd.hasValue && sd.unchanged == true) {
            // 从 since 响应拿到 liveKey 更新供下一步（api-state-since-live）用；缺失时沿用 state 全量的 liveKey
            if (sd.liveKey != null) liveKey = sd.liveKey
            pass("api-state-since", "unchanged=true，liveKey 字段${if (sd.liveKey != null) "存在" else "缺失"}；尝试 $sinceAttempts 次")
        } else {
            fail("api-state-since", deltaFailure(sd, sinceReqRev, sinceAttempts))
        }

        // api-state-since-live：以当前 revision 与 liveKey 发 since+live；revision 被并发推进时同样更新后重试
        if (liveKey != null) {
            var liveAttempts = 0
            var liveReqRev: String? = null
            var liveRes: DeltaRead? = null
            while (true) {
                liveAttempts++
                liveReqRev = revision
                val lk = liveKey!!
                val d = postDelta("{\"since\":${revision!!},\"live\":\"${lk.replace("\"", "\\\"")}\"}", "03-state-since-live")
                liveRes = d
                if (d.status == 200 && d.ok == true && d.hasValue && d.unchanged == true) break
                if (d.status == 200 && d.ok == true && d.hasValue && d.revision != null && d.revision != liveReqRev && liveAttempts <= maxRetries) {
                    revision = d.revision
                    if (d.liveKey != null) liveKey = d.liveKey
                    continue
                }
                break
            }
            val ld = liveRes!!
            if (ld.status == 200 && ld.ok == true && ld.hasValue && ld.unchanged == true) {
                if (ld.liveKey != null) liveKey = ld.liveKey
                if (ld.keys == setOf("revision", "unchanged", "liveKey")) {
                    pass("api-state-since-live", "since+live 全命中：仅返回 {revision, unchanged, liveKey}，无 live 字段；尝试 $liveAttempts 次")
                } else {
                    pass("api-state-since-live", "since+live：unchanged=true 且返回 ${ld.keys?.joinToString(",")}（live 键已翻新，字段集重新下发）；尝试 $liveAttempts 次")
                }
            } else {
                fail("api-state-since-live", "keys=${ld.keys?.joinToString(",")}；${deltaFailure(ld, liveReqRev, liveAttempts)}")
            }
        }
    }

    // ---- 4. chat 条目 ----
    if (firstBotId != null) {
        val chatRes = post("chat", "{\"botId\":\"$firstBotId\"}")
        dumpJson("04-chat-page", chatRes)
        val chatVal = parseOk("api-chat", chatRes)
        val items = (chatVal as? Json.Value.Object)?.members?.get("items") as? Json.Value.Array
        if (items != null) {
            val kinds = items.items.mapNotNull { (it as? Json.Value.Object)?.members?.get("kind") as? Json.Value.StringValue }
                .groupingBy { it.value }.eachCount()
            pass("api-chat", "bot=$firstBotId 条目数=${items.items.size}；kind 分布=$kinds（文本已脱敏入 dump）")
        } else {
            fail("api-chat", "返回结构无 items 数组（keys=${(chatVal as? Json.Value.Object)?.members?.keys?.joinToString(",")}）")
        }
    }

    // ---- 5. update-check 版本来源 ----
    val verRes = post("update-check", "{}")
    dumpJson("05-update-check", verRes)
    val verVal = parseOk("version-update-check", verRes) as? Json.Value.Object
    val dsbotVer = (verVal?.members?.get("current") as? Json.Value.StringValue)?.value
    val dshVer = ((verVal?.members?.get("dsh") as? Json.Value.Object)?.members?.get("current") as? Json.Value.StringValue)?.value
    if (dsbotVer != null && dshVer != null) {
        pass("version-update-check", "DS-Bot value.current=$dsbotVer；dsh 版本 value.dsh.current=$dshVer")
    } else {
        fail("version-update-check", "版本字段缺失：current=$dsbotVer dsh.current=$dshVer")
    }

    // ---- 5b. DS-Bot 0.3.10 新端点盘点（dsbot-baseline-0310）----
    Probes0310 { endpoint, payload -> post(endpoint, payload) }.run(firstBotId, firstBotSession, firstRoomId, allBotIds)

    // ---- 5c. 能力（dsbot-capabilities）：state 形态只读 + 写端点错误形态 ----
    ProbesCapabilities { endpoint, payload -> post(endpoint, payload) }.run()

    // ---- 5d. 连接器与邮箱（dsbot-connectors-mail）：state 形态只读 + 导入扫描计数 + 写端点错误形态 ----
    ProbesConnectors { endpoint, payload -> post(endpoint, payload) }.run()

    // ---- 5e. IM 接入（dsbot-im-bridges）：state.im/imStatus 形态只读 + 写端点错误形态 ----
    ProbesIm { endpoint, payload -> post(endpoint, payload) }.run()

    // ---- 5f. 本地 Agent（dsbot-local-agents）：local-agents 只读 + 写端点错误形态（不调 local-agent-models） ----
    ProbesLocalAgents { endpoint, payload -> post(endpoint, payload) }.run()

    // ---- 5g. 模型服务商（dsbot-models-providers）：providers 只读 + 写端点错误形态（不调 provider-models） ----
    ProbesProviders { endpoint, payload -> post(endpoint, payload) }.run()

    // ---- 5h. 定时任务（dsbot-schedules）：schedules 只读 + 写端点错误形态 ----
    ProbesSchedules { endpoint, payload -> post(endpoint, payload) }.run()

    // ---- 5i. 密钥设置与落盘加密（dsbot-secrets-settings）：state/secret-store 只读 + 写端点错误形态 ----
    ProbesSecrets { endpoint, payload -> post(endpoint, payload) }.run()

    // ---- 5j. 关于 DS Bot 与诊断（dsbot-system-about）：update-check/repo-stars/diagnostics/diagnostics-log 只读 ----
    ProbesSystem { endpoint, payload -> post(endpoint, payload) }.run()

    // ---- 5k. 用量（dsbot-usage）：usage/usage-summary 只读（不记名称与数值） ----
    ProbesUsage { endpoint, payload -> post(endpoint, payload) }.run(firstBotId)

    // ---- 5l. 后台任务详情（dsbot-bot-task-detail）：bot-task-read/bot-task-send 只读探针 ----
    ProbesBotTask { endpoint, payload -> post(endpoint, payload) }.run(stateVal, firstBotId)

    // ---- 5m. DeepSeek 服务（dsbot-deepseek-services）：deepseek-services 只读 + 非法参数错误形态 ----
    ProbesDeepSeekServices { endpoint, payload -> post(endpoint, payload) }.run()

    // ---- 5n. General 高级项（dsbot-general-advanced）：state.prefs 高级键只读 + backgroundAfterSec 越界错误形态 ----
    ProbesGeneralAdvanced { endpoint, payload -> post(endpoint, payload) }.run(stateVal)

    // ---- 5o. 群轮次（dsbot-group-rounds）：room-chat 轮次呈现 + group-rows/group-relay-replies/changes-check 只读形态 ----
    ProbesGroupRounds { endpoint, payload -> post(endpoint, payload) }.run(stateVal)

    // ---- 5p. 电脑操控设置（dsbot-computer-settings）：state.computer/computer-system-status 只读 + 写端点错误形态（不开关、不重试） ----
    ProbesComputer { endpoint, payload -> post(endpoint, payload) }.run(stateVal, firstBotId)

    // ---- 5q. 群内搜索（dsbot-group-search）：group-search 只读形态 + 分页 + 未知群错误 ----
    ProbesGroupSearch { endpoint, payload -> post(endpoint, payload) }.run(stateVal)

    // ---- 5r. MCP 访问（dsbot-mcp-access）：live mcp 只读形态 + 写入前被拒的错误形态（不开关、不改端口、不新建客户端） ----
    ProbesMcp { endpoint, payload -> post(endpoint, payload) }.run(stateVal)

    // ---- 5s. 群共享待办与任务看板（dsbot-room-todos-tasks）：rooms[].todos/tasks 只读形态 + 写端点在落盘前被拒的错误形态 ----
    ProbesRoomBoard { endpoint, payload -> post(endpoint, payload) }.run(stateVal)

    // ---- 5t. DS-Bot 0.4.3 兼容（dsbot-compat-043）：feed 轮换与 Last-Event-ID 续传、provider-detail 只读形态与写入前被拒的 provider-save ----
    Probes043("$apiBase/api/bot/feed", cookieHeader, http, dial) { endpoint, payload -> post(endpoint, payload) }.run()

    // ---- 5u. 模型代审批状态（dsbot043-approval-review）：state.approvalReviews/permissions/prefs 只读形态与 set-prefs approvalModel 写入前被拒 ----
    ProbesApprovalReview { endpoint, payload -> post(endpoint, payload) }.run(stateVal)

    // ---- 5v. 0.4.3 暂存图片与文件（dsbot043-attachments）：state.imageLimits 只读形态与 stage-image/stage-file/send 写入前被拒 ----
    ProbesAttachments043 { endpoint, payload -> post(endpoint, payload) }.run(stateVal)

    // ---- 5w. 0.4.3 聊天恢复（dsbot043-chat-recovery）：failures/sessionMissing 只读形态与 new-part/recover-session 写入前被拒 ----
    ProbesRecovery043 { endpoint, payload -> post(endpoint, payload) }.run(stateVal)

    // ---- 5x. 0.4.3 统一收件箱（dsbot043-inbox）：state 全量与增量 live.inbox 只读形态 ----
    ProbesInbox043 { endpoint, payload -> post(endpoint, payload) }.run(stateVal, revision)

    // ---- 5y. 0.4.3 增量同步（dsbot043-live-sync）：botTails、work.activeRooms 与 room-chat {after: tip} 只读形态 ----
    ProbesLiveSync043 { endpoint, payload -> post(endpoint, payload) }.run(stateVal, revision, firstRoomId)

    // ---- 5z. 0.4.3 暂停工作与群接力暂停（dsbot043-paused-work）：只读扫描与不存在 id 的 bot/stale 拒绝 ----
    ProbesPausedWork043 { endpoint, payload -> post(endpoint, payload) }.run(stateVal)

    // ---- 5aa. 0.4.3 排队与插话、转后台（dsbot043-queue-steer）：只读扫描与不存在 id 端点可达性实测 ----
    ProbesQueueSteer043 { endpoint, payload -> post(endpoint, payload) }.run(stateVal)

    // ---- 5ab. 0.4.3 DSH 提问与计划审阅（dsbot043-user-questions）：只读扫描与不存在 id 端点可达性实测 ----
    ProbesUserQuestions043 { endpoint, payload -> post(endpoint, payload) }.run(stateVal)

    // ---- 5ac. 0.4.3 外部 API（dsbot043-api-access）：只读扫描 live.api 与 api-audit，写端点只取写入前被拒形态 ----
    ProbesApi043 { endpoint, payload -> post(endpoint, payload) }.run(stateVal)

    // ---- 5ad. 0.4.3 外观（dsbot043-appearance）：prefs themes/appearance 与 bots/rooms background 只读形态、background-picture 只读，写端点只取写入前被拒形态 ----
    ProbesAppearance043 { endpoint, payload -> post(endpoint, payload) }.run(stateVal)

    // ---- 5ae. 0.4.3 外部密钥引用（dsbot043-external-secrets）：external 条目键集与状态只读、secret-refresh-external 空参应答，写端点只取写入前被拒形态 ----
    ProbesExternalSecrets043 { endpoint, payload -> post(endpoint, payload) }.run(stateVal)

    // ---- 5af. 0.4.3 本地 Agent 配置档（dsbot043-local-agent-profiles）：local-agents 顶层 profiles 键集与 supportsProfiles 只读，写端点只取写入前被拒形态 ----
    ProbesLocalAgentProfiles043 { endpoint, payload -> post(endpoint, payload) }.run()

    // ---- 5ag. 0.4.3 Agent 预设与群头像（dsbot043-presets-room-avatar）：presets/state 键集与 avatar 只读，写端点只取写入前被拒形态 ----
    ProbesPresetsRoomAvatar043 { endpoint, payload -> post(endpoint, payload) }.run(stateVal)

    // ---- 5ah. 0.4.3 语音听写（dsbot043-voice-input）：live.speech 键、speech-catalog（READS）形态、speech-transcribe 错误形态与一次最小真实转写 ----
    ProbesSpeech043 { endpoint, payload -> post(endpoint, payload) }.run(stateVal)

    // ---- 5ai. DS-Bot 0.4.7 兼容基线（dsbot-compat-047）：update-check 基准断言、state 新键只读、
    // 退役端点（bot-move-to-background/bot-stop-task/bot-task-send）错误形态、new-part/folder-mkdir/session-mentions 写入前被拒形态 ----
    ProbesCompat047 { endpoint, payload -> post(endpoint, payload) }.run(stateVal)

    // ---- 5aj. DSH 0.4.0-rc.1 直连只读探针（dsh-040-dsbot-0415-compat）：session/prompt、session/attachment、uploadFileBinary、/api/file、/api/__gw-login-check（HEAD）----
    ProbesDsh04(apiBase, cookieHeader, http).run()

    // ---- 5ak. 像素办公室只读取证（pixel-specs-and-tech）：未登记端点的错误形态与只读形态、三端现行请求体是否被拒、上传路由可达性 ----
    ProbesPixelOffice({ endpoint, payload -> post(endpoint, payload) }, { path, headers, body -> http.request("POST", "$apiBase$path", headers, body) }, cookieHeader).run(stateVal)

    // ---- 6. send（可选）+ feed SSE 订阅 ----
    // feed 先在后台线程订阅，再 send——流式回复的 stream start/chunk/end 紧跟 send
    // 触发，订阅晚了就会错过；证据收齐（hello + stream + message/live）即提前收窗。
    val feedEvents = Collections.synchronizedList(mutableListOf<String>())
    val feedFrames = Collections.synchronizedList(mutableListOf<String>())
    val feedStart = System.currentTimeMillis()
    val deadline = feedStart + feedMs
    val feedThread = Thread {
        try {
            http.feed(
                "$apiBase/api/bot/feed",
                listOf("Cookie" to cookieHeader),
                stop = {
                    System.currentTimeMillis() >= deadline ||
                        (sendEnabled && feedEvents.contains("hello") &&
                            feedEvents.contains("stream") &&
                            (feedEvents.contains("message") || feedEvents.contains("live")) &&
                            // 0.3.10：Bot 回复落定后才发 notice（kind=message），收到再收窗
                            feedEvents.contains("notice"))
                },
            ) { event, data ->
                feedEvents.add(event)
                feedFrames.add("event: $event\ndata: ${Sanitize.json(data)}")
            }
        } catch (_: Exception) {
            // 订阅窗口异常在汇总检查里呈现
        }
    }
    feedThread.isDaemon = true
    feedThread.start()
    // 等 hello 到达再 send，确保订阅生效
    val helloWait = System.currentTimeMillis() + 10_000
    while (!feedEvents.contains("hello") && System.currentTimeMillis() < helloWait) Thread.sleep(100)

    if (sendEnabled && firstBotSession != null) {
        val sendRes = post("send", "{\"sessionId\":\"$firstBotSession\",\"text\":\"hi\"}")
        dumpJson("06-send", sendRes)
        val sendVal = parseOk("api-send", sendRes)
        if ((sendVal as? Json.Value.BoolValue)?.value == true) {
            pass("api-send", "sessionId=$firstBotSession 文本已投递（ok=true），feed 订阅中等待事件")
        }
    } else if (sendEnabled) {
        fail("api-send", "state 里没有可用的 Bot sessionId")
    }

    feedThread.join(feedMs + 15_000)
    feedFrames.forEachIndexed { i, f -> dump("07-feed-frame-$i", f) }
    val names = feedEvents.distinct()
    // 0.3.10：feed 的 hello 事件携带 api 与 notices 游标（boot/seq），notice/room 是新事件
    feedFrames.firstOrNull { it.startsWith("event: hello\n") }?.let { frame ->
        val hello = Json.parse(frame.substringAfter("data: ")) as? Json.Value.Object
        info("feed-hello-fields", "hello 键=${hello?.members?.keys?.joinToString(",")}")
    }
    info("feed-new-events", "notice=${feedEvents.count { it == "notice" }} room=${feedEvents.count { it == "room" }}（窗口内有活动才会出现）")
    if (names.contains("hello")) {
        pass("feed-events", "事件=${names.joinToString(",")}（窗口 ${System.currentTimeMillis() - feedStart}ms）")
    } else {
        fail("feed-events", "未收到 hello 事件（事件=${names.joinToString(",")}）")
    }

    // ---- 7. 401/403 触发条件 ----
    val noCookie = http.request("POST", "$apiBase/api/bot", listOf("Content-Type" to "application/json"),
        "{\"endpoint\":\"state\",\"payload\":{}}".toByteArray(Charsets.UTF_8))
    dumpText("08-401-no-cookie", noCookie)
    if (noCookie.status == 401) {
        val expired = SessionAuth.isSessionExpired(noCookie.status, noCookie.header("Content-Type"), noCookie.bodyText())
        pass("err-401-no-cookie", "无 cookie POST /api/bot → 401；固定失效标记=${if (expired) "匹配" else "不匹配"}")
    } else {
        fail("err-401-no-cookie", "无 cookie 期望 401，实际 ${noCookie.status}")
    }

    val wrongHost = http.request("POST", "$apiBase/api/bot",
        listOf("Host" to "spike-invalid-host.example", "Content-Type" to "application/json"),
        "{\"endpoint\":\"state\",\"payload\":{}}".toByteArray(Charsets.UTF_8))
    dumpText("09-wrong-host", wrongHost)
    check4xx("err-wrong-host", wrongHost, "Host 与 trusted-host 不一致")

    val crossOrigin = http.request("POST", "$apiBase/api/bot",
        listOf("Cookie" to cookieHeader, "Content-Type" to "application/json", "Origin" to "https://spike-origin.example"),
        "{\"endpoint\":\"state\",\"payload\":{}}".toByteArray(Charsets.UTF_8))
    dumpText("10-cross-origin", crossOrigin)
    // 记录性质：原生请求本就不带 Origin；带跨站 Origin 的行为只作事实记录。
    info("err-cross-origin", "带跨站 Origin + 有效 cookie → HTTP ${crossOrigin.status}（${if (crossOrigin.status in 200..299) "未拦截" else "被拦截"}；原生路径不带 Origin，此项仅记录）")

    dumpDir?.let { Files.writeString(it.resolve("report.txt"), "DS-Bot API spike @ ${Sanitize.url(base)}\n") }
    info("summary", "dump=${dumpDir?.toString() ?: "<未开启>"}；FAIL=$failures")
    if (failures > 0) exitProcess(1)
    println("SPIKE PASS")
}

// ---- 报告与 dump 辅助 ----

private fun uriOf(url: String) = java.net.URI(url)

private fun resolve(base: String, location: String): String {
    val loc = location.trim()
    return if (loc.startsWith("http://") || loc.startsWith("https://")) loc
    else base.trimEnd('/') + if (loc.startsWith("/")) loc else "/$loc"
}

internal fun parseOk(check: String, res: SpikeHttp.Response): Json.Value? {
    if (res.status != 200) {
        fail(check, "HTTP ${res.status}（期望 200）")
        return null
    }
    val root = Json.parse(res.bodyText())
    if (root == null) {
        fail(check, "响应不是合法 JSON")
        return null
    }
    val obj = root as? Json.Value.Object
    val ok = obj?.members?.get("ok")
    if (ok is Json.Value.BoolValue && ok.value) {
        return obj.members["value"] ?: Json.Value.NullValue
    }
    val err = obj?.members?.get("error") as? Json.Value.Object
    fail(check, "ok=false：code=${(err?.members?.get("code") as? Json.Value.StringValue)?.value} message=${Sanitize.plain((err?.members?.get("message") as? Json.Value.StringValue)?.value ?: "", "err")}")
    return null
}

private fun check4xx(check: String, res: SpikeHttp.Response, what: String) {
    if (res.status in 400..499) pass(check, "$what → HTTP ${res.status}")
    else fail(check, "$what 期望 4xx，实际 ${res.status}")
}

internal fun pass(check: String, detail: String) = println("PASS $check — $detail")

internal fun fail(check: String, detail: String) {
    failures++
    println("FAIL $check — $detail")
}

internal fun info(check: String, detail: String) = println("INFO $check — $detail")

internal fun dumpJson(name: String, res: SpikeHttp.Response) {
    val dir = dumpDir ?: return
    val body = if (res.header("Content-Type")?.contains("json") == true) Sanitize.json(res.bodyText()) else Sanitize.plain(res.bodyText())
    Files.writeString(dir.resolve(name.sanitizeFile()), "HTTP ${res.status}\n$body\n")
}

private fun dumpText(name: String, res: SpikeHttp.Response) {
    val dir = dumpDir ?: return
    Files.writeString(
        dir.resolve(name.sanitizeFile()),
        "HTTP ${res.status} ${res.reason}\n${res.headers.joinToString("\n") { (k, v) ->
            if (k.equals("Set-Cookie", true)) "$k: ${Sanitize.setCookieLine(v)}" else "$k: $v"
        }}\n\n${Sanitize.plain(res.bodyText(), "body")}\n",
    )
}

internal fun dump(name: String, content: String) {
    val dir = dumpDir ?: return
    Files.writeString(dir.resolve(name.sanitizeFile()), content + "\n")
}

private fun String.sanitizeFile(): String = replace(Regex("[^A-Za-z0-9._-]"), "_") + ".txt"
