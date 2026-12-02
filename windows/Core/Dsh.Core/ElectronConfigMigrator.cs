namespace Dsh.Core;

public sealed record ElectronMigrationResult(
    string? MigratedHarnessUrl = null,
    string? MigratedDiagnosticsEndpoint = null)
{
    public bool DidMigrateHarnessUrl => MigratedHarnessUrl is not null;
    public bool DidMigrateAnything => MigratedHarnessUrl is not null || MigratedDiagnosticsEndpoint is not null;
}

/// <summary>
/// 从原版 Electron 配置目录（%APPDATA%\DSH Anywhere 与 dsh-anywhere）只读迁移 harnessURL
/// 与合法 https 诊断端点（绝不修改源目录、不迁移 cookie、不覆盖已有或损坏原生配置）。
/// </summary>
public static class ElectronConfigMigrator
{
    public static IReadOnlyList<string> DefaultElectronDirectories(string roamingAppDataDirectory) =>
    [
        Path.Combine(roamingAppDataDirectory, "DSH Anywhere"),
        Path.Combine(roamingAppDataDirectory, "dsh-anywhere")
    ];

    public static ElectronMigrationResult MigrateIfNeeded(
        string nativeDirectory,
        IReadOnlyList<string> electronDirectories)
    {
        var nativeHarnessStore = new HarnessConfigStore(nativeDirectory);
        // 仅当原生 config.json 缺失时迁移；已有有效或损坏原生配置一律跳过
        if (nativeHarnessStore.Load().Status != HarnessConfigStatus.Missing)
        {
            return new ElectronMigrationResult();
        }

        string? matchedDir = null;
        string? candidateHarnessUrl = null;
        foreach (var dir in electronDirectories)
        {
            if (string.IsNullOrWhiteSpace(dir)) continue;
            var loaded = new HarnessConfigStore(dir).Load();
            if (loaded.Status == HarnessConfigStatus.Ok && loaded.Url is not null)
            {
                matchedDir = dir;
                candidateHarnessUrl = loaded.Url;
                break;
            }
        }

        var searchOrder = new List<string>();
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        if (matchedDir is not null)
        {
            var full = Path.GetFullPath(matchedDir);
            if (seen.Add(full)) searchOrder.Add(matchedDir);
        }
        foreach (var dir in electronDirectories)
        {
            if (string.IsNullOrWhiteSpace(dir)) continue;
            var full = Path.GetFullPath(dir);
            if (seen.Add(full)) searchOrder.Add(dir);
        }

        string? savedHarness = null;
        if (candidateHarnessUrl is not null)
        {
            try
            {
                savedHarness = nativeHarnessStore.Save(candidateHarnessUrl);
            }
            catch
            {
                savedHarness = null;
            }
        }

        string? savedDiagnostics = null;
        var nativeDiagStore = new DiagnosticsEndpointStore(nativeDirectory);
        if (!nativeDiagStore.Exists())
        {
            foreach (var dir in searchOrder)
            {
                var diagLoad = new DiagnosticsEndpointStore(dir).Load();
                if (diagLoad.Status == DiagnosticsEndpointStatus.Ok && diagLoad.Endpoint is not null)
                {
                    try
                    {
                        savedDiagnostics = nativeDiagStore.Save(diagLoad.Endpoint);
                    }
                    catch
                    {
                        savedDiagnostics = null;
                    }
                    break;
                }
            }
        }

        return new ElectronMigrationResult(savedHarness, savedDiagnostics);
    }
}
