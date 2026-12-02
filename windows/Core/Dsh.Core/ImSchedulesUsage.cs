using System.Globalization;

namespace Dsh.Core;

/// <summary>IM 通道接入纯逻辑（凭据只进请求体，绝不回显或写日志）。</summary>
public static class ImBridges
{
    public sealed record Connection(string Id, string Platform, string Name, string Status, string? TargetId, string? Error, bool Paired);

    public static IReadOnlyList<Connection> DecodeConnections(DshJsonObject? state)
    {
        var conns = state?.GetObject("im")?.GetArray("connections") ?? [];
        var liveStatus = state?.GetObject("imStatus");
        var output = new List<Connection>();
        foreach (var item in conns)
        {
            if (item.AsObject is not { } o || o.GetNonEmptyString("id") is not { } id) continue;
            var statusObj = liveStatus?.GetObject(id);
            var status = statusObj?.GetNonEmptyString("state") ?? o.GetNonEmptyString("state") ?? "idle";
            var err = statusObj?.GetNonEmptyString("error") ?? o.GetNonEmptyString("error");
            output.Add(new Connection(
                id,
                o.GetNonEmptyString("platform") ?? "im",
                o.GetNonEmptyString("name") ?? id,
                status,
                o.GetNonEmptyString("chatId") ?? o.GetNonEmptyString("targetId"),
                err,
                o.GetBool("paired") == true));
        }
        return output;
    }

    public static string AddPayload(string platform, string name, IReadOnlyDictionary<string, string> fields)
    {
        var kv = string.Join(",", fields.Select(f => $"{JsonString.Of(f.Key)}:{JsonString.Of(f.Value)}"));
        return $"{{\"platform\":{JsonString.Of(platform)},\"name\":{JsonString.Of(name.Trim())},\"config\":{{{kv}}}}}";
    }

    public static string IdPayload(string id) => $"{{\"id\":{JsonString.Of(id)}}}";
    public static string ChatBindPayload(string id, string targetId) => $"{{\"id\":{JsonString.Of(id)},\"targetId\":{JsonString.Of(targetId)}}}";
    public static string LoginStartPayload(string platform) => $"{{\"platform\":{JsonString.Of(platform)}}}";
}

/// <summary>定时日程纯逻辑（at/every/daily/weekly/cron 校验与请求体）。</summary>
public static class Schedules
{
    public const int TitleMax = 120;

    public sealed record TaskItem(string Id, string Title, string Prompt, string Kind, string Status, bool Paused, string? TargetId, string TimingSummary);
    public sealed record View(bool Available, bool CanPause, IReadOnlyList<TaskItem> Tasks);

    public static View Decode(DshJsonValue? value)
    {
        if (value?.AsObject is not { } obj) return new View(false, false, []);
        var tasks = new List<TaskItem>();
        foreach (var item in obj.GetArray("tasks") ?? [])
        {
            if (item.AsObject is not { } o || o.GetNonEmptyString("id") is not { } id) continue;
            var kind = o.GetNonEmptyString("kind") ?? "every";
            var status = o.GetNonEmptyString("status") ?? "active";
            var paused = status == "paused" || o.GetBool("paused") == true;
            var timing = kind switch
            {
                "at" => $"定时 {o.GetNonEmptyString("scheduledAt") ?? "-"}",
                "every" => $"每 {(o.GetLong("everySeconds") ?? 60) / 60} 分钟",
                "daily" => $"每天 {o.GetNonEmptyString("time") ?? "09:00"}",
                "weekly" => $"每周 {o.GetNonEmptyString("time") ?? "09:00"}",
                "cron" => $"Cron {o.GetNonEmptyString("expression") ?? "* * * * *"}",
                _ => kind
            };
            tasks.Add(new TaskItem(id, o.GetString("title") ?? id, o.GetString("prompt") ?? "", kind, status, paused, o.GetNonEmptyString("botId") ?? o.GetNonEmptyString("roomId"), timing));
        }
        return new View(obj.GetBool("available") != false, obj.GetBool("canPause") != false, tasks);
    }

    public static string? ValidateCreate(string title, string prompt, string kind, string value)
    {
        if (string.IsNullOrWhiteSpace(title)) return I18n.Tr("请输入日程标题", "Enter a title");
        if (title.Trim().Length > TitleMax) return I18n.Tr($"标题不能超过 {TitleMax} 字", $"At most {TitleMax} characters");
        if (string.IsNullOrWhiteSpace(prompt)) return I18n.Tr("请输入执行内容", "Enter a prompt");
        if (kind == "every" && (!int.TryParse(value.Trim(), out var mins) || mins <= 0)) return I18n.Tr("请输入正整数分钟数", "Enter a positive minute count");
        if (kind == "cron" && value.Trim().Split(' ', StringSplitOptions.RemoveEmptyEntries).Length != 5) return I18n.Tr("Cron 表达式必须为 5 段", "Cron must have 5 fields");
        return null;
    }

    public static string CreatePayload(string title, string prompt, string kind, string spec, string? botId = null)
    {
        var when = kind switch
        {
            "every" => $"{{\"kind\":\"every\",\"everySeconds\":{int.Parse(spec.Trim(), CultureInfo.InvariantCulture) * 60}}}",
            "daily" => $"{{\"kind\":\"daily\",\"time\":{JsonString.Of(spec.Trim())}}}",
            "cron" => $"{{\"kind\":\"cron\",\"expression\":{JsonString.Of(spec.Trim())}}}",
            _ => $"{{\"kind\":\"at\",\"scheduledAt\":{JsonString.Of(spec.Trim())}}}"
        };
        var botPart = !string.IsNullOrEmpty(botId) ? $",\"botId\":{JsonString.Of(botId)}" : "";
        return $"{{\"title\":{JsonString.Of(title.Trim())},\"prompt\":{JsonString.Of(prompt.Trim())},\"when\":{when}{botPart}}}";
    }

    public static string PausePayload(string id, bool paused) => $"{{\"id\":{JsonString.Of(id)},\"paused\":{(paused ? "true" : "false")}}}";
    public static string DeletePayload(string id) => $"{{\"id\":{JsonString.Of(id)}}}";
}

/// <summary>用量解码与聚合统计（对齐 testdata/dsbot/usage-view.json 与 usage-summary.json 共享夹具）。</summary>
public static class UsageAnalytics
{
    public sealed record Owner(string Key, string Kind, string? Id, string Name, bool Deleted);
    public sealed record Model(string Key, string Provider, string Name);
    public sealed record Row(string Hour, int OwnerIdx, int ModelIdx, int KindIdx, long Input, long CacheRead, long CacheWrite, long Output, long Calls)
    {
        public long TotalTokens => Input + CacheRead + CacheWrite + Output;
    }
    public sealed record UsageView(IReadOnlyList<Owner> Owners, IReadOnlyList<Model> Models, IReadOnlyList<string> Kinds, IReadOnlyList<Row> Rows, string? Now, bool Scanning);
    public sealed record Bucket(long Input, long CacheRead, long CacheWrite, long Output, long Calls)
    {
        public long TotalTokens => Input + CacheRead + CacheWrite + Output;
        public double CacheHitRate => Input + CacheRead > 0 ? (double)CacheRead / (Input + CacheRead) : 0.0;
    }
    public sealed record BotSummary(string BotId, Bucket Day, Bucket Week, Bucket Month, bool Scanning);
    public sealed record RankItem(string Label, long TotalTokens, long Calls);

    public static UsageView? DecodeView(DshJsonValue? value)
    {
        if (value?.AsObject is not { } obj) return null;
        var owners = (obj.GetArray("owners") ?? []).Select(v => v.AsObject).Where(o => o is not null)
            .Select(o => new Owner(o!.GetString("key") ?? "", o.GetString("kind") ?? "other", o.GetNonEmptyString("id"), o.GetNonEmptyString("name") ?? o.GetString("key") ?? "Other", o.GetBool("deleted") == true)).ToList();
        var models = (obj.GetArray("models") ?? []).Select(v => v.AsObject).Where(o => o is not null)
            .Select(o => new Model(o!.GetString("key") ?? "", o.GetString("provider") ?? "", o.GetNonEmptyString("name") ?? o.GetString("key") ?? "Model")).ToList();
        var kinds = obj.GetStringList("kinds");
        var rows = new List<Row>();
        foreach (var r in obj.GetArray("rows") ?? [])
        {
            if (r.AsArray is not { Count: >= 9 } a) continue;
            rows.Add(new Row(
                a[0].AsString ?? "",
                (a[1] as DshJsonNumber)?.AsInt ?? 0,
                (a[2] as DshJsonNumber)?.AsInt ?? 0,
                (a[3] as DshJsonNumber)?.AsInt ?? 0,
                (a[4] as DshJsonNumber)?.AsLong ?? 0,
                (a[5] as DshJsonNumber)?.AsLong ?? 0,
                (a[6] as DshJsonNumber)?.AsLong ?? 0,
                (a[7] as DshJsonNumber)?.AsLong ?? 0,
                (a[8] as DshJsonNumber)?.AsLong ?? 0));
        }
        return new UsageView(owners, models, kinds, rows, obj.GetNonEmptyString("now"), obj.GetBool("scanning") == true);
    }

    public static BotSummary? DecodeSummary(DshJsonValue? value)
    {
        if (value?.AsObject is not { } obj) return null;
        static Bucket ReadBucket(DshJsonObject? b) => new(
            b?.GetLong("input") ?? 0, b?.GetLong("cacheRead") ?? 0, b?.GetLong("cacheWrite") ?? 0, b?.GetLong("output") ?? 0, b?.GetLong("calls") ?? 0);
        return new BotSummary(
            obj.GetNonEmptyString("botId") ?? "",
            ReadBucket(obj.GetObject("day")),
            ReadBucket(obj.GetObject("week")),
            ReadBucket(obj.GetObject("month")),
            obj.GetBool("scanning") == true);
    }

    public static IReadOnlyList<RankItem> RankByOwner(UsageView view, int topN = 8)
    {
        var totals = new Dictionary<int, (long Tokens, long Calls)>();
        foreach (var row in view.Rows)
        {
            totals.TryGetValue(row.OwnerIdx, out var cur);
            totals[row.OwnerIdx] = (cur.Tokens + row.TotalTokens, cur.Calls + row.Calls);
        }
        return totals
            .OrderByDescending(kv => kv.Value.Tokens)
            .Take(topN)
            .Select(kv => new RankItem(
                kv.Key >= 0 && kv.Key < view.Owners.Count ? view.Owners[kv.Key].Name : $"#{kv.Key}",
                kv.Value.Tokens,
                kv.Value.Calls))
            .ToList();
    }

    public static IReadOnlyList<RankItem> RankByModel(UsageView view, int topN = 8)
    {
        var totals = new Dictionary<int, (long Tokens, long Calls)>();
        foreach (var row in view.Rows)
        {
            totals.TryGetValue(row.ModelIdx, out var cur);
            totals[row.ModelIdx] = (cur.Tokens + row.TotalTokens, cur.Calls + row.Calls);
        }
        return totals
            .OrderByDescending(kv => kv.Value.Tokens)
            .Take(topN)
            .Select(kv => new RankItem(
                kv.Key >= 0 && kv.Key < view.Models.Count ? view.Models[kv.Key].Name : $"#{kv.Key}",
                kv.Value.Tokens,
                kv.Value.Calls))
            .ToList();
    }

    public static string UsagePayload(string timeZone) => $"{{\"timeZone\":{JsonString.Of(timeZone)}}}";
}
