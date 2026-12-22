package work.keepwriting.dshanywhere

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import work.keepwriting.core.HarnessUrl
import work.keepwriting.core.SetupCheck
import work.keepwriting.core.TunnelStateMachine

/**
 * 首次设置页：无有效配置时显示。一页提供可选的 Tailscale auth key 与 dsh 地址；地址
 * 实时校验（非法禁用按钮并显示原因；空输入只禁用、不显示错误）。点击「开始使用」
 * 先验证（填了 key 先连隧道，再探测地址可达；android-setup-verify），失败在对应输入
 * 下显示原因且不保存；通过才保存并进入主页面。key 不回显，错误文案不含 token 与 key。
 */
@Composable
fun FirstRunScreen(graph: AppGraph, onComplete: () -> Unit) {
    var binding by remember { mutableStateOf(graph.homeBinding.busy) }
    if (binding) {
        HomeBindScreen(graph, onDone = { binding = false; onComplete() }, onClose = { binding = false })
        return
    }
    var input by remember { mutableStateOf("") }
    var keyInput by remember { mutableStateOf("") }
    var saveError by remember { mutableStateOf(false) }
    var verifying by remember { mutableStateOf(false) }
    var stage by remember { mutableStateOf<SetupCheck.Stage?>(null) }
    var failure by remember { mutableStateOf<SetupCheck.Result?>(null) }
    val errorCategory = remember(input) { HarnessUrl.errorCategory(input) }
    val inputPresent = input.isNotBlank()
    val tunnel = graph.tunnel
    val scope = rememberCoroutineScope()

    Surface(modifier = Modifier.fillMaxSize()) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                // 小屏/弹键盘时 key+地址+按钮+错误行超过一屏，必须可滚动。
                .verticalScroll(rememberScrollState())
                .padding(24.dp),
            verticalArrangement = Arrangement.Center,
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            // 品牌标识（android-settings-polish）：应用图标 + 名称 + 地址→连接→完成步骤指示；
            // 步骤一承载全部输入（设计决策 firstrun-steps-presentation-only），验证期高亮步骤二
            Image(
                painter = painterResource(R.mipmap.ic_launcher),
                contentDescription = null,
                modifier = Modifier.size(56.dp).clip(CircleShape),
            )
            Spacer(Modifier.height(12.dp))
            Text(stringResource(R.string.app_name), style = MaterialTheme.typography.titleMedium)
            Spacer(Modifier.height(8.dp))
            Text(stringResource(R.string.first_run_title), style = MaterialTheme.typography.headlineMedium)
            Spacer(Modifier.height(8.dp))
            Text(stringResource(R.string.first_run_welcome), style = MaterialTheme.typography.bodyMedium)
            Spacer(Modifier.height(16.dp))
            SetupSteps(current = if (verifying) 1 else 0)
            Spacer(Modifier.height(20.dp))
            if (graph.configState == AppGraph.ConfigState.InvalidConfig) {
                Text(
                    stringResource(R.string.first_run_invalid_config),
                    color = MaterialTheme.colorScheme.error,
                    style = MaterialTheme.typography.bodyMedium,
                )
                Spacer(Modifier.height(8.dp))
            }

            // 绑定家里电脑（phone-home-access）：安装包内置了家里根证书才出现；下面的手工填写照旧
            if (graph.home.available) {
                Button(onClick = { binding = true }, enabled = !verifying) { Text(tr("扫码绑定家里电脑", "Scan to bind your home computer")) }
                Spacer(Modifier.height(8.dp))
                Text(tr("或者手工填写地址", "Or enter an address yourself"), style = MaterialTheme.typography.bodySmall)
                Spacer(Modifier.height(12.dp))
            }
            Column(modifier = Modifier.fillMaxWidth().widthIn(max = 480.dp)) {
                Text(stringResource(R.string.first_run_tunnel_section), style = MaterialTheme.typography.titleSmall)
                Spacer(Modifier.height(4.dp))
                if (tunnel.state == TunnelStateMachine.State.CONNECTED) {
                    Text(
                        stringResource(R.string.first_run_tunnel_connected, tunnel.nodeName),
                        style = MaterialTheme.typography.bodyMedium,
                    )
                } else {
                    OutlinedTextField(
                        value = keyInput,
                        onValueChange = {
                            keyInput = it
                            failure = null
                        },
                        label = { Text(stringResource(R.string.first_run_tunnel_label)) },
                        // key 不回显（密码型），也不进任何日志。
                        visualTransformation = PasswordVisualTransformation(),
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                        isError = failure is SetupCheck.Result.MissingKey || failure is SetupCheck.Result.TunnelFailed,
                        enabled = !verifying,
                        modifier = Modifier.fillMaxWidth(),
                        singleLine = true,
                    )
                    when (val f = failure) {
                        SetupCheck.Result.MissingKey -> ErrorLine(stringResource(R.string.verify_missing_key))
                        is SetupCheck.Result.TunnelFailed -> {
                            ErrorLine(tunnelStateText(f.state))
                            if (tunnel.failureReason.isNotEmpty()) ErrorLine(tunnel.failureReason)
                        }
                        else -> {}
                    }
                }
                Spacer(Modifier.height(16.dp))
                OutlinedTextField(
                    value = input,
                    onValueChange = {
                        input = it
                        saveError = false
                        failure = null
                    },
                    label = { Text(stringResource(R.string.first_run_hint)) },
                    isError = (inputPresent && errorCategory != null) || failure is SetupCheck.Result.Unreachable,
                    enabled = !verifying,
                    modifier = Modifier.fillMaxWidth(),
                    singleLine = true,
                )
                if (inputPresent && errorCategory != null) {
                    ErrorLine(stringResource(categoryMessage(errorCategory)))
                }
                (failure as? SetupCheck.Result.Unreachable)?.let { f ->
                    ErrorLine(stringResource(reasonMessage(f.reason)))
                    ErrorLine(stringResource(verifyHint(input)))
                }
            }
            Spacer(Modifier.height(16.dp))
            Button(
                onClick = {
                    // 同一帧内连点：重组禁用按钮之前只受理第一次。
                    if (verifying) return@Button
                    failure = null
                    saveError = false
                    verifying = true
                    scope.launch {
                        val result = withContext(Dispatchers.IO) {
                            graph.verifySetup(input, keyInput) { stage = it }
                        }
                        verifying = false
                        stage = null
                        if (result is SetupCheck.Result.Ok) {
                            try {
                                graph.save(input)
                                onComplete()
                            } catch (_: Exception) {
                                // 校验已通过，只可能是写入失败。
                                saveError = true
                            }
                        } else {
                            failure = result
                        }
                    }
                },
                enabled = errorCategory == null && inputPresent && !verifying,
            ) {
                Text(stringResource(R.string.first_run_button))
            }
            if (verifying) {
                Spacer(Modifier.height(12.dp))
                VerifyProgress(stage)
            }
            if (saveError) {
                Spacer(Modifier.height(8.dp))
                Text(
                    stringResource(R.string.save_failed),
                    color = MaterialTheme.colorScheme.error,
                    style = MaterialTheme.typography.bodyMedium,
                )
            }
        }
    }
}

/** 步骤指示（地址→连接→完成）：已完成=实心主色、当前=主色容器高亮、未到=中性；完成即进入主页面（无第三屏）。 */
@Composable
private fun SetupSteps(current: Int) {
    val steps = listOf(tr("地址", "Address"), tr("连接", "Connect"), tr("完成", "Done"))
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier.fillMaxWidth().widthIn(max = 480.dp),
    ) {
        steps.forEachIndexed { i, label ->
            val done = i < current
            val active = i == current
            Box(
                contentAlignment = Alignment.Center,
                modifier = Modifier
                    .size(28.dp)
                    .clip(CircleShape)
                    .background(
                        when {
                            done -> MaterialTheme.colorScheme.primary
                            active -> MaterialTheme.colorScheme.primaryContainer
                            else -> MaterialTheme.colorScheme.surfaceVariant
                        }
                    ),
            ) {
                Text(
                    "${i + 1}",
                    style = MaterialTheme.typography.labelMedium,
                    color = when {
                        done -> MaterialTheme.colorScheme.onPrimary
                        active -> MaterialTheme.colorScheme.onPrimaryContainer
                        else -> MaterialTheme.colorScheme.onSurfaceVariant
                    },
                )
            }
            Spacer(Modifier.width(6.dp))
            Text(
                label,
                style = MaterialTheme.typography.labelMedium,
                color = if (done || active) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
            )
            if (i < steps.lastIndex) {
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .height(2.dp)
                        .padding(horizontal = 6.dp)
                        .background(if (i < current) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.surfaceVariant)
                )
                Spacer(Modifier.width(6.dp))
            }
        }
    }
}

/** 验证进度：转圈 + 当前阶段（连接 Tailscale / 检查地址）。 */
@Composable
internal fun VerifyProgress(stage: SetupCheck.Stage?) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp)
        Text(
            stringResource(
                when (stage) {
                    SetupCheck.Stage.TUNNEL -> R.string.verify_stage_tunnel
                    SetupCheck.Stage.PROBE -> R.string.verify_stage_probe
                    null -> R.string.settings_verifying
                },
            ),
            style = MaterialTheme.typography.bodyMedium,
        )
    }
}

@Composable
internal fun ErrorLine(text: String) {
    Spacer(Modifier.height(4.dp))
    Text(text, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
}

/** 地址不可达时的检查提示：tailnet 地址额外提醒确认主机在 tailnet 中在线。 */
internal fun verifyHint(rawUrl: String): Int {
    val clean = try {
        HarnessUrl.normalize(rawUrl)
    } catch (_: HarnessUrl.ValidationError) {
        return R.string.verify_hint_address
    }
    return when (SetupCheck.errorHint(clean)) {
        SetupCheck.Hint.CHECK_TAILSCALE -> R.string.verify_hint_tailscale
        SetupCheck.Hint.CHECK_ADDRESS -> R.string.verify_hint_address
    }
}

/** 把 core 的错误类别映射到界面文案（固定文本，不回显输入）。 */
internal fun categoryMessage(category: HarnessUrl.ErrorCategory): Int = when (category) {
    HarnessUrl.ErrorCategory.EMPTY -> R.string.error_empty
    HarnessUrl.ErrorCategory.MALFORMED -> R.string.error_malformed
    HarnessUrl.ErrorCategory.NOT_ABSOLUTE -> R.string.error_not_absolute
    HarnessUrl.ErrorCategory.UNSUPPORTED_SCHEME -> R.string.error_unsupported_scheme
}
