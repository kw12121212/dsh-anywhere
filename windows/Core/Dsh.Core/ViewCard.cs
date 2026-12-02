namespace Dsh.Core;

/// <summary>
/// show_view 蓝图校验与公式环境求值（与 android/core ViewCard.kt / macOS ViewCard.swift 对齐）：
/// 深度 <= 8、节点 <= 64、子节点 <= 16、表格 <= 8 列 50 行、图表 <= 8 序列 50 点（donut 单序列）、整卡 <= 64000 字符；
/// 任何校验不通过均返回 Invalid 降级为只读摘要，绝不抛异常。
/// </summary>
public static class ViewCard
{
    public const int MaxDepth = 8;
    public const int MaxNodes = 64;
    public const int MaxChildren = 16;
    public const int MaxText = 2000;
    public const int MaxColumns = 8;
    public const int MaxRows = 50;
    public const int MaxSeries = 8;
    public const int MaxPoints = 50;

    public static readonly IReadOnlySet<string> ChartKinds = new HashSet<string>(StringComparer.Ordinal)
    {
        "bar", "hbar", "line", "area", "donut"
    };

    private static readonly HashSet<string> KnownTypes = new(StringComparer.Ordinal)
    {
        "stack", "row", "text", "metric", "table", "chart", "progress", "callout", "sources", "html",
        "slider", "choice", "toggle", "number", "options", "confirm", "form", "submit"
    };

    public sealed record Blueprint(string SessionId, string Id, string? Title, DshJsonObject Root, bool Interactive);

    public abstract record Decoded
    {
        public sealed record Ok(Blueprint Blueprint) : Decoded;
        public sealed record Invalid(string SessionId, string? Id, string? Title, string Reason) : Decoded;
    }

    public static Decoded Decode(string sessionId, DshJsonValue? entry)
    {
        if (entry?.AsObject is not { } o) return new Decoded.Invalid(sessionId, null, null, "not an object");
        var id = o.GetNonEmptyString("id");
        var title = o.GetNonBlankString("title")?.Trim();
        if (id is null) return new Decoded.Invalid(sessionId, null, title, "missing id");
        var view = o.GetObject("view");
        if (view is null) return new Decoded.Invalid(sessionId, id, title, "missing view");
        if (DshJson.Encode(view).Length > Cards.MaxChars) return new Decoded.Invalid(sessionId, id, title, "view too large");

        var nodeCount = 0;
        var interactive = false;
        var error = ValidateNode(view, 1, ref nodeCount, ref interactive);
        return error is null
            ? new Decoded.Ok(new Blueprint(sessionId, id, title, view, interactive))
            : new Decoded.Invalid(sessionId, id, title, error);
    }

    public static Dictionary<string, object> BuildEnv(DshJsonObject root, IReadOnlyDictionary<string, object> inputs)
    {
        var env = new Dictionary<string, object>(inputs, StringComparer.Ordinal);
        if (root.GetObject("let") is { } lets)
        {
            foreach (var (k, v) in lets.Entries)
            {
                if (v.AsString is { Length: > 0 } expr)
                {
                    try { env[k] = ViewFormula.Evaluate(expr, env); }
                    catch { env[k] = 0.0; }
                }
            }
        }
        return env;
    }

    public static object? ResolveValue(DshJsonValue? node, IReadOnlyDictionary<string, object> env)
    {
        if (node is null || node.IsNull) return null;
        if (node is DshJsonObject obj && obj.GetString("=") is { } formula)
        {
            try { return ViewFormula.Evaluate(formula, env); }
            catch { return null; }
        }
        return node switch
        {
            DshJsonString s => s.Value,
            DshJsonBool b => b.Value,
            DshJsonNumber n => n.AsDouble ?? 0.0,
            _ => null
        };
    }

    private static string? ValidateNode(DshJsonObject node, int depth, ref int nodeCount, ref bool interactive)
    {
        if (depth > MaxDepth) return "view too deep";
        if (++nodeCount > MaxNodes) return "too many nodes";

        var type = node.GetNonEmptyString("type");
        if (type is null || !KnownTypes.Contains(type)) return $"unknown node type: {type ?? "null"}";

        if (type is "slider" or "choice" or "toggle" or "number" or "options" or "confirm" or "form" or "submit")
        {
            interactive = true;
        }

        if (type is "stack" or "row")
        {
            var children = node.GetArray("children");
            if (children is null) return $"{type} missing children";
            if (children.Count > MaxChildren) return "too many children";
            foreach (var ch in children)
            {
                if (ch.AsObject is not { } chObj) return "child is not an object";
                var err = ValidateNode(chObj, depth + 1, ref nodeCount, ref interactive);
                if (err is not null) return err;
            }
        }
        else if (type == "chart")
        {
            var kind = node.GetNonEmptyString("kind");
            if (kind is null || !ChartKinds.Contains(kind)) return $"invalid chart kind: {kind ?? "null"}";
            var cats = node.GetArray("categories");
            var series = node.GetArray("series");
            if (cats is null || cats.Count == 0 || cats.Count > MaxPoints) return "invalid chart categories";
            if (series is null || series.Count == 0 || series.Count > MaxSeries) return "invalid chart series";
            if (kind == "donut" && series.Count != 1) return "donut chart requires single series";
            foreach (var s in series)
            {
                var vals = s.AsObject?.GetArray("values");
                if (vals is null || vals.Count != cats.Count) return "chart series length mismatch";
            }
        }
        else if (type == "table")
        {
            var cols = node.GetArray("columns");
            var rows = node.GetArray("rows");
            if (cols is null || cols.Count == 0 || cols.Count > MaxColumns) return "invalid table columns";
            if (rows is not null && rows.Count > MaxRows) return "too many table rows";
        }
        else if (type == "text" && (node.GetString("text")?.Length ?? 0) > MaxText)
        {
            return "text too long";
        }

        return null;
    }
}
