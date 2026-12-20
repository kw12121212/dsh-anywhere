package work.keepwriting.dshanywhere

import android.content.Context
import android.os.SystemClock
import android.provider.Settings
import androidx.compose.ui.hapticfeedback.HapticFeedback
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import work.keepwriting.core.PIXEL_BEAT_MS
import work.keepwriting.core.PixelActorStatus
import work.keepwriting.core.PixelAnimation
import work.keepwriting.core.PixelFloorLayout
import work.keepwriting.core.PixelFramesManifest
import work.keepwriting.core.PixelGridPoint
import work.keepwriting.core.PixelPathfinder
import work.keepwriting.core.PixelSoundKind
import work.keepwriting.core.PixelStatusMapper
import work.keepwriting.core.TeamHome

data class PixelActorState(
    val id: String,
    val name: String,
    val floorId: String = "",
    val pos: PixelGridPoint,
    val path: List<PixelGridPoint> = emptyList(),
    val status: PixelActorStatus,
    val bubbleText: String? = null,
    /** 朝向（down / up / left / right）：走动时随移动方向更新。 */
    val facing: String = "down",
    /** 本拍是否正从 fromPos 走向 pos（小人层按节拍进度在两格之间插值）。 */
    val moving: Boolean = false,
    val fromPos: PixelGridPoint? = null,
    /** 数据给出的常态状态；显示的 status 在完成瞬态（DONE）之外等于它。 */
    val baseStatus: PixelActorStatus = status
)

/**
 * 像素角色常驻动画时钟与走动控制器（android-pixel-scene-alive，对齐 Electron animation-clock 的 150 毫秒节拍）：
 * - 时钟：ON_RESUME 启动、ON_PAUSE / ON_STOP 停掉（不留排队的一拍），每 PIXEL_BEAT_MS 一拍；
 *   减少动态效果（ANIMATOR_DURATION_SCALE == 0）时不启动时钟，小人恒取静态首帧并直接落在目标格
 * - 每拍：走动中的小人沿 PixelPathfinder 规划的路径前进一格并更新朝向；动画相位加一，待机 / 工作 / 举手等状态帧按帧清单轮播
 * - 完成瞬态：working 由真变假时显示打勾图标（DONE）两拍后回到常态状态
 * - 七态映射用扩展后的 PixelStatusMapper；说话气泡仅存内存，绝不落盘
 */
class PixelWalkController(
    private val scope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
) {
    var actors by mutableStateOf<List<PixelActorState>>(emptyList())
        private set
    var paused by mutableStateOf(false)
    var reducedMotion by mutableStateOf(false)
        private set

    /** 动画相位：时钟每拍加一，帧序号由 frameIndexFor 对该动作的帧数取模。 */
    var animTick by mutableStateOf(0)
        private set

    /** 最近一拍的时刻（开机毫秒）：走动插值的节拍进度按它折算。 */
    var lastBeatAtMs by mutableStateOf(0L)
        private set

    private var clock: Job? = null
    private val doneTicksLeft = HashMap<String, Int>()
    /** 音效与触感（由界面同步）：每走一步 STEP，完成瞬态 DONE；静音沿用 PhonePrefsStore.pixelSoundMuted，后台不发声。 */
    var soundMuted: Boolean = false
    var soundForeground: Boolean = true
    var haptics: HapticFeedback? = null

    val hasMovingActors: Boolean get() = actors.any { it.moving }

    /** 本拍的进度 0..1（走动插值用）；还没走过拍时按 1（对齐当前格）。 */
    fun beatProgress(nowMs: Long = SystemClock.elapsedRealtime()): Float =
        if (lastBeatAtMs <= 0L) 1f else ((nowMs - lastBeatAtMs).toFloat() / PIXEL_BEAT_MS).coerceIn(0f, 1f)

    fun refreshReducedMotion(context: Context) {
        val scale = runCatching {
            Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f)
        }.getOrDefault(1f)
        reducedMotion = scale == 0f
        if (reducedMotion) pause()
    }

    /**
     * 按真实楼层布局与团队数据同步小人（工位、走位路径、七态状态）。
     * 目标工位没变则原地不动；工位变了沿可通行路径走过去（pixel-office-data-driven-walk）；减少动态效果时直接落在工位。
     */
    fun syncFloor(layout: PixelFloorLayout, entries: List<TeamHome.Entry>, offline: Boolean = false) {
        val existing = actors.associateBy { it.id }
        val seatByBot = HashMap<String, PixelGridPoint>()
        for (room in layout.rooms) {
            for (seat in room.seats) {
                seatByBot[seat.botId] = PixelGridPoint(seat.x, seat.y)
            }
        }
        var openIdx = 0
        val botEntries = entries.filter { it.kind == TeamHome.Entry.Kind.BOT }
        val next = botEntries.mapIndexedNotNull { idx, entry ->
            val seat = seatByBot[entry.id]
                ?: layout.openAreaSeat(openIdx++)
                ?: return@mapIndexedNotNull null
            if (!layout.isWalkable(seat.x, seat.y)) return@mapIndexedNotNull null
            val prev = existing[entry.id]
            val base = PixelStatusMapper.map(
                hasPending = entry.pendingKinds.isNotEmpty(),
                busy = entry.working,
                offline = offline
            )
            // working 由真变假：打勾瞬态两拍（减少动态效果时不做瞬态）
            if (prev != null && prev.baseStatus == PixelActorStatus.WORKING && base != PixelActorStatus.WORKING && !reducedMotion) {
                doneTicksLeft[entry.id] = DONE_TRANSIENT_TICKS
                PixelSoundPlayer.play(PixelSoundKind.DONE, soundMuted, haptics, foreground = soundForeground)
            }
            val shown = if ((doneTicksLeft[entry.id] ?: 0) > 0) PixelActorStatus.DONE else base
            val start = prev?.pos?.takeIf { layout.isWalkable(it.x, it.y) } ?: seat
            val goal = seat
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
                floorId = layout.floorId,
                pos = if (reducedMotion) seat else start,
                path = path,
                status = shown,
                bubbleText = entry.lastSummary?.take(36),
                facing = prev?.facing ?: "down",
                moving = false,
                fromPos = null,
                baseStatus = base
            )
        }
        doneTicksLeft.keys.retainAll(next.map { it.id }.toSet())
        actors = next
    }

    /** 小人当前应播放的动作：走动且非静态态取 walk，否则取状态动画（帧清单 stateAnims）。 */
    fun animFor(actor: PixelActorState, manifest: PixelFramesManifest): String =
        if (actor.moving && !reducedMotion) "walk" else manifest.animFor(actor.status.name.lowercase())

    /** 小人当前应取的帧序号：动画相位对帧数取模；减少动态效果恒为首帧。 */
    fun frameIndexFor(actor: PixelActorState, manifest: PixelFramesManifest): Int =
        PixelAnimation.frameIndexFor(animTick, manifest.frameCountOf(animFor(actor, manifest), actor.facing), reducedMotion)

    /**
     * 时钟的一拍：走动中的小人前进一格并更新朝向（上 / 下 / 左 / 右）；动画相位加一；完成瞬态倒计时。
     * 返回本拍是否有小人在走动。暂停或减少动态效果时不推进。
     */
    fun beat(): Boolean {
        if (paused || reducedMotion) return false
        animTick++
        lastBeatAtMs = SystemClock.elapsedRealtime()
        var moved = false
        actors = actors.map { a ->
            var next = a
            if (a.path.isNotEmpty()) {
                val target = a.path.first()
                moved = true
                next = next.copy(
                    fromPos = a.pos,
                    pos = target,
                    path = a.path.drop(1),
                    moving = true,
                    facing = facingToward(a.pos, target)
                )
            } else if (a.moving) {
                next = next.copy(moving = false, fromPos = null)
            }
            val left = doneTicksLeft[a.id]
            if (left != null) {
                if (left <= 1) {
                    doneTicksLeft.remove(a.id)
                    next = next.copy(status = next.baseStatus)
                } else {
                    doneTicksLeft[a.id] = left - 1
                }
            }
            next
        }
        // 每拍只要有小人在走就放一步脚步声（不是每个小人一声）
        if (moved) PixelSoundPlayer.play(PixelSoundKind.STEP, soundMuted, haptics, foreground = soundForeground)
        return moved
    }

    /** ON_RESUME：启动常驻时钟（每 PIXEL_BEAT_MS 一拍）；暂停或减少动态效果时不启动。 */
    fun resume() {
        clock?.cancel()
        clock = null
        if (paused || reducedMotion) return
        clock = scope.launch {
            while (isActive) {
                beat()
                delay(PIXEL_BEAT_MS.toLong())
            }
        }
    }

    /** ON_PAUSE / ON_STOP：停掉时钟，不留排队中的一拍。 */
    fun pause() {
        clock?.cancel()
        clock = null
    }

    fun dispose() = pause()

    private fun facingToward(from: PixelGridPoint, to: PixelGridPoint): String = when {
        to.x > from.x -> "right"
        to.x < from.x -> "left"
        to.y < from.y -> "up"
        else -> "down"
    }

}

/** 完成瞬态的拍数：打勾图标显示两拍后回到常态状态。 */
private const val DONE_TRANSIENT_TICKS = 2
