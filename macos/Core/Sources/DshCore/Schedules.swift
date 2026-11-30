import Foundation

/// 定时任务（macos-im-schedules-usage，对齐 Android Schedules）：schedules 应答解码、时间规则与
/// 下次运行文案（网页端 timingText/nextText）、可暂停判定、按 Bot 与群聊分组、新建校验与 when 构造、
/// schedule-* 请求体。时间以注入的 now 毫秒与时区计算（纯函数可测）。
public enum Schedules {
    public static let titleMax = 120
    public static let everyMaxMinutes = 7 * 24 * 60

    public struct Task: Equatable, Sendable {
        public let id: String
        public let title: String
        public let prompt: String
        public let kind: String
        public let scheduledAt: String?
        public let everySeconds: Int64?
        public let time: String?
        public let timeZone: String?
        public let weekdays: [Int]
        public let expression: String?
        public let status: String
        public let state: String?
        public let sessionId: String?
        public let botId: String?
        public let roomId: String?

        public init(id: String, title: String, prompt: String, kind: String, scheduledAt: String?,
                    everySeconds: Int64?, time: String?, timeZone: String?, weekdays: [Int],
                    expression: String?, status: String, state: String?, sessionId: String?,
                    botId: String?, roomId: String?) {
            self.id = id
            self.title = title
            self.prompt = prompt
            self.kind = kind
            self.scheduledAt = scheduledAt
            self.everySeconds = everySeconds
            self.time = time
            self.timeZone = timeZone
            self.weekdays = weekdays
            self.expression = expression
            self.status = status
            self.state = state
            self.sessionId = sessionId
            self.botId = botId
            self.roomId = roomId
        }
    }

    public struct View: Equatable, Sendable {
        public let available: Bool
        public let canPause: Bool
        public let tasks: [Task]

        public init(available: Bool, canPause: Bool, tasks: [Task]) {
            self.available = available
            self.canPause = canPause
            self.tasks = tasks
        }
    }

    public static func decode(_ value: JsonValue?) -> View? {
        guard let o = value?.objectValue else { return nil }
        let available = o.bool("available") == true
        var tasks: [Task] = []
        for v in o.array("tasks") ?? [] {
            guard let t = v.objectValue, let id = t.nonEmptyString("id") else { continue }
            tasks.append(Task(
                id: id,
                title: t.string("title") ?? "",
                prompt: t.string("prompt") ?? "",
                kind: t.string("kind") ?? "",
                scheduledAt: t.string("scheduledAt"),
                everySeconds: t.int64("everySeconds"),
                time: t.string("time"),
                timeZone: t.string("timeZone"),
                weekdays: (t.array("weekdays") ?? []).compactMap(\.intValue),
                expression: t.string("expression"),
                status: t.string("status") ?? "",
                state: t.string("state"),
                sessionId: t.string("sessionId"),
                botId: t.string("botId"),
                roomId: t.string("roomId")
            ))
        }
        return View(available: available, canPause: o.bool("canPause") == true, tasks: tasks)
    }

    // ---- 时间与文案 ----

    /// ISO-8601 时刻 → epoch 毫秒（非法 nil；兼容带与不带小数秒）。
    public static func epoch(_ iso: String?) -> Int64? {
        guard let iso else { return nil }
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let plain = ISO8601DateFormatter()
        return fractional.date(from: iso)?.timeIntervalSince1970Milli
            ?? plain.date(from: iso)?.timeIntervalSince1970Milli
    }

    /// 时刻：HH:mm，秒非零时 HH:mm:ss（网页端 clock2）。
    public static func clock(_ time: String?) -> String {
        let raw = time ?? ""
        let chars = Array(raw)
        guard chars.count >= 5,
              chars[2] == ":",
              let _ = Int(String(chars[0..<2])), let _ = Int(String(chars[3..<5]))
        else { return String(chars.prefix(5)) }
        let hm = String(chars[0..<5])
        let sec = chars.count >= 8 && chars[5] == ":" ? String(chars[6..<8]) : ""
        return (sec.isEmpty || sec == "00") ? hm : "\(hm):\(sec)"
    }

    /// 月日与时分（不同年份带年；网页端 dayAndTime）。
    public static func dayAndTime(_ ms: Int64, now: Int64, zone: TimeZone) -> String {
        let at = Date(timeIntervalSince1970Milli: ms)
        let sameYear = Calendar.date(of: at, zone: zone).year == Calendar.date(of: Date(timeIntervalSince1970Milli: now), zone: zone).year
        let en = I18n.lang == .en
        let pattern: String
        if en {
            pattern = sameYear ? "MMM d, HH:mm" : "MMM d, yyyy, HH:mm"
        } else {
            pattern = sameYear ? "M月d日 HH:mm" : "yyyy年M月d日 HH:mm"
        }
        return Self.format(at, pattern: pattern, zone: zone, en: en)
    }

    static func format(_ date: Date, pattern: String, zone: TimeZone, en: Bool) -> String {
        let f = DateFormatter()
        f.locale = en ? Locale(identifier: "en_US_POSIX") : Locale(identifier: "zh_CN")
        f.timeZone = zone
        f.dateFormat = pattern
        return f.string(from: date)
    }

    static let zhDays = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"]
    static let enDays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]

    /// 星期几（1=周一 … 7=周日）。
    public static func dayName(_ day: Int) -> String {
        let list = I18n.lang == .en ? enDays : zhDays
        return day >= 1 && day <= 7 ? list[day - 1] : "?"
    }

    public static func weekdayNames(_ days: [Int]) -> String {
        days.map(dayName).joined(separator: I18n.lang == .en ? ", " : "、")
    }

    public static func everyText(_ seconds: Int64) -> String {
        if seconds <= 0 { return "" }
        if seconds % 86400 == 0 {
            return seconds == 86400 ? I18n.tr("每天", "Every day") : I18n.tr("每 \(seconds / 86400) 天", "Every \(seconds / 86400) days")
        }
        if seconds % 3600 == 0 {
            return seconds == 3600 ? I18n.tr("每小时", "Every hour") : I18n.tr("每 \(seconds / 3600) 小时", "Every \(seconds / 3600) hours")
        }
        let m = Int((Double(seconds) / 60.0).rounded())
        return m <= 1 ? I18n.tr("每分钟", "Every minute") : I18n.tr("每 \(m) 分钟", "Every \(m) minutes")
    }

    /// 时间规则（网页端 timingText）；任务时区与本机不同时注明。
    public static func timingText(_ t: Task, now: Int64, zone: TimeZone) -> String {
        let tz: String
        if let taskZone = t.timeZone, !taskZone.isEmpty, taskZone != zone.identifier {
            tz = I18n.lang == .en ? " (\(taskZone))" : "（\(taskZone)）"
        } else {
            tz = ""
        }
        let c = clock(t.time)
        switch t.kind {
        case "after", "at":
            if let at = epoch(t.scheduledAt) {
                return I18n.tr("一次，\(dayAndTime(at, now: now, zone: zone))", "Once, \(dayAndTime(at, now: now, zone: zone))")
            }
            return I18n.tr("一次", "Once")
        case "every":
            return t.everySeconds.map(everyText) ?? ""
        case "daily":
            return I18n.tr("每天 \(c)", "Every day at \(c)") + tz
        case "weekly":
            let days = Array(Set(t.weekdays)).sorted()
            let joined = days.map(String.init).joined(separator: ",")
            let base: String
            switch joined {
            case "1,2,3,4,5": base = I18n.tr("每个工作日 \(c)", "Every weekday at \(c)")
            case "6,7": base = I18n.tr("每个周末 \(c)", "Every weekend at \(c)")
            case "1,2,3,4,5,6,7": base = I18n.tr("每天 \(c)", "Every day at \(c)")
            default: base = I18n.tr("每\(weekdayNames(days)) \(c)", "Every \(weekdayNames(days)) at \(c)")
            }
            return base + tz
        case "cron":
            return I18n.tr("按计划 \(t.expression ?? "")", "On the schedule \(t.expression ?? "")") + tz
        case "rrule":
            return I18n.tr("自定义计划", "Custom schedule")
        default:
            return ""
        }
    }

    /// 是否已逾期（显式 overdue 或无 state 字段时 active 且已过预定时刻）。
    public static func isOverdue(_ t: Task, now: Int64) -> Bool {
        let at = epoch(t.scheduledAt)
        return t.state == "overdue" || (t.state == nil && t.status == "active" && at != nil && at! <= now)
    }

    /// 下次运行（网页端 nextText）。
    public static func nextText(_ t: Task, now: Int64, zone: TimeZone) -> String {
        let at = epoch(t.scheduledAt)
        if isOverdue(t, now: now), let at {
            return I18n.tr("已逾期：\(dayAndTime(at, now: now, zone: zone))", "Overdue: \(dayAndTime(at, now: now, zone: zone))")
        }
        if t.status == "paused" { return I18n.tr("已暂停", "Paused") }
        if t.status == "active", let at {
            return I18n.tr("下次：\(dayAndTime(at, now: now, zone: zone))", "Next: \(dayAndTime(at, now: now, zone: zone))")
        }
        return I18n.tr("已结束", "Finished")
    }

    /// 到点的一次性任务（暂停会让它永不运行）。
    public static func lateOnce(_ t: Task, now: Int64) -> Bool {
        (t.kind == "at" || t.kind == "after") && (epoch(t.scheduledAt).map { $0 <= now } ?? false)
    }

    /// 可暂停或恢复（网页端 canPauseTask，另需远端 canPause）。
    public static func canPause(_ view: View, _ t: Task, now: Int64) -> Bool {
        view.canPause && (t.status == "active" || t.status == "paused") && !lateOnce(t, now: now)
    }

    // ---- 分组 ----

    public struct Group: Equatable, Sendable {
        public let ownerId: String
        public let name: String
        public let isRoom: Bool
        public let tasks: [Task]
    }

    /// 按 state.bots 再 state.rooms 的顺序分组（网页端 byChat）；onlyOwner 非空时只留该对象。
    /// 既有 botId 又有 roomId 的任务归入该 Bot，行内另注明所在群聊。
    public static func groups(_ state: JsonObject?, _ view: View, onlyOwner: String? = nil) -> [Group] {
        func named(_ key: String) -> [(String, String)] {
            (state?.array(key) ?? []).compactMap { $0.objectValue }.compactMap { o in
                o.string("id").map { ($0, o.string("name") ?? $0) }
            }
        }
        let bots = named("bots").map { entry in
            Group(ownerId: entry.0, name: entry.1, isRoom: false, tasks: view.tasks.filter { $0.botId == entry.0 })
        }
        let rooms = named("rooms").map { entry in
            Group(ownerId: entry.0, name: entry.1, isRoom: true, tasks: view.tasks.filter { $0.botId == nil && $0.roomId == entry.0 })
        }
        return (bots + rooms).filter { !$0.tasks.isEmpty && (onlyOwner == nil || $0.ownerId == onlyOwner) }
    }

    /// 按 state.rooms 解析群聊名称（Bot 分组内带 roomId 的任务注明所在群聊）。
    public static func roomName(_ state: JsonObject?, _ roomId: String?) -> String? {
        guard let roomId, !roomId.isEmpty else { return nil }
        return (state?.array("rooms") ?? []).compactMap(\.objectValue).first { $0.string("id") == roomId }?.string("name")
    }

    /// 某 Bot 进行中的任务数（Bot 详情「定时任务」行）。
    public static func activeCount(_ view: View?, _ botId: String) -> Int {
        view?.tasks.filter { $0.botId == botId && $0.status == "active" }.count ?? 0
    }

    // ---- 新建 ----

    public enum When: Equatable, Sendable {
        /// 一次：绝对时刻（表单按本机时区解释的本地日期时间换算而来）。
        case once(at: Date)
        case daily(hour: Int, minute: Int)
        case weekly(hour: Int, minute: Int, weekdays: Set<Int>)
        /// 重复：每隔 count 个 unitMinutes 分钟（分钟 1、小时 60、天 1440）。
        case every(count: Int, unitMinutes: Int)
    }

    /// 本地预校验（网页端 TaskForm 与上游 selectorOf）；通过时 nil。
    public static func createProblem(target: String?, title: String, prompt: String, whenValue: When, now: Int64) -> String? {
        if target == nil || target!.isEmpty || target!.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return I18n.tr("选择发送给谁", "Choose who it goes to")
        }
        if title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return I18n.tr("给任务起个名字", "Give the task a name")
        }
        if title.trimmingCharacters(in: .whitespacesAndNewlines).utf16.count > titleMax {
            return I18n.tr("名称不超过 \(titleMax) 字", "Keep the name under \(titleMax) characters")
        }
        if prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return I18n.tr("写下 Bot 要做的事", "Say what the Bot should do")
        }
        switch whenValue {
        case .once(let at):
            if Int64(at.timeIntervalSince1970 * 1000) <= now {
                return I18n.tr("选择将来的时间", "Pick a time in the future")
            }
        case .daily(let hour, let minute):
            if !(0...23).contains(hour) || !(0...59).contains(minute) {
                return I18n.tr("时刻无效", "Invalid time")
            }
        case .weekly(let hour, let minute, let weekdays):
            if !(0...23).contains(hour) || !(0...59).contains(minute) {
                return I18n.tr("时刻无效", "Invalid time")
            }
            if weekdays.isEmpty || weekdays.contains(where: { !(1...7).contains($0) }) {
                return I18n.tr("至少选一天", "Pick at least one day")
            }
        case .every(let count, let unitMinutes):
            let minutes = Int64(count) * Int64(unitMinutes)
            if count < 1 || unitMinutes < 1 || !(1...Int64(everyMaxMinutes)).contains(minutes) {
                return I18n.tr("重复间隔为 1 分钟到 7 天", "Repeat every 1 minute to 7 days")
            }
        }
        return nil
    }

    static func hm(_ h: Int, _ m: Int) -> String {
        String(format: "%02d:%02d", h, m)
    }

    /// when 参数（上游 selectorOf 的输入）。
    public static func whenJson(_ w: When, zone: TimeZone) -> String {
        switch w {
        case .once(let at):
            return "{\"kind\":\"at\",\"at\":\(JsonString.of(ISO8601DateFormatter().string(from: at)))}"
        case .daily(let hour, let minute):
            return "{\"kind\":\"daily\",\"time\":\"\(hm(hour, minute))\",\"timeZone\":\(JsonString.of(zone.identifier))}"
        case .weekly(let hour, let minute, let weekdays):
            let days = weekdays.sorted().map(String.init).joined(separator: ",")
            return "{\"kind\":\"weekly\",\"time\":\"\(hm(hour, minute))\",\"timeZone\":\(JsonString.of(zone.identifier)),\"weekdays\":[\(days)]}"
        case .every(let count, let unitMinutes):
            return "{\"kind\":\"every\",\"minutes\":\(Int64(count) * Int64(unitMinutes))}"
        }
    }

    /// 请求体（schedules.js endpoints 的参数，源码核对）。
    public enum Requests {
        public static func list() -> String { "{}" }
        public static func create(target: String, title: String, prompt: String, w: When, zone: TimeZone) -> String {
            "{\"target\":\(JsonString.of(target)),\"title\":\(JsonString.of(title.trimmingCharacters(in: .whitespacesAndNewlines))),\"prompt\":\(JsonString.of(prompt.trimmingCharacters(in: .whitespacesAndNewlines))),\"when\":\(whenJson(w, zone: zone))}"
        }
        public static func pause(_ t: Task, active: Bool) -> String {
            "{\"sessionId\":\(JsonString.of(t.sessionId ?? "")),\"id\":\(JsonString.of(t.id)),\"active\":\(active)}"
        }
        public static func delete(_ t: Task) -> String {
            "{\"sessionId\":\(JsonString.of(t.sessionId ?? "")),\"id\":\(JsonString.of(t.id))}"
        }
    }
}

extension Date {
    /// epoch 毫秒便捷换算（Schedules/Usage 共用）。
    init(timeIntervalSince1970Milli ms: Int64) {
        self.init(timeIntervalSince1970: Double(ms) / 1000)
    }

    var timeIntervalSince1970Milli: Int64 {
        Int64((timeIntervalSince1970 * 1000).rounded())
    }
}

extension Calendar {
    /// 指定时区的日历（Schedules/Usage 共用）。
    static func of(_ zone: TimeZone) -> Calendar {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = zone
        return c
    }

    /// 某时刻在指定时区的年月日。
    static func date(of date: Date, zone: TimeZone) -> (year: Int, month: Int, day: Int) {
        let c = Calendar.of(zone)
        let comps = c.dateComponents([.year, .month, .day], from: date)
        return (comps.year ?? 0, comps.month ?? 0, comps.day ?? 0)
    }
}
