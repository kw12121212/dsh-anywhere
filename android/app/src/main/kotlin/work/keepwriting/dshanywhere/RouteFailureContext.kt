package work.keepwriting.dshanywhere

import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import work.keepwriting.core.RouteFailureFacts

/** 路线失败时手机的网络情况（diagnostics-reporting）：只有网络类型与有没有系统 VPN，不读取任何地址或网络名。 */
fun routeFailureFacts(connected: Boolean, wifi: Boolean, cellular: Boolean, ethernet: Boolean, vpn: Boolean, tailnet: String) = RouteFailureFacts(
    networkType = when {
        !connected -> "none"
        wifi -> "wifi"
        cellular -> "cellular"
        ethernet -> "ethernet"
        else -> "other"
    },
    systemVpn = vpn,
    tailnet = tailnet,
)

/** 读不到网络情况时按没有网络处理。 */
fun routeFailureFacts(cm: ConnectivityManager?, tailnet: String): RouteFailureFacts {
    val network = try { cm?.getNetworkCapabilities(cm.activeNetwork) } catch (_: Exception) { null }
    fun has(transport: Int) = network?.hasTransport(transport) == true
    return routeFailureFacts(
        connected = network != null,
        wifi = has(NetworkCapabilities.TRANSPORT_WIFI),
        cellular = has(NetworkCapabilities.TRANSPORT_CELLULAR),
        ethernet = has(NetworkCapabilities.TRANSPORT_ETHERNET),
        vpn = has(NetworkCapabilities.TRANSPORT_VPN),
        tailnet = tailnet,
    )
}
