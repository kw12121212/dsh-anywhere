namespace Dsh.Core;

/// <summary>
/// 私聊渲染组装器与流式拼接状态机（与 ChatRender.kt / ChatRender.swift 对齐）。
/// </summary>
public static class ChatRender
{
    public sealed record MessageData(
        bool FromUser,
        string Markdown,
        long? Turn = null,
        long? Seq = null,
        string? SpeakerName = null,
        string? SpeakerColor = null,
        string? WholeFileJson = null)
    {
        public MessageData WithSpeaker(string? name, string? color) => this with { SpeakerName = name, SpeakerColor = color };
        public MessageData WithSeq(long? seq) => this with { Seq = seq };
    }

    public sealed record ImageData(string? Ref, string? Name, string? AttachmentRefJson = null);

    public abstract record Item
    {
        public sealed record Message(MessageData Data) : Item;
        public sealed record ToolCard(string? Name, string? Summary) : Item;
        public sealed record Image(ImageData Data) : Item;
        public sealed record SystemLine(string? Text) : Item;
        public sealed record FileAttachment(string? Name, string RefJson) : Item;
        public sealed record InteractiveCard(Cards.Card Card) : Item;
        public sealed record Btw(string? Id, string Text, string? From) : Item;
        public sealed record PresentedFile(string Name, string SessionId, long Seq, int Index) : Item;
    }

    public sealed record Page(IReadOnlyList<Item> Items, DshJsonValue? Cursor, bool Exhausted);

    public abstract record AppendDecision
    {
        public sealed record Add(Item NewItem) : AppendDecision;
        public sealed record Upgrade(int Index, MessageData Upgraded) : AppendDecision;
    }

    public static Page Render(DsbotModels.ChatPage page)
    {
        var output = new List<Item>();
        foreach (var raw in page.Items)
        {
            if (RenderItem(raw) is { } item) output.Add(item);
            output.AddRange(Extras(raw));
        }
        return new Page(output, page.Cursor, page.Cursor is null);
    }

    public static Item? RenderItem(DsbotModels.ChatItem raw)
    {
        if (raw.Raw?.AsObject is not { } obj) return null;
        switch (raw.Kind)
        {
            case "user":
                if (raw.Text is null) return null;
                return new Item.Message(new MessageData(true, raw.Text, raw.Turn, raw.Seq));
            case "bot":
                if (raw.Text is null) return null;
                var file = obj.GetObject("whole")?.GetObject("file");
                var wholeJson = file?.GetString("attachmentId") is not null
                    ? DshJson.Encode(file)
                    : null;
                return new Item.Message(new MessageData(false, raw.Text, raw.Turn, raw.Seq, WholeFileJson: wholeJson));
            case "tool":
                return new Item.ToolCard(
                    obj.GetObject("call")?.GetString("name"),
                    obj.GetString("label") ?? obj.GetString("status"));
            case "image":
                var image = obj.GetObject("image");
                var refJson = image?.ContainsKey("attachmentId") == true
                    ? DshJson.Encode(image)
                    : null;
                return new Item.Image(new ImageData(
                    image?.GetString("url") ?? image?.GetString("data"),
                    image?.GetString("name"),
                    refJson));
            case "file":
                var fileObj = obj.GetObject("file") ?? obj.GetObject("attachment");
                if (fileObj?.ContainsKey("attachmentId") == true)
                {
                    return new Item.FileAttachment(fileObj.GetString("name"), DshJson.Encode(fileObj));
                }
                return null;
            case "answer":
            case "closed":
            case "event":
                if (Cards.FromChatItem(raw) is { } card)
                {
                    return new Item.InteractiveCard(card);
                }
                if (obj.GetString("role") == "btw" && raw.Text is { Length: > 0 } text)
                {
                    var id = obj.GetString("id") ?? obj.GetString("callId");
                    var from = obj.GetString("from") ?? obj.GetString("name");
                    return new Item.Btw(id, text, from);
                }
                var note = obj.GetString("note") ?? obj.GetString("question") ?? obj.GetString("text");
                return note is null ? null : new Item.SystemLine(note);
            default:
                return null;
        }
    }

    public static IReadOnlyList<Item> Extras(DsbotModels.ChatItem raw)
    {
        if (raw.Raw?.AsObject is not { } obj) return [];
        var output = new List<Item>();
        if (obj.GetArray("files") is { } files)
        {
            foreach (var f in files)
            {
                if (f.AsObject is not { } o) continue;
                var sessionId = o.GetString("sessionId");
                var seq = o.GetLong("seq");
                if (sessionId is null || seq is null) continue;
                output.Add(new Item.PresentedFile(
                    o.GetString("name") ?? "file",
                    sessionId,
                    seq.Value,
                    o.GetInt("index") ?? 0));
            }
        }
        if (obj.GetArray("imageRefs") is { } imageRefs)
        {
            foreach (var r in imageRefs)
            {
                if (r.AsObject is not { } o || o.GetString("attachmentId") is null) continue;
                output.Add(new Item.Image(new ImageData(null, o.GetString("name"), DshJson.Encode(o))));
            }
        }
        return output;
    }

    public static (IReadOnlyList<ImageData> Images, int Index) Gallery(IReadOnlyList<Item> items, ImageData tapped)
    {
        var images = items.Select(i => i is Item.Image img && img.Data.AttachmentRefJson is not null ? img.Data : null)
            .Where(d => d is not null)
            .Select(d => d!)
            .ToList();
        var idx = images.IndexOf(tapped);
        return idx >= 0 ? (images, idx) : ([tapped], 0);
    }

    /// <summary>
    /// 流式拼接状态机：phase=start 开段、null 追加、end 收尾；attemptId 不匹配的迟到帧忽略。
    /// </summary>
    public sealed class StreamBuffer
    {
        private sealed class Writing
        {
            public string? BotId;
            public string? SessionId;
            public string? AttemptId;
            public string Text = "";
            public bool Ended;
        }

        private Writing? _writing;

        public string? OnStream(string? botId, string? sessionId, string? attemptId, string? phase, string? text)
        {
            if (phase == "start")
            {
                _writing = new Writing { BotId = botId, SessionId = sessionId, AttemptId = attemptId };
                return "";
            }
            if (_writing is not { } w) return null;
            if (attemptId is not null && w.AttemptId is { } activeId && attemptId != activeId)
            {
                return null;
            }
            switch (phase)
            {
                case null:
                    if (text is not null) w.Text += text;
                    return w.Text;
                case "end":
                    if (!w.Ended && text is not null) w.Text += text;
                    w.Ended = true;
                    return w.Text;
                default:
                    return null;
            }
        }

        public string? Settle()
        {
            if (_writing is not { } w) return null;
            _writing = null;
            return w.Text.Length == 0 ? null : w.Text;
        }

        public bool InProgress => _writing is { Ended: false };
    }

    public static AppendDecision AppendBotMessage(IReadOnlyList<Item> items, string text, long? seq)
    {
        if (items.Count > 0 &&
            items[^1] is Item.Message { Data: var msg } &&
            !msg.FromUser &&
            msg.Seq is null &&
            msg.Markdown == text)
        {
            return new AppendDecision.Upgrade(items.Count - 1, msg.WithSeq(seq));
        }
        return new AppendDecision.Add(new Item.Message(new MessageData(false, text, null, seq)));
    }

    /// <summary>
    /// 最新会话里已经在列表上的消息序号。feed 的 message 事件与重连后重读的首页会各带一次同一条消息
    /// （首页应答里已有、事件随后晚到），序号已记在册的条目不再重复接。
    /// 序号是按会话编号的——更早的会话（翻出的更早页）里会有同样的号——所以只记最新会话：首页与之后接上的条目，
    /// 更早页不计入，否则当前会话新来的消息会因与更早会话的某一条同号而被误当成重复。
    /// </summary>
    public sealed class LatestSessionSeqs
    {
        private readonly HashSet<long> _seqs = [];

        /// <summary>换成另一份首页（切换聊天、重读首页）：只认这一页。</summary>
        public void Reset(IEnumerable<Item> latestPage)
        {
            _seqs.Clear();
            foreach (var item in latestPage) Note(item);
        }

        /// <summary>记下一条刚接上的消息；没有序号的条目（流式输出落定后先接上的 Bot 行等升级时再记）不记。</summary>
        public void Note(Item item)
        {
            if (item is Item.Message { Data.Seq: { } seq }) _seqs.Add(seq);
        }

        public bool Contains(long seq) => _seqs.Contains(seq);
    }
}
