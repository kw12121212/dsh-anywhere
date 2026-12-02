using System.Reflection;
using Dsh.Core;
using Xunit;

namespace Dsh.Core.Tests;

public sealed class VersionSpecTests
{
    [Fact]
    public void AppIdentity_MatchesRepositoryConstants()
    {
        Assert.Equal("DSH Anywhere", AppIdentity.DisplayName);
        Assert.Equal("work.keepwriting.dsh-anywhere", AppIdentity.ApplicationId);
        Assert.Equal("Keepwriting", AppIdentity.Company);
        Assert.Equal("© 2026 Keepwriting", AppIdentity.Copyright);
        Assert.Equal("10.0.17763.0", AppIdentity.MinimumWindowsVersion);
    }

    [Theory]
    [InlineData("1.0.0", 1, 0, 0, 10000)]
    [InlineData("1.10.0", 1, 10, 0, 11000)]
    [InlineData("2.3.4", 2, 3, 4, 20304)]
    public void Parse_ValidSemver_ComputesVersionCode(string raw, int major, int minor, int patch, int expectedCode)
    {
        var version = VersionSpec.Parse(raw);
        Assert.Equal(major, version.Major);
        Assert.Equal(minor, version.Minor);
        Assert.Equal(patch, version.Patch);
        Assert.Equal(expectedCode, version.VersionCode);
        Assert.Equal(raw, version.ToString());
    }

    [Theory]
    [InlineData("")]
    [InlineData("1.0")]
    [InlineData("1.0.0.0")]
    [InlineData("1.0.0-rc.1")]
    [InlineData("v1.0.0")]
    [InlineData("1..0")]
    [InlineData("dev")]
    public void Parse_InvalidFormat_ThrowsInvalidFormat(string raw)
    {
        var ex = Assert.Throws<VersionSpecException>(() => VersionSpec.Parse(raw));
        Assert.Equal(VersionSpecErrorKind.InvalidFormat, ex.Kind);
    }

    [Fact]
    public void VersionFromPackageJson_InvalidJson_ThrowsInvalidJson()
    {
        var ex = Assert.Throws<VersionSpecException>(() => VersionSpec.VersionFromPackageJson("{not-json"));
        Assert.Equal(VersionSpecErrorKind.InvalidJson, ex.Kind);
    }

    [Fact]
    public void VersionFromPackageJson_MissingVersion_ThrowsMissingVersion()
    {
        var ex = Assert.Throws<VersionSpecException>(() => VersionSpec.VersionFromPackageJson("""{"name":"dsh-anywhere"}"""));
        Assert.Equal(VersionSpecErrorKind.MissingVersion, ex.Kind);
    }

    [Fact]
    public void RepoPackageJson_MatchesInjectedCoreAssemblyVersion()
    {
        var repoRoot = TestFixtures.RepoRoot;
        var packageJson = File.ReadAllText(Path.Combine(repoRoot, "package.json"));
        var version = VersionSpec.VersionFromPackageJson(packageJson);

        Assert.True(version.Major >= 1, $"期望版本号主版本 >= 1，实际 {version}");
        Assert.Equal(version.Major * 10000 + version.Minor * 100 + version.Patch, version.VersionCode);

        var coreAssembly = typeof(AppIdentity).Assembly;
        var informational = coreAssembly.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion;
        Assert.Equal(version.ToString(), informational);

        var assemblyVersion = coreAssembly.GetName().Version;
        Assert.Equal(new Version(version.Major, version.Minor, version.Patch, 0), assemblyVersion);
    }
}
