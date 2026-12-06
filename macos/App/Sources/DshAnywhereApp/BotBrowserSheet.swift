import AppKit
import DshCore
import SwiftUI

// MARK: - Bot 浏览器 sheet（macos-bot-browser）

/// Bot 浏览器（从 Bot 详情检查器「浏览器…」或交接卡「接管」进入）：持有状态徽章与页面标题/地址、
/// 控制条（接管/交还/停止，按宿主能力降级）、画面区（约 2 秒自动刷新、捏合缩放 1x–5x、拖动平移、
/// 双击复位）；HostOff/未打开浏览器/错误各有降级态与重试；关闭即停轮询并清空内存快照。
struct BotBrowserSheet: View {
    @Bindable var model: AppSessionModel
    let botId: String
    @Environment(\.dismiss) private var dismiss

    @State private var browser: BotBrowserModel?
    /// 缩放与平移（1x–5x，双击或点还原回到 1x）。
    @State private var scale: CGFloat = 1
    @State private var offset: CGSize = .zero
    @State private var pinchBase: CGFloat?
    /// 拖动起点的既有偏移（value.translation 是本手势起点起的总位移，需锚定累积）。
    @State private var panBase: CGSize?
    @State private var viewportSize: CGSize = .zero

    private var state: JsonObject? { model.snapshot.stateRaw }
    private var botName: String { BotManage.profileOf(state, botId)?.name ?? botId }
    private var hold: BotBrowser.HoldInfo { BotBrowser.holdOf(state, botId) }
    private var hostDesktop: Bool? { BotBrowser.hostHasDesktopChannel(state) }

    private var isHostOff: Bool {
        if case .hostOff = browser?.frameOutcome { return true }
        return false
    }

    private var controls: BotBrowser.Controls {
        BotBrowser.controlsOf(
            hold,
            hostDesktopChannel: hostDesktop,
            takeoverUnsupported: browser?.takeoverUnsupported ?? false,
            frameOutcome: browser?.frameOutcome
        )
    }

    var body: some View {
        VStack(spacing: 0) {
            header
            Divider()
            if let info = browser?.info {
                ManageNoticeLine(text: info) { browser?.dismissInfo() }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 6)
            }
            if let error = browser?.error {
                ManageNoticeLine(text: error) { browser?.dismissError() }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 6)
            }
            controlBar
            Divider()
            frameArea
        }
        .frame(minWidth: 560, minHeight: 520)
        .onAppear {
            if browser == nil || browser?.botId != botId {
                browser = BotBrowserModel(botId: botId, session: model)
            }
            browser?.start()
        }
        .onDisappear {
            browser?.stop()
        }
    }

    // MARK: - 头部：标题、持有徽章、页面标题/地址

    private var header: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 8) {
                Text(I18n.tr("\(botName) · 浏览器", "\(botName) · Browser"))
                    .font(.headline)
                    .lineLimit(1)
                    .truncationMode(.middle)
                Spacer()
                if !isHostOff {
                    Text(BotBrowser.holdLabel(hold.state))
                        .font(.caption.weight(.semibold))
                        .padding(.horizontal, 8)
                        .padding(.vertical, 3)
                        .background(holdTint(hold.state).opacity(0.16), in: Capsule())
                        .foregroundStyle(holdTint(hold.state))
                }
                Button(I18n.tr("完成", "Done")) { dismiss() }
                    .keyboardShortcut(.defaultAction)
            }
            if hold.state == .waitingHandoff, let note = hold.note {
                Text(note)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            if let title = browser?.frameTitle, !title.isEmpty {
                Text(title)
                    .font(.callout)
                    .lineLimit(1)
                    .truncationMode(.middle)
            }
            if let url = browser?.frameUrl, !url.isEmpty {
                Text(url)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .truncationMode(.middle)
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func holdTint(_ state: BotBrowser.HoldState) -> Color {
        switch state {
        case .waitingHandoff: return .mint
        case .userTakenOver, .stopped: return .indigo
        case .botUsing: return .secondary
        }
    }

    // MARK: - 控制条（HostOff 时隐藏，避免首帧返回前闪现）

    @ViewBuilder
    private var controlBar: some View {
        if let browser, browser.frameOutcome != nil, !isHostOff {
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 8) {
                    Button(I18n.tr("接管", "Take over")) {
                        browser.runControl(
                            actionKey: "takeover",
                            endpoint: "browser-takeover",
                            payloadJson: BotBrowser.Requests.takeover(botId: botId),
                            okHint: I18n.tr("已接管浏览器", "Took over the browser")
                        )
                    }
                    .disabled(!controls.canTakeover || browser.busy("takeover"))
                    Button(I18n.tr("交还", "Give back")) {
                        browser.runControl(
                            actionKey: "give-back",
                            endpoint: "browser-give-back",
                            payloadJson: BotBrowser.Requests.giveBack(botId: botId),
                            okHint: I18n.tr("已交还给 Bot", "Gave back to the Bot")
                        )
                    }
                    .disabled(!controls.canGiveBack || browser.busy("give-back"))
                    Button(I18n.tr("停止", "Stop")) {
                        browser.runControl(
                            actionKey: "stop",
                            endpoint: "browser-stop",
                            payloadJson: BotBrowser.Requests.stop(botId: botId),
                            okHint: I18n.tr("已停止 Bot 工作", "Stopped the Bot")
                        )
                    }
                    .disabled(!controls.canStop || browser.busy("stop"))
                }
                if controls.desktopOnlyHint {
                    Text(BotBrowser.desktopOnlyHintText())
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
        }
    }

    // MARK: - 画面区

    private var frameArea: some View {
        GeometryReader { geo in
            ZStack {
                Rectangle()
                    .fill(Color(nsColor: .controlBackgroundColor))
                content
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            .onAppear { viewportSize = geo.size }
            .onChange(of: geo.size) { _, newSize in
                viewportSize = newSize
                resetIfNeeded()
            }
        }
    }

    @ViewBuilder
    private var content: some View {
        if let browser {
            switch browser.frameOutcome {
            case .hostOff:
                degradeColumn(title: BotBrowser.hostOffTitle(), detail: BotBrowser.hostOffDetail(), retry: true)
            case .noOpenBrowser:
                degradeColumn(
                    title: BotBrowser.noOpenBrowserText(),
                    detail: I18n.tr("Bot 打开网页后画面将自动刷新。", "The snapshot updates automatically once the Bot opens a page."),
                    retry: false
                )
            default:
                if let image = browser.frameImage {
                    snapshot(image: image, browser: browser)
                } else if case .error(let text)? = browser.frameOutcome {
                    degradeColumn(title: text, detail: nil, retry: true)
                } else {
                    VStack(spacing: 10) {
                        ProgressView()
                        Text(I18n.tr("正在获取浏览器画面…", "Loading browser snapshot…"))
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }
            }
        }
    }

    /// 快照画面：捏合缩放（1x–5x）+ 拖动平移 + 双击复位；刷新失败浮层显示在画面上方。
    private func snapshot(image: NSImage, browser: BotBrowserModel) -> some View {
        ZStack {
            Image(nsImage: image)
                .resizable()
                .aspectRatio(contentMode: .fit)
                .scaleEffect(scale)
                .offset(offset)
                .accessibilityLabel(I18n.tr("Bot 浏览器画面快照", "Bot browser snapshot"))
                .gesture(
                    MagnifyGesture()
                        .onChanged { value in
                            let base = pinchBase ?? scale
                            pinchBase = base
                            applyZoom(base * value.magnification)
                        }
                        .onEnded { _ in pinchBase = nil }
                )
                .simultaneousGesture(
                    DragGesture()
                        .onChanged { value in
                            guard scale > 1.01 else { return }
                            let base = panBase ?? offset
                            panBase = base
                            applyPan(base: base, translation: value.translation)
                        }
                        .onEnded { _ in panBase = nil }
                )
                .onTapGesture(count: 2) { resetZoom() }
            if case .error(let text)? = browser.frameOutcome {
                Text(text)
                    .font(.caption)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5)
                    .background(.red.opacity(0.12), in: RoundedRectangle(cornerRadius: Metrics.radiusMD))
                    .foregroundStyle(.red)
                    .padding(.top, 8)
                    .frame(maxHeight: .infinity, alignment: .top)
            }
            if scale > 1.01 {
                Button(I18n.tr("还原缩放", "Reset zoom")) { resetZoom() }
                    .controlSize(.small)
                    .padding(10)
                    .frame(maxHeight: .infinity, alignment: .bottom)
            }
        }
    }

    /// HostOff / 未打开浏览器 / 错误降级态（错误与 HostOff 带重试按钮）。
    private func degradeColumn(title: String, detail: String?, retry: Bool) -> some View {
        VStack(spacing: 10) {
            Text(title)
                .font(.headline)
                .multilineTextAlignment(.center)
            if let detail {
                Text(detail)
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
            }
            if retry {
                Button(I18n.tr("重试", "Retry")) { browser?.retry() }
            }
        }
        .padding(24)
    }

    // MARK: - 缩放与平移

    private func applyZoom(_ next: CGFloat) {
        let clamped = min(max(next, 1), 5)
        if clamped <= 1.01 {
            scale = 1
            offset = .zero
        } else {
            scale = clamped
            clampPan()
        }
    }

    private func applyPan(base: CGSize, translation: CGSize) {
        offset = CGSize(width: base.width + translation.width, height: base.height + translation.height)
        clampPan()
    }

    private func clampPan() {
        let maxX = viewportSize.width * (scale - 1) / 2
        let maxY = viewportSize.height * (scale - 1) / 2
        offset = CGSize(
            width: min(max(offset.width, -maxX), maxX),
            height: min(max(offset.height, -maxY), maxY)
        )
    }

    private func resetZoom() {
        scale = 1
        offset = .zero
        pinchBase = nil
        panBase = nil
    }

    /// 视口变化后原偏移可能越界，收回到界内。
    private func resetIfNeeded() {
        guard scale > 1.01 else { return }
        clampPan()
    }
}
