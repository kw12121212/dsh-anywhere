package work.keepwriting.dshanywhere

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import work.keepwriting.core.DiscoveryResult
import work.keepwriting.core.RoutePreference
import work.keepwriting.core.RouteStatus
import work.keepwriting.core.SpeedTestResult
import work.keepwriting.core.SpeedTestState
import work.keepwriting.dshanywhere.ui.components.SectionCard
import work.keepwriting.dshanywhere.ui.components.SettingsRow
import java.text.DateFormat
import java.util.Date
import java.util.Locale

/** 设置页的「家里电脑」（phone-home-access）：绑定状态、当前路线与路线偏好、地址获取时间、重新绑定与解除绑定。 */
@Composable
internal fun HomeCard(graph: AppGraph, onBind: () -> Unit) {
    var confirming by remember { mutableStateOf(false) }
    val unbinding = graph.homeUnbinding
    Column(modifier = Modifier.fillMaxWidth().padding(bottom = 16.dp)) {
        Text(
            tr("家里电脑", "Home computer"),
            style = MaterialTheme.typography.labelLarge,
            color = MaterialTheme.colorScheme.primary,
            modifier = Modifier.padding(horizontal = 4.dp),
        )
        SectionCard {
            val config = if (graph.homeBound) graph.home.config else null
            if (config == null) {
                SettingsRow(
                    title = tr("未绑定", "Not bound"),
                    hint = if (graph.home.available) {
                        tr("绑定后，在家和在外都能直接使用，不用改地址", "Once bound, the app works at home and away without changing addresses")
                    } else {
                        tr("这个安装包没有内置家里的根证书，不能绑定", "This build has no home root certificate, so it cannot bind")
                    },
                )
                SettingsRow(title = tr("连接路线", "Connection route"), hint = homeRouteUnboundText(), enabled = false)
                HomeSpeedTestRows(graph, enabled = false)
            } else {
                SettingsRow(title = config.host, hint = tr("已绑定", "Bound"))
                SettingsRow(title = tr("当前路线", "Current route"), value = routeText(graph.homeRoute), hint = routeFailureTexts(graph.homeRoute).joinToString("\n").ifEmpty { null })
                HomeRouteRows(graph, enabled = !unbinding)
                HomeSpeedTestRows(graph, enabled = !unbinding)
                val found = graph.homeDiscovery
                SettingsRow(
                    title = tr("家里地址", "Home addresses"),
                    hint = when {
                        found == null -> tr("还没有取得，正在使用绑定时的地址", "Not fetched yet. Using the addresses from binding")
                        found.source == DiscoveryResult.Source.STALE_CACHE -> tr("${timeText(found)}取得的旧地址，连上后会更新", "Old addresses from ${timeText(found)}. They update once connected")
                        else -> tr("${timeText(found)}取得", "Fetched ${timeText(found)}")
                    },
                )
                SettingsRow(title = tr("更新与诊断上报", "Updates and diagnostics"), hint = tr("由家里电脑提供，已自动开启", "Provided by your home computer and turned on automatically"))
            }
            Row(
                modifier = Modifier.fillMaxWidth().padding(start = 12.dp, end = 12.dp, bottom = 10.dp),
                horizontalArrangement = Arrangement.End,
            ) {
                if (config == null) {
                    Button(onClick = onBind, enabled = graph.home.available) { Text(tr("绑定", "Bind")) }
                } else {
                    OutlinedButton(onClick = { confirming = true }, enabled = !unbinding, modifier = Modifier.padding(end = 8.dp)) {
                        Text(if (unbinding) tr("正在解除", "Unbinding") else tr("解除绑定", "Unbind"))
                    }
                    OutlinedButton(onClick = onBind, enabled = !unbinding) { Text(tr("重新绑定", "Bind again")) }
                }
            }
        }
    }
    if (confirming) {
        AlertDialog(
            onDismissRequest = { confirming = false },
            title = { Text(tr("解除绑定？", "Unbind?")) },
            text = {
                Text(
                    tr(
                        "这台手机会清除登记和登录，恢复使用原来填写的地址。要再次使用，需要回家重新绑定。家里电脑上还要吊销这台手机。",
                        "This phone clears its registration and sign-in and goes back to the address you entered before. To use it again you must bind at home. Also revoke this phone on your home computer.",
                    ),
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    confirming = false
                    graph.unbindHome()
                }) { Text(tr("解除绑定", "Unbind"), color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = { TextButton(onClick = { confirming = false }) { Text(tr("取消", "Cancel")) } },
        )
    }
}

/** 路线偏好（manual-route-choice）：选择只保存，对下一次连接生效；要马上使用就点「立即重连」。 */
@Composable
private fun HomeRouteRows(graph: AppGraph, enabled: Boolean) {
    var choosing by remember { mutableStateOf(false) }
    var saveFailed by remember { mutableStateOf(false) }
    val preference = graph.homeRoutePreference
    val choose = { chosen: RoutePreference -> saveFailed = !graph.setHomeRoutePreference(chosen) }
    SettingsRow(
        title = tr("连接路线", "Connection route"),
        value = preferenceName(preference),
        hint = if (saveFailed) tr("没有保存：手机存储出错，请再试一次", "Not saved: phone storage failed. Try again")
        else tr("更改后下次连接生效，点「立即重连」马上使用", "Changes apply on the next connection. Tap Reconnect now to use them right away"),
        enabled = enabled,
        onClick = { choosing = true },
    )
    Row(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp),
        horizontalArrangement = Arrangement.End,
    ) {
        if (offersAutoRoute(preference)) TextButton(onClick = { choose(RoutePreference.AUTO) }, enabled = enabled) { Text(tr("切回自动", "Back to automatic")) }
        TextButton(onClick = { reconnectHome(graph) }, enabled = enabled) { Text(tr("立即重连", "Reconnect now")) }
    }
    if (choosing) {
        AlertDialog(
            onDismissRequest = { choosing = false },
            title = { Text(tr("连接路线", "Connection route")) },
            text = {
                Column {
                    Text(
                        tr("选定一条路线后只走这一条，连不上也不会换到别的路线", "Once you pick a route, only that one is used, even if it cannot connect"),
                        style = MaterialTheme.typography.bodySmall,
                    )
                    Column(modifier = Modifier.fillMaxWidth().selectableGroup()) {
                        for ((value, label) in homeRouteChoices()) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                modifier = Modifier.fillMaxWidth().selectable(
                                    selected = value == preference,
                                    role = Role.RadioButton,
                                    onClick = {
                                        choosing = false
                                        choose(value)
                                    },
                                ).padding(vertical = 14.dp),
                            ) {
                                RadioButton(selected = value == preference, onClick = null)
                                Text(label, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(start = 16.dp))
                            }
                        }
                    }
                }
            },
            confirmButton = { TextButton(onClick = { choosing = false }) { Text(tr("取消", "Cancel")) } },
        )
    }
}

/** 连接路线测速（route-speed-test）：能不能开始由 [AppGraph.home] 决定，这里只显示它的状态。 */
@Composable
private fun HomeSpeedTestRows(graph: AppGraph, enabled: Boolean) {
    val state = graph.homeSpeedTest
    val registered = graph.homeBound && graph.homeRegistered
    val running = state.phase == SpeedTestState.Phase.RUNNING
    Column(modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite }) {
        SettingsRow(title = tr("路线测速", "Route speed test"), hint = speedTestHint(state, registered), enabled = registered)
    }
    if (registered) {
        for (result in state.results) {
            val (title, detail) = speedTestLine(result, state)
            Column(modifier = Modifier.semantics(mergeDescendants = true) {}) { SettingsRow(title = title, hint = detail) }
        }
    }
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp),
        horizontalArrangement = Arrangement.End,
    ) {
        if (registered && !running && state.cooldownMs > 0) SpeedTestCooldown(state)
        if (running && registered) TextButton(onClick = graph::cancelHomeSpeedTest, enabled = enabled) { Text(tr("取消测速", "Cancel speed test")) }
        else TextButton(onClick = graph::startHomeSpeedTest, enabled = enabled && canStartSpeedTest(state, registered)) { Text(tr("测速", "Test speed")) }
    }
}

/** 倒计时只供显示；什么时候能再测，等 [AppGraph.homeSpeedTest] 更新。 */
@Composable
private fun SpeedTestCooldown(state: SpeedTestState) {
    var seconds by remember(state) { mutableStateOf(cooldownSeconds(state.cooldownMs)) }
    LaunchedEffect(state) {
        while (seconds > 1) {
            delay(1_000)
            seconds--
        }
    }
    Text(speedTestCooldownText(seconds), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
}

internal fun canStartSpeedTest(state: SpeedTestState, registered: Boolean): Boolean =
    registered && state.phase != SpeedTestState.Phase.RUNNING && state.cooldownMs == 0L

internal fun speedTestHint(state: SpeedTestState, registered: Boolean): String {
    val reference = tr("测速只做参考，不会改变当前路线或已保存的偏好", "For reference only. This does not change the current route or your saved preference")
    return when {
        !registered -> tr("先绑定并登记设备证书后才能测速", "Bind and register this device first to test speed")
        state.phase == SpeedTestState.Phase.RUNNING -> tr("正在测速…", "Testing speed…") + "\n" + reference
        state.phase == SpeedTestState.Phase.CANCELLED -> tr("已取消测速，没有保留结果", "Speed test cancelled. No results were kept") + "\n" + reference
        else -> reference
    }
}

internal fun cooldownSeconds(ms: Long): Long = (ms + 999) / 1_000

internal fun speedTestCooldownText(seconds: Long): String = tr("$seconds 秒后可以再次测速", "You can test again in $seconds s")

/** 一条路线的结果：标题与说明；失败时原因写在标题里。 */
internal fun speedTestLine(result: SpeedTestResult, state: SpeedTestState): Pair<String, String?> = when (result) {
    is SpeedTestResult.Failed -> routeFailureTexts(RouteStatus(RouteStatus.Phase.OFFLINE, failures = mapOf(result.route to result.reason))).single() to null
    is SpeedTestResult.Success -> {
        val speed = speedText(result.bytesPerSec)
        val numbers = tr("建连 ${result.connectMs} 毫秒 · 首字节 ${result.ttfbMs} 毫秒 · 速度 $speed", "Connect ${result.connectMs} ms · First byte ${result.ttfbMs} ms · Speed $speed")
        val marks = listOfNotNull(
            tr("平均速度第一", "Fastest on average").takeIf { result.route == state.fastest },
            tr("首字节最快", "Quickest first byte").takeIf { result.route == state.fastestTtfb },
        )
        preferenceName(RoutePreference.entries.first { it.kind == result.route }) to listOfNotNull(numbers, marks.joinToString(" · ").ifEmpty { null }).joinToString("\n")
    }
}

/** 每秒字节数的写法，与桌面端的 speedText 相同。 */
internal fun speedText(bytesPerSec: Long): String = when {
    bytesPerSec < 1_000 -> "$bytesPerSec B/s"
    bytesPerSec < 1_000_000 -> String.format(Locale.ROOT, "%.1f KB/s", bytesPerSec / 1e3)
    else -> String.format(Locale.ROOT, "%.1f MB/s", bytesPerSec / 1e6)
}

/** 可选的路线偏好与名称，按显示顺序。 */
internal fun homeRouteChoices(): List<Pair<RoutePreference, String>> = listOf(
    RoutePreference.AUTO to tr("自动（推荐）", "Automatic (recommended)"),
    RoutePreference.LAN to tr("局域网", "LAN"),
    RoutePreference.RELAY to tr("公网中转", "Relay"),
    RoutePreference.TAILSCALE to "Tailscale",
)

internal fun preferenceName(preference: RoutePreference): String = homeRouteChoices().first { it.first == preference }.second

/** 连接详情里的「已选路线」。 */
internal fun preferenceNote(preference: RoutePreference): String =
    tr("已选路线：${preferenceName(preference)}", "Chosen route: ${preferenceName(preference)}")

internal fun offersAutoRoute(preference: RoutePreference): Boolean = preference != RoutePreference.AUTO

internal fun homeRouteUnboundText(): String = tr("绑定后才能选择连接路线", "Bind first to choose a connection route")

/** 只清选路状态不会重建在役连接，所以交给持有连接的外壳。 */
internal fun reconnectHome(graph: AppGraph) { graph.homeReconnect?.invoke() }

private fun timeText(found: DiscoveryResult): String = DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT).format(Date(found.fetchedAtMs))
