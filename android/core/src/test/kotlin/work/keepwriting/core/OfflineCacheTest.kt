package work.keepwriting.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertSame
import kotlin.test.assertTrue

/** offline-viewing：离线缓存的可缓存端点、缓存键、回退判定、上限淘汰与按源隔离。 */
class OfflineCacheTest {
    /** 内存实现：与 :app 的 SQLite 实现同一接口；可以注入一次读写失败。 */
    private class MemoryStore : OfflineCache.Store {
        // key -> (源, 端点, 应答原文)
        val responses = LinkedHashMap<String, Triple<String, String, String>>()
        val times = HashMap<String, Long>()
        val states = HashMap<String, String>()
        var purgedKeep: String? = null
        var failNext = false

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
                .map { (key, value) -> OfflineCache.Entry(key, times.getValue(key), value.third.toByteArray(Charsets.UTF_8).size) }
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
            purgedKeep = keep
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
    fun onlyChatReadsAreCacheable() {
        val cache = cache(MemoryStore())
        for (endpoint in listOf("chat", "agent-chat", "room-chat", "earlier")) {
            assertTrue(cache.isCacheable(endpoint), endpoint)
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
        assertEquals(DsbotApi.parseResponse(200, okBody), result)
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
        val cache = OfflineCache(store, OfflineCache.Limits(maxEntries = 3)) { now }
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

    @Test
    fun oldestEntriesAreEvictedOverTheByteLimit() {
        val store = MemoryStore()
        var now = 0L
        // 每条 60 字节：三条 180 > 150，淘汰最旧的一条
        val cache = OfflineCache(store, OfflineCache.Limits(maxBytes = 150)) { now }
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
        val cache = OfflineCache(store, OfflineCache.Limits(maxBytes = 10)) { now }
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
        assertFailsWith<IllegalArgumentException> { OfflineCache.Limits(maxEntries = 0) }
        assertFailsWith<IllegalArgumentException> { OfflineCache.Limits(maxBytes = 0) }
    }
}
