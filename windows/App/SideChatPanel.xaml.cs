using Dsh.Core;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;

namespace Dsh.App;

public sealed partial class SideChatPanel : UserControl
{
    private WindowsSessionController? _controller;
    private Func<string>? _snapshotProvider;
    private string? _botId;
    private string? _sessionId;
    private DshJsonObject? _stateRaw;

    public SideChatPanel()
    {
        InitializeComponent();
    }

    public void Bind(WindowsSessionController controller, Func<string> snapshotProvider)
    {
        _controller = controller;
        _snapshotProvider = snapshotProvider;
    }

    public void Update(DshJsonObject? stateRaw, string? botId, string? sessionId)
    {
        _stateRaw = stateRaw;
        _botId = botId;
        _sessionId = sessionId;
        var hasBot = !string.IsNullOrEmpty(botId);
        NewSideButton.IsEnabled = hasBot;
        SideAskButton.IsEnabled = hasBot;
        SideInputBox.IsEnabled = hasBot;
        RenderSessions();
    }

    public async Task FocusAndOptionalAskAsync(string? question)
    {
        if (!string.IsNullOrWhiteSpace(question))
        {
            SideInputBox.Text = question;
            await AskCurrentAsync();
        }
        else
        {
            SideInputBox.Focus(FocusState.Programmatic);
        }
    }

    private void RenderSessions()
    {
        SessionsStack.Children.Clear();
        var items = SideChat.DecodeForBot(_stateRaw, _botId);
        if (items.Count == 0)
        {
            SessionsStack.Children.Add(new TextBlock
            {
                Text = string.IsNullOrEmpty(_botId) ? "请先选择一个 Bot 私聊。" : "暂无旁路会话，在下方输入即可提问。",
                FontSize = 12,
                Opacity = 0.7,
                TextWrapping = TextWrapping.Wrap
            });
            return;
        }

        foreach (var qa in items)
        {
            var card = new StackPanel { Spacing = 6 };
            card.Children.Add(new TextBlock { Text = $"问：{qa.Question}", FontWeight = Microsoft.UI.Text.FontWeights.SemiBold, TextWrapping = TextWrapping.Wrap, IsTextSelectionEnabled = true });
            if (qa.Working)
            {
                card.Children.Add(new TextBlock { Text = "回答生成中（未运行工具）...", FontSize = 12, Opacity = 0.78 });
            }
            if (!string.IsNullOrWhiteSpace(qa.Answer))
            {
                card.Children.Add(MarkdownRenderer.Build(qa.Answer));
            }
            var actions = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 6 };
            var capturedId = qa.Id;
            if (qa.Working)
            {
                var cancelBtn = new Button { Content = "取消", FontSize = 11, Padding = new Thickness(8, 2, 8, 2) };
                cancelBtn.Click += async (_, _) =>
                {
                    if (_controller is not null)
                    {
                        await _controller.CallBotActionAsync("side-cancel", SideChat.Cancel(capturedId));
                        await _controller.RefreshStateAsync();
                    }
                };
                actions.Children.Add(cancelBtn);
            }
            var closeBtn = new Button { Content = "关闭会话", FontSize = 11, Padding = new Thickness(8, 2, 8, 2) };
            closeBtn.Click += async (_, _) =>
            {
                if (_controller is not null)
                {
                    await _controller.CallBotActionAsync("side-close", SideChat.Close(capturedId));
                    await _controller.RefreshStateAsync();
                }
            };
            actions.Children.Add(closeBtn);
            card.Children.Add(actions);

            SessionsStack.Children.Add(new Border
            {
                Padding = new Thickness(10),
                CornerRadius = new CornerRadius(6),
                BorderBrush = (Microsoft.UI.Xaml.Media.Brush)Application.Current.Resources["CardStrokeColorDefaultBrush"],
                BorderThickness = new Thickness(1),
                Child = card
            });
        }
    }

    private async void OnNewSideClick(object sender, RoutedEventArgs e)
    {
        if (_controller is null || string.IsNullOrEmpty(_sessionId)) return;
        await _controller.CallBotActionAsync("side-new", SideChat.NewSide(_sessionId));
        await _controller.RefreshStateAsync();
    }

    private async void OnAskClick(object sender, RoutedEventArgs e) => await AskCurrentAsync();

    private async Task AskCurrentAsync()
    {
        if (_controller is null || string.IsNullOrEmpty(_sessionId)) return;
        var text = SideInputBox.Text.Trim();
        if (text.Length == 0) return;
        SideInputBox.Text = "";
        var snapJson = _snapshotProvider?.Invoke();
        await _controller.CallBotActionAsync("side-ask", SideChat.AskRecent(_sessionId, text, snapJson));
        await _controller.RefreshStateAsync();
    }
}
