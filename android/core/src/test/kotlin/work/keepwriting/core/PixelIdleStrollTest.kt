package work.keepwriting.core

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import work.keepwriting.core.PixelSceneTestkit.envelopeValue
import work.keepwriting.core.PixelSceneTestkit.fixturePath

/** 空闲踱步（对齐 Electron src/main/scene/idle-stroll.test.ts 的模块级用例；场景级多 tick 断言在 PixelSceneGoldenTest）。 */
class PixelIdleStrollTest {
    private val spec: SceneSpec = PixelSceneTestkit.loadSceneSpec()
    private val rules: IdleStrollRules = readIdleStrollRules(spec)

    private fun mutated(param: String, value: Any?): IdleStrollRules =
        readIdleStrollRules(PixelSceneTestkit.specWithParam("states", "states-idle-stroll", param, value))

    @Test
    fun rulesAreReadFromTheSpec() {
        assertEquals(IdleStrollRules(40, 1, 3, listOf("up", "right", "down", "left"), 1, 3, 2), rules)
    }

    @Test
    fun unsupportedValuesAreRejected() {
        val cases = listOf(
            Triple("hash", "murmur3", "hash"),
            Triple("hashEncoding", "utf16", "hashEncoding"),
            Triple("hashInput", "segmentIndex:botId", "hashInput"),
            Triple("startParity", "odd", "startParity"),
            Triple("furnitureOrder", "sofa,plant,goal-bar,sticky-wall,seat-desk,whiteboard", "furnitureOrder"),
            Triple("furniturePlacement", "plant@interior.top-left", "furniturePlacement"),
            Triple("furnitureFit", "anywhere", "furnitureFit"),
            Triple("furnitureEffect", "blocking", "furnitureEffect"),
            Triple("maxSteps", 0, "maxSteps"),
            Triple("minSteps", 4, "maxSteps"),
            Triple("directionShift", 32, "directionShift"),
            Triple("stepsShift", -1, "stepsShift"),
            Triple("intervalTicks", 0, "intervalTicks"),
            Triple("openAreaRadius", -1, "openAreaRadius"),
            Triple("directionOrder", "up,up,down,left", "directionOrder")
        )
        for ((param, value, fragment) in cases) {
            val error = assertThrows(SceneSpecError::class.java, { mutated(param, value) }, "$param=$value")
            assertTrue(error.message?.contains(fragment) == true, "$param=$value 应点名 $fragment，实际：${error.message}")
        }
    }

    @Test
    fun planIsDeterministic() {
        val first = strollPlan(rules, "idle-c-left-2", 1)
        assertEquals(first, strollPlan(rules, "idle-c-left-2", 1))
        assertEquals(0, first.segment)
        assertEquals(fnv1a32("idle-c-left-2:0"), first.hash)
        // 段序号 = floor(tick / intervalTicks)
        assertEquals(0, strollPlan(rules, "b", 39).segment)
        assertEquals(1, strollPlan(rules, "b", 40).segment)
    }

    @Test
    fun planMatchesTheFrozenIdleStrollFacts() {
        // 冻结快照 idle-stroll 的 tick 1：走一步的与连走的 moving 为真、朝向取踱步方向；奇数哈希的不起步
        val left = strollPlan(rules, "idle-c-left-2", 1)
        assertTrue(left.walking)
        assertEquals("left", left.direction)
        val up = strollPlan(rules, "idle-f-up-27", 1)
        assertTrue(up.walking)
        assertEquals("up", up.direction)
        assertTrue(up.steps >= 2)
        // 连走的在 tick 2 再走一步、tick 3 起留在原地
        assertTrue(strollPlan(rules, "idle-f-up-27", 2).walking)
        for (tick in listOf(3, 20, 39)) assertFalse(strollPlan(rules, "idle-f-up-27", tick).walking, "$tick")
        // 奇数哈希的不起步；步数 1 首段不走
        assertFalse(strollPlan(rules, "idle-b-stay-0", 1).starts)
        assertFalse(strollPlan(rules, "idle-b-stay-0", 1).walking)
        assertTrue(strollPlan(rules, "idle-a-up-2", 1).starts)
        assertEquals(1, strollPlan(rules, "idle-a-up-2", 1).steps)
        assertFalse(strollPlan(rules, "idle-a-up-2", 1).walking)
        // idle-b-stay-0 在段 0 是奇数，到 tick 40 换了哈希后起步
        assertTrue(strollPlan(rules, "idle-b-stay-0", 40).walking)
    }

    @Test
    fun planIsSensitiveToTheSpecParameters() {
        val ids = (0 until 64).map { "bot-$it" }
        // 方向位段 directionShift 由 1 改 2：起步方向改变
        val shifted = mutated("directionShift", 2)
        assertTrue(ids.any { strollPlan(rules, it, 0).direction != strollPlan(shifted, it, 0).direction })
        // 步数位段 stepsShift 由 3 改 6：步数改变
        val reSteps = mutated("stepsShift", 6)
        assertTrue(ids.any { strollPlan(rules, it, 0).steps != strollPlan(reSteps, it, 0).steps })
        // 段长 intervalTicks 由 40 改 41：tick 80 落在不同的段
        assertEquals(2, strollPlan(rules, "b", 80).segment)
        assertEquals(1, strollPlan(mutated("intervalTicks", 41), "b", 80).segment)
        // 方向表调换：同一个哈希落到另一个方向
        val reordered = mutated("directionOrder", "down,up,left,right")
        assertTrue(ids.any { strollPlan(rules, it, 0).direction != strollPlan(reordered, it, 0).direction })
        // 哈希输入的分隔符改成实现不支持的取值：读规则即抛错
        assertThrows(SceneSpecError::class.java) { mutated("hashInput", "segmentIndex:botId") }
    }

    private fun simplePackingTown(): PixelFloorLayout {
        val model = buildSceneModel(spec, envelopeValue(fixturePath("simple-packing", "state")))
        return layoutTown(readLayoutRules(spec), "sec-alpha", model.floors.map { it.floorId }, model.rooms, model.openFloorId, model.openMembers.size + model.agents.size)
    }

    @Test
    fun furnitureCellsMatchTheRendererPlacer() {
        val layout = simplePackingTown()
        val room = layout.rooms.first { it.roomId == "session-room-a" }
        assertEquals(
            listOf(
                Cell(11, 6), Cell(7, 6), Cell(9, 1), Cell(11, 1),
                Cell(8, 3), Cell(9, 3), Cell(10, 3), Cell(11, 3),
                Cell(7, 1)
            ),
            roomFurnitureCells(room)
        )
        assertEquals(PixelFurniturePlacer.placeRoom(room).map { Cell(it.x, it.y) }, roomFurnitureCells(room))
        assertEquals(PixelFurniturePlacer.placeOpenArea(layout).map { Cell(it.x, it.y) }, openAreaFurnitureCells(layout))
    }

    @Test
    fun strollCellsExcludeTheTopRowSeatsFurnitureAndOutside() {
        val room = simplePackingTown().rooms.first { it.roomId == "session-room-a" }
        assertTrue(isStrollAllowedRoomCell(room, Cell(7, 4)))
        assertTrue(isStrollAllowedRoomCell(room, Cell(11, 5)))
        // 访客位所在的内部顶行
        assertFalse(isStrollAllowedRoomCell(room, Cell(8, 1)))
        // 成员工位与已摆放家具格
        assertFalse(isStrollAllowedRoomCell(room, Cell(8, 2)))
        assertFalse(isStrollAllowedRoomCell(room, Cell(8, 3)))
        assertFalse(isStrollAllowedRoomCell(room, Cell(11, 6)))
        // 外墙、门与小镇范围外
        assertFalse(isStrollAllowedRoomCell(room, Cell(6, 4)))
        assertFalse(isStrollAllowedRoomCell(room, Cell(9, 7)))
        assertFalse(isStrollAllowedRoomCell(room, Cell(-1, -1)))
    }

    @Test
    fun openAreaStrollStaysWithinRadiusOfTheSeatAndOffFurniture() {
        val four = layoutTown(PixelLayoutRules(), "open-floor", listOf("open-floor"), emptyList(), "open-floor", 4)
        val seat = openAreaSeat(four, 0) ?: error("应有座位")
        // 全部开放工位（含自己的）都排除
        assertFalse(isStrollAllowedOpenCell(four, seat, seat, 2))
        assertTrue(isStrollAllowedOpenCell(four, seat, Cell(0, 1), 2))
        assertTrue(isStrollAllowedOpenCell(four, seat, Cell(2, 1), 2))
        // 超出半径
        assertFalse(isStrollAllowedOpenCell(four, seat, Cell(4, 1), 2))
        // 其他开放工位与广场家具格（工位桌 / 显示器）
        assertFalse(isStrollAllowedOpenCell(four, seat, Cell(3, 1), 2))
        assertFalse(isStrollAllowedOpenCell(four, seat, Cell(1, 2), 2))
        assertFalse(isStrollAllowedOpenCell(four, seat, Cell(2, 2), 2))
        // 广场之外与没有工位的 Bot
        assertFalse(isStrollAllowedOpenCell(four, seat, Cell(5, 1), 2))
        assertFalse(isStrollAllowedOpenCell(four, null, seat, 2))
    }
}
