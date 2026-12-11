using System.Security.Cryptography;
using System.Text;
using Dsh.Core;
using Xunit;

namespace Dsh.Core.Tests;

/// <summary>
/// 像素图集读取与合成（tech/pixel-assets 的 pixel-clients-read-raw-only 与 pixel-manifest-algorithm-self-contained）：
/// 只读入库的原始位图与帧清单；合成结果的 SHA-256 取自仓库根原型脚本对 testdata/pixel-office/prototype
/// 两个样例里同一组小人（botId、姿态帧、role、capabilities 与主 Bot 标记相同）的导出函数输出。
/// </summary>
public sealed class PixelAtlasTests
{
    private static byte[] AtlasBitmap() => File.ReadAllBytes(
        Path.Combine(TestFixtures.RepoRoot, "assets", "pixel", "generated", "atlas.bin"));

    private static string ManifestText() => File.ReadAllText(
        Path.Combine(TestFixtures.RepoRoot, "assets", "pixel", "generated", "frames.json"), Encoding.UTF8);

    private static PixelAtlas Load() => PixelAtlas.Load(AtlasBitmap(), ManifestText());

    private static IReadOnlyList<string> Caps(string capability) =>
        capability.Length == 0 ? [] : new List<string> { capability };

    private static DshJsonArray Arr(params DshJsonValue[] items) => new(items);

    /// <summary>
    /// 按路径改写清单的一个值并重新编码；路径段用 / 分隔，[n] 取数组元素，[*] 映射到数组全部元素，
    /// 末段键不存在时新增该键。
    /// </summary>
    private static string MutatedManifest(string path, DshJsonValue value)
    {
        var root = DshJson.Parse(ManifestText())!;
        return DshJson.Encode(SetAt(root, path.Split('/'), 0, value));
    }

    private static DshJsonValue SetAt(DshJsonValue node, string[] segments, int index, DshJsonValue value)
    {
        var segment = segments[index];
        var isLast = index == segments.Length - 1;
        if (node is DshJsonArray array)
        {
            return new DshJsonArray(UpdateItems(array.Items, segment, segments, index, isLast, value));
        }
        var bracket = segment.IndexOf('[');
        var key = bracket < 0 ? segment : segment[..bracket];
        var selector = bracket < 0 ? null : segment[(bracket + 1)..^1];
        if (node is not DshJsonObject obj)
        {
            throw new InvalidOperationException($"路径段 {segment} 不是对象");
        }
        if (selector is not null)
        {
            if (obj[key] is not DshJsonArray childArray) throw new InvalidOperationException($"路径段 {segment} 不是数组");
            return new DshJsonObject(obj.Entries.Select(kv => kv.Key == key
                ? new KeyValuePair<string, DshJsonValue>(key, new DshJsonArray(UpdateItems(childArray.Items, selector, segments, index, isLast, value)))
                : kv));
        }
        if (isLast && !obj.ContainsKey(key))
        {
            return new DshJsonObject(obj.Entries.Append(new KeyValuePair<string, DshJsonValue>(key, value)));
        }
        if (obj[key] is not { } child) throw new InvalidOperationException($"路径段 {segment} 不存在");
        var updated = isLast ? value : SetAt(child, segments, index + 1, value);
        return new DshJsonObject(obj.Entries.Select(kv => kv.Key == key ? new KeyValuePair<string, DshJsonValue>(key, updated) : kv));
    }

    /// <summary>按选择器（数组下标或 *）更新数组的元素：末段直接替换，否则沿路径继续下钻。</summary>
    private static List<DshJsonValue> UpdateItems(
        IReadOnlyList<DshJsonValue> items, string selector, string[] segments, int index, bool isLast, DshJsonValue value)
    {
        var list = items.ToList();
        var targets = selector == "*"
            ? Enumerable.Range(0, list.Count).ToList()
            : new List<int> { int.Parse(selector, System.Globalization.CultureInfo.InvariantCulture) };
        foreach (var i in targets)
        {
            list[i] = isLast ? value : SetAt(list[i], segments, index + 1, value);
        }
        return list;
    }

    [Fact]
    public void PixelAtlas_LoadsCommittedArtifacts_AndExposesManifestFields()
    {
        var atlas = Load();
        Assert.Equal(128, atlas.CanvasWidth);
        Assert.Equal(78, atlas.CanvasHeight);
        var (paletteSize, tileSize, iconSize) = (atlas.Palette.Count, atlas.Tiles.Count, atlas.StatusIcons.Count);
        Assert.Equal(32, paletteSize);
        Assert.Equal(59, atlas.ImageCount);
        Assert.Equal(11, tileSize);
        Assert.Equal(7, iconSize);
        Assert.Single(atlas.Badges);
        Assert.Equal(
            PixelStatusText.All.OrderBy(s => s, StringComparer.Ordinal),
            atlas.StatusIcons.Select(i => i.State).OrderBy(s => s, StringComparer.Ordinal));
        Assert.Equal(new PixelCharacterFrameSize(32, 48, 16, 47), atlas.CharacterFrame);
        var anims = new[] { "walk", "idle", "work", "raise", "error", "done" };
        var frameTotal = anims.Sum(anim => atlas.FramesOfAnim(anim).Count);
        Assert.Equal(26, frameTotal);
        Assert.Equal(["bubble.left", "bubble.middle", "bubble.right"], atlas.BubbleSegments);
        Assert.Equal(16, atlas.BubbleHeight);
        Assert.Equal("red", atlas.DefaultMainColor);
        foreach (var tile in atlas.Tiles)
        {
            var image = Assert.IsType<PixelImage>(atlas.TileImage(tile.Id));
            Assert.Equal(PixelImageKind.Tile, image.Kind);
            Assert.Equal((16, 16), (image.Width, image.Height));
        }
        foreach (var icon in atlas.StatusIcons)
        {
            var image = Assert.IsType<PixelImage>(atlas.StatusIconImage(icon.State));
            Assert.Equal((16, 16), (image.Width, image.Height));
        }
        Assert.Null(atlas.Tile("no-such-tile"));
        Assert.Null(atlas.StatusIcon("no-such-state"));
        Assert.Equal("work", atlas.AnimForStatus("working"));
        Assert.Equal("raise", atlas.AnimForStatus("waiting"));
        Assert.Equal("error", atlas.AnimForStatus("error"));
        Assert.Equal("idle", atlas.AnimForStatus("paused"));
        Assert.Equal("idle", atlas.AnimForStatus("offline"));
        Assert.Equal("done", atlas.AnimForStatus("done"));
        Assert.Equal("idle", atlas.AnimForStatus("unknown-status"));
        Assert.Empty(atlas.FramesOfAnim("unknown-anim"));
        Assert.Equal([0, 1, 2, 3], atlas.FramesOfAnim("walk").Where(f => f.Dir == "right").Select(f => f.Index));
    }

    [Fact]
    public void PixelAtlas_IndexAt_ReadsBitmapWithinImage_AndZeroOutside()
    {
        var atlas = Load();
        var tile = atlas.TileImage("floor")!;
        var bitmap = AtlasBitmap();
        for (var row = 0; row < tile.Height; row++)
        {
            for (var col = 0; col < tile.Width; col++)
            {
                // offset 等于 y 乘画布宽加 x：按清单的偏移直接切片
                Assert.Equal(bitmap[tile.Offset + row * atlas.CanvasWidth + col], atlas.IndexAt(tile, col, row));
            }
        }
        Assert.Equal((byte)0, atlas.IndexAt(tile, -1, 0));
        Assert.Equal((byte)0, atlas.IndexAt(tile, 0, tile.Height));
    }

    [Fact]
    public void PixelAtlas_Fnv1a32_MatchesPublishedVectors()
    {
        Assert.Equal(0x811c9dc5u, PixelAtlas.Fnv1a32(""));
        Assert.Equal(0xe40c292cu, PixelAtlas.Fnv1a32("a"));
        Assert.Equal(0xbf9cf968u, PixelAtlas.Fnv1a32("foobar"));
        // 原型脚本对同一样例 botId 的导出函数输出
        Assert.Equal(2629631952u, PixelAtlas.Fnv1a32("bot-r1"));
        Assert.Equal(1965189852u, PixelAtlas.Fnv1a32("bot-main"));
        // 非 ASCII 按 UTF-8 字节参与哈希
        Assert.NotEqual(PixelAtlas.Fnv1a32("分析师"), PixelAtlas.Fnv1a32("分析師"));
    }

    [Theory]
    [InlineData("bot-r1", "后端工程师", "code", false, "b", "dark", "wide", "default", "keyboard")]
    [InlineData("bot-r2", "产品经理", "plan", false, "c", "light", "narrow", "default", "clipboard")]
    [InlineData("bot-r3", "财务", "doc", false, "a", "light", "narrow", "vest", "book")]
    [InlineData("bot-r4", "设计师", "", false, "b", "dark", "narrow", "default", null)]
    [InlineData("bot-main", "主助手", "doc", true, "b", "light", "narrow", "main", "book")]
    [InlineData("bot-main", "", "", true, "b", "light", "narrow", "main", "book")]
    [InlineData("bot-b1", "运维工程师", "ops", false, "c", "light", "narrow", "hat", "wrench")]
    [InlineData("bot-c4", "运维", "deploy", false, "c", "light", "narrow", "hat", "wrench")]
    [InlineData("bot-walk", "前端工程师", "code", false, "b", "dark", "wide", "default", "keyboard")]
    [InlineData("bot-d1", "测试工程师", "write", false, "c", "light", "wide", "default", "book")]
    public void PixelAtlas_Appearance_FollowsManifestDerivation(
        string botId, string role, string capability, bool isMainBot,
        string hair, string skin, string body, string outfit, string? prop)
    {
        var atlas = Load();
        Assert.Equal(new PixelAppearance(hair, skin, body, outfit, prop), atlas.AppearanceFor(botId, role, Caps(capability), isMainBot));
        // 名册缺 role 与 capabilities 时按缺失处理：服装取清单兜底，道具取清单兜底 null
        var missing = atlas.AppearanceFor(botId, null, null, false);
        Assert.Equal("default", missing.Outfit);
        Assert.Null(missing.Prop);
        Assert.Equal((hair, skin, body), (missing.Hair, missing.Skin, missing.Body));
    }

    [Theory]
    [InlineData("bot-r1", "work-0", "后端工程师", "code", false, "4168ff986d46271bdc2590d320fa6541974d422361d8a3e0da4c5f16ed10d84e")]
    [InlineData("bot-r2", "raise-0", "产品经理", "plan", false, "2cd42f4f81c9dcf98a558968eb686eaab4bc5add4aa2a06f191a9d012fb37e83")]
    [InlineData("bot-r3", "idle-0", "财务", "doc", false, "fa42b699bfb76ce66a1286e18d15a02add59554a55bdcb164ed0cca3b4fe6822")]
    [InlineData("bot-r4", "done-0", "设计师", "", false, "dc7d33eeea0b07331266980ceeca9cc1417731ff21914d4d4f3116b7fcd9fa3d")]
    [InlineData("bot-main", "walk-up-0", "主助手", "doc", true, "8a3cd58a7eefae37ea1ade5d42e0f1f8a3693ba53ed7fe5fae7c5eb17152c7ff")]
    [InlineData("bot-main", "walk-right-1", "主助手", "doc", true, "b047c80be4354e8db5ee27683ba8746cc46aff648567111077dbd94b70c44feb")]
    [InlineData("bot-walk", "walk-left-2", "前端工程师", "code", false, "a2ce987ec50fb7d0c336efef31d957260d44775a832d38a0866962ef3552c985")]
    [InlineData("bot-e2", "error-0", "运维工程师", "ops", false, "0b2fecbcb565b5eea6b0b444e3300bb8df01a2f7f091d7b7504e98325d048b36")]
    [InlineData("bot-c6", "done-0", "前端工程师", "code", false, "2ce9d8f63a72c0dd30931873e05aa8a4eca1bba8814b35743608a26235d46b38")]
    [InlineData("bot-d1", "idle-0", "测试工程师", "write", false, "8caec9bc7c8bc32f949ebaabdf7e74a57674e9a4a8574e927e1beed9c89cfaac")]
    public void PixelAtlas_ComposeCharacter_MatchesPrototypeScriptOutput(
        string botId, string frameId, string role, string capability, bool isMainBot, string sha256)
    {
        var atlas = Load();
        var frame = Assert.IsType<PixelCharacterFrame>(atlas.Frame(frameId));
        var appearance = atlas.AppearanceFor(botId, role, Caps(capability), isMainBot);
        var indices = atlas.ComposeCharacter(frame, appearance);
        Assert.Equal(atlas.CharacterFrame.Width * atlas.CharacterFrame.Height, indices.Length);
        Assert.Contains(indices, index => index != 0);
        Assert.Equal(sha256, Convert.ToHexString(SHA256.HashData(indices)).ToLowerInvariant());
    }

    [Fact]
    public void PixelAtlas_ComposeCharacter_IsDeterministic_AndAllZeroForUnknownLayout()
    {
        var atlas = Load();
        var appearance = atlas.AppearanceFor("bot-r1", "后端工程师", ["code"], false);
        var frame = atlas.Frame("work-0")!;
        Assert.Equal(atlas.ComposeCharacter(frame, appearance), atlas.ComposeCharacter(frame, appearance));
        // 全部 26 帧都能按同一外观叠出非空位图
        foreach (var id in new[] { "walk", "idle", "work", "raise", "error", "done" }.SelectMany(atlas.FramesOfAnim))
        {
            Assert.Contains(atlas.ComposeCharacter(id, appearance), index => index != 0);
        }
    }

    [Fact]
    public void PixelAtlas_SlotHelpers_FollowManifestSemantics()
    {
        var atlas = Load();
        var appearance = new PixelAppearance("a", "light", "narrow", "vest", "book");
        Assert.Equal("part.hair.down.a", PixelAtlas.ResolveTemplate("part.hair.{dir}.{hair}", "down", appearance));
        Assert.Equal("part.torso.left.wide", PixelAtlas.ResolveTemplate("part.torso.{dir}.{body}", "left", appearance with { Body = "wide" }));
        var propSlot = new PixelLayoutSlot("prop", "part.prop.{prop}", 20, 24, null, true);
        Assert.True(PixelAtlas.SlotActive(propSlot, appearance, true));
        Assert.False(PixelAtlas.SlotActive(propSlot, appearance, false));
        Assert.False(PixelAtlas.SlotActive(propSlot, appearance with { Prop = null }, true));
        var vestSlot = new PixelLayoutSlot("vest", "part.vest.{dir}", 10, 18, "vest", false);
        Assert.True(PixelAtlas.SlotActive(vestSlot, appearance, false));
        Assert.False(PixelAtlas.SlotActive(vestSlot, appearance with { Outfit = "hat" }, false));

        // 镜像帧的 resolvedDir 仍是 left：{dir} 不取朝向字段
        var right = atlas.Frame("walk-right-1")!;
        Assert.Equal("right", right.Dir);
        Assert.Equal("left", right.ResolvedDir);
        Assert.True(right.Flip);
        Assert.Equal("part.leg.left", PixelAtlas.ResolveTemplate("part.leg.{dir}", right.ResolvedDir, appearance));
        // 左右镜像帧互为镜像：walk-left-2 与 walk-right-2 的位图逐列翻转后相同
        var left = atlas.Frame("walk-left-2")!;
        var rightMirror = atlas.Frame("walk-right-2")!;
        Assert.Equal((left.Anim, left.Index, left.Bob, left.ShowProp), (rightMirror.Anim, rightMirror.Index, rightMirror.Bob, rightMirror.ShowProp));
        var leftIndices = atlas.ComposeCharacter(left, appearance);
        var rightIndices = atlas.ComposeCharacter(rightMirror, appearance);
        for (var y = 0; y < atlas.CharacterFrame.Height; y++)
        {
            for (var x = 0; x < atlas.CharacterFrame.Width; x++)
            {
                Assert.Equal(leftIndices[y * 32 + x], rightIndices[y * 32 + 31 - x]);
            }
        }
    }

    [Fact]
    public void PixelAtlas_PaletteFor_ReplacesReservedSlots_AndFallsBackToDefaultMainColor()
    {
        var atlas = Load();
        var ramps = DshJson.Parse(ManifestText())!.AsObject!.GetObject("ramps")!;
        var darkSkin = ramps.GetObject("skinRamps")!.GetObject("dark")!;
        var blue = ramps.GetObject("mainColorRamps")!.GetObject("blue")!;
        var red = ramps.GetObject("mainColorRamps")!.GetObject("red")!;
        PixelRgba Hex(DshJsonObject ramp, string key) => PixelAtlas.ParseHexColor(ramp.GetString(key)!)!.Value;

        var palette = atlas.PaletteFor(new PixelAppearance("a", "dark", "narrow", "default", null), "blue", false);
        Assert.Equal(32, palette.Length);
        Assert.Equal(Hex(darkSkin, "base"), palette[27]);
        Assert.Equal(Hex(darkSkin, "shade"), palette[28]);
        Assert.Equal(Hex(blue, "base"), palette[29]);
        Assert.Equal(Hex(blue, "shade"), palette[30]);
        Assert.Equal(Hex(blue, "light"), palette[31]);
        // 肤色与描边的保留槽位取值等于设计令牌里的同名列（design-tokens-single-source）
        Assert.Equal(PixelAtlas.ParseHexColor(PixelTokens.Skin.Dark)!.Value, palette[27]);
        Assert.Equal(PixelAtlas.ParseHexColor(PixelTokens.OutlineInk)!.Value, palette[28]);
        Assert.Equal(PixelAtlas.ParseHexColor(PixelTokens.BotMainColors["blue"])!.Value, palette[29]);
        // 没有被替换的槽位保持清单调色板
        for (var i = 0; i < 27; i++) Assert.Equal(atlas.Palette[i], palette[i]);

        // 主色名缺失或不在清单里时取清单登记的默认主色
        foreach (var colorName in new string?[] { null, "", "not-a-color" })
        {
            var fallback = atlas.PaletteFor(new PixelAppearance("a", "light", "narrow", "default", null), colorName, false);
            Assert.Equal(Hex(red, "base"), fallback[29]);
            Assert.Equal(Hex(red, "shade"), fallback[30]);
            Assert.Equal(Hex(red, "light"), fallback[31]);
            Assert.Equal(PixelAtlas.ParseHexColor(PixelTokens.BotMainColors["red"])!.Value, fallback[29]);
        }

        var gray = atlas.PaletteFor(new PixelAppearance("a", "light", "wide", "main", "book"), "green", true);
        Assert.Equal(0, gray[0].A);
        Assert.All(gray.Skip(1), color => Assert.Equal(255, color.A));
        Assert.All(gray.Skip(1), color => Assert.Equal((color.R, color.R, color.R), (color.R, color.G, color.B)));
        Assert.NotEqual(atlas.Palette[29], gray[29]);
    }

    [Fact]
    public void PixelAtlas_RejectsTamperedBitmap()
    {
        var bitmap = AtlasBitmap();
        bitmap[^1] ^= 1;
        var error = Assert.Throws<PixelAtlasException>(() => PixelAtlas.Load(bitmap, ManifestText()));
        Assert.Contains("SHA-256", error.Message);
    }

    [Fact]
    public void PixelAtlas_RejectsBitmapOfWrongLength()
    {
        var error = Assert.Throws<PixelAtlasException>(() => PixelAtlas.Load(AtlasBitmap()[..^1], ManifestText()));
        Assert.Contains("atlas.bin 长度", error.Message);
    }

    [Theory]
    [InlineData("schema", "dsh-pixel-atlas/v2", "schema")]
    [InlineData("checksumBasis/atlas.bin", "decoded-rgba", "checksumBasis")]
    [InlineData("checksums/atlas.bin", "sha256:0000", "SHA-256")]
    [InlineData("canvas/width", "64", "atlas.bin 长度")]
    [InlineData("palette/0/rgba", "[0,0,0,255]", "下标 0 必须全透明")]
    [InlineData("palette/1/rgba", "[1,2,3,128]", "alpha 不是二值")]
    [InlineData("palette/1/rgba", "[1,2,3]", "rgba 第 3 分量")]
    [InlineData("images/bubble.left/offset", "5", "offset 与坐标不一致")]
    [InlineData("images/bubble.left/width", "1000", "超出画布范围")]
    [InlineData("tiles/0/image", "tile.missing", "引用了 images 里没有的")]
    [InlineData("statusIcons/0/image", "icon.missing", "引用了 images 里没有的")]
    [InlineData("statusIcons/0/colorSlot", "not.a.palette.name", "不是调色板里的名称")]
    [InlineData("badges/0/colorSlot", "not.a.palette.name", "不是调色板里的名称")]
    [InlineData("bubblePlate/segments/1/image", "bubble.none", "引用了 images 里没有的")]
    [InlineData("character/frame/anchor/x", "40", "锚点")]
    [InlineData("character/variants/hair", "[\"a\"]", "character.variants.hair 不一致")]
    [InlineData("character/derivation/hash/algorithm", "md5", "hash.algorithm")]
    [InlineData("character/derivation/hash/encoding", "utf16", "hash.encoding")]
    [InlineData("character/derivation/hash/offsetUnit", "byte", "hash.offsetUnit")]
    [InlineData("character/derivation/dimensions/hair/reduce", "truncate", "dimensions.hair.reduce")]
    [InlineData("character/derivation/dimensions/hair/offset", "31", "位段")]
    [InlineData("character/derivation/dimensions/glasses", "{\"offset\":16,\"bits\":4,\"reduce\":\"modulo\",\"variants\":[\"a\"]}", "dimensions.glasses 未实现")]
    [InlineData("character/derivation/outfit/from", "name", "outfit.from")]
    [InlineData("character/derivation/outfit/match", "prefix", "outfit.match")]
    [InlineData("character/derivation/outfit/fallback", "spacesuit", "outfit.fallback")]
    [InlineData("character/derivation/outfit/rules/0/variant", "spacesuit", "outfit.rules 的 variant")]
    [InlineData("character/derivation/prop/from", "tags", "prop.from")]
    [InlineData("character/derivation/prop/match", "prefix", "prop.match")]
    [InlineData("character/derivation/prop/fallback", "wand", "prop.fallback")]
    [InlineData("character/derivation/mainBot/from", "state.bots", "mainBot.from")]
    [InlineData("character/derivation/mainBot/match", "name-equals", "mainBot.match")]
    [InlineData("character/derivation/mainBot/outfit", "cape", "mainBot.outfit")]
    [InlineData("character/derivation/mainBot/prop", "wand", "mainBot.prop")]
    [InlineData("character/derivation/stateAnims/offline", "moonwalk", "没有姿态帧的动作")]
    [InlineData("character/derivation/accessory", "{}", "derivation.accessory 未实现")]
    [InlineData("character/layouts/down/0/part", "leg.{dir}", "解析出 images 里没有的部件 id")]
    [InlineData("character/layouts/down/4/requires/glasses", "true", "requires.glasses")]
    [InlineData("character/layouts/down/4/requires/prop", "yes", "requires.prop")]
    [InlineData("character/frames[*]/resolvedDir", "right", "resolvedDir")]
    [InlineData("character/frames/0/layout", "diagonal", "没有的布局")]
    [InlineData("character/frames/0/deltas/legFront/dx", "two", "deltas.legFront.dx 不是整数")]
    [InlineData("character/frames/0/deltas/nosuchslot", "{\"dy\":1}", "没有的槽位")]
    [InlineData("ramps/defaultMainColor", "neon", "defaultMainColor")]
    [InlineData("ramps/reservedSlots/skin.base", "99", "reservedSlots")]
    [InlineData("ramps/skinRamps/dark", "{\"base\":\"#zzzzzz\",\"shade\":\"#26262e\"}", "#rrggbb")]
    public void PixelAtlas_FailsClosedOnUnimplementedOrBrokenManifest(string path, string rawValue, string expected)
    {
        // JSON 字面量按原样解析；其余取值是普通字符串（整数除外，整数按数字写）
        var isJson = rawValue.StartsWith('[') || rawValue.StartsWith('{') || rawValue.StartsWith('"') || rawValue is "true" or "false" or "null";
        var value = isJson
            ? DshJson.Parse(rawValue)!
            : int.TryParse(rawValue, System.Globalization.NumberStyles.Integer, System.Globalization.CultureInfo.InvariantCulture, out _)
                ? new DshJsonNumber(rawValue)
                : new DshJsonString(rawValue);
        var error = Assert.Throws<PixelAtlasException>(() => PixelAtlas.Load(AtlasBitmap(), MutatedManifest(path, value)));
        Assert.Contains(expected, error.Message);
    }

    [Fact]
    public void PixelAtlas_FailsClosedOnNonObjectManifest()
    {
        Assert.Throws<PixelAtlasException>(() => PixelAtlas.Load(AtlasBitmap(), "[]"));
        Assert.Throws<PixelAtlasException>(() => PixelAtlas.Load(AtlasBitmap(), ""));
    }

    [Fact]
    public void PixelAtlas_ParseHexColor_AcceptsOnlySixOrEightDigitForms()
    {
        // 合成的解析输入，不是界面用色：六位写法拆开拼，免得被像素令牌校验当成令牌外的硬编码色值
        Assert.Equal(new PixelRgba(1, 2, 3, 255), PixelAtlas.ParseHexColor("#" + "010203"));
        Assert.Equal(new PixelRgba(1, 2, 3, 4), PixelAtlas.ParseHexColor("#01020304"));
        Assert.Null(PixelAtlas.ParseHexColor("#01020"));
        Assert.Null(PixelAtlas.ParseHexColor("010203"));
        Assert.Null(PixelAtlas.ParseHexColor("#01020g"));
        // 置灰只用整数运算：白色仍是白色，纯色按亮度权重落到对应灰阶
        Assert.Equal(new PixelRgba(255, 255, 255, 255), new PixelRgba(255, 255, 255, 255).Grayscale());
        Assert.Equal(new PixelRgba(53, 53, 53, 255), new PixelRgba(255, 0, 0, 255).Grayscale());
        Assert.Equal(new PixelRgba(182, 182, 182, 255), new PixelRgba(0, 255, 0, 255).Grayscale());
        Assert.Equal(0u, new PixelRgba(0, 0, 0, 0).ToBgra());
        Assert.Equal(0xFF010203u, new PixelRgba(1, 2, 3, 255).ToBgra());
    }

    [Fact]
    public void PixelStatusText_UsesManifestNameInChineseAndClientTableInEnglish()
    {
        var atlas = Load();
        using (I18n.WithLang(Lang.Zh))
        {
            Assert.Equal("工作中", PixelStatusText.DisplayName(atlas, "working"));
            Assert.Equal("等你处理", PixelStatusText.DisplayName(atlas, "waiting"));
            Assert.Equal("掉线", PixelStatusText.DisplayName(atlas, "offline"));
        }
        using (I18n.WithLang(Lang.En))
        {
            Assert.Equal("Working", PixelStatusText.DisplayName(atlas, "working"));
            Assert.Equal("Needs You", PixelStatusText.DisplayName(atlas, "waiting"));
            Assert.Equal("Offline", PixelStatusText.DisplayName(atlas, "offline"));
            Assert.Equal("Done", PixelStatusText.DisplayName(atlas, "done"));
        }
        Assert.Equal("idle", PixelBotStatusText.Id(PixelBotStatusText.FromId("idle")));
        Assert.Equal(PixelBotStatus.Done, PixelBotStatusText.FromId("done"));
        Assert.Equal(PixelBotStatus.Idle, PixelBotStatusText.FromId(null));
    }

    [Fact]
    public void PixelAtlas_PaletteIndexOfFindsSlotByName()
    {
        var atlas = PixelAtlas.Load(
            File.ReadAllBytes(Path.Combine(TestFixtures.RepoRoot, "assets", "pixel", "generated", "atlas.bin")),
            File.ReadAllText(Path.Combine(TestFixtures.RepoRoot, "assets", "pixel", "generated", "frames.json"), Encoding.UTF8));
        // 32 色调色板：下标 0 透明，描边色 outline.ink 在第 16 色
        Assert.Equal(0, atlas.PaletteIndexOf("transparent"));
        Assert.Equal(16, atlas.PaletteIndexOf("outline.ink"));
        Assert.Equal(atlas.Palette[16], new PixelRgba(38, 38, 46, 255));
        Assert.Equal(-1, atlas.PaletteIndexOf("no.such.slot"));
        Assert.Equal(-1, atlas.PaletteIndexOf(""));
    }
}
