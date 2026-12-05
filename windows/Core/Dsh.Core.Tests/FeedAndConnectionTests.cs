using Dsh.Core;
using Xunit;

namespace Dsh.Core.Tests;

public sealed class FeedAndConnectionTests
{
    private sealed class RecordingListener : FeedSync.IListener
    {
        public List<(string? Since, string? Live)> Fetches { get; } = [];
        public List<DsbotHello.FeedHello> Hellos { get; } = [];

        public void FetchState(string? localRevision, string? liveKey)
            => Fetches.Add((localRevision, liveKey));

        public void OnFeedHello(DsbotHello.FeedHello hello) => Hellos.Add(hello);
    }

    [Fact]
    public void SseParser_ChunkedMultiLineKeepalive_AndRotationComment()
    {
        var parser = new SseParser();
        // 任意切分喂入：跨块半行衔接
        var frames = parser.Feed("event: hello\nda").ToList();
        Assert.Empty(frames);
        frames.AddRange(parser.Feed("ta: {\"revision\":1}\n\n"));
        var hello = Assert.Single(frames);
        Assert.Equal("hello", hello.Event);
        Assert.Equal("{\"revision\":1}", hello.Data);

        // keepalive 注释不产生帧；data 多行以 \n 拼接
        frames = parser.Feed(": keepalive\n\n").ToList();
        Assert.Empty(frames);
        frames.AddRange(parser.Feed("data: a\ndata: b\n\n"));
        var multi = Assert.Single(frames);
        Assert.Equal("message", multi.Event);
        Assert.Equal("a\nb", multi.Data);

        // 043：id 行 + : rotate 注释；LastEventId 只在帧派发时推进
        frames.Clear();
        frames.AddRange(parser.Feed("id: boot-1:5\nevent: message\ndata: {}\n"));
        Assert.Null(parser.LastEventId); // 半帧不推进游标
        frames.AddRange(parser.Feed("\n"));
        var withId = Assert.Single(frames);
        Assert.Equal("boot-1:5", withId.Id);
        Assert.Equal("boot-1:5", parser.LastEventId);
        parser.Feed(": rotate\n\n");
        Assert.True(parser.Rotated);

        // finish 冲刷无空行结尾的宽容处理
        var tail = new SseParser();
        tail.Feed("data: tail");
        var flushed = Assert.Single(tail.Finish());
        Assert.Equal("tail", flushed.Data);
    }

    [Fact]
    public void SseParser_ParsesSharedFixtureStreams_BothLfAndCrlfAndSplitCrLf()
    {
        foreach (var (file, expectFrames) in new[] { ("feed-stream.sse", 3), ("feed-stream-0310.sse", 3), ("feed-stream-043.sse", 1) })
        {
            var raw = TestFixtures.DsbotText(file);
            var lfText = raw.Replace("\r\n", "\n");
            var crlfText = lfText.Replace("\n", "\r\n");

            // 同时测试 LF 与 CRLF（禁止只抹平换行测试），按 7 字符分块覆盖 \r 与 \n 跨块切分
            foreach (var variant in new[] { lfText, crlfText })
            {
                var parser = new SseParser();
                var frames = new List<SseParser.Frame>();
                foreach (var chunk in variant.Chunk(7))
                {
                    frames.AddRange(parser.Feed(new string(chunk)));
                }
                frames.AddRange(parser.Finish());
                Assert.True(frames.Count >= expectFrames, $"{file}: 期望至少 {expectFrames} 帧，实际 {frames.Count}");
            }
        }

        // 显式验证 \r 与 \n 被切分在相邻两块之间时也能准确识别事件、id 与 : rotate
        var splitParser = new SseParser();
        Assert.Empty(splitParser.Feed("id: b:1\r"));
        Assert.Empty(splitParser.Feed("\nevent: hello\r"));
        Assert.Empty(splitParser.Feed("\ndata: {\"revision\":1,\"resumed\":true}\r"));
        Assert.Empty(splitParser.Feed("\n\r"));
        var dispatched = Assert.Single(splitParser.Feed("\n: rotate\r"));
        Assert.False(splitParser.Rotated);
        Assert.Empty(splitParser.Feed("\n"));
        Assert.True(splitParser.Rotated);
        Assert.Equal("b:1", dispatched.Id);
        Assert.Equal("b:1", splitParser.LastEventId);
        var resumedHello = DsbotHello.DecodeFeedHello(dispatched.Data);
        Assert.True(resumedHello!.Resumed);
        Assert.False(resumedHello.NeedsChatReload);

        // 043 夹具（保留原始文本直接喂入）：hello 帧带 id 与 resumed=false，其后紧跟 : rotate
        var parser043 = new SseParser();
        var frames043 = parser043.Feed(TestFixtures.DsbotText("feed-stream-043.sse")).ToList();
        frames043.AddRange(parser043.Finish());
        var helloFrame = frames043.FirstOrDefault(f => f.Event == "hello");
        Assert.NotNull(helloFrame);
        Assert.Equal("00000000-0000-4000-8000-000000000043:3387", helloFrame!.Id);
        Assert.Equal("00000000-0000-4000-8000-000000000043:3387", parser043.LastEventId);
        Assert.True(parser043.Rotated);
        var hello = DsbotHello.DecodeFeedHello(helloFrame.Data);
        Assert.NotNull(hello);
        Assert.Equal("6975", hello!.Revision);
        Assert.Equal(1, hello.Api);
        Assert.Equal("00000000-0000-4000-8000-000000000043", hello.Boot);
        Assert.Equal(106, hello.Seq);
        Assert.False(hello.Resumed);
        Assert.True(hello.NeedsChatReload);
    }

    [Fact]
    public void FeedSync_HelloRevisionLive_AndStateBackfill()
    {
        var listener = new RecordingListener();
        var sync = new FeedSync(listener);

        sync.OnEvent("hello", "{\"revision\":10}");
        var hello = Assert.Single(listener.Hellos);
        Assert.Equal("10", hello.Revision);
        // 本地无 revision → 全量取
        Assert.Equal((null, null), listener.Fetches[^1]);

        sync.OnStateFetched(new DsbotModels.State("10", "live-1", [], [], [], DshJson.Parse("{}")!.AsObject!));
        sync.OnEvent("revision", "{\"revision\":10}");
        Assert.Single(listener.Fetches); // 相同 revision 的重复通知不触发

        sync.OnEvent("revision", "{\"revision\":12}");
        Assert.Equal(2, listener.Fetches.Count);
        Assert.Equal(("10", "live-1"), listener.Fetches[^1]); // 增量询问

        sync.OnEvent("live", "{}");
        Assert.Equal(3, listener.Fetches.Count);

        // 增量回填：unchanged 时 liveKey 也可能翻新
        var delta = DsbotModels.DecodeStateDelta(DshJson.Parse("""{"revision":12,"unchanged":true,"liveKey":"live-2"}""")!);
        Assert.NotNull(delta);
        sync.OnStateFetched(delta!);
        Assert.Equal("12", sync.LocalRevision);
        Assert.Equal("live-2", sync.LiveKey);
    }

    [Fact]
    public void FeedSync_BackoffReset_AndRotationJudgement()
    {
        var sync = new FeedSync(new RecordingListener());
        Assert.Equal(1_000L, sync.OnDisconnected());
        Assert.Equal(2_000L, sync.OnDisconnected());
        Assert.Equal(4_000L, sync.OnDisconnected());
        Assert.True(sync.OnDisconnected() >= 8_000L);
        sync.OnConnected();
        Assert.Equal(1_000L, sync.OnDisconnected()); // 成功连接后归零

        // 轮换判定：存活 >= 1s 且（收到 : rotate 或 有 id 且正常关流）
        Assert.True(FeedSync.IsRotation(true, null, false, 2_000L));
        Assert.True(FeedSync.IsRotation(false, "boot:5", true, 2_000L));
        Assert.False(FeedSync.IsRotation(true, null, true, 500L)); // 存活过短
        Assert.False(FeedSync.IsRotation(false, null, true, 2_000L)); // 0.3.10 无 id
        Assert.False(FeedSync.IsRotation(false, "boot:5", false, 2_000L)); // 读异常非正常关流
    }

    [Fact]
    public void FeedSync_ResumeIdAdvancesOnlyOnNonNull_AndResetClears()
    {
        var sync = new FeedSync(new RecordingListener());
        sync.OnFeedId("a:1");
        Assert.Equal("a:1", sync.ResumeId);
        sync.OnFeedId(null);
        Assert.Equal("a:1", sync.ResumeId);
        sync.Reset();
        Assert.Null(sync.ResumeId);

        // Last-Event-ID 控制字符过滤（feed-rotation-resume-043）
        Assert.Equal("boot-1:9", FeedSync.SanitizeLastEventId("boot-1:9"));
        Assert.Null(FeedSync.SanitizeLastEventId(null));
        Assert.Null(FeedSync.SanitizeLastEventId(""));
        Assert.Null(FeedSync.SanitizeLastEventId("boot:1\r\nX-Inject: 1"));
        Assert.Null(FeedSync.SanitizeLastEventId("boot:1\x7f"));
    }

    private sealed class RecordingConnectionListener : DsbotConnection.IListener
    {
        public List<DsbotConnection.Status> Statuses { get; } = [];
        public int ProbeCount { get; private set; }
        public int ConnectFeedCount { get; private set; }
        public List<(string? Since, string? Live)> Fetches { get; } = [];

        public void OnStatus(DsbotConnection.Status status) => Statuses.Add(status);
        public void ProbeAndGate() => ProbeCount++;
        public void ConnectFeed() => ConnectFeedCount++;
        public void FetchState(string? localRevision, string? liveKey) => Fetches.Add((localRevision, liveKey));
    }

    private static DsbotModels.State MakeState(string revision) =>
        new(revision, null, [], [], [], DshJson.Parse("{}")!.AsObject!);

    [Fact]
    public void ConnectionStateMachine_FullFlow()
    {
        var listener = new RecordingConnectionListener();
        var conn = new DsbotConnection(listener);

        Assert.Equal(DsbotConnection.Status.Connecting, conn.CurrentStatus);
        conn.BeginConnect();
        Assert.Equal(1, listener.ProbeCount);

        conn.OnUnreachable();
        Assert.Equal(DsbotConnection.Status.Offline, conn.CurrentStatus);

        conn.BeginConnect();
        conn.OnGate(DsbotConnection.NativeGate.Ok);
        Assert.Equal(1, listener.ConnectFeedCount);

        conn.OnFeedConnected();
        conn.OnFeedEvent("hello", "{\"revision\":1}");
        Assert.Equal(DsbotConnection.Status.Online, conn.CurrentStatus);
        conn.OnStateFetched(MakeState("1"));
        Assert.Equal(DsbotConnection.Status.Online, conn.CurrentStatus);

        // 断线：前台 → Reconnecting，退避返回
        var delay = conn.OnFeedDisconnected();
        Assert.True(delay >= 1_000L);
        Assert.Equal(DsbotConnection.Status.Reconnecting, conn.CurrentStatus);
        conn.OnBackoffElapsed();
        Assert.Equal(2, listener.ConnectFeedCount);

        // 轮换结束：不切 Reconnecting、退避为 0，立即重连（先收 hello 恢复 Online 再轮换）
        conn.OnFeedConnected();
        conn.OnFeedEvent("hello", "{\"revision\":2}");
        Assert.Equal(DsbotConnection.Status.Online, conn.CurrentStatus);
        conn.OnFeedFrameId("boot:9");
        Assert.Equal("boot:9", conn.FeedResumeId());
        var rotationDelay = conn.OnFeedEnded(rotated: true, lastEventId: "boot:9", cleanEof: false, durationMs: 5_000L);
        Assert.Equal(0L, rotationDelay);
        Assert.Equal(DsbotConnection.Status.Online, conn.CurrentStatus); // 不闪「正在重连」
        // 轮换不累加退避计数：下次真正断线（存活 < 1s）仍从 1s 起步
        var shortDrop = conn.OnFeedEnded(rotated: true, lastEventId: "boot:9", cleanEof: true, durationMs: 200L);
        Assert.Equal(1_000L, shortDrop);
        Assert.Equal(DsbotConnection.Status.Reconnecting, conn.CurrentStatus);
        // 0.3.10 无 id 正常结束按断线处理，退避递增到 2s
        var legacyDrop = conn.OnFeedEnded(rotated: false, lastEventId: null, cleanEof: true, durationMs: 5_000L);
        Assert.Equal(2_000L, legacyDrop);

        // ForbiddenHost gate 分流
        conn.BeginConnect();
        conn.OnGate(DsbotConnection.NativeGate.ForbiddenHost);
        Assert.Equal(DsbotConnection.Status.ForbiddenHost, conn.CurrentStatus);

        // 会话失效 gate
        conn.BeginConnect();
        conn.OnGate(DsbotConnection.NativeGate.AuthExpired);
        Assert.Equal(DsbotConnection.Status.AuthExpired, conn.CurrentStatus);

        // 重建会话后重新连接
        conn.OnSessionReestablished();
        conn.OnGate(DsbotConnection.NativeGate.Ok);
        Assert.Equal(3, listener.ConnectFeedCount);
        conn.OnFeedEvent("hello", "{\"revision\":2}");
        Assert.Equal(DsbotConnection.Status.Online, conn.CurrentStatus);

        // 后台：状态回 Connecting 且不重连；回前台重新探测
        conn.OnBackground();
        Assert.Equal(DsbotConnection.Status.Connecting, conn.CurrentStatus);
        conn.OnBackoffElapsed();
        Assert.Equal(3, listener.ConnectFeedCount); // 后台不重连
        conn.OnForeground();
        // 探测次数：启动 / 离线后重试 / ForbiddenHost / AuthExpired / 会话重建 / 回前台
        Assert.Equal(6, listener.ProbeCount);
    }

    [Fact]
    public void HelloCapabilities_FromSharedFixtures()
    {
        var helloValue = DshJson.Parse(TestFixtures.DsbotText("hello.json"))!;
        var helloEnvelope = Assert.IsType<DsbotApi.Result.Ok>(DsbotApi.ParseResponse(200, DshJson.Encode(helloValue)));
        var caps = Capabilities.From(helloEnvelope);
        Assert.Equal(Capabilities.CapabilityMode.Declared, caps.Mode);
        Assert.NotNull(caps.Boot);
        Assert.True(caps.Has(caps.Names.First()));
        Assert.False(caps.Has("nonexistent-capability"));

        // 无共同 api 版本 → Incompatible
        var unsupported = DshJson.Parse(TestFixtures.DsbotText("hello-api-unsupported.json"))!;
        var unsupportedEnvelope = Assert.IsType<DsbotApi.Result.Ok>(DsbotApi.ParseResponse(200, DshJson.Encode(unsupported)));
        var incompatible = Capabilities.From(unsupportedEnvelope);
        Assert.Equal(Capabilities.CapabilityMode.Incompatible, incompatible.Mode);
        Assert.True(incompatible.VersionMismatch);

        // 读取失败（error 信封）→ Legacy
        var errorEnvelope = DsbotApi.ParseResponse(200, TestFixtures.DsbotText("error-unknown-endpoint.json"));
        var legacy = Capabilities.From(errorEnvelope);
        Assert.Equal(Capabilities.CapabilityMode.Legacy, legacy.Mode);

        // hello 请求 payload 与 ShouldReread / 集合值相等
        Assert.Equal("{\"api\":[1]}", DsbotHello.RequestPayload);
        Assert.False(caps.ShouldReread(new DsbotHello.FeedHello("1", 1, caps.Boot, 1)));
        Assert.True(caps.ShouldReread(new DsbotHello.FeedHello("1", 1, "different-boot", 1)));
        Assert.True(caps.ShouldReread(new DsbotHello.FeedHello("1", null, null, null)));
        Assert.False(Capabilities.Legacy.ShouldReread(new DsbotHello.FeedHello("1", null, null, null)));
        Assert.Equal(caps, Capabilities.From(helloEnvelope));
    }

    [Fact]
    public void Versions_Baseline047_AndSemverCompare()
    {
        var updateValue = DshJson.Parse(TestFixtures.DsbotText("update-check-047.json"))!.AsObject!["value"]!;
        var remote = DsbotVersions.FromUpdateCheck(updateValue);
        Assert.Equal("0.4.7", remote.DsBot);
        Assert.Equal("0.2.2-rc.3", remote.Dsh);
        Assert.Equal(DsbotVersions.Verdict.Matched, DsbotVersions.AgainstBaseline(remote));

        // 旧基准 0.4.3 远端：版本不一致（提示条但尽力可用）
        var previous = DshJson.Parse(TestFixtures.DsbotText("update-check-043.json"))!.AsObject!["value"]!;
        var previousRemote = DsbotVersions.FromUpdateCheck(previous);
        Assert.Equal("0.4.3", previousRemote.DsBot);
        Assert.Equal(DsbotVersions.Verdict.Mismatched, DsbotVersions.AgainstBaseline(previousRemote));

        var old = DshJson.Parse(TestFixtures.DsbotText("update-check.json"))!.AsObject!["value"]!;
        var oldRemote = DsbotVersions.FromUpdateCheck(old);
        Assert.Equal(DsbotVersions.Verdict.Mismatched, DsbotVersions.AgainstBaseline(oldRemote));

        Assert.Equal(DsbotVersions.Verdict.Unknown, DsbotVersions.AgainstBaseline(new DsbotVersions.Remote(null, "0.2.2-rc.3")));

        // Banner：不一致或能力协商失败时提示，读不到的一侧为 "?"
        var banner = DsbotVersions.Banner(oldRemote, Capabilities.Legacy);
        Assert.NotNull(banner);
        Assert.Equal("0.3.10", banner!.Value.DsBot);
        var unknownBanner = DsbotVersions.Banner(new DsbotVersions.Remote(null, null), Capabilities.Legacy);
        Assert.Null(unknownBanner);
        var incompatibleCaps = new Capabilities(Capabilities.CapabilityMode.Incompatible, new HashSet<string>(), null);
        Assert.Equal(("?", "?"), DsbotVersions.Banner(null, incompatibleCaps));

        // 语义化比较：预发布段 0.2.2-rc.1 < 0.2.2；rc.3 > rc.1
        Assert.True(DsbotVersions.Compare("0.2.2-rc.1", "0.2.2") < 0);
        Assert.True(DsbotVersions.Compare("0.2.2-rc.3", "0.2.2-rc.1") > 0);
        Assert.Equal(0, DsbotVersions.Compare("1.0.0", "v1.0.0"));
        Assert.True(DsbotVersions.Compare("0.10.0", "0.9.9") > 0);
    }

    private static DshJsonValue FixtureValue(string file) =>
        Assert.IsType<DsbotApi.Result.Ok>(DsbotApi.ParseResponse(200, TestFixtures.DsbotText(file))).Value;

    [Fact]
    public void Models_DecodeStateDeltaMerge_FromSharedFixtures()
    {
        var state = DsbotModels.DecodeState(FixtureValue("state-full.json"));
        Assert.NotNull(state);
        Assert.True(state!.Bots.Count > 0);
        Assert.True(state.Rooms.Count >= 0);
        Assert.NotNull(state.Revision);

        var unchanged = DsbotModels.DecodeStateDelta(FixtureValue("state-unchanged.json"));
        Assert.NotNull(unchanged);
        Assert.True(unchanged!.Unchanged);
        Assert.False(unchanged.HasLiveFields);

        var liveDelta = DsbotModels.DecodeStateDelta(FixtureValue("state-unchanged-live.json"));
        Assert.NotNull(liveDelta);
        // unchanged=true 且重发 live 字段集（activity/work/...）——两者可并存
        Assert.True(liveDelta!.Unchanged);
        Assert.True(liveDelta.HasLiveFields);
        var merged = DsbotModels.MergeDelta(state, liveDelta);
        Assert.Equal(liveDelta.Revision, merged.Revision);

        // 增量不应被误判为全量（不含 bots 键）
        Assert.Null(DsbotModels.DecodeState(FixtureValue("state-unchanged.json")));

        // statePayload 构造：严格 JSON 整数才裸写，前导零/单减号/日期串一律引号转义
        Assert.Equal("{}", DsbotModels.StatePayload(null, null, null));
        Assert.Equal("{\"since\":1694,\"live\":\"k\"}", DsbotModels.StatePayload("1694", "k", null));
        Assert.Equal("{\"since\":0}", DsbotModels.StatePayload("0", null, null));
        Assert.Equal("{\"since\":-1}", DsbotModels.StatePayload("-1", null, null));
        Assert.Equal("{\"since\":1694,\"live\":\"k\",\"models\":\"m1\"}", DsbotModels.StatePayload("1694", "k", "m1"));
        Assert.Equal("{\"since\":\"abc\"}", DsbotModels.StatePayload("abc", null, null));
        Assert.Equal("{\"since\":\"01\"}", DsbotModels.StatePayload("01", null, null));
        Assert.Equal("{\"since\":\"-\"}", DsbotModels.StatePayload("-", null, null));
        Assert.Equal("{\"since\":\"2026-01-01\"}", DsbotModels.StatePayload("2026-01-01", null, null));
        Assert.NotNull(DshJson.Parse(DsbotModels.StatePayload("2026-01-01", null, null)));
    }
}
