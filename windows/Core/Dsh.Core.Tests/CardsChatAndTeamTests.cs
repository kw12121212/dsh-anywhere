using Dsh.Core;
using Xunit;

namespace Dsh.Core.Tests;

public sealed class CardsChatAndTeamTests
{
    private static DshJsonValue FixtureValue(string file) =>
        Assert.IsType<DsbotApi.Result.Ok>(DsbotApi.ParseResponse(200, TestFixtures.DsbotText(file))).Value;

    [Fact]
    public void Cards_AllKinds_LimitsAndDegradation()
    {
        var approval = Cards.Parse(DshJson.Parse("""{"callId":"c1","type":"approval","title":"Run","detail":"rm"}""")!.AsObject!);
        var ap = Assert.IsType<Cards.Card.Approval>(approval);
        Assert.Equal("c1", ap.CallId);
        Assert.Equal("Run", ap.Title);
        Assert.Equal("rm", ap.Detail);
        Assert.Equal("""{"callId":"c1","approved":true}""", Cards.ApprovalAnswer("c1", true));

        var question = Cards.Parse(DshJson.Parse("""{"callId":"c2","type":"question","question":"Pick?","options":[{"label":"A","description":"desc"}]}""")!.AsObject!);
        var q = Assert.IsType<Cards.Card.Question>(question);
        Assert.Equal("Pick?", q.Title);
        Assert.Single(q.Options);
        Assert.Equal("""{"callId":"c2","choice":0}""", Cards.AnswerQuestion("c2", 0));

        var view = Cards.Parse(DshJson.Parse("""{"callId":"c3","type":"show_view","title":"V","text":"hello","metrics":{"cpu":"50%"},"progress":{"label":"p","percent":150},"confirm":"ok"}""")!.AsObject!);
        var v = Assert.IsType<Cards.Card.View>(view);
        Assert.Equal(4, v.Sections.Count);
        var progress = Assert.IsType<Cards.Card.View.Section.Progress>(v.Sections[2]);
        Assert.Equal(100, progress.Percent);

        // Size limit (>64000 chars) degrades to ReadOnly
        var huge = new string('x', Cards.MaxChars + 100);
        var degraded = Cards.Parse(DshJson.Parse($"{{\"callId\":\"big\",\"type\":\"approval\",\"detail\":\"{huge}\"}}")!.AsObject!);
        Assert.IsType<Cards.Card.ReadOnly>(degraded);

        // Depth limit (>16 nested sections) does not crash and caps recursion
        var nested = """{"text":"leaf"}""";
        for (var i = 0; i < 25; i++) nested = $$"""{"sections":[{{nested}}]}""";
        var deepObj = DshJson.Parse($$"""{"callId":"deep","type":"view","sections":[{{nested}}]}""")!.AsObject!;
        var deepCard = Cards.Parse(deepObj);
        Assert.IsType<Cards.Card.ReadOnly>(deepCard); // leaf beyond MAX_DEPTH -> empty sections -> ReadOnly

        // SandboxHtml preserved by AsReadOnly, others downgraded
        var html = Assert.IsType<Cards.Card.SandboxHtml>(Cards.Parse(DshJson.Parse("""{"callId":"h1","type":"html","html":"<p>hi</p>"}""")!.AsObject!));
        Assert.Same(html, Cards.AsReadOnly(html));
        Assert.IsType<Cards.Card.ReadOnly>(Cards.AsReadOnly(ap));
    }

    [Fact]
    public void ChatRender_SharedChatPageFixture_AndStreamBuffer()
    {
        var page = DsbotModels.DecodeChatPage(FixtureValue("chat-page.json"));
        Assert.True(page.Items.Count > 0);
        var rendered = ChatRender.Render(page);
        Assert.True(rendered.Items.Count > 0);

        // StreamBuffer start -> delta -> wrong attempt ignored -> end -> settle
        var sb = new ChatRender.StreamBuffer();
        Assert.Equal("", sb.OnStream("b1", "s1", "a1", "start", null));
        Assert.True(sb.InProgress);
        Assert.Equal("hel", sb.OnStream("b1", "s1", "a1", null, "hel"));
        Assert.Null(sb.OnStream("b1", "s1", "a2", null, "wrong"));
        Assert.Equal("hello", sb.OnStream("b1", "s1", "a1", "end", "lo"));
        Assert.False(sb.InProgress);
        Assert.Equal("hello", sb.Settle());
        Assert.Null(sb.Settle());

        // AppendBotMessage upgrades matching seq=null message
        var items = new List<ChatRender.Item>
        {
            new ChatRender.Item.Message(new ChatRender.MessageData(false, "hello", null, null))
        };
        var upgrade = Assert.IsType<ChatRender.AppendDecision.Upgrade>(ChatRender.AppendBotMessage(items, "hello", 42));
        Assert.Equal(0, upgrade.Index);
        Assert.Equal(42, upgrade.Upgraded.Seq);
    }

    [Fact]
    public void MarkdownParse_BlocksInlineAndTsv()
    {
        var md = "# Title\n- **bold** and `code` and [link](https://a.test)\n- [x] done\n| A | B |\n|---|---|\n| 1 | 2 |\n```\nlet x = 1\n```";
        var blocks = MarkdownParse.ParseBlocks(md);
        Assert.IsType<MarkdownParse.MdBlock.Heading>(blocks[0]);
        var bullet = Assert.IsType<MarkdownParse.MdBlock.Bullet>(blocks[1]);
        Assert.Contains(bullet.Parts, p => p.Kind == MarkdownParse.InlineKind.Bold && p.Text == "bold");
        Assert.Contains(bullet.Parts, p => p.Kind == MarkdownParse.InlineKind.Code && p.Text == "code");
        Assert.Contains(bullet.Parts, p => p.Kind == MarkdownParse.InlineKind.Link && p.Url == "https://a.test");
        var task = Assert.IsType<MarkdownParse.MdBlock.Task>(blocks[2]);
        Assert.True(task.Checked);
        var table = Assert.IsType<MarkdownParse.MdBlock.Table>(blocks[3]);
        Assert.Equal("A\tB\n1\t2", MarkdownParse.Tsv(table.Header, table.Rows));
        var code = Assert.IsType<MarkdownParse.MdBlock.Code>(blocks[4]);
        Assert.Equal("let x = 1", code.Text);
    }

    [Fact]
    public void RoomChat_SharedRoundsFixture_AndAllNineRoundEvents()
    {
        var roomPage = RoomChat.DecodeRoomPage(FixtureValue("room-chat-rounds.json"));
        Assert.True(roomPage.Items.Count > 0);
        // 0.3.10 形态：running 布尔 + speaking 单值
        var boolRunningPage = RoomChat.DecodeRoomPage(DshJson.Parse("""{"roomId":"r1","items":[],"running":true,"speaking":"b1","announcement":"hi"}""")!);
        Assert.Equal(["b1"], boolRunningPage.Running);
        Assert.Equal(["b1"], boolRunningPage.Speaking);
        Assert.Equal("hi", boolRunningPage.Announcement);

        var state = DsbotModels.DecodeState(FixtureValue("state-full.json"))!;
        var roster = RoomChat.Roster(state.Raw);
        var rendered = RoomChat.RenderRoom(roomPage, roster);
        Assert.True(rendered.Count > 0);
        Assert.Contains(rendered, i => i is ChatRender.Item.SystemLine);

        // 全部 9 种轮次事件 + failed 失败码映射 + 缺名兜底「某个 Bot」
        var customRoster = new Dictionary<string, RoomChat.Speaker> { ["b1"] = new("b1", "小助", "#ff0000") };
        foreach (var ev in new[] { "working", "approval", "done", "stopped", "missed", "lookup", "resumed", "cut", "failed" })
        {
            var raw = new DsbotModels.ChatItem("event", null, null, null, null,
                DshJson.Parse($$"""{"kind":"event","event":"{{ev}}","botId":"b1","code":"RATE_LIMIT","text":"detail"}"""));
            var line = RoomChat.RoundEventLine(raw, customRoster);
            Assert.NotNull(line);
            Assert.Contains("小助", line);
        }
        var rateLimitLine = RoomChat.RoundEventLine(
            new DsbotModels.ChatItem("event", null, null, null, null,
                DshJson.Parse("""{"kind":"event","event":"failed","code":"RATE_LIMIT"}""")));
        Assert.Contains("某个 Bot", rateLimitLine);
        Assert.Contains("模型请求太频繁", rateLimitLine);
    }

    [Fact]
    public void SharedFixtures_ViewBlueprint_Notices_SideChat_CardsFromChatItem_AndI18nClip()
    {
        // view-blueprint-choice.json 共享夹具
        var viewBlueprint = DshJson.Parse(TestFixtures.DsbotText("view-blueprint-choice.json"))!.AsObject!;
        Assert.NotNull(viewBlueprint.GetString("id"));
        Assert.NotNull(viewBlueprint.GetObject("view"));

        // notices.json & notices-reset.json 共享夹具
        var noticesBatch = Notices.DecodeBatch(FixtureValue("notices.json"));
        Assert.NotNull(noticesBatch);
        Assert.False(noticesBatch!.Reset);
        Assert.True(noticesBatch.Items.Count > 0);
        Assert.True(Notices.Shown(noticesBatch.Items[0]));
        Assert.NotEmpty(Notices.Banner(noticesBatch.Items[0]));

        var resetBatch = Notices.DecodeBatch(FixtureValue("notices-reset.json"));
        Assert.NotNull(resetBatch);
        Assert.True(resetBatch!.Reset);

        // Cards.FromChatItem：已答记录、closed 只读、多问题降级与 MaxItems=64 截断
        var answered = Cards.FromChatItem(new DsbotModels.ChatItem("answer", null, null, null, null,
            DshJson.Parse("""{"kind":"answer","questions":[{"question":"选哪个"}],"answers":[{"selected":["A"]}]}""")));
        var ansCard = Assert.IsType<Cards.Card.ReadOnly>(answered);
        Assert.Contains("选哪个", ansCard.Title);
        Assert.Contains("A", ansCard.Body);

        var closed = Cards.FromChatItem(new DsbotModels.ChatItem("closed", null, null, null, null,
            DshJson.Parse("""{"kind":"closed","question":{"question":"旧问题"}}""")));
        Assert.IsType<Cards.Card.ReadOnly>(closed);

        var multiQ = Cards.FromChatItem(new DsbotModels.ChatItem("answer", null, null, null, null,
            DshJson.Parse("""{"kind":"answer","questions":[{"callId":"q1","question":"Q1","options":[{"label":"1"}]},{"callId":"q2","question":"Q2","options":[{"label":"2"}]}]}""")));
        var multiCard = Assert.IsType<Cards.Card.ReadOnly>(multiQ);
        Assert.Contains("2", multiCard.Title);

        var manyOpts = string.Join(",", Enumerable.Range(0, 80).Select(i => $"{{\"label\":\"o{i}\"}}"));
        var capped = Assert.IsType<Cards.Card.Question>(Cards.Parse(DshJson.Parse($$"""{"callId":"c","type":"question","options":[{{manyOpts}}]}""")!.AsObject!));
        Assert.Equal(Cards.MaxItems, capped.Options.Count);

        // SideChat 解码
        Assert.Equal("sc1", SideChat.DecodeChatId(DshJson.Parse("""{"chatId":"sc1"}""")!));
        var sideState = DshJson.Parse("""{"sideChats":{"b1":[{"id":"s1","question":"Q?","answer":"A!","status":"done"},{"id":"s2","status":"working","entries":[{"kind":"user","text":"U"},{"kind":"bot","text":"B"}]}]}}""")!.AsObject!;
        var sessions = SideChat.DecodeSideSessions(sideState);
        Assert.Equal(2, sessions.Count);
        var qa = SideChat.DecodeQa(sideState.GetObject("sideChats")!.GetArray("b1")!);
        Assert.Equal(2, qa.Count);
        Assert.Equal("Q?", qa[0].Question);
        Assert.Equal("A!", qa[0].Answer);
        Assert.True(qa[1].Working);

        // I18n.Clip 不切开 UTF-16 代理对 + AsyncLocal 作用域语言切换不污染并行测试
        Assert.Equal("a…", I18n.Clip("a😀b", 3)); // 索引 1..2 是代理对，max=3 时退到索引 1 再加省略号
        using (I18n.WithLang(Lang.En))
        {
            Assert.Equal("Waiting for your answer", TeamPreview.WaitingAnswer());
            Assert.NotNull(TeamSections.NameProblem([], "   "));
        }
    }

    [Fact]
    public void TeamHome_WorkPhrase_TeamSections_SideChat_BotStats_And043Fixtures()
    {
        var state = DsbotModels.DecodeState(FixtureValue("state-full.json"))!;
        var team = TeamHome.Assemble(state);
        Assert.False(team.IsEmpty);
        Assert.True(team.Sections.Count > 0);

        var firstEntry = team.Sections.SelectMany(s => s.Entries).First();
        var searched = TeamHome.Search(team, firstEntry.Name);
        Assert.Contains(searched.Sections.SelectMany(s => s.Entries), e => e.Id == firstEntry.Id);

        Assert.Equal("运行命令", WorkPhrase.ToolLabel("bash", Lang.Zh));
        Assert.Equal("Running shell commands", WorkPhrase.ToolLabel("bash", Lang.En));
        Assert.Null(WorkPhrase.ToolLabel("ask_user", Lang.Zh));

        Assert.Equal("Alpha", TeamSections.Clean("「 Alpha  」"));
        Assert.Equal(["b", "a"], TeamSections.Move(["a", "b"], 1, 0));
        Assert.True(TeamSections.IsPermutation(["a", "b"], ["b", "a"]));

        Assert.Equal("已回答「Q」：A", TeamPreview.Clean("[Answer to question card] Q Answer: A"));
        Assert.Equal("[{" + "\"role\":\"user\",\"text\":\"hi\"}]", SideChat.SnapshotOf([(true, "hi")]));

        var stats = BotStatsText.RunStats(DshJson.Parse("""{"sessionStats":{"turns":2,"steps":5,"llmMs":3000},"tokenUsage":{"outputTokens":12000},"contextPressure":{"pressureTokens":500,"contextWindow":1000}}""")!);
        Assert.Contains("2 轮", stats);
        Assert.Contains("12K", stats);
        Assert.Contains("50%", stats);

        // 0.4.3 provider fixtures readable and decodable
        var providerDetail = FixtureValue("provider-detail-043.json").AsObject!;
        Assert.Equal("spike-custom", providerDetail.GetString("id"));
        Assert.Equal("0", providerDetail.GetScalar("revision"));
        var removed = Assert.IsType<DsbotApi.Result.BotError>(
            DsbotApi.ParseResponse(200, TestFixtures.DsbotText("provider-models-save-removed-043.json")));
        Assert.Equal("bot/not-found", removed.Code);
        Assert.Contains("provider-models-save", removed.Message);
    }
}
