using Dsh.Core;
using Xunit;

namespace Dsh.Core.Tests;

public sealed class HarnessUrlAndConfigTests
{
    private static DshJsonObject LoadVectors()
    {
        var raw = TestFixtures.LoadText("harness-url-vectors.json");
        return Assert.IsType<DshJsonObject>(DshJson.Parse(raw));
    }

    [Fact]
    public void Json_StrictNumberGrammar_DeepNesting_OrderAndSurrogates()
    {
        Assert.Null(DshJson.Parse("01"));
        Assert.Null(DshJson.Parse("-"));
        Assert.Null(DshJson.Parse("1.5e"));
        Assert.Null(DshJson.Parse("1.5e+"));
        Assert.Null(DshJson.Parse("{\"a\":1} trailing"));
        Assert.Null(DshJson.Parse("\"unterminated\n\""));
        Assert.Null(DshJson.Parse("\"\\uD83D\"")); // lone high surrogate
        Assert.Null(DshJson.Parse("\"\\uDE00\"")); // lone low surrogate

        // Valid surrogate pair
        var emoji = DshJson.Parse("\"\\uD83D\\uDE00\"");
        Assert.Equal("😀", emoji?.AsString);

        // Order preservation
        var obj = Assert.IsType<DshJsonObject>(DshJson.Parse("""{"z":1,"a":2,"m":3}"""));
        Assert.Equal(["z", "a", "m"], obj.Keys.ToArray());
        Assert.Equal("""{"z":1,"a":2,"m":3}""", DshJson.Encode(obj));

        // Depth limit (512 ok, >512 rejected)
        var deepOk = new string('[', 512) + new string(']', 512);
        Assert.NotNull(DshJson.Parse(deepOk));
        var tooDeep = new string('[', 513) + new string(']', 513);
        Assert.Null(DshJson.Parse(tooDeep));
    }

    [Fact]
    public void NormalizeVectors_AllSharedCasesMatch()
    {
        var vectors = LoadVectors();
        var cases = Assert.IsAssignableFrom<IReadOnlyList<DshJsonValue>>(vectors.GetArray("normalize"));
        Assert.True(cases.Count >= 15);

        for (var i = 0; i < cases.Count; i++)
        {
            var m = Assert.IsType<DshJsonObject>(cases[i]);
            var input = m.GetString("input")!;
            var valid = m.GetBool("valid")!.Value;
            if (valid)
            {
                var expected = m.GetString("stripped")!;
                Assert.Equal(expected, HarnessUrl.Normalize(input));
                Assert.Null(HarnessUrl.GetErrorCategory(input));
            }
            else
            {
                var expectedCat = m.GetString("errorCategory") switch
                {
                    "empty" => HarnessUrl.ErrorCategory.Empty,
                    "malformed" => HarnessUrl.ErrorCategory.Malformed,
                    "notAbsolute" => HarnessUrl.ErrorCategory.NotAbsolute,
                    "unsupportedScheme" => HarnessUrl.ErrorCategory.UnsupportedScheme,
                    var other => throw new InvalidOperationException($"未知类别: {other}")
                };
                var ex = Assert.Throws<HarnessUrl.ValidationException>(() => HarnessUrl.Normalize(input));
                Assert.Equal(expectedCat, ex.Category);
                Assert.DoesNotContain("abc123", ex.Message);
                Assert.Equal(expectedCat, HarnessUrl.GetErrorCategory(input));
            }
        }
    }

    [Fact]
    public void Redact_HasToken_And_TailnetHost()
    {
        Assert.Equal("https://dsh.example.test/", HarnessUrl.Redact("https://dsh.example.test/?token=abc123"));
        Assert.Equal("https://user:xxxxx@dsh.example.test/", HarnessUrl.Redact("https://user:secret@dsh.example.test/"));
        Assert.Equal("<无法解析的地址>", HarnessUrl.Redact("not a url token=abc123"));

        Assert.True(HarnessUrl.HasToken("https://dsh.example.test/?token=abc123"));
        Assert.True(HarnessUrl.HasToken("https://dsh.example.test/?%74oken=abc"));
        Assert.False(HarnessUrl.HasToken("https://dsh.example.test/?Token=2&tokens=1"));
        Assert.False(HarnessUrl.HasToken("not a url"));

        Assert.True(HarnessUrl.IsTailnetHost("host.tail1234.ts.net"));
        Assert.True(HarnessUrl.IsTailnetHost("100.64.0.1"));
        Assert.True(HarnessUrl.IsTailnetHost("100.127.255.254"));
        Assert.False(HarnessUrl.IsTailnetHost("100.63.0.1"));
        Assert.False(HarnessUrl.IsTailnetHost("100.128.0.1"));
        Assert.True(HarnessUrl.IsTailnetHost("[fd7a:115c:a1e0::1]"));
        Assert.False(HarnessUrl.IsTailnetHost("127.0.0.1"));
        Assert.False(HarnessUrl.IsTailnetHost("example.com"));

        // 边界：拒绝路径/查询/片段中的空白或控制字符；IPv6 压缩规范化；ExtractHost 拒绝非法百分号
        Assert.Equal(HarnessUrl.ErrorCategory.Malformed, HarnessUrl.GetErrorCategory("https://example.com/a b"));
        Assert.Equal(HarnessUrl.ErrorCategory.Malformed, HarnessUrl.GetErrorCategory("https://example.com/a\r\nHost:evil"));
        Assert.Equal("http://[::1]:13080/", HarnessUrl.Normalize("http://[0:0:0:0:0:0:0:1]:13080/"));
        Assert.Null(HarnessUrl.ExtractHost("http://dsh.example.test/%zz"));
    }

    [Fact]
    public void ReadConfigVectors_AllSharedCasesMatch()
    {
        var vectors = LoadVectors();
        var cases = Assert.IsAssignableFrom<IReadOnlyList<DshJsonValue>>(vectors.GetArray("readConfig"));
        Assert.True(cases.Count >= 6);

        foreach (var item in cases)
        {
            var m = Assert.IsType<DshJsonObject>(item);
            var tmpDir = Path.Combine(Path.GetTempPath(), $"dsh-cfg-vec-{Guid.NewGuid():N}");
            Directory.CreateDirectory(tmpDir);
            try
            {
                var store = new HarnessConfigStore(tmpDir);
                var contentVal = m["fileContent"];
                if (contentVal is not null && !contentVal.IsNull)
                {
                    File.WriteAllText(Path.Combine(tmpDir, HarnessConfig.FileName), contentVal.AsString!);
                }

                var load = store.Load();
                switch (m.GetString("expectedStatus"))
                {
                    case "missing":
                        Assert.Equal(HarnessConfigLoadResult.Missing, load);
                        break;
                    case "invalid":
                        Assert.Equal(HarnessConfigLoadResult.Invalid, load);
                        break;
                    case "ok":
                        Assert.Equal(HarnessConfigLoadResult.Ok(m.GetString("expectedUrl")!), load);
                        break;
                    default:
                        Assert.Fail($"未知状态: {m.GetString("expectedStatus")}");
                        break;
                }
            }
            finally
            {
                Directory.Delete(tmpDir, recursive: true);
            }
        }
    }

    [Fact]
    public void Save_IsAtomic_StripsToken_And_PreservesExistingOnInvalid()
    {
        var tmpDir = Path.Combine(Path.GetTempPath(), $"dsh-cfg-save-{Guid.NewGuid():N}");
        try
        {
            var store = new HarnessConfigStore(tmpDir);
            Assert.Equal(HarnessConfigLoadResult.Missing, store.Load());

            var clean = store.Save("http://127.0.0.1:13080/?token=abc123");
            Assert.Equal("http://127.0.0.1:13080/", clean);
            Assert.Equal(HarnessConfigLoadResult.Ok("http://127.0.0.1:13080/"), store.Load());

            var raw = File.ReadAllText(Path.Combine(tmpDir, HarnessConfig.FileName));
            Assert.DoesNotContain("abc123", raw);
            Assert.Equal("{\n  \"harnessURL\": \"http://127.0.0.1:13080/\"\n}\n", raw);
            // Windows 的 "config.json.*" 模式会同时匹配 config.json 本身，需显式排除主文件。
            var leftovers = Directory.GetFiles(tmpDir)
                .Select(Path.GetFileName)
                .Where(name => name != HarnessConfig.FileName && name!.StartsWith(HarnessConfig.TmpPrefix, StringComparison.Ordinal))
                .ToList();
            Assert.Empty(leftovers);

            store.Save("https://b.example.test/");
            Assert.Equal(HarnessConfigLoadResult.Ok("https://b.example.test/"), store.Load());

            Assert.Throws<HarnessUrl.ValidationException>(() => store.Save("ftp://dsh.example.test/?token=secret"));
            Assert.Equal(HarnessConfigLoadResult.Ok("https://b.example.test/"), store.Load());
        }
        finally
        {
            if (Directory.Exists(tmpDir)) Directory.Delete(tmpDir, recursive: true);
        }
    }
}
