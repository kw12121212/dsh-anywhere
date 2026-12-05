package work.keepwriting.core

import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * 0.4.3 暂存图片与文件发送纯逻辑测试（dsbot043-attachments）：
 * 覆盖 state.imageLimits 解码、三档门控、文件名清洗、单件/类型/数量/64 MB 批量预校验、
 * canonical base64、stage-image/stage-file/send 请求体与 requestId、错误文案与 via 来源文案。
 */
class StagedAttachmentsTest {
    @AfterEach
    fun resetLang() {
        I18n.lang = ChatBars.Lang.ZH
    }

    private fun obj(json: String): Json.Value.Object = checkNotNull(Json.parse(json)) as Json.Value.Object

    private fun fixtureText(name: String): String =
        checkNotNull(StagedAttachmentsTest::class.java.getResource("/dsbot/$name")).readText(Charsets.UTF_8)

    private fun caps(vararg names: String): Capabilities {
        val list = names.joinToString(",") { JsonString.of(it) }
        val res = DsbotApi.parseResponse(200, """{"ok":true,"value":{"api":1,"boot":"b1","seq":0,"capabilities":[$list]}}""")
        return Capabilities.from(res)
    }

    @Test
    fun `state imageLimits 解码与 0_3_10 缺失降级`() {
        val v0310State = (obj(fixtureText("state-full.json")).members["value"]) as Json.Value.Object
        assertNull(StagedAttachments.decodeLimits(v0310State))
        val defaults = StagedAttachments.effectiveLimits(v0310State)
        assertEquals(16L * 1024 * 1024, defaults.maxImageBytes)
        assertEquals(16L * 1024 * 1024, defaults.maxFileBytes)
        assertEquals(64L * 1024 * 1024, defaults.maxBatchBytes)
        assertEquals(StagedAttachments.STAGED_TYPES, defaults.mediaTypes)

        val v043State = obj(
            """{"imageLimits":{"maxImageBytes":5242880,"maxFileBytes":16777216,"maxBatchBytes":33554432,"mediaTypes":["image/jpeg","image/png","image/bmp"]}}""",
        )
        val decoded = assertNotNull(StagedAttachments.decodeLimits(v043State))
        assertEquals(5_242_880L, decoded.maxImageBytes)
        assertEquals(16_777_216L, decoded.maxFileBytes)
        assertEquals(33_554_432L, decoded.maxBatchBytes)
        // 过滤掉不在 STAGED_TYPES 内的 image/bmp
        assertEquals(setOf("image/jpeg", "image/png"), decoded.mediaTypes)

        // 非法数值与空 mediaTypes 回落默认值
        val malformed = obj("""{"imageLimits":{"maxImageBytes":0,"maxFileBytes":-5,"maxBatchBytes":"bad","mediaTypes":["image/bmp"]}}""")
        val fallback = assertNotNull(StagedAttachments.decodeLimits(malformed))
        assertEquals(StagedAttachments.DEFAULT_MAX_IMAGE_BYTES, fallback.maxImageBytes)
        assertEquals(StagedAttachments.DEFAULT_MAX_FILE_BYTES, fallback.maxFileBytes)
        assertEquals(StagedAttachments.DEFAULT_MAX_BATCH_BYTES, fallback.maxBatchBytes)
        assertEquals(StagedAttachments.STAGED_TYPES, fallback.mediaTypes)
    }

    @Test
    fun `单批通道一致选路 shouldUseStaged 覆盖 0_3_10 混合降级与模式切换`() {
        // STAGED_ALL：空批或已有全暂存 → 暂存；若已有旧通道附件则沿用旧通道避免混合静默丢弃
        assertTrue(StagedAttachments.shouldUseStaged(StagedAttachments.Mode.STAGED_ALL, isImage = true, existingAllStaged = true))
        assertTrue(StagedAttachments.shouldUseStaged(StagedAttachments.Mode.STAGED_ALL, isImage = false, existingAllStaged = true))
        assertFalse(StagedAttachments.shouldUseStaged(StagedAttachments.Mode.STAGED_ALL, isImage = true, existingAllStaged = false))
        // STAGED_IMAGES_ONLY（0.3.10）：纯图片且现有全暂存 → 暂存；选普通文件或批内已有旧通道 → 降级旧链路
        assertTrue(StagedAttachments.shouldUseStaged(StagedAttachments.Mode.STAGED_IMAGES_ONLY, isImage = true, existingAllStaged = true))
        assertFalse(StagedAttachments.shouldUseStaged(StagedAttachments.Mode.STAGED_IMAGES_ONLY, isImage = false, existingAllStaged = true))
        assertFalse(StagedAttachments.shouldUseStaged(StagedAttachments.Mode.STAGED_IMAGES_ONLY, isImage = true, existingAllStaged = false))
        // LEGACY：一律旧链路
        assertFalse(StagedAttachments.shouldUseStaged(StagedAttachments.Mode.LEGACY, isImage = true, existingAllStaged = true))
        assertFalse(StagedAttachments.shouldUseStaged(StagedAttachments.Mode.LEGACY, isImage = false, existingAllStaged = true))
    }

    @Test
    fun `图片 MIME 魔数与后缀推断兼容 Provider 缺失 getType`() {
        // 已声明具体类型原样保留规范小写（不误改 HEIC）
        assertEquals("image/heic", StagedAttachments.inferImageMediaType("Image/HEIC", "a.jpg", byteArrayOf(0xFF.toByte(), 0xD8.toByte(), 0xFF.toByte())))
        // 缺失或 octet-stream 时先按魔数
        assertEquals("image/jpeg", StagedAttachments.inferImageMediaType(null, "unknown", byteArrayOf(0xFF.toByte(), 0xD8.toByte(), 0xFF.toByte(), 0xE0.toByte())))
        assertEquals("image/png", StagedAttachments.inferImageMediaType("application/octet-stream", "x", byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A)))
        assertEquals("image/gif", StagedAttachments.inferImageMediaType(null, "x", "GIF89a".toByteArray()))
        assertEquals("image/webp", StagedAttachments.inferImageMediaType("image/*", "x", "RIFF1234WEBP".toByteArray()))
        // 无魔数按扩展名兜底
        assertEquals("image/jpeg", StagedAttachments.inferImageMediaType(null, "IMG_001.JPG", byteArrayOf(1, 2)))
        assertEquals("image/png", StagedAttachments.inferImageMediaType(null, "cap.png", null))
        assertEquals("image/webp", StagedAttachments.inferImageMediaType(null, "pic.webp", null))
        assertEquals("image/gif", StagedAttachments.inferImageMediaType(null, "anim.gif", null))
        assertNull(StagedAttachments.inferImageMediaType(null, "noext", byteArrayOf(0, 1, 2)))
    }

    @Test
    fun `三档门控区分 0_4_3、0_3_10 send-images 与旧版 LEGACY`() {
        val v043State = obj("""{"imageLimits":{"maxImageBytes":16777216,"maxFileBytes":16777216,"maxBatchBytes":67108864}}""")
        val v0310State = obj("""{"bots":[]}""")
        val capsWithSendImages = caps("state", "send", "send-images")
        val capsWithout = caps("state", "send")

        assertEquals(StagedAttachments.Mode.STAGED_ALL, StagedAttachments.modeOf(v043State, Capabilities.LEGACY))
        assertEquals(StagedAttachments.Mode.STAGED_ALL, StagedAttachments.modeOf(v043State, capsWithSendImages))
        assertEquals(StagedAttachments.Mode.STAGED_IMAGES_ONLY, StagedAttachments.modeOf(v0310State, capsWithSendImages))
        assertEquals(StagedAttachments.Mode.LEGACY, StagedAttachments.modeOf(v0310State, capsWithout))
        assertEquals(StagedAttachments.Mode.LEGACY, StagedAttachments.modeOf(v0310State, Capabilities.LEGACY))
        assertTrue(StagedAttachments.hasStagedSupport(v043State, Capabilities.LEGACY))
        assertFalse(StagedAttachments.hasStagedSupport(v0310State, Capabilities.LEGACY))
    }

    @Test
    fun `文件名清洗对齐上游 sanitizeFileName`() {
        assertEquals("report.pdf", StagedAttachments.sanitizeFileName("/home/user/report.pdf"))
        assertEquals("doc.txt", StagedAttachments.sanitizeFileName("""C:\tmp\doc.txt"""))
        assertEquals("clean.png", StagedAttachments.sanitizeFileName("  clean\u0000\n\t.png  "))
        assertEquals("", StagedAttachments.sanitizeFileName("."))
        assertEquals("", StagedAttachments.sanitizeFileName(".."))
        assertEquals("", StagedAttachments.sanitizeFileName("   "))
        assertEquals(255, StagedAttachments.sanitizeFileName("a".repeat(300)).length)
    }

    @Test
    fun `单件上限、图片类型、20 件与 64MB 批量预算预校验`() {
        val limits = StagedAttachments.Limits(
            maxImageBytes = 1024,
            maxFileBytes = 2048,
            maxBatchBytes = 4096,
            mediaTypes = setOf("image/jpeg", "image/png"),
        )
        // 合法图片与文件
        assertNull(StagedAttachments.validateCandidate(true, "a.jpg", "image/jpeg", 512, emptyList(), limits))
        assertNull(StagedAttachments.validateCandidate(false, "empty.txt", "text/plain", 0, emptyList(), limits))
        // 图片类型不支持
        assertEquals(
            StagedAttachments.ValidationError.UNSUPPORTED_IMAGE_TYPE,
            StagedAttachments.validateCandidate(true, "a.webp", "image/webp", 100, emptyList(), limits),
        )
        // 空图片
        assertEquals(
            StagedAttachments.ValidationError.EMPTY_IMAGE,
            StagedAttachments.validateCandidate(true, "a.png", "image/png", 0, emptyList(), limits),
        )
        // 单图超限
        assertEquals(
            StagedAttachments.ValidationError.IMAGE_TOO_LARGE,
            StagedAttachments.validateCandidate(true, "big.png", "image/png", 1025, emptyList(), limits),
        )
        // 单文件超限
        assertEquals(
            StagedAttachments.ValidationError.FILE_TOO_LARGE,
            StagedAttachments.validateCandidate(false, "big.bin", null, 2049, emptyList(), limits),
        )
        // 非法文件名
        assertEquals(
            StagedAttachments.ValidationError.INVALID_NAME,
            StagedAttachments.validateCandidate(false, "..", null, 10, emptyList(), limits),
        )
        // 批量超限（图片按 base64 长度计入，对齐 channel.js:1228）
        val existing = listOf(
            StagedAttachments.BatchItem(isImage = true, byteCount = 900), // base64 = 1200
            StagedAttachments.BatchItem(isImage = false, byteCount = 2000), // raw = 2000 -> total 3200
        )
        assertEquals(
            StagedAttachments.ValidationError.BATCH_TOO_LARGE,
            StagedAttachments.validateCandidate(false, "more.bin", null, 900, existing, limits),
        )
        // 每类最多 20 件
        val twentyFiles = List(20) { StagedAttachments.BatchItem(isImage = false, byteCount = 1) }
        assertEquals(
            StagedAttachments.ValidationError.TOO_MANY_ITEMS,
            StagedAttachments.validateCandidate(false, "21.txt", null, 1, twentyFiles, limits),
        )
        // 另一类（图片）不受 20 个文件限制阻挡
        assertNull(StagedAttachments.validateCandidate(true, "1.png", "image/png", 10, twentyFiles, limits))

        // 读前元数据预拦：大文件在 readBytes 前就被拦下；无 SIZE 元数据时也须拦住第 21 件；批量超限同步预拦
        assertEquals(
            StagedAttachments.ValidationError.FILE_TOO_LARGE,
            StagedAttachments.preflightSizeError(false, 2049, emptyList(), limits),
        )
        assertEquals(
            StagedAttachments.ValidationError.BATCH_TOO_LARGE,
            StagedAttachments.preflightSizeError(false, 1000, existing, limits),
        )
        assertEquals(
            StagedAttachments.ValidationError.TOO_MANY_ITEMS,
            StagedAttachments.preflightSizeError(false, null, twentyFiles, limits),
        )
        assertEquals(
            StagedAttachments.ValidationError.IMAGE_TOO_LARGE,
            StagedAttachments.preflightSizeError(true, 4097, emptyList(), limits),
        )
        assertNull(StagedAttachments.preflightSizeError(true, null, emptyList(), limits))

        // 流式硬上限与溢出错误分类
        assertEquals(4096L, StagedAttachments.streamReadCeiling(true, existing, limits))
        assertEquals(896L, StagedAttachments.streamReadCeiling(false, existing, limits))
        assertEquals(StagedAttachments.ValidationError.IMAGE_TOO_LARGE, StagedAttachments.streamOverflowError(true, 5000, existing, limits))
        assertEquals(StagedAttachments.ValidationError.FILE_TOO_LARGE, StagedAttachments.streamOverflowError(false, 3000, emptyList(), limits))
        assertEquals(StagedAttachments.ValidationError.BATCH_TOO_LARGE, StagedAttachments.streamOverflowError(false, 900, existing, limits))

        // 字节格式化各区间边界
        assertEquals("0 B", StagedAttachments.formatBytes(-1))
        assertEquals("512 B", StagedAttachments.formatBytes(512))
        assertEquals("1.5 KB", StagedAttachments.formatBytes(1536))
        assertEquals("200 KB", StagedAttachments.formatBytes(200 * 1024))
        assertEquals("16 MB", StagedAttachments.formatBytes(16L * 1024 * 1024))
        assertEquals("1.5 MB", StagedAttachments.formatBytes(1536L * 1024))
    }

    @Test
    fun `canonical base64 与 stage-image、stage-file、send 请求体字面值`() {
        val raw = byteArrayOf(1, 2, 3, 4, 5)
        val b64 = StagedAttachments.encodeCanonicalBase64(raw)
        assertEquals("AQIDBAU=", b64)
        assertFalse(b64.contains('\n'))

        assertEquals(
            """{"mediaType":"image/png","data":"AQIDBAU=","name":"pic.png"}""",
            StagedAttachments.stageImageRequest("image/png", b64, "/tmp/pic.png"),
        )
        assertEquals(
            """{"mediaType":"image/jpeg","data":"AQIDBAU="}""",
            StagedAttachments.stageImageRequest("image/jpeg", b64, ".."),
        )
        assertEquals(
            """{"name":"notes.md","data":"AQIDBAU="}""",
            StagedAttachments.stageFileRequest("dir/notes.md", b64),
        )
        assertEquals("stg-1", StagedAttachments.decodeStagedId(obj("""{"id":"stg-1"}""")))
        assertNull(StagedAttachments.decodeStagedId(obj("""{"id":""}""")))

        assertEquals(
            """{"sessionId":"s-1","text":"看附件","images":["img-1","img-2"],"files":["f-1"],"requestId":"req-123"}""",
            StagedAttachments.sendRequest(
                sessionId = "s-1",
                text = "看附件",
                images = listOf("img-1", "img-2"),
                files = listOf("f-1"),
                requestId = "req-123",
            ),
        )
        assertEquals(
            """{"sessionId":"room-1","text":"","files":["f-1"],"requestId":"req-2","mode":"steer"}""",
            StagedAttachments.sendRequest(
                sessionId = "room-1",
                text = "",
                files = listOf("f-1"),
                requestId = "req-2",
                mode = "steer",
            ),
        )
        val rid1 = StagedAttachments.newRequestId()
        val rid2 = StagedAttachments.newRequestId()
        assertNotEquals(rid1, rid2)
        assertTrue(rid1.length >= 32)
    }

    @Test
    fun `实测 0_4_3 错误夹具解码与文案映射不泄露 bot internal 原文`() {
        val imgErr = DsbotApi.parseResponse(200, fixtureText("stage-image-invalid-043.json")) as DsbotApi.Result.BotError
        assertEquals("bot/invalid", imgErr.code)
        assertEquals("This is not a photo DS Bot can send", imgErr.message)

        val fileErr = DsbotApi.parseResponse(200, fixtureText("stage-file-invalid-043.json")) as DsbotApi.Result.BotError
        assertEquals("bot/invalid", fileErr.code)
        assertEquals("This is not a file DS Bot can send", fileErr.message)

        val staleErr = DsbotApi.parseResponse(200, fixtureText("send-stale-file-043.json")) as DsbotApi.Result.BotError
        assertEquals("bot/stale", staleErr.code)
        assertTrue(StagedAttachments.errorMessage(staleErr.code, staleErr.message).contains("过期"))

        val dupErr = DsbotApi.parseResponse(200, fixtureText("send-dup-attachment-043.json")) as DsbotApi.Result.BotError
        assertEquals("bot/invalid", dupErr.code)
        assertEquals("Duplicate attachment reference", dupErr.message)

        // 无 fileUploads 宿主拒绝
        assertTrue(StagedAttachments.errorMessage("bot/refused", "File uploads are not available on this host", isFile = true).contains("不支持上传文件"))
        // bot/internal 不泄露服务端异常堆栈
        val internalText = StagedAttachments.errorMessage("bot/internal", "TypeError: stack leak /secret/path")
        assertFalse(internalText.contains("TypeError"))
        assertFalse(internalText.contains("/secret/path"))

        // 英文切换
        I18n.lang = ChatBars.Lang.EN
        assertTrue(StagedAttachments.errorMessage("bot/stale", "").contains("expired"))
        assertTrue(StagedAttachments.validationMessage(StagedAttachments.ValidationError.BATCH_TOO_LARGE, StagedAttachments.Limits()).contains("64 MB"))
    }

    @Test
    fun `via 来源标注对齐网页端 ViaTag 与中英切换`() {
        assertNull(StagedAttachments.viaLabel(null))
        assertNull(StagedAttachments.viaLabel("   "))
        assertEquals("经 API", StagedAttachments.viaLabel("api"))
        assertEquals("经 API · CI Token", StagedAttachments.viaLabel("api:CI Token"))
        assertEquals("经 微信", StagedAttachments.viaLabel("weixin"))
        assertEquals("经 飞书 / Lark", StagedAttachments.viaLabel("feishu"))
        assertEquals("经 custom-hook", StagedAttachments.viaLabel("custom-hook"))

        I18n.lang = ChatBars.Lang.EN
        assertEquals("via API", StagedAttachments.viaLabel("api"))
        assertEquals("via API · CI Token", StagedAttachments.viaLabel("api:CI Token"))
        assertEquals("via WeChat", StagedAttachments.viaLabel("weixin"))
    }

    @Test
    fun `0_4_7 新图片限额与二进制上传判定`() {
        val state = Json.parse("""{"imageLimits":{"maxImageBytes":16777216,"maxFileBytes":67108864,"maxBatchBytes":67108864,
            "maxImagesPerMessage":6,"maxMessageImageBytes":20971520}}""") as Json.Value.Object
        val limits = StagedAttachments.decodeLimits(state)!!
        assertEquals(6L, limits.maxImagesPerMessage)
        assertEquals(20971520L, limits.maxMessageImageBytes)
        val oldLimits = StagedAttachments.decodeLimits(Json.parse("""{"imageLimits":{"maxImageBytes":16777216,"maxFileBytes":16777216,"maxBatchBytes":67108864}}""") as Json.Value.Object)!!
        assertEquals(null, oldLimits.maxImagesPerMessage)
        assertEquals(null, oldLimits.maxMessageImageBytes)
        assertTrue(StagedAttachments.binaryUploadAvailable(limits))
        assertFalse(StagedAttachments.binaryUploadAvailable(oldLimits))
        val existing = List(6) { StagedAttachments.BatchItem(isImage = true, byteCount = 1000L) }
        assertEquals(
            StagedAttachments.ValidationError.TOO_MANY_IMAGES_PER_MESSAGE,
            StagedAttachments.validateCandidate(true, "a.jpg", "image/jpeg", 1000L, existing, limits),
        )
        val existing2 = listOf(StagedAttachments.BatchItem(isImage = true, byteCount = 15000000L))
        assertEquals(
            StagedAttachments.ValidationError.MESSAGE_IMAGES_TOO_LARGE,
            StagedAttachments.validateCandidate(true, "a.jpg", "image/jpeg", 7000000L, existing2, limits),
        )
        assertEquals(null, StagedAttachments.validateCandidate(true, "a.jpg", "image/jpeg", 7000000L, existing2, oldLimits))
    }

    @Test
    fun `0_4_7 send 幂等的 requestId 解码与提示`() {
        val err = Json.parse("""{"code":"bot/unavailable","message":"The message could not be confirmed saved to disk. Retry with the same requestId.","details":{"requestId":"req-42"}}""") as Json.Value.Object
        assertEquals("req-42", StagedAttachments.unconfirmedRequestId("bot/unavailable", err))
        assertEquals(null, StagedAttachments.unconfirmedRequestId("bot/stale", err))
        assertEquals(null, StagedAttachments.unconfirmedRequestId("bot/unavailable", Json.parse("""{"code":"bot/unavailable","details":{}}""") as Json.Value.Object))
        work.keepwriting.core.I18n.lang = work.keepwriting.core.ChatBars.Lang.ZH
        assertTrue(StagedAttachments.unconfirmedRetryHint().contains("不会重复发送"))
        work.keepwriting.core.I18n.lang = work.keepwriting.core.ChatBars.Lang.EN
        assertTrue(StagedAttachments.unconfirmedRetryHint().contains("not be sent twice"))
        work.keepwriting.core.I18n.lang = work.keepwriting.core.ChatBars.Lang.ZH
    }
}
