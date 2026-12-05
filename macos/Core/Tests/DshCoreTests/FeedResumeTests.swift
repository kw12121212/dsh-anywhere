import Foundation
import XCTest
@testable import DshCore

/// macos-feed-resume-043：SSE id/: rotate 解析、FeedSync/DsbotConnection 轮换续传状态机、
/// MacosSessionController feed 循环（Last-Event-ID、轮换立即重连、代际守卫、聊天重拉）。
final class FeedResumeTests: XCTestCase {
    private func makeTempDir(_ prefix: String = "dsh-feed-resume-test-") -> URL {
        FileManager.default.temporaryDirectory.appendingPathComponent("\(prefix)\(UUID().uuidString)")
    }

    // MARK: - SseParser（tech/dsbot-api feed-rotation-resume-043）

    func testSseParser043IdRotateAndDispatchCursor() {
        let parser = SseParser()
        let frames = parser.feed("id: boot1:5\nevent: hello\ndata: {\"revision\":1}\n\n: rotate\n\n")
        XCTAssertEqual(1, frames.count)
        XCTAssertEqual("hello", frames[0].event)
        XCTAssertEqual("boot1:5", frames[0].id)
        XCTAssertEqual("boot1:5", parser.lastEventId, "最近事件 id 在帧派发时更新")
        XCTAssertTrue(parser.rotated, ": rotate 注释必须被识别")
        XCTAssertTrue(parser.finish().isEmpty)
    }

    func testSseParser043HalfFrameDoesNotAdvanceCursor() {
        let parser = SseParser()
        // 半帧：id 行之后、帧尾空行之前断开
        XCTAssertTrue(parser.feed("id: boot1:9\nevent: message\ndata: {\"a\":1}\n").isEmpty)
        XCTAssertNil(parser.lastEventId, "id 行后、帧尾前断开的半帧不得推进续传游标")
        // 下一连接补齐空行才收帧
        let rest = parser.feed("\n")
        XCTAssertEqual(1, rest.count)
        XCTAssertEqual("boot1:9", rest[0].id)
        XCTAssertEqual("boot1:9", parser.lastEventId)
    }

    func testSseParser043NulIgnoredEmptyIdClears() {
        let parser = SseParser()
        _ = parser.feed("id: boot1:3\ndata: x\n\n")
        XCTAssertEqual("boot1:3", parser.lastEventId)
        // 含 NUL 的 id 忽略：本帧无 id，也不改写最近事件 id
        let nul = parser.feed("id: bad\u{0}id\ndata: y\n\n")
        XCTAssertEqual(1, nul.count)
        XCTAssertNil(nul[0].id)
        XCTAssertEqual("boot1:3", parser.lastEventId)
        // 空 id 清空最近事件 id（帧派发时生效）
        let empty = parser.feed("id:\ndata: z\n\n")
        XCTAssertEqual(1, empty.count)
        XCTAssertNil(empty[0].id)
        XCTAssertNil(parser.lastEventId)
        // 注释行与 keepalive 不误报轮换
        let keeper = SseParser()
        _ = keeper.feed(": keepalive\n\nid: b:1\ndata: q\n\n")
        XCTAssertFalse(keeper.rotated)
        XCTAssertEqual("b:1", keeper.lastEventId)
    }

    func testSseParser043RealFixtureStreamChunked() throws {
        let text = try TestFixtures.dsbotText("feed-stream-043.sse")
        let parser = SseParser()
        let frames = parser.feed(text)
        XCTAssertEqual(1, frames.count)
        XCTAssertEqual("hello", frames[0].event)
        XCTAssertEqual("00000000-0000-4000-8000-000000000043:3387", frames[0].id)
        XCTAssertTrue(frames[0].data.contains("\"resumed\":false"))
        XCTAssertEqual("00000000-0000-4000-8000-000000000043:3387", parser.lastEventId)
        XCTAssertTrue(parser.rotated)
        XCTAssertTrue(parser.finish().isEmpty)

        // 任意切分喂入等价（跨块半行由缓冲衔接）
        let chunked = SseParser()
        var all: [SseParser.Frame] = []
        var start = text.startIndex
        while start < text.endIndex {
            let end = text.index(start, offsetBy: 7, limitedBy: text.endIndex) ?? text.endIndex
            all.append(contentsOf: chunked.feed(String(text[start..<end])))
            start = end
        }
        XCTAssertEqual(frames, all)
        XCTAssertEqual(parser.lastEventId, chunked.lastEventId)
        XCTAssertEqual(parser.rotated, chunked.rotated)
    }

    // MARK: - FeedSync / DsbotConnection / FeedHello / 基准

    private final class SyncRecorder: FeedSyncListener {
        let lock = NSLock()
        private var fetches: [(String?, String?)] = []
        func fetchState(localRevision: String?, liveKey: String?) {
            lock.withLock { fetches.append((localRevision, liveKey)) }
        }
        var fetchCount: Int { lock.withLock { fetches.count } }
    }

    func testFeedSyncRotationClassification() {
        XCTAssertTrue(FeedSync.isRotation(rotated: true, lastEventId: nil, cleanEof: false, durationMs: 6_000), "rotate 注释即轮换")
        XCTAssertTrue(FeedSync.isRotation(rotated: false, lastEventId: "b:1", cleanEof: true, durationMs: 6_056), "有 id 的正常关流按轮换（上游忙时不写注释）")
        XCTAssertFalse(FeedSync.isRotation(rotated: true, lastEventId: "b:1", cleanEof: true, durationMs: FeedSync.rotationMinLifetimeMs - 1), "存活不足 1 秒不得按轮换（防零延迟重连死循环）")
        XCTAssertFalse(FeedSync.isRotation(rotated: true, lastEventId: nil, cleanEof: false, durationMs: 0), "存活不足且无正常关流")
        XCTAssertFalse(FeedSync.isRotation(rotated: false, lastEventId: "b:1", cleanEof: false, durationMs: 6_000), "读异常按断线")
        XCTAssertFalse(FeedSync.isRotation(rotated: false, lastEventId: nil, cleanEof: true, durationMs: 6_000), "0.3.10 无 id 的正常关流按断线")
    }

    func testFeedSyncResumeIdAndBackoffLifecycle() {
        let sync = FeedSync(listener: SyncRecorder())
        XCTAssertNil(sync.resumeId)
        sync.onFeedId("b:1")
        XCTAssertEqual("b:1", sync.resumeId)
        sync.onFeedId("b:2")
        XCTAssertEqual("b:2", sync.resumeId)
        sync.onFeedId(nil)
        XCTAssertEqual("b:2", sync.resumeId, "nil 不回退游标")
        sync.reset()
        XCTAssertNil(sync.resumeId, "新连接周期清空续传游标")

        XCTAssertEqual(1_000, FeedSync.defaultBackoffMs(attempt: 0))
        sync.onConnected()
        XCTAssertEqual(1_000, sync.onDisconnected())
        XCTAssertEqual(2_000, sync.onDisconnected())
        sync.onConnected()
        XCTAssertEqual(1_000, sync.onDisconnected(), "成功连接后退避归零")
    }

    private final class ConnectionRecorder: DsbotConnectionListener {
        let lock = NSLock()
        private var statuses: [DsbotConnection.Status] = []
        private var feeds = 0
        func onStatus(_ status: DsbotConnection.Status) { lock.withLock { statuses.append(status) } }
        func probeAndGate() {}
        func connectFeed() { lock.withLock { feeds += 1 } }
        func fetchState(localRevision: String?, liveKey: String?) {}
        var statusList: [DsbotConnection.Status] { lock.withLock { statuses } }
        var feedCount: Int { lock.withLock { feeds } }
    }

    func testFeedSyncConnectionOnFeedEndedRotationAndDisconnect() {
        let rec = ConnectionRecorder()
        let machine = DsbotConnection(listener: rec)
        machine.beginConnect()
        machine.onGate(.ok)
        XCTAssertEqual(1, rec.feedCount)
        machine.onFeedEvent(event: "hello", dataJson: "{\"revision\":1}")
        XCTAssertEqual(.online, machine.status)

        // 轮换：返回 0 立即重连，状态与退避不变
        XCTAssertEqual(0, machine.onFeedEnded(rotated: true, lastEventId: "b:7", cleanEof: true, durationMs: 6_056))
        XCTAssertEqual(.online, machine.status, "轮换不得把状态闪回重连中")
        XCTAssertEqual("b:7", machine.feedResumeId)

        // 逐帧推进游标
        machine.onFeedFrameId("b:9")
        XCTAssertEqual("b:9", machine.feedResumeId)

        // 断线：退避且状态进入重连
        let delay = machine.onFeedEnded(rotated: false, lastEventId: nil, cleanEof: false, durationMs: 100)
        XCTAssertEqual(1_000, delay)
        XCTAssertEqual(.reconnecting, machine.status)

        // 新连接周期清游标
        machine.beginConnect()
        XCTAssertNil(machine.feedResumeId)
    }

    func testFeedSyncHelloResumedDecoding() throws {
        let resumed = try XCTUnwrap(DsbotHello.decodeFeedHello("{\"revision\":6975,\"api\":1,\"boot\":\"b\",\"seq\":106,\"resumed\":true,\"feedSeq\":3387}"))
        XCTAssertEqual(true, resumed.resumed)
        XCTAssertFalse(resumed.needsChatReload, "续传成功不重拉聊天页")
        let notResumed = try XCTUnwrap(DsbotHello.decodeFeedHello("{\"revision\":6975,\"api\":1,\"resumed\":false}"))
        XCTAssertTrue(notResumed.needsChatReload)
        let legacy = try XCTUnwrap(DsbotHello.decodeFeedHello("{\"revision\":6975}"))
        XCTAssertNil(legacy.resumed)
        XCTAssertTrue(legacy.needsChatReload, "0.3.10 缺省 resumed 视为需要重拉")
        XCTAssertNil(DsbotHello.decodeFeedHello("not-json"))

        // 0.4.3 真实夹具的 hello 帧可解码
        let fixtureText = try TestFixtures.dsbotText("feed-stream-043.sse")
        let parser = SseParser()
        let frames = parser.feed(fixtureText)
        let hello = try XCTUnwrap(DsbotHello.decodeFeedHello(frames[0].data))
        XCTAssertEqual(false, hello.resumed)
        XCTAssertTrue(hello.needsChatReload)
    }

    func testFeedSyncBaseline047AgainstUpdateCheckFixture() throws {
        let remote = DsbotVersions.fromUpdateCheck(try TestFixtures.dsbotValue("update-check-047.json"))
        XCTAssertEqual("0.4.7", remote.dsBot)
        XCTAssertEqual("0.2.2-rc.3", remote.dsh)
        XCTAssertEqual(.matched, DsbotVersions.againstBaseline(remote), "0.4.7 远端不再显示版本提示条")
        XCTAssertEqual(.mismatched, DsbotVersions.againstBaseline(DsbotVersions.Remote(dsBot: "0.4.3", dsh: "0.2.2-rc.3")), "旧基准 0.4.3 现为不一致")
        XCTAssertEqual(.mismatched, DsbotVersions.againstBaseline(DsbotVersions.Remote(dsBot: "0.3.10", dsh: "0.2.2-rc.3")), "更旧基准 0.3.10 为不一致")
    }
}

/// macos-feed-resume-043 控制器 feed 循环：假 SseStream + 假时钟 + 假退避驱动
/// MacosSessionController，断言 Last-Event-ID、轮换立即重连、断线退避、聊天重拉与代际守卫。
final class SessionControllerFeedResumeTests: XCTestCase {
    private func makeTempDir() -> URL {
        FileManager.default.temporaryDirectory.appendingPathComponent("dsh-session-feed-resume-\(UUID().uuidString)")
    }

    private func waitUntil(timeoutSeconds: TimeInterval = 5.0, _ predicate: @escaping () async -> Bool) async throws {
        let deadline = Date().addingTimeInterval(timeoutSeconds)
        while Date() < deadline {
            if await predicate() { return }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        XCTFail("等待条件超时")
    }

    /// 一次 feed 连接的脚本：chunks 依序产出；end 决定收尾形态——finish 正常关流（cleanEof）、
    /// throw 以读错误结束、hold 挂起保持订阅在役。
    private struct FeedAttempt {
        enum End {
            case eof
            case failure
            case hold
        }
        var chunks: [String]
        var end: End
        static func rotate(_ chunks: [String]) -> FeedAttempt { FeedAttempt(chunks: chunks, end: .eof) }
        static func broken(_ chunks: [String]) -> FeedAttempt { FeedAttempt(chunks: chunks, end: .failure) }
        static func hold(_ chunks: [String] = []) -> FeedAttempt { FeedAttempt(chunks: chunks, end: .hold) }
    }

    private final class FeedResumeSseStream: SseStream, @unchecked Sendable {
        private let lock = NSLock()
        private var attempts: [FeedAttempt]
        private var headersPerOpen: [[(name: String, value: String)]] = []
        init(attempts: [FeedAttempt]) { self.attempts = attempts }
        var openCount: Int { lock.withLock { headersPerOpen.count } }
        var headersPerConnection: [[(name: String, value: String)]] { lock.withLock { headersPerOpen } }
        func lastEventId(of connection: Int) -> String? {
            headersPerConnection[connection].first { $0.name == "Last-Event-ID" }?.value
        }
        func open(url: String, headers: [(name: String, value: String)]) async throws -> AsyncThrowingStream<String, Error> {
            // 缺省收尾：产出 chunks 后挂起不结束（保持订阅在役）
            let attempt = lock.withLock {
                headersPerOpen.append(headers)
                return attempts.isEmpty ? FeedAttempt.hold() : attempts.removeFirst()
            }
            return AsyncThrowingStream { cont in
                for chunk in attempt.chunks {
                    cont.yield(chunk)
                }
                switch attempt.end {
                case .eof:
                    cont.finish()
                case .failure:
                    cont.finish(throwing: FeedStreamError.httpStatus(502))
                case .hold:
                    break
                }
            }
        }
    }

    private final class Counters: @unchecked Sendable {
        private let lock = NSLock()
        private var reloads = 0
        private var sleeps: [Int64] = []
        private var statuses: [MacosConnectionStatus] = []
        private var lastStatus: MacosConnectionStatus?
        private var chatEvents: [ChatFeedEvent] = []
        private var tick = 0
        func addReload() { lock.withLock { reloads += 1 } }
        func addSleep(_ ms: Int64) { lock.withLock { sleeps.append(ms) } }
        func addStatus(_ s: MacosConnectionStatus) {
            lock.withLock {
                // 只记状态变迁：同一状态下无关快照字段的重复发布不算
                if s != lastStatus {
                    statuses.append(s)
                    lastStatus = s
                }
            }
        }
        func addChatEvent(_ e: ChatFeedEvent) { lock.withLock { chatEvents.append(e) } }
        func nextTick() -> Int64 { lock.withLock { tick += 60_000; return Int64(tick) } }
        var reloadCount: Int { lock.withLock { reloads } }
        var sleepList: [Int64] { lock.withLock { sleeps } }
        var statusList: [MacosConnectionStatus] { lock.withLock { statuses } }
        var chatEventList: [ChatFeedEvent] { lock.withLock { chatEvents } }
    }

    /// 只阻塞第一次 state 请求（模拟旧周期 state 在途），后续请求直接放行。
    private final class GateBox: @unchecked Sendable {
        private let lock = NSLock()
        private var released = false
        private var calls = 0
        func release() { lock.withLock { released = true } }
        var isReleased: Bool { lock.withLock { released } }
        func shouldBlockThisCall() -> Bool {
            lock.withLock {
                calls += 1
                return calls == 1 && !released
            }
        }
    }

    private func makeController(
        tmpDir: URL,
        attempts: [FeedAttempt],
        counters: Counters,
        firstStateGate: GateBox? = nil
    ) async throws -> (MacosSessionController, FeedResumeSseStream, ScriptedHttpTransport) {
        let configStore = HarnessConfigStore(directory: tmpDir)
        try configStore.save("http://127.0.0.1:13080/")
        let cookieStore = SessionCookieStore(directory: tmpDir)
        try cookieStore.replaceCookies([SessionCookies.Cookie(name: "dsh-auth-s", value: "v1.test")], forUrl: "http://127.0.0.1:13080/")

        let stateJson = try TestFixtures.dsbotText("state-full.json")
        let updateJson = try TestFixtures.dsbotText("update-check-047.json")
        let helloJson = try TestFixtures.dsbotText("hello.json")

        let probe = ScriptedHttpTransport()
        probe.defaultHandler = { _ in HttpResponse(statusCode: 200, headers: [], body: Data()) }

        let api = ScriptedHttpTransport()
        let gate = firstStateGate
        api.defaultHandler = { req in
            let body = String(decoding: req.body ?? Data(), as: UTF8.self)
            if body.contains("\"endpoint\":\"update-check\"") {
                return HttpResponse(statusCode: 200, headers: [], body: Data(updateJson.utf8))
            }
            if body.contains("\"endpoint\":\"hello\"") {
                return HttpResponse(statusCode: 200, headers: [], body: Data(helloJson.utf8))
            }
            if body.contains("\"endpoint\":\"state\"") {
                if let gate, gate.shouldBlockThisCall() {
                    let deadline = Date().addingTimeInterval(5)
                    while !gate.isReleased && Date() < deadline {
                        try await Task.sleep(nanoseconds: 5_000_000)
                    }
                }
                return HttpResponse(statusCode: 200, headers: [], body: Data(stateJson.utf8))
            }
            return HttpResponse(statusCode: 404, headers: [], body: Data())
        }

        let sse = FeedResumeSseStream(attempts: attempts)
        let controller = MacosSessionController(
            configStore: configStore,
            cookieStore: cookieStore,
            probeTransport: probe,
            apiTransport: api,
            sseStream: sse,
            sleepMs: { ms in counters.addSleep(ms) },
            nowMs: { counters.nextTick() },
            onChatEvent: { counters.addChatEvent($0) },
            onChatReload: { counters.addReload() },
            onSnapshot: { counters.addStatus($0.status) }
        )
        return (controller, sse, api)
    }

    func testSessionControllerRotationResumesWithLastEventIdAndSkipsChatReload() async throws {
        let tmpDir = makeTempDir()
        defer { try? FileManager.default.removeItem(at: tmpDir) }
        let counters = Counters()
        let (controller, sse, _) = try await makeController(tmpDir: tmpDir, attempts: [
            // 连接 1：0.4.3 首连（未续传 → 重拉聊天），id 帧后 rotate 正常关流 → 轮换
            .rotate([
                "id: boot-043:10\nevent: hello\ndata: {\"revision\":1694,\"api\":1,\"resumed\":false}\n\n",
                ": rotate\n\n",
            ]),
            // 连接 2：续传成功（resumed:true → 不重拉），读错误结束 → 断线退避
            .broken(["id: boot-043:12\nevent: hello\ndata: {\"revision\":1694,\"api\":1,\"resumed\":true}\n\n"]),
            // 连接 3：退避重连后稳定在役
            .hold(["id: boot-043:13\nevent: hello\ndata: {\"revision\":1694,\"api\":1,\"resumed\":true}\n\n"]),
        ], counters: counters)
        await controller.start()
        try await waitUntil {
            let s = await controller.currentSnapshot()
            return s.status == .online && s.screen == .connected && sse.openCount >= 3
        }
        await controller.stop()

        // 连接 1 无游标；连接 2 带连接 1 最后帧 id；连接 3 带连接 2 最后帧 id（断线不清游标）
        XCTAssertEqual(3, sse.openCount)
        XCTAssertNil(sse.lastEventId(of: 0))
        XCTAssertEqual("boot-043:10", sse.lastEventId(of: 1))
        XCTAssertEqual("boot-043:12", sse.lastEventId(of: 2))

        // 轮换立即重连：不退避不睡眠；断线才走 1 秒退避
        XCTAssertEqual([1_000], counters.sleepList, "轮换不得产生退避等待")

        // 状态序列：connecting → online（连接 1 同步完成）→ 轮换不闪 → 连接 2 读错误 reconnecting → 连接 3 回 online
        XCTAssertEqual(
            [.connecting, .online, .reconnecting, .online],
            counters.statusList.filter { $0 != .disconnected },
            "轮换期间状态保持在线，只有读错误进入重连"
        )

        // 仅未续传的首连重拉聊天；resumed:true 不重拉
        XCTAssertEqual(1, counters.reloadCount)

        // 0.4.7 基准：无版本提示条
        let snap = await controller.currentSnapshot()
        XCTAssertNil(snap.versionBanner)
    }

    func testSessionControllerDisconnectBackoffAndUnresumedReload() async throws {
        let tmpDir = makeTempDir()
        defer { try? FileManager.default.removeItem(at: tmpDir) }
        let counters = Counters()
        let (controller, sse, _) = try await makeController(tmpDir: tmpDir, attempts: [
            // 0.3.10 形态：无 id、无 rotate，读错误 → 断线退避；hello 缺 resumed → 重拉聊天
            .broken(["event: hello\ndata: {\"revision\":1694}\n\n"]),
            // 无 id 的正常关流仍按断线（0.3.10 无轮换），退避翻倍
            .rotate(["event: hello\ndata: {\"revision\":1694}\n\n"]),
            .hold(["event: hello\ndata: {\"revision\":1694}\n\n"]),
        ], counters: counters)
        await controller.start()
        try await waitUntil {
            let s = await controller.currentSnapshot()
            return s.status == .online && s.screen == .connected && sse.openCount >= 3
        }
        await controller.stop()

        XCTAssertEqual(3, sse.openCount)
        // 0.3.10 无游标：任何连接都不带 Last-Event-ID
        for connection in 0..<3 {
            XCTAssertNil(sse.lastEventId(of: connection), "0.3.10 无 id 不得携带续传头")
        }
        // 读异常与无 id 正常关流都按断线退避；重连后收到首帧即重置退避（两次都是 1s）
        XCTAssertEqual([1_000, 1_000], counters.sleepList)
        XCTAssertEqual(
            [.connecting, .online, .reconnecting, .online, .reconnecting, .online],
            counters.statusList.filter { $0 != .disconnected }
        )
        // 每次 hello 都未确认续传（缺 resumed）：每条连接都重拉当前聊天
        XCTAssertEqual(3, counters.reloadCount)
    }

    func testSessionControllerControlCharacterCursorNotSent() async throws {
        let tmpDir = makeTempDir()
        defer { try? FileManager.default.removeItem(at: tmpDir) }
        let counters = Counters()
        let (controller, sse, _) = try await makeController(tmpDir: tmpDir, attempts: [
            // 帧带含控制字符的 id：rotate 正常关流按轮换立即重连，但游标不得进请求头（防注入）
            .rotate([
                "id: bad\u{01}id\nevent: hello\ndata: {\"revision\":1694}\n\n",
                ": rotate\n\n",
            ]),
            .hold(["event: hello\ndata: {\"revision\":1694}\n\n"]),
        ], counters: counters)
        await controller.start()
        try await waitUntil {
            let s = await controller.currentSnapshot()
            return s.status == .online && s.screen == .connected && sse.openCount >= 2
        }
        await controller.stop()

        XCTAssertEqual(2, sse.openCount)
        XCTAssertEqual([], counters.sleepList, "轮换不退避")
        XCTAssertNil(sse.lastEventId(of: 1), "含控制字符的游标不得作为 Last-Event-ID 发出")
    }

    func testSessionControllerEofDoesNotFlushHalfFrame() async throws {
        let tmpDir = makeTempDir()
        defer { try? FileManager.default.removeItem(at: tmpDir) }
        let counters = Counters()
        let (controller, sse, _) = try await makeController(tmpDir: tmpDir, attempts: [
            // 完整 hello 帧（id :20）+ rotate 注释后，缓冲里残留一个无帧尾空行的半帧（id :99）随正常关流到达
            .rotate([
                "id: boot-043:20\nevent: hello\ndata: {\"revision\":1694,\"api\":1,\"resumed\":true}\n\n",
                ": rotate\n\n",
                "id: boot-043:99\nevent: message\ndata: {\"x\":1}\n",
            ]),
            .hold(["id: boot-043:21\nevent: hello\ndata: {\"revision\":1694,\"api\":1,\"resumed\":true}\n\n"]),
        ], counters: counters)
        await controller.start()
        try await waitUntil {
            let s = await controller.currentSnapshot()
            return s.status == .online && s.screen == .connected && sse.openCount >= 2
        }
        await controller.stop()

        // EOF 不冲刷半帧（经验教训 sse-afbe33）：半帧不得派发（无聊天事件），游标停在最后一个完整帧
        XCTAssertTrue(counters.chatEventList.isEmpty, "EOF 残留的半帧不得派发")
        XCTAssertEqual("boot-043:20", sse.lastEventId(of: 1), "半帧的 id 不得推进续传游标")
        XCTAssertEqual([], counters.sleepList, "rotate 正常关流按轮换立即重连")
    }

    func testSessionControllerNewCycleClearsCursorAndDropsStaleFrames() async throws {
        let tmpDir = makeTempDir()
        defer { try? FileManager.default.removeItem(at: tmpDir) }
        let counters = Counters()
        let gate = GateBox()
        let (controller, sse, _) = try await makeController(tmpDir: tmpDir, attempts: [
            // 连接 1：hello 触发 state 拉取（被 gate 阻塞），其后还有迟到帧（message + 轮换收尾）
            .rotate([
                "id: boot-043:1\nevent: hello\ndata: {\"revision\":1694}\n\n",
                "id: boot-043:2\nevent: message\ndata: {\"sessionId\":\"stale\",\"text\":\"hi\"}\n\n",
                ": rotate\n\n",
            ]),
            .hold(["event: hello\ndata: {\"revision\":1694}\n\n"]),
        ], counters: counters, firstStateGate: gate)
        await controller.start()
        // 首个 state 请求阻塞在 gate 上：确认旧周期已处理 hello（触发重拉）但未同步完成
        try await waitUntil { counters.reloadCount >= 1 }
        // 新连接周期（重试）：清空续传游标并取代旧连接
        await controller.retry()
        try await waitUntil {
            let s = await controller.currentSnapshot()
            return s.status == .online && s.screen == .connected && sse.openCount >= 2
        }
        // 放行旧周期的 state 应答：迟到的 message 帧不得再投递（代际守卫）
        gate.release()
        try await Task.sleep(nanoseconds: 200_000_000)
        await controller.stop()

        XCTAssertEqual(2, sse.openCount)
        XCTAssertTrue(counters.chatEventList.isEmpty, "被取代连接的迟到帧不得投递")
        XCTAssertNil(sse.lastEventId(of: 1), "新连接周期清空续传游标，重试后的连接不带 Last-Event-ID")
        XCTAssertEqual([], counters.sleepList)
    }
}
