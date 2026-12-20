package work.keepwriting.core

import org.junit.jupiter.api.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

class DesignTokensTest {
    private fun loadRoot(): Json.Value.Object {
        val res = DesignTokensTest::class.java.getResource("/design/tokens.json")
        assertNotNull(res, "缺少共享品牌设计令牌 testdata/design/tokens.json")
        val parsed = Json.parse(res.readText(Charsets.UTF_8)) as? Json.Value.Object
        assertNotNull(parsed, "tokens.json 顶层必须是 JSON 对象")
        return parsed
    }

    private fun Json.Value.Object.obj(key: String): Json.Value.Object {
        val v = members[key] as? Json.Value.Object
        assertNotNull(v, "缺少对象字段 $key")
        return v
    }

    private fun Json.Value.Object.str(key: String): String {
        val v = (members[key] as? Json.Value.StringValue)?.value
        assertNotNull(v, "缺少字符串字段 $key")
        return v
    }

    private fun Json.Value.Object.intVal(key: String): Int {
        val raw = (members[key] as? Json.Value.NumberValue)?.raw
        assertNotNull(raw, "缺少整数字段 $key")
        return raw.toInt()
    }

    private fun parsePalette(o: Json.Value.Object) = DesignTokens.ThemePaletteHex(
        bg = o.str("bg"),
        bubble = o.str("bubble"),
        card = o.str("card"),
        text = o.str("text"),
        user = o.str("user"),
        userText = o.str("userText"),
        accent = o.str("accent"),
    )

    @Test
    fun `tokens json matches DesignTokens and TeamPrefs constants`() {
        val root = loadRoot()
        assertEquals(DesignTokens.SCHEMA_VERSION, root.intVal("schemaVersion"))

        // 1. themes 逐项一致且与 TeamPrefs.palette 一致
        val themesObj = root.obj("themes")
        assertEquals(DesignTokens.THEMES.keys, themesObj.members.keys)
        assertEquals(TeamPrefs.THEME_IDS.toSet(), themesObj.members.keys)
        for ((id, token) in DesignTokens.THEMES) {
            val t = themesObj.obj(id)
            assertEquals(token.label, t.str("label"))
            assertEquals(token.label, TeamPrefs.themeLabel(id))
            assertEquals(token.light, parsePalette(t.obj("light")))
            assertEquals(token.dark, parsePalette(t.obj("dark")))

            val prefs = TeamPrefs.DEFAULT.copy(theme = id, accent = null)
            for ((dark, expectedHex) in listOf(false to token.light, true to token.dark)) {
                val p = TeamPrefs.palette(prefs, dark)
                assertEquals(DesignTokens.parseRgb(expectedHex.bg), p.bg, "$id dark=$dark bg")
                assertEquals(DesignTokens.parseRgb(expectedHex.bubble), p.bubble, "$id dark=$dark bubble")
                assertEquals(DesignTokens.parseRgb(expectedHex.card), p.card, "$id dark=$dark card")
                assertEquals(DesignTokens.parseRgb(expectedHex.text), p.text, "$id dark=$dark text")
                assertEquals(DesignTokens.parseRgb(expectedHex.user), p.user, "$id dark=$dark user")
                assertEquals(DesignTokens.parseRgb(expectedHex.userText), p.userText, "$id dark=$dark userText")
                assertEquals(DesignTokens.parseRgb(expectedHex.accent), p.accent, "$id dark=$dark accent")
            }
        }

        // 2. accents 与 TeamPrefs.ACCENTS 逐项一致
        val accentsArr = (root.members["accents"] as? Json.Value.Array)?.items
        assertNotNull(accentsArr)
        assertEquals(DesignTokens.ACCENTS.size, accentsArr.size)
        assertEquals(TeamPrefs.ACCENTS.size, accentsArr.size)
        accentsArr.forEachIndexed { idx, el ->
            val o = el as Json.Value.Object
            val token = DesignTokens.ACCENTS[idx]
            val tp = TeamPrefs.ACCENTS[idx]
            assertEquals(token.name, o.str("name"))
            assertEquals(token.light, o.str("light"))
            assertEquals(token.dark, o.str("dark"))
            assertEquals(Triple(token.name, token.light, token.dark), tp)
        }

        // 3. botColors 逐项一致
        val botsObj = root.obj("botColors")
        assertEquals(DesignTokens.BOT_COLORS.keys, botsObj.members.keys)
        for ((name, dual) in DesignTokens.BOT_COLORS) {
            val b = botsObj.obj(name)
            assertEquals(dual.light, b.str("light"))
            assertEquals(dual.dark, b.str("dark"))
        }
        assertEquals("#757575", DesignTokens.botColorHex("charcoal", dark = false, fallback = "#000000"))
        assertEquals("#9E9E9E", DesignTokens.botColorHex("graphite", dark = true, fallback = "#000000"))

        // 4. semantic 逐项一致
        val semObj = root.obj("semantic")
        assertEquals(DesignTokens.SEMANTIC.keys, semObj.members.keys)
        for ((name, sem) in DesignTokens.SEMANTIC) {
            val s = semObj.obj(name)
            val l = s.obj("light")
            val d = s.obj("dark")
            assertEquals(sem.light.fg, l.str("fg"))
            assertEquals(sem.light.container, l.str("container"))
            assertEquals(sem.dark.fg, d.str("fg"))
            assertEquals(sem.dark.container, d.str("container"))
        }

        // 5. spacing & radius 逐项一致
        val sp = root.obj("spacing")
        assertEquals(DesignTokens.SPACING.xs, sp.intVal("xs"))
        assertEquals(DesignTokens.SPACING.sm, sp.intVal("sm"))
        assertEquals(DesignTokens.SPACING.md, sp.intVal("md"))
        assertEquals(DesignTokens.SPACING.lg, sp.intVal("lg"))
        assertEquals(DesignTokens.SPACING.xl, sp.intVal("xl"))
        assertEquals(DesignTokens.SPACING.xxl, sp.intVal("xxl"))

        val rd = root.obj("radius")
        assertEquals(DesignTokens.RADIUS.sm, rd.intVal("sm"))
        assertEquals(DesignTokens.RADIUS.md, rd.intVal("md"))
        assertEquals(DesignTokens.RADIUS.lg, rd.intVal("lg"))
        assertEquals(DesignTokens.RADIUS.xl, rd.intVal("xl"))
        assertEquals(DesignTokens.RADIUS.full, rd.intVal("full"))
    }

    @Test
    fun `semantic colors satisfy WCAG AA 4_5 contrast on surfaces and containers`() {
        val lightSurface = DesignTokens.THEMES.getValue("deepseek").light.bg
        val darkSurface = DesignTokens.THEMES.getValue("deepseek").dark.bg
        for ((name, sem) in DesignTokens.SEMANTIC) {
            val lightOnSurface = DesignTokens.contrastRatio(sem.light.fg, lightSurface)
            val lightOnContainer = DesignTokens.contrastRatio(sem.light.fg, sem.light.container)
            val darkOnSurface = DesignTokens.contrastRatio(sem.dark.fg, darkSurface)
            val darkOnContainer = DesignTokens.contrastRatio(sem.dark.fg, sem.dark.container)

            assertTrue(lightOnSurface >= 4.5, "$name light fg on surface contrast=$lightOnSurface < 4.5")
            assertTrue(lightOnContainer >= 4.5, "$name light fg on container contrast=$lightOnContainer < 4.5")
            assertTrue(darkOnSurface >= 4.5, "$name dark fg on surface contrast=$darkOnSurface < 4.5")
            assertTrue(darkOnContainer >= 4.5, "$name dark fg on container contrast=$darkOnContainer < 4.5")
        }
    }

    @Test
    fun `pixel segment matches PixelTokens constants`() {
        val root = loadRoot()
        val pixel = root.obj("pixel")
        val scene = pixel.obj("scene")

        fun ramp(o: Json.Value.Object) =
            PixelTokens.Ramp(o.str("light"), o.str("base"), o.str("dark"))

        assertEquals(PixelTokens.FLOOR, ramp(scene.obj("floor")))
        assertEquals(PixelTokens.WALL, ramp(scene.obj("wall")))
        assertEquals(PixelTokens.DOOR, ramp(scene.obj("door")))
        assertEquals(PixelTokens.CORRIDOR, ramp(scene.obj("corridor")))
        assertEquals(PixelTokens.FURNITURE, ramp(scene.obj("furniture")))
        assertEquals(PixelTokens.GRASS, ramp(scene.obj("grass")))
        assertEquals(PixelTokens.ROOF, ramp(scene.obj("roof")))
        // roofAlt 逐项锁定：light / base / dark 与常量一一相等，且不多不少只有这三阶。
        val roofAlt = scene.obj("roofAlt")
        assertEquals(PixelTokens.ROOF_ALT, ramp(roofAlt))
        assertEquals(PixelTokens.ROOF_ALT.light, roofAlt.str("light"))
        assertEquals(PixelTokens.ROOF_ALT.base, roofAlt.str("base"))
        assertEquals(PixelTokens.ROOF_ALT.dark, roofAlt.str("dark"))
        assertEquals(setOf("light", "base", "dark"), roofAlt.members.keys)
        // daylight 逐项锁定（electron-office-daylight）：键恰为 dusk / night / lamp 三个，且与常量一一相等。
        val daylight = scene.obj("daylight")
        assertEquals(setOf("dusk", "night", "lamp"), daylight.members.keys)
        assertEquals(PixelTokens.DAYLIGHT_DUSK, daylight.str("dusk"))
        assertEquals(PixelTokens.DAYLIGHT_NIGHT, daylight.str("night"))
        assertEquals(PixelTokens.DAYLIGHT_LAMP, daylight.str("lamp"))
        assertEquals(PixelTokens.OUTLINE_INK, scene.obj("outline").str("ink"))

        val character = pixel.obj("character")
        val skin = character.obj("skin")
        assertEquals(PixelTokens.SKIN, PixelTokens.SkinTones(skin.str("light"), skin.str("dark")))
        val hair = character.obj("hair")
        assertEquals(PixelTokens.HAIR, PixelTokens.HairTones(hair.str("dark"), hair.str("mid"), hair.str("light")))

        fun stringMap(o: Json.Value.Object): Map<String, String> =
            o.members.mapValues { (_, value) -> (value as Json.Value.StringValue).value }

        assertEquals(PixelTokens.STATUS, stringMap(character.obj("status")))
        assertEquals(PixelTokens.BOT_MAIN_COLORS, stringMap(pixel.obj("botMainColors")))

        // 场景色板去重后不超过上限（character 色与小人主色映射不计入）
        val colors = mutableListOf<String>()
        fun collect(o: Json.Value.Object) {
            for (value in o.members.values) {
                when (value) {
                    is Json.Value.StringValue -> colors.add(value.value)
                    is Json.Value.Object -> collect(value)
                    else -> {}
                }
            }
        }
        collect(scene)
        assertTrue(colors.distinct().size <= PixelTokens.SCENE_COLOR_LIMIT)
        // pixel-town-mockup-review 新增 grass/roof、pixel-town-tileset 新增 roofAlt 后场景色板去重为 25 色；
        // electron-office-daylight 新增 daylight 三色后为 28 色，余量 4 色。
        assertEquals(28, colors.distinct().size)
    }
}
