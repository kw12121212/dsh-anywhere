package work.keepwriting.core

import kotlin.math.abs

/**
 * 环境生物（场景规格 ambient 分区：ambient-spawn、ambient-anchors、ambient-behavior、ambient-collision；
 * pixel-office-ambient-actors）。对齐 Electron src/main/scene/ambient.ts。
 *
 * 纯装饰的猫、狗、鸟、蝴蝶由小镇规模确定性派生，记录在场景的 ambient 数组，
 * 不进入 Bot 的占用表、寻路与冲突结算，只单向让行村民与其它生物。与空闲踱步同样不读墙钟与随机数：
 * 巡游方向取自生物 id 与步序号的 FNV-1a 哈希。长椅格、树格与路灯格也在这里按规格参数推出。
 */

/** 地形名对应的格种类：道路、广场开放区、草地（镇内的 CELL_VOID）。 */
val AMBIENT_TERRAIN_KINDS: Map<String, Byte> = mapOf(
    "corridor" to PIXEL_CELL_CORRIDOR,
    "open-floor" to PIXEL_CELL_OPEN_FLOOR,
    "meadow" to PIXEL_CELL_VOID
)
val AMBIENT_SPECIES: List<String> = listOf("bird", "butterfly", "cat", "dog")
val AMBIENT_BEHAVIORS: List<String> = listOf("stationary", "patrol")
private val DIRECTION_NAMES: List<String> = listOf("up", "right", "down", "left")
private val DELTAS: Map<String, Cell> = mapOf(
    "up" to Cell(0, -1),
    "right" to Cell(1, 0),
    "down" to Cell(0, 1),
    "left" to Cell(-1, 0)
)

/** 场景里一条环境生物的记录，字段集合固定为这五项；cell 为 null 表示本 tick 不显示（被村民挤走且无处可让）。 */
data class SceneAmbient(
    val id: String,
    val species: String,
    val cell: Cell?,
    val facing: String,
    val moving: Boolean
)

/** 由小镇布局派生出的一只生物：锚点、行为与允许地形。没有合法锚点的生物不派生。 */
data class AmbientCreature(
    val id: String,
    val species: String,
    val anchor: Cell,
    val behavior: String,
    val terrains: List<String>,
    val radius: Int
)

data class AmbientRules(
    val plazaCreatures: List<String>,
    val blockSpeciesCycle: List<String>,
    val directionOrder: List<String>,
    /** hashInput 的两个部分怎样拼：生物 id 是否在前，以及中间的单字符分隔符。 */
    val hashIdFirst: Boolean,
    val hashSeparator: String,
    val facingDefault: String,
    val stepIntervalTicks: Int,
    val relocateOrder: List<String>,
    val lampColumnStride: Int,
    val treeHashX: Int,
    val treeHashY: Int,
    val treeHashModulus: Int,
    val behaviorOf: Map<String, String>,
    val terrainsOf: Map<String, List<String>>,
    val radiusOf: Map<String, Int>
)

private fun isSpecies(value: String): Boolean = value in AMBIENT_SPECIES

/** 实现只支持的取值（逐项相等断言）：规格改成别的取值时抛 SceneSpecError，不静默沿用。 */
private val AMBIENT_FIXED: Map<String, Map<String, String>> = linkedMapOf(
    "ambient-spawn" to linkedMapOf("array" to "ambient", "arrayOrder" to "codepoint-asc", "blockScope" to "blocks-with-rooms"),
    "ambient-anchors" to linkedMapOf(
        "alertCell" to "room.x+floor((room.width-1)/2),room.y-1",
        "benchCells" to "openArea.x+1,openArea.bottom;openArea.x+width-2,openArea.bottom",
        "birdAnchor" to "nearest-tree-to-plaza-centre-tie-y-x-else-plaza-centre",
        "blockAnchor" to "corridorColumns[i].x,corridorRows[0].y",
        "butterflyAnchor" to "nearest-meadow-to-block-anchor-tie-y-x-else-none",
        "catAnchor" to "bench0-right-if-inside-open-area-else-plaza-centre",
        "lampCells" to "corridor-rows-both-sides-first-meadow-not-alert-not-tree",
        "treeCells" to "town-cell-void-and-(x*treeHashX+y*treeHashY)%treeHashModulus==0-not-alert"
    ),
    "ambient-behavior" to linkedMapOf(
        "birdRadius" to "2",
        "birdTerrain" to "meadow",
        "butterflyRadius" to "4",
        "butterflyTerrain" to "meadow",
        "catRadius" to "2",
        "catTerrain" to "open-floor",
        "dogRadius" to "6",
        "dogTerrain" to "corridor,open-floor,meadow",
        "encoding" to "utf8",
        "hash" to "fnv1a32"
    ),
    "ambient-collision" to linkedMapOf(
        "order" to "ambient-id-codepoint-asc",
        "previousMissing" to "place-at-anchor-no-move",
        "relocateFallback" to "cell-null-then-return-to-anchor-if-free",
        "relocateSearch" to "allowed-cells-by-manhattan-then-y-then-x-asc",
        "sameTickGuard" to "prev.tick<tick-else-copy-prev",
        "staleCell" to "return-to-anchor-if-not-allowed",
        "yield" to "stay-if-target-occupied-by-bot-agent-ambient-bench-tree-lamp-or-out-of-terrain"
    )
)

private val HASH_INPUT = Regex("""^(ambientId|stepIndex)([^A-Za-z])(ambientId|stepIndex)$""")

/**
 * 读出并校验 ambient 分区的全部参数。可以按规格配置的只有：广场与街区的物种表、方向表（四个方向各一次的任意排列）、
 * hashInput（两部分与中间的单字符分隔符）、facingDefault、步长与路灯步长、树哈希的三个整数。
 */
fun readAmbientRules(spec: SceneSpec): AmbientRules {
    for ((id, params) in AMBIENT_FIXED) {
        for ((param, expected) in params) {
            val actual = if (Regex("^\\d+$").matches(expected)) spec.int("ambient", id, param).toString() else spec.string("ambient", id, param)
            if (actual != expected) throw SceneSpecError("场景规格规则 $id 的参数 $param 只支持 $expected，实际为 $actual")
        }
    }
    fun speciesList(id: String, param: String): List<String> {
        val values = spec.list("ambient", id, param)
        if (values.any { !isSpecies(it) }) throw SceneSpecError("场景规格规则 $id 的参数 $param 含未知物种，实际为 ${values.joinToString(",")}")
        return values.filter(::isSpecies)
    }
    // 方向表：up、right、down、left 各出现一次，顺序由规格决定（哈希对表长取模取方向）。
    fun directionListOf(id: String, param: String): List<String> {
        val dirs = spec.list("ambient", id, param)
        if (dirs.size != 4 || DIRECTION_NAMES.any { name -> dirs.count { it == name } != 1 }) {
            throw SceneSpecError("场景规格 $id 的 $param 必须是 up、right、down、left 各出现一次，实际为 ${dirs.joinToString(",")}")
        }
        return dirs
    }
    fun positive(id: String, param: String): Int {
        val value = spec.int("ambient", id, param)
        if (value < 1) throw SceneSpecError("场景规格规则 $id 的参数 $param 必须是正整数，实际为 $value")
        return value
    }
    val plazaCreatures = speciesList("ambient-spawn", "plazaCreatures")
    val blockSpeciesCycle = speciesList("ambient-spawn", "blockSpeciesCycle")
    val lampColumnStride = positive("ambient-anchors", "lampColumnStride")
    val treeHashX = positive("ambient-anchors", "treeHashX")
    val treeHashY = positive("ambient-anchors", "treeHashY")
    val treeHashModulus = positive("ambient-anchors", "treeHashModulus")
    if (treeHashModulus < 2) throw SceneSpecError("场景规格 ambient-anchors 的 treeHashModulus 不能小于 2，实际为 $treeHashModulus")
    // hashInput 形如 ambientId:stepIndex 或 stepIndex@ambientId：两部分都是这两个名字之一，中间是单个非字母分隔符；
    // 先后顺序与分隔符都按规格拼哈希输入，所以改其中一个就会改变巡游方向。
    val hashInput = spec.string("ambient", "ambient-behavior", "hashInput")
    val hashInputMatch = HASH_INPUT.find(hashInput) ?: throw SceneSpecError(
        "场景规格 ambient-behavior 的 hashInput 只支持 ambientId 与 stepIndex 以单个非字母分隔符相连，实际为 $hashInput"
    )
    if (hashInputMatch.groupValues[1] == hashInputMatch.groupValues[3]) {
        throw SceneSpecError("场景规格 ambient-behavior 的 hashInput 只支持 ambientId 与 stepIndex 以单个非字母分隔符相连，实际为 $hashInput")
    }
    val directionOrder = directionListOf("ambient-behavior", "directionOrder")
    val relocateOrder = directionListOf("ambient-collision", "relocateOrder")
    val facingDefault = spec.string("ambient", "ambient-behavior", "facingDefault")
    val stepIntervalTicks = positive("ambient-behavior", "stepIntervalTicks")
    val behaviorOf = HashMap<String, String>()
    for (behavior in AMBIENT_BEHAVIORS) {
        for (species in speciesList("ambient-behavior", behavior)) behaviorOf[species] = behavior
    }
    val terrainsOf = HashMap<String, List<String>>()
    val radiusOf = HashMap<String, Int>()
    for (species in AMBIENT_SPECIES) {
        val terrains = spec.list("ambient", "ambient-behavior", "${species}Terrain")
        if (terrains.any { it !in AMBIENT_TERRAIN_KINDS }) {
            throw SceneSpecError("场景规格 ambient-behavior 的 ${species}Terrain 含未知地形，实际为 ${terrains.joinToString(",")}")
        }
        terrainsOf[species] = terrains
        val radius = spec.int("ambient", "ambient-behavior", "${species}Radius")
        if (radius < 0) throw SceneSpecError("场景规格 ambient-behavior 的 ${species}Radius 不能为负，实际为 $radius")
        radiusOf[species] = radius
    }
    return AmbientRules(
        plazaCreatures = plazaCreatures,
        blockSpeciesCycle = blockSpeciesCycle,
        directionOrder = directionOrder,
        hashIdFirst = hashInputMatch.groupValues[1] == "ambientId",
        hashSeparator = hashInputMatch.groupValues[2],
        facingDefault = facingDefault,
        stepIntervalTicks = stepIntervalTicks,
        relocateOrder = relocateOrder,
        lampColumnStride = lampColumnStride,
        treeHashX = treeHashX,
        treeHashY = treeHashY,
        treeHashModulus = treeHashModulus,
        behaviorOf = behaviorOf,
        terrainsOf = terrainsOf,
        radiusOf = radiusOf
    )
}

private fun key(cell: Cell): String = "${cell.x},${cell.y}"

private fun sameCell(a: Cell?, b: Cell?): Boolean = a != null && b != null && a.x == b.x && a.y == b.y

private fun inRect(cell: Cell, rect: PixelRect): Boolean =
    cell.x >= rect.x && cell.x < rect.x + rect.width && cell.y >= rect.y && cell.y < rect.y + rect.height

/** 镇内的装饰用地（草地）：不是道路、广场或建筑的一部分。 */
fun isAmbientMeadow(layout: PixelFloorLayout, x: Int, y: Int): Boolean =
    x >= 0 && y >= 0 && x < layout.width && y < layout.height && cellKind(layout, x, y) == PIXEL_CELL_VOID

/** 等待处理建筑上方的「!」格（每个房间包围盒顶行的正中一格）。 */
fun alertCells(layout: PixelFloorLayout): List<Cell> =
    layout.rooms.map { Cell(it.x + (it.width - 1) / 2, it.y - 1) }

/** 广场底行的两处长椅格（ambient-anchors 的 benchCells）。 */
fun benchCells(layout: PixelFloorLayout): List<Cell> {
    val area = layout.openArea
    val bottom = area.y + area.height - 1
    val cells = listOf(Cell(area.x + 1, bottom), Cell(area.x + area.width - 2, bottom))
    return cells.filterIndexed { index, cell -> cells.indexOfFirst { sameCell(it, cell) } == index }
}

/** 全部装饰树格（按 y 再 x 升序）：镇内草地且树哈希命中，避开「!」格。 */
fun treeCells(layout: PixelFloorLayout, rules: AmbientRules): List<Cell> {
    val alerts = alertCells(layout).map(::key).toSet()
    val out = ArrayList<Cell>()
    for (y in 0 until layout.height) {
        for (x in 0 until layout.width) {
            val meadow = isAmbientMeadow(layout, x, y) && key(Cell(x, y)) !in alerts
            if (meadow && (x * rules.treeHashX + y * rules.treeHashY) % rules.treeHashModulus == 0) out.add(Cell(x, y))
        }
    }
    return out
}

/** 全部路灯格：沿每条道路行两侧紧邻的一行，每 lampColumnStride 列取第一块非「!」、非树且未被先前路灯占用的草地。 */
fun lampCells(layout: PixelFloorLayout, rules: AmbientRules): List<Cell> {
    val alerts = alertCells(layout).map(::key).toSet()
    val trees = treeCells(layout, rules).map(::key).toSet()
    val out = ArrayList<Cell>()
    val taken = HashSet<String>()
    for (row in layout.corridorRows) {
        for (side in listOf(-1, 1)) {
            val y = row.y + side
            var x0 = row.xFrom
            while (x0 <= row.xTo) {
                val xEnd = minOf(row.xTo, x0 + rules.lampColumnStride - 1)
                for (x in x0..xEnd) {
                    val at = key(Cell(x, y))
                    if (at in taken || at in trees || !isAmbientMeadow(layout, x, y) || at in alerts) continue
                    out.add(Cell(x, y))
                    taken.add(at)
                    break
                }
                x0 += rules.lampColumnStride
            }
        }
    }
    return out
}

/** 距 origin 曼哈顿距离最近的一格，平局取 y 小者、再取 x 小者；候选为空时返回 null。 */
private fun nearest(origin: Cell, candidates: List<Cell>): Cell? {
    var best: Cell? = null
    var bestDistance = Int.MAX_VALUE
    for (candidate in candidates) {
        val distance = manhattan(origin, candidate)
        val current = best
        if (current == null || distance < bestDistance || (distance == bestDistance && (candidate.y < current.y || (candidate.y == current.y && candidate.x < current.x)))) {
            best = candidate
            bestDistance = distance
        }
    }
    return best
}

fun plazaCentre(layout: PixelFloorLayout): Cell =
    Cell(layout.openArea.x + layout.openArea.width / 2, layout.openArea.y + layout.openArea.height / 2)

/** 猫的锚点：第一张长椅右侧一格——在广场开放区内才是合法格，否则取广场中心。 */
fun catAnchor(layout: PixelFloorLayout): Cell {
    val bench = benchCells(layout).firstOrNull() ?: return plazaCentre(layout)
    val right = Cell(bench.x + 1, bench.y)
    return if (inRect(right, layout.openArea) && cellKind(layout, right.x, right.y) == PIXEL_CELL_OPEN_FLOOR) right else plazaCentre(layout)
}

/** 鸟的锚点：距广场中心最近的装饰树格（平局取 y、x 小者），没有树时取广场中心。 */
fun birdAnchor(layout: PixelFloorLayout, rules: AmbientRules): Cell =
    nearest(plazaCentre(layout), treeCells(layout, rules)) ?: plazaCentre(layout)

/** 街区锚点：第 index 个街区左侧支路列与主路行的交点；街区没有支路列或小镇没有道路行时为 null。 */
fun blockAnchor(layout: PixelFloorLayout, index: Int): Cell? {
    val column = layout.corridorColumns.getOrNull(index) ?: return null
    val row = layout.corridorRows.firstOrNull() ?: return null
    return Cell(column.x, row.y)
}

/** 蝴蝶的锚点：距街区锚点最近的草地格（平局取 y、x 小者）；没有草地时为 null，蝴蝶不生成。 */
fun butterflyAnchor(layout: PixelFloorLayout, origin: Cell?): Cell? {
    if (origin == null) return null
    val meadow = ArrayList<Cell>()
    for (y in 0 until layout.height) {
        for (x in 0 until layout.width) if (isAmbientMeadow(layout, x, y)) meadow.add(Cell(x, y))
    }
    return nearest(origin, meadow)
}

/** 含房间的街区（不含开放区），按楼层顺序；与 corridorColumns 的顺序一致。 */
fun ambientBlocks(floorIds: List<String>, rooms: List<SceneRoom>, openFloorId: String): List<String> =
    floorIds.filter { it != openFloorId && rooms.any { room -> room.floorId == it } }

/** 派生种群（id 码点升序）：广场上 plazaCreatures 各一只，每个含房间的街区按顺序在 blockSpeciesCycle 间循环各一只。 */
fun deriveAmbient(rules: AmbientRules, layout: PixelFloorLayout, blocks: List<String>): List<AmbientCreature> {
    val creatures = ArrayList<AmbientCreature>()
    fun add(id: String, species: String, anchor: Cell?) {
        if (anchor != null) {
            creatures.add(
                AmbientCreature(
                    id = id,
                    species = species,
                    anchor = anchor,
                    behavior = rules.behaviorOf[species] ?: "stationary",
                    terrains = rules.terrainsOf[species] ?: emptyList(),
                    radius = rules.radiusOf[species] ?: 0
                )
            )
        }
    }
    for (species in rules.plazaCreatures) {
        val anchor = when (species) {
            "cat" -> catAnchor(layout)
            "bird" -> birdAnchor(layout, rules)
            else -> plazaCentre(layout)
        }
        add("ambient-plaza-$species", species, anchor)
    }
    if (rules.blockSpeciesCycle.isNotEmpty()) {
        blocks.forEachIndexed { index, _ ->
            val species = rules.blockSpeciesCycle[index % rules.blockSpeciesCycle.size]
            val origin = blockAnchor(layout, index)
            add("ambient-block-$index-$species", species, if (species == "butterfly") butterflyAnchor(layout, origin) else origin)
        }
    }
    return creatures.sortedWith { a, b -> codepointCompare(a.id, b.id) }
}

/** 允许格：在小镇内、地形允许、距自己锚点不超过半径，且不是长椅、树或路灯格。 */
fun isAmbientCellAllowed(layout: PixelFloorLayout, rules: AmbientRules, creature: AmbientCreature, cell: Cell, decor: Set<String>): Boolean {
    if (cell.x < 0 || cell.y < 0 || cell.x >= layout.width || cell.y >= layout.height) return false
    val kind = cellKind(layout, cell.x, cell.y)
    if (creature.terrains.none { AMBIENT_TERRAIN_KINDS[it] == kind }) return false
    if (manhattan(cell, creature.anchor) > creature.radius) return false
    return key(cell) !in decor
}

/** 长椅、树与路灯格的集合：环境生物常规步进与让位都不站这些格。 */
fun ambientDecor(layout: PixelFloorLayout, rules: AmbientRules): Set<String> =
    (benchCells(layout) + treeCells(layout, rules) + lampCells(layout, rules)).map(::key).toSet()

private fun directionTowardAmbient(from: Cell, to: Cell): String =
    if (abs(to.x - from.x) >= abs(to.y - from.y)) (if (to.x >= from.x) "right" else "left") else if (to.y >= from.y) "down" else "up"

/**
 * 结算本 tick 的环境生物（按 id 码点升序）。previous 是上一场景的 ambient（没有上一场景或旧夹具没有 ambient 时为 null）。
 * villagers 是本 tick Bot 与 Agent 结算后所在的格：生物不与它们同格，但生物从不进入 Bot 的占用表、不阻塞 Bot。
 *  - 没有上一拍且没有村民：落在各自锚点不动。
 *  - 没有上一拍但有村民（旧夹具没有 ambient 数组，或上一场景缺该生物的记录如新增街区派生出新 id）：与过期格同一路径，
 *    先落在当前锚点再按让位规则结算——锚点被村民占用就立即让位，保证任何 tick 任何生物不与任何 Bot 或 Agent 同格。
 *  - 过期格检查（staleCell=return-to-anchor-if-not-allowed）：上一拍 cell 在当前布局下既不是允许格也不等于当前锚点
 *    （团队规模变化后小镇重排，旧格过期）→ 视同没有上一拍，落在当前锚点不动，再按让位规则结算；先于同 tick 守卫与常规步进。
 *  - 当前格被村民占用：立即让位（不受步长与同 tick 守卫限制，猫与鸟同样适用）——先按 relocateOrder 找合法相邻格，
 *    再按距当前格曼哈顿距离、y、x 升序在允许格内找最近合法格，都没有则 cell 置 null。
 *  - 同 tick 重建（上一场景 tick 不小于本 tick）：原样沿用上一拍的 cell、facing、moving。
 *  - 上一拍 cell 为 null：锚点未被占用就回到锚点，否则仍为 null。回锚点只看锚点有没有被占（锚点按定义合法）——
 *    鸟的锚点本身是树格，这里不套用树格排除。
 *  - 巡游类每 stepIntervalTicks 步进一次：方向取自 fnv1a32(生物 id + ":" + 步序号)，目标格合法才移入并 moving=true。
 */
fun stepAmbient(
    rules: AmbientRules,
    layout: PixelFloorLayout,
    creatures: List<AmbientCreature>,
    previous: List<SceneAmbient>?,
    previousTick: Int,
    tick: Int,
    villagers: List<Cell>
): List<SceneAmbient> {
    val villagerCells = villagers.map(::key).toSet()
    val decor = ambientDecor(layout, rules)
    val previousOf = HashMap<String, SceneAmbient>()
    for (item in previous ?: emptyList()) previousOf[item.id] = item
    val settled = ArrayList<SceneAmbient>()
    for (index in creatures.indices) {
        val creature = creatures[index]
        val prev = previousOf[creature.id]
        fun stay(cell: Cell?, facing: String) = SceneAmbient(id = creature.id, species = creature.species, cell = cell, facing = facing, moving = false)
        if (prev == null && villagers.isEmpty()) {
            settled.add(stay(creature.anchor, rules.facingDefault))
            continue
        }
        // 其他生物本 tick 已结算的格子，或尚未结算的生物上一拍所在的格子。
        fun heldByOthers(cell: Cell): Boolean {
            for (other in creatures.indices) {
                if (other == index) continue
                val at = if (other < index) settled[other].cell else previousOf[creatures[other].id]?.cell
                if (sameCell(at, cell)) return true
            }
            return false
        }
        fun free(cell: Cell): Boolean = key(cell) !in villagerCells && !heldByOthers(cell)
        fun legal(cell: Cell): Boolean = free(cell) && isAmbientCellAllowed(layout, rules, creature, cell, decor)
        fun move(cell: Cell, facing: String) = SceneAmbient(id = creature.id, species = creature.species, cell = cell, facing = facing, moving = true)
        // 过期格检查（ambient-collision 的 staleCell），先于让位、同 tick 守卫与常规步进。
        val stale = prev == null ||
            (prev.cell != null && !sameCell(prev.cell, creature.anchor) && !isAmbientCellAllowed(layout, rules, creature, prev.cell, decor))
        val current = if (stale) creature.anchor else prev!!.cell
        val facing = if (stale) rules.facingDefault else prev!!.facing
        // 让位：当前格被村民占用，立即挪走（同 tick 重建也让位）。
        if (current != null && key(current) in villagerCells) {
            val neighbour = rules.relocateOrder.firstOrNull { dir ->
                val delta = DELTAS.getValue(dir)
                legal(Cell(current.x + delta.x, current.y + delta.y))
            }
            if (neighbour != null) {
                val delta = DELTAS.getValue(neighbour)
                settled.add(move(Cell(current.x + delta.x, current.y + delta.y), neighbour))
                continue
            }
            val candidates = ArrayList<Cell>()
            for (dy in -creature.radius..creature.radius) {
                val span = creature.radius - abs(dy)
                for (dx in -span..span) {
                    val at = Cell(creature.anchor.x + dx, creature.anchor.y + dy)
                    if (isAmbientCellAllowed(layout, rules, creature, at, decor) && free(at)) candidates.add(at)
                }
            }
            val target = nearest(current, candidates)
            if (target != null) {
                settled.add(move(target, directionTowardAmbient(current, target)))
                continue
            }
            settled.add(stay(null, facing))
            continue
        }
        if (previousTick >= tick) {
            settled.add(
                SceneAmbient(
                    id = creature.id,
                    species = creature.species,
                    cell = current,
                    facing = facing,
                    moving = if (stale) false else (prev?.moving ?: false)
                )
            )
            continue
        }
        if (current == null) {
            settled.add(stay(if (free(creature.anchor)) creature.anchor else null, facing))
            continue
        }
        if (!stale && creature.behavior == "patrol" && tick % rules.stepIntervalTicks == 0) {
            val stepIndex = (tick / rules.stepIntervalTicks).toString()
            val hash = fnv1a32(
                if (rules.hashIdFirst) "${creature.id}${rules.hashSeparator}$stepIndex" else "$stepIndex${rules.hashSeparator}${creature.id}"
            )
            val dir = rules.directionOrder[(hash % rules.directionOrder.size).toInt()]
            val delta = DELTAS.getValue(dir)
            val next = Cell(current.x + delta.x, current.y + delta.y)
            settled.add(if (legal(next)) move(next, dir) else stay(current, facing))
            continue
        }
        settled.add(stay(current, facing))
    }
    return settled
}
