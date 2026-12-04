package work.keepwriting.core.spike

import work.keepwriting.core.Json

/**
 * 0.4.3 Agent 预设与群头像探针组（dsbot043-presets-room-avatar）：
 * 只读登记 presets 应答键集（READS）、state bots 键集（agentPreset 是否随 state 下发）、
 * rooms 的 avatar 键形态（image / imageRef slim 形态）与 avatar {roomId} 空头像应答（READS）；
 * 写端点只取在写入之前就被拒的形态：update-bot 未知 agentPreset（cleanPreset 先于写入，源码 line 681 注释）、
 * update-bot 未知 Bot、update-room 未知群（applyRoomUpdate 首行即拒）。
 * 严格遵守 spike-write-probes-non-mutating：不设置预设、不改动任何群。
 */
internal class ProbesPresetsRoomAvatar043(
    private val post: (endpoint: String, payload: String) -> SpikeHttp.Response,
) {
    fun run(stateVal: Json.Value?) {
        presets()
        inspectState(stateVal)
        avatarRead()
        record("unknown-preset", "update-bot", """{"id":"${firstBotId(stateVal)}","agentPreset":"spike-none"}""")
        record("unknown-bot-preset", "update-bot", """{"id":"bot-nope","agentPreset":"spike-none"}""")
        record("unknown-room-avatar", "update-room", """{"id":"room-nope","avatar":{"image":"data:image/png;base64,iVBORw0KGgo="}}""")
    }

    /** 只读登记 presets 应答（READS）：顶层键、条目键集、broken 计数。 */
    private fun presets() {
        val res = try {
            post("presets", "{}")
        } catch (e: Exception) {
            fail("opa043-presets", "请求异常 ${e.javaClass.simpleName}")
            return
        }
        val root = Json.parse(res.bodyText()) as? Json.Value.Object
        val value = root?.members?.get("value") as? Json.Value.Object
        val ok = (root?.members?.get("ok") as? Json.Value.BoolValue)?.value
        if (ok != true || value == null) {
            val err = root?.members?.get("error") as? Json.Value.Object
            info(
                "opa043-presets",
                "presets 不可用（可能是 0.3.10 或未装预设服务）：HTTP ${res.status} ok=$ok " +
                    "error.code=${(err?.members?.get("code") as? Json.Value.StringValue)?.value}",
            )
            return
        }
        val presets = (value.members["presets"] as? Json.Value.Array)?.items.orEmpty()
        val keySets = presets.mapNotNull { (it as? Json.Value.Object)?.members?.keys?.sorted()?.joinToString(",") }.toSet()
        val brokenCount = presets.count { (it as? Json.Value.Object)?.members?.containsKey("broken") == true }
        pass("opa043-presets", "presets {} → 顶层键=${value.members.keys.sorted()} 条目=${presets.size} 键集=$keySets broken 项=$brokenCount")
    }

    /** 只读检视 state：bots 键集（agentPreset 是否出现）与 rooms 的 avatar 键形态。 */
    private fun inspectState(stateVal: Json.Value?) {
        val state = stateVal as? Json.Value.Object ?: run {
            info("opa043-state", "跳过：state 不可用")
            return
        }
        val bots = (state.members["bots"] as? Json.Value.Array)?.items.orEmpty()
        val botKeySets = bots.mapNotNull { (it as? Json.Value.Object)?.members?.keys?.sorted()?.joinToString(",") }.toSet()
        val withPreset = bots.count { (it as? Json.Value.Object)?.members?.containsKey("agentPreset") == true }
        val rooms = (state.members["rooms"] as? Json.Value.Array)?.items.orEmpty()
        val avatarForms = rooms.mapNotNull { r ->
            val avatar = (r as? Json.Value.Object)?.members?.get("avatar") as? Json.Value.Object ?: return@mapNotNull null
            avatar.members.keys.sorted().joinToString(",")
        }.toSet()
        pass("opa043-state", "bots=${bots.size} 键集=$botKeySets 含 agentPreset=$withPreset；rooms=${rooms.size} avatar 键形态=$avatarForms")
    }

    /** 只读登记 avatar {roomId}（READS）：取第一个群（无头像时 {roomId, ref:null, image:null}）。 */
    private fun avatarRead() {
        val res = try {
            post("avatar", "{}")
        } catch (e: Exception) {
            fail("opa043-avatar", "请求异常 ${e.javaClass.simpleName}")
            return
        }
        val root = Json.parse(res.bodyText()) as? Json.Value.Object
        val err = root?.members?.get("error") as? Json.Value.Object
        val ok = (root?.members?.get("ok") as? Json.Value.BoolValue)?.value
        val line = "POST avatar {} → HTTP ${res.status} ok=$ok error.code=${(err?.members?.get("code") as? Json.Value.StringValue)?.value}"
        // 空 {} 既无 botId 也无 roomId：按 mobile.js 走 botId 分支，未知 Bot 应为 bot/not-found（只读安全）
        if (ok == true) fail("opa043-avatar", "空参意外成功：$line") else info("opa043-avatar", line)
    }

    private fun firstBotId(stateVal: Json.Value?): String {
        val bots = (stateVal as? Json.Value.Object)?.members?.get("bots") as? Json.Value.Array ?: return "bot-1"
        return ((bots.items.firstOrNull() as? Json.Value.Object)?.members?.get("id") as? Json.Value.StringValue)?.value ?: "bot-1"
    }

    /** 记录写端点应答形态。这些探针都必须在写入前被拒；ok=true 标 FAIL 以便人工核查。 */
    private fun record(label: String, endpoint: String, payload: String) {
        val res = try {
            post(endpoint, payload)
        } catch (e: Exception) {
            fail("opa043-$label", "请求异常 ${e.javaClass.simpleName}")
            return
        }
        val root = Json.parse(res.bodyText()) as? Json.Value.Object
        val err = root?.members?.get("error") as? Json.Value.Object
        val ok = (root?.members?.get("ok") as? Json.Value.BoolValue)?.value
        val line = "POST $endpoint → HTTP ${res.status} ok=$ok " +
            "error.code=${(err?.members?.get("code") as? Json.Value.StringValue)?.value} " +
            "message=${(err?.members?.get("message") as? Json.Value.StringValue)?.value}"
        if (ok == true) fail("opa043-$label", "意外成功（可能已写入，需人工核查）：$line") else info("opa043-$label", line)
    }
}
