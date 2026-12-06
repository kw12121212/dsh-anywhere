import Foundation

/// 团队偏好（macos-prefs-appearance，对齐 Android TeamPrefs）：state.prefs 解码与缺省、
/// 网页端主题配色表、强调色与深色映射、General 高级项（记忆自动召回、记忆容量上限、命令转后台秒数）
/// 范围校验与 set-prefs 请求体。缺省、范围与配色复刻 ds-bot 0.3.10 的 channel.js setPrefs、
/// constants.js、memory-entries.js 与 client themes.js / inks.js / GeneralPage。
/// 明暗由本机外观决定，团队偏好只决定配色。
public enum TeamPrefs {
    public static let memoryLimitMin = 1_000
    public static let memoryLimitMax = 200_000
    public static let defaultGroupMemoryLimit = 12_000
    public static let defaultBotMemoryLimit = 8_000
    public static let defaultTeamMemoryLimit = 4_000
    public static let backgroundAfterMinSec = 0
    public static let backgroundAfterMaxSec = 600
    public static let defaultBackgroundAfterSec = 5

    /// 记忆容量上限作用域（顺序对齐 0.3.10 client.js MEMORY_SIZES）。
    public enum MemoryScope: String, CaseIterable, Equatable, Sendable {
        case group
        case bot
        case team

        public var key: String { rawValue }

        public var defaultSize: Int {
            switch self {
            case .group: return defaultGroupMemoryLimit
            case .bot: return defaultBotMemoryLimit
            case .team: return defaultTeamMemoryLimit
            }
        }
    }

    public struct MemoryLimits: Equatable, Sendable {
        public var group: Int
        public var bot: Int
        public var team: Int

        public init(group: Int = defaultGroupMemoryLimit, bot: Int = defaultBotMemoryLimit, team: Int = defaultTeamMemoryLimit) {
            self.group = group
            self.bot = bot
            self.team = team
        }

        public func of(_ scope: MemoryScope) -> Int {
            switch scope {
            case .group: return group
            case .bot: return bot
            case .team: return team
            }
        }

        public var isDefault: Bool {
            group == defaultGroupMemoryLimit && bot == defaultBotMemoryLimit && team == defaultTeamMemoryLimit
        }
    }

    public static let defaultMemoryLimits = MemoryLimits()

    public enum NumberParse: Equatable, Sendable {
        case valid(value: Int)
        case invalid(message: String)
    }

    public struct Prefs: Equatable, Sendable {
        /// 主题标识（未知标识原样保留，配色回退 deepseek）。
        public var theme: String
        /// #rrggbb；nil 为主题默认。
        public var accent: String?
        public var layout: String
        public var motion: String
        public var enterToSend: Bool
        public var defaultBotModel: String?
        /// 自动带上相关记忆（缺省 true；服务端仅在 false 时落盘）。
        public var memoryAutoRecall: Bool
        /// 群 / Bot / 团队记忆主文件字符上限（缺省 12000 / 8000 / 4000）。
        public var memoryLimits: MemoryLimits
        /// 命令转后台等待秒数（缺省 5；0 表示立即转后台，范围 0–600）。
        public var backgroundAfterSec: Int

        public init(theme: String = "deepseek", accent: String? = nil, layout: String = "bubble",
                    motion: String = "normal", enterToSend: Bool = true, defaultBotModel: String? = nil,
                    memoryAutoRecall: Bool = true, memoryLimits: MemoryLimits = TeamPrefs.defaultMemoryLimits,
                    backgroundAfterSec: Int = TeamPrefs.defaultBackgroundAfterSec) {
            self.theme = theme
            self.accent = accent
            self.layout = layout
            self.motion = motion
            self.enterToSend = enterToSend
            self.defaultBotModel = defaultBotModel
            self.memoryAutoRecall = memoryAutoRecall
            self.memoryLimits = memoryLimits
            self.backgroundAfterSec = backgroundAfterSec
        }

        public var flat: Bool { layout == "flat" }
        public var quiet: Bool { motion == "quiet" }
        public var hasCustomAdvanced: Bool {
            !memoryAutoRecall || !memoryLimits.isDefault || backgroundAfterSec != TeamPrefs.defaultBackgroundAfterSec
        }
    }

    public static let defaults = Prefs()

    /// 一套配色（0xRRGGBB）。
    public struct Palette: Equatable, Sendable {
        public let bg: Int
        public let bubble: Int
        public let card: Int
        public let text: Int
        public let user: Int
        public let userText: Int
        public let accent: Int

        public init(bg: Int, bubble: Int, card: Int, text: Int, user: Int, userText: Int, accent: Int) {
            self.bg = bg
            self.bubble = bubble
            self.card = card
            self.text = text
            self.user = user
            self.userText = userText
            self.accent = accent
        }

        public func with(accent: Int) -> Palette {
            Palette(bg: bg, bubble: bubble, card: card, text: text, user: user, userText: userText, accent: accent)
        }
    }

    struct Theme: Sendable {
        let label: String
        let light: Palette
        let dark: Palette
    }

    /// #rrggbb 严格校验（7 字节：# + 六个十六进制）。
    static func accentValid(_ a: String) -> Bool {
        guard a.utf8.count == 7, a.hasPrefix("#") else { return false }
        return a.dropFirst().allSatisfy { $0.isHexDigit && $0.isASCII }
    }

    static func hex(_ s: String) -> Int {
        Int(String(s.dropFirst(s.hasPrefix("#") ? 1 : 0)), radix: 16) ?? 0
    }

    static func pal(_ bg: String, _ bubble: String, _ card: String, _ text: String, _ user: String, _ userText: String, _ accent: String) -> Palette {
        Palette(bg: hex(bg), bubble: hex(bubble), card: hex(card), text: hex(text), user: hex(user), userText: hex(userText), accent: hex(accent))
    }

    /// 网页端 themes.js 的主题（0.4.3 起五套，与 DesignTokens.themes 一致）。
    static let themes: [String: Theme] = [
        "deepseek": Theme(
            label: "DeepSeek",
            light: pal("#fcfcfc", "#eeeeee", "#ffffff", "#141414", "#070707", "#fcfcfc", "#4d6bfe"),
            dark: pal("#141414", "#262626", "#1f1f1f", "#f2f2f2", "#f2f2f2", "#141414", "#5b7bff")
        ),
        "mono": Theme(
            label: "Mono",
            light: pal("#ffffff", "#f0f0f0", "#ffffff", "#0d0d0d", "#0d0d0d", "#ffffff", "#0d0d0d"),
            dark: pal("#0f0f0f", "#242424", "#1c1c1c", "#f4f4f4", "#f4f4f4", "#0f0f0f", "#f4f4f4")
        ),
        "paper": Theme(
            label: "Paper",
            light: pal("#faf9f5", "#ebe7dc", "#ffffff", "#1f1e1b", "#2b2a26", "#faf9f5", "#d97757"),
            dark: pal("#1f1e1b", "#34322d", "#2a2925", "#f3f0e8", "#f3f0e8", "#1f1e1b", "#e08a6d")
        ),
        "moonlight": Theme(
            label: "Moonlight",
            light: pal("#f7f9fc", "#e5ebf5", "#ffffff", "#121826", "#1e3a8a", "#ffffff", "#1e86ff"),
            dark: pal("#0b1020", "#1a2340", "#141c33", "#e8edf7", "#3b6fd8", "#ffffff", "#4f9dff")
        ),
        // 0.4.3 新增的第五套内置主题（dsbot043-appearance）。
        "fei": Theme(
            label: "Fei",
            light: pal("#faf6ee", "#efe8db", "#fdfbf7", "#211f1b", "#e2eeec", "#163f46", "#1e8294"),
            dark: pal("#1d1c19", "#2d2b26", "#27251f", "#f2ede3", "#1f4a51", "#e6f1f0", "#3fa9ba")
        ),
    ]

    public static var themeIds: [String] { ["deepseek", "mono", "paper", "moonlight", "fei"] }

    public static func themeLabel(_ id: String) -> String {
        themes[id]?.label ?? id
    }

    /// 网页端 ACCENT_INKS：(名称, 浅色首色, 深色第二色)。
    public static let accents: [(name: String, light: String, dark: String)] = [
        ("deepseek", "#4D6BFE", "#6A84FF"),
        ("charcoal", "#141416", "#F1F2F4"),
        ("graphite", "#2D2D2D", "#D6D6DA"),
        ("rose", "#EC2F6B", "#FF5A7A"),
        ("sky", "#0AA8D6", "#2EE6E0"),
        ("tangerine", "#FF6900", "#FF8A2E"),
        ("cobalt", "#082DFF", "#5C78FF"),
    ]

    static func str(_ o: JsonObject, _ k: String) -> String? {
        o[k].flatMap { $0.stringValue }
    }

    static func intInRange(_ o: JsonObject, _ k: String, _ range: ClosedRange<Int>) -> Int? {
        guard let raw = o[k]?.numberRaw else { return nil }
        if let n = Int(raw) {
            return range.contains(n) ? n : nil
        }
        // 64 位 Swift：Double(Int.max) 上舍入会超 Int.max（trap），先按目标范围夹取再转
        guard let d = Double(raw), d.isFinite, d == d.rounded(),
              d >= Double(range.lowerBound), d <= Double(range.upperBound) else { return nil }
        return Int(d)
    }

    /// 从 state 解码（state.prefs 只含与默认不同的键）；没有 state 时为 nil。
    public static func decode(_ state: JsonObject?) -> Prefs? {
        guard let state else { return nil }
        guard let p = state["prefs"]?.objectValue else { return defaults }
        let limObj = p["memoryLimits"]?.objectValue
        let memoryRange = memoryLimitMin...memoryLimitMax
        let memoryLimits: MemoryLimits
        if let limObj {
            memoryLimits = MemoryLimits(
                group: intInRange(limObj, MemoryScope.group.key, memoryRange) ?? defaultGroupMemoryLimit,
                bot: intInRange(limObj, MemoryScope.bot.key, memoryRange) ?? defaultBotMemoryLimit,
                team: intInRange(limObj, MemoryScope.team.key, memoryRange) ?? defaultTeamMemoryLimit
            )
        } else {
            memoryLimits = defaultMemoryLimits
        }
        return Prefs(
            theme: (str(p, "theme").flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0 }) ?? defaults.theme,
            // #rrggbb（不依赖正则：ICU 的 $ 会放过末尾换行，与 Kotlin matches 语义不同）
            accent: str(p, "accent").flatMap { a in accentValid(a) ? a : nil },
            layout: str(p, "layout") == "flat" ? "flat" : "bubble",
            motion: (str(p, "motion").flatMap { $0 == "quiet" || $0 == "lively" ? $0 : nil }) ?? "normal",
            enterToSend: p["enterToSend"]?.boolValue != false,
            defaultBotModel: str(p, "defaultBotModel"),
            memoryAutoRecall: p["memoryAutoRecall"]?.boolValue != false,
            memoryLimits: memoryLimits,
            backgroundAfterSec: intInRange(p, "backgroundAfterSec", backgroundAfterMinSec...backgroundAfterMaxSec) ?? defaultBackgroundAfterSec
        )
    }

    /// 配色：按本机明暗取主题对应一组（未知主题回退 deepseek）；有强调色时覆盖，深色下 ACCENT_INKS 首色映射为第二色
    /// （网页端 darkAccent），其他自定义颜色两种明暗都原样用。
    public static func palette(_ prefs: Prefs, dark: Bool) -> Palette {
        let theme = themes[prefs.theme] ?? themes["deepseek"]!
        let base = dark ? theme.dark : theme.light
        guard let accent = prefs.accent else { return base }
        // 严格相等（与网页端 darkAccent 的 === 一致）：取色器得到的小写值算自定义色，深色下原样显示
        let mapped = dark ? (accents.first { $0.light == accent }?.dark ?? accent) : accent
        return base.with(accent: hex(mapped))
    }

    /// 网页端的深色墨（accentInk 的 DARK_INK）。
    public static let darkInk = 0x141414

    /// WCAG 相对亮度（与网页端 luminance 相同）。
    public static func luminance(_ rgb: Int) -> Double {
        // 拆显式步骤：链式 map 在 CI 编译器会超时（type-check in reasonable time）
        var channels: [Double] = []
        for shift in [16, 8, 0] {
            let raw = Double((rgb >> shift) & 0xFF) / 255.0
            let linear = raw <= 0.04045 ? raw / 12.92 : pow((raw + 0.055) / 1.055, 2.4)
            channels.append(linear)
        }
        return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]
    }

    /// 强调色上的文字色：与深色墨、白色中对比度较高者（照搬网页端 accentInk）。返回 0xRRGGBB。
    public static func inkOnAccent(_ rgb: Int) -> Int {
        let l = luminance(rgb) + 0.05
        return l * l > 1.05 * (luminance(darkInk) + 0.05) ? darkInk : 0xFFFFFF
    }

    /// 预设强调色（ACCENTS 首色严格相等）；网页端取色器选的其他颜色为 nil（自定义）。
    public static func presetAccent(_ accent: String?) -> String? {
        guard let accent else { return nil }
        return accents.first { $0.light == accent }?.name
    }

    public static func accentLabel(_ name: String) -> String {
        switch name {
        case "deepseek": return "DeepSeek"
        case "charcoal": return I18n.tr("炭黑", "Charcoal")
        case "graphite": return I18n.tr("石墨", "Graphite")
        case "rose": return I18n.tr("玫红", "Rose")
        case "sky": return I18n.tr("天蓝", "Sky")
        case "tangerine": return I18n.tr("橘橙", "Tangerine")
        case "cobalt": return I18n.tr("钴蓝", "Cobalt")
        default: return name
        }
    }

    public static func motionLabel(_ m: String) -> String {
        switch m {
        case "quiet": return I18n.tr("安静", "Quiet")
        case "lively": return I18n.tr("活泼", "Lively")
        default: return I18n.tr("普通", "Normal")
        }
    }

    public static func layoutLabel(_ l: String) -> String {
        l == "flat" ? I18n.tr("平铺", "Flat") : I18n.tr("气泡", "Bubbles")
    }

    public static func memoryScopeLabel(_ scope: MemoryScope) -> String {
        switch scope {
        case .group: return I18n.tr("群记忆容量", "Group memory size")
        case .bot: return I18n.tr("Bot 记忆容量", "Bot memory size")
        case .team: return I18n.tr("团队记忆容量", "Team memory size")
        }
    }

    static func digitsOnly(_ s: String) -> Bool {
        !s.isEmpty && s.allSatisfy { $0.isASCII && $0.isNumber }
    }

    /// 本地校验记忆容量上限（1000–200000 整数）：避免非法值被服务端过滤并静默删除全部 memoryLimits。
    public static func parseMemoryLimit(_ input: String) -> NumberParse {
        let trimmed = input.trimmingCharacters(in: .whitespacesAndNewlines)
        let n = digitsOnly(trimmed) ? Int(trimmed) : nil
        if let n, (memoryLimitMin...memoryLimitMax).contains(n) {
            return .valid(value: n)
        }
        return .invalid(message: I18n.tr("请输入 \(memoryLimitMin)–\(memoryLimitMax) 之间的整数。",
                                          "Enter a whole number from \(memoryLimitMin) to \(memoryLimitMax)."))
    }

    /// 本地校验命令转后台秒数（0–600 整数，0 表示立即转后台）。
    public static func parseBackgroundAfterSec(_ input: String) -> NumberParse {
        let trimmed = input.trimmingCharacters(in: .whitespacesAndNewlines)
        let n = digitsOnly(trimmed) ? Int(trimmed) : nil
        if let n, (backgroundAfterMinSec...backgroundAfterMaxSec).contains(n) {
            return .valid(value: n)
        }
        return .invalid(message: I18n.tr("请输入 \(backgroundAfterMinSec)–\(backgroundAfterMaxSec) 之间的整数（秒）。",
                                          "Enter a whole number from \(backgroundAfterMinSec) to \(backgroundAfterMaxSec) seconds."))
    }

    public enum Requests {
        public static func theme(_ id: String) -> String { "{\"theme\":" + JsonString.of(id) + "}" }
        /// nil = 主题默认（清除）。
        public static func accent(_ hex: String?) -> String { "{\"accent\":" + (hex.map(JsonString.of) ?? "null") + "}" }
        public static func layout(_ l: String) -> String { "{\"layout\":" + JsonString.of(l) + "}" }
        public static func motion(_ m: String) -> String { "{\"motion\":" + JsonString.of(m) + "}" }
        public static func enterToSend(_ on: Bool) -> String { "{\"enterToSend\":\(on)}" }
        /// nil = 跟随 DSH 默认（清除）。
        public static func defaultBotModel(_ ref: String?) -> String { "{\"defaultBotModel\":" + (ref.map(JsonString.of) ?? "null") + "}" }
        public static func memoryAutoRecall(_ on: Bool) -> String { "{\"memoryAutoRecall\":\(on)}" }
        /// 只发单个作用域，服务端浅合并进 state.prefs.memoryLimits；禁止构造越界值以防服务端静默清空全部上限。
        public static func memoryLimit(_ scope: MemoryScope, _ chars: Int) -> String {
            precondition((memoryLimitMin...memoryLimitMax).contains(chars),
                         "Memory limit must be in \(memoryLimitMin)...\(memoryLimitMax), got \(chars)")
            return "{\"memoryLimits\":{" + JsonString.of(scope.key) + ":\(chars)}}"
        }
        /// nil = 删除键恢复默认 5 秒。
        public static func backgroundAfterSec(_ seconds: Int?) -> String {
            if let seconds {
                precondition((backgroundAfterMinSec...backgroundAfterMaxSec).contains(seconds),
                             "Background wait must be in \(backgroundAfterMinSec)...\(backgroundAfterMaxSec), got \(seconds)")
            }
            return "{\"backgroundAfterSec\":\(seconds.map(String.init) ?? "null")}"
        }
        /// 仅还原 General 高级项为默认，绝不触碰外观、布局、消息宽度、Enter 键与默认模型。
        public static func resetAdvanced() -> String {
            "{\"memoryAutoRecall\":true,\"memoryLimits\":null,\"backgroundAfterSec\":null}"
        }
    }
}
