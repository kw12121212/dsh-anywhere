package work.keepwriting.core

/**
 * 语音听写纯逻辑（dsbot043-voice-input）：录音 PCM 封装 WAV（16kHz 单声道 16-bit）、
 * 时长/字节限额（上游 deepseek-asr 以 WAV 头算时长限 120 秒、8MiB 限字节，
 * deepseek-services.js:284-320；16kHz 单声道 16-bit 约 32KiB/s，时长先达限）、
 * speech-transcribe 请求体与应答解码、live 视图 speech 布尔门控
 * （channel.js live() 随 state 应答下发，本机实测见 FINDINGS §60）。
 * 音频内容只在内存与请求体中流转，不落日志（调用方约束）。
 */
object VoiceInput {
    const val SAMPLE_RATE = 16000
    const val MAX_SECONDS = 120
    const val MAX_BYTES = 8 * 1024 * 1024

    /** 长耗时端点（近 120 秒录音的转写推理可超普通读超时，同 deepseek-synthesize 的 300 秒先例）。 */
    val SLOW_ENDPOINTS: Set<String> = setOf("speech-transcribe")

    /** PCM 字节数上限：120 秒（时长先达限）与 8MiB 减 WAV 头的较小者。 */
    fun pcmLimit(): Int = minOf(MAX_SECONDS * SAMPLE_RATE * 2, MAX_BYTES - 44)

    /** PCM 封装 WAV（RIFF 44 字节头 + data；16-bit PCM 单声道，采样率 [SAMPLE_RATE]）。 */
    fun wav(pcm: ByteArray): ByteArray {
        val out = ByteArray(44 + pcm.size)
        fun le32(at: Int, v: Int) {
            out[at] = (v and 0xff).toByte(); out[at + 1] = ((v ushr 8) and 0xff).toByte()
            out[at + 2] = ((v ushr 16) and 0xff).toByte(); out[at + 3] = ((v ushr 24) and 0xff).toByte()
        }
        fun le16(at: Int, v: Int) {
            out[at] = (v and 0xff).toByte(); out[at + 1] = ((v ushr 8) and 0xff).toByte()
        }
        out[0] = 'R'.code.toByte(); out[1] = 'I'.code.toByte(); out[2] = 'F'.code.toByte(); out[3] = 'F'.code.toByte()
        le32(4, 36 + pcm.size)
        out[8] = 'W'.code.toByte(); out[9] = 'A'.code.toByte(); out[10] = 'V'.code.toByte(); out[11] = 'E'.code.toByte()
        out[12] = 'f'.code.toByte(); out[13] = 'm'.code.toByte(); out[14] = 't'.code.toByte(); out[15] = ' '.code.toByte()
        le32(16, 16); le16(20, 1); le16(22, 1)
        le32(24, SAMPLE_RATE); le32(28, SAMPLE_RATE * 2)
        le16(32, 2); le16(34, 16)
        out[36] = 'd'.code.toByte(); out[37] = 'a'.code.toByte(); out[38] = 't'.code.toByte(); out[39] = 'a'.code.toByte()
        le32(40, pcm.size)
        pcm.copyInto(out, 44)
        return out
    }

    /** WAV 头声明的时长（秒）：非 WAV 或头不完整返回 null（上游 wavSeconds 同规则）。 */
    fun wavSeconds(audio: ByteArray): Int? {
        if (audio.size < 44 || String(audio, 0, 4, Charsets.US_ASCII) != "RIFF" ||
            String(audio, 8, 4, Charsets.US_ASCII) != "WAVE"
        ) return null
        var at = 12
        var rate = 0
        var channels = 0
        var dataBytes = -1
        while (at + 8 <= audio.size) {
            val id = String(audio, at, 4, Charsets.US_ASCII)
            val size = le32At(audio, at + 4)
            if (size < 0) return null // 高位置位的块长按无符号超出 Int：视为畸形头
            if (id == "fmt " && size >= 16) {
                if (at + 24 > audio.size) return null
                if (le16At(audio, at + 8) != 1 || le16At(audio, at + 22) != 16) return null
                channels = le16At(audio, at + 10); rate = le32At(audio, at + 12)
            }
            if (id == "data") dataBytes = minOf(size, audio.size - at - 8)
            at += 8 + size + (size % 2)
        }
        if (rate <= 0 || channels <= 0 || dataBytes < 0) return null
        return dataBytes / (2 * channels) / rate
    }

    /** speech-transcribe 请求体：只带 audioBase64（providerId/language 省略走服务端默认）。 */
    fun transcribeBody(audioBase64: String): String = "{\"audioBase64\":\"" + escape(audioBase64) + "\"}"

    /** 转写应答的 text（缺键或非字符串为 null；空白原样返回由调用方决定取舍）。 */
    fun textOf(value: Json.Value?): String? =
        ((value as? Json.Value.Object)?.members?.get("text") as? Json.Value.StringValue)?.value

    /** live 视图 speech 门控（state 应答顶层布尔；缺键或非布尔视为不可用）。 */
    fun speechLive(state: Json.Value.Object?): Boolean =
        (state?.members?.get("speech") as? Json.Value.BoolValue)?.value ?: false

    private fun escape(s: String): String = buildString(s.length) {
        for (c in s) when (c) {
            '\\' -> append("\\\\")
            '"' -> append("\\\"")
            '\n' -> append("\\n")
            '\r' -> append("\\r")
            '\t' -> append("\\t")
            else -> if (c < ' ') append("\\u%04x".format(c.code)) else append(c)
        }
    }

    private fun le32At(b: ByteArray, at: Int): Int =
        (b[at].toInt() and 0xff) or ((b[at + 1].toInt() and 0xff) shl 8) or
            ((b[at + 2].toInt() and 0xff) shl 16) or ((b[at + 3].toInt() and 0xff) shl 24)

    private fun le16At(b: ByteArray, at: Int): Int =
        (b[at].toInt() and 0xff) or ((b[at + 1].toInt() and 0xff) shl 8)
}
