using System.Text;
using Dsh.Core;
using Xunit;

namespace Dsh.Core.Tests;

public sealed class WsMuxAndAttachmentsTests
{
    private sealed class FakeMuxSession(IEnumerable<string> responses) : IMuxTextSession
    {
        private readonly Queue<string> _incoming = new(responses);
        public List<string> Sent { get; } = [];
        public bool Disposed { get; private set; }

        public void SendText(string text) => Sent.Add(text);
        public string? ReceiveText() => _incoming.Count > 0 ? _incoming.Dequeue() : null;
        public void Dispose() => Disposed = true;
    }

    [Fact]
    public void WsFrameCodec_RoundTrip_Masking_AndExtendedLengths()
    {
        foreach (var len in new[] { 0, 5, 125, 126, 300, 70_000 })
        {
            var payload = new byte[len];
            for (var i = 0; i < len; i++) payload[i] = (byte)(i & 0xFF);
            var encoded = WsFrameCodec.EncodeFrame(true, WsFrameCodec.Opcode.Text, payload, [1, 2, 3, 4]);
            var buf = new List<byte>();
            var decoded = new List<WsFrameCodec.Frame>();
            // Feed in chunks to test partial frame buffering
            for (var i = 0; i < encoded.Length; i += 17)
            {
                var count = Math.Min(17, encoded.Length - i);
                buf.AddRange(encoded.AsSpan(i, count).ToArray());
                decoded.AddRange(WsFrameCodec.DecodeFrames(buf));
            }
            var frame = Assert.Single(decoded);
            Assert.True(frame.Fin);
            Assert.True(frame.Masked);
            Assert.Equal(payload, frame.Payload);
            Assert.Empty(buf);
        }
    }

    [Fact]
    public void WsHandshake_Rfc6455Vector_AndValidation()
    {
        // RFC 6455 Section 4.2.2 standard test vector
        const string clientKey = "dGhlIHNhbXBsZSBub25jZQ==";
        const string expectedAccept = "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=";
        Assert.Equal(expectedAccept, WsFrameCodec.AcceptKey(clientKey));

        var req = WsFrameCodec.BuildHandshakeRequest("/api/remote.mux", "dsh.example.test", clientKey, [("Cookie", "dsh-auth-1=abc")]);
        Assert.Contains("GET /api/remote.mux HTTP/1.1\r\n", req);
        Assert.Contains($"Sec-WebSocket-Key: {clientKey}\r\n", req);
        Assert.Contains("Cookie: dsh-auth-1=abc\r\n", req);

        WsFrameCodec.ValidateHandshakeResponse(
            $"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: {expectedAccept}\r\n\r\n",
            clientKey);

        var reject = Assert.Throws<WsFrameCodec.CodecException>(() =>
            WsFrameCodec.ValidateHandshakeResponse("HTTP/1.1 401 Unauthorized\r\n\r\n", clientKey));
        Assert.Equal(WsFrameCodec.CodecErrorKind.HandshakeRejected, reject.Kind);
        Assert.Equal(401, reject.Status);

        var mismatch = Assert.Throws<WsFrameCodec.CodecException>(() =>
            WsFrameCodec.ValidateHandshakeResponse("HTTP/1.1 101 Switching Protocols\r\nSec-WebSocket-Accept: wrong==\r\n\r\n", clientKey));
        Assert.Equal(WsFrameCodec.CodecErrorKind.AcceptMismatch, mismatch.Kind);

        // RFC 6455 §4.1：缺失 Sec-WebSocket-Accept 或 Base64 大小写不匹配都必须拒绝
        var missingAccept = Assert.Throws<WsFrameCodec.CodecException>(() =>
            WsFrameCodec.ValidateHandshakeResponse("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n\r\n", clientKey));
        Assert.Equal(WsFrameCodec.CodecErrorKind.AcceptMismatch, missingAccept.Kind);

        var wrongCase = Assert.Throws<WsFrameCodec.CodecException>(() =>
            WsFrameCodec.ValidateHandshakeResponse($"HTTP/1.1 101 Switching Protocols\r\nSec-WebSocket-Accept: {expectedAccept.ToLowerInvariant()}\r\n\r\n", clientKey));
        Assert.Equal(WsFrameCodec.CodecErrorKind.AcceptMismatch, wrongCase.Kind);
    }

    [Fact]
    public void WsFrameCodec_Errors_TooLarge_UnknownOpcode_AndInvalidUtf8()
    {
        var big = WsFrameCodec.EncodeFrame(true, WsFrameCodec.Opcode.Text, new byte[64], mask: null);
        var buf = new List<byte>(big);
        var tooLarge = Assert.Throws<WsFrameCodec.CodecException>(() => WsFrameCodec.DecodeFrames(buf, maxFrameBytes: 32));
        Assert.Equal(WsFrameCodec.CodecErrorKind.FrameTooLarge, tooLarge.Kind);

        var badOpBuf = new List<byte>([0x83, 0x00]); // reserved opcode 0x3
        var badOp = Assert.Throws<WsFrameCodec.CodecException>(() => WsFrameCodec.DecodeFrames(badOpBuf));
        Assert.Equal(WsFrameCodec.CodecErrorKind.UnknownOpcode, badOp.Kind);

        var asm = new WsMessageAssembler(maxMessageBytes: 10);
        var invalidUtf8 = Assert.Throws<WsFrameCodec.CodecException>(() =>
            asm.Push(new WsFrameCodec.Frame(true, WsFrameCodec.Opcode.Text, [0xFF, 0xFE])));
        Assert.Equal(WsFrameCodec.CodecErrorKind.InvalidUtf8, invalidUtf8.Kind);

        var oversizedAsm = new WsMessageAssembler(maxMessageBytes: 4);
        oversizedAsm.Push(new WsFrameCodec.Frame(false, WsFrameCodec.Opcode.Text, Encoding.UTF8.GetBytes("abc")));
        var overflow = Assert.Throws<WsFrameCodec.CodecException>(() =>
            oversizedAsm.Push(new WsFrameCodec.Frame(true, WsFrameCodec.Opcode.Continuation, Encoding.UTF8.GetBytes("de"))));
        Assert.Equal(WsFrameCodec.CodecErrorKind.FrameTooLarge, overflow.Kind);
    }

    [Fact]
    public void WsMessageAssembler_FragmentationAndErrors()
    {
        var asm = new WsMessageAssembler();
        Assert.Null(asm.Push(new WsFrameCodec.Frame(false, WsFrameCodec.Opcode.Text, Encoding.UTF8.GetBytes("hel"))));
        var ping = Assert.IsType<WsMessageAssembler.Event.Ping>(asm.Push(new WsFrameCodec.Frame(true, WsFrameCodec.Opcode.Ping, [1, 2])));
        Assert.Equal([1, 2], ping.Payload);
        var text = Assert.IsType<WsMessageAssembler.Event.Text>(asm.Push(new WsFrameCodec.Frame(true, WsFrameCodec.Opcode.Continuation, Encoding.UTF8.GetBytes("lo"))));
        Assert.Equal("hello", text.Value);

        var orphan = Assert.Throws<WsFrameCodec.CodecException>(() =>
            asm.Push(new WsFrameCodec.Frame(true, WsFrameCodec.Opcode.Continuation, [])));
        Assert.Equal(WsFrameCodec.CodecErrorKind.ContinuationWithoutStart, orphan.Kind);

        var bin = Assert.Throws<WsFrameCodec.CodecException>(() =>
            asm.Push(new WsFrameCodec.Frame(true, WsFrameCodec.Opcode.Binary, [0x01])));
        Assert.Equal(WsFrameCodec.CodecErrorKind.UnexpectedBinaryFrame, bin.Kind);
    }

    [Fact]
    public void DshMux_Call_RoundTrip_Error_AndStreamIsolation()
    {
        using var session = new FakeMuxSession(
        [
            """{"type":"item","streamId":"other","value":{"ignore":true}}""",
            """{"type":"item","streamId":"a1","value":{"ok":1}}""",
            """{"type":"end","streamId":"a1"}""",
            """{"type":"error","streamId":"a2","error":{"code":"bot/refused","message":"no"}}"""
        ]);
        using var mux = new DshMux(session);

        var ok = Assert.IsType<DshMux.Result.Ok>(mux.Call("session/prompt", """{"x":1}"""));
        Assert.Equal("""{"ok":1}""", ok.ValueJson);
        Assert.Contains("\"endpoint\":\"session/prompt\"", session.Sent[0]);

        var err = Assert.IsType<DshMux.Result.Err>(mux.Call("session/prompt", "{}"));
        Assert.Equal("bot/refused", err.Code);
        Assert.Equal("no", err.Message);
    }

    [Fact]
    public void AttachmentLogic_DetectsPasteImageMagicFormatAndNames()
    {
        var ts = new DateTimeOffset(2026, 12, 2, 14, 30, 5, TimeSpan.Zero);
        var png = AttachmentLogic.DetectImageFormatAndName([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00], ts);
        Assert.Equal("png", png.Extension);
        Assert.Equal("image/png", png.Mime);
        Assert.Equal("paste-20261202-143005.png", png.SuggestedName);

        var jpg = AttachmentLogic.DetectImageFormatAndName([0xFF, 0xD8, 0xFF, 0xE0], ts);
        Assert.Equal("jpg", jpg.Extension);
        Assert.Equal("image/jpeg", jpg.Mime);
        Assert.Equal("paste-20261202-143005.jpg", jpg.SuggestedName);

        var webp = AttachmentLogic.DetectImageFormatAndName("RIFF\x00\x00\x00\x00WEBP"u8, ts);
        Assert.Equal("webp", webp.Extension);
        Assert.Equal("image/webp", webp.Mime);
        Assert.Equal("paste-20261202-143005.webp", webp.SuggestedName);

        var gif = AttachmentLogic.DetectImageFormatAndName("GIF89a"u8, ts);
        Assert.Equal("gif", gif.Extension);
        Assert.Equal("image/gif", gif.Mime);
        Assert.Equal("paste-20261202-143005.gif", gif.SuggestedName);
    }

    [Fact]
    public void AttachmentMessages_ClientRequest_ServerResponse_UploadAndPrompt()
    {
        var req = AttachmentMessages.ClientRequest("r1", "upload", """{"name":"a.png"}""");
        Assert.Contains("\"type\":\"client-request\"", req);
        Assert.Contains("\"rpcId\":\"r1\"", req);

        var okResp = Assert.IsType<DshMux.Result.Ok>(AttachmentMessages.ParseServerResponse(
            """{"type":"server-response","rpcId":"r1","result":{"ok":true,"value":{"receiptId":"rc1","image":{"attachmentId":"at1","name":"a.png","bytes":123}}}}"""));
        var upload = AttachmentMessages.DecodeUpload(DshJson.Parse(okResp.ValueJson!)!);
        Assert.NotNull(upload);
        Assert.Equal("rc1", upload!.ReceiptId);
        Assert.Equal("at1", upload.AttachmentId);
        Assert.Equal("a.png", upload.Name);
        Assert.Equal(123, upload.Bytes);

        var prompt = AttachmentMessages.PromptRequest("req1", "s1", ["rc1"], "hello");
        Assert.Contains("\"type\":\"file\",\"receiptId\":\"rc1\"", prompt);
        Assert.Contains("\"type\":\"text\",\"text\":\"hello\"", prompt);
        Assert.Equal("""{"sessionId":"s1","attachment":{"attachmentId":"at1"}}""",
            AttachmentMessages.AttachmentRequest("s1", """{"attachmentId":"at1"}"""));
    }
}
