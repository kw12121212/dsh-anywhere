using Dsh.Core;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;

namespace Dsh.App;

/// <summary>团队偏好与侧栏分组管理对话框。</summary>
public static class PrefsAppearanceDialogs
{
    public static async Task ShowTeamPrefsDialogAsync(XamlRoot xamlRoot, WindowsSessionController controller)
    {
        var snap = controller.CurrentSnapshot;
        var current = TeamPrefsRecord.Decode(snap.StateRaw);

        var themeBox = new ComboBox { Header = "团队主题配色", HorizontalAlignment = HorizontalAlignment.Stretch };
        foreach (var t in TeamPrefsRecord.KnownThemes) themeBox.Items.Add(t);
        themeBox.SelectedItem = current.Theme;

        var inkBox = new ComboBox { Header = "强调色", HorizontalAlignment = HorizontalAlignment.Stretch };
        foreach (var ink in new[] { "blue", "green", "violet", "orange", "pink", "teal" }) inkBox.Items.Add(ink);
        inkBox.SelectedItem = current.Ink;

        var compactToggle = new ToggleSwitch { Header = "紧凑消息布局", IsOn = current.CompactMessages };
        var animateToggle = new ToggleSwitch { Header = "头像动画", IsOn = current.AnimateAvatars };
        var enterToggle = new ToggleSwitch { Header = "Enter 直接发送", IsOn = current.EnterToSend };
        var memoryBox = new NumberBox { Header = "记忆容量上限", Value = current.MemoryLimit, Minimum = TeamPrefsRecord.MemoryLimitMin, Maximum = TeamPrefsRecord.MemoryLimitMax, SpinButtonPlacementMode = NumberBoxSpinButtonPlacementMode.Compact };
        var backgroundBox = new NumberBox { Header = "命令转后台（秒）", Value = current.BackgroundAfterSec, Minimum = TeamPrefsRecord.BackgroundAfterMinSec, Maximum = TeamPrefsRecord.BackgroundAfterMaxSec, SpinButtonPlacementMode = NumberBoxSpinButtonPlacementMode.Compact };
        var statusText = new TextBlock { Opacity = 0.78, TextWrapping = TextWrapping.Wrap };

        var stack = new StackPanel { Spacing = 10, Width = 420 };
        stack.Children.Add(themeBox);
        stack.Children.Add(inkBox);
        stack.Children.Add(compactToggle);
        stack.Children.Add(animateToggle);
        stack.Children.Add(enterToggle);
        stack.Children.Add(memoryBox);
        stack.Children.Add(backgroundBox);
        stack.Children.Add(statusText);

        var dlg = new ContentDialog
        {
            Title = "团队偏好",
            Content = new ScrollViewer { MaxHeight = 460, Content = stack },
            PrimaryButtonText = "保存",
            CloseButtonText = "取消",
            XamlRoot = xamlRoot
        };

        dlg.PrimaryButtonClick += async (_, args) =>
        {
            var next = current with
            {
                Theme = TeamPrefsRecord.NormalizeTheme(themeBox.SelectedItem as string),
                Ink = inkBox.SelectedItem as string ?? current.Ink,
                CompactMessages = compactToggle.IsOn,
                AnimateAvatars = animateToggle.IsOn,
                EnterToSend = enterToggle.IsOn,
                MemoryLimit = (int)memoryBox.Value,
                BackgroundAfterSec = (int)backgroundBox.Value
            };
            var payload = TeamPrefsRecord.BuildDiffPayload(current, next);
            if (payload is null)
            {
                statusText.Text = "偏好无变化，未发送请求。";
                args.Cancel = true;
                return;
            }
            var res = await controller.CallBotActionAsync("set-prefs", payload);
            if (res is DsbotApi.Result.Ok)
            {
                await controller.RefreshStateAsync();
            }
            else
            {
                statusText.Text = res is DsbotApi.Result.BotError be ? be.Message : "保存团队偏好失败。";
                args.Cancel = true;
            }
        };

        await dlg.ShowWithDefaultsAsync();
    }

    public static async Task ShowSectionsDialogAsync(XamlRoot xamlRoot, WindowsSessionController controller)
    {
        var listPanel = new StackPanel { Spacing = 6 };
        var statusText = new TextBlock { Opacity = 0.78, TextWrapping = TextWrapping.Wrap };

        void RenderList()
        {
            var snap = controller.CurrentSnapshot;
            var sections = TeamSections.Decode(snap.StateRaw);
            listPanel.Children.Clear();
            statusText.Text = sections.Count == 0 ? "暂无侧栏分组。" : $"共 {sections.Count} 个分组（按当前顺序排列）";

            for (var i = 0; i < sections.Count; i++)
            {
                var sec = sections[i];
                var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 4 };
                row.Children.Add(new TextBlock { Text = sec.Name, VerticalAlignment = VerticalAlignment.Center, Width = 130, TextTrimming = TextTrimming.CharacterEllipsis });
                var secCopy = sec;
                var idx = i;

                var upBtn = new Button { Content = "↑", FontSize = 11, IsEnabled = idx > 0 };
                upBtn.Click += async (_, _) =>
                {
                    var snap2 = controller.CurrentSnapshot;
                    var ids = TeamSections.Decode(snap2.StateRaw).Select(s => s.Id).ToList();
                    await controller.CallBotActionAsync("section-order", TeamSections.Requests.Order(TeamSections.Move(ids, idx, idx - 1)));
                    await controller.RefreshStateAsync();
                    RenderList();
                };
                var downBtn = new Button { Content = "↓", FontSize = 11, IsEnabled = idx < sections.Count - 1 };
                downBtn.Click += async (_, _) =>
                {
                    var snap2 = controller.CurrentSnapshot;
                    var ids = TeamSections.Decode(snap2.StateRaw).Select(s => s.Id).ToList();
                    await controller.CallBotActionAsync("section-order", TeamSections.Requests.Order(TeamSections.Move(ids, idx, idx + 1)));
                    await controller.RefreshStateAsync();
                    RenderList();
                };
                var renameBtn = new Button { Content = "重命名", FontSize = 11 };
                renameBtn.Click += async (_, _) =>
                {
                    var nameBox = new TextBox { Header = "新名称", Text = secCopy.Name };
                    var renameDlg = new ContentDialog { Title = $"重命名分组「{secCopy.Name}」", Content = nameBox, PrimaryButtonText = "保存", CloseButtonText = "取消", XamlRoot = xamlRoot };
                    if (await renameDlg.ShowWithDefaultsAsync() == ContentDialogResult.Primary)
                    {
                        await controller.CallBotActionAsync("section-save", TeamSections.Requests.Rename(secCopy.Id, nameBox.Text));
                        await controller.RefreshStateAsync();
                        RenderList();
                    }
                };
                var delBtn = new Button { Content = "删除", FontSize = 11 };
                delBtn.Click += async (_, _) =>
                {
                    var confirm = new ContentDialog
                    {
                        Title = $"删除分组「{secCopy.Name}」？",
                        Content = "分组内条目将回到未分组，分组本身不可恢复。",
                        PrimaryButtonText = "确认删除",
                        CloseButtonText = "取消",
                        DefaultButton = ContentDialogButton.Close,
                        XamlRoot = xamlRoot
                    };
                    if (await confirm.ShowWithDefaultsAsync() == ContentDialogResult.Primary)
                    {
                        await controller.CallBotActionAsync("section-delete", TeamSections.Requests.Delete(secCopy.Id));
                        await controller.RefreshStateAsync();
                        RenderList();
                    }
                };

                row.Children.Add(upBtn);
                row.Children.Add(downBtn);
                row.Children.Add(renameBtn);
                row.Children.Add(delBtn);
                listPanel.Children.Add(row);
            }
        }

        var newNameBox = new TextBox { PlaceholderText = "新分组名称" };
        var createBtn = new Button { Content = "新建分组", Style = (Style)Application.Current.Resources["AccentButtonStyle"] };
        createBtn.Click += async (_, _) =>
        {
            var snap = controller.CurrentSnapshot;
            var problem = TeamSections.NameProblem(TeamSections.Decode(snap.StateRaw), newNameBox.Text);
            if (problem is not null) { statusText.Text = problem; return; }
            var res = await controller.CallBotActionAsync("section-save", TeamSections.Requests.Create(newNameBox.Text));
            if (res is DsbotApi.Result.Ok) { newNameBox.Text = ""; await controller.RefreshStateAsync(); RenderList(); }
            else if (res is DsbotApi.Result.BotError be) statusText.Text = be.Message;
        };

        var root = new StackPanel { Spacing = 10, Width = 420 };
        root.Children.Add(statusText);
        root.Children.Add(listPanel);
        root.Children.Add(newNameBox);
        root.Children.Add(createBtn);

        RenderList();
        var dlg = new ContentDialog { Title = "侧栏分组管理", Content = new ScrollViewer { MaxHeight = 440, Content = root }, CloseButtonText = "关闭", XamlRoot = xamlRoot };
        await dlg.ShowWithDefaultsAsync();
    }
}
