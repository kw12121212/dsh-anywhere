import Foundation
import XCTest
@testable import DshCore

final class RoomChatPayloadTests: XCTestCase {
    // MARK: - 停止工作请求体

    // 群内停止单个成员必须带真实群 id：roomId 为空串是私聊停止形态，停到的是该 Bot 私聊里的工作。
    func testStopMemberWorkCarriesRoomIdAndBotId() {
        XCTAssertEqual(
            RoomChat.stopMemberWork(roomId: "room-1", botId: "bot-2"),
            "{\"roomId\":\"room-1\",\"botId\":\"bot-2\"}"
        )
    }

    func testStopMemberWorkEscapesQuotesAndBackslashes() {
        XCTAssertEqual(
            RoomChat.stopMemberWork(roomId: "r\"1", botId: "b\\2"),
            "{\"roomId\":\"r\\\"1\",\"botId\":\"b\\\\2\"}"
        )
    }
}
