import XCTest
@testable import DshCore

/// macos-bot-chat-shell：聊天记录行模型——时间分隔行、稳定行 id 与同时渲染的条目区间。
final class ChatTranscriptTests: XCTestCase {
    /// 固定时区（UTC）与固定「现在」，让日历日判断可复现。
    private var calendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: 0) ?? .current
        return calendar
    }

    private var now: Date { Date(timeIntervalSince1970: 1_796_644_800) } // 2026-12-07 12:00:00 UTC

    private func ms(_ seconds: Int64) -> Int64 { seconds * 1000 }

    private func message(_ text: String, time: Int64?, seq: Int64? = nil, fromUser: Bool = false) -> ChatRender.Item {
        .message(ChatRender.Item.MessageData(fromUser: fromUser, markdown: text, seq: seq, time: time))
    }

    func testClockFormatsHourAndMinute() {
        // 2026-12-07 15:30:14 UTC → 15:30
        XCTAssertEqual(ChatTranscript.clock(ms(1_796_644_800 + 3 * 3600 + 30 * 60 + 14), calendar: calendar), "15:30")
        XCTAssertEqual(ChatTranscript.clock(ms(540), calendar: calendar), "00:09")
        XCTAssertNil(ChatTranscript.clock(nil, calendar: calendar))
        XCTAssertNil(ChatTranscript.clock(0, calendar: calendar))
    }

    func testSeparatorOnDayChangeOrLongGap() {
        let base: Int64 = 1_796_644_800 // 2026-12-07 12:00:00 UTC
        // 同一分钟内不插；差 59 分钟不插；刚好 60 分钟插入。
        XCTAssertFalse(ChatTranscript.needsSeparator(previous: ms(base), current: ms(base + 59 * 60), calendar: calendar))
        XCTAssertTrue(ChatTranscript.needsSeparator(previous: ms(base), current: ms(base + 60 * 60), calendar: calendar))
        // 跨本地日历日：只隔 1 分钟也插。
        let lateNight: Int64 = base + 11 * 60 * 60 + 59 * 60 // 23:59
        XCTAssertTrue(ChatTranscript.needsSeparator(previous: ms(lateNight), current: ms(lateNight + 60), calendar: calendar), "23:59 → 00:00 跨日")
        // 时间倒流（时钟异常）不插，不崩溃。
        XCTAssertFalse(ChatTranscript.needsSeparator(previous: ms(base), current: ms(base - 5 * 3600), calendar: calendar))
    }

    func testRowsInsertSeparatorsAndClocks() {
        let base: Int64 = 1_796_644_800
        let items: [ChatRender.Item] = [
            message("一", time: ms(base), seq: 1),
            message("二", time: ms(base + 30 * 60), seq: 2, fromUser: true),
            // 非消息条目不参与时间比较，也不带时间。
            .toolCard(name: "read", summary: "ok"),
            message("三", time: ms(base + 95 * 60), seq: 3),
            // 无时间的消息照常成行、不插分隔。
            message("草稿", time: nil, seq: nil),
        ]
        let rows = ChatTranscript.rows(items: items, calendar: calendar, now: now)
        XCTAssertEqual(rows.count, 6, "五条目加一条分隔行")
        // 第一条消息前不插分隔。
        XCTAssertEqual(rows[0].id, "m1")
        XCTAssertEqual(rows[0].clock, "12:00")
        XCTAssertEqual(rows[1].id, "m2")
        XCTAssertEqual(rows[1].clock, "12:30")
        XCTAssertEqual(rows[2].id, "x\(ChatTranscript.digest(String(describing: items[2])))")
        XCTAssertNil(rows[2].clock)
        // 与上一条消息（12:30）相隔 65 分钟 → 插入「今天 13:35」。
        XCTAssertEqual(rows[3].kind, ChatTranscript.Row.Kind.separator("今天 13:35"))
        XCTAssertEqual(rows[4].id, "m3")
        XCTAssertEqual(rows[4].clock, "13:35")
        XCTAssertEqual(rows[5].id, "l\(ChatTranscript.digest("b:草稿"))")
        XCTAssertNil(rows[5].clock)
    }

    func testTimeLabelAddsDayPrefixOutsideToday() {
        let base: Int64 = 1_796_644_800 // 2026-12-07 12:00 UTC（与 now 同日）
        // 今天只显示时:分；昨天与更早的消息带日期前缀；与分隔行文案同一套日期标签。
        XCTAssertEqual(ChatTranscript.timeLabel(ms(base), calendar: calendar, now: now), "12:00")
        XCTAssertEqual(ChatTranscript.timeLabel(ms(base - 86_400), calendar: calendar, now: now), "昨天 12:00")
        XCTAssertEqual(ChatTranscript.timeLabel(ms(base - 5 * 86_400), calendar: calendar, now: now), "12月2日 12:00")
        XCTAssertNil(ChatTranscript.timeLabel(nil, calendar: calendar, now: now))
        // 行模型用的是同一文案。
        let rows = ChatTranscript.rows(items: [message("旧", time: ms(base - 86_400), seq: 9)], calendar: calendar, now: now)
        XCTAssertEqual(rows.first?.clock, "昨天 12:00")
    }

    func testSeparatorLabelsTodayYesterdayAndDate() {
        let base: Int64 = 1_796_644_800 // 2026-12-07 12:00 UTC（与 now 同日）
        let yesterday = base - 86_400
        let older = base - 5 * 86_400
        XCTAssertEqual(ChatTranscript.separatorLabel(ms(base + 7_200), calendar: calendar, now: now), "今天 14:00")
        XCTAssertEqual(ChatTranscript.separatorLabel(ms(yesterday), calendar: calendar, now: now), "昨天 12:00")
        XCTAssertEqual(ChatTranscript.separatorLabel(ms(older), calendar: calendar, now: now), "12月2日 12:00")
        // 跨年带年份。
        let lastYear: Int64 = 1_767_225_600 // 2026-01-01 00:00 UTC
        XCTAssertEqual(ChatTranscript.dayLabel(ms(lastYear), calendar: calendar, now: Date(timeIntervalSince1970: 1_798_761_600)), "2026年1月1日")
    }

    func testSeparatorLabelFollowsLanguage() {
        let base: Int64 = 1_796_644_800
        let previous = I18n.lang
        defer { I18n.lang = previous }
        I18n.lang = .en
        XCTAssertEqual(ChatTranscript.dayLabel(ms(base), calendar: calendar, now: now), "Today")
        XCTAssertEqual(ChatTranscript.dayLabel(ms(base - 86_400), calendar: calendar, now: now), "Yesterday")
        XCTAssertEqual(ChatTranscript.dayLabel(ms(base - 5 * 86_400), calendar: calendar, now: now), "Dec 2")
    }

    func testRowIdsAreStableAcrossPrepend() {
        let older = message("旧", time: ms(1_796_604_800), seq: 7)
        let newer = message("新", time: ms(1_796_644_800), seq: 8)
        let before = ChatTranscript.rows(items: [newer], calendar: calendar, now: now).map(\.id)
        let after = ChatTranscript.rows(items: [older, newer], calendar: calendar, now: now).map(\.id)
        XCTAssertEqual(before, ["m8"])
        XCTAssertEqual(after.last, "m8", "前插更早记录不改变已有行 id")
        // 无序号消息：角色参与摘要，内容相同的不同角色不撞 id。
        let userDraft = message("同样的话", time: nil, fromUser: true)
        let botDraft = message("同样的话", time: nil, fromUser: false)
        XCTAssertNotEqual(ChatTranscript.rowId(userDraft), ChatTranscript.rowId(botDraft))
        XCTAssertEqual(ChatTranscript.rowId(userDraft), ChatTranscript.rowId(userDraft))
        XCTAssertTrue(ChatTranscript.rowId(userDraft).hasPrefix("l"))
        XCTAssertTrue(ChatTranscript.rowId(.toolCard(name: "read", summary: nil)).hasPrefix("x"))
    }

    func testWindowRendersEverythingUpToTheCap() {
        let cap = ChatTranscript.maxRenderedItems
        XCTAssertEqual(ChatTranscript.window(visible: nil, count: 0), 0..<0)
        XCTAssertEqual(ChatTranscript.window(visible: nil, count: 17), 0..<17)
        XCTAssertEqual(ChatTranscript.window(visible: 3, count: 17, current: 0..<17), 0..<17)
        XCTAssertEqual(ChatTranscript.window(visible: nil, count: cap), 0..<cap)
        XCTAssertEqual(ChatTranscript.window(visible: 120, count: cap, current: 0..<cap), 0..<cap)
    }

    func testWindowStartsAsTailUntilTheViewportIsKnown() {
        let cap = ChatTranscript.maxRenderedItems
        XCTAssertEqual(ChatTranscript.window(visible: nil, count: cap + 100), 100..<(cap + 100))
        // 刚超过上限：末尾窗口。
        XCTAssertEqual(ChatTranscript.window(visible: nil, count: cap + 1), 1..<(cap + 1))
    }

    func testWindowKeepsTheTailWhenReadingNearTheEnd() {
        let cap = ChatTranscript.maxRenderedItems
        let count = 1_000
        let tail = (count - cap)..<count
        // 可见条目在末尾 250 条之内：末尾窗口（含最新条目）。
        let nearEnd = ChatTranscript.window(visible: 900, count: count)
        XCTAssertEqual(nearEnd, tail)
        // 离底阅读期间新到条目：可见条目仍离两端足够远，窗口原样保持（新条目暂不进来，阅读位置不动）。
        XCTAssertEqual(ChatTranscript.window(visible: 900, count: count + 40, current: tail), tail)
        XCTAssertEqual(ChatTranscript.window(visible: 960, count: count + 40, current: tail), tail)
        // 快读到窗口末尾（不足 windowEdge 条）、后面还有未渲染条目：并回末尾窗口。
        XCTAssertEqual(ChatTranscript.window(visible: 980, count: count + 40, current: tail), (count + 40 - cap)..<(count + 40))
    }

    func testWindowRecentersWhenTheViewportNearsAnEdge() {
        let cap = ChatTranscript.maxRenderedItems
        let count = 1_000
        let current = 250..<(250 + cap)
        // 可见条目离两端都不少于 windowEdge：保持。
        XCTAssertEqual(ChatTranscript.window(visible: 280, count: count, current: current), current)
        XCTAssertEqual(ChatTranscript.window(visible: 619, count: count, current: current), current)
        // 离窗口上缘不足 windowEdge：向上重新居中（上方留 windowBack 条）。
        XCTAssertEqual(ChatTranscript.window(visible: 270, count: count, current: current), 120..<520)
        // 离窗口下缘不足 windowEdge、且后面还有条目：向下重新居中。
        XCTAssertEqual(ChatTranscript.window(visible: 630, count: count, current: current), 480..<880)
        // 末尾窗口的末端就是列表末尾：读到最底也不动。
        let tail = (count - cap)..<count
        XCTAssertEqual(ChatTranscript.window(visible: 999, count: count, current: tail), tail)
    }

    func testWindowClampsTheReportedViewportAndStaysPutAfterRecentering() {
        let cap = ChatTranscript.maxRenderedItems
        XCTAssertEqual(ChatTranscript.window(visible: -5, count: 1_000), 0..<cap)
        XCTAssertEqual(ChatTranscript.window(visible: 5_000, count: 1_000), 600..<1_000)
        // 失效的旧窗口（越界）不会被沿用。
        XCTAssertEqual(ChatTranscript.window(visible: 700, count: 1_000, current: 900..<1_400), 550..<950)
        // 任意规模与位置：窗口不超上限、覆盖可见条目、不越界，且重新居中后再算结果不变。
        for count in [0, 1, 399, cap, cap + 1, 800, 1_000, 5_000] {
            for visible in stride(from: 0, through: count, by: max(1, count / 7)) {
                let window = ChatTranscript.window(visible: visible, count: count)
                XCTAssertLessThanOrEqual(window.count, cap)
                XCTAssertGreaterThanOrEqual(window.lowerBound, 0)
                XCTAssertLessThanOrEqual(window.upperBound, count)
                if count > 0 {
                    XCTAssertLessThanOrEqual(window.lowerBound, min(visible, count - 1))
                    XCTAssertGreaterThan(window.upperBound, min(visible, count - 1))
                }
                XCTAssertEqual(ChatTranscript.window(visible: visible, count: count, current: window), window)
            }
        }
    }

    func testRowsCarryAbsoluteIndex() {
        let base: Int64 = 1_796_644_800
        // 渲染窗口前面还有未渲染的条目：行带的是完整数组里的下标，分隔行不带。
        let rows = ChatTranscript.rows(items: [message("甲", time: ms(base), seq: 3), message("乙", time: ms(base + 60), seq: 4)], baseIndex: 50)
        XCTAssertEqual(rows.map(\.index), [50, 51])
        let withSeparator = ChatTranscript.rows(
            items: [message("甲", time: ms(base), seq: 3), message("乙", time: ms(base + 7_200), seq: 4)], baseIndex: 50
        )
        XCTAssertEqual(withSeparator.map(\.index), [50, nil, 51])
    }

    func testDuplicateContentGetsDistinctRowIds() {
        // 内容完全相同的无序号消息摘要相同：第 2、3 条加出现序号，行 id 在列表内唯一。
        let twin = message("同样的话", time: nil, fromUser: false)
        let ids = ChatTranscript.rows(items: [twin, twin, twin], calendar: calendar, now: now).map(\.id)
        XCTAssertEqual(Set(ids).count, 3)
        XCTAssertEqual(ids[0], ChatTranscript.rowId(twin))
        // 不同内容互不影响；前插不改变已有行 id。
        let other = message("另一句", time: nil, fromUser: false)
        let earlier = message("更早的一句", time: nil, fromUser: false)
        let before = ChatTranscript.rows(items: [twin, other], calendar: calendar, now: now).map(\.id)
        let after = ChatTranscript.rows(items: [earlier, twin, other], calendar: calendar, now: now).map(\.id)
        XCTAssertEqual(after.suffix(2), before)
    }

    func testEmptyItemsGiveNoRows() {
        XCTAssertTrue(ChatTranscript.rows(items: [], calendar: calendar, now: now).isEmpty)
    }
}
