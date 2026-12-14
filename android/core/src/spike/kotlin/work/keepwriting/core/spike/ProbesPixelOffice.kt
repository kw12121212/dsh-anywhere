package work.keepwriting.core.spike

import work.keepwriting.core.Json
import work.keepwriting.core.JsonString

/**
 * 像素办公室只读 spike 探针组（pixel-specs-and-tech）：对经典界面已在用但未在
 * tech/dsbot-api 登记的端点取证，结论按实测与源码核对区分登记。
 *
 * 全部只读或写入前被拒，遵守 spike-write-probes-non-mutating：
 *  - side-new / side-ask / btw-delete 用不存在的会话 id，经 locatePrivate 的 Unknown Bot
 *    在任何落盘之前被拒；绝不新建旁路会话、绝不发出提问、绝不删除卡片；
 *  - side-cancel 用不存在的 chatId，找不到会话即抛错；side-close 对不存在的旁路会话
 *    是无副作用的空操作（应答 ok 空对象）——这是本组探针里唯一把 ok=true 判为通过的一处，
 *    且只认「ok 空对象」这一种形态，其余 ok=true 仍然判 FAIL；
 *  - 三端经典界面现行的 side-cancel / side-close / btw-delete 请求体形态各打一发，
 *    预期在参数校验处被拒；
 *  - run-stats / room-progress / exchange / exchange-text 在 READS 白名单内，只记键集、
 *    计数与类型，不记录任何正文；
 *  - 二进制上传路由用不在可发送类型内的 media type，在读取请求体之前被拒；
 *  - goal-draft / goal-control 只用不存在的群 id（Unknown group chat 在生成草稿之前被拒）。
 * 预期形态来自 DS-Bot 0.4.7 源码核对（channel.js:942-1030、1267-1275、1592-1621、2653-2660，
 * side.js，btw.js 的 locatePrivate）。
 */
internal class ProbesPixelOffice(
    private val post: (endpoint: String, payload: String) -> SpikeHttp.Response,
    private val rawPost: (path: String, headers: List<Pair<String, String>>, body: ByteArray) -> SpikeHttp.Response,
    private val cookieHeader: String,
) {
    fun run(stateVal: Json.Value?) {
        readOnlyForm(stateVal)
        sideFamilyForms()
        btwDeleteForms()
        partEndpoints()
        runStatsForms(stateVal)
        roomProgressForms(stateVal)
        exchangeForms(stateVal)
        goalEndpoints()
        uploadRouteForm()
    }

    /** state.readOnly 的取值形态：只报类型，非只读宿主上写端点的只读拒绝无法实测。 */
    private fun readOnlyForm(stateVal: Json.Value?) {
        val state = stateVal as? Json.Value.Object ?: run {
            info("px-state-read-only", "跳过：state 不可用")
            return
        }
        val form = when (val v = state.members["readOnly"]) {
            null, is Json.Value.NullValue -> "null（本机宿主非只读）"
            is Json.Value.BoolValue -> "布尔 ${v.value}"
            is Json.Value.StringValue -> "字符串（只读宿主，原因不回显）"
            else -> v.javaClass.simpleName
        }
        info("px-state-read-only", "state.readOnly=$form；只读宿主下 READS 白名单端点可用、其余回 bot/read-only 为源码核对")
    }

    /** Side chat 旁路四端点：参数校验错误形态、三端现行请求体形态、不存在 id 的拒绝形态。 */
    private fun sideFamilyForms() {
        expectRejected("side-new-missing-session", "side-new", "{}", setOf("bot/invalid"))
        expectRejected("side-new-unknown-session", "side-new", """{"sessionId":"$NO_SESSION"}""", setOf("bot/refused"))
        expectRejected("side-ask-missing-session", "side-ask", "{}", setOf("bot/invalid"))
        expectRejected("side-ask-empty-text", "side-ask", """{"sessionId":"$NO_SESSION"}""", setOf("bot/invalid"))
        expectRejected("side-ask-unknown-session", "side-ask", """{"sessionId":"$NO_SESSION","text":"?"}""", setOf("bot/refused"))
        expectRejected("side-cancel-client-shape", "side-cancel", """{"sideId":"spike-none"}""", setOf("bot/invalid"))
        expectRejected("side-cancel-unknown", "side-cancel", """{"chatId":"spike-none","entryId":"spike-none"}""", setOf("bot/refused"))
        expectRejected("side-close-client-shape", "side-close", """{"sideId":"spike-none"}""", setOf("bot/invalid"))
        val res = try {
            post("side-close", """{"chatId":"spike-none"}""")
        } catch (e: Exception) {
            fail("px-side-close-unknown", "请求异常 ${e.javaClass.simpleName}")
            return
        }
        val env = parse(res)
        val value = env.value as? Json.Value.Object
        val line = "POST side-close {不存在 chatId} → HTTP ${env.status} ok=${env.ok} error.code=${env.code} value=${value?.members?.keys ?: "-"}"
        if (env.status == 200 && env.ok == true && value?.members?.isEmpty() == true) {
            pass("px-side-close-unknown", "ok 空对象（不存在的旁路会话是无副作用的空操作）")
        } else if (env.ok == true) {
            fail("px-side-close-unknown", "意外成功形态（需核查）：$line")
        } else {
            fail("px-side-close-unknown", "预期 ok 空对象：$line")
        }
    }

    /** btw-delete：三端现行 {id} 形态被参数校验拒绝；不存在的会话在落盘前被拒。 */
    private fun btwDeleteForms() {
        expectRejected("btw-delete-client-shape", "btw-delete", """{"id":"spike-none"}""", setOf("bot/invalid"))
        expectRejected("btw-delete-unknown", "btw-delete", """{"sessionId":"$NO_SESSION","cardId":"spike-none"}""", setOf("bot/refused"))
    }

    /** 分段切换与旧新建分段端点：0.4.7 源码无对应 case，预期 Unknown endpoint。 */
    private fun partEndpoints() {
        for ((label, endpoint, payload) in listOf(
            Triple("bot-open-part-android-macos-shape", "bot-open-part", """{"botId":"bot-nope","part":"spike-none"}"""),
            Triple("bot-open-part-windows-shape", "bot-open-part", """{"botId":"bot-nope","sessionId":"spike-none"}"""),
            Triple("bot-new-part", "bot-new-part", """{"botId":"bot-nope"}"""),
        )) {
            val res = try {
                post(endpoint, payload)
            } catch (e: Exception) {
                fail("px-$label", "请求异常 ${e.javaClass.simpleName}")
                return
            }
            val env = parse(res)
            // Unknown endpoint 的 message 只含我们自己的端点名，可以原样输出；其余 message 走脱敏
            val unknownMsg = env.rawMessage == "Unknown endpoint $endpoint"
            val shown = if (unknownMsg) env.rawMessage else env.message
            val line = "POST $endpoint → HTTP ${env.status} ok=${env.ok} error.code=${env.code} message=${shown ?: "-"}"
            val unknown = env.ok == false && env.code == "bot/not-found" && unknownMsg
            when {
                unknown -> pass("px-$label", "0.4.7 无此端点：$line")
                env.ok == true -> fail("px-$label", "意外成功（需核查副作用）：$line")
                else -> info("px-$label", "端点存在，与 0.4.7 源码核对的预期不同（需复核）：$line")
            }
        }
    }

    /** run-stats（READS）：未知 Bot 与 {sessionId} 形态都回 Unknown Bot；真实 Bot 只记键集。 */
    private fun runStatsForms(stateVal: Json.Value?) {
        expectRejected("run-stats-unknown-bot", "run-stats", """{"botId":"bot-nope"}""", setOf("bot/not-found"))
        expectRejected("run-stats-session-id-shape", "run-stats", """{"sessionId":"spike-none"}""", setOf("bot/not-found"))
        val botId = botIds(stateVal).firstOrNull()
        if (botId == null) {
            info("px-run-stats-read", "跳过：state 无 Bot")
            return
        }
        val env = call("run-stats-read", "run-stats", """{"botId":${JsonString.of(botId)}}""")
        val value = env.value
        val shape = when (value) {
            null, is Json.Value.NullValue -> "null（宿主无 sessionProjections）"
            is Json.Value.Object -> value.members.entries.joinToString(",") { (k, v) ->
                "$k{${(v as? Json.Value.Object)?.members?.keys?.sorted()?.joinToString(",") ?: (v as? Json.Value.Array)?.let { "数组${it.items.size}" } ?: v.javaClass.simpleName}}"
            }
            else -> value.javaClass.simpleName
        }
        if (env.status == 200 && env.ok == true) pass("px-run-stats-read", "ok；value=$shape")
        else fail("px-run-stats-read", "预期 ok：HTTP ${env.status} ok=${env.ok} error.code=${env.code}")
    }

    /** room-progress（READS）：未知群回空数组；真实群只记条数与元素键集。 */
    private fun roomProgressForms(stateVal: Json.Value?) {
        val unknown = call("room-progress-unknown", "room-progress", """{"roomId":"spike-none"}""")
        if (unknown.status == 200 && unknown.ok == true && (unknown.value as? Json.Value.Array)?.items?.isEmpty() == true) {
            pass("px-room-progress-unknown", "不存在的群 → ok 空数组")
        } else {
            fail("px-room-progress-unknown", "预期 ok 空数组：HTTP ${unknown.status} ok=${unknown.ok} error.code=${unknown.code}")
        }
        val roomId = (stateVal as? Json.Value.Object)?.let { s -> (s.members["rooms"] as? Json.Value.Array)?.items?.firstOrNull() }
            ?.let { (it as? Json.Value.Object)?.members?.get("id") as? Json.Value.StringValue }?.value
        if (roomId == null) {
            info("px-room-progress-read", "跳过：state 无群")
            return
        }
        val env = call("room-progress-read", "room-progress", """{"roomId":${JsonString.of(roomId)}}""")
        if (env.status == 200 && env.ok == true) pass("px-room-progress-read", "ok；value=${arrayShape(env.value)}")
        else fail("px-room-progress-read", "预期 ok：HTTP ${env.status} ok=${env.ok} error.code=${env.code}")
    }

    /** exchange / exchange-text（READS）：团队级与指定一对 Bot 的列表只记条数与键集；不存在的记录回 bot/stale。 */
    private fun exchangeForms(stateVal: Json.Value?) {
        val all = call("exchange-all", "exchange", "{}")
        if (all.status == 200 && all.ok == true) pass("px-exchange-all", "ok；value=${arrayShape(all.value)}")
        else fail("px-exchange-all", "预期 ok：HTTP ${all.status} ok=${all.ok} error.code=${all.code}")
        val ids = botIds(stateVal)
        if (ids.size >= 2) {
            val pair = call("exchange-pair", "exchange", """{"a":${JsonString.of(ids[0])},"b":${JsonString.of(ids[1])}}""")
            if (pair.status == 200 && pair.ok == true) pass("px-exchange-pair", "ok；value=${arrayShape(pair.value)}")
            else fail("px-exchange-pair", "预期 ok：HTTP ${pair.status} ok=${pair.ok} error.code=${pair.code}")
        } else {
            info("px-exchange-pair", "跳过：state 的 Bot 不足两个")
        }
        expectRejected("exchange-text-unknown", "exchange-text", """{"id":"spike-none"}""", setOf("bot/stale"))
    }

    /** goal-draft / goal-control：不存在的群在生成草稿或执行控制之前被拒。 */
    private fun goalEndpoints() {
        val codes = setOf("bot/refused", "bot/invalid", "bot/not-found")
        expectRejected("goal-draft-unknown-room", "goal-draft", """{"roomId":"spike-none","text":"x"}""", codes)
        expectRejected("goal-draft-missing-room", "goal-draft", """{"text":"x"}""", codes)
        expectRejected("goal-control-unknown-room", "goal-control", """{"roomId":"spike-none","action":"x"}""", codes)
    }

    /** 二进制上传路由 POST /api/bot/upload：image 类别配不可发送的 media type，在读取请求体之前被拒。 */
    private fun uploadRouteForm() {
        val res = try {
            rawPost(
                "/api/bot/upload",
                listOf("Cookie" to cookieHeader, "x-upload-kind" to "image", "x-media-type" to "application/octet-stream"),
                ByteArray(0),
            )
        } catch (e: Exception) {
            fail("px-upload-route", "请求异常 ${e.javaClass.simpleName}")
            return
        }
        val env = parse(res)
        val line = "POST /api/bot/upload {kind=image, mediaType=application/octet-stream, 0 字节} → HTTP ${env.status} ${res.reason} content-type=${res.header("Content-Type") ?: "-"} body=${bodyForm(res)} ok=${env.ok} error.code=${env.code} message=${env.message ?: "-"}"
        // 对照：肯定不存在的 /api/bot 子路径，用来区分「dsh 不转发该子路径」与「上传路由自身出错」
        val control = try {
            rawPost("/api/bot/spike-unknown-route", listOf("Cookie" to cookieHeader), ByteArray(0))
        } catch (e: Exception) {
            null
        }
        val controlLine = "对照 POST /api/bot/spike-unknown-route → HTTP ${control?.status ?: "-"} ${control?.reason ?: ""}"
        when {
            env.status == 200 && env.ok == false && env.code == "bot/invalid" -> pass("px-upload-route", "路由经 dsh 可达且在读取请求体前拒绝：$line")
            res.status == 404 || res.status == 405 -> info("px-upload-route", "上传路由未经 dsh 暴露（降级登记，stage-image/stage-file 仍可用）：$line；$controlLine")
            env.ok == true -> fail("px-upload-route", "意外成功（需核查副作用）：$line")
            res.status in 500..599 -> info("px-upload-route", "上传路由经 dsh 不可用（HTTP ${res.status}，降级登记：附件发送走 stage-image / stage-file）：$line；$controlLine")
            else -> fail("px-upload-route", "预期 HTTP 200 bot/invalid：$line；$controlLine")
        }
    }

    private fun call(label: String, endpoint: String, payload: String): Envelope {
        val res = try {
            post(endpoint, payload)
        } catch (e: Exception) {
            fail("px-$label", "请求异常 ${e.javaClass.simpleName}")
            return Envelope(-1, null, null, null, null, null)
        }
        return parse(res)
    }

    private fun expectRejected(label: String, endpoint: String, payload: String, expectedCodes: Set<String>) {
        val res = try {
            post(endpoint, payload)
        } catch (e: Exception) {
            fail("px-$label", "请求异常 ${e.javaClass.simpleName}")
            return
        }
        val env = parse(res)
        val line = "POST $endpoint → HTTP ${env.status} ok=${env.ok} error.code=${env.code} message=${env.message ?: "-"}"
        when {
            env.status == 200 && env.ok == false && env.code in expectedCodes -> pass("px-$label", line)
            env.status == 200 && env.ok == false && env.code == "bot/read-only" -> info("px-$label", "只读宿主拒绝：$line")
            env.ok == true -> fail("px-$label", "意外成功（需核查副作用）：$line")
            else -> fail("px-$label", "预期 HTTP 200 $expectedCodes：$line")
        }
    }

    private fun parse(res: SpikeHttp.Response): Envelope {
        val root = Json.parse(res.bodyText()) as? Json.Value.Object
        val err = root?.members?.get("error") as? Json.Value.Object
        return Envelope(
            res.status,
            (root?.members?.get("ok") as? Json.Value.BoolValue)?.value,
            (err?.members?.get("code") as? Json.Value.StringValue)?.value,
            (err?.members?.get("message") as? Json.Value.StringValue)?.value?.let { Sanitize.plain(it, "err") },
            root?.members?.get("value"),
            (err?.members?.get("message") as? Json.Value.StringValue)?.value,
        )
    }

    /** 非 JSON 应答的正文形态：只给出长度；短且不含点号、冒号等可拼出地址的字符时原样输出，否则不输出正文。 */
    private fun bodyForm(res: SpikeHttp.Response): String {
        val text = res.bodyText()
        return if (text.length <= 80 && Regex("^[A-Za-z0-9 ,;_\n\r-]*$").matches(text)) "「${text.trim()}」(${text.length} 字符)" else "<redacted:body ${text.length} chars>"
    }

    private fun arrayShape(value: Json.Value?): String {
        val arr = value as? Json.Value.Array ?: return "非数组（${value?.javaClass?.simpleName ?: "缺失"}）"
        val keySets = arr.items.mapNotNull { (it as? Json.Value.Object)?.members?.keys?.sorted()?.joinToString(",") }.toSet()
        return "数组 ${arr.items.size} 条；元素键集=$keySets"
    }

    private fun botIds(stateVal: Json.Value?): List<String> =
        ((stateVal as? Json.Value.Object)?.members?.get("bots") as? Json.Value.Array)?.items.orEmpty()
            .mapNotNull { (it as? Json.Value.Object)?.members?.get("id") as? Json.Value.StringValue }.map { it.value }

    private class Envelope(
        val status: Int,
        val ok: Boolean?,
        val code: String?,
        /** 经 Sanitize.plain 脱敏的 message，用于输出。 */
        val message: String?,
        val value: Json.Value?,
        /** 服务端 message 原文，只留在内存供判定，不直接输出。 */
        val rawMessage: String? = null,
    )

    private companion object {
        /** 不存在的会话 id：任何写端点都无法为它定位 Bot，落盘之前即被拒。 */
        const val NO_SESSION = "session-spike-nonexistent-px"
    }
}
