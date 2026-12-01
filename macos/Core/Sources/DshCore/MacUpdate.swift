import Foundation

/// macOS 自更新判定（macos-self-update）：latest.json 清单解析（顶层 Android 字段保留 +
/// macos 子对象）、版本比较（复用 VersionSpec）、sha256 期望值与十六进制串校验、
/// 更新源 https 约束与下载地址拼接。全部纯函数；网络与文件由 App 层经传入数据调用。
public enum MacUpdate {
    /// latest.json 的 macos 条目（同步脚本写入；Android 客户端忽略此子对象）。
    public struct Manifest: Equatable, Sendable {
        public let version: String
        /// zip 文件名（如 dsh-anywhere_1.9.0_macos_universal.zip）。
        public let zip: String
        /// zip 的 sha256（64 位小写十六进制）。
        public let sha256: String
        public let size: Int64?
    }

    public enum CheckOutcome: Equatable, Sendable {
        case upToDate
        case available(Manifest)
    }

    private static func hex64(_ s: String) -> Bool {
        s.utf8.count == 64 && s.allSatisfy { $0.isHexDigit && $0.isASCII }
    }

    /// 解析 latest.json：macos 子对象缺 version/zip/sha256 或形态不符返回 nil（Android 顶层字段不在此判定）。
    public static func parseManifest(_ value: JsonValue?) -> Manifest? {
        guard let o = value?.objectValue,
              let mac = o["macos"]?.objectValue else { return nil }
        guard let version = mac["version"]?.stringValue, (try? VersionSpec.parse(version)) != nil else { return nil }
        // 资产名从版本号推导校验（不信任清单任意文件名：Android UpdateCheck 同契约；亦防 URL 非法字符）
        guard let zip = mac["zip"]?.stringValue, zip == "dsh-anywhere_\(version)_macos_universal.zip" else { return nil }
        guard let sha = mac["sha256"]?.stringValue, hex64(sha) else { return nil }
        let size = mac["size"]?.numberRaw.flatMap(Double.init).flatMap { $0 == $0.rounded() ? Int64($0) : nil }
        return Manifest(version: version, zip: zip, sha256: sha.lowercased(), size: size)
    }

    /// 是否有比当前更新的版本：清单版本高于当前时返回 .available。
    public static func check(manifest: Manifest?, currentVersion: String) -> CheckOutcome {
        guard let manifest,
              let current = try? VersionSpec.parse(currentVersion),
              let next = try? VersionSpec.parse(manifest.version),
              next.versionCode > current.versionCode else { return .upToDate }
        return .available(manifest)
    }

    /// 下载的 zip 数据 sha256 是否与清单一致（data 经 Crypto 不进 DshCore——此函数只比对两个十六进制串）。
    public static func sha256Matches(_ computed: String, expected: String) -> Bool {
        let a = computed.lowercased()
        return hex64(a) && hex64(expected) && a == expected.lowercased()
    }

    /// 更新源地址约束：仅 https（明文可被劫持替换应用）。
    public static func sourceValid(_ url: String) -> Bool {
        let trimmed = url.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.lowercased().hasPrefix("https://") else { return false }
        guard let u = URL(string: trimmed), let scheme = u.scheme?.lowercased(), scheme == "https" else { return false }
        return u.host != nil && !u.host!.isEmpty
    }

    /// 清单地址 = 源根/latest.json（源带尾斜杠与否都成立）。
    public static func manifestURL(source: String) -> String {
        let root = source.trimmingCharacters(in: .whitespacesAndNewlines)
        return root.hasSuffix("/") ? root + "latest.json" : root + "/latest.json"
    }

    /// 下载地址 = 源根/<清单 zip 文件名>。
    public static func zipURL(source: String, manifest: Manifest) -> String {
        let root = source.trimmingCharacters(in: .whitespacesAndNewlines)
        return root.hasSuffix("/") ? root + manifest.zip : root + "/" + manifest.zip
    }
}
