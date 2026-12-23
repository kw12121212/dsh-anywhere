package work.keepwriting.dshanywhere

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp

/**
 * 现代 DS-Bot 风格一体化悬浮圆角输入卡（对齐网页端 `[data-bt-composer]`）：
 * 24dp 圆角 + 细描边 + 轻阴影；内嵌左侧柔和圆形 `+` 附件钮、中间无框自适应多行输入、
 * 右侧强调色圆形上箭头发送钮（工作中切方形停止钮、中断切恢复钮、在途切思考条）。
 * 按钮外层保持 ≥48dp 触控区（tech a11y-touch-desc-shape），视觉为 34dp 圆形。
 */
@Composable
fun ChatComposerCard(
    value: String,
    onValueChange: (String) -> Unit,
    placeholder: String,
    enterToSend: Boolean,
    singleLine: Boolean = false,
    maxLines: Int = 5,
    onAttach: (() -> Unit)? = null,
    voiceLeading: (@Composable () -> Unit)? = null,
    working: Boolean = false,
    interrupted: Boolean = false,
    busy: Boolean = false,
    canSend: Boolean = false,
    onSend: () -> Unit,
    onStop: () -> Unit = {},
    onResume: () -> Unit = {},
    onSendFromKey: () -> Unit = onSend,
    showQueueSteer: Boolean = false,
    queueSteerEnabled: Boolean = false,
    onQueue: () -> Unit = {},
    onSteer: () -> Unit = {},
    modifier: Modifier = Modifier,
) {
    val stopDesc = tr("停止", "Stop")
    Column(
        modifier = modifier
            .fillMaxWidth()
            .padding(start = 10.dp, end = 10.dp, top = 4.dp, bottom = 6.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        if (showQueueSteer) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                OutlinedButton(
                    onClick = onQueue,
                    enabled = queueSteerEnabled,
                    shape = RoundedCornerShape(9999.dp),
                    contentPadding = ButtonDefaults.ContentPadding,
                ) { Text(tr("排队", "Queue"), style = MaterialTheme.typography.labelLarge) }
                Button(
                    onClick = onSteer,
                    enabled = queueSteerEnabled,
                    shape = RoundedCornerShape(9999.dp),
                    contentPadding = ButtonDefaults.ContentPadding,
                ) { Text(tr("插话", "Steer"), style = MaterialTheme.typography.labelLarge) }
            }
        }
        Surface(
            color = MaterialTheme.colorScheme.surfaceContainer,
            shape = RoundedCornerShape(24.dp),
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline),
            shadowElevation = 2.dp,
            modifier = Modifier.fillMaxWidth(),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 6.dp, vertical = 4.dp),
                verticalAlignment = Alignment.Bottom,
            ) {
                if (onAttach != null) {
                    Box(
                        contentAlignment = Alignment.Center,
                        modifier = Modifier
                            .minimumInteractiveComponentSize()
                            .clickable(
                                role = Role.Button,
                                onClickLabel = tr("添加附件", "Add attachment"),
                                onClick = onAttach,
                            )
                            .semantics { contentDescription = tr("添加附件", "Add attachment") },
                    ) {
                        Box(
                            contentAlignment = Alignment.Center,
                            modifier = Modifier
                                .size(34.dp)
                                .clip(CircleShape)
                                .background(MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f)),
                        ) {
                            Icon(
                                Icons.Filled.Add,
                                contentDescription = null,
                                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.size(18.dp),
                            )
                        }
                    }
                }
                voiceLeading?.invoke()
                Box(
                    contentAlignment = Alignment.CenterStart,
                    modifier = Modifier
                        .weight(1f)
                        .padding(horizontal = if (onAttach != null || voiceLeading != null) 4.dp else 12.dp, vertical = 11.dp),
                ) {
                    if (value.isEmpty()) {
                        // 占位字（fix-android-pixel-chat-ime-and-layout）：改用 MaterialTheme 槽位——AppColors() 读的是经典主题的 LocalExtendedColors，
                        // 像素主题没覆盖它，浅色系统下深色 muted 字压在深色卡上只有 1.12:1；onSurfaceVariant 三组主题实测 5.64 / 6.72 / 7.9:1
                        Text(
                            placeholder,
                            style = MaterialTheme.typography.bodyLarge,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                        )
                    }
                    BasicTextField(
                        value = value,
                        onValueChange = onValueChange,
                        textStyle = MaterialTheme.typography.bodyLarge.copy(color = MaterialTheme.colorScheme.onSurface),
                        cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
                        singleLine = singleLine,
                        maxLines = maxLines,
                        keyboardOptions = enterImeOptions(enterToSend),
                        keyboardActions = KeyboardActions(onSend = { onSendFromKey() }),
                        modifier = Modifier
                            .fillMaxWidth()
                            .enterSends(enterToSend) { onSendFromKey() },
                    )
                }
                Spacer(Modifier.width(2.dp))
                when {
                    working -> ComposerRoundActionButton(
                        enabled = true,
                        containerColor = MaterialTheme.colorScheme.primary,
                        contentColor = MaterialTheme.colorScheme.onPrimary,
                        desc = stopDesc,
                        onClick = onStop,
                    ) {
                        Box(
                            modifier = Modifier
                                .size(13.dp)
                                .background(LocalContentColor.current, RoundedCornerShape(3.dp)),
                        )
                    }
                    interrupted -> ComposerRoundActionButton(
                        enabled = true,
                        containerColor = MaterialTheme.colorScheme.primary,
                        contentColor = MaterialTheme.colorScheme.onPrimary,
                        desc = tr("恢复会话", "Resume session"),
                        onClick = onResume,
                    ) {
                        Icon(
                            Icons.Filled.PlayArrow,
                            contentDescription = null,
                            modifier = Modifier.size(18.dp),
                        )
                    }
                    busy -> Box(
                        contentAlignment = Alignment.Center,
                        modifier = Modifier.minimumInteractiveComponentSize(),
                    ) {
                        ThinkingPill()
                    }
                    else -> ComposerRoundActionButton(
                        enabled = canSend,
                        // 禁用态（fix-android-pixel-chat-ime-and-layout）：圆底 onSurface@0.08、箭头 onSurfaceVariant，与占位同一套槽位，禁用箭头 ≥3:1
                        containerColor = if (canSend) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f),
                        contentColor = if (canSend) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurfaceVariant,
                        desc = tr("发送", "Send"),
                        onClick = onSend,
                    ) {
                        ArrowUpIcon(LocalContentColor.current, desc = null)
                    }
                }
            }
        }
    }
}

@Composable
private fun ComposerRoundActionButton(
    enabled: Boolean,
    containerColor: Color,
    contentColor: Color,
    desc: String,
    onClick: () -> Unit,
    content: @Composable () -> Unit,
) {
    IconButton(
        onClick = onClick,
        enabled = enabled,
        modifier = Modifier.semantics { contentDescription = desc },
    ) {
        Surface(
            color = containerColor,
            contentColor = contentColor,
            shape = CircleShape,
            modifier = Modifier.size(34.dp),
        ) {
            Box(contentAlignment = Alignment.Center) {
                content()
            }
        }
    }
}

/** 向上箭头（DS-Bot 发送钮字形，自绘，icons-core-only）。 */
@Composable
fun ArrowUpIcon(tint: Color, modifier: Modifier = Modifier, desc: String? = tr("发送", "Send")) {
    Canvas(modifier = modifier.size(16.dp).semantics { desc?.let { contentDescription = it } }) {
        val stroke = Stroke(width = 2.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round)
        val cx = size.width / 2f
        val top = size.height * 0.2f
        val bottom = size.height * 0.82f
        drawLine(tint, Offset(cx, bottom), Offset(cx, top), strokeWidth = stroke.width, cap = StrokeCap.Round)
        drawLine(tint, Offset(cx - size.width * 0.26f, top + size.height * 0.26f), Offset(cx, top), strokeWidth = stroke.width, cap = StrokeCap.Round)
        drawLine(tint, Offset(cx + size.width * 0.26f, top + size.height * 0.26f), Offset(cx, top), strokeWidth = stroke.width, cap = StrokeCap.Round)
    }
}

/** 向下箭头（DS-Bot 回到最新悬浮钮字形，自绘，icons-core-only）。 */
@Composable
fun ArrowDownIcon(tint: Color, modifier: Modifier = Modifier, desc: String? = tr("回到最新", "Jump to latest")) {
    Canvas(modifier = modifier.size(16.dp).semantics { desc?.let { contentDescription = it } }) {
        val strokeWidth = 2.dp.toPx()
        val cx = size.width / 2f
        val top = size.height * 0.18f
        val bottom = size.height * 0.8f
        drawLine(tint, Offset(cx, top), Offset(cx, bottom), strokeWidth = strokeWidth, cap = StrokeCap.Round)
        drawLine(tint, Offset(cx - size.width * 0.26f, bottom - size.height * 0.26f), Offset(cx, bottom), strokeWidth = strokeWidth, cap = StrokeCap.Round)
        drawLine(tint, Offset(cx + size.width * 0.26f, bottom - size.height * 0.26f), Offset(cx, bottom), strokeWidth = strokeWidth, cap = StrokeCap.Round)
    }
}
