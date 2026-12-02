using Microsoft.UI;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Shapes;
using Windows.Foundation;
using Windows.UI;

namespace Dsh.App;

/// <summary>
/// 纯 WinUI 3 矢量图表控件（遵循 tech/windows-client windows-native-vector-charts）：
/// 仅使用内置 Canvas + Shapes（Rectangle/Polyline/Polygon/Path）绘制 bar / hbar / line / area / donut，
/// 零 WebView 与第三方原生库依赖；后续用量页复用同一组件。
/// </summary>
public static class NativeChartControl
{
    public sealed record Series(string Name, IReadOnlyList<double> Values);

    private static readonly Color[] Palette =
    [
        Color.FromArgb(255, 77, 107, 254),
        Color.FromArgb(255, 16, 185, 129),
        Color.FromArgb(255, 245, 158, 11),
        Color.FromArgb(255, 239, 68, 68),
        Color.FromArgb(255, 139, 92, 246),
        Color.FromArgb(255, 6, 182, 212),
        Color.FromArgb(255, 236, 72, 153),
        Color.FromArgb(255, 100, 116, 139)
    ];

    public static UIElement Build(string kind, IReadOnlyList<string> categories, IReadOnlyList<Series> series, string? unit = null, string? caption = null)
    {
        if (categories.Count == 0 || series.Count == 0 || series.Any(s => s.Values.Count != categories.Count || s.Values.Any(v => !double.IsFinite(v))))
        {
            return new TextBlock { Text = "[图表数据异常，已降级只读显示]", Opacity = 0.72 };
        }

        var container = new StackPanel { Spacing = 6 };
        const double width = 460;
        const double height = 180;

        var canvas = new Canvas { Width = width, Height = height };
        switch (kind)
        {
            case "bar": DrawBar(canvas, categories, series, width, height); break;
            case "hbar": DrawHBar(canvas, categories, series, width, height); break;
            case "line": DrawLineOrArea(canvas, categories, series, width, height, fillArea: false); break;
            case "area": DrawLineOrArea(canvas, categories, series, width, height, fillArea: true); break;
            case "donut": DrawDonut(canvas, categories, series[0], width, height); break;
            default:
                return new TextBlock { Text = $"[不支持的图表类型：{kind}]", Opacity = 0.72 };
        }

        container.Children.Add(new ScrollViewer
        {
            HorizontalScrollBarVisibility = ScrollBarVisibility.Auto,
            VerticalScrollBarVisibility = ScrollBarVisibility.Disabled,
            Content = canvas
        });

        // 图例与类别标签
        var legend = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 12 };
        if (kind == "donut")
        {
            for (var i = 0; i < categories.Count; i++)
            {
                legend.Children.Add(LegendChip(Palette[i % Palette.Length], $"{categories[i]}: {series[0].Values[i]:0.##}{unit ?? ""}"));
            }
        }
        else
        {
            for (var s = 0; s < series.Count; s++)
            {
                legend.Children.Add(LegendChip(Palette[s % Palette.Length], string.IsNullOrEmpty(series[s].Name) ? $"系列 {s + 1}" : series[s].Name));
            }
        }
        container.Children.Add(legend);

        if (!string.IsNullOrWhiteSpace(caption))
        {
            container.Children.Add(new TextBlock { Text = caption, FontSize = 11, Opacity = 0.7, TextWrapping = TextWrapping.Wrap });
        }
        return container;
    }

    private static StackPanel LegendChip(Color color, string text)
    {
        var sp = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 4 };
        sp.Children.Add(new Rectangle { Width = 10, Height = 10, RadiusX = 2, RadiusY = 2, Fill = new SolidColorBrush(color), VerticalAlignment = VerticalAlignment.Center });
        sp.Children.Add(new TextBlock { Text = text, FontSize = 11, VerticalAlignment = VerticalAlignment.Center });
        return sp;
    }

    private static void DrawBar(Canvas canvas, IReadOnlyList<string> cats, IReadOnlyList<Series> series, double w, double h)
    {
        var max = Math.Max(1e-9, series.SelectMany(s => s.Values).Max(v => Math.Max(0, v)));
        var plotH = h - 26;
        var groupW = w / cats.Count;
        var barW = Math.Max(4, (groupW - 12) / series.Count);

        for (var i = 0; i < cats.Count; i++)
        {
            var gx = i * groupW + 6;
            for (var s = 0; s < series.Count; s++)
            {
                var val = Math.Max(0, series[s].Values[i]);
                var bh = (val / max) * (plotH - 8);
                var rect = new Rectangle
                {
                    Width = Math.Max(2, barW - 2),
                    Height = Math.Max(1, bh),
                    RadiusX = 2,
                    RadiusY = 2,
                    Fill = new SolidColorBrush(Palette[s % Palette.Length])
                };
                ToolTipService.SetToolTip(rect, $"{cats[i]} · {series[s].Name}: {val:0.##}");
                Canvas.SetLeft(rect, gx + s * barW);
                Canvas.SetTop(rect, plotH - bh);
                canvas.Children.Add(rect);
            }
            var lbl = new TextBlock { Text = cats[i], FontSize = 10, Opacity = 0.75, Width = groupW, TextTrimming = TextTrimming.CharacterEllipsis };
            Canvas.SetLeft(lbl, gx);
            Canvas.SetTop(lbl, plotH + 4);
            canvas.Children.Add(lbl);
        }
    }

    private static void DrawHBar(Canvas canvas, IReadOnlyList<string> cats, IReadOnlyList<Series> series, double w, double h)
    {
        var max = Math.Max(1e-9, series.SelectMany(s => s.Values).Max(v => Math.Max(0, v)));
        const double labelW = 84;
        var plotW = w - labelW - 12;
        var rowH = h / cats.Count;
        var barH = Math.Max(4, (rowH - 8) / series.Count);

        for (var i = 0; i < cats.Count; i++)
        {
            var gy = i * rowH + 4;
            var lbl = new TextBlock { Text = cats[i], FontSize = 11, Width = labelW - 6, TextTrimming = TextTrimming.CharacterEllipsis };
            Canvas.SetLeft(lbl, 0);
            Canvas.SetTop(lbl, gy);
            canvas.Children.Add(lbl);

            for (var s = 0; s < series.Count; s++)
            {
                var val = Math.Max(0, series[s].Values[i]);
                var bw = (val / max) * plotW;
                var rect = new Rectangle
                {
                    Width = Math.Max(2, bw),
                    Height = Math.Max(2, barH - 2),
                    RadiusX = 2,
                    RadiusY = 2,
                    Fill = new SolidColorBrush(Palette[s % Palette.Length])
                };
                ToolTipService.SetToolTip(rect, $"{cats[i]}: {val:0.##}");
                Canvas.SetLeft(rect, labelW);
                Canvas.SetTop(rect, gy + s * barH);
                canvas.Children.Add(rect);
            }
        }
    }

    private static void DrawLineOrArea(Canvas canvas, IReadOnlyList<string> cats, IReadOnlyList<Series> series, double w, double h, bool fillArea)
    {
        var all = series.SelectMany(s => s.Values).ToList();
        var min = Math.Min(0, all.Min());
        var max = Math.Max(min + 1e-9, all.Max());
        var plotH = h - 26;
        var stepX = cats.Count > 1 ? (w - 24) / (cats.Count - 1) : 0;

        for (var s = 0; s < series.Count; s++)
        {
            var color = Palette[s % Palette.Length];
            var pts = new PointCollection();
            for (var i = 0; i < cats.Count; i++)
            {
                var x = 12 + i * stepX;
                var norm = (series[s].Values[i] - min) / (max - min);
                var y = plotH - norm * (plotH - 10) - 4;
                pts.Add(new Point(x, y));
            }

            if (fillArea && pts.Count >= 2)
            {
                var polyPts = new PointCollection();
                foreach (var pt in pts) polyPts.Add(pt);
                polyPts.Add(new Point(pts[^1].X, plotH));
                polyPts.Add(new Point(pts[0].X, plotH));
                canvas.Children.Add(new Polygon
                {
                    Points = polyPts,
                    Fill = new SolidColorBrush(Color.FromArgb(64, color.R, color.G, color.B))
                });
            }

            canvas.Children.Add(new Polyline
            {
                Points = pts,
                Stroke = new SolidColorBrush(color),
                StrokeThickness = 2
            });
        }

        for (var i = 0; i < cats.Count; i++)
        {
            var lbl = new TextBlock { Text = cats[i], FontSize = 10, Opacity = 0.75 };
            Canvas.SetLeft(lbl, 8 + i * stepX);
            Canvas.SetTop(lbl, plotH + 4);
            canvas.Children.Add(lbl);
        }
    }

    private static void DrawDonut(Canvas canvas, IReadOnlyList<string> cats, Series series, double w, double h)
    {
        var total = series.Values.Sum(v => Math.Max(0, v));
        if (total <= 0) return;

        var cx = w / 2;
        var cy = h / 2;
        var outerR = Math.Min(w, h) / 2 - 10;
        var innerR = outerR * 0.55;
        var angle = -Math.PI / 2;

        for (var i = 0; i < series.Values.Count; i++)
        {
            var v = Math.Max(0, series.Values[i]);
            if (v <= 0) continue;
            var sweep = (v / total) * Math.PI * 2;
            if (sweep >= Math.PI * 2 - 1e-4) sweep = Math.PI * 2 - 1e-3;

            var endAngle = angle + sweep;
            var largeArc = sweep > Math.PI;

            var p1 = new Point(cx + outerR * Math.Cos(angle), cy + outerR * Math.Sin(angle));
            var p2 = new Point(cx + outerR * Math.Cos(endAngle), cy + outerR * Math.Sin(endAngle));
            var p3 = new Point(cx + innerR * Math.Cos(endAngle), cy + innerR * Math.Sin(endAngle));
            var p4 = new Point(cx + innerR * Math.Cos(angle), cy + innerR * Math.Sin(angle));

            var fig = new PathFigure { StartPoint = p1, IsClosed = true, IsFilled = true };
            fig.Segments.Add(new ArcSegment { Point = p2, Size = new Size(outerR, outerR), IsLargeArc = largeArc, SweepDirection = SweepDirection.Clockwise });
            fig.Segments.Add(new LineSegment { Point = p3 });
            fig.Segments.Add(new ArcSegment { Point = p4, Size = new Size(innerR, innerR), IsLargeArc = largeArc, SweepDirection = SweepDirection.Counterclockwise });

            var geom = new PathGeometry();
            geom.Figures.Add(fig);
            var slice = new Microsoft.UI.Xaml.Shapes.Path { Data = geom, Fill = new SolidColorBrush(Palette[i % Palette.Length]) };
            ToolTipService.SetToolTip(slice, $"{cats[i]}: {v:0.##}");
            canvas.Children.Add(slice);
            angle = endAngle;
        }
    }
}
