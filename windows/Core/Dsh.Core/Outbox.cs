using System.Text.RegularExpressions;

namespace Dsh.Core;

/// <summary>
/// 发送箱（chat-outbox，与 Outbox.kt / Outbox.swift 逐条对齐）：按聊天保存尚未被服务端确认的本地消息行
/// （Sending / Sent / Failed），服务端出现对应用户行后移除。只在内存、绝不自动重发。
/// 离线排队（windows-offline-send-queue）的行不在发送箱里，由 SendQueue 保存，显示时映射成 <see cref="Entry"/>（Queued 状态）。
/// </summary>
public sealed partial class Outbox
{
    public enum EntryState
    {
        /// <summary>离线排队：请求从未发出，联网后自动补发（只用于 SendQueue 的行）。</summary>
        Queued,
        Sending,
        Sent,
        Failed
    }

    /// <summary>对账用的一条本地消息：<see cref="Failed"/> 为 true 表示请求已经发出且失败，留到第二轮才参与匹配。</summary>
    public sealed record Pending(string Text, long Window, bool Failed);

    public sealed record Entry(
        long Id,
        string ChatKey,
        string Text,
        string Display,
        IReadOnlyList<string> Receipts,
        EntryState State,
        long Window,
        /// <summary>这条本地消息的去重 requestId（带 requestId 的发送用它，手动重试原样复用）；不带 id 的发送路径为 null。</summary>
        string? RequestId = null);

    public sealed record UserRow(long? Order, string Text);

    private readonly Dictionary<string, List<Entry>> _byChat = new(StringComparer.Ordinal);
    private long _nextId = 1;

    [GeneratedRegex(@"\s+")]
    private static partial Regex MultiSpaceRegex();

    /// <summary>
    /// 预留一个显示顺序号（windows-offline-send-queue）：离线排队的行借它作为界面上的行号，与本聊天的内存发送箱行
    /// 共用同一个计数器，合并显示时按行号排序就是真实先后。
    /// </summary>
    public long ReserveId() => _nextId++;

    /// <summary>让后续行号都大于 <paramref name="id"/>：进程重启后内存计数器从头开始，而队列里可能还留着上次运行的行号。</summary>
    public void ReserveUpTo(long id)
    {
        if (_nextId <= id) _nextId = id + 1;
    }

    /// <summary>把一条已经带着行号的行原样放回发送箱（离线队列里的未发送消息点按重试时，从队列移进这里）。</summary>
    public Entry Restore(Entry entry)
    {
        ReserveUpTo(entry.Id);
        if (!_byChat.TryGetValue(entry.ChatKey, out var list))
        {
            list = [];
            _byChat[entry.ChatKey] = list;
        }
        list.Add(entry);
        return entry;
    }

    public Entry Add(
        string chatKey,
        string text,
        string display,
        IReadOnlyList<string>? receipts = null,
        long window = 0,
        string? requestId = null)
    {
        var entry = new Entry(_nextId++, chatKey, text, display, receipts ?? [], EntryState.Sending, window, requestId);
        if (!_byChat.TryGetValue(chatKey, out var list))
        {
            list = [];
            _byChat[chatKey] = list;
        }
        list.Add(entry);
        return entry;
    }

    /// <summary>换掉一条本地行重试要用的 requestId（服务端要求以 details.requestId 重试时）。</summary>
    public Entry? SetRequestId(long id, string requestId)
    {
        foreach (var (_, list) in _byChat)
        {
            var idx = list.FindIndex(e => e.Id == id);
            if (idx < 0) continue;
            var updated = list[idx] with { RequestId = requestId };
            list[idx] = updated;
            return updated;
        }
        return null;
    }

    public IReadOnlyList<Entry> Entries(string chatKey) =>
        _byChat.TryGetValue(chatKey, out var list) ? list.ToList() : [];

    public Entry? Get(long id) =>
        _byChat.Values.SelectMany(l => l).FirstOrDefault(e => e.Id == id);

    public Entry? SetState(long id, EntryState state)
    {
        foreach (var (_, list) in _byChat)
        {
            var idx = list.FindIndex(e => e.Id == id);
            if (idx < 0) continue;
            var updated = list[idx] with { State = state };
            list[idx] = updated;
            return updated;
        }
        return null;
    }

    public bool Remove(long id)
    {
        foreach (var (key, list) in _byChat)
        {
            var removed = list.RemoveAll(e => e.Id == id);
            if (removed > 0)
            {
                if (list.Count == 0) _byChat.Remove(key);
                return true;
            }
        }
        return false;
    }

    /// <summary>
    /// 两轮对账：第一轮先匹配非失败行（Sending/Sent），第二轮用剩余服务端行匹配 Failed 行，
    /// 严格要求服务端行 order &gt; entry.Window 且规范化文本相等，防止失败行抢走后来同文本消息的确认。
    /// 排队中的行请求从未发出，不参与对账。返回被移除的行 id。
    /// </summary>
    public IReadOnlyList<long> Reconcile(string chatKey, IReadOnlyList<UserRow> userRows)
    {
        if (!_byChat.TryGetValue(chatKey, out var list) || list.Count == 0 || userRows.Count == 0)
        {
            return [];
        }
        var eligible = list.Where(e => e.State != EntryState.Queued).ToList();
        var hit = MatchPending(
            eligible.Select(e => new Pending(e.Text, e.Window, e.State == EntryState.Failed)).ToList(),
            userRows);
        var gone = new HashSet<long>();
        var removedIds = new List<long>();
        for (var i = 0; i < eligible.Count; i++)
        {
            if (!hit[i]) continue;
            gone.Add(eligible[i].Id);
            removedIds.Add(eligible[i].Id);
        }
        if (removedIds.Count > 0)
        {
            list.RemoveAll(e => gone.Contains(e.Id));
            if (list.Count == 0) _byChat.Remove(chatKey);
        }
        return removedIds;
    }

    /// <summary>
    /// 两轮对账的匹配规则（单一实现，内存发送箱与离线队列共用）：第一轮按 <paramref name="pending"/> 的顺序匹配非失败行，
    /// 第二轮用剩余的服务端行匹配失败行。返回与 <paramref name="pending"/> 等长的数组，true 表示该行被服务端确认。
    /// </summary>
    public static bool[] MatchPending(IReadOnlyList<Pending> pending, IReadOnlyList<UserRow> userRows)
    {
        var hit = new bool[pending.Count];
        var usedRows = new HashSet<int>();
        foreach (var matchFailed in new[] { false, true })
        {
            for (var p = 0; p < pending.Count; p++)
            {
                if (pending[p].Failed != matchFailed) continue;
                var needle = NormalizeText(pending[p].Text);
                for (var i = 0; i < userRows.Count; i++)
                {
                    if (usedRows.Contains(i)) continue;
                    var row = userRows[i];
                    if (row.Order is not { } order || order <= pending[p].Window) continue;
                    if (NormalizeText(row.Text) != needle) continue;
                    usedRows.Add(i);
                    hit[p] = true;
                    break;
                }
            }
        }
        return hit;
    }

    private static string NormalizeText(string text) => MultiSpaceRegex().Replace(text.Trim(), " ");
}
