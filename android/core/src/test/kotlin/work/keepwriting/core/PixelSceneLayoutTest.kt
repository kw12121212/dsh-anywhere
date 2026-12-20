package work.keepwriting.core

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import work.keepwriting.core.PixelSceneTestkit.assertNormalizedEquals
import work.keepwriting.core.PixelSceneTestkit.assertNormalizedNotEquals
import work.keepwriting.core.PixelSceneTestkit.envelopeValue
import work.keepwriting.core.PixelSceneTestkit.fixturePath
import work.keepwriting.core.PixelSceneTestkit.json
import work.keepwriting.core.PixelSceneTestkit.toJsonAny

/**
 * 小镇布局（对齐 Electron src/main/scene/layout.test.ts 与 golden.test.ts 的小镇布局段）：
 * testdata/pixel-office/expected/simple-packing.json 是冻结快照，实现与快照冲突时改实现、不改快照。
 */
class PixelSceneLayoutTest {
    private val spec: SceneSpec = PixelSceneTestkit.loadSceneSpec()
    private val rules: PixelLayoutRules = readLayoutRules(spec)
    private val openFloorId: String = spec.string("model", "model-floors-from-sections", "openFloorId")

    private fun room(roomId: String, floorId: String, members: List<String>) =
        SceneRoom(roomId = roomId, floorId = floorId, name = null, members = members, idlePaused = false)

    private fun modelOf(fixtureId: String): SceneModel =
        buildSceneModel(spec, envelopeValue(fixturePath(fixtureId, "state")))

    private fun townOf(model: SceneModel, floorId: String = openFloorId): PixelFloorLayout =
        layoutTown(rules, floorId, model.floors.map { it.floorId }, model.rooms, openFloorId, model.openMembers.size + model.agents.size)

    private fun mutated(id: String, param: String, value: Any?): SceneSpec =
        PixelSceneTestkit.specWithParam("layout", id, param, value)

    /** 从广场左上角出发可达的可走格数。 */
    private fun reachable(layout: PixelFloorLayout): Int {
        val start = Cell(layout.openArea.x, layout.openArea.y)
        val seen = HashSet<Int>().apply { add(start.y * layout.width + start.x) }
        val queue = ArrayDeque<Cell>().apply { add(start) }
        while (queue.isNotEmpty()) {
            val current = queue.removeFirst()
            for ((dx, dy) in listOf(0 to -1, 1 to 0, 0 to 1, -1 to 0)) {
                val next = Cell(current.x + dx, current.y + dy)
                val key = next.y * layout.width + next.x
                if (key in seen || !isWalkable(layout, next.x, next.y)) continue
                seen.add(key)
                queue.add(next)
            }
        }
        return seen.size
    }

    private fun walkableCount(layout: PixelFloorLayout): Int {
        var count = 0
        for (y in 0 until layout.height) for (x in 0 until layout.width) if (isWalkable(layout, x, y)) count++
        return count
    }

    @Test
    fun simplePackingMatchesFrozenGoldenSnapshotFullFields() {
        // 从 fixtures-manifest 的 rule-simple-packing 夹具取 state（value 信封），经模型 + 小镇布局编码后与冻结快照逐项比对。
        val entry = PixelSceneTestkit.manifestEntry("rule-simple-packing")
        val expected = PixelSceneTestkit.loadExpected("simple-packing")
        val model = buildSceneModel(spec, PixelSceneTestkit.envelopeValue(entry.files.getValue("state")))
        val layout = layoutTown(
            rules,
            "sec-alpha",
            model.floors.map { it.floorId },
            model.rooms,
            model.openFloorId,
            model.openMembers.size + model.agents.size
        )
        assertNormalizedEquals(expected.result, encodeLayout(layout))
    }

    @Test
    fun simplePackingComparisonIsSensitiveToAMovedDoorOrSeat() {
        val expected = PixelSceneTestkit.loadExpected("simple-packing")
        val encoded = encodeLayout(townOf(modelOf("simple-packing"), "sec-alpha"))
        @Suppress("UNCHECKED_CAST")
        val changed = toJsonAny(expected.result) as MutableMap<String, Any?>
        @Suppress("UNCHECKED_CAST")
        ((changed["rooms"] as List<MutableMap<String, Any?>>)[0]["door"] as MutableMap<String, Any?>)["x"] = json(10)
        assertNormalizedNotEquals(json(changed), encoded, "挪动一扇门")
        @Suppress("UNCHECKED_CAST")
        val seatMoved = toJsonAny(expected.result) as MutableMap<String, Any?>
        @Suppress("UNCHECKED_CAST")
        val seats = (seatMoved["rooms"] as List<MutableMap<String, Any?>>)[1]["seats"] as MutableList<MutableMap<String, Any?>>
        seats[0]["x"] = json(9)
        assertNormalizedNotEquals(json(seatMoved), encoded, "挪动一个工位")
    }

    @Test
    fun outputCoordinatesAreAllIntegers() {
        val encoded = encodeLayout(townOf(modelOf("simple-packing"), "sec-alpha"))
        fun assertInts(vararg values: Json.Value?) {
            for (value in values) {
                val raw = (value as Json.Value.NumberValue).raw
                assertEquals(raw.toLong().toString(), raw, "坐标应写成整数：$raw")
            }
        }
        assertInts(encoded.members["floorWidth"], encoded.members["floorHeight"])
        for (room in (encoded.members["rooms"] as Json.Value.Array).items) {
            val r = room as Json.Value.Object
            assertInts(r.members["x"], r.members["y"], (r.members["door"] as Json.Value.Object).members["x"], (r.members["door"] as Json.Value.Object).members["y"])
        }
    }

    @Test
    fun simplePackingCoversRulesExistInTheLayoutPartition() {
        val expected = PixelSceneTestkit.loadExpected("simple-packing")
        val registered = spec.partitions["layout"].orEmpty().map { it.id }.toSet()
        for (ruleId in expected.coversRules) assert(registered.contains(ruleId)) { "规格 layout 分区缺少规则 $ruleId" }
    }

    @Test
    fun streetGapAndGapWidthAreReadFromTheSpec() {
        // streetGapRows 由 1 改 0：第二条街道上移一行；gapWidth 由 1 改 2：同侧下一栋右移一格。
        val model = modelOf("over-12-rooms")
        fun boxes(specOverride: SceneSpec): List<Pair<String, Pair<Int, Int>>> =
            layoutTown(
                readLayoutRules(specOverride),
                openFloorId,
                model.floors.map { it.floorId },
                model.rooms,
                openFloorId,
                0
            ).rooms.map { it.roomId to (it.x to it.y) }
        val frozen = encodeLayout(layoutTown(rules, openFloorId, model.floors.map { it.floorId }, model.rooms, openFloorId, 0))
        val noGap = encodeLayout(
            layoutTown(readLayoutRules(mutated("layout-block-streets", "streetGapRows", 0)), openFloorId, model.floors.map { it.floorId }, model.rooms, openFloorId, 0)
        )
        assertNormalizedNotEquals(frozen, noGap, "streetGapRows=0")
        assertEquals("session-room-13" to (6 to 18), boxes(spec).first { it.first == "session-room-13" })
        assertEquals("session-room-13" to (6 to 17), boxes(mutated("layout-block-streets", "streetGapRows", 0)).first { it.first == "session-room-13" })
        assertEquals("session-room-03" to (14 to 0), boxes(spec).first { it.first == "session-room-03" })
        assertEquals("session-room-03" to (15 to 0), boxes(mutated("layout-block-street", "gapWidth", 2)).first { it.first == "session-room-03" })
    }

    @Test
    fun unsupportedDoorWallThrowsInsteadOfKeepingTheOldFacing() {
        val error = assertThrows(SceneSpecError::class.java) { readLayoutRules(mutated("layout-door", "wall", "bottom-only")) }
        assertTrue(error.message?.contains("layout-door") == true, error.message)
    }

    @Test
    fun roomSizeFollowsMemberCount() {
        val one = measure(rules, 1)
        assertEquals(listOf(1, 5, 6, 7, 8), listOf(one.seatRows, one.interiorWidth, one.interiorHeight, one.boxWidth, one.boxHeight))
        assertEquals(PixelRoomSize(0, 1, 5, 6, 7, 8), measure(rules, 0))
        assertEquals(1, measure(rules, 2).seatRows)
        val five = measure(rules, 5)
        assertEquals(listOf(5, 3, 5, 16, 7, 18), listOf(five.memberCount, five.seatRows, five.interiorWidth, five.interiorHeight, five.boxWidth, five.boxHeight))
    }

    @Test
    fun plazaMainRoadAndFirstBlock() {
        val layout = townOf(modelOf("simple-packing"), "sec-alpha")
        assertEquals(0, layout.openSeatCount)
        assertEquals(PixelRect(0, 6, 5, 6), layout.openArea)
        // 主路行等于广场顶边加 floor((ih − 1) / 2)：归一化后是第 8 行，广场占 6 到 11 行
        assertEquals(8, layout.openArea.y + (layout.openArea.height - 1) / 2)
        assertEquals(listOf(PixelCorridorRow(5, 12, 8)), layout.corridorRows)
        assertEquals(listOf(PixelCorridorColumn(5, 8, 8)), layout.corridorColumns)
        assertEquals(13 to 17, layout.width to layout.height)
    }

    @Test
    fun northBuildingFacesTheStreetFromAboveAndSouthFromBelow() {
        val layout = townOf(modelOf("simple-packing"), "sec-alpha")
        val north = layout.rooms[0]
        val south = layout.rooms[1]
        assertEquals(PixelRoomBox("session-room-a", 6, 0, 7, 8, PixelRect(7, 1, 5, 6), Cell(9, 7), north.seats), north)
        assertEquals(PixelRoomBox("session-room-b", 6, 9, 7, 8, PixelRect(7, 10, 5, 6), Cell(9, 9), south.seats), south)
        assertEquals(7, north.y + north.height - 1)
        assertEquals(9, south.y)
    }

    @Test
    fun walkabilityCoversInteriorDoorRoadsAndPlazaOnly() {
        val layout = townOf(modelOf("simple-packing"), "sec-alpha")
        val kinds = listOf(
            Triple(6, 0, PIXEL_CELL_WALL), Triple(12, 7, PIXEL_CELL_WALL), Triple(7, 1, PIXEL_CELL_FLOOR),
            Triple(10, 15, PIXEL_CELL_FLOOR), Triple(9, 7, PIXEL_CELL_DOOR), Triple(9, 9, PIXEL_CELL_DOOR),
            Triple(5, 8, PIXEL_CELL_CORRIDOR), Triple(12, 8, PIXEL_CELL_CORRIDOR), Triple(0, 6, PIXEL_CELL_OPEN_FLOOR),
            Triple(4, 11, PIXEL_CELL_OPEN_FLOOR), Triple(5, 7, PIXEL_CELL_VOID), Triple(5, 9, PIXEL_CELL_VOID),
            Triple(0, 5, PIXEL_CELL_VOID), Triple(0, 12, PIXEL_CELL_VOID), Triple(13, 8, PIXEL_CELL_VOID),
            Triple(-1, 0, PIXEL_CELL_VOID), Triple(0, 17, PIXEL_CELL_VOID), Triple(100, 100, PIXEL_CELL_VOID)
        )
        for ((x, y, kind) in kinds) assertEquals(kind, cellKind(layout, x, y), "$x,$y")
        for ((x, y) in listOf(7 to 1, 9 to 7, 9 to 9, 5 to 8, 12 to 8, 0 to 6)) assertTrue(isWalkable(layout, x, y), "$x,$y")
        for ((x, y) in listOf(6 to 0, 12 to 7, 5 to 7, 13 to 8)) assertFalse(isWalkable(layout, x, y), "$x,$y")
    }

    @Test
    fun memberSeatsTakeTheKthOffsetInCodepointOrder() {
        val layout = townOf(modelOf("simple-packing"), "sec-alpha")
        assertEquals(PixelSeat("session-bot-1", 8, 2), seatOf(layout, "session-room-a", "session-bot-1"))
        assertEquals(PixelSeat("session-bot-2", 10, 2), seatOf(layout, "session-room-a", "session-bot-2"))
        assertEquals(PixelSeat("session-bot-3", 8, 11), seatOf(layout, "session-room-b", "session-bot-3"))
        assertEquals(null, seatOf(layout, "session-room-a", "session-bot-3"))
        assertEquals(null, seatOf(layout, "no-such-room", "session-bot-1"))
    }

    @Test
    fun visitorCellsFillTheTopRowThenQueueAlongTheStreet() {
        val layout = townOf(modelOf("simple-packing"), "sec-alpha")
        // 北侧建筑：门外是门格正下方一格（街道行 y 等于 8）
        assertEquals(Cell(7, 1), visitorCell(layout, "session-room-a", 0))
        assertEquals(Cell(11, 1), visitorCell(layout, "session-room-a", 4))
        assertEquals(Cell(9, 8), visitorCell(layout, "session-room-a", 5))
        assertEquals(Cell(10, 8), visitorCell(layout, "session-room-a", 6))
        assertEquals(Cell(12, 8), visitorCell(layout, "session-room-a", 8))
        assertEquals(null, visitorCell(layout, "session-room-a", 9))
        // 南侧建筑：门外是门格正上方一格（同一条街道行）
        assertEquals(Cell(9, 8), visitorCell(layout, "session-room-b", 5))
        assertEquals(Cell(10, 8), visitorCell(layout, "session-room-b", 6))
        assertEquals(null, visitorCell(layout, "session-room-a", -1))
        assertEquals(null, visitorCell(layout, "no-such-room", 0))
    }

    @Test
    fun everyWalkableCellConnectsToThePlaza() {
        for (layout in listOf(townOf(modelOf("simple-packing"), "sec-alpha"), townOf(modelOf("over-12-rooms"), "sec-alpha"))) {
            assertEquals(walkableCount(layout), reachable(layout))
        }
    }

    @Test
    fun encodedKeysAreWrittenInCodepointOrder() {
        val encoded = encodeLayout(townOf(modelOf("simple-packing"), "sec-alpha"))
        assertEquals(listOf("corridorColumns", "corridorRows", "floorHeight", "floorId", "floorWidth", "rooms"), encoded.members.keys.toList())
        val firstRoom = (encoded.members["rooms"] as Json.Value.Array).items[0] as Json.Value.Object
        assertEquals(listOf("door", "height", "interior", "roomId", "seats", "width", "x", "y"), firstRoom.members.keys.toList())
        assertEquals("sec-alpha", (encoded.members["floorId"] as Json.Value.StringValue).value)
    }

    @Test
    fun blockOrderSkipsEmptyBlocksAndAccumulatesWithinASide() {
        val floors = listOf("sec-alpha", "sec-gamma", "sec-beta", openFloorId)
        val rooms = listOf(
            room("r-u", openFloorId, listOf("u")),
            room("r-a1", "sec-alpha", listOf("a1", "a2")),
            room("r-a2", "sec-alpha", listOf("a3")),
            room("r-b1", "sec-beta", listOf("b1", "b2", "b3"))
        )
        val layout = layoutTown(rules, openFloorId, floors, rooms, openFloorId, 2)
        fun box(roomId: String) = layout.rooms.first { it.roomId == roomId }
        // 街区序列先取未归组房间，再按 sections 数组顺序；没有房间的分组不占宽度
        assertEquals(listOf(openFloorId, "sec-alpha", "sec-beta"), townBlockOrder(floors, rooms, openFloorId))
        assertEquals(PixelRoomBox("r-b1", 22, 0, 7, 13, PixelRect(23, 1, 5, 11), Cell(25, 12), box("r-b1").seats), box("r-b1"))
        // 同街同侧按 j 升序自左向右累加，相邻街区之间隔一列支路
        assertEquals(PixelRoomBox("r-u", 6, 5, 7, 8, PixelRect(7, 6, 5, 6), Cell(9, 12), box("r-u").seats), box("r-u"))
        assertEquals(PixelRoomBox("r-a1", 14, 5, 7, 8, PixelRect(15, 6, 5, 6), Cell(17, 12), box("r-a1").seats), box("r-a1"))
        // 同一街区的第 2 栋在南侧：顶边是街道行的下一行，门在顶墙
        assertEquals(PixelRoomBox("r-a2", 14, 14, 7, 8, PixelRect(15, 15, 5, 6), Cell(17, 14), box("r-a2").seats), box("r-a2"))
        // 3 个成员的建筑高 13：底边仍贴街道行（12），不拉伸别的建筑
        assertEquals(12, box("r-b1").y + box("r-b1").height - 1)
        assertEquals(
            listOf(PixelCorridorColumn(5, 13, 13), PixelCorridorColumn(13, 13, 13), PixelCorridorColumn(21, 13, 13)),
            layout.corridorColumns
        )
        assertEquals(listOf(PixelCorridorRow(5, 28, 13)), layout.corridorRows)
        assertEquals(PixelRect(0, 11, 5, 6), layout.openArea)
        assertEquals(29 to 22, layout.width to layout.height)
        assertEquals(listOf("r-a1", "r-a2", "r-b1", "r-u"), layout.rooms.map { it.roomId })
        // 工位跟着建筑走：3 个成员的建筑有两排工位，都在建筑内部顶部
        assertEquals(listOf(PixelSeat("b1", 24, 2), PixelSeat("b2", 26, 2), PixelSeat("b3", 24, 7)), box("r-b1").seats)
        assertEquals(walkableCount(layout), reachable(layout))
    }

    @Test
    fun overTwelveRoomsGetASecondStreetAndABranchRoad() {
        val layout = townOf(modelOf("over-12-rooms"), "sec-alpha")
        fun at(y: Int) = layout.rooms.filter { it.y == y }.map { it.roomId }
        assertEquals(13, layout.rooms.size)
        assertEquals(listOf("session-room-01", "session-room-03", "session-room-05", "session-room-07", "session-room-09", "session-room-11"), at(0))
        assertEquals(listOf("session-room-02", "session-room-04", "session-room-06", "session-room-08", "session-room-10", "session-room-12"), at(9))
        assertEquals(listOf(6, 14, 22, 30, 38, 46), layout.rooms.filter { it.y == 0 }.map { it.x })
        assertEquals(1, layout.rooms.filter { it.y == 18 }.size)
        // 第 13 栋（j 等于 12，落在第 2 条街道的北侧）：街道行 y 等于 26，建筑顶边 18，门在底墙通向第二街
        assertEquals(PixelRoomBox("session-room-13", 6, 18, 7, 8, PixelRect(7, 19, 5, 6), Cell(9, 25), layout.rooms[12].seats), layout.rooms[12])
        assertEquals(listOf(PixelCorridorRow(5, 52, 8), PixelCorridorRow(6, 52, 26)), layout.corridorRows)
        assertEquals(listOf(PixelCorridorColumn(5, 8, 26)), layout.corridorColumns)
        assertEquals(53 to 27, layout.width to layout.height)
        // 街间隔行上只有支路列可走；第二街经支路与主路连通
        for (x in 0 until layout.width) assertEquals(x == 5, isWalkable(layout, x, 17), "$x,17")
        assertTrue(isWalkable(layout, 5, 26))
        assertTrue(isWalkable(layout, 6, 26))
        assertTrue(isWalkable(layout, 5, 16))
    }

    @Test
    fun layoutDoesNotDependOnTheRoomsArrayOrder() {
        val model = modelOf("over-12-rooms")
        val layout = townOf(model, "sec-alpha")
        @Suppress("UNCHECKED_CAST")
        val base = PixelSceneTestkit.toJsonAny(envelopeValue(fixturePath("over-12-rooms", "state"))) as MutableMap<String, Any?>
        val rooms = base["rooms"] as List<Any?>
        val shuffledState = json(base.toMutableMap().apply { put("rooms", rooms.reversed()) })
        val shuffled = buildSceneModel(spec, shuffledState)
        assertEquals(
            encodeLayout(layout),
            encodeLayout(layoutTown(rules, "sec-alpha", shuffled.floors.map { it.floorId }, shuffled.rooms, openFloorId, shuffled.openMembers.size + shuffled.agents.size))
        )
    }

    @Test
    fun unsupportedLayoutValuesThrowAndNameTheParameter() {
        val cases = listOf(
            Triple("layout-block-streets", "streetWidth", 2),
            Triple("layout-block-streets", "branchRoadWidth", 2),
            Triple("layout-plaza-and-roads", "mainRoadWidth", 2),
            Triple("layout-block-street", "maxPerStreet", 10),
            Triple("layout-block-street", "maxPerSide", 0),
            Triple("layout-door", "wall", "bottom"),
            Triple("layout-visitor-seats", "overflow", "queue-below-door"),
            Triple("layout-block-order", "emptyBlock", "keeps-width"),
            Triple("layout-town-bounds", "origin", "as-is")
        )
        for ((id, param, value) in cases) {
            val error = assertThrows(SceneSpecError::class.java, { readLayoutRules(mutated(id, param, value)) }, "$id.$param")
            assertTrue(error.message?.contains(id) == true, "$id.$param 应点名规则：${error.message}")
        }
        assertEquals(PixelLayoutRules(1, 2, 2, 5, 1, 0, 0, 0, 6, 12, 1, 1, 1), rules)
    }

    @Test
    fun plazaGapWidthMovesTheFirstBlock() {
        val state = envelopeValue(fixturePath("simple-packing", "state"))
        fun boxes(specOverride: SceneSpec): List<Triple<String, Int, Int>> {
            val model = buildSceneModel(specOverride, state)
            return layoutTown(readLayoutRules(specOverride), "sec-alpha", model.floors.map { it.floorId }, model.rooms, model.openFloorId, model.openMembers.size + model.agents.size)
                .rooms.map { Triple(it.roomId, it.x, it.y) }
        }
        assertEquals(listOf(Triple("session-room-a", 6, 0), Triple("session-room-b", 6, 9)), boxes(spec))
        assertEquals(listOf(Triple("session-room-a", 7, 0), Triple("session-room-b", 7, 9)), boxes(mutated("layout-plaza-and-roads", "plazaGapWidth", 2)))
    }

    @Test
    fun plazaSeatsFollowTheMemberSeatRule() {
        // 没有街区时小镇只有广场：座位按与成员工位同一套规则排两行，没有道路
        val four = layoutTown(rules, openFloorId, listOf(openFloorId), emptyList(), openFloorId, 4)
        assertEquals(PixelRect(0, 0, 5, 11), four.openArea)
        assertEquals(5 to 11, four.width to four.height)
        assertEquals(emptyList<PixelRoomBox>(), four.rooms)
        assertEquals(emptyList<PixelCorridorRow>() to emptyList<PixelCorridorColumn>(), four.corridorRows to four.corridorColumns)
        assertEquals(listOf(Cell(1, 1), Cell(3, 1), Cell(1, 6), Cell(3, 6)), (0..3).map { openAreaSeat(four, it) })
        assertEquals(null, openAreaSeat(four, 4))
        assertEquals(null, openAreaSeat(four, -1))
        for (y in 0 until four.height) for (x in 0 until four.width) assertEquals(PIXEL_CELL_OPEN_FLOOR, cellKind(four, x, y))
        assertEquals(PixelRect(0, 0, 5, 6), layoutTown(rules, openFloorId, listOf(openFloorId), emptyList(), openFloorId, 2).openArea)
        // 有街区时广场随归一化下移，主路仍是广场的中轴行；广场成员数为 0 时也按 measure(0) 占位
        val town = layoutTown(rules, openFloorId, listOf("s"), listOf(room("r", "s", listOf("m"))), openFloorId, 4)
        assertEquals(PixelRect(0, 3, 5, 11), town.openArea)
        assertEquals(8, town.openArea.y + (town.openArea.height - 1) / 2)
        assertEquals(listOf(PixelCorridorRow(5, 12, 8)), town.corridorRows)
        assertEquals(PixelRoomBox("r", 6, 0, 7, 8, PixelRect(7, 1, 5, 6), Cell(9, 7), town.rooms[0].seats), town.rooms[0])
        assertEquals(13 to 14, town.width to town.height)
        assertEquals(Cell(3, 9), openAreaSeat(town, 3))
        assertEquals(null, openAreaSeat(townOf(modelOf("simple-packing")), 0))
    }

    @Test
    fun framesJsonCharacterLayoutsResolveToExistingImageKeys() {
        val manifest = PixelFramesManifest.parse(PixelSceneTestkit.readText("assets/pixel/generated/frames.json"))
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
