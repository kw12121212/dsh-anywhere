import XCTest
@testable import DshCore

/// macos-bot-browser：BotBrowser（state.browser 宿主能力与 live browserHolds 持有状态派生、
/// 控制按钮降级、browser-frame 解码与错误码映射、控制端点结果解码、请求体、PollController 时序），
/// 与 Kotlin 同语义同夹具。
final class BotBrowserTests: XCTestCase {
    override func setUp() {
        super.setUp()
        I18n.source = nil
        I18n.lang = .zh
    }

    private func obj(_ text: String) throws -> JsonObject {
        try XCTUnwrap(Json.parse(text)?.objectValue)
    }

    func testHostChannelAndHoldStates() throws {
        let state = try obj(
            #"""
            {"browser":true,"browserHolds":{
              "bot-handoff":{"by":"bot","reason":"login","note":"请登录供应商后台","callId":"call-1","sessionId":"s-1"},
              "bot-user":{"by":"user","reason":"takeover","note":"The user is controlling this browser."},
              "bot-stopped":{"by":"user","reason":"stopped","note":"The user is controlling this browser."}}}
            """#
        )
        XCTAssertEqual(true, BotBrowser.hostHasDesktopChannel(state))

        let using = BotBrowser.holdOf(state, "bot-free")
        XCTAssertEqual(.botUsing, using.state)
        XCTAssertNil(using.note)

        let handoff = BotBrowser.holdOf(state, "bot-handoff")
        XCTAssertEqual(.waitingHandoff, handoff.state)
        XCTAssertEqual("请登录供应商后台", handoff.note)
        XCTAssertEqual("call-1", handoff.callId)
        XCTAssertEqual("s-1", handoff.sessionId)

        XCTAssertEqual(.userTakenOver, BotBrowser.holdOf(state, "bot-user").state)
        XCTAssertEqual(.stopped, BotBrowser.holdOf(state, "bot-stopped").state)
    }

    func testWebHostDegradeDualGuard() throws {
        XCTAssertNil(BotBrowser.hostHasDesktopChannel(nil))
        XCTAssertNil(BotBrowser.hostHasDesktopChannel(try obj(#"{"browserHolds":{}}"#)))
        XCTAssertEqual(false, BotBrowser.hostHasDesktopChannel(try obj(#"{"browser":false,"browserHolds":{}}"#)))

        let hold = BotBrowser.holdOf(try obj(#"{"browser":false,"browserHolds":{}}"#), "bot-1")
        // dsh Web 启用插件看到画面或未打开浏览器时：接管/交还置灰并提示，停止仍可用
        let ready = BotBrowser.controlsOf(hold, hostDesktopChannel: false, takeoverUnsupported: false, frameOutcome: .noOpenBrowser)
        XCTAssertEqual(false, ready.canTakeover)
        XCTAssertEqual(false, ready.canGiveBack)
        XCTAssertEqual(true, ready.canStop)
        XCTAssertEqual(true, ready.desktopOnlyHint)

        // 双重守卫第二分支：state.browser 缺失（nil）但运行期 takeover/give-back 曾回 bot/browser-off
        let fallback = BotBrowser.controlsOf(hold, hostDesktopChannel: nil, takeoverUnsupported: true, frameOutcome: .noOpenBrowser)
        XCTAssertEqual(false, fallback.canTakeover)
        XCTAssertEqual(false, fallback.canGiveBack)
        XCTAssertEqual(true, fallback.canStop)
        XCTAssertEqual(true, fallback.desktopOnlyHint)

        // 未启用插件（HostOff）时全部控制禁用且不重复显示桌面提示
        let off = BotBrowser.controlsOf(hold, hostDesktopChannel: false, takeoverUnsupported: false, frameOutcome: .hostOff)
        XCTAssertEqual(false, off.canTakeover)
        XCTAssertEqual(false, off.canGiveBack)
        XCTAssertEqual(false, off.canStop)
        XCTAssertEqual(false, off.desktopOnlyHint)
    }

    func testDesktopControlsByHoldState() {
        let using = BotBrowser.controlsOf(
            BotBrowser.HoldInfo(state: .botUsing, by: nil, reason: nil, note: nil, callId: nil, sessionId: nil),
            hostDesktopChannel: true, takeoverUnsupported: false, frameOutcome: nil
        )
        XCTAssertEqual(true, using.canTakeover)
        XCTAssertEqual(false, using.canGiveBack)
        XCTAssertEqual(true, using.canStop)
        XCTAssertEqual(false, using.desktopOnlyHint)

        let handoff = BotBrowser.controlsOf(
            BotBrowser.HoldInfo(state: .waitingHandoff, by: "bot", reason: "login", note: "登录", callId: "c1", sessionId: "s1"),
            hostDesktopChannel: true, takeoverUnsupported: false, frameOutcome: nil
        )
        XCTAssertEqual(true, handoff.canTakeover)
        XCTAssertEqual(true, handoff.canGiveBack)
        XCTAssertEqual(true, handoff.canStop)

        let taken = BotBrowser.controlsOf(
            BotBrowser.HoldInfo(state: .userTakenOver, by: "user", reason: "takeover", note: nil, callId: nil, sessionId: nil),
            hostDesktopChannel: true, takeoverUnsupported: false, frameOutcome: nil
        )
        XCTAssertEqual(false, taken.canTakeover)
        XCTAssertEqual(true, taken.canGiveBack)
        XCTAssertEqual(true, taken.canStop)

        let stopped = BotBrowser.controlsOf(
            BotBrowser.HoldInfo(state: .stopped, by: "user", reason: "stopped", note: nil, callId: nil, sessionId: nil),
            hostDesktopChannel: true, takeoverUnsupported: false, frameOutcome: nil
        )
        XCTAssertEqual(false, stopped.canTakeover)
        XCTAssertEqual(true, stopped.canGiveBack)
        XCTAssertEqual(true, stopped.canStop)
    }

    func testDecodeFrameResult() throws {
        let rawBytes: [UInt8] = [0xFF, 0xD8, 0xFF, 0x01, 0x02]
        let b64 = Data(rawBytes).base64EncodedString()
        let okValue = try XCTUnwrap(Json.parse(
            #"{"mime":"image/jpeg","data":"\#(b64)","url":"https://bank.example/secret?sid=xyz","title":"Private Dashboard"}"#
        ))
        guard case .ready(let frame) = BotBrowser.decodeFrameResult(.ok(okValue)) else {
            return XCTFail("应解码成功")
        }
        XCTAssertEqual("image/jpeg", frame.mime)
        XCTAssertEqual(rawBytes, frame.bytes)
        XCTAssertEqual("https://bank.example/secret?sid=xyz", frame.url)
        XCTAssertEqual("Private Dashboard", frame.title)
        // description 不得泄露 URL、标题或 base64
        let str = frame.description
        XCTAssertFalse(str.contains("bank.example"))
        XCTAssertFalse(str.contains("Private Dashboard"))
        XCTAssertFalse(str.contains(b64))

        XCTAssertEqual(.hostOff, BotBrowser.decodeFrameResult(.botError(code: "bot/browser-off", message: "Bot browsers are off on this host")))
        XCTAssertEqual(.noOpenBrowser, BotBrowser.decodeFrameResult(.botError(code: "bot/not-found", message: "This Bot has no open browser")))
        guard case .error(let internalText) = BotBrowser.decodeFrameResult(.botError(code: "bot/internal", message: "secret stack trace")) else {
            return XCTFail("应映射为错误")
        }
        XCTAssertFalse(internalText.contains("stack trace"))
        guard case .error = BotBrowser.decodeFrameResult(.failure(status: nil, reason: .network)) else {
            return XCTFail("网络失败应为错误")
        }
        // 会话过期走专属文案
        guard case .error(let expiredText) = BotBrowser.decodeFrameResult(.failure(status: 401, reason: .authExpired)) else {
            return XCTFail("401 应为错误")
        }
        XCTAssertEqual(I18n.tr("会话已过期，请重新连接", "Session expired. Reconnect"), expiredText)
        // 畸形 base64、空数据或超出上限不崩溃且被拒绝
        guard case .error = BotBrowser.decodeFrameResult(.ok(try XCTUnwrap(Json.parse(
            #"{"mime":"image/jpeg","data":"!!!not-base64!!!","url":"https://a","title":"A"}"#
        )))) else { return XCTFail("畸形 base64 应拒绝") }
        guard case .error = BotBrowser.decodeFrameResult(.ok(try XCTUnwrap(Json.parse(#"{"mime":"image/jpeg","data":""}"#)))) else {
            return XCTFail("空数据应拒绝")
        }
        var huge = JsonObject()
        huge.set("mime", .string("image/jpeg"))
        huge.set("data", .string(String(repeating: "A", count: (BotBrowser.maxFrameBytes / 3 + 4) * 4)))
        guard case .error = BotBrowser.decodeFrameResult(.ok(.object(huge))) else { return XCTFail("超限应拒绝") }
        // 非 JSON 对象应答按错误处理
        guard case .error = BotBrowser.decodeFrameResult(.ok(.bool(true))) else { return XCTFail("非对象应拒绝") }
    }

    func testDecodeControlResult() {
        XCTAssertEqual(.ok, BotBrowser.decodeControlResult(endpoint: "browser-stop", result: .ok(.bool(true))))
        XCTAssertEqual(
            .desktopOnly,
            BotBrowser.decodeControlResult(endpoint: "browser-takeover", result: .botError(code: "bot/browser-off", message: "Bot browsers are off on this host"))
        )
        XCTAssertEqual(
            .desktopOnly,
            BotBrowser.decodeControlResult(endpoint: "browser-give-back", result: .botError(code: "bot/browser-off", message: "Bot browsers are off on this host"))
        )
        // stop 收 browser-off 不转降级（按错误显示）
        guard case .error = BotBrowser.decodeControlResult(endpoint: "browser-stop", result: .botError(code: "bot/browser-off", message: "off")) else {
            return XCTFail("stop 的 browser-off 应为错误")
        }
        guard case .error(let text) = BotBrowser.decodeControlResult(endpoint: "browser-give-back", result: .botError(code: "bot/forbidden", message: "This browser is not held")) else {
            return XCTFail("forbidden 应为错误")
        }
        XCTAssertEqual("This browser is not held", text)
    }

    func testRequestBodies() {
        XCTAssertEqual(#"{"botId":"bot-1"}"#, BotBrowser.Requests.frame(botId: "bot-1"))
        XCTAssertEqual(#"{"botId":"bot-1"}"#, BotBrowser.Requests.takeover(botId: "bot-1"))
        XCTAssertEqual(#"{"botId":"bot-1"}"#, BotBrowser.Requests.giveBack(botId: "bot-1"))
        XCTAssertEqual(#"{"botId":"bot-1"}"#, BotBrowser.Requests.stop(botId: "bot-1"))
    }

    func testPollControllerGatingAndStaleDrop() throws {
        let poller = BotBrowser.PollController()
        poller.setTarget("bot-1")

        // 未激活（后台或不可见或离线）不发请求
        poller.setActive(visible: true, foreground: false, online: true)
        XCTAssertFalse(poller.shouldPoll())
        XCTAssertNil(poller.tryStart())

        poller.setActive(visible: false, foreground: true, online: true)
        XCTAssertNil(poller.tryStart())

        poller.setActive(visible: true, foreground: true, online: false)
        XCTAssertNil(poller.tryStart())

        // 前台可见且在线：启动第 1 次
        poller.setActive(visible: true, foreground: true, online: true)
        let t1 = try XCTUnwrap(poller.tryStart())
        XCTAssertTrue(poller.isInFlight)
        // 单飞：在途期间不再发第 2 次
        XCTAssertNil(poller.tryStart())

        // 进入后台：立即作废在途请求；旧回包被丢弃
        poller.setActive(visible: true, foreground: false, online: true)
        XCTAssertFalse(poller.isInFlight)
        XCTAssertNil(poller.onResponse(t1, .noOpenBrowser))

        // 回到前台：可以再次发起，且旧票据依然被丢弃
        poller.setActive(visible: true, foreground: true, online: true)
        let t2 = try XCTUnwrap(poller.tryStart())
        XCTAssertNil(poller.onResponse(t1, .noOpenBrowser))
        XCTAssertTrue(poller.isInFlight) // 旧票据不应清掉 t2 的在途标记
        XCTAssertEqual(BotBrowser.FrameOutcome.noOpenBrowser, poller.onResponse(t2, .noOpenBrowser))
        XCTAssertFalse(poller.isInFlight)
        // NoOpenBrowser 不停止自动轮询
        XCTAssertTrue(poller.shouldPoll())
    }

    func testPollControllerHostOffRetryAndSwitchTarget() throws {
        let poller = BotBrowser.PollController()
        poller.setTarget("bot-1")
        poller.setActive(visible: true, foreground: true, online: true)

        let t1 = try XCTUnwrap(poller.tryStart())
        XCTAssertEqual(BotBrowser.FrameOutcome.hostOff, poller.onResponse(t1, .hostOff))
        XCTAssertTrue(poller.isHostOff)
        XCTAssertFalse(poller.shouldPoll())
        XCTAssertNil(poller.tryStart())

        // 手动重试恢复轮询
        let tRetry = try XCTUnwrap(poller.retry())
        XCTAssertFalse(poller.isHostOff)

        // 切换 Bot 后旧 Bot 的在途回包丢弃
        poller.setTarget("bot-2")
        XCTAssertNil(poller.onResponse(tRetry, .noOpenBrowser))
        let tBot2 = try XCTUnwrap(poller.tryStart())
        XCTAssertEqual("bot-2", tBot2.botId)
    }

    func testTextsFollowI18n() {
        XCTAssertEqual("此宿主未启用 Bot 浏览器", BotBrowser.hostOffTitle())
        XCTAssertEqual("这个 Bot 还没有打开浏览器", BotBrowser.noOpenBrowserText())
        XCTAssertEqual("需在桌面应用中接管或交还", BotBrowser.desktopOnlyHintText())
        XCTAssertEqual("Bot 使用中", BotBrowser.holdLabel(.botUsing))
        XCTAssertEqual("等待用户交接", BotBrowser.holdLabel(.waitingHandoff))
        XCTAssertEqual("用户已接管", BotBrowser.holdLabel(.userTakenOver))
        XCTAssertEqual("已停止", BotBrowser.holdLabel(.stopped))
        XCTAssertFalse(BotBrowser.hostOffDetail().isEmpty)

        I18n.lang = .en
        XCTAssertEqual("Bot browser is not enabled on this host", BotBrowser.hostOffTitle())
        XCTAssertEqual("This Bot has no open browser", BotBrowser.noOpenBrowserText())
        XCTAssertEqual("Take over and give back require the desktop app", BotBrowser.desktopOnlyHintText())
        XCTAssertEqual("Stopped", BotBrowser.holdLabel(.stopped))
    }
}
