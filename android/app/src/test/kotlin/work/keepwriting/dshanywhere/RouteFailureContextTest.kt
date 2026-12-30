package work.keepwriting.dshanywhere

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import work.keepwriting.core.RouteFailureFacts

class RouteFailureContextTest {
    // [req:diagnostics-reporting#route-failure-diagnostics]
    @Test
    fun routeFailureFactsMapsNetworkAndVpn() {
        fun type(connected: Boolean = true, wifi: Boolean = false, cellular: Boolean = false, ethernet: Boolean = false) =
            routeFailureFacts(connected, wifi, cellular, ethernet, vpn = false, tailnet = "CONNECTED").networkType
        assertEquals("none", type(connected = false, wifi = true, cellular = true, ethernet = true))
        assertEquals("wifi", type(wifi = true, cellular = true, ethernet = true))
        assertEquals("cellular", type(cellular = true, ethernet = true))
        assertEquals("ethernet", type(ethernet = true))
        assertEquals("other", type())

        // 开着系统 VPN 时仍报底下的网络类型；Tailscale 状态名原样带上
        assertEquals(RouteFailureFacts("wifi", true, "NEEDS_KEY"), routeFailureFacts(connected = true, wifi = true, cellular = false, ethernet = false, vpn = true, tailnet = "NEEDS_KEY"))
        // 读不到网络情况
        assertEquals(RouteFailureFacts("none", false, "FAILED"), routeFailureFacts(null, "FAILED"))
    }
}
