package work.keepwriting.core

/**
 * 场景模型（scene-spec 的 model 分区）：楼层、房间、名册、家的判定与 DSH Agent。
 *
 * 全部规则与参数从场景规格读取（tech/pixel-scene 的 scene-spec-single-source）。
 * 字段缺失或类型不符一律按缺失处理、不报错（degrade-missing-field）。
 * 与 Electron src/main/scene/model.ts 逐段对齐；纯 JVM，零 android.*、零 javax.imageio。
 */

data class SceneFloor(
    val floorId: String,
    val index: Int,
    /** 分组名；开放工位区取规格登记的名称（model-floors-from-sections 的 openFloorName），英文名由界面按界面语言取。 */
    val name: String?
)

data class SceneRoom(
    val roomId: String,
    val floorId: String,
    /** 群名缺失时由界面显示通用名称，不显示原始 session id。 */
    val name: String?,
    /** 去重后按码点字典序升序的成员。 */
    val members: List<String>,
    val idlePaused: Boolean
)

/** 名册事实：名称、角色、颜色与能力取自 state.bots；名册里没有的群成员只有 id。 */
data class BotFact(
    val botId: String,
    val name: String?,
    val role: String?,
    val color: String?,
    val capabilities: List<String>,
    val isMainBot: Boolean
)

/** 家的确定结果（model-home-resolution）：appliedStep 记录命中的是三步中的哪一步。 */
data class SceneHome(
    val botId: String,
    val floorId: String,
    val roomId: String?,
    val appliedStep: Int
)

/** DSH Agent 小人（model-agent-sprite）：不进入 bots 数组，不参与家的确定。 */
data class SceneAgent(
    val agentId: String,
    val name: String?
)

class SceneModel(
    val openFloorId: String,
    /** 分组按 state.sections 数组顺序，开放工位区恒排最后。 */
    val floors: List<SceneFloor>,
    val rooms: List<SceneRoom>,
    val roomById: Map<String, SceneRoom>,
    /** 按 botId 码点字典序升序。 */
    val homes: List<SceneHome>,
    val homeOf: Map<String, SceneHome>,
    /** 按 botId 码点字典序升序，含名册外只有 id 的群成员。 */
    val botFacts: List<BotFact>,
    val factOf: Map<String, BotFact>,
    /** Bot 的归属楼层（model-bot-floor-by-section-id）。 */
    val botFloor: Map<String, String>,
    /** Bot 的会话 id 集合（model-bot-sessions）。 */
    val sessions: Map<String, List<String>>,
    /** Bot 所属房间 id，去重后按码点字典序升序。 */
    val membership: Map<String, List<String>>,
    /** 家在开放工位区且没有房间的 Bot，按 botId 码点字典序升序。 */
    val openMembers: List<String>,
    /** DSH Agent，按 agentId 码点字典序升序；floorId 恒为开放工位区楼层。 */
    val agents: List<SceneAgent>
)

/** 主 Bot 集合取 state.mainBotIds 数组；该键缺失时取 state.mainBotId 单值（model-main-bot）。 */
private fun mainBotIds(state: Json.Value.Object?): Set<String> {
    val ids = asArray(state?.members?.get("mainBotIds"))
    if (ids != null) {
        return ids.filterIsInstance<Json.Value.StringValue>().map { it.value }.filter { it.isNotEmpty() }.toSet()
    }
    val single = nonEmptyString(state?.members?.get("mainBotId"))
    return if (single == null) emptySet() else setOf(single)
}

/** Bot 的会话 id 集合：sessionId 与 parts 的并集，去重后按码点升序。 */
private fun botSessions(bot: Json.Value.Object?): List<String> {
    val values = stringList(bot?.members?.get("parts")).toMutableList()
    val sessionId = nonEmptyString(bot?.members?.get("sessionId"))
    if (sessionId != null) values.add(sessionId)
    return sortedDistinct(values)
}

/** 构建场景模型。state 是 DS-Bot 全量 state 应答的 value 对象（不含 ok 与 value 信封）。 */
fun buildSceneModel(spec: SceneSpec, state: Json.Value?): SceneModel {
    val root = asObject(state)
    val openFloorId = spec.string("model", "model-floors-from-sections", "openFloorId")
    val openFloorName = spec.string("model", "model-floors-from-sections", "openFloorName")
    // 实现只支持下面这些取值（scene-supported-values-asserted）：规格改成别的取值时在这里抛错，不带着旧逻辑静默产出。
    fun supported(id: String, param: String, expected: String): Unit = spec.assertSupported("model", id, param, expected)
    supported("model-home-resolution", "step1", "floor-of-bot-has-room")
    supported("model-home-resolution", "step2", "min-room-id-global")
    supported("model-home-resolution", "step3", "open-floor")
    supported("model-home-resolution", "tieBreak", "room-id-codepoint-asc")
    supported("model-current-room", "fallback", "home")
    supported("model-agent-sprite", "dedupe", "first-occurrence")
    supported("model-agent-sprite", "order", "agent-id-codepoint-asc")
    supported("model-agent-sprite", "sectionId", "ignored")

    // 楼层（model-floors-from-sections）：分组按数组顺序；与开放工位区同名的分组不单列，其房间与 Bot 归入开放工位区。
    val floors = ArrayList<SceneFloor>()
    val floorIndex = HashSet<String>()
    for (value in asArray(root?.members?.get("sections")) ?: emptyList()) {
        val section = asObject(value)
        val sectionId = section?.let { nonEmptyString(it.members["id"]) }
        if (section == null || sectionId == null || sectionId == openFloorId || !floorIndex.add(sectionId)) continue
        floors.add(SceneFloor(floorId = sectionId, index = floors.size, name = nonEmptyString(section.members["name"])))
    }
    floors.add(SceneFloor(floorId = openFloorId, index = floors.size, name = openFloorName))

    fun floorOf(sectionId: String?): String =
        if (sectionId != null && sectionId in floorIndex) sectionId else openFloorId

    // 房间（model-room-floor-by-section-id）：sectionId 缺失、为空或指向不存在的分组时归入开放工位区。
    val rooms = ArrayList<SceneRoom>()
    val roomById = LinkedHashMap<String, SceneRoom>()
    for (value in asArray(root?.members?.get("rooms")) ?: emptyList()) {
        val room = asObject(value)
        val roomId = room?.let { nonEmptyString(it.members["id"]) }
        if (room == null || roomId == null || roomById.containsKey(roomId)) continue
        val entry = SceneRoom(
            roomId = roomId,
            floorId = floorOf(nonEmptyString(room.members["sectionId"])),
            name = nonEmptyString(room.members["name"]),
            members = sortedDistinct(stringList(room.members["members"])),
            idlePaused = asBoolean(room.members["idlePaused"]) == true
        )
        rooms.add(entry)
        roomById[roomId] = entry
    }

    // 名册（model-bot-floor-by-section-id、model-main-bot）。
    val facts = LinkedHashMap<String, BotFact>()
    val botFloor = HashMap<String, String>()
    val sessions = HashMap<String, List<String>>()
    val mainIds = mainBotIds(root)
    for (value in asArray(root?.members?.get("bots")) ?: emptyList()) {
        val bot = asObject(value)
        val botId = bot?.let { nonEmptyString(it.members["id"]) }
        if (bot == null || botId == null || facts.containsKey(botId)) continue
        botFloor[botId] = floorOf(nonEmptyString(bot.members["sectionId"]))
        sessions[botId] = botSessions(bot)
        facts[botId] = BotFact(
            botId = botId,
            name = nonEmptyString(bot.members["name"]),
            role = nonEmptyString(bot.members["role"]),
            color = nonEmptyString(bot.members["color"]),
            capabilities = stringList(bot.members["capabilities"]),
            isMainBot = botId in mainIds
        )
    }
    // 名册里没有的群成员只有 id，归属楼层为开放工位区（model-member-attribution）。
    for (room in rooms) {
        for (member in room.members) {
            if (facts.containsKey(member)) continue
            facts[member] = BotFact(
                botId = member, name = null, role = null, color = null, capabilities = emptyList(), isMainBot = false
            )
            botFloor[member] = openFloorId
            sessions[member] = emptyList()
        }
    }

    val membership = LinkedHashMap<String, MutableList<String>>()
    for (room in rooms) {
        for (member in room.members) {
            val list = membership[member]
            if (list == null) membership[member] = mutableListOf(room.roomId) else list.add(room.roomId)
        }
    }

    // 家（model-home-resolution）：严格按三步取第一个命中的结果。
    val homes = ArrayList<SceneHome>()
    val homeOf = HashMap<String, SceneHome>()
    for (botId in facts.keys) {
        val own = sortedDistinct(membership[botId] ?: emptyList())
        val floor = botFloor[botId] ?: openFloorId
        fun floorOfRoom(roomId: String): String = roomById[roomId]?.floorId ?: openFloorId
        val onOwnFloor = own.firstOrNull { roomId -> floorOfRoom(roomId) == floor }
        val home = when {
            onOwnFloor != null -> SceneHome(botId = botId, floorId = floor, roomId = onOwnFloor, appliedStep = 1)
            own.isNotEmpty() -> {
                // 第二步：roomId 码点最小的所属房间所在的楼层，再在该楼层取含它的房间中 roomId 最小者。
                val minFloor = floorOfRoom(own[0])
                SceneHome(
                    botId = botId,
                    floorId = minFloor,
                    roomId = own.firstOrNull { roomId -> floorOfRoom(roomId) == minFloor },
                    appliedStep = 2
                )
            }
            else -> SceneHome(botId = botId, floorId = openFloorId, roomId = null, appliedStep = 3)
        }
        homes.add(home)
        homeOf[botId] = home
    }
    homes.sortWith(Comparator { a, b -> codepointCompare(a.botId, b.botId) })

    // DSH Agent（model-agent-sprite）：缺 id 的条目跳过，同一 agentId 只取数组中第一条，sectionId 不参与楼层判定。
    val agents = ArrayList<SceneAgent>()
    val agentIds = HashSet<String>()
    for (value in asArray(root?.members?.get("agents")) ?: emptyList()) {
        val agent = asObject(value)
        val agentId = agent?.let { nonEmptyString(it.members["id"]) }
        if (agent == null || agentId == null || !agentIds.add(agentId)) continue
        agents.add(SceneAgent(agentId = agentId, name = nonEmptyString(agent.members["name"])))
    }
    agents.sortWith(Comparator { a, b -> codepointCompare(a.agentId, b.agentId) })

    return SceneModel(
        openFloorId = openFloorId,
        floors = floors,
        rooms = rooms,
        roomById = roomById,
        homes = homes,
        homeOf = homeOf,
        botFacts = byCodepoint(facts.keys.toList()).map { facts.getValue(it) },
        factOf = facts,
        botFloor = botFloor,
        sessions = sessions,
        membership = membership,
        openMembers = homes.filter { it.roomId == null }.map { it.botId },
        agents = agents
    )
}
