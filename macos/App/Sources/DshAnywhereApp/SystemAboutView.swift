import DshCore
import Observation
import SwiftUI

// MARK: - 关于 DS Bot（macos-system-about）

/// 「关于 DS Bot」分页：远端 DS-Bot 与 dsh 版本、基准比对、更新检查与安装（二次确认+2s 轮询）、
/// 链接与星数、诊断报告与日志（只在内存显示）。安装端点不自动重试；被拒显示服务端原因。
struct SystemAboutView: View {
    @Bindable var model: AppSessionModel
    @State private var load: Load = .loading
    @State private var error: String?
    @State private var info: String?
    @State private var inFlight: Set<String> = []
    @State private var stars: Int?
    @State private var report: DsbotSystem.Report?
    @State private var reportError: String?
    @State private var logShown = false
    @State private var logText: String?
    @State private var confirmingInstall: DsbotSystem.Button?
    @State private var confirmingDshInstall = false
    @State private var confirmingClear = false
    @State private var pollTask: Task<Void, Never>?
    /// 应答代次：update-check 慢端点（8s+）乱序返回时丢弃过期应答（对齐 Android gen）。
    @State private var gen = 0

    enum Load: Equatable {
        case loading
        case unsupported
        case failed(String)
        case ok(DsbotSystem.Update)
    }

    private var now: Int64 { Int64(Date().timeIntervalSince1970 * 1000) }
    private var zone: TimeZone { TimeZone.current }
    private var update: DsbotSystem.Update? {
        if case .ok(let u) = load { return u }
        return nil
    }

    var body: some View {
        Form {
            if let error {
                Section { Text(error).foregroundStyle(.red) }
            }
            switch load {
            case .loading:
                Section { HStack { ProgressView().controlSize(.small); Text(I18n.tr("读取中…", "Loading…")) } }
            case .unsupported:
                Section { Text(I18n.tr("此远端不支持版本与诊断端点。", "This server does not offer version and diagnostics endpoints.")) }
            case .failed(let text):
                Section {
                    Text(text).foregroundStyle(.red)
                    Button(I18n.tr("重试", "Try again")) { check(fresh: true) }
                }
            case .ok(let u):
                versionSection(u)
                if DsbotSystem.showsDsh(u.dsh), let dsh = u.dsh {
                    dshSection(dsh)
                }
                diagnosticsSection
            }
        }
        .formStyle(.grouped)
        .frame(minWidth: 560, minHeight: 560)
        .onAppear {
            if case .loading = load { check(fresh: false) }
        }
        .onDisappear {
            pollTask?.cancel()
            pollTask = nil
        }
        .onChange(of: DsbotSystem.installing(update)) { _, installing in
            if installing {
                startPolling()
            } else {
                pollTask?.cancel()
                pollTask = nil
            }
        }
    }

    // ---- 版本区 ----

    private func versionSection(_ u: DsbotSystem.Update) -> some View {
        Section(I18n.tr("版本与更新", "Version and updates")) {
            let row = DsbotSystem.botRow(u.bot, now: now, zone: zone)
            if let current = u.bot.current {
                LabelValue(key: "DS-Bot", value: current)
            }
            Text(DsbotSystem.baselineText(DsbotSystem.baseline(u)))
                .font(.caption)
                .foregroundStyle(DsbotSystem.baseline(u) == .mismatched ? Color.orange : Color.secondary)
            if let hint = row.hint {
                Text(hint).font(.caption).foregroundStyle(.secondary)
            }
            botButtons(u, row)
            linksRow(u)
        }
    }

    @ViewBuilder
    private func botButtons(_ u: DsbotSystem.Update, _ row: DsbotSystem.Row) -> some View {
        switch row.button {
        case .check, .checkDisabled:
            Button(I18n.tr("检查更新", "Check for updates")) { check(fresh: true) }
                .disabled(row.button == .checkDisabled || busy("sys:check"))
        case .install, .retry:
            if confirmingInstall == row.button {
                ManageInlineConfirm(
                    title: I18n.tr("更新 DS-Bot？", "Update DS Bot?"),
                    text: I18n.tr("安装期间服务可能重启，所有会话会失效并需要重新连接。", "The service may restart; every session ends and needs reconnecting."),
                    confirmLabel: I18n.tr("更新", "Update"),
                    onConfirm: {
                        confirmingInstall = nil
                        act("sys:install", "update-install", DsbotSystem.Requests.install())
                    },
                    onCancel: { confirmingInstall = nil }
                )
            } else {
                Button(row.button == .retry ? I18n.tr("重试更新", "Retry update") : I18n.tr("更新", "Update")) {
                    confirmingInstall = row.button
                }
                .disabled(busy("sys:install"))
            }
        case .installing:
            HStack(spacing: 6) { ProgressView().controlSize(.mini); Text(I18n.tr("正在安装…", "Installing…")).font(.caption) }
        case .none:
            EmptyView()
        }
    }

    @ViewBuilder
    private func linksRow(_ u: DsbotSystem.Update) -> some View {
        if u.bot.repoUrl != nil || u.bot.notesUrl != nil {
            HStack(spacing: 12) {
                if let repo = u.bot.repoUrl {
                    Button(I18n.tr("仓库", "Repository") + (stars.map { " ★ \(DsbotSystem.starText($0))" } ?? "")) {
                        if let url = URL(string: repo) { NSWorkspace.shared.open(url) }
                    }
                    .buttonStyle(.link).font(.caption)
                    .task { await fetchStars() }
                }
                if let notes = u.bot.notesUrl {
                    Button(I18n.tr("发行说明", "Release notes")) {
                        if let url = URL(string: notes) { NSWorkspace.shared.open(url) }
                    }
                    .buttonStyle(.link).font(.caption)
                }
                Spacer()
            }
        }
    }

    // ---- dsh 区 ----

    private func dshSection(_ dsh: DsbotSystem.DshUpdate) -> some View {
        Section("DSH") {
            LabelValue(key: "DSH", value: dsh.current ?? "")
            let row = DsbotSystem.dshRow(dsh)
            if let hint = row.hint {
                Text(hint).font(.caption).foregroundStyle(.secondary)
            }
            switch row.button {
            case .install, .retry:
                if confirmingDshInstall {
                    ManageInlineConfirm(
                        title: I18n.tr("更新 DSH？", "Update DSH?"),
                        text: I18n.tr("安装期间服务可能重启，所有会话会失效并需要重新连接。", "The service may restart; every session ends and needs reconnecting."),
                        confirmLabel: I18n.tr("更新", "Update"),
                        onConfirm: {
                            confirmingDshInstall = false
                            act("sys:dsh-install", "dsh-update-install", DsbotSystem.Requests.dshInstall())
                        },
                        onCancel: { confirmingDshInstall = false }
                    )
                } else {
                    Button(row.button == .retry ? I18n.tr("重试更新", "Retry update") : I18n.tr("更新", "Update")) {
                        confirmingDshInstall = true
                    }
                    .disabled(busy("sys:dsh-install"))
                }
            case .installing:
                HStack(spacing: 6) { ProgressView().controlSize(.mini); Text(I18n.tr("正在安装…", "Installing…")).font(.caption) }
            default:
                EmptyView()
            }
        }
    }

    // ---- 诊断区 ----

    private var diagnosticsSection: some View {
        Section(I18n.tr("诊断", "Diagnostics")) {
            if let reportError {
                Text(reportError).foregroundStyle(.red)
            }
            if let report {
                ForEach(Array(DsbotSystem.factLines(report.facts).enumerated()), id: \.offset) { _, fact in
                    LabelValue(key: fact.0, value: fact.1)
                }
                if report.entries.isEmpty {
                    Text(I18n.tr("没有错误记录", "No errors recorded")).font(.caption).foregroundStyle(.secondary)
                } else {
                    Text(I18n.tr("最近 \(report.entries.count) 条（共 \(report.total)）", "\(report.entries.count) recent (total \(report.total))"))
                        .font(.caption).foregroundStyle(.secondary)
                    ForEach(Array(report.entries.enumerated()), id: \.offset) { _, e in
                        entryRow(e)
                    }
                }
            } else if reportError == nil {
                Button(I18n.tr("读取诊断报告", "Load diagnostics report")) { loadReport() }
                    .disabled(busy("sys:diagnostics"))
            }
            Toggle(I18n.tr("查看诊断日志", "View diagnostics log"), isOn: $logShown)
                .onChange(of: logShown) { _, shown in
                    if shown && logText == nil { loadLog() }
                }
            if logShown, let logText {
                ScrollView {
                    Text(logText).font(.system(.caption, design: .monospaced)).textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .frame(maxHeight: 220)
                HStack {
                    Button(I18n.tr("复制日志", "Copy log")) {
                        NSPasteboard.general.clearContents()
                        NSPasteboard.general.setString(logText, forType: .string)
                        info = I18n.tr("已复制。", "Copied.")
                    }
                    .buttonStyle(.link).font(.caption)
                    Spacer()
                }
            }
            if confirmingClear {
                ManageInlineConfirm(
                    title: I18n.tr("清理诊断日志？", "Clear the diagnostics log?"),
                    text: I18n.tr("远端保存的错误记录会被删除，不能恢复。", "The errors kept on the server are deleted; this cannot be undone."),
                    confirmLabel: I18n.tr("清理", "Clear"),
                    onConfirm: {
                        confirmingClear = false
                        act("sys:clear", "diagnostics-clear", DsbotSystem.Requests.clear()) {
                            report = nil
                            logText = nil
                            logShown = false
                            info = I18n.tr("已清理。", "Cleared.")
                        }
                    },
                    onCancel: { confirmingClear = false }
                )
            } else {
                Button(I18n.tr("清理诊断日志…", "Clear diagnostics log…"), role: .destructive) { confirmingClear = true }
            }
            if let info {
                Text(info).font(.caption).foregroundStyle(.secondary)
            }
        }
    }

    private func entryRow(_ e: DsbotSystem.Entry) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 6) {
                Image(systemName: e.level == "warn" ? "exclamationmark.triangle" : "xmark.octagon")
                    .font(.caption2)
                    .foregroundStyle(e.level == "warn" ? Color.orange : Color.red)
                Text(DsbotSystem.entrySummary(e)).font(.caption).lineLimit(2)
                Spacer()
                if let tag = DsbotSystem.codeTag(e) {
                    Text(tag).font(.caption2).monospaced().foregroundStyle(.secondary)
                }
            }
            Text(DsbotSystem.entryMeta(e, now: now, zone: zone)).font(.caption2).foregroundStyle(.secondary)
        }
        .padding(.vertical, 1)
    }

    // ---- 动作 ----

    private func busy(_ key: String) -> Bool { inFlight.contains(key) }

    private func check(fresh: Bool) {
        guard !busy("sys:check") else { return }
        inFlight.insert("sys:check")
        error = nil
        gen += 1
        let mine = gen
        Task {
            defer { inFlight.remove("sys:check") }
            let result = await model.chatAction(endpoint: "update-check", payloadJson: DsbotSystem.Requests.check(fresh: fresh))
            guard mine == gen else { return } // 过期应答丢弃
            switch result {
            case .ok(let value):
                if let u = DsbotSystem.decodeUpdate(value) {
                    applyUpdate(u)
                } else {
                    load = .failed(BotManage.errorText(code: nil, message: nil))
                }
            case .botError(let code, let message) where code == "bot/not-found":
                load = .unsupported
            case .botError(let code, let message):
                // 已有内容时保留视图只显错误行（对齐 Android check 失败不换页）
                if case .ok = load {
                    error = BotManage.errorText(code: code, message: message)
                } else {
                    load = .failed(BotManage.errorText(code: code, message: message))
                }
            case .failure:
                if case .ok = load {
                    error = BotManage.errorText(code: nil, message: nil)
                } else {
                    load = .failed(BotManage.errorText(code: nil, message: nil))
                }
            }
        }
    }

    /// 应用更新视图：按目标合并（保留另一侧子视图与基准，避免安装应答缺 dsh 时闪「无法判断」）。
    private func applyUpdate(_ u: DsbotSystem.Update) {
        if case .ok(let current) = load {
            let merged = DsbotSystem.Update(
                bot: u.bot.current != nil ? u.bot : current.bot,
                dsh: u.dsh ?? current.dsh
            )
            load = .ok(merged)
        } else {
            load = .ok(u)
        }
        if DsbotSystem.installing(update) { startPolling() }
    }

    /// 安装中约 2 秒单飞轮询 update-check（仅页面可见时；onDisappear 取消）。
    private func startPolling() {
        guard pollTask == nil else { return }
        pollTask = Task { @MainActor in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: UInt64(DsbotSystem.pollMs) * 1_000_000)
                guard !Task.isCancelled else { return }
                await pollOnce()
            }
        }
    }

    private func pollOnce() async {
        guard !busy("sys:poll") else { return }
        inFlight.insert("sys:poll")
        defer { inFlight.remove("sys:poll") }
        // 轮询用非 fresh：让服务端走 10 分钟缓存，避免每 2 秒强制外呼（上游 wakeUpdate 语义）
        let result = await model.chatAction(endpoint: "update-check", payloadJson: DsbotSystem.Requests.check(fresh: false))
        guard case .ok(let value) = result, let u = DsbotSystem.decodeUpdate(value) else { return }
        applyUpdate(u)
    }

    private func fetchStars() async {
        guard stars == nil, !busy("sys:stars") else { return }
        inFlight.insert("sys:stars")
        defer { inFlight.remove("sys:stars") }
        let result = await model.chatAction(endpoint: "repo-stars", payloadJson: DsbotSystem.Requests.stars())
        if case .ok(let value) = result {
            stars = DsbotSystem.stars(value)
        }
    }

    private func loadReport() {
        guard !busy("sys:diagnostics") else { return }
        inFlight.insert("sys:diagnostics")
        reportError = nil
        Task {
            defer { inFlight.remove("sys:diagnostics") }
            let result = await model.chatAction(endpoint: "diagnostics", payloadJson: DsbotSystem.Requests.diagnostics(lang: I18n.lang))
            switch result {
            case .ok(let value):
                if let r = DsbotSystem.decodeReport(value) {
                    report = r
                } else {
                    reportError = BotManage.errorText(code: nil, message: nil)
                }
            case .botError(let code, let message):
                reportError = BotManage.errorText(code: code, message: message)
            case .failure:
                reportError = BotManage.errorText(code: nil, message: nil)
            }
        }
    }

    private func loadLog() {
        Task {
            let result = await model.chatAction(endpoint: "diagnostics-log", payloadJson: DsbotSystem.Requests.log())
            if case .ok(let value) = result, let text = DsbotSystem.logText(value) {
                logText = text
            } else {
                logText = I18n.tr("读取失败", "Could not load the log")
            }
        }
    }

    /// 安装/清理写：成功后按动作各自刷新（安装走轮询读回；清理清本地缓存）；失败显示服务端原因。
    private func act(_ key: String, _ endpoint: String, _ payloadJson: String, done: (() -> Void)? = nil) {
        guard !inFlight.contains(key) else { return }
        inFlight.insert(key)
        error = nil
        info = nil
        Task {
            defer { inFlight.remove(key) }
            let result = await model.chatAction(endpoint: endpoint, payloadJson: payloadJson)
            switch result {
            case .ok(let value):
                if endpoint == "update-install" || endpoint == "dsh-update-install" {
                    gen += 1 // 安装应答立即生效：让在途检查应答过期
                    if let u = DsbotSystem.decodeUpdate(value) {
                        applyUpdate(u)
                    } else {
                        check(fresh: false) // 应答不可解码：回读一次
                    }
                }
                done?()
            case .botError(let code, let message):
                error = BotManage.errorText(code: code, message: message)
            case .failure:
                error = BotManage.errorText(code: nil, message: nil)
            }
        }
    }
}

private struct LabelValue: View {
    let key: String
    let value: String

    var body: some View {
        HStack(alignment: .firstTextBaseline) {
            Text(key).foregroundStyle(.secondary)
            Spacer()
            Text(value).monospaced()
        }
        .font(.callout)
    }
}
