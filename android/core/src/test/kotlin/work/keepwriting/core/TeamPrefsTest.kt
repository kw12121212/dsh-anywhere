package work.keepwriting.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** dsbot-prefs-theme / dsbot-general-advanced：真实 state 的 prefs 解码与缺省、主题配色、高级项校验与请求体字面值。 */
class TeamPrefsTest {
    private val real = (Json.parse(checkNotNull(TeamPrefsTest::class.java.getResource("/dsbot/state-full.json")).readText(Charsets.UTF_8)) as Json.Value.Object).members["value"] as Json.Value.Object
    private fun obj(t: String) = Json.parse(t) as Json.Value.Object

    @Test
    fun realPrefs() {
        // 实测：{theme:"paper", width:90, defaultBotModel}；其余（含高级项）取缺省
        val p = assertNotNull(TeamPrefs.decode(real))
        assertEquals("paper", p.theme)
        assertNull(p.accent)
        assertEquals("bubble", p.layout)
        assertEquals("normal", p.motion)
        assertTrue(p.enterToSend)
        assertEquals("dsh-opencode-go/deepseek-v4.1-flash", p.defaultBotModel)
        assertFalse(p.flat || p.quiet)
        assertTrue(p.memoryAutoRecall)
        assertEquals(TeamPrefs.DEFAULT_MEMORY_LIMITS, p.memoryLimits)
        assertEquals(12_000, p.memoryLimits.of(TeamPrefs.MemoryScope.GROUP))
        assertEquals(8_000, p.memoryLimits.of(TeamPrefs.MemoryScope.BOT))
        assertEquals(4_000, p.memoryLimits.of(TeamPrefs.MemoryScope.TEAM))
        assertEquals(5, p.backgroundAfterSec)
        assertFalse(p.hasCustomAdvanced)
    }

    @Test
    fun defaultsAndOddValues() {
        assertNull(TeamPrefs.decode(null))
        assertEquals(TeamPrefs.DEFAULT, TeamPrefs.decode(obj("{}")))
        val p = TeamPrefs.decode(obj("""{"prefs":{"theme":"aurora-x","accent":"red","layout":"flat","motion":"quiet","enterToSend":false}}"""))!!
        assertEquals("aurora-x", p.theme) // 未知主题标识原样保留
        assertNull(p.accent) // 非 #rrggbb 视为主题默认
        assertTrue(p.flat && p.quiet)
        assertFalse(p.enterToSend)
        assertEquals("normal", TeamPrefs.decode(obj("""{"prefs":{"motion":"wild","layout":"grid"}}"""))!!.motion)
    }

    @Test
    fun palettes() {
        val paper = TeamPrefs.DEFAULT.copy(theme = "paper")
        assertEquals(0xFAF9F5, TeamPrefs.palette(paper, dark = false).bg)
        assertEquals(0x1F1E1B, TeamPrefs.palette(paper, dark = true).bg)
        assertEquals(0xD97757, TeamPrefs.palette(paper, dark = false).accent)
        // 未知主题回退 deepseek
        assertEquals(0x4D6BFE, TeamPrefs.palette(TeamPrefs.DEFAULT.copy(theme = "nope"), dark = false).accent)
        // 强调色：浅色用首色，深色映射为网页端 darkAccent 的第二色；自定义颜色两种明暗原样
        val rose = paper.copy(accent = "#EC2F6B")
        assertEquals(0xEC2F6B, TeamPrefs.palette(rose, dark = false).accent)
        assertEquals(0xFF5A7A, TeamPrefs.palette(rose, dark = true).accent)
        val custom = paper.copy(accent = "#123456")
        assertEquals(0x123456, TeamPrefs.palette(custom, dark = true).accent)
        assertEquals(listOf("deepseek", "mono", "paper", "moonlight", "fei"), TeamPrefs.THEME_IDS)
        assertEquals("Moonlight", TeamPrefs.themeLabel("moonlight"))
        assertEquals("Fei", TeamPrefs.themeLabel("fei"))
        assertEquals("x", TeamPrefs.themeLabel("x"))
        // 深色映射与网页端 darkAccent 一样严格相等：取色器的小写值算自定义色，深色下原样
        assertEquals(0x4D6BFE, TeamPrefs.palette(paper.copy(accent = "#4d6bfe"), dark = true).accent)
        assertEquals(0x6A84FF, TeamPrefs.palette(paper.copy(accent = "#4D6BFE"), dark = true).accent)
    }

    @Test
    fun everyThemeMatchesWeb() {
        // 网页端 themes.js 的 bg、bubble、card、text、user、userText、accent（浅色、深色）逐值锁定
        fun pal(vararg h: Int) = TeamPrefs.Palette(h[0], h[1], h[2], h[3], h[4], h[5], h[6])
        val expected = mapOf(
            "deepseek" to (pal(0xfcfcfc, 0xeeeeee, 0xffffff, 0x141414, 0x070707, 0xfcfcfc, 0x4d6bfe) to pal(0x141414, 0x262626, 0x1f1f1f, 0xf2f2f2, 0xf2f2f2, 0x141414, 0x5b7bff)),
            "mono" to (pal(0xffffff, 0xf0f0f0, 0xffffff, 0x0d0d0d, 0x0d0d0d, 0xffffff, 0x0d0d0d) to pal(0x0f0f0f, 0x242424, 0x1c1c1c, 0xf4f4f4, 0xf4f4f4, 0x0f0f0f, 0xf4f4f4)),
            "paper" to (pal(0xfaf9f5, 0xebe7dc, 0xffffff, 0x1f1e1b, 0x2b2a26, 0xfaf9f5, 0xd97757) to pal(0x1f1e1b, 0x34322d, 0x2a2925, 0xf3f0e8, 0xf3f0e8, 0x1f1e1b, 0xe08a6d)),
            "moonlight" to (pal(0xf7f9fc, 0xe5ebf5, 0xffffff, 0x121826, 0x1e3a8a, 0xffffff, 0x1e86ff) to pal(0x0b1020, 0x1a2340, 0x141c33, 0xe8edf7, 0x3b6fd8, 0xffffff, 0x4f9dff)),
            // 0.4.3 新增（client.js THEMES 的 fei；sidebar 手机不用、不在此列）
            "fei" to (pal(0xfaf6ee, 0xefe8db, 0xfdfbf7, 0x211f1b, 0xe2eeec, 0x163f46, 0x1e8294) to pal(0x1d1c19, 0x2d2b26, 0x27251f, 0xf2ede3, 0x1f4a51, 0xe6f1f0, 0x3fa9ba)),
        )
        for ((id, modes) in expected) {
            val p = TeamPrefs.DEFAULT.copy(theme = id)
            assertEquals(modes.first, TeamPrefs.palette(p, dark = false), "$id light")
            assertEquals(modes.second, TeamPrefs.palette(p, dark = true), "$id dark")
        }
        // ACCENT_INKS 的首色与深色第二色
        assertEquals(
            listOf("#4D6BFE" to "#6A84FF", "#141416" to "#F1F2F4", "#2D2D2D" to "#D6D6DA", "#EC2F6B" to "#FF5A7A", "#0AA8D6" to "#2EE6E0", "#FF6900" to "#FF8A2E", "#082DFF" to "#5C78FF"),
            TeamPrefs.ACCENTS.map { it.second to it.third },
        )
    }

    @Test
    fun accentInkFollowsWeb() {
        // 网页端 accentInk：(L+0.05)^2 > 1.05*(L(#141414)+0.05) 用深色墨，否则白色
        assertEquals(TeamPrefs.DARK_INK, TeamPrefs.inkOnAccent(0xD97757)) // Paper 默认：白字对比度只有约 3:1
        assertEquals(TeamPrefs.DARK_INK, TeamPrefs.inkOnAccent(0x0AA8D6))
        assertEquals(TeamPrefs.DARK_INK, TeamPrefs.inkOnAccent(0xF1F2F4))
        assertEquals(0xFFFFFF, TeamPrefs.inkOnAccent(0x4D6BFE))
        assertEquals(0xFFFFFF, TeamPrefs.inkOnAccent(0x141416))
    }

    @Test
    fun accentNames() {
        assertEquals("rose", TeamPrefs.presetAccent("#EC2F6B"))
        assertNull(TeamPrefs.presetAccent("#ec2f6b")) // 自定义（严格相等）
        assertNull(TeamPrefs.presetAccent(null))
        val before = I18n.lang
        I18n.lang = ChatBars.Lang.ZH
        try {
            assertEquals("玫红", TeamPrefs.accentLabel("rose"))
            assertEquals("安静", TeamPrefs.motionLabel("quiet"))
            assertEquals("平铺", TeamPrefs.layoutLabel("flat"))
            assertEquals("气泡", TeamPrefs.layoutLabel("bubble"))
        } finally {
            I18n.lang = before
        }
    }

    @Test
    fun requestBodies() {
        val R = TeamPrefs.Requests
        assertEquals("""{"theme":"moonlight"}""", R.theme("moonlight"))
        assertEquals("""{"accent":"#EC2F6B"}""", R.accent("#EC2F6B"))
        assertEquals("""{"accent":null}""", R.accent(null))
        assertEquals("""{"layout":"flat"}""", R.layout("flat"))
        assertEquals("""{"motion":"quiet"}""", R.motion("quiet"))
        assertEquals("""{"enterToSend":false}""", R.enterToSend(false))
        assertEquals("""{"defaultBotModel":null}""", R.defaultBotModel(null))
        assertEquals("""{"defaultBotModel":"glm/x"}""", R.defaultBotModel("glm/x"))
        assertEquals("""{"memoryAutoRecall":false}""", R.memoryAutoRecall(false))
        assertEquals("""{"memoryAutoRecall":true}""", R.memoryAutoRecall(true))
        assertEquals("""{"memoryLimits":{"group":16000}}""", R.memoryLimit(TeamPrefs.MemoryScope.GROUP, 16_000))
        assertEquals("""{"memoryLimits":{"bot":1000}}""", R.memoryLimit(TeamPrefs.MemoryScope.BOT, 1_000))
        assertEquals("""{"memoryLimits":{"team":200000}}""", R.memoryLimit(TeamPrefs.MemoryScope.TEAM, 200_000))
        assertEquals("""{"backgroundAfterSec":0}""", R.backgroundAfterSec(0))
        assertEquals("""{"backgroundAfterSec":15}""", R.backgroundAfterSec(15))
        assertEquals("""{"backgroundAfterSec":600}""", R.backgroundAfterSec(600))
        assertEquals("""{"backgroundAfterSec":null}""", R.backgroundAfterSec(null))
        assertEquals(
            """{"memoryAutoRecall":true,"memoryLimits":null,"backgroundAfterSec":null}""",
            R.resetAdvanced(),
        )
        // 防御性拦截越界构造（避免触发服务端 memoryLimits 空过滤静默清空）
        assertFailsWith<IllegalArgumentException> { R.memoryLimit(TeamPrefs.MemoryScope.GROUP, 999) }
        assertFailsWith<IllegalArgumentException> { R.memoryLimit(TeamPrefs.MemoryScope.TEAM, 200_001) }
        assertFailsWith<IllegalArgumentException> { R.backgroundAfterSec(-1) }
        assertFailsWith<IllegalArgumentException> { R.backgroundAfterSec(601) }
    }

    @Test
    fun advancedDecodeAndDegrade() {
        val custom = TeamPrefs.decode(
            obj("""{"prefs":{"memoryAutoRecall":false,"memoryLimits":{"group":16000,"bot":1000,"team":200000},"backgroundAfterSec":0}}"""),
        )!!
        assertFalse(custom.memoryAutoRecall)
        assertEquals(TeamPrefs.MemoryLimits(group = 16_000, bot = 1_000, team = 200_000), custom.memoryLimits)
        assertFalse(custom.memoryLimits.isDefault)
        assertEquals(0, custom.backgroundAfterSec)
        assertTrue(custom.hasCustomAdvanced)

        // 单项自定义也触发 hasCustomAdvanced，科学计数法/整值浮点按整数解析
        val singleLimit = TeamPrefs.decode(obj("""{"prefs":{"memoryLimits":{"bot":1e4}}}"""))!!
        assertTrue(singleLimit.memoryAutoRecall)
        assertEquals(TeamPrefs.MemoryLimits(group = 12_000, bot = 10_000, team = 4_000), singleLimit.memoryLimits)
        assertEquals(5, singleLimit.backgroundAfterSec)
        assertTrue(singleLimit.hasCustomAdvanced)

        val maxBg = TeamPrefs.decode(obj("""{"prefs":{"backgroundAfterSec":600}}"""))!!
        assertEquals(600, maxBg.backgroundAfterSec)
        assertTrue(maxBg.hasCustomAdvanced)

        val recallOnly = TeamPrefs.decode(obj("""{"prefs":{"memoryAutoRecall":false}}"""))!!
        assertFalse(recallOnly.memoryAutoRecall)
        assertTrue(recallOnly.hasCustomAdvanced)

        // 越界、小数、错误类型均降级为默认值且不崩溃
        val bad = TeamPrefs.decode(
            obj("""{"prefs":{"memoryAutoRecall":"false","memoryLimits":{"group":999,"bot":200001,"team":4000.5},"backgroundAfterSec":601}}"""),
        )!!
        assertTrue(bad.memoryAutoRecall)
        assertEquals(TeamPrefs.DEFAULT_MEMORY_LIMITS, bad.memoryLimits)
        assertEquals(5, bad.backgroundAfterSec)
        assertFalse(bad.hasCustomAdvanced)

        val bad2 = TeamPrefs.decode(
            obj("""{"prefs":{"memoryLimits":"not-an-object","backgroundAfterSec":-1}}"""),
        )!!
        assertEquals(TeamPrefs.DEFAULT_MEMORY_LIMITS, bad2.memoryLimits)
        assertEquals(5, bad2.backgroundAfterSec)

        val badDecimal = TeamPrefs.decode(obj("""{"prefs":{"backgroundAfterSec":1.5}}"""))!!
        assertEquals(5, badDecimal.backgroundAfterSec)
    }

    @Test
    fun advancedNumberValidationAndLabels() {
        assertEquals(TeamPrefs.NumberParse.Valid(1_000), TeamPrefs.parseMemoryLimit("1000"))
        assertEquals(TeamPrefs.NumberParse.Valid(16_000), TeamPrefs.parseMemoryLimit(" 16000 "))
        assertEquals(TeamPrefs.NumberParse.Valid(200_000), TeamPrefs.parseMemoryLimit("200000"))
        for (bad in listOf("", "   ", "0", "999", "200001", "-1000", "+1000", "12000.5", "12000.0", "1e4", "abc", "999999999999")) {
            assertIs<TeamPrefs.NumberParse.Invalid>(TeamPrefs.parseMemoryLimit(bad), "memoryLimit should reject '$bad'")
        }

        assertEquals(TeamPrefs.NumberParse.Valid(0), TeamPrefs.parseBackgroundAfterSec("0"))
        assertEquals(TeamPrefs.NumberParse.Valid(15), TeamPrefs.parseBackgroundAfterSec(" 15 "))
        assertEquals(TeamPrefs.NumberParse.Valid(600), TeamPrefs.parseBackgroundAfterSec("600"))
        for (bad in listOf("", "   ", "-1", "601", "+5", "1.5", "5.0", "1e2", "abc", "999999999999")) {
            assertIs<TeamPrefs.NumberParse.Invalid>(TeamPrefs.parseBackgroundAfterSec(bad), "backgroundAfterSec should reject '$bad'")
        }

        val before = I18n.lang
        try {
            I18n.lang = ChatBars.Lang.ZH
            assertEquals("群记忆容量", TeamPrefs.memoryScopeLabel(TeamPrefs.MemoryScope.GROUP))
            assertEquals("Bot 记忆容量", TeamPrefs.memoryScopeLabel(TeamPrefs.MemoryScope.BOT))
            assertEquals("团队记忆容量", TeamPrefs.memoryScopeLabel(TeamPrefs.MemoryScope.TEAM))
            assertTrue((TeamPrefs.parseMemoryLimit("500") as TeamPrefs.NumberParse.Invalid).message.contains("1000"))
            assertTrue((TeamPrefs.parseBackgroundAfterSec("601") as TeamPrefs.NumberParse.Invalid).message.contains("600"))

            I18n.lang = ChatBars.Lang.EN
            assertEquals("Group memory size", TeamPrefs.memoryScopeLabel(TeamPrefs.MemoryScope.GROUP))
            assertEquals("Bot memory size", TeamPrefs.memoryScopeLabel(TeamPrefs.MemoryScope.BOT))
            assertEquals("Team memory size", TeamPrefs.memoryScopeLabel(TeamPrefs.MemoryScope.TEAM))
            assertTrue((TeamPrefs.parseMemoryLimit("500") as TeamPrefs.NumberParse.Invalid).message.contains("200000"))
            assertTrue((TeamPrefs.parseBackgroundAfterSec("601") as TeamPrefs.NumberParse.Invalid).message.contains("600"))
        } finally {
            I18n.lang = before
        }
    }

    @Test
    fun approvalModelDecodeAndRequestBody() {
        assertNull(TeamPrefs.decode(obj("""{"prefs":{"theme":"paper"}}"""))!!.approvalModel)
        assertNull(TeamPrefs.decode(obj("""{"prefs":{"approvalModel":"  "}}"""))!!.approvalModel)
        assertEquals("deepseek/v4", TeamPrefs.decode(obj("""{"prefs":{"approvalModel":"deepseek/v4"}}"""))!!.approvalModel)
        assertEquals("""{"approvalModel":"deepseek/v4"}""", TeamPrefs.Requests.approvalModel("deepseek/v4"))
        assertEquals("""{"approvalModel":null}""", TeamPrefs.Requests.approvalModel(null))
        // resetAdvanced 不触碰 approvalModel
        assertFalse(TeamPrefs.Requests.resetAdvanced().contains("approvalModel"))
    }

    @Test
    fun defaultBotPresetDecodeAndRequestBody() {
        // dsbot047-default-preset：prefs.defaultBotPreset 条件键（0.4.3 远端无键 → null=DS Bot 默认）
        assertNull(TeamPrefs.decode(obj("""{"prefs":{"theme":"paper"}}"""))!!.defaultBotPreset)
        assertNull(TeamPrefs.decode(obj("""{"prefs":{"defaultBotPreset":"  "}}"""))!!.defaultBotPreset) // 空白视为未设置
        assertEquals("ptc", TeamPrefs.decode(obj("""{"prefs":{"defaultBotPreset":"ptc"}}"""))!!.defaultBotPreset)
        assertEquals("""{"defaultBotPreset":"ptc"}""", TeamPrefs.Requests.defaultBotPreset("ptc"))
        assertEquals("""{"defaultBotPreset":null}""", TeamPrefs.Requests.defaultBotPreset(null))
    }

    @Test
    fun memoryReviewDecodeAndRequestBody() {
        // dsbot047-memory-review：state 顶层两键（available 缺省 false、review 缺省视为开）
        val plain = obj("""{"bots":[]}""")
        assertFalse(TeamPrefs.memoryReviewAvailable(plain))
        assertTrue(TeamPrefs.memoryReviewOn(plain))
        assertTrue(TeamPrefs.memoryReviewOn(null))
        val on047 = obj("""{"memoryReviewAvailable":true,"memoryReview":false}""")
        assertTrue(TeamPrefs.memoryReviewAvailable(on047))
        assertFalse(TeamPrefs.memoryReviewOn(on047))
        // prefs.memoryReviewModel 解码（blank→null）
        assertNull(TeamPrefs.decode(obj("""{"prefs":{"theme":"paper"}}"""))!!.memoryReviewModel)
        assertNull(TeamPrefs.decode(obj("""{"prefs":{"memoryReviewModel":"  "}}"""))!!.memoryReviewModel)
        assertEquals("deepseek/v4", TeamPrefs.decode(obj("""{"prefs":{"memoryReviewModel":"deepseek/v4"}}"""))!!.memoryReviewModel)
        // 请求体：关=落 false、开=删键；模型同 approvalModel 形态
        assertEquals("""{"memoryReview":false}""", TeamPrefs.Requests.memoryReview(false))
        assertEquals("""{"memoryReview":null}""", TeamPrefs.Requests.memoryReview(true))
        assertEquals("""{"memoryReviewModel":"deepseek/v4"}""", TeamPrefs.Requests.memoryReviewModel("deepseek/v4"))
        assertEquals("""{"memoryReviewModel":null}""", TeamPrefs.Requests.memoryReviewModel(null))
        // resetAdvanced 不触碰评审键
        assertFalse(TeamPrefs.Requests.resetAdvanced().contains("memoryReview"))
    }

    // ---- dsbot043-appearance：fei 已在上面锁定；这里覆盖 my-* 用户主题解析与配色 ----

    private val userThemesState = """
        {"prefs":{"theme":"my-night","themes":{
            "my-night":{"label":"夜航","light":{"bg":"#eef4f7","sidebar":"#e4edf2","bubble":"#dce8ef","card":"#f6fafc","text":"#12232c","user":"#274b5e","userText":"#eef4f7","accent":"#2f6f8f"},"dark":{"bg":"#0d1a21","sidebar":"#122430","bubble":"#1b3340","card":"#152a35","text":"#e2edf2","user":"#3f7d99","userText":"#0d1a21","accent":"#6fb3d0"}},
            "my-broken":{"label":"缺色","light":{"bg":"#eef4f7"},"dark":{"bg":"#0d1a21","sidebar":"#122430","bubble":"#1b3340","card":"#152a35","text":"#e2edf2","user":"#3f7d99","userText":"#0d1a21","accent":"#6fb3d0"}},
            "not-my-id":{"label":"非 my- 前缀","light":{"bg":"#000000"},"dark":{"bg":"#ffffff"}},
            "my-nonobject": 5
        }}}
    """

    @Test
    fun decodesUserThemesWithTolerance() {
        val themes = TeamPrefs.decodeThemes(obj(userThemesState))
        // 只采用 my-* 且明暗两套 7 色齐全的项；缺色、非 my- 前缀、非对象项全部丢弃
        assertEquals(setOf("my-night"), themes.keys)
        val night = themes.getValue("my-night")
        assertEquals("夜航", night.label)
        assertEquals(0xEEF4F7, night.light.bg)
        assertEquals(0x2F6F8F, night.light.accent)
        assertEquals(0x0D1A21, night.dark.bg)
        assertEquals(0x6FB3D0, night.dark.accent)
        // 无表 / 非 state / themes 非对象 → 空表
        assertTrue(TeamPrefs.decodeThemes(obj("""{"prefs":{}}""")).isEmpty())
        assertTrue(TeamPrefs.decodeThemes(null).isEmpty())
        assertTrue(TeamPrefs.decodeThemes(obj("""{"prefs":{"themes":[1]}}""")).isEmpty())
        // label 缺省用 id、截 40
        val labeled = TeamPrefs.decodeThemes(obj("""{"prefs":{"themes":{"my-x":{"label":"  ","light":{"bg":"#112233","bubble":"#112233","card":"#112233","text":"#112233","user":"#112233","userText":"#112233","accent":"#112233"},"dark":{"bg":"#332211","bubble":"#332211","card":"#332211","text":"#332211","user":"#332211","userText":"#332211","accent":"#332211"}}}}}"""))
        assertEquals("my-x", labeled.getValue("my-x").label)
    }

    @Test
    fun userThemePaletteAndLabels() {
        val themes = TeamPrefs.decodeThemes(obj(userThemesState))
        val prefs = TeamPrefs.decode(obj(userThemesState))!!
        assertEquals("my-night", prefs.theme)
        // 在用主题按其明暗两套呈现（本机明暗决定取哪套）
        assertEquals(0xEEF4F7, TeamPrefs.palette(prefs, dark = false, themes).bg)
        assertEquals(0x0D1A21, TeamPrefs.palette(prefs, dark = true, themes).bg)
        assertEquals(0x2F6F8F, TeamPrefs.palette(prefs, dark = false, themes).accent)
        // 强调色覆盖规则同样作用于用户主题
        assertEquals(0xEC2F6B, TeamPrefs.palette(prefs.copy(accent = "#EC2F6B"), dark = false, themes).accent)
        // 被删除或畸形的在用主题回退 deepseek（服务端删除在用主题时会一并回落，这里兜底另一种时序）
        assertEquals(0xFCFCFC, TeamPrefs.palette(prefs.copy(theme = "my-gone"), dark = false, themes).bg)
        // 主题列表：内置在前（含 fei），用户主题按保存顺序在后；在用但未知的 id 排最后
        assertEquals(listOf("deepseek", "mono", "paper", "moonlight", "fei", "my-night"), TeamPrefs.themeIds(themes))
        // 名称：内置表优先，用户主题取 label，未知 id 原样
        assertEquals("夜航", TeamPrefs.themeLabel("my-night", themes))
        assertEquals("Fei", TeamPrefs.themeLabel("fei", themes))
        assertEquals("my-gone", TeamPrefs.themeLabel("my-gone", themes))
    }
}
