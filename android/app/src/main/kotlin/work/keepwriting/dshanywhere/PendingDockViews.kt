package work.keepwriting.dshanywhere

import android.os.Build
import android.view.HapticFeedbackConstants
import android.view.View
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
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
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import work.keepwriting.core.ApprovalReview
import work.keepwriting.core.LineDiff
import work.keepwriting.core.MailSettings
import work.keepwriting.core.PendingDock

/**
 * 待处理停靠区（dsbot-pending-dock）：输入框上方的手风琴，一次只展开一项。首次显示时展开第一项并固定下来，
 * 之后新出现更高优先级的项也不打断正在输入的那项；展开项被作答移出后才回落到新的第一项。整体限高为
 * 键盘之外可用高度的约一半，可滚动。作答经 [onAnswer]（控制器 answerCard，回调在 executor 线程），
 * 成功经 [onAnswered] 在主线程记入页面的已作答集合。
 */
@Composable
fun DockArea(
    items: List<PendingDock.Item>,
    onAnswer: (endpoint: String, payloadJson: String, onDone: (Boolean) -> Unit) -> Unit,
    onAnswered: (String) -> Unit,
    onNotice: (String) -> Unit,
    onOpenBrowser: ((String) -> Unit)? = null,
    /** 连接器请求卡「去连接」与邮件卡「管理规则」直达（dsbot-connectors-mail）；null 时提示到网页端。 */
    onOpenConnector: ((String) -> Unit)? = null,
    /** 当前 state（邮件卡取发件地址）。 */
    state: work.keepwriting.core.Json.Value.Object? = null,
    /**
     * 调用方按容器实际高度给出的上限（fix-android-pixel-chat-ime-and-layout）：像素竖屏对话框只有 0.42 屏高，长待处理卡按「可用高度一半」
     * 限高仍可能把输入卡 / 发送钮挤出可视区；页面用 BoxWithConstraints 算 `minOf(maxHeight*0.45f, (maxHeight-96dp))` 传进来，
     * 在默认上限（含 120dp 下限）算出之后再取小——下限让位给 cap；null 时保持既有行为；经典全屏页走同一页面也收到 cap（上限由「可用高一半」变为「容器高 0.45 倍」，卡内可滚动）。
     * BoxWithConstraints 是 Column 的无 weight 子项，拿到的 maxHeight 是扣掉前面固定兄弟后的剩余高，0.45 倍通常小于可用高一半，
     * 所以键盘弹起与否上限通常都由 cap 决定；焦点在待处理卡内时上限保底 120dp（fix-android-pixel-chat-followups），
     * 实际高度仍不超过剩余高，失焦后让位给输入卡 / 发送钮。
     */
    maxHeightCap: Dp? = null,
) {
    if (items.isEmpty()) return
    val view = LocalView.current
    val density = androidx.compose.ui.platform.LocalDensity.current
    // 可用高度：Compose 视图的实际高度（API ≤34 的 adjustResize 下随键盘缩小）与「屏高 − 键盘 inset」
    // （Android 15+ edge-to-edge 下视图不缩）取小，再取一半
    val imePx = WindowInsets.ime.getBottom(density)
    val screenPx = with(density) { LocalConfiguration.current.screenHeightDp.dp.toPx() }
    val viewHeightPx by androidx.compose.runtime.produceState(initialValue = view.height, view) {
        val listener = View.OnLayoutChangeListener { _, _, top, _, bottom, _, _, _, _ -> value = bottom - top }
        view.addOnLayoutChangeListener(listener)
        awaitDispose { view.removeOnLayoutChangeListener(listener) }
    }
    val availablePx = listOf(screenPx - imePx, viewHeightPx.toFloat()).filter { it > 0f }.minOrNull() ?: screenPx
    // 默认上限：可用高度一半、不低于 120dp；调用方给了 cap 就在默认上限之后再取小（120dp 下限让位给 cap，保证输入区有空间）
    val defaultMaxHeight = with(density) { (availablePx * 0.5f).coerceAtLeast(120.dp.toPx()).toDp() }
    val cappedMaxHeight = if (maxHeightCap != null) minOf(defaultMaxHeight, maxHeightCap) else defaultMaxHeight
    // 横屏 + 键盘时剩余高可能不足 96dp，cap 会到 0、正在打字的卡片整个消失：焦点在卡内时上限保底 120dp
    //（实际高度仍不超过剩余高），失焦后让位给输入卡 / 发送钮
    var cardFocused by remember { mutableStateOf(false) }
    val maxHeight = if (cardFocused && maxHeightCap != null) cappedMaxHeight.coerceAtLeast(120.dp) else cappedMaxHeight
    // pinned：当前展开项 id（首次为第一项）；collapsed：用户主动收起全部
    var pinned by remember { mutableStateOf<String?>(null) }
    var collapsed by remember { mutableStateOf(false) }
    val effective = pinned?.takeIf { id -> items.any { it.id == id } } ?: items.getOrNull(PendingDock.expandedIndex(items))?.id
    androidx.compose.runtime.SideEffect { if (pinned != effective) pinned = effective }
    val expandedId = if (collapsed) null else effective

    // 作答在途的项（主线程登记）：邮件发送等慢作答期间不可重复提交
    val answering = remember { androidx.compose.runtime.mutableStateListOf<String>() }

    /** 作答包装：成功记入已作答并给确认触感，失败给拒绝触感（都投回主线程）。 */
    fun answer(id: String, endpoint: String, payload: String) {
        if (id in answering) return
        answering.add(id)
        onAnswer(endpoint, payload) { ok ->
            view.post {
                answering.remove(id)
                if (ok) onAnswered(id)
                haptic(view, ok)
            }
        }
    }

    Surface(
        tonalElevation = 2.dp,
        shape = MaterialTheme.shapes.medium,
        // 得焦的是卡内文本框，这里收到的是后代上报的 hasFocus（isFocused 恒为 false）
        modifier = Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 4.dp)
            .onFocusChanged { cardFocused = it.hasFocus },
    ) {
        Column(modifier = Modifier.heightIn(max = maxHeight).verticalScroll(rememberScrollState())) {
            val actionable = PendingDock.actionableCount(items)
            val headerText = if (actionable > 0) {
                tr("待处理 $actionable 项", "$actionable pending")
            } else {
                ApprovalReview.dockReviewingHeader(items.size)
            }
            Text(
                headerText,
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(start = 12.dp, top = 6.dp),
            )
            for (item in items) {
                androidx.compose.runtime.key(item.id) {
                    val expanded = item.id == expandedId
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier.fillMaxWidth()
                            .clickable {
                                if (expanded) {
                                    collapsed = true
                                } else {
                                    pinned = item.id
                                    collapsed = false
                                }
                            }
                            .padding(horizontal = 12.dp, vertical = 8.dp),
                    ) {
                        Text(
                            if (item.isReviewing) tr("正在复核", "Reviewing") else item.kind.label,
                            style = MaterialTheme.typography.labelSmall,
                            color = if (item.isReviewing) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.primary,
                            modifier = Modifier.padding(end = 8.dp),
                        )
                        Text(item.title, style = MaterialTheme.typography.bodyMedium, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                        Text(if (expanded) tr("收起", "Collapse") else tr("展开", "Expand"), style = MaterialTheme.typography.labelSmall)
                    }
                    if (expanded) DockBody(item, onNotice, onOpenBrowser, onOpenConnector, state, item.id in answering) { endpoint, payload -> answer(item.id, endpoint, payload) }
                }
            }
        }
    }
}

/** 展开项的内容：按类型渲染并以 0.3.10 的请求体作答（PendingDock.Requests）。 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun DockBody(
    item: PendingDock.Item,
    onNotice: (String) -> Unit,
    onOpenBrowser: ((String) -> Unit)?,
    onOpenConnector: ((String) -> Unit)?,
    state: work.keepwriting.core.Json.Value.Object?,
    busy: Boolean,
    answer: (String, String) -> Unit,
) {
    val R = PendingDock.Requests
    Column(modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp)) {
        when (val p = item.payload) {
            is PendingDock.Payload.Approval -> {
                Text(tr("${p.taskTitle?.let { "$it · " } ?: ""}请求使用工具「${p.tool.ifEmpty { "?" }}」", "${p.taskTitle?.let { "$it · " } ?: ""}Wants to use the tool “${p.tool.ifEmpty { "?" }}”"), style = MaterialTheme.typography.titleSmall)
                p.reason?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
                p.review?.let { review ->
                    Text(
                        review.displayText(),
                        style = MaterialTheme.typography.bodySmall,
                        color = if (review.isReviewing) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.primary,
                        modifier = Modifier.padding(top = 4.dp, bottom = if (review.isReviewing) 6.dp else 2.dp),
                    )
                }
                if (!p.isReviewing) {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedButton(enabled = !busy, onClick = { answer("approval-answer", R.approval(p.id, true)) }) { Text(tr("允许", "Allow")) }
                        TextButton(enabled = !busy, onClick = { answer("approval-answer", R.approval(p.id, false)) }) { Text(tr("拒绝", "Deny")) }
                    }
                }
            }
            is PendingDock.Payload.Question -> QuestionBody(p, answer)
            is PendingDock.Payload.Secret -> SecretBody(p, busy, answer)
            is PendingDock.Payload.View -> {
                // show_view 卡片原生绘制（dsbot-rich-render）：校验不通过降级只读摘要；解码只在蓝图变化时做
                val decoded = androidx.compose.runtime.remember(p.raw) { work.keepwriting.core.ViewCard.decode(p.sessionId, p.raw) }
                val dismiss = { answer("dismiss-view", R.dismissView(p.sessionId)) }
                when (decoded) {
                    is work.keepwriting.core.ViewCard.Decoded.Ok -> ViewCardView(decoded.blueprint, onAnswer = answer, onDismiss = dismiss, onNotice = onNotice)
                    is work.keepwriting.core.ViewCard.Decoded.Invalid -> ViewCardInvalid(
                        decoded.title ?: p.title,
                        (p.raw?.members?.get("view") as? work.keepwriting.core.Json.Value.Object)?.let { v -> runCatching { work.keepwriting.core.ViewCard.summary(v) }.getOrNull() },
                        dismiss,
                    )
                }
            }
            is PendingDock.Payload.Handoff -> {
                Text(p.note ?: tr("Bot 请你在浏览器里完成一步操作", "The Bot asks you to finish a step in the browser"), style = MaterialTheme.typography.bodyMedium)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (onOpenBrowser != null) {
                        OutlinedButton(onClick = { onOpenBrowser(p.botId) }) { Text(tr("接管", "Take over")) }
                    }
                    OutlinedButton(onClick = { answer("browser-give-back", R.giveBack(p.botId, p.callId, true)) }) { Text(tr("已完成", "Done")) }
                    TextButton(onClick = { answer("browser-give-back", R.giveBack(p.botId, p.callId, false)) }) { Text(tr("跳过", "Skip")) }
                }
            }
            is PendingDock.Payload.Learning -> LearningCardView(p.proposal) { approve -> answer("learning-answer", R.learning(p.proposal.id, approve)) }
            is PendingDock.Payload.Connector -> ConnectorCardView(
                p.request,
                onCancel = { answer("connector-request-cancel", R.connectorCancel(p.request.id)) },
                onConnect = {
                    val cid = p.request.connectorId
                    if (onOpenConnector != null && cid != null) onOpenConnector(cid)
                    else onNotice(tr("请在电脑上的网页端完成连接器连接", "Connect the connector in the web app on your computer"))
                },
            )
            is PendingDock.Payload.Mail -> MailSendCardView(
                request = p.request,
                from = work.keepwriting.core.MailSettings.fromAddress(state, p.request),
                busy = busy,
                onManageRules = onOpenConnector?.let { open -> { open("mail") } },
                onAnswer = { payload -> answer("mail-send-answer", payload) },
            )
            is PendingDock.Payload.UserQuestion -> UserQuestionBody(p.request, busy, answer)
        }
    }
}

/**
 * 0.4.3 DSH 结构化提问与计划审阅卡（dsbot043-user-questions）：
 * - 支持多题、单选/多选与自定义输入（kind=question）；
 * - 支持计划审阅的计划详情、批准计划与修改意见（kind=plan-review）；
 * - 带 deadlineAt 时每秒刷新倒计时，到达 deadlineAt 后全部控件自动切换只读；
 * - 仅 mode=blocking 显示「关闭」触发 session-question-dismiss，mode=continued 隐藏关闭按钮。
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun UserQuestionBody(
    request: work.keepwriting.core.UserQuestions.Request,
    busy: Boolean,
    answer: (String, String) -> Unit,
) {
    var nowMs by remember(request.id, request.deadlineAt) { mutableStateOf(System.currentTimeMillis()) }
    androidx.compose.runtime.LaunchedEffect(request.id, request.deadlineAt) {
        val dl = request.deadlineAt ?: return@LaunchedEffect
        while (true) {
            val now = System.currentTimeMillis()
            nowMs = now
            if (now >= dl) break
            kotlinx.coroutines.delay(1000L)
        }
    }
    val expired = work.keepwriting.core.UserQuestions.isExpired(request, nowMs)
    val interactive = !busy && !expired
    val countdown = work.keepwriting.core.UserQuestions.countdownText(request, nowMs)

    if (countdown != null) {
        Text(
            countdown,
            style = MaterialTheme.typography.labelMedium,
            color = if (expired) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary,
            modifier = Modifier.padding(bottom = 4.dp),
        )
    }

    if (request.isPlanReview) {
        val q = request.questions.first()
        var feedback by remember(request.id) { mutableStateOf("") }
        q.header?.let {
            Text(it, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
        }
        Text(q.question, style = MaterialTheme.typography.titleSmall)
        q.detail?.let { detail ->
            Surface(
                color = MaterialTheme.colorScheme.surfaceVariant,
                shape = MaterialTheme.shapes.small,
                modifier = Modifier.fillMaxWidth().padding(vertical = 6.dp),
            ) {
                Text(
                    detail,
                    style = MaterialTheme.typography.bodySmall,
                    modifier = Modifier.padding(8.dp).heightIn(max = 200.dp).verticalScroll(rememberScrollState()),
                )
            }
        }
        androidx.compose.material3.OutlinedTextField(
            value = feedback,
            onValueChange = { feedback = it.take(4000) },
            enabled = interactive,
            label = { Text(tr("修改意见（如需修改请填写）", "Revision feedback (if requesting changes)")) },
            singleLine = false,
            maxLines = 4,
            modifier = Modifier.fillMaxWidth().padding(bottom = 6.dp),
        )
        val approvePayload = remember(request) { work.keepwriting.core.UserQuestions.planApproveRequest(request) }
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier.fillMaxWidth(),
        ) {
            androidx.compose.material3.Button(
                enabled = interactive && approvePayload != null,
                onClick = {
                    if (approvePayload != null) {
                        answer(work.keepwriting.core.UserQuestions.ENDPOINT_ANSWER, approvePayload)
                    }
                },
            ) { Text(tr("批准计划", "Approve plan")) }
            OutlinedButton(
                enabled = interactive && feedback.trim().isNotEmpty(),
                onClick = {
                    answer(
                        work.keepwriting.core.UserQuestions.ENDPOINT_ANSWER,
                        work.keepwriting.core.UserQuestions.planReviseRequest(request, feedback),
                    )
                },
            ) { Text(tr("提交修改意见", "Request changes")) }
            if (request.canDismiss) {
                TextButton(
                    enabled = interactive,
                    onClick = {
                        answer(
                            work.keepwriting.core.UserQuestions.ENDPOINT_DISMISS,
                            work.keepwriting.core.UserQuestions.dismissRequest(request),
                        )
                    },
                ) { Text(tr("关闭", "Dismiss")) }
            }
        }
        return
    }

    // 结构化提问（支持单题或多题、单选/多选与自定义输入）
    val drafts = remember(request.id) {
        androidx.compose.runtime.mutableStateMapOf<String, work.keepwriting.core.UserQuestions.AnswerDraft>()
    }
    request.questions.forEachIndexed { idx, q ->
        val draft = drafts[q.id] ?: work.keepwriting.core.UserQuestions.AnswerDraft()
        if (idx > 0) {
            androidx.compose.material3.HorizontalDivider(modifier = Modifier.padding(vertical = 6.dp))
        }
        val prefix = if (request.questions.size > 1) "${idx + 1}. " else ""
        q.header?.let {
            Text(it, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
        }
        Text(prefix + q.question, style = MaterialTheme.typography.titleSmall)
        q.detail?.let {
            Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        for (opt in q.options) {
            val selected = opt.label in draft.selected
            TextButton(
                enabled = interactive,
                onClick = {
                    val nextSel = if (q.multiSelect) {
                        if (selected) draft.selected - opt.label else draft.selected + opt.label
                    } else {
                        if (selected) emptyList() else listOf(opt.label)
                    }
                    drafts[q.id] = draft.copy(selected = nextSel)
                },
            ) {
                Column(modifier = Modifier.fillMaxWidth()) {
                    val mark = if (q.multiSelect) {
                        if (selected) "☑ " else "☐ "
                    } else {
                        if (selected) "● " else "○ "
                    }
                    Text(mark + opt.label)
                    opt.description?.let {
                        Text(it, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
            }
        }
        androidx.compose.material3.OutlinedTextField(
            value = draft.custom,
            onValueChange = { drafts[q.id] = draft.copy(custom = it.take(2000)) },
            enabled = interactive,
            placeholder = {
                Text(
                    if (q.options.isEmpty()) tr("请输入答案", "Type your answer")
                    else tr("自定义答案或补充说明（可选）", "Custom answer or note (optional)"),
                )
            },
            singleLine = false,
            maxLines = 3,
            modifier = Modifier.fillMaxWidth().padding(bottom = 4.dp),
        )
    }
    val canSubmit = interactive && work.keepwriting.core.UserQuestions.canSubmit(request, drafts, nowMs)
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.padding(top = 4.dp)) {
        androidx.compose.material3.Button(
            enabled = canSubmit,
            onClick = {
                answer(
                    work.keepwriting.core.UserQuestions.ENDPOINT_ANSWER,
                    work.keepwriting.core.UserQuestions.answerRequest(request, drafts),
                )
            },
        ) { Text(if (busy) tr("提交中…", "Submitting…") else tr("提交", "Submit")) }
        if (request.canDismiss) {
            TextButton(
                enabled = interactive,
                onClick = {
                    answer(
                        work.keepwriting.core.UserQuestions.ENDPOINT_DISMISS,
                        work.keepwriting.core.UserQuestions.dismissRequest(request),
                    )
                },
            ) { Text(tr("关闭", "Dismiss")) }
        }
    }
}

/** 提问：单选点按即提交；多选勾选后提交；允许自填时可输入后提交；「忽略」关闭提问。 */
@Composable
private fun QuestionBody(p: PendingDock.Payload.Question, answer: (String, String) -> Unit) {
    val R = PendingDock.Requests
    var picked by remember(p.id) { mutableStateOf(setOf<String>()) }
    var custom by remember(p.id) { mutableStateOf("") }
    Text(p.question, style = MaterialTheme.typography.titleSmall)
    p.detail?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
    // 0.4.7 IM 不可达提示（dsbot047-vault-tolerance）：回复无法送回原 IM，须在此作答
    p.imWithheld?.let {
        Text(
            tr("该问题的回复无法送回 IM，请在此作答", "Replies cannot reach the IM chat; answer here"),
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.tertiary,
        )
    }
    for (opt in p.options) {
        val on = opt.label in picked
        TextButton(onClick = {
            if (p.multiSelect) {
                picked = if (on) picked - opt.label else picked + opt.label
            } else {
                answer("answer-question", R.answerQuestion(p.sessionId, p.id, listOf(opt.label)))
            }
        }) {
            Column {
                Text((if (p.multiSelect) (if (on) "☑ " else "☐ ") else "") + opt.label)
                opt.description?.let { Text(it, style = MaterialTheme.typography.labelSmall) }
            }
        }
    }
    if (p.allowCustom) {
        androidx.compose.material3.OutlinedTextField(
            value = custom,
            onValueChange = { custom = it.take(2000) },
            placeholder = { Text(tr("自己填写", "Your own answer")) },
            modifier = Modifier.fillMaxWidth(),
        )
    }
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        if (p.multiSelect || p.allowCustom) {
            OutlinedButton(
                onClick = { answer("answer-question", R.answerQuestion(p.sessionId, p.id, picked.toList(), custom)) },
                enabled = picked.isNotEmpty() || custom.isNotBlank(),
            ) { Text(tr("提交", "Submit")) }
        }
        TextButton(onClick = { answer("dismiss-question", R.dismissQuestion(p.sessionId)) }) { Text(tr("忽略", "Ignore")) }
    }
}

/** 密钥请求：与密钥设置页共用 SecretField、SecureWhileShown 与 core 校验；填写新值（不回显）或允许使用已保存的同名密钥；取消即拒绝。值不进日志。 */
@Composable
private fun SecretBody(p: PendingDock.Payload.Secret, busy: Boolean, answer: (String, String) -> Unit) {
    val R = PendingDock.Requests
    var value by remember(p.id) { mutableStateOf("") }
    Text(tr("请求密钥「${p.name}」", "Requests the key “${p.name}”"), style = MaterialTheme.typography.titleSmall)
    p.purpose?.let { Text(tr("用途：$it", "Purpose: $it"), style = MaterialTheme.typography.bodySmall) }
    if (p.kind != "allow") {
        SecureWhileShown()
        SecretField(
            value = value,
            onChange = { value = it },
            label = tr("输入密钥值（不回显，至少 4 个字符）", "Enter the key (hidden, at least 4 characters)"),
            enabled = !busy,
            multiline = p.rawValue,
        )
        // 0.4.3 交付方式说明（网页端 SecretRequestCard 的 note/fileWarn）
        when (p.delivery) {
            "ref" -> Text(
                tr("一次性引用：不保存到密钥设置，首次使用后删除，24 小时后过期。", "One-time reference: not saved to Secrets, deleted on first use, and expires in 24 hours."),
                style = MaterialTheme.typography.bodySmall,
            )
            "file" -> Text(
                tr("将原样存入只有你的用户可读的临时文件（保留换行），24 小时后删除；Bot 只拿到文件路径。", "Saved as-is (line breaks kept) to a temporary file only your user can read and deleted after 24 hours; the Bot gets only the file path."),
                style = MaterialTheme.typography.bodySmall,
            )
        }
    }
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        if (p.kind == "allow") {
            OutlinedButton(enabled = !busy, onClick = { answer("secret-allow", R.secretAllow(p.id)) }) { Text(tr("允许使用已保存的", "Allow the saved key")) }
        } else {
            // 与密钥设置页共用 core SecretsSettings.valueProblem（trim 后 4..16384 字符），file 交付另按原长校验（Payload.Secret.problem）
            OutlinedButton(
                onClick = { answer("secret-set", R.secretSet(p.id, p.submitted(value))) },
                enabled = !busy && p.problem(value) == null,
            ) {
                Text(
                    when {
                        busy -> tr("提交中…", "Submitting…")
                        p.delivery == "ref" -> tr("提供一次", "Provide once")
                        p.delivery == "file" -> tr("存入文件", "Save to file")
                        else -> tr("提交", "Submit")
                    },
                )
            }
        }
        TextButton(enabled = !busy, onClick = { answer("secret-cancel", R.secretCancel(p.id)) }) { Text(tr("取消", "Cancel")) }
    }
}

private fun haptic(view: View, ok: Boolean) = if (ok) Haptics.confirm(view) else Haptics.reject(view)

/** 学习审批：名称、理由、逐行差异（新增绿/删除红，超过 8 行折叠可展开），同意/拒绝。 */
@Composable
fun LearningCardView(proposal: work.keepwriting.core.LearningProposal, onDecide: (Boolean) -> Unit) {
    var showAll by remember(proposal.id) { mutableStateOf(false) }
    val lines = remember(proposal) { proposal.lines() }
    val folded = if (showAll) LineDiff.Folded(lines, 0) else LineDiff.fold(lines)
    Column(modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp)) {
        val heading = when {
            proposal.kind == "agents" -> tr("修改 ${proposal.path ?: "AGENTS.md"}", "Edit ${proposal.path ?: "AGENTS.md"}")
            proposal.action == "update" -> tr("更新技能「${proposal.name ?: "?"}」", "Update skill “${proposal.name ?: "?"}”")
            else -> tr("新建技能「${proposal.name ?: "?"}」", "New skill “${proposal.name ?: "?"}”")
        }
        Text(heading, style = MaterialTheme.typography.titleSmall)
        // 技能提案的理由在顶层，AGENTS.md 提案的理由在每条修改上（learning.js reviewAgents）
        val reasons = listOfNotNull(proposal.why?.takeIf { it.isNotBlank() }) + proposal.edits.mapNotNull { it.why?.takeIf { w -> w.isNotBlank() } }
        for (r in reasons.distinct()) Text(tr("理由：$r", "Why: $r"), style = MaterialTheme.typography.bodySmall)
        Column(modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp)) {
            // 差异底色取共享令牌语义 container（diffAdd/diffRemove，浅/深各自锁定）
            val semantic = work.keepwriting.dshanywhere.ui.theme.AppColors().semantic
            for (line in folded.shown) {
                val (prefix, bg) = when (line.op) {
                    LineDiff.Op.ADD -> "+ " to semantic.diffAddContainer
                    LineDiff.Op.DEL -> "- " to semantic.diffRemoveContainer
                    LineDiff.Op.SAME -> "  " to Color.Transparent
                }
                Text(
                    prefix + line.text,
                    style = MaterialTheme.typography.bodySmall,
                    fontFamily = FontFamily.Monospace,
                    modifier = Modifier.fillMaxWidth().background(bg),
                )
            }
            if (folded.hidden > 0) {
                TextButton(onClick = { showAll = true }) { Text(tr("展开其余 ${folded.hidden} 行", "Show ${folded.hidden} more lines"), style = MaterialTheme.typography.labelSmall) }
            }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedButton(onClick = { onDecide(true) }) { Text(tr("同意", "Approve")) }
            TextButton(onClick = { onDecide(false) }) { Text(tr("拒绝", "Deny")) }
        }
    }
}

/** 连接器请求：名称与用途；取消即拒绝该请求；「去连接」直达该连接器页（远端无连接器视图时提示到网页端）。 */
@Composable
fun ConnectorCardView(request: work.keepwriting.core.ConnectorRequest, onCancel: () -> Unit, onConnect: () -> Unit) {
    Column(modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp)) {
        Text(tr("请求接入连接器「${request.name ?: request.connectorId ?: "?"}」", "Requests the connector “${request.name ?: request.connectorId ?: "?"}”"), style = MaterialTheme.typography.titleSmall)
        request.purpose?.takeIf { it.isNotBlank() }?.let { Text(tr("用途：$it", "Purpose: $it"), style = MaterialTheme.typography.bodySmall) }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedButton(onClick = onConnect) { Text(tr("去连接", "Connect")) }
            TextButton(onClick = onCancel) { Text(tr("取消", "Cancel")) }
        }
    }
}

/**
 * 邮件发送确认（网页端 MailSendCard）：发件账号只读，收件人/抄送/密送/主题/正文可编辑，附件名与大小；
 * 规则（需要审批 / 允许这些收件人 / 允许此 Bot 直接发送）随作答一起发送；发送或放弃，在途时不可重复提交。
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun MailSendCardView(
    request: work.keepwriting.core.MailSettings.SendRequest,
    from: String,
    busy: Boolean,
    onManageRules: (() -> Unit)?,
    onAnswer: (String) -> Unit,
) {
    var to by remember(request.id) { mutableStateOf(request.to) }
    var cc by remember(request.id) { mutableStateOf(request.cc) }
    var bcc by remember(request.id) { mutableStateOf(request.bcc) }
    var subject by remember(request.id) { mutableStateOf(request.subject) }
    var body by remember(request.id) { mutableStateOf(request.body) }
    var rule by remember(request.id) { mutableStateOf(MailSettings.Rule.REQUIRE_APPROVAL) }
    val fields = MailSettings.Fields(to, cc, bcc, subject, body)
    Column(modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp)) {
        Text(tr("发件：", "From: ") + from, style = MaterialTheme.typography.bodySmall)
        androidx.compose.material3.OutlinedTextField(value = to, onValueChange = { to = it }, label = { Text(tr("收件人", "To")) }, singleLine = true, enabled = !busy, modifier = Modifier.fillMaxWidth())
        androidx.compose.material3.OutlinedTextField(value = cc, onValueChange = { cc = it }, label = { Text(tr("抄送", "Cc")) }, singleLine = true, enabled = !busy, modifier = Modifier.fillMaxWidth())
        if (request.bcc.isNotEmpty()) {
            androidx.compose.material3.OutlinedTextField(value = bcc, onValueChange = { bcc = it }, label = { Text(tr("密送", "Bcc")) }, singleLine = true, enabled = !busy, modifier = Modifier.fillMaxWidth())
        }
        androidx.compose.material3.OutlinedTextField(value = subject, onValueChange = { subject = it }, label = { Text(tr("主题", "Subject")) }, singleLine = true, enabled = !busy, modifier = Modifier.fillMaxWidth())
        androidx.compose.material3.OutlinedTextField(value = body, onValueChange = { body = it }, label = { Text(tr("正文", "Message")) }, minLines = 3, maxLines = 8, enabled = !busy, modifier = Modifier.fillMaxWidth())
        MailSettings.attachmentsText(request)?.let { Text(tr("附件：", "Attachments: ") + it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
        Text(tr("规则", "Rule"), style = MaterialTheme.typography.labelSmall, modifier = Modifier.padding(top = 4.dp))
        FlowRow(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            for (r in MailSettings.Rule.entries) {
                androidx.compose.material3.FilterChip(selected = rule == r, enabled = !busy, onClick = { rule = r }, label = { Text(r.label) })
            }
            if (onManageRules != null) TextButton(onClick = onManageRules) { Text(tr("管理规则", "Manage rules")) }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedButton(onClick = { onAnswer(MailSettings.Requests.sendAnswer(request.id, true, fields, rule)) }, enabled = !busy && MailSettings.canSend(fields)) {
                Text(if (busy) tr("处理中…", "Working…") else tr("发送", "Send"))
            }
            TextButton(onClick = { onAnswer(MailSettings.Requests.sendAnswer(request.id, false, null, rule)) }, enabled = !busy) { Text(tr("放弃", "Discard")) }
        }
    }
}
