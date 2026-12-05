package work.keepwriting.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** dsbot043-voice-input：WAV 封装、限额、请求体、应答解码与 live.speech 门控。 */
class VoiceInputTest {
    private fun obj(t: String) = Json.parse(t) as Json.Value.Object

    @Test
    fun `wav wraps pcm with 16k mono header`() {
        val pcm = ByteArray(3200) { (it % 251).toByte() } // 100ms 静音/任意样本
        val wav = VoiceInput.wav(pcm)
        assertEquals(44 + 3200, wav.size)
        assertEquals("RIFF", String(wav, 0, 4, Charsets.US_ASCII))
        assertEquals("WAVE", String(wav, 8, 4, Charsets.US_ASCII))
        assertEquals("fmt ", String(wav, 12, 4, Charsets.US_ASCII))
        assertEquals(16, le32(wav, 16)) // fmt 长度
        assertEquals(1, le16(wav, 20)) // PCM
        assertEquals(1, le16(wav, 22)) // 单声道
        assertEquals(VoiceInput.SAMPLE_RATE, le32(wav, 24))
        assertEquals(VoiceInput.SAMPLE_RATE * 2, le32(wav, 28)) // 字节率
        assertEquals(2, le16(wav, 32)) // 块对齐
        assertEquals(16, le16(wav, 34)) // 位深
        assertEquals("data", String(wav, 36, 4, Charsets.US_ASCII))
        assertEquals(3200, le32(wav, 40))
        assertTrue(pcm.contentEquals(wav.copyOfRange(44, wav.size)))
        // 自反：头声明的时长与封入的 PCM 一致
        assertEquals(0, VoiceInput.wavSeconds(wav)) // 3200 字节 < 1 秒
        assertEquals(5, VoiceInput.wavSeconds(VoiceInput.wav(ByteArray(VoiceInput.SAMPLE_RATE * 2 * 5))))
    }

    @Test
    fun `wav seconds rejects non wav or malformed`() {
        assertNull(VoiceInput.wavSeconds(ByteArray(100)))
        assertNull(VoiceInput.wavSeconds("RIFF____WAVE____".toByteArray(Charsets.US_ASCII)))
        // 合法头后跟畸形块长（高位置位）或截断的 fmt：拒绝而非越界
        val good = VoiceInput.wav(ByteArray(VoiceInput.SAMPLE_RATE * 2))
        val badChunkLen = good.copyOf().also { le32set(it, 40, -1) }
        assertNull(VoiceInput.wavSeconds(badChunkLen))
        assertNull(VoiceInput.wavSeconds(good.copyOf(30))) // data 块中途截断
    }

    @Test
    fun `transcribe body escapes control characters`() {
        assertEquals("""{"audioBase64":"a\nb"}""", VoiceInput.transcribeBody("a\nb"))
        assertEquals("""{"audioBase64":"a\u0001b"}""", VoiceInput.transcribeBody("a\u0001b"))
    }

    @Test
    fun `pcm limit binds on duration first`() {
        // 120 秒 ≈ 3.75MiB < 8MiB：时长先达限
        assertEquals(VoiceInput.MAX_SECONDS * VoiceInput.SAMPLE_RATE * 2, VoiceInput.pcmLimit())
        assertTrue(VoiceInput.pcmLimit() + 44 <= VoiceInput.MAX_BYTES)
    }

    @Test
    fun `transcribe body carries only audio base64`() {
        assertEquals("""{"audioBase64":"AAECAwQ="}""", VoiceInput.transcribeBody("AAECAwQ="))
        // base64 不含需转义字符，但转义器对引号安全
        assertEquals("""{"audioBase64":"a\"b"}""", VoiceInput.transcribeBody("a\"b"))
    }

    @Test
    fun `text of tolerates missing or non string`() {
        assertEquals("你好", VoiceInput.textOf(obj("""{"text":"你好"}""")))
        assertNull(VoiceInput.textOf(obj("""{}""")))
        assertNull(VoiceInput.textOf(obj("""{"text":123}""")))
        assertNull(VoiceInput.textOf(null))
    }

    @Test
    fun `speech live gates on state boolean`() {
        assertTrue(VoiceInput.speechLive(obj("""{"speech":true}""")))
        assertFalse(VoiceInput.speechLive(obj("""{"speech":false}""")))
        assertFalse(VoiceInput.speechLive(obj("""{"bots":[]}"""))) // 缺键（0.3.10）
        assertFalse(VoiceInput.speechLive(obj("""{"speech":"yes"}"""))) // 非布尔
        assertFalse(VoiceInput.speechLive(null))
    }

    private fun le32(b: ByteArray, at: Int): Int =
        (b[at].toInt() and 0xff) or ((b[at + 1].toInt() and 0xff) shl 8) or
            ((b[at + 2].toInt() and 0xff) shl 16) or ((b[at + 3].toInt() and 0xff) shl 24)

    private fun le16(b: ByteArray, at: Int): Int =
        (b[at].toInt() and 0xff) or ((b[at + 1].toInt() and 0xff) shl 8)

    private fun le32set(b: ByteArray, at: Int, v: Int) {
        b[at] = (v and 0xff).toByte(); b[at + 1] = ((v ushr 8) and 0xff).toByte()
        b[at + 2] = ((v ushr 16) and 0xff).toByte(); b[at + 3] = ((v ushr 24) and 0xff).toByte()
    }
}
