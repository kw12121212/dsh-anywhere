namespace Dsh.Core;

/// <summary>
/// dsh /api/remote.mux 流多路复用 RPC 封装（与 DshMux.kt / DshMux.swift 对齐）。
/// </summary>
public sealed class DshMux(IMuxTextSession session) : IDisposable
{
    public abstract record Result
    {
        public sealed record Ok(string? ValueJson) : Result;
        public sealed record Err(string Code, string Message) : Result;
    }

    public abstract record DownlinkFrame
    {
        public sealed record Item(string StreamId, string? ValueJson) : DownlinkFrame;
        public sealed record End(string StreamId) : DownlinkFrame;
        public sealed record Error(string StreamId, string Code, string Message) : DownlinkFrame;
        public sealed record Ignored : DownlinkFrame
        {
            public static readonly Ignored Instance = new();
            private Ignored() { }
        }
    }

    private int _nextStreamId = 1;

    public static string EncodeOpen(string streamId, string endpoint, string requestJson) =>
        $"{{\"type\":\"open\",\"streamId\":{JsonString.Of(streamId)},\"endpoint\":{JsonString.Of(endpoint)},\"payload\":{{\"args\":{{\"request\":{requestJson}}}}}}}";

    public static string EncodeCancel(string streamId) =>
        $"{{\"type\":\"cancel\",\"streamId\":{JsonString.Of(streamId)}}}";

    public static DownlinkFrame? DecodeFrame(string text)
    {
        if (DshJson.Parse(text)?.AsObject is not { } obj) return null;
        var type = obj.GetString("type");
        var streamId = obj.GetString("streamId");
        if (type is null || streamId is null) return DownlinkFrame.Ignored.Instance;

        return type switch
        {
            "item" => new DownlinkFrame.Item(streamId, obj["value"] is { } v ? DshJson.Encode(v) : null),
            "end" => new DownlinkFrame.End(streamId),
            "error" => new DownlinkFrame.Error(
                streamId,
                obj.GetObject("error")?.GetString("code") ?? "gateway/internal",
                obj.GetObject("error")?.GetString("message") ?? ""),
            _ => DownlinkFrame.Ignored.Instance
        };
    }

    public Result Call(string endpoint, string requestJson)
    {
        var streamId = $"a{_nextStreamId++}";
        try
        {
            session.SendText(EncodeOpen(streamId, endpoint, requestJson));
        }
        catch
        {
            return new Result.Err("gateway/closed", "websocket send failed");
        }

        string? lastValue = null;
        while (true)
        {
            string? text;
            try
            {
                text = session.ReceiveText();
            }
            catch
            {
                return new Result.Err("gateway/closed", "websocket closed before reply");
            }
            if (text is null)
            {
                return new Result.Err("gateway/closed", "websocket closed before reply");
            }
            var frame = DecodeFrame(text);
            if (frame is null)
            {
                return new Result.Err("gateway/protocol", "non-object frame on mux");
            }
            switch (frame)
            {
                case DownlinkFrame.Item item when item.StreamId == streamId:
                    lastValue = item.ValueJson;
                    break;
                case DownlinkFrame.End end when end.StreamId == streamId:
                    return new Result.Ok(lastValue);
                case DownlinkFrame.Error err when err.StreamId == streamId:
                    return new Result.Err(err.Code, err.Message);
            }
        }
    }

    public void Dispose() => session.Dispose();
}

/// <summary>
/// 附件链路的纯构造与解码（与 AttachmentMessages in DshMux.kt / DshMux.swift 对齐）。
/// </summary>
public static class AttachmentMessages
{
    public sealed record UploadResult(string ReceiptId, string AttachmentId, string? Name, long? Bytes);

    public static string ClientRequest(string rpcId, string method, string requestJson) =>
        $"{{\"type\":\"client-request\",\"rpcId\":{JsonString.Of(rpcId)},\"method\":{JsonString.Of(method)},\"payload\":{{\"args\":{{\"request\":{requestJson}}}}}}}";

    public static DshMux.Result? ParseServerResponse(string bodyText)
    {
        if (DshJson.Parse(bodyText)?.AsObject is not { } root) return null;
        if (root.GetString("type") != "server-response") return null;
        if (root.GetObject("result") is not { } result) return null;

        if (result.GetBool("ok") == true)
        {
            return new DshMux.Result.Ok(result["value"] is { } v ? DshJson.Encode(v) : null);
        }
        var err = result.GetObject("error");
        return new DshMux.Result.Err(
            err?.GetString("code") ?? "gateway/internal",
            err?.GetString("message") ?? "");
    }

    public static UploadResult? DecodeUpload(DshJsonValue value)
    {
        if (value.AsObject is not { } obj) return null;
        var receiptId = obj.GetString("receiptId");
        var file = obj.GetObject("file") ?? obj.GetObject("image");
        var attachmentId = file?.GetString("attachmentId");
        if (receiptId is null || file is null || attachmentId is null) return null;
        return new UploadResult(receiptId, attachmentId, file.GetString("name"), file.GetLong("bytes"));
    }

    public static string PromptContent(IReadOnlyList<string> receiptIds, string text)
    {
        if (receiptIds.Count == 0 && text.Length == 0) return "";
        var blocks = receiptIds.Select(id => $"{{\"type\":\"file\",\"receiptId\":{JsonString.Of(id)}}}").ToList();
        if (text.Length > 0) blocks.Add($"{{\"type\":\"text\",\"text\":{JsonString.Of(text)}}}");
        return string.Join(",", blocks);
    }

    public static string PromptRequest(string requestId, string sessionId, IReadOnlyList<string> receiptIds, string text) =>
        $"{{\"requestId\":{JsonString.Of(requestId)},\"sessionId\":{JsonString.Of(sessionId)},\"mode\":\"queue\",\"content\":[{PromptContent(receiptIds, text)}]}}";

    public static string AttachmentRequest(string sessionId, string attachmentJson) =>
        $"{{\"sessionId\":{JsonString.Of(sessionId)},\"attachment\":{attachmentJson}}}";
}
