package work.keepwriting.dshanywhere

import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import androidx.compose.ui.hapticfeedback.HapticFeedback
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import work.keepwriting.core.PixelSoundKind
import work.keepwriting.core.PixelSoundSynth

/**
 * 像素办公室 8-bit 合成音效与触感反馈播放器（零外部音频资产，遵守静音开关）。
 */
object PixelSoundPlayer {
    /** foreground 为 false（界面已退到后台）时不发声，触感照常。
     */
    fun play(kind: PixelSoundKind, muted: Boolean, haptics: HapticFeedback? = null, foreground: Boolean = true) {
        // 触感：待处理与异常用长按，其余事件（含预留的 HARVEST）轻触
        when (kind) {
            PixelSoundKind.APPROVAL, PixelSoundKind.ERROR ->
                haptics?.performHapticFeedback(HapticFeedbackType.LongPress)
            else ->
                haptics?.performHapticFeedback(HapticFeedbackType.TextHandleMove)
        }
        // 静音或后台不发声
        if (muted || !foreground) return
        val pcm = PixelSoundSynth.synthesize(kind)
        runCatching {
            val track = AudioTrack.Builder()
                .setAudioAttributes(
                    AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_ASSISTANCE_SONIFICATION)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .build()
                )
                .setAudioFormat(
                    AudioFormat.Builder()
                        .setEncoding(AudioFormat.ENCODING_PCM_8BIT)
                        .setSampleRate(PixelSoundSynth.SAMPLE_RATE)
                        .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                        .build()
                )
                .setBufferSizeInBytes(pcm.size)
                .setTransferMode(AudioTrack.MODE_STATIC)
                .build()
            track.write(pcm, 0, pcm.size)
            track.play()
        }
    }
}
