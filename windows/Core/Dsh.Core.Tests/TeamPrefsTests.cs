using Dsh.Core;
using Xunit;

namespace Dsh.Core.Tests;

public sealed class TeamPrefsTests
{
    [Fact]
    public void TeamPrefs_DecodeFallsBackUnknownTheme_AndBuildsDiffOnlyForChangedKeys()
    {
        var state = DshJson.Parse("""{"prefs":{"theme":"ocean","enterToSend":false,"memoryLimit":20000}}""")!.AsObject!;
        var prefs = TeamPrefsRecord.Decode(state);
        Assert.Equal("ocean", prefs.Theme);
        Assert.False(prefs.EnterToSend);
        Assert.Equal(20000, prefs.MemoryLimit);

        var unknown = TeamPrefsRecord.Decode(DshJson.Parse("""{"prefs":{"theme":"neon-unknown"}}""")!.AsObject!);
        Assert.Equal("default", unknown.Theme); // 未知主题回退默认

        // 无变化守卫：完全相同时返回 null
        Assert.Null(TeamPrefsRecord.BuildDiffPayload(prefs, prefs));

        // 仅发送改动键
        var changed = prefs with { Theme = "forest", EnterToSend = true };
        var payload = TeamPrefsRecord.BuildDiffPayload(prefs, changed);
        Assert.NotNull(payload);
        Assert.Contains("\"theme\":\"forest\"", payload);
        Assert.Contains("\"enterToSend\":true", payload);
        Assert.DoesNotContain("memoryLimit", payload);
        Assert.DoesNotContain("animateAvatars", payload);

        Assert.NotNull(prefs.MemoryLimitProblem(99));
        Assert.Null(prefs.MemoryLimitProblem(8000));
        Assert.NotNull(prefs.BackgroundAfterProblem(700));
    }
}
