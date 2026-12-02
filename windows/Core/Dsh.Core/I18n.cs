namespace Dsh.Core;

public enum Lang
{
    Zh,
    En
}

/// <summary>
/// 界面语言枚举与线程安全文案切换（与 I18n.kt / I18n.swift 对齐）。
/// </summary>
public static class I18n
{
    private sealed class State
    {
        public readonly object Lock = new();
        public Lang Fixed = Lang.Zh;
        public Func<Lang>? Source;
    }

    private static readonly State Shared = new();
    private static readonly AsyncLocal<Lang?> ScopedLang = new();

    public static IDisposable WithLang(Lang lang)
    {
        var previous = ScopedLang.Value;
        ScopedLang.Value = lang;
        return new LangScope(previous);
    }

    private sealed class LangScope(Lang? previous) : IDisposable
    {
        public void Dispose() => ScopedLang.Value = previous;
    }

    public static Func<Lang>? Source
    {
        get { lock (Shared.Lock) return Shared.Source; }
        set { lock (Shared.Lock) Shared.Source = value; }
    }

    public static Lang Current
    {
        get
        {
            if (ScopedLang.Value is { } scoped) return scoped;
            Func<Lang>? src;
            Lang fixedLang;
            lock (Shared.Lock)
            {
                src = Shared.Source;
                fixedLang = Shared.Fixed;
            }
            return src?.Invoke() ?? fixedLang;
        }
        set { lock (Shared.Lock) Shared.Fixed = value; }
    }

    public static string Tr(string zh, string en) => Current == Lang.En ? en : zh;

    /// <summary>
    /// 截断到 max 个 UTF-16 单元（含省略号 "…"），不切开代理对。
    /// </summary>
    public static string Clip(string s, int maxUtf16)
    {
        if (maxUtf16 <= 0) return "…";
        if (s.Length <= maxUtf16) return s;
        var end = maxUtf16 - 1;
        if (end > 0 && char.IsHighSurrogate(s[end - 1]))
        {
            end--;
        }
        return s[..end] + "…";
    }
}
