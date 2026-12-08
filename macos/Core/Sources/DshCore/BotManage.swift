import Foundation

/// Bot 详情与设置（macos-bot-group-manage，与 `BotManage.kt` 对齐）：从 state 解码 Bot 资料、
/// 模型目录、思考强度与权限目录，做与网页端一致的入口显隐判定，并生成各写端点的请求体。
/// 端点形态见 tech/dsbot-api 的 bot-manage-endpoints-0310。拒绝原因以服务端为准，这里的校验
/// 只用于提前提示；畸形字段一律降级（nil/空），绝不抛异常。
public enum BotManage: Sendable {
    /// 网页端选形器的 20 种形象（同名同序，不含仅兼容旧数据的 magnet/ring/gem）。
    public static var shapes: [String] { AvatarShapes.pickerShapes }

    /// 形象名的界面标签：旧名先换成现名（zed→小熊、hex→花朵等），未知形象原样显示。
    public static func shapeLabel(_ shape: String?) -> String {
        switch shape {
        case nil: return I18n.tr("默认", "Default")
        case .some(let raw):
            switch AvatarShapes.resolveShape(raw) {
            case "whale": return I18n.tr("鲸鱼", "Whale")
            case "star": return I18n.tr("星星", "Star")
            case "moon": return I18n.tr("月亮", "Moon")
            case "cloud": return I18n.tr("云朵", "Cloud")
            case "spark": return I18n.tr("火花", "Spark")
            case "bear": return I18n.tr("小熊", "Bear")
            case "puppy": return I18n.tr("小狗", "Puppy")
            case "kitty": return I18n.tr("小猫", "Kitty")
            case "bunny": return I18n.tr("兔子", "Bunny")
            case "octopus": return I18n.tr("章鱼", "Octopus")
            case "sprout": return I18n.tr("新芽", "Sprout")
            case "bloom": return I18n.tr("花朵", "Blossom")
            case "acorn": return I18n.tr("橡果", "Acorn")
            case "squircle": return I18n.tr("圆角方", "Squircle")
            case "gumdrop": return I18n.tr("软糖", "Gumdrop")
            case "peanut": return I18n.tr("花生", "Peanut")
            case "saucer": return I18n.tr("飞碟", "Saucer")
            case "beacon": return I18n.tr("灯塔", "Beacon")
            case "pebbles": return I18n.tr("鹅卵石", "Pebbles")
            case "plus": return I18n.tr("加号", "Plus")
            case "magnet": return I18n.tr("磁铁", "Magnet")
            case "ring": return I18n.tr("圆环", "Ring")
            case "gem": return I18n.tr("宝石", "Gem")
            case .some(let other): return other
            case nil: return raw
            }
        }
    }

    /// 网页端 CHARACTER_COLORS 的 12 种颜色（同名同序）。
    public static var colors: [String] { AvatarShapes.characterColors }

    /// 颜色名 → 0xRRGGBB（网页端 inks.js 的首色；未知颜色按 gray）。
    public static func colorRgb(_ name: String?) -> Int {
        switch name {
        case "deepseek": return 0x4D6BFE
        case "charcoal": return 0x141416
        case "graphite": return 0x2D2D2D
        case "rose": return 0xEC2F6B
        case "sky": return 0x0AA8D6
        case "tangerine": return 0xFF6900
        case "cobalt": return 0x082DFF
        case "black": return 0x000000
        case "brown": return 0x9A6B44
        case "red": return 0xFF3E51
        case "orange": return 0xFF6B1A
        case "yellow": return 0xFFB020
        case "green": return 0x10B981
        case "cyan": return 0x06B6D4
        case "blue": return 0x2563EB
        case "violet": return 0x8B5CF6
        case "magenta": return 0xF43F85
        case "aurora": return 0x00B8D4
        default: return 0x8A8F98
        }
    }

    public static let nameMax = 40
    public static let roleMax = 24

    public struct Profile: Equatable, Sendable {
        public let id: String
        public let name: String
        public let role: String
        public let instructions: String
        public let model: String?
        /// 最近实际使用的模型（要求的模型缺省时的显示回退）。
        public let appliedModel: String?
        public let effort: String?
        public let permission: String?
        public let isPrivate: Bool
        public let pinned: Bool
        public let hidden: Bool
        public let color: String?
        public let shape: String?
        public let hasPhoto: Bool
        /// 照片头像的 data URL（state 内嵌的 avatar.image；以引用形态下发时为 nil）。
        public let photo: String?
        public let workDir: String?
        public let isMain: Bool
        /// 第一个 Main Bot（侧栏磁贴）：网页端不提供置顶/隐藏。
        public let isTile: Bool
        /// 唯一的 Main Bot：不能取消 Main 角色。
        public let onlyMain: Bool
        public let inGroup: Bool

        /// 模型显示用：要求的模型优先，其次最近实际使用的。
        public var currentModel: String? { model ?? appliedModel }

        /// 形象外观（macos-avatar-marks）：形象与颜色按网页端规则解析，带照片头像数据。
        public var look: AvatarShapes.Look {
            var fields: [(String, JsonValue)] = []
            if let shape { fields.append(("shape", .string(shape))) }
            if let photo { fields.append(("image", .string(photo))) }
            return AvatarShapes.lookOf(botId: id, avatar: fields.isEmpty ? nil : JsonObject(fields), color: color)
        }
    }

    public struct Model: Equatable, Sendable {
        public let ref: String
        public let name: String
        public let provider: String
        public let providerName: String
        public let needsKey: Bool
    }

    public struct ModelGroup: Equatable, Sendable {
        public let providerName: String
        public let models: [Model]
    }

    public struct Effort: Equatable, Sendable {
        public let id: String
        public let name: String
        public let description: String?
    }

    public struct Efforts: Equatable, Sendable {
        public let efforts: [Effort]
        public let defaultEffort: String?
    }

    public struct Permission: Equatable, Sendable {
        public let value: String
        public let name: String
    }

    public struct Permissions: Equatable, Sendable {
        public let options: [Permission]
        public let defaultPreset: String?
    }

    public struct PrivateArchive: Equatable, Sendable {
        public let id: String
        public let name: String
        public let workDir: String?

        public init(id: String, name: String, workDir: String?) {
            self.id = id
            self.name = name
            self.workDir = workDir
        }
    }

    // MARK: - 解码

    /// state 里某个 Bot 的资料；不存在或形态不对返回 nil。
    public static func profileOf(_ state: JsonObject?, _ botId: String) -> Profile? {
        guard let state else { return nil }
        guard let bot = (state.array("bots") ?? []).compactMap(\.objectValue).first(where: { $0.string("id") == botId }) else {
            return nil
        }
        let mains = state.stringList("mainBotIds")
        let avatar = bot.object("avatar")
        let inGroup = (state.array("rooms") ?? []).contains { room in
            guard let room = room.objectValue else { return false }
            return room.stringList("members").contains(botId)
        }
        return Profile(
            id: botId,
            name: bot.string("name") ?? "",
            role: bot.string("role") ?? "",
            instructions: bot.string("instructions") ?? "",
            model: bot.string("model"),
            appliedModel: bot.string("appliedModel"),
            effort: bot.string("effort"),
            permission: bot.string("permission"),
            isPrivate: bot.bool("private") == true,
            pinned: bot.bool("pinned") == true,
            hidden: bot.bool("hidden") == true,
            color: bot.string("color"),
            shape: avatar?.string("shape"),
            hasPhoto: avatar.map { $0.contains("image") || $0.contains("imageRef") } ?? false,
            photo: avatar?.string("image"),
            workDir: bot.string("workDir"),
            isMain: mains.contains(botId),
            isTile: mains.first == botId,
            onlyMain: mains.count == 1 && mains.first == botId,
            inGroup: inGroup
        )
    }

    /// 团队里全部 Bot 的名字（重名检查用），按 id。
    public static func botNames(_ state: JsonObject?) -> [String: String] {
        var out: [String: String] = [:]
        for bot in (state?.array("bots") ?? []) {
            guard let obj = bot.objectValue, let id = obj.string("id") else { continue }
            out[id] = obj.string("name") ?? ""
        }
        return out
    }

    /// state.models 按服务商分组（保持服务端顺序）；畸形条目跳过。
    public static func models(_ state: JsonObject?) -> [ModelGroup] {
        let list = (state?.array("models") ?? []).compactMap { m -> Model? in
            guard let obj = m.objectValue, let ref = obj.string("ref") else { return nil }
            let provider = obj.string("provider") ?? String(ref.prefix { $0 != "/" })
            return Model(
                ref: ref,
                name: obj.string("name") ?? obj.string("id") ?? ref,
                provider: provider,
                providerName: obj.string("providerName") ?? provider,
                needsKey: obj.bool("needsKey") == true
            )
        }
        var order: [String] = []
        var groups: [String: [Model]] = [:]
        for model in list {
            if groups[model.providerName] == nil { order.append(model.providerName) }
            groups[model.providerName, default: []].append(model)
        }
        return order.map { ModelGroup(providerName: $0, models: groups[$0] ?? []) }
    }

    /// 模型 ref 的显示名（目录里没有时显示 ref 本身）。
    public static func modelName(_ state: JsonObject?, _ ref: String?) -> String? {
        guard let ref else { return nil }
        let hit = models(state).flatMap(\.models).first { $0.ref == ref }
        return hit.map { "\($0.name) · \($0.providerName)" } ?? ref
    }

    /// 运行引擎：服务商以 local- 开头的是本地 Agent（该服务商即引擎），其余为 model；空 ref 为 nil。
    /// 近似判定：上游只把已知的 local-<cli> 与 local-acp-* 当本地 Agent；服务商恰好以 local- 开头时
    /// 只会多一次确认，无害。
    public static func engineOf(_ ref: String?) -> String? {
        guard let ref, !ref.isEmpty else { return nil }
        let provider = String(ref.prefix { $0 != "/" })
        return provider.hasPrefix("local-") ? provider : "model"
    }

    /// 从 current 换到 next 是否改变运行引擎（需二次确认并带 changeEngine:true）。
    /// 当前没有模型时视为 model。
    public static func needsEngineConfirm(current: String?, next: String) -> Bool {
        (engineOf(current) ?? "model") != engineOf(next)
    }

    /// efforts 应答（实测：{efforts:[{id,name}]}，无级别时为空数组）。
    public static func efforts(_ value: JsonValue?) -> Efforts {
        guard let obj = value?.objectValue else { return Efforts(efforts: [], defaultEffort: nil) }
        let list = (obj.array("efforts") ?? []).compactMap { e -> Effort? in
            guard let eo = e.objectValue, let id = eo.string("id") else { return nil }
            return Effort(id: id, name: eo.string("name") ?? id, description: eo.string("description"))
        }
        return Efforts(efforts: list, defaultEffort: obj.string("defaultEffort"))
    }

    /// state.permissions（实测 {options[{value,name}], defaultPreset}）；缺失或无选项为 nil（入口隐藏）。
    public static func permissions(_ state: JsonObject?) -> Permissions? {
        guard let obj = state?.object("permissions") else { return nil }
        let options = (obj.array("options") ?? []).compactMap { p -> Permission? in
            guard let po = p.objectValue, let value = po.string("value") else { return nil }
            return Permission(value: value, name: po.string("name") ?? value)
        }
        guard !options.isEmpty else { return nil }
        return Permissions(options: options, defaultPreset: obj.string("defaultPreset"))
    }

    /// 保留关闭的已删除私有 Bot。
    public static func privateArchives(_ state: JsonObject?) -> [PrivateArchive] {
        (state?.array("privateArchives") ?? []).compactMap { a in
            guard let obj = a.objectValue, let id = obj.string("id") else { return nil }
            return PrivateArchive(id: id, name: obj.string("name") ?? id, workDir: obj.string("workDir"))
        }
    }

    // MARK: - 名称校验（上游 shared/mentions.js nameProblem 与 roster.js 重名规则）

    private static let allWords: Set<String> = ["all", "everyone", "所有人", "全体"]
    private static let userWords: Set<String> = ["user", "you"]

    public enum NameProblem: Equatable, Sendable {
        case empty
        case badChar
        case callsAll
        case userWord
        case taken
    }

    /// 名称问题；others 为团队 Bot 的 id→名，selfId 是正在改名的 Bot（不与自己比）。
    /// 名称先 trim 并截到 40 字，与服务端一致。无问题返回 nil。
    public static func nameProblem(_ name: String, others: [String: String], selfId: String? = nil) -> NameProblem? {
        // 截断按 UTF-16 单元（与服务端 JS substring 一致；不切开代理对）
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let units = Array(trimmed.utf16)
        let text = units.count > nameMax ? String(decoding: units.prefix(nameMax), as: UTF16.self) : trimmed
        if text.isEmpty { return .empty }
        if text.contains("@") || text.contains("`") || text.contains("\r") || text.contains("\n") { return .badChar }
        let lower = text.lowercased()
        if allWords.contains(lower) { return .callsAll }
        if userWords.contains(lower) { return .userWord }
        if others.contains(where: { id, n in id != selfId && n.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == lower }) {
            return .taken
        }
        return nil
    }

    public static func nameProblemText(_ p: NameProblem) -> String {
        switch p {
        case .empty: return I18n.tr("请输入名称", "Enter a name")
        case .badChar: return I18n.tr("名称不能包含 @、` 或换行", "A name cannot contain @, ` or a line break")
        case .callsAll: return I18n.tr("这个词在群里会呼叫所有人，不能作为 Bot 名称", "This word calls everyone in a group, so it cannot be a Bot name")
        case .userWord: return I18n.tr("这个词在聊天里代表你，不能作为 Bot 名称", "This word stands for you in a chat, so it cannot be a Bot name")
        case .taken: return I18n.tr("已有同名的 Bot", "A Bot with this name already exists")
        }
    }

    // MARK: - 入口显隐（网页端 BotSettings）

    /// 私有开关：已私有可随时关闭；打开需要非 Main、不在群里、有自己的工作文件夹。
    public static func canTogglePrivate(_ p: Profile) -> Bool {
        p.isPrivate || (!p.isMain && !p.inGroup && !(p.workDir ?? "").isEmpty)
    }

    /// 私有开关不可用时的说明（可用时为私有含义说明）。
    public static func privateHint(_ p: Profile) -> String {
        if p.isPrivate {
            return I18n.tr("其他 Bot 读不到它的文件夹、记忆和聊天，它分享给别人的内容需要你批准。", "Other Bots cannot read its folder, memory or chats, and you approve what it shares with them.")
        }
        if p.isMain {
            return I18n.tr("Main Bot 不能设为私有。", "A Main Bot cannot be private.")
        }
        if p.inGroup {
            return I18n.tr("先让它离开所在的群聊，才能设为私有。", "Leave its group chats before making it private.")
        }
        if (p.workDir ?? "").isEmpty {
            return I18n.tr("先为它选择自己的工作文件夹。", "Choose a working folder of its own first.")
        }
        return I18n.tr("其他 Bot 读不到它的文件夹、记忆和聊天，它分享给别人的内容需要你批准。", "Other Bots cannot read its folder, memory or chats, and you approve what it shares with them.")
    }

    /// Main Bot 开关：私有 Bot 不可设；唯一 Main Bot 不可取消。
    public static func canToggleMain(_ p: Profile) -> Bool {
        !p.isPrivate && !p.onlyMain
    }

    public static func canDelete(_ p: Profile) -> Bool { !p.isMain }

    public static func canDuplicate(_ p: Profile) -> Bool { !p.isPrivate }

    /// 侧栏置顶：磁贴（第一个 Main Bot）不提供；隐藏：任何 Main Bot 都不提供。
    public static func canPin(_ p: Profile) -> Bool { !p.isTile }

    public static func canHide(_ p: Profile) -> Bool { !p.isTile && !p.isMain }

    // MARK: - 请求体（POST /api/bot 的 payload）

    public enum Requests: Sendable {
        private static func field(_ k: String, _ v: String?) -> String {
            "\(JsonString.of(k)):\(v.map(JsonString.of) ?? "null")"
        }

        /// create-bot：空的可选项不发送（服务端取默认）；effort 只在选了模型时发送。
        public static func createBot(name: String, role: String, instructions: String, model: String?, effort: String?, color: String?, shape: String?) -> String {
            var parts = [field("name", name.trimmingCharacters(in: .whitespacesAndNewlines))]
            if !role.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                parts.append(field("role", role.trimmingCharacters(in: .whitespacesAndNewlines)))
            }
            if !instructions.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                parts.append(field("instructions", instructions.trimmingCharacters(in: .whitespacesAndNewlines)))
            }
            if let model, !model.isEmpty {
                parts.append(field("model", model))
                if let effort, !effort.isEmpty {
                    parts.append(field("effort", effort))
                }
            }
            if let color, !color.isEmpty {
                parts.append(field("color", color))
            }
            if let shape, !shape.isEmpty {
                parts.append("\(JsonString.of("avatar")):{\(field("shape", shape))}")
            }
            return "{" + parts.joined(separator: ",") + "}"
        }

        /// update-bot 的单字段补丁：value 为 nil 表示清除（color/effort）。
        public static func updateText(_ id: String, _ key: String, _ value: String?) -> String {
            "{" + field("id", id) + "," + field(key, value) + "}"
        }

        public static func updateBool(_ id: String, _ key: String, _ value: Bool) -> String {
            "{" + field("id", id) + ",\(JsonString.of(key)):\(value)}"
        }

        /// 换模型：引擎变化时带 changeEngine:true（用户已确认）。
        public static func updateModel(_ id: String, _ ref: String, changeEngine: Bool) -> String {
            "{" + field("id", id) + "," + field("model", ref) + (changeEngine ? ",\"changeEngine\":true" : "") + "}"
        }

        /// 换形象：只改 shape（照片头像在头像库处理；这里设形象即换成形象头像）。
        public static func updateShape(_ id: String, _ shape: String) -> String {
            "{" + field("id", id) + ",\(JsonString.of("avatar")):{" + field("shape", shape) + "}}"
        }

        /// 设照片头像（macos-avatars-folders）：保留形象，换上照片（网页端 {...bot.avatar, image}）。
        public static func updatePhoto(_ id: String, _ shape: String?, _ image: String) -> String {
            let avatar = (shape.map { "{\(field("shape", $0))," } ?? "{") + field("image", image) + "}"
            return "{" + field("id", id) + ",\"avatar\":" + avatar + "}"
        }

        /// 移除照片：有形象时只留形象，否则清除头像。
        public static func removePhoto(_ id: String, _ shape: String?) -> String {
            let avatar = shape.map { "{\(field("shape", $0))}" } ?? "null"
            return "{" + field("id", id) + ",\"avatar\":" + avatar + "}"
        }

        public static func idOnly(_ id: String) -> String {
            "{" + field("id", id) + "}"
        }

        public static func setMain(_ id: String, _ main: Bool) -> String {
            "{" + field("id", id) + ",\"main\":\(main)}"
        }

        public static func setFlag(_ id: String, _ key: String, _ value: Bool) -> String {
            "{" + field("id", id) + ",\(JsonString.of(key)):\(value)}"
        }

        public static func efforts(_ ref: String) -> String {
            "{" + field("ref", ref) + "}"
        }
    }

    /// 写操作失败的可读原因：服务端 message 优先（具体原因），缺失时按错误码。
    public static func errorText(code: String?, message: String?) -> String {
        // bot/internal 的 message 是内部异常原文（如 TypeError），不直接给用户看
        if code != "bot/internal", let message, !message.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return message
        }
        let reason = code.map(DsbotApi.reason(of:))
        switch reason {
        case .readOnly: return I18n.tr("团队当前只读（另一处正在使用）", "The team is read-only right now (in use elsewhere)")
        case .notFound: return I18n.tr("对象已不存在", "It no longer exists")
        case .stale: return I18n.tr("内容已变化，请刷新后重试", "It changed. Refresh and try again")
        case .badInput: return I18n.tr("输入无效", "Invalid input")
        case .serverError: return I18n.tr("服务端出错，请稍后重试", "The server hit an error. Try again later")
        case nil: return I18n.tr("网络错误，请稍后重试", "Network error. Try again later")
        default: return I18n.tr("操作被拒绝", "The server refused this change")
        }
    }
}
