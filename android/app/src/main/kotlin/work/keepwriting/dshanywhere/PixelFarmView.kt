package work.keepwriting.dshanywhere

import android.os.SystemClock
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.dialog
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import kotlinx.coroutines.delay
import work.keepwriting.core.Atlas
import work.keepwriting.core.Cell
import work.keepwriting.core.DaylightState
import work.keepwriting.core.FARM_SPAWN
import work.keepwriting.core.FARM_SPAWN_FACING
import work.keepwriting.core.FarmBinCounts
import work.keepwriting.core.FarmCrop
import work.keepwriting.core.FarmCropEntry
import work.keepwriting.core.FarmCrops
import work.keepwriting.core.FarmHarvestView
import work.keepwriting.core.FarmInteractable
import work.keepwriting.core.FarmFacing
import work.keepwriting.core.FarmLayout
import work.keepwriting.core.FarmPlot
import work.keepwriting.core.FarmTree
import work.keepwriting.core.I18n
import work.keepwriting.core.Json
import work.keepwriting.core.PIXEL_CAMERA_CELL_PX
import work.keepwriting.core.PIXEL_CELL_VOID
import work.keepwriting.core.PixelAnimation
import work.keepwriting.core.PixelAppearance
import work.keepwriting.core.PixelBuiltScene
import work.keepwriting.core.PixelCameraFrame
import work.keepwriting.core.PixelCorridorRow
import work.keepwriting.core.PixelCssRect
import work.keepwriting.core.PixelFloorLayout
import work.keepwriting.core.PixelFramingRect
import work.keepwriting.core.PixelFramesManifest
import work.keepwriting.core.PixelHitTargets
import work.keepwriting.core.PixelLayoutRules
import work.keepwriting.core.PixelRect
import work.keepwriting.core.PixelSprite
import work.keepwriting.core.PixelSpriteGeometry
import work.keepwriting.core.PixelView
import work.keepwriting.core.PixelViewport
import work.keepwriting.core.TeamHome
import work.keepwriting.core.buildFarmCrops
import work.keepwriting.core.buildFarmLayout
import work.keepwriting.core.cropTileId
import work.keepwriting.core.farmAdjacentInteractables
import work.keepwriting.core.farmBinCounts
import work.keepwriting.core.farmBuildingOrder
import work.keepwriting.core.farmCropEntries
import work.keepwriting.core.farmFramingPx
import work.keepwriting.core.farmHarvestView
import work.keepwriting.core.farmWalkable
import work.keepwriting.core.frameCountOf
import work.keepwriting.core.orderedFarmPlots
import work.keepwriting.core.planFarmPath
import work.keepwriting.core.townGroundTile
import work.keepwriting.core.treeTileId
import java.time.Instant
import java.time.ZoneId
import java.util.Locale
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * 农场视图（android-pixel-farm-growth t4，对齐 Electron farm-map 视图与 pixel-town-harvest）：
 * - 画布：[PixelFarmView] 用 core buildFarmLayout / orderedFarmPlots / farmBuildingOrder 与图集瓦片画农场（[drawPixelFarmScene]，昼夜 / 季节预混合）；
 * - 农场化身每次进入从 core FARM_SPAWN 出现、不持久化；点按可走格沿 core planFarmPath 以 [FARM_STEP_MS] 每格移动，减少动态效果点按直达；
 * - 相邻可收获作物 / 出货箱显示非聚焦双语提示「收获」/「看出货箱」；收获按钮与作物列表、出货箱热区是等价入口（Android 无键盘）；
 * - 收获只把 taskId → updatedAt 写进按主机隔离的本机存储（PhonePrefsStore.loadPixelHarvest / savePixelHarvest），不写正文、不上传、不进日志；
 * - 读屏等价作物列表：按垄显示群名与果树形态、私聊菜园分组、空态；每株作物为可聚焦按钮。
 * 新增文案全部经 I18n 中英双语；不写色值字面量；触控 ≥ 48dp。
 */

/** 农场化身每格的步长（毫秒）。 */
internal const val FARM_STEP_MS = 150L

/** 相邻提示停留的时长（毫秒）。 */
private const val FARM_CUE_MS = 1500L

// ———————————————————————— 农场化身 ————————————————————————

/** 农场化身的走动状态：由视图持有，不持久化（每次进入农场从 FARM_SPAWN 重新出现）。 */
internal class FarmAvatarState {
    var cell by mutableStateOf(FARM_SPAWN)
    /** 正在走的路径（第一项是正走入的格）；空表示不在走。 */
    var path by mutableStateOf<List<Cell>>(emptyList())
    var facing by mutableStateOf(FARM_SPAWN_FACING)
    /** 动画相位：每走完一步加一；绘制读它订阅重绘。 */
    var tick by mutableIntStateOf(0)
    /** 本步起点时刻（elapsedRealtime）。 */
    var stepStartedAt by mutableStateOf(0L)

    val moving: Boolean get() = path.isNotEmpty()

    /** 本步进度 0..1。 */
    fun progress(now: Long = SystemClock.elapsedRealtime()): Float =
        if (moving) ((now - stepStartedAt).toFloat() / FARM_STEP_MS).coerceIn(0f, 1f) else 1f

    /** 开始走一条路径（core planFarmPath 的结果，不含起点）；空路径不动。 */
    fun follow(route: List<Cell>, now: Long) {
        if (route.isEmpty()) return
        path = route
        facing = facingBetween(cell, route.first())
        stepStartedAt = now
    }

    /** 走完当前这一步：cell 变成正走入的格，动画相位加一；还有剩余则继续下一段。 */
    fun advanceStep(now: Long) {
        val next = path.firstOrNull() ?: return
        cell = next
        tick += 1
        path = path.drop(1)
        path.firstOrNull()?.let { facing = facingBetween(cell, it) }
        stepStartedAt = now
    }

    /** 直接落到某格并停下（减少动态效果直达）。 */
    fun placeAt(target: Cell) {
        path = emptyList()
        cell = target
        tick += 1
    }

    fun stop() {
        path = emptyList()
    }
}

private fun facingBetween(from: Cell, to: Cell): FarmFacing = when {
    to.y < from.y -> FarmFacing.UP
    to.y > from.y -> FarmFacing.DOWN
    to.x < from.x -> FarmFacing.LEFT
    else -> FarmFacing.RIGHT
}

private fun FarmFacing.key(): String = name.lowercase(Locale.ROOT)

/**
 * 农场化身在画布上的绘制输入：与小人同一落点规则，走动按本步进度从起点插值到正走入的格（减少动态效果直接落在目标格）。
 * 在画布的绘制 lambda 里调用：在这里读到化身状态（tick / path / cell），静止画面才会随走动重绘。
 */
private fun farmAvatarSpriteDraw(
    state: FarmAvatarState,
    appearance: PixelAppearance?,
    atlas: Atlas,
    viewport: PixelViewport,
    reducedMotion: Boolean
): PixelSpriteDraw? {
    @Suppress("UNUSED_VARIABLE") val subscribed = state.tick to state.path
    if (appearance == null) return null
    val step = state.path.firstOrNull()
    val walking = step != null
    val who = PixelSprite(id = PIXEL_AVATAR_ID, floorId = "", cell = if (walking) step else state.cell, moving = walking, targetCell = if (walking) step else state.cell)
    val previous = if (walking) listOf(PixelSprite(id = PIXEL_AVATAR_ID, floorId = "", cell = state.cell)) else null
    val origin = PixelSpriteGeometry.worldOrigin(who, previous, reducedMotion, state.progress()) ?: return null
    val s = max(1, viewport.scale.toInt())
    val anim = if (walking && !reducedMotion) "walk" else "idle"
    return PixelSpriteDraw(
        id = PIXEL_AVATAR_ID,
        kind = PixelSpriteKind.CHARACTER,
        originX = origin.x * s - viewport.scrollX,
        originY = origin.y * s - viewport.scrollY,
        facing = state.facing.key(),
        anim = anim,
        frameIndex = PixelAnimation.frameIndexFor(state.tick, frameCountOf(atlas, anim, state.facing.key()), reducedMotion),
        statusIconImage = null,
        appearance = appearance,
        ambientImage = null
    )
}

// ———————————————————————— 文案（全部经 I18n） ————————————————————————

private fun cropFormLabel(labelKey: String): String = when (labelKey) {
    "farmCropSeedling" -> tr("幼苗", "Seedling")
    "farmCropSprout" -> tr("抽枝", "Sprout")
    "farmCropLarge" -> tr("大株", "Large")
    "farmCropHeading" -> tr("结穗", "Heading")
    "farmCropMature" -> tr("成熟", "Mature")
    "farmCropYellowing" -> tr("发黄", "Yellowing")
    "farmCropWithered" -> tr("枯萎", "Withered")
    "farmTreeSapling" -> tr("幼苗", "Sapling")
    "farmTreeLeafy" -> tr("长叶", "Leafy")
    "farmTreeBlossom" -> tr("开花", "Blossom")
    "farmTreeFruiting" -> tr("结果", "Fruiting")
    // 未知形态：不显示原始 key，给通用占位
    else -> tr("生长中", "Growing")
}

private fun speciesLabel(species: String): String = when (species) {
    "wheat" -> tr("小麦", "wheat")
    "carrot" -> tr("胡萝卜", "carrot")
    "tomato" -> tr("番茄", "tomato")
    "corn" -> tr("玉米", "corn")
    "pumpkin" -> tr("南瓜", "pumpkin")
    "radish" -> tr("萝卜", "radish")
    else -> tr("作物", "crop")
}

/** 任务状态的双语名（作物 status 与菜园任务的归一化状态）。 */
private fun taskStatusName(status: String?): String = when (status) {
    "active", "running" -> tr("进行中", "Active")
    "review" -> tr("待评审", "In review")
    "blocked" -> tr("受阻", "Blocked")
    "done" -> tr("已完成", "Done")
    "cancelled", "failed" -> tr("已取消", "Cancelled")
    else -> tr("未知", "Unknown")
}

/** 群的可读名称：缺失时给双语占位，不显示原始 id。 */
private fun roomDisplayName(entries: List<TeamHome.Entry>, roomId: String): String {
    val name = entries.firstOrNull { it.id == roomId }?.name
    return if (name.isNullOrBlank()) tr("房间", "Room") else name
}

/** 群所在楼层：小镇是单层，楼层 id 就是布局的 floorId。 */
private fun floorIdOf(layout: PixelFloorLayout?, roomId: String): String = layout?.floorId ?: ""

/** rooms[].tasks[] 里该任务的 goal（键为 task id，或条目自带 id）。 */
private fun goalInTasks(tasksRaw: Json.Value.Object?, id: String): String? {
    val tasks = tasksRaw ?: return null
    val direct = tasks.members[id] as? Json.Value.Object
    if (direct != null) return (direct.members["goal"] as? Json.Value.StringValue)?.value?.takeIf { it.isNotBlank() }
    for ((_, raw) in tasks.members) {
        val task = raw as? Json.Value.Object ?: continue
        val taskId = (task.members["id"] as? Json.Value.StringValue)?.value ?: continue
        if (taskId == id) return (task.members["goal"] as? Json.Value.StringValue)?.value?.takeIf { it.isNotBlank() }
    }
    return null
}

/** 作物的任务目标：先查群任务，再查私聊任务；缺失为 null（只读，不显示其它正文）。 */
private fun taskGoalOf(rooms: Json.Value?, bots: Json.Value?, id: String): String? {
    for (rawRoom in (rooms as? Json.Value.Array)?.items ?: emptyList()) {
        goalInTasks((rawRoom as? Json.Value.Object)?.members?.get("tasks") as? Json.Value.Object, id)?.let { return it }
    }
    for (rawBot in (bots as? Json.Value.Array)?.items ?: emptyList()) {
        goalInTasks((rawBot as? Json.Value.Object)?.members?.get("tasks") as? Json.Value.Object, id)?.let { return it }
    }
    return null
}

/** 私聊任务（bots[].tasks[]）的只读字段：标题、状态、起止时间、所属 Bot。 */
internal data class FarmPrivateTask(
    val title: String?,
    val status: String?,
    val startedAt: Long?,
    val createdAt: Long?,
    val updatedAt: Long?,
    val botId: String?,
    val botName: String?
)

private fun stringAt(objRaw: Json.Value.Object?, key: String): String? {
    val obj = objRaw ?: return null
    return (obj.members[key] as? Json.Value.StringValue)?.value?.takeIf { it.isNotBlank() }
}

private fun privateTaskOf(bots: Json.Value?, entries: List<TeamHome.Entry>, id: String): FarmPrivateTask? {
    for (rawBot in (bots as? Json.Value.Array)?.items ?: emptyList()) {
        val bot = rawBot as? Json.Value.Object ?: continue
        val tasks = bot.members["tasks"] as? Json.Value.Object ?: continue
        for ((key, raw) in tasks.members) {
            val task = raw as? Json.Value.Object ?: continue
            val taskId = stringAt(task, "id") ?: key
            if (taskId != id) continue
            val botId = stringAt(bot, "id")
            return FarmPrivateTask(
                title = stringAt(task, "title") ?: stringAt(task, "goal"),
                status = stringAt(task, "status"),
                startedAt = stringAt(task, "startedAt")?.let(::epochOfIso),
                createdAt = stringAt(task, "createdAt")?.let(::epochOfIso),
                updatedAt = stringAt(task, "updatedAt")?.let(::epochOfIso),
                botId = botId,
                botName = botId?.let { who -> entries.firstOrNull { it.id == who }?.name }
            )
        }
    }
    return null
}

private fun epochOfIso(iso: String): Long? = runCatching { Instant.parse(iso).toEpochMilli() }.getOrNull()

/** 本机时区的「YYYY-MM-DD HH:mm」；无效时间给「时间未知」。 */
private fun formatTime(ms: Long?): String {
    if (ms == null) return tr("时间未知", "Time unknown")
    val zoned = Instant.ofEpochMilli(ms).atZone(ZoneId.systemDefault())
    return String.format(Locale.getDefault(), "%04d-%02d-%02d %02d:%02d", zoned.year, zoned.monthValue, zoned.dayOfMonth, zoned.hour, zoned.minute)
}

// ———————————————————————— 绘制 ————————————————————————

/** 农场瓦片的绘制数据：布局、各垄作物与从画布隐藏的作物 id。 */
internal data class PixelFarmPaint(
    val farmLayout: FarmLayout,
    val plots: List<FarmPlot>,
    val farm: FarmCrops,
    val hidden: Set<String>
)

/**
 * 画农场：草地走道（季节变体）、土垄、农舍 / 出货箱 / 垄头木牌、作物与果树（隐藏的作物不画，土垄几何保留）、农场化身。
 * 场景瓦片随昼夜预混合（与小镇全景同一套调色板变体）；视口口径与小镇全景一致（整数倍，scrollX / scrollY 为内容左上角的滚动偏移）；
 * 落在视口外的整格跳过；图集缺某瓦片时跳过那一格，不报错。
 */
internal fun drawPixelFarmScene(
    scope: DrawScope,
    atlasBitmap: ImageBitmap,
    manifest: PixelFramesManifest,
    atlas: Atlas,
    paint: PixelFarmPaint,
    avatar: PixelSpriteDraw?,
    viewport: PixelViewport,
    daylight: DaylightState?
) = with(scope) {
    val s = max(1, viewport.scale.toInt())
    val tilePx = PIXEL_CAMERA_CELL_PX * s
    val ox = -viewport.scrollX
    val oy = -viewport.scrollY
    val viewW = size.width.toInt()
    val viewH = size.height.toInt()
    val palettes = TownPalettes(atlas, daylight)
    val sceneVariant = palettes.sceneVariant
    val sceneKey = "scene:${daylight?.phase?.key}"
    fun onScreen(px: Int, py: Int): Boolean = px < viewW && py < viewH && px + tilePx > 0 && py + tilePx > 0

    /** 按调色板变体画一整格瓦片：原色直接取图集位图；预混合按变体调色板解码（同一变体同一图像只解码一次）。 */
    fun paintImage(imageId: String, gx: Int, gy: Int, variant: TownPalette) {
        val px = ox + gx * tilePx
        val py = oy + gy * tilePx
        if (!onScreen(px, py)) return
        if (variant == TownPalette.ORIGINAL) {
            val rect = manifest.frames[imageId]
            if (rect != null) drawPixelFrameCrisp(atlasBitmap, rect, px, py, s)
            return
        }
        val image = atlas.images[imageId] ?: return
        val palette = if (variant == TownPalette.SCENE) palettes.scene ?: return else palettes.lamp
        val key = if (variant == TownPalette.SCENE) sceneKey else "lamp"
        drawImage(
            image = PixelPartBitmaps.tinted(atlas, image, key, palette),
            dstOffset = IntOffset(px, py),
            dstSize = IntSize(tilePx, tilePx),
            filterQuality = FilterQuality.None
        )
    }

    fun paintTile(tileId: String, gx: Int, gy: Int) = paintImage("tile.$tileId", gx, gy, sceneVariant)

    val layout = paint.farmLayout
    // 1. 草地：整张农场铺走道草地（有季节时换季节瓦片），按格哈希取杂草变体
    for (gy in 0 until layout.height) {
        for (gx in 0 until layout.width) paintTile(townGroundTile(gx, gy, PIXEL_CELL_VOID, daylight?.season), gx, gy)
    }
    // 2. 土垄：各垄、私聊菜园与空田
    val soil = ArrayList<Cell>()
    for (plot in layout.plots) soil.addAll(plot.soil)
    soil.addAll(layout.garden.soil)
    layout.emptyField?.let(soil::addAll)
    for (cell in soil) paintTile("farm-soil", cell.x, cell.y)
    // 3. 固定景物：农舍、出货箱、垄头木牌
    paintTile("farm-house", layout.house.x, layout.house.y)
    paintTile("farm-bin", layout.bin.x, layout.bin.y)
    for (plot in layout.plots) paintTile("farm-sign", plot.sign.x, plot.sign.y)
    // 4. 作物与果树：隐藏的作物（本机已标记 / 已自动入箱）不画，土垄保留
    for (entry in farmCropEntries(layout, paint.plots, paint.farm)) {
        if (entry.crop.id in paint.hidden) continue
        paintTile(cropTileId(entry.crop), entry.cell.x, entry.cell.y)
    }
    for (plot in layout.plots) {
        val tree = paint.plots.firstOrNull { it.roomId == plot.roomId }?.tree ?: continue
        val at = plot.tree ?: continue
        paintTile(treeTileId(tree.form), at.x, at.y)
    }
    // 5. 农场化身（原调色板，不参与昼夜预混合）
    if (avatar != null && onScreen(avatar.originX, avatar.originY)) drawPixelCharacterSprite(atlasBitmap, atlas, avatar, s)
    Unit
}

// ———————————————————————— 视图 ————————————————————————

/**
 * 农场视图：标题行（面包屑「小镇 › 农场」可点回全景、「出货箱」入口）、画布、读屏等价作物列表。
 * [onOpenRoomBoard] 由 PixelOfficeScreen 实现：点群垄作物 / 列表行打开既有经典任务面板（PixelRoomBoardPanel）。
 * [host] 按主机隔离本机收获标记（connection.readHost），为空不读不写。
 */
@Composable
internal fun PixelFarmView(
    scope: ColumnScope,
    atlas: ImageBitmap?,
    manifest: PixelFramesManifest?,
    sceneAtlas: Atlas?,
    layout: PixelFloorLayout?,
    scene: PixelBuiltScene?,
    rooms: Json.Value?,
    bots: Json.Value?,
    entries: List<TeamHome.Entry>,
    host: String?,
    /** 当前时刻（毫秒）：收获视图、自动入箱与出货箱计数都按它推算。 */
    now: Long,
    walkController: PixelWalkController,
    cameraMemory: PixelCameraMemory,
    avatarAppearance: PixelAppearance?,
    onSound: () -> Unit,
    /** 收获音效（既有 PixelSoundKind.HARVEST：静音 / 后台不发声，减少动态效果不播动效）。 */
    onHarvestSound: () -> Unit,
    onBackToTown: () -> Unit,
    /** 私聊菜园任务卡的「打开私聊」：走既有像素 Bot 私聊入口。 */
    onOpenBot: (botId: String) -> Unit,
    onOpenRoomBoard: (floorId: String, roomId: String) -> Unit
) {
    val daylight = rememberPixelDaylight(walkController)
    val reducedMotion = walkController.reducedMotion
    // 作物、顺序与布局都从同一份团队数据派生（core）
    val farm = remember(rooms, bots, now) { buildFarmCrops(rooms, bots, now) }
    val order = remember(scene) { scene?.model?.let { farmBuildingOrder(it) } ?: emptyList() }
    val farmLayout = remember(layout, farm, order) { layout?.let { buildFarmLayout(it, farm, order) } }
    val plots = remember(layout, farm, order) { layout?.let { orderedFarmPlots(it, farm, order) } ?: emptyList() }
    val prefs = PhonePrefsStore.current
    var marks by remember(host) { mutableStateOf(prefs?.loadPixelHarvest(host, now) ?: emptyMap()) }
    val harvestView = remember(farm, marks, now) { farmHarvestView(farm, marks.keys, now) }
    val binCounts = remember(farm, now) { farmBinCounts(farm, now, ZoneId.systemDefault()) }
    val avatarState = remember { FarmAvatarState() }
    DisposableEffect(Unit) {
        onDispose { avatarState.stop() }
    }
    // 走动：每 FARM_STEP_MS 走完一步；界面退到后台时停下
    LaunchedEffect(avatarState.moving, walkController.paused) {
        while (avatarState.moving) {
            if (walkController.paused) {
                avatarState.stop()
                break
            }
            val elapsed = SystemClock.elapsedRealtime() - avatarState.stepStartedAt
            delay(max(0L, FARM_STEP_MS - elapsed))
            avatarState.advanceStep(SystemClock.elapsedRealtime())
        }
    }
    // 点按可走格：沿 core planFarmPath 走；不可走 / 不可达不动；移动中从正走入的格重算路径；减少动态效果点按直达
    val onFarmTap: (Int, Int) -> Unit = tap@{ x, y ->
        val map = farmLayout ?: return@tap
        val target = Cell(x, y)
        if (!farmWalkable(map, target)) return@tap
        val from = avatarState.path.firstOrNull() ?: avatarState.cell
        val route = planFarmPath(map, from, target)
        if (route.isEmpty()) return@tap
        if (reducedMotion) avatarState.placeAt(route.last()) else avatarState.follow(route, SystemClock.elapsedRealtime())
    }
    val onFarmTapRef = rememberUpdatedState(onFarmTap)

    val cropEntries = remember(farmLayout, plots, farm) { farmLayout?.let { farmCropEntries(it, plots, farm) } ?: emptyList() }
    val roomNameOf: (String) -> String = { id -> roomDisplayName(entries, id) }
    var binOpen by remember { mutableStateOf(false) }
    var privateCard by remember { mutableStateOf<FarmCrop?>(null) }
    var cue by remember { mutableStateOf<String?>(null) }
    var cueTick by remember { mutableIntStateOf(0) }
    LaunchedEffect(cueTick) {
        if (cueTick == 0) return@LaunchedEffect
        delay(FARM_CUE_MS)
        cue = null
    }
    // 收获：立即隐藏（core farmHarvestView），taskId → updatedAt 写入按主机隔离的本机存储；不写正文、不上传、不进日志
    val doHarvest: (FarmCrop) -> Unit = { crop ->
        // 标记时间用作物自己的有效更新时间（core farmHarvestView 按它判自动入箱），缺失时 core 已回退到开始时间
        marks = marks + (crop.id to crop.updatedAt)
        prefs?.savePixelHarvest(host, marks)
        onHarvestSound()
        cue = tr("收获！", "Harvested!")
        cueTick += 1
    }
    val openBin: () -> Unit = {
        onSound()
        binOpen = true
    }
    val crumb = remember(I18n.lang) { tr("小镇 › 农场", "Town › Farm") }
    val listTitle = remember(I18n.lang) { tr("农场作物", "Farm crops") }
    val emptyText = remember(I18n.lang) { tr("Bot 接到任务后这里会长出作物", "Crops will grow here once Bots get tasks") }
    val gardenLabel = remember(I18n.lang) { tr("私聊菜园", "Private garden") }

    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically
    ) {
        TextButton(
            onClick = { onSound(); onBackToTown() },
            modifier = Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
        ) {
            Text(crumb, style = MaterialTheme.typography.titleSmall)
        }
        TextButton(
            onClick = openBin,
            modifier = Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
        ) {
            Text(tr("出货箱", "Bin"))
        }
    }

    val resolvedAtlas = atlas
    val resolvedManifest = manifest
    val resolvedSceneAtlas = sceneAtlas
    val resolvedFarmLayout = farmLayout
    if (resolvedAtlas == null || resolvedManifest == null || resolvedSceneAtlas == null || resolvedFarmLayout == null) {
        Text(text = emptyText, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(16.dp))
        return
    }
    val density = LocalDensity.current.density
    val paint = remember(resolvedFarmLayout, plots, farm, harvestView) { PixelFarmPaint(resolvedFarmLayout, plots, farm, harvestView.hidden) }
    val framing = farmFramingPx(resolvedFarmLayout)
    // 画布组件的布局参数只用于取景与点按：给一个与农场同尺寸的合成布局
    val canvasLayout = remember(resolvedFarmLayout.width, resolvedFarmLayout.height) {
        PixelFloorLayout(
            rules = PixelLayoutRules(),
            floorId = "farm",
            width = resolvedFarmLayout.width,
            height = resolvedFarmLayout.height,
            rooms = emptyList(),
            corridorColumns = emptyList(),
            corridorRows = emptyList(),
            openArea = PixelRect(0, 0, 0, 0),
            openSeatCount = 0,
            cells = ByteArray(resolvedFarmLayout.width * resolvedFarmLayout.height)
        )
    }
    val canvasCard = with(scope) { Modifier.fillMaxWidth().weight(1f, fill = true) }
    PixelCard(modifier = canvasCard) {
        Box(modifier = Modifier.fillMaxSize()) {
            PixelCameraCanvas(
                atlas = resolvedAtlas,
                manifest = resolvedManifest,
                sceneAtlas = resolvedSceneAtlas,
                layout = canvasLayout,
                target = PixelFramingRect(framing.x.toDouble(), framing.y.toDouble(), framing.width.toDouble(), framing.height.toDouble()),
                reducedMotion = reducedMotion,
                sprites = { emptyList() },
                modifier = Modifier.fillMaxSize(),
                memory = cameraMemory,
                onTapCell = { x, y -> onFarmTapRef.value(x, y) },
                painter = { _, viewport ->
                    drawPixelFarmScene(
                        scope = this,
                        atlasBitmap = resolvedAtlas,
                        manifest = resolvedManifest,
                        atlas = resolvedSceneAtlas,
                        paint = paint,
                        avatar = farmAvatarSpriteDraw(avatarState, avatarAppearance, resolvedSceneAtlas, viewport, reducedMotion),
                        viewport = viewport,
                        daylight = daylight
                    )
                },
                overlay = { frame, canvasSize ->
                    if (frame != null && canvasSize != IntSize.Zero) {
                        PixelFarmOverlay(
                            frame = frame,
                            canvasSize = canvasSize,
                            density = density,
                            farmLayout = resolvedFarmLayout,
                            plots = plots,
                            farm = farm,
                            harvestView = harvestView,
                            harvested = marks.keys,
                            avatarCell = avatarState.cell,
                            now = now,
                            roomNameOf = roomNameOf,
                            onHarvest = doHarvest,
                            onOpenBin = openBin,
                            // 返工 B1：画布作物点击——群作物打开既有经典任务面板，私聊作物打开只读任务卡
                            onOpenCrop = { entry ->
                                onSound()
                                val roomId = entry.roomId
                                if (roomId != null) onOpenRoomBoard(floorIdOf(layout, roomId), roomId) else privateCard = entry.crop
                            }
                        )
                    }
                }
            )
        }
    }

    // 读屏等价作物列表（下半区）：按垄显示群名与果树形态、私聊菜园分组、空态；每株作物为可聚焦按钮
    Text(
        text = listTitle,
        style = MaterialTheme.typography.titleSmall,
        modifier = Modifier.padding(horizontal = 12.dp, vertical = 4.dp).semantics { heading() }
    )
    val farmEmpty = farm.plots.all { it.crops.isEmpty() && it.tree == null } && farm.garden.isEmpty()
    LazyColumn(
        modifier = Modifier.fillMaxWidth().heightIn(max = 240.dp).padding(horizontal = 8.dp),
        contentPadding = PaddingValues(bottom = 8.dp)
    ) {
        if (farmEmpty) {
            item(key = "empty") { Text(text = emptyText, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(8.dp)) }
        }
        for (plot in plots) {
            item(key = "plot-${plot.roomId}") {
                val roomName = roomNameOf(plot.roomId)
                val open = {
                    onSound()
                    onOpenRoomBoard(floorIdOf(layout, plot.roomId), plot.roomId)
                }
                Column(modifier = Modifier.fillMaxWidth()) {
                    Text(
                        text = tr("${roomName}的田垄", "$roomName plot"),
                        style = MaterialTheme.typography.labelLarge,
                        modifier = Modifier.padding(horizontal = 4.dp, vertical = 2.dp).semantics { heading() }
                    )
                    plot.tree?.let { tree ->
                        FarmTreeRow(roomName = roomName, tree = tree, onOpen = open)
                    }
                    for (crop in plot.crops) {
                        FarmCropRow(
                            crop = crop,
                            goal = taskGoalOf(rooms, bots, crop.id),
                            roomName = roomName,
                            garden = false,
                            harvestable = crop.id in harvestView.harvestable,
                            onOpen = open,
                            onHarvest = { doHarvest(crop) }
                        )
                    }
                }
            }
        }
        if (farm.garden.isNotEmpty()) {
            item(key = "garden") {
                Column(modifier = Modifier.fillMaxWidth()) {
                    Text(
                        text = gardenLabel,
                        style = MaterialTheme.typography.labelLarge,
                        modifier = Modifier.padding(horizontal = 4.dp, vertical = 2.dp).semantics { heading() }
                    )
                    for (crop in farm.garden) {
                        FarmCropRow(
                            crop = crop,
                            goal = taskGoalOf(rooms, bots, crop.id),
                            roomName = gardenLabel,
                            garden = true,
                            harvestable = crop.id in harvestView.harvestable,
                            onOpen = {
                                onSound()
                                privateCard = crop
                            },
                            onHarvest = { doHarvest(crop) }
                        )
                    }
                }
            }
        }
    }
    cue?.let { text ->
        Text(
            text = text,
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 2.dp).semantics { liveRegion = LiveRegionMode.Polite }
        )
    }
    if (binOpen) PixelFarmBinDialog(bin = binCounts, onClose = { binOpen = false })
    privateCard?.let { crop ->
        PixelFarmPrivateTaskCard(
            task = privateTaskOf(bots, entries, crop.id),
            onClose = { privateCard = null },
            onOpenChat = { botId -> onOpenBot(botId) }
        )
    }
}

/** 列表里的一株作物：可聚焦按钮（可读名称含群名 / 菜园、形态与状态、任务目标）；可收获时带「可收获」标记与「收获」按钮。 */
@Composable
private fun FarmCropRow(
    crop: FarmCrop,
    goal: String?,
    roomName: String,
    garden: Boolean,
    harvestable: Boolean,
    onOpen: () -> Unit,
    onHarvest: () -> Unit
) {
    val form = cropFormLabel(crop.labelKey)
    val status = taskStatusName(crop.status)
    val aria = remember(crop.id, form, status, goal, roomName, I18n.lang) {
        if (garden) tr("${roomName}的${form}作物：${goal ?: status}", "$roomName $form crop: ${goal ?: status}")
        else tr("${roomName}的${form}作物：${goal ?: status}", "$roomName $form crop: ${goal ?: status}")
    }
    val openLabel = if (garden) tr("打开私聊任务卡", "Open private task card") else tr("打开任务面板", "Open task board")
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 48.dp)
            .clickable(onClickLabel = openLabel) { onOpen() }
            .semantics { contentDescription = aria }
            .padding(horizontal = 4.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(text = "$form · $status", style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (goal != null) Text(text = goal, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        if (harvestable) {
            Text(text = tr("可收获", "Harvestable"), style = MaterialTheme.typography.labelSmall)
            TextButton(
                onClick = onHarvest,
                modifier = Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp).semantics { contentDescription = tr("收获 $roomName", "Harvest $roomName") }
            ) {
                Text(tr("收获", "Harvest"))
            }
        }
    }
}

/** 列表里垄末的一棵果树：可读名称含群名与形态；点开任务面板。 */
@Composable
private fun FarmTreeRow(roomName: String, tree: FarmTree, onOpen: () -> Unit) {
    val treeLabel = cropFormLabel(tree.labelKey)
    val aria = remember(tree.labelKey, roomName, I18n.lang) { tr("${roomName}的果树（${treeLabel}）", "$roomName fruit tree ($treeLabel)") }
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 48.dp)
            .clickable(onClickLabel = tr("打开任务面板", "Open task board")) { onOpen() }
            .semantics { contentDescription = aria }
            .padding(horizontal = 4.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(text = "$treeLabel · ${if (tree.complete) tr("已完成", "Done") else tr("进行中", "Active")}", style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

/** 画布叠层里的一块透明热区：空间排序键（行、列）、画布 CSS 像素矩形、可读名称、动作与点击。 */
private class FarmZone(
    val row: Int,
    val column: Int,
    val rect: PixelCssRect,
    val label: String,
    val action: String,
    val onClick: () -> Unit
)

/**
 * 画布叠层：相邻提示（化身上下左右相邻的可收获作物 / 出货箱，只显示不接收指针，排在热区之下）、出货箱热区、
 * 可收获作物的收获子热区（作物格右下角，扩展到 ≥ 48dp）；热区与小镇全景同一裁剪与空间排序。
 */
@Composable
private fun PixelFarmOverlay(
    frame: PixelCameraFrame,
    canvasSize: IntSize,
    density: Float,
    farmLayout: FarmLayout,
    plots: List<FarmPlot>,
    farm: FarmCrops,
    harvestView: FarmHarvestView,
    harvested: Set<String>,
    avatarCell: Cell,
    now: Long,
    roomNameOf: (String) -> String,
    onHarvest: (FarmCrop) -> Unit,
    onOpenBin: () -> Unit,
    /** 点画布上的作物（返工 B1）：群作物开经典任务面板，私聊作物开只读任务卡。 */
    onOpenCrop: (FarmCropEntry) -> Unit
) {
    val view = PixelView(cssW = canvasSize.width / density.toDouble(), cssH = canvasSize.height / density.toDouble(), dpr = density.toDouble())
    val k = frame.scale / view.dpr
    fun worldRect(cell: Cell, widthCells: Double = 1.0, heightCells: Double = 1.0) = PixelCssRect(
        x = (cell.x * PIXEL_CAMERA_CELL_PX - frame.x) * k,
        y = (cell.y * PIXEL_CAMERA_CELL_PX - frame.y) * k,
        width = PIXEL_CAMERA_CELL_PX * widthCells * k,
        height = PIXEL_CAMERA_CELL_PX * heightCells * k
    )
    val promptText = remember(farmLayout, plots, farm, harvested, avatarCell, now, I18n.lang) {
        when (farmAdjacentInteractables(farmLayout, plots, farm, harvested, now, avatarCell).firstOrNull()) {
            is FarmInteractable.Harvest -> tr("收获", "Harvest")
            is FarmInteractable.Bin -> tr("看出货箱", "Open bin")
            null -> null
        }
    }
    val entries = remember(farmLayout, plots, farm) { farmCropEntries(farmLayout, plots, farm) }
        val harvestAction = remember(I18n.lang) { tr("收获", "Harvest") }
        val binAction = remember(I18n.lang) { tr("看出货箱", "Open bin") }
        val binLabel = remember(I18n.lang) { tr("出货箱", "Shipping bin") }
        val gardenLabel = remember(I18n.lang) { tr("私聊菜园", "Private garden") }
        val openBoardAction = remember(I18n.lang) { tr("打开任务面板", "Open task board") }
        val openCardAction = remember(I18n.lang) { tr("打开私聊任务卡", "Open private task card") }
        Box(modifier = Modifier.fillMaxSize()) {
        promptText?.let { text ->
            val head = worldRect(Cell(avatarCell.x, avatarCell.y - 1))
            Text(
                text = text,
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurface,
                modifier = Modifier
                    .placeAnchor((head.x + head.width / 2).toFloat(), head.y.toFloat(), anchorX = 0.5f, anchorY = 1f)
                    .pixelPanel()
                    .clearAndSetSemantics { }
            )
        }
        val zones = ArrayList<FarmZone>()
        // 作物点击热区（返工 B1）：每株未隐藏的作物一格，群作物开经典任务面板、私聊作物开任务卡；排在收获子热区之前（下层），
        // 可收获作物右下角的收获子热区叠在其上优先触发收获
        for (entry in entries) {
            if (entry.crop.id in harvestView.hidden) continue
            val roomId = entry.roomId
            val roomName = if (roomId != null) roomNameOf(roomId) else gardenLabel
            val form = cropFormLabel(entry.crop.labelKey)
            val label = remember(entry.crop.id, roomName, I18n.lang) {
                tr("${roomName}的${form}作物", "$roomName $form crop")
            }
            zones.add(FarmZone(entry.cell.y, entry.cell.x, worldRect(entry.cell), label, if (roomId != null) openBoardAction else openCardAction) { onOpenCrop(entry) })
        }
        zones.add(FarmZone(farmLayout.bin.y, farmLayout.bin.x, worldRect(farmLayout.bin), binLabel, binAction, onOpenBin))
        for (entry in entries) {
            if (entry.crop.id !in harvestView.harvestable) continue
            val cell = entry.cell
            // 收获子热区：作物格右下角四分之一格，随后扩展到 ≥ 48dp
            val sub = PixelCssRect(
                x = (cell.x * PIXEL_CAMERA_CELL_PX + PIXEL_CAMERA_CELL_PX / 2 - frame.x) * k,
                y = (cell.y * PIXEL_CAMERA_CELL_PX + PIXEL_CAMERA_CELL_PX / 2 - frame.y) * k,
                width = PIXEL_CAMERA_CELL_PX / 2 * k,
                height = PIXEL_CAMERA_CELL_PX / 2 * k
            )
            val roomName = entry.roomId?.let(roomNameOf) ?: tr("私聊菜园", "Private garden")
            val label = remember(entry.crop.id, roomName, I18n.lang) { tr("收获 $roomName 的${speciesLabel(entry.crop.species)}", "Harvest ${speciesLabel(entry.crop.species)} for $roomName") }
            zones.add(FarmZone(cell.y, cell.x, sub, label, harvestAction) { onHarvest(entry.crop) })
        }
        for (zone in zones.sortedWith(compareBy({ it.row }, { it.column }))) {
            val rect = zone.rect
            val x0 = max(0.0, rect.x)
            val y0 = max(0.0, rect.y)
            val x1 = min(view.cssW, rect.x + rect.width)
            val y1 = min(view.cssH, rect.y + rect.height)
            if (x1 - x0 < 1 || y1 - y0 < 1) continue
            val hit = PixelHitTargets.expandToTouch(PixelCssRect(x = x0, y = y0, width = x1 - x0, height = y1 - y0), PIXEL_HOT_ZONE_MIN_DP.toDouble(), view)
            Box(
                modifier = Modifier
                    .offset { IntOffset(hit.x.dp.roundToPx(), hit.y.dp.roundToPx()) }
                    .size(hit.width.dp, hit.height.dp)
                    .clickable(onClickLabel = zone.action) { zone.onClick() }
                    .semantics { contentDescription = zone.label }
            )
        }
    }
}

/**
 * 出货箱面板（role=dialog）：按 core farmBinCounts 列今天 / 昨天按固定种类顺序的入箱计数与空态；
 * 不显示金额 / 货币 / 产出，农场其它地方也不显示计数 / 百分比 / 产出。
 */
@Composable
internal fun PixelFarmBinDialog(bin: FarmBinCounts, onClose: () -> Unit) {
    val title = remember(I18n.lang) { tr("出货箱", "Shipping bin") }
    val rows = remember(bin, I18n.lang) {
        listOf(
            tr("今天", "Today") to bin.today.map { speciesLabel(it.species) + " × " + it.count },
            tr("昨天", "Yesterday") to bin.yesterday.map { speciesLabel(it.species) + " × " + it.count }
        )
    }
    val empty = remember(I18n.lang) { tr("还没有入箱的作物", "Nothing in the bin yet") }
    val closeLabel = remember(I18n.lang) { tr("关闭出货箱", "Close bin") }
    Dialog(onDismissRequest = onClose, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(16.dp)
                .pixelPanel()
                .semantics {
                    dialog()
                    paneTitle = title
                }
        ) {
            Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(text = title, style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.onSurface, modifier = Modifier.weight(1f).padding(start = 8.dp, top = 6.dp, bottom = 6.dp))
                TextButton(
                    onClick = onClose,
                    modifier = Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp).semantics { contentDescription = closeLabel }
                ) {
                    Text(tr("关闭", "Close"))
                }
            }
            if (bin.today.isEmpty() && bin.yesterday.isEmpty()) {
                Text(text = empty, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp))
            }
            for ((day, lines) in rows) {
                if (lines.isEmpty()) continue
                Text(text = day, style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurface, modifier = Modifier.padding(horizontal = 12.dp, vertical = 4.dp).semantics { heading() })
                for (line in lines) {
                    Text(text = line, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurface, modifier = Modifier.padding(horizontal = 12.dp, vertical = 2.dp))
                }
            }
        }
    }
}

/**
 * 私聊任务卡（role=dialog，只读）：任务标题、归一化状态、有效的开始 / 创建 / 更新时间（缺失给「时间未知」）、所属 Bot 可读名、
 * 「打开私聊」按钮；不显示 summary / error / result，不调用写端点。
 */
@Composable
internal fun PixelFarmPrivateTaskCard(
    task: FarmPrivateTask?,
    onClose: () -> Unit,
    onOpenChat: (botId: String) -> Unit
) {
    val title = remember(I18n.lang) { tr("私聊任务", "Private task") }
    val untitled = remember(I18n.lang) { tr("未命名任务", "Untitled task") }
    val unknownBot = remember(I18n.lang) { tr("某个 Bot", "A Bot") }
    val closeLabel = remember(I18n.lang) { tr("关闭任务卡", "Close task card") }
    Dialog(onDismissRequest = onClose, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(16.dp)
                .pixelPanel()
                .semantics {
                    dialog()
                    paneTitle = title
                }
        ) {
            Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(text = title, style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.onSurface, modifier = Modifier.weight(1f).padding(start = 8.dp, top = 6.dp, bottom = 6.dp))
                TextButton(onClick = onClose, modifier = Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp).semantics { contentDescription = closeLabel }) {
                    Text(tr("关闭", "Close"))
                }
            }
            Text(
                text = task?.title ?: untitled,
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurface,
                modifier = Modifier.padding(horizontal = 12.dp, vertical = 4.dp)
            )
            val lines = listOf(
                tr("状态", "Status") to taskStatusName(task?.status),
                tr("开始时间", "Started") to formatTime(task?.startedAt ?: task?.createdAt),
                tr("更新时间", "Updated") to formatTime(task?.updatedAt),
                tr("所属 Bot", "Bot") to (task?.botName ?: unknownBot)
            )
            for ((label, value) in lines) {
                Text(
                    text = tr("${label}：$value", "$label: $value"),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 2.dp)
                )
            }
            val botId = task?.botId?.takeIf { it.isNotBlank() }
            TextButton(
                onClick = { botId?.let(onOpenChat) },
                enabled = botId != null,
                modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp).defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
            ) {
                Text(tr("打开私聊", "Open chat"))
            }
        }
    }
}
