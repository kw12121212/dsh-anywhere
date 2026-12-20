package work.keepwriting.core

import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/**
 * 家具摆放规则（移植 Electron draw-floor 家具层用例的关键样例）：七种家具位置、优先级省略、
 * 门格/越界省略、工位桌与显示器成对全有或全无、开放区成对与越界省略、不改布局。
 */
class PixelFurnitureTest {
    /** 手工构造一间房（异常布局用）：包围盒按内部矩形四周各加一道外墙。 */
    private fun roomBox(interior: PixelRect, door: PixelGridPoint, seats: List<PixelSeat>): PixelRoomBox = PixelRoomBox(
        roomId = "probe-room",
        x = interior.x - 1,
        y = interior.y - 1,
        width = interior.width + 2,
        height = interior.height + 2,
        interior = interior,
        door = door,
        seats = seats
    )

    private fun seat(botId: String, x: Int, y: Int) = PixelSeat(botId = botId, x = x, y = y)

    private fun piece(id: String, x: Int, y: Int) = PixelFurniture(id = id, x = x, y = y, tile = id)

    private fun pair(seatX: Int, seatY: Int) = listOf(
        PixelFurniture(id = "seat-desk", x = seatX, y = seatY + 1, tile = "desk"),
        PixelFurniture(id = "seat-desk", x = seatX + 1, y = seatY + 1, tile = "monitor")
    )

    private fun inRect(x: Int, y: Int, rect: PixelRect): Boolean =
        x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height

    @Test
    fun standardRoomPlacesAllSevenKindsInPriorityOrder() {
        // 标准房间（内部 5×6，两个工位在 (2,2)、(4,2)）：七件全放，顺序即优先级；每个工位正下方一格工位桌、桌右侧一格显示器
        val room = roomBox(PixelRect(1, 1, 5, 6), PixelGridPoint(3, 7), listOf(seat("b1", 2, 2), seat("b2", 4, 2)))
        assertEquals(
            listOf(
                piece("plant", 5, 6),
                piece("sofa", 1, 6),
                piece("goal-bar", 3, 1),
                piece("sticky-wall", 5, 1),
                PixelFurniture("seat-desk", 2, 3, "desk"),
                PixelFurniture("seat-desk", 3, 3, "monitor"),
                PixelFurniture("seat-desk", 4, 3, "desk"),
                PixelFurniture("seat-desk", 5, 3, "monitor"),
                piece("whiteboard", 1, 1)
            ),
            PixelFurniturePlacer.placeRoom(room)
        )
    }

    @Test
    fun twoSeatRowsPutEachDeskRowRightBelowItsOwnSeats() {
        // 两排工位（内部 5×11，行步长 5）：每排的工位桌落在本排座位正下方一行
        val room = roomBox(
            PixelRect(1, 1, 5, 11), PixelGridPoint(3, 12),
            listOf(seat("b1", 2, 2), seat("b2", 4, 2), seat("b3", 2, 7), seat("b4", 4, 7))
        )
        assertEquals(
            listOf(
                listOf(piece("plant", 5, 11), piece("sofa", 1, 11), piece("goal-bar", 3, 1), piece("sticky-wall", 5, 1)),
                pair(2, 2), pair(4, 2), pair(2, 7), pair(4, 7),
                listOf(piece("whiteboard", 1, 1))
            ).flatten(),
            PixelFurniturePlacer.placeRoom(room)
        )
    }

    @Test
    fun narrowRoomsOmitInPriorityOrderAndNeverLandOnDoorOrOutside() {
        // 内部只有 1×1：只有优先级最高的绿植被保留
        assertEquals(
            listOf(piece("plant", 1, 1)),
            PixelFurniturePlacer.placeRoom(roomBox(PixelRect(1, 1, 1, 1), PixelGridPoint(1, 2), listOf(seat("b1", 1, 1))))
        )
        // 内部 2×1、门在内部之外：目标条越界省略，便签墙与白板被占用省略
        assertEquals(
            listOf(piece("plant", 2, 1), piece("sofa", 1, 1)),
            PixelFurniturePlacer.placeRoom(roomBox(PixelRect(1, 1, 2, 1), PixelGridPoint(9, 9), emptyList()))
        )
        // 门格在内部：目标条与便签墙的目标格正好是门格，按规则不落门格而省略
        assertEquals(
            listOf(piece("plant", 3, 3), piece("sofa", 1, 3), piece("whiteboard", 1, 1)),
            PixelFurniturePlacer.placeRoom(roomBox(PixelRect(1, 1, 3, 3), PixelGridPoint(3, 1), emptyList()))
        )
    }

    @Test
    fun deskAndMonitorAreAllOrNothing() {
        // 拥挤房间（内部 5×6）：b1 的一对两格都可用而落定；b2 的显示器越出内部右边界，整对省略（它的工位桌格空着也不占）；
        // b3 的显示器格已被 b1 的工位桌占用，整对省略
        val crowded = roomBox(
            PixelRect(1, 1, 5, 6), PixelGridPoint(3, 7),
            listOf(seat("b1", 3, 2), seat("b2", 5, 2), seat("b3", 2, 2))
        )
        assertEquals(pair(3, 2), PixelFurniturePlacer.placeRoom(crowded).filter { it.id == "seat-desk" })
        // 工位桌格正好是门格：这一对整对省略，目标条仍画在门同列的内部顶行
        val doorOnDesk = roomBox(PixelRect(1, 1, 5, 6), PixelGridPoint(2, 3), listOf(seat("b1", 2, 2), seat("b2", 4, 2)))
        assertEquals(
            listOf(piece("plant", 5, 6), piece("sofa", 1, 6), piece("goal-bar", 2, 1), piece("sticky-wall", 5, 1)) +
                pair(4, 2) + piece("whiteboard", 1, 1),
            PixelFurniturePlacer.placeRoom(doorOnDesk)
        )
        // 显示器格被更高优先级的绿植占用（内部 5×3，绿植在右下）：整对省略
        val plantOnMonitor = roomBox(PixelRect(1, 1, 5, 3), PixelGridPoint(3, 4), listOf(seat("b1", 2, 2), seat("b2", 4, 2)))
        assertEquals(
            listOf(piece("plant", 5, 3), piece("sofa", 1, 3), piece("goal-bar", 3, 1), piece("sticky-wall", 5, 1)) +
                pair(2, 2) + piece("whiteboard", 1, 1),
            PixelFurniturePlacer.placeRoom(plantOnMonitor)
        )
        // 工位格不在内部：这一对整对省略
        assertEquals(
            listOf("plant", "sofa", "goal-bar", "sticky-wall", "whiteboard"),
            PixelFurniturePlacer.placeRoom(
                roomBox(PixelRect(1, 1, 5, 6), PixelGridPoint(3, 7), listOf(seat("out", 20, 2)))
            ).map { it.id }
        )
    }

    @Test
    fun placedFurnitureStaysInsideInteriorOffTheDoorAndOnePerCell() {
        val rooms = listOf(
            roomBox(PixelRect(1, 1, 5, 6), PixelGridPoint(3, 7), listOf(seat("b1", 2, 2), seat("b2", 4, 2))),
            roomBox(PixelRect(1, 1, 5, 11), PixelGridPoint(3, 12), listOf(seat("b1", 2, 2), seat("b2", 4, 2), seat("b3", 2, 7), seat("b4", 4, 7))),
            roomBox(PixelRect(1, 1, 5, 6), PixelGridPoint(3, 7), listOf(seat("b1", 3, 2), seat("b2", 5, 2), seat("b3", 2, 2)))
        )
        for (room in rooms) {
            val used = HashSet<Pair<Int, Int>>()
            for (item in PixelFurniturePlacer.placeRoom(room)) {
                assertTrue(inRect(item.x, item.y, room.interior), "${item.id} 应在房间内部: (${item.x},${item.y})")
                assertFalse(item.x == room.door.x && item.y == room.door.y, "${item.id} 不应落在门格")
                assertTrue(used.add(item.x to item.y), "格 (${item.x},${item.y}) 只落一件家具")
            }
        }
    }

    @Test
    fun townRoomsGetFurnitureRelativeToTheirOwnInteriorAndDoor() {
        // 【适配理由：布局改为小镇地图】两间房改由核心小镇布局落位：北侧建筑 (6,0)、南侧建筑 (6,9)，门朝向中间的街道行。
        val spec = PixelSceneTestkit.loadSceneSpec()
        val model = buildSceneModel(
            spec,
            PixelSceneTestkit.envelopeValue(PixelSceneTestkit.fixturePath("simple-packing", "state"))
        )
        val layout = layoutTown(
            readLayoutRules(spec),
            "sec-alpha",
            model.floors.map { it.floorId },
            model.rooms,
            model.openFloorId,
            model.openMembers.size + model.agents.size
        )
        assertEquals(listOf("session-room-a", "session-room-b"), layout.rooms.map { it.roomId })
        val roomA = layout.rooms[0]
        assertEquals(PixelRect(7, 1, 5, 6), roomA.interior)
        assertEquals(PixelGridPoint(9, 7), roomA.door)
        assertEquals(
            listOf(
                listOf(piece("plant", 11, 6), piece("sofa", 7, 6), piece("goal-bar", 9, 1), piece("sticky-wall", 11, 1)),
                pair(8, 2), pair(10, 2),
                listOf(piece("whiteboard", 7, 1))
            ).flatten(),
            PixelFurniturePlacer.placeRoom(roomA)
        )
        val roomB = layout.rooms[1]
        assertEquals(
            listOf(
                listOf(piece("plant", 11, 15), piece("sofa", 7, 15), piece("goal-bar", 9, 10), piece("sticky-wall", 11, 10)),
                pair(8, 11),
                listOf(piece("whiteboard", 7, 10))
            ).flatten(),
            PixelFurniturePlacer.placeRoom(roomB)
        )
        // 广场没有座位：开放区家具为空
        assertEquals(emptyList<PixelFurniture>(), PixelFurniturePlacer.placeOpenArea(layout))
    }

    @Test
    fun openAreaGetsDeskMonitorPairsOnlyAndSkipsTheWholePairWhenClipped() {
        // 【适配理由：布局改为小镇地图】只有广场的小镇（没有街区）由 layoutTown 发射，四个座位仍是 (1,1)、(3,1)、(1,6)、(3,6)。
        val layout = layoutTown(PixelLayoutRules(), "open-floor", listOf("open-floor"), emptyList(), "open-floor", 4)
        val area = layout.openArea
        val cellsBefore = layout.cells.copyOf()
        val seats = (0 until layout.openSeatCount).mapNotNull { layout.openAreaSeat(it) }
        assertEquals(
            listOf(PixelGridPoint(1, 1), PixelGridPoint(3, 1), PixelGridPoint(1, 6), PixelGridPoint(3, 6)),
            seats
        )
        val placed = PixelFurniturePlacer.placeOpenArea(layout)
        assertEquals(seats.flatMap { pair(it.x, it.y) }.map { it.copy(id = "open-seat-desk") }, placed)
        for (item in placed) {
            assertEquals("open-seat-desk", item.id)
            assertTrue(inRect(item.x, item.y, area), "(${item.x},${item.y}) 应在开放区内")
            assertTrue(item.tile == "desk" || item.tile == "monitor", "开放区不画房间专属家具: ${item.tile}")
        }
        // 显示器越出开放区右边界：这一对整对跳过，工位桌也不画
        val clipped = PixelFloorLayout(
            rules = layout.rules,
            floorId = layout.floorId,
            width = layout.width,
            height = layout.height,
            rooms = layout.rooms,
            corridorColumns = layout.corridorColumns,
            corridorRows = layout.corridorRows,
            openArea = PixelRect(area.x, area.y, 2, area.height),
            openSeatCount = 1,
            cells = layout.cells
        )
        assertEquals(emptyList<PixelFurniture>(), PixelFurniturePlacer.placeOpenArea(clipped))
        // 只读布局：摆放前后格子种类不变
        assertArrayEquals(cellsBefore, layout.cells)
    }
}
