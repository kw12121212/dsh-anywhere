using Dsh.Core;
using Xunit;

namespace Dsh.Core.Tests;

public sealed class ChatBarsAndGroupTests
{
    [Fact]
    public void ChatBars_DerivesTasksComputerAsksRepairAndGoal_SafelyDegradesMalformed()
    {
        var stateJson = """
            {
              "bots": [
                {"id":"b1","name":"Alpha","tasks":[
                  {"id":"t1","title":"Build project","status":"running","running":true},
                  {"id":"t2","title":"Done task","status":"done","running":false}
                ]}
              ],
              "rooms": [
                {"id":"r1","name":"DevRoom","members":["b1"],"goal":{
                  "title":"Ship Windows Native",
                  "status":"active",
                  "stages":[
                    {"title":"Core","status":"done"},
                    {"title":"UI","status":"working"}
                  ]
                }}
              ],
              "computerLive": {
                "asks": {
                  "ask1": {"id":"ask1","botId":"b1","app":"Chrome"},
                  "ask2": {"id":"ask2","botId":"b1","roomId":"r1","app":"Terminal"}
                }
              },
              "work": {
                "turnErrors": {
                  "s1": {"code":"QUOTA","message":"out of balance"}
                }
              }
            }
            """;
        var state = DshJson.Parse(stateJson)!.AsObject!;

        var botTasks = ChatBars.TasksOf(state, "b1", null);
        Assert.Equal("t1", Assert.Single(botTasks).Id);
        var roomTasks = ChatBars.TasksOf(state, null, "r1");
        Assert.Equal("t1", Assert.Single(roomTasks).Id);

        var botAsks = ChatBars.ComputerAsksOf(state, "b1", null);
        Assert.Equal("Chrome", Assert.Single(botAsks).AppName);
        var roomAsks = ChatBars.ComputerAsksOf(state, null, "r1");
        Assert.Equal("Terminal", Assert.Single(roomAsks).AppName);

        var repair = ChatBars.RepairOf(state, "s1");
        Assert.NotNull(repair);
        Assert.True(repair!.TopUp);
        Assert.True(repair.FixInProviders);

        var goal = ChatBars.GoalOf(state, "r1");
        Assert.NotNull(goal);
        Assert.Equal("Ship Windows Native", goal!.Title);
        Assert.Equal(2, goal.Stages.Count);
        Assert.Equal(1, goal.CompletedCount);

        // 畸形/缺失字段安全降级
        var empty = DshJson.Parse("{}")!.AsObject!;
        Assert.Empty(ChatBars.TasksOf(empty, "b1", null));
        Assert.Empty(ChatBars.ComputerAsksOf(empty, "b1", null));
        Assert.Null(ChatBars.RepairOf(empty, "s1"));
        Assert.Null(ChatBars.GoalOf(empty, "r1"));
    }

    [Fact]
    public void MentionCompletion_MultiSelect_AndQuoteFormatting()
    {
        Assert.Equal("", ChatBars.ExtractMentionQuery("@"));
        Assert.Equal("al", ChatBars.ExtractMentionQuery("hello @al"));
        Assert.Null(ChatBars.ExtractMentionQuery("email@domain.com"));
        Assert.Null(ChatBars.ExtractMentionQuery("@alpha done"));

        IReadOnlyList<RoomChat.Speaker> members =
        [
            new("b1", "Alpha", "blue"),
            new("b2", "Beta", "green")
        ];
        Assert.Single(ChatBars.FilterMentionCandidates("al", members));
        var inserted1 = ChatBars.InsertMention("please @al", "Alpha");
        Assert.Equal("please @Alpha ", inserted1);
        var inserted2 = ChatBars.InsertMention(inserted1 + "@be", "Beta");
        Assert.Equal("please @Alpha @Beta ", inserted2);

        var quoted = ChatBars.FormatQuotedChat("Alpha", "line1\nline2");
        Assert.Contains("Alpha", quoted);
        Assert.Contains("line1 line2", quoted);

        Assert.Equal("""{"botId":"b1","taskId":"t1"}""", ChatBars.BotStopTaskPayload("b1", "t1"));
        Assert.Equal("""{"id":"a1","decision":"once"}""", ChatBars.ComputerAppAnswerPayload("a1", "once"));
        Assert.Equal("""{"botId":"b1"}""", ChatBars.ComputerStopPayload("b1"));
    }
}
