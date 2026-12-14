using System.Text;
using System.Text.RegularExpressions;
using Xunit;

namespace Dsh.Core.Tests;

/// <summary>
/// 读取 windows/App 源码锁定视图层写法（tech/windows-client 的 source-pinned-app-wiring 与
/// app-no-same-name-action-funcbool-overload）：App 工程不进回归命令、也没有界面测试，只有读源码的断言能拦住这类回退。
/// </summary>
public sealed partial class AppSourceWiringTests
{
    // 方法声明：可见性修饰符开头，取方法名与第一个参数的类型（只认 Action 与 Func<bool> 两种）
    [GeneratedRegex(@"\b(?:private|internal|public|protected)\s+(?:static\s+|async\s+|override\s+|virtual\s+)*[\w<>\[\]?,. ]+?\s+(\w+)\s*\(\s*(Action|Func<bool>)\s+\w+")]
    private static partial Regex WrapperDeclaration();

    /// <summary>同一个名字既有 Action 参数又有 Func&lt;bool&gt; 参数的方法名（按名称排序去重）。</summary>
    private static IReadOnlyList<string> SameNameActionAndFuncBoolOverloads(IEnumerable<string> sources)
    {
        var kinds = new Dictionary<string, HashSet<string>>(StringComparer.Ordinal);
        foreach (var source in sources)
        {
            foreach (Match m in WrapperDeclaration().Matches(source))
            {
                var name = m.Groups[1].Value;
                if (!kinds.TryGetValue(name, out var set)) kinds[name] = set = [];
                set.Add(m.Groups[2].Value);
            }
        }
        return kinds.Where(kv => kv.Value.Count == 2).Select(kv => kv.Key).OrderBy(n => n, StringComparer.Ordinal).ToList();
    }

    [Fact]
    public void AppSource_HasNoSameNameActionAndFuncBoolOverloads()
    {
        // Action 与 Func<bool> 同名重载并存时，`() => handled = action()` 会被推断成 Func<bool> 而调回自己，按下快捷键即栈溢出退出
        // （lessons/coding/action-func-bool-lambda-func-bool），编译器不报错。扫描 windows/App 全部手写源码（不含 bin、obj 生成物）。
        var appDir = Path.Combine(TestFixtures.RepoRoot, "windows", "App");
        var sep = Path.DirectorySeparatorChar;
        var files = Directory.EnumerateFiles(appDir, "*.cs", SearchOption.AllDirectories)
            .Where(f => !f.Contains($"{sep}obj{sep}", StringComparison.Ordinal) && !f.Contains($"{sep}bin{sep}", StringComparison.Ordinal))
            .ToList();
        Assert.NotEmpty(files);
        Assert.Contains(files, f => f.EndsWith($"{sep}MainWindow.xaml.cs", StringComparison.Ordinal));
        Assert.Empty(SameNameActionAndFuncBoolOverloads(files.Select(f => File.ReadAllText(f, Encoding.UTF8))));
    }

    [Fact]
    public void SameNameOverloadScan_FlagsASyntheticViolation()
    {
        // 违规样本：与无返回值包装器同名的布尔包装器（当年栈溢出的写法）——扫描必须命中，否则上面的用例形同虚设
        const string Violation = """
            private void RunSafely(Action action) { try { action(); } catch { } }
            private bool RunSafely(Func<bool> action) { var handled = false; RunSafely(() => handled = action()); return handled; }
            """;
        Assert.Equal(["RunSafely"], SameNameActionAndFuncBoolOverloads([Violation]));
        // 合规写法：布尔包装器另起名字，转调用语句体 lambda
        const string Compliant = """
            private void RunSafely(Action action) { try { action(); } catch { } }
            private bool TryRun(Func<bool> action) { var handled = false; RunSafely(() => { handled = action(); }); return handled; }
            """;
        Assert.Empty(SameNameActionAndFuncBoolOverloads([Compliant]));
        // 分在两个文件里同样算违规（partial class 的两半）
        Assert.Equal(
            ["Guard"],
            SameNameActionAndFuncBoolOverloads(["internal static void Guard(Action a) { }", "internal static bool Guard(Func<bool> f) => f();"]));
    }
}
