import Foundation

/// 跨端共享品牌设计令牌常量（shared-design-tokens，tech/macos-client 的
/// macos-app-color-literals-in-design-system）：唯一真相源为仓库根 testdata/design/tokens.json；
/// 本文件全部常量由 DesignTokensTests 逐项锁定一致，且 semantic 浅/深两组对比度满足 WCAG >= 4.5:1。
public enum DesignTokens {
    public static let schemaVersion = 1

    /// 一套主题配色的十六进制串（#rrggbb）。
    public struct ThemePaletteHex: Equatable, Sendable {
        public let bg: String
        public let bubble: String
        public let card: String
        public let text: String
        public let user: String
        public let userText: String
        public let accent: String

        public init(bg: String, bubble: String, card: String, text: String, user: String, userText: String, accent: String) {
            self.bg = bg
            self.bubble = bubble
            self.card = card
            self.text = text
            self.user = user
            self.userText = userText
            self.accent = accent
        }
    }

    public struct ThemeToken: Equatable, Sendable {
        public let id: String
        public let label: String
        public let light: ThemePaletteHex
        public let dark: ThemePaletteHex

        public init(id: String, label: String, light: ThemePaletteHex, dark: ThemePaletteHex) {
            self.id = id
            self.label = label
            self.light = light
            self.dark = dark
        }
    }

    public struct AccentToken: Equatable, Sendable {
        public let name: String
        public let light: String
        public let dark: String

        public init(name: String, light: String, dark: String) {
            self.name = name
            self.light = light
            self.dark = dark
        }
    }

    public struct DualColor: Equatable, Sendable {
        public let light: String
        public let dark: String

        public init(light: String, dark: String) {
            self.light = light
            self.dark = dark
        }
    }

    public struct SemanticPair: Equatable, Sendable {
        public let fg: String
        public let container: String

        public init(fg: String, container: String) {
            self.fg = fg
            self.container = container
        }
    }

    public struct SemanticToken: Equatable, Sendable {
        public let light: SemanticPair
        public let dark: SemanticPair

        public init(light: SemanticPair, dark: SemanticPair) {
            self.light = light
            self.dark = dark
        }
    }

    public struct SpacingScale: Equatable, Sendable {
        public let xs: Int
        public let sm: Int
        public let md: Int
        public let lg: Int
        public let xl: Int
        public let xxl: Int

        public init(xs: Int = 4, sm: Int = 8, md: Int = 12, lg: Int = 16, xl: Int = 24, xxl: Int = 32) {
            self.xs = xs
            self.sm = sm
            self.md = md
            self.lg = lg
            self.xl = xl
            self.xxl = xxl
        }
    }

    public struct RadiusScale: Equatable, Sendable {
        public let sm: Int
        public let md: Int
        public let lg: Int
        public let xl: Int
        public let full: Int

        public init(sm: Int = 4, md: Int = 8, lg: Int = 12, xl: Int = 16, full: Int = 9999) {
            self.sm = sm
            self.md = md
            self.lg = lg
            self.xl = xl
            self.full = full
        }
    }

    public static let themes: [String: ThemeToken] = [
        "deepseek": ThemeToken(
            id: "deepseek",
            label: "DeepSeek",
            light: ThemePaletteHex(bg: "#fcfcfc", bubble: "#eeeeee", card: "#ffffff", text: "#141414", user: "#070707", userText: "#fcfcfc", accent: "#4d6bfe"),
            dark: ThemePaletteHex(bg: "#141414", bubble: "#262626", card: "#1f1f1f", text: "#f2f2f2", user: "#f2f2f2", userText: "#141414", accent: "#5b7bff")
        ),
        "mono": ThemeToken(
            id: "mono",
            label: "Mono",
            light: ThemePaletteHex(bg: "#ffffff", bubble: "#f0f0f0", card: "#ffffff", text: "#0d0d0d", user: "#0d0d0d", userText: "#ffffff", accent: "#0d0d0d"),
            dark: ThemePaletteHex(bg: "#0f0f0f", bubble: "#242424", card: "#1c1c1c", text: "#f4f4f4", user: "#f4f4f4", userText: "#0f0f0f", accent: "#f4f4f4")
        ),
        "paper": ThemeToken(
            id: "paper",
            label: "Paper",
            light: ThemePaletteHex(bg: "#faf9f5", bubble: "#ebe7dc", card: "#ffffff", text: "#1f1e1b", user: "#2b2a26", userText: "#faf9f5", accent: "#d97757"),
            dark: ThemePaletteHex(bg: "#1f1e1b", bubble: "#34322d", card: "#2a2925", text: "#f3f0e8", user: "#f3f0e8", userText: "#1f1e1b", accent: "#e08a6d")
        ),
        "moonlight": ThemeToken(
            id: "moonlight",
            label: "Moonlight",
            light: ThemePaletteHex(bg: "#f7f9fc", bubble: "#e5ebf5", card: "#ffffff", text: "#121826", user: "#1e3a8a", userText: "#ffffff", accent: "#1e86ff"),
            dark: ThemePaletteHex(bg: "#0b1020", bubble: "#1a2340", card: "#141c33", text: "#e8edf7", user: "#3b6fd8", userText: "#ffffff", accent: "#4f9dff")
        ),
        // 0.4.3 新增的第五套内置主题（dsbot043-appearance；网页端另带 serif 回复字体，各端只取配色）
        "fei": ThemeToken(
            id: "fei",
            label: "Fei",
            light: ThemePaletteHex(bg: "#faf6ee", bubble: "#efe8db", card: "#fdfbf7", text: "#211f1b", user: "#e2eeec", userText: "#163f46", accent: "#1e8294"),
            dark: ThemePaletteHex(bg: "#1d1c19", bubble: "#2d2b26", card: "#27251f", text: "#f2ede3", user: "#1f4a51", userText: "#e6f1f0", accent: "#3fa9ba")
        ),
    ]

    public static let accents: [AccentToken] = [
        AccentToken(name: "deepseek", light: "#4D6BFE", dark: "#6A84FF"),
        AccentToken(name: "charcoal", light: "#141416", dark: "#F1F2F4"),
        AccentToken(name: "graphite", light: "#2D2D2D", dark: "#D6D6DA"),
        AccentToken(name: "rose", light: "#EC2F6B", dark: "#FF5A7A"),
        AccentToken(name: "sky", light: "#0AA8D6", dark: "#2EE6E0"),
        AccentToken(name: "tangerine", light: "#FF6900", dark: "#FF8A2E"),
        AccentToken(name: "cobalt", light: "#082DFF", dark: "#5C78FF"),
    ]

    public static let botColors: [String: DualColor] = [
        "red": DualColor(light: "#E53935", dark: "#EF5350"),
        "orange": DualColor(light: "#FB8C00", dark: "#FFA726"),
        "yellow": DualColor(light: "#FDD835", dark: "#FFEE58"),
        "green": DualColor(light: "#43A047", dark: "#66BB6A"),
        "cyan": DualColor(light: "#00ACC1", dark: "#26C6DA"),
        "blue": DualColor(light: "#1E88E5", dark: "#42A5F5"),
        "violet": DualColor(light: "#8E24AA", dark: "#BA68C8"),
        "magenta": DualColor(light: "#D81B60", dark: "#EC407A"),
        "gray": DualColor(light: "#757575", dark: "#9E9E9E"),
        "deepseek": DualColor(light: "#4D6BFE", dark: "#6A84FF"),
    ]

    public static let semantic: [String: SemanticToken] = [
        "success": SemanticToken(
            light: SemanticPair(fg: "#166534", container: "#DCFCE7"),
            dark: SemanticPair(fg: "#4ADE80", container: "#143522")
        ),
        "warning": SemanticToken(
            light: SemanticPair(fg: "#92400E", container: "#FEF3C7"),
            dark: SemanticPair(fg: "#FBBF24", container: "#3A280C")
        ),
        "danger": SemanticToken(
            light: SemanticPair(fg: "#B91C1C", container: "#FEE2E2"),
            dark: SemanticPair(fg: "#F87171", container: "#3B1518")
        ),
        "info": SemanticToken(
            light: SemanticPair(fg: "#1D4ED8", container: "#DBEAFE"),
            dark: SemanticPair(fg: "#60A5FA", container: "#162A4A")
        ),
        "link": SemanticToken(
            light: SemanticPair(fg: "#2563EB", container: "#EFF6FF"),
            dark: SemanticPair(fg: "#7CA2FF", container: "#192647")
        ),
        "diffAdd": SemanticToken(
            light: SemanticPair(fg: "#166534", container: "#DCFCE7"),
            dark: SemanticPair(fg: "#6EE7B7", container: "#123526")
        ),
        "diffRemove": SemanticToken(
            light: SemanticPair(fg: "#991B1B", container: "#FEE2E2"),
            dark: SemanticPair(fg: "#FCA5A5", container: "#3B1619")
        ),
    ]

    public static let spacing = SpacingScale()
    public static let radius = RadiusScale()

    /// Bot 颜色名 → 令牌（charcoal/graphite 归一 gray；未知为 nil）。
    public static func botColor(_ name: String?) -> DualColor? {
        let lowered = name?.lowercased()
        let canonical = (lowered == "charcoal" || lowered == "graphite") ? "gray" : lowered
        guard let key = canonical else { return nil }
        return botColors[key]
    }

    /// Bot 颜色名 → #rrggbb：charcoal/graphite 归一 gray；未知色名回退 fallback（空串表示无匹配）。
    public static func botColorHex(_ name: String?, dark: Bool, fallback: String) -> String {
        guard let token = botColor(name) else { return fallback }
        return dark ? token.dark : token.light
    }

    /// #rrggbb → 0xRRGGBB。
    public static func parseRgb(_ hex: String) -> Int {
        let body = hex.hasPrefix("#") ? String(hex.dropFirst()) : hex
        return Int(body, radix: 16) ?? 0
    }

    /// WCAG 2.1 对比度比值（复用 TeamPrefs.luminance）。
    public static func contrastRatio(_ fgHex: String, _ bgHex: String) -> Double {
        let l1 = TeamPrefs.luminance(parseRgb(fgHex))
        let l2 = TeamPrefs.luminance(parseRgb(bgHex))
        let lighter = Swift.max(l1, l2)
        let darker = Swift.min(l1, l2)
        return (lighter + 0.05) / (darker + 0.05)
    }
}
