package work.keepwriting.core

import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

/**
 * 玩家化身（pixel-office-player-avatar）的纯逻辑：不依赖 android.*、不读墙钟与随机数。
 * 对齐 Electron src/renderer/pixel/avatar.ts、done-effect.ts、draw-floor.ts 的 avatarFacingOverride 与 draw-town.ts 的蝴蝶季节过滤。
 *
 * 化身状态只存在渲染层（不进 Scene 与 encodeScene，golden 不变）：出生在广场开放区中心格；
 * 点按可走格沿 A* 路径逐格走（每步 [BEAT_MS]），只按可走格碰撞，不参与 Bot 的冲突结算；
 * 位置与所在建筑按主机存本机，恢复与布局变化时按当前布局重新校验；
 * 相邻格交互走通用登记表（村民 + 公告栏、日历牌等交互物），提示与确认复用热区的动作。
 */

/** 化身每走一步的时长（毫秒）。 */
const val BEAT_MS = 150

/** 持久化坐标的上界（与主进程 pixel-avatar 的校验同一口径）。 */
const val AVATAR_MAX_COORD = 10000

/** 化身本机种子的缺省值与长度上限。 */
const val AVATAR_SEED_DEFAULT = "pixel-avatar"
const val AVATAR_SEED_MAX = 64

/** 相邻提示词条 id：与村民对话、查看公告栏、查看日历（文案由界面经 I18n 按 id 取）。 */
const val AVATAR_PROMPT_TALK = "avatarTalk"

/** 按主机存本机的化身状态：格与所在建筑（室外为 null）。 */
data class AvatarSaved(
    val cell: Cell,
    val roomId: String?
)

/** 一步移动：从 from 到 to 的相邻格与朝向。 */
data class AvatarStep(
    val from: Cell,
    val to: Cell,
    val direction: String
)

/**
 * 化身的运行态（渲染层持有，由 [advanceAvatar] 就地推进）：逻辑终点在移动中是队列最后一个 to，否则是 cell；
 * 走完一步后 cell 才变成 to。
 */
class AvatarRuntime(
    var cell: Cell,
    var facing: String = "down",
    var moving: Boolean = false,
    var roomId: String? = null,
    /** 尚未走完的步（第一项是正在走的一步）。 */
    var path: List<AvatarStep> = emptyList(),
    var stepStartedAt: Long? = null
)

/** 化身相邻格可交互物要做的动作（与热区同一套）：打开某个 Bot，或打开公告栏 / 日历 / 社区告示 / 小镇日报面板。 */
sealed interface AvatarAction {
    data class OpenBot(val botId: String) : AvatarAction
    data object OpenBulletin : AvatarAction
    data object OpenCalendar : AvatarAction
    /** 社区告示牌（pixel-town-development）：打开项目进度面板。 */
    data object OpenProjects : AvatarAction
    /** 信箱（pixel-town-daily-news）：打开小镇日报。 */
    data object OpenMailbox : AvatarAction
}

/** 相邻格可交互物：提示词条 id 与确认时要执行的、与热区相同的动作。 */
data class AvatarInteractable(
    val id: String,
    val cell: Cell,
    val prompt: String,
    val action: AvatarAction
)

/** 常设的额外交互物（公告栏与日历牌由各自的 interactables 函数在调用处叠加）；缺省为空。 */
val AVATAR_EXTRA_INTERACTABLES: List<AvatarInteractable> = emptyList()

/** 绘制用到的化身事实：格与所在建筑（举手朝向覆盖用）。 */
data class AvatarDrawState(
    val cell: Cell,
    val roomId: String?
)

private fun inRect(cell: Cell, x: Int, y: Int, width: Int, height: Int): Boolean =
    cell.x >= x && cell.x < x + width && cell.y >= y && cell.y < y + height

private fun inBounds(layout: PixelFloorLayout, cell: Cell): Boolean =
    cell.x >= 0 && cell.y >= 0 && cell.x < layout.width && cell.y < layout.height

/**
 * 布局能否承载化身：缺布局（像素资源未就绪、场景建不出来）时不画化身、不响应输入。
 * Kotlin 的 [PixelFloorLayout] 把广场与房间包围盒定为必有字段，Electron 里「缺 openArea / rooms 的半成品布局」在这一侧无法构造。
 */
fun avatarLayoutUsable(layout: PixelFloorLayout?): Boolean = layout != null

/** 出生点：广场开放区中心格。 */
fun spawnAvatarCell(layout: PixelFloorLayout): Cell {
    val area = layout.openArea
    return Cell(
        x = area.x + Math.floorDiv(area.width - 1, 2),
        y = area.y + Math.floorDiv(area.height - 1, 2)
    )
}

/** 格所在的建筑：在房间内部或正好是门格时返回 roomId，否则 null（室外）。 */
fun avatarRoomOfCell(layout: PixelFloorLayout, cell: Cell): String? {
    for (room in layout.rooms) {
        if (inRect(cell, room.interior.x, room.interior.y, room.interior.width, room.interior.height) ||
            (cell.x == room.door.x && cell.y == room.door.y)
        ) {
            return room.roomId
        }
    }
    return null
}

/** 值是 0..[AVATAR_MAX_COORD] 的整数（JSON 小数、越界、非数字都按不合法）。 */
private fun isCoord(value: Json.Value?): Boolean {
    val number = asInteger(value) ?: return false
    return number >= 0 && number <= AVATAR_MAX_COORD
}

/**
 * 持久化记录的严格校验：恰含 cell{x,y} 与 roomId，坐标为 0..10000 的整数，roomId 为非空字符串或 JSON null；否则 null。
 * JSON null 与字段缺失在这里不同义：缺键就是形状不符。
 */
fun sanitizeAvatarSaved(raw: Json.Value?): AvatarSaved? {
    val root = raw as? Json.Value.Object ?: return null
    if (root.members.size != 2 || !root.members.containsKey("cell") || !root.members.containsKey("roomId")) return null
    val cell = root.members["cell"] as? Json.Value.Object ?: return null
    if (cell.members.size != 2 || !cell.members.containsKey("x") || !cell.members.containsKey("y")) return null
    if (!isCoord(cell.members["x"]) || !isCoord(cell.members["y"])) return null
    val rawRoom = root.members["roomId"]
    val roomId = when (rawRoom) {
        null, is Json.Value.NullValue -> null
        is Json.Value.StringValue -> rawRoom.value.takeIf { it.isNotEmpty() } ?: return null
        else -> return null
    }
    return AvatarSaved(
        cell = Cell(asInteger(cell.members["x"])!!.toInt(), asInteger(cell.members["y"])!!.toInt()),
        roomId = roomId
    )
}

/** 恢复：记录合法、格在当前布局可走且 roomId 与当前布局一致才采用，否则回广场中心与室外。 */
fun restoreAvatar(layout: PixelFloorLayout, saved: AvatarSaved?): AvatarSaved {
    if (saved != null && inBounds(layout, saved.cell) && isWalkable(layout, saved.cell.x, saved.cell.y) &&
        saved.roomId == avatarRoomOfCell(layout, saved.cell)
    ) {
        return AvatarSaved(cell = Cell(saved.cell.x, saved.cell.y), roomId = saved.roomId)
    }
    return AvatarSaved(cell = spawnAvatarCell(layout), roomId = null)
}

private fun steps(start: Cell, rest: List<Cell>): List<AvatarStep> {
    val out = ArrayList<AvatarStep>()
    var from = start
    for (to in rest) {
        val direction = directionBetween(from, to) ?: return out
        out.add(AvatarStep(from = from, to = to, direction = direction))
        from = to
    }
    return out
}

/**
 * 点按寻路：目标越界或不可走返回 null；从当前逻辑终点（移动中取队列最后一个 to，否则 cell）用 findPath 求路，
 * 去掉起点后替换尚未开始的剩余队列（正在走的一步保留）；不可达返回 null。
 */
fun planClickMove(rules: PathfindingRules, layout: PixelFloorLayout, runtime: AvatarRuntime, target: Cell): List<AvatarStep>? {
    if (!inBounds(layout, target) || !isWalkable(layout, target.x, target.y)) return null
    val walking = runtime.moving && runtime.path.isNotEmpty()
    val start = if (walking) runtime.path.last().to else runtime.cell
    val path = findPath(rules, layout, start, target) ?: return null
    val kept = if (walking) runtime.path.take(1) else emptyList()
    return kept + steps(start, path.drop(1))
}

/** 键盘单步：移动中忽略（返回 null）；否则邻格可走时生成单步路径，不可走返回 null。 */
fun planKeyboardMove(layout: PixelFloorLayout, runtime: AvatarRuntime, direction: String): List<AvatarStep>? {
    if (runtime.moving) return null
    val delta = DIRECTION_DELTAS[direction] ?: return null
    val to = Cell(runtime.cell.x + delta.x, runtime.cell.y + delta.y)
    if (!inBounds(layout, to) || !isWalkable(layout, to.x, to.y)) return null
    return listOf(AvatarStep(from = runtime.cell, to = to, direction = direction))
}

/** 推进一步的结果。 */
data class AvatarAdvance(
    /** 当前这一步的进度 0..1（没有在走的步时为 1）。 */
    val progress: Double,
    /** 正在走的步的起点格（插值用），没有时为 null。 */
    val prevCell: Cell?,
    /** 这一步是否让所在建筑发生变化（供门格进出建筑判定）。 */
    val roomChanged: Boolean
)

/** 推进一步：每步 [BEAT_MS]；进度钳到 [0,1]。走完一步后 cell=to、facing=移动方向、roomId 重算；路径剩余就开始下一步。 */
fun advanceAvatar(runtime: AvatarRuntime, now: Long, layout: PixelFloorLayout): AvatarAdvance {
    val step = runtime.path.firstOrNull()
    val startedAt = runtime.stepStartedAt
    if (step == null || startedAt == null) return AvatarAdvance(progress = 1.0, prevCell = null, roomChanged = false)
    val elapsed = now - startedAt
    val progress = min(1.0, max(0.0, elapsed.toDouble() / BEAT_MS))
    if (progress < 1.0) return AvatarAdvance(progress = progress, prevCell = step.from, roomChanged = false)
    val before = runtime.roomId
    runtime.cell = step.to
    runtime.facing = step.direction
    runtime.roomId = avatarRoomOfCell(layout, step.to)
    runtime.path = runtime.path.drop(1)
    if (runtime.path.isNotEmpty()) {
        runtime.stepStartedAt = now - min(max(elapsed - BEAT_MS, 0), BEAT_MS.toLong())
    } else {
        runtime.moving = false
        runtime.stepStartedAt = null
    }
    return AvatarAdvance(progress = 1.0, prevCell = step.from, roomChanged = before != runtime.roomId)
}

/**
 * 镜头柔跟：保持当前缩放，把化身格中心平移到视口中心（水平方向在扣除对话框 inset 的可用区内）并钳到边界；
 * 再按 progress 在当前帧与目标帧之间线性插值 x / y 后重新钳制。内容不大于视口时钳制的居中结果与当前帧一致。
 */
fun avatarFollowFrame(
    current: PixelCameraFrame,
    avatarCellCentreWorld: PixelWorldPoint,
    bounds: PixelFramingRect,
    viewW: Int,
    viewH: Int,
    minScale: Int,
    insetRight: Int = 0,
    progress: Double = 1.0
): PixelCameraFrame {
    val scale = current.scale
    val target = PixelCamera.clampFrame(
        PixelCameraFrame(
            x = avatarCellCentreWorld.x - PixelCamera.availableWidth(viewW, insetRight) / (2 * scale),
            y = avatarCellCentreWorld.y - viewH / (2 * scale),
            scale = scale
        ),
        bounds,
        viewW,
        viewH,
        minScale,
        insetRight
    )
    return PixelCamera.clampFrame(
        PixelCameraFrame(
            x = current.x + (target.x - current.x) * progress,
            y = current.y + (target.y - current.y) * progress,
            scale = scale
        ),
        bounds,
        viewW,
        viewH,
        minScale,
        insetRight
    )
}

/** 相邻格交互：取曼哈顿距离恰为 1 的候选里 y 升序、x 升序、id 码点序最小的一项；同格不相邻。 */
fun findAdjacentInteractable(avatarCell: Cell, interactables: List<AvatarInteractable>): AvatarInteractable? {
    var best: AvatarInteractable? = null
    for (item in interactables) {
        if (abs(item.cell.x - avatarCell.x) + abs(item.cell.y - avatarCell.y) != 1) continue
        val current = best
        if (current == null || item.cell.y < current.cell.y ||
            (item.cell.y == current.cell.y && (item.cell.x < current.cell.x ||
                (item.cell.x == current.cell.x && codepointCompare(item.id, current.id) < 0)))
        ) {
            best = item
        }
    }
    return best
}

/** 当前取景：OVERVIEW 为小镇全景（含 Bot 私聊仍画全景的情形），ROOM 为建筑内部。 */
data class AvatarView(
    val level: AvatarViewLevel,
    val roomId: String?
)

enum class AvatarViewLevel { OVERVIEW, ROOM }

/**
 * 当前取景可见的村民登记为相邻交互物（动作与热区相同：open-bot），再叠加 extras（公告栏、日历牌等）。
 * 小镇全景取 cell 非 null 且不在任何建筑包围盒内的 Bot 与 Agent；建筑内部取所在楼层且在房间包围盒内的小人。
 */
fun villagerInteractables(
    scene: PixelBuiltScene,
    layout: PixelFloorLayout?,
    view: AvatarView,
    extras: List<AvatarInteractable> = AVATAR_EXTRA_INTERACTABLES
): List<AvatarInteractable> {
    if (layout == null) return emptyList()
    val room = if (view.level == AvatarViewLevel.OVERVIEW || view.roomId == null) {
        null
    } else {
        layout.rooms.firstOrNull { it.roomId == view.roomId }
    }
    fun visible(floorId: String, cell: Cell?): Cell? {
        if (cell == null) return null
        val shown = if (room == null) {
            !isIndoors(layout, cell)
        } else {
            floorId == layout.floorId && inRect(cell, room.x, room.y, room.width, room.height)
        }
        return if (shown) cell else null
    }
    val out = ArrayList<AvatarInteractable>()
    for (bot in scene.bots) {
        visible(bot.floorId, bot.cell)?.let { out.add(AvatarInteractable(bot.botId, it, AVATAR_PROMPT_TALK, AvatarAction.OpenBot(bot.botId))) }
    }
    for (agent in scene.agents) {
        visible(agent.floorId, agent.cell)?.let { out.add(AvatarInteractable(agent.agentId, it, AVATAR_PROMPT_TALK, AvatarAction.OpenBot(agent.agentId))) }
    }
    out.addAll(extras)
    return out
}

/**
 * 化身本机种子的清洗（pixel-office-player-avatar）：去首尾空白后非空且不超过 [AVATAR_SEED_MAX] 个字符（按码点计）才采用，否则回缺省值。
 * 种子只影响外观派生（PixelAppearance.avatarAppearance），不含任何可识别信息。
 */
fun sanitizeAvatarSeed(raw: String?): String {
    val seed = raw?.trim().orEmpty()
    if (seed.isEmpty()) return AVATAR_SEED_DEFAULT
    if (seed.codePointCount(0, seed.length) > AVATAR_SEED_MAX) return AVATAR_SEED_DEFAULT
    return seed
}

// ---------- 完成态动效（对齐 Electron done-effect.ts） ----------

/** 粒子与跳动图标所用的既有调色板槽位（帧清单 statusIcons 的 done 色槽）。 */
const val DONE_PARTICLE_SLOT = "status.done"

/** 打勾图标按完成年龄循环的纵向偏移（源像素）。 */
val DONE_ICON_DY_CYCLE: List<Int> = listOf(0, -2, -1, 0)

/** 每粒粒子的边长（源像素）。 */
const val DONE_PARTICLE_SIZE = 2

/** 一粒粒子左上角相对小人帧原点的源像素坐标。 */
data class DoneParticle(
    val x: Int,
    val y: Int
)

data class DoneEffect(
    /** 打勾图标的纵向偏移（源像素）。 */
    val iconDy: Int,
    /** 四粒粒子，依次在图标的左上、右上、左下、右下外侧。 */
    val particles: List<DoneParticle>
)

/**
 * 完成动效（pixel-office-actor-interaction）：status 为 done 且 doneSeen 非空时返回图标偏移与四粒粒子；其余返回 null（既有渲染输出不变）。
 * 完成年龄 age 取 tick 减 doneSeen 的最大值，至少为 0；iconDy 按 [DONE_ICON_DY_CYCLE] 循环；
 * 粒子以状态图标（水平居中于帧宽 frameW、贴在帧顶之上 iconH 高）为基准，四象限各一粒，距图标边缘 3 加 age 乘 2 源像素向外散开。
 * frameH 是帧高，图标纵向落点由调用方按帧顶对齐，这里不需要。纯逻辑、确定性，不读随机数与墙钟。
 */
fun doneEffectFor(bot: SceneBot, tick: Int, frameW: Int, frameH: Int, iconW: Int, iconH: Int): DoneEffect? {
    if (bot.status != "done") return null
    var latest: Int? = null
    for (seen in bot.doneSeen.values) {
        if (latest == null || seen > latest) latest = seen
    }
    val started = latest ?: return null
    val age = max(0, tick - started)
    val iconDy = DONE_ICON_DY_CYCLE[age % DONE_ICON_DY_CYCLE.size]
    val reach = 3 + age * 2
    val iconX = (frameW - iconW) / 2
    val iconY = -iconH + iconDy
    val left = iconX - DONE_PARTICLE_SIZE - reach
    val right = iconX + iconW + reach
    val top = iconY - DONE_PARTICLE_SIZE - reach
    val bottom = iconY + iconH + reach
    return DoneEffect(
        iconDy = iconDy,
        particles = listOf(
            DoneParticle(left, top),
            DoneParticle(right, top),
            DoneParticle(left, bottom),
            DoneParticle(right, bottom)
        )
    )
}

// ---------- 举手朝向覆盖与环境生物季节可见性（表现层，不改 Scene 输出与 golden） ----------

/**
 * 建筑内部里举手等你处理的小人面对同一房间的玩家化身（interaction 的表现层覆盖，不改 Scene 与格子）：
 * 化身在室内、小人 status 为 waiting、currentRoomId 与化身的 roomId 相同且在同一楼层、两格不同时，
 * 表现朝向取从小人格指向化身的朝向（主导轴 x 优先）；同格没有方向、不同房间、没有化身或不是 waiting 时返回 null，沿用场景 facing。
 */
fun avatarFacingOverride(bot: SceneBot, avatar: AvatarDrawState?, floorId: String): String? {
    if (avatar == null || avatar.roomId == null || bot.status != "waiting") return null
    if (bot.currentRoomId != avatar.roomId || bot.floorId != floorId || bot.cell == null) return null
    if (bot.cell.x == avatar.cell.x && bot.cell.y == avatar.cell.y) return null
    return directionToward(bot.cell, avatar.cell)
}

/** 环境生物的季节可见性（draw-town.ts）：蝴蝶在秋冬不显示，其余物种常显；没有季节信息（daylight 缺省）按可见。 */
fun ambientVisibleInSeason(species: String, season: Season?): Boolean =
    !(species == "butterfly" && (season == Season.AUTUMN || season == Season.WINTER))
