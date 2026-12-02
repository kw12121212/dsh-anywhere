namespace Dsh.Core;

/// <summary>
/// Bot 浏览器纯逻辑（与 BotBrowser.kt / BotBrowser.swift 对齐）：
/// 宿主能力与持有状态派生、Web 宿主双守卫降级、browser-frame 10 MiB 上限解码与脱敏、
/// 单飞+代际防过期+host-off 停轮询的 PollController 调度状态机。
/// </summary>
public static class BotBrowser
{
    public const int PollIntervalMs = 2_000;
    public const int MaxFrameBytes = 10 * 1024 * 1024;

    public enum HoldState { BotUsing, WaitingHandoff, UserTakenOver, Stopped }

    public sealed record HoldInfo(HoldState State, string? By, string? Reason, string? Note, string? CallId, string? SessionId);

    public sealed record HostInfo(bool Enabled, bool SupportsTakeover, bool IsWebHost);

    public sealed record Controls(bool CanTakeover, bool CanGiveBack, bool CanStop, bool DesktopOnlyHint);

    /// <summary>内存画面快照；ToString 不输出 URL/标题/图像字节以防日志泄露。</summary>
    public sealed record Frame(string Mime, byte[] Bytes, string Url, string Title)
    {
        public override string ToString() => $"BrowserFrame({Mime}, {Bytes.Length} bytes)";
    }

    public static HostInfo DecodeHost(DshJsonObject? state)
    {
        var b = state?.GetObject("browser");
        if (b is null) return new HostInfo(false, false, false);
        var enabled = b.GetBool("enabled") != false;
        var hostKind = b.GetNonEmptyString("host") ?? b.GetNonEmptyString("mode") ?? "";
        var isWeb = string.Equals(hostKind, "web", StringComparison.OrdinalIgnoreCase) || b.GetBool("web") == true;
        var canTakeover = b.GetBool("takeover") ?? !isWeb;
        return new HostInfo(enabled, canTakeover && !isWeb, isWeb);
    }

    public static HoldInfo? DecodeHold(DshJsonObject? state, string botId)
    {
        var h = state?.GetObject("browserHolds")?.GetObject(botId);
        if (h is null) return null;
        var rawState = h.GetNonEmptyString("state") ?? "";
        var st = rawState switch
        {
            "waiting" or "handoff" => HoldState.WaitingHandoff,
            "user" or "taken-over" or "takeover" => HoldState.UserTakenOver,
            "stopped" => HoldState.Stopped,
            _ => HoldState.BotUsing
        };
        return new HoldInfo(st, h.GetNonEmptyString("by"), h.GetNonEmptyString("reason"), h.GetNonEmptyString("note"), h.GetNonEmptyString("callId"), h.GetNonEmptyString("sessionId"));
    }

    /// <summary>Web 宿主双守卫降级：接管与交还置灰提示在桌面应用中操作，停止始终可用。</summary>
    public static Controls DeriveControls(HostInfo host, HoldInfo? hold)
    {
        if (!host.Enabled) return new Controls(false, false, false, false);
        var desktopOnly = host.IsWebHost || !host.SupportsTakeover;
        var canTakeover = !desktopOnly && hold?.State != HoldState.UserTakenOver;
        var canGiveBack = !desktopOnly && hold?.State is HoldState.UserTakenOver or HoldState.WaitingHandoff;
        return new Controls(canTakeover, canGiveBack, CanStop: true, DesktopOnlyHint: desktopOnly);
    }

    public static Frame? DecodeFrame(DshJsonValue? value)
    {
        if (value?.AsObject is not { } obj) return null;
        var b64 = obj.GetString("bytes") ?? obj.GetString("data") ?? obj.GetString("image");
        if (string.IsNullOrEmpty(b64)) return null;
        if (b64.StartsWith("data:", StringComparison.OrdinalIgnoreCase))
        {
            var comma = b64.IndexOf(',');
            if (comma >= 0) b64 = b64[(comma + 1)..];
        }
        byte[] bytes;
        try { bytes = Convert.FromBase64String(b64); }
        catch { return null; }
        if (bytes.Length == 0 || bytes.Length > MaxFrameBytes) return null;
        return new Frame(obj.GetNonEmptyString("mime") ?? "image/png", bytes, obj.GetString("url") ?? "", obj.GetString("title") ?? "");
    }

    public static string ErrorHint(string code) => code switch
    {
        "bot/browser-off" => I18n.Tr("此宿主未启用浏览器插件；请在 DSH 团队配置中开启 browserPlugin 后重试。", "Browser plugin is disabled on this host; enable browserPlugin in team config."),
        "bot/not-found" => I18n.Tr("该 Bot 当前未打开浏览器。", "This Bot does not have an open browser."),
        _ => I18n.Tr($"读取浏览器画面失败（{code}）", $"Failed to fetch browser frame ({code})")
    };

    public static string FramePayload(string botId) => $"{{\"botId\":{JsonString.Of(botId)}}}";
    public static string TakeoverPayload(string botId) => $"{{\"botId\":{JsonString.Of(botId)}}}";
    public static string GiveBackPayload(string botId) => $"{{\"botId\":{JsonString.Of(botId)}}}";
    public static string StopPayload(string botId) => $"{{\"botId\":{JsonString.Of(botId)}}}";

    /// <summary>单飞 + 代际防过期 + host-off 自动停轮询控制器。</summary>
    public sealed class PollController
    {
        private bool _visible;
        private bool _online;
        private bool _hostOff;
        private bool _inFlight;
        private long _generation;

        public bool ShouldPoll => _visible && _online && !_hostOff && !_inFlight;

        public void SetVisible(bool visible)
        {
            if (_visible == visible) return;
            _visible = visible;
            _generation++;
            _inFlight = false;
            if (visible) _hostOff = false;
        }

        public void SetOnline(bool online)
        {
            _online = online;
            if (!online) { _generation++; _inFlight = false; }
        }

        public long? TryBeginFetch()
        {
            if (!ShouldPoll) return null;
            _inFlight = true;
            return _generation;
        }

        public bool FinishFetch(long token, bool isHostOff = false)
        {
            if (token != _generation) return false; // 过期结果丢弃
            _inFlight = false;
            if (isHostOff) _hostOff = true;
            return true;
        }
    }
}
