import XCTest
@testable import DshCore

/// macos-prefs-appearance：TeamPrefs（真实 state 的 prefs 解码与缺省、主题配色逐值、
/// 高级项校验与请求体字面值），与 Kotlin TeamPrefsTest 同语义（state-full 夹具共享）。
final class TeamPrefsTests: XCTestCase {
    private func obj(_ t: String) throws -> JsonObject {
        try XCTUnwrap(Json.parse(t)?.objectValue)
    }

    private var real: JsonObject {
        let parsed = try! TestFixtures.dsbotJson("state-full.json")
        return parsed.objectValue!["value"]!.objectValue!
    }

    override func setUp() {
        super.setUp()
        I18n.source = nil
        I18n.lang = .zh
    }

    override func tearDown() {
        I18n.source = nil
        I18n.lang = .zh
        super.tearDown()
    }

    func testRealPrefs() throws {
        // 实测：{theme:"paper", width:90, defaultBotModel}；其余（含高级项）取缺省
        let p = try XCTUnwrap(TeamPrefs.decode(real))
        XCTAssertEqual("paper", p.theme)
        XCTAssertNil(p.accent)
        XCTAssertEqual("bubble", p.layout)
        XCTAssertEqual("normal", p.motion)
        XCTAssertTrue(p.enterToSend)
        XCTAssertEqual("dsh-opencode-go/deepseek-v4.1-flash", p.defaultBotModel)
        XCTAssertFalse(p.flat || p.quiet)
        XCTAssertTrue(p.memoryAutoRecall)
        XCTAssertEqual(TeamPrefs.defaultMemoryLimits, p.memoryLimits)
        XCTAssertEqual(12_000, p.memoryLimits.of(.group))
        XCTAssertEqual(8_000, p.memoryLimits.of(.bot))
        XCTAssertEqual(4_000, p.memoryLimits.of(.team))
        XCTAssertEqual(5, p.backgroundAfterSec)
        XCTAssertFalse(p.hasCustomAdvanced)
    }

    func testDefaultsAndOddValues() throws {
        XCTAssertNil(TeamPrefs.decode(nil))
        XCTAssertEqual(TeamPrefs.defaults, TeamPrefs.decode(try obj("{}")))
        let p = try XCTUnwrap(TeamPrefs.decode(try obj(#"{"prefs":{"theme":"aurora-x","accent":"red","layout":"flat","motion":"quiet","enterToSend":false}}"#)))
        XCTAssertEqual("aurora-x", p.theme) // 未知主题标识原样保留
        XCTAssertNil(p.accent) // 非 #rrggbb 视为主题默认
        XCTAssertTrue(p.flat && p.quiet)
        XCTAssertFalse(p.enterToSend)
        XCTAssertEqual("normal", try XCTUnwrap(TeamPrefs.decode(try obj(#"{"prefs":{"motion":"wild","layout":"grid"}}"#))).motion)
    }

    func testPalettes() {
        var paper = TeamPrefs.defaults
        paper.theme = "paper"
        XCTAssertEqual(0xFAF9F5, TeamPrefs.palette(paper, dark: false).bg)
        XCTAssertEqual(0x1F1E1B, TeamPrefs.palette(paper, dark: true).bg)
        XCTAssertEqual(0xD97757, TeamPrefs.palette(paper, dark: false).accent)
        // 未知主题回退 deepseek
        var nope = TeamPrefs.defaults
        nope.theme = "nope"
        XCTAssertEqual(0x4D6BFE, TeamPrefs.palette(nope, dark: false).accent)
        // 强调色：浅色用首色，深色映射为网页端 darkAccent 的第二色；自定义颜色两种明暗原样
        var rose = paper
        rose.accent = "#EC2F6B"
        XCTAssertEqual(0xEC2F6B, TeamPrefs.palette(rose, dark: false).accent)
        XCTAssertEqual(0xFF5A7A, TeamPrefs.palette(rose, dark: true).accent)
        var custom = paper
        custom.accent = "#123456"
        XCTAssertEqual(0x123456, TeamPrefs.palette(custom, dark: true).accent)
        XCTAssertEqual(["deepseek", "mono", "paper", "moonlight", "fei"], TeamPrefs.themeIds)
        XCTAssertEqual("Moonlight", TeamPrefs.themeLabel("moonlight"))
        XCTAssertEqual("x", TeamPrefs.themeLabel("x"))
        // 深色映射与网页端 darkAccent 一样严格相等：取色器的小写值算自定义色，深色下原样
        var lower = paper
        lower.accent = "#4d6bfe"
        XCTAssertEqual(0x4D6BFE, TeamPrefs.palette(lower, dark: true).accent)
        var upper = paper
        upper.accent = "#4D6BFE"
        XCTAssertEqual(0x6A84FF, TeamPrefs.palette(upper, dark: true).accent)
    }

    func testEveryThemeMatchesWeb() {
        func pal(_ h: [Int]) -> TeamPrefs.Palette {
            TeamPrefs.Palette(bg: h[0], bubble: h[1], card: h[2], text: h[3], user: h[4], userText: h[5], accent: h[6])
        }
        let expected: [String: (TeamPrefs.Palette, TeamPrefs.Palette)] = [
            "deepseek": (pal([0xfcfcfc, 0xeeeeee, 0xffffff, 0x141414, 0x070707, 0xfcfcfc, 0x4d6bfe]),
                         pal([0x141414, 0x262626, 0x1f1f1f, 0xf2f2f2, 0xf2f2f2, 0x141414, 0x5b7bff])),
            "mono": (pal([0xffffff, 0xf0f0f0, 0xffffff, 0x0d0d0d, 0x0d0d0d, 0xffffff, 0x0d0d0d]),
                     pal([0x0f0f0f, 0x242424, 0x1c1c1c, 0xf4f4f4, 0xf4f4f4, 0x0f0f0f, 0xf4f4f4])),
            "paper": (pal([0xfaf9f5, 0xebe7dc, 0xffffff, 0x1f1e1b, 0x2b2a26, 0xfaf9f5, 0xd97757]),
                      pal([0x1f1e1b, 0x34322d, 0x2a2925, 0xf3f0e8, 0xf3f0e8, 0x1f1e1b, 0xe08a6d])),
            "moonlight": (pal([0xf7f9fc, 0xe5ebf5, 0xffffff, 0x121826, 0x1e3a8a, 0xffffff, 0x1e86ff]),
                          pal([0x0b1020, 0x1a2340, 0x141c33, 0xe8edf7, 0x3b6fd8, 0xffffff, 0x4f9dff])),
            "fei": (pal([0xfaf6ee, 0xefe8db, 0xfdfbf7, 0x211f1b, 0xe2eeec, 0x163f46, 0x1e8294]),
                    pal([0x1d1c19, 0x2d2b26, 0x27251f, 0xf2ede3, 0x1f4a51, 0xe6f1f0, 0x3fa9ba])),
        ]
        for (id, modes) in expected {
            var p = TeamPrefs.defaults
            p.theme = id
            XCTAssertEqual(modes.0, TeamPrefs.palette(p, dark: false), "\(id) light")
            XCTAssertEqual(modes.1, TeamPrefs.palette(p, dark: true), "\(id) dark")
        }
        // ACCENT_INKS 的首色与深色第二色
        XCTAssertEqual(["#4D6BFE|#6A84FF", "#141416|#F1F2F4", "#2D2D2D|#D6D6DA", "#EC2F6B|#FF5A7A", "#0AA8D6|#2EE6E0", "#FF6900|#FF8A2E", "#082DFF|#5C78FF"],
                       TeamPrefs.accents.map { "\($0.light)|\($0.dark)" })
    }

    func testAccentInkFollowsWeb() {
        XCTAssertEqual(TeamPrefs.darkInk, TeamPrefs.inkOnAccent(0xD97757)) // Paper 默认：白字对比度只有约 3:1
        XCTAssertEqual(TeamPrefs.darkInk, TeamPrefs.inkOnAccent(0x0AA8D6))
        XCTAssertEqual(TeamPrefs.darkInk, TeamPrefs.inkOnAccent(0xF1F2F4))
        XCTAssertEqual(0xFFFFFF, TeamPrefs.inkOnAccent(0x4D6BFE))
        XCTAssertEqual(0xFFFFFF, TeamPrefs.inkOnAccent(0x141416))
    }

    func testAccentNames() {
        XCTAssertEqual("rose", TeamPrefs.presetAccent("#EC2F6B"))
        XCTAssertNil(TeamPrefs.presetAccent("#ec2f6b")) // 自定义（严格相等）
        XCTAssertNil(TeamPrefs.presetAccent(nil))
        XCTAssertEqual("玫红", TeamPrefs.accentLabel("rose"))
        XCTAssertEqual("安静", TeamPrefs.motionLabel("quiet"))
        XCTAssertEqual("平铺", TeamPrefs.layoutLabel("flat"))
        XCTAssertEqual("气泡", TeamPrefs.layoutLabel("bubble"))
    }

    func testRequestBodies() {
        XCTAssertEqual(#"{"theme":"moonlight"}"#, TeamPrefs.Requests.theme("moonlight"))
        XCTAssertEqual(##"{"accent":"#EC2F6B"}"##, TeamPrefs.Requests.accent("#EC2F6B"))
        XCTAssertEqual(#"{"accent":null}"#, TeamPrefs.Requests.accent(nil))
        XCTAssertEqual(#"{"layout":"flat"}"#, TeamPrefs.Requests.layout("flat"))
        XCTAssertEqual(#"{"motion":"quiet"}"#, TeamPrefs.Requests.motion("quiet"))
        XCTAssertEqual(#"{"enterToSend":false}"#, TeamPrefs.Requests.enterToSend(false))
        XCTAssertEqual(#"{"defaultBotModel":null}"#, TeamPrefs.Requests.defaultBotModel(nil))
        XCTAssertEqual(#"{"defaultBotModel":"glm/x"}"#, TeamPrefs.Requests.defaultBotModel("glm/x"))
        XCTAssertEqual(#"{"memoryAutoRecall":false}"#, TeamPrefs.Requests.memoryAutoRecall(false))
        XCTAssertEqual(#"{"memoryAutoRecall":true}"#, TeamPrefs.Requests.memoryAutoRecall(true))
        XCTAssertEqual(#"{"memoryLimits":{"group":16000}}"#, TeamPrefs.Requests.memoryLimit(.group, 16_000))
        XCTAssertEqual(#"{"memoryLimits":{"bot":1000}}"#, TeamPrefs.Requests.memoryLimit(.bot, 1_000))
        XCTAssertEqual(#"{"memoryLimits":{"team":200000}}"#, TeamPrefs.Requests.memoryLimit(.team, 200_000))
        XCTAssertEqual(#"{"backgroundAfterSec":0}"#, TeamPrefs.Requests.backgroundAfterSec(0))
        XCTAssertEqual(#"{"backgroundAfterSec":15}"#, TeamPrefs.Requests.backgroundAfterSec(15))
        XCTAssertEqual(#"{"backgroundAfterSec":600}"#, TeamPrefs.Requests.backgroundAfterSec(600))
        XCTAssertEqual(#"{"backgroundAfterSec":null}"#, TeamPrefs.Requests.backgroundAfterSec(nil))
        XCTAssertEqual(#"{"memoryAutoRecall":true,"memoryLimits":null,"backgroundAfterSec":null}"#, TeamPrefs.Requests.resetAdvanced())
        // 越界构造由 precondition 拦截（Swift trap 不可在测试捕获；Kotlin 对应 require 的
        // IllegalArgumentException 断言）。UI 侧已前置 parseMemoryLimit/parseBackgroundAfterSec 校验。
    }

    func testAdvancedDecodeAndDegrade() throws {
        let custom = try XCTUnwrap(TeamPrefs.decode(try obj(#"{"prefs":{"memoryAutoRecall":false,"memoryLimits":{"group":16000,"bot":1000,"team":200000},"backgroundAfterSec":0}}"#)))
        XCTAssertFalse(custom.memoryAutoRecall)
        XCTAssertEqual(TeamPrefs.MemoryLimits(group: 16_000, bot: 1_000, team: 200_000), custom.memoryLimits)
        XCTAssertFalse(custom.memoryLimits.isDefault)
        XCTAssertEqual(0, custom.backgroundAfterSec)
        XCTAssertTrue(custom.hasCustomAdvanced)

        // 单项自定义也触发 hasCustomAdvanced，科学计数法/整值浮点按整数解析
        let singleLimit = try XCTUnwrap(TeamPrefs.decode(try obj(#"{"prefs":{"memoryLimits":{"bot":1e4}}}"#)))
        XCTAssertTrue(singleLimit.memoryAutoRecall)
        XCTAssertEqual(TeamPrefs.MemoryLimits(group: 12_000, bot: 10_000, team: 4_000), singleLimit.memoryLimits)
        XCTAssertEqual(5, singleLimit.backgroundAfterSec)
        XCTAssertTrue(singleLimit.hasCustomAdvanced)

        let maxBg = try XCTUnwrap(TeamPrefs.decode(try obj(#"{"prefs":{"backgroundAfterSec":600}}"#)))
        XCTAssertEqual(600, maxBg.backgroundAfterSec)
        XCTAssertTrue(maxBg.hasCustomAdvanced)

        let recallOnly = try XCTUnwrap(TeamPrefs.decode(try obj(#"{"prefs":{"memoryAutoRecall":false}}"#)))
        XCTAssertFalse(recallOnly.memoryAutoRecall)
        XCTAssertTrue(recallOnly.hasCustomAdvanced)

        // 越界、小数、错误类型均降级为默认值且不崩溃
        let bad = try XCTUnwrap(TeamPrefs.decode(try obj(#"{"prefs":{"memoryAutoRecall":"false","memoryLimits":{"group":999,"bot":200001,"team":4000.5},"backgroundAfterSec":601}}"#)))
        XCTAssertTrue(bad.memoryAutoRecall)
        XCTAssertEqual(TeamPrefs.defaultMemoryLimits, bad.memoryLimits)
        XCTAssertEqual(5, bad.backgroundAfterSec)
        XCTAssertFalse(bad.hasCustomAdvanced)

        let bad2 = try XCTUnwrap(TeamPrefs.decode(try obj(#"{"prefs":{"memoryLimits":"not-an-object","backgroundAfterSec":-1}}"#)))
        XCTAssertEqual(TeamPrefs.defaultMemoryLimits, bad2.memoryLimits)
        XCTAssertEqual(5, bad2.backgroundAfterSec)

        let badDecimal = try XCTUnwrap(TeamPrefs.decode(try obj(#"{"prefs":{"backgroundAfterSec":1.5}}"#)))
        XCTAssertEqual(5, badDecimal.backgroundAfterSec)
    }

    func testAdvancedNumberValidationAndLabels() throws {
        guard case .valid(let v1) = TeamPrefs.parseMemoryLimit("1000") else { return XCTFail() }
        XCTAssertEqual(1_000, v1)
        guard case .valid(let v2) = TeamPrefs.parseMemoryLimit(" 16000 ") else { return XCTFail() }
        XCTAssertEqual(16_000, v2)
        guard case .valid(let v3) = TeamPrefs.parseMemoryLimit("200000") else { return XCTFail() }
        XCTAssertEqual(200_000, v3)
        for bad in ["", "   ", "0", "999", "200001", "-1000", "+1000", "12000.5", "12000.0", "1e4", "abc", "999999999999"] {
            if case .valid = TeamPrefs.parseMemoryLimit(bad) { XCTFail("memoryLimit should reject '\(bad)'") }
        }

        guard case .valid(let b0) = TeamPrefs.parseBackgroundAfterSec("0") else { return XCTFail() }
        XCTAssertEqual(0, b0)
        guard case .valid(let b1) = TeamPrefs.parseBackgroundAfterSec(" 15 ") else { return XCTFail() }
        XCTAssertEqual(15, b1)
        guard case .valid(let b2) = TeamPrefs.parseBackgroundAfterSec("600") else { return XCTFail() }
        XCTAssertEqual(600, b2)
        for bad in ["", "   ", "-1", "601", "+5", "1.5", "5.0", "1e2", "abc", "999999999999"] {
            if case .valid = TeamPrefs.parseBackgroundAfterSec(bad) { XCTFail("backgroundAfterSec should reject '\(bad)'") }
        }

        XCTAssertEqual("群记忆容量", TeamPrefs.memoryScopeLabel(.group))
        XCTAssertEqual("Bot 记忆容量", TeamPrefs.memoryScopeLabel(.bot))
        XCTAssertEqual("团队记忆容量", TeamPrefs.memoryScopeLabel(.team))
        if case .invalid(let msg) = TeamPrefs.parseMemoryLimit("500") {
            XCTAssertTrue(msg.contains("1000"))
        } else { XCTFail() }
        if case .invalid(let msg) = TeamPrefs.parseBackgroundAfterSec("601") {
            XCTAssertTrue(msg.contains("600"))
        } else { XCTFail() }

        I18n.lang = .en
        XCTAssertEqual("Group memory size", TeamPrefs.memoryScopeLabel(.group))
        XCTAssertEqual("Bot memory size", TeamPrefs.memoryScopeLabel(.bot))
        XCTAssertEqual("Team memory size", TeamPrefs.memoryScopeLabel(.team))
        if case .invalid(let msg) = TeamPrefs.parseMemoryLimit("500") {
            XCTAssertTrue(msg.contains("200000"))
        } else { XCTFail() }
        if case .invalid(let msg) = TeamPrefs.parseBackgroundAfterSec("601") {
            XCTAssertTrue(msg.contains("600"))
        } else { XCTFail() }
    }
}
