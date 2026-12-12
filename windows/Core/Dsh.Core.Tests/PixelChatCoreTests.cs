using System.Runtime.CompilerServices;
using System.Text;
using System.Text.RegularExpressions;
using Dsh.Core;
using Xunit;

namespace Dsh.Core.Tests;

/// <summary>
/// windows-pixel-chat-core 的 Core 纯逻辑（tech/windows-client 的 pixel-chat-shares-chat-core）：
/// 带 requestId 的发送载荷与结果分类、bot/unavailable 后沿用 details.requestId、session/prompt 的 HTTP unary 封装、
/// 群聊 tip 增量的采用与整页回退、九种轮次事件与 failed 回退链（含 status 与 requestId）、
/// new-part / run-stats / exchange 的请求体、发送箱与离线队列行的联合对账、earlier 分页状态。
/// </summary>
public sealed class PixelChatCoreTests
{
    private static DshJsonValue Json(string text) => DshJson.Parse(text)!;

    private static string BodyOf(HttpRequestSpec request) => Encoding.UTF8.GetString(request.Body ?? []);

    private const string TipJson = """{"boot":"boot-1","sessionId":"sess-1","part":2,"seq":40,"roomSeq":12,"openCounts":{}}""";

    private const string FirstPageHead =
        """{"roomId":"r1","items":[{"id":"m1","kind":"user","text":"第一条","time":1000},{"id":"m2","kind":"bot","botId":"b1","name":"甲","text":"回复","time":1001}],"cursor":{"before":5},"running":false,"speaking":null,"announcement":"公告","tip":""";

    private const string FirstPage = FirstPageHead + TipJson + "}";

    /// <summary>在线的 /api/bot：被 <paramref name="intercept"/> 接管的请求按它应答，其余按标准应答。</summary>
    private static SessionTransportControllerTests.ScriptedHttpTransport Api(
        Func<HttpRequestSpec, HttpResponseSpec?>? intercept = null) =>
        new(req => intercept?.Invoke(req) ?? SessionTransportControllerTests.StandardApiReply(req));

    private static SessionTransportControllerTests.ScriptedHttpTransport OnlineProbe() =>
        new(_ => new HttpResponseSpec(200, [], []));

    private static HttpResponseSpec Ok(string valueJson) =>
        new(200, [], Encoding.UTF8.GetBytes("""{"ok":true,"value":""" + valueJson + "}"));

    private static string Ids(IReadOnlyList<DsbotModels.ChatItem> items) =>
        string.Join(",", items.Select(RoomSync.ItemId));

    // ---- 带 requestId 的发送 ----

    [Fact]
    public void SendPayload_CarriesRequestId_AndStaysInRegisteredKeyOrder()
    {
        Assert.Equal("""{"sessionId":"s1","text":"hi","requestId":"r-1"}""", ChatSend.SendPayload("s1", "hi", "r-1"));
        // 引号与换行经 JsonString 转义，requestId 不会被夹带成别的键
        Assert.Equal(
            """{"sessionId":"s\"1","text":"a\nb","requestId":"r\"1"}""",
            ChatSend.SendPayload("s\"1", "a\nb", "r\"1"));
        // 既有的不带 requestId 的载荷不变（经典界面继续用它）
        Assert.Equal("""{"sessionId":"s1","text":"hi"}""", BotChatApi.SendPayload("s1", "hi"));
        Assert.NotEqual(ChatSend.NewRequestId(), ChatSend.NewRequestId());
    }

    [Fact]
    public void Classify_SplitsAcceptedUnconfirmedRefusedNetworkAndUnsupported()
    {
        Assert.Same(ChatSend.Outcome.Accepted.Instance, ChatSend.Classify(new DsbotApi.Result.Ok(DshJsonNull.Instance), null));

        // 0.4.7 落盘未确认：code 是 bot/unavailable 且 details.requestId 带 id → 重试要用的 id
        var unconfirmed = ChatSend.Classify(
            new DsbotApi.Result.BotError("bot/unavailable", "The message could not be confirmed saved to disk. Retry with the same requestId."),
            (DshJsonObject)Json("""{"code":"bot/unavailable","message":"x","details":{"requestId":"srv-7"}}"""));
        Assert.Equal(new ChatSend.Outcome.Unconfirmed("srv-7"), unconfirmed);
        // details 里没有 requestId、或 code 不是 bot/unavailable：只是普通的拒绝
        Assert.Equal(
            new ChatSend.Outcome.Refused("bot/unavailable", "x"),
            ChatSend.Classify(new DsbotApi.Result.BotError("bot/unavailable", "x"), (DshJsonObject)Json("""{"details":{}}""")));
        Assert.Equal(
            new ChatSend.Outcome.Refused("bot/refused", "x"),
            ChatSend.Classify(new DsbotApi.Result.BotError("bot/refused", "x"), (DshJsonObject)Json("""{"details":{"requestId":"srv-7"}}""")));
        Assert.Null(ChatSend.UnconfirmedRequestId("bot/unavailable", null));
        Assert.Null(ChatSend.UnconfirmedRequestId("bot/unavailable", (DshJsonObject)Json("""{"details":{"requestId":""}}""")));

        // 旧远端：端点不存在不是失败
        Assert.Same(
            ChatSend.Outcome.Unsupported.Instance,
            ChatSend.Classify(new DsbotApi.Result.BotError("bot/not-found", "Unknown endpoint send"), null));
        // 同一个 code、消息是 Unknown Bot：是拒绝
        Assert.Equal(
            new ChatSend.Outcome.Refused("bot/not-found", "Unknown Bot"),
            ChatSend.Classify(new DsbotApi.Result.BotError("bot/not-found", "Unknown Bot"), null));

        Assert.Same(ChatSend.Outcome.NetworkFailure.Instance, ChatSend.Classify(new DsbotApi.Result.Failure(null, DsbotApi.Reason.Network), null));
        Assert.Same(ChatSend.Outcome.NetworkFailure.Instance, ChatSend.Classify(new DsbotApi.Result.Failure(502, DsbotApi.Reason.Network), null));
        Assert.Equal(new ChatSend.Outcome.Refused("http/401", "AuthExpired"), ChatSend.Classify(new DsbotApi.Result.Failure(401, DsbotApi.Reason.AuthExpired), null));
        Assert.Equal(new ChatSend.Outcome.Refused("http/403", "ForbiddenHost"), ChatSend.Classify(new DsbotApi.Result.Failure(403, DsbotApi.Reason.ForbiddenHost), null));
        Assert.Equal(new ChatSend.Outcome.Refused("http/400", "Network"), ChatSend.Classify(new DsbotApi.Result.Failure(400, DsbotApi.Reason.Network), null));
    }

    [Fact]
    public void Retry_ReusesRequestId_OrAdoptsTheOneTheServerGave()
    {
        // 服务器要求以同一 requestId 重试：改用它给的 id
        Assert.Equal("srv-7", ChatSend.RequestIdForRetry("local-1", new ChatSend.Outcome.Unconfirmed("srv-7")));
        // 其余情况沿用这一行原来的 id
        Assert.Equal("local-1", ChatSend.RequestIdForRetry("local-1", ChatSend.Outcome.Accepted.Instance));
        Assert.Equal("local-1", ChatSend.RequestIdForRetry("local-1", ChatSend.Outcome.NetworkFailure.Instance));
        Assert.Equal("local-1", ChatSend.RequestIdForRetry("local-1", new ChatSend.Outcome.Refused("bot/refused", "x")));
        Assert.Equal("local-1", ChatSend.RequestIdForRetry("local-1", null));
        // 原来没有 id（空串也算没有）：新生成一个
        Assert.False(string.IsNullOrWhiteSpace(ChatSend.RequestIdForRetry(null, ChatSend.Outcome.Accepted.Instance)));
        Assert.False(string.IsNullOrWhiteSpace(ChatSend.RequestIdForRetry("", new ChatSend.Outcome.Unconfirmed(""))));
    }

    [Fact]
    public void OnlyFailedRowsCanBeRetried_AndStateFollowsTheOutcome()
    {
        Assert.True(ChatSend.CanRetry(Outbox.EntryState.Failed));
        Assert.False(ChatSend.CanRetry(Outbox.EntryState.Sending));
        Assert.False(ChatSend.CanRetry(Outbox.EntryState.Sent));
        Assert.False(ChatSend.CanRetry(Outbox.EntryState.Queued));
        Assert.Equal(Outbox.EntryState.Sent, ChatSend.StateAfter(ChatSend.Outcome.Accepted.Instance));
        Assert.Equal(Outbox.EntryState.Failed, ChatSend.StateAfter(new ChatSend.Outcome.Unconfirmed("srv-7")));
        Assert.Equal(Outbox.EntryState.Failed, ChatSend.StateAfter(ChatSend.Outcome.NetworkFailure.Instance));
        Assert.Equal(Outbox.EntryState.Failed, ChatSend.StateAfter(ChatSend.Outcome.Unsupported.Instance));
    }

    [Fact]
    public void FailureText_NeverEchoesTheServerMessage()
    {
        using (I18n.WithLang(Lang.Zh))
        {
            Assert.Equal("此远端版本不支持", ChatSend.FailureText(ChatSend.Outcome.Unsupported.Instance));
            Assert.Equal("网络失败", ChatSend.FailureText(ChatSend.Outcome.NetworkFailure.Instance));
            Assert.Equal("远端当前只读", ChatSend.FailureText(new ChatSend.Outcome.Refused("bot/read-only", "DS Bot is read-only in this window")));
            Assert.Equal("服务器出错，请稍后重试", ChatSend.FailureText(new ChatSend.Outcome.Refused("bot/internal", "stack trace with content")));
            // 未登记的拒绝：只给一句通用原因，不带 code 也不带服务器原文
            var generic = ChatSend.FailureText(new ChatSend.Outcome.Refused("bot/some-new-code", "原文里可能有聊天内容"));
            Assert.Equal("远端拒绝了这条消息", generic);
            Assert.DoesNotContain("聊天内容", generic);
            Assert.Contains("不会重复发送", ChatSend.FailureText(new ChatSend.Outcome.Unconfirmed("srv-7")));
        }
        using (I18n.WithLang(Lang.En))
        {
            Assert.Equal("Not supported by this remote version", ChatSend.FailureText(ChatSend.Outcome.Unsupported.Instance));
            Assert.Equal("Network failure", ChatSend.FailureText(ChatSend.Outcome.NetworkFailure.Instance));
        }
    }

    [Fact]
    public async Task Controller_SendWithRequestId_PostsTheId_AndAdoptsDetailsRequestIdOnUnconfirmed()
    {
        using var h = new OfflineViewingTests.Harness();
        const string unconfirmedBody =
            """{"ok":false,"error":{"code":"bot/unavailable","message":"The message could not be confirmed saved to disk. Retry with the same requestId.","details":{"requestId":"srv-7"}}}""";
        var api = Api(req => OfflineViewingTests.IsSend(req) && BodyOf(req).Contains("\"requestId\":\"local-1\"")
            ? new HttpResponseSpec(200, [], Encoding.UTF8.GetBytes(unconfirmedBody))
            : null);
        var controller = h.Build(OnlineProbe(), api, OfflineViewingTests.HoldingFeed());
        try
        {
            controller.Start();
            h.Wait(s => s.Status == WindowsConnectionStatus.Online, "在线");

            var outcome = await controller.SendTextWithRequestIdAsync("sess-1", "你好", "local-1");
            Assert.Equal(new ChatSend.Outcome.Unconfirmed("srv-7"), outcome);
            var sent = api.Requests.Single(OfflineViewingTests.IsSend);
            Assert.Equal("""{"endpoint":"send","payload":{"sessionId":"sess-1","text":"你好","requestId":"local-1"}}""", BodyOf(sent));
            Assert.Equal("https://dsh.example.test:13080/api/bot", sent.Url);

            // 以服务器给的 id 重试：服务器已受理（重放去重）
            Assert.Same(ChatSend.Outcome.Accepted.Instance, await controller.SendTextWithRequestIdAsync("sess-1", "你好", "srv-7"));
            Assert.Equal(2, api.Requests.Count(OfflineViewingTests.IsSend));
        }
        finally
        {
            controller.Stop();
        }
        // 停止后没有在跑的连接：请求不发出，按网络失败归类
        Assert.Same(ChatSend.Outcome.NetworkFailure.Instance, await controller.SendTextWithRequestIdAsync("sess-1", "你好", "srv-7"));
        Assert.Equal(2, api.Requests.Count(OfflineViewingTests.IsSend));
    }

    // ---- session/prompt 的 HTTP unary 封装 ----

    [Fact]
    public void PromptRequest_IsAClientRequestEnvelope_PostedToTheMethodPath()
    {
        var request = DshUnary.BuildRequest("https://dsh.example.test:13080/", "session/prompt",
            AttachmentMessages.PromptRequest("req-1", "sess-1", [], "大家好"), "rpc-1");
        Assert.Equal("POST", request.Method);
        Assert.Equal("https://dsh.example.test:13080/api/session/prompt", request.Url);
        Assert.Equal("application/json", request.Header("Content-Type"));
        var envelope = (DshJsonObject)Json(BodyOf(request));
        Assert.Equal("client-request", envelope.GetString("type"));
        Assert.Equal("rpc-1", envelope.GetString("rpcId"));
        Assert.Equal("session/prompt", envelope.GetString("method"));
        var inner = envelope.GetObject("payload")!.GetObject("args")!.GetObject("request")!;
        Assert.Equal("req-1", inner.GetString("requestId"));
        Assert.Equal("sess-1", inner.GetString("sessionId"));
        Assert.Equal("queue", inner.GetString("mode"));
        Assert.Equal("""[{"type":"text","text":"大家好"}]""", DshJson.Encode(inner["content"]!));
        // 不给 rpcId 时自动生成，每次不同
        var first = ((DshJsonObject)Json(BodyOf(DshUnary.BuildRequest("https://dsh.example.test/", "session/prompt", "{}")))).GetString("rpcId");
        var second = ((DshJsonObject)Json(BodyOf(DshUnary.BuildRequest("https://dsh.example.test/", "session/prompt", "{}")))).GetString("rpcId");
        Assert.False(string.IsNullOrWhiteSpace(first));
        Assert.NotEqual(first, second);
    }

    [Fact]
    public void PromptResponse_ParsesServerResponseEnvelope_AndClassifies()
    {
        var ok = DshUnary.ParseResponse("""{"type":"server-response","result":{"ok":true,"value":{"accepted":true}}}""");
        var okValue = Assert.IsType<DshMux.Result.Ok>(ok);
        Assert.Equal("""{"accepted":true}""", okValue.ValueJson);
        var err = Assert.IsType<DshMux.Result.Err>(DshUnary.ParseResponse(
            """{"type":"server-response","result":{"ok":false,"error":{"code":"gateway/signature-invalid","message":"nope"}}}"""));
        Assert.Equal("gateway/signature-invalid", err.Code);
        Assert.Null(DshUnary.ParseResponse("<!doctype html><title>404</title>"));
        Assert.Null(DshUnary.ParseResponse(""));

        Assert.Same(ChatSend.Outcome.Accepted.Instance, ChatSend.ClassifyPrompt(ok, 200));
        Assert.Same(ChatSend.Outcome.Unsupported.Instance,
            ChatSend.ClassifyPrompt(new DshMux.Result.Err("gateway/unknown-method", "no such method"), 200));
        Assert.Same(ChatSend.Outcome.Unsupported.Instance,
            ChatSend.ClassifyPrompt(new DshMux.Result.Err("gateway/error", "Unknown endpoint session/prompt"), 200));
        Assert.Same(ChatSend.Outcome.Unsupported.Instance, ChatSend.ClassifyPrompt(null, 404));
        Assert.Same(ChatSend.Outcome.Unsupported.Instance, ChatSend.ClassifyPrompt(null, 405));
        Assert.Same(ChatSend.Outcome.NetworkFailure.Instance,
            ChatSend.ClassifyPrompt(new DshMux.Result.Err("gateway/closed", "Not connected"), null));
        // 网关拒绝的其余错误码按拒绝处理，原文只用于挑文案
        Assert.Equal(new ChatSend.Outcome.Refused("gateway/signature-invalid", "nope"), ChatSend.ClassifyPrompt(err, 200));
        Assert.Same(ChatSend.Outcome.NetworkFailure.Instance, ChatSend.ClassifyPrompt(null, 200));
        Assert.Same(ChatSend.Outcome.NetworkFailure.Instance, ChatSend.ClassifyPrompt(null, 502));
    }

    [Fact]
    public async Task Controller_RoomPrompt_PostsUnaryPrompt_AndNeverTouchesTheOfflineCache()
    {
        using var h = new OfflineViewingTests.Harness();
        h.SeedCache();
        var api = Api(req => req.Url.EndsWith("/api/session/prompt", StringComparison.Ordinal)
            ? new HttpResponseSpec(200, [], Encoding.UTF8.GetBytes("""{"type":"server-response","result":{"ok":true,"value":null}}"""))
            : null);
        var controller = h.Build(OnlineProbe(), api, OfflineViewingTests.HoldingFeed());
        try
        {
            controller.Start();
            h.Wait(s => s.Status == WindowsConnectionStatus.Online, "在线");
            var cacheKeysBefore = h.Store.Entries(OfflineViewingTests.Origin).Count;

            Assert.Same(ChatSend.Outcome.Accepted.Instance, await controller.SendRoomPromptAsync("sess-1", "群里的问候", "req-1"));
            var prompt = api.Requests.Single(r => r.Url.EndsWith("/api/session/prompt", StringComparison.Ordinal));
            var envelope = (DshJsonObject)Json(BodyOf(prompt));
            var inner = envelope.GetObject("payload")!.GetObject("args")!.GetObject("request")!;
            Assert.Equal("req-1", inner.GetString("requestId"));
            Assert.Equal("sess-1", inner.GetString("sessionId"));
            Assert.Equal("群里的问候", inner.GetArray("content")![0].AsObject!.GetString("text"));
            // 聊天正文不进本地库：群文字提交前后，离线缓存的条数不变
            Assert.Equal(cacheKeysBefore, h.Store.Entries(OfflineViewingTests.Origin).Count);
        }
        finally
        {
            controller.Stop();
        }
        Assert.Same(ChatSend.Outcome.NetworkFailure.Instance, await controller.SendRoomPromptAsync("sess-1", "群里的问候", "req-1"));
        Assert.Equal(1, api.Requests.Count(r => r.Url.EndsWith("/api/session/prompt", StringComparison.Ordinal)));
    }

    [Fact]
    public async Task RoomPrompt_TransportFailureOrRefusal_IsNotAnAcceptedSend()
    {
        using var h = new OfflineViewingTests.Harness();
        // 只有群文字的提交在传输层失败；其余请求照常，控制器照常在线
        var down = h.Build(OnlineProbe(), Api(req => req.Url.EndsWith("/api/session/prompt", StringComparison.Ordinal)
            ? throw new HttpRequestException("down")
            : null), OfflineViewingTests.HoldingFeed());
        try
        {
            down.Start();
            h.Wait(s => s.Status == WindowsConnectionStatus.Online, "在线");
            Assert.Same(ChatSend.Outcome.NetworkFailure.Instance, await down.SendRoomPromptAsync("sess-1", "x", "req-1"));
        }
        finally
        {
            down.Stop();
        }

        var api = Api(req => req.Url.EndsWith("/api/session/prompt", StringComparison.Ordinal)
            ? new HttpResponseSpec(200, [], Encoding.UTF8.GetBytes(
                """{"type":"server-response","result":{"ok":false,"error":{"code":"gateway/signature-invalid","message":"nope"}}}"""))
            : null);
        int mark;
        lock (h.Snapshots) mark = h.Snapshots.Count;
        var refusing = h.Build(OnlineProbe(), api, OfflineViewingTests.HoldingFeed());
        try
        {
            refusing.Start();
            h.Wait(s => s.Status == WindowsConnectionStatus.Online, "第二个控制器在线", after: mark);
            Assert.Equal(new ChatSend.Outcome.Refused("gateway/signature-invalid", "nope"),
                await refusing.SendRoomPromptAsync("sess-1", "x", "req-1"));
        }
        finally
        {
            refusing.Stop();
        }
    }

    // ---- 群聊 tip 增量与整页回退 ----

    [Fact]
    public void DecodeRoomPage_ReadsTipAndIncremental_AndTipRequestEchoesTheTip()
    {
        var first = RoomChat.DecodeRoomPage(Json(FirstPage));
        Assert.False(first.Incremental);
        Assert.Equal(TipJson, DshJson.Encode(first.Tip!));
        var incremental = RoomChat.DecodeRoomPage(Json(
            """{"roomId":"r1","incremental":true,"items":[{"id":"m3","kind":"user","text":"新来的","time":1002}],"tip":""" + TipJson + ""","running":false,"speaking":[]}"""));
        Assert.True(incremental.Incremental);
        Assert.Null(incremental.Cursor);
        Assert.Null(incremental.Announcement);
        Assert.Equal("新来的", incremental.Items[0].Text);
        // 旧远端的整页没有 tip，也不是增量
        var legacy = RoomChat.DecodeRoomPage(Json("""{"roomId":"r1","items":[]}"""));
        Assert.False(legacy.Incremental);
        Assert.Null(legacy.Tip);

        var tip = RoomSync.DecodeTip(first.Tip)!;
        Assert.Equal("""{"roomId":"r1","after":""" + TipJson + "}", RoomChat.RoomTipRequest("r1", tip.Raw));
        // 带 cursor 的翻页请求不变
        Assert.Equal("""{"roomId":"r1","cursor":{"before":5}}""", RoomChat.RoomChatRequest("r1", """{"before":5}"""));
        // feed 的 room 信号：只认 roomId
        Assert.Equal("r1", RoomChat.RoomFeedTarget("""{"roomId":"r1"}"""));
        Assert.Null(RoomChat.RoomFeedTarget("""{"roomId":""}"""));
        Assert.Null(RoomChat.RoomFeedTarget("not json"));
        Assert.Null(RoomChat.RoomFeedTarget(null));
    }

    [Fact]
    public void DecodeTip_RejectsMissingOrInvalidFields()
    {
        Assert.NotNull(RoomSync.DecodeTip(Json(TipJson)));
        Assert.Null(RoomSync.DecodeTip(null));
        Assert.Null(RoomSync.DecodeTip(DshJsonNull.Instance));
        Assert.Null(RoomSync.DecodeTip(Json("""{"sessionId":"sess-1","part":2,"seq":40,"roomSeq":12}"""))); // 缺 boot
        Assert.Null(RoomSync.DecodeTip(Json("""{"boot":"boot-1","part":2,"seq":40,"roomSeq":12}"""))); // 缺 sessionId
        Assert.Null(RoomSync.DecodeTip(Json("""{"boot":"boot-1","sessionId":"sess-1","seq":40,"roomSeq":12}"""))); // 缺 part
        Assert.Null(RoomSync.DecodeTip(Json("""{"boot":"boot-1","sessionId":"sess-1","part":-1,"seq":40,"roomSeq":12}""")));
        Assert.Null(RoomSync.DecodeTip(Json("""{"boot":"boot-1","sessionId":"sess-1","part":2,"seq":-2,"roomSeq":12}"""))); // seq 只允许 -1 起
        Assert.Null(RoomSync.DecodeTip(Json("""{"boot":"boot-1","sessionId":"sess-1","part":2,"seq":40,"roomSeq":-1}""")));
        Assert.Equal(-1, RoomSync.DecodeTip(Json("""{"boot":"boot-1","sessionId":"sess-1","part":0,"seq":-1,"roomSeq":0}"""))!.Seq);
        var tip = RoomSync.DecodeTip(Json(TipJson))!;
        Assert.Equal((2L, 40L, 12L), (tip.Part, tip.Seq, tip.RoomSeq));
    }

    [Fact]
    public void Incremental_IsAcceptedOnlyWhenFlaggedTipBearingAndFromTheSameOrigin()
    {
        var after = RoomSync.DecodeTip(Json(TipJson))!;
        var page = RoomChat.DecodeRoomPage(Json("""{"roomId":"r1","incremental":true,"items":[],"tip":""" + TipJson + "}"));
        Assert.True(RoomSync.AcceptIncremental(page, after));
        // 服务端 fail-closed 退回的整页：没有 incremental 标记，哪怕带着 tip 也按整页处理
        Assert.False(RoomSync.AcceptIncremental(RoomChat.DecodeRoomPage(Json(FirstPage)), after));
        // 标了增量但没有 tip
        Assert.False(RoomSync.AcceptIncremental(RoomChat.DecodeRoomPage(Json("""{"roomId":"r1","incremental":true,"items":[]}""")), after));
        // tip 与请求时的不同源（重启、换会话、换分段）：不能接到已有条目后面
        Assert.False(RoomSync.AcceptIncremental(RoomChat.DecodeRoomPage(Json(
            """{"roomId":"r1","incremental":true,"items":[],"tip":{"boot":"boot-2","sessionId":"sess-1","part":2,"seq":41,"roomSeq":13}}""")), after));
        Assert.False(RoomSync.AcceptIncremental(RoomChat.DecodeRoomPage(Json(
            """{"roomId":"r1","incremental":true,"items":[],"tip":{"boot":"boot-1","sessionId":"sess-9","part":2,"seq":41,"roomSeq":13}}""")), after));
        Assert.False(RoomSync.AcceptIncremental(RoomChat.DecodeRoomPage(Json(
            """{"roomId":"r1","incremental":true,"items":[],"tip":{"boot":"boot-1","sessionId":"sess-1","part":3,"seq":0,"roomSeq":13}}""")), after));
        // 同源且游标前进了：采用（seq 与 roomSeq 变化不影响同源判定）
        Assert.True(RoomSync.AcceptIncremental(RoomChat.DecodeRoomPage(Json(
            """{"roomId":"r1","incremental":true,"items":[],"tip":{"boot":"boot-1","sessionId":"sess-1","part":2,"seq":41,"roomSeq":13}}""")), after));
        Assert.True(RoomSync.SameOrigin(after, after));
        Assert.False(RoomSync.SameOrigin(after, null));
    }

    [Fact]
    public void MergeIncremental_AppendsOnlyNewRows_AndRejectsOutOfOrder()
    {
        var current = RoomChat.DecodeRoomPage(Json(FirstPage)).Items;
        // 纯新增：整段接在后面
        var fresh = RoomSync.MergeIncremental(current, RoomChat.DecodeRoomPage(Json(
            """{"items":[{"id":"m3","kind":"user","text":"新来的","time":1002},{"id":"m4","kind":"bot","botId":"b1","text":"再回复","time":1003}]}""")).Items);
        Assert.True(fresh.Accepted);
        Assert.Equal("m3,m4", Ids(fresh.Appended));
        Assert.Empty(fresh.Updated);

        // 服务端把尾部几条又带了一遍（或一条新消息都没有）：不重复显示
        var repeat = RoomSync.MergeIncremental(current, RoomChat.DecodeRoomPage(Json(
            """{"items":[{"id":"m1","kind":"user","text":"第一条","time":1000},{"id":"m2","kind":"bot","botId":"b1","name":"甲","text":"回复","time":1001}]}""")).Items);
        Assert.True(repeat.Accepted);
        Assert.Empty(repeat.Appended);
        Assert.Empty(repeat.Updated);
        var overlap = RoomSync.MergeIncremental(current, RoomChat.DecodeRoomPage(Json(
            """{"items":[{"id":"m2","kind":"bot","botId":"b1","name":"甲","text":"回复","time":1001},{"id":"m3","kind":"user","text":"新来的","time":1002}]}""")).Items);
        Assert.True(overlap.Accepted);
        Assert.Equal("m3", Ids(overlap.Appended));

        // 新条目排在已显示条目的前面：顺序对不上，拒绝（调用方退回整页）
        var outOfOrder = RoomSync.MergeIncremental(current, RoomChat.DecodeRoomPage(Json(
            """{"items":[{"id":"m0","kind":"user","text":"更早才到","time":999},{"id":"m2","kind":"bot","botId":"b1","name":"甲","text":"回复","time":1001}]}""")).Items);
        Assert.False(outOfOrder.Accepted);

        // 空增量；列表本来为空时整段都是新增；不改动输入
        Assert.True(RoomSync.MergeIncremental(current, []).Accepted);
        var intoEmpty = RoomSync.MergeIncremental([], current);
        Assert.Equal(2, intoEmpty.Appended.Count);
        Assert.Equal(2, current.Count);
    }

    [Fact]
    public void MergeIncremental_UpdatesALiveRowInPlace_AndMatchesIdlessRowsByRawFields()
    {
        var current = RoomChat.DecodeRoomPage(Json(
            """{"items":[{"id":"m1","kind":"user","text":"第一条","time":1000},{"id":"call-1:0","kind":"bot","botId":"b1","text":"写到一","time":1001},{"time":1002,"kind":"event","event":"done","botId":"b1"}]}""")).Items;
        // 同一条标识、内容变长（进行中的轮次行）：就地替换，不追加
        var grown = RoomSync.MergeIncremental(current, RoomChat.DecodeRoomPage(Json(
            """{"items":[{"id":"call-1:0","kind":"bot","botId":"b1","text":"写到一半","time":1001}]}""")).Items);
        Assert.True(grown.Accepted);
        Assert.Empty(grown.Appended);
        var update = Assert.Single(grown.Updated);
        Assert.Equal(1, update.Index);
        Assert.Equal("写到一半", update.Item.Text);
        // 没有 id 的条目按原文字段相等来认：同一条不再加，不同的接在后面
        var idless = RoomSync.MergeIncremental(current, RoomChat.DecodeRoomPage(Json(
            """{"items":[{"time":1002,"kind":"event","event":"done","botId":"b1"},{"time":1003,"kind":"event","event":"working","botId":"b1"}]}""")).Items);
        Assert.True(idless.Accepted);
        Assert.Equal("working", Assert.Single(idless.Appended).Raw!.AsObject!.GetString("event"));
        // 有 id 的条目不会被按原文认成另一条没有 id 的条目
        var sameTextDifferentId = RoomSync.MergeIncremental(current, RoomChat.DecodeRoomPage(Json(
            """{"items":[{"id":"m9","kind":"user","text":"第一条","time":1000}]}""")).Items);
        Assert.Equal("m9", Ids(sameTextDifferentId.Appended));

        Assert.Equal("m1", RoomSync.ItemId(current[0]));
        Assert.Null(RoomSync.ItemId(new DsbotModels.ChatItem("event", null, null, null, null, Json("""{"kind":"event","event":"done"}"""))));
        Assert.Equal("line:7", RoomSync.ItemId(new DsbotModels.ChatItem("user", null, null, null, null, Json("""{"kind":"user","messageId":"line:7"}"""))));
    }

    [Fact]
    public void MergeFull_KeepsLoadedEarlierPages_AndOtherwiseReplaces()
    {
        var earlier = RoomChat.DecodeRoomPage(Json(
            """{"items":[{"id":"e1","kind":"user","text":"更早页","time":900},{"id":"e2","kind":"bot","botId":"b1","text":"更早页的回复","time":901}]}""")).Items;
        var latest = RoomChat.DecodeRoomPage(Json(FirstPage)).Items;
        var current = earlier.Concat(latest).ToList();

        // 整页与当前列表重叠：保留早于重叠点的更早页，其余以整页为准
        var merged = RoomSync.MergeFull(current, latest, keepEarlier: true);
        Assert.Equal("e1,e2,m1,m2", Ids(merged.Items));
        Assert.True(merged.KeptEarlier);
        // 整页里已经有新消息：接在后面，更早页仍在
        var grownPage = latest.Concat(RoomChat.DecodeRoomPage(Json("""{"items":[{"id":"m3","kind":"user","text":"新来的","time":1002}]}""")).Items).ToList();
        Assert.True(RoomSync.MergeFull(current, grownPage, keepEarlier: true).KeptEarlier);
        Assert.Equal("e1,e2,m1,m2,m3", Ids(RoomSync.MergeFull(current, grownPage, keepEarlier: true).Items));
        // 没有重叠（新消息多到把旧页顶出去了）：整页替换，不留悬空的更早页
        var displaced = RoomChat.DecodeRoomPage(Json(
            """{"items":[{"id":"n1","kind":"user","text":"全是新的","time":2000},{"id":"n2","kind":"user","text":"更新的","time":2001}]}""")).Items;
        Assert.Equal("n1,n2", Ids(RoomSync.MergeFull(current, displaced, keepEarlier: true).Items));
        Assert.False(RoomSync.MergeFull(current, displaced, keepEarlier: true).KeptEarlier);
        // 不需要保留更早页（或列表本来就空）时直接替换
        Assert.Equal("m1,m2", Ids(RoomSync.MergeFull(current, latest, keepEarlier: false).Items));
        Assert.False(RoomSync.MergeFull(current, latest, keepEarlier: false).KeptEarlier);
        Assert.Equal("m1,m2", Ids(RoomSync.MergeFull([], latest, keepEarlier: true).Items));
        // 重叠点就是当前列表的第一条：没有更早页可留，游标按整页走
        Assert.False(RoomSync.MergeFull(latest, latest, keepEarlier: true).KeptEarlier);
        // 更早的一页接在前面：交界处已经显示过的条目不再加
        var earlierPage = RoomChat.DecodeRoomPage(Json(
            """{"items":[{"id":"e0","kind":"user","text":"更更早","time":899},{"id":"e1","kind":"user","text":"更早页","time":900}]}""")).Items;
        Assert.Equal("e0,e1,e2,m1,m2", Ids(RoomSync.MergeEarlier(current, earlierPage)));
        Assert.Equal("e1,e2,m1,m2", Ids(RoomSync.MergeEarlier(current, earlier)));
        Assert.Equal("m1,m2", Ids(RoomSync.MergeEarlier(latest, [])));
    }

    [Fact]
    public async Task Controller_TipRefresh_SendsAfterTip_AndNeverWritesTheIncrementalPageToTheCache()
    {
        using var h = new OfflineViewingTests.Harness();
        var api = Api(req => !BodyOf(req).Contains("\"endpoint\":\"room-chat\"") ? null
            : BodyOf(req).Contains("\"after\":")
                ? Ok("""{"roomId":"r1","incremental":true,"items":[{"id":"m3","kind":"user","text":"新来的","time":1002}],"tip":""" + TipJson + "}")
                : Ok("""{"roomId":"r1","items":[],"cursor":{"before":1},"tip":""" + TipJson + "}"));
        var controller = h.Build(OnlineProbe(), api, OfflineViewingTests.HoldingFeed());
        try
        {
            controller.Start();
            h.Wait(s => s.Status == WindowsConnectionStatus.Online, "在线");
            var tip = RoomSync.DecodeTip(Json(TipJson))!;

            var full = await controller.FetchRoomChatPageAsync("r1");
            Assert.NotNull(full);
            Assert.Equal(TipJson, DshJson.Encode(full!.Tip!));
            var incremental = await controller.FetchRoomChatTipAsync("r1", tip.Raw);
            Assert.NotNull(incremental);
            Assert.True(incremental!.Incremental);
            Assert.True(RoomSync.AcceptIncremental(incremental, tip));
            var afterRequest = api.Requests.Single(r => BodyOf(r).Contains("\"after\":"));
            Assert.Equal("""{"endpoint":"room-chat","payload":""" + RoomChat.RoomTipRequest("r1", tip.Raw) + "}", BodyOf(afterRequest));

            // 整页经离线缓存（离线查看要用）；带 after 的增量页不进本地库（它带的 tip 也不落盘）
            var fullKey = OfflineCache.CacheKey(OfflineViewingTests.Origin, "room-chat", RoomChat.RoomChatRequest("r1"));
            Assert.NotNull(h.Store.GetResponse(fullKey));
            var tipKey = OfflineCache.CacheKey(OfflineViewingTests.Origin, "room-chat", RoomChat.RoomTipRequest("r1", tip.Raw));
            Assert.Null(h.Store.GetResponse(tipKey));
            Assert.DoesNotContain(h.Store.Entries(OfflineViewingTests.Origin), e => e.Key == tipKey);
        }
        finally
        {
            controller.Stop();
        }
        // 停止后没有在跑的连接：读不到，调用方退回整页
        Assert.Null(await controller.FetchRoomChatTipAsync("r1", Json(TipJson)));
        Assert.Equal(2, api.Requests.Count(r => BodyOf(r).Contains("\"endpoint\":\"room-chat\"")));
    }

    [Fact]
    public async Task Controller_TipRefresh_RecordsTheFailClosedFullPageUnderTheFirstPageKey_WithoutRefetching()
    {
        // 真实 0.4.7 远端的只读核对：带 after 的请求可能一律退回整页。这一页与首页等价——照首页的键记进离线缓存后直接采用，
        // 否则每次刷新都要把整页（实测 93–401 条）下载两遍
        using var h = new OfflineViewingTests.Harness();
        var api = Api(req => !BodyOf(req).Contains("\"endpoint\":\"room-chat\"") ? null
            : Ok(BodyOf(req).Contains("\"after\":")
                ? """{"roomId":"r1","items":[{"id":"m1","kind":"user","text":"第一条","time":1000},{"id":"m2","kind":"bot","botId":"b1","name":"甲","text":"回复","time":1001},{"id":"m3","kind":"user","text":"新来的","time":1002}],"cursor":{"before":5},"tip":""" + TipJson + "}"
                : FirstPage));
        var controller = h.Build(OnlineProbe(), api, OfflineViewingTests.HoldingFeed());
        try
        {
            controller.Start();
            h.Wait(s => s.Status == WindowsConnectionStatus.Online, "在线");
            var fullKey = OfflineCache.CacheKey(OfflineViewingTests.Origin, "room-chat", RoomChat.RoomChatRequest("r1"));

            var first = await controller.FetchRoomChatPageAsync("r1");
            Assert.NotNull(first);
            var before = h.Store.GetResponse(fullKey);
            var tip = RoomSync.DecodeTip(first!.Tip!)!;

            var fallback = await controller.FetchRoomChatTipAsync("r1", tip.Raw);
            Assert.NotNull(fallback);
            Assert.False(fallback!.Incremental);
            // 用法：整页直接采用（不是增量，合并结果为空）
            var taken = RoomSync.TakeRefresh(fallback, tip, first.Items);
            Assert.True(taken.UsePage);
            Assert.False(taken.UseIncremental);
            Assert.Null(taken.Merged);
            // 离线缓存里首页那一条已经换成退回来的整页；带 after 的键下什么都没有
            var after = h.Store.GetResponse(fullKey);
            Assert.NotNull(after);
            Assert.NotEqual(before, after);
            Assert.Contains("\"m3\"", after);
            Assert.Null(h.Store.GetResponse(OfflineCache.CacheKey(
                OfflineViewingTests.Origin, "room-chat", RoomChat.RoomTipRequest("r1", tip.Raw))));
            Assert.Equal(1, api.Requests.Count(r => BodyOf(r).Contains("\"after\":")));
            Assert.Equal(1, api.Requests.Count(r => BodyOf(r).Contains("\"endpoint\":\"room-chat\"") && !BodyOf(r).Contains("\"after\":")));
        }
        finally
        {
            controller.Stop();
        }
    }

    [Fact]
    public void TakeRefresh_UsesTheIncrementalPage_TheFailClosedFullPage_OrAsksForAnotherFullPage()
    {
        var after = RoomSync.DecodeTip(Json(TipJson))!;
        var current = RoomChat.DecodeRoomPage(Json(FirstPage)).Items;
        const string Tip = "\"tip\":" + TipJson;
        // 没有应答（读不到、已停止）：另取整页
        Assert.Equal(RoomSync.Refresh.NeedsFullPage, RoomSync.TakeRefresh(null, after, current));
        // 服务端 fail-closed 退回的整页（没有 incremental）：直接采用
        var full = RoomChat.DecodeRoomPage(Json("""{"roomId":"r1","items":[{"id":"m1","kind":"user","text":"第一条","time":1000}]}"""));
        var takenFull = RoomSync.TakeRefresh(full, after, current);
        Assert.True(takenFull.UsePage);
        Assert.False(takenFull.UseIncremental);
        Assert.Null(takenFull.Merged);
        // 被采用的增量页：带上只算一次的合并结果
        var delta = RoomChat.DecodeRoomPage(Json("""{"roomId":"r1","incremental":true,"items":[{"id":"m3","kind":"user","text":"新来的","time":1002}],""" + Tip + "}"));
        var taken = RoomSync.TakeRefresh(delta, after, current);
        Assert.True(taken.UsePage);
        Assert.True(taken.UseIncremental);
        Assert.Equal("m3", Ids(taken.Merged!.Appended));
        // 增量页里有条目排在已显示条目前面（顺序对不上）：另取整页
        var outOfOrder = RoomChat.DecodeRoomPage(Json(
            """{"roomId":"r1","incremental":true,"items":[{"id":"m0","kind":"user","text":"更早的","time":999},{"id":"m2","kind":"bot","botId":"b1","text":"回复","time":1001}],""" + Tip + "}"));
        Assert.Equal(RoomSync.Refresh.NeedsFullPage, RoomSync.TakeRefresh(outOfOrder, after, current));
        // 标了增量却与请求的 tip 不同源（换过启动、会话或分段）：另取整页
        foreach (var other in new[] { TipJson.Replace("boot-1", "boot-2"), TipJson.Replace("sess-1", "sess-2"), TipJson.Replace("\"part\":2", "\"part\":3") })
        {
            var mixed = RoomChat.DecodeRoomPage(Json("""{"roomId":"r1","incremental":true,"items":[],"tip":""" + other + "}"));
            Assert.Equal(RoomSync.Refresh.NeedsFullPage, RoomSync.TakeRefresh(mixed, after, current));
        }
    }

    [Fact]
    public void FeedRoomSignal_IsForwardedToChatEvents()
    {
        using var h = new OfflineViewingTests.Harness();
        var chatEvents = new List<ChatFeedEvent>();
        async IAsyncEnumerable<string> Feed([EnumeratorCancellation] CancellationToken ct = default)
        {
            yield return OfflineViewingTests.Hello;
            yield return "id: b:2\nevent: room\ndata: {\"roomId\":\"r1\"}\n\n";
            yield return "id: b:3\nevent: message\ndata: {\"sessionId\":\"sess-1\",\"item\":{\"kind\":\"user\",\"text\":\"hi\",\"seq\":3}}\n\n";
            await Task.Delay(Timeout.InfiniteTimeSpan, ct);
        }
        var controller = new WindowsSessionController(
            h.ConfigStore, h.CookieStore, OnlineProbe(), Api(),
            new SessionTransportControllerTests.ScriptedSseStream((_, _, _, ct) => Feed(ct)),
            sleepMs: h.Sleep.Sleep,
            onChatEvent: ev => { lock (chatEvents) chatEvents.Add(ev); });
        try
        {
            controller.Start();
            h.WaitUntil(() => { lock (chatEvents) return chatEvents.Count >= 2; }, "room 与 message 两帧都转给界面");
            ChatFeedEvent[] events;
            lock (chatEvents) events = chatEvents.ToArray();
            var room = Assert.Single(events, e => e.Event == "room");
            Assert.Null(room.SessionId);
            Assert.Contains("\"roomId\":\"r1\"", room.Data);
            var message = Assert.Single(events, e => e.Event == "message");
            Assert.Equal("sess-1", message.SessionId);
        }
        finally
        {
            controller.Stop();
        }
    }

    // ---- 轮次事件系统行 ----

    [Fact]
    public void RoundEvents_AllNineLines_AndFailedFallsBackLabelTextCodeUnknown()
    {
        var roster = new Dictionary<string, RoomChat.Speaker> { ["b1"] = new("b1", "小助", null) };
        using (I18n.WithLang(Lang.Zh))
        {
            Assert.Equal("小助 开始做了", Line("""{"kind":"event","event":"working","botId":"b1"}""", roster));
            Assert.Equal("小助 停下来等你批准", Line("""{"kind":"event","event":"approval","botId":"b1"}""", roster));
            Assert.Equal("小助 做完了", Line("""{"kind":"event","event":"done","botId":"b1"}""", roster));
            Assert.Equal("你停下了 小助 的工作", Line("""{"kind":"event","event":"stopped","botId":"b1"}""", roster));
            Assert.Equal("小助 没有及时回应", Line("""{"kind":"event","event":"missed","botId":"b1"}""", roster));
            Assert.Equal("小助 在自己的对话里查找「预算」", Line("""{"kind":"event","event":"lookup","botId":"b1","text":"预算"}""", roster));
            Assert.Equal("小助 查看了自己的对话", Line("""{"kind":"event","event":"lookup","botId":"b1"}""", roster));
            Assert.Equal("小助 的工作被重启打断，已经接着做", Line("""{"kind":"event","event":"resumed","botId":"b1"}""", roster));
            Assert.Equal("小助 的工作又被重启打断，已停下", Line("""{"kind":"event","event":"cut","botId":"b1"}""", roster));

            // failed 的原因：已知错误码标签 → text → code → 未知错误
            Assert.Equal("小助 停下了：模型请求太频繁。换个模型，或让它继续。", Line("""{"kind":"event","event":"failed","botId":"b1","code":"RATE_LIMIT","text":"原始说明"}""", roster));
            Assert.Equal("小助 停下了：原始说明。换个模型，或让它继续。", Line("""{"kind":"event","event":"failed","botId":"b1","code":"SOME_NEW_CODE","text":"原始说明"}""", roster));
            Assert.Equal("小助 停下了：SOME_NEW_CODE。换个模型，或让它继续。", Line("""{"kind":"event","event":"failed","botId":"b1","code":"SOME_NEW_CODE"}""", roster));
            Assert.Equal("小助 停下了：未知错误。换个模型，或让它继续。", Line("""{"kind":"event","event":"failed","botId":"b1"}""", roster));
            // 名册里没有名称时显示通用名称，不显示原始 id
            Assert.Contains("某个 Bot", Line("""{"kind":"event","event":"failed","code":"RATE_LIMIT"}""", roster));
            // 不在九种之列的事件不是轮次事件
            Assert.Null(Line("""{"kind":"event","event":"something-else","botId":"b1"}""", roster));
        }
        using (I18n.WithLang(Lang.En))
        {
            Assert.Equal("小助 started on it", Line("""{"kind":"event","event":"working","botId":"b1"}""", roster));
            Assert.Equal("小助 stopped: Too many requests to the model. Switch its model or ask it to go on.", Line("""{"kind":"event","event":"failed","botId":"b1","code":"RATE_LIMIT"}""", roster));
        }
    }

    [Fact]
    public void FailedEvent_DetailsAreAppendedOnlyWhenAsked_AndClassicOutputIsUnchanged()
    {
        var roster = new Dictionary<string, RoomChat.Speaker> { ["b1"] = new("b1", "小助", null) };
        const string FailedWithDetails = """{"kind":"event","event":"failed","botId":"b1","code":"AUTH","text":"detail","status":401,"requestId":"vendor-req-9"}""";
        using (I18n.WithLang(Lang.Zh))
        {
            // 经典界面：不传开关，输出与改动前逐字相同
            Assert.Equal("小助 停下了：API 密钥无效。换个模型，或让它继续。", Line(FailedWithDetails, roster));
            Assert.Equal("小助 停下了：API 密钥无效。换个模型，或让它继续。", Line(FailedWithDetails, roster, false));
            // 像素办公室：原因后面带上 HTTP 状态码与供应商请求 id
            Assert.Equal("小助 停下了：API 密钥无效 · HTTP 401 · 请求 id vendor-req-9。换个模型，或让它继续。", Line(FailedWithDetails, roster, true));
            // 只有一个字段时只带那一个
            Assert.Equal("小助 停下了：未知错误 · HTTP 503。换个模型，或让它继续。", Line("""{"kind":"event","event":"failed","botId":"b1","status":503}""", roster, true));
            Assert.Equal("小助 停下了：未知错误 · 请求 id r1。换个模型，或让它继续。", Line("""{"kind":"event","event":"failed","botId":"b1","requestId":"r1"}""", roster, true));
            // 非 failed 事件带了这两个字段也不追加
            Assert.Equal("小助 开始做了", Line("""{"kind":"event","event":"working","botId":"b1","status":200,"requestId":"r1"}""", roster, true));
            Assert.Equal("", RoomChat.FailedEventDetail((DshJsonObject)Json("""{"event":"done","status":200}""")));
        }
        using (I18n.WithLang(Lang.En))
        {
            Assert.Equal("小助 stopped: The API key was rejected · HTTP 401 · request id vendor-req-9. Switch its model or ask it to go on.", Line(FailedWithDetails, roster, true));
        }
        // 整页渲染：同一个开关决定系统行带不带详情
        var page = RoomChat.DecodeRoomPage(Json("""{"roomId":"r1","items":[""" + FailedWithDetails + "]}"));
        using (I18n.WithLang(Lang.Zh))
        {
            var classic = Assert.Single(RoomChat.RenderRoom(page, roster));
            var pixel = Assert.Single(RoomChat.RenderRoom(page, roster, includeFailureDetails: true));
            Assert.Equal("小助 停下了：API 密钥无效。换个模型，或让它继续。", ((ChatRender.Item.SystemLine)classic).Text);
            Assert.Equal("小助 停下了：API 密钥无效 · HTTP 401 · 请求 id vendor-req-9。换个模型，或让它继续。", ((ChatRender.Item.SystemLine)pixel).Text);
        }
    }

    private static string? Line(string raw, IReadOnlyDictionary<string, RoomChat.Speaker>? roster, bool includeFailureDetails = false) =>
        RoomChat.RoundEventLine(new DsbotModels.ChatItem("event", null, null, null, null, Json(raw)), roster, includeFailureDetails);

    // ---- 命令栏：运行统计、Bot 间消息、新建分段 ----

    [Fact]
    public void CommandBarRequests_MatchTheRegisteredShapesVerbatim()
    {
        // run-stats 只带 botId（经典实现发 sessionId，是不带 botId 的已知缺口）
        Assert.Equal("""{"botId":"b1"}""", ChatCommands.RunStatsPayload("b1"));
        Assert.Equal("""{"sessionId":"s1"}""", BotChatApi.RunStatsPayload("s1"));
        // exchange {a} 与 exchange-text {id, a}
        Assert.Equal("""{"a":"b1"}""", ChatCommands.ExchangePayload("b1"));
        Assert.Equal("""{"id":"ex-1","a":"b1"}""", ChatCommands.ExchangeTextPayload("ex-1", "b1"));
        // new-part {botId, sessionId?}
        Assert.Equal("""{"botId":"b1"}""", ChatCommands.NewPartPayload("b1"));
        Assert.Equal("""{"botId":"b1"}""", ChatCommands.NewPartPayload("b1", null));
        Assert.Equal("""{"botId":"b1","sessionId":"s1"}""", ChatCommands.NewPartPayload("b1", "s1"));
        Assert.Equal("s-new", ChatCommands.NewPartSessionId(Json("""{"sessionId":"s-new"}""")));
        Assert.Null(ChatCommands.NewPartSessionId(Json("""{"sessionId":""}""")));
        Assert.Null(ChatCommands.NewPartSessionId(DshJsonNull.Instance));
    }

    [Fact]
    public void NewPart_ClassifiesStartedTheFourRefusalsUnsupportedAndFailures()
    {
        Assert.Equal(new ChatCommands.NewPartOutcome.Started("s-new"),
            ChatCommands.ClassifyNewPart(new DsbotApi.Result.Ok(Json("""{"sessionId":"s-new"}"""))));
        Assert.Equal(new ChatCommands.NewPartOutcome.Failed("bot/internal"), ChatCommands.ClassifyNewPart(new DsbotApi.Result.Ok(DshJsonNull.Instance)));

        // 四种拒绝都按 bot/refused 抛出，只认消息
        Assert.Equal(ChatCommands.NewPartOutcome.NoOverflow.Instance, ChatCommands.ClassifyNewPart(
            new DsbotApi.Result.BotError("bot/refused", "This conversation does not need an overflow recovery switch")));
        Assert.Equal(ChatCommands.NewPartOutcome.UnknownBot.Instance, ChatCommands.ClassifyNewPart(
            new DsbotApi.Result.BotError("bot/refused", "Unknown Bot")));
        Assert.Equal(ChatCommands.NewPartOutcome.Busy.Instance, ChatCommands.ClassifyNewPart(
            new DsbotApi.Result.BotError("bot/refused", "Wait for the current turn to finish before starting a new part")));
        Assert.Equal(ChatCommands.NewPartOutcome.Busy.Instance, ChatCommands.ClassifyNewPart(
            new DsbotApi.Result.BotError("bot/busy", "Already moving to a new part")));
        Assert.Equal(ChatCommands.NewPartOutcome.ReadOnly.Instance, ChatCommands.ClassifyNewPart(
            new DsbotApi.Result.BotError("bot/refused", "DS Bot is read-only in this window")));
        Assert.Equal(ChatCommands.NewPartOutcome.ReadOnly.Instance, ChatCommands.ClassifyNewPart(
            new DsbotApi.Result.BotError("bot/read-only", "read only host")));
        // 0.4.3 之前没有 new-part
        Assert.Equal(ChatCommands.NewPartOutcome.UnsupportedRemote.Instance, ChatCommands.ClassifyNewPart(
            new DsbotApi.Result.BotError("bot/not-found", "Unknown endpoint new-part")));
        Assert.Equal(new ChatCommands.NewPartOutcome.Failed("network"), ChatCommands.ClassifyNewPart(
            new DsbotApi.Result.Failure(null, DsbotApi.Reason.Network)));
        Assert.Equal(new ChatCommands.NewPartOutcome.Failed("network"), ChatCommands.ClassifyNewPart(
            new DsbotApi.Result.Failure(503, DsbotApi.Reason.Network)));
        Assert.Equal(new ChatCommands.NewPartOutcome.Failed("http/401"), ChatCommands.ClassifyNewPart(
            new DsbotApi.Result.Failure(401, DsbotApi.Reason.AuthExpired)));
        Assert.Equal(new ChatCommands.NewPartOutcome.Failed("bot/internal"), ChatCommands.ClassifyNewPart(
            new DsbotApi.Result.BotError("bot/internal", "raw stack trace")));
    }

    [Fact]
    public void NewPartText_AndReadFailureText_AreReadableWithoutEchoingTheServer()
    {
        using (I18n.WithLang(Lang.Zh))
        {
            Assert.Equal("已新建分段。", ChatCommands.NewPartText(new ChatCommands.NewPartOutcome.Started("s")));
            Assert.Equal("当前对话没有超出上下文上限，不需要新建分段", ChatCommands.NewPartText(ChatCommands.NewPartOutcome.NoOverflow.Instance));
            Assert.Equal("找不到这个 Bot，它可能已被删除", ChatCommands.NewPartText(ChatCommands.NewPartOutcome.UnknownBot.Instance));
            Assert.Equal("等当前这一轮结束后再新建分段", ChatCommands.NewPartText(ChatCommands.NewPartOutcome.Busy.Instance));
            Assert.Equal("远端当前只读，不能新建分段", ChatCommands.NewPartText(ChatCommands.NewPartOutcome.ReadOnly.Instance));
            Assert.Equal("此远端版本不支持", ChatCommands.NewPartText(ChatCommands.NewPartOutcome.UnsupportedRemote.Instance));
            Assert.Equal("此远端版本不支持", ChatCommands.UnsupportedText);
            Assert.Equal("新建分段失败（网络）", ChatCommands.NewPartText(new ChatCommands.NewPartOutcome.Failed("network")));
            Assert.Equal("新建分段失败，请稍后重试", ChatCommands.NewPartText(new ChatCommands.NewPartOutcome.Failed("bot/refused")));
            Assert.Equal("读取失败（网络）", ChatCommands.ReadFailureText(new(new DsbotApi.Result.Failure(null, DsbotApi.Reason.Network))));
            Assert.Equal("读取失败（网络）", ChatCommands.ReadFailureText(new(new DsbotApi.Result.Failure(500, DsbotApi.Reason.ServerError))));
            Assert.Equal("远端当前只读", ChatCommands.ReadFailureText(new(new DsbotApi.Result.BotError("bot/read-only", "x"))));
            Assert.Equal("远端没有返回数据（bot/stale）", ChatCommands.ReadFailureText(new(new DsbotApi.Result.BotError("bot/stale", "原文"))));
            Assert.Equal("读取失败，请稍后重试", ChatCommands.ReadFailureText(new(new DsbotApi.Result.Failure(403, DsbotApi.Reason.ForbiddenHost))));
        }
        using (I18n.WithLang(Lang.En))
        {
            Assert.Equal("Wait for the current turn to finish before starting a new part", ChatCommands.NewPartText(ChatCommands.NewPartOutcome.Busy.Instance));
            Assert.Equal("Not supported by this remote version", ChatCommands.UnsupportedText);
            Assert.Equal("The remote returned no data (bot/stale)", ChatCommands.ReadFailureText(new(new DsbotApi.Result.BotError("bot/stale", "原文"))));
        }
    }

    [Fact]
    public void ReadOutcome_SplitsOkUnsupportedAndFailed()
    {
        var ok = Assert.IsType<ChatCommands.ReadOutcome.Ok>(
            ChatCommands.Classify(new DsbotApi.Result.Ok(Json("""{"botId":"b1"}"""))));
        Assert.Equal("b1", ok.Value.AsObject!.GetString("botId"));
        Assert.False(ChatCommands.IsUnsupported(new DsbotApi.Result.Ok(DshJsonNull.Instance)));
        Assert.Same(ChatCommands.ReadOutcome.Unsupported.Instance,
            ChatCommands.Classify(new DsbotApi.Result.BotError("bot/not-found", "Unknown endpoint run-stats")));
        Assert.Same(ChatCommands.ReadOutcome.Unsupported.Instance,
            ChatCommands.Classify(new DsbotApi.Result.BotError("bot/not-found", "Unknown endpoint exchange")));
        // Unknown Bot 不是「端点不存在」
        Assert.IsType<ChatCommands.ReadOutcome.Failed>(ChatCommands.Classify(new DsbotApi.Result.BotError("bot/not-found", "Unknown Bot")));
        Assert.IsType<ChatCommands.ReadOutcome.Failed>(ChatCommands.Classify(new DsbotApi.Result.Failure(null, DsbotApi.Reason.Network)));
    }

    [Fact]
    public void RunStatsText_UsesRegisteredKeys_AndSaysSoWhenThereIsNothing()
    {
        using (I18n.WithLang(Lang.Zh))
        {
            var text = ChatCommands.RunStatsText(Json(
                """{"sessionStats":{"turns":3,"steps":12,"llmMs":6000,"toolMs":5000},"tokenUsage":{"uncachedInputTokens":1000,"outputTokens":200,"cacheReadTokens":300},"contextPressure":{"pressureTokens":1200,"contextWindow":8000}}"""));
            Assert.Contains("对话 3 轮 · 12 步", text);
            Assert.Contains("耗时 模型 6 秒 · 工具 5 秒", text);
            Assert.Contains("输入 1000", text);
            Assert.Contains("上下文 1200 / 8000（15%）", text);
            // 宿主没有统计（应答为 null）或没有可显示的键
            Assert.Equal("暂无运行统计数据。", ChatCommands.RunStatsText(DshJsonNull.Instance));
            Assert.Equal("暂无运行统计数据。", ChatCommands.RunStatsText(Json("""{"somethingElse":1}""")));
        }
        using (I18n.WithLang(Lang.En))
        {
            Assert.Equal("No run statistics yet.", ChatCommands.RunStatsText(DshJsonNull.Instance));
        }
    }

    [Fact]
    public void ExchangeRecords_DecodeTolerantly_NeverDumpRawJson_AndFlagTruncation()
    {
        using (I18n.WithLang(Lang.Zh))
        {
            var records = ChatCommands.ExchangeRecords(Json(
                """[{"id":"ex-1","text":"第一条记录","length":5000},{"exchangeId":"ex-2","content":"第二条"},{"a":"b1","b":"b2","at":1}]"""));
            Assert.Equal(3, records.Count);
            Assert.Equal(new ChatCommands.ExchangeRecord("ex-1", "第一条记录", Truncated: true), records[0]);
            Assert.Equal(new ChatCommands.ExchangeRecord("ex-2", "第二条", Truncated: false), records[1]);
            // 读不出正文与标识：通用占位，不回显原始 JSON
            Assert.Equal(new ChatCommands.ExchangeRecord(null, "（无法显示的记录）", Truncated: false), records[2]);
            Assert.Empty(ChatCommands.ExchangeRecords(Json("[]")));
            Assert.Empty(ChatCommands.ExchangeRecords(DshJsonNull.Instance));
            Assert.Empty(ChatCommands.ExchangeRecords(Json("""{"not":"an array"}""")));
            // length 不大于正文长度：没有被截断
            Assert.False(Assert.Single(ChatCommands.ExchangeRecords(Json("""[{"id":"e","text":"四 个 字","length":4}]"""))).Truncated);

            Assert.Equal("全文内容", ChatCommands.ExchangeFullText(Json("\"全文内容\"")));
            Assert.Equal("对象里的正文", ChatCommands.ExchangeFullText(Json("""{"id":"ex-1","text":"对象里的正文"}""")));
            Assert.Null(ChatCommands.ExchangeFullText(Json("""{"id":"ex-1"}""")));
            Assert.Null(ChatCommands.ExchangeFullText(DshJsonNull.Instance));
        }
    }

    // ---- 发送箱与离线队列行的联合对账 ----

    [Fact]
    public void Reconcile_MatchesOutboxAndQueueRowsTogether_SoNeitherStealsTheOthersConfirmation()
    {
        var outbox = new Outbox();
        var own = outbox.Add("k", "稍后发", "稍后发", window: 10);
        SendQueue.Row[] queue =
        [
            // 队列里一条已发送待确认、一条未发送
            new(1, 100, "o", "k", "s", "稍后发", 10, SendQueue.RowState.Sent, 1),
            new(2, 101, "o", "k", "s", "失败的那条", 10, SendQueue.RowState.Failed, 2),
        ];
        // 只有一条服务端用户行「稍后发」：第一轮里内存发送箱的非失败行与队列的已发送行按先后只对上一个
        var first = ChatOutboxRules.Reconcile(outbox, "k", [new(20, "稍后发")], queue);
        Assert.Equal([own.Id], first.RemovedEntries);
        Assert.Empty(first.RemovedQueueRows);
        Assert.Empty(outbox.Entries("k"));
        // 队列那条已发送的还在等确认；未发送的行留到第二轮
        var second = ChatOutboxRules.Reconcile(outbox, "k", [new(20, "稍后发"), new(21, "  失败的\n那条 ")], queue);
        Assert.Empty(second.RemovedEntries);
        Assert.Equal([100L], second.RemovedQueueRows);
        // 排在窗口之前的服务端行不能确认任何本地行（聊天里早前已有的相同文字不会被误认）
        var stale = ChatOutboxRules.Reconcile(outbox, "k", [new(5, "稍后发"), new(5, "失败的那条")], queue);
        Assert.Empty(stale.RemovedEntries);
        Assert.Empty(stale.RemovedQueueRows);
    }

    [Fact]
    public void Reconcile_WithoutQueueRows_BehavesLikeTheOutboxAlone()
    {
        var outbox = new Outbox();
        var entry = outbox.Add("k", "你好", "你好", window: 3);
        var none = ChatOutboxRules.Reconcile(outbox, "k", [], []);
        Assert.Empty(none.RemovedEntries);
        Assert.Single(outbox.Entries("k"));
        var hit = ChatOutboxRules.Reconcile(outbox, "k", [new(4, " 你好 ")], []);
        Assert.Equal([entry.Id], hit.RemovedEntries);
        Assert.Empty(hit.RemovedQueueRows);
        Assert.Empty(outbox.Entries("k"));
        // 队列里只有排队中（请求从未发出）的行：不参与对账
        var again = outbox.Add("k", "又一条", "又一条", window: 3);
        var queuedOnly = ChatOutboxRules.Reconcile(outbox, "k", [new(4, "又一条")],
            [new SendQueue.Row(1, 200, "o", "k", "s", "又一条", 3, SendQueue.RowState.Queued, 1)]);
        Assert.Equal([again.Id], queuedOnly.RemovedEntries);
        Assert.Empty(queuedOnly.RemovedQueueRows);
    }

    [Fact]
    public void UserRowsAndSendWindow_FollowTheServerOrderFieldOfEachEndpoint()
    {
        List<ChatRender.Item> items =
        [
            new ChatRender.Item.Message(new ChatRender.MessageData(true, "问", Seq: 7)),
            new ChatRender.Item.Message(new ChatRender.MessageData(false, "答", Seq: 8)),
            new ChatRender.Item.Message(new ChatRender.MessageData(true, "再问", Seq: 9)),
            new ChatRender.Item.SystemLine("x"),
        ];
        Assert.Equal([(7L, "问"), (9L, "再问")], ChatOutboxRules.BotUserRows(items).Select(r => (r.Order!.Value, r.Text)));
        // 私聊的对账窗口：已知的最大 seq（没有消息时为 0；没有 seq 的消息按 0）
        Assert.Equal(9, ChatOutboxRules.SendWindow(isRoom: false, roomPageMaxTime: -1, items));
        Assert.Equal(0, ChatOutboxRules.SendWindow(false, -1, []));
        Assert.Equal(0, ChatOutboxRules.SendWindow(false, -1, [new ChatRender.Item.Message(new ChatRender.MessageData(true, "无 seq"))]));

        // 群聊：用户行只有 time 时以 time 为顺序值，缺 time 才退到 seq
        var page = RoomChat.DecodeRoomPage(Json(
            """{"items":[{"id":"u1","kind":"user","text":"群里的问","time":500},{"id":"b","kind":"bot","text":"答","time":501},{"id":"u2","kind":"user","text":"再问","seq":6}]}"""));
        var rows = ChatOutboxRules.RoomUserRows(page.Items);
        Assert.Equal([(500L, "群里的问"), (6L, "再问")], rows.Select(r => (r.Order!.Value, r.Text)));
        Assert.Equal(500, ChatOutboxRules.MaxTime(rows));
        Assert.Equal(-1, ChatOutboxRules.MaxTime([]));
        Assert.Equal(900, ChatOutboxRules.MaxTime(rows, 900));
        // 群页还没读到：窗口取最大值，宁可不自动确认，也不让旧消息误认
        Assert.Equal(long.MaxValue, ChatOutboxRules.SendWindow(true, -1, items));
        Assert.Equal(500, ChatOutboxRules.SendWindow(true, 500, items));
    }

    [Fact]
    public void EarlierPageOfAnOlderSession_StaysOutOfTheReconcileRowsAndWindow()
    {
        // 真实 0.4.7 远端的形状：最新会话的首页序号到 7；翻出的更早页来自更早的会话，序号到 10，里面还有一条与新消息同文、同号的用户行。
        // 列表是 [更早页…, 首页…, 之后接上的…]；对账的行与窗口只取最新会话那一段（桌面验收：按整个列表取时本地行一直等待确认）。
        List<ChatRender.Item> items =
        [
            new ChatRender.Item.Message(new ChatRender.MessageData(true, "再来一次", Seq: 8)),
            new ChatRender.Item.Message(new ChatRender.MessageData(false, "旧的十", Seq: 10)),
            new ChatRender.Item.Message(new ChatRender.MessageData(true, "最新的六", Seq: 6)),
            new ChatRender.Item.Message(new ChatRender.MessageData(false, "收到", Seq: 7)),
        ];
        const int earlierCount = 2;
        // 按整个列表取：窗口是 10，新消息（序号 8）永远排不到它之后
        Assert.Equal(10, ChatOutboxRules.SendWindow(false, -1, items));
        var latest = ChatOutboxRules.LatestSessionItems(items, earlierCount).ToList();
        Assert.Equal(2, latest.Count);
        Assert.Equal(7, ChatOutboxRules.SendWindow(false, -1, latest));
        Assert.Equal([(6L, "最新的六")], ChatOutboxRules.BotUserRows(latest).Select(r => (r.Order!.Value, r.Text)));
        // 没翻过更早页时就是整个列表；条数越界也不抛
        Assert.Equal(4, ChatOutboxRules.LatestSessionItems(items, 0).Count());
        Assert.Empty(ChatOutboxRules.LatestSessionItems(items, 9));
        Assert.Equal(0, ChatOutboxRules.SendWindow(false, -1, ChatOutboxRules.LatestSessionItems([], 0)));

        var outbox = new Outbox();
        var entry = outbox.Add("k", "再来一次", "再来一次", window: 7, requestId: "local-1");
        outbox.SetState(entry.Id, Outbox.EntryState.Sent);
        // 更早会话的同文旧行（序号 8，排在窗口 7 之后）不会确认它：它不在对账行里
        Assert.Empty(ChatOutboxRules.Reconcile(
            outbox, "k", ChatOutboxRules.BotUserRows(ChatOutboxRules.LatestSessionItems(items, earlierCount)), []).RemovedEntries);
        // 最新会话里排在其后的服务端行（序号 8）确认它
        items.Add(ChatRender.RenderItem(new DsbotModels.ChatItem("user", "再来一次", 1797000000000, 8, 1, Json("{}")))!);
        Assert.Equal(
            [entry.Id],
            ChatOutboxRules.Reconcile(
                outbox, "k", ChatOutboxRules.BotUserRows(ChatOutboxRules.LatestSessionItems(items, earlierCount)), []).RemovedEntries);
    }

    [Fact]
    public void Outbox_RemembersTheRequestId_AndCanSwapIt()
    {
        var outbox = new Outbox();
        var entry = outbox.Add("k", "你好", "你好", window: 3, requestId: "local-1");
        Assert.Equal("local-1", entry.RequestId);
        Assert.Null(outbox.Add("k2", "旧路径", "旧路径").RequestId);
        var swapped = outbox.SetRequestId(entry.Id, "srv-7");
        Assert.Equal("srv-7", swapped!.RequestId);
        Assert.Equal("srv-7", outbox.Get(entry.Id)!.RequestId);
        // 换 id 不动状态
        Assert.Equal(Outbox.EntryState.Sending, outbox.Get(entry.Id)!.State);
        Assert.Null(outbox.SetRequestId(9999, "x"));
    }

    // ---- earlier 分页状态 ----

    [Fact]
    public void EarlierPages_TrackTheCursor_AndStopAtTheOldest()
    {
        var first = ChatRender.Render(DsbotModels.DecodeChatPage(Json(
            """{"sessionId":"s1","items":[{"kind":"user","text":"问","seq":2}],"cursor":{"part":1,"beforeSeq":2}}"""))!);
        Assert.False(first.Exhausted);
        Assert.Equal("""{"part":1,"beforeSeq":2}""", DshJson.Encode(first.Cursor!));
        var second = ChatRender.Render(DsbotModels.DecodeChatPage(Json(
            """{"sessionId":"s1","items":[{"kind":"bot","text":"答","seq":1}],"cursor":null}"""))!);
        Assert.True(second.Exhausted);
        Assert.Null(second.Cursor);
        // 没有 cursor 键同样视为到最早
        Assert.True(ChatRender.Render(DsbotModels.DecodeChatPage(Json("""{"sessionId":"s1","items":[]}"""))!).Exhausted);
        Assert.Equal("""{"sessionId":"s1","cursor":{"part":1,"beforeSeq":2}}""", BotChatApi.EarlierPayload("s1", first.Cursor!));
        // 群聊的更早页：room-chat {roomId, cursor}，带 cursor 的应答不再带 tip
        var room = RoomChat.DecodeRoomPage(Json("""{"roomId":"r1","items":[],"cursor":null}"""));
        Assert.Null(room.Cursor);
        Assert.Null(room.Tip);
        Assert.False(room.Incremental);
    }

    // ---- feed 事件与最新会话的去重 ----

    [Fact]
    public void FeedMessage_WithASeqAlreadyInTheLatestSession_IsNotAppendedASecondTime()
    {
        // 重连后重读的首页（离线排队的消息补发成功后已在页里）
        var latest = ChatRender.Render(DsbotModels.DecodeChatPage(Json(
            """{"sessionId":"s2","items":[{"kind":"user","text":"补发的一条","seq":7},{"kind":"bot","text":"收到","seq":8}]}"""))!).Items.ToList();
        var seqs = new ChatRender.LatestSessionSeqs();
        seqs.Reset(latest);
        static DsbotModels.ChatItem Feed(long? seq, string kind, string text) => new(kind, text, 1797000000000, seq, 1, Json("{}"));

        // 随后晚到的 feed 事件带同一个序号：像素聊天面板据此不再重复接
        // （经典聊天视图不接这条规则——提案的 unchanged_behavior 约定像素办公室关闭时它的既有行为不变）
        static bool Appended(ChatRender.LatestSessionSeqs book, DsbotModels.ChatItem item) =>
            item.Seq is not { } seq || !book.Contains(seq);

        Assert.False(Appended(seqs, Feed(7, "user", "补发的一条")));
        Assert.False(Appended(seqs, Feed(8, "bot", "收到")));
        // 新消息的序号不在册：照常接上；接上后记在册，同一条再来一次就不重复接
        Assert.True(Appended(seqs, Feed(9, "bot", "还有下文")));
        seqs.Note(ChatRender.RenderItem(Feed(9, "bot", "还有下文"))!);
        Assert.False(Appended(seqs, Feed(9, "bot", "还有下文")));
        // 没有序号的条目不按序号去重（两条同文的用户行都保留），也不记在册
        Assert.True(Appended(seqs, Feed(null, "user", "补发的一条")));
        seqs.Note(ChatRender.RenderItem(Feed(null, "user", "补发的一条"))!);
        Assert.True(Appended(seqs, Feed(null, "user", "补发的一条")));
    }

    [Fact]
    public void SeqsOfEarlierSessions_DoNotHideNewMessagesOfTheLatestSession()
    {
        // 序号按会话编号：翻出的更早页来自更早的会话（s1），序号到 10；最新会话（s2）的首页只到 6。
        // 界面把更早页接在列表前面，去重册却只认最新会话的首页——否则当前会话新来的第 7 条会被当成重复而不显示
        // （真实 0.4.7 远端的更早页就是这样：与首页不是同一个会话，序号并不更小）。
        var earlier = ChatRender.Render(DsbotModels.DecodeChatPage(Json(
            """{"sessionId":"s1","items":[{"kind":"user","text":"旧的七","seq":7},{"kind":"bot","text":"旧的十","seq":10}]}"""))!).Items.ToList();
        var latest = ChatRender.Render(DsbotModels.DecodeChatPage(Json(
            """{"sessionId":"s2","items":[{"kind":"user","text":"新的六","seq":6}]}"""))!).Items.ToList();

        var seqs = new ChatRender.LatestSessionSeqs();
        seqs.Reset(latest);
        Assert.True(seqs.Contains(6));
        Assert.False(seqs.Contains(7));
        Assert.False(seqs.Contains(10));
        // 更早页接在列表前面之后，去重册不变：最新会话新来的第 7 条照常接上并记在册
        var items = earlier.Concat(latest).ToList();
        var arrived = ChatRender.RenderItem(new DsbotModels.ChatItem("user", "新的七", 1797000000000, 7, 1, Json("{}")))!;
        Assert.False(seqs.Contains(arrived is ChatRender.Item.Message { Data.Seq: { } arrivedSeq } ? arrivedSeq : -1));
        items.Add(arrived);
        seqs.Note(items[^1]);
        Assert.True(seqs.Contains(7));
        Assert.False(seqs.Contains(10));
    }

    // ---- 像素面板里命令入口的兜底包装 ----

    [Fact]
    public void PixelPanel_NeverOverloadsABoolWrapperWithAnActionOfTheSameName()
    {
        // RunSafely(Action) 与同名的 Func<bool> 重载并存时，`() => handled = action()` 会被推断成 Func<bool> 而调回自己：
        // 像素办公室里一按 Ctrl+L / Ctrl+N 就栈溢出退出（桌面验收发现）。App 层没有自动化界面测试，这里锁住源码。
        var source = File.ReadAllText(
            Path.Combine(TestFixtures.RepoRoot, "windows", "App", "PixelOfficePanel.xaml.cs"), Encoding.UTF8);
        var boolWrappers = Regex.Matches(source, @"\b(?:private|internal|public)\s+(?:static\s+)?bool\s+(\w+)\s*\(\s*Func<bool>\s")
            .Select(m => m.Groups[1].Value).ToList();
        Assert.Contains("TryRun", boolWrappers);
        foreach (var name in boolWrappers)
        {
            Assert.DoesNotContain($" {name}(Action ", source);
        }
    }

    [Fact]
    public void PixelChatView_ReconcilesOnlyAgainstTheLatestSession()
    {
        // App 层没有自动化界面测试：读源码锁定像素聊天面板的对账（窗口与行）只用最新会话那一段，更早页的条数随翻页维护
        var source = File.ReadAllText(
            Path.Combine(TestFixtures.RepoRoot, "windows", "App", "PixelChatView.xaml.cs"), Encoding.UTF8);
        Assert.Contains("ChatOutboxRules.SendWindow(_isRoom, RoomMaxTime, LatestSessionItems)", source);
        Assert.Contains("ChatOutboxRules.BotUserRows(LatestSessionItems)", source);
        Assert.DoesNotContain("RoomMaxTime, _state.Items)", source);
        Assert.Contains("_state.EarlierCount = 0;", source);
        Assert.Contains("_state.EarlierCount += rendered.Items.Count;", source);
    }

    [Fact]
    public void PixelChatView_RoomRefreshAndReload_AreWiredToTheCoreDecisions()
    {
        // 同一种手法锁住群聊刷新的两处接线：带 tip 的应答由 Core 判定怎么用（fail-closed 的整页直接采用，不另取）；
        // 群聊还没读成过时，feed 重连后读一次整页而不是增量刷新
        var source = File.ReadAllText(
            Path.Combine(TestFixtures.RepoRoot, "windows", "App", "PixelChatView.xaml.cs"), Encoding.UTF8);
        Assert.Contains("taken = RoomSync.TakeRefresh(page, tip, _state.RoomItems);", source);
        Assert.DoesNotContain("RoomSync.MergeIncremental(_state.RoomItems", source);
        Assert.Contains("_ = GuardAsync(() => LoadRoomAsync(_loadToken));", source);
        Assert.Contains("var retryId = ChatSend.RequestIdForRetry(entry.RequestId, outcome);", source);
    }
}
