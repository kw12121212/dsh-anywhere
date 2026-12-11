using System.Text;

namespace Dsh.Core;

/// <summary>
/// Windows 原生端本机偏好（独立 prefs.json：应用内提醒开关、上次打开聊天 id、本机外观与语言预留、
/// 像素办公室开关）。缺失、损坏或未知键一律按默认处理。
/// </summary>
public sealed record NativePrefs(
    bool NoticeBannerEnabled = true,
    string? LastChatId = null,
    string ThemeMode = "system",
    string LanguageMode = "system",
    string? UpdateSourceUrl = null,
    bool PixelOfficeEnabled = false)
{
    public const string FileName = "prefs.json";
    public const string TmpPrefix = ".prefs.json.";

    public static NativePrefs Decode(string? text)
    {
        if (string.IsNullOrWhiteSpace(text)) return new NativePrefs();
        if (DshJson.Parse(text)?.AsObject is not { } root) return new NativePrefs();
        var rawUpdate = root.GetNonEmptyString("updateSourceUrl");
        return new NativePrefs(
            NoticeBannerEnabled: root.GetBool("noticeBannerEnabled") ?? true,
            LastChatId: root.GetNonEmptyString("lastChatId"),
            ThemeMode: root.GetNonEmptyString("themeMode") ?? "system",
            LanguageMode: root.GetNonEmptyString("languageMode") ?? "system",
            UpdateSourceUrl: WindowsUpdate.SourceValid(rawUpdate) ? rawUpdate!.Trim() : null,
            PixelOfficeEnabled: root.GetBool("pixelOfficeEnabled") ?? false);
    }

    public string Encode()
    {
        var sb = new StringBuilder();
        sb.Append("{\n");
        sb.Append($"  \"noticeBannerEnabled\": {(NoticeBannerEnabled ? "true" : "false")},\n");
        sb.Append($"  \"themeMode\": {JsonString.Of(ThemeMode)},\n");
        sb.Append($"  \"languageMode\": {JsonString.Of(LanguageMode)}");
        if (!string.IsNullOrEmpty(LastChatId))
        {
            sb.Append($",\n  \"lastChatId\": {JsonString.Of(LastChatId)}");
        }
        if (WindowsUpdate.SourceValid(UpdateSourceUrl))
        {
            sb.Append($",\n  \"updateSourceUrl\": {JsonString.Of(UpdateSourceUrl!.Trim())}");
        }
        sb.Append($",\n  \"pixelOfficeEnabled\": {(PixelOfficeEnabled ? "true" : "false")}");
        sb.Append("\n}\n");
        return sb.ToString();
    }
}

public sealed class NativePrefsStore(string directory)
{
    public string DirectoryPath { get; } = directory;
    private string FilePath => Path.Combine(DirectoryPath, NativePrefs.FileName);

    public NativePrefs Load()
    {
        if (!File.Exists(FilePath)) return new NativePrefs();
        try
        {
            return NativePrefs.Decode(File.ReadAllText(FilePath, Encoding.UTF8));
        }
        catch
        {
            return new NativePrefs();
        }
    }

    public void Save(NativePrefs prefs)
    {
        Directory.CreateDirectory(DirectoryPath);
        var tmpPath = Path.Combine(DirectoryPath, $"{NativePrefs.TmpPrefix}{Guid.NewGuid():N}.tmp");
        try
        {
            File.WriteAllText(tmpPath, prefs.Encode(), new UTF8Encoding(false));
            File.Move(tmpPath, FilePath, overwrite: true);
        }
        finally
        {
            if (File.Exists(tmpPath))
            {
                try { File.Delete(tmpPath); } catch { /* ignore */ }
            }
        }
    }
}
