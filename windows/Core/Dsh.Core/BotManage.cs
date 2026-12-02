namespace Dsh.Core;

/// <summary>
/// Bot 详情与设置（与 BotManage.kt / BotManage.swift 对齐）。
/// </summary>
public static class BotManage
{
    public const int NameMax = 40;
    public const int RoleMax = 24;

    public static readonly IReadOnlyList<string> Shapes =
    [
        "whale", "star", "moon", "wave", "squircle", "zed", "hex", "gumdrop", "peanut", "saucer",
        "bunny", "kitty", "beacon", "plus", "magnet", "acorn", "pebbles", "cushion", "ring", "gem"
    ];

    public static readonly IReadOnlyList<string> Colors =
    [
        "black", "brown", "red", "orange", "yellow", "green", "cyan", "blue", "violet", "magenta", "gray", "aurora"
    ];

    public static readonly IReadOnlyList<string> Permissions = ["auto", "ask", "safe", "readonly"];

    public sealed record Profile(
        string Id,
        string Name,
        string Role,
        string Instructions,
        string? Model,
        string? Effort,
        string? Permission,
        string? Shape,
        string? Color,
        bool IsMain,
        bool IsPrivate,
        bool Pinned,
        bool Hidden);

    public static Profile? ProfileOf(DshJsonObject? state, string id)
    {
        if (state is null) return null;
        var mains = state.GetStringList("mainBotIds");
        var bot = (state.GetArray("bots") ?? []).Select(v => v.AsObject).FirstOrDefault(o => o?.GetString("id") == id);
        if (bot is null) return null;
        var look = bot.GetObject("look");
        return new Profile(
            Id: id,
            Name: bot.GetString("name") ?? id,
            Role: bot.GetString("role") ?? "",
            Instructions: bot.GetString("instructions") ?? "",
            Model: bot.GetNonEmptyString("model") ?? bot.GetNonEmptyString("appliedModel"),
            Effort: bot.GetNonEmptyString("effort") ?? bot.GetNonEmptyString("reasoningEffort"),
            Permission: bot.GetNonEmptyString("permission"),
            Shape: look?.GetNonEmptyString("shape") ?? bot.GetNonEmptyString("shape"),
            Color: bot.GetNonEmptyString("color") ?? look?.GetNonEmptyString("color"),
            IsMain: mains.Contains(id),
            IsPrivate: bot.GetBool("private") == true,
            Pinned: bot.GetBool("pinned") == true,
            Hidden: bot.GetBool("hidden") == true);
    }

    public static IReadOnlyList<string> AvailableModels(DshJsonObject? state)
    {
        var list = new List<string>();
        foreach (var item in state?.GetArray("models") ?? [])
        {
            var r = item.AsString ?? item.AsObject?.GetNonEmptyString("ref") ?? item.AsObject?.GetNonEmptyString("id");
            if (!string.IsNullOrEmpty(r) && !list.Contains(r)) list.Add(r);
        }
        return list;
    }

    public static string? NameProblem(DshJsonObject? state, string name, string? selfId = null)
    {
        var trimmed = name.Trim();
        if (trimmed.Length == 0) return I18n.Tr("请输入 Bot 名称", "Enter a Bot name");
        if (trimmed.Length > NameMax) return I18n.Tr($"名称不能超过 {NameMax} 字", $"At most {NameMax} characters");
        var conflict = (state?.GetArray("bots") ?? []).Select(v => v.AsObject)
            .Any(b => b is not null && b.GetString("id") != selfId &&
                      string.Equals(b.GetString("name")?.Trim(), trimmed, StringComparison.OrdinalIgnoreCase));
        return conflict ? I18n.Tr($"已有同名 Bot「{trimmed}」", $"A Bot named \"{trimmed}\" already exists") : null;
    }

    public static string CreateBotPayload(string name, string role, string instructions, string? model = null, string? permission = null, string? color = null, string? shape = null, bool isPrivate = false)
    {
        var parts = new List<string>
        {
            $"\"name\":{JsonString.Of(name.Trim())}",
            $"\"role\":{JsonString.Of(role.Trim())}",
            $"\"instructions\":{JsonString.Of(instructions)}",
            $"\"private\":{(isPrivate ? "true" : "false")}"
        };
        if (!string.IsNullOrEmpty(model)) parts.Add($"\"model\":{JsonString.Of(model)}");
        if (!string.IsNullOrEmpty(permission)) parts.Add($"\"permission\":{JsonString.Of(permission)}");
        if (!string.IsNullOrEmpty(color)) parts.Add($"\"color\":{JsonString.Of(color)}");
        if (!string.IsNullOrEmpty(shape)) parts.Add($"\"look\":{{\"shape\":{JsonString.Of(shape)}}}");
        return "{" + string.Join(",", parts) + "}";
    }

    public static string UpdateBotPayload(string id, IReadOnlyDictionary<string, string> rawJsonFields)
    {
        var parts = new List<string> { $"\"id\":{JsonString.Of(id)}" };
        foreach (var (k, v) in rawJsonFields) parts.Add($"{JsonString.Of(k)}:{v}");
        return "{" + string.Join(",", parts) + "}";
    }

    public static string DuplicateBotPayload(string id) => $"{{\"id\":{JsonString.Of(id)}}}";
    public static string DeleteBotPayload(string id) => $"{{\"id\":{JsonString.Of(id)}}}";
    public static string SetMainPayload(string id, bool main) => $"{{\"id\":{JsonString.Of(id)},\"main\":{(main ? "true" : "false")}}}";
    public static string SetFlagsPayload(string id, bool? pinned = null, bool? hidden = null)
    {
        var parts = new List<string> { $"\"id\":{JsonString.Of(id)}" };
        if (pinned.HasValue) parts.Add($"\"pinned\":{(pinned.Value ? "true" : "false")}");
        if (hidden.HasValue) parts.Add($"\"hidden\":{(hidden.Value ? "true" : "false")}");
        return "{" + string.Join(",", parts) + "}";
    }
    public static string EffortsPayload(string model) => $"{{\"model\":{JsonString.Of(model)}}}";
}
