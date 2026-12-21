package work.keepwriting.core

/**
 * 一个 tick 的场景：把场景模型、布局、状态、外观与逐 tick 走动/冲突错位合成小人记录（model-scene-purity）。
 * 对齐 Electron src/main/scene/scene.ts。
 *
 * 场景是 state、live、上一场景与 tick 的纯函数：不读取墙钟时间、随机数、环境变量或平台库，
 * 同一组输入与同一 tick 必须产出逐项相同的场景。
 * - 首帧（previous === null）：所有小人直接位于家或当前所在房间的目标格（visiting-first-scene）。
 * - 后续 tick（previous !== null）：按 visiting-priority 确定目标房间与目标格，
 *   按 conflict-processing-order 依次在同一张小镇地图上做网格 A 星寻路与冲突错位结算；
 *   跨街区移动也从当前格沿道路逐 tick 走过去，floorId 在开始移动的 tick 指向目标街区（pathfinding-cross-block）。
 * - 村民互动（interaction 分区）：等你处理的小人把目标格改为所在建筑门口内侧的举手格；
 *   朝向按位移、同建筑发言、新委派、沿用上一拍的固定优先级计算（interaction-facing-priority）。
 */

/** 场景中每个小人的记录，字段集合固定为这十四项（states-scene-bot-shape）。 */
data class SceneBot(
    val botId: String,
    val floorId: String,
    val cell: Cell?,
    val facing: String,
    val status: String,
    val moving: Boolean,
    val speaking: Boolean,
    val targetCell: Cell?,
    val waitTicks: Int,
    /** 该 Bot 当前有效活动委派的 startedAt，没有有效活动委派为 null（interaction-delegation-turn）。 */
    val delegationStartedAt: Long?,
    val doneSeen: Map<String, Int>,
    val homeRoomId: String?,
    val currentRoomId: String?,
    val memberRoomIds: List<String>
)

/** 场景 agents 数组中每个 Agent 小人的记录，字段集合固定为这六项（states-scene-agent-shape）。 */
data class SceneAgentSprite(
    val agentId: String,
    val floorId: String,
    val cell: Cell?,
    val facing: String,
    val moving: Boolean,
    val status: String
)

class PreviousSceneSnapshot(
    val tick: Int,
    val bots: List<SceneBot>,
    /** 上一场景的环境生物（pixel-office-ambient-actors）；旧夹具没有 ambient 时缺省，生物落在各自锚点。 */
    val ambient: List<SceneAmbient>?
)

/** 构建好的一个 tick 的场景：布局、小人、Agent、环境生物与外观查询。 */
class PixelBuiltScene(
    val tick: Int,
    val model: SceneModel,
    val layoutRules: PixelLayoutRules,
    /** 每个楼层 id（街区 / 开放区标识）指向同一张小镇布局，只有 floorId 标签不同（town-single-map-layout）。 */
    val layouts: Map<String, PixelFloorLayout>,
    /** 按 botId 码点字典序升序。 */
    val bots: List<SceneBot>,
    /** 按 agentId 码点字典序升序。 */
    val agents: List<SceneAgentSprite>,
    /** 环境生物（纯装饰），按 id 码点升序；cell 为 null 表示本 tick 不显示（pixel-office-ambient-actors）。 */
    val ambient: List<SceneAmbient>,
    /** 该 Bot 在本场景的外观。 */
    val appearanceOf: (String) -> PixelAppearance,
    /** 该 Agent 小人在本场景的外观。 */
    val agentAppearanceOf: (String) -> PixelAppearance
)

private class ConflictRules(
    val waitIncrement: Int,
    val maxWaitTicks: Int,
    val sidestepOrder: List<String>
)

private fun readConflictRules(spec: SceneSpec): ConflictRules {
    spec.assertSupported("conflict", "conflict-processing-order", "order", "bot-id-codepoint-asc")
    spec.assertSupported("conflict", "conflict-seat-exclusivity", "seatOwner", "first-assigned")
    spec.assertSupported("conflict", "conflict-occupancy-scope", "scope", "town")
    spec.assertSupported("visiting", "visiting-priority", "priority", "delegation,work-room-change,joined-room,removed-from-room")
    return ConflictRules(
        waitIncrement = spec.int("conflict", "conflict-occupied-cell", "waitIncrement"),
        maxWaitTicks = spec.int("conflict", "conflict-sidestep", "maxWaitTicks"),
        sidestepOrder = parseDirectionList(spec.list("conflict", "conflict-sidestep", "sidestepOrder"), "conflict-sidestep.sidestepOrder")
    )
}

private fun parseCell(raw: Json.Value?): Cell? {
    val obj = asObject(raw) ?: return null
    val x = asInteger(obj.members["x"])
    val y = asInteger(obj.members["y"])
    return if (x == null || y == null) null else Cell(x.toInt(), y.toInt())
}

private fun copyOf(town: PixelFloorLayout, floorId: String): PixelFloorLayout = PixelFloorLayout(
    rules = town.rules,
    floorId = floorId,
    width = town.width,
    height = town.height,
    rooms = town.rooms,
    corridorColumns = town.corridorColumns,
    corridorRows = town.corridorRows,
    openArea = town.openArea,
    openSeatCount = town.openSeatCount,
    cells = town.cells
)

/** 解析夹具中的 previous-scene.json 为 buildScene 可消费的上一场景快照。 */
fun parsePreviousScene(raw: Json.Value?): PreviousSceneSnapshot? {
    val root = asObject(raw) ?: return null
    val tick = asInteger(root.members["tick"])?.toInt() ?: 0
    val bots = ArrayList<SceneBot>()
    for (item in asArray(root.members["bots"]) ?: emptyList()) {
        val obj = asObject(item)
        val botId = obj?.let { nonEmptyString(it.members["botId"]) }
        val floorId = obj?.let { nonEmptyString(it.members["floorId"]) }
        if (obj == null || botId == null || floorId == null) continue
        val doneSeen = LinkedHashMap<String, Int>()
        asObject(obj.members["doneSeen"])?.members?.forEach { (k, v) ->
            val n = asInteger(v)
            if (n != null) doneSeen[k] = n.toInt()
        }
        val memberRoomIds = sortedDistinct(
            (asArray(obj.members["memberRoomIds"]) ?: emptyList()).mapNotNull { nonEmptyString(it) }
        )
        bots.add(
            SceneBot(
                botId = botId,
                floorId = floorId,
                cell = parseCell(obj.members["cell"]),
                facing = nonEmptyString(obj.members["facing"]) ?: "down",
                status = nonEmptyString(obj.members["status"]) ?: "idle",
                moving = asBoolean(obj.members["moving"]) ?: false,
                speaking = asBoolean(obj.members["speaking"]) ?: false,
                targetCell = parseCell(obj.members["targetCell"]),
                waitTicks = asInteger(obj.members["waitTicks"])?.toInt() ?: 0,
                // 旧夹具缺少 delegationStartedAt 时按 null 解析（新委派判定把 null 当作 0）。
                delegationStartedAt = asInteger(obj.members["delegationStartedAt"]),
                doneSeen = doneSeen,
                homeRoomId = nonEmptyString(obj.members["homeRoomId"]),
                currentRoomId = nonEmptyString(obj.members["currentRoomId"]),
                memberRoomIds = memberRoomIds
            )
        )
    }
    val ambient = ArrayList<SceneAmbient>()
    for (item in asArray(root.members["ambient"]) ?: emptyList()) {
        val obj = asObject(item)
        val id = obj?.let { nonEmptyString(it.members["id"]) }
        val species = obj?.let { nonEmptyString(it.members["species"]) }
        if (obj == null || id == null || species == null) continue
        ambient.add(
            SceneAmbient(
                id = id,
                species = species,
                cell = parseCell(obj.members["cell"]),
                facing = nonEmptyString(obj.members["facing"]) ?: "down",
                moving = asBoolean(obj.members["moving"]) ?: false
            )
        )
    }
    return PreviousSceneSnapshot(tick = tick, bots = bots, ambient = ambient)
}

private fun encodeCell(cell: Cell?): Json.Value.Object? = cell?.let { jsonObject("x" to jsonInt(it.x), "y" to jsonInt(it.y)) }

/** 把单个场景编码为可序列化、键序按码点字典序的纯 JSON 对象（用于 golden 快照冻结与断言）。 */
fun encodeScene(scene: PixelBuiltScene): Json.Value.Object = jsonObject(
    "agents" to Json.Value.Array(
        scene.agents.map { agent ->
            jsonObject(
                "agentId" to jsonString(agent.agentId),
                "cell" to encodeCell(agent.cell),
                "facing" to jsonString(agent.facing),
                "floorId" to jsonString(agent.floorId),
                "moving" to jsonBool(agent.moving),
                "status" to jsonString(agent.status)
            )
        }
    ),
    "ambient" to Json.Value.Array(
        scene.ambient.map { creature ->
            jsonObject(
                "cell" to encodeCell(creature.cell),
                "facing" to jsonString(creature.facing),
                "id" to jsonString(creature.id),
                "moving" to jsonBool(creature.moving),
                "species" to jsonString(creature.species)
            )
        }
    ),
    "bots" to Json.Value.Array(
        scene.bots.map { bot ->
            val doneEntries = bot.doneSeen.entries.sortedWith(Comparator { a, b -> codepointCompare(a.key, b.key) })
            jsonObject(
                "botId" to jsonString(bot.botId),
                "cell" to encodeCell(bot.cell),
                "currentRoomId" to bot.currentRoomId?.let(::jsonString),
                "delegationStartedAt" to bot.delegationStartedAt?.let(::jsonLong),
                "doneSeen" to Json.Value.Object(linkedMapOf(*doneEntries.map { it.key to jsonInt(it.value) }.toTypedArray())),
                "facing" to jsonString(bot.facing),
                "floorId" to jsonString(bot.floorId),
                "homeRoomId" to bot.homeRoomId?.let(::jsonString),
                "memberRoomIds" to Json.Value.Array(bot.memberRoomIds.map(::jsonString)),
                "moving" to jsonBool(bot.moving),
                "speaking" to jsonBool(bot.speaking),
                "status" to jsonString(bot.status),
                "targetCell" to encodeCell(bot.targetCell),
                "waitTicks" to jsonInt(bot.waitTicks)
            )
        }
    ),
    "floors" to Json.Value.Array(
        scene.model.floors.map { floor ->
            jsonObject("floorId" to jsonString(floor.floorId), "index" to jsonInt(floor.index), "name" to floor.name?.let(::jsonString))
        }
    ),
    "tick" to jsonInt(scene.tick)
)

private class BotGoal(
    val botId: String,
    val home: SceneHome?,
    val targetRoomId: String?,
    val targetFloorId: String,
    val targetCell: Cell?,
    val memberRoomIds: List<String>
)

private class ResolvedMove(
    val floorId: String,
    val cell: Cell?,
    val facing: String,
    val moving: Boolean,
    val waitTicks: Int
)

private fun sameOptionalCell(a: Cell?, b: Cell?): Boolean = if (a == null || b == null) a === b else a.x == b.x && a.y == b.y

private fun sameRoomIdList(a: List<String>, b: List<String>): Boolean = a.size == b.size && a.indices.all { a[it] == b[it] }

/**
 * 构建场景。state 与 live 是两份原始对象的 value（不含 ok 与 value 信封）；
 * 应用内只有 live 键并入顶层的合并全量对象时把 live 传 null。previous 是上一场景，首帧传 null。
 */
fun buildScene(
    spec: SceneSpec,
    atlas: Atlas,
    state: Json.Value?,
    live: Json.Value?,
    previous: PreviousSceneSnapshot?,
    tick: Int
): PixelBuiltScene {
    val model = buildSceneModel(spec, state)
    val status = StatusContext(spec, state, live, model.rooms)
    val rules = readLayoutRules(spec)
    val pathRules = readPathfindingRules(spec)
    val conflictRules = readConflictRules(spec)
    val strollRules = readIdleStrollRules(spec)
    val interactionRules = readInteractionRules(spec)
    val defaultFacing = spec.string("states", "states-moving", "defaultFacing")
    val openFloorId = model.openFloorId
    val openSeatCount = model.openMembers.size + model.agents.size
    // 一张小镇布局（town-single-map-layout）：广场、全部街区与道路共用同一坐标网格，每个楼层键各贴一份只差 floorId 标签的副本。
    val town = layoutTown(rules, openFloorId, model.floors.map { it.floorId }, model.rooms, openFloorId, openSeatCount)
    val layouts = LinkedHashMap<String, PixelFloorLayout>()
    for (floor in model.floors) {
        layouts[floor.floorId] = if (floor.floorId == town.floorId) town else copyOf(town, floor.floorId)
    }
    // 环境生物（pixel-office-ambient-actors）：由小镇规模派生，在 Bot 与 Agent 结算之后按 id 码点升序结算，不进入占用表。
    val ambientRules = readAmbientRules(spec)
    val ambientCreatures = deriveAmbient(
        ambientRules,
        town,
        ambientBlocks(model.floors.map { it.floorId }, model.rooms, openFloorId)
    )

    val roomIds = model.rooms.map { it.roomId }.toSet()
    val previousBots = HashMap<String, SceneBot>()
    previous?.bots?.forEach { previousBots[it.botId] = it }

    // 目标房间判定：首帧按 model-current-room；有上一场景时按 visiting-priority（delegation → work-room-change → joined-room → removed-from-room → 默认）。
    // 保持 model.botFacts 的码点升序插入顺序：后面访客分组按这个顺序登记。
    val targetRoomOf = LinkedHashMap<String, String?>()
    for (bot in model.botFacts) {
        val botId = bot.botId
        val homeRoomId = model.homeOf[botId]?.roomId
        val previousBot = previousBots[botId]
        if (previous == null || previousBot == null) {
            targetRoomOf[botId] = status.currentRoomId(botId, roomIds, homeRoomId)
            continue
        }
        val delegated = status.delegatedRoomId(botId, roomIds)
        if (delegated != null) {
            targetRoomOf[botId] = delegated
            continue
        }
        val workRoom = status.workRoomId(botId, roomIds)
        if (workRoom != null) {
            targetRoomOf[botId] = workRoom
            continue
        }
        val currentMembers = sortedDistinct(model.membership[botId] ?: emptyList())
        val prevSet = previousBot.memberRoomIds.toSet()
        val joined = currentMembers.firstOrNull { it !in prevSet && it in roomIds }
        if (joined != null) {
            targetRoomOf[botId] = joined
            continue
        }
        val currentSet = currentMembers.toSet()
        val removed = previousBot.memberRoomIds.any { it !in currentSet }
        if (removed) {
            targetRoomOf[botId] = homeRoomId
            continue
        }
        targetRoomOf[botId] = homeRoomId
    }

    // 状态评估提前到目标格计算之前：等你处理的小人要把目标格改成举手格，踱步资格也要看是否空闲。
    // evaluate 是纯函数，与原先在组装时调用的结果一致（currentRoomId 取目标房间，首帧没有上一场景时 doneSeen 传 null）。
    val evaluatedOf = HashMap<String, StatusEvaluation>()
    val activeOf = HashMap<String, Delegation?>()
    for (fact in model.botFacts) {
        val botId = fact.botId
        evaluatedOf[botId] = status.evaluate(
            botId,
            model.sessions[botId] ?: emptyList(),
            targetRoomOf[botId],
            previousBots[botId]?.doneSeen,
            tick
        )
        activeOf[botId] = status.activeDelegation(botId, roomIds)
    }

    // 等你处理的小人走到所在建筑门口内侧的举手格（interaction-waiting-raise）：同房间的等待者按 botId 码点升序
    // （model.botFacts 的顺序）依次取候选格；候选不足或没有所在房间的沿用原目标格。
    val boxOf = HashMap<String, PixelRoomBox>()
    town.rooms.forEach { boxOf[it.roomId] = it }
    val raiseCellOf = HashMap<String, Cell>()
    val waitingByRoom = LinkedHashMap<String, MutableList<String>>()
    for (fact in model.botFacts) {
        val roomId = targetRoomOf[fact.botId]
        if (roomId == null || evaluatedOf[fact.botId]?.status != "waiting") continue
        waitingByRoom.getOrPut(roomId) { ArrayList() }.add(fact.botId)
    }
    for ((roomId, botIds) in waitingByRoom) {
        val box = boxOf[roomId] ?: continue
        raiseCellOf.putAll(assignRaiseCells(botIds, box))
    }

    // 访客位按 botId 码点升序依次占用（layout-visitor-seats）：访客是目标房间不含它为成员的 Bot。
    val residentsByRoom = LinkedHashMap<String, MutableList<String>>()
    for ((botId, roomId) in targetRoomOf) {
        if (roomId == null) continue
        residentsByRoom.getOrPut(roomId) { ArrayList() }.add(botId)
    }
    val visitorOrder = HashMap<String, HashMap<String, Int>>()
    for ((roomId, botIds) in residentsByRoom) {
        val room = model.roomById[roomId]
        val order = HashMap<String, Int>()
        for (botId in byCodepoint(botIds)) {
            if (room?.members?.contains(botId) != true) order[botId] = order.size
        }
        visitorOrder[roomId] = order
    }

    // Agent 小人坐在镇中心广场，不走动，工位格计入小镇占用表（layout-agent-seat）。
    val openLayout = layouts.getValue(openFloorId)
    val agents = model.agents.mapIndexed { index, agent ->
        SceneAgentSprite(
            agentId = agent.agentId,
            floorId = openFloorId,
            cell = openAreaSeat(openLayout, model.openMembers.size + index),
            facing = defaultFacing,
            moving = false,
            status = status.agentStatus(agent.agentId)
        )
    }

    val goals = model.botFacts.map { fact ->
        val botId = fact.botId
        val home = model.homeOf[botId]
        val targetRoomId = targetRoomOf[botId]
        val room = if (targetRoomId == null) null else model.roomById[targetRoomId]
        val targetFloorId = room?.floorId ?: openFloorId
        val layout = layouts.getValue(targetFloorId)
        val raiseCell = raiseCellOf[botId]
        val targetCell = when {
            raiseCell != null -> raiseCell
            // 等你处理的小人沿既有寻路走到举手格，状态保持 waiting；等待消失后目标格自动回到工位或访客位。
            targetRoomId == null -> openAreaSeat(layout, model.openMembers.indexOf(botId))
            room?.members?.contains(botId) == true -> seatOf(layout, targetRoomId, botId)?.let { Cell(it.x, it.y) }
            else -> visitorCell(layout, targetRoomId, visitorOrder[targetRoomId]?.get(botId) ?: -1)
        }
        BotGoal(
            botId = botId,
            home = home,
            targetRoomId = targetRoomId,
            targetFloorId = targetFloorId,
            targetCell = targetCell,
            memberRoomIds = sortedDistinct(model.membership[botId] ?: emptyList())
        )
    }

    fun makeScene(bots: List<SceneBot>, agents: List<SceneAgentSprite>, ambient: List<SceneAmbient>): PixelBuiltScene {
        val facts = model.factOf
        return PixelBuiltScene(
            tick = tick,
            model = model,
            layoutRules = rules,
            layouts = layouts,
            bots = bots,
            agents = agents,
            ambient = ambient,
            appearanceOf = { botId ->
                val fact = facts[botId]
                botAppearance(atlas, botId, fact?.role, fact?.capabilities ?: emptyList(), fact?.isMainBot ?: false)
            },
            agentAppearanceOf = { agentId -> agentAppearance(atlas, agentId) }
        )
    }

    // 首帧（visiting-first-scene）：直接落位，不走动。
    if (previous == null) {
        val firstBots = goals.map { goal ->
            val evaluated = status.evaluate(goal.botId, model.sessions[goal.botId] ?: emptyList(), goal.targetRoomId, null, tick)
            SceneBot(
                botId = goal.botId,
                floorId = goal.targetFloorId,
                cell = goal.targetCell,
                facing = defaultFacing,
                status = evaluated.status,
                moving = false,
                speaking = status.isSpeaking(goal.botId),
                targetCell = goal.targetCell,
                waitTicks = 0,
                doneSeen = evaluated.doneSeen,
                delegationStartedAt = delegationStartedAtOf(activeOf[goal.botId]),
                homeRoomId = goal.home?.roomId,
                currentRoomId = goal.targetRoomId,
                memberRoomIds = goal.memberRoomIds
            )
        }
        // 没有上一场景：环境生物落在各自锚点不动。
        val ambient = stepAmbient(ambientRules, town, ambientCreatures, null, tick, tick, emptyList())
        return makeScene(firstBots, agents, ambient)
    }

    // 逐 tick 结算固定分三遍（conflict-processing-order、states-idle-stroll）：① 静止者与新出现的 Bot，② 踱步者，③ 寻路者。
    // 占用表全镇只有一张（conflict-occupancy-scope 的 scope 为 town）：不同街区的小人与 Agent 在同一格同样互斥。
    val occupied = HashSet<Int>()
    fun markOccupied(c: Cell?) {
        if (c != null) occupied.add(cellKey(c.x, c.y))
    }
    fun isOccupied(x: Int, y: Int): Boolean = occupied.contains(cellKey(x, y))

    for (agent in agents) markOccupied(agent.cell)

    // 其他 Bot 上一拍的站位：踱步者不得进入，即使对方本 tick 已经离开。
    val previousPositions = ArrayList<Pair<String, Cell>>()
    for (bot in previous.bots) {
        bot.cell?.let { previousPositions.add(bot.botId to it) }
    }
    fun isOthersPreviousCell(botId: String, cell: Cell): Boolean =
        previousPositions.any { it.first != botId && it.second.x == cell.x && it.second.y == cell.y }

    // 踱步允许格：建筑内是目标房间内部排除工位、访客位顶行与已摆放家具格；广场是开放区内距自己工位半径内、排除开放工位与广场家具格。
    fun isStrollAllowed(goal: BotGoal, cell: Cell): Boolean {
        if (goal.targetRoomId == null) {
            return goal.targetCell != null &&
                cellKind(town, cell.x, cell.y) == PIXEL_CELL_OPEN_FLOOR &&
                isStrollAllowedOpenCell(town, goal.targetCell, cell, strollRules.openAreaRadius)
        }
        val room = town.rooms.firstOrNull { it.roomId == goal.targetRoomId }
        return room != null && cellKind(town, cell.x, cell.y) == PIXEL_CELL_FLOOR && isStrollAllowedRoomCell(room, cell)
    }

    // 目标未变：currentRoomId、homeRoomId、targetCell 与 memberRoomIds 都与上一场景一致。
    fun targetUnchanged(goal: BotGoal, prev: SceneBot): Boolean =
        sameOptionalCell(prev.targetCell, goal.targetCell) &&
            prev.homeRoomId == (goal.home?.roomId) &&
            prev.currentRoomId == goal.targetRoomId &&
            sameRoomIdList(prev.memberRoomIds, goal.memberRoomIds)

    // 踱步资格（states-idle-stroll）：空闲、目标未变，且上一拍在目标工位，或上一拍在允许格且没在走、也没在等。
    // 走回家或进门途中的空闲 Bot（在走、在等待或在道路与门格上）不满足资格，归第③遍寻路，最终停在工位。
    fun strollEligible(goal: BotGoal, prev: SceneBot, statusNow: String): Boolean {
        if (statusNow != "idle" || prev.cell == null || !targetUnchanged(goal, prev)) return false
        if (goal.targetCell != null && prev.cell.x == goal.targetCell.x && prev.cell.y == goal.targetCell.y) return true
        return !prev.moving && prev.waitTicks == 0 && isStrollAllowed(goal, prev.cell)
    }

    val resolved = HashMap<String, ResolvedMove>()
    val strollers = ArrayList<Pair<BotGoal, SceneBot>>()
    val movers = ArrayList<Pair<BotGoal, SceneBot>>()

    // ① 静止者与新出现的 Bot 先占格。
    for (goal in goals) {
        val prev = previousBots[goal.botId]
        if (prev == null || prev.cell == null) {
            resolved[goal.botId] = ResolvedMove(goal.targetFloorId, goal.targetCell, defaultFacing, moving = false, waitTicks = 0)
            markOccupied(goal.targetCell)
            continue
        }
        // 踱步资格成立的小人不在这里占格：留给第②遍按踱步规则决定走还是留。
        if (strollEligible(goal, prev, evaluatedOf[goal.botId]?.status ?: "idle")) {
            strollers.add(goal to prev)
            continue
        }
        val arrived = goal.targetCell != null && prev.cell.x == goal.targetCell.x && prev.cell.y == goal.targetCell.y
        if (arrived || goal.targetCell == null) {
            // 已在目标格：floorId 指向目标街区（跨街区移动在目标格收尾时不再有走动 tick）。
            resolved[goal.botId] = ResolvedMove(
                floorId = if (arrived) goal.targetFloorId else prev.floorId,
                cell = prev.cell,
                facing = prev.facing,
                moving = false,
                waitTicks = 0
            )
            markOccupied(prev.cell)
            continue
        }
        movers.add(goal to prev)
    }

    // ② 踱步者（botId 码点升序）。
    for ((goal, prev) in strollers) {
        val prevCell = prev.cell ?: continue
        if (previous.tick >= tick) {
            // 同 tick 重建（数据推送）：原样沿用上一拍的格、朝向、走动与等待计数，不转寻路、不被拉回工位。
            resolved[goal.botId] = ResolvedMove(prev.floorId, prevCell, prev.facing, prev.moving, prev.waitTicks)
            markOccupied(prevCell)
            continue
        }
        fun stay() {
            resolved[goal.botId] = ResolvedMove(prev.floorId, prevCell, prev.facing, moving = false, waitTicks = 0)
            markOccupied(prevCell)
        }
        val plan = strollPlan(strollRules, goal.botId, tick)
        if (!plan.walking) {
            stay()
            continue
        }
        val delta = DIRECTION_DELTAS.getValue(plan.direction)
        val nextCell = Cell(prevCell.x + delta.x, prevCell.y + delta.y)
        // 下一格须是允许格、未被占用、也不是其他 Bot 上一拍的站位；不满足则本 tick 留在原格，不增加等待计数、不触发错位。
        if (!isStrollAllowed(goal, nextCell) || isOccupied(nextCell.x, nextCell.y) || isOthersPreviousCell(goal.botId, nextCell)) {
            stay()
            continue
        }
        // 踱步一格：floorId 保持上一拍所在街区，朝向取踱步方向，moving 为 false（不播走路帧），targetCell 保持目标工位。
        resolved[goal.botId] = ResolvedMove(prev.floorId, nextCell, plan.direction, moving = false, waitTicks = 0)
        markOccupied(nextCell)
    }

    // movers 已按 botId 码点升序（goals 来自按 botId 升序的 model.botFacts）。
    for ((goal, prev) in movers) {
        val prevCell = prev.cell ?: continue
        if (previous.tick >= tick) {
            // 同 tick 重建（数据推送）：原样沿用上一拍的格、朝向、走动与等待计数，不重新寻路、不再走一步。
            resolved[goal.botId] = ResolvedMove(prev.floorId, prevCell, prev.facing, prev.moving, prev.waitTicks)
            markOccupied(prevCell)
            continue
        }
        // 跨街区移动（pathfinding-cross-block）：不跳入口格，在同一张小镇地图上从当前格寻路；
        // 开始走动的 tick 把 floorId 置为目标街区，停在原格等待时仍留在原街区。
        val layout = town
        val targetCell = goal.targetCell ?: continue
        val path = findPath(pathRules, layout, prevCell, targetCell)
        if (path == null || path.size < 2) {
            // 目标不可达（pathfinding-goal-unreachable）：停在原格等待。
            resolved[goal.botId] = ResolvedMove(prev.floorId, prevCell, prev.facing, moving = false, waitTicks = prev.waitTicks)
            markOccupied(prevCell)
            continue
        }

        val floorId = if (prev.floorId == goal.targetFloorId) prev.floorId else goal.targetFloorId
        val nextCell = path[1]
        if (!isOccupied(nextCell.x, nextCell.y)) {
            val dir = directionBetween(prevCell, nextCell) ?: prev.facing
            resolved[goal.botId] = ResolvedMove(floorId, nextCell, dir, moving = true, waitTicks = 0)
            markOccupied(nextCell)
            continue
        }

        // 下一格被占用（conflict-occupied-cell）
        val nextWait = prev.waitTicks + conflictRules.waitIncrement
        if (nextWait >= conflictRules.maxWaitTicks) {
            // 达到 maxWaitTicks 执行错开（conflict-sidestep）：在下一格的四个邻格中按 sidestepOrder 取第一个可走且未占用格。
            var chosen: Cell? = null
            for (dir in conflictRules.sidestepOrder) {
                val delta = DIRECTION_DELTAS.getValue(dir)
                val cx = nextCell.x + delta.x
                val cy = nextCell.y + delta.y
                if (cx == prevCell.x && cy == prevCell.y) continue
                if (isWalkable(layout, cx, cy) && !isOccupied(cx, cy)) {
                    chosen = Cell(cx, cy)
                    break
                }
            }
            if (chosen != null) {
                val dir = directionBetween(prevCell, chosen) ?: directionBetween(nextCell, chosen) ?: prev.facing
                resolved[goal.botId] = ResolvedMove(floorId, chosen, dir, moving = true, waitTicks = 0)
                markOccupied(chosen)
            } else {
                resolved[goal.botId] = ResolvedMove(prev.floorId, prevCell, prev.facing, moving = false, waitTicks = conflictRules.maxWaitTicks)
                markOccupied(prevCell)
            }
            continue
        }

        resolved[goal.botId] = ResolvedMove(prev.floorId, prevCell, prev.facing, moving = false, waitTicks = nextWait)
        markOccupied(prevCell)
    }

    // 同建筑（interaction-speaking-turn 的 sameBuilding）：currentRoomId 非 null 且格在该房间内部或门格。
    val actors = ArrayList<FacingActor>()
    for (goal in goals) {
        val cell = resolved[goal.botId]?.cell
        if (cell != null) actors.add(FacingActor(goal.botId, cell, goal.targetRoomId, status.isSpeaking(goal.botId)))
    }
    fun inBuilding(actor: FacingActor): Boolean {
        val box = if (actor.currentRoomId == null) null else boxOf[actor.currentRoomId]
        return box != null && inRoomBox(box, actor.cell)
    }
    // 每个小人按说话规则得到的方向；没有目标、同格或方向无定义为 null，落到下一优先级。
    val speakingDirectionOf = HashMap<String, String?>()
    for (actor in actors) {
        if (!inBuilding(actor)) continue
        val roommates = actors.filter { it.botId != actor.botId && it.currentRoomId == actor.currentRoomId && inBuilding(it) }
        speakingDirectionOf[actor.botId] = speakingFacing(actor, roommates, interactionRules.directionOrder)
    }

    val bots = goals.map { goal ->
        val move = resolved[goal.botId] ?: error("小人 ${goal.botId} 没有结算结果")
        val evaluated = evaluatedOf[goal.botId] ?: error("小人 ${goal.botId} 没有状态评估")
        val prev = previousBots[goal.botId]
        val active = activeOf[goal.botId]
        val delegationStartedAt = delegationStartedAtOf(active)
        // 位移结算给出的朝向（move.facing）原样保留：寻路一步取上一格指向本格，冲突错位取上一格指向错位格，
        // 不相邻时取原下一格指向错位格，仍无定义沿用上一拍；踱步取踱步方向。
        var speaking: String? = null
        var delegation: String? = null
        if (prev != null && sameOptionalCell(move.cell, prev.cell)) {
            speaking = speakingDirectionOf[goal.botId]
            // 新委派转向只在说话规则没有给出方向时生效：转向该委派目标房间的门格，已站在门格或方向无定义时落到下一优先级。
            val targetBox = if (active == null) null else boxOf[active.roomId]
            if (speaking == null && targetBox != null && move.cell != null && hasNewDelegation(delegationStartedAt, prev.delegationStartedAt)) {
                delegation = directionToward(move.cell, targetBox.door)
            }
        }
        val facing = finalFacing(
            FacingInput(
                hasPrevious = prev != null,
                cell = move.cell,
                previousCell = prev?.cell,
                displacementFacing = move.facing,
                speaking = speaking,
                delegation = delegation,
                previousFacing = prev?.facing ?: defaultFacing,
                defaultFacing = defaultFacing
            )
        )
        SceneBot(
            botId = goal.botId,
            floorId = move.floorId,
            cell = move.cell,
            facing = facing,
            status = evaluated.status,
            moving = move.moving,
            speaking = status.isSpeaking(goal.botId),
            targetCell = goal.targetCell,
            waitTicks = move.waitTicks,
            doneSeen = evaluated.doneSeen,
            delegationStartedAt = delegationStartedAt,
            homeRoomId = goal.home?.roomId,
            currentRoomId = goal.targetRoomId,
            memberRoomIds = goal.memberRoomIds
        )
    }
    // 环境生物在 Bot 与 Agent 结算之后结算：村民本 tick 的结算格由它们让行，生物从不进入占用表。
    val ambient = stepAmbient(
        ambientRules,
        town,
        ambientCreatures,
        previous.ambient,
        previous.tick,
        tick,
        (bots.mapNotNull { it.cell } + agents.mapNotNull { it.cell })
    )
    return makeScene(bots, agents, ambient)
}
