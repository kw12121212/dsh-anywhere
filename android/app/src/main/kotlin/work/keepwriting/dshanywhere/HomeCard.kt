package work.keepwriting.dshanywhere

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import work.keepwriting.core.DiscoveryResult
import work.keepwriting.dshanywhere.ui.components.SectionCard
import work.keepwriting.dshanywhere.ui.components.SettingsRow
import java.text.DateFormat
import java.util.Date

/** 设置页的「家里电脑」（phone-home-access）：绑定状态、当前路线、地址获取时间、重新绑定与解除绑定。 */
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
            } else {
                SettingsRow(title = config.host, hint = tr("已绑定", "Bound"))
                SettingsRow(title = tr("当前路线", "Current route"), value = routeText(graph.homeRoute))
                val found = graph.home.discovery()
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

private fun timeText(found: DiscoveryResult): String = DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT).format(Date(found.fetchedAtMs))
