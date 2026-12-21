package work.keepwriting.core

/**
 * 昼夜与四季的纯逻辑（electron-office-daylight）。对齐 Electron src/renderer/pixel/daylight.ts。
 * 零 android.* 依赖，也不读墙钟：时段与季节由调用方按时钟折算成本地小时与月份后传入（界面每分钟最多重算一次）；
 * 场景逻辑、布局、寻路与 golden 都不读时钟。
 *
 * 时段按本地小时：6–17 白天、18–20 傍晚、21–5 夜晚；季节按本地月份：3–5 春、6–8 夏、9–11 秋、12–2 冬。
 * 色值只取 PixelTokens.DAYLIGHT_DUSK / NIGHT / LAMP（与 testdata/design/tokens.json 的 pixel.scene.daylight
 * 逐项一致，由 DesignTokensTest 锁定），不在这里复制十六进制字面量。
 */

enum class DayPhase(val key: String) {
    DAY("day"),
    DUSK("dusk"),
    NIGHT("night")
}

enum class Season(val key: String) {
    SPRING("spring"),
    SUMMER("summer"),
    AUTUMN("autumn"),
    WINTER("winter")
}

val DAY_PHASES: List<DayPhase> = listOf(DayPhase.DAY, DayPhase.DUSK, DayPhase.NIGHT)
val SEASONS: List<Season> = listOf(Season.SPRING, Season.SUMMER, Season.AUTUMN, Season.WINTER)

/** daylight 三个色键（与 scripts/pixel-tokens.mts 的 DAYLIGHT_KEYS、tokens.json 的 pixel.scene.daylight 同序）。 */
enum class DaylightColorKey { DUSK, NIGHT, LAMP }

val DAYLIGHT_COLOR_KEYS: List<DaylightColorKey> = listOf(DaylightColorKey.DUSK, DaylightColorKey.NIGHT, DaylightColorKey.LAMP)

/** 运行期用的昼夜灯光三色：dusk 傍晚叠加色、night 夜晚叠加色、lamp 路灯暖色；取自 PixelTokens，不另写字面量。 */
val DAYLIGHT_COLORS: Map<DaylightColorKey, String> = linkedMapOf(
    DaylightColorKey.DUSK to PixelTokens.DAYLIGHT_DUSK,
    DaylightColorKey.NIGHT to PixelTokens.DAYLIGHT_NIGHT,
    DaylightColorKey.LAMP to PixelTokens.DAYLIGHT_LAMP
)

/** 傍晚叠加的固定透明度（约 0.28）：非灯光场景瓦片与 dusk 色预混合。 */
const val DUSK_ALPHA = 0.28

/** 夜晚叠加的固定透明度（约 0.52）：非灯光场景瓦片与 night 色预混合。 */
const val NIGHT_ALPHA = 0.52

/** 路灯光晕：路灯格本格的透明度与四周一圈（1 格）的透明度。 */
const val LAMP_GLOW_CENTER_ALPHA = 0.32
const val LAMP_GLOW_RING_ALPHA = 0.14

/** 小镇全景当前所处的时段与季节。 */
data class DaylightState(val phase: DayPhase, val season: Season)

// ---------- 时段与季节 ----------

private fun truncOrThrow(value: Double, name: String): Double {
    if (!value.isFinite()) throw IllegalArgumentException("$name must be a finite number, got $value")
    // 向零截断（同 JavaScript 的 Math.trunc）：先转 Long 再转回 Double。
    return value.toLong().toDouble()
}

/** 本地小时 → 时段：6–17 白天、18–20 傍晚、21–5 夜晚；越界或负数按模 24 归一，非整数截断。 */
fun phaseAtHour(hour: Double): DayPhase {
    val h = ((truncOrThrow(hour, "hour") % 24.0) + 24.0) % 24.0
    return when {
        h >= 6.0 && h <= 17.0 -> DayPhase.DAY
        h >= 18.0 && h <= 20.0 -> DayPhase.DUSK
        else -> DayPhase.NIGHT
    }
}

/** 本地月份（1–12）→ 季节：3–5 春、6–8 夏、9–11 秋、12–2 冬；越界或负数按模 12 归一，非整数截断。 */
fun seasonAtMonth(month: Double): Season {
    val m = (((truncOrThrow(month, "month") - 1.0) % 12.0) + 12.0) % 12.0 + 1.0
    return when {
        m >= 3.0 && m <= 5.0 -> Season.SPRING
        m >= 6.0 && m <= 8.0 -> Season.SUMMER
        m >= 9.0 && m <= 11.0 -> Season.AUTUMN
        else -> Season.WINTER
    }
}

// ---------- 季节瓦片 ----------

/**
 * 带季节的草地瓦片：春、夏沿用既有杂草哈希（0 → town-grass-weeds-a、1 → town-grass-weeds-b，其余为当季草地），
 * 秋、冬全用当季草地（冬季为静态积雪）。hash 与全景地面哈希 (x*7+y*13) 同源，按模 7 归一。
 */
fun seasonGroundTile(season: Season, hash: Int): String {
    if (season == Season.SPRING || season == Season.SUMMER) {
        val h = ((hash % 7) + 7) % 7
        if (h == 0) return "town-grass-weeds-a"
        if (h == 1) return "town-grass-weeds-b"
    }
    return "town-grass-${season.key}"
}

/** 季节装饰树：pixel-town-tileset 入库的 town-tree-b-<season> 四季变体。 */
fun seasonTreeTile(season: Season): String = "town-tree-b-${season.key}"

// ---------- 叠加与预混合 ----------

private val DAYLIGHT_HEX_COLOR = Regex("^#[0-9a-fA-F]{6}$")

/** 一个固定透明度的叠加：全景用它把非灯光场景瓦片的调色板预混合，而不是在画面上再盖一层。 */
data class DaylightOverlay(val color: Rgba, val alpha: Double)

/** 井号加六位十六进制 → RGBA（alpha 255）；其它写法抛 IllegalArgumentException。 */
fun hexToRgba(hex: String): Rgba {
    if (!DAYLIGHT_HEX_COLOR.matches(hex)) throw IllegalArgumentException("color must be #rrggbb, got $hex")
    val value = hex.substring(1, 7).toLong(16)
    return Rgba(
        r = ((value shr 16) and 0xff).toInt(),
        g = ((value shr 8) and 0xff).toInt(),
        b = (value and 0xff).toInt(),
        a = 255
    )
}

/** 白天不叠加；傍晚用 dusk 色、夜晚用 night 色，透明度固定。 */
fun daylightOverlay(
    phase: DayPhase,
    colors: Map<DaylightColorKey, String> = DAYLIGHT_COLORS
): DaylightOverlay? = when (phase) {
    DayPhase.DUSK -> DaylightOverlay(color = hexToRgba(colors.getValue(DaylightColorKey.DUSK)), alpha = DUSK_ALPHA)
    DayPhase.NIGHT -> DaylightOverlay(color = hexToRgba(colors.getValue(DaylightColorKey.NIGHT)), alpha = NIGHT_ALPHA)
    DayPhase.DAY -> null
}

/** 预混合一个颜色：base 按 (1 − alpha) 与叠加色按 alpha 线性混合后取整；透明项保持透明，alpha 夹到 0–1。 */
fun mixRgba(base: Rgba, tint: Rgba, alpha: Double): Rgba {
    if (base.a == 0) return base.copy(a = 0)
    val t = minOf(1.0, maxOf(0.0, alpha))
    fun mix(b: Int, c: Int): Int = Math.round(b * (1.0 - t) + c * t).toInt()
    return Rgba(r = mix(base.r, tint.r), g = mix(base.g, tint.g), b = mix(base.b, tint.b), a = base.a)
}

/** 把整份调色板与叠加色预混合（亮窗、路灯、「!」、高亮、小人与状态图标不经过这里，保持原色）。 */
fun mixPalette(palette: List<Rgba>, tint: Rgba, alpha: Double): List<Rgba> = palette.map { mixRgba(it, tint, alpha) }

/** 路灯光晕：路灯格本格与四周一圈各按固定透明度叠在地面之上。 */
data class LampGlow(val color: Rgba, val centerAlpha: Double, val ringAlpha: Double)

/** 路灯光晕：白天不亮；傍晚与夜晚用 daylight.lamp 暖色，本格比四周一圈更亮。 */
fun lampGlow(phase: DayPhase, lampColor: Rgba): LampGlow? {
    if (phase == DayPhase.DAY) return null
    return LampGlow(color = lampColor, centerAlpha = LAMP_GLOW_CENTER_ALPHA, ringAlpha = LAMP_GLOW_RING_ALPHA)
}

// ---------- 分钟节流（渲染层按动画时钟每拍检查本机时钟） ----------

/** 一分钟的毫秒数：昼夜档位按分钟桶节流。 */
const val DAYLIGHT_MINUTE_MS = 60_000L

/** 注入的时钟：毫秒时间戳（渲染层按本机时区折算成本地小时与月份；场景逻辑、布局、寻路与 golden 都不读时钟）。 */
fun interface DaylightClock {
    fun nowMs(): Long
}

/**
 * 昼夜档位的分钟节流器（对齐 Electron createDaylightTracker）：动画时钟每拍调用 [tick] 读一次注入时钟，
 * 同一分钟（floor(now / [DAYLIGHT_MINUTE_MS]）最多重算一次；重算结果与当前档位 / 季节不同才返回新状态，否则返回 null。
 * 调用方不更新 state，画面就不重绘；档位或季节一变直接切档，不做渐变。
 */
class DaylightTracker(private val clock: DaylightClock, private val stateAt: (Long) -> DaylightState) {
    private var state: DaylightState? = null
    private var minute: Long? = null

    /** 当前的档位与季节（第一次调用读一次钟）。 */
    fun current(): DaylightState = state ?: stateAt(clock.nowMs()).also { state = it }

    /** 每拍调用：同一分钟最多重算一次；档位或季节变化才返回新状态，否则返回 null。 */
    fun tick(): DaylightState? {
        val nowMs = clock.nowMs()
        val bucket = Math.floorDiv(nowMs, DAYLIGHT_MINUTE_MS)
        if (bucket == minute) return null
        minute = bucket
        val next = stateAt(nowMs)
        val current = state
        if (current != null && next.phase == current.phase && next.season == current.season) return null
        state = next
        return next
    }
}

// ---------- 确定性装饰位次（只装饰，不改布局、可走性、热区与寻路） ----------

/** 装饰位次用的格键「x,y」（场景逻辑里返回 Int 的 cellKey 是另一个函数）。 */
private fun townCellKey(x: Int, y: Int): String = "$x,$y"

private fun alertCellKeys(layout: PixelFloorLayout): Set<String> =
    layout.rooms.mapTo(HashSet()) { townCellKey(townAlertCell(it).x, townAlertCell(it).y) }

/** 装饰用地：镇范围外的草地格——不可走、不在任何建筑包围盒内、不是道路也不是广场。 */
fun isTownMeadow(layout: PixelFloorLayout, x: Int, y: Int): Boolean =
    x >= 0 && y >= 0 && x < layout.width && y < layout.height && cellKind(layout, x, y) == PIXEL_CELL_VOID

/** 装饰树哈希：(x*13+y*29) 对 17 取模为 0 的装饰用地才种树；避开等待处理建筑上方「!」所在的格。 */
fun isTownTreeCell(layout: PixelFloorLayout, x: Int, y: Int, alerts: Set<String> = alertCellKeys(layout)): Boolean =
    isTownMeadow(layout, x, y) && townCellKey(x, y) !in alerts && (x * 13 + y * 29) % 17 == 0

/** 全部装饰树格（按 y 再 x 升序）：哈希命中的装饰用地。 */
fun townTreeCells(layout: PixelFloorLayout): List<Cell> {
    val alerts = alertCellKeys(layout)
    val out = ArrayList<Cell>()
    for (y in 0 until layout.height) {
        for (x in 0 until layout.width) {
            if (isTownTreeCell(layout, x, y, alerts)) out.add(Cell(x, y))
        }
    }
    return out
}

/** 路灯的列步长：沿每条道路行两侧，每 6 列取一盏。 */
const val TOWN_LAMP_COLUMN_STRIDE = 6

/**
 * 全部路灯格（按道路行顺序、先北侧后南侧、列升序）：沿主路与街道行两侧紧邻的那一行，每 6 列取第一块
 * 非建筑、非道路、非广场且非「!」所在格的草地；该段没有这样的格就不立灯。
 * 灯格跳树格：同一块草地已经种了装饰树时顺延到该段内下一块可用草地，不同格叠画。
 */
fun townLampCells(layout: PixelFloorLayout): List<Cell> {
    val alerts = alertCellKeys(layout)
    val trees = townTreeCells(layout).mapTo(HashSet()) { townCellKey(it.x, it.y) }
    val out = ArrayList<Cell>()
    val taken = HashSet<String>()
    for (row in layout.corridorRows) {
        for (side in intArrayOf(-1, 1)) {
            val y = row.y + side
            var x0 = row.xFrom
            while (x0 <= row.xTo) {
                val xEnd = minOf(row.xTo, x0 + TOWN_LAMP_COLUMN_STRIDE - 1)
                for (x in x0..xEnd) {
                    val key = townCellKey(x, y)
                    if (taken.contains(key) || trees.contains(key) || !isTownMeadow(layout, x, y) || alerts.contains(key)) continue
                    out.add(Cell(x, y))
                    taken.add(key)
                    break
                }
                x0 += TOWN_LAMP_COLUMN_STRIDE
            }
        }
    }
    return out
}
