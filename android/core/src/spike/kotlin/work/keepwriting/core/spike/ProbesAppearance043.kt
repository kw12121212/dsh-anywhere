package work.keepwriting.core.spike

import work.keepwriting.core.Json

/**
 * 0.4.3 外部观探针组（dsbot043-appearance）：
 * 只读检视 state.prefs 的 themes/appearance 键与 bots/rooms 条目的 background 形态
 * （未设置时记录缺省不落盘；只登记键集与形态摘要，脱敏 dump 供夹具），
 * 只读登记 background-picture {id}（READS 白名单）对 64 位全零 id（合法格式、必然不存在）的应答；
 * 写端点只取在写入之前就被拒的错误形态：set-prefs themes 非 my- id（USER_THEME 校验先于合并）、
 * set-prefs themes 合法 id 但缺色（cleanTheme 先于写回）、set-prefs appearance 未知字段
 * （patchAppearance 的 FIELDS 校验）、set-prefs appearance 非法背景 kind（cleanBackground）、
 * set-chat-background 不存在的 Bot（botOf 先于写入）与真实 Bot 配非法背景（cleanBackground 先于赋值）。
 * 严格遵守 spike-write-probes-non-mutating：不创建主题、不改外观、不为任何聊天设置背景。
 */
internal class ProbesAppearance043(
    private val post: (endpoint: String, payload: String) -> SpikeHttp.Response,
) {
    fun run(stateVal: Json.Value?) {
        inspectState(stateVal)
        picture()
        record("themes-bad-id", "set-prefs", """{"themes":{"spike-not-my":null}}""")
        record("themes-missing-color", "set-prefs", """{"themes":{"my-spike-appearance-043-probe":{"label":"spike"}}}""")
        record("appearance-unknown-field", "set-prefs", """{"appearance":{"spikeUnknown":null}}""")
        record("appearance-bad-background", "set-prefs", """{"appearance":{"background":{"kind":"spike"}}}""")
        record("chat-bg-unknown-bot", "set-chat-background", """{"botId":"spike-nonexistent-043","background":null}""")
        val firstBot = firstBotId(stateVal)
        if (firstBot != null) {
            record("chat-bg-bad-kind", "set-chat-background", """{"botId":"$firstBot","background":{"kind":"spike"}}""")
        } else {
            info("appearance043-chat-bg-bad-kind", "跳过：无主 Bot 可用（避免对真实团队写入）")
        }
    }

    /** 只读检视 prefs 的外观键与 bots/rooms 的 background（键集与形态摘要；脱敏 dump 供夹具）。 */
    private fun inspectState(stateVal: Json.Value?) {
        val state = stateVal as? Json.Value.Object
        if (state == null) {
            info("appearance043-state", "跳过：state 不可用")
            return
        }
        val prefs = state.members["prefs"] as? Json.Value.Object
        val themes = prefs?.members?.get("themes") as? Json.Value.Object
        val appearance = prefs?.members?.get("appearance") as? Json.Value.Object
        val themeIds = themes?.members?.keys?.sorted().orEmpty()
        val themeEntryKeys = themes?.members?.values
            ?.mapNotNull { (it as? Json.Value.Object)?.members?.keys?.sorted()?.joinToString(",") }.orEmpty().toSet()
        if (themes != null) dump("56-appearance043-prefs-themes", Sanitize.json(Sanitize.serialize(themes)))
        if (appearance != null) dump("56-appearance043-prefs-appearance", Sanitize.json(Sanitize.serialize(appearance)))
        fun bgOf(entries: String): Pair<Int, Set<String>> {
            val list = (state.members[entries] as? Json.Value.Array)?.items.orEmpty()
            val bgs = list.mapNotNull { (it as? Json.Value.Object)?.members?.get("background") as? Json.Value.Object }
            val keys = bgs.mapNotNull { (it as? Json.Value.Object)?.members?.keys?.sorted()?.joinToString(",") }.toSet()
            return bgs.size to keys
        }
        val (botBgCount, botBgKeys) = bgOf("bots")
        val (roomBgCount, roomBgKeys) = bgOf("rooms")
        val sample = (state.members["bots"] as? Json.Value.Array)?.items
            ?.mapNotNull { (it as? Json.Value.Object) }
            ?.firstNotNullOfOrNull { it.members["background"] as? Json.Value.Object }
        if (sample != null) dump("56-appearance043-bot-background", Sanitize.json(Sanitize.serialize(sample)))
        pass(
            "appearance043-state",
            "prefs 键=${prefs?.members?.keys?.sorted().orEmpty()} themes=${themeIds.size} 个 id=$themeIds 条目键集=$themeEntryKeys " +
                "appearance 键=${appearance?.members?.keys?.sorted().orEmpty()} bots 带 background=$botBgCount 键集=$botBgKeys " +
                "rooms 带 background=$roomBgCount 键集=$roomBgKeys（缺省不落盘：未设置的条目无该键）",
        )
    }

    /** 只读登记 background-picture（READS 白名单，只读宿主可读）：合法格式但不存在的 id 预期 null。 */
    private fun picture() {
        val zeros = "0".repeat(64)
        val res = try {
            post("background-picture", """{"id":"$zeros"}""")
        } catch (e: Exception) {
            fail("appearance043-picture", "请求异常 ${e.javaClass.simpleName}")
            return
        }
        val root = Json.parse(res.bodyText()) as? Json.Value.Object
        val ok = (root?.members?.get("ok") as? Json.Value.BoolValue)?.value
        val value = root?.members?.get("value")
        info(
            "appearance043-picture",
            "POST background-picture {64 位全零 id} → HTTP ${res.status} ok=$ok value=${value?.javaClass?.simpleName ?: "null"}",
        )
        if (ok != true) fail("appearance043-picture", "READS 白名单端点应可达：ok=$ok")
    }

    /** 记录写端点应答形态（不打印 value 内容）。这些探针都必须在写入前被拒；ok=true 标 FAIL 以便人工核查。 */
    private fun record(label: String, endpoint: String, payload: String) {
        val res = try {
            post(endpoint, payload)
        } catch (e: Exception) {
            fail("appearance043-$label", "请求异常 ${e.javaClass.simpleName}")
            return
        }
        val root = Json.parse(res.bodyText()) as? Json.Value.Object
        val err = root?.members?.get("error") as? Json.Value.Object
        val ok = (root?.members?.get("ok") as? Json.Value.BoolValue)?.value
        val line = "POST $endpoint → HTTP ${res.status} ok=$ok " +
            "error.code=${(err?.members?.get("code") as? Json.Value.StringValue)?.value} " +
            "message=${(err?.members?.get("message") as? Json.Value.StringValue)?.value}"
        if (ok == true) fail("appearance043-$label", "意外成功（可能已写入，需人工核查）：$line") else info("appearance043-$label", line)
    }

    private fun firstBotId(stateVal: Json.Value?): String? {
        val mainBotIds = (stateVal as? Json.Value.Object)?.members?.get("mainBotIds") as? Json.Value.Array
        return mainBotIds?.items?.mapNotNull { (it as? Json.Value.StringValue)?.value }?.firstOrNull()
    }
}
