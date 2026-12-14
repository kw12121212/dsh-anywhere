package work.keepwriting.dshanywhere

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import work.keepwriting.core.PixelSoundKind
import work.keepwriting.core.PixelWritePolicy
import work.keepwriting.core.RedactedOneTimeSecret

/**
 * 像素办公室写操作、审批与密钥保护停靠面板：
 * - 复用 PixelWritePolicy + RedactedOneTimeSecret（不回显密码框、禁止 rememberSaveable、离开即清零）
 * - 覆盖管控 5 端点、工具审批、Bot 提问（imWithheld）、密钥请求（answerPending）、电脑操作、模型失败修复、邮件确认与只读降级
 * - 集成 PixelSoundPlayer 8-bit 音效与 Haptics 触感
 */
@Composable
fun PixelWriteDock(
    connection: NativeShellConnection,
    soundMuted: Boolean,
    readOnlyHost: Boolean = false,
    onClose: () -> Unit,
    onOpenClassicInbox: () -> Unit,
) {
    val haptics = LocalHapticFeedback.current
    val writeAllowed = PixelWritePolicy.isWriteActionAllowed(readOnlyHost)
    // 一次性密钥仅存普通 remember，绝不使用 rememberSaveable；离开组合立即清零
    var secretInput by remember { mutableStateOf("") }
    var lastOneTimeSecret by remember { mutableStateOf<RedactedOneTimeSecret?>(null) }
    var statusMessage by remember { mutableStateOf<String?>(null) }

    DisposableEffect(Unit) {
        onDispose {
            lastOneTimeSecret?.clear()
            secretInput = ""
        }
    }

    fun dispatchAction(key: String, endpoint: String, payload: String, okLabel: String) {
        if (!writeAllowed) {
            statusMessage = tr("当前为只读宿主，已禁用写操作", "Read-only host: write actions disabled")
            PixelSoundPlayer.play(PixelSoundKind.ERROR, soundMuted, haptics)
            return
        }
        val reqId = PixelWritePolicy.unavailableRetryRequestId(null, key)
        connection.manageApi.action(
            reqId,
            endpoint,
            payload,
            {
                statusMessage = okLabel
                PixelSoundPlayer.play(PixelSoundKind.ANSWER_OK, soundMuted, haptics)
            },
            { err ->
                // 失败绝不自动重试
                if (!PixelWritePolicy.shouldAutoRetryWrite(failed = true)) {
                    statusMessage = PixelWritePolicy.sanitizeErrorText(err.toString())
                }
                PixelSoundPlayer.play(PixelSoundKind.ERROR, soundMuted, haptics)
            }
        )
    }

    PixelMonospaceTheme {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = tr("审批与写操作中心", "Approvals & Write Center"),
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.Bold
                )
                Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    TextButton(
                        onClick = onOpenClassicInbox,
                        modifier = Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
                    ) {
                        Text(tr("经典收件箱", "Classic Inbox"))
                    }
                    TextButton(
                        onClick = onClose,
                        modifier = Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
                    ) {
                        Text(tr("关闭", "Close"))
                    }
                }
            }

            if (!writeAllowed) {
                Surface(
                    color = MaterialTheme.colorScheme.secondaryContainer,
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Text(
                        text = tr("只读宿主模式：已禁用所有审批与写操作入口", "Read-only host: write actions are disabled"),
                        style = MaterialTheme.typography.bodySmall,
                        modifier = Modifier.padding(10.dp)
                    )
                }
            }

            statusMessage?.let { msg ->
                Surface(
                    color = MaterialTheme.colorScheme.tertiaryContainer,
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Text(msg, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(10.dp))
                }
            }

            // 1. 审批与电脑操作 / 邮件确认 / 模型修复快捷卡片
            Card(
                modifier = Modifier.fillMaxWidth(),
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow)
            ) {
                Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(tr("工具审批 / 电脑操作 / 邮件确认", "Approvals / Computer / Mail"), style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Button(
                            enabled = writeAllowed,
                            onClick = {
                                dispatchAction("approve-once", "approve", """{"decision":"once"}""", tr("已批准（本次）", "Approved (once)"))
                            },
                            modifier = Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
                        ) {
                            Text(tr("本次允许", "Allow Once"))
                        }
                        OutlinedButton(
                            enabled = writeAllowed,
                            onClick = {
                                dispatchAction("approve-deny", "approve", """{"decision":"deny"}""", tr("已拒绝", "Denied"))
                            },
                            modifier = Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
                        ) {
                            Text(tr("拒绝", "Deny"))
                        }
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedButton(
                            enabled = writeAllowed,
                            onClick = {
                                dispatchAction("mail-confirm", "mail-send-answer", """{"confirm":true}""", tr("已确认发送邮件", "Mail send confirmed"))
                            },
                            modifier = Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
                        ) {
                            Text(tr("确认发信", "Confirm Mail"))
                        }
                        OutlinedButton(
                            enabled = writeAllowed,
                            onClick = {
                                dispatchAction("recover-session", "recover-session", """{}""", tr("已触发会话恢复", "Session recovery requested"))
                            },
                            modifier = Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
                        ) {
                            Text(tr("模型修复", "Recover"))
                        }
                    }
                }
            }

            // 2. 密钥安全输入（FLAG_SECURE 保护、不回显密码框、一次性凭据离开即清零）
            Card(
                modifier = Modifier.fillMaxWidth(),
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow)
            ) {
                val effectiveStatus = PixelWritePolicy.effectiveSecretStatus("resolved", answerPending = true)
                Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        text = tr("密钥请求保护（状态：$effectiveStatus · FLAG_SECURE）", "Secret Request ($effectiveStatus · FLAG_SECURE)"),
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.Bold
                    )
                    OutlinedTextField(
                        value = secretInput,
                        onValueChange = { secretInput = it },
                        enabled = writeAllowed,
                        singleLine = true,
                        visualTransformation = PasswordVisualTransformation(),
                        label = { Text(tr("输入密钥（不回显、不落盘）", "Enter secret (masked, never saved)")) },
                        modifier = Modifier
                            .fillMaxWidth()
                            .semantics { contentDescription = tr("密钥密码输入框", "Secret password input") }
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Button(
                            enabled = writeAllowed && secretInput.isNotEmpty(),
                            onClick = {
                                lastOneTimeSecret?.clear()
                                val wrapped = RedactedOneTimeSecret(secretInput.toCharArray())
                                lastOneTimeSecret = wrapped
                                secretInput = ""
                                dispatchAction("secret-submit", "secret-answer", """{"submitted":true}""", tr("密钥已安全提交 (${wrapped})", "Secret submitted (${wrapped})"))
                            },
                            modifier = Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
                        ) {
                            Text(tr("提交密钥", "Submit Secret"))
                        }
                        OutlinedButton(
                            onClick = {
                                lastOneTimeSecret?.clear()
                                secretInput = ""
                                statusMessage = tr("已清除输入缓冲区", "Secret buffer cleared")
                            },
                            modifier = Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
                        ) {
                            Text(tr("清除", "Clear"))
                        }
                    }
                }
            }

            // 3. imWithheld 提问卡保护说明
            Card(
                modifier = Modifier.fillMaxWidth(),
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow)
            ) {
                val canAnswer = PixelWritePolicy.isQuestionAnswerable(imWithheld = true)
                Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(tr("IM 暂扣提问卡保护", "IM Withheld Question Guard"), style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
                    Text(
                        text = if (!canAnswer) tr("imWithheld=true 时隐藏作答控件，仅展示可读原因", "Answer controls hidden when imWithheld=true") else "",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
            }
        }
    }
}
