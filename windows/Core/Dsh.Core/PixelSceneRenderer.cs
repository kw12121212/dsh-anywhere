using System.Buffers.Binary;

namespace Dsh.Core;

/// <summary>可见区域（场景像素坐标，1 倍）：视口与滚动位置只影响绘制范围，不参与场景计算（scale-visible-region）。</summary>
public sealed record PixelViewport(int X, int Y, int Width, int Height);

/// <summary>整数尺寸。</summary>
public sealed record PixelSize(int Width, int Height);

/// <summary>
/// 调色板索引帧缓冲（tech/windows-client 的 pixel-bitmap-direct-render）：每个像素记调色板下标与色表号，
/// 下标 0 表示透明。色表 0 是帧清单的基础调色板（瓦片与图标），其余色表是小人按外观替换保留槽位后的调色板。
/// 上屏前由 <see cref="WriteBgra"/> 一次完成查色与整数倍最近邻放大，视图层不解释下标。
/// </summary>
public sealed class PixelIndexFrame
{
    private readonly byte[] _indices;
    private readonly ushort[] _palettes;

    public int Width { get; }
    public int Height { get; }

    /// <summary>色表集合：下标 0 为基础调色板。绘制结束时由渲染器换成只含本帧用到的色表。</summary>
    public PixelRgba[][] PaletteTable { get; internal set; }

    public PixelIndexFrame(int width, int height, PixelRgba[][] paletteTable)
    {
        if (width < 0 || height < 0) throw new ArgumentOutOfRangeException(nameof(width), "帧尺寸不能为负");
        if (paletteTable.Length == 0) throw new ArgumentException("至少需要基础调色板", nameof(paletteTable));
        Width = width;
        Height = height;
        PaletteTable = paletteTable;
        _indices = new byte[width * height];
        _palettes = new ushort[width * height];
    }

    public byte IndexAt(int x, int y)
    {
        if ((uint)x >= (uint)Width || (uint)y >= (uint)Height) return 0;
        return _indices[y * Width + x];
    }

    public ushort PaletteAt(int x, int y)
    {
        if ((uint)x >= (uint)Width || (uint)y >= (uint)Height) return 0;
        return _palettes[y * Width + x];
    }

    public void Clear()
    {
        Array.Clear(_indices);
        Array.Clear(_palettes);
    }

    public void Set(int x, int y, byte index, ushort palette)
    {
        if ((uint)x >= (uint)Width || (uint)y >= (uint)Height) return;
        _indices[y * Width + x] = index;
        _palettes[y * Width + x] = palette;
    }

    public void Fill(int x, int y, int width, int height, byte index, ushort palette = 0)
    {
        for (var row = y; row < y + height; row++)
        {
            for (var column = x; column < x + width; column++)
            {
                Set(column, row, index, palette);
            }
        }
    }

    /// <summary>贴帧清单里的一幅图像：跳过透明像素，越界部分裁掉。</summary>
    public void Blit(PixelAtlas atlas, PixelImage image, int tx, int ty, ushort palette = 0)
    {
        for (var row = 0; row < image.Height; row++)
        {
            var dy = ty + row;
            if (dy < 0 || dy >= Height) continue;
            for (var col = 0; col < image.Width; col++)
            {
                var dx = tx + col;
                if (dx < 0 || dx >= Width) continue;
                var index = atlas.IndexAt(image, col, row);
                if (index != 0) Set(dx, dy, index, palette);
            }
        }
    }

    /// <summary>贴合成的索引位图（小人帧）：跳过透明像素，支持水平镜像与越界裁剪。</summary>
    public void Blit(ReadOnlySpan<byte> source, int sourceWidth, int sourceHeight, int tx, int ty, ushort palette, bool mirror = false)
    {
        if (source.Length < sourceWidth * sourceHeight) throw new ArgumentException("索引位图长度不足", nameof(source));
        for (var row = 0; row < sourceHeight; row++)
        {
            var dy = ty + row;
            if (dy < 0 || dy >= Height) continue;
            for (var col = 0; col < sourceWidth; col++)
            {
                var dx = tx + col;
                if (dx < 0 || dx >= Width) continue;
                var srcCol = mirror ? sourceWidth - 1 - col : col;
                var index = source[row * sourceWidth + srcCol];
                if (index != 0) Set(dx, dy, index, palette);
            }
        }
    }

    /// <summary>
    /// 先把目标清成全透明，再按整数倍最近邻放大写成 BGRA8 预乘字节（每个源像素落成 scale 乘 scale 的块，
    /// 不插值）。目标是每行 targetWidth 乘 4 字节的像素缓冲；超出帧或目标范围的像素不写。
    /// </summary>
    public void WriteBgra(Span<byte> target, int targetWidth, int targetHeight, int scale)
    {
        if (scale < 1) throw new ArgumentOutOfRangeException(nameof(scale), "放大倍数必须是正整数");
        var rowBytes = checked(targetWidth * 4);
        if (target.Length < checked(rowBytes * targetHeight))
        {
            throw new ArgumentException("目标缓冲长度不足以容纳 targetWidth 乘 targetHeight 的 BGRA8 像素", nameof(target));
        }
        target.Clear();
        for (var ty = 0; ty < targetHeight; ty++)
        {
            var sy = ty / scale;
            if (sy >= Height) continue;
            var row = target.Slice(ty * rowBytes, rowBytes);
            for (var tx = 0; tx < targetWidth; tx++)
            {
                var sx = tx / scale;
                if (sx >= Width) continue;
                var at = sy * Width + sx;
                var index = _indices[at];
                if (index == 0) continue;
                var paletteId = _palettes[at];
                if (paletteId >= PaletteTable.Length) continue;
                var colors = PaletteTable[paletteId];
                if (index >= colors.Length) continue;
                var color = colors[index];
                if (color.A == 0) continue;
                BinaryPrimitives.WriteUInt32LittleEndian(row.Slice(tx * 4, 4), color.ToBgra());
            }
        }
    }
}

/// <summary>
/// 楼层与房间内部的像素场景渲染：把格布局、瓦片、小人与状态图标画进索引帧缓冲，只绘制可见区域。
/// 小人按帧清单的布局槽位与姿态帧合成，状态图标取清单的 statusIcons；楼层视图与房间内部都不画进度条与气泡。
/// 实例只在界面线程使用（内部缓存不加锁）。
/// </summary>
public sealed class PixelSceneRenderer
{
    /// <summary>
    /// 场景画布四周留白（格）：小人帧脚点在工位格底边、帧比工位格高出两格，状态图标再高出一格，
    /// 帧又比工位格左右各宽半格；留白让第一行房间、左走廊与右缘的小人和图标不被裁掉（表现层常量，不属于场景规格）。
    /// </summary>
    public const int PaddingLeftTiles = 1;
    public const int PaddingTopTiles = 2;
    public const int PaddingRightTiles = 1;
    public const int PaddingBottomTiles = 1;
    /// <summary>姿态帧切换节拍：每多少个 tick 换一帧（表现层常量，不属于场景规格）。</summary>
    public const int TicksPerFrame = 8;
    /// <summary>状态图标格在小人所站格上方第几格（与原型样例的摆放一致）。</summary>
    public const int IconRowsAboveCell = 3;

    private readonly PixelAtlas _atlas;
    private readonly PixelLayoutRules _rules;
    private readonly PixelRgba[][] _basePalette;
    private readonly Dictionary<string, byte[]> _spriteCache = new(StringComparer.Ordinal);
    private readonly Dictionary<string, PixelRgba[]> _paletteCache = new(StringComparer.Ordinal);

    public PixelSceneRenderer(PixelAtlas atlas, PixelSceneSpec spec)
    {
        _atlas = atlas;
        _rules = PixelLayoutRules.Read(spec);
        _basePalette = [atlas.Palette.ToArray()];
    }

    public PixelLayoutRules Rules => _rules;

    private int Tile => _rules.TileSize;

    /// <summary>楼层画布的像素尺寸（含四周留白）。</summary>
    public PixelSize FloorImageSize(PixelFloorLayout layout) => new(
        (layout.Width + PaddingLeftTiles + PaddingRightTiles) * Tile,
        (layout.Height + PaddingTopTiles + PaddingBottomTiles) * Tile);

    /// <summary>房间内部画布的像素尺寸（含四周留白）。</summary>
    public PixelSize RoomImageSize(PixelRoomBox room) => new(
        (room.Width + PaddingLeftTiles + PaddingRightTiles) * Tile,
        (room.Height + PaddingTopTiles + PaddingBottomTiles) * Tile);

    /// <summary>
    /// 画一个楼层。<paramref name="viewport"/> 为 null 时画整层；给出时只画这块可见区域，
    /// 返回的帧尺寸等于可见区域。减少动态效果时姿态固定取第 0 帧。
    /// </summary>
    public PixelIndexFrame RenderFloor(PixelScene scene, string floorId, bool reduceMotion, PixelViewport? viewport = null)
    {
        if (!scene.Layouts.TryGetValue(floorId, out var layout))
        {
            throw new ArgumentException($"场景里没有楼层 {floorId}", nameof(floorId));
        }
        var size = FloorImageSize(layout);
        var view = viewport ?? new PixelViewport(0, 0, size.Width, size.Height);
        var painter = new Painter(this, view);
        var cellLeft = _rules.OriginX + PaddingLeftTiles * Tile;
        var cellTop = _rules.OriginY + PaddingTopTiles * Tile;

        // 瓦片层：只遍历与可见区域相交的格。
        var fromX = Math.Max(0, (view.X - cellLeft) / Tile);
        var toX = Math.Min(layout.Width - 1, (view.X + view.Width - 1 - cellLeft) / Tile);
        var fromY = Math.Max(0, (view.Y - cellTop) / Tile);
        var toY = Math.Min(layout.Height - 1, (view.Y + view.Height - 1 - cellTop) / Tile);
        for (var cellY = fromY; cellY <= toY; cellY++)
        {
            for (var cellX = fromX; cellX <= toX; cellX++)
            {
                var tile = layout.CellKind(cellX, cellY) switch
                {
                    PixelCellKind.Wall => "wall",
                    PixelCellKind.Door => "door",
                    PixelCellKind.Corridor => "corridor",
                    PixelCellKind.Floor or PixelCellKind.OpenFloor => "floor",
                    _ => null,
                };
                if (tile is null) continue;
                painter.Tile(tile, cellLeft + cellX * Tile, cellTop + cellY * Tile);
            }
        }
        painter.Furniture(layout.Furniture, cellLeft, cellTop);
        painter.Bots(scene, scene.Bots.Where(bot => bot.FloorId == floorId), cellLeft, cellTop, reduceMotion);
        return painter.Finish();
    }

    /// <summary>
    /// 画房间内部：只含这间房的包围盒（外墙、内部与门）与当前在这间房里的小人（成员工位与访客位）。
    /// </summary>
    public PixelIndexFrame RenderRoom(PixelScene scene, string roomId, bool reduceMotion, PixelViewport? viewport = null)
    {
        if (scene.Room(roomId) is not { } room
            || !scene.Layouts.TryGetValue(room.FloorId, out var layout)
            || layout.Room(roomId) is not { } box)
        {
            throw new ArgumentException($"场景里没有房间 {roomId}", nameof(roomId));
        }
        var size = RoomImageSize(box);
        var view = viewport ?? new PixelViewport(0, 0, size.Width, size.Height);
        var painter = new Painter(this, view);
        var cellLeft = _rules.OriginX + PaddingLeftTiles * Tile - box.X * Tile;
        var cellTop = _rules.OriginY + PaddingTopTiles * Tile - box.Y * Tile;
        for (var cellY = box.Y; cellY < box.Y + box.Height; cellY++)
        {
            for (var cellX = box.X; cellX < box.X + box.Width; cellX++)
            {
                var inside = box.Interior.X <= cellX && cellX < box.Interior.X + box.Interior.Width
                    && box.Interior.Y <= cellY && cellY < box.Interior.Y + box.Interior.Height;
                var tile = inside ? "floor" : cellX == box.Door.X && cellY == box.Door.Y ? "door" : "wall";
                painter.Tile(tile, cellLeft + cellX * Tile, cellTop + cellY * Tile);
            }
        }
        painter.Furniture(RoomFurniture(layout, box), cellLeft, cellTop);
        painter.Bots(scene, scene.Bots.Where(bot => bot.CurrentRoomId == roomId), cellLeft, cellTop, reduceMotion);
        return painter.Finish();
    }

    private PixelAppearance AppearanceOf(PixelBotFact fact) =>
        _atlas.AppearanceFor(fact.BotId, fact.Role, fact.Capabilities, fact.IsMainBot);

    private PixelRgba[] CharacterPalette(PixelBotFact fact, PixelAppearance appearance, bool grayscale)
    {
        var key = string.Join('|', appearance.Hair, appearance.Skin, appearance.Body, appearance.Outfit, appearance.Prop ?? "", fact.Color ?? "", grayscale ? "gray" : "color");
        if (!_paletteCache.TryGetValue(key, out var colors))
        {
            colors = _atlas.PaletteFor(appearance, fact.Color, grayscale);
            _paletteCache[key] = colors;
        }
        return colors;
    }

    private byte[] Sprite(PixelCharacterFrame frame, PixelAppearance appearance)
    {
        var key = string.Join('|', frame.Id, appearance.Hair, appearance.Skin, appearance.Body, appearance.Outfit, appearance.Prop ?? "");
        if (!_spriteCache.TryGetValue(key, out var indices))
        {
            indices = _atlas.ComposeCharacter(frame, appearance);
            _spriteCache[key] = indices;
        }
        return indices;
    }

    /// <summary>房间内部只画这间房内部的家具。</summary>
    private static IEnumerable<PixelFurniture> RoomFurniture(PixelFloorLayout layout, PixelRoomBox box) =>
        layout.Furniture.Where(item =>
            box.Interior.X <= item.X && item.X < box.Interior.X + box.Interior.Width
            && box.Interior.Y <= item.Y && item.Y < box.Interior.Y + box.Interior.Height);

    /// <summary>一次绘制的临时状态：可见区域、索引帧与本帧用到的色表。</summary>
    private sealed class Painter
    {
        private readonly PixelSceneRenderer _renderer;
        private readonly PixelViewport _view;
        private readonly List<PixelRgba[]> _palettes;
        private readonly Dictionary<PixelRgba[], ushort> _paletteIds = new();

        public Painter(PixelSceneRenderer renderer, PixelViewport view)
        {
            _renderer = renderer;
            _view = view;
            _palettes = [renderer._basePalette[0]];
            Frame = new PixelIndexFrame(view.Width, view.Height, renderer._basePalette);
        }

        public PixelIndexFrame Frame { get; }

        /// <summary>贴一块瓦片或图标（帧清单图像），整幅落在可见区域外时不画；清单缺这幅图像时不画。</summary>
        public void Tile(string imageId, int sceneX, int sceneY)
        {
            if (_renderer._atlas.TileImage(imageId) is not { } image) return;
            var x = sceneX - _view.X;
            var y = sceneY - _view.Y;
            if (x + image.Width <= 0 || y + image.Height <= 0 || x >= _view.Width || y >= _view.Height) return;
            Frame.Blit(_renderer._atlas, image, x, y);
        }

        public void Furniture(IEnumerable<PixelFurniture> furniture, int cellLeft, int cellTop)
        {
            foreach (var item in furniture)
            {
                Tile(item.Kind == PixelFurnitureKind.Desk ? "desk" : "monitor", cellLeft + item.X * _renderer.Tile, cellTop + item.Y * _renderer.Tile);
            }
        }

        public void Bots(PixelScene scene, IEnumerable<PixelSceneBot> bots, int cellLeft, int cellTop, bool reduceMotion)
        {
            var atlas = _renderer._atlas;
            var tile = _renderer.Tile;
            // 小人先画，状态图标在全部小人之后再画，保证图标不被任何小人帧压住。
            var drawn = new List<(PixelCell Cell, string Status)>();
            // 按所站格的 y、x 再按 botId 排序：靠下的小人后画，站在走廊里时不压住靠上的。
            foreach (var bot in bots.Where(bot => bot.Cell is not null)
                         .OrderBy(bot => bot.Cell!.Y)
                         .ThenBy(bot => bot.Cell!.X)
                         .ThenBy(bot => bot.BotId, PixelCodepointComparer.Instance))
            {
                var cell = bot.Cell!;
                var frames = atlas.FramesOfAnim(atlas.AnimForStatus(PixelBotStatusText.Id(bot.Status)));
                if (frames.Count == 0) continue;
                var frame = frames[reduceMotion ? 0 : (int)((uint)scene.Tick / TicksPerFrame) % frames.Count];
                var fact = scene.BotFacts[bot.BotId];
                var appearance = _renderer.AppearanceOf(fact);
                var x = cellLeft + cell.X * tile + tile / 2 - atlas.CharacterFrame.AnchorX - _view.X;
                // 脚点落在所站格最下面一行像素（与原型样例的摆放一致）。
                var y = cellTop + cell.Y * tile + tile - 1 - atlas.CharacterFrame.AnchorY - _view.Y;
                Frame.Blit(
                    _renderer.Sprite(frame, appearance),
                    atlas.CharacterFrame.Width,
                    atlas.CharacterFrame.Height,
                    x,
                    y,
                    PaletteId(_renderer.CharacterPalette(fact, appearance, bot.Status == PixelBotStatus.Offline)));
                drawn.Add((cell, PixelBotStatusText.Id(bot.Status)));
            }
            foreach (var (cell, status) in drawn)
            {
                if (atlas.StatusIconImage(status) is not { } icon) continue;
                var iconX = cellLeft + cell.X * tile + tile / 2 - icon.Width / 2 - _view.X;
                var iconY = cellTop + (cell.Y - IconRowsAboveCell) * tile - _view.Y;
                if (iconX + icon.Width <= 0 || iconY + icon.Height <= 0 || iconX >= _view.Width || iconY >= _view.Height) continue;
                Frame.Blit(atlas, icon, iconX, iconY);
            }
        }

        private ushort PaletteId(PixelRgba[] colors)
        {
            // 数组按引用比较：同一外观与主色的色表只登记一次。
            if (!_paletteIds.TryGetValue(colors, out var id))
            {
                id = (ushort)_palettes.Count;
                _palettes.Add(colors);
                _paletteIds[colors] = id;
            }
            return id;
        }

        public PixelIndexFrame Finish()
        {
            Frame.PaletteTable = _palettes.ToArray();
            return Frame;
        }
    }
}

/// <summary>
/// 重绘调度的决策逻辑（tech/windows-client 的 pixel-bitmap-direct-render）：
/// 同一帧内的多次数据变更合并为一次重绘；数据变更按最小帧间隔节流；视口变化立即重绘；
/// 暂停期间既不重绘也不推进动画节拍，恢复后立即补一次重绘。不读取时钟，时刻由调用方传入。
/// </summary>
public sealed class PixelRenderScheduler
{
    private bool _dataDirty;
    private bool _viewportDirty;
    private bool _animationDirty;
    private long? _lastRenderAt;
    private long? _lastTickAt;

    public PixelRenderScheduler(long minFrameIntervalMs)
    {
        if (minFrameIntervalMs < 0) throw new ArgumentOutOfRangeException(nameof(minFrameIntervalMs));
        MinFrameIntervalMs = minFrameIntervalMs;
    }

    /// <summary>两次数据重绘之间的最小间隔（毫秒）。</summary>
    public long MinFrameIntervalMs { get; }

    /// <summary>窗口不可见或最小化时暂停节拍与重绘。</summary>
    public bool Paused { get; private set; }

    /// <summary>当前画面是否有需要动画节拍的内容（会动的姿态帧）；减少动态效果时保持 false。</summary>
    public bool Animating { get; set; }

    public bool Dirty => _dataDirty || _viewportDirty || _animationDirty;

    public void DataChanged() => _dataDirty = true;

    public void ViewportChanged() => _viewportDirty = true;

    public void Pause() => Paused = true;

    public void Resume() => Paused = false;

    /// <summary>动画节拍是否到期；到期时记下本次节拍并登记一次动画重绘。</summary>
    public bool TryTakeTick(long nowMs, long tickIntervalMs)
    {
        if (Paused || !Animating || (_lastTickAt is { } lastTick && nowMs - lastTick < tickIntervalMs)) return false;
        _lastTickAt = nowMs;
        _animationDirty = true;
        return true;
    }

    /// <summary>调用方取走一次重绘：有待绘变更且没有被节流时清脏并返回 true。</summary>
    public bool TryTakeRender(long nowMs)
    {
        if (Paused || !Dirty) return false;
        // 视口变化（滚动、缩放）立即上屏；只有数据与动画变更按最小帧间隔节流。
        var throttled = !_viewportDirty && _lastRenderAt is { } lastRender && nowMs - lastRender < MinFrameIntervalMs;
        if (throttled) return false;
        _dataDirty = _viewportDirty = _animationDirty = false;
        _lastRenderAt = nowMs;
        return true;
    }
}
