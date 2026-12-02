using Dsh.Core;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;

namespace Dsh.App;

/// <summary>
/// 乐观写入协调器（tech/windows-client windows-manage-optimistic-writes）：
/// 登记在途补丁并经 WindowsSessionController.SetStateDecorator 叠加到展示态，
/// 写成功后补拉 state 再移补丁，失败丢弃补丁并回退服务端真实态。
/// </summary>
public sealed class OptimisticWriteCoordinator
{
    private readonly object _lock = new();
    private readonly List<ManageWrites.Patch> _patches = [];
    private readonly WindowsSessionController _controller;

    public OptimisticWriteCoordinator(WindowsSessionController controller)
    {
        _controller = controller;
        _controller.SetStateDecorator(raw =>
        {
            List<ManageWrites.Patch> copy;
            lock (_lock) copy = _patches.ToList();
            return ManageWrites.Overlay(raw, copy);
        });
    }

    public async Task<(bool Ok, string? Error)> RunOptimisticAsync(
        string patchKey,
        ManageWrites.Effect effect,
        string endpoint,
        string payloadJson)
    {
        lock (_lock)
        {
            _patches.RemoveAll(p => p.Key == patchKey);
            _patches.Add(new ManageWrites.Patch(patchKey, effect));
        }
        _controller.ReemitState();

        var res = await _controller.CallBotActionAsync(endpoint, payloadJson);
        if (res is DsbotApi.Result.Ok)
        {
            await _controller.RefreshStateAsync();
            RemovePatch(patchKey);
            return (true, null);
        }

        RemovePatch(patchKey);
        var msg = res is DsbotApi.Result.BotError err
            ? (string.IsNullOrWhiteSpace(err.Message) ? err.Code : err.Message)
            : "写入失败，已恢复服务端状态";
        return (false, msg);
    }

    private void RemovePatch(string patchKey)
    {
        lock (_lock) _patches.RemoveAll(p => p.Key == patchKey);
        _controller.ReemitState();
    }
}

/// <summary>
/// Bot 与群管理对话框集合（新建、编辑、复制、删除二次确认与快速模型/思考强度切换）。
/// </summary>
public static class BotGroupManageDialogs
{
    private static readonly Dictionary<string, IReadOnlyList<string>> EffortsCache = new(StringComparer.Ordinal);

    public static async Task<string?> ShowBotFormAsync(
        XamlRoot xamlRoot,
        WindowsSessionController controller,
        OptimisticWriteCoordinator optimistic,
        DshJsonObject? stateRaw,
        BotManage.Profile? existing)
    {
        var nameBox = new TextBox { Header = "名称", Text = existing?.Name ?? "", PlaceholderText = "例如：研发助手" };
        var roleBox = new TextBox { Header = "角色", Text = existing?.Role ?? "", PlaceholderText = "简短职责" };
        var instBox = new TextBox { Header = "指令", Text = existing?.Instructions ?? "", AcceptsReturn = true, TextWrapping = TextWrapping.Wrap, MaxHeight = 120 };
        var models = BotManage.AvailableModels(stateRaw);
        var modelBox = new ComboBox { Header = "模型", HorizontalAlignment = HorizontalAlignment.Stretch, IsEditable = true, Text = existing?.Model ?? "" };
        foreach (var m in models) modelBox.Items.Add(m);
        if (!string.IsNullOrEmpty(existing?.Model)) modelBox.SelectedItem = existing.Model;

        var permBox = new ComboBox { Header = "权限预设", HorizontalAlignment = HorizontalAlignment.Stretch };
        foreach (var p in BotManage.Permissions) permBox.Items.Add(p);
        permBox.SelectedItem = existing?.Permission ?? "auto";

        var colorBox = new ComboBox { Header = "颜色", HorizontalAlignment = HorizontalAlignment.Stretch };
        foreach (var c in BotManage.Colors) colorBox.Items.Add(c);
        colorBox.SelectedItem = existing?.Color ?? "blue";

        var shapeBox = new ComboBox { Header = "形象", HorizontalAlignment = HorizontalAlignment.Stretch };
        foreach (var s in BotManage.Shapes) shapeBox.Items.Add(s);
        shapeBox.SelectedItem = existing?.Shape ?? "whale";

        var privateToggle = new ToggleSwitch { Header = "私有 Bot", IsOn = existing?.IsPrivate == true };
        var errText = new TextBlock { Visibility = Visibility.Collapsed, TextWrapping = TextWrapping.Wrap };

        var stack = new StackPanel { Spacing = 8, Width = 440 };
        stack.Children.Add(nameBox);
        stack.Children.Add(roleBox);
        stack.Children.Add(instBox);
        stack.Children.Add(modelBox);
        stack.Children.Add(permBox);
        stack.Children.Add(colorBox);
        stack.Children.Add(shapeBox);
        stack.Children.Add(privateToggle);
        stack.Children.Add(errText);

        var dlg = new ContentDialog
        {
            Title = existing is null ? "新建 Bot" : $"编辑 Bot：{existing.Name}",
            Content = new ScrollViewer { MaxHeight = 460, Content = stack },
            PrimaryButtonText = existing is null ? "创建" : "保存",
            CloseButtonText = "取消",
            XamlRoot = xamlRoot
        };

        string? createdId = null;
        dlg.PrimaryButtonClick += async (_, args) =>
        {
            var deferral = args.GetDeferral();
            try
            {
                var problem = BotManage.NameProblem(stateRaw, nameBox.Text, existing?.Id);
                if (problem is not null)
                {
                    errText.Text = problem;
                    errText.Visibility = Visibility.Visible;
                    args.Cancel = true;
                    return;
                }

                var selectedModel = modelBox.SelectedItem as string ?? modelBox.Text.Trim();
                var selectedPerm = permBox.SelectedItem as string;
                var selectedColor = colorBox.SelectedItem as string;
                var selectedShape = shapeBox.SelectedItem as string;

                if (existing is null)
                {
                    var payload = BotManage.CreateBotPayload(nameBox.Text, roleBox.Text, instBox.Text, selectedModel, selectedPerm, selectedColor, selectedShape, privateToggle.IsOn);
                    var res = await controller.CallBotActionAsync("create-bot", payload);
                    if (res is DsbotApi.Result.Ok ok)
                    {
                        createdId = ok.Value.AsObject?.GetNonEmptyString("id") ?? ok.Value.AsObject?.GetObject("bot")?.GetNonEmptyString("id");
                        await controller.RefreshStateAsync();
                    }
                    else
                    {
                        errText.Text = res is DsbotApi.Result.BotError be ? be.Message : "创建失败";
                        errText.Visibility = Visibility.Visible;
                        args.Cancel = true;
                    }
                }
                else
                {
                    var fields = new Dictionary<string, string>
                    {
                        ["name"] = JsonString.Of(nameBox.Text.Trim()),
                        ["role"] = JsonString.Of(roleBox.Text.Trim()),
                        ["instructions"] = JsonString.Of(instBox.Text),
                        ["private"] = privateToggle.IsOn ? "true" : "false"
                    };
                    if (!string.IsNullOrEmpty(selectedModel)) fields["model"] = JsonString.Of(selectedModel);
                    if (!string.IsNullOrEmpty(selectedPerm)) fields["permission"] = JsonString.Of(selectedPerm);
                    if (!string.IsNullOrEmpty(selectedColor)) fields["color"] = JsonString.Of(selectedColor);
                    if (!string.IsNullOrEmpty(selectedShape)) fields["look"] = $"{{\"shape\":{JsonString.Of(selectedShape)}}}";

                    var patchObj = DshJson.Parse("{" + string.Join(",", fields.Select(kv => $"{JsonString.Of(kv.Key)}:{kv.Value}")) + "}")!.AsObject!;
                    var (ok, err) = await optimistic.RunOptimisticAsync(
                        $"bot:{existing.Id}:edit",
                        new ManageWrites.Effect.Fields("bots", existing.Id, patchObj),
                        "update-bot",
                        BotManage.UpdateBotPayload(existing.Id, fields));
                    if (!ok)
                    {
                        errText.Text = err ?? "更新失败";
                        errText.Visibility = Visibility.Visible;
                        args.Cancel = true;
                    }
                }
            }
            finally
            {
                deferral.Complete();
            }
        };

        await dlg.ShowWithDefaultsAsync();
        return createdId;
    }

    public static async Task<string?> ShowGroupFormAsync(
        XamlRoot xamlRoot,
        WindowsSessionController controller,
        OptimisticWriteCoordinator optimistic,
        DshJsonObject? stateRaw,
        GroupManage.Room? existing)
    {
        var nameBox = new TextBox { Header = "群名称", Text = existing?.Name ?? "", PlaceholderText = "例如：发布评审群" };
        var searchBox = new TextBox { PlaceholderText = "搜索 Bot 成员..." };
        var selectedMembers = new HashSet<string>(existing?.Members ?? [], StringComparer.Ordinal);
        var membersPanel = new StackPanel { Spacing = 4 };

        void RebuildCandidates()
        {
            membersPanel.Children.Clear();
            foreach (var c in GroupManage.Candidates(stateRaw, searchBox.Text))
            {
                var cb = new CheckBox { Content = c.Name, IsChecked = selectedMembers.Contains(c.Id) };
                var cid = c.Id;
                cb.Checked += (_, _) => selectedMembers.Add(cid);
                cb.Unchecked += (_, _) => selectedMembers.Remove(cid);
                membersPanel.Children.Add(cb);
            }
        }
        searchBox.TextChanged += (_, _) => RebuildCandidates();
        RebuildCandidates();

        var modeBox = new ComboBox { Header = "回复模式", HorizontalAlignment = HorizontalAlignment.Stretch };
        modeBox.Items.Add("everyone");
        modeBox.Items.Add("admin");
        modeBox.SelectedItem = existing?.ShownMode ?? "everyone";

        var noticeBox = new TextBox { Header = "群公告", Text = existing?.Notice ?? "", AcceptsReturn = true, TextWrapping = TextWrapping.Wrap, MaxHeight = 90 };
        var permBox = new ComboBox { Header = "统一权限预设", HorizontalAlignment = HorizontalAlignment.Stretch };
        foreach (var p in BotManage.Permissions) permBox.Items.Add(p);
        permBox.SelectedItem = existing?.Permission ?? "auto";
        var errText = new TextBlock { Visibility = Visibility.Collapsed, TextWrapping = TextWrapping.Wrap };

        var stack = new StackPanel { Spacing = 8, Width = 440 };
        stack.Children.Add(nameBox);
        stack.Children.Add(new TextBlock { Text = "选择成员（2–12 位）", FontSize = 12 });
        stack.Children.Add(searchBox);
        stack.Children.Add(new ScrollViewer { MaxHeight = 140, Content = membersPanel });
        stack.Children.Add(modeBox);
        stack.Children.Add(noticeBox);
        stack.Children.Add(permBox);
        stack.Children.Add(errText);

        var dlg = new ContentDialog
        {
            Title = existing is null ? "新建群聊" : $"编辑群聊：{existing.Name}",
            Content = new ScrollViewer { MaxHeight = 480, Content = stack },
            PrimaryButtonText = existing is null ? "创建" : "保存",
            CloseButtonText = "取消",
            XamlRoot = xamlRoot
        };

        string? createdId = null;
        dlg.PrimaryButtonClick += async (_, args) =>
        {
            var deferral = args.GetDeferral();
            try
            {
                var members = selectedMembers.ToList();
                var problem = GroupManage.MembersProblem(members);
                if (problem is not null)
                {
                    errText.Text = problem;
                    errText.Visibility = Visibility.Visible;
                    args.Cancel = true;
                    return;
                }
                var mode = modeBox.SelectedItem as string ?? "everyone";
                var perm = permBox.SelectedItem as string;
                var admin = mode == "admin" ? (existing?.Admin ?? members[0]) : null;

                if (existing is null)
                {
                    var res = await controller.CallBotActionAsync("create-room", GroupManage.CreateRoomPayload(nameBox.Text, members, admin, mode, noticeBox.Text, perm));
                    if (res is DsbotApi.Result.Ok ok)
                    {
                        createdId = ok.Value.AsObject?.GetNonEmptyString("id") ?? ok.Value.AsObject?.GetObject("room")?.GetNonEmptyString("id");
                        await controller.RefreshStateAsync();
                    }
                    else
                    {
                        errText.Text = res is DsbotApi.Result.BotError be ? be.Message : "创建群失败";
                        errText.Visibility = Visibility.Visible;
                        args.Cancel = true;
                    }
                }
                else
                {
                    var fields = new Dictionary<string, string>
                    {
                        ["name"] = JsonString.Of(nameBox.Text.Trim()),
                        ["members"] = "[" + string.Join(",", members.Select(JsonString.Of)) + "]",
                        ["mode"] = JsonString.Of(mode),
                        ["notice"] = JsonString.Of(noticeBox.Text)
                    };
                    if (!string.IsNullOrEmpty(admin)) fields["admin"] = JsonString.Of(admin);
                    if (!string.IsNullOrEmpty(perm)) fields["permission"] = JsonString.Of(perm);

                    var patchObj = DshJson.Parse("{" + string.Join(",", fields.Select(kv => $"{JsonString.Of(kv.Key)}:{kv.Value}")) + "}")!.AsObject!;
                    var (ok, err) = await optimistic.RunOptimisticAsync(
                        $"room:{existing.Id}:edit",
                        new ManageWrites.Effect.Fields("rooms", existing.Id, patchObj),
                        "update-room",
                        GroupManage.UpdateRoomPayload(existing.Id, fields));
                    if (!ok)
                    {
                        errText.Text = err ?? "更新群失败";
                        errText.Visibility = Visibility.Visible;
                        args.Cancel = true;
                    }
                }
            }
            finally
            {
                deferral.Complete();
            }
        };

        await dlg.ShowWithDefaultsAsync();
        return createdId;
    }

    public static async Task<bool> ConfirmDeleteAsync(XamlRoot xamlRoot, string title, string message)
    {
        var dlg = new ContentDialog
        {
            Title = title,
            Content = message,
            PrimaryButtonText = "确认删除",
            CloseButtonText = "取消",
            DefaultButton = ContentDialogButton.Close,
            XamlRoot = xamlRoot
        };
        return await dlg.ShowWithDefaultsAsync() == ContentDialogResult.Primary;
    }

    public static async Task ShowQuickModelSwitchAsync(
        XamlRoot xamlRoot,
        WindowsSessionController controller,
        OptimisticWriteCoordinator optimistic,
        DshJsonObject? stateRaw,
        string botId)
    {
        var profile = BotManage.ProfileOf(stateRaw, botId);
        var models = BotManage.AvailableModels(stateRaw);
        var modelBox = new ComboBox { Header = "选择模型", HorizontalAlignment = HorizontalAlignment.Stretch, IsEditable = true, Text = profile?.Model ?? "" };
        foreach (var m in models) modelBox.Items.Add(m);
        if (!string.IsNullOrEmpty(profile?.Model)) modelBox.SelectedItem = profile.Model;

        var effortBox = new ComboBox { Header = "思考强度", HorizontalAlignment = HorizontalAlignment.Stretch };
        async Task LoadEffortsAsync(string model)
        {
            effortBox.Items.Clear();
            if (string.IsNullOrWhiteSpace(model)) return;
            if (!EffortsCache.TryGetValue(model, out var levels))
            {
                var res = await controller.CallBotActionAsync("efforts", BotManage.EffortsPayload(model));
                levels = res is DsbotApi.Result.Ok ok
                    ? (ok.Value.AsObject?.GetStringList("efforts") ?? ok.Value.AsArray?.Select(v => v.AsString).Where(s => s is not null).Select(s => s!).ToList() ?? [])
                    : [];
                EffortsCache[model] = levels;
            }
            foreach (var lv in levels) effortBox.Items.Add(lv);
            if (!string.IsNullOrEmpty(profile?.Effort) && levels.Contains(profile.Effort)) effortBox.SelectedItem = profile.Effort;
        }
        modelBox.SelectionChanged += async (_, _) =>
        {
            if (modelBox.SelectedItem is string m) await LoadEffortsAsync(m);
        };
        if (!string.IsNullOrEmpty(profile?.Model)) _ = LoadEffortsAsync(profile.Model);

        var stack = new StackPanel { Spacing = 10, Width = 380 };
        stack.Children.Add(modelBox);
        stack.Children.Add(effortBox);

        var dlg = new ContentDialog
        {
            Title = "快速切换模型与思考强度",
            Content = stack,
            PrimaryButtonText = "应用",
            CloseButtonText = "取消",
            XamlRoot = xamlRoot
        };
        if (await dlg.ShowWithDefaultsAsync() == ContentDialogResult.Primary)
        {
            var m = modelBox.SelectedItem as string ?? modelBox.Text.Trim();
            var e = effortBox.SelectedItem as string;
            var fields = new Dictionary<string, string>();
            if (!string.IsNullOrEmpty(m)) fields["model"] = JsonString.Of(m);
            if (!string.IsNullOrEmpty(e)) fields["effort"] = JsonString.Of(e);
            if (fields.Count > 0)
            {
                var patchObj = DshJson.Parse("{" + string.Join(",", fields.Select(kv => $"{JsonString.Of(kv.Key)}:{kv.Value}")) + "}")!.AsObject!;
                await optimistic.RunOptimisticAsync(
                    $"bot:{botId}:model",
                    new ManageWrites.Effect.Fields("bots", botId, patchObj),
                    "update-bot",
                    BotManage.UpdateBotPayload(botId, fields));
            }
        }
    }
}
