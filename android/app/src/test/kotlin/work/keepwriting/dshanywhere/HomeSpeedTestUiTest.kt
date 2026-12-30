package work.keepwriting.dshanywhere

import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import work.keepwriting.core.ChatBars
import work.keepwriting.core.I18n
import work.keepwriting.core.RouteFailure
import work.keepwriting.core.RouteKind
import work.keepwriting.core.SpeedTestResult
import work.keepwriting.core.SpeedTestState
import work.keepwriting.core.SpeedTestState.Phase

/** 设置页「家里电脑」的路线测速（route-speed-test）。 */
class HomeSpeedTestUiTest {
    private val relay = SpeedTestResult.Success(RouteKind.RELAY, connectMs = 40, ttfbMs = 21, requests = 12, bytesPerResponse = 900, bytesPerSec = 45_000)
    private val lan = SpeedTestResult.Success(RouteKind.LAN, connectMs = 3, ttfbMs = 2, requests = 12, bytesPerResponse = 900, bytesPerSec = 30_500)
    private val tailscale = SpeedTestResult.Failed(RouteKind.TAILSCALE, RouteFailure.UNTRUSTED)
    private val done = SpeedTestState(Phase.DONE, listOf(relay, lan, tailscale), fastest = RouteKind.RELAY, fastestTtfb = RouteKind.LAN, cooldownMs = 29_200)

    private fun lines(s: SpeedTestState) = s.results.map { speedTestLine(it, s) }

    @AfterEach
    fun tearDown() { I18n.lang = ChatBars.Lang.ZH }

    // [req:phone-home-access#route-visible]（speed-test-shown、speed-test-disabled）
    @Test
    fun homeSpeedTestTextAndState() {
        val reference = "测速只做参考，不会改变当前路线或已保存的偏好"
        assertEquals(reference, speedTestHint(SpeedTestState(), registered = true))
        assertEquals(reference, speedTestHint(done, registered = true))
        assertEquals("正在测速…\n$reference", speedTestHint(SpeedTestState(Phase.RUNNING), registered = true))
        assertEquals("已取消测速，没有保留结果\n$reference", speedTestHint(SpeedTestState(Phase.CANCELLED), registered = true))
        for (phase in Phase.entries) assertEquals("先绑定并登记设备证书后才能测速", speedTestHint(SpeedTestState(phase), registered = false))

        // 按给出的顺序显示，不另排
        assertEquals(
            listOf(
                "公网中转" to "建连 40 毫秒 · 首字节 21 毫秒 · 速度 45.0 KB/s\n平均速度第一",
                "局域网" to "建连 3 毫秒 · 首字节 2 毫秒 · 速度 30.5 KB/s\n首字节最快",
                "Tailscale：证书不受信任，不是你家的电脑" to null,
            ),
            lines(done),
        )
        assertTrue(speedTestLine(relay, done.copy(fastestTtfb = RouteKind.RELAY)).second!!.endsWith("\n平均速度第一 · 首字节最快"))
        assertEquals(
            listOf("局域网：连接超时", "局域网：拒绝连接", "局域网：找不到地址", "局域网：证书不受信任，不是你家的电脑", "局域网：连接失败"),
            (RouteFailure.entries - RouteFailure.UNAVAILABLE).map { speedTestLine(SpeedTestResult.Failed(RouteKind.LAN, it), done).first },
        )
        assertEquals(listOf("0 B/s", "999 B/s", "1.0 KB/s", "45.7 KB/s", "1.0 MB/s", "12.3 MB/s"), listOf(0L, 999, 1_000, 45_678, 1_000_000, 12_345_678).map(::speedText))

        // 没有登记、正在测、冷却时都不能开始；剩余时间归零后恢复
        assertTrue(canStartSpeedTest(SpeedTestState(), registered = true))
        assertFalse(canStartSpeedTest(SpeedTestState(), registered = false))
        assertFalse(canStartSpeedTest(SpeedTestState(Phase.RUNNING), registered = true))
        assertFalse(canStartSpeedTest(done.copy(cooldownMs = 1), registered = true))
        assertTrue(canStartSpeedTest(done.copy(cooldownMs = 0), registered = true))
        assertEquals(listOf(1L, 1L, 2L, 30L), listOf(1L, 1_000, 1_001, 29_200).map(::cooldownSeconds))
        assertEquals("30 秒后可以再次测速", speedTestCooldownText(30))
    }

    @Test
    fun englishHasNoChinese() {
        I18n.lang = ChatBars.Lang.EN
        val texts = Phase.entries.flatMap { p -> listOf(true, false).map { speedTestHint(SpeedTestState(p), it) } } + speedTestCooldownText(5) + lines(done).flatMap { listOfNotNull(it.first, it.second) }
        for (t in texts) assertFalse(Regex("[\\u3000-\\u303f\\u4e00-\\u9fff\\uff00-\\uffef]").containsMatchIn(t), t)
        assertEquals("Relay" to "Connect 40 ms · First byte 21 ms · Speed 45.0 KB/s\nFastest on average", lines(done).first())
    }
}
