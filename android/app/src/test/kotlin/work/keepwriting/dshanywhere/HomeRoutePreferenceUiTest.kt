package work.keepwriting.dshanywhere

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import work.keepwriting.core.RouteFailure
import work.keepwriting.core.RouteKind
import work.keepwriting.core.RoutePreference
import work.keepwriting.core.RouteStatus

/** 设置页与连接详情里的路线偏好（manual-route-choice）。 */
class HomeRoutePreferenceUiTest {
    // [req:phone-home-access#route-visible]（manual-choice-shown、manual-failure-reason、manual-not-bound）
    // [req:home-route-selection#manual-route-choice]
    @Test
    fun homeRouteChoicesAndFailureText() {
        assertEquals(listOf("自动（推荐）", "局域网", "公网中转", "Tailscale"), homeRouteChoices().map { it.second })
        assertEquals(RoutePreference.entries, homeRouteChoices().map { it.first })
        assertEquals("已选路线：公网中转", preferenceNote(RoutePreference.RELAY))
        assertEquals("绑定后才能选择连接路线", homeRouteUnboundText())

        // 已连上：显示走的路线，没有失败原因；改了偏好也仍是现在走的那条
        val connected = RouteStatus(RouteStatus.Phase.CONNECTED, RouteKind.RELAY, RoutePreference.LAN)
        assertEquals("公网中转", routeText(connected))
        assertEquals(emptyList<String>(), routeFailureTexts(connected))

        // 固定路线失败：只说这一条，写明原因
        val reasons = RouteFailure.entries.associateWith { why ->
            routeFailureTexts(RouteStatus(RouteStatus.Phase.OFFLINE, RouteKind.LAN, RoutePreference.LAN, mapOf(RouteKind.LAN to why))).single()
        }
        for ((why, text) in reasons) assertTrue(text.startsWith("局域网："), "$why $text")
        assertEquals(RouteFailure.entries.size, reasons.values.toSet().size, "每种原因说法不同")
        assertTrue("不是你家的电脑" in reasons.getValue(RouteFailure.UNTRUSTED))
        assertTrue("没有提供这条路线" in reasons.getValue(RouteFailure.UNAVAILABLE))

        // 自动选路全部失败：每条路线各说各的
        val all = mapOf(RouteKind.LAN to RouteFailure.TIMEOUT, RouteKind.RELAY to RouteFailure.REFUSED, RouteKind.TAILSCALE to RouteFailure.DNS)
        assertEquals(
            listOf("局域网：连接超时", "公网中转：拒绝连接", "Tailscale：找不到地址"),
            routeFailureTexts(RouteStatus(RouteStatus.Phase.OFFLINE, failures = all)),
        )
    }

    @Test
    fun backToAutoIsOfferedOnlyWhenFixed() {
        assertFalse(offersAutoRoute(RoutePreference.AUTO))
        for (fixed in RoutePreference.entries - RoutePreference.AUTO) assertTrue(offersAutoRoute(fixed))
    }

    /** 「立即重连」要交给持有连接的外壳；没有外壳时什么都不做。 */
    @Test
    fun reconnectGoesThroughTheConnectionInService() {
        val graph = graphWithoutAndroid()
        reconnectHome(graph)
        var reconnects = 0
        graph.homeReconnect = { reconnects++ }
        reconnectHome(graph)
        assertEquals(1, reconnects)
    }

    /** AppGraph 的构造要用到 Android 系统服务；这里只用它的一个字段，跳过构造。 */
    private fun graphWithoutAndroid(): AppGraph {
        val unsafe = Class.forName("sun.misc.Unsafe")
        val instance = unsafe.getDeclaredField("theUnsafe").apply { isAccessible = true }.get(null)
        return unsafe.getMethod("allocateInstance", Class::class.java).invoke(instance, AppGraph::class.java) as AppGraph
    }
}
