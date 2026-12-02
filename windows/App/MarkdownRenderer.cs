using Dsh.Core;
using Microsoft.UI;
using Microsoft.UI.Text;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Documents;
using Microsoft.UI.Xaml.Media;
using Windows.ApplicationModel.DataTransfer;
using Windows.System;
using Windows.UI.Text;

namespace Dsh.App;

/// <summary>
/// 原生 WinUI 3 Markdown 渲染器（基于 Dsh.Core.MarkdownParse，零 WebView）：
/// 文字可选可复制、等宽代码块带复制按钮、横向可滚表格带 TSV 复制、外链调默认浏览器 Launcher、服务器文件链接经回调打开。
/// </summary>
public static class MarkdownRenderer
{
    public static UIElement Build(string markdown, Action<string>? onServerFileLink = null)
    {
        var stack = new StackPanel { Spacing = 6 };
        var blocks = MarkdownParse.ParseBlocks(markdown);
        foreach (var block in blocks)
        {
            switch (block)
            {
                case MarkdownParse.MdBlock.Heading h:
                    stack.Children.Add(BuildRichText(h.Parts, h.Level switch { 1 => 20, 2 => 17, _ => 15 }, bold: true, onServerFileLink));
                    break;
                case MarkdownParse.MdBlock.Paragraph p:
                    stack.Children.Add(BuildRichText(p.Parts, 14, bold: false, onServerFileLink));
                    break;
                case MarkdownParse.MdBlock.Bullet b:
                    stack.Children.Add(BuildPrefixedLine("• ", b.Parts, onServerFileLink));
                    break;
                case MarkdownParse.MdBlock.Ordered o:
                    stack.Children.Add(BuildPrefixedLine($"{o.Index}. ", o.Parts, onServerFileLink));
                    break;
                case MarkdownParse.MdBlock.Task t:
                    stack.Children.Add(BuildPrefixedLine(t.Checked ? "☑ " : "☐ ", t.Parts, onServerFileLink));
                    break;
                case MarkdownParse.MdBlock.Code c:
                    stack.Children.Add(BuildCodeBlock(c.Text));
                    break;
                case MarkdownParse.MdBlock.Table tb:
                    stack.Children.Add(BuildTableBlock(tb.Header, tb.Rows, onServerFileLink));
                    break;
                case MarkdownParse.MdBlock.Image img:
                    stack.Children.Add(new TextBlock
                    {
                        Text = $"[图片：{(string.IsNullOrWhiteSpace(img.Alt) ? img.Src : img.Alt)}]",
                        Opacity = 0.78,
                        IsTextSelectionEnabled = true,
                        TextWrapping = TextWrapping.Wrap
                    });
                    break;
            }
        }
        return stack;
    }

    private static UIElement BuildPrefixedLine(string prefix, IReadOnlyList<MarkdownParse.InlinePart> parts, Action<string>? onServerFileLink)
    {
        var rtb = new RichTextBlock { IsTextSelectionEnabled = true, TextWrapping = TextWrapping.Wrap, FontSize = 14 };
        var para = new Paragraph();
        para.Inlines.Add(new Run { Text = prefix });
        AppendInlines(para.Inlines, parts, onServerFileLink);
        rtb.Blocks.Add(para);
        return rtb;
    }

    private static RichTextBlock BuildRichText(
        IReadOnlyList<MarkdownParse.InlinePart> parts,
        double fontSize,
        bool bold,
        Action<string>? onServerFileLink)
    {
        var rtb = new RichTextBlock
        {
            IsTextSelectionEnabled = true,
            TextWrapping = TextWrapping.Wrap,
            FontSize = fontSize,
            FontWeight = bold ? FontWeights.SemiBold : FontWeights.Normal
        };
        var para = new Paragraph();
        AppendInlines(para.Inlines, parts, onServerFileLink);
        rtb.Blocks.Add(para);
        return rtb;
    }

    private static void AppendInlines(
        InlineCollection target,
        IReadOnlyList<MarkdownParse.InlinePart> parts,
        Action<string>? onServerFileLink)
    {
        foreach (var part in parts)
        {
            switch (part.Kind)
            {
                case MarkdownParse.InlineKind.Plain:
                    target.Add(new Run { Text = part.Text });
                    break;
                case MarkdownParse.InlineKind.Bold:
                    target.Add(new Run { Text = part.Text, FontWeight = FontWeights.SemiBold });
                    break;
                case MarkdownParse.InlineKind.Italic:
                    target.Add(new Run { Text = part.Text, FontStyle = FontStyle.Italic });
                    break;
                case MarkdownParse.InlineKind.Code:
                    target.Add(new Run
                    {
                        Text = part.Text,
                        FontFamily = new FontFamily("Cascadia Mono, Consolas, Courier New")
                    });
                    break;
                case MarkdownParse.InlineKind.Link:
                    var url = part.Url ?? "";
                    var link = new Hyperlink();
                    link.Inlines.Add(new Run { Text = part.Text });
                    link.Click += (_, _) => HandleLinkClick(url, onServerFileLink);
                    target.Add(link);
                    break;
            }
        }
    }

    private static void HandleLinkClick(string url, Action<string>? onServerFileLink)
    {
        if (url.StartsWith("http://", StringComparison.OrdinalIgnoreCase) ||
            url.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
        {
            if (Uri.TryCreate(url, UriKind.Absolute, out var uri))
            {
                _ = Launcher.LaunchUriAsync(uri);
            }
            return;
        }
        onServerFileLink?.Invoke(url);
    }

    private static UIElement BuildCodeBlock(string code)
    {
        var header = new Grid { ColumnDefinitions = { new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) }, new ColumnDefinition { Width = GridLength.Auto } } };
        header.Children.Add(new TextBlock { Text = I18n.Tr("代码", "Code"), FontSize = 11, Opacity = 0.7, VerticalAlignment = VerticalAlignment.Center });
        var copyBtn = new Button
        {
            Content = I18n.Tr("复制代码", "Copy code"),
            FontSize = 11,
            Padding = new Thickness(8, 2, 8, 2),
            Opacity = 0 // 默认隐藏，悬停或键盘聚焦时显示
        };
        copyBtn.Click += (_, _) =>
        {
            CopyTextToClipboard(code);
            copyBtn.Content = I18n.Tr("已复制", "Copied");
        };
        copyBtn.GotFocus += (_, _) => copyBtn.Opacity = 1;
        copyBtn.LostFocus += (_, _) => copyBtn.Opacity = 0;
        Grid.SetColumn(copyBtn, 1);
        header.Children.Add(copyBtn);

        var codeBlock = new TextBlock
        {
            Text = code,
            FontFamily = new FontFamily("Cascadia Mono, Consolas, Courier New"),
            FontSize = 12.5,
            IsTextSelectionEnabled = true,
            TextWrapping = TextWrapping.NoWrap
        };
        var scroller = new ScrollViewer
        {
            HorizontalScrollBarVisibility = ScrollBarVisibility.Auto,
            VerticalScrollBarVisibility = ScrollBarVisibility.Disabled,
            Content = codeBlock
        };

        var panel = new StackPanel { Spacing = 6 };
        panel.Children.Add(header);
        panel.Children.Add(scroller);

        var border = new Border
        {
            Padding = new Thickness(10),
            CornerRadius = new CornerRadius(DesignTokens.Radius.Md),
            Background = ThemeColorHelper.ThemeBrush("DshCodeBlockBgBrush"),
            BorderBrush = ThemeColorHelper.ThemeBrush("DshCodeBlockBorderBrush"),
            BorderThickness = new Thickness(1),
            Child = panel
        };
        border.PointerEntered += (_, _) => copyBtn.Opacity = 1;
        border.PointerExited += (_, _) =>
        {
            if (copyBtn.FocusState == FocusState.Unfocused) copyBtn.Opacity = 0;
        };
        return border;
    }

    private static UIElement BuildTableBlock(
        IReadOnlyList<IReadOnlyList<MarkdownParse.InlinePart>> header,
        IReadOnlyList<IReadOnlyList<IReadOnlyList<MarkdownParse.InlinePart>>> rows,
        Action<string>? onServerFileLink)
    {
        var colCount = Math.Max(header.Count, rows.Count > 0 ? rows.Max(r => r.Count) : 0);
        if (colCount == 0) return new TextBlock { Text = "" };

        var grid = new Grid { ColumnSpacing = 12, RowSpacing = 6, Padding = new Thickness(8) };
        for (var c = 0; c < colCount; c++) grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        grid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        for (var r = 0; r < rows.Count; r++) grid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });

        for (var c = 0; c < header.Count; c++)
        {
            var cell = BuildRichText(header[c], 13, bold: true, onServerFileLink);
            Grid.SetRow(cell, 0);
            Grid.SetColumn(cell, c);
            grid.Children.Add(cell);
        }

        for (var r = 0; r < rows.Count; r++)
        {
            for (var c = 0; c < rows[r].Count; c++)
            {
                var cell = BuildRichText(rows[r][c], 13, bold: false, onServerFileLink);
                Grid.SetRow(cell, r + 1);
                Grid.SetColumn(cell, c);
                grid.Children.Add(cell);
            }
        }

        var copyBtn = new Button { Content = "复制表格 (TSV)", FontSize = 11, Padding = new Thickness(8, 2, 8, 2), HorizontalAlignment = HorizontalAlignment.Right };
        copyBtn.Click += (_, _) =>
        {
            CopyTextToClipboard(MarkdownParse.Tsv(header, rows));
            copyBtn.Content = "已复制";
        };

        var outer = new StackPanel { Spacing = 4 };
        outer.Children.Add(copyBtn);
        outer.Children.Add(new ScrollViewer
        {
            HorizontalScrollBarVisibility = ScrollBarVisibility.Auto,
            VerticalScrollBarVisibility = ScrollBarVisibility.Disabled,
            Content = grid
        });
        return new Border
        {
            Padding = new Thickness(8),
            CornerRadius = new CornerRadius(DesignTokens.Radius.Md),
            BorderBrush = ThemeColorHelper.ThemeBrush("DshCodeBlockBorderBrush"),
            BorderThickness = new Thickness(1),
            Child = outer
        };
    }

    public static void CopyTextToClipboard(string text)
    {
        try
        {
            var pkg = new DataPackage();
            pkg.SetText(text);
            Clipboard.SetContent(pkg);
        }
        catch
        {
            // 剪贴板占用时静默忽略，不崩溃
        }
    }
}
