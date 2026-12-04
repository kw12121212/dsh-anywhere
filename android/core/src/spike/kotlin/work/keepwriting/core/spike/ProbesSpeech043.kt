package work.keepwriting.core.spike

import work.keepwriting.core.Json
import java.util.Base64

/**
 * 0.4.3 语音听写探针组（dsbot043-voice-input）：只读登记 live 视图 speech 键与
 * speech-catalog（READS）应答形态；speech-transcribe 只取错误形态（空 audioBase64 →
 * 服务端校验先于一切写入）与一次最小真实转写（1 秒静音 WAV）的应答键集——转写是
 * 无团队写入的服务调用，等同只读面。音频内容与转写文本不落日志（只记键集与长度）。
 * speech-prepare/cancel/configure 不探测（无手机消费面；configure 会改宿主配置）。
 */
internal class ProbesSpeech043(
    private val post: (endpoint: String, payload: String) -> SpikeHttp.Response,
) {
    fun run(stateVal: Json.Value?) {
        liveSpeech(stateVal)
        catalog()
        emptyAudio()
        realTranscribe()
    }

    /** 只读检视 state 应答里的 live.speech 键（channel.js live() 随全量/增量一并下发）。 */
    private fun liveSpeech(stateVal: Json.Value?) {
        val state = stateVal as? Json.Value.Object ?: run {
            info("ov043-live-speech", "跳过：state 不可用")
            return
        }
        val speech = state.members["speech"]
        val line = when (speech) {
            is Json.Value.BoolValue -> "speech=${speech.value}"
            null -> "speech 键缺失（宿主无 Voice Input 服务或上游不下发）"
            else -> "speech 非布尔：${speech::class.simpleName}"
        }
        pass("ov043-live-speech", "state 应答 $line")
    }

    /** 只读登记 speech-catalog {}（READS）应答：顶层键与形态（内容值脱敏不落日志）。 */
    private fun catalog() {
        val res = try {
            post("speech-catalog", "{}")
        } catch (e: Exception) {
            fail("ov043-catalog", "请求异常 ${e.javaClass.simpleName}")
            return
        }
        val root = Json.parse(res.bodyText()) as? Json.Value.Object
        val ok = (root?.members?.get("ok") as? Json.Value.BoolValue)?.value
        val err = root?.members?.get("error") as? Json.Value.Object
        if (ok != true) {
            info(
                "ov043-catalog",
                "speech-catalog 不可用：HTTP ${res.status} ok=$ok error.code=${(err?.members?.get("code") as? Json.Value.StringValue)?.value} " +
                    "message=${(err?.members?.get("message") as? Json.Value.StringValue)?.value}",
            )
            return
        }
        val value = root?.members?.get("value")
        val shape = when (value) {
            is Json.Value.Object -> value.members.entries.joinToString(",") { (k, v) ->
                "$k:" + when (v) {
                    is Json.Value.Array -> "list(${v.items.size})"
                    is Json.Value.BoolValue -> "bool"
                    is Json.Value.Object -> "object"
                    else -> "scalar"
                }
            }
            else -> value?.let { it::class.simpleName } ?: "null"
        }
        pass("ov043-catalog", "speech-catalog {} → ok 顶层键形态=[$shape]")
    }

    /** 错误形态：空 audioBase64 → channel.js 服务端校验先于转写调用，无副作用。 */
    private fun emptyAudio() {
        val res = try {
            post("speech-transcribe", "{}")
        } catch (e: Exception) {
            fail("ov043-empty", "请求异常 ${e.javaClass.simpleName}")
            return
        }
        val root = Json.parse(res.bodyText()) as? Json.Value.Object
        val err = root?.members?.get("error") as? Json.Value.Object
        val ok = (root?.members?.get("ok") as? Json.Value.BoolValue)?.value
        val line = "POST speech-transcribe {} → HTTP ${res.status} ok=$ok " +
            "error.code=${(err?.members?.get("code") as? Json.Value.StringValue)?.value} " +
            "message=${(err?.members?.get("message") as? Json.Value.StringValue)?.value}"
        if (ok == true) fail("ov043-empty", "空参意外成功：$line") else info("ov043-empty", line)
    }

    /** 一次最小真实转写（1 秒静音 16kHz 单声道 16-bit WAV）：登记应答键集与 text 长度。 */
    private fun realTranscribe() {
        val wav = silenceWav(seconds = 1)
        val audioBase64 = Base64.getEncoder().encodeToString(wav)
        val res = try {
            post("speech-transcribe", "{\"audioBase64\":\"$audioBase64\"}")
        } catch (e: Exception) {
            fail("ov043-transcribe", "请求异常 ${e.javaClass.simpleName}")
            return
        }
        val root = Json.parse(res.bodyText()) as? Json.Value.Object
        val ok = (root?.members?.get("ok") as? Json.Value.BoolValue)?.value
        val err = root?.members?.get("error") as? Json.Value.Object
        if (ok != true) {
            info(
                "ov043-transcribe",
                "真实转写被拒（宿主可能无 speechController）：HTTP ${res.status} " +
                    "error.code=${(err?.members?.get("code") as? Json.Value.StringValue)?.value} " +
                    "message=${(err?.members?.get("message") as? Json.Value.StringValue)?.value}",
            )
            return
        }
        val value = root?.members?.get("value") as? Json.Value.Object
        val keys = value?.members?.keys?.sorted()?.joinToString(",")
        val textLen = (value?.members?.get("text") as? Json.Value.StringValue)?.value?.length
        // 只记键集与 text 长度；转写文本与音频内容不落日志
        pass("ov043-transcribe", "speech-transcribe 1s 静音 WAV → ok 键集=[$keys] text 长度=$textLen")
    }

    /** 16kHz 单声道 16-bit PCM 静音 WAV（RIFF 头 44 字节 + 32000 字节/秒）。 */
    private fun silenceWav(seconds: Int): ByteArray {
        val sampleRate = 16000
        val dataBytes = seconds * sampleRate * 2
        val out = ByteArray(44 + dataBytes)
        fun le32(at: Int, v: Int) { out[at] = (v and 0xff).toByte(); out[at + 1] = ((v ushr 8) and 0xff).toByte(); out[at + 2] = ((v ushr 16) and 0xff).toByte(); out[at + 3] = ((v ushr 24) and 0xff).toByte() }
        fun le16(at: Int, v: Int) { out[at] = (v and 0xff).toByte(); out[at + 1] = ((v ushr 8) and 0xff).toByte() }
        out[0] = 'R'.code.toByte(); out[1] = 'I'.code.toByte(); out[2] = 'F'.code.toByte(); out[3] = 'F'.code.toByte()
        le32(4, 36 + dataBytes)
        out[8] = 'W'.code.toByte(); out[9] = 'A'.code.toByte(); out[10] = 'V'.code.toByte(); out[11] = 'E'.code.toByte()
        out[12] = 'f'.code.toByte(); out[13] = 'm'.code.toByte(); out[14] = 't'.code.toByte(); out[15] = ' '.code.toByte()
        le32(16, 16); le16(20, 1); le16(22, 1)
        le32(24, sampleRate); le32(28, sampleRate * 2)
        le16(32, 2); le16(34, 16)
        out[36] = 'd'.code.toByte(); out[37] = 'a'.code.toByte(); out[38] = 't'.code.toByte(); out[39] = 'a'.code.toByte()
        le32(40, dataBytes)
        return out
    }
}
