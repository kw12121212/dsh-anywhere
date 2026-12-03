package work.keepwriting.core.spike

import work.keepwriting.core.Json

/**
 * 0.4.3 暂停工作与群接力暂停探针组（dsbot043-paused-work），全部只读或写入前被拒：
 *  - 只读扫描 state.work.paused[] 与 state.rooms[].idlePaused 现状；
 *  - 仅在 state.work.paused 存在（0.4.3 前置条件）时，以不存在 id 调用：
 *    resume-work / cancel-work / resume-room-pause，验证全部早于任何写入返回 bot/stale。
 * 遵守 spike-write-probes-non-mutating：绝不对真实工作 id 或真实群调用写端点。
 */
internal class ProbesPausedWork043(
    private val post: (endpoint: String, payload: String) -> SpikeHttp.Response,
) {
    fun run(stateVal: Json.Value?) {
        val state = stateVal as? Json.Value.Object
        if (state == null) {
            fail("paused043-state", "state 不可用")
            return
        }
        val work = state.members["work"] as? Json.Value.Object
        val paused = work?.members?.get("paused") as? Json.Value.Array
        val rooms = (state.members["rooms"] as? Json.Value.Array)?.items.orEmpty().mapNotNull { it as? Json.Value.Object }
        val idlePausedRooms = rooms.count { it.members["idlePaused"] is Json.Value.Object }
        if (paused == null) {
            info("paused043-state", "跳过：远端 state.work 不含 paused（旧版 DS-Bot）")
            return
        }
        pass("paused043-state", "work.paused.size=${paused.items.size} idlePausedRooms=$idlePausedRooms")

        recordStale("resume-work-stale", "resume-work", """{"id":"spike-nonexistent-work-043"}""")
        recordStale("cancel-work-stale", "cancel-work", """{"id":"spike-nonexistent-work-043"}""")
        recordStale("resume-room-pause-stale", "resume-room-pause", """{"roomId":"spike-nonexistent-room-043"}""")
    }

    private fun recordStale(label: String, endpoint: String, payload: String) {
        val res = try {
            post(endpoint, payload)
        } catch (e: Exception) {
            fail("paused043-$label", "请求异常 ${e.javaClass.simpleName}")
            return
        }
        dumpJson("52-paused043-$label", res)
        val root = Json.parse(res.bodyText()) as? Json.Value.Object
        val ok = (root?.members?.get("ok") as? Json.Value.BoolValue)?.value
        val err = root?.members?.get("error") as? Json.Value.Object
        val code = (err?.members?.get("code") as? Json.Value.StringValue)?.value
        val msg = (err?.members?.get("message") as? Json.Value.StringValue)?.value
        val line = "POST $endpoint ($label) → HTTP ${res.status} ok=$ok error.code=$code message=${if (code == "bot/stale") msg else Sanitize.plain(msg ?: "", "err")}"
        when {
            res.status == 200 && ok == false && code == "bot/stale" -> pass("paused043-$label", line)
            res.status == 200 && ok == false && code == "bot/read-only" -> info("paused043-$label", "只读宿主拒绝：$line")
            ok == true -> fail("paused043-$label", "意外成功（需核查是否产生副作用）：$line")
            else -> fail("paused043-$label", "预期 HTTP 200 bot/stale：$line")
        }
    }
}
