using System.Globalization;
using System.Text;

namespace Dsh.Core;

public sealed class PixelSceneSpecException(string message) : Exception(message);

/// <summary>
/// 场景规格参数表（tech/pixel-scene 的 scene-spec-single-source）：场景逻辑的唯一真相源是
/// testdata/pixel-office/scene-spec.json，本类只按规则 id 与参数名取值，实现里不写死任何规格参数。
/// 取值时缺规则、缺参数或类型不符一律抛错，不退回内置默认值。
/// </summary>
public sealed class PixelSceneSpec
{
    private readonly Dictionary<string, DshJsonObject> _rules = new(StringComparer.Ordinal);

    public IReadOnlyCollection<string> RuleIds => _rules.Keys;

    public static PixelSceneSpec Load(string json)
    {
        if (DshJson.Parse(json)?.AsObject is not { } root) throw new PixelSceneSpecException("场景规格不是 JSON 对象");
        var spec = new PixelSceneSpec();
        var partitions = root.GetObject("partitions");
        if (partitions is null) throw new PixelSceneSpecException("场景规格缺 partitions");
        foreach (var (_, partition) in partitions.Entries)
        {
            if (partition.AsObject?.GetArray("rules") is not { } rules) continue;
            foreach (var rule in rules)
            {
                if (rule.AsObject is not { } ruleObj) continue;
                var id = ruleObj.GetNonEmptyString("id");
                var parameters = ruleObj.GetObject("params");
                if (id is null || parameters is null) continue;
                if (!spec._rules.TryAdd(id, parameters))
                {
                    throw new PixelSceneSpecException($"场景规格的规则 id 重复：{id}");
                }
            }
        }
        if (spec._rules.Count == 0) throw new PixelSceneSpecException("场景规格没有任何规则");
        return spec;
    }

    public bool Has(string ruleId) => _rules.ContainsKey(ruleId);

    private DshJsonObject Rule(string ruleId) =>
        _rules.TryGetValue(ruleId, out var rule) ? rule : throw new PixelSceneSpecException($"场景规格缺规则 {ruleId}");

    public int Int(string ruleId, string param)
    {
        var value = Rule(ruleId).GetInt(param);
        if (value is null) throw new PixelSceneSpecException($"场景规格规则 {ruleId} 的参数 {param} 缺失或不是整数");
        return value.Value;
    }

    public string String(string ruleId, string param)
    {
        var value = Rule(ruleId).GetNonEmptyString(param);
        if (value is null) throw new PixelSceneSpecException($"场景规格规则 {ruleId} 的参数 {param} 缺失或不是非空字符串");
        return value;
    }

    /// <summary>逗号分隔的字符串参数，按登记顺序返回（如状态优先级与可走范围）。</summary>
    public IReadOnlyList<string> List(string ruleId, string param) =>
        String(ruleId, param).Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);

    /// <summary>断言参数取值就是本实现支持的取值，否则抛错：规格改了取值而实现没跟上时必须失败。</summary>
    public void Require(string ruleId, string param, string implemented)
    {
        var value = String(ruleId, param);
        if (value != implemented)
        {
            throw new PixelSceneSpecException($"场景规格规则 {ruleId} 的参数 {param} 为 {value}，本实现只实现 {implemented}");
        }
    }

    public DshJsonValue? Raw(string ruleId, string param) => Rule(ruleId)[param];
}

/// <summary>码点字典序比较（scene-spec 的 serialization-codepoint-order）：按 Unicode 码点逐字符比较，不用区域敏感或规范等价比较。</summary>
public static class PixelCodepointOrder
{
    public static int Compare(string? a, string? b)
    {
        if (ReferenceEquals(a, b)) return 0;
        if (a is null) return -1;
        if (b is null) return 1;
        // UTF-16 码元序与码点序只在增补平面字符上不同；逐 Rune 比较消除这一差异。
        var ea = a.EnumerateRunes();
        var eb = b.EnumerateRunes();
        while (true)
        {
            var ma = ea.MoveNext();
            var mb = eb.MoveNext();
            if (!ma || !mb) return ma.CompareTo(mb);
            var diff = ea.Current.Value.CompareTo(eb.Current.Value);
            if (diff != 0) return diff;
        }
    }

    public static bool Contains(string value, string keyword) => value.Contains(keyword, StringComparison.Ordinal);

    public static string Min(IEnumerable<string> values) => values.Order(PixelCodepointComparer.Instance).First();
}

/// <summary>码点字典序比较器（供排序与有序集合使用）。</summary>
public sealed class PixelCodepointComparer : IComparer<string?>
{
    public static readonly PixelCodepointComparer Instance = new();

    public int Compare(string? x, string? y) => PixelCodepointOrder.Compare(x, y);
}
