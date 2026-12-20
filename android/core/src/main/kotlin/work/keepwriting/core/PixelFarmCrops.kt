package work.keepwriting.core

/**
 * 农场作物模型（pixel-office-farm-crops，对齐 Electron src/renderer/pixel/farm-crops.ts）：
 * 把群任务看板、群目标与私聊任务映射为农场里的作物与果树。纯逻辑：时间只取注入的 [now] 与输入里的
 * startedAt / createdAt / updatedAt；不读系统时钟、不写日志；缺字段与畸形输入按空降级、不抛错。
 * 任务的 goal、title、progress、result 与备注等正文不读取、不输出；只输出可读名称键 labelKey（文案由 I18n 负责）。
 * 时间一律是整数毫秒：输入里的有限数字按截断取整，NaN、无穷、字符串日期与缺失都视作缺失。
 */
val CROP_SPECIES: List<String> = listOf("wheat", "carrot", "tomato", "corn", "pumpkin", "radish")

/** active 作物的时长分界（毫秒）：有效开始时间距 now 不足 1 小时是幼苗，不足 6 小时是发芽，其余是大株。 */
const val SEEDLING_UNTIL_MS = 3_600_000L
const val SPROUT_UNTIL_MS = 21_600_000L
/** cancelled 作物自有效更新时间起保留的时长（毫秒）：now 不早于「有效更新时间 + 24 小时」即消失（相等即消失）。 */
const val WITHER_KEEP_MS = 86_400_000L
/** 果树四档的比例分界：不足 0.25 是幼苗，不足 0.5 是长叶，不足 0.75 是开花，其余是结果。 */
const val TREE_SAPLING_BELOW = 0.25
const val TREE_LEAFY_BELOW = 0.5
const val TREE_BLOSSOM_BELOW = 0.75

val CROP_LABEL_KEYS: Map<String, String> = linkedMapOf(
    "seedling" to "farmCropSeedling",
    "sprout" to "farmCropSprout",
    "large" to "farmCropLarge",
    "heading" to "farmCropHeading",
    "mature" to "farmCropMature",
    "yellowing" to "farmCropYellowing",
    "withered" to "farmCropWithered"
)

val TREE_LABEL_KEYS: Map<String, String> = linkedMapOf(
    "sapling" to "farmTreeSapling",
    "leafy" to "farmTreeLeafy",
    "blossom" to "farmTreeBlossom",
    "fruiting" to "farmTreeFruiting"
)

/** 一株作物：归一化状态（active / review / blocked / done / cancelled）、形态与头顶标记（question / water / null）。 */
data class FarmCrop(
    val id: String,
    val species: String,
    val status: String,
    val form: String,
    val marker: String?,
    val labelKey: String,
    /** 有效更新时间：有限的 updatedAt，缺失时取有效开始时间。 */
    val updatedAt: Long
)

/** 一棵果树：四档形态；[complete] 是目标已完成（goal.status 为 complete，或全部阶段都已 done），与「满树结果」是两回事。 */
data class FarmTree(
    val form: String,
    val labelKey: String,
    val complete: Boolean
)

/** 一垄：某群的全部作物与垄末果树。 */
data class FarmPlot(
    val roomId: String,
    val crops: List<FarmCrop>,
    val tree: FarmTree?
)

data class FarmCrops(
    /** 每群一垄，按输入 rooms 的顺序（只为确定性；农场显示顺序由 PixelFarmMap 按建筑顺序负责）。 */
    val plots: List<FarmPlot>,
    /** 农舍旁菜园：全团队的私聊任务（不带 roomId 的 bots[].tasks[]），按有效开始时间再按 id 排序。 */
    val garden: List<FarmCrop>
)

private val ROOM_TASK_STATUSES = setOf("active", "review", "blocked", "done", "cancelled")

private val GARDEN_STATUS: Map<String, String> = mapOf(
    "running" to "active",
    "waiting_work" to "active",
    "waiting_approval" to "active",
    "completed" to "done",
    "done" to "done",
    "failed" to "cancelled",
    "stopped" to "cancelled",
    "interrupted" to "cancelled",
    "cancelled" to "cancelled"
)

private fun Json.Value?.asObj(): Json.Value.Object? = this as? Json.Value.Object

private fun Json.Value?.asStr(): String? = (this as? Json.Value.StringValue)?.value?.takeIf { it.isNotEmpty() }

/** 有限数字才算是时间（整数毫秒）：NaN、Infinity、字符串日期与缺失都视作缺失。 */
private fun Json.Value?.asFiniteTime(): Long? {
    val d = (this as? Json.Value.NumberValue)?.raw?.toDoubleOrNull() ?: return null
    if (d.isNaN() || d.isInfinite()) return null
    return d.toLong()
}

/** 与 JS 的 Object.entries 同一键序：整数形态的键按数值升序在前，其余按插入顺序。 */
private fun jsEntries(obj: Json.Value.Object): List<Pair<String, Json.Value>> {
    fun indexOf(key: String): Long? {
        if (key.isEmpty() || key.length > 10) return null
        if (key == "0") return 0L
        if (key[0] == '0') return null
        for (c in key) if (c !in '0'..'9') return null
        val n = key.toLongOrNull() ?: return null
        return if (n < 4294967295L) n else null
    }
    val indexed = ArrayList<Pair<Long, Pair<String, Json.Value>>>()
    val rest = ArrayList<Pair<String, Json.Value>>()
    for ((k, v) in obj.members) {
        val i = indexOf(k)
        if (i == null) rest.add(k to v) else indexed.add(i to (k to v))
    }
    indexed.sortBy { it.first }
    return indexed.map { it.second } + rest
}

/** 排序与形态计算用的中间量：有效开始时间与有效更新时间都已回退完毕。 */
private class CropDraft(val id: String, val status: String, val start: Long, val updated: Long)

private class GoalStage(val id: String?, val title: String, val state: String)

/** 群任务状态：缺失或不在五态按 active（与既有 decodeRoomTasks 一致）。 */
private fun roomTaskStatusOf(value: Json.Value?): String {
    val status = value.asStr()
    return if (status != null && status in ROOM_TASK_STATUSES) status else "active"
}

/** 私聊任务状态：三种进行态是 active、completed / done 是 done、四种终止态是 cancelled；其余（含缺失）不种。 */
private fun gardenStatusOf(value: Json.Value?): String? {
    val status = value.asStr() ?: return null
    return GARDEN_STATUS[status]
}

/** id 的 UTF-16 码元序（与 decodeRoomTasks 的排序比较一致）。 */
private fun compareIds(a: String, b: String): Int = a.compareTo(b)

private fun byStartThenId(a: CropDraft, b: CropDraft): Int =
    a.start.compareTo(b.start).takeIf { it != 0 } ?: compareIds(a.id, b.id)

private fun farmStageStateOf(status: String?): String = when (status) {
    "passed", "done" -> "done"
    "active" -> "active"
    else -> "pending"
}

fun speciesOf(id: String): String = CROP_SPECIES[(fnv1a32(id) % CROP_SPECIES.size).toInt()]

/** 作物形态只由归一化状态、有效开始时间与有效更新时间决定；返回 null 表示这株作物已经消失。 */
private fun toCrop(draft: CropDraft, now: Long): FarmCrop? {
    var form: String
    var marker: String? = null
    when (draft.status) {
        "active" -> {
            val age = now - draft.start
            form = if (age < SEEDLING_UNTIL_MS) "seedling" else if (age < SPROUT_UNTIL_MS) "sprout" else "large"
        }
        "review" -> {
            form = "heading"
            marker = "question"
        }
        "blocked" -> {
            form = "yellowing"
            marker = "water"
        }
        "done" -> form = "mature"
        else -> {
            if (now >= draft.updated + WITHER_KEEP_MS) return null
            form = "withered"
        }
    }
    return FarmCrop(
        form = form,
        id = draft.id,
        labelKey = CROP_LABEL_KEYS.getValue(form),
        marker = marker,
        species = speciesOf(draft.id),
        status = draft.status,
        updatedAt = draft.updated
    )
}

/** 有效开始时间：有限的 startedAt，否则有限的 createdAt，否则 now（排队未开工的任务因此是幼苗）。 */
private fun startOf(obj: Json.Value.Object, now: Long): Long =
    obj.members["startedAt"].asFiniteTime() ?: obj.members["createdAt"].asFiniteTime() ?: now

/** 有效更新时间：有限的 updatedAt，否则有效开始时间。 */
private fun updatedOf(obj: Json.Value.Object, start: Long): Long =
    obj.members["updatedAt"].asFiniteTime() ?: start

private fun buildTree(rawGoal: Json.Value?): FarmTree? {
    val goal = rawGoal.asObj() ?: return null
    // 标题只用来判断目标是否成立；它与其余正文都不进入输出。
    if (goal.members["title"].asStr() == null && goal.members["objective"].asStr() == null) return null
    val stages = ArrayList<GoalStage>()
    for (item in (goal.members["stages"] as? Json.Value.Array)?.items ?: emptyList()) {
        val stage = item.asObj() ?: continue
        val title = stage.members["title"].asStr() ?: continue
        stages.add(GoalStage(stage.members["id"].asStr(), title, farmStageStateOf(stage.members["status"].asStr() ?: "pending")))
    }
    val total = stages.size
    val doneCount = stages.count { it.state == "done" }
    val complete = goal.members["status"].asStr() == "complete" || (total > 0 && doneCount == total)
    val ratio: Double = when {
        complete -> 1.0
        total == 0 -> 0.0
        else -> {
            // current 的解析顺序：匹配阶段 id、匹配阶段标题、首个 active；都没有按已完成比例。
            val current = goal.members["current"].asStr()
            var index = if (current == null) -1 else stages.indexOfFirst { it.id == current }
            if (index < 0 && current != null) index = stages.indexOfFirst { it.title == current }
            if (index < 0) index = stages.indexOfFirst { it.state == "active" }
            if (index < 0) doneCount.toDouble() / total else (index + 1).toDouble() / total
        }
    }
    val form = when {
        ratio < TREE_SAPLING_BELOW -> "sapling"
        ratio < TREE_LEAFY_BELOW -> "leafy"
        ratio < TREE_BLOSSOM_BELOW -> "blossom"
        else -> "fruiting"
    }
    return FarmTree(form = form, labelKey = TREE_LABEL_KEYS.getValue(form), complete = complete)
}

private fun finish(drafts: List<CropDraft>, now: Long): List<FarmCrop> =
    drafts.sortedWith(::byStartThenId).mapNotNull { toCrop(it, now) }

/**
 * 把团队数据映射为农场作物与果树。纯函数：同样的输入与 now 必然得到同样的输出，不修改输入、不抛错。
 * 群任务取 rooms[].tasks（id → 任务）映射，按 rooms 输入顺序每群一垄；私聊任务取 bots[].tasks[] 里不带 roomId 的条目，汇成菜园。
 */
fun buildFarmCrops(rooms: Json.Value?, bots: Json.Value?, now: Long): FarmCrops {
    val plots = ArrayList<FarmPlot>()
    for (rawRoom in (rooms as? Json.Value.Array)?.items ?: emptyList()) {
        val room = rawRoom.asObj() ?: continue
        val roomId = room.members["id"].asStr() ?: continue
        val drafts = ArrayList<CropDraft>()
        room.members["tasks"].asObj()?.let { tasks ->
            for ((key, rawTask) in jsEntries(tasks)) {
                val task = rawTask.asObj() ?: continue
                val id = task.members["id"].asStr() ?: key.takeIf { it.isNotEmpty() } ?: continue
                val start = startOf(task, now)
                drafts.add(CropDraft(id, roomTaskStatusOf(task.members["status"]), start, updatedOf(task, start)))
            }
        }
        plots.add(FarmPlot(roomId = roomId, crops = finish(drafts, now), tree = buildTree(room.members["goal"])))
    }
    val gardenDrafts = ArrayList<CropDraft>()
    for (rawBot in (bots as? Json.Value.Array)?.items ?: emptyList()) {
        val bot = rawBot.asObj() ?: continue
        val tasks = bot.members["tasks"] as? Json.Value.Array ?: continue
        for (rawTask in tasks.items) {
            val task = rawTask.asObj() ?: continue
            val id = task.members["id"].asStr() ?: continue
            // 带非空 roomId 的任务属于群，种在群里那一垄；roomId 缺失、不是字符串或为空串才是私聊任务。
            if (task.members["roomId"].asStr() != null) continue
            val status = gardenStatusOf(task.members["status"]) ?: continue
            val start = startOf(task, now)
            gardenDrafts.add(CropDraft(id, status, start, updatedOf(task, start)))
        }
    }
    return FarmCrops(garden = finish(gardenDrafts, now), plots = plots)
}
