namespace Dsh.Core;

/// <summary>
/// 像素场景的取景换算（tech/windows-client 的 pixel-bitmap-direct-render）：
/// 放大倍数、可见区域、镜头落点与点选命中。放大倍数是每个场景像素占的设备像素数（整数），
/// 可见区域始终落在整场景像素上；视口与滚动位置只在这里换算，不参与场景计算（scale-visible-region）。
/// </summary>
public static class PixelView
{
    /// <summary>
    /// 取 [minScale, maxScale] 里让整幅图放得进视口的最大整数倍；都放不下时取 minScale（超出部分靠滚动）。
    /// 视口尺寸按 XAML 单位计，rasterizationScale 是每 XAML 单位对应的设备像素数。
    /// </summary>
    public static int FitScale(
        int imageWidth, int imageHeight,
        double viewportWidth, double viewportHeight,
        int minScale, int maxScale, double rasterizationScale)
    {
        if (minScale < 1) throw new ArgumentOutOfRangeException(nameof(minScale), "放大倍数必须是正整数");
        if (maxScale < minScale) throw new ArgumentOutOfRangeException(nameof(maxScale), "最大倍数不能小于最小倍数");
        if (!(rasterizationScale > 0)) throw new ArgumentOutOfRangeException(nameof(rasterizationScale));
        if (imageWidth <= 0 || imageHeight <= 0) return minScale;
        for (var scale = maxScale; scale >= minScale; scale--)
        {
            // 留一点余量吸收浮点误差
            var fitsWidth = imageWidth * (double)scale / rasterizationScale <= viewportWidth + 0.01;
            var fitsHeight = imageHeight * (double)scale / rasterizationScale <= viewportHeight + 0.01;
            if (fitsWidth && fitsHeight) return scale;
        }
        return minScale;
    }

    /// <summary>
    /// 滚动位置上的可见区域。偏移量与视口尺寸以设备像素计：起点取滚动到的整场景像素，
    /// 宽高取铺满视口所需的场景像素数并以图像边界为限；图像比视口小时整幅可见。
    /// </summary>
    public static PixelViewport VisibleViewport(
        int imageWidth, int imageHeight,
        double offsetX, double offsetY,
        double viewportWidth, double viewportHeight,
        int scale)
    {
        CheckScale(scale);
        var width = Math.Clamp((int)Math.Ceiling(viewportWidth / scale), 1, Math.Max(1, imageWidth));
        var height = Math.Clamp((int)Math.Ceiling(viewportHeight / scale), 1, Math.Max(1, imageHeight));
        var x = Math.Clamp((int)Math.Floor(offsetX / scale), 0, Math.Max(0, imageWidth - width));
        var y = Math.Clamp((int)Math.Floor(offsetY / scale), 0, Math.Max(0, imageHeight - height));
        return new PixelViewport(x, y, width, height);
    }

    /// <summary>
    /// 以某个场景像素为中心的固定取景（私聊的 Bot 工位场景）：宽高以图像边界为限，中心尽量落在焦点上。
    /// </summary>
    public static PixelViewport CenteredViewport(
        int imageWidth, int imageHeight, int focusX, int focusY, int width, int height)
    {
        var w = Math.Clamp(width, 1, Math.Max(1, imageWidth));
        var h = Math.Clamp(height, 1, Math.Max(1, imageHeight));
        return new PixelViewport(
            Math.Clamp(focusX - w / 2, 0, Math.Max(0, imageWidth - w)),
            Math.Clamp(focusY - h / 2, 0, Math.Max(0, imageHeight - h)),
            w,
            h);
    }

    /// <summary>
    /// 画有可见区域的位图相对视口左上角的落点（设备像素，不大于 0）：
    /// 可见区域起点乘以放大倍数再减去滚动偏移，取整到整设备像素，位图因此永远与设备像素网格对齐。
    /// </summary>
    public static int SurfaceOffset(int viewStart, double offset, int scale)
    {
        CheckScale(scale);
        // 可见区域起点取的是不晚于滚动位置的整场景像素，落点必在 (−scale, 0]；向零取整并夹回这个范围
        var rounded = (int)Math.Round(viewStart * (double)scale - offset, MidpointRounding.ToZero);
        return Math.Clamp(rounded, 1 - scale, 0);
    }

    /// <summary>镜头推近的整数倍序列：从 from 逐级放大到 to（含两端）。</summary>
    public static IReadOnlyList<int> ZoomSteps(int from, int to)
    {
        CheckScale(from);
        CheckScale(to);
        var steps = new List<int>();
        for (var scale = from; scale < to; scale++) steps.Add(scale);
        steps.Add(to);
        return steps;
    }

    /// <summary>
    /// 楼层画布上某个像素落在哪间房的包围盒里（含外墙与门）；落在走廊、留白或楼层范围外时为 null。
    /// </summary>
    public static string? RoomAt(PixelScene scene, string floorId, int canvasX, int canvasY)
    {
        if (canvasX < 0 || canvasY < 0 || !scene.Layouts.TryGetValue(floorId, out var layout)) return null;
        var tile = scene.LayoutRules.TileSize;
        var innerX = canvasX - (scene.LayoutRules.OriginX + PixelSceneRenderer.PaddingLeftTiles * tile);
        var innerY = canvasY - (scene.LayoutRules.OriginY + PixelSceneRenderer.PaddingTopTiles * tile);
        if (innerX < 0 || innerY < 0) return null;
        var cellX = innerX / tile;
        var cellY = innerY / tile;
        foreach (var box in layout.Rooms)
        {
            if (box.X <= cellX && cellX < box.X + box.Width && box.Y <= cellY && cellY < box.Y + box.Height)
            {
                return box.RoomId;
            }
        }
        return null;
    }

    private static void CheckScale(int scale)
    {
        if (scale < 1) throw new ArgumentOutOfRangeException(nameof(scale), "放大倍数必须是正整数");
    }
}
