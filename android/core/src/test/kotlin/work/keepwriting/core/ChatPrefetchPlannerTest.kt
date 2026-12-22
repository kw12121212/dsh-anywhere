package work.keepwriting.core

import kotlin.test.Test
import kotlin.test.assertEquals

/** 全部会话预取排序（all-chat-offline-cache-and-prefetch 的 all-conversations-cached）。 */
class ChatPrefetchPlannerTest {
    private val targets = listOf(
        ChatPrefetchPlanner.Target("bot", "a", lastActivity = 100L),
        ChatPrefetchPlanner.Target("bot", "b", lastActivity = 300L),
        ChatPrefetchPlanner.Target("room", "r", lastActivity = 200L),
        ChatPrefetchPlanner.Target("agent", "g", lastActivity = 50L),
        // 同一会话重复出现（不同来源各报一次）：只保留首次出现的那条
        ChatPrefetchPlanner.Target("bot", "b", lastActivity = 280L),
        // 没有 id 的条目不是会话
        ChatPrefetchPlanner.Target("bot", "", lastActivity = 900L),
    )

    @Test
    fun prefetchPlansEveryConversationLastOpenedFirst() {
        // 上次打开的是群 r：排第一；其余按最近活动从新到旧；重复与空 id 被丢弃
        val plan = ChatPrefetchPlanner.plan(targets, lastOpenedKind = "room", lastOpenedId = "r")
        assertEquals(
            listOf("room:r", "bot:b", "bot:a", "agent:g"),
            plan.map { "${it.kind}:${it.id}" },
        )
        assertEquals(300L, plan[1].lastActivity, "重复项保留首次出现的那条")

        // 没有上次打开的记录：只按最近活动排
        assertEquals(
            listOf("bot:b", "room:r", "bot:a", "agent:g"),
            ChatPrefetchPlanner.plan(targets, null, null).map { "${it.kind}:${it.id}" },
        )
        // 上次打开的会话已不在 state 里：不影响其余次序
        assertEquals(
            listOf("bot:b", "room:r", "bot:a", "agent:g"),
            ChatPrefetchPlanner.plan(targets, "bot", "gone").map { "${it.kind}:${it.id}" },
        )
    }

    @Test
    fun equalActivityKeepsStableKindAndIdOrder() {
        val ties = listOf(
            ChatPrefetchPlanner.Target("room", "z", 10L),
            ChatPrefetchPlanner.Target("bot", "y", 10L),
            ChatPrefetchPlanner.Target("agent", "x", 10L),
            ChatPrefetchPlanner.Target("bot", "x", 10L),
        )
        assertEquals(
            listOf("agent:x", "bot:x", "bot:y", "room:z"),
            ChatPrefetchPlanner.plan(ties, null, null).map { "${it.kind}:${it.id}" },
        )
        assertEquals(emptyList(), ChatPrefetchPlanner.plan(emptyList(), "bot", "a"))
    }
}
