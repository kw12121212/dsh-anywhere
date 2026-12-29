package work.keepwriting.dshanywhere

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.Badge
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.State
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.unit.IntSize
import kotlin.math.floor
import work.keepwriting.core.PIXEL_CAMERA_CELL_PX
import work.keepwriting.core.PixelCamera
import work.keepwriting.core.PixelCameraFrame
import work.keepwriting.core.PixelFramingRect
import work.keepwriting.core.PixelViewport
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.widthIn
import androidx.compose.runtime.SideEffect
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.unit.IntOffset
import kotlin.math.roundToInt
import work.keepwriting.core.PixelBubbleInput
import work.keepwriting.core.PixelBubbleKind
import work.keepwriting.core.PixelBubblePlacement
import work.keepwriting.core.PixelBubbleTexts
import work.keepwriting.core.PixelBubbles
import work.keepwriting.core.PixelHitAction
import work.keepwriting.core.PixelHitActionType
import work.keepwriting.core.PixelHitInput
import work.keepwriting.core.PixelHitTargets
import work.keepwriting.core.PixelRoomBox
import work.keepwriting.core.PixelSoundKind
import work.keepwriting.core.PixelSprite
import work.keepwriting.core.PixelView
import work.keepwriting.core.PixelViewLevel
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import kotlinx.coroutines.delay
import work.keepwriting.core.PixelChatPolicy
import work.keepwriting.core.Atlas
import work.keepwriting.core.PixelFloorLayout
import work.keepwriting.core.PixelBuiltScene
import work.keepwriting.core.PixelFramesManifest
import work.keepwriting.core.PixelNavLevel
import work.keepwriting.core.PixelNavReducer
import work.keepwriting.core.PixelRoomLayoutMode
import work.keepwriting.core.PixelStatusLabels
import work.keepwriting.core.SceneRoom
import work.keepwriting.core.buildScene
import work.keepwriting.core.layoutTown
import work.keepwriting.core.parseSceneSpec
import work.keepwriting.core.readLayoutRules
import work.keepwriting.core.TeamHome
import work.keepwriting.core.TownBlocks
import work.keepwriting.core.buildTownBlocks
import work.keepwriting.core.workingRoomIds
import work.keepwriting.core.blockFraming
import work.keepwriting.core.plazaFraming
import work.keepwriting.core.townFraming
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.tween
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.runtime.mutableIntStateOf
import work.keepwriting.core.PendingDock
import work.keepwriting.core.Json
import work.keepwriting.core.FriendshipState
import work.keepwriting.core.TownProject
import work.keepwriting.core.Usage
import work.keepwriting.core.DsbotApi
import work.keepwriting.core.computeTownLedger
import work.keepwriting.core.friendshipHearts
import work.keepwriting.core.friendshipOf
import work.keepwriting.core.ledgerValue
import work.keepwriting.core.newlyUnlockedProjects
import work.keepwriting.core.parseTownProjects
import work.keepwriting.core.resolveProjectTiles
import work.keepwriting.core.roomFriendshipDecorations
import work.keepwriting.core.roomTaskList
import java.time.ZoneId
import work.keepwriting.core.DailyNewsPending
import work.keepwriting.core.dailyNewsDayKey
import work.keepwriting.core.isDailyNewsUnread
import androidx.compose.runtime.rememberUpdatedState
import work.keepwriting.core.InworldInput
import work.keepwriting.core.InworldPanel
import work.keepwriting.core.computeInworldPanels
import work.keepwriting.core.decodeInworldInfo
import work.keepwriting.core.toInworldDrawLayer
import android.os.SystemClock
import work.keepwriting.core.AvatarStep
import work.keepwriting.core.AvatarDrawState
import work.keepwriting.core.AvatarInteractable
import work.keepwriting.core.AvatarView
import work.keepwriting.core.AvatarViewLevel
import work.keepwriting.core.findAdjacentInteractable
import work.keepwriting.core.villagerInteractables
import work.keepwriting.core.Cell
import work.keepwriting.core.PixelAppearance
import work.keepwriting.core.avatarAppearance
import work.keepwriting.core.avatarFollowFrame
import work.keepwriting.core.avatarRoomOfCell
import work.keepwriting.core.planClickMove
import work.keepwriting.core.readPathfindingRules
import work.keepwriting.core.SecretsSettings
import work.keepwriting.core.TeamInbox

import work.keepwriting.dshanywhere.ui.theme.AppColors
import work.keepwriting.dshanywhere.ui.theme.PixelHudCanvasBackground
import work.keepwriting.dshanywhere.ui.theme.PixelHudCanvasOverlay
import work.keepwriting.dshanywhere.ui.theme.PixelHudIdleDot
import work.keepwriting.dshanywhere.ui.theme.PixelHudPendingDot
import work.keepwriting.dshanywhere.ui.theme.PixelHudWorkingDot

/**
 * Android 像素办公室场景主界面（android-pixel-app-scene）：
 * - 两级导航（android-pixel-building）：Overview（小镇全景）→ Room（建筑内部）；没有楼层视图层级
 * - 每级带面包屑与返回入口，BackHandler 逐级返回后回经典界面
 * - 读屏等价入口：小镇全景提供街区与建筑列表，建筑内部提供成员列表
 * - 复用 NativeShellConnection（绝不重连），集成搜索、待处理汇总、未读角标、应用内提醒与设置入口
 */
@Composable
fun PixelOfficeScreen(
    connection: NativeShellConnection,
    snackbarHostState: androidx.compose.material3.SnackbarHostState,
    onOpenSettings: () -> Unit,
    onExitPixel: () -> Unit,
    onOpenConnectionDetails: () -> Unit,
) {
    // 【适配理由：android-pixel-scene-alive t3 像素字体与外壳皮肤——入口套 PixelHudTheme，只有像素界面换成像素皮肤；内容原样移入 PixelOfficeContent】
    PixelHudTheme {
        PixelOfficeContent(
            connection = connection,
            snackbarHostState = snackbarHostState,
            onOpenSettings = onOpenSettings,
            onExitPixel = onExitPixel,
            onOpenConnectionDetails = onOpenConnectionDetails
        )
    }
}

@Composable
private fun PixelOfficeContent(
    connection: NativeShellConnection,
    snackbarHostState: androidx.compose.material3.SnackbarHostState,
    onOpenSettings: () -> Unit,
    onExitPixel: () -> Unit,
    onOpenConnectionDetails: () -> Unit,
) {
    val context = LocalContext.current
    val lifecycleOwner = androidx.compose.ui.platform.LocalLifecycleOwner.current
    val assetsBundle = remember(context) {
        runCatching { PixelAssetsLoader.load(context.assets) }.getOrNull()
    }
    val atlasBitmap = remember(assetsBundle) {
        assetsBundle?.let { runCatching { PixelBitmapRenderer.buildAtlasBitmap(it) }.getOrNull() }
    }
    // 场景规格：读不出来就没有像素场景（界面照常，只是不画小镇）
    val sceneSpec = remember(assetsBundle) {
        assetsBundle?.let { runCatching { parseSceneSpec(it.sceneSpecJson) }.getOrNull() }
    }
    val atlas = assetsBundle?.atlas
    val walkController = remember { PixelWalkController() }
    // 场景的粘性状态：buildScene 的上一场景输入与上一拍场景（格间插值的起点）
    val sceneHolder = remember { PixelSceneHolder() }

    var navLevel by remember { mutableStateOf<PixelNavLevel>(PixelNavLevel.Overview) }
    var activePixelBotId by remember { mutableStateOf<String?>(null) }
    var showWriteDock by remember { mutableStateOf(false) }
    // 农场视图（android-pixel-farm-growth t4）：内部视图态承载，不扩 PixelNavLevel；从全景路牌 / 「农场」入口进入，返回先关农场
    var farmOpen by remember { mutableStateOf(false) }
    // 农场点群作物请求进房看板（返工 B1）：进房间后由 PixelRoomView 打开目标房间的对象浮层（白板·看板），打开后清空请求
    var pendingRoomBoard by remember { mutableStateOf<String?>(null) }
    var searchOpen by remember { mutableStateOf(false) }
    val soundMuted = PhonePrefsStore.current?.pixelSoundMuted == true
    val haptics = LocalHapticFeedback.current
    // 九类音效接线：静音沿用 PhonePrefsStore.pixelSoundMuted；界面退到后台（走动时钟已停）时不发声；触屏不接 HOVER，HARVEST 预留给农场变更
    val soundForeground = !walkController.paused
    SideEffect {
        walkController.soundMuted = soundMuted
        walkController.soundForeground = soundForeground
        walkController.haptics = haptics
    }
    fun playSound(kind: PixelSoundKind) {
        PixelSoundPlayer.play(kind, soundMuted, haptics, foreground = soundForeground)
    }
    val isOffline = connection.team == null || connection.chatController.offlineHint != null

    DisposableEffect(lifecycleOwner) {
        walkController.refreshReducedMotion(context)
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_RESUME -> {
                    walkController.paused = false
                    walkController.refreshReducedMotion(context)
                    // 常驻动画时钟：ON_RESUME 启动，每 PIXEL_BEAT_MS 一拍（减少动态效果时不启动）
                    walkController.resume()
                }
                Lifecycle.Event.ON_PAUSE, Lifecycle.Event.ON_STOP -> {
                    walkController.paused = true
                    walkController.pause()
                }
                else -> {}
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose {
            lifecycleOwner.lifecycle.removeObserver(observer)
            walkController.dispose()
        }
    }

    val team = connection.team
    val allEntries = remember(team) {
        team?.sections?.flatMap { it.entries } ?: emptyList()
    }
    // 全部 Bot 条目：小镇搜索按名字匹配，房间视图的小人标签与气泡也按它建表
    val botEntries = remember(allEntries) { allEntries.filter { it.kind == TeamHome.Entry.Kind.BOT } }

    // 场景（对齐 Electron PixelShell）：state 取 NativeShell 的 state 快照原始 JSON（live 键已并入顶层，缺字段按缺失处理），
    // 不新增 DS-Bot 端点；以 sceneTick 为键重建，上一场景取最近一次建出的场景（同 tick 的数据推送不产生位移）
    val sceneTick = walkController.sceneTick
    val rawState = connection.stateSnapshot?.raw
    val scene: PixelBuiltScene? = remember(atlas, sceneSpec, rawState, sceneTick) {
        val spec = sceneSpec
        val coreAtlas = atlas
        if (spec == null || coreAtlas == null) {
            null
        } else {
            // 应用内只有合并全量对象，live 传 null；上一场景取最近一次建出的场景。
            // 规格里出现实现不支持的取值时按「没有像素场景」处理（经典界面照常），不让界面崩溃
            runCatching { buildScene(spec, coreAtlas, rawState, null, sceneHolder.previous(), sceneTick) }
                .getOrNull()
                ?.also { sceneHolder.record(sceneTick, it) }
        }
    }
    LaunchedEffect(scene) {
        // 小人由核心场景驱动；节拍推进交给 PixelWalkController 自己的常驻时钟
        if (scene != null && atlas != null) walkController.syncScene(scene, sceneHolder.prevTick, atlas)
    }
    // 未分组（Main Bot 与没有分组的条目）在 TeamHome 里 Section.id 为 null，在场景里就是开放工位区：
    // 楼层键一律映射到 openFloorId，才能在 scene.layouts（键为 state.sections[].id 与 openFloorId）里取到小镇地图
    val openFloorId = scene?.model?.openFloorId ?: "open-floor"

    // 小镇是一张地图：每个楼层键各贴一份只差 floorId 标签的副本（town-single-map-layout），小镇全景取任意一份
    val townLayout = scene?.layouts?.values?.firstOrNull()
    // 建筑内部用所在楼层的那一份，取不到时回退到开放工位区
    val activeFloorLayout = when (val lv = navLevel) {
        is PixelNavLevel.Room -> scene?.layouts?.get(lv.floorId) ?: scene?.layouts?.get(openFloorId)
        else -> townLayout
    }
    // 小镇全景的画布、招牌、亮窗与「!」、街区与建筑列表的唯一视图模型（buildTownBlocks）：
    // 等待处理沿用条目的 pendingKinds 判定，有人工作由场景派生（workingRoomIds）
    val townBlocks: TownBlocks? = remember(scene, allEntries) {
        scene?.let { built ->
            buildTownBlocks(
                built,
                allEntries
                    .filter { it.kind == TeamHome.Entry.Kind.ROOM && it.pendingKinds.isNotEmpty() }
                    .mapTo(HashSet()) { it.id },
                workingRoomIds(built)
            )
        }
    }

    // 玩家化身（android-pixel-avatar t3）：首次收到团队数据（有 state 快照）后才拿布局恢复本机位置，之前不读不写；
    // 位置只存本机（PhonePrefsStore，按 connection.readHost 隔离），不写 DS-Bot、不上传、不进日志
    val avatarLayout = if (rawState != null) townLayout else null
    val avatarPathRules = remember(sceneSpec) {
        sceneSpec?.let { spec -> runCatching { readPathfindingRules(spec) }.getOrNull() }
    }
    // 主动进入房间的统一入口（实现评审返工 N1）：私聊对话框开着时进房（化身走门格进楼、收件箱 / 搜索的房间目标、
    // 农场看板、小镇建筑），叠在场景上的私聊会把房间自己的群聊对话框压住；所以进房的同时先关掉私聊。
    // 全文件切到房间只走这里；回到室外的分支不在此列（那是离开房间）
    val openPixelRoom: (String, String) -> Unit = { floorId, roomId ->
        activePixelBotId = null
        navLevel = PixelNavLevel.Room(floorId, roomId)
    }
    // 所在建筑变化（恢复、重校验、走门格进出建筑）后同步导航层级：进了建筑进建筑内部（保持本机记住的对话框收起状态，与点建筑热区一致），回到室外回小镇全景
    val syncNavWithAvatar: (String?) -> Unit = { roomId ->
        val level = navLevel
        if (roomId == null) {
            if (level is PixelNavLevel.Room) navLevel = PixelNavLevel.Overview
        } else if (level !is PixelNavLevel.Room || level.roomId != roomId) {
            openPixelRoom(scene?.model?.roomById?.get(roomId)?.floorId ?: openFloorId, roomId)
        }
    }
    val avatar = rememberPixelAvatar(
        layout = avatarLayout,
        host = connection.readHost,
        paused = walkController.paused,
        onRoomChanged = syncNavWithAvatar
    )
    val avatarAppearance = remember(atlas, avatar.seed) {
        atlas?.let { coreAtlas -> runCatching { avatarAppearance(coreAtlas, avatar.seed) }.getOrNull() }
    }
    // 输入门控：全景需化身在室外，建筑内部需化身在当前房间，否则忽略点按（拖拽平移 / 双指缩放照常）
    val avatarInputAllowed = when (val level = navLevel) {
        is PixelNavLevel.Room -> avatar.roomId == level.roomId
        else -> avatar.roomId == null
    }
    // 点按可走格：core planClickMove 寻路（不可走 / 不可达不动；移动中重点从末步目标重新求路、正在走的一步保留）；
    // 减少动态效果时直达目标格、不播走路动画，并立即存盘
    val moveAvatar: (Int, Int) -> Unit = move@{ x, y ->
        val town = avatarLayout
        val rules = avatarPathRules
        if (town == null || rules == null || !avatarInputAllowed) return@move
        val path = planClickMove(rules, town, avatar.runtime, Cell(x, y)) ?: return@move
        if (walkController.reducedMotion) {
            val roomId = avatarRoomOfCell(town, Cell(x, y))
            avatar.placeAt(Cell(x, y), roomId)
            PhonePrefsStore.current?.savePixelAvatar(connection.readHost, avatar.saved())
            syncNavWithAvatar(roomId)
        } else {
            avatar.follow(path, SystemClock.elapsedRealtime())
        }
    }
    val avatarFollow = remember(avatar) {
        PixelCameraFollow(step = { avatar.runtime.path.firstOrNull() }, progress = { avatar.stepProgress() })
    }

    // 像素页只读宿主判定（android-pixel-avatar t5）：接入既有 SecretsSettings.readOnlyReason(rawState)，不再写死；
    // 写入口由既有只读逻辑（PixelWritePolicy.isWriteActionAllowed）禁用，公告栏与日历在只读宿主下仍可查看
    val readOnlyReason = remember(rawState) { SecretsSettings.readOnlyReason(rawState) }
    val readOnlyHost = readOnlyReason != null
    // 公告栏纸条的站内目标（android-pixel-avatar t5）：Chat 进像素内对应 Bot 私聊 / 房间聊天（房间对话框展开，那里有既有的停靠区作答卡）；
    // 设置 / 详情类退出像素模式并调用既有 connection.openX 打开经典页（与经典收件箱 ShellRouter 的映射一致），不新增路由
    // 打开像素内 Bot 私聊的统一入口（fix-android-pixel-private-chat-collapse）：先清除该 Bot 的私聊对话框收起记录
    // （主动打开总是展开），再置为当前私聊；收件箱 / 搜索结果、私聊内、农场、小镇、房间五处入口都走这里
    val openPixelBot: (String) -> Unit = { botId ->
        PhonePrefsStore.current?.setPixelBotDialogCollapsed(botId, false)
        activePixelBotId = botId
    }
    val openInboxTarget: (TeamInbox.Target) -> Unit = { target ->
        val chatId = (target as? TeamInbox.Target.Chat)?.targetId
        val roomEntry = allEntries.firstOrNull { it.id == chatId && it.kind == TeamHome.Entry.Kind.ROOM }
        when (target) {
            is TeamInbox.Target.Chat -> if (roomEntry != null) {
                PhonePrefsStore.current?.setPixelRoomDialogCollapsed(target.targetId, false)
                openPixelRoom(roomEntry.sectionId ?: openFloorId, target.targetId)
            } else {
                openPixelBot(target.targetId)
            }
            is TeamInbox.Target.BotTask -> {
                onExitPixel()
                connection.openBotTaskDetail(target.botId, target.taskId)
            }
            is TeamInbox.Target.BotBrowser -> {
                onExitPixel()
                connection.openBotBrowser(target.botId)
            }
            is TeamInbox.Target.BotDetails -> {
                onExitPixel()
                connection.openDetails(target.botId)
            }
            is TeamInbox.Target.Connector -> {
                onExitPixel()
                connection.openConnector(target.connectorId)
            }
            TeamInbox.Target.Mailbox -> {
                onExitPixel()
                connection.openMailbox()
            }
            TeamInbox.Target.Secrets -> {
                onExitPixel()
                connection.openSecrets()
            }
            TeamInbox.Target.ComputerSettings -> {
                onExitPixel()
                connection.openComputerSettings()
            }
        }
    }

    // 小镇账本与成长（android-pixel-farm-growth t5）：在线且主机键有效时按团队任务变化重算；换主机或恢复在线时只读一次 usage
    // （既有 ManageApi read，按主机丢弃旧应答，失败 / 畸形按 usage=null 降级）；core computeTownLedger 合并缓存并写回本机；
    // 离线或主机不符 totalCompleted=0、好感度为空（不串账）。只存 id / 计数 / 日期，不写正文、不上传、不进日志。
    val hostKey = connection.readHost
    val ledgerOnline = !isOffline && !hostKey.isNullOrEmpty()
    val prefs = PhonePrefsStore.current
    val projectsTable: List<TownProject> = remember(assetsBundle?.townProjectsJson) {
        // 项目表随像素资产进 APK；缺失 / 畸形按空表降级，不阻断其余资产
        parseTownProjects(assetsBundle?.townProjectsJson?.let { runCatching { Json.parse(it) }.getOrNull() })
    }
    var usageRaw by remember(hostKey) { mutableStateOf<Json.Value?>(null) }
    var usageHost by remember { mutableStateOf<String?>(null) }
    // 回调返回时主机可能已切换：按最新主机丢弃旧应答（返工 B2b）
    val latestHost by rememberUpdatedState(hostKey)
    LaunchedEffect(hostKey, ledgerOnline) {
        if (!ledgerOnline) return@LaunchedEffect
        val host = hostKey ?: return@LaunchedEffect
        runCatching {
            connection.manageApi.read("usage", Usage.Requests.view(ZoneId.systemDefault())) { result ->
                // 只接受成功应答；失败 / 畸形按 usage=null 降级（core computeTownLedger 走「无 usage」口径）
                if (latestHost != host) return@read
                usageHost = host
                usageRaw = (result as? DsbotApi.Result.Ok)?.value
            }
        }
    }
    val roomsJson = rawState?.members?.get("rooms")
    val ledgerOutput = remember(roomsJson, usageRaw, usageHost, hostKey, ledgerOnline) {
        if (!ledgerOnline) null
        else computeTownLedger(roomTaskList(roomsJson), if (usageHost == hostKey) usageRaw else null, prefs?.loadTownLedger(hostKey), ZoneId.systemDefault())
    }
    SideEffect {
        val host = hostKey
        if (ledgerOutput != null && !host.isNullOrEmpty()) prefs?.saveTownLedger(host, ledgerOutput.cache)
    }
    val totalCompleted = if (ledgerOnline) ledgerOutput?.ledger?.totalCompleted ?: 0 else 0
    val ledgerJson = remember(ledgerOutput, ledgerOnline) { if (ledgerOnline) ledgerOutput?.let { ledgerValue(it.ledger) } else null }
    val hearts: Map<String, Int>? = remember(ledgerJson) { ledgerJson?.let { friendshipHearts(it) } }
    val friendshipOfBot: (String) -> FriendshipState? = { botId -> ledgerJson?.let { friendshipOf(it, botId) } }
    // 已庆祝项目按主机存本机；首次解锁在小镇全景播一次烟花（减少动态效果 / 非全景不播但仍记为已庆祝）
    var projectsOpen by remember { mutableStateOf(false) }
    var celebrated by remember(hostKey) { mutableStateOf(prefs?.loadTownCelebrated(hostKey) ?: emptyList()) }
    var fireworksAnchors by remember { mutableStateOf<List<Cell>>(emptyList()) }
    val newlyUnlocked = remember(projectsTable, totalCompleted, celebrated, ledgerOnline) {
        if (ledgerOnline) newlyUnlockedProjects(projectsTable, totalCompleted, celebrated) else emptyList()
    }
    LaunchedEffect(newlyUnlocked, navLevel) {
        if (newlyUnlocked.isEmpty()) return@LaunchedEffect
        val ids = celebrated + newlyUnlocked.map { it.id }
        celebrated = ids
        if (!hostKey.isNullOrEmpty()) prefs?.saveTownCelebrated(hostKey, ids)
        if (navLevel == PixelNavLevel.Overview && !farmOpen && !walkController.reducedMotion) {
            fireworksAnchors = newlyUnlocked.mapNotNull { project ->
                activeFloorLayout?.let { layout -> resolveProjectTiles(listOf(project), layout, totalCompleted).firstOrNull() }?.let { Cell(it.x, it.y) }
            }
        }
    }

    // 小镇日报（android-pixel-farm-growth t6）：已读日期按主机存本机（只存 {version, day}）；本地日界按当前时刻与系统时区；
    // 未读变化经瓦片参数进小镇静态重绘签名。打开信箱即写今日已读（写失败仍打开、旗标保留）。
    val clockNow = System.currentTimeMillis()
    val todayKey = remember(clockNow) { dailyNewsDayKey(clockNow, ZoneId.systemDefault().id) }
    var dailyNewsOpen by remember { mutableStateOf(false) }
    var readDay by remember(hostKey) { mutableStateOf(prefs?.loadDailyNewsReadDay(hostKey)) }
    val mailboxUnread = isDailyNewsUnread(readDay, todayKey)
    val openMailbox: () -> Unit = {
        playSound(PixelSoundKind.CLICK)
        dailyNewsOpen = true
        // 写成功才更新内存里的已读日期；写失败仍打开、旗标保留
        if (prefs?.saveDailyNewsReadDay(hostKey, todayKey) == true) readDay = todayKey
    }
    // 等你处理：与公告栏同一来源（TeamInbox.decode），0.3.x 远端没有 inbox 时为 null（隐藏该栏）
    val dailyPending: DailyNewsPending? = remember(rawState) {
        TeamInbox.decode(rawState)?.let { inbox -> DailyNewsPending(inbox.count, inbox.items.map { it.at }.filter { it > 0 }.minOrNull()) }
    }

    // 镜头记忆：楼层与房间视图共用，进入房间推近、返回拉远时从上一次取景过渡
    val cameraMemory = remember { PixelCameraMemory() }

    val handleBack = {
        if (showWriteDock) {
            showWriteDock = false
        } else if (activePixelBotId != null) {
            activePixelBotId = null
        } else if (farmOpen) {
            farmOpen = false
        } else {
            val next = PixelNavReducer.back(navLevel)
            if (next is PixelNavLevel.Classic) {
                onExitPixel()
            } else {
                navLevel = next
            }
        }
    }

    BackHandler(enabled = true) { handleBack() }
    if (projectsOpen) {
        PixelProjectsDialog(totalCompleted = totalCompleted, projects = projectsTable, onClose = { projectsOpen = false })
    }
    if (dailyNewsOpen) {
        PixelDailyNewsDialog(
            now = clockNow,
            rooms = roomsJson,
            ledger = ledgerOutput?.ledger,
            ledgerTasks = ledgerOutput?.cache?.tasks,
            // usage 应答按主机隔离：主机不符视为不可用
            usage = if (usageHost == hostKey) usageRaw else null,
            usageAvailable = ledgerOnline && usageHost == hostKey && usageRaw != null,
            projects = projectsTable,
            pending = dailyPending,
            api = connection.manageApi,
            entries = allEntries,
            onClose = { dailyNewsOpen = false }
        )
    }

    val pendingCount = remember(allEntries) { allEntries.count { it.pendingKinds.isNotEmpty() } }
    val unreadCount = allEntries.count { connection.isUnread(it, open = false) }

    // 进入楼层 / 房间（导航加深）：上行进入音 ENTER
    val navDepth = when (val lv = navLevel) {
        is PixelNavLevel.Room -> 1
        else -> 0
    }
    var lastNavDepth by remember { mutableStateOf(navDepth) }
    LaunchedEffect(navDepth) {
        if (navDepth > lastNavDepth) playSound(PixelSoundKind.ENTER)
        lastNavDepth = navDepth
    }
    // 应用内提醒 NOTICE（只在提醒条换新时响一次，进入界面时的既有提醒不响）
    var lastNoticeId by remember { mutableStateOf(connection.noticeBanner?.id) }
    LaunchedEffect(connection.noticeBanner?.id) {
        val noticeId = connection.noticeBanner?.id
        if (noticeId != null && noticeId != lastNoticeId) playSound(PixelSoundKind.NOTICE)
        lastNoticeId = noticeId
    }
    // 待处理项数增加 APPROVAL
    var lastPendingCount by remember { mutableStateOf(pendingCount) }
    LaunchedEffect(pendingCount) {
        if (pendingCount > lastPendingCount) playSound(PixelSoundKind.APPROVAL)
        lastPendingCount = pendingCount
    }
    // 由在线切到离线 ERROR
    var wasOnline by remember { mutableStateOf(!isOffline) }
    LaunchedEffect(isOffline) {
        if (isOffline && wasOnline) playSound(PixelSoundKind.ERROR)
        wasOnline = !isOffline
    }

    val activeNotice = connection.noticeBanner
    activeNotice?.let { notice ->
        LaunchedEffect(notice.id) {
            delay(NOTICE_BANNER_MS)
            connection.dismissNotice(notice.id)
        }
    }

    Scaffold(
        snackbarHost = { androidx.compose.material3.SnackbarHost(snackbarHostState) },
        topBar = {
            Surface(tonalElevation = 2.dp) {
                Column(modifier = Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 6.dp)) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp)
                    ) {
                        IconButton(
                            onClick = handleBack,
                            modifier = Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
                        ) {
                            Icon(
                                imageVector = Icons.AutoMirrored.Filled.ArrowBack,
                                contentDescription = tr("返回上一级", "Back")
                            )
                        }
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = tr("像素办公室", "Pixel Office"),
                                style = MaterialTheme.typography.titleMedium,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                            Text(
                                text = (if (farmOpen) tr("小镇 › 农场", "Town › Farm") else breadcrumbText(navLevel, allEntries)) + if (isOffline) tr(" · 离线", " · Offline") else "",
                                style = MaterialTheme.typography.labelSmall,
                                color = if (isOffline) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                        }
                        if (pendingCount > 0) {
                    Box(
                        contentAlignment = Alignment.Center,
                        modifier = Modifier
                            .defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
                            .clip(RectangleShape)
                            .clickable {
                                showWriteDock = !showWriteDock
                            }
                                    .semantics {
                                        contentDescription = tr("打开审批与写操作中心，共 $pendingCount 项", "Open approvals and write center, $pendingCount items")
                                    }
                                    .padding(horizontal = 4.dp)
                            ) {
                                Badge {
                                    Text(tr("待办 $pendingCount", "Pending $pendingCount"))
                                }
                            }
                        }
                        if (unreadCount > 0) {
                            Badge(
                                containerColor = MaterialTheme.colorScheme.secondary,
                                modifier = Modifier.semantics {
                                    contentDescription = tr("未读 $unreadCount 项", "$unreadCount unread")
                                }
                            ) {
                                Text(tr("未读 $unreadCount", "Unread $unreadCount"))
                            }
                        }
                        // 版本不一致紧凑提示标记（android-connection-status-compact）：取代内容区整行提示条，点按打开连接详情
                        if (connection.versionBanner != null && !connection.versionBannerDismissed) {
                            IconButton(
                                onClick = onOpenConnectionDetails,
                                modifier = Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
                            ) {
                                Icon(
                                    imageVector = Icons.Filled.Warning,
                                    contentDescription = androidx.compose.ui.res.stringResource(R.string.version_mismatch_marker_desc),
                                    tint = AppColors().semantic.warning
                                )
                            }
                        }
                        IconButton(
                            onClick = { searchOpen = !searchOpen },
                            modifier = Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
                        ) {
                            Icon(
                                imageVector = Icons.Filled.Search,
                                contentDescription = tr("搜索成员与房间", "Search members and rooms")
                            )
                        }
                        IconButton(
                            onClick = onOpenSettings,
                            modifier = Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
                        ) {
                            Icon(
                                imageVector = Icons.Filled.Settings,
                                contentDescription = tr("打开设置", "Open settings")
                            )
                        }
                    }

                    if (searchOpen) {
                        OutlinedTextField(
                            value = connection.teamQuery,
                            onValueChange = { connection.updateTeamQuery(it) },
                            singleLine = true,
                            placeholder = { Text(tr("搜索 Bot 或房间…", "Search bots or rooms…")) },
                            modifier = Modifier.fillMaxWidth().padding(top = 6.dp)
                        )
                    }

                    activeNotice?.let { banner ->
                        Surface(
                            color = MaterialTheme.colorScheme.tertiaryContainer,
                            shape = RectangleShape,
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(top = 6.dp)
                                .clickable {
                                    connection.openNotice(banner)
                                    onExitPixel()
                                }
                        ) {
                            Text(
                                text = "${banner.notice.name}: ${banner.notice.text}",
                                style = MaterialTheme.typography.bodySmall,
                                modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis
                            )
                        }
                    }
                }
            }
        }
    ) { innerPadding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding)
                .padding(horizontal = 12.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            if (atlasBitmap == null) {
                Surface(
                    color = MaterialTheme.colorScheme.errorContainer,
                    shape = RectangleShape,
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Text(
                        text = tr("像素资源未就绪，已降级为列表视图", "Pixel assets unavailable; degraded to list view"),
                        style = MaterialTheme.typography.bodySmall,
                        modifier = Modifier.padding(10.dp)
                    )
                }
            }

            if (isOffline) {
                Surface(
                    color = MaterialTheme.colorScheme.secondaryContainer,
                    shape = RectangleShape,
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Text(
                        text = tr("离线状态：显示最近同步内容（画布无水印）", "Offline: showing cached state"),
                        style = MaterialTheme.typography.bodySmall,
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp)
                    )
                }
            }
            val botChatId = activePixelBotId
            if (showWriteDock) {
                PixelWriteDock(
                    connection = connection,
                    soundMuted = soundMuted,
                    readOnlyHost = readOnlyHost,
                    onClose = { showWriteDock = false },
                    onOpenClassicInbox = {
                        showWriteDock = false
                        connection.openInbox()
                        onExitPixel()
                    }
                )
            } else {
                // 背景（农场 / 小镇 / 房间）按既有分支渲染。私聊打开时不再整页替换（fix-android-pixel-private-chat-collapse）：
                // 背景照常留着，内容区按宽 / 竖屏叠加可收起的私聊对话框；showWriteDock 的优先级不变
                val background: @Composable ColumnScope.() -> Unit = {
                if (farmOpen) {
                    // 农场（android-pixel-farm-growth t4）：只渲染农场画布、读屏等价作物列表与热区；小镇化身位置与朝向不变
                    PixelFarmView(
                        scope = this,
                        atlas = atlasBitmap,
                        manifest = assetsBundle?.manifest,
                        sceneAtlas = atlas,
                        layout = activeFloorLayout,
                        scene = scene,
                        rooms = rawState?.members?.get("rooms"),
                        bots = rawState?.members?.get("bots"),
                        entries = allEntries,
                        host = connection.readHost,
                        now = System.currentTimeMillis(),
                        walkController = walkController,
                        cameraMemory = cameraMemory,
                        avatarAppearance = avatarAppearance,
                        onSound = { playSound(PixelSoundKind.CLICK) },
                        onHarvestSound = { playSound(PixelSoundKind.HARVEST) },
                        onBackToTown = { farmOpen = false },
                        onOpenBot = { botId ->
                            // 私聊菜园任务卡的「打开私聊」：走既有像素 Bot 私聊入口；私聊返回后仍回农场
                            playSound(PixelSoundKind.CLICK)
                            openPixelBot(botId)
                        },
                        // 点群垄作物 / 列表行：打开既有经典任务面板（PixelRoomBoardPanel，经 PixelRoomView 承载）
                        onOpenRoomBoard = { floorId, roomId ->
                            farmOpen = false
                            openPixelRoom(floorId, roomId)
                            pendingRoomBoard = roomId
                        }
                    )
                } else when (val level = navLevel) {
                    PixelNavLevel.Overview -> {
                        PixelTownView(
                            atlas = atlasBitmap,
                            manifest = assetsBundle?.manifest,
                            sceneAtlas = atlas,
                            layout = activeFloorLayout,
                            scene = scene,
                            town = townBlocks,
                            walkController = walkController,
                            cameraMemory = cameraMemory,
                            query = connection.teamQuery,
                            bots = botEntries,
                            onSound = { playSound(PixelSoundKind.CLICK) },
                            onOpenRoom = { floorId, roomId ->
                                openPixelRoom(floorId, roomId)
                            },
                            onOpenRoomFromSearch = { floorId, roomId ->
                                // 搜索结果主动进入：清除该房间的对话框收起记录，进建筑后对话框展开
                                PhonePrefsStore.current?.setPixelRoomDialogCollapsed(roomId, false)
                                openPixelRoom(floorId, roomId)
                            },
                            onOpenBot = { botId ->
                                // 搜索结果点 Bot：进私聊（PixelTownView.openBot 已先播 CLICK，这里不再重复）
                                openPixelBot(botId)
                            },
                            avatar = avatar,
                            avatarAppearance = avatarAppearance,
                            avatarFollow = avatarFollow,
                            onAvatarTap = moveAvatar,
                            connection = connection,
                            rawState = rawState,
                            entries = allEntries,
                            readOnlyHost = readOnlyHost,
                            readOnlyReason = readOnlyReason,
                            onOpenInboxTarget = openInboxTarget,
                            onOpenSettings = onOpenSettings,
                            onExitPixel = onExitPixel,
                            onOpenFarm = {
                                playSound(PixelSoundKind.CLICK)
                                farmOpen = true
                            },
                            projects = projectsTable,
                            totalCompleted = totalCompleted,
                            hearts = hearts,
                            onOpenProjects = {
                                playSound(PixelSoundKind.CLICK)
                                projectsOpen = true
                            },
                            fireworks = fireworksAnchors,
                            onFireworksDone = { fireworksAnchors = emptyList() }
                            ,
                            mailboxUnread = mailboxUnread,
                            onOpenMailbox = openMailbox
                        )
                    }
                    is PixelNavLevel.Room -> {
                        val roomEntry = allEntries.firstOrNull { it.id == level.roomId }
                        val memberIds = roomEntry?.members?.toSet() ?: emptySet()
                        val members = if (memberIds.isNotEmpty()) {
                            allEntries.filter { it.kind == TeamHome.Entry.Kind.BOT && it.id in memberIds }
                        } else {
                            allEntries.filter { it.kind == TeamHome.Entry.Kind.BOT && (it.id == level.roomId || it.sectionId == level.floorId) }
                        }
                        // 状态里没有这个房间（例如刚被移出）：只按它的成员用 layoutTown 搭一间房的镇图，房间视图照常可进
                        val roomBox = activeFloorLayout?.rooms?.firstOrNull { it.roomId == level.roomId }
                            ?: sceneSpec?.let { spec ->
                                layoutTown(
                                    rules = readLayoutRules(spec),
                                    floorId = level.floorId,
                                    floorIds = listOf(level.floorId),
                                    rooms = listOf(
                                        SceneRoom(
                                            roomId = level.roomId,
                                            floorId = level.floorId,
                                            name = roomEntry?.name,
                                            members = members.map { it.id }.ifEmpty { listOf(level.roomId) },
                                            idlePaused = false
                                        )
                                    ),
                                    openFloorId = level.floorId,
                                    openSeatCount = 0
                                ).rooms.first()
                            }
                        PixelRoomView(
                            atlas = atlasBitmap,
                            manifest = assetsBundle?.manifest,
                            sceneAtlas = atlas,
                            layout = activeFloorLayout,
                            roomBox = roomBox,
                            walkController = walkController,
                            cameraMemory = cameraMemory,
                            onSound = { playSound(PixelSoundKind.CLICK) },
                            roomId = level.roomId,
                            roomEntry = roomEntry,
                            roomName = roomEntry?.name ?: level.roomId,
                            members = members,
                            bots = botEntries,
                            connection = connection,
                            onOpenApprovals = { showWriteDock = true },
                            onBackToOverview = { navLevel = PixelNavLevel.Overview },
                            // 私聊对话框盖在本视图之上时，房间对话框、审批浮层、把手与场景浮层让位
                            suppressDialog = botChatId != null,
                            onOpenBot = { botId ->
                                // 点小人热区 / 成员名主动打开聊天：点击音后进私聊；不再在这里覆写房间对话框的收起记录，
                                // 私聊打开时房间对话框让位（suppressDialog），退出私聊后按原收起状态恢复
                                playSound(PixelSoundKind.CLICK)
                                openPixelBot(botId)
                            },
                            avatar = avatar,
                            avatarAppearance = avatarAppearance,
                            avatarFollow = avatarFollow,
                            onAvatarTap = moveAvatar,
                            hearts = hearts,
                            friendshipOf = friendshipOfBot,
                            // 农场点群作物的进房看板请求（返工 B1）：只对目标房间生效，打开后清空
                            pendingRoomBoard = pendingRoomBoard?.takeIf { it == level.roomId },
                            onRoomBoardOpened = { pendingRoomBoard = null }
                        )
                    }
                    PixelNavLevel.Classic -> {
                        // 已由 onExitPixel 切回经典界面
                    }
                }
                }
                if (botChatId == null) {
                    background()
                } else {
                    val botEntry = allEntries.firstOrNull { it.id == botChatId }
                    val botName = botEntry?.name ?: botChatId
                    // 私聊对话框的收起状态：按 botId 读本机记录（缺省展开）；收起 / 展开时写回并放点击音
                    val prefs = PhonePrefsStore.current
                    val botCollapseTick = prefs?.botDialogCollapseTick ?: 0
                    var botDialogCollapsed by remember(botChatId, botCollapseTick) {
                        mutableStateOf(prefs?.isPixelBotDialogCollapsed(botChatId) ?: false)
                    }
                    val configuration = LocalConfiguration.current
                    val wide = PixelChatPolicy.layoutModeForWidthDp(configuration.screenWidthDp) == PixelRoomLayoutMode.WIDE_SPLIT
                    PixelBotChatOverlay(
                        wide = wide,
                        reducedMotion = walkController.reducedMotion,
                        screenHeightDp = configuration.screenHeightDp,
                        collapsed = botDialogCollapsed,
                        dialog = { modifier ->
                            PixelBotChatView(
                                connection = connection,
                                botId = botChatId,
                                entry = botEntry,
                                onBack = { activePixelBotId = null },
                                onOpenBot = openPixelBot,
                                // 像素内 Bot 私聊标题区的心数（android-pixel-farm-growth t5）：只读账本
                                friendship = if (botEntry?.kind == TeamHome.Entry.Kind.BOT) friendshipOfBot(botChatId) else null,
                                modifier = modifier,
                                collapsed = botDialogCollapsed,
                                // 先算目标值 next，状态赋值与落盘都用它（实现评审返工 B1）：写入会让变化计数加一并按 botId 重读，
                                // 若先翻状态再落盘取反的当前值，落下的已是旧状态，重读后回到展开、收起记录也存不下来
                                onToggleCollapsed = {
                                    playSound(PixelSoundKind.CLICK)
                                    val next = !botDialogCollapsed
                                    botDialogCollapsed = next
                                    PhonePrefsStore.current?.setPixelBotDialogCollapsed(botChatId, next)
                                },
                                // 宽屏窄把手文案紧凑；竖屏横条带上 Bot 名
                                handleLabel = if (wide) tr("聊天", "Chat") else tr("聊天：$botName", "Chat: $botName"),
                            )
                        },
                        background = background,
                    )
                }
            }
        }
    }
}

private fun breadcrumbText(
    level: PixelNavLevel,
    entries: List<TeamHome.Entry>
): String {
    val root = tr("小镇", "Town")
    return when (level) {
        PixelNavLevel.Overview, PixelNavLevel.Classic -> root
        is PixelNavLevel.Room -> {
            val roomName = entries.firstOrNull { it.id == level.roomId }?.name ?: level.roomId
            "$root › $roomName"
        }
    }
}

/** 街区跳转里广场取景的键（街区用各自的 blockId，整镇用 null）。 */
internal const val TOWN_FRAME_PLAZA = "plaza"

/**
 * 小镇全景当前的取景目标：null 整镇（townFraming，顶部留一行给建筑上方的「!」）、plaza 广场（plazaFraming）、
 * 其余为街区（blockFraming；街区没有建筑时退回整镇）。街区跳转只换取景、仍在小镇全景内。
 */
internal fun townFramingFor(layout: PixelFloorLayout?, scene: PixelBuiltScene?, framed: String?): PixelFramingRect? {
    if (layout == null) return null
    return when (framed) {
        null -> townFraming(layout)
        TOWN_FRAME_PLAZA -> plazaFraming(layout)
        else -> scene?.let { blockFraming(layout, it, framed) } ?: townFraming(layout)
    }
}

/** 竖屏下对话框展开时占主区域高度的比例（收起后只剩 48dp 的贴底把手）。 */
private const val ROOM_DIALOG_COMPACT_HEIGHT_FRACTION = 0.42f

/**
 * 键盘弹起时系统整窗平移只把焦点输入框底对齐键盘顶，同排发送 / 附件按钮底比输入框底低约 19–29px，下缘会被键盘压住；
 * 键盘可见时补 12dp（31.5px @420dpi）抬升，键盘收起时不加（fix-android-pixel-chat-ime-send-clearance）。
 * 两处落点不同（fix-android-pixel-chat-ime-move-only）：私聊层只把贴底对话框向上平移，外层 Column 不动——
 * 给外层 Column 垫底部 padding 会缩小场景 Box 的高度，背后场景的像素块整数倍会从 6 档掉到 5 档；
 * 私聊层的平移排在对话框高度过渡之前（过渡自带裁剪，平移排在它里面会把对话框顶边连描边裁掉一截，铁匠 R1 M1）；
 * 房间视图仍垫在外层 Column 的底部。
 * 不用全量 imePadding：它会叠在系统平移上把整块再推高。
 * 房间视图在私聊叠在它上面（suppressDialog）时不抬，防两层各抬一次在场景与私聊对话框之间露出 32px 空带（铁匠 R1 M1）。
 */
private val PIXEL_CHAT_IME_LIFT_DP = 12.dp

/**
 * 私聊打开时的内容区（fix-android-pixel-private-chat-collapse，与房间对话框同一套尺寸口径）：背景（农场 / 小镇 / 房间）
 * 照常渲染，可收起的私聊对话框浮在其上——宽屏分栏 / 横屏（WIDE_SPLIT）背景铺满、对话框是贴右的浮层列（上下各留 8dp，
 * 收起后收成把手宽）；竖屏背景占剩余高度、对话框贴底（展开占 ROOM_DIALOG_COMPACT_HEIGHT_FRACTION 的屏高，收起后只剩把手高）。
 * 竖屏外层 Column 保留 consumeWindowInsets（ime）、不加 imePadding：子树里聊天页自带的 imePadding 不再在定高的贴底框里
 * 挤一次，对话框保住高度（实现评审返工 V1）；系统整窗平移仍保留，键盘可见时只把对话框向上平移 PIXEL_CHAT_IME_LIFT_DP
 * （offset，不加在外层 Column 上——那会缩小场景高度，fix-android-pixel-chat-ime-move-only）；
 * offset 排在高度过渡之前、裁剪框随对话框一起移动，排进过渡里会裁掉对话框顶边（铁匠 R1 M1）。
 * 背景视图要 ColumnScope，这里各给一层 Column；收起状态由调用方按 botId 存本机，这里只排版。
 */
@Composable
private fun ColumnScope.PixelBotChatOverlay(
    wide: Boolean,
    reducedMotion: Boolean,
    screenHeightDp: Int,
    collapsed: Boolean,
    dialog: @Composable (Modifier) -> Unit,
    background: @Composable ColumnScope.() -> Unit,
) {
    BoxWithConstraints(modifier = Modifier.weight(1f).fillMaxWidth()) {
        val dialogWidthDp = roomDialogWidthDp(maxWidth.value.toInt())
        if (wide) {
            // 宽屏分栏 / 横屏：背景铺满主区域，私聊对话框是贴右的浮层列（上下各留 8dp）；列宽随收起收成把手宽
            Column(modifier = Modifier.fillMaxSize(), content = background)
            dialog(
                Modifier
                    .align(Alignment.TopEnd)
                    .fillMaxHeight()
                    .padding(top = 8.dp, bottom = 8.dp)
                    .width(if (collapsed) ROOM_DIALOG_HANDLE_DP.dp else dialogWidthDp.dp)
            )
        } else {
            // 竖屏：背景在上、私聊对话框贴底（收起 / 展开时高度过渡一次，减少动态效果直接切）
            // 外层声明键盘 insets 已处理（实现评审返工 V1）：API 35+ 强制 edge-to-edge 且清单未声明 windowSoftInputMode 时，
            // 系统在键盘弹起时已把整窗上移；内层聊天页自带的 imePadding 若再在定高的贴底框里垫一次，正文会被挤没。
            // 这里保留 consumeWindowInsets、不加 imePadding：consume 只让内层的 imePadding 修饰符不再垫（getBottom 读的是原始值、不受影响），
            // 对话框保持原有高度、随窗口停在键盘上方；系统平移只对齐焦点输入框底，
            // 键盘可见时再把对话框向上平移 12dp 让同排发送 / 附件按钮的下缘离开键盘（fix-android-pixel-chat-ime-send-clearance；本层是最上层，键盘可见即抬）。
            // 平移加在对话框上、不加在外层 Column 上：外层 Column 垫底部 padding 会缩小场景 Box 的高度，
            // 背后场景的像素块整数倍会从 6 档掉到 5 档（fix-android-pixel-chat-ime-move-only）。
            // offset 排在高度过渡之前：过渡自带裁剪，排进它里面是对话框上移而裁剪框不动，
            // 键盘弹起后顶边连描边会被裁掉一截（铁匠 R1 M1，动画开启时可复现）
            val imeBottomPx = WindowInsets.ime.getBottom(LocalDensity.current)
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .consumeWindowInsets(WindowInsets.ime)
            ) {
                Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
                    Column(modifier = Modifier.fillMaxSize(), content = background)
                }
                dialog(
                    Modifier
                        .fillMaxWidth()
                        .then(if (imeBottomPx > 0) Modifier.offset(y = -PIXEL_CHAT_IME_LIFT_DP) else Modifier)
                        .then(if (reducedMotion) Modifier else Modifier.animateContentSize(tween(PIXEL_CAMERA_TRANSITION_MS.toInt())))
                        .height(if (collapsed) ROOM_DIALOG_HANDLE_DP.dp else (screenHeightDp * ROOM_DIALOG_COMPACT_HEIGHT_FRACTION).dp)
                )
            }
        }
    }
}

/**
 * 建筑内部（android-pixel-building t4，对齐 Electron electron-office-fullscreen-scene）：场景 Canvas 铺满主区域，聊天改为可收起的 PixelRoomDialog。
 * - 宽屏分栏与横屏（WIDE_SPLIT）：对话框是浮在场景右侧的列（自上而下：审批浮层 → 对话框 → 收起后的贴边把手），不挤压场景尺寸；
 *   镜头经 PixelCamera 既有 insetRight 为该列让位——列里有内容才让（对话框展开，或收起后审批浮层仍停在列顶），收起后 insetRight = 0
 *   回到整块主区域的默认取景；收起 / 展开 / 审批浮层出现消失都播一次过渡（减少动态效果直接切），数据更新不重播推近
 * - 竖屏（COMPACT_STACK）：场景在上、对话框贴底；收起后只剩贴底把手，场景拿回全部高度
 * - 白板 / 便签墙 / 目标条 / 成员名牌：场景热区打开场景上方的居中浮层（场景在周围仍可见）；成员列表与房间对象入口保留在对话框的「成员」页签
 * - 收起状态按 roomId 存本机 SharedPreferences（PhonePrefsStore）；点小人热区或成员名主动打开聊天时由调用方清除该房间的收起记录
 * - 私聊对话框盖在本视图之上时调用方传 suppressDialog = true：房间对话框、审批浮层、把手与场景浮层都不渲染（不占语义），
 *   场景回到整块主区域的默认取景（镜头不为右侧列让位）；退出私聊后按原收起状态恢复
 */
@Composable
private fun ColumnScope.PixelRoomView(
    atlas: androidx.compose.ui.graphics.ImageBitmap?,
    manifest: PixelFramesManifest?,
    sceneAtlas: Atlas?,
    layout: PixelFloorLayout?,
    roomBox: work.keepwriting.core.PixelRoomBox?,
    walkController: PixelWalkController,
    cameraMemory: PixelCameraMemory,
    onSound: () -> Unit,
    roomId: String,
    roomEntry: TeamHome.Entry?,
    roomName: String,
    members: List<TeamHome.Entry>,
    /** 全部 Bot 条目：名字与气泡文本按它建表，串门进房的访客 Bot 也有真实名字与说话文本。 */
    bots: List<TeamHome.Entry>,
    connection: NativeShellConnection,
    /** 列顶审批浮层的去处（审批与写操作中心）。 */
    onOpenApprovals: () -> Unit,
    onBackToOverview: () -> Unit,
    onOpenBot: (String) -> Unit,
    /** 玩家化身（android-pixel-avatar t3）：所在建筑是本房间时画在场景里，并接受点按寻路；外观为 null（像素资源没就绪）时不画。 */
    avatar: PixelAvatarHolder,
    avatarAppearance: PixelAppearance?,
    avatarFollow: PixelCameraFollow,
    /** 点按可走格寻路移动：化身在本房间时才由视图转交。 */
    onAvatarTap: (Int, Int) -> Unit,
    /** 好感度（android-pixel-farm-growth t5）：工位旁装饰与成员名片的心数；null 表示账本不可用。 */
    hearts: Map<String, Int>? = null,
    friendshipOf: (String) -> FriendshipState? = { null },
    /** 私聊对话框盖在本视图之上时为 true：房间对话框、审批浮层、把手与场景浮层都不渲染（不占语义），场景不为右侧列让位。 */
    suppressDialog: Boolean = false,
    /** 进房后要直接打开看板的房间（农场点群作物，返工 B1）；打开后经 onRoomBoardOpened 清空。 */
    pendingRoomBoard: String? = null,
    onRoomBoardOpened: () -> Unit = {}
) {
    val configuration = LocalConfiguration.current
    val wide = PixelChatPolicy.layoutModeForWidthDp(configuration.screenWidthDp) == PixelRoomLayoutMode.WIDE_SPLIT
    var dialogTab by remember(roomId) { mutableStateOf(PixelRoomDialogTab.CHAT) }
    var boardTab by remember(roomId) { mutableStateOf(PixelBoardTab.MEMBERS) }
    // 场景上方的居中浮层（白板 / 便签墙 / 目标条 / 成员名牌），null 为没打开
    var objectSheet by remember(roomId) { mutableStateOf<PixelBoardTab?>(null) }
    LaunchedEffect(pendingRoomBoard) {
        if (pendingRoomBoard != null) {
            objectSheet = PixelBoardTab.BOARD
            onRoomBoardOpened()
        }
    }
    // 私聊对话框盖上来时清掉场景浮层的打开状态：私聊退出后回到房间时不带着它
    LaunchedEffect(suppressDialog) {
        if (suppressDialog) objectSheet = null
    }

    // 对话框收起状态：按 roomId 读本机记录（缺省展开）；收起 / 展开时写回并放点击音
    val prefs = PhonePrefsStore.current
    val collapseTick = prefs?.roomDialogCollapseTick ?: 0
    var collapsed by remember(roomId, collapseTick) { mutableStateOf(prefs?.isPixelRoomDialogCollapsed(roomId) ?: false) }
    val setCollapsed: (Boolean) -> Unit = { value ->
        onSound()
        collapsed = value
        prefs?.setPixelRoomDialogCollapsed(roomId, value)
    }
    // 审批浮层：房间里有等待处理的工具审批时停在列顶，对话框收起也不隐藏
    val rawState = connection.stateSnapshot?.raw
    val approvalCount = remember(rawState, roomId) { PendingDock.approvalsOf(rawState, null, roomId).size }

    val openObjectSheet: (PixelBoardTab) -> Unit = { tab ->
        onSound()
        objectSheet = tab
    }

    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(
            text = tr("房间：$roomName", "Room: $roomName"),
            style = MaterialTheme.typography.titleSmall,
        )
        TextButton(
            onClick = onBackToOverview,
            modifier = Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
        ) {
            Text(tr("返回小镇", "Back to Town"))
        }
    }

    val memberNames = remember(members) { members.map { it.name } }
    val memberIds = remember(members) { members.map { it.id } }
    val signAtlas = atlas
    val signManifest = manifest
    val chat: @Composable () -> Unit = {
        PixelRoomChatView(
            connection = connection,
            roomId = roomId,
            entry = roomEntry,
            memberNames = memberNames,
            memberIds = memberIds,
            onOpenBoard = { openObjectSheet(PixelBoardTab.BOARD) },
            onOpenBot = onOpenBot
        )
    }
    val memberList: @Composable () -> Unit = {
        PixelRoomBoardPanel(
            connection = connection,
            roomId = roomId,
            members = members,
            selectedTab = boardTab,
            friendshipOf = friendshipOf,
            onSelectTab = {
                onSound()
                boardTab = it
            },
            onOpenBot = onOpenBot
        )
    }

    BoxWithConstraints(modifier = Modifier.weight(1f).fillMaxWidth()) {
        val density = LocalDensity.current
        val dialogWidthDp = roomDialogWidthDp(maxWidth.value.toInt())
        // 右侧列让出的宽度（设备像素，PixelCamera.dialogInsetPx）：对话框展开、或收起后审批浮层仍停在列顶时，列里有内容才让位
        val columnHasContent = !suppressDialog && (!collapsed || approvalCount > 0)
        val insetRight = if (!wide || !columnHasContent) {
            0
        } else {
            PixelCamera.dialogInsetPx(
                stageWidthPx = constraints.maxWidth,
                dialogWidthPx = with(density) { dialogWidthDp.dp.roundToPx() },
                gapPx = with(density) { ROOM_DIALOG_GAP_DP.dp.roundToPx() },
                minRoomViewPx = with(density) { ROOM_DIALOG_MIN_ROOM_VIEW_DP.dp.roundToPx() }
            )
        }

        // 房间像素场景铺满给定区域：镜头为右侧列让位（insetRight），叠层是名字标签、气泡与热区
        val scene: @Composable (Modifier) -> Unit = { modifier ->
            val town = layout
            val box = roomBox
            val sceneAtlas = sceneAtlas
            if (atlas != null && manifest != null && sceneAtlas != null && town != null && box != null) {
                // 房间内的小人取自核心场景（落在房间包围盒内的 Bot）；走动插值时逐帧重绘
                val roomActors = walkController.actors.filter { a ->
                    a.kind == PixelActorKind.BOT &&
                        a.pos.x >= box.x && a.pos.x < box.x + box.width &&
                        a.pos.y >= box.y && a.pos.y < box.y + box.height
               }
               val frameNanos = walkRepaintFrames(walkController)
                // 玩家小人只在其所在建筑就是本房间时出现（读到的是可观察状态，进出建筑时重组）
                val avatarHere = avatar.roomId == roomId
               // 气泡与名字标签（文本只在内存，不落盘不写日志）：工作发言取 lastSummary，预览取 preview.text；空白按缺失（不出气泡）
                val overlayDensity = LocalDensity.current.density
                // 按全部 Bot 建表（只给落在房间内部的小人出标签与气泡，见 PixelBubbles.compute）；文本只在内存，不落盘不写日志
                val memberNamesById = bots.associate { it.id to it.name }
                val bubbleTexts = PixelBubbleTexts(
                    botSaid = bots.associate { it.id to (it.lastSummary ?: "") },
                    previews = bots.mapNotNull { m -> m.preview?.let { m.id to it.text } }.toMap()
                )
                // 场景内只读信息面板的数据（房间条目与 work 的原始 JSON，只在内存，不落盘不写日志）：解码一次，
                // 每一帧只按镜头与房间内小人重算面板；缺字段 / 空集合 / 畸形不出面板、不报错
                val roomRaw = remember(rawState, roomId) {
                    (rawState?.members?.get("rooms") as? Json.Value.Array)?.items?.firstOrNull {
                        ((it as? Json.Value.Object)?.members?.get("id") as? Json.Value.StringValue)?.value == roomId
                    }
                }
                val work = remember(rawState) { rawState?.members?.get("work") }
                val decoded = remember(roomRaw, work, roomId) { decodeInworldInfo(roomRaw, work, roomId) }
                fun roomActorsNow(): List<PixelActorState> = walkController.actors.filter { a ->
                    a.kind == PixelActorKind.BOT &&
                        a.pos.x >= box.x && a.pos.x < box.x + box.width &&
                        a.pos.y >= box.y && a.pos.y < box.y + box.height
                }
                fun inworldFor(camera: PixelCameraFrame, view: PixelView): List<InworldPanel> {
                    val actorsNow = roomActorsNow()
                    return computeInworldPanels(
                        InworldInput(
                            level = PixelViewLevel.ROOM,
                            roomId = roomId,
                            layout = town,
                            sprites = actorsNow.map { a ->
                                PixelSprite(id = a.id, floorId = a.floorId, cell = a.pos, moving = a.moving, targetCell = a.pos, speaking = false)
                            },
                            camera = camera,
                            view = view,
                            previous = actorsNow.mapNotNull { a -> a.fromPos?.let { PixelSprite(id = a.id, floorId = a.floorId, cell = it) } },
                            staticFrames = walkController.reducedMotion,
                            stepProgress = walkController.beatProgress(),
                            roomRaw = roomRaw,
                            work = work
                        ),
                        decoded
                    )
                }
                // 表现层覆盖的取值来源（android-pixel-avatar t4）：每次场景重建换一份
                val fx = remember(walkController.scene) { PixelActorFx.of(walkController.scene) }
                val roomSprites: (PixelViewport) -> List<PixelSpriteDraw> = { viewport ->
                    frameNanos.value
                    val stepProgress = walkController.beatProgress()
                    // 化身就在本房间时才做举手朝向覆盖（core avatarFacingOverride：同房间、同楼层、waiting、不同格）
                    val avatarDraw = if (avatarHere) AvatarDrawState(avatar.runtime.cell, avatar.roomId) else null
                    val actors = roomActors.mapNotNull { actor ->
                        actor.toSpriteDraw(
                            sceneAtlas,
                            viewport,
                            walkController.animFor(actor, sceneAtlas),
                            walkController.frameIndexFor(actor, sceneAtlas),
                            walkController.reducedMotion,
                            stepProgress,
                            facingOverride = fx?.facingOverride(actor, avatarDraw, town.floorId),
                            // 完成态的图标跳动与粒子（减少动态效果时为 null，只画静态勾）
                            done = fx?.done(actor, sceneAtlas, walkController.reducedMotion)
                        )
                    }
                    // 玩家小人：与小人同一画家序与叠层规则，不画状态图标；只在化身就在这个房间时画
                    if (avatarHere) {
                        actors + listOfNotNull(avatarSpriteDraw(avatar, avatarAppearance, sceneAtlas, viewport, walkController.reducedMotion))
                    } else {
                        actors
                    }
                }
                PixelCard(modifier = modifier) {
                    PixelCameraCanvas(
                        atlas = atlas,
                        manifest = manifest,
                        sceneAtlas = sceneAtlas,
                        layout = town,
                        target = PixelCamera.roomFraming(box),
                        reducedMotion = walkController.reducedMotion,
                        sprites = roomSprites,
                        memory = cameraMemory,
                        background = PixelHudCanvasOverlay,
                        modifier = Modifier.fillMaxSize(),
                        insetRight = insetRight,
                        // 位图里的信息面板图形层：瓦片与家具之上、小人之下。视口口径与下面的叠层同式（画布设备像素 ÷ 屏幕密度、
                        // dpr 取屏幕密度）：两处对「镜头 CSS 缩放 < 3 转摘要单行」与面板是否落在画面里的判定才一致，
                        // 位图里的形状与叠层里的文字行数对得上
                        painter = { camera, viewport ->
                            val pxView = PixelView(
                                cssW = size.width / overlayDensity.toDouble(),
                                cssH = size.height / overlayDensity.toDouble(),
                                dpr = overlayDensity.toDouble()
                            )
                            drawPixelFloorScene(
                                atlas,
                                manifest,
                                sceneAtlas,
                                town,
                                roomSprites(viewport),
                                viewport,
                                inworld = toInworldDrawLayer(inworldFor(camera, pxView)),
                                // 工位旁的好感度装饰（android-pixel-farm-growth t5）：家具之上、小人之下；0 心不画
                                decorations = roomBox?.let { roomFriendshipDecorations(it, hearts) } ?: emptyList()
                            )
                        },
                        // 叠层（只在房间视图）：名字标签与说话气泡（不拦截手势）在下，透明热区在上；热区点按优先于画布的拖拽 / 点按
                        overlay = { frame, canvasSize ->
                            if (frame != null && canvasSize != IntSize.Zero) {
                                PixelRoomOverlay(
                                    frame = frame,
                                    canvasSize = canvasSize,
                                    density = overlayDensity,
                                    layout = town,
                                    roomBox = box,
                                    actors = roomActors,
                                    names = memberNamesById,
                                    texts = bubbleTexts,
                                    inworld = inworldFor(
                                        frame,
                                        PixelView(
                                            cssW = canvasSize.width / overlayDensity.toDouble(),
                                            cssH = canvasSize.height / overlayDensity.toDouble(),
                                            dpr = overlayDensity.toDouble()
                                        )
                                    ),
                                    reducedMotion = walkController.reducedMotion,
                                    stepProgress = walkController.beatProgress(),
                                    onAction = { action ->
                                        when (action.type) {
                                            PixelHitActionType.ROOM_OBJECT -> action.tab?.let { openObjectSheet(PixelBoardTab.valueOf(it.name)) }
                                            PixelHitActionType.OPEN_BOT -> action.botId?.let(onOpenBot)
                                        }
                                    },
                                    // 相邻提示：化身与本房间村民上下左右相邻时，村民头顶出非聚焦的双语提示「对话 / Talk」
                                    prompt = if (avatarHere && walkController.scene != null) {
                                        findAdjacentInteractable(
                                            avatar.cellState,
                                            villagerInteractables(walkController.scene!!, town, AvatarView(AvatarViewLevel.ROOM, roomId), emptyList())
                                        )
                                    } else {
                                        null
                                    }
                                )
                            }
                        },
                        onTapCell = { x, y -> if (avatar.roomId == roomId) onAvatarTap(x, y) },
                        follow = avatarFollow,
                        followActive = avatar.moving
                    )
                }
            }
        }

        val dialog: @Composable (Modifier) -> Unit = { modifier ->
            PixelRoomDialog(
                modifier = modifier,
                title = roomName,
                memberCount = members.size,
                collapsed = collapsed,
                onToggleCollapsed = { setCollapsed(!collapsed) },
                tab = dialogTab,
                onSelectTab = {
                    onSound()
                    dialogTab = it
                },
                sign = if (signAtlas != null && signManifest != null) {
                    { PixelRoomSignMark(signAtlas, signManifest, Modifier.size(24.dp)) }
                } else {
                    null
                },
                chat = chat,
                members = memberList
            )
        }

        if (wide) {
            // 宽屏分栏 / 横屏：场景铺满主区域，右侧浮层列贴右（上下各留 8dp）；列宽随收起收成把手宽
            scene(Modifier.fillMaxSize())
            if (!suppressDialog) {
                Column(
                    modifier = Modifier
                        .align(Alignment.TopEnd)
                        .fillMaxHeight()
                        .padding(top = 8.dp, bottom = 8.dp)
                        .width(if (collapsed && approvalCount == 0) ROOM_DIALOG_HANDLE_DP.dp else dialogWidthDp.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    if (approvalCount > 0) PixelRoomApprovalDock(count = approvalCount, onOpen = onOpenApprovals)
                    dialog(Modifier.weight(1f).fillMaxWidth())
                }
            }
        } else {
            // 竖屏：场景在上、对话框贴底（收起 / 展开时高度过渡一次，减少动态效果直接切）
            // 外层声明键盘 insets 已处理（fix-android-pixel-chat-ime-and-layout，与私聊 PixelBotChatOverlay 方案 B 同口径）：
            // API 35+ 键盘弹起时系统已把整窗上移，RoomChatPage 自带的 imePadding 若再在 0.42 屏高的贴底框里垫一次，输入框会被挤出可视区；
            // 这里保留 consumeWindowInsets、不加 imePadding（consume 只让内层 imePadding 修饰符不再垫），对话框保持高度停在键盘上方；系统平移只对齐焦点输入框底，
            // 键盘可见时再补 12dp 抬升让同排发送 / 附件按钮的下缘离开键盘（fix-android-pixel-chat-ime-send-clearance）；
            // 私聊叠在本视图上时（suppressDialog）本层不抬：两层各读原始键盘高度各抬 12dp 会在场景与私聊对话框之间露出 32px 空带（铁匠 R1 M1），抬升由私聊层负责。
            // 宽屏分支不加（右列浮层靠系统平移即可）
            val imeBottomPx = WindowInsets.ime.getBottom(LocalDensity.current)
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .consumeWindowInsets(WindowInsets.ime)
                    .then(if (imeBottomPx > 0 && !suppressDialog) Modifier.padding(bottom = PIXEL_CHAT_IME_LIFT_DP) else Modifier)
            ) {
                Box(modifier = Modifier.weight(1f).fillMaxWidth()) { scene(Modifier.fillMaxSize()) }
                if (!suppressDialog) {
                    if (approvalCount > 0) PixelRoomApprovalDock(count = approvalCount, onOpen = onOpenApprovals)
                    dialog(
                        Modifier
                            .fillMaxWidth()
                            .then(if (walkController.reducedMotion) Modifier else Modifier.animateContentSize(tween(PIXEL_CAMERA_TRANSITION_MS.toInt())))
                            .height(if (collapsed) ROOM_DIALOG_HANDLE_DP.dp else (configuration.screenHeightDp * ROOM_DIALOG_COMPACT_HEIGHT_FRACTION).dp)
                    )
                }
            }
        }

        // 场景上方的居中浮层：房间对象与成员名牌的内容（私聊对话框盖上来时让位）
        if (!suppressDialog) objectSheet?.let { tab ->
            PixelRoomObjectSheet(
                tab = tab,
                connection = connection,
                friendshipOf = friendshipOf,
                roomId = roomId,
                members = members,
                onSelectTab = {
                    onSound()
                    objectSheet = it
                },
                onOpenBot = onOpenBot,
                onClose = {
                    onSound()
                    objectSheet = null
                }
            )
        }
    }
}

/**
 * 场景上方的居中浮层：白板 / 便签墙 / 目标条 / 成员名牌的内容（房间对象面板），场景在周围仍可见（不压暗）；
 * 点浮层之外或「关闭」收起。
 */
@Composable
private fun BoxScope.PixelRoomObjectSheet(
    tab: PixelBoardTab,
    connection: NativeShellConnection,
    roomId: String,
    members: List<TeamHome.Entry>,
    onSelectTab: (PixelBoardTab) -> Unit,
    onOpenBot: (String) -> Unit,
    onClose: () -> Unit,
    /** 好感度（android-pixel-farm-growth t5）：成员页签名片的心数。 */
    friendshipOf: (String) -> FriendshipState? = { null }
) {
    val title = when (tab) {
        PixelBoardTab.BOARD -> tr("白板·看板", "Whiteboard")
        PixelBoardTab.TODOS -> tr("便签·待办", "Sticky Wall")
        PixelBoardTab.GOAL -> tr("目标·进度", "Goal Bar")
        PixelBoardTab.MEMBERS -> tr("成员", "Members")
    }
    Box(
        modifier = Modifier
            .fillMaxSize()
            .pointerInput(Unit) { detectTapGestures { onClose() } }
    )
    PixelCard(
        modifier = Modifier
            .align(Alignment.Center)
            .fillMaxWidth(0.88f)
            .widthIn(max = 640.dp)
            .fillMaxHeight(0.9f)
    ) {
        Column(modifier = Modifier.fillMaxSize()) {
            Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = title,
                    style = MaterialTheme.typography.titleSmall,
                    modifier = Modifier
                        .weight(1f)
                        .padding(start = 8.dp)
                )
                TextButton(
                    onClick = onClose,
                    modifier = Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
                ) {
                    Text(tr("关闭", "Close"))
                }
            }
            Box(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
            ) {
                PixelRoomBoardPanel(
                    connection = connection,
                    roomId = roomId,
                    members = members,
                    selectedTab = tab,
                    onSelectTab = onSelectTab,
                    friendshipOf = friendshipOf,
                    onOpenBot = onOpenBot
                )
            }
        }
    }
}

/**
 * 无障碍状态点：用形状差异（三角=待处理、方形=工作中、圆形=空闲）加双语朗读名区分，不单靠颜色。
 */
@Composable
internal fun StatusShapeDot(working: Boolean, hasPending: Boolean) {
    val desc = when {
        hasPending -> tr("状态：待处理", "Status: Needs attention")
        working -> tr("状态：工作中", "Status: Working")
        else -> tr("状态：空闲", "Status: Idle")
    }
    val color = when {
        hasPending -> PixelHudPendingDot
        working -> PixelHudWorkingDot
        else -> PixelHudIdleDot
    }
    Canvas(
        modifier = Modifier
            .size(14.dp)
            .semantics { contentDescription = desc }
    ) {
        when {
            hasPending -> {
                val tri = Path().apply {
                    moveTo(size.width / 2f, 0f)
                    lineTo(size.width, size.height)
                    lineTo(0f, size.height)
                    close()
                }
                drawPath(tri, color = color)
            }
            working -> drawRect(color = color)
            else -> drawCircle(color = color)
        }
    }
}

/** 镜头过渡时长（毫秒）：进入房间推近、返回拉远。 */
private const val PIXEL_CAMERA_TRANSITION_MS = 250

/** 双指缩放的累计倍率达到它才前进 / 后退一个整数倍。 */
private const val PIXEL_ZOOM_STEP_RATIO = 1.25f

/**
 * 镜头记忆（小镇全景与房间视图共用）：记上一次的取景目标与右侧让位宽度，
 * 切换视图（进入房间、返回小镇）或对话框收起 / 展开时，新目标从它们过渡过去，而不是直接跳切。
 * 过渡的起点与进度不放在这里：它们是每个画布自己的播放状态，与「上一次取景」分开存；
 * 拿记忆本身当起点的话，目标一变就先把记忆覆盖成新目标，起点恒等于终点，过渡永远播不出来。
 */
internal class PixelCameraMemory {
    var lastFraming by mutableStateOf<PixelFramingRect?>(null)

    /** 上一次的右侧让位宽度（设备像素）：对话框收起 / 展开时目标矩形不变、只有让位宽度变，同样从这里过渡。 */
    var lastInsetRight by mutableIntStateOf(0)
}

/** 镜头过渡的缓动：与 Electron camera 的 startTransition 同一条 ease-in-out cubic；让位宽度与目标矩形沿它一起插值。 */
private fun cameraEaseInOut(linear: Float): Float {
    val t = linear.coerceIn(0f, 1f)
    return if (t < 0.5f) {
        4f * t * t * t
    } else {
        val u = -2f * t + 2f
        1f - u * u * u / 2f
    }
}

/** 有走动中的小人、非静态态且未暂停时按帧重绘（走动插值每帧重算落点）；返回用于订阅重绘的状态。 */
@Composable
internal fun walkRepaintFrames(walkController: PixelWalkController): State<Long> {
    val frameNanos = remember { mutableStateOf(0L) }
    LaunchedEffect(walkController.hasMovingActors, walkController.reducedMotion, walkController.paused) {
        while (walkController.hasMovingActors && !walkController.reducedMotion && !walkController.paused) {
            withFrameNanos { frameNanos.value = it }
        }
    }
    return frameNanos
}

/**
 * 镜头驱动的像素画布（android-pixel-scene-alive）：去掉横向滚动与固定倍率，画布填满给定区域，
 * 按 PixelCamera 视口（源像素偏移 + 整数倍、FilterQuality.None）绘制楼层场景，落在视口外的瓦片与小人不画。
 * - 取景目标或右侧让位宽度变化时（进入房间、返回、街区跳转、对话框收起 / 展开、审批浮层出现消失）从上一次取景过渡约 250 毫秒
 *   （起点与进度由本画布自己的状态保存；让位宽度与矩形沿同一条缓动插值），减少动态效果直接切；
 *   过渡中拖拽 / 缩放会立即结束过渡落到用户帧，点按按画布此刻显示的帧换算世界格；数据更新目标不变、不重播
 * - 右侧让位（[insetRight]）：取景、居中、平移与缩放都只在左侧可用区里进行，右侧列不遮挡建筑与热区 / 气泡
 * - 手势：拖拽平移（panBy）、双指整数倍缩放（zoomBy，clampFrame 钳在取景目标内）；点按回调给出点中的世界格
 * - 手势只挂在画布上，不影响既有按钮、列表与返回入口
 */
@Composable
internal fun PixelCameraCanvas(
    atlas: androidx.compose.ui.graphics.ImageBitmap,
    manifest: PixelFramesManifest,
    sceneAtlas: Atlas,
    layout: PixelFloorLayout,
    target: PixelFramingRect,
    reducedMotion: Boolean,
    sprites: (PixelViewport) -> List<PixelSpriteDraw>,
    modifier: Modifier = Modifier,
    memory: PixelCameraMemory = remember { PixelCameraMemory() },
    background: Color = PixelHudCanvasBackground,
    onTapCell: ((Int, Int) -> Unit)? = null,
    /** 右侧让出的宽度（设备像素，PixelCamera 既有的 insetRight）：对话框展开时给右侧列让位，收起为 0。 */
    insetRight: Int = 0,
    /** 叠在画布之上的层（房间视图的名字标签、气泡与热区），拿到与画布同一帧的镜头帧与画布尺寸。 */
    overlay: (@Composable (frame: PixelCameraFrame?, size: IntSize) -> Unit)? = null,
    /** 自定义画面（缺省画楼层场景）：小镇全景传小镇画法，拿到与画布同一帧的镜头帧与视口。 */
    painter: (DrawScope.(frame: PixelCameraFrame, viewport: PixelViewport) -> Unit)? = null
    ,
    /** 镜头柔跟（android-pixel-avatar t3）：化身走动时每帧把镜头从本步起点帧向「化身正走入的格居中」的目标帧按本步进度插值后钳制。 */
    follow: PixelCameraFollow? = null,
    /** 化身是否在走（柔跟循环的启停键）：false 时不起循环。 */
    followActive: Boolean = false
) {
    var canvasSize by remember { mutableStateOf(IntSize.Zero) }
    // 平移 / 缩放后的镜头帧；取景目标或让位宽度变化（进入房间、返回、切层、对话框收起 / 展开）时清空，从上一次取景过渡到新目标。
    // 用 MutableState 本身而不是委托：手势协程只认这个对象，重组不会换掉它
    val userFrame = remember(target, insetRight) { mutableStateOf<PixelCameraFrame?>(null) }
    // 过渡起点与进度是本画布自己的播放状态，随取景目标重建。进度为 null 表示本次目标还没裁决过要不要过渡：裁决前不画，
    // 否则画布尺寸刚就绪的那一帧会先按终点画一帧，下一帧才回到起点开始推近（LaunchedEffect 总是在重组之后才启动）
    val transitionFrom = remember(target, insetRight) { mutableStateOf<PixelFramingRect?>(null) }
    val transitionProgress = remember(target, insetRight) { mutableStateOf<Float?>(null) }
    // 过渡中此刻的右侧让位宽度：与矩形沿同一条缓动从上一次让位插值到本次
    val transitionInset = remember(target, insetRight) { mutableIntStateOf(insetRight) }

    LaunchedEffect(target, insetRight, canvasSize, reducedMotion) {
        if (canvasSize == IntSize.Zero) return@LaunchedEffect
        // 先把上一次取景与让位留作起点，再把记忆更新成本次目标；直接拿记忆当起点的话它此刻已经等于目标，过渡分支永不成立
        val from = memory.lastFraming
        val fromInset = memory.lastInsetRight
        memory.lastFraming = target
        memory.lastInsetRight = insetRight
        if (from == null || (from == target && fromInset == insetRight) || reducedMotion) {
            transitionFrom.value = null
            transitionProgress.value = 1f
            transitionInset.value = insetRight
            return@LaunchedEffect
        }
        transitionFrom.value = from
        transitionInset.value = fromInset
        val startNanos = System.nanoTime()
        transitionProgress.value = 0f
        // 进度到 1、或起点被手势清空（过渡中拖拽 / 缩放）就停
        while ((transitionProgress.value ?: 1f) < 1f && transitionFrom.value != null) {
            withFrameNanos { now ->
                val linear = ((now - startNanos) / 1_000_000f / PIXEL_CAMERA_TRANSITION_MS).coerceAtMost(1f)
                transitionProgress.value = linear
                transitionInset.value = Math.round(fromInset + (insetRight - fromInset) * cameraEaseInOut(linear)).toInt()
            }
        }
        transitionFrom.value = null
    }

    val viewW = canvasSize.width
    val viewH = canvasSize.height
    val minScale = if (viewW > 0 && viewH > 0) PixelCamera.fitScale(target, viewW, viewH, insetRight).toInt() else 1
    val fitted = if (viewW > 0 && viewH > 0) PixelCamera.fitFrame(target, viewW, viewH, insetRight) else null

    // 镜头柔跟（android-pixel-avatar t3）：本步起点那一刻的镜头帧留作插值起点（每开始新的一步重记一次）；
    // 镜头过渡中（进入建筑、返回小镇、对话框收起 / 展开）不抢镜头；结果写回平移 / 缩放用的帧，化身停下后镜头停在原处不跳回
    var followStep by remember(target, insetRight) { mutableStateOf<AvatarStep?>(null) }
    var followFrom by remember(target, insetRight) { mutableStateOf<PixelCameraFrame?>(null) }
    LaunchedEffect(follow, followActive, target, insetRight, canvasSize, reducedMotion) {
        val source = follow ?: return@LaunchedEffect
        while (true) {
            withFrameNanos { }
            val step = source.step() ?: break
            if (transitionFrom.value != null || transitionProgress.value == null) continue
            val current = userFrame.value ?: fitted ?: continue
            if (followStep != step) {
                followStep = step
                followFrom = current
            }
            val progress = source.progress().toDouble()
            if (progress <= 0.0) continue
            userFrame.value = avatarFollowFrame(
                followFrom ?: current,
                avatarCellCentre(step.to),
                target,
                viewW,
                viewH,
                minScale,
                insetRight,
                progress
            )
        }
    }

    // 当前镜头帧：本次目标还没裁决过要不要过渡时先不画；过渡中（起点非空）按 PixelCamera.transitionFrame 从起点插值到取景目标并取整数倍；
    // 否则取平移 / 缩放后钳过的帧，没动过就是适配取景
    val frame: PixelCameraFrame? = run {
        val progress = transitionProgress.value ?: return@run null
        val from = transitionFrom.value
        if (from == null) {
            userFrame.value?.let { PixelCamera.clampFrame(it, target, viewW, viewH, minScale, insetRight) } ?: fitted
        } else {
            // 起点以 transitionFrom 为准：与上一行同步读到的是同一个值，`?: from` 只为去掉可空
            fitted?.let {
                PixelCamera.transitionFrame(
                    transitionFrom.value ?: from,
                    target,
                    cameraEaseInOut(progress).toDouble(),
                    viewW,
                    viewH,
                    transitionInset.value
                )
            }
        }
    }

    // 手势用的上下文与点按回调都经 rememberUpdatedState 持有：动画时钟每拍都会重组本函数，
    // pointerInput 不能以每次重组都变的值为键（那样手势协程每拍被重启、进行中的点按会被丢），所以一律以 Unit 为键、在协程里读最新值
    val gesture = rememberUpdatedState(PixelGestureState(target, viewW, viewH, minScale, insetRight, fitted, userFrame, transitionFrom, frame))
    val onTap = rememberUpdatedState(onTapCell)

    Box(
        modifier = modifier
            .onSizeChanged { canvasSize = it }
            .background(background)
    ) {
        Canvas(
            modifier = Modifier
                .fillMaxSize()
                .pointerInput(Unit) {
                    detectTapGestures { offset ->
                        val callback = onTap.value ?: return@detectTapGestures
                        val g = gesture.value
                        // 过渡中画布显示的是过渡帧：按它换算世界格，所见即所点
                        val f = g.shown ?: g.current()
                        val cellX = floor((f.x + offset.x / f.scale) / PIXEL_CAMERA_CELL_PX).toInt()
                        val cellY = floor((f.y + offset.y / f.scale) / PIXEL_CAMERA_CELL_PX).toInt()
                        callback(cellX, cellY)
                    }
                }
                .pointerInput(Unit) {
                    var zoomAccum = 1f
                    detectTransformGestures { centroid, pan, zoom, _ ->
                        val g = gesture.value
                        if (zoom != 1f) {
                            zoomAccum *= zoom
                            if (zoomAccum >= PIXEL_ZOOM_STEP_RATIO) {
                                g.moveTo(PixelCamera.zoomBy(g.current(), g.target, g.viewW, g.viewH, g.minScale, 1, centroid.x.toDouble(), centroid.y.toDouble(), g.insetRight))
                                zoomAccum = 1f
                            } else if (zoomAccum <= 1f / PIXEL_ZOOM_STEP_RATIO) {
                                g.moveTo(PixelCamera.zoomBy(g.current(), g.target, g.viewW, g.viewH, g.minScale, -1, centroid.x.toDouble(), centroid.y.toDouble(), g.insetRight))
                                zoomAccum = 1f
                            }
                        }
                        if (pan != Offset.Zero) {
                            g.moveTo(PixelCamera.panBy(g.current(), g.target, g.viewW, g.viewH, g.minScale, pan.x.toDouble(), pan.y.toDouble(), g.insetRight))
                        }
                    }
                }
        ) {
            val f = frame ?: return@Canvas
            val viewport = PixelCamera.frameViewport(f, size.width.toInt(), size.height.toInt())
            painter?.invoke(this, f, viewport)
                ?: drawPixelFloorScene(atlas, manifest, sceneAtlas, layout, sprites(viewport), viewport)
        }
        overlay?.invoke(frame, canvasSize)
    }
}

/**
 * 镜头画布手势要用的上下文（随组合更新，手势协程里读最新值）：取景目标、画布尺寸、右侧让位、适配取景与平移 / 缩放后的帧。
 * 过渡中 [shown] 是画布此刻显示的过渡帧；手势一改镜头帧就清空 [transitionFrom]，过渡立即结束、落到用户帧（不等播完）。
 */
private class PixelGestureState(
    val target: PixelFramingRect,
    val viewW: Int,
    val viewH: Int,
    val minScale: Int,
    /** 右侧让出的宽度（设备像素）：钳制帧时只在左侧可用区里居中与平移。 */
    val insetRight: Int,
    val fitted: PixelCameraFrame?,
    val userFrame: MutableState<PixelCameraFrame?>,
    /** 本画布的过渡起点（非空即正在过渡）。 */
    val transitionFrom: MutableState<PixelFramingRect?>,
    /** 画布此刻实际显示的帧（过渡中是过渡帧）；本次目标还没裁决过要不要过渡时为 null。 */
    val shown: PixelCameraFrame?
) {
    /** 当前镜头帧：平移 / 缩放后的帧钳在取景目标内，没动过就是适配取景。 */
    fun current(): PixelCameraFrame =
        userFrame.value?.let { PixelCamera.clampFrame(it, target, viewW, viewH, minScale, insetRight) }
            ?: fitted
            ?: PixelCameraFrame(x = 0.0, y = 0.0, scale = 1.0)

    /** 手势改镜头帧：同时结束过渡。 */
    fun moveTo(frame: PixelCameraFrame) {
        userFrame.value = frame
        transitionFrom.value = null
    }
}

/** 房间视图叠层里透明热区的最小触控边长（dp）。 */
internal const val PIXEL_HOT_ZONE_MIN_DP = 48.0f

/**
 * 把元素的一个锚点放到画布上的 (left, top)（单位 dp）：锚点在元素内的相对位置由 (anchorX, anchorY) 给出，
 * 例如名字标签是底边中点 (0.5, 1)、上方气泡是底边中点、右侧气泡是左边中点 (0, 0.5)、左侧气泡是右边中点 (1, 0.5)。
 */
internal fun Modifier.placeAnchor(left: Float, top: Float, anchorX: Float, anchorY: Float): Modifier = layout { measurable, constraints ->
    val placeable = measurable.measure(constraints.copy(minWidth = 0, minHeight = 0))
    layout(placeable.width, placeable.height) {
        placeable.place(
            left.dp.roundToPx() - (placeable.width * anchorX).roundToInt(),
            top.dp.roundToPx() - (placeable.height * anchorY).roundToInt()
        )
    }
}

/** 像素气泡 / 名字标签底板：面板底色 + 1dp 像素边框，像素字体；只显示，不拦截指针（触控落到下层画布与热区）。 */
@Composable
private fun PixelBubblePlate(
    text: String,
    maxWidth: Float,
    isBubble: Boolean,
    modifier: Modifier = Modifier
) {
    Box(
        modifier = modifier
            .pixelPanel()
            .widthIn(max = maxWidth.dp)
            .padding(horizontal = 4.dp, vertical = 2.dp)
    ) {
        Text(
            text = text,
            style = if (isBubble) MaterialTheme.typography.bodySmall else MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurface,
            maxLines = if (isBubble) 3 else 1,
            overflow = TextOverflow.Ellipsis
        )
    }
}

/**
 * 房间视图叠层（android-pixel-scene-alive）：
 * - 名字标签：每个房间内小人一个（像素底板 + 像素字体，跟随小人的落点）；说话气泡：有文本的小人一个（没有文本不画），
 *   文本超长按最大宽度截断；两者都只显示，不拦截底层手势
 * - 热区：按 core PixelHitTargets 叠透明可点 Box（白板 / 便签墙 / 目标条 / 成员名牌 / 每个小人身体），触控区不小于 48dp
 *   并钳在画布内，按空间顺序排列；contentDescription 用 tr() 双语；等价入口（成员列表与房间对象）在对话框的「成员」页签
 */
@Composable
private fun PixelRoomOverlay(
    frame: PixelCameraFrame,
    canvasSize: IntSize,
    density: Float,
    layout: PixelFloorLayout,
    roomBox: PixelRoomBox,
    actors: List<PixelActorState>,
    names: Map<String, String>,
    texts: PixelBubbleTexts,
    /** 场景内只读信息面板（已按本帧镜头与小人算好）：文字层排在气泡与名字标签之下。 */
    inworld: List<InworldPanel>,
    reducedMotion: Boolean,
    stepProgress: Float,
    onAction: (PixelHitAction) -> Unit,
    /** 相邻提示要指的交互物（化身与本房间村民上下左右相邻时 core 选中的那一项）；null 不出提示。 */
    prompt: AvatarInteractable? = null
) {
    val view = PixelView(
        cssW = canvasSize.width / density.toDouble(),
        cssH = canvasSize.height / density.toDouble(),
        dpr = density.toDouble()
    )
    val fallbackName = tr("成员", "Member")
    fun hasText(id: String): Boolean =
        texts.botSaid[id]?.trim()?.isNotEmpty() == true || texts.previews[id]?.trim()?.isNotEmpty() == true
    val sprites = actors.map { a ->
        PixelSprite(id = a.id, floorId = a.floorId, cell = a.pos, moving = a.moving, targetCell = a.pos, speaking = hasText(a.id))
    }
    val previous = actors.mapNotNull { a -> a.fromPos?.let { PixelSprite(id = a.id, floorId = a.floorId, cell = it) } }
    val bubbles = PixelBubbles.compute(
        PixelBubbleInput(
            level = PixelViewLevel.ROOM,
            roomId = roomBox.roomId,
            layout = layout,
            sprites = sprites,
            camera = frame,
            view = view,
            names = names,
            texts = texts,
            previous = previous,
            staticFrames = reducedMotion,
            stepProgress = stepProgress,
            fallbackName = fallbackName
        )
    )
    val targets = PixelHitTargets.compute(
        PixelHitInput(
            room = roomBox,
            floorId = layout.floorId,
            sprites = sprites,
            camera = frame,
            view = view,
            previous = previous,
            staticFrames = reducedMotion,
            stepProgress = stepProgress
        ),
        minTouchPx = PIXEL_HOT_ZONE_MIN_DP.toDouble()
    )

    Box(modifier = Modifier.fillMaxSize()) {
        // 相邻提示（android-pixel-avatar t4）：只显示，排在信息面板、气泡与名字标签之下、热区之下，不接收指针
        PixelAvatarPrompt(prompt, frame, density)
        // 信息面板文字层（electron-office-inworld-info）：只显示，排在气泡与名字标签之下，不拦截指针
        PixelInworldOverlay(panels = inworld, frame = frame, density = density)
        for (bubble in bubbles) {
            when (bubble.kind) {
                PixelBubbleKind.NAME_TAG -> PixelBubblePlate(
                    text = bubble.name,
                    maxWidth = bubble.maxWidth.toFloat(),
                    isBubble = false,
                    modifier = Modifier.placeAnchor(
                        bubble.anchor.left.toFloat(),
                        bubble.anchor.top.toFloat(),
                        anchorX = 0.5f,
                        anchorY = 1f
                    )
                )
                PixelBubbleKind.BUBBLE -> if (bubble.text.isNotEmpty()) {
                    val (anchorX, anchorY) = when (bubble.placement) {
                        PixelBubblePlacement.RIGHT -> 0f to 0.5f
                        PixelBubblePlacement.LEFT -> 1f to 0.5f
                        else -> 0.5f to 1f
                    }
                    PixelBubblePlate(
                        text = bubble.text,
                        maxWidth = bubble.maxWidth.toFloat(),
                        isBubble = true,
                        modifier = Modifier.placeAnchor(bubble.anchor.left.toFloat(), bubble.anchor.top.toFloat(), anchorX, anchorY)
                    )
                }
            }
        }
        for (target in targets) {
            val description = when (target.kind) {
                work.keepwriting.core.PixelHitKind.WHITEBOARD -> tr("点击白板打开任务看板", "Open task board from whiteboard")
                work.keepwriting.core.PixelHitKind.STICKY_WALL -> tr("点击便签墙打开群待办", "Open group todos from sticky wall")
                work.keepwriting.core.PixelHitKind.GOAL_BAR -> tr("点击目标条查看群目标与进度", "Open group goal and progress from goal bar")
                work.keepwriting.core.PixelHitKind.MEMBER_NAMEPLATE -> tr("点击成员名牌查看成员列表", "Open member list from nameplate")
                work.keepwriting.core.PixelHitKind.BOT -> {
                    val who = target.action.botId?.let { names[it] ?: fallbackName } ?: fallbackName
                    // 小人热区带上核心状态的可读名（PixelStatusLabels，随界面语言切换）
                    val statusLabel = target.action.botId
                        ?.let { botId -> actors.firstOrNull { it.id == botId }?.status }
                        ?.let { PixelStatusLabels.label(it) }
                    if (statusLabel == null) tr("打开与${who}的聊天", "Open chat with ${who}")
                    else tr("打开与${who}的聊天（${statusLabel}）", "Open chat with ${who} (${statusLabel})")
                }
            }
            Box(
                modifier = Modifier
                    .offset { IntOffset(target.rect.x.dp.roundToPx(), target.rect.y.dp.roundToPx()) }
                    .size(target.rect.width.dp, target.rect.height.dp)
                    .clickable(onClickLabel = description) { onAction(target.action) }
                    .semantics { contentDescription = description }
            )
        }
    }
}
/**
 * 小镇全景上方的居中面板（android-pixel-avatar t5）：公告栏或小镇日历；点面板之外关闭，场景在周围仍可见（不压暗）。
 * 作答走真实链路：群聊条目走群聊控制器、其余走私聊控制器的 answerCard（与聊天页停靠区同一入口），公告栏自己不构造请求体。
 */
@Composable
internal fun BoxScope.PixelTownBoardSheet(
    board: PixelTownBoard,
    connection: NativeShellConnection,
    rawState: Json.Value.Object?,
    entries: List<TeamHome.Entry>,
    readOnlyHost: Boolean,
    readOnlyReason: String?,
    onOpenInboxTarget: (TeamInbox.Target) -> Unit,
    onOpenSettings: () -> Unit,
    onClose: () -> Unit
) {
    Box(
        modifier = Modifier
            .fillMaxSize()
            .pointerInput(Unit) { detectTapGestures { onClose() } }
    )
    PixelCard(
        modifier = Modifier
            .align(Alignment.Center)
            .fillMaxWidth(0.94f)
            .widthIn(max = 640.dp)
            .fillMaxHeight(0.92f)
    ) {
        when (board) {
            PixelTownBoard.BULLETIN -> PixelBulletinBoardDialog(
                modifier = Modifier.fillMaxSize(),
                state = rawState,
                entries = entries,
                readOnlyHost = readOnlyHost,
                readOnlyReason = readOnlyReason,
                onAnswer = { item, endpoint, payloadJson, done ->
                    if (item.roomId != null) {
                        connection.roomChatController.answerCard(endpoint, payloadJson, done)
                    } else {
                        connection.chatController.answerCard(endpoint, payloadJson, done)
                    }
                },
                onOpenTarget = onOpenInboxTarget,
                onClose = onClose
            )
            PixelTownBoard.CALENDAR -> PixelCalendarDialog(
                modifier = Modifier.fillMaxSize(),
                api = connection.manageApi,
                state = rawState,
                readOnlyHost = readOnlyHost,
                readOnlyReason = readOnlyReason,
                onOpenTask = onOpenSettings,
                onClose = onClose
            )
        }
    }
}
