import AppKit
import DshCore
import Foundation
import Observation

/// 本地 Agent 设置页编排（macos-agents）：local-agents 读取、local-agent-refresh、
/// 模型按 route 缓存展开（local-agent-models）、自定义 Agent 增删改（写后重读列表）；
/// 慢端点（会扫描/启动本机 CLI）在独立 Task 发出，进行中有提示；写操作不自动重试，
/// 失败显示服务端原因（BotManage.errorText）。
@MainActor
@Observable
final class LocalAgentsModel {
    private(set) var view: LocalAgents.View?
    private(set) var loading = false
    private(set) var refreshing = false
    private(set) var notice: String?
    /// 远端不支持本地 Agent（bot/not-found）：页面给说明、不显示重试。
    private(set) var unsupported = false
    /// 列表读取代次号：只采用最新一次应答（旧应答后到不得覆盖新列表）。
    private var generation = 0
    private var expandedRoutes: Set<String> = []
    private var modelsCache: [String: [LocalAgents.Model]] = [:]
    private var modelsLoading: Set<String> = []
    /// 模型拉取失败的原因（route → 可读文本；成功后移除）。
    private(set) var modelsFailed: [String: String] = [:]
    private weak var session: AppSessionModel?

    /// 展开的 Agent route（detected.route 或 custom.route）。
    var expanded: Set<String> {
        expandedRoutes
    }

    func bind(_ session: AppSessionModel) {
        self.session = session
    }

    func dismissNotice() {
        notice = nil
    }

    /// 首次进入读取列表（已在途跳过）。
    func loadIfNeeded() {
        guard view == nil, !loading, !refreshing, session != nil else { return }
        load(refreshing: false)
    }

    /// 刷新（local-agent-refresh：重新扫描电脑；重探测后模型缓存随之失效）。
    func refresh() {
        guard !loading, !refreshing, session != nil else { return }
        modelsCache = [:]
        modelsFailed = [:]
        expandedRoutes = []
        load(refreshing: true)
    }

    private func load(refreshing: Bool) {
        guard let session else { return }
        generation += 1
        let gen = generation
        loading = !refreshing && view == nil
        self.refreshing = refreshing
        notice = nil
        let endpoint = refreshing ? "local-agent-refresh" : "local-agents"
        Task { [weak self] in
            guard let self else { return }
            let result = await session.chatAction(endpoint: endpoint, payloadJson: LocalAgents.Requests.list())
            guard self.generation == gen else { return } // 旧应答后到：丢弃
            self.loading = false
            self.refreshing = false
            switch result {
            case .ok(let value):
                self.view = LocalAgents.decode(value)
                self.unsupported = false
                if self.view == nil {
                    self.notice = I18n.tr("本地 Agent 列表读取失败", "Could not read the local Agent list")
                }
            case .botError(let code, let message):
                if code == "bot/not-found" {
                    self.unsupported = true
                } else {
                    self.notice = BotManage.errorText(code: code, message: message)
                }
            case .failure:
                self.notice = BotManage.errorText(code: nil, message: nil)
            }
        }
    }

    /// 展开/收起某 Agent 的模型列表；首次展开拉取并缓存。
    func toggleModels(route: String) {
        if expandedRoutes.contains(route) {
            expandedRoutes.remove(route)
            return
        }
        expandedRoutes.insert(route)
        loadModelsIfNeeded(route)
    }

    private func loadModelsIfNeeded(_ route: String) {
        guard modelsCache[route] == nil, !modelsLoading.contains(route), let session else { return }
        modelsLoading.insert(route)
        modelsFailed[route] = nil
        Task { [weak self] in
            guard let self else { return }
            defer { self.modelsLoading.remove(route) }
            let result = await session.chatAction(endpoint: "local-agent-models", payloadJson: LocalAgents.Requests.models(route: route))
            switch result {
            case .ok(let value):
                self.modelsCache[route] = LocalAgents.models(value)
            case .botError(let code, let message):
                self.modelsFailed[route] = BotManage.errorText(code: code, message: message)
            case .failure:
                self.modelsFailed[route] = BotManage.errorText(code: nil, message: nil)
            }
        }
    }

    /// 某展开 Agent 的模型（未拉到时 nil；失败见 modelsFailed）。
    func models(route: String) -> [LocalAgents.Model]? {
        modelsCache[route]
    }

    /// 某展开 Agent 的模型拉取失败原因。
    func modelsFailure(route: String) -> String? {
        modelsFailed[route]
    }

    // MARK: - 自定义 Agent 写操作（成功后重读列表）

    func add(name: String, command: String, args: String) {
        write("local-agent-add", LocalAgents.Requests.add(name: name, command: command, args: args))
    }

    func update(id: String, name: String, command: String, args: String) {
        write("local-agent-update", LocalAgents.Requests.update(id: id, name: name, command: command, args: args))
    }

    func remove(id: String) {
        write("local-agent-remove", LocalAgents.Requests.remove(id: id))
    }

    private func write(_ endpoint: String, _ payloadJson: String) {
        guard let session else { return }
        notice = nil
        Task { [weak self] in
            guard let self else { return }
            let result = await session.chatAction(endpoint: endpoint, payloadJson: payloadJson)
            switch result {
            case .ok:
                self.load(refreshing: false)
            case .botError(let code, let message):
                self.notice = BotManage.errorText(code: code, message: message)
            case .failure:
                self.notice = BotManage.errorText(code: nil, message: nil)
            }
        }
    }

    /// 复制登录命令到剪贴板（仅本机剪贴板，不进日志）。
    func copySignIn(_ command: String) {
        let pb = NSPasteboard.general
        pb.clearContents()
        pb.setString(command, forType: .string)
    }
}
