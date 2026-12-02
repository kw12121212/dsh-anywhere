using System.Net.Sockets;

namespace Dsh.Core;

public enum ProbeFailureReason
{
    Dns,
    Refused,
    Timeout,
    Tls,
    Other
}

public readonly record struct ProbeResult(bool Reachable, ProbeFailureReason? Reason = null)
{
    public static ProbeResult ReachableOk() => new(true);
    public static ProbeResult Unreachable(ProbeFailureReason reason) => new(false, reason);
}

/// <summary>
/// 探测失败原因分类（与桌面 classifyNetError、Android ProbeFailure.kt、macOS ProbeFailure 对齐）：
/// App 层把 HttpClient 抛出的异常交给这里分类（异常类型由注入方包装，Core 不引用具体传输栈）。
/// </summary>
public static class ProbeFailure
{
    /// <summary>
    /// 按异常链分类（App 层把 HttpClient 抛出的异常交给这里；TLS 异常按类型名识别，避免 Core 依赖具体传输栈）。
    /// </summary>
    public static ProbeFailureReason Classify(Exception exception)
    {
        for (Exception? e = exception; e is not null; e = e.InnerException)
        {
            var name = e.GetType().Name;
            if (name is "TaskCanceledException" or "TimeoutException" or "OperationCanceledException")
            {
                return ProbeFailureReason.Timeout;
            }
            if (e is SocketException se)
            {
                return se.SocketErrorCode switch
                {
                    SocketError.HostNotFound or SocketError.HostUnreachable or SocketError.NoData => ProbeFailureReason.Dns,
                    SocketError.ConnectionRefused => ProbeFailureReason.Refused,
                    _ => ProbeFailureReason.Other
                };
            }
            if (name is "AuthenticationException" or "SslHandshakeException")
            {
                return ProbeFailureReason.Tls;
            }
        }
        return ProbeFailureReason.Other;
    }
}

/// <summary>
/// 首次设置与设置页「先验证再保存」编排：格式校验与 token 剥离 → 注入式可达性探测
/// （不内置 Tailscale；tailnet 主机仅用于出错提示）。
/// </summary>
public static class SetupCheck
{
    public enum Stage
    {
        Probe
    }

    public enum Hint
    {
        CheckTailscale,
        CheckAddress
    }

    public readonly record struct Result(
        bool Ok,
        string? CleanUrl = null,
        HarnessUrl.ErrorCategory? ErrorCategory = null,
        ProbeFailureReason? UnreachableReason = null)
    {
        public static Result OkResult(string cleanUrl) => new(true, cleanUrl);
        public static Result Invalid(HarnessUrl.ErrorCategory category) => new(false, ErrorCategory: category);
        public static Result UnreachableResult(ProbeFailureReason reason) => new(false, UnreachableReason: reason);
    }

    public static bool IsTailnetUrl(string cleanUrl) =>
        HarnessUrl.ExtractHost(cleanUrl) is { } host && HarnessUrl.IsTailnetHost(host);

    public static Hint ErrorHint(string cleanUrl) =>
        IsTailnetUrl(cleanUrl) ? Hint.CheckTailscale : Hint.CheckAddress;

    public static Result Verify(
        string rawUrl,
        Func<string, ProbeResult> probe,
        Action<Stage>? onStage = null)
    {
        string clean;
        try
        {
            clean = HarnessUrl.Normalize(rawUrl);
        }
        catch (HarnessUrl.ValidationException ex)
        {
            return Result.Invalid(ex.Category);
        }
        onStage?.Invoke(Stage.Probe);
        var probed = probe(clean);
        return probed.Reachable
            ? Result.OkResult(clean)
            : Result.UnreachableResult(probed.Reason ?? ProbeFailureReason.Other);
    }
}
