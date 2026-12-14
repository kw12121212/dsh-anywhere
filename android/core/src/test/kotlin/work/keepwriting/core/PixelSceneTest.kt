package work.keepwriting.core

import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

class PixelSceneTest {
    private fun repoRoot(): File {
        var dir = File(System.getProperty("user.dir")).canonicalFile
        while (dir.parentFile != null && !File(dir, "testdata/pixel-office/expected/shortest-path.json").exists()) {
            dir = dir.parentFile
        }
        return dir
    }

    @Test
    fun astarMatchesFrozenShortestPathGolden() {
        val root = repoRoot()
        val json = File(root, "testdata/pixel-office/expected/shortest-path.json").readText()
        // 解析冻结快照中的 22 步路径
        val pointRegex = Regex("""\{\s*"x":\s*(\d+),\s*"y":\s*(\d+)\s*\}""")
        val pathSection = json.substringAfter("\"path\": [").substringBefore("]")
        val expected = pointRegex.findAll(pathSection).map {
            PixelGridPoint(it.groupValues[1].toInt(), it.groupValues[2].toInt())
        }.toList()
        assertEquals(23, expected.size)

        // simple-packing 两间房布局：
        // room-a: x=1..7, y=1..7, 门=(4,7); room-b: x=9..15, y=1..7, 门=(12,7); 走廊 y=8
        val walkable = { x: Int, y: Int ->
            val inRoomA = x in 2..6 && y in 2..6
            val inRoomB = x in 10..14 && y in 2..6
            val doorA = x == 4 && y == 7
            val doorB = x == 12 && y == 7
            val corridor = y == 8 && x in 1..15
            inRoomA || inRoomB || doorA || doorB || corridor
        }

        val actual = PixelPathfinder.findPath(
            width = 17,
            height = 10,
            start = PixelGridPoint(11, 2),
            goal = PixelGridPoint(3, 2),
            isWalkable = walkable
        )
        assertNotNull(actual)
        assertEquals(expected, actual)
    }

    @Test
    fun atlasBinReadsRawIndicesWithoutImageIo() {
        val root = repoRoot()
        val binFile = File(root, "assets/pixel/generated/atlas.bin")
        assertTrue(binFile.exists(), "atlas.bin 必须存在")
        val bytes = binFile.readBytes()
        assertTrue(bytes.isNotEmpty())
        val idx = PixelAtlasBin.pixelIndexAt(bytes, 16, 16, 0, 0)
        assertTrue(idx in 0..255)
    }

    @Test
    fun threeLevelNavigationBackStepsToClassic() {
        val room = PixelNavLevel.Room("sec-alpha", "room-a")
        val floor = PixelNavReducer.back(room)
        assertEquals(PixelNavLevel.Floor("sec-alpha"), floor)
        val overview = PixelNavReducer.back(floor)
        assertEquals(PixelNavLevel.Overview, overview)
        val classic = PixelNavReducer.back(overview)
        assertEquals(PixelNavLevel.Classic, classic)
        assertEquals(PixelNavLevel.Classic, PixelNavReducer.back(classic))
        assertTrue(PixelSceneTokens.MIN_TOUCH_TARGET_DP >= 48)
    }

    @Test
    fun shellSwitcherTogglesModeWithoutCallingConnectionStartOrStop() {
        var starts = 0
        var stops = 0
        val fakeConn = object : PixelSwitchableConnection {
            override fun start() { starts++ }
            override fun stop() { stops++ }
        }
        val switcher = PixelShellSwitcher(fakeConn, initialPixelEnabled = false)
        assertEquals(PixelShellMode.CLASSIC, switcher.mode)
        assertEquals(PixelShellMode.PIXEL, switcher.setPixelOfficeEnabled(true))
        assertEquals(PixelShellMode.CLASSIC, switcher.setPixelOfficeEnabled(false))
        assertEquals(PixelShellMode.PIXEL, switcher.setPixelOfficeEnabled(true))
        assertEquals(0, starts)
        assertEquals(0, stops)
    }

    @Test
    fun framesManifestParsesRealGeneratedFramesJson() {
        val root = repoRoot()
        val json = File(root, "assets/pixel/generated/frames.json").readText()
        val manifest = PixelFramesManifest.parse(json)
        assertTrue(manifest.width > 0 && manifest.height > 0)
        assertTrue(manifest.paletteArgb.size > 1)
    }
}
