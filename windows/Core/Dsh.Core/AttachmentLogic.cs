using System.Text;

namespace Dsh.Core;

/// <summary>
/// 附件上传路径、图片缩放尺寸、512 KiB 分块下载与 file-text / image / markdown-image 解码
/// （与 AttachmentUpload.swift / FileDownload.swift / Android FileDownload.kt 对齐）。
/// </summary>
public static class AttachmentLogic
{
    public const int ChunkSizeBytes = 512 * 1024;
    public const int MaxImageLongEdge = 2048;

    public sealed record FileDownloadChunk(
        string Name,
        string? Mime,
        string BytesBase64,
        long Size,
        string? Version,
        long NextOffset,
        bool Done);

    public sealed record FileTextResult(string Text, bool Truncated, string? Name);

    public sealed record ImagePayload(string Mime, string DataBase64, bool Unchanged = false, string? Rev = null);

    public sealed record DetectedImage(string Extension, string Mime, string SuggestedName);

    /// <summary>按字节魔数识别粘贴图片真实格式（PNG / JPEG / WebP / GIF）并生成带时间戳文件名。</summary>
    public static DetectedImage DetectImageFormatAndName(ReadOnlySpan<byte> bytes, DateTimeOffset? now = null)
    {
        var (ext, mime) = DetectImageMagic(bytes);
        var ts = (now ?? DateTimeOffset.Now).ToString("yyyyMMdd-HHmmss", System.Globalization.CultureInfo.InvariantCulture);
        return new DetectedImage(ext, mime, $"paste-{ts}.{ext}");
    }

    public static (string Extension, string Mime) DetectImageMagic(ReadOnlySpan<byte> bytes)
    {
        if (bytes.Length >= 8
            && bytes[0] == 0x89 && bytes[1] == 0x50 && bytes[2] == 0x4E && bytes[3] == 0x47
            && bytes[4] == 0x0D && bytes[5] == 0x0A && bytes[6] == 0x1A && bytes[7] == 0x0A)
        {
            return ("png", "image/png");
        }
        if (bytes.Length >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF)
        {
            return ("jpg", "image/jpeg");
        }
        if (bytes.Length >= 12
            && bytes[0] == (byte)'R' && bytes[1] == (byte)'I' && bytes[2] == (byte)'F' && bytes[3] == (byte)'F'
            && bytes[8] == (byte)'W' && bytes[9] == (byte)'E' && bytes[10] == (byte)'B' && bytes[11] == (byte)'P')
        {
            return ("webp", "image/webp");
        }
        if (bytes.Length >= 6
            && bytes[0] == (byte)'G' && bytes[1] == (byte)'I' && bytes[2] == (byte)'F'
            && bytes[3] == (byte)'8' && (bytes[4] == (byte)'7' || bytes[4] == (byte)'9') && bytes[5] == (byte)'a')
        {
            return ("gif", "image/gif");
        }
        return ("png", "image/png");
    }

    public static string UploadPath(string sessionId, string name, string? mediaType = null)
    {
        var sb = new StringBuilder("/api/remote/uploadFileBinary?sessionId=");
        sb.Append(Uri.EscapeDataString(sessionId));
        sb.Append("&name=").Append(Uri.EscapeDataString(name));
        if (!string.IsNullOrWhiteSpace(mediaType))
        {
            sb.Append("&mediaType=").Append(Uri.EscapeDataString(mediaType));
        }
        return sb.ToString();
    }

    public static (int Width, int Height) ScaleLongEdge(int width, int height, int maxLongEdge = MaxImageLongEdge)
    {
        if (width <= 0 || height <= 0 || maxLongEdge <= 0) return (Math.Max(1, width), Math.Max(1, height));
        var longest = Math.Max(width, height);
        if (longest <= maxLongEdge) return (width, height);
        var scale = (double)maxLongEdge / longest;
        return (Math.Max(1, (int)Math.Round(width * scale)), Math.Max(1, (int)Math.Round(height * scale)));
    }

    public static string FileDownloadPayload(string sessionId, long seq, int index, long offset, int length = ChunkSizeBytes, string? version = null)
    {
        var parts = new List<string>
        {
            $"\"sessionId\":{JsonString.Of(sessionId)}",
            $"\"seq\":{seq}",
            $"\"index\":{index}",
            $"\"offset\":{offset}",
            $"\"length\":{length}"
        };
        if (!string.IsNullOrEmpty(version))
        {
            parts.Add($"\"version\":{JsonString.Of(version)}");
        }
        return "{" + string.Join(",", parts) + "}";
    }

    public static FileDownloadChunk? DecodeDownloadChunk(DshJsonValue value)
    {
        if (value.AsObject is not { } obj) return null;
        var bytes = obj.GetString("bytes");
        if (bytes is null) return null;
        return new FileDownloadChunk(
            Name: obj.GetNonEmptyString("name") ?? "file",
            Mime: obj.GetNonEmptyString("mime"),
            BytesBase64: bytes,
            Size: obj.GetLong("size") ?? 0,
            Version: obj.GetNonEmptyString("version"),
            NextOffset: obj.GetLong("nextOffset") ?? 0,
            Done: obj.GetBool("done") ?? true);
    }

    public static FileTextResult? DecodeFileText(DshJsonValue value)
    {
        if (value.AsObject is not { } obj) return null;
        var text = obj.GetString("text");
        if (text is null) return null;
        return new FileTextResult(text, obj.GetBool("truncated") ?? false, obj.GetNonEmptyString("name"));
    }

    public static string ImageRequestPayload(string sessionId, string attachmentJson, bool preview) =>
        $"{{\"sessionId\":{JsonString.Of(sessionId)},\"attachment\":{attachmentJson},\"preview\":{(preview ? "true" : "false")}}}";

    public static ImagePayload? DecodeImage(DshJsonValue value)
    {
        if (value.AsObject is not { } obj) return null;
        var mime = obj.GetNonEmptyString("mime") ?? "image/png";
        var unchanged = obj.GetBool("unchanged") ?? false;
        var data = obj.GetString("data") ?? obj.GetString("bytes") ?? "";
        if (!unchanged && data.Length == 0) return null;
        return new ImagePayload(mime, data, unchanged, obj.GetNonEmptyString("rev"));
    }
}
