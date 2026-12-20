package work.keepwriting.core

/**
 * 好感度纯逻辑（pixel-town-friendship，对齐 Electron src/renderer/pixel/town-friendship.ts）：
 * 只读账本 byBot 推算每个 Bot 的心数与已解锁的工位旁装饰。不读系统时钟、不用随机、不写日志、不含可见文案；不另存状态、不衰减。
 */
const val FRIENDSHIP_POINTS_PER_TASK = 2
const val FRIENDSHIP_POINTS_PER_INTERACTION_DAY = 1
const val FRIENDSHIP_POINTS_PER_HEART = 10
const val FRIENDSHIP_MAX_HEARTS = 10

data class FriendshipDecoration(val hearts: Int, val id: String, val tile: String)

/** 五档装饰：达到某档心数解锁该档，累计（达到高档位时低档位一并解锁）。 */
val FRIENDSHIP_DECORATIONS: List<FriendshipDecoration> = listOf(
    FriendshipDecoration(2, "plant", "friend-plant"),
    FriendshipDecoration(4, "frame", "friend-frame"),
    FriendshipDecoration(6, "lamp", "friend-lamp"),
    FriendshipDecoration(8, "trophy", "friend-trophy"),
    FriendshipDecoration(10, "rug", "friend-rug")
)

data class FriendshipState(
    val botId: String,
    val completed: Int,
    val interactionDays: Int,
    val points: Int,
    val hearts: Int,
    val decorations: List<String>
)

/** 相对家工位格的装饰偏移：盆栽在工位下方两格、相框在右下两格、灯在下方三格、奖杯在右下三格、地毯在工位本格。 */
private val DECORATION_OFFSETS: Map<String, Pair<Int, Int>> = mapOf(
    "plant" to (0 to 2),
    "frame" to (1 to 2),
    "lamp" to (0 to 3),
    "trophy" to (1 to 3),
    "rug" to (0 to 0)
)

/** 非负整数；其它（非数值、NaN、无穷、负数、小数）按 0，小数向下取整。 */
fun sanitizeCount(value: Json.Value?): Int {
    val d = (value as? Json.Value.NumberValue)?.raw?.toDoubleOrNull() ?: return 0
    if (d.isNaN() || d.isInfinite()) return 0
    // 钳在 7 亿：乘 2 再加另一个同量级计数仍在 Int 范围内（JS 里超大数同样直接封顶 10 心，这里只需不溢出成负数）
    return Math.floor(maxOf(d, 0.0)).coerceAtMost(700_000_000.0).toInt()
}

/** 心数 = min(10, floor((完成任务 × 2 + 往来日) / 10))。 */
fun heartCount(completed: Json.Value?, interactionDays: Json.Value?): Int {
    val points = sanitizeCount(completed) * FRIENDSHIP_POINTS_PER_TASK + sanitizeCount(interactionDays) * FRIENDSHIP_POINTS_PER_INTERACTION_DAY
    return minOf(FRIENDSHIP_MAX_HEARTS, points / FRIENDSHIP_POINTS_PER_HEART)
}

/** 同上，强类型计数入口（日报按日重算心数用）：负数同样按 0。 */
fun heartCount(completed: Int, interactionDays: Int): Int {
    val points = maxOf(completed, 0).toLong() * FRIENDSHIP_POINTS_PER_TASK + maxOf(interactionDays, 0).toLong() * FRIENDSHIP_POINTS_PER_INTERACTION_DAY
    return minOf(FRIENDSHIP_MAX_HEARTS.toLong(), points / FRIENDSHIP_POINTS_PER_HEART).toInt()
}

/** 达到某档心数时累计解锁的全部装饰 tile id（按档位升序）。 */
fun unlockedDecorations(hearts: Int): List<String> = FRIENDSHIP_DECORATIONS.mapNotNull { d -> d.tile.takeIf { d.hearts <= hearts } }

private fun byBotOf(ledger: Json.Value?): Json.Value.Object? = (ledger as? Json.Value.Object)?.members?.get("byBot") as? Json.Value.Object

private fun entryOf(byBot: Json.Value.Object?, botId: String): Json.Value.Object? = byBot?.members?.get(botId) as? Json.Value.Object

/** 单个 Bot 的好感度：账本 byBot 缺失 / 畸形按 0。 */
fun friendshipOf(ledger: Json.Value?, botId: String): FriendshipState {
    val entry = entryOf(byBotOf(ledger), botId)
    val completed = sanitizeCount(entry?.members?.get("completed"))
    val interactionDays = sanitizeCount(entry?.members?.get("interactionDays"))
    val points = completed * FRIENDSHIP_POINTS_PER_TASK + interactionDays * FRIENDSHIP_POINTS_PER_INTERACTION_DAY
    val hearts = heartCount(
        entry?.members?.get("completed"),
        entry?.members?.get("interactionDays")
    )
    return FriendshipState(botId, completed, interactionDays, points, hearts, unlockedDecorations(hearts))
}

/** 全部 Bot 的好感度（botId 码点升序）。 */
fun friendshipStates(ledger: Json.Value?): List<FriendshipState> =
    byBotOf(ledger)?.members?.keys?.sortedWith(::codepointCompare)?.map { friendshipOf(ledger, it) } ?: emptyList()

/** botId → 心数（静态签名与绘制都用这份）。 */
fun friendshipHearts(ledger: Json.Value?): Map<String, Int> =
    friendshipStates(ledger).associateTo(LinkedHashMap()) { it.botId to it.hearts }

/** 画面签名：botId 码点序拼 `botId:hearts`，以 `|` 连接；空表为空串。 */
fun friendshipSignature(hearts: Map<String, Int>): String =
    hearts.entries.sortedWith { a, b -> codepointCompare(a.key, b.key) }.joinToString("|") { "${it.key}:${maxOf(it.value, 0)}" }

/** 一格已解锁的装饰：所属 Bot、瓦片 id 与格坐标。 */
data class FriendshipTileAt(val botId: String, val tile: String, val x: Int, val y: Int)

private fun inside(rect: PixelRect, x: Int, y: Int): Boolean =
    x >= rect.x && y >= rect.y && x + 1 <= rect.x + rect.width && y + 1 <= rect.y + rect.height

private fun decorationsAt(botId: String, seatX: Int, seatY: Int, hearts: Int?, insideRect: (Int, Int) -> Boolean): List<FriendshipTileAt> {
    val out = ArrayList<FriendshipTileAt>()
    if (hearts == null) return out
    for (decoration in FRIENDSHIP_DECORATIONS) {
        if (decoration.hearts > hearts) continue
        val (dx, dy) = DECORATION_OFFSETS.getValue(decoration.id)
        val x = seatX + dx
        val y = seatY + dy
        if (insideRect(x, y)) out.add(FriendshipTileAt(botId, decoration.tile, x, y))
    }
    return out
}

/** 房间内按固定家工位（room.seats）绑定的装饰：只保留整格落在 room.interior 内的项；Bot 不在 hearts 里不画。 */
fun roomFriendshipDecorations(room: PixelRoomBox, hearts: Map<String, Int>?): List<FriendshipTileAt> {
    val out = ArrayList<FriendshipTileAt>()
    for (seat in room.seats) out.addAll(decorationsAt(seat.botId, seat.x, seat.y, hearts?.get(seat.botId)) { x, y -> inside(room.interior, x, y) })
    return out
}

/**
 * 开放区按固定家工位（model.openMembers 的索引 → [openAreaSeat]）绑定的装饰：只保留整格落在 openArea 内的项；
 * 该索引没有家工位（超出开放区座位数）不画。
 */
fun openAreaFriendshipDecorations(
    layout: PixelFloorLayout,
    openMembers: List<String>,
    hearts: Map<String, Int>?,
    openAreaSeat: (PixelFloorLayout, Int) -> Cell?
): List<FriendshipTileAt> {
    val out = ArrayList<FriendshipTileAt>()
    for ((index, botId) in openMembers.withIndex()) {
        val seat = openAreaSeat(layout, index) ?: continue
        out.addAll(decorationsAt(botId, seat.x, seat.y, hearts?.get(botId)) { x, y -> inside(layout.openArea, x, y) })
    }
    return out
}
