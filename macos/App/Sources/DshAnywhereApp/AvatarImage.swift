import AppKit
import DshCore
import Foundation

/// 头像图片处理（macos-avatars-folders）：方形裁剪、缩放到 256×256、JPEG 逐级压缩直到通过
/// 服务端上限校验（与 Android AvatarImage 同算法）；data URL 缩略图解码（CGImageSource 采样）。
/// 解码与压缩在后台队列；图片内容不写日志。
enum AvatarImage {
    /// 裁剪用的位图长边上限（够裁出 256×256，又不占太多内存）。
    static let workEdge = 1024

    static let queue = DispatchQueue(label: "avatar-image", qos: .userInitiated)

    /// 读文件为图片字节（失败 nil）。
    static func readBytes(url: URL) -> [UInt8]? {
        guard let data = try? Data(contentsOf: url) else { return nil }
        return [UInt8](data)
    }

    /// 按裁剪区域处理并编码：CGImage 方形裁剪 → 256×256 缩放 → JPEG 85/70/55/40 逐级压缩。
    static func encode(bytes: [UInt8], square: AvatarLibrary.Square) async -> AvatarLibrary.Encoded {
        await withCheckedContinuation { continuation in
            queue.async {
                let encoded = Self.encodeSync(bytes: bytes, square: square)
                continuation.resume(returning: encoded)
            }
        }
    }

    private static func encodeSync(bytes: [UInt8], square: AvatarLibrary.Square) -> AvatarLibrary.Encoded {
        guard let source = cgImage(bytes: bytes) else {
            return .bad(problem: .notImage)
        }
        // 裁剪（区域夹在图内）
        let left = max(0, min(square.left, source.width - 1))
        let top = max(0, min(square.top, source.height - 1))
        let size = max(1, min(square.size, source.width - left, source.height - top))
        guard let cropped = source.cropping(to: CGRect(x: left, y: top, width: size, height: size)) else {
            return .bad(problem: .notImage)
        }
        // 缩放到 256×256
        guard let scaled = render(cropped, width: AvatarLibrary.edge, height: AvatarLibrary.edge) else {
            return .bad(problem: .notImage)
        }
        var last: AvatarLibrary.Encoded = .bad(problem: .tooLarge)
        for quality in [85, 70, 55, 40] {
            guard let out = NSBitmapImageRep(cgImage: scaled).representation(using: .jpeg, properties: [.compressionFactor: Double(quality) / 100]) else {
                continue
            }
            last = AvatarLibrary.encode([UInt8](out))
            if case .ok = last { break }
        }
        return last
    }

    private static func cgImage(bytes: [UInt8]) -> CGImage? {
        let data = Data(bytes)
        guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
        // 限制解码尺寸（大图先采样到 workEdge 内）
        let options: [CFString: Any]
        if let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
           let width = props[kCGImagePropertyPixelWidth] as? Int,
           let height = props[kCGImagePropertyPixelHeight] as? Int,
           max(width, height) > workEdge {
            let scale = Double(workEdge) / Double(max(width, height))
            options = [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceThumbnailMaxPixelSize: Int(Double(max(width, height)) * scale),
            ]
        } else {
            options = [kCGImageSourceCreateThumbnailFromImageAlways: false]
        }
        return CGImageSourceCreateImageAtIndex(source, 0, options as CFDictionary)
    }

    private static func render(_ image: CGImage, width: Int, height: Int) -> CGImage? {
        let ctx = CGContext(
            data: nil,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: 0,
            space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        )
        guard let ctx else { return nil }
        ctx.interpolationQuality = .high
        ctx.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
        return ctx.makeImage()
    }

    /// 图片尺寸（裁剪视图用；读不出时 nil）。
    static func imageSize(bytes: [UInt8]) -> (width: Int, height: Int)? {
        let data = Data(bytes)
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = props[kCGImagePropertyPixelWidth] as? Int,
              let height = props[kCGImagePropertyPixelHeight] as? Int
        else { return nil }
        return (width, height)
    }

    /// data URL 缩略图（后台队列解码；无图或不支持的格式为 nil）。
    static func thumbnailAsync(url: String?) async -> NSImage? {
        guard let bytes = AvatarLibrary.decode(url) else { return nil }
        return await thumbnailAsync(bytes: bytes)
    }

    /// 图片字节缩略图（后台队列；裁剪视图用，不经 data URL）。
    static func thumbnailAsync(bytes: [UInt8]) async -> NSImage? {
        await withCheckedContinuation { continuation in
            queue.async {
                continuation.resume(returning: thumbnailSync(bytes: bytes))
            }
        }
    }

    /// data URL 缩略图：CGImageSource 采样解码到 edge 内（上游只限字节不限像素）。
    static func thumbnail(url: String?) -> NSImage? {
        guard let bytes = AvatarLibrary.decode(url) else { return nil }
        return thumbnailSync(bytes: bytes)
    }

    /// 已解码缩略图的进程内缓存（key 为 data URL；头像照片入库前已压到 256×256，内存占用可控）。
    @MainActor private static let thumbCache = NSCache<NSString, NSImage>()

    /// 同步取缩略图并缓存：供列表里的头像同步显示（同一张照片只解码一次；仅主线程调用）。
    @MainActor
    static func cachedThumbnail(url: String?) -> NSImage? {
        guard let url, !url.isEmpty else { return nil }
        if let cached = thumbCache.object(forKey: url as NSString) { return cached }
        guard let image = thumbnail(url: url) else { return nil }
        thumbCache.setObject(image, forKey: url as NSString)
        return image
    }

    private static func thumbnailSync(bytes: [UInt8]) -> NSImage? {
        let data = Data(bytes)
        guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceThumbnailMaxPixelSize: AvatarLibrary.edge,
        ]
        guard let cg = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
        return NSImage(cgImage: cg, size: NSSize(width: cg.width, height: cg.height))
    }
}
