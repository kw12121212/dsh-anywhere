using System.Text.RegularExpressions;

namespace Dsh.Core;

/// <summary>
/// 应用内提醒解码与横幅挑选（与 Notices.kt / Notices.swift 及 testdata/dsbot/notices*.json 对齐）。
/// </summary>
public static partial class Notices
{
    public static readonly IReadOnlySet<string> Kinds = new HashSet<string>(StringComparer.Ordinal)
    {
        "question", "approval", "message", "group", "done"
    };

    public const int SummaryMax = 80;

    public sealed record Notice(
        long Seq,
        long? Time,
        string BotId,
        string? Name,
        string Kind,
        string? SessionId,
        string? RoomId,
        string? Title,
        string? Text);

    public sealed record Batch(string? Boot, long? Seq, bool Reset, IReadOnlyList<Notice> Items);

    [GeneratedRegex(@"\s+")]
    private static partial Regex MultiSpaceRegex();

    public static Notice? Decode(DshJsonValue? value)
    {
        if (value?.AsObject is not { } o) return null;
        var seq = LongOf(o, "seq");
        var botId = o.GetNonEmptyString("botId");
        var kind = o.GetString("kind");
        if (seq is null || botId is null || kind is null) return null;

        return new Notice(
            seq.Value,
            LongOf(o, "time"),
            botId,
            o.GetString("name"),
            kind,
            o.GetString("sessionId"),
            o.GetString("roomId"),
            o.GetString("title"),
            o.GetString("text"));
    }

    public static Batch? DecodeBatch(DshJsonValue? value)
    {
        if (value?.AsObject is not { } o) return null;
        var list = o.GetArray("notices");
        if (list is null) return null;
        var items = new List<Notice>();
        foreach (var v in list)
        {
            if (Decode(v) is { } n) items.Add(n);
        }
        return new Batch(o.GetString("boot"), LongOf(o, "seq"), o.GetBool("reset") == true, items);
    }

    public static bool Shown(Notice n) => Kinds.Contains(n.Kind);

    public static string Target(Notice n) => !string.IsNullOrEmpty(n.RoomId) ? n.RoomId : n.BotId;

    public static Notice? PickBanner(IReadOnlyList<Notice> fresh, string? currentTarget)
    {
        for (var i = fresh.Count - 1; i >= 0; i--)
        {
            var n = fresh[i];
            if (Shown(n) && Target(n) != currentTarget) return n;
        }
        return null;
    }

    public static string Banner(Notice n)
    {
        var label = n.Kind switch
        {
            "question" => I18n.Tr("提问", "question"),
            "approval" => I18n.Tr("等你审批", "needs approval"),
            "message" => I18n.Tr("回复", "reply"),
            "group" => I18n.Tr("群消息", "group message"),
            "done" => I18n.Tr("任务完成", "task done"),
            _ => n.Kind
        };
        var name = string.IsNullOrWhiteSpace(n.Name) ? "Bot" : n.Name.Trim();
        var hasRoom = !string.IsNullOrEmpty(n.RoomId);
        var room = hasRoom && !string.IsNullOrWhiteSpace(n.Title) ? n.Title.Trim() : null;
        var source = room is not null ? $"{I18n.Clip(room, 24)} · {name}" : name;
        var summary = MultiSpaceRegex().Replace(n.Text ?? "", " ").Trim();
        var head = $"{source} · {label}";
        return summary.Length == 0 ? head : head + I18n.Tr("：", ": ") + I18n.Clip(summary, SummaryMax);
    }

    private static long? LongOf(DshJsonObject o, string key)
    {
        if (o[key] is not DshJsonNumber n) return null;
        if (n.AsLong is { } l) return l;
        return n.AsDouble is { } d ? (long)d : null;
    }
}

/// <summary>
/// (boot, seq) 提醒游标（与 NoticeCursor in Notices.kt / Notices.swift 逐条对齐）：
/// 首次连接与远端重启直接采用 hello 游标（不补弹历史），同一 boot 内断线重连经 notices 补齐；
/// 实时 notice 的 seq 不大于已见值即丢弃。
/// </summary>
public sealed class NoticeCursor
{
    public abstract record HelloAction
    {
        public sealed record None : HelloAction
        {
            public static readonly None Instance = new();
            private None() { }
        }
        public sealed record Fill(string Boot, long Since) : HelloAction;
        public sealed record Reset : HelloAction
        {
            public static readonly Reset Instance = new();
            private Reset() { }
        }
    }

    public sealed record BatchResult(bool Refetch, IReadOnlyList<Notices.Notice> Fresh);

    public string? Boot { get; private set; }
    public long Seq { get; private set; }

    public HelloAction OnHello(string? helloBoot, long? helloSeq)
    {
        if (string.IsNullOrEmpty(helloBoot))
        {
            var had = Boot is not null;
            Boot = null;
            Seq = 0;
            return had ? HelloAction.Reset.Instance : HelloAction.None.Instance;
        }
        var nextSeq = Math.Max(0L, helloSeq ?? 0L);
        if (Boot is null)
        {
            Boot = helloBoot;
            Seq = nextSeq;
            return HelloAction.None.Instance;
        }
        if (Boot != helloBoot)
        {
            Boot = helloBoot;
            Seq = nextSeq;
            return HelloAction.Reset.Instance;
        }
        return nextSeq > Seq ? new HelloAction.Fill(helloBoot, Seq) : HelloAction.None.Instance;
    }

    public bool OnLiveNotice(Notices.Notice notice)
    {
        if (notice.Seq <= Seq) return false;
        Seq = notice.Seq;
        return true;
    }

    public BatchResult OnBatch(Notices.Batch batch)
    {
        if (batch.Reset)
        {
            Boot = batch.Boot;
            Seq = Math.Max(0L, batch.Seq ?? 0L);
            return new BatchResult(true, []);
        }
        var fresh = new List<Notices.Notice>();
        foreach (var n in batch.Items.OrderBy(x => x.Seq))
        {
            if (n.Seq > Seq)
            {
                Seq = n.Seq;
                fresh.Add(n);
            }
        }
        if (batch.Seq is { } batchSeq && batchSeq > Seq) Seq = batchSeq;
        return new BatchResult(false, fresh);
    }
}

/// <summary>
/// 侧栏顶部「需要你」分节汇总派生（汇集全团队待审批、待回答、待处理卡片、密钥/连接器/学习提案）。
/// </summary>
public static class NeedsYou
{
    public sealed record Entry(string TargetId, string TargetName, string Category, string Summary);
    public sealed record Section(string Category, IReadOnlyList<Entry> Entries);
    public sealed record Summary(int TotalCount, IReadOnlyList<Section> Sections);

    public static Summary Collect(DsbotModels.State? state)
    {
        if (state is null) return new Summary(0, []);
        var raw = state.Raw;
        var botNames = state.Bots.ToDictionary(b => b.Id, b => b.Raw.GetNonEmptyString("name") ?? b.Id, StringComparer.Ordinal);
        var roomNames = state.Rooms.ToDictionary(r => r.Id, r => r.Raw.GetNonEmptyString("name") ?? r.Id, StringComparer.Ordinal);
        var sessionToTarget = new Dictionary<string, (string Id, string Name)>(StringComparer.Ordinal);
        foreach (var b in state.Bots)
        {
            var name = botNames[b.Id];
            sessionToTarget[b.Id] = (b.Id, name);
            if (b.SessionId is not null) sessionToTarget[b.SessionId] = (b.Id, name);
            foreach (var p in b.Parts) sessionToTarget[p] = (b.Id, name);
        }
        foreach (var r in state.Rooms)
        {
            var name = roomNames[r.Id];
            sessionToTarget[r.Id] = (r.Id, name);
            if (r.SessionId is not null) sessionToTarget[r.SessionId] = (r.Id, name);
            if (r.Raw.GetArray("parts") is { } parts)
            {
                foreach (var p in parts)
                {
                    if (p.AsString is { Length: > 0 } ps) sessionToTarget[ps] = (r.Id, name);
                }
            }
        }

        var approvals = new List<Entry>();
        var questions = new List<Entry>();
        var views = new List<Entry>();
        var requests = new List<Entry>();

        if (raw.GetObject("work")?.GetArray("approvals") is { } approvalArr)
        {
            foreach (var item in approvalArr)
            {
                if (item.AsObject is not { } o || o.GetBool("answerable") == false) continue;
                var roomId = o.GetNonEmptyString("roomId");
                var botId = o.GetNonEmptyString("botId");
                var targetId = roomId ?? botId ?? o.GetNonEmptyString("sessionId");
                if (targetId is null) continue;
                var targetName = roomId is not null && roomNames.TryGetValue(roomId, out var rn) ? rn
                    : botId is not null && botNames.TryGetValue(botId, out var bn) ? bn : targetId;
                var summary = o.GetNonEmptyString("title") ?? o.GetNonEmptyString("tool") ?? I18n.Tr("等待工具审批", "Awaiting tool approval");
                approvals.Add(new Entry(targetId, targetName, I18n.Tr("待审批", "Approvals"), summary));
            }
        }

        if (raw.GetObject("questions") is { } qObj)
        {
            foreach (var (sid, qVal) in qObj.Entries)
            {
                if (qVal.AsObject is not { } o) continue;
                var (tid, tname) = sessionToTarget.TryGetValue(sid, out var hit)
                    ? hit
                    : (o.GetNonEmptyString("botId") ?? sid, o.GetNonEmptyString("botId") ?? sid);
                questions.Add(new Entry(tid, tname, I18n.Tr("待回答", "Questions"), o.GetNonEmptyString("question") ?? I18n.Tr("等待回答", "Awaiting answer")));
            }
        }

        if (raw.GetObject("views") is { } vObj)
        {
            foreach (var (sid, vVal) in vObj.Entries)
            {
                if (vVal.AsObject is not { } o) continue;
                var (tid, tname) = sessionToTarget.TryGetValue(sid, out var hit)
                    ? hit
                    : (o.GetNonEmptyString("botId") ?? sid, o.GetNonEmptyString("botId") ?? sid);
                views.Add(new Entry(tid, tname, I18n.Tr("待处理卡片", "Cards"), o.GetNonEmptyString("title") ?? I18n.Tr("交互卡片", "Interactive card")));
            }
        }

        void AddBotRequests(string key, string category, string fallback)
        {
            if (raw.GetObject(key) is not { } obj) return;
            foreach (var (bid, arrVal) in obj.Entries)
            {
                if (arrVal.AsArray is not { } arr) continue;
                var bname = botNames.TryGetValue(bid, out var bn) ? bn : bid;
                foreach (var item in arr)
                {
                    if (item.AsObject is not { } o) continue;
                    if (key != "learning" && (o.GetNonBlankString("status") ?? "pending") != "pending") continue;
                    var title = o.GetNonEmptyString("name") ?? o.GetNonEmptyString("title") ?? o.GetNonEmptyString("path") ?? fallback;
                    requests.Add(new Entry(bid, bname, category, title));
                }
            }
        }

        AddBotRequests("secretRequests", I18n.Tr("密钥与请求", "Requests"), I18n.Tr("密钥请求", "Key request"));
        AddBotRequests("connectorRequests", I18n.Tr("密钥与请求", "Requests"), I18n.Tr("连接器请求", "Connector request"));
        AddBotRequests("learning", I18n.Tr("密钥与请求", "Requests"), I18n.Tr("学习提案", "Learning proposal"));

        var sections = new List<Section>();
        if (approvals.Count > 0) sections.Add(new Section(I18n.Tr("待审批", "Approvals"), approvals));
        if (questions.Count > 0) sections.Add(new Section(I18n.Tr("待回答", "Questions"), questions));
        if (views.Count > 0) sections.Add(new Section(I18n.Tr("待处理卡片", "Cards"), views));
        if (requests.Count > 0) sections.Add(new Section(I18n.Tr("密钥与请求", "Requests"), requests));

        return new Summary(sections.Sum(s => s.Entries.Count), sections);
    }
}
