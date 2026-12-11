using System.Runtime.InteropServices.WindowsRuntime;
using System.Text;
using Dsh.Core;
using Windows.Foundation;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Media.Imaging;

namespace Dsh.App;

/// <summary>像素办公室加载好的运行期输入：图集、场景规格与由它们建出的渲染器。</summary>
internal sealed class PixelOfficeAssets(PixelAtlas atlas, PixelSceneSpec spec)
{
    public PixelAtlas Atlas { get; } = atlas;

    public PixelSceneSpec Spec { get; } = spec;

    public PixelSceneRenderer Renderer { get; } = new(atlas, spec);

    /// <summary>场景四周留白的底色：帧清单登记的描边色（色值只来自图集调色板，不在视图层写死）。</summary>
    public PixelRgba Backdrop
    {
        get
        {
            var index = Atlas.PaletteIndexOf("outline.ink");
            return Atlas.Palette[index >= 0 && index < Atlas.Palette.Count ? index : 0];
        }
    }
}

/// <summary>
/// 像素办公室的运行期输入只有三份文件（tech/windows-client 的 pixel-assets-bundled-as-content）：
/// 应用目录 Assets\pixel 下的原始位图、帧清单与场景规格。App 只读出字节交给 Dsh.Core，不解码 PNG。
/// </summary>
internal static class PixelOfficeAssetsStore
{
    public const string AtlasFileName = "atlas.bin";
    public const string ManifestFileName = "frames.json";
    public const string SceneSpecFileName = "scene-spec.json";

    /// <summary>
    /// 读出三份文件并交给 Core；任何一份缺失或不合格（校验和不符、清单登记了未实现的取值等）都抛出异常，
    /// 由界面显示不可用提示。
    /// </summary>
    public static PixelOfficeAssets Load(string appDirectory)
    {
        var dir = Path.Combine(appDirectory, "Assets", "pixel");
        var bitmap = File.ReadAllBytes(Path.Combine(dir, AtlasFileName));
        var manifest = File.ReadAllText(Path.Combine(dir, ManifestFileName), Encoding.UTF8);
        var specJson = File.ReadAllText(Path.Combine(dir, SceneSpecFileName), Encoding.UTF8);
        return new PixelOfficeAssets(PixelAtlas.Load(bitmap, manifest), PixelSceneSpec.Load(specJson));
    }
}

/// <summary>
/// 像素场景画布（tech/windows-client 的 pixel-bitmap-direct-render）：WriteableBitmap 位图直写上屏，
/// 每个场景像素放大成整数个设备像素的方块，承载它的 Image 不做任何拉伸；大楼层只画可见区域。
/// 画布自身铺满场景底色；上面是一个提供滚动的 ScrollViewer（内容是整幅图大小的透明占位）和一张盖在它上面的位图。
/// 滚动、改尺寸或改放大倍数时报告新的可见区域，由外部按可见区域重新渲染。
/// </summary>
public sealed class PixelSceneCanvas : Grid
{
    private readonly ScrollViewer _scroller = new()
    {
        HorizontalScrollMode = ScrollMode.Auto,
        VerticalScrollMode = ScrollMode.Auto,
        HorizontalScrollBarVisibility = ScrollBarVisibility.Auto,
        VerticalScrollBarVisibility = ScrollBarVisibility.Auto,
        HorizontalContentAlignment = HorizontalAlignment.Left,
        VerticalContentAlignment = VerticalAlignment.Top,
    };

    /// <summary>只用来撑出整幅图大小的滚动范围，本身不画任何东西。</summary>
    private readonly Border _spacer = new();
    private readonly Image _surface = new()
    {
        Stretch = Stretch.None,
        HorizontalAlignment = HorizontalAlignment.Left,
        VerticalAlignment = VerticalAlignment.Top,
        IsHitTestVisible = false,
    };
    private WriteableBitmap? _bitmap;
    private byte[] _buffer = [];
    private int _imageWidth = 1;
    private int _imageHeight = 1;
    private int _scale = 1;
    private bool _fixed;
    private int _focusX;
    private int _focusY;
    private PixelViewport _viewport = new(0, 0, 1, 1);
    private bool _listening;

    public PixelSceneCanvas()
    {
        Children.Add(_scroller);
        _scroller.Content = _spacer;
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(_scroller, "PixelSceneScroller");
        Children.Add(_surface);
        _scroller.ViewChanged += (_, _) => UpdateViewport();
        SizeChanged += (_, _) =>
        {
            // 位图可能比画布大出几个设备像素：按画布边界裁掉
            Clip = new RectangleGeometry { Rect = new Rect(0, 0, ActualWidth, ActualHeight) };
            PlaceSurface();
            UpdateViewport();
        };
        Loaded += (_, _) => Listen();
        Unloaded += (_, _) => Unlisten();
    }

    /// <summary>可见区域变了（滚动、尺寸或放大倍数变化）。</summary>
    public event Action? ViewportChanged;

    /// <summary>当前可见区域（场景像素）。</summary>
    public PixelViewport Viewport => _viewport;

    /// <summary>放大倍数：每个场景像素占的设备像素数。</summary>
    public int ZoomScale => _scale;

    /// <summary>场景留白处的底色，铺满整块画布（像素场景配色固定，不随明暗主题切换；色值来自图集调色板）。</summary>
    public void SetBackdrop(PixelRgba color) =>
        Background = new SolidColorBrush(Windows.UI.Color.FromArgb(color.A, color.R, color.G, color.B));

    /// <summary>每个 XAML 单位对应的设备像素数。</summary>
    public double DpiScale => XamlRoot?.RasterizationScale ?? 1;

    /// <summary>整幅图在 XAML 单位下的尺寸。</summary>
    public (double Width, double Height) Extent => (_imageWidth * (double)_scale / DpiScale, _imageHeight * (double)_scale / DpiScale);

    /// <summary>
    /// 设定场景图的尺寸（场景像素）与放大倍数。fixedFocus 为真时不滚动，镜头对准 <see cref="FocusOn"/> 给的点
    /// （私聊的 Bot 工位场景）；为假时整幅图可滚动。
    /// </summary>
    public void Configure(int imageWidth, int imageHeight, int scale, bool fixedFocus)
    {
        if (imageWidth <= 0 || imageHeight <= 0) throw new ArgumentOutOfRangeException(nameof(imageWidth), I18n.Tr("场景图尺寸必须是正整数", "The scene image size must be a positive integer"));
        if (scale < 1) throw new ArgumentOutOfRangeException(nameof(scale), I18n.Tr("放大倍数必须是正整数", "The zoom scale must be a positive integer"));
        var sizeChanged = imageWidth != _imageWidth || imageHeight != _imageHeight || fixedFocus != _fixed;
        _imageWidth = imageWidth;
        _imageHeight = imageHeight;
        _scale = scale;
        _fixed = fixedFocus;
        if (sizeChanged)
        {
            _scroller.ChangeView(0, 0, null, true);
        }
        var r = DpiScale;
        _spacer.Width = _imageWidth * (double)_scale / r;
        _spacer.Height = _imageHeight * (double)_scale / r;
        _scroller.Visibility = _fixed ? Visibility.Collapsed : Visibility.Visible;
        UpdateViewport();
        PlaceSurface();
    }

    /// <summary>把镜头对准某个场景像素（只在不滚动的固定取景下生效）。</summary>
    public void FocusOn(int sceneX, int sceneY)
    {
        if (_focusX == sceneX && _focusY == sceneY) return;
        _focusX = sceneX;
        _focusY = sceneY;
        UpdateViewport();
    }

    /// <summary>滚动到让某个场景像素尽量落在视野中间。</summary>
    public void CenterOn(int sceneX, int sceneY)
    {
        if (_fixed) return;
        var (width, height) = Extent;
        var offsetX = Math.Max(0, Math.Min(sceneX * _scale / DpiScale - _scroller.ViewportWidth / 2, width - _scroller.ViewportWidth));
        var offsetY = Math.Max(0, Math.Min(sceneY * _scale / DpiScale - _scroller.ViewportHeight / 2, height - _scroller.ViewportHeight));
        _scroller.ChangeView(offsetX, offsetY, null, true);
    }

    /// <summary>
    /// 把当前可见区域的索引帧缓冲按放大倍数写进位图并上屏。帧的尺寸必须等于当前可见区域。
    /// </summary>
    public void Present(PixelIndexFrame frame)
    {
        if (frame.Width != _viewport.Width || frame.Height != _viewport.Height)
        {
            throw new ArgumentException(I18n.Tr($"帧尺寸 {frame.Width}×{frame.Height} 与可见区域 {_viewport.Width}×{_viewport.Height} 不一致", $"Frame size {frame.Width}x{frame.Height} does not match the visible area {_viewport.Width}x{_viewport.Height}"), nameof(frame));
        }
        var width = checked(frame.Width * _scale);
        var height = checked(frame.Height * _scale);
        if (_bitmap is null || _bitmap.PixelWidth != width || _bitmap.PixelHeight != height)
        {
            _bitmap = new WriteableBitmap(width, height);
            _buffer = new byte[checked(width * height * 4)];
            _surface.Source = _bitmap;
        }
        frame.WriteBgra(_buffer, width, height, _scale);
        using (var stream = _bitmap.PixelBuffer.AsStream())
        {
            stream.Write(_buffer, 0, _buffer.Length);
        }
        _bitmap.Invalidate();
        PlaceSurface();
    }

    /// <summary>把相对画布左上角的位置（XAML 单位）换算成场景像素；落在场景图外时为 null。</summary>
    public (int X, int Y)? ScenePixelAt(Point position)
    {
        if (_bitmap is null) return null;
        var r = DpiScale;
        var (left, top) = SurfaceOrigin();
        var x = _viewport.X + (int)Math.Floor((position.X - left) * r / _scale);
        var y = _viewport.Y + (int)Math.Floor((position.Y - top) * r / _scale);
        if (x < 0 || y < 0 || x >= _imageWidth || y >= _imageHeight) return null;
        return (x, y);
    }

    private void Listen()
    {
        if (_listening || XamlRoot is null) return;
        XamlRoot.Changed += OnXamlRootChanged;
        _listening = true;
    }

    private void Unlisten()
    {
        if (!_listening || XamlRoot is null) return;
        XamlRoot.Changed -= OnXamlRootChanged;
        _listening = false;
    }

    private void OnXamlRootChanged(XamlRoot sender, XamlRootChangedEventArgs args)
    {
        // 窗口换到缩放比例不同的屏幕：整幅图的 XAML 尺寸与位图落点都要按新的比例重算
        Configure(_imageWidth, _imageHeight, _scale, _fixed);
    }

    private void UpdateViewport()
    {
        var r = DpiScale;
        // 固定取景下 ScrollViewer 是收起的：按画布自身的尺寸取景
        var viewportWidth = Math.Max(0.0, _fixed ? ActualWidth : _scroller.ViewportWidth) * r;
        var viewportHeight = Math.Max(0.0, _fixed ? ActualHeight : _scroller.ViewportHeight) * r;
        var next = _fixed
            ? PixelView.CenteredViewport(
                _imageWidth, _imageHeight, _focusX, _focusY,
                (int)Math.Ceiling(viewportWidth / _scale), (int)Math.Ceiling(viewportHeight / _scale))
            : PixelView.VisibleViewport(
                _imageWidth, _imageHeight,
                _scroller.HorizontalOffset * r, _scroller.VerticalOffset * r,
                viewportWidth, viewportHeight, _scale);
        if (next == _viewport) return;
        _viewport = next;
        ViewportChanged?.Invoke();
    }

    /// <summary>
    /// 位图左上角相对画布左上角的位置（XAML 单位）。固定取景时位图居中（可见区域本来就是绕焦点取的）；
    /// 可滚动时整幅图放得下的方向上同样居中，放不下的方向对齐滚动原点并补上不足一个场景像素的余量。
    /// </summary>
    private (double Left, double Top) SurfaceOrigin()
    {
        var r = DpiScale;
        var width = (_bitmap?.PixelWidth ?? 0) / r;
        var height = (_bitmap?.PixelHeight ?? 0) / r;
        // 放不放得下按这里设定的图幅判断：ScrollViewer 的 Extent 要到下一轮布局才更新，
        // 刚换放大倍数时它还是上一档的值，会让位图贴到边上而不是居中
        var (extentWidth, extentHeight) = Extent;
        var left = _fixed || extentWidth <= _scroller.ViewportWidth
            ? (ActualWidth - width) / 2
            : PixelView.SurfaceOffset(_viewport.X, _scroller.HorizontalOffset * r, _scale) / r;
        var top = _fixed || extentHeight <= _scroller.ViewportHeight
            ? (ActualHeight - height) / 2
            : PixelView.SurfaceOffset(_viewport.Y, _scroller.VerticalOffset * r, _scale) / r;
        return (left, top);
    }

    private void PlaceSurface()
    {
        if (_bitmap is null) return;
        var r = DpiScale;
        _surface.Width = _bitmap.PixelWidth / r;
        _surface.Height = _bitmap.PixelHeight / r;
        var (left, top) = SurfaceOrigin();
        _surface.Margin = new Thickness(left, top, 0, 0);
    }
}
