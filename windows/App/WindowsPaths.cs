using Dsh.Core;

namespace Dsh.App;

/// <summary>
/// Windows 原生应用私有数据目录（与 Electron %APPDATA%\DSH Anywhere\ 严格隔离）
/// 及原版 Electron 只读迁移候选目录。
/// </summary>
public static class WindowsPaths
{
    public const string NativeFolderName = "DSH Anywhere Native";

    public static string NativeDataDirectory()
    {
        var localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        return Path.Combine(localAppData, NativeFolderName);
    }

    public static IReadOnlyList<string> DefaultElectronDataDirectories()
    {
        var roamingAppData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
        return string.IsNullOrWhiteSpace(roamingAppData)
            ? []
            : ElectronConfigMigrator.DefaultElectronDirectories(roamingAppData);
    }
}
