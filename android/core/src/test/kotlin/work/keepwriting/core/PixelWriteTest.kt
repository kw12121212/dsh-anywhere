package work.keepwriting.core

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class PixelWriteTest {
    @Test
    fun redactedOneTimeSecretNeverLeaksInToStringAndClears() {
        val secret = RedactedOneTimeSecret("super-secret-key".toCharArray())
        assertEquals("[REDACTED]", secret.toString())
        assertEquals("super-secret-key", String(secret.peek()))
        secret.clear()
        assertTrue(secret.peek().all { it == '\u0000' })
    }

    @Test
    fun writePolicyEnforcesWithheldRetryAndReadOnlyRules() {
        assertFalse(PixelWritePolicy.isQuestionAnswerable(imWithheld = true))
        assertTrue(PixelWritePolicy.isQuestionAnswerable(imWithheld = false))
        assertEquals("pending", PixelWritePolicy.effectiveSecretStatus("resolved", answerPending = true))
        assertEquals("resolved", PixelWritePolicy.effectiveSecretStatus("resolved", answerPending = false))
        assertFalse(PixelWritePolicy.shouldAutoRetryWrite(failed = true))
        assertEquals("req-42", PixelWritePolicy.unavailableRetryRequestId("req-42", "req-orig"))
        assertEquals("req-orig", PixelWritePolicy.unavailableRetryRequestId(null, "req-orig"))
        assertFalse(PixelWritePolicy.isWriteActionAllowed(readOnlyHost = true))
        assertTrue(PixelWritePolicy.isWriteActionAllowed(readOnlyHost = false))
        val sanitized = PixelWritePolicy.sanitizeErrorText("err token=abc Bearer xyz tskey-123 /home/user/a")
        assertFalse(sanitized.contains("abc"))
        assertFalse(sanitized.contains("xyz"))
        assertFalse(sanitized.contains("tskey-123"))
        assertFalse(sanitized.contains("/home/user"))
    }

    @Test
    fun appearanceResolverIsDeterministicAndSetsMainBotOutfit() {
        val a1 = PixelAppearanceResolver.resolve("bot-1", isMainBot = true)
        val a2 = PixelAppearanceResolver.resolve("bot-1", isMainBot = true)
        assertEquals(a1, a2)
        assertEquals("main", a1.outfit)
        assertEquals("default", PixelAppearanceResolver.resolve("bot-2", isMainBot = false).outfit)
    }

    @Test
    fun homeResolverPrefersOwnSectionThenRoomFloorThenDefault() {
        assertEquals("sec-1", PixelHomeResolver.resolveHomeFloor("bot-1", "sec-1", mapOf("bot-1" to "sec-2")))
        assertEquals("sec-2", PixelHomeResolver.resolveHomeFloor("bot-1", null, mapOf("bot-1" to "sec-2")))
        assertEquals("default", PixelHomeResolver.resolveHomeFloor("bot-1", null, emptyMap()))
    }

    @Test
    fun soundSynthProducesNonEmpty8BitPcm() {
        // 【适配理由：音效事件由三类改为 Electron 的九类，脚步 / 悬停 / 点击本来就比 800 字节短；
        // 原断言「每类事件都产出非空 8-bit PCM」的意图不变，字节数在下面逐类精确锁定】
        for (kind in PixelSoundKind.values()) {
            val pcm = PixelSoundSynth.synthesize(kind)
            assertTrue(pcm.size > 0, "PCM 样本长度应 > 0: ${pcm.size}")
        }
    }

    @Test
    fun soundPatternsMatchTheElectronNineEvents() {
        assertEquals(
            listOf("STEP", "ENTER", "HOVER", "CLICK", "NOTICE", "DONE", "APPROVAL", "ERROR", "HARVEST"),
            PixelSoundKind.values().map { it.name }
        )
        assertEquals(PixelSoundKind.values().toSet(), PixelSoundSynth.SOUND_PATTERNS.keys)
        assertEquals(listOf(PixelTone(160, 40)), PixelSoundSynth.SOUND_PATTERNS[PixelSoundKind.STEP])
        assertEquals(listOf(PixelTone(392, 50), PixelTone(523, 70)), PixelSoundSynth.SOUND_PATTERNS[PixelSoundKind.ENTER])
        assertEquals(listOf(PixelTone(1175, 18)), PixelSoundSynth.SOUND_PATTERNS[PixelSoundKind.HOVER])
        assertEquals(listOf(PixelTone(880, 25)), PixelSoundSynth.SOUND_PATTERNS[PixelSoundKind.CLICK])
        assertEquals(listOf(PixelTone(523, 60), PixelTone(659, 80)), PixelSoundSynth.SOUND_PATTERNS[PixelSoundKind.NOTICE])
        assertEquals(listOf(PixelTone(523, 50), PixelTone(659, 50), PixelTone(784, 90)), PixelSoundSynth.SOUND_PATTERNS[PixelSoundKind.DONE])
        assertEquals(listOf(PixelTone(440, 70), PixelTone(587, 90)), PixelSoundSynth.SOUND_PATTERNS[PixelSoundKind.APPROVAL])
        assertEquals(listOf(PixelTone(220, 90), PixelTone(185, 120)), PixelSoundSynth.SOUND_PATTERNS[PixelSoundKind.ERROR])
        assertEquals(listOf(PixelTone(659, 55), PixelTone(880, 55), PixelTone(1175, 100)), PixelSoundSynth.SOUND_PATTERNS[PixelSoundKind.HARVEST])
    }

    @Test
    fun synthConcatenatesEachToneAsSquareWaveAndByteLengthFollowsDuration() {
        // 16kHz → 每毫秒 16 字节：字节长度 = 16 × 音序总时长（毫秒）
        val expectedBytes = mapOf(
            PixelSoundKind.STEP to 640,
            PixelSoundKind.ENTER to 1920,
            PixelSoundKind.HOVER to 288,
            PixelSoundKind.CLICK to 400,
            PixelSoundKind.NOTICE to 2240,
            PixelSoundKind.DONE to 3040,
            PixelSoundKind.APPROVAL to 2560,
            PixelSoundKind.ERROR to 3360,
            PixelSoundKind.HARVEST to 3360
        )
        assertEquals(16_000, PixelSoundSynth.SAMPLE_RATE)
        for (kind in PixelSoundKind.values()) {
            val pcm = PixelSoundSynth.synthesize(kind)
            assertEquals(expectedBytes.getValue(kind), pcm.size, kind.name)
            assertEquals(16 * PixelSoundSynth.durationMs(kind), pcm.size, kind.name)
            var at = 0
            var lows = 0
            var highs = 0
            for (tone in PixelSoundSynth.notesOf(kind)) {
                val count = 16 * tone.durationMs
                // 每个音从相位 0 起振：首样本在中心 128 的上方（128 + 28 = 156）
                assertEquals(156, pcm[at].toInt() and 0xFF, "${kind.name} 偏移 $at")
                for (i in 0 until count) {
                    val sample = pcm[at + i].toInt() and 0xFF
                    assertTrue(sample == 100 || sample == 156, "${kind.name} 偏移 ${at + i} 样本 $sample 应为方波 100 或 156")
                    if (sample == 100) lows++ else highs++
                }
                at += count
            }
            assertEquals(pcm.size, at, kind.name)
            // 方波上下两个半周都出现（不是直流）
            assertTrue(lows > 0 && highs > 0, kind.name)
        }
    }

    @Test
    fun volumeClampsToAWholePercentAndFallsBackToTheDefault() {
        assertEquals(70, PixelSoundSynth.DEFAULT_SOUND_VOLUME)
        assertEquals(70, PixelSoundSynth.clampSoundVolume(70.0))
        assertEquals(0, PixelSoundSynth.clampSoundVolume(-5.0))
        assertEquals(100, PixelSoundSynth.clampSoundVolume(150.0))
        assertEquals(0, PixelSoundSynth.clampSoundVolume(0.0))
        assertEquals(100, PixelSoundSynth.clampSoundVolume(100.0))
        assertEquals(70, PixelSoundSynth.clampSoundVolume(69.5))
        assertEquals(0, PixelSoundSynth.clampSoundVolume(-0.5))
        assertEquals(3, PixelSoundSynth.clampSoundVolume(2.5))
        assertEquals(24, PixelSoundSynth.clampSoundVolume(24.49))
        assertEquals(70, PixelSoundSynth.clampSoundVolume(Double.NaN))
        assertEquals(70, PixelSoundSynth.clampSoundVolume(Double.POSITIVE_INFINITY))
        assertEquals(70, PixelSoundSynth.clampSoundVolume(Double.NEGATIVE_INFINITY))
    }
}
