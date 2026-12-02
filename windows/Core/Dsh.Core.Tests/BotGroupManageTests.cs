using Dsh.Core;
using Xunit;

namespace Dsh.Core.Tests;

public sealed class BotGroupManageTests
{
    [Fact]
    public void ManageWrites_Overlay_FieldsNullClearInsertMainBot_WithoutMutatingOriginal()
    {
        var raw = DshJson.Parse("""
            {"revision":10,"mainBotIds":["b1"],"bots":[{"id":"b1","name":"One","model":"m1","hidden":true}],"rooms":[{"id":"r1","name":"Room1","members":["b1"]}]}
            """)!.AsObject!;

        var patches = new List<ManageWrites.Patch>
        {
            new("bot:b1:model", new ManageWrites.Effect.Fields("bots", "b1", DshJson.Parse("""{"model":"m2","hidden":null}""")!.AsObject!)),
            new("bot:b2:insert", new ManageWrites.Effect.Insert("bots", DshJson.Parse("""{"id":"b2","name":"Two","hidden":true}""")!.AsObject!)),
            new("main:b2", new ManageWrites.Effect.MainBot("b2", true)),
            new("room:r1:name", new ManageWrites.Effect.Fields("rooms", "r1", DshJson.Parse("""{"name":"Renamed"}""")!.AsObject!))
        };

        var overlaid = ManageWrites.Overlay(raw, patches);

        // 原文未变
        Assert.Equal("m1", raw.GetArray("bots")![0].AsObject!.GetString("model"));
        Assert.Single(raw.GetArray("bots")!);

        // 装饰态叠加生效：字段更新、null 清键、insert、set-main 清 hidden
        Assert.Equal("m2", overlaid.GetArray("bots")![0].AsObject!.GetString("model"));
        Assert.Null(overlaid.GetArray("bots")![0].AsObject!["hidden"]);
        Assert.Equal(2, overlaid.GetArray("bots")!.Count);
        Assert.Contains("b2", overlaid.GetStringList("mainBotIds"));
        Assert.Null(overlaid.GetArray("bots")![1].AsObject!["hidden"]);
        Assert.Equal("Renamed", overlaid.GetArray("rooms")![0].AsObject!.GetString("name"));
    }

    [Fact]
    public void BotManage_AndGroupManage_ValidationDecodeAndPayloads()
    {
        var state = DshJson.Parse("""
            {"mainBotIds":["b1"],"bots":[{"id":"b1","name":"Alpha","role":"Dev","model":"ds/r1","color":"blue","look":{"shape":"whale"}},{"id":"b2","name":"Beta"}],
             "rooms":[{"id":"r1","name":"Team","members":["b1","b2"],"admin":"b1","mode":"admin","notice":"Hi"}]}
            """)!.AsObject!;

        var profile = BotManage.ProfileOf(state, "b1");
        Assert.NotNull(profile);
        Assert.True(profile!.IsMain);
        Assert.Equal("whale", profile.Shape);
        Assert.NotNull(BotManage.NameProblem(state, "alpha"));
        Assert.Null(BotManage.NameProblem(state, "alpha", selfId: "b1"));
        Assert.Equal(20, BotManage.Shapes.Count);
        Assert.Equal(12, BotManage.Colors.Count);

        var room = GroupManage.RoomOf(state, "r1");
        Assert.NotNull(room);
        Assert.Equal("admin", room!.ShownMode);
        Assert.NotNull(GroupManage.MembersProblem(["b1"]));
        Assert.Null(GroupManage.MembersProblem(["b1", "b2"]));
        Assert.Single(GroupManage.Candidates(state, "bet"));
    }
}
