package work.keepwriting.core

/**
 * 家具摆放（对齐 Electron draw-floor 的 ROOM_FURNITURE_RULES 与 allocate）。家具是纯装饰层：
 * 只读已产出的布局，不改场景、工位格、访客位与可走性，摆放计算不读视口。
 *
 * 规则顺序即保留优先级（从高到低）：绿植、沙发、目标条、便签墙、工位桌与显示器、白板；
 * 所以放不下时按 白板 → 显示器与工位桌 → 便签墙 → 目标条 → 沙发 → 绿植 的顺序省略。
 * 一组内的每一格都须通过 free 检查且未被先前落定的家具占用才整组落定（先判定后渲染），
 * 任一格不通过则整组省略、一格也不占。
 */
data class PixelFurniture(val id: String, val x: Int, val y: Int, val tile: String)

object PixelFurniturePlacer {
    /** 瓦片 id：渲染层在前面加 `tile.` 前缀后到帧清单取图。 */
    const val TILE_DESK = "desk"
    const val TILE_MONITOR = "monitor"
    const val TILE_WHITEBOARD = "whiteboard"
    const val TILE_PLANT = "plant"
    const val TILE_SOFA = "sofa"
    const val TILE_STICKY_WALL = "sticky-wall"
    const val TILE_GOAL_BAR = "goal-bar"

    const val ID_PLANT = "plant"
    const val ID_SOFA = "sofa"
    const val ID_GOAL_BAR = "goal-bar"
    const val ID_STICKY_WALL = "sticky-wall"
    const val ID_SEAT_DESK = "seat-desk"
    const val ID_WHITEBOARD = "whiteboard"
    const val ID_OPEN_SEAT_DESK = "open-seat-desk"

    /** 候选目标格与画在该格的瓦片 id。 */
    private data class Target(val x: Int, val y: Int, val tile: String)

    /** 一条规则：候选目标按不可分割的组给出（单件家具一格，工位桌与显示器两格）。 */
    private data class Rule(val id: String, val groups: List<List<Target>>)

    private fun inRect(x: Int, y: Int, rect: PixelRect): Boolean =
        x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height

    private fun target(x: Int, y: Int, tile: String) = Target(x, y, tile)

    /** 一个座位的工位桌与显示器：工位桌在座位正下方一格、显示器在桌右侧一格（房间工位与开放区座位共用）。 */
    private fun seatDeskPair(seatX: Int, seatY: Int): List<Target> =
        listOf(target(seatX, seatY + 1, TILE_DESK), target(seatX + 1, seatY + 1, TILE_MONITOR))

    /** 房间家具规则，列表顺序即优先级（从高到低）。 */
    private fun roomRules(room: PixelRoomBox): List<Rule> {
        val interior = room.interior
        val right = interior.x + interior.width - 1
        val bottom = interior.y + interior.height - 1
        return listOf(
            // 绿植：房间内部右下
            Rule(ID_PLANT, listOf(listOf(target(right, bottom, TILE_PLANT)))),
            // 沙发：房间内部左下
            Rule(ID_SOFA, listOf(listOf(target(interior.x, bottom, TILE_SOFA)))),
            // 目标条：门同列的内部顶行
            Rule(ID_GOAL_BAR, listOf(listOf(target(room.door.x, interior.y, TILE_GOAL_BAR)))),
            // 便签墙：房间内部右上
            Rule(ID_STICKY_WALL, listOf(listOf(target(right, interior.y, TILE_STICKY_WALL)))),
            // 工位桌与显示器：每个工位格正下方一格工位桌、桌右侧一格显示器
            Rule(ID_SEAT_DESK, room.seats.map { seatDeskPair(it.x, it.y) }),
            // 白板：房间内部左上
            Rule(ID_WHITEBOARD, listOf(listOf(target(interior.x, interior.y, TILE_WHITEBOARD))))
        )
    }

    /**
     * 按保留优先级逐组分配格子：一组内的每一格都须通过 free 检查且未被占用才整组落定，
     * 落定时逐格放置并标记占用；任一格不通过则整组省略、一格也不占。返回顺序即落定顺序。
     */
    private fun allocate(rules: List<Rule>, free: (Target) -> Boolean): List<PixelFurniture> {
        val occupied = HashSet<Pair<Int, Int>>()
        val placed = ArrayList<PixelFurniture>()
        for (rule in rules) {
            for (group in rule.groups) {
                if (!group.all { target -> free(target) && (target.x to target.y) !in occupied }) continue
                for (target in group) {
                    occupied.add(target.x to target.y)
                    placed.add(PixelFurniture(id = rule.id, x = target.x, y = target.y, tile = target.tile))
                }
            }
        }
        return placed
    }

    /** 按房间规则分配一间房的家具：目标格须在房间内部且不是门格，已被更高优先级家具占用的省略。 */
    fun placeRoom(room: PixelRoomBox): List<PixelFurniture> {
        val interior = room.interior
        val door = room.door
        return allocate(roomRules(room)) { target ->
            inRect(target.x, target.y, interior) && !(target.x == door.x && target.y == door.y)
        }
    }

    /**
     * 开放工位区的家具：每个开放区座位正下方一格工位桌、桌右侧一格显示器（与房间工位同一对规则），
     * 两格都须落在开放区内且未被占用，否则整对跳过；不画房间专属家具。没有开放区时为空。
     */
    fun placeOpenArea(layout: PixelFloorLayout): List<PixelFurniture> {
        val area = layout.openArea ?: return emptyList()
        val groups = ArrayList<List<Target>>()
        for (index in 0 until layout.openSeatCount) {
            val seat = layout.openAreaSeat(index) ?: continue
            groups.add(seatDeskPair(seat.x, seat.y))
        }
        return allocate(listOf(Rule(ID_OPEN_SEAT_DESK, groups))) { target -> inRect(target.x, target.y, area) }
    }
}
