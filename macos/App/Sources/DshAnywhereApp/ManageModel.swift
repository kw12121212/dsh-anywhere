import DshCore
import Foundation
import Observation

/// 线程安全的在途补丁盒：控制器状态装饰器经它对每份新 state 叠加乐观补丁
/// （tech/macos-client macos-manage-optimistic-writes；NSLock 守护，装饰闭包 Sendable）。
final class ManagePatchBox: @unchecked Sendable {
    private let lock = NSLock()
    private var patches: [ManageWrites.Patch] = []

    func upsert(_ patch: ManageWrites.Patch) {
        lock.withLock {
            if let index = patches.firstIndex(where: { $0.key == patch.key }) {
                patches[index] = patch
            } else {
                patches.append(patch)
            }
        }
    }

    func remove(key: String) {
        lock.withLock { patches.removeAll { $0.key == key } }
    }

    func removeAll() {
        lock.withLock { patches.removeAll() }
    }

    /// 只保留这些键的补丁（服务端 state 前进后收敛已完成写入）。
    func retain(keys: Set<String>) {
        guard !keys.isEmpty || !lock.withLock({ patches.isEmpty }) else { return }
        lock.withLock { patches.removeAll { !keys.contains($0.key) } }
    }

    var isEmpty: Bool {
        lock.withLock { patches.isEmpty }
    }

    /// 装饰闭包（注入控制器 setStateDecorator；对 state 原文叠加全部在途补丁）。
    var overlay: @Sendable (JsonObject) -> JsonObject {
        { [weak self] state in
            guard let self else { return state }
            let current = self.lock.withLock { self.patches }
            return ManageWrites.overlay(state, patches: current)
        }
    }
}

/// Bot/群管理编排（macos-bot-group-manage）：字段级写乐观上屏（补丁先登记再发请求）、
/// 成功后补拉 state 再移除补丁、失败丢弃补丁并整体重取显示服务端原因；create 族以应答
/// 对象作插入补丁立即上屏并回调新 id；efforts 按模型 ref 缓存；同键在途忽略重复点按。
@MainActor
@Observable
final class ManageModel {
    /// 检查器面板（Bot 私聊默认旁路提问，可切详情；群聊默认群设置）。
    enum InspectorTab: Equatable {
        case detail
        case side
    }

    /// 呈现中的管理 sheet。
    enum Sheet: Identifiable, Equatable {
        case newBot
        case newRoom
        case botSettings(String)
        case privateArchives
        case avatarLibrary(String)
        case folder(FolderTarget, String?)
        case browser(String)
        case schedules(String?)
        case imBridges
        case usage(String?)
        case memory(MemoryPanel.Owner)
        case botCapabilities(String)

        var id: String {
            switch self {
            case .newBot: return "new-bot"
            case .newRoom: return "new-room"
            case .botSettings(let id): return "bot-settings:\(id)"
            case .privateArchives: return "private-archives"
            case .avatarLibrary(let id): return "avatar-library:\(id)"
            case .folder(let target, _): return "folder:\(target)"
            case .browser(let id): return "browser:\(id)"
            case .schedules(let id): return "schedules:\(id ?? "all")"
            case .imBridges: return "im-bridges"
            case .usage(let key): return "usage:\(key ?? "all")"
            case .memory(let owner): return "memory:\(owner.id)"
            case .botCapabilities(let id): return "bot-capabilities:\(id)"
            }
        }
    }

    var inspectorTab: InspectorTab = .side
    var sheet: Sheet?
    /// 头部快速切换的待确认引擎切换（行内确认条，ChatView 渲染；模态确认会被既有呈现通道抑制）。
    var pendingEngine: PendingEngine?

    struct PendingEngine: Equatable {
        let botId: String
        let ref: String
    }

    /// 确认引擎切换（带 changeEngine:true 写入）。
    func confirmPendingEngine() {
        guard let pending = pendingEngine else { return }
        pendingEngine = nil
        write(key: "\(pending.botId):model", endpoint: "update-bot",
              payloadJson: BotManage.Requests.updateModel(pending.botId, pending.ref, changeEngine: true),
              effect: .fields(kind: "bots", id: pending.botId, fields: jfields(("model", .string(pending.ref)))))
    }

    func cancelPendingEngine() {
        pendingEngine = nil
    }
    /// 写失败的服务端原因（由打开中的面板/表单显示，可收起）。
    var notice: String?

    private(set) var inFlight: Set<String> = []
    let patchBox = ManagePatchBox()

    private weak var session: AppSessionModel?
    /// efforts 应答按模型 ref 缓存（目录随连接周期稳定；断开不清理，重连覆盖）。
    private var effortsCache: [String: BotManage.Efforts] = [:]
    private var effortsLoading: Set<String> = []

    func bind(_ session: AppSessionModel) {
        self.session = session
    }

    func busy(_ key: String) -> Bool {
        inFlight.contains(key)
    }

    func dismissNotice() {
        notice = nil
    }

    /// 连接离开在线态时清空在途补丁（新连接周期由服务端 state 重建展示）。
    func connectionReset() {
        patchBox.removeAll()
        inFlight.removeAll()
    }

    /// 服务端 state 前进（applySnapshot 观察到 revision 变化）时收敛：清除已无在途请求的
    /// 补丁——写成功但补拉失败残留的补丁由此落地，后续网页端修改不再被陈旧补丁覆盖。
    func settlePatches() {
        patchBox.retain(keys: inFlight)
    }

    // MARK: - efforts（读端点，按模型缓存）

    func cachedEfforts(_ ref: String?) -> BotManage.Efforts? {
        ref.flatMap { effortsCache[$0] }
    }

    /// 拉取并缓存模型的思考强度（视图 .task(id: ref) 调用；缓存命中或已在途时跳过网络）。
    func fetchEfforts(_ ref: String) async {
        if effortsCache[ref] != nil || effortsLoading.contains(ref) || session == nil { return }
        effortsLoading.insert(ref)
        defer { effortsLoading.remove(ref) }
        guard let session, case .ok(let value) = await session.chatAction(endpoint: "efforts", payloadJson: BotManage.Requests.efforts(ref)) else {
            return
        }
        effortsCache[ref] = BotManage.efforts(value)
    }

    // MARK: - 写动作

    /// 字段级乐观写：补丁先登记并立即上屏（reemitState），请求成功后补拉 state、
    /// 拉取成功再移除补丁（失败保留——值与服务端一致）；请求失败丢弃补丁、整体重取并显示原因。
    func write(
        key: String,
        endpoint: String,
        payloadJson: String,
        effect: ManageWrites.Effect?,
        onOk: ((JsonValue) -> Void)? = nil,
        onFailure: ((String) -> Void)? = nil
    ) {
        guard !inFlight.contains(key) else { return }
        if let effect {
            patchBox.upsert(ManageWrites.Patch(key: key, effect: effect))
            session?.reemitState()
        }
        inFlight.insert(key)
        notice = nil
        Task { [weak self] in
            await self?.run(key: key, endpoint: endpoint, payloadJson: payloadJson, effect: effect, onOk: onOk, onFailure: onFailure)
        }
    }

    private func run(
        key: String,
        endpoint: String,
        payloadJson: String,
        effect: ManageWrites.Effect?,
        onOk: ((JsonValue) -> Void)?,
        onFailure: ((String) -> Void)? = nil
    ) async {
        defer { inFlight.remove(key) }
        guard let session else { return }
        let result = await session.chatAction(endpoint: endpoint, payloadJson: payloadJson)
        switch result {
        case .ok(let value):
            var fetched = await session.refreshState()
            if !fetched {
                // 补拉失败重试一次；仍失败保留补丁（值与服务端一致，待 revision 前进收敛）
                fetched = await session.refreshState()
            }
            if effect != nil, fetched {
                patchBox.remove(key: key)
                session.reemitState()
            }
            onOk?(value)
        case .botError(let code, let message):
            if effect != nil {
                patchBox.remove(key: key)
                session.reemitState()
                await session.refreshState()
            }
            let text = BotManage.errorText(code: code, message: message)
            notice = text
            onFailure?(text)
        case .failure:
            if effect != nil {
                patchBox.remove(key: key)
                session.reemitState()
                await session.refreshState()
            }
            let text = BotManage.errorText(code: nil, message: nil)
            notice = text
            onFailure?(text)
        }
    }

    /// 整对象创建（create-bot/duplicate-bot/create-room）：应答携带的新对象作插入补丁
    /// 立即上屏，补拉 state 成功后移除补丁，回调新对象 id（打开新聊天）。
    func create(
        key: String,
        endpoint: String,
        payloadJson: String,
        insertKind: String,
        onCreated: @escaping (String) -> Void
    ) {
        guard !inFlight.contains(key) else { return }
        inFlight.insert(key)
        notice = nil
        Task { [weak self] in
            guard let self else { return }
            let result = await self.session?.chatAction(endpoint: endpoint, payloadJson: payloadJson)
                ?? .failure(status: nil, reason: .network)
            defer { self.inFlight.remove(key) }
            switch result {
            case .ok(let value):
                if let object = value.objectValue, object.string("id") != nil {
                    self.patchBox.upsert(ManageWrites.Patch(key: key, effect: .insert(kind: insertKind, object: object)))
                    self.session?.reemitState()
                }
                let fetched = await self.session?.refreshState() ?? false
                if fetched {
                    self.patchBox.remove(key: key)
                    self.session?.reemitState()
                }
                if let id = value.objectValue?.string("id") ?? GroupManage.createdId(value) {
                    onCreated(id)
                }
            case .botError(let code, let message):
                self.notice = BotManage.errorText(code: code, message: message)
            case .failure:
                self.notice = BotManage.errorText(code: nil, message: nil)
            }
        }
    }
}
