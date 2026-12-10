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
#if DEBUG
        // 调试构建：验收时可用环境变量把数据目录指到别处，免得碰到本机真实的地址与窗口状态；
        // 正式构建没有这段，目录仍固定在 %LOCALAPPDATA% 下。
        var overriddenDirectory = Environment.GetEnvironmentVariable("DSH_ANYWHERE_NATIVE_DATA_DIR");
        if (!string.IsNullOrWhiteSpace(overriddenDirectory) && Path.IsPathFullyQualified(overriddenDirectory))
        {
            return overriddenDirectory;
        }
#endif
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
