using System.Globalization;
using System.Security.Cryptography;
using System.Text;

namespace Dsh.Core;

/// <summary>像素图集不可用：帧清单缺字段或类型不符、位图与清单不一致，或清单登记了本类未实现的取值。</summary>
public sealed class PixelAtlasException(string message) : Exception(message);

/// <summary>调色板颜色（RGBA 直通值；调色板 alpha 只有全透明与不透明两档）。</summary>
public readonly record struct PixelRgba(byte R, byte G, byte B, byte A)
{
    /// <summary>
    /// 整数运算置灰（掉线小人的表现置灰，scene-spec 的 states-offline）：只用整数乘加与移位，
    /// 不依赖各平台的浮点舍入，三端逐位一致。
    /// </summary>
    public PixelRgba Grayscale()
    {
        var luma = (R * 54 + G * 183 + B * 19) >> 8;
        return new PixelRgba((byte)luma, (byte)luma, (byte)luma, A);
    }

    /// <summary>BGRA8 预乘的 32 位像素（WinUI WriteableBitmap 的像素格式）；alpha 为 0 时整字为 0。</summary>
    public uint ToBgra() => A == 0 ? 0u : (uint)(A << 24 | R << 16 | G << 8 | B);
}

public enum PixelImageKind { Other, Tile, Icon, Badge, Bubble, Part }

public sealed record PixelImage(
    string Id, PixelImageKind Kind, int X, int Y, int Width, int Height, int Offset, int AnchorX, int AnchorY);

public sealed record PixelTile(string Id, string Name, string Image);

public sealed record PixelStatusIcon(string Id, string Name, string State, string ColorSlot, string Image);

public sealed record PixelBadge(string Id, string Name, string ColorSlot, string Image);

/// <summary>小人帧的尺寸与锚点：脚点在帧内的坐标，贴图时帧左上角等于脚点减锚点。</summary>
public sealed record PixelCharacterFrameSize(int Width, int Height, int AnchorX, int AnchorY);

/// <summary>外观维度：botId 哈希的第 Offset 位起共 Bits 位，归约后取变体。</summary>
public sealed record PixelDimension(string Name, int Offset, int Bits, IReadOnlyList<string> Variants)
{
    /// <summary>位段掩码；Bits 为 32 时左移会溢出，按 32 位无符号取全掩码。</summary>
    public uint Mask => Bits >= 32 ? uint.MaxValue : (1u << Bits) - 1u;
}

public sealed record PixelKeywordRule(IReadOnlyList<string> Keywords, string Variant);

/// <summary>服装或道具的派生规则：来源字段按匹配方式命中关键词时取对应变体，都不命中取兜底变体。</summary>
public sealed record PixelSourceRule(string From, string Match, IReadOnlyList<PixelKeywordRule> Rules, string? Fallback);

/// <summary>主 Bot 专属造型：命中来源集合时服装与道具一律取登记值。</summary>
public sealed record PixelMainBotRule(string From, string Match, string Outfit, string? Prop);

public sealed record PixelSkinRamp(PixelRgba Base, PixelRgba Shade);

public sealed record PixelMainRamp(PixelRgba Base, PixelRgba Shade, PixelRgba Light);

public sealed record PixelLayoutSlot(
    string Slot, string Part, int Dx, int Dy, string? RequiresOutfit, bool RequiresProp);

public sealed record PixelSlotDelta(int Dx, int Dy);

/// <summary>姿态帧：ResolvedDir 是 {dir} 模板的取值来源，不用朝向字段 Dir 替换。</summary>
public sealed record PixelCharacterFrame(
    string Id,
    string Anim,
    string Dir,
    int Index,
    string Layout,
    bool Flip,
    bool ShowProp,
    int Bob,
    IReadOnlyDictionary<string, PixelSlotDelta> Deltas,
    string ResolvedDir);

public sealed record PixelAppearance(string Hair, string Skin, string Body, string Outfit, string? Prop);

/// <summary>状态的可读名称：中文取帧清单登记的名称，英文为客户端对照表（清单不带英文名）。</summary>
public static class PixelStatusText
{
    /// <summary>七个互斥状态（与帧清单 statusIcons 的 state 一致）。</summary>
    public static readonly IReadOnlyList<string> All = ["error", "offline", "paused", "waiting", "working", "done", "idle"];

    public static string EnglishName(string status) => status switch
    {
        "working" => "Working",
        "waiting" => "Needs You",
        "paused" => "Paused",
        "error" => "Error",
        "idle" => "Idle",
        "offline" => "Offline",
        "done" => "Done",
        _ => status,
    };

    public static string DisplayName(PixelAtlas atlas, string status) =>
        I18n.Tr(atlas.StatusIcon(status)?.Name ?? status, EnglishName(status));
}

/// <summary>
/// 帧清单的容错读取器：字段缺失或类型不符时登记违例并返回零值，一次收集全部问题再统一失败。
/// </summary>
internal sealed class PixelManifestReader(DshJsonObject obj, string what, List<string> violations)
{
    public DshJsonObject? Object(string key)
    {
        if (obj[key]?.AsObject is { } value) return value;
        violations.Add($"{what}.{key} 缺失或不是对象");
        return null;
    }

    public IReadOnlyList<DshJsonValue> Array(string key)
    {
        if (obj[key]?.AsArray is { } value) return value;
        violations.Add($"{what}.{key} 缺失或不是数组");
        return [];
    }

    public int Int(string key)
    {
        if (obj.GetInt(key) is { } value) return value;
        violations.Add($"{what}.{key} 缺失或不是整数");
        return 0;
    }

    public string? String(string key)
    {
        if (obj.GetNonEmptyString(key) is { } value) return value;
        violations.Add($"{what}.{key} 缺失或不是非空字符串");
        return null;
    }

    public bool Bool(string key)
    {
        if (obj.GetBool(key) is { } value) return value;
        violations.Add($"{what}.{key} 缺失或不是布尔值");
        return false;
    }

    /// <summary>登记“取值未实现”：清单改了规则而本类只实现了登记的取值时必须失败，不退回硬编码的等价实现。</summary>
    public void Implemented(string field, string? actual, string implemented)
    {
        if (actual != implemented)
        {
            violations.Add($"{what}.{field} 为 {actual ?? "缺失"}，本类只实现 {implemented}");
        }
    }
}

/// <summary>
/// 像素图集（tech/pixel-assets 的 pixel-clients-read-raw-only 与 pixel-manifest-algorithm-self-contained）：
/// 只读 assets/pixel/generated 的调色板索引原始位图 atlas.bin 与帧清单 frames.json，不解码 PNG；
/// 外观派生、槽位叠放与保留槽位换色只按帧清单登记的规则进行，不补清单未记载的规则。
/// 清单登记了本类未实现的取值、位图与清单不一致或引用不能解析时构造失败，不带着错清单作画。
/// </summary>
public sealed class PixelAtlas
{
    public const string Schema = "dsh-pixel-atlas/v1";

    private const string AtlasBitmapKey = "atlas.bin";
    private const string FileBytesBasis = "file-bytes";

    private readonly byte[] _bitmap;
    private readonly PixelRgba[] _palette;
    private readonly Dictionary<string, PixelImage> _images;
    private readonly Dictionary<string, PixelCharacterFrame> _framesById;
    private readonly Dictionary<string, IReadOnlyList<PixelCharacterFrame>> _framesByAnim;
    private readonly Dictionary<string, IReadOnlyList<PixelLayoutSlot>> _layouts;
    private readonly Dictionary<string, PixelDimension> _dimensions;
    private readonly Dictionary<string, string> _stateAnims;
    private readonly Dictionary<string, PixelSkinRamp> _skinRamps;
    private readonly Dictionary<string, PixelMainRamp> _mainColorRamps;
    private readonly Dictionary<string, int> _reservedSlots;
    private readonly Dictionary<string, int> _paletteSlotIndices;
    private readonly PixelSourceRule _outfitRule;
    private readonly PixelSourceRule _propRule;
    private readonly PixelMainBotRule _mainBotRule;

    public int CanvasWidth { get; }
    public int CanvasHeight { get; }
    public PixelCharacterFrameSize CharacterFrame { get; }
    public IReadOnlyList<PixelRgba> Palette => _palette;
    public IReadOnlyList<PixelTile> Tiles { get; }
    public IReadOnlyList<PixelStatusIcon> StatusIcons { get; }
    public IReadOnlyList<PixelBadge> Badges { get; }
    /// <summary>气泡底板的分段图像 id，按拼接顺序（左、中、右）。</summary>
    public IReadOnlyList<string> BubbleSegments { get; }
    public int BubbleHeight { get; }
    public string DefaultMainColor { get; }

    /// <summary>调色板色槽名（帧清单 palette[].name）对应的下标；没有这个名称时为 -1。</summary>
    public int PaletteIndexOf(string name) =>
        _paletteSlotIndices.TryGetValue(name, out var index) ? index : -1;

    private PixelAtlas(Manifest manifest, byte[] bitmap)
    {
        _bitmap = bitmap;
        CanvasWidth = manifest.CanvasWidth;
        CanvasHeight = manifest.CanvasHeight;
        _palette = manifest.Palette;
        _images = manifest.Images;
        Tiles = manifest.Tiles;
        StatusIcons = manifest.StatusIcons;
        Badges = manifest.Badges;
        BubbleSegments = manifest.BubbleSegments;
        BubbleHeight = manifest.BubbleHeight;
        // Load 只在违例列表为空时构造，届时下列可空字段都已校验为非空。
        CharacterFrame = manifest.CharacterFrameSize!;
        _framesById = manifest.Frames.ToDictionary(f => f.Id, StringComparer.Ordinal);
        _framesByAnim = manifest.Frames
            .GroupBy(f => f.Anim, StringComparer.Ordinal)
            .ToDictionary(
                g => g.Key,
                g => (IReadOnlyList<PixelCharacterFrame>)g.OrderBy(f => f.Index).ToList(),
                StringComparer.Ordinal);
        _layouts = manifest.Layouts;
        _dimensions = manifest.Dimensions;
        _outfitRule = manifest.OutfitRule!;
        _propRule = manifest.PropRule!;
        _mainBotRule = manifest.MainBotRule!;
        _stateAnims = manifest.StateAnims;
        _skinRamps = manifest.SkinRamps;
        _mainColorRamps = manifest.MainColorRamps;
        DefaultMainColor = manifest.DefaultMainColor!;
        _reservedSlots = manifest.ReservedSlots;
        _paletteSlotIndices = manifest.PaletteSlotIndices;
    }

    /// <summary>清单逐段解析出的中间结果；违例非空时不构造图集。</summary>
    private sealed class Manifest
    {
        public int CanvasWidth;
        public int CanvasHeight;
        public PixelRgba[] Palette = [];
        public HashSet<string> PaletteNames = new(StringComparer.Ordinal);
        public Dictionary<string, int> PaletteSlotIndices = new(StringComparer.Ordinal);
        public Dictionary<string, PixelImage> Images = new(StringComparer.Ordinal);
        public List<PixelTile> Tiles = [];
        public List<PixelStatusIcon> StatusIcons = [];
        public List<PixelBadge> Badges = [];
        public List<string> BubbleSegments = [];
        public int BubbleHeight;
        public PixelCharacterFrameSize? CharacterFrameSize;
        public Dictionary<string, IReadOnlyList<string>> VariantSets = new(StringComparer.Ordinal);
        public Dictionary<string, IReadOnlyList<PixelLayoutSlot>> Layouts = new(StringComparer.Ordinal);
        public List<PixelCharacterFrame> Frames = [];
        public Dictionary<string, PixelDimension> Dimensions = new(StringComparer.Ordinal);
        public PixelSourceRule? OutfitRule;
        public PixelSourceRule? PropRule;
        public PixelMainBotRule? MainBotRule;
        public Dictionary<string, string> StateAnims = new(StringComparer.Ordinal);
        public Dictionary<string, PixelSkinRamp> SkinRamps = new(StringComparer.Ordinal);
        public Dictionary<string, PixelMainRamp> MainColorRamps = new(StringComparer.Ordinal);
        public string? DefaultMainColor;
        public Dictionary<string, int> ReservedSlots = new(StringComparer.Ordinal);
    }

    /// <summary>
    /// 读取原始位图与帧清单。校验和按清单登记的基准逐字节比对；任何违例都让构造失败，
    /// 调用方据此禁用像素办公室而不是画出与清单不符的画面。
    /// </summary>
    public static PixelAtlas Load(ReadOnlySpan<byte> bitmap, string manifestJson)
    {
        if (DshJson.Parse(manifestJson)?.AsObject is not { } root)
        {
            throw new PixelAtlasException("帧清单不是 JSON 对象");
        }
        var violations = new List<string>();
        var rootReader = new PixelManifestReader(root, "帧清单", violations);
        rootReader.Implemented("schema", root.GetString("schema"), Schema);

        var manifest = new Manifest();
        var canvasValid = ReadCanvas(rootReader, manifest, violations);
        var sizeMatches = canvasValid && bitmap.Length == (long)manifest.CanvasWidth * manifest.CanvasHeight;
        if (canvasValid && !sizeMatches)
        {
            violations.Add($"atlas.bin 长度 {bitmap.Length} 与画布 {manifest.CanvasWidth}×{manifest.CanvasHeight} 不符");
        }

        ReadChecksum(rootReader, bitmap, checkHash: sizeMatches, violations);
        ReadPalette(rootReader, manifest, violations);
        if (sizeMatches && manifest.Palette.Length > 0)
        {
            foreach (var index in bitmap)
            {
                if (index < manifest.Palette.Length) continue;
                violations.Add($"atlas.bin 出现调色板范围外的下标 {index}（调色板共 {manifest.Palette.Length} 色）");
                break;
            }
        }

        ReadImages(rootReader, manifest, canvasValid, violations);
        ReadTiles(rootReader, manifest, violations);
        ReadStatusIcons(rootReader, manifest, violations);
        ReadBadges(rootReader, manifest, violations);
        ReadBubblePlate(rootReader, manifest, violations);
        ReadCharacter(rootReader, manifest, violations);
        CheckStateAnims(manifest, violations);
        ReadRamps(rootReader, manifest, violations);
        CheckResolvable(manifest, violations);

        if (violations.Count > 0) throw new PixelAtlasException(string.Join("；", violations));
        return new PixelAtlas(manifest, bitmap.ToArray());
    }

    private static bool ReadCanvas(PixelManifestReader rootReader, Manifest manifest, List<string> violations)
    {
        if (rootReader.Object("canvas") is not { } canvas) return false;
        var reader = new PixelManifestReader(canvas, "帧清单.canvas", violations);
        manifest.CanvasWidth = reader.Int("width");
        manifest.CanvasHeight = reader.Int("height");
        if (manifest.CanvasWidth <= 0 || manifest.CanvasHeight <= 0)
        {
            violations.Add("帧清单 canvas 的宽高必须为正整数");
            return false;
        }
        return true;
    }

    private static void ReadChecksum(
        PixelManifestReader rootReader, ReadOnlySpan<byte> bitmap, bool checkHash, List<string> violations)
    {
        var basisValue = rootReader.Object("checksumBasis")?.GetString(AtlasBitmapKey);
        if (basisValue != FileBytesBasis)
        {
            violations.Add($"帧清单 checksumBasis.{AtlasBitmapKey} 为 {basisValue ?? "缺失"}，本类只实现 {FileBytesBasis}");
            return;
        }
        var expectedHash = rootReader.Object("checksums")?.GetString(AtlasBitmapKey);
        if (expectedHash is null)
        {
            violations.Add($"帧清单缺 checksums.{AtlasBitmapKey}");
            return;
        }
        if (!checkHash) return;
        var actual = "sha256:" + Convert.ToHexString(SHA256.HashData(bitmap)).ToLowerInvariant();
        if (!string.Equals(actual, expectedHash, StringComparison.OrdinalIgnoreCase))
        {
            violations.Add("atlas.bin 的 SHA-256 与帧清单 checksums 不符");
        }
    }

    private static void ReadPalette(PixelManifestReader rootReader, Manifest manifest, List<string> violations)
    {
        var slots = new PixelRgba?[256];
        var names = new HashSet<string>(StringComparer.Ordinal);
        var maxIndex = -1;
        var used = 0;
        foreach (var entry in rootReader.Array("palette"))
        {
            if (entry.AsObject is not { } entryObj)
            {
                violations.Add("帧清单 palette 条目不是对象");
                continue;
            }
            var reader = new PixelManifestReader(entryObj, "帧清单.palette[]", violations);
            var index = reader.Int("index");
            var name = reader.String("name");
            if (index is < 0 or > 255) continue;
            var rgba = entryObj.GetArray("rgba");
            var components = new byte[4];
            for (var i = 0; i < 4; i++)
            {
                var component = rgba is { Count: 4 } ? rgba[i].AsNumberRaw : null;
                if (component is null
                    || !int.TryParse(component, NumberStyles.Integer, CultureInfo.InvariantCulture, out var value)
                    || value is < 0 or > 255)
                {
                    violations.Add($"帧清单 palette 的 rgba 第 {i} 分量不是 0 到 255 的整数");
                }
                else
                {
                    components[i] = (byte)value;
                }
            }
            if (slots[index] is not null)
            {
                violations.Add($"帧清单 palette 的 index {index} 重复");
                continue;
            }
            if (name is null) continue;
            if (!names.Add(name))
            {
                violations.Add($"帧清单 palette 的名称 {name} 重复");
                continue;
            }
            manifest.PaletteNames.Add(name);
            manifest.PaletteSlotIndices[name] = index;
            if (components[3] is not (0 or 255))
            {
                violations.Add($"帧清单 palette 的 {name} alpha 不是二值");
            }
            if (index == 0 && components[3] != 0)
            {
                violations.Add("帧清单 palette 的下标 0 必须全透明（合成时下标 0 表示不落笔）");
            }
            slots[index] = new PixelRgba(components[0], components[1], components[2], components[3]);
            used++;
            if (index > maxIndex) maxIndex = index;
        }
        if (used == 0) return;
        if (used != maxIndex + 1)
        {
            violations.Add($"帧清单 palette 的 index 必须从 0 连续到 {maxIndex}");
            return;
        }
        var palette = new PixelRgba[maxIndex + 1];
        for (var i = 0; i <= maxIndex; i++) palette[i] = slots[i] ?? default;
        manifest.Palette = palette;
    }

    private static void ReadImages(
        PixelManifestReader rootReader, Manifest manifest, bool canvasValid, List<string> violations)
    {
        if (rootReader.Object("images") is not { } imagesObj) return;
        foreach (var (id, value) in imagesObj.Entries)
        {
            if (id.Length == 0 || value.AsObject is not { } imageObj)
            {
                violations.Add($"帧清单 images 的条目 {id} 不是对象");
                continue;
            }
            var reader = new PixelManifestReader(imageObj, $"帧清单 images.{id}", violations);
            var x = reader.Int("x");
            var y = reader.Int("y");
            var width = reader.Int("width");
            var height = reader.Int("height");
            var offset = reader.Int("offset");
            var anchorX = 0;
            var anchorY = 0;
            if (reader.Object("anchor") is { } anchor)
            {
                var anchorReader = new PixelManifestReader(anchor, $"帧清单 images.{id}.anchor", violations);
                anchorX = anchorReader.Int("x");
                anchorY = anchorReader.Int("y");
            }
            if (x < 0 || y < 0 || width <= 0 || height <= 0)
            {
                violations.Add($"帧清单 images.{id} 的位置或尺寸非法");
                continue;
            }
            if (canvasValid && (x + width > manifest.CanvasWidth || y + height > manifest.CanvasHeight))
            {
                violations.Add($"帧清单 images.{id} 超出画布范围");
                continue;
            }
            if (canvasValid && offset != y * manifest.CanvasWidth + x)
            {
                violations.Add($"帧清单 images.{id} 的 offset 与坐标不一致");
                continue;
            }
            manifest.Images[id] = new PixelImage(
                id, KindOf(reader.String("kind")), x, y, width, height, offset, anchorX, anchorY);
        }
    }

    private static PixelImageKind KindOf(string? kind) => kind switch
    {
        "tile" => PixelImageKind.Tile,
        "icon" => PixelImageKind.Icon,
        "badge" => PixelImageKind.Badge,
        "bubble" => PixelImageKind.Bubble,
        "part" => PixelImageKind.Part,
        _ => PixelImageKind.Other,
    };

    /// <summary>读条目的 image 引用：引用 images 里没有的键时登记违例并返回 null，不静默跳过。</summary>
    private static string? ReadImageReference(DshJsonObject obj, string what, Manifest manifest, List<string> violations)
    {
        var image = new PixelManifestReader(obj, what, violations).String("image");
        if (image is not null && !manifest.Images.ContainsKey(image))
        {
            violations.Add($"{what} 引用了 images 里没有的 {image}");
            return null;
        }
        return image;
    }

    private static void ReadTiles(PixelManifestReader rootReader, Manifest manifest, List<string> violations)
    {
        var ids = new HashSet<string>(StringComparer.Ordinal);
        foreach (var value in rootReader.Array("tiles"))
        {
            if (value.AsObject is not { } tileObj)
            {
                violations.Add("帧清单 tiles 条目不是对象");
                continue;
            }
            var id = tileObj.GetNonEmptyString("id");
            var image = ReadImageReference(tileObj, $"帧清单 tiles[{id ?? "?"}]", manifest, violations);
            if (id is null || image is null || !ids.Add(id)) continue;
            manifest.Tiles.Add(new PixelTile(id, tileObj.GetNonEmptyString("name") ?? id, image));
        }
    }

    private static void ReadStatusIcons(PixelManifestReader rootReader, Manifest manifest, List<string> violations)
    {
        var ids = new HashSet<string>(StringComparer.Ordinal);
        foreach (var value in rootReader.Array("statusIcons"))
        {
            if (value.AsObject is not { } iconObj)
            {
                violations.Add("帧清单 statusIcons 条目不是对象");
                continue;
            }
            var reader = new PixelManifestReader(iconObj, "帧清单.statusIcons[]", violations);
            var id = reader.String("id");
            var name = reader.String("name");
            var state = reader.String("state");
            var colorSlot = reader.String("colorSlot");
            var image = ReadImageReference(iconObj, "帧清单.statusIcons[]", manifest, violations);
            CheckColorSlot(colorSlot, $"帧清单 statusIcons[{id ?? "?"}].colorSlot", manifest, violations);
            if (id is null || name is null || state is null || colorSlot is null || image is null || !ids.Add(id)) continue;
            manifest.StatusIcons.Add(new PixelStatusIcon(id, name, state, colorSlot, image));
        }
    }

    private static void ReadBadges(PixelManifestReader rootReader, Manifest manifest, List<string> violations)
    {
        var ids = new HashSet<string>(StringComparer.Ordinal);
        foreach (var value in rootReader.Array("badges"))
        {
            if (value.AsObject is not { } badgeObj)
            {
                violations.Add("帧清单 badges 条目不是对象");
                continue;
            }
            var reader = new PixelManifestReader(badgeObj, "帧清单.badges[]", violations);
            var id = reader.String("id");
            var name = reader.String("name");
            var colorSlot = reader.String("colorSlot");
            var image = ReadImageReference(badgeObj, "帧清单.badges[]", manifest, violations);
            CheckColorSlot(colorSlot, $"帧清单 badges[{id ?? "?"}].colorSlot", manifest, violations);
            if (id is null || name is null || colorSlot is null || image is null || !ids.Add(id)) continue;
            manifest.Badges.Add(new PixelBadge(id, name, colorSlot, image));
        }
    }

    /// <summary>状态图标与角标的 colorSlot 必须是调色板里的名称。</summary>
    private static void CheckColorSlot(string? colorSlot, string what, Manifest manifest, List<string> violations)
    {
        if (colorSlot is not null && manifest.Palette.Length > 0 && !manifest.PaletteNames.Contains(colorSlot))
        {
            violations.Add($"{what} 的 {colorSlot} 不是调色板里的名称");
        }
    }

    private static void ReadBubblePlate(PixelManifestReader rootReader, Manifest manifest, List<string> violations)
    {
        if (rootReader.Object("bubblePlate") is not { } plateObj) return;
        var reader = new PixelManifestReader(plateObj, "帧清单.bubblePlate", violations);
        manifest.BubbleHeight = reader.Int("height");
        foreach (var value in reader.Array("segments"))
        {
            if (value.AsObject is not { } segmentObj)
            {
                violations.Add("帧清单 bubblePlate.segments 条目不是对象");
                continue;
            }
            var segmentReader = new PixelManifestReader(segmentObj, "帧清单.bubblePlate.segments[]", violations);
            if (ReadImageReference(segmentObj, "帧清单.bubblePlate.segments[]", manifest, violations) is { } image
                && segmentReader.String("id") is not null)
            {
                manifest.BubbleSegments.Add(image);
            }
        }
    }

    private static void ReadCharacter(PixelManifestReader rootReader, Manifest manifest, List<string> violations)
    {
        if (rootReader.Object("character") is not { } characterObj) return;
        var characterReader = new PixelManifestReader(characterObj, "帧清单.character", violations);

        if (characterReader.Object("frame") is { } frameObj)
        {
            var frameReader = new PixelManifestReader(frameObj, "帧清单.character.frame", violations);
            var width = frameReader.Int("width");
            var height = frameReader.Int("height");
            var anchorX = 0;
            var anchorY = 0;
            if (frameReader.Object("anchor") is { } anchorObj)
            {
                var anchorReader = new PixelManifestReader(anchorObj, "帧清单.character.frame.anchor", violations);
                anchorX = anchorReader.Int("x");
                anchorY = anchorReader.Int("y");
            }
            if (width <= 0 || height <= 0 || anchorX < 0 || anchorY < 0 || anchorX >= width || anchorY >= height)
            {
                violations.Add("帧清单 character.frame 的尺寸必须为正且锚点必须落在帧内");
            }
            else
            {
                manifest.CharacterFrameSize = new PixelCharacterFrameSize(width, height, anchorX, anchorY);
            }
        }

        if (characterReader.Object("variants") is { } variantsObj)
        {
            foreach (var (name, value) in variantsObj.Entries)
            {
                if (value.AsArray is not { Count: > 0 } arr || arr.Any(v => v.AsString is null))
                {
                    violations.Add($"帧清单 character.variants.{name} 必须是非空字符串数组");
                    continue;
                }
                manifest.VariantSets[name] = arr.Select(v => v.AsString!).ToList();
            }
        }

        if (characterReader.Object("layouts") is { } layoutsObj)
        {
            foreach (var (layoutName, value) in layoutsObj.Entries)
            {
                if (value.AsArray is not { } slotValues)
                {
                    violations.Add($"帧清单 character.layouts.{layoutName} 不是数组");
                    continue;
                }
                var slots = new List<PixelLayoutSlot>();
                var slotNames = new HashSet<string>(StringComparer.Ordinal);
                foreach (var slotValue in slotValues)
                {
                    if (ReadLayoutSlot(slotValue, layoutName, violations) is not { } slot) continue;
                    if (!slotNames.Add(slot.Slot))
                    {
                        violations.Add($"帧清单 character.layouts.{layoutName} 的槽位 {slot.Slot} 重复");
                        continue;
                    }
                    slots.Add(slot);
                }
                manifest.Layouts[layoutName] = slots;
            }
        }

        ReadFrames(characterReader, manifest, violations);
        ReadDerivation(characterReader, manifest, violations);
    }

    private static PixelLayoutSlot? ReadLayoutSlot(DshJsonValue value, string layoutName, List<string> violations)
    {
        if (value.AsObject is not { } slotObj)
        {
            violations.Add($"帧清单 character.layouts.{layoutName} 的槽位不是对象");
            return null;
        }
        var reader = new PixelManifestReader(slotObj, $"帧清单 character.layouts.{layoutName}[]", violations);
        var slot = reader.String("slot");
        var part = reader.String("part");
        if (slot is null || part is null) return null;
        string? requiresOutfit = null;
        var requiresProp = false;
        if (slotObj["requires"] is { } requires && requires is not DshJsonNull)
        {
            if (requires.AsObject is not { } requiresObj)
            {
                violations.Add($"帧清单 character.layouts.{layoutName} 的槽位 {slot} 的 requires 不是对象");
            }
            else
            {
                foreach (var (key, requirement) in requiresObj.Entries)
                {
                    if (key == "outfit")
                    {
                        if (requirement.AsString is { } outfit) requiresOutfit = outfit;
                        else violations.Add($"帧清单 character.layouts.{layoutName} 的槽位 {slot} 的 requires.outfit 不是字符串");
                    }
                    else if (key == "prop" && requirement is DshJsonBool { Value: true })
                    {
                        requiresProp = true;
                    }
                    else
                    {
                        violations.Add($"帧清单 character.layouts.{layoutName} 的槽位 {slot} 的 requires.{key} 只实现 outfit 字符串与 prop 为 true");
                    }
                }
            }
        }
        return new PixelLayoutSlot(slot, part, reader.Int("dx"), reader.Int("dy"), requiresOutfit, requiresProp);
    }

    private static void ReadFrames(
        PixelManifestReader characterReader, Manifest manifest, List<string> violations)
    {
        var ids = new HashSet<string>(StringComparer.Ordinal);
        foreach (var value in characterReader.Array("frames"))
        {
            if (value.AsObject is not { } frameObj)
            {
                violations.Add("帧清单 character.frames 条目不是对象");
                continue;
            }
            var reader = new PixelManifestReader(frameObj, "帧清单.character.frames[]", violations);
            var id = reader.String("id");
            var anim = reader.String("anim");
            var dir = reader.String("dir");
            var layoutName = reader.String("layout");
            var resolvedDir = reader.String("resolvedDir");
            if (id is null || anim is null || dir is null || layoutName is null || resolvedDir is null) continue;
            if (!ids.Add(id))
            {
                violations.Add($"帧清单 character.frames 的帧 {id} 重复");
                continue;
            }
            if (!manifest.Layouts.TryGetValue(layoutName, out var layout))
            {
                violations.Add($"帧清单的姿态帧 {id} 引用了 character.layouts 里没有的布局 {layoutName}");
                continue;
            }
            if (!manifest.Layouts.ContainsKey(resolvedDir))
            {
                violations.Add($"帧清单的姿态帧 {id} 的 resolvedDir {resolvedDir} 不是布局名");
                continue;
            }
            var deltas = new Dictionary<string, PixelSlotDelta>(StringComparer.Ordinal);
            if (frameObj["deltas"] is { } deltasValue && deltasValue is not DshJsonNull)
            {
                if (deltasValue.AsObject is not { } deltasObj)
                {
                    violations.Add($"帧清单的姿态帧 {id} 的 deltas 不是对象");
                }
                else
                {
                    ReadFrameDeltas(deltasObj, id, layout, deltas, violations);
                }
            }
            manifest.Frames.Add(new PixelCharacterFrame(
                id, anim, dir, reader.Int("index"), layoutName, reader.Bool("flip"), reader.Bool("showProp"),
                reader.Int("bob"), deltas, resolvedDir));
        }
    }

    private static void ReadFrameDeltas(
        DshJsonObject deltasObj,
        string frameId,
        IReadOnlyList<PixelLayoutSlot> layout,
        Dictionary<string, PixelSlotDelta> deltas,
        List<string> violations)
    {
        foreach (var (slotName, deltaValue) in deltasObj.Entries)
        {
            if (!layout.Any(s => s.Slot == slotName))
            {
                violations.Add($"帧清单的姿态帧 {frameId} 的 deltas 引用了布局里没有的槽位 {slotName}");
                continue;
            }
            if (deltaValue.AsObject is not { } deltaObj)
            {
                violations.Add($"帧清单的姿态帧 {frameId} 的 deltas.{slotName} 不是对象");
                continue;
            }
            var what = $"帧清单的姿态帧 {frameId} 的 deltas.{slotName}";
            deltas[slotName] = new PixelSlotDelta(OptionalInt(deltaObj, "dx", what, violations), OptionalInt(deltaObj, "dy", what, violations));
        }
    }

    private static int OptionalInt(DshJsonObject obj, string key, string what, List<string> violations)
    {
        if (obj[key] is null or DshJsonNull) return 0;
        if (obj.GetInt(key) is { } value) return value;
        violations.Add($"{what}.{key} 不是整数");
        return 0;
    }

    private static void ReadDerivation(
        PixelManifestReader characterReader, Manifest manifest, List<string> violations)
    {
        if (characterReader.Object("derivation") is not { } derivationObj) return;
        var derivationReader = new PixelManifestReader(derivationObj, "帧清单.character.derivation", violations);
        foreach (var (key, _) in derivationObj.Entries)
        {
            if (key is not ("hash" or "dimensions" or "outfit" or "prop" or "mainBot" or "stateAnims"))
            {
                violations.Add($"帧清单 character.derivation.{key} 未实现");
            }
        }

        if (derivationReader.Object("hash") is { } hashObj)
        {
            var hashReader = new PixelManifestReader(hashObj, "帧清单.character.derivation.hash", violations);
            hashReader.Implemented("algorithm", hashObj.GetString("algorithm"), "fnv1a32");
            hashReader.Implemented("encoding", hashObj.GetString("encoding"), "utf8");
            hashReader.Implemented("offsetUnit", hashObj.GetString("offsetUnit"), "bit");
        }

        if (derivationReader.Object("dimensions") is { } dimensionsObj)
        {
            foreach (var (name, value) in dimensionsObj.Entries)
            {
                ReadDimension(name, value, manifest, violations);
            }
        }
        foreach (var name in new[] { "hair", "skin", "body" })
        {
            if (!manifest.Dimensions.ContainsKey(name))
            {
                violations.Add($"帧清单 character.derivation.dimensions 缺 {name} 维度");
            }
        }

        manifest.OutfitRule = ReadSourceRule(derivationReader, "outfit", "role", manifest, violations);
        manifest.PropRule = ReadSourceRule(derivationReader, "prop", "capabilities", manifest, violations);
        manifest.MainBotRule = ReadMainBotRule(derivationReader, manifest, violations);

        if (derivationReader.Object("stateAnims") is { } stateAnimsObj)
        {
            foreach (var (status, value) in stateAnimsObj.Entries)
            {
                if (value.AsString is { } anim) manifest.StateAnims[status] = anim;
                else violations.Add($"帧清单 character.derivation.stateAnims.{status} 不是字符串");
            }
        }
    }

    private static void ReadDimension(string name, DshJsonValue value, Manifest manifest, List<string> violations)
    {
        if (name is not ("hair" or "skin" or "body"))
        {
            violations.Add($"帧清单 character.derivation.dimensions.{name} 未实现");
            return;
        }
        if (value.AsObject is not { } dimensionObj)
        {
            violations.Add($"帧清单 character.derivation.dimensions.{name} 不是对象");
            return;
        }
        var reader = new PixelManifestReader(dimensionObj, $"帧清单 character.derivation.dimensions.{name}", violations);
        var offset = reader.Int("offset");
        var bits = reader.Int("bits");
        reader.Implemented("reduce", dimensionObj.GetString("reduce"), "modulo");
        if (offset < 0 || bits <= 0 || offset + bits > 32)
        {
            violations.Add($"帧清单 character.derivation.dimensions.{name} 的位段必须在 0 到 32 位内");
            return;
        }
        var variants = dimensionObj.GetStringList("variants");
        if (variants.Count == 0 || dimensionObj.GetArray("variants")?.Count != variants.Count)
        {
            violations.Add($"帧清单 character.derivation.dimensions.{name}.variants 必须是非空字符串数组");
            return;
        }
        if (!manifest.VariantSets.TryGetValue(name, out var variantSet) || !variantSet.SequenceEqual(variants))
        {
            violations.Add($"帧清单 character.derivation.dimensions.{name}.variants 与 character.variants.{name} 不一致");
            return;
        }
        manifest.Dimensions[name] = new PixelDimension(name, offset, bits, variants);
    }

    private static PixelSourceRule? ReadSourceRule(
        PixelManifestReader derivationReader, string key, string implementedFrom, Manifest manifest, List<string> violations)
    {
        if (derivationReader.Object(key) is not { } ruleObj) return null;
        var what = $"帧清单 character.derivation.{key}";
        var reader = new PixelManifestReader(ruleObj, what, violations);
        var from = ruleObj.GetString("from");
        var match = ruleObj.GetString("match");
        reader.Implemented("from", from, implementedFrom);
        reader.Implemented("match", match, "keyword-contains");
        var known = manifest.VariantSets.TryGetValue(key, out var knownVariants) ? knownVariants : [];

        var rules = new List<PixelKeywordRule>();
        foreach (var value in reader.Array("rules"))
        {
            if (value.AsObject is not { } ruleItem)
            {
                violations.Add($"{what}.rules 条目不是对象");
                continue;
            }
            var keywords = ruleItem.GetStringList("keywords");
            var variant = ruleItem.GetNonEmptyString("variant");
            if (keywords.Count == 0 || ruleItem.GetArray("keywords")?.Count != keywords.Count || variant is null)
            {
                violations.Add($"{what}.rules 条目需要 keywords 字符串数组与 variant");
                continue;
            }
            if (!known.Contains(variant))
            {
                violations.Add($"{what}.rules 的 variant {variant} 不在 character.variants.{key} 里");
                continue;
            }
            rules.Add(new PixelKeywordRule(keywords, variant));
        }

        string? fallback = null;
        if (!ruleObj.ContainsKey("fallback"))
        {
            violations.Add($"{what} 缺 fallback");
        }
        else if (ruleObj["fallback"] is { } fallbackValue && fallbackValue is not DshJsonNull)
        {
            if (fallbackValue.AsString is { } fallbackVariant && known.Contains(fallbackVariant)) fallback = fallbackVariant;
            else violations.Add($"{what}.fallback 必须是 character.variants.{key} 里的变体或 null");
        }
        if (key == "outfit" && fallback is null) violations.Add($"{what}.fallback 不能为 null");
        return new PixelSourceRule(from ?? implementedFrom, match ?? "keyword-contains", rules, fallback);
    }

    private static PixelMainBotRule? ReadMainBotRule(
        PixelManifestReader derivationReader, Manifest manifest, List<string> violations)
    {
        if (derivationReader.Object("mainBot") is not { } mainBotObj) return null;
        var reader = new PixelManifestReader(mainBotObj, "帧清单 character.derivation.mainBot", violations);
        reader.Implemented("from", mainBotObj.GetString("from"), "state.mainBotIds");
        reader.Implemented("match", mainBotObj.GetString("match"), "id-equals");
        var outfit = reader.String("outfit");
        if (outfit is not null && !(manifest.VariantSets.TryGetValue("outfit", out var outfits) && outfits.Contains(outfit)))
        {
            violations.Add($"帧清单 character.derivation.mainBot.outfit 的 {outfit} 不在 character.variants.outfit 里");
            outfit = null;
        }
        string? prop = null;
        if (mainBotObj["prop"] is { } propValue && propValue is not DshJsonNull)
        {
            if (propValue.AsString is { } propVariant
                && manifest.VariantSets.TryGetValue("prop", out var props) && props.Contains(propVariant))
            {
                prop = propVariant;
            }
            else
            {
                violations.Add("帧清单 character.derivation.mainBot.prop 必须是 character.variants.prop 里的变体或 null");
            }
        }
        if (outfit is null) return null;
        return new PixelMainBotRule("state.mainBotIds", "id-equals", outfit, prop);
    }

    private static void CheckStateAnims(Manifest manifest, List<string> violations)
    {
        foreach (var state in manifest.StatusIcons.Select(i => i.State))
        {
            if (!manifest.StateAnims.TryGetValue(state, out var anim))
            {
                violations.Add($"帧清单 character.derivation.stateAnims 缺状态 {state}");
                continue;
            }
            if (!manifest.Frames.Any(f => f.Anim == anim))
            {
                violations.Add($"帧清单 stateAnims 把 {state} 指向没有姿态帧的动作 {anim}");
            }
        }
    }

    private static void ReadRamps(PixelManifestReader rootReader, Manifest manifest, List<string> violations)
    {
        if (rootReader.Object("ramps") is not { } rampsObj) return;
        var reader = new PixelManifestReader(rampsObj, "帧清单.ramps", violations);
        if (rampsObj.GetObject("skinRamps") is { } skinObj)
        {
            foreach (var (name, value) in skinObj.Entries)
            {
                if (value.AsObject is not { } rampObj) continue;
                var ramp = ReadRampColors(rampObj, ["base", "shade"], $"帧清单 ramps.skinRamps.{name}", violations);
                if (ramp is not null) manifest.SkinRamps[name] = new PixelSkinRamp(ramp[0], ramp[1]);
            }
        }
        if (rampsObj.GetObject("mainColorRamps") is { } mainObj)
        {
            foreach (var (name, value) in mainObj.Entries)
            {
                if (value.AsObject is not { } rampObj) continue;
                var ramp = ReadRampColors(rampObj, ["base", "shade", "light"], $"帧清单 ramps.mainColorRamps.{name}", violations);
                if (ramp is not null) manifest.MainColorRamps[name] = new PixelMainRamp(ramp[0], ramp[1], ramp[2]);
            }
        }
        manifest.DefaultMainColor = reader.String("defaultMainColor");
        if (manifest.DefaultMainColor is not null && !manifest.MainColorRamps.ContainsKey(manifest.DefaultMainColor))
        {
            violations.Add($"帧清单 ramps.defaultMainColor 的 {manifest.DefaultMainColor} 不在 mainColorRamps 里");
        }
        if (rampsObj.GetObject("reservedSlots") is { } reservedObj)
        {
            foreach (var (name, value) in reservedObj.Entries)
            {
                var index = value.AsNumberRaw is { } raw
                    && int.TryParse(raw, NumberStyles.Integer, CultureInfo.InvariantCulture, out var parsed) ? parsed : -1;
                if (index >= 0 && index < manifest.Palette.Length)
                {
                    manifest.ReservedSlots[name] = index;
                }
                else
                {
                    violations.Add($"帧清单 ramps.reservedSlots.{name} 必须是调色板范围内的整数下标");
                }
            }
        }
        foreach (var slot in ReservedSlotNames)
        {
            if (!manifest.ReservedSlots.ContainsKey(slot)) violations.Add($"帧清单 ramps.reservedSlots 缺 {slot}");
        }
        if (manifest.Dimensions.TryGetValue("skin", out var skinDimension))
        {
            foreach (var skin in skinDimension.Variants)
            {
                if (!manifest.SkinRamps.ContainsKey(skin)) violations.Add($"帧清单 ramps.skinRamps 缺肤色 {skin}");
            }
        }
    }

    private static readonly string[] ReservedSlotNames = ["skin.base", "skin.shade", "main.base", "main.shade", "main.light"];

    private static PixelRgba[]? ReadRampColors(DshJsonObject rampObj, string[] names, string what, List<string> violations)
    {
        var colors = new PixelRgba[names.Length];
        for (var i = 0; i < names.Length; i++)
        {
            var hex = rampObj.GetNonEmptyString(names[i]);
            var color = hex is null ? null : ParseHexColor(hex);
            if (color is null)
            {
                violations.Add($"{what}.{names[i]} 必须是 #rrggbb 色值");
                return null;
            }
            colors[i] = color.Value;
        }
        return colors;
    }

    private static void CheckResolvable(Manifest manifest, List<string> violations)
    {
        if (!manifest.VariantSets.TryGetValue("hair", out var hair) || !manifest.VariantSets.TryGetValue("body", out var body)
            || !manifest.VariantSets.TryGetValue("outfit", out var outfit) || !manifest.VariantSets.TryGetValue("prop", out var prop))
        {
            violations.Add("帧清单 character.variants 缺 hair、body、outfit 或 prop");
            return;
        }
        var seen = new HashSet<string>(StringComparer.Ordinal);
        // 与合成同口径：不满足 requires 的槽位不参与叠放；{dir} 的取值域是布局名（帧的 resolvedDir 必为布局名之一）。
        foreach (var (dir, slots) in manifest.Layouts)
        {
            foreach (var slot in slots)
            {
                foreach (var hairVariant in hair)
                {
                    foreach (var bodyVariant in body)
                    {
                        foreach (var outfitVariant in outfit)
                        {
                            foreach (var propVariant in new string?[] { null }.Concat(prop))
                            {
                                var appearance = new PixelAppearance(hairVariant, "", bodyVariant, outfitVariant, propVariant);
                                if (!SlotActive(slot, appearance, true)) continue;
                                var id = ResolveTemplate(slot.Part, dir, appearance);
                                if (manifest.Images.ContainsKey(id)) continue;
                                var key = $"{dir}/{slot.Slot}/{id}";
                                if (seen.Add(key))
                                {
                                    violations.Add($"清单布局 {dir} 的槽位 {slot.Slot} 解析出 images 里没有的部件 id {id}");
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    /// <summary>解析 #rrggbb 或 #rrggbbaa；其他写法返回 null。</summary>
    public static PixelRgba? ParseHexColor(string hex)
    {
        if (hex is null || (hex.Length != 7 && hex.Length != 9) || hex[0] != '#') return null;
        if (!uint.TryParse(hex.AsSpan(1, 6), NumberStyles.HexNumber, CultureInfo.InvariantCulture, out var rgb)) return null;
        var alpha = 255u;
        if (hex.Length == 9 && !uint.TryParse(hex.AsSpan(7, 2), NumberStyles.HexNumber, CultureInfo.InvariantCulture, out alpha))
        {
            return null;
        }
        return new PixelRgba((byte)(rgb >> 16), (byte)(rgb >> 8), (byte)rgb, (byte)alpha);
    }

    /// <summary>
    /// 帧清单登记的哈希（derivation.hash 的 algorithm 为 fnv1a32、encoding 为 utf8）：对 UTF-8 字节逐个
    /// 异或后乘以 FNV 素数，按 32 位无符号回绕。
    /// </summary>
    public static uint Fnv1a32(string text)
    {
        var hash = 0x811c9dc5u;
        foreach (var b in Encoding.UTF8.GetBytes(text))
        {
            hash ^= b;
            hash *= 0x01000193u;
        }
        return hash;
    }

    /// <summary>把模板占位符替换为外观取值；{dir} 只取清单登记的 resolvedDir。</summary>
    public static string ResolveTemplate(string template, string dir, PixelAppearance appearance) =>
        template.Replace("{dir}", dir, StringComparison.Ordinal)
            .Replace("{hair}", appearance.Hair, StringComparison.Ordinal)
            .Replace("{body}", appearance.Body, StringComparison.Ordinal)
            .Replace("{outfit}", appearance.Outfit, StringComparison.Ordinal)
            .Replace("{prop}", appearance.Prop ?? "", StringComparison.Ordinal);

    /// <summary>槽位是否参与叠放：服装要求必须相等，道具要求必须在显示道具且确有道具时成立。</summary>
    public static bool SlotActive(PixelLayoutSlot slot, PixelAppearance appearance, bool showProp)
    {
        if (slot.RequiresOutfit is not null && slot.RequiresOutfit != appearance.Outfit) return false;
        if (slot.RequiresProp && (!showProp || appearance.Prop is null)) return false;
        return true;
    }

    /// <summary>槽位左上角：镜像时贴图右缘对齐到布局右缘，整体起伏 bob 与槽位位移一并计入。</summary>
    private (int X, int Y) SlotOrigin(PixelLayoutSlot slot, int width, PixelCharacterFrame frame)
    {
        var delta = frame.Deltas.TryGetValue(slot.Slot, out var d) ? d : new PixelSlotDelta(0, 0);
        var x = frame.Flip ? CharacterFrame.Width - slot.Dx - width - delta.Dx : slot.Dx + delta.Dx;
        return (x, slot.Dy + delta.Dy + frame.Bob);
    }

    public int ImageCount => _images.Count;

    public PixelImage? FindImage(string id) => _images.TryGetValue(id, out var image) ? image : null;

    public PixelTile? Tile(string id) => Tiles.FirstOrDefault(t => t.Id == id);

    public PixelImage? TileImage(string id) => Tile(id) is { } tile ? FindImage(tile.Image) : null;

    public PixelStatusIcon? StatusIcon(string state) => StatusIcons.FirstOrDefault(i => i.State == state);

    public PixelImage? StatusIconImage(string state) => StatusIcon(state) is { } icon ? FindImage(icon.Image) : null;

    public PixelBadge? Badge(string id) => Badges.FirstOrDefault(b => b.Id == id);

    /// <summary>读原始位图的一个调色板下标；越界读作透明。</summary>
    public byte IndexAt(PixelImage image, int col, int row)
    {
        if ((uint)col >= (uint)image.Width || (uint)row >= (uint)image.Height) return 0;
        return _bitmap[image.Offset + row * CanvasWidth + col];
    }

    /// <summary>某动作的全部姿态帧，按 index 升序。</summary>
    public IReadOnlyList<PixelCharacterFrame> FramesOfAnim(string anim) =>
        _framesByAnim.TryGetValue(anim, out var frames) ? frames : [];

    public PixelCharacterFrame? Frame(string id) => _framesById.TryGetValue(id, out var frame) ? frame : null;

    /// <summary>状态到动作的映射（帧清单的 stateAnims）；清单没有登记的动作按空闲。</summary>
    public string AnimForStatus(string status) =>
        _stateAnims.TryGetValue(status, out var anim) && _framesByAnim.ContainsKey(anim) ? anim : "idle";

    /// <summary>
    /// 外观派生：发型、肤色与体型取 botId 哈希的位段；服装取 role 关键词；道具取 capabilities 关键词；
    /// 主 Bot 一律走清单登记的专属造型。
    /// </summary>
    public PixelAppearance AppearanceFor(string botId, string? role, IReadOnlyList<string>? capabilities, bool isMainBot)
    {
        var hash = Fnv1a32(botId);
        var outfit = MatchKeywordRule(_outfitRule, role is null ? [] : [role]) ?? _outfitRule.Fallback ?? "";
        var prop = MatchKeywordRule(_propRule, capabilities ?? []) ?? _propRule.Fallback;
        if (isMainBot)
        {
            outfit = _mainBotRule.Outfit;
            prop = _mainBotRule.Prop;
        }
        return new PixelAppearance(
            DimensionVariant("hair", hash), DimensionVariant("skin", hash), DimensionVariant("body", hash), outfit, prop);
    }

    private string DimensionVariant(string name, uint hash)
    {
        if (!_dimensions.TryGetValue(name, out var dimension)) return "";
        var index = (hash >> dimension.Offset) & dimension.Mask;
        return dimension.Variants[(int)(index % (uint)dimension.Variants.Count)];
    }

    private static string? MatchKeywordRule(PixelSourceRule rule, IReadOnlyList<string> values) =>
        rule.Rules.FirstOrDefault(r => values.Any(v => r.Keywords.Any(v.Contains)))?.Variant;

    /// <summary>
    /// 按外观替换保留槽位后的调色板：肤色换 skin.base 与 skin.shade，服装主色换 main.base、main.shade 与
    /// main.light；主色名不在清单里（或缺失）时取清单登记的默认主色。
    /// </summary>
    public PixelRgba[] PaletteFor(PixelAppearance appearance, string? colorName, bool grayscale)
    {
        var colors = (PixelRgba[])_palette.Clone();
        if (_skinRamps.TryGetValue(appearance.Skin, out var skin))
        {
            Apply(colors, "skin.base", skin.Base);
            Apply(colors, "skin.shade", skin.Shade);
        }
        var rampName = colorName is not null && _mainColorRamps.ContainsKey(colorName) ? colorName : DefaultMainColor;
        if (_mainColorRamps.TryGetValue(rampName, out var main))
        {
            Apply(colors, "main.base", main.Base);
            Apply(colors, "main.shade", main.Shade);
            Apply(colors, "main.light", main.Light);
        }
        if (grayscale)
        {
            for (var i = 0; i < colors.Length; i++) colors[i] = colors[i].Grayscale();
        }
        return colors;
    }

    private void Apply(PixelRgba[] colors, string slot, PixelRgba color)
    {
        if (_reservedSlots.TryGetValue(slot, out var index) && (uint)index < (uint)colors.Length) colors[index] = color;
    }

    /// <summary>按帧清单的布局槽位、姿态帧与外观把小人叠成帧尺寸的调色板索引位图（0 为透明）。</summary>
    public byte[] ComposeCharacter(PixelCharacterFrame frame, PixelAppearance appearance)
    {
        var indices = new byte[CharacterFrame.Width * CharacterFrame.Height];
        if (!_layouts.TryGetValue(frame.Layout, out var layout)) return indices;
        foreach (var slot in layout)
        {
            if (!SlotActive(slot, appearance, frame.ShowProp)) continue;
            if (FindImage(ResolveTemplate(slot.Part, frame.ResolvedDir, appearance)) is not { } image) continue;
            var (originX, originY) = SlotOrigin(slot, image.Width, frame);
            for (var row = 0; row < image.Height; row++)
            {
                var dy = originY + row;
                if (dy < 0 || dy >= CharacterFrame.Height) continue;
                for (var col = 0; col < image.Width; col++)
                {
                    var dx = originX + col;
                    if (dx < 0 || dx >= CharacterFrame.Width) continue;
                    var srcCol = frame.Flip ? image.Width - 1 - col : col;
                    var index = IndexAt(image, srcCol, row);
                    if (index == 0) continue;
                    indices[dy * CharacterFrame.Width + dx] = index;
                }
            }
        }
        return indices;
    }
}
