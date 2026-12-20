package work.keepwriting.core

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import work.keepwriting.core.PixelSceneTestkit.jsonObj
import work.keepwriting.core.PixelSceneTestkit.loadAtlas
import work.keepwriting.core.PixelSceneTestkit.loadSceneSpec

/**
 * 小镇全景视图模型与取景几何（对齐 Electron src/renderer/pixel/town.test.ts）：
 * 取景矩形（整镇顶部余量、广场、街区并集与扩展、无建筑返回 null）、屋顶取色编号与跨街区奇偶翻转、
 * 有人工作集合、等待处理「!」位置、界面街区与建筑列表的字段与排序。
 */
class PixelTownTest {
    private val spec: SceneSpec = loadSceneSpec()
    private val atlas: Atlas = loadAtlas()
    private val open: String = spec.string("model", "model-floors-from-sections", "openFloorId")

    private data class TeamRoom(val id: String, val sectionId: String?, val members: List<String>, val name: String? = null)

    private data class Team(
        val sections: List<Pair<String, String?>>,
        val rooms: List<TeamRoom>,
        /** 开放工位区（没有房间）的 Bot。 */
        val open: List<String> = emptyList(),
        val agents: List<String> = emptyList()
    )

    /** 手工团队快照：每个成员一名 Bot（带会话 id），按场景管线建出首帧场景。 */
    private fun makeScene(team: Team, live: Json.Value.Object? = null): PixelBuiltScene {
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
                jsonObj("id" to room.id, "name" to room.name, "members" to room.members, "sectionId" to room.sectionId, "sessionId" to room.id)
            },
            "bots" to bots,
            "agents" to team.agents.map { jsonObj("id" to it, "name" to "Agent $it") }
        )
        return buildScene(spec, atlas, state, live, null, 0)
    }

    private fun layoutOf(scene: PixelBuiltScene): PixelFloorLayout = scene.layouts.values.first()

    private fun byId(scene: PixelBuiltScene, roomId: String): PixelRoomBox =
        layoutOf(scene).rooms.firstOrNull { it.roomId == roomId } ?: error("布局里没有 $roomId")

    private fun alertCell(room: PixelRoomBox): Cell = Cell(room.x + Math.floor((room.width - 1) / 2.0).toInt(), room.y - 1)

    // 两个街区：A 三栋、B 四栋（都是双人房，包围盒同尺寸）；B 的房间声明顺序与码点序不同，用来验证街区内按 roomId 码点升序。
    private val twoBlocks = Team(
        sections = listOf("sec-a" to "研发", "sec-b" to "", "sec-empty" to "空分组"),
        rooms = listOf(
            TeamRoom("room-a1", "sec-a", listOf("bot-a1a", "bot-a1b"), name = "后端组"),
            TeamRoom("room-a2", "sec-a", listOf("bot-a2a", "bot-a2b")),
            TeamRoom("room-a3", "sec-a", listOf("bot-a3a", "bot-a3b")),
            TeamRoom("room-b4", "sec-b", listOf("bot-b4a", "bot-b4b")),
            TeamRoom("room-b1", "sec-b", listOf("bot-b1a", "bot-b1b")),
            TeamRoom("room-b3", "sec-b", listOf("bot-b3a", "bot-b3b")),
            TeamRoom("room-b2", "sec-b", listOf("bot-b2a", "bot-b2b"))
        )
    )

    private fun stubBot(status: String, currentRoomId: String?): SceneBot = SceneBot(
        botId = "stub",
        floorId = open,
        cell = null,
        facing = "down",
        status = status,
        moving = false,
        speaking = false,
        targetCell = null,
        waitTicks = 0,
        delegationStartedAt = null,
        doneSeen = emptyMap(),
        homeRoomId = null,
        currentRoomId = currentRoomId,
        memberRoomIds = emptyList()
    )

    @Test
    fun townFramingLeavesOneExtraRowOnTop() {
        val layout = layoutOf(makeScene(twoBlocks))
        assertEquals(
            PixelFramingRect(0.0, -16.0, (layout.width * 16).toDouble(), ((layout.height + 1) * 16).toDouble()),
            townFraming(layout)
        )
    }

    @Test
    fun plazaFramingPadsTheOpenAreaByOneCell() {
        val layout = layoutOf(makeScene(twoBlocks))
        val area = layout.openArea
        assertEquals(
            PixelFramingRect(
                ((area.x - 1) * 16).toDouble(),
                ((area.y - 1) * 16).toDouble(),
                ((area.width + 2) * 16).toDouble(),
                ((area.height + 2) * 16).toDouble()
            ),
            plazaFraming(layout)
        )
    }

    @Test
    fun blockFramingUnionsOnlyThatBlocksRoomsAndPadsByOneCell() {
        val scene = makeScene(twoBlocks)
        val layout = layoutOf(scene)
        fun union(blockId: String): PixelRect {
            val rooms = layout.rooms.filter { scene.model.roomById[it.roomId]?.floorId == blockId }
            val minX = rooms.minOf { it.x }
            val minY = rooms.minOf { it.y }
            val maxX = rooms.maxOf { it.x + it.width }
            val maxY = rooms.maxOf { it.y + it.height }
            return PixelRect(minX, minY, maxX - minX, maxY - minY)
        }
        fun padded(r: PixelRect) = PixelFramingRect(
            ((r.x - 1) * 16).toDouble(), ((r.y - 1) * 16).toDouble(), ((r.width + 2) * 16).toDouble(), ((r.height + 2) * 16).toDouble()
        )
        // 只归自己街区的建筑：A 的取景不因 B 的建筑而变大
        val a = union("sec-a")
        assertEquals(padded(a), blockFraming(layout, scene, "sec-a"))
        val b = union("sec-b")
        assertEquals(padded(b), blockFraming(layout, scene, "sec-b"))
        val onlyA = makeScene(Team(sections = listOf("sec-a" to "研发"), rooms = twoBlocks.rooms.filter { it.sectionId == "sec-a" }))
        assertEquals(blockFraming(layout, scene, "sec-a"), blockFraming(layoutOf(onlyA), onlyA, "sec-a"))
        // 两个街区在同一排街道上：y 相同、x 不交叠
        assertEquals(a.y, b.y)
        assertTrue(a.x + a.width <= b.x)
        // 没有建筑的分组与未知街区：null
        assertNull(blockFraming(layout, scene, "sec-empty"))
        assertNull(blockFraming(layout, scene, "no-such-block"))
    }

    @Test
    fun buildingIndexMapNumbersRoomsByBlockThenRoomId() {
        val scene = makeScene(twoBlocks)
        val layout = layoutOf(scene)
        val index = buildingIndexMap(layout, scene)
        assertEquals(
            listOf("room-a1" to 0, "room-a2" to 1, "room-a3" to 2, "room-b1" to 3, "room-b2" to 4, "room-b3" to 5, "room-b4" to 6),
            index.entries.map { it.key to it.value }
        )
        // 北侧建筑（门在底墙）在街道上占偶数槽位：A 的 #0、#2 在北侧（偶数 → town-roof）；
        // B 从奇数号 #3 起，北侧 #3、#5 是奇数（town-roof-alt），南侧 #4、#6 是偶数（town-roof）。
        fun north(roomId: String): Boolean {
            val box = byId(scene, roomId)
            return box.door.y == box.y + box.height - 1
        }
        for (roomId in listOf("room-a1", "room-a3", "room-b1", "room-b3")) assertTrue(north(roomId), "$roomId 在北侧")
        for (roomId in listOf("room-a2", "room-b2", "room-b4")) assertFalse(north(roomId), "$roomId 在南侧")
        assertEquals(listOf(0, 0), listOf("room-a1", "room-a3").map { (index[it] ?: -1) % 2 })
        assertEquals(listOf(1, 1), listOf("room-b1", "room-b3").map { (index[it] ?: -1) % 2 })
        assertEquals(listOf(0, 0), listOf("room-b2", "room-b4").map { (index[it] ?: -1) % 2 })
    }

    @Test
    fun ungroupedRoomsFormTheFirstBlockAndAreNumberedFirst() {
        val scene = makeScene(
            Team(
                sections = listOf("sec-a" to "A"),
                rooms = listOf(TeamRoom("room-x", "no-such-section", listOf("bot-x1", "bot-x2"))) + twoBlocks.rooms.filter { it.sectionId == "sec-a" }
            )
        )
        val index = buildingIndexMap(layoutOf(scene), scene)
        assertEquals(0, index["room-x"])
        assertEquals(1, index["room-a1"])
        assertEquals(open, scene.model.roomById["room-x"]?.floorId)
    }

    @Test
    fun workingRoomIdsCollectsRoomsWithAWorkingBotInside() {
        val scene = makeScene(
            twoBlocks,
            jsonObj("work" to jsonObj("bots" to jsonObj("bot-a1b" to jsonObj("state" to "running"), "bot-b2a" to jsonObj("state" to "running"))))
        )
        assertEquals("working", scene.bots.firstOrNull { it.botId == "bot-a1b" }?.status)
        assertNotEquals("working", scene.bots.firstOrNull { it.botId == "bot-a1a" }?.status)
        assertEquals(listOf("room-a1", "room-b2"), workingRoomIds(scene).sorted())
        assertEquals(0, workingRoomIds(makeScene(twoBlocks)).size)
        // 只认 currentRoomId：working 但没有当前房间的 Bot 不产生任何房间
        assertEquals(0, workingRoomIds(listOf(stubBot("working", null))).size)
        assertEquals(setOf("room-a1"), workingRoomIds(listOf(stubBot("working", "room-a1"))))
        // 不是 working 的 Bot 即使在房间里也不算
        assertEquals(0, workingRoomIds(listOf(stubBot("idle", "room-a1"))).size)
    }

    @Test
    fun townAlertCellIsOneRowAboveTheTopWallOnTheDoorColumn() {
        val scene = makeScene(twoBlocks)
        for (room in layoutOf(scene).rooms) {
            assertEquals(alertCell(room), townAlertCell(room))
            assertEquals(room.door.x, townAlertCell(room).x)
        }
    }

    @Test
    fun buildTownBlocksListsBlocksInFloorOrderAndBuildingsByRoomId() {
        val scene = makeScene(twoBlocks, jsonObj("work" to jsonObj("bots" to jsonObj("bot-a1b" to jsonObj()))))
        val model = buildTownBlocks(scene, setOf("room-b3", "room-a2"), workingRoomIds(scene))
        // 街区顺序 = 分组按 sections 数组顺序，开放工位区恒在最后
        assertEquals(listOf("sec-a", "sec-b", "sec-empty", open), model.blocks.map { it.blockId })
        assertEquals(
            listOf("研发", null, "空分组", scene.model.floors.firstOrNull { it.floorId == open }?.name),
            model.blocks.map { it.name }
        )
        // 没有建筑的分组保留为空列表
        assertEquals(emptyList<TownBuilding>(), model.blocks[2].buildings)
        // 街区内建筑按 roomId 码点升序，与声明顺序无关
        assertEquals(listOf("room-a1", "room-a2", "room-a3"), model.blocks[0].buildings.map { it.roomId })
        assertEquals(listOf("room-b1", "room-b2", "room-b3", "room-b4"), model.blocks[1].buildings.map { it.roomId })
        assertEquals(TownBuilding("room-a1", "sec-a", "后端组", 2, working = true, pending = false), model.blocks[0].buildings[0])
        assertEquals(TownBuilding("room-a2", "sec-a", null, 2, working = false, pending = true), model.blocks[0].buildings[1])
        val b3 = model.blocks[1].buildings[2]
        assertEquals("room-b3", b3.roomId)
        assertEquals("sec-b", b3.floorId)
        assertTrue(b3.pending)
        assertTrue(model.blocks[1].buildings.none { it.working })
        // 广场：开放工位区 id、名称、开放工位 Bot 数与 Agent 数
        assertEquals(
            TownPlaza(open, scene.model.floors.firstOrNull { it.floorId == open }?.name, 0, 0),
            model.plaza
        )
    }

    @Test
    fun buildTownBlocksPutsUngroupedRoomsInTheOpenBlock() {
        val scene = makeScene(
            Team(
                sections = twoBlocks.sections,
                rooms = twoBlocks.rooms + TeamRoom("room-x", "no-such-section", listOf("bot-x1", "bot-x2")),
                open = listOf("bot-open1"),
                agents = listOf("agent-dsh")
            )
        )
        val model = buildTownBlocks(scene)
        val openBlock = model.blocks.firstOrNull { it.blockId == open }
        assertEquals(listOf("room-x"), openBlock?.buildings?.map { it.roomId })
        val building = openBlock?.buildings?.firstOrNull()
        assertEquals(open, building?.floorId)
        assertEquals(2, building?.memberCount)
        assertEquals(TownPlaza(open, scene.model.floors.firstOrNull { it.floorId == open }?.name, 1, 1), model.plaza)
    }

    @Test
    fun buildTownBlocksDefaultsToNoWorkingAndNoPending() {
        val model = buildTownBlocks(makeScene(twoBlocks))
        assertTrue(model.blocks.flatMap { it.buildings }.none { it.working || it.pending })
        assertEquals(7, model.blocks.sumOf { it.buildings.size })
    }

    // 标准双人房（simple-packing 的 session-room-a）：包围盒 (1,0) 7×8、门 (4,7)
    private val facadeRoom = PixelRoomBox(
        roomId = "room-facade",
        x = 1,
        y = 0,
        width = 7,
        height = 8,
        interior = PixelRect(x = 2, y = 1, width = 5, height = 6),
        door = PixelGridPoint(x = 4, y = 7),
        seats = emptyList()
    )

    @Test
    fun groundTileMapsRoadsAndPlazaAndHashesWeedsOnGrass() {
        // 道路与广场不分季节
        assertEquals("town-path", townGroundTile(3, 3, PIXEL_CELL_CORRIDOR, Season.WINTER))
        assertEquals("town-plaza", townGroundTile(3, 3, PIXEL_CELL_OPEN_FLOOR, Season.AUTUMN))
        // 草地按哈希 (x*7+y*13)%7：0 → weeds-a、1 → weeds-b、其余 town-grass；墙、内部与门格随后被建筑外观盖住，也先铺草地
        assertEquals("town-grass-weeds-a", townGroundTile(0, 0, PIXEL_CELL_VOID))
        assertEquals("town-grass-weeds-b", townGroundTile(1, 6, PIXEL_CELL_WALL))
        assertEquals("town-grass", townGroundTile(0, 2, PIXEL_CELL_FLOOR))
        assertEquals("town-grass", townGroundTile(0, 3, PIXEL_CELL_DOOR))
        // 给了季节走季节瓦片
        assertEquals("town-grass-weeds-a", townGroundTile(0, 0, PIXEL_CELL_VOID, Season.SPRING))
        assertEquals("town-grass-winter", townGroundTile(0, 0, PIXEL_CELL_VOID, Season.WINTER))
        assertEquals("town-grass-summer", townGroundTile(0, 1, PIXEL_CELL_VOID, Season.SUMMER))
        assertEquals("town-grass-autumn", townGroundTile(1, 6, PIXEL_CELL_VOID, Season.AUTUMN))
    }

    @Test
    fun roofTileAlternatesByIndexParity() {
        assertEquals("town-roof", townRoofTile(0))
        assertEquals("town-roof-alt", townRoofTile(1))
        assertEquals("town-roof", townRoofTile(6))
        assertEquals("town-roof-alt", townRoofTile(3))
    }

    @Test
    fun buildingTileDrawsFacadeWindowRowAndRoof() {
        val roof = townRoofTile(0)
        // 包围盒之外：null
        assertNull(townBuildingTile(facadeRoom, 0, 0, roof, lit = false))
        assertNull(townBuildingTile(facadeRoom, 4, 8, roof, lit = false))
        assertNull(townBuildingTile(facadeRoom, 8, 3, roof, lit = false))
        // 立面行 y=7：门列 town-door，其余 town-wall
        assertEquals("town-door", townBuildingTile(facadeRoom, 4, 7, roof, lit = false))
        assertEquals("town-wall", townBuildingTile(facadeRoom, 3, 7, roof, lit = false))
        assertEquals("town-wall", townBuildingTile(facadeRoom, 6, 7, roof, lit = true))
        // 窗行 y=6：门列与门列 ±2 的有效列画窗，其余墙；有人工作用亮窗
        assertEquals("town-window-dark", townBuildingTile(facadeRoom, 4, 6, roof, lit = false))
        assertEquals("town-window-lit", townBuildingTile(facadeRoom, 4, 6, roof, lit = true))
        assertEquals("town-window-lit", townBuildingTile(facadeRoom, 6, 6, roof, lit = true))
        assertEquals("town-window-lit", townBuildingTile(facadeRoom, 2, 6, roof, lit = true))
        assertEquals("town-wall", townBuildingTile(facadeRoom, 3, 6, roof, lit = true))
        assertEquals("town-wall", townBuildingTile(facadeRoom, 5, 6, roof, lit = true))
        // 门列 ±2 之外的列是墙；包围盒之外的格不出瓦片
        assertEquals("town-wall", townBuildingTile(facadeRoom, 7, 6, roof, lit = true))
        assertNull(townBuildingTile(facadeRoom, 8, 6, roof, lit = true))
        // 其余格画屋顶
        assertEquals(roof, townBuildingTile(facadeRoom, 4, 0, roof, lit = false))
        assertEquals(roof, townBuildingTile(facadeRoom, 1, 5, roof, lit = false))
        assertEquals("town-roof-alt", townBuildingTile(facadeRoom, 4, 0, townRoofTile(1), lit = false))
    }

    @Test
    fun isIndoorsTellsWhetherACellIsInsideABuildingBox() {
        val scene = makeScene(twoBlocks)
        val layout = layoutOf(scene)
        val room = layout.rooms.first()
        assertTrue(isIndoors(layout, Cell(room.x, room.y)))
        assertTrue(isIndoors(layout, Cell(room.x + room.width - 1, room.y + room.height - 1)))
        assertFalse(isIndoors(layout, Cell(room.x - 1, room.y)))
        assertFalse(isIndoors(layout, Cell(room.x + room.width, room.y)))
        assertFalse(isIndoors(layout, Cell(room.x, room.y - 1)))
        // 广场与道路上是室外
        assertFalse(isIndoors(layout, Cell(layout.openArea.x, layout.openArea.y)))
        val road = layout.corridorRows.first()
        assertFalse(isIndoors(layout, Cell(road.xFrom, road.y)))
    }
}
