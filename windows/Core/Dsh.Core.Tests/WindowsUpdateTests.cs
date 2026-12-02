using System.Text;
using Dsh.Core;
using Xunit;

namespace Dsh.Core.Tests;

public sealed class WindowsUpdateTests
{
    private static readonly string ValidSha = new('a', 64);

    [Fact]
    public void ParseManifest_ReadsWindowsSubObjectWhileIgnoringAndroidAndMacosFields()
    {
        var json = $$"""
        {
          "version_name": "1.10.0",
          "version_code": 11000,
          "sha256": "{{new string('b', 64)}}",
          "size": 123456,
          "macos": {
            "version": "1.10.0",
            "zip": "dsh-anywhere_1.10.0_macos_universal.zip",
            "sha256": "{{new string('c', 64)}}",
            "size": 234567
          },
          "windows": {
            "version": "1.11.0",
            "installer": "dsh-anywhere_1.11.0_windows_amd64_installer.exe",
            "sha256": "{{ValidSha.ToUpperInvariant()}}",
            "size": 62914560
          }
        }
        """;

        var manifest = WindowsUpdate.ParseManifest(DshJson.Parse(json));
        Assert.NotNull(manifest);
        Assert.Equal("1.11.0", manifest!.Version);
        Assert.Equal("dsh-anywhere_1.11.0_windows_amd64_installer.exe", manifest.Installer);
        Assert.Equal(ValidSha, manifest.Sha256);
        Assert.Equal(62914560L, manifest.Size);
    }

    [Theory]
    [InlineData("""{"version_name":"1.10.0"}""")]
    [InlineData("""{"windows":{"version":"bad","installer":"dsh-anywhere_bad_windows_amd64_installer.exe","sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}}""")]
    [InlineData("""{"windows":{"version":"1.11.0","installer":"../evil.exe","sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}}""")]
    [InlineData("""{"windows":{"version":"1.11.0","installer":"dsh-anywhere_1.10.0_windows_amd64_installer.exe","sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}}""")]
    [InlineData("""{"windows":{"version":"1.11.0","installer":"dsh-anywhere_1.11.0_windows_amd64_installer.exe","sha256":"not-hex"}}""")]
    [InlineData("""{"windows":{"version":"1.11.0","installer":"dsh-anywhere_1.11.0_windows_amd64_installer.exe","sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaag"}}""")]
    public void ParseManifest_RejectsMissingOrTamperedFields(string json)
    {
        Assert.Null(WindowsUpdate.ParseManifest(DshJson.Parse(json)));
    }

    [Fact]
    public void Check_ComparesSemVerIncludingInformationalSuffix()
    {
        var manifest = new WindowsUpdate.Manifest(
            "1.11.0",
            "dsh-anywhere_1.11.0_windows_amd64_installer.exe",
            ValidSha,
            null);

        Assert.True(WindowsUpdate.Check(manifest, "1.10.0").HasUpdate);
        Assert.True(WindowsUpdate.Check(manifest, "1.10.9+commitsha").HasUpdate);
        Assert.False(WindowsUpdate.Check(manifest, "1.11.0").HasUpdate);
        Assert.False(WindowsUpdate.Check(manifest, "1.11.0.0").HasUpdate);
        Assert.False(WindowsUpdate.Check(manifest, "2.0.0").HasUpdate);
        Assert.False(WindowsUpdate.Check(null, "1.10.0").HasUpdate);
    }

    [Fact]
    public void Sha256Matches_CaseInsensitiveAndStrictHex64()
    {
        Assert.True(WindowsUpdate.Sha256Matches(ValidSha.ToUpperInvariant(), ValidSha));
        Assert.False(WindowsUpdate.Sha256Matches(new string('f', 64), ValidSha));
        Assert.False(WindowsUpdate.Sha256Matches("short", ValidSha));
        Assert.False(WindowsUpdate.Sha256Matches(null, ValidSha));
    }

    [Theory]
    [InlineData("https://updates.example.ts.net/dsh-updates", true)]
    [InlineData("https://updates.example.ts.net:8443/dsh-updates/", true)]
    [InlineData("http://updates.example.ts.net/dsh-updates", false)]
    [InlineData("https://", false)]
    [InlineData("https://user:pass@updates.example.ts.net/dsh", false)]
    [InlineData("https://updates.example.ts.net/dsh?token=1", false)]
    [InlineData("ftp://updates.example.ts.net/dsh", false)]
    [InlineData("", false)]
    public void SourceValid_RequiresStrictHttpsRoot(string url, bool expected)
    {
        Assert.Equal(expected, WindowsUpdate.SourceValid(url));
    }

    [Fact]
    public void ManifestAndInstallerUrls_NormalizeTrailingSlash()
    {
        var manifest = new WindowsUpdate.Manifest(
            "1.11.0",
            "dsh-anywhere_1.11.0_windows_amd64_installer.exe",
            ValidSha,
            1024);

        Assert.Equal("https://host.example/upd/latest.json", WindowsUpdate.ManifestUrl("https://host.example/upd/"));
        Assert.Equal("https://host.example/upd/latest.json", WindowsUpdate.ManifestUrl("https://host.example/upd"));
        Assert.Equal(
            "https://host.example/upd/dsh-anywhere_1.11.0_windows_amd64_installer.exe",
            WindowsUpdate.InstallerUrl("https://host.example/upd/", manifest));
    }

    [Fact]
    public void BuildSilentUpgradeScript_EscapesQuotesAndIncludesSilentAndFallbackPaths()
    {
        var script = WindowsUpdate.BuildSilentUpgradePowerShellScript(
            4242,
            @"C:\Users\O'Neil\Temp\dsh-anywhere_1.11.0_windows_amd64_installer.exe",
            @"C:\Users\O'Neil\AppData\Local\Programs\DSH Anywhere\DshAnywhere.exe");

        Assert.Contains("$parentPid = 4242", script);
        Assert.Contains("O''Neil", script);
        Assert.Contains("/VERYSILENT", script);
        Assert.Contains("/NORESTART", script);
        Assert.Contains("ExitCode -eq 0", script);
        // 失败分支回退打开安装程序交给用户手动完成
        Assert.Contains("Start-Process -FilePath $installer", script);

        var encoded = WindowsUpdate.EncodePowerShellCommand(script);
        var decoded = Encoding.Unicode.GetString(Convert.FromBase64String(encoded));
        Assert.Equal(script, decoded);
    }

    [Fact]
    public void NativePrefs_PersistsValidHttpsUpdateSourceAndDropsHttp()
    {
        var prefs = new NativePrefs(UpdateSourceUrl: "https://updates.example.ts.net/dsh");
        var decoded = NativePrefs.Decode(prefs.Encode());
        Assert.Equal("https://updates.example.ts.net/dsh", decoded.UpdateSourceUrl);

        var insecure = NativePrefs.Decode("""{"updateSourceUrl":"http://insecure.example/dsh"}""");
        Assert.Null(insecure.UpdateSourceUrl);
    }
}
