namespace Dsh.Core;

/// <summary>
/// 群聊设置与成员管理（与 GroupManage.kt / GroupManage.swift 对齐）。
/// </summary>
public static class GroupManage
{
    public const int MinMembers = 2;
    public const int MaxMembers = 12;
    public const int NameMax = 60;
    public const int NoticeMax = 2000;

    public static readonly IReadOnlyList<string> Modes = ["admin", "everyone"];

    public sealed record Room(
        string Id,
        string Name,
        bool Named,
        IReadOnlyList<string> Members,
        string? Admin,
        string Mode,
        string Notice,
        string? Permission,
        string? WorkDir,
        bool Pinned,
        bool Hidden)
    {
        public string ShownMode => Mode == "admin" && !string.IsNullOrEmpty(Admin) && Members.Contains(Admin) ? "admin" : "everyone";
    }

    public sealed record Candidate(string Id, string Name, bool IsMain, bool IsPrivate);

    public static Room? RoomOf(DshJsonObject? state, string id)
    {
        var obj = (state?.GetArray("rooms") ?? []).Select(v => v.AsObject).FirstOrDefault(o => o?.GetString("id") == id);
        if (obj is null) return null;
        return new Room(
            Id: id,
            Name: obj.GetString("name") ?? id,
            Named: obj.GetBool("named") == true,
            Members: obj.GetStringList("members"),
            Admin: obj.GetNonEmptyString("admin"),
            Mode: obj.GetString("mode") ?? "",
            Notice: obj.GetString("notice") ?? "",
            Permission: obj.GetNonEmptyString("permission"),
            WorkDir: obj.GetNonEmptyString("workDir"),
            Pinned: obj.GetBool("pinned") == true,
            Hidden: obj.GetBool("hidden") == true);
    }

    public static IReadOnlyList<Candidate> Candidates(DshJsonObject? state, string query = "")
    {
        var mains = state?.GetStringList("mainBotIds") ?? [];
        var q = query.Trim();
        return (state?.GetArray("bots") ?? [])
            .Select(v => v.AsObject)
            .Where(o => o is not null && o.GetNonEmptyString("id") is not null)
            .Select(o => new Candidate(o!.GetNonEmptyString("id")!, o.GetNonEmptyString("name") ?? o.GetNonEmptyString("id")!, mains.Contains(o.GetNonEmptyString("id")!), o.GetBool("private") == true))
            .Where(c => q.Length == 0 || c.Name.Contains(q, StringComparison.OrdinalIgnoreCase))
            .ToList();
    }

    public static string? MembersProblem(IReadOnlyList<string> members)
    {
        if (members.Count < MinMembers) return I18n.Tr($"群聊至少需要 {MinMembers} 名成员", $"At least {MinMembers} members required");
        if (members.Count > MaxMembers) return I18n.Tr($"群聊最多支持 {MaxMembers} 名成员", $"At most {MaxMembers} members allowed");
        return null;
    }

    public static string CreateRoomPayload(string name, IReadOnlyList<string> members, string? admin = null, string mode = "everyone", string notice = "", string? permission = null)
    {
        var parts = new List<string>
        {
            $"\"name\":{JsonString.Of(name.Trim())}",
            $"\"members\":[{string.Join(",", members.Select(JsonString.Of))}]",
            $"\"mode\":{JsonString.Of(mode)}",
            $"\"notice\":{JsonString.Of(notice)}"
        };
        if (!string.IsNullOrEmpty(admin)) parts.Add($"\"admin\":{JsonString.Of(admin)}");
        if (!string.IsNullOrEmpty(permission)) parts.Add($"\"permission\":{JsonString.Of(permission)}");
        return "{" + string.Join(",", parts) + "}";
    }

    public static string UpdateRoomPayload(string id, IReadOnlyDictionary<string, string> rawJsonFields)
    {
        var parts = new List<string> { $"\"id\":{JsonString.Of(id)}" };
        foreach (var (k, v) in rawJsonFields) parts.Add($"{JsonString.Of(k)}:{v}");
        return "{" + string.Join(",", parts) + "}";
    }

    public static string DeleteRoomPayload(string id) => $"{{\"id\":{JsonString.Of(id)}}}";
}
