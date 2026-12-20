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
        // 【适配理由：寻路改为小镇规格】不再手写可走格与 23 点期望：用同一套 readPathfindingRules + layoutTown 生成小镇布局，
        // 从冻结快照读起点、终点与路径，断言 12 点（(8,11)→(8,2)，11 步）逐点一致。
        val spec = PixelSceneTestkit.loadSceneSpec()
        val result = PixelSceneTestkit.loadExpected("shortest-path").result as Json.Value.Object
        fun cellOf(value: Json.Value?): PixelGridPoint {
            val obj = value as Json.Value.Object
            return PixelGridPoint(
                ((obj.members["x"] as Json.Value.NumberValue).raw).toInt(),
                ((obj.members["y"] as Json.Value.NumberValue).raw).toInt()
            )
        }
        val model = buildSceneModel(spec, PixelSceneTestkit.envelopeValue(PixelSceneTestkit.fixturePath("simple-packing", "state")))
        val layout = layoutTown(
            readLayoutRules(spec),
            "sec-alpha",
            model.floors.map { it.floorId },
            model.rooms,
            model.openFloorId,
            model.openMembers.size + model.agents.size
        )
        val actual = findPath(readPathfindingRules(spec), layout, cellOf(result.members["start"]), cellOf(result.members["goal"]))
        assertNotNull(actual)
        assertEquals(12, actual.size)
        PixelSceneTestkit.assertNormalizedEquals(
            result.members["path"],
            Json.Value.Array(actual.map { PixelSceneTestkit.jsonObj("x" to it.x, "y" to it.y) })
        )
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
    fun twoLevelNavigationBackStepsFromRoomToOverviewThenClassic() {
        val room = PixelNavLevel.Room("sec-alpha", "room-a")
        // 建筑内部直接回小镇全景：没有独立的楼层层级（街区不是导航层级）
        val overview = PixelNavReducer.back(room)
        assertEquals(PixelNavLevel.Overview, overview)
        val classic = PixelNavReducer.back(overview)
        assertEquals(PixelNavLevel.Classic, classic)
        assertEquals(PixelNavLevel.Classic, PixelNavReducer.back(classic))
        // 没有楼层层级：从任何一级返回都只会落到小镇全景或经典界面，不会落回某个楼层
        for (level in listOf<PixelNavLevel>(PixelNavLevel.Classic, PixelNavLevel.Overview, room)) {
            val next = PixelNavReducer.back(level)
            assertTrue(next == PixelNavLevel.Classic || next == PixelNavLevel.Overview, "back($level) 落到了 $next")
        }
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
