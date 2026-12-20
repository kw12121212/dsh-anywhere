package work.keepwriting.core

import kotlin.math.PI
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin

/**
 * Android 像素办公室写操作、密钥保护、外观派生、跨层归属与 8-bit 音效纯 JVM 逻辑
 * （严格零 android.* 与零 javax.imageio 依赖）。
 */
class RedactedOneTimeSecret(raw: CharArray) {
    private val buf: CharArray = raw.copyOf()

    fun peek(): CharArray = buf.copyOf()

    fun clear() {
        buf.fill('\u0000')
    }

    override fun toString(): String = "[REDACTED]"
}

object PixelWritePolicy {
    /** 0.4.7 提问卡带 imWithheld 时按 withheld 呈现，隐藏作答控件。 */
    fun isQuestionAnswerable(imWithheld: Boolean): Boolean = !imWithheld

    /** 0.4.7 secretRequests answerPending 为 true 时 status 改写为 pending。 */
    fun effectiveSecretStatus(rawStatus: String?, answerPending: Boolean): String =
        if (answerPending) "pending" else (rawStatus?.takeIf { it.isNotBlank() } ?: "pending")

    /** 写操作/审批/管控失败永不自动重试。 */
    fun shouldAutoRetryWrite(failed: Boolean): Boolean = false

    /** bot/unavailable 返回 details.requestId 时按同 id 幂等重试。 */
    fun unavailableRetryRequestId(detailsRequestId: String?, originalRequestId: String): String {
        val candidate = detailsRequestId?.trim().takeIf { !it.isNullOrEmpty() } ?: originalRequestId.trim()
        require(candidate.isNotEmpty()) { "requestId 不能为空" }
        return candidate
    }

    /** 只读宿主禁用所有写操作入口。 */
    fun isWriteActionAllowed(readOnlyHost: Boolean): Boolean = !readOnlyHost

    /** 错误提示脱敏：清除 token / Bearer / tskey / 本地绝对路径。 */
    fun sanitizeErrorText(raw: String): String = raw
        .replace(Regex("token=[^&\\s]+"), "token=[REDACTED]")
        .replace(Regex("Bearer\\s+[^\\s]+"), "Bearer [REDACTED]")
        .replace(Regex("tskey-[A-Za-z0-9\\-_]+"), "[REDACTED]")
        .replace(Regex("/home/[^\\s]+"), "[PATH]")
}

data class PixelAppearance(
    val body: String,
    val hair: String,
    val outfit: String
)

/**
 * 对齐 Electron model-agent-appearance 与 main-bot-outfit：
 * 使用确定性 FNV-1a 32-bit 哈希（不依赖 JVM String.hashCode），主 Bot 固定 outfit="main"。
 */
object PixelAppearanceResolver {
    private val BODIES = arrayOf("narrow", "wide")
    private val HAIRS = arrayOf("a", "b", "c")

    private fun fnv1a32(input: String): Long {
        var h = 0x811c9dc5L
        for (b in input.toByteArray(Charsets.UTF_8)) {
            h = h xor (b.toInt() and 0xFF).toLong()
            h = (h * 0x01000193L) and 0xFFFFFFFFL
        }
        return h
    }

    fun resolve(botId: String, isMainBot: Boolean): PixelAppearance {
        val h = fnv1a32(botId)
        val body = BODIES[(h % BODIES.size).toInt()]
        val hair = HAIRS[((h ushr 8) % HAIRS.size).toInt()]
        val outfit = if (isMainBot) "main" else "default"
        return PixelAppearance(body = body, hair = hair, outfit = outfit)
    }
}

/**
 * 跨层成员归属（home-resolution）：
 * 优先取成员自身所在楼层 sectionId；若缺失则取其所属首个群的楼层；否则回退 "default"。
 */
object PixelHomeResolver {
    fun resolveHomeFloor(
        botId: String,
        botSectionId: String?,
        roomFloorByMember: Map<String, String>
    ): String {
        if (!botSectionId.isNullOrBlank()) return botSectionId
        val fromRoom = roomFloorByMember[botId]
        if (!fromRoom.isNullOrBlank()) return fromRoom
        return "default"
    }
}

/**
 * 音效事件（对齐 Electron sound.ts 的九类）：STEP 走动、ENTER 进入、HOVER 悬停（触屏不接）、CLICK 点击、
 * NOTICE 应用内提醒、DONE 完成、APPROVAL 待处理、ERROR 异常、HARVEST 农场收获（预留给农场变更）。
 */
enum class PixelSoundKind {
    STEP,
    ENTER,
    HOVER,
    CLICK,
    NOTICE,
    DONE,
    APPROVAL,
    ERROR,
    HARVEST
}

/** 一个音：频率（Hz）与时长（毫秒）。 */
data class PixelTone(val freqHz: Int, val durationMs: Int)

/**
 * 纯 JVM 8-bit 16kHz PCM 方波音效合成器（零外部音频资产）：按音序依次拼接各音的 PCM。
 */
object PixelSoundSynth {
    const val SAMPLE_RATE = 16_000

    /** 默认音量（0–100 的整数）。 */
    const val DEFAULT_SOUND_VOLUME = 70

    /** 事件到 8-bit 音序的确定性映射（与 Electron sound.ts 的 SOUND_PATTERNS 逐音相同）。 */
    val SOUND_PATTERNS: Map<PixelSoundKind, List<PixelTone>> = mapOf(
        // 短促低频脚步
        PixelSoundKind.STEP to listOf(PixelTone(freqHz = 160, durationMs = 40)),
        // 上行进入房间
        PixelSoundKind.ENTER to listOf(PixelTone(freqHz = 392, durationMs = 50), PixelTone(freqHz = 523, durationMs = 70)),
        // 高频轻悬停
        PixelSoundKind.HOVER to listOf(PixelTone(freqHz = 1175, durationMs = 18)),
        PixelSoundKind.CLICK to listOf(PixelTone(freqHz = 880, durationMs = 25)),
        PixelSoundKind.NOTICE to listOf(PixelTone(freqHz = 523, durationMs = 60), PixelTone(freqHz = 659, durationMs = 80)),
        PixelSoundKind.DONE to listOf(
            PixelTone(freqHz = 523, durationMs = 50),
            PixelTone(freqHz = 659, durationMs = 50),
            PixelTone(freqHz = 784, durationMs = 90)
        ),
        PixelSoundKind.APPROVAL to listOf(PixelTone(freqHz = 440, durationMs = 70), PixelTone(freqHz = 587, durationMs = 90)),
        PixelSoundKind.ERROR to listOf(PixelTone(freqHz = 220, durationMs = 90), PixelTone(freqHz = 185, durationMs = 120)),
        // 农场收获：固定 3 音、比 done 更高更短促的亮丽上行
        PixelSoundKind.HARVEST to listOf(
            PixelTone(freqHz = 659, durationMs = 55),
            PixelTone(freqHz = 880, durationMs = 55),
            PixelTone(freqHz = 1175, durationMs = 100)
        )
    )

    /** 某事件的音序。 */
    fun notesOf(kind: PixelSoundKind): List<PixelTone> = SOUND_PATTERNS.getValue(kind)

    /** 某事件音序的总时长（毫秒）。 */
    fun durationMs(kind: PixelSoundKind): Int = notesOf(kind).sumOf { it.durationMs }

    /** 把任意数值收成 0–100 的整数音量（NaN/Infinity 回退默认 70）。 */
    fun clampSoundVolume(value: Double): Int {
        if (!value.isFinite()) return DEFAULT_SOUND_VOLUME
        return min(100, max(0, java.lang.Math.round(value).toInt()))
    }

    /** 合成某事件的 PCM：每个音各自从相位 0 起振，按音序依次拼接；16kHz、8-bit 无符号、中心 128、幅度 ±28。 */
    fun synthesize(kind: PixelSoundKind): ByteArray {
        val out = ByteArray(SAMPLE_RATE / 1000 * durationMs(kind))
        var at = 0
        for (tone in notesOf(kind)) {
            val count = SAMPLE_RATE * tone.durationMs / 1000
            for (i in 0 until count) {
                val t = i.toDouble() / SAMPLE_RATE
                val wave = if (sin(2.0 * PI * tone.freqHz * t) >= 0.0) 1 else -1
                // 8-bit unsigned PCM centered at 128, modest amplitude ±28
                out[at] = (128 + wave * 28).toByte()
                at++
            }
        }
        return out
    }
}
