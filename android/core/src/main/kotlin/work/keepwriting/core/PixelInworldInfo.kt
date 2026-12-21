package work.keepwriting.core

/**
 * 建筑内部场景内只读信息面板的纯逻辑（electron-office-inworld-info）。对齐 Electron src/renderer/pixel/inworld-info.ts。
 * 零 android.* 依赖。把房间数据（开放任务卡、群待办、群目标阶段进度、工位工具）按家具落定与固定面板几何算成面板：
 * 世界源像素矩形、要画进位图的色块标记、文字层的 CSS 锚点与行位、是否显示文字（与可见小人的身体框或状态图标相交时不显示）、
 * 缩放较小时的摘要标记。
 * 任务目标、待办正文、群目标与阶段标题、工具名只进内存与返回值：不写日志、存储或网络，不修改输入。
 *
 * 规格依据：pixel-office-inworld-info（四类只读面板、字段缺失/空/畸形不显示、小镇全景不显示、不遮挡家具与小人、缩放较小时摘要单行）。
 * 数据解码与 RoomBoard / ChatBars.Goal 同口径（开放任务 active/review/blocked 按 startedAt 升序、待办未完成在前再按 createdAt 升序、
 * 阶段 passed/done 计已完成）；边界取值逐条对齐 Electron room-objects.ts（任务 id 缺失用键名、status 缺省 active、目标标题取 title 或 objective、
 * current 是阶段 id 或标题字符串），以便两端同一份数据出同一组面板。
 */

/**
 * 面板图形用的图集调色板槽位名（design 决策 inworld-bitmap-dom-split：色槽由本模块定义，渲染层按名取色）。
 * 只用既有槽位：面板底 wall.light / floor.light、边框 outline.ink、任务状态形状 status.working / waiting / error、
 * 已完成 status.done、未完成分段 wall.dark；不新增瓦片、图集、调色板、令牌或资产。
 */
enum class InworldPaletteSlot(val slotName: String) {
    PANEL("wall.light"),
    MONITOR_PANEL("floor.light"),
    BORDER("outline.ink"),
    TASK_ACTIVE("status.working"),
    TASK_REVIEW("status.waiting"),
    TASK_BLOCKED("status.error"),
    DONE("status.done"),
    PENDING("wall.dark")
}

val INWORLD_PALETTE_SLOTS: Map<InworldPaletteSlot, String> =
    InworldPaletteSlot.values().associateWith { it.slotName }

enum class InworldPanelKind(val key: String) {
    WHITEBOARD("whiteboard"),
    STICKY_WALL("sticky-wall"),
    GOAL_BAR("goal-bar"),
    MONITOR("monitor")
}

/** 世界源像素矩形（半开区间），坐标可为小数（与 Electron 的数值一致，取整留给渲染层）。 */
data class InworldRect(val x: Double, val y: Double, val width: Double, val height: Double)

/** 画进位图缓冲的一块纯色：世界源像素矩形加调色板槽位。 */
data class InworldMark(val rect: InworldRect, val slot: InworldPaletteSlot)

/** 渲染层的信息绘制层：只是一组色块，不含文字。 */
data class InworldDrawLayer(val marks: List<InworldMark>)

/** 相对画布左上角、已钳在画布内的 CSS 像素锚点。 */
data class InworldAnchor(val left: Double, val top: Double, val width: Double, val height: Double)

/** 面板内一行文字的位置（世界源像素，相对面板左上角）；文字层按比例换算成百分比，与位图里的形状对齐。 */
data class InworldRow(val top: Double, val height: Double, val inset: Int)

data class InworldTaskCard(val id: String, val goal: String, val status: String)

data class InworldTodo(val id: String, val text: String, val done: Boolean)

/** 阶段状态归一化：passed / done 计已完成，active 为当前阶段，其余待开始。 */
enum class RoomGoalStageState { PENDING, ACTIVE, DONE }

data class InworldGoalStage(val id: String?, val title: String, val state: RoomGoalStageState)

/** 群目标标题与阶段进度。 */
data class InworldGoalProgress(
    val title: String,
    val stages: List<InworldGoalStage>,
    val done: Int,
    val total: Int,
    /** 当前阶段在 stages 里的下标：goal.current 优先匹配阶段 id、其次阶段标题，都没有再取首个 active；仍没有为 null。 */
    val currentIndex: Int?,
    val currentTitle: String?,
    val currentState: RoomGoalStageState?
)

/** 一个房间解码后的信息面板数据；缺失、空集合或畸形一律是空值，不抛错。 */
data class InworldInfo(
    val tasks: List<InworldTaskCard>,
    val taskOverflow: Int,
    val todos: List<InworldTodo>,
    val todoOverflow: Int,
    val goal: InworldGoalProgress?,
    /** 座位成员 botId → 工具名（work.rooms[roomId] 条目优先，缺失回退 work.bots[botId].tool），只含非空工具。 */
    val tools: Map<String, String>
)

/** 各类面板共有的几何与状态。 */
data class InworldPanelBase(
    /** 稳定标识：白板 / 便签墙 / 目标条用类别名，显示器为 monitor:<botId>。 */
    val id: String,
    /** 可读名称键：外壳按它取面板可读名称的双语文案。 */
    val labelKey: InworldPanelKind,
    /** 世界源像素矩形。 */
    val rect: InworldRect,
    /** CSS 像素锚点（按镜头换算并钳在画布内）。 */
    val anchor: InworldAnchor,
    /** 与可见小人的身体框或状态图标相交时为 false：只保留位图图形，不渲染文字。 */
    val textVisible: Boolean,
    /** 镜头 CSS 倍数小于 3：每面板只显示摘要单行。 */
    val compact: Boolean,
    /** 文字行（世界源像素，相对面板左上角）。 */
    val rows: List<InworldRow>,
    /** 位图色块：面板底、边框与状态形状 / 勾选框 / 进度分段 / 工具标记。 */
    val marks: List<InworldMark>
)

sealed class InworldPanel(val base: InworldPanelBase) {
    val id: String get() = base.id
    val kind: InworldPanelKind get() = base.labelKey
    val rect: InworldRect get() = base.rect
    val anchor: InworldAnchor get() = base.anchor
    val textVisible: Boolean get() = base.textVisible
    val compact: Boolean get() = base.compact
    val rows: List<InworldRow> get() = base.rows
    val marks: List<InworldMark> get() = base.marks

    class Whiteboard(base: InworldPanelBase, val tasks: List<InworldTaskCard>, val overflow: Int) : InworldPanel(base)

    class StickyWall(base: InworldPanelBase, val todos: List<InworldTodo>, val overflow: Int) : InworldPanel(base)

    class GoalBar(base: InworldPanelBase, val goal: InworldGoalProgress) : InworldPanel(base)

    class Monitor(base: InworldPanelBase, val botId: String, val tool: String) : InworldPanel(base)
}

/** 算面板用的输入。只有 level 为 ROOM 且 roomId 命中布局里的房间时产出面板；小镇全景与 Bot 私聊返回空集。 */
data class InworldInput(
    val level: PixelViewLevel,
    val roomId: String?,
    val layout: PixelFloorLayout?,
    /** 房间所在楼层的小人与 Agent（与热区、气泡同一份 PixelSprite）。 */
    val sprites: List<PixelSprite>,
    val camera: PixelCameraFrame,
    val view: PixelView,
    /** 上一拍的小人：走动中的小人跟随小人层的落点（与热区同一口径）。 */
    val previous: List<PixelSprite>? = null,
    val staticFrames: Boolean = false,
    val stepProgress: Float = 1f,
    val frame: PixelFrameSize = PixelFrameSize.DEFAULT,
    /** 团队数据里当前房间的条目（rooms[] 的一项，形状不保证）：tasks、todos、goal。 */
    val roomRaw: Json.Value? = null,
    /** 团队数据里的 work：rooms[roomId][] 条目与 bots[botId] 的 tool。 */
    val work: Json.Value? = null
)

/**
 * 白板 / 便签墙 / 目标条面板：与各自家具同列，宽一格，自房间内部顶行起高 32 源像素
 * （只占顶两行，不进入第三行的工位桌与显示器）。
 */
const val INWORLD_PANEL_HEIGHT = 32

/** 显示器面板：显示器正下方一格行内，16×12 源像素。 */
const val INWORLD_MONITOR_PANEL_HEIGHT = 12

/** 面板边框宽度（源像素）。 */
const val INWORLD_BORDER = 1

/** 白板任务卡与便签墙待办的条数上限，超出只显示溢出数量。 */
const val INWORLD_MAX_TASK_CARDS = 3
const val INWORLD_MAX_TODOS = 4

/** 镜头 CSS 倍数（camera.scale / dpr）小于它时进入摘要单行。 */
const val INWORLD_COMPACT_BELOW_CSS_SCALE = 3.0

/** 面板内形状的尺寸（世界源像素）：任务状态形状与显示器工具标记 4×4、待办勾选框 3×3、进度条高 3、未完成分段细线高 1。 */
private const val SHAPE = 4
private const val CHECK = 3
private const val PROGRESS_HEIGHT = 3
private const val PROGRESS_PENDING_HEIGHT = 1

/** 形状左缘离面板左缘的偏移；文字从形状右侧 2 源像素处开始。 */
private const val SHAPE_INSET = 3
private const val TEXT_GAP = 2

/** 进度条：面板底部边框之上留 1 源像素，左右各缩进 2。 */
private const val PROGRESS_BOTTOM_GAP = 1
private const val PROGRESS_SIDE_INSET = 2

/** 目标条面板底部留给进度条的高度（进度条高 3 加上下各 1 的留白）。 */
private const val GOAL_PROGRESS_RESERVE = PROGRESS_HEIGHT + 2

private val OPEN_TASK_STATUSES = setOf("active", "review", "blocked")
private val TASK_STATUSES = setOf("active", "review", "blocked", "done", "cancelled")

private val EMPTY_INFO = InworldInfo(emptyList(), 0, emptyList(), 0, null, emptyMap())

// ---------- 解码（对齐 Electron room-objects.ts；与 RoomBoard / ChatBars.Goal 同口径） ----------

/** 非空字符串（允许空白），其它类型为 null。 */
private fun inworldStr(value: Json.Value?): String? =
    (value as? Json.Value.StringValue)?.value?.takeIf { it.isNotEmpty() }

/** 有限数字，其它类型按 0。 */
private fun inworldNum(value: Json.Value?): Double {
    val raw = (value as? Json.Value.NumberValue)?.raw ?: return 0.0
    return raw.toDoubleOrNull()?.takeIf { it.isFinite() } ?: 0.0
}

private class RawTask(val id: String, val goal: String, val status: String, val startedAt: Double)

private class RawTodo(val id: String, val text: String, val done: Boolean, val createdAt: Double)

/** 解码并排序群待办：未完成在前，再按 createdAt 升序，最后按 id。 */
private fun decodeTodos(raw: Json.Value?): List<RawTodo> {
    val items = ArrayList<RawTodo>()
    for (entry in asArray(raw) ?: return emptyList()) {
        val obj = asObject(entry) ?: continue
        val id = inworldStr(obj.members["id"]) ?: continue
        val text = inworldStr(obj.members["text"]) ?: continue
        items.add(RawTodo(id, text, asBoolean(obj.members["done"]) == true, inworldNum(obj.members["createdAt"])))
    }
    return items.sortedWith(compareBy<RawTodo> { if (it.done) 1 else 0 }.thenBy { it.createdAt }.thenBy { it.id })
}

/** 解码白板任务看板的开放任务（active/review/blocked）：按 startedAt 升序，再按 id。任务 id 缺失用键名，status 缺省 active。 */
private fun decodeOpenTasks(raw: Json.Value?): List<RawTask> {
    val map = asObject(raw) ?: return emptyList()
    val open = ArrayList<RawTask>()
    for ((key, value) in map.members) {
        val obj = asObject(value) ?: continue
        val rawStatus = inworldStr(obj.members["status"]) ?: "active"
        val status = if (rawStatus in TASK_STATUSES) rawStatus else "active"
        if (status !in OPEN_TASK_STATUSES) continue
        open.add(RawTask(inworldStr(obj.members["id"]) ?: key, inworldStr(obj.members["goal"]) ?: "", status, inworldNum(obj.members["startedAt"])))
    }
    return open.sortedWith(compareBy<RawTask> { it.startedAt }.thenBy { it.id })
}

private class RawGoal(val title: String, val current: String?, val stages: List<InworldGoalStage>)

/** 阶段状态归一化：passed / done → 已完成，active → 进行中，其余 → 待开始。 */
fun stageStateOf(status: String): RoomGoalStageState = when (status) {
    "passed", "done" -> RoomGoalStageState.DONE
    "active" -> RoomGoalStageState.ACTIVE
    else -> RoomGoalStageState.PENDING
}

/** 解码群目标：标题取 title 或 objective；阶段只收有标题的条目，status 缺省 pending；current 是阶段 id 或标题字符串。 */
private fun decodeGoal(raw: Json.Value?): RawGoal? {
    val obj = asObject(raw) ?: return null
    val title = inworldStr(obj.members["title"]) ?: inworldStr(obj.members["objective"]) ?: return null
    val stages = ArrayList<InworldGoalStage>()
    for (item in asArray(obj.members["stages"]) ?: emptyList()) {
        val stage = asObject(item)
        val stageTitle = inworldStr(stage?.members?.get("title")) ?: continue
        val status = inworldStr(stage?.members?.get("status")) ?: "pending"
        stages.add(InworldGoalStage(id = inworldStr(stage?.members?.get("id")), title = stageTitle, state = stageStateOf(status)))
    }
    return RawGoal(title, inworldStr(obj.members["current"]), stages)
}

/**
 * 解码一个房间的信息面板数据。任务卡按 startedAt 升序、待办未完成在前再按 createdAt 升序，
 * 再按条数上限截断并记下溢出数量；任务目标为空的任务不显示。不修改输入，不抛错。
 */
fun decodeInworldInfo(roomRaw: Json.Value?, work: Json.Value?, roomId: String): InworldInfo {
    val room = asObject(roomRaw) ?: return EMPTY_INFO
    val open = decodeOpenTasks(room.members["tasks"]).filter { it.goal.trim().isNotEmpty() }
    val todos = decodeTodos(room.members["todos"])
    val goal = decodeGoal(room.members["goal"])
    return InworldInfo(
        tasks = open.take(INWORLD_MAX_TASK_CARDS).map { InworldTaskCard(id = it.id, goal = it.goal, status = it.status) },
        taskOverflow = maxOf(0, open.size - INWORLD_MAX_TASK_CARDS),
        todos = todos.take(INWORLD_MAX_TODOS).map { InworldTodo(id = it.id, text = it.text, done = it.done) },
        todoOverflow = maxOf(0, todos.size - INWORLD_MAX_TODOS),
        goal = goal?.let(::goalProgressOf),
        tools = decodeTools(work, roomId)
    )
}

/** 阶段进度：current 优先匹配阶段 id、其次阶段标题，都没有再取首个 active。 */
private fun goalProgressOf(goal: RawGoal): InworldGoalProgress {
    val stages = goal.stages
    val current = goal.current
    var index = if (current == null) -1 else stages.indexOfFirst { it.id == current }
    if (index < 0 && current != null) index = stages.indexOfFirst { it.title == current }
    if (index < 0) index = stages.indexOfFirst { it.state == RoomGoalStageState.ACTIVE }
    val currentStage = stages.getOrNull(index)
    return InworldGoalProgress(
        title = goal.title,
        stages = stages,
        done = stages.count { it.state == RoomGoalStageState.DONE },
        total = stages.size,
        currentIndex = if (currentStage == null) null else index,
        currentTitle = currentStage?.title,
        currentState = currentStage?.state
    )
}

/** 座位成员的工具：work.rooms[roomId] 里该 botId 的首个非空 tool 优先，缺失回退 work.bots[botId].tool。 */
private fun decodeTools(work: Json.Value?, roomId: String): Map<String, String> {
    val tools = LinkedHashMap<String, String>()
    val workRecord = asObject(work) ?: return tools
    for (raw in asArray(asObject(workRecord.members["rooms"])?.members?.get(roomId)) ?: emptyList()) {
        val entry = asObject(raw)
        val botId = inworldStr(entry?.members?.get("botId")) ?: continue
        val tool = inworldStr(entry?.members?.get("tool")) ?: continue
        if (botId !in tools) tools[botId] = tool
    }
    val bots = asObject(workRecord.members["bots"])
    if (bots != null) {
        for ((botId, raw) in bots.members) {
            val tool = inworldStr(asObject(raw)?.members?.get("tool")) ?: continue
            if (botId !in tools) tools[botId] = tool
        }
    }
    return tools
}

// ---------- 面板几何 ----------

private fun inBox(cell: PixelGridPoint, box: PixelRoomBox): Boolean =
    cell.x >= box.x && cell.x < box.x + box.width && cell.y >= box.y && cell.y < box.y + box.height

private fun intersects(a: InworldRect, b: InworldRect): Boolean =
    a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y

/** 格 (x, y) 起高 heightInCells 格的矩形（世界源像素）。 */
private fun cellRect(x: Int, y: Int, heightInCells: Int): InworldRect = InworldRect(
    x = (x * PIXEL_CAMERA_CELL_PX).toDouble(),
    y = (y * PIXEL_CAMERA_CELL_PX).toDouble(),
    width = PIXEL_CAMERA_CELL_PX.toDouble(),
    height = (heightInCells * PIXEL_CAMERA_CELL_PX).toDouble()
)

/** 把世界源像素矩形换算成 CSS 像素并钳在画布内；裁剪后不足 1 CSS 像素返回 null。 */
private fun toAnchor(rect: InworldRect, camera: PixelCameraFrame, k: Double, view: PixelView): InworldAnchor? {
    val x = (rect.x - camera.x) * k
    val y = (rect.y - camera.y) * k
    val left = maxOf(0.0, x)
    val top = maxOf(0.0, y)
    val right = minOf(view.cssW, x + rect.width * k)
    val bottom = minOf(view.cssH, y + rect.height * k)
    if (right - left < 1 || bottom - top < 1) return null
    return InworldAnchor(left = left, top = top, width = right - left, height = bottom - top)
}

/** 算出锚点与避让之前的面板。 */
private class PendingPanel(
    val kind: InworldPanelKind,
    val id: String,
    val rect: InworldRect,
    val rows: List<InworldRow>,
    val marks: List<InworldMark>,
    val compact: Boolean,
    val tasks: List<InworldTaskCard> = emptyList(),
    val taskOverflow: Int = 0,
    val todos: List<InworldTodo> = emptyList(),
    val todoOverflow: Int = 0,
    val goal: InworldGoalProgress? = null,
    val botId: String? = null,
    val tool: String? = null
)

/**
 * 算出建筑内部当前画面上的信息面板。
 * 只有 level 为 ROOM 且 roomId 命中布局里的房间时生效（小镇全景、Bot 私聊、无布局均为空）。
 * 面板只在对应家具瓦片已由 [PixelFurniturePlacer.placeRoom] 落定时产出（design 决策 inworld-panel-geometry）：
 * 白板在内部左上、便签墙在内部右上、目标条在门同列的内部顶行，各宽一格、高 32 源像素（只占顶两行）；
 * 显示器面板在该座位显示器（seat.x+1, seat.y+1）的正下方一格行内，16×12 源像素。
 * 避让：房间里每个可见小人（含访客与 Agent）取身体框与头顶状态图标框，面板与其中任一相交则 textVisible=false。
 * 坐标换算与热区一致：left = (worldX − camera.x) × scale / dpr。不修改输入，不读写存储或日志。
 */
fun computeInworldPanels(input: InworldInput): List<InworldPanel> {
    val layout = input.layout ?: return emptyList()
    if (input.level != PixelViewLevel.ROOM) return emptyList()
    val roomId = input.roomId ?: return emptyList()
    val room = layout.rooms.firstOrNull { it.roomId == roomId } ?: return emptyList()
    return computeInworldPanels(input, decodeInworldInfo(input.roomRaw, input.work, room.roomId))
}

/**
 * 同 [computeInworldPanels]，但用调用方已解码的信息（[decodeInworldInfo]）：渲染层每一帧都要按镜头与小人重算面板，
 * 据此不必反复解析 JSON。数据不变时两条入口的结果（含 [inworldPanelsSignature]）逐项一致。
 */
fun computeInworldPanels(input: InworldInput, info: InworldInfo): List<InworldPanel> {
    val layout = input.layout ?: return emptyList()
    if (input.level != PixelViewLevel.ROOM) return emptyList()
    val roomId = input.roomId ?: return emptyList()
    val room = layout.rooms.firstOrNull { it.roomId == roomId } ?: return emptyList()
    val furniture = PixelFurniturePlacer.placeRoom(room)
    val k = input.camera.scale / (if (input.view.dpr > 0) input.view.dpr else 1.0)
    val compact = k < INWORLD_COMPACT_BELOW_CSS_SCALE
    val obstacles = characterObstacles(room, input)
    fun cellOf(id: String): PixelFurniture? = furniture.firstOrNull { it.id == id }
    val pending = ArrayList<PendingPanel>()
    val whiteboard = cellOf(PixelFurniturePlacer.ID_WHITEBOARD)
    if (whiteboard != null && info.tasks.isNotEmpty()) {
        pending.add(whiteboardPanel(cellRect(whiteboard.x, whiteboard.y, 2), info, compact))
    }
    val stickyWall = cellOf(PixelFurniturePlacer.ID_STICKY_WALL)
    if (stickyWall != null && info.todos.isNotEmpty()) {
        pending.add(stickyWallPanel(cellRect(stickyWall.x, stickyWall.y, 2), info, compact))
    }
    val goalBar = cellOf(PixelFurniturePlacer.ID_GOAL_BAR)
    val goal = info.goal
    if (goalBar != null && goal != null) pending.add(goalBarPanel(cellRect(goalBar.x, goalBar.y, 2), goal, compact))
    for (seat in room.seats) {
        val tool = info.tools[seat.botId] ?: continue
        val monitor = furniture.firstOrNull {
            it.id == PixelFurniturePlacer.ID_SEAT_DESK && it.x == seat.x + 1 && it.y == seat.y + 1 && it.tile == PixelFurniturePlacer.TILE_MONITOR
        } ?: continue
        // 显示器正下方一格的行内（第四行），不压显示器与工位桌
        pending.add(
            monitorPanel(
                InworldRect(
                    x = (monitor.x * PIXEL_CAMERA_CELL_PX).toDouble(),
                    y = ((monitor.y + 1) * PIXEL_CAMERA_CELL_PX).toDouble(),
                    width = PIXEL_CAMERA_CELL_PX.toDouble(),
                    height = INWORLD_MONITOR_PANEL_HEIGHT.toDouble()
                ),
                seat.botId,
                tool,
                compact
            )
        )
    }
    val out = ArrayList<InworldPanel>()
    for (panel in pending) {
        val anchor = toAnchor(panel.rect, input.camera, k, input.view) ?: continue
        val textVisible = obstacles.none { intersects(it, panel.rect) }
        out.add(finalize(panel, anchor, textVisible))
    }
    return out
}

private fun finalize(panel: PendingPanel, anchor: InworldAnchor, textVisible: Boolean): InworldPanel {
    val base = InworldPanelBase(
        id = panel.id,
        labelKey = panel.kind,
        rect = panel.rect,
        anchor = anchor,
        textVisible = textVisible,
        compact = panel.compact,
        rows = panel.rows,
        marks = panel.marks
    )
    return when (panel.kind) {
        InworldPanelKind.WHITEBOARD -> InworldPanel.Whiteboard(base, panel.tasks, panel.taskOverflow)
        InworldPanelKind.STICKY_WALL -> InworldPanel.StickyWall(base, panel.todos, panel.todoOverflow)
        InworldPanelKind.GOAL_BAR -> InworldPanel.GoalBar(base, checkNotNull(panel.goal))
        InworldPanelKind.MONITOR -> InworldPanel.Monitor(base, checkNotNull(panel.botId), checkNotNull(panel.tool))
    }
}

/** 房间里每个可见小人的身体框与状态图标框（世界源像素）：cell 落在房间包围盒内的 Bot 与 Agent，走动中跟随小人层的落点。 */
private fun characterObstacles(room: PixelRoomBox, input: InworldInput): List<InworldRect> {
    val layout = input.layout ?: return emptyList()
    val frame = input.frame
    val boxes = ArrayList<InworldRect>()
    fun push(who: PixelSprite) {
        val cell = who.cell
        if (who.floorId != layout.floorId || cell == null || !inBox(cell, room)) return
        val origin = PixelSpriteGeometry.worldOrigin(who, input.previous, input.staticFrames, input.stepProgress, frame) ?: return
        // 身体框：小人热区与悬停高亮共用的 PIXEL_SPRITE_BODY（不是整帧：手臂与道具伸出的 2–4 源像素不算身体）
        boxes.add(
            InworldRect(
                x = (origin.x + PIXEL_SPRITE_BODY.x).toDouble(),
                y = (origin.y + PIXEL_SPRITE_BODY.y).toDouble(),
                width = PIXEL_SPRITE_BODY.width.toDouble(),
                height = PIXEL_SPRITE_BODY.height.toDouble()
            )
        )
        // 状态图标：画在帧顶正上方、横向居中（与小人层的落点一致）
        val icon = PixelBubbles.STATUS_ICON_PX
        boxes.add(
            InworldRect(
                x = (origin.x + (frame.width - icon) / 2).toDouble(),
                y = (origin.y - icon).toDouble(),
                width = icon.toDouble(),
                height = icon.toDouble()
            )
        )
    }
    for (who in input.sprites) push(who)
    return boxes
}

/** 面板的位图色块：底一整块、四边各 1 源像素边框。 */
private fun panelMarks(rect: InworldRect, background: InworldPaletteSlot): List<InworldMark> {
    val b = INWORLD_BORDER
    return listOf(
        InworldMark(rect, background),
        InworldMark(InworldRect(rect.x, rect.y, rect.width, b.toDouble()), InworldPaletteSlot.BORDER),
        InworldMark(InworldRect(rect.x, rect.y + rect.height - b, rect.width, b.toDouble()), InworldPaletteSlot.BORDER),
        InworldMark(InworldRect(rect.x, rect.y + b, b.toDouble(), rect.height - 2 * b), InworldPaletteSlot.BORDER),
        InworldMark(InworldRect(rect.x + rect.width - b, rect.y + b, b.toDouble(), rect.height - 2 * b), InworldPaletteSlot.BORDER)
    )
}

/** 面板内文字区的行：自顶边框起、到保留区之上均分。 */
private fun textRows(rect: InworldRect, count: Int, inset: Int, reserveBottom: Int = 0): List<InworldRow> {
    val top = INWORLD_BORDER.toDouble()
    val height = rect.height - 2 * INWORLD_BORDER - reserveBottom
    return List(count) { index -> InworldRow(top = top + (index * height) / count, height = height / count, inset = inset) }
}

/** 行内垂直居中的一块形状（世界源像素），水平离面板左缘 SHAPE_INSET。 */
private fun shapeInRow(rect: InworldRect, row: InworldRow, size: Int): InworldRect = InworldRect(
    x = rect.x + SHAPE_INSET,
    y = rect.y + row.top + (row.height - size) / 2,
    width = size.toDouble(),
    height = size.toDouble()
)

/** 实心方块：任务 active、已完成的待办、显示器工具标记。 */
private fun solid(marks: MutableList<InworldMark>, box: InworldRect, slot: InworldPaletteSlot) {
    marks.add(InworldMark(box, slot))
}

/** 空心方框（1 源像素边）：任务 review 与未完成待办的勾选框。 */
private fun outline(marks: MutableList<InworldMark>, box: InworldRect, slot: InworldPaletteSlot) {
    val x = box.x
    val y = box.y
    val width = box.width
    val height = box.height
    marks.add(InworldMark(InworldRect(x, y, width, 1.0), slot))
    marks.add(InworldMark(InworldRect(x, y + height - 1, width, 1.0), slot))
    marks.add(InworldMark(InworldRect(x, y + 1, 1.0, height - 2), slot))
    marks.add(InworldMark(InworldRect(x + width - 1, y + 1, 1.0, height - 2), slot))
}

/** 叉形（两条对角线各一源像素宽）：任务 blocked。 */
private fun cross(marks: MutableList<InworldMark>, box: InworldRect, slot: InworldPaletteSlot) {
    val last = box.width.toInt() - 1
    for (index in 0..last) {
        marks.add(InworldMark(InworldRect(box.x + index, box.y + index, 1.0, 1.0), slot))
        marks.add(InworldMark(InworldRect(box.x + last - index, box.y + index, 1.0, 1.0), slot))
    }
}

private fun whiteboardPanel(rect: InworldRect, info: InworldInfo, compact: Boolean): PendingPanel {
    val rows = textRows(rect, if (compact) 1 else info.tasks.size + (if (info.taskOverflow > 0) 1 else 0), SHAPE_INSET + SHAPE + TEXT_GAP)
    val marks = panelMarks(rect, InworldPaletteSlot.PANEL).toMutableList()
    if (!compact) {
        for ((index, task) in info.tasks.withIndex()) {
            val row = rows.getOrNull(index) ?: continue
            val box = shapeInRow(rect, row, SHAPE)
            // 状态形状各异，不只靠颜色：active 实心方块、review 空心方框、blocked 叉形
            when (task.status) {
                "active" -> solid(marks, box, InworldPaletteSlot.TASK_ACTIVE)
                "review" -> outline(marks, box, InworldPaletteSlot.TASK_REVIEW)
                else -> cross(marks, box, InworldPaletteSlot.TASK_BLOCKED)
            }
        }
    }
    return PendingPanel(InworldPanelKind.WHITEBOARD, InworldPanelKind.WHITEBOARD.key, rect, rows, marks, compact, tasks = info.tasks, taskOverflow = info.taskOverflow)
}

private fun stickyWallPanel(rect: InworldRect, info: InworldInfo, compact: Boolean): PendingPanel {
    val rows = textRows(rect, if (compact) 1 else info.todos.size + (if (info.todoOverflow > 0) 1 else 0), SHAPE_INSET + CHECK + TEXT_GAP)
    val marks = panelMarks(rect, InworldPaletteSlot.PANEL).toMutableList()
    if (!compact) {
        for ((index, todo) in info.todos.withIndex()) {
            val row = rows.getOrNull(index) ?: continue
            val box = shapeInRow(rect, row, CHECK)
            // 勾选形状：已完成是实心方块，未完成是空心方框
            if (todo.done) solid(marks, box, InworldPaletteSlot.DONE) else outline(marks, box, InworldPaletteSlot.BORDER)
        }
    }
    return PendingPanel(InworldPanelKind.STICKY_WALL, InworldPanelKind.STICKY_WALL.key, rect, rows, marks, compact, todos = info.todos, todoOverflow = info.todoOverflow)
}

private fun goalBarPanel(rect: InworldRect, goal: InworldGoalProgress, compact: Boolean): PendingPanel {
    val hasStages = goal.stages.isNotEmpty()
    // 有阶段时面板底部留给进度条；摘要单行、或标题与进度文字两行都排在进度条之上
    val rows = textRows(rect, if (compact) 1 else 2, INWORLD_BORDER, if (hasStages) GOAL_PROGRESS_RESERVE else 0)
    val marks = panelMarks(rect, InworldPaletteSlot.PANEL).toMutableList()
    if (hasStages) {
        val barY = rect.y + rect.height - INWORLD_BORDER - PROGRESS_BOTTOM_GAP - PROGRESS_HEIGHT
        val barX = rect.x + PROGRESS_SIDE_INSET
        val barWidth = rect.width - 2 * PROGRESS_SIDE_INSET
        val total = goal.stages.size
        for ((index, stage) in goal.stages.withIndex()) {
            val x0 = barX + (index * barWidth) / total
            val x1 = barX + ((index + 1) * barWidth) / total
            // 已完成分段是 3 源像素高的条，未完成分段是居中的 1 源像素细线：形状本身区分完成状态，不只靠颜色
            if (stage.state == RoomGoalStageState.DONE) {
                marks.add(InworldMark(InworldRect(x0, barY, x1 - x0, PROGRESS_HEIGHT.toDouble()), InworldPaletteSlot.DONE))
            } else {
                marks.add(InworldMark(InworldRect(x0, barY + 1, x1 - x0, PROGRESS_PENDING_HEIGHT.toDouble()), InworldPaletteSlot.PENDING))
            }
        }
    }
    return PendingPanel(InworldPanelKind.GOAL_BAR, InworldPanelKind.GOAL_BAR.key, rect, rows, marks, compact, goal = goal)
}

private fun monitorPanel(rect: InworldRect, botId: String, tool: String, compact: Boolean): PendingPanel {
    val rows = textRows(rect, 1, SHAPE_INSET + SHAPE + TEXT_GAP)
    val marks = panelMarks(rect, InworldPaletteSlot.MONITOR_PANEL).toMutableList()
    rows.firstOrNull()?.let { solid(marks, shapeInRow(rect, it, SHAPE), InworldPaletteSlot.TASK_ACTIVE) }
    return PendingPanel(InworldPanelKind.MONITOR, "monitor:$botId", rect, rows, marks, compact, botId = botId, tool = tool)
}

/** 全部面板的位图色块（渲染层的信息绘制层）。 */
fun toInworldDrawLayer(panels: List<InworldPanel>): InworldDrawLayer = InworldDrawLayer(marks = panels.flatMap { it.marks })

/**
 * 面板集合的内容签名：类别、数据、是否显示文字与摘要标记变化时才不同；锚点变化（镜头平移缩放、走动）不影响它。
 * 外壳据此决定重建文字元素还是只更新位置。
 */
fun inworldPanelsSignature(panels: List<InworldPanel>): String = buildString {
    // 文本一律写成「长度:内容」，分隔符不会与内容混淆。
    fun text(value: String) {
        append(value.length).append(':').append(value)
    }
    for (panel in panels) {
        append('[')
        text(panel.id)
        append(panel.textVisible).append('|').append(panel.compact)
        when (panel) {
            is InworldPanel.Whiteboard -> {
                for (task in panel.tasks) {
                    append('|')
                    text(task.id)
                    append(',')
                    text(task.goal)
                    append(',')
                    text(task.status)
                }
                append('|').append(panel.overflow)
            }
            is InworldPanel.StickyWall -> {
                for (todo in panel.todos) {
                    append('|')
                    text(todo.id)
                    append(',')
                    text(todo.text)
                    append(',').append(todo.done)
                }
                append('|').append(panel.overflow)
            }
            is InworldPanel.GoalBar -> {
                append('|')
                text(panel.goal.title)
                for (stage in panel.goal.stages) {
                    append('|')
                    text(stage.id.orEmpty())
                    append(',')
                    text(stage.title)
                    append(',')
                    text(stage.state.name)
                }
                append('|').append(panel.goal.currentIndex)
            }
            is InworldPanel.Monitor -> {
                append('|')
                text(panel.botId)
                append(',')
                text(panel.tool)
            }
        }
        append(']')
    }
}
