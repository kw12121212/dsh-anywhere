import Foundation

/// Bot 形象头像（与网页端 DS-Bot `src/client/characters.js` / `inks.js` 对齐，macos-avatar-marks）：
/// 形象表、旧名别名、按 Bot id 取默认形象与颜色的哈希，以及把 SVG 路径解析成 100×100 坐标系折线的纯逻辑。
/// 只含数据与计算，绘制由各端视图层完成。形象墨色（`inks`）是头像专用色板（与网页端 inks.js 同值），
/// 与 testdata/design/tokens.json 的 Bot 身份色（botColors，用于群聊名字与色点）不是同一组值。
public enum AvatarShapes: Sendable {
    public struct Eye: Equatable, Sendable {
        public let cx: Double
        public let cy: Double
        public let width: Double
        public let height: Double
        /// 倾斜角（度，屏幕坐标系顺时针为正）。
        public let tilt: Double

        public init(cx: Double, cy: Double, width: Double, height: Double, tilt: Double) {
            self.cx = cx
            self.cy = cy
            self.width = width
            self.height = height
            self.tilt = tilt
        }
    }

    public struct Layer: Equatable, Sendable {
        public let path: String
        public let fill: String
        public let opacity: Double

        public init(path: String, fill: String, opacity: Double) {
            self.path = path
            self.fill = fill
            self.opacity = opacity
        }
    }

    public struct Shape: Equatable, Sendable {
        public let id: String
        /// viewBox 100×100 的 SVG 路径（M/l/z）。
        public let body: String
        /// 附加图层（如鲸鱼的白肚）。
        public let layers: [Layer]
        /// 眼睛镂空位。
        public let eyes: [Eye]

        public init(id: String, body: String, layers: [Layer], eyes: [Eye]) {
            self.id = id
            self.body = body
            self.layers = layers
            self.eyes = eyes
        }
    }

    /// 形象 viewBox 的边长（坐标单位）。
    public static let viewBoxSize: Double = 100
    /// 未设置形象且无 id 可哈希时的兜底形象。
    public static let fallbackShape = "gumdrop"
    /// 主 Bot 建号时写入 state 的初始外观。
    public static let mainLookShape = "whale"
    public static let mainLookColor = "deepseek"

    /// 仅兼容旧数据的形象（不出现在选形器）。
    public static let legacyShapes: Set<String> = ["magnet", "ring", "gem"]

    /// 旧形象名 → 现名。
    public static let aliases: [String: String] = [
        "zed": "bear", "wave": "octopus", "hex": "bloom", "cushion": "squircle", "dolphin": "whale",
        "turtle": "acorn", "crab": "octopus", "puffer": "cloud", "jelly": "octopus", "starfish": "star",
        "seahorse": "whale",
    ]

    /// 未设置形象时参与哈希的形象池（与网页端 DEFAULT_SHAPES 同序）。
    public static let defaultShapes: [String] = [
        "star", "moon", "cloud", "octopus", "spark", "bear", "puppy", "sprout", "bloom", "squircle",
        "gumdrop", "peanut", "bunny", "kitty", "acorn",
    ]

    /// 外观候选的 12 种颜色名（与网页端 CHARACTER_COLORS 同序）。
    public static let characterColors: [String] = [
        "black", "brown", "red", "orange", "yellow", "green", "cyan", "blue", "violet", "magenta", "gray", "aurora",
    ]

    /// 未设置颜色时参与哈希的颜色池：候选色去掉 black/gray/brown 与渐变色。
    public static var defaultColors: [String] {
        characterColors.filter { !["black", "gray", "brown"].contains($0) && gradients[$0] == nil }
    }

    public struct GradientStop: Equatable, Sendable {
        public let offset: Double
        public let color: String

        public init(offset: Double, color: String) {
            self.offset = offset
            self.color = color
        }
    }

    /// 渐变起止点（形象坐标系，与网页端同值）与渐变色定义。
    public static let gradientStart = Point(x: 18, y: 10)
    public static let gradientEnd = Point(x: 78, y: 92)
    public static let gradients: [String: [GradientStop]] = [
        "aurora": [
            GradientStop(offset: 0, color: "#A4FFB0"),
            GradientStop(offset: 0.42, color: "#00F0E4"),
            GradientStop(offset: 1, color: "#2E9EF7"),
        ],
    ]

    public struct Ink: Equatable, Sendable {
        public let light: String
        public let dark: String

        public init(light: String, dark: String) {
            self.light = light
            self.dark = dark
        }
    }

    /// 形象墨色（浅/深变体，与网页端 inks.js 同值）。
    public static let inks: [String: Ink] = [
        "deepseek": Ink(light: "#4D6BFE", dark: "#6A84FF"),
        "charcoal": Ink(light: "#141416", dark: "#F1F2F4"),
        "graphite": Ink(light: "#2D2D2D", dark: "#D6D6DA"),
        "rose": Ink(light: "#EC2F6B", dark: "#FF5A7A"),
        "sky": Ink(light: "#0AA8D6", dark: "#2EE6E0"),
        "tangerine": Ink(light: "#FF6900", dark: "#FF8A2E"),
        "cobalt": Ink(light: "#082DFF", dark: "#5C78FF"),
        "black": Ink(light: "#000000", dark: "#FFFFFF"),
        "brown": Ink(light: "#9A6B44", dark: "#7C5332"),
        "red": Ink(light: "#FF3E51", dark: "#E02135"),
        "orange": Ink(light: "#FF6B1A", dark: "#FF5E00"),
        "yellow": Ink(light: "#FFB020", dark: "#F59E0B"),
        "green": Ink(light: "#10B981", dark: "#059669"),
        "cyan": Ink(light: "#06B6D4", dark: "#0891B2"),
        "blue": Ink(light: "#2563EB", dark: "#3B82F6"),
        "violet": Ink(light: "#8B5CF6", dark: "#7C3AED"),
        "magenta": Ink(light: "#F43F85", dark: "#E11D74"),
        "gray": Ink(light: "#8A8F98", dark: "#6E737B"),
        "aurora": Ink(light: "#00B8D4", dark: "#2EE6E0"),
    ]

    /// 旧服务商墨色名 → 现名（只在取墨色时映射，不算有效的已设颜色）。
    public static let legacyInks: [String: String] = [
        "kimi": "charcoal", "zai": "graphite", "minimax": "rose", "stepfun": "sky", "mimo": "tangerine", "qwen": "cobalt",
    ]

    /// 全部形象，键序与网页端 CHARACTERS 一致：`body` 为 viewBox 100×100 的 SVG 路径，
    /// `layers` 为附加图层（如鲸鱼的白肚），`eyes` 为眼睛镂空位（中心、宽高、倾斜角）。
    public static let allShapes: [Shape] = [
        Shape(id: "whale", body: "M65.3 20.9l5.1 .1 4.8 .9 4.8 1.7 4.3 2.3 3.8 3.1 3 3.4 2.3 3.8 1.6 4.3 .9 4.3 0 4.8-.8 4.8-1.4 4.3-2.3 4.3-3.2 4.3-3.4 3.3-4.3 3.1-7.2 3.5-7.6 1.7-7.2 .1-9.6-1.6-3.3-1-2.9-1.7-8.8-8.9-6-4.7-3.3-.5-7.7 1.1-4.8-.1-4.7-1.2-1.9-1.2-1-1-.5-1.5 .4-1.4 1.1-1.3 1.9-1.3 4.7-1.5 7.7-.6 1.1-.5 .7-1 0-1.4-2.8-7.2-1.2-5.3-.1-4.3 .4-1.4 .9-1.2 1.9-.2 2 1 2.2 2.3 2.2 3.4 3.2 7.6 1.9 9.7 .5-.1 1.1-7.2 1.8-4.8 3.2-5.2 3.9-4.3 4.9-3.9 5.6-2.9 5.8-1.9z", layers: [
            Layer(path: "M93.3 55.8l1-.3 .1 1.2-2.4 5.3-3.4 4.8-3.8 3.8-4.8 3.4-5.7 2.8-4.8 1.5-4.8 .4 20.1-17.4 5.2-3.7z", fill: "#fff", opacity: 1),
        ], eyes: [Eye(cx: 72.5, cy: 48.4, width: 9.3, height: 23, tilt: -15.8), Eye(cx: 85.6, cy: 43.4, width: 7, height: 22.9, tilt: -21.2)]), // Whale
        Shape(id: "star", body: "M40.1 4.4l1.5-.4 1.9 .1 5.2 1.1 1.9 .9 13.2 14.9 17.1-.8 5.2 1.1 1.8 .9 1.7 1.6 .7 2.4-.4 1.9-9.7 23.6 5.6 23.7 .1 1.9-.6 1.4-2.1 1.8-2.3 .5-19.9-1.8-16.6 15.5-1.9 1-1.9 .3-7-1.5-2.6-2.1-.9-2.4-2.8-24.1-16-13.6-1.1-1.5-.5-1.9 .4-1.9 1.2-1.5 18.9-13.6 7.1-24.6 1-1.7z", layers: [], eyes: [Eye(cx: 53.9, cy: 53.4, width: 7.2, height: 18.8, tilt: -10), Eye(cx: 65.1, cy: 49.2, width: 7.2, height: 18.8, tilt: -10)]), // Star
        Shape(id: "moon", body: "M44.4 4.3l8-.1 11.7 2.5 6.6 2.6 5.6 3.8 5.6 5.7 4.4 7.1 3.1 7.9 1.5 8.5 .1 9.4-1.6 9.4-3.2 8.9-4.9 8.4-5.9 6.8-7 5.4-7.5 3.6-8 1.7-7.5-.2-10.7-2.3-5.8-2.1-5-3-5.3-4.7-4.7-6.1-3.4-7.1-1.6-6.1 .3-4.2 .5-.9 .9-.4 7.5 1.7 6.1 5.3 1.5 0 2.8-1.1 2.5-1.8 2.3-2.3 2.2-3.1 2.7-6.3 .9-7-.9-6.6-1.3-3.1-1.6-2.5-1.8-1.9-1.3-.7-2.8 .9-6.1 3.1-1.9 .4-7-1.6-.7-1.2 .1-1.9 1.1-3.7 2.2-3.8 3.9-4.8 4.3-4.1 4.6-3.2 4.7-2.5 4.7-1.7z", layers: [], eyes: [Eye(cx: 61.3, cy: 54.8, width: 6.9, height: 18.1, tilt: -10), Eye(cx: 72.4, cy: 50.7, width: 6.9, height: 18.1, tilt: -10)]), // Moon
        Shape(id: "cloud", body: "M43.6 11.6l6.7 .1 6.6 1.9 5.3 3.4 7.7 7.9 11.3 2.5 3.6 1.6 3.6 2.5 4.1 4.7 2.6 5.7 .9 6.6-1.1 6.5-1.5 3.6-1.9 2.9-4.9 5.3-17 11.4-6.8 3.5-8.9 2.8-9.5 1.3-13.1 2.5-6.5 .2-5.9-1.1-4.2-1.8-3.6-2.6-2.7-3-2.2-3.6-1.5-4.2-.7-4.1 .2-4.2 1-4.1 1.5-3.6 2.4-3.6 8.6-8.8 1.8-2.5 1.3-2.9 2.5-10.7 1.7-3.6 2.2-3.2 3.5-3.6 3.9-2.7 4.5-1.9z", layers: [], eyes: [Eye(cx: 55.7, cy: 62.2, width: 8.5, height: 20.1, tilt: -10.7), Eye(cx: 74.4, cy: 55.5, width: 6.8, height: 20, tilt: -11.5)]), // Cloud
        Shape(id: "spark", body: "M32.9 4.3l2.9-.2 2.3 1 21.5 19.1 1.5-.7 2.4-2.3 1.9-1.1 2.3-.1 2.1 1.2 1.2 1.7 3.1 7.6 8.4 13.9 2.6 6.5 1.2 6.2-.2 7-1.6 7-3.1 6.4-4.4 5.8-5.3 4.8-6.3 3.9-6.4 2.4-7 1.4-7 .1-6.9-1.2-6.4-2.4-5.8-3.7-5-4.8-3.7-5.5-2.4-6.1-.9-4-.3-4.1 .3-4.6 .8-4.1 2.5-7 6-11 1.8-4.1 .9-3.4 3.4-21.5 1.2-2.5z", layers: [], eyes: [Eye(cx: 60.7, cy: 67.1, width: 8.3, height: 19.7, tilt: -11.2), Eye(cx: 76.9, cy: 61, width: 6.2, height: 19.6, tilt: -12.1)]), // Spark
        Shape(id: "bear", body: "M63.8 4.5l5.2-.4 4.9 1.4 3.9 2.8 2.9 4.4 1 3.2 .1 3.9-.5 2.7-1.7 4.4-.2 2.1 .9 2.2 3.8 4.4 2.6 3.8 1.9 3.9 1.3 3.8 1 4.4 .3 4.9-.3 4.9-1.1 4.9-2.8 7.1-4.3 6.7-5.7 5.9-6.9 4.7-7.6 3.3-7.7 1.8-8.2 .2-7.6-1.3-7.1-2.7-6.6-4.3-5.4-5.5-3.6-6.1-2.5-7.1-.8-7.1 .6-7.1 2.1-7.1-3.5-3.3-2.3-3.8-1.1-4.3 .5-5 1.3-3.2 2.5-3.3 2.9-2.2 3.8-1.5 4.4-.4 3.9 .8 3.8 2 3.2 3.3 7.1-2.9 8.2-2 1.1-.7 .9-1.3 1.3-6.1 2.2-4 3.3-3.1z", layers: [], eyes: [Eye(cx: 62.1, cy: 63.9, width: 9, height: 21.4, tilt: -11.5), Eye(cx: 80.4, cy: 57, width: 6.7, height: 21.3, tilt: -13.3)]), // Bear
        Shape(id: "puppy", body: "M48.2 13.7l4.1 0 4.3 .5 7.7 2.3 3.8-2.2 3.9-.5 3.2 .8 2.8 1.7 2.2 2.7 15 26.4 .8 4.4-.3 2.2-.9 2.2-2.6 3.1-3.8 1.9-3.8 .2-3.9-1.3-3.8 6.5-4.9 5.5-5.5 4.2-6.6 3.2-4.4 1.3-4.3 .8-5 .2-4.3-.4-4.4-1-4.4-1.6-3.8-2-3.9-2.8-.4 .8-1.4 7.1-1.2 2.2-1.9 2-2.7 1.6-2.8 .6-2.7-.1-2.7-.9-2.3-1.5-1.8-2.2-1.2-2.8-.3-2.7 5.5-34.5 1.1-3.2 1.3-1.7 1.8-1.7 4.1-1.6 5.4-7.7 3.4-3.3 3.8-2.8 4.3-2.4 4.4-1.8 4.4-1.1z", layers: [], eyes: [Eye(cx: 58, cy: 51.9, width: 8.8, height: 20.6, tilt: -11.1), Eye(cx: 74.8, cy: 45.6, width: 6.3, height: 20.5, tilt: -12.6)]), // Puppy
        Shape(id: "kitty", body: "M62.4 4.2l1.6-.1 1.5 1.2 7.4 21.3 3.7 6.4 6.2 7.4 3.1 5.9 1.5 4.8 .7 5.3-.2 5.4-1.1 5.3-3 7.4-4.4 6.4-5.3 5.4-6.9 4.6-7.5 3.1-8 1.7-8 .2-7.4-1.4-4.3-1.5-3.7-1.8-3.8-2.5-3.1-2.7-2.7-3-2.5-3.7-1.9-3.7-1.4-4.3-.9-5.3 .1-5.8 1.4-7 1.6-4.2 2-3.8 .8-3.2 .2-20.2 1.1-1.4 1.1-.3 1.1 .3 12.2 9.7 5.9-2.5 8-2.1 3.2-1.8 2.3-2.4 8.3-16z", layers: [], eyes: [Eye(cx: 59.6, cy: 65.1, width: 9.4, height: 22.6, tilt: -11.9), Eye(cx: 77.5, cy: 58.4, width: 7, height: 22.5, tilt: -14)]),
        Shape(id: "bunny", body: "M49.3 4.4l1.5-.4 2 1.2 1.6 2.7 1.2 3.4 1.6 8.9 .2 6-.2 6.4 .6 3 2.4 2.5 5.4 3 3.4 2.4 5.1 5.5 2.4 3.9 1.7 4 1.1 4.4 .4 4.5-.5 5.9-1.6 5.5-2.8 5.4-3.6 4.5-4.6 3.8-4.9 2.7-5.5 1.7-5.9 .7-6-.5-5.4-1.7-4.9-2.5-4.7-3.7-3.8-4.5-2.7-4.9-1.8-5.5-.7-5.9 .6-6.5 1.9-5.9 3.1-5.4 4.6-5.5-.4-2-3.4-8.4-1.8-6.9-.6-6.9 .3-3 .6-2 1.3-1.4 2-.1 2.5 1.5 2.1 2.5 4 6.9 2.1 5.5 1.7 5.9 1.5 2.1 1.8-1.6 .7-2-.4-12.4 1-8.9 1.6-4.9z", layers: [], eyes: [Eye(cx: 59.2, cy: 69.2, width: 8.2, height: 19.3, tilt: -12), Eye(cx: 72.9, cy: 64, width: 5.6, height: 19.1, tilt: -15.4)]),
        Shape(id: "octopus", body: "M41.9 4.2l4.4-.2 4.5 .3 8 2 4 1.7 3.5 2.1 3.4 2.7 2.8 3 2.4 3.3 1.9 3.4 1.5 4 .8 4 .3 4-.3 4.5-.9 4-1.4 4 1.4 1.5 9.8 5.7 1.7 1.5 1.2 1.6 .9 2.3 .4 2.3-.2 2.3-.8 2.3-1.6 2.2-2.2 1.8-2.9 1.1-2.3 .1-2.2-.3-6.6-3.2 2.7 6.2 .2 4-.6 2.3-1.4 2.3-1.8 1.7-1.7 1-4 .8-4-.9-2.8-2-2.3-3.6-.3 .7 .2 5.7-1.6 3.8-1.7 1.8-2 1.3-2.6 .8-2.3 .1-3.4-.9-3-2.3-1.7-2.8-1.3-5.2-.3-.6-.6 .1-3.1 7.9-2 2.9-1.7 1.3-2.3 1-2.3 .4-2.3-.2-2.4-.8-2.4-1.7-1.7-2.3-.9-2.3-.3-2.3 .3-2.2 4.8-13.8 .4-3.4-1.2-3.4-6.9-7.9-3.4-6.4-1.2-4-.6-4 0-4 .5-4.5 1.6-5.2 2.5-5.1 3.2-4.6 4.3-4.3 5-3.7 5.3-2.7 5.7-1.9z", layers: [], eyes: [Eye(cx: 53.6, cy: 44.1, width: 8.6, height: 19.9, tilt: -10), Eye(cx: 71.1, cy: 37.5, width: 6.1, height: 19.9, tilt: -10)]), // Octopus
        Shape(id: "sprout", body: "M63.2 4.1l3 .2 1.2 .8 .7 1.1 .3 1.6-.2 2.1-1.6 4.2-3.6 5-4.7 4.4-4.8 3-5.4 1.7-.3 1.1 .4 2.6 .6 .5 4.7-.1 4.3 .5 6.3 1.7 6.3 3.2 5.7 4.9 4.4 6.1 2.6 6.8 .8 7.4-1.1 7.4-2.4 6.3-3.7 5.7-4.8 5-5.7 4-6.3 2.8-6.9 1.6-6.8 .2-6.8-1-4.8-1.6-4.7-2.5-4.1-3.2-3.5-3.7-2.7-4.2-2-4.7-1.1-4.7-.4-5.3 .6-4.7 1.2-4.8 2.1-4.7 2.8-4.2 3.4-3.9 4.2-3.5 4.8-2.9 5.4-2.3 0-1.6-.2-.4-3.1 1.6-3.7 .7-3.7-.2-3.7-.9-3.1-1.5-2.6-2.1-1.4-2.4 0-2.1 .9-1.6 1.5-1.2 2.6-1 2.7-.4 5.7 .5 6.3 2.6 .3-3.1 1.3-1.9 2.1-.7 2.6 .9 4-5.7 4.4-4.5 5.1-3.3z", layers: [], eyes: [Eye(cx: 59.4, cy: 69.3, width: 8.7, height: 20.6, tilt: -11.1), Eye(cx: 75.5, cy: 63.2, width: 6.3, height: 20.6, tilt: -12.6)]), // Sprout
        Shape(id: "bloom", body: "M45 4.1l3-.1 2.9 .4 2.9 .9 2.8 1.5 2.4 1.9 2.1 2.3 3 5.3 4-1.3 4.6-.4 4.6 .9 4 2 3.7 3.3 2.7 4 1.5 4.6 .4 4.6-.7 4.6-1.9 4.6-2.2 3.3-4.1 3.6-.5 1.1 3.1 4.1 1.6 2.8 1.2 3.5 .6 3.4-.1 4.1-.8 3.4-1.4 3.5-1.9 2.9-2.3 2.5-2.8 2-3 1.5-2.8 .9-3.5 .3-2.8-.2-6.4-2-2.8 4.9-4.1 3.9-5.1 2.5-5.8 .8-4-.6-4-1.7-3.5-2.6-2.5-3.1-2.3-4.6-.9-4.6 .3-5.1 1.4-4.6-6.3-2.6-2.7-2-2.2-2.3-1.8-2.9-1.2-2.9-.8-3.4-.2-3.5 .4-3.4 1.1-3.5 1.8-3.4 2.2-2.9 2.8-2.4 2.9-1.7 3.4-1.2 4.1-.5 .3-.5-.9-5.2 .3-4.6 1.3-4.6 2.4-4.1 2.6-2.8 3.1-2.3 3.5-1.5z", layers: [], eyes: [Eye(cx: 54.2, cy: 55.2, width: 8, height: 18.1, tilt: -10), Eye(cx: 69.4, cy: 49.5, width: 5.1, height: 18.1, tilt: -10)]), // Blossom
        Shape(id: "acorn", body: "M47.6 4l2.1 .6 1.3 1.5 .4 1.5-.4 5.2 .3 .3 8.8-.1 7.7 1 7.3 2.1 5.7 2.9 3.6 2.9 2.6 3 1.8 3.4 .9 3.7 0 4.1-1 3.6-1.7 2.2-3.9 3 2.9 8.3 .9 8.3-.9 8.3-2.7 7.7-4.2 6.8-2.9 3.1-3.2 2.6-6.7 3.8-3.7 1.2-4.1 .8-7.2 0-7.3-1.7-7-3.6-5.9-5.1-4.8-6.3-3.3-7.3-1.8-7.7-.1-8.3-4.5-1.5-2.6-1.7-2.6-4.1-1.1-4.1 0-4.2 1.2-4.1 2.2-4.1 2.8-3.7 5.2-4.6 6.3-3.8 7.2-3.2 8.3-2.3 .9-8.3 1.2-1.4z", layers: [], eyes: [Eye(cx: 63.6, cy: 63.3, width: 9.6, height: 22.7, tilt: -11.9), Eye(cx: 79.5, cy: 57.3, width: 6.5, height: 22.5, tilt: -15.5)]),
        Shape(id: "squircle", body: "M54.5 4.2l3.9-.2 3.7 .3 11.6 2.7 3.1 1.6 2.8 1.9 2.6 2.7 2.2 3.1 2.4 4.8 1.9 5.8 3.7 19.4 .8 11.1-.4 4.7-1 4.7-1.3 3.5-1.8 3.4-4.8 5.8-6.4 4.7-8 4-14.2 5.3-9.5 2.2-7.4 .1-10.5-2.2-5.3-2.5-4.3-3.7-3.3-4.8-2.7-6.3-2.4-9.5-2.8-17.9-.2-7.8 1.3-7.9 2.2-5.3 2.8-4.2 4.1-4.2 4.3-3.1 6.3-3.4 11.6-4.6 7.9-2.7z", layers: [], eyes: [Eye(cx: 52.6, cy: 52.4, width: 8.4, height: 22.1, tilt: -10), Eye(cx: 67.3, cy: 46.9, width: 8.4, height: 22.1, tilt: -10)]), // Squircle
        Shape(id: "gumdrop", body: "M38.7 4.5l4.4-.5 4.6 .8 4.1 1.9 3.7 3.2 23.2 36.6 2.3 5 1.4 5.1 .7 6.4-.7 6.4-1.8 6.1-3.1 5.7-4.1 5.1-5.2 4.2-5.8 3.1-6 1.8-6.4 .6-6.4-.6-6-1.8-5.9-3.1-5.1-4.2-4.1-5.1-3-5.4-1.9-6.4-.7-6 .5-5.9 9-41.6 2-4.1 2.6-3.2 3.4-2.5z", layers: [], eyes: [Eye(cx: 52.1, cy: 40.3, width: 9.7, height: 22.9, tilt: -15.2), Eye(cx: 64.8, cy: 35.6, width: 6.3, height: 23, tilt: -27)]),
        Shape(id: "peanut", body: "M43.5 4l6.6 .7 5.8 2.2 5.4 3.8 4.1 4.7 2 3.8 1.4 4.3 1.3 11.9 1 4.3 1.6 3.8 5.8 10.5 1.4 3.8 .8 4.3 .1 6.2-1 5.7-2.1 5.5-3.2 4.9-4.1 4.3-4.8 3.4-5.6 2.4-5.7 1.3-6.1 .1-5.8-1.1-5.7-2.2-4.7-3.1-4.3-4.1-3.3-4.8-2.5-5.7-1.2-5.7-.1-6.7 1.7-9 .4-4.3-.5-4.7-2.5-9.6-.6-3.8 .2-5.2 1.2-5.2 1.5-3.4 2.2-3.3 2.5-2.9 2.8-2.3 3.4-2.1 3.4-1.4 3.8-.9z", layers: [], eyes: [Eye(cx: 50.9, cy: 31.5, width: 8.7, height: 20.5, tilt: -11.9), Eye(cx: 64.2, cy: 26.5, width: 5.7, height: 20.3, tilt: -16.3)]),
        Shape(id: "saucer", body: "M45 22.7l6.7 .1 6.7 1.9 4.3 2.5 3.5 3.1 2.8 3.5 2.5 4.5 6.8 .9 5.6 1.2 4.5 1.6 3.5 2.1 2.8 2.8 1.3 3.5-.5 3.5-2 3.5-2.6 2.8-3.5 2.8-4.5 2.8-5.1 2.6-12 4.4-13.6 3.1-13.6 1.5-12.6-.3-5.5-.7-5-1.2-4.1-1.6-3.5-2-2.8-3.1-1.1-3 .5-3.5 2-3.6 2.7-3 3.7-2.9 10.3-5.6 .7-5.1 1.5-4.5 2.6-4.5 3.1-3.5 3-2.4 3.5-2 3.5-1.4z", layers: [], eyes: [Eye(cx: 53.6, cy: 45, width: 7.8, height: 18.4, tilt: -14.5), Eye(cx: 66.2, cy: 40.3, width: 5, height: 18.3, tilt: -25.1)]),
        Shape(id: "beacon", body: "M40 4.1l2.7 0 2.5 .9 2 1.7 1.1 2.1 .5 2-.2 2.1-2.1 4.1-.4 1.6 1.5 7.7 9-3.1 4.1-.2 18.5 4 3.1 1.6 2.4 2.3 1.3 2.1 .9 2.6 5.8 33.4-.4 3.1-1.3 3.1-2 2.5-2.6 1.9-41.7 15.7-4.1 .7-19.6-4-3.5-1.9-2.5-2.5-1.2-2.1-.8-2.6-5.7-32.9 .4-3.1 1-2.7 1.7-2.5 2.4-1.9 28.4-10.9-1.5-9.3-.7-1-3.5-3.3-.9-1.9-.4-2 .5-2.6 1.1-2.1 1.7-1.5z", layers: [], eyes: [Eye(cx: 55.5, cy: 65.3, width: 8.4, height: 22.1, tilt: -10), Eye(cx: 74.2, cy: 58.3, width: 8.4, height: 22.1, tilt: -10)]),
        Shape(id: "pebbles", body: "M47.3 4.5l2.7-.4 2.7 .1 13.7 3 4.3 2.1 3.3 3.4 1.3 2.2 1 2.8 2 12-.5 4.3-3.1 7.7 .2 .5 8.4 1.9 2.7 1 3.3 2.1 2.7 2.8 2.4 4.3 1.4 6.5 .1 4.4-.8 3.8-1.3 2.7-2 2.8-2.4 2.2-2.7 1.6-45.5 17-3.3 .6-3.2-.2-19.2-4.2-4.9-2.8-3.4-3.8-1.9-4.4-1.3-7.7 .2-3.2 .8-2.8 1.3-2.7 2-2.7 3.2-2.8 7.9-3.8 2.5-2.2-.4-1.6-5.4-6.1-1.8-3.8-2.3-12.5 .2-3.3 .7-2.7 2.6-4.4 2.2-2 2.2-1.4z", layers: [], eyes: [Eye(cx: 51.2, cy: 34.1, width: 6.9, height: 18.1, tilt: -10), Eye(cx: 66.4, cy: 28.4, width: 6.9, height: 18.1, tilt: -10)]),
        Shape(id: "plus", body: "M44.6 4.3l3.3-.1 11.9 2.5 2.5 1.3 1.3 1.4 .7 1.6 2.1 11.4 4.1-1.2 2.1 0 12.3 2.6 2.8 1.6 1.2 1.5 .7 1.5 3.8 21.6-.5 3.1-1 1.5-1.3 1.3-17 6.6 3.4 20.4-.4 2.5-1.2 2.1-2.3 1.6-19 6.9-2-.2-11.9-2.5-2.5-1.3-1.3-1.4-.7-1.6-2.1-11.4-4.1 1.2-2.1 0-12.3-2.6-2.8-1.6-1.2-1.5-.7-1.5-3.8-21.6 .5-3.1 1-1.5 1.3-1.3 17-6.6-3.4-20.4 .2-2 1.1-2.2 2.6-2z", layers: [], eyes: [Eye(cx: 54.5, cy: 53.1, width: 6.1, height: 15.9, tilt: -10), Eye(cx: 64.5, cy: 49.4, width: 6.1, height: 15.9, tilt: -10)]),
        Shape(id: "magnet", body: "M71.9 4.2l1.2-.2 12.1 2.6 .5 .3 .6 1 6.2 35.6 .6 5.8-.1 5.7-.7 5.8-1.5 5.7-2.2 5.8-4.2 7.3-5.5 6.5-6.5 5-7.1 3.4-6.3 1.3-6.3 0-15.2-3.1-5.2-1.8-5.2-3-4.6-4.1-4-5.2-2.9-5.8-2.4-7.8-6.4-36.2 25-9.5 13.1 2.9 .5 .9 6.3 35.3 1.8-3.9 .5-4.7-6.3-36.1 .4-.6z", layers: [], eyes: [Eye(cx: 59.6, cy: 82.1, width: 6.1, height: 15.9, tilt: -10), Eye(cx: 72, cy: 77.5, width: 6.1, height: 15.9, tilt: -10)]),
        Shape(id: "ring", body: "M48.1 4.3l8-.1 7.8 1.8 7.3 3.5 6.7 5.4 5.2 6.7 4.1 8.3 2.3 8.9 .7 9-1 9.5-2.5 8.9-4.1 8.3-5.3 7.3-6.6 6.1-7.3 4.5-7.8 2.7-8.4 .9-7.2-.8-7.3-2.5-6.7-4.1-5.6-5.3-4.5-6.5-3.5-7.8-2-8.4-.6-8.4 .9-8.9 2.2-8.4 3.5-7.8 4.9-7.2 5.8-6.1 6.3-4.5 7.1-3.3zM50.5 33.8l2.3-.3 1.7 .4 1.6 1.1 2 2.2 1.3 2.8 .8 2.7 .4 3.4-.1 3.3-1.4 6.2-3 5.6-2.2 2.4-2.2 1.6-2.3 1-2.2 .3-1.7-.4-1.6-1.1-2.8-3.7-1.5-5.2-.1-5.5 1.2-5.6 2.4-5 3.6-4z", layers: [], eyes: [Eye(cx: 56.2, cy: 84.6, width: 5.3, height: 13.3, tilt: -6.8), Eye(cx: 71.7, cy: 78.8, width: 5.1, height: 13.4, tilt: -6.5)]),
        Shape(id: "gem", body: "M57 9.3l2.9-.4 14.9 3.5 19.6 14.1 1 1.4 .6 1.6-.5 2.6-27.1 56.5-1.6 1.8-2.1 .7-15.9-3.4-42.9-30.7-1.3-1.6-.6-1.6 .5-2.6 12-25.2 1.1-1.5 1.5-1z", layers: [], eyes: [Eye(cx: 51.4, cy: 42.9, width: 6.7, height: 17.7, tilt: -10), Eye(cx: 66.1, cy: 37.4, width: 6.7, height: 17.7, tilt: -10)]),
    ]

    /// 形象 id → 定义。
    public static let all: [String: Shape] = Dictionary(allShapes.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })

    /// 与网页端 CHARACTERS 相同的键序。
    public static let orderedIds: [String] = allShapes.map(\.id)

    /// 选形器形象（全部形象去掉 legacy）。
    public static var pickerShapes: [String] {
        orderedIds.filter { !legacyShapes.contains($0) }
    }

    public struct Look: Equatable, Sendable {
        public let shape: String
        public let color: String
        public let image: String?

        public init(shape: String, color: String, image: String?) {
            self.shape = shape
            self.color = color
            self.image = image
        }

        /// 是否为渐变色（aurora）。
        public var isGradient: Bool { AvatarShapes.gradients[color] != nil }

        /// 头像墨色（十六进制；渐变色取其墨色首色）。
        public func inkHex(dark: Bool) -> String {
            AvatarShapes.inkHex(color, dark: dark)
        }
    }

    // MARK: - 颜色与形象解析

    /// 是否 #rrggbb（大小写不敏感）。
    public static func isHexColor(_ color: String?) -> Bool {
        guard let color, color.count == 7, color.hasPrefix("#") else { return false }
        return color.dropFirst().allSatisfy(\.isHexDigit)
    }

    /// 是否可直接用作头像颜色：十六进制或已知墨色名（旧服务商名不算）。
    public static func isValidColor(_ color: String?) -> Bool {
        isHexColor(color) || color.map { inks[$0] != nil } == true
    }

    /// 颜色名 → 墨色名：已知原样，旧服务商名映射，其余 gray。
    public static func inkName(_ color: String?) -> String {
        guard let color else { return "gray" }
        if inks[color] != nil { return color }
        return legacyInks[color] ?? "gray"
    }

    /// 颜色 → 墨色 #rrggbb：十六进制原样，命名色按明暗取变体，未知按 gray。
    public static func inkHex(_ color: String?, dark: Bool) -> String {
        guard let color else { return grayInk(dark: dark) }
        if isHexColor(color) { return color }
        guard let ink = inks[inkName(color)] else { return grayInk(dark: dark) }
        return dark ? ink.dark : ink.light
    }

    private static func grayInk(dark: Bool) -> String {
        guard let gray = inks["gray"] else { return dark ? "#6E737B" : "#8A8F98" }
        return dark ? gray.dark : gray.light
    }

    /// 旧形象名 → 现名；现名与未知原样。
    public static func resolveShape(_ id: String?) -> String? {
        guard let id, all[id] == nil else { return id }
        return aliases[id] ?? id
    }

    /// 形象 id 是否存在（含别名）。
    public static func hasShape(_ id: String?) -> Bool {
        guard let id, let resolved = resolveShape(id) else { return false }
        return all[resolved] != nil
    }

    /// 形象 id 归一：别名换现名，未知回退兜底形象。
    public static func shapeId(_ id: String?) -> String {
        guard let resolved = resolveShape(id), all[resolved] != nil else { return fallbackShape }
        return resolved
    }

    /// 形象定义（未知回退兜底形象）。
    public static func shape(_ id: String?) -> Shape {
        all[shapeId(id)] ?? allShapes.first { $0.id == fallbackShape } ?? allShapes[0]
    }

    // MARK: - 默认形象与颜色（与网页端同一哈希）

    /// FNV-1a：按 UTF-16 码元逐个异或后做 32 位截断相乘。
    public static func fnv1a(_ text: String) -> UInt32 {
        var value: UInt32 = 2_166_136_261
        for unit in text.utf16 {
            value = (value ^ UInt32(unit)) &* 1_677_761_9
        }
        return value
    }

    /// 32 位截断相乘（等价 JS `Math.imul`）。
    static func imul(_ a: Int32, _ b: Int32) -> Int32 {
        Int32(truncatingIfNeeded: Int64(a) * Int64(b))
    }

    /// 有符号 32 位数按无符号右移（等价 JS `>>>`）。
    static func ushr(_ value: Int32, _ bits: UInt32) -> Int32 {
        Int32(bitPattern: UInt32(bitPattern: value) >> bits)
    }

    /// 未设置形象时按 Bot id 取默认形象（网页端 defaultShape 的同一摘要在 defaultShapes 取模）。
    public static func defaultShape(botId: String) -> String {
        var value = Int32(bitPattern: fnv1a(botId))
        value = imul(value ^ ushr(value, 16), 73244475)
        value = imul(value ^ ushr(value, 13), Int32(bitPattern: 3_266_489_909))
        let index = Int(UInt32(bitPattern: value ^ ushr(value, 16))) % defaultShapes.count
        return defaultShapes[index]
    }

    /// 未设置颜色时按 Bot id 取默认颜色（网页端 defaultColor 的同一摘要在 defaultColors 取整）。
    public static func defaultColor(botId: String) -> String {
        let colors = defaultColors
        let t = Int32(truncatingIfNeeded: Int(fnv1a(botId)) + 1_831_565_813)
        var n = imul(t ^ ushr(t, 15), t | 1)
        n = (n &+ imul(n ^ ushr(n, 7), n | 61)) ^ n
        let unsigned = UInt32(bitPattern: n ^ ushr(n, 14))
        let index = Int((Double(unsigned) / 4_294_967_296.0) * Double(colors.count))
        return colors[min(max(index, 0), colors.count - 1)]
    }

    /// 与网页端 `lookOf` 同一决策：形象取已设值（含别名），否则按 id 取默认，无 id 用兜底；
    /// 颜色取有效的已设值，否则按 id 取默认，无 id 为 black；`image` 为照片头像数据。
    public static func lookOf(botId: String?, avatar: JsonObject?, color: String?) -> Look {
        let hasId = botId.map { !$0.isEmpty } ?? false
        let stored = resolveShape(avatar?.nonEmptyString("shape"))
        let resolvedShape: String
        if let stored, hasShape(stored) {
            resolvedShape = shapeId(stored)
        } else if hasId, let botId {
            resolvedShape = defaultShape(botId: botId)
        } else {
            resolvedShape = fallbackShape
        }
        let resolvedColor: String
        if let color, isValidColor(color) {
            resolvedColor = color
        } else if hasId, let botId {
            resolvedColor = defaultColor(botId: botId)
        } else {
            resolvedColor = "black"
        }
        return Look(shape: resolvedShape, color: resolvedColor, image: avatar?.nonEmptyString("image"))
    }

    /// 从 Bot 原始对象解析外观（`id`、`avatar.shape`、`avatar.image`、`color`）。
    public static func lookOf(botRaw: JsonObject?) -> Look {
        lookOf(
            botId: botRaw?.nonEmptyString("id"),
            avatar: botRaw?.object("avatar"),
            color: botRaw?.nonEmptyString("color")
        )
    }

    // MARK: - 几何

    public struct Point: Equatable, Sendable {
        public let x: Double
        public let y: Double

        public init(x: Double, y: Double) {
            self.x = x
            self.y = y
        }
    }

    public struct Polygon: Equatable, Sendable {
        public let points: [Point]
        public let closed: Bool

        public init(points: [Point], closed: Bool) {
            self.points = points
            self.closed = closed
        }
    }

    /// 形象的绘制几何（100×100 坐标系）：身体折线、附加图层与眼睛镂空。
    public struct Geometry: Equatable, Sendable {
        public struct PaintedLayer: Equatable, Sendable {
            public let polygons: [Polygon]
            public let fill: String
            public let opacity: Double

            public init(polygons: [Polygon], fill: String, opacity: Double) {
                self.polygons = polygons
                self.fill = fill
                self.opacity = opacity
            }
        }

        public let body: [Polygon]
        public let layers: [PaintedLayer]
        public let eyes: [Polygon]

        public init(body: [Polygon], layers: [PaintedLayer], eyes: [Polygon]) {
            self.body = body
            self.layers = layers
            self.eyes = eyes
        }
    }

    /// 某形象的绘制几何（未知形象回退兜底形象）。
    public static func geometry(shapeId id: String?) -> Geometry {
        let def = shape(id)
        return Geometry(
            body: polygons(def.body),
            layers: def.layers.map {
                Geometry.PaintedLayer(polygons: polygons($0.path), fill: $0.fill, opacity: $0.opacity)
            },
            eyes: def.eyes.map { eyePolygon($0) }
        )
    }

    /// 把形象路径解析成折线：`M`/`m` 起笔，`l`/`L` 画线（命令后的后续数对为隐式续画），`z`/`Z` 闭合；
    /// 每个 `M` 或 `z` 结束一个子路径。网页端全部形象只用到这三种命令。
    public static func polygons(_ path: String) -> [Polygon] {
        let toks = tokens(path)
        var out: [Polygon] = []
        var points: [Point] = []
        var current = Point(x: 0, y: 0)
        var command: Character = "l"

        func close(closed: Bool) {
            if !points.isEmpty {
                out.append(Polygon(points: points, closed: closed))
                current = points[0]
                points = []
            }
        }

        var i = 0
        while i < toks.count {
            if case .command(let letter) = toks[i] {
                i += 1
                if letter == "z" || letter == "Z" {
                    close(closed: true)
                } else {
                    // 只有 M/m 另起子路径；换画线命令不打断当前子路径。
                    if letter == "M" || letter == "m" { close(closed: false) }
                    command = letter
                }
                continue
            }
            guard i + 1 < toks.count,
                  case .number(let a) = toks[i],
                  case .number(let b) = toks[i + 1]
            else { break }
            i += 2
            switch command {
            case "M":
                current = Point(x: a, y: b)
                command = "l"
            case "m":
                current = Point(x: current.x + a, y: current.y + b)
                command = "l"
            case "L":
                current = Point(x: a, y: b)
            default:
                current = Point(x: current.x + a, y: current.y + b)
            }
            points.append(current)
        }
        close(closed: false)
        return out
    }

    private enum PathToken {
        case command(Character)
        case number(Double)
    }

    /// 路径串 → 命令字母与数字（可带小数与负号）。
    private static func tokens(_ path: String) -> [PathToken] {
        let chars = Array(path)
        var out: [PathToken] = []
        var i = 0
        while i < chars.count {
            let ch = chars[i]
            if ch.isLetter {
                out.append(.command(ch))
                i += 1
                continue
            }
            // 数字：可选符号 + 整数部分 + 至多一个小数点 + 小数部分（紧挨着的第二个小数点属于下一个数）。
            let start = i
            if ch == "-" || ch == "+" { i += 1 }
            var seenDot = false
            while i < chars.count {
                let c = chars[i]
                if c.isNumber {
                    i += 1
                } else if c == "." && !seenDot {
                    seenDot = true
                    i += 1
                } else {
                    break
                }
            }
            if i > start, let value = Double(String(chars[start..<i])) {
                out.append(.number(value))
            } else {
                i = start + 1
            }
        }
        return out
    }

    /// 眼睛镂空多边形：以 (cx, cy) 为中心、宽 width 高 height 的胶囊（两端半圆各 `segments` 段），
    /// 绕中心顺时针旋转 tilt 度。
    public static func eyePolygon(_ eye: Eye, segments: Int = 8) -> Polygon {
        let steps = max(segments, 1)
        let radius = eye.width / 2
        let half = max(eye.height / 2 - radius, 0)
        let radians = eye.tilt * .pi / 180
        let cosT = cos(radians)
        let sinT = sin(radians)
        var pts: [Point] = []
        // 上端半圆（从右侧经顶部到左侧），再接下端半圆（从左侧经底部回到右侧）。
        for i in 0...steps {
            let angle = -Double(i) * .pi / Double(steps)
            pts.append(capsulePoint(radius * cos(angle), -half + radius * sin(angle), cosT, sinT, eye))
        }
        for i in 0...steps {
            let angle = Double.pi - Double(i) * .pi / Double(steps)
            pts.append(capsulePoint(radius * cos(angle), half + radius * sin(angle), cosT, sinT, eye))
        }
        return Polygon(points: pts, closed: true)
    }

    /// 点是否落在折线集合内（奇偶规则，同一子路径嵌套时内圈算在外）。
    /// 视图层据此以「身体 + 眼睛合成一条路径、奇偶填充」得到与网页端 mask 相同的镂空效果。
    public static func contains(_ point: Point, polygons: [Polygon]) -> Bool {
        var inside = false
        for polygon in polygons {
            let pts = polygon.points
            guard pts.count >= 3 else { continue }
            var j = pts.count - 1
            for i in 0..<pts.count {
                let a = pts[i]
                let b = pts[j]
                if (a.y > point.y) != (b.y > point.y) {
                    let cross = a.x + (point.y - a.y) / (b.y - a.y) * (b.x - a.x)
                    if point.x < cross { inside.toggle() }
                }
                j = i
            }
        }
        return inside
    }

    /// 某形象的两只眼睛是否完全落在身体轮廓内（全部形象都应如此；若有形象不满足，
    /// 视图层就不能用单条奇偶路径来画镂空）。
    public static func eyesInsideBody(shapeId id: String) -> Bool {
        let geometry = geometry(shapeId: id)
        return geometry.eyes.allSatisfy { eye in
            eye.points.allSatisfy { contains($0, polygons: geometry.body) }
        }
    }

    private static func capsulePoint(_ x: Double, _ y: Double, _ cosT: Double, _ sinT: Double, _ eye: Eye) -> Point {
        Point(x: x * cosT - y * sinT + eye.cx, y: x * sinT + y * cosT + eye.cy)
    }
}
