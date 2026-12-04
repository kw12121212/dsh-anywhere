import Foundation

public protocol FeedSyncListener: AnyObject {
    func fetchState(localRevision: String?, liveKey: String?)
    func onFeedHello(_ hello: DsbotHello.FeedHello)
}

public extension FeedSyncListener {
    func onFeedHello(_ hello: DsbotHello.FeedHello) {}
}

/// feed 订阅与断线增量补齐状态机（与 `FeedSync.kt` 对齐）。
public final class FeedSync {
    private unowned let listener: any FeedSyncListener
    private let backoff: (Int) -> Int64

    public private(set) var localRevision: String?
    public private(set) var liveKey: String?
    /// 续传游标：最近一次 feed 连接收到的事件 id（0.4.3 的 boot:seq；0.3.10 为 nil）。
    public private(set) var resumeId: String?
    public private(set) var isConnected: Bool = false
    private var backoffAttempt: Int = 0

    public init(
        listener: any FeedSyncListener,
        backoff: @escaping (Int) -> Int64 = FeedSync.defaultBackoffMs
    ) {
        self.listener = listener
        self.backoff = backoff
    }

    public func reset() {
        localRevision = nil
        liveKey = nil
        resumeId = nil
    }

    /// 已处理完一个带 id 的帧（或连接结束时的最近 id）：推进续传游标；nil 时保留上一个。
    public func onFeedId(_ lastEventId: String?) {
        if let lastEventId {
            resumeId = lastEventId
        }
    }

    public func onConnected() {
        isConnected = true
        backoffAttempt = 0
    }

    @discardableResult
    public func onDisconnected() -> Int64 {
        isConnected = false
        let delay = backoff(backoffAttempt)
        backoffAttempt += 1
        return delay
    }

    public func onEvent(event: String, dataJson: String) {
        switch event {
        case "hello":
            if let hello = DsbotHello.decodeFeedHello(dataJson) {
                listener.onFeedHello(hello)
            }
            let remote = revisionOf(dataJson)
            if remote != localRevision {
                listener.fetchState(localRevision: localRevision, liveKey: liveKey)
            }
        case "revision":
            let remote = revisionOf(dataJson)
            if let remote, remote == localRevision {
                return
            }
            listener.fetchState(localRevision: localRevision, liveKey: liveKey)
        case "live":
            listener.fetchState(localRevision: localRevision, liveKey: liveKey)
        default:
            break
        }
    }

    public func onStateFetched(_ state: DsbotModels.State) {
        localRevision = state.revision
        if let lk = state.liveKey {
            liveKey = lk
        }
    }

    public func onStateFetched(_ delta: DsbotModels.StateDelta) {
        if let rev = delta.revision {
            localRevision = rev
        }
        if let lk = delta.liveKey {
            liveKey = lk
        }
    }

    private func revisionOf(_ dataJson: String) -> String? {
        Json.parse(dataJson)?.objectValue?.scalarString("revision")
    }

    /// 指数退避：1s、2s、4s … 封顶 60s（毫秒）。
    public static func defaultBackoffMs(attempt: Int) -> Int64 {
        let clamped = min(max(attempt, 0), 16)
        return min(Int64(1_000) << clamped, 60_000)
    }

    /// 正常结束被视为轮换所需的最短存活（防服务端立即关流造成紧密重连循环）。
    public static let rotationMinLifetimeMs: Int64 = 1_000

    /// feed 连接结束是否为服务端轮换（tech/dsbot-api 的 feed-rotation-resume-043）：连接存活不少于
    /// `rotationMinLifetimeMs`（两个分支都要，防异常代理或服务端立即关流造成零延迟死循环），且收到
    /// `: rotate` 注释，或本连接收到过带 id 的帧（0.4.x 才有）并由服务端正常关流——上游忙时不写注释直接关流。
    /// 其余（读异常、超时、存活过短、0.3.10 无 id）都是断线。
    public static func isRotation(rotated: Bool, lastEventId: String?, cleanEof: Bool, durationMs: Int64) -> Bool {
        durationMs >= rotationMinLifetimeMs && (rotated || (lastEventId != nil && cleanEof))
    }
}
