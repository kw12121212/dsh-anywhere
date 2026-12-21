package work.keepwriting.core

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import work.keepwriting.core.PixelSceneTestkit.atlasBin
import work.keepwriting.core.PixelSceneTestkit.framesWith
import work.keepwriting.core.PixelSceneTestkit.loadAtlas

/** 小人外观派生与调色板替换（对齐 Electron src/main/scene/appearance.test.ts）。 */
class PixelAppearanceTest {
    private val atlas: Atlas = loadAtlas()

    private fun appearance(capabilities: List<String>): String? = botAppearance(atlas, "id", null, capabilities, false).prop

    private fun rgb(hex: String): Rgba {
        val value = hex.substring(1, 7).toLong(16)
        return Rgba(((value shr 16) and 0xff).toInt(), ((value shr 8) and 0xff).toInt(), (value and 0xff).toInt(), 255)
    }

    @Test
    fun fnv1a32MatchesTheStandardVectors() {
        assertEquals(0x811c9dc5L, fnv1a32(""))
        assertEquals(0xe40c292cL, fnv1a32("a"))
        assertEquals(0xbf9cf968L, fnv1a32("foobar"))
    }

    @Test
    fun hashesUtf8BytesAndWrapsToUnsignedThirtyTwoBits() {
        for (id in listOf("运维", "agent-\uD83D\uDE80", "session-bot-".repeat(40))) {
            val hash = fnv1a32(id)
            assertTrue(hash in 0..0xFFFFFFFFL, id)
        }
        // 同一字符重复三次的哈希不等于只算一次：多字节逐字节参与。
        assertNotEquals(fnv1a32("中"), fnv1a32("中中中"))
        // 孤立代理项按 U+FFFD 的 UTF-8 字节参与（与 JS TextEncoder 一致）
        assertEquals(fnv1a32("\uFFFD"), fnv1a32("\uD800"))
    }

    @Test
    fun mainBotAlwaysGetsTheRegisteredOutfitAndProp() {
        assertEquals("main", botAppearance(atlas, "session-bot-main-1", null, emptyList(), true).outfit)
        assertEquals("book", botAppearance(atlas, "session-bot-main-2", null, emptyList(), true).prop)
        val appearance = botAppearance(atlas, "id", "运维", listOf("code"), true)
        assertEquals(listOf("main", "book"), listOf(appearance.outfit, appearance.prop))
    }

    @Test
    fun outfitFollowsRoleKeywordsAndFallsBack() {
        assertEquals("vest", botAppearance(atlas, "id", "财务", emptyList(), false).outfit)
        assertEquals("vest", botAppearance(atlas, "id", "finance", emptyList(), false).outfit)
        assertEquals("hat", botAppearance(atlas, "id", "运维", emptyList(), false).outfit)
        assertEquals("hat", botAppearance(atlas, "id", "devops", emptyList(), false).outfit)
        assertEquals("default", botAppearance(atlas, "id", "分析师", emptyList(), false).outfit)
        assertEquals(atlas.derivation.outfit.fallback, botAppearance(atlas, "id", null, emptyList(), false).outfit)
    }

    @Test
    fun propFollowsCapabilityKeywordsInRuleOrder() {
        assertEquals("keyboard", appearance(listOf("code")))
        assertEquals("book", appearance(listOf("docs")))
        assertEquals("wrench", appearance(listOf("deploy")))
        assertEquals("clipboard", appearance(listOf("plan")))
        assertEquals("keyboard", appearance(listOf("code", "docs")))
        assertEquals(null, appearance(listOf("nothing-matches")))
        assertEquals(null, appearance(emptyList()))
    }

    @Test
    fun hairSkinAndBodyDependOnlyOnTheId() {
        val first = botAppearance(atlas, "same-id", "运维", listOf("code"), false)
        val second = botAppearance(atlas, "same-id", null, emptyList(), true)
        assertEquals(listOf(first.hair, first.skin, first.body), listOf(second.hair, second.skin, second.body))
        for (id in listOf("session-bot-a", "agent-x", "x")) {
            val appearance = botAppearance(atlas, id, null, emptyList(), false)
            assertTrue(appearance.hair in atlas.derivation.dimensions.getValue("hair").variants, id)
            assertTrue(appearance.skin in atlas.derivation.dimensions.getValue("skin").variants, id)
            assertTrue(appearance.body in atlas.derivation.dimensions.getValue("body").variants, id)
        }
    }

    @Test
    fun differentIdsSpreadAcrossEveryVariant() {
        val ids = (0 until 32).map { "bot-$it" }
        val looks = ids.map { botAppearance(atlas, it, null, emptyList(), false) }
        assertEquals(atlas.derivation.dimensions.getValue("hair").variants.toSet(), looks.map { it.hair }.toSet())
        assertEquals(atlas.derivation.dimensions.getValue("skin").variants.toSet(), looks.map { it.skin }.toSet())
        assertEquals(atlas.derivation.dimensions.getValue("body").variants.toSet(), looks.map { it.body }.toSet())
    }

    @Test
    fun avatarAppearanceIsStableWithTheFixedOutfit() {
        val first = avatarAppearance(atlas, "pixel-avatar")
        assertEquals(first, avatarAppearance(atlas, "pixel-avatar"))
        assertEquals("main", first.outfit)
        assertEquals(null, first.prop)
        val seeds = listOf("pixel-avatar", "a", "b", "c", "d", "e", "f", "g", "h")
        val looks = seeds.map { avatarAppearance(atlas, it) }
        assertTrue(looks.map { "${it.hair}/${it.skin}/${it.body}" }.toSet().size > 1)
        assertTrue(looks.map { it.hair }.toSet().size > 1)
        for (look in looks) assertTrue(look.hair in atlas.derivation.dimensions.getValue("hair").variants, look.hair)
        // 化身的维度派生与同输入的 Bot 一致（走同一套哈希位段）
        val avatar = avatarAppearance(atlas, "seed-7")
        val bot = botAppearance(atlas, "seed-7", "财务", listOf("code"), false)
        assertEquals(PixelAppearance(bot.hair, bot.skin, bot.body, "main", null), avatar)
    }

    @Test
    fun agentAppearanceUsesTheFallbackOutfitAndNeverTheMainBotLook() {
        val appearance = agentAppearance(atlas, "agent-dsh")
        val sameId = botAppearance(atlas, "agent-dsh", null, emptyList(), false)
        assertEquals(listOf(sameId.hair, sameId.skin, sameId.body), listOf(appearance.hair, appearance.skin, appearance.body))
        assertEquals(atlas.derivation.outfit.fallback, appearance.outfit)
        assertEquals(null, appearance.prop)
        assertEquals("main", botAppearance(atlas, "session-bot-main-1", null, emptyList(), true).outfit)
        assertEquals(atlas.derivation.outfit.fallback, agentAppearance(atlas, "session-bot-main-1").outfit)
        assertEquals(null, agentAppearance(atlas, "session-bot-main-1").prop)
    }

    @Test
    fun mainColorRampNameFallsBackToTheDefault() {
        assertEquals("deepseek", mainColorRampName(atlas.ramps, "deepseek"))
        assertEquals(atlas.ramps.defaultMainColor, mainColorRampName(atlas.ramps, "not-a-ramp"))
        assertEquals(atlas.ramps.defaultMainColor, mainColorRampName(atlas.ramps, null))
        assertEquals(atlas.ramps.defaultMainColor, mainColorRampName(atlas.ramps, "constructor"))
    }

    @Test
    fun paletteForReplacesOnlyTheReservedSlots() {
        val appearance = PixelAppearance(hair = "a", skin = "dark", body = "narrow", outfit = "default", prop = null)
        fun slot(name: String): Int = atlas.ramps.reservedSlots.getValue(name)
        val before = atlas.palette.map { it.rgba }
        val colors = paletteFor(atlas, appearance, "deepseek")
        assertEquals(atlas.palette.size, colors.size)
        val skin = atlas.ramps.skinRamps.getValue("dark")
        val main = atlas.ramps.mainColorRamps.getValue("deepseek")
        assertEquals(rgb(skin.base), colors[slot("skin.base")])
        assertEquals(rgb(skin.shade), colors[slot("skin.shade")])
        assertEquals(rgb(main.base), colors[slot("main.base")])
        assertEquals(rgb(main.shade), colors[slot("main.shade")])
        assertEquals(rgb(main.light), colors[slot("main.light")])
        val replaced = setOf("skin.base", "skin.shade", "main.base", "main.shade", "main.light").map(::slot)
        for (index in colors.indices) if (index !in replaced) assertEquals(atlas.palette[index].rgba, colors[index], "$index")
        // 每次替换都返回新数组，帧清单的调色板不被改动。
        assertEquals(before, atlas.palette.map { it.rgba })
        assertNotEquals(atlas.palette[slot("skin.base")].rgba, colors[slot("skin.base")])
    }

    @Test
    fun unknownRampAndUnregisteredSkinLeaveThoseSlotsAlone() {
        val colors = paletteFor(atlas, PixelAppearance("a", "not-a-skin", "narrow", "default", null), "not-a-ramp")
        val main = atlas.ramps.mainColorRamps.getValue(atlas.ramps.defaultMainColor)
        assertEquals(rgb(main.base), colors[atlas.ramps.reservedSlots.getValue("main.base")])
        assertEquals(atlas.palette[atlas.ramps.reservedSlots.getValue("skin.base")].rgba, colors[atlas.ramps.reservedSlots.getValue("skin.base")])
    }

    @Test
    fun badHexColorOrOutOfRangeReservedSlotThrows() {
        val appearance = PixelAppearance("a", "dark", "narrow", "default", null)
        @Suppress("UNCHECKED_CAST")
        val badRamp = parseAtlas(
            framesWith { copy ->
                val ramps = copy["ramps"] as MutableMap<String, Any?>
                val mainColorRamps = ramps["mainColorRamps"] as MutableMap<String, Any?>
                val red = mainColorRamps["red"] as MutableMap<String, Any?>
                ramps["mainColorRamps"] = mainColorRamps.toMutableMap().apply { put("red", red.toMutableMap().apply { put("base", "not-a-color") }) }
                ramps["defaultMainColor"] = "red"
            },
            atlasBin()
        )
        val hexError = assertThrows(AtlasError::class.java) { paletteFor(badRamp, appearance, "red") }
        assertTrue(hexError.message?.contains("井号") == true, hexError.message)
        @Suppress("UNCHECKED_CAST")
        val badSlot = parseAtlas(
            framesWith { copy ->
                val ramps = copy["ramps"] as MutableMap<String, Any?>
                val reserved = ramps["reservedSlots"] as MutableMap<String, Any?>
                ramps["reservedSlots"] = reserved.toMutableMap().apply { put("main.base", atlas.palette.size) }
            },
            atlasBin()
        )
        val slotError = assertThrows(AtlasError::class.java) { paletteFor(badSlot, appearance, "deepseek") }
        assertTrue(slotError.message?.contains("调色板范围") == true, slotError.message)
    }
}
