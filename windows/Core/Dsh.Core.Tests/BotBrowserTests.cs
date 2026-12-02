using Dsh.Core;
using Xunit;

namespace Dsh.Core.Tests;

public sealed class BotBrowserTests
{
    [Fact]
    public void BotBrowser_HostDegrade_FrameRedaction_AndPollController()
    {
        var webState = DshJson.Parse("""{"browser":{"enabled":true,"host":"web"},"browserHolds":{"b1":{"state":"waiting","callId":"c1"}}}""")!.AsObject!;
        var host = BotBrowser.DecodeHost(webState);
        Assert.True(host.Enabled);
        Assert.True(host.IsWebHost);
        var hold = BotBrowser.DecodeHold(webState, "b1");
        Assert.Equal(BotBrowser.HoldState.WaitingHandoff, hold!.State);

        // Web 宿主双守卫降级：接管/交还禁用，停止可用
        var controls = BotBrowser.DeriveControls(host, hold);
        Assert.False(controls.CanTakeover);
        Assert.False(controls.CanGiveBack);
        Assert.True(controls.CanStop);
        Assert.True(controls.DesktopOnlyHint);

        // Frame 解码与 ToString 脱敏（不含 URL/标题）
        var b64 = Convert.ToBase64String([0x89, 0x50, 0x4E, 0x47]);
        var frame = BotBrowser.DecodeFrame(DshJson.Parse($$"""{"mime":"image/png","bytes":"{{b64}}","url":"https://secret.example/?token=xyz","title":"Private"}""")!);
        Assert.NotNull(frame);
        Assert.DoesNotContain("secret.example", frame!.ToString());
        Assert.DoesNotContain("Private", frame.ToString());

        // PollController：单飞、代际过期丢弃、bot/browser-off 自动停轮询
        var poll = new BotBrowser.PollController();
        Assert.False(poll.ShouldPoll);
        poll.SetVisible(true);
        poll.SetOnline(true);
        var t1 = poll.TryBeginFetch();
        Assert.NotNull(t1);
        Assert.Null(poll.TryBeginFetch()); // 单飞拒绝重入

        poll.SetVisible(false);
        Assert.False(poll.FinishFetch(t1!.Value)); // 旧代际丢弃

        poll.SetVisible(true);
        var t2 = poll.TryBeginFetch();
        Assert.True(poll.FinishFetch(t2!.Value, isHostOff: true));
        Assert.False(poll.ShouldPoll); // host-off 自动停轮询

        Assert.Contains("browserPlugin", BotBrowser.ErrorHint("bot/browser-off"));
        Assert.Contains("未打开", BotBrowser.ErrorHint("bot/not-found"));
    }
}
