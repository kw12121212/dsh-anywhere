package work.keepwriting.core

/**
 * 空闲踱步（scene-spec 的 states-idle-stroll，变更 electron-office-idle-stroll）：无状态的确定性规则、
 * 按规格参数推出的已摆放家具格与允许踱步的格。对齐 Electron src/main/scene/idle-stroll.ts。
 *
 * 踱步位置不另存字段：每个 tick 由 botId、段序号与 tick 重新算出是否起步、方向与步数，不读墙钟与随机数（model-scene-purity）。
 * 家具格与渲染层 [PixelFurniturePlacer] 是同一套规则：这里直接复用它算出的格子（Electron 侧另有一份并由单测锁定一致性）；
 * 家具只影响踱步的允许格，不改变寻路可走性（layout-walkable）。
 */

private const val RULE_ID = "states-idle-stroll"

/** 实现支持的家具参数取值：规格写成别的写法即硬失败，不静默沿用。 */
const val IDLE_STROLL_FURNITURE_ORDER = "plant,sofa,goal-bar,sticky-wall,seat-desk,whiteboard"
const val IDLE_STROLL_FURNITURE_PLACEMENT =
    "plant@interior.bottom-right;sofa@interior.bottom-left;goal-bar@door.x,interior.top;sticky-wall@interior.top-right;seat-desk@seat(seat.x,seat.y+1)+monitor(seat.x+1,seat.y+1);whiteboard@interior.top-left"
const val IDLE_STROLL_FURNITURE_FIT = "inside-room-interior-not-door;priority-first-come;already-occupied-omitted;seat-desk-pair-both-or-none"
const val IDLE_STROLL_FURNITURE_EFFECT = "exclude-placed-furniture-cells-from-stroll-only"

/** 踱步规则用到的规格参数，构造时一次性从场景规格读取。 */
data class IdleStrollRules(
    /** 多少 tick 为一段。 */
    val intervalTicks: Int,
    val minSteps: Int,
    val maxSteps: Int,
    /** 方向表：哈希的 directionShift 位段对表长取模得到踱步方向。 */
    val directionOrder: List<String>,
    val directionShift: Int,
    val stepsShift: Int,
    /** 广场踱步离自己工位的最大曼哈顿距离。 */
    val openAreaRadius: Int
)

private fun positiveParam(spec: SceneSpec, param: String): Int {
    val value = spec.int("states", RULE_ID, param)
    if (value < 1) throw SceneSpecError("场景规格规则 $RULE_ID 的参数 $param 必须是正整数，实际为 $value")
    return value
}

private fun nonNegativeParam(spec: SceneSpec, param: String): Int {
    val value = spec.int("states", RULE_ID, param)
    if (value < 0) throw SceneSpecError("场景规格规则 $RULE_ID 的参数 $param 不能为负，实际为 $value")
    return value
}

/** 从场景规格读出踱步规则；哈希、编码、起步奇偶、方向表与家具参数只支持登记的取值，取值改成实现没跟上是硬失败。 */
fun readIdleStrollRules(spec: SceneSpec): IdleStrollRules {
    fun supported(param: String, expected: String): Unit = spec.assertSupported("states", RULE_ID, param, expected)
    supported("hash", "fnv1a32")
    supported("hashEncoding", "utf8")
    supported("hashInput", "botId:segmentIndex")
    supported("startParity", "even")
    supported("furnitureOrder", IDLE_STROLL_FURNITURE_ORDER)
    supported("furniturePlacement", IDLE_STROLL_FURNITURE_PLACEMENT)
    supported("furnitureFit", IDLE_STROLL_FURNITURE_FIT)
    supported("furnitureEffect", IDLE_STROLL_FURNITURE_EFFECT)
    val intervalTicks = positiveParam(spec, "intervalTicks")
    val minSteps = positiveParam(spec, "minSteps")
    val maxSteps = positiveParam(spec, "maxSteps")
    if (maxSteps < minSteps) throw SceneSpecError("场景规格规则 $RULE_ID 的 maxSteps 不能小于 minSteps，实际为 $maxSteps 与 $minSteps")
    val directionShift = nonNegativeParam(spec, "directionShift")
    val stepsShift = nonNegativeParam(spec, "stepsShift")
    for ((param, value) in listOf("directionShift" to directionShift, "stepsShift" to stepsShift)) {
        if (value > 31) throw SceneSpecError("场景规格规则 $RULE_ID 的参数 $param 必须在 0 到 31 之间，实际为 $value")
    }
    val openAreaRadius = nonNegativeParam(spec, "openAreaRadius")
    val directionOrder = parseDirectionList(spec.list("states", RULE_ID, "directionOrder"), "$RULE_ID.directionOrder")
    if (directionOrder.size != 4 || directionOrder.toSet().size != 4) {
        throw SceneSpecError("场景规格规则 $RULE_ID 的 directionOrder 必须是 up、right、down、left 各一次，实际为 ${directionOrder.joinToString(",")}")
    }
    return IdleStrollRules(
        intervalTicks = intervalTicks,
        minSteps = minSteps,
        maxSteps = maxSteps,
        directionOrder = directionOrder,
        directionShift = directionShift,
        stepsShift = stepsShift,
        openAreaRadius = openAreaRadius
    )
}

/** 某 Bot 在某个 tick 的踱步计划：全部由 botId 与 tick 决定，同一输入恒有同一结果。 */
data class StrollPlan(
    /** 段序号 = floor(tick / intervalTicks)。 */
    val segment: Int,
    /** fnv1a32(botId + ":" + 段序号)。 */
    val hash: Long,
    /** 本段是否起步：哈希为偶数才起步。 */
    val starts: Boolean,
    /** 本 tick 是否是踱步 tick：起步，且 tick % intervalTicks 小于本段步数。 */
    val walking: Boolean,
    val direction: String,
    /** 本段步数：minSteps 加哈希 stepsShift 位段对（maxSteps - minSteps + 1）取模。 */
    val steps: Int
)

fun strollPlan(rules: IdleStrollRules, botId: String, tick: Int): StrollPlan {
    val segment = Math.floorDiv(tick, rules.intervalTicks)
    val hash = fnv1a32("$botId:$segment")
    val starts = hash % 2 == 0L
    val steps = rules.minSteps + ((hash ushr rules.stepsShift) % (rules.maxSteps - rules.minSteps + 1)).toInt()
    val direction = rules.directionOrder[((hash ushr rules.directionShift) % rules.directionOrder.size).toInt()]
    return StrollPlan(
        segment = segment,
        hash = hash,
        starts = starts,
        walking = starts && tick % rules.intervalTicks < steps,
        direction = direction,
        steps = steps
    )
}

/** 一间房已摆放的家具格：与 [PixelFurniturePlacer.placeRoom] 同一套规则（furnitureFit=inside-room-interior-not-door 等）。 */
fun roomFurnitureCells(room: PixelRoomBox): List<Cell> = PixelFurniturePlacer.placeRoom(room).map { Cell(it.x, it.y) }

/** 开放工位区已摆放的家具格：每个开放区座位正下方一格工位桌加桌右侧一格显示器，两格都须落在开放区内。 */
fun openAreaFurnitureCells(layout: PixelFloorLayout): List<Cell> = PixelFurniturePlacer.placeOpenArea(layout).map { Cell(it.x, it.y) }

private fun sameCell(a: Cell, b: Cell): Boolean = a.x == b.x && a.y == b.y

private fun inRect(cell: Cell, rect: PixelRect): Boolean =
    cell.x >= rect.x && cell.x < rect.x + rect.width && cell.y >= rect.y && cell.y < rect.y + rect.height

/**
 * 建筑内允许踱步的格：目标房间内部的地板格，排除该房间全部工位、访客位所在的内部顶行与已摆放的家具格。
 * 踱步资格里的「上一拍在允许格」也用它判断。
 */
fun isStrollAllowedRoomCell(room: PixelRoomBox, cell: Cell): Boolean {
    if (!inRect(cell, room.interior)) return false
    if (cell.y == room.interior.y) return false
    if (room.seats.any { it.x == cell.x && it.y == cell.y }) return false
    return roomFurnitureCells(room).none { sameCell(it, cell) }
}

/**
 * 广场允许踱步的格：开放区内距自己工位曼哈顿距离不超过半径的格，排除全部开放工位（Bot 与 Agent）与已摆放的广场家具格。
 * 没有工位（seat 为 null）的 Bot 没有允许格。
 */
fun isStrollAllowedOpenCell(layout: PixelFloorLayout, seat: Cell?, cell: Cell, radius: Int): Boolean {
    if (seat == null || !inRect(cell, layout.openArea) || manhattan(cell, seat) > radius) return false
    for (index in 0 until layout.openSeatCount) {
        val openSeat = openAreaSeat(layout, index)
        if (openSeat != null && sameCell(openSeat, cell)) return false
    }
    return openAreaFurnitureCells(layout).none { sameCell(it, cell) }
}
