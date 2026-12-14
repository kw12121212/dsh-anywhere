package work.keepwriting.dshanywhere

import android.content.Context
import android.provider.Settings
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import work.keepwriting.core.PixelActorStatus
import work.keepwriting.core.PixelFloorLayout
import work.keepwriting.core.PixelGridPoint
import work.keepwriting.core.PixelPathfinder
import work.keepwriting.core.PixelStatusMapper
import work.keepwriting.core.TeamHome

data class PixelActorState(
    val id: String,
    val name: String,
    val pos: PixelGridPoint,
    val path: List<PixelGridPoint>,
    val status: PixelActorStatus,
    val stepPhase: Int = 0,
    val bubbleText: String? = null
)

/**
 * 像素角色走动与事件驱动控制器：
 * - 基于真实 PixelFloorLayout 的工位与可通行网格，用 PixelPathfinder 规划路径
 * - 后台（ON_PAUSE / ON_STOP）暂停
 * - 尊重系统减少动态效果（ANIMATOR_DURATION_SCALE == 0f）
 * - 说话气泡仅存内存，绝不落盘
 */
class PixelWalkController {
    var actors by mutableStateOf<List<PixelActorState>>(emptyList())
        private set
    var paused by mutableStateOf(false)
    var reducedMotion by mutableStateOf(false)
        private set

    fun refreshReducedMotion(context: Context) {
        val scale = runCatching {
            Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f)
        }.getOrDefault(1f)
        reducedMotion = scale == 0f
    }

    fun syncFloor(layout: PixelFloorLayout, entries: List<TeamHome.Entry>) {
        val existing = actors.associateBy { it.id }
        val seatByBot = HashMap<String, PixelGridPoint>()
        for (room in layout.rooms) {
            for (seat in room.seats) {
                seatByBot[seat.botId] = PixelGridPoint(seat.x, seat.y)
            }
        }
        var openIdx = 0
        actors = entries.mapIndexed { idx, entry ->
            val seat = seatByBot[entry.id]
                ?: layout.openAreaSeat(openIdx++)
                ?: PixelGridPoint(1.coerceAtMost(layout.width - 1), 1.coerceAtMost(layout.height - 1))
            val status = PixelStatusMapper.map(
                hasPending = entry.pendingKinds.isNotEmpty(),
                busy = entry.working
            )
            val prev = existing[entry.id]
            val start = prev?.pos?.takeIf { layout.isWalkable(it.x, it.y) } ?: seat
            // 若在忙碌或待处理，从当前位沿可通行路径走向工位或门前
            val goal = if (entry.working || entry.pendingKinds.isNotEmpty()) {
                val roomDoor = layout.rooms.firstOrNull { r -> r.seats.any { it.botId == entry.id } }?.door
                if (start == seat && roomDoor != null) roomDoor else seat
            } else {
                seat
            }
            val path = if (reducedMotion || start == goal) {
                emptyList()
            } else {
                PixelPathfinder.findPath(layout.width, layout.height, start, goal) { x, y ->
                    layout.isWalkable(x, y)
                }?.drop(1) ?: emptyList()
            }
            PixelActorState(
                id = entry.id,
                name = entry.name,
                pos = if (reducedMotion) seat else start,
                path = path,
                status = status,
                stepPhase = (prev?.stepPhase ?: idx) % 4,
                bubbleText = entry.lastSummary?.take(36)
            )
        }
    }

    fun stepOnce(): Boolean {
        if (paused || reducedMotion) return false
        var moved = false
        actors = actors.map { a ->
            if (a.path.isNotEmpty()) {
                moved = true
                a.copy(
                    pos = a.path.first(),
                    path = a.path.drop(1),
                    stepPhase = (a.stepPhase + 1) % 4
                )
            } else {
                a
            }
        }
        return moved
    }
}
