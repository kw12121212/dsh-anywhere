import DshCore
import Observation
import SwiftUI

// MARK: - 模型与服务商（macos-models-capabilities）

/// 服务商页编排：读取 providers（写端点也返回同一视图，写成功直接采用并让后到的旧读取失效）；
/// efforts 复用 ManageModel 缓存；写操作单飞不自动重试，被拒显示服务端原因。
@MainActor
@Observable
final class ProvidersModel {
    enum Load {
        case loading
        case failed(String)
        case ok(ModelProviders.View)
    }

    private(set) var load: Load = .loading
    private(set) var error: String?
    private(set) var inFlight: Set<String> = []
    /// 每个展开行的模型草稿（provider id → 草稿）。
    private(set) var drafts: [String: ModelProviders.Draft] = [:]

    let model: AppSessionModel
    private var gen = 0

    init(model: AppSessionModel) {
        self.model = model
    }

    var bots: [ModelProviders.BotRef] {
        ModelProviders.bots(model.snapshot.stateRaw)
    }

    func start() {
        if case .loading = load { reload() }
    }

    func reload() {
        gen += 1
        let mine = gen
        Task { [weak self] in
            guard let self else { return }
            let result = await self.model.chatAction(endpoint: "providers", payloadJson: ModelProviders.Requests.list())
            guard mine == self.gen else { return }
            switch result {
            case .ok(let value):
                if let v = ModelProviders.decode(value) {
                    self.load = .ok(v)
                } else {
                    self.load = .failed(BotManage.errorText(code: nil, message: nil))
                }
            case .botError(let code, let message):
                self.load = .failed(BotManage.errorText(code: code, message: message))
            case .failure:
                self.load = .failed(BotManage.errorText(code: nil, message: nil))
            }
        }
    }

    func busy(_ key: String) -> Bool { inFlight.contains(key) }

    func dismissError() { error = nil }

    /// 写操作：成功后直接采用应答视图（并让在途读取失效），并补拉 state——providers 族写端点只换
    /// 模型目录（dropCatalog）不推进 revision，SSE 不会触发重取；不补拉则 Bot 的模型选择长期陈旧
    ///（tech/dsbot-api provider-endpoints；Android 写通道成功即带 modelsKey 补拉）。
    /// models 端点（刷新目录）应答只是 {modelsKey}，不是 providersView：adoptView=false 只补拉并重读。
    func act(key: String, endpoint: String, payloadJson: String, adoptView: Bool = true, done: (() -> Void)? = nil) {
        guard !inFlight.contains(key) else { return }
        inFlight.insert(key)
        error = nil
        Task { [weak self] in
            guard let self else { return }
            defer { self.inFlight.remove(key) }
            let result = await self.model.chatAction(endpoint: endpoint, payloadJson: payloadJson)
            switch result {
            case .ok(let value):
                if adoptView, let v = ModelProviders.decode(value) {
                    self.gen += 1
                    self.load = .ok(v)
                }
                await self.model.refreshState()
                done?()
            case .botError(let code, let message):
                self.error = BotManage.errorText(code: code, message: message)
            case .failure:
                self.error = BotManage.errorText(code: nil, message: nil)
            }
        }
    }

    /// 刷新模型草稿：先取最新视图（带 revision），再请端点列出模型。
    func refreshDraft(_ p: ModelProviders.Provider) {
        let key = "pv:\(p.id):refresh"
        guard !inFlight.contains(key) else { return }
        inFlight.insert(key)
        error = nil
        Task { [weak self] in
            guard let self else { return }
            defer { self.inFlight.remove(key) }
            let r1 = await self.model.chatAction(endpoint: "providers", payloadJson: ModelProviders.Requests.list())
            guard case .ok(let v1) = r1, let fresh = ModelProviders.decode(v1) else {
                if case .botError(let code, let message) = r1 {
                    self.error = BotManage.errorText(code: code, message: message)
                } else if case .failure = r1 {
                    self.error = BotManage.errorText(code: nil, message: nil)
                }
                return
            }
            self.gen += 1
            self.load = .ok(fresh)
            guard let fp = fresh.providers.first(where: { $0.id == p.id }) else {
                self.error = I18n.tr("这个服务商已不存在", "The provider is no longer available")
                return
            }
            let r2 = await self.model.chatAction(endpoint: "provider-models", payloadJson: ModelProviders.Requests.discoverStored(p.id))
            guard case .ok(let v2) = r2 else {
                if case .botError(let code, let message) = r2 {
                    self.error = BotManage.errorText(code: code, message: message)
                } else if case .failure = r2 {
                    self.error = BotManage.errorText(code: nil, message: nil)
                }
                return
            }
            // 0.4.3：provider-detail 给出当前保存着的条目与 revision，保存走 provider-save 整表替换；
            // 0.3.10 不认识该端点（Unknown endpoint）→ 无详情草稿，保存沿用 provider-models-save
            //（tech/dsbot-api provider-endpoints）。
            let r3 = await self.model.chatAction(endpoint: "provider-detail", payloadJson: ModelProviders.Requests.detail(p.id))
            var detail: ModelProviders.Detail?
            switch r3 {
            case .ok(let v3):
                guard let d = ModelProviders.decodeDetail(v3) else {
                    self.error = I18n.tr("服务端应答无法识别", "The server answer could not be read")
                    return
                }
                detail = d
            case .botError(let code, let message):
                guard ModelProviders.detailUnsupported(code: code, message: message) else {
                    self.error = BotManage.errorText(code: code, message: message)
                    return
                }
                detail = nil
            case .failure:
                self.error = BotManage.errorText(code: nil, message: nil)
                return
            }
            if let detail, !detail.canSaveModels {
                self.error = I18n.tr("这个服务商的模型不能在这里修改", "This provider's models can't be changed here")
                return
            }
            self.drafts[p.id] = ModelProviders.draftFrom(fp, ModelProviders.discovered(v2), fresh.revision, detail: detail)
        }
    }

    /// 0.4.3 保存（provider-save）：应答是服务商详情而非 providers 视图——不采用应答，
    /// 成功后重读 providers 刷新列表（重读失败提示已保存但列表未刷新）。
    func saveDetail(_ p: ModelProviders.Provider, _ d: ModelProviders.Draft) {
        let key = "pv:\(p.id):models"
        guard !inFlight.contains(key) else { return }
        guard let detail = d.detail else { return }
        inFlight.insert(key)
        error = nil
        Task { [weak self] in
            guard let self else { return }
            defer { self.inFlight.remove(key) }
            let result = await self.model.chatAction(
                endpoint: "provider-save",
                payloadJson: ModelProviders.Requests.saveDetailModels(p.id, d.revision, ModelProviders.entriesToSave(detail, d))
            )
            switch result {
            case .ok:
                self.drafts[p.id] = nil
                // provider 族写端点只换模型目录（dropCatalog）不推进 revision，SSE 不会触发重取：
                // 保存成功即补拉 state（与 act() 同理），无论后续列表重读成败
                await self.model.refreshState()
                let reread = await self.model.chatAction(endpoint: "providers", payloadJson: ModelProviders.Requests.list())
                switch reread {
                case .ok(let value):
                    if let v = ModelProviders.decode(value) {
                        self.gen += 1
                        self.load = .ok(v)
                    }
                case .botError(let code, let message):
                    self.error = I18n.tr("已保存，但刷新列表失败：", "Saved, but the list could not be refreshed: ")
                        + BotManage.errorText(code: code, message: message)
                case .failure:
                    self.error = I18n.tr("已保存，但刷新列表失败：", "Saved, but the list could not be refreshed: ")
                        + BotManage.errorText(code: nil, message: nil)
                }
            case .botError(let code, let message):
                self.error = BotManage.errorText(code: code, message: message)
            case .failure:
                self.error = BotManage.errorText(code: nil, message: nil)
            }
        }
    }

    func draft(_ id: String) -> ModelProviders.Draft? { drafts[id] }

    func toggleDraft(_ id: String, _ rowId: String) {
        guard let d = drafts[id] else { return }
        drafts[id] = d.toggle(rowId)
    }

    func cancelDraft(_ id: String) { drafts[id] = nil }
}

/// 模型与服务商子页：服务商列表（key 编辑/模型与思考强度/刷新草稿/移除）、新增（内置/自定义）、刷新模型目录。
struct ModelsProvidersView: View {
    @Bindable var model: AppSessionModel
    @State private var providers: ProvidersModel?

    var body: some View {
        NavigationStack {
            Group {
                if let providers {
                    ModelsProvidersContent(model: model, providers: providers)
                } else {
                    ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
            .navigationTitle(I18n.tr("模型与服务商", "Models & providers"))
            .onAppear {
                if providers == nil {
                    providers = ProvidersModel(model: model)
                }
                providers?.start()
            }
        }
    }
}

private struct ModelsProvidersContent: View {
    @Bindable var model: AppSessionModel
    @Bindable var providers: ProvidersModel
    @State private var openId: String?
    @State private var adding = false

    var body: some View {
        Form {
            Section {
                Text(I18n.tr("DSH 中设置的模型服务商与 API key；Bot 在详情中选用这些模型。",
                             "Model providers and API keys set up in DSH. Bots pick these models in their details."))
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            switch providers.load {
            case .loading:
                Section { HStack { ProgressView().controlSize(.small); Text(I18n.tr("读取中…", "Loading…")) } }
            case .failed(let text):
                Section {
                    Text(text).foregroundStyle(.red)
                    Button(I18n.tr("重试", "Try again")) { providers.reload() }
                }
            case .ok(let view):
                if !view.available {
                    Section { Text(I18n.tr("这个 DSH 无法设置模型服务商。", "This DSH cannot set up model providers.")) }
                } else {
                    Section {
                        Button(I18n.tr("＋ 新增服务商", "+ Add a provider")) { adding = true }
                        Button(I18n.tr("刷新模型目录", "Refresh catalog")) {
                            providers.act(key: "pv:catalog", endpoint: "models", payloadJson: ModelProviders.Requests.refreshCatalog(), adoptView: false) {
                                providers.reload()
                            }
                        }
                        .disabled(providers.busy("pv:catalog"))
                    }
                    if let error = providers.error {
                        Section { Text(error).foregroundStyle(.red) }
                    }
                    Section(I18n.tr("模型服务商 · \(view.providers.count)", "Model providers · \(view.providers.count)")) {
                        ForEach(view.providers, id: \.id) { p in
                            ProviderRowView(model: model, providers: providers, p: p, view: view,
                                            open: openId == p.id) { openId = openId == p.id ? nil : p.id }
                        }
                    }
                }
            }
        }
        .formStyle(.grouped)
        .frame(minWidth: 560, minHeight: 480)
        .sheet(isPresented: $adding) {
            ProviderAddSheet(model: model)
                .frame(minWidth: 520, minHeight: 460)
        }
    }
}

private struct ProviderRowView: View {
    @Bindable var model: AppSessionModel
    @Bindable var providers: ProvidersModel
    let p: ModelProviders.Provider
    let view: ModelProviders.View
    let open: Bool
    let onToggle: () -> Void
    @State private var keyValue = ""
    @State private var keySaved = false
    @State private var confirmingKey: Bool = false
    @State private var confirmingRemove = false
    @State private var confirmingSave = false
    @State private var effortsShown: [String: String] = [:]

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Button(action: onToggle) {
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text(p.name)
                        if p.name != p.id {
                            Text(p.id).font(.caption).monospaced().foregroundStyle(.secondary)
                        }
                    }
                    Text(hintLine)
                        .font(.caption)
                        .foregroundStyle(p.error != nil || p.key?.configured == false ? Color.red : Color.secondary)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if open {
                expanded
            }
        }
        .padding(.vertical, 2)
    }

    private var hintLine: String {
        var parts = [ModelProviders.hint(p), ModelProviders.keyText(p.key)].compactMap { $0 }
        let users = ModelProviders.users(p, providers.bots)
        if !users.isEmpty {
            parts.append(I18n.tr("使用者：", "Used by ") + users.map(\.name).joined(separator: "、"))
        }
        return parts.joined(separator: " · ")
    }

    @ViewBuilder
    private var expanded: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let error = providers.error {
                Text(error).font(.caption).foregroundStyle(.red)
            }
            keyEditor
            modelsSection
            if p.removable {
                if confirmingRemove {
                    ManageInlineConfirm(
                        title: I18n.tr("删除 \(p.name)？", "Remove \(p.name)?"),
                        text: I18n.tr("使用其模型的 Bot 需要另选模型。", "Bots on its models need another model."),
                        confirmLabel: I18n.tr("删除", "Remove"),
                        onConfirm: {
                            confirmingRemove = false
                            providers.act(key: "pv:\(p.id):remove", endpoint: "provider-remove",
                                          payloadJson: ModelProviders.Requests.remove(p.id))
                        },
                        onCancel: { confirmingRemove = false }
                    )
                } else {
                    Button(I18n.tr("删除服务商", "Remove provider"), role: .destructive) { confirmingRemove = true }
                        .disabled(providers.busy("pv:\(p.id):remove"))
                }
            }
        }
        .padding(10)
        .background(Color(nsColor: .controlBackgroundColor), in: RoundedRectangle(cornerRadius: Metrics.radiusMD))
    }

    /// key 编辑：不回显已设置值；保存成功清空输入（值不在界面状态里停留）。
    @ViewBuilder
    private var keyEditor: some View {
        if let key = p.key {
            if key.writable {
                VStack(alignment: .leading, spacing: 4) {
                    SecureField(key.configured ? I18n.tr("更换 \(p.name) API key", "Replace the \(p.name) API key") : I18n.tr("\(p.name) API key", "\(p.name) API key"),
                                text: $keyValue)
                        .disabled(providers.busy("pv:\(p.id):key"))
                        .onSubmit(saveKey)
                    if let problem = keyValue.isEmpty ? nil : ModelProviders.keyProblem(keyValue) {
                        Text(problem).font(.caption).foregroundStyle(.red)
                    }
                    if keySaved { Text(I18n.tr("已保存。", "Saved.")).font(.caption).foregroundStyle(.secondary) }
                    HStack {
                        Button(I18n.tr("保存 key", "Save key"), action: saveKey)
                            .disabled(keyValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                                      || (ModelProviders.keyProblem(keyValue) != nil)
                                      || providers.busy("pv:\(p.id):key"))
                        if key.configured {
                            if confirmingKey {
                                ManageInlineConfirm(
                                    title: I18n.tr("移除 \(p.name) 的 API key？", "Remove the API key for \(p.name)?"),
                                    text: I18n.tr("移除后使用其模型的请求会失败，直到填写新 key。", "Requests using its models fail until a new key is set."),
                                    confirmLabel: I18n.tr("移除", "Remove"),
                                    onConfirm: {
                                        confirmingKey = false
                                        providers.act(key: "pv:\(p.id):key", endpoint: "provider-key",
                                                      payloadJson: ModelProviders.Requests.clearKey(p.id))
                                    },
                                    onCancel: { confirmingKey = false }
                                )
                            } else {
                                Button(I18n.tr("移除 key", "Remove key"), role: .destructive) { confirmingKey = true }
                                    .disabled(providers.busy("pv:\(p.id):key"))
                            }
                        }
                    }
                }
            } else {
                Text(I18n.tr("这个 key 来自 DS Bot 之外（如环境变量），不能在这里修改。",
                             "This key comes from outside DS Bot, such as an environment variable, and cannot be changed here."))
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
    }

    private func saveKey() {
        guard keyValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false,
              ModelProviders.keyProblem(keyValue) == nil else { return }
        let value = keyValue
        providers.act(key: "pv:\(p.id):key", endpoint: "provider-key",
                      payloadJson: ModelProviders.Requests.setKey(p.id, value)) {
            keyValue = ""
            keySaved = true
        }
    }

    /// 模型列表（点击展开思考强度，复用 ManageModel efforts 缓存）或刷新草稿勾选。
    @ViewBuilder
    private var modelsSection: some View {
        VStack(alignment: .leading, spacing: 6) {
            ManageSectionTitle(text: I18n.tr("模型", "Models"))
            if let d = providers.draft(p.id) {
                draftList(d)
            } else {
                ForEach(p.models, id: \.ref) { m in
                    Button {
                        if effortsShown[m.ref] != nil {
                            effortsShown[m.ref] = nil
                        } else {
                            effortsShown[m.ref] = I18n.tr("读取中…", "Loading…")
                            Task {
                                await model.manage.fetchEfforts(m.ref)
                                let e = model.manage.cachedEfforts(m.ref)
                                effortsShown[m.ref] = (e?.efforts.isEmpty ?? true)
                                    ? I18n.tr("没有思考强度可选", "No thinking levels")
                                    : I18n.tr("思考强度：", "Thinking: ") + (e?.efforts.map(\.name).joined(separator: "、") ?? "")
                            }
                        }
                    } label: {
                        VStack(alignment: .leading, spacing: 1) {
                            Text(m.name)
                            if let line = effortsShown[m.ref] {
                                Text(line).font(.caption).foregroundStyle(.secondary)
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
                if p.models.isEmpty {
                    Text(I18n.tr("没有模型", "No models")).font(.caption).foregroundStyle(.secondary)
                }
                if p.refreshable {
                    Button(providers.busy("pv:\(p.id):refresh") ? I18n.tr("刷新中…", "Refreshing…") : I18n.tr("刷新模型", "Refresh models")) {
                        providers.refreshDraft(p)
                    }
                    .disabled(providers.busy("pv:\(p.id):refresh"))
                }
            }
        }
    }

    @ViewBuilder
    private func draftList(_ d: ModelProviders.Draft) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(I18n.tr("新增 \(d.added) · 移除 \(d.removed) · 已选 \(d.selected.count)",
                         "\(d.added) added · \(d.removed) removed · \(d.selected.count) selected"))
                .font(.caption)
                .foregroundStyle(.secondary)
            let returned = d.rows.filter(\.returned)
            let unreturned = d.rows.filter { !$0.returned }
            if returned.isEmpty {
                Text(I18n.tr("端点没有列出模型。", "The endpoint lists no models.")).font(.caption).foregroundStyle(.secondary)
            } else {
                ManageSectionTitle(text: I18n.tr("端点返回的模型", "Models from the endpoint"))
            }
            ForEach(returned, id: \.id) { r in
                draftRow(d, r)
            }
            if !unreturned.isEmpty {
                ManageSectionTitle(text: I18n.tr("端点未返回", "Upstream didn't return"))
                Text(I18n.tr("仍要保留的请手动勾选。", "Keep the ids you still want by hand.")).font(.caption2).foregroundStyle(.secondary)
                ForEach(unreturned, id: \.id) { r in
                    draftRow(d, r)
                }
            }
            if d.selected.isEmpty {
                Text(I18n.tr("至少选一个模型", "Select at least one model")).font(.caption).foregroundStyle(.red)
            }
            if confirmingSave {
                ManageInlineConfirm(
                    title: I18n.tr("仍要保存？", "Save anyway?"),
                    text: affectedText(d),
                    confirmLabel: I18n.tr("保存", "Save"),
                    onConfirm: {
                        confirmingSave = false
                        save(d)
                    },
                    onCancel: { confirmingSave = false }
                )
            } else {
                HStack {
                    Button(I18n.tr("取消", "Cancel")) { providers.cancelDraft(p.id) }.keyboardShortcut(.cancelAction)
                    Button(I18n.tr("保存", "Save")) {
                        let affected = ModelProviders.affected(p, d, providers.bots)
                        if affected.isEmpty {
                            save(d)
                        } else {
                            confirmingSave = true
                        }
                    }
                    .keyboardShortcut(.defaultAction)
                    .disabled(d.selected.isEmpty || providers.busy("pv:\(p.id):models"))
                }
            }
        }
    }

    private func affectedText(_ d: ModelProviders.Draft) -> String {
        let affected = ModelProviders.affected(p, d, providers.bots)
        return I18n.tr("\(affected.map(\.name).joined(separator: "、")) 正在用将被移除的模型，下一轮会改用其他可用模型（没有可用模型时会失败）。",
                       "\(affected.map(\.name).joined(separator: ", ")) use a model being removed and will switch to another available model on the next turn (or fail if none).")
    }

    private func save(_ d: ModelProviders.Draft) {
        // 0.4.3 草稿带详情 → provider-save 整表替换；无详情（0.3.10）→ 既有端点
        if d.detail != nil {
            providers.saveDetail(p, d)
        } else {
            providers.act(key: "pv:\(p.id):models", endpoint: "provider-models-save",
                          payloadJson: ModelProviders.Requests.saveModels(p.id, d)) {
                providers.cancelDraft(p.id)
            }
        }
    }

    private func draftRow(_ d: ModelProviders.Draft, _ r: ModelProviders.Row) -> some View {
        // 原生复选框（macos-l10n-a11y）：set 经 providers.toggleDraft 保持既有写路径。
        Toggle(isOn: Binding(
            get: { r.selected },
            set: { _ in providers.toggleDraft(p.id, r.id) }
        )) {
            HStack(spacing: 6) {
                VStack(alignment: .leading, spacing: 1) {
                    Text(r.id).monospaced()
                    if r.name != r.id {
                        Text(r.name).font(.caption).foregroundStyle(.secondary)
                    }
                }
                Spacer()
            }
            .contentShape(Rectangle())
        }
        .toggleStyle(.checkbox)
    }
}

/// 新增服务商：内置（可添加列表 + 可选 key）或自定义 API（id/名称/端点/协议/key/查找或手填模型）。
private struct ProviderAddSheet: View {
    @Bindable var model: AppSessionModel
    @Environment(\.dismiss) private var dismiss

    @State private var load: ProvidersModel.Load = .loading
    @State private var custom = false
    @State private var error: String?
    @State private var adding = false
    // 内置
    @State private var pickedId: String?
    // 自定义
    @State private var providerId = ""
    @State private var name = ""
    @State private var baseURL = ""
    @State private var proto = "openai-completions"
    @State private var key = ""
    @State private var typed = ""
    @State private var found: [ModelProviders.Discovered]?
    @State private var foundPicked: Set<String> = []
    @State private var finding = false

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text(I18n.tr("新增服务商", "Add a provider")).font(.headline)
                Spacer()
                Button(I18n.tr("完成", "Done")) { dismiss() }.keyboardShortcut(.defaultAction)
            }
            .padding(12)
            Divider()
            loadBody
        }
        .frame(minWidth: 520, minHeight: 460)
        .onAppear(perform: loadProviders)
    }

    @ViewBuilder
    private var loadBody: some View {
        switch load {
        case .loading:
            HStack { ProgressView().controlSize(.small); Text(I18n.tr("读取中…", "Loading…")) }.padding()
        case .failed(let text):
            VStack {
                Text(text).foregroundStyle(.red)
                Button(I18n.tr("重试", "Try again")) { load = .loading; loadProviders() }
            }.padding()
        case .ok(let view):
            if !view.available {
                Text(I18n.tr("这个 DSH 无法设置模型服务商。", "This DSH cannot set up model providers.")).padding()
            } else {
                forms(view)
            }
        }
    }

    private func loadProviders() {
        Task {
            let result = await model.chatAction(endpoint: "providers", payloadJson: ModelProviders.Requests.list())
            switch result {
            case .ok(let value):
                if let v = ModelProviders.decode(value) {
                    load = .ok(v)
                    custom = v.addable.isEmpty
                    if let first = v.protocols.first { proto = first }
                } else {
                    load = .failed(BotManage.errorText(code: nil, message: nil))
                }
            case .botError(let code, let message):
                load = .failed(BotManage.errorText(code: code, message: message))
            case .failure:
                load = .failed(BotManage.errorText(code: nil, message: nil))
            }
        }
    }

    @ViewBuilder
    private func forms(_ view: ModelProviders.View) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 10) {
                Picker("", selection: $custom) {
                    Text(I18n.tr("内置服务商", "Known provider")).tag(false)
                    Text(I18n.tr("自定义 API", "Custom API")).tag(true)
                }
                .pickerStyle(.segmented)
                .disabled(view.addable.isEmpty)
                if let error {
                    Text(error).font(.caption).foregroundStyle(.red)
                }
                if !custom {
                    knownForm(view)
                } else {
                    customForm(view)
                }
                Spacer()
            }
            .padding(12)
        }
    }

    @ViewBuilder
    private func knownForm(_ view: ModelProviders.View) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Picker(I18n.tr("服务商", "Provider"), selection: $pickedId) {
                Text(I18n.tr("选择服务商", "Choose a provider")).tag(String?.none)
                ForEach(view.addable, id: \.id) { a in
                    Text(a.name).tag(String?.some(a.id))
                }
            }
            SecureField(I18n.tr("API key（可选）", "API key (optional)"), text: $key)
            if let problem = key.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : ModelProviders.keyProblem(key) {
                Text(problem).font(.caption).foregroundStyle(.red)
            }
            Button(adding ? I18n.tr("添加中…", "Adding…") : I18n.tr("添加", "Add")) { addKnown() }
                .disabled(pickedId == nil || problemNow != nil || adding)
        }
    }

    private var problemNow: String? {
        key.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : ModelProviders.keyProblem(key)
    }

    private func addKnown() {
        guard let id = pickedId else { return }
        run(ModelProviders.Requests.addKnown(id, key))
    }

    @ViewBuilder
    private func customForm(_ view: ModelProviders.View) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            TextField(I18n.tr("服务商 id", "Provider ID"), text: $providerId, prompt: Text("my-gateway"))
            TextField(I18n.tr("名称（可选）", "Name (optional)"), text: $name)
            TextField(I18n.tr("端点", "Endpoint"), text: $baseURL, prompt: Text("https://gateway.example/v1"))
            if !view.protocols.isEmpty {
                ManageSectionTitle(text: I18n.tr("协议", "Protocol"))
                Picker("", selection: $proto) {
                    ForEach(view.protocols, id: \.self) { p in
                        Text(ModelProviders.protocolName(p)).tag(p)
                    }
                }
                .pickerStyle(.radioGroup)
            }
            SecureField(I18n.tr("API key（可选）", "API key (optional)"), text: $key)
            if let problem = problemNow { Text(problem).font(.caption).foregroundStyle(.red) }
            ManageSectionTitle(text: I18n.tr("模型", "Models"))
            Button(finding ? I18n.tr("查找中…", "Finding…") : I18n.tr("查找模型", "Find models")) { findModels() }
                .disabled(finding || !ModelProviders.endpointOk(baseURL) || problemNow != nil)
            if let found {
                if found.isEmpty {
                    Text(I18n.tr("端点没有列出模型。", "The endpoint lists no models.")).font(.caption).foregroundStyle(.secondary)
                }
                ForEach(found, id: \.id) { m in
                    // 原生复选框（macos-l10n-a11y）。
                    Toggle(isOn: Binding(
                        get: { foundPicked.contains(m.id) },
                        set: { on in
                            if on { foundPicked.insert(m.id) } else { foundPicked.remove(m.id) }
                        }
                    )) {
                        HStack(spacing: 6) {
                            Text(m.id).monospaced()
                            if let n = m.name, n != m.id { Text(n).font(.caption).foregroundStyle(.secondary) }
                            Spacer()
                        }
                        .contentShape(Rectangle())
                    }
                    .toggleStyle(.checkbox)
                }
            }
            TextField(I18n.tr("手填模型 id（逗号或空格分隔）", "Type model ids (comma or space separated)"), text: $typed)
            let models = ModelProviders.customModels(found ?? [], foundPicked, typed)
            if let problem = ModelProviders.customProblem(providerId, baseURL, proto, view.protocols, key, models) {
                Text(problem).font(.caption).foregroundStyle(.red)
            }
            Button(adding ? I18n.tr("添加中…", "Adding…") : I18n.tr("添加", "Add")) {
                run(ModelProviders.Requests.addCustom(providerId, name, baseURL, proto, key, models))
            }
            .disabled(ModelProviders.customProblem(providerId, baseURL, proto, view.protocols, key, models) != nil || adding)
        }
    }

    private func togglePick(_ id: String) {
        if foundPicked.contains(id) { foundPicked.remove(id) } else { foundPicked.insert(id) }
    }

    private func findModels() {
        finding = true
        error = nil
        Task {
            let result = await model.chatAction(endpoint: "provider-models",
                                                payloadJson: ModelProviders.Requests.discoverEndpoint(baseURL, proto, key))
            finding = false
            switch result {
            case .ok(let value):
                // 查找结果不默认勾选（对齐 Android CustomForm：手动勾选要加的）
                found = ModelProviders.discovered(value)
            case .botError(let code, let message):
                error = BotManage.errorText(code: code, message: message)
            case .failure:
                error = BotManage.errorText(code: nil, message: nil)
            }
        }
    }

    private func run(_ payload: String) {
        adding = true
        error = nil
        Task {
            let result = await model.chatAction(endpoint: "provider-add", payloadJson: payload)
            adding = false
            switch result {
            case .ok:
                dismiss()
            case .botError(let code, let message):
                error = BotManage.errorText(code: code, message: message)
            case .failure:
                error = BotManage.errorText(code: nil, message: nil)
            }
        }
    }
}

/// 「模型与能力」分页：分段切换模型/能力两个子页（能力库按 state.capabilities 字段门控）。
struct ModelsAndCapabilitiesTab: View {
    @Bindable var model: AppSessionModel
    @State private var section = 0

    var body: some View {
        VStack(spacing: 0) {
            Picker("", selection: $section) {
                Text(I18n.tr("模型", "Models")).tag(0)
                Text(I18n.tr("能力", "Capabilities")).tag(1)
            }
            .pickerStyle(.segmented)
            .padding(.horizontal, 12)
            .padding(.top, 8)
            Divider().padding(.top, 6)
            if section == 0 {
                ModelsProvidersView(model: model)
            } else if CapabilityLibrary.hasLibrary(model.snapshot.stateRaw) {
                CapabilitiesView(model: model)
            } else {
                VStack {
                    Text(I18n.tr("此远端没有能力库。", "This server does not offer a capability library."))
                        .foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .frame(minWidth: 560, minHeight: 480)
    }
}
