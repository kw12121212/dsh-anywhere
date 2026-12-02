using System.Globalization;
using System.Text;

namespace Dsh.Core;

public readonly record struct ScreenRect(int X, int Y, int Width, int Height);

public readonly record struct StartupWindowPlacement(
    int X,
    int Y,
    int Width,
    int Height,
    bool IsMaximized,
    bool SidebarOpen,
    bool InspectorOpen,
    double SidebarWidth);

/// <summary>
/// 主窗口状态记忆纯逻辑（与 window-state / windows-app 规格对齐）：
/// 独立 window-state.json、临时文件+File.Move 原子写、损坏/离屏容错回退，绝不含凭据也不影响 config.json。
/// </summary>
public sealed record WindowsWindowState(
    int X,
    int Y,
    int Width,
    int Height,
    bool IsMaximized = false,
    bool SidebarOpen = true,
    bool InspectorOpen = false,
    double SidebarWidth = WindowsWindowState.DefaultSidebarWidth)
{
    public const int DefaultWidth = 1100;
    public const int DefaultHeight = 720;
    public const double DefaultSidebarWidth = 240;
    public const double MinSidebarWidth = 180;
    public const double MaxSidebarWidth = 480;
    public const int MinWindowWidth = 360;
    public const int MaxWindowWidth = 16_384;
    public const int MinWindowHeight = 280;
    public const int MaxWindowHeight = 16_384;

    public const string FileName = "window-state.json";
    public const string TmpPrefix = ".window-state.json.";

    public bool HasValidGeometry =>
        Width is >= MinWindowWidth and <= MaxWindowWidth &&
        Height is >= MinWindowHeight and <= MaxWindowHeight;

    /// <summary>与任一显示器矩形存在面积大于 0 的重叠即视为可见（仅贴边不算）。</summary>
    public bool IntersectsAnyScreen(IReadOnlyList<ScreenRect> screens)
    {
        foreach (var s in screens)
        {
            if (s.Width <= 0 || s.Height <= 0) continue;
            if ((long)X < (long)s.X + s.Width &&
                (long)s.X < (long)X + Width &&
                (long)Y < (long)s.Y + s.Height &&
                (long)s.Y < (long)Y + Height)
            {
                return true;
            }
        }
        return false;
    }

    public static double ClampSidebarWidth(double raw) =>
        double.IsFinite(raw) ? Math.Clamp(raw, MinSidebarWidth, MaxSidebarWidth) : DefaultSidebarWidth;

    public static ScreenRect CenteredRect(ScreenRect primaryWorkArea, int width = DefaultWidth, int height = DefaultHeight)
    {
        var w = Math.Min(width, Math.Max(MinWindowWidth, primaryWorkArea.Width));
        var h = Math.Min(height, Math.Max(MinWindowHeight, primaryWorkArea.Height));
        var x = primaryWorkArea.X + Math.Max(0, (primaryWorkArea.Width - w) / 2);
        var y = primaryWorkArea.Y + Math.Max(0, (primaryWorkArea.Height - h) / 2);
        return new ScreenRect(x, y, w, h);
    }

    /// <summary>
    /// 启动恢复策略：
    /// - 缺失/无效：主屏默认尺寸居中
    /// - 有效且与任一显示器相交：按保存几何恢复（含最大化）
    /// - 有效但完全离屏：按主屏默认尺寸居中（若保存为最大化则保留最大化，在主屏最大化显示）
    /// </summary>
    public static StartupWindowPlacement ResolveStartupPlacement(
        WindowsWindowState? saved,
        IReadOnlyList<ScreenRect> allScreens,
        ScreenRect primaryWorkArea)
    {
        var centered = CenteredRect(primaryWorkArea);
        if (saved is null || !saved.HasValidGeometry)
        {
            return new StartupWindowPlacement(
                centered.X, centered.Y, centered.Width, centered.Height,
                IsMaximized: false, SidebarOpen: true, InspectorOpen: false, SidebarWidth: DefaultSidebarWidth);
        }

        var clampedSidebar = ClampSidebarWidth(saved.SidebarWidth);
        if (saved.IntersectsAnyScreen(allScreens))
        {
            return new StartupWindowPlacement(
                saved.X, saved.Y, saved.Width, saved.Height,
                saved.IsMaximized, saved.SidebarOpen, saved.InspectorOpen, clampedSidebar);
        }

        // 离屏回退到主屏居中；若之前是最大化，则在主屏以最大化显示
        return new StartupWindowPlacement(
            centered.X, centered.Y, centered.Width, centered.Height,
            saved.IsMaximized, saved.SidebarOpen, saved.InspectorOpen, clampedSidebar);
    }

    public string Encode() =>
        "{\n" +
        $"  \"x\": {X.ToString(CultureInfo.InvariantCulture)},\n" +
        $"  \"y\": {Y.ToString(CultureInfo.InvariantCulture)},\n" +
        $"  \"width\": {Width.ToString(CultureInfo.InvariantCulture)},\n" +
        $"  \"height\": {Height.ToString(CultureInfo.InvariantCulture)},\n" +
        $"  \"isMaximized\": {(IsMaximized ? "true" : "false")},\n" +
        $"  \"sidebarOpen\": {(SidebarOpen ? "true" : "false")},\n" +
        $"  \"inspectorOpen\": {(InspectorOpen ? "true" : "false")},\n" +
        $"  \"sidebarWidth\": {ClampSidebarWidth(SidebarWidth).ToString("0.##", CultureInfo.InvariantCulture)}\n" +
        "}\n";

    public static WindowsWindowState? Decode(string? text)
    {
        if (string.IsNullOrWhiteSpace(text)) return null;
        if (DshJson.Parse(text)?.AsObject is not { } root) return null;
        var x = root.GetInt("x");
        var y = root.GetInt("y");
        var w = root.GetInt("width");
        var h = root.GetInt("height");
        if (x is null || y is null || w is null || h is null) return null;

        var state = new WindowsWindowState(
            X: x.Value,
            Y: y.Value,
            Width: w.Value,
            Height: h.Value,
            IsMaximized: root.GetBool("isMaximized") ?? false,
            SidebarOpen: root.GetBool("sidebarOpen") ?? true,
            InspectorOpen: root.GetBool("inspectorOpen") ?? false,
            SidebarWidth: ClampSidebarWidth(root.GetDouble("sidebarWidth") ?? DefaultSidebarWidth));

        return state.HasValidGeometry ? state : null;
    }
}

public sealed class WindowStateStore(string directory)
{
    public string DirectoryPath { get; } = directory;
    private string FilePath => Path.Combine(DirectoryPath, WindowsWindowState.FileName);

    public WindowsWindowState? Load()
    {
        if (!File.Exists(FilePath)) return null;
        try
        {
            return WindowsWindowState.Decode(File.ReadAllText(FilePath, Encoding.UTF8));
        }
        catch
        {
            return null;
        }
    }

    public void Save(WindowsWindowState state)
    {
        if (!state.HasValidGeometry) return;
        Directory.CreateDirectory(DirectoryPath);
        var tmpPath = Path.Combine(DirectoryPath, $"{WindowsWindowState.TmpPrefix}{Guid.NewGuid():N}.tmp");
        try
        {
            File.WriteAllText(tmpPath, state.Encode(), new UTF8Encoding(false));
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
