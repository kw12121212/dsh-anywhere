using System.Text.RegularExpressions;

namespace Dsh.Core;

/// <summary>
/// 团队页条目预览组装与摘要清洗（与 TeamPreview.kt / TeamPreview.swift 对齐）。
/// </summary>
public static partial class TeamPreview
{
    public enum Kind
    {
        Answer,
        Approval,
        Work,
        GroupWork,
        Summary,
        Role
    }

    public sealed record Preview(Kind PreviewKind, string Text)
    {
        public bool Waiting => PreviewKind is Kind.Answer or Kind.Approval;
    }

    public static string WaitingAnswer() => I18n.Tr("等你回答", "Waiting for your answer");
    public static string WaitingApproval() => I18n.Tr("等你审批", "Waiting for your approval");

    public static Preview? OfBot(DsbotModels.Bot bot, DsbotModels.State state)
    {
        var raw = state.Raw;
        var part = bot.SessionId ?? bot.Id;
        if (Has(raw, "questions", part) || Has(raw, "views", part))
        {
            return new Preview(Kind.Answer, WaitingAnswer());
        }

        var hasApproval = Approvals(raw).Any(a => a.GetNonBlankString("botId") == bot.Id && a.GetNonBlankString("roomId") is null)
            || PendingRequest(raw, "secretRequests", bot.Id)
            || PendingRequest(raw, "connectorRequests", bot.Id)
            || (raw.GetObject("learning")?.GetArray(bot.Id)?.Count > 0);
        if (hasApproval) return new Preview(Kind.Approval, WaitingApproval());

        var work = raw.GetObject("work");
        if (work?.GetObject("bots")?.GetObject(bot.Id) is { } doing)
        {
            return new Preview(Kind.Work, WorkPhrase.Phrase(doing));
        }

        var groups = new List<(string RoomId, DshJsonObject Doing)>();
        if (work?.GetObject("rooms") is { } roomsWork)
        {
            foreach (var (roomId, val) in roomsWork.Entries)
            {
                if (val.AsArray is not { } arr) continue;
                foreach (var item in arr)
                {
                    if (item.AsObject is { } o && o.GetNonBlankString("botId") == bot.Id)
                    {
                        groups.Add((roomId, o));
                    }
                }
            }
        }
        if (groups.Count > 0)
        {
            var first = groups[0];
            var name = state.Rooms.FirstOrDefault(r => r.Id == first.RoomId)?.Raw.GetNonBlankString("name")
                ?? I18n.Tr("群聊", "a group chat");
            return new Preview(Kind.GroupWork, More($"{name} · {WorkPhrase.Phrase(first.Doing)}", groups.Count - 1));
        }

        if (Clean(bot.Raw.GetNonBlankString("preview")) is { } cleaned)
        {
            return new Preview(Kind.Summary, cleaned);
        }
        return bot.Raw.GetNonBlankString("role") is { } role ? new Preview(Kind.Role, role) : null;
    }

    public static Preview? OfRoom(DsbotModels.Room room, DsbotModels.State state)
    {
        var raw = state.Raw;
        var sessions = new List<string> { room.SessionId ?? room.Id };
        if (room.Raw.GetArray("parts") is { } parts)
        {
            foreach (var p in parts)
            {
                if (p.AsString is { } s && !sessions.Contains(s)) sessions.Add(s);
            }
        }
        if (sessions.Any(s => Has(raw, "questions", s) || Has(raw, "views", s)))
        {
            return new Preview(Kind.Answer, WaitingAnswer());
        }
        if (Approvals(raw).Any(a => a.GetNonBlankString("roomId") == room.Id))
        {
            return new Preview(Kind.Approval, WaitingApproval());
        }
        var entries = (raw.GetObject("work")?.GetObject("rooms")?.GetArray(room.Id) ?? [])
            .Select(v => v.AsObject).Where(o => o is not null).Select(o => o!).ToList();
        if (entries.Count > 0)
        {
            var first = entries[0];
            var botId = first.GetNonBlankString("botId");
            var who = botId is null ? null : state.Bots.FirstOrDefault(b => b.Id == botId)?.Raw.GetNonBlankString("name") ?? botId;
            var phrase = WorkPhrase.Phrase(first);
            return new Preview(Kind.GroupWork, More(who is not null ? $"{who} · {phrase}" : phrase, entries.Count - 1));
        }
        return Clean(room.Raw.GetNonBlankString("preview")) is { } cleaned ? new Preview(Kind.Summary, cleaned) : null;
    }

    [GeneratedRegex(@"\s+")]
    private static partial Regex MultiSpaceRegex();

    [GeneratedRegex(@"^\[(Message from|Reply from|Group chat|Group post from|Bot team setup|Handoff · part|Secret card)[^\]]*\]\s*")]
    private static partial Regex HeaderRegex();

    [GeneratedRegex(@"^\[Browser handoff\]\s*(.*?)\s*Answer:\s*(\S+)\s*$")]
    private static partial Regex HandoffRegex();

    [GeneratedRegex(@"^\[Answer to question card\]\s*(.*?)\s*Answer:\s*(.*)$")]
    private static partial Regex QuestionRegex();

    [GeneratedRegex(@"^\[Answer to view card\]\s*(.*?)\s*Answer:\s*(.*)$")]
    private static partial Regex ViewRegex();

    [GeneratedRegex(@"^([^：\[\]]{1,40})：(.*)$")]
    private static partial Regex GroupLineRegex();

    [GeneratedRegex(@"\[(?:Browser handoff|Answer to question card|Answer to view card)\]")]
    private static partial Regex RecordMarkerRegex();

    public static string? Clean(string? text)
    {
        if (text is null) return null;
        var flat = MultiSpaceRegex().Replace(text, " ").Trim();
        if (flat.Length == 0) return null;

        var gm = GroupLineRegex().Match(flat);
        if (gm.Success)
        {
            var speaker = gm.Groups[1].Value;
            var rest = gm.Groups[2].Value;
            return CleanRecords(rest) is { } body ? $"{speaker}：{body}" : flat;
        }
        return CleanRecords(flat) ?? flat;
    }

    private static string? CleanRecords(string flat)
    {
        var hm = HeaderRegex().Match(flat);
        var stripped = hm.Success ? flat[hm.Length..].Trim() : flat;

        var matches = RecordMarkerRegex().Matches(stripped);
        var records = new List<string>();
        if (matches.Count == 0)
        {
            records.Add(stripped);
        }
        else
        {
            var last = 0;
            foreach (Match m in matches)
            {
                if (m.Index > last)
                {
                    var seg = stripped[last..m.Index].Trim();
                    if (seg.Length > 0) records.Add(seg);
                }
                last = m.Index;
            }
            if (last < stripped.Length)
            {
                var tail = stripped[last..].Trim();
                if (tail.Length > 0) records.Add(tail);
            }
        }
        records = records.Select(r => r.Trim()).Where(r => r.Length > 0).ToList();
        if (records.Count <= 1) return CleanBody(records.FirstOrDefault() ?? stripped);
        var cleaned = string.Join(I18n.Tr("；", "; "), records.Select(CleanBody).Where(s => s is not null));
        return cleaned.Length == 0 ? null : cleaned;
    }

    private static string? CleanBody(string text)
    {
        var hm = HandoffRegex().Match(text);
        if (hm.Success)
        {
            var label = hm.Groups[1].Value;
            var outcome = hm.Groups[2].Value.ToLowerInvariant() switch
            {
                "done" => I18n.Tr("（已完成）", " (done)"),
                "skip" or "skipped" => I18n.Tr("（已跳过）", " (skipped)"),
                _ => ""
            };
            return I18n.Tr("浏览器交接：", "Browser handoff: ") + label + outcome;
        }
        var qm = QuestionRegex().Match(text);
        if (qm.Success)
        {
            var q = qm.Groups[1].Value;
            var rawAns = qm.Groups[2].Value;
            var ans = rawAns == "(skipped)" ? I18n.Tr("已跳过", "skipped") : rawAns;
            return I18n.Tr($"已回答「{q}」：{ans}", $"Answered \"{q}\": {ans}");
        }
        var vm = ViewRegex().Match(text);
        if (vm.Success)
        {
            var title = vm.Groups[1].Value;
            return title.Length == 0
                ? I18n.Tr("已回复卡片", "Replied to a card")
                : I18n.Tr($"已回复卡片「{title}」", $"Replied to card \"{title}\"");
        }
        return text.Length == 0 ? null : text;
    }

    private static string More(string text, int extra) => extra > 0 ? $"{text} +{extra}" : text;
    private static bool Has(DshJsonObject raw, string key, string sessionId) => raw.GetObject(key)?.GetObject(sessionId) is not null;

    private static IReadOnlyList<DshJsonObject> Approvals(DshJsonObject raw) =>
        (raw.GetObject("work")?.GetArray("approvals") ?? [])
            .Select(v => v.AsObject)
            .Where(o => o is not null && o.GetBool("answerable") != false)
            .Select(o => o!)
            .ToList();

    private static bool PendingRequest(DshJsonObject raw, string key, string botId) =>
        (raw.GetObject(key)?.GetArray(botId) ?? []).Any(item =>
            item.AsObject is { } o && (o.GetNonBlankString("status") ?? "pending") == "pending");
}
