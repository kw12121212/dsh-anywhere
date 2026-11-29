import XCTest
@testable import DshCore

/// macos-agents：DshAgents（state.agents 与 work.agents 解码、当前会话、能否添加、标题校验、
/// 请求体含 cursor 透传）与 LocalAgents（应答解码、shortVersion、登录状态、表单校验、请求体），
/// 与 Kotlin 同语义同夹具。
final class AgentsTests: XCTestCase {
    private func obj(_ text: String) throws -> JsonObject {
        try XCTUnwrap(Json.parse(text)?.objectValue)
    }

    // MARK: - DshAgents

    func testDecodeAgentsAndRunning() throws {
        let s = try obj(
            #"""
            {"agents":[{"id":"ag","name":"DSH Agent","sessions":["s1","s2"],"createdAt":1795000000000},{"name":"缺 id"}],
              "work":{"agents":{"ag":{"since":1}}}}
            """#
        )
        let a = try XCTUnwrap(DshAgents.agentOf(s, "ag"))
        XCTAssertEqual("s2", a.currentSession)
        XCTAssertEqual(Int64(1_795_000_000_000), a.createdAt)
        XCTAssertEqual(1, DshAgents.agents(s).count)
        XCTAssertTrue(DshAgents.running(s, "ag"))
        XCTAssertFalse(DshAgents.running(s, "other"))
        // 全部会话归档：没有当前会话
        let empty = try obj(#"{"agents":[{"id":"x","sessions":[]}]}"#)
        XCTAssertNil(try XCTUnwrap(DshAgents.agentOf(empty, "x")).currentSession)
        // 对象映射形态也接受；缺 name 时用默认名
        let mapped = try obj(#"{"agents":{"k":{"id":"y"}}}"#)
        XCTAssertEqual("DSH Agent", try XCTUnwrap(DshAgents.agentOf(mapped, "y")).name)
        let noWork = try obj(#"{"work":{}}"#)
        XCTAssertFalse(DshAgents.running(noWork, "ag"))
        XCTAssertNil(DshAgents.agentOf(nil, "ag"))
    }

    func testCanAddGates() throws {
        let real = try TestFixtures.dsbotValue("state-full.json").objectValue
        let helloResult = DsbotApi.parseResponse(status: 200, bodyText: try TestFixtures.dsbotText("hello.json"))
        let declared = Capabilities.from(helloResult)
        XCTAssertTrue(declared.has("agents"))
        XCTAssertTrue(DshAgents.agents(real).isEmpty)
        XCTAssertTrue(DshAgents.canAdd(declared, real))
        // 没有 agents 能力（旧版远端）或 state 未到：不能添加
        XCTAssertFalse(DshAgents.canAdd(.legacy, real))
        XCTAssertFalse(DshAgents.canAdd(declared, nil))
        let withAgent = try obj(#"{"agents":[{"id":"ag"}]}"#)
        XCTAssertFalse(DshAgents.canAdd(declared, withAgent))
    }

    func testTitleRules() {
        XCTAssertNotNil(DshAgents.titleProblem("  "))
        XCTAssertNotNil(DshAgents.titleProblem(String(repeating: "x", count: 81)))
        XCTAssertNil(DshAgents.titleProblem("  " + String(repeating: "x", count: 80) + "  "))
        XCTAssertNil(DshAgents.titleProblem("周报"))
    }

    func testAgentRequestBodies() throws {
        let r = DshAgents.Requests.self
        XCTAssertEqual("{}", r.add())
        XCTAssertEqual(#"{"agentId":"ag"}"#, r.chat(agentId: "ag"))
        // 加载更早：cursor 原样透传（上游对象形态 {part, beforeSeq}）
        let cursor = try XCTUnwrap(Json.parse(#"{"part":0,"beforeSeq":61}"#))
        XCTAssertEqual(#"{"agentId":"ag","cursor":{"part":0,"beforeSeq":61}}"#, r.chat(agentId: "ag", cursorJson: Json.encode(cursor)))
        XCTAssertNotNil(Json.parse(r.chat(agentId: "ag", cursorJson: #"{"part":0}"#)))
        XCTAssertEqual(#"{"agentId":"ag"}"#, r.newSession(agentId: "ag"))
        XCTAssertEqual(#"{"agentId":"ag","sessionId":"s2"}"#, r.archive(agentId: "ag", sessionId: "s2"))
        XCTAssertEqual(#"{"agentId":"ag","sessionId":"s2","title":"周报 \"一\""}"#, r.rename(agentId: "ag", sessionId: "s2", title: " 周报 \"一\" "))
        XCTAssertEqual(#"{"agentId":"ag"}"#, r.remove(agentId: "ag"))
        XCTAssertEqual(#"{"agentId":"ag"}"#, r.stop(agentId: "ag"))
    }

    // MARK: - LocalAgents

    /// 0.3.10 local-agents 应答（index.js freshList：detected 与 customView）。
    private func answer() throws -> JsonValue {
        try XCTUnwrap(Json.parse(
            #"""
            {
              "available": true,
              "detected": [
                { "route": "local-claude-code", "name": "Claude Code", "path": "/usr/local/bin/claude", "version": "2.1.3 (Claude Code)", "signIn": "claude login", "signedIn": true },
                { "route": "local-codex-cli", "name": "Codex", "path": "/home/u/.local/bin/codex", "version": "codex-cli 0.48.0", "signIn": "codex login", "signedIn": false },
                { "route": "devin", "name": "Devin", "path": "/opt/devin", "version": null, "signIn": "", "signedIn": null },
                { "name": "no route" }
              ],
              "custom": [
                { "id": "agent-m1", "name": "Gemini ACP", "command": "gemini", "args": ["--experimental-acp"], "route": "local-acp-agent-m1", "available": true },
                { "id": "agent-m2", "name": "Broken", "command": "/opt/missing", "args": [], "route": "local-acp-agent-m2", "available": false },
                { "name": "no id" }
              ]
            }
            """#
        ))
    }

    func testDecodesDetectedAndCustomAgents() throws {
        let v = try XCTUnwrap(LocalAgents.decode(answer()))
        XCTAssertTrue(v.available)
        XCTAssertEqual(["local-claude-code", "local-codex-cli", "devin"], v.detected.map(\.route))
        XCTAssertEqual(["agent-m1", "agent-m2"], v.custom.map(\.id))
        XCTAssertEqual(["--experimental-acp"], v.custom[0].args)
        XCTAssertFalse(v.custom[1].available)
        XCTAssertNil(v.detected[2].signIn) // 空登录命令视为无
        XCTAssertFalse(try XCTUnwrap(LocalAgents.decode(Json.parse(#"{"available":false,"detected":[],"custom":[]}"#))).available)
        XCTAssertTrue(try XCTUnwrap(LocalAgents.decode(Json.parse(#"{"detected":[],"custom":[]}"#))).available)
        XCTAssertNil(LocalAgents.decode(Json.parse("[]")))
        XCTAssertNil(LocalAgents.decode(nil))
    }

    func testShortVersionAndSignInStateFollowWeb() throws {
        XCTAssertEqual("2.1.3", LocalAgents.shortVersion("2.1.3 (Claude Code)"))
        XCTAssertEqual("0.48.0", LocalAgents.shortVersion("codex-cli 0.48.0"))
        XCTAssertEqual("v1.2", LocalAgents.shortVersion("devin v1.2"))
        XCTAssertEqual("", LocalAgents.shortVersion(nil))
        let v = try XCTUnwrap(LocalAgents.decode(answer()))
        XCTAssertEqual("已登录", LocalAgents.signInText(v.detected[0]))
        XCTAssertEqual("未登录", LocalAgents.signInText(v.detected[1]))
        XCTAssertNil(LocalAgents.signInText(v.detected[2]))
        XCTAssertFalse(LocalAgents.canSignIn(v.detected[0]))
        XCTAssertTrue(LocalAgents.canSignIn(v.detected[1]))
        XCTAssertFalse(LocalAgents.canSignIn(v.detected[2]))
        XCTAssertEqual("gemini --experimental-acp", LocalAgents.commandLine(v.custom[0]))
    }

    func testModelsAnswer() throws {
        let m = LocalAgents.models(Json.parse(#"[{"provider":"claude-code","id":"sonnet","name":"Sonnet"},{"provider":"claude-code","id":"opus"},{"name":"x"}]"#))
        XCTAssertEqual([LocalAgents.Model(id: "sonnet", name: "Sonnet"), LocalAgents.Model(id: "opus", name: "opus")], m)
        XCTAssertTrue(LocalAgents.models(nil).isEmpty)
    }

    func testFormValidationMirrorsValidateCustom() {
        XCTAssertEqual("填写名称", LocalAgents.formProblem(name: " ", command: "gemini", args: ""))
        let bad = "命令须为程序名、绝对路径或 ~/ 路径"
        XCTAssertEqual(bad, LocalAgents.formProblem(name: "a", command: "my agent", args: ""))
        XCTAssertEqual(bad, LocalAgents.formProblem(name: "a", command: "", args: ""))
        XCTAssertEqual(bad, LocalAgents.formProblem(name: "a", command: "bin/agent", args: "")) // 相对路径不行
        XCTAssertEqual("参数不能包含换行", LocalAgents.formProblem(name: "a", command: "gemini", args: "x\ny"))
        XCTAssertNil(LocalAgents.formProblem(name: "a", command: "gemini", args: "--acp"))
        XCTAssertNil(LocalAgents.formProblem(name: "a", command: "/opt/agent", args: ""))
        XCTAssertNil(LocalAgents.formProblem(name: "a", command: "~/bin/agent", args: ""))
        XCTAssertNil(LocalAgents.formProblem(name: "a", command: "C:\\tools\\agent.exe", args: ""))
        XCTAssertNil(LocalAgents.formProblem(name: "a", command: "my-agent.v2", args: ""))
        XCTAssertEqual(["--a", "b"], LocalAgents.splitArgs("  --a   b "))
        // 空白集与 Java \s 对齐（垂直制表/换页也切分）
        XCTAssertEqual(["x", "y"], LocalAgents.splitArgs("x\u{0B}y"))
        XCTAssertEqual(["x", "y"], LocalAgents.splitArgs("x\u{0C}y"))
        // 评审补充的边界：回车与 NUL、正斜杠盘符、相对与 ~user 路径、无分隔符盘符、命令含制表符
        XCTAssertEqual("参数不能包含换行", LocalAgents.formProblem(name: "a", command: "gemini", args: "x\ry"))
        XCTAssertEqual("参数不能包含换行", LocalAgents.formProblem(name: "a", command: "gemini", args: "x\u{0}y"))
        XCTAssertNil(LocalAgents.formProblem(name: "a", command: "D:/tools/agent", args: ""))
        XCTAssertEqual(bad, LocalAgents.formProblem(name: "a", command: "./agent", args: ""))
        XCTAssertEqual(bad, LocalAgents.formProblem(name: "a", command: "~user/x", args: ""))
        XCTAssertEqual(bad, LocalAgents.formProblem(name: "a", command: "C:agent", args: ""))
        XCTAssertEqual(bad, LocalAgents.formProblem(name: "a", command: "my\tagent", args: ""))
    }

    func testLocalAgentRequestBodies() throws {
        let r = LocalAgents.Requests.self
        XCTAssertEqual("{}", r.list())
        XCTAssertEqual("{}", r.refresh())
        XCTAssertEqual(#"{"route":"local-codex-cli"}"#, r.models(route: "local-codex-cli"))
        XCTAssertEqual(
            #"{"name":"Gemini","command":"gemini","args":["--experimental-acp","-v"]}"#,
            r.add(name: " Gemini ", command: " gemini ", args: "--experimental-acp  -v")
        )
        XCTAssertEqual(#"{"name":"G","command":"gemini","args":[]}"#, r.add(name: "G", command: "gemini", args: " "))
        XCTAssertEqual(#"{"id":"agent-m1","name":"G2","command":"gemini","args":["acp"]}"#, r.update(id: "agent-m1", name: "G2", command: "gemini", args: "acp"))
        XCTAssertEqual(#"{"id":"agent-m1"}"#, r.remove(id: "agent-m1"))
        // 名称截 40（同上游 slice(0, 40)；按 UTF-16）
        let body = r.add(name: String(repeating: "x", count: 50), command: "a", args: "")
        let name = try XCTUnwrap(try obj(body).string("name"))
        XCTAssertEqual(40, name.utf16.count)
        XCTAssertTrue(LocalAgents.slowEndpoints.contains("local-agent-models"))
    }
}
