using Dsh.Core;
using Xunit;

namespace Dsh.Core.Tests;

/// <summary>
/// windows-offline-send-queue：feed 的 message 事件里用户行所在的对象——DS-Bot 把消息放在 item 里，
/// 用户行（发送箱对账要用）从 item 里读，机器人消息与其余情况沿用事件数据本身。
/// </summary>
public sealed class FeedMessageObjectTests
{
    private static DshJsonObject Frame(string json) => DshJson.Parse(json)!.AsObject!;

    [Fact]
    public void UserRowsAreReadFromTheNestedItem()
    {
        var frame = Frame("""{"botId":"bot-1","sessionId":"s-bot-1","item":{"kind":"user","text":"你好","time":1700000000000,"seq":1001}}""");
        var message = DsbotModels.FeedMessageObject(frame);
        Assert.NotSame(frame, message);
        Assert.Equal("user", message.GetNonEmptyString("kind"));
        Assert.Equal("你好", message.GetString("text"));
        Assert.Equal(1001, message.GetLong("seq"));
        Assert.Equal(1700000000000, message.GetLong("time"));
    }

    [Fact]
    public void BotRowsKeepTheFrameItself_SoStreamingStillSettlesThem()
    {
        var frame = Frame("""{"botId":"bot-1","sessionId":"s-bot-1","item":{"kind":"bot","text":"好的","seq":99}}""");
        Assert.Same(frame, DsbotModels.FeedMessageObject(frame));
    }

    [Fact]
    public void WithoutANestedItem_TheFrameItselfIsUsed()
    {
        var topLevel = Frame("""{"kind":"user","text":"顶层形态","seq":5}""");
        Assert.Same(topLevel, DsbotModels.FeedMessageObject(topLevel));
        var notObject = Frame("""{"item":"文本","kind":"tool"}""");
        Assert.Same(notObject, DsbotModels.FeedMessageObject(notObject));
        var missing = Frame("""{"sessionId":"s-bot-1"}""");
        Assert.Same(missing, DsbotModels.FeedMessageObject(missing));
    }
}
