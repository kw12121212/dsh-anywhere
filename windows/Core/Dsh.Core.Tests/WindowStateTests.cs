using Dsh.Core;
using Xunit;

namespace Dsh.Core.Tests;

public sealed class WindowStateTests
{
    private static string MakeTempDir()
    {
        var dir = Path.Combine(Path.GetTempPath(), $"dsh-winstate-{Guid.NewGuid():N}");
        Directory.CreateDirectory(dir);
        return dir;
    }

    [Fact]
    public void ResolveStartupPlacement_Visible_PartiallyVisible_Offscreen_AndMaximizedOffscreen()
    {
        var primary = new ScreenRect(0, 0, 1920, 1080);
        IReadOnlyList<ScreenRect> screens = [primary];

        // 1. 无保存态 -> 主屏居中默认尺寸
        var noSaved = WindowsWindowState.ResolveStartupPlacement(null, screens, primary);
        Assert.Equal(WindowsWindowState.DefaultWidth, noSaved.Width);
        Assert.Equal(WindowsWindowState.DefaultHeight, noSaved.Height);
        Assert.Equal((1920 - noSaved.Width) / 2, noSaved.X);
        Assert.False(noSaved.IsMaximized);

        // 2. 屏幕内可见位置原样恢复
        var visible = new WindowsWindowState(200, 120, 1200, 800, IsMaximized: false, SidebarOpen: false, InspectorOpen: true, SidebarWidth: 280);
        var restored = WindowsWindowState.ResolveStartupPlacement(visible, screens, primary);
        Assert.Equal(200, restored.X);
        Assert.Equal(120, restored.Y);
        Assert.Equal(1200, restored.Width);
        Assert.Equal(800, restored.Height);
        Assert.False(restored.SidebarOpen);
        Assert.True(restored.InspectorOpen);
        Assert.Equal(280, restored.SidebarWidth);

        // 3. 部分重叠仍保留原位置
        var partial = new WindowsWindowState(-300, 100, 1000, 600);
        Assert.True(partial.IntersectsAnyScreen(screens));
        var partialRestored = WindowsWindowState.ResolveStartupPlacement(partial, screens, primary);
        Assert.Equal(-300, partialRestored.X);

        // 4. 拔掉外接屏后完全离屏 -> 主屏居中回退
        var offscreen = new WindowsWindowState(5000, 3000, 1200, 800, IsMaximized: false);
        Assert.False(offscreen.IntersectsAnyScreen(screens));
        var fallback = WindowsWindowState.ResolveStartupPlacement(offscreen, screens, primary);
        Assert.Equal((1920 - fallback.Width) / 2, fallback.X);
        Assert.False(fallback.IsMaximized);

        // 5. 离屏最大化 -> 主屏居中坐标且保留最大化
        var offscreenMax = new WindowsWindowState(5000, 3000, 1200, 800, IsMaximized: true);
        var fallbackMax = WindowsWindowState.ResolveStartupPlacement(offscreenMax, screens, primary);
        Assert.Equal((1920 - fallbackMax.Width) / 2, fallbackMax.X);
        Assert.True(fallbackMax.IsMaximized);
    }

    [Fact]
    public void WindowStateStore_AtomicRoundTrip_ClampsSidebar_ToleratesCorrupt_AndKeepsConfigUntouched()
    {
        var dir = MakeTempDir();
        try
        {
            var cfgStore = new HarnessConfigStore(dir);
            cfgStore.Save("https://dsh.example.test/");

            var store = new WindowStateStore(dir);
            Assert.Null(store.Load());

            var state = new WindowsWindowState(300, 200, 1100, 700, IsMaximized: true, SidebarOpen: true, InspectorOpen: true, SidebarWidth: 999);
            store.Save(state);

            // 无 .tmp 残留且 config.json 未受影响
            var tmpLeftovers = Directory.GetFiles(dir)
                .Select(Path.GetFileName)
                .Where(n => n!.StartsWith(WindowsWindowState.TmpPrefix, StringComparison.Ordinal))
                .ToList();
            Assert.Empty(tmpLeftovers);
            Assert.Equal(HarnessConfigLoadResult.Ok("https://dsh.example.test/"), cfgStore.Load());

            var loaded = store.Load();
            Assert.NotNull(loaded);
            Assert.Equal(300, loaded!.X);
            Assert.Equal(1100, loaded.Width);
            Assert.True(loaded.IsMaximized);
            Assert.True(loaded.InspectorOpen);
            Assert.Equal(WindowsWindowState.MaxSidebarWidth, loaded.SidebarWidth);

            // 损坏或尺寸非法（<=0）容错返回 null
            File.WriteAllText(Path.Combine(dir, WindowsWindowState.FileName), "{not-json");
            Assert.Null(store.Load());
            File.WriteAllText(Path.Combine(dir, WindowsWindowState.FileName), """{"x":0,"y":0,"width":0,"height":600}""");
            Assert.Null(store.Load());
        }
        finally
        {
            Directory.Delete(dir, recursive: true);
        }
    }
}
