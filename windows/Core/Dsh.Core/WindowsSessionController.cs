namespace Dsh.Core;

public sealed record ChatFeedEvent(string? SessionId, string Event, string Data);

public sealed record NoticeBanner(ulong Id, string Text, string Target);

public abstract record SettingsSaveOutcome
{
    public sealed record Saved : SettingsSaveOutcome
    {
        public static readonly Saved Instance = new();
        private Saved() { }
    }

    public sealed record Unchanged : SettingsSaveOutcome
    {
        public static readonly Unchanged Instance = new();
        private Unchanged() { }
    }

    public sealed record Failed(string Message) : SettingsSaveOutcome;
}

public sealed record WindowsSessionSnapshot(
    WindowsScreenKind Screen = WindowsScreenKind.Setup,
    bool InvalidConfig = false,
    WindowsConnectionStatus Status = WindowsConnectionStatus.Disconnected,
    string? CleanUrl = null,
    ProbeFailureReason? ErrorReason = null,
    string? ErrorHint = null,
    (string DsBot, string Dsh)? VersionBanner = null,
    bool VersionBannerDismissed = false,
    Capabilities? Capabilities = null,
    string? StateRevision = null,
    string? LiveKey = null,
    int BotCount = 0,
    int RoomCount = 0,
    TeamHome.Team? Team = null,
    DshJsonObject? StateRaw = null,
    NeedsYou.Summary? NeedsYouSummary = null,
    bool EnterToSend = true,
    NoticeBanner? NoticeBanner = null,
    bool IsSubmitting = false,
    string? FormError = null,
    bool MigratedFromElectron = false,
    bool MigratedDiagnosticsEndpoint = false,
    // offline-viewing：harness 不可达期间正在显示缓存的内容（状态条为离线，顶部显示离线提示条）；false 且 Screen=Error 即不可达错误页
    bool OfflineViewing = false,
    // windows-offline-send-queue：当前源里还在排队（请求从未发出）的消息条数，离线提示条显示用
    int QueuedSends = 0);

/// <summary>
/// 纯 BCL Windows 会话与传输编排控制器（IHttpTransport/ISseStream/时钟/延迟均可注入并在跨平台回归）。
/// 严格遵循 DS-Bot 0.4.3 feed-rotation-resume-043 与教训 sse-afbe33：
/// - 重连携带合法 Last-Event-ID（控制字符不发）
/// - 退避只在新连接收到首帧后重置
/// - 每帧处理完成后在锁内校验当前代际再推进游标，旧连接迟到帧全部丢弃；EOF 不派发无空行半帧
/// - 存活 >= 1s 且收到 : rotate 或有 id 正常关流按轮换立即重连（不切重连状态、不累加退避）
/// - 仅在 hello.Resumed != true 时触发当前聊天页重拉
/// - 窗口最小化不断开；仅系统睡眠/会话锁定调用 SetSuspended(true) 断开并保留游标，恢复时按游标增量补齐
/// </summary>
public sealed class WindowsSessionController
{
    private enum LoopControl { ContinueLoop, StopLoop }
    private enum GateOutcomeKind { Ok, Unreachable, AuthExpired, ForbiddenHost }
    private readonly record struct GateOutcome(GateOutcomeKind Kind, ProbeFailureReason? Reason = null);

    private readonly HarnessConfigStore _configStore;
    private readonly SessionCookieStore _cookieStore;
    private readonly IHttpTransport _probeTransport;
    private readonly IHttpTransport _apiTransport;
    private readonly ISseStream _sseStream;
    private readonly IReadOnlyList<string> _electronConfigDirectories;
    private readonly Func<long> _clockMs;
    private readonly Func<long, CancellationToken, Task> _sleepMs;
    private readonly Func<bool> _noticesEnabled;
    private readonly Action<WindowsSessionSnapshot>? _onSnapshot;
    private readonly Action<ChatFeedEvent>? _onChatEvent;
    private readonly Action? _onChatReloadRequired;

    private readonly object _stateLock = new();
    private WindowsSessionSnapshot _snapshot = new(Capabilities: Capabilities.Legacy);
    private ulong _generation;
    private CancellationTokenSource? _activeCts;
    private bool _isSuspended;
    private bool _wasPausedWhileActive;

    private string? _localRevision;
    private string? _liveKey;
    private string? _resumeId;
    private DsbotModels.State? _lastState;
    private DsbotVersions.Remote? _lastRemoteVersion;
    private Capabilities _capabilities = Capabilities.Legacy;
    private int _backoffAttempt;
    private NoticeCursor _noticeCursor = new();
    private ulong _noticeId;
    private string? _currentTarget;
    private OriginScopedHttpTransport? _activeApiTransport;
    private string? _activeCleanUrl;
    private Func<DshJsonObject, DshJsonObject>? _stateDecorator;

    // offline-viewing / offline-auto-reconnect：本地缓存策略（可缺省）、不可达自动重连的退避计数、
    // 屏幕上团队内容所属的源、已为其清除过其它源缓存的源
    private readonly OfflineCache? _offlineCache;
    private int _offlineAttempt;
    private string? _contentOrigin;
    private string? _purgedForOrigin;

    // windows-offline-send-queue：离线发送队列（可缺省）、补发循环的在途标记、循环运行期间又要求补发的标记、被打断后的重试序号
    private readonly SendQueue? _sendQueue;
    private readonly Action? _onSendQueueChanged;
    private int _flushing;
    private int _flushRerun;
    private int _flushAttempt;

    public WindowsSessionController(
        HarnessConfigStore configStore,
        SessionCookieStore cookieStore,
        IHttpTransport probeTransport,
        IHttpTransport apiTransport,
        ISseStream sseStream,
        IReadOnlyList<string>? electronConfigDirectories = null,
        Func<long>? clockMs = null,
        Func<long, CancellationToken, Task>? sleepMs = null,
        Func<bool>? noticesEnabled = null,
        Action<WindowsSessionSnapshot>? onSnapshot = null,
        Action<ChatFeedEvent>? onChatEvent = null,
        Action? onChatReloadRequired = null,
        OfflineCache? offlineCache = null,
        SendQueue? sendQueue = null,
        Action? onSendQueueChanged = null)
    {
        _configStore = configStore;
        _cookieStore = cookieStore;
        _probeTransport = probeTransport;
        _apiTransport = apiTransport;
        _sseStream = sseStream;
        _electronConfigDirectories = electronConfigDirectories ?? [];
        _clockMs = clockMs ?? (() => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
        _sleepMs = sleepMs ?? ((ms, ct) => Task.Delay((int)Math.Clamp(ms, 0, int.MaxValue), ct));
        _noticesEnabled = noticesEnabled ?? (() => true);
        _onSnapshot = onSnapshot;
        _onChatEvent = onChatEvent;
        _onChatReloadRequired = onChatReloadRequired;
        _offlineCache = offlineCache;
        _sendQueue = sendQueue;
        _onSendQueueChanged = onSendQueueChanged;
        if (sendQueue is not null) sendQueue.Changed += OnSendQueueChanged;
    }

    public void SetCurrentTarget(string? target)
    {
        lock (_stateLock) _currentTarget = target;
    }

    public void DismissNotice(ulong id) =>
        UpdateSnapshot(s => s.NoticeBanner?.Id == id ? s with { NoticeBanner = null } : s);

    /// <summary>
    /// 在线时向 /api/bot 发起任意端点调用（聊天/媒体/管理/统计共用）。
    /// offline-viewing 与 offline-cache-manage：可缓存的读取（聊天页与媒体应答）成功后写入本地库——页面类
    /// 应答顺带抽取消息行写入消息索引；没有 HTTP 状态的网络失败回退到上次读到的应答；离线查看期间不再等网络，
    /// 直接查本地库。
    /// </summary>
    public async Task<DsbotApi.Result> CallBotActionAsync(
        string endpoint,
        string payloadJson = "{}",
        CancellationToken cancellationToken = default)
    {
        OriginScopedHttpTransport? transport;
        string? cleanUrl;
        bool offlineViewing;
        lock (_stateLock)
        {
            transport = _activeApiTransport;
            cleanUrl = _activeCleanUrl;
            offlineViewing = _snapshot.OfflineViewing;
        }
        if (transport is null || cleanUrl is null)
        {
            return new DsbotApi.Result.Failure(null, DsbotApi.Reason.Network);
        }
        var networkFailure = new DsbotApi.Result.Failure(null, DsbotApi.Reason.Network);
        var cache = _offlineCache;
        var origin = cache?.OriginOf(cleanUrl);
        if (cache is not null && offlineViewing && OfflineCache.IsCacheable(endpoint))
        {
            // 地址是超时型不可达时，每打开一个聊天都要先干等一次连接超时才看得到缓存；离线期间直接查库
            return cache.Fallback(origin, endpoint, payloadJson, networkFailure);
        }
        var (result, rawBody) = await CallBotRawAsync(transport, cleanUrl, endpoint, payloadJson, cancellationToken).ConfigureAwait(false);
        if (cache is null) return result;
        cache.RecordResponse(origin, endpoint, payloadJson, result, rawBody);
        return cache.Fallback(origin, endpoint, payloadJson, result);
    }

    public async Task<DsbotModels.ChatPage?> FetchChatPageAsync(string botId, DshJsonValue? cursor = null, CancellationToken cancellationToken = default)
    {
        var res = await CallBotActionAsync("chat", BotChatApi.ChatPayload(botId, cursor), cancellationToken).ConfigureAwait(false);
        return res is DsbotApi.Result.Ok ok ? DsbotModels.DecodeChatPage(ok.Value) : null;
    }

    public async Task<DsbotModels.ChatPage?> FetchEarlierAsync(string sessionId, DshJsonValue cursor, CancellationToken cancellationToken = default)
    {
        var res = await CallBotActionAsync("earlier", BotChatApi.EarlierPayload(sessionId, cursor), cancellationToken).ConfigureAwait(false);
        return res is DsbotApi.Result.Ok ok ? DsbotModels.DecodeChatPage(ok.Value) : null;
    }

    public async Task<RoomChat.RoomPage?> FetchRoomChatPageAsync(string roomId, DshJsonValue? cursor = null, CancellationToken cancellationToken = default)
    {
        var cursorJson = cursor is not null ? DshJson.Encode(cursor) : null;
        var res = await CallBotActionAsync("room-chat", RoomChat.RoomChatRequest(roomId, cursorJson), cancellationToken).ConfigureAwait(false);
        return res is DsbotApi.Result.Ok ok ? RoomChat.DecodeRoomPage(ok.Value) : null;
    }

    public async Task<bool> SendChatMessageAsync(string sessionId, string text, CancellationToken cancellationToken = default)
    {
        var res = await CallBotActionAsync("send", BotChatApi.SendPayload(sessionId, text), cancellationToken).ConfigureAwait(false);
        return res is DsbotApi.Result.Ok;
    }

    public async Task<AttachmentMessages.UploadResult?> UploadFileBinaryAsync(
        string sessionId,
        string name,
        string? mediaType,
        byte[] data,
        CancellationToken cancellationToken = default)
    {
        OriginScopedHttpTransport? transport;
        string? cleanUrl;
        lock (_stateLock)
        {
            transport = _activeApiTransport;
            cleanUrl = _activeCleanUrl;
        }
        if (transport is null || cleanUrl is null) return null;
        var url = DsbotApi.Url(cleanUrl, AttachmentLogic.UploadPath(sessionId, name, mediaType));
        var contentType = string.IsNullOrWhiteSpace(mediaType) ? "application/octet-stream" : mediaType;
        try
        {
            var resp = await transport.SendAsync(
                new HttpRequestSpec("POST", url, [("Content-Type", contentType)], data),
                cancellationToken).ConfigureAwait(false);
            var parsed = DsbotApi.ParseResponse(resp.StatusCode, resp.BodyText, resp.Header("Allow"));
            return parsed is DsbotApi.Result.Ok ok ? AttachmentMessages.DecodeUpload(ok.Value) : null;
        }
        catch
        {
            return null;
        }
    }

    public async Task<bool> SendWithReceiptsAsync(
        string sessionId,
        IReadOnlyList<string> receiptIds,
        string text,
        CancellationToken cancellationToken = default)
    {
        if (receiptIds.Count == 0)
        {
            return await SendChatMessageAsync(sessionId, text, cancellationToken).ConfigureAwait(false);
        }
        var payload = $"{{\"sessionId\":{JsonString.Of(sessionId)},\"text\":{JsonString.Of(text)},\"receipts\":[{string.Join(",", receiptIds.Select(JsonString.Of))}]}}";
        var res = await CallBotActionAsync("send", payload, cancellationToken).ConfigureAwait(false);
        return res is DsbotApi.Result.Ok;
    }

    /// <summary>
    /// 带 requestId 的私聊文字发送（specs/windows-app 的 windows-pixel-chat-core）：send {sessionId, text, requestId}，
    /// requestId 是这一次发送的去重键，手动重试原样复用。结果按类别返回而不是单个布尔值：服务端回 bot/unavailable
    /// 且 details.requestId 带着 id 时，那是重试要用的 id（重放去重，见 tech/dsbot-api 的 0.4.7 发送幂等）。
    /// 既有的发送方法（不带 requestId）与行为不变。
    /// </summary>
    public async Task<ChatSend.Outcome> SendTextWithRequestIdAsync(
        string sessionId,
        string text,
        string requestId,
        CancellationToken cancellationToken = default)
    {
        if (ActiveEndpoint() is not { } endpoint) return ChatSend.Outcome.NetworkFailure.Instance;
        var (result, rawBody) = await CallBotRawAsync(
            endpoint.Transport, endpoint.CleanUrl, "send", ChatSend.SendPayload(sessionId, text, requestId), cancellationToken).ConfigureAwait(false);
        return ChatSend.Classify(result, ChatSend.ErrorObjectOf(rawBody));
    }

    /// <summary>
    /// 群文字经 dsh unary RPC 提交：POST /api/session/prompt，请求体是 client-request 信封，应答按 server-response
    /// 信封解析（tech/dsbot-api 的 attachment-path；design 的 room-text-over-session-prompt）。
    /// </summary>
    public async Task<ChatSend.Outcome> SendRoomPromptAsync(
        string sessionId,
        string text,
        string requestId,
        CancellationToken cancellationToken = default)
    {
        if (ActiveEndpoint() is not { } endpoint) return ChatSend.Outcome.NetworkFailure.Instance;
        try
        {
            var request = DshUnary.BuildRequest(
                endpoint.CleanUrl, DshUnary.PromptMethod, AttachmentMessages.PromptRequest(requestId, sessionId, [], text));
            var response = await endpoint.Transport.SendAsync(request, cancellationToken).ConfigureAwait(false);
            return ChatSend.ClassifyPrompt(DshUnary.ParseResponse(response.BodyText), response.StatusCode);
        }
        catch
        {
            // 传输层的任何异常（含连接被取消）都归为没有拿到应答
            return ChatSend.Outcome.NetworkFailure.Instance;
        }
    }

    /// <summary>
    /// 群聊的增量刷新：room-chat {roomId, after: tip}（tech/dsbot-api 的 live-sync-043）。增量页不是完整的一页，
    /// 不写进本地库；失败返回 null，调用方另取整页。服务端 fail-closed 退回的整页与首页等价：照首页的键记进离线缓存
    /// （离线查看要用），调用方直接采用，不必再取一次。
    /// </summary>
    public async Task<RoomChat.RoomPage?> FetchRoomChatTipAsync(
        string roomId,
        DshJsonValue afterTip,
        CancellationToken cancellationToken = default)
    {
        if (ActiveEndpoint() is not { } endpoint) return null;
        var (res, rawBody) = await CallBotRawAsync(
            endpoint.Transport, endpoint.CleanUrl, "room-chat", RoomChat.RoomTipRequest(roomId, afterTip), cancellationToken).ConfigureAwait(false);
        if (res is not DsbotApi.Result.Ok ok || RoomChat.DecodeRoomPage(ok.Value) is not { } page) return null;
        if (!page.Incremental && _offlineCache is { } cache && cache.OriginOf(endpoint.CleanUrl) is { } origin)
        {
            cache.RecordResponse(origin, "room-chat", RoomChat.RoomChatRequest(roomId), res, rawBody);
        }
        return page;
    }

    public async Task<(bool Ok, string Name, byte[]? Bytes, string? Error)> DownloadPresentedFileAsync(
        string sessionId,
        long seq,
        int index,
        CancellationToken cancellationToken = default)
    {
        using var ms = new MemoryStream();
        long offset = 0;
        string? pinnedVersion = null;
        var fileName = "file";

        while (true)
        {
            var payload = AttachmentLogic.FileDownloadPayload(sessionId, seq, index, offset, AttachmentLogic.ChunkSizeBytes, pinnedVersion);
            var res = await CallBotActionAsync("file-download", payload, cancellationToken).ConfigureAwait(false);
            if (res is DsbotApi.Result.BotError err)
            {
                return (false, fileName, null, string.IsNullOrWhiteSpace(err.Message) ? err.Code : err.Message);
            }
            if (res is not DsbotApi.Result.Ok ok || AttachmentLogic.DecodeDownloadChunk(ok.Value) is not { } chunk)
            {
                return (false, fileName, null, "下载文件分块失败");
            }
            fileName = chunk.Name;
            if (pinnedVersion is not null && chunk.Version is not null && pinnedVersion != chunk.Version)
            {
                return (false, fileName, null, "文件在下载过程中已变更，请重试");
            }
            pinnedVersion ??= chunk.Version;
            try
            {
                var raw = Convert.FromBase64String(chunk.BytesBase64);
                ms.Write(raw, 0, raw.Length);
            }
            catch
            {
                return (false, fileName, null, "文件分块内容解码失败");
            }
            if (chunk.Done || chunk.NextOffset <= offset)
            {
                return (true, fileName, ms.ToArray(), null);
            }
            offset = chunk.NextOffset;
        }
    }

    public async Task<AttachmentLogic.FileTextResult?> ReadFileTextAsync(
        string sessionId,
        string attachmentJson,
        CancellationToken cancellationToken = default)
    {
        var res = await CallBotActionAsync("file-text", BotChatApi.FileTextPayload(sessionId, attachmentJson), cancellationToken).ConfigureAwait(false);
        return res is DsbotApi.Result.Ok ok ? AttachmentLogic.DecodeFileText(ok.Value) : null;
    }

    public async Task<AttachmentLogic.ImagePayload?> FetchImageAsync(
        string sessionId,
        string attachmentJson,
        bool preview,
        CancellationToken cancellationToken = default)
    {
        var res = await CallBotActionAsync("image", AttachmentLogic.ImageRequestPayload(sessionId, attachmentJson, preview), cancellationToken).ConfigureAwait(false);
        return res is DsbotApi.Result.Ok ok ? AttachmentLogic.DecodeImage(ok.Value) : null;
    }

    public async Task<bool> RefreshStateAsync(CancellationToken cancellationToken = default)
    {
        OriginScopedHttpTransport? transport;
        string? cleanUrl;
        ulong gen;
        bool offlineViewing;
        lock (_stateLock)
        {
            transport = _activeApiTransport;
            cleanUrl = _activeCleanUrl;
            gen = _generation;
            offlineViewing = _snapshot.OfflineViewing;
        }
        if (transport is null || cleanUrl is null) return false;
        if (offlineViewing)
        {
            // 离线查看期间没有 feed 在跑：界面要求刷新 state 等于要求重连（内容保留，连不上仍回到离线查看）
            LaunchConnect(cleanUrl, preserveSyncCursor: false, skipInitialProbe: false);
            return false;
        }
        var ctrl = await FetchStateAsync(transport, cleanUrl, gen, cancellationToken).ConfigureAwait(false);
        return ctrl == LoopControl.ContinueLoop;
    }

    public WindowsSessionSnapshot CurrentSnapshot
    {
        get { lock (_stateLock) return _snapshot; }
    }

    public string? CurrentResumeId
    {
        get { lock (_stateLock) return _resumeId; }
    }

    public void ClearFormError() => UpdateSnapshot(s => s with { FormError = null });

    public void Start()
    {
        _cookieStore.Load();
        var migratedFromElectron = false;
        var migratedDiagnostics = false;
        var configLoad = _configStore.Load();
        if (configLoad.Status == HarnessConfigStatus.Missing && _electronConfigDirectories.Count > 0)
        {
            var migration = ElectronConfigMigrator.MigrateIfNeeded(_configStore.DirectoryPath, _electronConfigDirectories);
            if (migration.DidMigrateHarnessUrl)
            {
                migratedFromElectron = true;
                migratedDiagnostics = migration.MigratedDiagnosticsEndpoint is not null;
                configLoad = _configStore.Load();
            }
        }
        switch (configLoad.Status)
        {
            case HarnessConfigStatus.Missing:
                StopActiveTask();
                ResetSyncCursor();
                UpdateSnapshot(_ => new WindowsSessionSnapshot(
                    Screen: WindowsScreenKind.Setup,
                    InvalidConfig: false,
                    Status: WindowsConnectionStatus.Disconnected,
                    Capabilities: Capabilities.Legacy));
                break;
            case HarnessConfigStatus.Invalid:
                StopActiveTask();
                ResetSyncCursor();
                UpdateSnapshot(_ => new WindowsSessionSnapshot(
                    Screen: WindowsScreenKind.Setup,
                    InvalidConfig: true,
                    Status: WindowsConnectionStatus.Disconnected,
                    Capabilities: Capabilities.Legacy));
                break;
            case HarnessConfigStatus.Ok:
                ResetSyncCursor();
                UpdateSnapshot(s => s with
                {
                    MigratedFromElectron = migratedFromElectron,
                    MigratedDiagnosticsEndpoint = migratedDiagnostics
                });
                LaunchConnect(configLoad.Url!, preserveSyncCursor: false, skipInitialProbe: false);
                break;
        }
    }

    /// <summary>
    /// 从应用内设置页保存 harness 地址：
    /// - 在线且地址未变（不含 token）时直接返回 Unchanged，不中断当前连接；
    /// - 非在线但地址未变（不含 token）时触发重连并返回 Saved；
    /// - 地址变化或带 token 时先探测（并按需建会话）再原子保存干净地址，无需重启即生效；
    /// - 任一步失败均保留旧配置与主窗口状态，返回不含 token 的错误信息。
    /// </summary>
    public async Task<SettingsSaveOutcome> SaveSettingsUrlAsync(string rawUrl, CancellationToken cancellationToken = default)
    {
        WindowsSessionSnapshot before;
        lock (_stateLock)
        {
            if (_snapshot.IsSubmitting)
            {
                return new SettingsSaveOutcome.Failed(I18n.Tr("正在保存，请稍候。", "Saving, please wait."));
            }
            before = _snapshot;
        }

        var trimmed = rawUrl.Trim();
        string cleanUrl;
        try
        {
            cleanUrl = HarnessUrl.Normalize(trimmed);
        }
        catch (HarnessUrl.ValidationException ex)
        {
            return new SettingsSaveOutcome.Failed(ConnectionCopy.UrlErrorText(ex.Category));
        }

        var previous = _configStore.Load();
        var hasToken = HarnessUrl.HasToken(trimmed);
        if (previous.Status == HarnessConfigStatus.Ok && previous.Url == cleanUrl && !hasToken)
        {
            if (before.Screen == WindowsScreenKind.Connected && before.Status == WindowsConnectionStatus.Online)
            {
                return SettingsSaveOutcome.Unchanged.Instance;
            }
            UpdateSnapshot(s => s with { FormError = null });
            LaunchConnect(cleanUrl, preserveSyncCursor: false, skipInitialProbe: false);
            return SettingsSaveOutcome.Saved.Instance;
        }

        UpdateSnapshot(s => s with { IsSubmitting = true });
        var (ok, probeStatus, errorMessage) = await ProbeEstablishAndSaveAsync(cleanUrl, trimmed, hasToken, cancellationToken).ConfigureAwait(false);
        if (!ok)
        {
            UpdateSnapshot(s => s with { IsSubmitting = false });
            return new SettingsSaveOutcome.Failed(errorMessage ?? I18n.Tr("保存失败", "Save failed"));
        }

        ApplySavedConnection(cleanUrl, hasToken, probeStatus);
        return SettingsSaveOutcome.Saved.Instance;
    }

    private async Task<(bool Ok, int? ProbeStatus, string? ErrorMessage)> ProbeEstablishAndSaveAsync(
        string cleanUrl,
        string trimmedInput,
        bool hasToken,
        CancellationToken cancellationToken)
    {
        int? probeStatus = null;
        if (hasToken)
        {
            var establisher = new SessionEstablisher(_probeTransport, _cookieStore);
            var establish = await establisher.EstablishAsync(trimmedInput, cancellationToken).ConfigureAwait(false);
            switch (establish)
            {
                case SessionEstablishResult.Ok:
                    break;
                case SessionEstablishResult.Rejected rej:
                    if (rej.StatusCode == 403)
                    {
                        probeStatus = 403;
                        break;
                    }
                    return (false, null, I18n.Tr($"建立会话被拒绝（HTTP {rej.StatusCode}），请重新运行 dsh-url 获取最新地址。", $"Session rejected (HTTP {rej.StatusCode}); run dsh-url for a fresh URL."));
                case SessionEstablishResult.NetworkError net:
                    return (false, null, $"{ConnectionCopy.ErrorTitle(net.Reason)}。{ConnectionCopy.ErrorHint(cleanUrl)}");
            }
        }
        else
        {
            var scopedProbe = new OriginScopedHttpTransport(cleanUrl, _probeTransport, _cookieStore);
            try
            {
                var resp = await scopedProbe.SendAsync(new HttpRequestSpec("GET", cleanUrl, []), cancellationToken).ConfigureAwait(false);
                probeStatus = resp.StatusCode;
            }
            catch (Exception ex)
            {
                var reason = ProbeFailure.Classify(ex);
                return (false, null, $"{ConnectionCopy.ErrorTitle(reason)}。{ConnectionCopy.ErrorHint(cleanUrl)}");
            }
        }

        try
        {
            _configStore.Save(cleanUrl);
        }
        catch
        {
            return (false, null, I18n.Tr("保存配置文件失败，请检查目录权限后重试。", "Failed to save configuration file."));
        }
        return (true, probeStatus, null);
    }

    private void ApplySavedConnection(string cleanUrl, bool hasToken, int? probeStatus)
    {
        UpdateSnapshot(s => s with
        {
            IsSubmitting = false,
            FormError = null,
            VersionBannerDismissed = false,
            MigratedFromElectron = false,
            MigratedDiagnosticsEndpoint = false
        });

        if (probeStatus == 403)
        {
            StopActiveTask();
            ResetSyncCursor();
            UpdateSnapshot(s => s with
            {
                CleanUrl = cleanUrl,
                Screen = WindowsScreenKind.ForbiddenHost,
                Status = WindowsConnectionStatus.ForbiddenHost,
                VersionBanner = null,
                VersionBannerDismissed = false,
                BotCount = 0,
                RoomCount = 0,
                Team = null,
                StateRaw = null
            });
            return;
        }
        LaunchConnect(cleanUrl, preserveSyncCursor: false, skipInitialProbe: hasToken);
    }

    public async Task SubmitUrlAsync(string rawUrl, CancellationToken cancellationToken = default)
    {
        lock (_stateLock)
        {
            if (_snapshot.IsSubmitting) return;
        }

        var trimmed = rawUrl.Trim();
        string cleanUrl;
        try
        {
            cleanUrl = HarnessUrl.Normalize(trimmed);
        }
        catch (HarnessUrl.ValidationException ex)
        {
            UpdateSnapshot(s => s with { FormError = ConnectionCopy.UrlErrorText(ex.Category) });
            return;
        }

        UpdateSnapshot(s => s with { IsSubmitting = true, FormError = null });

        var hasToken = HarnessUrl.HasToken(trimmed);
        var (ok, probeStatus, errorMessage) = await ProbeEstablishAndSaveAsync(cleanUrl, trimmed, hasToken, cancellationToken).ConfigureAwait(false);
        if (!ok)
        {
            UpdateSnapshot(s => s with { IsSubmitting = false, FormError = errorMessage });
            return;
        }
        ApplySavedConnection(cleanUrl, hasToken, probeStatus);
    }

    public void Retry()
    {
        var loaded = _configStore.Load();
        var target = loaded.Status == HarnessConfigStatus.Ok ? loaded.Url : CurrentSnapshot.CleanUrl;
        if (target is null)
        {
            Start();
            return;
        }
        UpdateSnapshot(s => s with { FormError = null });
        LaunchConnect(target, preserveSyncCursor: false, skipInitialProbe: false);
    }

    public void DismissVersionBanner() =>
        UpdateSnapshot(s => s with { VersionBannerDismissed = true });

    // ---- 离线缓存管理与消息搜索（offline-cache-manage）----

    /// <summary>
    /// 在当前源的消息索引里找包含 query 的消息并归并到当前团队列表的条目（含片段）。只查本地、绝不发网络请求，
    /// 在线与离线行为一致；查询词在 Core 里先折叠大小写再转义成 LIKE 模式。调用方可放任意线程（内部只碰锁与线程安全存储）。
    /// </summary>
    public IReadOnlyList<MessageIndex.Hit> SearchCachedMessages(string query)
    {
        var cache = _offlineCache;
        var trimmed = query.Trim();
        if (cache is null || trimmed.Length == 0) return [];
        string? origin;
        WindowsSessionSnapshot snap;
        lock (_stateLock)
        {
            origin = _activeCleanUrl is null ? null : cache.OriginOf(_activeCleanUrl);
            snap = _snapshot;
        }
        if (origin is null || snap.Team is null) return [];
        var messages = cache.SearchMessages(origin, MessageIndex.SearchPattern(trimmed), MessageIndex.MaxResults);
        return MessageIndex.GroupHits(messages, trimmed, snap.Team);
    }

    /// <summary>
    /// 清除本地离线缓存的全部内容（读应答、团队列表、媒体应答与消息索引，含其它源）——不动 harness 地址、
    /// 会话、偏好、诊断与发送队列。在线时只清库，屏幕上的内容不动；离线查看中清掉库后内存里的内容也不再可看，
    /// 等同点「重试」立即重连一次：连不上就回到本地连接错误页（与缓存已被清除时启动一致），连得上就恢复正常在线。
    /// </summary>
    public void ClearOfflineCache()
    {
        bool offlineViewing;
        lock (_stateLock)
        {
            offlineViewing = _snapshot.OfflineViewing;
        }
        _offlineCache?.ClearAll();
        if (!offlineViewing) return;
        lock (_stateLock)
        {
            // 内存里的团队内容一并清掉：否则重连失败时仍会按「有内容」留在离线查看
            _lastState = null;
            _contentOrigin = null;
        }
        UpdateSnapshot(s => s with { Team = null, StateRaw = null, BotCount = 0, RoomCount = 0 });
        Retry();
    }

    /// <summary>离线缓存库文件（含 -wal / -shm）的当前占用字节数（设置页显示用）；没有缓存时为 0。</summary>
    public long OfflineCacheUsage() => _offlineCache?.UsageBytes() ?? 0;

    /// <summary>
    /// 系统睡眠/会话锁定调用 SetSuspended(true) 断开 feed 并保留 revision/liveKey 游标；
    /// 唤醒/解锁调用 SetSuspended(false) 重新门禁并按保留游标补齐。窗口最小化不应调用此方法。
    /// </summary>
    public void SetSuspended(bool suspended)
    {
        string? resumeUrl = null;
        WindowsSessionSnapshot? toEmit = null;
        lock (_stateLock)
        {
            if (suspended == _isSuspended) return;
            _isSuspended = suspended;
            if (suspended)
            {
                _generation++;
                _activeCts?.Cancel();
                _activeCts?.Dispose();
                _activeCts = null;
                if (_snapshot.Screen is WindowsScreenKind.Connected or WindowsScreenKind.Connecting)
                {
                    _wasPausedWhileActive = true;
                    _snapshot = _snapshot with { Status = WindowsConnectionStatus.Disconnected };
                    toEmit = _snapshot;
                }
                else if (_snapshot.Status == WindowsConnectionStatus.Offline)
                {
                    // 没有缓存的不可达错误页：睡眠同样停掉自动重连（上面的取消已作废重连循环），
                    // 界面不动；唤醒后与离线查看一样重新开始连接
                    _wasPausedWhileActive = true;
                }
                else
                {
                    _wasPausedWhileActive = false;
                }
            }
            else if (_wasPausedWhileActive && _snapshot.CleanUrl is { } url)
            {
                _wasPausedWhileActive = false;
                resumeUrl = url;
            }
        }

        if (toEmit is not null) _onSnapshot?.Invoke(toEmit);
        if (resumeUrl is not null)
        {
            LaunchConnect(resumeUrl, preserveSyncCursor: true, skipInitialProbe: false);
        }
    }

    public void Stop() => StopActiveTask();

    private void StopActiveTask()
    {
        lock (_stateLock)
        {
            _generation++;
            _activeCts?.Cancel();
            _activeCts?.Dispose();
            _activeCts = null;
            _wasPausedWhileActive = false;
        }
    }

    private void ResetSyncCursor()
    {
        lock (_stateLock)
        {
            _localRevision = null;
            _liveKey = null;
            _resumeId = null;
            _lastState = null;
            _lastRemoteVersion = null;
            _capabilities = Capabilities.Legacy;
            _backoffAttempt = 0;
            _noticeCursor = new NoticeCursor();
            _snapshot = _snapshot with { NoticeBanner = null };
        }
    }

    private void LaunchConnect(string cleanUrl, bool preserveSyncCursor, bool skipInitialProbe)
    {
        ulong gen;
        CancellationToken ct;
        WindowsSessionSnapshot emitted;
        bool suspendedNow;
        string? originToKeep = null;
        lock (_stateLock)
        {
            _generation++;
            _activeCts?.Cancel();
            _activeCts?.Dispose();
            _activeCts = null;
            gen = _generation;

            var origin = HarnessUrl.CanonicalOrigin(cleanUrl);
            // offline-viewing：同一个源的团队内容还在屏幕上（在线时重新加载、睡眠唤醒、离线查看期间重试）时，
            // 重连期间不清空、也不切到连接中面板，等新 state 到了整份替换，连不上就转入离线查看。
            // 换了源才按原样清空，并把其它源的缓存立即清除（换地址后不得看到上一个源的内容）。
            var hasTeam = _snapshot.Screen == WindowsScreenKind.Connected && _snapshot.Team is not null && _contentOrigin == origin;
            if (!preserveSyncCursor)
            {
                _localRevision = null;
                _liveKey = null;
                _resumeId = null;
                _lastState = null;
                _lastRemoteVersion = null;
                _capabilities = Capabilities.Legacy;
                _backoffAttempt = 0;
                _offlineAttempt = 0;
                _snapshot = _snapshot with
                {
                    CleanUrl = cleanUrl,
                    Status = _isSuspended ? WindowsConnectionStatus.Disconnected : WindowsConnectionStatus.Connecting,
                    ErrorReason = null,
                    ErrorHint = null,
                    VersionBanner = null,
                    VersionBannerDismissed = false,
                    StateRevision = null,
                    LiveKey = null,
                    Capabilities = _capabilities,
                    OfflineViewing = false
                };
                if (!hasTeam)
                {
                    _snapshot = _snapshot with
                    {
                        Screen = WindowsScreenKind.Connecting,
                        BotCount = 0,
                        RoomCount = 0,
                        Team = null,
                        StateRaw = null
                    };
                    _contentOrigin = null;
                }
            }
            else
            {
                // 新连接周期清空续传游标，但保留 localRevision/liveKey 做 state 增量补齐
                _resumeId = null;
                _backoffAttempt = 0;
                _offlineAttempt = 0;
                _snapshot = _snapshot with
                {
                    CleanUrl = cleanUrl,
                    Status = _isSuspended ? WindowsConnectionStatus.Disconnected : WindowsConnectionStatus.Connecting,
                    ErrorReason = null,
                    ErrorHint = null,
                    StateRevision = _localRevision,
                    LiveKey = _liveKey,
                    Capabilities = _capabilities,
                    OfflineViewing = false
                };
                if (!hasTeam) _snapshot = _snapshot with { Screen = WindowsScreenKind.Connecting };
            }
            if (_purgedForOrigin != origin)
            {
                _purgedForOrigin = origin;
                originToKeep = origin;
            }

            suspendedNow = _isSuspended;
            if (suspendedNow)
            {
                _wasPausedWhileActive = true;
                ct = CancellationToken.None;
            }
            else
            {
                _activeCts = new CancellationTokenSource();
                ct = _activeCts.Token;
            }
            emitted = _snapshot;
        }

        if (originToKeep is not null)
        {
            _offlineCache?.PurgeOtherOrigins(originToKeep);
            // 队列同样按源隔离：第一次指定源时读库并做启动恢复（遗留的发送中转未发送、已发送的删除）
            _sendQueue?.Activate(originToKeep);
            // 队列变化已经带着新的排队条数上过屏：下面再上屏要用最新的快照，不能把旧条数盖回去
            lock (_stateLock) emitted = _snapshot;
        }
        _onSnapshot?.Invoke(emitted);
        if (suspendedNow) return;

        _ = Task.Run(() => RunConnectAsync(cleanUrl, gen, skipInitialProbe, ct), CancellationToken.None);
    }

    private bool IsCurrentGeneration(ulong gen, CancellationToken ct)
    {
        if (ct.IsCancellationRequested) return false;
        lock (_stateLock) return _generation == gen && !_isSuspended;
    }

    private async Task RunConnectAsync(string cleanUrl, ulong gen, bool skipInitialProbe, CancellationToken ct)
    {
        if (!IsCurrentGeneration(gen, ct)) return;

        var scopedProbe = new OriginScopedHttpTransport(cleanUrl, _probeTransport, _cookieStore);
        var scopedApi = new OriginScopedHttpTransport(cleanUrl, _apiTransport, _cookieStore);
        lock (_stateLock)
        {
            if (_generation == gen)
            {
                _activeApiTransport = scopedApi;
                _activeCleanUrl = cleanUrl;
            }
        }

        if (!skipInitialProbe)
        {
            var gate = await CheckGateAsync(cleanUrl, scopedProbe, allowRetryOn401: true, ct).ConfigureAwait(false);
            if (!IsCurrentGeneration(gen, ct)) return;
            switch (gate.Kind)
            {
                case GateOutcomeKind.Ok:
                    break;
                case GateOutcomeKind.Unreachable:
                    GoOfflineForGen(gen, cleanUrl, gate.Reason ?? ProbeFailureReason.Other);
                    return;
                case GateOutcomeKind.AuthExpired:
                    SetAuthExpiredScreenForGen(gen, cleanUrl);
                    return;
                case GateOutcomeKind.ForbiddenHost:
                    SetForbiddenHostScreenForGen(gen, cleanUrl);
                    return;
            }
        }

        if (!_cookieStore.HasAuthCookies(cleanUrl))
        {
            SetAuthExpiredScreenForGen(gen, cleanUrl);
            return;
        }

        var abort = await RefreshVersionAndCapabilitiesAsync(scopedApi, cleanUrl, gen, ct).ConfigureAwait(false);
        if (!IsCurrentGeneration(gen, ct)) return;
        if (abort == GateOutcomeKind.AuthExpired) { SetAuthExpiredScreenForGen(gen, cleanUrl); return; }
        if (abort == GateOutcomeKind.ForbiddenHost) { SetForbiddenHostScreenForGen(gen, cleanUrl); return; }

        while (IsCurrentGeneration(gen, ct))
        {
            var feedUrl = DsbotApi.Url(cleanUrl, "/api/bot/feed");
            var extraHeaders = new List<(string Name, string Value)>
            {
                ("Accept", "text/event-stream"),
                ("Cache-Control", "no-cache")
            };
            string? resumeId;
            lock (_stateLock) resumeId = _generation == gen ? _resumeId : null;
            if (FeedSync.SanitizeLastEventId(resumeId) is { } safeResume)
            {
                extraHeaders.Add(("Last-Event-ID", safeResume));
            }

            IReadOnlyList<(string Name, string Value)> feedHeaders;
            try
            {
                feedHeaders = OriginHeaderPolicy.Sanitize(feedUrl, cleanUrl, _cookieStore.CookieHeader(cleanUrl), extraHeaders);
            }
            catch
            {
                SetErrorScreenForGen(gen, cleanUrl, ProbeFailureReason.Other);
                return;
            }

            var parser = new SseParser();
            var cleanEof = false;
            var receivedAnyFrame = false;
            var openedAtMs = _clockMs();

            try
            {
                var stream = await _sseStream.OpenAsync(feedUrl, feedHeaders, ct).ConfigureAwait(false);
                openedAtMs = _clockMs();

                // 始终获取并 Dispose 枚举器，防止代际变更提前退出时泄漏响应与流句柄
                await using var enumerator = stream.GetAsyncEnumerator(ct);
                while (IsCurrentGeneration(gen, ct))
                {
                    if (!await enumerator.MoveNextAsync().ConfigureAwait(false))
                    {
                        cleanEof = true;
                        break;
                    }
                    if (!IsCurrentGeneration(gen, ct)) return;

                    var chunk = enumerator.Current;
                    foreach (var frame in parser.Feed(chunk))
                    {
                        if (!IsCurrentGeneration(gen, ct)) return;
                        if (!receivedAnyFrame)
                        {
                            receivedAnyFrame = true;
                            lock (_stateLock)
                            {
                                if (_generation == gen && !_isSuspended) _backoffAttempt = 0; // 退避只在收到首帧后重置
                            }
                        }
                        var control = await HandleFeedFrameAsync(frame, scopedApi, cleanUrl, gen, ct).ConfigureAwait(false);
                        if (!IsCurrentGeneration(gen, ct)) return;
                        if (frame.Id is not null)
                        {
                            // 教训 sse-afbe33：仅在该帧事件处理完成后按当前代际逐帧推进续传游标；EOF 不派发无空行半帧
                            lock (_stateLock)
                            {
                                if (_generation == gen && !_isSuspended) _resumeId = frame.Id;
                            }
                        }
                        if (control == LoopControl.StopLoop) return;
                    }
                }
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested)
            {
                return;
            }
            catch (FeedStreamException streamErr)
            {
                if (!IsCurrentGeneration(gen, ct)) return;
                if (streamErr.Kind == FeedStreamErrorKind.AuthExpired || streamErr.StatusCode == 401)
                {
                    SetAuthExpiredScreenForGen(gen, cleanUrl);
                    return;
                }
                if (streamErr.Kind == FeedStreamErrorKind.ForbiddenHost || streamErr.StatusCode == 403)
                {
                    SetForbiddenHostScreenForGen(gen, cleanUrl);
                    return;
                }
            }
            catch
            {
                if (!IsCurrentGeneration(gen, ct)) return;
            }

            if (!IsCurrentGeneration(gen, ct)) return;

            var durationMs = Math.Max(0L, _clockMs() - openedAtMs);
            // DS-Bot 0.4.3 轮换判定：存活 >= 1s 且 (: rotate 或有 id 正常关流) -> 立即重连，不切 Reconnecting、不累加退避
            if (FeedSync.IsRotation(parser.Rotated, parser.LastEventId, cleanEof, durationMs))
            {
                continue;
            }

            // offline-viewing：订阅建不起来或中途断开时先确认是不是 harness 已不可达。是就转入离线查看并交给
            // 不可达自动重连（内容保留、状态离线）；仍可达（瞬时读错误）才按 feed 断线退避重连
            var reachability = await CheckGateAsync(cleanUrl, scopedProbe, allowRetryOn401: false, ct).ConfigureAwait(false);
            if (!IsCurrentGeneration(gen, ct)) return;
            if (reachability.Kind == GateOutcomeKind.Unreachable)
            {
                GoOfflineForGen(gen, cleanUrl, reachability.Reason ?? ProbeFailureReason.Other);
                return;
            }

            UpdateSnapshotForGen(gen, s => s with { Status = WindowsConnectionStatus.Reconnecting });
            long delay;
            lock (_stateLock)
            {
                if (_generation != gen || _isSuspended) return;
                delay = FeedSync.DefaultBackoffMs(_backoffAttempt);
                _backoffAttempt++;
            }
            try
            {
                await _sleepMs(delay, ct).ConfigureAwait(false);
            }
            catch (OperationCanceledException)
            {
                return;
            }
        }
    }

    /// <summary>
    /// 判定不可达（offline-viewing）：转入离线查看（或没有任何缓存时的本地错误页），并开始不可达自动重连。
    /// 每个代际只从这里启动一次重连循环。
    /// </summary>
    private void GoOfflineForGen(ulong gen, string cleanUrl, ProbeFailureReason reason)
    {
        EnterOfflineForGen(gen, cleanUrl, reason);
        CancellationToken ct;
        lock (_stateLock)
        {
            if (_generation != gen || _isSuspended) return;
            if (_activeCts is not { } cts) return;
            ct = cts.Token;
        }
        _ = Task.Run(() => RunOfflineRetryAsync(gen, cleanUrl, ct), CancellationToken.None);
    }

    /// <summary>
    /// 判定不可达（offline-viewing）：只要该源有可看的内容——屏幕上的团队列表，或本地库里存的团队列表——
    /// 就保留或回填内容并进入离线查看（状态离线，OfflineViewing=true）；什么都没有才显示本地错误页。
    /// 回填只更新界面上的团队内容，不标记在线、不启动 feed：那要等重新连上。
    /// </summary>
    private void EnterOfflineForGen(ulong gen, string cleanUrl, ProbeFailureReason reason)
    {
        var origin = HarnessUrl.CanonicalOrigin(cleanUrl);
        bool backfill;
        lock (_stateLock)
        {
            if (_generation != gen || _isSuspended) return;
            backfill = _snapshot.Team is null || _contentOrigin != origin;
        }
        // 读库在锁外做（首次打开库文件有 IO耗时），回来后再按代际确认一次
        var cached = backfill && _offlineCache is not null && origin is not null
            ? DecodeCachedTeamState(_offlineCache.LoadState(origin))
            : null;

        WindowsSessionSnapshot? emitted = null;
        lock (_stateLock)
        {
            if (_generation != gen || _isSuspended) return;
            if (backfill)
            {
                if (cached is { } state)
                {
                    _lastState = state;
                    _contentOrigin = origin;
                    _snapshot = _snapshot with
                    {
                        Team = TeamHome.Assemble(state),
                        StateRaw = state.Raw,
                        BotCount = state.Bots.Count,
                        RoomCount = state.Rooms.Count,
                        NeedsYouSummary = NeedsYou.Collect(state),
                        EnterToSend = state.Raw.GetObject("prefs")?.GetBool("enterToSend") ?? true
                    };
                }
                else
                {
                    _contentOrigin = null;
                    _snapshot = _snapshot with { Team = null, StateRaw = null, BotCount = 0, RoomCount = 0 };
                }
            }
            var canView = _snapshot.Team is not null && _contentOrigin == origin;
            var next = _snapshot with
            {
                CleanUrl = cleanUrl,
                Screen = canView ? WindowsScreenKind.Connected : WindowsScreenKind.Error,
                Status = WindowsConnectionStatus.Offline,
                ErrorReason = reason,
                ErrorHint = ConnectionCopy.ErrorHint(cleanUrl),
                VersionBanner = null,
                OfflineViewing = canView
            };
            if (!Equals(next, _snapshot))
            {
                _snapshot = next;
                emitted = next;
            }
        }
        if (emitted is not null) _onSnapshot?.Invoke(emitted);
    }

    /// <summary>本地库里的团队列表原文 → state；没有、不是成功信封或解不出全量 state 时返回 null（当作没有缓存）。</summary>
    private static DsbotModels.State? DecodeCachedTeamState(string? stateJson) =>
        DsbotApi.ParseResponse(200, stateJson ?? string.Empty) is DsbotApi.Result.Ok ok
            ? DsbotModels.DecodeState(ok.Value)
            : null;

    /// <summary>
    /// 不可达后自动重连（offline-auto-reconnect）：按指数退避（1 秒起步、封顶 60 秒）定时探测；恢复可达才重走
    /// 完整连接（建会话、会话检查、feed），仍不可达就只更新原因继续等。手动重试或重新加载会另起代际，
    /// 这个循环随旧代际的取消令牌一起作废，退避计数也随之归零。
    /// </summary>
    private async Task RunOfflineRetryAsync(ulong gen, string cleanUrl, CancellationToken ct)
    {
        while (IsCurrentGeneration(gen, ct))
        {
            long delay;
            lock (_stateLock)
            {
                if (_generation != gen || _isSuspended) return;
                delay = FeedSync.DefaultBackoffMs(_offlineAttempt);
                _offlineAttempt++;
            }
            try
            {
                await _sleepMs(delay, ct).ConfigureAwait(false);
            }
            catch (OperationCanceledException)
            {
                return;
            }
            if (!IsCurrentGeneration(gen, ct)) return;

            var scopedProbe = new OriginScopedHttpTransport(cleanUrl, _probeTransport, _cookieStore);
            var gate = await CheckGateAsync(cleanUrl, scopedProbe, allowRetryOn401: false, ct).ConfigureAwait(false);
            if (!IsCurrentGeneration(gen, ct)) return;
            if (gate.Kind != GateOutcomeKind.Unreachable)
            {
                // 恢复可达（已能拿到 HTTP 响应）：重走完整连接，由它判定会话是否有效
                LaunchConnect(cleanUrl, preserveSyncCursor: false, skipInitialProbe: false);
                return;
            }
            // 仍不可达：原因变了才更新界面（例如从「连接被拒绝」变成「连接超时」）
            EnterOfflineForGen(gen, cleanUrl, gate.Reason ?? ProbeFailureReason.Other);
        }
    }

    private async Task<GateOutcome> CheckGateAsync(
        string cleanUrl,
        OriginScopedHttpTransport transport,
        bool allowRetryOn401,
        CancellationToken ct)
    {
        try
        {
            var resp = await transport.SendAsync(new HttpRequestSpec("GET", cleanUrl, []), ct).ConfigureAwait(false);
            if (resp.StatusCode == 403) return new GateOutcome(GateOutcomeKind.ForbiddenHost);
            if (resp.StatusCode == 401)
            {
                if (allowRetryOn401 && _cookieStore.HasAuthCookies(cleanUrl))
                {
                    return await CheckGateAsync(cleanUrl, transport, allowRetryOn401: false, ct).ConfigureAwait(false);
                }
                return new GateOutcome(GateOutcomeKind.AuthExpired);
            }
            return new GateOutcome(GateOutcomeKind.Ok);
        }
        catch (Exception ex)
        {
            return new GateOutcome(GateOutcomeKind.Unreachable, ProbeFailure.Classify(ex));
        }
    }

    private async Task<GateOutcomeKind?> RefreshVersionAndCapabilitiesAsync(
        OriginScopedHttpTransport apiTransport,
        string cleanUrl,
        ulong gen,
        CancellationToken ct)
    {
        var updateRes = await SafeCallBotAsync(apiTransport, cleanUrl, "update-check", "{}", ct).ConfigureAwait(false);
        if (!IsCurrentGeneration(gen, ct)) return null;
        switch (updateRes)
        {
            case DsbotApi.Result.Ok ok:
                lock (_stateLock)
                {
                    if (_generation == gen) _lastRemoteVersion = DsbotVersions.FromUpdateCheck(ok.Value);
                }
                break;
            case DsbotApi.Result.Failure { Reason: DsbotApi.Reason.AuthExpired }:
                return GateOutcomeKind.AuthExpired;
            case DsbotApi.Result.Failure { Reason: DsbotApi.Reason.ForbiddenHost }:
                return GateOutcomeKind.ForbiddenHost;
        }

        var helloRes = await SafeCallBotAsync(apiTransport, cleanUrl, "hello", DsbotHello.RequestPayload, ct).ConfigureAwait(false);
        if (!IsCurrentGeneration(gen, ct)) return null;
        if (helloRes is DsbotApi.Result.Failure { Reason: DsbotApi.Reason.AuthExpired }) return GateOutcomeKind.AuthExpired;
        if (helloRes is DsbotApi.Result.Failure { Reason: DsbotApi.Reason.ForbiddenHost }) return GateOutcomeKind.ForbiddenHost;

        var caps = Capabilities.From(helloRes);
        DsbotVersions.Remote? remote;
        lock (_stateLock)
        {
            if (_generation != gen) return null;
            _capabilities = caps;
            remote = _lastRemoteVersion;
        }
        var banner = DsbotVersions.Banner(remote, caps);
        UpdateSnapshotForGen(gen, s => s with { Capabilities = caps, VersionBanner = banner });
        return null;
    }

    private async Task<LoopControl> HandleFeedFrameAsync(
        SseParser.Frame frame,
        OriginScopedHttpTransport apiTransport,
        string cleanUrl,
        ulong gen,
        CancellationToken ct)
    {
        switch (frame.Event)
        {
            case "hello":
                {
                    var hello = DsbotHello.DecodeFeedHello(frame.Data);
                    if (hello is not null)
                    {
                        bool shouldReread;
                        lock (_stateLock) shouldReread = _capabilities.ShouldReread(hello);
                        if (shouldReread)
                        {
                            var abort = await RefreshVersionAndCapabilitiesAsync(apiTransport, cleanUrl, gen, ct).ConfigureAwait(false);
                            if (!IsCurrentGeneration(gen, ct)) return LoopControl.StopLoop;
                            if (abort == GateOutcomeKind.AuthExpired) { SetAuthExpiredScreenForGen(gen, cleanUrl); return LoopControl.StopLoop; }
                            if (abort == GateOutcomeKind.ForbiddenHost) { SetForbiddenHostScreenForGen(gen, cleanUrl); return LoopControl.StopLoop; }
                        }

                        string? currentRev;
                        lock (_stateLock) currentRev = _localRevision;
                        if (hello.Revision != currentRev)
                        {
                            var ctrl = await FetchStateAsync(apiTransport, cleanUrl, gen, ct).ConfigureAwait(false);
                            if (ctrl == LoopControl.StopLoop) return LoopControl.StopLoop;
                        }
                        else
                        {
                            MarkOnlineForGen(gen);
                        }

                        // notices (boot, seq) 游标处理：同一 boot 重连补齐、重启 reset 重拉 state
                        NoticeCursor.HelloAction noticeAction;
                        bool canFetchNotices;
                        lock (_stateLock)
                        {
                            noticeAction = _noticeCursor.OnHello(hello.Boot, hello.Seq);
                            canFetchNotices = _capabilities.Has("notices");
                        }
                        if (noticeAction is NoticeCursor.HelloAction.Reset)
                        {
                            var ctrl = await FetchStateAsync(apiTransport, cleanUrl, gen, ct).ConfigureAwait(false);
                            if (ctrl == LoopControl.StopLoop) return LoopControl.StopLoop;
                        }
                        else if (noticeAction is NoticeCursor.HelloAction.Fill fill && canFetchNotices)
                        {
                            var payload = $"{{\"boot\":{JsonString.Of(fill.Boot)},\"since\":{fill.Since}}}";
                            var noticeRes = await SafeCallBotAsync(apiTransport, cleanUrl, "notices", payload, ct).ConfigureAwait(false);
                            if (!IsCurrentGeneration(gen, ct)) return LoopControl.StopLoop;
                            if (noticeRes is DsbotApi.Result.Ok ok && Notices.DecodeBatch(ok.Value) is { } batch)
                            {
                                NoticeCursor.BatchResult batchResult;
                                lock (_stateLock) batchResult = _noticeCursor.OnBatch(batch);
                                if (batchResult.Refetch)
                                {
                                    var ctrl = await FetchStateAsync(apiTransport, cleanUrl, gen, ct).ConfigureAwait(false);
                                    if (ctrl == LoopControl.StopLoop) return LoopControl.StopLoop;
                                }
                                else if (batchResult.Fresh.Count > 0)
                                {
                                    TryEmitNoticeBannerForGen(gen, batchResult.Fresh);
                                }
                            }
                        }

                        // DS-Bot 0.4.3：仅在 hello.Resumed != true 时通知重拉当前聊天页
                        if (hello.NeedsChatReload && IsCurrentGeneration(gen, ct))
                        {
                            _onChatReloadRequired?.Invoke();
                        }
                    }
                    else
                    {
                        var ctrl = await FetchStateAsync(apiTransport, cleanUrl, gen, ct).ConfigureAwait(false);
                        if (ctrl == LoopControl.StopLoop) return LoopControl.StopLoop;
                        if (IsCurrentGeneration(gen, ct)) _onChatReloadRequired?.Invoke();
                    }
                    return LoopControl.ContinueLoop;
                }
            case "notice":
                {
                    if (Notices.Decode(DshJson.Parse(frame.Data)) is { } notice)
                    {
                        bool accepted;
                        lock (_stateLock) accepted = _noticeCursor.OnLiveNotice(notice);
                        if (accepted) TryEmitNoticeBannerForGen(gen, [notice]);
                    }
                    MarkOnlineForGen(gen);
                    return LoopControl.ContinueLoop;
                }
            case "revision":
                {
                    var remoteRev = DshJson.Parse(frame.Data)?.AsObject?.GetScalar("revision");
                    string? currentRev;
                    lock (_stateLock) currentRev = _localRevision;
                    if (remoteRev is not null && remoteRev == currentRev)
                    {
                        MarkOnlineForGen(gen);
                        return LoopControl.ContinueLoop;
                    }
                    return await FetchStateAsync(apiTransport, cleanUrl, gen, ct).ConfigureAwait(false);
                }
            case "live":
                return await FetchStateAsync(apiTransport, cleanUrl, gen, ct).ConfigureAwait(false);
            // 群聊的 feed 不推用户消息，只推 room {roomId} 信号（live-sync-043）：已打开群聊的界面据此做一次增量刷新
            case "message":
            case "stream":
            case "room":
                {
                    if (!IsCurrentGeneration(gen, ct)) return LoopControl.StopLoop;
                    var sid = DshJson.Parse(frame.Data)?.AsObject?.GetNonEmptyString("sessionId");
                    _onChatEvent?.Invoke(new ChatFeedEvent(sid, frame.Event, frame.Data));
                    MarkOnlineForGen(gen);
                    return LoopControl.ContinueLoop;
                }
            default:
                MarkOnlineForGen(gen);
                return LoopControl.ContinueLoop;
        }
    }

    private async Task<LoopControl> FetchStateAsync(
        OriginScopedHttpTransport apiTransport,
        string cleanUrl,
        ulong gen,
        CancellationToken ct)
    {
        string? since;
        string? live;
        string? modelsKey;
        lock (_stateLock)
        {
            if (_generation != gen) return LoopControl.StopLoop;
            since = _localRevision;
            live = _liveKey;
            modelsKey = DsbotModels.ModelsKey(_lastState?.Raw);
        }

        var payload = DsbotModels.StatePayload(since, live, modelsKey);
        var (res, rawBody) = await CallBotRawAsync(apiTransport, cleanUrl, "state", payload, ct).ConfigureAwait(false);
        if (!IsCurrentGeneration(gen, ct)) return LoopControl.StopLoop;

        switch (res)
        {
            case DsbotApi.Result.Failure { Reason: DsbotApi.Reason.AuthExpired }:
                SetAuthExpiredScreenForGen(gen, cleanUrl);
                return LoopControl.StopLoop;
            case DsbotApi.Result.Failure { Reason: DsbotApi.Reason.ForbiddenHost }:
                SetForbiddenHostScreenForGen(gen, cleanUrl);
                return LoopControl.StopLoop;
            case DsbotApi.Result.Ok ok:
                if (DsbotModels.DecodeState(ok.Value) is { } full)
                {
                    lock (_stateLock)
                    {
                        if (_generation != gen) return LoopControl.StopLoop;
                        _lastState = full;
                        _localRevision = full.Revision;
                        if (full.LiveKey is not null) _liveKey = full.LiveKey;
                    }
                    // offline-viewing：每次全量 state 整份写库，供不可达时回填团队列表
                    _offlineCache?.SaveState(HarnessUrl.CanonicalOrigin(cleanUrl), rawBody);
                    ApplyStateForGen(gen, full, online: true);
                }
                else if (DsbotModels.DecodeStateDelta(ok.Value) is { } delta)
                {
                    DsbotModels.State? updated = null;
                    lock (_stateLock)
                    {
                        if (_generation != gen) return LoopControl.StopLoop;
                        if (delta.Revision is not null) _localRevision = delta.Revision;
                        if (delta.LiveKey is not null) _liveKey = delta.LiveKey;
                        if (_lastState is not null)
                        {
                            _lastState = DsbotModels.MergeDelta(_lastState, delta);
                            updated = _lastState;
                        }
                    }
                    if (updated is not null) ApplyStateForGen(gen, updated, online: true);
                    else MarkOnlineForGen(gen);
                }
                else
                {
                    MarkOnlineForGen(gen);
                }
                return LoopControl.ContinueLoop;
            default:
                return LoopControl.ContinueLoop;
        }
    }

    private static async Task<DsbotApi.Result> SafeCallBotAsync(
        IHttpTransport transport,
        string cleanUrl,
        string endpoint,
        string payloadJson,
        CancellationToken ct) =>
        (await CallBotRawAsync(transport, cleanUrl, endpoint, payloadJson, ct).ConfigureAwait(false)).Result;

    /// <summary>POST /api/bot 并带回应答原文（原文供离线缓存保存团队列表）；任何异常都归为没有 HTTP 状态的网络失败。</summary>
    private static async Task<(DsbotApi.Result Result, string? RawBody)> CallBotRawAsync(
        IHttpTransport transport,
        string cleanUrl,
        string endpoint,
        string payloadJson,
        CancellationToken ct)
    {
        try
        {
            var response = await transport.SendAsync(DsbotTransportClient.BuildBotRequest(cleanUrl, endpoint, payloadJson), ct).ConfigureAwait(false);
            var rawBody = response.BodyText;
            return (DsbotApi.ParseResponse(response.StatusCode, rawBody, response.Header("Allow")), rawBody);
        }
        catch
        {
            return (new DsbotApi.Result.Failure(null, DsbotApi.Reason.Network), null);
        }
    }

    private void TryEmitNoticeBannerForGen(ulong gen, IReadOnlyList<Notices.Notice> fresh)
    {
        if (!_noticesEnabled()) return;
        string? currentTarget;
        lock (_stateLock) currentTarget = _currentTarget;
        var picked = Notices.PickBanner(fresh, currentTarget);
        if (picked is null) return;
        var text = Notices.Banner(picked);
        var target = Notices.Target(picked);
        UpdateSnapshotForGen(gen, s =>
        {
            _noticeId++;
            return s with { NoticeBanner = new NoticeBanner(_noticeId, text, target) };
        });
    }

    public void SetStateDecorator(Func<DshJsonObject, DshJsonObject>? decorator)
    {
        lock (_stateLock) _stateDecorator = decorator;
    }

    public void ReemitState()
    {
        DsbotModels.State? current;
        ulong gen;
        bool offlineViewing;
        lock (_stateLock)
        {
            current = _lastState;
            gen = _generation;
            offlineViewing = _snapshot.OfflineViewing;
        }
        if (current is not null) ApplyStateForGen(gen, current, online: !offlineViewing);
    }

    /// <summary>
    /// 把 state 上屏。在线（feed 或在线时的刷新拿到）才标记在线并记下内容所属的源；离线查看期间重新上屏
    /// （例如叠加的乐观补丁增减后）只更新内容，状态仍是离线。
    /// </summary>
    private void ApplyStateForGen(ulong gen, DsbotModels.State state, bool online)
    {
        Func<DshJsonObject, DshJsonObject>? decorator;
        lock (_stateLock) decorator = _stateDecorator;
        var shown = state;
        if (decorator is not null)
        {
            var decoratedRaw = decorator(state.Raw);
            if (!Equals(decoratedRaw, state.Raw) && DsbotModels.DecodeState(decoratedRaw) is { } decoded)
            {
                shown = decoded;
            }
        }
        var team = TeamHome.Assemble(shown);
        var needsYou = NeedsYou.Collect(shown);
        var enterToSend = shown.Raw.GetObject("prefs")?.GetBool("enterToSend") ?? true;
        WindowsSessionSnapshot? emitted = null;
        var wasOnline = false;
        lock (_stateLock)
        {
            if (_generation != gen || _isSuspended) return;
            if (online) _contentOrigin = HarnessUrl.CanonicalOrigin(_activeCleanUrl ?? string.Empty);
            var next = _snapshot with
            {
                Screen = WindowsScreenKind.Connected,
                Status = online ? WindowsConnectionStatus.Online : _snapshot.Status,
                StateRevision = online ? state.Revision : _snapshot.StateRevision,
                LiveKey = online ? (state.LiveKey ?? _snapshot.LiveKey) : _snapshot.LiveKey,
                BotCount = shown.Bots.Count,
                RoomCount = shown.Rooms.Count,
                Team = team,
                StateRaw = shown.Raw,
                NeedsYouSummary = needsYou,
                EnterToSend = enterToSend
            };
            if (!Equals(next, _snapshot))
            {
                wasOnline = _snapshot.Status == WindowsConnectionStatus.Online;
                _snapshot = next;
                emitted = next;
            }
        }
        if (emitted is null) return;
        _onSnapshot?.Invoke(emitted);
        // 恢复在线（含带着排队消息启动后第一次连上）：按先后补发离线期间排队的消息
        NoteBackOnline(wasOnline, emitted);
    }

    private void MarkOnlineForGen(ulong gen) =>
        UpdateSnapshotForGen(gen, s => s with
        {
            Screen = WindowsScreenKind.Connected,
            Status = WindowsConnectionStatus.Online,
            StateRevision = _localRevision,
            LiveKey = _liveKey,
            OfflineViewing = false
        });

    /// <summary>
    /// 请求头整理失败（本地 cookie 内容非法）时的错误页。这不是 harness 不可达，状态仍是已断开，也不自动重连
    /// （不可达的错误页与离线查看走 EnterOfflineForGen）。
    /// </summary>
    private void SetErrorScreenForGen(ulong gen, string cleanUrl, ProbeFailureReason reason) =>
        UpdateSnapshotForGen(gen, s => s with
        {
            CleanUrl = cleanUrl,
            Screen = WindowsScreenKind.Error,
            Status = WindowsConnectionStatus.Disconnected,
            ErrorReason = reason,
            ErrorHint = ConnectionCopy.ErrorHint(cleanUrl),
            VersionBanner = null,
            OfflineViewing = false
        });

    private void SetAuthExpiredScreenForGen(ulong gen, string cleanUrl) =>
        UpdateSnapshotForGen(gen, s => s with
        {
            CleanUrl = cleanUrl,
            Screen = WindowsScreenKind.AuthExpired,
            Status = WindowsConnectionStatus.AuthExpired,
            VersionBanner = null,
            OfflineViewing = false
        });

    private void SetForbiddenHostScreenForGen(ulong gen, string cleanUrl) =>
        UpdateSnapshotForGen(gen, s => s with
        {
            CleanUrl = cleanUrl,
            Screen = WindowsScreenKind.ForbiddenHost,
            Status = WindowsConnectionStatus.ForbiddenHost,
            VersionBanner = null,
            OfflineViewing = false
        });

    // ---- 离线发送队列的排队与补发（windows-offline-send-queue）----

    /// <summary>一条在跑的连接：代际、它的取消令牌与这条连接的传输通道（补发只走认领时那条连接）。</summary>
    private readonly record struct ActiveConnection(ulong Gen, CancellationToken Ct, OriginScopedHttpTransport Transport, string CleanUrl);

    /// <summary>
    /// 离线查看期间把一条文字消息排进本地队列（请求不发出，联网后自动补发）。队列已满或没有队列时返回 false。
    /// 入队时刚好已经恢复在线（界面判断离线与真正入队之间连上了）：不让这一行等到下一次上线。
    /// </summary>
    public async Task<bool> QueueOfflineSendAsync(SendQueue.Draft draft, CancellationToken cancellationToken = default)
    {
        var queue = _sendQueue;
        if (queue is null) return false;
        var queued = await Task.Run(() => queue.Enqueue(draft) is not null, cancellationToken).ConfigureAwait(false);
        if (queued && CurrentSnapshot.Status == WindowsConnectionStatus.Online) StartQueuedSendFlushIfIdle();
        return queued;
    }

    /// <summary>当前源的队列已到上限：新消息不再入队（界面据此保留输入内容并提示）。</summary>
    public bool SendQueueIsFull => _sendQueue?.IsFull ?? false;

    /// <summary>队列有写库失败：之后的行只在本次进程内保留（界面据此提示）。</summary>
    public bool SendQueueStorageFailed => _sendQueue?.StorageFailed ?? false;

    /// <summary>
    /// 当前源里某个聊天的队列行，界面映射成发送箱行显示。排队、补发中、已发送待确认与未发送的行都在，
    /// 所以补发与重试期间界面始终看得到它们。
    /// </summary>
    public IReadOnlyList<SendQueue.Row> QueuedSendRows(string chatKey) => _sendQueue?.Rows(chatKey) ?? [];

    /// <summary>删除一条队列行（排队、已发送或未发送）；发送中的行删不掉。</summary>
    public bool DeleteQueuedSend(long outboxId) => _sendQueue?.Remove(outboxId) ?? false;

    /// <summary>取出一条未发送的队列行并移出队列：界面把它放回内存发送箱，按在线流程重发。</summary>
    public SendQueue.Row? TakeQueuedSendForRetry(long outboxId) => _sendQueue?.TakeFailed(outboxId);

    /// <summary>
    /// 在跑的连接的传输通道与基准地址；没有在跑的连接（已停止、睡眠中、还没连上）时为 null。
    /// 像素聊天面板的发送与群聊增量刷新据此判断请求发不发得出去，不往已经停掉的连接上发。
    /// </summary>
    private (IHttpTransport Transport, string CleanUrl)? ActiveEndpoint()
    {
        lock (_stateLock)
        {
            if (_isSuspended || _activeCts is not { IsCancellationRequested: false }
                || _activeApiTransport is not { } transport || _activeCleanUrl is not { } cleanUrl)
            {
                return null;
            }
            return (transport, cleanUrl);
        }
    }

    /// <summary>当前连接；没有在跑的连接（已停止、睡眠中）时为 null。</summary>
    private ActiveConnection? CurrentConnection()
    {
        lock (_stateLock)
        {
            if (_isSuspended || _activeCts is not { IsCancellationRequested: false } cts
                || _activeApiTransport is not { } transport || _activeCleanUrl is not { } cleanUrl)
            {
                return null;
            }
            return new ActiveConnection(_generation, cts.Token, transport, cleanUrl);
        }
    }

    /// <summary>队列每次变化：快照里的排队条数跟着更新，并通知界面重画发送箱（回调线程不固定，界面自行切回 UI 线程）。</summary>
    private void OnSendQueueChanged()
    {
        var queued = _sendQueue?.QueuedCount ?? 0;
        UpdateSnapshot(s => s.QueuedSends == queued ? s : s with { QueuedSends = queued });
        _onSendQueueChanged?.Invoke();
    }

    /// <summary>恢复在线（含带着排队消息启动后第一次连上）：补发退避归零，开始一轮补发。</summary>
    private void NoteBackOnline(bool wasOnline, WindowsSessionSnapshot emitted)
    {
        if (wasOnline || emitted.Status != WindowsConnectionStatus.Online) return;
        Interlocked.Exchange(ref _flushAttempt, 0);
        StartQueuedSendFlush();
    }

    /// <summary>
    /// 开始（或继续）补发：同一时刻只有一个补发循环；已有循环在跑（上一条还没回来）时只留一个标记，
    /// 请它结束后再看一眼队列——恢复在线时的那次要求不能丢，否则迟到的不成功结果会让剩余的行一直等到下一次上线。
    /// </summary>
    private void StartQueuedSendFlush()
    {
        if (_sendQueue is null) return;
        if (Interlocked.CompareExchange(ref _flushing, 1, 0) == 0)
        {
            _ = Task.Run(FlushQueuedSendsAsync, CancellationToken.None);
            return;
        }
        Volatile.Write(ref _flushRerun, 1);
    }

    /// <summary>
    /// 入队后调用：没有循环在跑才开始。已经在跑的循环会接着认领新行；它要是正因网络失败或会话失效停下来，
    /// 这里不能催它立刻重来（那会绕过退避、把下一条也变成未发送）——剩下的行交给排定的重试或下次恢复在线。
    /// </summary>
    private void StartQueuedSendFlushIfIdle()
    {
        if (_sendQueue is null || Volatile.Read(ref _flushing) != 0) return;
        StartQueuedSendFlush();
    }

    /// <summary>
    /// 按先后逐条补发：认领最早的排队行（先落盘为发送中）再发请求。已受理或被服务器拒绝只影响这一条，继续下一条；
    /// 网络失败把当前这条转未发送后停止本轮，连接仍在时稍后按退避重试；会话失效则等恢复在线再继续。
    /// 只在状态为在线、且有在跑的连接时才发请求：认领后才发现连接已经没了（离线、睡眠、停止），这一行还没发出，放回排队。
    /// </summary>
    private async Task FlushQueuedSendsAsync()
    {
        var queue = _sendQueue!;
        var exitedEmpty = false;
        try
        {
            while (true)
            {
                var row = queue.ClaimNext();
                if (row is null)
                {
                    exitedEmpty = true;
                    return;
                }
                var connection = CurrentConnection();
                if (connection is null || CurrentSnapshot.Status != WindowsConnectionStatus.Online)
                {
                    queue.Requeue(row.Id);
                    return;
                }
                var outcome = await SendQueuedRowAsync(row, connection.Value).ConfigureAwait(false);
                if (outcome == SendOutcome.Sent) queue.MarkSent(row.Id);
                else queue.MarkFailed(row.Id);
                if (outcome is SendOutcome.Sent or SendOutcome.Rejected) continue;
                // 网络失败：连接可能又断了，本轮停止；连接仍在时稍后重试补发其余排队消息
                if (outcome == SendOutcome.ConnectionLost) ScheduleFlushRetry();
                // 会话失效、Host 未受信任：等用户重新认证后恢复在线再继续
                return;
            }
        }
        finally
        {
            Volatile.Write(ref _flushing, 0);
            // 在途期间又要求过补发（例如恢复在线时上一条还没回来）：队列里可能还有行，再看一眼。
            // 因为队列空了而结束的那一轮，在交出「在途」标记之后再核对一次：刚入队的那行可能落在
            // 「最后一次认领」与「入队后看有没有循环在跑」之间，谁都没管它。
            var again = Interlocked.Exchange(ref _flushRerun, 0) != 0
                || (exitedEmpty && queue.QueuedCount > 0 && CurrentSnapshot.Status == WindowsConnectionStatus.Online);
            if (again) StartQueuedSendFlush();
        }
    }

    private static async Task<SendOutcome> SendQueuedRowAsync(SendQueue.Row row, ActiveConnection connection)
    {
        var (res, _) = await CallBotRawAsync(
            connection.Transport, connection.CleanUrl, "send", BotChatApi.SendPayload(row.SessionId, row.Text), connection.Ct).ConfigureAwait(false);
        // CallBotRawAsync 把一切异常（含连接被取消）归为没有 HTTP 状态的网络失败
        return OutcomeOf(res);
    }

    /// <summary>
    /// 一次补发请求的结果归类：传输层失败与 5xx 是连接问题（稍后重试其余行）；401 / 403 要等重新认证；
    /// 服务器拒绝与其余 4xx 只影响这一条。
    /// </summary>
    private static SendOutcome OutcomeOf(DsbotApi.Result res) => res switch
    {
        DsbotApi.Result.Ok => SendOutcome.Sent,
        DsbotApi.Result.BotError => SendOutcome.Rejected,
        DsbotApi.Result.Failure { Status: null or >= 500 } => SendOutcome.ConnectionLost,
        DsbotApi.Result.Failure { Status: 401 or 403 } => SendOutcome.Blocked,
        _ => SendOutcome.Rejected
    };

    /// <summary>
    /// 补发被网络失败打断：仍有一条在跑的连接时按退避（1 秒起步、封顶 60 秒）排定一次重试。
    /// 没有在跑的连接（已离线、睡眠）就不排定，等下次恢复在线；连接已经换过新的，则由恢复在线那次触发。
    /// </summary>
    private void ScheduleFlushRetry()
    {
        var connection = CurrentConnection();
        if (connection is null) return;
        var current = connection.Value;
        var delay = FeedSync.DefaultBackoffMs(Interlocked.Increment(ref _flushAttempt) - 1);
        _ = Task.Run(async () =>
        {
            try
            {
                await _sleepMs(delay, current.Ct).ConfigureAwait(false);
            }
            catch (OperationCanceledException)
            {
                return;
            }
            if (IsCurrentGeneration(current.Gen, current.Ct)) StartQueuedSendFlush();
        }, CancellationToken.None);
    }

    private void UpdateSnapshot(Func<WindowsSessionSnapshot, WindowsSessionSnapshot> transform)
    {
        WindowsSessionSnapshot? emitted = null;
        var wasOnline = false;
        lock (_stateLock)
        {
            var next = transform(_snapshot);
            if (!Equals(next, _snapshot))
            {
                wasOnline = _snapshot.Status == WindowsConnectionStatus.Online;
                _snapshot = next;
                emitted = next;
            }
        }
        if (emitted is null) return;
        _onSnapshot?.Invoke(emitted);
        NoteBackOnline(wasOnline, emitted);
    }

    private void UpdateSnapshotForGen(ulong gen, Func<WindowsSessionSnapshot, WindowsSessionSnapshot> transform)
    {
        WindowsSessionSnapshot? emitted = null;
        var wasOnline = false;
        lock (_stateLock)
        {
            if (_generation != gen || _isSuspended) return;
            var next = transform(_snapshot);
            if (!Equals(next, _snapshot))
            {
                wasOnline = _snapshot.Status == WindowsConnectionStatus.Online;
                _snapshot = next;
                emitted = next;
            }
        }
        if (emitted is null) return;
        _onSnapshot?.Invoke(emitted);
        NoteBackOnline(wasOnline, emitted);
    }
}
