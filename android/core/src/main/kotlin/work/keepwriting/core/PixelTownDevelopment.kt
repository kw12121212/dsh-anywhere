package work.keepwriting.core

/**
 * 小镇发展纯逻辑（pixel-town-development，对齐 Electron src/renderer/pixel/town-development.ts）：项目表解析、按账本总数解锁、
 * 落位规则、社区告示牌与已庆祝项目的记录形态。不读系统时钟、不用随机、不写日志；布局只读，这里不改格子、可走性、寻路或场景输出。
 * 本机存储由 app 层按主机承载（PhonePrefsStore），这里只负责形态校验与确定性序列化。
 */
const val TOWN_PROJECTS_SCHEMA = "pixel-office-town-projects/v1"
const val TOWN_CELEBRATED_VERSION = 1

/** 社区告示牌的相邻提示词条 id。 */
const val AVATAR_PROMPT_PROJECTS = "avatarProjects"

/** 渲染层会落位的摆放规则；每个项目恰用一种。 */
val TOWN_PROJECT_PLACEMENTS: List<String> = listOf(
    "plaza-bottom-center",
    "main-road-row",
    "lamp-cells",
    "plaza-bottom-corners",
    "building-sign-rows",
    "main-road-entry"
)
private val TOWN_PROJECT_KEYS = listOf("id", "nameKey", "placement", "threshold", "tiles")
private val TOWN_PROJECT_ID = Regex("^[a-z0-9]+(-[a-z0-9]+)*$")

data class TownProject(
    val id: String,
    val threshold: Int,
    val nameKey: String,
    val placement: String,
    val tiles: List<String>
)

/** 渲染层为某个已解锁项目画的一格瓦片；同一格上后解锁的项目覆盖先解锁的。 */
data class ResolvedProjectTile(
    val x: Int,
    val y: Int,
    val tile: String,
    val projectId: String,
    val placement: String
)

data class TownProjectProgress(val current: Int, val threshold: Int)

private fun Json.Value?.asObj(): Json.Value.Object? = this as? Json.Value.Object

private fun Json.Value?.asNonEmptyStr(): String? = (this as? Json.Value.StringValue)?.value?.takeIf { it.isNotBlank() }

/** 正整数（JS 的 Number.isInteger && value > 0）。 */
private fun Json.Value?.asPositiveInt(): Int? {
    val d = (this as? Json.Value.NumberValue)?.raw?.toDoubleOrNull() ?: return null
    if (d.isNaN() || d.isInfinite() || d != Math.floor(d) || d <= 0) return null
    val asLong = d.toLong()
    if (asLong.toDouble() != d || asLong > Int.MAX_VALUE) return null
    return asLong.toInt()
}

private fun Json.Value?.asFiniteNumber(): Double? {
    val d = (this as? Json.Value.NumberValue)?.raw?.toDoubleOrNull() ?: return null
    return if (d.isNaN() || d.isInfinite()) null else d
}

private fun isPlacement(value: Json.Value?): String? {
    val text = (value as? Json.Value.StringValue)?.value ?: return null
    return text.takeIf { it in TOWN_PROJECT_PLACEMENTS }
}

/**
 * 严格解析项目表（assets/pixel/town-projects.json）。任何违例——schema 不符、多余或缺失的键、空表、重复的 id / nameKey / placement、
 * 非递增或非正的 threshold、未知的 placement、空的 tiles 或瓦片数与 placement 不符——都得到空表，从不抛错。
 */
fun parseTownProjects(value: Json.Value?): List<TownProject> {
    val root = value.asObj() ?: return emptyList()
    if ((root.members["schema"] as? Json.Value.StringValue)?.value != TOWN_PROJECTS_SCHEMA) return emptyList()
    if (root.members.size != 2 || "projects" !in root.members) return emptyList()
    val list = (root.members["projects"] as? Json.Value.Array)?.items ?: return emptyList()
    if (list.isEmpty()) return emptyList()
    val ids = HashSet<String>()
    val nameKeys = HashSet<String>()
    val placements = HashSet<String>()
    var previous = 0
    val out = ArrayList<TownProject>()
    for (raw in list) {
        val item = raw.asObj() ?: return emptyList()
        if (item.members.size != TOWN_PROJECT_KEYS.size || TOWN_PROJECT_KEYS.any { it !in item.members }) return emptyList()
        val id = (item.members["id"] as? Json.Value.StringValue)?.value ?: return emptyList()
        if (!TOWN_PROJECT_ID.matches(id) || !ids.add(id)) return emptyList()
        val nameKey = item.members["nameKey"].asNonEmptyStr() ?: return emptyList()
        if (!nameKeys.add(nameKey)) return emptyList()
        val placement = isPlacement(item.members["placement"]) ?: return emptyList()
        if (!placements.add(placement)) return emptyList()
        val threshold = item.members["threshold"].asPositiveInt() ?: return emptyList()
        if (threshold <= previous) return emptyList()
        val tiles = (item.members["tiles"] as? Json.Value.Array)?.items ?: return emptyList()
        val expectedCount = if (placement == "main-road-entry") 2 else 1
        if (tiles.size != expectedCount) return emptyList()
        val tileIds = tiles.map { it.asNonEmptyStr() ?: return emptyList() }
        previous = threshold
        out.add(TownProject(id, threshold, nameKey, placement, tileIds))
    }
    return out
}

/** 解锁用的账本总数：有限、向下取整、不为负。 */
fun sanitizeTotalCompleted(value: Json.Value?): Int {
    val d = value.asFiniteNumber() ?: return 0
    return Math.floor(maxOf(d, 0.0)).coerceAtMost(2_147_483_647.0).toInt()
}

/** 已解锁的项目（项目表顺序）：threshold 不超过总数的每一个。 */
fun unlockedProjects(projects: List<TownProject>, totalCompleted: Int): List<TownProject> =
    projects.filter { it.threshold <= maxOf(totalCompleted, 0) }

/** 第一个尚未解锁的项目；全部解锁（或项目表为空）时为 null。 */
fun nextProject(projects: List<TownProject>, totalCompleted: Int): TownProject? =
    projects.firstOrNull { it.threshold > maxOf(totalCompleted, 0) }

/** 朝某个项目的进度：总数钳在 0..threshold。 */
fun projectProgress(project: TownProject, totalCompleted: Int): TownProjectProgress =
    TownProjectProgress(current = maxOf(totalCompleted, 0).coerceAtMost(project.threshold), threshold = project.threshold)

private fun cellKey(cell: Cell): String = "${cell.x},${cell.y}"

/** 广场底行的项目不得覆盖的格：公告栏、日历牌、社区告示牌、长椅、开放区座位。 */
private fun plazaOccupiedCells(layout: PixelFloorLayout, extra: List<Cell>): Set<String> {
    val occupied = HashSet<String>()
    for (cell in bulletinBoardCells(layout) + calendarBoardCells(layout) + benchCells(layout) + extra) occupied.add(cellKey(cell))
    projectBoardCell(layout)?.let { occupied.add(cellKey(it)) }
    for (index in 0 until layout.openSeatCount) {
        openAreaSeat(layout, index)?.let { occupied.add(cellKey(it)) }
    }
    return occupied
}

private fun plazaBottomCellFree(layout: PixelFloorLayout, cell: Cell, occupied: Set<String>): Boolean {
    val area = layout.openArea
    if (cell.x < area.x || cell.x >= area.x + area.width || cell.y != area.y + area.height - 1) return false
    if (cellKind(layout, cell.x, cell.y) != PIXEL_CELL_OPEN_FLOOR) return false
    return cellKey(cell) !in occupied
}

/** 主路行（第一条走廊行）里真正是道路且在地界内的格。 */
private fun mainRoadCells(layout: PixelFloorLayout): List<Cell> {
    val row = layout.corridorRows.firstOrNull() ?: return emptyList()
    val out = ArrayList<Cell>()
    for (x in row.xFrom..row.xTo) {
        if (cellKind(layout, x, row.y) == PIXEL_CELL_CORRIDOR) out.add(Cell(x, row.y))
    }
    return out
}

/**
 * 每个已解锁项目要画的瓦片，按项目表顺序：同一格上后解锁的项目画在先解锁的之上（门楼盖在铺过的路上，透明像素透出石板）。
 * 位置只读布局；越界或已被公告栏 / 日历牌 / 社区告示牌、长椅、开放区座位、喷泉占用的格跳过。
 */
fun resolveProjectTiles(projects: List<TownProject>, layout: PixelFloorLayout?, totalCompleted: Int): List<ResolvedProjectTile> {
    if (layout == null) return emptyList()
    val placed = ArrayList<ResolvedProjectTile>()
    fun put(cell: Cell, tile: String, project: TownProject) {
        placed.add(ResolvedProjectTile(cell.x, cell.y, tile, project.id, project.placement))
    }
    val unlocked = unlockedProjects(projects, totalCompleted)
    val area = layout.openArea
    val fountainUnlocked = unlocked.any { it.placement == "plaza-bottom-center" }
    val bottomCenter = Cell(area.x + (area.width - 1) / 2, area.y + area.height - 1)
    for (project in unlocked) {
        when (project.placement) {
            "plaza-bottom-center" -> {
                val tile = project.tiles.firstOrNull() ?: continue
                if (plazaBottomCellFree(layout, bottomCenter, plazaOccupiedCells(layout, emptyList()))) put(bottomCenter, tile, project)
            }
            "plaza-bottom-corners" -> {
                val tile = project.tiles.firstOrNull() ?: continue
                val extra = if (fountainUnlocked) listOf(bottomCenter) else emptyList()
                val occupied = plazaOccupiedCells(layout, extra)
                for (x in listOf(area.x, area.x + area.width - 1)) {
                    val cell = Cell(x, area.y + area.height - 1)
                    if (plazaBottomCellFree(layout, cell, occupied)) put(cell, tile, project)
                }
            }
            "main-road-row" -> {
                val tile = project.tiles.firstOrNull() ?: continue
                for (cell in mainRoadCells(layout)) put(cell, tile, project)
            }
            "lamp-cells" -> {
                val tile = project.tiles.firstOrNull() ?: continue
                for (cell in townLampCells(layout)) put(cell, tile, project)
            }
            "building-sign-rows" -> {
                val tile = project.tiles.firstOrNull() ?: continue
                for (room in layout.rooms) {
                    val y = room.y + room.height - 3
                    if (y < room.y || y >= room.y + room.height) continue
                    put(Cell(room.door.x, y), tile, project)
                }
            }
            "main-road-entry" -> {
                val left = project.tiles.getOrNull(0) ?: continue
                val right = project.tiles.getOrNull(1) ?: continue
                val row = layout.corridorRows.firstOrNull() ?: continue
                if (mainRoadCells(layout).size < 3) continue
                val signKey = farmSignCell(layout)?.let(::cellKey)
                val leftCell = Cell(row.xFrom, row.y)
                val rightCell = Cell(row.xFrom + 1, row.y)
                if (signKey != null && (cellKey(leftCell) == signKey || cellKey(rightCell) == signKey)) continue
                if (cellKind(layout, leftCell.x, leftCell.y) == PIXEL_CELL_CORRIDOR) put(leftCell, left, project)
                if (cellKind(layout, rightCell.x, rightCell.y) == PIXEL_CELL_CORRIDOR) put(rightCell, right, project)
            }
        }
    }
    return placed
}

/** 社区告示牌的格：广场最左上角那一格，公告栏或日历牌已占用时为 null。 */
fun projectBoardCell(layout: PixelFloorLayout?): Cell? {
    val area = layout?.openArea ?: return null
    if (area.width < 1) return null
    val cell = Cell(area.x, area.y)
    val taken = (bulletinBoardCells(layout) + calendarBoardCells(layout)).map(::cellKey)
    return if (cellKey(cell) in taken) null else cell
}

/** 社区告示牌的化身相邻交互物（与公告栏同一机制）：提示 avatarProjects，动作打开项目进度面板。 */
fun projectBoardInteractables(layout: PixelFloorLayout?): List<AvatarInteractable> {
    val cell = projectBoardCell(layout) ?: return emptyList()
    return listOf(AvatarInteractable(id = "project-board", cell = cell, prompt = AVATAR_PROMPT_PROJECTS, action = AvatarAction.OpenProjects))
}

private fun Json.Value?.asCelebratedList(): List<String>? {
    val value = this.asObj() ?: return null
    if ((value.members["version"] as? Json.Value.NumberValue)?.raw?.toDoubleOrNull()?.takeIf { it == TOWN_CELEBRATED_VERSION.toDouble() } == null) return null
    if (value.members.size != 2 || "projects" !in value.members) return null
    val list = (value.members["projects"] as? Json.Value.Array)?.items ?: return null
    val ids = HashSet<String>()
    for (entry in list) {
        val id = entry.asNonEmptyStr() ?: return null
        ids.add(id)
    }
    return ids.sortedWith { a, b -> codepointCompare(a, b) }
}

/**
 * 解析某主机的已庆祝项目 id：缺失、损坏、版本不符或形态不对都得到空表，从不抛错；合法的表去重并按码点排序。
 */
fun parseTownCelebrated(raw: Json.Value?): List<String> = raw.asCelebratedList() ?: emptyList()

/** 已庆祝项目 id 写回存储的形态：去重、码点排序，只有 version 与 projects 两个键。 */
fun serializeTownCelebrated(ids: List<String>): String {
    val projects = ids.filter { it.isNotBlank() }.toSortedSet { a, b -> codepointCompare(a, b) }
    return Json.encode(
        Json.Value.Object(
            linkedMapOf(
                "projects" to Json.Value.Array(projects.map(Json.Value::StringValue)),
                "version" to jsonInt(TOWN_CELEBRATED_VERSION)
            )
        )
    )
}

/** 这个总数新解锁、且还不在已庆祝集合里的项目（项目表顺序）。 */
fun newlyUnlockedProjects(projects: List<TownProject>, totalCompleted: Int, celebrated: List<String>): List<TownProject> {
    val seen = celebrated.toHashSet()
    return unlockedProjects(projects, totalCompleted).filter { it.id !in seen }
}
