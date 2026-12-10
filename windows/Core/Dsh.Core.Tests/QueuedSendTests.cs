using System.Net.Sockets;
using System.Text;
using Dsh.Core;
using Xunit;

namespace Dsh.Core.Tests;

/// <summary>
/// windows-offline-send-queue：会话控制器一层的离线排队与补发——离线查看期间只入队不发请求、恢复在线后按先后补发、
/// 被拒绝继续下一条、网络失败停止并按退避重试、会话失效停止到下次恢复在线、补发在途时连接断开或又恢复、
/// 换源清除、启动恢复，以及界面用到的接口（排队条数通知、取行、删除、取出重试）。
/// </summary>
public sealed class QueuedSendTests
{
    private const string Chat = "b1";

    private static SendQueue.Draft Draft(int n, string chat = Chat) => new(n, chat, $"s-{chat}", $"消息 {n}", 10 * n);

    /// <summary>往 /api/bot 发第 <paramref name="n"/> 条消息时请求体的原文（端点包装 + payload），用来核对补发的先后与内容。</summary>
    private static string Payload(int n, string chat = Chat) => Encoding.UTF8.GetString(
        DsbotTransportClient.BuildBotRequest(OfflineViewingTests.Url, "send", BotChatApi.SendPayload($"s-{chat}", $"消息 {n}")).Body ?? []);

    private static SendQueue.RowState[] States(WindowsSessionController controller, string chat = Chat) =>
        controller.QueuedSendRows(chat).Select(r => r.State).ToArray();

    private static bool Is(WindowsSessionController controller, params SendQueue.RowState[] expected) =>
        States(controller).SequenceEqual(expected);

    private static List<string> SendTexts(IHttpTransport api)
    {
        var requests = ((SessionTransportControllerTests.ScriptedHttpTransport)api).Requests;
        lock (requests)
        {
            return requests.Where(OfflineViewingTests.IsSend).Select(r => Encoding.UTF8.GetString(r.Body ?? [])).ToList();
        }
    }

    private static long[] RequestedSleeps(OfflineViewingTests.Harness h)
    {
        lock (h.Sleep.Requested) return h.Sleep.Requested.ToArray();
    }

    /// <summary>回到在线（离线查看里把服务器放回来，放行第一次自动重连的等待）。</summary>
    private static void BringServerBack(OfflineViewingTests.Harness h, ref bool serverUp)
    {
        serverUp = true;
        h.Sleep.Release();
        h.Wait(s => s.Status == WindowsConnectionStatus.Online, "恢复在线");
    }

    /// <summary>
    /// 可以把 send 请求扣住不放的 /api/bot 传输：用来制造「补发在途时连接断了 / 又恢复了」。
    /// 非_send 请求与放行后的 send 请求都按 <c>reply</c> 应答。
    /// </summary>
    private sealed class GatedApiTransport(Func<HttpRequestSpec, HttpResponseSpec> reply) : IHttpTransport
    {
        private readonly TaskCompletionSource _gate = new(TaskCreationOptions.RunContinuationsAsynchronously);
        private int _held;

        /// <summary>第几条 send 请求（含）之前扣住不放，直到 <see cref="Release"/>。</summary>
        public int HoldUpTo { get; init; }

        public bool Holding => Volatile.Read(ref _held) > 0;

        public List<string> SendBodies { get; } = [];

        public void Release() => _gate.TrySetResult();

        public async Task<HttpResponseSpec> SendAsync(HttpRequestSpec request, CancellationToken cancellationToken = default)
        {
            if (!OfflineViewingTests.IsSend(request)) return reply(request);
            int index;
            lock (SendBodies)
            {
                SendBodies.Add(Encoding.UTF8.GetString(request.Body ?? []));
                index = SendBodies.Count;
            }
            if (index <= HoldUpTo)
            {
                Interlocked.Increment(ref _held);
                await _gate.Task.ConfigureAwait(false);
                Interlocked.Decrement(ref _held);
            }
            return reply(request);
        }
    }

    [Fact]
    public async Task OfflineViewing_QueuesWithoutSending_AndFlushesInOrderOnceBackOnline()
    {
        using var h = new OfflineViewingTests.Harness();
        h.SeedCache();
        var serverUp = false;
        var api = OfflineViewingTests.OnlineApi();
        var changes = 0;
        var controller = h.Build(OfflineViewingTests.RefusedProbe(() => serverUp), api, OfflineViewingTests.HoldingFeed(),
            queueStore: new SendQueueTests.MemoryStore(), onSendQueueChanged: () => Interlocked.Increment(ref changes));
        try
        {
            controller.Start();
            h.Wait(s => s.OfflineViewing, "离线查看");

            // 离线查看期间发送：只入队，一条请求都不发；离线提示条显示排队条数，界面收到重画通知
            Assert.True(await controller.QueueOfflineSendAsync(Draft(1)));
            Assert.True(await controller.QueueOfflineSendAsync(Draft(2)));
            Assert.True(await controller.QueueOfflineSendAsync(Draft(3, "b2")));
            var queued = h.Wait(s => s.QueuedSends == 3, "离线提示条显示 3 条排队");
            Assert.Equal(WindowsConnectionStatus.Offline, queued.Status);
            Assert.True(queued.OfflineViewing);
            Assert.Equal([SendQueue.RowState.Queued, SendQueue.RowState.Queued], States(controller));
            Assert.Empty(SendTexts(api));
            Assert.True(changes >= 4, $"每次队列变化都通知界面，实际 {changes} 次");

            // 服务器回来：恢复在线后按先后补发，三条都转已发送，提示条的排队条数回到 0
            BringServerBack(h, ref serverUp);
            h.WaitUntil(() => States(controller).All(s => s == SendQueue.RowState.Sent)
                && States(controller, "b2").SequenceEqual([SendQueue.RowState.Sent]), "三条排队消息都补发成功");
            Assert.Equal([Payload(1), Payload(2), Payload(3, "b2")], SendTexts(api));
            Assert.Equal(0, controller.CurrentSnapshot.QueuedSends);
            Assert.Equal([1_000L], RequestedSleeps(h)); // 补发顺利：除了自动重连没有别的等待
        }
        finally
        {
            controller.Stop();
        }
    }

    [Fact]
    public async Task RejectedRows_BecomeFailed_AndFlushContinuesWithTheRest()
    {
        using var h = new OfflineViewingTests.Harness();
        h.SeedCache();
        var serverUp = false;
        var api = OfflineViewingTests.OnlineApi(req => Encoding.UTF8.GetString(req.Body ?? []).Contains("\"消息 2\"")
            ? OfflineViewingTests.SendRejected
            : null);
        var controller = h.Build(OfflineViewingTests.RefusedProbe(() => serverUp), api, OfflineViewingTests.HoldingFeed(),
            queueStore: new SendQueueTests.MemoryStore());
        try
        {
            controller.Start();
            h.Wait(s => s.OfflineViewing, "离线查看");
            foreach (var n in new[] { 1, 2, 3 }) Assert.True(await controller.QueueOfflineSendAsync(Draft(n)));

            // 服务器拒绝第二条（如会话已不存在）：只把这一条转未发送，第三条照发
            BringServerBack(h, ref serverUp);
            h.WaitUntil(() => States(controller).Count(s => s != SendQueue.RowState.Queued) == 3, "三条都有了结果");
            Assert.Equal([SendQueue.RowState.Sent, SendQueue.RowState.Failed, SendQueue.RowState.Sent], States(controller));
            Assert.Equal([Payload(1), Payload(2), Payload(3)], SendTexts(api));
            Assert.Equal("消息 2", controller.QueuedSendRows(Chat)[1].Text);
            Assert.Equal([1_000L], RequestedSleeps(h)); // 被拒绝不重试
            Assert.Equal(0, controller.CurrentSnapshot.QueuedSends);
        }
        finally
        {
            controller.Stop();
        }
    }

    [Fact]
    public async Task NetworkFailure_StopsFlush_AndRetriesWithGrowingBackoffWhileStillOnline()
    {
        using var h = new OfflineViewingTests.Harness();
        h.SeedCache();
        var serverUp = false;
        var failing = 2; // 前两条补发请求遇到网络失败
        var api = OfflineViewingTests.OnlineApi(_ => Interlocked.Decrement(ref failing) >= 0
            ? throw new HttpRequestException("down")
            : null);
        var controller = h.Build(OfflineViewingTests.RefusedProbe(() => serverUp), api, OfflineViewingTests.HoldingFeed(),
            queueStore: new SendQueueTests.MemoryStore());
        try
        {
            controller.Start();
            h.Wait(s => s.OfflineViewing, "离线查看");
            foreach (var n in new[] { 1, 2, 3 }) Assert.True(await controller.QueueOfflineSendAsync(Draft(n)));

            // 第一条发出后网络失败：这一条转未发送，其余保持排队，本轮停止，1 秒后重试
            BringServerBack(h, ref serverUp);
            h.WaitUntil(() => RequestedSleeps(h).Length >= 2, "网络失败后排定一次补发重试");
            Assert.Equal([SendQueue.RowState.Failed, SendQueue.RowState.Queued, SendQueue.RowState.Queued], States(controller));
            Assert.Equal([1_000L, 1_000L], RequestedSleeps(h));
            Assert.Equal([Payload(1)], SendTexts(api)); // 失败的那条不会自动重发

            // 重试时第二条也网络失败：退避加到 2 秒；第一条仍是未发送
            h.Sleep.Release();
            h.WaitUntil(() => RequestedSleeps(h).Length >= 3, "第二次重试的等待");
            Assert.Equal([SendQueue.RowState.Failed, SendQueue.RowState.Failed, SendQueue.RowState.Queued], States(controller));
            Assert.Equal([1_000L, 1_000L, 2_000L], RequestedSleeps(h));

            // 再重试：第三条发出并受理，补发结束，不再排定等待
            h.Sleep.Release();
            h.WaitUntil(() => States(controller)[2] == SendQueue.RowState.Sent, "第三条补发成功");
            Assert.Equal([Payload(1), Payload(2), Payload(3)], SendTexts(api));
            Assert.Equal([1_000L, 1_000L, 2_000L], RequestedSleeps(h));
        }
        finally
        {
            controller.Stop();
        }
    }

    [Fact]
    public async Task SessionExpired_StopsFlushWithoutRetry_AndContinuesOnTheNextOnline()
    {
        using var h = new OfflineViewingTests.Harness();
        h.SeedCache();
        var serverUp = false;
        var expired = 1; // 只有第一次补发请求遇到会话失效（重新认证之前）
        var api = OfflineViewingTests.OnlineApi(_ => Interlocked.Decrement(ref expired) >= 0 ? new HttpResponseSpec(401, [], []) : null);
        var controller = h.Build(OfflineViewingTests.RefusedProbe(() => serverUp), api, OfflineViewingTests.HoldingFeed(),
            queueStore: new SendQueueTests.MemoryStore());
        try
        {
            controller.Start();
            h.Wait(s => s.OfflineViewing, "离线查看");
            foreach (var n in new[] { 1, 2, 3 }) Assert.True(await controller.QueueOfflineSendAsync(Draft(n)));

            // 补发时发现会话失效：这一条转未发送并停住，其余保持排队，也不排定重试
            BringServerBack(h, ref serverUp);
            h.WaitUntil(() => States(controller)[0] == SendQueue.RowState.Failed, "会话失效的那一条转未发送");
            Assert.Equal([SendQueue.RowState.Failed, SendQueue.RowState.Queued, SendQueue.RowState.Queued], States(controller));
            Assert.Equal([Payload(1)], SendTexts(api));
            Assert.Equal([1_000L], RequestedSleeps(h));

            // 重新认证后恢复在线（这里用睡眠唤醒模拟）：其余两条接着补发，未发送的那条不自动重发
            var mark = h.Snapshots.Count;
            controller.SetSuspended(true);
            controller.SetSuspended(false);
            h.Wait(s => s.Status == WindowsConnectionStatus.Online, "重新恢复在线", after: mark);
            h.WaitUntil(() => States(controller).Skip(1).All(s => s == SendQueue.RowState.Sent), "其余两条补发成功");
            Assert.Equal([SendQueue.RowState.Failed, SendQueue.RowState.Sent, SendQueue.RowState.Sent], States(controller));
            Assert.Equal([Payload(1), Payload(2), Payload(3)], SendTexts(api));
            Assert.Equal([1_000L], RequestedSleeps(h));
        }
        finally
        {
            controller.Stop();
        }
    }

    [Fact]
    public async Task ConnectionGoneWhileAQueuedSendIsInFlight_PutsTheNextClaimedRowBack_AndSendsItOnTheNextOnline()
    {
        using var h = new OfflineViewingTests.Harness();
        h.SeedCache();
        var serverUp = false;
        var api = new GatedApiTransport(req => SessionTransportControllerTests.StandardApiReply(req)) { HoldUpTo = 1 };
        var controller = h.Build(OfflineViewingTests.RefusedProbe(() => serverUp), api, OfflineViewingTests.HoldingFeed(),
            queueStore: new SendQueueTests.MemoryStore());
        try
        {
            controller.Start();
            h.Wait(s => s.OfflineViewing, "离线查看");
            foreach (var n in new[] { 1, 2 }) Assert.True(await controller.QueueOfflineSendAsync(Draft(n)));

            // 服务器回来：第一条补发请求扣住在途
            BringServerBack(h, ref serverUp);
            h.WaitUntil(() => api.Holding, "第一条补发请求在途");
            Assert.Equal([SendQueue.RowState.Sending, SendQueue.RowState.Queued], States(controller));

            // 在途时系统睡眠：连接作废、界面转断开；这条请求随后才回来（已受理）
            controller.SetSuspended(true);
            Assert.Equal(WindowsConnectionStatus.Disconnected, controller.CurrentSnapshot.Status);
            api.Release();
            h.WaitUntil(() => States(controller)[0] == SendQueue.RowState.Sent, "在途那条记为已发送");
            Thread.Sleep(100);
            Assert.Single(api.SendBodies); // 第二条没发出去
            Assert.Equal([SendQueue.RowState.Sent, SendQueue.RowState.Queued], States(controller)); // 认领过又放回排队

            // 唤醒恢复在线：第二条才发出
            var mark = h.Snapshots.Count;
            controller.SetSuspended(false);
            h.Wait(s => s.Status == WindowsConnectionStatus.Online, "唤醒后恢复在线", after: mark);
            h.WaitUntil(() => States(controller)[1] == SendQueue.RowState.Sent, "第二条补发成功");
            Assert.Equal([Payload(1), Payload(2)], api.SendBodies);
        }
        finally
        {
            controller.Stop();
        }
    }

    [Fact]
    public async Task BackOnlineWhileAQueuedSendIsStillInFlight_FlushesTheRestAfterwards()
    {
        using var h = new OfflineViewingTests.Harness();
        h.SeedCache();
        var serverUp = false;
        // 第一条（被扣住的那条）最终带回 401：旧连接上迟到的会话失效
        var sends = 0;
        var api = new GatedApiTransport(req => OfflineViewingTests.IsSend(req) && Interlocked.Increment(ref sends) == 1
            ? new HttpResponseSpec(401, [], [])
            : SessionTransportControllerTests.StandardApiReply(req))
        { HoldUpTo = 1 };
        var controller = h.Build(OfflineViewingTests.RefusedProbe(() => serverUp), api, OfflineViewingTests.HoldingFeed(),
            queueStore: new SendQueueTests.MemoryStore());
        try
        {
            controller.Start();
            h.Wait(s => s.OfflineViewing, "离线查看");
            foreach (var n in new[] { 1, 2 }) Assert.True(await controller.QueueOfflineSendAsync(Draft(n)));

            BringServerBack(h, ref serverUp);
            h.WaitUntil(() => api.Holding, "第一条补发请求在途");

            // 在途期间断开又恢复在线：这时补发循环还占着，恢复在线的要求先记下
            controller.SetSuspended(true);
            var mark = h.Snapshots.Count;
            controller.SetSuspended(false);
            h.Wait(s => s.Status == WindowsConnectionStatus.Online, "重新恢复在线", after: mark);
            Assert.Equal([SendQueue.RowState.Sending, SendQueue.RowState.Queued], States(controller));

            // 迟到的 401 把第一条转未发送并结束那一轮；记下的要求让补发再看一眼队列，第二条照发
            api.Release();
            h.WaitUntil(() => States(controller)[1] == SendQueue.RowState.Sent, "第二条补发成功");
            Assert.Equal([SendQueue.RowState.Failed, SendQueue.RowState.Sent], States(controller));
            Assert.Equal([Payload(1), Payload(2)], api.SendBodies);
        }
        finally
        {
            controller.Stop();
        }
    }

    [Fact]
    public async Task EnqueueJustAfterComingBackOnline_FlushesWithoutWaitingForTheNextReconnect()
    {
        using var h = new OfflineViewingTests.Harness();
        var api = OfflineViewingTests.OnlineApi();
        var controller = h.Build(OfflineViewingTests.RefusedProbe(() => true), api, OfflineViewingTests.HoldingFeed(),
            queueStore: new SendQueueTests.MemoryStore());
        try
        {
            controller.Start();
            h.Wait(s => s.Status == WindowsConnectionStatus.Online, "在线");

            // 界面判断离线与真正入队之间连上了：这一行不能干等到下一次恢复在线
            Assert.True(await controller.QueueOfflineSendAsync(Draft(1)));
            h.WaitUntil(() => Is(controller, SendQueue.RowState.Sent), "入队后立即补发");
            Assert.Equal([Payload(1)], SendTexts(api));
            Assert.Empty(RequestedSleeps(h));
        }
        finally
        {
            controller.Stop();
        }
    }

    [Fact]
    public async Task SwitchingOrigin_DropsQueuedRowsOfThePreviousOrigin()
    {
        using var h = new OfflineViewingTests.Harness();
        h.SeedCache();
        const string urlB = "https://other.example.test:13080/";
        var switched = false;
        var bProbes = 0;
        var probe = new SessionTransportControllerTests.ScriptedHttpTransport(req =>
        {
            if (req.Url.Contains("token=tok-b"))
            {
                return new HttpResponseSpec(303, [("Set-Cookie", "dsh-auth-1=fresh-b; Path=/"), ("Location", "/")], []);
            }
            if (switched)
            {
                // 建会话时的跟随请求成功，之后 B 不可达
                return Interlocked.Increment(ref bProbes) == 1
                    ? new HttpResponseSpec(200, [], [])
                    : throw new SocketException((int)SocketError.ConnectionRefused);
            }
            throw new SocketException((int)SocketError.ConnectionRefused);
        });
        var api = new SessionTransportControllerTests.ScriptedHttpTransport(req =>
            switched ? throw new HttpRequestException("down") : SessionTransportControllerTests.StandardApiReply(req));
        // A 不可达（没有打开过 feed），B 的订阅建不起来
        var sse = new SessionTransportControllerTests.ScriptedSseStream((_, url, _, ct) =>
            url.Contains("other.example.test")
                ? SessionTransportControllerTests.ThrowStream(new HttpRequestException("down"), ct)
                : SessionTransportControllerTests.HoldOpen(OfflineViewingTests.Hello, ct));
        var store = new SendQueueTests.MemoryStore();
        var controller = h.Build(probe, api, sse, queueStore: store);
        try
        {
            controller.Start();
            h.Wait(s => s.OfflineViewing, "A 的离线查看");
            Assert.True(await controller.QueueOfflineSendAsync(Draft(1)));
            Assert.True(await controller.QueueOfflineSendAsync(Draft(2)));

            // 把地址改成另一个源：A 的排队消息不会跟着过去，也不会在 B 下面补发
            switched = true;
            await controller.SubmitUrlAsync(urlB + "?token=tok-b");
            var error = h.Wait(s => s.CleanUrl == urlB && s.Status == WindowsConnectionStatus.Offline, "B 的不可达结果");
            Assert.Equal(0, error.QueuedSends);
            Assert.Empty(controller.QueuedSendRows(Chat));
            Assert.Empty(store.Table);
            Assert.Contains("purge:https://other.example.test:13080", store.Calls);
            Assert.Empty(SendTexts(api));
        }
        finally
        {
            controller.Stop();
        }
    }

    [Fact]
    public async Task StartupRecoversLeftoverRows_AndFlushesTheQueuedOnes()
    {
        using var h = new OfflineViewingTests.Harness();
        var api = OfflineViewingTests.OnlineApi();
        var store = new SendQueueTests.MemoryStore();
        static SendQueue.Row Seeded(long id, SendQueue.RowState state, string origin = OfflineViewingTests.Origin) =>
            new(id, id, origin, Chat, "s-b1", $"消息 {id}", 1, state, id);
        // 上次运行留下的行：排队、发送中（结果未知）、已发送待确认、未发送，另一个源还有一行
        store.Table[1] = Seeded(1, SendQueue.RowState.Queued);
        store.Table[2] = Seeded(2, SendQueue.RowState.Sending);
        store.Table[3] = Seeded(3, SendQueue.RowState.Sent);
        store.Table[4] = Seeded(4, SendQueue.RowState.Failed);
        store.Table[5] = Seeded(5, SendQueue.RowState.Queued, "https://old.example.test:13080");
        var controller = h.Build(OfflineViewingTests.RefusedProbe(() => true), api, OfflineViewingTests.HoldingFeed(), queueStore: store);
        try
        {
            controller.Start();
            h.Wait(s => s.Status == WindowsConnectionStatus.Online, "在线");

            // 发送中的转未发送、已发送的删除、旧源的行清除；排队的第一条在第一次连上后补发
            h.WaitUntil(() => Is(controller, SendQueue.RowState.Sent, SendQueue.RowState.Failed, SendQueue.RowState.Failed),
                "启动恢复并补发排队的那一条");
            Assert.Equal([1L, 2L, 4L], store.Table.Keys.Order().ToArray());
            Assert.Equal([Payload(1)], SendTexts(api)); // 结果未知的那条不自动重发
            Assert.Equal(0, controller.CurrentSnapshot.QueuedSends);
        }
        finally
        {
            controller.Stop();
        }
    }

    [Fact]
    public async Task DeleteAndRetryInterfaces_RouteToTheQueue()
    {
        using var h = new OfflineViewingTests.Harness();
        h.SeedCache();
        var serverUp = false;
        var api = OfflineViewingTests.OnlineApi(_ => OfflineViewingTests.SendRejected);
        var controller = h.Build(OfflineViewingTests.RefusedProbe(() => serverUp), api, OfflineViewingTests.HoldingFeed(),
            queueStore: new SendQueueTests.MemoryStore());
        try
        {
            controller.Start();
            h.Wait(s => s.OfflineViewing, "离线查看");
            Assert.True(await controller.QueueOfflineSendAsync(Draft(1)));
            Assert.True(await controller.QueueOfflineSendAsync(Draft(2)));

            // 排队中的行可以删除；排队中的行取不出来重试（还没发过，等补发即可）
            Assert.True(controller.DeleteQueuedSend(1));
            Assert.Null(controller.TakeQueuedSendForRetry(2));
            Assert.Equal([2L], controller.QueuedSendRows(Chat).Select(r => r.OutboxId).ToArray());
            Assert.Equal(1, controller.CurrentSnapshot.QueuedSends);
            Assert.False(controller.DeleteQueuedSend(1));

            // 补发被拒绝后转未发送：用户点重试时取出来交给内存发送箱，队列里不再有它
            BringServerBack(h, ref serverUp);
            h.WaitUntil(() => Is(controller, SendQueue.RowState.Failed), "补发被拒绝");
            var taken = controller.TakeQueuedSendForRetry(2);
            Assert.NotNull(taken);
            Assert.Equal(SendQueue.RowState.Failed, taken!.State);
            Assert.Equal("消息 2", taken.Text);
            Assert.Empty(controller.QueuedSendRows(Chat));
            Assert.Null(controller.TakeQueuedSendForRetry(2));
        }
        finally
        {
            controller.Stop();
        }
    }

    [Fact]
    public async Task WithoutAQueue_QueuingIsRefused_AndTheInterfacesStayEmpty()
    {
        using var h = new OfflineViewingTests.Harness();
        h.SeedCache();
        var controller = h.Build(OfflineViewingTests.RefusedProbe(), OfflineViewingTests.OnlineApi(), OfflineViewingTests.HoldingFeed());
        try
        {
            controller.Start();
            h.Wait(s => s.OfflineViewing, "离线查看");
            Assert.False(await controller.QueueOfflineSendAsync(Draft(1)));
            Assert.False(controller.SendQueueIsFull);
            Assert.False(controller.SendQueueStorageFailed);
            Assert.Empty(controller.QueuedSendRows(Chat));
            Assert.False(controller.DeleteQueuedSend(1));
            Assert.Null(controller.TakeQueuedSendForRetry(1));
            Assert.Equal(0, controller.CurrentSnapshot.QueuedSends);
        }
        finally
        {
            controller.Stop();
        }
    }
}
