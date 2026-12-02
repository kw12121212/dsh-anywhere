using System.Net.Http;
using System.Text;
using Dsh.Core;

namespace Dsh.App;

/// <summary>
/// 诊断上报直连发送器（仅向用户配置的 https 端点 POST JSON，不带 cookie、不重定向、不抛异常）。
/// </summary>
public sealed class WindowsDiagnosticsSender : IDisposable
{
    private readonly HttpClient _client;

    public WindowsDiagnosticsSender()
    {
        var handler = new SocketsHttpHandler
        {
            UseCookies = false,
            AllowAutoRedirect = false,
            ConnectTimeout = TimeSpan.FromSeconds(10)
        };
        _client = new HttpClient(handler)
        {
            Timeout = TimeSpan.FromSeconds(15)
        };
    }

    public async Task<DiagSendOutcome> SendAsync(string target, string bodyJson, CancellationToken cancellationToken = default)
    {
        try
        {
            using var req = new HttpRequestMessage(HttpMethod.Post, target)
            {
                Content = new StringContent(bodyJson, Encoding.UTF8, "application/json")
            };
            using var resp = await _client.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, cancellationToken).ConfigureAwait(false);
            var code = (int)resp.StatusCode;
            if (code is >= 200 and < 300) return DiagSendOutcome.Delivered;
            if (code is >= 400 and < 500) return DiagSendOutcome.Rejected;
            return DiagSendOutcome.Failed;
        }
        catch
        {
            return DiagSendOutcome.Failed;
        }
    }

    public void Dispose() => _client.Dispose();
}
