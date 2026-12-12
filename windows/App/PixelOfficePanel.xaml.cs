using System.Runtime.InteropServices.WindowsRuntime;
using Dsh.Core;
using Microsoft.UI.Text;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Automation.Peers;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Media.Imaging;

namespace Dsh.App;

/// <summary>搜索结果条目：Core 的搜索结果包一层供建议列表的模板绑定。</summary>
public sealed record PixelSearchChoice(PixelItemKind Kind, string Id, string Name, string Detail)
{
    public override string ToString() => Name;
}

/// <summary>
/// 主窗口交给像素办公室的回调：只经既有的控制器、已读状态与偏好，不新增第二个状态来源
/// （design 的 share-session-controller）。
/// </summary>
internal sealed class PixelOfficeHost
{
    public required Func<ReadState> ReadState { get; init; }

    /// <summary>系统关闭动画或团队偏好为安静动效时为真。</summary>
    public required Func<bool> ReduceMotion { get; init; }

    /// <summary>进入房间或 Bot：设为当前聊天并把本机未读标记清掉（与经典界面同一段代码）。</summary>
    public required Action<string> OpenTarget { get; init; }

    /// <summary>聊天面板的「在经典界面中打开」：关掉像素办公室开关并在经典界面里打开这个聊天。</summary>
    public required Action<string> OpenInClassic { get; init; }

    /// <summary>像素聊天面板用的会话控制器：与经典界面是同一个，不为像素办公室另起连接。</summary>
    public required WindowsSessionController Controller { get; init; }

    /// <summary>经典界面与像素聊天面板共用的内存发送箱：未送达与等待确认的消息换一套界面也看得到。</summary>
    public required Outbox ChatOutbox { get; init; }

    /// <summary>当前 harness 源的 Host 头：聊天缓存、发送箱与离线队列的键都按它隔离。</summary>
    public required Func<string?> HostKey { get; init; }
}

/// <summary>
/// 像素办公室视图（specs/windows-app 的 windows-pixel-office-shell 与 windows-pixel-office-command-map）：
/// HUD（面包屑、搜索、「需要你」与两个列表的开合）、缩略总览（原生房间列表加每层一行的房间格）、
/// 楼层视图与房间内部的位图直写画布、成员列表面板与像素聊天面板。
/// 这里只做位图上屏、XAML 与窗口集成；导航、列表、搜索与重绘决策都在 Dsh.Core（PixelShell、PixelOverview、PixelRenderScheduler）。
/// </summary>
public sealed partial class PixelOfficePanel : UserControl
{
    /// <summary>动画节拍间隔（毫秒）：每拍 tick 加一。</summary>
    private const int TickIntervalMs = 100;
    /// <summary>两次数据重绘之间的最小间隔（毫秒），高频 live 更新按它节流。</summary>
    private const int MinFrameIntervalMs = 33;
    /// <summary>镜头推近每一级的停留时间（毫秒）。</summary>
    private const int ZoomStepMs = 90;
    /// <summary>图例里状态图标的放大倍数。</summary>
    private const int LegendIconScale = 2;
    private const int FloorMinScale = 2;
    private const int FloorMaxScale = 5;
    private const int RoomMinScale = 2;
    private const int RoomMaxScale = 6;
    private const int BotSceneScale = 3;
    /// <summary>房间内部窄于这个宽度时收起成员列表面板，再窄时连聊天面板区也收起。</summary>
    private const double MemberPanelMinWidth = 760;
    private const double ChatPanelMinWidth = 520;
    private const double ChatPanelFraction = 0.38;
    private const double ChatPanelMinPanelWidth = 300;
    private const double ChatPanelMaxPanelWidth = 460;
    /// <summary>总览每行里楼层名一列的宽度与一个房间格的最小宽度；放不下时房间格换行。</summary>
    private const double FloorNameColumnWidth = 150;
    private const double RoomCellWidth = 168;
    /// <summary>总览滚动区左右内边距之和（与 PixelOfficePanel.xaml 里总览 ScrollViewer 的 Padding 对应）。</summary>
    private const double OverviewScrollerPaddingX = 32;
    /// <summary>左侧房间列表的宽度：够宽时 280，窗口较窄时收窄（最窄 180），给房间格让出位置。</summary>
    private const double RoomListMaxWidth = 280;
    private const double RoomListMinWidth = 180;
    private const double RoomListGap = 16;

    private readonly PixelShell _shell = new();
    private readonly PixelRenderScheduler _scheduler = new(MinFrameIntervalMs);
    private readonly Microsoft.UI.Dispatching.DispatcherQueueTimer _tickTimer;
    private readonly Microsoft.UI.Dispatching.DispatcherQueueTimer _retryTimer;
    private readonly Microsoft.UI.Dispatching.DispatcherQueueTimer _zoomTimer;

    private PixelOfficeHost? _host;
    private PixelOfficeAssets? _assets;
    private string? _unavailable;
    private WindowsSessionSnapshot _snap = new();
    private PixelScene? _scene;
    private int _tick;
    private bool _active;
    private bool _windowVisible = true;
    private bool _reducedMotion;
    private bool _suppressListSelection;
    private bool _zoomArmed;
    private string? _openTargetId;
    private HashSet<string> _unread = new(StringComparer.Ordinal);
    private string _overviewSignature = "";
    private string _floorRoomsSignature = "";
    private string _memberSignature = "";
    private string _needsYouSignature = "";
    private string _legendSignature = "";
    private string _chromeSignature = "";
    private int _scale = 1;
    private IReadOnlyList<int> _zoomSteps = [];
    private int _zoomIndex;

    /// <summary>当前去处的名称变了（主窗口标题栏的当前聊天处显示）。</summary>
    public event Action<string>? TitleChanged;

    public PixelOfficePanel()
    {
        InitializeComponent();
        _tickTimer = DispatcherQueue.CreateTimer();
        _tickTimer.Interval = TimeSpan.FromMilliseconds(TickIntervalMs);
        _tickTimer.Tick += OnTickTimerTick;
        _retryTimer = DispatcherQueue.CreateTimer();
        _retryTimer.Interval = TimeSpan.FromMilliseconds(MinFrameIntervalMs);
        _retryTimer.IsRepeating = false;
        _retryTimer.Tick += (_, _) => RunSafely(Pump);
        _zoomTimer = DispatcherQueue.CreateTimer();
        _zoomTimer.Interval = TimeSpan.FromMilliseconds(ZoomStepMs);
        _zoomTimer.Tick += OnZoomTimerTick;
        FloorCanvas.ViewportChanged += OnCanvasViewportChanged;
        RoomCanvas.ViewportChanged += OnCanvasViewportChanged;
        FloorCanvas.Tapped += OnFloorCanvasTapped;
        FloorSceneHost.SizeChanged += (_, _) => RunSafely(OnSceneAreaResized);
        RoomSceneHost.SizeChanged += (_, _) => RunSafely(OnSceneAreaResized);
        RoomView.SizeChanged += (_, _) => RunSafely(FitSidePanels);
        // 总览各行至少要有楼层名一列加一个房间格宽：窗口更窄时右侧被裁掉（房间仍可经左侧房间列表进入），
        // 房间格不会被挤到比一格还窄——网格布局挤到那个地步会让 XAML 布局失败、应用直接崩溃
        OverviewRows.MinWidth = FloorNameColumnWidth + RoomCellWidth + OverviewScrollerPaddingX;
        OverviewView.SizeChanged += (_, _) => FitRoomListWidth();
        ActualThemeChanged += (_, _) =>
        {
            if (!_active) return;
            _legendSignature = "";
            RefreshLegend();
        };
        // 焦点在搜索框里时 Esc 会被 AutoSuggestBox 自己处理掉（还会把它缓存的旧文字写回来），主窗口的快捷键就收不到：
        // 在隧道阶段先接住，Esc 不再交给搜索框，同一段处理里做像素办公室的「逐级返回」
        AddHandler(PreviewKeyDownEvent, new KeyEventHandler(OnPanelKeyDown), handledEventsToo: false);
        // 模板里的编辑框要到套用模板后才找得到：套用后把可读名称补上
        SearchBox.Loaded += (_, _) => LocalizeSearchName();
    }

    private Brush SecondaryBrush => BrushSecondary.Background;

    private Brush OnAccentBrush => BrushOnAccent.Background;

    private Brush AccentBrush => BrushAccent.Background;

    internal void Bind(PixelOfficeHost host)
    {
        _host = host;
        ChatView.Bind(host.Controller, host.ChatOutbox, host.HostKey, host.OpenInClassic);
    }

    /// <summary>主窗口在已连接状态下显示像素办公室时调用；首次调用时加载像素资源。已经在显示时不做任何事（可以每个快照都调）。</summary>
    public void Activate() => RunSafely(ActivateCore);

    private void ActivateCore()
    {
        if (_host is null) return;
        if (_active)
        {
            // 已经在显示：主窗口每个快照都会先调 Activate 再调 Update。这里不能重置场景、重绘签名与镜头，
            // 否则每次数据更新都会重播推近、让小人动画从头开始，并重建原生列表打掉键盘焦点
            return;
        }
        if (_assets is null && _unavailable is null)
        {
            try
            {
                _assets = PixelOfficeAssetsStore.Load(AppContext.BaseDirectory);
            }
            catch (Exception ex)
            {
                // 资源缺失或清单登记了未实现的取值：不猜测、不崩溃，显示不可用提示
                _unavailable = ex is PixelAtlasException or PixelSceneSpecException
                    ? ex.Message
                    : I18n.Tr("像素资源缺失或无法读取。", "Pixel assets are missing or cannot be read.");
            }
        }
        _active = true;
        _scene = null;
        _tick = 0;
        if (_assets is { } assets)
        {
            FloorCanvas.SetBackdrop(assets.Backdrop);
            RoomCanvas.SetBackdrop(assets.Backdrop);
            RebuildScene(advance: false);
        }
        _overviewSignature = _floorRoomsSignature = _memberSignature = _needsYouSignature = _legendSignature = _chromeSignature = "";
        RefreshScheduler();
        RefreshAll();
        ApplyGeometry();
        _zoomArmed = _shell.Place.Level is PixelLevel.Room or PixelLevel.Bot;
        StartZoom();
        _scheduler.DataChanged();
        Pump();
        // 重新显示：没加载过的聊天先加载，已打开的群聊补一次增量刷新
        ChatView.Resume();
    }

    /// <summary>主窗口不再显示像素办公室时调用：停掉节拍与重绘。</summary>
    public void Deactivate()
    {
        _active = false;
        _zoomTimer.Stop();
        _zoomSteps = [];
        _zoomIndex = 0;
        RefreshScheduler();
    }

    /// <summary>窗口关闭时停掉全部定时器。</summary>
    public void Shutdown()
    {
        _active = false;
        _tickTimer.Stop();
        _retryTimer.Stop();
        _zoomTimer.Stop();
    }

    /// <summary>主窗口收到新的快照：重建场景，数据变更经重绘调度合并后上屏。</summary>
    public void Update(WindowsSessionSnapshot snapshot)
    {
        RunSafely(() => UpdateCore(snapshot));
    }

    private void UpdateCore(WindowsSessionSnapshot snapshot)
    {
        _snap = snapshot;
        if (!_active) return;
        if (_assets is null)
        {
            RefreshAll();
            return;
        }
        RebuildScene(advance: false);
        if (_scene is null)
        {
            RefreshAll();
            return;
        }
        _shell.Reconcile(_scene);
        ChatView.UpdateSnapshot(snapshot, PixelShell.NameOf(_shell.Place, _scene), RoomChat.Roster(snapshot.StateRaw));
        RefreshAll();
        _scheduler.DataChanged();
        Pump();
    }

    /// <summary>窗口最小化或恢复：不可见时暂停节拍与重绘，恢复后补一次重绘。</summary>
    public void SetWindowVisible(bool visible) => RunSafely(() =>
    {
        if (_windowVisible == visible) return;
        _windowVisible = visible;
        RefreshScheduler();
        if (visible && _active)
        {
            _scheduler.DataChanged();
            Pump();
        }
    });

    // ---- 既有桌面命令在像素办公室下的等价入口 ----

    /// <summary>search（Ctrl+K）：聚焦搜索框。</summary>
    public void FocusSearch() => SearchBox.Focus(FocusState.Programmatic);

    /// <summary>needs-you（Ctrl+1）：打开「需要你」汇总。</summary>
    public void ShowNeedsYou()
    {
        RunSafely(() =>
        {
            if (_shell.ShowNeedsYou()) StateChangedCore();
        });
    }

    /// <summary>toggle-sidebar（Ctrl+B）：展开或收起总览的楼层与房间列表。</summary>
    public void ToggleRoomList()
    {
        RunSafely(() =>
        {
            _shell.ToggleRoomList();
            StateChangedCore();
        });
    }

    /// <summary>toggle-inspector（Ctrl+I）：显示或隐藏成员列表面板。</summary>
    public void ToggleMemberList()
    {
        RunSafely(() =>
        {
            _shell.ToggleMemberList();
            StateChangedCore();
        });
    }

    /// <summary>成员列表面板只存在于房间内部与私聊（「需要你」汇总打开时也不显示）：标题栏那个按钮只在这些去处可用。</summary>
    public bool MemberListApplies =>
        !_shell.NeedsYouOpen && _shell.Place.Level is PixelLevel.Room or PixelLevel.Bot;

    /// <summary>dismiss（Esc）：逐级返回；没有可返回的上一级时返回 false。</summary>
    public bool Dismiss()
    {
        var handled = false;
        RunSafely(() =>
        {
            if (_scene is null || !_shell.Back(_scene)) return;
            handled = true;
            StateChangedCore();
        });
        return handled;
    }

    /// <summary>
    /// 焦点在像素办公室里时按 Esc：搜索框中有文字先清空搜索（不返回），否则逐级返回。
    /// 输入法组字时的 Esc 到不了这里（只取消组字）。像素办公室把 Esc 用完：不留给搜索框自己处理
    /// （它会把手输过的旧文字写回来），主窗口的 Esc 快捷键也不会把同一次按键再返回一级。
    /// </summary>
    private void OnPanelKeyDown(object sender, KeyRoutedEventArgs e)
    {
        if (e.Key != Windows.System.VirtualKey.Escape) return;
        e.Handled = true;
        if (SearchBox.Text.Length > 0)
        {
            // 连建议列表一起收掉，不给空搜索框留一份旧结果
            SearchBox.ItemsSource = null;
            SearchBox.Text = "";
            return;
        }
        Dismiss();
    }

    /// <summary>prev-chat / next-chat（Ctrl+Up / Ctrl+Down）：在当前可见的房间与 Bot 列表里切换并进入。</summary>
    public bool MoveInList(int delta)
    {
        var handled = false;
        RunSafely(() =>
        {
            if (_scene is null || !_shell.MoveInList(_scene, _snap.NeedsYouSummary, _unread, delta)) return;
            handled = true;
            PlaceChangedCore();
        });
        return handled;
    }

    // ---- 聊天面板的命令与事件（主窗口转来；面板自己兜底，不抛异常） ----

    /// <summary>
    /// focus-composer（Ctrl+L）：把键盘焦点放进当前聊天面板的输入框。面板没在显示（不在房间内部与私聊、
    /// 被「需要你」汇总盖着、或窗口太窄把面板收起了）时没有去处，返回 false。
    /// </summary>
    public bool FocusComposer() => ChatPanelShown && TryRun(ChatView.FocusComposer);

    /// <summary>new-part（Ctrl+N）：在 Bot 私聊里新建分段；房间内部与其余去处没有去处，返回 false。</summary>
    public bool TriggerNewPart() =>
        ChatPanelShown && _shell.Place.Level == PixelLevel.Bot && TryRun(ChatView.TriggerNewPart);

    /// <summary>聊天面板此刻确实显示着（在房间内部或私聊里，「需要你」汇总没打开，窗口够宽）。</summary>
    private bool ChatPanelShown =>
        _shell.Place.TargetId is not null && !_shell.NeedsYouOpen && ChatPanel.Visibility == Visibility.Visible;

    /// <summary>会话控制器的聊天事件（stream / message / room）：像素办公室里打开着的聊天据此跟进。</summary>
    public void OnChatFeedEvent(ChatFeedEvent ev) => RunSafely(() => ChatView.OnChatFeedEvent(ev));

    /// <summary>feed 重连后补取当前聊天。</summary>
    public void ChatReloadRequired() => RunSafely(ChatView.ChatReloadRequired);

    /// <summary>离线发送队列有变化：重画本地行。</summary>
    public void OnSendQueueChanged() => RunSafely(ChatView.OnSendQueueChanged);

    /// <summary>清除离线缓存后由主窗口调用：聊天面板的内存页缓存一并作废。</summary>
    public void InvalidateChatMemory() => RunSafely(ChatView.InvalidateChatMemory);

    /// <summary>
    /// RunSafely 的布尔版：面板给出结果时返回它，面板出错时返回 false。
    /// 不与 RunSafely 构成重载：写成同名的重载时，<c>() => handled = action()</c> 会被推断成 Func&lt;bool&gt; 而调回自己，
    /// 一按快捷键就栈溢出退出（桌面验收 Ctrl+L 时发现）。这里用语句体 lambda，只可能匹配 Action 版。
    /// </summary>
    private bool TryRun(Func<bool> action)
    {
        var handled = false;
        RunSafely(() => { handled = action(); });
        return handled;
    }

    /// <summary>进入一个聊天目标（搜索、「需要你」、提醒横幅与列表条目）：房间进房间内部，Bot 进私聊。</summary>
    public void OpenTarget(string targetId) => RunSafely(() => OpenTargetCore(targetId));

    private void OpenTargetCore(string targetId)
    {
        if (_scene is not null)
        {
            if (!_shell.OpenTarget(_scene, targetId)) return;
        }
        else if (_snap.Team?.Sections.SelectMany(section => section.Entries).FirstOrDefault(entry => entry.Id == targetId) is not { } entry)
        {
            return;
        }
        else if (entry.Kind == TeamHome.EntryKind.Room)
        {
            _shell.ShowRoom(targetId);
        }
        else
        {
            _shell.ShowBot(targetId);
        }
        PlaceChanged();
    }

    // ---- 场景与重绘 ----

    private void RebuildScene(bool advance)
    {
        if (_host is null || _assets is null) return;
        if (advance) _tick++;
        try
        {
            // 应用内只有合并后的全量 state：live 键从 state 的顶层读取
            _scene = PixelScene.Build(_assets.Spec, _snap.StateRaw, null, _scene, _tick);
            _unavailable = null;
        }
        catch (Exception ex) when (ex is PixelSceneSpecException or PixelAtlasException or ArgumentException or InvalidOperationException)
        {
            _scene = null;
            _unavailable = ex.Message;
        }
    }

    private void OnTickTimerTick(Microsoft.UI.Dispatching.DispatcherQueueTimer sender, object args)
    {
        if (!_active || !_scheduler.TryTakeTick(Environment.TickCount64, TickIntervalMs)) return;
        RunSafely(() =>
        {
            RebuildScene(advance: true);
            if (_scene is null)
            {
                RefreshAll();
                return;
            }
            // 完成状态按 tick 过期：原生列表与图例按签名判断要不要重画
            RefreshAll();
            Pump();
        });
    }

    private void OnCanvasViewportChanged() => RunSafely(() => ScheduleRender(viewport: true));

    private void ScheduleRender(bool viewport)
    {
        if (viewport) _scheduler.ViewportChanged();
        else _scheduler.DataChanged();
        Pump();
    }

    /// <summary>把待绘变更按调度决策上屏：同一帧内的多次变更在这里合并成一次绘制。</summary>
    private void Pump()
    {
        if (!_active || _assets is null || _scene is null) return;
        if (!_scheduler.TryTakeRender(Environment.TickCount64))
        {
            // 被最小帧间隔节流：到点后再来一次
            if (_scheduler.Dirty && !_retryTimer.IsRunning) _retryTimer.Start();
            return;
        }
        Render();
    }

    private void Render()
    {
        RunSafely(RenderCore);
    }

    private void RenderCore()
    {
        if (_assets is not { } assets || _scene is not { } scene) return;
        var renderer = assets.Renderer;
        switch (_shell.Place.Level)
        {
            case PixelLevel.Floor when scene.Layouts.ContainsKey(_shell.Place.FloorId ?? ""):
                FloorCanvas.Present(renderer.RenderFloor(scene, _shell.Place.FloorId!, _reducedMotion, FloorCanvas.Viewport));
                break;
            case PixelLevel.Room when scene.Room(_shell.Place.RoomId ?? "") is not null:
                RoomCanvas.Present(renderer.RenderRoom(scene, _shell.Place.RoomId!, _reducedMotion, RoomCanvas.Viewport));
                break;
            case PixelLevel.Bot when scene.Bot(_shell.Place.BotId ?? "") is { } bot && scene.Layouts.ContainsKey(bot.FloorId):
                RoomCanvas.Present(renderer.RenderFloor(scene, bot.FloorId, _reducedMotion, RoomCanvas.Viewport));
                break;
        }
        // 有会动的姿态帧时才启动动画节拍；减少动态效果时画面静止、不耗节拍
        _scheduler.Animating = !_reducedMotion && scene.Bots.Any(bot => Animates(assets, bot));
        RefreshTickTimer();
    }

    private static bool Animates(PixelOfficeAssets assets, PixelSceneBot bot) =>
        assets.Atlas.FramesOfAnim(assets.Atlas.AnimForStatus(PixelBotStatusText.Id(bot.Status))).Count > 1;

    private void RefreshScheduler()
    {
        if (_active && _windowVisible) _scheduler.Resume();
        else _scheduler.Pause();
        RefreshTickTimer();
    }

    private void RefreshTickTimer()
    {
        var running = _active && _windowVisible && _scheduler.Animating;
        if (running && !_tickTimer.IsRunning) _tickTimer.Start();
        else if (!running && _tickTimer.IsRunning) _tickTimer.Stop();
    }

    // ---- 去处变化 ----

    /// <summary>去处或开合状态变了但没有换场景图：重画原生部分并把数据标记为待绘。</summary>
    private void StateChanged()
    {
        RunSafely(StateChangedCore);
    }

    private void StateChangedCore()
    {
        RefreshAll();
        ScheduleRender(viewport: false);
    }

    /// <summary>换了去处：进入房间或 Bot 时把它设为当前聊天并标记已读，然后重算取景。</summary>
    private void PlaceChanged()
    {
        RunSafely(PlaceChangedCore);
    }

    private void PlaceChangedCore()
    {
        var target = _shell.Place.TargetId;
        if (target is not null && target != _openTargetId)
        {
            _openTargetId = target;
            _host?.OpenTarget(target);
        }
        else if (target is null)
        {
            _openTargetId = null;
        }
        // 房间内部与 Bot 私聊里是同一块像素聊天面板；其余去处它没有内容
        if (target is null || _scene is null)
        {
            ChatView.Hide();
        }
        else
        {
            var room = _shell.Place.Level == PixelLevel.Room;
            ChatView.Show(
                target,
                room,
                PixelShell.NameOf(_shell.Place, _scene),
                room ? _snap.Team?.Sections.SelectMany(section => section.Entries).FirstOrDefault(entry => entry.Id == target)?.SessionId : null);
        }
        RefreshAll();
        ApplyGeometry();
        _zoomArmed = _shell.Place.Level is PixelLevel.Room or PixelLevel.Bot;
        StartZoom();
        ScheduleRender(viewport: false);
    }

    private void OnBackClick(object sender, RoutedEventArgs e) => Dismiss();

    private void OnNeedsYouClick(object sender, RoutedEventArgs e) => ShowNeedsYou();

    private void OnRoomListClick(object sender, RoutedEventArgs e) => ToggleRoomList();

    private void OnMemberListClick(object sender, RoutedEventArgs e) => ToggleMemberList();

    private void OnRoomListItemClick(object sender, ItemClickEventArgs e)
    {
        if (e.ClickedItem is not FrameworkElement { Tag: string tag }) return;
        // 楼层表头进入楼层视图，房间与 Bot 条目进入房间内部或私聊
        if (tag.StartsWith("floor:", StringComparison.Ordinal))
        {
            if (_shell.ShowFloor(tag["floor:".Length..])) PlaceChanged();
            return;
        }
        OpenTarget(tag);
    }

    private void OnRoomListSelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (_suppressListSelection || RoomListView.SelectedItem is not FrameworkElement { Tag: string tag }) return;
        if (tag.StartsWith("floor:", StringComparison.Ordinal)) return;
        OpenTarget(tag);
    }

    private void OnMemberItemClick(object sender, ItemClickEventArgs e)
    {
        if (e.ClickedItem is FrameworkElement { Tag: string tag }) OpenTarget(tag);
    }

    private void OnFloorCanvasTapped(object sender, TappedRoutedEventArgs e)
    {
        if (_scene is null || _shell.Place.Level != PixelLevel.Floor) return;
        if (FloorCanvas.ScenePixelAt(e.GetPosition(FloorCanvas)) is not { } pixel) return;
        if (PixelView.RoomAt(_scene, _shell.Place.FloorId ?? "", pixel.X, pixel.Y) is not { } roomId) return;
        e.Handled = true;
        OpenTarget(roomId);
    }

    private void OnSearchTextChanged(AutoSuggestBox sender, AutoSuggestBoxTextChangedEventArgs args)
    {
        if (args.Reason != AutoSuggestionBoxTextChangeReason.UserInput) return;
        SearchBox.ItemsSource = SearchChoices(sender.Text);
    }

    private void OnSearchSubmitted(AutoSuggestBox sender, AutoSuggestBoxQuerySubmittedEventArgs args)
    {
        var choice = args.ChosenSuggestion as PixelSearchChoice ?? SearchChoices(args.QueryText).FirstOrDefault();
        if (choice is null) return;
        OpenTarget(choice.Id);
        SearchBox.Text = "";
    }

    private List<PixelSearchChoice> SearchChoices(string query)
    {
        if (_scene is null) return [];
        return PixelShell.Search(_scene, _snap.Team, query)
            .Select(item => new PixelSearchChoice(item.Kind, item.Id, item.Name, item.Detail))
            .ToList();
    }

    // ---- 原生部分的重画（按签名判断要不要重建，动画节拍不触发无谓重建）----

    /// <summary>
    /// 像素办公室是主界面的另一块面板：它自己的错误在面板里显示成不可用原因（可选中复制），不抛回主窗口。
    /// </summary>
    private void RunSafely(Action action)
    {
        try
        {
            action();
        }
        catch (Exception ex)
        {
#if DEBUG
            // 调试构建里把完整异常交给调试器输出：兜底不该把编程错误悄悄变成一条面板提示
            System.Diagnostics.Debug.WriteLine(ex);
#endif
            _scene = null;
            var text = ex.ToString();
            _unavailable = text.Length > 1500 ? text[..1500] : text;
            StopZoom();
            _tickTimer.Stop();
            _retryTimer.Stop();
            _overviewSignature = _floorRoomsSignature = _memberSignature = _needsYouSignature = _legendSignature = _chromeSignature = "";
            RefreshAll();
        }
    }

    private void RefreshAll()
    {
        var reduced = _host?.ReduceMotion() ?? false;
        if (reduced != _reducedMotion)
        {
            _reducedMotion = reduced;
            if (reduced) StopZoom();
        }
        if (_assets is null || _scene is null)
        {
            _chromeSignature = "";
            ShowView(UnavailableView);
            UnavailableDetail.Text = _unavailable ?? "";
            TitleChanged?.Invoke(I18n.Tr("像素办公室", "Pixel office"));
            return;
        }

        _unread = PixelOverview.UnreadTargets(
            _snap.Team, _host?.ReadState() ?? ReadState.Empty, SnapshotHost(), _shell.Place.TargetId);
        var level = _shell.Place.Level;
        var needsYouCount = _snap.NeedsYouSummary?.TotalCount ?? 0;
        var title = _shell.Title(_scene);
        // HUD 只在去处、开合、待处理数、离线或语言变化时重画：动画节拍不碰它，免得打掉键盘焦点
        var chromeSignature = string.Join("|", _shell.Breadcrumb(_scene).Select(place => PixelShell.NameOf(place, _scene)))
            + "|" + _shell.NeedsYouOpen + "|" + _shell.MemberListOpen + "|" + _snap.OfflineViewing + "|" + needsYouCount + "|" + title + "|" + Lang;
        if (chromeSignature != _chromeSignature)
        {
            _chromeSignature = chromeSignature;
            RefreshBreadcrumb();
            RoomListButton.Visibility = level == PixelLevel.Overview ? Visibility.Visible : Visibility.Collapsed;
            MemberListButton.Visibility = (level is PixelLevel.Room or PixelLevel.Bot) && !_shell.NeedsYouOpen
                ? Visibility.Visible
                : Visibility.Collapsed;
            NeedsYouBadge.Visibility = needsYouCount > 0 ? Visibility.Visible : Visibility.Collapsed;
            NeedsYouBadge.Value = needsYouCount;
            Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(
                NeedsYouButton,
                needsYouCount > 0
                    ? I18n.Tr($"需要你，{needsYouCount} 项待处理", $"Needs You, {needsYouCount} pending")
                    : I18n.Tr("需要你，没有待处理项", "Needs You, nothing pending"));
            TitleChanged?.Invoke(title);
        }
        ShowView(_shell.NeedsYouOpen
            ? NeedsYouView
            : level switch
            {
                PixelLevel.Floor => FloorView,
                PixelLevel.Room or PixelLevel.Bot => RoomView,
                _ => OverviewView,
            });
        RefreshOverview();
        RefreshFloorRooms();
        RefreshMembers();
        RefreshNeedsYou();
        RefreshLegend();
        FitSidePanels();
    }

    private string? SnapshotHost() =>
        _snap.CleanUrl is not null ? HarnessUrl.HostHeader(_snap.CleanUrl) : null;

    private void ShowView(UIElement active)
    {
        UnavailableView.Visibility = active == UnavailableView ? Visibility.Visible : Visibility.Collapsed;
        NeedsYouView.Visibility = active == NeedsYouView ? Visibility.Visible : Visibility.Collapsed;
        OverviewView.Visibility = active == OverviewView ? Visibility.Visible : Visibility.Collapsed;
        FloorView.Visibility = active == FloorView ? Visibility.Visible : Visibility.Collapsed;
        RoomView.Visibility = active == RoomView ? Visibility.Visible : Visibility.Collapsed;
    }

    private string Lang => I18n.Current.ToString();

    private void RefreshBreadcrumb()
    {
        BreadcrumbPanel.Children.Clear();
        var scene = _scene;
        if (scene is null) return;
        var crumbs = _shell.Breadcrumb(scene).ToList();
        if (_shell.NeedsYouOpen && crumbs[^1] != _shell.Place) crumbs.Add(_shell.Place);
        var lastPlaceIndex = _shell.NeedsYouOpen ? -1 : crumbs.Count - 1;
        for (var i = 0; i < crumbs.Count; i++)
        {
            AddCrumbSeparator();
            var name = PixelShell.NameOf(crumbs[i], scene);
            if (i == lastPlaceIndex)
            {
                var current = new TextBlock { Text = name, FontWeight = FontWeights.SemiBold, FontSize = 13, VerticalAlignment = VerticalAlignment.Center };
                MarkDecorative(current);
                BreadcrumbPanel.Children.Add(current);
            }
            else
            {
                var crumb = crumbs[i];
                var link = new HyperlinkButton { Content = name, Padding = new Thickness(6, 2, 6, 2), FontSize = 13 };
                var linkName = I18n.Tr($"前往{name}", $"Go to {name}");
                Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(link, linkName);
                ToolTipService.SetToolTip(link, linkName);
                link.Click += (_, _) => NavigateTo(crumb);
                BreadcrumbPanel.Children.Add(link);
            }
        }
        if (_shell.NeedsYouOpen)
        {
            AddCrumbSeparator();
            var title = new TextBlock { Text = I18n.Tr("需要你", "Needs You"), FontWeight = FontWeights.SemiBold, FontSize = 13, VerticalAlignment = VerticalAlignment.Center };
            MarkDecorative(title);
            BreadcrumbPanel.Children.Add(title);
        }
        // 离线提示只出现在状态条与面包屑，像素场景内不画水印
        if (_snap.OfflineViewing)
        {
            AddCrumbSeparator();
            var offline = new TextBlock { Text = I18n.Tr("离线", "Offline"), FontSize = 13, Foreground = BrushWarning.Background, FontWeight = FontWeights.SemiBold, VerticalAlignment = VerticalAlignment.Center };
            MarkDecorative(offline);
            BreadcrumbPanel.Children.Add(offline);
        }
        BackButton.IsEnabled = _shell.NeedsYouOpen || _shell.Place.Level != PixelLevel.Overview;
    }

    private void AddCrumbSeparator()
    {
        if (BreadcrumbPanel.Children.Count == 0) return;
        var separator = new TextBlock { Text = "›", FontSize = 13, VerticalAlignment = VerticalAlignment.Center, Foreground = SecondaryBrush };
        MarkDecorative(separator);
        BreadcrumbPanel.Children.Add(separator);
    }

    private void NavigateTo(PixelPlace place)
    {
        switch (place.Level)
        {
            case PixelLevel.Overview: _shell.ShowOverview(); break;
            case PixelLevel.Floor: _shell.ShowFloor(place.FloorId); break;
            case PixelLevel.Room: _shell.ShowRoom(place.RoomId); break;
            default: _shell.ShowBot(place.BotId); break;
        }
        PlaceChanged();
    }

    /// <summary>
    /// 窗口较窄时先让左侧房间列表收窄（最窄 180），给房间格留出楼层名一列加一格的宽度；
    /// 够宽时保持 280。再窄就由各行的最小宽度兜底（右侧被裁掉，不挤房间格）。
    /// </summary>
    private void FitRoomListWidth() =>
        RoomListView.Width = Math.Clamp(
            OverviewView.ActualWidth - OverviewRows.MinWidth - RoomListGap, RoomListMinWidth, RoomListMaxWidth);

    private void RefreshOverview()
    {
        RoomListView.Visibility = _shell.RoomListOpen ? Visibility.Visible : Visibility.Collapsed;
        if (_shell.Place.Level != PixelLevel.Overview) return;
        var scene = _scene!;
        var floors = PixelOverview.Build(scene, _snap.NeedsYouSummary, _unread);
        var signature = Lang + "|" + string.Join("\n", floors.Select(floor =>
            $"{floor.FloorId}|{floor.Name}|{floor.ScrollsHorizontally}|"
            + string.Join(",", floor.Rooms.Select(room => $"{room.RoomId}:{room.Name}:{room.MemberCount}:{room.NeedsYou}:{room.Unread}")) + "|"
            + string.Join(",", floor.LooseBots.Select(bot => $"{bot.BotId}:{bot.Name}"))));
        if (signature == _overviewSignature) return;
        _overviewSignature = signature;

        OverviewRows.Children.Clear();
        _suppressListSelection = true;
        try
        {
            RoomListView.Items.Clear();
            FrameworkElement? selected = null;
            var empty = floors.All(floor => floor.Rooms.Count == 0 && floor.LooseBots.Count == 0);
            if (empty)
            {
                var hint = new TextBlock
                {
                    Text = I18n.Tr("团队里还没有 Bot 或群聊。", "This team has no Bots or groups yet."),
                    Foreground = SecondaryBrush,
                    TextWrapping = TextWrapping.Wrap,
                    VerticalAlignment = VerticalAlignment.Center,
                };
                OverviewRows.Children.Add(hint);
            }
            foreach (var floor in floors)
            {
                if (floor.Rooms.Count > 0 || floor.LooseBots.Count > 0)
                {
                    var header = new TextBlock
                    {
                        Tag = "floor:" + floor.FloorId,
                        Text = floor.Name,
                        FontSize = 12,
                        FontWeight = FontWeights.SemiBold,
                        Foreground = SecondaryBrush,
                        Padding = new Thickness(8, 10, 8, 4),
                    };
                    var goFloor = I18n.Tr($"前往{floor.Name}", $"Go to {floor.Name}");
                    Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(
                        header,
                        goFloor + I18n.Tr("，", ", ") + PixelOverview.RoomCountText(floor.Rooms.Count));
                    // 表头由列表项容器读出：自身只留在原始视图里
                    Microsoft.UI.Xaml.Automation.AutomationProperties.SetAccessibilityView(header, AccessibilityView.Raw);
                    RoomListView.Items.Add(header);
                    foreach (var room in floor.Rooms)
                    {
                        var row = BuildListRow(room.RoomId, room.Name, PixelOverview.MemberCountText(room.MemberCount), room.NeedsYou, room.Unread);
                        if (room.RoomId == _shell.Place.TargetId) selected = row;
                        RoomListView.Items.Add(row);
                    }
                    foreach (var bot in floor.LooseBots)
                    {
                        var role = _scene!.BotFacts.TryGetValue(bot.BotId, out var fact) && fact.Role is { } botRole
                            ? botRole
                            : I18n.Tr("Bot 私聊", "Direct Bot");
                        var row = BuildListRow(bot.BotId, bot.Name, role, _scene.Bot(bot.BotId) is { Status: PixelBotStatus.Waiting }, _unread.Contains(bot.BotId));
                        if (bot.BotId == _shell.Place.TargetId) selected = row;
                        RoomListView.Items.Add(row);
                    }
                }
                OverviewRows.Children.Add(BuildFloorRow(floor));
            }
            RoomListView.SelectedItem = selected;
        }
        finally
        {
            _suppressListSelection = false;
        }
    }


    /// <summary>状态的读法：等待处理与未读各有文字，不只靠颜色。</summary>
    private static string StatusText(bool needsYou, bool unread) =>
        (needsYou ? I18n.Tr("，有等待处理项", ", Needs you") : "") + (unread ? I18n.Tr("，有未读消息", ", Unread") : "");

    private Grid BuildListRow(string tag, string title, string detail, bool needsYou, bool unread)
    {
        var row = new Grid
        {
            Tag = tag,
            Padding = new Thickness(8, 6, 8, 6),
            RowDefinitions = { new RowDefinition(), new RowDefinition() },
        };
        row.Children.Add(new TextBlock { Text = title, TextTrimming = TextTrimming.CharacterEllipsis });
        var detailBlock = new TextBlock
        {
            Text = needsYou || unread
                ? detail + I18n.Tr(" · ", " · ") + string.Join(I18n.Tr(" · ", " · "), new[]
                {
                    needsYou ? I18n.Tr("有等待处理项", "Needs you") : null,
                    unread ? I18n.Tr("有未读消息", "Unread") : null,
                }.Where(part => part is not null))
                : detail,
            FontSize = 11,
            Foreground = SecondaryBrush,
            TextTrimming = TextTrimming.CharacterEllipsis,
        };
        Grid.SetRow(detailBlock, 1);
        row.Children.Add(detailBlock);
        var marks = StatusText(needsYou, unread);
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(row, title + I18n.Tr("，", ", ") + detail + marks);
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(row, "PixelListItem_" + tag);
        MarkDecorative(row);
        // 列表项容器会沿用这里的名称读出整行：行自身只留在原始视图里，免得读屏把同一行念两遍
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetAccessibilityView(row, AccessibilityView.Raw);
        return row;
    }

    private FrameworkElement BuildFloorRow(PixelOverviewFloor floor)
    {
        var row = new Grid { ColumnDefinitions = { new ColumnDefinition { Width = new GridLength(FloorNameColumnWidth) }, new ColumnDefinition() } };
        var floorId = floor.FloorId;
        var floorName = new HyperlinkButton
        {
            Content = floor.Name,
            Padding = new Thickness(4, 10, 8, 2),
            FontSize = 14,
            FontWeight = FontWeights.SemiBold,
            VerticalAlignment = VerticalAlignment.Top,
        };
        var goName = I18n.Tr($"前往{floor.Name}", $"Go to {floor.Name}");
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(floorName, goName);
        ToolTipService.SetToolTip(floorName, goName);
        floorName.Click += (_, _) =>
        {
            if (_shell.ShowFloor(floorId)) PlaceChanged();
        };
        row.Children.Add(floorName);

        var cells = new List<UIElement>();
        foreach (var room in floor.Rooms)
        {
            var roomId = room.RoomId;
            cells.Add(BuildRoomCell(
                roomId,
                room.Name,
                PixelOverview.MemberCountText(room.MemberCount),
                room.NeedsYou,
                room.Unread,
                () => OpenTarget(roomId)));
        }
        foreach (var bot in floor.LooseBots)
        {
            var botId = bot.BotId;
            var role = _scene!.BotFacts.TryGetValue(botId, out var fact) && fact.Role is { } botRole
                ? botRole
                : I18n.Tr("Bot 私聊", "Direct Bot");
            cells.Add(BuildRoomCell(
                botId,
                bot.Name,
                role,
                _scene.Bot(botId) is { Status: PixelBotStatus.Waiting },
                _unread.Contains(botId),
                () => OpenTarget(botId)));
        }
        // 单层房间数超过阈值的那一行转横向滚动，不做分页；阈值以内放不下时换行
        var repeater = new ItemsRepeater { ItemsSource = cells };
        if (floor.ScrollsHorizontally)
        {
            repeater.Layout = new StackLayout { Orientation = Orientation.Horizontal, Spacing = 8 };
            var strip = new ScrollViewer
            {
                Content = repeater,
                HorizontalScrollMode = ScrollMode.Auto,
                HorizontalScrollBarVisibility = ScrollBarVisibility.Auto,
                VerticalScrollMode = ScrollMode.Disabled,
                VerticalScrollBarVisibility = ScrollBarVisibility.Disabled,
                Padding = new Thickness(0, 12, 0, 12),
            };
            Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(strip, I18n.Tr($"{floor.Name}的房间", $"Rooms on {floor.Name}"));
            Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(strip, "OverviewFloorScroller_" + floor.FloorId);
            Grid.SetColumn(strip, 1);
            row.Children.Add(strip);
        }
        else
        {
            repeater.Layout = new UniformGridLayout
            {
                MinItemWidth = RoomCellWidth,
                MinItemHeight = 56,
                MinRowSpacing = 8,
                MinColumnSpacing = 8,
                ItemsJustification = UniformGridLayoutItemsJustification.Start,
            };
            var host = new Grid { Padding = new Thickness(0, 12, 0, 12), Children = { repeater } };
            Grid.SetColumn(host, 1);
            row.Children.Add(host);
        }
        return row;
    }

    private Button BuildRoomCell(string id, string name, string meta, bool needsYou, bool unread, Action open)
    {
        var content = new StackPanel { Spacing = 4 };
        content.Children.Add(new TextBlock
        {
            Text = name,
            FontWeight = FontWeights.SemiBold,
            TextTrimming = TextTrimming.CharacterEllipsis,
            MaxWidth = 220,
        });
        var marks = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
        marks.Children.Add(new TextBlock { Text = meta, FontSize = 12, Foreground = SecondaryBrush });
        if (needsYou) marks.Children.Add(BuildMark("!", I18n.Tr("有等待处理项", "Needs you")));
        if (unread) marks.Children.Add(BuildMark("●", I18n.Tr("有未读消息", "Unread")));
        content.Children.Add(marks);
        var button = new Button
        {
            Content = content,
            Padding = new Thickness(12, 8, 12, 8),
            MinWidth = RoomCellWidth,
            HorizontalAlignment = HorizontalAlignment.Left,
        };
        var automationName = name + I18n.Tr("，", ", ") + meta + StatusText(needsYou, unread);
        // 房间格只有按钮本身是自动化元素：名称把成员数与状态读全，角标另有形状
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(button, automationName);
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(button, "PixelCell_" + id);
        MarkDecorative(content);
        button.Click += (_, _) => open();
        return button;
    }

    /// <summary>状态标记：形状加颜色双重区分（等待处理是感叹号，未读是圆点）。</summary>
    private FrameworkElement BuildMark(string glyph, string name)
    {
        var mark = new Border
        {
            Child = new TextBlock
            {
                Text = glyph,
                FontSize = 11,
                FontWeight = FontWeights.Bold,
                Foreground = OnAccentBrush,
            },
            Background = AccentBrush,
            CornerRadius = new CornerRadius(8),
            Padding = new Thickness(5, 0, 5, 0),
            VerticalAlignment = VerticalAlignment.Center,
        };
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(mark, name);
        return mark;
    }

    private void RefreshFloorRooms()
    {
        if (_shell.Place.Level != PixelLevel.Floor || _scene is null) return;
        var rooms = _shell.VisibleList(_scene, _snap.NeedsYouSummary, _unread);
        var signature = Lang + "|" + string.Join("|", rooms.Select(item => $"{item.Kind}:{item.Id}:{item.Name}:{item.NeedsYou}:{item.Unread}"));
        if (signature == _floorRoomsSignature) return;
        _floorRoomsSignature = signature;
        FloorRoomsLabel.Text = I18n.Tr("本层的房间（点房间格或场景里的房间进入房间内部）", "Rooms on this floor (open a room cell or a room in the scene)");
        var cells = new List<UIElement>();
        foreach (var item in rooms)
        {
            var id = item.Id;
            cells.Add(BuildRoomCell(id, item.Name, item.Detail, item.NeedsYou, item.Unread, () => OpenTarget(id)));
        }
        FloorRoomsStrip.ItemsSource = cells;
    }

    private void RefreshMembers()
    {
        var level = _shell.Place.Level;
        if (level is not (PixelLevel.Room or PixelLevel.Bot)) return;
        var scene = _scene!;
        var rows = _shell.Members(scene);
        var signature = Lang + "|" + level + "|" + _shell.Place.TargetId + "|" + string.Join("|", rows.Select(row => $"{row.BotId}:{row.Name}:{row.Role}:{row.Status}:{row.IsMainBot}:{row.IsVisitor}"));
        if (signature == _memberSignature) return;
        _memberSignature = signature;
        MemberPanelTitle.Text = level == PixelLevel.Room ? I18n.Tr("成员列表", "Members") : I18n.Tr("Bot 资料", "Bot profile");
        MemberListView.Items.Clear();
        foreach (var row in rows)
        {
            MemberListView.Items.Add(BuildMemberRow(row, scene));
        }
    }

    private Grid BuildMemberRow(PixelMemberRow row, PixelScene scene)
    {
        var statusName = PixelStatusText.DisplayName(_assets!.Atlas, PixelBotStatusText.Id(row.Status));
        var roleLine = string.Join(I18n.Tr(" · ", " · "), new[] { row.Role, statusName, row.IsVisitor ? I18n.Tr("访客", "Visiting") : null }
            .Where(part => part is not null));
        var grid = new Grid
        {
            Tag = row.BotId,
            Padding = new Thickness(8, 6, 8, 6),
            ColumnDefinitions = { new ColumnDefinition { Width = GridLength.Auto }, new ColumnDefinition() },
            ColumnSpacing = 8,
        };
        // 状态先给形状与文字，颜色只是辅助
        var glyph = new TextBlock
        {
            Text = StatusGlyph(row.Status),
            Foreground = StatusBrush(row.Status),
            FontWeight = FontWeights.Bold,
            FontSize = 13,
            MinWidth = 16,
            VerticalAlignment = VerticalAlignment.Center,
        };
        grid.Children.Add(glyph);
        var text = new StackPanel { Spacing = 1 };
        text.Children.Add(new TextBlock
        {
            Text = (row.IsMainBot ? "★ " : "") + row.Name,
            FontWeight = row.IsMainBot ? FontWeights.SemiBold : FontWeights.Normal,
            TextTrimming = TextTrimming.CharacterEllipsis,
        });
        text.Children.Add(new TextBlock { Text = roleLine, FontSize = 11, Foreground = SecondaryBrush, TextTrimming = TextTrimming.CharacterEllipsis });
        Grid.SetColumn(text, 1);
        grid.Children.Add(text);
        var parts = new List<string>();
        if (row.IsMainBot) parts.Add(I18n.Tr("主 Bot", "Main Bot"));
        if (row.Role is { } role) parts.Add(role);
        parts.Add(statusName);
        if (row.IsVisitor) parts.Add(I18n.Tr("访客", "Visiting"));
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(grid, row.Name + I18n.Tr("，", ", ") + string.Join(I18n.Tr("，", ", "), parts));
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(grid, "PixelMember_" + row.BotId);
        MarkDecorative(grid);
        // 同左侧房间列表：由列表项容器读出整行，行自身只留在原始视图里
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetAccessibilityView(grid, AccessibilityView.Raw);
        return grid;
    }

    private static string StatusGlyph(PixelBotStatus status) => status switch
    {
        PixelBotStatus.Error => "!",
        PixelBotStatus.Offline => "×",
        PixelBotStatus.Paused => "‖",
        PixelBotStatus.Waiting => "?",
        PixelBotStatus.Working => "▸",
        PixelBotStatus.Done => "✓",
        _ => "○",
    };

    private Brush StatusBrush(PixelBotStatus status) => status switch
    {
        PixelBotStatus.Error => BrushDanger.Background,
        PixelBotStatus.Waiting => BrushWarning.Background,
        PixelBotStatus.Working => BrushAccent.Background,
        PixelBotStatus.Done => BrushSuccess.Background,
        PixelBotStatus.Offline => BrushSecondary.Background,
        _ => BrushInfo.Background,
    };

    private void RefreshNeedsYou()
    {
        if (!_shell.NeedsYouOpen) return;
        var summary = _snap.NeedsYouSummary;
        var signature = Lang + "|" + (summary?.TotalCount ?? 0) + "|"
            + string.Join("|", summary?.Sections.SelectMany(section => section.Entries).Select(entry => $"{entry.TargetId}:{entry.Summary}") ?? []);
        if (signature == _needsYouSignature) return;
        _needsYouSignature = signature;
        NeedsYouList.Children.Clear();
        if (summary is null || summary.TotalCount == 0)
        {
            NeedsYouList.Children.Add(EmptyStateView.Build(
                "\uE73E",
                I18n.Tr("一切已处理完毕", "All caught up"),
                I18n.Tr("当前没有待处理的审批、提问、卡片或请求。", "There are no pending approvals, questions, cards, or requests.")));
            return;
        }
        NeedsYouList.Children.Add(new TextBlock
        {
            Text = I18n.Tr($"需要你（共 {summary.TotalCount} 项）", $"Needs You ({summary.TotalCount})"),
            Style = (Style)Application.Current.Resources["TitleLargeTextBlockStyle"],
        });
        foreach (var section in summary.Sections)
        {
            NeedsYouList.Children.Add(new TextBlock
            {
                Text = I18n.Tr($"{section.Category}（{section.Entries.Count}）", $"{section.Category} ({section.Entries.Count})"),
                Style = (Style)Application.Current.Resources["SubtitleTextBlockStyle"],
            });
            foreach (var item in section.Entries)
            {
                var targetId = item.TargetId;
                var text = $"{item.TargetName}{I18n.Tr(" · ", " · ")}{item.Summary}";
                // 按钮自己带上完整名称，里面的文字只作装饰
                var label = new TextBlock { Text = text, TextWrapping = TextWrapping.Wrap };
                Microsoft.UI.Xaml.Automation.AutomationProperties.SetAccessibilityView(label, AccessibilityView.Raw);
                var button = new Button
                {
                    HorizontalAlignment = HorizontalAlignment.Stretch,
                    HorizontalContentAlignment = HorizontalAlignment.Left,
                    Content = label,
                };
                Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(button, text);
                button.Click += (_, _) => OpenTarget(targetId);
                NeedsYouList.Children.Add(button);
            }
        }
    }

    /// <summary>状态图标图例：小人头顶的图标不是自动化元素，这里用同一幅图标加可读名称把状态说全。</summary>
    private void RefreshLegend()
    {
        if (_assets is not { } assets || _scene is not { } scene)
        {
            return;
        }
        IEnumerable<PixelSceneBot> bots = _shell.Place.Level switch
        {
            PixelLevel.Floor => scene.Bots.Where(bot => bot.FloorId == _shell.Place.FloorId),
            PixelLevel.Room => scene.Bots.Where(bot => bot.CurrentRoomId == _shell.Place.RoomId),
            _ => [],
        };
        var present = PixelStatusText.All
            .Where(status => bots.Any(bot => PixelBotStatusText.Id(bot.Status) == status))
            .ToArray();
        // 签名带上当前去处：两处的状态集合相同时图例的内容一样，但显示在哪一块（楼层还是房间）必须跟着去处走
        var signature = Lang + "|" + _shell.Place + "|" + string.Join(",", present);
        if (signature == _legendSignature) return;
        _legendSignature = signature;
        foreach (var stack in new[] { LegendStack, RoomLegendStack })
        {
            stack.Children.Clear();
            foreach (var status in present)
            {
                var name = PixelStatusText.DisplayName(assets.Atlas, status);
                var item = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 4 };
                if (assets.Atlas.StatusIconImage(status) is { } icon)
                {
                    var image = new Image
                    {
                        Source = ScaleUp(assets, icon, LegendIconScale),
                        Stretch = Stretch.None,
                        Width = icon.Width * (double)LegendIconScale / FloorCanvas.DpiScale,
                        Height = icon.Height * (double)LegendIconScale / FloorCanvas.DpiScale,
                        VerticalAlignment = VerticalAlignment.Center,
                    };
                    item.Children.Add(image);
                }
                item.Children.Add(new TextBlock { Text = name, FontSize = 12, VerticalAlignment = VerticalAlignment.Center });
                Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(item, name);
                // 条目自己带名称就够了：里面的图标与文字只作装饰，免得读屏把同一个状态念两遍
                MarkDecorative(item);
                stack.Children.Add(item);
            }
        }
        var any = present.Length > 0;
        LegendPanel.Visibility = any && _shell.Place.Level == PixelLevel.Floor ? Visibility.Visible : Visibility.Collapsed;
        RoomLegendPanel.Visibility = any && _shell.Place.Level == PixelLevel.Room ? Visibility.Visible : Visibility.Collapsed;
    }

    /// <summary>把帧清单里的一幅小图按整数倍放大成位图（图例里的状态图标）。</summary>
    private static WriteableBitmap ScaleUp(PixelOfficeAssets assets, PixelImage image, int scale)
    {
        var width = image.Width * scale;
        var height = image.Height * scale;
        var frame = new PixelIndexFrame(image.Width, image.Height, [assets.Atlas.Palette.ToArray()]);
        frame.Blit(assets.Atlas, image, 0, 0);
        var buffer = new byte[checked(width * height * 4)];
        frame.WriteBgra(buffer, width, height, scale);
        var bitmap = new WriteableBitmap(width, height);
        using (var stream = bitmap.PixelBuffer.AsStream())
        {
            stream.Write(buffer, 0, buffer.Length);
        }
        bitmap.Invalidate();
        return bitmap;
    }

    /// <summary>代码建出来的控件只让带名称的容器进自动化树：内部文字与形状只作装饰。</summary>
    private static void MarkDecorative(object node)
    {
        switch (node)
        {
            case Panel panel:
                foreach (var child in panel.Children) MarkDecorative(child);
                break;
            case Border border:
                if (border.Child is not null) MarkDecorative(border.Child);
                break;
            case ContentControl control:
                if (control.Content is not null) MarkDecorative(control.Content);
                break;
            case UIElement element:
                Microsoft.UI.Xaml.Automation.AutomationProperties.SetAccessibilityView(element, AccessibilityView.Raw);
                break;
        }
    }

    /// <summary>在可视树里找第一个指定类型的后代（控件模板里的部件只能这样拿到）。</summary>
    private static T? FindDescendant<T>(DependencyObject root) where T : DependencyObject
    {
        for (var i = 0; i < VisualTreeHelper.GetChildrenCount(root); i++)
        {
            var child = VisualTreeHelper.GetChild(root, i);
            if (child is T match) return match;
            if (FindDescendant<T>(child) is { } nested) return nested;
        }
        return null;
    }

    // ---- 取景：放大倍数、镜头推近与侧面板 ----

    private void OnSceneAreaResized()
    {
        if (!_active || _assets is null || _scene is null) return;
        // 尺寸变了（换显示器、拖窗口、侧面板开合）：取景按新尺寸重算，正在播的推近作废
        StopZoom();
        ApplyGeometry();
        StartZoom();
        // 取景变了，但可见区域按场景像素计可能没变（整幅图本来就放得下），画布不会自己报视口变化：
        // 这里补一次重绘，否则上一档放大倍数的位图会一直挂着，直到下一次数据更新
        ScheduleRender(viewport: true);
    }

    private void StartZoom()
    {
        if (!_zoomArmed) return;
        _zoomArmed = false;
        // 楼层到房间的切换播放镜头推近：按整数倍逐级放大，不做插值；减少动态效果时直接到位
        if (_reducedMotion || _scale < 2) return;
        _zoomSteps = PixelView.ZoomSteps(Math.Max(1, _scale - 2), _scale);
        _zoomIndex = 0;
        ApplyZoomStep();
        _zoomTimer.Start();
    }

    private void StopZoom()
    {
        if (!_zoomTimer.IsRunning && _zoomSteps.Count == 0) return;
        _zoomTimer.Stop();
        _zoomSteps = [];
        _zoomIndex = 0;
        if (_active) ApplyGeometry();
    }

    private void OnZoomTimerTick(Microsoft.UI.Dispatching.DispatcherQueueTimer sender, object args)
    {
        RunSafely(ZoomTickCore);
    }

    private void ZoomTickCore()
    {
        _zoomIndex++;
        if (_zoomIndex >= _zoomSteps.Count)
        {
            _zoomTimer.Stop();
            _zoomSteps = [];
            return;
        }
        ApplyZoomStep();
    }

    private void ApplyZoomStep()
    {
        if (_zoomIndex < _zoomSteps.Count)
        {
            _scale = _zoomSteps[_zoomIndex];
            ApplyGeometry();
        }
    }

    private int Fit(PixelSize size, FrameworkElement host, int minScale, int maxScale) =>
        PixelView.FitScale(
            size.Width, size.Height, host.ActualWidth, host.ActualHeight, minScale, maxScale, FloorCanvas.DpiScale);

    /// <summary>按当前去处设定场景图的尺寸与放大倍数（私聊的 Bot 工位场景是不滚动的固定取景）。</summary>
    private void ApplyGeometry()
    {
        if (_assets is not { } assets || _scene is not { } scene) return;
        var zooming = _zoomSteps.Count > 0;
        switch (_shell.Place.Level)
        {
            case PixelLevel.Floor when scene.Layouts.TryGetValue(_shell.Place.FloorId ?? "", out var floorLayout):
                var floorSize = assets.Renderer.FloorImageSize(floorLayout);
                if (!zooming) _scale = Fit(floorSize, FloorSceneHost, FloorMinScale, FloorMaxScale);
                FloorCanvas.Configure(floorSize.Width, floorSize.Height, _scale, fixedFocus: false);
                break;
            case PixelLevel.Room
                when scene.Room(_shell.Place.RoomId ?? "") is { } room
                && scene.Layouts.TryGetValue(room.FloorId, out var roomLayout)
                && roomLayout.Room(room.RoomId) is { } box:
                var roomSize = assets.Renderer.RoomImageSize(box);
                if (!zooming) _scale = Fit(roomSize, RoomSceneHost, RoomMinScale, RoomMaxScale);
                RoomCanvas.Configure(roomSize.Width, roomSize.Height, _scale, fixedFocus: false);
                break;
            case PixelLevel.Bot
                when scene.Bot(_shell.Place.BotId ?? "") is { } bot && scene.Layouts.TryGetValue(bot.FloorId, out var botLayout):
                var botSize = assets.Renderer.FloorImageSize(botLayout);
                if (!zooming) _scale = BotSceneScale;
                RoomCanvas.Configure(botSize.Width, botSize.Height, _scale, fixedFocus: true);
                if (bot.Cell is { } cell)
                {
                    // 焦点落在小人脚点上方一点：帧比工位格高两格，状态图标再高出一格
                    var tile = scene.LayoutRules.TileSize;
                    var focusX = scene.LayoutRules.OriginX + (PixelSceneRenderer.PaddingLeftTiles + cell.X) * tile + tile / 2;
                    var focusY = scene.LayoutRules.OriginY + (PixelSceneRenderer.PaddingTopTiles + cell.Y) * tile;
                    RoomCanvas.FocusOn(focusX, focusY);
                }
                break;
        }
    }

    /// <summary>聊天面板区按窗口宽度取宽；房间内部太窄时先收起成员列表面板，再窄时连聊天面板区也收起。</summary>
    private void FitSidePanels()
    {
        if (_assets is null || _scene is null) return;
        var width = RoomView.ActualWidth;
        var membersVisible = _shell.Place.Level is PixelLevel.Room or PixelLevel.Bot
            && _shell.MemberListOpen && width >= MemberPanelMinWidth;
        var chatVisible = _shell.Place.Level is PixelLevel.Room or PixelLevel.Bot && width >= ChatPanelMinWidth;
        MemberPanel.Visibility = membersVisible ? Visibility.Visible : Visibility.Collapsed;
        ChatPanel.Visibility = chatVisible ? Visibility.Visible : Visibility.Collapsed;
        ChatPanel.Width = Math.Clamp(width * ChatPanelFraction, ChatPanelMinPanelWidth, ChatPanelMaxPanelWidth);
    }

    // ---- 本地化 ----

    /// <summary>全部可见文案经 I18n；语言切换后重画动态部分。</summary>
    public void ApplyLocalization() => RunSafely(ApplyLocalizationCore);

    private void ApplyLocalizationCore()
    {
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(BackButton, I18n.Tr("返回", "Back"));
        ToolTipService.SetToolTip(BackButton, I18n.Tr("返回（Esc）", "Back (Esc)"));
        SearchBox.PlaceholderText = I18n.Tr("搜索 Bot / 群聊 (Ctrl+K)", "Search Bots / Groups (Ctrl+K)");
        LocalizeSearchName();
        NeedsYouLabel.Text = I18n.Tr("需要你", "Needs You");
        ToolTipService.SetToolTip(NeedsYouButton, I18n.Tr("需要你（Ctrl+1）", "Needs You (Ctrl+1)"));
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(RoomListButton, I18n.Tr("展开或收起房间列表", "Expand or collapse the room list"));
        ToolTipService.SetToolTip(RoomListButton, I18n.Tr("展开或收起房间列表（Ctrl+B）", "Expand or collapse the room list (Ctrl+B)"));
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(MemberListButton, I18n.Tr("显示或隐藏成员列表", "Show or hide the member list"));
        ToolTipService.SetToolTip(MemberListButton, I18n.Tr("显示或隐藏成员列表（Ctrl+I）", "Show or hide the member list (Ctrl+I)"));
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(RoomListView, I18n.Tr("楼层与房间列表", "Floors and rooms"));
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(MemberListView, I18n.Tr("成员列表", "Members"));
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(FloorCanvas, I18n.Tr("楼层视图（只读画面）", "Floor view (static image)"));
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(RoomCanvas, I18n.Tr("房间场景（只读画面）", "Room scene (static image)"));
        UnavailableTitle.Text = I18n.Tr("像素办公室暂时不可用", "The pixel office is unavailable right now");
        MemberPanelTitle.Text = I18n.Tr("成员列表", "Members");
        ChatView.ApplyLocalization();
        // 已建好的列表、图例与面包屑按语言重画
        _overviewSignature = _floorRoomsSignature = _memberSignature = _needsYouSignature = _legendSignature = _chromeSignature = "";
        if (_active)
        {
            RefreshAll();
            _scheduler.DataChanged();
        }
    }

    /// <summary>
    /// 搜索框的可读名称：AutoSuggestBox 只在套用模板时把名称抄给里面真正拿到焦点的编辑框一次，
    /// 语言切换后读屏听到的仍是旧语言，所以模板套用后与每次切换语言时都把两处一起改掉。
    /// </summary>
    private void LocalizeSearchName()
    {
        var searchName = I18n.Tr("搜索 Bot / 群聊", "Search Bots / groups");
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(SearchBox, searchName);
        if (FindDescendant<TextBox>(SearchBox) is { } searchEdit)
        {
            Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(searchEdit, searchName);
        }
    }
}
