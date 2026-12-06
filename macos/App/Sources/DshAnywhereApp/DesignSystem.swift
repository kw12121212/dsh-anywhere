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
