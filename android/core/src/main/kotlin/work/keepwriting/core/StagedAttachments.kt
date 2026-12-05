package work.keepwriting.core

import java.util.Base64
import java.util.Locale
import java.util.UUID

/**
 * DS-Bot 0.4.3 暂存图片与文件发送（dsbot043-attachments）：
 * 对应 DS-Bot 0.4.3 channel.js 的 state.imageLimits（372–387 行）、stage-image / stage-file（1210–1253 行）
 * 与 send {sessionId, text, images[], files[], requestId?, mode?}（1254–1295, 1720–1805 行），
 * 以及 parts.js:4466-4470 / mobile.js:173-177 的 fileRefs 与 via。
 * 契约登记见 tech/dsbot-api 的 staged-attachments-043。
 */
object StagedAttachments {
    /** 服务端 stage-image 允许的图片类型集合（channel.js:15 STAGED_TYPES）。 */
    val STAGED_TYPES: Set<String> = setOf("image/jpeg", "image/png", "image/webp", "image/gif")

    /** 单件暂存默认上限：16 MiB（channel.js:18 STAGED_FILE_MAX）。 */
    const val DEFAULT_MAX_IMAGE_BYTES: Long = 16L * 1024L * 1024L
    const val DEFAULT_MAX_FILE_BYTES: Long = 16L * 1024L * 1024L

    /** 单批暂存默认上限：64 MiB（channel.js:19 STAGED_TOTAL_MAX）。 */
    const val DEFAULT_MAX_BATCH_BYTES: Long = 64L * 1024L * 1024L

    /** 图片与文件各自暂存池条数上限（channel.js:20 STAGED_MAX_ENTRIES）。 */
    const val MAX_ENTRIES_PER_KIND: Int = 20

    /** hello.capabilities 中的图片暂存能力名（0.3.10 起声明）。 */
    const val CAPABILITY_SEND_IMAGES: String = "send-images"

    /** 需要长读超时与独立顺序上传队列的暂存端点（tech/dsbot-api slow-endpoints-executor）。 */
    val UPLOAD_ENDPOINTS: Set<String> = setOf("stage-image", "stage-file")

    /**
     * 三档附件发送模式（design 决策 mode-gating-and-fallback）：
     * - STAGED_ALL：state 含 imageLimits（0.4.3），图片与文件全部经 stage-image / stage-file + send；
     * - STAGED_IMAGES_ONLY：无 imageLimits 但 hello 声明 send-images（0.3.10），纯图片经 stage-image + send，含普通文件回退旧链路；
     * - LEGACY：两者皆无（0.3.6 / LEGACY），保留既有 uploadFileBinary + session/prompt。
     */
    enum class Mode { STAGED_ALL, STAGED_IMAGES_ONLY, LEGACY }

    data class Limits(
        val maxImageBytes: Long = DEFAULT_MAX_IMAGE_BYTES,
        val maxFileBytes: Long = DEFAULT_MAX_FILE_BYTES,
        val maxBatchBytes: Long = DEFAULT_MAX_BATCH_BYTES,
        val mediaTypes: Set<String> = STAGED_TYPES,
        /** 0.4.7 起 host 注入的每条图片张数上限（提示值；缺省 null 不限）。 */
        val maxImagesPerMessage: Long? = null,
        /** 0.4.7 起 host 注入的每条图片总字节上限（提示值；缺省 null 不限）。 */
        val maxMessageImageBytes: Long? = null,
    )

    data class BatchItem(val isImage: Boolean, val byteCount: Long)

    enum class ValidationError {
        UNSUPPORTED_IMAGE_TYPE,
        EMPTY_IMAGE,
        IMAGE_TOO_LARGE,
        FILE_TOO_LARGE,
        INVALID_NAME,
        TOO_MANY_ITEMS,
        BATCH_TOO_LARGE,
        /** 0.4.7 maxImagesPerMessage：每条消息图片张数超限。 */
        TOO_MANY_IMAGES_PER_MESSAGE,
        /** 0.4.7 maxMessageImageBytes：每条消息图片总字节超限。 */
        MESSAGE_IMAGES_TOO_LARGE,
    }

    /** 解码 state.imageLimits；缺失或不是对象返回 null（据此区分 0.4.3 与 0.3.10）。 */
    fun decodeLimits(state: Json.Value.Object?): Limits? {
        val obj = state?.members?.get("imageLimits") as? Json.Value.Object ?: return null
        val maxImage = positiveLong(obj.members["maxImageBytes"]) ?: DEFAULT_MAX_IMAGE_BYTES
        val maxFile = positiveLong(obj.members["maxFileBytes"]) ?: DEFAULT_MAX_FILE_BYTES
        val maxBatch = positiveLong(obj.members["maxBatchBytes"]) ?: DEFAULT_MAX_BATCH_BYTES
        val rawTypes = (obj.members["mediaTypes"] as? Json.Value.Array)?.items
            ?.mapNotNull { (it as? Json.Value.StringValue)?.value?.lowercase(Locale.US) }
            ?.filter { it in STAGED_TYPES }
            ?.toSet()
        val mediaTypes = if (!rawTypes.isNullOrEmpty()) rawTypes else STAGED_TYPES
        return Limits(
            maxImageBytes = maxImage,
            maxFileBytes = maxFile,
            maxBatchBytes = maxBatch,
            mediaTypes = mediaTypes,
            maxImagesPerMessage = positiveLong(obj.members["maxImagesPerMessage"]),
            maxMessageImageBytes = positiveLong(obj.members["maxMessageImageBytes"]),
        )
    }

    /**
     * 0.4.7 二进制上传路由（POST /api/bot/upload）可用判定（dsbot047-send-idempotency）：
     * 0.4.3 的 imageLimits.maxFileBytes 恒为 16MB（STAGED_FILE_MAX），0.4.7 起为 64MB
     * （UPLOAD_FILE_MAX）——字段值本身就是能力信号（数据存在门控，不用版本号）。
     */
    fun binaryUploadAvailable(limits: Limits): Boolean = limits.maxFileBytes > DEFAULT_MAX_FILE_BYTES

    /**
     * 0.4.7 发送幂等（dsbot047-send-idempotency）：send 失败 bot/unavailable 且 message 为
     * 落盘确认失败（"The message could not be confirmed saved to disk. Retry with the same
     * requestId."）时，从 details.requestId 取原请求 id——发送箱以同一 id 重试即触发服务端
     * 重放去重，不会重复投递。
     */
    fun unconfirmedRequestId(code: String?, errorObj: Json.Value.Object?): String? {
        if (code != "bot/unavailable") return null
        val details = errorObj?.members?.get("details") as? Json.Value.Object ?: return null
        return (details.members["requestId"] as? Json.Value.StringValue)?.value?.takeIf { it.isNotBlank() }
    }

    /** 幂等重试提示（中英随 App 语言）。 */
    fun unconfirmedRetryHint(lang: ChatBars.Lang = I18n.lang): String =
        if (lang == ChatBars.Lang.ZH) "消息尚未确认保存，可重试同一请求，不会重复发送"
        else "The message could not be confirmed saved; retry the same request — it will not be sent twice"

    /** 生效限制：远端下发 state.imageLimits 时采用远端值，否则采用上游默认常量。 */
    fun effectiveLimits(state: Json.Value.Object?): Limits = decodeLimits(state) ?: Limits()

    /** 门控判定：state.imageLimits 存在 → 全量暂存；否则 hello 含 send-images → 仅图片暂存；否则旧链路。 */
    fun modeOf(state: Json.Value.Object?, capabilities: Capabilities): Mode = when {
        decodeLimits(state) != null -> Mode.STAGED_ALL
        capabilities.has(CAPABILITY_SEND_IMAGES) -> Mode.STAGED_IMAGES_ONLY
        else -> Mode.LEGACY
    }

    /** 是否已启用任意 0.4.3 / send-images 暂存能力。 */
    fun hasStagedSupport(state: Json.Value.Object?, capabilities: Capabilities): Boolean =
        modeOf(state, capabilities) != Mode.LEGACY

    /**
     * 单件入栏是否走 0.4.3 / send-images 暂存通道（单批须保持同一通道，禁止混合提交）：
     * - STAGED_ALL：既有批次均为暂存（含空批）时走暂存；若已有旧通道附件则沿用旧通道以免静默丢弃；
     * - STAGED_IMAGES_ONLY（0.3.10）：仅当新件为图片且既有批次均为暂存时走暂存；选入普通文件时整批降级旧链路；
     * - LEGACY：一律走旧链路。
     */
    fun shouldUseStaged(mode: Mode, isImage: Boolean, existingAllStaged: Boolean): Boolean = when (mode) {
        Mode.STAGED_ALL -> existingAllStaged
        Mode.STAGED_IMAGES_ONLY -> isImage && existingAllStaged
        Mode.LEGACY -> false
    }

    /**
     * 从 MIME、文件头魔数与文件名后缀推断图片 MIME 类型：
     * - 若声明了具体类型（非空、非 application/octet-stream、非通配 image 类型）原样保留规范小写，
     *   避免把 image/heic 等不被服务端允许的类型误改写；
     * - 若部分相册/Provider 返回 null 或 application/octet-stream，先按 JPEG/PNG/GIF/WebP 魔数识别，再按后缀兜底。
     */
    fun inferImageMediaType(declaredType: String?, fileName: String?, headerBytes: ByteArray? = null): String? {
        val norm = declaredType?.trim()?.lowercase(Locale.US)?.takeIf { it.isNotEmpty() }
        if (norm != null && norm != "application/octet-stream" && norm != "image/*") return norm
        if (headerBytes != null) {
            if (headerBytes.size >= 3 &&
                headerBytes[0] == 0xFF.toByte() && headerBytes[1] == 0xD8.toByte() && headerBytes[2] == 0xFF.toByte()
            ) {
                return "image/jpeg"
            }
            if (headerBytes.size >= 8 &&
                headerBytes[0] == 0x89.toByte() && headerBytes[1] == 0x50.toByte() &&
                headerBytes[2] == 0x4E.toByte() && headerBytes[3] == 0x47.toByte() &&
                headerBytes[4] == 0x0D.toByte() && headerBytes[5] == 0x0A.toByte() &&
                headerBytes[6] == 0x1A.toByte() && headerBytes[7] == 0x0A.toByte()
            ) {
                return "image/png"
            }
            if (headerBytes.size >= 4 &&
                headerBytes[0] == 0x47.toByte() && headerBytes[1] == 0x49.toByte() &&
                headerBytes[2] == 0x46.toByte() && headerBytes[3] == 0x38.toByte()
            ) {
                return "image/gif"
            }
            if (headerBytes.size >= 12 &&
                headerBytes[0] == 0x52.toByte() && headerBytes[1] == 0x49.toByte() &&
                headerBytes[2] == 0x46.toByte() && headerBytes[3] == 0x46.toByte() &&
                headerBytes[8] == 0x57.toByte() && headerBytes[9] == 0x45.toByte() &&
                headerBytes[10] == 0x42.toByte() && headerBytes[11] == 0x50.toByte()
            ) {
                return "image/webp"
            }
        }
        val ext = fileName?.substringAfterLast('.', "")?.lowercase(Locale.US)
        return when (ext) {
            "jpg", "jpeg" -> "image/jpeg"
            "png" -> "image/png"
            "webp" -> "image/webp"
            "gif" -> "image/gif"
            else -> norm
        }
    }

    /**
     * 文件名清洗（对齐 channel.js:22-27 sanitizeFileName）：取最后路径段、去控制字符、trim、截 255，
     * `.` 与 `..` 视为非法空名。
     */
    fun sanitizeFileName(raw: String?): String {
        val base = raw.orEmpty().substringAfterLast('/').substringAfterLast('\\')
        val clean = base.filter { it.code >= 0x20 && it.code != 0x7f }.trim().take(255)
        return if (clean == "." || clean == "..") "" else clean
    }

    /** 对齐 channel.js:107-108, 1228, 1251 的单件暂存占用字节：图片记 base64 长度，文件记原始字节数。 */
    fun stagedByteLength(isImage: Boolean, byteCount: Long): Long {
        if (byteCount <= 0L) return 0L
        return if (isImage) ((byteCount + 2L) / 3L) * 4L else byteCount
    }

    /** 读入内存前的元数据预拦：先拦每类 20 件上限（不依赖 SIZE 元数据），再按已知字节数拦截明显超限的大文件。 */
    fun preflightSizeError(
        isImage: Boolean,
        knownBytes: Long?,
        existing: List<BatchItem>,
        limits: Limits,
    ): ValidationError? {
        val sameKindCount = existing.count { it.isImage == isImage }
        if (sameKindCount >= MAX_ENTRIES_PER_KIND) return ValidationError.TOO_MANY_ITEMS
        if (knownBytes == null || knownBytes < 0L) return null
        // 照片长边超 2048 时会经 photo-compress 缩图重编；仅对非图片文件在读前按单件上限拦截，
        // 对图片给出宽松的读前内存保护阀值（maxBatchBytes），终检在压缩后执行
        if (!isImage) {
            if (knownBytes > limits.maxFileBytes) return ValidationError.FILE_TOO_LARGE
            val used = existing.sumOf { stagedByteLength(it.isImage, it.byteCount) }
            if (used + stagedByteLength(false, knownBytes) > limits.maxBatchBytes) return ValidationError.BATCH_TOO_LARGE
        } else if (knownBytes > limits.maxBatchBytes) {
            return ValidationError.IMAGE_TOO_LARGE
        }
        return null
    }

    /**
     * 暂存模式下从 ContentResolver 流式读入的硬上限（防止第三方 Provider 缺失 SIZE 时无界读爆堆内存）：
     * - 图片在压缩前允许读到 maxBatchBytes；
     * - 文件允许读到 min(maxFileBytes, maxBatchBytes - 已用字节)。
     */
    fun streamReadCeiling(isImage: Boolean, existing: List<BatchItem>, limits: Limits): Long {
        if (isImage) return limits.maxBatchBytes
        val used = existing.sumOf { stagedByteLength(it.isImage, it.byteCount) }
        val remaining = (limits.maxBatchBytes - used).coerceAtLeast(0L)
        return minOf(limits.maxFileBytes, remaining)
    }

    /** 流式读取触发 [streamReadCeiling] 超限时对应的校验错误类型。 */
    fun streamOverflowError(isImage: Boolean, bytesRead: Long, existing: List<BatchItem>, limits: Limits): ValidationError {
        if (isImage) return ValidationError.IMAGE_TOO_LARGE
        if (bytesRead > limits.maxFileBytes) return ValidationError.FILE_TOO_LARGE
        val used = existing.sumOf { stagedByteLength(it.isImage, it.byteCount) }
        return if (used + bytesRead > limits.maxBatchBytes) ValidationError.BATCH_TOO_LARGE else ValidationError.FILE_TOO_LARGE
    }

    /** 上传前终检（在照片压缩之后执行）：校验类型、文件名、单件上限、每类 20 件上限与单批 64 MB 预算。 */
    fun validateCandidate(
        isImage: Boolean,
        name: String?,
        mediaType: String?,
        byteCount: Long,
        existing: List<BatchItem>,
        limits: Limits,
    ): ValidationError? {
        if (byteCount < 0L) return if (isImage) ValidationError.EMPTY_IMAGE else ValidationError.FILE_TOO_LARGE
        val sameKindCount = existing.count { it.isImage == isImage }
        if (sameKindCount >= MAX_ENTRIES_PER_KIND) return ValidationError.TOO_MANY_ITEMS
        if (isImage) {
            val normalizedType = mediaType?.trim()?.lowercase(Locale.US)
            if (normalizedType == null || normalizedType !in limits.mediaTypes) return ValidationError.UNSUPPORTED_IMAGE_TYPE
            if (byteCount == 0L) return ValidationError.EMPTY_IMAGE
            if (byteCount > limits.maxImageBytes) return ValidationError.IMAGE_TOO_LARGE
            // 0.4.7 host 注入的每条图片张数/总字节提示值（缺省不限）
            val imageCount = existing.count { it.isImage } + 1
            limits.maxImagesPerMessage?.let { if (imageCount > it) return ValidationError.TOO_MANY_IMAGES_PER_MESSAGE }
            limits.maxMessageImageBytes?.let { total ->
                val sum = existing.filter { it.isImage }.sumOf { it.byteCount } + byteCount
                if (sum > total) return ValidationError.MESSAGE_IMAGES_TOO_LARGE
            }
        } else {
            if (sanitizeFileName(name).isEmpty()) return ValidationError.INVALID_NAME
            if (byteCount > limits.maxFileBytes) return ValidationError.FILE_TOO_LARGE
        }
        val used = existing.sumOf { stagedByteLength(it.isImage, it.byteCount) }
        val adding = stagedByteLength(isImage, byteCount)
        if (used + adding > limits.maxBatchBytes) return ValidationError.BATCH_TOO_LARGE
        return null
    }

    /** 规范 base64 编码（无换行、标准填充，匹配 channel.js decodeCanonicalBase64；API 26+ 可用）。 */
    fun encodeCanonicalBase64(bytes: ByteArray): String = Base64.getEncoder().encodeToString(bytes)

    /** 构造 POST /api/bot stage-image payload：{mediaType, data, name?}。 */
    fun stageImageRequest(mediaType: String, base64Data: String, name: String? = null): String = buildString {
        append("{\"mediaType\":").append(JsonString.of(mediaType))
        append(",\"data\":").append(JsonString.of(base64Data))
        val cleanName = name?.let(::sanitizeFileName)?.takeIf { it.isNotEmpty() }
        if (cleanName != null) append(",\"name\":").append(JsonString.of(cleanName))
        append('}')
    }

    /** 构造 POST /api/bot stage-file payload：{name, data}。 */
    fun stageFileRequest(name: String, base64Data: String): String = buildString {
        append("{\"name\":").append(JsonString.of(sanitizeFileName(name)))
        append(",\"data\":").append(JsonString.of(base64Data))
        append('}')
    }

    /** 解码 stage-image / stage-file 应答 value：{id}；缺失或空白返回 null。 */
    fun decodeStagedId(value: Json.Value?): String? {
        val obj = value as? Json.Value.Object ?: return null
        return (obj.members["id"] as? Json.Value.StringValue)?.value?.takeIf { it.isNotBlank() }
    }

    /**
     * 构造 POST /api/bot send payload：{sessionId, text, images?, files?, requestId?, mode?}
     * （channel.js:1254-1284）。images/files 仅非空时携带，requestId 非空时携带以支持去重。
     */
    fun sendRequest(
        sessionId: String,
        text: String,
        images: List<String> = emptyList(),
        files: List<String> = emptyList(),
        requestId: String? = null,
        mode: String? = null,
    ): String = buildString {
        append("{\"sessionId\":").append(JsonString.of(sessionId))
        append(",\"text\":").append(JsonString.of(text))
        if (images.isNotEmpty()) {
            append(",\"images\":[")
            images.forEachIndexed { idx, id ->
                if (idx > 0) append(',')
                append(JsonString.of(id))
            }
            append(']')
        }
        if (files.isNotEmpty()) {
            append(",\"files\":[")
            files.forEachIndexed { idx, id ->
                if (idx > 0) append(',')
                append(JsonString.of(id))
            }
            append(']')
        }
        val rid = requestId?.trim()?.takeIf { it.isNotEmpty() }
        if (rid != null) append(",\"requestId\":").append(JsonString.of(rid))
        if (mode == "steer" || mode == "queue") append(",\"mode\":").append(JsonString.of(mode))
        append('}')
    }

    /** 生成单条发送的去重 requestId（UUID，手动重试原样复用）。 */
    fun newRequestId(): String = UUID.randomUUID().toString()

    /** 人可读的文件大小文案（对齐 client.js / channel.js 展示）。 */
    fun formatBytes(bytes: Long): String = when {
        bytes < 0L -> "0 B"
        bytes < 1024L -> "$bytes B"
        bytes < 1024L * 1024L -> {
            val kb = bytes / 1024.0
            if (kb >= 100.0) "${Math.round(kb)} KB" else String.format(Locale.US, "%.1f KB", kb)
        }
        else -> {
            val mb = bytes / (1024.0 * 1024.0)
            if (mb == mb.toLong().toDouble()) "${mb.toLong()} MB" else String.format(Locale.US, "%.1f MB", mb)
        }
    }

    /** 本地拦截提示文案（中英双语）。 */
    fun validationMessage(error: ValidationError, limits: Limits): String = when (error) {
        ValidationError.UNSUPPORTED_IMAGE_TYPE -> I18n.tr(
            "图片格式不支持（仅支持 JPEG、PNG、WebP、GIF）",
            "Unsupported image format (JPEG, PNG, WebP, or GIF only)",
        )
        ValidationError.EMPTY_IMAGE -> I18n.tr(
            "图片内容为空，无法发送",
            "Image is empty and cannot be sent",
        )
        ValidationError.IMAGE_TOO_LARGE -> {
            val max = formatBytes(limits.maxImageBytes)
            I18n.tr("图片超过大小上限（最大 $max）", "Image exceeds size limit (max $max)")
        }
        ValidationError.FILE_TOO_LARGE -> {
            val max = formatBytes(limits.maxFileBytes)
            I18n.tr("文件超过大小上限（最大 $max）", "File exceeds size limit (max $max)")
        }
        ValidationError.INVALID_NAME -> I18n.tr(
            "文件名无效，无法发送",
            "Invalid file name",
        )
        ValidationError.TOO_MANY_ITEMS -> I18n.tr(
            "单批附件数量已达上限（每类最多 $MAX_ENTRIES_PER_KIND 个）",
            "Attachment limit reached (max $MAX_ENTRIES_PER_KIND per type)",
        )
        ValidationError.BATCH_TOO_LARGE -> {
            val max = formatBytes(limits.maxBatchBytes)
            I18n.tr("本批附件总大小超过上限（最大 $max）", "Total attachments exceed batch limit (max $max)")
        }
        ValidationError.TOO_MANY_IMAGES_PER_MESSAGE -> {
            val max = limits.maxImagesPerMessage ?: 0L
            I18n.tr("图片数量超过每条消息上限（最多 $max 张）", "Too many images for one message (max $max)")
        }
        ValidationError.MESSAGE_IMAGES_TOO_LARGE -> {
            val max = formatBytes(limits.maxMessageImageBytes ?: 0L)
            I18n.tr("图片总大小超过每条消息上限（最大 $max）", "Images exceed per-message limit (max $max)")
        }
    }

    /** 服务端错误码与文案映射（不泄露 bot/internal 内部异常原文）。 */
    fun errorMessage(code: String, message: String, isFile: Boolean = false): String {
        val msg = message.trim()
        if (code == "bot/internal") {
            return I18n.tr("服务器处理附件失败，请稍后重试", "Server error while handling attachment")
        }
        if (code == "bot/read-only") {
            return I18n.tr("当前远端为只读模式，无法发送附件", "Remote host is read-only; cannot send attachments")
        }
        if (code == "bot/stale") {
            return I18n.tr("附件暂存已过期，请重新选择后发送", "Staged attachment expired. Please re-select and send again")
        }
        if (code == "bot/refused" && msg.contains("File uploads are not available", ignoreCase = true)) {
            return I18n.tr("此远端宿主不支持上传文件附件", "File uploads are not available on this host")
        }
        if (code == "bot/not-found" && isFile && msg.contains("Unknown endpoint", ignoreCase = true)) {
            return I18n.tr("此远端版本不支持文件暂存上传", "This remote version does not support staged file uploads")
        }
        if (msg.isNotEmpty()) return msg
        return when (code) {
            "bot/invalid" -> I18n.tr("附件格式或参数无效", "Invalid attachment or parameters")
            "bot/refused" -> I18n.tr("服务端拒绝了该附件", "The server refused this attachment")
            else -> I18n.tr("附件操作失败：$code", "Attachment failed: $code")
        }
    }

    /**
     * 用户消息来源标注（对齐 0.4.3 client.js:51087-51093 ViaTag 与 shared/im-platforms.js）：
     * - "api" → 「经 API」 / "via API"
     * - "api:<name>" → 「经 API · <name>」 / "via API · <name>"
     * - IM 平台 id（如 weixin/feishu/telegram/dingtalk/wecom/qq/slack）→ 「经 <平台名>」 / "via <Platform>"
     * - 其他非空字符串 → 「经 <原值>」 / "via <raw>"
     */
    fun viaLabel(via: String?): String? {
        val v = via?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        if (v == "api") return I18n.tr("经 API", "via API")
        if (v.startsWith("api:")) {
            val tokenName = v.substring(4).trim()
            return if (tokenName.isNotEmpty()) I18n.tr("经 API · $tokenName", "via API · $tokenName")
            else I18n.tr("经 API", "via API")
        }
        val platform = ImBridges.PLATFORMS.firstOrNull { it.id.equals(v, ignoreCase = true) }
        val display = platform?.name ?: v
        return I18n.tr("经 $display", "via $display")
    }

    private fun positiveLong(v: Json.Value?): Long? {
        val raw = (v as? Json.Value.NumberValue)?.raw ?: return null
        val n = raw.toLongOrNull() ?: raw.toDoubleOrNull()?.takeIf { it.isFinite() }?.toLong() ?: return null
        return n.takeIf { it > 0L }
    }
}
