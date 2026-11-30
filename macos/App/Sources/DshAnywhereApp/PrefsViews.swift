import DshCore
import Observation
import SwiftUI

// MARK: - 偏好（macos-prefs-appearance）

/// 本机偏好（外观与语言）存取：Application Support JSON，跨启动保持；语言驱动 DshCore I18n。
@MainActor
@Observable
final class LocalPrefsModel {
    enum Appearance: String, Codable, CaseIterable {
        case system
        case light
        case dark
    }

    enum Language: String, Codable, CaseIterable {
        case system
        case zh
        case en
    }

    private(set) var appearance: Appearance = .system
    private(set) var language: Language = .system

    private static var fileURL: URL {
        NativeDataDirectory.url.appendingPathComponent("local-prefs.json")
    }

    /// 语言切换的渲染版本号：根视图读取一次即随切换整树重算（I18n.tr 非观察对象）。
    private(set) var languageTick = 0

    init() {
        load()
        apply()
    }

    /// 系统首选语言解析（对齐 Android PhonePrefs：zh 前缀 → 中文，否则英文）。
    static func systemLanguage() -> Language {
        let preferred = Locale.preferredLanguages.first ?? "en"
        return preferred.lowercased().hasPrefix("zh") ? .zh : .en
    }

    private func load() {
        guard let data = try? Data(contentsOf: Self.fileURL),
              let o = try? JSONSerialization.jsonObject(with: data) as? [String: String] else { return }
        appearance = o["appearance"].flatMap(Appearance.init(rawValue:)) ?? .system
        language = o["language"].flatMap(Language.init(rawValue:)) ?? .system
    }

    func setAppearance(_ next: Appearance) {
        appearance = next
        save()
        apply()
    }

    func setLanguage(_ next: Language) {
        language = next
        save()
        apply()
    }

    private func save() {
        // 首次运行数据目录可能尚不存在：先确保目录再原子写（0600 语义交由默认 umask + 单用户目录）
        try? FileManager.default.createDirectory(at: NativeDataDirectory.url, withIntermediateDirectories: true)
        let payload: [String: String] = ["appearance": appearance.rawValue, "language": language.rawValue]
        if let data = try? JSONSerialization.data(withJSONObject: payload) {
            try? data.write(to: Self.fileURL, options: .atomic)
        }
    }

    /// 应用：外观写 NSApp.appearance；语言写 DshCore I18n（跟随系统 = 按系统首选解析，重进应用时跟随）。
    private func apply() {
        switch appearance {
        case .system: NSApp?.appearance = nil
        case .light: NSApp?.appearance = NSAppearance(named: .aqua)
        case .dark: NSApp?.appearance = NSAppearance(named: .darkAqua)
        }
        switch language {
        case .system:
            let resolved: I18n.Lang = Self.systemLanguage() == .zh ? .zh : .en
            I18n.source = { resolved }
        case .zh:
            I18n.source = { .zh }
        case .en:
            I18n.source = { .en }
        }
        languageTick += 1
    }
}

/// 「偏好」分页：分段 团队/本机。团队段各控件经 set-prefs 只发被修改键；本机段外观与语言。
struct PrefsTabView: View {
    @Bindable var model: AppSessionModel
    @State private var section = 0
    @State private var local = LocalPrefsModel()

    var body: some View {
        VStack(spacing: 0) {
            Picker("", selection: $section) {
                Text(I18n.tr("团队", "Team")).tag(0)
                Text(I18n.tr("本机", "This Mac")).tag(1)
            }
            .pickerStyle(.segmented)
            .padding(.horizontal, 12)
            .padding(.top, 8)
            Divider().padding(.top, 6)
            if section == 0 {
                TeamPrefsView(model: model)
            } else {
                LocalPrefsView(local: local)
            }
        }
    }
}

/// 团队偏好：主题/强调色/布局/动画/Enter/默认模型/记忆自动召回/记忆上限/转后台秒数；只发被修改键。
private struct TeamPrefsView: View {
    @Bindable var model: AppSessionModel
    @State private var error: String?
    @State private var inFlight: Set<String> = []
    /// 记忆上限三个输入框的草稿（提交前本地校验）。
    @State private var limitDrafts: [TeamPrefs.MemoryScope: String] = [:]
    @State private var bgDraft: String? = nil

    private var prefs: TeamPrefs.Prefs {
        TeamPrefs.decode(model.snapshot.stateRaw) ?? TeamPrefs.defaults
    }

    var body: some View {
        Form {
            Section {
                Text(I18n.tr("这些偏好保存在团队里，所有设备一致；明暗外观在本机偏好里设置。",
                             "These preferences live with the team and follow every device; light or dark is set per device."))
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            if let error {
                Section { Text(error).foregroundStyle(.red) }
            }
            themeSection
            accentSection
            layoutSection
            modelSection
            advancedSection
        }
        .formStyle(.grouped)
        .frame(minWidth: 560, minHeight: 520)
    }

    private var themeSection: some View {
        Section(I18n.tr("主题", "Theme")) {
            Picker("", selection: themeBinding) {
                ForEach(themeChoices, id: \.self) { id in
                    Text(TeamPrefs.themeLabel(id)).tag(id)
                }
            }
            .pickerStyle(.segmented)
        }
    }

    private var accentSection: some View {
        Section(I18n.tr("强调色", "Accent")) {
            // 深色下按网页端 darkAccent 用第二色渲染（发送值仍是首色，深色映射由配色计算处理）
            HStack(spacing: 8) {
                ForEach(TeamPrefs.accents, id: \.name) { ink in
                    Button {
                        act("prefs:accent", TeamPrefs.Requests.accent(prefs.accent == ink.light ? nil : ink.light))
                    } label: {
                        Circle()
                            .fill(Color(hex: colorScheme == .dark ? ink.dark : ink.light))
                                .frame(width: 20, height: 20)
                                .overlay {
                                    if prefs.accent == ink.light {
                                        Circle().strokeBorder(Color.primary, lineWidth: 2).padding(2)
                                    }
                                }
                        }
                        .buttonStyle(.plain)
                        .help(TeamPrefs.accentLabel(ink.name))
                    }
                if let accent = prefs.accent, TeamPrefs.presetAccent(accent) == nil {
                    Circle().fill(Color(hex: accent)).frame(width: 20, height: 20)
                        .overlay { Circle().strokeBorder(Color.primary, lineWidth: 2).padding(2) }
                        .help(I18n.tr("自定义", "Custom"))
                }
                Spacer()
                if prefs.accent != nil {
                    Button(I18n.tr("清除", "Clear")) {
                        act("prefs:accent", TeamPrefs.Requests.accent(nil))
                    }
                }
            }
        }
    }

    private var layoutSection: some View {
        Section(I18n.tr("消息与动画", "Messages and motion")) {
            Picker(I18n.tr("消息布局", "Message layout"), selection: layoutBinding) {
                Text(TeamPrefs.layoutLabel("bubble")).tag("bubble")
                Text(TeamPrefs.layoutLabel("flat")).tag("flat")
            }
            Picker(I18n.tr("头像动画", "Avatar motion"), selection: motionBinding) {
                Text(TeamPrefs.motionLabel("normal")).tag("normal")
                Text(TeamPrefs.motionLabel("quiet")).tag("quiet")
                Text(TeamPrefs.motionLabel("lively")).tag("lively")
            }
            .pickerStyle(.radioGroup)
            Toggle(I18n.tr("按 Enter 直接发送", "Enter sends the message"), isOn: enterBinding)
        }
    }

    @Environment(\.colorScheme) private var colorScheme

    /// 主题候选：四内置 + 远端未知的当前值（回退标签，避免无效选择）。
    private var themeChoices: [String] {
        TeamPrefs.themeIds.contains(prefs.theme) ? TeamPrefs.themeIds : TeamPrefs.themeIds + [prefs.theme]
    }

    private var themeBinding: Binding<String> {
        Binding<String>(get: { prefs.theme }, set: { v in
            guard v != prefs.theme else { return }
            act("prefs:theme", TeamPrefs.Requests.theme(v))
        })
    }

    private var layoutBinding: Binding<String> {
        Binding<String>(get: { prefs.layout }, set: { v in
            guard v != prefs.layout else { return }
            act("prefs:layout", TeamPrefs.Requests.layout(v))
        })
    }

    private var motionBinding: Binding<String> {
        Binding<String>(get: { prefs.motion }, set: { v in
            guard v != prefs.motion else { return }
            act("prefs:motion", TeamPrefs.Requests.motion(v))
        })
    }

    private var enterBinding: Binding<Bool> {
        Binding<Bool>(get: { prefs.enterToSend }, set: { v in
            guard v != prefs.enterToSend else { return }
            act("prefs:enter", TeamPrefs.Requests.enterToSend(v))
        })
    }

    private var recallBinding: Binding<Bool> {
        Binding<Bool>(get: { prefs.memoryAutoRecall }, set: { v in
            guard v != prefs.memoryAutoRecall else { return }
            act("prefs:recall", TeamPrefs.Requests.memoryAutoRecall(v))
        })
    }

    private var defaultModelBinding: Binding<String> {
        Binding<String>(
            get: { prefs.defaultBotModel ?? "" },
            set: { ref in
                let next = ref.isEmpty ? nil : ref
                guard next != prefs.defaultBotModel else { return }
                act("prefs:model", TeamPrefs.Requests.defaultBotModel(next))
            }
        )
    }

    /// 目录中的可选模型（过滤本地 Agent：defaultBotModel 拒绝 local-* 路由）。
    private var modelChoices: [(provider: String, ref: String, name: String)] {
        BotManage.models(model.snapshot.stateRaw).flatMap { group in
            group.models
                .filter { BotManage.engineOf($0.ref) == "model" }
                .map { (provider: group.providerName, ref: $0.ref, name: $0.name) }
        }
    }

    private var modelSection: some View {
        Section(I18n.tr("新 Bot 默认模型", "Default model for new Bots")) {
            Picker(I18n.tr("模型", "Model"), selection: defaultModelBinding) {
                Text(I18n.tr("跟随 DSH 默认", "Follow DSH default")).tag("")
                ForEach(Array(Set(modelChoices.map(\.provider))).sorted(), id: \.self) { provider in
                    Section(provider) {
                        ForEach(modelChoices.filter { $0.provider == provider }, id: \.ref) { m in
                            Text(m.name).tag(m.ref)
                        }
                    }
                }
                // 当前值不在目录（如已下线的模型）：补回退项避免无效选择
                if let current = prefs.defaultBotModel, !modelChoices.contains(where: { $0.ref == current }) {
                    Text(current).tag(current)
                }
            }
        }
    }

    private var advancedSection: some View {
        Section(I18n.tr("高级", "Advanced")) {
            Toggle(I18n.tr("自动带上相关记忆", "Auto recall relevant memories"), isOn: recallBinding)
            ForEach(TeamPrefs.MemoryScope.allCases, id: \.self) { scope in
                limitRow(scope)
            }
            if let problem = firstLimitProblem {
                Text(problem).font(.caption).foregroundStyle(.red)
            }
            backgroundRow
            if let problem = bgProblem {
                Text(problem).font(.caption).foregroundStyle(.red)
            }
            if prefs.hasCustomAdvanced {
                Button(I18n.tr("还原高级项为默认", "Reset advanced to defaults")) {
                    act("prefs:reset", TeamPrefs.Requests.resetAdvanced()) {
                        limitDrafts = [:]
                        bgDraft = nil
                    }
                }
            }
        }
        .onAppear { syncDrafts() }
        .onChange(of: prefs.memoryLimits) { _, _ in syncDrafts() }
        .onChange(of: prefs.backgroundAfterSec) { _, _ in if bgDraft == nil { syncDrafts() } }
    }

    /// 草稿与远端值同步：未编辑的框跟随远端更新；已编辑（含非法输入）的保留待用户处理。
    private func syncDrafts() {
        for scope in TeamPrefs.MemoryScope.allCases {
            if limitDrafts[scope] == nil || limitDrafts[scope] == String(prefs.memoryLimits.of(scope)) {
                limitDrafts[scope] = nil
            }
        }
        if let raw = bgDraft, case .valid(let n) = TeamPrefs.parseBackgroundAfterSec(raw), n == prefs.backgroundAfterSec {
            bgDraft = nil
        }
    }

    private func limitRow(_ scope: TeamPrefs.MemoryScope) -> some View {
        HStack {
            Text(TeamPrefs.memoryScopeLabel(scope))
            Spacer()
            TextField("", text: bindingFor(scope))
                .textFieldStyle(.roundedBorder)
                .frame(width: 110)
                .onSubmit { submitLimit(scope) }
            Button(I18n.tr("保存", "Save")) { submitLimit(scope) }
                .disabled(limitProblem(scope) != nil)
                .buttonStyle(.link)
        }
    }

    private var backgroundRow: some View {
        HStack {
            Text(I18n.tr("命令转后台等待（秒）", "Wait before commands go to the background (s)"))
            Spacer()
            TextField("", text: Binding(
                get: { bgDraft ?? String(prefs.backgroundAfterSec) },
                set: { bgDraft = $0 }
            ))
                .textFieldStyle(.roundedBorder)
                .frame(width: 110)
                .onSubmit { submitBackground() }
            Button(I18n.tr("保存", "Save")) { submitBackground() }
                .disabled(bgProblem != nil || bgUnchanged)
                .buttonStyle(.link)
        }
    }

    private var bgUnchanged: Bool {
        guard let raw = bgDraft else { return true }
        if case .valid(let n) = TeamPrefs.parseBackgroundAfterSec(raw) { return n == prefs.backgroundAfterSec }
        return false
    }

    private func bindingFor(_ scope: TeamPrefs.MemoryScope) -> Binding<String> {
        Binding(
            get: { limitDrafts[scope] ?? String(prefs.memoryLimits.of(scope)) },
            set: { limitDrafts[scope] = $0.isEmpty ? nil : $0 }
        )
    }

    private func limitProblem(_ scope: TeamPrefs.MemoryScope) -> String? {
        guard let raw = limitDrafts[scope] else { return nil }
        if case .invalid(let message) = TeamPrefs.parseMemoryLimit(raw) { return message }
        return nil
    }

    private var firstLimitProblem: String? {
        for scope in TeamPrefs.MemoryScope.allCases {
            if let p = limitProblem(scope) { return p }
        }
        return nil
    }

    private var bgProblem: String? {
        guard let raw = bgDraft else { return nil }
        if case .invalid(let message) = TeamPrefs.parseBackgroundAfterSec(raw) { return message }
        return nil
    }

    private func submitLimit(_ scope: TeamPrefs.MemoryScope) {
        guard let raw = limitDrafts[scope], case .valid(let n) = TeamPrefs.parseMemoryLimit(raw),
              n != prefs.memoryLimits.of(scope) else { return }
        act("prefs:limit:\(scope.key)", TeamPrefs.Requests.memoryLimit(scope, n)) {
            limitDrafts[scope] = nil
        }
    }

    private func submitBackground() {
        guard let raw = bgDraft, case .valid(let n) = TeamPrefs.parseBackgroundAfterSec(raw),
              n != prefs.backgroundAfterSec else { return }
        act("prefs:background", TeamPrefs.Requests.backgroundAfterSec(n)) {
            bgDraft = nil
        }
    }

    /// set-prefs：只发被修改键；成功后补拉 state（prefs 不在 SSE live 键内）；失败显示服务端原因。
    private func act(_ key: String, _ payloadJson: String, done: (() -> Void)? = nil) {
        guard !inFlight.contains(key) else { return }
        inFlight.insert(key)
        error = nil
        Task {
            defer { inFlight.remove(key) }
            let result = await model.chatAction(endpoint: "set-prefs", payloadJson: payloadJson)
            switch result {
            case .ok:
                await model.refreshState()
                done?()
            case .botError(let code, let message):
                error = BotManage.errorText(code: code, message: message)
            case .failure:
                error = BotManage.errorText(code: nil, message: nil)
            }
        }
    }
}

extension Color {
    /// 0xRRGGBB → Color（DshCore 纯逻辑不进 SwiftUI，App 层换算）。
    init(hex: Int) {
        self.init(
            red: Double((hex >> 16) & 0xFF) / 255.0,
            green: Double((hex >> 8) & 0xFF) / 255.0,
            blue: Double(hex & 0xFF) / 255.0
        )
    }

    init(hex: String) {
        let raw = hex.hasPrefix("#") ? String(hex.dropFirst()) : hex
        self.init(hex: Int(raw, radix: 16) ?? 0)
    }
}

/// 本机偏好：外观三选（跟随系统/浅色/深色）与语言三选（跟随系统/简体中文/English），即时生效。
private struct LocalPrefsView: View {
    @Bindable var local: LocalPrefsModel

    var body: some View {
        Form {
            Section(I18n.tr("外观", "Appearance")) {
                Picker(I18n.tr("窗口外观", "Window appearance"), selection: Binding(
                    get: { local.appearance },
                    set: { local.setAppearance($0) }
                )) {
                    Text(I18n.tr("跟随系统", "Match system")).tag(LocalPrefsModel.Appearance.system)
                    Text(I18n.tr("浅色", "Light")).tag(LocalPrefsModel.Appearance.light)
                    Text(I18n.tr("深色", "Dark")).tag(LocalPrefsModel.Appearance.dark)
                }
                .pickerStyle(.radioGroup)
            }
            Section(I18n.tr("语言", "Language")) {
                Picker("", selection: Binding(
                    get: { local.language },
                    set: { local.setLanguage($0) }
                )) {
                    Text(I18n.tr("跟随系统", "Match system")).tag(LocalPrefsModel.Language.system)
                    Text("简体中文").tag(LocalPrefsModel.Language.zh)
                    Text("English").tag(LocalPrefsModel.Language.en)
                }
                .pickerStyle(.radioGroup)
                Text(I18n.tr("切换立即生效并保持；团队偏好在所有设备上一致。", "Applies right away and stays; team preferences stay the same on every device."))
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
        .formStyle(.grouped)
        .frame(minWidth: 560, minHeight: 520)
    }
}
