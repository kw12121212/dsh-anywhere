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

    private const double UserBubbleMaxWidth = 620;

    private readonly ChatCache<ChatRender.Item> _cache = new();
    private readonly ScrollMemory _scrollMemory = new();
    // 发送箱默认自建；主窗口会传入经典界面与像素聊天面板共用的那一个，两套界面里未送达与等待确认的行才是同一批
    private Outbox _outbox = new();
    private readonly ChatRender.StreamBuffer _streamBuffer = new();
    private readonly List<PendingAttachment> _pendingAttachments = [];
    private readonly PendingDockPanel _dockPanel = new();
    private readonly UnifiedComposerControl _composer = new(showAttachButton: true);

    private WindowsSessionController? _controller;
    private OptimisticWriteCoordinator? _optimistic;
    private DshJsonObject? _latestStateRaw;
    private TeamPrefsRecord _teamPrefs = new();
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
    // offline-viewing：离线时当前聊天在本地库里没有缓存的应答——空状态如实说明「暂无缓存内容」，而不是加载失败
    private bool _offlineNoCache;
    // 群聊发送箱的对账依据（与 Android 的 RoomChatController 一致）：真实 room-chat 的用户行没有 seq（实测 {id, kind:user, text, time}），
    // 以服务端 time 为顺序值。记下读到的用户行 (time, text) 与页面最大 time；窗口取发送时的最大 time（服务端时钟，与本机时钟无关）
    private List<Outbox.UserRow> _roomPageUserRows = [];
    private long _roomPageMaxTime = -1;
    private bool _suppressPartSelection;
    // 正在查看的分段号（0.4.7 分段链 = state.bots[].parts 的旧分段 + 当前段，chat 以 cursor {part} 选段读取；null 为最新段）。
    // 只决定读取位置：写操作仍发往当前会话；查看旧分段时不写聊天缓存。
    private int? _viewPart;
    private IReadOnlyList<string> _partChain = [];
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
        _composer.SendRequested += () => _ = SendComposerAsync();
        _composer.AttachRequested += () => _ = PickAttachmentAsync();
        _composer.InputTextChanged += OnComposerTextChanged;
        _composer.PasteImageRequested += TryPasteClipboardImageAsync;
        ComposerSlot.Content = _composer;
    }

    /// <param name="sharedOutbox">
    /// 经典界面与像素聊天面板共用的内存发送箱（design 的 one-outbox-shared-by-both-views）；不传时本视图自建一个。
    /// </param>
    public void BindController(
        WindowsSessionController controller,
        nint hwnd = 0,
        OptimisticWriteCoordinator? optimistic = null,
        Outbox? sharedOutbox = null)
    {
        _controller = controller;
        _hwnd = hwnd;
        _optimistic = optimistic;
        _dockPanel.BindController(controller);
        if (sharedOutbox is not null) _outbox = sharedOutbox;
    }

    public void UpdateStateRaw(DshJsonObject? stateRaw)
    {
        _latestStateRaw = stateRaw;
        var nextPrefs = TeamPrefsRecord.Decode(stateRaw);
        var appearanceChanged = nextPrefs.Theme != _teamPrefs.Theme
            || nextPrefs.Accent != _teamPrefs.Accent
            || nextPrefs.IsFlatLayout != _teamPrefs.IsFlatLayout
            || nextPrefs.IsQuietMotion != _teamPrefs.IsQuietMotion;
        _teamPrefs = nextPrefs;
        _currentRoster = RoomChat.Roster(stateRaw);
        RefreshDock();
        RefreshStatusBars();
        if (appearanceChanged && _currentEntry is not null)
        {
            RenderMessages();
            RenderOutbox();
        }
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
        _composer.EnterToSend = enterToSend;
        ApplyLocalization();
    }

    public void ApplyLocalization()
    {
        _composer.SetLabels(I18n.Tr("发送", "Send"));
        DropHighlightText.Text = I18n.Tr("松开鼠标以添加附件", "Drop files to attach");
        PartSelector.PlaceholderText = I18n.Tr("分段", "Part");
        StopButton.Label = I18n.Tr("停止", "Stop");
        ResumeButton.Label = I18n.Tr("恢复", "Resume");
        SideChatButton.Label = I18n.Tr("旁路", "Side");
        NewPartButton.Label = I18n.Tr("新分段", "New part");
        QuickModelButton.Label = I18n.Tr("模型", "Model");
        RoomProgressButton.Label = I18n.Tr("群进度", "Group progress");
        StopMemberButton.Label = I18n.Tr("停止成员", "Stop member");
        QuoteChatButton.Label = I18n.Tr("引用聊天", "Quote chat");
        StatsButton.Label = I18n.Tr("运行统计", "Run stats");
        ExchangeButton.Label = I18n.Tr("Bot 间消息", "Bot exchange");
        LoadEarlierButton.Content = I18n.Tr("加载更早记录", "Load earlier messages");
        JumpToLatestButton.Content = I18n.Tr("回到最新", "Jump to latest");
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(StopButton, I18n.Tr("停止当前工作", "Stop current work"));
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(ResumeButton, I18n.Tr("恢复工作", "Resume work"));
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(SideChatButton, I18n.Tr("打开旁路提问 (Ctrl+Shift+S)", "Open Side chat (Ctrl+Shift+S)"));
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(NewPartButton, I18n.Tr("新建聊天分段 (Ctrl+N)", "New chat part (Ctrl+N)"));
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(QuickModelButton, I18n.Tr("切换模型", "Switch model"));
        ToolTipService.SetToolTip(SideChatButton, I18n.Tr("打开旁路提问 (Ctrl+Shift+S)", "Open Side chat (Ctrl+Shift+S)"));
        ToolTipService.SetToolTip(NewPartButton, I18n.Tr("新建聊天分段 (Ctrl+N)", "New chat part (Ctrl+N)"));
    }

    public void FocusComposer() => _composer.FocusInput();
    public void TriggerNewPart() => OnNewPartClick(this, new RoutedEventArgs());
    public void TriggerStopOrResume()
    {
        if (StopButton.Visibility == Visibility.Visible) OnStopClick(this, new RoutedEventArgs());
        else OnResumeClick(this, new RoutedEventArgs());
    }

    public async Task OpenTargetAsync(TeamHome.Entry entry, IReadOnlyDictionary<string, RoomChat.Speaker>? roster = null)
    {
        SaveCurrentScroll();
        var prevId = _currentEntry?.Id;
        _currentEntry = entry;
        _currentSessionId = entry.SessionId;
        if (prevId != entry.Id) _viewPart = null;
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

        _offlineNoCache = false;
        _roomPageUserRows = [];
        _roomPageMaxTime = -1; // 群页还没读到：不知道服务端最新 time，不给自动确认的机会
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
        _offlineNoCache = false;

        if (entry.Kind == TeamHome.EntryKind.Room)
        {
            var roomPage = await _controller.FetchRoomChatPageAsync(entry.Id);
            if (token != _loadToken) return;
            if (roomPage is null)
            {
                if (ShowOfflineNoCache()) return;
                ShowNotice("加载群聊记录失败，请稍后重试。");
                return;
            }
            _items = RoomChat.RenderRoom(roomPage, roster ?? _currentRoster).ToList();
            _cursor = roomPage.Cursor;
            _currentSessionId = entry.SessionId ?? entry.Id;
            _currentAnnouncement = roomPage.Announcement;
            _currentRoomRunning = roomPage.Running;
            NoteRoomPage(roomPage);
            RefreshStatusBars();
        }
        else
        {
            var page = await _controller.FetchChatPageAsync(entry.Id, _viewPart is int part ? BotChatApi.PartCursor(part) : null);
            if (token != _loadToken) return;
            if (page is null)
            {
                if (ShowOfflineNoCache()) return;
                ShowNotice("加载聊天记录失败，请稍后重试。");
                return;
            }
            var rendered = ChatRender.Render(page);
            _items = rendered.Items.ToList();
            _cursor = rendered.Cursor;
            _currentSessionId = page.SessionId ?? entry.SessionId;
        }

        ReconcileOutboxFromItems();
        if (_viewPart is null) SaveCache();
        RenderMessages();
        if (_isAtBottom) ScrollToBottom();
    }

    /// <summary>记下读到的这一页群聊里的用户行与页面最大 time，供发送箱对账（每次读取都是整页，直接替换）。取哪些行由 Core 的 ChatOutboxRules 决定。</summary>
    private void NoteRoomPage(RoomChat.RoomPage page)
    {
        _roomPageUserRows = ChatOutboxRules.RoomUserRows(page.Items).ToList();
        _roomPageMaxTime = ChatOutboxRules.MaxTime(_roomPageUserRows, _roomPageMaxTime);
    }

    /// <summary>
    /// offline-viewing：离线查看期间读取落空，说明这个聊天在本地库里没有缓存的应答（从未打开过，或已被淘汰）。
    /// 这不算加载失败——屏幕上已经有的内容留着不动，空聊天显示「离线，暂无缓存内容」。返回 true 表示已按离线处理。
    /// </summary>
    private bool ShowOfflineNoCache()
    {
        if (_controller?.CurrentSnapshot.OfflineViewing != true) return false;
        _offlineNoCache = _items.Count == 0;
        RenderMessages();
        return true;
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
            // 用户行从事件数据的 item 里读（见 DsbotModels.FeedMessageObject）：发送箱靠它及时确认本地行
            var message = DsbotModels.FeedMessageObject(obj);
            var rawItem = new DsbotModels.ChatItem(
                message.GetNonEmptyString("kind"),
                message.GetString("text"),
                message.GetLong("time"),
                message.GetLong("seq"),
                message.GetLong("turn"),
                message);
            if (rawItem.Kind == "bot" && rawItem.Text is { } botText)
            {
                _streamBuffer.Settle();
                StreamingBubble.Visibility = Visibility.Collapsed;
                ApplyAppendDecision(ChatRender.AppendBotMessage(_items, botText, rawItem.Seq));
            }
            else if (ChatRender.RenderItem(rawItem) is { } rendered)
            {
                _items.Add(rendered);
                if (_currentEntry.Kind == TeamHome.EntryKind.Room && rawItem.Kind == "user")
                {
                    _roomPageUserRows.Add(new Outbox.UserRow(rawItem.Time ?? rawItem.Seq, rawItem.Text ?? string.Empty));
                    if (rawItem.Time is { } time) _roomPageMaxTime = Math.Max(_roomPageMaxTime, time);
                }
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
        _partChain = entry.Kind == TeamHome.EntryKind.Bot
            ? BotChatApi.PartChain(entry.PartsList, _currentSessionId ?? entry.SessionId)
            : [];
        if (_partChain.Count > 1)
        {
            for (var i = 0; i < _partChain.Count; i++)
            {
                var label = i == _partChain.Count - 1 ? I18n.Tr($"分段 {i + 1}（当前）", $"Part {i + 1} (current)") : I18n.Tr($"分段 {i + 1}", $"Part {i + 1}");
                PartSelector.Items.Add(new ComboBoxItem { Content = label, Tag = i });
            }
            PartSelector.SelectedIndex = _viewPart is int part && part < _partChain.Count - 1 ? part : _partChain.Count - 1;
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
        if (_items.Count == 0 && _currentEntry is not null && StreamingBubble.Visibility != Visibility.Visible)
        {
            MessagesStack.Children.Add(_offlineNoCache
                // 离线且没有缓存：如实说明，不显示「开始对话」也不报加载失败
                ? EmptyStateView.Build(
                    "\uE839",
                    I18n.Tr("离线，暂无缓存内容", "Offline, no cached content yet"),
                    I18n.Tr("连上远程服务后会自动加载最新消息。", "Messages load automatically once the remote service is reachable."))
                : EmptyStateView.Build(
                    "\uE8BD",
                    I18n.Tr($"与 {_currentEntry.Name} 开始对话", $"Start chatting with {_currentEntry.Name}"),
                    I18n.Tr("在下方输入消息、拖入文件或粘贴图片即可开始。", "Type a message, drop files, or paste an image below.")));
        }
        else
        {
            foreach (var item in _items)
            {
                MessagesStack.Children.Add(BuildItemElement(item));
            }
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
                    var dark = ThemeColorHelper.IsDark(this);
                    Border bubble;
                    if (_teamPrefs.IsFlatLayout)
                    {
                        bubble = new Border
                        {
                            Padding = new Thickness(DesignTokens.Spacing.Md),
                            CornerRadius = new CornerRadius(0),
                            HorizontalAlignment = m.Data.FromUser ? HorizontalAlignment.Right : HorizontalAlignment.Stretch,
                            MaxWidth = m.Data.FromUser ? UserBubbleMaxWidth : double.PositiveInfinity,
                            Background = m.Data.FromUser
                                ? ThemeColorHelper.UserBubbleBrush(_teamPrefs, dark)
                                : null,
                            BorderBrush = m.Data.FromUser
                                ? ThemeColorHelper.UserBubbleBorderBrush(_teamPrefs, dark)
                                : ThemeColorHelper.ThemeBrush("CardStrokeColorDefaultBrush"),
                            BorderThickness = m.Data.FromUser ? new Thickness(2, 0, 0, 0) : new Thickness(0, 0, 0, 1),
                            Child = stack
                        };
                    }
                    else
                    {
                        bubble = new Border
                        {
                            Padding = new Thickness(DesignTokens.Spacing.Md),
                            CornerRadius = new CornerRadius(DesignTokens.Radius.Md),
                            HorizontalAlignment = m.Data.FromUser ? HorizontalAlignment.Right : HorizontalAlignment.Stretch,
                            MaxWidth = m.Data.FromUser ? UserBubbleMaxWidth : double.PositiveInfinity,
                            Background = m.Data.FromUser
                                ? ThemeColorHelper.UserBubbleBrush(_teamPrefs, dark)
                                : ThemeColorHelper.ThemeBrush("CardBackgroundFillColorDefaultBrush"),
                            BorderBrush = m.Data.FromUser
                                ? ThemeColorHelper.UserBubbleBorderBrush(_teamPrefs, dark)
                                : ThemeColorHelper.ThemeBrush("CardStrokeColorDefaultBrush"),
                            BorderThickness = new Thickness(1),
                            Child = stack
                        };
                    }
                    var msgFlyout = new MenuFlyout();
                    var copyMsg = new MenuFlyoutItem { Text = I18n.Tr("复制消息内容", "Copy message"), Icon = new SymbolIcon(Symbol.Copy) };
                    var capturedMarkdown = m.Data.Markdown;
                    copyMsg.Click += (_, _) => MarkdownRenderer.CopyTextToClipboard(capturedMarkdown);
                    msgFlyout.Items.Add(copyMsg);
                    bubble.ContextFlyout = msgFlyout;
                    return bubble;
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
                    var fileBorder = new Border
                    {
                        Padding = new Thickness(10),
                        CornerRadius = new CornerRadius(DesignTokens.Radius.Md),
                        BorderBrush = ThemeColorHelper.ThemeBrush("CardStrokeColorDefaultBrush"),
                        BorderThickness = new Thickness(1),
                        Child = row
                    };
                    var fileFlyout = new MenuFlyout();
                    var openItem = new MenuFlyoutItem { Text = I18n.Tr("打开", "Open"), Icon = new SymbolIcon(Symbol.OpenFile) };
                    openItem.Click += async (_, _) => await DownloadAndHandleFileAsync(pf, saveAs: false);
                    var saveItem = new MenuFlyoutItem { Text = I18n.Tr("另存为", "Save as"), Icon = new SymbolIcon(Symbol.Save) };
                    saveItem.Click += async (_, _) => await DownloadAndHandleFileAsync(pf, saveAs: true);
                    var copyNameItem = new MenuFlyoutItem { Text = I18n.Tr("复制文件名", "Copy file name"), Icon = new SymbolIcon(Symbol.Copy) };
                    copyNameItem.Click += (_, _) => MarkdownRenderer.CopyTextToClipboard(pf.Name);
                    fileFlyout.Items.Add(openItem);
                    fileFlyout.Items.Add(saveItem);
                    fileFlyout.Items.Add(copyNameItem);
                    fileBorder.ContextFlyout = fileFlyout;
                    return fileBorder;
                }
            case ChatRender.Item.FileAttachment fa:
                {
                    var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
                    row.Children.Add(new TextBlock { Text = $"📎 {fa.Name ?? I18n.Tr("文件附件", "Attachment")}", VerticalAlignment = VerticalAlignment.Center });
                    var readBtn = new Button { Content = I18n.Tr("阅读文本", "Read text"), FontSize = 12, Padding = new Thickness(8, 2, 8, 2) };
                    var refJson = fa.RefJson;
                    readBtn.Click += async (_, _) => await OpenFullTextDialogAsync(refJson);
                    row.Children.Add(readBtn);
                    var faBorder = new Border
                    {
                        Padding = new Thickness(10),
                        CornerRadius = new CornerRadius(DesignTokens.Radius.Md),
                        BorderBrush = ThemeColorHelper.ThemeBrush("CardStrokeColorDefaultBrush"),
                        BorderThickness = new Thickness(1),
                        Child = row
                    };
                    var faFlyout = new MenuFlyout();
                    var readItem = new MenuFlyoutItem { Text = I18n.Tr("阅读文本", "Read text"), Icon = new SymbolIcon(Symbol.Document) };
                    readItem.Click += async (_, _) => await OpenFullTextDialogAsync(refJson);
                    var copyFaName = new MenuFlyoutItem { Text = I18n.Tr("复制文件名", "Copy file name"), Icon = new SymbolIcon(Symbol.Copy) };
                    copyFaName.Click += (_, _) => MarkdownRenderer.CopyTextToClipboard(fa.Name ?? "");
                    faFlyout.Items.Add(readItem);
                    faFlyout.Items.Add(copyFaName);
                    faBorder.ContextFlyout = faFlyout;
                    return faBorder;
                }
            case ChatRender.Item.ToolCard t:
                {
                    var toolTitle = t.Name ?? I18n.Tr("步骤", "Step");
                    var toolSummary = t.Summary ?? I18n.Tr("已执行", "Completed");
                    var expander = new Expander
                    {
                        Header = $"{I18n.Tr("工具：", "Tool: ")}{toolTitle}",
                        Content = new TextBlock { Text = toolSummary, TextWrapping = TextWrapping.Wrap, IsTextSelectionEnabled = true },
                        HorizontalAlignment = HorizontalAlignment.Stretch,
                        IsExpanded = false
                    };
                    var toolFlyout = new MenuFlyout();
                    var copyTool = new MenuFlyoutItem { Text = I18n.Tr("复制工具输出", "Copy tool summary"), Icon = new SymbolIcon(Symbol.Copy) };
                    copyTool.Click += (_, _) => MarkdownRenderer.CopyTextToClipboard($"{toolTitle}\n{toolSummary}");
                    toolFlyout.Items.Add(copyTool);
                    expander.ContextFlyout = toolFlyout;
                    return expander;
                }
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
                        CornerRadius = new CornerRadius(DesignTokens.Radius.Md),
                        Background = ThemeColorHelper.ThemeBrush("DshSurfaceSubtleBrush"),
                        Child = row
                    };
                }
            default:
                return new TextBlock { Text = "[附件条目]", FontSize = 12, Opacity = 0.72 };
        }
    }

    /// <summary>
    /// 发送箱：内存发送箱的行，加上离线队列里当前聊天的行（chat-offline-send-queue，页面沿用发送箱的渲染）。
    /// 两类行的界面行号共用一个顺序——离线排队的行号是入队时从内存发送箱的计数器预留的，按行号排先后就是真实顺序。
    /// </summary>
    private void RenderOutbox()
    {
        OutboxStack.Children.Clear();
        var key = CurrentCacheKey();
        if (key is null) return;
        var queued = _controller?.QueuedSendRows(key) ?? [];
        // 重启后内存发送箱的行号从头开始：让之后的行号都大于队列里留下的，新消息才不会排到旧的排队消息前面
        if (queued.Count > 0) _outbox.ReserveUpTo(queued.Max(r => r.OutboxId));
        var entries = _outbox.Entries(key)
            .Concat(queued.Select(SendQueue.ToEntry))
            .OrderBy(e => SendQueue.IsQueueEntry(e.Id) ? SendQueue.OutboxIdOf(e.Id) : e.Id)
            .ToList();
        foreach (var entry in entries)
        {
            var stack = new StackPanel { Spacing = 4 };
            // 与已确认用户气泡保持完全一致的头部标签、宽度、内边距与右对齐，消除确认瞬间跳动
            stack.Children.Add(new TextBlock { Text = I18n.Tr("你", "You"), FontSize = 11, Opacity = 0.7 });
            stack.Children.Add(new TextBlock { Text = entry.Display, TextWrapping = TextWrapping.Wrap, IsTextSelectionEnabled = true });
            var footer = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
            var stateText = entry.State switch
            {
                Outbox.EntryState.Queued => I18n.Tr("排队中，联网后自动发送", "Queued. It sends automatically once back online"),
                Outbox.EntryState.Sending => I18n.Tr("发送中...", "Sending..."),
                Outbox.EntryState.Sent => I18n.Tr("已发送，等待确认...", "Sent, awaiting confirmation..."),
                _ => I18n.Tr("未发送", "Not sent")
            };
            footer.Children.Add(new TextBlock { Text = stateText, FontSize = 11, Opacity = 0.75, VerticalAlignment = VerticalAlignment.Center });
            var entryId = entry.Id;
            if (entry.State == Outbox.EntryState.Failed)
            {
                var retryBtn = new Button { Content = I18n.Tr("重试", "Retry"), FontSize = 11, Padding = new Thickness(8, 2, 8, 2) };
                retryBtn.Click += async (_, _) => await RetryOutboxEntryAsync(entryId);
                footer.Children.Add(retryBtn);
            }
            if (entry.State is Outbox.EntryState.Failed or Outbox.EntryState.Queued)
            {
                // 未发送的可以丢弃；排队中的消息请求还没发出，随时可以撤回
                var delBtn = new Button { Content = I18n.Tr("删除", "Delete"), FontSize = 11, Padding = new Thickness(8, 2, 8, 2) };
                delBtn.Click += (_, _) => DeleteOutboxEntry(entryId);
                footer.Children.Add(delBtn);
            }
            stack.Children.Add(footer);
            var failed = entry.State == Outbox.EntryState.Failed;
            var dark = ThemeColorHelper.IsDark(this);
            var outboxBorder = new Border
            {
                Padding = new Thickness(DesignTokens.Spacing.Md),
                CornerRadius = new CornerRadius(_teamPrefs.IsFlatLayout ? 0 : DesignTokens.Radius.Md),
                HorizontalAlignment = HorizontalAlignment.Right,
                MaxWidth = UserBubbleMaxWidth,
                Background = failed
                    ? ThemeColorHelper.SemanticContainerBrush("warning", dark)
                    : ThemeColorHelper.UserBubbleBrush(_teamPrefs, dark),
                BorderBrush = failed
                    ? ThemeColorHelper.SemanticFgBrush("warning", dark)
                    : ThemeColorHelper.UserBubbleBorderBrush(_teamPrefs, dark),
                BorderThickness = _teamPrefs.IsFlatLayout ? new Thickness(2, 0, 0, 0) : new Thickness(1),
                Child = stack
            };
            var flyout = new MenuFlyout();
            var copyItem = new MenuFlyoutItem { Text = I18n.Tr("复制消息内容", "Copy message"), Icon = new SymbolIcon(Symbol.Copy) };
            var capturedDisplay = entry.Display;
            copyItem.Click += (_, _) => MarkdownRenderer.CopyTextToClipboard(capturedDisplay);
            flyout.Items.Add(copyItem);
            if (entry.State == Outbox.EntryState.Failed)
            {
                var retryItem = new MenuFlyoutItem { Text = I18n.Tr("重试发送", "Retry send"), Icon = new SymbolIcon(Symbol.Refresh) };
                retryItem.Click += async (_, _) => await RetryOutboxEntryAsync(entryId);
                flyout.Items.Add(retryItem);
            }
            var deleteItem = new MenuFlyoutItem { Text = I18n.Tr("删除", "Delete"), Icon = new SymbolIcon(Symbol.Delete) };
            deleteItem.Click += (_, _) => DeleteOutboxEntry(entryId);
            flyout.Items.Add(deleteItem);
            outboxBorder.ContextFlyout = flyout;
            OutboxStack.Children.Add(outboxBorder);
        }
    }

    /// <summary>删除一条发送箱行：内存发送箱的行直接丢掉；离线队列的行（排队中、已发送、未发送）从队列删除。发送中的队列行删不掉。</summary>
    private void DeleteOutboxEntry(long entryId)
    {
        if (SendQueue.IsQueueEntry(entryId)) _controller?.DeleteQueuedSend(SendQueue.OutboxIdOf(entryId));
        else _outbox.Remove(entryId);
        RenderOutbox();
    }

    /// <summary>离线队列有变化（入队、补发推进、对账移除）：重画发送箱。主窗口在 UI 线程上调用。</summary>
    public void OnSendQueueChanged()
    {
        if (_currentEntry is null) return;
        RenderOutbox();
    }

    /// <summary>
    /// 用服务端用户行对账，消掉已被确认的本地行。取哪些行、内存发送箱的行与离线队列的行怎么一起参与两轮匹配，
    /// 都在 Core 的 ChatOutboxRules（与像素聊天面板同一份）；这里只负责把被确认的队列行经控制器删掉。
    /// </summary>
    private void ReconcileOutboxFromItems()
    {
        var key = CurrentCacheKey();
        if (key is null) return;
        var isRoom = _currentEntry?.Kind == TeamHome.EntryKind.Room;
        IReadOnlyList<Outbox.UserRow> rows = isRoom ? _roomPageUserRows : ChatOutboxRules.BotUserRows(_items);
        var result = ChatOutboxRules.Reconcile(_outbox, key, rows, _controller?.QueuedSendRows(key) ?? []);
        foreach (var outboxId in result.RemovedQueueRows) _controller!.DeleteQueuedSend(outboxId);
    }

    /// <summary>
    /// 对账窗口（发送时的服务端顺序位置，只有排在它之后的服务端用户行才能确认这条本地消息）：规则在 Core 的 ChatOutboxRules.SendWindow。
    /// </summary>
    private long SendWindow() => ChatOutboxRules.SendWindow(
        _currentEntry?.Kind == TeamHome.EntryKind.Room, _roomPageMaxTime, _items);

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
        var text = _composer.Text.Trim();
        if (receipts.Count == 0 && _currentEntry.Kind == TeamHome.EntryKind.Bot && SideChat.TryParseSideCommand(text, out var sideQ))
        {
            _composer.Text = "";
            OpenSideChatRequested?.Invoke(sideQ);
            return;
        }
        if (text.Length == 0 && receipts.Count == 0) return;
        if (_viewPart is not null)
        {
            // 新消息只进当前段：在旧分段视图里发送时回到最新段
            _viewPart = null;
            PopulateParts(_currentEntry);
            _ = RefreshCurrentChatAsync();
        }

        var sessionId = _currentSessionId ?? _currentEntry.SessionId ?? _currentEntry.Id;
        var key = CurrentCacheKey();
        if (key is null) return;

        // 离线查看中（chat-offline-send-queue）：请求发不出去。文字消息排进本地队列，联网后按先后自动补发；
        // 附件离线传不上去，不排队——保留输入内容与附件，联网后再发；队列已满同样保留输入内容。
        if (_controller.CurrentSnapshot.OfflineViewing)
        {
            if (receipts.Count > 0)
            {
                ShowNotice(I18n.Tr("离线时暂不支持发送附件，联网后再发", "Attachments can't be queued offline. Send them once back online."));
                return;
            }
            if (_controller.SendQueueIsFull)
            {
                ShowNotice(I18n.Tr("离线排队的消息已满（200 条），请先删除一些", "The offline queue is full (200). Delete some queued messages first."));
                return;
            }
            _composer.Text = "";
            ShowNotice(null);
            var queued = await _controller.QueueOfflineSendAsync(new SendQueue.Draft(_outbox.ReserveId(), key, sessionId, text, SendWindow()));
            if (!queued)
            {
                // 预检之后队列刚好被占满：不丢用户写的内容
                _composer.Text = text;
                ShowNotice(I18n.Tr("离线排队的消息已满（200 条），请先删除一些", "The offline queue is full (200). Delete some queued messages first."));
                return;
            }
            if (_controller.SendQueueStorageFailed)
            {
                // 队列库写不进去：这一条只在本次运行内保留，重启就没了，要告诉用户
                ShowNotice(I18n.Tr("排队消息没能保存到本地，重启应用后会丢失；联网后请确认它已经发出", "Queued messages could not be saved on this device and will be lost if the app restarts. Check that they were sent once you are back online."));
            }
            RenderOutbox();
            ScrollToBottom();
            return;
        }

        var display = receipts.Count > 0
            ? (text.Length > 0 ? $"{text}\n[已附 {receipts.Count} 个附件]" : $"[已附 {receipts.Count} 个附件]")
            : text;

        _composer.Text = "";
        _pendingAttachments.Clear();
        RenderPendingAttachments();
        ShowNotice(null);

        var entry = _outbox.Add(key, text, display, receipts, window: SendWindow());
        RenderOutbox();
        ScrollToBottom();

        var ok = await _controller.SendWithReceiptsAsync(sessionId, receipts, text);
        _outbox.SetState(entry.Id, ok ? Outbox.EntryState.Sent : Outbox.EntryState.Failed);
        RenderOutbox();
    }

    /// <summary>点按「未发送」重试。离线队列里的行先移出队列；内存发送箱的行只在未发送状态下重新发出一次（发送中重复点按无效）。</summary>
    private async Task RetryOutboxEntryAsync(long entryId)
    {
        if (SendQueue.IsQueueEntry(entryId))
        {
            await RetryQueuedSendAsync(SendQueue.OutboxIdOf(entryId));
            return;
        }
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

    /// <summary>
    /// 重试一条补发失败的离线排队消息（只限当前聊天的）：从队列取出、带着原来的行号放回内存发送箱，之后与在线发送的行
    /// 完全一样——发往当前会话，失败转「未发送」等用户再点，不会被自动重发。
    /// </summary>
    private async Task RetryQueuedSendAsync(long outboxId)
    {
        if (_controller is null || _currentEntry is null) return;
        var key = CurrentCacheKey();
        if (key is null || !_controller.QueuedSendRows(key).Any(r => r.OutboxId == outboxId))
        {
            RenderOutbox();
            return;
        }
        var taken = _controller.TakeQueuedSendForRetry(outboxId);
        if (taken is null)
        {
            RenderOutbox();
            return;
        }
        var sessionId = _currentSessionId ?? _currentEntry.SessionId ?? _currentEntry.Id;
        var entry = _outbox.Restore(SendQueue.ToEntry(taken) with { State = Outbox.EntryState.Sending });
        RenderOutbox();
        var ok = await _controller.SendWithReceiptsAsync(sessionId, [], taken.Text);
        _outbox.SetState(entry.Id, ok ? Outbox.EntryState.Sent : Outbox.EntryState.Failed);
        RenderOutbox();
    }

    private void OnComposerTextChanged(string text)
    {
        if (_currentEntry?.Kind != TeamHome.EntryKind.Room)
        {
            MentionPopupBorder.Visibility = Visibility.Collapsed;
            return;
        }
        var query = ChatBars.ExtractMentionQuery(text);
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
                _composer.Text = ChatBars.InsertMention(_composer.Text, name);
                _composer.SelectionStart = _composer.Text.Length;
                MentionPopupBorder.Visibility = Visibility.Collapsed;
                _composer.FocusInput();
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
        await dlg.ShowWithDefaultsAsync();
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
                _composer.Text = ChatBars.FormatQuotedChat(entry.Name, excerpt) + _composer.Text;
                dlg.Hide();
            };
            panel.Children.Add(btn);
        }
        await dlg.ShowWithDefaultsAsync();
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

    private async Task PickAttachmentAsync()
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
            DropHighlightOverlay.Visibility = Visibility.Visible;
        }
    }

    private void OnChatDragLeave(object sender, DragEventArgs e)
    {
        DropHighlightOverlay.Visibility = Visibility.Collapsed;
    }

    private async void OnChatDrop(object sender, DragEventArgs e)
    {
        DropHighlightOverlay.Visibility = Visibility.Collapsed;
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
            if (content.Contains(StandardDataFormats.StorageItems))
            {
                var items = await content.GetStorageItemsAsync();
                var handled = false;
                foreach (var item in items)
                {
                    if (item is StorageFile file)
                    {
                        await EnqueueStorageFileAsync(file);
                        handled = true;
                    }
                }
                if (handled) return true;
            }
            if (!content.Contains(StandardDataFormats.Bitmap)) return false;
            var streamRef = await content.GetBitmapAsync();
            using var rawStream = await streamRef.OpenReadAsync();
            // 先读原始字节识别魔数格式（PNG/JPEG/WebP/GIF），大图按长边缩放后按真实魔数命名
            var rawBytes = new byte[rawStream.Size];
            rawStream.Seek(0);
            await rawStream.ReadAsync(rawBytes.AsBuffer(), (uint)rawBytes.Length, InputStreamOptions.None);
            rawStream.Seek(0);
            var detectedRaw = AttachmentLogic.DetectImageFormatAndName(rawBytes);
            var pngBytes = await EncodeStreamToResizedPngAsync(rawStream);
            if (pngBytes.Length == 0) return false;
            var detectedOut = AttachmentLogic.DetectImageFormatAndName(pngBytes);
            // 若原始图像未缩放且为 JPEG/WebP/GIF 则保留原字节与真实扩展名，否则输出缩放后 PNG
            var useOriginal = rawBytes.Length > 0 && rawBytes.Length <= 4 * 1024 * 1024 && detectedRaw.Extension != "png";
            var finalBytes = useOriginal ? rawBytes : pngBytes;
            var finalMeta = useOriginal ? detectedRaw : detectedOut;
            await UploadAndTrackAttachmentAsync(finalMeta.SuggestedName, finalMeta.Mime, finalBytes);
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
        _composer.HasExternalPayload = _pendingAttachments.Any(a => a.State == UploadState.Ready);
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
        // 加载中 / 加载失败的说明（离线查看时没缓存过的图片走失败分支）
        var status = new TextBlock { HorizontalAlignment = HorizontalAlignment.Center, TextWrapping = TextWrapping.Wrap };

        async Task LoadCurrentAsync()
        {
            var target = images[currentIndex];
            var pageAtStart = currentIndex;
            caption.Text = $"{target.Name ?? I18n.Tr("图片", "Image")}（{currentIndex + 1}/{images.Count}）";
            // 换页先清掉上一张：加载期间与加载失败时都不能继续显示上一张图（标题已经换成当前这张）
            imgControl.Source = null;
            status.Text = I18n.Tr("正在加载…", "Loading...");
            var loaded = false;
            if (target.AttachmentRefJson is not null)
            {
                var payload = await _controller.FetchImageAsync(_currentSessionId, target.AttachmentRefJson, preview: false);
                if (currentIndex != pageAtStart) return; // 已经翻到别的页：这次的结果作废
                if (payload is not null && !string.IsNullOrEmpty(payload.DataBase64))
                {
                    var bytes = Convert.FromBase64String(payload.DataBase64);
                    using var ms = new InMemoryRandomAccessStream();
                    await ms.WriteAsync(bytes.AsBuffer());
                    ms.Seek(0);
                    var bmp = new BitmapImage();
                    await bmp.SetSourceAsync(ms);
                    imgControl.Source = bmp;
                    loaded = true;
                }
            }
            if (currentIndex != pageAtStart) return;
            status.Text = loaded ? "" : I18n.Tr("图片加载失败", "Could not load the image");
        }

        var navRow = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Center, Spacing = 8 };
        var prevBtn = new Button { Content = I18n.Tr("上一张", "Previous"), IsEnabled = images.Count > 1 };
        var nextBtn = new Button { Content = I18n.Tr("下一张", "Next"), IsEnabled = images.Count > 1 };
        prevBtn.Click += async (_, _) => { currentIndex = (currentIndex - 1 + images.Count) % images.Count; await LoadCurrentAsync(); };
        nextBtn.Click += async (_, _) => { currentIndex = (currentIndex + 1) % images.Count; await LoadCurrentAsync(); };
        navRow.Children.Add(prevBtn);
        navRow.Children.Add(nextBtn);

        var panel = new StackPanel { Spacing = 10 };
        panel.Children.Add(caption);
        panel.Children.Add(imgControl);
        panel.Children.Add(status);
        panel.Children.Add(navRow);

        await LoadCurrentAsync();
        var dlg = new ContentDialog
        {
            Title = I18n.Tr("图片查看", "Image viewer"),
            Content = panel,
            CloseButtonText = I18n.Tr("关闭", "Close"),
            XamlRoot = XamlRoot,
        };
        await dlg.ShowWithDefaultsAsync();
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
            // 0.4.7：私聊以 chat {botId, cursor}、群聊以 room-chat {roomId, cursor} 原样回传游标翻页（跨分段）；
            // earlier 只读给定会话之前的分段，接不住当前段游标（tech dsbot-api bot-chat-history-047）。
            if (_currentEntry is { Kind: TeamHome.EntryKind.Room } room)
            {
                var roomPage = await _controller.FetchRoomChatPageAsync(room.Id, _cursor);
                if (roomPage is not null && ReferenceEquals(_currentEntry, room))
                {
                    _items.InsertRange(0, RoomChat.RenderRoom(roomPage, _currentRoster));
                    _cursor = roomPage.Cursor;
                    SaveCache();
                    RenderMessages();
                }
            }
            else if (_currentEntry is { } bot)
            {
                var earlier = await _controller.FetchChatPageAsync(bot.Id, _cursor);
                if (earlier is not null && ReferenceEquals(_currentEntry, bot))
                {
                    var rendered = ChatRender.Render(earlier);
                    _items.InsertRange(0, rendered.Items);
                    _cursor = rendered.Cursor;
                    if (_viewPart is null) SaveCache();
                    RenderMessages();
                }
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
        // 0.4.7 没有 bot-open-part：旧分段只读查看，以 chat cursor {part} 读取，不改变服务端当前段。
        if (PartSelector.SelectedItem is ComboBoxItem { Tag: int index })
        {
            _viewPart = index >= _partChain.Count - 1 ? null : index;
            _items = [];
            _cursor = null;
            RenderMessages();
            await RefreshCurrentChatAsync();
        }
    }

    private async void OnNewPartClick(object sender, RoutedEventArgs e)
    {
        if (_controller is null || _currentEntry is null) return;
        var botId = _currentEntry.Id;
        // 0.4.3 起 new-part {botId, sessionId}；只在旧远端回 Unknown endpoint 时回退 bot-new-part，业务拒绝按服务端原因提示。
        var res = await _controller.CallBotActionAsync("new-part", BotChatApi.NewPartPayload(botId, _currentSessionId ?? _currentEntry.SessionId));
        if (BotChatApi.ShouldFallbackNewPart(res))
        {
            res = await _controller.CallBotActionAsync("bot-new-part", BotChatApi.LegacyNewPartPayload(botId));
        }
        if (res is DsbotApi.Result.BotError err)
        {
            ShowNotice(I18n.Tr($"无法新建分段：{err.Message}", $"Could not start a new part: {err.Message}"));
            return;
        }
        if (res is not DsbotApi.Result.Ok)
        {
            ShowNotice(I18n.Tr("新建分段失败（网络）", "Could not start a new part (network)"));
            return;
        }
        _viewPart = null;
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
        await dlg.ShowWithDefaultsAsync();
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

    /// <summary>offline-cache-manage：清除离线缓存后由主窗口调用——内存里的聊天页缓存与滚动位置记忆一并作废（不重画当前内容）。</summary>
    public void InvalidateChatMemory()
    {
        _cache.Clear();
        _scrollMemory.ClearAll();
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
