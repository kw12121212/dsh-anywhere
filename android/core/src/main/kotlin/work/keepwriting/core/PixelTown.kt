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
