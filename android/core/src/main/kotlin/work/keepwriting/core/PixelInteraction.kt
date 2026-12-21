package work.keepwriting.core

/**
 * 村民互动（scene-spec 的 interaction 分区，变更 electron-office-actor-interaction）：无状态的确定性规则——
 * 朝向优先级、同建筑说话转向、新委派转向与等你处理小人的举手格。对齐 Electron src/main/scene/interaction.ts。
 *
 * 与场景其余部分一样只做纯计算，不读墙钟与随机数（model-scene-purity）；朝向与目标格进入场景与 encodeScene 输出。
 */

private const val PARTITION = "interaction"

/** 实现支持的 interaction 分区取值：规格写成别的写法即硬失败，不静默沿用（scene-supported-values-asserted）。 */
const val FACING_PRIORITY = "displacement,speaking,new-delegation,retain-previous"
const val FACING_NO_PREVIOUS = "default-facing"
const val SPEAKING_SAME_BUILDING = "current-room-id-and-cell-in-room"
const val SPEAKING_LISTENER_FACING = "toward-speaker"
const val SPEAKING_MULTIPLE_SPEAKERS = "bot-id-codepoint-asc"
const val SPEAKING_SPEAKER_FACING = "majority-of-other-bots"
const val DIRECTION_TOWARD = "dominant-axis-x-first"
const val SPEAKING_NO_TARGET = "next-priority"
const val DELEGATION_SOURCE = "live.work.delegations"
const val DELEGATION_TERMINAL_STATUSES = "done,failed,stopped"
const val DELEGATION_PICK = "active-startedAt-max-tie-room-id-codepoint-asc"
const val DELEGATION_TARGET = "target-room-door"
const val DELEGATION_PREVIOUS_FIELD = "SceneBot.delegationStartedAt"
const val DELEGATION_NEW_WHEN = "startedAt-greater-than-previous"
const val DELEGATION_PREVIOUS_MISSING = "zero"
const val RAISE_SOURCE = "states-waiting"
const val RAISE_TARGET_ROOM = "current-room-id"
const val RAISE_EXCLUDE = "interior-excluding-top-visitor-row-room-seats-and-placed-furniture"
const val RAISE_ORDER = "manhattan-to-door-asc-then-y-asc-then-x-asc"
const val RAISE_ASSIGNMENT = "waiting-bot-id-codepoint-asc"
const val RAISE_OVERFLOW = "keep-normal-target"
const val RAISE_NO_ROOM = "keep-normal-target"

/** 互动规则用到的规格参数，构造时一次性从场景规格读取。 */
data class InteractionRules(
    /** 说话者多数方向的平局方向表（interaction-speaking-turn.directionOrder）。 */
    val directionOrder: List<String>
)

/** 从场景规格读出互动规则；取值改成实现没跟上是硬失败。 */
fun readInteractionRules(spec: SceneSpec): InteractionRules {
    fun supported(id: String, param: String, expected: String): Unit = spec.assertSupported(PARTITION, id, param, expected)
    supported("interaction-facing-priority", "priority", FACING_PRIORITY)
    supported("interaction-facing-priority", "noPrevious", FACING_NO_PREVIOUS)
    supported("interaction-speaking-turn", "sameBuilding", SPEAKING_SAME_BUILDING)
    supported("interaction-speaking-turn", "listenerFacing", SPEAKING_LISTENER_FACING)
    supported("interaction-speaking-turn", "multipleSpeakers", SPEAKING_MULTIPLE_SPEAKERS)
    supported("interaction-speaking-turn", "speakerFacing", SPEAKING_SPEAKER_FACING)
    supported("interaction-speaking-turn", "directionToward", DIRECTION_TOWARD)
    supported("interaction-speaking-turn", "noTarget", SPEAKING_NO_TARGET)
    supported("interaction-delegation-turn", "source", DELEGATION_SOURCE)
    supported("interaction-delegation-turn", "terminalStatuses", DELEGATION_TERMINAL_STATUSES)
    supported("interaction-delegation-turn", "pick", DELEGATION_PICK)
    supported("interaction-delegation-turn", "target", DELEGATION_TARGET)
    supported("interaction-delegation-turn", "previousField", DELEGATION_PREVIOUS_FIELD)
    supported("interaction-delegation-turn", "newWhen", DELEGATION_NEW_WHEN)
    supported("interaction-delegation-turn", "previousMissing", DELEGATION_PREVIOUS_MISSING)
    supported("interaction-delegation-turn", "directionToward", DIRECTION_TOWARD)
    supported("interaction-waiting-raise", "source", RAISE_SOURCE)
    supported("interaction-waiting-raise", "targetRoom", RAISE_TARGET_ROOM)
    supported("interaction-waiting-raise", "exclude", RAISE_EXCLUDE)
    supported("interaction-waiting-raise", "order", RAISE_ORDER)
    supported("interaction-waiting-raise", "assignment", RAISE_ASSIGNMENT)
    supported("interaction-waiting-raise", "overflow", RAISE_OVERFLOW)
    supported("interaction-waiting-raise", "noRoom", RAISE_NO_ROOM)
    val directionOrder = parseDirectionList(spec.list(PARTITION, "interaction-speaking-turn", "directionOrder"), "interaction-speaking-turn.directionOrder")
    if (directionOrder.size != 4 || directionOrder.toSet().size != 4) {
        throw SceneSpecError("场景规格规则 interaction-speaking-turn 的 directionOrder 必须是 up、right、down、left 各一次，实际为 ${directionOrder.joinToString(",")}")
    }
    // directionOrder 是方向表而不是单一取值：四个方向各出现一次即可，调整先后只改变说话者人数并列时取哪个方向。
    return InteractionRules(directionOrder = directionOrder)
}

/**
 * 从一格指向另一格的朝向（directionToward=dominant-axis-x-first）：
 * dx、dy 均为 0 返回 null；|dx| 不小于 |dy| 时取水平轴（dx 大于 0 为 right，否则 left，两轴绝对值相等即 x 优先），
 * 否则取竖直轴（dy 大于 0 为 down，否则 up）。
 */
fun directionToward(from: Cell, to: Cell): String? {
    val dx = to.x - from.x
    val dy = to.y - from.y
    if (dx == 0 && dy == 0) return null
    if (kotlin.math.abs(dx) >= kotlin.math.abs(dy)) return if (dx > 0) "right" else "left"
    return if (dy > 0) "down" else "up"
}

/** 小人当前的 delegationStartedAt：所选有效活动委派的 startedAt，没有有效活动委派为 null。 */
fun delegationStartedAtOf(active: Delegation?): Long? = active?.startedAt

/** 本 tick 是否出现新委派：当前的 delegationStartedAt 严格大于上一场景的值，上一场景缺失或为 null 时按 0。 */
fun hasNewDelegation(current: Long?, previous: Long?): Boolean = current != null && current > (previous ?: 0L)

/** 参与说话规则判定的小人：格、所在房间与是否发言。 */
data class FacingActor(
    val botId: String,
    val cell: Cell,
    val currentRoomId: String?,
    val speaking: Boolean
)

/**
 * 说话规则给出的朝向（interaction-speaking-turn）。roommates 是同建筑的其他小人（同一 currentRoomId 且格在该房间内部或门格），
 * 不含小人自己。非说话者面向 botId 码点最小的说话者；说话者面向其他小人中人数最多的方向，平局按 directionOrder 取先者。
 * 没有目标、与目标同格或方向无定义时返回 null，由调用方落到下一优先级（noTarget=next-priority）。
 */
fun speakingFacing(actor: FacingActor, roommates: List<FacingActor>, directionOrder: List<String>): String? {
    if (actor.speaking) {
        val votes = HashMap<String, Int>()
        for (other in roommates) {
            val direction = directionToward(actor.cell, other.cell)
            if (direction != null) votes[direction] = (votes[direction] ?: 0) + 1
        }
        var best: String? = null
        var bestCount = 0
        // 按 directionOrder 的顺序扫描：人数相同时先出现的方向胜出（平局取先者）。
        for (direction in directionOrder) {
            val count = votes[direction] ?: 0
            if (count > bestCount) {
                best = direction
                bestCount = count
            }
        }
        return best
    }
    // 多个说话者时取 botId 码点字典序最小者（multipleSpeakers=bot-id-codepoint-asc）。
    var speaker: FacingActor? = null
    for (other in roommates) {
        if (other.speaking && (speaker == null || codepointCompare(other.botId, speaker.botId) < 0)) speaker = other
    }
    return if (speaker == null) null else directionToward(actor.cell, speaker.cell)
}

/** 小人的格是否在该房间内部或门格（sameBuilding=current-room-id-and-cell-in-room 的位置条件）。 */
fun inRoomBox(room: PixelRoomBox, cell: Cell): Boolean {
    if (cell.x == room.door.x && cell.y == room.door.y) return true
    return cell.x >= room.interior.x &&
        cell.x < room.interior.x + room.interior.width &&
        cell.y >= room.interior.y &&
        cell.y < room.interior.y + room.interior.height
}

private fun sameCell(a: Cell, b: Cell): Boolean = a.x == b.x && a.y == b.y

/**
 * 一间房的举手格候选（interaction-waiting-raise）：房间内部除最上一行（访客位所在行）、全部成员工位
 * 与已摆放家具格（复用 states-idle-stroll 的 roomFurnitureCells，与踱步同一套家具规则）以外的格，
 * 按到门格的曼哈顿距离升序、再 y 升序、再 x 升序排列。
 */
fun raiseCells(room: PixelRoomBox): List<Cell> {
    val furniture = roomFurnitureCells(room)
    val cells = ArrayList<Cell>()
    for (y in room.interior.y until room.interior.y + room.interior.height) {
        for (x in room.interior.x until room.interior.x + room.interior.width) {
            val cell = Cell(x, y)
            if (y == room.interior.y) continue
            if (room.seats.any { it.x == cell.x && it.y == cell.y }) continue
            if (furniture.any { sameCell(it, cell) }) continue
            cells.add(cell)
        }
    }
    cells.sortWith(compareBy<Cell>({ manhattan(it, room.door) }, { it.y }, { it.x }))
    return cells
}

/**
 * 同房间处于等你处理状态的小人（waitingBotIds 已按 botId 码点升序）依次取第 1、2、3……个举手格（assignment）。
 * 候选不足的小人不出现在结果里（overflow=keep-normal-target），由调用方沿用原目标格。
 */
fun assignRaiseCells(waitingBotIds: List<String>, room: PixelRoomBox): Map<String, Cell> {
    val cells = raiseCells(room)
    val assigned = LinkedHashMap<String, Cell>()
    waitingBotIds.forEachIndexed { index, botId ->
        cells.getOrNull(index)?.let { assigned[botId] = it }
    }
    return assigned
}

/** 按 interaction-facing-priority 取最终朝向所需的全部事实。 */
data class FacingInput(
    /** 上一场景存在且有该小人的记录；为假时取 defaultFacing 且不应用互动朝向。 */
    val hasPrevious: Boolean,
    val cell: Cell?,
    val previousCell: Cell?,
    /** 位移结算给出的朝向：寻路一步、冲突错位或空闲踱步的方向。 */
    val displacementFacing: String,
    /** 说话规则给出的方向，没有有效方向为 null。 */
    val speaking: String?,
    /** 新委派转向目标建筑门格的方向，没有新委派或方向无定义为 null。 */
    val delegation: String?,
    val previousFacing: String,
    val defaultFacing: String
)

private fun sameOptionalCell(a: Cell?, b: Cell?): Boolean =
    if (a == null || b == null) a === b else a.x == b.x && a.y == b.y

/**
 * 最终朝向（interaction-facing-priority）：本 tick 的格与上一场景不同时取位移结算给出的朝向（displacement）；
 * 否则依次取说话转向（speaking）、新委派转向（new-delegation）、上一场景的 facing（retain-previous）。
 */
fun finalFacing(input: FacingInput): String {
    if (!input.hasPrevious) return input.defaultFacing
    if (!sameOptionalCell(input.cell, input.previousCell)) return input.displacementFacing
    return input.speaking ?: input.delegation ?: input.previousFacing
}
