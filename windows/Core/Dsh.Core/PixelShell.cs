namespace Dsh.Core;

/// <summary>
/// 像素办公室的四级去处（specs/windows-app 的 windows-pixel-office-shell）：缩略总览、楼层视图、房间内部，
/// 以及搜索与「需要你」跳到某个 Bot 时进入的私聊（Bot 工位场景加同一块聊天面板区）。
/// </summary>
public enum PixelLevel : byte { Overview, Floor, Room, Bot }

/// <summary>当前去处；楼层、房间与 Bot 的 id 只在对应层级有值。</summary>
public sealed record PixelPlace(PixelLevel Level, string? FloorId = null, string? RoomId = null, string? BotId = null)
{
    public static readonly PixelPlace Overview = new(PixelLevel.Overview);

    /// <summary>在可见列表里定位「当前项」用的目标 id：房间内部是房间 id，私聊是 Bot id，其余层级没有。</summary>
    public string? TargetId => Level switch
    {
        PixelLevel.Room => RoomId,
        PixelLevel.Bot => BotId,
        _ => null,
    };
}

/// <summary>列表条目是房间还是 Bot。</summary>
public enum PixelItemKind : byte { Room, Bot }

/// <summary>可见列表（prev-chat / next-chat、总览房间列表与楼层房间条共用）里的一项。</summary>
public sealed record PixelListItem(
    PixelItemKind Kind, string Id, string Name, string Detail, bool NeedsYou, bool Unread);

/// <summary>搜索结果里的一项：名称命中或预览摘要、角色命中。</summary>
public sealed record PixelSearchItem(PixelItemKind Kind, string Id, string Name, string Detail);

/// <summary>成员列表面板里的一行：名称、角色、状态与主 Bot 标记；访客是不属于这间房但当前在这间房里的 Bot。</summary>
public sealed record PixelMemberRow(
    string BotId, string Name, string? Role, PixelBotStatus Status, bool IsMainBot, bool IsVisitor);

/// <summary>
/// 像素办公室的导航与列表逻辑（specs/windows-app 的 windows-pixel-office-shell 与 windows-pixel-office-command-map）：
/// 三级去处加 Bot 私聊、逐级返回、房间列表与成员列表的开合、「需要你」汇总、搜索与可见列表里的切换。
/// 只保存去处与开合状态，数据一律从传入的场景读取。
/// </summary>
public sealed class PixelShell
{
    public PixelPlace Place { get; private set; } = PixelPlace.Overview;

    /// <summary>「需要你」汇总是否展开（展开时盖在当前去处之上）。</summary>
    public bool NeedsYouOpen { get; private set; }

    /// <summary>缩略总览左侧的楼层与房间列表是否展开（toggle-sidebar）。</summary>
    public bool RoomListOpen { get; private set; } = true;

    /// <summary>房间内部与私聊的成员列表面板是否展开（toggle-inspector）。</summary>
    public bool MemberListOpen { get; private set; } = true;

    private bool Move(PixelPlace place)
    {
        NeedsYouOpen = false;
        if (place == Place) return false;
        Place = place;
        return true;
    }

    public bool ShowOverview() => Move(PixelPlace.Overview);

    public bool ShowFloor(string? floorId) =>
        floorId is not null && Move(new PixelPlace(PixelLevel.Floor, floorId));

    public bool ShowRoom(string? roomId) =>
        roomId is not null && Move(new PixelPlace(PixelLevel.Room, RoomId: roomId));

    public bool ShowBot(string? botId) =>
        botId is not null && Move(new PixelPlace(PixelLevel.Bot, BotId: botId));

    /// <summary>进入一个聊天目标：房间进房间内部，Bot 进私聊；场景里没有这个目标时不动。</summary>
    public bool OpenTarget(PixelScene scene, string? targetId)
    {
        if (targetId is null) return false;
        if (scene.Room(targetId) is not null) return ShowRoom(targetId);
        return scene.Bot(targetId) is not null && ShowBot(targetId);
    }

    public bool ShowNeedsYou()
    {
        if (NeedsYouOpen) return false;
        NeedsYouOpen = true;
        return true;
    }

    public bool ToggleRoomList()
    {
        RoomListOpen = !RoomListOpen;
        return true;
    }

    public bool ToggleMemberList()
    {
        MemberListOpen = !MemberListOpen;
        return true;
    }

    /// <summary>
    /// dismiss（Esc）：「需要你」汇总 → 成员列表面板 → 房间内部回所在楼层 → 私聊回 Bot 所在楼层 → 楼层回总览。
    /// 没有可返回的上一级时返回 false。
    /// </summary>
    public bool Back(PixelScene scene)
    {
        if (NeedsYouOpen)
        {
            NeedsYouOpen = false;
            return true;
        }
        if (Place.Level is PixelLevel.Room or PixelLevel.Bot)
        {
            if (MemberListOpen)
            {
                MemberListOpen = false;
                return true;
            }
            var floorId = Place.Level == PixelLevel.Room
                ? scene.Room(Place.RoomId ?? "")?.FloorId
                : scene.Bot(Place.BotId ?? "")?.FloorId;
            if (floorId is not null) return ShowFloor(floorId);
            return ShowOverview();
        }
        if (Place.Level == PixelLevel.Floor) return ShowOverview();
        return false;
    }

    /// <summary>
    /// 场景更新后校正当前去处：所在房间、Bot 或楼层已经不存在时回到总览，房间换了楼层时跟上。
    /// 去处有变化时返回 true。
    /// </summary>
    public bool Reconcile(PixelScene scene)
    {
        if (Place.Level == PixelLevel.Floor)
        {
            return scene.Floor(Place.FloorId ?? "") is null && ShowOverview();
        }
        if (Place.Level == PixelLevel.Room)
        {
            if (scene.Room(Place.RoomId ?? "") is not { } room) return ShowOverview();
            if (room.FloorId == Place.FloorId) return false;
            Place = Place with { FloorId = room.FloorId };
            return true;
        }
        if (Place.Level == PixelLevel.Bot)
        {
            return scene.Bot(Place.BotId ?? "") is null && ShowOverview();
        }
        return false;
    }

    /// <summary>当前去处的名称（标题栏当前聊天处显示）。</summary>
    public string Title(PixelScene scene) => NeedsYouOpen
        ? I18n.Tr("需要你", "Needs You")
        : NameOf(Place, scene);

    /// <summary>某个去处的名称。</summary>
    public static string NameOf(PixelPlace place, PixelScene scene) => place.Level switch
    {
        PixelLevel.Overview => I18n.Tr("像素办公室", "Pixel office"),
        PixelLevel.Floor => scene.Floor(place.FloorId ?? "") is { } floor ? scene.FloorName(floor) : "",
        PixelLevel.Room => scene.Room(place.RoomId ?? "") is { } room ? scene.RoomName(room) : "",
        _ => scene.BotName(place.BotId ?? ""),
    };

    /// <summary>面包屑：从总览到当前去处的每一级（最后一级是当前去处本身）。</summary>
    public IReadOnlyList<PixelPlace> Breadcrumb(PixelScene scene)
    {
        var crumbs = new List<PixelPlace> { PixelPlace.Overview };
        string? floorId = Place.Level switch
        {
            PixelLevel.Floor => Place.FloorId,
            PixelLevel.Room => scene.Room(Place.RoomId ?? "")?.FloorId,
            _ => scene.Bot(Place.BotId ?? "")?.FloorId,
        };
        if (Place.Level != PixelLevel.Overview && floorId is not null && scene.Floor(floorId) is not null)
        {
            crumbs.Add(new PixelPlace(PixelLevel.Floor, floorId));
        }
        if (Place.Level != PixelLevel.Overview && Place.Level != PixelLevel.Floor) crumbs.Add(Place);
        return crumbs;
    }

    /// <summary>
    /// 当前可见的房间与 Bot 列表（prev-chat / next-chat 在这里切换）：总览是全部房间与不属于任何房间的 Bot，
    /// 楼层是本层的房间与 Bot；房间内部与私聊在成员列表面板展开时是这间房里的 Bot（私聊取家所在的房间，
    /// 没有家时是开放工位区的 Bot），面板收起时没有可见的成员列表，回落到总览的列表。
    /// 房间按楼层顺序再按 roomId 码点升序，Bot 按 botId 码点升序排在房间之后。
    /// </summary>
    public IReadOnlyList<PixelListItem> VisibleList(
        PixelScene scene, NeedsYou.Summary? needsYou, IReadOnlySet<string> unread)
    {
        var needsYouRooms = PixelOverview.NeedsYouRoomIds(scene, needsYou);
        var needsYouBots = FlaggedBots(scene, needsYou);
        if (Place.Level is PixelLevel.Room or PixelLevel.Bot && MemberListOpen)
        {
            var roomId = Place.Level == PixelLevel.Room
                ? Place.RoomId
                : scene.Bot(Place.BotId ?? "")?.HomeRoomId;
            var rows = roomId is not null && scene.Room(roomId) is { } room
                ? MemberRows(scene, room, visitors: Place.Level == PixelLevel.Room)
                : LooseRows(scene);
            return rows.Select(row => BotItem(scene, row, needsYouBots, unread)).ToList();
        }
        IEnumerable<PixelRoom> rooms;
        Func<PixelSceneBot, bool> isLoose;
        if (Place.Level == PixelLevel.Floor && Place.FloorId is not null)
        {
            rooms = scene.Rooms.Where(room => room.FloorId == Place.FloorId);
            isLoose = bot => bot.FloorId == Place.FloorId && bot.HomeRoomId is null;
        }
        else
        {
            rooms = scene.Rooms;
            isLoose = bot => bot.HomeRoomId is null;
        }
        var items = new List<PixelListItem>();
        foreach (var room in rooms.OrderBy(room => FloorIndex(scene, room.FloorId))
                     .ThenBy(room => room.RoomId, PixelCodepointComparer.Instance))
        {
            items.Add(new PixelListItem(
                PixelItemKind.Room,
                room.RoomId,
                scene.RoomName(room),
                PixelOverview.MemberCountText(room.Members.Count),
                needsYouRooms.Contains(room.RoomId),
                unread.Contains(room.RoomId)));
        }
        foreach (var bot in scene.Bots.Where(isLoose))
        {
            items.Add(BotItem(scene, Row(scene, bot, visitor: false), needsYouBots, unread));
        }
        return items;
    }

    /// <summary>在可见列表里切到上一项或下一项并进入；列表为空时返回 false。</summary>
    public bool MoveInList(PixelScene scene, NeedsYou.Summary? needsYou, IReadOnlySet<string> unread, int delta)
    {
        var items = VisibleList(scene, needsYou, unread);
        var current = -1;
        for (var i = 0; i < items.Count; i++)
        {
            if (items[i].Id == Place.TargetId)
            {
                current = i;
                break;
            }
        }
        var next = PixelCommandMap.MoveIndex(items.Count, current, delta);
        if (next < 0) return false;
        var item = items[next];
        if (item.Kind == PixelItemKind.Room) ShowRoom(item.Id);
        else ShowBot(item.Id);
        return true;
    }

    /// <summary>
    /// 成员列表面板的内容：房间内部是成员（按工位顺序）加上当前在这间房里的访客，私聊是该 Bot 自己，
    /// 其余层级为空。
    /// </summary>
    public IReadOnlyList<PixelMemberRow> Members(PixelScene scene)
    {
        if (Place.Level == PixelLevel.Bot)
        {
            if (scene.Bot(Place.BotId ?? "") is not { } self) return [];
            return new[] { Row(scene, self, visitor: false) };
        }
        if (Place.Level != PixelLevel.Room || scene.Room(Place.RoomId ?? "") is not { } room) return [];
        return MemberRows(scene, room, visitors: true);
    }

    /// <summary>
    /// 按名称、预览摘要与角色大小写不敏感地筛选房间与 Bot（与经典界面侧栏搜索同一套匹配字段）；
    /// 房间在前、Bot 在后。查询为空时没有结果。
    /// </summary>
    public static IReadOnlyList<PixelSearchItem> Search(PixelScene scene, TeamHome.Team? team, string query)
    {
        var q = query.Trim();
        if (q.Length == 0) return [];
        var entries = new Dictionary<string, TeamHome.Entry>(StringComparer.Ordinal);
        foreach (var entry in team?.Sections.SelectMany(section => section.Entries) ?? Enumerable.Empty<TeamHome.Entry>())
        {
            entries.TryAdd(entry.Id, entry);
        }
        var items = new List<PixelSearchItem>();
        foreach (var room in scene.Rooms.OrderBy(room => FloorIndex(scene, room.FloorId))
                     .ThenBy(room => room.RoomId, PixelCodepointComparer.Instance))
        {
            var name = scene.RoomName(room);
            var preview = entries.GetValueOrDefault(room.RoomId)?.LastSummary;
            if (!Hits(q, name, preview)) continue;
            items.Add(new PixelSearchItem(
                PixelItemKind.Room, room.RoomId, name, FloorLabel(scene, room.FloorId)));
        }
        foreach (var bot in scene.Bots)
        {
            var fact = scene.BotFacts[bot.BotId];
            var name = scene.BotName(bot.BotId);
            var preview = entries.GetValueOrDefault(bot.BotId)?.LastSummary;
            if (!Hits(q, name, fact.Role, preview)) continue;
            items.Add(new PixelSearchItem(
                PixelItemKind.Bot, bot.BotId, name, fact.Role ?? I18n.Tr("Bot 私聊", "Direct Bot")));
        }
        return items;
    }

    private static bool Hits(string query, params string?[] fields) =>
        fields.Any(field => field is not null && field.Contains(query, StringComparison.OrdinalIgnoreCase));

    /// <summary>一间房里的 Bot：成员按工位顺序在前，当前在这间房里的访客按 botId 码点升序在后。</summary>
    private static List<PixelMemberRow> MemberRows(PixelScene scene, PixelRoom room, bool visitors)
    {
        var rows = new List<PixelMemberRow>();
        foreach (var botId in room.Members)
        {
            rows.Add(scene.Bot(botId) is { } member
                ? Row(scene, member, visitor: false)
                : new PixelMemberRow(botId, scene.BotName(botId), null, PixelBotStatus.Idle, false, false));
        }
        if (!visitors) return rows;
        foreach (var visitor in scene.Bots.Where(bot => bot.CurrentRoomId == room.RoomId && !room.Members.Contains(bot.BotId)))
        {
            rows.Add(Row(scene, visitor, visitor: true));
        }
        return rows;
    }

    private static List<PixelMemberRow> LooseRows(PixelScene scene) =>
        scene.Bots.Where(bot => bot.HomeRoomId is null).Select(bot => Row(scene, bot, visitor: false)).ToList();

    private static int FloorIndex(PixelScene scene, string floorId)
    {
        for (var i = 0; i < scene.Floors.Count; i++)
        {
            if (scene.Floors[i].FloorId == floorId) return i;
        }
        return int.MaxValue;
    }

    private static string FloorLabel(PixelScene scene, string floorId) =>
        scene.Floor(floorId) is { } floor ? scene.FloorName(floor) : "";

    private static HashSet<string> FlaggedBots(PixelScene scene, NeedsYou.Summary? needsYou)
    {
        var ids = new HashSet<string>(StringComparer.Ordinal);
        if (needsYou is not null)
        {
            foreach (var entry in needsYou.Sections.SelectMany(section => section.Entries))
            {
                if (scene.Bot(entry.TargetId) is not null) ids.Add(entry.TargetId);
            }
        }
        foreach (var bot in scene.Bots)
        {
            if (bot.Status == PixelBotStatus.Waiting) ids.Add(bot.BotId);
        }
        return ids;
    }

    private static PixelMemberRow Row(PixelScene scene, PixelSceneBot bot, bool visitor) =>
        new(
            bot.BotId,
            scene.BotName(bot.BotId),
            scene.BotFacts[bot.BotId].Role,
            bot.Status,
            scene.BotFacts[bot.BotId].IsMainBot,
            visitor);

    private static PixelListItem BotItem(
        PixelScene scene, PixelMemberRow row, IReadOnlySet<string> needsYouBots, IReadOnlySet<string> unread) =>
        new(
            PixelItemKind.Bot,
            row.BotId,
            row.Name,
            row.Role ?? I18n.Tr("Bot 私聊", "Direct Bot"),
            needsYouBots.Contains(row.BotId),
            unread.Contains(row.BotId));
}
