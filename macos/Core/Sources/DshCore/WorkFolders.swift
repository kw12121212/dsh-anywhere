import Foundation

/// 工作文件夹（macos-avatars-folders，与 `WorkFolders.kt` 对齐）：folders / folder-list 应答解码、
/// 隐藏项过滤、完整路径校验、列表请求代号与写端点请求体。端点形态见 tech/dsbot-api 的
/// folder-endpoints-0310（folders 与 folder-list 实测；写端点按 ds-bot 0.3.10 folders.js / roster.js
/// 源码核对）。本客户端不调用 folder-pick（它在电脑桌面弹对话框）；畸形应答一律降级。
public enum WorkFolders: Sendable {
    public struct Folder: Equatable, Sendable {
        public let path: String
        public let title: String
    }

    /// folders 应答：团队工作区、宿主的选择方式（native/browse/nil）与最近用过的文件夹。
    public struct Overview: Equatable, Sendable {
        public let team: String?
        public let picker: String?
        public let folders: [Folder]

        public init(team: String?, picker: String?, folders: [Folder]) {
            self.team = team
            self.picker = picker
            self.folders = folders
        }

        /// 宿主支持 folder-list 逐级浏览。
        public var canBrowse: Bool { picker == "browse" }
    }

    public struct Entry: Equatable, Sendable {
        public let name: String
        public let path: String
        public let hidden: Bool
    }

    public struct Listing: Equatable, Sendable {
        public let path: String
        public let home: String?
        public let crumbs: [Entry]
        public let entries: [Entry]
        public let truncated: Bool
    }

    private static func entries(_ list: [JsonValue]) -> [Entry] {
        list.compactMap { entry in
            guard let obj = entry.objectValue, let path = obj.string("path") else { return nil }
            let fallbackName = path.hasSuffix("/") ? String(path.dropLast()) : path
            let name = obj.string("name") ?? fallbackName.split(separator: "/").last.map(String.init) ?? path
            return Entry(name: name, path: path, hidden: obj.bool("hidden") == true)
        }
    }

    public static func decodeOverview(_ value: JsonValue?) -> Overview {
        guard let obj = value?.objectValue else { return Overview(team: nil, picker: nil, folders: []) }
        let folders = (obj.array("folders") ?? []).compactMap { entry -> Folder? in
            guard let f = entry.objectValue, let path = f.string("path") else { return nil }
            return Folder(path: path, title: f.string("title") ?? path)
        }
        let picker = obj.string("picker").flatMap { $0 == "native" || $0 == "browse" ? $0 : nil }
        return Overview(team: obj.string("team"), picker: picker, folders: folders)
    }

    /// folder-list 应答；缺 path 时为 nil（调用方按读取失败处理）。
    public static func decodeListing(_ value: JsonValue?) -> Listing? {
        guard let obj = value?.objectValue, let path = obj.string("path") else { return nil }
        return Listing(
            path: path,
            home: obj.string("home"),
            crumbs: entries(obj.array("crumbs") ?? []),
            entries: entries(obj.array("entries") ?? []),
            truncated: obj.bool("truncated") == true
        )
    }

    /// 列表中要显示的子文件夹：默认隐藏以 hidden 标记的项。
    public static func visible(_ listing: Listing, showHidden: Bool) -> [Entry] {
        showHidden ? listing.entries : listing.entries.filter { !$0.hidden }
    }

    /// 去掉首尾空白与成对引号（上游先 unquote：Windows「复制为路径」带双引号）。
    public static func unquote(_ input: String) -> String {
        let t = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard t.count >= 2 else { return t }
        let first = t.first, last = t.last
        if (first == "\"" && last == "\"") || (first == "'" && last == "'") {
            return String(t.dropFirst().dropLast()).trimmingCharacters(in: .whitespacesAndNewlines)
        }
        return t
    }

    /// 手输路径的本地校验：只接受完整路径——/…、\\…（含 UNC \\\\server\\share）、~ 或 ~/…、盘符 X:\\ 或 X:/，
    /// 覆盖上游 cleanWorkDir（unquote 后 expandHome 再 isAbsolute）在 POSIX 与 Windows 宿主上接受的形态。
    public static func isFullPath(_ input: String) -> Bool {
        let t = unquote(input)
        if t.isEmpty { return false }
        if t.hasPrefix("/") || t.hasPrefix("\\") || t == "~" || t.hasPrefix("~/") || t.hasPrefix("~\\") { return true }
        guard t.count >= 3 else { return false }
        let chars = Array(t.unicodeScalars)
        let c0 = Character(chars[0])
        let c1 = Character(chars[1])
        let c2 = Character(chars[2])
        return c0.isLetter && c1 == ":" && (c2 == "\\" || c2 == "/")
    }

    public static func pathProblemText() -> String {
        I18n.tr("请输入完整路径（以 /、~ 或盘符如 C:\\ 开头）", "Enter the full path (starting with /, ~ or a drive such as C:\\)")
    }

    /// 列表请求代号：每次发起浏览取新代号，只接受最新代号的应答——连续点进多级时，
    /// 先发的慢应答不会覆盖后来的位置。只在主线程使用。
    public final class ListingGate: @unchecked Sendable {
        private var latest: UInt64 = 0
        private let lock = NSLock()

        public init() {}

        public func next() -> UInt64 {
            lock.withLock {
                latest &+= 1
                return latest
            }
        }

        public func accept(_ ticket: UInt64) -> Bool {
            lock.withLock { ticket == latest }
        }
    }

    // MARK: - 请求体

    public enum Requests: Sendable {
        public static func list(path: String?) -> String {
            guard let path, !path.isEmpty else { return "{}" }
            return "{\"path\":\(JsonString.of(path))}"
        }

        public static func teamWorkspace(path: String) -> String {
            "{\"path\":\(JsonString.of(path.trimmingCharacters(in: .whitespacesAndNewlines)))}"
        }

        /// Bot 的文件夹：空串表示改回团队工作区。
        public static func botFolder(id: String, path: String) -> String {
            "{\"id\":\(JsonString.of(id)),\"workDir\":\(JsonString.of(path.trimmingCharacters(in: .whitespacesAndNewlines)))}"
        }

        /// 群的文件夹：空串表示各 Bot 用自己的文件夹。
        public static func roomFolder(id: String, path: String) -> String {
            "{\"id\":\(JsonString.of(id)),\"workDir\":\(JsonString.of(path.trimmingCharacters(in: .whitespacesAndNewlines)))}"
        }
    }

    /// team-workspace 应答 {team} 的实际路径。
    public static func teamOf(_ value: JsonValue?) -> String? {
        value?.objectValue?.string("team")
    }

    /// 群的工作文件夹（state rooms[].workDir）；没有群文件夹时为 nil（各 Bot 用自己的文件夹）。
    public static func roomFolder(_ state: JsonObject?, _ roomId: String) -> String? {
        (state?.array("rooms") ?? []).compactMap(\.objectValue).first { $0.string("id") == roomId }?.string("workDir")
    }

    /// 群名（群设置标题）。
    public static func roomName(_ state: JsonObject?, _ roomId: String) -> String? {
        (state?.array("rooms") ?? []).compactMap(\.objectValue).first { $0.string("id") == roomId }?.string("name")
    }
}
