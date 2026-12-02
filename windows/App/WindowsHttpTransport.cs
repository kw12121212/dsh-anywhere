using System.Net;
using System.Net.Http;
using System.Runtime.CompilerServices;
using System.Text;
using Dsh.Core;

namespace Dsh.App;

/// <summary>
/// Windows 原生 HttpClient 传输实现（SocketsHttpHandler：UseCookies=false、AllowAutoRedirect=false，
/// 直接走系统网络栈，不内置 Tailscale；遵循 windows-app-network-and-storage-boundary）。
/// </summary>
public sealed class WindowsHttpTransport : IHttpTransport, IDisposable
{
    private readonly HttpClient _client;

    public WindowsHttpTransport(TimeSpan timeout)
    {
        var handler = new SocketsHttpHandler
        {
            UseCookies = false,
            AllowAutoRedirect = false,
            ConnectTimeout = TimeSpan.FromSeconds(10),
            PooledConnectionLifetime = TimeSpan.FromMinutes(2)
        };
        _client = new HttpClient(handler)
        {
            Timeout = timeout
        };
    }

    public async Task<HttpResponseSpec> SendAsync(HttpRequestSpec request, CancellationToken cancellationToken = default)
    {
        using var message = BuildMessage(request);
        using var response = await _client.SendAsync(message, HttpCompletionOption.ResponseContentRead, cancellationToken).ConfigureAwait(false);
        var body = await response.Content.ReadAsByteArrayAsync(cancellationToken).ConfigureAwait(false);
        var headers = CollectResponseHeaders(response);
        return new HttpResponseSpec((int)response.StatusCode, headers, body);
    }

    internal static HttpRequestMessage BuildMessage(HttpRequestSpec request)
    {
        var message = new HttpRequestMessage(new HttpMethod(request.Method), request.Url);
        string? contentType = null;
        foreach (var (name, value) in request.Headers)
        {
            if (string.Equals(name, "Content-Type", StringComparison.OrdinalIgnoreCase))
            {
                contentType = value;
                continue;
            }
            if (string.Equals(name, "Host", StringComparison.OrdinalIgnoreCase))
            {
                message.Headers.Host = value;
                continue;
            }
            message.Headers.TryAddWithoutValidation(name, value);
        }

        if (request.Body is not null)
        {
            var content = new ByteArrayContent(request.Body);
            if (!string.IsNullOrEmpty(contentType))
            {
                content.Headers.TryAddWithoutValidation("Content-Type", contentType);
            }
            message.Content = content;
        }
        return message;
    }

    internal static IReadOnlyList<(string Name, string Value)> CollectResponseHeaders(HttpResponseMessage response)
    {
        var list = new List<(string Name, string Value)>();
        foreach (var h in response.Headers)
        {
            foreach (var v in h.Value) list.Add((h.Key, v));
        }
        foreach (var h in response.Content.Headers)
        {
            foreach (var v in h.Value) list.Add((h.Key, v));
        }
        return list;
    }

    public void Dispose() => _client.Dispose();
}

/// <summary>
/// Windows 原生 SSE 流式传输（HttpCompletionOption.ResponseHeadersRead，按原始字节增量解码 UTF-8，
/// 完整保留空行与 \r\n 喂入 Dsh.Core.SseParser）。
/// </summary>
public sealed class WindowsSseStream : ISseStream, IDisposable
{
    private readonly HttpClient _client;

    public WindowsSseStream()
    {
        var handler = new SocketsHttpHandler
        {
            UseCookies = false,
            AllowAutoRedirect = false,
            ConnectTimeout = TimeSpan.FromSeconds(10)
        };
        _client = new HttpClient(handler)
        {
            Timeout = Timeout.InfiniteTimeSpan
        };
    }

    public async Task<IAsyncEnumerable<string>> OpenAsync(
        string url,
        IReadOnlyList<(string Name, string Value)> headers,
        CancellationToken cancellationToken = default)
    {
        using var request = WindowsHttpTransport.BuildMessage(new HttpRequestSpec("GET", url, headers));
        var response = await _client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, cancellationToken).ConfigureAwait(false);
        var status = (int)response.StatusCode;
        if (status == 401)
        {
            response.Dispose();
            throw new FeedStreamException(FeedStreamErrorKind.AuthExpired, 401);
        }
        if (status == 403)
        {
            response.Dispose();
            throw new FeedStreamException(FeedStreamErrorKind.ForbiddenHost, 403);
        }
        if (status != 200)
        {
            response.Dispose();
            throw new FeedStreamException(FeedStreamErrorKind.HttpStatus, status);
        }

        Stream stream;
        try
        {
            stream = await response.Content.ReadAsStreamAsync(cancellationToken).ConfigureAwait(false);
        }
        catch
        {
            response.Dispose();
            throw;
        }
        return ReadChunksAsync(response, stream, cancellationToken);
    }

    private static readonly TimeSpan PerReadTimeout = TimeSpan.FromSeconds(45);

    private static async IAsyncEnumerable<string> ReadChunksAsync(
        HttpResponseMessage response,
        Stream stream,
        [EnumeratorCancellation] CancellationToken cancellationToken)
    {
        using (response)
        await using (stream)
        {
            var byteBuffer = new byte[4096];
            // 跨块 4 字节 UTF-8 代理对补全 + 4095 ASCII 最多可产生 GetMaxCharCount + 2 个 UTF-16 char
            var charBuffer = new char[Encoding.UTF8.GetMaxCharCount(byteBuffer.Length) + 2];
            var decoder = Encoding.UTF8.GetDecoder();
            while (true)
            {
                int read;
                using (var readTimeoutCts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken))
                {
                    readTimeoutCts.CancelAfter(PerReadTimeout);
                    read = await stream.ReadAsync(byteBuffer.AsMemory(0, byteBuffer.Length), readTimeoutCts.Token).ConfigureAwait(false);
                }
                if (read == 0)
                {
                    var tailCount = decoder.GetChars([], 0, 0, charBuffer, 0, flush: true);
                    if (tailCount > 0) yield return new string(charBuffer, 0, tailCount);
                    break;
                }
                var charCount = decoder.GetChars(byteBuffer, 0, read, charBuffer, 0, flush: false);
                if (charCount > 0)
                {
                    yield return new string(charBuffer, 0, charCount);
                }
            }
        }
    }

    public void Dispose() => _client.Dispose();
}
