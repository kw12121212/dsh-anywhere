using System.Text.RegularExpressions;

namespace Dsh.Core;

/// <summary>
/// 密钥设置纯逻辑（对齐 SecretsSettings.kt / SecretsSettings.swift 与 DS-Bot 0.4.3 kind=external）。
/// 值与口令只进请求体，绝不回显或写日志。
/// </summary>
public static partial class SecretsSettings
{
    public const int MinValue = 4;
    public const int MaxValue = 16384;
    public const int PurposeMax = 300;

    public sealed record Entry(
        string Name,
        string Purpose,
        IReadOnlyList<string> ScopeBotIds,
        string? RequestedBy,
        long? UpdatedAt,
        long? LastUsedAt,
        bool External = false,
        bool ExternalError = false)
    {
        /// <summary>DS-Bot 0.4.3：kind=external（1Password）条目不提供「替换值」。</summary>
        public bool CanReplaceValue => !External;
    }

    public static bool HasSecrets(DshJsonObject? state) => state?.GetArray("secrets") is not null;

    public static IReadOnlyList<Entry> Entries(DshJsonObject? state)
    {
        var arr = state?.GetArray("secrets");
        if (arr is null) return [];
        return arr
            .Select(v => v.AsObject)
            .Where(o => o is not null && !string.IsNullOrWhiteSpace(o.GetNonEmptyString("name")))
            .Select(o =>
            {
                var kind = o!.GetNonEmptyString("kind");
                var external = kind == "external";
                var extStatus = o.GetNonEmptyString("externalStatus");
                return new Entry(
                    o.GetNonEmptyString("name")!,
                    o.GetString("purpose") ?? "",
                    o.GetStringList("scope"),
                    o.GetNonEmptyString("requestedBy"),
                    o.GetLong("updatedAt"),
                    o.GetLong("lastUsedAt"),
                    external,
                    external && extStatus == "error");
            })
            .OrderBy(e => e.Name, StringComparer.OrdinalIgnoreCase)
            .ToList();
    }

    [GeneratedRegex("^[A-Z][A-Z0-9_]{0,63}$")]
    private static partial Regex NameRegex();

    public static string? NameProblem(string name)
    {
        var n = name.Trim();
        if (n.Length == 0) return I18n.Tr("请输入密钥名称", "Enter a secret name");
        if (!NameRegex().IsMatch(n)) return I18n.Tr("名称需为大写字母开头，仅含大写字母、数字与下划线（≤64 字符）", "Uppercase identifier required (≤64 chars)");
        return null;
    }

    public static string? ValueProblem(string value, string delivery = "vault")
    {
        var trimmed = value.Trim();
        if (trimmed.Length < MinValue) return I18n.Tr($"密钥值至少需要 {MinValue} 个字符", $"At least {MinValue} characters required");
        if (trimmed.Length > MaxValue) return I18n.Tr($"密钥值不能超过 {MaxValue} 个字符", $"At most {MaxValue} characters allowed");
        if (delivery == "file" && value.Length > MaxValue) return I18n.Tr($"密钥值（含首尾空白）不能超过 {MaxValue} 个字符", $"At most {MaxValue} characters, including surrounding whitespace");
        return null;
    }

    public static string AddPayload(string name, string value, string purpose, IReadOnlyList<string> scopeBotIds) =>
        $"{{\"name\":{JsonString.Of(name.Trim())},\"value\":{JsonString.Of(value)},\"purpose\":{JsonString.Of(purpose.Trim())},\"scope\":[{string.Join(",", scopeBotIds.Select(JsonString.Of))}]}}";

    public static string UpdatePayload(string name, string value) =>
        $"{{\"name\":{JsonString.Of(name.Trim())},\"value\":{JsonString.Of(value)}}}";

    public static string RemovePayload(string name) => $"{{\"name\":{JsonString.Of(name.Trim())}}}";
}

/// <summary>连接器视图纯逻辑（live connectors 解码、可用动作派生与请求体）。</summary>
public static class Connectors
{
    public sealed record Auth(string Kind, bool Token, string? KeyUrl)
    {
        public bool IsOAuth => Kind == "oauth";
        public bool IsKey => Kind == "key";
        public bool IsToken => Kind == "token";
        public bool IsNone => Kind == "none";
    }

    public sealed record Row(string Id, string Name, string Category, Auth AuthInfo, string State, string? Error, string? Account)
    {
        public bool CanConnect => State is "off" or "error" or "needs-sign-in";
        public bool CanDisconnect => State == "ready";
        public bool CanRetry => State is "error" or "needs-sign-in";
    }

    public static IReadOnlyList<Row> Rows(DshJsonObject? state)
    {
        var arr = state?.GetObject("connectors")?.GetArray("connectors");
        if (arr is null) return [];
        return arr
            .Select(v => v.AsObject)
            .Where(o => o is not null && o.GetNonEmptyString("id") is not null)
            .Select(o =>
            {
                var a = o!.GetObject("auth");
                var auth = new Auth(
                    a?.GetNonEmptyString("kind") ?? "none",
                    a?.GetBool("token") == true,
                    a?.GetNonEmptyString("keyUrl"));
                return new Row(
                    o.GetNonEmptyString("id")!,
                    o.GetNonEmptyString("name") ?? o.GetNonEmptyString("id")!,
                    o.GetNonEmptyString("category") ?? "work",
                    auth,
                    o.GetNonEmptyString("state") ?? "off",
                    o.GetNonEmptyString("error"),
                    o.GetNonEmptyString("account"));
            })
            .ToList();
    }

    public static string ConnectPayload(string id) => $"{{\"id\":{JsonString.Of(id)}}}";
    public static string DisconnectPayload(string id) => $"{{\"id\":{JsonString.Of(id)}}}";
    public static string RetryPayload(string id) => $"{{\"id\":{JsonString.Of(id)}}}";
    public static string CancelPayload(string id) => $"{{\"id\":{JsonString.Of(id)}}}";
    public static string KeyPayload(string id, string key) => $"{{\"id\":{JsonString.Of(id)},\"key\":{JsonString.Of(key)}}}";
    public static string TokenPayload(string id, string token) => $"{{\"id\":{JsonString.Of(id)},\"token\":{JsonString.Of(token)}}}";
    public static string ImportScanPayload() => "{}";
}

/// <summary>邮箱账号、发送规则与待发邮件确认纯逻辑。</summary>
public static class MailSettings
{
    public sealed record Account(string Id, string Address, string Provider, string? Error);
    public sealed record SendRequest(string Id, string Subject, string To, string Preview, bool Confirmed);

    public static IReadOnlyList<Account> Accounts(DshJsonObject? state)
    {
        var arr = state?.GetObject("connectors")?.GetObject("mail")?.GetArray("accounts");
        if (arr is null) return [];
        return arr
            .Select(v => v.AsObject)
            .Where(o => o is not null && o.GetNonEmptyString("id") is not null)
            .Select(o => new Account(o!.GetNonEmptyString("id")!, o.GetNonEmptyString("address") ?? "", o.GetNonEmptyString("provider") ?? "other", o.GetNonEmptyString("error")))
            .ToList();
    }

    public static IReadOnlyList<SendRequest> PendingSends(DshJsonObject? state, string botId, IReadOnlySet<string> sessionIds)
    {
        var arr = state?.GetObject("mailRequests")?.GetArray(botId);
        if (arr is null) return [];
        return arr
            .Select(v => v.AsObject)
            .Where(o => o is not null && o.GetNonEmptyString("id") is not null && (o.GetNonBlankString("status") ?? "pending") == "pending")
            .Select(o => new SendRequest(
                o!.GetNonEmptyString("id")!,
                o.GetNonEmptyString("subject") ?? "",
                o.GetNonEmptyString("to") ?? "",
                o.GetNonEmptyString("preview") ?? "",
                false))
            .ToList();
    }

    public static string AccountAddPayload(string address, string password) =>
        $"{{\"address\":{JsonString.Of(address.Trim())},\"password\":{JsonString.Of(password)}}}";
    public static string AccountRemovePayload(string id) => $"{{\"id\":{JsonString.Of(id)}}}";
    public static string SendAnswerPayload(string id, bool approved) =>
        $"{{\"id\":{JsonString.Of(id)},\"approved\":{(approved ? "true" : "false")}}}";
}
