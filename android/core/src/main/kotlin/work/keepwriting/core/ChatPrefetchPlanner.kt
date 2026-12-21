package work.keepwriting.core

/**
 * 全部会话首页预取的排序（all-chat-offline-cache-and-prefetch）。纯逻辑：输入 state 里列出的全部会话，
 * 输出后台预取队列的执行次序——上次打开的聊天排第一，其余按最近活动从新到旧；去重与排序都不依赖 I/O。
 * 预取的限流、间隔、暂停与重试由外壳的预取队列负责。
 */
object ChatPrefetchPlanner {
    /** 预取目标：[kind] 为 bot / agent / room；[lastActivity] 为该会话最近活动时间（epoch 毫秒，未知为 0）。 */
    data class Target(val kind: String, val id: String, val lastActivity: Long)

    /**
     * 排出预取次序：按 kind + id 去重（保留首次出现的那条，后出现的重复项丢弃），上次打开的
     * （[lastOpenedKind] + [lastOpenedId]）排第一，其余按 [Target.lastActivity] 降序；活动时间相同按 kind、id
     * 升序保证结果稳定。上次打开的不在列表里或没有记录时不影响其余次序。
     */
    fun plan(targets: List<Target>, lastOpenedKind: String?, lastOpenedId: String?): List<Target> {
        val unique = LinkedHashMap<Pair<String, String>, Target>()
        for (target in targets) {
            if (target.id.isEmpty()) continue
            unique.putIfAbsent(target.kind to target.id, target)
        }
        val ordered = unique.values.sortedWith(
            compareByDescending<Target> { it.lastActivity }
                .thenBy { it.kind }
                .thenBy { it.id },
        )
        if (lastOpenedKind == null || lastOpenedId == null) return ordered
        val last = unique[lastOpenedKind to lastOpenedId] ?: return ordered
        return listOf(last) + ordered.filter { it != last }
    }
}
