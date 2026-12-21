package work.keepwriting.dshanywhere

import android.content.Context
import android.os.SystemClock
import android.provider.Settings
import androidx.compose.ui.hapticfeedback.HapticFeedback
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import work.keepwriting.core.AmbientSprite
import work.keepwriting.core.Atlas
import work.keepwriting.core.PIXEL_BEAT_MS
import work.keepwriting.core.PixelAnimation
import work.keepwriting.core.PixelAppearance
import work.keepwriting.core.PixelBuiltScene
import work.keepwriting.core.PixelGridPoint
import work.keepwriting.core.PixelSoundKind
import work.keepwriting.core.PreviousSceneSnapshot
import work.keepwriting.core.animForStatus
import work.keepwriting.core.frameCountOf

/** 画面上的一个角色：Bot、Agent 小人或环境生物，字段全部来自核心场景（PixelBuiltScene）的一个 tick。 */
enum class PixelActorKind { BOT, AGENT, AMBIENT }

data class PixelActorState(
    val id: String,
    val kind: PixelActorKind,
    val floorId: String,
    val pos: PixelGridPoint,
    /** 本拍从哪一格走过来（格间插值的起点）；没在走或静态态时为 null。 */
    val fromPos: PixelGridPoint? = null,
    /** 本拍是否正从 fromPos 走向 pos（小人层按节拍进度在两格之间插值）。 */
    val moving: Boolean = false,
    /** 朝向（down / up / left / right）。 */
    val facing: String = "down",
    val targetCell: PixelGridPoint? = null,
    /** 核心七态之一（Bot / Agent）；环境生物没有状态。 */
    val status: String? = null,
    val speaking: Boolean = false,
    /** 核心派生的外观（PixelBuiltScene.appearanceOf / agentAppearanceOf）；环境生物为 null。 */
    val appearance: PixelAppearance? = null,
    /** 环境生物的帧表登记（atlas.ambient）；没有登记的物种不进画面。 */
    val ambient: AmbientSprite? = null
)

/**
 * 场景重建的粘性状态（对齐 Electron PixelShell 的 lastSceneRef / prevSceneRef）：
 last 是最近一次建出的场景，数据更新与 tick 推进都以它为 buildScene 的上一场景输入；
 prevTick 是上一拍的场景，只在 sceneTick 推进时更新，供走动中的小人做格间插值的起点。
 */
class PixelSceneHolder {
    var last: PixelBuiltScene? = null
        private set
    var prevTick: PixelBuiltScene? = null
        private set
    private var builtTick = -1

    /** 喂给 buildScene 的上一场景（最近一次建出的场景）。 */
    fun previous(): PreviousSceneSnapshot? = last?.let { PreviousSceneSnapshot(it.tick, it.bots, it.ambient) }

    /** 界面刚按 [tick] 用 buildScene 建出新场景 [built]：记为下一拍的上一场景；tick 推进时把建前的场景留作插值起点。 */
    fun record(tick: Int, built: PixelBuiltScene) {
        if (tick != builtTick) {
            prevTick = last
            builtTick = tick
        }
        last = built
    }
}

/**
 * 像素角色常驻动画时钟（android-pixel-scene-alive，对齐 Electron animation-clock 的 150 毫秒节拍）：
 * - 场景由界面以 [sceneTick] 为键调 core `buildScene` 重建（场景是 state、上一场景与 tick 的纯函数），
 *   本控制器经 [syncScene] 消费 PixelBuiltScene：不再自己规划路径，小人的格、朝向、走动、状态与外观都来自核心场景
 * - 时钟：ON_RESUME 启动、ON_PAUSE / ON_STOP 停掉（不留排队的一拍），每 PIXEL_BEAT_MS 一拍：动画相位加一、sceneTick 加一；
 *   减少动态效果（ANIMATOR_DURATION_SCALE == 0）时不启动时钟，场景停在首帧，小人恒取静态首帧并直接落在目标格
 * - 完成态由核心场景的 done / doneSeen / doneTicks 单源给出，按 tick 推进，不再有独立的完成瞬态覆写
 * - 音效与触感（由界面同步）：每拍有小人走动放一步 STEP，working 变为其它状态放 DONE；静音沿用 PhonePrefsStore.pixelSoundMuted，后台不发声
 */
class PixelWalkController(
    private val scope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
) {
    var actors by mutableStateOf<List<PixelActorState>>(emptyList())
        private set

    /** 最近一次经 syncScene 收到的核心场景。 */
    var scene by mutableStateOf<PixelBuiltScene?>(null)
        private set

    /** 场景 tick：时钟每拍加一，界面以它为键重建场景。 */
    var sceneTick by mutableIntStateOf(0)
        private set

    var paused by mutableStateOf(false)
    var reducedMotion by mutableStateOf(false)
        private set

    /** 动画相位：时钟每拍加一，帧序号由 frameIndexFor 对该动作的帧数取模。 */
    var animTick by mutableIntStateOf(0)
        private set

    /** 最近一拍的时刻（开机毫秒）：走动插值的节拍进度按它折算。 */
    var lastBeatAtMs by mutableStateOf(0L)
        private set

    private var clock: Job? = null
    /** 最近一次放过音效的场景 tick：同一 tick 的数据推送重建不重播步进与完成音。 */
    private var lastSoundTick = Int.MIN_VALUE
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
     * 消费核心场景的一个 tick（pixel-office-data-driven-walk）。
     * [previous] 是上一拍的场景，只给走动中的小人提供格间插值的起点；数据推送引起的同 tick 重建没有位移，不插值。
     * 有小人走动放 STEP；working 变成其它状态放 DONE（减少动态效果时不做）。
     * 音效按场景 tick 去重：同一 tick 的数据推送重建不重播。
     */
    fun syncScene(built: PixelBuiltScene, previous: PixelBuiltScene?, atlas: Atlas) {
        scene = built
        val next = ArrayList<PixelActorState>()
        var stepped = false
        for (bot in built.bots) {
            val cell = bot.cell ?: continue
            val before = previous?.bots?.firstOrNull { it.botId == bot.botId }
            val from = before?.cell
            val walking = bot.moving && from != null && (from.x != cell.x || from.y != cell.y)
            if (walking) stepped = true
            next.add(
                PixelActorState(
                    id = bot.botId,
                    kind = PixelActorKind.BOT,
                    floorId = bot.floorId,
                    pos = cell,
                    fromPos = if (walking) from else null,
                    moving = walking,
                    facing = bot.facing,
                    targetCell = bot.targetCell,
                    status = bot.status,
                    speaking = bot.speaking,
                    appearance = built.appearanceOf(bot.botId)
                )
            )
        }
        // Agent 小人坐在广场工位，不走动
        for (agent in built.agents) {
            val cell = agent.cell ?: continue
            next.add(
                PixelActorState(
                    id = agent.agentId,
                    kind = PixelActorKind.AGENT,
                    floorId = agent.floorId,
                    pos = cell,
                    facing = agent.facing,
                    status = agent.status,
                    appearance = built.agentAppearanceOf(agent.agentId)
                )
            )
        }
        // 环境生物（纯装饰）：位置始终是当前格，不做格间插值；cell 为 null（被村民挤走且无处可让）的不进画面
        for (creature in built.ambient) {
            val cell = creature.cell ?: continue
            val sprite = atlas.ambient.firstOrNull { it.id == creature.species } ?: continue
            next.add(
                PixelActorState(
                    id = creature.id,
                    kind = PixelActorKind.AMBIENT,
                    floorId = built.model.openFloorId,
                    pos = cell,
                    facing = creature.facing,
                    ambient = sprite
                )
            )
        }
        actors = next
        val freshTick = built.tick != lastSoundTick
        // lastSoundTick 只在真播音时记：未播音的同 tick 数据刷新不占用这一拍，之后同拍真的完工仍能播 DONE
        val finished = !reducedMotion && previous != null && built.bots.any { bot ->
            val before = previous.bots.firstOrNull { it.botId == bot.botId }
            before != null && before.status == "working" && bot.status != "working"
        }
        if (freshTick && (stepped || finished)) lastSoundTick = built.tick
        if (freshTick && stepped) PixelSoundPlayer.play(PixelSoundKind.STEP, soundMuted, haptics, foreground = soundForeground)
        if (freshTick && finished) PixelSoundPlayer.play(PixelSoundKind.DONE, soundMuted, haptics, foreground = soundForeground)
    }

    /** 角色当前应播放的动作：走动且非静态态取 walk；其余按状态动画（帧清单 stateAnims），没有登记取 idle。 */
    fun animFor(actor: PixelActorState, atlas: Atlas): String =
        if (actor.moving && !reducedMotion) "walk" else animForStatus(atlas, actor.status ?: "idle") ?: "idle"

    /** 角色当前应取的帧序号：动画相位对帧数取模；环境生物按登记的两帧轮换；减少动态效果恒为首帧。 */
    fun frameIndexFor(actor: PixelActorState, atlas: Atlas): Int =
        if (actor.kind == PixelActorKind.AMBIENT) {
            PixelAnimation.frameIndexFor(animTick, actor.ambient?.frames?.size ?: 0, reducedMotion)
        } else {
            PixelAnimation.frameIndexFor(animTick, frameCountOf(atlas, animFor(actor, atlas), actor.facing), reducedMotion)
        }

    /**
     * 时钟的一拍：动画相位加一、场景 tick 加一（界面随后重建核心场景并经 syncScene 回来）。
     * 返回本拍是否有小人在走动。暂停或减少动态效果时不推进。
     */
    fun beat(): Boolean {
        if (paused || reducedMotion) return false
        animTick++
        lastBeatAtMs = SystemClock.elapsedRealtime()
        sceneTick++
        return hasMovingActors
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
}
