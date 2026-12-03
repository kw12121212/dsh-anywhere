package work.keepwriting.core.spike

import work.keepwriting.core.Json

/**
 * 0.4.3 统一收件箱只读探针（dsbot043-inbox）：
 *  - 只读检视 state 全量与 state {since} 增量中的顶层 live.inbox 结构：
 *    `{count, counts: {decide, fix, suggest}, items: [...]}`；
 *  - 校验 count == items.size、counts 三组之和 == count、所有条目 group 落在合法分组；
 *  - 将脱敏后的 live.inbox 快照写入 dump（不输出原文，不改动真实团队或触发任何写操作）。
 */
internal class ProbesInbox043(
    private val post: (endpoint: String, payload: String) -> SpikeHttp.Response,
) {
    fun run(stateVal: Json.Value?, revision: String?) {
        val state = stateVal as? Json.Value.Object
        if (state == null) {
            fail("inbox043-state", "state 不可用")
            return
        }
        val inbox = state.members["inbox"] as? Json.Value.Object
        if (inbox == null) {
            info("inbox043-state", "跳过：远端 state 不含 inbox（旧版 DS-Bot）")
            return
        }
        dump("50-inbox043-live-inbox", Sanitize.json(Sanitize.serialize(redactInboxExtras(inbox))))

        val count = num(inbox.members["count"])
        val counts = inbox.members["counts"] as? Json.Value.Object
        val items = inbox.members["items"] as? Json.Value.Array
        if (count == null || counts == null || items == null) {
            fail("inbox043-shape", "inbox 缺键：keys=${inbox.members.keys}")
            return
        }
        val decide = num(counts.members["decide"])
        val fix = num(counts.members["fix"])
        val suggest = num(counts.members["suggest"])
        if (decide == null || fix == null || suggest == null) {
            fail("inbox043-counts", "inbox.counts 缺分组键：keys=${counts.members.keys}")
            return
        }
        val groupDist = items.items
            .mapNotNull { ((it as? Json.Value.Object)?.members?.get("group") as? Json.Value.StringValue)?.value }
            .groupingBy { it }.eachCount()
        val kindDist = items.items
            .mapNotNull { ((it as? Json.Value.Object)?.members?.get("kind") as? Json.Value.StringValue)?.value }
            .groupingBy { it }.eachCount()
        val consistent = count == items.items.size.toLong() && (decide + fix + suggest) == count &&
            (groupDist["decide"] ?: 0).toLong() == decide &&
            (groupDist["fix"] ?: 0).toLong() == fix &&
            (groupDist["suggest"] ?: 0).toLong() == suggest
        if (consistent) {
            pass(
                "inbox043-state",
                "keys=${inbox.members.keys} count=$count counts={decide=$decide,fix=$fix,suggest=$suggest} kinds=$kindDist",
            )
        } else {
            fail(
                "inbox043-state",
                "计数不一致：count=$count items=${items.items.size} counts={decide=$decide,fix=$fix,suggest=$suggest} dist=$groupDist",
            )
        }

        // 只读校验 state {since} 增量响应同样携带 live.inbox
        if (revision != null) {
            val res = try {
                post("state", """{"since":$revision}""")
            } catch (e: Exception) {
                fail("inbox043-delta", "请求异常 ${e.javaClass.simpleName}")
                return
            }
            val delta = parseOk("inbox043-delta-ok", res) as? Json.Value.Object ?: return
            val deltaInbox = delta.members["inbox"] as? Json.Value.Object
            if (deltaInbox != null && deltaInbox.members["counts"] is Json.Value.Object && deltaInbox.members["items"] is Json.Value.Array) {
                pass("inbox043-delta", "state {since} 增量含 inbox（keys=${deltaInbox.members.keys}）")
            } else {
                fail("inbox043-delta", "state {since} 增量缺少 inbox（deltaKeys=${delta.members.keys}）")
            }
        }
    }

    private fun num(v: Json.Value?): Long? =
        (v as? Json.Value.NumberValue)?.raw?.let { it.toLongOrNull() ?: it.toDoubleOrNull()?.toLong() }

    /** 额外脱敏 inbox 专有的私有字段（mail.to、approval.taskTitle、handoff/paused.reason），避免未来落盘泄露。 */
    private fun redactInboxExtras(value: Json.Value): Json.Value = when (value) {
        is Json.Value.Object -> Json.Value.Object(
            value.members.mapValues { (k, v) ->
                if (k.lowercase() in EXTRA_PII_KEYS && v is Json.Value.StringValue) {
                    Json.Value.StringValue("<redacted:content ${v.value.length} chars>")
                } else {
                    redactInboxExtras(v)
                }
            },
        )
        is Json.Value.Array -> Json.Value.Array(value.items.map(::redactInboxExtras))
        else -> value
    }

    private companion object {
        val EXTRA_PII_KEYS = setOf("to", "tasktitle", "reason")
    }
}
