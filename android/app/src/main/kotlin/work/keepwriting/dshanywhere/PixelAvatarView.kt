package work.keepwriting.dshanywhere

import android.os.SystemClock
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import kotlin.math.max
import work.keepwriting.core.AVATAR_SEED_DEFAULT
import work.keepwriting.core.Atlas
import work.keepwriting.core.AvatarAdvance
import work.keepwriting.core.AvatarSaved
import work.keepwriting.core.AvatarStep
import work.keepwriting.core.BEAT_MS
import work.keepwriting.core.Cell
import work.keepwriting.core.PIXEL_CAMERA_CELL_PX
import work.keepwriting.core.PixelAnimation
import work.keepwriting.core.PixelAppearance
import work.keepwriting.core.PixelFloorLayout
import work.keepwriting.core.PixelGridPoint
import work.keepwriting.core.PixelSprite
import work.keepwriting.core.PixelSpriteGeometry
import work.keepwriting.core.PixelViewport
import work.keepwriting.core.PixelWorldPoint
import work.keepwriting.core.advanceAvatar
import work.keepwriting.core.frameCountOf
import work.keepwriting.core.restoreAvatar

/**
 * 玩家化身的渲染层装配（android-pixel-avatar t3，对齐 Electron electron-office-player-avatar 与里程碑 intake android-input-model）：
 * - 运行态（格、朝向、路径、所在建筑）是 core 的 AvatarRuntime，只存在渲染层，不进 Scene、占用与寻路结算
 * - 位置按主机存本机（PhonePrefsStore），首次收到团队数据、拿到可用布局时读一次并按当前布局校验恢复；
 *   布局变化只用当前化身重校验，非法回广场中心并存盘
 * - 走动时钟：有未走完的步且界面未暂停时逐帧按墙钟推进（每步 150 毫秒），只在路径终点停下、进出建筑时存盘；
 *   界面暂停时冻结当前步的进度，恢复后从原进度继续
 * - 化身不画状态图标、不出名字标签，不是热区
 */

/** 画面上玩家化身的固定 id（不与任何 Bot、Agent 或环境生物同名）。 */
internal const val PIXEL_AVATAR_ID = "pixel-avatar"

/** 玩家化身的渲染层状态：core 运行态加三个供组合与绘制订阅的可观察值。 */
internal class PixelAvatarHolder(val seed: String) {
    val runtime = work.keepwriting.core.AvatarRuntime(cell = Cell(0, 0))

    /** 动画相位：每走完一步加一（walk / idle 帧按它取模）。 */
    var animTick: Int = 0
        private set

    /** 走动或位置有变化时加一：绘制读它订阅重绘。 */
    var revision by mutableIntStateOf(0)
        private set

    /** 是否有未走完的步：组合读它启停走动时钟与镜头柔跟。 */
    var moving by mutableStateOf(false)
        private set

    /** 所在建筑（室外为 null）：叠层与视图读它决定是否画化身、是否接受点按。 */
    var roomId by mutableStateOf<String?>(null)
        private set

    private fun sync() {
        moving = runtime.moving
        roomId = runtime.roomId
        revision++
    }

    /** 直接放到某格并停下（恢复、回退、减少动态效果直达）。 */
    fun placeAt(cell: Cell, roomId: String?) {
        runtime.cell = cell
        runtime.roomId = roomId
        runtime.path = emptyList()
        runtime.moving = false
        runtime.stepStartedAt = null
        sync()
    }

    /** 沿给定路径开始走（每步 [BEAT_MS]）；正在走的一步由 core planClickMove 保留，这里只在还没起步时记起点时刻。空路径不动。 */
    fun follow(path: List<AvatarStep>, now: Long) {
        if (path.isEmpty()) return
        runtime.path = path
        runtime.moving = true
        if (runtime.stepStartedAt == null) runtime.stepStartedAt = now
        sync()
    }

    /** 停下并清空剩余路径（进出建筑后）。 */
    fun stop() {
        runtime.path = emptyList()
        runtime.moving = false
        runtime.stepStartedAt = null
        sync()
    }

    /** 走动时钟每帧推进一次；返回推进结果（所在建筑是否变化供进出建筑判定）。每走完一步动画相位加一。 */
    fun advance(now: Long, layout: PixelFloorLayout): AvatarAdvance {
        val result = advanceAvatar(runtime, now, layout)
        if (result.progress >= 1.0) animTick++
        sync()
        return result
    }

    /** 当前这一步的进度 0..1（走动插值与镜头柔跟用）；没在走时为 1。 */
    fun stepProgress(now: Long = SystemClock.elapsedRealtime()): Float {
        val step = runtime.path.firstOrNull()
        val startedAt = runtime.stepStartedAt
        if (step == null || startedAt == null) return 1f
        return ((now - startedAt).toFloat() / BEAT_MS).coerceIn(0f, 1f)
    }

    /** 把当前步的计时起点挪到「now 时刻正好是 progress」：界面暂停 / 恢复时进度不丢也不跳。 */
    fun rebaseStepClock(now: Long, progress: Float) {
        if (runtime.path.isEmpty()) return
        runtime.stepStartedAt = now - (progress.coerceIn(0f, 1f) * BEAT_MS).toLong()
    }

    /** 当前状态对应的持久化记录。 */
    fun saved(): AvatarSaved = AvatarSaved(cell = runtime.cell, roomId = runtime.roomId)
}

/** 布局里与化身有关的全部事实（广场、每栋建筑的位置与门）：它变了才需要对化身重新校验。 */
internal fun avatarLayoutSignature(layout: PixelFloorLayout): String {
    val out = StringBuilder()
    out.append(layout.width).append('x').append(layout.height)
    val area = layout.openArea
    out.append("|plaza:").append(area.x).append(',').append(area.y).append(',').append(area.width).append(',').append(area.height)
    for (room in layout.rooms) {
        out.append("|room:").append(room.roomId).append(',').append(room.x).append(',').append(room.y)
            .append(',').append(room.width).append(',').append(room.height)
            .append(',').append(room.door.x).append(',').append(room.door.y)
    }
    return out.toString()
}

/** 某格中心的世界源像素（镜头柔跟的目标）。 */
internal fun avatarCellCentre(cell: PixelGridPoint): PixelWorldPoint = PixelWorldPoint(
    x = cell.x * PIXEL_CAMERA_CELL_PX + PIXEL_CAMERA_CELL_PX / 2,
    y = cell.y * PIXEL_CAMERA_CELL_PX + PIXEL_CAMERA_CELL_PX / 2
)

/**
 * 玩家小人在画布上的绘制输入：固定专属造型、走动取 walk 帧、待机取 idle 帧、不画状态图标；
 * 落点与小人同一规则（静止取当前格；走动且非静态态按步进度从本步起点插值到正走入的格，减少动态效果直接落在目标格）。
 */
internal fun avatarSpriteDraw(
    avatar: PixelAvatarHolder,
    appearance: PixelAppearance?,
    atlas: Atlas,
    viewport: PixelViewport,
    staticFrames: Boolean
): PixelSpriteDraw? {
    if (appearance == null) return null
    val runtime = avatar.runtime
    val step = runtime.path.firstOrNull()
    val walking = runtime.moving && step != null
    val who = PixelSprite(
        id = PIXEL_AVATAR_ID,
        floorId = "",
        cell = if (walking) step!!.to else runtime.cell,
        moving = walking,
        targetCell = if (walking) step!!.to else runtime.cell
    )
    val previous = if (walking) listOf(PixelSprite(id = PIXEL_AVATAR_ID, floorId = "", cell = step.from)) else null
    val origin = PixelSpriteGeometry.worldOrigin(who, previous, staticFrames, avatar.stepProgress()) ?: return null
    val s = max(1, viewport.scale.toInt())
    val anim = if (walking && !staticFrames) "walk" else "idle"
    return PixelSpriteDraw(
        id = PIXEL_AVATAR_ID,
        kind = PixelSpriteKind.CHARACTER,
        originX = origin.x * s - viewport.scrollX,
        originY = origin.y * s - viewport.scrollY,
        facing = runtime.facing,
        anim = anim,
        frameIndex = PixelAnimation.frameIndexFor(avatar.animTick, frameCountOf(atlas, anim, runtime.facing), staticFrames),
        statusIconImage = null,
        appearance = appearance,
        ambientImage = null
    )
}

/**
 * 镜头柔跟的输入（镜头画布每帧读取）：化身走动时，从本步起点那一刻的镜头帧向「化身正走入的格居中」的目标帧按本步进度线性插值后钳制。
 * 适配倍数不变；镜头过渡中（进入建筑、返回小镇）不抢镜头。
 */
internal class PixelCameraFollow(
    /** 正在走的步；没在走时为 null。 */
    val step: () -> AvatarStep?,
    /** 本步进度 0..1。 */
    val progress: () -> Float
)

/**
 * 化身的装配：恢复、布局变化重校验、走动时钟与存盘都在这里，调用方只提供当前布局、主机键与「所在建筑变了」的导航同步。
 *
 * @param layout 小镇布局（任一楼层的那一份，几何都相同）；null 表示团队数据还没到、像素场景还没就绪——这时不读不写
 * @param host 按主机隔离本机记录的键（connection.readHost），为 null 时静默不读不写
 * @param paused 界面不可见（走动时钟已停）
 * @param onRoomChanged 所在建筑变化（恢复、重校验、进出建筑）后同步导航层级：进了建筑进建筑内部，回到室外回小镇全景
 */
@Composable
internal fun rememberPixelAvatar(
    layout: PixelFloorLayout?,
    host: String?,
    paused: Boolean,
    onRoomChanged: (roomId: String?) -> Unit
): PixelAvatarHolder {
    val prefs = PhonePrefsStore.current
    val avatar = remember { PixelAvatarHolder(prefs?.pixelAvatarSeed() ?: AVATAR_SEED_DEFAULT) }
    val currentLayout by rememberUpdatedState(layout)
    val currentOnRoomChanged by rememberUpdatedState(onRoomChanged)
    var restoredSignature by remember { mutableStateOf<String?>(null) }
    var pausedProgress by remember { mutableStateOf(1f) }

    fun persist() {
        prefs?.savePixelAvatar(host, avatar.saved())
    }

    // 就绪后只读一次本机记录并按当前布局校验恢复；之后布局变化只用当前化身重校验，非法回广场中心并存盘
    LaunchedEffect(layout, host, prefs) {
        val town = layout ?: return@LaunchedEffect
        val signature = avatarLayoutSignature(town)
        val previous = restoredSignature
        if (previous == null) {
            val loaded = prefs?.loadPixelAvatar(host)
            val restored = restoreAvatar(town, loaded)
            avatar.placeAt(restored.cell, restored.roomId)
            if (loaded == null || loaded != restored) persist()
            restoredSignature = signature
            onRoomChanged(restored.roomId)
        } else if (previous != signature) {
            val current = avatar.saved()
            val revalidated = restoreAvatar(town, current)
            if (revalidated != current) {
                avatar.stop()
                avatar.placeAt(revalidated.cell, revalidated.roomId)
                persist()
                onRoomChanged(revalidated.roomId)
            }
            restoredSignature = signature
        }
    }

    // 走动时钟：有未走完的步且界面未暂停时逐帧推进；进出建筑就停下清路径并同步导航，路径走完停下；两者都存盘
    LaunchedEffect(avatar.moving, paused) {
        while (avatar.moving && !paused) {
            withFrameNanos { }
            val town = currentLayout ?: continue
            val result = avatar.advance(SystemClock.elapsedRealtime(), town)
            if (result.roomChanged) {
                avatar.stop()
                persist()
                currentOnRoomChanged(avatar.roomId)
            } else if (!avatar.moving) {
                persist()
            }
        }
    }

    // 界面暂停 / 恢复：冻结当前步的进度，恢复后从原进度继续，不把后台经过的时间算进步长
    LaunchedEffect(paused) {
        if (paused) {
            pausedProgress = avatar.stepProgress()
        } else {
            avatar.rebaseStepClock(SystemClock.elapsedRealtime(), pausedProgress)
        }
    }
    return avatar
}
