package work.keepwriting.core.spike

import work.keepwriting.core.Json
import work.keepwriting.core.StagedAttachments

/**
 * 0.4.3 暂存图片与文件探针组（dsbot043-attachments），全部只读或写入前被拒：
 *  - state.imageLimits：检验 0.4.3 顶层键存在性、键集、上限数值与允许图片类型；
 *  - stage-image 写入前被拒：非法 mediaType（text/plain）与非法 base64（channel.js:1213,1225 早于 staged.set 返回 bot/invalid）；
 *  - stage-file 写入前被拒（仅在 state 含 imageLimits 时发出，遵守 spike-probe-precondition）：
 *    空文件名与非法 base64（channel.js:1242,1247 早于 stagedFiles.set 返回 bot/invalid；无 fileUploads 宿主回 bot/refused）；
 *  - send 写入前被拒：重复附件引用（channel.js:1259 返回 bot/invalid）与未知暂存 id（channel.js:1262,1264 早于 rt.load/sendUser 返回 bot/stale）。
 * 遵守 spike-write-probes-non-mutating：不暂存任何有效附件、不发出真实消息、不改动真实团队。
 */
internal class ProbesAttachments043(
    private val post: (endpoint: String, payload: String) -> SpikeHttp.Response,
) {
    fun run(stateVal: Json.Value?) {
        val state = stateVal as? Json.Value.Object
        if (state == null) {
            fail("att043-state", "state 不可用")
            return
        }
        val rawLimits = state.members["imageLimits"] as? Json.Value.Object
        val limits = StagedAttachments.decodeLimits(state)
        info(
            "att043-image-limits",
            "hasImageLimits=${rawLimits != null} keys=${rawLimits?.members?.keys?.sorted()} " +
                "maxImageBytes=${limits?.maxImageBytes} maxFileBytes=${limits?.maxFileBytes} " +
                "maxBatchBytes=${limits?.maxBatchBytes} mediaTypes=${limits?.mediaTypes?.sorted()}",
        )

        recordRejected("stage-image-bad-type", "stage-image", """{"mediaType":"text/plain","data":"AAAA"}""", setOf("bot/invalid"))
        recordRejected("stage-image-bad-b64", "stage-image", """{"mediaType":"image/png","data":"not-valid!!!"}""", setOf("bot/invalid"))

        if (rawLimits != null) {
            recordRejected("stage-file-empty-name", "stage-file", """{"name":"","data":""}""", setOf("bot/invalid", "bot/refused"))
            recordRejected("stage-file-bad-b64", "stage-file", """{"name":"a.txt","data":"not-valid!!!"}""", setOf("bot/invalid", "bot/refused"))
            recordRejected("send-dup-image", "send", """{"sessionId":"spike-none","text":"","images":["a","a"]}""", setOf("bot/invalid"))
            recordRejected("send-stale-image", "send", """{"sessionId":"spike-none","text":"","images":["spike-none"]}""", setOf("bot/stale"))
            recordRejected("send-stale-file", "send", """{"sessionId":"spike-none","text":"","files":["spike-none"]}""", setOf("bot/stale"))
        } else {
            info("att043-stage-file", "跳过：远端 state 不含 imageLimits（旧版无 stage-file/files 校验）")
        }
    }

    private fun recordRejected(label: String, endpoint: String, payload: String, expectedCodes: Set<String>) {
        val res = try {
            post(endpoint, payload)
        } catch (e: Exception) {
            fail("att043-$label", "请求异常 ${e.javaClass.simpleName}")
            return
        }
        dumpJson("48-att043-$label", res)
        val root = Json.parse(res.bodyText()) as? Json.Value.Object
        val ok = (root?.members?.get("ok") as? Json.Value.BoolValue)?.value
        val err = root?.members?.get("error") as? Json.Value.Object
        val code = (err?.members?.get("code") as? Json.Value.StringValue)?.value
        val msg = (err?.members?.get("message") as? Json.Value.StringValue)?.value
        val line = "POST $endpoint ($label) → HTTP ${res.status} ok=$ok error.code=$code message=$msg"
        when {
            res.status == 200 && ok == false && code in expectedCodes -> pass("att043-$label", line)
            res.status == 200 && ok == false && code == "bot/read-only" -> info("att043-$label", "只读宿主拒绝：$line")
            ok == true -> fail("att043-$label", "意外成功（需核查是否产生副作用）：$line")
            else -> fail("att043-$label", "预期 HTTP 200 $expectedCodes：$line")
        }
    }
}
