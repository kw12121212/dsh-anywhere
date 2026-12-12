using System.Buffers.Binary;
using System.Text;
using Dsh.Core;
using Xunit;

namespace Dsh.Core.Tests;

/// <summary>
/// 索引帧缓冲、场景渲染与重绘调度（tech/windows-client 的 pixel-bitmap-direct-render）：
/// 瓦片与小人按帧清单的偏移直接从原始位图切片核对，放大只做整数倍最近邻。
/// </summary>
public sealed class PixelRenderTests
{
    private static PixelAtlas Atlas() => PixelAtlas.Load(
        File.ReadAllBytes(Path.Combine(TestFixtures.RepoRoot, "assets", "pixel", "generated", "atlas.bin")),
        File.ReadAllText(Path.Combine(TestFixtures.RepoRoot, "assets", "pixel", "generated", "frames.json"), Encoding.UTF8));

    private static PixelSceneSpec Spec() => PixelSceneSpec.Load(TestFixtures.LoadText("pixel-office/scene-spec.json"));

    private static PixelSceneRenderer Renderer() => new(Atlas(), Spec());

    private static DshJsonObject FixtureValue(string fixture, string file) =>
        DshJson.Parse(TestFixtures.LoadText($"pixel-office/fixtures/{fixture}/{file}.json"))!.AsObject!.GetObject("value")!;

    private static PixelScene Build(string fixture, int tick = 0) =>
        PixelScene.Build(Spec(), FixtureValue(fixture, "state"), FixtureValue(fixture, "live"), null, tick);

    private static PixelScene BuildRaw(string stateJson, string? liveJson = null, int tick = 0) =>
        PixelScene.Build(Spec(), DshJson.Parse(stateJson)!.AsObject, liveJson is null ? null : DshJson.Parse(liveJson)!.AsObject, null, tick);

    private static uint[] Pixels(PixelIndexFrame frame, int scale = 1)
    {
        var buffer = new byte[frame.Width * scale * frame.Height * scale * 4];
        frame.WriteBgra(buffer, frame.Width * scale, frame.Height * scale, scale);
        var pixels = new uint[frame.Width * scale * frame.Height * scale];
        for (var i = 0; i < pixels.Length; i++) pixels[i] = BinaryPrimitives.ReadUInt32LittleEndian(buffer.AsSpan(i * 4, 4));
        return pixels;
    }

    private static uint PixelAt(uint[] pixels, int width, int x, int y) => pixels[x + y * width];

    /// <summary>核对画布上一点等于帧清单里某幅图像的一个像素（基础调色板）。</summary>
    private static void AssertImagePixel(PixelAtlas atlas, PixelIndexFrame frame, string imageId, int canvasX, int canvasY, int col, int row)
    {
        var image = atlas.FindImage(imageId)!;
        var index = atlas.IndexAt(image, col, row);
        var pixels = Pixels(frame);
        Assert.True(
            (index == 0 ? 0u : atlas.Palette[index].ToBgra()) == PixelAt(pixels, frame.Width, canvasX, canvasY),
            $"画布 ({canvasX},{canvasY}) 应为 {imageId} 的像素 ({col},{row})，实际 {PixelAt(pixels, frame.Width, canvasX, canvasY):X8}");
    }

    private static void AssertSprite(PixelAtlas atlas, PixelIndexFrame frame, PixelSceneBot bot, PixelBotFact fact, int canvasX, int canvasY, bool grayscale, string frameId)
    {
        var appearance = atlas.AppearanceFor(fact.BotId, fact.Role, fact.Capabilities, fact.IsMainBot);
        var indices = atlas.ComposeCharacter(atlas.Frame(frameId)!, appearance);
        var palette = atlas.PaletteFor(appearance, fact.Color, grayscale);
        var pixels = Pixels(frame);
        var checkedPixels = 0;
        for (var row = 0; row < atlas.CharacterFrame.Height; row++)
        {
            for (var col = 0; col < atlas.CharacterFrame.Width; col++)
            {
                var index = indices[row * atlas.CharacterFrame.Width + col];
                if (index == 0) continue;
                var x = canvasX + col;
                var y = canvasY + row;
                if (x < 0 || y < 0 || x >= frame.Width || y >= frame.Height) continue;
                // 小人先画，状态图标在全部小人之后画且不与小人帧相交：小人帧上每个不透明像素都保持自己的颜色
                Assert.True(
                    palette[index].ToBgra() == PixelAt(pixels, frame.Width, x, y),
                    $"小人 {bot.BotId} 在画布 ({x},{y}) 的像素应为 {palette[index].ToBgra():X8}，实际 {PixelAt(pixels, frame.Width, x, y):X8}");
                checkedPixels++;
            }
        }
        Assert.True(checkedPixels > 300, $"小人 {bot.BotId} 落在画布内的像素应超过 300，实际 {checkedPixels}");
    }

    [Fact]
    public void PixelIndexFrame_TracksIndexAndPalette_AndClipsWrites()
    {
        PixelRgba[][] table = [[new PixelRgba(1, 2, 3, 255)], [new PixelRgba(9, 8, 7, 255), new PixelRgba(4, 5, 6, 255)]];
        var frame = new PixelIndexFrame(4, 3, table);
        frame.Fill(1, 1, 10, 10, 2, 1);
        Assert.Equal(((byte)2, (ushort)1), (frame.IndexAt(1, 1), frame.PaletteAt(3, 2)));
        Assert.Equal(((byte)0, (ushort)0), (frame.IndexAt(0, 0), frame.PaletteAt(0, 0)));
        Assert.Equal((byte)0, frame.IndexAt(4, 1));
        Assert.Equal((byte)0, frame.IndexAt(-1, 0));
        Assert.Equal((byte)0, frame.IndexAt(0, 99));
        frame.Set(0, 0, 1, 0);
        Assert.Equal((byte)1, frame.IndexAt(0, 0));
        frame.Clear();
        Assert.Equal((byte)0, frame.IndexAt(2, 2));
        Assert.Throws<ArgumentOutOfRangeException>(() => new PixelIndexFrame(-1, 3, table));
        Assert.Throws<ArgumentException>(() => new PixelIndexFrame(2, 2, []));
    }

    [Fact]
    public void PixelIndexFrame_BlitSkipsTransparent_Mirrors_AndClips()
    {
        PixelRgba[][] table = [[default, new PixelRgba(1, 1, 1, 255), new PixelRgba(2, 2, 2, 255)]];
        var frame = new PixelIndexFrame(4, 2, table);
        // 索引位图：[0 1 2] 贴到 x 等于 -1，再镜像贴到下一行
        frame.Blit(new byte[] { 0, 1, 2 }, 3, 1, -1, 0, 0);
        frame.Blit(new byte[] { 0, 1, 2 }, 3, 1, 1, 1, 0, mirror: true);
        Assert.Equal(((byte)1, (byte)2, (byte)0, (byte)0), (frame.IndexAt(0, 0), frame.IndexAt(1, 0), frame.IndexAt(2, 0), frame.IndexAt(3, 0)));
        Assert.Equal(((byte)0, (byte)2, (byte)1, (byte)0), (frame.IndexAt(0, 1), frame.IndexAt(1, 1), frame.IndexAt(2, 1), frame.IndexAt(3, 1)));
        // 已有不透明像素不被透明像素覆盖
        frame.Set(3, 1, 2, 0);
        frame.Blit(new byte[] { 0, 0 }, 2, 1, 2, 1, 0);
        Assert.Equal((byte)2, frame.IndexAt(3, 1));
        Assert.Throws<ArgumentException>(() => frame.Blit(new byte[] { 0 }, 2, 1, 0, 0, 0));

        var atlas = Atlas();
        var tileFrame = new PixelIndexFrame(16, 16, [atlas.Palette.ToArray()]);
        var tile = atlas.TileImage("floor")!;
        tileFrame.Blit(atlas, tile, 0, 0);
        for (var row = 0; row < 16; row++)
        {
            for (var col = 0; col < 16; col++)
            {
                Assert.Equal(atlas.IndexAt(tile, col, row), tileFrame.IndexAt(col, row));
            }
        }
        // 贴到负坐标时只留下落在帧内的右下角
        var clipped = new PixelIndexFrame(4, 4, [atlas.Palette.ToArray()]);
        clipped.Blit(atlas, tile, -14, -14);
        Assert.Equal(atlas.IndexAt(tile, 14, 14), clipped.IndexAt(0, 0));
        Assert.Equal(atlas.IndexAt(tile, 15, 15), clipped.IndexAt(1, 1));
        Assert.Equal((byte)0, clipped.IndexAt(2, 2));
        Assert.Equal((byte)0, clipped.IndexAt(3, 3));
    }

    [Fact]
    public void PixelIndexFrame_WriteBgraScalesByNearestNeighbour_AndClearsTarget()
    {
        PixelRgba[][] table =
        [
            [default],
            [default, new PixelRgba(200, 100, 50, 255), new PixelRgba(10, 20, 30, 255)],
        ];
        var frame = new PixelIndexFrame(2, 2, table);
        frame.Set(0, 0, 1, 1);
        frame.Set(1, 0, 2, 1);
        // (0,1) 与 (1,1) 保持透明：目标先被清成全透明
        var buffer = new byte[6 * 6 * 4];
        Array.Fill(buffer, (byte)0xFF);
        frame.WriteBgra(buffer, 6, 6, 3);
        var pixels = new uint[36];
        for (var i = 0; i < pixels.Length; i++) pixels[i] = BinaryPrimitives.ReadUInt32LittleEndian(buffer.AsSpan(i * 4, 4));
        var orange = new PixelRgba(200, 100, 50, 255).ToBgra();
        var blue = new PixelRgba(10, 20, 30, 255).ToBgra();
        for (var y = 0; y < 6; y++)
        {
            for (var x = 0; x < 6; x++)
            {
                var expected = y < 3 ? (x < 3 ? orange : blue) : 0u;
                Assert.Equal(expected, pixels[x + y * 6]);
            }
        }
        // 目标比帧乘放大倍数大时不越界写；小时裁掉多余部分
        var bigger = new byte[8 * 7 * 4];
        frame.WriteBgra(bigger, 8, 7, 3);
        Assert.Equal(0u, BinaryPrimitives.ReadUInt32LittleEndian(bigger.AsSpan(7 * 4, 4)));
        Assert.Equal(0u, BinaryPrimitives.ReadUInt32LittleEndian(bigger.AsSpan(6 * 8 * 4, 4)));
        var smaller = new byte[4 * 2 * 4];
        frame.WriteBgra(smaller, 4, 2, 3);
        Assert.Equal(orange, BinaryPrimitives.ReadUInt32LittleEndian(smaller.AsSpan(0, 4)));
        Assert.Equal(blue, BinaryPrimitives.ReadUInt32LittleEndian(smaller.AsSpan(3 * 4, 4)));
        Assert.Throws<ArgumentOutOfRangeException>(() => frame.WriteBgra(new byte[16], 2, 2, 0));
        Assert.Throws<ArgumentException>(() => frame.WriteBgra(new byte[15], 2, 2, 1));
    }

    [Fact]
    public void PixelSceneRenderer_FloorDrawsTilesFurnitureAndCorridorsFromAtlas()
    {
        var atlas = Atlas();
        var renderer = Renderer();
        var scene = Build("simple-packing");
        var layout = scene.Layouts["sec-alpha"];
        // 画布等于楼层四周各留白：左右各 1 格、上 2 格、下 1 格
        Assert.Equal(new PixelSize(18 * 16, 12 * 16), renderer.FloorImageSize(layout));
        var frame = renderer.RenderFloor(scene, "sec-alpha", false);
        Assert.Equal((18 * 16, 12 * 16), (frame.Width, frame.Height));
        const int left = 16;
        const int top = 32;
        void Tile(string imageId, int cellX, int cellY, int col, int row) =>
            AssertImagePixel(atlas, frame, imageId, left + cellX * 16 + col, top + cellY * 16 + row, col, row);

        // 房间内部是地板，外墙是墙，门在底边外墙，走廊是走廊砖；楼层范围外保持透明
        Tile("tile.floor", 2, 1, 0, 0);
        Tile("tile.floor", 10, 4, 7, 9);
        Tile("tile.wall", 1, 0, 0, 0);
        Tile("tile.wall", 7, 5, 15, 15);
        Tile("tile.door", 4, 7, 8, 8);
        Tile("tile.door", 12, 7, 8, 8);
        Tile("tile.corridor", 0, 0, 3, 3);
        Tile("tile.corridor", 8, 3, 0, 0);
        Tile("tile.corridor", 7, 8, 15, 15);
        // 家具：工位桌在工位格，显示器在工位右侧一格（取没被坐着的小人挡住的像素）
        Tile("tile.desk", 3, 2, 14, 5);
        Tile("tile.desk", 11, 2, 14, 5);
        Tile("tile.monitor", 4, 2, 12, 6);
        // 显示器透明处露出的是下面的地板砖
        Assert.Equal((byte)0, atlas.IndexAt(atlas.TileImage("monitor")!, 15, 0));
        Tile("tile.floor", 12, 2, 15, 0);
        var pixels = Pixels(frame);
        Assert.Equal(0u, PixelAt(pixels, frame.Width, 0, 0));
        Assert.Equal(0u, PixelAt(pixels, frame.Width, frame.Width - 1, frame.Height - 1));
        Assert.Equal(0u, PixelAt(pixels, frame.Width, left + 16 * 16, top + 3 * 16));
    }

    [Fact]
    public void PixelSceneRenderer_FloorDrawsBotsAtSeatsWithStatusIcons()
    {
        var atlas = Atlas();
        var renderer = Renderer();
        var scene = Build("simple-packing");
        var frame = renderer.RenderFloor(scene, "sec-alpha", false);
        const int left = 16;
        const int top = 32;
        // session-bot-1 在工位 (3,2)，session-bot-2 在工位 (5,2)，session-bot-3 在工位 (11,2)
        foreach (var (botId, seatX) in new[] { ("session-bot-1", 3), ("session-bot-2", 5), ("session-bot-3", 11) })
        {
            var bot = Assert.IsType<PixelSceneBot>(scene.Bot(botId));
            Assert.Equal(new PixelCell(seatX, 2), bot.Cell);
            Assert.Equal(PixelBotStatus.Idle, bot.Status);
            var fact = scene.BotFacts[botId];
            // 帧左上角等于脚点减锚点：脚点在工位格底边中点
            var frameX = left + seatX * 16 + 8 - atlas.CharacterFrame.AnchorX;
            var frameY = top + 2 * 16 + 15 - atlas.CharacterFrame.AnchorY;
            AssertSprite(atlas, frame, bot, fact, frameX, frameY, grayscale: false, "idle-0");
            // 状态图标（空闲）在所站格上方第 3 格，水平居中
            var icon = atlas.StatusIconImage("idle")!;
            var iconX = left + seatX * 16 + 8 - icon.Width / 2;
            var iconY = top + (2 - 3) * 16;
            var pixels = Pixels(frame);
            var seen = 0;
            for (var row = 0; row < icon.Height; row++)
            {
                for (var col = 0; col < icon.Width; col++)
                {
                    var index = atlas.IndexAt(icon, col, row);
                    if (index == 0) continue;
                    Assert.Equal(atlas.Palette[index].ToBgra(), PixelAt(pixels, frame.Width, iconX + col, iconY + row));
                    seen++;
                }
            }
            Assert.True(seen > 20, $"状态图标应有可见像素，实际 {seen}");
        }
        // 小人用各自的色表：基础调色板之外还有小人的色表
        Assert.True(frame.PaletteTable.Length > 1);
        Assert.Equal(atlas.Palette.ToArray(), frame.PaletteTable[0]);
    }

    [Fact]
    public void PixelSceneRenderer_FollowsStatusAnimationAndReducedMotion()
    {
        var atlas = Atlas();
        var renderer = Renderer();
        var state = """{"revision":1,"bots":[{"id":"w","name":"W","sessionId":"w"},{"id":"i","name":"I","sessionId":"i"}],"rooms":[{"id":"room-1","members":["w","i"]}]}""";
        var live = """{"work":{"bots":{"w":{"roomId":"room-1"}}}}""";
        var working = BuildRaw(state, live, 0);
        var w = Assert.IsType<PixelSceneBot>(working.Bot("w"));
        var i = Assert.IsType<PixelSceneBot>(working.Bot("i"));
        Assert.Equal((PixelBotStatus.Working, PixelBotStatus.Idle), (w.Status, i.Status));

        // 成员按 botId 排序：i 在工位 (3,2)，w 在工位 (5,2)
        var frame0 = renderer.RenderFloor(working, "open-floor", false);
        AssertSprite(atlas, frame0, w, working.BotFacts["w"], 16 + 5 * 16 + 8 - 16, 32 + 2 * 16 + 15 - 47, false, "work-0");
        AssertSprite(atlas, frame0, i, working.BotFacts["i"], 16 + 3 * 16 + 8 - 16, 32 + 2 * 16 + 15 - 47, false, "idle-0");

        // 每 TicksPerFrame 个 tick 换一帧：工作中 4 帧、空闲 2 帧
        var frame1 = renderer.RenderFloor(BuildRaw(state, live, PixelSceneRenderer.TicksPerFrame), "open-floor", false);
        AssertSprite(atlas, frame1, w, working.BotFacts["w"], 16 + 5 * 16 + 8 - 16, 32 + 2 * 16 + 15 - 47, false, "work-1");
        AssertSprite(atlas, frame1, i, working.BotFacts["i"], 16 + 3 * 16 + 8 - 16, 32 + 2 * 16 + 15 - 47, false, "idle-1");
        var frame4 = renderer.RenderFloor(BuildRaw(state, live, 4 * PixelSceneRenderer.TicksPerFrame), "open-floor", false);
        AssertSprite(atlas, frame4, w, working.BotFacts["w"], 16 + 5 * 16 + 8 - 16, 32 + 2 * 16 + 15 - 47, false, "work-0");

        // 减少动态效果：姿态固定取第 0 帧
        var still = renderer.RenderFloor(BuildRaw(state, live, 4 * PixelSceneRenderer.TicksPerFrame + 5), "open-floor", true);
        AssertSprite(atlas, still, w, working.BotFacts["w"], 16 + 5 * 16 + 8 - 16, 32 + 2 * 16 + 15 - 47, false, "work-0");
        AssertSprite(atlas, still, i, working.BotFacts["i"], 16 + 3 * 16 + 8 - 16, 32 + 2 * 16 + 15 - 47, false, "idle-0");
    }

    [Fact]
    public void PixelSceneRenderer_OfflineBotIsGreyed_AndStatusIconFollowsManifest()
    {
        var atlas = Atlas();
        var renderer = Renderer();
        var scene = BuildRaw("""{"revision":1,"bots":[{"id":"off","name":"O","sessionId":"off","sessionMissing":true,"color":"blue"},{"id":"wait","name":"A","sessionId":"wait"},{"id":"err","name":"E","sessionId":"err","blocked":{"x":1}},{"id":"done","name":"D","sessionId":"done"}],"rooms":[{"id":"room-1","members":["off","wait","err","done"]}]}""",
            """{"work":{"delegations":{"room-1":[{"id":"d1","botId":"done","status":"done"}]},"approvals":[{"id":"a1","botId":"wait"}]}}""");
        var frame = renderer.RenderFloor(scene, "open-floor", false);
        var off = Assert.IsType<PixelSceneBot>(scene.Bot("off"));
        // 成员按 botId 排序：done、err、off、wait 依次是第 0 到第 3 个工位
        Assert.Equal(new PixelCell(3, 7), off.Cell);
        AssertSprite(atlas, frame, off, scene.BotFacts["off"], 16 + 3 * 16 + 8 - 16, 32 + 7 * 16 + 15 - 47, grayscale: true, "idle-0");
        var pixels = Pixels(frame);
        foreach (var (botId, status, seatX, seatY) in new[] { ("done", "done", 3, 2), ("err", "error", 5, 2), ("off", "offline", 3, 7), ("wait", "waiting", 5, 7) })
        {
            Assert.Equal(PixelBotStatusText.FromId(status), scene.Bot(botId)!.Status);
            var icon = atlas.StatusIconImage(status)!;
            var seen = 0;
            for (var row = 0; row < icon.Height; row++)
            {
                for (var col = 0; col < icon.Width; col++)
                {
                    var index = atlas.IndexAt(icon, col, row);
                    if (index == 0) continue;
                    Assert.Equal(atlas.Palette[index].ToBgra(), PixelAt(pixels, frame.Width, 16 + seatX * 16 + col, 32 + (seatY - 3) * 16 + row));
                    seen++;
                }
            }
            Assert.True(seen > 20);
        }
    }

    [Fact]
    public void PixelSceneRenderer_ViewportRenderEqualsSameRegionOfFullRender()
    {
        var renderer = Renderer();
        var scene = Build("over-12-rooms");
        var full = renderer.RenderFloor(scene, "sec-alpha", false);
        Assert.Equal(((40 + 2) * 16, (27 + 3) * 16), (full.Width, full.Height));
        var fullPixels = Pixels(full);
        foreach (var viewport in new[] { new PixelViewport(0, 0, 100, 80), new PixelViewport(200, 150, 160, 120), new PixelViewport(500, 300, 200, 200) })
        {
            var part = renderer.RenderFloor(scene, "sec-alpha", false, viewport);
            Assert.Equal((viewport.Width, viewport.Height), (part.Width, part.Height));
            var partPixels = Pixels(part);
            Assert.Equal(viewport.Width * viewport.Height, partPixels.Length);
            var mismatches = 0;
            var first = "";
            for (var y = 0; y < viewport.Height; y++)
            {
                for (var x = 0; x < viewport.Width; x++)
                {
                    var actualPixel = partPixels[x + y * viewport.Width];
                    var expectedPixel = x + viewport.X < full.Width && y + viewport.Y < full.Height
                        ? fullPixels[x + viewport.X + (y + viewport.Y) * full.Width]
                        : 0u;
                    // 超出整图的像素在局部绘制里保持透明
                    if (x + viewport.X >= full.Width || y + viewport.Y >= full.Height)
                    {
                        Assert.Equal(0u, actualPixel);
                        continue;
                    }
                    if (expectedPixel == actualPixel) continue;
                    if (mismatches == 0) first = $"视口 ({viewport.X},{viewport.Y},{viewport.Width},{viewport.Height}) 内 ({x},{y})：整图 {expectedPixel:X8}，局部 {actualPixel:X8}";
                    mismatches++;
                }
            }
            Assert.True(mismatches == 0, $"局部绘制与整图对应区域不一致 {mismatches} 处；首处：{first}");
        }
        // 视口里有内容的像素确实被画出来（不是整块透明）
        var middle = Pixels(renderer.RenderFloor(scene, "sec-alpha", false, new PixelViewport(16, 32, 64, 64)));
        Assert.Contains(middle, pixel => pixel != 0);
    }

    [Fact]
    public void PixelSceneRenderer_RoomInteriorShowsOnlyThatRoomAndItsBots()
    {
        var atlas = Atlas();
        var renderer = Renderer();
        var scene = Build("simple-packing");
        var box = scene.Layouts["sec-alpha"].Rooms[0];
        Assert.Equal(new PixelSize(9 * 16, 11 * 16), renderer.RoomImageSize(box));
        var frame = renderer.RenderRoom(scene, "session-room-a", false);
        Assert.Equal((9 * 16, 11 * 16), (frame.Width, frame.Height));
        // 房间左上角落在留白处：左 1 格、上 2 格
        AssertImagePixel(atlas, frame, "tile.wall", 16, 32, 0, 0);
        AssertImagePixel(atlas, frame, "tile.floor", 16 + 16, 32 + 16, 0, 0);
        AssertImagePixel(atlas, frame, "tile.door", 16 + 3 * 16 + 8, 32 + 7 * 16 + 8, 8, 8);
        var pixels = Pixels(frame);
        Assert.Equal(0u, PixelAt(pixels, frame.Width, 0, 40));
        Assert.Equal(0u, PixelAt(pixels, frame.Width, frame.Width - 1, 40));
        // 成员 session-bot-1 在工位 (3,2)：房间内部画布里格坐标相对房间包围盒左上角
        AssertSprite(atlas, frame, Assert.IsType<PixelSceneBot>(scene.Bot("session-bot-1")), scene.BotFacts["session-bot-1"], 3 * 16 + 8 - 16, 32 + 2 * 16 + 15 - 47, false, "idle-0");
        // 这间房里只有两名成员：基础调色板之外最多两张小人色表（session-bot-3 在另一间房）
        Assert.InRange(frame.PaletteTable.Length, 2, 3);
        // 访客也画在房间内部：session-bot-3 被委派到 session-room-a 时出现在访客位
        var visiting = BuildRaw(
            """{"revision":1,"mainBotIds":["session-bot-1"],"bots":[{"id":"session-bot-1","name":"B1","role":"分析师","sessionId":"session-bot-1","color":"deepseek"},{"id":"session-bot-2","name":"B2","role":"运维","sessionId":"session-bot-2","color":"deepseek"},{"id":"session-bot-3","name":"B3","role":"财务","sessionId":"session-bot-3","color":"deepseek"}],"rooms":[{"id":"session-room-a","members":["session-bot-1","session-bot-2"],"sectionId":"sec-alpha"},{"id":"session-room-b","members":["session-bot-3"],"sectionId":"sec-alpha"}],"sections":[{"id":"sec-alpha","name":"Alpha"}]}""",
            """{"work":{"delegations":{"session-room-a":[{"id":"d1","botId":"session-bot-3","status":"running","startedAt":1}]}}}""");
        Assert.Equal("session-room-a", Assert.IsType<PixelSceneBot>(visiting.Bot("session-bot-3")).CurrentRoomId);
        var withVisitor = renderer.RenderRoom(visiting, "session-room-a", false);
        AssertSprite(atlas, withVisitor, Assert.IsType<PixelSceneBot>(visiting.Bot("session-bot-3")), visiting.BotFacts["session-bot-3"], 16 + 16 + 8 - 16, 32 + 16 + 15 - 47, false, "work-0");
        Assert.Throws<ArgumentException>(() => renderer.RenderRoom(scene, "no-such-room", false));
        Assert.Throws<ArgumentException>(() => renderer.RenderFloor(scene, "no-such-floor", false));
    }

    [Fact]
    public void PixelSceneRenderer_OpenFloorShowsUngroupedRoomsAndLooseBots()
    {
        var renderer = Renderer();
        var scene = Build("degrade-missing-fields");
        var layout = scene.Layouts["open-floor"];
        // 左走廊列 1 格加房间包围盒 7 格，行高 8 格加下方走廊行 1 格
        Assert.Equal(((8 + 2) * 16, (9 + 3) * 16), (renderer.FloorImageSize(layout).Width, renderer.FloorImageSize(layout).Height));
        var pixels = Pixels(renderer.RenderFloor(scene, "open-floor", false));
        // 开放区只在有不属于任何房间的 Bot 时出现；这个夹具的两个 Bot 都在房间里，所以只有房间
        Assert.Equal(((5 + 2) * 16, (6 + 3) * 16), (renderer.FloorImageSize(Build("home-resolution").Layouts["open-floor"]).Width, renderer.FloorImageSize(Build("home-resolution").Layouts["open-floor"]).Height));
        Assert.Contains(pixels, pixel => pixel != 0);
        var mixed = BuildRaw("""{"revision":1,"bots":[{"id":"u1"},{"id":"r1"},{"id":"r2"}],"rooms":[{"id":"room-a","members":["r1","r2"]}]}""");
        var mixedLayout = mixed.Layouts["open-floor"];
        var mixedFrame = renderer.RenderFloor(mixed, "open-floor", false);
        var mixedPixels = Pixels(mixedFrame);
        // 开放区成员 u1 坐在 (1,10)：楼层画布上该格的地板与小人都可见
        Assert.Equal(new PixelCell(1, 10), Assert.IsType<PixelSceneBot>(mixed.Bot("u1")).Cell);
        Assert.NotEqual(0u, PixelAt(mixedPixels, mixedFrame.Width, 16 + 1 * 16 + 4, 32 + 10 * 16 + 4));
        Assert.Equal(9, mixedLayout.OpenArea!.Y);
    }

    [Fact]
    public void PixelRenderScheduler_CoalescesThrottlesAndPauses()
    {
        var scheduler = new PixelRenderScheduler(minFrameIntervalMs: 80);
        Assert.False(scheduler.TryTakeRender(0));
        // 同一帧内多次数据变更合并为一次重绘
        for (var i = 0; i < 10; i++) scheduler.DataChanged();
        Assert.True(scheduler.TryTakeRender(100));
        Assert.False(scheduler.TryTakeRender(101));
        Assert.False(scheduler.Dirty);
        // 数据变更按最小帧间隔节流：间隔内的变更等到间隔结束才上屏
        scheduler.DataChanged();
        Assert.False(scheduler.TryTakeRender(179));
        Assert.True(scheduler.Dirty);
        Assert.True(scheduler.TryTakeRender(180));
        // 视口变化立即上屏，不受节流
        scheduler.DataChanged();
        scheduler.ViewportChanged();
        Assert.True(scheduler.TryTakeRender(181));
        // 暂停期间不重绘也不推进节拍
        scheduler.Pause();
        scheduler.DataChanged();
        Assert.False(scheduler.TryTakeRender(500));
        Assert.True(scheduler.Dirty);
        Assert.False(scheduler.TryTakeTick(500, 10));
        scheduler.Animating = true;
        Assert.False(scheduler.TryTakeTick(500, 10));
        // 恢复后立即补一次重绘
        scheduler.Resume();
        Assert.True(scheduler.TryTakeRender(500));
        Assert.False(scheduler.TryTakeRender(501));
        // 动画节拍按节拍间隔推进；节拍登记的重绘同样按最小帧间隔节流
        Assert.True(scheduler.TryTakeTick(510, 200));
        Assert.False(scheduler.TryTakeRender(579));
        Assert.True(scheduler.TryTakeRender(580));
        Assert.False(scheduler.TryTakeTick(600, 200));
        Assert.True(scheduler.TryTakeTick(710, 200));
        Assert.True(scheduler.TryTakeRender(711));
        // 没有会动的姿态帧时不推进节拍；减少动态效果同理
        scheduler.Animating = false;
        scheduler.DataChanged();
        Assert.True(scheduler.TryTakeRender(800));
        Assert.False(scheduler.TryTakeTick(900, 200));
        Assert.False(scheduler.Dirty);
        // 首次重绘不受节流
        var fresh = new PixelRenderScheduler(1000);
        fresh.DataChanged();
        Assert.True(fresh.TryTakeRender(0));
        Assert.Throws<ArgumentOutOfRangeException>(() => new PixelRenderScheduler(-1));
        Assert.Equal(80, scheduler.MinFrameIntervalMs);
        Assert.False(scheduler.Paused);
    }

    [Fact]
    public void PixelRenderScheduler_TickOnlyWhileVisibleAndAnimating()
    {
        var scheduler = new PixelRenderScheduler(0);
        scheduler.Animating = true;
        Assert.True(scheduler.TryTakeTick(0, 200));
        Assert.True(scheduler.TryTakeRender(0));
        Assert.False(scheduler.TryTakeTick(199, 200));
        scheduler.Pause();
        Assert.True(scheduler.Paused);
        Assert.False(scheduler.TryTakeTick(1000, 200));
        Assert.False(scheduler.TryTakeRender(1000));
        scheduler.Resume();
        Assert.True(scheduler.TryTakeTick(1000, 200));
        Assert.True(scheduler.TryTakeRender(1000));
        Assert.False(scheduler.TryTakeRender(1001));
    }

    [Fact]
    public void PixelOverview_RowsShowRoomsBadgesUnreadAndScrollThreshold()
    {
        var scene = BuildRaw(
            """{"revision":1,"bots":[{"id":"b1","name":"甲","sessionId":"b1"},{"id":"b2","name":"乙","sessionId":"b2"},{"id":"b3","name":"丙","sessionId":"b3"},{"id":"loose","name":"散","sessionId":"loose"}],"rooms":[{"id":"room-2","name":"群二","members":["b3"],"sectionId":"sec-1"},{"id":"room-1","name":"群一","members":["b1","b2"],"sectionId":"sec-1"},{"id":"room-x","name":"群X","members":["b3"]}],"sections":[{"id":"sec-1","name":"一层"}]}""",
            """{"work":{"approvals":[{"id":"a1","botId":"b3"}]}}""");
        // 等你处理的是 b3（在 room-x）；「需要你」汇总里另有一条目标为 room-1 的条目
        var needsYou = new NeedsYou.Summary(2,
        [
            new NeedsYou.Section("待审批", [new NeedsYou.Entry("room-1", "群一", "待审批", "x")]),
            new NeedsYou.Section("密钥与请求", [new NeedsYou.Entry("b9", "别的 Bot", "密钥与请求", "y")]),
        ]);
        var unread = new HashSet<string> { "room-2", "b1" };
        using (I18n.WithLang(Lang.Zh))
        {
            var floors = PixelOverview.Build(scene, needsYou, unread);
            Assert.Equal(["sec-1", "open-floor"], floors.Select(floor => floor.FloorId));
            var floor1 = floors[0];
            Assert.Equal("一层", floor1.Name);
            // 房间格按 roomId 码点升序；成员数来自去重后的成员
            Assert.Equal(["room-1", "room-2"], floor1.Rooms.Select(room => room.RoomId));
            Assert.Equal(["群一", "群二"], floor1.Rooms.Select(room => room.Name));
            Assert.Equal([2, 1], floor1.Rooms.Select(room => room.MemberCount));
            Assert.Equal([true, false], floor1.Rooms.Select(room => room.NeedsYou));
            Assert.Equal([false, true], floor1.Rooms.Select(room => room.Unread));
            Assert.False(floor1.ScrollsHorizontally);
            Assert.Empty(floor1.LooseBots);
            var open = floors[1];
            Assert.Equal("开放工位区", open.Name);
            Assert.Equal(["room-x"], open.Rooms.Select(room => room.RoomId));
            Assert.Equal([true], open.Rooms.Select(room => room.NeedsYou));
            Assert.Equal(["散"], open.LooseBots.Select(bot => bot.Name));
            Assert.False(open.ScrollsHorizontally);
        }
        Assert.Equal(new HashSet<string> { "room-1", "room-x" }, PixelOverview.NeedsYouRoomIds(scene, needsYou));
        // 没有「需要你」汇总时只按场景里等你处理的小人判定
        Assert.Equal(new HashSet<string> { "room-x" }, PixelOverview.NeedsYouRoomIds(scene, null));
        Assert.Empty(PixelOverview.NeedsYouRoomIds(Build("simple-packing"), null));

        var over = Build("over-12-rooms");
        var overRow = PixelOverview.Build(over, null, new HashSet<string>())[0];
        Assert.True(overRow.ScrollsHorizontally);
        Assert.True(PixelOverview.ScrollsHorizontally(Spec(), 13));
        Assert.False(PixelOverview.ScrollsHorizontally(Spec(), 12));
        Assert.DoesNotContain(PixelOverview.Build(Build("home-resolution"), null, new HashSet<string>()), floor => floor.ScrollsHorizontally);
    }

    [Fact]
    public void PixelOverview_UnreadTargetsFollowReadState()
    {
        var state = DsbotModels.DecodeState(DshJson.Parse("""{"revision":1,"mainBotIds":[],"bots":[{"id":"b1","name":"B1","sessionId":"b1"}],"rooms":[{"id":"r1","name":"R1","members":["b1"],"sessionId":"r1"}],"sections":[]}""")!);
        Assert.NotNull(state);
        var team = TeamHome.Assemble(state!);
        var readState = ReadState.Empty.Seed("h", [new KeyValuePair<string, long?>("b1", 100L)]);
        var unread = PixelOverview.UnreadTargets(team, readState, "h", null);
        Assert.Empty(unread);
        // r1 的 lastAt 大于已读时间时未读；打开的目标不算未读
        var later = TeamHome.Assemble(DsbotModels.DecodeState(DshJson.Parse("""{"revision":2,"mainBotIds":[],"bots":[{"id":"b1","name":"B1","sessionId":"b1"}],"rooms":[{"id":"r1","name":"R1","members":["b1"],"sessionId":"r1","lastAt":200}],"sections":[]}""")!)!);
        var unreadLater = PixelOverview.UnreadTargets(later, readState, "h", null);
        Assert.Contains("r1", unreadLater);
        Assert.DoesNotContain("b1", unreadLater);
        Assert.Empty(PixelOverview.UnreadTargets(later, readState, "h", "r1"));
        Assert.Empty(PixelOverview.UnreadTargets(null, readState, "h", null));
        Assert.Empty(PixelOverview.UnreadTargets(later, readState, null, null));
    }

    [Fact]
    public void PixelCommandMap_CoversEveryDesktopCommand()
    {
        var table = PixelCommandMap.Table;
        Assert.Equal(WindowsCommands.All.Count, table.Count);
        Assert.Equal(
            new[]
            {
                PixelCommandEquivalent.SearchBox, PixelCommandEquivalent.VisibleListPrevious, PixelCommandEquivalent.VisibleListNext,
                PixelCommandEquivalent.NeedsYouEntry, PixelCommandEquivalent.OverviewRoomList, PixelCommandEquivalent.MemberList,
                PixelCommandEquivalent.SharedTitleBar, PixelCommandEquivalent.SharedTitleBar, PixelCommandEquivalent.NewPart,
                PixelCommandEquivalent.FocusComposer, PixelCommandEquivalent.ChatPanel, PixelCommandEquivalent.SharedTitleBar,
                PixelCommandEquivalent.NavigateBack,
            },
            table.Select(row => row.Equivalent));
        Assert.Equal(PixelCommandEquivalent.Unsupported, PixelCommandMap.EquivalentOf("no-such-command"));
        Assert.Equal(PixelCommandEquivalent.Unsupported, PixelCommandMap.EquivalentOf(null));
        // side-chat 仍由交付旁路能力的变更补入；new-part 与 focus-composer 已随像素聊天面板交付
        Assert.All(table, row => Assert.True(PixelCommandMap.IsDelivered(row.Equivalent) != (row.Equivalent == PixelCommandEquivalent.ChatPanel)));
        Assert.Equal(PixelCommandEquivalent.NewPart, PixelCommandMap.EquivalentOf("new-part"));
        Assert.Equal(PixelCommandEquivalent.FocusComposer, PixelCommandMap.EquivalentOf("focus-composer"));
        Assert.Equal(PixelCommandEquivalent.ChatPanel, PixelCommandMap.EquivalentOf("side-chat"));
        using (I18n.WithLang(Lang.Zh))
        {
            Assert.Equal("像素办公室搜索框", PixelCommandMap.DisplayName(PixelCommandEquivalent.SearchBox));
            Assert.Contains("Ctrl+K", PixelCommandMap.FormatHelpText());
            Assert.Contains("像素办公室搜索框", PixelCommandMap.FormatHelpText());
        }
        using (I18n.WithLang(Lang.En))
        {
            Assert.Equal("Go back one level", PixelCommandMap.DisplayName(PixelCommandEquivalent.NavigateBack));
            Assert.Equal("Chat panel (delivered by a later change)", PixelCommandMap.DisplayName(PixelCommandEquivalent.ChatPanel));
            Assert.Equal("New part in the chat panel", PixelCommandMap.DisplayName(PixelCommandEquivalent.NewPart));
            Assert.Equal("Chat panel input box", PixelCommandMap.DisplayName(PixelCommandEquivalent.FocusComposer));
            Assert.Contains("Pixel office search box", PixelCommandMap.FormatHelpText());
        }
        Assert.Equal(2, PixelCommandMap.MoveIndex(5, 3, -1));
        Assert.Equal(4, PixelCommandMap.MoveIndex(5, 4, 1));
        Assert.Equal(0, PixelCommandMap.MoveIndex(5, 0, -1));
        Assert.Equal(0, PixelCommandMap.MoveIndex(1, 0, 1));
        Assert.Equal(-1, PixelCommandMap.MoveIndex(0, 0, 1));
        Assert.Equal(1, PixelCommandMap.FindIndex(["Alpha", "Beta group", "gamma"], "GROUP"));
        Assert.Equal(-1, PixelCommandMap.FindIndex(["Alpha"], "  "));
        Assert.Equal(-1, PixelCommandMap.FindIndex(["Alpha"], "z"));
    }

    [Fact]
    public void NativePrefs_PixelOfficeFlagDefaultsOff_AndRoundTrips()
    {
        Assert.False(new NativePrefs().PixelOfficeEnabled);
        Assert.False(NativePrefs.Decode(null).PixelOfficeEnabled);
        Assert.False(NativePrefs.Decode("not-json").PixelOfficeEnabled);
        Assert.False(NativePrefs.Decode("""{"themeMode":"dark"}""").PixelOfficeEnabled);
        Assert.False(NativePrefs.Decode("""{"pixelOfficeEnabled":"yes"}""").PixelOfficeEnabled);
        Assert.True(NativePrefs.Decode("""{"pixelOfficeEnabled":true}""").PixelOfficeEnabled);
        var on = new NativePrefs(PixelOfficeEnabled: true, LastChatId: "bot-1");
        var decoded = NativePrefs.Decode(on.Encode());
        Assert.True(decoded.PixelOfficeEnabled);
        Assert.Equal("bot-1", decoded.LastChatId);
        Assert.Contains("\"pixelOfficeEnabled\": true", on.Encode());
        Assert.False(NativePrefs.Decode(new NativePrefs().Encode()).PixelOfficeEnabled);
    }
}
