import AppKit
import DshCore
import Observation

/// Bot 浏览器编排（macos-bot-browser）：2 秒节拍驱动 DshCore BotBrowser.PollController
/// （sheet 呈现中=可见、NSApp 活跃且主窗口未最小化=前台、快照已连接=在线；单飞、代际过期丢弃、
/// host-off 停轮询），应答在后台队列分类并解码 NSImage，画面只存模型内存；
/// 接管/交还/停止经 chatAction 单飞发出（键 browser:botId:动作），takeover/give-back 收
/// bot/browser-off 时切桌面降级态而非报错。关闭 sheet 即停轮询并清空画面与标题地址。
@MainActor
@Observable
final class BotBrowserModel {
    /// 快照解码后台队列（base64 解码 + CGImageSource 采样；不占主线程）。
    static let decodeQueue = DispatchQueue(label: "bot-browser-frame", qos: .userInitiated)

    let botId: String
    let poller = BotBrowser.PollController()

    private(set) var frameImage: NSImage?
    private(set) var frameTitle = ""
    private(set) var frameUrl = ""
    private(set) var frameOutcome: BotBrowser.FrameOutcome?
    /// takeover/give-back 曾返回 bot/browser-off（web 宿主双重守卫第二分支）。
    private(set) var takeoverUnsupported = false
    private(set) var error: String?
    private(set) var info: String?
    private(set) var inFlight: Set<String> = []

    private weak var session: AppSessionModel?
    private var pollTask: Task<Void, Never>?

    init(botId: String, session: AppSessionModel?) {
        self.botId = botId
        self.session = session
    }

    /// sheet 呈现中：启动轮询循环（已在跑则保持）。
    func start() {
        poller.setTarget(botId)
        guard pollTask == nil else { return }
        pollTask = Task { [weak self] in
            await self?.runLoop()
        }
    }

    /// 离开 sheet：立即停止轮询并清空内存中的画面与页面信息。
    func stop() {
        pollTask?.cancel()
        pollTask = nil
        poller.setActive(visible: false, foreground: false, online: false)
        frameImage = nil
        frameTitle = ""
        frameUrl = ""
    }

    /// HostOff/错误后的手动重试：作废在途请求立即拉一次。
    func retry() {
        error = nil
        guard let ticket = poller.retry() else { return }
        Task { [weak self] in
            await self?.fetch(ticket: ticket)
        }
    }

    func busy(_ actionKey: String) -> Bool {
        inFlight.contains("browser:\(botId):\(actionKey)")
    }

    func dismissError() { error = nil }
    func dismissInfo() { info = nil }

    /// 控制动作（takeover/give-back/stop）：单飞；browser-off 转 DesktopOnly，其余错误显示服务端原因。
    func runControl(actionKey: String, endpoint: String, payloadJson: String, okHint: String) {
        let key = "browser:\(botId):\(actionKey)"
        guard !inFlight.contains(key) else { return }
        inFlight.insert(key)
        error = nil
        info = nil
        Task { [weak self] in
            guard let self else { return }
            defer { self.inFlight.remove(key) }
            let result = await self.session?.chatAction(endpoint: endpoint, payloadJson: payloadJson)
                ?? .failure(status: nil, reason: .network)
            switch BotBrowser.decodeControlResult(endpoint: endpoint, result: result) {
            case .ok:
                self.info = okHint
            case .desktopOnly:
                self.takeoverUnsupported = true
            case .error(let text):
                self.error = text
            }
        }
    }

    // MARK: - 轮询循环

    private func runLoop() async {
        while !Task.isCancelled {
            poller.setActive(visible: true, foreground: isAppActive, online: isOnline)
            if let ticket = poller.tryStart() {
                await fetch(ticket: ticket)
            }
            // hostOff 时 shouldPoll 恒 false：循环空转不发包，重试恢复后自动续轮询
            try? await Task.sleep(for: .milliseconds(BotBrowser.pollIntervalMs))
        }
    }

    /// 应用活跃：App 在前台且主窗口未最小化（sheet 挂在主窗口上，窗口收起即不可见）。
    private var isAppActive: Bool {
        NSApp.isActive && NSApp.keyWindow?.isMiniaturized != true && NSApp.mainWindow?.isMiniaturized != true
    }

    private var isOnline: Bool {
        session?.snapshot.screen == .connected
    }

    private func fetch(ticket: BotBrowser.PollController.Ticket) async {
        guard let session else {
            // 会话已拆除（退出中）：结算票据以免在途悬挂，结果不再展示
            _ = poller.onResponse(ticket, .error(I18n.tr("连接已断开", "Disconnected")))
            return
        }
        let result = await session.chatAction(endpoint: "browser-frame", payloadJson: BotBrowser.Requests.frame(botId: ticket.botId))
        // base64 解码与图片采样在后台队列完成，不阻塞主线程
        let decoded: (BotBrowser.FrameOutcome, NSImage?) = await withCheckedContinuation { continuation in
            Self.decodeQueue.async {
                let outcome = BotBrowser.decodeFrameResult(result)
                var image: NSImage?
                if case .ready(let frame) = outcome {
                    image = BrowserSnapshot.nsImage(frame.bytes)
                }
                continuation.resume(returning: (outcome, image))
            }
        }
        // 结算前重估门控：等待期间失活/离线即作废本次在途回包
        poller.setActive(visible: true, foreground: isAppActive, online: isOnline)
        // 已关闭 sheet / 失活 / 切换目标：旧回包丢弃
        guard let accepted = poller.onResponse(ticket, decoded.0) else { return }
        apply(accepted, image: decoded.1)
    }

    private func apply(_ outcome: BotBrowser.FrameOutcome, image: NSImage?) {
        switch outcome {
        case .ready(let frame):
            if let image {
                frameImage = image
                frameTitle = frame.title
                frameUrl = frame.url
                frameOutcome = outcome
            } else {
                frameOutcome = .error(I18n.tr("无法解码浏览器画面", "Could not decode browser frame"))
            }
        case .hostOff, .noOpenBrowser:
            frameImage = nil
            frameTitle = ""
            frameUrl = ""
            frameOutcome = outcome
        case .error:
            // 保留最后一帧画面，刷新失败以浮层显示
            frameOutcome = outcome
        }
    }
}

/// browser-frame 快照解码（内存 only）：CGImageSource 采样到 BotBrowser.maxImageEdge 内。
enum BrowserSnapshot {
    static func nsImage(_ bytes: [UInt8]) -> NSImage? {
        let data = Data(bytes)
        guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceThumbnailMaxPixelSize: BotBrowser.maxImageEdge,
        ]
        guard let cg = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
        return NSImage(cgImage: cg, size: NSSize(width: cg.width, height: cg.height))
    }
}
