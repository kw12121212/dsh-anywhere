using System.Text.RegularExpressions;

namespace Dsh.Core;

/// <summary>
/// 模型与服务商（对齐 DS-Bot 0.4.3 provider-detail / provider-save 与 0.3.10 回退，
/// 以及 local-&lt;cli&gt;@&lt;profileId&gt; 本地路由判定）。API key 只进请求体，绝不回显或写日志。
/// </summary>
public static partial class ModelProviders
{
    public const int MaxModels = 500;
    public const int NameMax = 80;

    private static readonly HashSet<string> AgentClis = new(StringComparer.Ordinal)
    {
        "devin-cli", "claude-code", "codex-cli", "cursor-cli", "copilot-cli", "gemini-cli", "antigravity",
        "opencode", "cline", "kilo", "goose", "grok-cli", "kimi-cli", "qwen-code", "codebuddy", "qoder",
        "minimax-code", "glm-cli", "kiro-cli", "factory-droid", "auggie", "mistral-vibe", "junie", "iflow"
    };

    [GeneratedRegex(@"^[a-z0-9][a-z0-9_-]{0,31}$")]
    private static partial Regex ProfileIdRegex();

    public sealed record ModelRef(string Id, string Ref, string Name);
    public sealed record KeyInfo(bool Configured, bool Writable);
    public sealed record Provider(
        string Id,
        string Name,
        IReadOnlyList<ModelRef> Models,
        IReadOnlyList<ModelRef> DeclaredModels,
        bool Refreshable,
        KeyInfo? Key,
        bool Removable,
        bool Custom,
        string? Error);
    public sealed record Addable(string Id, string Name);
    public sealed record View(bool Available, IReadOnlyList<Provider> Providers, IReadOnlyList<Addable> AddableList, IReadOnlyList<string> Protocols, string? RevisionJson);
    public sealed record ProviderDetail(string Id, string RevisionJson, IReadOnlyList<DshJsonObject> UserModels);

    /// <summary>
    /// 是否本地 Agent 路由（对齐 android/core 0.4.3）：local-acp-*、local-&lt;已知 CLI&gt; 或
    /// local-&lt;已知 CLI&gt;@&lt;profileId&gt;；不会把自定义服务商 local-ollama 误判为本地 Agent。
    /// </summary>
    public static bool IsLocalRoute(string? modelRef)
    {
        if (string.IsNullOrEmpty(modelRef)) return false;
        var slash = modelRef.IndexOf('/');
        var route = slash >= 0 ? modelRef[..slash] : modelRef;
        if (route.StartsWith("local-acp-", StringComparison.Ordinal)) return route.Length > "local-acp-".Length;
        if (!route.StartsWith("local-", StringComparison.Ordinal)) return false;

        var cliPart = route["local-".Length..];
        var at = cliPart.IndexOf('@');
        if (at >= 0)
        {
            if (cliPart.IndexOf('@', at + 1) >= 0) return false; // 只能有一个 @
            var baseCli = cliPart[..at];
            var profileId = cliPart[(at + 1)..];
            return AgentClis.Contains(baseCli) && ProfileIdRegex().IsMatch(profileId);
        }
        return AgentClis.Contains(cliPart);
    }

    public static View? Decode(DshJsonValue? value)
    {
        if (value?.AsObject is not { } o) return null;
        if (o.GetBool("available") == false) return new View(false, [], [], [], null);
        var providers = new List<Provider>();
        foreach (var item in o.GetArray("providers") ?? [])
        {
            if (item.AsObject is not { } p || p.GetNonEmptyString("id") is not { } id) continue;
            var k = p.GetObject("key");
            providers.Add(new Provider(
                id,
                p.GetNonEmptyString("name") ?? id,
                ReadRefs(p, "models", id),
                ReadRefs(p, "declaredModels", id),
                p.GetBool("refreshable") == true,
                k is not null ? new KeyInfo(k.GetBool("configured") == true, k.GetBool("writable") != false) : null,
                p.GetBool("removable") == true,
                p.GetBool("custom") == true,
                p.GetNonEmptyString("error")));
        }
        var addable = (o.GetArray("addable") ?? [])
            .Select(v => v.AsObject)
            .Where(a => a is not null && a.GetNonEmptyString("id") is not null)
            .Select(a => new Addable(a!.GetNonEmptyString("id")!, a.GetNonEmptyString("name") ?? a.GetNonEmptyString("id")!))
            .OrderBy(a => a.Name, StringComparer.OrdinalIgnoreCase)
            .ToList();
        var revVal = o["revision"];
        var revJson = revVal is DshJsonNumber or DshJsonString ? DshJson.Encode(revVal) : null;
        return new View(true, providers, addable, o.GetStringList("protocols"), revJson);
    }

    public static ProviderDetail? DecodeDetail(DshJsonValue? value)
    {
        if (value?.AsObject is not { } obj) return null;
        var id = obj.GetNonEmptyString("id");
        if (id is null) return null;
        var revVal = obj["revision"];
        var revJson = revVal is DshJsonNumber or DshJsonString ? DshJson.Encode(revVal) : "0";
        var userModels = (obj.GetObject("models")?.GetArray("user") ?? [])
            .Select(v => v.AsObject)
            .Where(o => o is not null && o.GetNonEmptyString("id") is not null)
            .Select(o => o!)
            .ToList();
        return new ProviderDetail(id, revJson, userModels);
    }

    /// <summary>
    /// DS-Bot 0.4.3 整表物化：保留 detail.UserModels 中已存条目对象，新勾选的 id 生成标准条目，产出 provider-save 请求体。
    /// </summary>
    public static string ProviderSaveModelsPayload(ProviderDetail detail, IReadOnlyList<string> selectedModelIds)
    {
        var existingById = detail.UserModels.ToDictionary(m => m.GetNonEmptyString("id")!, m => m, StringComparer.Ordinal);
        var materialized = new List<string>();
        var seen = new HashSet<string>(StringComparer.Ordinal);
        foreach (var rawId in selectedModelIds)
        {
            var id = rawId.Trim();
            if (id.Length == 0 || !seen.Add(id)) continue;
            if (existingById.TryGetValue(id, out var existing))
            {
                materialized.Add(DshJson.Encode(existing));
            }
            else
            {
                materialized.Add($"{{\"id\":{JsonString.Of(id)}}}");
            }
        }
        return $"{{\"provider\":{JsonString.Of(detail.Id)},\"revision\":{detail.RevisionJson},\"patch\":{{\"models\":[{string.Join(",", materialized)}]}}}}";
    }

    /// <summary>判断是否因 0.3.10 缺少 provider-detail 而应回退 provider-models-save。</summary>
    public static bool IsUnknownEndpoint(DsbotApi.Result res) =>
        res is DsbotApi.Result.BotError { Code: "bot/not-found" } be &&
        be.Message.Contains("Unknown endpoint", StringComparison.OrdinalIgnoreCase);

    public static string ProviderDetailPayload(string providerId) => $"{{\"provider\":{JsonString.Of(providerId)}}}";
    public static string ProviderModelsPayload(string providerId) => $"{{\"provider\":{JsonString.Of(providerId)}}}";
    public static string LegacyProviderModelsSavePayload(string providerId, IReadOnlyList<string> modelIds, string? revisionJson = null)
    {
        var revPart = !string.IsNullOrEmpty(revisionJson) ? $",\"revision\":{revisionJson}" : "";
        return $"{{\"provider\":{JsonString.Of(providerId)},\"models\":[{string.Join(",", modelIds.Select(JsonString.Of))}]{revPart}}}";
    }
    public static string ProviderKeyPayload(string providerId, string? keyValue) =>
        $"{{\"provider\":{JsonString.Of(providerId)},\"value\":{(keyValue is null ? "null" : JsonString.Of(keyValue))}}}";
    public static string ProviderAddKnownPayload(string providerId) => $"{{\"provider\":{JsonString.Of(providerId)}}}";
    public static string ProviderAddCustomPayload(string name, string baseUrl, string api) =>
        $"{{\"name\":{JsonString.Of(name.Trim())},\"baseURL\":{JsonString.Of(baseUrl.Trim())},\"api\":{JsonString.Of(api)}}}";
    public static string ProviderRemovePayload(string providerId) => $"{{\"provider\":{JsonString.Of(providerId)}}}";

    private static IReadOnlyList<ModelRef> ReadRefs(DshJsonObject o, string key, string provider) =>
        (o.GetArray(key) ?? [])
            .Select(v => v.AsObject)
            .Where(m => m is not null && m.GetNonBlankString("id") is not null)
            .Select(m =>
            {
                var id = m!.GetNonBlankString("id")!;
                return new ModelRef(id, m.GetNonEmptyString("ref") ?? $"{provider}/{id}", m.GetNonBlankString("name") ?? id);
            })
            .ToList();
}

/// <summary>团队能力库纯逻辑（MCP stdio/HTTP、技能、能力包与按严重程度合成状态）。</summary>
public static class CapabilityLibrary
{
    public const string Mcp = "mcp";
    public const string Skill = "skill";
    public const string Pack = "pack";
    public const string Stdio = "stdio";
    public const string Http = "streamable-http";
    public const int NameMax = 32;

    public static readonly IReadOnlySet<string> Reserved = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "github", "mail" };

    public sealed record Item(string Name, string Kind, string Description, bool Approved, string? Transport, string? Command, string? Url, string? Content)
    {
        public bool NeedsApproval => Kind == Mcp && Transport == Stdio && !Approved;
    }

    public sealed record SynthesizedStatus(string Severity, string Label);

    public static IReadOnlyList<Item> Decode(DshJsonObject? state)
    {
        var caps = state?.GetArray("capabilities");
        if (caps is null) return [];
        var output = new List<Item>();
        foreach (var v in caps)
        {
            if (v.AsObject is not { } o || o.GetNonEmptyString("name") is not { } name) continue;
            output.Add(new Item(
                name,
                o.GetNonEmptyString("kind") ?? Skill,
                o.GetString("description") ?? "",
                o.GetBool("approved") != false,
                o.GetNonEmptyString("transport"),
                o.GetNonEmptyString("command"),
                o.GetNonEmptyString("url"),
                o.GetString("content")));
        }
        return output;
    }

    /// <summary>按严重程度合成能力状态：error &gt; pending(未批准) &gt; ready。</summary>
    public static SynthesizedStatus TeamStatus(DshJsonObject? state, Item item)
    {
        if (item.NeedsApproval) return new SynthesizedStatus("pending", I18n.Tr("待批准", "Needs approval"));
        var statuses = state?.GetObject("capabilityStatuses");
        if (statuses is not null)
        {
            foreach (var (_, botMapVal) in statuses.Entries)
            {
                var st = botMapVal.AsObject?.GetObject(item.Name);
                if (st?.GetString("state") == "error")
                {
                    return new SynthesizedStatus("error", st.GetNonEmptyString("error") ?? I18n.Tr("运行出错", "Error"));
                }
            }
        }
        return new SynthesizedStatus("ready", I18n.Tr("就绪", "Ready"));
    }

    public static string? NameProblem(string name)
    {
        var n = name.Trim();
        if (n.Length == 0) return I18n.Tr("请输入能力名称", "Enter a capability name");
        if (n.Length > NameMax) return I18n.Tr($"名称不能超过 {NameMax} 字", $"At most {NameMax} characters");
        if (Reserved.Contains(n)) return I18n.Tr($"名称「{n}」为系统保留名", $"\"{n}\" is reserved");
        return null;
    }

    public static string SaveSkillPayload(string name, string description, string content) =>
        $"{{\"name\":{JsonString.Of(name.Trim())},\"kind\":\"skill\",\"description\":{JsonString.Of(description.Trim())},\"content\":{JsonString.Of(content)}}}";
    public static string SaveMcpHttpPayload(string name, string description, string url) =>
        $"{{\"name\":{JsonString.Of(name.Trim())},\"kind\":\"mcp\",\"transport\":\"streamable-http\",\"description\":{JsonString.Of(description.Trim())},\"url\":{JsonString.Of(url.Trim())}}}";
    public static string ApprovePayload(string name) => $"{{\"name\":{JsonString.Of(name)}}}";
    public static string DeletePayload(string name) => $"{{\"name\":{JsonString.Of(name)}}}";
    public static string BotCapabilityPayload(string botId, string capabilityName, string mode) =>
        $"{{\"botId\":{JsonString.Of(botId)},\"name\":{JsonString.Of(capabilityName)},\"mode\":{JsonString.Of(mode)}}}";
}
