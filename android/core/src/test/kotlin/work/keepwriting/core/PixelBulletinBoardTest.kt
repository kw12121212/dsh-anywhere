package work.keepwriting.core

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import work.keepwriting.core.PixelSceneTestkit.jsonObj
import work.keepwriting.core.PixelSceneTestkit.loadAtlas
import work.keepwriting.core.PixelSceneTestkit.loadSceneSpec

/**
 * 公告栏纯逻辑测试（移植 Electron bulletin-board.test.ts）：两格位置（标准广场、宽广场居中、多种布局下都是广场地板且不与
 * 工位 / 家具 / 长椅 / 树 / 路灯 / 告警格 / 建筑重叠、宽不足时没有）、相邻交互物、瓦片（空白与贴纸张两套像素不同、透明底、固定色槽）与种类图标。
 */
class PixelBulletinBoardTest {
    private val spec: SceneSpec = loadSceneSpec()
    private val atlas: Atlas = loadAtlas()

    private data class TeamRoom(val id: String, val sectionId: String?, val members: List<String>)

    private data class Team(
        val sections: List<Pair<String, String?>>,
        val rooms: List<TeamRoom>,
        val open: List<String> = emptyList(),
        val agents: List<String> = emptyList()
    )

    /** 手工团队快照：按场景管线建出首帧场景，取小镇布局。 */
    private fun layoutOfTeam(team: Team): PixelFloorLayout {
        val bots = ArrayList<Json.Value.Object>()
        for (room in team.rooms) {
            for (member in room.members) {
                bots.add(jsonObj("id" to member, "name" to "Bot $member", "sectionId" to null, "sessionId" to member, "role" to "工程师"))
            }
        }
        for (openId in team.open) {
            bots.add(jsonObj("id" to openId, "name" to "Bot $openId", "sectionId" to null, "sessionId" to openId, "role" to "工程师"))
        }
        val state = jsonObj(
            "mainBotIds" to emptyList<String>(),
            "sections" to team.sections.map { (id, name) -> jsonObj("id" to id, "name" to name) },
            "rooms" to team.rooms.map { room ->
                jsonObj("id" to room.id, "members" to room.members, "sectionId" to room.sectionId, "sessionId" to room.id)
            },
            "bots" to bots,
            "agents" to team.agents.map { jsonObj("id" to it, "name" to "Agent $it") }
        )
        return buildScene(spec, atlas, state, null, null, 0).layouts.values.first()
    }

    /** 一间房、若干开放区 Bot 与 Agent 的小镇：广场宽度随开放工位数变化。 */
    private fun town(openCount: Int, roomCount: Int = 1, agents: Int = 0) = Team(
        sections = listOf("sec-a" to "研发"),
        rooms = List(roomCount) { index -> TeamRoom("room-$index", "sec-a", listOf("m-$index")) },
        open = List(openCount) { index -> "open-$index" },
        agents = List(agents) { index -> "agent-$index" }
    )

    /** 手写最小布局：只有广场开放区是给定值（没有建筑与道路），格子全为开放区地板。 */
    private fun layoutWithOpenArea(x: Int, y: Int, width: Int, height: Int): PixelFloorLayout {
        val cells = ByteArray(width * height) { PIXEL_CELL_OPEN_FLOOR }
        return PixelFloorLayout(
            rules = PixelLayoutRules(),
            floorId = "floor",
            width = width,
            height = height,
            rooms = emptyList(),
            corridorColumns = emptyList(),
            corridorRows = emptyList(),
            openArea = PixelRect(x, y, width, height),
            openSeatCount = 0,
            cells = cells
        )
    }

    private fun key(cell: Cell): String = "${cell.x},${cell.y}"
    private fun keys(cells: List<Cell>): List<String> = cells.map(::key)

    @Test
    fun `standard five wide plaza puts the two cells on the top row at x plus one and two`() {
        val layout = layoutOfTeam(town(0))
        assertEquals(5, layout.openArea.width)
        val (first, second) = bulletinBoardCells(layout)
        assertEquals(Cell(layout.openArea.x + 1, layout.openArea.y), first)
        assertEquals(Cell(layout.openArea.x + 2, layout.openArea.y), second)
    }

    @Test
    fun `wide plazas keep the two cells centred with the right half adjacent`() {
        for (openCount in listOf(1, 3, 6, 7, 12, 13, 25)) {
            val layout = layoutOfTeam(town(openCount))
            val cells = bulletinBoardCells(layout)
            assertEquals(2, cells.size, "open=$openCount")
            val x = layout.openArea.x + Math.floorDiv(layout.openArea.width - 2, 2)
            assertEquals(Cell(x, layout.openArea.y), cells[0], "open=$openCount")
            assertEquals(Cell(x + 1, layout.openArea.y), cells[1], "open=$openCount")
        }
    }

    @Test
    fun `both cells stay plaza floor away from seats furniture benches trees lamps alerts and buildings`() {
        val cases = listOf(Triple(0, 1, 0), Triple(1, 1, 0), Triple(3, 2, 0), Triple(7, 2, 1), Triple(12, 5, 0), Triple(25, 12, 2))
        for ((openCount, roomCount, agents) in cases) {
            val label = "open=$openCount rooms=$roomCount agents=$agents"
            val layout = layoutOfTeam(town(openCount, roomCount, agents))
            val cells = bulletinBoardCells(layout)
            assertEquals(2, cells.size, label)
            for (cell in cells) {
                assertEquals(PIXEL_CELL_OPEN_FLOOR, layout.cellKind(cell.x, cell.y), "$label ${key(cell)}")
                for (index in 0 until layout.openSeatCount) {
                    val seat = layout.openAreaSeat(index)
                    if (seat != null) assertNotEquals(key(cell), key(seat), "$label 工位 ${key(seat)}")
                }
                assertTrue(keys(PixelFurniturePlacer.placeOpenArea(layout).map { Cell(it.x, it.y) }).none { it == key(cell) }, "$label 家具")
                assertTrue(keys(benchCells(layout)).none { it == key(cell) }, "$label 长椅")
                assertTrue(keys(townTreeCells(layout)).none { it == key(cell) }, "$label 树")
                assertTrue(keys(townLampCells(layout)).none { it == key(cell) }, "$label 路灯")
                assertTrue(keys(alertCells(layout)).none { it == key(cell) }, "$label 告警格")
                for (room in layout.rooms) {
                    val inside = cell.x >= room.x && cell.x < room.x + room.width && cell.y >= room.y && cell.y < room.y + room.height
                    assertTrue(!inside, "$label ${room.roomId}")
                }
            }
            // 两格左右紧邻、同在顶行，矩形是两格宽一格高
            assertEquals(cells[0].x + 1, cells[1].x, label)
            assertEquals(PixelRect(cells[0].x * 16, cells[0].y * 16, 32, 16), bulletinBoardRect(layout), label)
        }
    }

    @Test
    fun `no board without a plaza or when the plaza is narrower than two`() {
        assertTrue(bulletinBoardCells(null).isEmpty())
        assertNull(bulletinBoardRect(null))
        assertTrue(bulletinBoardInteractables(null).isEmpty())
        assertNull(bulletinBoardRect(layoutWithOpenArea(2, 6, 1, 6)), "宽 1 没有公告栏")
        assertTrue(bulletinBoardCells(layoutWithOpenArea(2, 6, 1, 6)).isEmpty())
        // 手写最小开放区也按同一公式取格
        assertEquals(listOf(Cell(5, 4), Cell(6, 4)), bulletinBoardCells(layoutWithOpenArea(3, 4, 6, 5)))
    }

    @Test
    fun `interactables cover both cells with the open-bulletin action and vanish without a board`() {
        val layout = layoutOfTeam(town(0))
        val cells = bulletinBoardCells(layout)
        assertEquals(
            listOf(
                AvatarInteractable("bulletin-board-left", cells[0], AVATAR_PROMPT_BULLETIN, AvatarAction.OpenBulletin),
                AvatarInteractable("bulletin-board-right", cells[1], AVATAR_PROMPT_BULLETIN, AvatarAction.OpenBulletin)
            ),
            bulletinBoardInteractables(layout)
        )
        assertTrue(bulletinBoardInteractables(layoutWithOpenArea(1, 1, 1, 2)).isEmpty())
        // 站在左半下方一格：被同一个相邻选择函数选中
        val below = findAdjacentInteractable(Cell(cells[0].x, cells[0].y + 1), bulletinBoardInteractables(layout))
        assertEquals("bulletin-board-left", below?.id)
        assertEquals(AvatarAction.OpenBulletin, below?.action)
    }

    @Test
    fun `blank and papers tiles differ are transparent backed and use fixed slots only`() {
        assertEquals("town-bulletin-left" to "town-bulletin-right", bulletinBoardTiles(pending = false))
        assertEquals("town-bulletin-papers-left" to "town-bulletin-papers-right", bulletinBoardTiles(pending = true))
        /** 瓦片每一行的调色板槽位名（按图集像素索引回查）；帧清单 images 的瓦片 id 带 `tile.` 前缀，与渲染器取图同一写法。 */
        fun rows(tileId: String): List<List<String>> {
            val image = atlas.images["tile.$tileId"] ?: error("图集里没有 tile.$tileId")
            assertEquals(16, image.width, tileId)
            assertEquals(16, image.height, tileId)
            val indices = readImageIndices(atlas, image)
            return List(16) { row -> List(16) { col -> atlas.palette[indices[row * 16 + col].toInt() and 0xFF].name } }
        }
        val blank = (rows("town-bulletin-left") + rows("town-bulletin-right")).joinToString()
        val papers = (rows("town-bulletin-papers-left") + rows("town-bulletin-papers-right")).joinToString()
        assertNotEquals(blank, papers)
        // 两套都是透明底（四角透明）、只用固定色槽：不引用保留槽位与状态槽位
        val allowed = setOf("transparent", "wall.light", "wall.base", "wall.dark", "furniture.light", "furniture.base", "furniture.dark", "outline.ink")
        for (tileId in listOf(BULLETIN_TILES_BLANK.first, BULLETIN_TILES_BLANK.second, BULLETIN_TILES_PAPERS.first, BULLETIN_TILES_PAPERS.second)) {
            val lines = rows(tileId)
            assertEquals("transparent", lines[0][0], tileId)
            assertEquals("transparent", lines[0][15], tileId)
            assertEquals("transparent", lines[15][0], tileId)
            assertEquals("transparent", lines[15][15], tileId)
            for (slot in lines.flatten()) assertTrue(slot in allowed, "$tileId 用了 $slot")
        }
    }

    @Test
    fun `six pending kinds map to their icons and unknown kinds fall back`() {
        assertEquals("question", pendingKindIcon("question"))
        assertEquals("approval", pendingKindIcon("approval"))
        assertEquals("secret", pendingKindIcon("secret"))
        assertEquals("connector", pendingKindIcon("connector"))
        assertEquals("learning", pendingKindIcon("learning"))
        assertEquals("browser", pendingKindIcon("browser"))
        assertEquals("needsyou", pendingKindIcon("unknown-kind"))
        assertEquals("needsyou", pendingKindIcon(""))
    }
}
