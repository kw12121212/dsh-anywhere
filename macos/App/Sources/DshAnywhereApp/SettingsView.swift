import AppKit
import DshCore
import SwiftUI

@MainActor
private final class WeakWindowBox {
    weak var window: NSWindow?
}

@MainActor
private final class WindowTrackingView: NSView {
    var onWindowChange: (@MainActor (NSWindow?) -> Void)?

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        onWindowChange?(window)
    }
}

private struct SettingsWindowAccessor: NSViewRepresentable {
    let box: WeakWindowBox

    func makeNSView(context: Context) -> WindowTrackingView {
        let view = WindowTrackingView()
        view.onWindowChange = { [box] win in
            box.window = win
        }
        return view
    }

    func updateNSView(_ nsView: WindowTrackingView, context: Context) {
        nsView.onWindowChange = { [box] win in
            box.window = win
        }
        if let win = nsView.window {
            box.window = win
        }
    }
}

/// 深链分页键：设置窗口分页选择（0 连接 / 1 本地 Agent / 2 模型与能力）；修复卡直达用同一键。
let settingsSelectedTabKey = "settings.selectedTab"

/// 标准 macOS `Settings` 设置窗口（⌘,）：独立维护地址草稿，查看连接状态与关于信息。
struct SettingsView: View {
    static let selectedTabKey = settingsSelectedTabKey
    @Bindable var model: AppSessionModel
    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var colorScheme

    @State private var draftUrl: String = ""
    @State private var saveError: String?
    @State private var isSaving: Bool = false
    @State private var diagDraft: String = ""
    @State private var diagSaveError: String?
    @State private var windowBox = WeakWindowBox()
    @State private var showingLocalAgents = false
    /// 深链目标分页（修复卡直达模型页）：0 连接 / 1 本地 Agent / 2 模型与能力。
    @AppStorage(SettingsView.selectedTabKey) private var selectedTab = 0

    private var appVersion: String {
        Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "dev"
    }

    var body: some View {
        let liveError = HarnessUrl.errorCategory(draftUrl).map(ConnectionCopy.urlErrorText)
        let isValidInput = liveError == nil

        TabView(selection: $selectedTab) {
            VStack(spacing: 0) {
            Form {
                Section(I18n.tr("连接地址", "Connection Address")) {
                    VStack(alignment: .leading, spacing: 8) {
                        TextField(
                            "",
                            text: $draftUrl,
                            prompt: Text(I18n.tr("粘贴 dsh-url 或 dsh web 输出的地址", "Paste the address from dsh-url or dsh web"))
                        )
                        .labelsHidden()
                        .textFieldStyle(.roundedBorder)
                        .frame(maxWidth: .infinity)
                        .onSubmit {
                            if isValidInput && !isSaving {
                                submit()
                            }
                        }

                        if !draftUrl.isEmpty, let liveError {
                            Text(liveError)
                                .font(.caption)
                                .foregroundStyle(.red)
                        }
                        if let saveError {
                            Text(saveError)
                                .font(.caption)
                                .foregroundStyle(.red)
                        }
                        Text(I18n.tr("保存时会自动剥离 token 参数，仅保留干净地址。", "The token parameter is stripped automatically on save; only the clean address is kept."))
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }

                Section(I18n.tr("连接状态", "Connection")) {
                    LabeledContent(I18n.tr("当前状态", "Current Status")) {
                        HStack(spacing: 8) {
                            Circle()
                                .fill(statusColor(model.snapshot.status))
                                .frame(width: 9, height: 9)
                            Text(ConnectionCopy.statusText(model.snapshot.status))
                                .font(.subheadline.weight(.medium))
                        }
                    }

                    if let cleanUrl = model.snapshot.cleanUrl {
                        LabeledContent(I18n.tr("当前地址", "Current Address")) {
                            Text(cleanUrl)
                                .textSelection(.enabled)
                                .foregroundStyle(.secondary)
                        }
                    }

                    if model.snapshot.status == .online {
                        Text(I18n.tr("SSE 实时同步在线（revision \(model.snapshot.stateRevision ?? "-") · Bot \(model.snapshot.botCount) · 群聊 \(model.snapshot.roomCount)）",
                "Online via SSE live sync (revision \(model.snapshot.stateRevision ?? "-") · \(model.snapshot.botCount) bots · \(model.snapshot.roomCount) groups)"))
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    } else if let reason = model.snapshot.errorReason {
                        Text("\(ConnectionCopy.probeReasonTitle(reason))：\(model.snapshot.errorHint ?? "")")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }

                Section(I18n.tr("提醒", "Notifications")) {
                    Toggle(I18n.tr("应用内提醒", "In-app notifications"), isOn: $model.noticeBannerEnabled)
                    Text(I18n.tr("关闭后不再显示非当前聊天的应用内提醒横幅，其余功能不受影响；本机保存并跨启动保持。", "Hides in-app notification banners for chats other than the current one; everything else is unaffected. Saved on this Mac and persists across restarts."))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }

                Section(I18n.tr("诊断上报", "Diagnostics Reporting")) {
                    VStack(alignment: .leading, spacing: 8) {
                        if let endpoint = model.configuredDiagnosticsEndpoint {
                            LabeledContent(I18n.tr("上报端点", "Reporting Endpoint")) {
                                Text(endpoint)
                                    .textSelection(.enabled)
                                    .foregroundStyle(.secondary)
                            }
                        } else {
                            // 未配置即零行为：不产生、不保存、不发送任何诊断报告。
                            Text(I18n.tr("未配置：应用不产生、不保存、不发送任何诊断报告。", "Not configured: the app produces, stores, and sends no diagnostic reports."))
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }

                        TextField(
                            "",
                            text: $diagDraft,
                            prompt: Text(I18n.tr("https://…（可选诊断上报端点）", "https://… (optional diagnostics endpoint)"))
                        )
                        .labelsHidden()
                        .textFieldStyle(.roundedBorder)
                        .frame(maxWidth: .infinity)

                        if !diagDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, let diagLiveError {
                            Text(diagLiveError)
                                .font(.caption)
                                .foregroundStyle(.red)
                        }
                        if let diagSaveError {
                            Text(diagSaveError)
                                .font(.caption)
                                .foregroundStyle(.red)
                        }

                        HStack {
                            Button(I18n.tr("保存", "Save")) {
                                saveDiagnostics()
                            }
                            .disabled(!diagDraftIsValid)

                            if model.diagnosticsConfigured {
                                Button(I18n.tr("清除", "Clear"), role: .destructive) {
                                    model.clearDiagnosticsEndpoint()
                                    diagDraft = ""
                                    diagSaveError = nil
                                }
                            }
                        }

                        Text(I18n.tr("报告经脱敏且不含 token、cookie、API 载荷与聊天内容。", "Reports are redacted and contain no tokens, cookies, API payloads, or chat content."))
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }

                SelfUpdateSection()

                Section(I18n.tr("关于", "About")) {
                    LabeledContent(I18n.tr("应用名称", "App Name"), value: AppIdentity.displayName)
                    LabeledContent(I18n.tr("版本", "Version"), value: appVersion)
                    Text(AppIdentity.copyright)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }
            .formStyle(.grouped)

            Divider()

            HStack {
                // 固定在底栏而不放进表单：窗口较矮时表单会滚动裁切，关于入口必须保持可见。
                Button(I18n.tr("本地 Agent…", "Local Agents…")) {
                    showingLocalAgents = true
                }

                Button(I18n.tr("关于 \(AppIdentity.displayName)…", "About \(AppIdentity.displayName)…")) {
                    NSApplication.shared.orderFrontStandardAboutPanel(nil)
                }

                Spacer()
                Button(I18n.tr("取消", "Cancel")) {
                    closeSettingsWindow()
                }
                .keyboardShortcut(.cancelAction)
                .disabled(isSaving)

                Button(isSaving ? I18n.tr("正在验证…", "Verifying…") : I18n.tr("保存", "Save")) {
                    submit()
                }
                .buttonStyle(.borderedProminent)
                .keyboardShortcut(.defaultAction)
                .disabled(!isValidInput || isSaving)
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 12)
            }
            .sheet(isPresented: $showingLocalAgents) {
                LocalAgentsSettingsView(model: model)
                    .frame(minWidth: 540, minHeight: 460)
            }
            .tabItem {
                Label(I18n.tr("连接", "Connection"), systemImage: "antenna.radiowaves.left.and.right")
            }
            .keyboardShortcut("1", modifiers: .command)
                .tag(0)

            // 本地 Agent（macos-agents）：设备级 CLI 配置，与聊天界面无关。
            LocalAgentsSettingsView(model: model)
                .tabItem {
                    Label(I18n.tr("本地 Agent", "Local Agents"), systemImage: "person.crop.square.and.at.rectangle")
                }
                .keyboardShortcut("2", modifiers: .command)
                .tag(1)

            // 模型与能力（macos-models-capabilities）：服务商/key/模型目录与团队能力库。
            ModelsAndCapabilitiesTab(model: model)
                .tabItem {
                    Label(I18n.tr("模型与能力", "Models & Capabilities"), systemImage: "cpu")
                }
                .keyboardShortcut("3", modifiers: .command)
                .tag(2)

            // 偏好（macos-prefs-appearance）：团队偏好（set-prefs）与本机外观/语言。
            PrefsTabView(model: model)
                .tabItem {
                    Label(I18n.tr("偏好", "Preferences"), systemImage: "paintpalette")
                }
                .keyboardShortcut("4", modifiers: .command)
                .tag(3)

            // 密钥与连接器（macos-secrets-connectors）：密钥（secret-*）与连接器/邮箱（connector-*/mail-*）。
            SecretsConnectorsView(model: model)
                .tabItem {
                    Label(I18n.tr("密钥与连接器", "Keys & Connectors"), systemImage: "key")
                }
                .keyboardShortcut("5", modifiers: .command)
                .tag(4)

            // 关于 DS Bot（macos-system-about）：远端版本/更新/诊断。与本应用自身信息（连接页）区分。
            SystemAboutView(model: model)
                .tabItem {
                    Label(I18n.tr("关于 DS Bot", "About DS Bot"), systemImage: "info.circle")
                }
                .keyboardShortcut("6", modifiers: .command)
                .tag(5)
        }
        .frame(minWidth: 640, idealWidth: 720, minHeight: 440)
        // 团队外观偏好生效（macos-design-tokens）：设置窗口与主窗口共用同一 TeamPrefs 强调色与主题背景。
        .tint(colorFromRgb(TeamPrefs.currentPalette(model.snapshot.stateRaw, dark: colorScheme == .dark).accent))
        .background(colorFromRgb(TeamPrefs.currentPalette(model.snapshot.stateRaw, dark: colorScheme == .dark).bg))
        .background(SettingsWindowAccessor(box: windowBox))
        .onAppear {
            draftUrl = model.snapshot.cleanUrl ?? ""
            saveError = nil
            diagDraft = model.configuredDiagnosticsEndpoint ?? ""
            diagSaveError = nil
        }
        .onChange(of: draftUrl) { _, _ in
            saveError = nil
        }
        .onChange(of: diagDraft) { _, _ in
            diagSaveError = nil
        }
    }

    /// 诊断端点草稿实时校验：与存储层同一校验口径，仅合法 https 地址可保存；空值不显示原因。
    private var diagDraftIsValid: Bool {
        DiagnosticsEndpointConfig.validate(diagDraft) != nil
    }

    private var diagLiveError: String? {
        guard !diagDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, !diagDraftIsValid else { return nil }
        return I18n.tr("诊断上报端点仅接受合法 https 地址", "The diagnostics endpoint only accepts valid https addresses")
    }

    private func saveDiagnostics() {
        guard diagDraftIsValid else { return }
        if let saved = model.saveDiagnosticsEndpoint(diagDraft) {
            diagDraft = saved
            diagSaveError = nil
        } else {
            diagSaveError = I18n.tr("诊断端点保存失败，请检查地址后重试", "Failed to save the diagnostics endpoint; check the address and retry")
        }
    }

    private func submit() {
        guard !isSaving else { return }
        let candidate = draftUrl
        isSaving = true
        saveError = nil
        Task { @MainActor in
            let outcome = await model.saveSettingsUrl(candidate)
            isSaving = false
            switch outcome {
            case .saved, .unchanged:
                // 草稿只留已保存的干净地址：窗口若未能关闭，带 token 的输入也不继续显示在界面上。
                draftUrl = (try? HarnessUrl.normalize(candidate)) ?? ""
                closeSettingsWindow()
            case .failed(let message):
                saveError = message
            }
        }
    }

    private func closeSettingsWindow() {
        if let window = windowBox.window {
            window.close()
        } else {
            dismiss()
        }
    }

    private func statusColor(_ status: MacosConnectionStatus) -> Color {
        switch status {
        case .online:
            return .green
        case .connecting, .reconnecting:
            return .orange
        case .disconnected, .authExpired, .forbiddenHost:
            return .red
        }
    }
}


