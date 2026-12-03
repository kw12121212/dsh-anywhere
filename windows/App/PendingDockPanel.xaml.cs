using Dsh.Core;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;

namespace Dsh.App;

/// <summary>
/// 输入框上方的单展开交互卡片停靠区（一次仅展开一张）：
/// 支持审批、提问、show_view（含公式实时联动 + NativeChartControl + SandboxHtmlCard）、
/// DS-Bot 0.4.3 密钥卡（vault PasswordBox / ref-file 多行原样提交）、学习审批、连接器、浏览器交接与邮件确认。
/// </summary>
public sealed partial class PendingDockPanel : UserControl
{
    private readonly HashSet<string> _answered = new(StringComparer.Ordinal);
    private WindowsSessionController? _controller;
    private IReadOnlyList<PendingDock.Item> _items = [];
    private string? _expandedId;

    public PendingDockPanel()
    {
        InitializeComponent();
    }

    public void BindController(WindowsSessionController controller) => _controller = controller;

    public void Update(DshJsonObject? stateRaw, IReadOnlySet<string> sessionIds, string? botId, string? roomId)
    {
        _items = PendingDock.Collect(stateRaw, sessionIds, botId, roomId, _answered);
        if (_items.Count == 0)
        {
            DockRoot.Visibility = Visibility.Collapsed;
            _expandedId = null;
            ItemsStack.Children.Clear();
            return;
        }

        if (_expandedId is null || !_items.Any(i => i.Id == _expandedId))
        {
            _expandedId = _items[0].Id; // 一次仅展开第一张或用户选中的那一张
        }

        DockRoot.Visibility = Visibility.Visible;
        DockHeader.Text = $"待处理（{_items.Count} 项，一次展开一张）";
        RenderItems();
    }

    private void RenderItems()
    {
        ItemsStack.Children.Clear();
        foreach (var item in _items)
        {
            var isExpanded = item.Id == _expandedId;
            var headerBtn = new Button
            {
                HorizontalAlignment = HorizontalAlignment.Stretch,
                HorizontalContentAlignment = HorizontalAlignment.Left,
                Content = $"{(isExpanded ? "▾" : "▸")} [{PendingDock.LabelOf(item.Kind)}] {item.Title}"
            };
            var capturedId = item.Id;
            headerBtn.Click += (_, _) =>
            {
                _expandedId = _expandedId == capturedId ? null : capturedId;
                RenderItems();
            };

            var cardPanel = new StackPanel { Spacing = 6 };
            cardPanel.Children.Add(headerBtn);
            if (isExpanded)
            {
                cardPanel.Children.Add(BuildExpandedBody(item));
            }
            ItemsStack.Children.Add(cardPanel);
        }
    }

    private UIElement BuildExpandedBody(PendingDock.Item item) => item.Data switch
    {
        PendingDock.Payload.Approval ap => BuildApprovalBody(item.Id, ap),
        PendingDock.Payload.Question q => BuildQuestionBody(item.Id, q),
        PendingDock.Payload.Secret s => BuildSecretBody(item.Id, s),
        PendingDock.Payload.View v => BuildViewBody(item.Id, v),
        PendingDock.Payload.Learning l => BuildLearningBody(item.Id, l),
        PendingDock.Payload.Connector c => BuildConnectorBody(item.Id, c),
        PendingDock.Payload.Handoff h => BuildHandoffBody(item.Id, h),
        PendingDock.Payload.Mail m => BuildMailBody(item.Id, m),
        _ => new TextBlock { Text = item.Title }
    };

    private UIElement BuildApprovalBody(string itemId, PendingDock.Payload.Approval ap)
    {
        var panel = new StackPanel { Spacing = 8, Padding = new Thickness(8) };
        if (!string.IsNullOrWhiteSpace(ap.Reason))
        {
            panel.Children.Add(new TextBlock { Text = ap.Reason, TextWrapping = TextWrapping.Wrap });
        }
        var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
        var approve = new Button { Content = "同意", Style = (Style)Application.Current.Resources["AccentButtonStyle"] };
        var deny = new Button { Content = "驳回" };
        approve.Click += async (_, _) => await SubmitAndMarkAsync(itemId, "approve", PendingDock.ApprovePayload(ap.Id, true));
        deny.Click += async (_, _) => await SubmitAndMarkAsync(itemId, "approve", PendingDock.ApprovePayload(ap.Id, false));
        row.Children.Add(approve);
        row.Children.Add(deny);
        panel.Children.Add(row);
        return panel;
    }

    private UIElement BuildQuestionBody(string itemId, PendingDock.Payload.Question q)
    {
        var panel = new StackPanel { Spacing = 8, Padding = new Thickness(8) };
        if (!string.IsNullOrWhiteSpace(q.Detail))
        {
            panel.Children.Add(new TextBlock { Text = q.Detail, Opacity = 0.8, TextWrapping = TextWrapping.Wrap });
        }
        var selected = new HashSet<string>(StringComparer.Ordinal);
        foreach (var opt in q.Options)
        {
            if (q.MultiSelect)
            {
                var cb = new CheckBox { Content = opt.Description is not null ? $"{opt.Label} — {opt.Description}" : opt.Label };
                cb.Checked += (_, _) => selected.Add(opt.Label);
                cb.Unchecked += (_, _) => selected.Remove(opt.Label);
                panel.Children.Add(cb);
            }
            else
            {
                var btn = new Button
                {
                    HorizontalAlignment = HorizontalAlignment.Stretch,
                    HorizontalContentAlignment = HorizontalAlignment.Left,
                    Content = opt.Description is not null ? $"{opt.Label} — {opt.Description}" : opt.Label
                };
                var label = opt.Label;
                btn.Click += async (_, _) => await SubmitAndMarkAsync(itemId, "answer", PendingDock.AnswerPayload(q.SessionId, q.Id, new[] { label }));
                panel.Children.Add(btn);
            }
        }
        if (q.AllowCustom || q.MultiSelect)
        {
            var customBox = new TextBox { PlaceholderText = "自定义回复（可选）" };
            var submitBtn = new Button { Content = "提交回答", Style = (Style)Application.Current.Resources["AccentButtonStyle"] };
            submitBtn.Click += async (_, _) =>
            {
                var custom = customBox.Text.Trim();
                if (selected.Count == 0 && custom.Length == 0) return;
                await SubmitAndMarkAsync(itemId, "answer", PendingDock.AnswerPayload(q.SessionId, q.Id, selected.ToList(), custom));
            };
            panel.Children.Add(customBox);
            panel.Children.Add(submitBtn);
        }
        return panel;
    }

    private UIElement BuildSecretBody(string itemId, PendingDock.Payload.Secret sec)
    {
        var panel = new StackPanel { Spacing = 8, Padding = new Thickness(8) };
        if (!string.IsNullOrWhiteSpace(sec.Purpose))
        {
            panel.Children.Add(new TextBlock { Text = sec.Purpose, TextWrapping = TextWrapping.Wrap });
        }
        if (sec.Delivery == "file")
        {
            panel.Children.Add(new TextBlock { Text = "将作为临时文件交付（保留首尾空白与结尾换行，原长上限 16384 字符）。", FontSize = 11, Opacity = 0.78, TextWrapping = TextWrapping.Wrap });
        }
        else if (sec.Delivery == "ref")
        {
            panel.Children.Add(new TextBlock { Text = "将作为一次性引用交付（原样提交）。", FontSize = 11, Opacity = 0.78 });
        }

        var errorText = new TextBlock { Visibility = Visibility.Collapsed, TextWrapping = TextWrapping.Wrap };
        Control input;
        if (sec.RawValue)
        {
            input = new TextBox { AcceptsReturn = true, TextWrapping = TextWrapping.Wrap, MaxHeight = 120, PlaceholderText = "粘贴密钥或多行私钥内容（不写入日志）" };
        }
        else
        {
            input = new PasswordBox { PlaceholderText = "输入密钥值（不回显、不写入日志）" };
        }
        panel.Children.Add(input);
        panel.Children.Add(errorText);

        var submitBtn = new Button { Content = "提交密钥", Style = (Style)Application.Current.Resources["AccentButtonStyle"] };
        submitBtn.Click += async (_, _) =>
        {
            var typed = input is PasswordBox pb ? pb.Password : ((TextBox)input).Text;
            var problem = sec.Problem(typed);
            if (problem is not null)
            {
                errorText.Text = problem;
                errorText.Visibility = Visibility.Visible;
                return;
            }
            var payload = PendingDock.SecretSetPayload(sec.Name, sec.Submitted(typed), sec.Id);
            await SubmitAndMarkAsync(itemId, "secret-set", payload);
        };
        panel.Children.Add(submitBtn);
        return panel;
    }

    private UIElement BuildViewBody(string itemId, PendingDock.Payload.View view)
    {
        var decoded = ViewCard.Decode(view.SessionId, view.Raw);
        if (decoded is ViewCard.Decoded.Invalid inv)
        {
            return new TextBlock
            {
                Padding = new Thickness(8),
                Text = $"[卡片已降级为只读：{inv.Title ?? inv.Id ?? "未命名"} — {inv.Reason}]",
                TextWrapping = TextWrapping.Wrap,
                Opacity = 0.75
            };
        }

        var bp = ((ViewCard.Decoded.Ok)decoded).Blueprint;
        var inputs = new Dictionary<string, object>(StringComparer.Ordinal);
        var rootHost = new StackPanel { Spacing = 8, Padding = new Thickness(8) };

        void RebuildTree()
        {
            rootHost.Children.Clear();
            var env = ViewCard.BuildEnv(bp.Root, inputs);
            rootHost.Children.Add(RenderBlueprintNode(bp.Root, env, inputs, itemId, view, RebuildTree));
        }

        RebuildTree();
        return rootHost;
    }

    private UIElement RenderBlueprintNode(
        DshJsonObject node,
        IReadOnlyDictionary<string, object> env,
        Dictionary<string, object> inputs,
        string itemId,
        PendingDock.Payload.View view,
        Action rebuild)
    {
        var type = node.GetNonEmptyString("type") ?? "";
        switch (type)
        {
            case "stack":
            case "row":
                {
                    var sp = new StackPanel { Orientation = type == "row" ? Orientation.Horizontal : Orientation.Vertical, Spacing = 8 };
                    foreach (var ch in node.GetArray("children") ?? [])
                    {
                        if (ch.AsObject is { } co) sp.Children.Add(RenderBlueprintNode(co, env, inputs, itemId, view, rebuild));
                    }
                    return sp;
                }
            case "text":
            case "callout":
                return new TextBlock { Text = ViewFormula.FormatValue(ViewCard.ResolveValue(node["text"], env)), TextWrapping = TextWrapping.Wrap, IsTextSelectionEnabled = true };
            case "metric":
                return new StackPanel
                {
                    Spacing = 2,
                    Children =
                    {
                        new TextBlock { Text = node.GetString("label") ?? "", FontSize = 11, Opacity = 0.7 },
                        new TextBlock { Text = ViewFormula.FormatValue(ViewCard.ResolveValue(node["value"], env)), FontSize = 18, FontWeight = Microsoft.UI.Text.FontWeights.SemiBold }
                    }
                };
            case "progress":
                {
                    var max = ViewFormula.ToNumber(ViewCard.ResolveValue(node["max"], env) ?? 100.0);
                    var val = ViewFormula.ToNumber(ViewCard.ResolveValue(node["value"], env) ?? ViewCard.ResolveValue(node["percent"], env) ?? 0.0);
                    return new StackPanel
                    {
                        Spacing = 4,
                        Children =
                        {
                            new TextBlock { Text = $"{node.GetString("label") ?? "进度"}: {val:0.##} / {max:0.##}", FontSize = 12 },
                            new ProgressBar { Maximum = Math.Max(1, max), Value = Math.Clamp(val, 0, Math.Max(1, max)) }
                        }
                    };
                }
            case "chart":
                {
                    var kind = node.GetNonEmptyString("kind") ?? "bar";
                    var cats = (node.GetArray("categories") ?? []).Select(c => ViewFormula.FormatValue(ViewCard.ResolveValue(c, env))).ToList();
                    var series = (node.GetArray("series") ?? []).Select(s =>
                    {
                        var so = s.AsObject;
                        var vals = (so?.GetArray("values") ?? []).Select(v =>
                        {
                            var r = ViewCard.ResolveValue(v, env);
                            try { return ViewFormula.ToNumber(r); } catch { return double.NaN; }
                        }).ToList();
                        return new NativeChartControl.Series(so?.GetString("name") ?? "", vals);
                    }).ToList();
                    return NativeChartControl.Build(kind, cats, series, node.GetString("unit"), node.GetString("caption"));
                }
            case "html":
                return SandboxHtmlCard.Build(node.GetString("html") ?? "", node.GetString("summary"), node.GetDouble("height") ?? 240);
            case "slider":
                {
                    var id = node.GetNonEmptyString("id") ?? "slider";
                    var min = node.GetDouble("min") ?? 0;
                    var max = node.GetDouble("max") ?? 100;
                    var step = node.GetDouble("step") ?? 1;
                    if (!inputs.ContainsKey(id)) inputs[id] = node.GetDouble("value") ?? min;
                    var slider = new Slider { Header = node.GetString("label") ?? id, Minimum = min, Maximum = max, StepFrequency = step, Value = ViewFormula.ToNumber(inputs[id]) };
                    slider.ValueChanged += (_, e) => { inputs[id] = e.NewValue; rebuild(); };
                    return slider;
                }
            case "toggle":
                {
                    var id = node.GetNonEmptyString("id") ?? "toggle";
                    if (!inputs.ContainsKey(id)) inputs[id] = node.GetBool("value") ?? false;
                    var ts = new ToggleSwitch { Header = node.GetString("label") ?? id, IsOn = ViewFormula.ToBool(inputs[id]) };
                    ts.Toggled += (_, _) => { inputs[id] = ts.IsOn; rebuild(); };
                    return ts;
                }
            case "options":
                {
                    var id = node.GetNonEmptyString("id") ?? "options";
                    var sp = new StackPanel { Spacing = 4 };
                    foreach (var opt in node.GetArray("options") ?? [])
                    {
                        var label = opt.AsObject?.GetNonEmptyString("label") ?? opt.AsString;
                        if (label is null) continue;
                        var btn = new Button { Content = label, HorizontalAlignment = HorizontalAlignment.Stretch, HorizontalContentAlignment = HorizontalAlignment.Left };
                        var captured = label;
                        btn.Click += async (_, _) =>
                        {
                            inputs[id] = captured;
                            await SubmitAndMarkAsync(itemId, "view-reply", PendingDock.ViewReplyPayload(view.SessionId, view.Id, id, EncodeInputs(inputs)));
                        };
                        sp.Children.Add(btn);
                    }
                    return sp;
                }
            case "confirm":
                {
                    var id = node.GetNonEmptyString("id") ?? "confirm";
                    var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
                    var okBtn = new Button { Content = node.GetString("confirmLabel") ?? "确认", Style = (Style)Application.Current.Resources["AccentButtonStyle"] };
                    var cancelBtn = new Button { Content = node.GetString("cancelLabel") ?? "取消" };
                    okBtn.Click += async (_, _) => await SubmitAndMarkAsync(itemId, "view-reply", PendingDock.ViewReplyPayload(view.SessionId, view.Id, id, "{\"confirmed\":true}"));
                    cancelBtn.Click += async (_, _) => await SubmitAndMarkAsync(itemId, "view-reply", PendingDock.ViewReplyPayload(view.SessionId, view.Id, id, "{\"confirmed\":false}"));
                    row.Children.Add(okBtn);
                    row.Children.Add(cancelBtn);
                    return row;
                }
            case "submit":
                {
                    var id = node.GetNonEmptyString("id") ?? "submit";
                    var btn = new Button { Content = node.GetString("label") ?? "提交", Style = (Style)Application.Current.Resources["AccentButtonStyle"] };
                    btn.Click += async (_, _) => await SubmitAndMarkAsync(itemId, "view-reply", PendingDock.ViewReplyPayload(view.SessionId, view.Id, id, EncodeInputs(inputs)));
                    return btn;
                }
            default:
                return new TextBlock { Text = $"[{type}]", Opacity = 0.7 };
        }
    }

    private UIElement BuildLearningBody(string itemId, PendingDock.Payload.Learning l)
    {
        var panel = new StackPanel { Spacing = 8, Padding = new Thickness(8) };
        if (!string.IsNullOrWhiteSpace(l.Why)) panel.Children.Add(new TextBlock { Text = l.Why, TextWrapping = TextWrapping.Wrap });
        if (!string.IsNullOrWhiteSpace(l.Content)) panel.Children.Add(new TextBlock { Text = l.Content, FontSize = 12, TextWrapping = TextWrapping.Wrap, IsTextSelectionEnabled = true });
        var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
        var ok = new Button { Content = "批准学习", Style = (Style)Application.Current.Resources["AccentButtonStyle"] };
        var no = new Button { Content = "拒绝" };
        ok.Click += async (_, _) => await SubmitAndMarkAsync(itemId, "learning-answer", PendingDock.LearningAnswerPayload(l.BotId, l.Id, true));
        no.Click += async (_, _) => await SubmitAndMarkAsync(itemId, "learning-answer", PendingDock.LearningAnswerPayload(l.BotId, l.Id, false));
        row.Children.Add(ok);
        row.Children.Add(no);
        panel.Children.Add(row);
        return panel;
    }

    private UIElement BuildConnectorBody(string itemId, PendingDock.Payload.Connector c)
    {
        var panel = new StackPanel { Spacing = 8, Padding = new Thickness(8) };
        panel.Children.Add(new TextBlock { Text = c.Reason ?? $"需要连接 {c.Name}", TextWrapping = TextWrapping.Wrap });
        var cancel = new Button { Content = "取消请求" };
        cancel.Click += async (_, _) => await SubmitAndMarkAsync(itemId, "connector-request-cancel", PendingDock.ConnectorCancelPayload(c.Id));
        panel.Children.Add(cancel);
        return panel;
    }

    private UIElement BuildHandoffBody(string itemId, PendingDock.Payload.Handoff h)
    {
        var panel = new StackPanel { Spacing = 8, Padding = new Thickness(8) };
        panel.Children.Add(new TextBlock { Text = h.Note ?? "Bot 等待浏览器交接完成", TextWrapping = TextWrapping.Wrap });
        var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
        var done = new Button { Content = "已完成", Style = (Style)Application.Current.Resources["AccentButtonStyle"] };
        var skip = new Button { Content = "跳过" };
        done.Click += async (_, _) => await SubmitAndMarkAsync(itemId, "browser-give-back", PendingDock.BrowserGiveBackPayload(h.BotId, h.CallId, "done"));
        skip.Click += async (_, _) => await SubmitAndMarkAsync(itemId, "browser-give-back", PendingDock.BrowserGiveBackPayload(h.BotId, h.CallId, "skip"));
        row.Children.Add(done);
        row.Children.Add(skip);
        panel.Children.Add(row);
        return panel;
    }

    private UIElement BuildMailBody(string itemId, PendingDock.Payload.Mail m)
    {
        var panel = new StackPanel { Spacing = 8, Padding = new Thickness(8) };
        panel.Children.Add(new TextBlock { Text = $"收件人：{m.To ?? "-"} · 主题：{m.Subject}", TextWrapping = TextWrapping.Wrap });
        if (!string.IsNullOrWhiteSpace(m.Preview)) panel.Children.Add(new TextBlock { Text = m.Preview, Opacity = 0.8, TextWrapping = TextWrapping.Wrap });
        var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
        var ok = new Button { Content = "允许发送", Style = (Style)Application.Current.Resources["AccentButtonStyle"] };
        var no = new Button { Content = "取消发送" };
        ok.Click += async (_, _) => await SubmitAndMarkAsync(itemId, "mail-send-answer", PendingDock.MailSendAnswerPayload(m.Id, true));
        no.Click += async (_, _) => await SubmitAndMarkAsync(itemId, "mail-send-answer", PendingDock.MailSendAnswerPayload(m.Id, false));
        row.Children.Add(ok);
        row.Children.Add(no);
        panel.Children.Add(row);
        return panel;
    }

    private async Task SubmitAndMarkAsync(string itemId, string endpoint, string payloadJson)
    {
        if (_controller is null) return;
        var res = await _controller.CallBotActionAsync(endpoint, payloadJson);
        if (res is DsbotApi.Result.Ok)
        {
            _answered.Add(itemId);
            _items = _items.Where(i => i.Id != itemId).ToList();
            if (_items.Count == 0) DockRoot.Visibility = Visibility.Collapsed;
            else RenderItems();
            await _controller.RefreshStateAsync();
        }
    }

    private static string EncodeInputs(Dictionary<string, object> inputs)
    {
        var pairs = inputs.Select(kv =>
        {
            var valJson = kv.Value switch
            {
                bool b => b ? "true" : "false",
                double d => d.ToString(System.Globalization.CultureInfo.InvariantCulture),
                int i => i.ToString(System.Globalization.CultureInfo.InvariantCulture),
                string s => JsonString.Of(s),
                _ => JsonString.Of(kv.Value?.ToString() ?? "")
            };
            return $"{JsonString.Of(kv.Key)}:{valJson}";
        });
        return "{" + string.Join(",", pairs) + "}";
    }
}
