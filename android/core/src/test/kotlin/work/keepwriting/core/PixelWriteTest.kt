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
    fun appearanceIsDeterministicAndMainBotGetsTheRegisteredOutfit() {
        // 【适配理由：旧 PixelAppearanceResolver 的简化派生被帧清单 character.derivation 派生（PixelAppearance.botAppearance）取代；
        //   同 id 两次派生逐项相同、主 Bot 得到专属造型的意图不变】
        val atlas = PixelSceneTestkit.loadAtlas()
        val a1 = botAppearance(atlas, "bot-1", null, emptyList(), isMainBot = true)
        val a2 = botAppearance(atlas, "bot-1", null, emptyList(), isMainBot = true)
        assertEquals(a1, a2)
        assertEquals(atlas.derivation.mainBot.outfit, a1.outfit)
        assertEquals(atlas.derivation.mainBot.prop, a1.prop)
        assertEquals(atlas.derivation.outfit.fallback, botAppearance(atlas, "bot-2", null, emptyList(), isMainBot = false).outfit)
    }

    @Test
    fun homeResolutionHitsOwnSectionRoomThenRoomFloorThenOpenFloor() {
        // 【适配理由：旧 PixelHomeResolver 的简化回退被场景模型的家判定（model-home-resolution 三步）取代，改测 buildSceneModel；
        //   优先自己分组上的房间、其次房间所在楼层、最后开放工位区的意图不变】
        val spec = PixelSceneTestkit.loadSceneSpec()
        val openFloorId = spec.string("model", "model-floors-from-sections", "openFloorId")
        fun modelWith(roomSection: String?, members: List<String>): SceneModel = buildSceneModel(
            spec,
            PixelSceneTestkit.jsonObj(
                "sections" to listOf(PixelSceneTestkit.jsonObj("id" to "sec-1"), PixelSceneTestkit.jsonObj("id" to "sec-2")),
                "bots" to listOf(PixelSceneTestkit.jsonObj("id" to "bot-1", "sectionId" to "sec-1")),
                "rooms" to listOf(PixelSceneTestkit.jsonObj("id" to "room-1", "sectionId" to roomSection, "members" to members))
            )
        )
        assertEquals(SceneHome("bot-1", "sec-1", "room-1", 1), modelWith("sec-1", listOf("bot-1")).homeOf["bot-1"])
        assertEquals(SceneHome("bot-1", "sec-2", "room-1", 2), modelWith("sec-2", listOf("bot-1")).homeOf["bot-1"])
        // 房间没有分组时归开放工位区：第二步落到房间实际所在的楼层
        assertEquals(SceneHome("bot-1", openFloorId, "room-1", 2), modelWith(null, listOf("bot-1")).homeOf["bot-1"])
        assertEquals(SceneHome("bot-1", openFloorId, null, 3), modelWith("sec-2", emptyList()).homeOf["bot-1"])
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
