package work.keepwriting.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith

/**
 * pca b1c7d5db 回归：并发缩表后测量期读快照不越界。
 *
 * 仅覆盖冻结副本的纯索引边界不变量；Compose UI 测量期渲染竞态不在 JVM 单测覆盖内
 * （见 RUNBOOK 测试诚实性），由真机验证补足。
 */
class ChatListSnapshotTest {
    @Test
    fun snapshotReadAfterConcurrentShrinkKeepsOldIndexValid() {
        val live = (0 until 200).toMutableList()
        val snapshot = chatRowsSnapshot(live)
        // 模拟 executor 缩表：200 行 → 110 行（对应崩溃现场 index 198, size 110）
        live.clear()
        live.addAll(0 until 110)
        // 测量期按旧索引读冻结副本：索引仍有效
        assertEquals(199, snapshot[199])
        // 活表直读正是现网崩溃路径：同形态读必须抛出
        assertFailsWith<IndexOutOfBoundsException> { live[198] }
    }
}
