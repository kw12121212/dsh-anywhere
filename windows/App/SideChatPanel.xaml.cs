using Dsh.Core;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;

namespace Dsh.App;

public sealed partial class SideChatPanel : UserControl
{
    private readonly UnifiedComposerControl _composer;
    private WindowsSessionController? _controller;
    private Func<string>? _snapshotProvider;
    private string? _botId;
    private string? _sessionId;
    private DshJsonObject? _stateRaw;

    public SideChatPanel()
    {
        InitializeComponent();
        _composer = new UnifiedComposerControl(
            showAttachButton: false,
            sendLabel: I18n.Tr("提问", "Ask"),
            maxInputHeight: 96)
        {
            CustomPlaceholder = I18n.Tr("向当前 Bot 旁路提问...", "Ask a side question...")
        };
        _composer.SetInputEnabled(false);
        _composer.SendRequested += () => _ = AskCurrentAsync();
        SideComposerSlot.Content = _composer;
    }

    public void Bind(WindowsSessionController controller, Func<string> snapshotProvider)
    {
        _controller = controller;
        _snapshotProvider = snapshotProvider;
    }

    public void UpdatePreferences(bool enterToSend)
    {
        _composer.EnterToSend = enterToSend;
        ApplyLocalization();
    }

    public void ApplyLocalization()
    {
        SideTitleText.Text = I18n.Tr("Side chat 旁路提问", "Side chat");
        SideHintText.Text = I18n.Tr("不运行任何工具、不打断主聊天工作、不接受附件。", "Runs no tools, does not interrupt main work, no attachments.");
        NewSideButton.Content = I18n.Tr("新建", "New");
        _composer.SetLabels(
            I18n.Tr("提问", "Ask"),
            I18n.Tr("向当前 Bot 旁路提问...", "Ask a side question..."));
        RenderSessions();
    }

    public void Update(DshJsonObject? stateRaw, string? botId, string? sessionId)
    {
        _stateRaw = stateRaw;
        _botId = botId;
        _sessionId = sessionId;
        var hasBot = !string.IsNullOrEmpty(botId);
        NewSideButton.IsEnabled = hasBot;
        _composer.SetInputEnabled(hasBot);
        RenderSessions();
    }

    public async Task FocusAndOptionalAskAsync(string? question)
    {
        if (!string.IsNullOrWhiteSpace(question))
        {
            _composer.Text = question;
            await AskCurrentAsync();
        }
        else
        {
            _composer.FocusInput();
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
                Text = string.IsNullOrEmpty(_botId)
                    ? I18n.Tr("请先选择一个 Bot 私聊。", "Select a Bot chat first.")
                    : I18n.Tr("暂无旁路会话，在下方输入即可提问。", "No side chat yet. Type below to ask."),
                FontSize = 12,
                Opacity = 0.7,
                TextWrapping = TextWrapping.Wrap
            });
            return;
        }

        foreach (var qa in items)
        {
            var card = new StackPanel { Spacing = 6 };
            card.Children.Add(new TextBlock
            {
                Text = $"{I18n.Tr("问：", "Q: ")}{qa.Question}",
                FontWeight = Microsoft.UI.Text.FontWeights.SemiBold,
                TextWrapping = TextWrapping.Wrap,
                IsTextSelectionEnabled = true
            });
            if (qa.Working)
            {
                card.Children.Add(new TextBlock
                {
                    Text = I18n.Tr("回答生成中（未运行工具）...", "Answering (no tools)..."),
                    FontSize = 12,
                    Opacity = 0.78
                });
            }
            if (!string.IsNullOrWhiteSpace(qa.Answer))
            {
                card.Children.Add(MarkdownRenderer.Build(qa.Answer));
            }
            var actions = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 6 };
            var capturedId = qa.Id;
            if (qa.Working)
            {
                var cancelBtn = new Button { Content = I18n.Tr("取消", "Cancel"), FontSize = 11, Padding = new Thickness(8, 2, 8, 2) };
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
            var closeBtn = new Button { Content = I18n.Tr("关闭会话", "Close"), FontSize = 11, Padding = new Thickness(8, 2, 8, 2) };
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

            var border = new Border
            {
                Padding = new Thickness(10),
                CornerRadius = new CornerRadius(DesignTokens.Radius.Md),
                BorderBrush = ThemeColorHelper.ThemeBrush("CardStrokeColorDefaultBrush"),
                BorderThickness = new Thickness(1),
                Child = card
            };
            var flyout = new MenuFlyout();
            var copyQ = new MenuFlyoutItem { Text = I18n.Tr("复制回答", "Copy answer"), Icon = new SymbolIcon(Symbol.Copy) };
            var ansText = string.IsNullOrWhiteSpace(qa.Answer) ? qa.Question : qa.Answer;
            copyQ.Click += (_, _) => MarkdownRenderer.CopyTextToClipboard(ansText);
            flyout.Items.Add(copyQ);
            border.ContextFlyout = flyout;

            SessionsStack.Children.Add(border);
        }
    }

    private async void OnNewSideClick(object sender, RoutedEventArgs e)
    {
        if (_controller is null || string.IsNullOrEmpty(_sessionId)) return;
        await _controller.CallBotActionAsync("side-new", SideChat.NewSide(_sessionId));
        await _controller.RefreshStateAsync();
    }

    private async Task AskCurrentAsync()
    {
        if (_controller is null || string.IsNullOrEmpty(_sessionId)) return;
        var text = _composer.Text.Trim();
        if (text.Length == 0) return;
        _composer.Text = "";
        var snapJson = _snapshotProvider?.Invoke();
        await _controller.CallBotActionAsync("side-ask", SideChat.AskRecent(_sessionId, text, snapJson));
        await _controller.RefreshStateAsync();
    }
}
