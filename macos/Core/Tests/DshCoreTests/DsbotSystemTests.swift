import XCTest
@testable import DshCore

/// macos-system-about：DsbotSystem（更新视图解码/行状态机/基准/星数/诊断报告/请求体），
/// 与 Kotlin DsbotSystemTest 同语义（update-check.json 夹具共享；surface 按 macOS 平台为 macos）。
final class DsbotSystemTests: XCTestCase {
    private let zone = TimeZone(identifier: "Asia/Shanghai")!
    private let now: Int64 = 1_795_361_700_000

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

    private func parse(_ json: String) -> JsonValue {
        Json.parse(json)!
    }

    private func bot(phase: String = "idle", source: String = "registry", available: Bool = false, enabled: Bool = true, latest: String? = "0.3.10", checkedAt: Int64 = 1_795_361_700_000 - 30_000, installed: String? = nil, error: String? = nil, current: String = "0.3.10") -> DsbotSystem.BotUpdate {
        DsbotSystem.BotUpdate(current: current, latest: latest, source: source, notesUrl: nil, repoUrl: nil,
                              enabled: enabled, checkedAt: checkedAt, phase: phase, installed: installed, error: error, available: available)
    }

    private func dsh(current: String? = "0.2.2-rc.3", verified: String? = nil, kind: String = "npm", blockedBy: String? = nil, phase: String = "idle", available: Bool = false, installed: String? = nil, error: String? = nil) -> DsbotSystem.DshUpdate {
        DsbotSystem.DshUpdate(current: current, verified: verified, kind: kind, blockedBy: blockedBy,
                              phase: phase, installed: installed, error: error, available: available)
    }

    func testDecodesRealUpdateCheckFixture() throws {
        let value = try TestFixtures.dsbotJson("update-check.json").objectValue?["value"]
        let u = try XCTUnwrap(DsbotSystem.decodeUpdate(value))
        XCTAssertEqual("0.3.10", u.bot.current)
        XCTAssertEqual("registry", u.bot.source)
        XCTAssertEqual("https://github.com/Fei2411/DS-Bot", u.bot.repoUrl)
        XCTAssertEqual("https://github.com/Fei2411/DS-Bot/releases", u.bot.notesUrl)
        XCTAssertEqual(1_795_361_615_075, u.bot.checkedAt)
        XCTAssertFalse(u.bot.available)
        XCTAssertEqual("0.2.2-rc.3", u.dsh?.current)
        XCTAssertTrue(DsbotSystem.showsDsh(u.dsh))
        // 已测基准升到 0.4.7（macos-047-baseline）：0.3.10 夹具为不一致
        XCTAssertEqual(DsbotSystem.Baseline.mismatched, DsbotSystem.baseline(u))
        let previous = try XCTUnwrap(DsbotSystem.decodeUpdate(try TestFixtures.dsbotValue("update-check-043.json")))
        XCTAssertEqual("0.4.3", previous.bot.current)
        XCTAssertEqual(DsbotSystem.Baseline.mismatched, DsbotSystem.baseline(previous), "旧基准 0.4.3 现为不一致")
        let current = try XCTUnwrap(DsbotSystem.decodeUpdate(try TestFixtures.dsbotValue("update-check-047.json")))
        XCTAssertEqual("0.4.7", current.bot.current)
        XCTAssertEqual(DsbotSystem.Baseline.matched, DsbotSystem.baseline(current))
        XCTAssertFalse(DsbotSystem.installing(u))
    }

    func testDecodeDegradesMissingAndMalformedFields() throws {
        XCTAssertNil(DsbotSystem.decodeUpdate(parse("[]")))
        XCTAssertNil(DsbotSystem.decodeUpdate(nil))
        let u = try XCTUnwrap(DsbotSystem.decodeUpdate(parse(#"{"current":"0.3.10","repoUrl":"javascript:alert(1)","notesUrl":"","enabled":"yes","dsh":null}"#)))
        XCTAssertNil(u.bot.repoUrl, "非 http(s) 链接丢弃")
        XCTAssertNil(u.bot.notesUrl)
        XCTAssertTrue(u.bot.enabled, "enabled 只在明确 false 时为关闭")
        XCTAssertEqual("unknown", u.bot.source)
        XCTAssertEqual("idle", u.bot.phase)
        XCTAssertEqual(Int64(0), u.bot.checkedAt)
        XCTAssertNil(u.dsh)
        XCTAssertFalse(DsbotSystem.showsDsh(u.dsh))
        XCTAssertEqual(DsbotSystem.Baseline.unknown, DsbotSystem.baseline(u))
        XCTAssertEqual(DsbotSystem.Baseline.unknown, DsbotSystem.baseline(nil))
        // dsh 子视图缺 kind 时不当作 npm
        let noKind = try XCTUnwrap(DsbotSystem.decodeDsh(parse(#"{"current":"0.2.2","verified":"0.2.3","available":true}"#)))
        XCTAssertEqual("unknown", noKind.kind)
        XCTAssertEqual(DsbotSystem.Button.none, DsbotSystem.dshRow(noKind).button)
        XCTAssertFalse(DsbotSystem.isWebLink("intent://scan#Intent;scheme=zxing;end"))
        XCTAssertFalse(DsbotSystem.isWebLink("file:///etc/hosts"))
        XCTAssertTrue(DsbotSystem.isWebLink("https://github.com/Fei2411/DS-Bot"))
        XCTAssertNil(DsbotSystem.decodeDsh(parse("\"x\"")))
    }

    func testBaselineMismatchWhenEitherVersionDiffers() {
        let m1 = DsbotSystem.Update(bot: bot(current: "0.4.0"), dsh: dsh())
        XCTAssertEqual(DsbotSystem.Baseline.mismatched, DsbotSystem.baseline(m1))
        let m2 = DsbotSystem.Update(bot: bot(), dsh: dsh(current: "0.2.3"))
        XCTAssertEqual(DsbotSystem.Baseline.mismatched, DsbotSystem.baseline(m2))
        XCTAssertTrue(DsbotSystem.baselineText(.mismatched).contains("不一致"))
        XCTAssertTrue(DsbotSystem.baselineText(.matched).contains("一致"))
        XCTAssertTrue(DsbotSystem.baselineText(.unknown).contains("无法判断"))
    }

    func testBotRowStatesAndButtons() {
        func row(_ b: DsbotSystem.BotUpdate) -> DsbotSystem.Row {
            DsbotSystem.botRow(b, now: now, zone: zone)
        }
        XCTAssertEqual(DsbotSystem.Row(hint: "正在更新 DS-Bot…", button: .installing), row(bot(phase: "installing", available: true)))
        XCTAssertEqual(DsbotSystem.Row(hint: "重启 DSH 后开始使用 DS-Bot 0.3.11。", button: .none), row(bot(phase: "installed", installed: "0.3.11")))
        XCTAssertEqual("重启 DSH 后开始使用 DS-Bot 0.3.11。", row(bot(phase: "installed", latest: "0.3.11")).hint, "installed 缺失时用 latest")
        XCTAssertEqual(DsbotSystem.Row(hint: "DS-Bot 0.3.10 已安装。", button: .none), row(bot(phase: "updated", installed: "0.3.10")))
        XCTAssertEqual(DsbotSystem.Row(hint: "更新未完成：npm exited 1", button: .retry), row(bot(phase: "failed", available: true, error: "npm exited 1")))
        XCTAssertEqual(DsbotSystem.Button.check, row(bot(phase: "failed", available: false, error: "x")).button, "失败且已无可用更新时回到检查")
        XCTAssertEqual(DsbotSystem.Row(hint: "DS-Bot 0.3.11 可更新", button: .install), row(bot(available: true, latest: "0.3.11")))
        XCTAssertEqual(DsbotSystem.Row(hint: "随 DS Bot 桌面应用更新。", button: .none), row(bot(source: "app")))
        XCTAssertEqual(DsbotSystem.Row(hint: "更新检查已关闭。", button: .checkDisabled), row(bot(enabled: false)))
        XCTAssertEqual(DsbotSystem.Row(hint: "从本地目录安装，请在那里更新。", button: .check), row(bot(source: "path", latest: nil)))
        XCTAssertEqual(DsbotSystem.Row(hint: nil, button: .check), row(bot(checkedAt: 0)))
        XCTAssertEqual("此安装方式不提供更新。", row(bot(source: "tarball", latest: nil)).hint)
        XCTAssertEqual("已是最新 · 检查于 刚刚", row(bot()).hint)
        XCTAssertEqual("无法检查更新。 · 检查于 5 分钟前", row(bot(latest: nil, checkedAt: now - 5 * 60_000)).hint)
        // 服务端时钟略快：刚检查完仍显示「刚刚」
        XCTAssertEqual("已是最新 · 检查于 刚刚", row(bot(checkedAt: now + 4_000)).hint)
        XCTAssertEqual("刚刚", DsbotSystem.timeText(now + 90_000, now: now, zone: zone))
    }

    func testBotRowEnglish() {
        I18n.lang = .en
        XCTAssertEqual("Up to date · Checked just now", DsbotSystem.botRow(bot(), now: now, zone: zone).hint)
        XCTAssertEqual("DS Bot 0.3.11 is available", DsbotSystem.botRow(bot(available: true, latest: "0.3.11"), now: now, zone: zone).hint)
    }

    func testDshRowStatesAndButtons() {
        XCTAssertEqual(DsbotSystem.Row(hint: "版本 0.2.2-rc.3", button: .none), DsbotSystem.dshRow(dsh()))
        XCTAssertEqual(DsbotSystem.Row(hint: "DSH 0.2.3 可更新", button: .install),
                       DsbotSystem.dshRow(dsh(verified: "0.2.3", available: true)))
        XCTAssertEqual(DsbotSystem.Row(hint: "请先把 DS-Bot 更新到 0.3.12。", button: .none),
                       DsbotSystem.dshRow(dsh(verified: "0.2.3", blockedBy: "0.3.12", available: false)))
        XCTAssertEqual(DsbotSystem.Row(hint: "DSH 0.2.3 随桌面应用更新（当前 0.2.2-rc.3）", button: .none),
                       DsbotSystem.dshRow(dsh(verified: "0.2.3", kind: "app", available: true)))
        XCTAssertEqual(DsbotSystem.Row(hint: "正在更新 DSH…", button: .installing),
                       DsbotSystem.dshRow(dsh(verified: "0.2.3", phase: "installing")))
        XCTAssertEqual(DsbotSystem.Row(hint: "重启 DSH 后开始使用 DSH 0.2.3。", button: .none),
                       DsbotSystem.dshRow(dsh(verified: "0.2.3", phase: "installed", installed: "0.2.3")))
        XCTAssertEqual(DsbotSystem.Row(hint: "更新未完成：npm exited 1", button: .retry),
                       DsbotSystem.dshRow(dsh(verified: "0.2.3", phase: "failed", error: "npm exited 1")))
        // 已验证版本与当前相同（含 v 前缀与构建元数据）时不提供更新
        XCTAssertEqual(DsbotSystem.Button.none, DsbotSystem.dshRow(dsh(current: "0.2.3", verified: "v0.2.3+build", available: true)).button)
        XCTAssertEqual(DsbotSystem.Button.none, DsbotSystem.dshRow(dsh(verified: "0.2.3", available: false)).button)
        XCTAssertFalse(DsbotSystem.showsDsh(dsh(current: nil)))
        XCTAssertEqual(DsbotSystem.Row(hint: "版本 0.2.3", button: .none),
                       DsbotSystem.dshRow(dsh(current: "0.2.3", verified: "0.2.3", kind: "app")))
    }

    func testInstallingPollsWhileEitherInstalls() {
        XCTAssertTrue(DsbotSystem.installing(DsbotSystem.Update(bot: bot(phase: "installing"), dsh: nil)))
        XCTAssertTrue(DsbotSystem.installing(DsbotSystem.Update(bot: bot(), dsh: dsh(phase: "installing"))))
        XCTAssertFalse(DsbotSystem.installing(DsbotSystem.Update(bot: bot(phase: "installed"), dsh: dsh(phase: "failed"))))
        XCTAssertFalse(DsbotSystem.installing(nil))
        XCTAssertEqual(Int64(2_000), DsbotSystem.pollMs)
    }

    func testStarsDecodeAndCompactText() {
        XCTAssertEqual(1234, DsbotSystem.stars(parse("1234")))
        XCTAssertNil(DsbotSystem.stars(parse("null")))
        XCTAssertNil(DsbotSystem.stars(parse("-3")))
        XCTAssertNil(DsbotSystem.stars(parse("\"12\"")))
        XCTAssertEqual("987", DsbotSystem.starText(987))
        XCTAssertEqual("1234", DsbotSystem.starText(1234))
        XCTAssertEqual("1.2万", DsbotSystem.starText(12_345))
        XCTAssertEqual("3万", DsbotSystem.starText(30_000))
        I18n.lang = .en
        XCTAssertEqual("987", DsbotSystem.starText(987))
        XCTAssertEqual("1.2K", DsbotSystem.starText(1234))
        XCTAssertEqual("12K", DsbotSystem.starText(12_000))
        XCTAssertEqual("1.5M", DsbotSystem.starText(1_500_000))
    }

    func testDecodesDiagnosticsReportBody() throws {
        let json = """
        {"facts":{"botVersion":"0.3.10","dshVersion":"0.2.2-rc.3","os":"linux 6.6 x64","node":"v24.1.0","team":"3 Bots, 1 Main, 1 group chat","readOnly":"yes, another dsh holds the team"},
        "entries":[{"time":\(now - 30_000),"level":"error","source":"turn","text":"429 rate limited","bot":"Writer","where":"group chat","code":"rate_limit","status":429},
        {"time":\(now - 120_000),"level":"warn","source":"host","text":"update check failed"},
        {"level":"error","text":"no time"},{"time":1,"source":"host"}],
        "total":7,"markdown":"| | |","issuesUrl":"https://github.com/Fei2411/DS-Bot/issues/new"}
        """
        let r = try XCTUnwrap(DsbotSystem.decodeReport(parse(json)))
        XCTAssertEqual(7, r.total)
        XCTAssertEqual(2, r.entries.count, "缺 time 或 text 的条目丢弃")
        let first = r.entries[0]
        XCTAssertEqual("Writer", first.bot)
        XCTAssertEqual("rate_limit 429", DsbotSystem.codeTag(first))
        XCTAssertNil(DsbotSystem.codeTag(r.entries[1]))
        XCTAssertEqual("warn", r.entries[1].level)
        XCTAssertEqual("刚刚 · Writer · group chat · 模型调用", DsbotSystem.entryMeta(first, now: now, zone: zone))
        XCTAssertEqual("2 分钟前 · DS-Bot", DsbotSystem.entryMeta(r.entries[1], now: now, zone: zone))
        let facts = DsbotSystem.factLines(r.facts)
        XCTAssertEqual(["DS-Bot", "DSH", "系统", "Node", "团队", "只读"], facts.map(\.0))
        XCTAssertEqual("linux 6.6 x64", facts[2].1)
        XCTAssertEqual("浏览器", DsbotSystem.sourceLabel("browser"))
        // 已知失败码显示友好文案；未知码显示原文；其他来源始终原文
        XCTAssertEqual("429 rate limited", DsbotSystem.entrySummary(first), "rate_limit 不是上游已知码")
        XCTAssertEqual("对模型的请求过多", DsbotSystem.entrySummary(entry(first, code: "RATE_LIMIT")))
        XCTAssertEqual("update check failed", DsbotSystem.entrySummary(entry(r.entries[1], code: "RATE_LIMIT")))
        XCTAssertEqual("API key 被拒绝", DsbotSystem.entrySummary(entry(first, code: "AUTH", text: "")))
        XCTAssertEqual("TIMEOUT_X", DsbotSystem.entrySummary(entry(first, code: "TIMEOUT_X", text: "")))
        I18n.lang = .en
        XCTAssertEqual("The model took too long to answer", DsbotSystem.entrySummary(entry(first, code: "TIMEOUT")))
        I18n.lang = .zh
    }

    private func entry(_ e: DsbotSystem.Entry, code: String? = nil, text: String? = nil) -> DsbotSystem.Entry {
        DsbotSystem.Entry(time: e.time, level: e.level, source: e.source, text: text ?? e.text,
                          bot: e.bot, where_: e.where_, code: code ?? e.code, status: e.status)
    }

    func testDiagnosticsReportDegrades() throws {
        XCTAssertNil(DsbotSystem.decodeReport(parse("true")))
        let empty = try XCTUnwrap(DsbotSystem.decodeReport(parse("{}")))
        XCTAssertEqual(0, empty.total)
        XCTAssertTrue(empty.entries.isEmpty)
        XCTAssertTrue(DsbotSystem.factLines(empty.facts).isEmpty)
        let r = try XCTUnwrap(DsbotSystem.decodeReport(parse(#"{"entries":[{"time":1,"text":"a"}],"total":0}"#)))
        XCTAssertEqual(1, r.total)
        XCTAssertEqual("line 1\n    at x", DsbotSystem.logText(parse("\"line 1\\n    at x\"")))
        XCTAssertEqual("", DsbotSystem.logText(parse("\"\"")))
        XCTAssertNil(DsbotSystem.logText(parse("{}")))
    }

    func testRequestBodies() {
        XCTAssertEqual(#"{"fresh":true}"#, DsbotSystem.Requests.check(fresh: true))
        XCTAssertEqual(#"{"fresh":false}"#, DsbotSystem.Requests.check(fresh: false))
        XCTAssertEqual("{}", DsbotSystem.Requests.install())
        XCTAssertEqual("{}", DsbotSystem.Requests.dshInstall())
        XCTAssertEqual("{}", DsbotSystem.Requests.stars())
        XCTAssertEqual("{}", DsbotSystem.Requests.log())
        XCTAssertEqual("{}", DsbotSystem.Requests.clear())
        // macOS 端 surface=macos（Android 为 android）
        XCTAssertEqual(#"{"client":{"surface":"macos","language":"zh"}}"#, DsbotSystem.Requests.diagnostics(lang: .zh))
        XCTAssertEqual(#"{"client":{"surface":"macos","language":"en"}}"#, DsbotSystem.Requests.diagnostics(lang: .en))
        XCTAssertNotNil(Json.parse(DsbotSystem.Requests.diagnostics(lang: .en)))
        XCTAssertEqual(["repo-stars", "update-check"], DsbotSystem.slowEndpoints.sorted()) // Set 无序：两侧都 sorted
    }
}
