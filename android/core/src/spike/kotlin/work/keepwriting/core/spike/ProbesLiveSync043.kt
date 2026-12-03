package work.keepwriting.core.spike

import work.keepwriting.core.Json
import work.keepwriting.core.JsonString

/**
 * 0.4.3 增量同步只读探针组（dsbot043-live-sync），全部只读无副作用：
 *  - 检视 state 顶层 `botTails` 与 `work.activeRooms` 形态，并复验 `state {since}` 增量亦携带这两项；
 *  - 若团队存在群聊，调用 `room-chat {roomId}` 校验顶层 `tip`（boot/sessionId/part/seq/roomSeq/openCounts）
 *    与条目扩展字段（messageId/turn/claims/changes）；
 *  - 立即用刚拿到的 `tip` 调 `room-chat {roomId, after: tip}` 校验增量快路径（incremental=true）；
 *  - 再用错误 boot 的 `after` 调 `room-chat` 校验服务端 fail-closed 退回整页（无 incremental 或 false）；
 *  - 全部 dump 经 Sanitize 脱敏（绝不输出原文与凭据，绝不改动真实团队）。
 */
internal class ProbesLiveSync043(
    private val post: (endpoint: String, payload: String) -> SpikeHttp.Response,
) {
    fun run(stateVal: Json.Value?, revision: String?, firstRoomId: String?) {
        val state = stateVal as? Json.Value.Object
        if (state == null) {
            fail("live043-state", "state 不可用")
            return
        }
        val botTails = state.members["botTails"] as? Json.Value.Object
        val work = state.members["work"] as? Json.Value.Object
        val activeRooms = work?.members?.get("activeRooms") as? Json.Value.Array
        if (botTails == null && activeRooms == null) {
            info("live043-state", "跳过：远端 state 不含 botTails 与 work.activeRooms（旧版 DS-Bot）")
            return
        }
        if (botTails != null) {
            val sampleKeys = botTails.members.values.firstOrNull()?.let { (it as? Json.Value.Object)?.members?.keys }
            pass("live043-bottails", "count=${botTails.members.size} sampleKeys=$sampleKeys")
            dump("51-live043-bottails", Sanitize.json(Sanitize.serialize(botTails)))
        } else {
            fail("live043-bottails", "state 缺 botTails")
        }
        if (activeRooms != null) {
            pass("live043-active-rooms", "activeRooms.size=${activeRooms.items.size}")
        } else {
            fail("live043-active-rooms", "state.work 缺 activeRooms")
        }

        if (revision != null) {
            val res = try {
                post("state", """{"since":$revision}""")
            } catch (e: Exception) {
                fail("live043-delta", "请求异常 ${e.javaClass.simpleName}")
                return
            }
            val delta = parseOk("live043-delta-ok", res) as? Json.Value.Object
            val dTails = delta?.members?.get("botTails") as? Json.Value.Object
            val dActive = (delta?.members?.get("work") as? Json.Value.Object)?.members?.get("activeRooms") as? Json.Value.Array
            if (dTails != null && dActive != null) {
                pass("live043-delta", "state {since} 增量含 botTails(${dTails.members.size}) 与 work.activeRooms(${dActive.items.size})")
            } else {
                fail("live043-delta", "state {since} 增量缺少 botTails 或 activeRooms（keys=${delta?.members?.keys}）")
            }
        }

        if (firstRoomId == null) {
            info("live043-room-tip", "跳过：团队无群聊，不测 room-chat tip")
            return
        }

        // 1. room-chat 全量页：校验 tip 与条目元数据
        val fullRes = try {
            post("room-chat", """{"roomId":${JsonString.of(firstRoomId)}}""")
        } catch (e: Exception) {
            fail("live043-room-full", "请求异常 ${e.javaClass.simpleName}")
            return
        }
        val parsedFull = Json.parse(fullRes.bodyText())
        if (parsedFull != null) {
            dump("51-live043-room-full", "HTTP ${fullRes.status}\n${Sanitize.json(Sanitize.serialize(redactPathFields(parsedFull)))}")
        } else {
            dumpJson("51-live043-room-full", fullRes)
        }
        val fullObj = parseOk("live043-room-full-ok", fullRes) as? Json.Value.Object ?: return
        val tip = fullObj.members["tip"] as? Json.Value.Object
        if (tip == null) {
            fail("live043-room-tip", "room-chat 首页缺 tip（keys=${fullObj.members.keys}）")
            return
        }
        val expectedTipKeys = setOf("boot", "sessionId", "part", "seq", "roomSeq", "openCounts")
        val items = (fullObj.members["items"] as? Json.Value.Array)?.items.orEmpty()
        val withMsgId = items.count { (it as? Json.Value.Object)?.members?.containsKey("messageId") == true }
        val withTurn = items.count { (it as? Json.Value.Object)?.members?.containsKey("turn") == true }
        val withClaims = items.count { (it as? Json.Value.Object)?.members?.containsKey("claims") == true }
        val withChanges = items.count { (it as? Json.Value.Object)?.members?.containsKey("changes") == true }
        if (expectedTipKeys.all { it in tip.members }) {
            pass(
                "live043-room-tip",
                "tipKeys=${tip.members.keys} items=${items.size} messageId=$withMsgId turn=$withTurn claims=$withClaims changes=$withChanges",
            )
            dump("51-live043-room-tip-only", Sanitize.json(Sanitize.serialize(tip)))
        } else {
            fail("live043-room-tip", "tip 缺字段：actual=${tip.members.keys} expected=$expectedTipKeys")
            return
        }

        // 2. room-chat {after: tip} 增量命中（零变化或安全增量）
        val incRes = try {
            post("room-chat", """{"roomId":${JsonString.of(firstRoomId)},"after":${Sanitize.serialize(tip)}}""")
        } catch (e: Exception) {
            fail("live043-room-inc", "请求异常 ${e.javaClass.simpleName}")
            return
        }
        dumpJson("51-live043-room-inc", incRes)
        val incObj = parseOk("live043-room-inc-ok", incRes) as? Json.Value.Object ?: return
        val incFlag = (incObj.members["incremental"] as? Json.Value.BoolValue)?.value
        val incItems = (incObj.members["items"] as? Json.Value.Array)?.items
        val incTip = incObj.members["tip"] as? Json.Value.Object
        if (incFlag == true && incItems != null && incTip != null) {
            pass("live043-room-inc", "incremental=true items=${incItems.size} hasCursor=${"cursor" in incObj.members} keys=${incObj.members.keys}")
        } else {
            // 若恰逢该群有活动轮次，fail-closed 退回整页也是合法行为
            info("live043-room-inc", "未命中增量（可能恰有活动轮次）：incremental=$incFlag keys=${incObj.members.keys}")
        }

        // 3. room-chat {after: 错误 boot} 校验 fail-closed 退回整页
        val badTip = Json.Value.Object(
            tip.members.toMutableMap().apply { put("boot", Json.Value.StringValue("spike-wrong-boot-043")) },
        )
        val fallbackRes = try {
            post("room-chat", """{"roomId":${JsonString.of(firstRoomId)},"after":${Sanitize.serialize(badTip)}}""")
        } catch (e: Exception) {
            fail("live043-room-fallback", "请求异常 ${e.javaClass.simpleName}")
            return
        }
        val fbObj = parseOk("live043-room-fallback-ok", fallbackRes) as? Json.Value.Object ?: return
        val fbInc = (fbObj.members["incremental"] as? Json.Value.BoolValue)?.value
        if (fbInc != true && fbObj.members["items"] is Json.Value.Array && fbObj.members["tip"] is Json.Value.Object) {
            pass("live043-room-fallback", "错误 boot fail-closed 退回整页：incremental=$fbInc items=${(fbObj.members["items"] as Json.Value.Array).items.size}")
        } else {
            fail("live043-room-fallback", "预期退回整页，实际 incremental=$fbInc keys=${fbObj.members.keys}")
        }
    }

    /** 脱敏 0.4.3 claims/changes 中可能含本地工作区路径的字段（claims/changes/missingFiles/path）。 */
    private fun redactPathFields(value: Json.Value, inZone: Boolean = false): Json.Value = when (value) {
        is Json.Value.Object -> Json.Value.Object(
            value.members.mapValues { (k, v) ->
                val nextZone = inZone || k.lowercase() in PATH_KEYS
                redactPathFields(v, nextZone)
            },
        )
        is Json.Value.Array -> Json.Value.Array(value.items.map { redactPathFields(it, inZone) })
        is Json.Value.StringValue -> if (inZone) Json.Value.StringValue("<redacted:content ${value.value.length} chars>") else value
        else -> value
    }

    private companion object {
        val PATH_KEYS = setOf("claims", "changes", "missingfiles", "path")
    }
}
