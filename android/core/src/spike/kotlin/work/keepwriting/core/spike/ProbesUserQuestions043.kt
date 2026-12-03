package work.keepwriting.core.spike

import work.keepwriting.core.Json

/**
 * 0.4.3 DSH 提问与计划审阅探针组（dsbot043-user-questions），全部只读或写入前被拒：
 *  - 只读扫描 state.userQuestions 数组；
 *  - 仅在 state 含 userQuestions（0.4.3 前置条件）时，以不存在 sessionId/requestId 调用：
 *    1) session-question-answer {"sessionId":"session-spike-nonexistent-043","requestId":"req-spike-none","answers":[]}
 *    2) session-question-dismiss {"sessionId":"session-spike-nonexistent-043","requestId":"req-spike-none"}
 *    实测经 /api/bot 路由至 sessionControlsEndpoint 的可达性与错误码（预期 bot/not-found "Unknown session"，而非 Unknown endpoint）。
 * 遵守 spike-write-probes-non-mutating：绝不改动真实团队或会话状态。
 */
internal class ProbesUserQuestions043(
    private val post: (endpoint: String, payload: String) -> SpikeHttp.Response,
) {
    fun run(stateVal: Json.Value?) {
        val state = stateVal as? Json.Value.Object
        if (state == null) {
            fail("uq043-state", "state 不可用")
            return
        }
        val uq = state.members["userQuestions"] as? Json.Value.Array
        if (uq == null) {
            info("uq043-state", "跳过：远端 state 不含 userQuestions（旧版 DS-Bot）")
            return
        }
        pass("uq043-state", "userQuestions=${uq.items.size}")

        probeRejected(
            "answer-unknown",
            "session-question-answer",
            """{"sessionId":"session-spike-nonexistent-043","requestId":"req-spike-none","answers":[]}""",
            setOf("bot/not-found"),
        )
        probeRejected(
            "dismiss-unknown",
            "session-question-dismiss",
            """{"sessionId":"session-spike-nonexistent-043","requestId":"req-spike-none"}""",
            setOf("bot/not-found"),
        )
    }

    private fun probeRejected(label: String, endpoint: String, payload: String, expectedCodes: Set<String>) {
        val res = try {
            post(endpoint, payload)
        } catch (e: Exception) {
            fail("uq043-$label", "请求异常 ${e.javaClass.simpleName}")
            return
        }
        dumpJson("54-uq043-$label", res)
        val root = Json.parse(res.bodyText()) as? Json.Value.Object
        val ok = (root?.members?.get("ok") as? Json.Value.BoolValue)?.value
        val err = root?.members?.get("error") as? Json.Value.Object
        val code = (err?.members?.get("code") as? Json.Value.StringValue)?.value
        val msg = (err?.members?.get("message") as? Json.Value.StringValue)?.value
        val isUnknownEp = code == "bot/not-found" && msg?.contains("Unknown endpoint", ignoreCase = true) == true
        val safeMsg = if (code in expectedCodes && !isUnknownEp) msg else Sanitize.plain(msg ?: "", "err")
        val line = "POST $endpoint ($label) → HTTP ${res.status} ok=$ok error.code=$code message=$safeMsg"
        when {
            isUnknownEp -> fail("uq043-$label", "端点不可达：$line")
            res.status == 200 && ok == false && code in expectedCodes -> pass("uq043-$label", line)
            res.status == 200 && ok == false && code == "bot/read-only" -> info("uq043-$label", "只读宿主拒绝：$line")
            ok == true -> fail("uq043-$label", "意外成功（需核查副作用）：$line")
            else -> fail("uq043-$label", "预期 HTTP 200 $expectedCodes：$line")
        }
    }
}
