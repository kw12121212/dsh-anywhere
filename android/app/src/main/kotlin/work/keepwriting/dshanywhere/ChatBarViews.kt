package work.keepwriting.dshanywhere

import android.provider.Settings
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import work.keepwriting.core.ChatBars

/**
 * 0.3.10 聊天条组件（dsbot-chat-bars-0310）：修复卡、电脑操作请求卡、后台任务条、群目标条
 * 与工作短语行。数据由 core 的 ChatBars/WorkPhrase 从 state 快照派生，组件只负责呈现与回调；
 * 写操作在途时（inFlight 含对应键）按钮禁用防重复点按。
 */

/** 系统「动画时长缩放」为 0（关闭动画/减少动态效果）或团队头像动画等级为「安静」（dsbot-prefs-theme）时为 true。 */
@Composable
fun rememberReducedMotion(): Boolean {
    val resolver = LocalContext.current.contentResolver
    val system = remember(resolver) {
        runCatching { Settings.Global.getFloat(resolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) }
            .getOrDefault(1f) == 0f
    }
    return system || LocalTeamPrefs.current.quiet
}

@Composable
private fun BarSurface(content: @Composable () -> Unit) {
    Surface(
        tonalElevation = 2.dp,
        shape = MaterialTheme.shapes.medium,
        modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 3.dp),
    ) {
        Column(modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp)) { content() }
    }
}

/** 模型失败修复卡：原因、指引、重试、（DeepSeek 额度时）去充值、（key 失败时）去服务商页与（上下文溢出时）开新段继续/换模型。 */
@OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
@Composable
fun RepairCard(
    repair: ChatBars.Repair,
    busy: Boolean,
    onRetry: () -> Unit,
    onTopUp: () -> Unit,
    onOpenProviders: (() -> Unit)? = null,
    newPartBusy: Boolean = false,
    onStartNewPart: (() -> Unit)? = null,
    onSwitchModel: (() -> Unit)? = null,
) {
    Surface(
        color = MaterialTheme.colorScheme.errorContainer,
        shape = MaterialTheme.shapes.medium,
        modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 3.dp),
    ) {
        Column(modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp)) {
            Text(
                repair.title,
                style = MaterialTheme.typography.titleSmall,
                color = MaterialTheme.colorScheme.onErrorContainer,
            )
            Text(
                repair.guidance,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onErrorContainer,
            )
            androidx.compose.foundation.layout.FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (repair.canStartNewPart && onStartNewPart != null) {
                    OutlinedButton(onClick = onStartNewPart, enabled = !newPartBusy) {
                        Text(if (newPartBusy) tr("正在开新段…", "Starting a new part…") else tr("开新段继续", "Start a new part"))
                    }
                }
                if (repair.canSwitchModel && onSwitchModel != null) {
                    TextButton(onClick = onSwitchModel) { Text(tr("换模型", "Pick another model")) }
                }
                if (repair.topUp) TextButton(onClick = onTopUp) { Text(tr("去充值", "Top up")) }
                // key 类失败直达「模型与服务商」页（dsbot-models-providers）
                if (repair.fixInProviders && onOpenProviders != null) TextButton(onClick = onOpenProviders) { Text(tr("去模型与服务商", "Models & providers")) }
                TextButton(onClick = onRetry, enabled = !busy) { Text(if (busy) tr("重试中…", "Retrying…") else tr("重试", "Retry")) }
            }
        }
    }
}

/** 丢失会话 / 私聊打开失败恢复卡（dsbot043-chat-recovery）：提供「重试」与（可恢复时）「找回会话」（recover-session）。 */
@OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
@Composable
fun SessionRecoveryCard(
    sessionMissing: Boolean,
    loadErrorCode: String?,
    canRecover: Boolean,
    recovering: Boolean,
    onRetry: () -> Unit,
    onRecover: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Surface(
        color = MaterialTheme.colorScheme.errorContainer,
        shape = MaterialTheme.shapes.medium,
        modifier = modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp),
    ) {
        Column(modifier = Modifier.padding(horizontal = 14.dp, vertical = 12.dp)) {
            val title = when {
                sessionMissing -> tr("原对话会话已丢失", "This session is no longer available")
                loadErrorCode == "network" -> tr("暂时无法打开对话（网络异常）", "Could not open chat (network)")
                else -> tr("无法打开此会话", "Could not open this session")
            }
            val guidance = when {
                canRecover -> tr(
                    "可点「找回会话」重新建立对话并保留后续日程与笔记，或点「重试」再次加载。",
                    "Tap Recover session to restore this conversation, or Try again to reload.",
                )
                else -> tr("请检查网络连接后点「重试」。", "Check your connection and tap Try again.")
            }
            Text(
                title,
                style = MaterialTheme.typography.titleSmall,
                color = MaterialTheme.colorScheme.onErrorContainer,
            )
            Text(
                guidance,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onErrorContainer,
                modifier = Modifier.padding(top = 4.dp),
            )
            androidx.compose.foundation.layout.FlowRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                modifier = Modifier.padding(top = 8.dp),
            ) {
                if (canRecover) {
                    OutlinedButton(onClick = onRecover, enabled = !recovering) {
                        Text(if (recovering) tr("找回中…", "Recovering…") else tr("找回会话", "Recover session"))
                    }
                }
                TextButton(onClick = onRetry, enabled = !recovering) {
                    Text(tr("重试", "Try again"))
                }
            }
        }
    }
}

/** 电脑操作请求卡：每个请求一张，拒绝 / 本次允许 / 总是允许。 */
@Composable
fun ComputerAskCards(
    asks: List<ChatBars.ComputerAsk>,
    inFlight: List<String>,
    whoOf: (String) -> String? = { null },
    onAnswer: (ChatBars.ComputerAsk, String) -> Unit,
) {
    // 最多展开 2 张，其余计数提示（避免多张卡把消息列表与输入框挤出屏幕）；作答后下一张补上
    for (ask in asks.take(ASKS_SHOWN)) {
        val busy = "computer:${ask.id}" in inFlight
        BarSurface {
            val who = whoOf(ask.botId)
            Text(
                (if (who != null) "$who " else "") + tr("请求操作电脑上的「${ask.appName}」", "Wants to use “${ask.appName}” on the computer"),
                style = MaterialTheme.typography.bodyMedium,
            )
            Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                TextButton(onClick = { onAnswer(ask, "deny") }, enabled = !busy) { Text(tr("拒绝", "Deny")) }
                TextButton(onClick = { onAnswer(ask, "once") }, enabled = !busy) { Text(tr("本次允许", "Allow once")) }
                TextButton(onClick = { onAnswer(ask, "always") }, enabled = !busy) { Text(tr("总是允许", "Always allow")) }
            }
        }
    }
    if (asks.size > ASKS_SHOWN) {
        Text(
            tr("另有 ${asks.size - ASKS_SHOWN} 个电脑操作请求", "${asks.size - ASKS_SHOWN} more computer requests"),
            style = MaterialTheme.typography.labelSmall,
            modifier = Modifier.padding(horizontal = 16.dp),
        )
    }
}

private const val ASKS_SHOWN = 2

/** Bot 正在操作电脑时的停止入口。 */
@Composable
fun ComputerStopBar(busy: Boolean, onStop: () -> Unit) {
    BarSurface {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(tr("正在操作电脑", "Using the computer"), style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
            OutlinedButton(onClick = onStop, enabled = !busy) { Text(tr("停止操作电脑", "Stop using computer")) }
        }
    }
}

/** 后台任务条：折叠显示数量，展开后逐任务显示标题、状态与停止；点按任务行进入详情页（dsbot-bot-task-detail）。 */
@Composable
fun TaskBar(
    tasks: List<ChatBars.Task>,
    inFlight: List<String>,
    onOpen: ((ChatBars.Task) -> Unit)? = null,
    onStop: (ChatBars.Task) -> Unit,
) {
    var expanded by remember { mutableStateOf(false) }
    BarSurface {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.fillMaxWidth().clickable { expanded = !expanded },
        ) {
            Text(
                tr("后台任务 ${tasks.size} 个", "Background tasks: ${tasks.size}"),
                style = MaterialTheme.typography.labelLarge,
                modifier = Modifier.weight(1f),
            )
            Text(if (expanded) tr("收起", "Collapse") else tr("展开", "Expand"), style = MaterialTheme.typography.labelMedium)
        }
        if (expanded) {
            // 展开列表限高可滚动，任务多时不挤掉消息列表与输入框
            Column(modifier = Modifier.heightIn(max = 168.dp).verticalScroll(rememberScrollState())) {
                for (task in tasks) {
                    val busy = "task:${task.id}" in inFlight
                    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                        Column(
                            modifier = Modifier
                                .weight(1f)
                                .let { if (onOpen != null) it.clickable { onOpen(task) } else it }
                                .padding(vertical = 4.dp),
                        ) {
                            Text(task.title, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyMedium)
                            Text(
                                ChatBars.taskStatusLabel(task.status),
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                        TextButton(onClick = { onStop(task) }, enabled = !busy) { Text(if (busy) tr("停止中…", "Stopping…") else tr("停止", "Stop")) }
                    }
                }
            }
        }
    }
}

/** 群目标条：标题 · 状态 · 第 N/M 阶段 当前阶段标题，进度条按已通过阶段数。 */
@Composable
fun GoalBar(goal: ChatBars.Goal, onClick: () -> Unit) {
    BarSurface {
        Column(modifier = Modifier.fillMaxWidth().clickable(onClick = onClick)) {
            Text(
                tr("目标：${goal.title.ifEmpty { "未命名" }} · ${ChatBars.goalStatusLabel(goal.status)}", "Goal: ${goal.title.ifEmpty { "Untitled" }} · ${ChatBars.goalStatusLabel(goal.status)}"),
                style = MaterialTheme.typography.labelLarge,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (goal.stages.isNotEmpty()) {
                val stageText = if (goal.current >= 0) {
                    tr("第 ${goal.current + 1}/${goal.stages.size} 阶段 · ${goal.stages[goal.current].title}", "Stage ${goal.current + 1}/${goal.stages.size} · ${goal.stages[goal.current].title}")
                } else {
                    tr("已通过 ${goal.passed}/${goal.stages.size} 阶段", "Passed ${goal.passed}/${goal.stages.size} stages")
                }
                Text(stageText, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                LinearProgressIndicator(
                    progress = { goal.passed.toFloat() / goal.stages.size },
                    modifier = Modifier.fillMaxWidth().padding(top = 4.dp),
                )
            }
        }
    }
}

/** 工作短语行：ThinkingPill + 短语；短语带轻量呼吸动效，减少动态效果时静态。 */
@Composable
fun WorkPhraseLine(phrase: String?, modifier: Modifier = Modifier) {
    Row(modifier = modifier, verticalAlignment = Alignment.CenterVertically) {
        ThinkingPill()
        if (!phrase.isNullOrEmpty()) {
            Spacer(Modifier.width(8.dp))
            val alpha = if (rememberReducedMotion()) {
                1f
            } else {
                val t = rememberInfiniteTransition(label = "phrase")
                val a by t.animateFloat(
                    initialValue = 0.55f,
                    targetValue = 1f,
                    animationSpec = infiniteRepeatable(tween(1200, easing = LinearEasing), RepeatMode.Reverse),
                    label = "phraseAlpha",
                )
                a
            }
            Text(
                phrase,
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.alpha(alpha),
            )
        }
    }
}

/**
 * 0.4.3 暂停工作条（dsbot043-paused-work）：展示 live.work.paused[] 中归属当前私聊/群聊的暂停项
 * （#ref、发起与接手成员标题、暂停原因、目标或追问详情），提供「继续」（resume-work）与带二次确认和
 * 可选原因输入的「取消」（cancel-work）；写操作经 barInFlight 在途禁用且不自动重试。
 */
@Composable
fun PausedWorkBar(
    items: List<work.keepwriting.core.PausedWork.Item>,
    state: work.keepwriting.core.Json.Value.Object?,
    inFlight: List<String>,
    onResume: (work.keepwriting.core.PausedWork.Item) -> Unit,
    onCancel: (work.keepwriting.core.PausedWork.Item, reason: String?) -> Unit,
) {
    if (items.isEmpty()) return
    var confirmCancel by remember { mutableStateOf<work.keepwriting.core.PausedWork.Item?>(null) }
    var cancelReason by remember { mutableStateOf("") }
    // 目标暂停项若在弹窗打开期间已由别处关闭并从列表消失，立即关闭弹窗并清空输入
    androidx.compose.runtime.LaunchedEffect(items) {
        val current = confirmCancel
        if (current != null && items.none { it.id == current.id }) {
            confirmCancel = null
            cancelReason = ""
        }
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(max = 220.dp)
            .verticalScroll(rememberScrollState()),
    ) {
        for (item in items) {
            val busy = "paused:${item.id}" in inFlight
            val detail = work.keepwriting.core.PausedWork.detailText(item)
            BarSurface {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    if (item.ref != null) {
                        Surface(
                            color = MaterialTheme.colorScheme.errorContainer,
                            shape = MaterialTheme.shapes.small,
                        ) {
                            Text(
                                "#${item.ref}",
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onErrorContainer,
                                modifier = Modifier.padding(horizontal = 6.dp, vertical = 1.dp),
                            )
                        }
                    }
                    Text(
                        work.keepwriting.core.PausedWork.title(item, state),
                        style = MaterialTheme.typography.titleSmall,
                        color = MaterialTheme.colorScheme.error,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                }
                Text(
                    work.keepwriting.core.PausedWork.reasonText(item),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(top = 2.dp),
                )
                if (!detail.isNullOrBlank()) {
                    Text(
                        detail,
                        style = MaterialTheme.typography.bodySmall,
                        maxLines = 3,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.padding(top = 4.dp),
                    )
                }
                Row(
                    horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End),
                    modifier = Modifier.fillMaxWidth().padding(top = 6.dp),
                ) {
                    OutlinedButton(
                        onClick = {
                            cancelReason = ""
                            confirmCancel = item
                        },
                        enabled = !busy,
                    ) { Text(tr("取消", "Cancel")) }
                    androidx.compose.material3.Button(
                        onClick = { onResume(item) },
                        enabled = !busy,
                    ) { Text(tr("继续", "Continue")) }
                }
            }
        }
    }

    confirmCancel?.let { target ->
        val dialogBusy = "paused:${target.id}" in inFlight
        androidx.compose.material3.AlertDialog(
            onDismissRequest = {
                confirmCancel = null
                cancelReason = ""
            },
            title = { Text(tr("取消暂停中的工作", "Cancel paused work")) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        work.keepwriting.core.PausedWork.title(target, state),
                        style = MaterialTheme.typography.bodyMedium,
                    )
                    androidx.compose.material3.OutlinedTextField(
                        value = cancelReason,
                        onValueChange = { cancelReason = it.take(300) },
                        label = { Text(tr("取消原因（可选）", "Reason (optional)")) },
                        singleLine = false,
                        maxLines = 3,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            },
            confirmButton = {
                androidx.compose.material3.Button(
                    enabled = !dialogBusy,
                    onClick = {
                        val reason = cancelReason.trim().takeIf { it.isNotEmpty() }
                        confirmCancel = null
                        cancelReason = ""
                        onCancel(target, reason)
                    },
                ) { Text(tr("确认取消", "Confirm cancel")) }
            },
            dismissButton = {
                TextButton(
                    onClick = {
                        confirmCancel = null
                        cancelReason = ""
                    },
                ) { Text(tr("返回", "Back")) }
            },
        )
    }
}

/** 0.4.3 群接力上限暂停条（dsbot043-paused-work）：展示 rooms[].idlePaused 提示与「继续」（resume-room-pause）。 */
@Composable
fun RoomIdlePauseBar(
    pause: work.keepwriting.core.PausedWork.RoomIdlePause,
    busy: Boolean,
    onContinue: () -> Unit,
) {
    BarSurface {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Text(
                work.keepwriting.core.PausedWork.roomPauseText(pause),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.error,
                modifier = Modifier.weight(1f),
            )
            androidx.compose.material3.Button(
                onClick = onContinue,
                enabled = !busy,
            ) { Text(tr("继续", "Continue")) }
        }
    }
}

/**
 * 0.4.3 顶部「转到后台」操作条（dsbot043-queue-steer）：当 live.work.canBackground[sessionId]
 * 存在时展示，点按触发 bot-move-to-background（单飞 UUID operationId，在途禁用防重）。
 */
@Composable
fun MoveToBackgroundBar(
    busy: Boolean,
    onMoveToBackground: () -> Unit,
) {
    BarSurface {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Text(
                tr("当前回复可转入后台继续运行", "This turn can continue in the background"),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.weight(1f),
            )
            OutlinedButton(
                onClick = onMoveToBackground,
                enabled = !busy,
            ) {
                Text(if (busy) tr("转后台中…", "Moving…") else tr("转到后台", "Background"))
            }
        }
    }
}

/**
 * 0.4.3 输入框上方排队消息条（dsbot043-queue-steer）：展示 live.sessionQueues[sessionId] 中
 * 全部排队项，支持逐条「插话」「编辑」（纯文本项可用，含图片/文件项禁用）、「删除」及顶部「全部插话」；
 * 当远端不支持 session-queue-update（[queueUpdateSupported] == false）时自动隐藏编辑与删除，
 * 仅保留逐条插话与全部插话经 bot-steer-queue 执行。
 */
@Composable
fun QueueBar(
    sessionId: String,
    items: List<work.keepwriting.core.QueueSteer.QueueItem>,
    inFlight: List<String>,
    queueUpdateSupported: Boolean,
    onSteerOne: (work.keepwriting.core.QueueSteer.QueueItem) -> Unit,
    onEditOne: (work.keepwriting.core.QueueSteer.QueueItem, String) -> Unit,
    onRemoveOne: (work.keepwriting.core.QueueSteer.QueueItem) -> Unit,
    onSteerAll: () -> Unit,
) {
    if (items.isEmpty()) return
    var editingItem by remember { mutableStateOf<work.keepwriting.core.QueueSteer.QueueItem?>(null) }
    var editingText by remember { mutableStateOf("") }
    // 目标排队项消失或远端降级不支持 session-queue-update 时，立即关闭编辑弹窗并清空草稿
    androidx.compose.runtime.LaunchedEffect(items, queueUpdateSupported) {
        val current = editingItem
        if (current != null && (!queueUpdateSupported || items.none { it.id == current.id })) {
            editingItem = null
            editingText = ""
        }
    }
    val prefix = "queue:$sessionId:"
    val steerAllBusy = "${prefix}steer-all" in inFlight
    val anyQueueBusy = inFlight.any { it.startsWith(prefix) }
    BarSurface {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Text(
                tr("排队中（${items.size}）", "Queued (${items.size})"),
                style = MaterialTheme.typography.labelLarge,
                modifier = Modifier.weight(1f),
            )
            TextButton(
                onClick = onSteerAll,
                enabled = !anyQueueBusy,
            ) {
                Text(if (steerAllBusy) tr("插话中…", "Steering…") else tr("全部插话", "Steer all"))
            }
        }
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(max = 188.dp)
                .verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            for (item in items) {
                val busy = steerAllBusy || "$prefix${item.id}" in inFlight
                Column(modifier = Modifier.fillMaxWidth()) {
                    Text(
                        work.keepwriting.core.QueueSteer.summaryText(item),
                        style = MaterialTheme.typography.bodySmall,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(2.dp, Alignment.End),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        TextButton(
                            onClick = { onSteerOne(item) },
                            enabled = !busy,
                        ) { Text(tr("插话", "Steer")) }
                        if (queueUpdateSupported) {
                            TextButton(
                                onClick = {
                                    editingText = item.text
                                    editingItem = item
                                },
                                enabled = !busy && item.canEdit,
                            ) { Text(tr("编辑", "Edit")) }
                            TextButton(
                                onClick = { onRemoveOne(item) },
                                enabled = !busy,
                            ) { Text(tr("删除", "Remove")) }
                        }
                    }
                }
            }
        }
    }

    editingItem?.let { target ->
        val dialogBusy = steerAllBusy || "$prefix${target.id}" in inFlight
        val trimmed = editingText.trim()
        androidx.compose.material3.AlertDialog(
            onDismissRequest = {
                editingItem = null
                editingText = ""
            },
            title = { Text(tr("编辑排队消息", "Edit queued message")) },
            text = {
                androidx.compose.material3.OutlinedTextField(
                    value = editingText,
                    onValueChange = { editingText = it },
                    label = { Text(tr("消息内容", "Message")) },
                    singleLine = false,
                    maxLines = 5,
                    modifier = Modifier.fillMaxWidth(),
                )
            },
            confirmButton = {
                androidx.compose.material3.Button(
                    enabled = !dialogBusy && trimmed.isNotEmpty(),
                    onClick = {
                        editingItem = null
                        editingText = ""
                        onEditOne(target, trimmed)
                    },
                ) { Text(tr("保存", "Save")) }
            },
            dismissButton = {
                TextButton(
                    onClick = {
                        editingItem = null
                        editingText = ""
                    },
                ) { Text(tr("取消", "Cancel")) }
            },
        )
    }
}

