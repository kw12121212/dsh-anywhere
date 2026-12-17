package work.keepwriting.core

/**
 * 跨端共享品牌设计令牌常量（shared-design-tokens，tech/design-tokens 的 design-tokens-single-source）：
 * 唯一真相源为仓库根 testdata/design/tokens.json；本文件全部常量由 DesignTokensTest 逐项锁定一致，
 * 且 semantic 浅/深两组对比度满足 WCAG >= 4.5:1。
 */
object DesignTokens {
    const val SCHEMA_VERSION = 1

    data class ThemePaletteHex(
        val bg: String,
        val bubble: String,
        val card: String,
        val text: String,
        val user: String,
        val userText: String,
        val accent: String,
    )

    data class ThemeToken(
        val id: String,
        val label: String,
        val light: ThemePaletteHex,
        val dark: ThemePaletteHex,
    )

    data class AccentToken(
        val name: String,
        val light: String,
        val dark: String,
    )

    data class DualColor(
        val light: String,
        val dark: String,
    )

    data class SemanticPair(
        val fg: String,
        val container: String,
    )

    data class SemanticToken(
        val light: SemanticPair,
        val dark: SemanticPair,
    )

    data class SpacingScale(
        val xs: Int = 4,
        val sm: Int = 8,
        val md: Int = 12,
        val lg: Int = 16,
        val xl: Int = 24,
        val xxl: Int = 32,
    )

    data class RadiusScale(
        val sm: Int = 4,
        val md: Int = 8,
        val lg: Int = 12,
        val xl: Int = 16,
        val full: Int = 9999,
    )

    val THEMES: Map<String, ThemeToken> = linkedMapOf(
        "deepseek" to ThemeToken(
            id = "deepseek",
            label = "DeepSeek",
            light = ThemePaletteHex("#fcfcfc", "#eeeeee", "#ffffff", "#141414", "#070707", "#fcfcfc", "#4d6bfe"),
            dark = ThemePaletteHex("#141414", "#262626", "#1f1f1f", "#f2f2f2", "#f2f2f2", "#141414", "#5b7bff"),
        ),
        "mono" to ThemeToken(
            id = "mono",
            label = "Mono",
            light = ThemePaletteHex("#ffffff", "#f0f0f0", "#ffffff", "#0d0d0d", "#0d0d0d", "#ffffff", "#0d0d0d"),
            dark = ThemePaletteHex("#0f0f0f", "#242424", "#1c1c1c", "#f4f4f4", "#f4f4f4", "#0f0f0f", "#f4f4f4"),
        ),
        "paper" to ThemeToken(
            id = "paper",
            label = "Paper",
            light = ThemePaletteHex("#faf9f5", "#ebe7dc", "#ffffff", "#1f1e1b", "#2b2a26", "#faf9f5", "#d97757"),
            dark = ThemePaletteHex("#1f1e1b", "#34322d", "#2a2925", "#f3f0e8", "#f3f0e8", "#1f1e1b", "#e08a6d"),
        ),
        "moonlight" to ThemeToken(
            id = "moonlight",
            label = "Moonlight",
            light = ThemePaletteHex("#f7f9fc", "#e5ebf5", "#ffffff", "#121826", "#1e3a8a", "#ffffff", "#1e86ff"),
            dark = ThemePaletteHex("#0b1020", "#1a2340", "#141c33", "#e8edf7", "#3b6fd8", "#ffffff", "#4f9dff"),
        ),
        // 0.4.3 新增的第五套内置主题（dsbot043-appearance；网页端另带 serif 回复字体，各端只取配色）
        "fei" to ThemeToken(
            id = "fei",
            label = "Fei",
            light = ThemePaletteHex("#faf6ee", "#efe8db", "#fdfbf7", "#211f1b", "#e2eeec", "#163f46", "#1e8294"),
            dark = ThemePaletteHex("#1d1c19", "#2d2b26", "#27251f", "#f2ede3", "#1f4a51", "#e6f1f0", "#3fa9ba"),
        ),
    )

    val ACCENTS: List<AccentToken> = listOf(
        AccentToken("deepseek", "#4D6BFE", "#6A84FF"),
        AccentToken("charcoal", "#141416", "#F1F2F4"),
        AccentToken("graphite", "#2D2D2D", "#D6D6DA"),
        AccentToken("rose", "#EC2F6B", "#FF5A7A"),
        AccentToken("sky", "#0AA8D6", "#2EE6E0"),
        AccentToken("tangerine", "#FF6900", "#FF8A2E"),
        AccentToken("cobalt", "#082DFF", "#5C78FF"),
    )

    val BOT_COLORS: Map<String, DualColor> = linkedMapOf(
        "red" to DualColor("#E53935", "#EF5350"),
        "orange" to DualColor("#FB8C00", "#FFA726"),
        "yellow" to DualColor("#FDD835", "#FFEE58"),
        "green" to DualColor("#43A047", "#66BB6A"),
        "cyan" to DualColor("#00ACC1", "#26C6DA"),
        "blue" to DualColor("#1E88E5", "#42A5F5"),
        "violet" to DualColor("#8E24AA", "#BA68C8"),
        "magenta" to DualColor("#D81B60", "#EC407A"),
        "gray" to DualColor("#757575", "#9E9E9E"),
        "deepseek" to DualColor("#4D6BFE", "#6A84FF"),
    )

    val SEMANTIC: Map<String, SemanticToken> = linkedMapOf(
        "success" to SemanticToken(
            light = SemanticPair("#166534", "#DCFCE7"),
            dark = SemanticPair("#4ADE80", "#143522"),
        ),
        "warning" to SemanticToken(
            light = SemanticPair("#92400E", "#FEF3C7"),
            dark = SemanticPair("#FBBF24", "#3A280C"),
        ),
        "danger" to SemanticToken(
            light = SemanticPair("#B91C1C", "#FEE2E2"),
            dark = SemanticPair("#F87171", "#3B1518"),
        ),
        "info" to SemanticToken(
            light = SemanticPair("#1D4ED8", "#DBEAFE"),
            dark = SemanticPair("#60A5FA", "#162A4A"),
        ),
        "link" to SemanticToken(
            light = SemanticPair("#2563EB", "#EFF6FF"),
            dark = SemanticPair("#7CA2FF", "#192647"),
        ),
        "diffAdd" to SemanticToken(
            light = SemanticPair("#166534", "#DCFCE7"),
            dark = SemanticPair("#6EE7B7", "#123526"),
        ),
        "diffRemove" to SemanticToken(
            light = SemanticPair("#991B1B", "#FEE2E2"),
            dark = SemanticPair("#FCA5A5", "#3B1619"),
        ),
    )

    val SPACING = SpacingScale()
    val RADIUS = RadiusScale()

    fun botColorHex(name: String?, dark: Boolean, fallback: String): String {
        val canonical = when (name?.lowercase()) {
            "charcoal", "graphite" -> "gray"
            else -> name?.lowercase()
        }
        val token = canonical?.let { BOT_COLORS[it] } ?: return fallback
        return if (dark) token.dark else token.light
    }

    fun parseRgb(hex: String): Int = hex.removePrefix("#").toInt(16)

    /** WCAG 2.1 对比度比值（复用 TeamPrefs.luminance）。 */
    fun contrastRatio(fgHex: String, bgHex: String): Double {
        val l1 = TeamPrefs.luminance(parseRgb(fgHex))
        val l2 = TeamPrefs.luminance(parseRgb(bgHex))
        val lighter = maxOf(l1, l2)
        val darker = minOf(l1, l2)
        return (lighter + 0.05) / (darker + 0.05)
    }
}

/**
 * 像素场景配色（tech/design-tokens 的 design-tokens-single-source 的 pixel 段）：
 * 唯一真相源为仓库根 testdata/design/tokens.json 的 pixel 段；本对象全部常量由
 * DesignTokensTest 逐项锁定一致。场景色板不随明暗主题切换。
 */
object PixelTokens {
    /** 场景色板（scene 与 character）去重后的色值上限。 */
    const val SCENE_COLOR_LIMIT = 32

    data class Ramp(val light: String, val base: String, val dark: String)

    data class SkinTones(val light: String, val dark: String)

    data class HairTones(val dark: String, val mid: String, val light: String)

    val FLOOR = Ramp("#d8c39a", "#c2a878", "#a0865c")
    val WALL = Ramp("#e6e1d6", "#cdc7b9", "#a59e8f")
    val DOOR = Ramp("#7fa3b5", "#5b8296", "#3e5f71")
    val CORRIDOR = Ramp("#8f98a8", "#6f7889", "#535b6a")
    val FURNITURE = Ramp("#c98f6b", "#a66b48", "#7b4c32")
    /** 小镇瓦片的草地与屋顶色（pixel-town-mockup-review）；Android 界面暂不引用。 */
    val GRASS = Ramp("#a8d45e", "#74b23e", "#4e8a2c")
    val ROOF = Ramp("#d9805c", "#b65a3b", "#85402a")
    /** 第二屋顶色 roofAlt（pixel-town-tileset）：与 ROOF 供小镇建筑按序号偶奇确定性取色；Android 界面暂不引用。 */
    val ROOF_ALT = Ramp("#9fb6dd", "#6b87bd", "#4a6297")
    /** 昼夜灯光三色（electron-office-daylight）：傍晚叠加色、夜晚叠加色与路灯暖色；Android 界面暂不引用。 */
    const val DAYLIGHT_DUSK = "#4a4e73"
    const val DAYLIGHT_NIGHT = "#141833"
    const val DAYLIGHT_LAMP = "#f2c66d"
    const val OUTLINE_INK = "#26262e"

    val SKIN = SkinTones("#f1c9a5", "#b8825a")
    val HAIR = HairTones("#2b1d14", "#7a4a2a", "#d8b56d")

    val STATUS: Map<String, String> = linkedMapOf(
        "idle" to "#8a8f98",
        "working" to "#2f7de1",
        "waiting" to "#e8a33d",
        "error" to "#d94a4a",
        "done" to "#4caf50",
        "paused" to "#7a5cc4",
        "offline" to "#4a4f58",
    )

    /** 小人主色映射：逐项等于 botColors 的 light 套（与聊天成员色同源）。 */
    val BOT_MAIN_COLORS: Map<String, String> = linkedMapOf(
        "red" to "#E53935",
        "orange" to "#FB8C00",
        "yellow" to "#FDD835",
        "green" to "#43A047",
        "cyan" to "#00ACC1",
        "blue" to "#1E88E5",
        "violet" to "#8E24AA",
        "magenta" to "#D81B60",
        "gray" to "#757575",
        "deepseek" to "#4D6BFE",
    )
}
