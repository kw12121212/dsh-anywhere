package work.keepwriting.core

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import work.keepwriting.core.PixelSceneTestkit.readText

/**
 * 好感度纯逻辑测试（移植 Electron town-friendship.test.ts）：心数只读账本 byBot 推算（完成任务 × 2 + 往来日，每 10 点一颗心、封顶 10），
 * 不另存、不衰减；装饰按档位累计；房间 / 开放区装饰只按固定家工位绑定并裁到室内 / 开放区边界内。另按账本夹具逐 Bot 核对心数。
 */
class PixelTownFriendshipTest {
    private fun json(text: String): Json.Value = Json.parse(text)!!
    private fun num(text: String): Json.Value = Json.Value.NumberValue(text)
    private fun ledgerWith(byBot: String): Json.Value = json("""{"byBot":$byBot}""")
    private fun heartsOf(vararg pairs: Pair<String, Int>): Map<String, Int> = linkedMapOf(*pairs)
    private fun tiles(vararg ids: String): List<String> = ids.toList()
    private val TILES: List<String> = FRIENDSHIP_DECORATIONS.map { it.tile }

    private val INTERIOR = PixelRect(2, 1, 5, 6)

    /** 房间外壳按室内矩形推出来；这里只关心 interior 与 seats。 */
    private fun room(interior: PixelRect, seats: List<PixelSeat>) = PixelRoomBox(
        roomId = "room-1",
        x = interior.x - 1,
        y = interior.y - 1,
        width = interior.width + 2,
        height = interior.height + 2,
        interior = interior,
        door = PixelGridPoint(interior.x, interior.y + interior.height),
        seats = seats
    )

    private fun seat(botId: String, x: Int, y: Int) = PixelSeat(botId, x, y)

    // —— 常量与心数 ——

    @Test
    fun constantsAreFixed() {
        assertEquals(listOf(2, 1, 10, 10), listOf(FRIENDSHIP_POINTS_PER_TASK, FRIENDSHIP_POINTS_PER_INTERACTION_DAY, FRIENDSHIP_POINTS_PER_HEART, FRIENDSHIP_MAX_HEARTS))
        assertEquals(
            listOf(
                listOf(2, "plant", "friend-plant"),
                listOf(4, "frame", "friend-frame"),
                listOf(6, "lamp", "friend-lamp"),
                listOf(8, "trophy", "friend-trophy"),
                listOf(10, "rug", "friend-rug")
            ),
            FRIENDSHIP_DECORATIONS.map { listOf(it.hearts, it.id, it.tile) }
        )
    }

    @Test
    fun sanitizeCountAcceptsNonNegativeIntegersAndFloorsFractions() {
        assertEquals(0, sanitizeCount(num("0")))
        assertEquals(7, sanitizeCount(num("7")))
        assertEquals(1, sanitizeCount(num("1.9")))
        assertEquals(0, sanitizeCount(num("-1")))
        assertEquals(0, sanitizeCount(num("1e999")))
        assertEquals(0, sanitizeCount(Json.Value.StringValue("3")))
        assertEquals(0, sanitizeCount(Json.Value.NullValue))
        assertEquals(0, sanitizeCount(null))
    }

    @Test
    fun heartCountFollowsFloorOfPointsOverTenAndCapsAtTen() {
        for (points in listOf(0, 1, 9, 10, 19, 20, 29, 30, 39, 40, 59, 60, 79, 80, 99, 100)) {
            val completed = points / 2
            val interactionDays = points % 2
            val state = friendshipOf(ledgerWith("""{"bot-a":{"completed":$completed,"interactionDays":$interactionDays}}"""), "bot-a")
            assertEquals(points, state.points, "points $points")
            assertEquals(points / FRIENDSHIP_POINTS_PER_HEART, state.hearts, "points $points")
        }
        assertEquals(10, heartCount(num("50"), num("1"))) // 101 点
        assertEquals(10, heartCount(num("500"), num("0"))) // 1000 点
        assertEquals(10, heartCount(num("1e30"), num("0"))) // 超大数同样封顶
        assertEquals(0, heartCount(num("0"), num("0")))
        assertEquals(FRIENDSHIP_MAX_HEARTS, friendshipOf(ledgerWith("""{"bot-a":{"completed":500,"interactionDays":0}}"""), "bot-a").hearts)
    }

    @Test
    fun decorationsAccumulateByTier() {
        assertEquals(emptyList<String>(), unlockedDecorations(0))
        assertEquals(emptyList<String>(), unlockedDecorations(1))
        assertEquals(tiles("friend-plant"), unlockedDecorations(2))
        assertEquals(tiles("friend-plant"), unlockedDecorations(3))
        assertEquals(tiles("friend-plant", "friend-frame"), unlockedDecorations(4))
        assertEquals(tiles("friend-plant", "friend-frame"), unlockedDecorations(5))
        assertEquals(tiles("friend-plant", "friend-frame", "friend-lamp"), unlockedDecorations(6))
        assertEquals(tiles("friend-plant", "friend-frame", "friend-lamp"), unlockedDecorations(7))
        assertEquals(tiles("friend-plant", "friend-frame", "friend-lamp", "friend-trophy"), unlockedDecorations(8))
        assertEquals(tiles("friend-plant", "friend-frame", "friend-lamp", "friend-trophy"), unlockedDecorations(9))
        assertEquals(TILES, unlockedDecorations(10))
        assertEquals(TILES, unlockedDecorations(12))
        assertEquals(emptyList<String>(), unlockedDecorations(-3))
    }

    // —— 账本接线 ——

    @Test
    fun ledgerFixtureBotsAllHaveZeroHeartsByHand() {
        // 夹具里每 Bot 恰 1 个任务、至多 3 个往来日 → 2 或 5 点 → 0 心、无装饰
        val results = (json(readText("testdata/pixel-office/ledger/expected.json")) as Json.Value.Object).members.getValue("results") as Json.Value.Array
        for (raw in results.items) {
            val result = raw as Json.Value.Object
            val id = (result.members["id"] as Json.Value.StringValue).value
            val byBot = result.members["byBot"] as Json.Value.Object
            for ((botId, entry) in byBot.members) {
                val bot = entry as Json.Value.Object
                val completed = (bot.members["completed"] as Json.Value.NumberValue).raw.toInt()
                val interactionDays = (bot.members["interactionDays"] as Json.Value.NumberValue).raw.toInt()
                assertEquals(
                    FriendshipState(botId, completed, interactionDays, completed * 2 + interactionDays, 0, emptyList()),
                    friendshipOf(Json.Value.Object(mapOf("byBot" to byBot)), botId),
                    "$id:$botId"
                )
            }
        }
    }

    @Test
    fun friendshipOfDegradesMalformedLedgersToZeroAndStatesAreCodepointOrdered() {
        assertEquals(FriendshipState("bot-a", 0, 0, 0, 0, emptyList()), friendshipOf(null, "bot-a"))
        assertEquals(0, friendshipOf(json("{}"), "bot-a").hearts)
        assertEquals(0, friendshipOf(json("""{"byBot":"nope"}"""), "bot-a").hearts)
        assertEquals(0, friendshipOf(json("""{"byBot":null}"""), "bot-a").hearts)
        assertEquals(0, friendshipOf(json("""{"byBot":{"bot-a":null}}"""), "bot-a").hearts)
        assertEquals(0, friendshipOf(json("""{"byBot":{"bot-a":"x"}}"""), "bot-a").hearts)
        val malformed = friendshipOf(json("""{"byBot":{"bot-a":{"completed":"x","interactionDays":1e999}}}"""), "bot-a")
        assertEquals(0, malformed.completed)
        assertEquals(0, malformed.interactionDays)
        assertEquals(0, malformed.points)
        val negative = friendshipOf(json("""{"byBot":{"bot-a":{"completed":-5,"interactionDays":1.9}}}"""), "bot-a")
        assertEquals(0, negative.completed)
        assertEquals(1, negative.interactionDays)
        assertEquals(1, negative.points)
        val unknown = friendshipOf(ledgerWith("""{"bot-a":{"completed":10,"interactionDays":0}}"""), "bot-z")
        assertEquals(0, unknown.completed)
        assertEquals(0, unknown.hearts)

        val ledger = json("""{"byBot":{"bot-b":{"completed":10,"interactionDays":0},"bot-a":{"completed":1,"interactionDays":0},"bot-a-2":{"completed":2,"interactionDays":0}}}""")
        assertEquals(listOf("bot-a", "bot-a-2", "bot-b"), friendshipStates(ledger).map { it.botId })
        assertEquals(listOf(0, 0, 2), friendshipStates(ledger).map { it.hearts })
        assertEquals(listOf("bot-a" to 0, "bot-a-2" to 0, "bot-b" to 2), friendshipHearts(ledger).entries.map { it.key to it.value })
        assertEquals(emptyList<FriendshipState>(), friendshipStates(null))
        assertEquals(0, friendshipHearts(json("{}")).size)
    }

    @Test
    fun signatureIsCodepointOrderedAndIndependentOfInsertionOrder() {
        assertEquals("", friendshipSignature(emptyMap()))
        assertEquals("bot-a:0|bot-a-2:10|bot-b:4", friendshipSignature(heartsOf("bot-b" to 4, "bot-a" to 0, "bot-a-2" to 10)))
        assertEquals("bot-a:0|bot-a-2:10|bot-b:4", friendshipSignature(heartsOf("bot-a" to 0, "bot-a-2" to 10, "bot-b" to 4)))
        // 码点序：大写在小写前、数字在字母前
        assertEquals("1bot:1|Bot:1|bot:1", friendshipSignature(heartsOf("Bot" to 1, "bot" to 1, "1bot" to 1)))
        assertEquals("bot-a:0", friendshipSignature(heartsOf("bot-a" to -1)))
    }

    // —— 装饰位置 ——

    @Test
    fun roomDecorationsBindToSeatsAndAreClippedToTheInterior() {
        val seats = listOf(seat("bot-ten", 3, 2), seat("bot-four", 5, 2), seat("bot-zero", 3, 5))
        val hearts = heartsOf("bot-ten" to 10, "bot-four" to 4, "bot-zero" to 0)
        // 地毯整格落在 interior 内；(3,5) 的盆栽 (3,7) 超出 interior.y+height=7 不画
        assertEquals(
            listOf(
                FriendshipTileAt("bot-ten", "friend-plant", 3, 4),
                FriendshipTileAt("bot-ten", "friend-frame", 4, 4),
                FriendshipTileAt("bot-ten", "friend-lamp", 3, 5),
                FriendshipTileAt("bot-ten", "friend-trophy", 4, 5),
                FriendshipTileAt("bot-ten", "friend-rug", 3, 2),
                FriendshipTileAt("bot-four", "friend-plant", 5, 4),
                FriendshipTileAt("bot-four", "friend-frame", 6, 4)
            ),
            roomFriendshipDecorations(room(INTERIOR, seats), hearts)
        )
        // 相框 (6,4)：x+1=7 ≤ interior.x+width=7 在内；把 interior 收窄一格后相框与奖杯越界被省略
        val narrow = PixelRect(2, 1, 4, 6)
        assertEquals(
            listOf(
                FriendshipTileAt("bot-ten", "friend-plant", 5, 4),
                FriendshipTileAt("bot-ten", "friend-lamp", 5, 5),
                FriendshipTileAt("bot-ten", "friend-rug", 5, 2)
            ),
            roomFriendshipDecorations(room(narrow, listOf(seat("bot-ten", 5, 2))), hearts)
        )
        // 不传 hearts / 空 Map：零记录
        assertEquals(emptyList<FriendshipTileAt>(), roomFriendshipDecorations(room(INTERIOR, seats), null))
        assertEquals(emptyList<FriendshipTileAt>(), roomFriendshipDecorations(room(INTERIOR, seats), emptyMap()))
        assertEquals(emptyList<FriendshipTileAt>(), roomFriendshipDecorations(room(INTERIOR, emptyList()), hearts))
    }

    @Test
    fun openAreaDecorationsBindThroughOpenAreaSeatAndAreClippedToTheOpenArea() {
        // 最小可走布局：16×16 格子里四个开放工位格登记为开放地板（openAreaSeat 只认可走格）
        val cells = ByteArray(16 * 16)
        for ((x, y) in listOf(2 to 11, 4 to 11, 2 to 14, 4 to 14)) cells[y * 16 + x] = PIXEL_CELL_OPEN_FLOOR
        val layout = PixelFloorLayout(
            rules = PixelLayoutRules(openWallThickness = 1, seatColumns = 2, seatColumnStride = 2, seatRowStride = 3),
            floorId = "open",
            width = 16,
            height = 16,
            rooms = emptyList(),
            corridorColumns = emptyList(),
            corridorRows = emptyList(),
            openArea = PixelRect(0, 9, 5, 6),
            openSeatCount = 4,
            cells = cells
        )
        // openAreaSeat：x = 0 + 1 + 1 + (index % 2) × 2，y = 9 + 1 + 1 + floor(index / 2) × 3
        assertEquals(
            listOf(Cell(2, 11), Cell(4, 11), Cell(2, 14), Cell(4, 14)),
            (0..3).map { openAreaSeat(layout, it) }
        )
        val hearts = heartsOf("bot-ten" to 10, "bot-six" to 6, "bot-two" to 2)
        assertEquals(
            listOf(
                // bot-ten 家工位 (2,11)：盆栽 (2,13)、相框 (3,13)、灯 (2,14)、奖杯 (3,14)、地毯 (2,11) 都在 openArea (0..5, 9..15) 内
                FriendshipTileAt("bot-ten", "friend-plant", 2, 13),
                FriendshipTileAt("bot-ten", "friend-frame", 3, 13),
                FriendshipTileAt("bot-ten", "friend-lamp", 2, 14),
                FriendshipTileAt("bot-ten", "friend-trophy", 3, 14),
                FriendshipTileAt("bot-ten", "friend-rug", 2, 11),
                // bot-six 家工位 (4,11)：相框 (5,13)、奖杯 (5,14) 越过 openArea 右缘（x+1=6 > 0+5）被省略
                FriendshipTileAt("bot-six", "friend-plant", 4, 13),
                FriendshipTileAt("bot-six", "friend-lamp", 4, 14)
                // bot-two 家工位 (2,14)：盆栽 (2,16) 超出 openArea 底（y=16 ≥ 9+6）被省略
            ),
            openAreaFriendshipDecorations(layout, listOf("bot-ten", "bot-six", "bot-two"), hearts) { l, i -> openAreaSeat(l, i) }
        )
        assertEquals(emptyList<FriendshipTileAt>(), openAreaFriendshipDecorations(layout, emptyList(), hearts) { l, i -> openAreaSeat(l, i) })
        assertEquals(emptyList<FriendshipTileAt>(), openAreaFriendshipDecorations(layout, listOf("bot-two"), null) { l, i -> openAreaSeat(l, i) })
        // 第 4 个成员的家工位是 (4,14)：10 心的地毯落在开放区内会多画一块；第 5 个索引超出开放区座位数，没有家工位不画
        val three = openAreaFriendshipDecorations(layout, listOf("bot-ten", "bot-six", "bot-two"), hearts) { l, i -> openAreaSeat(l, i) }
        assertEquals(7, three.size)
        val four = three + FriendshipTileAt("bot-ten", "friend-rug", 4, 14)
        assertEquals(four, openAreaFriendshipDecorations(layout, listOf("bot-ten", "bot-six", "bot-two", "bot-ten"), hearts) { l, i -> openAreaSeat(l, i) })
        assertEquals(four, openAreaFriendshipDecorations(layout, listOf("bot-ten", "bot-six", "bot-two", "bot-ten", "bot-six"), hearts) { l, i -> openAreaSeat(l, i) })
    }
}
