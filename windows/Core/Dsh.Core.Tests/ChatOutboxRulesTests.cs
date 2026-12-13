using Dsh.Core;
using Xunit;

namespace Dsh.Core.Tests;

/// <summary>
/// 经典聊天视图在用的 Core 纯逻辑（specs/windows-app 的 windows-bot-chat-outbox-retry、windows-offline-send-queue、
/// windows-group-chat-collaboration）：发送箱与离线队列行的联合对账、私聊与群聊的对账行与对账窗口、群聊轮次事件系统行、
/// earlier 分页游标。原在已删除的像素聊天核心测试文件中，windows-pixel-retire 删除像素代码时迁到这里，断言不变。
/// </summary>
public sealed class ChatOutboxRulesTests
{
    private static DshJsonValue Json(string text) => DshJson.Parse(text)!;

    private static string? Line(string raw, IReadOnlyDictionary<string, RoomChat.Speaker>? roster) =>
        RoomChat.RoundEventLine(new DsbotModels.ChatItem("event", null, null, null, null, Json(raw)), roster);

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

    // ---- 群聊轮次事件系统行 ----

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

    // ---- earlier 分页游标 ----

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
        // 私聊更早页以 chat {botId, cursor} 原样回传游标（0.4.7 earlier 接不住当前段游标）
        Assert.Equal("""{"botId":"b1","cursor":{"part":1,"beforeSeq":2}}""", BotChatApi.ChatPayload("b1", first.Cursor!));
        // 群聊的更早页：cursor 为 null 表示到最早
        var room = RoomChat.DecodeRoomPage(Json("""{"roomId":"r1","items":[],"cursor":null}"""));
        Assert.Null(room.Cursor);
    }

    // ---- feed 事件与最新会话的去重 ----
}
