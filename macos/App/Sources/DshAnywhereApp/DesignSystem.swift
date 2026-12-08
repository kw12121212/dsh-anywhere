import AppKit
import DshCore
import SwiftUI

// MARK: - 设计系统（macos-design-tokens）

/// App 视觉基准的唯一出处（tech macos-app-color-literals-in-design-system）：
/// Color(red:green:blue:) 字面量与颜色名→Color 映射只允许出现在本文件；
/// 取值全部由 DshCore DesignTokens（testdata/design/tokens.json 锁定）派生，
/// 团队主题与强调色由调用侧以 TeamPrefs.palette 计算后应用（本模块不感知团队偏好的取值）。

/// 0xRRGGBB → Color：统一替代散落各处的 Color(red:green:blue:) 拼色。
func colorFromRgb(_ rgb: Int) -> Color {
    Color(red: Double((rgb >> 16) & 0xFF) / 255, green: Double((rgb >> 8) & 0xFF) / 255, blue: Double(rgb & 0xFF) / 255)
}

/// #rrggbb ×2 → 随系统明暗自动切换的 Color（AppKit dynamic provider；浅色为缺省）。
private func dynamicColor(lightHex: String, darkHex: String) -> Color {
    let light = NSColor(colorFromRgb(DesignTokens.parseRgb(lightHex)))
    let dark = NSColor(colorFromRgb(DesignTokens.parseRgb(darkHex)))
    return Color(nsColor: NSColor(name: nil) { appearance in
        appearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua ? dark : light
    })
}

/// 单一 Bot 颜色映射（取代 TeamSidebarView.entryColor、ManageViews.manageColor、
/// ChatView.speakerDotColor、RoomChatView.dotColor 四份）：颜色名（DS-Bot 经典色系）→
/// 头像圈/名字/色点色；charcoal/graphite 归一 gray，未知色名回退调用侧给出的 fallback。
enum BotPalette {
    static func color(_ name: String?, fallback: Color) -> Color {
        guard let token = DesignTokens.botColor(name) else { return fallback }
        return dynamicColor(lightHex: token.light, darkHex: token.dark)
    }

    /// Bot 外观展示色（选色器圆点、Bot 详情头像圈、头像库回退圈）：令牌色优先，
    /// 令牌未覆盖的 Bot 外观 12 色名（black/brown/aurora 等）回退 DshCore BotManage.colorRgb
    /// 的网页端经典色（含未知名/nil 的中性灰），保证候选可辨识——与 Android 选色器同源。
    static func displayColor(_ name: String?) -> Color {
        if let token = DesignTokens.botColor(name) {
            return dynamicColor(lightHex: token.light, darkHex: token.dark)
        }
        return colorFromRgb(BotManage.colorRgb(name))
    }

    /// 强调色候选墨点（偏好分页）：#rrggbb 直取（含深色变体选择），换算只在设计系统内。
    static func accentSwatch(_ hex: String) -> Color {
        colorFromRgb(DesignTokens.parseRgb(hex))
    }

    /// 任意十六进制颜色串 → Color（支持 #rgb 三位短写；非法值回退中性灰）。
    static func hexColor(_ hex: String?) -> Color {
        guard var body = hex?.dropFirst(hex?.hasPrefix("#") == true ? 1 : 0).uppercased() else { return Surface.fallbackInk }
        if body.count == 3, body.allSatisfy(\.isHexDigit) {
            body = String(body.map { "\($0)\($0)" }.joined())
        }
        guard body.count == 6, body.allSatisfy(\.isHexDigit) else { return Surface.fallbackInk }
        return colorFromRgb(DesignTokens.parseRgb(String(body)))
    }

    /// 形象头像的着色（macos-avatar-marks）：命名颜色按本机明暗取变体，#rrggbb 原样，未知名回退灰。
    static func markInk(_ color: String?, dark: Bool) -> Color {
        hexColor(AvatarShapes.inkHex(color, dark: dark))
    }
}

/// 字号刻度的唯一出处（macos-web-typography；tech macos-type-scale-in-design-system）：
/// 对齐网页端 DS Bot 的排版——对话正文 16 点、界面文字 14/13/12/11 点。
/// 主窗口文字一律从这里取字号；系统默认的 13 点正文与 .caption/.caption2 等系统小字号
/// 比网页端小一档，新代码不得再用。名字不叫 Type 是为了避开 Swift 的元类型写法 `T.Type`。
enum TypeScale {
    // 对话内容
    /// 对话正文、Markdown 段落与输入文字（网页端 16px）。
    static let content = Font.system(size: 16)
    /// 正文附加行距：系统字体 16 点的行高为 19 点，补 7 点即网页端的 26px 行高。
    static let contentLineSpacing: CGFloat = 7
    /// 用户气泡的行距：网页端用户气泡为 16px/24px，补 5 点。
    static let userLineSpacing: CGFloat = 5
    /// 正文强调（Markdown 加粗、列表项文字）。
    static let contentStrong = Font.system(size: 16, weight: .semibold)
    static let h1 = Font.system(size: 23, weight: .bold)
    static let h2 = Font.system(size: 21, weight: .bold)
    static let h3 = Font.system(size: 20, weight: .bold)
    static let h4 = Font.system(size: 16, weight: .semibold)
    /// 代码块：网页端 11px 在 Mac 上偏小，取规格要求的不小于 12 点（macos-bot-chat-shell）。
    static let code = Font.system(size: 12, design: .monospaced)
    /// 行内代码：随正文取 14 点等宽，避免 16 点等宽字撑高行。
    static let inlineCode = Font.system(size: 14, design: .monospaced)
    static let table = Font.system(size: 14)
    static let tableHead = Font.system(size: 14, weight: .semibold)

    // 界面
    /// 窗口、设置与各工具窗口的默认正文（网页端 14px）。
    static let windowBody = Font.system(size: 14)
    static let windowBodyStrong = Font.system(size: 14, weight: .medium)
    /// 侧栏条目名、聊天卡片标题（网页端 14px）。
    static let listName = Font.system(size: 14)
    /// 列表摘要、状态行（网页端 13px）。
    static let secondary = Font.system(size: 13)
    static let secondaryStrong = Font.system(size: 13, weight: .medium)
    /// 分组头、按钮与次要说明（网页端 12px）。
    static let caption = Font.system(size: 12)
    static let captionStrong = Font.system(size: 12, weight: .semibold)
    /// 停靠区卡片标题——提问、审批、密钥请求等待处理卡的题干（网页端 .bt-q-title：15px/600）。
    static let cardTitle = Font.system(size: 15, weight: .semibold)
    /// 时间戳与角标（网页端 11px）。
    static let micro = Font.system(size: 11)
    /// 侧栏顶部的应用名（网页端 .bt-brand：15px 半粗）。
    static let brand = Font.system(size: 15, weight: .semibold)
}

/// 间距与圆角刻度（DesignTokens.spacing / radius）。
enum Metrics {
    static let spaceXS = CGFloat(DesignTokens.spacing.xs)
    static let spaceSM = CGFloat(DesignTokens.spacing.sm)
    static let spaceMD = CGFloat(DesignTokens.spacing.md)
    static let spaceLG = CGFloat(DesignTokens.spacing.lg)
    static let spaceXL = CGFloat(DesignTokens.spacing.xl)
    static let spaceXXL = CGFloat(DesignTokens.spacing.xxl)
    static let radiusSM = CGFloat(DesignTokens.radius.sm)
    static let radiusMD = CGFloat(DesignTokens.radius.md)
    static let radiusLG = CGFloat(DesignTokens.radius.lg)
    static let radiusXL = CGFloat(DesignTokens.radius.xl)
    /// 网页端圆角刻度里大于 xl 的两档：20 用于卡片状面板，22 是输入卡（网页端 DS Bot 实测）。
    static let radiusXXL: CGFloat = 20
    static let radiusComposer: CGFloat = 22
    /// 侧栏条目行高与头像尺寸（网页端 DS Bot 实测）。
    static let sidebarRowHeight: CGFloat = 54
    static let sidebarAvatar: CGFloat = 36
    /// 对话内容列最大宽度（网页端 --bt-chat-w: min(960px, 100%)）与输入卡最大宽度。
    static let chatColumnWidth: CGFloat = 960
    static let composerMaxWidth: CGFloat = 992
    /// 消息之间的间距（网页端 --bt-flow-gap: 12px）与气泡内边距（7px 12px）。
    static let transcriptRowGap: CGFloat = 12
    /// 悬浮聊天名片占据的顶部高度（名片 40 + 上边距 10 + 余量）。
    static let chatCardInset: CGFloat = 58
    static let bubblePaddingV: CGFloat = 7
    static let bubblePaddingH: CGFloat = 12
}

// MARK: - 表面色（macos-web-typography）

/// 侧栏与对话区的表面色：由团队主题调色板（TeamPrefs.palette，与网页端 DS Bot 主题同源）派生，
/// 随本机明暗自动取对应变体；取值用的 Color 字面量只出现在本文件。
enum Surface {
    /// 两个 0xRRGGBB 按比例混合（t 取向 b）。
    private static func blend(_ a: Int, _ b: Int, _ t: Double) -> Int {
        func channel(_ shift: Int) -> Int {
            let x = Double((a >> shift) & 0xFF)
            let y = Double((b >> shift) & 0xFF)
            return Int((x + (y - x) * t).rounded())
        }
        return (channel(16) << 16) | (channel(8) << 8) | channel(0)
    }

    /// 侧栏底色：背景与气泡色按 0.4 混合（网页端 SIDEBAR_TINT，五套主题逐通道误差不超过 3）。
    static func sidebarFill(_ palette: TeamPrefs.Palette) -> Color {
        colorFromRgb(blend(palette.bg, palette.bubble, 0.4))
    }

    /// 对话区底色。
    static func canvas(_ palette: TeamPrefs.Palette) -> Color { colorFromRgb(palette.bg) }

    /// Bot 气泡底色（团队偏好平铺布局时调用侧不画）。
    static func botBubble(_ palette: TeamPrefs.Palette) -> Color { colorFromRgb(palette.bubble) }

    /// 用户气泡底色与字色（网页端 --bt-user / --bt-user-ink）。
    static func userBubble(_ palette: TeamPrefs.Palette) -> Color { colorFromRgb(palette.user) }
    static func userInk(_ palette: TeamPrefs.Palette) -> Color { colorFromRgb(palette.userText) }

    /// 正文墨色（网页端 --bt-ink）。
    static func ink(_ palette: TeamPrefs.Palette) -> Color { colorFromRgb(palette.text) }

    /// 弱化墨色（网页端 --bt-ink-2 / --bt-ink-3）：次要文字、时间戳。
    static func inkSecondary(_ palette: TeamPrefs.Palette) -> Color { ink(palette).opacity(0.6) }
    static func inkTertiary(_ palette: TeamPrefs.Palette) -> Color { ink(palette).opacity(0.36) }

    /// 发丝线（网页端 --bt-line）与输入卡描边。
    static func hairline(_ palette: TeamPrefs.Palette) -> Color { ink(palette).opacity(0.08) }
    static func inputBorder(_ palette: TeamPrefs.Palette) -> Color { ink(palette).opacity(0.12) }

    /// 悬停与选中行底色（网页端 --bt-hover / --bt-active）。
    static func hoverFill(_ palette: TeamPrefs.Palette) -> Color { ink(palette).opacity(0.09) }
    static func activeFill(_ palette: TeamPrefs.Palette) -> Color { ink(palette).opacity(0.17) }

    /// 待处理点：DS Bot 的星标橙（网页端 .bt-dot-wait / --bt-star）。未读点用团队强调色。
    static let pendingDot = Color(red: 1, green: 0x97 / 255, blue: 0)
    /// 工作中状态点：DS Bot 的工作绿（网页端 --bt-green）。
    static let workingDot = Color(red: 0, green: 0xC9 / 255, blue: 0x72 / 255)
    /// 形象的默认墨色（未取到颜色名时）。
    static let fallbackInk = Color(white: 0.54)

    /// 强调色底上的按钮墨色：强调色偏亮用深墨，否则用白（与网页端 accentInk 的取舍一致）。
    static func accentInk(_ palette: TeamPrefs.Palette) -> Color {
        TeamPrefs.luminance(palette.accent) > 0.4 ? Color(white: 0.08) : .white
    }
}

/// 卡片表面：令牌圆角 + 底色 + 内边距（收敛工具卡、文件条目、只读记录等卡片表面）。
struct CardBackground: ViewModifier {
    var padding: CGFloat = Metrics.spaceMD
    var radius: CGFloat = Metrics.radiusMD
    var fill: Color = Color(nsColor: .controlBackgroundColor)

    func body(content: Content) -> some View {
        content
            .padding(padding)
            .background(RoundedRectangle(cornerRadius: radius).fill(fill))
    }
}

extension View {
    func cardBackground(padding: CGFloat = Metrics.spaceMD, radius: CGFloat = Metrics.radiusMD,
                        fill: Color = Color(nsColor: .controlBackgroundColor)) -> some View {
        modifier(CardBackground(padding: padding, radius: radius, fill: fill))
    }

    /// 行表面：统一行内边距（横 md 纵 sm）。
    func rowStyle(horizontal: CGFloat = Metrics.spaceMD, vertical: CGFloat = Metrics.spaceSM) -> some View {
        padding(.horizontal, horizontal).padding(.vertical, vertical)
    }
}

/// 语义状态色（DesignTokens.semantic 按明暗自适应）：fg 用于文字/图标，container 用于其底色；
/// 浅/深两组 WCAG ≥ 4.5:1 由 DshCore DesignTokensTests 锁定。
enum AppSemantic {
    private static func pair(_ id: String) -> (fg: Color, container: Color) {
        guard let token = DesignTokens.semantic[id] else { return (.primary, Color.primary.opacity(0.08)) }
        return (dynamicColor(lightHex: token.light.fg, darkHex: token.dark.fg),
                dynamicColor(lightHex: token.light.container, darkHex: token.dark.container))
    }

    static var success: (fg: Color, container: Color) { pair("success") }
    static var warning: (fg: Color, container: Color) { pair("warning") }
    static var danger: (fg: Color, container: Color) { pair("danger") }
    static var info: (fg: Color, container: Color) { pair("info") }
    static var link: (fg: Color, container: Color) { pair("link") }
    static var diffAdd: (fg: Color, container: Color) { pair("diffAdd") }
    static var diffRemove: (fg: Color, container: Color) { pair("diffRemove") }
}

/// 团队外观偏好在视图层的取用（macos-design-tokens）：decode 是纯函数，
/// stateRaw 变化随 @Observable 快照自动重算；无 state（未连接）回退 deepseek 默认
///（会话中途失效时 stateRaw 仍在，团队偏好保持）。
extension TeamPrefs {
    /// 当前生效的调色板（按本机明暗）。
    static func currentPalette(_ stateRaw: JsonObject?, dark: Bool) -> TeamPrefs.Palette {
        TeamPrefs.palette(TeamPrefs.decode(stateRaw) ?? TeamPrefs.defaults, dark: dark)
    }
}
