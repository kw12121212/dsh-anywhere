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
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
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

/**
 * Android 像素办公室场景主界面（android-pixel-app-scene）：
 * - 三级导航：Overview（缩略总览）→ Floor（楼层视图可滚动+viewport 裁剪）→ Room（房间内部）
 * - 每级带面包屑与返回入口，BackHandler 逐级返回后回经典界面
 * - 读屏等价入口：总览提供房间列表，房间内提供成员列表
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
    val sections = remember(team) {
        team?.sections ?: emptyList()
    }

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

    val activeFloorId = when (val lv = navLevel) {
        is PixelNavLevel.Floor -> lv.floorId
        is PixelNavLevel.Room -> lv.floorId
        else -> sections.firstOrNull()?.id ?: openFloorId
    }
    // 当前 floorId 对应的一份小镇地图（layoutTown 建出的同一张镇图，各楼层只差 floorId 标签）；取不到时回退到开放工位区
    val activeFloorLayout = scene?.layouts?.get(activeFloorId) ?: scene?.layouts?.get(openFloorId)

    // 镜头记忆：楼层与房间视图共用，进入房间推近、返回拉远时从上一次取景过渡
    val cameraMemory = remember { PixelCameraMemory() }

    val handleBack = {
        if (showWriteDock) {
            showWriteDock = false
        } else if (activePixelBotId != null) {
            activePixelBotId = null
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

    val query = connection.teamQuery.trim()
    val filteredEntries = remember(allEntries, query) {
        if (query.isEmpty()) allEntries
        else allEntries.filter {
            it.name.contains(query, ignoreCase = true) ||
                (it.role?.contains(query, ignoreCase = true) == true) ||
                (it.lastSummary?.contains(query, ignoreCase = true) == true)
        }
    }
    val pendingCount = remember(allEntries) { allEntries.count { it.pendingKinds.isNotEmpty() } }
    val unreadCount = allEntries.count { connection.isUnread(it, open = false) }

    // 进入楼层 / 房间（导航加深）：上行进入音 ENTER
    val navDepth = when (val lv = navLevel) {
        is PixelNavLevel.Room -> 2
        is PixelNavLevel.Floor -> 1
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
                                text = breadcrumbText(navLevel, sections, allEntries, openFloorId) + if (isOffline) tr(" · 离线", " · Offline") else "",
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
                                    tint = MaterialTheme.colorScheme.tertiary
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
                    readOnlyHost = false,
                    onClose = { showWriteDock = false },
                    onOpenClassicInbox = {
                        showWriteDock = false
                        connection.openInbox()
                        onExitPixel()
                    }
                )
            } else if (botChatId != null) {
                val botEntry = allEntries.firstOrNull { it.id == botChatId }
                PixelBotChatView(
                    connection = connection,
                    botId = botChatId,
                    entry = botEntry,
                    onBack = { activePixelBotId = null },
                    onOpenBot = { targetBotId -> activePixelBotId = targetBotId }
                )
            } else when (val level = navLevel) {
                PixelNavLevel.Overview -> {
                    PixelOverviewView(
                        atlas = atlasBitmap,
                        manifest = assetsBundle?.manifest,
                        sceneAtlas = atlas,
                        previewLayout = activeFloorLayout,
                        openFloorId = openFloorId,
                        sections = sections,
                        entries = filteredEntries,
                        connection = connection,
                        onSound = { playSound(PixelSoundKind.CLICK) },
                        onOpenFloor = { floorId ->
                            playSound(PixelSoundKind.CLICK)
                            navLevel = PixelNavLevel.Floor(floorId)
                        },
                        onOpenRoom = { floorId, roomId ->
                            playSound(PixelSoundKind.CLICK)
                            navLevel = PixelNavLevel.Room(floorId, roomId)
                        },
                        onExitPixel = onExitPixel
                    )
                }
                is PixelNavLevel.Floor -> {
                    val sec = sections.firstOrNull { (it.id ?: openFloorId) == level.floorId }
                    val floorEntries = (sec?.entries ?: filteredEntries).filter { e ->
                        query.isEmpty() || e.name.contains(query, ignoreCase = true)
                    }
                    PixelFloorView(
                        atlas = atlasBitmap,
                        manifest = assetsBundle?.manifest,
                        sceneAtlas = atlas,
                        layout = activeFloorLayout,
                        floorName = sec?.name ?: tr("开放工位区", "Open Floor"),
                        entries = floorEntries,
                        walkController = walkController,
                        connection = connection,
                        cameraMemory = cameraMemory,
                        onBackToOverview = { navLevel = PixelNavLevel.Overview },
                        onSound = { playSound(PixelSoundKind.CLICK) },
                        onOpenRoom = { roomId ->
                            playSound(PixelSoundKind.CLICK)
                            navLevel = PixelNavLevel.Room(level.floorId, roomId)
                        },
                        onOpenBotChat = { botId ->
                            playSound(PixelSoundKind.CLICK)
                            activePixelBotId = botId
                        },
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
                        navLevel = level,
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
                        bots = allEntries.filter { it.kind == TeamHome.Entry.Kind.BOT },
                        connection = connection,
                        onBackToFloor = { navLevel = PixelNavLevel.Floor(level.floorId) },
                        onOpenBot = { botId ->
                            // 列表 / 热区打开小人：点击音
                            playSound(PixelSoundKind.CLICK)
                            activePixelBotId = botId
                        }
                    )
                }
                PixelNavLevel.Classic -> {
                    // 已由 onExitPixel 切回经典界面
                }
            }
        }
    }
}

private fun breadcrumbText(
    level: PixelNavLevel,
    sections: List<TeamHome.Section>,
    entries: List<TeamHome.Entry>,
    openFloorId: String
): String {
    val root = tr("整栋楼", "Building")
    return when (level) {
        PixelNavLevel.Overview, PixelNavLevel.Classic -> root
        is PixelNavLevel.Floor -> {
            val secName = sections.firstOrNull { (it.id ?: openFloorId) == level.floorId }?.name
                ?: tr("开放工位区", "Open Floor")
            "$root / $secName"
        }
        is PixelNavLevel.Room -> {
            val secName = sections.firstOrNull { (it.id ?: openFloorId) == level.floorId }?.name
                ?: tr("开放工位区", "Open Floor")
            val roomName = entries.firstOrNull { it.id == level.roomId }?.name ?: level.roomId
            "$root / $secName / $roomName"
        }
    }
}

@Composable
private fun ColumnScope.PixelOverviewView(
    atlas: androidx.compose.ui.graphics.ImageBitmap?,
    manifest: PixelFramesManifest?,
    sceneAtlas: Atlas?,
    previewLayout: PixelFloorLayout?,
    openFloorId: String,
    sections: List<TeamHome.Section>,
    entries: List<TeamHome.Entry>,
    connection: NativeShellConnection,
    onSound: () -> Unit,
    onOpenFloor: (String) -> Unit,
    onOpenRoom: (String, String) -> Unit,
    onExitPixel: () -> Unit
) {
    // 顶部真实像素缩略图画布（pixel-office-overview-display：总览不画角色精灵与头顶状态图标，标题与当前层一致）
    val preview = previewLayout
    if (atlas != null && manifest != null && sceneAtlas != null && preview != null) {
        val previewFloorName = sections.firstOrNull { (it.id ?: openFloorId) == preview.floorId }?.name
            ?.ifBlank { tr("开放工位区", "Open Floor") }
            ?: tr("开放工位区", "Open Floor")
        PixelCard(modifier = Modifier.fillMaxWidth()) {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(160.dp)
                    .background(Color(0xFF23222A))
            ) {
                // 【适配理由：android-pixel-scene-alive t4 镜头——总览缩略图去掉横向滚动与固定倍率，整层按 PixelCamera 适配倍数居中；仍不画小人与状态图标】
                PixelCameraCanvas(
                    atlas = atlas,
                    manifest = manifest,
                    sceneAtlas = sceneAtlas,
                    layout = preview,
                    target = PixelCamera.floorFraming(preview),
                    reducedMotion = false,
                    sprites = { emptyList() },
                    modifier = Modifier.fillMaxSize()
                )
                Text(
                    text = tr("楼层布局缩略图：$previewFloorName（${preview.rooms.size} 房间）", "Floor Layout Preview: $previewFloorName (${preview.rooms.size} rooms)"),
                    style = MaterialTheme.typography.labelMedium,
                    color = Color.White,
                    modifier = Modifier
                        .align(Alignment.BottomStart)
                        .background(Color.Black.copy(alpha = 0.6f))
                        .padding(horizontal = 10.dp, vertical = 4.dp)
                )
            }
        }
    }

    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(
            text = tr("楼层与房间格（读屏等价入口）", "Floors & Rooms (Screen-Reader Equivalent)"),
            style = MaterialTheme.typography.titleSmall,
        )
        TextButton(
            onClick = onExitPixel,
            modifier = Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
        ) {
            Text(tr("返回经典界面", "Classic View"))
        }
    }

    // pixel-office-overview-display: 每层一行，房间格显示群名、成员数与待处理角标，房间数 >12 支持横向滚动
    LazyColumn(
        modifier = Modifier.weight(1f),
        verticalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        items(sections, key = { it.id ?: openFloorId }) { sec ->
            val floorId = sec.id ?: openFloorId
            val floorUnread = sec.entries.count { connection.isUnread(it, open = false) }
            val floorWorking = sec.entries.count { it.working }
            val floorRooms = sec.entries.filter { it.kind == TeamHome.Entry.Kind.ROOM }
            PixelCard(
                modifier = Modifier
                    .fillMaxWidth()
                    .defaultMinSize(minHeight = 48.dp),
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow)
            ) {
                Column(modifier = Modifier.fillMaxWidth().padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Row(
                        modifier = Modifier.fillMaxWidth().clickable { onOpenFloor(floorId) },
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = sec.name.ifBlank { tr("开放工位区", "Open Floor") },
                                style = MaterialTheme.typography.titleSmall,
                            )
                            Text(
                                text = tr("${floorRooms.size} 房间 · ${sec.entries.size} 项 · $floorUnread 未读", "${floorRooms.size} rooms · ${sec.entries.size} items · $floorUnread unread"),
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                        TextButton(
                            onClick = { onOpenFloor(floorId) },
                            modifier = Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
                        ) {
                            Text(tr("进入楼层", "Enter Floor"))
                        }
                    }

                    if (floorRooms.isNotEmpty()) {
                        Row(
                            modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            for (room in floorRooms) {
                                val roomPending = room.pendingKinds.size
                                Surface(
                                    shape = RectangleShape,
                                    color = MaterialTheme.colorScheme.surfaceContainerHigh,
                                    modifier = Modifier
                                        .defaultMinSize(minWidth = 112.dp, minHeight = 48.dp)
                                        .clickable { onOpenRoom(floorId, room.id) }
                                ) {
                                    Column(modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp)) {
                                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                            Text(room.name, style = MaterialTheme.typography.labelLarge)
                                            if (roomPending > 0) {
                                                Badge { Text("$roomPending") }
                                            }
                                        }
                                        Text(
                                            text = tr("${room.members.size} 成员", "${room.members.size} members"),
                                            style = MaterialTheme.typography.labelSmall,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ColumnScope.PixelFloorView(
    atlas: androidx.compose.ui.graphics.ImageBitmap?,
    manifest: PixelFramesManifest?,
    sceneAtlas: Atlas?,
    layout: PixelFloorLayout?,
    floorName: String,
    entries: List<TeamHome.Entry>,
    walkController: PixelWalkController,
    connection: NativeShellConnection,
    cameraMemory: PixelCameraMemory,
    onSound: () -> Unit,
    onBackToOverview: () -> Unit,
    onOpenRoom: (String) -> Unit,
    onOpenBotChat: (String) -> Unit
) {

    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(
            text = tr("楼层：$floorName", "Floor: $floorName"),
            style = MaterialTheme.typography.titleSmall,
        )
        TextButton(
            onClick = onBackToOverview,
            modifier = Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
        ) {
            Text(tr("返回总览", "Overview"))
        }
    }

    // 真实楼层像素场景画布（房间/外墙/门/走廊/家具/走动角色精灵/头顶状态图标，FilterQuality.None + 视口裁剪）
    val town = layout
    val sceneAtlas = sceneAtlas
    if (atlas != null && manifest != null && sceneAtlas != null && town != null) {
        // 走动插值：有走动中的小人且非静态态时逐帧重绘；小人的动作与帧序号由控制器按帧清单给出
        val frameNanos = walkRepaintFrames(walkController)
        val floorSprites: (PixelViewport) -> List<PixelSpriteDraw> = { viewport ->
            frameNanos.value
            val stepProgress = walkController.beatProgress()
            // 本楼层的小人（floorId 等于当前楼层，对齐 Electron draw-floor；跨街区的小人从走动的第一拍起算在目标街区）与环境生物
            walkController.actors.filter { it.kind == PixelActorKind.AMBIENT || it.floorId == town.floorId }.mapNotNull { actor ->
                actor.toSpriteDraw(
                    sceneAtlas,
                    viewport,
                    walkController.animFor(actor, sceneAtlas),
                    walkController.frameIndexFor(actor, sceneAtlas),
                    walkController.reducedMotion,
                    stepProgress
                )
            }
        }
        // 【适配理由：android-pixel-scene-alive t4 镜头——楼层画布去掉横向滚动与固定 2 倍，由 PixelCamera 驱动：点房间推近进入、拖拽平移、双指整数倍缩放】
        PixelCard(modifier = Modifier.fillMaxWidth()) {
            PixelCameraCanvas(
                atlas = atlas,
                manifest = manifest,
                sceneAtlas = sceneAtlas,
                layout = town,
                target = PixelCamera.floorFraming(town),
                reducedMotion = walkController.reducedMotion,
                sprites = floorSprites,
                memory = cameraMemory,
                modifier = Modifier.fillMaxWidth().height(240.dp),
                onTapCell = { cellX, cellY ->
                    town.rooms
                        .firstOrNull { cellX >= it.x && cellX < it.x + it.width && cellY >= it.y && cellY < it.y + it.height }
                        ?.let { onOpenRoom(it.roomId) }
                }
            )
        }
    }

    LazyColumn(
        modifier = Modifier.weight(1f),
        verticalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        items(entries, key = { it.id }) { entry ->
            val unread = connection.isUnread(entry, open = false)
            val isRoom = entry.kind == TeamHome.Entry.Kind.ROOM
            val onClickEntry = {
                if (isRoom) onOpenRoom(entry.id) else onOpenBotChat(entry.id)
            }
            PixelCard(
                modifier = Modifier
                    .fillMaxWidth()
                    .defaultMinSize(minHeight = 48.dp)
                    .clickable { onClickEntry() }
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    StatusShapeDot(working = entry.working, hasPending = entry.pendingKinds.isNotEmpty())
                    Column(modifier = Modifier.weight(1f)) {
                        Text(entry.name, style = MaterialTheme.typography.bodyMedium)
                        val sub = when {
                            entry.pendingKinds.isNotEmpty() -> tr("有待处理事项", "Action needed")
                            entry.working -> tr("工作中", "Working")
                            unread -> tr("有未读消息", "Unread messages")
                            else -> tr("空闲", "Idle")
                        }
                        Text(sub, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    TextButton(
                        onClick = onClickEntry,
                        modifier = Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
                    ) {
                        Text(if (isRoom) tr("进房间", "Enter Room") else tr("私聊", "Chat"))
                    }
                }
            }
        }
    }
}

@Composable
private fun ColumnScope.PixelRoomView(
    navLevel: PixelNavLevel.Room,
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
    onBackToFloor: () -> Unit,
    onOpenBot: (String) -> Unit
) {
    val screenWidthDp = LocalConfiguration.current.screenWidthDp
    val layoutMode = PixelChatPolicy.layoutModeForWidthDp(screenWidthDp)
    val showTaskProgress = PixelChatPolicy.isTaskProgressVisible(navLevel)
    var compactPane by remember(roomId) { mutableStateOf("chat") } // "chat" | "board"
    var boardTab by remember(roomId) { mutableStateOf(PixelBoardTab.BOARD) }

    val openObjectTab: (PixelBoardTab) -> Unit = { tab ->
        onSound()
        boardTab = tab
        compactPane = "board"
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
        Row(horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
            if (layoutMode == PixelRoomLayoutMode.COMPACT_STACK) {
                TextButton(
                    onClick = {
                        onSound()
                        compactPane = if (compactPane == "chat") "board" else "chat"
                    },
                    modifier = Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
                ) {
                    Text(if (compactPane == "chat") tr("看板对象", "Board") else tr("群聊", "Chat"))
                }
            }
            TextButton(
                onClick = onBackToFloor,
                modifier = Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
            ) {
                Text(tr("返回楼层", "Back to Floor"))
            }
        }
    }

    // 房间像素场景 + 4 个可点对象（白板、便签墙、目标条、成员名牌，各 >=48dp 带双语朗读名）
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
        // 气泡与名字标签（文本只在内存，不落盘不写日志）：工作发言取 lastSummary，预览取 preview.text；空白按缺失（不出气泡）
        val overlayDensity = LocalDensity.current.density
        // 按全部 Bot 建表（只给落在房间内部的小人出标签与气泡，见 PixelBubbles.compute）；文本只在内存，不落盘不写日志
        val memberNamesById = bots.associate { it.id to it.name }
        val bubbleTexts = PixelBubbleTexts(
            botSaid = bots.associate { it.id to (it.lastSummary ?: "") },
            previews = bots.mapNotNull { m -> m.preview?.let { m.id to it.text } }.toMap()
        )
        val roomSprites: (PixelViewport) -> List<PixelSpriteDraw> = { viewport ->
            frameNanos.value
            val stepProgress = walkController.beatProgress()
            roomActors.mapNotNull { actor ->
                actor.toSpriteDraw(
                    sceneAtlas,
                    viewport,
                    walkController.animFor(actor, sceneAtlas),
                    walkController.frameIndexFor(actor, sceneAtlas),
                    walkController.reducedMotion,
                    stepProgress
                )
            }
        }
        PixelCard(modifier = Modifier.fillMaxWidth()) {
            Column(modifier = Modifier.fillMaxWidth()) {
                val roomCanvasH = if (layoutMode == PixelRoomLayoutMode.WIDE_SPLIT) 72.dp else 188.dp
                // 【适配理由：android-pixel-scene-alive t4 镜头——房间画布去掉横向滚动与固定倍率，由 PixelCamera 取景房间并从楼层取景推近进入】
                PixelCameraCanvas(
                    atlas = atlas,
                    manifest = manifest,
                    sceneAtlas = sceneAtlas,
                    layout = town,
                    target = PixelCamera.roomFraming(box),
                    reducedMotion = walkController.reducedMotion,
                    sprites = roomSprites,
                    memory = cameraMemory,
                    background = Color(0xFF1F242D),
                    modifier = Modifier.fillMaxWidth().height(roomCanvasH),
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
                                reducedMotion = walkController.reducedMotion,
                                stepProgress = walkController.beatProgress(),
                                onAction = { action ->
                                    when (action.type) {
                                        PixelHitActionType.ROOM_OBJECT -> action.tab?.let { openObjectTab(PixelBoardTab.valueOf(it.name)) }
                                        PixelHitActionType.OPEN_BOT -> action.botId?.let(onOpenBot)
                                    }
                                }
                            )
                        }
                    }
                )
                if (showTaskProgress) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .horizontalScroll(rememberScrollState())
                            .padding(horizontal = 6.dp, vertical = 4.dp),
                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        val objects = listOf(
                            Triple(PixelBoardTab.BOARD, tr("白板·看板", "Whiteboard"), tr("点击白板打开任务看板", "Open task board from whiteboard")),
                            Triple(PixelBoardTab.TODOS, tr("便签·待办", "Sticky Wall"), tr("点击便签墙打开群待办", "Open group todos from sticky wall")),
                            Triple(PixelBoardTab.GOAL, tr("目标·进度", "Goal Bar"), tr("点击目标条查看群目标与进度", "Open group goal and progress from goal bar")),
                            Triple(PixelBoardTab.MEMBERS, tr("成员·${members.size}", "Members ${members.size}"), tr("点击成员名牌查看成员列表", "Open member list from nameplate"))
                        )
                        for ((tab, label, desc) in objects) {
                            Surface(
                                shape = RectangleShape,
                                color = if (compactPane == "board" && boardTab == tab) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surfaceContainerHigh,
                                modifier = Modifier
                                    .defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
                                    .clickable { openObjectTab(tab) }
                                    .semantics { contentDescription = desc }
                            ) {
                                Box(contentAlignment = Alignment.Center, modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp)) {
                                    Text(label, style = MaterialTheme.typography.labelMedium)
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    val memberNames = remember(members) { members.map { it.name } }
    val memberIds = remember(members) { members.map { it.id } }

    if (layoutMode == PixelRoomLayoutMode.WIDE_SPLIT) {
        // 宽屏 >=600dp：左群聊 + 右房间对象看板分栏并排
        Row(
            modifier = Modifier.weight(1f).fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            Box(modifier = Modifier.weight(0.55f).fillMaxSize()) {
                PixelRoomChatView(
                    connection = connection,
                    roomId = roomId,
                    entry = roomEntry,
                    memberNames = memberNames,
                    memberIds = memberIds,
                    onOpenBoard = { openObjectTab(PixelBoardTab.BOARD) },
                    onOpenBot = onOpenBot
                )
            }
            Box(modifier = Modifier.weight(0.45f).fillMaxSize()) {
                PixelRoomBoardPanel(
                    connection = connection,
                    roomId = roomId,
                    members = members,
                    selectedTab = boardTab,
                    onSelectTab = { boardTab = it },
                    onOpenBot = onOpenBot
                )
            }
        }
    } else {
        // 窄屏 <600dp：群聊与看板对象页签切换
        Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
            if (compactPane == "board") {
                PixelRoomBoardPanel(
                    connection = connection,
                    roomId = roomId,
                    members = members,
                    selectedTab = boardTab,
                    onSelectTab = { boardTab = it },
                    onOpenBot = onOpenBot
                )
            } else {
                PixelRoomChatView(
                    connection = connection,
                    roomId = roomId,
                    entry = roomEntry,
                    memberNames = memberNames,
                    memberIds = memberIds,
                    onOpenBoard = { openObjectTab(PixelBoardTab.BOARD) },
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
        hasPending -> Color(0xFFF59E0B)
        working -> Color(0xFF22C55E)
        else -> Color(0xFF94A3B8)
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
 * 镜头记忆（楼层视图与房间视图共用）：只记上一次的取景目标，
 * 切换视图（进入房间、返回楼层）时新画布从它过渡到新取景目标，而不是直接跳切。
 * 过渡的起点与进度不放在这里：它们是每个画布自己的播放状态，与「上一次取景」分开存；
 * 拿记忆本身当起点的话，目标一变就先把记忆覆盖成新目标，起点恒等于终点，过渡永远播不出来。
 */
private class PixelCameraMemory {
    var lastFraming by mutableStateOf<PixelFramingRect?>(null)
}

/** 有走动中的小人、非静态态且未暂停时按帧重绘（走动插值每帧重算落点）；返回用于订阅重绘的状态。 */
@Composable
private fun walkRepaintFrames(walkController: PixelWalkController): State<Long> {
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
 * - 取景目标变化时按 PixelCamera.transitionFrame 从上一次取景过渡约 250 毫秒（起点与进度由本画布自己的状态保存），减少动态效果直接切；
 *   过渡中拖拽 / 缩放会立即结束过渡落到用户帧，点按按画布此刻显示的帧换算世界格
 * - 手势：拖拽平移（panBy）、双指整数倍缩放（zoomBy，clampFrame 钳在取景目标内）；点按回调给出点中的世界格
 * - 手势只挂在画布上，不影响既有按钮、列表与返回入口
 */
@Composable
private fun PixelCameraCanvas(
    atlas: androidx.compose.ui.graphics.ImageBitmap,
    manifest: PixelFramesManifest,
    sceneAtlas: Atlas,
    layout: PixelFloorLayout,
    target: PixelFramingRect,
    reducedMotion: Boolean,
    sprites: (PixelViewport) -> List<PixelSpriteDraw>,
    modifier: Modifier = Modifier,
    memory: PixelCameraMemory = remember { PixelCameraMemory() },
    background: Color = Color(0xFF23222A),
    onTapCell: ((Int, Int) -> Unit)? = null,
    /** 叠在画布之上的层（房间视图的名字标签、气泡与热区），拿到与画布同一帧的镜头帧与画布尺寸。 */
    overlay: (@Composable (frame: PixelCameraFrame?, size: IntSize) -> Unit)? = null
) {
    var canvasSize by remember { mutableStateOf(IntSize.Zero) }
    // 平移 / 缩放后的镜头帧；取景目标变化（进入房间、返回、切层）时清空，从上一次取景过渡到新目标。
    // 用 MutableState 本身而不是委托：手势协程只认这个对象，重组不会换掉它
    val userFrame = remember(target) { mutableStateOf<PixelCameraFrame?>(null) }
    // 过渡起点与进度是本画布自己的播放状态，随取景目标重建。进度为 null 表示本次目标还没裁决过要不要过渡：裁决前不画，
    // 否则画布尺寸刚就绪的那一帧会先按终点画一帧，下一帧才回到起点开始推近（LaunchedEffect 总是在重组之后才启动）
    val transitionFrom = remember(target) { mutableStateOf<PixelFramingRect?>(null) }
    val transitionProgress = remember(target) { mutableStateOf<Float?>(null) }

    LaunchedEffect(target, canvasSize, reducedMotion) {
        if (canvasSize == IntSize.Zero) return@LaunchedEffect
        // 先把上一次取景留作起点，再把记忆更新成本次目标；直接拿记忆当起点的话它此刻已经等于目标，过渡分支永不成立
        val from = memory.lastFraming
        memory.lastFraming = target
        if (from == null || from == target || reducedMotion) {
            transitionFrom.value = null
            transitionProgress.value = 1f
            return@LaunchedEffect
        }
        transitionFrom.value = from
        val startNanos = System.nanoTime()
        transitionProgress.value = 0f
        // 进度到 1、或起点被手势清空（过渡中拖拽 / 缩放）就停
        while ((transitionProgress.value ?: 1f) < 1f && transitionFrom.value != null) {
            withFrameNanos { now ->
                transitionProgress.value = ((now - startNanos) / 1_000_000f / PIXEL_CAMERA_TRANSITION_MS).coerceAtMost(1f)
            }
        }
        transitionFrom.value = null
    }

    val viewW = canvasSize.width
    val viewH = canvasSize.height
    val minScale = if (viewW > 0 && viewH > 0) PixelCamera.fitScale(target, viewW, viewH).toInt() else 1
    val fitted = if (viewW > 0 && viewH > 0) PixelCamera.fitFrame(target, viewW, viewH) else null

    // 当前镜头帧：本次目标还没裁决过要不要过渡时先不画；过渡中（起点非空）按 PixelCamera.transitionFrame 从起点插值到取景目标并取整数倍；
    // 否则取平移 / 缩放后钳过的帧，没动过就是适配取景
    val frame: PixelCameraFrame? = run {
        val progress = transitionProgress.value ?: return@run null
        val from = transitionFrom.value
        if (from == null) {
            userFrame.value?.let { PixelCamera.clampFrame(it, target, viewW, viewH, minScale) } ?: fitted
        } else {
            // 起点以 transitionFrom 为准：与上一行同步读到的是同一个值，`?: from` 只为去掉可空
            fitted?.let { PixelCamera.transitionFrame(transitionFrom.value ?: from, target, progress.toDouble(), viewW, viewH) }
        }
    }

    // 手势用的上下文与点按回调都经 rememberUpdatedState 持有：动画时钟每拍都会重组本函数，
    // pointerInput 不能以每次重组都变的值为键（那样手势协程每拍被重启、进行中的点按会被丢），所以一律以 Unit 为键、在协程里读最新值
    val gesture = rememberUpdatedState(PixelGestureState(target, viewW, viewH, minScale, fitted, userFrame, transitionFrom, frame))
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
                                g.moveTo(PixelCamera.zoomBy(g.current(), g.target, g.viewW, g.viewH, g.minScale, 1, centroid.x.toDouble(), centroid.y.toDouble()))
                                zoomAccum = 1f
                            } else if (zoomAccum <= 1f / PIXEL_ZOOM_STEP_RATIO) {
                                g.moveTo(PixelCamera.zoomBy(g.current(), g.target, g.viewW, g.viewH, g.minScale, -1, centroid.x.toDouble(), centroid.y.toDouble()))
                                zoomAccum = 1f
                            }
                        }
                        if (pan != Offset.Zero) {
                            g.moveTo(PixelCamera.panBy(g.current(), g.target, g.viewW, g.viewH, g.minScale, pan.x.toDouble(), pan.y.toDouble()))
                        }
                    }
                }
        ) {
            val f = frame ?: return@Canvas
            val viewport = PixelCamera.frameViewport(f, size.width.toInt(), size.height.toInt())
            drawPixelFloorScene(atlas, manifest, sceneAtlas, layout, sprites(viewport), viewport)
        }
        overlay?.invoke(frame, canvasSize)
    }
}

/**
 * 镜头画布手势要用的上下文（随组合更新，手势协程里读最新值）：取景目标、画布尺寸、适配取景与平移 / 缩放后的帧。
 * 过渡中 [shown] 是画布此刻显示的过渡帧；手势一改镜头帧就清空 [transitionFrom]，过渡立即结束、落到用户帧（不等播完）。
 */
private class PixelGestureState(
    val target: PixelFramingRect,
    val viewW: Int,
    val viewH: Int,
    val minScale: Int,
    val fitted: PixelCameraFrame?,
    val userFrame: MutableState<PixelCameraFrame?>,
    /** 本画布的过渡起点（非空即正在过渡）。 */
    val transitionFrom: MutableState<PixelFramingRect?>,
    /** 画布此刻实际显示的帧（过渡中是过渡帧）；本次目标还没裁决过要不要过渡时为 null。 */
    val shown: PixelCameraFrame?
) {
    /** 当前镜头帧：平移 / 缩放后的帧钳在取景目标内，没动过就是适配取景。 */
    fun current(): PixelCameraFrame =
        userFrame.value?.let { PixelCamera.clampFrame(it, target, viewW, viewH, minScale) }
            ?: fitted
            ?: PixelCameraFrame(x = 0.0, y = 0.0, scale = 1.0)

    /** 手势改镜头帧：同时结束过渡。 */
    fun moveTo(frame: PixelCameraFrame) {
        userFrame.value = frame
        transitionFrom.value = null
    }
}

/** 房间视图叠层里透明热区的最小触控边长（dp）。 */
private const val PIXEL_HOT_ZONE_MIN_DP = 48.0f

/**
 * 把元素的一个锚点放到画布上的 (left, top)（单位 dp）：锚点在元素内的相对位置由 (anchorX, anchorY) 给出，
 * 例如名字标签是底边中点 (0.5, 1)、上方气泡是底边中点、右侧气泡是左边中点 (0, 0.5)、左侧气泡是右边中点 (1, 0.5)。
 */
private fun Modifier.placeAnchor(left: Float, top: Float, anchorX: Float, anchorY: Float): Modifier = layout { measurable, constraints ->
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
            color = PixelHudColors.ink,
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
 *   并钳在画布内，按空间顺序排列；contentDescription 用 tr() 双语；画布下方的四个等价按钮保留给读屏与键盘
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
    reducedMotion: Boolean,
    stepProgress: Float,
    onAction: (PixelHitAction) -> Unit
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
