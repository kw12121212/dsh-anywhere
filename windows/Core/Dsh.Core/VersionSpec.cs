using System.Text.Json;

namespace Dsh.Core;

public enum VersionSpecErrorKind
{
    InvalidJson,
    MissingVersion,
    InvalidFormat
}

public sealed class VersionSpecException : Exception
{
    public VersionSpecErrorKind Kind { get; }
    public string? RawValue { get; }

    public VersionSpecException(VersionSpecErrorKind kind, string message, string? rawValue = null)
        : base(message)
    {
        Kind = kind;
        RawValue = rawValue;
    }
}

/// <summary>
/// 语义化 x.y.z 版本值对象及 versionCode 派生公式。
/// </summary>
public readonly record struct AppVersion(int Major, int Minor, int Patch)
{
    public int VersionCode => Major * 10000 + Minor * 100 + Patch;

    public override string ToString() => $"{Major}.{Minor}.{Patch}";
}

/// <summary>
/// 版本号单一来源校验逻辑（与 scripts/package-version.mts、VersionSpec.kt、VersionSpec.swift 对齐）。
/// </summary>
public static class VersionSpec
{
    /// <summary>
    /// 仅接受纯 ASCII 数字的 MAJOR.MINOR.PATCH 三段格式。
    /// </summary>
    public static AppVersion Parse(string raw)
    {
        if (string.IsNullOrEmpty(raw))
        {
            throw new VersionSpecException(VersionSpecErrorKind.InvalidFormat, $"版本号格式无效：'{raw}'", raw);
        }

        var parts = raw.Split('.');
        if (parts.Length != 3)
        {
            throw new VersionSpecException(VersionSpecErrorKind.InvalidFormat, $"版本号必须为 MAJOR.MINOR.PATCH 格式：'{raw}'", raw);
        }

        var numbers = new int[3];
        for (var i = 0; i < 3; i++)
        {
            var part = parts[i];
            if (part.Length == 0 || !AllAsciiDigits(part) || !int.TryParse(part, out var value))
            {
                throw new VersionSpecException(VersionSpecErrorKind.InvalidFormat, $"版本号分段无效：'{raw}'", raw);
            }
            numbers[i] = value;
        }

        return new AppVersion(numbers[0], numbers[1], numbers[2]);
    }

    /// <summary>
    /// 从 package.json 原文解析并校验 version 字段。
    /// </summary>
    public static AppVersion VersionFromPackageJson(string rawJson)
    {
        JsonDocument doc;
        try
        {
            doc = JsonDocument.Parse(rawJson);
        }
        catch (JsonException ex)
        {
            throw new VersionSpecException(VersionSpecErrorKind.InvalidJson, $"无法解析 package.json：{ex.Message}");
        }

        using (doc)
        {
            if (doc.RootElement.ValueKind != JsonValueKind.Object)
            {
                throw new VersionSpecException(VersionSpecErrorKind.InvalidJson, "package.json 根节点必须为 JSON 对象");
            }

            if (!doc.RootElement.TryGetProperty("version", out var versionElement) ||
                versionElement.ValueKind != JsonValueKind.String)
            {
                throw new VersionSpecException(VersionSpecErrorKind.MissingVersion, "package.json 缺少字符串类型的 version 字段");
            }

            var versionText = versionElement.GetString() ?? string.Empty;
            return Parse(versionText);
        }
    }

    private static bool AllAsciiDigits(string value)
    {
        foreach (var ch in value)
        {
            if (ch < '0' || ch > '9')
            {
                return false;
            }
        }
        return true;
    }
}
