package work.keepwriting.core

import org.junit.jupiter.api.Test
import kotlin.test.assertEquals

/** 0.4.7 私聊分段链与 chat 请求体（fix-native-chat-paging-and-parts）。 */
class BotPartsTest {
    @Test
    fun partChainDropsCurrentFromEarlierPartsAndAppendsIt() {
        // state.bots[].parts 只列旧分段；分段链 = 旧分段（去掉当前会话）+ 当前会话，下标即 chat cursor.part
        assertEquals(listOf("p0", "p1", "cur"), BotParts.partChain(listOf("p0", "p1"), "cur"))
        assertEquals(listOf("p0", "cur"), BotParts.partChain(listOf("p0", "cur"), "cur"))
        assertEquals(listOf("p0"), BotParts.partChain(listOf("p0"), null))
        assertEquals(emptyList<String>(), BotParts.partChain(emptyList(), null))
    }

    @Test
    fun chatRequestCarriesBotIdAndRawCursorOnly() {
        assertEquals("""{"botId":"b1"}""", BotParts.chatRequest("b1"))
        assertEquals("""{"botId":"b1","cursor":{"part":0}}""", BotParts.chatRequest("b1", BotParts.partCursor(0)))
        val serverCursor = Json.parse("""{"part":2,"beforeSeq":593}""")
        assertEquals("""{"botId":"b1","cursor":{"part":2,"beforeSeq":593}}""", BotParts.chatRequest("b1", serverCursor))
    }
}
