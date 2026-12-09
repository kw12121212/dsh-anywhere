namespace Dsh.Core;

public enum WindowsConnectionStatus
{
    Connecting,
    Online,
    Reconnecting,
    Disconnected,
    AuthExpired,
    ForbiddenHost,
    /// <summary>harness 不可达（offline-viewing）：显示的是上次同步的内容，后台按指数退避自动重连。</summary>
    Offline
}

public enum WindowsScreenKind
{
    Setup,
    Connecting,
    Connected,
    Error,
    AuthExpired,
    ForbiddenHost
}

/// <summary>
/// 连接、错误页与 URL 校验固定文案（不含原始输入、token 或 cookie；遵循 security-secrets/no-input-echo-errors）。
/// </summary>
public static class ConnectionCopy
{
    public static string UrlErrorText(HarnessUrl.ErrorCategory category) => category switch
    {
        HarnessUrl.ErrorCategory.Empty => I18n.Tr("请输入远程 harness 地址", "Enter a remote harness URL"),
        HarnessUrl.ErrorCategory.NotAbsolute => I18n.Tr("请输入以 http:// 或 https:// 开头的完整地址", "Enter a full URL starting with http:// or https://"),
        HarnessUrl.ErrorCategory.UnsupportedScheme => I18n.Tr("仅支持 http:// 或 https:// 协议地址", "Only http:// and https:// URLs are supported"),
        HarnessUrl.ErrorCategory.Malformed => I18n.Tr("地址格式不正确，请检查主机名与端口", "Invalid URL format; check the host and port"),
        _ => I18n.Tr("地址格式不正确", "Invalid URL format")
    };

    public static string StatusText(WindowsConnectionStatus status) => status switch
    {
        WindowsConnectionStatus.Connecting => I18n.Tr("连接中", "Connecting"),
        WindowsConnectionStatus.Online => I18n.Tr("在线", "Online"),
        WindowsConnectionStatus.Reconnecting => I18n.Tr("已断开，正在重连", "Disconnected, reconnecting"),
        WindowsConnectionStatus.Disconnected => I18n.Tr("已断开", "Disconnected"),
        WindowsConnectionStatus.AuthExpired => I18n.Tr("需要重新认证", "Re-authentication required"),
        WindowsConnectionStatus.ForbiddenHost => I18n.Tr("Host 未受信任", "Untrusted host"),
        WindowsConnectionStatus.Offline => I18n.Tr("离线", "Offline"),
        _ => ""
    };

    public static string ErrorTitle(ProbeFailureReason reason) => reason switch
    {
        ProbeFailureReason.Dns => I18n.Tr("无法解析主机名", "Unable to resolve host"),
        ProbeFailureReason.Refused => I18n.Tr("连接被拒绝", "Connection refused"),
        ProbeFailureReason.Timeout => I18n.Tr("连接超时", "Connection timed out"),
        ProbeFailureReason.Tls => I18n.Tr("安全连接（TLS）失败", "TLS connection failed"),
        _ => I18n.Tr("无法连接到远程服务", "Unable to connect to remote service")
    };

    public static string ErrorHint(string cleanUrl) =>
        SetupCheck.IsTailnetUrl(cleanUrl)
            ? I18n.Tr("请确认系统 Tailscale 客户端已连接，并且远端 dsh 服务正在运行。", "Make sure the system Tailscale client is connected and dsh is running.")
            : I18n.Tr("请确认远程地址正确，且远端 dsh 服务正在运行。", "Check that the address is correct and dsh is running.");

    public static string VersionBannerText(string dsBot, string dsh) =>
        I18n.Tr(
            $"远端版本（DS-Bot {dsBot} / dsh {dsh}）与已测基准（DS-Bot {DsbotVersions.BaselineDsBot} / dsh {DsbotVersions.BaselineDsh}）不一致，部分功能可能受限，当前连接仍尽力可用。",
            $"Remote version (DS-Bot {dsBot} / dsh {dsh}) differs from tested baseline (DS-Bot {DsbotVersions.BaselineDsBot} / dsh {DsbotVersions.BaselineDsh}); some features may be limited.");

    public static string ForbiddenHostHint(string? cleanUrl)
    {
        var host = cleanUrl is not null ? HarnessUrl.HostHeader(cleanUrl) : null;
        return host is not null
            ? I18n.Tr(
                $"远端拒绝了主机名 {host}（HTTP 403）。请在 DSH 主机启动参数中将其加入 --trusted-host 白名单后重试。",
                $"Remote rejected host {host} (HTTP 403). Add it to --trusted-host on the DSH host and retry.")
            : I18n.Tr(
                "远端拒绝了当前访问主机名（HTTP 403）。请在 DSH 主机配置 --trusted-host 白名单后重试。",
                "Remote rejected the current host (HTTP 403). Add it to --trusted-host on the DSH host and retry.");
    }
}
