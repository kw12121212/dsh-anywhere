using Dsh.Core;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;

namespace Dsh.App;

/// <summary>
/// 统一空状态 / 未连接 / 加载失败 / 无待处理模板（windows-fluent-shell）：
/// 居中图标 + 标题 + 说明文字 + 可选主/次操作按钮。
/// </summary>
internal static class EmptyStateView
{
    public static UIElement Build(
        string glyph,
        string title,
        string description,
        string? primaryActionText = null,
        Action? onPrimaryAction = null,
        string? secondaryActionText = null,
        Action? onSecondaryAction = null)
    {
        var panel = new StackPanel
        {
            HorizontalAlignment = HorizontalAlignment.Center,
            VerticalAlignment = VerticalAlignment.Center,
            MaxWidth = 440,
            Padding = new Thickness(DesignTokens.Spacing.Xl),
            Spacing = DesignTokens.Spacing.Md
        };

        panel.Children.Add(new FontIcon
        {
            Glyph = glyph,
            FontSize = 36,
            HorizontalAlignment = HorizontalAlignment.Center,
            Foreground = ThemeColorHelper.ThemeBrush("TextFillColorSecondaryBrush")
        });

        panel.Children.Add(new TextBlock
        {
            Text = title,
            Style = (Style)Application.Current.Resources["SubtitleTextBlockStyle"],
            HorizontalAlignment = HorizontalAlignment.Center,
            TextAlignment = TextAlignment.Center,
            TextWrapping = TextWrapping.Wrap
        });

        if (!string.IsNullOrWhiteSpace(description))
        {
            panel.Children.Add(new TextBlock
            {
                Text = description,
                Foreground = ThemeColorHelper.ThemeBrush("TextFillColorSecondaryBrush"),
                HorizontalAlignment = HorizontalAlignment.Center,
                TextAlignment = TextAlignment.Center,
                TextWrapping = TextWrapping.Wrap
            });
        }

        if (!string.IsNullOrWhiteSpace(primaryActionText) || !string.IsNullOrWhiteSpace(secondaryActionText))
        {
            var actions = new StackPanel
            {
                Orientation = Orientation.Horizontal,
                HorizontalAlignment = HorizontalAlignment.Center,
                Spacing = DesignTokens.Spacing.Sm,
                Margin = new Thickness(0, DesignTokens.Spacing.Xs, 0, 0)
            };
            if (!string.IsNullOrWhiteSpace(primaryActionText) && onPrimaryAction is not null)
            {
                var primary = new Button
                {
                    Content = primaryActionText,
                    Style = (Style)Application.Current.Resources["AccentButtonStyle"]
                };
                primary.Click += (_, _) => onPrimaryAction();
                actions.Children.Add(primary);
            }
            if (!string.IsNullOrWhiteSpace(secondaryActionText) && onSecondaryAction is not null)
            {
                var secondary = new Button { Content = secondaryActionText };
                secondary.Click += (_, _) => onSecondaryAction();
                actions.Children.Add(secondary);
            }
            panel.Children.Add(actions);
        }

        return panel;
    }
}
