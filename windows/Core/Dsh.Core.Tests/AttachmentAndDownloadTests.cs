using System.Runtime.CompilerServices;
using System.Text;
using Dsh.Core;
using Xunit;

namespace Dsh.Core.Tests;

public sealed class AttachmentAndDownloadTests
{
    private static DshJsonValue FixtureValue(string file) =>
        Assert.IsType<DsbotApi.Result.Ok>(DsbotApi.ParseResponse(200, TestFixtures.DsbotText(file))).Value;

    [Fact]
    public void AttachmentLogic_UploadPath_ImageSizing_AndSharedFixtures()
    {
        var path = AttachmentLogic.UploadPath("s 1", "photo 1.png", "image/png");
        Assert.Equal("/api/remote/uploadFileBinary?sessionId=s%201&name=photo%201.png&mediaType=image%2Fpng", path);

        Assert.Equal((800, 600), AttachmentLogic.ScaleLongEdge(800, 600));
        Assert.Equal((2048, 1024), AttachmentLogic.ScaleLongEdge(4096, 2048));
        Assert.Equal((1024, 2048), AttachmentLogic.ScaleLongEdge(2048, 4096));

        // 共享夹具：file-download-chunk-small / large-first / invalid-offset / version-changed / file-text-unavailable
        var small = AttachmentLogic.DecodeDownloadChunk(FixtureValue("file-download-chunk-small.json"));
        Assert.NotNull(small);
        Assert.True(small!.Done);
        Assert.True(small.Size > 0);

        var first = AttachmentLogic.DecodeDownloadChunk(FixtureValue("file-download-chunk-large-first.json"));
        Assert.NotNull(first);
        Assert.False(first!.Done);
        Assert.Equal("archive.pdf", first.Name);
        Assert.Equal(524288, first.NextOffset);

        Assert.IsType<DsbotApi.Result.BotError>(DsbotApi.ParseResponse(200, TestFixtures.DsbotText("file-download-invalid-offset.json")));
        Assert.IsType<DsbotApi.Result.BotError>(DsbotApi.ParseResponse(200, TestFixtures.DsbotText("file-download-version-changed.json")));
        Assert.IsType<DsbotApi.Result.BotError>(DsbotApi.ParseResponse(200, TestFixtures.DsbotText("file-text-unavailable.json")));

        // image-preview / markdown-image / chat-item-files 共享夹具
        var preview = AttachmentLogic.DecodeImage(FixtureValue("image-preview.json"));
        Assert.NotNull(preview);
        Assert.Equal("image/png", preview!.Mime);

        var mdImgOk = AttachmentLogic.DecodeImage(FixtureValue("markdown-image-ok.json"));
        Assert.NotNull(mdImgOk);
        Assert.False(mdImgOk!.Unchanged);
        Assert.True(Convert.FromBase64String(mdImgOk.DataBase64).Length > 0);

        var mdImgUnchanged = AttachmentLogic.DecodeImage(FixtureValue("markdown-image-unchanged.json"));
        Assert.NotNull(mdImgUnchanged);
        Assert.True(mdImgUnchanged!.Unchanged);

        Assert.IsType<DsbotApi.Result.BotError>(DsbotApi.ParseResponse(200, TestFixtures.DsbotText("markdown-image-forbidden.json")));

        var itemObj = DshJson.Parse(TestFixtures.DsbotText("chat-item-files.json"))!.AsObject!;
        var chatItem = new DsbotModels.ChatItem("bot", itemObj.GetString("text"), itemObj.GetLong("time"), itemObj.GetLong("seq"), itemObj.GetLong("turn"), itemObj);
        var extras = ChatRender.Extras(chatItem);
        var presented = Assert.IsType<ChatRender.Item.PresentedFile>(Assert.Single(extras));
        Assert.Equal("report.md", presented.Name);
        Assert.Equal(4918, presented.Seq);
    }

    private sealed class XorProtector : ICookieProtector
    {
        public byte[] Protect(byte[] p) => p.Select(b => (byte)(b ^ 0x33)).ToArray();
        public byte[] Unprotect(byte[] c) => c.Select(b => (byte)(b ^ 0x33)).ToArray();
    }

    private sealed class FakeHttp(Func<HttpRequestSpec, HttpResponseSpec> handler) : IHttpTransport
    {
        public Task<HttpResponseSpec> SendAsync(HttpRequestSpec request, CancellationToken cancellationToken = default)
            => Task.FromResult(handler(request));
    }

    private sealed class FakeSse : ISseStream
    {
        public Task<IAsyncEnumerable<string>> OpenAsync(string url, IReadOnlyList<(string Name, string Value)> headers, CancellationToken cancellationToken = default)
            => Task.FromResult(HoldHello(cancellationToken));

        private static async IAsyncEnumerable<string> HoldHello([EnumeratorCancellation] CancellationToken ct)
        {
            yield return "id: b:1\nevent: hello\ndata: {\"revision\":1694,\"api\":1,\"boot\":\"b\",\"seq\":1,\"resumed\":false}\n\n";
            await Task.Delay(Timeout.InfiniteTimeSpan, ct).ConfigureAwait(false);
        }
    }

    [Fact]
    public async Task Controller_ChunkedDownload_ReassemblesChunks_AndAbortsOnVersionChange()
    {
        var dir = Path.Combine(Path.GetTempPath(), $"dsh-dl-{Guid.NewGuid():N}");
        Directory.CreateDirectory(dir);
        try
        {
            var cfg = new HarnessConfigStore(dir);
            cfg.Save("http://127.0.0.1:13080/");
            var cookies = new SessionCookieStore(dir, new XorProtector());
            cookies.ReplaceCookies([new SessionCookie("dsh-auth-1", "ok", new Dictionary<string, string>())], "http://127.0.0.1:13080/");

            var online = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            var changeVersionOnSecond = false;
            var api = new FakeHttp(req =>
            {
                var body = Encoding.UTF8.GetString(req.Body ?? []);
                if (body.Contains("\"endpoint\":\"update-check\""))
                    return new HttpResponseSpec(200, [], Encoding.UTF8.GetBytes(TestFixtures.DsbotText("update-check-047.json")));
                if (body.Contains("\"endpoint\":\"hello\""))
                    return new HttpResponseSpec(200, [], Encoding.UTF8.GetBytes(TestFixtures.DsbotText("hello.json")));
                if (body.Contains("\"endpoint\":\"state\""))
                    return new HttpResponseSpec(200, [], Encoding.UTF8.GetBytes(TestFixtures.DsbotText("state-full.json")));
                if (body.Contains("\"endpoint\":\"file-download\""))
                {
                    if (body.Contains("\"offset\":0"))
                    {
                        var b1 = Convert.ToBase64String(Encoding.UTF8.GetBytes("HELLO-"));
                        return new HttpResponseSpec(200, [], Encoding.UTF8.GetBytes("{\"ok\":true,\"value\":{\"name\":\"doc.txt\",\"bytes\":\"" + b1 + "\",\"size\":11,\"version\":\"v1\",\"nextOffset\":6,\"done\":false}}"));
                    }
                    var ver = changeVersionOnSecond ? "v2" : "v1";
                    var b2 = Convert.ToBase64String(Encoding.UTF8.GetBytes("WORLD"));
                    return new HttpResponseSpec(200, [], Encoding.UTF8.GetBytes("{\"ok\":true,\"value\":{\"name\":\"doc.txt\",\"bytes\":\"" + b2 + "\",\"size\":11,\"version\":\"" + ver + "\",\"nextOffset\":11,\"done\":true}}"));
                }
                return new HttpResponseSpec(200, [], Encoding.UTF8.GetBytes("""{"ok":true,"value":{}}"""));
            });

            var controller = new WindowsSessionController(cfg, cookies, new FakeHttp(_ => new HttpResponseSpec(200, [], [])), api, new FakeSse(),
                onSnapshot: s => { if (s.Screen == WindowsScreenKind.Connected && s.Status == WindowsConnectionStatus.Online) online.TrySetResult(true); });
            controller.Start();
            await online.Task.WaitAsync(TimeSpan.FromSeconds(5));

            var ok = await controller.DownloadPresentedFileAsync("s1", 41, 0);
            Assert.True(ok.Ok);
            Assert.Equal("doc.txt", ok.Name);
            Assert.Equal("HELLO-WORLD", Encoding.UTF8.GetString(ok.Bytes!));

            changeVersionOnSecond = true;
            var changed = await controller.DownloadPresentedFileAsync("s1", 41, 0);
            Assert.False(changed.Ok);
            Assert.Contains("变更", changed.Error);

            controller.Stop();
        }
        finally
        {
            Directory.Delete(dir, recursive: true);
        }
    }
}
