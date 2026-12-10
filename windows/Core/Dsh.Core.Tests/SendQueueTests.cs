using Dsh.Core;
using Xunit;

namespace Dsh.Core.Tests;

/// <summary>
/// windows-offline-send-queue：离线发送队列的入队、按序认领、成功与失败、上限、换源清除与启动恢复
/// （与 Android 的 SendQueueTest 逐条对齐；存储用内存实现）。
/// </summary>
public sealed class SendQueueTests
{
    /// <summary>内存实现：可切换读写失败，记录调用，供断言持久化行为（控制器用例 QueuedSendTests 也用）。</summary>
    internal sealed class MemoryStore : SendQueue.ISendQueueStore
    {
        public SortedDictionary<long, SendQueue.Row> Table { get; } = [];
        public List<string> Calls { get; } = [];
        public bool FailWrites { get; set; }
        public bool FailReads { get; set; }
        private long _next;

        public long? Insert(SendQueue.Row row)
        {
            Calls.Add("insert");
            if (FailWrites) return null;
            var id = ++_next;
            Table[id] = row with { Id = id };
            return id;
        }

        public bool Update(SendQueue.Row row)
        {
            Calls.Add($"update:{row.State}");
            if (FailWrites) return false;
            Table[row.Id] = row;
            return true;
        }

        public bool Delete(long id)
        {
            Calls.Add("delete");
            if (FailWrites) return false;
            return Table.Remove(id);
        }

        public void DeleteOtherOrigins(string origin)
        {
            Calls.Add($"purge:{origin}");
            if (FailWrites) return;
            foreach (var key in Table.Where(kv => kv.Value.Origin != origin).Select(kv => kv.Key).ToList()) Table.Remove(key);
        }

        public IReadOnlyList<SendQueue.Row> Load()
        {
            Calls.Add("load");
            if (FailReads) throw new InvalidOperationException("unreadable");
            return Table.Values.ToList();
        }
    }

    private static SendQueue.Draft Draft(int n, string chat = "c1", long outboxId = 0) => new(
        outboxId == 0 ? n : outboxId,
        chat,
        $"s-{chat}",
        $"消息 {n}",
        10 * n);

    private static SendQueue Queue(SendQueue.ISendQueueStore? store = null, int max = SendQueue.MaxPending) =>
        new(store ?? new MemoryStore(), max);

    [Fact]
    public void EnqueueKeepsCreationOrderAndPersists()
    {
        var store = new MemoryStore();
        var q = Queue(store);
        q.Activate("http://a");
        var r1 = q.Enqueue(Draft(1));
        var r2 = q.Enqueue(Draft(2, "c2"));
        Assert.NotNull(r1);
        Assert.NotNull(r2);
        Assert.Equal(SendQueue.RowState.Queued, r1!.State);
        Assert.Equal([r1, r2], q.Snapshot);
        Assert.Equal(2, store.Table.Count);
        Assert.Equal(["load", "insert", "insert"], store.Calls); // 同一个源重复 Activate 不清库
        q.Activate("http://a");
        Assert.Equal(2, q.Snapshot.Count);
    }

    [Fact]
    public void EnqueueNeedsAnOrigin()
    {
        Assert.Null(Queue().Enqueue(Draft(1)));
    }

    [Fact]
    public void ClaimTakesOldestQueuedAndMarksSendingBeforeTheRequest()
    {
        var store = new MemoryStore();
        var q = Queue(store);
        q.Activate("http://a");
        var r1 = q.Enqueue(Draft(1))!;
        var r2 = q.Enqueue(Draft(2))!;
        var claimed = q.ClaimNext();
        Assert.Equal(r1.Id, claimed!.Id);
        Assert.Equal(SendQueue.RowState.Sending, claimed.State);
        Assert.Equal(SendQueue.RowState.Sending, store.Table[r1.Id].State); // 先落盘
        Assert.Equal(r2 with { State = SendQueue.RowState.Sending }, q.ClaimNext()); // 第二次认领跳过在途的第一条
        Assert.Null(q.ClaimNext());
    }

    [Fact]
    public void SentRowsWaitForReconciliationAndFailedRowsStay()
    {
        var q = Queue();
        q.Activate("http://a");
        var r = q.Enqueue(Draft(1))!;
        q.ClaimNext();
        q.MarkSent(r.Id);
        Assert.Equal(SendQueue.RowState.Sent, q.Get(r.OutboxId)!.State);
        Assert.Equal(0, q.PendingCount()); // 已发送待确认的不计入上限
        Assert.Equal(0, q.QueuedCount);
        var r2 = q.Enqueue(Draft(2))!;
        q.ClaimNext();
        q.MarkFailed(r2.Id);
        Assert.Equal(SendQueue.RowState.Failed, q.Get(r2.OutboxId)!.State);
        Assert.Equal(1, q.PendingCount());
        // 行不在发送中时，迟到的结果不改动它
        q.MarkFailed(r.Id);
        Assert.Equal(SendQueue.RowState.Sent, q.Get(r.OutboxId)!.State);
        q.MarkSent(r2.Id);
        Assert.Equal(SendQueue.RowState.Failed, q.Get(r2.OutboxId)!.State);
    }

    [Fact]
    public void LimitCountsPendingNotSent()
    {
        var q = Queue(max: 2);
        q.Activate("http://a");
        Assert.NotNull(q.Enqueue(Draft(1)));
        Assert.NotNull(q.Enqueue(Draft(2)));
        Assert.True(q.IsFull);
        Assert.Null(q.Enqueue(Draft(3)));
        var first = q.Snapshot[0];
        q.ClaimNext();
        q.MarkSent(first.Id); // 一条转已发送后腾出名额
        Assert.False(q.IsFull);
        Assert.NotNull(q.Enqueue(Draft(3)));
    }

    [Fact]
    public void RemoveRefusesInFlightRows()
    {
        var q = Queue();
        q.Activate("http://a");
        var r1 = q.Enqueue(Draft(1))!;
        var r2 = q.Enqueue(Draft(2))!;
        q.ClaimNext();
        Assert.False(q.Remove(r1.OutboxId)); // 发送中删不掉
        Assert.True(q.Remove(r2.OutboxId)); // 排队中可删
        Assert.Equal([r1 with { State = SendQueue.RowState.Sending }], q.Snapshot);
        q.MarkFailed(r1.Id);
        Assert.True(q.Remove(r1.OutboxId)); // 未发送可删
        Assert.Empty(q.Snapshot);
    }

    [Fact]
    public void TakeFailedMovesOnlyFailedRowsOut()
    {
        var q = Queue();
        q.Activate("http://a");
        var r1 = q.Enqueue(Draft(1))!;
        var r2 = q.Enqueue(Draft(2))!;
        Assert.Null(q.TakeFailed(r1.OutboxId)); // 排队中取不出
        q.ClaimNext();
        Assert.Null(q.TakeFailed(r1.OutboxId)); // 发送中取不出
        q.MarkFailed(r1.Id);
        Assert.Equal(r1 with { State = SendQueue.RowState.Failed }, q.TakeFailed(r1.OutboxId));
        Assert.Equal([r2], q.Snapshot);
        Assert.Null(q.TakeFailed(r1.OutboxId)); // 已经取走
    }

    [Fact]
    public void RequeuePutsBackAnUnsentClaimedRow()
    {
        var store = new MemoryStore();
        var q = Queue(store);
        q.Activate("http://a");
        var r = q.Enqueue(Draft(1))!;
        var claimed = q.ClaimNext()!;
        q.Requeue(claimed.Id);
        Assert.Equal(SendQueue.RowState.Queued, q.Get(r.OutboxId)!.State);
        Assert.Equal(SendQueue.RowState.Queued, store.Table[r.Id].State);
        Assert.Equal(1, q.QueuedCount);
        Assert.Equal(claimed with { State = SendQueue.RowState.Sending }, q.ClaimNext()); // 下次补发仍然先发它
        q.MarkFailed(claimed.Id);
        q.Requeue(claimed.Id); // 已经发出过（失败）的行放不回排队
        Assert.Equal(SendQueue.RowState.Failed, q.Get(r.OutboxId)!.State);
    }

    [Fact]
    public void SwitchingOriginDropsOtherOrigins()
    {
        var store = new MemoryStore();
        var q = Queue(store);
        q.Activate("http://a");
        q.Enqueue(Draft(1));
        q.Activate("http://b");
        Assert.Empty(q.Snapshot); // 不再显示上一个源的排队消息
        Assert.Empty(store.Table);
        Assert.Equal("purge:http://b", store.Calls.Last());
        var b = q.Enqueue(Draft(2))!;
        Assert.Equal("http://b", b.Origin);
        q.Activate("http://b");
        Assert.Equal([b], q.Snapshot);
    }

    [Fact]
    public void StartupTurnsLeftoverSendingIntoFailedAndDropsSent()
    {
        var store = new MemoryStore();
        static SendQueue.Row Seeded(long id, SendQueue.RowState state, string origin = "http://a") =>
            new(id, id, origin, "c1", "s1", $"消息 {id}", 1, state, id);
        // 上次运行留下的四行：排队、发送中、已发送、未发送（另一个源还有一行）
        store.Table[1] = Seeded(1, SendQueue.RowState.Queued);
        store.Table[2] = Seeded(2, SendQueue.RowState.Sending);
        store.Table[3] = Seeded(3, SendQueue.RowState.Sent);
        store.Table[4] = Seeded(4, SendQueue.RowState.Failed);
        store.Table[5] = Seeded(5, SendQueue.RowState.Queued, "http://old");
        var q = Queue(store);
        q.Activate("http://a");
        Assert.Equal(
            [SendQueue.RowState.Queued, SendQueue.RowState.Failed, SendQueue.RowState.Failed],
            q.Snapshot.Select(r => r.State).ToArray()); // 发送中转未发送、已发送删除、旧源的行清除
        Assert.Equal([1L, 2L, 4L], store.Table.Keys.Order().ToArray());
        Assert.Equal(SendQueue.RowState.Failed, store.Table[2].State);
        Assert.Equal(1, q.QueuedCount);
    }

    [Fact]
    public void UnreadableStoreMeansNoQueue()
    {
        var store = new MemoryStore { FailReads = true };
        var q = Queue(store);
        q.Activate("http://a");
        Assert.Empty(q.Snapshot);
        Assert.True(q.StorageFailed); // 读不出来说明库有问题：之后的行不一定保得住，界面据此提示
        Assert.NotNull(q.Enqueue(Draft(1)));
    }

    [Fact]
    public void WriteFailuresKeepTheRowForThisProcess()
    {
        var store = new MemoryStore();
        var q = Queue(store);
        q.Activate("http://a");
        store.FailWrites = true;
        var r = q.Enqueue(Draft(1))!;
        Assert.True(q.StorageFailed);
        Assert.True(r.Id < 0); // 没有落盘的临时号
        var claimed = q.ClaimNext()!;
        q.MarkSent(claimed.Id);
        Assert.Equal(0, q.PendingCount());
        Assert.True(q.Remove(r.OutboxId)); // 不外抛
    }

    [Fact]
    public void ThrowingStoreNeverEscapes()
    {
        var store = new ThrowingStore();
        var q = Queue(store);
        q.Activate("http://a");
        Assert.NotNull(q.Enqueue(Draft(1)));
        Assert.NotNull(q.ClaimNext());
        Assert.True(q.StorageFailed);
        Assert.Single(q.Snapshot);
    }

    [Fact]
    public void RowsAreFilteredPerChat()
    {
        var q = Queue();
        q.Activate("http://a");
        var r1 = q.Enqueue(Draft(1, "c1"))!;
        var r2 = q.Enqueue(Draft(2, "c2"))!;
        Assert.Equal([r1], q.Rows("c1"));
        Assert.Equal([r2], q.Rows("c2"));
        Assert.Equal(r2, q.Get(r2.OutboxId));
    }

    [Fact]
    public void QueueRowsMapToOutboxEntriesWithDistinctIds()
    {
        var q = Queue();
        q.Activate("http://a");
        var r = q.Enqueue(Draft(1, outboxId: 7))!;
        var entry = SendQueue.ToEntry(r);
        Assert.Equal(SendQueue.QueueIdBase + 7, entry.Id);
        Assert.True(SendQueue.IsQueueEntry(entry.Id));
        Assert.Equal(7, SendQueue.OutboxIdOf(entry.Id));
        Assert.False(SendQueue.IsQueueEntry(7));
        Assert.Equal(Outbox.EntryState.Queued, entry.State);
        Assert.Equal(r.Text, entry.Text);
        Assert.Empty(entry.Receipts);
        q.ClaimNext();
        Assert.Equal(Outbox.EntryState.Sending, SendQueue.ToEntry(q.Get(7)!).State);
        q.MarkSent(r.Id);
        Assert.Equal(Outbox.EntryState.Sent, SendQueue.ToEntry(q.Get(7)!).State);
        q = Queue();
        q.Activate("http://a");
        var f = q.Enqueue(Draft(1, outboxId: 7))!;
        q.ClaimNext();
        q.MarkFailed(f.Id);
        Assert.Equal(Outbox.EntryState.Failed, SendQueue.ToEntry(q.Get(7)!).State);
    }

    [Fact]
    public void ChangedFiresOncePerMutationOutsideTheLock()
    {
        var q = Queue();
        var fired = 0;
        q.Changed += () => fired++;
        q.Activate("http://a");
        var before = fired;
        var r = q.Enqueue(Draft(1))!;
        Assert.Equal(before + 1, fired);
        q.ClaimNext();
        q.MarkSent(r.Id);
        q.Remove(r.OutboxId);
        Assert.Equal(before + 4, fired);
        q.ClaimNext(); // 没有变化不触发
        Assert.Equal(before + 4, fired);
    }

    private sealed class ThrowingStore : SendQueue.ISendQueueStore
    {
        private static InvalidOperationException Boom() => new("disk full");
        public long? Insert(SendQueue.Row row) => throw Boom();
        public bool Update(SendQueue.Row row) => throw Boom();
        public bool Delete(long id) => throw Boom();
        public void DeleteOtherOrigins(string origin) => throw Boom();
        public IReadOnlyList<SendQueue.Row> Load() => throw Boom();
    }
}

/// <summary>windows-offline-send-queue：共用的两轮对账规则、显示顺序号与放回发送箱（与 Android 的 OutboxTest 对齐）。</summary>
public sealed class OutboxQueueTests
{
    private static Outbox.UserRow Row(long? order, string text) => new(order, text);

    [Fact]
    public void MatchPendingLetsNonFailedRowsMatchFirstAndFailedRowsUseTheRest()
    {
        var rows = new[] { Row(11, "好的"), Row(12, "好的") };
        var pending = new[]
        {
            new Outbox.Pending("好的", 10, Failed: true), // 失败行排在前面也不抢非失败行的确认
            new Outbox.Pending("好的", 10, Failed: false),
        };
        // 只有一条同文本的服务端行时给非失败行
        Assert.Equal([false, true], Outbox.MatchPending(pending, rows.Take(1).ToArray()));
        // 各有一条时都确认
        Assert.Equal([true, true], Outbox.MatchPending(pending, rows));
    }

    [Fact]
    public void MatchPendingNeedsOrderAboveWindowAndNormalizedText()
    {
        var pending = new[] { new Outbox.Pending("你好  世界", 20, Failed: true) };
        Assert.Equal([false], Outbox.MatchPending(pending, [Row(20, "你好 世界")])); // 顺序值不大于窗口
        Assert.Equal([false], Outbox.MatchPending(pending, [Row(null, "你好 世界")]));
        Assert.Equal([false], Outbox.MatchPending(pending, [Row(21, "你好 别的世界")]));
        Assert.Equal([true], Outbox.MatchPending(pending, [Row(21, "  你好   世界 ")]));
    }

    [Fact]
    public void QueuedRowsNeverReconcile()
    {
        var o = new Outbox();
        var queued = o.Restore(new Outbox.Entry(5, "k", "好的", "好的", [], Outbox.EntryState.Queued, 0));
        var added = o.Add("k", "好的", "好的", window: 0);
        var failed = o.SetState(added.Id, Outbox.EntryState.Failed)!;
        // 一条同文本的服务端行：给失败行，不给从未发出的排队行
        Assert.Equal([failed.Id], o.Reconcile("k", [Row(1, "好的")]));
        Assert.Equal([queued], o.Entries("k"));
    }

    [Fact]
    public void ReservedIdsStayAboveRestoredRowsAfterRestart()
    {
        var o = new Outbox();
        o.ReserveUpTo(41); // 上次运行留在队列里的行号
        Assert.Equal(42, o.ReserveId());
        var back = o.Restore(new Outbox.Entry(7, "k", "稍后", "稍后", [], Outbox.EntryState.Sending, 3));
        var added = o.Add("k", "新消息", "新消息", window: 3);
        Assert.Equal(43, added.Id); // 新行号不会与放回的行相撞
        Assert.Equal([back.Id, added.Id], o.Entries("k").Select(e => e.Id).ToArray());
        Assert.Equal("稍后", o.Get(7)!.Text);
    }
}
