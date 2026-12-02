using System.Text;

namespace Dsh.Core;

public enum HarnessConfigStatus
{
    Missing,
    Invalid,
    Ok
}

public readonly record struct HarnessConfigLoadResult(HarnessConfigStatus Status, string? Url = null)
{
    public static readonly HarnessConfigLoadResult Missing = new(HarnessConfigStatus.Missing);
    public static readonly HarnessConfigLoadResult Invalid = new(HarnessConfigStatus.Invalid);
    public static HarnessConfigLoadResult Ok(string url) => new(HarnessConfigStatus.Ok, url);
}

/// <summary>
/// harness 配置文件解析与序列化（与桌面 config.ts、Android HarnessConfig.kt、macOS HarnessConfig.swift 对齐）。
/// </summary>
public static class HarnessConfig
{
    public const string FileName = "config.json";
    public const string TmpPrefix = "config.json.";

    public static HarnessConfigLoadResult ParseContent(string text)
    {
        var parsed = DshJson.Parse(text)?.AsObject;
        if (parsed is null) return HarnessConfigLoadResult.Invalid;

        var rawUrl = parsed.GetString("harnessURL");
        if (rawUrl is null) return HarnessConfigLoadResult.Invalid;

        try
        {
            var clean = HarnessUrl.Normalize(rawUrl);
            return HarnessConfigLoadResult.Ok(clean);
        }
        catch (HarnessUrl.ValidationException)
        {
            return HarnessConfigLoadResult.Invalid;
        }
    }

    public static string Serialize(string cleanUrl) =>
        $"{{\n  \"harnessURL\": {JsonString.Of(cleanUrl)}\n}}\n";
}

/// <summary>
/// 目录注入的原子配置文件读写器（只落剥离 token 后的干净地址，不留临时文件）。
/// </summary>
public sealed class HarnessConfigStore(string directory)
{
    public string DirectoryPath { get; } = directory;
    private string FilePath => Path.Combine(DirectoryPath, HarnessConfig.FileName);

    public HarnessConfigLoadResult Load()
    {
        if (!File.Exists(FilePath))
        {
            return HarnessConfigLoadResult.Missing;
        }
        try
        {
            var text = File.ReadAllText(FilePath, Encoding.UTF8);
            return HarnessConfig.ParseContent(text);
        }
        catch
        {
            return HarnessConfigLoadResult.Invalid;
        }
    }

    public string Save(string rawUrl)
    {
        var clean = HarnessUrl.Normalize(rawUrl);
        Directory.CreateDirectory(DirectoryPath);
        var tmpPath = Path.Combine(DirectoryPath, $"{HarnessConfig.TmpPrefix}{Guid.NewGuid():N}.tmp");
        try
        {
            File.WriteAllText(tmpPath, HarnessConfig.Serialize(clean), new UTF8Encoding(encoderShouldEmitUTF8Identifier: false));
            File.Move(tmpPath, FilePath, overwrite: true);
            return clean;
        }
        finally
        {
            if (File.Exists(tmpPath))
            {
                try { File.Delete(tmpPath); } catch { /* ignore cleanup error */ }
            }
        }
    }
}
