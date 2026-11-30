import XCTest
@testable import DshCore

/// macos-memory：MemoryPanel（真实形态脱敏夹具解码、分组排序、稳定键、移动目标、校验、
/// 请求体、门控），与 Kotlin MemoryPanelTest 同语义同夹具。
final class MemoryPanelTests: XCTestCase {
    private func value(_ name: String) throws -> JsonValue {
        let parsed = try TestFixtures.dsbotJson(name)
        return try XCTUnwrap(parsed.objectValue?["value"])
    }

    private func obj(_ t: String) throws -> JsonObject {
        try XCTUnwrap(Json.parse(t)?.objectValue)
    }

    private let bot = MemoryPanel.Owner.bot("session-bot-1")
    private let room = MemoryPanel.Owner.room("session-room-1")

    func testBotViewFixture() throws {
        let v = try XCTUnwrap(MemoryPanel.decodeView(try value("memory-view-bot.json")))
        XCTAssertEqual(4, v.entries.count)
        XCTAssertEqual(300, v.entryLimit)
        XCTAssertNil(v.summary)
        XCTAssertFalse(v.summarizing)
        XCTAssertEqual("bot:session-bot-1", v.keys["own"])
        XCTAssertEqual(3, v.places.count)
        let t = try XCTUnwrap(v.tidy)
        XCTAssertEqual("tidy-1", t.batch)
        // 上游 memory-tidy.js 写 merged/moved/retired；界面按语言翻译
        XCTAssertEqual(["merged", "moved", "retired"], t.items.map { $0.0 })
        XCTAssertEqual(["合并", "移动", "淘汰"], t.items.map { MemoryPanel.tidyOpLabel($0.0) })
        XCTAssertEqual("other", MemoryPanel.tidyOpLabel("other"))
        XCTAssertTrue(MemoryPanel.slowEndpoints.contains("memory-ask"))
        // 分组：own 在前、team 在后；组内置顶在前
        let groups = MemoryPanel.groups(v)
        XCTAssertEqual(["own", "team"], groups.map(\.scope))
        XCTAssertEqual(["m-2", "m-1"], groups[0].entries.map { $0.id ?? "" })
        XCTAssertTrue(groups[1].entries.first!.expired)
        XCTAssertEqual("2026-12-31", groups[0].entries[0].until)
        for s in ["own", "team", "group"] { XCTAssertFalse(MemoryPanel.scopeLabel(s).isEmpty) }
    }

    func testRoomViewEmptyAndMalformed() throws {
        let v = try XCTUnwrap(MemoryPanel.decodeView(try value("memory-view-room-empty.json")))
        XCTAssertTrue(v.entries.isEmpty)
        XCTAssertTrue(MemoryPanel.groups(v).isEmpty)
        XCTAssertNil(v.tidy)
        // 不是视图（缺 entries）、条目缺 text：降级
        XCTAssertNil(MemoryPanel.decodeView(.object(try obj(#"{"botId":"x"}"#))))
        XCTAssertNil(MemoryPanel.decodeView(.null))
        let odd = MemoryPanel.decodeView(.object(try obj(#"{"entries":[{"scope":"own"},{"text":"t"}],"tidy":{"items":[]}}"#)))!
        XCTAssertEqual(1, odd.entries.count)
        XCTAssertEqual(MemoryPanel.entryMaxDefault, odd.entryLimit)
        // tidy 缺 batch 无法撤销：视为没有
        XCTAssertNil(odd.tidy)
    }

    func testSameIdAcrossScopes() throws {
        // 上游 entryId 只在同一记忆范围内唯一：own 与 team 可同 id、同正文
        let v = MemoryPanel.decodeView(.object(try obj(
            #"{"entries":[{"scope":"own","topic":null,"text":"同一句","id":"a1b2"},{"scope":"team","topic":null,"text":"同一句","id":"a1b2"}]}"#
        )))!
        let groups = MemoryPanel.groups(v)
        XCTAssertEqual(["own", "team"], groups.map(\.scope))
        // 列表键带范围与位置，跨组不冲突
        var keys: [String] = []
        for g in groups {
            for (i, e) in g.entries.enumerated() { keys.append(MemoryPanel.rowKey(g.scope, i, e)) }
        }
        XCTAssertEqual(keys.count, Set(keys).count)
    }

    func testMoveTargetsExcludeCurrent() throws {
        let v = MemoryPanel.decodeView(try value("memory-view-bot.json"))!
        let fromOwn = MemoryPanel.moveTargets(v, "own").map { $0.key }
        XCTAssertEqual(["bot:session-bot-2", "group:session-room-1", "team"], fromOwn)
        let fromTeam = MemoryPanel.moveTargets(v, "team").map { $0.key }
        XCTAssertTrue(fromTeam.contains("bot:session-bot-1") && !fromTeam.contains("team"))
    }

    func testEntryLimit() {
        XCTAssertNotNil(MemoryPanel.entryProblem("  ", 300))
        XCTAssertNotNil(MemoryPanel.entryProblem(String(repeating: "x", count: 301), 300))
        XCTAssertNil(MemoryPanel.entryProblem(" " + String(repeating: "x", count: 300) + " ", 300))
    }

    func testHistoryFixtureAndErrors() throws {
        let h = MemoryPanel.decodeHistory(try value("memory-history.json"))
        XCTAssertEqual(["h-3", "h-2", "h-1"], h.rows.map { $0.id })
        XCTAssertTrue(h.rows[1].restored)
        XCTAssertEqual("h-1", h.more)
        XCTAssertEqual("user", h.rows[0].by)
        XCTAssertTrue(MemoryPanel.decodeHistory(.object(try obj(#"{"rows":[],"more":null}"#))).rows.isEmpty)
        XCTAssertNil(MemoryPanel.decodeHistory(.object(try obj(#"{"rows":[],"more":null}"#))).more)
        for op in ["add", "remove", "replace"] { XCTAssertNotEqual(op, MemoryPanel.opLabel(op)) }
        let parsed = DsbotApi.parseResponse(status: 200, bodyText: try TestFixtures.dsbotText("memory-restore-unknown.json"))
        guard case .botError(let code, let message) = parsed else { return XCTFail("应为 bot 错误") }
        XCTAssertEqual("That change is not in the change log of this memory.", BotManage.errorText(code: code, message: message))
    }

    func testAskResult() throws {
        let view = try value("memory-view-bot.json")
        var root = JsonObject()
        root.set("reply", .string("已改为周四"))
        root.set("changes", Json.parse(#"[{"op":"edit","scope":"own","text":"周四发周报","before":"周五发周报","ok":true},{"op":"add","scope":"team","text":"x","ok":false,"error":"looks like a key"}]"#)!)
        root.set("view", view)
        let r = MemoryPanel.decodeAsk(.object(root))
        XCTAssertEqual("已改为周四", r.reply)
        XCTAssertEqual("周五发周报", r.changes[0].before)
        XCTAssertFalse(r.changes[1].ok)
        XCTAssertEqual("looks like a key", r.changes[1].error)
        XCTAssertEqual(4, r.view!.entries.count)
        XCTAssertNil(MemoryPanel.decodeAsk(nil).view)
    }

    func testRequestBodies() throws {
        let e = MemoryPanel.Entry(scope: "own", topic: "work", text: "周报\"五\"", id: "m-2", added: nil, by: nil, until: nil, pinned: false, expired: false)
        let plain = MemoryPanel.Entry(scope: "own", topic: nil, text: "周报\"五\"", id: "m-2", added: nil, by: nil, until: nil, pinned: false, expired: false)
        XCTAssertEqual(#"{"botId":"session-bot-1"}"#, MemoryPanel.Requests.view(bot))
        XCTAssertEqual(#"{"roomId":"session-room-1"}"#, MemoryPanel.Requests.view(room))
        XCTAssertEqual(#"{"botId":"session-bot-1","text":"改成周四"}"#, MemoryPanel.Requests.ask(bot, " 改成周四 "))
        XCTAssertEqual(#"{"botId":"session-bot-1","scope":"own","topic":"work","text":"周报\"五\"","pin":true}"#, MemoryPanel.Requests.pin(bot, e, true))
        XCTAssertEqual(#"{"botId":"session-bot-1","scope":"own","topic":null,"text":"周报\"五\""}"#, MemoryPanel.Requests.forget(bot, plain))
        XCTAssertEqual(#"{"botId":"session-bot-1","scope":"own","topic":"work","text":"周报\"五\"","next":"周四"}"#, MemoryPanel.Requests.edit(bot, e, " 周四 "))
        XCTAssertEqual(#"{"roomId":"session-room-1","scope":"group","text":"新条目"}"#, MemoryPanel.Requests.add(room, "group", "新条目"))
        XCTAssertEqual(#"{"botId":"session-bot-1","scope":"own","topic":"work","text":"周报\"五\"","to":"team"}"#, MemoryPanel.Requests.move(bot, e, "team"))
        XCTAssertEqual(#"{"botId":"session-bot-1","topic":null,"text":"周报\"五\"","always":true}"#, MemoryPanel.Requests.layer(bot, plain, true))
        XCTAssertEqual(#"{"botId":"session-bot-1"}"#, MemoryPanel.Requests.history(bot, nil))
        XCTAssertEqual(#"{"botId":"session-bot-1","before":"h-1"}"#, MemoryPanel.Requests.history(bot, "h-1"))
        XCTAssertEqual(#"{"botId":"session-bot-1","id":"h-1"}"#, MemoryPanel.Requests.restore(bot, "h-1"))
        let tidy = MemoryPanel.decodeView(try value("memory-view-bot.json"))!.tidy!
        XCTAssertEqual(#"{"botId":"session-bot-1","scope":"own","batch":"tidy-1"}"#, MemoryPanel.Requests.tidyUndo(bot, tidy))
        // 提问截断到 2000 字：总长 = 2000 + 骨架 {"botId":"session-bot-1","text":""} 的长度
        let skeleton = #"{"botId":"session-bot-1","text":""}"#
        XCTAssertEqual(2000 + skeleton.utf8.count, MemoryPanel.Requests.ask(bot, String(repeating: "x", count: 2500)).utf8.count)
    }

    func testEnabledFlag() throws {
        XCTAssertTrue(MemoryPanel.enabled(try obj(#"{"memory":true}"#)))
        XCTAssertTrue(MemoryPanel.enabled(try obj(#"{}"#)))
        XCTAssertFalse(MemoryPanel.enabled(try obj(#"{"memory":false}"#)))
    }
}
