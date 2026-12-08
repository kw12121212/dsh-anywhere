import DshCore
import SwiftUI

/// 网页端 DS Bot 的形象头像（macos-avatar-marks）：把 DshCore 解析出的折线点集画成 100×100
/// 坐标系里的彩色形状——身体填墨色、附加图层叠在其上。身体与两只眼睛合成一条路径按奇偶填充，
/// 得到与网页端 mask 相同的镂空（透出所在表面的底色）；「眼睛都落在身体内」由 DshCore
/// AvatarShapesTests 锁定，是该画法与 mask 等价的前提。
struct AvatarMark: View {
    /// 形象 id（旧名与未知名经 DshCore 回退到兜底形象）。
    let shape: String
    /// 颜色名或 #rrggbb（AvatarShapes.Look.color）。
    let color: String
    var dark = false

    var body: some View {
        let geometry = AvatarMarkGeometry.resolve(shape)
        let ink = BotPalette.markInk(color, dark: dark)
        let gradient = AvatarShapes.gradients[color].map { stops in
            Gradient(stops: stops.map { Gradient.Stop(color: BotPalette.hexColor($0.color), location: min(max($0.offset, 0), 1)) })
        }
        let layerInks = geometry.layers.map { (BotPalette.hexColor($0.fill), $0.opacity) }
        Canvas { context, size in
            let side = min(size.width, size.height)
            guard side > 0 else { return }
            var context = context
            context.translateBy(x: (size.width - side) / 2, y: (size.height - side) / 2)
            context.scaleBy(x: side / AvatarShapes.viewBoxSize, y: side / AvatarShapes.viewBoxSize)
            let evenOdd = FillStyle(eoFill: true)

            let outline = Self.path(geometry.body, eyes: geometry.eyes)
            if let gradient {
                context.fill(outline, with: .linearGradient(
                    gradient,
                    startPoint: CGPoint(x: AvatarShapes.gradientStart.x, y: AvatarShapes.gradientStart.y),
                    endPoint: CGPoint(x: AvatarShapes.gradientEnd.x, y: AvatarShapes.gradientEnd.y)
                ), style: evenOdd)
            } else {
                context.fill(outline, with: .color(ink), style: evenOdd)
            }
            // 附加图层同样被眼睛镂空（网页端的 mask 罩住整个身体组）。
            for (index, layer) in geometry.layers.enumerated() {
                let paint = Self.path(layer.polygons, eyes: geometry.eyes)
                context.fill(paint, with: .color(layerInks[index].0.opacity(layerInks[index].1)), style: evenOdd)
            }
        }
    }

    /// 折线集合（可选附加眼睛）合成一条路径：同一路径内按奇偶填充即可镂空。
    private static func path(_ polygons: [AvatarShapes.Polygon], eyes: [AvatarShapes.Polygon] = []) -> Path {
        var path = Path()
        for polygon in polygons + eyes {
            guard let first = polygon.points.first else { continue }
            path.move(to: CGPoint(x: first.x, y: first.y))
            for point in polygon.points.dropFirst() {
                path.addLine(to: CGPoint(x: point.x, y: point.y))
            }
            if polygon.closed { path.closeSubpath() }
        }
        return path
    }
}

/// 形象几何的进程内缓存：路径解析是纯函数，按形象 id 只算一次（仅主线程读写）。
@MainActor
private enum AvatarMarkGeometry {
    private static var cache: [String: AvatarShapes.Geometry] = [:]

    static func resolve(_ shape: String) -> AvatarShapes.Geometry {
        let id = AvatarShapes.shapeId(shape)
        if let cached = cache[id] { return cached }
        let geometry = AvatarShapes.geometry(shapeId: id)
        cache[id] = geometry
        return geometry
    }
}

/// Bot 头像入口（macos-avatar-marks）：设置了照片显示照片，否则显示形象；没有外观信息时显示兜底形象。
/// 用在侧栏条目、主 Bot 名片、聊天名片、群聊成员标识与 Bot 详情，保证各处一致。
struct BotAvatar: View {
    let look: AvatarShapes.Look?
    var size: CGFloat = Metrics.sidebarAvatar

    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        Group {
            if let look, let image = AvatarImage.cachedThumbnail(url: look.image) {
                Image(nsImage: image)
                    .resizable()
                    .scaledToFill()
                    .clipShape(Circle())
            } else {
                AvatarMark(shape: look?.shape ?? AvatarShapes.fallbackShape, color: look?.color ?? "black", dark: colorScheme == .dark)
            }
        }
        .frame(width: size, height: size)
    }
}

/// 群聊头像：成员的形象头像两两交叠堆放，其后跟「+N」表示其余成员数（与网页端群聊条目一致）。
struct RoomAvatar: View {
    /// 成员头像，按成员顺序最多画两个。
    var looks: [AvatarShapes.Look]
    var overflow: Int = 0
    var size: CGFloat = Metrics.sidebarAvatar

    var body: some View {
        let shown = Array(looks.prefix(2))
        let piece = shown.count > 1 ? size * 0.66 : size * 0.86
        HStack(spacing: 2) {
            HStack(spacing: -piece * 0.34) {
                ForEach(Array(shown.enumerated()), id: \.offset) { _, look in
                    BotAvatar(look: look, size: piece)
                }
            }
            if overflow > 0 {
                Text("+\(overflow)")
                    .font(TypeScale.micro)
                    .foregroundStyle(.secondary)
            }
        }
        .frame(width: size, height: size, alignment: .leading)
    }
}
