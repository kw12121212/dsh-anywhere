using Dsh.Core;
using Xunit;

namespace Dsh.Core.Tests;

/// <summary>
/// 像素办公室的导航与列表逻辑、取景换算（specs/windows-app 的 windows-pixel-office-shell 与
/// windows-pixel-office-command-map，tech/windows-client 的 pixel-bitmap-direct-render）。
/// </summary>
public sealed class PixelShellTests
{
    private const string StateJson = """
        {
          "revision": 1,
          "sections": [{"id": "sec-b", "name": "B组"}, {"id": "sec-a", "name": "A组"}],
          "bots": [
            {"id": "bot-1", "name": "甲", "role": "dev", "sectionId": "sec-b"},
            {"id": "bot-2", "name": "xiao 乙", "sectionId": "sec-b"},
            {"id": "bot-3", "name": "丙", "sectionId": "sec-a"},
            {"id": "loose", "name": "丁", "role": "qa", "sectionId": "sec-a"}
          ],
          "rooms": [
            {"id": "room-y", "name": "Xiao 群", "members": ["bot-1", "bot-2"], "sectionId": "sec-b", "preview": "发布清单"},
            {"id": "room-x", "name": "丙群", "members": ["bot-3"], "sectionId": "sec-a"}
          ],
          "mainBotId": "bot-1",
          "mainBotIds": ["bot-1"]
        }
        """;

    // bot-1 被委派到 room-x：它在 room-x 里是访客，家仍在 room-y
    private const string LiveJson = """
    {"work": {"delegations": {"room-x": [{"id": "d1", "botId": "bot-1", "status": "active", "startedAt": 5}]}}}
    """;

    private static readonly NeedsYou.Summary Summary = new(2,
    [
        new NeedsYou.Section("审批",
        [
            new NeedsYou.Entry("room-x", "丙群", "审批", "a"),
            new NeedsYou.Entry("loose", "丁", "审批", "b"),
        ]),
    ]);

    private static PixelSceneSpec Spec() => PixelSceneSpec.Load(TestFixtures.LoadText("pixel-office/scene-spec.json"));

    private static PixelScene Scene(string? live = LiveJson) =>
        PixelScene.Build(
            Spec(),
            DshJson.Parse(StateJson)!.AsObject,
            live is null ? null : DshJson.Parse(live)!.AsObject,
            null,
            0);

    private static PixelScene SceneWithout(string roomsJson, string sectionsJson, string botsJson) =>
        PixelScene.Build(
            Spec(),
            DshJson.Parse($$"""
                {"sections": {{sectionsJson}}, "bots": {{botsJson}}, "rooms": {{roomsJson}}, "mainBotIds": []}
                """)!.AsObject,
            null,
            null,
            0);

    private static readonly HashSet<string> None = [];

    private static (PixelItemKind Kind, string Id, bool NeedsYou, bool Unread)[] Shape(PixelShell shell, PixelScene scene, HashSet<string> unread) =>
        shell.VisibleList(scene, Summary, unread).Select(item => (item.Kind, item.Id, item.NeedsYou, item.Unread)).ToArray();

    [Fact]
    public void PixelShell_NavigatesLevels_AndBreadcrumbsFollow()
    {
        var scene = Scene();
        var shell = new PixelShell();
        Assert.Equal(PixelPlace.Overview, shell.Place);
        Assert.Equal(new[] { PixelPlace.Overview }, shell.Breadcrumb(scene));

        Assert.True(shell.ShowFloor("sec-b"));
        Assert.Equal(new PixelPlace(PixelLevel.Floor, "sec-b"), shell.Place);
        Assert.False(shell.ShowFloor(null));
        Assert.False(shell.ShowFloor("sec-b"));

        Assert.True(shell.ShowRoom("room-y"));
        // 房间与 Bot 的 id 只在对应层级有值，楼层由场景补上
        Assert.Equal(new PixelPlace(PixelLevel.Room, RoomId: "room-y"), shell.Place);
        Assert.Equal(
            new[] { PixelPlace.Overview, new PixelPlace(PixelLevel.Floor, "sec-b"), new PixelPlace(PixelLevel.Room, RoomId: "room-y") },
            shell.Breadcrumb(scene));
        Assert.Equal("room-y", shell.Place.TargetId);
        Assert.True(shell.Reconcile(scene));
        Assert.Equal(new PixelPlace(PixelLevel.Room, "sec-b", "room-y"), shell.Place);
        Assert.False(shell.Reconcile(scene));

        // 不属于任何房间的 Bot：面包屑经过开放工位区
        shell.ShowBot("loose");
        shell.Reconcile(scene);
        Assert.Equal(
            new[] { PixelPlace.Overview, new PixelPlace(PixelLevel.Floor, scene.OpenFloorId), new PixelPlace(PixelLevel.Bot, BotId: "loose") },
            shell.Breadcrumb(scene));
        Assert.Equal("loose", shell.Place.TargetId);

        Assert.True(shell.ShowOverview());
        Assert.Equal(PixelPlace.Overview, shell.Place);
    }

    [Fact]
    public void PixelShell_DismissGoesBackOneStepAtATime()
    {
        var scene = Scene();
        var shell = new PixelShell();
        Assert.False(shell.Back(scene));

        shell.ShowRoom("room-y");
        shell.ShowNeedsYou();
        Assert.True(shell.NeedsYouOpen);
        Assert.False(shell.ShowNeedsYou());
        Assert.True(shell.Back(scene));
        Assert.False(shell.NeedsYouOpen);
        Assert.Equal(PixelLevel.Room, shell.Place.Level);

        Assert.True(shell.Back(scene));
        Assert.False(shell.MemberListOpen);
        Assert.Equal(PixelLevel.Room, shell.Place.Level);

        Assert.True(shell.Back(scene));
        Assert.Equal(new PixelPlace(PixelLevel.Floor, "sec-b"), shell.Place);

        Assert.True(shell.Back(scene));
        Assert.Equal(PixelPlace.Overview, shell.Place);

        // 成员列表面板已收起时，私聊直接回 Bot 所在的楼层
        shell.ShowBot("loose");
        Assert.True(shell.Back(scene));
        Assert.Equal(new PixelPlace(PixelLevel.Floor, scene.OpenFloorId), shell.Place);
    }

    [Fact]
    public void PixelShell_OpenTargetEntersRoomOrBot_AndIgnoresUnknown()
    {
        var scene = Scene();
        var shell = new PixelShell();
        Assert.True(shell.OpenTarget(scene, "room-x"));
        Assert.Equal(PixelLevel.Room, shell.Place.Level);
        Assert.True(shell.OpenTarget(scene, "loose"));
        Assert.Equal(new PixelPlace(PixelLevel.Bot, BotId: "loose"), shell.Place);
        Assert.False(shell.OpenTarget(scene, "missing"));
        Assert.False(shell.OpenTarget(scene, null));
        Assert.Equal(new PixelPlace(PixelLevel.Bot, BotId: "loose"), shell.Place);
    }

    [Fact]
    public void PixelShell_ReconcileFallsBackWhenTargetDisappears()
    {
        var shell = new PixelShell();
        shell.ShowFloor("sec-a");
        Assert.False(shell.Reconcile(Scene()));
        Assert.True(shell.Reconcile(SceneWithout("[]", "[]", "[]")));
        Assert.Equal(PixelPlace.Overview, shell.Place);

        shell.ShowRoom("room-x");
        Assert.True(shell.Reconcile(Scene()));
        Assert.Equal("sec-a", shell.Place.FloorId);
        Assert.True(shell.Reconcile(SceneWithout("[]", """[{"id": "sec-a", "name": "A组"}]""", """[{"id": "bot-3"}]""")));
        Assert.Equal(PixelPlace.Overview, shell.Place);

        shell.ShowBot("loose");
        Assert.False(shell.Reconcile(Scene()));
        Assert.True(shell.Reconcile(SceneWithout(
            """[{"id": "room-x", "members": ["bot-3"]}]""",
            """[{"id": "sec-a", "name": "A组"}]""",
            """[{"id": "bot-3"}]""")));
        Assert.Equal(PixelPlace.Overview, shell.Place);
    }

    [Fact]
    public void PixelShell_VisibleListFollowsLevel()
    {
        var scene = Scene();
        var unread = new HashSet<string> { "room-y" };
        var shell = new PixelShell();
        // 总览：全部房间（按楼层顺序）在前，不属于任何房间的 Bot 在后
        Assert.Equal(
            new (PixelItemKind, string, bool, bool)[]
            {
                (PixelItemKind.Room, "room-y", false, true), (PixelItemKind.Room, "room-x", true, false), (PixelItemKind.Bot, "loose", true, false),
            },
            Shape(shell, scene, unread));
        // 楼层：本层的房间与 Bot
        shell.ShowFloor("sec-b");
        Assert.Equal(new[] { (PixelItemKind.Room, "room-y", false, true) }, Shape(shell, scene, unread));
        shell.ShowFloor(scene.OpenFloorId);
        Assert.Equal(new[] { (PixelItemKind.Bot, "loose", true, false) }, Shape(shell, scene, unread));
        // 房间内部：成员在前、访客在后
        shell.ShowRoom("room-x");
        Assert.Equal(new[] { (PixelItemKind.Bot, "bot-3", false, false), (PixelItemKind.Bot, "bot-1", false, false) }, Shape(shell, scene, unread));
        // 私聊：家的房间成员；没有家的 Bot 取开放工位区的 Bot
        shell.ShowBot("bot-1");
        Assert.Equal(new[] { (PixelItemKind.Bot, "bot-1", false, false), (PixelItemKind.Bot, "bot-2", false, false) }, Shape(shell, scene, unread));
        shell.ShowBot("loose");
        Assert.Equal(new[] { (PixelItemKind.Bot, "loose", true, false) }, Shape(shell, scene, unread));
    }

    [Fact]
    public void PixelShell_MoveInListStopsAtEnds_AndFollowsTheVisibleList()
    {
        var scene = Scene();
        var shell = new PixelShell();
        Assert.False(shell.MoveInList(SceneWithout("[]", "[]", "[]"), null, None, 1));

        // 总览：从第一项开始
        Assert.True(shell.MoveInList(scene, null, None, 1));
        Assert.Equal(new PixelPlace(PixelLevel.Room, RoomId: "room-y"), shell.Place);

        // 成员列表面板收起后没有可见的成员列表：回落到总览的列表，当前项是它所在的房间；到端点停住
        shell.ToggleMemberList();
        Assert.True(shell.MoveInList(scene, null, None, 1));
        Assert.Equal("room-x", shell.Place.RoomId);
        Assert.True(shell.MoveInList(scene, null, None, 1));
        Assert.Equal(new PixelPlace(PixelLevel.Bot, BotId: "loose"), shell.Place);
        Assert.True(shell.MoveInList(scene, null, None, 1));
        Assert.Equal("loose", shell.Place.BotId);
        Assert.True(shell.MoveInList(scene, null, None, -1));
        Assert.Equal("room-x", shell.Place.RoomId);
        Assert.True(shell.MoveInList(scene, null, None, -1));
        Assert.Equal("room-y", shell.Place.RoomId);
        Assert.True(shell.MoveInList(scene, null, None, -1));
        Assert.Equal("room-y", shell.Place.RoomId);

        // 成员列表面板展开时：房间内部的列表是这间房里的 Bot（访客也在内），进入即私聊
        shell.ShowRoom("room-x");
        shell.ToggleMemberList();
        Assert.True(shell.MoveInList(scene, null, None, 1));
        Assert.Equal(new PixelPlace(PixelLevel.Bot, BotId: "bot-3"), shell.Place);
        // 私聊的列表是家的房间成员（不含访客）：只有它自己时停在原地
        Assert.True(shell.MoveInList(scene, null, None, 1));
        Assert.Equal("bot-3", shell.Place.BotId);

        // 私聊：列表是家的房间成员，当前项是自己
        shell.ShowRoom("room-y");
        Assert.True(shell.MoveInList(scene, null, None, 1));
        Assert.Equal("bot-1", shell.Place.BotId);
        Assert.True(shell.MoveInList(scene, null, None, 1));
        Assert.Equal("bot-2", shell.Place.BotId);
        Assert.True(shell.MoveInList(scene, null, None, 1));
        Assert.Equal("bot-2", shell.Place.BotId);
        Assert.True(shell.MoveInList(scene, null, None, -1));
        Assert.Equal("bot-1", shell.Place.BotId);

        // 「需要你」展开时切换列表项会收起汇总
        shell.ShowNeedsYou();
        Assert.True(shell.MoveInList(scene, Summary, None, -1));
        Assert.False(shell.NeedsYouOpen);
    }

    [Fact]
    public void PixelShell_MemberListShowsMembersThenVisitors()
    {
        var scene = Scene();
        var shell = new PixelShell();
        Assert.Empty(shell.Members(scene));
        shell.ShowFloor("sec-b");
        Assert.Empty(shell.Members(scene));

        shell.ShowRoom("room-x");
        var rows = shell.Members(scene);
        Assert.Equal(new[] { "bot-3", "bot-1" }, rows.Select(row => row.BotId).ToArray());
        Assert.Equal(new[] { false, true }, rows.Select(row => row.IsVisitor).ToArray());

        shell.ShowRoom("room-y");
        rows = shell.Members(scene);
        Assert.Equal(new[] { "bot-1", "bot-2" }, rows.Select(row => row.BotId).ToArray());
        Assert.All(rows, row => Assert.False(row.IsVisitor));
        Assert.True(rows[0].IsMainBot);
        Assert.Equal("dev", rows[0].Role);
        Assert.Equal("xiao 乙", rows[1].Name);

        shell.ShowBot("loose");
        var self = Assert.Single(shell.Members(scene));
        Assert.Equal(("loose", "丁", "qa", false), (self.BotId, self.Name, self.Role, self.IsVisitor));
    }

    [Fact]
    public void PixelShell_SearchMatchesNamePreviewAndRole_CaseInsensitive()
    {
        var scene = Scene();
        var team = TeamHome.Assemble(DsbotModels.DecodeState(DshJson.Parse(StateJson)!)!);

        // 房间在前、Bot 在后；名称命中不区分大小写
        var byName = PixelShell.Search(scene, team, "  Xiao ");
        Assert.Equal(new[] { ("room", "room-y"), ("bot", "bot-2") }, byName.Select(item => (item.Kind.ToString().ToLowerInvariant(), item.Id)).ToArray());
        Assert.Equal("Xiao 群", byName[0].Name);
        Assert.Equal("B组", byName[0].Detail);
        // 预览摘要与角色
        Assert.Equal(new[] { "room-y" }, PixelShell.Search(scene, team, "清单").Select(item => item.Id).ToArray());
        Assert.Equal(new[] { "bot-1" }, PixelShell.Search(scene, team, "DEV").Select(item => item.Id).ToArray());
        Assert.Equal("dev", Assert.Single(PixelShell.Search(scene, team, "DEV")).Detail);
        // 空查询与没有命中
        Assert.Empty(PixelShell.Search(scene, team, "   "));
        Assert.Empty(PixelShell.Search(scene, team, "zzz"));
        // 没有团队条目时仍按名称与角色筛选，只是没有预览摘要
        Assert.Equal(new[] { "room-y", "bot-2" }, PixelShell.Search(scene, null, "xiao").Select(item => item.Id).ToArray());
        Assert.Empty(PixelShell.Search(scene, null, "清单"));
    }

    [Fact]
    public void PixelShell_ListTextIsLocalized()
    {
        var scene = Scene();
        var shell = new PixelShell();
        using (I18n.WithLang(Lang.Zh))
        {
            var items = shell.VisibleList(scene, Summary, None);
            Assert.Equal("2 位成员", items[0].Detail);
            Assert.Equal("qa", items[2].Detail);
            Assert.Equal(new PixelListItem(PixelItemKind.Bot, "loose", "丁", "qa", true, false), items[2]);
        }
        using (I18n.WithLang(Lang.En))
        {
            var items = shell.VisibleList(scene, Summary, None);
            Assert.Equal("2 members", items[0].Detail);
            // 一位成员的房间读作单数
            Assert.Equal("1 member", items[1].Detail);
            Assert.Equal("qa", items[2].Detail);
        }
        // 没有角色的 Bot 标为私聊
        var noRole = SceneWithout("[]", "[]", """[{"id": "b", "name": "无角色"}]""");
        shell.ShowOverview();
        using (I18n.WithLang(Lang.En))
        {
            Assert.Equal("Direct Bot", Assert.Single(shell.VisibleList(noRole, null, None)).Detail);
        }
    }

    [Fact]
    public void PixelOverview_CountTextUsesSingularForOneInEnglish()
    {
        using (I18n.WithLang(Lang.Zh))
        {
            Assert.Equal("1 位成员", PixelOverview.MemberCountText(1));
            Assert.Equal("3 位成员", PixelOverview.MemberCountText(3));
            Assert.Equal("1 间房", PixelOverview.RoomCountText(1));
            Assert.Equal("13 间房", PixelOverview.RoomCountText(13));
        }
        using (I18n.WithLang(Lang.En))
        {
            Assert.Equal("1 member", PixelOverview.MemberCountText(1));
            Assert.Equal("3 members", PixelOverview.MemberCountText(3));
            Assert.Equal("1 room", PixelOverview.RoomCountText(1));
            Assert.Equal("13 rooms", PixelOverview.RoomCountText(13));
        }
    }

    [Fact]
    public void PixelShell_TitleNamesTheCurrentPlace()
    {
        var scene = Scene();
        var shell = new PixelShell();
        using (I18n.WithLang(Lang.Zh))
        {
            Assert.Equal("像素办公室", shell.Title(scene));
            shell.ShowFloor("sec-b");
            Assert.Equal("B组", shell.Title(scene));
            shell.ShowRoom("room-x");
            Assert.Equal("丙群", shell.Title(scene));
            shell.ShowNeedsYou();
            Assert.Equal("需要你", shell.Title(scene));
        }
        using (I18n.WithLang(Lang.En))
        {
            Assert.Equal("Needs You", shell.Title(scene));
            shell.ShowBot("loose");
            Assert.Equal("丁", shell.Title(scene));
            shell.ShowFloor(scene.OpenFloorId);
            Assert.Equal("Open desks", shell.Title(scene));
        }
        // 进入了别的去处时「需要你」不再展开
        Assert.False(shell.NeedsYouOpen);
    }

    [Fact]
    public void PixelShell_TogglesRoomAndMemberLists()
    {
        var shell = new PixelShell();
        Assert.True(shell.RoomListOpen);
        Assert.True(shell.MemberListOpen);
        shell.ToggleRoomList();
        shell.ToggleMemberList();
        Assert.False(shell.RoomListOpen);
        Assert.False(shell.MemberListOpen);
        shell.ShowRoom("room-x");
        Assert.False(shell.RoomListOpen);
        Assert.False(shell.MemberListOpen);
    }

    [Fact]
    public void PixelView_FitScalePicksLargestIntegerThatFits()
    {
        // 144×176 的房间内部放进 700×560：3 倍是 432×528 放得下，4 倍是 576×704 放不下
        Assert.Equal(3, PixelView.FitScale(144, 176, 700, 560, 2, 6, 1));
        // 都放不下时取最小倍数，超出部分靠滚动
        Assert.Equal(2, PixelView.FitScale(288, 192, 200, 150, 2, 6, 1));
        // 高 DPI：每个 XAML 单位 2 个设备像素
        Assert.Equal(4, PixelView.FitScale(128, 128, 300, 300, 2, 6, 2));
        // 空图没有可放的内容，取最小倍数
        Assert.Equal(2, PixelView.FitScale(0, 0, 300, 300, 2, 6, 2));
        Assert.Throws<ArgumentOutOfRangeException>(() => PixelView.FitScale(1, 1, 10, 10, 0, 3, 1));
        Assert.Throws<ArgumentOutOfRangeException>(() => PixelView.FitScale(1, 1, 10, 10, 3, 2, 1));
        Assert.Throws<ArgumentOutOfRangeException>(() => PixelView.FitScale(1, 1, 10, 10, 1, 3, 0));
    }

    [Fact]
    public void PixelView_VisibleViewportSnapsToWholeScenePixels_AndClampsToImage()
    {
        // 3 倍放大、视口 640×480 设备像素：铺满需要 214×160 个场景像素；横向滚了 325 设备像素即第 108 个场景像素起
        Assert.Equal(new PixelViewport(108, 0, 214, 160), PixelView.VisibleViewport(640, 432, 325, 0, 640, 480, 3));
        // 滚到头：起点停在最后一个铺得满视口的位置
        Assert.Equal(new PixelViewport(426, 272, 214, 160), PixelView.VisibleViewport(640, 432, 99999, 99999, 640, 480, 3));
        // 图比视口小：整幅可见
        Assert.Equal(new PixelViewport(0, 0, 144, 176), PixelView.VisibleViewport(144, 176, 500, 500, 900, 900, 3));
        Assert.Throws<ArgumentOutOfRangeException>(() => PixelView.VisibleViewport(10, 10, 0, 0, 10, 10, 0));

        // 位图落点永远与设备像素网格对齐，且偏移不超过一个场景像素
        for (var offset = 0.0; offset < 1000; offset += 0.5)
        {
            var view = PixelView.VisibleViewport(640, 432, offset, 0, 640, 480, 3);
            var surface = PixelView.SurfaceOffset(view.X, offset, 3);
            Assert.InRange(surface, -2, 0);
        }
        Assert.Equal(0, PixelView.SurfaceOffset(108, 324, 3));
        Assert.Equal(-1, PixelView.SurfaceOffset(108, 325, 3));
        Assert.Equal(-2, PixelView.SurfaceOffset(108, 326.6, 3));
    }

    [Fact]
    public void PixelView_CenteredViewportKeepsFocusNearTheMiddle()
    {
        Assert.Equal(new PixelViewport(24, 16, 40, 32), PixelView.CenteredViewport(88, 64, 44, 32, 40, 32));
        Assert.Equal(new PixelViewport(48, 32, 40, 32), PixelView.CenteredViewport(88, 64, 86, 62, 40, 32));
        Assert.Equal(new PixelViewport(0, 0, 20, 10), PixelView.CenteredViewport(20, 10, 5, 5, 40, 32));
    }

    [Fact]
    public void PixelView_ZoomStepsRunFromStartToEnd()
    {
        Assert.Equal(new[] { 1, 2, 3 }, PixelView.ZoomSteps(1, 3));
        Assert.Equal(new[] { 4 }, PixelView.ZoomSteps(4, 4));
        Assert.Equal(new[] { 3 }, PixelView.ZoomSteps(5, 3));
        Assert.Throws<ArgumentOutOfRangeException>(() => PixelView.ZoomSteps(0, 3));
    }

    [Fact]
    public void PixelView_RoomAtMapsFloorCanvasPixelsToRooms()
    {
        var scene = PixelScene.Build(
            Spec(),
            DshJson.Parse(TestFixtures.LoadText("pixel-office/fixtures/simple-packing/state.json"))!.AsObject!.GetObject("value"),
            null,
            null,
            0);
        // 画布四周留白：左 1 格、上 2 格；房间包围盒含外墙与门
        Assert.Equal("session-room-a", PixelView.RoomAt(scene, "sec-alpha", 16 + 3 * 16 + 5, 32 + 2 * 16 + 5));
        Assert.Equal("session-room-b", PixelView.RoomAt(scene, "sec-alpha", 16 + 12 * 16 + 8, 32 + 7 * 16 + 8));
        // 走廊、留白与楼层范围外不是房间
        Assert.Null(PixelView.RoomAt(scene, "sec-alpha", 16 + 8 * 16 + 3, 32 + 3 * 16 + 3));
        Assert.Null(PixelView.RoomAt(scene, "sec-alpha", 16 + 0 * 16 + 3, 32 + 0 * 16 + 3));
        Assert.Null(PixelView.RoomAt(scene, "sec-alpha", 0, 0));
        Assert.Null(PixelView.RoomAt(scene, "sec-alpha", 15, 100));
        Assert.Null(PixelView.RoomAt(scene, "sec-alpha", -16, 32));
        Assert.Null(PixelView.RoomAt(scene, "sec-alpha", 10000, 100));
        Assert.Null(PixelView.RoomAt(scene, "no-such-floor", 100, 100));
    }
}
