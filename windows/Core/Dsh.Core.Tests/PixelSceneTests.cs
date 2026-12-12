using System.Globalization;
using System.Text;
using Dsh.Core;
using Xunit;

namespace Dsh.Core.Tests;

/// <summary>
/// 场景模型与装箱布局（tech/pixel-scene 的 scene-spec-single-source、scene-golden-structural-compare）：
/// 期望快照取 testdata/pixel-office/expected/，按规范化后的结构逐字段比较；参数全部从 scene-spec.json 读取。
/// </summary>
public sealed class PixelSceneTests
{
    private static PixelSceneSpec Spec() => PixelSceneSpec.Load(TestFixtures.LoadText("pixel-office/scene-spec.json"));

    private static DshJsonObject FixtureValue(string fixture, string file) =>
        DshJson.Parse(TestFixtures.LoadText($"pixel-office/fixtures/{fixture}/{file}.json"))!.AsObject!.GetObject("value")!;

    private static DshJsonValue Expected(string id) =>
        DshJson.Parse(TestFixtures.LoadText($"pixel-office/expected/{id}.json"))!.AsObject!.GetObject("result")!;

    private static PixelScene Build(string fixture, int tick = 0) =>
        PixelScene.Build(Spec(), FixtureValue(fixture, "state"), FixtureValue(fixture, "live"), null, tick);

    private static PixelScene BuildRaw(string stateJson, string? liveJson, PixelScene? previous = null, int tick = 0) =>
        PixelScene.Build(
            Spec(),
            DshJson.Parse(stateJson)!.AsObject,
            liveJson is null ? null : DshJson.Parse(liveJson)!.AsObject,
            previous,
            tick);

    private static PixelCell? Cell(PixelScene scene, string botId) => scene.Bot(botId)?.Cell;

    private static string DescribeRooms(PixelScene scene)
    {
        var rooms = scene.Rooms.Select(room => PixelJson.Obj(
            PixelJson.Pair("roomId", PixelJson.Str(room.RoomId)),
            PixelJson.Pair("floorId", PixelJson.Str(room.FloorId)),
            PixelJson.Pair("name", room.Name is null ? DshJsonNull.Instance : PixelJson.Str(room.Name)),
            PixelJson.Pair("members", PixelJson.Arr(room.Members.Select(id => (DshJsonValue)PixelJson.Str(id)).ToArray())),
            PixelJson.Pair("idlePaused", new DshJsonBool(room.IdlePaused))));
        return DshJson.Encode(PixelJson.Arr(rooms.ToArray()));
    }

    private static PixelSceneBot Bot(PixelScene scene, string botId) => Assert.IsType<PixelSceneBot>(scene.Bot(botId));
    /// <summary>把规格的全部规则摊平、按 transform 改写后装回只有一个分区的规格文本（加载器不依赖分区名）。</summary>
    private static string MutateSpec(Func<List<DshJsonObject>, IEnumerable<DshJsonObject>> transform)
    {
        var root = DshJson.Parse(TestFixtures.LoadText("pixel-office/scene-spec.json"))!.AsObject!;
        var rules = root.GetObject("partitions")!.Entries
            .SelectMany(partition => partition.Value.AsObject!.GetArray("rules")!)
            .Select(rule => rule.AsObject!)
            .ToList();
        var partition = new DshJsonObject(new[]
        {
            PixelJson.Pair("rules", new DshJsonArray(transform(rules).ToList())),
        });
        var rebuilt = new DshJsonObject(new[]
        {
            PixelJson.Pair("partitions", new DshJsonObject(new[] { PixelJson.Pair("all", partition) })),
        });
        return DshJson.Encode(rebuilt);
    }

    /// <summary>把某条规则的一个参数改成给定 JSON 取值。</summary>
    private static PixelSceneSpec SpecWith(string ruleId, string param, string rawValue) =>
        PixelSceneSpec.Load(MutateSpec(rules => rules.Select(rule => rule.GetString("id") == ruleId ? WithParam(rule, param, rawValue) : rule)));

    private static DshJsonObject WithParam(DshJsonObject rule, string param, string rawValue)
    {
        var parameters = rule.GetObject("params")!;
        var updated = new DshJsonObject(parameters.Entries.Select(pair => pair.Key == param
            ? new KeyValuePair<string, DshJsonValue>(param, DshJson.Parse(rawValue)!)
            : pair));
        return new DshJsonObject(rule.Entries.Select(kv => kv.Key == "params"
            ? new KeyValuePair<string, DshJsonValue>("params", updated)
            : kv));
    }

    [Fact]
    public void PixelScene_HomeResolution_MatchesGoldenSnapshot()
    {
        var scene = Build("home-resolution");
        using (I18n.WithLang(Lang.Zh))
        {
            var actual = PixelJson.Obj(
                PixelJson.Pair("floors", PixelJson.Arr(scene.Floors.Select(floor => PixelJson.Obj(
                    PixelJson.Pair("floorId", PixelJson.Str(floor.FloorId)),
                    PixelJson.Pair("index", PixelJson.Num(floor.Index)),
                    PixelJson.Pair("name", PixelJson.Str(scene.FloorName(floor))))).ToArray())),
                PixelJson.Pair("homes", PixelJson.Arr(scene.Homes.Select(home => PixelJson.Obj(
                    PixelJson.Pair("appliedStep", PixelJson.Num(home.AppliedStep)),
                    PixelJson.Pair("botId", PixelJson.Str(home.BotId)),
                    PixelJson.Pair("floorId", PixelJson.Str(home.FloorId)),
                    PixelJson.Pair("roomId", home.RoomId is null ? DshJsonNull.Instance : PixelJson.Str(home.RoomId)))).ToArray())));
            Assert.Equal(Expected("home-resolution"), actual);
        }
        // 家与场景记录一致：homeRoomId 取自家的房间，首帧落在当前所在房间的目标格
        var e = Bot(scene, "session-bot-e");
        Assert.Equal(("session-room-3", "session-room-3", "sec-alpha"), (e.HomeRoomId, e.CurrentRoomId, e.FloorId));
        Assert.Equal(["session-room-3"], e.MemberRoomIds);
        Assert.Equal(new PixelCell(13, 2), e.Cell);
        var d = Bot(scene, "session-bot-d");
        Assert.Equal((null, "open-floor", 3), (d.HomeRoomId, d.FloorId, scene.Homes.First(h => h.BotId == "session-bot-d").AppliedStep));
        Assert.Equal(new PixelCell(1, 1), d.Cell);
        var main = Bot(scene, "session-bot-main");
        Assert.Equal(("session-room-1", "session-room-1", 2), (main.HomeRoomId, main.CurrentRoomId, scene.Homes.First(h => h.BotId == "session-bot-main").AppliedStep));
        Assert.Equal(new PixelCell(3, 7), main.Cell);
    }

    [Fact]
    public void PixelScene_SimplePacking_MatchesGoldenSnapshot()
    {
        var layout = Build("simple-packing").Layouts["sec-alpha"];
        Assert.Equal(Expected("simple-packing"), PixelLayoutJson.Encode(layout));
        // 可走性（layout-walkable）：内部格、门格与走廊格可走，外墙不可走
        Assert.True(layout.IsWalkable(3, 2));
        Assert.True(layout.IsWalkable(4, 7));
        Assert.True(layout.IsWalkable(0, 0));
        Assert.True(layout.IsWalkable(8, 3));
        Assert.True(layout.IsWalkable(7, 8));
        Assert.False(layout.IsWalkable(1, 0));
        Assert.False(layout.IsWalkable(7, 7));
        Assert.False(layout.IsWalkable(16, 0));
        Assert.Equal(PixelCellKind.Void, layout.CellKind(-1, 0));
        Assert.Equal(PixelCellKind.Door, layout.CellKind(4, 7));
        Assert.Equal(PixelCellKind.Corridor, layout.CellKind(0, 8));
        Assert.Equal(PixelCellKind.Floor, layout.CellKind(6, 6));
        // 家具只作装饰：每个工位一张桌，显示器在工位右侧一格
        Assert.Equal(
            new[] { ("Desk", 3, 2), ("Monitor", 4, 2), ("Desk", 5, 2), ("Monitor", 6, 2), ("Desk", 11, 2), ("Monitor", 12, 2) },
            layout.Furniture.Select(item => (item.Kind.ToString(), item.X, item.Y)).ToArray());
        Assert.Null(layout.OpenArea);
        Assert.Equal(new PixelSeat("session-bot-2", 5, 2), layout.SeatOf("session-room-a", "session-bot-2"));
        Assert.Null(layout.SeatOf("session-room-a", "session-bot-3"));
        Assert.Null(layout.SeatOf("no-such-room", "session-bot-1"));
    }

    [Fact]
    public void PixelScene_OverTwelveRooms_WrapsIntoRowsWithoutPagination()
    {
        var layout = Build("over-12-rooms").Layouts["sec-alpha"];
        var roomCount = layout.Rooms.Count;
        var corridorRowCount = layout.CorridorRows.Count;
        var columnCount = layout.CorridorColumns.Count;
        Assert.Equal(13, roomCount);
        // 行宽 48：房间左边界等于 1 加已用宽度，放第 6 间前 1 加 40 加 1 加 7 等于 49 超出 48，所以一行放 5 间
        // （左边界 1、9、17、25、33），13 间分成 5、5、3 三行
        Assert.Equal((40, 27), (layout.Width, layout.Height));
        Assert.Equal(3, corridorRowCount);
        // 左走廊列 1 条加每行 4 条行内走廊列，共 3 行
        Assert.Equal(11, columnCount);
        Assert.Equal((0, 1), (layout.Rooms[0].Y, layout.Rooms[0].X));
        Assert.Equal((0, 33), (layout.Rooms[4].Y, layout.Rooms[4].X));
        Assert.Equal((9, 1), (layout.Rooms[5].Y, layout.Rooms[5].X));
        Assert.Equal((9, 33), (layout.Rooms[9].Y, layout.Rooms[9].X));
        Assert.Equal((18, 1), (layout.Rooms[10].Y, layout.Rooms[10].X));
        Assert.Equal((18, 17), (layout.Rooms[12].Y, layout.Rooms[12].X));
        Assert.Equal(new PixelCorridorColumn(0, 0, 26), layout.CorridorColumns[0]);
        Assert.Equal(new PixelCorridorColumn(8, 0, 7), layout.CorridorColumns[1]);
        Assert.Equal(new PixelCorridorColumn(8, 9, 16), layout.CorridorColumns[5]);
        Assert.Equal(new PixelCorridorColumn(8, 18, 25), layout.CorridorColumns[9]);
        Assert.Equal(new PixelCorridorRow(0, 39, 8), layout.CorridorRows[0]);
        Assert.Equal(new PixelCorridorRow(0, 39, 17), layout.CorridorRows[1]);
        Assert.Equal(new PixelCorridorRow(0, 23, 26), layout.CorridorRows[2]);
    }

    [Fact]
    public void PixelScene_RoomsAreProcessedByRoomIdNotArrayOrder_AndMembersAreDeduplicated()
    {
        var state = FixtureValue("over-12-rooms", "state");
        var rooms = state.GetArray("rooms")!;
        var reversed = new DshJsonObject(state.Entries.Select(kv => kv.Key == "rooms"
            ? new KeyValuePair<string, DshJsonValue>("rooms", new DshJsonArray(rooms.Reverse().ToList()))
            : kv));
        var scene = PixelScene.Build(Spec(), reversed, FixtureValue("over-12-rooms", "live"), null, 0);
        Assert.Equal(
            PixelLayoutJson.Encode(Build("over-12-rooms").Layouts["sec-alpha"]),
            PixelLayoutJson.Encode(scene.Layouts["sec-alpha"]));
        Assert.Equal("session-room-01", scene.Layouts["sec-alpha"].Rooms[0].RoomId);

        // 成员重复时按去重后的成员数定房间尺寸，工位按 botId 码点升序分配
        var duplicated = DshJson.Parse("""{"revision":1,"bots":[{"id":"b1"},{"id":"b2"}],"rooms":[{"id":"r","members":["b2","b1","b2","b1"]}]}""")!.AsObject;
        var small = PixelScene.Build(Spec(), duplicated, null, null, 0);
        var room = Assert.Single(small.Rooms);
        Assert.Equal(["b1", "b2"], room.Members);
        Assert.Equal((7, 8), (small.Layouts["open-floor"].Rooms[0].Width, small.Layouts["open-floor"].Rooms[0].Height));
        Assert.Equal(new PixelCell(3, 2), Cell(small, "b1"));
        Assert.Equal(new PixelCell(5, 2), Cell(small, "b2"));
        // 成员数 3 时工位行数上取整为 2：内部高 11，包围盒高 13
        var three = DshJson.Parse("""{"revision":1,"bots":[{"id":"b1"},{"id":"b2"},{"id":"b3"}],"rooms":[{"id":"r","members":["b3","b2","b1"]}]}""")!.AsObject;
        var twoRows = PixelScene.Build(Spec(), three, null, null, 0).Layouts["open-floor"].Rooms[0];
        Assert.Equal((7, 13), (twoRows.Width, twoRows.Height));
        Assert.Equal((5, 11), (twoRows.Interior.Width, twoRows.Interior.Height));
        Assert.Equal(new PixelSeat("b3", 3, 7), twoRows.Seats[2]);
    }

    [Fact]
    public void PixelScene_SpecParamsAreReadNotHardcoded()
    {
        var state = FixtureValue("simple-packing", "state");
        var live = FixtureValue("simple-packing", "live");
        PixelRoomBox FirstBox(PixelSceneSpec spec) => PixelScene.Build(spec, state, live, null, 0).Layouts["sec-alpha"].Rooms[0];

        var wide = FirstBox(SpecWith("layout-room-size", "seatColumns", "4"));
        Assert.Equal((9, 11), (wide.Interior.Width, wide.Width));
        Assert.Equal(new PixelCell(6, 7), wide.Door);
        var tall = FirstBox(SpecWith("layout-room-size", "seatRowStride", "7"));
        Assert.Equal((7, 10), (tall.Width, tall.Height));
        Assert.Equal(11, PixelScene.Build(SpecWith("layout-room-size", "seatRowStride", "7"), state, live, null, 0).Layouts["sec-alpha"].Height);
        var thinWall = FirstBox(SpecWith("layout-room-size", "wallThickness", "2"));
        Assert.Equal((9, 10), (thinWall.Width, thinWall.Height));
        Assert.Equal((3, 2), (thinWall.Interior.X, thinWall.Interior.Y));
        Assert.Equal(new PixelCell(5, 9), thinWall.Door);
        Assert.Equal(new PixelCell(4, 3), thinWall.Seats[0] is { } seat ? new PixelCell(seat.X, seat.Y) : null);
        var narrowRow = PixelScene.Build(SpecWith("layout-row-packing", "rowWidth", "16"), state, live, null, 0).Layouts["sec-alpha"];
        Assert.Equal((9, 1), (narrowRow.Rooms[1].Y, narrowRow.Rooms[1].X));
        Assert.Equal((8, 18), (narrowRow.Width, narrowRow.Height));
        var offset = PixelScene.Build(SpecWith("layout-row-top", "firstRowTop", "3"), state, live, null, 0).Layouts["sec-alpha"];
        Assert.Equal(3, offset.Rooms[0].Y);
        // 楼层高只累加各行行高与走廊宽，首行顶边不参与（规格登记的取值为 0）
        Assert.Equal(9, offset.Height);

        // 规格把取值改成实现没跟上的写法、或缺参数缺规则时直接失败，不退回内置默认值
        Assert.Throws<PixelSceneSpecException>(() => PixelLayoutRules.Read(SpecWith("layout-door", "wall", "\"top\"")));
        Assert.Throws<PixelSceneSpecException>(() => PixelLayoutRules.Read(SpecWith("layout-room-order", "order", "\"array-order\"")));
        Assert.Throws<PixelSceneSpecException>(() => PixelLayoutRules.Read(SpecWith("layout-visitor-seats", "overflow", "\"drop\"")));
        Assert.Throws<PixelSceneSpecException>(() => PixelScene.Build(SpecWith("layout-row-packing", "corridorWidth", "2"), state, live, null, 0));
        Assert.Throws<PixelSceneSpecException>(() => PixelSceneSpec.Load(MutateSpec(rules => rules.Where(rule => rule.GetString("id") != "layout-row-packing"))).Int("layout-row-packing", "rowWidth"));
        Assert.Throws<PixelSceneSpecException>(() => PixelLayoutRules.Read(SpecWith("layout-room-size", "seatColumns", "\"two\"")));
    }

    [Fact]
    public void PixelSceneSpec_LoadRejectsNonObjectEmptyAndDuplicateRuleIds()
    {
        Assert.Throws<PixelSceneSpecException>(() => PixelSceneSpec.Load("[]"));
        Assert.Throws<PixelSceneSpecException>(() => PixelSceneSpec.Load("{}"));
        Assert.Throws<PixelSceneSpecException>(() => PixelSceneSpec.Load("not json"));
        Assert.Throws<PixelSceneSpecException>(() => PixelSceneSpec.Load(MutateSpec(rules => rules.Concat(rules.Take(1)))));
        var spec = Spec();
        var ruleCount = spec.RuleIds.Count;
        Assert.Equal(84, ruleCount);
        Assert.True(spec.Has("model-home-resolution"));
        Assert.False(spec.Has("no-such-rule"));
        Assert.Equal(["error", "offline", "paused", "waiting", "working", "done", "idle"], spec.List("states-priority", "priority"));
        Assert.Equal("open-floor", spec.String("model-floors-from-sections", "openFloorId"));
        Assert.Equal("12", spec.Raw("scale-overview-scroll-threshold", "overviewScrollThreshold")!.AsNumberRaw);
        spec.Require("scale-no-pagination", "pagination", "none");
        Assert.Throws<PixelSceneSpecException>(() => spec.Require("scale-no-pagination", "pagination", "pages"));
        Assert.Throws<PixelSceneSpecException>(() => spec.String("model-tick", "initialTick"));
        Assert.Equal(1, spec.Int("model-tick", "step"));
    }

    [Fact]
    public void PixelScene_StatusesFollowPriorityAndSourceRules()
    {
        const string state = """
            {"revision":1,"mainBotIds":[],
             "bots":[
              {"id":"err","name":"E","sessionId":"err","blocked":{"x":1}},
              {"id":"off","name":"O","sessionId":"off","sessionMissing":true},
              {"id":"pause","name":"P","sessionId":"pause"},
              {"id":"inbox-wait","name":"I","sessionId":"inbox-wait"},
              {"id":"appr-wait","name":"A","sessionId":"appr-wait"},
              {"id":"appr-gated","name":"G","sessionId":"appr-gated"},
              {"id":"reviewing","name":"V","sessionId":"reviewing"},
              {"id":"unanswerable","name":"U","sessionId":"unanswerable"},
              {"id":"learn","name":"L","sessionId":"learn"},
              {"id":"work","name":"W","sessionId":"work"},
              {"id":"room-work","name":"R","sessionId":"room-work"},
              {"id":"idle","name":"D","sessionId":"idle"},
              {"id":"done-now","name":"N","sessionId":"done-now"},
              {"id":"busy-err","name":"B","sessionId":"busy-err","blocked":{"y":2}},
              {"id":"fail","name":"F","sessionId":"fail","failures":{"k":{}}}],
             "rooms":[{"id":"room-1","name":"房间","members":["err","off","pause","inbox-wait","appr-wait","appr-gated","reviewing","unanswerable","learn","work","room-work","idle","done-now","busy-err","fail"],"sectionId":"sec-1"}],
             "sections":[{"id":"sec-1","name":"一层"}]}
            """;
        const string work = """
            "work":{"paused":[{"to":"pause"}],
              "approvals":[{"id":"ap1","botId":"appr-wait"},{"id":"ap2","botId":"appr-gated"},{"id":"ap3","botId":"reviewing","review":{"status":"reviewing"}},{"id":"ap4","botId":"unanswerable","answerable":false},{"id":"ap5","botId":"busy-err"}],
              "bots":{"work":{"roomId":"room-1"}},
              "rooms":{"room-1":[{"botId":"room-work","speaking":true}]},
              "delegations":{"room-1":[{"id":"d1","botId":"done-now","status":"done","startedAt":5}]}}
            """;
        var scene = BuildRaw(state, "{" + work + ",\"learning\":{\"learn\":[{\"id\":\"l1\"}]}}");
        PixelBotStatus Status(string botId) => Bot(scene, botId).Status;
        Assert.Equal(PixelBotStatus.Error, Status("err"));
        Assert.Equal(PixelBotStatus.Offline, Status("off"));
        Assert.Equal(PixelBotStatus.Paused, Status("pause"));
        Assert.Equal(PixelBotStatus.Waiting, Status("appr-wait"));
        Assert.Equal(PixelBotStatus.Waiting, Status("learn"));
        Assert.Equal(PixelBotStatus.Working, Status("work"));
        Assert.Equal(PixelBotStatus.Working, Status("room-work"));
        Assert.True(Bot(scene, "room-work").Speaking);
        Assert.False(Bot(scene, "work").Speaking);
        Assert.Equal(PixelBotStatus.Idle, Status("idle"));
        Assert.Equal(PixelBotStatus.Done, Status("done-now"));
        Assert.Equal(PixelBotStatus.Error, Status("busy-err"));
        Assert.Equal(PixelBotStatus.Error, Status("fail"));
        // inbox 缺失时审批仍是等待来源；reviewing 与不可作答的审批不计
        Assert.Equal(PixelBotStatus.Idle, Status("inbox-wait"));
        Assert.Equal(PixelBotStatus.Idle, Status("reviewing"));
        Assert.Equal(PixelBotStatus.Idle, Status("unanswerable"));

        var withInbox = BuildRaw(state, "{" + work + ",\"inbox\":{\"count\":1,\"items\":[{\"id\":\"q1\",\"kind\":\"question\",\"botId\":\"inbox-wait\"}]}}");
        Assert.Equal(PixelBotStatus.Waiting, Bot(withInbox, "inbox-wait").Status);
        Assert.Equal(PixelBotStatus.Idle, Bot(withInbox, "appr-wait").Status);
        Assert.Equal(PixelBotStatus.Idle, Bot(withInbox, "appr-gated").Status);

        // 房间 idlePaused 让房间里的成员暂停
        var pausedRoom = BuildRaw(state.Replace("\"sectionId\":\"sec-1\"}", "\"sectionId\":\"sec-1\",\"idlePaused\":true}", StringComparison.Ordinal), "{\"work\":{}}");
        Assert.Equal(PixelBotStatus.Paused, Bot(pausedRoom, "idle").Status);
        Assert.Equal(PixelBotStatus.Error, Bot(pausedRoom, "err").Status);
    }

    [Fact]
    public void PixelScene_WaitingSourcesCoverRequestsQuestionsViewsAndHolds()
    {
        const string state = """
            {"revision":1,"bots":[
              {"id":"a","sessionId":"s-a","parts":["p-a"]},{"id":"b","sessionId":"s-b"},{"id":"c","sessionId":"s-c"},
              {"id":"d","sessionId":"s-d"},{"id":"e","sessionId":"s-e"},{"id":"f","sessionId":"s-f"},{"id":"g","sessionId":"s-g"},
              {"id":"settled","sessionId":"s-settled"},{"id":"other","sessionId":"s-other"}]}
            """;
        const string live = """
            {"work":{"approvals":[]},
             "secretRequests":{"a":[{"id":"k1","status":"pending"}],"settled":[{"id":"k2","status":"granted"}]},
             "connectorRequests":{"b":[{"id":"c1"}]},
             "mailRequests":{"c":[{"id":"m1","status":"pending"}]},
             "learning":{"d":[{"id":"l1"}]},
             "browserHolds":{"e":{"callId":"call-1"},"f":{"callId":""}},
             "questions":{"p-a":{"id":"q1"},"s-nobody":{"id":"q2"}},
             "views":{"s-g":{"id":"v1"}},
             "userQuestions":[{"sessionId":"s-b","id":"u1"}]}
            """;
        var scene = BuildRaw(state, live);
        PixelBotStatus Status(string botId) => Bot(scene, botId).Status;
        Assert.Equal(PixelBotStatus.Waiting, Status("a"));
        Assert.Equal(PixelBotStatus.Waiting, Status("b"));
        Assert.Equal(PixelBotStatus.Waiting, Status("c"));
        Assert.Equal(PixelBotStatus.Waiting, Status("d"));
        Assert.Equal(PixelBotStatus.Waiting, Status("e"));
        // browserHolds 存在但 callId 为空不算
        Assert.Equal(PixelBotStatus.Idle, Status("f"));
        Assert.Equal(PixelBotStatus.Waiting, Status("g"));
        Assert.Equal(PixelBotStatus.Idle, Status("settled"));
        Assert.Equal(PixelBotStatus.Idle, Status("other"));
    }

    [Fact]
    public void PixelScene_DoneStatusLastsDoneTicks_FromFirstObservation_AndCarriesDoneSeen()
    {
        const string state = """{"revision":1,"bots":[{"id":"n","sessionId":"n"}],"rooms":[{"id":"n-room","members":["n"]}]}""";
        const string done = """{"work":{"delegations":{"n-room":[{"id":"d1","botId":"n","status":"done","startedAt":5}]}}}""";
        var scene = BuildRaw(state, done, null, 0);
        Assert.Equal(PixelBotStatus.Done, Bot(scene, "n").Status);
        Assert.Equal(new Dictionary<string, int> { ["d1"] = 0 }, Bot(scene, "n").DoneSeen);
        for (var tick = 1; tick < 4; tick++)
        {
            scene = BuildRaw(state, done, scene, tick);
            Assert.Equal(PixelBotStatus.Done, Bot(scene, "n").Status);
            Assert.Equal(new Dictionary<string, int> { ["d1"] = 0 }, Bot(scene, "n").DoneSeen);
        }
        scene = BuildRaw(state, done, scene, 4);
        Assert.Equal(PixelBotStatus.Idle, Bot(scene, "n").Status);
        Assert.Equal(new Dictionary<string, int> { ["d1"] = 0 }, Bot(scene, "n").DoneSeen);

        // 首次观察到 done 的 tick 起算，不回头补算
        var late = BuildRaw(state, done, BuildRaw(state, """{"work":{"delegations":{}}}""", null, 10), 11);
        Assert.Equal(new Dictionary<string, int> { ["d1"] = 11 }, Bot(late, "n").DoneSeen);
        Assert.Equal(PixelBotStatus.Done, Bot(late, "n").Status);

        // 委派不再是 done 时从 doneSeen 清掉，仍活动的委派让状态落到工作中
        var running = BuildRaw(state, """{"work":{"delegations":{"n-room":[{"id":"d1","botId":"n","status":"running","startedAt":5}]}}}""", scene, 5);
        Assert.Empty(Bot(running, "n").DoneSeen);
        Assert.Equal(PixelBotStatus.Working, Bot(running, "n").Status);
        // 没有委派后回到空闲
        Assert.Equal(PixelBotStatus.Idle, Bot(BuildRaw(state, """{"work":{"delegations":{"n-room":[{"id":"d1","botId":"n","status":"stopped"}]}}}""", running, 6), "n").Status);
    }

    [Fact]
    public void PixelScene_CurrentRoomPrefersWorkRoomThenDelegationThenHome()
    {
        const string state = """
            {"revision":1,"bots":[
              {"id":"home","sessionId":"home"},{"id":"del","sessionId":"del"},{"id":"tie","sessionId":"tie"},
              {"id":"ended","sessionId":"ended"},{"id":"visitor","sessionId":"visitor"}],
             "rooms":[{"id":"room-1","members":["home","del","tie","ended"]},{"id":"room-2","members":[]}],
             "sections":[]}
            """;
        const string live = """
            {"work":{"bots":{"home":{"roomId":"room-2"}},
              "delegations":{
                "room-1":[{"id":"dA","botId":"del","status":"running","startedAt":100},{"id":"dT","botId":"tie","status":"running","startedAt":100}],
                "room-2":[{"id":"dB","botId":"del","status":"running","startedAt":200},{"id":"dT2","botId":"tie","status":"running","startedAt":100},{"id":"dE","botId":"ended","status":"failed","startedAt":300}]}}}
            """;
        var scene = BuildRaw(state, live);
        Assert.Equal(("room-1", "room-2"), (Bot(scene, "home").HomeRoomId, Bot(scene, "home").CurrentRoomId));
        Assert.Equal("room-2", Bot(scene, "del").CurrentRoomId);
        // startedAt 并列时取 roomId 码点最小的房间
        Assert.Equal("room-1", Bot(scene, "tie").CurrentRoomId);
        // 终态委派不算活动委派，落回家
        Assert.Equal(("room-1", "room-1"), (Bot(scene, "ended").HomeRoomId, Bot(scene, "ended").CurrentRoomId));
        Assert.Null(Bot(scene, "visitor").CurrentRoomId);
        // room-1 有 4 名成员（两排工位，包围盒高 13），room-2 无成员（包围盒高 8），行高取 13
        var room1 = scene.Layouts["open-floor"].Rooms[0];
        var room2 = scene.Layouts["open-floor"].Rooms[1];
        Assert.Equal((1, 13), (room1.X, room1.Height));
        Assert.Equal((9, 13), (room2.X, room2.Height));
        // 成员工位
        Assert.Equal(new PixelCell(5, 2), Bot(scene, "ended").Cell);
        Assert.Equal(new PixelCell(5, 7), Bot(scene, "tie").Cell);
        // 访客位按 botId 码点升序占用 room-2 内部最上一行
        Assert.Equal(new PixelCell(10, 1), Bot(scene, "del").Cell);
        Assert.Equal(new PixelCell(11, 1), Bot(scene, "home").Cell);
        // 不属于任何房间的 Bot 坐在开放区；这一层同时有未归组的房间，开放区排在房间行与其走廊之后
        Assert.Equal(new PixelRect(0, 14, 5, 6), scene.Layouts["open-floor"].OpenArea);
        Assert.Equal((16, 20), (scene.Layouts["open-floor"].Width, scene.Layouts["open-floor"].Height));
        Assert.Equal(new PixelCell(1, 15), Bot(scene, "visitor").Cell);
        Assert.Equal(PixelCellKind.OpenFloor, scene.Layouts["open-floor"].CellKind(4, 19));
        Assert.Equal(PixelCellKind.Void, scene.Layouts["open-floor"].CellKind(8, 19));
    }

    [Fact]
    public void PixelScene_VisitorSeatsFillTopRowThenQueueBelowDoor()
    {
        var state = new DshJsonObject(new[]
        {
            PixelJson.Pair("revision", PixelJson.Num(1)),
            PixelJson.Pair("bots", new DshJsonArray(new[] { "v7", "v6", "v5", "v4", "v3", "v2", "v1", "m1" }.Select(id => (DshJsonValue)new DshJsonObject(new[]
            {
                PixelJson.Pair("id", PixelJson.Str(id)),
                PixelJson.Pair("sessionId", PixelJson.Str(id)),
            })).ToList())),
            PixelJson.Pair("rooms", DshJson.Parse("""[{"id":"room-2","members":["m1"]}]""")!),
            PixelJson.Pair("sections", new DshJsonArray([])),
        });
        var workBots = new DshJsonObject(new[] { "v1", "v2", "v3", "v4", "v5", "v6", "v7" }.Select(id =>
            PixelJson.Pair(id, DshJson.Parse("""{"roomId":"room-2"}""")!)));
        var scene = PixelScene.Build(Spec(), state, DshJson.Parse("{\"work\":{\"bots\":" + DshJson.Encode(workBots) + "}}")!.AsObject, null, 0);
        Assert.Equal(new PixelCell(2, 1), Bot(scene, "v1").Cell);
        Assert.Equal(new PixelCell(6, 1), Bot(scene, "v5").Cell);
        Assert.Equal(new PixelCell(4, 8), Bot(scene, "v6").Cell);
        Assert.Equal(new PixelCell(5, 8), Bot(scene, "v7").Cell);
        Assert.Equal(new PixelCell(3, 2), Bot(scene, "m1").Cell);
        Assert.Equal("open-floor", Bot(scene, "m1").FloorId);
        Assert.Equal(PixelBotStatus.Idle, Bot(scene, "m1").Status);
        var layout = scene.Layouts["open-floor"];
        Assert.Null(layout.VisitorCell("no-such-room", 0));
        Assert.Null(layout.VisitorCell("room-2", -1));
    }

    [Fact]
    public void PixelScene_OpenFloorHoldsUngroupedRoomsAndOpenAreaSeats()
    {
        var state = DshJson.Parse("""
            {"revision":1,"bots":[{"id":"u1"},{"id":"u2"},{"id":"u3"},{"id":"r1"},{"id":"r2"},{"id":"r3"},{"id":"r4"}],
             "rooms":[{"id":"room-b","members":["r3","r4"]},{"id":"room-a","members":["r1","r2"]},{"id":"room-c","members":["r1"]}]}
            """)!.AsObject;
        var scene = PixelScene.Build(Spec(), state, null, null, 0);
        var floor = Assert.Single(scene.Floors);
        Assert.Equal("open-floor", floor.FloorId);
        var layout = scene.Layouts["open-floor"];
        // 三间房（成员数 2、2、1，包围盒高都是 8）排成一行，宽 1 加 3 乘 7 加 2 乘 1 等于 24；开放区紧接在行下走廊之后，
        // 3 名开放区成员按两列排成两排工位，内部高 2 乘 5 加 1 等于 11
        Assert.Equal((24, 20), (layout.Width, layout.Height));
        Assert.Equal(new PixelRect(0, 9, 5, 11), layout.OpenArea);
        Assert.Equal(["room-a", "room-b", "room-c"], layout.Rooms.Select(room => room.RoomId));
        Assert.Equal(new PixelCorridorColumn(0, 0, 8), layout.CorridorColumns[0]);
        Assert.Equal(PixelCellKind.OpenFloor, layout.CellKind(0, 9));
        Assert.Equal(PixelCellKind.Corridor, layout.CellKind(0, 8));
        // 开放区成员 3 人：两列工位，第 3 人落到第二排
        Assert.Equal(new PixelCell(1, 10), Bot(scene, "u1").Cell);
        Assert.Equal(new PixelCell(3, 10), Bot(scene, "u2").Cell);
        Assert.Equal(new PixelCell(1, 15), Bot(scene, "u3").Cell);
        Assert.Equal(new PixelCell(3, 2), Bot(scene, "r1").Cell);
        Assert.Equal(new PixelCell(11, 2), Bot(scene, "r3").Cell);
        Assert.Null(Bot(scene, "u1").CurrentRoomId);
    }

    [Fact]
    public void PixelScene_DegradeMissingFields_HidesWithoutError()
    {
        var scene = Build("degrade-missing-fields");
        var floor = Assert.Single(scene.Floors);
        Assert.Equal("open-floor", floor.FloorId);
        var room = Assert.Single(scene.Rooms);
        Assert.Equal("open-floor", room.FloorId);
        Assert.Null(room.Name);
        Assert.Equal(new PixelCell(3, 2), Cell(scene, "session-bot-a"));
        Assert.Equal(new PixelCell(5, 2), Cell(scene, "session-bot-b"));
        Assert.True(scene.BotFacts["session-bot-a"].IsMainBot);
        Assert.False(scene.BotFacts["session-bot-b"].IsMainBot);
        Assert.Null(scene.BotFacts["session-bot-a"].Color);
        Assert.Empty(scene.BotFacts["session-bot-b"].Capabilities);
        Assert.All(scene.Bots, bot => Assert.Equal(PixelBotStatus.Idle, bot.Status));
        using (I18n.WithLang(Lang.Zh))
        {
            Assert.Equal("某个 Bot", scene.BotName("session-bot-a"));
            Assert.Equal("开放工位区", scene.FloorName(floor));
            Assert.Equal("未命名群聊", scene.RoomName(room));
        }
        using (I18n.WithLang(Lang.En))
        {
            Assert.Equal("Some Bot", scene.BotName("session-bot-b"));
            Assert.Equal("Open desks", scene.FloorName(floor));
            Assert.Equal("Untitled room", scene.RoomName(room));
        }
    }

    [Fact]
    public void PixelScene_RosterlessRoomMemberIsShownAsFallbackBot()
    {
        var scene = BuildRaw("""{"revision":1,"bots":[{"id":"known","name":"K","sessionId":"known"}],"rooms":[{"id":"r","name":"群","members":["known","ghost"]}]}""", null);
        Assert.Equal(["ghost", "known"], scene.Bots.Select(bot => bot.BotId));
        Assert.Equal(new PixelCell(3, 2), Bot(scene, "ghost").Cell);
        Assert.Equal(new PixelCell(5, 2), Bot(scene, "known").Cell);
        Assert.False(scene.BotFacts["ghost"].IsMainBot);
        using (I18n.WithLang(Lang.En))
        {
            Assert.Equal("Some Bot", scene.BotName("ghost"));
            Assert.Equal("K", scene.BotName("known"));
            Assert.Equal("群", scene.RoomName(Assert.Single(scene.Rooms)));
        }
    }

    [Fact]
    public void PixelScene_MainBotSetComesFromMainBotIds_ThenSingleValue()
    {
        var scene = Build("main-bot-outfit");
        Assert.True(scene.BotFacts["session-bot-main-1"].IsMainBot);
        Assert.True(scene.BotFacts["session-bot-main-2"].IsMainBot);
        Assert.False(scene.BotFacts["session-bot-plain"].IsMainBot);
        var atlas = PixelAtlas.Load(
            File.ReadAllBytes(Path.Combine(TestFixtures.RepoRoot, "assets", "pixel", "generated", "atlas.bin")),
            File.ReadAllText(Path.Combine(TestFixtures.RepoRoot, "assets", "pixel", "generated", "frames.json"), Encoding.UTF8));
        var main = scene.BotFacts["session-bot-main-1"];
        var plain = scene.BotFacts["session-bot-plain"];
        var mainAppearance = atlas.AppearanceFor(main.BotId, main.Role, main.Capabilities, main.IsMainBot);
        var plainAppearance = atlas.AppearanceFor(plain.BotId, plain.Role, plain.Capabilities, plain.IsMainBot);
        Assert.Equal(("main", "book"), (mainAppearance.Outfit, mainAppearance.Prop));
        Assert.Equal(("hat", (string?)null), (plainAppearance.Outfit, plainAppearance.Prop));
        // sectionId 指向不存在的分组时归入开放工位区（主 Bot 的 sectionId 上游恒缺失）
        var orphan = BuildRaw("""{"revision":1,"bots":[{"id":"p","sectionId":"gone"}],"rooms":[{"id":"r","sectionId":"gone","members":["p"]}],"sections":[]}""", null);
        Assert.Equal("open-floor", Bot(orphan, "p").FloorId);
        Assert.Equal("open-floor", Assert.Single(orphan.Rooms).FloorId);
        // 与开放工位区同名的分组不单列，其房间与 Bot 归入开放工位区
        var clash = BuildRaw("""{"revision":1,"bots":[{"id":"p","sectionId":"open-floor"}],"rooms":[{"id":"r","sectionId":"open-floor","members":["p"]}],"sections":[{"id":"open-floor","name":"S"}]}""", null);
        Assert.Equal(["open-floor"], clash.Floors.Select(floor => floor.FloorId));
        Assert.Equal("open-floor", Bot(clash, "p").FloorId);

        var single = BuildRaw("""{"revision":1,"mainBotId":"m","bots":[{"id":"m"},{"id":"p"}],"rooms":[]}""", null);
        Assert.True(single.BotFacts["m"].IsMainBot);
        Assert.False(single.BotFacts["p"].IsMainBot);
        var none = BuildRaw("""{"revision":1,"bots":[{"id":"m"}],"rooms":[]}""", null);
        Assert.False(none.BotFacts["m"].IsMainBot);
    }

    [Fact]
    public void PixelScene_FirstSceneRecordFollowsSceneBotShape()
    {
        var scene = Build("home-resolution");
        Assert.Equal(
            new[] { "session-bot-a", "session-bot-b", "session-bot-c", "session-bot-d", "session-bot-e", "session-bot-main" },
            scene.Bots.Select(bot => bot.BotId));
        Assert.Equal(scene.Bots.Select(bot => bot.BotId), scene.Homes.Select(h => h.BotId));
        foreach (var bot in scene.Bots)
        {
            Assert.Equal(0, bot.WaitTicks);
            Assert.Empty(bot.DoneSeen);
            Assert.Equal("down", bot.Facing);
            Assert.Equal(bot.Cell, bot.TargetCell);
            Assert.NotNull(bot.Cell);
            Assert.Equal(
                scene.Rooms.Where(room => room.Members.Contains(bot.BotId)).Select(room => room.RoomId),
                bot.MemberRoomIds);
        }
        Assert.Equal(0, scene.Tick);
        Assert.Equal(["sec-alpha", "sec-beta", "open-floor"], scene.Floors.Select(floor => floor.FloorId));
        Assert.Equal([0, 1, 2], scene.Floors.Select(floor => floor.Index));
    }

    [Fact]
    public void PixelScene_IsAPureFunction_OfStateLivePreviousSceneAndTick()
    {
        var state = FixtureValue("home-resolution", "state");
        var live = FixtureValue("home-resolution", "live");
        var spec = Spec();
        var first = PixelScene.Build(spec, state, live, null, 0);
        var second = PixelScene.Build(spec, state, live, null, 0);
        Assert.Equal(PixelSceneJson.EncodeBots(first), PixelSceneJson.EncodeBots(second));
        Assert.Equal(first.Floors, second.Floors);
        Assert.Equal(DescribeRooms(first), DescribeRooms(second));
        Assert.Equal(first.Homes, second.Homes);
        foreach (var bot in first.Bots)
        {
            // 记录编解码往返逐字段相同
            Assert.Equal(PixelSceneJson.EncodeBot(bot), PixelSceneJson.EncodeBot(Assert.IsType<PixelSceneBot>(PixelSceneJson.DecodeBot(PixelSceneJson.EncodeBot(bot)))));
        }

        // 对象键序不携带语义：键序打乱后场景逐项相同
        var shuffledState = new DshJsonObject(state.Entries.Reverse());
        var shuffledLive = new DshJsonObject(live.Entries.Reverse());
        var shuffled = PixelScene.Build(spec, shuffledState, shuffledLive, null, 0);
        Assert.Equal(PixelSceneJson.EncodeBots(first), PixelSceneJson.EncodeBots(shuffled));
        Assert.Equal(first.Homes, shuffled.Homes);
        Assert.Equal(PixelLayoutJson.Encode(first.Layouts["sec-alpha"]), PixelLayoutJson.Encode(shuffled.Layouts["sec-alpha"]));

        // 只给合并后的全量对象（live 传 null）时结果相同
        var merged = new DshJsonObject(state.Entries.Concat(live.Entries.Where(kv => !state.ContainsKey(kv.Key))));
        var fromMerged = PixelScene.Build(spec, merged, null, null, 0);
        Assert.Equal(PixelSceneJson.EncodeBots(first), PixelSceneJson.EncodeBots(fromMerged));
        Assert.Equal(first.Homes, fromMerged.Homes);

        // 全空输入都不抛错：只剩开放工位区一层
        var empty = PixelScene.Build(spec, null, null, null, 0);
        var onlyFloor = Assert.Single(empty.Floors);
        Assert.Equal("open-floor", onlyFloor.FloorId);
        Assert.Empty(empty.Bots);
        Assert.Equal((5, 6), (empty.Layouts["open-floor"].Width, empty.Layouts["open-floor"].Height));
        Assert.Equal(new PixelRect(0, 0, 5, 6), empty.Layouts["open-floor"].OpenArea);
        Assert.True(empty.Layouts["open-floor"].IsWalkable(0, 0));
        Assert.False(empty.Layouts["open-floor"].IsWalkable(5, 0));
        Assert.Null(empty.Layouts["open-floor"].OpenAreaSeat(-1));
        // 开放区没有成员时不生成座位
        Assert.Null(empty.Layouts["open-floor"].OpenAreaSeat(0));
        Assert.Null(Build("home-resolution").Layouts["sec-alpha"].OpenAreaSeat(0));
    }

    [Fact]
    public void PixelScene_FollowingTicksKeepHomeAndFacing_AndSitAtTheNewTargetCell()
    {
        const string state = """{"revision":1,"bots":[{"id":"a","sessionId":"a"}],"rooms":[{"id":"room-1","members":["a"]},{"id":"room-2","members":[]}]}""";
        var first = BuildRaw(state, null, null, 0);
        Assert.Equal(new PixelCell(3, 2), Bot(first, "a").Cell);
        var moved = BuildRaw(state, """{"work":{"bots":{"a":{"roomId":"room-2"}}}}""", first, 1);
        Assert.Equal(("room-1", "room-2"), (Bot(moved, "a").HomeRoomId, Bot(moved, "a").CurrentRoomId));
        // 行走由后续变更交付：这里后续 tick 直接落在目标格
        Assert.Equal(new PixelCell(10, 1), Bot(moved, "a").Cell);
        Assert.False(Bot(moved, "a").Moving);
        Assert.Equal("down", Bot(moved, "a").Facing);
        Assert.Equal(1, moved.Tick);
        Assert.Equal(first.Homes, moved.Homes);
    }

    [Fact]
    public void PixelCodepointOrder_SortsByCodePointNotUtf16CodeUnit()
    {
        var ids = new[] { "b", "\U0001F600", "a", "\uFFFD", "B", "ab" };
        Assert.Equal(
            new[] { "B", "a", "ab", "b", "\uFFFD", "\U0001F600" },
            ids.Order(PixelCodepointComparer.Instance));
        Assert.True(PixelCodepointOrder.Compare("\uFFFD", "\U0001F600") < 0);
        Assert.True(string.CompareOrdinal("\uFFFD", "\U0001F600") > 0);
        Assert.Equal(0, PixelCodepointOrder.Compare("x", "x"));
        Assert.True(PixelCodepointOrder.Compare(null, "x") < 0);
        Assert.True(PixelCodepointOrder.Compare("x", null) > 0);
        Assert.Equal("a", PixelCodepointOrder.Min(new[] { "c", "a", "b" }));
        Assert.True(PixelCodepointOrder.Contains("分析师", "分析"));
        Assert.False(PixelCodepointOrder.Contains("Analyst", "analyst"));
    }
}
