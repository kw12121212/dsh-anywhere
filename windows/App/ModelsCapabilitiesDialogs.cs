using Dsh.Core;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;

namespace Dsh.App;

/// <summary>设置页「模型与服务商（DS-Bot 0.4.3）」与「能力库」管理对话框。</summary>
public static class ModelsCapabilitiesDialogs
{
    public static async Task ShowProvidersDialogAsync(XamlRoot xamlRoot, WindowsSessionController controller)
    {
        var root = new StackPanel { Spacing = 10, Width = 540 };
        var statusText = new TextBlock { Text = "正在加载服务商与模型...", Opacity = 0.78, TextWrapping = TextWrapping.Wrap };
        var listPanel = new StackPanel { Spacing = 8 };
        string? providersRevision = null;

        async Task ReloadAsync()
        {
            var res = await controller.CallBotActionAsync("providers", "{}");
            var view = res is DsbotApi.Result.Ok ok ? ModelProviders.Decode(ok.Value) : null;
            listPanel.Children.Clear();
            if (view is null || !view.Available)
            {
                statusText.Text = "当前宿主未启用模型服务商管理或读取失败。";
                return;
            }
            providersRevision = view.RevisionJson;
            statusText.Text = $"共 {view.Providers.Count} 个服务商（API key 绝不回显或写日志）";

            foreach (var p in view.Providers)
            {
                var card = new StackPanel { Spacing = 6 };
                var keySummary = p.Key is null ? "无需 API key" : (p.Key.Configured ? "已设置 key" : "需要 API key");
                card.Children.Add(new TextBlock { Text = $"{p.Name} ({p.Id}) · {p.Models.Count} 个模型 · {keySummary}", FontWeight = Microsoft.UI.Text.FontWeights.SemiBold, TextWrapping = TextWrapping.Wrap });

                var pCopy = p;
                if (p.Key is { Writable: true })
                {
                    var keyBox = new PasswordBox { PlaceholderText = "粘贴新 API key（不回显）" };
                    var saveKeyBtn = new Button { Content = "保存 Key", FontSize = 11 };
                    saveKeyBtn.Click += async (_, _) =>
                    {
                        var val = keyBox.Password.Trim();
                        if (val.Length == 0) return;
                        keyBox.Password = "";
                        await controller.CallBotActionAsync("provider-key", ModelProviders.ProviderKeyPayload(pCopy.Id, val));
                        await ReloadAsync();
                    };
                    var clearKeyBtn = new Button { Content = "移除 Key", FontSize = 11 };
                    clearKeyBtn.Click += async (_, _) =>
                    {
                        await controller.CallBotActionAsync("provider-key", ModelProviders.ProviderKeyPayload(pCopy.Id, null));
                        await ReloadAsync();
                    };
                    card.Children.Add(new StackPanel { Orientation = Orientation.Horizontal, Spacing = 6, Children = { keyBox, saveKeyBtn, clearKeyBtn } });
                }

                var modelsBox = new TextBox { PlaceholderText = "逗号分隔启用模型 id（按 0.4.3 provider-detail/provider-save 保存）", Text = string.Join(", ", p.Models.Select(m => m.Id)) };
                var saveModelsBtn = new Button { Content = "保存模型", FontSize = 11 };
                saveModelsBtn.Click += async (_, _) =>
                {
                    var ids = modelsBox.Text.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).ToList();
                    // DS-Bot 0.4.3：先读 provider-detail -> provider-save 整表替换；0.3.10 Unknown endpoint 回退 provider-models-save
                    var detailRes = await controller.CallBotActionAsync("provider-detail", ModelProviders.ProviderDetailPayload(pCopy.Id));
                    DsbotApi.Result saveRes;
                    if (detailRes is DsbotApi.Result.Ok dOk && ModelProviders.DecodeDetail(dOk.Value) is { } detail)
                    {
                        saveRes = await controller.CallBotActionAsync("provider-save", ModelProviders.ProviderSaveModelsPayload(detail, ids));
                    }
                    else if (ModelProviders.IsUnknownEndpoint(detailRes))
                    {
                        saveRes = await controller.CallBotActionAsync("provider-models-save", ModelProviders.LegacyProviderModelsSavePayload(pCopy.Id, ids, providersRevision));
                    }
                    else
                    {
                        statusText.Text = detailRes is DsbotApi.Result.BotError be ? be.Message : "读取服务商详情失败";
                        return;
                    }
                    statusText.Text = saveRes is DsbotApi.Result.Ok ? $"已保存 {pCopy.Name} 模型。" : (saveRes is DsbotApi.Result.BotError sbe ? sbe.Message : "保存模型失败");
                    await ReloadAsync();
                };

                var rowBtns = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 6 };
                rowBtns.Children.Add(saveModelsBtn);
                if (p.Removable)
                {
                    var delBtn = new Button { Content = "删除服务商", FontSize = 11 };
                    delBtn.Click += async (_, _) =>
                    {
                        await controller.CallBotActionAsync("provider-remove", ModelProviders.ProviderRemovePayload(pCopy.Id));
                        await ReloadAsync();
                    };
                    rowBtns.Children.Add(delBtn);
                }
                card.Children.Add(modelsBox);
                card.Children.Add(rowBtns);

                listPanel.Children.Add(new Border
                {
                    Padding = new Thickness(10),
                    CornerRadius = new CornerRadius(6),
                    BorderBrush = (Microsoft.UI.Xaml.Media.Brush)Application.Current.Resources["CardStrokeColorDefaultBrush"],
                    BorderThickness = new Thickness(1),
                    Child = card
                });
            }
        }

        var customName = new TextBox { PlaceholderText = "自定义服务商名称" };
        var customUrl = new TextBox { PlaceholderText = "Base URL（如 https://api.example.com/v1）" };
        var addCustomBtn = new Button { Content = "新增自定义服务商", Style = (Style)Application.Current.Resources["AccentButtonStyle"] };
        addCustomBtn.Click += async (_, _) =>
        {
            if (string.IsNullOrWhiteSpace(customName.Text) || string.IsNullOrWhiteSpace(customUrl.Text)) return;
            var res = await controller.CallBotActionAsync("provider-add", ModelProviders.ProviderAddCustomPayload(customName.Text, customUrl.Text, "openai-completions"));
            if (res is DsbotApi.Result.Ok) { customName.Text = ""; customUrl.Text = ""; await ReloadAsync(); }
            else if (res is DsbotApi.Result.BotError be) statusText.Text = be.Message;
        };

        root.Children.Add(statusText);
        root.Children.Add(listPanel);
        root.Children.Add(new TextBlock { Text = "新增自定义服务商", FontWeight = Microsoft.UI.Text.FontWeights.SemiBold });
        root.Children.Add(customName);
        root.Children.Add(customUrl);
        root.Children.Add(addCustomBtn);

        _ = ReloadAsync();
        var dlg = new ContentDialog { Title = "模型与服务商", Content = new ScrollViewer { MaxHeight = 500, Content = root }, CloseButtonText = "关闭", XamlRoot = xamlRoot };
        await dlg.ShowWithDefaultsAsync();
    }

    public static async Task ShowCapabilitiesDialogAsync(XamlRoot xamlRoot, WindowsSessionController controller, string? botId)
    {
        var root = new StackPanel { Spacing = 10, Width = 520 };
        var listPanel = new StackPanel { Spacing = 8 };
        var statusText = new TextBlock { Text = "", Opacity = 0.78 };

        void RenderList()
        {
            listPanel.Children.Clear();
            var raw = controller.CurrentSnapshot.StateRaw;
            var items = CapabilityLibrary.Decode(raw);
            statusText.Text = items.Count == 0 ? "团队能力库暂无条目。" : $"共 {items.Count} 项能力";
            foreach (var cap in items)
            {
                var st = CapabilityLibrary.TeamStatus(raw, cap);
                var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 6 };
                row.Children.Add(new TextBlock { Text = $"{cap.Name} [{cap.Kind}] · {st.Label}", VerticalAlignment = VerticalAlignment.Center });
                var capCopy = cap;
                if (cap.NeedsApproval)
                {
                    var approveBtn = new Button { Content = "批准", FontSize = 11 };
                    approveBtn.Click += async (_, _) => { await controller.CallBotActionAsync("capability-approve", CapabilityLibrary.ApprovePayload(capCopy.Name)); await controller.RefreshStateAsync(); RenderList(); };
                    row.Children.Add(approveBtn);
                }
                if (!string.IsNullOrEmpty(botId))
                {
                    var mountBtn = new Button { Content = "挂载到当前 Bot", FontSize = 11 };
                    mountBtn.Click += async (_, _) => { await controller.CallBotActionAsync("bot-capability", CapabilityLibrary.BotCapabilityPayload(botId, capCopy.Name, "on")); await controller.RefreshStateAsync(); statusText.Text = $"已为当前 Bot 开启 {capCopy.Name}"; };
                    row.Children.Add(mountBtn);
                }
                var delBtn = new Button { Content = "删除", FontSize = 11 };
                delBtn.Click += async (_, _) => { await controller.CallBotActionAsync("capability-delete", CapabilityLibrary.DeletePayload(capCopy.Name)); await controller.RefreshStateAsync(); RenderList(); };
                row.Children.Add(delBtn);
                listPanel.Children.Add(row);
            }
        }

        var nameBox = new TextBox { PlaceholderText = "新技能名称（如 code-review）" };
        var descBox = new TextBox { PlaceholderText = "简短说明" };
        var contentBox = new TextBox { PlaceholderText = "技能内容（多行）", AcceptsReturn = true, TextWrapping = TextWrapping.Wrap, MaxHeight = 100 };
        var saveBtn = new Button { Content = "保存技能", Style = (Style)Application.Current.Resources["AccentButtonStyle"] };
        saveBtn.Click += async (_, _) =>
        {
            var err = CapabilityLibrary.NameProblem(nameBox.Text);
            if (err is not null) { statusText.Text = err; return; }
            var res = await controller.CallBotActionAsync("capability-save", CapabilityLibrary.SaveSkillPayload(nameBox.Text, descBox.Text, contentBox.Text));
            if (res is DsbotApi.Result.Ok) { nameBox.Text = ""; descBox.Text = ""; contentBox.Text = ""; await controller.RefreshStateAsync(); RenderList(); }
            else if (res is DsbotApi.Result.BotError be) statusText.Text = be.Message;
        };

        RenderList();
        root.Children.Add(statusText);
        root.Children.Add(listPanel);
        root.Children.Add(nameBox);
        root.Children.Add(descBox);
        root.Children.Add(contentBox);
        root.Children.Add(saveBtn);

        var dlg = new ContentDialog { Title = "能力库（MCP / 技能 / 能力包）", Content = new ScrollViewer { MaxHeight = 480, Content = root }, CloseButtonText = "关闭", XamlRoot = xamlRoot };
        await dlg.ShowWithDefaultsAsync();
    }
}
