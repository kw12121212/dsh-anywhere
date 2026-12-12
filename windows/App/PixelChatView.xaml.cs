using Dsh.Core;
using Microsoft.UI.Text;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Automation.Peers;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;

namespace Dsh.App;

/// <summary>
/// 像素聊天面板（specs/windows-app 的 windows-pixel-chat-core）：房间内部与 Bot 私聊共用同一块面板。
/// 这里只做 XAML 与皮肤（系统等宽字体、整数倍字号、主题画刷）；页与条目的解码、内存发送箱、离线队列、对账、
/// 增量合并与请求体都在 Dsh.Core，与经典聊天视图调用的是同一组函数（tech/windows-client 的 pixel-chat-shares-chat-core）。
/// 聊天条目正文只在内存流转：不写日志、不进诊断，也不进异常文案与界面提示。
/// 对外方法都不抛异常：主窗口与像素办公室在界面线程上直接调用，出了问题只在面板里提示。
/// </summary>
public sealed partial class PixelChatView : UserControl
{
    /// <summary>基准字号：面板里的文字都是它的整数倍（正文 14，标题 28，见 PixelChatView.xaml）。</summary>
    private const double BaseFontSize = 14;

    private enum LoadState
    {
        /// <summary>还没有读过这个聊天。</summary>
        NotLoaded,
        Ready,
        /// <summary>远端没有这个聊天端点（旧远端）：显示「此远端版本不支持」。</summary>
        Unsupported,
        Failed,
        /// <summary>离线查看且本地库里没有这个聊天的缓存。</summary>
        OfflineNoCache,
    }

    /// <summary>一个聊天的内存状态；按聊天缓存在 <see cref="_cache"/> 里，切走再回来接着用。</summary>
    private sealed class ChatState
    {
        /// <summary>Bot 私聊：渲染好的条目。</summary>
        public List<ChatRender.Item> Items = [];

        /// <summary>
        /// Bot 私聊列表最前面来自更早页的条数（更早页来自更早的会话，序号按会话编号）：对账的行与窗口只取其后的最新会话那一段。
        /// </summary>
        public int EarlierCount;

        /// <summary>群聊：服务端条目原文（增量合并、对账与渲染都从它来，名册或语言变了重新渲染即可）。</summary>
        public List<DsbotModels.ChatItem> RoomItems = [];

        /// <summary>更早一页的游标；为 null 表示已经到最早。</summary>
        public DshJsonValue? Cursor;

        /// <summary>群聊已经翻出过更早页（整页回退时要把它们接在新整页前面）。</summary>
        public bool EarlierLoaded;

        public string? SessionId;

        /// <summary>最新会话里已在列表上的消息序号（feed 事件去重用，规则在 Core）；随这个聊天一起缓存。</summary>
        public readonly ChatRender.LatestSessionSeqs LatestSeqs = new();

        /// <summary>群聊的增量游标；只在内存里（live-sync-043）。</summary>
        public RoomTip? Tip;

        public LoadState Load;
    }

    private readonly Outbox _ownOutbox = new();
    private readonly ChatStateCache<ChatState> _cache = new();
    private readonly ChatRender.StreamBuffer _stream = new();
    private readonly UnifiedComposerControl _composer;

    /// <summary>请求在途的本地行：出意外时把它们从「发送中」放回「未发送」，不让一行永远卡住。</summary>
    private readonly HashSet<long> _inFlight = [];

    private Outbox _outbox;
    private WindowsSessionController? _controller;
    private Func<string?>? _hostKey;
    private Action<string>? _openInClassic;

    private string? _targetId;
    private bool _isRoom;

    /// <summary>面板正处在房间内部或私聊里（命令栏的命令据此决定有没有去处）。</summary>
    private bool _shown;
    private string _title = "";
    private IReadOnlyDictionary<string, RoomChat.Speaker> _roster = new Dictionary<string, RoomChat.Speaker>();
    private string _rosterSignature = "";
    private ChatState _state = new();
    private string? _streamText;
    private string? _notice;

    /// <summary>换了聊天就加一：在途的读取回来时对不上就丢弃。</summary>
    private int _loadToken;
    private bool _loadingEarlier;
    private bool _refreshing;
    private bool _refreshAgain;
    private bool _newPartBusy;
    private bool _isAtBottom = true;
    private int _unseenBelow;

    public PixelChatView()
    {
        InitializeComponent();
        _outbox = _ownOutbox;
        _composer = new UnifiedComposerControl(showAttachButton: false, maxInputHeight: 96);
        _composer.SendRequested += () => _ = GuardAsync(SendComposerAsync);
        ComposerSlot.Content = _composer;
        // 面板从收起到展开（窄窗口变宽）：之前贴着底部的，布局出来后继续贴着底部
        MessageScroller.SizeChanged += (_, _) =>
        {
            if (_isAtBottom && _targetId is not null)
            {
                MessageScroller.ChangeView(null, MessageScroller.ScrollableHeight + 1000, null, disableAnimation: true);
            }
        };
        ApplyLocalization();
    }

    private Brush PrimaryBrush => BrushPrimary.Background;

    private Brush SecondaryBrush => BrushSecondary.Background;

    private Brush StrokeBrush => BrushStroke.Background;

    private Brush SurfaceBrush => BrushSurface.Background;

    private Brush AccentBrush => BrushAccent.Background;

    private Brush OnAccentBrush => BrushOnAccent.Background;

    private Brush WarningFgBrush => BrushWarningFg.Background;

    private Brush WarningContainerBrush => BrushWarningContainer.Background;

    // ---- 主窗口与像素办公室的接线 ----

    /// <param name="sharedOutbox">经典界面与像素聊天面板共用的内存发送箱；不传时自建。</param>
    /// <param name="hostKey">当前 harness 源的 Host 头：聊天缓存、发送箱与离线队列的键都按它隔离。</param>
    /// <param name="openInClassic">「在经典界面中打开」：关掉像素办公室开关并在经典界面里打开这个聊天。</param>
    public void Bind(
        WindowsSessionController controller,
        Outbox? sharedOutbox,
        Func<string?> hostKey,
        Action<string> openInClassic)
    {
        _controller = controller;
        _outbox = sharedOutbox ?? _ownOutbox;
        _hostKey = hostKey;
        _openInClassic = openInClassic;
    }

    /// <summary>
    /// 去处换到某个房间或 Bot（或者又回到了同一个）：切到这个聊天并保证它已经加载。
    /// <paramref name="sessionId"/> 是房间在团队状态里的会话（群文字提交用），没有时用房间 id。
    /// </summary>
    public void Show(string targetId, bool isRoom, string title, string? sessionId = null) => Safe(() =>
    {
        _shown = true;
        TitleText.Text = title;
        _title = title;
        ToolTipService.SetToolTip(TitleText, title);
        if (_targetId != targetId || _isRoom != isRoom)
        {
            var key = ChatStateCache<ChatState>.Key(_hostKey?.Invoke(), isRoom ? "room" : "bot", targetId);
            _state = _cache.Get(key) ?? new ChatState();
            _cache.Put(key, _state);
            _targetId = targetId;
            _isRoom = isRoom;
            if (sessionId is not null) _state.SessionId = sessionId;
            _loadToken++;
            _stream.Settle();
            _streamText = null;
            _notice = null;
            _unseenBelow = 0;
            _isAtBottom = true;
            _rosterSignature = "";
            if (_state.Load is LoadState.NotLoaded or LoadState.Failed) _ = GuardAsync(LoadFirstPageAsync);
        }
        // 命令栏只属于 Bot 私聊（新建分段、运行统计与 Bot 间消息都是 Bot 的）
        CommandBar.Visibility = isRoom ? Visibility.Collapsed : Visibility.Visible;
        Render();
    });

    /// <summary>离开房间内部与私聊（回到楼层或总览）：聊天状态留着，命令不再有去处。</summary>
    public void Hide() => Safe(() => _shown = false);

    /// <summary>面板正在某个房间或 Bot 的聊天上（命令栏的命令有去处）。</summary>
    public bool ChatShown => _shown && _targetId is not null;

    /// <summary>像素办公室重新显示时调用：没加载过的先加载，群聊补一次增量刷新。</summary>
    public void Resume() => Safe(() =>
    {
        if (_targetId is null) return;
        if (_state.Load is LoadState.NotLoaded or LoadState.Failed)
        {
            _ = GuardAsync(LoadFirstPageAsync);
            return;
        }
        if (_isRoom) RequestRefresh();
        Render();
    });

    /// <summary>团队状态更新：回车发送的偏好与聊天名称跟着走；群聊里成员名称变了才重画。</summary>
    public void UpdateSnapshot(
        WindowsSessionSnapshot snapshot,
        string title,
        IReadOnlyDictionary<string, RoomChat.Speaker>? roster) => Safe(() =>
    {
        _composer.EnterToSend = snapshot.EnterToSend;
        if (_targetId is not null && title != _title)
        {
            _title = title;
            TitleText.Text = title;
            ToolTipService.SetToolTip(TitleText, title);
            Render();
        }
        if (roster is null) return;
        _roster = roster;
        if (!_isRoom || _targetId is null || _state.RoomItems.Count == 0) return;
        var signature = string.Join("|", _state.RoomItems.Select(SpeakerName));
        if (signature == _rosterSignature) return;
        _rosterSignature = signature;
        Render();
    });

    /// <summary>focus-composer（Ctrl+L）：把键盘焦点放进输入框；没有打开的聊天时返回 false。</summary>
    public bool FocusComposer()
    {
        var handled = false;
        Safe(() =>
        {
            if (!ChatShown) return;
            _composer.FocusInput();
            handled = true;
        });
        return handled;
    }

    /// <summary>new-part（Ctrl+N）：只在 Bot 私聊里新建分段，房间内部不执行（返回 false）。</summary>
    public bool TriggerNewPart()
    {
        var handled = false;
        Safe(() =>
        {
            if (!ChatShown || _isRoom) return;
            handled = true;
            if (!_newPartBusy) _ = GuardAsync(NewPartAsync);
        });
        return handled;
    }

    /// <summary>清除离线缓存后由主窗口调用：内存里的聊天页缓存一并作废（当前显示的内容不动）。</summary>
    public void InvalidateChatMemory() => Safe(_cache.Clear);

    /// <summary>全部可见文案经 I18n；语言切换后按新语言重画。</summary>
    public void ApplyLocalization() => Safe(ApplyLocalizationCore);

    private void ApplyLocalizationCore()
    {
        var openInClassic = I18n.Tr("在经典界面中打开", "Open in the classic view");
        AutomationProperties.SetName(OpenInClassicButton, openInClassic);
        ToolTipService.SetToolTip(OpenInClassicButton, openInClassic);
        NewPartButton.Content = I18n.Tr("新建分段", "New part");
        RunStatsButton.Content = I18n.Tr("运行统计", "Run stats");
        ExchangeButton.Content = I18n.Tr("Bot 间消息", "Bot exchange");
        var newPartName = I18n.Tr("新建聊天分段 (Ctrl+N)", "New chat part (Ctrl+N)");
        AutomationProperties.SetName(NewPartButton, newPartName);
        ToolTipService.SetToolTip(NewPartButton, newPartName);
        AutomationProperties.SetName(MessageScroller, I18n.Tr("消息列表", "Messages"));
        _composer.SetLabels(I18n.Tr("发送", "Send"));
        _composer.SetInputName(I18n.Tr("消息输入框", "Message input"));
        TitleText.Text = _title;
        ToolTipService.SetToolTip(TitleText, _title);
        if (_targetId is not null) Render();
    }

    // ---- 取数 ----

    private string? ChatKey => _targetId is null
        ? null
        : ChatStateCache<ChatState>.Key(_hostKey?.Invoke(), _isRoom ? "room" : "bot", _targetId);

    /// <summary>在途的读取回来时还在同一个聊天上才采用。</summary>
    private bool Current(int token) => token == _loadToken && _targetId is not null && _controller is not null;

    private Task LoadFirstPageAsync() => _isRoom ? LoadRoomAsync(_loadToken) : LoadBotAsync(_loadToken);

    private async Task LoadBotAsync(int token)
    {
        if (!Current(token)) return;
        var result = await _controller!.CallBotActionAsync("chat", BotChatApi.ChatPayload(_targetId!));
        if (!Current(token)) return;
        switch (ChatCommands.Classify(result))
        {
            case ChatCommands.ReadOutcome.Ok ok when DsbotModels.DecodeChatPage(ok.Value) is { } page:
                var rendered = ChatRender.Render(page);
                _state.Items = rendered.Items.ToList();
                _state.EarlierCount = 0;
                // 首页属于最新会话：feed 事件的去重只认这一页与之后接上的条目（更早页是更早的会话，序号会重号）
                _state.LatestSeqs.Reset(_state.Items);
                _state.Cursor = rendered.Cursor;
                _state.SessionId = page.SessionId ?? _targetId;
                _state.Load = LoadState.Ready;
                _notice = null;
                Reconcile();
                break;
            case ChatCommands.ReadOutcome.Unsupported:
                if (_state.Load != LoadState.Ready) _state.Load = LoadState.Unsupported;
                break;
            default:
                ReadFailed();
                break;
        }
        Render();
    }

    /// <summary>读群聊的整页（不带 cursor 的首屏）。后台刷新走 <paramref name="quiet"/>：已经有内容时失败不出提示。</summary>
    private async Task LoadRoomAsync(int token, bool quiet = false)
    {
        if (!Current(token)) return;
        var result = await _controller!.CallBotActionAsync("room-chat", RoomChat.RoomChatRequest(_targetId!));
        if (!Current(token)) return;
        var page = RoomRead(result, quiet);
        if (page is not null)
        {
            ApplyRoomFull(page);
            if (!quiet) _notice = null;
        }
        Render();
    }

    private RoomChat.RoomPage? RoomRead(DsbotApi.Result result, bool quiet)
    {
        switch (ChatCommands.Classify(result))
        {
            case ChatCommands.ReadOutcome.Ok ok:
                return RoomChat.DecodeRoomPage(ok.Value);
            case ChatCommands.ReadOutcome.Unsupported:
                if (_state.Load != LoadState.Ready) _state.Load = LoadState.Unsupported;
                return null;
            default:
                if (!quiet) ReadFailed();
                return null;
        }
    }

    /// <summary>读不到：离线查看时本地库里没有这一页；在线时是加载失败。已经显示的内容留着不动。</summary>
    private void ReadFailed()
    {
        if (_state.Load == LoadState.Ready)
        {
            _notice = I18n.Tr(
                "刷新失败，显示的还是上一次读到的内容。",
                "Could not refresh. Showing the content loaded earlier.");
            return;
        }
        _state.Load = _controller?.CurrentSnapshot.OfflineViewing == true ? LoadState.OfflineNoCache : LoadState.Failed;
    }

    private void ApplyRoomFull(RoomChat.RoomPage page)
    {
        var tip = RoomSync.DecodeTip(page.Tip);
        // 已经翻出过更早页、而且还是同一个会话分段：把整页接在更早页后面，翻页游标继续沿用旧的
        var keepEarlier = _state.Load == LoadState.Ready && _state.EarlierLoaded
            && _state.Tip is { } oldTip && RoomSync.SameOrigin(oldTip, tip);
        var merged = RoomSync.MergeFull(_state.RoomItems, page.Items, keepEarlier);
        _state.RoomItems = merged.Items.ToList();
        if (!merged.KeptEarlier)
        {
            _state.Cursor = page.Cursor;
            _state.EarlierLoaded = false;
        }
        _state.Tip = tip;
        _state.SessionId ??= page.RoomId;
        _state.Load = LoadState.Ready;
        _rosterSignature = "";
        Reconcile();
    }

    /// <summary>采用一页增量：<paramref name="merged"/> 是 Core 已经算好的接法（只合并一次），这里只落到状态上。</summary>
    private void ApplyRoomIncremental(RoomTip after, RoomChat.RoomPage delta, RoomSync.Incremental merged)
    {
        foreach (var (index, item) in merged.Updated) _state.RoomItems[index] = item;
        _state.RoomItems.AddRange(merged.Appended);
        // 采用判定已保证这一页带可解码的 tip；兜底留在请求时的 tip，宁可下次多读一页整页
        _state.Tip = RoomSync.DecodeTip(delta.Tip) ?? after;
        if (merged.Appended.Count > 0) NewContent();
        Reconcile();
    }

    /// <summary>群聊刷新：单飞——已经在刷新时又来了信号，只记一笔，刷完再来一次。</summary>
    private void RequestRefresh()
    {
        if (!_isRoom || _targetId is null || _controller is null) return;
        if (_refreshing)
        {
            _refreshAgain = true;
            return;
        }
        _ = GuardAsync(RefreshRoomAsync);
    }

    /// <summary>
    /// 群聊刷新：带着 tip 走增量快路径。服务端 fail-closed 退回的整页直接采用（它已照首页记进离线缓存，不再取一次）；
    /// 没有 tip（旧远端）、带 tip 的读不到、或增量页接不到已显示条目后面时另取整页。怎么用这一页由 Core 的 RoomSync.TakeRefresh 判定。
    /// </summary>
    private async Task RefreshRoomAsync()
    {
        _refreshing = true;
        try
        {
            do
            {
                _refreshAgain = false;
                var token = _loadToken;
                if (!Current(token) || !_isRoom || _state.Load != LoadState.Ready) continue;
                RoomChat.RoomPage? page = null;
                RoomSync.Refresh? taken = null;
                if (_state.Tip is { } tip)
                {
                    page = await _controller!.FetchRoomChatTipAsync(_targetId!, tip.Raw);
                    if (!Current(token)) continue;
                    taken = RoomSync.TakeRefresh(page, tip, _state.RoomItems);
                }
                if (taken is not { UsePage: true })
                {
                    var result = await _controller!.CallBotActionAsync("room-chat", RoomChat.RoomChatRequest(_targetId!));
                    if (!Current(token)) continue;
                    page = RoomRead(result, quiet: true);
                }
                if (page is null)
                {
                    Render();
                    continue;
                }
                if (taken is { UsePage: true, UseIncremental: true })
                    ApplyRoomIncremental(_state.Tip!, page, taken.Merged!);
                else
                    ApplyRoomFull(page);
                Render();
            } while (_refreshAgain);
        }
        finally
        {
            _refreshing = false;
        }
    }

    private async Task LoadEarlierAsync()
    {
        if (_loadingEarlier || _state.Cursor is null || _targetId is null || _controller is null) return;
        var token = _loadToken;
        var cursor = _state.Cursor;
        var keepOffset = !_isAtBottom;
        var offset = MessageScroller.VerticalOffset;
        var extent = MessageScroller.ExtentHeight;
        _loadingEarlier = true;
        Render();
        try
        {
            if (_isRoom)
            {
                // 群聊的更早页：room-chat {roomId, cursor}
                var result = await _controller.CallBotActionAsync("room-chat", RoomChat.RoomChatRequest(_targetId, DshJson.Encode(cursor)));
                if (!Current(token)) return;
                var page = RoomRead(result, quiet: true);
                if (page is null)
                {
                    _notice = I18n.Tr("更早的消息加载失败，请稍后重试。", "Earlier messages could not be loaded. Try again later.");
                }
                else
                {
                    _state.RoomItems = RoomSync.MergeEarlier(_state.RoomItems, page.Items).ToList();
                    _state.Cursor = page.Cursor;
                    _state.EarlierLoaded = true;
                    _rosterSignature = "";
                    Reconcile();
                }
            }
            else
            {
                var page = await _controller.FetchEarlierAsync(_state.SessionId ?? _targetId, cursor);
                if (!Current(token)) return;
                if (page is null)
                {
                    _notice = I18n.Tr("更早的消息加载失败，请稍后重试。", "Earlier messages could not be loaded. Try again later.");
                }
                else
                {
                    var rendered = ChatRender.Render(page);
                    _state.Items.InsertRange(0, rendered.Items);
                    _state.EarlierCount += rendered.Items.Count;
                    _state.Cursor = rendered.Cursor;
                }
            }
        }
        finally
        {
            _loadingEarlier = false;
            if (Current(token)) Render(keepOffset ? (offset, extent) : null);
        }
    }

    // ---- 发送、重试、删除与对账 ----

    private Task SendComposerAsync() => SendTextAsync(_composer.Text.Trim());

    private async Task SendTextAsync(string text)
    {
        if (text.Length == 0 || _targetId is null || _controller is null) return;
        var key = ChatKey;
        if (key is null) return;
        var sessionId = _state.SessionId ?? _targetId;
        var window = ChatOutboxRules.SendWindow(_isRoom, RoomMaxTime, LatestSessionItems);

        // 离线查看中：请求发不出去，文字排进既有的本地发送队列，联网后按先后自动补发（与经典界面一致）
        if (_controller.CurrentSnapshot.OfflineViewing)
        {
            if (_controller.SendQueueIsFull)
            {
                ShowNotice(I18n.Tr("离线排队的消息已满（200 条），请先删除一些", "The offline queue is full (200). Delete some queued messages first."));
                return;
            }
            _composer.Text = "";
            var queued = await _controller.QueueOfflineSendAsync(new SendQueue.Draft(_outbox.ReserveId(), key, sessionId, text, window));
            if (!queued)
            {
                // 预检之后队列刚好被占满：不丢用户写的内容
                _composer.Text = text;
                ShowNotice(I18n.Tr("离线排队的消息已满（200 条），请先删除一些", "The offline queue is full (200). Delete some queued messages first."));
                return;
            }
            ShowNotice(_controller.SendQueueStorageFailed
                ? I18n.Tr(
                    "排队消息没能保存到本地，重启应用后会丢失；联网后请确认它已经发出",
                    "Queued messages could not be saved on this device and will be lost if the app restarts. Check that they were sent once you are back online.")
                : null);
            Render();
            ScrollToBottom();
            return;
        }

        // 在线：输入框立即清空，这一条以「发送中」出现在末尾，带上这一次发送的 requestId
        _composer.Text = "";
        ShowNotice(null);
        var entry = _outbox.Add(key, text, text, [], window, ChatSend.NewRequestId());
        _inFlight.Add(entry.Id);
        Render();
        ScrollToBottom();
        var outcome = await DispatchAsync(sessionId, entry);
        FinishSend(entry.Id, outcome);
    }

    private Task<ChatSend.Outcome> DispatchAsync(string sessionId, Outbox.Entry entry) => _isRoom
        ? _controller!.SendRoomPromptAsync(sessionId, entry.Text, entry.RequestId ?? ChatSend.NewRequestId())
        : _controller!.SendTextWithRequestIdAsync(sessionId, entry.Text, entry.RequestId ?? ChatSend.NewRequestId());

    private void FinishSend(long entryId, ChatSend.Outcome outcome)
    {
        _inFlight.Remove(entryId);
        if (_outbox.Get(entryId) is not { } entry) return;
        // 服务器没能确认落盘、并给了另一个 requestId：重试时改用它（重放去重，不会重复投递）。规则在 Core 的
        // ChatSend.RequestIdForRetry：给了另一个 id 就用它，否则沿用这一行原来的 id
        var retryId = ChatSend.RequestIdForRetry(entry.RequestId, outcome);
        if (retryId != entry.RequestId) _outbox.SetRequestId(entryId, retryId);
        _outbox.SetState(entryId, ChatSend.StateAfter(outcome));
        // 发送途中用户已经切到别的聊天：行留在它自己的聊天里，提示与刷新不落到当前这个聊天上
        if (entry.ChatKey != ChatKey) return;
        ShowNotice(outcome is ChatSend.Outcome.Accepted
            ? null
            : I18n.Tr(
                $"{ChatSend.FailureText(outcome)}，可点按重试",
                $"{ChatSend.FailureText(outcome)}. Tap retry to send it again"));
        Reconcile();
        // 群的 feed 不推用户消息：成功后立刻重读群页，让服务端的用户行确认这条本地行
        if (_isRoom) RequestRefresh();
        Render();
    }

    /// <summary>点按「重试」：只重新发送一次，沿用这一行原来的 requestId；发送中的行点按无效。</summary>
    private async Task RetryAsync(long entryId)
    {
        if (_controller is null || _targetId is null) return;
        if (SendQueue.IsQueueEntry(entryId))
        {
            await RetryQueuedAsync(SendQueue.OutboxIdOf(entryId));
            return;
        }
        if (_outbox.Get(entryId) is not { } entry || !ChatSend.CanRetry(entry.State)) return;
        if (_controller.CurrentSnapshot.OfflineViewing)
        {
            ShowNotice(I18n.Tr("离线中发不出去，联网后再点按重试", "You're offline. Retry once you are back online"));
            return;
        }
        _outbox.SetState(entryId, Outbox.EntryState.Sending);
        var sessionId = _state.SessionId ?? _targetId;
        Render();
        _inFlight.Add(entryId);
        var outcome = await DispatchAsync(sessionId, entry);
        FinishSend(entryId, outcome);
    }

    /// <summary>
    /// 重试一条补发失败的离线排队消息：先确认它还是这个聊天的未发送行，再从队列取出、放回内存发送箱，
    /// 之后与在线发送的行完全一样（新生成 requestId，只发一次，失败转「未发送」等用户再点）。
    /// </summary>
    private async Task RetryQueuedAsync(long outboxId)
    {
        if (_controller is null || _targetId is null || ChatKey is not { } key) return;
        if (!_controller.QueuedSendRows(key).Any(r => r.OutboxId == outboxId && r.State == SendQueue.RowState.Failed))
        {
            Render();
            return;
        }
        if (_controller.CurrentSnapshot.OfflineViewing)
        {
            ShowNotice(I18n.Tr("离线中发不出去，联网后再点按重试", "You're offline. Retry once you are back online"));
            return;
        }
        if (_controller.TakeQueuedSendForRetry(outboxId) is not { } taken)
        {
            Render();
            return;
        }
        var sessionId = _state.SessionId ?? _targetId;
        var entry = _outbox.Restore(SendQueue.ToEntry(taken) with
        {
            State = Outbox.EntryState.Sending,
            RequestId = ChatSend.NewRequestId(),
        });
        Render();
        _inFlight.Add(entry.Id);
        var outcome = await DispatchAsync(sessionId, entry);
        FinishSend(entry.Id, outcome);
    }

    /// <summary>删除一条本地行：内存发送箱的行直接丢掉；离线队列的行（排队中、已发送、未发送）从队列删除。</summary>
    private void DeleteEntry(long entryId)
    {
        if (SendQueue.IsQueueEntry(entryId)) _controller?.DeleteQueuedSend(SendQueue.OutboxIdOf(entryId));
        else _outbox.Remove(entryId);
        Render();
    }

    private long RoomMaxTime => ChatOutboxRules.MaxTime(ChatOutboxRules.RoomUserRows(_state.RoomItems));

    /// <summary>
    /// 私聊里属于最新会话的条目（不含翻出的更早页）。对账的行与窗口都只取这一段：更早页来自更早的会话、序号按会话编号，
    /// 按整个列表取时，新消息的序号排不到更早会话的最大序号之后，本地行会一直停在「等待确认」（规则在 Core）。
    /// </summary>
    private IEnumerable<ChatRender.Item> LatestSessionItems =>
        ChatOutboxRules.LatestSessionItems(_state.Items, _state.EarlierCount);

    /// <summary>
    /// 用服务端用户行对账，消掉已被确认的本地行；规则与经典界面是 Core 里的同一份（ChatOutboxRules）。
    /// 聊天里早前已有的相同文字排在窗口之前，不会被误当成新消息的确认。
    /// </summary>
    private void Reconcile()
    {
        if (_controller is null || ChatKey is not { } key) return;
        IReadOnlyList<Outbox.UserRow> rows = _isRoom
            ? ChatOutboxRules.RoomUserRows(_state.RoomItems)
            : ChatOutboxRules.BotUserRows(LatestSessionItems);
        var result = ChatOutboxRules.Reconcile(_outbox, key, rows, _controller.QueuedSendRows(key));
        foreach (var outboxId in result.RemovedQueueRows) _controller.DeleteQueuedSend(outboxId);
    }

    // ---- feed 事件与队列变化 ----

    /// <summary>
    /// 会话控制器的聊天事件。私聊照经典界面的做法从事件里接上消息与流式输出；群聊不从事件里拼条目，
    /// 只把 room 信号并成一次增量刷新（feed 与增量页各带一次的同一条消息由 Core 的合并去重）。
    /// </summary>
    public void OnChatFeedEvent(ChatFeedEvent ev) => Safe(() =>
    {
        if (_targetId is null || _controller is null) return;
        var obj = DshJson.Parse(ev.Data)?.AsObject;
        if (obj is null) return;
        if (_isRoom)
        {
            var mine = ev.SessionId is null || ev.SessionId == _state.SessionId;
            if (ev.Event == "room" ? RoomChat.RoomFeedTarget(ev.Data) == _targetId : ev.Event == "message" && mine)
            {
                RequestRefresh();
            }
            return;
        }
        if (ev.SessionId is not null && _state.SessionId is not null && ev.SessionId != _state.SessionId) return;
        if (ev.Event == "stream")
        {
            var phase = obj.GetNonEmptyString("phase");
            var updated = _stream.OnStream(_targetId, _state.SessionId, obj.GetNonEmptyString("attemptId"), phase, obj.GetString("text"));
            if (updated is not null) _streamText = updated.Length > 0 ? updated : null;
            if (phase == "end")
            {
                var settled = _stream.Settle();
                _streamText = null;
                if (!string.IsNullOrEmpty(settled)) ApplyAppend(ChatRender.AppendBotMessage(_state.Items, settled, null));
            }
            if (updated is not null) Render();
            return;
        }
        if (ev.Event != "message") return;
        // 用户行从事件数据的 item 里读（与经典界面一致）：发送箱靠它及时确认本地行
        var message = DsbotModels.FeedMessageObject(obj);
        var rawItem = new DsbotModels.ChatItem(
            message.GetNonEmptyString("kind"),
            message.GetString("text"),
            message.GetLong("time"),
            message.GetLong("seq"),
            message.GetLong("turn"),
            message);
        // 重连后重读的首页与随后晚到的同一条事件会各带一次：序号已经在最新会话里的条目不再重复接
        if (rawItem.Seq is { } feedSeq && _state.LatestSeqs.Contains(feedSeq)) return;
        if (rawItem.Kind == "bot" && rawItem.Text is { } botText)
        {
            _stream.Settle();
            _streamText = null;
            ApplyAppend(ChatRender.AppendBotMessage(_state.Items, botText, rawItem.Seq));
        }
        else if (ChatRender.RenderItem(rawItem) is { } rendered)
        {
            _state.Items.Add(rendered);
        }
        // 接上或升级的都是列表末尾那一条
        if (_state.Items.Count > 0) _state.LatestSeqs.Note(_state.Items[^1]);
        Reconcile();
        NewContent();
        Render();
    });

    private void ApplyAppend(ChatRender.AppendDecision decision)
    {
        switch (decision)
        {
            case ChatRender.AppendDecision.Upgrade up when up.Index >= 0 && up.Index < _state.Items.Count:
                _state.Items[up.Index] = new ChatRender.Item.Message(up.Upgraded);
                break;
            case ChatRender.AppendDecision.Add add:
                _state.Items.Add(add.NewItem);
                break;
        }
    }

    /// <summary>
    /// feed 重连后由主窗口调用（断线窗口里的消息不可重放）：群聊走增量刷新，私聊重读首页。
    /// 群聊还没读成过（离线查看时本地没有这一页、或上次读失败）就没有 tip 可带：读一次整页，重连后自己恢复。
    /// </summary>
    public void ChatReloadRequired() => Safe(() =>
    {
        if (_targetId is null || _state.Load == LoadState.NotLoaded) return;
        if (_isRoom)
        {
            if (_state.Load != LoadState.Ready)
            {
                _ = GuardAsync(() => LoadRoomAsync(_loadToken));
                return;
            }
            RequestRefresh();
            return;
        }
        _stream.Settle();
        _streamText = null;
        _ = GuardAsync(() => LoadBotAsync(_loadToken));
    });

    /// <summary>离线队列有变化（入队、补发推进、对账移除）：重画本地行；群里有刚补发成功的行时重读群页。</summary>
    public void OnSendQueueChanged() => Safe(() =>
    {
        if (_targetId is null) return;
        Reconcile();
        if (_isRoom && ChatKey is { } key && _controller is { } controller
            && controller.QueuedSendRows(key).Any(r => r.State == SendQueue.RowState.Sent))
        {
            RequestRefresh();
        }
        Render();
    });

    // ---- 命令栏 ----

    private async Task NewPartAsync()
    {
        if (_targetId is null || _controller is null) return;
        _newPartBusy = true;
        try
        {
            // 写操作单次发出、在途不连点、不自动重试；不调用 0.4.7 上已不存在的 bot-open-part 与 bot-new-part
            var outcome = ChatCommands.ClassifyNewPart(
                await _controller.CallBotActionAsync("new-part", ChatCommands.NewPartPayload(_targetId)));
            if (outcome is ChatCommands.NewPartOutcome.Started started && ChatKey is { } key)
            {
                // 新分段是一个新的会话：团队状态里的 Bot 资料与这个聊天的内存状态都要换成新的
                await _controller.RefreshStateAsync();
                _cache.Invalidate(key);
                _loadToken++;
                _state = new ChatState { SessionId = started.SessionId };
                _cache.Put(key, _state);
                _stream.Settle();
                _streamText = null;
                await LoadBotAsync(_loadToken);
            }
            ShowNotice(ChatCommands.NewPartText(outcome));
        }
        finally
        {
            _newPartBusy = false;
        }
    }

    private async Task RunStatsAsync()
    {
        if (_targetId is null || _controller is null) return;
        // 运行统计以 botId 查询（只发 sessionId 的请求不带 botId，服务端回 Unknown Bot）
        var result = await _controller.CallBotActionAsync("run-stats", ChatCommands.RunStatsPayload(_targetId));
        await ShowReadResultAsync(I18n.Tr("运行统计", "Run stats"), result, ChatCommands.RunStatsText);
    }

    private async Task ExchangeAsync()
    {
        if (_targetId is null || _controller is null || XamlRoot is null) return;
        // Bot 间消息：exchange {a} 取当前 Bot 与其他 Bot 之间的记录
        var title = I18n.Tr("Bot 间消息", "Bot exchange");
        var result = await _controller.CallBotActionAsync("exchange", ChatCommands.ExchangePayload(_targetId));
        if (ChatCommands.Classify(result) is not ChatCommands.ReadOutcome.Ok ok)
        {
            await ShowReadResultAsync(title, result, _ => "");
            return;
        }
        var records = ChatCommands.ExchangeRecords(ok.Value);
        if (records.Count == 0)
        {
            await ShowDialogAsync(title, I18n.Tr("暂无 Bot 间记录", "No messages between Bots yet"));
            return;
        }
        var list = new StackPanel { Spacing = 8 };
        // 与 ShowDialogAsync 同一种皮肤：面板里的对话框一律用等宽字体与基准字号（对话框不在面板的可视树里，不会继承）
        var dialog = new ContentDialog
        {
            Title = title,
            FontFamily = FontFamily,
            FontSize = BaseFontSize,
            Content = new ScrollViewer { MaxHeight = 420, Content = list },
            XamlRoot = XamlRoot,
        };
        foreach (var record in records)
        {
            list.Children.Add(new TextBlock { Text = "· " + record.Text, TextWrapping = TextWrapping.Wrap, IsTextSelectionEnabled = true });
            // 服务端截断了长文：经 exchange-text {id, a} 取全文
            if (record is { Truncated: true, Id: { } recordId })
            {
                var fullText = new Button { Content = I18n.Tr("查看全文", "Show full text"), FontSize = BaseFontSize, Padding = new Thickness(8, 2, 8, 2) };
                fullText.Click += async (_, _) =>
                {
                    dialog.Hide();
                    var text = await _controller.CallBotActionAsync("exchange-text", ChatCommands.ExchangeTextPayload(recordId, _targetId!));
                    if (ChatCommands.Classify(text) is ChatCommands.ReadOutcome.Ok full
                        && ChatCommands.ExchangeFullText(full.Value) is { } body)
                    {
                        await ShowDialogAsync(title, body);
                    }
                    else
                    {
                        await ShowReadResultAsync(title, text, _ => I18n.Tr("这条记录的全文读不出来。", "The full text of this record could not be read."));
                    }
                };
                list.Children.Add(fullText);
            }
        }
        await dialog.ShowWithDefaultsAsync();
    }

    private async Task ShowReadResultAsync(string title, DsbotApi.Result result, Func<DshJsonValue, string> format)
    {
        switch (ChatCommands.Classify(result))
        {
            case ChatCommands.ReadOutcome.Ok ok:
                await ShowDialogAsync(title, format(ok.Value));
                break;
            case ChatCommands.ReadOutcome.Unsupported:
                ShowNotice(ChatCommands.UnsupportedText);
                break;
            case ChatCommands.ReadOutcome.Failed failed:
                ShowNotice(ChatCommands.ReadFailureText(failed));
                break;
        }
    }

    /// <summary>面板里的对话框：等宽字体；关闭键与默认键由 DialogHelper 统一补上（Esc 取消，Enter 落在关闭上）。</summary>
    private async Task ShowDialogAsync(string title, string body)
    {
        if (XamlRoot is null) return;
        var dialog = new ContentDialog
        {
            Title = title,
            FontFamily = FontFamily,
            FontSize = BaseFontSize,
            Content = new ScrollViewer
            {
                MaxHeight = 420,
                Content = new TextBlock { Text = body, TextWrapping = TextWrapping.Wrap, IsTextSelectionEnabled = true },
            },
            XamlRoot = XamlRoot,
        };
        await dialog.ShowWithDefaultsAsync();
    }

    // ---- 事件 ----

    private void OnOpenInClassicClick(object sender, RoutedEventArgs e) => Safe(() =>
    {
        if (_targetId is { } target) _openInClassic?.Invoke(target);
    });

    private void OnNewPartClick(object sender, RoutedEventArgs e)
    {
        if (!_newPartBusy) _ = GuardAsync(NewPartAsync);
    }

    private void OnRunStatsClick(object sender, RoutedEventArgs e) => _ = GuardAsync(RunStatsAsync);

    private void OnExchangeClick(object sender, RoutedEventArgs e) => _ = GuardAsync(ExchangeAsync);

    private void OnJumpToLatestClick(object sender, RoutedEventArgs e) => Safe(() =>
    {
        if (_targetId is not null) ScrollToBottom();
    });

    private void OnMessageScrollChanged(object sender, ScrollViewerViewChangedEventArgs e) => Safe(() =>
    {
        if (_targetId is null) return;
        _isAtBottom = MessageScroller.ScrollableHeight - MessageScroller.VerticalOffset <= 24;
        if (_isAtBottom)
        {
            _unseenBelow = 0;
            JumpToLatestButton.Visibility = Visibility.Collapsed;
        }
    });

    // ---- 渲染 ----

    /// <summary>群聊条目里发言成员的名称（名册优先，条目里的名为后备，都没有时是通用名称，不显示原始 id）：名册变化时据此判断要不要重画。</summary>
    private string SpeakerName(DsbotModels.ChatItem item) =>
        RoomChat.SpeakerOf(item, _roster)?.Name ?? I18n.Tr("某个 Bot", "a Bot");

    private IReadOnlyList<ChatRender.Item> CurrentItems() => _isRoom
        ? RoomChat.RenderRoom(new RoomChat.RoomPage(_targetId, _state.RoomItems, [], [], null), _roster, includeFailureDetails: true)
        : _state.Items;

    /// <summary>当前聊天要显示的本地行：内存发送箱的行加上离线队列的行，按行号排先后（与经典界面同一套顺序）。</summary>
    private IReadOnlyList<Outbox.Entry> OutboxEntries()
    {
        if (_controller is null || ChatKey is not { } key) return [];
        var queued = _controller.QueuedSendRows(key);
        // 重启后内存发送箱的行号从头开始：让之后的行号都大于队列里留下的，新消息才不会排到旧的排队消息前面
        if (queued.Count > 0) _outbox.ReserveUpTo(queued.Max(r => r.OutboxId));
        return _outbox.Entries(key)
            .Concat(queued.Select(SendQueue.ToEntry))
            .OrderBy(e => SendQueue.IsQueueEntry(e.Id) ? SendQueue.OutboxIdOf(e.Id) : e.Id)
            .ToList();
    }

    /// <param name="keepOffset">翻出更早的一页后，让用户正在看的那一行留在原处（偏移加上内容增加的高度）。</param>
    private void Render((double Offset, double Extent)? keepOffset = null)
    {
        if (_targetId is null) return;
        var atBottom = _isAtBottom;
        MessagesStack.Children.Clear();

        if (_state.Load == LoadState.Ready && _state.Cursor is not null)
        {
            var earlier = new Button
            {
                Content = _loadingEarlier ? I18n.Tr("正在加载…", "Loading…") : I18n.Tr("加载更早的消息", "Load earlier messages"),
                IsEnabled = !_loadingEarlier,
                FontSize = BaseFontSize,
                HorizontalAlignment = HorizontalAlignment.Left,
            };
            earlier.Click += async (_, _) => await GuardAsync(LoadEarlierAsync);
            MessagesStack.Children.Add(earlier);
        }

        foreach (var item in CurrentItems()) MessagesStack.Children.Add(BuildItem(item));
        if (!string.IsNullOrEmpty(_streamText)) MessagesStack.Children.Add(BuildStreamingRow());
        foreach (var entry in OutboxEntries()) MessagesStack.Children.Add(BuildOutboxRow(entry));

        if (MessagesStack.Children.Count == 0) MessagesStack.Children.Add(BuildStatusRow());
        NoticeBar.Visibility = _notice is null ? Visibility.Collapsed : Visibility.Visible;
        NoticeText.Text = _notice ?? "";

        if (keepOffset is { } keep)
        {
            if (!atBottom) RestoreOffset(keep.Offset, keep.Extent);
            else ScrollToBottom();
        }
        else if (atBottom)
        {
            ScrollToBottom();
        }
        JumpToLatestButton.Content = _unseenBelow > 0
            ? I18n.Tr($"{_unseenBelow} 条新消息", _unseenBelow == 1 ? "1 new message" : $"{_unseenBelow} new messages")
            : I18n.Tr("回到最新", "Jump to latest");
    }

    /// <summary>来了新内容：贴着底部就跟着走，否则不动并把「回到最新」亮出来。</summary>
    private void NewContent()
    {
        if (_isAtBottom) return;
        _unseenBelow++;
        JumpToLatestButton.Visibility = Visibility.Visible;
    }

    private void ScrollToBottom()
    {
        if (MessageScroller.ActualHeight <= 0) return;
        _isAtBottom = true;
        _unseenBelow = 0;
        JumpToLatestButton.Visibility = Visibility.Collapsed;
        // ScrollViewer 的范围要到下一轮布局才更新：先量一遍再滚，否则按旧范围滚不到底
        MessageScroller.UpdateLayout();
        MessageScroller.ChangeView(null, MessageScroller.ScrollableHeight + 1000, null, disableAnimation: true);
    }

    private void RestoreOffset(double offset, double extent)
    {
        if (MessageScroller.ActualHeight <= 0) return;
        MessageScroller.UpdateLayout();
        var grown = MessageScroller.ExtentHeight - extent;
        if (grown != 0) MessageScroller.ChangeView(null, offset + grown, null, disableAnimation: true);
    }

    private TextBlock Label(string text, Brush brush) => new()
    {
        Text = text,
        Foreground = brush,
        FontSize = BaseFontSize,
        FontWeight = FontWeights.SemiBold,
        TextTrimming = TextTrimming.CharacterEllipsis,
    };

    private TextBlock Body(string text, Brush brush) => new()
    {
        Text = text,
        Foreground = brush,
        FontSize = BaseFontSize,
        TextWrapping = TextWrapping.Wrap,
        IsTextSelectionEnabled = true,
    };

    private Border Bubble(UIElement child, Brush background, Brush border, Thickness borderThickness) => new()
    {
        Padding = new Thickness(8, 4, 8, 6),
        Background = background,
        BorderBrush = border,
        BorderThickness = borderThickness,
        CornerRadius = new CornerRadius(0),
        Child = child,
    };

    private UIElement BuildItem(ChatRender.Item item)
    {
        var you = I18n.Tr("你", "You");
        switch (item)
        {
            case ChatRender.Item.Message { Data: var data }:
                if (data.FromUser)
                {
                    var mine = new StackPanel { Spacing = 2 };
                    mine.Children.Add(Label(you, OnAccentBrush));
                    mine.Children.Add(Body(data.Markdown, OnAccentBrush));
                    return Bubble(mine, AccentBrush, AccentBrush, new Thickness(0));
                }
                var theirs = new StackPanel { Spacing = 2 };
                theirs.Children.Add(Label(data.SpeakerName ?? _title, SecondaryBrush));
                theirs.Children.Add(Body(data.Markdown, PrimaryBrush));
                return theirs;
            case ChatRender.Item.SystemLine line:
                return new Border
                {
                    BorderBrush = StrokeBrush,
                    BorderThickness = new Thickness(2, 0, 0, 0),
                    Padding = new Thickness(8, 0, 0, 0),
                    Child = Body(line.Text ?? "", SecondaryBrush),
                };
            case ChatRender.Item.ToolCard:
                return BuildPlaceholder(I18n.Tr("工具步骤", "Tool step"), later: "view");
            case ChatRender.Item.Image:
                return BuildPlaceholder(I18n.Tr("图片", "Image"), later: "view");
            case ChatRender.Item.FileAttachment or ChatRender.Item.PresentedFile:
                return BuildPlaceholder(I18n.Tr("文件", "File"), later: "view");
            case ChatRender.Item.InteractiveCard:
                return BuildPlaceholder(I18n.Tr("待处理卡片", "Pending card"), later: "handle");
            case ChatRender.Item.Btw:
                return BuildPlaceholder(I18n.Tr("插话卡", "Side note card"), later: "view");
            default:
                return BuildPlaceholder(I18n.Tr("条目", "Item"), later: "view");
        }
    }

    /// <summary>非文字条目（工具步骤、图片、文件、待处理卡片、插话卡）在聊天骨架里只占一行占位说明，完整能力由后续变更交付。</summary>
    private TextBlock BuildPlaceholder(string kind, string later) => Body(
        later == "handle"
            ? I18n.Tr($"[{kind}] 后续更新支持处理", $"[{kind}] Handling arrives in a later update")
            : I18n.Tr($"[{kind}] 后续更新支持查看", $"[{kind}] Viewing arrives in a later update"),
        SecondaryBrush);

    private UIElement BuildStreamingRow()
    {
        var row = new StackPanel { Spacing = 2 };
        row.Children.Add(Label(_title, SecondaryBrush));
        row.Children.Add(Body(_streamText + "▌", PrimaryBrush));
        return row;
    }

    /// <summary>没有可显示的条目时的一行状态说明（加载中、空聊天、远端不支持、加载失败、离线无缓存）。</summary>
    private UIElement BuildStatusRow()
    {
        if (_state.Load == LoadState.Failed && _controller?.CurrentSnapshot.OfflineViewing != true)
        {
            var panel = new StackPanel { Spacing = 8, Orientation = Orientation.Horizontal };
            panel.Children.Add(Body(I18n.Tr("加载失败。", "Could not load."), SecondaryBrush));
            var retry = new Button { Content = I18n.Tr("重试", "Retry"), FontSize = BaseFontSize, Padding = new Thickness(8, 2, 8, 2) };
            retry.Click += async (_, _) => await GuardAsync(LoadFirstPageAsync);
            panel.Children.Add(retry);
            return panel;
        }
        var text = _state.Load switch
        {
            LoadState.Unsupported => ChatCommands.UnsupportedText,
            LoadState.Failed => I18n.Tr("加载失败，请稍后重试。", "Could not load. Try again later."),
            LoadState.OfflineNoCache => I18n.Tr("离线，暂无缓存内容", "Offline, no cached content yet"),
            LoadState.NotLoaded => I18n.Tr("正在加载…", "Loading…"),
            _ => I18n.Tr("还没有消息。在下方输入，开始对话。", "No messages yet. Type below to start the conversation."),
        };
        return Body(text, SecondaryBrush);
    }

    private UIElement BuildOutboxRow(Outbox.Entry entry)
    {
        var (stateText, glyph) = entry.State switch
        {
            Outbox.EntryState.Queued => (I18n.Tr("排队中，联网后自动发送", "Queued. It sends automatically once back online"), "\uE823"),
            Outbox.EntryState.Sending => (I18n.Tr("发送中…", "Sending…"), "\uE895"),
            Outbox.EntryState.Sent => (I18n.Tr("已发送，等待确认", "Sent, awaiting confirmation"), "\uE73E"),
            _ => (I18n.Tr("未发送，点按重试", "Not sent. Tap retry to send it"), "\uE783"),
        };
        var failed = entry.State == Outbox.EntryState.Failed;
        var queued = entry.State == Outbox.EntryState.Queued;
        // 排队中的行是还没发出去的中性底色，文字用主文字色（OnAccent 只配强调色底，放在浅色底上看不清）
        var foreground = failed ? WarningFgBrush : queued ? PrimaryBrush : OnAccentBrush;
        var background = failed ? WarningContainerBrush : queued ? SurfaceBrush : AccentBrush;

        var stack = new StackPanel { Spacing = 2 };
        stack.Children.Add(Label(I18n.Tr("你", "You"), foreground));
        stack.Children.Add(Body(entry.Display, foreground));
        // 状态行：图标、状态文字、按钮。文字占剩余宽度并可换行——English 下文案更长，横向不换行的面板会把按钮挤出面板
        var footer = new Grid { ColumnSpacing = 8 };
        foreach (var width in new[] { GridLength.Auto, new GridLength(1, GridUnitType.Star), GridLength.Auto, GridLength.Auto })
            footer.ColumnDefinitions.Add(new ColumnDefinition { Width = width });
        // 状态由文字承载：图标只是辅助，读屏不重复念
        var icon = new FontIcon { Glyph = glyph, FontSize = BaseFontSize, Foreground = failed ? WarningFgBrush : foreground, VerticalAlignment = VerticalAlignment.Center };
        AutomationProperties.SetAccessibilityView(icon, AccessibilityView.Raw);
        var state = new TextBlock
        {
            Text = stateText,
            Foreground = foreground,
            FontSize = BaseFontSize,
            TextWrapping = TextWrapping.Wrap,
            VerticalAlignment = VerticalAlignment.Center,
        };
        Grid.SetColumn(state, 1);
        footer.Children.Add(icon);
        footer.Children.Add(state);
        var column = 2;
        if (ChatSend.CanRetry(entry.State))
        {
            var retry = new Button { Content = I18n.Tr("重试", "Retry"), FontSize = BaseFontSize, Padding = new Thickness(8, 2, 8, 2) };
            retry.Click += async (_, _) => await GuardAsync(() => RetryAsync(entry.Id));
            Grid.SetColumn(retry, column++);
            footer.Children.Add(retry);
        }
        if (entry.State is Outbox.EntryState.Failed or Outbox.EntryState.Queued or Outbox.EntryState.Sent)
        {
            // 未发送的可以丢弃；排队中的消息请求还没发出，随时可以撤回；等待确认的也可以删除
            var delete = new Button { Content = I18n.Tr("删除", "Delete"), FontSize = BaseFontSize, Padding = new Thickness(8, 2, 8, 2) };
            delete.Click += (_, _) => Safe(() => DeleteEntry(entry.Id));
            Grid.SetColumn(delete, column++);
            footer.Children.Add(delete);
        }
        stack.Children.Add(footer);
        return Bubble(stack, background, StrokeBrush, new Thickness(1));
    }

    // ---- 出错时的兜底 ----

    private void ShowNotice(string? text)
    {
        _notice = string.IsNullOrWhiteSpace(text) ? null : text;
        if (_targetId is not null) Render();
    }

    /// <summary>同步入口的兜底：任何异常都只在面板里提示，不抛回像素办公室（那会让整块面板变成「不可用」）。</summary>
    private void Safe(Action action)
    {
        try
        {
            action();
        }
        catch (Exception)
        {
            FailPending();
        }
    }

    /// <summary>异步入口的兜底：同上；另外把还在「发送中」的本地行放回「未发送」，等用户决定要不要重试。</summary>
    private async Task GuardAsync(Func<Task> action)
    {
        try
        {
            await action();
        }
        catch (Exception)
        {
            FailPending();
        }
    }

    private void FailPending()
    {
        foreach (var entryId in _inFlight)
        {
            if (_outbox.Get(entryId) is { State: Outbox.EntryState.Sending } entry) _outbox.SetState(entryId, Outbox.EntryState.Failed);
        }
        _inFlight.Clear();
        _loadingEarlier = false;
        try
        {
            _notice = I18n.Tr("聊天面板出了点问题，请稍后重试。", "The chat panel hit a problem. Try again later.");
            if (_targetId is not null) Render();
        }
        catch (Exception)
        {
            // 连重画都失败：不再往上抛，留给像素办公室自己的兜底
        }
    }
}
