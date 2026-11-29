import XCTest
@testable import DshCore

/// macos-bot-group-manage：BotManage/GroupManage 与 Kotlin 同夹具同语义（真实 state-full 解码、
/// 模型分组与引擎、名称/成员/公告校验、入口显隐、请求体字面值、错误文案）。
final class BotGroupManageTests: XCTestCase {
    private let mainId = "session-2f6d9790-919f-4a53-b13c-e016a3acf4e8"

    private func obj(_ text: String) throws -> JsonObject {
        try XCTUnwrap(Json.parse(text)?.objectValue)
    }

    func testRealStateMainBotProfile() throws {
        let real = try XCTUnwrap(TestFixtures.dsbotValue("state-full.json").objectValue)
        let p = try XCTUnwrap(BotManage.profileOf(real, mainId))
        XCTAssertTrue(p.isMain)
        XCTAssertTrue(p.isTile)
        XCTAssertTrue(p.onlyMain)
        XCTAssertTrue(p.inGroup)
        XCTAssertEqual("whale", p.shape)
        XCTAssertEqual("deepseek", p.color)
        XCTAssertFalse(p.hasPhoto)
        XCTAssertEqual("dsh-opencode-go/deepseek-v4.1-flash", p.currentModel)
        // 唯一 Main Bot：不能取消、不能删除、不能隐藏/置顶；私有开关禁用并说明
        XCTAssertFalse(BotManage.canToggleMain(p))
        XCTAssertFalse(BotManage.canDelete(p))
        XCTAssertFalse(BotManage.canPin(p))
        XCTAssertFalse(BotManage.canHide(p))
        XCTAssertFalse(BotManage.canTogglePrivate(p))
        XCTAssertTrue(BotManage.canDuplicate(p))
        XCTAssertNil(BotManage.profileOf(real, "nope"))
        XCTAssertNil(BotManage.profileOf(nil, mainId))
    }

    func testRealStateModelsPermissionsAndArchives() throws {
        let real = try XCTUnwrap(TestFixtures.dsbotValue("state-full.json").objectValue)
        let groups = BotManage.models(real)
        XCTAssertFalse(groups.isEmpty)
        // 同一服务商的模型归在一组，组按首次出现顺序
        let names = groups.map(\.providerName)
        XCTAssertEqual(names.count, Set(names).count)
        XCTAssertEqual("GLM Coding Plan", groups[0].providerName)
        XCTAssertEqual(["glm-coding-plan/glm-5.3", "glm-coding-plan/glm-5.3-flash"], groups[0].models.map(\.ref))
        let perms = try XCTUnwrap(BotManage.permissions(real))
        XCTAssertEqual(["read-only", "workspace-write", "danger-full-access"], perms.options.map(\.value))
        XCTAssertEqual("danger-full-access", perms.defaultPreset)
        XCTAssertEqual([], BotManage.privateArchives(real))
        XCTAssertEqual(real.array("bots")?.count, BotManage.botNames(real).count)
        XCTAssertNotNil(BotManage.modelName(real, "glm-coding-plan/glm-5.3"))
        XCTAssertEqual("other/x", BotManage.modelName(real, "other/x"))
    }

    func testEffortsFixtures() throws {
        let e = BotManage.efforts(try TestFixtures.dsbotValue("efforts.json"))
        XCTAssertEqual(["low", "high", "max"], e.efforts.map(\.id))
        XCTAssertEqual("High", e.efforts[1].name)
        XCTAssertNil(e.defaultEffort)
        XCTAssertTrue(BotManage.efforts(try TestFixtures.dsbotValue("efforts-empty.json")).efforts.isEmpty)
        // 畸形：缺 id 跳过、name 缺省为 id、非对象应答为空
        let odd = BotManage.efforts(Json.parse(#"{"efforts":[{"name":"x"},{"id":"low"},3],"defaultEffort":"low"}"#))
        XCTAssertEqual(["low"], odd.efforts.map(\.name))
        XCTAssertEqual("low", odd.defaultEffort)
        XCTAssertTrue(BotManage.efforts(.null).efforts.isEmpty)
    }

    func testEngineChangeNeedsConfirm() {
        XCTAssertEqual("model", BotManage.engineOf("dsh-opencode-go/deepseek-v4.1-flash"))
        XCTAssertEqual("local-claude-code", BotManage.engineOf("local-claude-code/default"))
        XCTAssertNil(BotManage.engineOf(nil))
        XCTAssertTrue(BotManage.needsEngineConfirm(current: "dsh/a", next: "local-codex-cli/default"))
        XCTAssertTrue(BotManage.needsEngineConfirm(current: "local-claude-code/default", next: "local-codex-cli/default"))
        XCTAssertTrue(BotManage.needsEngineConfirm(current: "local-claude-code/default", next: "glm/glm-5"))
        XCTAssertFalse(BotManage.needsEngineConfirm(current: "dsh/a", next: "glm/b"))
        XCTAssertFalse(BotManage.needsEngineConfirm(current: nil, next: "glm/b"))
        XCTAssertEqual("model", BotManage.engineOf("a"))
    }

    func testNameRules() {
        let team = ["b1": "Alice", "b2": " Bob "]
        XCTAssertEqual(BotManage.NameProblem.empty, BotManage.nameProblem("   ", others: team))
        XCTAssertEqual(BotManage.NameProblem.badChar, BotManage.nameProblem("a@b", others: team))
        XCTAssertEqual(BotManage.NameProblem.badChar, BotManage.nameProblem("a`b", others: team))
        XCTAssertEqual(BotManage.NameProblem.badChar, BotManage.nameProblem("a\nb", others: team))
        XCTAssertEqual(BotManage.NameProblem.callsAll, BotManage.nameProblem("Everyone", others: team))
        XCTAssertEqual(BotManage.NameProblem.callsAll, BotManage.nameProblem("所有人", others: team))
        XCTAssertEqual(BotManage.NameProblem.userWord, BotManage.nameProblem(" YOU ", others: team))
        XCTAssertEqual(BotManage.NameProblem.taken, BotManage.nameProblem("alice", others: team))
        XCTAssertEqual(BotManage.NameProblem.taken, BotManage.nameProblem("bob", others: team))
        // 改名时与自己同名不算重名
        XCTAssertNil(BotManage.nameProblem("ALICE", others: team, selfId: "b1"))
        XCTAssertNil(BotManage.nameProblem("Carol", others: team))
        // 40 字截断后再比较（与服务端一致；按 UTF-16 单元，代理对不切开）
        XCTAssertNil(BotManage.nameProblem(String(repeating: "x", count: 60), others: team))
        XCTAssertEqual(BotManage.NameProblem.badChar, BotManage.nameProblem(String(repeating: "😀", count: 19) + "@", others: team))
        XCTAssertNil(BotManage.nameProblem(String(repeating: "😀", count: 21), others: team))
        for p in [BotManage.NameProblem.empty, .badChar, .callsAll, .userWord, .taken] {
            XCTAssertFalse(BotManage.nameProblemText(p).isEmpty)
        }
    }

    func testVisibilityRules() throws {
        let state = try obj(
            #"""
            {"mainBotIds":["m1","m2"],
              "bots":[{"id":"m1","name":"A"},{"id":"m2","name":"B"},
                {"id":"g","name":"G","workDir":"/w/g"},
                {"id":"solo","name":"S","workDir":"/w/s","pinned":true,"hidden":true,"effort":"high","permission":"read-only","avatar":{"shape":"star","image":"data:image/png;base64,AA"}},
                {"id":"nofolder","name":"N"},
                {"id":"priv","name":"P","private":true,"workDir":"/w/p"}],
              "rooms":[{"id":"r","members":["g","m2"]}],
              "privateArchives":[{"id":"old","name":"旧私有","workDir":"/w/old"},{"name":"缺 id"}]}
            """#
        )
        func p(_ id: String) throws -> BotManage.Profile { try XCTUnwrap(BotManage.profileOf(state, id)) }
        // 第二个 Main Bot：可取消 Main、可置顶不可隐藏、不可删除
        let m2 = try p("m2")
        XCTAssertTrue(BotManage.canToggleMain(m2))
        XCTAssertTrue(BotManage.canPin(m2))
        XCTAssertFalse(BotManage.canHide(m2))
        XCTAssertFalse(BotManage.canDelete(m2))
        // 在群里：私有禁用并说明
        let g = try p("g")
        XCTAssertFalse(BotManage.canTogglePrivate(g))
        XCTAssertFalse(BotManage.privateHint(g).isEmpty)
        // 没有自己的文件夹：私有禁用
        XCTAssertFalse(BotManage.canTogglePrivate(try p("nofolder")))
        // 满足条件：可设私有
        let solo = try p("solo")
        XCTAssertTrue(BotManage.canTogglePrivate(solo))
        XCTAssertTrue(solo.pinned && solo.hidden && solo.hasPhoto)
        XCTAssertEqual("high", solo.effort)
        XCTAssertEqual("read-only", solo.permission)
        XCTAssertTrue(BotManage.canHide(solo) && BotManage.canDelete(solo) && BotManage.canDuplicate(solo))
        // 私有 Bot：可关闭私有、不能设 Main、不能复制
        let priv = try p("priv")
        XCTAssertTrue(BotManage.canTogglePrivate(priv))
        XCTAssertFalse(BotManage.canToggleMain(priv))
        XCTAssertFalse(BotManage.canDuplicate(priv))
        XCTAssertEqual([BotManage.PrivateArchive(id: "old", name: "旧私有", workDir: "/w/old")], BotManage.privateArchives(state))
        XCTAssertNil(BotManage.permissions(state))
        XCTAssertTrue(BotManage.models(state).isEmpty)
        // 照片头像的引用形态（imageRef）同样算已设照片
        let refState = try obj(#"{"bots":[{"id":"r","avatar":{"imageRef":"x"}}]}"#)
        XCTAssertTrue(try BotManage.profileOf(refState, "r")!.hasPhoto)
    }

    func testBotRequestBodies() {
        let r = BotManage.Requests.self
        XCTAssertEqual(
            #"{"name":"Bob","role":"研究","instructions":"写\"周报\"","model":"glm/x","effort":"high","color":"blue","avatar":{"shape":"star"}}"#,
            r.createBot(name: " Bob ", role: " 研究 ", instructions: "写\"周报\"", model: "glm/x", effort: "high", color: "blue", shape: "star")
        )
        // 只有名称：其余缺省不发；没选模型时不发 effort
        XCTAssertEqual(#"{"name":"Bob"}"#, r.createBot(name: "Bob", role: "", instructions: " ", model: nil, effort: "high", color: nil, shape: nil))
        XCTAssertEqual(#"{"id":"b1","role":"研究"}"#, r.updateText("b1", "role", "研究"))
        XCTAssertEqual(#"{"id":"b1","effort":null}"#, r.updateText("b1", "effort", nil))
        XCTAssertEqual(#"{"id":"b1","private":true}"#, r.updateBool("b1", "private", true))
        XCTAssertEqual(#"{"id":"b1","model":"local-codex-cli/default","changeEngine":true}"#, r.updateModel("b1", "local-codex-cli/default", changeEngine: true))
        XCTAssertEqual(#"{"id":"b1","model":"glm/x"}"#, r.updateModel("b1", "glm/x", changeEngine: false))
        XCTAssertEqual(#"{"id":"b1","avatar":{"shape":"moon"}}"#, r.updateShape("b1", "moon"))
        XCTAssertEqual(#"{"id":"b1"}"#, r.idOnly("b1"))
        XCTAssertEqual(#"{"id":"b1","main":false}"#, r.setMain("b1", false))
        XCTAssertEqual(#"{"id":"b1","pinned":true}"#, r.setFlag("b1", "pinned", true))
        XCTAssertEqual(#"{"ref":"glm/x"}"#, r.efforts("glm/x"))
        // 每个请求体都是合法 JSON
        for body in [
            r.createBot(name: "a\nb", role: "", instructions: "", model: nil, effort: nil, color: nil, shape: nil),
            r.updateText("b", "instructions", "多行\n文本\t制表"),
        ] {
            XCTAssertNotNil(Json.parse(body))
        }
    }

    func testErrorTextPrefersServerMessage() {
        // 上游拒绝（普通 Error → bot/refused）显示具体原因
        XCTAssertEqual("Name Bob is not available", BotManage.errorText(code: "bot/refused", message: "Name Bob is not available"))
        XCTAssertEqual("团队当前只读（另一处正在使用）", BotManage.errorText(code: "bot/read-only", message: ""))
        // 内部异常原文不给用户看
        XCTAssertEqual("服务端出错，请稍后重试", BotManage.errorText(code: "bot/internal", message: "TypeError: x is undefined"))
        let texts = ["bot/read-only", "bot/not-found", "bot/stale", "bot/refused", "bot/internal"].map { BotManage.errorText(code: $0, message: nil) }
            + [BotManage.errorText(code: nil, message: nil)]
        XCTAssertEqual(texts.count, Set(texts).count)
    }

    func testPalette() {
        XCTAssertEqual(20, BotManage.shapes.count)
        XCTAssertEqual(12, BotManage.colors.count)
        XCTAssertEqual(0x4D6BFE, BotManage.colorRgb("deepseek"))
        XCTAssertEqual(0x8A8F98, BotManage.colorRgb("unknown"))
        // 每种形象都有专门标签（不回落到原始名）
        for s in BotManage.shapes {
            XCTAssertNotEqual(s, BotManage.shapeLabel(s), s)
        }
        XCTAssertEqual("custom", BotManage.shapeLabel("custom"))
        XCTAssertEqual("默认", BotManage.shapeLabel(nil))
    }

    // MARK: - GroupManage

    func testRoomDecodeAndCandidates() throws {
        let real = try XCTUnwrap(TestFixtures.dsbotValue("state-full.json").objectValue)
        let rooms = real.array("rooms") ?? []
        XCTAssertGreaterThanOrEqual(rooms.count, 1)
        let room = try XCTUnwrap(GroupManage.roomOf(real, rooms[0].objectValue?.string("id") ?? ""))
        XCTAssertGreaterThanOrEqual(room.members.count, 2)
        // 候选：全部非私有 Bot；搜索按名称不区分大小写
        let all = GroupManage.candidates(real, query: "")
        XCTAssertEqual(GroupManage.bots(real).filter { !$0.isPrivate }.count, all.count)
        let bots = GroupManage.bots(real)
        let someName = try XCTUnwrap(bots.first?.name)
        let hit = GroupManage.candidates(real, query: someName.lowercased())
        XCTAssertTrue(hit.allSatisfy { $0.name.lowercased().contains(someName.lowercased()) })
        XCTAssertNil(GroupManage.roomOf(real, "nope"))
        XCTAssertNil(GroupManage.roomOf(nil, "r"))
        XCTAssertEqual([], GroupManage.candidates(nil, query: ""))
    }

    func testMemberAndNoticeProblems() {
        XCTAssertEqual(GroupManage.Problem.tooFew, GroupManage.memberProblem(["a"], admin: nil))
        XCTAssertEqual(GroupManage.Problem.tooFew, GroupManage.memberProblem([], admin: nil))
        XCTAssertEqual(GroupManage.Problem.tooMany, GroupManage.memberProblem((1...13).map(String.init), admin: "1"))
        XCTAssertEqual(GroupManage.Problem.adminNotMember, GroupManage.memberProblem(["a", "b"], admin: "c"))
        XCTAssertNil(GroupManage.memberProblem(["a", "b", "a"], admin: "a"))
        XCTAssertNil(GroupManage.memberProblem(["a", "b"], admin: nil))
        XCTAssertEqual(GroupManage.Problem.noticeTooLong, GroupManage.noticeProblem(String(repeating: "字", count: 2001)))
        XCTAssertNil(GroupManage.noticeProblem(String(repeating: "字", count: 2000)))
        XCTAssertNil(GroupManage.noticeProblem("  " + String(repeating: "字", count: 2000) + "  "))
        // 纯 emoji（1 字素 = 2 UTF-16 单元）：2001 个 emoji 超长、1000 个不超
        XCTAssertEqual(GroupManage.Problem.noticeTooLong, GroupManage.noticeProblem(String(repeating: "😀", count: 1001)))
        XCTAssertNil(GroupManage.noticeProblem(String(repeating: "😀", count: 1000)))
        for p in [GroupManage.Problem.tooFew, .tooMany, .adminNotMember, .noticeTooLong] {
            XCTAssertFalse(GroupManage.problemText(p).isEmpty)
        }
    }

    func testShownModeMatchesWeb() {
        let bots = [GroupManage.Candidate(id: "a", name: "A", isMain: true, isPrivate: false), GroupManage.Candidate(id: "b", name: "B", isMain: false, isPrivate: false)]
        func room(admin: String?, mode: String = "admin") -> GroupManage.Room {
            GroupManage.Room(id: "r", name: "R", named: true, members: ["a", "b"], admin: admin, mode: mode, notice: "", permission: nil, workDir: nil, pinned: false, hidden: false)
        }
        XCTAssertEqual("admin", GroupManage.shownMode(room(admin: "a"), bots))
        // 管理员为无、已删除或模式为 everyone：一律全员轮流
        XCTAssertEqual("everyone", GroupManage.shownMode(room(admin: nil), bots))
        XCTAssertEqual("everyone", GroupManage.shownMode(room(admin: "gone"), bots))
        XCTAssertEqual("everyone", GroupManage.shownMode(room(admin: "a", mode: "everyone"), bots))
        XCTAssertEqual("全员轮流", GroupManage.modeLabel("everyone"))
        XCTAssertEqual("管理员优先", GroupManage.modeLabel("admin"))
        XCTAssertFalse(GroupManage.modeHint("admin").isEmpty)
    }

    func testRoomRequestBodies() {
        let r = GroupManage.Requests.self
        XCTAssertEqual(
            #"{"members":["a","b","c"],"admin":"a","greet":true,"name":"发布组"}"#,
            r.createRoom(admin: "a", others: ["b", "c", "a"], name: " 发布组 ")
        )
        XCTAssertEqual(#"{"members":["a"],"admin":"a","greet":true}"#, r.createRoom(admin: "a", others: [], name: " "))
        XCTAssertEqual(#"{"id":"r1","name":"新名"}"#, r.name("r1", " 新名 "))
        XCTAssertEqual(#"{"id":"r1","notice":"公告"}"#, r.notice("r1", " 公告 "))
        // 成员全量去重后提交（与上游一致）
        XCTAssertEqual(#"{"id":"r1","members":["a","b"]}"#, r.members("r1", ["a", "b", "a"]))
        XCTAssertEqual(#"{"id":"r1","admin":null}"#, r.admin("r1", nil))
        XCTAssertEqual(#"{"id":"r1","admin":"b"}"#, r.admin("r1", "b"))
        XCTAssertEqual(#"{"id":"r1","mode":"everyone"}"#, r.mode("r1", "everyone"))
        XCTAssertEqual(#"{"id":"r1","permission":null}"#, r.permission("r1", nil))
        XCTAssertEqual(#"{"id":"r1","permission":"read-only"}"#, r.permission("r1", "read-only"))
        XCTAssertEqual(#"{"id":"r1"}"#, r.delete("r1"))
        XCTAssertEqual("room-9", GroupManage.createdId(Json.parse(#"{"id":"room-9"}"#)))
        XCTAssertNil(GroupManage.createdId(Json.parse("{}")))
    }
}
