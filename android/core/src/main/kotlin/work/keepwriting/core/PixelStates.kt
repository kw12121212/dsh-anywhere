package work.keepwriting.core

/**
 * 小人状态的判定（scene-spec 的 states 分区）。对齐 Electron src/main/scene/states.ts。
 *
 * 所有集合都从 state 与 live 两份原始对象解析，字段缺失或类型不符一律按不成立处理、不报错（degrade-missing-field）。
 * 状态用字符串常量表示（BOT_STATUSES / AGENT_STATUSES），与场景输出和 frames.json 的登记同名。
 * 纯 JVM，零 android.*、零 javax.imageio；不读墙钟与随机数。
 */

val BOT_STATUSES: List<String> = listOf("error", "offline", "paused", "waiting", "working", "done", "idle")

/** Agent 小人的状态只取两值（states-agent）。 */
val AGENT_STATUSES: List<String> = listOf("working", "idle")

class StatusEvaluation(
    val status: String,
    /** 委派 id 到首次观察到 done 的 tick（states-done）。 */
    val doneSeen: Map<String, Int>
)

/** live.work.delegations[roomId][] 里的一条委派登记。 */
data class Delegation(
    val id: String,
    val roomId: String,
    val botId: String,
    val status: String?,
    val startedAt: Long
)

/**
 * state 与 live 的只读视图。live 键优先取 live，缺失时回退 state：
 * 应用内只有 live 键并入顶层的合并全量对象时把 live 传 null。视图键以 state 为先。
 */
private class SceneSource(private val state: Json.Value.Object?, private val live: Json.Value.Object?) {
    fun liveValue(key: String): Json.Value? = live?.members?.get(key).nonNil() ?: state?.members?.get(key).nonNil()

    fun liveObject(key: String): Json.Value.Object? = asObject(liveValue(key))

    fun viewValue(key: String): Json.Value? = state?.members?.get(key).nonNil() ?: live?.members?.get(key).nonNil()

    fun viewObject(key: String): Json.Value.Object? = asObject(viewValue(key))
}

/** 群轮次的 running 与 speaking：布尔取其真值，字符串取其是否非空，数组取长度大于零（degrade-round-shape）。 */
private fun roundFlag(value: Json.Value?): Boolean = when (value) {
    is Json.Value.BoolValue -> value.value
    is Json.Value.StringValue -> value.value.isNotEmpty()
    is Json.Value.Array -> value.items.isNotEmpty()
    else -> false
}

private fun nonEmpty(obj: Json.Value.Object?): Boolean = obj != null && obj.members.isNotEmpty()

private fun hasPending(entries: Json.Value?): Boolean {
    val items = asArray(entries) ?: return false
    return items.any { entry ->
        val request = asObject(entry)
        request != null && (nonEmptyString(request.members["status"]) ?: "pending") == "pending"
    }
}

/** 状态判定用到的一次性索引：对同一组 state 与 live 只解析一遍。 */
class StatusContext(spec: SceneSpec, state: Json.Value?, live: Json.Value?, rooms: List<SceneRoom>) {
    private val source = SceneSource(asObject(state), asObject(live))
    private val priority: List<String>
    private val doneStatus: String
    private val doneTicks: Int
    private val terminal = HashSet<String>()
    private val errorBots = HashSet<String>()
    private val offlineBots = HashSet<String>()
    private val pausedTargets = HashSet<String>()
    private val idlePausedRooms = HashSet<String>()
    private val inbox: Json.Value.Object?
    private val approvalWaiting = HashSet<String>()
    private val requestWaiting = HashSet<String>()
    private val workBots = HashSet<String>()
    private val roomWorking = HashSet<String>()
    private val speaking = HashSet<String>()
    private val delegations = HashMap<String, MutableList<Delegation>>()
    private val workingAgents = HashSet<String>()

    init {
        val priorityList = spec.list("states", "states-priority", "priority")
        // 优先级清单里出现实现不认识的状态时抛错（scene-supported-values-asserted）：否则它会被当成恒不成立而静默跳过。
        for (name in priorityList) {
            if (name !in BOT_STATUSES) throw SceneSpecError("states-priority 的状态 $name 不在实现支持的七个状态之内")
        }
        priority = priorityList
        doneStatus = spec.string("states", "states-done", "doneStatus")
        doneTicks = spec.int("states", "states-done", "doneTicks")
        spec.assertSupported("visiting", "visiting-delegation", "pick", "startedAt-max")
        spec.assertSupported("visiting", "visiting-delegation", "tieBreak", "room-id-codepoint-asc")
        for (status in spec.list("visiting", "visiting-delegation", "terminalStatuses")) terminal.add(status)

        for (value in asArray(source.viewValue("bots")) ?: emptyList()) {
            val bot = asObject(value)
            val botId = bot?.let { nonEmptyString(it.members["id"]) }
            if (bot == null || botId == null) continue
            if (nonEmpty(asObject(bot.members["blocked"])) || nonEmpty(asObject(bot.members["failures"]))) errorBots.add(botId)
            if (asBoolean(bot.members["sessionMissing"]) == true) offlineBots.add(botId)
        }

        val work = source.liveObject("work")
        for (value in asArray(work?.members?.get("paused")) ?: emptyList()) {
            val target = nonEmptyString(asObject(value)?.members?.get("to"))
            if (target != null) pausedTargets.add(target)
        }
        for (room in rooms) {
            if (room.idlePaused) idlePausedRooms.add(room.roomId)
        }

        inbox = source.liveObject("inbox")
        for (value in asArray(work?.members?.get("approvals")) ?: emptyList()) {
            val approval = asObject(value)
            val botId = approval?.let { nonEmptyString(it.members["botId"]) }
            if (approval == null || botId == null || asBoolean(approval.members["answerable"]) == false) continue
            if (nonEmptyString(asObject(approval.members["review"])?.members?.get("status")) == "reviewing") continue
            approvalWaiting.add(botId)
        }
        for (key in listOf("secretRequests", "connectorRequests", "mailRequests")) {
            val requests = source.viewObject(key) ?: continue
            for ((botId, entries) in requests.members) {
                if (hasPending(entries)) requestWaiting.add(botId)
            }
        }

        asObject(work?.members?.get("bots"))?.members?.keys?.let { keys -> workBots.addAll(keys) }
        val workingRooms = asObject(work?.members?.get("rooms"))
        if (workingRooms != null) {
            for (entries in workingRooms.members.values) {
                for (value in asArray(entries) ?: emptyList()) {
                    val entry = asObject(value)
                    val botId = entry?.let { nonEmptyString(it.members["botId"]) }
                    if (entry == null || botId == null) continue
                    roomWorking.add(botId)
                    if (roundFlag(entry.members["speaking"])) speaking.add(botId)
                }
            }
        }

        val byRoom = asObject(work?.members?.get("delegations"))
        if (byRoom != null) {
            for ((roomId, entries) in byRoom.members) {
                for (value in asArray(entries) ?: emptyList()) {
                    val entry = asObject(value)
                    val id = entry?.let { nonEmptyString(it.members["id"]) }
                    val botId = entry?.let { nonEmptyString(it.members["botId"]) }
                    if (entry == null || id == null || botId == null) continue
                    val delegation = Delegation(
                        id = id,
                        roomId = roomId,
                        botId = botId,
                        status = nonEmptyString(entry.members["status"]),
                        startedAt = asInteger(entry.members["startedAt"]) ?: 0L
                    )
                    delegations.getOrPut(botId) { ArrayList() }.add(delegation)
                }
            }
        }

        asObject(work?.members?.get("agents"))?.members?.keys?.let { keys -> workingAgents.addAll(keys) }
    }

    private fun delegationsOf(botId: String): List<Delegation> = delegations[botId] ?: emptyList()

    private fun isWaiting(botId: String, sessions: List<String>): Boolean {
        // state.inbox 存在时只看 inbox.items；缺失时按其余来源逐项判定（states-waiting）。
        if (inbox != null) {
            return (asArray(inbox.members["items"]) ?: emptyList()).any { item -> nonEmptyString(asObject(item)?.members?.get("botId")) == botId }
        }
        if (botId in approvalWaiting || botId in requestWaiting) return true
        val learning = asArray(source.liveObject("learning")?.members?.get(botId))
        if (learning != null && learning.isNotEmpty()) return true
        val callId = nonEmptyString(asObject(source.liveObject("browserHolds")?.members?.get(botId))?.members?.get("callId"))
        if (callId != null) return true
        for (key in listOf("questions", "views")) {
            val entries = source.viewObject(key)
            if (entries != null && sessions.any { it in entries.members }) return true
        }
        return (asArray(source.liveValue("userQuestions")) ?: emptyList()).any { item ->
            val sessionId = nonEmptyString(asObject(item)?.members?.get("sessionId"))
            sessionId != null && sessionId in sessions
        }
    }

    /** 活动委派的目标房间（visiting-delegation）：startedAt 最大，并列取 roomId 码点最小。 */
    fun delegatedRoomId(botId: String, roomIds: Set<String>): String? = activeDelegation(botId, roomIds)?.roomId

    /**
     * 该 Bot 的有效活动委派：status 不在 terminalStatuses 内且目标房间有效，startedAt 最大，并列取 roomId 码点最小。
     * 目标房间的判定（visiting-delegation）与 delegationStartedAt（interaction-delegation-turn）同用这一次挑选。
     */
    fun activeDelegation(botId: String, roomIds: Set<String>): Delegation? {
        val active = delegationsOf(botId).filter { it.status == null || it.status !in terminal }
        val ordered = active.sortedWith(
            compareByDescending<Delegation> { it.startedAt }.then(Comparator { a, b -> codepointCompare(a.roomId, b.roomId) })
        )
        return ordered.firstOrNull { it.roomId in roomIds }
    }

    /** live.work.bots[botId].roomId 指向的有效房间。 */
    fun workRoomId(botId: String, roomIds: Set<String>): String? {
        val workRoom = nonEmptyString(asObject(asObject(source.liveObject("work")?.members?.get("bots"))?.members?.get(botId))?.members?.get("roomId"))
        return if (workRoom != null && workRoom in roomIds) workRoom else null
    }

    /**
     * 当前所在房间（model-current-room）：优先取 live.work.bots[botId].roomId，
     * 其次取活动委派中 startedAt 最大者的 roomId（startedAt 并列时取 roomId 码点最小者），都没有时为家。
     */
    fun currentRoomId(botId: String, roomIds: Set<String>, homeRoomId: String?): String? =
        workRoomId(botId, roomIds) ?: delegatedRoomId(botId, roomIds) ?: homeRoomId

    fun isSpeaking(botId: String): Boolean = botId in speaking

    /**
     * 按 states-priority 的顺序取第一个成立的判定；返回值带上本 tick 的 doneSeen。
     * previousDoneSeen 是上一场景为该 Bot 记录的 doneSeen，首帧没有上一场景时传 null。
     */
    fun evaluate(
        botId: String,
        sessions: List<String>,
        currentRoomId: String?,
        previousDoneSeen: Map<String, Int>?,
        tick: Int
    ): StatusEvaluation {
        // 完成（states-done）：记下每条 done 委派首次观察到的 tick，只保留当前仍为 done 的委派。
        val doneSeen = LinkedHashMap<String, Int>()
        var isDone = false
        var isActive = false
        for (delegation in delegationsOf(botId)) {
            if (delegation.status == doneStatus) {
                val firstSeen = previousDoneSeen?.get(delegation.id) ?: tick
                doneSeen[delegation.id] = firstSeen
                if (tick - firstSeen < doneTicks) isDone = true
            } else if (delegation.status == null || delegation.status !in terminal) {
                isActive = true
            }
        }

        // 七个判定各查各的；idle 恒不命中，其余判定都不成立时才落到空闲（states-idle）。
        val holds: Map<String, () -> Boolean> = mapOf(
            "error" to { botId in errorBots },
            "offline" to { botId in offlineBots },
            "paused" to { botId in pausedTargets || (currentRoomId != null && currentRoomId in idlePausedRooms) },
            "waiting" to { isWaiting(botId, sessions) },
            "working" to { botId in workBots || botId in roomWorking || isActive },
            "done" to { isDone },
            "idle" to { false }
        )
        for (name in priority) {
            if (holds.getValue(name)()) return StatusEvaluation(status = name, doneSeen = doneSeen)
        }
        return StatusEvaluation(status = "idle", doneSeen = doneSeen)
    }

    /** Agent 小人的状态（states-agent）：live.work.agents 含该 agentId 即 working。 */
    fun agentStatus(agentId: String): String = if (agentId in workingAgents) "working" else "idle"
}
