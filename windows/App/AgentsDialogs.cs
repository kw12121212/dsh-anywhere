using Dsh.Core;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;

namespace Dsh.App;

/// <summary>
/// 成员 Agent、DSH Agent 对话与设置页本地 Agent 管理对话框。
/// </summary>
public static class AgentsDialogs
{
    public static async Task ShowTeamAgentsDialogAsync(XamlRoot xamlRoot, WindowsSessionController controller, string? botId)
    {
        var snap = controller.CurrentSnapshot;
        var agents = DshAgents.Agents(snap.StateRaw);
        var panel = new StackPanel { Spacing = 10, Width = 480 };

        if (DshAgents.CanAdd(snap.Capabilities ?? Capabilities.Legacy, snap.StateRaw))
        {
            var addBtn = new Button { Content = "+ 添加 DSH Agent", Style = (Style)Application.Current.Resources["AccentButtonStyle"] };
            addBtn.Click += async (_, _) =>
            {
                await controller.CallBotActionAsync("agent-add", DshAgents.AgentAddPayload(botId));
                await controller.RefreshStateAsync();
            };
            panel.Children.Add(addBtn);
        }

        if (agents.Count == 0)
        {
            panel.Children.Add(new TextBlock { Text = "当前团队暂无 DSH / 成员 Agent。", Opacity = 0.72 });
        }
        else
        {
            foreach (var ag in agents)
            {
                var running = DshAgents.Running(snap.StateRaw, ag.Id);
                var card = new StackPanel { Spacing = 6 };
                card.Children.Add(new TextBlock { Text = $"{ag.Name}（{(running ? "工作中" : "空闲")} · {ag.Sessions.Count} 个会话）", FontWeight = Microsoft.UI.Text.FontWeights.SemiBold });

                var chatInput = new TextBox { PlaceholderText = "向此 Agent 发送消息..." };
                var actions = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 6 };
                var agCopy = ag;

                var sendBtn = new Button { Content = "发送", FontSize = 12 };
                sendBtn.Click += async (_, _) =>
                {
                    var text = chatInput.Text.Trim();
                    if (text.Length == 0) return;
                    chatInput.Text = "";
                    await controller.CallBotActionAsync("agent-chat", DshAgents.AgentChatPayload(agCopy.Id, text));
                    await controller.RefreshStateAsync();
                };
                var stopBtn = new Button { Content = "停止", FontSize = 12 };
                stopBtn.Click += async (_, _) => await controller.CallBotActionAsync("stop-agent", DshAgents.AgentIdPayload(agCopy.Id));
                var takeoverBtn = new Button { Content = "接管", FontSize = 12 };
                takeoverBtn.Click += async (_, _) => await controller.CallBotActionAsync("agent-takeover", DshAgents.AgentIdPayload(agCopy.Id));
                var archiveBtn = new Button { Content = "归档", FontSize = 12 };
                archiveBtn.Click += async (_, _) =>
                {
                    await controller.CallBotActionAsync("agent-archive", DshAgents.AgentIdPayload(agCopy.Id));
                    await controller.RefreshStateAsync();
                };
                var removeBtn = new Button { Content = "移除", FontSize = 12 };
                removeBtn.Click += async (_, _) =>
                {
                    await controller.CallBotActionAsync("agent-remove", DshAgents.AgentIdPayload(agCopy.Id));
                    await controller.RefreshStateAsync();
                };

                actions.Children.Add(sendBtn);
                actions.Children.Add(stopBtn);
                actions.Children.Add(takeoverBtn);
                actions.Children.Add(archiveBtn);
                actions.Children.Add(removeBtn);
                card.Children.Add(chatInput);
                card.Children.Add(actions);

                panel.Children.Add(new Border
                {
                    Padding = new Thickness(10),
                    CornerRadius = new CornerRadius(6),
                    BorderBrush = (Microsoft.UI.Xaml.Media.Brush)Application.Current.Resources["CardStrokeColorDefaultBrush"],
                    BorderThickness = new Thickness(1),
                    Child = card
                });
            }
        }

        var dlg = new ContentDialog
        {
            Title = "Agent 管理",
            Content = new ScrollViewer { MaxHeight = 460, Content = panel },
            CloseButtonText = "关闭",
            XamlRoot = xamlRoot
        };
        await dlg.ShowWithDefaultsAsync();
    }

    public static async Task ShowLocalAgentsDialogAsync(XamlRoot xamlRoot, WindowsSessionController controller)
    {
        var panel = new StackPanel { Spacing = 10, Width = 520 };
        var listHost = new StackPanel { Spacing = 8 };
        var statusText = new TextBlock { Text = "正在加载本地 Agent...", Opacity = 0.75 };

        async Task ReloadAsync(bool refresh)
        {
            statusText.Text = refresh ? "正在扫描刷新本地 Agent..." : "正在读取本地 Agent...";
            var res = await controller.CallBotActionAsync(refresh ? "local-agent-refresh" : "local-agents", "{}");
            listHost.Children.Clear();
            var view = res is DsbotApi.Result.Ok ok ? LocalAgents.Decode(ok.Value) : null;
            if (view is null || !view.Available)
            {
                statusText.Text = "当前宿主未启用本地 Agent 或读取失败。";
                return;
            }
            statusText.Text = $"已检测到 {view.DetectedList.Count} 个内置 CLI、{view.CustomList.Count} 个自定义 Agent";

            foreach (var d in view.DetectedList)
            {
                var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
                row.Children.Add(new TextBlock { Text = $"{d.Name} ({d.Version ?? "-"}) · {(d.SignedIn == true ? "已登录" : d.SignIn ?? "状态未知")}", VerticalAlignment = VerticalAlignment.Center });
                var modelsBtn = new Button { Content = "模型", FontSize = 11 };
                var route = d.Route;
                modelsBtn.Click += async (_, _) =>
                {
                    var mRes = await controller.CallBotActionAsync("local-agent-models", LocalAgents.ModelsPayload(route));
                    var models = mRes is DsbotApi.Result.Ok mOk ? LocalAgents.DecodeModels(mOk.Value) : [];
                    statusText.Text = models.Count > 0 ? $"{d.Name} 模型：{string.Join(", ", models.Select(m => m.Name))}" : $"{d.Name} 暂无模型列表";
                };
                row.Children.Add(modelsBtn);
                listHost.Children.Add(row);
            }

            foreach (var c in view.CustomList)
            {
                var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
                row.Children.Add(new TextBlock { Text = $"[自定义] {c.Name}：{c.Command} {string.Join(" ", c.Args)}", VerticalAlignment = VerticalAlignment.Center });
                var delBtn = new Button { Content = "删除", FontSize = 11 };
                var cid = c.Id;
                delBtn.Click += async (_, _) =>
                {
                    await controller.CallBotActionAsync("local-agent-remove", LocalAgents.RemovePayload(cid));
                    await ReloadAsync(false);
                };
                row.Children.Add(delBtn);
                listHost.Children.Add(row);
            }
        }

        var refreshBtn = new Button { Content = "刷新扫描" };
        refreshBtn.Click += async (_, _) => await ReloadAsync(true);

        var nameBox = new TextBox { PlaceholderText = "自定义 Agent 名称" };
        var cmdBox = new TextBox { PlaceholderText = "命令（如 node）" };
        var argsBox = new TextBox { PlaceholderText = "参数（空格分隔）" };
        var addErr = new TextBlock { Visibility = Visibility.Collapsed };
        var addBtn = new Button { Content = "新增自定义 Agent", Style = (Style)Application.Current.Resources["AccentButtonStyle"] };
        addBtn.Click += async (_, _) =>
        {
            var err = LocalAgents.ValidateCustom(nameBox.Text, cmdBox.Text);
            if (err is not null) { addErr.Text = err; addErr.Visibility = Visibility.Visible; return; }
            addErr.Visibility = Visibility.Collapsed;
            var res = await controller.CallBotActionAsync("local-agent-add", LocalAgents.AddPayload(nameBox.Text, cmdBox.Text, LocalAgents.SplitArgs(argsBox.Text)));
            if (res is DsbotApi.Result.Ok)
            {
                nameBox.Text = ""; cmdBox.Text = ""; argsBox.Text = "";
                await ReloadAsync(false);
            }
            else if (res is DsbotApi.Result.BotError be)
            {
                addErr.Text = be.Message; addErr.Visibility = Visibility.Visible;
            }
        };

        panel.Children.Add(refreshBtn);
        panel.Children.Add(statusText);
        panel.Children.Add(listHost);
        panel.Children.Add(new TextBlock { Text = "添加自定义本地 Agent", FontWeight = Microsoft.UI.Text.FontWeights.SemiBold });
        panel.Children.Add(nameBox);
        panel.Children.Add(cmdBox);
        panel.Children.Add(argsBox);
        panel.Children.Add(addErr);
        panel.Children.Add(addBtn);

        _ = ReloadAsync(false);
        var dlg = new ContentDialog
        {
            Title = "本地 Agent",
            Content = new ScrollViewer { MaxHeight = 480, Content = panel },
            CloseButtonText = "关闭",
            XamlRoot = xamlRoot
        };
        await dlg.ShowWithDefaultsAsync();
    }
}
