package work.keepwriting.core

/**
 * 阅读位置的持久化（reading-position-persistence）：编解码与水合判定。纯逻辑，不碰文件与线程——app 的 ReadingAnchorStore
 * 负责落盘。存的只有会话种类 / id、稳定行键与像素偏移，不含消息正文。
 */
object ChatReadingAnchor {
    /**
     * 某个会话上次离开时的阅读位置。[rowKey] 是稳定行键（[stableRowKeyOf]：消息序号 s<seq> 或时间 t<time>，重启后不变；
     * 列表内部的行 key 每次启动重新编号，不能落盘）；贴底或没有可用行键时为 null。
     */
    data class Anchor(val chatKind: String, val chatId: String, val rowKey: String?, val offsetPx: Int, val atBottom: Boolean)

    /** 恢复时沿本地缓存的更早分页链最多找几页（找不到就回落到最新底部）。 */
    const val HYDRATE_PAGES = 3

    /** 存储键：源 + 会话种类 + 会话 id（按源隔离，换源后旧源的记录没有意义）。 */
    fun keyOf(origin: String?, chatKind: String, chatId: String): String = "${origin.orEmpty()}|$chatKind|$chatId"

    /** 稳定行键：有非负序号用 s<seq>，否则用正数时间 t<time>；两者都没有（时间分隔、系统行等）返回 null。 */
    fun stableRowKeyOf(seq: Long?, time: Long?): String? =
        seq?.takeIf { it >= 0 }?.let { "s$it" } ?: time?.takeIf { it > 0 }?.let { "t$it" }

    fun encode(anchors: Map<String, Anchor>): String = Json.encode(
        Json.Value.Object(
            anchors.entries.associate { (key, anchor) ->
                key to Json.Value.Object(
                    buildMap {
                        put("kind", Json.Value.StringValue(anchor.chatKind))
                        put("id", Json.Value.StringValue(anchor.chatId))
                        anchor.rowKey?.let { put("row", Json.Value.StringValue(it)) }
                        put("offset", Json.Value.NumberValue(anchor.offsetPx.toString()))
                        put("bottom", Json.Value.BoolValue(anchor.atBottom))
                    },
                )
            },
        ),
    )

    /** 容错解码：整份不是对象返回空；单条缺字段或类型不对跳过那一条，其余照常。 */
    fun decode(json: String): Map<String, Anchor> {
        val root = (try {
            Json.parse(json)
        } catch (_: Exception) {
            null
        }) as? Json.Value.Object ?: return emptyMap()
        val out = LinkedHashMap<String, Anchor>()
        for ((key, value) in root.members) {
            val obj = value as? Json.Value.Object ?: continue
            val kind = obj.str("kind") ?: continue
            val id = obj.str("id") ?: continue
            val row = obj.str("row")
            val offset = (obj.members["offset"] as? Json.Value.NumberValue)?.raw?.toIntOrNull() ?: 0
            val bottom = obj.members["bottom"] as? Json.Value.BoolValue
            out[key] = Anchor(kind, id, row, offset, bottom?.value ?: (row == null))
        }
        return out
    }

    /**
     * 锚点能否在已加载的页里找到：贴底的恒为真；否则按页序（首页在前、更早页在后）最多查 [maxPages] 页找行键命中。
     * 既不贴底也没有行键、或页数用尽仍未命中，返回 false（调用方回落到最新底部）。
     */
    fun findRow(anchor: Anchor, pages: List<List<String>>, maxPages: Int = HYDRATE_PAGES): Boolean {
        if (anchor.atBottom) return true
        val key = anchor.rowKey ?: return false
        return pages.asSequence().take(maxPages.coerceAtLeast(0)).any { key in it }
    }

    private fun Json.Value.Object.str(name: String): String? = (members[name] as? Json.Value.StringValue)?.value
}
