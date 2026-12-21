package work.keepwriting.core

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import work.keepwriting.core.PixelSceneTestkit.assertNormalizedEquals
import work.keepwriting.core.PixelSceneTestkit.assertNormalizedNotEquals
import work.keepwriting.core.PixelSceneTestkit.envelopeValue
import work.keepwriting.core.PixelSceneTestkit.fixturePath
import work.keepwriting.core.PixelSceneTestkit.json
import work.keepwriting.core.PixelSceneTestkit.jsonObj

/**
 * 网格 A 星寻路（对齐 Electron src/main/scene/pathfinding.test.ts）：
 * testdata/pixel-office/expected/shortest-path.json 是冻结快照。
 */
class PixelPathfindingTest {
    private val spec: SceneSpec = PixelSceneTestkit.loadSceneSpec()
    private val layoutRules: PixelLayoutRules = readLayoutRules(spec)
    private val rules: PathfindingRules = readPathfindingRules(spec)

    /** 由夹具 state 建模后发射小镇布局（与 buildScene 取布局同一条路：buildSceneModel + layoutTown）。 */
    private fun townOf(state: Json.Value?, specOverride: SceneSpec = spec, floorId: String = "sec-alpha"): PixelFloorLayout {
        val model = buildSceneModel(specOverride, state)
        return layoutTown(
            readLayoutRules(specOverride),
            floorId,
            model.floors.map { it.floorId },
            model.rooms,
            model.openFloorId,
            model.openMembers.size + model.agents.size
        )
    }

    private val simpleLayout: PixelFloorLayout = townOf(envelopeValue(fixturePath("simple-packing", "state")))

    private fun intOf(value: Json.Value?): Int = ((value as Json.Value.NumberValue).raw).toInt()

    private fun cellOf(value: Json.Value?): Cell {
        val obj = value as Json.Value.Object
        return Cell(intOf(obj.members["x"]), intOf(obj.members["y"]))
    }

    private fun encodePath(path: List<Cell>): Json.Value.Array =
        Json.Value.Array(path.map { jsonObj("x" to it.x, "y" to it.y) })

    @Test
    fun shortestPathMatchesFrozenSnapshot() {
        val result = PixelSceneTestkit.loadExpected("shortest-path").result as Json.Value.Object
        val start = cellOf(result.members["start"])
        val goal = cellOf(result.members["goal"])
        assertEquals(simpleLayout.floorId, (result.members["floorId"] as Json.Value.StringValue).value)
        val path = findPath(rules, simpleLayout, start, goal)
            ?: error("simple-packing 两栋建筑工位之间应可达")
        assertNormalizedEquals(result.members["path"], encodePath(path))
        assertEquals(intOf(result.members["pathLength"]), path.size - 1)
    }

    @Test
    fun pathBetweenTwoBuildingsPassesBothDoorsAndTheMainRoad() {
        // session-room-b 是南侧建筑（工位 (8,11)），session-room-a 是北侧建筑（工位 (8,2)），两扇门是 (9,9) 与 (9,7)，中间隔着主路行 y 等于 8。
        val start = Cell(8, 11)
        val goal = Cell(8, 2)
        val path = findPath(rules, simpleLayout, start, goal)
            ?: error("应有路径")
        assertEquals(11, path.size - 1)
        assertEquals(start, path[0])
        assertEquals(goal, path[path.size - 1])
        val keys = path.map { "${it.x},${it.y}" }
        assertTrue(keys.indexOf("9,9") > -1)
        assertTrue(keys.indexOf("9,9") < keys.indexOf("9,8"))
        assertTrue(keys.indexOf("9,8") < keys.indexOf("9,7"))
        for (index in 1 until path.size) assertEquals(1, manhattan(path[index - 1], path[index]))
        for (cell in path) assertTrue(isWalkable(simpleLayout, cell.x, cell.y), "${cell.x},${cell.y}")
    }

    @Test
    fun crossBlockTravelStaysOnTheSameTownMap() {
        val twoSections = jsonObj(
            "sections" to listOf(jsonObj("id" to "sec-a", "name" to "A"), jsonObj("id" to "sec-b", "name" to "B")),
            "rooms" to listOf(
                jsonObj("id" to "room-1", "name" to "R1", "sectionId" to "sec-a", "members" to listOf("bot-a")),
                jsonObj("id" to "room-2", "name" to "R2", "sectionId" to "sec-b", "members" to listOf("bot-b"))
            ),
            "bots" to listOf(jsonObj("id" to "bot-a", "name" to "A"), jsonObj("id" to "bot-b", "name" to "B"), jsonObj("id" to "bot-x", "name" to "X"))
        )
        val town = townOf(twoSections, floorId = "sec-a")
        assertEquals(21, town.width)
        val path = findPath(rules, town, Cell(1, 7), Cell(17, 7))
            ?: error("跨街区应可达")
        assertEquals(18, path.size - 1)
        for (index in 1 until path.size) assertEquals(1, manhattan(path[index - 1], path[index]))
        for (cell in path) assertTrue(isWalkable(town, cell.x, cell.y), "${cell.x},${cell.y}")
    }

    @Test
    fun startEqualToGoalReturnsOnlyTheStart() {
        assertEquals(listOf(Cell(8, 2)), findPath(rules, simpleLayout, Cell(8, 2), Cell(8, 2)))
    }

    @Test
    fun unwalkableStartOrGoalReturnsNullWithoutThrowing() {
        assertNull(findPath(rules, simpleLayout, Cell(6, 0), Cell(8, 2)))
        assertNull(findPath(rules, simpleLayout, Cell(8, 2), Cell(6, 0)))
        assertNull(findPath(rules, simpleLayout, Cell(8, 2), Cell(99, 99)))
    }

    @Test
    fun directionBetweenRecognisesTheFourNeighbours() {
        assertEquals("up", directionBetween(Cell(5, 5), Cell(5, 4)))
        assertEquals("right", directionBetween(Cell(5, 5), Cell(6, 5)))
        assertEquals("down", directionBetween(Cell(5, 5), Cell(5, 6)))
        assertEquals("left", directionBetween(Cell(5, 5), Cell(4, 5)))
        assertNull(directionBetween(Cell(5, 5), Cell(5, 5)))
        assertNull(directionBetween(Cell(5, 5), Cell(6, 6)))
    }

    @Test
    fun unsupportedEnumValuesThrowInsteadOfSilentlyFallingBack() {
        fun mutated(id: String, param: String, value: String) =
            readPathfindingRules(PixelSceneTestkit.specWithParam("pathfinding", id, param, value))
        assertThrows(SceneSpecError::class.java) { mutated("pathfinding-tie-break", "tieBreak", "f,insertion") }
        // 跨街区规则不再是入口瞬移：teleport、movement、floorSwitch 任一改回别的取值都抛错
        for ((id, param, value) in listOf(
            Triple("pathfinding-cross-block", "teleport", "entrance"),
            Triple("pathfinding-cross-block", "movement", "floor-switch"),
            Triple("pathfinding-cross-block", "floorSwitch", "on-arrival")
        )) {
            val error = assertThrows(SceneSpecError::class.java, { mutated(id, param, value) }, "$id.$param")
            assertTrue(error.message?.contains("pathfinding-cross-block") == true, error.message)
        }
        // 邻接顺序里混进不支持的方向同样抛错并点名
        val badOrder = assertThrows(SceneSpecError::class.java) {
            mutated("pathfinding-neighbor-order", "neighborOrder", "up,down,sideways")
        }
        assertTrue(badOrder.message?.contains("sideways") == true, badOrder.message)
        assertEquals(PathfindingRules(stepCost = 1, neighborOrder = listOf("up", "right", "down", "left"), firstInsertion = 0), rules)
    }

    @Test
    fun resultIsSensitiveToTheLayoutAndToTheNeighbourOrder() {
        val start = Cell(8, 11)
        val goal = Cell(8, 2)
        val frozen = findPath(rules, simpleLayout, start, goal)
            ?: error("应有路径")
        // 把冻结路径上的一格（8,10）砌成外墙：路径不再等于冻结结果；换一条路仍然可走或不可达。
        val walledCells = simpleLayout.cells.copyOf()
        walledCells[10 * simpleLayout.width + 8] = PIXEL_CELL_WALL
        val walled = PixelFloorLayout(
            rules = simpleLayout.rules,
            floorId = simpleLayout.floorId,
            width = simpleLayout.width,
            height = simpleLayout.height,
            rooms = simpleLayout.rooms,
            corridorColumns = simpleLayout.corridorColumns,
            corridorRows = simpleLayout.corridorRows,
            openArea = simpleLayout.openArea,
            openSeatCount = simpleLayout.openSeatCount,
            cells = walledCells
        )
        val detour = findPath(rules, walled, start, goal)
        assertTrue(detour != frozen, "砌掉一格后路径应改变")
        if (detour != null) {
            assertTrue(detour.all { isWalkable(walled, it.x, it.y) })
            assertTrue(Cell(8, 10) !in detour)
        }
        // 邻接顺序由上右下左改成下左上右：同一组输入的路径随规格改变。
        val reordered = findPath(
            readPathfindingRules(PixelSceneTestkit.specWithParam("pathfinding", "pathfinding-neighbor-order", "neighborOrder", "down,left,up,right")),
            simpleLayout,
            start,
            goal
        )
            ?: error("换邻接顺序后仍应可达")
        assertEquals(frozen.size, reordered.size)
        assertNormalizedNotEquals(json(encodePath(frozen)), json(encodePath(reordered)), "邻接顺序改变")
    }
}
