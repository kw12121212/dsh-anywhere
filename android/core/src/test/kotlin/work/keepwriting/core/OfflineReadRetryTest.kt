package work.keepwriting.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * 弱网幂等读重试策略（weak-network-chat-resilience 的 read-retry-before-fallback、
 * write-no-auto-retry 与 http-and-business-errors-not-retried）。
 */
class OfflineReadRetryTest {
    private val retryableEndpoints = OfflineCache.CACHEABLE_ENDPOINTS + "state"

    @Test
    fun retryDecisionByStatusAndEndpoint() {
        // 端点清单就是可缓存只读端点加 state，不另行维护
        assertEquals(retryableEndpoints, OfflineReadRetry.READ_RETRY_ENDPOINTS)
        assertTrue("state" in OfflineReadRetry.READ_RETRY_ENDPOINTS)

        for (endpoint in retryableEndpoints) {
            // 网络层失败（没有状态码）与 408 / 429 / 5xx 重试
            assertTrue(OfflineReadRetry.shouldRetry(endpoint, status = null, botError = false), "$endpoint 网络失败应重试")
            for (status in listOf(408, 429, 500, 502, 503, 599)) {
                assertTrue(OfflineReadRetry.shouldRetry(endpoint, status = status, botError = false), "$endpoint $status 应重试")
            }
            // 其余 4xx、401 / 403 不重试
            for (status in listOf(400, 401, 403, 404, 405, 409, 422)) {
                assertFalse(OfflineReadRetry.shouldRetry(endpoint, status = status, botError = false), "$endpoint $status 不应重试")
            }
            // Bot 业务错误不重试，哪怕带着 5xx
            assertFalse(OfflineReadRetry.shouldRetry(endpoint, status = null, botError = true), "$endpoint BotError 不应重试")
            assertFalse(OfflineReadRetry.shouldRetry(endpoint, status = 503, botError = true), "$endpoint BotError+503 不应重试")
            // 慢端点不自动重试
            assertFalse(OfflineReadRetry.shouldRetry(endpoint, status = null, botError = false, slow = true), "$endpoint 慢端点不应重试")
        }

        // 写端点与未知端点永不自动重试
        for (endpoint in listOf("send", "room-send", "stop", "answer", "capabilities", "hello", "earlier-page", "")) {
            assertFalse(OfflineReadRetry.shouldRetry(endpoint, status = null, botError = false), "$endpoint 不在重试清单")
            assertFalse(OfflineReadRetry.shouldRetry(endpoint, status = 503, botError = false), "$endpoint 5xx 也不重试")
        }
    }

    @Test
    fun retryDelaysAndBudget() {
        assertEquals(2, OfflineReadRetry.MAX_RETRIES)
        assertEquals(15_000L, OfflineReadRetry.RETRY_BUDGET_MS)
        assertEquals(300L, OfflineReadRetry.delayMs(1))
        assertEquals(1_000L, OfflineReadRetry.delayMs(2))
        // 越界的次数按端点收敛，不会算出 0 或负延迟
        assertEquals(300L, OfflineReadRetry.delayMs(0))
        assertEquals(1_000L, OfflineReadRetry.delayMs(3))

        assertFalse(OfflineReadRetry.budgetExceeded(0))
        assertFalse(OfflineReadRetry.budgetExceeded(14_999))
        assertTrue(OfflineReadRetry.budgetExceeded(15_000))
        assertTrue(OfflineReadRetry.budgetExceeded(60_000))
    }
}
