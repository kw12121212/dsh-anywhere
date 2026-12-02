namespace Dsh.Core;

/// <summary>
/// 原生骨架的连接状态机（与 android/core DsbotConnection.kt 对齐）：聚合可达性、原生 gate、
/// feed 订阅与前后台信号，输出连接状态条的状态与需要执行的动作。纯逻辑
/// （pure-logic-in-windows-core），线程、socket 与 UI 全部外置——App 侧把探测结果与 feed 帧
/// 喂进来，按 IListener 的动作执行。
/// </summary>
public sealed class DsbotConnection(DsbotConnection.IListener listener, FeedSync? feedSync = null)
{
    public enum Status
    {
        Connecting,
        Online,
        Reconnecting,
        Offline,
        AuthExpired,
        ForbiddenHost
    }

    /// <summary>App 需要执行的动作（状态机的输出边）。</summary>
    public interface IListener : FeedSync.IListener
    {
        /// <summary>状态条状态变化。</summary>
        void OnStatus(Status status);

        /// <summary>需要（重新）走可达性探测与 gate（启动、重试、回前台）。</summary>
        void ProbeAndGate();

        /// <summary>需要建立/重建 feed 订阅（连接成功、回前台、退避到点）。</summary>
        void ConnectFeed();
    }

    /// <summary>gate 的三值形态（与 App 侧会话判定对齐，Core 不依赖 App）。</summary>
    public enum NativeGate
    {
        Ok,
        AuthExpired,
        ForbiddenHost
    }

    private readonly FeedSync _feedSync = feedSync ?? new FeedSync(listener);

    public Status CurrentStatus { get; private set; } = Status.Connecting;
    private bool _inForeground = true;
    private bool _feedWanted;

    private void Set(Status next)
    {
        if (CurrentStatus == next) return;
        CurrentStatus = next;
        listener.OnStatus(next);
    }

    // ---- 输入：可达性与 gate ----

    /// <summary>启动/重试/回前台的连接流程开始：清空同步态，新连接周期内 hello 必触发全量取。</summary>
    public void BeginConnect()
    {
        _feedSync.Reset();
        Set(Status.Connecting);
        listener.ProbeAndGate();
    }

    /// <summary>探测不可达（离线错误页接管）。</summary>
    public void OnUnreachable()
    {
        _feedWanted = false;
        Set(Status.Offline);
    }

    /// <summary>gate 判定。OK 才进入 feed 订阅；其余分流到对应页面。</summary>
    public void OnGate(NativeGate gate)
    {
        switch (gate)
        {
            case NativeGate.Ok:
                _feedWanted = true;
                Set(Status.Connecting);
                listener.ConnectFeed();
                break;
            case NativeGate.AuthExpired:
                _feedWanted = false;
                Set(Status.AuthExpired);
                break;
            case NativeGate.ForbiddenHost:
                _feedWanted = false;
                Set(Status.ForbiddenHost);
                break;
        }
    }

    // ---- 输入：feed 订阅 ----

    /// <summary>feed 连接建立：只重置退避；Online 由首个事件或 state 应答确认（不闪现）。</summary>
    public void OnFeedConnected() => _feedSync.OnConnected();

    /// <summary>feed 断开：前台按退避重连，后台静默等待回前台。</summary>
    public long OnFeedDisconnected()
    {
        var delay = _feedSync.OnDisconnected();
        if (_feedWanted)
        {
            Set(_inForeground ? Status.Reconnecting : Status.Connecting);
        }
        return delay;
    }

    /// <summary>
    /// feed 连接结束（feed-rotation-resume-043）：记下续传游标；服务端轮换且前台仍需要 feed 时
    /// 返回 0——调用方立即重连，连接状态与退避都不变（不闪「正在重连」）；其余按断线处理。
    /// </summary>
    public long OnFeedEnded(bool rotated, string? lastEventId, bool cleanEof, long durationMs)
    {
        _feedSync.OnFeedId(lastEventId);
        if (_feedWanted && _inForeground && FeedSync.IsRotation(rotated, lastEventId, cleanEof, durationMs))
        {
            return 0L;
        }
        return OnFeedDisconnected();
    }

    /// <summary>已处理完一个带 id 的 feed 帧（App 在处理该帧事件之后调用）：推进续传游标。</summary>
    public void OnFeedFrameId(string id) => _feedSync.OnFeedId(id);

    /// <summary>重连时带上的 Last-Event-ID（新连接周期清空；0.3.10 远端始终为 null）。</summary>
    public string? FeedResumeId() => _feedSync.ResumeId;

    /// <summary>退避到点（App 定时器触发）：前台且仍需要 feed 才重连。</summary>
    public void OnBackoffElapsed()
    {
        if (_feedWanted && _inForeground) listener.ConnectFeed();
    }

    /// <summary>feed 事件（SseParser 帧转发）；同步完成（state 取回）后确认 Online。</summary>
    public void OnFeedEvent(string eventName, string dataJson)
    {
        _feedSync.OnEvent(eventName, dataJson);
        if (CurrentStatus != Status.Online && _feedWanted) Set(Status.Online);
    }

    /// <summary>state 应答回填（全量或增量）——同步完成的标志。</summary>
    public void OnStateFetched(DsbotModels.State state)
    {
        _feedSync.OnStateFetched(state);
        if (_feedWanted) Set(Status.Online);
    }

    public void OnStateFetched(DsbotModels.StateDelta delta)
    {
        _feedSync.OnStateFetched(delta);
        if (_feedWanted) Set(Status.Online);
    }

    // ---- 输入：前后台 ----

    /// <summary>退到后台：断开 feed（状态回 Connecting 等回前台，不打扰）。</summary>
    public void OnBackground()
    {
        _inForeground = false;
        if (_feedWanted) Set(Status.Connecting);
    }

    /// <summary>回到前台：重新走探测与 gate（会话可能已失效），再订阅。</summary>
    public void OnForeground()
    {
        if (_inForeground) return;
        _inForeground = true;
        if (_feedWanted) BeginConnect();
    }

    /// <summary>会话重建成功（设置页保存新地址后）：重新走连接流程。</summary>
    public void OnSessionReestablished() => BeginConnect();

    // 测试可见：同步锚点（FeedSync 委托）。
    public string? LocalRevisionForTest() => _feedSync.LocalRevision;
    public string? LiveKeyForTest() => _feedSync.LiveKey;
}
