using Dsh.Core;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;

namespace Dsh.App;

/// <summary>设置页 IM 接入、定时日程与用量（原生矢量图表）对话框。</summary>
public static class ImSchedulesUsageDialogs
{
    public static async Task ShowImDialogAsync(XamlRoot xamlRoot, WindowsSessionController controller)
    {
        var panel = new StackPanel { Spacing = 10, Width = 500 };
        var listPanel = new StackPanel { Spacing = 8 };
        var statusText = new TextBlock { Text = "", Opacity = 0.78, TextWrapping = TextWrapping.Wrap };

        void RenderList()
        {
            listPanel.Children.Clear();
            var conns = ImBridges.DecodeConnections(controller.CurrentSnapshot.StateRaw);
            if (conns.Count == 0)
            {
                listPanel.Children.Add(new TextBlock { Text = "尚未配置 IM 通道。", Opacity = 0.72 });
                return;
            }
            foreach (var c in conns)
            {
                var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 6 };
                row.Children.Add(new TextBlock { Text = $"{c.Name} [{c.Platform}] · {c.Status}", VerticalAlignment = VerticalAlignment.Center });
                var cid = c.Id;
                var retryBtn = new Button { Content = "重试", FontSize = 11 };
                retryBtn.Click += async (_, _) => { await controller.CallBotActionAsync("im-retry", ImBridges.IdPayload(cid)); await controller.RefreshStateAsync(); RenderList(); };
                var pairBtn = new Button { Content = c.Paired ? "解除配对" : "配对", FontSize = 11 };
                var paired = c.Paired;
                pairBtn.Click += async (_, _) => { await controller.CallBotActionAsync(paired ? "im-unpair" : "im-pair", ImBridges.IdPayload(cid)); await controller.RefreshStateAsync(); RenderList(); };
                var delBtn = new Button { Content = "删除", FontSize = 11 };
                delBtn.Click += async (_, _) => { await controller.CallBotActionAsync("im-remove", ImBridges.IdPayload(cid)); await controller.RefreshStateAsync(); RenderList(); };
                row.Children.Add(retryBtn);
                row.Children.Add(pairBtn);
                row.Children.Add(delBtn);
                listPanel.Children.Add(row);
            }
        }

        var platformBox = new ComboBox { Header = "平台", HorizontalAlignment = HorizontalAlignment.Stretch };
        foreach (var p in new[] { "feishu", "dingtalk", "wecom", "telegram", "slack", "discord" }) platformBox.Items.Add(p);
        platformBox.SelectedIndex = 0;
        var nameBox = new TextBox { PlaceholderText = "通道显示名称" };
        var tokenBox = new PasswordBox { PlaceholderText = "机器人 Token / App Secret（不回显、不进日志）" };
        var addBtn = new Button { Content = "添加 IM 通道", Style = (Style)Application.Current.Resources["AccentButtonStyle"] };
        addBtn.Click += async (_, _) =>
        {
            if (string.IsNullOrWhiteSpace(nameBox.Text)) { statusText.Text = "请输入通道名称。"; return; }
            var platform = platformBox.SelectedItem as string ?? "feishu";
            var res = await controller.CallBotActionAsync("im-add", ImBridges.AddPayload(platform, nameBox.Text, new Dictionary<string, string> { ["token"] = tokenBox.Password }));
            tokenBox.Password = "";
            if (res is DsbotApi.Result.Ok)
            {
                nameBox.Text = "";
                statusText.Text = "已添加 IM 通道。";
                await controller.RefreshStateAsync();
                RenderList();
            }
            else if (res is DsbotApi.Result.BotError be) statusText.Text = $"添加失败：{be.Message}";
        };

        var loginBtn = new Button { Content = "扫码 / 链接登录" };
        loginBtn.Click += async (_, _) =>
        {
            var platform = platformBox.SelectedItem as string ?? "feishu";
            var res = await controller.CallBotActionAsync("im-login-start", ImBridges.LoginStartPayload(platform));
            if (res is DsbotApi.Result.Ok ok && ok.Value.AsObject?.GetNonEmptyString("url") is { } url)
            {
                MarkdownRenderer.CopyTextToClipboard(url);
                statusText.Text = $"已复制登录验证链接到剪贴板：{url}";
            }
            else statusText.Text = "当前平台无需扫码登录或暂不支持。";
        };

        RenderList();
        panel.Children.Add(listPanel);
        panel.Children.Add(platformBox);
        panel.Children.Add(nameBox);
        panel.Children.Add(tokenBox);
        panel.Children.Add(new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8, Children = { addBtn, loginBtn } });
        panel.Children.Add(statusText);

        var dlg = new ContentDialog { Title = "IM 接入", Content = new ScrollViewer { MaxHeight = 460, Content = panel }, CloseButtonText = "关闭", XamlRoot = xamlRoot };
        await dlg.ShowWithDefaultsAsync();
    }

    public static async Task ShowSchedulesDialogAsync(XamlRoot xamlRoot, WindowsSessionController controller)
    {
        var panel = new StackPanel { Spacing = 10, Width = 500 };
        var listPanel = new StackPanel { Spacing = 8 };
        var statusText = new TextBlock { Text = "正在加载日程...", Opacity = 0.78, TextWrapping = TextWrapping.Wrap };

        async Task ReloadAsync()
        {
            var res = await controller.CallBotActionAsync("schedules", "{}");
            var view = res is DsbotApi.Result.Ok ok ? Schedules.Decode(ok.Value) : new Schedules.View(false, false, []);
            listPanel.Children.Clear();
            statusText.Text = view.Tasks.Count == 0 ? "暂无定时日程。" : $"共 {view.Tasks.Count} 条日程";
            foreach (var t in view.Tasks)
            {
                var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 6 };
                row.Children.Add(new TextBlock { Text = $"{t.Title} · {t.TimingSummary} · {(t.Paused ? "已暂停" : "运行中")}", VerticalAlignment = VerticalAlignment.Center });
                var tid = t.Id;
                var isPaused = t.Paused;
                if (view.CanPause)
                {
                    var pauseBtn = new Button { Content = isPaused ? "恢复" : "暂停", FontSize = 11 };
                    pauseBtn.Click += async (_, _) => { await controller.CallBotActionAsync("schedule-pause", Schedules.PausePayload(tid, !isPaused)); await ReloadAsync(); };
                    row.Children.Add(pauseBtn);
                }
                var delBtn = new Button { Content = "删除", FontSize = 11 };
                delBtn.Click += async (_, _) => { await controller.CallBotActionAsync("schedule-delete", Schedules.DeletePayload(tid)); await ReloadAsync(); };
                row.Children.Add(delBtn);
                listPanel.Children.Add(row);
            }
        }

        var titleBox = new TextBox { PlaceholderText = "日程标题" };
        var promptBox = new TextBox { PlaceholderText = "到点发送给 Bot 的提示词" };
        var kindBox = new ComboBox { Header = "频率", HorizontalAlignment = HorizontalAlignment.Stretch };
        foreach (var k in new[] { "daily", "every", "cron", "at" }) kindBox.Items.Add(k);
        kindBox.SelectedIndex = 0;
        var specBox = new TextBox { PlaceholderText = "时间/间隔（daily 如 09:00，every 填分钟，cron 填 5 段）", Text = "09:00" };
        var createBtn = new Button { Content = "新建日程", Style = (Style)Application.Current.Resources["AccentButtonStyle"] };
        createBtn.Click += async (_, _) =>
        {
            var kind = kindBox.SelectedItem as string ?? "daily";
            var err = Schedules.ValidateCreate(titleBox.Text, promptBox.Text, kind, specBox.Text);
            if (err is not null) { statusText.Text = err; return; }
            var res = await controller.CallBotActionAsync("schedule-create", Schedules.CreatePayload(titleBox.Text, promptBox.Text, kind, specBox.Text));
            if (res is DsbotApi.Result.Ok) { titleBox.Text = ""; promptBox.Text = ""; await ReloadAsync(); }
            else if (res is DsbotApi.Result.BotError be) statusText.Text = be.Message;
        };

        panel.Children.Add(statusText);
        panel.Children.Add(listPanel);
        panel.Children.Add(titleBox);
        panel.Children.Add(promptBox);
        panel.Children.Add(kindBox);
        panel.Children.Add(specBox);
        panel.Children.Add(createBtn);

        _ = ReloadAsync();
        var dlg = new ContentDialog { Title = "定时日程", Content = new ScrollViewer { MaxHeight = 480, Content = panel }, CloseButtonText = "关闭", XamlRoot = xamlRoot };
        await dlg.ShowWithDefaultsAsync();
    }

    public static async Task ShowUsageDialogAsync(XamlRoot xamlRoot, WindowsSessionController controller)
    {
        var panel = new StackPanel { Spacing = 10, Width = 540 };
        var statusText = new TextBlock { Text = "正在读取用量数据...", Opacity = 0.78 };
        var chartHost = new StackPanel { Spacing = 12 };

        async Task LoadUsageAsync()
        {
            var res = await controller.CallBotActionAsync("usage", UsageAnalytics.UsagePayload(TimeZoneInfo.Local.Id));
            var view = res is DsbotApi.Result.Ok ok ? UsageAnalytics.DecodeView(ok.Value) : null;
            chartHost.Children.Clear();
            if (view is null || view.Rows.Count == 0)
            {
                statusText.Text = "暂无用量记录。";
                return;
            }
            var totalTokens = view.Rows.Sum(r => r.TotalTokens);
            var totalCalls = view.Rows.Sum(r => r.Calls);
            statusText.Text = $"总计：{BotStatsText.Count(totalTokens)} tokens · {totalCalls} 次调用";

            var byBot = UsageAnalytics.RankByOwner(view, topN: 6);
            if (byBot.Count > 0)
            {
                chartHost.Children.Add(new TextBlock { Text = "按 Bot 用量排行（Token）", FontWeight = Microsoft.UI.Text.FontWeights.SemiBold });
                chartHost.Children.Add(NativeChartControl.Build("hbar", byBot.Select(x => x.Label).ToList(), new[] { new NativeChartControl.Series("Tokens", byBot.Select(x => (double)x.TotalTokens).ToList()) }));
            }

            var byModel = UsageAnalytics.RankByModel(view, topN: 6);
            if (byModel.Count > 0)
            {
                chartHost.Children.Add(new TextBlock { Text = "按模型用量分布（Token）", FontWeight = Microsoft.UI.Text.FontWeights.SemiBold });
                chartHost.Children.Add(NativeChartControl.Build("donut", byModel.Select(x => x.Label).ToList(), new[] { new NativeChartControl.Series("Tokens", byModel.Select(x => (double)x.TotalTokens).ToList()) }));
            }
        }

        panel.Children.Add(statusText);
        panel.Children.Add(chartHost);
        _ = LoadUsageAsync();

        var dlg = new ContentDialog { Title = "用量统计", Content = new ScrollViewer { MaxHeight = 500, Content = panel }, CloseButtonText = "关闭", XamlRoot = xamlRoot };
        await dlg.ShowWithDefaultsAsync();
    }
}
