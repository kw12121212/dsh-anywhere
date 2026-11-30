import Foundation

/// 用量（macos-im-schedules-usage，对齐 Android Usage）：usage 与 usage-summary 应答解码，以及
/// 网页端 Settings → Usage 的全部客户端计算——预设与自定义范围的分桶（span/spanBuckets/
/// presetBuckets/window）、汇总与上期对比（summarize）、按 Bot/按模型的系列与合并、排行、命中率与
/// 百分比、紧凑数字、近 53 周热力图、刻度与时段标题文案。
/// 复刻 ds-bot 0.3.10 client.js 的 src/client/usage-data.js 与 usage-page.js（tech/dsbot-api 的
/// usage-endpoints）。
///
/// 小时键 'YYYY-MM-DD HH' 已由服务端按请求的 timeZone 生成；这里一律当作无时区的本地日期时间运算
///（以 UTC 固定偏移承载，对应网页端把键当本地字面量处理），不再做时区换算。
public enum Usage {
    // ---- 应答 ----

    public struct Owner: Equatable, Sendable {
        public let key: String
        public let kind: String
        public let id: String?
        public let name: String
        public let deleted: Bool

        public init(key: String, kind: String, id: String?, name: String, deleted: Bool) {
            self.key = key
            self.kind = kind
            self.id = id
            self.name = name
            self.deleted = deleted
        }
    }

    public struct Model: Equatable, Sendable {
        public let key: String
        public let provider: String
        public let model: String
        public let name: String
        public let providerName: String?

        public init(key: String, provider: String, model: String, name: String, providerName: String?) {
            self.key = key
            self.provider = provider
            self.model = model
            self.name = name
            self.providerName = providerName
        }
    }

    /// 一行：[hour, owner, model, kind, input, cacheRead, cacheWrite, output, calls]。
    public struct Row: Equatable, Sendable {
        public let hour: String
        public let owner: Int
        public let model: Int
        public let kind: Int
        public let input: Int64
        public let cacheRead: Int64
        public let cacheWrite: Int64
        public let output: Int64
        public let calls: Int64

        public init(hour: String, owner: Int, model: Int, kind: Int, input: Int64,
                    cacheRead: Int64, cacheWrite: Int64, output: Int64, calls: Int64) {
            self.hour = hour
            self.owner = owner
            self.model = model
            self.kind = kind
            self.input = input
            self.cacheRead = cacheRead
            self.cacheWrite = cacheWrite
            self.output = output
            self.calls = calls
        }

        /// 总 token（网页端 tokensOf）。
        public var tokens: Int64 { input + cacheRead + cacheWrite + output }
    }

    public struct View: Equatable, Sendable {
        public let owners: [Owner]
        public let models: [Model]
        public let kinds: [String]
        public let rows: [Row]
        public let now: String
        public let scanning: Bool

        public init(owners: [Owner], models: [Model], kinds: [String], rows: [Row], now: String, scanning: Bool) {
            self.owners = owners
            self.models = models
            self.kinds = kinds
            self.rows = rows
            self.now = now
            self.scanning = scanning
        }
    }

    static let ownerKinds: Set<String> = ["bot", "room", "agent", "other"]

    static let hourKeyRegex = try! NSRegularExpression(pattern: #"^\d{4}-\d{2}-\d{2} \d{2}$"#)

    static func isHourKey(_ s: String) -> Bool {
        let range = NSRange(s.startIndex..<s.endIndex, in: s)
        return hourKeyRegex.firstMatch(in: s, range: range) != nil
    }

    /// 非负整数（上游 count：安全整数且大于 0，否则 0）。
    static func count(_ v: JsonValue?) -> Int64? {
        guard let raw = v?.numberRaw else { return nil }
        guard let d = Double(raw), d.isFinite, d == d.rounded(.down), d <= 9_007_199_254_740_991 else { return 0 }
        return d > 0 ? Int64(d) : 0
    }

    static func index(_ v: JsonValue?, _ size: Int) -> Int? {
        guard let raw = v?.numberRaw, let d = Double(raw),
              d == d.rounded(.down), d >= 0, d < Double(size)
        else { return nil }
        return Int(d)
    }

    /// usage 应答；不是对象或 now 不是小时键时 nil。owners/models 的畸形条目以占位条目保留下标对齐；
    /// 行的小时键或下标不合法时跳过该行，数值缺失或非法按 0 计（上游 count）。
    public static func decode(_ value: JsonValue?) -> View? {
        guard let o = value?.objectValue else { return nil }
        guard let now = o.string("now"), isHourKey(now) else { return nil }
        var owners: [Owner] = []
        for (i, v) in (o.array("owners") ?? []).enumerated() {
            let m = v.objectValue
            owners.append(Owner(
                key: m?.string("key") ?? "?\(i)",
                kind: (m?.string("kind")).flatMap { ownerKinds.contains($0) ? $0 : nil } ?? "other",
                id: m?.string("id"),
                name: m?.string("name") ?? "",
                deleted: m?.bool("deleted") == true
            ))
        }
        var models: [Model] = []
        for (i, v) in (o.array("models") ?? []).enumerated() {
            let m = v.objectValue
            models.append(Model(
                key: m?.string("key") ?? "?\(i)",
                provider: m?.string("provider") ?? "",
                model: m?.string("model") ?? "",
                name: m?.string("name") ?? "",
                providerName: m?.string("providerName")
            ))
        }
        let kinds = (o.array("kinds") ?? []).map { $0.stringValue ?? "other" }
        var rows: [Row] = []
        for v in o.array("rows") ?? [] {
            guard let r = v.arrayValue, r.count >= 9 else { continue }
            guard let hour = r[0].stringValue, isHourKey(hour),
                  let owner = index(r[1], owners.count),
                  let model = index(r[2], models.count),
                  let kind = index(r[3], kinds.count)
            else { continue }
            rows.append(Row(
                hour: hour, owner: owner, model: model, kind: kind,
                input: count(r[4]) ?? 0, cacheRead: count(r[5]) ?? 0,
                cacheWrite: count(r[6]) ?? 0, output: count(r[7]) ?? 0, calls: count(r[8]) ?? 0
            ))
        }
        return View(owners: owners, models: models, kinds: kinds, rows: rows, now: now, scanning: o.bool("scanning") == true)
    }

    /// usage-summary 的一段合计（上游 mobile.js totals）。
    public struct Totals: Equatable, Sendable {
        public let input: Int64
        public let cacheRead: Int64
        public let cacheWrite: Int64
        public let output: Int64
        public let calls: Int64

        public init(input: Int64, cacheRead: Int64, cacheWrite: Int64, output: Int64, calls: Int64) {
            self.input = input
            self.cacheRead = cacheRead
            self.cacheWrite = cacheWrite
            self.output = output
            self.calls = calls
        }

        public var tokens: Int64 { input + cacheRead + cacheWrite + output }
    }

    public struct SummaryModel: Equatable, Sendable {
        public let key: String
        public let name: String
        public let totals: Totals

        public init(key: String, name: String, totals: Totals) {
            self.key = key
            self.name = name
            self.totals = totals
        }
    }

    /// usage-summary：近 24 小时、7×24 小时、30×24 小时的合计与近 30 天按模型。
    public struct BotSummary: Equatable, Sendable {
        public let botId: String
        public let day: Totals
        public let week: Totals
        public let month: Totals
        public let models: [SummaryModel]
        public let scanning: Bool

        public init(botId: String, day: Totals, week: Totals, month: Totals, models: [SummaryModel], scanning: Bool) {
            self.botId = botId
            self.day = day
            self.week = week
            self.month = month
            self.models = models
            self.scanning = scanning
        }
    }

    static func totals(_ v: JsonValue?) -> Totals {
        guard let o = v?.objectValue else { return Totals(input: 0, cacheRead: 0, cacheWrite: 0, output: 0, calls: 0) }
        func n(_ k: String) -> Int64 { count(o[k]) ?? 0 }
        return Totals(input: n("input"), cacheRead: n("cacheRead"), cacheWrite: n("cacheWrite"), output: n("output"), calls: n("calls"))
    }

    public static func decodeSummary(_ value: JsonValue?) -> BotSummary? {
        guard let o = value?.objectValue, let botId = o.string("botId") else { return nil }
        var models: [SummaryModel] = []
        for v in o.array("models") ?? [] {
            guard let m = v.objectValue, let key = m.string("key") else { continue }
            models.append(SummaryModel(key: key, name: m.string("name") ?? "", totals: totals(v)))
        }
        return BotSummary(
            botId: botId,
            day: totals(o["day"]),
            week: totals(o["week"]),
            month: totals(o["month"]),
            models: models,
            scanning: o.bool("scanning") == true
        )
    }

    /// hello capabilities 中 Bot 用量摘要的能力名（Bot 详情「用量」行的门控）。
    public static let summaryCapability = "usage-summary"

    /// 请求体（channel.js usage 与 mobile.js usageSummary 的参数）：一律带本机时区。
    public enum Requests {
        public static func view(_ zone: TimeZone) -> String { "{\"timeZone\":\(JsonString.of(zone.identifier))}" }
        public static func summary(_ botId: String, _ zone: TimeZone) -> String {
            "{\"botId\":\(JsonString.of(botId)),\"timeZone\":\(JsonString.of(zone.identifier))}"
        }
    }

    // ---- 范围与分桶（小时键当 UTC 固定字面量运算） ----

    public enum Unit: Equatable, Sendable {
        case hour, day, week, month
    }

    /// 范围：预设（id 为 24h/7d/30d/12w/12m）或自定义（id=custom，带 from/to 与天数）。
    public struct Range: Equatable, Sendable {
        public let id: String
        public let unit: Unit
        public let count: Int
        public let stride: Int
        public let from: Date?
        public let to: Date?
        public let days: Int

        public init(id: String, unit: Unit, count: Int, stride: Int, from: Date? = nil, to: Date? = nil, days: Int = 0) {
            self.id = id
            self.unit = unit
            self.count = count
            self.stride = stride
            self.from = from
            self.to = to
            self.days = days
        }

        public var custom: Bool { from != nil }
    }

    public static let presets: [Range] = [
        Range(id: "24h", unit: .hour, count: 24, stride: 6),
        Range(id: "7d", unit: .day, count: 7, stride: 1),
        Range(id: "30d", unit: .day, count: 30, stride: 5),
        Range(id: "12w", unit: .week, count: 12, stride: 2),
        Range(id: "12m", unit: .month, count: 12, stride: 1),
    ]

    public static let defaultRange = "7d"

    public static func preset(_ id: String) -> Range {
        presets.first { $0.id == id } ?? presets.first { $0.id == defaultRange }!
    }

    public struct Bucket: Equatable, Sendable {
        public let start: Date
        public let end: Date?
        public let key: String

        public init(start: Date, end: Date?, key: String) {
            self.start = start
            self.end = end
            self.key = key
        }

        public static func == (lhs: Bucket, rhs: Bucket) -> Bool {
            lhs.start == rhs.start && lhs.end == rhs.end && lhs.key == rhs.key
        }
    }

    static let utcDayFormatter: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone(identifier: "UTC")
        f.dateFormat = "yyyy-MM-dd HH"
        return f
    }()

    /// 日期部分（yyyy-MM-dd）的 UTC 解析/格式化。
    static func utcDay(_ key: String) -> Date {
        utcDayFormatter.date(from: key + " 00")!
    }

    static func dayString(_ d: Date) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone(identifier: "UTC")
        f.dateFormat = "yyyy-MM-dd"
        return f.string(from: d)
    }

    public static func hourOf(_ key: String) -> Date {
        utcDayFormatter.date(from: key)!
    }

    public static func hourKey(_ t: Date) -> String {
        utcDayFormatter.string(from: t)
    }

    public static func dayKey(_ d: Date) -> String {
        dayString(d)
    }

    static func monthKey(_ d: Date) -> String {
        String(dayString(d).prefix(7))
    }

    /// UTC 日历（小时键/日期部分运算与 App 层选日换算共用）。
    public static var utcCalendar: Calendar {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "UTC")!
        return c
    }

    /// 该日的周一（UTC 承载）。
    public static func mondayOf(_ d: Date) -> Date {
        let cal = utcCalendar
        let weekday = cal.component(.weekday, from: d) // 1=周日 … 7=周六
        // 周一=2；回退 (weekday+5)%7 天
        let back = (weekday + 5) % 7
        return cal.date(byAdding: .day, value: -back, to: cal.startOfDay(for: d))!
    }

    /// 自定义起止（网页端 spanRange）：顺序颠倒时交换；按天数选单位，刻度步长使刻度不超过约 12 个。
    public static func span(_ from: Date, _ to: Date) -> Range {
        let (a, b) = to < from ? (to, from) : (from, to)
        let cal = utcCalendar
        let days = cal.dateComponents([.day], from: cal.startOfDay(for: a), to: cal.startOfDay(for: b)).day! + 1
        let unit: Unit
        if days <= 2 { unit = .hour } else if days <= 62 { unit = .day } else if days <= 182 { unit = .week } else { unit = .month }
        let base = Range(id: "custom", unit: unit, count: 0, stride: 1, from: a, to: b, days: days)
        let count = spanBuckets(base).count
        let stride: Int
        if unit == .hour {
            stride = 6
        } else {
            stride = [1, 2, 3, 5, 7, 10, 14].first { Double(count) / Double($0) <= 12 } ?? Int((Double(count) / 12).rounded(.up))
        }
        return Range(id: "custom", unit: unit, count: count, stride: stride, from: a, to: b, days: days)
    }

    /// 自定义范围的桶（网页端 spanBuckets）：周与月的首尾桶按起止日期截断。
    public static func spanBuckets(_ range: Range) -> [Bucket] {
        let cal = utcCalendar
        let first = cal.startOfDay(for: range.from!)
        let end = cal.date(byAdding: .day, value: 1, to: cal.startOfDay(for: range.to!))!
        var out: [Bucket] = []
        switch range.unit {
        case .hour, .day:
            var s = first
            while s < end {
                let next = cal.date(byAdding: range.unit == .hour ? .hour : .day, value: 1, to: s)!
                out.append(Bucket(start: s, end: next, key: range.unit == .hour ? hourKey(s) : dayKey(s)))
                s = next
            }
        case .week:
            var monday = mondayOf(range.from!)
            while monday < end {
                let next = cal.date(byAdding: .day, value: 7, to: monday)!
                out.append(Bucket(start: max(monday, first), end: min(next, end), key: dayKey(monday)))
                monday = next
            }
        case .month:
            var month = firstOfMonth(first)
            while month < end {
                let next = cal.date(byAdding: .month, value: 1, to: month)!
                out.append(Bucket(start: max(month, first), end: min(next, end), key: monthKey(month)))
                month = next
            }
        }
        return out
    }

    static func firstOfMonth(_ d: Date) -> Date {
        utcCalendar.date(from: utcCalendar.dateComponents([.year, .month], from: d))!
    }

    /// 预设范围的 2×count 个桶（网页端 bucketsOf）：前一半是上期，后一半是本期。
    public static func presetBuckets(_ range: Range, _ now: String) -> [Bucket] {
        let cal = utcCalendar
        let end = hourOf(now)
        let today = cal.startOfDay(for: end)
        return stride(from: range.count * 2 - 1, through: 0, by: -1).map { back in
            let start: Date
            switch range.unit {
            case .hour: start = cal.date(byAdding: .hour, value: -back, to: end)!
            case .day: start = cal.date(byAdding: .day, value: -back, to: today)!
            case .week: start = cal.date(byAdding: .weekOfYear, value: -back, to: mondayOf(today))!
            case .month: start = cal.date(byAdding: .month, value: -back, to: firstOfMonth(today))!
            }
            let key: String
            switch range.unit {
            case .hour: key = hourKey(start)
            case .month: key = monthKey(start)
            default: key = dayKey(start)
            }
            return Bucket(start: start, end: nil, key: key)
        }
    }

    /// 范围的本期桶与界限（网页端 spanOf）：before ≤ 上期 < from ≤ 本期 ≤ to。
    public struct Window: Equatable, Sendable {
        public let buckets: [Bucket]
        public let from: String
        public let to: String
        public let before: String

        public init(buckets: [Bucket], from: String, to: String, before: String) {
            self.buckets = buckets
            self.from = from
            self.to = to
            self.before = before
        }
    }

    public static func window(_ range: Range, _ now: String) -> Window {
        if range.custom {
            let cal = utcCalendar
            let fromDay = cal.startOfDay(for: range.from!)
            let before = hourKey(cal.date(byAdding: .day, value: -range.days, to: fromDay)!)
            return Window(buckets: spanBuckets(range), from: "\(dayKey(range.from!)) 00", to: "\(dayKey(range.to!)) 23", before: before)
        }
        let all = presetBuckets(range, now)
        return Window(buckets: Array(all.dropFirst(range.count)), from: hourKey(all[range.count].start), to: now, before: hourKey(all[0].start))
    }

    // ---- 汇总 ----

    /// 合计（网页端 blank/addRow）：输入含 cacheWrite，总数为四项之和。
    public struct Sum: Equatable, Sendable {
        public var input: Int64 = 0
        public var cacheRead: Int64 = 0
        public var output: Int64 = 0
        public var calls: Int64 = 0
        public var total: Int64 = 0

        public init() {}

        public mutating func add(_ row: Row) {
            input += row.input + row.cacheWrite
            cacheRead += row.cacheRead
            output += row.output
            calls += row.calls
            total += row.tokens
        }

        public subscript(part: String) -> Int64 {
            switch part {
            case "output": return output
            case "input": return input
            case "cacheRead": return cacheRead
            default: return total
            }
        }
    }

    /// 保序累加器（等价 Kotlin LinkedHashMap 语义：更新保留原位置，新键追加）。
    public struct OrderedSums {
        public private(set) var keys: [Int] = []
        var sums: [Int: Sum] = [:]

        public mutating func add(_ key: Int, _ row: Row) {
            if sums[key] == nil { keys.append(key) }
            sums[key, default: Sum()].add(row)
        }

        public func sum(_ key: Int) -> Sum { sums[key] ?? Sum() }

        /// 全部 (键, 合计)，按插入序。
        public var entries: [(Int, Sum)] { keys.map { ($0, sum($0)) } }
    }

    public struct Column: Equatable, Sendable {
        public let bucket: Bucket
        public let sum: Sum
        /// 堆叠系列（插入序）。
        public let stacks: [(String, Int64)]

        public init(bucket: Bucket, sum: Sum, stacks: [(String, Int64)]) {
            self.bucket = bucket
            self.sum = sum
            self.stacks = stacks
        }

        public static func == (lhs: Column, rhs: Column) -> Bool {
            lhs.bucket == rhs.bucket && lhs.sum == rhs.sum && lhs.stacks.map(\.0) == rhs.stacks.map(\.0)
                && lhs.stacks.map(\.1) == rhs.stacks.map(\.1)
        }
    }

    public struct Summary {
        public let columns: [Column]
        public let total: Sum
        public let previous: Int64
        public let owners: OrderedSums
        public let models: OrderedSums
        public let kinds: OrderedSums

        /// 与上期相比的升降百分比；上期为 0 时 nil。
        public var change: Int64? {
            // Kotlin Math.round：floor(x + 0.5)（负半值向正无穷取整）
            previous > 0 ? Int64(floor(Double(total.total - previous) / Double(previous) * 100 + 0.5)) : nil
        }
    }

    /// 网页端 summarize：keep 筛选行，seriesOf 给出堆叠系列键。
    public static func summarize(_ view: View, _ range: Range,
                                 keep: (Row) -> Bool = { _ in true },
                                 seriesOf: (Row) -> String = { _ in "all" }) -> Summary {
        let w = window(range, view.now)
        var index: [String: Int] = [:]
        for (at, b) in w.buckets.enumerated() { index[b.key] = at }
        var weeks: [String: String] = [:]
        func keyOf(_ hour: String) -> String {
            switch range.unit {
            case .hour: return hour
            case .day: return String(hour.prefix(10))
            case .month: return String(hour.prefix(7))
            case .week:
                let day = String(hour.prefix(10))
                if let cached = weeks[day] { return cached }
                let key = dayKey(mondayOf(utcDay(day)))
                weeks[day] = key
                return key
            }
        }
        var columns: [Column] = w.buckets.map { Column(bucket: $0, sum: Sum(), stacks: []) }
        var total = Sum()
        var previous: Int64 = 0
        var owners = OrderedSums()
        var models = OrderedSums()
        var kinds = OrderedSums()
        for row in view.rows {
            let hour = row.hour
            if hour < w.before || hour > w.to || !keep(row) { continue }
            if hour < w.from {
                previous += row.tokens
                continue
            }
            guard let at = index[keyOf(hour)] else { continue }
            var col = columns[at]
            var sum = col.sum
            sum.add(row)
            total.add(row)
            let s = seriesOf(row)
            var stacks = col.stacks
            if let i = stacks.firstIndex(where: { $0.0 == s }) {
                stacks[i].1 += row.tokens
            } else {
                stacks.append((s, row.tokens))
            }
            columns[at] = Column(bucket: col.bucket, sum: sum, stacks: stacks)
            owners.add(row.owner, row)
            models.add(row.model, row)
            kinds.add(row.kind, row)
        }
        return Summary(columns: columns, total: total, previous: previous, owners: owners, models: models, kinds: kinds)
    }

    /// 排行：去掉 0，按总数降序（同数保持出现顺序）。
    public static func ranked(_ map: OrderedSums) -> [(Int, Sum)] {
        map.entries
            .enumerated()
            .filter { $0.element.1.total > 0 }
            .sorted {
                $0.element.1.total > $1.element.1.total
                    || ($0.element.1.total == $1.element.1.total && $0.offset < $1.offset)
            }
            .map(\.element)
    }

    /// Bot 类 owner（网页端 isBot：bot 与 agent）。
    public static func isBot(_ view: View, _ at: Int) -> Bool {
        guard at >= 0 && at < view.owners.count else { return false }
        let kind = view.owners[at].kind
        return kind == "bot" || kind == "agent"
    }

    /// 全部历史按模型总数的名次（网页端 modelPaint 的着色顺序）。
    public static func modelRanks(_ view: View) -> [Int: Int] {
        lifeRanks(view.rows.map { ($0.model, $0.tokens) })
    }

    /// 全部历史按 owner 总数的名次（未设颜色的 Bot 按名次取调色板色，保证图表可区分）。
    public static func ownerRanks(_ view: View) -> [Int: Int] {
        lifeRanks(view.rows.map { ($0.owner, $0.tokens) })
    }

    private static func lifeRanks(_ pairs: [(Int, Int64)]) -> [Int: Int] {
        var life = OrderedSums()
        var order: [Int] = []
        var sums: [Int: Int64] = [:]
        for (key, tokens) in pairs {
            if sums[key] == nil { order.append(key) }
            sums[key, default: 0] += tokens
        }
        let sorted = order.enumerated().sorted {
            sums[$0.element]! > sums[$1.element]! || (sums[$0.element]! == sums[$1.element]! && $0.offset < $1.offset)
        }
        var out: [Int: Int] = [:]
        for (rank, e) in sorted.enumerated() { out[e.element] = rank }
        return out
    }

    // ---- 页面形状（网页端 UsagePage 的 useMemo） ----

    public static let topSeries = 7

    /// 详情对象：owner:<key> 或 model:<key>（网页端 focusOf）。
    public struct Focus: Equatable, Sendable {
        public let kind: String
        public let key: String

        public init(kind: String, key: String) {
            self.kind = kind
            self.key = key
        }

        public var id: String { "\(kind):\(key)" }

        public static func parse(_ id: String?) -> Focus? {
            guard let id else { return nil }
            if id.hasPrefix("model:") { return Focus(kind: "model", key: String(id.dropFirst(6))) }
            if id.hasPrefix("owner:") { return Focus(kind: "owner", key: String(id.dropFirst(6))) }
            return nil
        }

        public static func owner(_ o: Owner) -> Focus { Focus(kind: "owner", key: o.key) }
        public static func model(_ m: Model) -> Focus { Focus(kind: "model", key: m.key) }
    }

    public enum By: Equatable, Sendable {
        case bot, model
    }

    /// 图表系列：o<下标>、m<下标>、more（其余）、rest（非 Bot 的其他）、all（详情页单一系列）。
    public struct Series: Equatable, Sendable {
        public let key: String
        public let ownerAt: Int?
        public let modelAt: Int?

        public init(key: String, ownerAt: Int? = nil, modelAt: Int? = nil) {
            self.key = key
            self.ownerAt = ownerAt
            self.modelAt = modelAt
        }

        public static func == (lhs: Series, rhs: Series) -> Bool {
            lhs.key == rhs.key && lhs.ownerAt == rhs.ownerAt && lhs.modelAt == rhs.modelAt
        }
    }

    /// 一根柱：parts 为各系列堆叠值（顺序同系列），tip 为点按明细（详情页为输出/输入/缓存命中）。
    public struct ColumnView {
        public let key: String
        public let tick: String
        public let title: String
        public let total: Int64
        public let parts: [(String, Int64)]
        public let tip: [(String, Int64)]

        public init(key: String, tick: String, title: String, total: Int64, parts: [(String, Int64)], tip: [(String, Int64)]) {
            self.key = key
            self.tick = tick
            self.title = title
            self.total = total
            self.parts = parts
            self.tip = tip
        }
    }

    public struct Shaped {
        public let ownerAt: Int
        public let modelAt: Int
        public let all: Summary
        public let part: Summary
        public let series: [Series]
        public let columns: [ColumnView]
        public let keep: (Row) -> Bool

        public var focused: Bool { ownerAt >= 0 || modelAt >= 0 }

        /// 详情对象占全部用量的比例。
        public var share: Double {
            all.total.total > 0 ? Double(part.total.total) / Double(all.total.total) : 0
        }
    }

    public static let parts = ["output", "input", "cacheRead"]

    public static func shape(_ view: View, _ range: Range, _ by: By, _ focus: Focus?) -> Shaped {
        let ownerAt = (focus?.kind == "owner" ? view.owners.firstIndex { $0.key == focus!.key } ?? -1 : -1)
        let modelAt = (focus?.kind == "model" ? view.models.firstIndex { $0.key == focus!.key } ?? -1 : -1)
        let all = summarize(view, range, seriesOf: { r in
            if by == .bot { return isBot(view, r.owner) ? "o\(r.owner)" : "rest" }
            return "m\(r.model)"
        })
        let keep: (Row) -> Bool
        if ownerAt >= 0 {
            keep = { $0.owner == ownerAt }
        } else if modelAt >= 0 {
            keep = { $0.model == modelAt }
        } else {
            keep = { _ in true }
        }
        let focused = ownerAt >= 0 || modelAt >= 0
        let part = focused ? summarize(view, range, keep: keep) : all
        var series: [Series]
        if focused {
            series = [Series(key: "all")]
        } else if by == .bot {
            let owners = ranked(all.owners)
            let bots = owners.filter { isBot(view, $0.0) }
            series = bots.prefix(topSeries).map { Series(key: "o\($0.0)", ownerAt: $0.0) }
            if bots.count > topSeries { series.append(Series(key: "more")) }
            if owners.contains(where: { !isBot(view, $0.0) }) { series.append(Series(key: "rest")) }
        } else {
            let used = ranked(all.models)
            series = used.prefix(topSeries).map { Series(key: "m\($0.0)", modelAt: $0.0) }
            if used.count > topSeries { series.append(Series(key: "more")) }
        }
        let shown = Set(series.map(\.key))
        let columns = part.columns.map { c -> ColumnView in
            let stackParts: [(String, Int64)]
            if focused {
                stackParts = [("all", c.sum.total)]
            } else {
                stackParts = series.map { s in
                    if s.key == "more" {
                        let sum = c.stacks.filter { $0.0 != "rest" && !shown.contains($0.0) }.reduce(Int64(0)) { $0 + $1.1 }
                        return (s.key, sum)
                    }
                    return (s.key, c.stacks.first { $0.0 == s.key }?.1 ?? 0)
                }
            }
            // 详情页明细固定为输出/输入/缓存命中
            let tip: [(String, Int64)] = focused ? parts.map { ($0, c.sum[$0]) } : stackParts
            return ColumnView(key: c.bucket.key, tick: tickOf(range, c.bucket), title: titleOf(range, c.bucket), total: c.sum.total, parts: stackParts, tip: tip)
        }
        return Shaped(ownerAt: ownerAt, modelAt: modelAt, all: all, part: part, series: series, columns: columns, keep: keep)
    }

    /// 第 at 根柱是否显示刻度：预设从现在往回数，自定义从首日往后数。
    public static func showsTick(_ range: Range, _ at: Int, _ count: Int) -> Bool {
        (range.custom ? at : count - 1 - at) % range.stride == 0
    }

    /// 柱状图纵轴上限（网页端 niceTop）。
    public static func niceTop(_ max: Int64) -> Int64 {
        if max <= 0 { return 1 }
        let step = pow(10.0, floor(log10(Double(max))))
        for factor in [1.0, 1.5, 2.0, 2.5, 3.0, 4.0, 5.0, 6.0, 8.0, 10.0] {
            let candidate = factor * step
            if candidate >= Double(max) { return Int64(candidate.rounded(.toNearestOrAwayFromZero)) }
        }
        return Int64((10.0 * step).rounded())
    }

    // ---- 热力图与选日范围 ----

    public static let heatWeeks = 53

    public struct HeatCell: Equatable, Sendable {
        public let date: Date
        public let week: Int
        public let day: Int
        public let level: Int
        public let tokens: Int64
        public let future: Bool
    }

    public struct Heat {
        public let today: Date
        public let cells: [HeatCell]
        /// (week, 该周周一)。
        public let monthLabels: [(Int, Date)]
        public let active: Int
    }

    /// 近 53 周每日用量（网页端 Heat）：级别 1–4 按 sqrt(当日/峰值) 分级。
    public static func heat(_ view: View, keep: (Row) -> Bool = { _ in true }) -> Heat {
        let cal = utcCalendar
        let today = cal.startOfDay(for: hourOf(view.now))
        let first = cal.date(byAdding: .weekOfYear, value: -(heatWeeks - 1), to: mondayOf(today))!
        let from = dayKey(first)
        var daily: [String: Int64] = [:]
        for r in view.rows {
            let k = String(r.hour.prefix(10))
            if k >= from && keep(r) { daily[k, default: 0] += r.tokens }
        }
        let peak = daily.values.max() ?? 0
        var labels: [(Int, Date)] = []
        var cells: [HeatCell] = []
        for week in 0..<heatWeeks {
            let monday = cal.date(byAdding: .weekOfYear, value: week, to: first)!
            let prev = cal.date(byAdding: .weekOfYear, value: week - 1, to: first)!
            if week > 0 && monthOf(monday) != monthOf(prev) { labels.append((week, monday)) }
            for d in 0..<7 {
                let date = cal.date(byAdding: .day, value: d, to: monday)!
                let value = daily[dayKey(date)] ?? 0
                let level = value > 0 ? max(1, Int((4 * sqrt(Double(value) / Double(peak))).rounded(.up))) : 0
                cells.append(HeatCell(date: date, week: week, day: d, level: level, tokens: value, future: date > today))
            }
        }
        return Heat(today: today, cells: cells, monthLabels: labels, active: daily.values.filter { $0 > 0 }.count)
    }

    static func monthOf(_ d: Date) -> Int {
        let comps = utcCalendar.dateComponents([.year, .month], from: d)
        return (comps.year ?? 0) * 12 + (comps.month ?? 0)
    }

    /// 日历选日可选的最早日期：有记录的最早月份与 12 个月前两者中较早者的 1 日。
    public static func oldest(_ view: View) -> Date {
        let first = view.rows.map(\.hour).min() ?? view.now
        let firstMonth = firstOfMonth(hourOf(first))
        let yearAgo = utcCalendar.date(byAdding: .month, value: -12, to: firstOfMonth(hourOf(view.now)))!
        return min(firstMonth, yearAgo)
    }

    public static func today(_ view: View) -> Date {
        utcCalendar.startOfDay(for: hourOf(view.now))
    }

    /// 轮询间隔（网页端 UsagePage.load）：读取失败 10 秒，仍在扫描 3 秒，平时 20 秒。
    public static func pollDelayMs(scanning: Bool, failed: Bool) -> Int64 {
        if failed { return 10_000 }
        if scanning { return 3_000 }
        return 20_000
    }

    // ---- 数字文案 ----

    static func fixed(_ value: Double, _ digits: Int) -> String {
        let factor = pow(10.0, Double(digits))
        let scaled = (value * factor).rounded(.toNearestOrAwayFromZero) / factor
        return String(format: "%.\(digits)f", scaled)
    }

    static func trimmed(_ value: Double) -> String {
        let text: String
        if value >= 100 { text = fixed(value, 0) } else if value >= 10 { text = fixed(value, 1) } else { text = fixed(value, 2) }
        if text.contains(".") {
            var t = text
            while t.hasSuffix("0") { t.removeLast() }
            if t.hasSuffix(".") { t.removeLast() }
            return t
        }
        return text
    }

    /// 紧凑数字（网页端 compact）：1.2K、3.45M、1B。
    public static func compact(_ count: Int64) -> String {
        for (size, unit) in [(1e9, "B"), (1e6, "M"), (1e3, "K")] {
            if Double(count) >= size * 0.9995 {
                return trimmed(Double(count) / size) + unit
            }
        }
        return String(count)
    }

    /// 完整数字（网页端 full：按语言加千分位）。
    public static func full(_ count: Int64) -> String {
        let f = NumberFormatter()
        f.locale = I18n.lang == .en ? Locale(identifier: "en_US") : Locale(identifier: "zh_CN")
        f.numberStyle = .decimal
        f.maximumFractionDigits = 0
        f.groupingSeparator = ","
        return f.string(from: NSNumber(value: count)) ?? String(count)
    }

    /// 百分比（网页端 percent2）：不足 1 显示 <1，0 或无分母显示 0。
    public static func percent(_ part: Double, _ whole: Double) -> String {
        if !(whole > 0) || !(part > 0) { return "0" }
        let v = part / whole * 100
        return v < 1 ? "<1" : String(Int(v.rounded(.toNearestOrAwayFromZero)))
    }

    /// 缓存命中率（网页端 hitRate）：cacheRead /（输入含 cacheWrite + cacheRead）。
    public static func hitRate(_ sum: Sum) -> String {
        percent(Double(sum.cacheRead), Double(sum.input + sum.cacheRead))
    }

    /// 升降文案：↑ 12% / ↓ 3%。
    public static func changeText(_ change: Int64) -> String {
        (change >= 0 ? "↑ " : "↓ ") + String(abs(change)) + "%"
    }

    // ---- 名称与标签 ----

    public static func rangeLabel(_ id: String) -> String {
        switch id {
        case "24h": return I18n.tr("24 小时", "24 hours")
        case "7d": return I18n.tr("7 天", "7 days")
        case "30d": return I18n.tr("30 天", "30 days")
        case "12w": return I18n.tr("12 周", "12 weeks")
        case "12m": return I18n.tr("12 个月", "12 months")
        default: return I18n.tr("自定义", "Custom")
        }
    }

    public static func unitLabel(_ unit: Unit) -> String {
        switch unit {
        case .hour: return I18n.tr("按小时", "Per hour")
        case .day: return I18n.tr("按天", "Per day")
        case .week: return I18n.tr("按周", "Per week")
        case .month: return I18n.tr("按月", "Per month")
        }
    }

    public static func partLabel(_ part: String) -> String {
        switch part {
        case "output": return I18n.tr("输出", "Output")
        case "input": return I18n.tr("输入", "Input")
        case "cacheRead": return I18n.tr("缓存命中", "Cache hit")
        default: return part
        }
    }

    /// 用途分类（网页端 kindLabel）；详情为某 Bot 时 chat 显示为单聊。
    public static func kindLabel(_ kind: String, botFocus: Bool) -> String {
        switch kind {
        case "chat": return botFocus ? I18n.tr("单聊", "Own chat") : I18n.tr("对话", "Conversations")
        case "group": return I18n.tr("群聊", "Group chats")
        case "compaction": return I18n.tr("压缩与交接", "Compaction and handoff")
        case "image": return I18n.tr("识图", "Image reading")
        case "memory": return I18n.tr("记忆", "Memory")
        case "session-title": return I18n.tr("标题", "Titles")
        case "btw", "side": return I18n.tr("侧边对话", "Side chat")
        case "other": return I18n.tr("其他", "Other")
        default: return kind
        }
    }

    /// owner 显示名（网页端 ownerFace）：Bot 优先用团队中的当前名称。
    public static func ownerName(_ o: Owner, _ rosterName: String?) -> String {
        switch o.kind {
        case "bot":
            if let n = rosterName, !n.isEmpty { return n }
            if !o.name.isEmpty { return o.name }
            return I18n.tr("已删除的 Bot", "Deleted Bot")
        case "room":
            return o.name.isEmpty ? I18n.tr("已删除的群聊", "Deleted group chat") : o.name
        case "agent":
            return o.name.isEmpty ? "DSH Agent" : o.name
        default:
            return I18n.tr("其他", "Other")
        }
    }

    /// owner 副标题：已删除；群聊；Bot 的角色（与名称相同时不显示）。
    public static func ownerSub(_ o: Owner, _ name: String, _ role: String?) -> String {
        switch o.kind {
        case "bot":
            if o.deleted { return I18n.tr("已删除", "Deleted") }
            let r = role?.trimmingCharacters(in: .whitespaces) ?? ""
            return r.caseInsensitiveCompare(name) == .orderedSame ? "" : r
        case "room":
            return o.deleted ? I18n.tr("已删除", "Deleted") : I18n.tr("群聊", "Group chat")
        case "agent":
            return o.deleted ? I18n.tr("已删除", "Deleted") : ""
        default:
            return ""
        }
    }

    /// 团队中 Bot 的当前名称、角色与颜色（网页端 ownerFace 读 roster）。
    public struct RosterBot: Equatable, Sendable {
        public let name: String
        public let role: String
        public let color: String?

        public init(name: String, role: String, color: String?) {
            self.name = name
            self.role = role
            self.color = color
        }
    }

    public static func roster(_ state: JsonObject?) -> [String: RosterBot] {
        var out: [String: RosterBot] = [:]
        for b in (state?.array("bots") ?? []).compactMap(\.objectValue) {
            if let id = b.string("id") {
                out[id] = RosterBot(name: b.string("name") ?? "", role: b.string("role") ?? "", color: b.string("color"))
            }
        }
        return out
    }

    public static func modelName(_ m: Model) -> String {
        if !m.name.isEmpty { return m.name }
        if !m.model.isEmpty { return m.model }
        return I18n.tr("未知模型", "Unknown model")
    }

    public static func modelSub(_ m: Model) -> String {
        m.providerName ?? m.provider
    }

    // ---- 日期文案（UTC 承载的日期部分；展示时区无关） ----

    static func fmt(_ pattern: String) -> DateFormatter {
        let f = DateFormatter()
        f.locale = I18n.lang == .en ? Locale(identifier: "en_US_POSIX") : Locale(identifier: "zh_CN")
        f.timeZone = TimeZone(identifier: "UTC")
        f.dateFormat = pattern
        return f
    }

    static func hourText(_ t: Date) -> String {
        String(format: "%02d:00", utcCalendar.component(.hour, from: t))
    }

    /// 起止日期（网页端 spanText）：任一端不在今年时带年份。
    public static func spanText(_ from: Date, _ to: Date, thisYear: Int = Calendar.current.component(.year, from: Date())) -> String {
        let withYear = yearOf(from) != thisYear || yearOf(to) != thisYear
        let en = I18n.lang == .en
        let f = fmt(en ? (withYear ? "MMM d, yyyy" : "MMM d") : (withYear ? "yyyy年M月d日" : "M月d日"))
        return from == to ? f.string(from: from) : "\(f.string(from: from)) – \(f.string(from: to))"
    }

    static func yearOf(_ d: Date) -> Int {
        utcCalendar.component(.year, from: d)
    }

    /// 统计卡标题（网页端 lastText）。
    public static func lastText(_ range: Range, thisYear: Int = Calendar.current.component(.year, from: Date())) -> String {
        if range.custom {
            return spanText(range.from!, range.to!, thisYear: thisYear)
        }
        return I18n.tr("最近 \(rangeLabel(range.id))", "Last \(rangeLabel(range.id))")
    }

    /// 升降的比较对象（网页端 compareText）。
    public static func compareText(_ range: Range) -> String {
        if !range.custom {
            return I18n.tr("与再往前 \(rangeLabel(range.id)) 相比", "Compared with the \(rangeLabel(range.id)) before")
        }
        if range.days == 1 {
            return I18n.tr("与前一天相比", "Compared with the day before")
        }
        return I18n.tr("与再往前 \(range.days) 天相比", "Compared with the \(range.days) days before")
    }

    /// 详情页占比文案。
    public static func shareText(_ share: Double, _ range: Range, thisYear: Int = Calendar.current.component(.year, from: Date())) -> String {
        let p = percent(share, 1.0)
        if range.custom {
            let s = spanText(range.from!, range.to!, thisYear: thisYear)
            return I18n.tr("占 \(s) 全部用量的 \(p)%", "\(p)% of all usage from \(s)")
        }
        return I18n.tr("占最近 \(rangeLabel(range.id))全部用量的 \(p)%", "\(p)% of all usage in the last \(rangeLabel(range.id))")
    }

    public static func activeText(_ days: Int) -> String {
        days == 1 ? I18n.tr("近一年有 1 天在用", "Active on 1 day in the last year")
                  : I18n.tr("近一年有 \(days) 天在用", "Active on \(days) days in the last year")
    }

    /// 柱下刻度（网页端 tickOf）。
    public static func tickOf(_ range: Range, _ b: Bucket) -> String {
        switch range.unit {
        case .hour:
            if range.days > 1 && utcCalendar.component(.hour, from: b.start) == 0 {
                return fmt("M/d").string(from: b.start)
            }
            return hourText(b.start)
        case .month:
            return I18n.lang == .en ? fmt("MMM").string(from: b.start) : "\(utcCalendar.component(.month, from: b.start))月"
        default:
            return fmt("M/d").string(from: b.start)
        }
    }

    /// 点按明细的时段标题（网页端 titleOf）。
    public static func titleOf(_ range: Range, _ b: Bucket, thisYear: Int = Calendar.current.component(.year, from: Date())) -> String {
        let s = b.start
        let cal = utcCalendar
        switch range.unit {
        case .hour:
            let day = fmt(I18n.lang == .en ? "MMM d" : "M月d日").string(from: s)
            return "\(day) \(hourText(s))–\(hourText(cal.date(byAdding: .hour, value: 1, to: s)!))"
        case .day:
            return dayTitle(s)
        case .week:
            let end = b.end ?? cal.date(byAdding: .day, value: 7, to: s)!
            let lastDay = cal.date(byAdding: .day, value: -1, to: end)!
            return spanText(s, lastDay, thisYear: thisYear)
        case .month:
            let endDay = b.end.map { cal.date(byAdding: .day, value: -1, to: $0)! }
            if let end = endDay, cal.component(.day, from: s) != 1 || cal.component(.day, from: end) != 1 {
                return spanText(s, end, thisYear: thisYear)
            }
            return fmt(I18n.lang == .en ? "MMMM yyyy" : "yyyy年M月").string(from: s)
        }
    }

    /// 某天的完整标题（明细与热力格）：11月25日周三 / Wed, November 25。
    public static func dayTitle(_ d: Date) -> String {
        let en = I18n.lang == .en
        let weekday = Schedules.dayName(utcCalendar.component(.weekday, from: d) == 1 ? 7 : utcCalendar.component(.weekday, from: d) - 1)
        if en { return fmt("EEE, MMMM d").string(from: d) }
        return fmt("M月d日").string(from: d) + weekday
    }

    public static func monthLabel(_ d: Date) -> String {
        I18n.lang == .en ? fmt("MMM").string(from: d) : "\(utcCalendar.component(.month, from: d))月"
    }
}
