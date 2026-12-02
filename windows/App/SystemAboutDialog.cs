using Dsh.Core;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Windows.System;

namespace Dsh.App;

/// <summary>「关于 DS Bot」对话框：远端版本与基准、DS-Bot/dsh 更新、repo-stars 与诊断日志。</summary>
public static class SystemAboutDialog
{
    public static async Task ShowAsync(XamlRoot xamlRoot, WindowsSessionController controller)
    {
        var statusText = new TextBlock { Opacity = 0.78, TextWrapping = TextWrapping.Wrap };
        var factsText = new TextBlock { TextWrapping = TextWrapping.Wrap, IsTextSelectionEnabled = true };
        var botRowBtn = new Button { Content = "检查更新", IsEnabled = false };
        var dshRowBtn = new Button { Content = "检查更新", IsEnabled = false, Visibility = Visibility.Collapsed };
        var starsText = new TextBlock { Opacity = 0.8 };
        var logHost = new StackPanel { Spacing = 6, Visibility = Visibility.Collapsed };
        var logText = new TextBlock { TextWrapping = TextWrapping.Wrap, IsTextSelectionEnabled = true, FontFamily = new Microsoft.UI.Xaml.Media.FontFamily("Cascadia Mono, Consolas") };

        async Task ReloadFactsAsync()
        {
            statusText.Text = "正在读取远端版本...";
            var res = await controller.CallBotActionAsync("update-check", DsbotSystemPage.UpdateCheckPayload());
            if (res is not DsbotApi.Result.Ok ok || ok.Value.AsObject is not { } value)
            {
                statusText.Text = "读取远端版本失败。";
                return;
            }
            var remote = DsbotVersions.FromUpdateCheck(value);
            var facts = DsbotSystemPage.BuildFacts(controller.CurrentSnapshot.StateRaw, remote);
            var botBaseline = facts.BotBaseline switch
            {
                DsbotSystemPage.BaselineState.Matched => I18n.Tr("与基准一致", "matches baseline"),
                DsbotSystemPage.BaselineState.Mismatched => I18n.Tr("与基准不一致", "differs from baseline"),
                _ => I18n.Tr("未知", "unknown")
            };
            var dshBaseline = facts.DshBaseline switch
            {
                DsbotSystemPage.BaselineState.Matched => I18n.Tr("与基准一致", "matches baseline"),
                DsbotSystemPage.BaselineState.Mismatched => I18n.Tr("与基准不一致", "differs from baseline"),
                _ => I18n.Tr("未知", "unknown")
            };
            factsText.Text =
                $"DS-Bot：{facts.BotVersion ?? "?"}（{botBaseline}，基准 {DsbotVersions.BaselineDsBot}）\n" +
                $"dsh：{facts.DshVersion ?? "?"}（{dshBaseline}，基准 {DsbotVersions.BaselineDsh}）" +
                (facts.ReadOnlyReason is not null ? $"\n只读宿主：{facts.ReadOnlyReason}" : "");
            statusText.Text = "";

            var view = DsbotSystemPage.DecodeUpdate(value, value.GetObject("dsh"));
            var row = DsbotSystemPage.UpdateRowFor(view.Bot, facts.BotBaseline);
            botRowBtn.Content = row.ButtonLabel;
            botRowBtn.IsEnabled = row.Button is DsbotSystemPage.ButtonState.Check or DsbotSystemPage.ButtonState.Install or DsbotSystemPage.ButtonState.Retry;
            botRowBtn.CommandParameter = row.Button;
        }

        botRowBtn.Click += async (_, _) =>
        {
            if (botRowBtn.CommandParameter is DsbotSystemPage.ButtonState.Install)
            {
                var confirm = new ContentDialog
                {
                    Title = "安装 DS-Bot 更新？",
                    Content = "安装过程中服务可能重启，当前会话可能失效，需要重新认证。确定继续？",
                    PrimaryButtonText = "确认安装",
                    CloseButtonText = "取消",
                    DefaultButton = ContentDialogButton.Close,
                    XamlRoot = xamlRoot
                };
                if (await confirm.ShowWithDefaultsAsync() != ContentDialogResult.Primary) return;
                await controller.CallBotActionAsync("update-install", DsbotSystemPage.UpdateInstallPayload());
                statusText.Text = "更新安装已发起，服务可能重启；完成后可重新检查版本。";
                await controller.RefreshStateAsync();
            }
            else
            {
                await controller.CallBotActionAsync("update-check", DsbotSystemPage.UpdateCheckPayload());
                await ReloadFactsAsync();
            }
        };

        var starsBtn = new Button { Content = "查看仓库与星数" };
        starsBtn.Click += async (_, _) =>
        {
            var res = await controller.CallBotActionAsync("repo-stars", DsbotSystemPage.RepoStarsPayload());
            long stars = 0;
            string? repoUrl = null;
            if (res is DsbotApi.Result.Ok ok && ok.Value.AsObject is { } sv)
            {
                stars = sv.GetLong("stars") ?? sv.GetLong("value") ?? 0;
                repoUrl = sv.GetNonEmptyString("url") ?? sv.GetNonEmptyString("repoUrl");
            }
            starsText.Text = stars > 0 ? $"⭐ {DsbotSystemPage.CompactStars(stars)}" : "暂无星数数据";
            if (repoUrl is not null && Uri.TryCreate(repoUrl, UriKind.Absolute, out var uri))
            {
                _ = Launcher.LaunchUriAsync(uri);
            }
        };

        var loadLogBtn = new Button { Content = "查看诊断日志" };
        loadLogBtn.Click += async (_, _) =>
        {
            logHost.Visibility = Visibility.Visible;
            var res = await controller.CallBotActionAsync("diagnostics-log", DsbotSystemPage.DiagnosticsLogPayload());
            var entries = res is DsbotApi.Result.Ok ok ? DsbotSystemPage.DecodeDiagLog(ok.Value) : [];
            logText.Text = entries.Count == 0
                ? "暂无诊断日志。"
                : string.Join("\n", entries.Select(e => $"[{e.Level}] {e.Source}: {e.Text}"));
        };
        var copyLogBtn = new Button { Content = "复制日志" };
        copyLogBtn.Click += (_, _) => MarkdownRenderer.CopyTextToClipboard(logText.Text);
        var clearLogBtn = new Button { Content = "清理日志" };
        clearLogBtn.Click += async (_, _) =>
        {
            var confirm = new ContentDialog
            {
                Title = "清理 DS-Bot 诊断日志？",
                Content = "清理后远端日志不可恢复。",
                PrimaryButtonText = "确认清理",
                CloseButtonText = "取消",
                DefaultButton = ContentDialogButton.Close,
                XamlRoot = xamlRoot
            };
            if (await confirm.ShowWithDefaultsAsync() != ContentDialogResult.Primary) return;
            await controller.CallBotActionAsync("diagnostics-clear", DsbotSystemPage.DiagnosticsClearPayload());
            logText.Text = "诊断日志已清理。";
        };

        var root = new StackPanel { Spacing = 10, Width = 500 };
        root.Children.Add(factsText);
        root.Children.Add(botRowBtn);
        root.Children.Add(new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8, Children = { starsBtn, starsText } });
        root.Children.Add(new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8, Children = { loadLogBtn, copyLogBtn, clearLogBtn } });
        root.Children.Add(logHost);
        logHost.Children.Add(logText);
        root.Children.Add(statusText);

        _ = ReloadFactsAsync();
        var dlg = new ContentDialog { Title = "关于 DS Bot", Content = new ScrollViewer { MaxHeight = 480, Content = root }, CloseButtonText = "关闭", XamlRoot = xamlRoot };
        await dlg.ShowWithDefaultsAsync();
    }
}
