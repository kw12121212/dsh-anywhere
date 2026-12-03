package work.keepwriting.core.spike

import work.keepwriting.core.Json
import work.keepwriting.core.JsonString

/**
 * 0.4.3 聊天恢复探针组（dsbot043-chat-recovery），全部只读或写入前被拒：
 *  - 只读检视 state.bots[] 中 failures / sessionMissing 字段现状；
 *  - new-part 未知 Bot（botId="spike-nonexistent-bot-043"）：parts.js:5163 早于任何写入抛 Unknown Bot（channel.js:85 映射 bot/refused）；
 *  - new-part 非溢出空闲 Bot（仅在 state 含 imageLimits 且找到无 failures/无 blocked 且未工作的 Bot 时发出，遵守 spike-probe-precondition）：
 *    parts.js:5173 早于 startSwitch 抛 This conversation does not need an overflow recovery switch（bot/refused）；
 *  - recover-session 未知 Bot（botId="spike-nonexistent-bot-043"）：parts.js:5196 早于 resolveAgent 返回 bot/not-found Unknown Bot。
 * 遵守 spike-write-probes-non-mutating：绝不对真实 Bot 调用 recover-session，也不触发任何真实分段切换或会话替换。
 */
internal class ProbesRecovery043(
    private val post: (endpoint: String, payload: String) -> SpikeHttp.Response,
) {
    fun run(stateVal: Json.Value?) {
        val state = stateVal as? Json.Value.Object
        if (state == null) {
            fail("rec043-state", "state 不可用")
            return
        }
        val is043 = state.members["imageLimits"] is Json.Value.Object
        val bots = (state.members["bots"] as? Json.Value.Array)?.items.orEmpty()
            .mapNotNull { it as? Json.Value.Object }
        val workBots = ((state.members["work"] as? Json.Value.Object)?.members?.get("bots") as? Json.Value.Object)?.members?.keys.orEmpty()
        val withFailures = bots.count { it.members["failures"] is Json.Value.Object }
        val withSessionMissing = bots.count { it.members["sessionMissing"] is Json.Value.StringValue }
        info(
            "rec043-state-scan",
            "is043=$is043 bots=${bots.size} withFailures=$withFailures withSessionMissing=$withSessionMissing",
        )

        if (!is043) {
            info("rec043-probes", "跳过：远端 state 不含 imageLimits（旧版无 new-part / recover-session）")
            return
        }

        // 1. new-part 未知 Bot → bot/refused (Unknown Bot)
        recordRejected(
            label = "new-part-unknown-bot",
            endpoint = "new-part",
            payload = """{"botId":"spike-nonexistent-bot-043"}""",
            expectedCodes = setOf("bot/refused", "bot/not-found"),
        )

        // 2. recover-session 未知 Bot → bot/not-found (Unknown Bot)
        recordRejected(
            label = "recover-session-unknown-bot",
            endpoint = "recover-session",
            payload = """{"botId":"spike-nonexistent-bot-043"}""",
            expectedCodes = setOf("bot/not-found"),
        )

        // 3. new-part 非溢出空闲 Bot → bot/refused (This conversation does not need an overflow recovery switch)
        val nonOverflowBotId = bots.firstNotNullOfOrNull { bot ->
            val id = (bot.members["id"] as? Json.Value.StringValue)?.value?.takeIf { it.isNotEmpty() } ?: return@firstNotNullOfOrNull null
            if (id in workBots) return@firstNotNullOfOrNull null
            if (bot.members["blocked"] is Json.Value.Object) return@firstNotNullOfOrNull null
            if (bot.members["sessionMissing"] is Json.Value.StringValue) return@firstNotNullOfOrNull null
            val failures = bot.members["failures"] as? Json.Value.Object
            val hasOverflow = failures?.members?.values?.any { f ->
                ((f as? Json.Value.Object)?.members?.get("code") as? Json.Value.StringValue)?.value == "CONTEXT_WINDOW_EXCEEDED"
            } == true
            if (hasOverflow) return@firstNotNullOfOrNull null
            id
        }
        if (nonOverflowBotId != null) {
            recordRejected(
                label = "new-part-not-overflow",
                endpoint = "new-part",
                payload = """{"botId":${JsonString.of(nonOverflowBotId)}}""",
                expectedCodes = setOf("bot/refused"),
            )
        } else {
            info("rec043-new-part-not-overflow", "跳过：未找到空闲且无失败状态的 Bot 作为非溢出探针目标")
        }
    }

    private fun recordRejected(label: String, endpoint: String, payload: String, expectedCodes: Set<String>) {
        val res = try {
            post(endpoint, payload)
        } catch (e: Exception) {
            fail("rec043-$label", "请求异常 ${e.javaClass.simpleName}")
            return
        }
        dumpJson("49-rec043-$label", res)
        val root = Json.parse(res.bodyText()) as? Json.Value.Object
        val ok = (root?.members?.get("ok") as? Json.Value.BoolValue)?.value
        val err = root?.members?.get("error") as? Json.Value.Object
        val code = (err?.members?.get("code") as? Json.Value.StringValue)?.value
        val msg = (err?.members?.get("message") as? Json.Value.StringValue)?.value
        val line = "POST $endpoint ($label) → HTTP ${res.status} ok=$ok error.code=$code message=$msg"
        when {
            res.status == 200 && ok == false && code in expectedCodes -> pass("rec043-$label", line)
            res.status == 200 && ok == false && code == "bot/read-only" -> info("rec043-$label", "只读宿主拒绝：$line")
            ok == true -> fail("rec043-$label", "意外成功（需核查是否产生副作用）：$line")
            else -> fail("rec043-$label", "预期 HTTP 200 $expectedCodes：$line")
        }
    }
}
