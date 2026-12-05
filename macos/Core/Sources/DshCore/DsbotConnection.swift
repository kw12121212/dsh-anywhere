import Foundation

public protocol DsbotConnectionListener: FeedSyncListener {
    func onStatus(_ status: DsbotConnection.Status)
    func probeAndGate()
    func connectFeed()
}

/// 原生连接状态机（与 `DsbotConnection.kt` 对齐）：聚合可达性、gate、feed 订阅与前后台信号。
public final class DsbotConnection {
    public enum Status: Equatable, Sendable {
        case connecting
        case online
        case reconnecting
        case offline
        case authExpired
        case forbiddenHost
    }

    public enum NativeGate: Equatable, Sendable {
        case ok
        case authExpired
        case forbiddenHost
    }

    private unowned let listener: any DsbotConnectionListener
    private let feedSync: FeedSync

    public private(set) var status: Status = .connecting
    private var inForeground: Bool = true
    private var feedWanted: Bool = false

    public init(listener: any DsbotConnectionListener, feedSync: FeedSync? = nil) {
        self.listener = listener
        self.feedSync = feedSync ?? FeedSync(listener: listener)
    }

    private func setStatus(_ next: Status) {
        if status != next {
            status = next
            listener.onStatus(next)
        }
    }

    public func beginConnect() {
        feedSync.reset()
        setStatus(.connecting)
        listener.probeAndGate()
    }

    public func onUnreachable() {
        feedWanted = false
        setStatus(.offline)
    }

    public func onGate(_ gate: NativeGate) {
        switch gate {
        case .ok:
            feedWanted = true
            setStatus(.connecting)
            listener.connectFeed()
        case .authExpired:
            feedWanted = false
            setStatus(.authExpired)
        case .forbiddenHost:
            feedWanted = false
            setStatus(.forbiddenHost)
        }
    }

    public func onFeedConnected() {
        feedSync.onConnected()
    }

    @discardableResult
    public func onFeedDisconnected() -> Int64 {
        let delay = feedSync.onDisconnected()
        if feedWanted {
            setStatus(inForeground ? .reconnecting : .connecting)
        }
        return delay
    }

    /// feed 连接结束（tech/dsbot-api 的 feed-rotation-resume-043）：先推进续传游标；服务端轮换且前台
    /// 仍需要 feed 时返回 0——调用方立即重连，连接状态与退避都不变（不闪「正在重连」）；其余按
    /// `onFeedDisconnected()` 断线处理。
    @discardableResult
    public func onFeedEnded(rotated: Bool, lastEventId: String?, cleanEof: Bool, durationMs: Int64) -> Int64 {
        feedSync.onFeedId(lastEventId)
        if feedWanted && inForeground && FeedSync.isRotation(rotated: rotated, lastEventId: lastEventId, cleanEof: cleanEof, durationMs: durationMs) {
            return 0
        }
        return onFeedDisconnected()
    }

    /// 已处理完一个带 id 的 feed 帧（调用方在该帧事件处理之后调用）：推进续传游标。
    public func onFeedFrameId(_ id: String) {
        feedSync.onFeedId(id)
    }

    /// 重连时带上的 Last-Event-ID（新连接周期清空；0.3.10 远端始终为 nil）。
    public var feedResumeId: String? {
        feedSync.resumeId
    }

    public func onBackoffElapsed() {
        if feedWanted && inForeground {
            listener.connectFeed()
        }
    }

    public func onFeedEvent(event: String, dataJson: String) {
        feedSync.onEvent(event: event, dataJson: dataJson)
        if status != .online && feedWanted {
            setStatus(.online)
        }
    }

    public func onStateFetched(_ state: DsbotModels.State) {
        feedSync.onStateFetched(state)
        if feedWanted {
            setStatus(.online)
        }
    }

    public func onStateFetched(_ delta: DsbotModels.StateDelta) {
        feedSync.onStateFetched(delta)
        if feedWanted {
            setStatus(.online)
        }
    }

    public func onBackground() {
        inForeground = false
        if feedWanted {
            setStatus(.connecting)
        }
    }

    public func onForeground() {
        if inForeground { return }
        inForeground = true
        if feedWanted {
            beginConnect()
        }
    }

    public func onSessionReestablished() {
        beginConnect()
    }

    public var localRevisionForTest: String? {
        feedSync.localRevision
    }

    public var liveKeyForTest: String? {
        feedSync.liveKey
    }
}
