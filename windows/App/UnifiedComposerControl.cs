using Dsh.Core;
using Microsoft.UI.Input;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Windows.System;
using Windows.UI.Core;

namespace Dsh.App;

/// <summary>
/// 聊天与 Side chat 共享的多行输入控件（windows-chat-composer）：
/// 自动增高至 MaxInputHeight 后滚动、占位符随 enterToSend 更新、
/// Enter/Shift+Enter/Ctrl+Enter 严格遵守 enterToSend 偏好、
/// 空文本且无就绪附件时自动禁用发送按钮。
/// </summary>
public sealed class UnifiedComposerControl : Grid
{
    private readonly Button? _attachButton;
    private readonly TextBox _inputBox;
    private readonly Button _sendButton;

    private bool _enterToSend = true;
    private bool _hasExternalPayload;
    private bool _inputEnabled = true;

    public event Action? SendRequested;
    public event Action? AttachRequested;
    public event Action<string>? InputTextChanged;
    public event Func<Task<bool>>? PasteImageRequested;

    public string Text
    {
        get => _inputBox.Text;
        set
        {
            _inputBox.Text = value;
            UpdateSendEnabled();
        }
    }

    public int SelectionStart
    {
        get => _inputBox.SelectionStart;
        set => _inputBox.SelectionStart = value;
    }

    public bool EnterToSend
    {
        get => _enterToSend;
        set
        {
            _enterToSend = value;
            UpdateDefaultPlaceholder();
        }
    }

    public bool HasExternalPayload
    {
        get => _hasExternalPayload;
        set
        {
            _hasExternalPayload = value;
            UpdateSendEnabled();
        }
    }

    public string? CustomPlaceholder { get; set; }

    public UnifiedComposerControl(
        bool showAttachButton = true,
        string? sendLabel = null,
        double maxInputHeight = 140)
    {
        ColumnSpacing = DesignTokens.Spacing.Sm;
        if (showAttachButton)
        {
            ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

            _attachButton = new Button
            {
                Content = new SymbolIcon(Symbol.Attach),
                VerticalAlignment = VerticalAlignment.Bottom,
                Padding = new Thickness(10, 8, 10, 8)
            };
            ToolTipService.SetToolTip(_attachButton, I18n.Tr("选择图片或文件（支持拖放或 Ctrl+V 粘贴图片）", "Attach files or images (drag & drop or Ctrl+V)"));
            AutomationProperties.SetName(_attachButton, I18n.Tr("添加附件", "Attach file"));
            _attachButton.Click += (_, _) => AttachRequested?.Invoke();
            SetColumn(_attachButton, 0);
            Children.Add(_attachButton);
        }
        else
        {
            ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        }

        _inputBox = new TextBox
        {
            AcceptsReturn = true,
            TextWrapping = TextWrapping.Wrap,
            MaxHeight = maxInputHeight,
            HorizontalAlignment = HorizontalAlignment.Stretch
        };
        ScrollViewer.SetVerticalScrollBarVisibility(_inputBox, ScrollBarVisibility.Auto);
        _inputBox.TextChanged += OnInputTextChanged;
        _inputBox.PreviewKeyDown += OnInputPreviewKeyDown;
        SetColumn(_inputBox, showAttachButton ? 1 : 0);
        Children.Add(_inputBox);

        _sendButton = new Button
        {
            Content = sendLabel ?? I18n.Tr("发送", "Send"),
            Style = (Style)Application.Current.Resources["AccentButtonStyle"],
            VerticalAlignment = VerticalAlignment.Bottom,
            IsEnabled = false
        };
        AutomationProperties.SetName(_sendButton, sendLabel ?? I18n.Tr("发送消息", "Send message"));
        _sendButton.Click += (_, _) => TryTriggerSend();
        SetColumn(_sendButton, showAttachButton ? 2 : 1);
        Children.Add(_sendButton);

        UpdateDefaultPlaceholder();
    }

    public void SetInputEnabled(bool enabled)
    {
        _inputEnabled = enabled;
        _inputBox.IsEnabled = enabled;
        if (_attachButton is not null) _attachButton.IsEnabled = enabled;
        UpdateSendEnabled();
    }

    public void SetLabels(string sendLabel, string? placeholder = null)
    {
        _sendButton.Content = sendLabel;
        AutomationProperties.SetName(_sendButton, sendLabel);
        if (_attachButton is not null)
        {
            ToolTipService.SetToolTip(_attachButton, I18n.Tr("选择图片或文件（支持拖放或 Ctrl+V 粘贴图片）", "Attach files or images (drag & drop or Ctrl+V)"));
            AutomationProperties.SetName(_attachButton, I18n.Tr("添加附件", "Attach file"));
        }
        CustomPlaceholder = placeholder;
        UpdateDefaultPlaceholder();
    }

    /// <summary>给输入框一个固定的可读名称：占位符会随回车发送的偏好变化，像素聊天面板用它的消息输入框名称。</summary>
    public void SetInputName(string name) => AutomationProperties.SetName(_inputBox, name);

    public void FocusInput() => _inputBox.Focus(FocusState.Programmatic);

    private void UpdateDefaultPlaceholder()
    {
        if (!string.IsNullOrEmpty(CustomPlaceholder))
        {
            _inputBox.PlaceholderText = CustomPlaceholder;
            return;
        }
        _inputBox.PlaceholderText = _enterToSend
            ? I18n.Tr("输入消息（Enter 发送，Shift+Enter 换行）", "Type a message (Enter to send, Shift+Enter for newline)")
            : I18n.Tr("输入消息（Ctrl+Enter 发送，Enter 换行）", "Type a message (Ctrl+Enter to send, Enter for newline)");
    }

    private void UpdateSendEnabled()
    {
        var hasText = !string.IsNullOrWhiteSpace(_inputBox.Text);
        _sendButton.IsEnabled = _inputEnabled && (hasText || _hasExternalPayload);
    }

    private void OnInputTextChanged(object sender, TextChangedEventArgs e)
    {
        UpdateSendEnabled();
        InputTextChanged?.Invoke(_inputBox.Text);
    }

    private async void OnInputPreviewKeyDown(object sender, KeyRoutedEventArgs e)
    {
        var ctrl = InputKeyboardSource.GetKeyStateForCurrentThread(VirtualKey.Control).HasFlag(CoreVirtualKeyStates.Down);
        if (ctrl && e.Key == VirtualKey.V && PasteImageRequested is not null)
        {
            if (await PasteImageRequested.Invoke())
            {
                e.Handled = true;
                return;
            }
        }
        if (e.Key != VirtualKey.Enter) return;
        var shift = InputKeyboardSource.GetKeyStateForCurrentThread(VirtualKey.Shift).HasFlag(CoreVirtualKeyStates.Down);
        var shouldSend = _enterToSend ? !shift : ctrl;
        if (shouldSend)
        {
            e.Handled = true;
            TryTriggerSend();
        }
    }

    private void TryTriggerSend()
    {
        if (!_sendButton.IsEnabled) return;
        SendRequested?.Invoke();
    }
}
