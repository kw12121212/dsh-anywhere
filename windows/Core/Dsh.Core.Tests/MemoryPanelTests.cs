using Dsh.Core;
using Xunit;

namespace Dsh.Core.Tests;

public sealed class MemoryPanelTests
{
    private static DshJsonValue FixtureValue(string file) =>
        Assert.IsType<DsbotApi.Result.Ok>(DsbotApi.ParseResponse(200, TestFixtures.DsbotText(file))).Value;

    [Fact]
    public void MemoryPanel_DecodesAllSharedFixtures_AndValidatesEntries()
    {
        var botView = MemoryPanel.DecodeView(FixtureValue("memory-view-bot.json"));
        Assert.Equal(4, botView.Entries.Count);
        Assert.True(botView.Entries[0].Pinned); // 置顶排前
        Assert.Equal(300, botView.EntryLimit);
        Assert.Equal(3, botView.Places.Count);
        Assert.NotNull(botView.Tidy);
        Assert.Equal("tidy-1", botView.Tidy!.Batch);

        var emptyRoom = MemoryPanel.DecodeView(FixtureValue("memory-view-room-empty.json"));
        Assert.Empty(emptyRoom.Entries);

        var history = MemoryPanel.DecodeHistory(FixtureValue("memory-history.json"));
        Assert.Equal(3, history.Rows.Count);
        Assert.Equal("h-1", history.MoreCursor);

        Assert.IsType<DsbotApi.Result.BotError>(DsbotApi.ParseResponse(200, TestFixtures.DsbotText("memory-restore-unknown.json")));
        Assert.NotNull(MemoryPanel.ValidateEntry("  "));
        Assert.Null(MemoryPanel.ValidateEntry("Remember this"));
        Assert.Contains("\"pinned\":true", MemoryPanel.PinPayload("b1", null, "m-1", true));
    }
}
