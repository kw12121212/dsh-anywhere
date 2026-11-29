import XCTest
@testable import DshCore

/// macos-bot-group-manage 乐观叠加（ManageWrites）：字段补丁、null 清除、整对象插入与合并、
/// set-main 的 mainBotIds 变化、失败清理恢复原文、新 state 到达时重叠加（不被旧值覆盖）。
final class ManageWritesTests: XCTestCase {
    private func state() throws -> JsonObject {
        try XCTUnwrap(Json.parse(
            #"""
            {"revision":"5","mainBotIds":["m1"],
             "bots":[{"id":"m1","name":"A","hidden":true},{"id":"b2","name":"B","role":"旧"}],
             "rooms":[{"id":"r1","name":"R","members":["m1","b2"],"admin":"m1","mode":"admin","notice":""}]}
            """#
        )?.objectValue)
    }

    private func fields(_ pairs: (String, JsonValue)...) -> JsonObject {
        JsonObject(pairs)
    }

    func testFieldPatchAppliesAndClears() throws {
        let original = try state()
        let patchFields = fields(("role", .string("研究")), ("color", .null))
        let shown = ManageWrites.overlay(original, patches: [
            ManageWrites.Patch(key: "b2:role", effect: .fields(kind: "bots", id: "b2", fields: patchFields)),
        ])
        // 补丁生效：role 改值、color 清除；入参原文不被修改
        let b2 = try XCTUnwrap(shown.array("bots")?.compactMap(\.objectValue).first { $0.string("id") == "b2" })
        XCTAssertEqual("研究", b2.string("role"))
        XCTAssertNil(b2["color"])
        XCTAssertEqual("旧", original.array("bots")?.compactMap(\.objectValue).first { $0.string("id") == "b2" }?.string("role"))
        // 对象不存在时不生效
        let untouched = ManageWrites.overlay(original, patches: [
            ManageWrites.Patch(key: "k", effect: .fields(kind: "bots", id: "ghost", fields: patchFields)),
        ])
        XCTAssertEqual(original, untouched)
    }

    func testRoomPatchApplies() throws {
        let original = try state()
        let shown = ManageWrites.overlay(original, patches: [
            ManageWrites.Patch(key: "r1:notice", effect: .fields(kind: "rooms", id: "r1", fields: fields(("notice", .string("新公告"))))),
        ])
        let room = try XCTUnwrap(shown.array("rooms")?.first?.objectValue)
        XCTAssertEqual("新公告", room.string("notice"))
        XCTAssertEqual("", original.array("rooms")?.first?.objectValue?.string("notice"))
    }

    func testInsertAppendsAndMerges() throws {
        let original = try state()
        let newBot = fields(("id", .string("b3")), ("name", .string("C")), ("model", .string("glm/x")))
        let shown = ManageWrites.overlay(original, patches: [
            ManageWrites.Patch(key: "new", effect: .insert(kind: "bots", object: newBot)),
        ])
        XCTAssertEqual(3, shown.array("bots")?.count)
        let b3 = try XCTUnwrap(shown.array("bots")?.compactMap(\.objectValue).first { $0.string("id") == "b3" })
        XCTAssertEqual("C", b3.string("name"))
        // 同 id 再次插入（应答晚到）按字段合并，不产生重复条目
        let again = ManageWrites.overlay(original, patches: [
            ManageWrites.Patch(key: "new", effect: .insert(kind: "bots", object: newBot)),
            ManageWrites.Patch(key: "new2", effect: .insert(kind: "bots", object: fields(("id", .string("b3")), ("name", .string("C2"))))),
        ])
        XCTAssertEqual(3, again.array("bots")?.count)
        XCTAssertEqual("C2", again.array("bots")?.compactMap(\.objectValue).first { $0.string("id") == "b3" }?.string("name"))
        // 缺 id 的对象跳过；原文 bots 不变
        XCTAssertEqual(2, original.array("bots")?.count)
        let odd = ManageWrites.overlay(original, patches: [
            ManageWrites.Patch(key: "k", effect: .insert(kind: "bots", object: fields(("name", .string("无 id"))))),
        ])
        XCTAssertEqual(original, odd)
        // 数组缺失时按需创建
        let noRooms = fields(("bots", .array([])))
        let created = ManageWrites.overlay(noRooms, patches: [
            ManageWrites.Patch(key: "k", effect: .insert(kind: "rooms", object: fields(("id", .string("r9"))))),
        ])
        XCTAssertEqual(1, created.array("rooms")?.count)
    }

    func testMainBotPatch() throws {
        let original = try state()
        // 设为 Main：加入 mainBotIds 末尾并清掉 hidden
        let on = ManageWrites.overlay(original, patches: [
            ManageWrites.Patch(key: "b2:main", effect: .mainBot(id: "b2", main: true)),
        ])
        XCTAssertEqual(["m1", "b2"], on.stringList("mainBotIds"))
        let b2On = try XCTUnwrap(on.array("bots")?.compactMap(\.objectValue).first { $0.string("id") == "b2" })
        XCTAssertNil(b2On["hidden"])
        // 取消 Main：从 mainBotIds 移除
        let off = ManageWrites.overlay(on, patches: [
            ManageWrites.Patch(key: "b2:main", effect: .mainBot(id: "b2", main: false)),
        ])
        XCTAssertEqual(["m1"], off.stringList("mainBotIds"))
        // 重复设 Main 不重复追加
        let twice = ManageWrites.overlay(original, patches: [
            ManageWrites.Patch(key: "m1:main", effect: .mainBot(id: "m1", main: true)),
        ])
        XCTAssertEqual(["m1"], twice.stringList("mainBotIds"))
    }

    func testReoverlaySurvivesNewState() throws {
        // 在途补丁在新 state 到达时重新叠加：服务端旧值不得覆盖乐观值
        let original = try state()
        let patch = ManageWrites.Patch(key: "b2:role", effect: .fields(kind: "bots", id: "b2", fields: fields(("role", .string("乐观")))))
        _ = ManageWrites.overlay(original, patches: [patch])
        // 一份不含乐观值的新 state（例如旧轮询的增量）
        var refreshed = try state()
        refreshed.set("revision", .string("6"))
        let shown = ManageWrites.overlay(refreshed, patches: [patch])
        let b2 = try XCTUnwrap(shown.array("bots")?.compactMap(\.objectValue).first { $0.string("id") == "b2" })
        XCTAssertEqual("乐观", b2.string("role"))
        XCTAssertEqual("6", shown.string("revision"))
        // 成功落定：服务端 state 已带新值，补丁移除后仍一致
        refreshed.set("bots", .array((refreshed.array("bots") ?? []).map { entry in
            var obj = entry.objectValue ?? JsonObject()
            if obj.string("id") == "b2" { obj.set("role", .string("乐观")) }
            return .object(obj)
        }))
        XCTAssertEqual(refreshed, ManageWrites.overlay(refreshed, patches: []))
    }

    func testEmptyPatchesReturnInput() throws {
        let original = try state()
        XCTAssertEqual(original, ManageWrites.overlay(original, patches: []))
    }

    func testMultiplePatchesCompose() throws {
        let original = try state()
        let shown = ManageWrites.overlay(original, patches: [
            ManageWrites.Patch(key: "b2:role", effect: .fields(kind: "bots", id: "b2", fields: fields(("role", .string("新"))))),
            ManageWrites.Patch(key: "r1:mode", effect: .fields(kind: "rooms", id: "r1", fields: fields(("mode", .string("everyone"))))),
            ManageWrites.Patch(key: "b2:main", effect: .mainBot(id: "b2", main: true)),
        ])
        XCTAssertEqual("新", shown.array("bots")?.compactMap(\.objectValue).first { $0.string("id") == "b2" }?.string("role"))
        XCTAssertEqual("everyone", shown.array("rooms")?.first?.objectValue?.string("mode"))
        XCTAssertEqual(["m1", "b2"], shown.stringList("mainBotIds"))
    }
}
