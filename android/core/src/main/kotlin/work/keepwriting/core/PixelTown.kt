package work.keepwriting.core

/**
 * 小镇全景的视图模型与取景几何（纯逻辑，零 android.* 依赖）。
 * 对齐 Electron src/renderer/pixel/town.ts。输入是场景（[PixelBuiltScene]）与小镇布局；本文件只做派生——
 * 小镇 / 广场 / 街区取景矩形、屋顶取色编号、活动迹象集合（亮窗与「!」）与界面街区、建筑列表的唯一视图模型。
 * 不改场景模型、布局、寻路与 golden。
 *
 * 规格依据：pixel-office-three-level-navigation（两级导航：小镇全景 → 建筑内部，街区不是独立层级）、
 * pixel-office-overview-display（街区与建筑列表、有人工作亮窗、等待处理亮「!」）、pixel-office-camera（小镇全景取景）。
 */

// ---------- 取景矩形（世界源像素） ----------

/** 小镇取景：整张小镇布局换算源像素，顶部多留一行（y 从 −16 起）给建筑上方的「!」。 */
fun townFraming(layout: PixelFloorLayout): PixelFramingRect = PixelFramingRect(
    x = 0.0,
    y = -PIXEL_CAMERA_CELL_PX.toDouble(),
    width = (layout.width * PIXEL_CAMERA_CELL_PX).toDouble(),
    height = ((layout.height + 1) * PIXEL_CAMERA_CELL_PX).toDouble()
)

/** 把格矩形换算成源像素矩形，并向四周各扩 pad 格（广场与街区取景共用的换算）。 */
private fun padCells(rect: PixelRect, pad: Int): PixelFramingRect = PixelFramingRect(
    x = ((rect.x - pad) * PIXEL_CAMERA_CELL_PX).toDouble(),
    y = ((rect.y - pad) * PIXEL_CAMERA_CELL_PX).toDouble(),
    width = ((rect.width + 2 * pad) * PIXEL_CAMERA_CELL_PX).toDouble(),
    height = ((rect.height + 2 * pad) * PIXEL_CAMERA_CELL_PX).toDouble()
)

/** 广场取景：镇中心广场的开放区换算源像素，并向四周各扩 1 格。 */
fun plazaFraming(layout: PixelFloorLayout): PixelFramingRect = padCells(layout.openArea, 1)

/** 某街区的建筑包围盒：按 scene.model.roomById 把布局 rooms 归到街区，街区内按 roomId 码点升序。 */
fun blockRooms(layout: PixelFloorLayout, scene: PixelBuiltScene, blockId: String): List<PixelRoomBox> =
    layout.rooms
        .filter { box -> scene.model.roomById[box.roomId]?.floorId == blockId }
        .sortedWith { a, b -> codepointCompare(a.roomId, b.roomId) }

/** 街区取景：该街区全部建筑包围盒的并集向四周各扩 1 格；没有建筑或未知街区返回 null（镜头退回整镇取景）。 */
fun blockFraming(layout: PixelFloorLayout, scene: PixelBuiltScene, blockId: String): PixelFramingRect? {
    val rooms = blockRooms(layout, scene, blockId)
    if (rooms.isEmpty()) return null
    val minX = rooms.minOf { it.x }
    val minY = rooms.minOf { it.y }
    val maxX = rooms.maxOf { it.x + it.width }
    val maxY = rooms.maxOf { it.y + it.height }
    return padCells(PixelRect(x = minX, y = minY, width = maxX - minX, height = maxY - minY), 1)
}

// ---------- 屋顶取色与活动迹象 ----------

/**
 * 全小镇建筑的屋顶取色编号（pixel-town-tileset 的确定性取色规则）：按街区顺序（layout-block-order，
 * 含未归组房间所在的首街区）与街区内 roomId 码点升序从 0 连续编号；偶数号用 town-roof、奇数号用 town-roof-alt。
 * 返回 roomId → 编号；模型里查不到所属街区的房间不编号（画面按偶数号处理）。
 */
fun buildingIndexMap(layout: PixelFloorLayout, scene: PixelBuiltScene): Map<String, Int> {
    val order = townBlockOrder(
        scene.model.floors.map { it.floorId },
        scene.model.rooms,
        scene.model.openFloorId
    )
    val index = LinkedHashMap<String, Int>()
    var next = 0
    for (blockId in order) {
        for (room in blockRooms(layout, scene, blockId)) index[room.roomId] = next++
    }
    return index
}

/** 有人工作的建筑：存在 Bot 满足 currentRoomId 等于该房间且 status 为 working（activity-lights-derivation）。 */
fun workingRoomIds(scene: PixelBuiltScene): Set<String> = workingRoomIds(scene.bots)

/** 同上，按小人的记录直接判定（便于只拿一部分小人做判定与测试）。 */
fun workingRoomIds(bots: List<SceneBot>): Set<String> {
    val out = LinkedHashSet<String>()
    for (bot in bots) {
        val roomId = bot.currentRoomId ?: continue
        if (bot.status == "working") out.add(roomId)
    }
    return out
}

/** 等待处理建筑上方「!」所在的格：包围盒顶行正上方一行、门列（包围盒水平居中）。 */
fun townAlertCell(room: PixelRoomBox): Cell = Cell(
    x = room.x + Math.floorDiv(room.width - 1, 2),
    y = room.y - 1
)

// ---------- 界面街区、建筑列表与招牌的唯一视图模型 ----------

/** 列表里的一栋建筑：群名、成员数与两项活动迹象（字段固定为这六项，与 Electron 的 TownBuilding 同形）。 */
data class TownBuilding(
    val roomId: String,
    /** 建筑所在的街区（分组）id；进入建筑内部时作为楼层键。 */
    val floorId: String,
    /** 群名；缺失或为空串时为 null，由界面显示双语通用名称（不显示原始 id）。 */
    val name: String?,
    val memberCount: Int,
    /** 有 Bot 在该建筑内处于工作状态：窗户亮灯、列表标明有人工作。 */
    val working: Boolean,
    /** 有等待用户处理的项：建筑上方亮「!」、列表标明等待处理。 */
    val pending: Boolean
)

/** 列表里的一个街区：按 scene.model.floors 顺序，建筑按 roomId 码点升序；没有建筑的街区也保留（是否显示由视图决定）。 */
data class TownBlock(
    val blockId: String,
    /** 街区（分组）名；缺失时为 null，由界面显示通用名称。 */
    val name: String?,
    val buildings: List<TownBuilding>
)

/** 镇中心广场（开放工位区）：没有建筑，Agent 与未归组的开放工位 Bot 的小人在此。 */
data class TownPlaza(
    val floorId: String,
    val name: String?,
    /** 广场开放工位的小人数（不含 Agent）。 */
    val openMemberCount: Int,
    val agentCount: Int
)

data class TownBlocks(
    val blocks: List<TownBlock>,
    val plaza: TownPlaza
)

private val EMPTY_ROOM_IDS: Set<String> = emptySet()

/**
 * 界面街区、建筑列表与招牌的唯一视图模型（dom-list-signs-and-jump）：全景列表、画布亮窗与「!」都只读这里。
 * 街区按 scene.model.floors 顺序（分组按 state.sections 数组顺序，开放工位区恒在最后），街区内建筑按 roomId 码点升序；
 * working 由 [workingRoomIds] 派生，pendingRoomIds 是界面沿用既有等待判定的房间集合。没有建筑的街区保留为空列表。
 */
fun buildTownBlocks(
    scene: PixelBuiltScene,
    pendingRoomIds: Set<String> = EMPTY_ROOM_IDS,
    working: Set<String> = EMPTY_ROOM_IDS
): TownBlocks {
    val blocks = ArrayList<TownBlock>()
    for (floor in scene.model.floors) {
        val buildings = scene.model.rooms
            .filter { it.floorId == floor.floorId }
            .sortedWith { a, b -> codepointCompare(a.roomId, b.roomId) }
            .map { room ->
                TownBuilding(
                    roomId = room.roomId,
                    floorId = room.floorId,
                    name = room.name,
                    memberCount = room.members.size,
                    working = room.roomId in working,
                    pending = room.roomId in pendingRoomIds
                )
            }
        blocks.add(TownBlock(blockId = floor.floorId, name = floor.name, buildings = buildings))
    }
    val openFloorId = scene.model.openFloorId
    val openFloor = scene.model.floors.firstOrNull { it.floorId == openFloorId }
    return TownBlocks(
        blocks = blocks,
        plaza = TownPlaza(
            floorId = openFloorId,
            name = openFloor?.name,
            openMemberCount = scene.model.openMembers.size,
            agentCount = scene.model.agents.size
        )
    )
}

// ---------- 搜索（顶栏搜索框在小镇全景里仍然有用） ----------

/** 小镇全景的搜索结果：命中的街区（按原顺序）与名字命中的 Bot（按传入顺序）。 */
data class TownSearch(
    val blocks: List<TownBlock>,
    val bots: List<TeamHome.Entry>
) {
    val isEmpty: Boolean get() = blocks.isEmpty() && bots.isEmpty()
}

private fun nameMatches(name: String?, query: String): Boolean =
    name != null && name.contains(query, ignoreCase = true)

/**
 * 按关键字过滤小镇全景的街区、建筑与 Bot（与经典界面搜索 [TeamHome.search] 同一口径：去首尾空白、不区分大小写的子串匹配）。
 * - 关键字为空（或没有小镇）返回空结果，调用方按「没有在搜索」处理，不过滤
 * - 街区名命中：保留该街区的全部建筑；否则只留建筑名命中的；没有建筑的街区（即使名字命中）与没有命中的街区不列
 * - Bot 只认名字命中的 Bot 条目（房间条目不算），顺序不变；没有名字的建筑与街区在界面上按通用名称显示，匹配不到
 *
 * 只做派生，不修改输入。
 */
fun searchTown(town: TownBlocks?, bots: List<TeamHome.Entry>, query: String): TownSearch {
    val q = query.trim()
    if (q.isEmpty() || town == null) return TownSearch(emptyList(), emptyList())
    val blocks = ArrayList<TownBlock>()
    for (block in town.blocks) {
        val blockHit = nameMatches(block.name, q)
        val buildings = if (blockHit) block.buildings else block.buildings.filter { nameMatches(it.name, q) }
        // 没有建筑的街区即使名字命中也不列：列表里没有可点的结果
        if (buildings.isEmpty()) continue
        blocks.add(if (blockHit) block else TownBlock(block.blockId, block.name, buildings))
    }
    val botHits = bots.filter { it.kind == TeamHome.Entry.Kind.BOT && nameMatches(it.name, q) }
    return TownSearch(blocks = blocks, bots = botHits)
}

// ---------- 小镇全景的画面映射（渲染层唯一的地面与建筑外观映射，对齐 Electron draw-town.ts 的纯函数） ----------

/** 小镇全景用到的瓦片 id（帧清单 tiles 的 id；渲染层在前面加 `tile.` 前缀取图）。 */
object TownTiles {
    const val GRASS = "town-grass"
    const val GRASS_WEEDS_A = "town-grass-weeds-a"
    const val GRASS_WEEDS_B = "town-grass-weeds-b"
    const val PATH = "town-path"
    const val PLAZA = "town-plaza"
    const val ROOF = "town-roof"
    const val ROOF_ALT = "town-roof-alt"
    const val WALL = "town-wall"
    const val DOOR = "town-door"
    const val WINDOW_LIT = "town-window-lit"
    const val WINDOW_DARK = "town-window-dark"
    const val ALERT = "town-alert"
    const val BENCH = "town-bench"
}

/**
 * 地面瓦片：道路（主路、街道、支路）画 town-path，广场开放区画 town-plaza，
 * 其余格（含包围盒内的墙、内部与门，随后被建筑外观盖住）画草地，并按确定性哈希 (x*7+y*13) 取杂草变体；
 * 给了季节时草地改走季节瓦片（[seasonGroundTile]），道路与广场不分季节。
 */
fun townGroundTile(x: Int, y: Int, kind: Byte, season: Season? = null): String {
    if (kind == PIXEL_CELL_CORRIDOR) return TownTiles.PATH
    if (kind == PIXEL_CELL_OPEN_FLOOR) return TownTiles.PLAZA
    val hash = (((x * 7 + y * 13) % 7) + 7) % 7
    if (season != null) return seasonGroundTile(season, hash)
    return when (hash) {
        0 -> TownTiles.GRASS_WEEDS_A
        1 -> TownTiles.GRASS_WEEDS_B
        else -> TownTiles.GRASS
    }
}

/** 屋顶瓦片：编号偶数 town-roof、奇数 town-roof-alt（pixel-town-tileset 的确定性取色规则）。 */
fun townRoofTile(index: Int): String = if (index % 2 == 0) TownTiles.ROOF else TownTiles.ROOF_ALT

/**
 * 建筑包围盒内一格的外观瓦片（与已评审效果图同一副 3/4 俯视，南侧与北侧建筑同向、不按 door.y 翻转）：
 * 最下方一行是立面行（门列取 room.door.x 画 town-door，其余 town-wall），其上紧邻一行是窗行
 * （门列与门列 ±2 的有效列画窗，有人工作用 town-window-lit、否则 town-window-dark，其余 town-wall），其余格画屋顶。
 * 包围盒之外返回 null。
 */
fun townBuildingTile(room: PixelRoomBox, x: Int, y: Int, roof: String, lit: Boolean): String? {
    if (x < room.x || x >= room.x + room.width || y < room.y || y >= room.y + room.height) return null
    val facade = room.y + room.height - 1
    if (y == facade) return if (x == room.door.x) TownTiles.DOOR else TownTiles.WALL
    if (y == facade - 1) {
        val offset = kotlin.math.abs(x - room.door.x)
        return if (offset == 0 || offset == 2) {
            if (lit) TownTiles.WINDOW_LIT else TownTiles.WINDOW_DARK
        } else {
            TownTiles.WALL
        }
    }
    return roof
}

/** 某一格是否落在某栋建筑的包围盒内：在建筑里的小人被屋顶盖住，全景不画（活动迹象由亮窗表达）。 */
fun isIndoors(layout: PixelFloorLayout, cell: Cell): Boolean =
    layout.rooms.any { room -> cell.x >= room.x && cell.x < room.x + room.width && cell.y >= room.y && cell.y < room.y + room.height }
