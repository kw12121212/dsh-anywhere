using System.Text.RegularExpressions;

namespace Dsh.Core;

/// <summary>
/// 团队侧栏分组解码、名称校验与请求体构造（与 TeamSections.kt / TeamSections.swift 对齐）。
/// </summary>
public static partial class TeamSections
{
    public sealed record Section(string Id, string Name, bool Collapsed, string? Color);

    public const int NameMax = 32;

    [GeneratedRegex("""^["'“”「『《]+|["'“”」』》]+$""")]
    private static partial Regex QuoteEdgeRegex();

    [GeneratedRegex(@"\s+")]
    private static partial Regex MultiSpaceRegex();

    public static IReadOnlyList<Section> Decode(DshJsonObject? state)
    {
        var arr = state?.GetArray("sections");
        if (arr is null) return [];
        var seen = new HashSet<string>(StringComparer.Ordinal);
        var list = new List<Section>();
        foreach (var v in arr)
        {
            if (v.AsObject is not { } o) continue;
            var id = o.GetNonEmptyString("id");
            if (id is null || !seen.Add(id)) continue;
            list.Add(new Section(
                id,
                o.GetString("name") ?? I18n.Tr("未命名分组", "Untitled section"),
                o.GetBool("collapsed") == true,
                o.GetString("color")));
        }
        return list;
    }

    public static string Clean(string name)
    {
        var unquoted = QuoteEdgeRegex().Replace(name.Trim(), "").Trim();
        var collapsed = MultiSpaceRegex().Replace(unquoted, " ");
        return collapsed.Length > NameMax ? collapsed[..NameMax] : collapsed;
    }

    public static string? NameProblem(IReadOnlyList<Section> sections, string name, string? selfId = null)
    {
        var next = Clean(name);
        if (next.Length == 0) return I18n.Tr("请输入分组名称", "Enter a section name");
        var key = next.Trim().ToLowerInvariant();
        if (sections.Any(s => s.Id != selfId && s.Name.Trim().ToLowerInvariant() == key))
        {
            return I18n.Tr($"已有同名分组「{next}」", $"Another section is already called \"{next}\"");
        }
        return null;
    }

    public static IReadOnlyList<string> Move(IReadOnlyList<string> ids, int from, int to)
    {
        if (from < 0 || from >= ids.Count || to < 0 || to >= ids.Count || from == to) return ids;
        var next = ids.ToList();
        var moved = next[from];
        next.RemoveAt(from);
        next.Insert(to, moved);
        return next;
    }

    public static bool IsPermutation(IReadOnlyList<string> current, IReadOnlyList<string> next) =>
        next.Count == current.Count &&
        new HashSet<string>(next, StringComparer.Ordinal).Count == next.Count &&
        new HashSet<string>(next, StringComparer.Ordinal).SetEquals(current);

    public static int TargetIndex(int from, double offset, double rowHeight, int count)
    {
        if (count <= 0 || rowHeight <= 0) return from;
        var shift = (int)Math.Round(offset / rowHeight, MidpointRounding.AwayFromZero);
        return Math.Clamp(from + shift, 0, count - 1);
    }

    public static class Requests
    {
        public static string Create(string name)
        {
            var cleaned = Clean(name);
            return cleaned.Length == 0 ? "{}" : $"{{\"name\":{JsonString.Of(cleaned)}}}";
        }

        public static string Rename(string id, string name) =>
            $"{{\"id\":{JsonString.Of(id)},\"name\":{JsonString.Of(Clean(name))}}}";

        public static string Collapse(string id, bool collapsed) =>
            $"{{\"id\":{JsonString.Of(id)},\"collapsed\":{(collapsed ? "true" : "false")}}}";

        public static string Order(IReadOnlyList<string> ids) =>
            $"{{\"ids\":[{string.Join(",", ids.Select(JsonString.Of))}]}}";

        public static string Delete(string id) =>
            $"{{\"id\":{JsonString.Of(id)}}}";

        public static string MoveEntry(string entryId, string? sectionId) =>
            $"{{\"id\":{JsonString.Of(entryId)},\"sectionId\":{(sectionId is null ? "null" : JsonString.Of(sectionId))}}}";
    }
}
