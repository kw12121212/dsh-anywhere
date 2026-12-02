using Dsh.Core;
using Xunit;

namespace Dsh.Core.Tests;

public sealed class CardsDockAndViewTests
{
    [Fact]
    public void PendingDock_OrdersByPriority_ExcludesAnswered_AndHandles043SecretDelivery()
    {
        var stateJson = """
            {
              "work": {"approvals":[{"id":"ap1","botId":"b1","tool":"bash","answerable":true},{"id":"ap-skip","botId":"b1","tool":"x","answerable":false}]},
              "questions": {"s1":{"id":"q1","question":"Pick one","options":[{"label":"A"}]}},
              "views": {"s1":{"id":"v1","title":"Report","view":{"type":"stack","children":[{"type":"text","text":"ok"}]}}},
              "secretRequests": {"b1":[
                {"id":"sec-v","name":"API_KEY","delivery":"vault","status":"pending"},
                {"id":"sec-f","name":"SSH_KEY","delivery":"file","status":"pending"}
              ]},
              "learning": {"b1":[{"id":"lr1","kind":"skill","action":"update","name":"my-skill"}]},
              "browserHolds": {"b1":{"state":"waiting","callId":"bh1","note":"Login"}}
            }
            """;
        var state = DshJson.Parse(stateJson)!.AsObject!;
        var items = PendingDock.Collect(state, new HashSet<string>(["s1"]), botId: "b1", roomId: null);

        // 优先级：Learning/Approval(0) -> Question(1) -> Secret(2) -> Handoff(3) -> View(4)
        Assert.Equal(7, items.Count);
        Assert.Equal(PendingDock.Kind.Learning, items[0].Kind);
        Assert.Equal(PendingDock.Kind.Approval, items[1].Kind);
        Assert.Equal(PendingDock.Kind.Question, items[2].Kind);
        Assert.Equal(PendingDock.Kind.Secret, items[3].Kind);
        Assert.Equal(PendingDock.Kind.Secret, items[4].Kind);
        Assert.Equal(PendingDock.Kind.Handoff, items[5].Kind);
        Assert.Equal(PendingDock.Kind.View, items[6].Kind);

        // 0.4.3 密钥 delivery：vault 去首尾空白，file 原样保留结尾换行且按原长 <= 16384 校验
        var vaultSec = Assert.IsType<PendingDock.Payload.Secret>(items[3].Data);
        Assert.False(vaultSec.RawValue);
        Assert.Equal("abcd", vaultSec.Submitted("  abcd  "));
        var fileSec = Assert.IsType<PendingDock.Payload.Secret>(items[4].Data);
        Assert.True(fileSec.RawValue);
        Assert.Equal("line1\nline2\n", fileSec.Submitted("line1\nline2\n"));
        Assert.NotNull(fileSec.Problem(" " + new string('a', PendingDock.SecretMaxValue) + " "));
        Assert.NotNull(vaultSec.Problem("abc"));

        // answered 排除
        var afterAnswer = PendingDock.Collect(state, new HashSet<string>(["s1"]), botId: "b1", roomId: null, answered: new HashSet<string>(["ap1", "q1"]));
        Assert.Equal(5, afterAnswer.Count);
        Assert.DoesNotContain(afterAnswer, i => i.Id is "ap1" or "q1");
    }

    [Fact]
    public void ViewFormula_AndViewCard_ValidatesSharedFixture_AndDegradesMalformed()
    {
        var env = new Dictionary<string, object> { ["base"] = 100.0, ["growth"] = 10.0 };
        var total = ViewFormula.Evaluate("base * (1 + growth / 100)", env);
        Assert.Equal(110.0, ViewFormula.ToNumber(total), precision: 5);
        Assert.Equal("110.0", ViewFormula.Evaluate("fixed(base * (1 + growth / 100), 1)", env));
        Assert.Equal("10%", ViewFormula.Evaluate("percent(growth / 100, 0)", env));
        Assert.Equal(100.0, ViewFormula.Evaluate("clamp(150, 0, 100)", env));

        // 读取共享夹具 view-blueprint-choice.json
        var rawChoice = DshJson.Parse(TestFixtures.DsbotText("view-blueprint-choice.json"))!;
        var decoded = ViewCard.Decode("s1", rawChoice);
        var ok = Assert.IsType<ViewCard.Decoded.Ok>(decoded);
        Assert.True(ok.Blueprint.Interactive);

        // 畸形图表（series 长度与 categories 不一致）降级 Invalid 不崩溃
        var badChart = DshJson.Parse("""{"id":"v2","title":"Bad","view":{"type":"chart","kind":"bar","categories":["a","b"],"series":[{"values":[1,2,3]}]}}""")!;
        var invalid = Assert.IsType<ViewCard.Decoded.Invalid>(ViewCard.Decode("s1", badChart));
        Assert.Contains("mismatch", invalid.Reason);

        // donut 多序列降级 Invalid
        var badDonut = DshJson.Parse("""{"id":"v3","view":{"type":"chart","kind":"donut","categories":["a"],"series":[{"values":[1]},{"values":[2]}]}}""")!;
        Assert.IsType<ViewCard.Decoded.Invalid>(ViewCard.Decode("s1", badDonut));
    }
}
