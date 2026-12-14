package work.keepwriting.core

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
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

    private fun intOf(v: Json.Value?): Int = (v as Json.Value.NumberValue).raw.toDouble().toInt()
    private fun strOf(v: Json.Value?): String = (v as Json.Value.StringValue).value

    @Test
    fun simplePackingMatchesFrozenGoldenSnapshotFullFields() {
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

        // 直接读入冻结 golden 文件 testdata/pixel-office/expected/simple-packing.json 逐字段全量比对
        val goldenRoot = Json.parse(File(root, "testdata/pixel-office/expected/simple-packing.json").readText()) as Json.Value.Object
        val expected = goldenRoot.members["result"] as Json.Value.Object

        assertEquals(strOf(expected.members["floorId"]), layout.floorId)
        assertEquals(intOf(expected.members["floorWidth"]), layout.width)
        assertEquals(intOf(expected.members["floorHeight"]), layout.height)

        val expCols = (expected.members["corridorColumns"] as Json.Value.Array).items.map { item ->
            val o = item as Json.Value.Object
            PixelCorridorColumn(intOf(o.members["x"]), intOf(o.members["yFrom"]), intOf(o.members["yTo"]))
        }
        assertEquals(expCols, layout.corridorColumns)

        val expRows = (expected.members["corridorRows"] as Json.Value.Array).items.map { item ->
            val o = item as Json.Value.Object
            PixelCorridorRow(intOf(o.members["xFrom"]), intOf(o.members["xTo"]), intOf(o.members["y"]))
        }
        assertEquals(expRows, layout.corridorRows)

        val expRooms = (expected.members["rooms"] as Json.Value.Array).items.map { item ->
            val o = item as Json.Value.Object
            val doorObj = o.members["door"] as Json.Value.Object
            val intObj = o.members["interior"] as Json.Value.Object
            val seats = (o.members["seats"] as Json.Value.Array).items.map { s ->
                val so = s as Json.Value.Object
                PixelSeat(strOf(so.members["botId"]), intOf(so.members["x"]), intOf(so.members["y"]))
            }
            PixelRoomBox(
                roomId = strOf(o.members["roomId"]),
                x = intOf(o.members["x"]),
                y = intOf(o.members["y"]),
                width = intOf(o.members["width"]),
                height = intOf(o.members["height"]),
                interior = PixelRect(intOf(intObj.members["x"]), intOf(intObj.members["y"]), intOf(intObj.members["width"]), intOf(intObj.members["height"])),
                door = PixelGridPoint(intOf(doorObj.members["x"]), intOf(doorObj.members["y"])),
                seats = seats
            )
        }
        assertEquals(expRooms, layout.rooms)

        assertFalse(layout.isWalkable(1, 0))
        assertTrue(layout.isWalkable(4, 7))
        assertTrue(layout.isWalkable(3, 2))
        assertTrue(layout.isWalkable(0, 8))
    }

    @Test
    fun framesJsonCharacterLayoutsResolveToExistingImageKeys() {
        val root = repoRoot()
        val manifest = PixelFramesManifest.parse(File(root, "assets/pixel/generated/frames.json").readText())
        assertEquals(32, manifest.characterFrameWidth)
        assertEquals(48, manifest.characterFrameHeight)
        assertEquals(16, manifest.characterAnchorX)
        assertEquals(47, manifest.characterAnchorY)
        assertTrue(manifest.characterDownSlots.isNotEmpty())

        for (body in listOf("narrow", "wide")) {
            for (hair in listOf("a", "b", "c")) {
                val parts = manifest.resolveCharacterParts(dir = "down", body = body, hair = hair)
                assertTrue(parts.any { it.first == "part.torso.down.$body" }, "必须包含躯干 part.torso.down.$body")
                for ((key, _, _) in parts) {
                    assertNotNull(manifest.frames[key], "frames.json images 必须包含部件 $key")
                }
            }
        }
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
