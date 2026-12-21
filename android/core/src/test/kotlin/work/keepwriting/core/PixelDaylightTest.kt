package work.keepwriting.core

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import work.keepwriting.core.PixelSceneTestkit.jsonObj
import work.keepwriting.core.PixelSceneTestkit.loadAtlas
import work.keepwriting.core.PixelSceneTestkit.loadSceneSpec

/**
 * 昼夜与四季纯逻辑（对齐 Electron src/renderer/pixel/daylight.test.ts）：24 小时 × 12 月档位与季节穷举、越界按模、
 * 季节瓦片映射、叠加与预混合取色，以及装饰树 / 路灯的确定性位次（真实小镇夹具上锁定具体坐标，灯格跳树格）。
 */
class PixelDaylightTest {
    private val spec: SceneSpec = loadSceneSpec()
    private val atlas: Atlas = loadAtlas()

    /**
     * 两个街区（A 三栋、B 四栋，都是双人房）的首帧布局：37×17，一条主路行 y=8，广场在左下。
     * 房间成员写 Bot 的会话 id（带 bot- 前缀）：对不上任何房间成员的 Bot 会被算作广场开放工位，广场随之变高。
     */
    private fun fixtureLayout(): PixelFloorLayout {
        val members = listOf("a1a", "a1b", "a2a", "a2b", "a3a", "a3b", "b1a", "b1b", "b2a", "b2b", "b3a", "b3b", "b4a", "b4b")
        val roomIds = listOf("room-a1", "room-a2", "room-a3", "room-b1", "room-b2", "room-b3", "room-b4")
        val rooms = roomIds.mapIndexed { index, id -> id to listOf("bot-${members[index * 2]}", "bot-${members[index * 2 + 1]}") }
        val state = jsonObj(
            "mainBotIds" to emptyList<String>(),
            "sections" to listOf(jsonObj("id" to "sec-a", "name" to "研发"), jsonObj("id" to "sec-b", "name" to "运营")),
            "rooms" to rooms.map { (id, roomMembers) ->
                jsonObj(
                    "id" to id,
                    "members" to roomMembers,
                    "sectionId" to if (id.startsWith("room-a")) "sec-a" else "sec-b",
                    "sessionId" to id
                )
            },
            "bots" to members.map { jsonObj("id" to "bot-$it", "name" to "Bot $it", "sectionId" to null, "sessionId" to "bot-$it", "role" to "工程师") },
            "agents" to emptyList<Any?>()
        )
        return buildScene(spec, atlas, state, null, null, 0).layouts.values.first()
    }

    private fun key(x: Int, y: Int): String = "$x,$y"

    private fun inRoom(layout: PixelFloorLayout, x: Int, y: Int): Boolean =
        layout.rooms.any { room -> x >= room.x && x < room.x + room.width && y >= room.y && y < room.y + room.height }

    private fun alphaBetween(value: Double, low: Double, high: Double): Boolean = value > low && value < high

    @Test
    fun phaseAndSeasonCoverEveryHourAndMonth() {
        for (hour in 0 until 24) {
            val expected = if (hour in 6..17) DayPhase.DAY else if (hour in 18..20) DayPhase.DUSK else DayPhase.NIGHT
            assertEquals(expected, phaseAtHour(hour.toDouble()), "hour $hour")
        }
        for (month in 1..12) {
            val expected = if (month in 3..5) Season.SPRING else if (month in 6..8) Season.SUMMER else if (month in 9..11) Season.AUTUMN else Season.WINTER
            assertEquals(expected, seasonAtMonth(month.toDouble()), "month $month")
        }
        assertEquals(listOf(DayPhase.DAY, DayPhase.DUSK, DayPhase.NIGHT), DAY_PHASES)
        assertEquals(listOf(Season.SPRING, Season.SUMMER, Season.AUTUMN, Season.WINTER), SEASONS)
    }

    @Test
    fun phaseAndSeasonBoundaries() {
        assertEquals(
            listOf(DayPhase.NIGHT, DayPhase.DAY, DayPhase.DAY, DayPhase.DUSK, DayPhase.DUSK, DayPhase.NIGHT),
            listOf(5, 6, 17, 18, 20, 21).map { phaseAtHour(it.toDouble()) }
        )
        assertEquals(
            listOf(Season.WINTER, Season.SPRING, Season.SPRING, Season.SUMMER, Season.SUMMER, Season.AUTUMN, Season.AUTUMN, Season.WINTER),
            listOf(2, 3, 5, 6, 8, 9, 11, 12).map { seasonAtMonth(it.toDouble()) }
        )
    }

    @Test
    fun outOfRangeWrapsFractionsTruncateAndNonFiniteThrows() {
        assertEquals(
            listOf(DayPhase.NIGHT, DayPhase.DAY, DayPhase.NIGHT, DayPhase.NIGHT, DayPhase.DUSK, DayPhase.DAY),
            listOf(24.0, 30.0, 47.0, -1.0, -6.0, -18.0).map { phaseAtHour(it) }
        )
        assertEquals(
            listOf(Season.WINTER, Season.WINTER, Season.AUTUMN, Season.WINTER, Season.SPRING),
            listOf(13.0, 0.0, -1.0, 14.0, 15.0).map { seasonAtMonth(it) }
        )
        assertEquals(DayPhase.DAY, phaseAtHour(6.9))
        assertEquals(DayPhase.DUSK, phaseAtHour(18.5))
        assertEquals(Season.SPRING, seasonAtMonth(5.9))
        for (bad in listOf(Double.NaN, Double.POSITIVE_INFINITY, Double.NEGATIVE_INFINITY)) {
            assertThrows(IllegalArgumentException::class.java) { phaseAtHour(bad) }
            assertThrows(IllegalArgumentException::class.java) { seasonAtMonth(bad) }
        }
    }

    @Test
    fun springAndSummerKeepTheWeedsHashAutumnAndWinterUsePlainGrass() {
        for (season in listOf(Season.SPRING, Season.SUMMER)) {
            assertEquals("town-grass-weeds-a", seasonGroundTile(season, 0))
            assertEquals("town-grass-weeds-b", seasonGroundTile(season, 1))
            for (hash in 2 until 7) assertEquals("town-grass-${season.key}", seasonGroundTile(season, hash))
            assertEquals("town-grass-weeds-a", seasonGroundTile(season, 7))
            assertEquals("town-grass-weeds-b", seasonGroundTile(season, 8))
            assertEquals("town-grass-${season.key}", seasonGroundTile(season, -1))
        }
        for (season in listOf(Season.AUTUMN, Season.WINTER)) {
            for (hash in -2 until 9) assertEquals("town-grass-${season.key}", seasonGroundTile(season, hash))
        }
    }

    @Test
    fun seasonTreesUseTownTreeVariantsThatExistInTheAtlas() {
        for (season in SEASONS) {
            assertEquals("town-tree-b-${season.key}", seasonTreeTile(season))
            assertNotNull(tileImage(atlas, seasonTreeTile(season)), season.key)
            assertNotNull(tileImage(atlas, "town-grass-${season.key}"), season.key)
        }
    }

    @Test
    fun embeddedColorsAreExactlyDuskNightAndLamp() {
        assertEquals(DAYLIGHT_COLOR_KEYS, DAYLIGHT_COLORS.keys.toList())
        val pattern = Regex("^#[0-9a-f]{6}$")
        val values = DAYLIGHT_COLORS.values.toList()
        for (value in values) assertTrue(pattern.matches(value), value)
        assertEquals(3, values.toSet().size)
        // 与设计令牌镜像逐项一致：这里不出现第二份色值来源
        assertEquals(PixelTokens.DAYLIGHT_DUSK, DAYLIGHT_COLORS[DaylightColorKey.DUSK])
        assertEquals(PixelTokens.DAYLIGHT_NIGHT, DAYLIGHT_COLORS[DaylightColorKey.NIGHT])
        assertEquals(PixelTokens.DAYLIGHT_LAMP, DAYLIGHT_COLORS[DaylightColorKey.LAMP])
    }

    @Test
    fun hexToRgbaAcceptsHashPlusSixHexDigitsOnly() {
        assertEquals(Rgba(74, 78, 115, 255), hexToRgba(PixelTokens.DAYLIGHT_DUSK))
        assertEquals(Rgba(242, 198, 109, 255), hexToRgba(PixelTokens.DAYLIGHT_LAMP))
        for (bad in listOf("#4A4E", "4a4e73", "#zzzzzz", "")) {
            assertThrows(IllegalArgumentException::class.java) { hexToRgba(bad) }
        }
    }

    @Test
    fun overlayIsNullByDayAndUsesFixedAlphasAtDuskAndNight() {
        assertNull(daylightOverlay(DayPhase.DAY))
        val dusk = daylightOverlay(DayPhase.DUSK)
        val night = daylightOverlay(DayPhase.NIGHT)
        assertEquals(DaylightOverlay(hexToRgba(DAYLIGHT_COLORS.getValue(DaylightColorKey.DUSK)), DUSK_ALPHA), dusk)
        assertEquals(DaylightOverlay(hexToRgba(DAYLIGHT_COLORS.getValue(DaylightColorKey.NIGHT)), NIGHT_ALPHA), night)
        assertTrue(alphaBetween(DUSK_ALPHA, 0.25, 0.3))
        assertTrue(alphaBetween(NIGHT_ALPHA, 0.5, 0.55))
        assertTrue(NIGHT_ALPHA > DUSK_ALPHA)
    }

    @Test
    fun mixRgbaBlendsLinearlyKeepsTransparentAndClampsAlpha() {
        val base = Rgba(116, 178, 62, 255)
        val tint = Rgba(74, 78, 115, 255)
        assertEquals(Rgba(104, 150, 77, 255), mixRgba(base, tint, DUSK_ALPHA))
        assertEquals(base, mixRgba(base, tint, 0.0))
        assertEquals(Rgba(74, 78, 115, 255), mixRgba(base, tint, 1.0))
        assertEquals(mixRgba(base, tint, 1.0), mixRgba(base, tint, 5.0))
        assertEquals(base, mixRgba(base, tint, -1.0))
        assertEquals(Rgba(1, 2, 3, 0), mixRgba(Rgba(1, 2, 3, 0), tint, NIGHT_ALPHA))
    }

    @Test
    fun mixPaletteBlendsEveryEntryAndKeepsTransparentSlots() {
        val palette = listOf(Rgba(0, 0, 0, 0), Rgba(230, 225, 214, 255), Rgba(38, 38, 46, 128))
        val tint = hexToRgba(DAYLIGHT_COLORS.getValue(DaylightColorKey.NIGHT))
        val mixed = mixPalette(palette, tint, NIGHT_ALPHA)
        assertEquals(palette.size, mixed.size)
        assertEquals(palette[0], mixed[0])
        assertEquals(mixRgba(palette[1], tint, NIGHT_ALPHA), mixed[1])
        assertEquals(mixRgba(palette[2], tint, NIGHT_ALPHA), mixed[2])
        assertEquals(128, mixed[2].a)
        // 不改输入
        assertEquals(Rgba(230, 225, 214, 255), palette[1])
    }

    @Test
    fun lampGlowIsOffByDayAndBrighterInTheCenter() {
        val lamp = hexToRgba(DAYLIGHT_COLORS.getValue(DaylightColorKey.LAMP))
        assertNull(lampGlow(DayPhase.DAY, lamp))
        for (phase in listOf(DayPhase.DUSK, DayPhase.NIGHT)) {
            assertEquals(LampGlow(lamp, LAMP_GLOW_CENTER_ALPHA, LAMP_GLOW_RING_ALPHA), lampGlow(phase, lamp))
        }
        assertTrue(LAMP_GLOW_CENTER_ALPHA > LAMP_GLOW_RING_ALPHA)
        assertTrue(LAMP_GLOW_RING_ALPHA > 0)
    }

    @Test
    fun fixtureIsThirtySevenBySeventeenWithOneMainRoadAndSevenAlertCells() {
        val layout = fixtureLayout()
        assertEquals(listOf(37, 17), listOf(layout.width, layout.height))
        assertEquals(listOf(PixelCorridorRow(5, 36, 8)), layout.corridorRows)
        val alerts = layout.rooms.map { key(townAlertCell(it).x, townAlertCell(it).y) }.toSet()
        assertEquals(setOf("9,-1", "9,8", "17,-1", "25,-1", "25,8", "33,-1", "33,8"), alerts)
    }

    @Test
    fun treesAreLockedToTenCellsInRowMajorOrder() {
        val layout = fixtureLayout()
        val trees = townTreeCells(layout)
        assertEquals(
            listOf("0,0", "3,1", "29,4", "21,7", "13,10", "16,11", "2,12", "19,12", "5,13", "14,16"),
            trees.map { key(it.x, it.y) }
        )
        assertEquals(trees, townTreeCells(layout))
        // 按 y 再 x 升序
        assertEquals(trees, trees.sortedWith(compareBy({ it.y }, { it.x })))
    }

    @Test
    fun everyTreeIsOnMeadowOutsideAlertCellsAndMatchesAnIndependentRecount() {
        val layout = fixtureLayout()
        val alerts = layout.rooms.map { key(townAlertCell(it).x, townAlertCell(it).y) }.toSet()
        val trees = townTreeCells(layout)
        for (at in trees) {
            assertEquals(PIXEL_CELL_VOID, cellKind(layout, at.x, at.y), key(at.x, at.y))
            assertFalse(inRoom(layout, at.x, at.y), key(at.x, at.y))
            assertFalse(alerts.contains(key(at.x, at.y)), key(at.x, at.y))
            assertEquals(0, (at.x * 13 + at.y * 29) % 17, key(at.x, at.y))
        }
        // 与实现无关的独立重算：全部格里满足「镇外草地 ∧ 非「!」格 ∧ 哈希为 0」的集合
        val recomputed = ArrayList<String>()
        for (y in 0 until layout.height) {
            for (x in 0 until layout.width) {
                if (cellKind(layout, x, y) == PIXEL_CELL_VOID && !alerts.contains(key(x, y)) && (x * 13 + y * 29) % 17 == 0) {
                    recomputed.add(key(x, y))
                }
            }
        }
        assertEquals(trees.map { key(it.x, it.y) }, recomputed)
        assertTrue(recomputed.isNotEmpty())
        // 道路、广场与建筑格一律不是树
        assertFalse(isTownTreeCell(layout, 9, 8))
        assertFalse(isTownTreeCell(layout, 2, 8))
        assertFalse(isTownTreeCell(layout, 8, 3))
        assertFalse(isTownMeadow(layout, 2, 8))
        assertFalse(isTownMeadow(layout, 8, 3))
        assertFalse(isTownMeadow(layout, -1, 0))
    }

    @Test
    fun lampsAreLockedToSevenCellsAndSkipTheTreeCell() {
        val layout = fixtureLayout()
        val trees = townTreeCells(layout).map { key(it.x, it.y) }.toSet()
        val lamps = townLampCells(layout)
        assertEquals(listOf("5,7", "13,7", "29,7", "5,9", "13,9", "17,9", "29,9"), lamps.map { key(it.x, it.y) })
        assertEquals(lamps, townLampCells(layout))
        assertTrue(trees.contains("21,7"))
        assertFalse(lamps.any { it.x == 21 && it.y == 7 })
    }

    @Test
    fun everyLampIsOnMeadowBesideTheRoadAndMatchesAnIndependentRecount() {
        val layout = fixtureLayout()
        val alerts = layout.rooms.map { key(townAlertCell(it).x, townAlertCell(it).y) }.toSet()
        val treeKeys = townTreeCells(layout).map { key(it.x, it.y) }.toSet()
        val lamps = townLampCells(layout)
        for (at in lamps) {
            assertEquals(1, Math.abs(at.y - 8), key(at.x, at.y))
            assertTrue(at.x in 5..36, key(at.x, at.y))
            assertTrue(isTownMeadow(layout, at.x, at.y), key(at.x, at.y))
            assertFalse(alerts.contains(key(at.x, at.y)), key(at.x, at.y))
            assertFalse(treeKeys.contains(key(at.x, at.y)), key(at.x, at.y))
        }
        // 与实现无关的独立重算：每段 [x0, x0+5] 内取第一块「非建筑 / 非道路 / 非广场 / 非「!」/ 非树」的草地
        val recomputed = ArrayList<String>()
        for (y in listOf(7, 9)) {
            var x0 = 5
            while (x0 <= 36) {
                for (x in x0..minOf(36, x0 + TOWN_LAMP_COLUMN_STRIDE - 1)) {
                    val usable = cellKind(layout, x, y) == PIXEL_CELL_VOID && !alerts.contains(key(x, y)) && !treeKeys.contains(key(x, y))
                    if (usable) {
                        recomputed.add(key(x, y))
                        break
                    }
                }
                x0 += TOWN_LAMP_COLUMN_STRIDE
            }
        }
        assertEquals(lamps.map { key(it.x, it.y) }, recomputed)
        assertEquals(recomputed.size, recomputed.toSet().size)
        // 段 [17, 22] 北侧：17–20 是 room-a3、21 是树、22 是 room-b1，整段没有可立灯的草地
        assertTrue(recomputed.none { it.endsWith(",7") && it.substringBefore(',').toInt() in 17..22 })
        // 树与灯不共格
        assertTrue(lamps.none { treeKeys.contains(key(it.x, it.y)) })
        // 广场与建筑格不是装饰用地
        assertFalse(isTownMeadow(layout, 2, 8))
        assertEquals(PIXEL_CELL_OPEN_FLOOR, cellKind(layout, 2, 8))
        assertEquals(PIXEL_CELL_CORRIDOR, cellKind(layout, 10, 8))
    }

    @Test
    fun aLayoutWithoutRoadsHasNoLampsButMayHaveTrees() {
        val layout = fixtureLayout()
        val noRoad = PixelFloorLayout(
            rules = layout.rules,
            floorId = layout.floorId,
            width = layout.width,
            height = layout.height,
            rooms = emptyList(),
            corridorColumns = emptyList(),
            corridorRows = emptyList(),
            openArea = layout.openArea,
            openSeatCount = layout.openSeatCount,
            cells = layout.cells
        )
        assertTrue(townLampCells(noRoad).isEmpty())
        // 没有建筑就没有「!」格：原本被「!」占用的装饰用地 (9,-1) 在镇外，不计入；镇内哈希格全部可种树
        val alerts = layout.rooms.map { key(townAlertCell(it).x, townAlertCell(it).y) }.toSet()
        val freed = (0 until layout.height * layout.width).map { Cell(it % layout.width, it / layout.width) }
            .filter { isTownMeadow(layout, it.x, it.y) && alerts.contains(key(it.x, it.y)) && (it.x * 13 + it.y * 29) % 17 == 0 }
        assertEquals(townTreeCells(layout).size + freed.size, townTreeCells(noRoad).size)
    }

    @Test
    fun daylightTrackerRecomputesAtMostOnceAMinuteAndOnlyOnChange() {
        var now = 12 * 3_600_000L
        val reads = ArrayList<Long>()
        // 毫秒时间戳 → 档位 / 季节：按小时与 30 天一个月折算（规则仍是 phaseAtHour / seasonAtMonth）
        val tracker = DaylightTracker(DaylightClock { now }, { ms ->
            reads += ms
            val hour = (ms % 86_400_000L) / 3_600_000.0
            val month = ((ms / 86_400_000L) / 30L % 12L) + 1L
            DaylightState(phaseAtHour(hour), seasonAtMonth(month.toDouble()))
        })
        val noon = now
        assertEquals(DaylightState(DayPhase.DAY, Season.WINTER), tracker.current())
        assertEquals(listOf(noon), reads)
        // 首拍：分钟桶从这一拍起算，会读一次钟；档位与季节没变 → null
        assertNull(tracker.tick())
        assertEquals(listOf(noon, noon), reads)
        // 同一分钟内的后续各拍：不读钟、不返回新状态
        now = noon + 30_000L
        assertNull(tracker.tick())
        assertNull(tracker.tick())
        assertEquals(listOf(noon, noon), reads)
        // 跨到下一分钟才重算一次；档位与季节都没变仍返回 null
        now = noon + 60_000L
        assertNull(tracker.tick())
        assertEquals(listOf(noon, noon, noon + 60_000L), reads)
        // 进傍晚：返回新状态，之后的拍沿用
        now = 18 * 3_600_000L
        assertEquals(DaylightState(DayPhase.DUSK, Season.WINTER), tracker.tick())
        assertEquals(DaylightState(DayPhase.DUSK, Season.WINTER), tracker.current())
        // 只变季节也返回新状态（第 60 天 → 3 月 → 春，正午 → 白天）
        now = 60L * 86_400_000L + 12 * 3_600_000L
        assertEquals(DaylightState(DayPhase.DAY, Season.SPRING), tracker.tick())
        // 时钟回拨到更早的另一分钟也算新的一分钟
        now = 3 * 3_600_000L
        assertEquals(DaylightState(DayPhase.NIGHT, Season.WINTER), tracker.tick())
        assertEquals(6, reads.size)
    }
}
