using System.Reflection;
using System.Runtime.InteropServices;
using Dsh.Core;
using Microsoft.UI;
using Microsoft.UI.Composition.SystemBackdrops;
using Microsoft.UI.Dispatching;
using Microsoft.UI.Windowing;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Shapes;
using Windows.Graphics;
using Windows.System;
using Windows.UI;
using WinRT.Interop;

namespace Dsh.App;

public sealed partial class MainWindow : Window
{
    private const int SwRestore = 9;
    private const VirtualKey CommaKey = (VirtualKey)188; // VK_OEM_COMMA
    private const string NeedsYouTag = "__needs_you__";
    // offline-search：侧栏「消息」分组表头与搜索为空提示行（点击无动作）
    private const string MessagesHeaderTag = "__messages__";
    private const string SearchEmptyTag = "__search_empty__";

    private readonly string _appVersion;
    private readonly nint _hwnd;
    private readonly WindowsHttpTransport _probeTransport;
    private readonly WindowsHttpTransport _apiTransport;
    private readonly WindowsSseStream _sseStream;
    private readonly WindowsSessionController _controller;
    private readonly OptimisticWriteCoordinator _optimistic;
    // 经典聊天视图与像素聊天面板共用同一个内存发送箱（design 的 one-outbox-shared-by-both-views）：
    // 未送达与等待确认的消息按聊天保留，换一套界面也看得到、能重试
    private readonly Outbox _chatOutbox = new();
    private readonly SystemLifecycleMonitor _lifecycleMonitor;
    private readonly DiagnosticsEndpointStore _diagEndpointStore;
    private readonly DiagnosticsQueue _diagQueue;
    private readonly DiagnosticsRuntime _diagRuntime;
    private readonly WindowStateStore _windowStateStore;
    private readonly ReadStateStore _readStateStore;
    private readonly NativePrefsStore _prefsStore;
    private readonly SqliteOfflineCacheStore _offlineStore;
    private readonly SqliteSendQueueStore _sendQueueStore;
    private readonly WindowsSelfUpdater _selfUpdater = new();
    private Windows.UI.ViewManagement.AccessibilitySettings? _accessibilitySettings;
    private readonly Microsoft.UI.Dispatching.DispatcherQueueTimer _noticeTimer;
    private readonly CancellationTokenSource _windowCts = new();

    private ReadState _readState;
    private NativePrefs _nativePrefs;
    private TeamPrefsRecord _teamPrefs = new();
    private readonly HashSet<string> _collapsedSections = new(StringComparer.Ordinal);
    private bool _suppressSidebarSelection;
    private WindowsUpdate.Manifest? _availableUpdate;
    private bool _updateBusy;
    private bool _showingSettings;
    private bool _showingNeedsYou;
    private string? _selectedTargetId;
    private string _sidebarSearchQuery = "";
    // offline-search：本地消息索引的当前命中（防抖后的后台查询发布回来）、算出这批命中时的查询词、查询序号（过期结果丢弃）
    private IReadOnlyList<MessageIndex.Hit> _sidebarMessageHits = [];
    private string _sidebarHitsQuery = "";
    private int _sidebarSearchSeq;
    private readonly Microsoft.UI.Dispatching.DispatcherQueueTimer _sidebarSearchDebounce;
    private ulong _lastBannerId;
    private string? _activeBannerTarget;
    private string? _settingsSaveError;
    private bool _inspectorOpen;
    private bool _closed;
    private bool _aboutDialogOpen;
    private bool _suppressPrefsToggle;
    // 系统是否开着动画：关着时像素办公室以静态帧呈现（每次快照更新时重读）
    private bool _systemAnimations = true;
    private ScreenRect _lastNormalBounds;

    public MainWindow(
        DiagnosticsEndpointStore diagEndpointStore,
        DiagnosticsQueue diagQueue,
        DiagnosticsRuntime diagRuntime,
        WindowStateStore windowStateStore)
    {
        InitializeComponent();

        _diagEndpointStore = diagEndpointStore;
        _diagQueue = diagQueue;
        _diagRuntime = diagRuntime;
        _windowStateStore = windowStateStore;

        Title = AppIdentity.DisplayName;
        var version = typeof(MainWindow).Assembly
            .GetCustomAttribute<AssemblyInformationalVersionAttribute>()?
            .InformationalVersion;
        if (string.IsNullOrWhiteSpace(version))
        {
            throw new InvalidOperationException("缺少程序集版本元数据（AssemblyInformationalVersionAttribute）");
        }
        _appVersion = version;

        if (MicaController.IsSupported())
        {
            SystemBackdrop = new MicaBackdrop();
        }

        ExtendsContentIntoTitleBar = true;
        SetTitleBar(AppTitleBarDragRegion);

        _hwnd = WindowNative.GetWindowHandle(this);
        var iconPath = System.IO.Path.Combine(AppContext.BaseDirectory, "Assets", "icon.ico");
        if (File.Exists(iconPath))
        {
            AppWindow.SetIcon(iconPath);
            try
            {
                TitleBarAppIcon.Source = new Microsoft.UI.Xaml.Media.Imaging.BitmapImage(new Uri(iconPath));
            }
            catch
            {
                // 图标加载失败不阻塞主窗口启动
            }
        }

        // 注册完整桌面键盘命令集（对齐 macOS 命令集，⌘ 换 Ctrl，避开系统与编辑保留键）
        RegisterWindowAccelerators();

        RestoreWindowState();
        AppWindow.Changed += OnAppWindowChanged;

        AboutNameVersionText.Text = $"{AppIdentity.DisplayName}  v{_appVersion}";
        AboutCopyrightText.Text = $"{AppIdentity.Copyright} · {AppIdentity.ApplicationId}";

        var dataDir = WindowsPaths.NativeDataDirectory();
        var configStore = new HarnessConfigStore(dataDir);
        // 离线查看：读应答与团队列表存进私有目录下独立的 SQLite 库（系统自带 winsqlite3，不引入第三方包）
        _offlineStore = new SqliteOfflineCacheStore(dataDir);
        var offlineCache = new OfflineCache(_offlineStore);
        // 离线排队发送：用户写下还没发出去的消息存进另一个独立的库（不与缓存混放，清除缓存不碰它）
        _sendQueueStore = new SqliteSendQueueStore(dataDir);
        var sendQueue = new SendQueue(_sendQueueStore);
        var cookieStore = new SessionCookieStore(dataDir, new DpapiCookieProtector());
        _readStateStore = new ReadStateStore(dataDir);
        _prefsStore = new NativePrefsStore(dataDir);
        _readState = _readStateStore.Load();
        _nativePrefs = _prefsStore.Load();
        _selectedTargetId = _nativePrefs.LastChatId;

        _suppressPrefsToggle = true;
        _suppressThemeLangEvents = false;
        NoticeBannerToggle.IsOn = _nativePrefs.NoticeBannerEnabled;
        PixelOfficeToggle.IsOn = _nativePrefs.PixelOfficeEnabled;
        SelectComboByTag(ThemeModeBox, _nativePrefs.ThemeMode);
        SelectComboByTag(LanguageModeBox, _nativePrefs.LanguageMode);
        _suppressPrefsToggle = false;
        ApplyLocalThemeAndLanguage();

        _noticeTimer = DispatcherQueue.CreateTimer();
        _noticeTimer.Interval = TimeSpan.FromSeconds(8);
        _noticeTimer.IsRepeating = false;

        // offline-search：侧栏搜索框查询变化后防抖 150 毫秒，再到后台线程查本地消息索引
        _sidebarSearchDebounce = DispatcherQueue.CreateTimer();
        _sidebarSearchDebounce.Interval = TimeSpan.FromMilliseconds(150);
        _sidebarSearchDebounce.IsRepeating = false;
        _sidebarSearchDebounce.Tick += OnSidebarSearchDebounceTick;

        _probeTransport = new WindowsHttpTransport(TimeSpan.FromSeconds(10));
        _apiTransport = new WindowsHttpTransport(TimeSpan.FromSeconds(30));
        _sseStream = new WindowsSseStream();

        _controller = new WindowsSessionController(
            configStore,
            cookieStore,
            _probeTransport,
            _apiTransport,
            _sseStream,
            electronConfigDirectories: WindowsPaths.DefaultElectronDataDirectories(),
            noticesEnabled: () => _nativePrefs.NoticeBannerEnabled,
            onSnapshot: snapshot => DispatcherQueue.TryEnqueue(() => RenderSnapshot(snapshot)),
            // 聊天事件两套界面都收：各自只处理自己打开着的聊天，谁在显示谁就跟上（另一套不必等切回来再补）
            onChatEvent: ev => DispatcherQueue.TryEnqueue(() =>
            {
                ChatView.OnChatFeedEvent(ev);
                if (!_closed) PixelOffice.OnChatFeedEvent(ev);
            }),
            onChatReloadRequired: () => DispatcherQueue.TryEnqueue(() =>
            {
                _ = ChatView.RefreshCurrentChatAsync(RoomChat.Roster(_controller?.CurrentSnapshot.StateRaw));
                if (!_closed) PixelOffice.ChatReloadRequired();
            }),
            offlineCache: offlineCache,
            // 队列一变（入队、补发推进、对账移除）就通知聊天页重画发送箱；回调线程不固定，切回 UI 线程
            sendQueue: sendQueue,
            onSendQueueChanged: () => DispatcherQueue.TryEnqueue(() =>
            {
                if (_closed) return;
                ChatView.OnSendQueueChanged();
                PixelOffice.OnSendQueueChanged();
            }));
        _optimistic = new OptimisticWriteCoordinator(_controller);
        ChatView.BindController(_controller, _hwnd, _optimistic, _chatOutbox);
        ChatView.OpenSideChatRequested += question =>
        {
            SetInspectorOpen(true);
            _ = SideChatView.FocusAndOptionalAskAsync(question);
        };
        ChatView.OpenProvidersRequested += () =>
        {
            if (Content?.XamlRoot is { } xr) _ = ModelsCapabilitiesDialogs.ShowProvidersDialogAsync(xr, _controller);
        };
        SideChatView.Bind(_controller, () => ChatView.BuildRecentMessagesSnapshot());
        // 像素办公室只消费同一会话控制器的快照与既有的已读状态、偏好（不新增第二个控制器）；
        // 它的聊天面板与经典界面共用同一个内存发送箱（未送达与等待确认的消息换一套界面也看得到）
        PixelOffice.Bind(new PixelOfficeHost
        {
            ReadState = () => _readState,
            ReduceMotion = () => !_systemAnimations || _teamPrefs.IsQuietMotion,
            OpenTarget = MarkPixelTargetRead,
            OpenInClassic = OpenTargetInClassic,
            Controller = _controller,
            ChatOutbox = _chatOutbox,
            HostKey = () => _controller.CurrentSnapshot.CleanUrl is { } clean ? HarnessUrl.HostHeader(clean) : null,
        });
        PixelOffice.TitleChanged += name =>
        {
            if (!PixelShowing) return;
            TitleBarChatSep.Visibility = Visibility.Visible;
            TitleBarChatName.Visibility = Visibility.Visible;
            TitleBarChatName.Text = name;
            // 成员列表面板只在房间内部与私聊里有：换了去处，标题栏那个按钮的可用性要跟着变
            UpdateInspectorButton();
        };
        _controller.SetCurrentTarget(_selectedTargetId);
        _noticeTimer.Tick += (_, _) =>
        {
            if (_lastBannerId > 0) _controller.DismissNotice(_lastBannerId);
            NoticeBannerBar.IsOpen = false;
        };

        _lifecycleMonitor = new SystemLifecycleMonitor(_hwnd, suspended => _controller.SetSuspended(suspended));
        try
        {
            _accessibilitySettings = new Windows.UI.ViewManagement.AccessibilitySettings();
            _accessibilitySettings.HighContrastChanged += OnHighContrastChanged;
        }
        catch
        {
            _accessibilitySettings = null;
        }
        RootGrid.ActualThemeChanged += OnRootActualThemeChanged;
        Closed += OnWindowClosed;

        RenderSnapshot(_controller.CurrentSnapshot);
        RefreshDiagnosticsSettingsUi();
        RefreshUpdateSettingsUi();
        _controller.Start();
        _ = Task.Run(() => _diagRuntime.FlushAsync(_windowCts.Token));
    }

    /// <summary>单实例重定向激活时取消最小化并把已有主窗口带到前台。</summary>
    public void BringToFront()
    {
        if (_closed) return;
        if (AppWindow.Presenter is OverlappedPresenter presenter && presenter.State == OverlappedPresenterState.Minimized)
        {
            presenter.Restore();
        }
        if (_hwnd != 0)
        {
            ShowWindow(_hwnd, SwRestore);
            SetForegroundWindow(_hwnd);
        }
        Activate();
    }

    private void RestoreWindowState()
    {
        var allScreens = new List<ScreenRect>();
        var areas = DisplayArea.FindAll();
        for (var i = 0; i < areas.Count; i++)
        {
            var wa = areas[i].WorkArea;
            allScreens.Add(new ScreenRect(wa.X, wa.Y, wa.Width, wa.Height));
        }
        var primaryWa = DisplayArea.Primary.WorkArea;
        var primaryRect = new ScreenRect(primaryWa.X, primaryWa.Y, primaryWa.Width, primaryWa.Height);
        if (allScreens.Count == 0) allScreens.Add(primaryRect);

        var saved = _windowStateStore.Load();
        var placement = WindowsWindowState.ResolveStartupPlacement(saved, allScreens, primaryRect);
        _lastNormalBounds = new ScreenRect(placement.X, placement.Y, placement.Width, placement.Height);
        AppWindow.MoveAndResize(new RectInt32(placement.X, placement.Y, placement.Width, placement.Height));

        if (placement.IsMaximized && AppWindow.Presenter is OverlappedPresenter presenter)
        {
            presenter.Maximize();
        }

        ShellNavViewApply(placement.SidebarOpen, placement.SidebarWidth);
        SetInspectorOpen(placement.InspectorOpen);
    }

    private void ShellNavViewApply(bool open, double width)
    {
        ConnectedShell.OpenPaneLength = WindowsWindowState.ClampSidebarWidth(width);
        ConnectedShell.IsPaneOpen = open;
    }

    private void OnAppWindowChanged(AppWindow sender, AppWindowChangedEventArgs args)
    {
        if (_closed) return;
        // 像素办公室：窗口最小化时暂停动画节拍与重绘，恢复后补画
        PixelOffice.SetWindowVisible(sender.Presenter is not OverlappedPresenter { State: OverlappedPresenterState.Minimized });
        if (!args.DidPositionChange && !args.DidSizeChange) return;
        if (sender.Presenter is OverlappedPresenter presenter && presenter.State != OverlappedPresenterState.Restored)
        {
            return;
        }
        var pos = sender.Position;
        var size = sender.Size;
        if (size.Width < WindowsWindowState.MinWindowWidth || size.Height < WindowsWindowState.MinWindowHeight)
        {
            sender.Resize(new SizeInt32(
                Math.Max(size.Width, WindowsWindowState.MinWindowWidth),
                Math.Max(size.Height, WindowsWindowState.MinWindowHeight)));
            return;
        }
        _lastNormalBounds = new ScreenRect(pos.X, pos.Y, size.Width, size.Height);
    }

    private void SaveCurrentWindowState()
    {
        var isMaximized = AppWindow.Presenter is OverlappedPresenter presenter && presenter.State == OverlappedPresenterState.Maximized;
        var bounds = _lastNormalBounds;
        if (!isMaximized &&
            AppWindow.Size.Width >= WindowsWindowState.MinWindowWidth &&
            AppWindow.Size.Height >= WindowsWindowState.MinWindowHeight)
        {
            bounds = new ScreenRect(AppWindow.Position.X, AppWindow.Position.Y, AppWindow.Size.Width, AppWindow.Size.Height);
        }
        var state = new WindowsWindowState(
            X: bounds.X,
            Y: bounds.Y,
            Width: bounds.Width,
            Height: bounds.Height,
            IsMaximized: isMaximized,
            SidebarOpen: ConnectedShell.IsPaneOpen,
            InspectorOpen: _inspectorOpen,
            SidebarWidth: ConnectedShell.OpenPaneLength);
        _windowStateStore.Save(state);
    }

    private void OnWindowClosed(object sender, WindowEventArgs args)
    {
        _closed = true;
        if (_accessibilitySettings is not null)
        {
            _accessibilitySettings.HighContrastChanged -= OnHighContrastChanged;
        }
        RootGrid.ActualThemeChanged -= OnRootActualThemeChanged;
        _noticeTimer.Stop();
        PixelOffice.Shutdown();
        try { SaveCurrentWindowState(); } catch { /* ignore save error on exit */ }
        _windowCts.Cancel();
        _controller.Stop();
        // 关掉离线缓存库的连接：把预写日志并回库文件，退出后目录里只留一个 offline-cache.db
        _offlineStore.Dispose();
        // 离线发送队列库同样关掉连接：把预写日志并回库文件，排队消息留给下次启动继续补发
        _sendQueueStore.Dispose();
        _lifecycleMonitor.Dispose();
        _sseStream.Dispose();
        _apiTransport.Dispose();
        _probeTransport.Dispose();
        _selfUpdater.Dispose();
        _windowCts.Dispose();
    }

    private void RenderSnapshot(WindowsSessionSnapshot snap)
    {
        if (_closed) return;

        ReloadButton.IsEnabled = !string.IsNullOrEmpty(snap.CleanUrl) && !snap.IsSubmitting;
        SettingsButton.IsEnabled = snap.Screen != WindowsScreenKind.Setup && !snap.IsSubmitting;
        ToggleInspectorButton.Visibility = snap.Screen == WindowsScreenKind.Connected && !_showingSettings
            ? Visibility.Visible
            : Visibility.Collapsed;

        _teamPrefs = TeamPrefsRecord.Decode(snap.StateRaw);
        ApplyCurrentTeamAppearance();

        var dark = ThemeColorHelper.IsDark(RootGrid);
        var statusBrush = ThemeColorHelper.ConnectionStatusBrush(snap.Status, dark);
        StatusShapeText.Text = snap.Status switch
        {
            WindowsConnectionStatus.Online => "●",
            WindowsConnectionStatus.Connecting or WindowsConnectionStatus.Reconnecting => "◐",
            WindowsConnectionStatus.AuthExpired or WindowsConnectionStatus.ForbiddenHost => "▲",
            _ => "○"
        };
        StatusShapeText.Foreground = statusBrush;
        StatusLabel.Text = ConnectionCopy.StatusText(snap.Status);
        CleanUrlHeader.Text = snap.CleanUrl ?? "";

        SettingsStatusText.Text = $"状态：{ConnectionCopy.StatusText(snap.Status)}（rev {snap.StateRevision ?? "-"}）";
        SettingsCurrentUrlText.Text = string.IsNullOrEmpty(snap.CleanUrl) ? "尚未配置地址" : $"当前地址：{snap.CleanUrl}";

        // offline-viewing：连不上但内容还在屏幕上——说明原因与地址（不含 token），随时可重试或修改地址
        if (snap.OfflineViewing)
        {
            OfflineBannerBar.Message = $"{ConnectionCopy.ErrorTitle(snap.ErrorReason ?? ProbeFailureReason.Other)} · {snap.CleanUrl ?? ""}";
            OfflineHintText.Text = snap.ErrorHint ?? ConnectionCopy.ErrorHint(snap.CleanUrl ?? "");
            // 离线期间发出的消息在本地排队（windows-offline-send-queue）：告诉用户有几条在等联网
            var queuedSends = snap.QueuedSends;
            OfflineQueuedText.Text = queuedSends switch
            {
                1 => I18n.Tr("1 条消息排队中，联网后自动发送", "1 message queued. It sends automatically once back online"),
                > 1 => I18n.Tr($"{queuedSends} 条消息排队中，联网后自动发送", $"{queuedSends} messages queued. They send automatically once back online"),
                _ => "",
            };
            OfflineQueuedText.Visibility = queuedSends > 0 ? Visibility.Visible : Visibility.Collapsed;
            OfflineBannerBar.IsOpen = true;
            // 与不可达错误页一样记一笔加载失败诊断（按原因去重），离线查看同样是连不上
            RecordLoadError(snap.ErrorReason ?? ProbeFailureReason.Other, snap.CleanUrl);
        }
        else
        {
            OfflineBannerBar.IsOpen = false;
        }

        if (snap.VersionBanner is { } banner && !snap.VersionBannerDismissed)
        {
            VersionBannerBar.Message = ConnectionCopy.VersionBannerText(banner.DsBot, banner.Dsh);
            VersionBannerBar.IsOpen = true;
        }
        else
        {
            VersionBannerBar.IsOpen = false;
        }

        if (snap.NoticeBanner is { } notice)
        {
            if (notice.Id != _lastBannerId)
            {
                _lastBannerId = notice.Id;
                _activeBannerTarget = notice.Target;
                NoticeBannerBar.Message = notice.Text;
                NoticeBannerBar.IsOpen = true;
                _noticeTimer.Stop();
                _noticeTimer.Start();
            }
        }
        else
        {
            NoticeBannerBar.IsOpen = false;
            _activeBannerTarget = null;
        }

        _systemAnimations = SystemAnimationsEnabled();

        // 标题栏的详情面板按钮跟着“此刻是否在显示像素办公室”走：设置页与未连接的各页都要回到经典的叫法
        UpdateInspectorButton();

        if (_showingSettings && snap.Screen != WindowsScreenKind.Setup)
        {
            PixelOffice.Deactivate();
            ShowOnly(SettingsPanel);
            UpdateSettingsFormState(snap);
            return;
        }

        if (snap.Screen != WindowsScreenKind.Connected) PixelOffice.Deactivate();
        switch (snap.Screen)
        {
            case WindowsScreenKind.Setup:
                _showingSettings = false;
                ShowOnly(SetupPanel);
                InvalidConfigNotice.Visibility = snap.InvalidConfig ? Visibility.Visible : Visibility.Collapsed;
                UpdateSetupFormState(snap);
                break;

            case WindowsScreenKind.Connecting:
                ShowOnly(ConnectingPanel);
                ConnectingUrlText.Text = snap.CleanUrl ?? "";
                break;

            case WindowsScreenKind.Connected:
                EnsureReadStateSeeded(snap);
                if (_nativePrefs.PixelOfficeEnabled)
                {
                    // 像素办公室与经典界面共用同一会话控制器：开关只换主内容区，不调用任何连接方法
                    ShowOnly(PixelOffice);
                    PixelOffice.Activate();
                    PixelOffice.Update(snap);
                }
                else
                {
                    PixelOffice.Deactivate();
                    ShowOnly(ConnectedShell);
                    RenderTeamSidebarAndContent(snap);
                }
                break;

            case WindowsScreenKind.Error:
                ShowOnly(ErrorPanel);
                // 离线查看中清除缓存后回到这一页：标题栏里上一个聊天的名字是缓存内容的残留，一并收起
                TitleBarChatSep.Visibility = Visibility.Collapsed;
                TitleBarChatName.Visibility = Visibility.Collapsed;
                var errReason = snap.ErrorReason ?? ProbeFailureReason.Other;
                ErrorTitleText.Text = ConnectionCopy.ErrorTitle(errReason);
                ErrorUrlText.Text = snap.CleanUrl ?? "";
                ErrorHintText.Text = snap.ErrorHint ?? ConnectionCopy.ErrorHint(snap.CleanUrl ?? "");
                RecordLoadError(errReason, snap.CleanUrl);
                break;

            case WindowsScreenKind.AuthExpired:
                ShowOnly(ReauthPanel);
                ReauthUrlText.Text = snap.CleanUrl ?? "";
                if (snap.MigratedFromElectron)
                {
                    MigrationNoticeBar.Message = snap.MigratedDiagnosticsEndpoint
                        ? "已从 Electron 版只读带入连接地址与诊断上报端点；会话凭据不迁移，请粘贴一次 dsh-url 完成认证。"
                        : "已从 Electron 版只读带入连接地址；会话凭据不迁移，请粘贴一次 dsh-url 完成认证。";
                    MigrationNoticeBar.IsOpen = true;
                }
                else
                {
                    MigrationNoticeBar.IsOpen = false;
                }
                UpdateReauthFormState(snap);
                break;

            case WindowsScreenKind.ForbiddenHost:
                ShowOnly(ForbiddenPanel);
                ForbiddenHintText.Text = ConnectionCopy.ForbiddenHostHint(snap.CleanUrl);
                break;
        }
    }

    /// <summary>加载失败诊断只在后台线程排进队列（诊断本身按原因去重），不占界面线程。</summary>
    private void RecordLoadError(ProbeFailureReason reason, string? cleanUrl) =>
        _ = Task.Run(() => _diagRuntime.RecordLoadErrorAsync(reason, cleanUrl, _windowCts.Token));

    private void ShowOnly(UIElement active)
    {
        SetupPanel.Visibility = active == SetupPanel ? Visibility.Visible : Visibility.Collapsed;
        SettingsPanel.Visibility = active == SettingsPanel ? Visibility.Visible : Visibility.Collapsed;
        ConnectingPanel.Visibility = active == ConnectingPanel ? Visibility.Visible : Visibility.Collapsed;
        ConnectedShell.Visibility = active == ConnectedShell ? Visibility.Visible : Visibility.Collapsed;
        PixelOffice.Visibility = active == PixelOffice ? Visibility.Visible : Visibility.Collapsed;
        ErrorPanel.Visibility = active == ErrorPanel ? Visibility.Visible : Visibility.Collapsed;
        ReauthPanel.Visibility = active == ReauthPanel ? Visibility.Visible : Visibility.Collapsed;
        ForbiddenPanel.Visibility = active == ForbiddenPanel ? Visibility.Visible : Visibility.Collapsed;
    }

    private void SetInspectorOpen(bool open)
    {
        _inspectorOpen = open;
        InspectorColumn.Width = open ? new GridLength(300) : new GridLength(0);
        InspectorPanel.Visibility = open ? Visibility.Visible : Visibility.Collapsed;
    }

    private async void OnCreateBotClick(object sender, RoutedEventArgs e)
    {
        if (Content?.XamlRoot is null) return;
        var newId = await BotGroupManageDialogs.ShowBotFormAsync(Content.XamlRoot, _controller, _optimistic, _controller.CurrentSnapshot.StateRaw, null);
        if (!string.IsNullOrEmpty(newId)) SelectChatTarget(newId);
    }

    private async void OnCreateGroupClick(object sender, RoutedEventArgs e)
    {
        if (Content?.XamlRoot is null) return;
        var newId = await BotGroupManageDialogs.ShowGroupFormAsync(Content.XamlRoot, _controller, _optimistic, _controller.CurrentSnapshot.StateRaw, null);
        if (!string.IsNullOrEmpty(newId)) SelectChatTarget(newId);
    }

    private async void OnEditSelectedTargetClick(object sender, RoutedEventArgs e)
    {
        if (Content?.XamlRoot is null || _selectedTargetId is null) return;
        var raw = _controller.CurrentSnapshot.StateRaw;
        if (BotManage.ProfileOf(raw, _selectedTargetId) is { } botProfile)
        {
            await BotGroupManageDialogs.ShowBotFormAsync(Content.XamlRoot, _controller, _optimistic, raw, botProfile);
        }
        else if (GroupManage.RoomOf(raw, _selectedTargetId) is { } roomProfile)
        {
            await BotGroupManageDialogs.ShowGroupFormAsync(Content.XamlRoot, _controller, _optimistic, raw, roomProfile);
        }
    }

    private async void OnToggleMainBotClick(object sender, RoutedEventArgs e)
    {
        if (_selectedTargetId is null) return;
        var profile = BotManage.ProfileOf(_controller.CurrentSnapshot.StateRaw, _selectedTargetId);
        if (profile is null) return;
        var nextMain = !profile.IsMain;
        await _optimistic.RunOptimisticAsync(
            $"main:{profile.Id}",
            new ManageWrites.Effect.MainBot(profile.Id, nextMain),
            "set-main",
            BotManage.SetMainPayload(profile.Id, nextMain));
    }

    private async void OnDuplicateBotClick(object sender, RoutedEventArgs e)
    {
        if (_selectedTargetId is null) return;
        var res = await _controller.CallBotActionAsync("duplicate-bot", BotManage.DuplicateBotPayload(_selectedTargetId));
        if (res is DsbotApi.Result.Ok) await _controller.RefreshStateAsync();
    }

    private async void OnDeleteSelectedTargetClick(object sender, RoutedEventArgs e)
    {
        if (Content?.XamlRoot is null || _selectedTargetId is null) return;
        var raw = _controller.CurrentSnapshot.StateRaw;
        if (BotManage.ProfileOf(raw, _selectedTargetId) is { } bot)
        {
            if (await BotGroupManageDialogs.ConfirmDeleteAsync(Content.XamlRoot, $"删除 Bot「{bot.Name}」？", "删除后不可恢复，确定继续？"))
            {
                await _controller.CallBotActionAsync("delete-bot", BotManage.DeleteBotPayload(bot.Id));
                await _controller.RefreshStateAsync();
            }
        }
        else if (GroupManage.RoomOf(raw, _selectedTargetId) is { } room)
        {
            if (await BotGroupManageDialogs.ConfirmDeleteAsync(Content.XamlRoot, $"删除群聊「{room.Name}」？", "删除后不可恢复，确定继续？"))
            {
                await _controller.CallBotActionAsync("delete-room", GroupManage.DeleteRoomPayload(room.Id));
                await _controller.RefreshStateAsync();
            }
        }
    }

    private async void OnOpenTeamAgentsClick(object sender, RoutedEventArgs e)
    {
        if (Content?.XamlRoot is null) return;
        await AgentsDialogs.ShowTeamAgentsDialogAsync(Content.XamlRoot, _controller, _selectedTargetId);
    }

    private async void OnOpenAvatarLibraryClick(object sender, RoutedEventArgs e)
    {
        if (Content?.XamlRoot is null) return;
        var botId = _selectedTargetId is not null && BotManage.ProfileOf(_controller.CurrentSnapshot.StateRaw, _selectedTargetId) is not null
            ? _selectedTargetId
            : null;
        await AvatarFolderDialogs.ShowAvatarLibraryAsync(Content.XamlRoot, _hwnd, _controller, botId);
    }

    private async void OnOpenTargetFolderClick(object sender, RoutedEventArgs e)
    {
        if (Content?.XamlRoot is null || _selectedTargetId is null) return;
        var raw = _controller.CurrentSnapshot.StateRaw;
        if (BotManage.ProfileOf(raw, _selectedTargetId) is not null)
        {
            await AvatarFolderDialogs.ShowWorkFolderPickerAsync(Content.XamlRoot, _controller, _selectedTargetId, null);
        }
        else if (GroupManage.RoomOf(raw, _selectedTargetId) is not null)
        {
            await AvatarFolderDialogs.ShowWorkFolderPickerAsync(Content.XamlRoot, _controller, null, _selectedTargetId);
        }
    }

    private async void OnOpenTargetMemoryClick(object sender, RoutedEventArgs e)
    {
        if (Content?.XamlRoot is null || _selectedTargetId is null) return;
        var raw = _controller.CurrentSnapshot.StateRaw;
        if (BotManage.ProfileOf(raw, _selectedTargetId) is { } bot)
        {
            await MemoryDialog.ShowAsync(Content.XamlRoot, _controller, bot.Id, null, bot.Name);
        }
        else if (GroupManage.RoomOf(raw, _selectedTargetId) is { } room)
        {
            await MemoryDialog.ShowAsync(Content.XamlRoot, _controller, null, room.Id, room.Name);
        }
    }

    private async void OnOpenProvidersClick(object sender, RoutedEventArgs e)
    {
        if (Content?.XamlRoot is null) return;
        await ModelsCapabilitiesDialogs.ShowProvidersDialogAsync(Content.XamlRoot, _controller);
    }

    private async void OnOpenCapabilitiesClick(object sender, RoutedEventArgs e)
    {
        if (Content?.XamlRoot is null) return;
        var botId = _selectedTargetId is not null && BotManage.ProfileOf(_controller.CurrentSnapshot.StateRaw, _selectedTargetId) is not null
            ? _selectedTargetId
            : null;
        await ModelsCapabilitiesDialogs.ShowCapabilitiesDialogAsync(Content.XamlRoot, _controller, botId);
    }

    private async void OnOpenTeamMemoryClick(object sender, RoutedEventArgs e)
    {
        if (Content?.XamlRoot is null) return;
        await MemoryDialog.ShowAsync(Content.XamlRoot, _controller, null, null, "团队");
    }

    private async void OnOpenBotBrowserClick(object sender, RoutedEventArgs e)
    {
        if (Content?.XamlRoot is null || _selectedTargetId is null) return;
        var profile = BotManage.ProfileOf(_controller.CurrentSnapshot.StateRaw, _selectedTargetId);
        if (profile is null) return;
        await BotBrowserDialog.ShowAsync(Content.XamlRoot, DispatcherQueue, _controller, profile.Id, profile.Name);
    }

    private async void OnOpenTeamWorkspaceClick(object sender, RoutedEventArgs e)
    {
        if (Content?.XamlRoot is null) return;
        await AvatarFolderDialogs.ShowWorkFolderPickerAsync(Content.XamlRoot, _controller, null, null);
    }

    private async void OnOpenImClick(object sender, RoutedEventArgs e)
    {
        if (Content?.XamlRoot is null) return;
        await ImSchedulesUsageDialogs.ShowImDialogAsync(Content.XamlRoot, _controller);
    }

    private async void OnOpenSchedulesClick(object sender, RoutedEventArgs e)
    {
        if (Content?.XamlRoot is null) return;
        await ImSchedulesUsageDialogs.ShowSchedulesDialogAsync(Content.XamlRoot, _controller);
    }

    private async void OnOpenUsageClick(object sender, RoutedEventArgs e)
    {
        if (Content?.XamlRoot is null) return;
        await ImSchedulesUsageDialogs.ShowUsageDialogAsync(Content.XamlRoot, _controller);
    }

    private async void OnOpenLocalAgentsClick(object sender, RoutedEventArgs e)
    {
        if (Content?.XamlRoot is null) return;
        await AgentsDialogs.ShowLocalAgentsDialogAsync(Content.XamlRoot, _controller);
    }

    private bool _suppressThemeLangEvents = true;

    private static void SelectComboByTag(ComboBox box, string tag)
    {
        for (var i = 0; i < box.Items.Count; i++)
        {
            if (box.Items[i] is ComboBoxItem item && string.Equals(item.Tag as string, tag, StringComparison.Ordinal))
            {
                box.SelectedIndex = i;
                return;
            }
        }
        box.SelectedIndex = 0;
    }

    private void ApplyLocalThemeAndLanguage()
    {
        RootGrid.RequestedTheme = _nativePrefs.ThemeMode switch
        {
            "light" => ElementTheme.Light,
            "dark" => ElementTheme.Dark,
            _ => ElementTheme.Default
        };
        I18n.Current = _nativePrefs.LanguageMode switch
        {
            "en" => Lang.En,
            "zh" => Lang.Zh,
            _ => System.Globalization.CultureInfo.CurrentUICulture.TwoLetterISOLanguageName.Equals("zh", StringComparison.OrdinalIgnoreCase)
                ? Lang.Zh
                : Lang.En
        };
        ApplyLocalization();
        if (_controller is not null)
        {
            RenderSnapshot(_controller.CurrentSnapshot);
        }
    }

    private void ApplyLocalization()
    {
        ToggleInspectorButton.Content = I18n.Tr("详情面板", "Inspector");
        ReloadButton.Content = I18n.Tr("重新加载", "Reload");
        SettingsButton.Content = I18n.Tr("设置", "Settings");
        AboutButton.Content = I18n.Tr("关于", "About");
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(ToggleInspectorButton, I18n.Tr("切换详情面板 (Ctrl+I)", "Toggle inspector (Ctrl+I)"));
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(ReloadButton, I18n.Tr("重新加载 (F5 / Ctrl+R)", "Reload (F5 / Ctrl+R)"));
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(SettingsButton, I18n.Tr("打开设置 (Ctrl+,)", "Open settings (Ctrl+,)"));
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(ShortcutsButton, I18n.Tr("快捷键一览 (Ctrl+/)", "Keyboard shortcuts (Ctrl+/)"));
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(AboutButton, I18n.Tr("关于 DSH Anywhere", "About DSH Anywhere"));
        ToolTipService.SetToolTip(ToggleInspectorButton, I18n.Tr("显示或隐藏右侧详情面板（Ctrl+I / Esc 关闭）", "Toggle inspector panel (Ctrl+I / Esc)"));
        ToolTipService.SetToolTip(ReloadButton, I18n.Tr("重新加载（F5 / Ctrl+R）", "Reload (F5 / Ctrl+R)"));
        ToolTipService.SetToolTip(SettingsButton, I18n.Tr("打开设置（Ctrl+,）", "Open settings (Ctrl+,)"));
        ToolTipService.SetToolTip(ShortcutsButton, I18n.Tr("快捷键一览（Ctrl+/）", "Keyboard shortcuts (Ctrl+/)"));
        ToolTipService.SetToolTip(AboutButton, I18n.Tr("关于 DSH Anywhere", "About DSH Anywhere"));

        VersionBannerBar.Title = I18n.Tr("远端版本提示", "Remote version notice");
        NoticeBannerBar.Title = I18n.Tr("新提醒", "New notice");
        OfflineBannerBar.Title = I18n.Tr("离线，显示的是上次同步的内容", "Offline — showing content from the last sync");
        OfflineRetryButton.Content = I18n.Tr("重试", "Retry");
        OfflineChangeAddressButton.Content = I18n.Tr("修改地址", "Change address");
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(OfflineRetryButton, I18n.Tr("重试连接（F5 / Ctrl+R）", "Retry connecting (F5 / Ctrl+R)"));
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(OfflineChangeAddressButton, I18n.Tr("打开设置修改地址", "Open settings to change the address"));
        ErrorRetryButton.Content = I18n.Tr("重试", "Retry");
        ErrorOpenSettingsButton.Content = I18n.Tr("打开设置", "Open settings");
        SetupWelcomeTitle.Text = I18n.Tr("欢迎使用 DSH Anywhere", "Welcome to DSH Anywhere");
        InvalidConfigNotice.Text = I18n.Tr("已有配置无效或已损坏，请重新输入有效的 harness 地址。", "Existing configuration is invalid or corrupted. Enter a valid harness URL.");
        SetupHintText.Text = I18n.Tr(
            "请粘贴在远端运行的 dsh-url 输出的地址（可含一次性 token；保存时会自动剥离 token，仅保留干净地址）。",
            "Paste the URL printed by dsh-url on your remote host (one-time token is stripped automatically on save).");
        SetupSubmitButton.Content = I18n.Tr("开始使用", "Get started");

        SettingsPageTitle.Text = I18n.Tr("设置", "Settings");
        SettingsBackButton.Content = I18n.Tr("返回", "Back");
        SettingsSaveButton.Content = I18n.Tr("保存", "Save");
        ThemeModeBox.Header = I18n.Tr("外观", "Appearance");
        LanguageModeBox.Header = I18n.Tr("界面语言", "Language");
        NoticeBannerToggle.Header = I18n.Tr("应用内提醒横幅", "In-app notice banner");
        NoticeBannerToggle.OnContent = I18n.Tr("开启（非当前聊天顶部提示约 8 秒）", "On (8s banner for inactive chats)");
        NoticeBannerToggle.OffContent = I18n.Tr("关闭", "Off");
        DiagSaveButton.Content = I18n.Tr("保存端点", "Save endpoint");
        DiagClearButton.Content = I18n.Tr("清除", "Clear");
        UpdateSaveButton.Content = I18n.Tr("保存更新源", "Save source");
        UpdateClearButton.Content = I18n.Tr("清除", "Clear");
        UpdateCheckButton.Content = I18n.Tr("检查更新", "Check for updates");
        UpdateInstallButton.Content = I18n.Tr("下载并安装", "Download & install");
        OfflineCacheTitleText.Text = I18n.Tr("离线缓存", "Offline cache");
        OfflineCacheClearButton.Content = I18n.Tr("清除缓存", "Clear cache");
        OfflineCacheDescText.Text = I18n.Tr(
            "清除会删除全部源的离线内容（聊天页、团队列表、图片与附件、消息索引），不影响地址、偏好与排队消息。离线查看中清除后需要重新联网才能再看。",
            "Clearing deletes offline content of all sources (chat pages, team list, images and attachments, message index) without touching the address, preferences or queued messages. If you are offline-viewing, you must reconnect to see content again.");

        ConnectingTitleText.Text = I18n.Tr("正在连接远程 harness...", "Connecting to remote harness...");
        ConnectedShell.PaneTitle = I18n.Tr("团队", "Team");
        SidebarSearchBox.PlaceholderText = I18n.Tr("搜索 Bot / 群聊 (Ctrl+K)", "Search Bots / Groups (Ctrl+K)");
        CreateBotButton.Content = I18n.Tr("+ Bot", "+ Bot");
        CreateGroupButton.Content = I18n.Tr("+ 群聊", "+ Group");
        InspectorTitleText.Text = I18n.Tr("详情面板", "Inspector");
        InspectorCloseButton.Content = I18n.Tr("关闭", "Close");
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(InspectorCloseButton, I18n.Tr("关闭详情面板", "Close inspector"));

        // 设置页团队管理按钮组按顺序双语刷新
        string[] manageZh = ["本地 Agent", "头像库", "团队工作区", "IM 接入", "定时日程", "用量", "团队记忆", "模型与服务商", "能力库", "团队偏好", "侧栏分组", "密钥", "连接器与邮箱", "关于 DS Bot"];
        string[] manageEn = ["Local Agents", "Avatars", "Workspace", "IM Bridges", "Schedules", "Usage", "Team Memory", "Models & Providers", "Capabilities", "Team Prefs", "Sections", "Secrets", "Connectors & Mail", "About DS Bot"];
        for (var i = 0; i < ManageSettingsButtons.Children.Count && i < manageZh.Length; i++)
        {
            if (ManageSettingsButtons.Children[i] is Button b)
            {
                b.Content = I18n.Tr(manageZh[i], manageEn[i]);
            }
        }

        PixelOfficeToggle.Header = I18n.Tr("像素办公室", "Pixel office");
        PixelOfficeToggle.OnContent = I18n.Tr("开启（主界面切换为像素办公室）", "On (the main view becomes the pixel office)");
        PixelOfficeToggle.OffContent = I18n.Tr("关闭（使用经典界面）", "Off (classic view)");
        PixelOffice.ApplyLocalization();
        UpdateInspectorButton();

        ChatView.ApplyLocalization();
        SideChatView.ApplyLocalization();
    }

    private void OnThemeModeChanged(object sender, SelectionChangedEventArgs e)
    {
        if (_suppressThemeLangEvents || _suppressPrefsToggle) return;
        var tag = (ThemeModeBox.SelectedItem as ComboBoxItem)?.Tag as string ?? "system";
        _nativePrefs = _nativePrefs with { ThemeMode = tag };
        _prefsStore.Save(_nativePrefs);
        ApplyLocalThemeAndLanguage();
    }

    private void OnLanguageModeChanged(object sender, SelectionChangedEventArgs e)
    {
        if (_suppressThemeLangEvents || _suppressPrefsToggle) return;
        var tag = (LanguageModeBox.SelectedItem as ComboBoxItem)?.Tag as string ?? "system";
        _nativePrefs = _nativePrefs with { LanguageMode = tag };
        _prefsStore.Save(_nativePrefs);
        ApplyLocalThemeAndLanguage();
    }

    private async void OnOpenSystemAboutClick(object sender, RoutedEventArgs e)
    {
        if (Content?.XamlRoot is null) return;
        await SystemAboutDialog.ShowAsync(Content.XamlRoot, _controller);
    }

    private async void OnOpenSecretsClick(object sender, RoutedEventArgs e)
    {
        if (Content?.XamlRoot is null) return;
        await SecretsConnectorsDialogs.ShowSecretsDialogAsync(Content.XamlRoot, _controller);
    }

    private async void OnOpenConnectorsClick(object sender, RoutedEventArgs e)
    {
        if (Content?.XamlRoot is null) return;
        await SecretsConnectorsDialogs.ShowConnectorsDialogAsync(Content.XamlRoot, _controller);
    }

    private async void OnOpenTeamPrefsClick(object sender, RoutedEventArgs e)
    {
        if (Content?.XamlRoot is null) return;
        await PrefsAppearanceDialogs.ShowTeamPrefsDialogAsync(Content.XamlRoot, _controller);
    }

    private async void OnOpenSectionsManageClick(object sender, RoutedEventArgs e)
    {
        if (Content?.XamlRoot is null) return;
        await PrefsAppearanceDialogs.ShowSectionsDialogAsync(Content.XamlRoot, _controller);
    }

    private void OnToggleInspectorClick(object sender, RoutedEventArgs e)
    {
        if (PixelShowing)
        {
            PixelOffice.ToggleMemberList();
            return;
        }
        SetInspectorOpen(!_inspectorOpen);
    }
    private void OnCloseInspectorClick(object sender, RoutedEventArgs e) => SetInspectorOpen(false);
    private void OnShellPaneChanged(NavigationView sender, object args) { }

    private void OnShellNavItemInvoked(NavigationView sender, NavigationViewItemInvokedEventArgs args)
    {
        if (args.IsSettingsInvoked)
        {
            OpenSettingsView();
            return;
        }
        if (args.InvokedItemContainer is NavigationViewItem { Tag: string tag })
        {
            if (tag == NeedsYouTag)
            {
                _showingNeedsYou = true;
                RenderTeamSidebarAndContent(_controller.CurrentSnapshot);
            }
            else
            {
                SelectChatTarget(tag);
            }
        }
    }

    private void OnSearchAcceleratorInvoked(KeyboardAccelerator sender, KeyboardAcceleratorInvokedEventArgs args)
    {
        if (_controller.CurrentSnapshot.Screen != WindowsScreenKind.Connected || _showingSettings) return;
        args.Handled = true;
        if (PixelShowing)
        {
            PixelOffice.FocusSearch();
            return;
        }
        ConnectedShell.IsPaneOpen = true;
        SidebarSearchBox.Focus(FocusState.Programmatic);
    }

    private void OnSidebarSearchChanged(AutoSuggestBox sender, AutoSuggestBoxTextChangedEventArgs args)
    {
        _sidebarSearchQuery = sender.Text;
        if (string.IsNullOrWhiteSpace(_sidebarSearchQuery))
        {
            // 查询清空：上一轮的消息命中与防抖定时都作废
            _sidebarSearchSeq++;
            _sidebarMessageHits = [];
            _sidebarHitsQuery = "";
            _sidebarSearchDebounce.Stop();
        }
        else
        {
            // 名称/角色/摘要匹配立即重画；消息命中等防抖后的后台查询回来再补画
            _sidebarSearchDebounce.Stop();
            _sidebarSearchDebounce.Start();
        }
        if (_controller.CurrentSnapshot.Screen == WindowsScreenKind.Connected)
        {
            RenderTeamSidebarAndContent(_controller.CurrentSnapshot);
        }
    }

    /// <summary>
    /// 当前查询可以拿出来的消息命中：查询已清空就没有；查询词变了而新结果还在路上时，旧命中只在新旧查询词
    /// 仍相连（互为前缀）时继续显示，免得短暂列出与当前词无关的消息。
    /// </summary>
    private IReadOnlyList<MessageIndex.Hit> CurrentSidebarMessageHits()
    {
        if (_sidebarMessageHits.Count == 0) return _sidebarMessageHits;
        var current = _sidebarSearchQuery.Trim();
        if (current.Length == 0 ||
            current.StartsWith(_sidebarHitsQuery, StringComparison.Ordinal) ||
            _sidebarHitsQuery.StartsWith(current, StringComparison.Ordinal))
        {
            return _sidebarMessageHits;
        }
        return [];
    }

    /// <summary>offline-search：防抖到点后在后台线程查本地消息索引，命中回来补画「消息」分组（过期结果丢弃）。</summary>
    private void OnSidebarSearchDebounceTick(Microsoft.UI.Dispatching.DispatcherQueueTimer timer, object args)
    {
        var query = _sidebarSearchQuery.Trim();
        if (_closed || query.Length == 0) return;
        var seq = ++_sidebarSearchSeq;
        var controller = _controller;
        _ = Task.Run(() =>
        {
            var hits = controller.SearchCachedMessages(query);
            DispatcherQueue.TryEnqueue(() =>
            {
                if (_closed || seq != _sidebarSearchSeq || query != _sidebarSearchQuery.Trim()) return;
                _sidebarMessageHits = hits;
                _sidebarHitsQuery = query;
                if (_controller.CurrentSnapshot.Screen == WindowsScreenKind.Connected)
                {
                    RenderTeamSidebarAndContent(_controller.CurrentSnapshot);
                }
            });
        });
    }

    private void OnSidebarSearchSubmitted(AutoSuggestBox sender, AutoSuggestBoxQuerySubmittedEventArgs args)
    {
        _sidebarSearchQuery = args.QueryText;
        if (_controller.CurrentSnapshot.Screen == WindowsScreenKind.Connected)
        {
            RenderTeamSidebarAndContent(_controller.CurrentSnapshot);
            // 若过滤结果存在可打开条目，直接回车跳进第一个匹配聊天；名称没有命中但有消息命中时进第一条所在的聊天
            if (_controller.CurrentSnapshot.Team is { } team)
            {
                var first = TeamHome.Search(team, _sidebarSearchQuery).Sections.SelectMany(s => s.Entries).FirstOrDefault();
                if (first is not null)
                {
                    SelectChatTarget(first.Id);
                    return;
                }
                if (CurrentSidebarMessageHits().FirstOrDefault() is { } hit) SelectChatTarget(hit.EntryId);
            }
        }
    }

    private void OnSidebarListItemClick(object sender, ItemClickEventArgs e)
    {
        if (e.ClickedItem is FrameworkElement { Tag: string tag })
        {
            HandleSidebarTagClick(tag);
        }
    }

    private void OnSidebarListSelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (_suppressSidebarSelection) return;
        if (SidebarListView.SelectedItem is FrameworkElement { Tag: string tag })
        {
            if (tag.StartsWith("section:", StringComparison.Ordinal)) return;
            HandleSidebarTagClick(tag);
        }
    }

    private void HandleSidebarTagClick(string tag)
    {
        // offline-search：分组表头与搜索为空提示行只是展示，点击无动作
        if (tag == MessagesHeaderTag || tag == SearchEmptyTag) return;
        if (tag.StartsWith("section:", StringComparison.Ordinal))
        {
            var secKey = tag["section:".Length..];
            if (!_collapsedSections.Add(secKey)) _collapsedSections.Remove(secKey);
            RenderTeamSidebarAndContent(_controller.CurrentSnapshot);
            return;
        }
        if (tag == NeedsYouTag)
        {
            _showingNeedsYou = true;
            RenderTeamSidebarAndContent(_controller.CurrentSnapshot);
            return;
        }
        SelectChatTarget(tag);
    }

    private void OnNoticeBannerClosed(InfoBar sender, object args)
    {
        _noticeTimer.Stop();
        if (_lastBannerId > 0) _controller.DismissNotice(_lastBannerId);
    }

    private void OnNoticeBannerOpenClick(object sender, RoutedEventArgs e)
    {
        var target = _activeBannerTarget;
        _noticeTimer.Stop();
        if (_lastBannerId > 0) _controller.DismissNotice(_lastBannerId);
        NoticeBannerBar.IsOpen = false;
        if (!string.IsNullOrEmpty(target))
        {
            _showingSettings = false;
            // 像素办公室下点按横幅跳到对应房间或私聊：沿用同一开关与持久化，连接保持
            if (_nativePrefs.PixelOfficeEnabled && _controller.CurrentSnapshot.Screen == WindowsScreenKind.Connected)
            {
                PixelOffice.OpenTarget(target);
                RenderSnapshot(_controller.CurrentSnapshot);
            }
            else
            {
                SelectChatTarget(target);
            }
        }
    }

    private void OnNoticeBannerToggled(object sender, RoutedEventArgs e)
    {
        if (_suppressPrefsToggle) return;
        _nativePrefs = _nativePrefs with { NoticeBannerEnabled = NoticeBannerToggle.IsOn };
        _prefsStore.Save(_nativePrefs);
        if (!NoticeBannerToggle.IsOn)
        {
            NoticeBannerBar.IsOpen = false;
        }
    }

    private void SelectChatTarget(string targetId)
    {
        _showingNeedsYou = false;
        _selectedTargetId = targetId;
        _controller.SetCurrentTarget(targetId);

        var snap = _controller.CurrentSnapshot;
        MarkTargetRead(targetId);

        if (_nativePrefs.LastChatId != targetId)
        {
            _nativePrefs = _nativePrefs with { LastChatId = targetId };
            _prefsStore.Save(_nativePrefs);
        }

        RenderTeamSidebarAndContent(snap);
    }

    private string? _openedChatTargetId;

    private void RenderTeamSidebarAndContent(WindowsSessionSnapshot snap)
    {
        var host = snap.CleanUrl is not null ? HarnessUrl.HostHeader(snap.CleanUrl) : null;
        ChatView.UpdatePreferences(snap.EnterToSend, host);
        SideChatView.UpdatePreferences(snap.EnterToSend);
        ChatView.UpdateStateRaw(snap.StateRaw);
        var allEntries = snap.Team?.Sections.SelectMany(s => s.Entries).ToList() ?? [];

        EnsureReadStateSeeded(snap);

        // 若尚未选中或原选中条目已不存在，默认选中列表第一项（Main Bot 优先）
        if (allEntries.Count > 0 && (_selectedTargetId is null || !allEntries.Any(e => e.Id == _selectedTargetId)))
        {
            _selectedTargetId = allEntries[0].Id;
            _controller.SetCurrentTarget(_selectedTargetId);
        }

        var dark = ThemeColorHelper.IsDark(RootGrid);
        _suppressSidebarSelection = true;
        try
        {
            SidebarListView.Items.Clear();
            FrameworkElement? selectedContainer = null;

            // 顶部「需要你」入口（带图标与待处理计数徽章）
            var needsYouCount = snap.NeedsYouSummary?.TotalCount ?? 0;
            var needsYouRow = new Grid
            {
                Tag = NeedsYouTag,
                Padding = new Thickness(6, 6, 6, 6),
                ColumnDefinitions =
                {
                    new ColumnDefinition { Width = GridLength.Auto },
                    new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) },
                    new ColumnDefinition { Width = GridLength.Auto }
                },
                ColumnSpacing = 8
            };
            var bellIcon = new FontIcon { Glyph = "\uEA8F", FontSize = 15, VerticalAlignment = VerticalAlignment.Center };
            Grid.SetColumn(bellIcon, 0);
            needsYouRow.Children.Add(bellIcon);
            var needsYouLabel = new TextBlock
            {
                Text = I18n.Tr("需要你", "Needs You"),
                VerticalAlignment = VerticalAlignment.Center
            };
            Grid.SetColumn(needsYouLabel, 1);
            needsYouRow.Children.Add(needsYouLabel);
            if (needsYouCount > 0)
            {
                var badge = new InfoBadge { Value = needsYouCount, VerticalAlignment = VerticalAlignment.Center };
                Grid.SetColumn(badge, 2);
                needsYouRow.Children.Add(badge);
            }
            SidebarListView.Items.Add(needsYouRow);
            if (_showingNeedsYou) selectedContainer = needsYouRow;

            var searching = !string.IsNullOrWhiteSpace(_sidebarSearchQuery);
            var nameMatches = 0;
            var messageHits = CurrentSidebarMessageHits();
            if (snap.Team is { } rawTeam)
            {
                var filtered = TeamHome.Search(rawTeam, _sidebarSearchQuery);
                nameMatches = filtered.Sections.Sum(s => s.Entries.Count);
                foreach (var sec in filtered.Sections)
                {
                    var secKey = sec.Id ?? $"__named:{sec.Name}";
                    var collapsed = !searching && _collapsedSections.Contains(secKey);
                    if (sec.Id is not null || filtered.Sections.Count > 1)
                    {
                        var secHeader = new StackPanel
                        {
                            Tag = "section:" + secKey,
                            Orientation = Orientation.Horizontal,
                            Spacing = 6,
                            Padding = new Thickness(4, 6, 4, 4)
                        };
                        secHeader.Children.Add(new TextBlock
                        {
                            Text = collapsed ? "▸" : "▾",
                            FontSize = 11,
                            Foreground = ThemeColorHelper.ThemeBrush("TextFillColorSecondaryBrush"),
                            VerticalAlignment = VerticalAlignment.Center
                        });
                        secHeader.Children.Add(new TextBlock
                        {
                            Text = $"{sec.Name} ({sec.Entries.Count})",
                            FontSize = 12,
                            FontWeight = Microsoft.UI.Text.FontWeights.SemiBold,
                            Foreground = ThemeColorHelper.ThemeBrush("TextFillColorSecondaryBrush"),
                            VerticalAlignment = VerticalAlignment.Center
                        });
                        SidebarListView.Items.Add(secHeader);
                    }
                    if (collapsed) continue;

                    foreach (var entry in sec.Entries)
                    {
                        var isOpen = !_showingNeedsYou && entry.Id == _selectedTargetId;
                        var isUnread = host is not null && _readState.IsUnread(host, entry.Id, entry.LastAt, isOpen);
                        var rowItem = BuildSidebarItem(entry, isUnread, _teamPrefs, dark);
                        SidebarListView.Items.Add(rowItem);
                        if (isOpen) selectedContainer = rowItem;
                    }
                }
            }

            // offline-search：搜索时在名称/角色/摘要匹配之后追加「消息」分组（本地消息索引的命中，点一条进入该聊天）；
            // 名称与消息都没有命中时才提示搜索为空
            if (searching)
            {
                if (nameMatches == 0 && messageHits.Count == 0)
                {
                    var emptyHint = new TextBlock
                    {
                        Tag = SearchEmptyTag,
                        Text = I18n.Tr("没有匹配的条目", "No matching entries"),
                        FontSize = 12,
                        Foreground = ThemeColorHelper.ThemeBrush("TextFillColorSecondaryBrush"),
                        Padding = new Thickness(4, 8, 4, 4)
                    };
                    Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(emptyHint, "SidebarSearchEmptyHint");
                    SidebarListView.Items.Add(emptyHint);
                }
                else if (messageHits.Count > 0)
                {
                    var messagesHeader = new StackPanel
                    {
                        Tag = MessagesHeaderTag,
                        Orientation = Orientation.Horizontal,
                        Spacing = 6,
                        Padding = new Thickness(4, 8, 4, 4)
                    };
                    var headerText = I18n.Tr($"消息 ({messageHits.Count})", $"Messages ({messageHits.Count})");
                    messagesHeader.Children.Add(new FontIcon
                    {
                        Glyph = "\uE8BD",
                        FontSize = 12,
                        Foreground = ThemeColorHelper.ThemeBrush("TextFillColorSecondaryBrush"),
                        VerticalAlignment = VerticalAlignment.Center
                    });
                    messagesHeader.Children.Add(new TextBlock
                    {
                        Text = headerText,
                        FontSize = 12,
                        FontWeight = Microsoft.UI.Text.FontWeights.SemiBold,
                        Foreground = ThemeColorHelper.ThemeBrush("TextFillColorSecondaryBrush"),
                        VerticalAlignment = VerticalAlignment.Center
                    });
                    Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(messagesHeader, "SidebarMessagesHeader");
                    Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(messagesHeader, headerText);
                    SidebarListView.Items.Add(messagesHeader);
                    for (var i = 0; i < messageHits.Count; i++)
                    {
                        SidebarListView.Items.Add(BuildSidebarMessageItem(messageHits[i], i));
                    }
                }
            }

            SidebarListView.SelectedItem = selectedContainer;
        }
        finally
        {
            _suppressSidebarSelection = false;
        }

        if (_showingNeedsYou)
        {
            NeedsYouPanel.Visibility = Visibility.Visible;
            ChatContentHost.Visibility = Visibility.Collapsed;
            TitleBarChatSep.Visibility = Visibility.Visible;
            TitleBarChatName.Visibility = Visibility.Visible;
            TitleBarChatName.Text = I18n.Tr("需要你", "Needs You");
            RenderNeedsYouPanel(snap.NeedsYouSummary);
            InspectorDetailText.Text = I18n.Tr("正在查看「需要你」汇总。", "Viewing Needs You inbox.");
            return;
        }

        NeedsYouPanel.Visibility = Visibility.Collapsed;
        ChatContentHost.Visibility = Visibility.Visible;

        var selected = allEntries.FirstOrDefault(e => e.Id == _selectedTargetId);
        if (selected is not null)
        {
            EmptyChatPlaceholder.Visibility = Visibility.Collapsed;
            ChatView.Visibility = Visibility.Visible;
            TitleBarChatSep.Visibility = Visibility.Visible;
            TitleBarChatName.Visibility = Visibility.Visible;
            TitleBarChatName.Text = selected.Name;
            var isRoom = selected.Kind == TeamHome.EntryKind.Room;
            var kindText = isRoom
                ? I18n.Tr($"群聊（{selected.MembersList.Count} 位成员）", $"Group ({selected.MembersList.Count} members)")
                : (selected.Role ?? I18n.Tr("Bot 私聊", "Direct Bot"));
            InspectorDetailText.Text = $"{selected.Name}\n{I18n.Tr("类型：", "Type: ")}{kindText}\n{I18n.Tr("状态：", "Status: ")}{(selected.Working ? I18n.Tr("工作中", "Working") : I18n.Tr("空闲", "Idle"))}";
            InspectorActionsPanel.Visibility = Visibility.Visible;
            InspectorMainButton.Visibility = isRoom ? Visibility.Collapsed : Visibility.Visible;
            InspectorMainButton.Content = selected.IsMain ? I18n.Tr("取消 Main", "Unset Main") : I18n.Tr("设为 Main", "Set as Main");
            InspectorDuplicateButton.Visibility = isRoom ? Visibility.Collapsed : Visibility.Visible;
            InspectorBrowserButton.Visibility = isRoom ? Visibility.Collapsed : Visibility.Visible;
            SideChatView.Update(snap.StateRaw, isRoom ? null : selected.Id, isRoom ? null : (selected.SessionId ?? selected.Id));
            if (_openedChatTargetId != selected.Id)
            {
                _openedChatTargetId = selected.Id;
                _ = ChatView.OpenTargetAsync(selected, RoomChat.Roster(snap.StateRaw));
            }
        }
        else
        {
            ChatView.Visibility = Visibility.Collapsed;
            EmptyChatPlaceholder.Visibility = Visibility.Visible;
            TitleBarChatSep.Visibility = Visibility.Collapsed;
            TitleBarChatName.Visibility = Visibility.Collapsed;
            ConnectedTitleText.Text = AppIdentity.DisplayName;
            ConnectedSummaryText.Text = I18n.Tr(
                $"已连接（Bot {snap.BotCount} · 群 {snap.RoomCount} · rev {snap.StateRevision ?? "-"}）",
                $"Connected (Bots {snap.BotCount} · Groups {snap.RoomCount} · rev {snap.StateRevision ?? "-"})");
            ConnectedVersionText.Text = $"{I18n.Tr("版本", "Version")} {_appVersion}";
        }
    }

    /// <summary>首次见某主机时以当前各条目 lastAt 打底，避免初装满屏未读（经典界面与像素办公室共用同一份已读状态）。</summary>
    private void EnsureReadStateSeeded(WindowsSessionSnapshot snap)
    {
        var host = snap.CleanUrl is not null ? HarnessUrl.HostHeader(snap.CleanUrl) : null;
        var allEntries = snap.Team?.Sections.SelectMany(s => s.Entries).ToList() ?? [];
        if (host is null || allEntries.Count == 0 || _readState.Knows(host)) return;
        _readState = _readState.Seed(host, allEntries.Select(e => new KeyValuePair<string, long?>(e.Id, e.LastAt)));
        _readStateStore.Save(_readState);
    }

    /// <summary>把一个聊天目标记为本机已读（按 harness 主机隔离持久化）。</summary>
    private void MarkTargetRead(string targetId)
    {
        var snap = _controller.CurrentSnapshot;
        var host = snap.CleanUrl is not null ? HarnessUrl.HostHeader(snap.CleanUrl) : null;
        if (host is null || snap.Team is null) return;
        var entry = snap.Team.Sections.SelectMany(s => s.Entries).FirstOrDefault(e => e.Id == targetId);
        if (entry?.LastAt is not { } at || at <= 0) return;
        var updated = _readState.Mark(host, targetId, at);
        if (ReferenceEquals(updated, _readState)) return;
        _readState = updated;
        _readStateStore.Save(_readState);
    }

    /// <summary>像素办公室进入房间或 Bot：与 SelectChatTarget 同一段已读与持久化逻辑，但不驱动经典聊天页。</summary>
    private void MarkPixelTargetRead(string targetId)
    {
        _showingNeedsYou = false;
        _selectedTargetId = targetId;
        _controller.SetCurrentTarget(targetId);
        MarkTargetRead(targetId);
        if (_nativePrefs.LastChatId != targetId)
        {
            _nativePrefs = _nativePrefs with { LastChatId = targetId };
            _prefsStore.Save(_nativePrefs);
        }
    }

    /// <summary>像素聊天面板的「在经典界面中打开」：关掉像素办公室开关并回到经典界面打开这个聊天，连接不动。</summary>
    private void OpenTargetInClassic(string targetId)
    {
        // 让经典界面重新打开这个聊天：读最新的一页，并用共用的发送箱对账
        _openedChatTargetId = null;
        _suppressPrefsToggle = true;
        PixelOfficeToggle.IsOn = false;
        _suppressPrefsToggle = false;
        _nativePrefs = _nativePrefs with { PixelOfficeEnabled = false };
        _prefsStore.Save(_nativePrefs);
        SelectChatTarget(targetId);
        RenderSnapshot(_controller.CurrentSnapshot);
    }

    /// <summary>像素办公室正在显示（已连接、开关打开且不在设置页里）。</summary>
    private bool PixelShowing =>
        // 主窗口构造早期（控制器尚未赋值）也会走到这里：先判空
        _nativePrefs.PixelOfficeEnabled && !_showingSettings
        && _controller?.CurrentSnapshot.Screen == WindowsScreenKind.Connected;

    /// <summary>
    /// 像素办公室正在显示时把既有桌面命令交给它的等价入口并返回 true；否则返回 false 让经典界面照常处理。
    /// 设置、重新加载与快捷键一览沿用标题栏的同一入口，不在这里分流。
    /// </summary>
    private bool RouteToPixel(string commandId)
    {
        if (!PixelShowing) return false;
        switch (PixelCommandMap.EquivalentOf(commandId))
        {
            case PixelCommandEquivalent.SearchBox: PixelOffice.FocusSearch(); break;
            case PixelCommandEquivalent.VisibleListPrevious: PixelOffice.MoveInList(-1); break;
            case PixelCommandEquivalent.VisibleListNext: PixelOffice.MoveInList(1); break;
            case PixelCommandEquivalent.NeedsYouEntry: PixelOffice.ShowNeedsYou(); break;
            case PixelCommandEquivalent.OverviewRoomList: PixelOffice.ToggleRoomList(); break;
            case PixelCommandEquivalent.MemberList: PixelOffice.ToggleMemberList(); break;
            case PixelCommandEquivalent.NavigateBack: PixelOffice.Dismiss(); break;
            default: return false;
        }
        return true;
    }

    private static bool SystemAnimationsEnabled()
    {
        try { return new Windows.UI.ViewManagement.UISettings().AnimationsEnabled; }
        catch { return true; }
    }

    /// <summary>标题栏的详情面板按钮在像素办公室下的等价入口是成员列表面板（只在房间内部与私聊里有）。</summary>
    private void UpdateInspectorButton()
    {
        var pixel = PixelShowing;
        // 像素办公室的总览、楼层与「需要你」汇总里没有成员列表面板：按钮在那里不可用，免得按了没有可见变化
        ToggleInspectorButton.IsEnabled = !pixel || PixelOffice.MemberListApplies;
        ToggleInspectorButton.Content = pixel ? I18n.Tr("成员列表", "Members") : I18n.Tr("详情面板", "Inspector");
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(
            ToggleInspectorButton,
            pixel ? I18n.Tr("显示或隐藏成员列表 (Ctrl+I)", "Toggle member list (Ctrl+I)") : I18n.Tr("切换详情面板 (Ctrl+I)", "Toggle inspector (Ctrl+I)"));
        ToolTipService.SetToolTip(
            ToggleInspectorButton,
            pixel ? I18n.Tr("显示或隐藏成员列表（Ctrl+I / Esc 收起）", "Toggle the member list (Ctrl+I / Esc)") : I18n.Tr("显示或隐藏右侧详情面板（Ctrl+I / Esc 关闭）", "Toggle inspector panel (Ctrl+I / Esc)"));
    }

    private void OnPixelOfficeToggled(object sender, RoutedEventArgs e)
    {
        if (_suppressPrefsToggle) return;
        // 只改本机偏好并换主界面内容区：两套界面共用同一会话控制器，不触发任何连接方法
        _nativePrefs = _nativePrefs with { PixelOfficeEnabled = PixelOfficeToggle.IsOn };
        _prefsStore.Save(_nativePrefs);
        // 已连接时直接退出设置页，让切换立刻可见
        if (_controller.CurrentSnapshot.Screen == WindowsScreenKind.Connected) _showingSettings = false;
        RenderSnapshot(_controller.CurrentSnapshot);
    }

    private FrameworkElement BuildSidebarItem(TeamHome.Entry entry, bool isUnread, TeamPrefsRecord teamPrefs, bool dark)
    {
        var row = new Grid
        {
            Tag = entry.Id,
            Padding = new Thickness(4, 6, 4, 6),
            ColumnDefinitions =
            {
                new ColumnDefinition { Width = GridLength.Auto },
                new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) },
                new ColumnDefinition { Width = GridLength.Auto }
            },
            ColumnSpacing = 10
        };

        var avatar = AvatarBadgeHelper.Create(
            entry.Name,
            entry.Color,
            entry.Avatar,
            dark,
            28,
            _controller,
            DispatcherQueue);
        Grid.SetColumn(avatar, 0);
        row.Children.Add(avatar);

        var textStack = new StackPanel { Spacing = 1, VerticalAlignment = VerticalAlignment.Center };
        var titlePrefix = entry.IsMain ? "★ " : (entry.Pinned ? "📌 " : "");
        var statusSuffix = entry.Working ? I18n.Tr(" · 工作中", " · Working") : "";
        textStack.Children.Add(new TextBlock
        {
            Text = $"{titlePrefix}{entry.Name}{statusSuffix}",
            FontWeight = isUnread ? Microsoft.UI.Text.FontWeights.SemiBold : Microsoft.UI.Text.FontWeights.Normal,
            TextTrimming = TextTrimming.CharacterEllipsis
        });
        if (entry.Preview?.Text is { Length: > 0 } preview)
        {
            textStack.Children.Add(new TextBlock
            {
                Text = preview,
                FontSize = 11,
                Opacity = 0.72,
                TextTrimming = TextTrimming.CharacterEllipsis
            });
        }
        Grid.SetColumn(textStack, 1);
        row.Children.Add(textStack);

        if (isUnread)
        {
            var unreadDot = new Ellipse
            {
                Width = 8,
                Height = 8,
                VerticalAlignment = VerticalAlignment.Center,
                Fill = ThemeColorHelper.UnreadBadgeBrush(teamPrefs, dark)
            };
            Grid.SetColumn(unreadDot, 2);
            row.Children.Add(unreadDot);
        }

        row.ContextFlyout = BuildSidebarContextFlyout(entry);
        return row;
    }

    /// <summary>offline-search：一条消息命中行——所属聊天名 + 匹配片段，点它进入对应聊天（Tag 即条目 id）。</summary>
    private FrameworkElement BuildSidebarMessageItem(MessageIndex.Hit hit, int ordinal)
    {
        var row = new Grid
        {
            Tag = hit.EntryId,
            Padding = new Thickness(4, 6, 4, 6),
            ColumnDefinitions =
            {
                new ColumnDefinition { Width = GridLength.Auto },
                new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) }
            },
            ColumnSpacing = 10
        };
        var icon = new FontIcon
        {
            Glyph = "\uE8BD",
            FontSize = 14,
            Foreground = ThemeColorHelper.ThemeBrush("TextFillColorSecondaryBrush"),
            VerticalAlignment = VerticalAlignment.Center
        };
        Grid.SetColumn(icon, 0);
        row.Children.Add(icon);
        var textStack = new StackPanel { Spacing = 1, VerticalAlignment = VerticalAlignment.Center };
        textStack.Children.Add(new TextBlock
        {
            Text = hit.ChatName,
            FontWeight = Microsoft.UI.Text.FontWeights.SemiBold,
            TextTrimming = TextTrimming.CharacterEllipsis
        });
        textStack.Children.Add(new TextBlock
        {
            Text = hit.Snippet,
            FontSize = 11,
            Opacity = 0.72,
            TextTrimming = TextTrimming.CharacterEllipsis
        });
        Grid.SetColumn(textStack, 1);
        row.Children.Add(textStack);
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(row, $"SidebarMessageItem_{hit.EntryId}_{ordinal}");
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(row, $"{hit.ChatName} {hit.Snippet}");
        return row;
    }

    private MenuFlyout BuildSidebarContextFlyout(TeamHome.Entry entry)
    {
        var flyout = new MenuFlyout();
        var isRoom = entry.Kind == TeamHome.EntryKind.Room;
        var targetId = entry.Id;

        var openItem = new MenuFlyoutItem { Text = I18n.Tr("打开聊天", "Open chat"), Icon = new SymbolIcon(Symbol.Message) };
        openItem.Click += (_, _) => SelectChatTarget(targetId);
        flyout.Items.Add(openItem);

        var editItem = new MenuFlyoutItem { Text = I18n.Tr("编辑设置", "Edit settings"), Icon = new SymbolIcon(Symbol.Edit) };
        editItem.Click += (_, _) => { SelectChatTarget(targetId); OnEditSelectedTargetClick(this, new RoutedEventArgs()); };
        flyout.Items.Add(editItem);

        if (!isRoom)
        {
            var mainItem = new MenuFlyoutItem
            {
                Text = entry.IsMain ? I18n.Tr("取消 Main", "Unset Main") : I18n.Tr("设为 Main", "Set as Main"),
                Icon = new SymbolIcon(Symbol.OutlineStar)
            };
            mainItem.Click += (_, _) => { SelectChatTarget(targetId); OnToggleMainBotClick(this, new RoutedEventArgs()); };
            flyout.Items.Add(mainItem);

            var dupItem = new MenuFlyoutItem { Text = I18n.Tr("复制 Bot", "Duplicate Bot"), Icon = new SymbolIcon(Symbol.Copy) };
            dupItem.Click += (_, _) => { SelectChatTarget(targetId); OnDuplicateBotClick(this, new RoutedEventArgs()); };
            flyout.Items.Add(dupItem);
        }

        var pinItem = new MenuFlyoutItem
        {
            Text = entry.Pinned ? I18n.Tr("取消置顶", "Unpin") : I18n.Tr("置顶", "Pin"),
            Icon = new SymbolIcon(Symbol.Pin)
        };
        var pinKind = isRoom ? "rooms" : "bots";
        var nextPinned = !entry.Pinned;
        pinItem.Click += async (_, _) =>
        {
            var patchObj = DshJson.Parse($"{{\"pinned\":{(nextPinned ? "true" : "false")}}}")?.AsObject;
            if (patchObj is null) return;
            await _optimistic.RunOptimisticAsync(
                $"pin:{targetId}",
                new ManageWrites.Effect.Fields(pinKind, targetId, patchObj),
                "set-flags",
                $"{{\"id\":{JsonString.Of(targetId)},\"pinned\":{(nextPinned ? "true" : "false")}}}");
        };
        flyout.Items.Add(pinItem);

        flyout.Items.Add(new MenuFlyoutSeparator());
        var delItem = new MenuFlyoutItem { Text = I18n.Tr("删除", "Delete"), Icon = new SymbolIcon(Symbol.Delete) };
        delItem.Click += (_, _) => { SelectChatTarget(targetId); OnDeleteSelectedTargetClick(this, new RoutedEventArgs()); };
        flyout.Items.Add(delItem);

        return flyout;
    }

    private void RenderNeedsYouPanel(NeedsYou.Summary? summary)
    {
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
            Style = (Style)Application.Current.Resources["TitleLargeTextBlockStyle"]
        });

        foreach (var sec in summary.Sections)
        {
            NeedsYouList.Children.Add(new TextBlock
            {
                Text = $"{sec.Category}（{sec.Entries.Count}）",
                Style = (Style)Application.Current.Resources["SubtitleTextBlockStyle"]
            });
            foreach (var item in sec.Entries)
            {
                var targetId = item.TargetId;
                var btn = new Button
                {
                    HorizontalAlignment = HorizontalAlignment.Stretch,
                    HorizontalContentAlignment = HorizontalAlignment.Left,
                    Content = $"{item.TargetName} · {item.Summary}"
                };
                btn.Click += (_, _) => SelectChatTarget(targetId);
                NeedsYouList.Children.Add(btn);
            }
        }
    }

    private void ApplyCurrentTeamAppearance()
    {
        ThemeColorHelper.ApplyTeamAppearance(RootGrid, RootGrid, _teamPrefs);
        // motion=quiet 关闭非必要动画过渡
        var quiet = _teamPrefs.IsQuietMotion;
        NoticeBannerBar.Transitions = quiet ? null : new Microsoft.UI.Xaml.Media.Animation.TransitionCollection();
        VersionBannerBar.Transitions = quiet ? null : new Microsoft.UI.Xaml.Media.Animation.TransitionCollection();
        // Windows 10 无 Mica 时回退到主题纯色底，避免半透明空背景
        if (!MicaController.IsSupported() && !ThemeColorHelper.IsHighContrast() && RootGrid.Background is null)
        {
            var pal = DesignTokens.ResolvePalette(_teamPrefs, ThemeColorHelper.IsDark(RootGrid));
            RootGrid.Background = new SolidColorBrush(ThemeColorHelper.FromHex(pal.Bg));
        }
    }

    private void OnHighContrastChanged(Windows.UI.ViewManagement.AccessibilitySettings sender, object args)
    {
        DispatcherQueue.TryEnqueue(() =>
        {
            if (_closed) return;
            ApplyCurrentTeamAppearance();
            if (_controller is not null) RenderSnapshot(_controller.CurrentSnapshot);
        });
    }

    private void OnRootActualThemeChanged(FrameworkElement sender, object args)
    {
        if (_closed) return;
        ApplyCurrentTeamAppearance();
    }

    private void RegisterWindowAccelerators()
    {
        void AddAccel(VirtualKey key, VirtualKeyModifiers mod, Windows.Foundation.TypedEventHandler<KeyboardAccelerator, KeyboardAcceleratorInvokedEventArgs> handler)
        {
            var accel = new KeyboardAccelerator { Key = key, Modifiers = mod };
            accel.Invoked += handler;
            RootGrid.KeyboardAccelerators.Add(accel);
        }

        AddAccel(CommaKey, VirtualKeyModifiers.Control, OnSettingsAcceleratorInvoked);
        AddAccel(VirtualKey.B, VirtualKeyModifiers.Control, (_, args) =>
        {
            if (_controller.CurrentSnapshot.Screen != WindowsScreenKind.Connected || _showingSettings) return;
            args.Handled = true;
            if (RouteToPixel("toggle-sidebar")) return;
            ConnectedShell.IsPaneOpen = !ConnectedShell.IsPaneOpen;
        });
        AddAccel(VirtualKey.I, VirtualKeyModifiers.Control, (_, args) =>
        {
            if (_controller.CurrentSnapshot.Screen != WindowsScreenKind.Connected || _showingSettings) return;
            args.Handled = true;
            if (RouteToPixel("toggle-inspector")) return;
            SetInspectorOpen(!_inspectorOpen);
        });
        AddAccel(VirtualKey.Number1, VirtualKeyModifiers.Control, (_, args) =>
        {
            if (_controller.CurrentSnapshot.Screen != WindowsScreenKind.Connected || _showingSettings) return;
            args.Handled = true;
            if (RouteToPixel("needs-you")) return;
            _showingNeedsYou = true;
            RenderTeamSidebarAndContent(_controller.CurrentSnapshot);
        });
        AddAccel(VirtualKey.Up, VirtualKeyModifiers.Control, (_, args) =>
        {
            if (_controller.CurrentSnapshot.Screen != WindowsScreenKind.Connected || _showingSettings) return;
            args.Handled = true;
            if (RouteToPixel("prev-chat")) return;
            SelectRelativeChat(-1);
        });
        AddAccel(VirtualKey.Down, VirtualKeyModifiers.Control, (_, args) =>
        {
            if (_controller.CurrentSnapshot.Screen != WindowsScreenKind.Connected || _showingSettings) return;
            args.Handled = true;
            if (RouteToPixel("next-chat")) return;
            SelectRelativeChat(1);
        });
        AddAccel(VirtualKey.N, VirtualKeyModifiers.Control, (_, args) =>
        {
            // 像素办公室：new-part 交给聊天面板（只在 Bot 私聊里有去处）；没有去处时不落到经典聊天页
            if (PixelShowing)
            {
                args.Handled = PixelOffice.TriggerNewPart();
                return;
            }
            if (_controller.CurrentSnapshot.Screen != WindowsScreenKind.Connected || _showingSettings || _showingNeedsYou) return;
            args.Handled = true;
            ChatView.TriggerNewPart();
        });
        AddAccel(VirtualKey.L, VirtualKeyModifiers.Control, (_, args) =>
        {
            // 像素办公室：focus-composer 交给当前聊天面板的输入框
            if (PixelShowing)
            {
                args.Handled = PixelOffice.FocusComposer();
                return;
            }
            if (_controller.CurrentSnapshot.Screen != WindowsScreenKind.Connected || _showingSettings || _showingNeedsYou) return;
            args.Handled = true;
            ChatView.FocusComposer();
        });
        AddAccel(VirtualKey.S, VirtualKeyModifiers.Control | VirtualKeyModifiers.Shift, (s, args) =>
        {
            if (PixelShowing) return;
            if (_controller.CurrentSnapshot.Screen != WindowsScreenKind.Connected || _showingSettings) return;
            args.Handled = true;
            SetInspectorOpen(true);
            _ = SideChatView.FocusAndOptionalAskAsync(null);
        });
        // Ctrl+/ (VK_OEM_2 = 191) 打开快捷键一览
        AddAccel((VirtualKey)191, VirtualKeyModifiers.Control, (_, args) =>
        {
            args.Handled = true;
            OnShowShortcutsClick(this, new RoutedEventArgs());
        });
    }

    private void SelectRelativeChat(int delta)
    {
        var entries = _controller.CurrentSnapshot.Team?.Sections.SelectMany(s => s.Entries).ToList();
        if (entries is null || entries.Count == 0) return;
        var idx = entries.FindIndex(e => e.Id == _selectedTargetId);
        var next = idx < 0 ? 0 : (idx + delta + entries.Count) % entries.Count;
        SelectChatTarget(entries[next].Id);
    }

    private async void OnShowShortcutsClick(object sender, RoutedEventArgs e)
    {
        if (_closed || Content?.XamlRoot is null) return;
        var dlg = new ContentDialog
        {
            Title = I18n.Tr("键盘快捷键", "Keyboard Shortcuts"),
            Content = new ScrollViewer
            {
                MaxHeight = 420,
                Content = new TextBlock
                {
                    // 像素办公室下列出每条既有命令在像素侧的等价入口
                    Text = PixelShowing ? PixelCommandMap.FormatHelpText() : WindowsCommands.FormatHelpText(),
                    FontFamily = new FontFamily("Cascadia Mono, Consolas, Courier New"),
                    FontSize = 13,
                    IsTextSelectionEnabled = true,
                    TextWrapping = TextWrapping.Wrap
                }
            },
            CloseButtonText = I18n.Tr("关闭", "Close"),
            XamlRoot = Content.XamlRoot
        };
        await dlg.ShowWithDefaultsAsync();
    }

    private void OnReloadAcceleratorInvoked(KeyboardAccelerator sender, KeyboardAcceleratorInvokedEventArgs args)
    {
        args.Handled = true;
        if (!string.IsNullOrEmpty(_controller.CurrentSnapshot.CleanUrl) && !_controller.CurrentSnapshot.IsSubmitting)
        {
            _showingSettings = false;
            _controller.ClearFormError();
            _controller.Retry();
        }
    }

    private void OnSettingsAcceleratorInvoked(KeyboardAccelerator sender, KeyboardAcceleratorInvokedEventArgs args)
    {
        args.Handled = true;
        if (_controller.CurrentSnapshot.Screen != WindowsScreenKind.Setup && !_controller.CurrentSnapshot.IsSubmitting)
        {
            OpenSettingsView();
        }
    }

    private void OnEscapeAcceleratorInvoked(KeyboardAccelerator sender, KeyboardAcceleratorInvokedEventArgs args)
    {
        if (_showingSettings)
        {
            args.Handled = true;
            CloseSettingsView();
        }
        else if (PixelShowing)
        {
            // 像素办公室：逐级返回（「需要你」→ 成员列表 → 房间回楼层 → 楼层回总览）
            args.Handled = PixelOffice.Dismiss();
        }
        else if (_inspectorOpen)
        {
            args.Handled = true;
            SetInspectorOpen(false);
        }
    }

    private async void OnShowAboutClick(object sender, RoutedEventArgs e)
    {
        if (_aboutDialogOpen || _closed || Content?.XamlRoot is null) return;
        _aboutDialogOpen = true;
        try
        {
            var dialog = new ContentDialog
            {
                Title = $"关于 {AppIdentity.DisplayName}",
                Content = $"{AppIdentity.DisplayName}\n版本：{_appVersion}\n{AppIdentity.Copyright}\n{AppIdentity.ApplicationId}",
                CloseButtonText = "关闭",
                XamlRoot = Content.XamlRoot
            };
            await dialog.ShowWithDefaultsAsync();
        }
        finally
        {
            _aboutDialogOpen = false;
        }
    }

    private void UpdateSetupFormState(WindowsSessionSnapshot snap)
    {
        var trimmed = SetupUrlBox.Text.Trim();
        if (trimmed.Length == 0)
        {
            SetupSubmitButton.IsEnabled = false;
            ShowText(SetupErrorText, snap.FormError);
            return;
        }
        var err = HarnessUrl.GetErrorCategory(trimmed);
        SetupSubmitButton.IsEnabled = err is null && !snap.IsSubmitting;
        ShowText(SetupErrorText, err is not null ? ConnectionCopy.UrlErrorText(err.Value) : snap.FormError);
    }

    private void UpdateSettingsFormState(WindowsSessionSnapshot snap)
    {
        var trimmed = SettingsUrlBox.Text.Trim();
        if (trimmed.Length == 0)
        {
            SettingsSaveButton.IsEnabled = false;
            ShowText(SettingsErrorText, _settingsSaveError);
            return;
        }
        var err = HarnessUrl.GetErrorCategory(trimmed);
        SettingsSaveButton.IsEnabled = err is null && !snap.IsSubmitting;
        ShowText(SettingsErrorText, err is not null ? ConnectionCopy.UrlErrorText(err.Value) : _settingsSaveError);
    }

    private void UpdateReauthFormState(WindowsSessionSnapshot snap)
    {
        var trimmed = ReauthUrlBox.Text.Trim();
        if (trimmed.Length == 0)
        {
            ReauthSubmitButton.IsEnabled = false;
            ShowText(ReauthErrorText, snap.FormError);
            return;
        }
        var err = HarnessUrl.GetErrorCategory(trimmed);
        ReauthSubmitButton.IsEnabled = err is null && !snap.IsSubmitting;
        ShowText(ReauthErrorText, err is not null ? ConnectionCopy.UrlErrorText(err.Value) : snap.FormError);
    }

    private static void ShowText(TextBlock target, string? message)
    {
        if (string.IsNullOrWhiteSpace(message))
        {
            target.Text = "";
            target.Visibility = Visibility.Collapsed;
        }
        else
        {
            target.Text = message;
            target.Visibility = Visibility.Visible;
        }
    }

    private void OnSetupUrlChanged(object sender, TextChangedEventArgs e)
    {
        _controller.ClearFormError();
        UpdateSetupFormState(_controller.CurrentSnapshot);
    }

    private void OnSettingsUrlChanged(object sender, TextChangedEventArgs e)
    {
        _settingsSaveError = null;
        ShowText(SettingsFeedbackText, null);
        UpdateSettingsFormState(_controller.CurrentSnapshot);
    }

    private void OnReauthUrlChanged(object sender, TextChangedEventArgs e)
    {
        _controller.ClearFormError();
        UpdateReauthFormState(_controller.CurrentSnapshot);
    }

    private async void OnSetupSubmitClick(object sender, RoutedEventArgs e)
    {
        var raw = SetupUrlBox.Text;
        try
        {
            await _controller.SubmitUrlAsync(raw, _windowCts.Token);
        }
        catch (OperationCanceledException)
        {
            return;
        }
        if (_closed) return;
        if (_controller.CurrentSnapshot.FormError is null)
        {
            SetupUrlBox.Text = "";
        }
    }

    private async void OnSettingsSaveClick(object sender, RoutedEventArgs e)
    {
        _settingsSaveError = null;
        ShowText(SettingsErrorText, null);
        ShowText(SettingsFeedbackText, null);
        SettingsSaveButton.IsEnabled = false;
        SettingsSaveOutcome outcome;
        try
        {
            outcome = await _controller.SaveSettingsUrlAsync(SettingsUrlBox.Text, _windowCts.Token);
        }
        catch (OperationCanceledException)
        {
            return;
        }
        if (_closed) return;

        switch (outcome)
        {
            case SettingsSaveOutcome.Unchanged:
                ShowText(SettingsFeedbackText, "地址未改动，已保持当前在线连接。");
                UpdateSettingsFormState(_controller.CurrentSnapshot);
                break;
            case SettingsSaveOutcome.Saved:
                _showingSettings = false;
                RenderSnapshot(_controller.CurrentSnapshot);
                break;
            case SettingsSaveOutcome.Failed fail:
                _settingsSaveError = fail.Message;
                UpdateSettingsFormState(_controller.CurrentSnapshot);
                break;
        }
    }

    private async void OnReauthSubmitClick(object sender, RoutedEventArgs e)
    {
        var raw = ReauthUrlBox.Text;
        try
        {
            await _controller.SubmitUrlAsync(raw, _windowCts.Token);
        }
        catch (OperationCanceledException)
        {
            return;
        }
        if (_closed) return;
        if (_controller.CurrentSnapshot.FormError is null)
        {
            ReauthUrlBox.Text = "";
        }
    }

    private void OnReloadClick(object sender, RoutedEventArgs e)
    {
        _showingSettings = false;
        _controller.ClearFormError();
        _controller.Retry();
    }

    private void OnOpenSettingsClick(object sender, RoutedEventArgs e) => OpenSettingsView();
    private void OnCloseSettingsClick(object sender, RoutedEventArgs e) => CloseSettingsView();

    private void OpenSettingsView()
    {
        _showingSettings = true;
        _settingsSaveError = null;
        ShowText(SettingsErrorText, null);
        ShowText(SettingsFeedbackText, null);
        SettingsUrlBox.Text = _controller.CurrentSnapshot.CleanUrl ?? "";
        RefreshDiagnosticsSettingsUi();
        RefreshOfflineCacheSettingsUi();
        RenderSnapshot(_controller.CurrentSnapshot);
    }

    private void CloseSettingsView()
    {
        _showingSettings = false;
        _settingsSaveError = null;
        ShowText(SettingsErrorText, null);
        ShowText(SettingsFeedbackText, null);
        RenderSnapshot(_controller.CurrentSnapshot);
    }

    private void RefreshDiagnosticsSettingsUi()
    {
        var loaded = _diagEndpointStore.Load();
        if (loaded.Status == DiagnosticsEndpointStatus.Ok && loaded.Endpoint is not null)
        {
            DiagStatusText.Text = $"已开启上报：{loaded.Endpoint}";
            DiagEndpointBox.Text = loaded.Endpoint;
            DiagClearButton.IsEnabled = true;
        }
        else
        {
            DiagStatusText.Text = "当前状态：未配置（已关闭）";
            DiagEndpointBox.Text = "";
            DiagClearButton.IsEnabled = false;
        }
        ShowText(DiagErrorText, null);
        ShowText(DiagFeedbackText, null);
        UpdateDiagFormState();
    }

    private void UpdateDiagFormState()
    {
        var trimmed = DiagEndpointBox.Text.Trim();
        if (trimmed.Length == 0)
        {
            DiagSaveButton.IsEnabled = false;
            ShowText(DiagErrorText, null);
            return;
        }
        var valid = DiagnosticsEndpointConfig.Validate(trimmed);
        DiagSaveButton.IsEnabled = valid is not null;
        ShowText(DiagErrorText, valid is null ? "仅支持合法的 https:// 地址（不含查询参数与凭据）。" : null);
    }

    private void OnDiagEndpointChanged(object sender, TextChangedEventArgs e)
    {
        ShowText(DiagFeedbackText, null);
        UpdateDiagFormState();
    }

    private void OnDiagSaveClick(object sender, RoutedEventArgs e)
    {
        try
        {
            var saved = _diagEndpointStore.Save(DiagEndpointBox.Text);
            DiagStatusText.Text = $"已开启上报：{saved}";
            DiagEndpointBox.Text = saved;
            DiagClearButton.IsEnabled = true;
            ShowText(DiagErrorText, null);
            ShowText(DiagFeedbackText, "已保存诊断上报端点。");
            _ = Task.Run(() => _diagRuntime.FlushAsync(_windowCts.Token));
        }
        catch
        {
            ShowText(DiagErrorText, "保存失败：请确认输入为合法的 https:// 地址。");
        }
    }

    private void OnDiagClearClick(object sender, RoutedEventArgs e)
    {
        _diagEndpointStore.Clear();
        _diagQueue.Clear();
        DiagStatusText.Text = "当前状态：未配置（已关闭）";
        DiagEndpointBox.Text = "";
        DiagClearButton.IsEnabled = false;
        ShowText(DiagErrorText, null);
        ShowText(DiagFeedbackText, "已清除诊断配置与本地待发队列。");
        UpdateDiagFormState();
    }

    // ---- 离线缓存管理（offline-cache-manage：设置页占用显示与清除）----

    /// <summary>设置页「离线缓存」卡的占用文字：库文件大小在后台线程读，回来刷新（打开设置页与清除后各刷新一次）。</summary>
    private void RefreshOfflineCacheSettingsUi()
    {
        if (_closed) return;
        var controller = _controller;
        _ = Task.Run(() =>
        {
            var bytes = controller.OfflineCacheUsage();
            DispatcherQueue.TryEnqueue(() =>
            {
                if (_closed) return;
                OfflineCacheUsageText.Text = I18n.Tr(
                    $"当前占用：{FormatBytes(bytes)}",
                    $"Current usage: {FormatBytes(bytes)}");
            });
        });
    }

    private static string FormatBytes(long bytes)
    {
        if (bytes <= 0) return "0 B";
        if (bytes < 1024) return $"{bytes} B";
        if (bytes < 1024L * 1024) return $"{bytes / 1024.0:0.#} KB";
        if (bytes < 1024L * 1024 * 1024) return $"{bytes / (1024.0 * 1024):0.#} MB";
        return $"{bytes / (1024.0 * 1024 * 1024):0.##} GB";
    }

    private async void OnOfflineCacheClearClick(object sender, RoutedEventArgs e)
    {
        if (_closed || Content?.XamlRoot is null) return;
        // 破坏性操作先确认：默认按钮是取消；说明离线查看中清除后要重新联网才能再看
        var dialog = new ContentDialog
        {
            Title = I18n.Tr("清除离线缓存", "Clear offline cache"),
            Content = I18n.Tr(
                "将删除全部源的离线内容（聊天页、团队列表、图片与附件、消息索引）。地址、偏好与排队消息不受影响。离线查看中清除后需要重新联网才能再看。",
                "This deletes offline content of all sources (chat pages, team list, images and attachments, message index). The address, preferences and queued messages are untouched. If you are offline-viewing, you must reconnect to see content again."),
            PrimaryButtonText = I18n.Tr("清除缓存", "Clear cache"),
            CloseButtonText = I18n.Tr("取消", "Cancel"),
            DefaultButton = ContentDialogButton.Close,
            XamlRoot = Content.XamlRoot
        };
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(dialog, "OfflineCacheClearDialog");
        if (await dialog.ShowWithDefaultsAsync() != ContentDialogResult.Primary) return;
        // 清库（含 VACUUM）在后台线程做；在线时清除后屏幕上的内容不变，占用文字随之刷新
        await Task.Run(() => _controller.ClearOfflineCache());
        // 内存里的聊天页缓存与滚动位置记忆一并作废（不重画当前内容）
        ChatView.InvalidateChatMemory();
        PixelOffice.InvalidateChatMemory();
        RefreshOfflineCacheSettingsUi();
    }

    private void OnVersionBannerClosed(InfoBar sender, object args) =>
        _controller.DismissVersionBanner();

    private void RefreshUpdateSettingsUi()
    {
        var saved = _nativePrefs.UpdateSourceUrl ?? "";
        UpdateSourceBox.Text = saved;
        UpdateClearButton.IsEnabled = !string.IsNullOrEmpty(saved) && !_updateBusy;
        UpdateCheckButton.IsEnabled = WindowsUpdate.SourceValid(saved) && !_updateBusy;
        UpdateInstallButton.Visibility = _availableUpdate is not null ? Visibility.Visible : Visibility.Collapsed;
        UpdateInstallButton.IsEnabled = _availableUpdate is not null && !_updateBusy;
        UpdateUpdateSourceFormState();
    }

    private void UpdateUpdateSourceFormState()
    {
        var trimmed = UpdateSourceBox.Text.Trim();
        if (trimmed.Length == 0)
        {
            UpdateSaveButton.IsEnabled = false;
            UpdateCheckButton.IsEnabled = false;
            ShowText(UpdateErrorText, null);
            return;
        }
        var valid = WindowsUpdate.SourceValid(trimmed);
        UpdateSaveButton.IsEnabled = valid && !_updateBusy;
        UpdateCheckButton.IsEnabled = valid && !_updateBusy;
        ShowText(UpdateErrorText, valid ? null : "更新源仅支持 https:// 开头的完整地址（不含凭据与查询参数）。");
    }

    private void OnUpdateSourceChanged(object sender, TextChangedEventArgs e)
    {
        if (_updateBusy) return;
        _availableUpdate = null;
        UpdateInstallButton.Visibility = Visibility.Collapsed;
        ShowText(UpdateStatusText, null);
        UpdateUpdateSourceFormState();
    }

    private void OnUpdateSaveSourceClick(object sender, RoutedEventArgs e)
    {
        var trimmed = UpdateSourceBox.Text.Trim();
        if (!WindowsUpdate.SourceValid(trimmed))
        {
            ShowText(UpdateErrorText, "更新源仅支持 https:// 开头的完整地址（不含凭据与查询参数）。");
            return;
        }
        _nativePrefs = _nativePrefs with { UpdateSourceUrl = trimmed };
        _prefsStore.Save(_nativePrefs);
        UpdateClearButton.IsEnabled = true;
        UpdateCheckButton.IsEnabled = true;
        ShowText(UpdateErrorText, null);
        ShowText(UpdateStatusText, $"已保存更新源：{trimmed}");
    }

    private void OnUpdateClearSourceClick(object sender, RoutedEventArgs e)
    {
        _availableUpdate = null;
        _nativePrefs = _nativePrefs with { UpdateSourceUrl = null };
        _prefsStore.Save(_nativePrefs);
        UpdateSourceBox.Text = "";
        UpdateClearButton.IsEnabled = false;
        UpdateCheckButton.IsEnabled = false;
        UpdateInstallButton.Visibility = Visibility.Collapsed;
        UpdateProgressBar.Visibility = Visibility.Collapsed;
        ShowText(UpdateErrorText, null);
        ShowText(UpdateStatusText, "已清除更新源配置。");
    }

    private async void OnUpdateCheckClick(object sender, RoutedEventArgs e)
    {
        if (_updateBusy) return;
        var source = UpdateSourceBox.Text.Trim();
        if (!WindowsUpdate.SourceValid(source))
        {
            ShowText(UpdateErrorText, "更新源仅支持 https:// 开头的完整地址（不含凭据与查询参数）。");
            return;
        }

        // 检查时同步保存合法源，减少误操作
        if (!string.Equals(_nativePrefs.UpdateSourceUrl, source, StringComparison.Ordinal))
        {
            _nativePrefs = _nativePrefs with { UpdateSourceUrl = source };
            _prefsStore.Save(_nativePrefs);
        }

        SetUpdateBusy(true);
        _availableUpdate = null;
        UpdateInstallButton.Visibility = Visibility.Collapsed;
        UpdateProgressBar.Visibility = Visibility.Collapsed;
        ShowText(UpdateErrorText, null);
        ShowText(UpdateStatusText, "正在检查更新…");

        try
        {
            var result = await _selfUpdater.CheckAsync(source, _appVersion, _windowCts.Token);
            if (_closed) return;
            _availableUpdate = result.HasUpdate ? result.Manifest : null;
            ShowText(UpdateStatusText, result.Message);
            UpdateInstallButton.Visibility = _availableUpdate is not null ? Visibility.Visible : Visibility.Collapsed;
        }
        catch (OperationCanceledException)
        {
            return;
        }
        catch (Exception ex)
        {
            if (_closed) return;
            ShowText(UpdateStatusText, null);
            ShowText(UpdateErrorText, ex.Message);
        }
        finally
        {
            if (!_closed) SetUpdateBusy(false);
        }
    }

    private async void OnUpdateInstallClick(object sender, RoutedEventArgs e)
    {
        if (_updateBusy || _availableUpdate is null) return;
        var source = _nativePrefs.UpdateSourceUrl ?? UpdateSourceBox.Text.Trim();
        if (!WindowsUpdate.SourceValid(source))
        {
            ShowText(UpdateErrorText, "更新源仅支持 https:// 开头的完整地址。");
            return;
        }

        var manifest = _availableUpdate;
        SetUpdateBusy(true);
        ShowText(UpdateErrorText, null);
        UpdateProgressBar.Visibility = Visibility.Visible;
        UpdateProgressBar.IsIndeterminate = manifest.Size is null;
        UpdateProgressBar.Value = 0;
        ShowText(UpdateStatusText, $"正在下载 v{manifest.Version} 安装程序…");

        try
        {
            var progress = new Progress<(long Downloaded, long? Total)>(p =>
            {
                if (_closed) return;
                if (p.Total is { } total && total > 0)
                {
                    UpdateProgressBar.IsIndeterminate = false;
                    var pct = Math.Clamp(p.Downloaded * 100.0 / total, 0, 100);
                    UpdateProgressBar.Value = pct;
                    ShowText(UpdateStatusText, $"正在下载 v{manifest.Version}：{WindowsUpdate.FormatByteSize(p.Downloaded)} / {WindowsUpdate.FormatByteSize(total)}（{pct:F0}%）");
                }
                else
                {
                    UpdateProgressBar.IsIndeterminate = true;
                    ShowText(UpdateStatusText, $"正在下载 v{manifest.Version}：{WindowsUpdate.FormatByteSize(p.Downloaded)}");
                }
            });

            var installerPath = await _selfUpdater.DownloadAndVerifyAsync(source, manifest, progress, _windowCts.Token);
            if (_closed) return;

            ShowText(UpdateStatusText, "校验通过，正在退出并启动静默安装，完成后将自动重启…");
            WindowsSelfUpdater.LaunchSilentInstallAndRestart(installerPath);
            Close();
        }
        catch (OperationCanceledException)
        {
            return;
        }
        catch (Exception ex)
        {
            if (_closed) return;
            UpdateProgressBar.Visibility = Visibility.Collapsed;
            ShowText(UpdateStatusText, null);
            ShowText(UpdateErrorText, ex.Message);
        }
        finally
        {
            if (!_closed) SetUpdateBusy(false);
        }
    }

    private void SetUpdateBusy(bool busy)
    {
        _updateBusy = busy;
        UpdateSourceBox.IsEnabled = !busy;
        UpdateSaveButton.IsEnabled = !busy && WindowsUpdate.SourceValid(UpdateSourceBox.Text.Trim());
        UpdateClearButton.IsEnabled = !busy && !string.IsNullOrEmpty(_nativePrefs.UpdateSourceUrl);
        UpdateCheckButton.IsEnabled = !busy && WindowsUpdate.SourceValid(UpdateSourceBox.Text.Trim());
        UpdateInstallButton.IsEnabled = !busy && _availableUpdate is not null;
    }

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool ShowWindow(nint hWnd, int nCmdShow);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool SetForegroundWindow(nint hWnd);
}
