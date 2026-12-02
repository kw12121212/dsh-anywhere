namespace Dsh.Core;

/// <summary>
/// 团队 DSH Agent 与成员 Agent 纯逻辑（与 DshAgents.kt / DshAgents.swift 对齐）。
/// </summary>
public static class DshAgents
{
    public const int TitleMax = 80;
    public const string Capability = "agents";

    public sealed record Agent(string Id, string Name, IReadOnlyList<string> Sessions, long? CreatedAt)
    {
        public string? CurrentSession => Sessions.Count > 0 ? Sessions[^1] : null;
    }

    public static IReadOnlyList<Agent> Agents(DshJsonObject? state)
    {
        if (state is null || !state.TryGetValue("agents", out var raw)) return [];
        IEnumerable<DshJsonValue> items = raw switch
        {
            DshJsonArray arr => arr.Items,
            DshJsonObject obj => obj.Entries.Select(e => e.Value),
            _ => []
        };
        var output = new List<Agent>();
        foreach (var item in items)
        {
            if (item.AsObject is not { } o || o.GetNonEmptyString("id") is not { } id) continue;
            output.Add(new Agent(id, o.GetNonEmptyString("name") ?? "DSH Agent", o.GetStringList("sessions"), o.GetLong("createdAt")));
        }
        return output;
    }

    public static bool Running(DshJsonObject? state, string id) =>
        state?.GetObject("work")?.GetObject("agents")?.GetObject(id) is not null;

    public static bool CanAdd(Capabilities caps, DshJsonObject? state) =>
        caps.Has(Capability) && state is not null && Agents(state).Count == 0;

    public static string? TitleProblem(string title)
    {
        var trimmed = title.Trim();
        if (trimmed.Length == 0) return I18n.Tr("请输入会话标题", "Enter a session title");
        if (trimmed.Length > TitleMax) return I18n.Tr($"标题不能超过 {TitleMax} 字", $"At most {TitleMax} characters");
        return null;
    }

    public static string AgentAddPayload(string? botId = null) =>
        botId is not null ? $"{{\"botId\":{JsonString.Of(botId)}}}" : "{}";
    public static string AgentSessionPayload(string agentId, string sessionId) =>
        $"{{\"agentId\":{JsonString.Of(agentId)},\"sessionId\":{JsonString.Of(sessionId)}}}";
    public static string AgentRenamePayload(string agentId, string title) =>
        $"{{\"agentId\":{JsonString.Of(agentId)},\"title\":{JsonString.Of(title.Trim())}}}";
    public static string AgentIdPayload(string agentId) => $"{{\"agentId\":{JsonString.Of(agentId)}}}";
    public static string AgentChatPayload(string agentId, string text) =>
        $"{{\"agentId\":{JsonString.Of(agentId)},\"text\":{JsonString.Of(text)}}}";
}

/// <summary>
/// 本地 Agent 解码、校验、参数切分与请求体构造（与 LocalAgents.kt / LocalAgents.swift 对齐）。
/// </summary>
public static class LocalAgents
{
    public const int NameMax = 40;

    public static readonly IReadOnlySet<string> SlowEndpoints = new HashSet<string>(StringComparer.Ordinal)
    {
        "local-agents", "local-agent-refresh", "local-agent-models", "local-agent-add"
    };

    public sealed record Detected(string Route, string Name, string? Path, string? Version, string? SignIn, bool? SignedIn);
    public sealed record Custom(string Id, string Name, string Command, IReadOnlyList<string> Args, string? Route, bool Available);
    public sealed record View(bool Available, IReadOnlyList<Detected> DetectedList, IReadOnlyList<Custom> CustomList);
    public sealed record Model(string Id, string Name);

    public static View? Decode(DshJsonValue? value)
    {
        if (value?.AsObject is not { } obj) return null;
        var detected = (obj.GetArray("detected") ?? [])
            .Select(v => v.AsObject)
            .Where(o => o is not null && o.GetNonEmptyString("route") is not null)
            .Select(o => new Detected(
                o!.GetNonEmptyString("route")!,
                o.GetString("name") ?? o.GetNonEmptyString("route")!,
                o.GetNonEmptyString("path"),
                o.GetNonEmptyString("version"),
                o.GetNonBlankString("signIn"),
                o.GetBool("signedIn")))
            .ToList();
        var custom = (obj.GetArray("custom") ?? [])
            .Select(v => v.AsObject)
            .Where(o => o is not null && o.GetNonEmptyString("id") is not null)
            .Select(o => new Custom(
                o!.GetNonEmptyString("id")!,
                o.GetString("name") ?? o.GetNonEmptyString("id")!,
                o.GetString("command") ?? "",
                o.GetStringList("args"),
                o.GetNonEmptyString("route"),
                o.GetBool("available") != false))
            .ToList();
        return new View(obj.GetBool("available") != false, detected, custom);
    }

    public static IReadOnlyList<Model> DecodeModels(DshJsonValue? value)
    {
        var arr = value?.AsObject?.GetArray("models") ?? value?.AsArray;
        if (arr is null) return [];
        var output = new List<Model>();
        foreach (var item in arr)
        {
            if (item.AsString is { Length: > 0 } s) output.Add(new Model(s, s));
            else if (item.AsObject is { } o && o.GetNonEmptyString("id") is { } id)
            {
                output.Add(new Model(id, o.GetNonEmptyString("name") ?? id));
            }
        }
        return output;
    }

    public static string? ValidateCustom(string name, string command)
    {
        var n = name.Trim();
        var c = command.Trim();
        if (n.Length == 0) return I18n.Tr("请输入 Agent 名称", "Enter an Agent name");
        if (n.Length > NameMax) return I18n.Tr($"名称不能超过 {NameMax} 字", $"At most {NameMax} characters");
        if (c.Length == 0) return I18n.Tr("请输入启动命令", "Enter a command");
        return null;
    }

    public static IReadOnlyList<string> SplitArgs(string raw) =>
        raw.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries);

    public static string ModelsPayload(string route) => $"{{\"route\":{JsonString.Of(route)}}}";

    public static string AddPayload(string name, string command, IReadOnlyList<string> args) =>
        $"{{\"name\":{JsonString.Of(name.Trim())},\"command\":{JsonString.Of(command.Trim())},\"args\":[{string.Join(",", args.Select(JsonString.Of))}]}}";

    public static string UpdatePayload(string id, string name, string command, IReadOnlyList<string> args) =>
        $"{{\"id\":{JsonString.Of(id)},\"name\":{JsonString.Of(name.Trim())},\"command\":{JsonString.Of(command.Trim())},\"args\":[{string.Join(",", args.Select(JsonString.Of))}]}}";

    public static string RemovePayload(string id) => $"{{\"id\":{JsonString.Of(id)}}}";
}
