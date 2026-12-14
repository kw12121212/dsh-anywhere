package work.keepwriting.core

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.File

class PixelSceneLayoutTest {
    private fun repoRoot(): File {
        var dir = File(System.getProperty("user.dir")).absoluteFile
        while (dir.parentFile != null) {
            if (File(dir, "testdata/pixel-office/scene-spec.json").exists()) return dir
            dir = dir.parentFile
        }
        error("无法定位仓库根目录 testdata/pixel-office/scene-spec.json")
    }

    @Test
    fun simplePackingMatchesFrozenGoldenSnapshot() {
        val root = repoRoot()
        val specJson = File(root, "testdata/pixel-office/scene-spec.json").readText()
        val rules = PixelLayoutRules.parse(specJson)

        val layout = PixelFloorPacker.layoutFloor(
            rules = rules,
            floorId = "sec-alpha",
            rooms = listOf(
                PixelRoomInput("session-room-b", listOf("session-bot-3")),
                PixelRoomInput("session-room-a", listOf("session-bot-2", "session-bot-1"))
            ),
            openSeatCount = 0
        )

        // 对齐 testdata/pixel-office/expected/simple-packing.json
        assertEquals(16, layout.width)
        assertEquals(9, layout.height)
        assertEquals(2, layout.rooms.size)

        val roomA = layout.rooms[0]
        assertEquals("session-room-a", roomA.roomId)
        assertEquals(1, roomA.x)
        assertEquals(0, roomA.y)
        assertEquals(7, roomA.width)
        assertEquals(8, roomA.height)
        assertEquals(PixelRect(2, 1, 5, 6), roomA.interior)
        assertEquals(PixelGridPoint(4, 7), roomA.door)
        assertEquals(
            listOf(
                PixelSeat("session-bot-1", 3, 2),
                PixelSeat("session-bot-2", 5, 2)
            ),
            roomA.seats
        )

        val roomB = layout.rooms[1]
        assertEquals("session-room-b", roomB.roomId)
        assertEquals(9, roomB.x)
        assertEquals(0, roomB.y)
        assertEquals(PixelGridPoint(12, 7), roomB.door)
        assertEquals(listOf(PixelSeat("session-bot-3", 11, 2)), roomB.seats)

        // 可走性：外墙不可走，门/内部/走廊可走
        assertFalse(layout.isWalkable(1, 0))
        assertTrue(layout.isWalkable(4, 7))
        assertTrue(layout.isWalkable(3, 2))
        assertTrue(layout.isWalkable(0, 8))
    }

    @Test
    fun statusMapperMapsToFramesJsonIconKeys() {
        assertEquals("icon.waiting", PixelStatusMapper.map(hasPending = true, busy = false).iconKey)
        assertEquals("icon.working", PixelStatusMapper.map(hasPending = false, busy = true).iconKey)
        assertEquals("icon.idle", PixelStatusMapper.map(hasPending = false, busy = false).iconKey)
        assertEquals("icon.error", PixelStatusMapper.map(hasPending = true, busy = true, error = true).iconKey)
        assertEquals("icon.offline", PixelStatusMapper.map(hasPending = false, busy = false, offline = true).iconKey)
    }
}
