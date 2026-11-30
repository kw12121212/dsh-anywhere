import XCTest
@testable import DshCore

/// macos-models-capabilities：CapabilityLibrary（能力库解码、挂载模式、状态合成、Bot 能力行、
/// 名称校验、save 请求体与草稿往返），与 Kotlin CapabilityLibraryTest 同语义同数据（state-full 夹具共享）。
final class CapabilityLibraryTests: XCTestCase {
    private func obj(_ t: String) throws -> JsonObject {
        try XCTUnwrap(Json.parse(t)?.objectValue)
    }

    /// 0.3.10 state 形态（channel.js view + live capabilityStatuses；libraryView 字段）。
    private let state = try! Json.parse(
        """
        {
          "bots": [
            { "id": "b1", "name": "小助手", "capabilities": ["notes", "web-pack"], "packs": [] },
            { "id": "b2", "name": "研究员", "capabilities": ["notes"], "packs": ["web-pack", "local-fs"] },
            { "id": "b3", "name": "空闲" }
          ],
          "capabilities": [
            { "name": "web-pack", "kind": "pack", "description": "", "createdBy": null, "createdAt": 1, "updatedAt": 1, "items": ["search", "notes"] },
            { "name": "search", "kind": "mcp", "description": "网页搜索", "createdBy": null, "transport": "streamable-http", "url": "https://mcp.example.com", "headers": { "Authorization": "Bearer $DSH_SECRET_SEARCH" }, "approved": true },
            { "name": "local-fs", "kind": "mcp", "description": "", "createdBy": "b2", "transport": "stdio", "command": "npx", "args": ["-y", "fs-mcp"], "env": { "ROOT": "/tmp" }, "approved": false },
            { "name": "notes", "kind": "skill", "description": "记笔记", "createdBy": null, "content": "# Notes\\nWrite things down." },
            { "kind": "skill" },
            "junk"
          ],
          "capabilityStatuses": {
            "b1": { "notes": { "state": "ready" }, "web-pack": { "state": "error", "error": "spawn ENOENT" } },
            "b2": { "notes": { "state": "connecting" } }
          }
        }
        """
    )!.objectValue!

    /// 真实响应的脱敏夹具（{ok, value} 信封）取 value。
    private func value(_ name: String) throws -> JsonValue {
        try XCTUnwrap(TestFixtures.dsbotJson(name).objectValue?["value"])
    }

    private func libByName(_ s: JsonObject) throws -> [String: CapabilityLibrary.Item] {
        Dictionary(uniqueKeysWithValues: CapabilityLibrary.library(s).map { ($0.name, $0) })
    }

    func testRealFixtureStateFull() throws {
        let real = try XCTUnwrap(value("state-full.json").objectValue)
        XCTAssertTrue(CapabilityLibrary.hasLibrary(real))
        let lib = CapabilityLibrary.library(real)
        XCTAssertEqual(21, lib.count)
        XCTAssertEqual(20, lib.filter { $0.kind == CapabilityLibrary.skill }.count)
        let mcps = lib.filter { $0.kind == CapabilityLibrary.mcp }
        XCTAssertEqual(1, mcps.count)
        let http = mcps[0]
        XCTAssertEqual(CapabilityLibrary.http, http.transport)
        XCTAssertFalse(http.needsApproval)
        XCTAssertTrue(lib.allSatisfy { !$0.needsApproval })
        // Bot 提议的能力：createdBy 为 botId
        XCTAssertTrue(lib.allSatisfy { $0.createdBy != nil })

        let bot = "session-2f6d9790-919f-4a53-b13c-e016a3acf4e8"
        XCTAssertEqual(CapabilityLibrary.Mode.always, CapabilityLibrary.savedMode(real, bot, "subagent-provisioning"))
        // 旧版 state 的 Bot 没有 packs 字段：不会误判为按需
        XCTAssertEqual(CapabilityLibrary.Mode.off, CapabilityLibrary.savedMode(real, bot, "not-attached"))
        XCTAssertEqual(CapabilityLibrary.Status(state: "ready", error: nil), CapabilityLibrary.botStatuses(real, bot)["subagent-provisioning"])
        XCTAssertEqual("ready", CapabilityLibrary.teamStatus(real, "dsh-context-compaction")!.state)
    }

    func testLibraryGatingAndDecoding() throws {
        XCTAssertTrue(CapabilityLibrary.hasLibrary(state))
        XCTAssertFalse(CapabilityLibrary.hasLibrary(try obj(#"{"bots":[]}"#)))
        XCTAssertFalse(CapabilityLibrary.hasLibrary(nil))

        let lib = CapabilityLibrary.library(state)
        XCTAssertEqual(["local-fs", "notes", "search", "web-pack"], lib.map(\.name))
        let fs = lib.first { $0.name == "local-fs" }!
        XCTAssertEqual(CapabilityLibrary.stdio, fs.transport)
        XCTAssertEqual(["-y", "fs-mcp"], fs.args)
        XCTAssertTrue(fs.needsApproval)
        XCTAssertEqual("b2", fs.createdBy)
        let search = lib.first { $0.name == "search" }!
        XCTAssertFalse(search.needsApproval)
        // 密钥引用按原文保留
        XCTAssertEqual("Bearer $DSH_SECRET_SEARCH", search.headers!["Authorization"]?.stringValue)
        XCTAssertEqual(["search", "notes"], lib.first { $0.name == "web-pack" }!.items)
    }

    func testModesStatusesAndTeamStatus() throws {
        XCTAssertEqual(CapabilityLibrary.Mode.always, CapabilityLibrary.savedMode(state, "b1", "notes"))
        XCTAssertEqual(CapabilityLibrary.Mode.catalog, CapabilityLibrary.savedMode(state, "b2", "local-fs"))
        XCTAssertEqual(CapabilityLibrary.Mode.off, CapabilityLibrary.savedMode(state, "b3", "notes"))
        XCTAssertEqual(CapabilityLibrary.Mode.off, CapabilityLibrary.savedMode(state, "nobody", "notes"))

        XCTAssertEqual(CapabilityLibrary.Status(state: "error", error: "spawn ENOENT"), CapabilityLibrary.botStatuses(state, "b1")["web-pack"])
        XCTAssertTrue(CapabilityLibrary.botStatuses(state, "b3").isEmpty)

        // notes：b1 就绪、b2 连接中 → 连接中更严重
        XCTAssertEqual("connecting", CapabilityLibrary.teamStatus(state, "notes")!.state)
        XCTAssertEqual("error", CapabilityLibrary.teamStatus(state, "web-pack")!.state)
        // 多个 Bot 同为最严重级别：取 state.bots 顺序中先出现者的原因
        let twoErrors = try obj(#"{"bots":[{"id":"x"},{"id":"y"}],"capabilities":[],"capabilityStatuses":{"x":{"m":{"state":"error","error":"first"}},"y":{"m":{"state":"error","error":"second"}}}}"#)
        XCTAssertEqual("first", CapabilityLibrary.teamStatus(twoErrors, "m")!.error)
        XCTAssertNil(CapabilityLibrary.teamStatus(state, "search"))

        let lib = try libByName(state)
        // 待批准优先于服务端状态
        XCTAssertEqual("needs-approval", CapabilityLibrary.listStatus(state, lib["local-fs"]!)!.state)
        XCTAssertEqual(["小助手", "研究员"], CapabilityLibrary.users(state, "notes"))
        XCTAssertEqual(["研究员"], CapabilityLibrary.users(state, "local-fs"))
        // search 只经由能力包 web-pack 使用（b1 常驻、b2 按需）
        XCTAssertEqual(["小助手", "研究员"], CapabilityLibrary.users(state, "search"))
        XCTAssertNil(CapabilityLibrary.sourceBot(state, lib["notes"]!))
        XCTAssertEqual("研究员", CapabilityLibrary.sourceBot(state, lib["local-fs"]!))
        // 提议它的 Bot 已删除：不显示原始 id
        let gone = CapabilityLibrary.Item(name: lib["local-fs"]!.name, kind: lib["local-fs"]!.kind, description: lib["local-fs"]!.description,
                                          createdBy: "gone-bot", approved: lib["local-fs"]!.approved, transport: lib["local-fs"]!.transport,
                                          command: lib["local-fs"]!.command, args: lib["local-fs"]!.args, env: lib["local-fs"]!.env,
                                          url: lib["local-fs"]!.url, headers: lib["local-fs"]!.headers, content: lib["local-fs"]!.content,
                                          items: lib["local-fs"]!.items)
        XCTAssertEqual("已删除的 Bot", CapabilityLibrary.sourceBot(state, gone))

        // 列表排序：待批准、出错、其余按名称
        XCTAssertEqual(["local-fs", "web-pack", "notes", "search"], CapabilityLibrary.listOrder(state, CapabilityLibrary.library(state)).map(\.name))
    }

    func testBotSummaryCountsOnlyLibraryItems() throws {
        XCTAssertEqual("2 项常驻", CapabilityLibrary.botSummary(state, "b1"))
        XCTAssertEqual("1 项常驻 · 2 项按需", CapabilityLibrary.botSummary(state, "b2"))
        XCTAssertEqual("未开启能力", CapabilityLibrary.botSummary(state, "b3"))
        let stale = try obj(#"{"bots":[{"id":"x","capabilities":["gone"],"packs":[]}],"capabilities":[]}"#)
        XCTAssertEqual("未开启能力", CapabilityLibrary.botSummary(stale, "x"))
    }

    func testSeverityOrderAndStatusText() throws {
        XCTAssertTrue(CapabilityLibrary.severity("error") > CapabilityLibrary.severity("needs-approval"))
        XCTAssertTrue(CapabilityLibrary.severity("needs-approval") > CapabilityLibrary.severity("connecting"))
        XCTAssertTrue(CapabilityLibrary.severity("connecting") > CapabilityLibrary.severity("ready"))
        XCTAssertEqual("无法连接：boom", CapabilityLibrary.statusText(CapabilityLibrary.Status(state: "error", error: "boom")))
        XCTAssertEqual("待批准", CapabilityLibrary.statusText(CapabilityLibrary.Status(state: "needs-approval", error: nil)))
        XCTAssertEqual("就绪", CapabilityLibrary.statusText(CapabilityLibrary.Status(state: "ready", error: nil)))
        XCTAssertEqual("连接中…", CapabilityLibrary.statusText(CapabilityLibrary.Status(state: "connecting", error: nil)))
        XCTAssertNil(CapabilityLibrary.statusText(nil))
        let lib = try libByName(state)
        XCTAssertEqual("search, notes", CapabilityLibrary.secondary(lib["web-pack"]!))
        XCTAssertEqual("记笔记", CapabilityLibrary.secondary(lib["notes"]!))
        XCTAssertEqual("", CapabilityLibrary.secondary(lib["local-fs"]!))
        XCTAssertEqual("MCP · 本地命令", CapabilityLibrary.kindLabel(lib["local-fs"]!))
    }

    func testBotRows() throws {
        let rows = Dictionary(uniqueKeysWithValues: CapabilityLibrary.botRows(state, "b1").map { ($0.item.name, $0) })
        XCTAssertEqual("web-pack", CapabilityLibrary.botRows(state, "b1").first!.item.name)
        // search 关闭但经由常驻的 web-pack 生效
        XCTAssertEqual(CapabilityLibrary.Mode.off, rows["search"]!.mode)
        XCTAssertEqual(["web-pack:always"], rows["search"]!.viaPacks.map { "\($0.0):\($0.1)" })
        // notes 常驻：不列来源，显示就绪
        XCTAssertTrue(rows["notes"]!.viaPacks.isEmpty)
        XCTAssertEqual("ready", rows["notes"]!.status!.state)
        // local-fs 关闭且无来源：不提示批准
        XCTAssertFalse(rows["local-fs"]!.needsApproval)

        let r2 = Dictionary(uniqueKeysWithValues: CapabilityLibrary.botRows(state, "b2").map { ($0.item.name, $0) })
        // 按需挂载的未批准 stdio：提示批准、不显示状态
        XCTAssertTrue(r2["local-fs"]!.needsApproval)
        XCTAssertNil(r2["local-fs"]!.status)
        // search 关闭，web-pack 为按需 → 关闭时也列出按需的包
        XCTAssertEqual(["web-pack:catalog"], r2["search"]!.viaPacks.map { "\($0.0):\($0.1)" })

        // 在途选择覆盖：把 web-pack 关掉后 b1 的 search 不再有来源
        let pending = CapabilityLibrary.botRows(state, "b1", modeOf: { $0 == "web-pack" ? .off : CapabilityLibrary.savedMode(self.state, "b1", $0) })
        XCTAssertTrue(pending.first { $0.item.name == "search" }!.viaPacks.isEmpty)
    }

    func testNameValidation() {
        XCTAssertNil(CapabilityLibrary.nameProblem("my-tool"))
        XCTAssertNil(CapabilityLibrary.nameProblem("  a1-b2  "))
        XCTAssertEqual(CapabilityLibrary.NameProblem.invalid, CapabilityLibrary.nameProblem("My-Tool"))
        XCTAssertEqual(CapabilityLibrary.NameProblem.invalid, CapabilityLibrary.nameProblem("my_tool"))
        XCTAssertEqual(CapabilityLibrary.NameProblem.invalid, CapabilityLibrary.nameProblem("my--tool"))
        XCTAssertEqual(CapabilityLibrary.NameProblem.invalid, CapabilityLibrary.nameProblem("1tool"))
        XCTAssertEqual(CapabilityLibrary.NameProblem.invalid, CapabilityLibrary.nameProblem("tool-"))
        XCTAssertEqual(CapabilityLibrary.NameProblem.invalid, CapabilityLibrary.nameProblem(""))
        XCTAssertEqual(CapabilityLibrary.NameProblem.invalid, CapabilityLibrary.nameProblem(String(repeating: "a", count: 33)))
        XCTAssertNil(CapabilityLibrary.nameProblem(String(repeating: "a", count: 32)))
        XCTAssertEqual(CapabilityLibrary.NameProblem.reserved, CapabilityLibrary.nameProblem("github"))
        XCTAssertEqual(CapabilityLibrary.NameProblem.reserved, CapabilityLibrary.nameProblem("mail"))
        XCTAssertEqual(CapabilityLibrary.NameProblem.taken, CapabilityLibrary.nameProblem("notes", taken: ["notes"]))
    }

    private func okPayload(_ built: CapabilityLibrary.Built) throws -> String {
        guard case .ok(let payload) = built else {
            XCTFail("应为 ok：\(built)")
            throw NSError(domain: "test", code: 1)
        }
        return payload
    }

    func testSaveRequestBodiesFourKinds() throws {
        let stdio = CapabilityLibrary.build(CapabilityLibrary.Draft(name: " fs ", description: "文件", command: "npx", argsText: "-y\nfs-mcp\n", envText: #"{"KEY": "$DSH_SECRET_K"}"#))
        XCTAssertEqual(#"{"name":"fs","kind":"mcp","description":"文件","transport":"stdio","command":"npx","args":["-y","fs-mcp"],"env":{"KEY":"$DSH_SECRET_K"}}"#, try okPayload(stdio))
        let http = CapabilityLibrary.build(CapabilityLibrary.Draft(name: "web", transport: CapabilityLibrary.http, url: "https://x", headersText: "  "))
        XCTAssertEqual(#"{"name":"web","kind":"mcp","description":"","transport":"streamable-http","url":"https://x","headers":{}}"#, try okPayload(http))
        let skill = CapabilityLibrary.build(CapabilityLibrary.Draft(name: "s", kind: CapabilityLibrary.skill, content: "line1\n\"q\""))
        XCTAssertEqual(#"{"name":"s","kind":"skill","description":"","content":"line1\n\"q\""}"#, try okPayload(skill))
        let pack = CapabilityLibrary.build(CapabilityLibrary.Draft(name: "p", kind: CapabilityLibrary.pack, items: ["s", "web"]))
        XCTAssertEqual(#"{"name":"p","kind":"pack","description":"","items":["s","web"]}"#, try okPayload(pack))
    }

    func testSaveLocalRejections() throws {
        if case .ok = CapabilityLibrary.build(CapabilityLibrary.Draft(name: "Bad_Name")) { XCTFail("应拒绝") }
        if case .ok = CapabilityLibrary.build(CapabilityLibrary.Draft(name: "notes"), taken: ["notes"]) { XCTFail("应拒绝") }
        if case .ok = CapabilityLibrary.build(CapabilityLibrary.Draft(name: "x", envText: "[1]")) { XCTFail("应拒绝") }
        if case .ok = CapabilityLibrary.build(CapabilityLibrary.Draft(name: "x", envText: #"{"A": 1}"#)) { XCTFail("应拒绝") }
        if case .ok = CapabilityLibrary.build(CapabilityLibrary.Draft(name: "x", envText: "{not json")) { XCTFail("应拒绝") }
        if case .ok = CapabilityLibrary.build(CapabilityLibrary.Draft(name: "x", transport: CapabilityLibrary.http, headersText: #"{"A": null}"#)) { XCTFail("应拒绝") }
        // 编辑不校验同名
        _ = try okPayload(CapabilityLibrary.build(CapabilityLibrary.Draft(name: "notes", kind: CapabilityLibrary.skill, originalName: "notes"), taken: ["notes"]))
    }

    func testDraftRoundTrip() throws {
        let lib = try libByName(state)
        let d = CapabilityLibrary.draftOf(lib["local-fs"]!)
        XCTAssertEqual("local-fs", d.originalName)
        XCTAssertEqual("-y\nfs-mcp", d.argsText)
        XCTAssertEqual("{\n  \"ROOT\": \"/tmp\"\n}", d.envText)
        XCTAssertEqual(#"{"name":"local-fs","kind":"mcp","description":"","transport":"stdio","command":"npx","args":["-y","fs-mcp"],"env":{"ROOT":"/tmp"}}"#, try okPayload(CapabilityLibrary.build(d)))
        XCTAssertEqual("{}", CapabilityLibrary.draftOf(lib["notes"]!).envText)
        // HTTP 与技能、能力包往返
        let search = CapabilityLibrary.draftOf(lib["search"]!)
        XCTAssertEqual("{\n  \"Authorization\": \"Bearer $DSH_SECRET_SEARCH\"\n}", search.headersText)
        XCTAssertEqual(#"{"name":"search","kind":"mcp","description":"网页搜索","transport":"streamable-http","url":"https://mcp.example.com","headers":{"Authorization":"Bearer $DSH_SECRET_SEARCH"}}"#, try okPayload(CapabilityLibrary.build(search)))
        XCTAssertEqual(##"{"name":"notes","kind":"skill","description":"记笔记","content":"# Notes\nWrite things down."}"##, try okPayload(CapabilityLibrary.build(CapabilityLibrary.draftOf(lib["notes"]!))))
        XCTAssertEqual(#"{"name":"web-pack","kind":"pack","description":"","items":["search","notes"]}"#, try okPayload(CapabilityLibrary.build(CapabilityLibrary.draftOf(lib["web-pack"]!))))
        XCTAssertEqual(["local-fs", "notes", "search"], CapabilityLibrary.packCandidates(CapabilityLibrary.library(state), "web-pack").map(\.name))
    }

    func testDeleteApproveAttachRequestBodies() {
        XCTAssertEqual(#"{"name":"a-b"}"#, CapabilityLibrary.Requests.delete("a-b"))
        XCTAssertEqual(#"{"name":"a-b"}"#, CapabilityLibrary.Requests.approve("a-b"))
        XCTAssertEqual(#"{"botId":"b1","name":"n","attached":true,"mode":"always"}"#, CapabilityLibrary.Requests.attach("b1", "n", .always))
        XCTAssertEqual(#"{"botId":"b1","name":"n","attached":true,"mode":"catalog"}"#, CapabilityLibrary.Requests.attach("b1", "n", .catalog))
        XCTAssertEqual(#"{"botId":"b1","name":"n","attached":false,"mode":"always"}"#, CapabilityLibrary.Requests.attach("b1", "n", .off))
    }
}
