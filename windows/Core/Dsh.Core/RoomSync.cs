namespace Dsh.Core;

/// <summary>
/// room-chat 首屏应答里的增量游标（DS-Bot 0.4.3 起的 tip = {boot, sessionId, part, seq, roomSeq, openCounts}）。
/// 只在内存里流转：不落盘、不写日志（tech/dsbot-api 的 live-sync-043）。
/// </summary>
public sealed record RoomTip(string Boot, string SessionId, long Part, long Seq, long RoomSeq, DshJsonValue Raw);

/// <summary>
/// 群聊刷新的增量采用与 fail-closed 退回（specs/windows-app 的 windows-pixel-chat-core；tech/dsbot-api 的
/// live-sync-043）。群聊已打开后带着 tip 以 room-chat {roomId, after} 刷新：服务端只在无 cursor、末分段、同源、
/// 没有未结轮次且缺口不超一页时回 incremental:true 的一页，其余一律退回整页；这里再核对一遍（标了增量、带 tip、
/// 与请求时的 tip 同源、条目接得到已显示条目的后面），对不上就另取整页。中段整块缺失客户端无从发现（tip 的序号没有
/// 可据以核对条数的登记语义），依赖服务端 fail-closed。
/// 增量条目接在已显示的条目后面：按条目标识（id，没有时按原文字段）去重，同一条消息不会被 feed 与增量各带一次。
/// </summary>
public static class RoomSync
{
    /// <summary>解码 tip；任一关键字段缺失或非法返回 null（调用方自然回退整页）。</summary>
    public static RoomTip? DecodeTip(DshJsonValue? value)
    {
        if (value?.AsObject is not { } obj) return null;
        var boot = obj.GetNonEmptyString("boot");
        var sessionId = obj.GetNonEmptyString("sessionId");
        var part = obj.GetLong("part");
        var seq = obj.GetLong("seq");
        var roomSeq = obj.GetLong("roomSeq");
        if (boot is null || sessionId is null || part is null or < 0 || seq is null or < -1 || roomSeq is null or < 0)
        {
            return null;
        }
        return new RoomTip(boot, sessionId, part.Value, seq.Value, roomSeq.Value, value!);
    }

    /// <summary>同一个启动、同一个会话、同一个分段：只有这样的增量才可能接在已有条目后面。</summary>
    public static bool SameOrigin(RoomTip a, RoomTip? b) =>
        b is not null && a.Boot == b.Boot && a.SessionId == b.SessionId && a.Part == b.Part;

    /// <summary>增量应答能不能采用：标了 incremental、带 tip，且 tip 与请求时的 tip 同源。</summary>
    public static bool AcceptIncremental(RoomChat.RoomPage page, RoomTip after) =>
        page.Incremental && DecodeTip(page.Tip) is { } tip && SameOrigin(after, tip);

    /// <summary>
    /// 带 tip 的刷新应答怎么用。<see cref="UsePage"/> 为 true 时这一页可以直接用：<see cref="UseIncremental"/> 表示它是被采用的增量页
    /// （<see cref="Merged"/> 是接在当前列表后面的结果），否则是服务端 fail-closed 退回的整页（与首页等价，不必再取一次）。
    /// <see cref="UsePage"/> 为 false 表示要另取整页：没有应答，或标了增量却接不到当前列表后面（不同源、顺序对不上）。
    /// </summary>
    public sealed record Refresh(bool UsePage, bool UseIncremental, Incremental? Merged)
    {
        public static readonly Refresh NeedsFullPage = new(false, false, null);
    }

    public static Refresh TakeRefresh(RoomChat.RoomPage? page, RoomTip after, IReadOnlyList<DsbotModels.ChatItem> current)
    {
        if (page is null) return Refresh.NeedsFullPage;
        if (!page.Incremental) return new Refresh(true, false, null);
        var merged = MergeIncremental(current, page.Items);
        return AcceptIncremental(page, after) && merged.Accepted ? new Refresh(true, true, merged) : Refresh.NeedsFullPage;
    }

    /// <summary>条目标识：群消息行的 id（会话事件 seq 或 callId:index），没有时取 messageId；都没有为 null。</summary>
    public static string? ItemId(DsbotModels.ChatItem item)
    {
        var obj = item.Raw?.AsObject;
        return obj?.GetNonEmptyString("id") ?? obj?.GetNonEmptyString("messageId");
    }

    /// <summary>整页回退的合并结果：<see cref="KeptEarlier"/> 为 true 表示当前列表里已翻出的更早页被保留（翻页游标继续沿用旧的）。</summary>
    public sealed record FullMerge(IReadOnlyList<DsbotModels.ChatItem> Items, bool KeptEarlier);

    /// <summary>增量合并的结果。<see cref="Accepted"/> 为 false 表示顺序对不上，调用方退回整页。</summary>
    public sealed record Incremental(
        bool Accepted,
        IReadOnlyList<DsbotModels.ChatItem> Appended,
        IReadOnlyList<(int Index, DsbotModels.ChatItem Item)> Updated)
    {
        public static readonly Incremental Rejected = new(false, [], []);
    }

    /// <summary>
    /// 把增量条目接在当前列表后面。增量里已经显示过的条目不再加；同一条标识但内容变了（进行中的轮次行在变长）
    /// 就地替换；新条目必须排在全部已显示条目的后面——出现在它们前面就说明顺序对不上，拒绝这一页。
    /// 返回值只描述变化，不改动 <paramref name="current"/>。
    /// </summary>
    public static Incremental MergeIncremental(
        IReadOnlyList<DsbotModels.ChatItem> current,
        IReadOnlyList<DsbotModels.ChatItem> incoming)
    {
        var working = current.ToList();
        var knownAt = new int[incoming.Count];
        var appended = new List<DsbotModels.ChatItem>();
        var updated = new List<(int Index, DsbotModels.ChatItem Item)>();
        for (var i = 0; i < incoming.Count; i++)
        {
            var item = incoming[i];
            var index = FindIndex(working, item);
            knownAt[i] = index;
            if (index < 0)
            {
                appended.Add(item);
                working.Add(item);
                continue;
            }
            if (Equals(working[index].Raw, item.Raw)) continue;
            working[index] = item;
            updated.Add((index, item));
        }
        var lastKnown = -1;
        for (var i = 0; i < knownAt.Length; i++)
        {
            if (knownAt[i] >= 0) lastKnown = i;
        }
        for (var i = 0; i < lastKnown; i++)
        {
            // 新条目排在已显示条目的前面：它本该更早出现，接不到末尾
            if (knownAt[i] < 0) return Incremental.Rejected;
        }
        return new Incremental(true, appended, updated);
    }

    /// <summary>
    /// fail-closed 退回的整页：与当前列表有重叠时保留当前列表里早于重叠点的那一段（已经翻出来的更早页），
    /// 其余以整页为准；没有重叠（更早页还没翻出来、列表本来就空、或者新消息多到把旧页顶出去了）就整页替换。
    /// </summary>
    public static FullMerge MergeFull(
        IReadOnlyList<DsbotModels.ChatItem> current,
        IReadOnlyList<DsbotModels.ChatItem> full,
        bool keepEarlier)
    {
        if (!keepEarlier || current.Count == 0) return new FullMerge(full, false);
        for (var f = 0; f < full.Count; f++)
        {
            var index = FindIndex(current, full[f]);
            if (index < 0) continue;
            return new FullMerge(current.Take(index).Concat(full.Skip(f)).ToList(), index > 0);
        }
        return new FullMerge(full, false);
    }

    /// <summary>更早的一页接在当前列表前面：页里已经显示过的条目（交界处的重叠）不再加。</summary>
    public static IReadOnlyList<DsbotModels.ChatItem> MergeEarlier(
        IReadOnlyList<DsbotModels.ChatItem> current,
        IReadOnlyList<DsbotModels.ChatItem> earlier) =>
        earlier.Where(item => FindIndex(current, item) < 0).Concat(current).ToList();

    /// <summary>在列表里找同一条目的位置：两边都有标识时按标识，都没有时按原文字段相等；找不到返回 -1。</summary>
    private static int FindIndex(IReadOnlyList<DsbotModels.ChatItem> items, DsbotModels.ChatItem item)
    {
        var id = ItemId(item);
        for (var i = items.Count - 1; i >= 0; i--)
        {
            var otherId = ItemId(items[i]);
            if (id is not null && otherId is not null)
            {
                if (otherId == id) return i;
                continue;
            }
            if (id is null && otherId is null && Equals(items[i].Raw, item.Raw)) return i;
        }
        return -1;
    }
}
