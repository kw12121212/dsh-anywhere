package work.keepwriting.core

/**
 * 私聊渲染组装器（dsbot-bot-chat）：chat/earlier 条目到渲染模型的纯函数 + 流式
 * 拼接状态机。网页端（0.3.2 client.js）是对等基准：分段边界与 checkpoint 不产生
 * 可见分隔、工具调用折叠、Markdown 主体。未知字段与语法一律降级（纯文本段落）
 * 不崩溃（tech/dsbot-api 的 version-baseline-and-degrade）。
 */
object ChatRender {
    /** 渲染条目（气泡级）：用户/Bot 消息、工具调用卡、图片引用等。 */
    sealed interface Item {
        /** 用户或 Bot 的文本消息；markdown 为原始 Markdown（App 渲染）。群聊成员消息带
         *  speakerName/speakerColor（room-chat 条目顶层归属，私聊为 null）；用户消息可带 via（IM 平台或 api）。 */
        data class Message(
            val fromUser: Boolean,
            val markdown: String,
            val turn: Long?,
            val seq: Long?,
            val speakerName: String? = null,
            val speakerColor: String? = null,
            /** 群里被截断的长帖的全文文件（room-chat bot 条目 whole.file 原始 JSON；「阅读全文」经 file-text）。 */
            val wholeFileJson: String? = null,
            /** 0.4.3 用户消息来源通道（parts.js:4469 viaOf：IM 平台 id 或 api / api:<name>）。 */
            val via: String? = null,
            /** 群聊发言者 botId（android-chat-polish：头像按团队条目匹配用；私聊为 null）。 */
            val speakerBotId: String? = null,
            /** 消息时间戳（ChatItem.time，epoch 毫秒；缺失为 null，时间分隔判定跳过，android-chat-polish）。 */
            val at: Long? = null,
            /** 0.4.7 提及的 botId（去重保序，dsbot047-mentions；无提及为空表）。 */
            val mentionBotIds: List<String> = emptyList(),
        ) : Item
        /** 时间分隔行（android-chat-polish）：相邻消息间隔超过阈值时由本组装器插入；at 为较新消息的时间戳。 */
        data class TimeSeparator(val at: Long) : Item
        /** 工具调用折叠卡（call 名与状态摘要）。 */
        data class ToolCard(val name: String?, val summary: String?) : Item
        /** 图片引用（消息内可显示的图片形态）。attachmentRefJson 为 dsh 附件引用对象的
         *  原始 JSON（0.3.x 服务端存储引用：attachmentId/mediaType/bytes/width/height），
         *  点击时经 image 或 mux session/attachment 取字节；ref 为直链兜底；sessionId 为条目归属分段会话（若有）。 */
        data class Image(val ref: String?, val name: String?, val attachmentRefJson: String? = null, val sessionId: String? = null) : Item
        /** 其他已知 kind（answer/closed/event…）：有文本时降级为不可见或系统行，缺文本跳过。 */
        data class SystemLine(val text: String?) : Item

        /** 文件附件条目：引用对象的原始 JSON（attachmentId…，点击经 session/attachment 取字节）。 */
        data class FileAttachment(val name: String?, val refJson: String) : Item

        /** 交互卡片条目（dsbot-interactive-cards）：Cards.Card 模型（解析/降级在 core 完成）。 */
        data class InteractiveCard(val card: Cards.Card) : Item

        /** btw 插话卡（dsbot-side-chat）：显示插话文本与来源，可删除（btw-delete）。 */
        data class Btw(val id: String?, val text: String, val from: String? = null) : Item

        /**
         * Bot 交付的文件（dsbot-reader-files）：bot 条目 files[] 的一项，{name, sessionId, seq, index}
         * 是 file-download 的定位符（seq 属于交付事件所在会话，不是消息自己的 seq）。
         */
        data class PresentedFile(val name: String, val sessionId: String, val seq: Long, val index: Int) : Item

        /**
         * 用户消息附带的文件引用（dsbot043-attachments，parts.js:4466-4470 / mobile.js:173-177）：
         * user 条目 fileRefs[] 的一项，{attachmentId, name, bytes}；下载经既有 file-download {sessionId, attachmentId, offset} 分块。
         */
        data class UserFile(
            val name: String,
            val attachmentId: String,
            val bytes: Long? = null,
            val sessionId: String? = null,
        ) : Item

        /**
         * 无正文纯附件用户消息的来源通道标记（dsbot043-attachments）：保留原始 via 值与 seq，
         * 由界面在组合期经 StagedAttachments.viaLabel 动态按当前语言格式化，避免语言切换残留旧文案，并支持实时帧按 seq 去重。
         */
        data class ViaTag(val via: String, val seq: Long? = null) : Item
    }

    /** 分页信息（earlier/chat 的下一页 cursor，原始值形态透传）。 */
    data class Page(val items: List<Item>, val cursor: Json.Value?, val exhausted: Boolean)

    /** 时间分隔阈值（android-chat-polish）：相邻消息时间戳间隔超过 5 分钟插入分隔行。 */
    const val TIME_SEPARATOR_GAP_MS: Long = 5 * 60 * 1000

    /**
     * 按相邻 Message 的时间戳插入时间分隔（android-chat-polish）：任一侧 at 缺失、间隔不足阈值
     * 或列表首条消息不插；非消息条目不参与判定（lastAt 只随消息推进）。render 与 renderRoom 的
     * 全量渲染共用；更早分页拼接的交界由 [junctionSeparator] 判定。
     */
    fun insertTimeSeparators(items: List<Item>): List<Item> {
        val out = mutableListOf<Item>()
        var lastAt: Long? = null
        for (item in items) {
            if (item is Item.Message) {
                val at = item.at
                if (at != null && lastAt != null && at - lastAt > TIME_SEPARATOR_GAP_MS) {
                    out.add(Item.TimeSeparator(at))
                }
                if (at != null) lastAt = at
            }
            out.add(item)
        }
        return out
    }

    /**
     * 更早分页与既有列表的交界分隔（android-chat-polish）：[older] 为即将拼在前面的更早页条目
     * （展示顺序，旧到新），[newer] 为既有条目（旧到新）。取两侧各自最近的一条带时间消息比较；不满足条件返回 null。
     * 交界任一侧紧邻处已有分隔条目时视为已分隔（幂等护栏：增量重放/重复拼接不叠分隔）。
     */
    fun junctionSeparator(older: List<Item>, newer: List<Item>): Item.TimeSeparator? {
        if (older.lastOrNull() is Item.TimeSeparator || newer.firstOrNull() is Item.TimeSeparator) return null
        val prevAt = older.lastOrNull { it is Item.Message && it.at != null }?.let { (it as Item.Message).at } ?: return null
        val nextAt = newer.firstOrNull { it is Item.Message && it.at != null }?.let { (it as Item.Message).at } ?: return null
        return if (nextAt - prevAt > TIME_SEPARATOR_GAP_MS) Item.TimeSeparator(nextAt) else null
    }

    /**
     * chat 端点 items → 渲染条目：过滤分段边界与 checkpoint（网页端不可见），
     * 工具调用折叠为卡，answer/closed 事件含说明时给系统行、无文本跳过。
     */
    fun render(page: DsbotModels.ChatPage): Page {
        val out = mutableListOf<Item>()
        for (raw in page.items) {
            renderItem(raw)?.let { out.add(it) }
            out.addAll(extras(raw))
        }
        // cursor 存在即可再取更早一页；应答未带 cursor 视为到最早（保守：不可再翻）
        return Page(insertTimeSeparators(out), page.cursor, page.cursor == null)
    }

    /** 单条目分发（私聊 render 与群聊 RoomChat.renderRoom 共用——不复制渲染代码）。 */
    fun renderItem(raw: DsbotModels.ChatItem): Item? {
        val obj = raw.raw as? Json.Value.Object ?: return null
        return when (raw.kind) {
            "user" -> {
                val via = obj.stringOr("via")
                val hasRefs = hasNonEmptyArray(obj, "imageRefs") || hasNonEmptyArray(obj, "fileRefs")
                val text = raw.text
                when {
                    text == null -> if (via != null && hasRefs) Item.ViaTag(via, raw.seq) else null
                    text.isEmpty() && hasRefs -> if (via != null) Item.ViaTag(via, raw.seq) else null
                    else -> Item.Message(fromUser = true, markdown = text, turn = raw.turn, seq = raw.seq, via = via, at = raw.time,
                        mentionBotIds = Mentions.botIdsOf(obj))
                }
            }
            "bot" -> raw.text?.let {
                val whole = obj.members["whole"] as? Json.Value.Object
                val file = whole?.members?.get("file") as? Json.Value.Object
                Item.Message(
                    fromUser = false, markdown = it, turn = raw.turn, seq = raw.seq,
                    wholeFileJson = file?.takeIf { f -> f.members["attachmentId"] is Json.Value.StringValue }?.let(Json::encode),
                    at = raw.time,
                    mentionBotIds = Mentions.botIdsOf(obj),
                )
            }
            "tool" -> Item.ToolCard(
                name = (obj.members["call"] as? Json.Value.Object)?.stringOr("name"),
                summary = obj.stringOr("label") ?: obj.stringOr("status"),
            )
            "image" -> {
                val image = obj.members["image"] as? Json.Value.Object
                // 0.3.x：image 是附件引用对象（attachmentId…），无直链 url
                Item.Image(
                    ref = image?.stringOr("url") ?: image?.stringOr("data"),
                    name = image?.stringOr("name"),
                    attachmentRefJson = if (image?.members?.containsKey("attachmentId") == true) Json.encode(image) else null,
                )
            }
            "file" -> {
                // 文件附件（dsbot-attachments）：引用对象透传，点击经 session/attachment 取字节
                val file = (obj.members["file"] ?: obj.members["attachment"]) as? Json.Value.Object
                if (file?.members?.containsKey("attachmentId") == true) {
                    Item.FileAttachment(name = file.stringOr("name"), refJson = Json.encode(file))
                } else {
                    null
                }
            }
            "answer", "closed", "event" -> {
                val card = Cards.fromChatItem(raw)
                if (card != null) {
                    Item.InteractiveCard(card)
                } else if (obj.stringOr("role") == "btw" && !raw.text.isNullOrEmpty()) {
                    // btw 插话卡（dsbot-side-chat）：id 用于 btw-delete；from 为来源 Bot
                    val id = obj.stringOr("id") ?: obj.stringOr("callId")
                    Item.Btw(id, raw.text!!, obj.stringOr("from") ?: obj.stringOr("name"))
                } else {
                    val note = obj.stringOr("note") ?: obj.stringOr("question") ?: obj.stringOr("text")
                    // 0.4.7 failed 事件详情（dsbot047-failure-details）：status（HTTP 码）与
                    // requestId（供应商请求 id）追加进系统行文本，随整行复制带走；缺省不追加
                    val line = if (!note.isNullOrEmpty()) note + failedEventDetail(obj) else null
                    if (line != null) Item.SystemLine(line) else null
                }
            }
            // 分段边界/checkpoint/未知 kind：不可见（网页端一致）
            else -> null
        }
    }

    /**
     * 0.4.7 failed 事件的详情后缀（dsbot047-failure-details）：status → 「 · HTTP <n>」、
     * requestId → 「 · 请求 id <id>」（EN「 · request id <id>」）；非 failed 事件或字段缺省返回空串。
     */
    internal fun failedEventDetail(obj: Json.Value.Object, lang: work.keepwriting.core.ChatBars.Lang = I18n.lang): String {
        if (obj.stringOr("event") != "failed") return ""
        val parts = mutableListOf<String>()
        (obj.members["status"] as? Json.Value.NumberValue)?.raw?.let { raw ->
            (raw.toLongOrNull() ?: raw.toDoubleOrNull()?.toLong())?.let { parts.add("HTTP $it") }
        }
        obj.stringOr("requestId")?.takeIf { it.isNotBlank() }?.let { id ->
            parts.add(if (lang == ChatBars.Lang.ZH) "请求 id $id" else "request id $id")
        }
        return if (parts.isEmpty()) "" else parts.joinToString(" · ", prefix = " · ")
    }

    /**
     * 条目附带的可见内容（dsbot-reader-files / dsbot043-attachments）：
     * - bot 条目的 files[]（交付文件）逐项成 [Item.PresentedFile]；
     * - user 条目的 imageRefs[]（{attachmentId, mime, name}）逐项成 [Item.Image]；
     * - user 条目的 fileRefs[]（{attachmentId, name, bytes}，0.4.3 私聊与群聊）逐项成 [Item.UserFile]。
     * 形态不符的项跳过。
     */
    fun extras(raw: DsbotModels.ChatItem): List<Item> {
        val obj = raw.raw as? Json.Value.Object ?: return emptyList()
        val ownerSessionId = obj.stringOr("sessionId")
        val out = mutableListOf<Item>()
        (obj.members["files"] as? Json.Value.Array)?.items?.forEach { f ->
            val o = f as? Json.Value.Object ?: return@forEach
            val sessionId = o.stringOr("sessionId") ?: return@forEach
            val seq = (o.members["seq"] as? Json.Value.NumberValue)?.raw?.toLongOrNull() ?: return@forEach
            val index = (o.members["index"] as? Json.Value.NumberValue)?.raw?.toIntOrNull() ?: 0
            out.add(Item.PresentedFile(o.stringOr("name") ?: "file", sessionId, seq, index))
        }
        (obj.members["imageRefs"] as? Json.Value.Array)?.items?.forEach { r ->
            val o = r as? Json.Value.Object ?: return@forEach
            if (o.stringOr("attachmentId") == null) return@forEach
            out.add(Item.Image(ref = null, name = o.stringOr("name"), attachmentRefJson = Json.encode(o), sessionId = ownerSessionId))
        }
        (obj.members["fileRefs"] as? Json.Value.Array)?.items?.forEach { r ->
            val o = r as? Json.Value.Object ?: return@forEach
            val attachmentId = o.stringOr("attachmentId") ?: return@forEach
            val bytes = (o.members["bytes"] as? Json.Value.NumberValue)?.raw?.toLongOrNull()?.takeIf { it >= 0L }
            out.add(
                Item.UserFile(
                    name = o.stringOr("name") ?: "file",
                    attachmentId = attachmentId,
                    bytes = bytes,
                    sessionId = ownerSessionId,
                ),
            )
        }
        return out
    }

    private fun hasNonEmptyArray(obj: Json.Value.Object, key: String): Boolean =
        ((obj.members[key] as? Json.Value.Array)?.items?.isNotEmpty()) == true

    /** 图片查看器的序列（dsbot-reader-files）：当前条目里可取字节的图片（带附件引用）与点开的位置。 */
    fun gallery(items: List<Item>, tapped: Item.Image): Pair<List<Item.Image>, Int> {
        val images = items.filterIsInstance<Item.Image>().filter { it.attachmentRefJson != null }
        val at = images.indexOfFirst { it === tapped }.takeIf { it >= 0 } ?: images.indexOf(tapped)
        return if (at < 0) listOf(tapped) to 0 else images to at
    }

    /**
     * 流式拼接状态机：stream start 开一个正在写的气泡，text 逐字追加，end 定格；
     * message 事件到达时若与正在写的气泡同 turn 则替换为完整条目，否则追加。
     * 乱序容错：未 start 的 text/end 丢弃；重复 end 幂等。
     */
    class StreamBuffer {
        private var writing: MutablePair? = null

        private class MutablePair(var botId: String? = null, var sessionId: String? = null, var attemptId: String? = null, var text: StringBuilder = StringBuilder(), var ended: Boolean = false)

        /** feed stream 事件：返回当前正在写气泡的最新全文（无变化返回 null）。 */
        fun onStream(botId: String?, sessionId: String?, attemptId: String?, phase: String?, text: String?): String? {
            if (phase == "start") {
                writing = MutablePair(botId, sessionId, attemptId)
                return ""
            }
            val w = writing ?: return null
            if (attemptId != null && w.attemptId != null && attemptId != w.attemptId) return null
            return when (phase) {
                null -> { // text 增量
                    if (text != null) w.text.append(text)
                    w.text.toString()
                }
                "end" -> {
                    if (!w.ended && text != null) w.text.append(text)
                    w.ended = true
                    w.text.toString()
                }
                else -> null
            }
        }

        /** 定格：取当前气泡全文并清空（未在写或未结束也可被 message 事件定格）。 */
        fun settle(): String? {
            val w = writing ?: return null
            writing = null
            return w.text.toString().ifEmpty { null }
        }

        fun inProgress(): Boolean = writing != null && writing!!.ended.not()
    }

    private fun Json.Value.Object.stringOr(key: String): String? =
        (members[key] as? Json.Value.StringValue)?.value?.takeIf { it.isNotEmpty() }

    /**
     * message 事件条目追加判定（design 决策 stream-buffer-in-core：纯逻辑下沉）：
     * stream end 已定格同文本的无序号条目时升级补序号（Upgrade），否则追加（Add）。
     * [at] 为事件条目时间戳（epoch 毫秒，android-chat-polish）：分隔判定由调用方经
     * [junctionSeparator] 处理，追加的无时间消息（at=null）永不触发分隔。
     */
    fun appendBotMessage(items: List<Item>, text: String, seq: Long?, at: Long? = null): AppendDecision {
        val last = items.lastOrNull() as? Item.Message
        if (last != null && !last.fromUser && last.seq == null && last.markdown == text) {
            // 升级补序号时保留/补上时间戳（android-chat-polish 评审修复）：流式定格的 at=null 由 message 事件补齐，
            // 后续追加的时间分隔才能以本条为锚，不产生错位分隔
            return AppendDecision.Upgrade(items.lastIndex, last.copy(seq = seq, at = at ?: last.at))
        }
        return AppendDecision.Add(Item.Message(fromUser = false, markdown = text, turn = null, seq = seq, at = at))
    }

    /** appendBotMessage 的结果：在指定位替换（升级）或追加新条目。 */
    sealed interface AppendDecision {
        data class Add(val item: Item) : AppendDecision
        data class Upgrade(val index: Int, val item: Item.Message) : AppendDecision
    }
}
