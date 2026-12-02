using Dsh.Core;
using Microsoft.UI.Xaml.Controls;

namespace Dsh.App;

/// <summary>
/// 全仓 ContentDialog 默认键统一封装（windows-commands-a11y）：
/// 确保所有对话框均设置 CloseButtonText（Esc 取消）与合理的 DefaultButton
/// （未显式指定时：有 PrimaryButtonText 则为 Primary、Enter 确认；纯展示窗则为 Close）。
/// </summary>
internal static class DialogHelper
{
    public static void ApplyDefaultButtons(ContentDialog dialog)
    {
        if (string.IsNullOrWhiteSpace(dialog.CloseButtonText))
        {
            dialog.CloseButtonText = I18n.Tr("关闭", "Close");
        }
        if (dialog.DefaultButton == ContentDialogButton.None)
        {
            dialog.DefaultButton = string.IsNullOrWhiteSpace(dialog.PrimaryButtonText)
                ? ContentDialogButton.Close
                : ContentDialogButton.Primary;
        }
    }

    public static async Task<ContentDialogResult> ShowWithDefaultsAsync(this ContentDialog dialog)
    {
        ApplyDefaultButtons(dialog);
        return await dialog.ShowAsync();
    }
}
