using Dsh.Core;
using Xunit;

namespace Dsh.Core.Tests;

/// <summary>
/// offline-cache-manage：消息索引纯逻辑——行抽取（聊天引用、消息标识、截断与大小写折叠）、LIKE 模式转义
/// 与把命中归并到团队列表条目（片段、丢掉解析不了目标的命中、按消息时间从新到旧）。
/// [req:windows-app#windows-offline-search]
/// </summary>
public sealed class MessageIndexTests
{
    private static TeamHome.Entry BotEntry(string id, string? sessionId = null, IReadOnlyList<string>? parts = null) =>
        new(id, TeamHome.EntryKind.Bot, $"bot-{id}", null, null, null, false, false, false, null, false, sessionId, Parts: parts);

    private static TeamHome.Entry RoomEntry(string id, string? sessionId = null) =>
        new(id, TeamHome.EntryKind.Room, $"room-{id}", null, null, null, false, false, false, null, false, sessionId);

    private static TeamHome.Team TeamOf(params TeamHome.Entry[] entries) =>
        new([new TeamHome.Section(null, "未分组", entries)], entries.Length == 0);

    private static string PageBody(params string[] items) =>
        """{"ok":true,"value":{"sessionId":"s1","items":[""" + string.Join(",", items) + "]}}";

    [Fact]
    public void ExtractRows_ChatUsesBotIdRef_AndKeysBySeqOrTime()
    {
        var rows = MessageIndex.ExtractRows(
            "http://a:1", "chat", """{"botId":"b1"}""",
            PageBody(
                """{"kind":"user","seq":5,"time":100,"text":"请整理周报"}""",
                """{"kind":"bot","time":101,"text":"周报已整理"}""",
                """{"kind":"tool","text":"call"}""",
                """{"kind":"image","image":{"url":"https://x/report.png"}}""",
                """{"kind":"user","seq":6,"time":102,"text":""}"""),
            writtenAtMs: 9);
        Assert.Equal(2, rows.Count);
        Assert.All(rows, r => Assert.Equal(("bot", "b1"), (r.ChatKind, r.ChatRef)));
        Assert.Equal("http://a:1", rows[0].Origin);
        Assert.Equal("s5", rows[0].ItemKey);
        Assert.Equal("user", rows[0].Role);
        Assert.Equal("请整理周报", rows[0].Text);
        Assert.Equal(9L, rows[0].WrittenAt);
        // 没有 seq 的用 time 加条目序号
        Assert.Equal("t101-1", rows[1].ItemKey);
        Assert.Equal("bot", rows[1].Role);
    }

    [Fact]
    public void ExtractRows_RoomAgentAndEarlierRefs_ComeFromTheRequestPayload()
    {
        var body = PageBody("""{"kind":"bot","seq":1,"time":1,"text":"hi"}""");
        Assert.Equal(("room", "r1"), RefOf(MessageIndex.ExtractRows("o", "room-chat", """{"roomId":"r1"}""", body, 1)));
        Assert.Equal(("agent", "sA"), RefOf(MessageIndex.ExtractRows("o", "agent-chat", """{"sessionId":"sA"}""", body, 1)));
        Assert.Equal(("session", "sE"), RefOf(MessageIndex.ExtractRows("o", "earlier", """{"sessionId":"sE","cursor":{"part":0}}""", body, 1)));

        // 非页面端点、缺引用的请求体、坏应答、非成功信封：都没有行
        Assert.Empty(MessageIndex.ExtractRows("o", "image", """{"sessionId":"s1"}""", body, 1));
        Assert.Empty(MessageIndex.ExtractRows("o", "chat", """{"sessionId":"not-bot-id"}""", body, 1));
        Assert.Empty(MessageIndex.ExtractRows("o", "chat", "not json", body, 1));
        Assert.Empty(MessageIndex.ExtractRows("o", "chat", """{"botId":"b1"}""", """{"ok":false,"error":{"code":"x"}}""", 1));
        Assert.Empty(MessageIndex.ExtractRows("o", "chat", "not json", """{"ok":true,"value":{"items":[]}}""", 1));

        static (string, string) RefOf(IReadOnlyList<MessageIndex.Row> rows) =>
            rows.Count == 1 ? (rows[0].ChatKind, rows[0].ChatRef) : throw new InvalidOperationException("期望恰好一行");
    }

    [Fact]
    public void ExtractRows_TruncatesTo4000_ThenFoldsCase()
    {
        var longText = new string('a', MessageIndex.TextMaxLength - 5) + "ÜBUNG";
        var rows = MessageIndex.ExtractRows(
            "o", "chat", """{"botId":"b1"}""",
            PageBody("{\"kind\":\"bot\",\"seq\":1,\"time\":1,\"text\":" + JsonString.Of(longText + " 尾巴会被截掉") + "}"),
            1);
        var row = Assert.Single(rows);
        Assert.Equal(MessageIndex.TextMaxLength, row.Text.Length);
        Assert.Equal(row.Text, longText); // 截断后正好是原串前 4000 字
        Assert.Equal(row.Text.ToLowerInvariant(), row.TextFolded); // 先截断再折叠
        Assert.EndsWith("übung", row.TextFolded);
    }

    [Fact]
    public void Fold_FoldsAsciiAndBeyond()
    {
        Assert.Equal("übung данные abc", MessageIndex.Fold("ÜBUNG Данные ABC"));
        Assert.Equal("отчёт", MessageIndex.Fold("Отчёт"));
        Assert.Equal("dataset", MessageIndex.Fold("DaTaSeT"));
    }

    [Fact]
    public void LikePattern_EscapesWildcards_AndWrapsInPercent()
    {
        Assert.Equal("%周报%", MessageIndex.LikePattern("周报"));
        Assert.Equal("%a\\%b\\_c\\\\d%", MessageIndex.LikePattern("a%b_c\\d"));
    }

    [Fact]
    public void SearchPattern_FoldsCase_BeforeEscaping()
    {
        Assert.Equal(MessageIndex.LikePattern("übung"), MessageIndex.SearchPattern("ÜBUNG"));
        Assert.Equal("%отчёт%", MessageIndex.SearchPattern("Отчёт"));
    }

    [Fact]
    public void GroupHits_ListsEveryMatchingMessage_NewestFirst_AndDropsUnresolvable()
    {
        var team = TeamOf(BotEntry("b1"), BotEntry("b2", sessionId: "sA"), RoomEntry("r1"));
        var messages = new List<MessageIndex.CachedMessage>
        {
            new("room", "r9", "s1", "不在这个团队里的聊天", 400),      // 解析不到条目：丢掉
            new("bot", "b1", "s2", "聊天一的预算明细", 300),
            new("agent", "sA", "s3", "聊天二也提到预算", 200),
            new("room", "r1", "s4", "群聊里的预算通知", 150),
            new("bot", "b1", "s5", "聊天一更早的预算", 100),          // 同一聊天的两条匹配都列出
        };
        var hits = MessageIndex.GroupHits(messages, "预算", team);
        Assert.Equal(4, hits.Count);
        Assert.Equal(("Bot", "b1", 300L), (hits[0].EntryKind.ToString(), hits[0].EntryId, hits[0].Time!.Value));
        Assert.Equal("bot-b1", hits[0].ChatName);
        Assert.Contains("预算", hits[0].Snippet);
        Assert.Equal("b2", hits[1].EntryId);
        Assert.Equal("r1", hits[2].EntryId);
        Assert.Equal(("Bot", "b1", 100L), (hits[3].EntryKind.ToString(), hits[3].EntryId, hits[3].Time!.Value));
        Assert.Contains("预算", hits[3].Snippet);
    }

    [Fact]
    public void GroupHits_MatchesCaseInsensitive_AndGeneratesSnippetAroundMatch()
    {
        var team = TeamOf(BotEntry("b1"));
        var text = "Vor der Übung steht der Отчёт des Monats";
        var hits = MessageIndex.GroupHits([new MessageIndex.CachedMessage("bot", "b1", "s1", text, 10)], "ОТЧЁТ", team);
        var hit = Assert.Single(hits);
        Assert.Contains("Отчёт", hit.Snippet);
        Assert.Equal(10L, hit.Time!.Value);

        Assert.Empty(MessageIndex.GroupHits([new MessageIndex.CachedMessage("bot", "b1", "s1", text, 10)], "不在文本里", team));
        Assert.Empty(MessageIndex.GroupHits([new MessageIndex.CachedMessage("bot", "b1", "s1", text, 10)], "", team));
        Assert.Empty(MessageIndex.GroupHits([new MessageIndex.CachedMessage("bot", "b1", "s1", text, 10)], "Übung", null));
    }

    [Fact]
    public void GroupHits_ResolvesAgentAndSessionRefs_BySessionIdOrParts()
    {
        var team = TeamOf(
            BotEntry("b1", sessionId: "sess-1"),
            BotEntry("b2", parts: ["part-2", "part-9"]),
            RoomEntry("r1", sessionId: "sess-r1"));
        Assert.Equal("b1", Assert.Single(MessageIndex.GroupHits([new MessageIndex.CachedMessage("agent", "sess-1", "s", "预算", 1)], "预算", team)).EntryId);
        Assert.Equal("b2", Assert.Single(MessageIndex.GroupHits([new MessageIndex.CachedMessage("session", "part-2", "s", "预算", 1)], "预算", team)).EntryId);
        Assert.Equal("r1", Assert.Single(MessageIndex.GroupHits([new MessageIndex.CachedMessage("session", "sess-r1", "s", "预算", 1)], "预算", team)).EntryId);
        // bot / room 类别只认同类别条目的 id，不跨类别串门
        Assert.Empty(MessageIndex.GroupHits([new MessageIndex.CachedMessage("bot", "r1", "s", "预算", 1)], "预算", team));
        Assert.Empty(MessageIndex.GroupHits([new MessageIndex.CachedMessage("room", "b1", "s", "预算", 1)], "预算", team));
    }

    [Fact]
    public void GroupHits_CapsAtThirtyMessages()
    {
        var entries = Enumerable.Range(0, 35).Select(i => BotEntry($"b{i}")).ToArray();
        var team = TeamOf(entries);
        // 输入已按时间从新到旧：只有前 30 条进结果
        var messages = Enumerable.Range(0, 35)
            .Select(i => new MessageIndex.CachedMessage("bot", $"b{i}", $"s{i}", $"预算 {i}", 1000 - i))
            .ToList();
        var hits = MessageIndex.GroupHits(messages, "预算", team);
        Assert.Equal(MessageIndex.MaxResults, hits.Count);
        Assert.Equal("b0", hits[0].EntryId);
        Assert.DoesNotContain(hits, h => h.EntryId is "b30" or "b31" or "b32" or "b33" or "b34");
    }

    [Fact]
    public void ItemKeyOf_PrefersSeq()
    {
        Assert.Equal("s7", MessageIndex.ItemKeyOf(7, 100, 3));
        Assert.Equal("t100-3", MessageIndex.ItemKeyOf(null, 100, 3));
        Assert.Equal("t0-3", MessageIndex.ItemKeyOf(null, null, 3));
    }
}
