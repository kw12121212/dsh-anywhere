package work.keepwriting.core.spike

import work.keepwriting.core.Json

/**
 * 0.4.3 忙碌时排队、插话与转后台探针组（dsbot043-queue-steer），全部只读或写入前被拒：
 *  - 只读扫描 state.sessionQueues 与 state.work.canBackground；
 *  - 仅在 state 含 sessionQueues（0.4.3 前置条件）时，以不存在 id 调用：
 *    1) bot-steer-queue {"sessionId":"session-spike-nonexistent-043"} → bot/not-found ("Unknown Bot session")
 *    2) bot-move-to-background {"botId":"spike-nonexistent-bot-043"} → bot/not-found（0.4.3）或
 *       bot/unsupported（0.4.5+ 退役：per-Bot 后台任务会话整体退役 #2808，端点恒回
 *       "Moving a live turn to a background task has been retired.…"，与 botId 是否存在无关）
 *    3) session-queue-update {"sessionId":"session-spike-nonexistent-043","itemId":"x","action":{"kind":"remove"}}
 *       实测经 /api/bot 的可达性与错误码（预期 bot/not-found "Unknown session"，而非 Unknown endpoint）。
 * 遵守 spike-write-probes-non-mutating：绝不对真实 Bot/会话触发插话、删除、编辑或转后台。
 */
internal class ProbesQueueSteer043(
    private val post: (endpoint: String, payload: String) -> SpikeHttp.Response,
) {
    fun run(stateVal: Json.Value?) {
        val state = stateVal as? Json.Value.Object
        if (state == null) {
            fail("qs043-state", "state 不可用")
            return
        }
        val queues = state.members["sessionQueues"] as? Json.Value.Object
        val canBg = (state.members["work"] as? Json.Value.Object)?.members?.get("canBackground") as? Json.Value.Object
        if (queues == null && canBg == null) {
            info("qs043-state", "跳过：远端 state 不含 sessionQueues 与 work.canBackground（旧版 DS-Bot）")
            return
        }
        pass("qs043-state", "sessionQueues=${queues?.members?.size} canBackground=${canBg?.members?.size}")

        probeRejected(
            "bot-steer-queue-unknown",
            "bot-steer-queue",
            """{"sessionId":"session-spike-nonexistent-043"}""",
            setOf("bot/not-found"),
        )
        probeRejected(
            "bot-move-to-background-unknown",
            "bot-move-to-background",
            """{"botId":"spike-nonexistent-bot-043"}""",
            // 0.4.3：未知 Bot → bot/not-found；0.4.5+：端点退役 → bot/unsupported（与 botId 无关）
            setOf("bot/not-found", "bot/unsupported"),
        )
        probeRejected(
            "session-queue-update-unknown",
            "session-queue-update",
            """{"sessionId":"session-spike-nonexistent-043","itemId":"spike-none","action":{"kind":"remove"}}""",
            setOf("bot/not-found", "bot/invalid"),
        )
    }

    private fun probeRejected(label: String, endpoint: String, payload: String, expectedCodes: Set<String>) {
        val res = try {
            post(endpoint, payload)
        } catch (e: Exception) {
            fail("qs043-$label", "请求异常 ${e.javaClass.simpleName}")
            return
        }
        dumpJson("53-qs043-$label", res)
        val root = Json.parse(res.bodyText()) as? Json.Value.Object
        val ok = (root?.members?.get("ok") as? Json.Value.BoolValue)?.value
        val err = root?.members?.get("error") as? Json.Value.Object
        val code = (err?.members?.get("code") as? Json.Value.StringValue)?.value
        val msg = (err?.members?.get("message") as? Json.Value.StringValue)?.value
        val safeMsg = if (code in expectedCodes) msg else Sanitize.plain(msg ?: "", "err")
        val line = "POST $endpoint ($label) → HTTP ${res.status} ok=$ok error.code=$code message=$safeMsg"
        when {
            res.status == 200 && ok == false && code in expectedCodes -> pass("qs043-$label", line)
            res.status == 200 && ok == false && code == "bot/read-only" -> info("qs043-$label", "只读宿主拒绝：$line")
            ok == true -> fail("qs043-$label", "意外成功（需核查副作用）：$line")
            else -> fail("qs043-$label", "预期 HTTP 200 $expectedCodes：$line")
        }
    }
}
