package work.keepwriting.core

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import work.keepwriting.core.PixelSceneTestkit.envelopeValue
import work.keepwriting.core.PixelSceneTestkit.fixturePath

/**
 * 村民互动（对齐 Electron src/main/scene/interaction.test.ts 的模块级用例与 golden.test.ts 的举手格断言；
 * 场景级断言在 PixelSceneGoldenTest / PixelSceneBuildTest）。
 */
class PixelInteractionTest {
    private val spec: SceneSpec = PixelSceneTestkit.loadSceneSpec()
    private val rules: InteractionRules = readInteractionRules(spec)

    private fun mutated(ruleId: String, param: String, value: String): InteractionRules =
        readInteractionRules(PixelSceneTestkit.specWithParam("interaction", ruleId, param, value))

    @Test
    fun rulesAreReadFromTheSpec() {
        assertEquals(listOf("up", "right", "down", "left"), rules.directionOrder)
    }

    @Test
    fun unsupportedValuesAreRejectedNamingTheParameter() {
        val cases = listOf(
            Triple("interaction-waiting-raise", "exclude", "interior-only"),
            Triple("interaction-waiting-raise", "assignment", "waiting-bot-id-codepoint-desc"),
            Triple("interaction-facing-priority", "priority", "speaking,displacement,new-delegation,retain-previous"),
            Triple("interaction-delegation-turn", "newWhen", "startedAt-not-equal-previous"),
            Triple("interaction-speaking-turn", "listenerFacing", "away-from-speaker"),
            Triple("interaction-speaking-turn", "sameBuilding", "same-floor"),
            Triple("interaction-delegation-turn", "target", "target-room-center"),
            Triple("interaction-speaking-turn", "directionOrder", "up,up,down,left")
        )
        for ((ruleId, param, value) in cases) {
            val error = assertThrows(SceneSpecError::class.java, { mutated(ruleId, param, value) }, "$ruleId.$param")
            assertTrue(error.message?.contains(param) == true, "$ruleId.$param 应点名参数，实际：${error.message}")
        }
    }

    @Test
    fun directionTowardPrefersTheHorizontalAxisOnTies() {
        assertNull(directionToward(Cell(5, 5), Cell(5, 5)))
        assertEquals("right", directionToward(Cell(5, 5), Cell(9, 5)))
        assertEquals("left", directionToward(Cell(5, 5), Cell(1, 5)))
        assertEquals("down", directionToward(Cell(5, 5), Cell(5, 9)))
        assertEquals("up", directionToward(Cell(5, 5), Cell(5, 1)))
        // 两轴绝对值相等即 x 优先
        assertEquals("right", directionToward(Cell(5, 5), Cell(6, 6)))
        assertEquals("left", directionToward(Cell(5, 5), Cell(4, 6)))
        assertEquals("down", directionToward(Cell(5, 5), Cell(6, 7)))
        // room-3 的门在底墙 (17,12)：从工位 (16,7) 看过去竖直轴绝对值更大
        assertEquals("down", directionToward(Cell(16, 7), Cell(17, 12)))
    }

    @Test
    fun newDelegationMeansAStrictlyGreaterStartedAt() {
        assertNull(delegationStartedAtOf(null))
        assertEquals(7L, delegationStartedAtOf(Delegation("d", "r", "b", "running", 7)))
        assertTrue(hasNewDelegation(200L, 100L))
        assertFalse(hasNewDelegation(200L, 200L))
        assertTrue(hasNewDelegation(50L, null))
        assertFalse(hasNewDelegation(null, 1L))
        assertFalse(hasNewDelegation(0L, null))
        assertTrue(hasNewDelegation(5L, 0L))
    }

    @Test
    fun speakerFacesTheMajorityWithTheDirectionOrderBreakingTies() {
        val speaker = FacingActor("bot-a-speaker", Cell(8, 2), "room-1", speaking = true)
        val listenerB = FacingActor("bot-b-listener", Cell(10, 2), "room-1", speaking = false)
        val listenerC = FacingActor("bot-c-listener", Cell(8, 7), "room-1", speaking = false)
        // 发言者面向其他小人中人数最多的方向（1 比 1 平局按方向表取 right）
        assertEquals("right", speakingFacing(speaker, listOf(listenerB, listenerC), rules.directionOrder))
        // 两名听者面向 botId 码点最小的说话者
        assertEquals("left", speakingFacing(listenerB, listOf(speaker, listenerC), rules.directionOrder))
        assertEquals("up", speakingFacing(listenerC, listOf(speaker, listenerB), rules.directionOrder))
        // 人数多的一方胜出（左 2 票对右、下各 1 票），与方向表无关
        val another = FacingActor("bot-d", Cell(4, 2), "room-1", speaking = false)
        val anotherLeft = FacingActor("bot-e", Cell(5, 1), "room-1", speaking = false)
        assertEquals("left", speakingFacing(speaker, listOf(listenerB, listenerC, another, anotherLeft), listOf("right", "down", "up", "left")))
        // 三方各一票的平局仍按方向表取先者
        assertEquals("right", speakingFacing(speaker, listOf(listenerB, listenerC, another), listOf("right", "down", "up", "left")))
        // 没有目标、与目标同格或方向无定义时为 null，落到下一优先级
        assertNull(speakingFacing(speaker, emptyList(), rules.directionOrder))
        assertNull(speakingFacing(listenerB, listOf(FacingActor("bot-a-speaker", Cell(10, 2), "room-1", true)), rules.directionOrder))
        assertNull(speakingFacing(listenerB, emptyList(), rules.directionOrder))
        // 多个说话者取 botId 码点最小者
        val second = FacingActor("bot-aa", Cell(11, 2), "room-1", speaking = true)
        assertEquals("left", speakingFacing(listenerB, listOf(second, speaker), rules.directionOrder))
        assertEquals("right", speakingFacing(listenerB, listOf(FacingActor("bot-0", Cell(12, 2), "room-1", true), speaker), rules.directionOrder))
    }

    @Test
    fun speakerTieBreakFollowsTheSpecDirectionOrder() {
        val speaker = FacingActor("bot-a-speaker", Cell(8, 2), "room-1", speaking = true)
        val listenerB = FacingActor("bot-b-listener", Cell(10, 2), "room-1", speaking = false)
        val listenerC = FacingActor("bot-c-listener", Cell(8, 7), "room-1", speaking = false)
        val swapped = mutated("interaction-speaking-turn", "directionOrder", "down,up,left,right")
        // 说话者平局改朝下；听者面向说话者与方向表无关
        assertEquals("down", speakingFacing(speaker, listOf(listenerB, listenerC), swapped.directionOrder))
        assertEquals("left", speakingFacing(listenerB, listOf(speaker, listenerC), swapped.directionOrder))
        assertEquals("up", speakingFacing(listenerC, listOf(speaker, listenerB), swapped.directionOrder))
    }

    private fun roomOf(fixtureId: String, roomId: String): PixelRoomBox {
        val model = buildSceneModel(spec, envelopeValue(fixturePath(fixtureId, "state")))
        return layoutTown(
            readLayoutRules(spec),
            "sec-alpha",
            model.floors.map { it.floorId },
            model.rooms,
            model.openFloorId,
            model.openMembers.size + model.agents.size
        ).rooms.first { it.roomId == roomId }
    }

    @Test
    fun raiseCellsAreOrderedTowardTheDoorAndSkipTopRowSeatsAndFurniture() {
        val room = roomOf("actor-interaction", "room-2")
        val cells = raiseCells(room)
        // 三名等你处理的小人各走向不同的举手格：三格互不相同，都不在访客顶行、成员工位与家具格内
        assertEquals(listOf(Cell(9, 16), Cell(7, 16), Cell(11, 16)), cells.take(3))
        assertEquals(3, cells.take(3).toSet().size)
        val furniture = roomFurnitureCells(room).map { "${it.x},${it.y}" }
        assertTrue(furniture.contains("9,15"))
        for (cell in cells) {
            assertTrue(cell.y != room.interior.y, "$cell")
            assertTrue(room.seats.none { it.x == cell.x && it.y == cell.y }, "$cell")
            assertTrue("${cell.x},${cell.y}" !in furniture, "$cell")
        }
        // 按到门格的曼哈顿距离升序、再 y 升序、再 x 升序
        val keys = cells.map { listOf(manhattan(it, room.door), it.y, it.x) }
        assertEquals(keys.sortedWith(compareBy({ it[0] }, { it[1] }, { it[2] })), keys)
    }

    @Test
    fun waitingBotsTakeRaiseCellsInCodepointOrderAndOverflowKeepsTheNormalTarget() {
        val room = roomOf("actor-interaction", "room-2")
        val assigned = assignRaiseCells(listOf("bot-visitor", "bot-waiter-a", "bot-waiter-b"), room)
        assertEquals(Cell(9, 16), assigned["bot-visitor"])
        assertEquals(Cell(7, 16), assigned["bot-waiter-a"])
        assertEquals(Cell(11, 16), assigned["bot-waiter-b"])
        // 候选不足的小人不出现在结果里
        val overflow = assignRaiseCells(List(raiseCells(room).size + 1) { "bot-%02d".format(it) }, room)
        assertEquals(raiseCells(room).size, overflow.size)
        assertFalse(overflow.containsKey("bot-%02d".format(raiseCells(room).size)))
        assertEquals(emptyMap<String, Cell>(), assignRaiseCells(emptyList(), room))
    }

    @Test
    fun roomBoxIncludesTheDoorAndInteriorOnly() {
        val room = roomOf("actor-interaction", "room-3")
        assertTrue(inRoomBox(room, room.door))
        assertTrue(inRoomBox(room, Cell(room.interior.x, room.interior.y)))
        assertFalse(inRoomBox(room, Cell(room.x, room.y)))
        assertFalse(inRoomBox(room, Cell(room.door.x, room.door.y + 1)))
    }

    @Test
    fun finalFacingFollowsDisplacementSpeakingDelegationThenPrevious() {
        val input = FacingInput(
            hasPrevious = true,
            cell = Cell(3, 3),
            previousCell = Cell(3, 3),
            displacementFacing = "left",
            speaking = "right",
            delegation = "down",
            previousFacing = "up",
            defaultFacing = "down"
        )
        // 本 tick 的格与上一场景相同：依次取说话转向、新委派转向、上一场景的 facing
        assertEquals("right", finalFacing(input))
        assertEquals("down", finalFacing(input.copy(speaking = null)))
        assertEquals("up", finalFacing(input.copy(speaking = null, delegation = null)))
        // 本 tick 的格变了：取位移结算给出的朝向
        assertEquals("left", finalFacing(input.copy(cell = Cell(4, 3))))
        assertEquals("left", finalFacing(input.copy(cell = Cell(4, 3), previousCell = null)))
        // 没有上一场景：取默认朝向
        assertEquals("down", finalFacing(input.copy(hasPrevious = false)))
        assertEquals("down", finalFacing(input.copy(hasPrevious = false, cell = null, previousCell = null)))
    }
}
