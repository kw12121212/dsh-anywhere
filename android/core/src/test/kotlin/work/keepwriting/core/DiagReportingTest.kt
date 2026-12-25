package work.keepwriting.core

import java.nio.file.Files
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * 诊断上报纯逻辑测试：脱敏（token 绝不出现）、截断（多字节安全）、JSON 编解码、
 * 端点校验、配置三态、有界队列（损坏容忍/超限丢最旧）、组包上限与同会话去重。
 */
class DiagReportingTest {
    private val tmp = Files.createTempDirectory("diag-core-test")

    @AfterTest
    fun tearDown() {
        DiagQueue.nowSource = System::currentTimeMillis
        tmp.toFile().deleteRecursively()
    }

    private fun report(
        id: String = "7d2a9c1e-0b1c-4d2e-9f01-00000000d5a1",
        message: String = "boom",
        stack: String = "at work.keepwriting.dshanywhere.Foo(Foo.kt:1)",
    ) = DiagReport(
        id = id, kind = DiagKinds.CRASH, occurredAt = "2026-11-05T13:00:00.000Z",
        appVersionName = "1.2.0", appVersionCode = 10200,
        device = "Pixel 7", osVersion = "Android 14", thread = "main",
        message = message, stackTrace = stack, breadcrumbs = listOf("a", "b"),
    )

    // ---- 脱敏 ----

    @Test
    fun sanitizeStripsTokenFromUrls() {
        val out = DiagText.sanitize("probe failed for https://h.example.test:18790/p?token=abc123&x=1 next")
        assertEquals("probe failed for https://h.example.test:18790/p?x=1 next", out)
        assertFalse(out.contains("abc123"))
    }

    @Test
    fun sanitizeNeverEchoesUnparseableUrl() {
        // 下划线主机名：URI 解析不抛错但 host 为 null（registry-based authority）→ 不回显原文
        val out = DiagText.sanitize("bad https://un_der.example.test/x?token=zz end")
        assertTrue(out.contains("<无法解析的地址>"))
        assertFalse(out.contains("un_der"))
        assertFalse(out.contains("zz"))
    }

    @Test
    fun sanitizeKillsBareTokenPairs() {
        val out = DiagText.sanitize("msg token=supersecret tail")
        assertEquals("msg token=*** tail", out)
        assertFalse(out.contains("supersecret"))
    }

    @Test
    fun sanitizeRedactsEnrollPairs() {
        val code = "0123456789abcdef0123456789abcdef"
        assertEquals("bind enroll=*** failed", DiagText.sanitize("bind enroll=$code failed"))
        assertEquals("https://h.example.test/x?enroll=***&a=1", DiagText.sanitize("https://h.example.test/x?enroll=$code&a=1"))
        val part = "lan=192.0.2.1:18791;enroll=$code;enrollhost=h.example.test:13083"
        assertEquals("dsh1;lan=192.0.2.1:18791;enroll=***;enrollhost=h.example.test:13083", DiagText.sanitize("dsh1;$part"))
        // 完整登记行带 https origin，整段按无法解析的地址隐藏，登记码同样不出现。
        assertFalse(DiagText.sanitize("dsh1;origin=https://h.example.test:18791;$part").contains(code))
    }

    @Test
    fun sanitizeRedactsBareMcpClientTokens() {
        val out = DiagText.sanitize("copied dsb_AbC-123_xyz0987654321 to clipboard; env DSBOT_MCP_TOKEN=dsb_Zz9_-Qq8ww and dsb_short")
        assertFalse(out.contains("AbC-123_xyz0987654321"))
        assertFalse(out.contains("Zz9_-Qq8ww"))
        assertTrue(out.contains("copied dsb_*** to clipboard"))
        assertTrue(out.contains("dsb_short")) // 太短不像令牌，保留
        // 紧跟在下划线后（如 MY_TOKEN_dsb_…）同样脱敏；前面是字母数字（如 xdsb_…）不是令牌前缀
        val glued = DiagText.sanitize("MY_TOKEN_dsb_Glued123456789 xdsb_NotAToken12345")
        assertFalse(glued.contains("Glued123456789"))
        assertTrue(glued.contains("xdsb_NotAToken12345"))
    }

    @Test
    fun sanitizeRedactsSecretsPassphrasesAndSecretSetPayloads() {
        val jsonLine = """req {"endpoint":"secret-set","payload":{"name":"GITHUB_TOKEN","value":"ghp_live_99999"}} {"passphrase":"my \"quoted\" pass","apiKey":"sk-abc123","clientSecret":"cs-789","password":"pw 123"}"""
        val out = DiagText.sanitize(jsonLine)
        assertTrue(out.contains("GITHUB_TOKEN"))
        assertFalse(out.contains("ghp_live_99999"))
        assertFalse(out.contains("quoted"))
        assertFalse(out.contains("sk-abc123"))
        assertFalse(out.contains("cs-789"))
        assertFalse(out.contains("pw 123"))

        val kvLine = "env DSH_SECRET_OPENAI_KEY=sk-topsecret passphrase=open-sesame secret=s123 dsh-auth=cookie999 Authorization: Bearer eyJsecretToken"
        val kvOut = DiagText.sanitize(kvLine)
        assertTrue(kvOut.contains("DSH_SECRET_OPENAI_KEY=***"))
        assertFalse(kvOut.contains("sk-topsecret"))
        assertFalse(kvOut.contains("open-sesame"))
        assertFalse(kvOut.contains("s123"))
        assertFalse(kvOut.contains("cookie999"))
        assertFalse(kvOut.contains("eyJsecretToken"))

        val quotedKv = """sh: DSH_SECRET_OPENAI_KEY="sk-quoted \"val\" 1" passphrase="my space pass" secret='single-quoted-99' ok=keep"""
        val quotedOut = DiagText.sanitize(quotedKv)
        assertTrue(quotedOut.contains("DSH_SECRET_OPENAI_KEY=***"))
        assertTrue(quotedOut.contains("ok=keep"))
        assertFalse(quotedOut.contains("sk-quoted"))
        assertFalse(quotedOut.contains("my space pass"))
        assertFalse(quotedOut.contains("single-quoted-99"))

        val audioLine = """resp {"audioBase64":"UklGRiQAAABXQVZFZm10IBAAAAABAAEA","mediaType":"audio/wav"} audio_base64=UklGRrawVal"""
        val audioOut = DiagText.sanitize(audioLine)
        assertTrue(audioOut.contains("\"audioBase64\":\"***\""))
        assertTrue(audioOut.contains("audio_base64=***"))
        assertTrue(audioOut.contains("\"mediaType\":\"audio/wav\""))
        assertFalse(audioOut.contains("UklGR"))
    }

    @Test
    fun truncateIsByteSafeForMultibyte() {
        val text = "密码密码密码" // 每字 3 字节
        assertEquals(6, DiagText.truncateBytes(text, 6).toByteArray(Charsets.UTF_8).size)
        assertEquals("密码", DiagText.truncateBytes(text, 7))
        assertEquals("", DiagText.truncateBytes("密", 0))
    }

    // ---- JSON 编解码 ----

    @Test
    fun encodeCarriesPlatformAndClosedFieldSet() {
        val json = DiagJson.encodeReport(report())
        assertTrue(json.contains("\"platform\":\"dsh_android\""))
        assertTrue(json.contains("\"occurred_at\""))
        assertTrue(json.contains("\"breadcrumbs\":[\"a\",\"b\"]"))
        val esc = DiagJson.encodeReport(report(message = "a\"b\\c\nd\u0001"))
        assertTrue(esc.contains("\\\""))
        assertTrue(esc.contains("\\\\"))
        assertTrue(esc.contains("\\n"))
        assertTrue(esc.contains("\\u0001"))
    }

    @Test
    fun decodeRoundtripsAndRejectsCorruptInput() {
        val r = report(message = "x\"y")
        assertEquals(r, DiagJson.decodeReport(DiagJson.encodeReport(r)))
        assertNull(DiagJson.decodeReport("{broken"))
        assertNull(DiagJson.decodeReport("""{"id":"x"}"""))
        assertNull(
            DiagJson.decodeReport(
                """{"id":"i","kind":"crash","occurred_at":"t","app_version_name":"v","app_version_code":1,""" +
                    """"device":"d","os_version":"o","thread":"t","message":"m","stack_trace":"s","breadcrumbs":[1]}"""
            )
        )
    }

    // ---- 端点校验 ----

    @Test
    fun endpointOnlyAcceptsHttps() {
        assertEquals("https://gamepc.example.ts.net:18790/", DiagEndpoint.validate("https://gamepc.example.ts.net:18790"))
        assertEquals("https://a.example.test/", DiagEndpoint.validate("https://a.example.test"))
        assertEquals("https://a.example.test/p", DiagEndpoint.validate("https://a.example.test/p#frag"))
        assertNull(DiagEndpoint.validate("http://a.example.test/"))
        assertNull(DiagEndpoint.validate("ftp://a/"))
        assertNull(DiagEndpoint.validate("not a url"))
        assertNull(DiagEndpoint.validate(""))
        // 带 query 的端点拒绝：拼 API 路径会畸形
        assertNull(DiagEndpoint.validate("https://a.example.test/p?q=1"))
    }

    @Test
    fun anrDetectionComparesTickObservations() {
        assertTrue(AnrDetection.isUnresponsive(tickObservedBeforePost = 100L, tickAtCheck = 100L))
        assertFalse(AnrDetection.isUnresponsive(tickObservedBeforePost = 100L, tickAtCheck = 250L))
    }

    @Test
    fun timestampIsRfc3339UtcMillis() {
        assertEquals("1970-01-01T00:00:00.000Z", diagTimestamp(0))
        assertEquals("1970-01-01T00:00:01.123Z", diagTimestamp(1123))
    }

    // ---- 端点配置 ----

    @Test
    fun endpointConfigThreeStatesAndAtomicSave() {
        val cfg = DiagEndpointConfig(tmp)
        assertEquals(DiagEndpointConfig.Load.Missing, cfg.load())
        val saved = cfg.save("https://gamepc.example.ts.net:18790")
        assertEquals("https://gamepc.example.ts.net:18790/", saved)
        assertEquals(DiagEndpointConfig.Load.Ok("https://gamepc.example.ts.net:18790/"), cfg.load())
        assertFailsWith<IllegalArgumentException> { cfg.save("http://bad/") }
        assertEquals(DiagEndpointConfig.Load.Ok("https://gamepc.example.ts.net:18790/"), cfg.load())
        cfg.clear()
        assertEquals(DiagEndpointConfig.Load.Missing, cfg.load())
        Files.writeString(tmp.resolve(DiagEndpointConfig.FILE_NAME), "{oops")
        assertEquals(DiagEndpointConfig.Load.Invalid, cfg.load())
        Files.writeString(tmp.resolve(DiagEndpointConfig.FILE_NAME), "{\"diagnosticsEndpoint\":\"http://x/\"}")
        assertEquals(DiagEndpointConfig.Load.Invalid, cfg.load())
    }

    // ---- 队列 ----

    @Test
    fun queueLoadsInTimeOrderAndRemovesSent() {
        val queue = DiagQueue(tmp, capacity = 5)
        DiagQueue.nowSource = { 1000L }
        queue.add(report(id = "00000000-0000-4000-8000-000000000001"))
        DiagQueue.nowSource = { 2000L }
        queue.add(report(id = "00000000-0000-4000-8000-000000000002"))
        val loaded = queue.load()
        assertEquals(2, loaded.size)
        assertTrue(loaded[0].name < loaded[1].name)
        assertEquals("00000000-0000-4000-8000-000000000001", loaded[0].report.id)
        queue.remove(listOf(loaded[0].name))
        assertEquals(1, queue.load().size)
        queue.clear()
        assertEquals(0, queue.load().size)
    }

    @Test
    fun queueDropsCorruptFilesAndOldestBeyondCap() {
        val queue = DiagQueue(tmp, capacity = 3)
        for (i in 1..3) queue.add(report(id = "00000000-0000-4000-8000-00000000000$i"))
        assertEquals(3, queue.size())
        queue.add(report(id = "00000000-0000-4000-8000-000000000004"))
        val loaded = queue.load()
        assertEquals(3, loaded.size)
        assertEquals("00000000-0000-4000-8000-000000000002", loaded[0].report.id)
        Files.writeString(tmp.resolve(loaded[0].name), "garbage")
        val after = queue.load()
        assertEquals(2, after.size)
        assertFalse(Files.exists(tmp.resolve(loaded[0].name)))
    }

    // ---- 组包与去重 ----

    @Test
    fun batchingRespectsCountCapAndKeepsOrder() {
        val items = (1..45).map { DiagQueue.Named("$it.json", report(id = "00000000-0000-4000-8000-" + "%012d".format(it))) }
        val batches = DiagBatching.batches(items)
        assertEquals(3, batches.size)
        assertTrue(batches.all { it.size <= 20 })
        assertEquals(items.map { it.name }, batches.flatten().map { it.name })
    }

    @Test
    fun errorDedupFiresOncePerKey() {
        val dedup = DiagErrorDedup()
        assertFalse(dedup.seen("load:refused"))
        assertTrue(dedup.seen("load:refused"))
        assertFalse(dedup.seen("tunnel:failed"))
        dedup.reset()
        assertFalse(dedup.seen("load:refused"))
    }
}
