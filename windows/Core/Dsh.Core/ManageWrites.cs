namespace Dsh.Core;

/// <summary>
/// Bot/群管理字段级写端点的乐观叠加装饰层（tech/windows-client windows-manage-optimistic-writes）：
/// 补丁只存在于展示装饰层——Overlay 不修改入参，控制器 _lastState 与 _localRevision 恒存服务端原文。
/// 写成功后补拉 state 再清补丁，失败丢弃补丁即刻回到服务端真实态。
/// </summary>
public static class ManageWrites
{
    public abstract record Effect
    {
        public sealed record Fields(string Kind, string Id, DshJsonObject PatchFields) : Effect;
        public sealed record Insert(string Kind, DshJsonObject Object) : Effect;
        public sealed record MainBot(string Id, bool Main) : Effect;
    }

    public sealed record Patch(string Key, Effect PatchEffect);

    public static DshJsonObject Overlay(DshJsonObject state, IReadOnlyList<Patch> patches)
    {
        if (patches.Count == 0) return state;
        var current = state;
        foreach (var patch in patches)
        {
            current = patch.PatchEffect switch
            {
                Effect.Fields f => ApplyFields(current, f.Kind, f.Id, f.PatchFields),
                Effect.Insert ins => ApplyInsert(current, ins.Kind, ins.Object),
                Effect.MainBot mb => ApplyMainBot(current, mb.Id, mb.Main),
                _ => current
            };
        }
        return current;
    }

    private static DshJsonObject ApplyFields(DshJsonObject state, string kind, string id, DshJsonObject fields)
    {
        if (state.GetArray(kind) is not { } arr) return state;
        var list = arr.ToList();
        var idx = list.FindIndex(v => v.AsObject?.GetString("id") == id);
        if (idx < 0 || list[idx].AsObject is not { } existing) return state;
        list[idx] = MergeObject(existing, fields);
        return SetKey(state, kind, new DshJsonArray(list));
    }

    private static DshJsonObject ApplyInsert(DshJsonObject state, string kind, DshJsonObject obj)
    {
        var id = obj.GetString("id");
        if (id is null) return state;
        var list = (state.GetArray(kind) ?? []).ToList();
        var idx = list.FindIndex(v => v.AsObject?.GetString("id") == id);
        if (idx >= 0 && list[idx].AsObject is { } existing)
        {
            list[idx] = MergeObject(existing, obj);
        }
        else
        {
            list.Add(obj);
        }
        return SetKey(state, kind, new DshJsonArray(list));
    }

    private static DshJsonObject ApplyMainBot(DshJsonObject state, string id, bool main)
    {
        var mains = state.GetStringList("mainBotIds").ToList();
        if (main)
        {
            if (!mains.Contains(id)) mains.Add(id);
        }
        else
        {
            mains.RemoveAll(x => x == id);
        }
        var next = SetKey(state, "mainBotIds", new DshJsonArray(mains.Select(m => (DshJsonValue)new DshJsonString(m)).ToList()));
        if (main)
        {
            // 服务端设为 Main 时同时清掉 hidden
            next = ApplyFields(next, "bots", id, new DshJsonObject([new KeyValuePair<string, DshJsonValue>("hidden", DshJsonNull.Instance)]));
        }
        return next;
    }

    private static DshJsonObject MergeObject(DshJsonObject target, DshJsonObject fields)
    {
        var entries = new List<KeyValuePair<string, DshJsonValue>>(target.Entries);
        foreach (var (k, v) in fields.Entries)
        {
            entries.RemoveAll(e => e.Key == k);
            if (!v.IsNull)
            {
                entries.Add(new KeyValuePair<string, DshJsonValue>(k, v));
            }
        }
        return new DshJsonObject(entries);
    }

    private static DshJsonObject SetKey(DshJsonObject obj, string key, DshJsonValue value)
    {
        var entries = new List<KeyValuePair<string, DshJsonValue>>(obj.Entries);
        var idx = entries.FindIndex(e => e.Key == key);
        if (idx >= 0) entries[idx] = new KeyValuePair<string, DshJsonValue>(key, value);
        else entries.Add(new KeyValuePair<string, DshJsonValue>(key, value));
        return new DshJsonObject(entries);
    }
}
