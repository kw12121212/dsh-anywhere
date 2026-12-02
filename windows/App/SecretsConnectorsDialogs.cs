using Dsh.Core;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Windows.System;

namespace Dsh.App;

/// <summary>设置页「密钥」与「连接器与邮箱」管理对话框（PasswordBox、OAuth 浏览器、设备码剪贴板清理）。</summary>
public static class SecretsConnectorsDialogs
{
    public static async Task ShowSecretsDialogAsync(XamlRoot xamlRoot, WindowsSessionController controller)
    {
        var listPanel = new StackPanel { Spacing = 8 };
        var statusText = new TextBlock { Opacity = 0.78, TextWrapping = TextWrapping.Wrap };

        void RenderList()
        {
            var state = controller.CurrentSnapshot.StateRaw;
            listPanel.Children.Clear();
            var entries = SecretsSettings.Entries(state);
            statusText.Text = entries.Count == 0 ? "团队尚未配置任何密钥。" : $"共 {entries.Count} 个密钥（值绝不回显或写日志）";
            foreach (var e in entries)
            {
                var card = new StackPanel { Spacing = 4 };
                var extTag = e.External ? (e.ExternalError ? " [1Password 引用 · 出错]" : " [1Password 引用]") : "";
                card.Children.Add(new TextBlock { Text = $"{e.Name}{extTag}", FontWeight = Microsoft.UI.Text.FontWeights.SemiBold });
                if (!string.IsNullOrEmpty(e.Purpose)) card.Children.Add(new TextBlock { Text = e.Purpose, FontSize = 12, Opacity = 0.78, TextWrapping = TextWrapping.Wrap });

                var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 6 };
                var eCopy = e;
                if (e.CanReplaceValue)
                {
                    var valueBox = new PasswordBox { PlaceholderText = "新值（不回显）", Width = 200 };
                    var updateBtn = new Button { Content = "更新", FontSize = 11 };
                    updateBtn.Click += async (_, _) =>
                    {
                        var v = valueBox.Password;
                        var err = SecretsSettings.ValueProblem(v);
                        if (err is not null) { statusText.Text = err; return; }
                        valueBox.Password = "";
                        await controller.CallBotActionAsync("secret-update", SecretsSettings.UpdatePayload(eCopy.Name, v));
                        statusText.Text = $"已更新密钥 {eCopy.Name}。";
                    };
                    row.Children.Add(valueBox);
                    row.Children.Add(updateBtn);
                }
                var delBtn = new Button { Content = "删除", FontSize = 11 };
                delBtn.Click += async (_, _) => { await controller.CallBotActionAsync("secret-remove", SecretsSettings.RemovePayload(eCopy.Name)); await controller.RefreshStateAsync(); RenderList(); };
                row.Children.Add(delBtn);
                card.Children.Add(row);
                listPanel.Children.Add(card);
            }
        }

        var nameBox = new TextBox { PlaceholderText = "名称（如 API_KEY）" };
        var purposeBox = new TextBox { PlaceholderText = "用途说明（可选）" };
        var valueBox = new PasswordBox { PlaceholderText = "密钥值（不回显、不写日志）" };
        var addBtn = new Button { Content = "新增密钥", Style = (Style)Application.Current.Resources["AccentButtonStyle"] };
        addBtn.Click += async (_, _) =>
        {
            var err = SecretsSettings.NameProblem(nameBox.Text) ?? SecretsSettings.ValueProblem(valueBox.Password);
            if (err is not null) { statusText.Text = err; return; }
            var res = await controller.CallBotActionAsync("secret-add", SecretsSettings.AddPayload(nameBox.Text, valueBox.Password, purposeBox.Text, []));
            if (res is DsbotApi.Result.Ok) { nameBox.Text = ""; purposeBox.Text = ""; valueBox.Password = ""; await controller.RefreshStateAsync(); RenderList(); }
            else if (res is DsbotApi.Result.BotError be) statusText.Text = be.Message;
        };

        var root = new StackPanel { Spacing = 10, Width = 460 };
        root.Children.Add(statusText);
        root.Children.Add(listPanel);
        root.Children.Add(nameBox);
        root.Children.Add(purposeBox);
        root.Children.Add(valueBox);
        root.Children.Add(addBtn);

        RenderList();
        var dlg = new ContentDialog { Title = "密钥设置", Content = new ScrollViewer { MaxHeight = 480, Content = root }, CloseButtonText = "关闭", XamlRoot = xamlRoot };
        await dlg.ShowWithDefaultsAsync();
    }

    public static async Task ShowConnectorsDialogAsync(XamlRoot xamlRoot, WindowsSessionController controller, string? focusConnectorId = null)
    {
        var listPanel = new StackPanel { Spacing = 8 };
        var statusText = new TextBlock { Opacity = 0.78, TextWrapping = TextWrapping.Wrap };

        void RenderList()
        {
            var state = controller.CurrentSnapshot.StateRaw;
            listPanel.Children.Clear();
            var rows = Connectors.Rows(state);
            statusText.Text = rows.Count == 0 ? "当前宿主未提供连接器。" : $"共 {rows.Count} 个连接器";

            foreach (var r in rows)
            {
                var card = new StackPanel { Spacing = 4 };
                var stateLabel = r.State switch
                {
                    "ready" => "已连接",
                    "connecting" => "连接中",
                    "error" => $"出错：{r.Error ?? "-"}",
                    "needs-sign-in" => "需要登录",
                    _ => "未连接"
                };
                card.Children.Add(new TextBlock { Text = $"{r.Name} [{r.Category}] · {stateLabel}", FontWeight = Microsoft.UI.Text.FontWeights.SemiBold });

                var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 6 };
                var rCopy = r;
                if (r.CanConnect)
                {
                    var connectBtn = new Button { Content = "连接", FontSize = 11 };
                    connectBtn.Click += async (_, _) =>
                    {
                        var res = await controller.CallBotActionAsync("connector-connect", Connectors.ConnectPayload(rCopy.Id));
                        if (res is DsbotApi.Result.Ok ok && ok.Value.AsObject?.GetNonEmptyString("url") is { } url)
                        {
                            if (Uri.TryCreate(url, UriKind.Absolute, out var uri)) _ = Launcher.LaunchUriAsync(uri);
                            statusText.Text = "已打开系统默认浏览器完成授权。";
                        }
                        else if (rCopy.AuthInfo.IsKey || rCopy.AuthInfo.IsToken)
                        {
                            statusText.Text = $"请在下方输入 {rCopy.Name} 的凭据。";
                        }
                        await controller.RefreshStateAsync();
                        RenderList();
                    };
                    row.Children.Add(connectBtn);
                }
                if (r.AuthInfo.IsKey || r.AuthInfo.IsToken)
                {
                    var credBox = new PasswordBox { PlaceholderText = rCopy.AuthInfo.IsKey ? "API Key" : "Token", Width = 160 };
                    var credBtn = new Button { Content = "提交凭据", FontSize = 11 };
                    credBtn.Click += async (_, _) =>
                    {
                        var v = credBox.Password;
                        if (v.Length == 0) return;
                        credBox.Password = "";
                        var payload = rCopy.AuthInfo.IsKey ? Connectors.KeyPayload(rCopy.Id, v) : Connectors.TokenPayload(rCopy.Id, v);
                        await controller.CallBotActionAsync(rCopy.AuthInfo.IsKey ? "connector-key" : "connector-token", payload);
                        await controller.RefreshStateAsync();
                        RenderList();
                    };
                    row.Children.Add(credBox);
                    row.Children.Add(credBtn);
                }
                if (r.CanRetry)
                {
                    var retryBtn = new Button { Content = "重试", FontSize = 11 };
                    retryBtn.Click += async (_, _) => { await controller.CallBotActionAsync("connector-retry", Connectors.RetryPayload(rCopy.Id)); await controller.RefreshStateAsync(); RenderList(); };
                    row.Children.Add(retryBtn);
                }
                if (r.CanDisconnect)
                {
                    var discBtn = new Button { Content = "断开", FontSize = 11 };
                    discBtn.Click += async (_, _) => { await controller.CallBotActionAsync("connector-disconnect", Connectors.DisconnectPayload(rCopy.Id)); await controller.RefreshStateAsync(); RenderList(); };
                    row.Children.Add(discBtn);
                }
                card.Children.Add(row);
                listPanel.Children.Add(card);
            }

            // 邮箱账号与待发邮件
            foreach (var account in MailSettings.Accounts(state))
            {
                var aCopy = account;
                var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 6 };
                row.Children.Add(new TextBlock { Text = $"📮 {aCopy.Address} ({aCopy.Provider})", VerticalAlignment = VerticalAlignment.Center });
                var rm = new Button { Content = "移除", FontSize = 11 };
                rm.Click += async (_, _) => { await controller.CallBotActionAsync("mail-account-remove", MailSettings.AccountRemovePayload(aCopy.Id)); await controller.RefreshStateAsync(); RenderList(); };
                row.Children.Add(rm);
                listPanel.Children.Add(row);
            }
        }

        var importBtn = new Button { Content = "导入扫描" };
        importBtn.Click += async (_, _) => { await controller.CallBotActionAsync("connector-import-scan", Connectors.ImportScanPayload()); await controller.RefreshStateAsync(); RenderList(); statusText.Text = "导入扫描已发起。"; };

        var mailAddr = new TextBox { PlaceholderText = "邮箱地址" };
        var mailPwd = new PasswordBox { PlaceholderText = "授权码 / 应用密码（不回显）" };
        var mailAddBtn = new Button { Content = "添加邮箱账号" };
        mailAddBtn.Click += async (_, _) =>
        {
            if (string.IsNullOrWhiteSpace(mailAddr.Text) || mailPwd.Password.Length == 0) return;
            var res = await controller.CallBotActionAsync("mail-account-add", MailSettings.AccountAddPayload(mailAddr.Text, mailPwd.Password));
            mailPwd.Password = "";
            if (res is DsbotApi.Result.Ok) { mailAddr.Text = ""; await controller.RefreshStateAsync(); RenderList(); }
        };

        var root = new StackPanel { Spacing = 10, Width = 500 };
        root.Children.Add(statusText);
        root.Children.Add(listPanel);
        root.Children.Add(importBtn);
        root.Children.Add(mailAddr);
        root.Children.Add(mailPwd);
        root.Children.Add(mailAddBtn);

        RenderList();
        var dlg = new ContentDialog { Title = "连接器与邮箱", Content = new ScrollViewer { MaxHeight = 500, Content = root }, CloseButtonText = "关闭", XamlRoot = xamlRoot };
        await dlg.ShowWithDefaultsAsync();
    }
}
