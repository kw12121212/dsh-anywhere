using System.Net.Sockets;
using System.Text;
using Dsh.Core;
using Xunit;

namespace Dsh.Core.Tests;

/// <summary>
/// offline-cache-manage（控制器层）：媒体应答进缓存并可在离线查看时原样回看；清除缓存——在线时界面内容不变、
/// 离线查看中回到本地连接错误页并自动重试一次、地址与排队消息不受影响；消息搜索只查本地索引（在线离线一致）。
/// [req:windows-app#windows-offline-media-cache]
/// [req:windows-app#windows-offline-cache-management]
/// [req:windows-app#windows-offline-search]
/// </summary>
public sealed class OfflineCacheManageTests
{
    // state-full.json 里的第一个 Bot（sessionId 与 id 相同），搜索命中要能归并到它
    private const string BotId = "session-2f6d9790-919f-4a53-b13c-e016a3acf4e8";
    private static readonly string ChatPayload = $"{{\"botId\":\"{BotId}\"}}";
    private const string ImageBody = """{"ok":true,"value":{"mime":"image/png","data":"aGk="}}""";

    private static string ChatBodyOf(params (string Kind, long Seq, long Time, string Text)[] items) =>
        "{\"ok\":true,\"value\":{\"sessionId\":\"s1\",\"items\":[" +
        string.Join(",", items.Select(i => $"{{\"kind\":\"{i.Kind}\",\"seq\":{i.Seq},\"time\":{i.Time},\"text\":{JsonString.Of(i.Text)}}}")) +
        "]}}";

    private static string BodyOf(HttpRequestSpec req) => Encoding.UTF8.GetString(req.Body ?? []);

    private static DsbotApi.Result.Ok OkOf(DsbotApi.Result result) => Assert.IsType<DsbotApi.Result.Ok>(result);

    private static SessionTransportControllerTests.ScriptedHttpTransport OnlineApiWithChat(string chatBody) => new(req =>
        BodyOf(req).Contains("\"endpoint\":\"chat\"")
            ? new HttpResponseSpec(200, [], Encoding.UTF8.GetBytes(chatBody))
            : SessionTransportControllerTests.StandardApiReply(req));

    [Fact]
    public async Task OnlineChatReads_BuildTheMessageIndex_AndSearchIsLocalOnly()
    {
        using var h = new OfflineViewingTests.Harness();
        var chatBody = ChatBodyOf(
            ("user", 1, 100, "请整理本周周报"),
            ("bot", 2, 200, "Dataset 与周报、预算都已整理"));
        var api = OnlineApiWithChat(chatBody);
        var controller = h.Build(OfflineViewingTests.RefusedProbe(() => true), api, OfflineViewingTests.HoldingFeed());
        try
        {
            controller.Start();
            h.Wait(s => s.Status == WindowsConnectionStatus.Online, "在线");
            OkOf(await controller.CallBotActionAsync("chat", ChatPayload));
            var expectedName = controller.CurrentSnapshot.Team!.Sections
                .SelectMany(s => s.Entries).First(e => e.Id == BotId).Name;

            // 搜索只查本地索引：不发任何网络请求，命中归并到条目并带片段
            var requestsBefore = api.Requests.Count;
            var hits = controller.SearchCachedMessages("周报");
            Assert.Equal(requestsBefore, api.Requests.Count);
            // 同一聊天里两条消息都含「周报」：一条消息一条结果，按消息时间从新到旧
            Assert.Equal(2, hits.Count);
            foreach (var hit in hits)
            {
                Assert.Equal(TeamHome.EntryKind.Bot, hit.EntryKind);
                Assert.Equal(BotId, hit.EntryId);
                Assert.Equal(expectedName, hit.ChatName);
                Assert.Contains("周报", hit.Snippet);
            }
            Assert.Equal([200L, 100L], hits.Select(h => h.Time!.Value).ToArray());

            // 大小写不敏感（查询词在 Core 里折叠后匹配折叠列）；空查询与没有命中
            Assert.Single(controller.SearchCachedMessages("DATASET"));
            Assert.Single(controller.SearchCachedMessages("dataset"));
            Assert.Empty(controller.SearchCachedMessages(string.Empty));
            Assert.Empty(controller.SearchCachedMessages("不存在的词"));
        }
        finally
        {
            controller.Stop();
        }
    }

    [Fact]
    public async Task SearchHits_WhileOfflineViewing_ComeFromTheLocalIndex_Too()
    {
        using var h = new OfflineViewingTests.Harness();
        var chatBody = ChatBodyOf(("user", 1, 100, "请整理本周周报"));
        h.Store.PutState(OfflineViewingTests.Origin, TestFixtures.DsbotText("state-full.json"), 1);
        h.Store.PutResponse(OfflineCache.CacheKey(OfflineViewingTests.Origin, "chat", ChatPayload), OfflineViewingTests.Origin, "chat", chatBody, 2);
        h.Store.PutMessages(MessageIndex.ExtractRows(OfflineViewingTests.Origin, "chat", ChatPayload, chatBody, 2));
        var probe = OfflineViewingTests.RefusedProbe();
        var api = OfflineViewingTests.StandardApi();
        var controller = h.Build(probe, api, OfflineViewingTests.HoldingFeed());
        try
        {
            controller.Start();
            h.Wait(s => s.OfflineViewing, "离线查看");

            // 离线查看中搜索同样只查本地（连不上也不发请求），并归并到缓存回填的团队列表
            var requestsBefore = api.Requests.Count;
            var hit = Assert.Single(controller.SearchCachedMessages("周报"));
            Assert.Equal(BotId, hit.EntryId);
            Assert.Equal(requestsBefore, api.Requests.Count);
        }
        finally
        {
            controller.Stop();
        }
    }

    [Fact]
    public async Task MediaReads_AreCachedOnline_AndServedOfflineFromTheCache()
    {
        using var h = new OfflineViewingTests.Harness();
        var mode = "ok";
        var api = new SessionTransportControllerTests.ScriptedHttpTransport(req => mode switch
        {
            "down" => throw new HttpRequestException("down"),
            _ => BodyOf(req).Contains("\"endpoint\":\"image\"")
                ? new HttpResponseSpec(200, [], Encoding.UTF8.GetBytes(ImageBody))
                : SessionTransportControllerTests.StandardApiReply(req),
        });
        var probe = OfflineViewingTests.RefusedProbe(() => mode == "ok");
        var controller = h.Build(probe, api, OfflineViewingTests.HoldingFeed());
        try
        {
            controller.Start();
            h.Wait(s => s.Status == WindowsConnectionStatus.Online, "在线");
            const string attachment = """{"attachmentId":"a1","name":"图.png"}""";
            var image = await controller.FetchImageAsync("s1", attachment, preview: true);
            Assert.NotNull(image);
            Assert.Equal("aGk=", image.DataBase64);

            // 断网后同一个读取直接用缓存应答（不发网络），另一个没读过的变体照旧失败
            mode = "down";
            var cached = await controller.FetchImageAsync("s1", attachment, preview: true);
            Assert.NotNull(cached);
            Assert.Equal("aGk=", cached.DataBase64);
            Assert.Null(await controller.FetchImageAsync("s1", attachment, preview: false));
        }
        finally
        {
            controller.Stop();
        }
    }

    [Fact]
    public async Task ClearWhileOnline_KeepsDisplayedContent_AndEmptiesCacheIndexAndUsage()
    {
        using var h = new OfflineViewingTests.Harness();
        var api = OnlineApiWithChat(ChatBodyOf(("user", 1, 100, "请整理本周周报")));
        var controller = h.Build(OfflineViewingTests.RefusedProbe(() => true), api, OfflineViewingTests.HoldingFeed());
        try
        {
            controller.Start();
            h.Wait(s => s.Status == WindowsConnectionStatus.Online, "在线");
            var before = controller.CurrentSnapshot;
            Assert.NotNull(before.Team);
            OkOf(await controller.CallBotActionAsync("chat", ChatPayload));
            Assert.True(controller.OfflineCacheUsage() > 0);

            controller.ClearOfflineCache();
            var after = controller.CurrentSnapshot;
            // 在线时清除后界面显示的内容不变（团队、屏幕与在线状态都保持）
            Assert.Equal(WindowsScreenKind.Connected, after.Screen);
            Assert.Equal(WindowsConnectionStatus.Online, after.Status);
            Assert.Equal(before.StateRaw, after.StateRaw);
            Assert.Equal(before.BotCount, after.BotCount);
            // 本地库三样全空：占用归零、搜索不再命中
            Assert.Null(h.Store.GetState(OfflineViewingTests.Origin));
            Assert.Empty(h.Store.Entries(OfflineViewingTests.Origin));
            Assert.Empty(h.Store.Messages);
            Assert.Equal(0, controller.OfflineCacheUsage());
            Assert.Empty(controller.SearchCachedMessages("周报"));
        }
        finally
        {
            controller.Stop();
        }
    }

    [Fact]
    public async Task ClearWhileOfflineViewing_ReturnsToErrorPage_RetriesOnce_AndKeepsAddressAndQueue()
    {
        using var h = new OfflineViewingTests.Harness();
        h.SeedCache();
        h.Store.PutMessages(MessageIndex.ExtractRows(OfflineViewingTests.Origin, "chat", ChatPayload, ChatBodyOf(("user", 1, 100, "请整理本周周报")), 2));
        var probe = OfflineViewingTests.RefusedProbe();
        var queueStore = new SendQueueTests.MemoryStore();
        var controller = h.Build(probe, OfflineViewingTests.StandardApi(), OfflineViewingTests.HoldingFeed(), queueStore: queueStore);
        try
        {
            controller.Start();
            h.Wait(s => s.OfflineViewing, "离线查看");
            Assert.Single(controller.SearchCachedMessages("周报"));

            // 离线查看中排队一条消息：清除缓存绝不能碰它（用户内容与缓存分开存放）
            Assert.True(await controller.QueueOfflineSendAsync(new SendQueue.Draft(1, "bot:b1", "s1", "离线写的消息", 100)));
            Assert.Equal(1, controller.CurrentSnapshot.QueuedSends);

            var probesBefore = probe.Requests.Count;
            controller.ClearOfflineCache();

            // 不再有可显示的内容：回到本地连接错误页（状态离线），并触发了一次重连尝试
            var error = h.Wait(s => s.Screen == WindowsScreenKind.Error, "回到本地错误页");
            Assert.Equal(WindowsConnectionStatus.Offline, error.Status);
            Assert.False(error.OfflineViewing);
            Assert.Null(error.Team);
            Assert.True(probe.Requests.Count > probesBefore);
            // 地址还在（重连用的就是它），排队消息也还在
            Assert.Equal(OfflineViewingTests.Url, controller.CurrentSnapshot.CleanUrl);
            Assert.Equal(1, controller.CurrentSnapshot.QueuedSends);
            // 清除后不再命中之前的内容
            Assert.Empty(controller.SearchCachedMessages("周报"));
            Assert.Equal(0, controller.OfflineCacheUsage());
        }
        finally
        {
            controller.Stop();
        }
    }
}
