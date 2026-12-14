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
        for (kind in PixelSoundKind.values()) {
            val pcm = PixelSoundSynth.synthesize(kind)
            assertTrue(pcm.size >= 800, "PCM 样本长度应 >= 800: ${pcm.size}")
        }
    }
}
