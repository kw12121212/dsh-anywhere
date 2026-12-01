package work.keepwriting.core.spike

import work.keepwriting.core.FeedSync
import work.keepwriting.core.HttpSocket
import work.keepwriting.core.Json
import java.net.Socket

/**
 * DS-Bot 0.4.3 兼容探针组（dsbot-compat-043），全部只读或写入前被拒：
 *  - feed 轮换与续传：原始行取证 id 行形态（<boot>:<seq>）、`: rotate` 注释与连接存活时长；以最后一个 id 作
 *    Last-Event-ID 重连得到 hello.resumed=true；失效 boot 的游标得到 resumed=false；再用生产 HttpSocket.feed
 *    验证结束形态与 FeedSync.isRotation 判定。
 *  - provider-detail：对 providers 列表中第一个服务商只读取键集与 fields/models 子键（不打印 key、模型 id、名称）；
 *    未知服务商的错误形态。
 *  - provider-save：未知服务商、已有服务商带不允许字段 spikeNone 的 patch（fieldsOf 校验先于 settings.mutate，不写入）。
 * 遵守 spike-write-probes-non-mutating：不发出任何会写服务商设置或 key 的请求。
 */
internal class Probes043(
    private val feedUrl: String,
    private val cookieHeader: String,
    private val http: SpikeHttp,
    private val dial: (String, Int) -> Socket,
    private val post: (endpoint: String, payload: String) -> SpikeHttp.Response,
) {
    private val idShape = Regex("^[A-Za-z0-9-]+:\\d+$")

    fun run() {
        feedRotation()
        providerDetail()
    }

    private class Capture(val lines: List<String>, val clean: Boolean, val ms: Long) {
        val ids get() = lines.filter { it.startsWith("id:") }.map { it.substringAfter(':').trim() }
        val rotate get() = lines.any { it.startsWith(":") && it.substring(1).trim() == "rotate" }
        fun hello(): Json.Value.Object? {
            val i = lines.indexOfFirst { it == "event: hello" }
            if (i < 0) return null
            val data = lines.drop(i + 1).firstOrNull { it.startsWith("data:") } ?: return null
            return Json.parse(data.substringAfter(':').trim()) as? Json.Value.Object
        }
    }

    private fun capture(lastEventId: String?, windowMs: Long = 15_000): Capture? {
        val lines = mutableListOf<String>()
        val start = System.currentTimeMillis()
        val headers = listOfNotNull("Cookie" to cookieHeader, lastEventId?.let { "Last-Event-ID" to it })
        return try {
            val clean = http.feedRaw(feedUrl, headers, stop = { System.currentTimeMillis() - start > windowMs }) { lines.add(it) }
            Capture(lines, clean, System.currentTimeMillis() - start)
        } catch (e: Exception) {
            fail("f043-capture", "feed 订阅异常 ${e.javaClass.simpleName}")
            null
        }
    }

    private fun feedRotation() {
        val first = capture(null) ?: return
        val hello = first.hello()
        val ids = first.ids
        val shapeOk = ids.isNotEmpty() && ids.all { idShape.matches(it) }
        val line = "窗口=${first.ms}ms 正常关流=${first.clean} id数=${ids.size} id形态=boot:seq→$shapeOk rotate注释=${first.rotate} " +
            "hello键=${hello?.members?.keys?.sorted()} resumed=${(hello?.members?.get("resumed") as? Json.Value.BoolValue)?.value}"
        if (shapeOk && first.clean && first.ms < 14_000) pass("f043-rotation", line) else fail("f043-rotation", line)
        // 脱敏原始帧（data 行经 Sanitize.json；id 中的 boot 只是随机标识，保留形态）
        dump("43-feed-raw", first.lines.joinToString("\n") { l -> if (l.startsWith("data:")) "data: " + Sanitize.json(l.substringAfter(':').trim()) else l })

        val last = ids.lastOrNull() ?: return
        val resumed = capture(last) ?: return
        val rh = resumed.hello()
        val r = (rh?.members?.get("resumed") as? Json.Value.BoolValue)?.value
        val firstId = resumed.ids.firstOrNull()
        val l2 = "Last-Event-ID=<上一连接最后 id> → hello.resumed=$r feedSeq=${(rh?.members?.get("feedSeq") as? Json.Value.NumberValue)?.raw} 首帧id等于游标=${firstId == last} 帧数=${resumed.lines.count { it.startsWith("event:") }}"
        if (r == true) pass("f043-resume", l2) else fail("f043-resume", l2)

        val bad = capture("spike-bad-boot:0", windowMs = 3_000) ?: return
        val br = (bad.hello()?.members?.get("resumed") as? Json.Value.BoolValue)?.value
        val l3 = "失效 boot 游标 → hello.resumed=$br"
        if (br == false) pass("f043-resume-invalid", l3) else fail("f043-resume-invalid", l3)

        // 生产传输与判定：HttpSocket.feed 带游标订阅一个完整轮换周期，结束形态应判为轮换
        try {
            val end = HttpSocket(dial).feed(feedUrl, listOf("Cookie" to cookieHeader), stop = { false }, lastEventId = last) { _, _ -> }
            val rot = FeedSync.isRotation(end.rotated, end.lastEventId, end.cleanEof, end.durationMs)
            val l4 = "HttpSocket.feed 结束：frames=${end.frames} rotated=${end.rotated} cleanEof=${end.cleanEof} 存活=${end.durationMs}ms 有id=${end.lastEventId != null} → isRotation=$rot"
            if (rot) pass("f043-production-classify", l4) else fail("f043-production-classify", l4)
        } catch (e: Exception) {
            fail("f043-production-classify", "HttpSocket.feed 异常 ${e.javaClass.simpleName}")
        }
    }

    private fun providerDetail() {
        val list = post("providers", "{}")
        val providers = ((Json.parse(list.bodyText()) as? Json.Value.Object)?.members?.get("value") as? Json.Value.Object)
            ?.members?.get("providers") as? Json.Value.Array
        val firstId = providers?.items?.firstNotNullOfOrNull { ((it as? Json.Value.Object)?.members?.get("id") as? Json.Value.StringValue)?.value }
        providerId = firstId
        if (firstId == null) {
            info("f043-provider-detail", "providers 列表为空或不可用，跳过 provider-detail 只读形态")
        } else {
            val res = post("provider-detail", "{\"provider\":${Json.encode(Json.Value.StringValue(firstId))}}")
            dumpJson("43-provider-detail", res)
            val v = (Json.parse(res.bodyText()) as? Json.Value.Object)?.members?.get("value") as? Json.Value.Object
            if (v == null) {
                fail("f043-provider-detail", "provider-detail 无 value（HTTP ${res.status}）")
            } else {
                val models = v.members["models"] as? Json.Value.Object
                val fields = (v.members["fields"] as? Json.Value.Array)?.items?.mapNotNull { (it as? Json.Value.StringValue)?.value }
                pass(
                    "f043-provider-detail",
                    "键=${v.members.keys.sorted()} family=${(v.members["family"] as? Json.Value.StringValue)?.value} declared=${(v.members["declared"] as? Json.Value.BoolValue)?.value} " +
                        "fields=$fields revision类型=${v.members["revision"]?.javaClass?.simpleName} models键=${models?.members?.keys?.sorted()} " +
                        "user=${(models?.members?.get("user") as? Json.Value.Array)?.items?.size ?: "null"} inherited=${(models?.members?.get("inherited") as? Json.Value.Array)?.items?.size} " +
                        "installed=${(models?.members?.get("installed") as? Json.Value.Array)?.items?.size} served=${(models?.members?.get("served") as? Json.Value.Array)?.items?.size} " +
                        "user条目键集=${(models?.members?.get("user") as? Json.Value.Array)?.items?.mapNotNull { (it as? Json.Value.Object)?.members?.keys?.sorted()?.joinToString(",") }?.toSet()}",
                )
            }
            record("save-bad-field", "provider-save", "{\"provider\":${Json.encode(Json.Value.StringValue(firstId))},\"patch\":{\"spikeNone\":1}}")
        }
        record("detail-unknown", "provider-detail", """{"provider":"spike-none"}""")
        record("save-unknown", "provider-save", """{"provider":"spike-none","patch":{"models":[{"id":"x"}]}}""")
        record("models-save-removed", "provider-models-save", """{"provider":"spike-none","models":[{"id":"x"}]}""")
    }

    /** 真实服务商 id 不出现在 stdout（错误消息里带 id 时替换为占位）。 */
    private var providerId: String? = null

    private fun record(label: String, endpoint: String, payload: String) {
        val res = try {
            post(endpoint, payload)
        } catch (e: Exception) {
            fail("f043-$label", "请求异常 ${e.javaClass.simpleName}")
            return
        }
        val root = Json.parse(res.bodyText()) as? Json.Value.Object
        val err = root?.members?.get("error") as? Json.Value.Object
        val ok = (root?.members?.get("ok") as? Json.Value.BoolValue)?.value
        val line = "POST $endpoint → HTTP ${res.status} ok=$ok error.code=${(err?.members?.get("code") as? Json.Value.StringValue)?.value} " +
            "message=${(err?.members?.get("message") as? Json.Value.StringValue)?.value?.let { m -> providerId?.let { m.replace(it, "<provider>") } ?: m }}"
        if (ok == true) fail("f043-$label", "意外成功（可能已写入服务商设置，需人工核查）：$line") else info("f043-$label", line)
        dumpJson("43-$label", res)
    }
}
