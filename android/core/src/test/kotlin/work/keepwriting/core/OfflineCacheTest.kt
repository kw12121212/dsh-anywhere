package work.keepwriting.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertSame
import kotlin.test.assertTrue

/**
 * offline-viewing / offline-cache-manage：离线缓存的可缓存端点（页面与媒体两类）、缓存键、回退判定、
 * 分类上限淘汰与按源隔离；消息索引随页面应答写入、本地搜索只查索引；清除全部只触本库存储。
 *
 * [req:android-dsbot#offline-media-cache] [req:android-dsbot#offline-cache-management] [req:android-dsbot#offline-search]
 */
class OfflineCacheTest {
    /** 内存实现：与 :app 的 SQLite 实现同一接口；可以注入一次读写失败。 */
    private class MemoryStore : OfflineCache.Store {
        // key -> (源, 端点, 应答原文)
        val responses = LinkedHashMap<String, Triple<String, String, String>>()
        val times = HashMap<String, Long>()
        val states = HashMap<String, String>()
        val messages = LinkedHashMap<String, MessageIndex.Row>()
        var purgedKeep: String? = null
        var cleared = false
        var lastSearchLimit: Int? = null
        var lastPattern: String? = null
        var failNext = false

        private fun pk(row: MessageIndex.Row) = row.origin + "|" + row.chatKind + "|" + row.chatRef + "|" + row.itemKey

        private fun <T> guarded(block: () -> T): T {
            if (failNext) {
                failNext = false
                throw java.io.IOException("disk unavailable")
            }
            return block()
        }

        override fun putResponse(key: String, origin: String, endpoint: String, bodyText: String, timeMs: Long) = guarded {
            responses[key] = Triple(origin, endpoint, bodyText)
            times[key] = timeMs
        }

        override fun getResponse(key: String): String? = guarded { responses[key]?.third }

        override fun entries(origin: String): List<OfflineCache.Entry> = guarded {
            responses.filterValues { it.first == origin }
                .map { (key, value) -> OfflineCache.Entry(key, value.second, times.getValue(key), value.third.toByteArray(Charsets.UTF_8).size) }
                .sortedBy { it.timeMs }
        }

        override fun deleteResponses(keys: List<String>) = guarded {
            keys.forEach {
                responses.remove(it)
                times.remove(it)
            }
        }

        override fun putState(origin: String, stateJson: String, timeMs: Long) = guarded { states[origin] = stateJson }

        override fun getState(origin: String): String? = guarded { states[origin] }

        override fun purgeOtherOrigins(keep: String) = guarded {
            responses.entries.removeAll { it.value.first != keep }
            states.keys.retainAll(setOf(keep))
            messages.values.removeAll { it.origin != keep }
            purgedKeep = keep
        }

        override fun putMessages(rows: List<MessageIndex.Row>) = guarded {
            for (row in rows) messages[pk(row)] = row
        }

        override fun searchMessages(origin: String, pattern: String, limit: Int): List<MessageIndex.Row> = guarded {
            lastSearchLimit = limit
            lastPattern = pattern
            val needle = likeNeedle(pattern)
            // 与 :app 的 SQLite 同构：模式来自折叠后的查询词，匹配折叠列（ needle 已是小写）
            messages.values
                .filter { it.origin == origin && it.textFolded.contains(needle) }
                .sortedWith(compareByDescending<MessageIndex.Row> { it.time ?: Long.MIN_VALUE }.thenBy { pk(it) })
                .take(limit)
        }

        override fun clearAll() = guarded {
            responses.clear()
            times.clear()
            states.clear()
            messages.clear()
            cleared = true
        }

        override fun usageBytes(): Long = guarded {
            (responses.values.sumOf { it.third.toByteArray(Charsets.UTF_8).size } +
                messages.values.sumOf { it.text.toByteArray(Charsets.UTF_8).size }).toLong()
        }

        /** 内存版 LIKE：只认 [MessageIndex.likePattern] 产出的 %…% 包裹与反斜杠转义形态。 */
        private fun likeNeedle(pattern: String): String {
            val body = pattern.removePrefix("%").removeSuffix("%")
            val out = StringBuilder()
            var i = 0
            while (i < body.length) {
                val c = body[i]
                if (c == '\\' && i + 1 < body.length) {
                    out.append(body[i + 1])
                    i += 2
                } else {
                    out.append(c)
                    i += 1
                }
            }
            return out.toString()
        }
    }

    private val networkFailure = DsbotApi.Result.Failure(null, DsbotApi.Reason.NETWORK)
    private val okBody = """{"ok":true,"value":{"rows":[{"seq":1,"text":"你好"}]}}"""

    private fun cache(store: MemoryStore, limits: OfflineCache.Limits = OfflineCache.Limits()) = OfflineCache(store, limits) { 1_000L }

    private fun read(cache: OfflineCache, origin: String? = "http://h:13090", endpoint: String = "chat", payload: String = """{"botId":"b1"}"""): DsbotApi.Result {
        cache.recordResponse(origin, endpoint, payload, DsbotApi.parseResponse(200, okBody), okBody)
        return cache.fallback(origin, endpoint, payload, networkFailure)
    }

    @Test
    fun originIsSchemeHostPortWithoutPathQueryOrToken() {
        val cache = cache(MemoryStore())
        assertEquals("https://example.com:443", cache.originOf("https://Example.com:443/dsh/?token=secret#frag"))
        assertEquals("http://10.0.2.2:13092", cache.originOf("http://10.0.2.2:13092/"))
        assertEquals("http://h:80", cache.originOf("http://h/"))
        assertNull(cache.originOf("not a url"))
        assertNull(cache.originOf(null))
    }

    @Test
    fun cacheKeyJoinsOriginEndpointAndPayload() {
        val cache = cache(MemoryStore())
        val key = cache.cacheKey("http://h:13090", "chat", """{"botId":"b1"}""")
        assertEquals("http://h:13090|chat|{\"botId\":\"b1\"}", key)
        // 请求体不同（另一个聊天、另一页更早记录）就是另一个键
        assertTrue(key != cache.cacheKey("http://h:13090", "chat", """{"botId":"b2"}"""))
        assertTrue(key != cache.cacheKey("http://h:13090", "earlier", """{"botId":"b1"}"""))
        assertTrue(key != cache.cacheKey("http://other:13090", "chat", """{"botId":"b1"}"""))
    }

    @Test
    fun pageAndMediaReadsAreCacheable() {
        val cache = cache(MemoryStore())
        for (endpoint in listOf("chat", "agent-chat", "room-chat", "earlier")) {
            assertTrue(cache.isCacheable(endpoint), endpoint)
            assertTrue(cache.isPageEndpoint(endpoint), endpoint)
        }
        // 媒体类（offline-media-cache）：图片（预览与原图同端点）、文件分块、文件全文与 markdown 图片
        for (endpoint in listOf("image", "file-download", "file-text", "markdown-image")) {
            assertTrue(cache.isCacheable(endpoint), endpoint)
            assertFalse(cache.isPageEndpoint(endpoint), endpoint)
        }
        // 写操作、state、通知、语音转写等一律不进缓存
        for (endpoint in listOf("send", "state", "notices", "efforts", "speech-transcribe", "bot-stop-task", "", "CHAT")) {
            assertFalse(cache.isCacheable(endpoint), endpoint)
        }
    }

    @Test
    fun successfulReadIsRecordedAndReplayedOnNetworkFailure() {
        val store = MemoryStore()
        val result = read(cache(store))
        // all-platform-chat-cache-first：回退结果带 fromCache 标记（与真实网络成功区分），值与写入应答一致
        assertTrue(result is DsbotApi.Result.Ok)
        assertTrue((result as DsbotApi.Result.Ok).fromCache)
        assertEquals((DsbotApi.parseResponse(200, okBody) as DsbotApi.Result.Ok).value, result.value)
        val stored = store.responses.values.single()
        assertEquals("http://h:13090", stored.first)
        assertEquals("chat", stored.second)
        assertEquals(okBody, stored.third)
        assertEquals(1_000L, store.times.values.single())
    }

    @Test
    fun sameReadReplacesItsOwnEntryInsteadOfAddingOne() {
        val store = MemoryStore()
        val cache = OfflineCache(store, nowMs = { 5L })
        cache.recordResponse("http://h:1", "chat", "{}", DsbotApi.parseResponse(200, okBody), okBody)
        cache.recordResponse("http://h:1", "chat", "{}", DsbotApi.parseResponse(200, okBody), okBody + " ")
        assertEquals(1, store.responses.size)
        assertEquals(5L, store.times.values.single())
    }

    @Test
    fun writesFailuresAndUnknownOriginsAreNotRecorded() {
        val store = MemoryStore()
        val cache = cache(store)
        cache.recordResponse("http://h:13090", "send", "{}", DsbotApi.parseResponse(200, okBody), okBody)
        cache.recordResponse("http://h:13090", "chat", "{}", DsbotApi.Result.BotError("bot/invalid", "bad"), okBody)
        cache.recordResponse("http://h:13090", "chat", "{}", DsbotApi.Result.Failure(500, DsbotApi.Reason.NETWORK), okBody)
        cache.recordResponse("http://h:13090", "chat", "{}", DsbotApi.Result.Failure(401, DsbotApi.Reason.AUTH_EXPIRED), okBody)
        cache.recordResponse(null, "chat", "{}", DsbotApi.parseResponse(200, okBody), okBody)
        cache.recordResponse("http://h:13090", "chat", "{}", DsbotApi.parseResponse(200, okBody), null)
        assertTrue(store.responses.isEmpty())
    }

    @Test
    fun networkFailureIsTheOneWithoutHttpStatus() {
        val cache = cache(MemoryStore())
        assertTrue(cache.isNetworkFailure(DsbotApi.Result.Failure(null, DsbotApi.Reason.NETWORK)))
        assertFalse(cache.isNetworkFailure(DsbotApi.Result.Failure(502, DsbotApi.Reason.NETWORK)))
        assertFalse(cache.isNetworkFailure(DsbotApi.Result.Failure(401, DsbotApi.Reason.AUTH_EXPIRED)))
        assertFalse(cache.isNetworkFailure(DsbotApi.Result.BotError("bot/internal", "boom")))
        assertFalse(cache.isNetworkFailure(DsbotApi.parseResponse(200, okBody)))
    }

    @Test
    fun noFallbackForBotErrorSessionExpiredForbiddenHostOrHttpStatus() {
        val store = MemoryStore()
        val cache = cache(store)
        read(cache)
        val others = listOf(
            DsbotApi.Result.BotError("bot/invalid", "bad"),
            DsbotApi.Result.Failure(401, DsbotApi.Reason.AUTH_EXPIRED),
            DsbotApi.Result.Failure(403, DsbotApi.Reason.FORBIDDEN_HOST),
            DsbotApi.Result.Failure(502, DsbotApi.Reason.NETWORK),
        )
        for (other in others) {
            assertSame(other, cache.fallback("http://h:13090", "chat", """{"botId":"b1"}""", other))
        }
    }

    @Test
    fun noFallbackForOtherReadsOrUncachedKeys() {
        val cache = cache(MemoryStore())
        read(cache)
        // 写操作不回退；没有缓存的聊天、其它请求体也不回退
        assertSame(networkFailure, cache.fallback("http://h:13090", "send", """{"botId":"b1"}""", networkFailure))
        assertSame(networkFailure, cache.fallback("http://h:13090", "chat", """{"botId":"never-opened"}""", networkFailure))
        assertSame(networkFailure, cache.fallback("http://other:13090", "chat", """{"botId":"b1"}""", networkFailure))
        assertSame(networkFailure, cache.fallback(null, "chat", """{"botId":"b1"}""", networkFailure))
    }

    @Test
    fun corruptedCacheFallsThroughToTheOriginalFailure() {
        val store = MemoryStore()
        val cache = cache(store)
        cache.recordResponse("http://h:13090", "chat", "{}", DsbotApi.parseResponse(200, okBody), okBody)
        val key = store.responses.keys.single()
        store.responses[key] = Triple("http://h:13090", "chat", "not json at all")
        assertSame(networkFailure, cache.fallback("http://h:13090", "chat", "{}", networkFailure))
    }

    @Test
    fun storeFailureNeverBreaksTheRead() {
        val store = MemoryStore()
        val cache = cache(store)
        store.failNext = true
        // 写缓存时库坏了：不抛，读取结果照常
        cache.recordResponse("http://h:13090", "chat", "{}", DsbotApi.parseResponse(200, okBody), okBody)
        assertTrue(store.responses.isEmpty())
        cache.recordResponse("http://h:13090", "chat", "{}", DsbotApi.parseResponse(200, okBody), okBody)
        store.failNext = true
        assertSame(networkFailure, cache.fallback("http://h:13090", "chat", "{}", networkFailure))
        store.failNext = true
        assertNull(cache.loadState("http://h:13090"))
        store.failNext = true
        cache.saveState("http://h:13090", okBody)
        assertNull(store.states["http://h:13090"])
        store.failNext = true
        cache.purgeOtherOrigins("http://h:13090")
        assertNull(store.purgedKeep)
    }

    @Test
    fun teamListIsSavedAndLoadedPerOrigin() {
        val store = MemoryStore()
        val cache = cache(store)
        assertNull(cache.loadState("http://h:13090"))
        cache.saveState("http://h:13090", okBody)
        assertEquals(okBody, cache.loadState("http://h:13090"))
        assertNull(cache.loadState("http://other:13090"))
        // 不合法的信封、空内容与没有源都不写
        cache.saveState("http://h:13090", "garbage")
        assertEquals(okBody, cache.loadState("http://h:13090"))
        cache.saveState("http://h:2", "")
        cache.saveState(null, okBody)
        assertNull(cache.loadState("http://h:2"))
        assertNull(cache.loadState(null))
        assertEquals(setOf("http://h:13090"), store.states.keys)
    }

    @Test
    fun switchingOriginPurgesEveryOtherOrigin() {
        val store = MemoryStore()
        val cache = cache(store)
        read(cache, origin = "http://a:1")
        read(cache, origin = "http://b:2")
        read(cache, origin = "http://c:3")
        cache.saveState("http://a:1", okBody)
        cache.saveState("http://b:2", okBody)
        cache.purgeOtherOrigins("http://b:2")
        assertEquals("http://b:2", store.purgedKeep)
        assertEquals(setOf("http://b:2"), store.responses.values.map { it.first }.toSet())
        assertEquals(setOf("http://b:2"), store.states.keys)
        cache.purgeOtherOrigins(null)
        assertEquals("http://b:2", store.purgedKeep)
    }

    @Test
    fun oldestEntriesAreEvictedOverTheEntryLimit() {
        val store = MemoryStore()
        var now = 0L
        val cache = OfflineCache(store, OfflineCache.Limits(pageMaxEntries = 3)) { now }
        for (payload in listOf("""{"botId":"a"}""", """{"botId":"b"}""", """{"botId":"c"}""", """{"botId":"d"}""")) {
            now += 10
            cache.recordResponse("http://h:1", "chat", payload, DsbotApi.parseResponse(200, okBody), okBody)
        }
        assertEquals(listOf("b", "c", "d"), store.responses.keys.map { it.substringAfterLast("\"botId\":\"").substringBefore("\"") })
        now += 10
        // 重写较旧的一条会让它变成最新：再写一条时淘汰的是次旧的
        cache.recordResponse("http://h:1", "chat", """{"botId":"b"}""", DsbotApi.parseResponse(200, okBody), okBody)
        now += 10
        cache.recordResponse("http://h:1", "chat", """{"botId":"e"}""", DsbotApi.parseResponse(200, okBody), okBody)
        assertEquals(listOf("b", "d", "e"), store.responses.keys.map { it.substringAfterLast("\"botId\":\"").substringBefore("\"") })
        // 别的源不受影响
        assertEquals(0, store.entries("http://other:1").size)
    }

    /** 这个源里现存应答的请求体（键 = 源|端点|请求体）。 */
    private fun storedPayloads(store: MemoryStore, origin: String): Set<String> =
        store.responses.filterValues { it.first == origin }.keys.map { it.split('|', limit = 3)[2] }.toSet()

    @Test
    fun cachedResponseReturnsStoredOkOrNull() {
        val store = MemoryStore()
        val cache = cache(store)
        val origin = "http://h:1"
        val payload = """{"botId":"a"}"""
        // 没存过、不可缓存的端点、没有源：都是 null（本方法只读本地库，没有网络可发）
        assertNull(cache.cached(origin, "chat", payload))
        assertNull(cache.cached(origin, "send", payload))
        cache.recordResponse(origin, "chat", payload, DsbotApi.parseResponse(200, okBody), okBody)
        assertNull(cache.cached(null, "chat", payload))
        // 命中：返回解析出的成功结果，与当时写入的应答一致；重复读取结果相同
        val hit = cache.cached(origin, "chat", payload)
        assertTrue(hit is DsbotApi.Result.Ok)
        assertTrue((hit as DsbotApi.Result.Ok).fromCache, "本地缓存读出的结果必须标记 fromCache")
        assertEquals((DsbotApi.parseResponse(200, okBody) as DsbotApi.Result.Ok).value, hit.value)
        assertEquals(hit, cache.cached(origin, "chat", payload))
        // 存进去的应答坏了：null，不抛
        store.responses[cache.cacheKey(origin, "chat", """{"botId":"bad"}""")] = Triple(origin, "chat", "not-json")
        assertNull(cache.cached(origin, "chat", """{"botId":"bad"}"""))
        // 读库异常：null，不影响下一次正常读取
        store.failNext = true
        assertNull(cache.cached(origin, "chat", payload))
        assertEquals(hit, cache.cached(origin, "chat", payload))
    }

    @Test
    fun latestPagePerConversationSurvivesEviction() {
        // 默认配额（老板 12-21 20:10 定）：页面 128MiB、媒体 256MiB、单条 ≤16MiB 不变；条数上限只是兜底
        val defaults = OfflineCache.Limits()
        assertEquals(128L * 1024 * 1024, defaults.pageMaxBytes)
        assertEquals(256L * 1024 * 1024, defaults.mediaMaxBytes)
        assertEquals(16L * 1024 * 1024, defaults.mediaMaxItemBytes)
        assertEquals(4000, defaults.pageMaxEntries)
        assertEquals(1000, defaults.mediaMaxEntries)

        // 更早分页（earlier 端点、以及 chat / agent-chat / room-chat 带游标的翻页）先于任何会话的最近一页被淘汰
        val store = MemoryStore()
        var now = 0L
        val cache = OfflineCache(store, OfflineCache.Limits(pageMaxEntries = 4)) { now }
        fun put(endpoint: String, payload: String) {
            now += 10
            cache.recordResponse("http://h:1", endpoint, payload, DsbotApi.parseResponse(200, okBody), okBody)
        }
        put("chat", """{"botId":"a"}""")
        put("chat", """{"botId":"a","cursor":{"part":0}}""")
        put("earlier", """{"sessionId":"s-a","cursor":"c"}""")
        put("chat", """{"botId":"b"}""")
        put("room-chat", """{"roomId":"c"}""")
        put("agent-chat", """{"agentId":"d"}""")
        assertEquals(
            setOf("""{"botId":"a"}""", """{"botId":"b"}""", """{"roomId":"c"}""", """{"agentId":"d"}"""),
            storedPayloads(store, "http://h:1"),
            "6 条 > 4：两条更早分页先淘汰，四个会话的最近一页全部还在",
        )
        // 剩下的全是各会话最近一页、再来一个新会话：置顶只在配额内有效，此时仍按最旧先（保留最近活跃的）
        put("chat", """{"botId":"e"}""")
        assertEquals(
            setOf("""{"botId":"b"}""", """{"roomId":"c"}""", """{"agentId":"d"}""", """{"botId":"e"}"""),
            storedPayloads(store, "http://h:1"),
        )

        // 同一会话里较旧的首页先于别的会话的最近一页：群 c 的首屏与带 after 的增量页同属一个会话
        val store2 = MemoryStore()
        var now2 = 0L
        val cache2 = OfflineCache(store2, OfflineCache.Limits(pageMaxEntries = 3)) { now2 }
        for ((endpoint, payload) in listOf(
            "room-chat" to """{"roomId":"c"}""",
            "room-chat" to """{"roomId":"c","after":{"time":1}}""",
            "chat" to """{"botId":"b"}""",
            "chat" to """{"botId":"d"}""",
        )) {
            now2 += 10
            cache2.recordResponse("http://h:2", endpoint, payload, DsbotApi.parseResponse(200, okBody), okBody)
        }
        assertEquals(
            setOf("""{"roomId":"c","after":{"time":1}}""", """{"botId":"b"}""", """{"botId":"d"}"""),
            storedPayloads(store2, "http://h:2"),
            "4 条 > 3：群 c 较旧的那页先淘汰，三个会话各留最近一页",
        )
    }

    @Test
    fun oldestEntriesAreEvictedOverTheByteLimit() {
        val store = MemoryStore()
        var now = 0L
        // 每条 60 字节：三条 180 > 150，淘汰最旧的一条
        val cache = OfflineCache(store, OfflineCache.Limits(pageMaxBytes = 150)) { now }
        for (payload in listOf("""{"botId":"a"}""", """{"botId":"b"}""", """{"botId":"c"}""")) {
            now += 10
            cache.recordResponse("http://h:1", "chat", payload, DsbotApi.parseResponse(200, okBody), "x".repeat(60))
        }
        assertEquals(listOf("b", "c"), store.responses.keys.map { it.substringAfterLast("\"botId\":\"").substringBefore("\"") })
        assertEquals(120L, store.entries("http://h:1").sumOf { it.bytes.toLong() })
    }

    @Test
    fun oversizedNewestEntryIsStillKept() {
        val store = MemoryStore()
        var now = 0L
        val cache = OfflineCache(store, OfflineCache.Limits(pageMaxBytes = 10)) { now }
        now += 10
        cache.recordResponse("http://h:1", "chat", """{"botId":"a"}""", DsbotApi.parseResponse(200, okBody), "x".repeat(50))
        assertEquals(1, store.responses.size)
        now += 10
        cache.recordResponse("http://h:1", "chat", """{"botId":"b"}""", DsbotApi.parseResponse(200, okBody), "y".repeat(50))
        // 只留下刚写入的那条，即使它自己也超限
        assertEquals(listOf("b"), store.responses.keys.map { it.substringAfterLast("\"botId\":\"").substringBefore("\"") })
    }

    @Test
    fun limitsRejectNonPositiveValues() {
        assertFailsWith<IllegalArgumentException> { OfflineCache.Limits(pageMaxEntries = 0) }
        assertFailsWith<IllegalArgumentException> { OfflineCache.Limits(pageMaxBytes = 0) }
        assertFailsWith<IllegalArgumentException> { OfflineCache.Limits(mediaMaxEntries = 0) }
        assertFailsWith<IllegalArgumentException> { OfflineCache.Limits(mediaMaxBytes = 0) }
        assertFailsWith<IllegalArgumentException> { OfflineCache.Limits(mediaMaxItemBytes = 0) }
    }

    // ---- offline-media-cache：媒体应答的缓存、回退与分类上限 ----

    @Test
    fun mediaReadsAreCacheableAndReplayedOnNetworkFailure() {
        val store = MemoryStore()
        val cache = cache(store)
        val body = """{"ok":true,"value":{"mime":"image/png","data":"aGk="}}"""
        val payload = """{"sessionId":"s1","attachmentId":"a1","preview":true}"""
        cache.recordResponse("http://h:13090", "image", payload, DsbotApi.parseResponse(200, body), body)
        // all-platform-chat-cache-first：缓存回退的结果必须带 fromCache 标记，与真实网络成功区分
        val replayed = cache.fallback("http://h:13090", "image", payload, networkFailure)
        assertTrue(replayed is DsbotApi.Result.Ok)
        assertTrue((replayed as DsbotApi.Result.Ok).fromCache, "缓存回退结果必须标记 fromCache")
        assertEquals((DsbotApi.parseResponse(200, body) as DsbotApi.Result.Ok).value, replayed.value)
        // 没保存过的读取在离线时仍是原来的失败（界面照旧显示加载失败，不改下游提示）
        assertSame(
            networkFailure,
            cache.fallback("http://h:13090", "image", """{"sessionId":"s1","attachmentId":"never"}""", networkFailure),
        )
    }

    @Test
    fun mediaEvictionNeverTouchesPageEntries() {
        val store = MemoryStore()
        var now = 0L
        val cache = OfflineCache(store, OfflineCache.Limits(mediaMaxEntries = 2)) { now }
        for (id in listOf("a", "b", "c")) {
            now += 10
            cache.recordResponse("http://h:1", "chat", """{"botId":"$id"}""", DsbotApi.parseResponse(200, okBody), okBody)
        }
        for (i in 0..2) {
            now += 10
            cache.recordResponse("http://h:1", "image", """{"i":$i}""", DsbotApi.parseResponse(200, okBody), okBody)
        }
        // 媒体按自己的条数上限淘汰最旧，页面类一条不少
        assertEquals(3, store.responses.values.count { it.second == "chat" })
        assertNull(store.getResponse(cache.cacheKey("http://h:1", "image", """{"i":0}""")))
        assertNotNull(store.getResponse(cache.cacheKey("http://h:1", "image", """{"i":2}""")))
    }

    @Test
    fun mediaByteLimitEvictsOnlyMedia() {
        val store = MemoryStore()
        var now = 0L
        // 每条 60 字节：媒体三条 180 > 150，只淘汰媒体最旧的一条；页面照常保存
        val cache = OfflineCache(store, OfflineCache.Limits(mediaMaxBytes = 150)) { now }
        for (payload in listOf("""{"botId":"a"}""", """{"botId":"b"}""")) {
            now += 10
            cache.recordResponse("http://h:1", "chat", payload, DsbotApi.parseResponse(200, okBody), "x".repeat(60))
        }
        for (i in 0..2) {
            now += 10
            cache.recordResponse("http://h:1", "file-download", """{"i":$i}""", DsbotApi.parseResponse(200, okBody), "y".repeat(60))
        }
        assertEquals(2, store.responses.values.count { it.second == "chat" })
        assertEquals(2, store.responses.values.count { it.second == "file-download" })
        assertNull(store.getResponse(cache.cacheKey("http://h:1", "file-download", """{"i":0}""")))
    }

    @Test
    fun oversizedMediaResponseIsNotSaved() {
        val store = MemoryStore()
        var now = 0L
        val cache = OfflineCache(store, OfflineCache.Limits(mediaMaxItemBytes = 50)) { now }
        now += 10
        cache.recordResponse("http://h:1", "chat", """{"botId":"a"}""", DsbotApi.parseResponse(200, okBody), "x".repeat(60))
        now += 10
        cache.recordResponse("http://h:1", "image", """{"i":0}""", DsbotApi.parseResponse(200, okBody), "y".repeat(60))
        // 超过单条上限的媒体应答不保存；同为 60 字节的聊天页不受单条上限约束
        assertEquals(1, store.responses.size)
        assertEquals("chat", store.responses.values.single().second)
        // 也不影响之后其它应答的保存
        now += 10
        cache.recordResponse("http://h:1", "image", """{"i":1}""", DsbotApi.parseResponse(200, okBody), "z".repeat(40))
        assertEquals(2, store.responses.size)
    }

    // ---- offline-cache-management：清除全部只触本库 ----

    @Test
    fun clearAllClearsOnlyTheOfflineCacheStore() {
        val store = MemoryStore()
        val cache = cache(store)
        val pageBody = """{"ok":true,"value":{"sessionId":"s1","items":[{"kind":"user","text":"你好","time":100,"seq":1}]}}"""
        read(cache)
        cache.saveState("http://h:13090", okBody)
        cache.recordReadResponse("http://h:13090", "chat", """{"botId":"b1"}""", DsbotApi.parseResponse(200, pageBody), pageBody)
        assertTrue(store.responses.isNotEmpty())
        assertTrue(store.states.isNotEmpty())
        assertTrue(store.messages.isNotEmpty())
        cache.clearAll()
        // 只调用本库的 clearAll（发送队列、地址、偏好与诊断在别的存储，本接口触不到），三张表全空、不再回退
        assertTrue(store.cleared)
        assertTrue(store.responses.isEmpty() && store.states.isEmpty() && store.messages.isEmpty())
        assertSame(networkFailure, cache.fallback("http://h:13090", "chat", """{"botId":"b1"}""", networkFailure))
        assertNull(cache.loadState("http://h:13090"))
        // 存储抛异常也静默（缓存管理不得弄坏在线路径）
        store.failNext = true
        cache.clearAll()
    }

    // ---- offline-search（core 层：索引随页面应答写入、搜索只查本地）----

    @Test
    fun messageSearchReadsOnlyTheLocalIndex() {
        val store = MemoryStore()
        val cache = cache(store)
        val pageBody = """{"ok":true,"value":{"sessionId":"s1","items":[{"kind":"user","text":"本周周报已提交","time":100,"seq":1},{"kind":"bot","text":"收到，正在汇总","time":101,"seq":2},{"kind":"tool","text":"周报"}]}}"""
        cache.recordReadResponse("http://h:13090", "chat", """{"botId":"b1"}""", DsbotApi.parseResponse(200, pageBody), pageBody)
        // 页面类应答顺带写消息索引（只收 user/bot 且 text 非空）
        assertEquals(setOf("user", "bot"), store.messages.values.map { it.role }.toSet())
        val rows = cache.searchMessages("http://h:13090", "周报")
        assertEquals(listOf("本周周报已提交"), rows.map { it.text })
        assertEquals(MessageIndex.SEARCH_LIMIT, store.lastSearchLimit)
        // 空白查询与没有源都不查库（failNext 不被消费也不抛）
        store.failNext = true
        assertTrue(cache.searchMessages("http://h:13090", "   ").isEmpty())
        assertTrue(cache.searchMessages(null, "周报").isEmpty())
        // 库坏了当作没有命中
        assertTrue(cache.searchMessages("http://h:13090", "周报").isEmpty())
    }

    @Test
    fun searchMatchesCaseInsensitivelyBeyondAscii() {
        val store = MemoryStore()
        val cache = cache(store)
        val pageBody = """{"ok":true,"value":{"sessionId":"s1","items":[{"kind":"user","text":"Übung 与 Отчёт","time":100,"seq":1},{"kind":"bot","text":"Budget plan","time":101,"seq":2}]}}"""
        cache.recordReadResponse("http://h:13090", "chat", """{"botId":"b1"}""", DsbotApi.parseResponse(200, pageBody), pageBody)
        // 抽取的行带折叠副本（先截断再折叠）
        assertEquals(setOf("übung 与 отчёт", "budget plan"), store.messages.values.map { it.textFolded }.toSet())
        // 交给存储的模式来自折叠后的查询词；命中行仍携带原大小写的 text（片段保持原样）
        assertEquals(listOf("Übung 与 Отчёт"), cache.searchMessages("http://h:13090", "ÜBUNG").map { it.text })
        assertEquals(listOf("Übung 与 Отчёт"), cache.searchMessages("http://h:13090", "ОТЧЁТ").map { it.text })
        assertEquals("%отчёт%", store.lastPattern)
        assertEquals(listOf("Budget plan"), cache.searchMessages("http://h:13090", "bUDGET").map { it.text })
        assertEquals("%budget%", store.lastPattern)
    }

    @Test
    fun messageRowsArePerOriginAndPurgedOnSwitch() {
        val store = MemoryStore()
        val cache = cache(store)
        val pageBody = """{"ok":true,"value":{"sessionId":"s1","items":[{"kind":"user","text":"预算","time":100,"seq":1}]}}"""
        cache.recordReadResponse("http://a:1", "chat", """{"botId":"b1"}""", DsbotApi.parseResponse(200, pageBody), pageBody)
        cache.recordReadResponse("http://b:2", "chat", """{"botId":"b1"}""", DsbotApi.parseResponse(200, pageBody), pageBody)
        cache.purgeOtherOrigins("http://b:2")
        // 换源后不再命中上一个源的消息
        assertTrue(cache.searchMessages("http://a:1", "预算").isEmpty())
        assertEquals(1, cache.searchMessages("http://b:2", "预算").size)
    }
}
