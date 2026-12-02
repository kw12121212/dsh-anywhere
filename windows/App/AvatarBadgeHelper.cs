using System.Collections.Concurrent;
using System.Runtime.InteropServices.WindowsRuntime;
using Dsh.Core;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Media.Imaging;
using Windows.Storage.Streams;

namespace Dsh.App;

/// <summary>
/// 侧栏与头部圆形头像控件（windows-fluent-shell）：
/// 优先加载照片头像（支持 data URL 与远端头像 id 缓存），无照片或加载失败时回退 Bot 品牌色圆形 + 首字缩写。
/// </summary>
internal static class AvatarBadgeHelper
{
    private static readonly ConcurrentDictionary<string, byte[]> BytesCache = new(StringComparer.Ordinal);
    private static readonly ConcurrentDictionary<string, bool> InFlight = new(StringComparer.Ordinal);

    public static string InitialsOf(string? name)
    {
        if (string.IsNullOrWhiteSpace(name)) return "?";
        var trimmed = name.Trim();
        var runeEnum = trimmed.EnumerateRunes();
        if (!runeEnum.MoveNext()) return "?";
        return runeEnum.Current.ToString().ToUpperInvariant();
    }

    public static Border Create(
        string name,
        string? colorName,
        string? avatarRef,
        bool dark,
        double size,
        WindowsSessionController? controller,
        Microsoft.UI.Dispatching.DispatcherQueue? dispatcher)
    {
        var bgHex = DesignTokens.BotColorHex(colorName, dark);
        var fgHex = DesignTokens.InkOnAccent(bgHex);
        var border = new Border
        {
            Width = size,
            Height = size,
            CornerRadius = new CornerRadius(size / 2.0),
            Background = ThemeColorHelper.BotBrush(colorName, dark),
            VerticalAlignment = VerticalAlignment.Center
        };

        var initials = new TextBlock
        {
            Text = InitialsOf(name),
            FontSize = Math.Max(10, size * 0.44),
            FontWeight = Microsoft.UI.Text.FontWeights.SemiBold,
            Foreground = ThemeColorHelper.IsHighContrast()
                ? ThemeColorHelper.ThemeBrush("SystemControlHighlightAltBaseHighBrush")
                : new SolidColorBrush(ThemeColorHelper.FromHex(fgHex)),
            HorizontalAlignment = HorizontalAlignment.Center,
            VerticalAlignment = VerticalAlignment.Center
        };
        border.Child = initials;

        if (string.IsNullOrWhiteSpace(avatarRef)) return border;

        if (BytesCache.TryGetValue(avatarRef, out var cached))
        {
            ApplyImageBytes(border, cached);
            return border;
        }

        if (TryDecodeDataUrl(avatarRef, out var inlineBytes))
        {
            BytesCache[avatarRef] = inlineBytes;
            ApplyImageBytes(border, inlineBytes);
            return border;
        }

        if (controller is not null && dispatcher is not null && InFlight.TryAdd(avatarRef, true))
        {
            var capturedRef = avatarRef;
            _ = Task.Run(async () =>
            {
                try
                {
                    var res = await controller.CallBotActionAsync("avatar-read", $"{{\"id\":{JsonString.Of(capturedRef)}}}", CancellationToken.None);
                    var obj = res is DsbotApi.Result.Ok ok ? ok.Value?.AsObject : null;
                    var dataUrl = obj?.GetNonEmptyString("dataUrl")
                                  ?? obj?.GetNonEmptyString("image");
                    if (dataUrl is not null && TryDecodeDataUrl(dataUrl, out var bytes))
                    {
                        BytesCache[capturedRef] = bytes;
                        dispatcher.TryEnqueue(() => ApplyImageBytes(border, bytes));
                    }
                }
                catch
                {
                    // 加载失败保留 Bot 品牌色首字缩写回退
                }
                finally
                {
                    InFlight.TryRemove(capturedRef, out _);
                }
            });
        }

        return border;
    }

    private static bool TryDecodeDataUrl(string value, out byte[] bytes)
    {
        bytes = [];
        if (!value.StartsWith("data:image/", StringComparison.OrdinalIgnoreCase)) return false;
        var comma = value.IndexOf(',');
        if (comma < 0) return false;
        try
        {
            bytes = Convert.FromBase64String(value[(comma + 1)..]);
            return bytes.Length > 0;
        }
        catch
        {
            return false;
        }
    }

    private static async void ApplyImageBytes(Border target, byte[] bytes)
    {
        try
        {
            using var stream = new InMemoryRandomAccessStream();
            await stream.WriteAsync(bytes.AsBuffer());
            stream.Seek(0);
            var bmp = new BitmapImage();
            await bmp.SetSourceAsync(stream);
            target.Child = null;
            target.Background = new ImageBrush
            {
                ImageSource = bmp,
                Stretch = Stretch.UniformToFill
            };
        }
        catch
        {
            // 解码失败保留原首字缩写
        }
    }
}
