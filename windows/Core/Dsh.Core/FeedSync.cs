namespace Dsh.Core;

/// <summary>
/// feed 订阅与断线补齐的纯状态机（与 android/core FeedSync.kt 对齐）：订阅即收 hello{revision}
/// （0.3.10 起另带 api/boot/seq，经 IListener.OnFeedHello 转交；0.4.3 起带 resumed）；
/// revision（团队保存）与 live（工作状态）事件都要求重新取 state——revision/live 与本地一致时
/// 以 since+live 增量询问，服务端 unchanged 则零负载；message/stream 只是当前聊天的增量。
/// 断线由调用方告知，重连节奏用指数退避（上限 60s，成功即归零）。
/// 写操作失败不自动重试——由调用方自行决定，状态机不代发。纯逻辑、时钟与动作全部外置。
/// </summary>
public sealed class FeedSync(FeedSync.IListener listener, Func<int, long>? backoff = null)
{
    public interface IListener
    {
        /// <summary>需要重新取 state：localRevision 为 null 表示全量；否则 since+live 增量。</summary>
        void FetchState(string? localRevision, string? liveKey);

        /// <summary>
        /// feed 首帧 hello 的解码结果（0.3.10 起带 api 与 notices 游标 boot/seq；0.4.3 起 Resumed
        /// 表示服务端是否已补发断开期间事件）。App 据 boot 变化重读能力集合；缺省不处理。
        /// </summary>
        void OnFeedHello(DsbotHello.FeedHello hello) { }
    }

    /// <summary>本地已同步到的 revision 与最近一次应答的 liveKey（null 表示尚无）。</summary>
    public string? LocalRevision { get; private set; }
    public string? LiveKey { get; private set; }

    /// <summary>续传游标：最近一次 feed 连接收到的事件 id（0.4.3 的 boot:seq；0.3.10 为 null）。</summary>
    public string? ResumeId { get; private set; }

    private int _backoffAttempt;
    private bool _connected;

    private readonly Func<int, long> _backoff = backoff ?? DefaultBackoffMs;

    /// <summary>清空本地同步态（下次 hello 必然不同 → 触发全量取 state；刷新/会话重建用）。新连接周期不续传。</summary>
    public void Reset()
    {
        LocalRevision = null;
        LiveKey = null;
        ResumeId = null;
    }

    /// <summary>已处理完一个带 id 的帧（或连接结束时的最近 id）：推进续传游标；null 时保留上一个。</summary>
    public void OnFeedId(string? lastEventId)
    {
        if (lastEventId is not null) ResumeId = lastEventId;
    }

    /// <summary>订阅建立（收到 hello 前也算已连接：hello 只是第一帧）。</summary>
    public void OnConnected()
    {
        _connected = true;
        _backoffAttempt = 0;
    }

    /// <summary>断线：返回建议的下次重连延迟（指数退避），成功连接后归零。</summary>
    public long OnDisconnected()
    {
        _connected = false;
        var delay = _backoff(_backoffAttempt);
        _backoffAttempt++;
        return delay;
    }

    public bool IsConnected => _connected;

    /// <summary>
    /// 收到一帧 feed 事件（dataJson 为原始 JSON 文本；hello/revision 里读不出 revision 时按
    /// 「本地可能落后」保守触发一次增量取，服务端 unchanged 兜底）。
    /// </summary>
    public void OnEvent(string eventName, string dataJson)
    {
        switch (eventName)
        {
            case "hello":
                if (DsbotHello.DecodeFeedHello(dataJson) is { } hello)
                {
                    listener.OnFeedHello(hello);
                }
                var remote = RevisionOf(dataJson);
                if (remote != LocalRevision) listener.FetchState(LocalRevision, LiveKey);
                break;
            case "revision":
                var rev = RevisionOf(dataJson);
                if (rev is not null && rev == LocalRevision) return; // 重连后重复通知
                listener.FetchState(LocalRevision, LiveKey);
                break;
            case "live":
                listener.FetchState(LocalRevision, LiveKey);
                break;
            // message/stream：当前聊天的增量，由聊天层处理
        }
    }

    /// <summary>state 应答回填：全量给 revision，增量给 delta（unchanged 时 liveKey 也可能翻新）。</summary>
    public void OnStateFetched(DsbotModels.State state)
    {
        LocalRevision = state.Revision;
        if (state.LiveKey is not null) LiveKey = state.LiveKey;
    }

    public void OnStateFetched(DsbotModels.StateDelta delta)
    {
        if (delta.Revision is not null) LocalRevision = delta.Revision;
        if (delta.LiveKey is not null) LiveKey = delta.LiveKey;
    }

    private static string? RevisionOf(string dataJson) =>
        DshJson.Parse(dataJson)?.AsObject?.GetScalar("revision");

    /// <summary>正常结束被视为轮换所需的最短存活（防服务端立即关流造成紧密重连循环）。</summary>
    public const long RotationMinLifetimeMs = 1_000L;

    /// <summary>
    /// feed 连接结束是否为服务端轮换（feed-rotation-resume-043）：连接存活不少于
    /// RotationMinLifetimeMs（两个分支都要，防异常代理或服务端立即关流造成零延迟死循环），且收到
    /// `: rotate` 注释，或本连接收到过带 id 的帧（0.4.x 才有）并由服务端正常关流——上游忙时不写注释直接关流。
    /// 其余（读异常、超时、存活过短、0.3.10 无 id）都是断线。
    /// </summary>
    public static bool IsRotation(bool rotated, string? lastEventId, bool cleanEof, long durationMs) =>
        durationMs >= RotationMinLifetimeMs && (rotated || (lastEventId is not null && cleanEof));

    /// <summary>
    /// 校验并清理 Last-Event-ID 请求头值（feed-rotation-resume-043）：空串或含任何控制字符（&lt;0x20 或 0x7F）时
    /// 返回 null，调用方不发 Last-Event-ID 头，避免 HTTP 头注入。
    /// </summary>
    public static string? SanitizeLastEventId(string? id)
    {
        if (string.IsNullOrEmpty(id)) return null;
        foreach (var ch in id)
        {
            if (ch < 0x20 || ch == 0x7F) return null;
        }
        return id;
    }

    /// <summary>指数退避：1s、2s、4s … 封顶 60s（无抖动，确定性便于测试；App 可自行叠加）。</summary>
    public static long DefaultBackoffMs(int attempt) =>
        Math.Min(1_000L << Math.Clamp(attempt, 0, 16), 60_000L);
}
