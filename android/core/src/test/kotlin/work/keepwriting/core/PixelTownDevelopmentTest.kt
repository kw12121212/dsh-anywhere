package work.keepwriting.core

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import work.keepwriting.core.PixelSceneTestkit.loadAtlas
import work.keepwriting.core.PixelSceneTestkit.loadSceneSpec
import work.keepwriting.core.PixelSceneTestkit.readJson
import work.keepwriting.core.PixelSceneTestkit.readText

/**
 * 小镇发展纯逻辑测试（移植 Electron town-development.test.ts）：项目表严格解析（含真实的 assets/pixel/town-projects.json 基准六项）、
 * 按账本总数解锁 / 下一个 / 进度、按布局落位与冲突省略、社区告示牌与已庆祝项目的记录形态。本机存储由 app 层承担，这里不测适配器。
 */
class PixelTownDevelopmentTest {
    private val spec: SceneSpec = loadSceneSpec()
    private val atlas: Atlas = loadAtlas()

    private fun json(text: String): Json.Value = Json.parse(text)!!
    private fun num(text: String): Json.Value = Json.Value.NumberValue(text)
    private fun key(cell: Cell): String = "${cell.x},${cell.y}"
    private fun byKey(tiles: List<ResolvedProjectTile>): Map<String, ResolvedProjectTile> = tiles.associateBy { key(Cell(it.x, it.y)) }

    private val table: Json.Value? = readJson("assets/pixel/town-projects.json")
    private val projects: List<TownProject> = parseTownProjects(table)
    private val TOTALS = listOf(0, 9, 10, 29, 30, 59, 60, 99, 100, 149, 150, 249, 250, 999)

    /** 手工团队快照：按场景管线建出首帧场景，取小镇布局（广场宽度随开放工位数变化）。 */
    private fun layoutOfTeam(roomCount: Int): PixelFloorLayout {
        val sections = """[{"id":"sec-a","name":"研发"}]"""
        val rooms = (0 until roomCount).joinToString(",") { """{"id":"room-$it","name":"房间 $it","members":["m-$it"],"sectionId":"sec-a","sessionId":"room-$it"}""" }
        val bots = (0 until roomCount).joinToString(",") { """{"id":"m-$it","name":"Bot m-$it","sectionId":null,"sessionId":"m-$it","role":"工程师"}""" }
        val state = json("""{"mainBotIds":[],"sections":$sections,"rooms":[$rooms],"bots":[$bots],"agents":[]}""")
        return buildScene(spec, atlas, state, null, null, 0).layouts.values.first()
    }

    /** 手写最小布局替身：给定广场宽高、主路行与房间，其余格为空；用于冲突省略与缺布局分支。 */
    private fun stubLayout(
        openArea: PixelRect = PixelRect(4, 2, 5, 4),
        road: PixelCorridorRow? = null,
        rooms: List<PixelRoomBox> = emptyList(),
        width: Int = 24,
        height: Int = 12,
        seats: Int = 0
    ): PixelFloorLayout {
        val cells = ByteArray(width * height)
        for (y in openArea.y until openArea.y + openArea.height) for (x in openArea.x until openArea.x + openArea.width) cells[y * width + x] = PIXEL_CELL_OPEN_FLOOR
        if (road != null) for (x in road.xFrom..road.xTo) cells[road.y * width + x] = PIXEL_CELL_CORRIDOR
        return PixelFloorLayout(
            rules = PixelLayoutRules(openWallThickness = 1, seatColumns = 4, seatColumnStride = 3, seatRowStride = 2),
            floorId = "stub",
            width = width,
            height = height,
            rooms = rooms,
            corridorColumns = emptyList(),
            corridorRows = if (road == null) emptyList() else listOf(road),
            openArea = openArea,
            openSeatCount = seats,
            cells = cells
        )
    }

    private val valid: () -> String = {
        """[
            {"id":"a","nameKey":"kA","placement":"plaza-bottom-center","threshold":10,"tiles":["town-fountain"]},
            {"id":"b","nameKey":"kB","placement":"main-road-row","threshold":20,"tiles":["town-slab-straight"]},
            {"id":"c","nameKey":"kC","placement":"main-road-entry","threshold":30,"tiles":["town-arch-left","town-arch-right"]}
        ]"""
    }
    private fun wrap(list: String): Json.Value = json("""{"schema":"$TOWN_PROJECTS_SCHEMA","projects":$list}""")

    // —— parseTownProjects ——

    @Test
    fun realProjectTableParsesToTheSixBaselineProjects() {
        assertEquals(listOf("fountain", "slabs", "lamps", "flowerbeds", "signs", "arch"), projects.map { it.id })
        assertEquals(listOf(10, 30, 60, 100, 150, 250), projects.map { it.threshold })
        assertEquals(listOf("plaza-bottom-center", "main-road-row", "lamp-cells", "plaza-bottom-corners", "building-sign-rows", "main-road-entry"), projects.map { it.placement })
        assertEquals(listOf("town-arch-left", "town-arch-right"), projects[5].tiles)
        assertEquals(TOWN_PROJECTS_SCHEMA, (table as Json.Value.Object).members.let { (it["schema"] as Json.Value.StringValue).value })
        for (project in projects) assertTrue(project.nameKey.startsWith("townProject"), project.nameKey)
    }

    @Test
    fun nonObjectWrongSchemaExtraTopLevelKeyOrEmptyListYieldNothing() {
        val bad = listOf<String?>(
            null, """"x"""", "7", "[]", "{}",
            """{"schema":"$TOWN_PROJECTS_SCHEMA"}""",
            """{"schema":"other/v1","projects":${valid()}}""",
            """{"schema":"$TOWN_PROJECTS_SCHEMA","projects":[]}""",
            """{"schema":"$TOWN_PROJECTS_SCHEMA","projects":"x"}""",
            """{"schema":"$TOWN_PROJECTS_SCHEMA","projects":${valid()},"extra":1}"""
        )
        for (raw in bad) assertEquals(emptyList<TownProject>(), parseTownProjects(raw?.let(::json)), raw)
    }

    @Test
    fun anyItemViolationYieldsTheWholeTableEmpty() {
        assertEquals(3, parseTownProjects(wrap(valid())).size)
        val a = """{"id":"a","nameKey":"kA","placement":"plaza-bottom-center","threshold":10,"tiles":["town-fountain"]}"""
        val b = """{"id":"b","nameKey":"kB","placement":"main-road-row","threshold":20,"tiles":["town-slab-straight"]}"""
        val c = """{"id":"c","nameKey":"kC","placement":"main-road-entry","threshold":30,"tiles":["town-arch-left","town-arch-right"]}"""
        val bad = listOf(
            wrap("""[${a.replace(",\"nameKey\":\"kA\"", "")},$b,$c]"""),
            wrap("""[${a.replace("\"threshold\":10", "\"extra\":1,\"threshold\":10")},$b,$c]"""),
            wrap("""[${a.replace("\"id\":\"a\"", "\"id\":\"Bad Id\"")},$b,$c]"""),
            wrap("""[$a,${b.replace("\"id\":\"b\"", "\"id\":\"a\"")},$c]"""),
            wrap("""[$a,${b.replace("\"nameKey\":\"kB\"", "\"nameKey\":\"kA\"")},$c]"""),
            wrap("""[$a,${b.replace("\"placement\":\"main-road-row\"", "\"placement\":\"plaza-bottom-center\"")},$c]"""),
            wrap("""[$a,${b.replace("\"placement\":\"main-road-row\"", "\"placement\":\"nowhere\"")},$c]"""),
            wrap("""[$a,${b.replace("\"threshold\":20", "\"threshold\":0")},$c]"""),
            wrap("""[$a,${b.replace("\"threshold\":20", "\"threshold\":10")},$c]"""),
            wrap("""[$a,${b.replace("\"threshold\":20", "\"threshold\":20.5")},$c]"""),
            wrap("""[$a,${b.replace("\"threshold\":20", "\"threshold\":\"20\"")},$c]"""),
            wrap("""[${a.replace("\"tiles\":[\"town-fountain\"]", "\"tiles\":[]")},$b,$c]"""),
            wrap("""[${a.replace("\"tiles\":[\"town-fountain\"]", "\"tiles\":[\"town-fountain\",\"town-slab-straight\"]")},$b,$c]"""),
            wrap("""[$a,$b,${c.replace("\"tiles\":[\"town-arch-left\",\"town-arch-right\"]", "\"tiles\":[\"town-arch-left\"]")}]"""),
            wrap("""[$a,$b,${c.replace("\"town-arch-right\"", "\"\"")}]"""),
            wrap("""[$a,${b.replace("\"nameKey\":\"kB\"", "\"nameKey\":\"  \"")},$c]"""),
            wrap("""[$a,"not-an-object",$c]"""),
            wrap("""[$a,$b,${c.replace("\"id\":\"c\"", "\"id\":\"d\"").replace("\"threshold\":30", "\"threshold\":20")}]""")
        )
        for (raw in bad) assertEquals(emptyList<TownProject>(), parseTownProjects(raw), Json.encode(raw))
    }

    // —— 解锁 / 下一个 / 进度 ——

    @Test
    fun sanitizeTotalCompletedFloorsAndClamps() {
        assertEquals(0, sanitizeTotalCompleted(num("-5")))
        assertEquals(0, sanitizeTotalCompleted(num("NaN")))
        assertEquals(0, sanitizeTotalCompleted(num("1e999")))
        assertEquals(0, sanitizeTotalCompleted(Json.Value.StringValue("12")))
        assertEquals(0, sanitizeTotalCompleted(null))
        assertEquals(10, sanitizeTotalCompleted(num("10.9")))
        assertEquals(250, sanitizeTotalCompleted(num("250")))
    }

    @Test
    fun unlockedNextAndProgressFollowThresholdsInTableOrder() {
        val ids = listOf("fountain", "slabs", "lamps", "flowerbeds", "signs", "arch")
        val expectedUnlocked = mapOf(
            0 to 0, 9 to 0, 10 to 1, 29 to 1, 30 to 2, 59 to 2, 60 to 3, 99 to 3, 100 to 4, 149 to 4, 150 to 5, 249 to 5, 250 to 6, 999 to 6
        )
        for (total in TOTALS) {
            assertEquals(ids.take(expectedUnlocked.getValue(total)), unlockedProjects(projects, total).map { it.id }, total.toString())
            val next = nextProject(projects, total)
            assertEquals(projects.firstOrNull { it.threshold > total }?.id, next?.id, total.toString())
            if (next != null) {
                val progress = projectProgress(next, total)
                assertEquals(next.threshold, progress.threshold)
                assertEquals(minOf(maxOf(total, 0), next.threshold), progress.current)
            }
        }
        assertEquals(emptyList<TownProject>(), unlockedProjects(projects, -1))
        assertEquals(emptyList<TownProject>(), unlockedProjects(projects, sanitizeTotalCompleted(num("9.99"))))
        assertEquals(listOf("fountain"), unlockedProjects(projects, sanitizeTotalCompleted(num("10.9"))).map { it.id })
        assertEquals(TownProjectProgress(10, 10), projectProgress(projects[0], 999))
        assertEquals(TownProjectProgress(0, 10), projectProgress(projects[0], -3))
        assertEquals(emptyList<TownProject>(), unlockedProjects(emptyList(), 999))
        assertNull(nextProject(emptyList(), 999))
    }

    // —— resolveProjectTiles ——

    private val layout: PixelFloorLayout = layoutOfTeam(2)
    private val area: PixelRect get() = layout.openArea
    private val bottom: Int get() = area.y + area.height - 1

    @Test
    fun noTilesWithoutUnlockedProjectsOrLayout() {
        assertEquals(emptyList<ResolvedProjectTile>(), resolveProjectTiles(projects, layout, 0))
        assertEquals(emptyList<ResolvedProjectTile>(), resolveProjectTiles(projects, null, 250))
        assertEquals(emptyList<ResolvedProjectTile>(), resolveProjectTiles(emptyList(), layout, 250))
    }

    @Test
    fun eachProjectLandsOnItsRuleAndLaterOnesOverlayEarlierOnes() {
        val fountainCell = Cell(area.x + (area.width - 1) / 2, bottom)
        val at10 = byKey(resolveProjectTiles(projects, layout, 10))
        assertEquals(ResolvedProjectTile(fountainCell.x, fountainCell.y, "town-fountain", "fountain", "plaza-bottom-center"), at10[key(fountainCell)])
        assertEquals(1, at10.size)

        val at30 = byKey(resolveProjectTiles(projects, layout, 30))
        val road = layout.corridorRows.first()
        for (x in road.xFrom..road.xTo) {
            if (cellKind(layout, x, road.y) != PIXEL_CELL_CORRIDOR) continue
            assertEquals("town-slab-straight", at30[key(Cell(x, road.y))]?.tile, "slab at $x")
            assertEquals("slabs", at30[key(Cell(x, road.y))]?.projectId, "slab at $x")
        }
        assertTrue(at30.values.count { it.projectId == "slabs" } > 2)
        assertEquals("town-fountain", at30[key(fountainCell)]?.tile)

        val at60 = byKey(resolveProjectTiles(projects, layout, 60))
        val lamps = townLampCells(layout)
        assertTrue(lamps.isNotEmpty())
        for (lamp in lamps) assertEquals(ResolvedProjectTile(lamp.x, lamp.y, "town-lamp-lit", "lamps", "lamp-cells"), at60[key(lamp)], "lamp at ${key(lamp)}")

        val at100 = byKey(resolveProjectTiles(projects, layout, 100))
        assertEquals("town-flowerbed", at100[key(Cell(area.x, bottom))]?.tile)
        assertEquals("flowerbeds", at100[key(Cell(area.x, bottom))]?.projectId)
        assertEquals("town-flowerbed", at100[key(Cell(area.x + area.width - 1, bottom))]?.tile)

        val at150 = byKey(resolveProjectTiles(projects, layout, 150))
        assertEquals(2, layout.rooms.size)
        for (room in layout.rooms) {
            val y = room.y + room.height - 3
            assertEquals(ResolvedProjectTile(room.door.x, y, "town-sign-gold", "signs", "building-sign-rows"), at150[key(Cell(room.door.x, y))], "sign at ${room.roomId}")
        }

        val at250 = resolveProjectTiles(projects, layout, 250)
        val at250ByKey = byKey(at250)
        assertEquals(ResolvedProjectTile(road.xFrom, road.y, "town-arch-left", "arch", "main-road-entry"), at250ByKey[key(Cell(road.xFrom, road.y))])
        assertEquals(ResolvedProjectTile(road.xFrom + 1, road.y, "town-arch-right", "arch", "main-road-entry"), at250ByKey[key(Cell(road.xFrom + 1, road.y))])
        // 拱门叠在同格石板之上：同一格有两条记录，按表顺序石板在前、拱门在后
        assertEquals(listOf("slabs", "arch"), at250.filter { it.y == road.y && it.x == road.xFrom }.map { it.projectId })
        // 表顺序：每个项目的记录连续出现，顺序与项目表一致
        assertEquals(listOf("fountain", "slabs", "lamps", "flowerbeds", "signs", "arch"), at250.map { it.projectId }.distinct())
        // 不与农场路牌重叠
        farmSignCell(layout)?.let { assertTrue(at250ByKey[key(it)]?.placement != "main-road-entry") }
    }

    @Test
    fun conflictsOutOfBoundsAndMissingSeatsAreSkipped() {
        // 宽 3：长椅在 x+1，喷泉中央也是 x+1 → 省略；花坛在 x 与 x+2 → 画出
        val narrow = byKey(resolveProjectTiles(projects, stubLayout(openArea = PixelRect(4, 2, 3, 3)), 100))
        assertNull(narrow[key(Cell(5, 4))])
        assertEquals("town-flowerbed", narrow[key(Cell(4, 4))]?.tile)
        assertEquals("town-flowerbed", narrow[key(Cell(6, 4))]?.tile)
        // 宽 1：喷泉先占底行唯一格，花坛两角都撞上喷泉 → 只剩喷泉一条
        assertEquals(
            listOf(ResolvedProjectTile(4, 3, "town-fountain", "fountain", "plaza-bottom-center")),
            resolveProjectTiles(projects, stubLayout(openArea = PixelRect(4, 2, 1, 2)), 100)
        )
        // 主路行只有 2 个道路格 → 拱门省略，石板仍铺
        val shortTiles = resolveProjectTiles(projects, stubLayout(road = PixelCorridorRow(2, 3, 8)), 250)
        assertFalse(shortTiles.any { it.projectId == "arch" })
        assertEquals(2, shortTiles.count { it.projectId == "slabs" })
        // 3 格主路行、最东格是农场路牌：拱门在最西两格，不与路牌重叠
        val road3 = stubLayout(road = PixelCorridorRow(2, 4, 8))
        assertEquals(Cell(4, 8), farmSignCell(road3))
        val road3Tiles = byKey(resolveProjectTiles(projects, road3, 250))
        assertEquals("town-arch-left", road3Tiles[key(Cell(2, 8))]?.tile)
        assertEquals("town-arch-right", road3Tiles[key(Cell(3, 8))]?.tile)
        // 主路行越界部分不计
        assertTrue(resolveProjectTiles(projects, stubLayout(road = PixelCorridorRow(20, 30, 8)), 30).all { it.x < 24 })
        // 开放工位恰好落在广场底行中央 → 喷泉省略，花坛两角仍画
        val seated = stubLayout(openArea = PixelRect(2, 1, 5, 3), seats = 1)
        assertEquals(Cell(4, 3), openAreaSeat(seated, 0))
        val seatedTiles = byKey(resolveProjectTiles(projects, seated, 100))
        assertNull(seatedTiles[key(Cell(4, 3))])
        assertEquals("town-flowerbed", seatedTiles[key(Cell(2, 3))]?.tile)
        assertEquals("town-flowerbed", seatedTiles[key(Cell(6, 3))]?.tile)
    }

    @Test
    fun everyTileComesFromTheProjectTable() {
        val all = resolveProjectTiles(projects, layout, 999)
        assertTrue(all.isNotEmpty())
        for (tile in all) {
            val project = projects.first { it.id == tile.projectId }
            assertEquals(project.placement, tile.placement)
            assertTrue(tile.tile in project.tiles, tile.tile)
            assertTrue(tile.x in 0 until layout.width && tile.y in 0 until layout.height, "${tile.x},${tile.y}")
        }
    }

    // —— 社区告示牌 ——

    @Test
    fun projectBoardSitsTopLeftOfThePlazaUnlessTaken() {
        val cell = projectBoardCell(layout)
        assertTrue(cell == Cell(area.x, area.y) || cell == null)
        val interactables = projectBoardInteractables(layout)
        if (cell == null) {
            assertEquals(emptyList<AvatarInteractable>(), interactables)
        } else {
            assertEquals(listOf(AvatarInteractable("project-board", cell, "avatarProjects", AvatarAction.OpenProjects)), interactables)
        }
        assertNull(projectBoardCell(null))
        val stub = stubLayout(openArea = PixelRect(4, 2, 3, 3))
        // 宽 3 的广场顶行最左两格是公告栏：社区告示牌与之冲突 → 无
        assertNull(projectBoardCell(stub))
        assertEquals(emptyList<AvatarInteractable>(), projectBoardInteractables(stub))
        val wide = stubLayout(openArea = PixelRect(4, 2, 6, 3))
        assertEquals(Cell(4, 2), projectBoardCell(wide))
    }

    // —— 已庆祝项目 ——

    @Test
    fun celebratedIsStrictlyParsedAndDeterministicallySerialized() {
        assertEquals(listOf("arch", "fountain"), parseTownCelebrated(json("""{"version":1,"projects":["fountain","arch","fountain"]}""")))
        assertEquals("""{"projects":["arch","fountain"],"version":1}""", serializeTownCelebrated(listOf("fountain", "arch", "fountain")))
        assertEquals("""{"projects":[],"version":1}""", serializeTownCelebrated(listOf("", "  ")))
        for (bad in listOf<String?>(
            null, "[]", "42", """{"version":2,"projects":[]}""", """{"version":1}""", """{"version":1,"projects":"x"}""",
            """{"version":1,"projects":["a"],"extra":1}""", """{"version":"1","projects":[]}""", """{"version":1,"projects":["a",7]}""", """{"version":1,"projects":[""]}"""
        )) assertEquals(emptyList<String>(), parseTownCelebrated(bad?.let(::json)), bad)
        assertEquals(parseTownCelebrated(json(serializeTownCelebrated(listOf("slabs", "fountain")))), listOf("fountain", "slabs"))
    }

    @Test
    fun newlyUnlockedAreThoseNotYetCelebrated() {
        assertEquals(listOf("fountain", "slabs"), newlyUnlockedProjects(projects, 30, emptyList()).map { it.id })
        assertEquals(listOf("slabs"), newlyUnlockedProjects(projects, 30, listOf("fountain")).map { it.id })
        assertEquals(emptyList<TownProject>(), newlyUnlockedProjects(projects, 30, listOf("fountain", "slabs", "lamps")))
    }
}
