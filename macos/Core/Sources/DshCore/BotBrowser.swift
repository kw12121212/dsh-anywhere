import Foundation

/// Bot 浏览器（macos-bot-browser，对齐 Android 同名模块）：state.browser 宿主能力与
/// live browserHolds 的持有状态派生、browser-frame 应答与错误码降级映射、
/// 可见/活跃/在线门控 + 单飞 + 代际过期丢弃 + host-off 停轮询的 PollController 状态机，
/// 以及 takeover/give-back/stop 请求体与控制结果解码。
/// 端点形态见 tech/dsbot-api 的 browser-endpoints-0310（DS-Bot 0.3.10 channel.js / browser.js /
/// browser/session.js 源码核对）。原生客户端只查看快照与控制持有状态，
/// 不调用 browser-wait / browser-result，不将快照写入日志或磁盘。
public enum BotBrowser {
    /// 前台可见时的画面快照轮询间隔（约 2 秒）。
    public static let pollIntervalMs: Int = 2_000

    /// 快照解码的最大边长（像素），避免大图占内存。
    public static let maxImageEdge = 2048

    /// 单帧图像字节上限（10 MiB），防止异常载荷耗尽内存。
    public static let maxFrameBytes = 10 * 1024 * 1024

    /// Bot 浏览器的持有状态。
    public enum HoldState: Equatable, Sendable {
        case botUsing
        case waitingHandoff
        case userTakenOver
        case stopped
    }

    /// 单个 Bot 的浏览器持有详情（来自 live browserHolds[botId]）。
    public struct HoldInfo: Equatable, Sendable {
        public let state: HoldState
        public let by: String?
        public let reason: String?
        public let note: String?
        public let callId: String?
        public let sessionId: String?

        public init(state: HoldState, by: String?, reason: String?, note: String?, callId: String?, sessionId: String?) {
            self.state = state
            self.by = by
            self.reason = reason
            self.note = note
            self.callId = callId
            self.sessionId = sessionId
        }
    }

    /// 浏览器 sheet 控制按钮可用性与宿主降级提示状态。
    public struct Controls: Equatable, Sendable {
        public let canTakeover: Bool
        public let canGiveBack: Bool
        public let canStop: Bool
        public let desktopOnlyHint: Bool
    }

    /// 一帧浏览器画面快照（仅存内存；description 不输出 URL、标题或图像字节以防日志泄露）。
    public struct Frame: Equatable, Sendable, CustomStringConvertible {
        public let mime: String
        public let bytes: [UInt8]
        public let url: String
        public let title: String

        public init(mime: String, bytes: [UInt8], url: String, title: String) {
            self.mime = mime
            self.bytes = bytes
            self.url = url
            self.title = title
        }

        public var description: String { "Frame(mime: \(mime), bytes: \(bytes.count))" }
    }

    /// browser-frame 应答的业务分类。
    public enum FrameOutcome: Equatable, Sendable {
        case ready(Frame)
        case hostOff
        case noOpenBrowser
        case error(String)
    }

    /// browser-takeover / browser-give-back / browser-stop 的结果分类。
    public enum ActionOutcome: Equatable, Sendable {
        case ok
        case desktopOnly
        case error(String)
    }

    /// 宿主是否具备桌面浏览器通道（state.browser；nil 表示字段缺失）。
    public static func hostHasDesktopChannel(_ state: JsonObject?) -> Bool? {
        state?.bool("browser")
    }

    /// 从 state（合并后的 live browserHolds）派生该 Bot 的持有状态。
    public static func holdOf(_ state: JsonObject?, _ botId: String) -> HoldInfo {
        guard let hold = state?.object("browserHolds")?.object(botId) else {
            return HoldInfo(state: .botUsing, by: nil, reason: nil, note: nil, callId: nil, sessionId: nil)
        }
        let by = hold.string("by")
        let reason = hold.string("reason")
        let note = hold.nonBlankString("note")
        let callId = hold.nonEmptyString("callId")
        let sessionId = hold.nonEmptyString("sessionId")
        let holdState: HoldState
        if by == "bot" {
            holdState = .waitingHandoff
        } else if by == "user", reason == "stopped" {
            holdState = .stopped
        } else if by == "user" {
            holdState = .userTakenOver
        } else {
            holdState = .botUsing
        }
        return HoldInfo(state: holdState, by: by, reason: reason, note: note, callId: callId, sessionId: sessionId)
    }

    /// 计算控制按钮可用性：
    /// - HostOff（未启用插件也无桌面通道）时全部禁用；
    /// - dsh Web 宿主（state.browser 为 false 或曾因 takeover/give-back 收到 bot/browser-off）时
    ///   接管与交还置灰并显示「需在桌面应用中接管或交还」，停止仍可用；
    /// - 桌面宿主时按持有状态启用：非用户持有可接管，已有持有（交接/接管/已停止）可交还，停止始终可用。
    public static func controlsOf(
        _ hold: HoldInfo,
        hostDesktopChannel: Bool?,
        takeoverUnsupported: Bool,
        frameOutcome: FrameOutcome?
    ) -> Controls {
        if case .hostOff = frameOutcome {
            return Controls(canTakeover: false, canGiveBack: false, canStop: false, desktopOnlyHint: false)
        }
        let desktopOnly = (hostDesktopChannel == false) || takeoverUnsupported
        if desktopOnly {
            return Controls(canTakeover: false, canGiveBack: false, canStop: true, desktopOnlyHint: true)
        }
        let canTakeover = hold.state == .botUsing || hold.state == .waitingHandoff
        let canGiveBack = hold.state != .botUsing
        return Controls(canTakeover: canTakeover, canGiveBack: canGiveBack, canStop: true, desktopOnlyHint: false)
    }

    /// 解码 browser-frame 应答及错误码降级映射。
    public static func decodeFrameResult(_ result: DsbotApi.Result) -> FrameOutcome {
        switch result {
        case .ok(let value):
            guard let obj = value.objectValue else {
                return .error(I18n.tr("无法解析浏览器画面", "Could not decode browser frame"))
            }
            guard let data = obj.string("data")?.trimmingCharacters(in: .whitespacesAndNewlines), !data.isEmpty else {
                return .error(I18n.tr("无法解析浏览器画面", "Could not decode browser frame"))
            }
            let maxEncodedLen = Int64(maxFrameBytes) / 3 + 2
            guard Int64(data.count) <= maxEncodedLen * 4 else {
                return .error(I18n.tr("浏览器画面数据过大", "Browser frame data is too large"))
            }
            guard let raw = Data(base64Encoded: data), !raw.isEmpty, raw.count <= maxFrameBytes else {
                return .error(I18n.tr("浏览器画面数据无效", "Invalid browser frame data"))
            }
            let mime = obj.nonEmptyString("mime") ?? "image/jpeg"
            let url = obj.string("url") ?? ""
            let title = obj.string("title") ?? ""
            return .ready(Frame(mime: mime, bytes: [UInt8](raw), url: url, title: title))
        case .botError(let code, let message):
            switch code {
            case "bot/browser-off": return .hostOff
            case "bot/not-found": return .noOpenBrowser
            default: return .error(BotManage.errorText(code: code, message: message))
            }
        case .failure(_, let reason):
            if reason == .authExpired {
                return .error(I18n.tr("会话已过期，请重新连接", "Session expired. Reconnect"))
            }
            return .error(I18n.tr("获取画面失败，请检查网络连接", "Could not fetch frame. Check your connection"))
        }
    }

    /// 解码控制端点结果：takeover / give-back 收到 bot/browser-off 时转为桌面宿主降级而非报错。
    public static func decodeControlResult(endpoint: String, result: DsbotApi.Result) -> ActionOutcome {
        switch result {
        case .ok:
            return .ok
        case .botError(let code, let message):
            if code == "bot/browser-off", endpoint == "browser-takeover" || endpoint == "browser-give-back" {
                return .desktopOnly
            }
            return .error(BotManage.errorText(code: code, message: message))
        case .failure:
            return .error(BotManage.errorText(code: nil, message: nil))
        }
    }

    // ---- 界面文案（随 I18n）----

    public static func holdLabel(_ state: HoldState) -> String {
        switch state {
        case .botUsing: return I18n.tr("Bot 使用中", "Bot is using it")
        case .waitingHandoff: return I18n.tr("等待用户交接", "Waiting for handoff")
        case .userTakenOver: return I18n.tr("用户已接管", "You control this browser")
        case .stopped: return I18n.tr("已停止", "Stopped")
        }
    }

    public static func hostOffTitle() -> String {
        I18n.tr("此宿主未启用 Bot 浏览器", "Bot browser is not enabled on this host")
    }

    public static func hostOffDetail() -> String {
        I18n.tr(
            "请在服务端的 DS-Bot 团队配置中启用浏览器插件（browserPlugin：refs、script 或 task）。",
            "Enable a browser plugin (browserPlugin: refs, script, or task) in the DS-Bot team config on the server."
        )
    }

    public static func noOpenBrowserText() -> String {
        I18n.tr("这个 Bot 还没有打开浏览器", "This Bot has no open browser")
    }

    public static func desktopOnlyHintText() -> String {
        I18n.tr("需在桌面应用中接管或交还", "Take over and give back require the desktop app")
    }

    /// 请求体构造（面板交还不带 outcome 与 callId；原生端不提供 browser-wait / browser-result）。
    public enum Requests {
        public static func frame(botId: String) -> String { "{\"botId\":\(JsonString.of(botId))}" }
        public static func takeover(botId: String) -> String { "{\"botId\":\(JsonString.of(botId))}" }
        public static func giveBack(botId: String) -> String { "{\"botId\":\(JsonString.of(botId))}" }
        public static func stop(botId: String) -> String { "{\"botId\":\(JsonString.of(botId))}" }
    }
}

/// 画面轮询调度器（纯状态机，由 @MainActor 模型单线程驱动）：
/// - 仅在窗口可见、应用活跃且在线时允许发起请求；
/// - 单飞：已有在途请求时 `tryStart()` 返回 nil；
/// - 过期丢弃：离开 sheet、失活、切换 Bot 或手动重试都推进代际，旧请求回包被 `onResponse(_:_:)` 返回 nil 丢弃；
/// - 收到 `.hostOff` 后停止自动轮询，直到 `retry()` 或切换目标。
extension BotBrowser {
    public final class PollController {
        public struct Ticket: Equatable {
            public let token: Int64
            public let epoch: Int64
            public let botId: String
        }

        private var targetBotId: String?
        private var active = false
        private var hostOff = false
        private var epoch: Int64 = 0
        private var nextToken: Int64 = 0
        private var inFlightToken: Int64?

        public var isActive: Bool { active }
        public var isInFlight: Bool { inFlightToken != nil }
        public var isHostOff: Bool { hostOff }

        public init() {}

        public func setTarget(_ botId: String) {
            guard targetBotId != botId else { return }
            targetBotId = botId
            hostOff = false
            epoch += 1
            inFlightToken = nil
        }

        public func setActive(visible: Bool, foreground: Bool, online: Bool) {
            let next = visible && foreground && online
            guard next != active else { return }
            active = next
            if !active {
                epoch += 1
                inFlightToken = nil
            }
        }

        public func shouldPoll() -> Bool {
            active && !hostOff && targetBotId != nil && inFlightToken == nil
        }

        public func tryStart() -> Ticket? {
            guard shouldPoll(), let botId = targetBotId else { return nil }
            nextToken += 1
            let ticket = Ticket(token: nextToken, epoch: epoch, botId: botId)
            inFlightToken = ticket.token
            return ticket
        }

        /// 结算一次应答；若已离开 sheet、失活、切换 Bot 或被重试作废，返回 nil 丢弃。
        public func onResponse(_ ticket: Ticket, _ outcome: FrameOutcome) -> FrameOutcome? {
            if inFlightToken == ticket.token { inFlightToken = nil }
            guard active, ticket.epoch == epoch, ticket.botId == targetBotId else { return nil }
            if case .hostOff = outcome { hostOff = true }
            return outcome
        }

        /// 清除 hostOff 状态并作废任何在途请求，立即尝试发起一次新请求。
        public func retry() -> Ticket? {
            hostOff = false
            epoch += 1
            inFlightToken = nil
            return tryStart()
        }
    }
}
