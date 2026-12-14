package work.keepwriting.dshanywhere

import android.content.Context
import android.provider.Settings
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import work.keepwriting.core.PixelGridPoint
import work.keepwriting.core.PixelPathfinder
import work.keepwriting.core.TeamHome

/**
 * 像素小人走动与事件驱动重绘控制器：
 * - 事件驱动：仅在团队状态变化或走动步进时触发重绘，空闲不空转
 * - 后台暂停：ON_PAUSE / ON_STOP 置 paused=true 停止推进，回前台恢复
 * - 减少动态效果：系统 ANIMATOR_DURATION_SCALE == 0f 时停帧动画，直接呈现静态帧
 * - 说话气泡：仅内存流转，不落盘
 */
data class PixelActorState(
    val id: String,
    val name: String,
    val working: Boolean,
    val hasPending: Boolean,
    val pos: PixelGridPoint,
    val path: List<PixelGridPoint>,
    val bubbleText: String? = null
)

class PixelWalkController {
    val actors = mutableStateMapOf<String, PixelActorState>()
    var frameTick by mutableIntStateOf(0)
        private set
    var paused by mutableStateOf(false)
    var reducedMotion by mutableStateOf(false)

    fun refreshReducedMotion(context: Context) {
        val scale = runCatching {
            Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f)
        }.getOrDefault(1f)
        reducedMotion = (scale == 0f)
    }

    fun syncEntries(entries: List<TeamHome.Entry>) {
        val bots = entries.filter { it.kind == TeamHome.Entry.Kind.BOT }
        val keep = bots.map { it.id }.toSet()
        actors.keys.filter { it !in keep }.forEach { actors.remove(it) }

        val gridW = 16
        val gridH = 8
        bots.forEachIndexed { idx, bot ->
            val target = PixelGridPoint(
                x = 1 + (idx * 3) % (gridW - 2),
                y = if (bot.working) 2 else 5
            )
            val prev = actors[bot.id]
            val start = prev?.pos ?: target
            val path = if (reducedMotion || start == target) {
                listOf(target)
            } else {
                PixelPathfinder.findPath(gridW, gridH, start, target) { x, y ->
                    x in 1 until (gridW - 1) && y in 1 until (gridH - 1)
                } ?: listOf(target)
            }
            val bubble = if (bot.working) bot.lastSummary?.take(24) else null
            actors[bot.id] = PixelActorState(
                id = bot.id,
                name = bot.name,
                working = bot.working,
                hasPending = bot.pendingKinds.isNotEmpty(),
                pos = if (reducedMotion) target else start,
                path = path,
                bubbleText = bubble
            )
        }
    }

    /** 推进走动一步；返回是否仍有移动中的小人（无则停止定时，避免空闲空转）。 */
    fun stepOnce(): Boolean {
        if (paused || reducedMotion) return false
        var anyMoving = false
        for ((id, actor) in actors.toMap()) {
            if (actor.path.size > 1) {
                val nextPath = actor.path.drop(1)
                actors[id] = actor.copy(pos = nextPath.first(), path = nextPath)
                if (nextPath.size > 1) anyMoving = true
            }
        }
        if (anyMoving) frameTick++
        return anyMoving
    }
}
