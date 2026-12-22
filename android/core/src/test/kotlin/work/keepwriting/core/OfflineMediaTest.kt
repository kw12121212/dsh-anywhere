package work.keepwriting.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** offline-media-outbox：队列行媒体清单的序列化、fail-safe 读回与文件名整理。 */
class OfflineMediaTest {
    private val list = listOf(
        QueuedMedia(MediaKind.IMAGE, "a.jpg", "image/jpeg", "h1.jpg", 123L),
        QueuedMedia(MediaKind.FILE, "b.pdf", null, "h2.bin", 456L),
        QueuedMedia(MediaKind.VOICE, "语音", "audio/wav", "h3.wav", 789L),
    )

    @Test
    fun mediaListRoundTripAndInvalidJsonFailsSafe() {
        val json = OfflineMedia.encode(list)
        assertEquals(list, OfflineMedia.decode(json))
        assertEquals("[]", OfflineMedia.encode(emptyList()))
        assertTrue(OfflineMedia.decode(OfflineMedia.encode(emptyList())).isEmpty())
        // 空文本、非法 JSON、不是数组、缺键、类型不符、不认识的 kind：一律空表
        assertTrue(OfflineMedia.decode(null).isEmpty())
        assertTrue(OfflineMedia.decode("").isEmpty())
        assertTrue(OfflineMedia.decode("   ").isEmpty())
        assertTrue(OfflineMedia.decode("not json").isEmpty())
        assertTrue(OfflineMedia.decode("{\"kind\":\"IMAGE\"}").isEmpty())
        assertTrue(OfflineMedia.decode("[{\"kind\":\"IMAGE\"}]").isEmpty())
        assertTrue(OfflineMedia.decode("[{\"kind\":\"BOGUS\",\"name\":\"a\",\"fileName\":\"f\",\"bytes\":1}]").isEmpty())
        assertTrue(OfflineMedia.decode("[{\"kind\":\"IMAGE\",\"name\":\"a\",\"fileName\":\"f\",\"bytes\":\"x\"}]").isEmpty())
        assertTrue(OfflineMedia.decode("[{\"kind\":\"IMAGE\",\"name\":\"a\",\"fileName\":\"f\",\"bytes\":-1}]").isEmpty())
        assertTrue(OfflineMedia.decode("[{\"kind\":\"IMAGE\",\"name\":1,\"fileName\":\"f\",\"bytes\":1}]").isEmpty())
        // 空的 mediaType 省略后读回仍是 null
        assertEquals(null, OfflineMedia.decode(json)[1].mediaType)
        assertEquals("image/jpeg", OfflineMedia.decode(json)[0].mediaType)
        // sanitizeFileName：去路径分隔符与控制字符，空/'.'/'..' 回退 file
        assertEquals("abc.jpg", OfflineMedia.sanitizeFileName("a/b\\\\c.jpg"))
        assertEquals("abc", OfflineMedia.sanitizeFileName("a\u0000b\u001Fc\u007F"))
        assertEquals("file", OfflineMedia.sanitizeFileName(null))
        assertEquals("file", OfflineMedia.sanitizeFileName(""))
        assertEquals("file", OfflineMedia.sanitizeFileName("   "))
        assertEquals("file", OfflineMedia.sanitizeFileName("."))
        assertEquals("file", OfflineMedia.sanitizeFileName(".."))
        assertEquals("file", OfflineMedia.sanitizeFileName("/"))
        assertEquals("语音.wav", OfflineMedia.sanitizeFileName("语音.wav"))
    }
}
