package work.keepwriting.core

import java.time.Instant
import java.time.ZoneId

/**
 * 农场收获纯逻辑（pixel-town-harvest，对齐 Electron src/renderer/pixel/farm-harvest.ts）：可通行格与出生格、
 * 可收获 / 隐藏判定、出货箱今天与昨天计数、相邻交互候选；另含 Android 点按寻路 [planFarmPath] 与本机已收获标记的解析 / 序列化。
 * 纯逻辑：当前时刻全部来自注入的 now，不读系统时钟、不写日志；任务的标题、目标、正文等一律不读取，文案由 I18n 负责。
 *
 * 几何来自 [buildFarmLayout]；各垄的作物与 farmLayout.plots 同序对位（[orderedFarmPlots] 的结果），与绘制 / 热区同一口径。
 */

// —— 时长与化身 ——

/** 未收获的成熟作物自有效更新时间起保留的时长：now 不早于 updatedAt + 3 天即自动入箱（隐藏、不可收获）。 */
const val HARVEST_AUTOBIN_MS = 3 * 86_400_000L
/** 本机已收获标记的保留时长：now - updatedAt >= 30 天即淘汰（此时作物早已自动入箱，显示不变）。 */
const val HARVEST_KEEP_MS = 30 * 86_400_000L
const val HARVEST_AUTOBIN_DAYS = 3
const val HARVEST_KEEP_DAYS = 30

/** 农场化身的朝向（四个方向）。 */
enum class FarmFacing { DOWN, UP, LEFT, RIGHT }

/** 农场化身的出生格：菜园行之后那条走道行的 x=1，朝下；每次进入农场都从这里出发。 */
val FARM_SPAWN: Cell = Cell(1, 2)
val FARM_SPAWN_FACING: FarmFacing = FarmFacing.DOWN

/** 朝向走一格的方向增量。 */
val FARM_STEP: Map<FarmFacing, Cell> = mapOf(
    FarmFacing.DOWN to Cell(0, 1),
    FarmFacing.UP to Cell(0, -1),
    FarmFacing.LEFT to Cell(-1, 0),
    FarmFacing.RIGHT to Cell(1, 0)
)

/** 键盘方向键 / WASD（大小写不敏感；也接受 e.code 形态的 KeyW/A/S/D）到朝向的映射；其它键返回 null。 */
fun farmFacingForKey(key: String): FarmFacing? = when (key) {
    "ArrowDown", "KeyS", "s", "S" -> FarmFacing.DOWN
    "ArrowUp", "KeyW", "w", "W" -> FarmFacing.UP
    "ArrowLeft", "KeyA", "a", "A" -> FarmFacing.LEFT
    "ArrowRight", "KeyD", "d", "D" -> FarmFacing.RIGHT
    else -> null
}

// —— 作物对位 ——

/** 一株作物在农场里的位置：私聊菜园的作物 roomId 为 null，否则是某群垄上的任务。 */
data class FarmCropEntry(val crop: FarmCrop, val cell: Cell, val roomId: String?)

/**
 * 全部作物的身份与格坐标（菜园先、再按 farmLayout.plots 的顺序各垄）：
 * 第 i 垄的第 j 格是第 i 群（[orderedFarmPlots] 同序）的第 j 株。
 */
fun farmCropEntries(farmLayout: FarmLayout, plots: List<FarmPlot>, farm: FarmCrops): List<FarmCropEntry> {
    val out = ArrayList<FarmCropEntry>()
    for ((index, crop) in farm.garden.withIndex()) {
        val cell = farmLayout.garden.crops.getOrNull(index) ?: continue
        out.add(FarmCropEntry(crop, cell, null))
    }
    for ((index, row) in farmLayout.plots.withIndex()) {
        val plot = plots.getOrNull(index) ?: continue
        for ((cropIndex, cell) in row.crops.withIndex()) {
            val crop = plot.crops.getOrNull(cropIndex) ?: continue
            out.add(FarmCropEntry(crop, cell, row.roomId))
        }
    }
    return out
}

// —— 可通行格 ——

private fun cellKey(cell: Cell): String = "${cell.x},${cell.y}"

/** 不可通行的格（"x,y" 键）：农舍、出货箱、所有木牌、土垄（含作物与果树）、菜园土垄与空田。 */
fun farmBlockedCells(farmLayout: FarmLayout): Set<String> {
    val blocked = HashSet<String>()
    blocked.add(cellKey(farmLayout.house))
    blocked.add(cellKey(farmLayout.bin))
    for (row in farmLayout.plots) {
        blocked.add(cellKey(row.sign))
        for (cell in row.soil) blocked.add(cellKey(cell))
    }
    for (cell in farmLayout.garden.soil) blocked.add(cellKey(cell))
    for (cell in farmLayout.emptyField ?: emptyList()) blocked.add(cellKey(cell))
    return blocked
}

/** 农场化身能否站到某一格：地界内且不是不可通行格。 */
fun farmWalkable(farmLayout: FarmLayout, cell: Cell): Boolean {
    if (cell.x < 0 || cell.y < 0 || cell.x >= farmLayout.width || cell.y >= farmLayout.height) return false
    return cellKey(cell) !in farmBlockedCells(farmLayout)
}

/** 按朝向走一格：目标格可通行则移动，否则原地不动（不点击寻路）。 */
fun farmStep(farmLayout: FarmLayout, cell: Cell, facing: FarmFacing): Cell {
    val step = FARM_STEP.getValue(facing)
    val next = Cell(cell.x + step.x, cell.y + step.y)
    return if (farmWalkable(farmLayout, next)) next else cell
}

/**
 * Android 点按寻路（没有键盘方向键）：从 from 到 to 的最短路径（格数最少），广度优先、邻格固定按上 / 右 / 下 / 左扩展，
 * 只经过可通行格；返回不含起点的格序列，终点不可通行或不可达时为空列表。from 与 to 相同也是空列表。
 */
fun planFarmPath(farmLayout: FarmLayout, from: Cell, to: Cell): List<Cell> {
    if (from == to) return emptyList()
    if (!farmWalkable(farmLayout, to)) return emptyList()
    val blocked = farmBlockedCells(farmLayout)
    fun walkable(cell: Cell): Boolean =
        cell.x >= 0 && cell.y >= 0 && cell.x < farmLayout.width && cell.y < farmLayout.height && cellKey(cell) !in blocked
    if (!walkable(from)) return emptyList()
    val order = listOf(FarmFacing.UP, FarmFacing.RIGHT, FarmFacing.DOWN, FarmFacing.LEFT)
    val previous = HashMap<Cell, Cell?>()
    previous[from] = null
    val queue = ArrayDeque<Cell>()
    queue.add(from)
    while (queue.isNotEmpty()) {
        val current = queue.removeFirst()
        if (current == to) break
        for (facing in order) {
            val step = FARM_STEP.getValue(facing)
            val next = Cell(current.x + step.x, current.y + step.y)
            if (previous.containsKey(next) || !walkable(next)) continue
            previous[next] = current
            queue.add(next)
        }
    }
    if (!previous.containsKey(to)) return emptyList()
    val path = ArrayList<Cell>()
    var cursor: Cell? = to
    while (cursor != null && cursor != from) {
        path.add(cursor)
        cursor = previous[cursor]
    }
    return path.asReversed()
}

// —— 可收获与隐藏 ——

/** 一株作物相对收获的状态：非 done 没有收获入口；done 时本机已标记 → MARKED，now 不早于 updatedAt + 3 天 → AUTOBIN，否则可收获。 */
enum class CropHarvestState { NONE, HARVESTABLE, MARKED, AUTOBIN }

fun cropHarvestState(crop: FarmCrop, harvested: Set<String>, now: Long): CropHarvestState {
    if (crop.status != "done") return CropHarvestState.NONE
    if (crop.id in harvested) return CropHarvestState.MARKED
    return if (now >= crop.updatedAt + HARVEST_AUTOBIN_MS) CropHarvestState.AUTOBIN else CropHarvestState.HARVESTABLE
}

data class FarmHarvestView(
    /** 可收获的 task id。 */
    val harvestable: Set<String>,
    /** 从画布 / 热区隐藏的 task id：本机已标记或已自动入箱；土垄与几何保留。 */
    val hidden: Set<String>,
    /** 已自动入箱的 task id（hidden 的子集）。 */
    val autobinned: Set<String>
)

/** 全部作物（群垄与菜园）的收获视图。 */
fun farmHarvestView(farm: FarmCrops, harvested: Set<String>, now: Long): FarmHarvestView {
    val harvestable = HashSet<String>()
    val hidden = HashSet<String>()
    val autobinned = HashSet<String>()
    fun visit(crop: FarmCrop) {
        when (cropHarvestState(crop, harvested, now)) {
            CropHarvestState.HARVESTABLE -> harvestable.add(crop.id)
            CropHarvestState.MARKED -> hidden.add(crop.id)
            CropHarvestState.AUTOBIN -> {
                hidden.add(crop.id)
                autobinned.add(crop.id)
            }
            CropHarvestState.NONE -> Unit
        }
    }
    for (plot in farm.plots) for (crop in plot.crops) visit(crop)
    for (crop in farm.garden) visit(crop)
    return FarmHarvestView(harvestable, hidden, autobinned)
}

/** 本机已收获标记是否仍在保留期内（now - updatedAt < 30 天）；满 30 天即淘汰。 */
fun harvestMarkKept(updatedAt: Long, now: Long): Boolean = now - updatedAt < HARVEST_KEEP_MS

/**
 * 本机已收获标记（{ taskId: 收获时刻的 updatedAt 毫秒 }）。解析只保留键非空且不超过 512 字符、值为非负有限整数、
 * 且仍在保留期内（[harvestMarkKept]）的条目；畸形条目整项跳过，raw 不是对象按空。纯逻辑：读取后调用方可按保留期淘汰后回写。
 */
fun parseHarvestMarks(raw: Json.Value?, now: Long): Map<String, Long> {
    val out = LinkedHashMap<String, Long>()
    val obj = raw as? Json.Value.Object ?: return out
    for ((key, value) in obj.members) {
        val updatedAt = harvestMarkTime(value) ?: continue
        if (key.isEmpty() || key.length > HARVEST_MARK_ID_MAX_LENGTH) continue
        if (!harvestMarkKept(updatedAt, now)) continue
        out[key] = updatedAt
    }
    return out
}

/** 本机已收获标记里 task id 的长度上限。 */
const val HARVEST_MARK_ID_MAX_LENGTH = 512

private fun harvestMarkTime(value: Json.Value?): Long? {
    val text = (value as? Json.Value.NumberValue)?.raw ?: return null
    val d = text.toDoubleOrNull() ?: return null
    if (d.isNaN() || d.isInfinite() || d < 0) return null
    val asLong = d.toLong()
    if (asLong.toDouble() != d) return null
    return asLong
}

/** 本机已收获标记写回存储的形态：键按码点升序，值是收获时刻的 updatedAt 毫秒；非法条目不写。 */
fun serializeHarvestMarks(marks: Map<String, Long>): Json.Value.Object {
    val members = LinkedHashMap<String, Json.Value>()
    for (key in marks.keys.sortedWith(::codepointCompare)) {
        val updatedAt = marks.getValue(key)
        if (key.isEmpty() || key.length > HARVEST_MARK_ID_MAX_LENGTH || updatedAt < 0) continue
        members[key] = jsonLong(updatedAt)
    }
    return Json.Value.Object(members)
}

// —— 出货箱计数 ——

private fun dayKeyOf(date: java.time.LocalDate): String = "${date.year}-${date.monthValue - 1}-${date.dayOfMonth}"

/** 某一时刻在注入时区的本地日历日键（年、月（0 起）、日，与 Electron 的 Date.getMonth 口径一致）；只作内部对键，不用于显示。 */
fun farmLocalDayKey(t: Long, zone: ZoneId): String = dayKeyOf(Instant.ofEpochMilli(t).atZone(zone).toLocalDate())

/** 某一时刻前一天的本地日历日键：由 java.time 处理跨月与跨年。 */
fun farmPreviousDayKey(t: Long, zone: ZoneId): String = dayKeyOf(Instant.ofEpochMilli(t).atZone(zone).toLocalDate().minusDays(1))

data class BinCount(val species: String, val count: Int)

data class FarmBinCounts(
    val today: List<BinCount>,
    val yesterday: List<BinCount>
)

/**
 * 出货箱计数：done 作物按有效 updatedAt 的本地日历日归入今天或昨天，按固定种类顺序（[CROP_SPECIES]）只列 count>0 的种类。
 * 只由任务数据推导，不看本机收获标记（清除标记后计数不变）。
 */
fun farmBinCounts(farm: FarmCrops, now: Long, zone: ZoneId): FarmBinCounts {
    val today = farmLocalDayKey(now, zone)
    val yesterday = farmPreviousDayKey(now, zone)
    val todayCounts = HashMap<String, Int>()
    val yesterdayCounts = HashMap<String, Int>()
    fun visit(crop: FarmCrop) {
        if (crop.status != "done") return
        val day = farmLocalDayKey(crop.updatedAt, zone)
        val target = when (day) {
            today -> todayCounts
            yesterday -> yesterdayCounts
            else -> return
        }
        target[crop.species] = (target[crop.species] ?: 0) + 1
    }
    for (plot in farm.plots) for (crop in plot.crops) visit(crop)
    for (crop in farm.garden) visit(crop)
    fun list(counts: Map<String, Int>): List<BinCount> =
        CROP_SPECIES.mapNotNull { species -> counts[species]?.takeIf { it > 0 }?.let { BinCount(species, it) } }
    return FarmBinCounts(today = list(todayCounts), yesterday = list(yesterdayCounts))
}

// —— 相邻交互候选 ——

/** 农场化身可交互的对象：可收获的成熟作物，或出货箱。 */
sealed class FarmInteractable {
    /** 候选对象所在的格。 */
    abstract val cell: Cell

    data class Harvest(val taskId: String, override val cell: Cell, val crop: FarmCrop) : FarmInteractable()
    data class Bin(override val cell: Cell) : FarmInteractable()
}

/**
 * 农场化身四邻格里可交互的对象：可收获的成熟作物与出货箱，按 y 升序、x 升序、id 码点序
 * （出货箱的 id 视为空串，排在同格之前；出货箱格与作物格不会重合）。隐藏的作物（已标记 / 自动入箱）与相邻的其它作物不算。
 */
fun farmAdjacentInteractables(
    farmLayout: FarmLayout,
    plots: List<FarmPlot>,
    farm: FarmCrops,
    harvested: Set<String>,
    now: Long,
    avatar: Cell
): List<FarmInteractable> {
    val neighbors = listOf(
        Cell(avatar.x, avatar.y - 1),
        Cell(avatar.x + 1, avatar.y),
        Cell(avatar.x, avatar.y + 1),
        Cell(avatar.x - 1, avatar.y)
    )
    val byCell = HashMap<String, FarmCropEntry>()
    for (entry in farmCropEntries(farmLayout, plots, farm)) byCell[cellKey(entry.cell)] = entry
    val out = ArrayList<FarmInteractable>()
    for (cell in neighbors) {
        if (cell.x == farmLayout.bin.x && cell.y == farmLayout.bin.y) out.add(FarmInteractable.Bin(farmLayout.bin))
        val entry = byCell[cellKey(cell)]
        if (entry != null && cropHarvestState(entry.crop, harvested, now) == CropHarvestState.HARVESTABLE) {
            out.add(FarmInteractable.Harvest(entry.crop.id, cell, entry.crop))
        }
    }
    fun idOf(item: FarmInteractable): String = (item as? FarmInteractable.Harvest)?.taskId ?: ""
    return out.sortedWith(
        compareBy<FarmInteractable> { it.cell.y }
            .thenBy { it.cell.x }
            .thenComparator { a, b -> codepointCompare(idOf(a), idOf(b)) }
    )
}
