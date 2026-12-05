namespace Dsh.Core;

/// <summary>
/// DS-Bot 版本握手（0.3.10 起，与 android/core DsbotHello.kt 对齐）：
/// POST /api/bot {endpoint:"hello", payload:{api:[客户端支持的版本]}} 返回协商后的 api、
/// capabilities 名单与 notices 游标（boot/seq）；feed 订阅的首帧 hello 也带 api/boot/seq，
/// 0.4.3 起另带 resumed（服务端是否已补发断开期间事件）。
/// </summary>
public static class DsbotHello
{
    /// <summary>本客户端理解的 api 版本（与 ds-bot mobile.js 的 API_VERSION 对齐）。</summary>
    public const int ClientApi = 1;

    /// <summary>hello 请求的 payload：只提供客户端支持的版本，由服务端选双方共有的最高版本（与 ClientApi 对齐）。</summary>
    public const string RequestPayload = "{\"api\":[1]}";

    /// <summary>hello 端点应答。api 为 null 表示双方没有共同版本（协商失败）。</summary>
    public sealed record Hello(
        int? Api,
        IReadOnlySet<string> Capabilities,
        string? Boot,
        long? Seq,
        string? PluginVersion)
    {
        public bool Equals(Hello? other) =>
            other is not null &&
            Api == other.Api &&
            Boot == other.Boot &&
            Seq == other.Seq &&
            PluginVersion == other.PluginVersion &&
            Capabilities.SetEquals(other.Capabilities);

        public override int GetHashCode() => HashCode.Combine(Api, Boot, Seq, PluginVersion, Capabilities.Count);
    }

    /// <summary>
    /// feed 首帧 hello；Resumed 为 0.4.3 起的续传结果（true = 服务端已补发断开期间的事件，旧版缺省 null）。
    /// </summary>
    public sealed record FeedHello(
        string? Revision,
        int? Api,
        string? Boot,
        long? Seq,
        bool? Resumed = null)
    {
        /// <summary>是否需要重拉当前聊天页：只有服务端确认续传（resumed=true）时断开期间的 message/stream 已补发。</summary>
        public bool NeedsChatReload => Resumed != true;
    }

    /// <summary>解码 hello 应答；没有 capabilities 数组即不是可信的握手应答，返回 null。</summary>
    public static Hello? Decode(DshJsonValue value)
    {
        if (value.AsObject is not { } obj) return null;
        var caps = obj.GetArray("capabilities");
        if (caps is null) return null;

        var names = new HashSet<string>(StringComparer.Ordinal);
        foreach (var item in caps)
        {
            if (item.AsString is { } s) names.Add(s);
        }
        return new Hello(
            Api: obj.GetInt("api"),
            Capabilities: names,
            Boot: obj.GetString("boot"),
            Seq: obj.GetLong("seq"),
            PluginVersion: obj.GetObject("plugin")?.GetString("version"));
    }

    /// <summary>解码 feed 的 hello 帧（0.3.6 只有 revision，其余字段为 null）；非对象返回 null。</summary>
    public static FeedHello? DecodeFeedHello(string dataJson) =>
        DshJson.Parse(dataJson)?.AsObject is { } obj
            ? new FeedHello(
                Revision: obj.GetScalar("revision"),
                Api: obj.GetInt("api"),
                Boot: obj.GetString("boot"),
                Seq: obj.GetLong("seq"),
                Resumed: obj.GetBool("resumed"))
            : null;
}

/// <summary>
/// 远端能力集合：新功能的入口一律经 Has 判定（与 android/core Capabilities 对齐）。
/// Declared：hello 成功且协商出客户端支持的 api——只认名单里声明的能力；
/// Legacy：远端没有 hello（0.3.6 及更早）或读取失败——新能力全部不可用；
/// Incompatible：hello 可用但没有共同 api 版本——新能力不可用，并按版本不一致提示。
/// </summary>
public sealed record Capabilities(Capabilities.CapabilityMode ModeKind, IReadOnlySet<string> Names, string? Boot)
{
    public enum CapabilityMode
    {
        Declared,
        Legacy,
        Incompatible
    }

    public CapabilityMode Mode => ModeKind;

    /// <summary>能力是否可用：只有 Declared 且名单里声明了才算。</summary>
    public bool Has(string name) => Mode == CapabilityMode.Declared && Names.Contains(name);

    /// <summary>是否应按版本不一致显示提示条（与 update-check 的版本比对并列）。</summary>
    public bool VersionMismatch => Mode == CapabilityMode.Incompatible;

    /// <summary>
    /// feed 首帧 hello 到达时是否需要重读（连同 update-check）：boot 与读取时不同即远端已重启或换了插件；
    /// hello 不再带 boot 而当前不是 Legacy，说明远端退回了不支持握手的版本，旧能力集合必须作废。
    /// </summary>
    public bool ShouldReread(DsbotHello.FeedHello hello) =>
        hello.Boot is null ? Mode != CapabilityMode.Legacy : hello.Boot != Boot;

    public bool Equals(Capabilities? other) =>
        other is not null &&
        ModeKind == other.ModeKind &&
        Boot == other.Boot &&
        Names.SetEquals(other.Names);

    public override int GetHashCode() => HashCode.Combine(ModeKind, Boot, Names.Count);

    public static Capabilities Legacy { get; } = new(CapabilityMode.Legacy, new HashSet<string>(), null);

    /// <summary>由 hello 应答的解码结果构造（App 把 DsbotApi.ParseResponse 的结果交给这里）。</summary>
    public static Capabilities From(DsbotApi.Result result)
    {
        if (result is not DsbotApi.Result.Ok ok) return Legacy;
        var hello = DsbotHello.Decode(ok.Value);
        if (hello is null) return Legacy;
        if (hello.Api is null || hello.Api > DsbotHello.ClientApi)
        {
            return new Capabilities(CapabilityMode.Incompatible, new HashSet<string>(), hello.Boot);
        }
        return new Capabilities(CapabilityMode.Declared, hello.Capabilities, hello.Boot);
    }
}

/// <summary>
/// 远端 DS-Bot/dsh 版本读取与基准比对（与 android/core DsbotVersions.kt 对齐；来源字段是
/// update-check 的 value.current 与 value.dsh.current）：与已测基准不一致时提示但尽力可用，
/// 读不到按未知降级。语义化比较支持预发布段（0.2.2-rc.1 &lt; 0.2.2），规则与 ds-bot update.js 的 newer() 对齐。
/// </summary>
public static partial class DsbotVersions
{
    /// <summary>已测基准：DS-Bot 0.4.7（dsbot-compat-047 实测，见 android/core/src/spike/FINDINGS.md「DS-Bot 0.4.7 兼容基线」节）/ dsh 0.2.2-rc.3。</summary>
    public const string BaselineDsBot = "0.4.7";
    public const string BaselineDsh = "0.2.2-rc.3";

    public sealed record Remote(string? DsBot, string? Dsh);

    public enum Verdict
    {
        Matched,
        Mismatched,
        Unknown
    }

    /// <summary>从 update-check 的 value 解码两个版本字段（缺字段即 null → 未知）。</summary>
    public static Remote FromUpdateCheck(DshJsonValue value)
    {
        var obj = value.AsObject;
        var dsh = obj?.GetObject("dsh")?.GetString("current");
        return new Remote(obj?.GetString("current"), dsh);
    }

    /// <summary>与基准比对：任一为 null → Unknown；全部相等 → Matched；否则 Mismatched。</summary>
    public static Verdict AgainstBaseline(Remote remote, string? dsBotBaseline = BaselineDsBot, string? dshBaseline = BaselineDsh)
    {
        if (remote.DsBot is null || remote.Dsh is null) return Verdict.Unknown;
        return remote.DsBot == dsBotBaseline && remote.Dsh == dshBaseline
            ? Verdict.Matched
            : Verdict.Mismatched;
    }

    /// <summary>
    /// 版本提示条内容（null = 不显示）：update-check 读到的版本与基准不一致，或 hello
    /// 协商不出共同 api 版本（即使读不到版本也提示）。返回 (DS-Bot 版本, dsh 版本)，
    /// 读不到的一侧为 "?"；读不到版本且能力握手正常时不提示。
    /// </summary>
    public static (string DsBot, string Dsh)? Banner(Remote? remote, Capabilities capabilities)
    {
        var mismatch = remote is not null && AgainstBaseline(remote) == Verdict.Mismatched;
        if (!mismatch && !capabilities.VersionMismatch) return null;
        return (remote?.DsBot ?? "?", remote?.Dsh ?? "?");
    }

    /// <summary>语义化比较：a &gt; b 返回正数、相等 0、小于负数；解析失败按字符串序（稳定不抛错）。</summary>
    public static int Compare(string a, string b)
    {
        var pa = Parse(a);
        var pb = Parse(b);
        if (pa is null || pb is null) return string.CompareOrdinal(a, b);

        for (var i = 0; i < 3; i++)
        {
            if (pa.Value.nums[i] != pb.Value.nums[i]) return pa.Value.nums[i].CompareTo(pb.Value.nums[i]);
        }
        // 预发布段：无 > 有（1.0.0 > 1.0.0-rc.1）；都有按点分段数值+字典序
        var x = pa.Value.pre;
        var y = pb.Value.pre;
        if (x is null && y is null) return 0;
        if (x is null) return 1;
        if (y is null) return -1;
        var xs = x.Split('.');
        var ys = y.Split('.');
        for (var i = 0; i < Math.Max(xs.Length, ys.Length); i++)
        {
            var xa = i < xs.Length ? xs[i] : null;
            var ya = i < ys.Length ? ys[i] : null;
            if (xa is null) return -1;
            if (ya is null) return 1;
            var xn = int.TryParse(xa, System.Globalization.NumberStyles.None, System.Globalization.CultureInfo.InvariantCulture, out var xnVal) ? xnVal : (int?)null;
            var yn = int.TryParse(ya, System.Globalization.NumberStyles.None, System.Globalization.CultureInfo.InvariantCulture, out var ynVal) ? ynVal : (int?)null;
            if (xn is not null && yn is not null)
            {
                if (xn != yn) return xn.Value.CompareTo(yn.Value);
            }
            else
            {
                var c = string.CompareOrdinal(xa, ya);
                if (c != 0) return c;
            }
        }
        return 0;
    }

    [System.Text.RegularExpressions.GeneratedRegex(@"^v?([0-9]+)\.([0-9]+)\.([0-9]+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$")]
    private static partial System.Text.RegularExpressions.Regex VersionRegex();

    private static (int[] nums, string? pre)? Parse(string v)
    {
        var m = VersionRegex().Match(v.Trim());
        if (!m.Success) return null;
        if (!int.TryParse(m.Groups[1].Value, System.Globalization.NumberStyles.None, System.Globalization.CultureInfo.InvariantCulture, out var major) ||
            !int.TryParse(m.Groups[2].Value, System.Globalization.NumberStyles.None, System.Globalization.CultureInfo.InvariantCulture, out var minor) ||
            !int.TryParse(m.Groups[3].Value, System.Globalization.NumberStyles.None, System.Globalization.CultureInfo.InvariantCulture, out var patch))
        {
            return null;
        }
        return ([major, minor, patch], m.Groups[4].Value.Length == 0 ? null : m.Groups[4].Value);
    }
}
