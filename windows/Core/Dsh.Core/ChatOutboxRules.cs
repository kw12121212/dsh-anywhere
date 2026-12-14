namespace Dsh.Core;

/// <summary>
/// 发送箱对账的组合规则（specs/windows-app 的 chat-outbox、windows-bot-chat-outbox-retry 与
/// windows-offline-send-queue）：经典聊天视图调用的纯函数。两轮匹配本身在 <see cref="Outbox.MatchPending"/>；这里只决定
/// 拿哪些服务端用户行来对、对账窗口取多少、内存发送箱的行与离线队列的行怎么一起参与。
/// </summary>
public static class ChatOutboxRules
{
    /// <summary>私聊的对账行：当前列表里由用户发出的消息，顺序值取服务端 seq。</summary>
    public static IReadOnlyList<Outbox.UserRow> BotUserRows(IEnumerable<ChatRender.Item> items) =>
        items.OfType<ChatRender.Item.Message>()
            .Where(m => m.Data.FromUser)
            .Select(m => new Outbox.UserRow(m.Data.Seq, m.Data.Markdown))
            .ToList();

    /// <summary>
    /// 群聊的对账行：群页里的用户行。真实 room-chat 的用户行没有 seq（实测 {id, kind:user, text, time}），
    /// 顺序值取服务端 time。
    /// </summary>
    public static IReadOnlyList<Outbox.UserRow> RoomUserRows(IEnumerable<DsbotModels.ChatItem> pageItems) =>
        pageItems.Where(i => i.Kind == "user").Select(RoomUserRow).ToList();

    /// <summary>群聊里的一条服务端用户行（页面与 feed 事件共用）。</summary>
    public static Outbox.UserRow RoomUserRow(DsbotModels.ChatItem item) =>
        new(item.Time ?? item.Seq, item.Text ?? string.Empty);

    /// <summary>群页里的最大 time（服务端时钟，与本机时钟无关）；没有用户行时保持 <paramref name="current"/>。</summary>
    public static long MaxTime(IReadOnlyList<Outbox.UserRow> rows, long current = -1)
    {
        var max = current;
        foreach (var row in rows)
        {
            if (row.Order is { } order) max = Math.Max(max, order);
        }
        return max;
    }

    /// <summary>
    /// 对账窗口（发送时的服务端顺序位置，只有排在它之后的服务端用户行才能确认这条本地消息）：私聊取已知的最大 seq；
    /// 群聊以服务端 time 为顺序值，取已读到的群页最大 time。群页还没读到时取最大值——宁可不自动确认，也不让旧消息误认。
    /// 私聊取传进来的整个条目列表。
    /// </summary>
    public static long SendWindow(bool isRoom, long roomPageMaxTime, IEnumerable<ChatRender.Item> items) => isRoom
        ? (roomPageMaxTime >= 0 ? roomPageMaxTime : long.MaxValue)
        : items.OfType<ChatRender.Item.Message>().Select(m => m.Data.Seq ?? 0L).DefaultIfEmpty(0L).Max();

    /// <summary>一次对账的结果：被服务端确认而移除的内存发送箱行，以及被确认、应由调用方从离线队列删除的队列行。</summary>
    public sealed record Reconciled(IReadOnlyList<long> RemovedEntries, IReadOnlyList<long> RemovedQueueRows)
    {
        public static readonly Reconciled None = new([], []);
    }

    /// <summary>
    /// 用服务端用户行对账，消掉已被确认的本地行。内存发送箱与离线队列里已经发出过的行（已发送待确认、未发送）
    /// 用同一段两轮匹配规则一起对，所以两处的行不会抢走同一条服务端消息的确认；排队中的行请求从未发出，不参与。
    /// 队列行的删除留给调用方（经会话控制器），这里只返回该删哪些。
    /// </summary>
    public static Reconciled Reconcile(
        Outbox outbox,
        string chatKey,
        IReadOnlyList<Outbox.UserRow> rows,
        IReadOnlyList<SendQueue.Row> queuedRows)
    {
        var queued = queuedRows
            .Where(r => r.State is SendQueue.RowState.Sent or SendQueue.RowState.Failed)
            .ToList();
        if (queued.Count == 0)
        {
            return new Reconciled(outbox.Reconcile(chatKey, rows), []);
        }
        var own = outbox.Entries(chatKey).Where(e => e.State != Outbox.EntryState.Queued).ToList();
        var pending = own
            .Select(e => new Outbox.Pending(e.Text, e.Window, e.State == Outbox.EntryState.Failed))
            .Concat(queued.Select(r => new Outbox.Pending(r.Text, r.Window, r.State == SendQueue.RowState.Failed)))
            .ToList();
        var hit = Outbox.MatchPending(pending, rows);
        var removedEntries = new List<long>();
        var removedQueueRows = new List<long>();
        for (var i = 0; i < own.Count; i++)
        {
            if (!hit[i]) continue;
            outbox.Remove(own[i].Id);
            removedEntries.Add(own[i].Id);
        }
        for (var j = 0; j < queued.Count; j++)
        {
            if (hit[own.Count + j]) removedQueueRows.Add(queued[j].OutboxId);
        }
        return new Reconciled(removedEntries, removedQueueRows);
    }
}
