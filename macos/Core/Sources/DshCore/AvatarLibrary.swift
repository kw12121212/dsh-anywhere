import Foundation

/// 头像库（macos-avatars-folders，与 `AvatarLibrary.kt` 对齐）：与服务端一致的图片格式与大小判定、
/// data URL 编解码、头像库分页与导入结果解码、方形裁剪区域计算与请求体。上限与魔数按
/// ds-bot 0.3.10 avatar.js（MAX_BYTES=(160000-23)/4*3）源码核对，端点形态见 tech/dsbot-api 的
/// avatar-library-endpoints-0310。图片内容只经 API 传输，这里不记日志；畸形应答一律降级。
public enum AvatarLibrary: Sendable {
    /// 服务端 data URL 上限（constants.js MAX_AVATAR_IMAGE）。
    public static let maxUrl = 160_000

    /// 图片字节上限：(maxUrl - "data:image/jpeg;base64,".count) / 4 * 3。
    public static let maxBytes = (maxUrl - 23) / 4 * 3

    /// 推荐边长（上游提示 256×256 方形）。
    public static let edge = 256

    public enum Problem: Equatable, Sendable {
        case tooLarge
        case notImage
    }

    public enum Encoded: Equatable, Sendable {
        case ok(url: String, mime: String)
        case bad(problem: Problem)
    }

    public struct Item: Equatable, Sendable, Identifiable {
        public let id: String
        public let name: String
        public let mime: String?
        public let bytes: Int64
        public let createdAt: Int64
        public let image: String
    }

    public struct Page: Equatable, Sendable {
        public let items: [Item]
        public let total: Int
        public let next: Int

        public var hasMore: Bool { next < total }
    }

    public struct Failed: Equatable, Sendable {
        public let name: String
        public let message: String
    }

    public struct ImportResult: Equatable, Sendable {
        public let imported: [String]
        public let duplicates: [String]
        public let failed: [Failed]
    }

    /// 方形裁剪区域（原图像素坐标）。
    public struct Square: Equatable, Sendable {
        public let left: Int
        public let top: Int
        public let size: Int
    }

    /// 按魔数判定 PNG/JPEG/GIF/WebP；其他返回 nil（与上游 mimeOf 一致）。
    /// 文本段按 Latin-1 逐字节比较（Kotlin Charsets.ISO_8859_1 同法）：PNG 魔数含 0x89 非法 UTF8 起始字节，
    /// String(decoding:as:UTF8) 会把它替换成 U+FFFD 导致判定失效。
    public static func mimeOf(_ bytes: [UInt8]) -> String? {
        func scalars(_ from: Int, _ to: Int) -> [Unicode.Scalar] {
            bytes[from..<to].map { Unicode.Scalar($0) }
        }
        let pngMagic: [Unicode.Scalar] = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A].map { Unicode.Scalar($0)! }
        if bytes.count >= 8, scalars(0, 8) == pngMagic { return "image/png" }
        if bytes.count >= 3, bytes[0] == 0xFF, bytes[1] == 0xD8, bytes[2] == 0xFF { return "image/jpeg" }
        func latin1(_ from: Int, _ to: Int, _ literal: String) -> Bool {
            Array(literal.unicodeScalars) == scalars(from, to)
        }
        if bytes.count >= 6, latin1(0, 6, "GIF87a") || latin1(0, 6, "GIF89a") { return "image/gif" }
        if bytes.count >= 12, latin1(0, 4, "RIFF"), latin1(8, 12, "WEBP") { return "image/webp" }
        return nil
    }

    /// 编码为 data URL 并按服务端规则校验（先判大小再判格式，顺序同上游 toDataUrl）。
    public static func encode(_ bytes: [UInt8]) -> Encoded {
        if bytes.count > maxBytes { return .bad(problem: .tooLarge) }
        guard let mime = mimeOf(bytes) else { return .bad(problem: .notImage) }
        let url = "data:\(mime);base64," + Data(bytes).base64EncodedString()
        if url.utf8.count > maxUrl { return .bad(problem: .tooLarge) }
        return .ok(url: url, mime: mime)
    }

    /// 解出 data URL 的图片字节（显示用）；不是 base64 图片 data URL 时返回 nil。
    public static func decode(_ url: String?) -> [UInt8]? {
        guard let url, url.hasPrefix("data:image/") else { return nil }
        guard let comma = url.firstIndex(of: ",") else { return nil }
        guard url[..<comma].contains(";base64") else { return nil }
        let payload = String(url[url.index(after: comma)...]).trimmingCharacters(in: .whitespacesAndNewlines)
        guard let data = Data(base64Encoded: payload) else { return nil }
        return [UInt8](data)
    }

    public static func problemText(_ p: Problem) -> String {
        switch p {
        case .tooLarge:
            return I18n.tr("图片压缩后仍超过服务端上限（约 120 KB），无法导入", "The image is still over the server limit (about 120 KB) after compression")
        case .notImage:
            return I18n.tr("无法读取这张图片（只支持 PNG、JPEG、WebP、GIF）", "This image cannot be read (PNG, JPEG, WebP or GIF only)")
        }
    }

    // MARK: - 应答解码

    /// avatar-library 应答（实测空库 {items:[], total:0, next:offset}）；缺 id 或 image 的条目跳过。
    public static func decodePage(_ value: JsonValue?) -> Page {
        guard let obj = value?.objectValue else { return Page(items: [], total: 0, next: 0) }
        let items = (obj.array("items") ?? []).compactMap { entry -> Item? in
            guard let e = entry.objectValue,
                  let id = e.string("id"),
                  let image = e.string("image") else { return nil }
            return Item(id: id, name: e.string("name") ?? "", mime: e.string("mime"), bytes: e.int64("bytes") ?? 0, createdAt: e.int64("createdAt") ?? 0, image: image)
        }
        let next = obj.int("next") ?? items.count
        return Page(items: items, total: obj.int("total") ?? items.count, next: next)
    }

    /// avatar-import 应答 {imported[], duplicates[], failed[{name,message}]}（源码核对）。
    public static func decodeImport(_ value: JsonValue?) -> ImportResult {
        guard let obj = value?.objectValue else { return ImportResult(imported: [], duplicates: [], failed: []) }
        func names(_ key: String) -> [String] {
            (obj.array(key) ?? []).compactMap { entry in
                guard let e = entry.objectValue else { return nil }
                return e.string("name") ?? e.string("id")
            }
        }
        let failed = (obj.array("failed") ?? []).compactMap { entry -> Failed? in
            guard let f = entry.objectValue else { return nil }
            let message = f.string("message").flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0 }
            return Failed(name: f.string("name") ?? "", message: message ?? I18n.tr("导入失败", "Import failed"))
        }
        return ImportResult(imported: names("imported"), duplicates: names("duplicates"), failed: failed)
    }

    /// 导入结果摘要（界面一行）。
    public static func importSummary(_ r: ImportResult) -> String {
        I18n.tr(
            "新增 \(r.imported.count) 张，重复 \(r.duplicates.count) 张，失败 \(r.failed.count) 张",
            "\(r.imported.count) added, \(r.duplicates.count) already there, \(r.failed.count) failed"
        )
    }

    // MARK: - 方形裁剪

    /// 方形裁剪区域：边长 = 短边 / zoom（zoom 夹在 1...4），中心按 cx/cy（0...1 的图内比例）放置并夹在图内。
    /// 宽高无效时返回 nil。
    public static func cropSquare(width: Int, height: Int, zoom: Double, cx: Double, cy: Double) -> Square? {
        guard width > 0, height > 0 else { return nil }
        let z = min(max(zoom, 1), 4)
        let size = max(1, Int(Double(min(width, height)) / z))
        let left = min(max(Int(min(max(cx, 0), 1) * Double(width) - Double(size) / 2), 0), width - size)
        let top = min(max(Int(min(max(cy, 0), 1) * Double(height) - Double(size) / 2), 0), height - size)
        return Square(left: left, top: top, size: size)
    }

    // MARK: - 请求体

    public enum Requests: Sendable {
        public static func library(offset: Int) -> String {
            "{\"offset\":\(offset)}"
        }

        public static func `import`(items: [(name: String, url: String)]) -> String {
            "{\"items\":[" + items.map { "{\"name\":\(JsonString.of($0.name)),\"image\":\(JsonString.of($0.url))}" }.joined(separator: ",") + "]}"
        }

        public static func delete(id: String) -> String {
            "{\"id\":\(JsonString.of(id))}"
        }
    }
}
