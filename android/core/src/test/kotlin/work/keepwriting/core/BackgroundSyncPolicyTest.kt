package work.keepwriting.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** background-sync：Worker 返回值分类与重试上限、何时跳过、何时算同步完成。 */
class BackgroundSyncPolicyTest {
    @Test
    fun workerOutcomeClassifiesAndCapsRetries() {
        // 完成、取消、会话失效、被拒绝：任何一次都不重试
        val finalResults = listOf(
            BackgroundSyncPolicy.SyncResult.OK,
            BackgroundSyncPolicy.SyncResult.CANCELLED,
            BackgroundSyncPolicy.SyncResult.AUTH_REQUIRED,
            BackgroundSyncPolicy.SyncResult.FORBIDDEN,
        )
        for (result in finalResults) {
            for (attempt in listOf(0, 1, 2, 3, 9)) {
                assertEquals(
                    BackgroundSyncPolicy.SyncOutcome.SUCCESS,
                    BackgroundSyncPolicy.workerOutcome(result, attempt),
                    "$result attempt=$attempt",
                )
            }
        }
        // 网络类失败：尝试次数还没到上限时重试，到上限后不再重试
        val retryable = listOf(BackgroundSyncPolicy.SyncResult.UNREACHABLE, BackgroundSyncPolicy.SyncResult.TIMEOUT)
        for (result in retryable) {
            assertEquals(BackgroundSyncPolicy.SyncOutcome.RETRY, BackgroundSyncPolicy.workerOutcome(result, 0), "$result 首次")
            assertEquals(BackgroundSyncPolicy.SyncOutcome.RETRY, BackgroundSyncPolicy.workerOutcome(result, 1), "$result 第二次")
            assertEquals(BackgroundSyncPolicy.SyncOutcome.RETRY, BackgroundSyncPolicy.workerOutcome(result, 2), "$result 第三次")
            assertEquals(BackgroundSyncPolicy.SyncOutcome.SUCCESS, BackgroundSyncPolicy.workerOutcome(result, 3), "$result 到上限")
            assertEquals(BackgroundSyncPolicy.SyncOutcome.SUCCESS, BackgroundSyncPolicy.workerOutcome(result, 99), "$result 远超上限")
        }
        // 默认上限 3，可调
        assertEquals(3, BackgroundSyncPolicy.MAX_ATTEMPTS)
        assertEquals(
            BackgroundSyncPolicy.SyncOutcome.RETRY,
            BackgroundSyncPolicy.workerOutcome(BackgroundSyncPolicy.SyncResult.TIMEOUT, 4, maxAttempts = 5),
        )
        assertEquals(
            BackgroundSyncPolicy.SyncOutcome.SUCCESS,
            BackgroundSyncPolicy.workerOutcome(BackgroundSyncPolicy.SyncResult.TIMEOUT, 5, maxAttempts = 5),
        )
        // 每个结果都有归类，没有漏掉的
        for (result in BackgroundSyncPolicy.SyncResult.values()) {
            assertTrue(result in finalResults || result in retryable, "$result 未归类")
        }
    }

    @Test
    fun skipAndQuiescentRules() {
        // 前台活跃或地址未配置：跳过
        assertTrue(BackgroundSyncPolicy.shouldSkip(foregroundActive = true, configReady = true))
        assertTrue(BackgroundSyncPolicy.shouldSkip(foregroundActive = false, configReady = false))
        assertTrue(BackgroundSyncPolicy.shouldSkip(foregroundActive = true, configReady = false))
        assertFalse(BackgroundSyncPolicy.shouldSkip(foregroundActive = false, configReady = true))

        // 四个条件都满足才算完成
        assertTrue(BackgroundSyncPolicy.quiescent(stateApplied = true, prefetchIdle = true, flushing = false, sendingRows = 0))
        // state 还没应用
        assertFalse(BackgroundSyncPolicy.quiescent(stateApplied = false, prefetchIdle = true, flushing = false, sendingRows = 0))
        // 预取还有待执行或在途
        assertFalse(BackgroundSyncPolicy.quiescent(stateApplied = true, prefetchIdle = false, flushing = false, sendingRows = 0))
        // 补发循环在跑：传进来的是 flushing 原值，为真即未完成
        assertFalse(BackgroundSyncPolicy.quiescent(stateApplied = true, prefetchIdle = true, flushing = true, sendingRows = 0))
        // 还有发送中的行
        assertFalse(BackgroundSyncPolicy.quiescent(stateApplied = true, prefetchIdle = true, flushing = false, sendingRows = 1))
        assertFalse(BackgroundSyncPolicy.quiescent(stateApplied = true, prefetchIdle = true, flushing = false, sendingRows = -1))
    }
}
