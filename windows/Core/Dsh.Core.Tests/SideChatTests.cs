using Dsh.Core;
using Xunit;

namespace Dsh.Core.Tests;

public sealed class SideChatTests
{
    [Fact]
    public void SideChat_SlashCommand_AskRecent_DecodeForBot_AndBtwDelete()
    {
        Assert.True(SideChat.TryParseSideCommand("/side", out var q1));
        Assert.Equal("", q1);
        Assert.True(SideChat.TryParseSideCommand("  /side what is this?  ", out var q2));
        Assert.Equal("what is this?", q2);
        Assert.False(SideChat.TryParseSideCommand("/sidebar", out _));
        Assert.False(SideChat.TryParseSideCommand("hello /side", out _));

        var snap = SideChat.SnapshotOf([(true, "u1"), (false, "a1")], max: 5);
        var req = SideChat.AskRecent("s1", "why?", snap);
        Assert.Contains("\"recent\":true", req);
        Assert.Contains("\"snapshot\":[", req);
        Assert.Equal("""{"id":"btw-1"}""", SideChat.BtwDelete("btw-1"));

        var state = DshJson.Parse("""
            {"sideChats":{"b1":[{"id":"sc1","question":"Q1","answer":"A1","status":"done"},{"id":"sc2","question":"Q2","status":"working"}]}}
            """)!.AsObject!;
        var list = SideChat.DecodeForBot(state, "b1");
        Assert.Equal(2, list.Count);
        Assert.False(list[0].Working);
        Assert.True(list[1].Working);
        Assert.Empty(SideChat.DecodeForBot(state, "other-bot"));
    }
}
