import Foundation
import XCTest
@testable import DshCore

final class RoomChatMergeTests: XCTestCase {
    private func item(_ seq: Int64) -> DsbotModels.ChatItem {
        DsbotModels.ChatItem(kind: "message", text: "m\(seq)", time: seq * 1_000, seq: seq, turn: nil, raw: nil)
    }

    private func seqs(_ items: [DsbotModels.ChatItem]) -> [Int64] {
        items.map { $0.seq ?? 0 }
    }

    // MARK: - 重读首页保留更早分页

    func testReloadingKeepsEarlierPagesWhenNothingChanged() {
        let old = (1...60).map(item)
        let page = (41...60).map(item)
        XCTAssertEqual(RoomChat.reloading(old, with: page), old)
    }

    func testReloadingAppendsItemsThatArrivedSince() {
        let old = (1...60).map(item)
        // 期间新到 2 条：首页窗口整体前移，更早的 40 条仍在。
        let page = (43...62).map(item)
        XCTAssertEqual(seqs(RoomChat.reloading(old, with: page)), Array(1...62).map(Int64.init))
    }

    func testReloadingKeepsItemsThatRolledOutOfTheLatestPage() {
        // 没翻过更早页：新到 2 条后首页窗口前移，被挤出页窗的旧条目留在原处，列表保持连续。
        let old = (41...60).map(item)
        XCTAssertEqual(seqs(RoomChat.reloading(old, with: (43...62).map(item))), Array(41...62).map(Int64.init))
        // 首页没变时原样返回；空首页清空；旧列表为空时取首页。
        XCTAssertEqual(RoomChat.reloading(old, with: old), old)
        XCTAssertEqual(RoomChat.reloading(old, with: []).count, 0)
        XCTAssertEqual(RoomChat.reloading([], with: (1...3).map(item)).count, 3)
    }

    func testReloadingFallsBackToThePageWhenItNoLongerJoins() {
        let old = (1...60).map(item)
        // 期间新到的消息多于一整页：首页与旧条目接不上，只取首页。
        let page = (100...119).map(item)
        XCTAssertEqual(seqs(RoomChat.reloading(old, with: page)), Array(100...119).map(Int64.init))
    }

    // MARK: - 更早分页前插

    func testMergeEarlierPutsOldPageFirstAndDedups() {
        let earlier = (1...5).map(item)
        let later = (3...8).map(item)
        XCTAssertEqual(seqs(RoomChat.mergeEarlier(earlier, later)), Array(1...8).map(Int64.init))
    }

    func testRawKeyDistinguishesTurnsAndFallsBackToText() {
        XCTAssertNotEqual(RoomChat.rawKey(item(7)), RoomChat.rawKey(item(8)))
        let turnA = DsbotModels.ChatItem(kind: "message", text: "a", time: nil, seq: 7, turn: 1, raw: nil)
        let turnB = DsbotModels.ChatItem(kind: "message", text: "a", time: nil, seq: 7, turn: 2, raw: nil)
        XCTAssertNotEqual(RoomChat.rawKey(turnA), RoomChat.rawKey(turnB))
        let event = DsbotModels.ChatItem(kind: "event", text: "加入了群聊", time: nil, seq: nil, turn: nil, raw: nil)
        XCTAssertTrue(RoomChat.rawKey(event).hasPrefix("t|"))
        XCTAssertEqual(RoomChat.rawKey(event), RoomChat.rawKey(event))
    }
}
