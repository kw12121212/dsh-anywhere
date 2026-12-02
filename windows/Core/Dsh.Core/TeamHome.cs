namespace Dsh.Core;

/// <summary>
/// 团队页列表与分组组装器（与 TeamHome.kt / TeamHome.swift 对齐）。
/// </summary>
public static class TeamHome
{
    public enum EntryKind
    {
        Bot,
        Room
    }

    public enum PendingKind
    {
        Approval,
        Question,
        View
    }

    public sealed record PendingItem(PendingKind Kind, string? SessionId, string? BotId, string? Summary);

    public sealed record Entry(
        string Id,
        EntryKind Kind,
        string Name,
        string? Color,
        string? Avatar,
        string? Role,
        bool IsMain,
        bool IsPrivate,
        bool Working,
        string? LastSummary,
        bool Pinned,
        string? SessionId,
        long? LastAt = null,
        IReadOnlyList<PendingKind>? PendingKinds = null,
        IReadOnlyList<string>? Parts = null,
        string? SectionId = null,
        IReadOnlyList<string>? Members = null,
        TeamPreview.Preview? Preview = null)
    {
        public IReadOnlyList<PendingKind> PendingList => PendingKinds ?? [];
        public IReadOnlyList<string> PartsList => Parts ?? [];
        public IReadOnlyList<string> MembersList => Members ?? [];
    }

    public sealed record Section(string? Id, string Name, IReadOnlyList<Entry> Entries, bool Collapsed = false);

    public sealed record Team(IReadOnlyList<Section> Sections, bool IsEmpty);

    public static Team Assemble(DsbotModels.State state)
    {
        var working = WorkingBotIds(state);
        var botEntries = state.Bots.Select(b => BotEntry(b, state, working));
        var roomEntries = state.Rooms.Select(r => RoomEntry(r, state, working));
        var allEntries = ApplyPending(botEntries.Concat(roomEntries).ToList(), PendingOf(state));

        var defined = TeamSections.Decode(state.Raw);
        var definedIds = new HashSet<string>(defined.Select(s => s.Id), StringComparer.Ordinal);
        var legacy = LegacySectionMap(state.Raw.GetArray("sections"));

        var sorted = allEntries
            .OrderByDescending(e => e.IsMain)
            .ThenByDescending(e => e.Pinned)
            .ThenByDescending(e => e.LastAt ?? long.MinValue)
            .ThenBy(e => e.Name, StringComparer.Ordinal)
            .ToList();

        var ungrouped = new List<Entry>();
        var grouped = new Dictionary<string, List<Entry>>(StringComparer.Ordinal);
        foreach (var entry in sorted)
        {
            string? candidate = entry.IsMain ? null : (entry.SectionId ?? (legacy.TryGetValue(entry.Id, out var leg) ? leg : null));
            var resolved = candidate is not null && definedIds.Contains(candidate) ? candidate : null;
            var updated = entry with { SectionId = resolved };
            if (resolved is not null)
            {
                if (!grouped.TryGetValue(resolved, out var list))
                {
                    list = [];
                    grouped[resolved] = list;
                }
                list.Add(updated);
            }
            else
            {
                ungrouped.Add(updated);
            }
        }

        var resultSections = new List<Section>();
        if (ungrouped.Count > 0)
        {
            resultSections.Add(new Section(null, I18n.Tr("未分组", "Ungrouped"), ungrouped));
        }
        foreach (var sec in defined)
        {
            resultSections.Add(new Section(
                sec.Id,
                sec.Name,
                grouped.TryGetValue(sec.Id, out var list) ? list : [],
                sec.Collapsed));
        }
        return new Team(resultSections, allEntries.Count == 0);
    }

    public static Team Search(Team team, string query)
    {
        var q = query.Trim();
        if (q.Length == 0) return team;
        var filtered = new List<Section>();
        foreach (var sec in team.Sections)
        {
            var kept = sec.Entries.Where(e =>
                e.Name.Contains(q, StringComparison.OrdinalIgnoreCase) ||
                (e.LastSummary?.Contains(q, StringComparison.OrdinalIgnoreCase) == true) ||
                (e.Role?.Contains(q, StringComparison.OrdinalIgnoreCase) == true)).ToList();
            if (kept.Count > 0)
            {
                filtered.Add(sec with { Entries = kept });
            }
        }
        return new Team(filtered, team.IsEmpty);
    }

    private static Entry BotEntry(DsbotModels.Bot bot, DsbotModels.State state, HashSet<string> working) =>
        new(
            Id: bot.Id,
            Kind: EntryKind.Bot,
            Name: bot.Raw.GetNonEmptyString("name") ?? bot.Id,
            Color: bot.Raw.GetNonEmptyString("color"),
            Avatar: bot.Raw.GetObject("look")?.GetNonEmptyString("image"),
            Role: bot.Raw.GetNonEmptyString("role"),
            IsMain: state.MainBotIds.Contains(bot.Id),
            IsPrivate: bot.Raw.GetBool("private") ?? false,
            Working: working.Contains(bot.Id),
            LastSummary: TeamPreview.Clean(bot.Raw.GetNonEmptyString("preview")),
            Pinned: bot.Raw.GetBool("pinned") ?? false,
            SessionId: bot.SessionId,
            LastAt: bot.Raw.GetLong("lastAt"),
            Parts: bot.Parts,
            SectionId: bot.Raw.GetNonEmptyString("sectionId"),
            Preview: TeamPreview.OfBot(bot, state));

    private static Entry RoomEntry(DsbotModels.Room room, DsbotModels.State state, HashSet<string> working) =>
        new(
            Id: room.Id,
            Kind: EntryKind.Room,
            Name: room.Raw.GetNonEmptyString("name") ?? room.Id,
            Color: room.Raw.GetNonEmptyString("color"),
            Avatar: room.Raw.GetObject("look")?.GetNonEmptyString("image"),
            Role: null,
            IsMain: false,
            IsPrivate: false,
            Working: room.Members.Any(working.Contains),
            LastSummary: TeamPreview.Clean(room.Raw.GetNonEmptyString("preview")),
            Pinned: room.Raw.GetBool("pinned") ?? false,
            SessionId: room.SessionId,
            LastAt: room.Raw.GetLong("lastAt"),
            SectionId: room.Raw.GetNonEmptyString("sectionId"),
            Members: room.Members,
            Preview: TeamPreview.OfRoom(room, state));

    private static Dictionary<string, string> LegacySectionMap(IReadOnlyList<DshJsonValue>? sections)
    {
        var map = new Dictionary<string, string>(StringComparer.Ordinal);
        if (sections is null) return map;
        foreach (var sec in sections)
        {
            if (sec.AsObject is not { } obj) continue;
            var id = obj.GetNonEmptyString("id");
            var items = obj.GetArray("itemIds");
            if (id is null || items is null) continue;
            foreach (var item in items)
            {
                if (item.AsString is { } itemId) map[itemId] = id;
            }
        }
        return map;
    }

    private static HashSet<string> WorkingBotIds(DsbotModels.State state)
    {
        var bots = state.Raw.GetObject("work")?.GetObject("bots");
        return bots is null ? [] : new HashSet<string>(bots.Keys, StringComparer.Ordinal);
    }

    private static IReadOnlyList<Entry> ApplyPending(List<Entry> entries, IReadOnlyList<PendingItem> pending)
    {
        if (pending.Count == 0) return entries;
        var byBot = new Dictionary<string, HashSet<PendingKind>>(StringComparer.Ordinal);
        var bySession = new Dictionary<string, HashSet<PendingKind>>(StringComparer.Ordinal);
        foreach (var p in pending)
        {
            if (p.BotId is not null)
            {
                if (!byBot.TryGetValue(p.BotId, out var set)) { set = []; byBot[p.BotId] = set; }
                set.Add(p.Kind);
            }
            if (p.SessionId is not null)
            {
                if (!bySession.TryGetValue(p.SessionId, out var set)) { set = []; bySession[p.SessionId] = set; }
                set.Add(p.Kind);
            }
        }
        var orderedKinds = new[] { PendingKind.Approval, PendingKind.Question, PendingKind.View };
        return entries.Select(e =>
        {
            var kinds = new HashSet<PendingKind>();
            if (byBot.TryGetValue(e.Id, out var b)) kinds.UnionWith(b);
            if (e.SessionId is not null && bySession.TryGetValue(e.SessionId, out var s)) kinds.UnionWith(s);
            if (kinds.Count == 0) return e;
            return e with { PendingKinds = orderedKinds.Where(kinds.Contains).ToList() };
        }).ToList();
    }

    private static IReadOnlyList<PendingItem> PendingOf(DsbotModels.State state)
    {
        var output = new List<PendingItem>();
        if (state.Raw.GetObject("work")?.GetArray("approvals") is { } approvals)
        {
            foreach (var a in approvals)
            {
                if (a.AsObject is not { } obj) continue;
                output.Add(new PendingItem(
                    PendingKind.Approval,
                    obj.GetNonEmptyString("sessionId"),
                    obj.GetNonEmptyString("botId"),
                    obj.GetNonEmptyString("title") ?? obj.GetNonEmptyString("text") ?? I18n.Tr("待审批", "Awaiting approval")));
            }
        }
        if (state.Raw.GetObject("questions") is { } questions)
        {
            foreach (var (sid, q) in questions.Entries)
            {
                if (q.AsObject is not { } obj) continue;
                output.Add(new PendingItem(
                    PendingKind.Question,
                    sid,
                    obj.GetNonEmptyString("botId"),
                    obj.GetNonEmptyString("question") ?? I18n.Tr("待回答", "Awaiting answer")));
            }
        }
        if (state.Raw.GetObject("views") is { } views)
        {
            foreach (var (sid, v) in views.Entries)
            {
                if (v.AsObject is not { } obj) continue;
                output.Add(new PendingItem(
                    PendingKind.View,
                    sid,
                    obj.GetNonEmptyString("botId"),
                    obj.GetNonEmptyString("title") ?? I18n.Tr("待处理卡片", "Pending card")));
            }
        }
        return output;
    }
}
