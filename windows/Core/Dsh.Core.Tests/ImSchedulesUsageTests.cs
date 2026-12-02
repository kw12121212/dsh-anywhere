using Dsh.Core;
using Xunit;

namespace Dsh.Core.Tests;

public sealed class ImSchedulesUsageTests
{
    private static DshJsonValue FixtureValue(string file) =>
        Assert.IsType<DsbotApi.Result.Ok>(DsbotApi.ParseResponse(200, TestFixtures.DsbotText(file))).Value;

    [Fact]
    public void UsageAnalytics_DecodesSharedFixtures_AndRanksByOwnerAndModel()
    {
        var summary = UsageAnalytics.DecodeSummary(FixtureValue("usage-summary.json"));
        Assert.NotNull(summary);
        Assert.Equal("bot-1", summary!.BotId);
        Assert.Equal(10, summary.Day.Calls);
        Assert.True(summary.Month.CacheHitRate > 0.9);

        var view = UsageAnalytics.DecodeView(FixtureValue("usage-view.json"));
        Assert.NotNull(view);
        Assert.True(view!.Owners.Count > 5);
        Assert.True(view.Models.Count >= 3);
        Assert.True(view.Rows.Count > 10);

        var byOwner = UsageAnalytics.RankByOwner(view, topN: 5);
        Assert.Equal(5, byOwner.Count);
        Assert.True(byOwner[0].TotalTokens >= byOwner[1].TotalTokens);

        var byModel = UsageAnalytics.RankByModel(view, topN: 5);
        Assert.True(byModel.Count >= 1);
    }

    [Fact]
    public void ImBridges_AndSchedules_DecodeValidateAndPayloads()
    {
        var state = DshJson.Parse("""
            {"im":{"connections":[{"id":"im1","platform":"feishu","name":"飞书机器人","paired":true}]},"imStatus":{"im1":{"state":"ready"}}}
            """)!.AsObject!;
        var conns = ImBridges.DecodeConnections(state);
        var c = Assert.Single(conns);
        Assert.Equal("ready", c.Status);
        Assert.True(c.Paired);

        Assert.NotNull(Schedules.ValidateCreate("", "p", "every", "10"));
        Assert.NotNull(Schedules.ValidateCreate("t", "p", "every", "0"));
        Assert.NotNull(Schedules.ValidateCreate("t", "p", "cron", "* * *"));
        Assert.Null(Schedules.ValidateCreate("t", "p", "cron", "0 9 * * 1-5"));

        var schedView = Schedules.Decode(DshJson.Parse("""
            {"available":true,"canPause":true,"tasks":[{"id":"s1","title":"日报","prompt":"汇总","kind":"daily","time":"09:00","status":"active"}]}
            """)!);
        Assert.True(schedView.Available);
        Assert.Single(schedView.Tasks);
        Assert.Contains("09:00", schedView.Tasks[0].TimingSummary);
    }
}
