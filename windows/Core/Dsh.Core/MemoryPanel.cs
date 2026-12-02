namespace Dsh.Core;

/// <summary>
/// 记忆面板纯逻辑（与 MemoryPanel.kt / MemoryPanel.swift 及 memory-*.json 共享夹具对齐）。
/// 记忆正文仅用于界面显示，绝不写入日志。
/// </summary>
public static class MemoryPanel
{
    public const int EntryMaxDefault = 300;
    public const int AskMax = 2000;

    public sealed record Entry(string Id, string Scope, string? Topic, string Text, string? Added, string? By, string? Until, bool Pinned, bool Expired);
    public sealed record Place(string Key, string Kind, string Name);
    public sealed record TidyInfo(string Scope, string Batch, int Merged, int Moved, int Retired);
    public sealed record View(IReadOnlyList<Entry> Entries, int EntryLimit, IReadOnlyList<Place> Places, TidyInfo? Tidy);
    public sealed record HistoryRow(string Id, string Time, string Op, string Scope, string Text, string? By, bool Restored);
    public sealed record HistoryPage(IReadOnlyList<HistoryRow> Rows, string? MoreCursor);

    public static View DecodeView(DshJsonValue? value)
    {
        if (value?.AsObject is not { } obj) return new View([], EntryMaxDefault, [], null);
        var entries = (obj.GetArray("entries") ?? [])
            .Select(v => v.AsObject)
            .Where(o => o is not null && o.GetNonEmptyString("text") is not null)
            .Select(o => new Entry(
                o!.GetNonEmptyString("id") ?? "",
                o.GetNonEmptyString("scope") ?? "own",
                o.GetNonEmptyString("topic"),
                o.GetString("text") ?? "",
                o.GetNonEmptyString("added"),
                o.GetNonEmptyString("by"),
                o.GetNonEmptyString("until"),
                o.GetBool("pinned") == true,
                o.GetBool("expired") == true))
            .OrderByDescending(e => e.Pinned)
            .ToList();

        var places = (obj.GetArray("places") ?? [])
            .Select(v => v.AsObject)
            .Where(o => o is not null && o.GetNonEmptyString("key") is not null)
            .Select(o => new Place(o!.GetNonEmptyString("key")!, o.GetNonEmptyString("kind") ?? "bot", o.GetNonEmptyString("name") ?? o.GetNonEmptyString("key")!))
            .ToList();

        TidyInfo? tidy = null;
        if (obj.GetObject("tidy") is { } t && t.GetNonEmptyString("batch") is { } batch)
        {
            tidy = new TidyInfo(t.GetNonEmptyString("scope") ?? "own", batch, t.GetInt("merged") ?? 0, t.GetInt("moved") ?? 0, t.GetInt("retired") ?? 0);
        }

        var limit = obj.GetObject("limits")?.GetInt("entry") ?? EntryMaxDefault;
        return new View(entries, limit, places, tidy);
    }

    public static HistoryPage DecodeHistory(DshJsonValue? value)
    {
        if (value?.AsObject is not { } obj) return new HistoryPage([], null);
        var rows = (obj.GetArray("rows") ?? [])
            .Select(v => v.AsObject)
            .Where(o => o is not null && o.GetNonEmptyString("id") is not null)
            .Select(o => new HistoryRow(
                o!.GetNonEmptyString("id")!,
                o.GetString("time") ?? "",
                o.GetString("op") ?? "",
                o.GetString("scope") ?? "own",
                o.GetString("text") ?? "",
                o.GetNonEmptyString("by"),
                o.GetBool("restored") == true))
            .ToList();
        return new HistoryPage(rows, obj.GetNonEmptyString("more"));
    }

    public static string? ValidateEntry(string text, int max = EntryMaxDefault)
    {
        var t = text.Trim();
        if (t.Length == 0) return I18n.Tr("请输入记忆内容", "Enter memory text");
        if (t.Length > max) return I18n.Tr($"记忆条目不能超过 {max} 字", $"At most {max} characters");
        return null;
    }

    public static string OwnerPart(string? botId, string? roomId) =>
        botId is not null ? $"\"botId\":{JsonString.Of(botId)}"
        : roomId is not null ? $"\"roomId\":{JsonString.Of(roomId)}"
        : "\"scope\":\"team\"";

    public static string ViewPayload(string? botId, string? roomId) => "{" + OwnerPart(botId, roomId) + "}";
    public static string AskPayload(string? botId, string? roomId, string question) => "{" + OwnerPart(botId, roomId) + $",\"question\":{JsonString.Of(question.Trim())}}}";
    public static string AddPayload(string? botId, string? roomId, string scope, string text) => "{" + OwnerPart(botId, roomId) + $",\"scope\":{JsonString.Of(scope)},\"text\":{JsonString.Of(text.Trim())}}}";
    public static string EditPayload(string? botId, string? roomId, string id, string text) => "{" + OwnerPart(botId, roomId) + $",\"id\":{JsonString.Of(id)},\"text\":{JsonString.Of(text.Trim())}}}";
    public static string PinPayload(string? botId, string? roomId, string id, bool pinned) => "{" + OwnerPart(botId, roomId) + $",\"id\":{JsonString.Of(id)},\"pinned\":{(pinned ? "true" : "false")}}}";
    public static string MovePayload(string? botId, string? roomId, string id, string toKey) => "{" + OwnerPart(botId, roomId) + $",\"id\":{JsonString.Of(id)},\"to\":{JsonString.Of(toKey)}}}";
    public static string ForgetPayload(string? botId, string? roomId, string id) => "{" + OwnerPart(botId, roomId) + $",\"id\":{JsonString.Of(id)}}}";
    public static string HistoryPayload(string? botId, string? roomId, string? before = null) =>
        before is not null ? "{" + OwnerPart(botId, roomId) + $",\"before\":{JsonString.Of(before)}}}" : "{" + OwnerPart(botId, roomId) + "}";
    public static string RestorePayload(string? botId, string? roomId, string historyId) => "{" + OwnerPart(botId, roomId) + $",\"id\":{JsonString.Of(historyId)}}}";
    public static string TidyUndoPayload(string? botId, string? roomId, string batch) => "{" + OwnerPart(botId, roomId) + $",\"batch\":{JsonString.Of(batch)}}}";
}
