using Dsh.Core;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;

namespace Dsh.App;

/// <summary>Bot / 群 / 团队记忆管理对话框（查看、提问、新增、编辑、置顶、移动、遗忘、历史恢复与撤销整理）。</summary>
public static class MemoryDialog
{
    public static async Task ShowAsync(XamlRoot xamlRoot, WindowsSessionController controller, string? botId, string? roomId, string title)
    {
        var root = new StackPanel { Spacing = 10, Width = 540 };
        var statusText = new TextBlock { Text = "正在加载记忆...", Opacity = 0.78, TextWrapping = TextWrapping.Wrap };
        var listPanel = new StackPanel { Spacing = 8 };
        var askAnswerText = new TextBlock { Visibility = Visibility.Collapsed, TextWrapping = TextWrapping.Wrap, IsTextSelectionEnabled = true };
        var tidyBtn = new Button { Content = "撤销上次自动整理", Visibility = Visibility.Collapsed };
        string? latestTidyBatch = null;
        IReadOnlyList<MemoryPanel.Place> currentPlaces = [];

        async Task ReloadAsync()
        {
            var res = await controller.CallBotActionAsync("memory-view", MemoryPanel.ViewPayload(botId, roomId));
            listPanel.Children.Clear();
            if (res is DsbotApi.Result.BotError be) { statusText.Text = be.Message; return; }
            var view = res is DsbotApi.Result.Ok ok ? MemoryPanel.DecodeView(ok.Value) : new MemoryPanel.View([], 300, [], null);
            currentPlaces = view.Places;
            latestTidyBatch = view.Tidy?.Batch;
            tidyBtn.Visibility = latestTidyBatch is not null ? Visibility.Visible : Visibility.Collapsed;
            statusText.Text = view.Entries.Count == 0 ? "暂无记忆条目。" : $"共 {view.Entries.Count} 条记忆（上限每条 {view.EntryLimit} 字）";

            foreach (var entry in view.Entries)
            {
                var card = new StackPanel { Spacing = 4 };
                var tag = $"[{entry.Scope}]{(entry.Pinned ? " 📌" : "")}{(entry.Expired ? " (已过期)" : "")}";
                card.Children.Add(new TextBlock { Text = tag, FontSize = 11, Opacity = 0.72 });
                card.Children.Add(new TextBlock { Text = entry.Text, TextWrapping = TextWrapping.Wrap, IsTextSelectionEnabled = true });

                var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 6 };
                var eCopy = entry;
                var copyBtn = new Button { Content = "复制", FontSize = 11 };
                copyBtn.Click += (_, _) => MarkdownRenderer.CopyTextToClipboard(eCopy.Text);
                var pinBtn = new Button { Content = eCopy.Pinned ? "取消置顶" : "置顶", FontSize = 11 };
                pinBtn.Click += async (_, _) => { await controller.CallBotActionAsync("memory-pin", MemoryPanel.PinPayload(botId, roomId, eCopy.Id, !eCopy.Pinned)); await ReloadAsync(); };
                var forgetBtn = new Button { Content = "遗忘", FontSize = 11 };
                forgetBtn.Click += async (_, _) => { await controller.CallBotActionAsync("memory-forget", MemoryPanel.ForgetPayload(botId, roomId, eCopy.Id)); await ReloadAsync(); };

                row.Children.Add(copyBtn);
                row.Children.Add(pinBtn);
                if (currentPlaces.Count > 1)
                {
                    var moveBtn = new Button { Content = "移到团队", FontSize = 11 };
                    moveBtn.Click += async (_, _) => { await controller.CallBotActionAsync("memory-move", MemoryPanel.MovePayload(botId, roomId, eCopy.Id, "team")); await ReloadAsync(); };
                    row.Children.Add(moveBtn);
                }
                row.Children.Add(forgetBtn);
                card.Children.Add(row);

                listPanel.Children.Add(new Border
                {
                    Padding = new Thickness(8),
                    CornerRadius = new CornerRadius(6),
                    BorderBrush = (Microsoft.UI.Xaml.Media.Brush)Application.Current.Resources["CardStrokeColorDefaultBrush"],
                    BorderThickness = new Thickness(1),
                    Child = card
                });
            }
        }

        tidyBtn.Click += async (_, _) =>
        {
            if (latestTidyBatch is null) return;
            await controller.CallBotActionAsync("memory-tidy-undo", MemoryPanel.TidyUndoPayload(botId, roomId, latestTidyBatch));
            await ReloadAsync();
        };

        var askBox = new TextBox { PlaceholderText = "向记忆提问..." };
        var askBtn = new Button { Content = "提问" };
        askBtn.Click += async (_, _) =>
        {
            if (string.IsNullOrWhiteSpace(askBox.Text)) return;
            askAnswerText.Text = "正在检索记忆并回答...";
            askAnswerText.Visibility = Visibility.Visible;
            var res = await controller.CallBotActionAsync("memory-ask", MemoryPanel.AskPayload(botId, roomId, askBox.Text));
            askAnswerText.Text = res is DsbotApi.Result.Ok ok
                ? (ok.Value.AsObject?.GetString("answer") ?? ok.Value.AsObject?.GetString("text") ?? DshJson.Encode(ok.Value))
                : "记忆提问失败。";
        };

        var addBox = new TextBox { PlaceholderText = "新增一条记忆内容..." };
        var addBtn = new Button { Content = "新增记忆", Style = (Style)Application.Current.Resources["AccentButtonStyle"] };
        addBtn.Click += async (_, _) =>
        {
            var err = MemoryPanel.ValidateEntry(addBox.Text);
            if (err is not null) { statusText.Text = err; return; }
            var scope = botId is null && roomId is null ? "team" : "own";
            var res = await controller.CallBotActionAsync("memory-add", MemoryPanel.AddPayload(botId, roomId, scope, addBox.Text));
            if (res is DsbotApi.Result.Ok) { addBox.Text = ""; await ReloadAsync(); }
            else if (res is DsbotApi.Result.BotError be) statusText.Text = be.Message;
        };

        var historyBtn = new Button { Content = "查看历史与恢复" };
        var historyPanel = new StackPanel { Spacing = 4, Visibility = Visibility.Collapsed };
        historyBtn.Click += async (_, _) =>
        {
            var res = await controller.CallBotActionAsync("memory-history", MemoryPanel.HistoryPayload(botId, roomId));
            var page = res is DsbotApi.Result.Ok ok ? MemoryPanel.DecodeHistory(ok.Value) : new MemoryPanel.HistoryPage([], null);
            historyPanel.Children.Clear();
            historyPanel.Visibility = Visibility.Visible;
            foreach (var h in page.Rows)
            {
                var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 6 };
                row.Children.Add(new TextBlock { Text = $"[{h.Op}] {I18n.Clip(h.Text, 50)}", VerticalAlignment = VerticalAlignment.Center });
                var hid = h.Id;
                var restoreBtn = new Button { Content = "恢复", FontSize = 11, IsEnabled = !h.Restored };
                restoreBtn.Click += async (_, _) =>
                {
                    var r = await controller.CallBotActionAsync("memory-restore", MemoryPanel.RestorePayload(botId, roomId, hid));
                    statusText.Text = r is DsbotApi.Result.Ok ? "已恢复该条历史记录。" : (r is DsbotApi.Result.BotError be ? be.Message : "恢复失败");
                    await ReloadAsync();
                };
                row.Children.Add(restoreBtn);
                historyPanel.Children.Add(row);
            }
        };

        root.Children.Add(statusText);
        root.Children.Add(new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8, Children = { historyBtn, tidyBtn } });
        root.Children.Add(historyPanel);
        root.Children.Add(new Grid { ColumnDefinitions = { new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) }, new ColumnDefinition { Width = GridLength.Auto } }, ColumnSpacing = 6, Children = { askBox, askBtn } });
        Grid.SetColumn(askBtn, 1);
        root.Children.Add(askAnswerText);
        root.Children.Add(new Grid { ColumnDefinitions = { new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) }, new ColumnDefinition { Width = GridLength.Auto } }, ColumnSpacing = 6, Children = { addBox, addBtn } });
        Grid.SetColumn(addBtn, 1);
        root.Children.Add(listPanel);

        _ = ReloadAsync();
        var dlg = new ContentDialog { Title = $"记忆 · {title}", Content = new ScrollViewer { MaxHeight = 500, Content = root }, CloseButtonText = "关闭", XamlRoot = xamlRoot };
        await dlg.ShowWithDefaultsAsync();
    }
}
