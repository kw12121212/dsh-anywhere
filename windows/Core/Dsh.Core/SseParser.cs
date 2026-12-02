namespace Dsh.Core;

/// <summary>
/// SSE 帧解析器（契约来自 ds-bot feed.js、tech/dsbot-api 与 android/core SseParser.kt 对齐）：
/// GET /api/bot/feed 返回 text/event-stream，帧形态 `event: <名>\ndata: <JSON>\n\n`，
/// 行间穿插 `: keepalive` 注释（每 20s），data 允许多行（以 \n 拼接）。解析器无 IO、
/// 可增量喂入任意切分的文本——传输层读到多少喂多少，跨块半行由内部缓冲衔接。
///
/// DS-Bot 0.4.3 起每帧带 `id: <boot>:<seq>`，连接约 6 秒后由服务端轮换关闭（队列空时先写
/// `: rotate` 注释），重连以 Last-Event-ID 续传（feed-rotation-resume-043）：
/// LastEventId 按 SSE 规范记录最近一个已派发帧的 id（跨帧保持、只在收帧时更新），Rotated 记录是否收到轮换注释。
/// </summary>
public sealed class SseParser
{
    public sealed record Frame(string Event, string Data, string? Id = null);

    private readonly System.Text.StringBuilder _buffer = new();
    private string? _eventName;
    private readonly List<string> _dataLines = [];
    private string? _frameId;
    private bool _sawId;

    /// <summary>最近收到的事件 id（0.3.10 无 id 行时保持 null）。</summary>
    public string? LastEventId { get; private set; }

    /// <summary>是否收到服务端轮换注释 `: rotate`。</summary>
    public bool Rotated { get; private set; }

    /// <summary>喂入一段文本，返回其中完整收帧的帧（0 到多个；半行留在缓冲，O(N) 扫描）。</summary>
    public IReadOnlyList<Frame> Feed(string chunk)
    {
        var outFrames = new List<Frame>();
        var scanStart = _buffer.Length;
        _buffer.Append(chunk);
        var lineStart = 0;
        var pos = scanStart;
        var total = _buffer.Length;

        while (pos < total)
        {
            if (_buffer[pos] == '\n')
            {
                var lineLen = pos - lineStart;
                if (lineLen > 0 && _buffer[lineStart + lineLen - 1] == '\r')
                {
                    lineLen--;
                }
                var line = _buffer.ToString(lineStart, lineLen);
                lineStart = pos + 1;
                ProcessLine(line, outFrames);
            }
            pos++;
        }

        if (lineStart > 0)
        {
            _buffer.Remove(0, lineStart);
        }
        return outFrames;
    }

    private void ProcessLine(string line, List<Frame> outFrames)
    {
        if (line.StartsWith(":", StringComparison.Ordinal))
        {
            if (line[1..].Trim() == "rotate") Rotated = true; // 注释/保活/轮换
        }
        else if (line.StartsWith("event:", StringComparison.Ordinal))
        {
            _eventName = line["event:".Length..].Trim();
        }
        else if (line.StartsWith("data:", StringComparison.Ordinal))
        {
            _dataLines.Add(line["data:".Length..].Trim());
        }
        else if (line == "id" || line.StartsWith("id:", StringComparison.Ordinal))
        {
            // SSE 规范：含 NUL 的 id 忽略；空 id 清空「最近 id」
            var id = line.Length > 2 ? line[3..].Trim() : "";
            if (!id.Contains('\0'))
            {
                _frameId = id.Length == 0 ? null : id;
                _sawId = true;
            }
        }
        else if (line.Length == 0)
        {
            // 空行收帧：有 data 才是帧边界，没有则只是心跳间隔
            if (_dataLines.Count > 0)
            {
                outFrames.Add(new Frame(_eventName ?? "message", string.Join("\n", _dataLines), _frameId));
                // SSE 规范：「最近事件 id」在帧派发时才更新——id 行后、帧尾前断开的半帧不得推进续传游标
                if (_sawId) LastEventId = _frameId;
            }
            _eventName = null;
            _dataLines.Clear();
            _frameId = null;
            _sawId = false;
        }
        // 其余行（retry: 等本协议未用）忽略
    }

    /// <summary>流结束时冲刷：缓冲里残留的完整 data 行收为最后一帧（无空行结尾的宽容处理）。</summary>
    public IReadOnlyList<Frame> Finish()
    {
        var outFrames = new List<Frame>();
        if (_buffer.Length > 0)
        {
            outFrames.AddRange(Feed("\n"));
        }
        if (_dataLines.Count > 0)
        {
            outFrames.Add(new Frame(_eventName ?? "message", string.Join("\n", _dataLines), _frameId));
            if (_sawId) LastEventId = _frameId;
            _eventName = null;
            _dataLines.Clear();
            _frameId = null;
            _sawId = false;
        }
        return outFrames;
    }
}
