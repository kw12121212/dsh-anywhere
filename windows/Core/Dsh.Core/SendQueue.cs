namespace Dsh.Core;

/// <summary>补发一条排队消息的结果：交回补发循环，决定继续、停止还是稍后重试（与 Android 的 SendOutcome 对齐）。</summary>
public enum SendOutcome
{
    /// <summary>服务器已受理：转已发送等对账移除，继续补发下一条。</summary>
    Sent,

    /// <summary>服务器拒绝（如会话已不存在）：这一条转未发送，继续补发下一条。</summary>
    Rejected,

    /// <summary>请求发出后网络失败：这一条转未发送并停止本轮补发；连接仍在时稍后重试补发其余行。</summary>
    ConnectionLost,

    /// <summary>会话失效或 Host 未受信任：这一条转未发送并停止本轮补发，等恢复在线后再继续。</summary>
    Blocked,
}

/// <summary>
/// 离线发送队列（windows-offline-send-queue，与 Android 的 SendQueue.kt 逐条对齐）：客户端处于离线查看时发送的文字消息
/// 不立即发出，按 harness 源排在这里，恢复在线后按先后自动补发。只有请求从未发出的消息才会进队列——已经发出后失败的行
/// 不会回到队列，更不会被自动重发（那是内存发送箱的事，见 <see cref="Outbox"/>）。
/// 规则：
/// <list type="bullet">
/// <item>行有四种状态：排队 <see cref="RowState.Queued"/>（请求从未发出）、发送中 <see cref="RowState.Sending"/>（补发在途）、
/// 已发送 <see cref="RowState.Sent"/>（服务器已受理，等服务端消息对账后移除）、未发送 <see cref="RowState.Failed"/>
/// （补发被拒绝或网络失败，等用户重试或删除）。</item>
/// <item>认领（<see cref="ClaimNext"/>）总是取最早的排队行并先记为发送中，再由调用方发请求。</item>
/// <item>启动恢复（第一次 <see cref="Activate"/> 时读库）：上次遗留的发送中转未发送——结果未知，不自动重发；已发送的行直接删除。</item>
/// <item>每个源的排队、发送中与未发送合计不超过上限，已发送待确认的不计入。</item>
/// <item>换源（<see cref="Activate"/> 到另一个源）清除其它源的行。</item>
/// </list>
/// 存储的任何异常都不外抛：写失败的行只在本次进程内保留（<see cref="StorageFailed"/> 置位），读失败当作没有队列。
/// 线程安全：内部加锁；其它线程只读 <see cref="Snapshot"/> 等只读属性。
/// </summary>
public sealed class SendQueue(
    SendQueue.ISendQueueStore store,
    int maxPending = SendQueue.MaxPending,
    Func<long>? clockMs = null)
{
    public enum RowState
    {
        Queued,
        Sending,
        Sent,
        Failed
    }

    /// <summary>队列里的一行。<see cref="Id"/> 为存储行号（写库失败时为负的临时号）；<see cref="OutboxId"/> 是界面上的行号，与所属聊天内存发送箱共用计数器。</summary>
    public sealed record Row(
        long Id,
        long OutboxId,
        string Origin,
        string ChatKey,
        string SessionId,
        string Text,
        long Window,
        RowState State,
        long CreatedAt);

    /// <summary>待入队的一行。</summary>
    public sealed record Draft(long OutboxId, string ChatKey, string SessionId, string Text, long Window);

    public interface ISendQueueStore
    {
        /// <summary>插入一行（<paramref name="row"/>.Id 为 0），返回存储分配的行号；写失败返回 null。</summary>
        long? Insert(Row row);

        /// <summary>整行写回（状态变化）；返回是否成功。</summary>
        bool Update(Row row);

        bool Delete(long id);

        /// <summary>删除 <paramref name="origin"/> 以外的全部行。</summary>
        void DeleteOtherOrigins(string origin);

        /// <summary>按创建先后读出全部行；读失败返回空列表。</summary>
        IReadOnlyList<Row> Load();
    }

    private readonly object _gate = new();
    private readonly Func<long> _clockMs = clockMs ?? (static () => 0);
    private List<Row> _rows = [];
    private bool _loaded;
    private long _synthetic;

    // 只读属性在锁内写、锁外读：volatile 保证其它线程（界面、补发循环）及时看到最新值
    private volatile IReadOnlyList<Row> _snapshot = [];
    private volatile string? _origin;
    private volatile bool _storageFailed;

    /// <summary>当前源的全部行（不可变快照，任意线程可读），按创建先后。</summary>
    public IReadOnlyList<Row> Snapshot => _snapshot;

    public string? Origin => _origin;

    /// <summary>有过一次存储失败：之后的行只在本次进程内保留。</summary>
    public bool StorageFailed => _storageFailed;

    /// <summary>还在排队（请求从未发出）的条数，离线提示条显示用。</summary>
    public int QueuedCount => Snapshot.Count(r => r.State == RowState.Queued);

    /// <summary>排队、发送中与未发送的条数（计入上限；已发送待确认的不计）。</summary>
    public int PendingCount() => Snapshot.Count(r => r.State != RowState.Sent);

    /// <summary>当前源的队列已到上限，新消息不再入队。</summary>
    public bool IsFull => PendingCount() >= maxPending;

    /// <summary>队列每次变化后触发（锁外调用）：控制器据此更新快照里的排队条数并通知界面。</summary>
    public event Action? Changed;

    /// <summary>当前源的某个聊天的队列行，按创建先后。</summary>
    public IReadOnlyList<Row> Rows(string chatKey) => Snapshot.Where(r => r.ChatKey == chatKey).ToList();

    public Row? Get(long outboxId) => Snapshot.FirstOrDefault(r => r.OutboxId == outboxId);

    /// <summary>
    /// 指定当前 harness 源。第一次调用时读库并做启动恢复；换到另一个源时清除其它源的行。同一个源重复调用无副作用。
    /// 调用前 <see cref="Enqueue"/> 与 <see cref="ClaimNext"/> 都不工作。
    /// </summary>
    public void Activate(string origin)
    {
        Action? callback;
        lock (_gate)
        {
            if (!_loaded)
            {
                _loaded = true;
                Recover();
            }
            if (Origin != origin)
            {
                _origin = origin;
                var dropped = _rows.Where(r => r.Origin != origin).ToList();
                _rows.RemoveAll(r => r.Origin != origin);
                if (dropped.Any(r => r.Id > 0)) Guard<bool>(() => { store.DeleteOtherOrigins(origin); return true; });
            }
            callback = Publish();
        }
        callback?.Invoke();
    }

    private void Recover()
    {
        foreach (var row in Guard(() => store.Load()) ?? [])
        {
            switch (row.State)
            {
                // 上次运行时请求在途，结果未知：交给用户决定，不自动重发
                case RowState.Sending:
                    var failed = row with { State = RowState.Failed };
                    _rows.Add(failed);
                    Guard(() => store.Update(failed));
                    break;
                // 服务器已经受理，聊天历史里就是真实消息：占位行不留
                case RowState.Sent:
                    if (row.Id > 0) Guard(() => store.Delete(row.Id));
                    break;
                default:
                    _rows.Add(row);
                    break;
            }
        }
    }

    /// <summary>入队一条离线发送的消息：请求不发出，等联网后补发。队列已满或还没有指定源时返回 null。</summary>
    public Row? Enqueue(Draft draft)
    {
        Action? callback;
        Row row;
        lock (_gate)
        {
            if (Origin is not { } origin) return null;
            if (PendingCount() >= maxPending) return null;
            var @base = new Row(0, draft.OutboxId, origin, draft.ChatKey, draft.SessionId, draft.Text, draft.Window, RowState.Queued, _clockMs());
            var id = Guard(() => store.Insert(@base));
            row = id is { } value ? @base with { Id = value } : @base with { Id = --_synthetic };
            if (id is null) _storageFailed = true;
            _rows.Add(row);
            callback = Publish();
        }
        callback?.Invoke();
        return row;
    }

    /// <summary>认领最早的排队行并记为发送中（先落盘再由调用方发请求）；没有排队行时返回 null。</summary>
    public Row? ClaimNext()
    {
        Action? callback;
        Row? claimed;
        lock (_gate)
        {
            var i = _rows.FindIndex(r => r.State == RowState.Queued);
            if (i < 0)
            {
                return null;
            }
            claimed = _rows[i] = _rows[i] with { State = RowState.Sending };
            if (claimed.Id > 0) Guard(() => store.Update(claimed));
            callback = Publish();
        }
        callback?.Invoke();
        return claimed;
    }

    /// <summary>补发成功：发送中转已发送，等服务端消息对账后移除。行已不在队列或不在发送中时什么也不做。</summary>
    public void MarkSent(long id) => Settle(id, RowState.Sent);

    /// <summary>补发失败：发送中转未发送，等用户重试或删除，不再自动重发。</summary>
    public void MarkFailed(long id) => Settle(id, RowState.Failed);

    /// <summary>认领后还没发出就中断了（补发途中离线、换源）：把发送中的行放回排队。请求没发出过，放回是安全的。</summary>
    public void Requeue(long id) => Settle(id, RowState.Queued);

    private void Settle(long id, RowState state)
    {
        Action? callback;
        lock (_gate)
        {
            var i = _rows.FindIndex(r => r.Id == id && r.State == RowState.Sending);
            if (i < 0)
            {
                return;
            }
            var row = _rows[i] = _rows[i] with { State = state };
            if (row.Id > 0) Guard(() => store.Update(row));
            callback = Publish();
        }
        callback?.Invoke();
    }

    /// <summary>删除一行（排队、已发送或未发送）；发送中的行删不掉，返回 false。</summary>
    public bool Remove(long outboxId)
    {
        Action? callback;
        bool removed;
        lock (_gate)
        {
            var i = _rows.FindIndex(r => r.OutboxId == outboxId && r.State != RowState.Sending);
            if (i < 0)
            {
                return false;
            }
            var row = _rows[i];
            _rows.RemoveAt(i);
            if (row.Id > 0) Guard(() => store.Delete(row.Id));
            removed = true;
            callback = Publish();
        }
        callback?.Invoke();
        return removed;
    }

    /// <summary>取出一条未发送的行并移出队列：用户点按重试时交给内存发送箱按在线流程重发。其它状态的行取不到。</summary>
    public Row? TakeFailed(long outboxId)
    {
        Action? callback;
        Row? taken;
        lock (_gate)
        {
            var i = _rows.FindIndex(r => r.OutboxId == outboxId && r.State == RowState.Failed);
            if (i < 0)
            {
                return null;
            }
            taken = _rows[i];
            _rows.RemoveAt(i);
            if (taken.Id > 0) Guard(() => store.Delete(taken.Id));
            callback = Publish();
        }
        callback?.Invoke();
        return taken;
    }

    /// <summary>发布不可变快照，并返回应当在锁外触发的变更通知。</summary>
    private Action? Publish()
    {
        _snapshot = _rows.ToArray();
        return Changed;
    }

    /// <summary>存储操作一律不外抛：失败即记一笔，返回 null。</summary>
    private T? Guard<T>(Func<T> block)
    {
        try
        {
            return block();
        }
        catch
        {
            _storageFailed = true;
            return default;
        }
    }

    public const int MaxPending = 200;

    /// <summary>
    /// 队列行映射成发送箱行时用的行号偏移：界面上的行号 = <see cref="QueueIdBase"/> + 行的 OutboxId，
    /// 与内存发送箱自己的行号（远小于它）不会相撞，重试与删除据此路由回队列。
    /// </summary>
    public const long QueueIdBase = 1_000_000_000L;

    public static bool IsQueueEntry(long entryId) => entryId >= QueueIdBase;

    public static long OutboxIdOf(long entryId) => entryId - QueueIdBase;

    /// <summary>队列行 → 发送箱行：页面沿用发送箱的渲染，排队中的行状态为 <see cref="Outbox.EntryState.Queued"/>。</summary>
    public static Outbox.Entry ToEntry(Row row) => new(
        Id: QueueIdBase + row.OutboxId,
        ChatKey: row.ChatKey,
        Text: row.Text,
        Display: row.Text,
        Receipts: [],
        State: row.State switch
        {
            RowState.Queued => Outbox.EntryState.Queued,
            RowState.Sending => Outbox.EntryState.Sending,
            RowState.Sent => Outbox.EntryState.Sent,
            _ => Outbox.EntryState.Failed,
        },
        Window: row.Window);
}
