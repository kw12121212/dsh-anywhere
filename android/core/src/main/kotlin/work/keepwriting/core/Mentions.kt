package work.keepwriting.core

/**
 * 0.4.7 @提及引用（dsbot047-mentions）：chat/room-chat/group-rows 的 user/bot/post item
 * 携带 mentionRefs（mentions.js 捕获，UTF-16 code unit 偏移相对 item.text）：
 * `[{start, end, botId}]`；不含 @all（命中 all 不产生 ref）；Bot 改名后的历史提及
 * 仍携带当前稳定 botId（上游 resolvedMentionSpans）。群 vault 脱敏改写文本时服务端
 * 会删除该条目的 mentionRefs（偏移失效）——客户端按「无字段即无提及」处理。
 *
 * 本阶段消费 botId 集合（chips 呈现），start/end 仅做形态校验；内联高亮（源偏移→
 * 渲染输出映射）与 whole.mentionRefs（长文全文偏移）为后续增强（设计决策
 * chips-not-inline / offsets-unused-in-v1）。
 */
object Mentions {
    /** 一条提及引用：start/end 为 UTF-16 code unit 偏移（相对所在文本）。 */
    data class Ref(val start: Long, val end: Long, val botId: String)

    /** 解码 item 顶层 mentionRefs 数组；字段缺失/非数组/条目畸形返回空表（不抛异常）。 */
    fun refsOf(obj: Json.Value.Object?): List<Ref> {
        val arr = (obj?.members?.get("mentionRefs") as? Json.Value.Array)?.items ?: return emptyList()
        return arr.mapNotNull { v ->
            val o = v as? Json.Value.Object ?: return@mapNotNull null
            val botId = (o.members["botId"] as? Json.Value.StringValue)?.value?.takeIf { it.isNotEmpty() }
                ?: return@mapNotNull null
            val start = (o.members["start"] as? Json.Value.NumberValue)?.raw?.toLongOrNull() ?: return@mapNotNull null
            val end = (o.members["end"] as? Json.Value.NumberValue)?.raw?.toLongOrNull() ?: return@mapNotNull null
            if (start < 0 || end <= start) return@mapNotNull null
            Ref(start, end, botId)
        }
    }

    /** 去重保序的提及 botId 列表（chips 呈现用）。 */
    fun botIdsOf(obj: Json.Value.Object?): List<String> =
        refsOf(obj).map { it.botId }.distinct()

    /** 名册 botId→名称（state.bots 的 id/name；畸形或缺名跳过）——chips 的成员名映射。 */
    fun rosterNames(state: Json.Value.Object?): Map<String, String> {
        val bots = (state?.members?.get("bots") as? Json.Value.Array)?.items ?: return emptyMap()
        val out = mutableMapOf<String, String>()
        for (v in bots) {
            val o = v as? Json.Value.Object ?: continue
            val id = (o.members["id"] as? Json.Value.StringValue)?.value ?: continue
            val name = (o.members["name"] as? Json.Value.StringValue)?.value?.takeIf { it.isNotEmpty() } ?: continue
            out[id] = name
        }
        return out
    }
}
