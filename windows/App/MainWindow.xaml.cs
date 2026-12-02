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

    private readonly string _appVersion;
    private readonly nint _hwnd;
    private readonly WindowsHttpTransport _probeTransport;
    private readonly WindowsHttpTransport _apiTransport;
    private readonly WindowsSseStream _sseStream;
    private readonly WindowsSessionController _controller;
    private readonly OptimisticWriteCoordinator _optimistic;
    private readonly SystemLifecycleMonitor _lifecycleMonitor;
    private readonly DiagnosticsEndpointStore _diagEndpointStore;
    private readonly DiagnosticsQueue _diagQueue;
    private readonly DiagnosticsRuntime _diagRuntime;
    private readonly WindowStateStore _windowStateStore;
    private readonly ReadStateStore _readStateStore;
    private readonly NativePrefsStore _prefsStore;
    private readonly WindowsSelfUpdater _selfUpdater = new();
    private readonly Microsoft.UI.Dispatching.DispatcherQueueTimer _noticeTimer;
    private readonly CancellationTokenSource _windowCts = new();

    private ReadState _readState;
    private NativePrefs _nativePrefs;
    private WindowsUpdate.Manifest? _availableUpdate;
    private bool _updateBusy;
    private bool _showingSettings;
    private bool _showingNeedsYou;
    private string? _selectedTargetId;
    private string _sidebarSearchQuery = "";
    private ulong _lastBannerId;
    private string? _activeBannerTarget;
    private string? _settingsSaveError;
    private bool _inspectorOpen;
    private bool _closed;
    private bool _aboutDialogOpen;
    private bool _suppressPrefsToggle;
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

        _hwnd = WindowNative.GetWindowHandle(this);
        var iconPath = System.IO.Path.Combine(AppContext.BaseDirectory, "Assets", "icon.ico");
        if (File.Exists(iconPath))
        {
            AppWindow.SetIcon(iconPath);
        }

        // Ctrl+, 快捷键（VK_OEM_COMMA）绑定到根容器
        var settingsAccel = new KeyboardAccelerator
        {
            Key = CommaKey,
            Modifiers = VirtualKeyModifiers.Control
        };
        settingsAccel.Invoked += OnSettingsAcceleratorInvoked;
        RootGrid.KeyboardAccelerators.Add(settingsAccel);

        RestoreWindowState();
        AppWindow.Changed += OnAppWindowChanged;

        AboutNameVersionText.Text = $"{AppIdentity.DisplayName}  v{_appVersion}";
        AboutCopyrightText.Text = $"{AppIdentity.Copyright} · {AppIdentity.ApplicationId}";

        var dataDir = WindowsPaths.NativeDataDirectory();
        var configStore = new HarnessConfigStore(dataDir);
        var cookieStore = new SessionCookieStore(dataDir, new DpapiCookieProtector());
        _readStateStore = new ReadStateStore(dataDir);
        _prefsStore = new NativePrefsStore(dataDir);
        _readState = _readStateStore.Load();
        _nativePrefs = _prefsStore.Load();
        _selectedTargetId = _nativePrefs.LastChatId;

        _suppressPrefsToggle = true;
        _suppressThemeLangEvents = false;
        NoticeBannerToggle.IsOn = _nativePrefs.NoticeBannerEnabled;
        SelectComboByTag(ThemeModeBox, _nativePrefs.ThemeMode);
        SelectComboByTag(LanguageModeBox, _nativePrefs.LanguageMode);
        _suppressPrefsToggle = false;
        ApplyLocalThemeAndLanguage();

        _noticeTimer = DispatcherQueue.CreateTimer();
        _noticeTimer.Interval = TimeSpan.FromSeconds(8);
        _noticeTimer.IsRepeating = false;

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
            onChatEvent: ev => DispatcherQueue.TryEnqueue(() => ChatView.OnChatFeedEvent(ev)),
            onChatReloadRequired: () => DispatcherQueue.TryEnqueue(() => _ = ChatView.RefreshCurrentChatAsync(RoomChat.Roster(_controller?.CurrentSnapshot.StateRaw))));
        _optimistic = new OptimisticWriteCoordinator(_controller);
        ChatView.BindController(_controller, _hwnd, _optimistic);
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
        _controller.SetCurrentTarget(_selectedTargetId);
        _noticeTimer.Tick += (_, _) =>
        {
            if (_lastBannerId > 0) _controller.DismissNotice(_lastBannerId);
            NoticeBannerBar.IsOpen = false;
        };

        _lifecycleMonitor = new SystemLifecycleMonitor(_hwnd, suspended => _controller.SetSuspended(suspended));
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
        if (!args.DidPositionChange && !args.DidSizeChange) return;
        if (sender.Presenter is OverlappedPresenter presenter && presenter.State != OverlappedPresenterState.Restored)
        {
            return;
        }
        var pos = sender.Position;
        var size = sender.Size;
        if (size.Width >= WindowsWindowState.MinWindowWidth && size.Height >= WindowsWindowState.MinWindowHeight)
        {
            _lastNormalBounds = new ScreenRect(pos.X, pos.Y, size.Width, size.Height);
        }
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
        _noticeTimer.Stop();
        try { SaveCurrentWindowState(); } catch { /* ignore save error on exit */ }
        _windowCts.Cancel();
        _controller.Stop();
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

        StatusLabel.Text = ConnectionCopy.StatusText(snap.Status);
        StatusDot.Fill = new SolidColorBrush(snap.Status switch
        {
            WindowsConnectionStatus.Online => Colors.LimeGreen,
            WindowsConnectionStatus.Connecting or WindowsConnectionStatus.Reconnecting => Colors.Goldenrod,
            WindowsConnectionStatus.AuthExpired or WindowsConnectionStatus.ForbiddenHost => Colors.OrangeRed,
            _ => Colors.Gray
        });
        CleanUrlHeader.Text = snap.CleanUrl ?? "";

        SettingsStatusText.Text = $"状态：{ConnectionCopy.StatusText(snap.Status)}（rev {snap.StateRevision ?? "-"}）";
        SettingsCurrentUrlText.Text = string.IsNullOrEmpty(snap.CleanUrl) ? "尚未配置地址" : $"当前地址：{snap.CleanUrl}";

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

        if (_showingSettings && snap.Screen != WindowsScreenKind.Setup)
        {
            ShowOnly(SettingsPanel);
            UpdateSettingsFormState(snap);
            return;
        }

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
                ShowOnly(ConnectedShell);
                RenderTeamSidebarAndContent(snap);
                break;

            case WindowsScreenKind.Error:
                ShowOnly(ErrorPanel);
                var errReason = snap.ErrorReason ?? ProbeFailureReason.Other;
                ErrorTitleText.Text = ConnectionCopy.ErrorTitle(errReason);
                ErrorUrlText.Text = snap.CleanUrl ?? "";
                ErrorHintText.Text = snap.ErrorHint ?? ConnectionCopy.ErrorHint(snap.CleanUrl ?? "");
                _ = Task.Run(() => _diagRuntime.RecordLoadErrorAsync(errReason, snap.CleanUrl, _windowCts.Token));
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

    private void ShowOnly(UIElement active)
    {
        SetupPanel.Visibility = active == SetupPanel ? Visibility.Visible : Visibility.Collapsed;
        SettingsPanel.Visibility = active == SettingsPanel ? Visibility.Visible : Visibility.Collapsed;
        ConnectingPanel.Visibility = active == ConnectingPanel ? Visibility.Visible : Visibility.Collapsed;
        ConnectedShell.Visibility = active == ConnectedShell ? Visibility.Visible : Visibility.Collapsed;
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
            _ => Lang.Zh
        };
        if (_controller is not null)
        {
            RenderSnapshot(_controller.CurrentSnapshot);
        }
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

    private void OnToggleInspectorClick(object sender, RoutedEventArgs e) => SetInspectorOpen(!_inspectorOpen);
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
        ConnectedShell.IsPaneOpen = true;
        SidebarSearchBox.Focus(FocusState.Programmatic);
        SidebarSearchBox.SelectAll();
    }

    private void OnSidebarSearchChanged(object sender, TextChangedEventArgs e)
    {
        _sidebarSearchQuery = SidebarSearchBox.Text;
        if (_controller.CurrentSnapshot.Screen == WindowsScreenKind.Connected)
        {
            RenderTeamSidebarAndContent(_controller.CurrentSnapshot);
        }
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
            SelectChatTarget(target);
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
        var host = snap.CleanUrl is not null ? HarnessUrl.HostHeader(snap.CleanUrl) : null;
        if (host is not null && snap.Team is not null)
        {
            var entry = snap.Team.Sections.SelectMany(s => s.Entries).FirstOrDefault(e => e.Id == targetId);
            if (entry?.LastAt is { } at && at > 0)
            {
                var updated = _readState.Mark(host, targetId, at);
                if (!ReferenceEquals(updated, _readState))
                {
                    _readState = updated;
                    _readStateStore.Save(_readState);
                }
            }
        }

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
        ChatView.UpdateStateRaw(snap.StateRaw);
        var allEntries = snap.Team?.Sections.SelectMany(s => s.Entries).ToList() ?? [];

        // 首次见某主机时以当前各条目 lastAt 打底，避免初装满屏未读
        if (host is not null && allEntries.Count > 0 && !_readState.Knows(host))
        {
            _readState = _readState.Seed(host, allEntries.Select(e => new KeyValuePair<string, long?>(e.Id, e.LastAt)));
            _readStateStore.Save(_readState);
        }

        // 若尚未选中或原选中条目已不存在，默认选中列表第一项（Main Bot 优先）
        if (allEntries.Count > 0 && (_selectedTargetId is null || !allEntries.Any(e => e.Id == _selectedTargetId)))
        {
            _selectedTargetId = allEntries[0].Id;
            _controller.SetCurrentTarget(_selectedTargetId);
        }

        ConnectedShell.MenuItems.Clear();

        // 顶部「需要你」入口（带待处理计数）
        var needsYouCount = snap.NeedsYouSummary?.TotalCount ?? 0;
        var needsYouItem = new NavigationViewItem
        {
            Tag = NeedsYouTag,
            Content = needsYouCount > 0 ? $"需要你 ({needsYouCount})" : "需要你",
            Icon = new SymbolIcon(Symbol.Important),
            IsSelected = _showingNeedsYou
        };
        if (needsYouCount > 0)
        {
            needsYouItem.InfoBadge = new InfoBadge { Value = needsYouCount };
        }
        ConnectedShell.MenuItems.Add(needsYouItem);

        if (snap.Team is { } rawTeam)
        {
            var filtered = TeamHome.Search(rawTeam, _sidebarSearchQuery);
            foreach (var sec in filtered.Sections)
            {
                if (sec.Id is not null || filtered.Sections.Count > 1)
                {
                    ConnectedShell.MenuItems.Add(new NavigationViewItemHeader { Content = sec.Name });
                }
                foreach (var entry in sec.Entries)
                {
                    var isOpen = !_showingNeedsYou && entry.Id == _selectedTargetId;
                    var isUnread = host is not null && _readState.IsUnread(host, entry.Id, entry.LastAt, isOpen);
                    var navItem = BuildSidebarItem(entry, isUnread, isOpen);
                    ConnectedShell.MenuItems.Add(navItem);
                }
            }
        }

        if (_showingNeedsYou)
        {
            NeedsYouPanel.Visibility = Visibility.Visible;
            ChatContentHost.Visibility = Visibility.Collapsed;
            RenderNeedsYouPanel(snap.NeedsYouSummary);
            InspectorDetailText.Text = "正在查看「需要你」汇总。";
            return;
        }

        NeedsYouPanel.Visibility = Visibility.Collapsed;
        ChatContentHost.Visibility = Visibility.Visible;

        var selected = allEntries.FirstOrDefault(e => e.Id == _selectedTargetId);
        if (selected is not null)
        {
            EmptyChatPlaceholder.Visibility = Visibility.Collapsed;
            ChatView.Visibility = Visibility.Visible;
            var isRoom = selected.Kind == TeamHome.EntryKind.Room;
            var kindText = isRoom ? $"群聊（{selected.MembersList.Count} 位成员）" : (selected.Role ?? "Bot 私聊");
            InspectorDetailText.Text = $"{selected.Name}\n类型：{kindText}\n状态：{(selected.Working ? "工作中" : "空闲")}";
            InspectorActionsPanel.Visibility = Visibility.Visible;
            InspectorMainButton.Visibility = isRoom ? Visibility.Collapsed : Visibility.Visible;
            InspectorMainButton.Content = selected.IsMain ? "取消 Main" : "设为 Main";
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
            ConnectedTitleText.Text = AppIdentity.DisplayName;
            ConnectedSummaryText.Text = $"已连接（Bot {snap.BotCount} · 群 {snap.RoomCount} · rev {snap.StateRevision ?? "-"}）";
            ConnectedVersionText.Text = $"版本 {_appVersion}";
        }
    }

    private static NavigationViewItem BuildSidebarItem(TeamHome.Entry entry, bool isUnread, bool isSelected)
    {
        var row = new Grid
        {
            ColumnDefinitions =
            {
                new ColumnDefinition { Width = GridLength.Auto },
                new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) },
                new ColumnDefinition { Width = GridLength.Auto }
            },
            ColumnSpacing = 8
        };

        var avatarDot = new Ellipse
        {
            Width = 10,
            Height = 10,
            VerticalAlignment = VerticalAlignment.Center,
            Fill = new SolidColorBrush(ColorFromName(entry.Color))
        };
        Grid.SetColumn(avatarDot, 0);
        row.Children.Add(avatarDot);

        var textStack = new StackPanel { Spacing = 1 };
        var titlePrefix = entry.IsMain ? "★ " : (entry.Pinned ? "📌 " : "");
        var statusSuffix = entry.Working ? " · 工作中" : "";
        textStack.Children.Add(new TextBlock
        {
            Text = $"{titlePrefix}{entry.Name}{statusSuffix}",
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
                Fill = new SolidColorBrush(Colors.DodgerBlue)
            };
            Grid.SetColumn(unreadDot, 2);
            row.Children.Add(unreadDot);
        }

        return new NavigationViewItem
        {
            Tag = entry.Id,
            Content = row,
            IsSelected = isSelected
        };
    }

    private void RenderNeedsYouPanel(NeedsYou.Summary? summary)
    {
        NeedsYouList.Children.Clear();
        NeedsYouList.Children.Add(new TextBlock
        {
            Text = summary is { TotalCount: > 0 } ? $"需要你（共 {summary.TotalCount} 项）" : "需要你（当前没有待处理项）",
            Style = (Style)Application.Current.Resources["TitleLargeTextBlockStyle"]
        });

        if (summary is null || summary.TotalCount == 0)
        {
            NeedsYouList.Children.Add(new TextBlock
            {
                Text = "所有审批、提问、卡片和请求均已处理完毕。",
                Opacity = 0.72
            });
            return;
        }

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

    private static Color ColorFromName(string? name) => (name?.ToLowerInvariant()) switch
    {
        "red" => Color.FromArgb(255, 255, 62, 81),
        "orange" => Color.FromArgb(255, 255, 107, 26),
        "yellow" => Color.FromArgb(255, 255, 176, 32),
        "green" => Color.FromArgb(255, 16, 185, 129),
        "cyan" => Color.FromArgb(255, 6, 182, 212),
        "blue" or "deepseek" => Color.FromArgb(255, 77, 107, 254),
        "violet" => Color.FromArgb(255, 139, 92, 246),
        "magenta" or "rose" => Color.FromArgb(255, 244, 63, 133),
        "brown" => Color.FromArgb(255, 154, 107, 68),
        "black" or "charcoal" => Color.FromArgb(255, 45, 45, 45),
        _ => Color.FromArgb(255, 138, 143, 152)
    };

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
            await dialog.ShowAsync();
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
