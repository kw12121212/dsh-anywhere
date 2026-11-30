import XCTest
@testable import DshCore

/// macos-im-schedules-usage：Schedules（解码、timingText/nextText/canPause、分组、新建校验、
/// 请求体），与 Kotlin SchedulesTest 同语义同夹具。
final class SchedulesTests: XCTestCase {
    override func setUp() {
        super.setUp()
        I18n.source = nil
        I18n.lang = .zh
    }

    private let zone = TimeZone(identifier: "Asia/Shanghai")!
    /// 2026-11-24 12:00 上海。
    private var now: Int64 { SchedulesTests.iso("2026-11-24T04:00:00Z")!.timeIntervalSince1970Milli }

    private static func iso(_ s: String) -> Date? {
        ISO8601DateFormatter().date(from: s)
    }

    private func obj(_ text: String) throws -> JsonObject {
        try XCTUnwrap(Json.parse(text)?.objectValue)
    }

    /// 0.3.10 schedulesView 形态（schedules.js：catalog 项 + sessionId + owner + state）。
    let answer = Json.parse(
        #"""
        {"available":true,"canPause":true,"tasks":[
          {"id":"t1","title":"晨报","prompt":"总结昨天的变化","kind":"daily","time":"09:00:00","timeZone":"Asia/Shanghai","scheduledAt":"2026-11-25T01:00:00.000Z","status":"active","state":"scheduled","sessionId":"s-b1","botId":"b1"},
          {"id":"t2","title":"周报","prompt":"周报","kind":"weekly","time":"18:30:00","timeZone":"America/New_York","weekdays":[1,2,3,4,5],"scheduledAt":"2026-11-24T23:30:00.000Z","status":"paused","state":"paused","sessionId":"s-b1","botId":"b1"},
          {"id":"t3","title":"提醒","prompt":"喝水","kind":"at","scheduledAt":"2026-11-24T03:00:00.000Z","status":"active","state":"overdue","sessionId":"s-b2","botId":"b2"},
          {"id":"t4","title":"巡检","prompt":"巡检","kind":"every","everySeconds":7200,"scheduledAt":"2026-11-24T06:00:00.000Z","status":"active","sessionId":"r1","roomId":"r1"},
          {"id":"t5","title":"旧任务","prompt":"x","kind":"cron","expression":"0 9 * * 1","timeZone":"Asia/Shanghai","scheduledAt":"2025-01-06T01:00:00.000Z","status":"ended","state":"finished","sessionId":"s-b2","botId":"b2"},
          {"title":"no id"}
        ]}
        """#
    )

    let state = Json.parse(#"{"bots":[{"id":"b2","name":"乙"},{"id":"b1","name":"甲"},{"id":"b3","name":"丙"}],"rooms":[{"id":"r1","name":"项目群"}]}"#)!.objectValue!

    private var view: Schedules.View { Schedules.decode(answer)! }
    private func t(_ id: String) -> Schedules.Task { view.tasks.first { $0.id == id }! }

    /// 测试用字段替换（等价 Kotlin data class copy）。
    private func copy(_ base: Schedules.Task,
                      kind: String? = nil, time: String? = nil, timeZone: String?? = nil,
                      weekdays: [Int]? = nil, state: String?? = nil, scheduledAt: String?? = nil,
                      id: String? = nil, roomId: String? = nil) -> Schedules.Task {
        Schedules.Task(
            id: id ?? base.id, title: base.title, prompt: base.prompt, kind: kind ?? base.kind,
            scheduledAt: scheduledAt == nil ? base.scheduledAt : scheduledAt!,
            everySeconds: base.everySeconds, time: time ?? base.time,
            timeZone: timeZone == nil ? base.timeZone : timeZone!,
            weekdays: weekdays ?? base.weekdays, expression: base.expression,
            status: base.status, state: state == nil ? base.state : state!,
            sessionId: base.sessionId, botId: base.botId, roomId: roomId ?? base.roomId
        )
    }

    private func copy(_ base: Schedules.View, canPause: Bool) -> Schedules.View {
        Schedules.View(available: base.available, canPause: canPause, tasks: base.tasks)
    }

    private func copy(_ base: Schedules.View, tasks: [Schedules.Task]) -> Schedules.View {
        Schedules.View(available: base.available, canPause: base.canPause, tasks: tasks)
    }

    /// 上海本地时间 → Date。
    private func local(_ y: Int, _ mo: Int, _ d: Int, _ h: Int, _ mi: Int) -> Date {
        var c = DateComponents()
        c.year = y; c.month = mo; c.day = d; c.hour = h; c.minute = mi
        return Calendar.of(zone).date(from: c)!
    }

    func testDecodesTasksAndFlags() {
        XCTAssertTrue(view.available && view.canPause)
        XCTAssertEqual(["t1", "t2", "t3", "t4", "t5"], view.tasks.map(\.id))
        XCTAssertEqual([1, 2, 3, 4, 5], t("t2").weekdays)
        XCTAssertEqual(Int64(7200), t("t4").everySeconds)
        XCTAssertEqual("r1", t("t4").roomId)
        XCTAssertFalse(Schedules.decode(Json.parse(#"{"available":false,"tasks":[]}"#))!.available)
        XCTAssertNil(Schedules.decode(Json.parse("[]")))
    }

    func testTimingTextFollowsWebTimingText() {
        let now = self.now
        XCTAssertEqual("每天 09:00", Schedules.timingText(t("t1"), now: now, zone: zone))
        XCTAssertEqual("每个工作日 18:30（America/New_York）", Schedules.timingText(t("t2"), now: now, zone: zone))
        XCTAssertEqual("一次，11月24日 11:00", Schedules.timingText(t("t3"), now: now, zone: zone))
        XCTAssertEqual("每 2 小时", Schedules.timingText(t("t4"), now: now, zone: zone))
        XCTAssertEqual("按计划 0 9 * * 1", Schedules.timingText(t("t5"), now: now, zone: zone))
        XCTAssertEqual("每周一、周三 07:05", Schedules.timingText(copy(t("t2"), time: "07:05:00", timeZone: .some(nil), weekdays: [3, 1]), now: now, zone: zone))
        XCTAssertEqual("每个周末 07:05:30", Schedules.timingText(copy(t("t2"), time: "07:05:30", timeZone: .some("Asia/Shanghai"), weekdays: [6, 7]), now: now, zone: zone))
        XCTAssertEqual("每 45 分钟", Schedules.everyText(2700))
        XCTAssertEqual("每分钟", Schedules.everyText(60))
        XCTAssertEqual("每小时", Schedules.everyText(3600))
        XCTAssertEqual("", Schedules.everyText(0))
        XCTAssertEqual("每天", Schedules.everyText(86400))
        XCTAssertEqual("每 3 天", Schedules.everyText(3 * 86400))
        XCTAssertEqual("每周一、周三 07:05", Schedules.timingText(copy(t("t2"), time: "07:05:00", timeZone: .some(nil), weekdays: [3, 1, 1]), now: now, zone: zone))
        XCTAssertEqual("每天 07:05", Schedules.timingText(copy(t("t2"), time: "07:05:00", timeZone: .some(nil), weekdays: [1, 2, 3, 4, 5, 6, 7]), now: now, zone: zone))
        XCTAssertEqual("按计划 0 9 * * 1（America/New_York）", Schedules.timingText(copy(t("t5"), timeZone: .some("America/New_York")), now: now, zone: zone))
        XCTAssertEqual("自定义计划", Schedules.timingText(copy(t("t5"), kind: "rrule"), now: now, zone: zone))
        XCTAssertEqual("一次，11月24日 11:00", Schedules.timingText(copy(t("t3"), kind: "after"), now: now, zone: zone))
        I18n.lang = .en
        XCTAssertEqual("Every weekday at 18:30 (America/New_York)", Schedules.timingText(t("t2"), now: now, zone: zone))
        XCTAssertEqual("Every day at 07:05", Schedules.timingText(copy(t("t2"), time: "07:05:00", timeZone: .some(nil), weekdays: [1, 2, 3, 4, 5, 6, 7]), now: now, zone: zone))
        XCTAssertEqual("On the schedule 0 9 * * 1 (America/New_York)", Schedules.timingText(copy(t("t5"), timeZone: .some("America/New_York")), now: now, zone: zone))
        XCTAssertEqual("Custom schedule", Schedules.timingText(copy(t("t5"), kind: "rrule"), now: now, zone: zone))
        XCTAssertEqual("Once, Nov 24, 11:00", Schedules.timingText(t("t3"), now: now, zone: zone))
        XCTAssertEqual("Every minute", Schedules.everyText(60))
        XCTAssertEqual("Every hour", Schedules.everyText(3600))
    }

    func testNextTextAndPausability() {
        let now = self.now
        XCTAssertEqual("下次：11月25日 09:00", Schedules.nextText(t("t1"), now: now, zone: zone))
        XCTAssertEqual("已暂停", Schedules.nextText(t("t2"), now: now, zone: zone))
        XCTAssertEqual("已逾期：11月24日 11:00", Schedules.nextText(t("t3"), now: now, zone: zone))
        XCTAssertTrue(Schedules.isOverdue(t("t3"), now: now))
        XCTAssertTrue(Schedules.isOverdue(copy(t("t3"), state: .some(nil)), now: now))
        XCTAssertFalse(Schedules.isOverdue(t("t1"), now: now))
        XCTAssertEqual("已结束", Schedules.nextText(t("t5"), now: now, zone: zone))
        // 无 state 时按时间推断
        XCTAssertEqual("已逾期：11月24日 11:00", Schedules.nextText(copy(t("t3"), state: .some(nil)), now: now, zone: zone))
        XCTAssertEqual("2025年1月6日 09:00", Schedules.dayAndTime(SchedulesTests.iso("2025-01-06T01:00:00Z")!.timeIntervalSince1970Milli, now: now, zone: zone))
        XCTAssertTrue(Schedules.canPause(view, t("t1"), now: now))
        XCTAssertTrue(Schedules.canPause(view, t("t2"), now: now)) // 已暂停可恢复
        XCTAssertFalse(Schedules.canPause(view, t("t3"), now: now)) // 到点的一次性任务（at）
        XCTAssertFalse(Schedules.canPause(view, copy(t("t3"), kind: "after"), now: now)) // 到点的一次性任务（after）
        XCTAssertTrue(Schedules.canPause(view, copy(t("t3"), kind: "after", scheduledAt: .some("2026-11-25T01:00:00.000Z")), now: now)) // 未到点的 after 可暂停
        XCTAssertFalse(Schedules.canPause(view, t("t5"), now: now)) // 已结束
        XCTAssertFalse(Schedules.canPause(copy(view, canPause: false), t("t1"), now: now))
    }

    func testGroupsFollowBotsThenRoomsOrder() {
        let g = Schedules.groups(state, view)
        XCTAssertEqual(["b2", "b1", "r1"], g.map(\.ownerId))
        XCTAssertEqual(["t3", "t5"], g[0].tasks.map(\.id))
        XCTAssertTrue(g[2].isRoom)
        XCTAssertEqual(["b1"], Schedules.groups(state, view, onlyOwner: "b1").map(\.ownerId))
        XCTAssertEqual(1, Schedules.activeCount(view, "b1"))
        XCTAssertEqual(0, Schedules.activeCount(nil, "b1"))
        // 实测形态：Bot 在群聊会话创建的任务同时带 botId 与 roomId，归入该 Bot 分组、不重复进群分组
        let botInRoom = copy(t("t1"), id: "t6", roomId: "r1")
        let withBoth = copy(view, tasks: view.tasks + [botInRoom])
        let g2 = Schedules.groups(state, withBoth)
        XCTAssertEqual(["t1", "t2", "t6"], g2.first { $0.ownerId == "b1" }!.tasks.map(\.id))
        XCTAssertEqual(["t4"], g2.first { $0.ownerId == "r1" }!.tasks.map(\.id))
        XCTAssertEqual("项目群", Schedules.roomName(state, botInRoom.roomId))
        XCTAssertNil(Schedules.roomName(state, "missing"))
    }

    func testCreateValidationMirrorsTaskForm() {
        let now = self.now
        let future = local(2026, 11, 24, 13, 0)
        let past = local(2026, 11, 24, 11, 59)
        XCTAssertEqual("选择发送给谁", Schedules.createProblem(target: nil, title: "a", prompt: "b", whenValue: .daily(hour: 9, minute: 0), now: now))
        XCTAssertEqual("选择发送给谁", Schedules.createProblem(target: "  ", title: "a", prompt: "b", whenValue: .daily(hour: 9, minute: 0), now: now))
        XCTAssertEqual("给任务起个名字", Schedules.createProblem(target: "b1", title: " ", prompt: "b", whenValue: .daily(hour: 9, minute: 0), now: now))
        XCTAssertNil(Schedules.createProblem(target: "b1", title: String(repeating: "x", count: Schedules.titleMax), prompt: "b", whenValue: .daily(hour: 9, minute: 0), now: now))
        XCTAssertEqual("名称不超过 120 字", Schedules.createProblem(target: "b1", title: String(repeating: "x", count: 121), prompt: "b", whenValue: .daily(hour: 9, minute: 0), now: now))
        XCTAssertEqual("写下 Bot 要做的事", Schedules.createProblem(target: "b1", title: "a", prompt: " ", whenValue: .daily(hour: 9, minute: 0), now: now))
        XCTAssertEqual("选择将来的时间", Schedules.createProblem(target: "b1", title: "a", prompt: "b", whenValue: .once(at: past), now: now))
        XCTAssertNil(Schedules.createProblem(target: "b1", title: "a", prompt: "b", whenValue: .once(at: future), now: now))
        XCTAssertEqual("时刻无效", Schedules.createProblem(target: "b1", title: "a", prompt: "b", whenValue: .daily(hour: 24, minute: 0), now: now))
        XCTAssertEqual("时刻无效", Schedules.createProblem(target: "b1", title: "a", prompt: "b", whenValue: .weekly(hour: 9, minute: 60, weekdays: [1]), now: now))
        XCTAssertEqual("至少选一天", Schedules.createProblem(target: "b1", title: "a", prompt: "b", whenValue: .weekly(hour: 9, minute: 0, weekdays: []), now: now))
        XCTAssertEqual("至少选一天", Schedules.createProblem(target: "b1", title: "a", prompt: "b", whenValue: .weekly(hour: 9, minute: 0, weekdays: [0]), now: now))
        XCTAssertEqual("至少选一天", Schedules.createProblem(target: "b1", title: "a", prompt: "b", whenValue: .weekly(hour: 9, minute: 0, weekdays: [8]), now: now))
        XCTAssertEqual("重复间隔为 1 分钟到 7 天", Schedules.createProblem(target: "b1", title: "a", prompt: "b", whenValue: .every(count: 0, unitMinutes: 60), now: now))
        XCTAssertEqual("重复间隔为 1 分钟到 7 天", Schedules.createProblem(target: "b1", title: "a", prompt: "b", whenValue: .every(count: 1, unitMinutes: 0), now: now))
        XCTAssertEqual("重复间隔为 1 分钟到 7 天", Schedules.createProblem(target: "b1", title: "a", prompt: "b", whenValue: .every(count: 1, unitMinutes: -60), now: now))
        XCTAssertEqual("重复间隔为 1 分钟到 7 天", Schedules.createProblem(target: "b1", title: "a", prompt: "b", whenValue: .every(count: 8, unitMinutes: 1440), now: now))
        XCTAssertNil(Schedules.createProblem(target: "b1", title: "a", prompt: "b", whenValue: .every(count: 7, unitMinutes: 1440), now: now))
    }

    func testRequestBodiesMatchUpstreamEndpoints() {
        XCTAssertEqual("{}", Schedules.Requests.list())
        XCTAssertEqual(
            #"{"target":"b1","title":"晨报","prompt":"总结","when":{"kind":"daily","time":"09:05","timeZone":"Asia/Shanghai"}}"#,
            Schedules.Requests.create(target: "b1", title: " 晨报 ", prompt: " 总结 ", w: .daily(hour: 9, minute: 5), zone: zone)
        )
        XCTAssertEqual(
            #"{"target":"r1","title":"a","prompt":"b","when":{"kind":"weekly","time":"18:30","timeZone":"Asia/Shanghai","weekdays":[1,3,5]}}"#,
            Schedules.Requests.create(target: "r1", title: "a", prompt: "b", w: .weekly(hour: 18, minute: 30, weekdays: [5, 1, 3]), zone: zone)
        )
        XCTAssertEqual(#"{"kind":"at","at":"2026-11-24T05:00:00Z"}"#, Schedules.whenJson(.once(at: local(2026, 11, 24, 13, 0)), zone: zone))
        XCTAssertEqual(#"{"kind":"every","minutes":120}"#, Schedules.whenJson(.every(count: 2, unitMinutes: 60), zone: zone))
        XCTAssertEqual(#"{"sessionId":"s-b1","id":"t1","active":false}"#, Schedules.Requests.pause(t("t1"), active: false))
        // 真机验收缺陷回归锁定：暂停 active 任务必须发 active:false（上游 schedule-pause 视 active 为目标态）
        XCTAssertEqual(false, t("t1").status == "paused")
        XCTAssertEqual(#"{"sessionId":"s-b1","id":"t1","active":false}"#, Schedules.Requests.pause(t("t1"), active: t("t1").status == "paused"))
        XCTAssertEqual(#"{"sessionId":"s-b1","id":"t2","active":true}"#, Schedules.Requests.pause(t("t2"), active: t("t2").status == "paused"))
        XCTAssertEqual(#"{"sessionId":"s-b1","id":"t1"}"#, Schedules.Requests.delete(t("t1")))
    }
}
