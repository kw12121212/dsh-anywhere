using Dsh.Core;
using Xunit;

namespace Dsh.Core.Tests;

public sealed class DsbotSystemPageTests
{
    private static DshJsonValue FixtureValue(string file) =>
        Assert.IsType<DsbotApi.Result.Ok>(DsbotApi.ParseResponse(200, TestFixtures.DsbotText(file))).Value;

    [Fact]
    public void DsbotSystemPage_Decodes047AndOlderFixtures_ButtonStateMachine_AndCompactStars()
    {
        // 0.4.7 基准夹具（dsbot-compat-047 实测）
        var v047 = FixtureValue("update-check-047.json").AsObject!;
        var bot047 = v047;
        var dsh047 = v047.GetObject("dsh");
        var view = DsbotSystemPage.DecodeUpdate(bot047, dsh047);
        Assert.Equal("0.4.7", view.Bot.Current);
        Assert.Equal("0.2.2-rc.3", view.Dsh!.Current);
        Assert.False(view.Bot.Available);

        var remote047 = DsbotVersions.FromUpdateCheck(v047);
        var facts047 = DsbotSystemPage.BuildFacts(null, remote047);
        Assert.Equal(DsbotSystemPage.BaselineState.Matched, facts047.BotBaseline);
        Assert.Equal(DsbotSystemPage.BaselineState.Matched, facts047.DshBaseline);

        // 旧基准 0.4.3 夹具 -> Mismatched
        var v043 = FixtureValue("update-check-043.json").AsObject!;
        var remote043 = DsbotVersions.FromUpdateCheck(v043);
        var facts043 = DsbotSystemPage.BuildFacts(null, remote043);
        Assert.Equal(DsbotSystemPage.BaselineState.Mismatched, facts043.BotBaseline);
        Assert.Equal(DsbotSystemPage.BaselineState.Matched, facts043.DshBaseline);

        // 0.3.10 夹具 -> Mismatched
        var vOld = FixtureValue("update-check.json").AsObject!;
        var remoteOld = DsbotVersions.FromUpdateCheck(vOld);
        var factsOld = DsbotSystemPage.BuildFacts(null, remoteOld);
        Assert.Equal(DsbotSystemPage.BaselineState.Mismatched, factsOld.BotBaseline);

        // 按钮状态机：idle 无更新 -> Check；available -> Install；installing -> Installing；error -> Retry
        var idleRow = DsbotSystemPage.UpdateRowFor(view.Bot, facts047.BotBaseline);
        Assert.Equal(DsbotSystemPage.ButtonState.Check, idleRow.Button);

        var available = view.Bot with { Available = true, Latest = "0.4.4" };
        var installRow = DsbotSystemPage.UpdateRowFor(available, DsbotSystemPage.BaselineState.Matched);
        Assert.Equal(DsbotSystemPage.ButtonState.Install, installRow.Button);
        Assert.Contains("0.4.4", installRow.Hint);

        var installing = view.Bot with { Phase = "installing" };
        Assert.Equal(DsbotSystemPage.ButtonState.Installing, DsbotSystemPage.UpdateRowFor(installing, DsbotSystemPage.BaselineState.Matched).Button);

        var errored = view.Bot with { Phase = "error", Error = "npm failed" };
        var retryRow = DsbotSystemPage.UpdateRowFor(errored, DsbotSystemPage.BaselineState.Matched);
        Assert.Equal(DsbotSystemPage.ButtonState.Retry, retryRow.Button);
        Assert.Equal("npm failed", retryRow.Hint);

        Assert.Equal("1.2K", DsbotSystemPage.CompactStars(1234));
        Assert.Equal("3.4M", DsbotSystemPage.CompactStars(3_400_000));
        Assert.Equal("42", DsbotSystemPage.CompactStars(42));
    }

    [Fact]
    public void DsbotSystemPage_DecodesDiagLogEntries()
    {
        var log = DshJson.Parse("""
            {"rows":[{"time":1,"level":"error","source":"mcp","text":"boom","bot":"b1","code":"E1"},{"time":2,"level":"info","source":"api","text":"ok"}]}
            """)!;
        var entries = DsbotSystemPage.DecodeDiagLog(log);
        Assert.Equal(2, entries.Count);
        Assert.Equal("error", entries[0].Level);
        Assert.Equal("E1", entries[0].Code);
    }
}
