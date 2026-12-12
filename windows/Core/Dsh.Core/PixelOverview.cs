using System.Text;

namespace Dsh.Core;

/// <summary>总览里的一个房间格：群名、成员数、等待处理角标与未读标记。总览不显示任务进度，也不显示小人状态点。</summary>
public sealed record PixelOverviewRoom(
    string RoomId, string FloorId, string Name, int MemberCount, bool NeedsYou, bool Unread);

/// <summary>总览里不属于任何房间的 Bot：开放工位区那一行里能看到这些 Bot。</summary>
public sealed record PixelOverviewBot(string BotId, string Name);

/// <summary>
/// 整栋楼缩略总览的一层（specs/pixel-office 的 pixel-office-overview-display）：房间格按 roomId 码点升序，
/// 与楼层视图从左到右、从上到下的顺序一致；单层房间数超过规格登记的阈值时该行转为横向滚动，不做分页。
/// </summary>
public sealed record PixelOverviewFloor(
    string FloorId,
    int Index,
    string Name,
    IReadOnlyList<PixelOverviewRoom> Rooms,
    IReadOnlyList<PixelOverviewBot> LooseBots,
    bool ScrollsHorizontally);

/// <summary>
/// 总览模型（specs/pixel-office 的 pixel-office-overview-display 与 pixel-office-floor-semantics）：
/// 由场景、「需要你」汇总与未读目标集合派生，不含任务进度与小人状态点。
/// </summary>
public static class PixelOverview
{
    /// <summary>单层房间数超过规格登记的阈值时该行转为横向滚动（scale-overview-scroll-threshold）。</summary>
    public static bool ScrollsHorizontally(PixelSceneSpec spec, int roomCount) =>
        roomCount > spec.Int("scale-overview-scroll-threshold", "overviewScrollThreshold");

    /// <summary>
    /// 亮等待处理角标的房间：「需要你」汇总里目标为该房的条目，或当前在这间房里且状态为等你处理的小人所在的房间。
    /// </summary>
    public static IReadOnlySet<string> NeedsYouRoomIds(PixelScene scene, NeedsYou.Summary? needsYou)
    {
        var ids = new HashSet<string>(StringComparer.Ordinal);
        if (needsYou is not null)
        {
            foreach (var entry in needsYou.Sections.SelectMany(section => section.Entries))
            {
                if (scene.Room(entry.TargetId) is not null) ids.Add(entry.TargetId);
            }
        }
        foreach (var bot in scene.Bots)
        {
            if (bot.Status == PixelBotStatus.Waiting && bot.CurrentRoomId is not null) ids.Add(bot.CurrentRoomId);
        }
        return ids;
    }

    /// <summary>成员数的读法（总览房间格、房间列表与楼层房间条共用）：英文按单复数各就各位。</summary>
    public static string MemberCountText(int count) =>
        I18n.Tr($"{count} 位成员", count == 1 ? "1 member" : $"{count} members");

    /// <summary>房间数的读法（楼层表头的可读名称）：英文按单复数各就各位。</summary>
    public static string RoomCountText(int count) =>
        I18n.Tr($"{count} 间房", count == 1 ? "1 room" : $"{count} rooms");

    /// <summary>
    /// 未读的目标（与经典界面同一套已读状态）：按团队条目的 lastAt 与本机已读时间比较，当前打开的目标不算未读。
    /// </summary>
    public static HashSet<string> UnreadTargets(TeamHome.Team? team, ReadState readState, string? host, string? openTargetId)
    {
        var ids = new HashSet<string>(StringComparer.Ordinal);
        if (team is null || host is null) return ids;
        foreach (var entry in team.Sections.SelectMany(section => section.Entries))
        {
            if (readState.IsUnread(host, entry.Id, entry.LastAt, entry.Id == openTargetId)) ids.Add(entry.Id);
        }
        return ids;
    }

    public static IReadOnlyList<PixelOverviewFloor> Build(
        PixelScene scene, NeedsYou.Summary? needsYou, IReadOnlySet<string> unreadTargetIds)
    {
        scene.Spec.Require("scale-no-pagination", "pagination", "none");
        var needsYouRooms = NeedsYouRoomIds(scene, needsYou);
        var floors = new List<PixelOverviewFloor>(scene.Floors.Count);
        foreach (var floor in scene.Floors)
        {
            var rooms = scene.Rooms
                .Where(room => room.FloorId == floor.FloorId)
                .OrderBy(room => room.RoomId, PixelCodepointComparer.Instance)
                .Select(room => new PixelOverviewRoom(
                    room.RoomId,
                    floor.FloorId,
                    scene.RoomName(room),
                    room.Members.Count,
                    needsYouRooms.Contains(room.RoomId),
                    unreadTargetIds.Contains(room.RoomId)))
                .ToList();
            // 不属于任何房间的 Bot 只在开放工位区那一行列出（pixel-office-floor-semantics 的 open-workarea）。
            var loose = floor.FloorId == scene.OpenFloorId
                ? scene.Bots
                    .Where(bot => bot.HomeRoomId is null)
                    .Select(bot => new PixelOverviewBot(bot.BotId, scene.BotName(bot.BotId)))
                    .ToList()
                : [];
            floors.Add(new PixelOverviewFloor(
                floor.FloorId, floor.Index, scene.FloorName(floor), rooms, loose, ScrollsHorizontally(scene.Spec, rooms.Count)));
        }
        return floors;
    }
}

/// <summary>
/// 既有桌面命令在像素办公室下的等价入口（specs/windows-app 的 windows-pixel-office-command-map）。
/// </summary>
public enum PixelCommandEquivalent
{
    /// <summary>search：像素办公室的搜索框。</summary>
    SearchBox,
    /// <summary>prev-chat：在当前可见列表（楼层房间列表或房间成员列表）里切到上一项并进入。</summary>
    VisibleListPrevious,
    /// <summary>next-chat：在当前可见列表里切到下一项并进入。</summary>
    VisibleListNext,
    /// <summary>needs-you：像素办公室的「需要你」汇总入口。</summary>
    NeedsYouEntry,
    /// <summary>toggle-sidebar：显示或隐藏总览的房间列表。</summary>
    OverviewRoomList,
    /// <summary>toggle-inspector：显示或隐藏成员列表面板。</summary>
    MemberList,
    /// <summary>settings、reload 与 shortcuts：沿用共用的标题栏按钮。</summary>
    SharedTitleBar,
    /// <summary>dismiss（Esc）：在设置里退出设置，否则返回上一级。</summary>
    NavigateBack,
    /// <summary>side-chat：聊天面板里的旁路入口，由交付旁路能力的变更补入。</summary>
    ChatPanel,
    /// <summary>不在既有命令表里的命令。</summary>
    Unsupported,
    /// <summary>new-part：Bot 私聊的聊天面板里经 new-part 新建分段（房间内部不执行）。</summary>
    NewPart,
    /// <summary>focus-composer：把键盘焦点放进当前聊天面板的输入框。</summary>
    FocusComposer,
}

/// <summary>命令映射表与可见列表里的切换规则。</summary>
public static class PixelCommandMap
{
    public static PixelCommandEquivalent EquivalentOf(string? commandId) => commandId switch
    {
        "search" => PixelCommandEquivalent.SearchBox,
        "prev-chat" => PixelCommandEquivalent.VisibleListPrevious,
        "next-chat" => PixelCommandEquivalent.VisibleListNext,
        "needs-you" => PixelCommandEquivalent.NeedsYouEntry,
        "toggle-sidebar" => PixelCommandEquivalent.OverviewRoomList,
        "toggle-inspector" => PixelCommandEquivalent.MemberList,
        "settings" or "reload" or "shortcuts" => PixelCommandEquivalent.SharedTitleBar,
        "dismiss" => PixelCommandEquivalent.NavigateBack,
        "new-part" => PixelCommandEquivalent.NewPart,
        "focus-composer" => PixelCommandEquivalent.FocusComposer,
        "side-chat" => PixelCommandEquivalent.ChatPanel,
        _ => PixelCommandEquivalent.Unsupported,
    };

    /// <summary>既有命令表逐条映射（供快捷键一览在像素办公室下显示等价入口）。</summary>
    public static IReadOnlyList<(WindowsCommands.CommandEntry Command, PixelCommandEquivalent Equivalent)> Table =>
        WindowsCommands.All.Select(command => (command, EquivalentOf(command.Id))).ToList();

    /// <summary>等价入口是否已在像素办公室下交付；未交付的入口不拦截命令，只是没有像素侧的去处。</summary>
    public static bool IsDelivered(PixelCommandEquivalent equivalent) =>
        equivalent is not (PixelCommandEquivalent.ChatPanel or PixelCommandEquivalent.Unsupported);

    public static string DisplayName(PixelCommandEquivalent equivalent) => equivalent switch
    {
        PixelCommandEquivalent.SearchBox => I18n.Tr("像素办公室搜索框", "Pixel office search box"),
        PixelCommandEquivalent.VisibleListPrevious => I18n.Tr("当前列表的上一项", "Previous item in the visible list"),
        PixelCommandEquivalent.VisibleListNext => I18n.Tr("当前列表的下一项", "Next item in the visible list"),
        PixelCommandEquivalent.NeedsYouEntry => I18n.Tr("像素办公室的「需要你」入口", "Needs You entry in the pixel office"),
        PixelCommandEquivalent.OverviewRoomList => I18n.Tr("总览的房间列表", "Overview room list"),
        PixelCommandEquivalent.MemberList => I18n.Tr("成员列表面板", "Member list panel"),
        PixelCommandEquivalent.SharedTitleBar => I18n.Tr("标题栏按钮", "Title bar buttons"),
        PixelCommandEquivalent.NavigateBack => I18n.Tr("返回上一级", "Go back one level"),
        PixelCommandEquivalent.ChatPanel => I18n.Tr("聊天面板（由后续变更交付）", "Chat panel (delivered by a later change)"),
        PixelCommandEquivalent.NewPart => I18n.Tr("聊天面板的「新建分段」", "New part in the chat panel"),
        PixelCommandEquivalent.FocusComposer => I18n.Tr("聊天面板的输入框", "Chat panel input box"),
        _ => I18n.Tr("没有等价入口", "No equivalent entry"),
    };

    /// <summary>在 count 项的可见列表里从 current 移动 delta（取符号）：到端点时停在端点，不循环；空列表返回 -1。</summary>
    public static int MoveIndex(int count, int current, int delta)
    {
        if (count <= 0) return -1;
        return Math.Clamp(current + Math.Sign(delta), 0, count - 1);
    }

    /// <summary>在名称列表里按码点序找第一个包含关键字的项（大小写不敏感）；找不到返回 -1。</summary>
    public static int FindIndex(IReadOnlyList<string> names, string query)
    {
        var q = query.Trim();
        if (q.Length == 0) return -1;
        for (var i = 0; i < names.Count; i++)
        {
            if (names[i].Contains(q, StringComparison.OrdinalIgnoreCase)) return i;
        }
        return -1;
    }

    /// <summary>像素办公室下的快捷键一览文本：每条既有命令标注它在像素办公室下的等价入口。</summary>
    public static string FormatHelpText()
    {
        var sb = new StringBuilder();
        foreach (var group in Table.GroupBy(row => row.Command.Category))
        {
            if (sb.Length > 0) sb.AppendLine();
            sb.AppendLine(group.Key);
            foreach (var (command, equivalent) in group)
            {
                sb.AppendLine($"  {command.Shortcut,-16} {command.Label} → {DisplayName(equivalent)}");
            }
        }
        return sb.ToString().TrimEnd();
    }
}
