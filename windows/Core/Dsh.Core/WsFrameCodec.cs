using System.Security.Cryptography;
using System.Text;

namespace Dsh.Core;

/// <summary>
/// 纯 BCL RFC 6455 WebSocket 帧编解码与握手校验（不含网络 IO，与 WsClient.kt / WsFrameCodec.swift 对齐）。
/// </summary>
public static class WsFrameCodec
{
    public const int MaxFrameBytes = 64 * 1024 * 1024;
    private const string WsGuid = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

    public enum Opcode : byte
    {
        Continuation = 0x0,
        Text = 0x1,
        Binary = 0x2,
        Close = 0x8,
        Ping = 0x9,
        Pong = 0xA
    }

    public enum CodecErrorKind
    {
        FrameTooLarge,
        UnknownOpcode,
        ContinuationWithoutStart,
        UnexpectedBinaryFrame,
        InvalidUtf8,
        HandshakeRejected,
        MalformedHandshake,
        AcceptMismatch
    }

    public sealed class CodecException(CodecErrorKind kind, string message, int? status = null) : Exception(message)
    {
        public CodecErrorKind Kind { get; } = kind;
        public int? Status { get; } = status;
    }

    public sealed record Frame(bool Fin, Opcode Opcode, byte[] Payload, bool Masked = false);

    public static byte[] RandomMask() => RandomNumberGenerator.GetBytes(4);

    public static byte[] EncodeFrame(bool fin, Opcode opcode, ReadOnlySpan<byte> payload, byte[]? mask = null)
    {
        var validMask = mask is { Length: 4 } ? mask : null;
        var outBytes = new List<byte>(payload.Length + 14);
        outBytes.Add((byte)((fin ? 0x80 : 0x00) | (byte)opcode));

        var maskBit = validMask is not null ? (byte)0x80 : (byte)0x00;
        var len = payload.Length;
        if (len < 126)
        {
            outBytes.Add((byte)(maskBit | len));
        }
        else if (len < 65536)
        {
            outBytes.Add((byte)(maskBit | 126));
            outBytes.Add((byte)((len >> 8) & 0xFF));
            outBytes.Add((byte)(len & 0xFF));
        }
        else
        {
            outBytes.Add((byte)(maskBit | 127));
            var len64 = (ulong)len;
            for (var shift = 56; shift >= 0; shift -= 8)
            {
                outBytes.Add((byte)((len64 >> shift) & 0xFF));
            }
        }

        if (validMask is not null)
        {
            outBytes.AddRange(validMask);
            for (var i = 0; i < len; i++)
            {
                outBytes.Add((byte)(payload[i] ^ validMask[i & 3]));
            }
        }
        else
        {
            for (var i = 0; i < len; i++) outBytes.Add(payload[i]);
        }
        return outBytes.ToArray();
    }

    public static byte[] EncodeText(string text, bool fin = true, byte[]? mask = null) =>
        EncodeFrame(fin, Opcode.Text, Encoding.UTF8.GetBytes(text), mask ?? RandomMask());

    public static byte[] EncodeControl(Opcode opcode, ReadOnlySpan<byte> payload = default, byte[]? mask = null) =>
        EncodeFrame(true, opcode, payload, mask ?? RandomMask());

    /// <summary>从缓冲区尽可能解析完整帧；半帧留在 buffer 中等待后续字节。</summary>
    public static IReadOnlyList<Frame> DecodeFrames(List<byte> buffer, int maxFrameBytes = MaxFrameBytes)
    {
        var frames = new List<Frame>();
        var offset = 0;

        while (buffer.Count - offset >= 2)
        {
            var b0 = buffer[offset];
            var b1 = buffer[offset + 1];
            var fin = (b0 & 0x80) != 0;
            var rawOp = (byte)(b0 & 0x0F);
            if (!Enum.IsDefined(typeof(Opcode), rawOp))
            {
                throw new CodecException(CodecErrorKind.UnknownOpcode, $"未知 WebSocket opcode: 0x{rawOp:X}");
            }
            var opcode = (Opcode)rawOp;
            var masked = (b1 & 0x80) != 0;
            var cursor = offset + 2;
            ulong payloadLen = (ulong)(b1 & 0x7F);

            if (payloadLen == 126)
            {
                if (buffer.Count - cursor < 2) break;
                payloadLen = ((ulong)buffer[cursor] << 8) | buffer[cursor + 1];
                cursor += 2;
            }
            else if (payloadLen == 127)
            {
                if (buffer.Count - cursor < 8) break;
                ulong acc = 0;
                for (var i = 0; i < 8; i++) acc = (acc << 8) | buffer[cursor + i];
                payloadLen = acc;
                cursor += 8;
            }

            if (payloadLen > (ulong)maxFrameBytes)
            {
                throw new CodecException(CodecErrorKind.FrameTooLarge, $"帧长度超限: {payloadLen}");
            }

            var maskLen = masked ? 4UL : 0UL;
            var needed = maskLen + payloadLen;
            if ((ulong)(buffer.Count - cursor) < needed) break;

            byte[]? maskBytes = null;
            if (masked)
            {
                maskBytes = [buffer[cursor], buffer[cursor + 1], buffer[cursor + 2], buffer[cursor + 3]];
                cursor += 4;
            }

            var payload = new byte[(int)payloadLen];
            for (var i = 0; i < payload.Length; i++)
            {
                var b = buffer[cursor + i];
                payload[i] = maskBytes is not null ? (byte)(b ^ maskBytes[i & 3]) : b;
            }
            frames.Add(new Frame(fin, opcode, payload, masked));
            offset = cursor + payload.Length;
        }

        if (offset > 0) buffer.RemoveRange(0, offset);
        return frames;
    }

    public static string RandomClientKey() => Convert.ToBase64String(RandomNumberGenerator.GetBytes(16));

    public static string AcceptKey(string clientKey)
    {
        var digest = SHA1.HashData(Encoding.UTF8.GetBytes(clientKey + WsGuid));
        return Convert.ToBase64String(digest);
    }

    public static string BuildHandshakeRequest(
        string path,
        string hostHeader,
        string clientKey,
        IReadOnlyList<(string Name, string Value)>? headers = null)
    {
        var sb = new StringBuilder();
        sb.Append($"GET {path} HTTP/1.1\r\n");
        sb.Append($"Host: {hostHeader}\r\n");
        sb.Append("Upgrade: websocket\r\n");
        sb.Append("Connection: Upgrade\r\n");
        sb.Append($"Sec-WebSocket-Key: {clientKey}\r\n");
        sb.Append("Sec-WebSocket-Version: 13\r\n");
        if (headers is not null)
        {
            foreach (var (name, value) in headers)
            {
                sb.Append($"{name}: {value}\r\n");
            }
        }
        sb.Append("\r\n");
        return sb.ToString();
    }

    public static void ValidateHandshakeResponse(string headText, string clientKey)
    {
        var lines = headText.Split("\r\n");
        if (lines.Length == 0 || lines[0].Length == 0)
        {
            throw new CodecException(CodecErrorKind.MalformedHandshake, "empty handshake response");
        }
        var statusParts = lines[0].Split(' ', StringSplitOptions.RemoveEmptyEntries);
        if (statusParts.Length < 2 || !statusParts[0].StartsWith("HTTP/1.", StringComparison.Ordinal) ||
            !int.TryParse(statusParts[1], out var status))
        {
            throw new CodecException(CodecErrorKind.MalformedHandshake, lines[0]);
        }
        if (status != 101)
        {
            throw new CodecException(CodecErrorKind.HandshakeRejected, $"HTTP {status}", status);
        }
        var expected = AcceptKey(clientKey);
        var foundAccept = false;
        for (var i = 1; i < lines.Length; i++)
        {
            var colon = lines[i].IndexOf(':');
            if (colon <= 0) continue;
            var name = lines[i][..colon].Trim();
            if (string.Equals(name, "sec-websocket-accept", StringComparison.OrdinalIgnoreCase))
            {
                foundAccept = true;
                var actual = lines[i][(colon + 1)..].Trim();
                // RFC 6455 §4.1：Base64 编码大小写敏感，必须用 Ordinal 精确比对。
                if (!string.Equals(actual, expected, StringComparison.Ordinal))
                {
                    throw new CodecException(CodecErrorKind.AcceptMismatch, "Sec-WebSocket-Accept mismatch");
                }
                break;
            }
        }
        if (!foundAccept)
        {
            throw new CodecException(CodecErrorKind.AcceptMismatch, "missing Sec-WebSocket-Accept header");
        }
    }
}

/// <summary>
/// RFC 6455 分片文本消息重组器（处理 text + continuation 分片、ping/pong/close，拒绝孤立 continuation 与 binary）。
/// </summary>
public sealed class WsMessageAssembler(int maxMessageBytes = WsFrameCodec.MaxFrameBytes)
{
    public abstract record Event
    {
        public sealed record Text(string Value) : Event;
        public sealed record Ping(byte[] Payload) : Event;
        public sealed record Pong(byte[] Payload) : Event;
        public sealed record Close(byte[] Payload) : Event;
    }

    private readonly List<byte> _assembled = [];
    private bool _started;
    private static readonly UTF8Encoding StrictUtf8 = new(encoderShouldEmitUTF8Identifier: false, throwOnInvalidBytes: true);

    public Event? Push(WsFrameCodec.Frame frame)
    {
        switch (frame.Opcode)
        {
            case WsFrameCodec.Opcode.Text:
                if (frame.Payload.Length > maxMessageBytes)
                {
                    throw new WsFrameCodec.CodecException(WsFrameCodec.CodecErrorKind.FrameTooLarge, $"消息长度超限: {frame.Payload.Length}");
                }
                _assembled.Clear();
                _assembled.AddRange(frame.Payload);
                _started = true;
                if (frame.Fin)
                {
                    _started = false;
                    return DecodeUtf8AndClear();
                }
                return null;
            case WsFrameCodec.Opcode.Continuation:
                if (!_started)
                {
                    throw new WsFrameCodec.CodecException(WsFrameCodec.CodecErrorKind.ContinuationWithoutStart, "unexpected continuation frame");
                }
                if ((long)_assembled.Count + frame.Payload.Length > maxMessageBytes)
                {
                    _assembled.Clear();
                    _started = false;
                    throw new WsFrameCodec.CodecException(WsFrameCodec.CodecErrorKind.FrameTooLarge, $"重组消息长度超限: {(long)_assembled.Count + frame.Payload.Length}");
                }
                _assembled.AddRange(frame.Payload);
                if (frame.Fin)
                {
                    _started = false;
                    return DecodeUtf8AndClear();
                }
                return null;
            case WsFrameCodec.Opcode.Binary:
                throw new WsFrameCodec.CodecException(WsFrameCodec.CodecErrorKind.UnexpectedBinaryFrame, "unexpected binary frame");
            case WsFrameCodec.Opcode.Ping:
                return new Event.Ping(frame.Payload);
            case WsFrameCodec.Opcode.Pong:
                return new Event.Pong(frame.Payload);
            case WsFrameCodec.Opcode.Close:
                return new Event.Close(frame.Payload);
            default:
                return null;
        }
    }

    private Event.Text DecodeUtf8AndClear()
    {
        var bytes = _assembled.ToArray();
        _assembled.Clear();
        try
        {
            return new Event.Text(StrictUtf8.GetString(bytes));
        }
        catch (DecoderFallbackException)
        {
            throw new WsFrameCodec.CodecException(WsFrameCodec.CodecErrorKind.InvalidUtf8, "invalid UTF-8 payload");
        }
    }
}
