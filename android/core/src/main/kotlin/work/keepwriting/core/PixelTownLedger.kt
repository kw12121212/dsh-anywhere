package work.keepwriting.core

import java.time.ZoneId
import java.time.ZoneOffset

/**
 * 小镇账本（pixel-town-ledger，对齐 Electron src/renderer/pixel/town-ledger.ts）：由已完成的群任务与只读的 usage 应答推导本机成长账本。
 * 只读任务的 id / botId / roomId / status / updatedAt 五个字段，任何正文都进不了输出与缓存；时间与日期只来自注入的时区与任务 updatedAt。
 * 畸形输入一律静默降级：损坏的缓存整体丢弃，失败或畸形的 usage 应答只去掉「往来日」这一来源，不读系统时钟、不写日志、不含可见文案。
 * 本机存储由 app 层按主机承载（PhonePrefsStore），这里只负责形态校验与确定性序列化。
 */
const val TOWN_LEDGER_VERSION = 1

private val DAY_KEY = Regex("^\\d{4}-\\d{2}-\\d{2}$")
private val INTERACTION_KINDS = setOf("chat", "group")
private val compareByCodepoints = Comparator<String> { a, b -> codepointCompare(a, b) }

/** 一条群任务缩减成账本可读的五个字段；[updatedAt] 是原始值（后续再校验）。 */
data class RoomTaskEntry(
    val id: String,
    val botId: String?,
    val roomId: String,
    val status: String,
    val updatedAt: Json.Value?
)

/** 单个 Bot 的计数；只列至少一项非零的 Bot。 */
data class LedgerBot(val completed: Int, val interactionDays: Int)

/** 键按码点升序。 */
data class TownLedger(
    val totalCompleted: Int,
    val byBot: Map<String, LedgerBot>,
    val byDay: Map<String, Int>
)

/** 一条被记住的已完成任务：只有 id 与本地日历日。 */
data class LedgerTaskRecord(
    val botId: String?,
    val roomId: String,
    val date: String
)

data class TownLedgerCache(
    val version: Int,
    /** 键按码点升序。 */
    val tasks: Map<String, LedgerTaskRecord>,
    val ledger: TownLedger
)

data class TownLedgerOutput(val ledger: TownLedger, val cache: TownLedgerCache)

/** usage 应答里读出的一对（Bot，本地日）。 */
data class UsageRow(val botId: String, val date: String)

private fun Json.Value?.asObj(): Json.Value.Object? = this as? Json.Value.Object

private fun Json.Value?.asNonEmptyStr(): String? = (this as? Json.Value.StringValue)?.value?.takeIf { it.isNotBlank() }

/** 有限数字（整数毫秒）；NaN、无穷、字符串与缺失都视作缺失。 */
private fun Json.Value?.asFiniteTime(): Long? {
    val d = (this as? Json.Value.NumberValue)?.raw?.toDoubleOrNull() ?: return null
    if (d.isNaN() || d.isInfinite()) return null
    return d.toLong()
}

/** 非负整数（JS 的 Number.isInteger && value >= 0）；其它（非数值、小数、负数、越界）为 null。 */
private fun asNonNegativeInt(value: Json.Value?): Int? {
    val d = (value as? Json.Value.NumberValue)?.raw?.toDoubleOrNull() ?: return null
    if (d.isNaN() || d.isInfinite() || d != Math.floor(d) || d < 0) return null
    val asLong = d.toLong()
    if (asLong.toDouble() != d || asLong > Int.MAX_VALUE) return null
    return asLong.toInt()
}

/** 把时区名解析成时区：空白或非法名回退 UTC。 */
fun resolveZone(timeZone: String?): ZoneId =
    timeZone?.takeIf { it.isNotBlank() }?.let { runCatching { ZoneId.of(it) }.getOrNull() } ?: ZoneOffset.UTC

/** 某时刻在注入时区的本地日历日 YYYY-MM-DD（与日历的日期键同一口径）。 */
fun localDayKey(epochMs: Long, zone: ZoneId): String = localDateKey(epochMs, zone)

/**
 * 把 rooms[].tasks（每群一个 id → 任务映射）缩减成每任务的五个可读字段。
 * 任务 id 取非空白字符串的 task.id，否则取映射键（空白键跳过）；没有可用 id 的房间照常处理（其任务在计算时因 roomId 为空被跳过）。
 * 五个字段之外的内容一律不复制。
 */
fun roomTaskList(rooms: Json.Value?): List<RoomTaskEntry> {
    val out = ArrayList<RoomTaskEntry>()
    for (rawRoom in (rooms as? Json.Value.Array)?.items ?: emptyList()) {
        val room = rawRoom.asObj() ?: continue
        val roomId = (room.members["id"] as? Json.Value.StringValue)?.value ?: ""
        val tasks = room.members["tasks"].asObj() ?: continue
        for ((key, rawTask) in tasks.members) {
            val task = rawTask.asObj() ?: continue
            val id = task.members["id"].asNonEmptyStr() ?: key.takeIf { it.isNotBlank() } ?: continue
            val status = (task.members["status"] as? Json.Value.StringValue)?.value ?: ""
            out.add(RoomTaskEntry(id, task.members["botId"].asNonEmptyStr(), roomId, status, task.members["updatedAt"]))
        }
    }
    return out
}

private fun keysAre(obj: Json.Value.Object, vararg keys: String): Boolean =
    obj.members.size == keys.size && keys.all { it in obj.members }

/** 账本的形态校验：键集、类型与取值范围全部合法才通过，任一违例整体不可用（null）。 */
private fun parseLedgerShape(value: Json.Value?): TownLedger? {
    val ledger = value.asObj() ?: return null
    if (!keysAre(ledger, "totalCompleted", "byBot", "byDay")) return null
    val totalCompleted = asNonNegativeInt(ledger.members["totalCompleted"]) ?: return null
    val rawByBot = ledger.members["byBot"].asObj() ?: return null
    val rawByDay = ledger.members["byDay"].asObj() ?: return null
    val byBot = LinkedHashMap<String, LedgerBot>()
    for (botId in rawByBot.members.keys.sortedWith(::codepointCompare)) {
        if (botId.isBlank()) return null
        val bot = rawByBot.members[botId].asObj() ?: return null
        if (!keysAre(bot, "completed", "interactionDays")) return null
        val completed = asNonNegativeInt(bot.members["completed"]) ?: return null
        val interactionDays = asNonNegativeInt(bot.members["interactionDays"]) ?: return null
        byBot[botId] = LedgerBot(completed, interactionDays)
    }
    val byDay = LinkedHashMap<String, Int>()
    for (date in rawByDay.members.keys.sortedWith(::codepointCompare)) {
        if (!DAY_KEY.matches(date)) return null
        val count = asNonNegativeInt(rawByDay.members[date]) ?: return null
        if (count == 0) return null
        byDay[date] = count
    }
    return TownLedger(totalCompleted, byBot, byDay)
}

/** 校验缓存对象；任一违例使整个缓存不可用（null）。 */
fun parseTownLedgerCache(value: Json.Value?): TownLedgerCache? {
    val cache = value.asObj() ?: return null
    if (asNonNegativeInt(cache.members["version"]) != TOWN_LEDGER_VERSION) return null
    if (!keysAre(cache, "version", "tasks", "ledger")) return null
    val rawTasks = cache.members["tasks"].asObj() ?: return null
    val tasks = LinkedHashMap<String, LedgerTaskRecord>()
    for (id in rawTasks.members.keys.sortedWith(::codepointCompare)) {
        if (id.isBlank()) return null
        val record = rawTasks.members[id].asObj() ?: return null
        if (!keysAre(record, "botId", "roomId", "date")) return null
        val botIdValue = record.members["botId"]
        val botId = if (botIdValue is Json.Value.NullValue || botIdValue == null) null else botIdValue.asNonEmptyStr() ?: return null
        val roomId = record.members["roomId"].asNonEmptyStr() ?: return null
        val date = (record.members["date"] as? Json.Value.StringValue)?.value ?: return null
        if (!DAY_KEY.matches(date)) return null
        tasks[id] = LedgerTaskRecord(botId, roomId, date)
    }
    val ledger = parseLedgerShape(cache.members["ledger"]) ?: return null
    return TownLedgerCache(TOWN_LEDGER_VERSION, tasks, ledger)
}

/**
 * 从 usage 应答里收集（Bot，本地日）：解析复用既有 [Usage.decode]（不是对象或 now 不是合法小时键时整体为空）；
 * owners / models / kinds 的下标必须有效，owner 的 kind 为 bot 且 id 非空白，kinds[行.kind] 为 chat 或 group，calls 为正整数，日期取 hour 的前十位。
 * 畸形行逐条跳过。供小镇日报按同一批行重算逐日心数。
 */
fun usageBotDays(usage: Json.Value?): List<UsageRow> {
    val view = Usage.decode(usage) ?: return emptyList()
    val out = ArrayList<UsageRow>()
    for (row in view.rows) {
        val owner = view.owners.getOrNull(row.owner) ?: continue
        if (owner.kind != "bot") continue
        val botId = owner.id?.takeIf { it.isNotBlank() } ?: continue
        val kind = view.kinds.getOrNull(row.kind) ?: continue
        if (kind !in INTERACTION_KINDS) continue
        if (row.calls <= 0) continue
        out.add(UsageRow(botId, row.hour.take(10)))
    }
    return out
}

/** 账本转成 JSON 值（键按码点升序的确定性形态；好感度从同一形态读取）。 */
fun ledgerValue(ledger: TownLedger): Json.Value.Object = Json.Value.Object(
    linkedMapOf(
        "totalCompleted" to jsonInt(ledger.totalCompleted),
        "byBot" to Json.Value.Object(
            ledger.byBot.keys.sortedWith(::codepointCompare).associateWithTo(LinkedHashMap()) { botId ->
                val bot = ledger.byBot.getValue(botId)
                Json.Value.Object(linkedMapOf("completed" to jsonInt(bot.completed), "interactionDays" to jsonInt(bot.interactionDays)))
            }
        ),
        "byDay" to Json.Value.Object(
            ledger.byDay.keys.sortedWith(::codepointCompare).associateWithTo(LinkedHashMap()) { date -> jsonInt(ledger.byDay.getValue(date)) }
        )
    )
)

private fun cacheValue(cache: TownLedgerCache): Json.Value.Object = Json.Value.Object(
    linkedMapOf(
        "version" to jsonInt(cache.version),
        "tasks" to Json.Value.Object(
            cache.tasks.keys.sortedWith(::codepointCompare).associateWithTo(LinkedHashMap()) { id ->
                val record = cache.tasks.getValue(id)
                Json.Value.Object(
                    linkedMapOf(
                        "botId" to (record.botId?.let(Json.Value::StringValue) ?: Json.Value.NullValue),
                        "roomId" to Json.Value.StringValue(record.roomId),
                        "date" to Json.Value.StringValue(record.date)
                    )
                )
            }
        ),
        "ledger" to ledgerValue(cache.ledger)
    )
)

/** 确定性 JSON：键按码点升序，相等的缓存总序列化成同一段文本。 */
fun serializeTownLedgerCache(cache: TownLedgerCache): String = Json.encode(cacheValue(cache))

/**
 * 推导账本。已完成的任务（status 为 done，id / roomId 可用，updatedAt 有限）按 id 去重：缓存里的记录优先，同一输入内的重复项按
 * (id, roomId, botId, date) 的码点序确定地取第一条；畸形与非 done 的任务跳过。往来日来自 usage 行并按 Bot、按日去重；缺少 usage 来源时为 0 天。
 */
fun computeTownLedger(tasks: List<RoomTaskEntry>, usage: Json.Value?, cache: Json.Value?, zone: ZoneId): TownLedgerOutput {
    val remembered = parseTownLedgerCache(cache)
    data class Candidate(val id: String, val botId: String?, val roomId: String, val date: String)

    val candidates = tasks.mapNotNull { task ->
        if (task.status != "done" || task.id.isBlank()) return@mapNotNull null
        if (task.roomId.isBlank()) return@mapNotNull null
        val updatedAt = task.updatedAt.asFiniteTime() ?: return@mapNotNull null
        Candidate(task.id, task.botId?.takeIf { it.isNotBlank() }, task.roomId, localDayKey(updatedAt, zone))
    }.sortedWith(
        compareBy<Candidate> { 0 }
            .thenComparator { a, b -> codepointCompare(a.id, b.id) }
            .thenComparator { a, b -> codepointCompare(a.roomId, b.roomId) }
            .thenComparator { a, b -> codepointCompare(a.botId ?: "", b.botId ?: "") }
            .thenComparator { a, b -> codepointCompare(a.date, b.date) }
    )
    val fresh = LinkedHashMap<String, LedgerTaskRecord>()
    for (record in candidates) {
        if (record.id !in fresh) fresh[record.id] = LedgerTaskRecord(record.botId, record.roomId, record.date)
    }

    // 同一 id 以记住的记录为准，其余来自当前输入。
    val merged = LinkedHashMap<String, LedgerTaskRecord>()
    val ids = (fresh.keys + (remembered?.tasks?.keys ?: emptySet())).toSortedSet(compareByCodepoints)
    for (id in ids) merged[id] = remembered?.tasks?.get(id) ?: fresh.getValue(id)

    val totalCompleted = merged.size
    val byDayCounter = LinkedHashMap<String, Int>()
    val completedByBot = LinkedHashMap<String, Int>()
    for (record in merged.values) {
        byDayCounter[record.date] = (byDayCounter[record.date] ?: 0) + 1
        if (record.botId != null) completedByBot[record.botId] = (completedByBot[record.botId] ?: 0) + 1
    }
    val daysByBot = HashMap<String, MutableSet<String>>()
    for (row in usageBotDays(usage)) daysByBot.getOrPut(row.botId) { HashSet() }.add(row.date)
    val byBot = LinkedHashMap<String, LedgerBot>()
    for (botId in (completedByBot.keys + daysByBot.keys).toSortedSet(compareByCodepoints)) {
        val completed = completedByBot[botId] ?: 0
        val interactionDays = daysByBot[botId]?.size ?: 0
        if (completed == 0 && interactionDays == 0) continue
        byBot[botId] = LedgerBot(completed, interactionDays)
    }
    val byDay = LinkedHashMap<String, Int>()
    for (date in byDayCounter.keys.toSortedSet(compareByCodepoints)) byDay[date] = byDayCounter.getValue(date)
    val ledger = TownLedger(totalCompleted, byBot, byDay)
    return TownLedgerOutput(ledger, TownLedgerCache(TOWN_LEDGER_VERSION, merged, ledger))
}
