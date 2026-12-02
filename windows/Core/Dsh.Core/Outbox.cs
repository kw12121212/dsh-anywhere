using System.Text.RegularExpressions;

namespace Dsh.Core;

/// <summary>
/// 发送箱（chat-outbox，与 Outbox.kt / Outbox.swift 逐条对齐）：按聊天保存尚未被服务端确认的本地消息行
/// （Sending / Sent / Failed），服务端出现对应用户行后移除。只在内存、绝不自动重发。
/// </summary>
public sealed partial class Outbox
{
    public enum EntryState
    {
        Sending,
        Sent,
        Failed
    }

    public sealed record Entry(
        long Id,
        string ChatKey,
        string Text,
        string Display,
        IReadOnlyList<string> Receipts,
        EntryState State,
        long Window);

    public sealed record UserRow(long? Order, string Text);

    private readonly Dictionary<string, List<Entry>> _byChat = new(StringComparer.Ordinal);
    private long _nextId = 1;

    [GeneratedRegex(@"\s+")]
    private static partial Regex MultiSpaceRegex();

    public Entry Add(string chatKey, string text, string display, IReadOnlyList<string>? receipts = null, long window = 0)
    {
        var entry = new Entry(_nextId++, chatKey, text, display, receipts ?? [], EntryState.Sending, window);
        if (!_byChat.TryGetValue(chatKey, out var list))
        {
            list = [];
            _byChat[chatKey] = list;
        }
        list.Add(entry);
        return entry;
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
    /// 严格要求服务端行 order > entry.Window 且规范化文本相等，防止失败行抢走后来同文本消息的确认。
    /// </summary>
    public IReadOnlyList<long> Reconcile(string chatKey, IReadOnlyList<UserRow> userRows)
    {
        if (!_byChat.TryGetValue(chatKey, out var list) || list.Count == 0 || userRows.Count == 0)
        {
            return [];
        }

        var usedRows = new HashSet<int>();
        var removedIds = new List<long>();

        void Pass(bool matchFailed)
        {
            foreach (var entry in list.ToList())
            {
                var isFailed = entry.State == EntryState.Failed;
                if (isFailed != matchFailed) continue;
                var needle = NormalizeText(entry.Text);
                for (var i = 0; i < userRows.Count; i++)
                {
                    if (usedRows.Contains(i)) continue;
                    var row = userRows[i];
                    if (row.Order is not { } order || order <= entry.Window) continue;
                    if (NormalizeText(row.Text) == needle)
                    {
                        usedRows.Add(i);
                        removedIds.Add(entry.Id);
                        break;
                    }
                }
            }
        }

        Pass(matchFailed: false);
        Pass(matchFailed: true);

        if (removedIds.Count > 0)
        {
            var removedSet = new HashSet<long>(removedIds);
            list.RemoveAll(e => removedSet.Contains(e.Id));
            if (list.Count == 0) _byChat.Remove(chatKey);
        }
        return removedIds;
    }

    private static string NormalizeText(string text) => MultiSpaceRegex().Replace(text.Trim(), " ");
}
