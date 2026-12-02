using System.Runtime.InteropServices.WindowsRuntime;
using Dsh.Core;
using Microsoft.UI;
using Microsoft.UI.Input;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Media.Imaging;
using Windows.ApplicationModel.DataTransfer;
using Windows.Graphics.Imaging;
using Windows.Storage;
using Windows.Storage.Pickers;
using Windows.Storage.Streams;
using Windows.System;
using Windows.UI.Core;
using WinRT.Interop;

namespace Dsh.App;

public sealed partial class BotChatView : UserControl
{
    private enum UploadState { Uploading, Ready, Failed }

    private sealed class PendingAttachment(string name, string? mediaType, byte[] bytes)
    {
        public string Id { get; } = Guid.NewGuid().ToString("N");
        public string Name { get; } = name;
        public string? MediaType { get; } = mediaType;
        public byte[] Bytes { get; } = bytes;
        public UploadState State { get; set; } = UploadState.Uploading;
        public string? ReceiptId { get; set; }
    }

    private readonly ChatCache<ChatRender.Item> _cache = new();
    private readonly ScrollMemory _scrollMemory = new();
    private readonly Outbox _outbox = new();
    private readonly ChatRender.StreamBuffer _streamBuffer = new();
    private readonly List<PendingAttachment> _pendingAttachments = [];
    private readonly PendingDockPanel _dockPanel = new();

    private WindowsSessionController? _controller;
    private OptimisticWriteCoordinator? _optimistic;
    private DshJsonObject? _latestStateRaw;
    private nint _hwnd;
    private string? _hostKey;
    private TeamHome.Entry? _currentEntry;
    private string? _currentSessionId;
    private string? _currentAnnouncement;
    private IReadOnlyList<string> _currentRoomRunning = [];
    private IReadOnlyDictionary<string, RoomChat.Speaker> _currentRoster = new Dictionary<string, RoomChat.Speaker>();
    private DshJsonValue? _cursor;
    private List<ChatRender.Item> _items = [];
    private bool _enterToSend = true;
    private bool _isAtBottom = true;
    private int _unseenBelowCount;
    private bool _loadingEarlier;
    private bool _suppressPartSelection;
    private long _loadToken;

    public event Action<string?>? OpenSideChatRequested;
    public event Action? OpenProvidersRequested;

    public string BuildRecentMessagesSnapshot(int max = 5)
    {
        var messages = _items
            .OfType<ChatRender.Item.Message>()
            .Select(m => (m.Data.FromUser, m.Data.Markdown))
            .ToList();
        return SideChat.SnapshotOf(messages, max);
    }

    private async void OnQuickModelClick(object sender, RoutedEventArgs e)
    {
        if (_controller is null || _optimistic is null || _currentEntry is null || _currentEntry.Kind != TeamHome.EntryKind.Bot || XamlRoot is null) return;
        await BotGroupManageDialogs.ShowQuickModelSwitchAsync(XamlRoot, _controller, _optimistic, _latestStateRaw, _currentEntry.Id);
    }

    private void OnOpenSideChatClick(object sender, RoutedEventArgs e) => OpenSideChatRequested?.Invoke(null);

    public BotChatView()
    {
        InitializeComponent();
        DockSlot.Content = _dockPanel;
    }

    public void BindController(WindowsSessionController controller, nint hwnd = 0, OptimisticWriteCoordinator? optimistic = null)
    {
        _controller = controller;
        _hwnd = hwnd;
        _optimistic = optimistic;
        _dockPanel.BindController(controller);
    }

    public void UpdateStateRaw(DshJsonObject? stateRaw)
    {
        _latestStateRaw = stateRaw;
        _currentRoster = RoomChat.Roster(stateRaw);
        RefreshDock();
        RefreshStatusBars();
    }

    private void RefreshDock()
    {
        if (_currentEntry is null)
        {
            _dockPanel.Update(null, new HashSet<string>(), null, null);
            return;
        }
        var sessions = new HashSet<string>(StringComparer.Ordinal);
        if (_currentSessionId is not null) sessions.Add(_currentSessionId);
        if (_currentEntry.SessionId is not null) sessions.Add(_currentEntry.SessionId);
        foreach (var p in _currentEntry.PartsList) sessions.Add(p);
        var isRoom = _currentEntry.Kind == TeamHome.EntryKind.Room;
        _dockPanel.Update(_latestStateRaw, sessions, isRoom ? null : _currentEntry.Id, isRoom ? _currentEntry.Id : null);
    }

    public void UpdatePreferences(bool enterToSend, string? hostKey)
    {
        _enterToSend = enterToSend;
        _hostKey = hostKey;
        ComposerBox.PlaceholderText = enterToSend
            ? "输入消息（Enter 发送，Shift+Enter 换行）"
            : "输入消息（Ctrl+Enter 发送，Enter 换行）";
    }

    public async Task OpenTargetAsync(TeamHome.Entry entry, IReadOnlyDictionary<string, RoomChat.Speaker>? roster = null)
    {
        SaveCurrentScroll();
        var prevId = _currentEntry?.Id;
        _currentEntry = entry;
        _currentSessionId = entry.SessionId;
        _unseenBelowCount = 0;
        _streamBuffer.Settle();
        StreamingBubble.Visibility = Visibility.Collapsed;

        ChatHeaderTitle.Text = entry.Name;
        var isRoom = entry.Kind == TeamHome.EntryKind.Room;
        ChatHeaderSubtitle.Text = isRoom
            ? $"群聊 · {entry.MembersList.Count} 位成员{(entry.Working ? " · 工作中" : "")}"
            : $"{entry.Role ?? "Bot 私聊"}{(entry.Working ? " · 工作中" : "")}";

        RoomProgressButton.Visibility = isRoom ? Visibility.Visible : Visibility.Collapsed;
        StopMemberButton.Visibility = isRoom ? Visibility.Visible : Visibility.Collapsed;
        QuickModelButton.Visibility = isRoom ? Visibility.Collapsed : Visibility.Visible;
        SideChatButton.Visibility = isRoom ? Visibility.Collapsed : Visibility.Visible;
        NewPartButton.Visibility = isRoom ? Visibility.Collapsed : Visibility.Visible;
        ResumeButton.Visibility = isRoom ? Visibility.Collapsed : Visibility.Visible;
        StatsButton.Visibility = isRoom ? Visibility.Collapsed : Visibility.Visible;
        ExchangeButton.Visibility = isRoom ? Visibility.Collapsed : Visibility.Visible;
        _currentAnnouncement = null;
        _currentRoomRunning = [];
        MentionPopupBorder.Visibility = Visibility.Collapsed;
        PopulateParts(entry);

        var cacheKey = CurrentCacheKey();
        if (cacheKey is not null && _cache.Entry(cacheKey) is { } cached)
        {
            _items = cached.Items.ToList();
            _cursor = cached.Cursor;
            _currentSessionId = cached.SessionId ?? entry.SessionId;
            RenderMessages();
            RestoreSavedScroll(cacheKey);
        }
        else if (prevId != entry.Id)
        {
            _items = [];
            _cursor = null;
            RenderMessages();
        }

        RefreshDock();
        await RefreshCurrentChatAsync(roster);
    }

    public async Task RefreshCurrentChatAsync(IReadOnlyDictionary<string, RoomChat.Speaker>? roster = null)
    {
        if (_controller is null || _currentEntry is null) return;
        var entry = _currentEntry;
        var token = Interlocked.Increment(ref _loadToken);
        ShowNotice(null);

        if (entry.Kind == TeamHome.EntryKind.Room)
        {
            var roomPage = await _controller.FetchRoomChatPageAsync(entry.Id);
            if (token != _loadToken) return;
            if (roomPage is null)
            {
                ShowNotice("加载群聊记录失败，请稍后重试。");
                return;
            }
            _items = RoomChat.RenderRoom(roomPage, roster ?? _currentRoster).ToList();
            _cursor = roomPage.Cursor;
            _currentSessionId = entry.SessionId ?? entry.Id;
            _currentAnnouncement = roomPage.Announcement;
            _currentRoomRunning = roomPage.Running;
            RefreshStatusBars();
        }
        else
        {
            var page = await _controller.FetchChatPageAsync(entry.Id);
            if (token != _loadToken) return;
            if (page is null)
            {
                ShowNotice("加载聊天记录失败，请稍后重试。");
                return;
            }
            var rendered = ChatRender.Render(page);
            _items = rendered.Items.ToList();
            _cursor = rendered.Cursor;
            _currentSessionId = page.SessionId ?? entry.SessionId;
        }

        ReconcileOutboxFromItems();
        SaveCache();
        RenderMessages();
        if (_isAtBottom) ScrollToBottom();
    }

    public void OnChatFeedEvent(ChatFeedEvent ev)
    {
        if (_currentEntry is null) return;
        if (ev.SessionId is not null && _currentSessionId is not null && ev.SessionId != _currentSessionId)
        {
            return;
        }
        var obj = DshJson.Parse(ev.Data)?.AsObject;
        if (obj is null) return;

        if (ev.Event == "stream")
        {
            var phase = obj.GetNonEmptyString("phase");
            var text = obj.GetString("text");
            var attemptId = obj.GetNonEmptyString("attemptId");
            var updated = _streamBuffer.OnStream(_currentEntry.Id, _currentSessionId, attemptId, phase, text);
            if (updated is not null)
            {
                if (updated.Length > 0)
                {
                    StreamingBubble.Visibility = Visibility.Visible;
                    StreamingMarkdownHost.Content = MarkdownRenderer.Build(updated);
                }
                if (_isAtBottom) ScrollToBottom();
                else ShowJumpButton(incrementUnseen: false);
            }
            if (phase == "end")
            {
                var settled = _streamBuffer.Settle();
                StreamingBubble.Visibility = Visibility.Collapsed;
                if (!string.IsNullOrEmpty(settled))
                {
                    var decision = ChatRender.AppendBotMessage(_items, settled, null);
                    ApplyAppendDecision(decision);
                    SaveCache();
                    RenderMessages();
                    if (_isAtBottom) ScrollToBottom();
                    else ShowJumpButton(incrementUnseen: true);
                }
            }
            return;
        }

        if (ev.Event == "message")
        {
            var rawItem = new DsbotModels.ChatItem(
                obj.GetNonEmptyString("kind"),
                obj.GetString("text"),
                obj.GetLong("time"),
                obj.GetLong("seq"),
                obj.GetLong("turn"),
                obj);
            if (rawItem.Kind == "bot" && rawItem.Text is { } botText)
            {
                _streamBuffer.Settle();
                StreamingBubble.Visibility = Visibility.Collapsed;
                ApplyAppendDecision(ChatRender.AppendBotMessage(_items, botText, rawItem.Seq));
            }
            else if (ChatRender.RenderItem(rawItem) is { } rendered)
            {
                _items.Add(rendered);
            }
            ReconcileOutboxFromItems();
            SaveCache();
            RenderMessages();
            if (_isAtBottom) ScrollToBottom();
            else ShowJumpButton(incrementUnseen: true);
        }
    }

    private void ApplyAppendDecision(ChatRender.AppendDecision decision)
    {
        switch (decision)
        {
            case ChatRender.AppendDecision.Upgrade up when up.Index >= 0 && up.Index < _items.Count:
                _items[up.Index] = new ChatRender.Item.Message(up.Upgraded);
                break;
            case ChatRender.AppendDecision.Add add:
                _items.Add(add.NewItem);
                break;
        }
    }

    private void PopulateParts(TeamHome.Entry entry)
    {
        _suppressPartSelection = true;
        PartSelector.Items.Clear();
        if (entry.Kind == TeamHome.EntryKind.Bot && entry.PartsList.Count > 1)
        {
            for (var i = 0; i < entry.PartsList.Count; i++)
            {
                PartSelector.Items.Add(new ComboBoxItem { Content = $"分段 {i + 1}", Tag = entry.PartsList[i] });
            }
            var idx = entry.SessionId is not null ? entry.PartsList.ToList().IndexOf(entry.SessionId) : entry.PartsList.Count - 1;
            PartSelector.SelectedIndex = idx >= 0 ? idx : entry.PartsList.Count - 1;
            PartSelector.Visibility = Visibility.Visible;
        }
        else
        {
            PartSelector.Visibility = Visibility.Collapsed;
        }
        _suppressPartSelection = false;
    }

    private void RenderMessages()
    {
        LoadEarlierButton.Visibility = _cursor is not null ? Visibility.Visible : Visibility.Collapsed;
        MessagesStack.Children.Clear();
        foreach (var item in _items)
        {
            MessagesStack.Children.Add(BuildItemElement(item));
        }
        RenderOutbox();
    }

    private UIElement BuildItemElement(ChatRender.Item item)
    {
        switch (item)
        {
            case ChatRender.Item.Message m:
                {
                    var stack = new StackPanel { Spacing = 4 };
                    var label = m.Data.FromUser ? "你" : (m.Data.SpeakerName ?? _currentEntry?.Name ?? "Bot");
                    stack.Children.Add(new TextBlock { Text = label, FontSize = 11, Opacity = 0.7 });
                    stack.Children.Add(MarkdownRenderer.Build(m.Data.Markdown));
                    if (!string.IsNullOrEmpty(m.Data.WholeFileJson))
                    {
                        var wholeJson = m.Data.WholeFileJson;
                        var readMoreBtn = new Button { Content = "阅读全文", FontSize = 12, Padding = new Thickness(8, 3, 8, 3) };
                        readMoreBtn.Click += async (_, _) => await OpenFullTextDialogAsync(wholeJson);
                        stack.Children.Add(readMoreBtn);
                    }
                    return new Border
                    {
                        Padding = new Thickness(12),
                        CornerRadius = new CornerRadius(8),
                        HorizontalAlignment = m.Data.FromUser ? HorizontalAlignment.Right : HorizontalAlignment.Stretch,
                        MaxWidth = m.Data.FromUser ? 620 : double.PositiveInfinity,
                        Background = m.Data.FromUser
                            ? new SolidColorBrush(Windows.UI.Color.FromArgb(32, 77, 107, 254))
                            : (Brush)Application.Current.Resources["CardBackgroundFillColorDefaultBrush"],
                        BorderBrush = (Brush)Application.Current.Resources["CardStrokeColorDefaultBrush"],
                        BorderThickness = new Thickness(1),
                        Child = stack
                    };
                }
            case ChatRender.Item.Image img:
                {
                    var btn = new Button
                    {
                        Content = $"🖼 查看图片：{img.Data.Name ?? "图片"}",
                        HorizontalAlignment = HorizontalAlignment.Left
                    };
                    var captured = img.Data;
                    btn.Click += async (_, _) => await OpenImageViewerAsync(captured);
                    return btn;
                }
            case ChatRender.Item.PresentedFile pf:
                {
                    var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
                    row.Children.Add(new TextBlock { Text = $"📄 {pf.Name}", VerticalAlignment = VerticalAlignment.Center });
                    var openBtn = new Button { Content = "打开", FontSize = 12, Padding = new Thickness(8, 2, 8, 2) };
                    openBtn.Click += async (_, _) => await DownloadAndHandleFileAsync(pf, saveAs: false);
                    var saveBtn = new Button { Content = "另存为", FontSize = 12, Padding = new Thickness(8, 2, 8, 2) };
                    saveBtn.Click += async (_, _) => await DownloadAndHandleFileAsync(pf, saveAs: true);
                    row.Children.Add(openBtn);
                    row.Children.Add(saveBtn);
                    return new Border
                    {
                        Padding = new Thickness(10),
                        CornerRadius = new CornerRadius(6),
                        BorderBrush = (Brush)Application.Current.Resources["CardStrokeColorDefaultBrush"],
                        BorderThickness = new Thickness(1),
                        Child = row
                    };
                }
            case ChatRender.Item.FileAttachment fa:
                {
                    var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
                    row.Children.Add(new TextBlock { Text = $"📎 {fa.Name ?? "文件附件"}", VerticalAlignment = VerticalAlignment.Center });
                    var readBtn = new Button { Content = "阅读文本", FontSize = 12, Padding = new Thickness(8, 2, 8, 2) };
                    var refJson = fa.RefJson;
                    readBtn.Click += async (_, _) => await OpenFullTextDialogAsync(refJson);
                    row.Children.Add(readBtn);
                    return new Border
                    {
                        Padding = new Thickness(10),
                        CornerRadius = new CornerRadius(6),
                        BorderBrush = (Brush)Application.Current.Resources["CardStrokeColorDefaultBrush"],
                        BorderThickness = new Thickness(1),
                        Child = row
                    };
                }
            case ChatRender.Item.ToolCard t:
                return new Expander
                {
                    Header = $"工具：{t.Name ?? "步骤"}",
                    Content = new TextBlock { Text = t.Summary ?? "已执行", TextWrapping = TextWrapping.Wrap, IsTextSelectionEnabled = true },
                    HorizontalAlignment = HorizontalAlignment.Stretch,
                    IsExpanded = false
                };
            case ChatRender.Item.SystemLine s:
                return new TextBlock
                {
                    Text = s.Text ?? "",
                    FontSize = 12,
                    Opacity = 0.7,
                    HorizontalAlignment = HorizontalAlignment.Center,
                    TextWrapping = TextWrapping.Wrap
                };
            case ChatRender.Item.InteractiveCard ic:
                {
                    var ro = Cards.AsReadOnly(ic.Card);
                    var title = ro is Cards.Card.ReadOnly r ? r.Title : "交互卡片";
                    var body = ro is Cards.Card.ReadOnly r2 ? r2.Body : Cards.ReadOnlyHint;
                    var sp = new StackPanel { Spacing = 4 };
                    if (!string.IsNullOrEmpty(title)) sp.Children.Add(new TextBlock { Text = title, FontWeight = Microsoft.UI.Text.FontWeights.SemiBold });
                    sp.Children.Add(new TextBlock { Text = body, Opacity = 0.8, TextWrapping = TextWrapping.Wrap, IsTextSelectionEnabled = true });
                    return new Border
                    {
                        Padding = new Thickness(10),
                        CornerRadius = new CornerRadius(6),
                        BorderBrush = (Brush)Application.Current.Resources["CardStrokeColorDefaultBrush"],
                        BorderThickness = new Thickness(1),
                        Child = sp
                    };
                }
            case ChatRender.Item.Btw b:
                {
                    var row = new Grid { ColumnDefinitions = { new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) }, new ColumnDefinition { Width = GridLength.Auto } }, ColumnSpacing = 8 };
                    row.Children.Add(new TextBlock { Text = $"顺便一提（{b.From ?? "Bot"}）：{b.Text}", TextWrapping = TextWrapping.Wrap, IsTextSelectionEnabled = true, VerticalAlignment = VerticalAlignment.Center });
                    if (!string.IsNullOrEmpty(b.Id))
                    {
                        var delBtn = new Button { Content = "删除", FontSize = 11, Padding = new Thickness(8, 2, 8, 2) };
                        var capturedId = b.Id;
                        delBtn.Click += async (_, _) =>
                        {
                            if (_controller is not null)
                            {
                                await _controller.CallBotActionAsync("btw-delete", SideChat.BtwDelete(capturedId));
                                await RefreshCurrentChatAsync();
                            }
                        };
                        Grid.SetColumn(delBtn, 1);
                        row.Children.Add(delBtn);
                    }
                    return new Border
                    {
                        Padding = new Thickness(10),
                        CornerRadius = new CornerRadius(6),
                        Background = new SolidColorBrush(Windows.UI.Color.FromArgb(20, 128, 128, 128)),
                        Child = row
                    };
                }
            default:
                return new TextBlock { Text = "[附件条目]", FontSize = 12, Opacity = 0.72 };
        }
    }

    private void RenderOutbox()
    {
        OutboxStack.Children.Clear();
        var key = CurrentCacheKey();
        if (key is null) return;
        foreach (var entry in _outbox.Entries(key))
        {
            var stack = new StackPanel { Spacing = 4 };
            stack.Children.Add(new TextBlock { Text = entry.Display, TextWrapping = TextWrapping.Wrap });
            var footer = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
            var stateText = entry.State switch
            {
                Outbox.EntryState.Sending => "发送中...",
                Outbox.EntryState.Sent => "已发送，等待确认...",
                _ => "未发送"
            };
            footer.Children.Add(new TextBlock { Text = stateText, FontSize = 11, Opacity = 0.75, VerticalAlignment = VerticalAlignment.Center });
            if (entry.State == Outbox.EntryState.Failed)
            {
                var id = entry.Id;
                var retryBtn = new Button { Content = "重试", FontSize = 11, Padding = new Thickness(8, 2, 8, 2) };
                retryBtn.Click += async (_, _) => await RetryOutboxEntryAsync(id);
                var delBtn = new Button { Content = "删除", FontSize = 11, Padding = new Thickness(8, 2, 8, 2) };
                delBtn.Click += (_, _) => { _outbox.Remove(id); RenderOutbox(); };
                footer.Children.Add(retryBtn);
                footer.Children.Add(delBtn);
            }
            stack.Children.Add(footer);
            OutboxStack.Children.Add(new Border
            {
                Padding = new Thickness(10),
                CornerRadius = new CornerRadius(8),
                HorizontalAlignment = HorizontalAlignment.Right,
                MaxWidth = 560,
                Background = new SolidColorBrush(Windows.UI.Color.FromArgb(24, 255, 165, 0)),
                Child = stack
            });
        }
    }

    private void ReconcileOutboxFromItems()
    {
        var key = CurrentCacheKey();
        if (key is null) return;
        var rows = _items
            .OfType<ChatRender.Item.Message>()
            .Where(m => m.Data.FromUser)
            .Select(m => new Outbox.UserRow(m.Data.Seq, m.Data.Markdown))
            .ToList();
        _outbox.Reconcile(key, rows);
    }

    private long MaxKnownSeq() =>
        _items.OfType<ChatRender.Item.Message>().Select(m => m.Data.Seq ?? 0L).DefaultIfEmpty(0L).Max();

    private async Task SendComposerAsync()
    {
        if (_controller is null || _currentEntry is null) return;
        if (_pendingAttachments.Any(a => a.State == UploadState.Uploading))
        {
            ShowNotice("附件正在上传中，请稍候再发送。");
            return;
        }
        if (_pendingAttachments.Any(a => a.State == UploadState.Failed))
        {
            ShowNotice("存在上传失败的附件，请先重试或移除后再发送。");
            return;
        }
        var receipts = _pendingAttachments.Where(a => a.ReceiptId is not null).Select(a => a.ReceiptId!).ToList();
        var text = ComposerBox.Text.Trim();
        if (receipts.Count == 0 && _currentEntry.Kind == TeamHome.EntryKind.Bot && SideChat.TryParseSideCommand(text, out var sideQ))
        {
            ComposerBox.Text = "";
            OpenSideChatRequested?.Invoke(sideQ);
            return;
        }
        if (text.Length == 0 && receipts.Count == 0) return;

        var sessionId = _currentSessionId ?? _currentEntry.SessionId ?? _currentEntry.Id;
        var key = CurrentCacheKey();
        if (key is null) return;

        var display = receipts.Count > 0
            ? (text.Length > 0 ? $"{text}\n[已附 {receipts.Count} 个附件]" : $"[已附 {receipts.Count} 个附件]")
            : text;

        ComposerBox.Text = "";
        _pendingAttachments.Clear();
        RenderPendingAttachments();
        ShowNotice(null);

        var entry = _outbox.Add(key, text, display, receipts, window: MaxKnownSeq());
        RenderOutbox();
        ScrollToBottom();

        var ok = await _controller.SendWithReceiptsAsync(sessionId, receipts, text);
        _outbox.SetState(entry.Id, ok ? Outbox.EntryState.Sent : Outbox.EntryState.Failed);
        RenderOutbox();
    }

    private async Task RetryOutboxEntryAsync(long entryId)
    {
        if (_controller is null || _currentEntry is null) return;
        var entry = _outbox.Get(entryId);
        if (entry is null) return;
        var sessionId = _currentSessionId ?? _currentEntry.SessionId ?? _currentEntry.Id;
        _outbox.SetState(entryId, Outbox.EntryState.Sending);
        RenderOutbox();
        var ok = await _controller.SendWithReceiptsAsync(sessionId, entry.Receipts, entry.Text);
        _outbox.SetState(entryId, ok ? Outbox.EntryState.Sent : Outbox.EntryState.Failed);
        RenderOutbox();
    }

    private void OnComposerTextChanged(object sender, TextChangedEventArgs e)
    {
        if (_currentEntry?.Kind != TeamHome.EntryKind.Room)
        {
            MentionPopupBorder.Visibility = Visibility.Collapsed;
            return;
        }
        var query = ChatBars.ExtractMentionQuery(ComposerBox.Text);
        if (query is null)
        {
            MentionPopupBorder.Visibility = Visibility.Collapsed;
            return;
        }
        var roomMembers = _currentEntry.MembersList
            .Select(id => _currentRoster.TryGetValue(id, out var sp) ? sp : new RoomChat.Speaker(id, id, null))
            .ToList();
        var matches = ChatBars.FilterMentionCandidates(query, roomMembers);
        MentionListStack.Children.Clear();
        if (matches.Count == 0)
        {
            MentionPopupBorder.Visibility = Visibility.Collapsed;
            return;
        }
        foreach (var member in matches)
        {
            var name = member.Name ?? member.BotId ?? "Bot";
            var btn = new Button { Content = $"@{name}", FontSize = 12, Padding = new Thickness(8, 2, 8, 2) };
            btn.Click += (_, _) =>
            {
                ComposerBox.Text = ChatBars.InsertMention(ComposerBox.Text, name);
                ComposerBox.SelectionStart = ComposerBox.Text.Length;
                MentionPopupBorder.Visibility = Visibility.Collapsed;
                ComposerBox.Focus(FocusState.Programmatic);
            };
            MentionListStack.Children.Add(btn);
        }
        MentionPopupBorder.Visibility = Visibility.Visible;
    }

    private async void OnRoomProgressClick(object sender, RoutedEventArgs e)
    {
        if (_controller is null || _currentEntry is null) return;
        var res = await _controller.CallBotActionAsync("room-progress", RoomChat.RoomProgress(_currentEntry.Id));
        var text = res is DsbotApi.Result.Ok ok ? DshJson.Encode(ok.Value) : "读取群进度失败。";
        await ShowInfoDialogAsync("群进度", text);
    }

    private async void OnStopMemberClick(object sender, RoutedEventArgs e)
    {
        if (_controller is null || _currentEntry is null || XamlRoot is null) return;
        var candidates = _currentRoomRunning.Count > 0 ? _currentRoomRunning : _currentEntry.MembersList;
        if (candidates.Count == 0) return;
        var panel = new StackPanel { Spacing = 6 };
        var dlg = new ContentDialog { Title = "选择要停止工作的成员", Content = panel, CloseButtonText = "取消", XamlRoot = XamlRoot };
        foreach (var botId in candidates)
        {
            var name = _currentRoster.TryGetValue(botId, out var sp) && sp.Name is not null ? sp.Name : botId;
            var btn = new Button { Content = $"停止 {name}", HorizontalAlignment = HorizontalAlignment.Stretch };
            var capturedId = botId;
            btn.Click += async (_, _) =>
            {
                dlg.Hide();
                await _controller.CallBotActionAsync("stop-member-work", BotChatApi.StopMemberWorkPayload(capturedId, _currentEntry.Id));
            };
            panel.Children.Add(btn);
        }
        await dlg.ShowAsync();
    }

    private async void OnQuoteChatClick(object sender, RoutedEventArgs e)
    {
        if (_controller is null || XamlRoot is null) return;
        var entries = _controller.CurrentSnapshot.Team?.Sections.SelectMany(s => s.Entries).ToList() ?? [];
        if (entries.Count == 0) return;
        var panel = new StackPanel { Spacing = 6 };
        var dlg = new ContentDialog { Title = "引用其他聊天", Content = new ScrollViewer { MaxHeight = 360, Content = panel }, CloseButtonText = "取消", XamlRoot = XamlRoot };
        foreach (var entry in entries)
        {
            var excerpt = entry.Preview?.Text ?? entry.LastSummary ?? entry.Name;
            var btn = new Button { Content = $"{entry.Name}：{I18n.Clip(excerpt, 60)}", HorizontalAlignment = HorizontalAlignment.Stretch, HorizontalContentAlignment = HorizontalAlignment.Left };
            btn.Click += (_, _) =>
            {
                ComposerBox.Text = ChatBars.FormatQuotedChat(entry.Name, excerpt) + ComposerBox.Text;
                dlg.Hide();
            };
            panel.Children.Add(btn);
        }
        await dlg.ShowAsync();
    }

    private void RefreshStatusBars()
    {
        StatusBarsStack.Children.Clear();
        if (_currentEntry is null)
        {
            StatusBarsStack.Visibility = Visibility.Collapsed;
            return;
        }
        var isRoom = _currentEntry.Kind == TeamHome.EntryKind.Room;
        var botId = isRoom ? null : _currentEntry.Id;
        var roomId = isRoom ? _currentEntry.Id : null;

        if (isRoom && !string.IsNullOrWhiteSpace(_currentAnnouncement))
        {
            StatusBarsStack.Children.Add(new InfoBar { IsOpen = true, IsClosable = false, Severity = InfoBarSeverity.Informational, Title = "群公告", Message = _currentAnnouncement });
        }

        if (isRoom && ChatBars.GoalOf(_latestStateRaw, roomId) is { } goal)
        {
            var stageText = goal.Stages.Count > 0 ? $"（{goal.CompletedCount}/{goal.Stages.Count} 阶段完成）" : "";
            StatusBarsStack.Children.Add(new InfoBar { IsOpen = true, IsClosable = false, Severity = InfoBarSeverity.Informational, Title = $"群目标{stageText}", Message = goal.Title });
        }

        foreach (var task in ChatBars.TasksOf(_latestStateRaw, botId, roomId))
        {
            var row = new Grid { ColumnDefinitions = { new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) }, new ColumnDefinition { Width = GridLength.Auto } } };
            row.Children.Add(new TextBlock { Text = $"⚙ 后台任务：{task.Title} ({task.Status})", VerticalAlignment = VerticalAlignment.Center, TextTrimming = TextTrimming.CharacterEllipsis });
            var stopBtn = new Button { Content = "停止任务", FontSize = 11, Padding = new Thickness(8, 2, 8, 2) };
            var captured = task;
            stopBtn.Click += async (_, _) =>
            {
                if (_controller is not null)
                {
                    await _controller.CallBotActionAsync("bot-stop-task", ChatBars.BotStopTaskPayload(captured.BotId, captured.Id));
                    await _controller.RefreshStateAsync();
                }
            };
            Grid.SetColumn(stopBtn, 1);
            row.Children.Add(stopBtn);
            StatusBarsStack.Children.Add(new Border { Padding = new Thickness(8, 4, 8, 4), CornerRadius = new CornerRadius(6), BorderBrush = (Brush)Application.Current.Resources["CardStrokeColorDefaultBrush"], BorderThickness = new Thickness(1), Child = row });
        }

        foreach (var ask in ChatBars.ComputerAsksOf(_latestStateRaw, botId, roomId))
        {
            var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 6 };
            row.Children.Add(new TextBlock { Text = $"🖥 请求操控：{ask.AppName}", VerticalAlignment = VerticalAlignment.Center });
            var captured = ask;
            foreach (var (label, decision) in new[] { ("拒绝", "deny"), ("本次允许", "once"), ("总是允许", "always") })
            {
                var btn = new Button { Content = label, FontSize = 11, Padding = new Thickness(6, 2, 6, 2) };
                var dec = decision;
                btn.Click += async (_, _) =>
                {
                    if (_controller is not null)
                    {
                        await _controller.CallBotActionAsync("computer-app-answer", ChatBars.ComputerAppAnswerPayload(captured.Id, dec));
                        await _controller.RefreshStateAsync();
                    }
                };
                row.Children.Add(btn);
            }
            var stopComp = new Button { Content = "停止操控", FontSize = 11, Padding = new Thickness(6, 2, 6, 2) };
            stopComp.Click += async (_, _) =>
            {
                if (_controller is not null)
                {
                    await _controller.CallBotActionAsync("computer-stop", ChatBars.ComputerStopPayload(captured.BotId));
                    await _controller.RefreshStateAsync();
                }
            };
            row.Children.Add(stopComp);
            StatusBarsStack.Children.Add(new Border { Padding = new Thickness(8, 4, 8, 4), CornerRadius = new CornerRadius(6), BorderBrush = (Brush)Application.Current.Resources["CardStrokeColorDefaultBrush"], BorderThickness = new Thickness(1), Child = row });
        }

        if (ChatBars.RepairOf(_latestStateRaw, _currentSessionId) is { } repair)
        {
            var bar = new InfoBar { IsOpen = true, IsClosable = false, Severity = InfoBarSeverity.Error, Title = repair.Title, Message = repair.Guidance };
            if (repair.TopUp)
            {
                var topUpBtn = new Button { Content = "去充值" };
                topUpBtn.Click += (_, _) => _ = Launcher.LaunchUriAsync(new Uri(ChatBars.TopUpUrl));
                bar.ActionButton = topUpBtn;
            }
            else if (repair.FixInProviders)
            {
                var fixBtn = new Button { Content = "配置模型与 Key" };
                fixBtn.Click += (_, _) => OpenProvidersRequested?.Invoke();
                bar.ActionButton = fixBtn;
            }
            StatusBarsStack.Children.Add(bar);
        }

        StatusBarsStack.Visibility = StatusBarsStack.Children.Count > 0 ? Visibility.Visible : Visibility.Collapsed;
    }

    private async void OnSendClick(object sender, RoutedEventArgs e) => await SendComposerAsync();

    private async void OnComposerPreviewKeyDown(object sender, KeyRoutedEventArgs e)
    {
        var ctrl = InputKeyboardSource.GetKeyStateForCurrentThread(VirtualKey.Control).HasFlag(CoreVirtualKeyStates.Down);
        if (ctrl && e.Key == VirtualKey.V)
        {
            if (await TryPasteClipboardImageAsync())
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
            await SendComposerAsync();
        }
    }

    private async void OnPickAttachmentClick(object sender, RoutedEventArgs e)
    {
        if (_hwnd == 0) return;
        var picker = new FileOpenPicker();
        InitializeWithWindow.Initialize(picker, _hwnd);
        picker.FileTypeFilter.Add("*");
        var files = await picker.PickMultipleFilesAsync();
        if (files is null || files.Count == 0) return;
        foreach (var file in files)
        {
            await EnqueueStorageFileAsync(file);
        }
    }

    private void OnChatDragOver(object sender, DragEventArgs e)
    {
        if (e.DataView.Contains(StandardDataFormats.StorageItems))
        {
            e.AcceptedOperation = DataPackageOperation.Copy;
        }
    }

    private async void OnChatDrop(object sender, DragEventArgs e)
    {
        if (!e.DataView.Contains(StandardDataFormats.StorageItems)) return;
        var items = await e.DataView.GetStorageItemsAsync();
        foreach (var item in items)
        {
            if (item is StorageFile file)
            {
                await EnqueueStorageFileAsync(file);
            }
        }
    }

    private async Task<bool> TryPasteClipboardImageAsync()
    {
        try
        {
            var content = Clipboard.GetContent();
            if (!content.Contains(StandardDataFormats.Bitmap)) return false;
            var streamRef = await content.GetBitmapAsync();
            using var rawStream = await streamRef.OpenReadAsync();
            var pngBytes = await EncodeStreamToResizedPngAsync(rawStream);
            if (pngBytes.Length == 0) return false;
            await UploadAndTrackAttachmentAsync($"paste-{DateTimeOffset.UtcNow.ToUnixTimeSeconds()}.png", "image/png", pngBytes);
            return true;
        }
        catch
        {
            return false;
        }
    }

    private static async Task<byte[]> EncodeStreamToResizedPngAsync(IRandomAccessStream source)
    {
        var decoder = await BitmapDecoder.CreateAsync(source);
        var (w, h) = AttachmentLogic.ScaleLongEdge((int)decoder.PixelWidth, (int)decoder.PixelHeight);
        using var outStream = new InMemoryRandomAccessStream();
        var encoder = await BitmapEncoder.CreateAsync(BitmapEncoder.PngEncoderId, outStream);
        var transform = new BitmapTransform { ScaledWidth = (uint)w, ScaledHeight = (uint)h };
        var pixelData = await decoder.GetPixelDataAsync(
            BitmapPixelFormat.Bgra8, BitmapAlphaMode.Premultiplied, transform,
            ExifOrientationMode.RespectExifOrientation, ColorManagementMode.DoNotColorManage);
        encoder.SetPixelData(BitmapPixelFormat.Bgra8, BitmapAlphaMode.Premultiplied, (uint)w, (uint)h, 96, 96, pixelData.DetachPixelData());
        await encoder.FlushAsync();
        var buf = new byte[outStream.Size];
        outStream.Seek(0);
        await outStream.ReadAsync(buf.AsBuffer(), (uint)buf.Length, InputStreamOptions.None);
        return buf;
    }

    private async Task EnqueueStorageFileAsync(StorageFile file)
    {
        try
        {
            var isImage = file.ContentType.StartsWith("image/", StringComparison.OrdinalIgnoreCase);
            byte[] bytes;
            string mediaType = string.IsNullOrWhiteSpace(file.ContentType) ? "application/octet-stream" : file.ContentType;
            if (isImage)
            {
                using var stream = await file.OpenReadAsync();
                bytes = await EncodeStreamToResizedPngAsync(stream);
                mediaType = "image/png";
            }
            else
            {
                var buffer = await FileIO.ReadBufferAsync(file);
                bytes = buffer.ToArray();
            }
            await UploadAndTrackAttachmentAsync(file.Name, mediaType, bytes);
        }
        catch
        {
            ShowNotice($"读取文件 {file.Name} 失败。");
        }
    }

    private async Task UploadAndTrackAttachmentAsync(string name, string? mediaType, byte[] bytes)
    {
        var item = new PendingAttachment(name, mediaType, bytes);
        _pendingAttachments.Add(item);
        RenderPendingAttachments();
        await PerformUploadAsync(item);
    }

    private async Task PerformUploadAsync(PendingAttachment item)
    {
        if (_controller is null || _currentEntry is null)
        {
            item.State = UploadState.Failed;
            RenderPendingAttachments();
            return;
        }
        item.State = UploadState.Uploading;
        RenderPendingAttachments();
        var sessionId = _currentSessionId ?? _currentEntry.SessionId ?? _currentEntry.Id;
        var res = await _controller.UploadFileBinaryAsync(sessionId, item.Name, item.MediaType, item.Bytes);
        if (res is not null)
        {
            item.ReceiptId = res.ReceiptId;
            item.State = UploadState.Ready;
        }
        else
        {
            item.State = UploadState.Failed;
        }
        RenderPendingAttachments();
    }

    private void RenderPendingAttachments()
    {
        PendingAttachmentsBar.Children.Clear();
        PendingAttachmentsBar.Visibility = _pendingAttachments.Count > 0 ? Visibility.Visible : Visibility.Collapsed;
        foreach (var item in _pendingAttachments)
        {
            var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 6 };
            var status = item.State switch
            {
                UploadState.Uploading => "上传中",
                UploadState.Ready => "就绪",
                _ => "失败"
            };
            row.Children.Add(new TextBlock { Text = $"{item.Name} ({status})", FontSize = 12, VerticalAlignment = VerticalAlignment.Center });
            if (item.State == UploadState.Failed)
            {
                var captured = item;
                var retryBtn = new Button { Content = "重试", FontSize = 11, Padding = new Thickness(6, 1, 6, 1) };
                retryBtn.Click += async (_, _) => await PerformUploadAsync(captured);
                row.Children.Add(retryBtn);
            }
            var capturedDel = item;
            var removeBtn = new Button { Content = "×", FontSize = 11, Padding = new Thickness(6, 1, 6, 1) };
            removeBtn.Click += (_, _) => { _pendingAttachments.Remove(capturedDel); RenderPendingAttachments(); };
            row.Children.Add(removeBtn);

            PendingAttachmentsBar.Children.Add(new Border
            {
                Padding = new Thickness(8, 4, 8, 4),
                CornerRadius = new CornerRadius(6),
                BorderBrush = (Brush)Application.Current.Resources["CardStrokeColorDefaultBrush"],
                BorderThickness = new Thickness(1),
                Child = row
            });
        }
    }

    private async Task OpenImageViewerAsync(ChatRender.ImageData tapped)
    {
        if (_controller is null || _currentSessionId is null || XamlRoot is null) return;
        var (images, index) = ChatRender.Gallery(_items, tapped);
        var currentIndex = index;
        var imgControl = new Image { MaxHeight = 460, Stretch = Stretch.Uniform };
        var caption = new TextBlock { HorizontalAlignment = HorizontalAlignment.Center };

        async Task LoadCurrentAsync()
        {
            var target = images[currentIndex];
            caption.Text = $"{target.Name ?? "图片"}（{currentIndex + 1}/{images.Count}）";
            if (target.AttachmentRefJson is not null)
            {
                var payload = await _controller.FetchImageAsync(_currentSessionId, target.AttachmentRefJson, preview: false);
                if (payload is not null && !string.IsNullOrEmpty(payload.DataBase64))
                {
                    var bytes = Convert.FromBase64String(payload.DataBase64);
                    using var ms = new InMemoryRandomAccessStream();
                    await ms.WriteAsync(bytes.AsBuffer());
                    ms.Seek(0);
                    var bmp = new BitmapImage();
                    await bmp.SetSourceAsync(ms);
                    imgControl.Source = bmp;
                }
            }
        }

        var navRow = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Center, Spacing = 8 };
        var prevBtn = new Button { Content = "上一张", IsEnabled = images.Count > 1 };
        var nextBtn = new Button { Content = "下一张", IsEnabled = images.Count > 1 };
        prevBtn.Click += async (_, _) => { currentIndex = (currentIndex - 1 + images.Count) % images.Count; await LoadCurrentAsync(); };
        nextBtn.Click += async (_, _) => { currentIndex = (currentIndex + 1) % images.Count; await LoadCurrentAsync(); };
        navRow.Children.Add(prevBtn);
        navRow.Children.Add(nextBtn);

        var panel = new StackPanel { Spacing = 10 };
        panel.Children.Add(caption);
        panel.Children.Add(imgControl);
        panel.Children.Add(navRow);

        await LoadCurrentAsync();
        var dlg = new ContentDialog { Title = "图片查看", Content = panel, CloseButtonText = "关闭", XamlRoot = XamlRoot };
        await dlg.ShowAsync();
    }

    private async Task DownloadAndHandleFileAsync(ChatRender.Item.PresentedFile pf, bool saveAs)
    {
        if (_controller is null) return;
        ShowNotice($"正在下载 {pf.Name}...");
        var (ok, name, bytes, error) = await _controller.DownloadPresentedFileAsync(pf.SessionId, pf.Seq, pf.Index);
        if (!ok || bytes is null)
        {
            ShowNotice($"下载失败：{error ?? "未知错误"}");
            return;
        }
        ShowNotice(null);

        if (saveAs && _hwnd != 0)
        {
            var picker = new FileSavePicker { SuggestedFileName = name };
            InitializeWithWindow.Initialize(picker, _hwnd);
            var ext = Path.GetExtension(name);
            picker.FileTypeChoices.Add("文件", [string.IsNullOrEmpty(ext) ? ".bin" : ext]);
            var savedFile = await picker.PickSaveFileAsync();
            if (savedFile is not null)
            {
                await FileIO.WriteBytesAsync(savedFile, bytes);
            }
            return;
        }

        var tempDir = Path.Combine(Path.GetTempPath(), "dsh-anywhere-files");
        Directory.CreateDirectory(tempDir);
        var safeName = string.Join("_", name.Split(Path.GetInvalidFileNameChars()));
        var tempPath = Path.Combine(tempDir, $"{Guid.NewGuid():N}-{safeName}");
        await File.WriteAllBytesAsync(tempPath, bytes);
        var storageFile = await StorageFile.GetFileFromPathAsync(tempPath);
        await Launcher.LaunchFileAsync(storageFile);
    }

    private async Task OpenFullTextDialogAsync(string attachmentJson)
    {
        if (_controller is null || _currentSessionId is null) return;
        var res = await _controller.ReadFileTextAsync(_currentSessionId, attachmentJson);
        await ShowInfoDialogAsync(res?.Name ?? "全文内容", res?.Text ?? "无法读取文件全文内容。");
    }

    private async void OnLoadEarlierClick(object sender, RoutedEventArgs e)
    {
        if (_loadingEarlier || _controller is null || _cursor is null || _currentSessionId is null) return;
        _loadingEarlier = true;
        LoadEarlierButton.IsEnabled = false;
        try
        {
            var earlier = await _controller.FetchEarlierAsync(_currentSessionId, _cursor);
            if (earlier is not null)
            {
                var rendered = ChatRender.Render(earlier);
                _items.InsertRange(0, rendered.Items);
                _cursor = rendered.Cursor;
                SaveCache();
                RenderMessages();
            }
        }
        finally
        {
            _loadingEarlier = false;
            LoadEarlierButton.IsEnabled = true;
        }
    }

    private async void OnPartSelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (_suppressPartSelection || _controller is null || _currentEntry is null) return;
        if (PartSelector.SelectedItem is ComboBoxItem { Tag: string partId })
        {
            await _controller.CallBotActionAsync("bot-open-part", BotChatApi.BotOpenPartPayload(_currentEntry.Id, partId));
            InvalidateCache();
            await RefreshCurrentChatAsync();
        }
    }

    private async void OnNewPartClick(object sender, RoutedEventArgs e)
    {
        if (_controller is null || _currentEntry is null) return;
        await _controller.CallBotActionAsync("bot-new-part", BotChatApi.BotNewPartPayload(_currentEntry.Id));
        InvalidateCache();
        await _controller.RefreshStateAsync();
        await RefreshCurrentChatAsync();
    }

    private async void OnStopClick(object sender, RoutedEventArgs e)
    {
        if (_controller is null || _currentEntry is null) return;
        if (_currentEntry.Kind == TeamHome.EntryKind.Room)
        {
            await _controller.CallBotActionAsync("stop-room-work", RoomChat.StopRoomWork(_currentEntry.Id));
        }
        else
        {
            await _controller.CallBotActionAsync("stop-member-work", BotChatApi.StopMemberWorkPayload(_currentEntry.Id));
        }
    }

    private async void OnResumeClick(object sender, RoutedEventArgs e)
    {
        if (_controller is null || _currentSessionId is null) return;
        await _controller.CallBotActionAsync("resume", BotChatApi.ResumePayload(_currentSessionId));
    }

    private async void OnRunStatsClick(object sender, RoutedEventArgs e)
    {
        if (_controller is null || _currentSessionId is null || XamlRoot is null) return;
        var res = await _controller.CallBotActionAsync("run-stats", BotChatApi.RunStatsPayload(_currentSessionId));
        var text = res is DsbotApi.Result.Ok ok ? BotStatsText.RunStats(ok.Value) : "读取运行统计失败。";
        if (string.IsNullOrWhiteSpace(text)) text = "暂无运行统计数据。";
        await ShowInfoDialogAsync("运行统计", text);
    }

    private async void OnExchangeClick(object sender, RoutedEventArgs e)
    {
        if (_controller is null || _currentEntry is null || XamlRoot is null) return;
        var res = await _controller.CallBotActionAsync("exchange", BotChatApi.ExchangePayload(_currentEntry.Id));
        var text = res is DsbotApi.Result.Ok ok ? BotStatsText.Exchanges(ok.Value) : "读取 Bot 间消息失败。";
        await ShowInfoDialogAsync("Bot 间消息", text);
    }

    private async Task ShowInfoDialogAsync(string title, string body)
    {
        if (XamlRoot is null) return;
        var dlg = new ContentDialog
        {
            Title = title,
            Content = new ScrollViewer
            {
                MaxHeight = 420,
                Content = new TextBlock { Text = body, TextWrapping = TextWrapping.Wrap, IsTextSelectionEnabled = true }
            },
            CloseButtonText = "关闭",
            XamlRoot = XamlRoot
        };
        await dlg.ShowAsync();
    }

    private void OnMessageScrollChanged(object sender, ScrollViewerViewChangedEventArgs e)
    {
        var gap = MessageScroller.ScrollableHeight - MessageScroller.VerticalOffset;
        _isAtBottom = gap <= 24;
        if (_isAtBottom)
        {
            _unseenBelowCount = 0;
            JumpToLatestButton.Visibility = Visibility.Collapsed;
        }
        else if (JumpToLatestButton.Visibility == Visibility.Collapsed && gap > 200)
        {
            JumpToLatestButton.Content = "回到最新";
            JumpToLatestButton.Visibility = Visibility.Visible;
        }
    }

    private void OnJumpToLatestClick(object sender, RoutedEventArgs e)
    {
        _unseenBelowCount = 0;
        JumpToLatestButton.Visibility = Visibility.Collapsed;
        ScrollToBottom();
    }

    private void ShowJumpButton(bool incrementUnseen)
    {
        if (incrementUnseen) _unseenBelowCount++;
        JumpToLatestButton.Content = _unseenBelowCount > 0 ? $"{_unseenBelowCount} 条新消息" : "回到最新";
        JumpToLatestButton.Visibility = Visibility.Visible;
    }

    private void ScrollToBottom()
    {
        _isAtBottom = true;
        MessageScroller.ChangeView(null, MessageScroller.ScrollableHeight + 1000, null, disableAnimation: false);
    }

    private void ShowNotice(string? text)
    {
        ChatStatusNotice.Text = text ?? "";
        ChatStatusNotice.Visibility = string.IsNullOrWhiteSpace(text) ? Visibility.Collapsed : Visibility.Visible;
    }

    private string? CurrentCacheKey() =>
        _currentEntry is null ? null : ChatCache<ChatRender.Item>.Key(_hostKey, _currentEntry.Kind == TeamHome.EntryKind.Room ? "room" : "bot", _currentEntry.Id);

    private void SaveCache()
    {
        var key = CurrentCacheKey();
        if (key is not null)
        {
            _cache.Put(key, new ChatCache<ChatRender.Item>.CachedEntry(_items.ToList(), _cursor, _currentSessionId));
        }
    }

    private void InvalidateCache()
    {
        var key = CurrentCacheKey();
        if (key is not null) _cache.Invalidate(key);
    }

    private void SaveCurrentScroll()
    {
        var key = CurrentCacheKey();
        if (key is not null)
        {
            _scrollMemory.Save(key, new ScrollMemory.Position(MessageScroller.VerticalOffset, _isAtBottom));
        }
    }

    private void RestoreSavedScroll(string key)
    {
        if (_scrollMemory.Get(key) is { } pos)
        {
            _isAtBottom = pos.AtBottom;
            if (pos.AtBottom) ScrollToBottom();
            else MessageScroller.ChangeView(null, pos.VerticalOffset, null, disableAnimation: true);
        }
    }
}
