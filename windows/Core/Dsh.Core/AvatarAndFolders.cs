namespace Dsh.Core;

/// <summary>
/// 头像库纯逻辑（与 AvatarLibrary.kt / AvatarLibrary.swift 对齐）：魔数检测、中心方形裁剪、
/// 160000 字符 data URL 编解码、分页与导入结果解码及请求体构造。
/// </summary>
public static class AvatarLibrary
{
    public const int MaxUrl = 160_000;
    public const int MaxBytes = (MaxUrl - 23) / 4 * 3;
    public const int Edge = 256;

    public enum Problem { TooLarge, NotImage }
    public sealed record Encoded(bool Ok, string? DataUrl = null, string? Mime = null, Problem? Error = null);
    public sealed record Item(string Id, string Name, string? Mime, long Bytes, long CreatedAt, string Image);
    public sealed record Page(IReadOnlyList<Item> Items, int Total, int Next) { public bool HasMore => Next < Total; }
    public sealed record Square(int Left, int Top, int Size);

    public static string? DetectMime(ReadOnlySpan<byte> bytes)
    {
        if (bytes.Length >= 8 && bytes[0] == 0x89 && bytes[1] == 0x50 && bytes[2] == 0x4E && bytes[3] == 0x47) return "image/png";
        if (bytes.Length >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF) return "image/jpeg";
        if (bytes.Length >= 6 && bytes[0] == (byte)'G' && bytes[1] == (byte)'I' && bytes[2] == (byte)'F') return "image/gif";
        if (bytes.Length >= 12 && bytes[0] == (byte)'R' && bytes[1] == (byte)'I' && bytes[2] == (byte)'F' && bytes[3] == (byte)'F' &&
            bytes[8] == (byte)'W' && bytes[9] == (byte)'E' && bytes[10] == (byte)'B' && bytes[11] == (byte)'P') return "image/webp";
        return null;
    }

    public static Square CenterSquare(int width, int height)
    {
        var size = Math.Max(1, Math.Min(width, height));
        return new Square(Math.Max(0, (width - size) / 2), Math.Max(0, (height - size) / 2), size);
    }

    public static Encoded EncodeDataUrl(byte[] bytes)
    {
        var mime = DetectMime(bytes);
        if (mime is null) return new Encoded(false, Error: Problem.NotImage);
        if (bytes.Length > MaxBytes) return new Encoded(false, Error: Problem.TooLarge);
        var url = $"data:{mime};base64,{Convert.ToBase64String(bytes)}";
        return url.Length > MaxUrl ? new Encoded(false, Error: Problem.TooLarge) : new Encoded(true, url, mime);
    }

    public static Page DecodePage(DshJsonValue? value)
    {
        var obj = value?.AsObject;
        var items = (obj?.GetArray("items") ?? [])
            .Select(v => v.AsObject)
            .Where(o => o is not null && o.GetNonEmptyString("id") is not null)
            .Select(o => new Item(
                o!.GetNonEmptyString("id")!,
                o.GetString("name") ?? o.GetNonEmptyString("id")!,
                o.GetNonEmptyString("mime"),
                o.GetLong("bytes") ?? 0,
                o.GetLong("createdAt") ?? 0,
                o.GetString("image") ?? ""))
            .ToList();
        return new Page(items, obj?.GetInt("total") ?? items.Count, obj?.GetInt("next") ?? items.Count);
    }

    public static string LibraryPayload(int offset = 0, int limit = 40) => $"{{\"offset\":{offset},\"limit\":{limit}}}";
    public static string ImportPayload(string name, string dataUrl) => $"{{\"items\":[{{\"name\":{JsonString.Of(name)},\"dataUrl\":{JsonString.Of(dataUrl)}}}]}}";
    public static string DeletePayload(string id) => $"{{\"id\":{JsonString.Of(id)}}}";
    public static string SetBotAvatarPayload(string botId, string? avatarRef) =>
        $"{{\"id\":{JsonString.Of(botId)},\"look\":{{\"image\":{(avatarRef is null ? "null" : JsonString.Of(avatarRef))}}}}}";
}

/// <summary>
/// 工作文件夹纯逻辑（与 WorkFolders.kt / WorkFolders.swift 对齐）。
/// </summary>
public static class WorkFolders
{
    public sealed record Folder(string Path, string Title);
    public sealed record Overview(string? Team, string? Picker, IReadOnlyList<Folder> Folders)
    {
        public bool CanBrowse => Picker == "browse";
    }
    public sealed record Entry(string Name, string Path, bool Hidden);
    public sealed record Listing(string Path, string? Home, IReadOnlyList<Entry> Crumbs, IReadOnlyList<Entry> Entries, bool Truncated);

    public static Overview DecodeOverview(DshJsonValue? value)
    {
        var obj = value?.AsObject;
        if (obj is null) return new Overview(null, null, []);
        var folders = (obj.GetArray("folders") ?? [])
            .Select(v => v.AsObject)
            .Where(f => f is not null && f.GetNonEmptyString("path") is not null)
            .Select(f => new Folder(f!.GetNonEmptyString("path")!, f.GetNonEmptyString("title") ?? f.GetNonEmptyString("path")!))
            .ToList();
        var picker = obj.GetNonEmptyString("picker") is "native" or "browse" ? obj.GetNonEmptyString("picker") : null;
        return new Overview(obj.GetNonEmptyString("team"), picker, folders);
    }

    public static Listing? DecodeListing(DshJsonValue? value)
    {
        var obj = value?.AsObject;
        var path = obj?.GetNonEmptyString("path");
        if (obj is null || path is null) return null;
        return new Listing(
            path,
            obj.GetNonEmptyString("home"),
            DecodeEntries(obj.GetArray("crumbs")),
            DecodeEntries(obj.GetArray("entries")),
            obj.GetBool("truncated") == true);
    }

    public static IReadOnlyList<Entry> VisibleEntries(Listing listing, bool showHidden = false) =>
        showHidden ? listing.Entries : listing.Entries.Where(e => !e.Hidden && !e.Name.StartsWith('.')).ToList();

    private static IReadOnlyList<Entry> DecodeEntries(IReadOnlyList<DshJsonValue>? arr) =>
        (arr ?? [])
            .Select(v => v.AsObject)
            .Where(o => o is not null && o.GetNonEmptyString("path") is not null)
            .Select(o =>
            {
                var p = o!.GetNonEmptyString("path")!;
                var fallback = p.TrimEnd('/').Split('/').LastOrDefault() ?? p;
                return new Entry(o.GetNonEmptyString("name") ?? fallback, p, o.GetBool("hidden") == true);
            })
            .ToList();

    public static string FolderListPayload(string? path = null) =>
        string.IsNullOrWhiteSpace(path) ? "{}" : $"{{\"path\":{JsonString.Of(path.Trim())}}}";

    public static string SetBotWorkDirPayload(string botId, string? path) =>
        $"{{\"id\":{JsonString.Of(botId)},\"workDir\":{(string.IsNullOrWhiteSpace(path) ? "null" : JsonString.Of(path.Trim()))}}}";

    public static string SetRoomWorkDirPayload(string roomId, string? path) =>
        $"{{\"id\":{JsonString.Of(roomId)},\"workDir\":{(string.IsNullOrWhiteSpace(path) ? "null" : JsonString.Of(path.Trim()))}}}";

    public static string SetTeamWorkspacePayload(string? path) =>
        $"{{\"team\":{(string.IsNullOrWhiteSpace(path) ? "null" : JsonString.Of(path.Trim()))}}}";
}
