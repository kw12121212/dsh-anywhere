using System.Text;

namespace Dsh.Core.Tests;

internal static class TestFixtures
{
    private static readonly Lazy<string> RepoRootLazy = new(FindRepoRoot);

    public static string RepoRoot => RepoRootLazy.Value;

    public static string LoadText(string relativeToTestdata)
    {
        var fullPath = Path.Combine(RepoRoot, "testdata", relativeToTestdata.Replace('/', Path.DirectorySeparatorChar));
        return File.ReadAllText(fullPath, Encoding.UTF8);
    }

    public static string DsbotText(string fileName) => LoadText(Path.Combine("dsbot", fileName));

    private static string FindRepoRoot()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir is not null)
        {
            if (File.Exists(Path.Combine(dir.FullName, "package.json")) &&
                Directory.Exists(Path.Combine(dir.FullName, "testdata")))
            {
                return dir.FullName;
            }
            dir = dir.Parent;
        }
        throw new InvalidOperationException("无法从测试输出目录向上定位仓库根与 testdata/");
    }
}
