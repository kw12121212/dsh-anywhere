import Foundation

/// 聊天记录的行模型（macos-bot-chat-shell）：在消息条目之间插入时间分隔行、给每行稳定的 id、
/// 消息时间的格式化，以及同时渲染的条目区间。纯逻辑，排版由视图层完成。
public enum ChatTranscript: Sendable {
    /// 同时渲染的消息条目上限：超出时只渲染视口附近的一段（见 `window`）。
    public static let maxRenderedItems = 400
    /// 渲染窗口在视口上方保留的条目数：可见条目向上翻这么多条以内窗口不动。
    public static let windowBack = 150
    /// 可见条目离窗口某一端不足这么多条时，窗口围绕它重新居中。
    public static let windowEdge = 30
    /// 与上一条消息的间隔达到该分钟数即插入时间分隔行。
    public static let separatorGapMinutes = 60

    public struct Row: Equatable, Sendable, Identifiable {
        public enum Kind: Equatable, Sendable {
            case separator(String)
            case item(ChatRender.Item)
        }

        public let id: String
        public let kind: Kind
        /// 消息行下方显示的时间（今天只显示时:分，其余带日期前缀）；非消息或无时间为 nil。
        public let clock: String?
        /// 条目在完整条目数组中的下标（含未参与渲染的前缀；分隔行为 nil）——滚动位置记忆按它记录。
        public let index: Int?

        public init(id: String, kind: Kind, clock: String?, index: Int? = nil) {
            self.id = id
            self.kind = kind
            self.clock = clock
            self.index = index
        }
    }

    /// 条目 → 行：消息之间跨本地日历日或间隔达到 `separatorGapMinutes` 时，在其前插入分隔行
    /// （文案为日期标签加该条消息的时间）；非消息条目不参与时间比较。
    /// `baseIndex`：`items` 在完整条目数组中的起始下标（渲染窗口从前面隐藏了更早条目时不为 0）。
    public static func rows(
        items: [ChatRender.Item],
        baseIndex: Int = 0,
        calendar: Calendar = .current,
        now: Date = Date()
    ) -> [Row] {
        var out: [Row] = []
        var previous: Int64? = nil
        // 同 id 的行（内容完全相同的无序号消息、相同的工具卡）加出现序号：行 id 在列表内必须唯一。
        var seen: [String: Int] = [:]
        func push(_ id: String, _ kind: Row.Kind, clock: String?, index: Int?) {
            let occurrence = seen[id, default: 0]
            seen[id] = occurrence + 1
            out.append(Row(id: occurrence == 0 ? id : "\(id)#\(occurrence)", kind: kind, clock: clock, index: index))
        }
        for (offset, item) in items.enumerated() {
            let index = baseIndex + offset
            if case .message(let message) = item, let time = message.time, time > 0 {
                if let previous, needsSeparator(previous: previous, current: time, calendar: calendar) {
                    let text = separatorLabel(time, calendar: calendar, now: now)
                    push("s\(previous)-\(time)", .separator(text), clock: nil, index: nil)
                }
                push(rowId(item), .item(item), clock: timeLabel(time, calendar: calendar, now: now), index: index)
                previous = time
            } else {
                push(rowId(item), .item(item), clock: nil, index: index)
            }
        }
        return out
    }

    /// 是否需要在 `current` 之前插分隔行：与 `previous` 不在同一本地日历日，或间隔达到阈值分钟。
    public static func needsSeparator(previous: Int64, current: Int64, calendar: Calendar) -> Bool {
        let a = date(previous)
        let b = date(current)
        let dayA = calendar.dateComponents([.year, .month, .day], from: a)
        let dayB = calendar.dateComponents([.year, .month, .day], from: b)
        if dayA != dayB { return true }
        return b.timeIntervalSince(a) >= Double(separatorGapMinutes) * 60
    }

    /// 时:分（24 小时制，本机时区）；时间无效为 nil。
    public static func clock(_ time: Int64?, calendar: Calendar = .current) -> String? {
        guard let time, time > 0 else { return nil }
        let parts = calendar.dateComponents([.hour, .minute], from: date(time))
        guard let hour = parts.hour, let minute = parts.minute else { return nil }
        return String(format: "%02d:%02d", hour, minute)
    }

    /// 消息下方的时间文案：与 `now` 同一天只显示时:分，其余在前面带日期标签
    ///（「昨天 18:05」「12月2日 18:05」；英文为「Yesterday 18:05」）。
    public static func timeLabel(_ time: Int64?, calendar: Calendar = .current, now: Date = Date()) -> String? {
        guard let time, time > 0, let clock = clock(time, calendar: calendar) else { return nil }
        let target = calendar.dateComponents([.year, .month, .day], from: date(time))
        let today = calendar.dateComponents([.year, .month, .day], from: now)
        return target == today ? clock : "\(dayLabel(time, calendar: calendar, now: now)) \(clock)"
    }

    /// 分隔行文案：日期标签 + 时:分。
    public static func separatorLabel(_ time: Int64, calendar: Calendar = .current, now: Date = Date()) -> String {
        let label = dayLabel(time, calendar: calendar, now: now)
        guard let clock = clock(time, calendar: calendar) else { return label }
        return "\(label) \(clock)"
    }

    /// 日期标签：与 `now` 同一天为「今天」，前一天为「昨天」，同年为「月日」，其余带年份。
    public static func dayLabel(_ time: Int64, calendar: Calendar = .current, now: Date = Date()) -> String {
        let target = calendar.dateComponents([.year, .month, .day], from: date(time))
        let today = calendar.dateComponents([.year, .month, .day], from: now)
        if target == today { return I18n.tr("今天", "Today") }
        if let yesterday = calendar.date(byAdding: .day, value: -1, to: now) {
            let dayBefore = calendar.dateComponents([.year, .month, .day], from: yesterday)
            if target == dayBefore { return I18n.tr("昨天", "Yesterday") }
        }
        guard let year = target.year, let month = target.month, let day = target.day else { return "" }
        let sameYear = year == today.year
        if I18n.lang == .en {
            let names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
            let name = names.indices.contains(month - 1) ? names[month - 1] : ""
            return sameYear ? "\(name) \(day)" : "\(name) \(day), \(year)"
        }
        return sameYear ? "\(month)月\(day)日" : "\(year)年\(month)月\(day)日"
    }

    /// 稳定行 id：消息用序号；无序号的消息（流式定格、发送箱确认前）用角色与内容摘要；
    /// 其余条目用内容描述摘要。前插更早记录不改变已有行 id。
    public static func rowId(_ item: ChatRender.Item) -> String {
        if case .message(let message) = item {
            if let seq = message.seq { return "m\(seq)" }
            return "l\(digest((message.fromUser ? "u:" : "b:") + message.markdown))"
        }
        return "x\(digest(String(describing: item)))"
    }

    /// FNV-1a 32 位的十六进制文本（进程内与跨进程稳定）。
    static func digest(_ text: String) -> String {
        String(format: "%08x", AvatarShapes.fnv1a(text))
    }

    private static func date(_ time: Int64) -> Date {
        Date(timeIntervalSince1970: Double(time) / 1000)
    }

    /// 参与渲染的条目区间，同时渲染的条目数不超过 `maxRenderedItems`。
    /// - 条目总数不超过上限：全部渲染。
    /// - `visible`：视口顶部第一条完整可见的条目在完整数组里的下标；nil 表示尚未布局，取末尾窗口。
    /// - `current`：上一次的区间。可见条目离两端都不少于 `windowEdge`、且区间后没有未渲染的条目时
    ///   原样保持——离底阅读期间新到的条目不改变区间，正在阅读的位置不会被挤动。
    /// - 否则围绕可见条目重新居中（上方留 `windowBack` 条）；靠近末尾时并回末尾窗口（含最新条目）。
    public static func window(visible: Int?, count: Int, current: Range<Int>? = nil) -> Range<Int> {
        guard count > maxRenderedItems else { return 0..<count }
        guard let visible else { return (count - maxRenderedItems)..<count }
        let v = min(max(0, visible), count - 1)
        if let current, current.lowerBound <= v, v < current.upperBound, current.upperBound <= count {
            let nearTop = v - current.lowerBound < windowEdge
            // 区间后还有未渲染的条目、且快读到区间末尾：要把后面的条目接进来。
            let nearEnd = current.upperBound < count && current.upperBound - v < windowEdge
            if !nearTop, !nearEnd { return current }
        }
        let start = min(max(0, v - windowBack), count - maxRenderedItems)
        return start..<(start + maxRenderedItems)
    }
}
