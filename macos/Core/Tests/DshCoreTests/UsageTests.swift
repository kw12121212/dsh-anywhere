import XCTest
@testable import DshCore

/// macos-im-schedules-usage：Usage（解码、范围分桶、汇总与上期对比、排行、系列与合并、
/// 热力图、刻度与文案），与 Kotlin UsageTest 同语义同夹具——usage-expected-*.json 由 ds-bot 0.3.10
/// 网页端原算法对同一夹具生成。
final class UsageTests: XCTestCase {
    override func setUp() {
        super.setUp()
        I18n.source = nil
        I18n.lang = .zh
    }

    private func fixture(_ name: String) throws -> JsonValue {
        try TestFixtures.dsbotValue(name)
    }

    private func view(_ name: String) throws -> Usage.View {
        try XCTUnwrap(Usage.decode(try fixture(name)))
    }

    // ---- 解码 ----

    func testRealFixtureDecode() throws {
        let v = try view("usage-view.json")
        XCTAssertEqual(16, v.owners.count)
        var kinds: [String: Int] = [:]
        for o in v.owners { kinds[o.kind, default: 0] += 1 }
        XCTAssertEqual(["other": 1, "bot": 12, "room": 3], kinds)
        XCTAssertTrue(v.owners.first { $0.key == "room:room-15" }!.deleted)
        XCTAssertEqual(3, v.models.count)
        XCTAssertEqual("Provider 1", v.models[0].providerName)
        XCTAssertNil(v.models[2].providerName)
        XCTAssertEqual(["chat", "session-title", "group", "memory", "compaction", "side", "image"], v.kinds)
        XCTAssertEqual(48, v.rows.count)
        XCTAssertEqual("2026-11-25 13", v.now)
        XCTAssertFalse(v.scanning)
        let r = v.rows[0]
        XCTAssertEqual(Usage.Row(hour: "2026-11-24 16", owner: 4, model: 0, kind: 3, input: 1000, cacheRead: 4000, cacheWrite: 100, output: 200, calls: 1), r)
        XCTAssertEqual(5300, r.tokens)
        // 结构脱敏：真实名称、键与模型 id 一律替换为序号形态
        XCTAssertTrue(v.owners.allSatisfy { $0.kind == "other" || $0.name.range(of: #"^Owner \d+$"#, options: .regularExpression) != nil })
        XCTAssertTrue(v.owners.allSatisfy { $0.key.range(of: #"^(other|bot-\d+|room:room-\d+|agent:agent-\d+)$"#, options: .regularExpression) != nil })
        XCTAssertTrue(v.models.allSatisfy {
            $0.key.range(of: #"^provider-\d+/model-\d+$"#, options: .regularExpression) != nil
                && $0.name.range(of: #"^Model \d+$"#, options: .regularExpression) != nil
        })
    }

    func testMalformedRowsSkippedAndCountsClamped() throws {
        let v = try XCTUnwrap(Usage.decode(Json.parse(
            #"""
            {"owners":[{"key":"bot-1","kind":"bot","name":"A"},7,{"key":"x","kind":"weird"}],"models":[{"key":"p/m","provider":"p","model":"m","name":""}],
             "kinds":["chat",3],"now":"2026-11-25 13","scanning":true,"rows":[
              ["2026-11-25 10",0,0,0,10,20,30,40,1],
              ["2026-11-25 10",3,0,0,10,20,30,40,1],
              ["2026-11-25 10",0,1,0,10,20,30,40,1],
              ["2026-11-25",0,0,0,10,20,30,40,1],
              ["2026-11-25 11",0,0,0,10],
              "nope",
              ["2026-11-25 12",2,0,1,-5,1.5,"x",null,2]
            ]}
            """#
        )))
        XCTAssertEqual(["bot-1", "?1", "x"], v.owners.map(\.key))
        XCTAssertEqual("other", v.owners[2].kind)
        XCTAssertEqual(["chat", "other"], v.kinds)
        XCTAssertTrue(v.scanning)
        XCTAssertEqual(2, v.rows.count)
        XCTAssertEqual(Usage.Row(hour: "2026-11-25 12", owner: 2, model: 0, kind: 1, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, calls: 2), v.rows[1])
        XCTAssertEqual("m", Usage.modelName(v.models[0]))
        XCTAssertNil(Usage.decode(Json.parse(#"{"owners":[],"now":"bad"}"#)))
        XCTAssertNil(Usage.decode(Json.parse("[]")))
        // 缺数组时按空处理
        XCTAssertEqual(0, Usage.decode(Json.parse(#"{"now":"2026-11-25 13"}"#))!.rows.count)
    }

    func testSummaryDecodeAndHitRate() throws {
        let s = try XCTUnwrap(Usage.decodeSummary(try fixture("usage-summary.json")))
        XCTAssertEqual("bot-1", s.botId)
        XCTAssertEqual(10_000 + 200_000 + 1_000, s.day.tokens)
        XCTAssertEqual(300, s.month.calls)
        XCTAssertEqual(["provider-1/model-1"], s.models.map(\.key))
        XCTAssertNil(Usage.decodeSummary(Json.parse(#"{"day":{}}"#)))
        let bare = Usage.decodeSummary(Json.parse(#"{"botId":"b","day":null}"#))!
        XCTAssertEqual(0, bare.day.tokens)
        // 命中率：cacheRead /（input(含 cacheWrite) + cacheRead）
        var sum = Usage.Sum()
        sum.add(Usage.Row(hour: "x", owner: 0, model: 0, kind: 0, input: 60, cacheRead: 0, cacheWrite: 40, output: 0, calls: 1))
        XCTAssertEqual("0", Usage.hitRate(sum))
        sum.add(Usage.Row(hour: "x", owner: 0, model: 0, kind: 0, input: 0, cacheRead: 100, cacheWrite: 0, output: 0, calls: 1))
        XCTAssertEqual("50", Usage.hitRate(sum))
    }

    func testRequestBodiesCarryTimeZone() {
        let z = TimeZone(identifier: "Asia/Shanghai")!
        XCTAssertEqual(#"{"timeZone":"Asia/Shanghai"}"#, Usage.Requests.view(z))
        XCTAssertEqual(#"{"botId":"b\"1","timeZone":"Asia/Shanghai"}"#, Usage.Requests.summary("b\"1", z))
    }

    // ---- 与网页端算法逐项比对 ----

    private func obj(_ v: JsonValue?) throws -> JsonObject { try XCTUnwrap(v?.objectValue) }

    private func arr(_ v: JsonValue?) throws -> [JsonValue] { try XCTUnwrap(v?.arrayValue) }

    private func num(_ v: JsonValue?) -> Int64 {
        Int64(Double(v?.numberRaw ?? "0") ?? 0)
    }

    private func str(_ v: JsonValue?) -> String { v?.stringValue ?? "" }

    private func unitName(_ u: Usage.Unit) -> String {
        switch u {
        case .hour: return "hour"
        case .day: return "day"
        case .week: return "week"
        case .month: return "month"
        }
    }

    private func rangeOf(_ r: JsonObject) throws -> Usage.Range {
        let from = r.string("from").map(Usage.utcDay)
        let to = r.string("to").map(Usage.utcDay)
        if let from, let to {
            return Usage.span(from, to)
        }
        return Usage.preset(str(r["name"]))
    }

    private func sumLine(_ s: Usage.Sum) -> String { "\(s.input),\(s.cacheRead),\(s.output),\(s.calls),\(s.total)" }

    private func assertShape(_ label: String, _ expected: JsonObject, _ actual: Usage.Summary) throws {
        let keys = try arr(expected["keys"]).map { str($0) }
        XCTAssertEqual(keys, actual.columns.map { $0.bucket.key }, label + " keys")
        let expSums = try arr(expected["sums"]).map { try arr($0).map { String(num($0)) }.joined(separator: ",") }
        XCTAssertEqual(expSums, actual.columns.map { sumLine($0.sum) }, label + " sums")
        let expStacks = try arr(expected["stacks"]).map { try arr($0).map { pair -> String in
            let p = try arr(pair)
            return str(p[0]) + "=" + String(num(p[1]))
        }.joined(separator: ",") }
        let actStacks = actual.columns.map { c in c.stacks.map { "\($0.0)=\($0.1)" }.joined(separator: ",") }
        XCTAssertEqual(expStacks, actStacks, label + " stacks")
        XCTAssertEqual(try arr(expected["total"]).map { String(num($0)) }.joined(separator: ","), sumLine(actual.total), label + " total")
        XCTAssertEqual(num(expected["previous"]), actual.previous, label + " previous")
        func rank(_ k: String) throws -> String {
            try arr(expected[k]).map { p -> String in
                let pair = try arr(p)
                return String(num(pair[0])) + ":" + String(num(pair[1]))
            }.joined(separator: ",")
        }
        XCTAssertEqual(try rank("owners"), Usage.ranked(actual.owners).map { "\($0.0):\($0.1.total)" }.joined(separator: ","), label + " owners")
        XCTAssertEqual(try rank("models"), Usage.ranked(actual.models).map { "\($0.0):\($0.1.total)" }.joined(separator: ","), label + " models")
        XCTAssertEqual(try rank("kinds"), Usage.ranked(actual.kinds).map { "\($0.0):\($0.1.total)" }.joined(separator: ","), label + " kinds")
    }

    private func compareWithWeb(_ viewName: String, _ expectedName: String) throws {
        let v = try view(viewName)
        let expected = try obj(Json.parse(try TestFixtures.dsbotText(expectedName)))
        let ranges = try arr(expected["ranges"]).map { try obj($0) }
        XCTAssertEqual(12, ranges.count)
        for r in ranges {
            let name = str(r["name"])
            let range = try rangeOf(r)
            XCTAssertEqual(str(r["unit"]), unitName(range.unit), name + " unit")
            XCTAssertEqual(Int(num(r["count"])), range.count, name + " count")
            XCTAssertEqual(Int(num(r["stride"])), range.stride, name + " stride")
            XCTAssertEqual(Int(num(r["days"])), range.days, name + " days")
            try assertShape(name + " byBot", try obj(r["byBot"]), Usage.summarize(v, range, seriesOf: { row in
                Usage.isBot(v, row.owner) ? "o\(row.owner)" : "rest"
            }))
            try assertShape(name + " byModel", try obj(r["byModel"]), Usage.summarize(v, range, seriesOf: { "m\($0.model)" }))
            try assertShape(name + " owner1", try obj(r["owner1"]), Usage.summarize(v, range, keep: { $0.owner == 1 }))
            try assertShape(name + " model2", try obj(r["model2"]), Usage.summarize(v, range, keep: { $0.model == 2 }))
        }
        for c in try arr(expected["compact"]) {
            let pair = try arr(c)
            XCTAssertEqual(str(pair[1]), Usage.compact(num(pair[0])), "compact \(num(pair[0]))")
        }
        for p in try arr(expected["percent"]) {
            let triple = try arr(p)
            let part = Double(triple[0].numberRaw ?? "0")!
            let whole = Double(triple[1].numberRaw ?? "0")!
            XCTAssertEqual(str(triple[2]), Usage.percent(part, whole), "percent \(part)/\(whole)")
        }
    }

    func testSpanFixtureMatchesWebAlgorithm() throws {
        try compareWithWeb("usage-view-span.json", "usage-expected-span.json")
    }

    func testRealFixtureMatchesWebAlgorithm() throws {
        try compareWithWeb("usage-view.json", "usage-expected-real.json")
    }

    // ---- 范围、窗口与系列 ----

    private func day(_ y: Int, _ m: Int, _ d: Int) -> Date {
        var c = DateComponents()
        c.year = y; c.month = m; c.day = d
        c.hour = 0
        return Usage.utcCalendar.date(from: c)!
    }

    func testSpanPicksUnitAndSwapsEnds() {
        let d = day(2026, 11, 25)
        func minus(_ days: Int) -> Date { Usage.utcCalendar.date(byAdding: .day, value: -days, to: d)! }
        XCTAssertEqual(Usage.Unit.hour, Usage.span(minus(1), d).unit)
        XCTAssertEqual(Usage.Unit.day, Usage.span(minus(2), d).unit)
        XCTAssertEqual(Usage.Unit.day, Usage.span(minus(61), d).unit)
        XCTAssertEqual(Usage.Unit.week, Usage.span(minus(62), d).unit)
        XCTAssertEqual(Usage.Unit.month, Usage.span(minus(182), d).unit)
        let swapped = Usage.span(d, minus(10))
        XCTAssertEqual(minus(10), swapped.from)
        XCTAssertEqual(d, swapped.to)
        XCTAssertEqual("7d", Usage.preset("bogus").id)
    }

    func testPresetWindowAdjoinsAndEndsAtNow() {
        let w = Usage.window(Usage.preset("24h"), "2026-11-25 13")
        XCTAssertEqual("2026-11-24 14", w.from)
        XCTAssertEqual("2026-11-23 14", w.before)
        XCTAssertEqual("2026-11-25 13", w.to)
        XCTAssertEqual(24, w.buckets.count)
        let m = Usage.window(Usage.preset("12m"), "2026-11-25 13")
        XCTAssertEqual("2025-12", m.buckets.first!.key)
        XCTAssertEqual("2025-12-01 00", m.from)
        XCTAssertEqual("2024-12-01 00", m.before)
        let wk = Usage.window(Usage.preset("12w"), "2026-11-25 13")
        XCTAssertEqual("2026-11-23", wk.buckets.last!.key)
        let c = Usage.window(Usage.span(day(2026, 11, 1), day(2026, 11, 10)), "2026-11-25 13")
        XCTAssertEqual("2026-10-22 00", c.before)
        XCTAssertEqual("2026-11-10 23", c.to)
    }

    func testByBotSeriesTopSevenMoreAndRest() throws {
        let v = try view("usage-view-span.json")
        let s = Usage.shape(v, Usage.preset("12m"), .bot, nil)
        XCTAssertFalse(s.focused)
        let keys = s.series.map(\.key)
        XCTAssertEqual(9, keys.count)
        XCTAssertEqual(["more", "rest"], Array(keys.suffix(2)))
        XCTAssertTrue(keys.prefix(7).allSatisfy { $0.hasPrefix("o") })
        for (i, c) in s.columns.enumerated() {
            let stacks = s.all.columns[i].stacks
            let shown = Set(keys)
            let moreExpected = stacks.filter { $0.0 != "rest" && !shown.contains($0.0) }.reduce(Int64(0)) { $0 + $1.1 }
            XCTAssertEqual(moreExpected, c.parts.first { $0.0 == "more" }!.1, "more 段 = 未单列 Bot 之和")
            XCTAssertEqual(c.total, c.parts.reduce(Int64(0)) { $0 + $1.1 }, "柱高等于各段之和")
            XCTAssertEqual(c.parts.map { "\($0.0)=\($0.1)" }, c.tip.map { "\($0.0)=\($0.1)" })
        }
        let ranked = Usage.ranked(s.all.owners).filter { Usage.isBot(v, $0.0) }.prefix(7).map { "o\($0.0)" }
        XCTAssertEqual(Array(ranked), Array(keys.prefix(7)))
    }

    func testByModelSeriesTopSevenAndMore() throws {
        let v = try view("usage-view-span.json")
        let s = Usage.shape(v, Usage.preset("30d"), .model, nil)
        XCTAssertEqual(8, s.series.count)
        XCTAssertEqual("more", s.series.last!.key)
        XCTAssertTrue(s.series.prefix(7).allSatisfy { $0.modelAt != nil })
        for c in s.columns {
            XCTAssertEqual(c.total, c.parts.reduce(Int64(0)) { $0 + $1.1 })
        }
    }

    func testFocusSingleSeriesAndShare() throws {
        let v = try view("usage-view-span.json")
        let focus = Usage.Focus.parse("owner:bot-1")!
        let s = Usage.shape(v, Usage.preset("30d"), .bot, focus)
        XCTAssertTrue(s.focused)
        XCTAssertEqual(1, s.ownerAt)
        XCTAssertEqual(["all"], s.series.map(\.key))
        let c = s.columns.first { $0.total > 0 }!
        XCTAssertEqual(["all=\(c.total)"], c.parts.map { "\($0.0)=\($0.1)" })
        XCTAssertEqual(["output", "input", "cacheRead"], c.tip.map(\.0))
        XCTAssertEqual(Double(s.part.total.total) / Double(s.all.total.total), s.share, accuracy: 1e-12)
        let m = Usage.shape(v, Usage.preset("30d"), .bot, Usage.Focus.parse("model:p2/m2"))
        XCTAssertEqual(1, m.modelAt)
        XCTAssertEqual("model:p2/m2", Usage.Focus.model(v.models[1]).id)
        // 不存在的对象回到总览
        XCTAssertFalse(Usage.shape(v, Usage.preset("7d"), .bot, Usage.Focus.parse("owner:nope")).focused)
        XCTAssertNil(Usage.Focus.parse("bot:x"))
        XCTAssertNil(Usage.Focus.parse(nil))
    }

    func testEmptyRangeChangeNilAndText() throws {
        let v = try view("usage-view.json")
        XCTAssertNil(Usage.summarize(v, Usage.preset("12m")).change)
        let withPrev = Usage.summarize(try view("usage-view-span.json"), Usage.preset("7d"))
        XCTAssertNotNil(withPrev.change)
        XCTAssertEqual(Int64((Double(withPrev.total.total - withPrev.previous) / Double(withPrev.previous) * 100).rounded(.toNearestOrAwayFromZero)), withPrev.change)
        XCTAssertEqual("↑ 12%", Usage.changeText(12))
        XCTAssertEqual("↓ 3%", Usage.changeText(-3))
    }

    func testRanksByLifetimeTotals() throws {
        let v = try view("usage-view.json")
        XCTAssertEqual([0: 0], Usage.modelRanks(v))
        let span = try view("usage-view-span.json")
        let ranks = Usage.modelRanks(span)
        XCTAssertEqual(Set(0..<9), Set(ranks.values))
        var life: [Int: Int64] = [:]
        for r in span.rows { life[r.model, default: 0] += r.tokens }
        let topModel = life.max { $0.value < $1.value }!.key
        XCTAssertEqual(topModel, ranks.first { $0.value == 0 }!.key)
        let owners = Usage.ownerRanks(span)
        var ownerLife: [Int: Int64] = [:]
        for r in span.rows { ownerLife[r.owner, default: 0] += r.tokens }
        XCTAssertEqual(Set(ownerLife.keys), Set(owners.keys))
        XCTAssertEqual(ownerLife.max { $0.value < $1.value }!.key, owners.first { $0.value == 0 }!.key)
    }

    // ---- 热力图与选日 ----

    func testHeatMapWeeksPeakAndFilter() throws {
        let v = try view("usage-view-span.json")
        let h = Usage.heat(v)
        XCTAssertEqual(53 * 7, h.cells.count)
        XCTAssertEqual(day(2026, 11, 25), h.today)
        XCTAssertEqual(day(2025, 11, 24), h.cells.first!.date)
        // 周一：cells[0] 是该周第一天
        let weekday = Usage.utcCalendar.component(.weekday, from: h.cells.first!.date)
        XCTAssertEqual(2, weekday) // 1=周日 2=周一
        XCTAssertEqual(4, h.cells.map(\.level).max()!)
        XCTAssertTrue(h.cells.filter { $0.date > h.today }.allSatisfy { $0.future && $0.level == 0 })
        let peak = h.cells.map(\.tokens).max()!
        XCTAssertTrue(h.cells.filter { $0.tokens == peak }.allSatisfy { $0.level == 4 })
        // 刚过峰值 1/16 的天为 2 级（ceil(4*sqrt(x))）
        for c in h.cells where c.tokens > 0 {
            XCTAssertEqual(max(1, Int((4 * sqrt(Double(c.tokens) / Double(peak))).rounded(.up))), c.level)
        }
        XCTAssertEqual(h.cells.filter { $0.tokens > 0 }.count, h.active)
        XCTAssertFalse(h.monthLabels.isEmpty)
        XCTAssertTrue(h.monthLabels.allSatisfy { Usage.utcCalendar.component(.day, from: $0.1) <= 7 && $0.0 > 0 })
        let one = Usage.heat(v) { $0.owner == 1 }
        XCTAssertTrue(one.cells.reduce(Int64(0)) { $0 + $1.tokens } < h.cells.reduce(Int64(0)) { $0 + $1.tokens })
    }

    func testOldestDay() throws {
        XCTAssertEqual(day(2025, 9, 1), Usage.oldest(try view("usage-view-span.json")))
        XCTAssertEqual(day(2025, 11, 1), Usage.oldest(try view("usage-view.json")))
    }

    func testPollDelayAndTicks() {
        XCTAssertEqual(3_000, Usage.pollDelayMs(scanning: true, failed: false))
        XCTAssertEqual(20_000, Usage.pollDelayMs(scanning: false, failed: false))
        XCTAssertEqual(10_000, Usage.pollDelayMs(scanning: true, failed: true))
        let p = Usage.preset("24h")
        XCTAssertTrue(Usage.showsTick(p, 23, 24))
        XCTAssertTrue(Usage.showsTick(p, 17, 24))
        XCTAssertFalse(Usage.showsTick(p, 22, 24))
        let c = Usage.span(day(2026, 11, 1), day(2026, 11, 30))
        XCTAssertTrue(Usage.showsTick(c, 0, c.count))
        XCTAssertEqual(c.stride == 1, Usage.showsTick(c, 1, c.count))
        XCTAssertEqual(1, Usage.niceTop(0))
        XCTAssertEqual(15_000, Usage.niceTop(12_345))
        XCTAssertEqual(1_000_000, Usage.niceTop(810_000))
        XCTAssertEqual(100, Usage.niceTop(100))
    }

    // ---- 文案 ----

    func testChineseTexts() {
        let d = day(2026, 11, 25)
        let r7 = Usage.preset("7d")
        XCTAssertEqual("最近 7 天", Usage.lastText(r7, thisYear: 2026))
        XCTAssertEqual("与再往前 7 天 相比", Usage.compareText(r7))
        let span = Usage.span(day(2026, 11, 1), d)
        XCTAssertEqual("11月1日 – 11月25日", Usage.lastText(span, thisYear: 2026))
        XCTAssertEqual("2025年12月30日 – 2026年1月2日", Usage.spanText(day(2025, 12, 30), day(2026, 1, 2), thisYear: 2026))
        XCTAssertEqual("11月25日", Usage.spanText(d, d, thisYear: 2026))
        XCTAssertEqual("与前一天相比", Usage.compareText(Usage.span(d, d)))
        XCTAssertEqual("与再往前 25 天相比", Usage.compareText(span))
        XCTAssertEqual("占最近 30 天全部用量的 42%", Usage.shareText(0.42, Usage.preset("30d"), thisYear: 2026))
        XCTAssertEqual("占 11月1日 – 11月25日 全部用量的 <1%", Usage.shareText(0.001, span, thisYear: 2026))
        XCTAssertEqual("近一年有 3 天在用", Usage.activeText(3))
        XCTAssertEqual("近一年有 1 天在用", Usage.activeText(1))
        XCTAssertEqual("单聊", Usage.kindLabel("chat", botFocus: true))
        XCTAssertEqual("对话", Usage.kindLabel("chat", botFocus: false))
        XCTAssertEqual("侧边对话", Usage.kindLabel("btw", botFocus: false))
        XCTAssertEqual("future", Usage.kindLabel("future", botFocus: false))
        XCTAssertEqual("按周", Usage.unitLabel(.week))
        XCTAssertEqual("缓存命中", Usage.partLabel("cacheRead"))
        let hourBucket = Usage.Bucket(start: Usage.hourOf("2026-11-25 23"), end: nil, key: "2026-11-25 23")
        XCTAssertEqual("11月25日 23:00–00:00", Usage.titleOf(Usage.preset("24h"), hourBucket, thisYear: 2026))
        XCTAssertEqual("23:00", Usage.tickOf(Usage.preset("24h"), hourBucket))
        let midnight = Usage.Bucket(start: Usage.hourOf("2026-11-25 00"), end: nil, key: "2026-11-25 00")
        XCTAssertEqual("11/25", Usage.tickOf(Usage.span(Usage.utcCalendar.date(byAdding: .day, value: -1, to: d)!, d), midnight))
        let dayBucket = Usage.Bucket(start: d, end: nil, key: "2026-11-25")
        XCTAssertEqual("11月25日周三", Usage.titleOf(r7, dayBucket, thisYear: 2026))
        XCTAssertEqual("11/25", Usage.tickOf(r7, dayBucket))
        let week = Usage.Bucket(start: day(2026, 11, 23), end: nil, key: "2026-11-23")
        XCTAssertEqual("11月23日 – 11月29日", Usage.titleOf(Usage.preset("12w"), week, thisYear: 2026))
        let month = Usage.Bucket(start: day(2026, 11, 1), end: nil, key: "2026-11")
        XCTAssertEqual("2026年11月", Usage.titleOf(Usage.preset("12m"), month, thisYear: 2026))
        XCTAssertEqual("11月", Usage.tickOf(Usage.preset("12m"), month))
        let clipped = Usage.Bucket(start: day(2026, 11, 1), end: day(2026, 11, 26), key: "2026-11")
        XCTAssertEqual("11月1日 – 11月25日", Usage.titleOf(Usage.preset("12m"), clipped, thisYear: 2026))
        XCTAssertEqual("1,234,567", Usage.full(1_234_567))
    }

    func testEnglishTexts() {
        I18n.lang = .en
        let d = day(2026, 11, 25)
        XCTAssertEqual("Last 12 weeks", Usage.lastText(Usage.preset("12w"), thisYear: 2026))
        XCTAssertEqual("Compared with the 24 hours before", Usage.compareText(Usage.preset("24h")))
        XCTAssertEqual("Nov 1 – Nov 25", Usage.spanText(day(2026, 11, 1), d, thisYear: 2026))
        XCTAssertEqual("Dec 30, 2025 – Jan 2, 2026", Usage.spanText(day(2025, 12, 30), day(2026, 1, 2), thisYear: 2026))
        XCTAssertEqual("42% of all usage in the last 30 days", Usage.shareText(0.42, Usage.preset("30d"), thisYear: 2026))
        XCTAssertEqual("Wed, November 25", Usage.dayTitle(d))
        XCTAssertEqual("November 2026", Usage.titleOf(Usage.preset("12m"), Usage.Bucket(start: day(2026, 11, 1), end: nil, key: "2026-11"), thisYear: 2026))
        XCTAssertEqual("Nov", Usage.monthLabel(d))
        XCTAssertEqual("Active on 1 day in the last year", Usage.activeText(1))
    }

    func testOwnerAndModelNames() {
        let bot = Usage.Owner(key: "b1", kind: "bot", id: "b1", name: "旧名", deleted: false)
        XCTAssertEqual("新名", Usage.ownerName(bot, "新名"))
        XCTAssertEqual("旧名", Usage.ownerName(bot, nil))
        XCTAssertEqual("已删除的 Bot", Usage.ownerName(Usage.Owner(key: "b1", kind: "bot", id: "b1", name: "", deleted: false), nil))
        XCTAssertEqual("研究", Usage.ownerSub(bot, "新名", " 研究 "))
        XCTAssertEqual("", Usage.ownerSub(bot, "研究", "研究"))
        XCTAssertEqual("已删除", Usage.ownerSub(Usage.Owner(key: "b1", kind: "bot", id: "b1", name: "x", deleted: true), "x", "y"))
        let room = Usage.Owner(key: "room:r", kind: "room", id: "r", name: "", deleted: true)
        XCTAssertEqual("已删除的群聊", Usage.ownerName(room, nil))
        XCTAssertEqual("已删除", Usage.ownerSub(room, "", nil))
        XCTAssertEqual("群聊", Usage.ownerSub(Usage.Owner(key: "room:r", kind: "room", id: "r", name: "", deleted: false), "", nil))
        XCTAssertEqual("DSH Agent", Usage.ownerName(Usage.Owner(key: "agent:a", kind: "agent", id: "a", name: "", deleted: false), nil))
        XCTAssertEqual("其他", Usage.ownerName(Usage.Owner(key: "other", kind: "other", id: nil, name: "", deleted: false), nil))
        let roster = Usage.roster(Json.parse(#"{"bots":[{"id":"b1","name":"研究","role":"r","color":"violet"},{"id":"b2"},{"name":"无 id"}]}"#)!.objectValue!)
        XCTAssertEqual(["b1=研究|r|violet", "b2=||"], roster.map { "\($0.key)=\($0.value.name)|\($0.value.role)|\($0.value.color ?? "")" }.sorted())
        XCTAssertEqual([:], Usage.roster(nil))
        let model = Usage.Model(key: "p/m", provider: "p", model: "m", name: "", providerName: nil)
        XCTAssertEqual("m", Usage.modelName(model))
        XCTAssertEqual("未知模型", Usage.modelName(Usage.Model(key: "p/", provider: "p", model: "", name: "", providerName: nil)))
        XCTAssertEqual("p", Usage.modelSub(model))
        XCTAssertEqual("P", Usage.modelSub(Usage.Model(key: "p/m", provider: "p", model: "m", name: "", providerName: "P")))
    }
}
