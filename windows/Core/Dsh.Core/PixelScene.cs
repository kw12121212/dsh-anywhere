namespace Dsh.Core;

public enum PixelBotStatus { Error, Offline, Paused, Waiting, Working, Done, Idle }

public static class PixelBotStatusText
{
    /// <summary>状态的规格取值名（states-priority 与期望快照用的字符串）。</summary>
    public static string Id(PixelBotStatus status) => status switch
    {
        PixelBotStatus.Error => "error",
        PixelBotStatus.Offline => "offline",
        PixelBotStatus.Paused => "paused",
        PixelBotStatus.Waiting => "waiting",
        PixelBotStatus.Working => "working",
        PixelBotStatus.Done => "done",
        _ => "idle",
    };

    public static PixelBotStatus FromId(string? id) => id switch
    {
        "error" => PixelBotStatus.Error,
        "offline" => PixelBotStatus.Offline,
        "paused" => PixelBotStatus.Paused,
        "waiting" => PixelBotStatus.Waiting,
        "working" => PixelBotStatus.Working,
        "done" => PixelBotStatus.Done,
        _ => PixelBotStatus.Idle,
    };
}

/// <summary>
/// 房间在场景里的静态信息：成员去重后按码点升序。名称为 null 表示远端没给名称，由界面按规格兜底文案显示。
/// </summary>
public sealed record PixelRoom(string RoomId, string FloorId, string? Name, IReadOnlyList<string> Members, bool IdlePaused);

/// <summary>楼层：分组按 state.sections 数组顺序排列，开放工位区恒排最后（名称取规格登记的名称）。</summary>
public sealed record PixelFloor(string FloorId, int Index, string? Name);

/// <summary>
/// 名册事实：名称、角色、颜色与能力取自 state.bots。名册里没有的群成员只有 id，
/// 界面按 degrade-member-fallback 显示通用名称且不显示原始 session id。
/// </summary>
public sealed record PixelBotFact(
    string BotId, string? Name, string? Role, string? Color, IReadOnlyList<string> Capabilities, bool IsMainBot);

/// <summary>家的确定结果（model-home-resolution）：AppliedStep 记录命中的是三步中的哪一步。</summary>
public sealed record PixelHome(string BotId, string FloorId, string? RoomId, int AppliedStep);

/// <summary>
/// 场景中每个小人的记录（states-scene-bot-shape）：字段集合固定为这十三项；
/// cell 与 targetCell 为格坐标或 null，doneSeen 为委派 id 到首次观察到 done 的 tick。
/// </summary>
public sealed record PixelSceneBot(
    string BotId,
    string FloorId,
    PixelCell? Cell,
    string Facing,
    PixelBotStatus Status,
    bool Moving,
    bool Speaking,
    PixelCell? TargetCell,
    int WaitTicks,
    IReadOnlyDictionary<string, int> DoneSeen,
    string? HomeRoomId,
    string? CurrentRoomId,
    IReadOnlyList<string> MemberRoomIds);

/// <summary>
/// 一个 tick 的场景（model-scene-purity）：state、live、上一场景与 tick 的纯函数，不读取墙钟、随机数、
/// 环境变量或界面语言；同一组输入与同一 tick 产出逐项相同的场景。
/// </summary>
public sealed class PixelScene
{
    private readonly Dictionary<string, PixelSceneBot> _botsById;

    public int Tick { get; }
    public IReadOnlyList<PixelFloor> Floors { get; }
    public IReadOnlyList<PixelRoom> Rooms { get; }
    /// <summary>按 botId 码点升序。</summary>
    public IReadOnlyList<PixelSceneBot> Bots { get; }
    public IReadOnlyList<PixelHome> Homes { get; }
    public IReadOnlyDictionary<string, PixelBotFact> BotFacts { get; }
    public IReadOnlyDictionary<string, PixelFloorLayout> Layouts { get; }
    public PixelSceneSpec Spec { get; }
    public PixelLayoutRules LayoutRules { get; }
    public string OpenFloorId { get; }

    internal PixelScene(
        int tick,
        IReadOnlyList<PixelFloor> floors,
        IReadOnlyList<PixelRoom> rooms,
        IReadOnlyList<PixelSceneBot> bots,
        IReadOnlyList<PixelHome> homes,
        IReadOnlyDictionary<string, PixelBotFact> botFacts,
        IReadOnlyDictionary<string, PixelFloorLayout> layouts,
        PixelSceneSpec spec,
        PixelLayoutRules layoutRules,
        string openFloorId)
    {
        Tick = tick;
        Floors = floors;
        Rooms = rooms;
        Bots = bots;
        Homes = homes;
        BotFacts = botFacts;
        Layouts = layouts;
        Spec = spec;
        LayoutRules = layoutRules;
        OpenFloorId = openFloorId;
        _botsById = bots.ToDictionary(b => b.BotId, StringComparer.Ordinal);
    }

    public PixelSceneBot? Bot(string botId) => _botsById.TryGetValue(botId, out var bot) ? bot : null;

    public PixelRoom? Room(string roomId) => Rooms.FirstOrDefault(r => r.RoomId == roomId);

    public PixelFloor? Floor(string floorId) => Floors.FirstOrDefault(f => f.FloorId == floorId);

    /// <summary>楼层名称：分组取 state.sections 的名称，开放工位区取规格登记的名称（中英由界面按语言取）。</summary>
    public string FloorName(PixelFloor floor) =>
        floor.Name ?? I18n.Tr(Spec.String("model-floors-from-sections", "openFloorName"), Spec.String("model-floors-from-sections", "openFloorNameEn"));

    /// <summary>群名缺失时用通用名称，不显示原始 session id。</summary>
    public string RoomName(PixelRoom room) => room.Name ?? I18n.Tr("未命名群聊", "Untitled room");

    public string BotName(string botId) =>
        BotFacts.TryGetValue(botId, out var fact) && fact.Name is { } name
            ? name
            : I18n.Tr(Spec.String("model-member-attribution", "fallbackName"), Spec.String("model-member-attribution", "fallbackNameEn"));

    /// <summary>
    /// 构建场景。state 与 live 是两份原始对象；应用内只有合并后的全量对象时把 live 传 null，
    /// 此时 live 键从 state 的顶层读取。
    /// </summary>
    public static PixelScene Build(
        PixelSceneSpec spec, DshJsonObject? state, DshJsonObject? live, PixelScene? previous, int tick)
    {
        var source = new PixelSceneSource(state, live);
        var rules = PixelLayoutRules.Read(spec);
        var openFloorId = spec.String("model-floors-from-sections", "openFloorId");

        // 楼层（model-floors-from-sections）：分组按数组顺序；与开放工位区同名的分组不单列，其房间与 Bot 归入开放工位区。
        var floors = new List<PixelFloor>();
        var floorIndex = new Dictionary<string, int>(StringComparer.Ordinal);
        foreach (var value in state?.GetArray("sections") ?? Enumerable.Empty<DshJsonValue>())
        {
            if (value.AsObject?.GetNonEmptyString("id") is not { } sectionId || sectionId == openFloorId || floorIndex.ContainsKey(sectionId)) continue;
            floorIndex[sectionId] = floors.Count;
            floors.Add(new PixelFloor(sectionId, floors.Count, value.AsObject.GetNonEmptyString("name")));
        }
        floorIndex[openFloorId] = floors.Count;
        floors.Add(new PixelFloor(openFloorId, floors.Count, null));

        // 房间（model-room-floor-by-section-id）：sectionId 缺失、为空或指向不存在的分组时归入开放工位区。
        var rooms = new List<PixelRoom>();
        var roomById = new Dictionary<string, PixelRoom>(StringComparer.Ordinal);
        foreach (var value in state?.GetArray("rooms") ?? Enumerable.Empty<DshJsonValue>())
        {
            if (value.AsObject is not { } roomObj || roomObj.GetNonEmptyString("id") is not { } roomId || roomById.ContainsKey(roomId)) continue;
            var room = new PixelRoom(
                roomId,
                FloorOf(roomObj.GetNonEmptyString("sectionId"), floorIndex, openFloorId),
                roomObj.GetNonEmptyString("name"),
                SortedDistinct(roomObj.GetStringList("members")),
                roomObj.GetBool("idlePaused") == true);
            rooms.Add(room);
            roomById[roomId] = room;
        }

        // 名册（model-bot-floor-by-section-id、model-main-bot）：名册里没有的群成员只有 id，归属楼层为开放工位区。
        var facts = new Dictionary<string, PixelBotFact>(StringComparer.Ordinal);
        var botFloor = new Dictionary<string, string>(StringComparer.Ordinal);
        var sessions = new Dictionary<string, IReadOnlySet<string>>(StringComparer.Ordinal);
        var mainIds = MainBotIds(state);
        foreach (var value in state?.GetArray("bots") ?? Enumerable.Empty<DshJsonValue>())
        {
            if (value.AsObject is not { } botObj || botObj.GetNonEmptyString("id") is not { } botId || facts.ContainsKey(botId)) continue;
            botFloor[botId] = FloorOf(botObj.GetNonEmptyString("sectionId"), floorIndex, openFloorId);
            sessions[botId] = BotSessions(value);
            facts[botId] = new PixelBotFact(
                botId,
                botObj.GetNonEmptyString("name"),
                botObj.GetNonEmptyString("role"),
                botObj.GetNonEmptyString("color"),
                botObj.GetStringList("capabilities"),
                mainIds.Contains(botId));
        }
        foreach (var member in rooms.SelectMany(room => room.Members))
        {
            if (!facts.TryAdd(member, new PixelBotFact(member, null, null, null, [], false))) continue;
            botFloor[member] = openFloorId;
            sessions[member] = new HashSet<string>(StringComparer.Ordinal);
        }

        var membership = new Dictionary<string, List<string>>(StringComparer.Ordinal);
        foreach (var room in rooms)
        {
            foreach (var member in room.Members)
            {
                if (!membership.TryGetValue(member, out var list)) membership[member] = list = [];
                list.Add(room.RoomId);
            }
        }

        // 家（model-home-resolution）：严格按三步取第一个命中的结果。
        var homeOf = new Dictionary<string, PixelHome>(StringComparer.Ordinal);
        foreach (var botId in facts.Keys)
        {
            var own = SortedDistinct(membership.TryGetValue(botId, out var memberRooms) ? memberRooms : []);
            var floor = botFloor[botId];
            var onOwnFloor = own.FirstOrDefault(id => roomById[id].FloorId == floor);
            if (onOwnFloor is not null)
            {
                homeOf[botId] = new PixelHome(botId, floor, onOwnFloor, 1);
            }
            else if (own.Count > 0)
            {
                var minFloor = roomById[own[0]].FloorId;
                homeOf[botId] = new PixelHome(botId, minFloor, own.First(id => roomById[id].FloorId == minFloor), 2);
            }
            else
            {
                homeOf[botId] = new PixelHome(botId, openFloorId, null, 3);
            }
        }
        var homes = homeOf.Values.OrderBy(h => h.BotId, PixelCodepointComparer.Instance).ToList();

        // 每层一个格布局；开放工位区的座位属于不属于任何房间的 Bot。
        var openMembers = homes.Where(h => h.RoomId is null).Select(h => h.BotId).ToList();
        var layouts = floors.ToDictionary(
            floor => floor.FloorId,
            floor => PixelFloorLayout.Build(
                rules, floor.FloorId, rooms.Where(room => room.FloorId == floor.FloorId).ToList(),
                floor.FloorId == openFloorId ? openMembers : []),
            StringComparer.Ordinal);

        var status = new StatusContext(spec, source, rooms);
        var currentRooms = facts.Keys.ToDictionary(
            botId => botId,
            botId => status.CurrentRoomId(botId, roomById, homeOf[botId].RoomId),
            StringComparer.Ordinal);

        // 访客位按 botId 码点升序依次占用（layout-visitor-seats）。
        var visitorIndex = new Dictionary<(string RoomId, string BotId), int>();
        foreach (var group in currentRooms.GroupBy(pair => pair.Value).Where(group => group.Key is not null))
        {
            var index = 0;
            foreach (var botId in group.Select(pair => pair.Key).Order(PixelCodepointComparer.Instance))
            {
                if (roomById[group.Key!].Members.Contains(botId)) continue;
                visitorIndex[(group.Key!, botId)] = index++;
            }
        }

        var defaultFacing = spec.String("states-moving", "defaultFacing");
        var bots = new List<PixelSceneBot>(facts.Count);
        foreach (var botId in facts.Keys.Order(PixelCodepointComparer.Instance))
        {
            var currentRoomId = currentRooms[botId];
            var floorId = currentRoomId is not null ? roomById[currentRoomId].FloorId : openFloorId;
            var layout = layouts[floorId];
            PixelCell? cell;
            if (currentRoomId is null)
            {
                cell = layout.OpenAreaSeat(openMembers.IndexOf(botId));
            }
            else if (roomById[currentRoomId].Members.Contains(botId))
            {
                cell = layout.SeatOf(currentRoomId, botId) is { } seat ? new PixelCell(seat.X, seat.Y) : null;
            }
            else
            {
                cell = layout.VisitorCell(currentRoomId, visitorIndex.GetValueOrDefault((currentRoomId, botId)));
            }
            var previousBot = previous?.Bot(botId);
            var evaluated = status.Evaluate(
                botId, sessions[botId], currentRoomId, previousBot?.DoneSeen, tick);
            bots.Add(new PixelSceneBot(
                BotId: botId,
                FloorId: floorId,
                Cell: cell,
                Facing: previousBot?.Facing ?? defaultFacing,
                Status: evaluated.Status,
                Moving: false,
                Speaking: status.IsSpeaking(botId),
                TargetCell: cell,
                WaitTicks: 0,
                DoneSeen: evaluated.DoneSeen,
                HomeRoomId: homeOf[botId].RoomId,
                CurrentRoomId: currentRoomId,
                MemberRoomIds: SortedDistinct(membership.TryGetValue(botId, out var memberRooms) ? memberRooms : [])));
        }

        return new PixelScene(tick, floors, rooms, bots, homes, facts, layouts, spec, rules, openFloorId);
    }

    private static string FloorOf(string? sectionId, IReadOnlyDictionary<string, int> floorIndex, string openFloorId) =>
        sectionId is not null && floorIndex.ContainsKey(sectionId) ? sectionId : openFloorId;

    private static HashSet<string> MainBotIds(DshJsonObject? state)
    {
        if (state?.GetArray("mainBotIds") is { } ids)
        {
            return ids.Where(v => v.AsString is { Length: > 0 }).Select(v => v.AsString!).ToHashSet(StringComparer.Ordinal);
        }
        var single = state?.GetNonEmptyString("mainBotId");
        return single is null ? new HashSet<string>(StringComparer.Ordinal) : [single];
    }

    /// <summary>Bot 的会话 id 集合（model-bot-sessions）：sessionId 与 parts 的并集，去重后按码点升序。</summary>
    private static IReadOnlySet<string> BotSessions(DshJsonValue? botValue)
    {
        var set = new HashSet<string>(StringComparer.Ordinal);
        if (botValue?.AsObject is not { } botObj) return set;
        if (botObj.GetNonEmptyString("sessionId") is { } sessionId) set.Add(sessionId);
        foreach (var part in botObj.GetStringList("parts"))
        {
            if (part.Length > 0) set.Add(part);
        }
        return set;
    }

    internal static IReadOnlyList<string> SortedDistinct(IEnumerable<string> values) =>
        values.Where(v => v.Length > 0).Distinct(StringComparer.Ordinal).Order(PixelCodepointComparer.Instance).ToList();

    private sealed record Delegation(string Id, string RoomId, string BotId, string? Status, long StartedAt);

    private sealed record Evaluated(PixelBotStatus Status, IReadOnlyDictionary<string, int> DoneSeen);

    /// <summary>
    /// 状态判定用到的一次性索引（states-priority 及各状态规则）。所有集合都从 state 与 live 原始对象解析，
    /// 字段缺失或类型不符一律按不成立处理，不报错（degrade-missing-field）。
    /// </summary>
    private sealed class StatusContext
    {
        private readonly PixelSceneSpec _spec;
        private readonly PixelSceneSource _source;
        private readonly IReadOnlyList<string> _priority;
        private readonly string _doneStatus;
        private readonly int _doneTicks;
        private readonly HashSet<string> _terminal;
        private readonly HashSet<string> _errorBots = new(StringComparer.Ordinal);
        private readonly HashSet<string> _offlineBots = new(StringComparer.Ordinal);
        private readonly HashSet<string> _pausedTargets = new(StringComparer.Ordinal);
        private readonly HashSet<string> _idlePausedRooms = new(StringComparer.Ordinal);
        private readonly DshJsonObject? _inbox;
        private readonly HashSet<string> _approvalWaiting = new(StringComparer.Ordinal);
        private readonly HashSet<string> _requestWaiting = new(StringComparer.Ordinal);
        private readonly HashSet<string> _workBots = new(StringComparer.Ordinal);
        private readonly HashSet<string> _roomWorking = new(StringComparer.Ordinal);
        private readonly HashSet<string> _speaking = new(StringComparer.Ordinal);
        private readonly Dictionary<string, List<Delegation>> _delegations = new(StringComparer.Ordinal);

        public StatusContext(PixelSceneSpec spec, PixelSceneSource source, IReadOnlyList<PixelRoom> rooms)
        {
            _spec = spec;
            _source = source;
            _priority = spec.List("states-priority", "priority");
            _doneStatus = spec.String("states-done", "doneStatus");
            _doneTicks = spec.Int("states-done", "doneTicks");
            _terminal = spec.List("visiting-delegation", "terminalStatuses").ToHashSet(StringComparer.Ordinal);

            foreach (var value in source.ViewValue("bots")?.AsArray ?? Enumerable.Empty<DshJsonValue>())
            {
                if (value.AsObject is not { } botObj || botObj.GetNonEmptyString("id") is not { } botId) continue;
                if (NonEmpty(botObj.GetObject("blocked")) || NonEmpty(botObj.GetObject("failures"))) _errorBots.Add(botId);
                if (botObj.GetBool("sessionMissing") == true) _offlineBots.Add(botId);
            }

            var work = source.LiveObject("work");
            foreach (var value in work?.GetArray("paused") ?? Enumerable.Empty<DshJsonValue>())
            {
                if (value.AsObject?.GetNonEmptyString("to") is { } target) _pausedTargets.Add(target);
            }
            foreach (var room in rooms.Where(room => room.IdlePaused)) _idlePausedRooms.Add(room.RoomId);

            _inbox = source.LiveObject("inbox");
            foreach (var value in work?.GetArray("approvals") ?? Enumerable.Empty<DshJsonValue>())
            {
                if (value.AsObject is not { } approval) continue;
                if (approval.GetNonEmptyString("botId") is not { } botId || approval.GetBool("answerable") == false) continue;
                if (approval.GetObject("review")?.GetNonEmptyString("status") == "reviewing") continue;
                _approvalWaiting.Add(botId);
            }
            foreach (var key in new[] { "secretRequests", "connectorRequests", "mailRequests" })
            {
                if (source.ViewObject(key) is not { } requests) continue;
                foreach (var (botId, entries) in requests.Entries)
                {
                    if (HasPending(entries)) _requestWaiting.Add(botId);
                }
            }

            if (work?.GetObject("bots") is { } workingBots)
            {
                foreach (var (botId, _) in workingBots.Entries) _workBots.Add(botId);
            }
            if (work?.GetObject("rooms") is { } workRooms)
            {
                foreach (var (_, entries) in workRooms.Entries)
                {
                    foreach (var entry in entries.AsArray ?? Enumerable.Empty<DshJsonValue>())
                    {
                        if (entry.AsObject?.GetNonEmptyString("botId") is not { } botId) continue;
                        _roomWorking.Add(botId);
                        if (IsTruthy(entry.AsObject["speaking"])) _speaking.Add(botId);
                    }
                }
            }

            if (work?.GetObject("delegations") is { } byRoom)
            {
                foreach (var (roomId, entries) in byRoom.Entries)
                {
                    foreach (var entry in entries.AsArray ?? Enumerable.Empty<DshJsonValue>())
                    {
                        if (entry.AsObject is not { } delegation
                            || delegation.GetNonEmptyString("id") is not { } id
                            || delegation.GetNonEmptyString("botId") is not { } botId) continue;
                        if (!_delegations.TryGetValue(botId, out var list)) _delegations[botId] = list = [];
                        list.Add(new Delegation(id, roomId, botId, delegation.GetNonEmptyString("status"), delegation.GetLong("startedAt") ?? 0));
                    }
                }
            }
        }

        /// <summary>异常（states-error）：blocked 是非空对象，或 failures 是含至少一个键的对象。</summary>
        private static bool NonEmpty(DshJsonObject? obj) => obj is { Count: > 0 };

        private static bool HasPending(DshJsonValue entries) =>
            entries.AsArray?.Any(entry => entry.AsObject is { } o && (o.GetNonBlankString("status") ?? "pending") == "pending") == true;

        /// <summary>群轮次的 speaking 兼容布尔、字符串与旧的数组形态（degrade-round-shape）。</summary>
        private static bool IsTruthy(DshJsonValue? value) => value switch
        {
            null => false,
            DshJsonBool b => b.Value,
            DshJsonString s => s.Value.Length > 0,
            DshJsonArray a => a.Items.Count > 0,
            _ => false,
        };

        private IReadOnlyList<Delegation> DelegationsOf(string botId) =>
            _delegations.TryGetValue(botId, out var list) ? list : [];

        public string? CurrentRoomId(string botId, IReadOnlyDictionary<string, PixelRoom> rooms, string? homeRoomId)
        {
            if (_source.LiveObject("work")?.GetObject("bots")?.GetObject(botId)?.GetNonEmptyString("roomId") is { } workRoom
                && rooms.ContainsKey(workRoom))
            {
                return workRoom;
            }
            var delegated = DelegationsOf(botId)
                .Where(d => d.Status is null || !_terminal.Contains(d.Status))
                .OrderByDescending(d => d.StartedAt)
                .ThenBy(d => d.RoomId, PixelCodepointComparer.Instance)
                .Select(d => d.RoomId)
                .FirstOrDefault(rooms.ContainsKey);
            return delegated ?? homeRoomId;
        }

        public bool IsSpeaking(string botId) => _speaking.Contains(botId);

        public Evaluated Evaluate(
            string botId, IReadOnlySet<string> sessions, string? currentRoomId, IReadOnlyDictionary<string, int>? previousDoneSeen, int tick)
        {
            // 完成（states-done）：记下每条 done 委派首次观察到的 tick，只保留当前仍为 done 的委派。
            var doneSeen = new Dictionary<string, int>(StringComparer.Ordinal);
            var isDone = false;
            var isActive = false;
            foreach (var delegation in DelegationsOf(botId))
            {
                if (delegation.Status == _doneStatus)
                {
                    var firstSeen = previousDoneSeen is not null && previousDoneSeen.TryGetValue(delegation.Id, out var seenAt) ? seenAt : tick;
                    doneSeen[delegation.Id] = firstSeen;
                    if (tick - firstSeen < _doneTicks) isDone = true;
                }
                else if (delegation.Status is null || !_terminal.Contains(delegation.Status))
                {
                    isActive = true;
                }
            }

            foreach (var name in _priority)
            {
                var hit = name switch
                {
                    "error" => _errorBots.Contains(botId),
                    "offline" => _offlineBots.Contains(botId),
                    "paused" => _pausedTargets.Contains(botId) || (currentRoomId is not null && _idlePausedRooms.Contains(currentRoomId)),
                    "waiting" => IsWaiting(botId, sessions),
                    "working" => _workBots.Contains(botId) || _roomWorking.Contains(botId) || isActive,
                    "done" => isDone,
                    _ => false,
                };
                if (hit) return new Evaluated(PixelBotStatusText.FromId(name), doneSeen);
            }
            return new Evaluated(PixelBotStatus.Idle, doneSeen);
        }

        /// <summary>等你处理（states-waiting）：state.inbox 存在时只看 inbox，缺失时按其余来源逐项判定。</summary>
        private bool IsWaiting(string botId, IReadOnlySet<string> sessions)
        {
            if (_inbox is not null)
            {
                return _inbox.GetArray("items")?.Any(item => item.AsObject?.GetNonEmptyString("botId") == botId) == true;
            }
            if (_approvalWaiting.Contains(botId) || _requestWaiting.Contains(botId)) return true;
            if (_source.LiveObject("learning")?[botId]?.AsArray is { Count: > 0 }) return true;
            if (_source.LiveObject("browserHolds")?[botId]?.AsObject?.GetNonEmptyString("callId") is not null) return true;
            foreach (var key in new[] { "questions", "views" })
            {
                if (_source.ViewObject(key) is not { } entries) continue;
                if (sessions.Any(sessionId => entries.ContainsKey(sessionId))) return true;
            }
            return _source.LiveValue("userQuestions")?.AsArray?.Any(item =>
                item.AsObject?.GetNonEmptyString("sessionId") is { } sessionId && sessions.Contains(sessionId)) == true;
        }
    }
}

/// <summary>state 与 live 两份原始对象的只读视图。</summary>
internal sealed class PixelSceneSource(DshJsonObject? state, DshJsonObject? live)
{
    /// live 键：优先取 live，缺失回退 state（应用内持有的是 live 键并入顶层的合并全量对象）。</summary>
    public DshJsonObject? LiveObject(string key) => LiveValue(key)?.AsObject;

    public DshJsonValue? LiveValue(string key) => live?[key] ?? state?[key];

    /// 视图键：以 state 为先。</summary>
    public DshJsonObject? ViewObject(string key) => ViewValue(key)?.AsObject;

    public DshJsonValue? ViewValue(string key) => state?[key] ?? live?[key];
}

/// <summary>
/// 场景小人记录的 JSON 形态（states-scene-bot-shape 的字段名，键按码点升序书写）：与
/// testdata/pixel-office 的 previous-scene 夹具同形，供结构比较与逐字段核对。
/// </summary>
public static class PixelSceneJson
{
    private static DshJsonValue Cell(PixelCell? cell) => cell is null
        ? DshJsonNull.Instance
        : PixelJson.Obj(PixelJson.Pair("x", PixelJson.Num(cell.X)), PixelJson.Pair("y", PixelJson.Num(cell.Y)));

    private static DshJsonValue Text(string? value) => value is null ? DshJsonNull.Instance : PixelJson.Str(value);

    private static DshJsonValue Bool(bool value) => new DshJsonBool(value);

    public static DshJsonValue EncodeBot(PixelSceneBot bot) => PixelJson.Obj(
        PixelJson.Pair("botId", PixelJson.Str(bot.BotId)),
        PixelJson.Pair("cell", Cell(bot.Cell)),
        PixelJson.Pair("currentRoomId", Text(bot.CurrentRoomId)),
        PixelJson.Pair("doneSeen", PixelJson.Obj(bot.DoneSeen
            .OrderBy(pair => pair.Key, StringComparer.Ordinal)
            .Select(pair => PixelJson.Pair(pair.Key, PixelJson.Num(pair.Value))).ToArray())),
        PixelJson.Pair("facing", PixelJson.Str(bot.Facing)),
        PixelJson.Pair("floorId", PixelJson.Str(bot.FloorId)),
        PixelJson.Pair("homeRoomId", Text(bot.HomeRoomId)),
        PixelJson.Pair("memberRoomIds", PixelJson.Arr(bot.MemberRoomIds.Select(id => (DshJsonValue)PixelJson.Str(id)).ToArray())),
        PixelJson.Pair("moving", Bool(bot.Moving)),
        PixelJson.Pair("speaking", Bool(bot.Speaking)),
        PixelJson.Pair("status", PixelJson.Str(PixelBotStatusText.Id(bot.Status))),
        PixelJson.Pair("targetCell", Cell(bot.TargetCell)),
        PixelJson.Pair("waitTicks", PixelJson.Num(bot.WaitTicks)));

    public static DshJsonValue EncodeBots(PixelScene scene) =>
        PixelJson.Arr(scene.Bots.Select(bot => (DshJsonValue)EncodeBot(bot)).ToArray());

    /// <summary>从容错解码：字段缺失或类型不符按零值处理（degrade-missing-field），缺 botId 时返回 null。</summary>
    public static PixelSceneBot? DecodeBot(DshJsonValue value)
    {
        if (value.AsObject is not { } obj) return null;
        var botId = obj.GetNonEmptyString("botId");
        if (botId is null) return null;
        return new PixelSceneBot(
            BotId: botId,
            FloorId: obj.GetNonEmptyString("floorId") ?? "",
            Cell: DecodeCell(obj["cell"]),
            Facing: obj.GetNonEmptyString("facing") ?? "down",
            Status: PixelBotStatusText.FromId(obj.GetString("status")),
            Moving: obj.GetBool("moving") == true,
            Speaking: obj.GetBool("speaking") == true,
            TargetCell: DecodeCell(obj["targetCell"]),
            WaitTicks: Math.Max(0, obj.GetInt("waitTicks") ?? 0),
            DoneSeen: DecodeDoneSeen(obj["doneSeen"]),
            HomeRoomId: obj.GetNonEmptyString("homeRoomId"),
            CurrentRoomId: obj.GetNonEmptyString("currentRoomId"),
            MemberRoomIds: obj.GetStringList("memberRoomIds"));
    }

    private static PixelCell? DecodeCell(DshJsonValue? value)
    {
        if (value?.AsObject is not { } obj || obj.GetInt("x") is not { } x || obj.GetInt("y") is not { } y) return null;
        return new PixelCell(x, y);
    }

    private static IReadOnlyDictionary<string, int> DecodeDoneSeen(DshJsonValue? value)
    {
        var result = new Dictionary<string, int>(StringComparer.Ordinal);
        if (value?.AsObject is not { } obj) return result;
        foreach (var (key, tick) in obj.Entries)
        {
            if (tick.AsNumberRaw is { } raw && int.TryParse(raw, System.Globalization.NumberStyles.Integer, System.Globalization.CultureInfo.InvariantCulture, out var parsed))
            {
                result[key] = parsed;
            }
        }
        return result;
    }
}
