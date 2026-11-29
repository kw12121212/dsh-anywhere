import Foundation

/// 群聊设置（macos-bot-group-manage，与 `GroupManage.kt` 对齐）：群资料解码、可加入成员的候选
/// 与搜索、与服务端一致的本地校验、各写端点请求体。端点形态见 tech/dsbot-api 的
/// room-manage-endpoints-0310。角色权限（用户、Main Bot、群管理员）由服务端执行，
/// 这里的校验只用于提前提示；畸形字段一律降级，绝不抛异常。
public enum GroupManage: Sendable {
    public static let minMembers = 2
    public static let maxMembers = 12
    public static let nameMax = 60
    public static let noticeMax = 2000

    /// 回复模式：管理员优先（默认）/ 全员轮流。
    public static let modes: [String] = ["admin", "everyone"]

    public struct Room: Equatable, Sendable {
        public let id: String
        public let name: String
        /// 用户起过名（false 时群名按成员自动生成）。
        public let named: Bool
        public let members: [String]
        public let admin: String?
        /// 原样保留；显示与选择一律经 shownMode（上游只在 mode=="admin" 且管理员在团队里时才是管理员优先）。
        public let mode: String
        public let notice: String
        public let permission: String?
        public let workDir: String?
        public let pinned: Bool
        public let hidden: Bool
    }

    public struct Candidate: Equatable, Sendable {
        public let id: String
        public let name: String
        public let isMain: Bool
        public let isPrivate: Bool
    }

    public static func roomOf(_ state: JsonObject?, _ id: String) -> Room? {
        guard let obj = (state?.array("rooms") ?? []).compactMap(\.objectValue).first(where: { $0.string("id") == id }) else {
            return nil
        }
        return Room(
            id: id,
            name: obj.string("name") ?? id,
            named: obj.bool("named") == true,
            members: obj.stringList("members"),
            admin: obj.string("admin"),
            mode: obj.string("mode") ?? "",
            notice: obj.string("notice") ?? "",
            permission: obj.string("permission"),
            workDir: obj.string("workDir"),
            pinned: obj.bool("pinned") == true,
            hidden: obj.bool("hidden") == true
        )
    }

    /// 团队里的全部 Bot（成员名单与选择用），保持服务端顺序。
    public static func bots(_ state: JsonObject?) -> [Candidate] {
        let mains = state?.stringList("mainBotIds") ?? []
        return (state?.array("bots") ?? []).compactMap { b in
            guard let obj = b.objectValue, let id = obj.string("id") else { return nil }
            return Candidate(id: id, name: obj.string("name") ?? id, isMain: mains.contains(id), isPrivate: obj.bool("private") == true)
        }
    }

    /// 可选成员：私有 Bot 不能加入群；按名称搜索（不区分大小写，空查询返回全部）。
    public static func candidates(_ state: JsonObject?, query: String) -> [Candidate] {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return bots(state).filter { candidate in
            !candidate.isPrivate && (q.isEmpty || candidate.name.lowercased().contains(q))
        }
    }

    public enum Problem: Equatable, Sendable {
        case tooFew
        case tooMany
        case adminNotMember
        case noticeTooLong
    }

    /// 成员与管理员的本地校验（与上游 checkMembers / planRoomChange 一致）。
    public static func memberProblem(_ members: [String], admin: String?) -> Problem? {
        let distinct = Set(members)
        if distinct.count < minMembers { return .tooFew }
        if distinct.count > maxMembers { return .tooMany }
        if let admin, !distinct.contains(admin) { return .adminNotMember }
        return nil
    }

    public static func noticeProblem(_ notice: String) -> Problem? {
        // 长度按 UTF-16 单元（与服务端 JS length 一致）
        notice.trimmingCharacters(in: .whitespacesAndNewlines).utf16.count > noticeMax ? .noticeTooLong : nil
    }

    public static func problemText(_ p: Problem) -> String {
        switch p {
        case .tooFew: return I18n.tr("群聊至少需要 2 个 Bot", "A group chat needs at least two Bots")
        case .tooMany: return I18n.tr("群聊最多 12 个 Bot", "A group chat holds at most 12 Bots")
        case .adminNotMember: return I18n.tr("管理员必须是群成员", "The admin must be a member of the group")
        case .noticeTooLong: return I18n.tr("公告最多 2000 字", "A notice holds at most 2000 characters")
        }
    }

    /// 实际生效、网页端显示的回复模式：只有 mode 为 admin 且管理员仍是团队里的 Bot 时才是
    /// 管理员优先，否则全员轮流（网页端 shownMode、服务端 groups.js/tools.js 同此判定；
    /// 把管理员设为无或移出群时上游不改 mode）。
    public static func shownMode(_ room: Room, _ bots: [Candidate]) -> String {
        if room.mode == "admin", let admin = room.admin, bots.contains(where: { $0.id == admin }) {
            return "admin"
        }
        return "everyone"
    }

    public static func modeLabel(_ mode: String) -> String {
        switch mode {
        case "everyone": return I18n.tr("全员轮流", "Everyone in turn")
        default: return I18n.tr("管理员优先", "Admin first")
        }
    }

    public static func modeHint(_ mode: String) -> String {
        switch mode {
        case "everyone": return I18n.tr("每条普通消息由每位成员依次回复。", "Every member replies in turn to each plain message.")
        default: return I18n.tr("普通消息先交给管理员处理。", "Plain messages go to the admin first.")
        }
    }

    // MARK: - 请求体（POST /api/bot 的 payload）

    public enum Requests: Sendable {
        private static func ids(_ list: [String]) -> String {
            var seen = Set<String>()
            let distinct = list.filter { seen.insert($0).inserted }
            return "[" + distinct.map(JsonString.of).joined(separator: ",") + "]"
        }

        /// 新建群：与网页端一致，成员为 [管理员, ...其他]、admin=管理员、greet:true（管理员打招呼）。
        public static func createRoom(admin: String, others: [String], name: String) -> String {
            let members = [admin] + others.filter { $0 != admin }
            var body = "{\"members\":\(ids(members)),\"admin\":\(JsonString.of(admin)),\"greet\":true"
            let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty {
                body += ",\"name\":\(JsonString.of(trimmed))"
            }
            return body + "}"
        }

        public static func name(_ id: String, _ name: String) -> String {
            "{\"id\":\(JsonString.of(id)),\"name\":\(JsonString.of(name.trimmingCharacters(in: .whitespacesAndNewlines)))}"
        }

        public static func notice(_ id: String, _ notice: String) -> String {
            "{\"id\":\(JsonString.of(id)),\"notice\":\(JsonString.of(notice.trimmingCharacters(in: .whitespacesAndNewlines)))}"
        }

        /// 成员全量替换（一次提交，只做一次人数校验）。
        public static func members(_ id: String, _ members: [String]) -> String {
            "{\"id\":\(JsonString.of(id)),\"members\":\(ids(members))}"
        }

        public static func admin(_ id: String, _ admin: String?) -> String {
            "{\"id\":\(JsonString.of(id)),\"admin\":\(admin.map(JsonString.of) ?? "null")}"
        }

        public static func mode(_ id: String, _ mode: String) -> String {
            "{\"id\":\(JsonString.of(id)),\"mode\":\(JsonString.of(mode))}"
        }

        /// 统一权限预设；nil = 各 Bot 用自己的权限。
        public static func permission(_ id: String, _ preset: String?) -> String {
            "{\"id\":\(JsonString.of(id)),\"permission\":\(preset.map(JsonString.of) ?? "null")}"
        }

        public static func delete(_ id: String) -> String {
            "{\"id\":\(JsonString.of(id))}"
        }
    }

    /// create-room 应答里的新群 id。
    public static func createdId(_ value: JsonValue?) -> String? {
        value?.objectValue?.string("id")
    }
}
