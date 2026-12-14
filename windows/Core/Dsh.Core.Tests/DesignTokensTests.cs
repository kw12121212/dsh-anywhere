using Dsh.Core;
using Xunit;

namespace Dsh.Core.Tests;

public sealed class DesignTokensTests
{
    private static DshJsonObject LoadTokensRoot()
    {
        var raw = TestFixtures.LoadText("design/tokens.json");
        var root = DshJson.Parse(raw)?.AsObject;
        Assert.NotNull(root);
        return root!;
    }

    private static DesignTokens.ThemePaletteHex ReadPalette(DshJsonObject obj) => new(
        obj.GetNonEmptyString("bg")!,
        obj.GetNonEmptyString("bubble")!,
        obj.GetNonEmptyString("card")!,
        obj.GetNonEmptyString("text")!,
        obj.GetNonEmptyString("user")!,
        obj.GetNonEmptyString("userText")!,
        obj.GetNonEmptyString("accent")!);

    [Fact]
    public void DesignTokens_MatchesSharedJsonFileExactly()
    {
        var root = LoadTokensRoot();
        Assert.Equal(DesignTokens.SchemaVersion, root.GetInt("schemaVersion"));

        // 1. themes
        var themesObj = root.GetObject("themes")!;
        Assert.Equal(DesignTokens.Themes.Keys.OrderBy(k => k), themesObj.Keys.OrderBy(k => k));
        foreach (var (id, token) in DesignTokens.Themes)
        {
            var t = themesObj.GetObject(id)!;
            Assert.Equal(token.Label, t.GetNonEmptyString("label"));
            Assert.Equal(token.Light, ReadPalette(t.GetObject("light")!));
            Assert.Equal(token.Dark, ReadPalette(t.GetObject("dark")!));
        }

        // 2. accents
        var accentsArr = root.GetArray("accents")!;
        Assert.Equal(DesignTokens.Accents.Count, accentsArr.Count);
        for (var i = 0; i < accentsArr.Count; i++)
        {
            var o = accentsArr[i].AsObject!;
            var a = DesignTokens.Accents[i];
            Assert.Equal(a.Name, o.GetNonEmptyString("name"));
            Assert.Equal(a.Light, o.GetNonEmptyString("light"));
            Assert.Equal(a.Dark, o.GetNonEmptyString("dark"));
        }

        // 3. botColors
        var botsObj = root.GetObject("botColors")!;
        Assert.Equal(DesignTokens.BotColors.Keys.OrderBy(k => k), botsObj.Keys.OrderBy(k => k));
        foreach (var (name, dual) in DesignTokens.BotColors)
        {
            var b = botsObj.GetObject(name)!;
            Assert.Equal(dual.Light, b.GetNonEmptyString("light"));
            Assert.Equal(dual.Dark, b.GetNonEmptyString("dark"));
        }

        // 4. semantic
        var semObj = root.GetObject("semantic")!;
        Assert.Equal(DesignTokens.Semantic.Keys.OrderBy(k => k), semObj.Keys.OrderBy(k => k));
        foreach (var (name, sem) in DesignTokens.Semantic)
        {
            var s = semObj.GetObject(name)!;
            var l = s.GetObject("light")!;
            var d = s.GetObject("dark")!;
            Assert.Equal(sem.Light.Fg, l.GetNonEmptyString("fg"));
            Assert.Equal(sem.Light.Container, l.GetNonEmptyString("container"));
            Assert.Equal(sem.Dark.Fg, d.GetNonEmptyString("fg"));
            Assert.Equal(sem.Dark.Container, d.GetNonEmptyString("container"));
        }

        // 5. spacing & radius
        var sp = root.GetObject("spacing")!;
        Assert.Equal(DesignTokens.Spacing.Xs, sp.GetInt("xs"));
        Assert.Equal(DesignTokens.Spacing.Sm, sp.GetInt("sm"));
        Assert.Equal(DesignTokens.Spacing.Md, sp.GetInt("md"));
        Assert.Equal(DesignTokens.Spacing.Lg, sp.GetInt("lg"));
        Assert.Equal(DesignTokens.Spacing.Xl, sp.GetInt("xl"));
        Assert.Equal(DesignTokens.Spacing.Xxl, sp.GetInt("xxl"));

        var rd = root.GetObject("radius")!;
        Assert.Equal(DesignTokens.Radius.Sm, rd.GetInt("sm"));
        Assert.Equal(DesignTokens.Radius.Md, rd.GetInt("md"));
        Assert.Equal(DesignTokens.Radius.Lg, rd.GetInt("lg"));
        Assert.Equal(DesignTokens.Radius.Xl, rd.GetInt("xl"));
        Assert.Equal(DesignTokens.Radius.Full, rd.GetInt("full"));
    }

    [Fact]
    public void SemanticTokens_SatisfyWcagContrastAtLeast4Point5()
    {
        var lightSurface = DesignTokens.Themes["deepseek"].Light.Bg;
        var darkSurface = DesignTokens.Themes["deepseek"].Dark.Bg;
        foreach (var (name, sem) in DesignTokens.Semantic)
        {
            Assert.True(DesignTokens.ContrastRatio(sem.Light.Fg, lightSurface) >= 4.5, $"{name} light surface contrast < 4.5");
            Assert.True(DesignTokens.ContrastRatio(sem.Light.Fg, sem.Light.Container) >= 4.5, $"{name} light container contrast < 4.5");
            Assert.True(DesignTokens.ContrastRatio(sem.Dark.Fg, darkSurface) >= 4.5, $"{name} dark surface contrast < 4.5");
            Assert.True(DesignTokens.ContrastRatio(sem.Dark.Fg, sem.Dark.Container) >= 4.5, $"{name} dark container contrast < 4.5");
        }
    }

    [Fact]
    public void ResolvePalette_AppliesThemeAccentMappingAndFallback()
    {
        var paperPrefs = TeamPrefsRecord.Decode(
            DshJson.Parse("""{"prefs":{"theme":"paper","accent":"#EC2F6B","layout":"flat","motion":"quiet"}}""")!.AsObject!);
        Assert.Equal("paper", paperPrefs.Theme);
        Assert.Equal("#EC2F6B", paperPrefs.Accent);
        Assert.True(paperPrefs.IsFlatLayout);
        Assert.True(paperPrefs.IsQuietMotion);

        var light = DesignTokens.ResolvePalette(paperPrefs, dark: false);
        Assert.Equal("#faf9f5", light.Bg);
        Assert.Equal("#EC2F6B", light.Accent);

        // 深色下预设 rose 强调色自动映射到深色变体 #FF5A7A
        var dark = DesignTokens.ResolvePalette(paperPrefs, dark: true);
        Assert.Equal("#1f1e1b", dark.Bg);
        Assert.Equal("#FF5A7A", dark.Accent);

        // Bot 颜色别名映射
        Assert.Equal("#757575", DesignTokens.BotColorHex("charcoal", dark: false));
        Assert.Equal("#9E9E9E", DesignTokens.BotColorHex("graphite", dark: true));
        Assert.Equal("#4D6BFE", DesignTokens.BotColorHex("deepseek", dark: false));
    }

    [Fact]
    public void PixelTokens_MatchesSharedJsonPixelSegment()
    {
        var root = LoadTokensRoot();
        var pixel = root.GetObject("pixel")!;
        var scene = pixel.GetObject("scene")!;

        static PixelTokens.Ramp ReadRamp(DshJsonObject o) => new(
            o.GetNonEmptyString("light")!,
            o.GetNonEmptyString("base")!,
            o.GetNonEmptyString("dark")!);

        Assert.Equal(PixelTokens.Floor, ReadRamp(scene.GetObject("floor")!));
        Assert.Equal(PixelTokens.Wall, ReadRamp(scene.GetObject("wall")!));
        Assert.Equal(PixelTokens.Door, ReadRamp(scene.GetObject("door")!));
        Assert.Equal(PixelTokens.Corridor, ReadRamp(scene.GetObject("corridor")!));
        Assert.Equal(PixelTokens.Furniture, ReadRamp(scene.GetObject("furniture")!));
        Assert.Equal(PixelTokens.OutlineInk, scene.GetObject("outline")!.GetNonEmptyString("ink"));

        var character = pixel.GetObject("character")!;
        var skin = character.GetObject("skin")!;
        Assert.Equal(
            PixelTokens.Skin,
            new PixelTokens.SkinTones(skin.GetNonEmptyString("light")!, skin.GetNonEmptyString("dark")!));
        var hair = character.GetObject("hair")!;
        Assert.Equal(
            PixelTokens.Hair,
            new PixelTokens.HairTones(hair.GetNonEmptyString("dark")!, hair.GetNonEmptyString("mid")!, hair.GetNonEmptyString("light")!));

        var status = character.GetObject("status")!;
        Assert.Equal(PixelTokens.Status.Keys.OrderBy(k => k), status.Keys.OrderBy(k => k));
        foreach (var (key, value) in PixelTokens.Status)
        {
            Assert.Equal(value, status.GetNonEmptyString(key));
        }

        var botMain = pixel.GetObject("botMainColors")!;
        Assert.Equal(PixelTokens.BotMainColors.Keys.OrderBy(k => k), botMain.Keys.OrderBy(k => k));
        foreach (var (key, value) in PixelTokens.BotMainColors)
        {
            Assert.Equal(value, botMain.GetNonEmptyString(key));
        }

        // 场景色板去重后不超过上限（character 色与小人主色映射不计入）
        var colors = new List<string>();
        void Collect(DshJsonObject o)
        {
            foreach (var entry in o.Entries)
            {
                if (entry.Value.AsString is { } text) colors.Add(text);
                else if (entry.Value.AsObject is { } child) Collect(child);
            }
        }
        Collect(scene);
        Assert.True(colors.Distinct().Count() <= PixelTokens.SceneColorLimit);
    }
}
