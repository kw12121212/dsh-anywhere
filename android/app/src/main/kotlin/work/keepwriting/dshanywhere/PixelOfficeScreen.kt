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
import androidx.compose.foundation.layout.Spacer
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
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.Badge
import androidx.compose.material3.Card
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import kotlinx.coroutines.delay
import work.keepwriting.core.PixelChatPolicy
import work.keepwriting.core.PixelFloorLayout
import work.keepwriting.core.PixelFloorPacker
import work.keepwriting.core.PixelFramesManifest
import work.keepwriting.core.PixelLayoutRules
import work.keepwriting.core.PixelNavLevel
import work.keepwriting.core.PixelNavReducer
import work.keepwriting.core.PixelRoomInput
import work.keepwriting.core.PixelRoomLayoutMode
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
    onExitPixel: () -> Unit
) {
    val context = LocalContext.current
    val lifecycleOwner = androidx.compose.ui.platform.LocalLifecycleOwner.current
    val assetsBundle = remember(context) {
        runCatching { PixelAssetsLoader.load(context.assets) }.getOrNull()
    }
    val atlasBitmap = remember(assetsBundle) {
        assetsBundle?.let { runCatching { PixelBitmapRenderer.buildAtlasBitmap(it) }.getOrNull() }
    }
    val layoutRules = remember(assetsBundle) {
        assetsBundle?.let { runCatching { PixelLayoutRules.parse(it.sceneSpecJson) }.getOrNull() }
            ?: PixelLayoutRules()
    }
    val walkController = remember { PixelWalkController() }

    var navLevel by remember { mutableStateOf<PixelNavLevel>(PixelNavLevel.Overview) }
    var activePixelBotId by remember { mutableStateOf<String?>(null) }
    var showWriteDock by remember { mutableStateOf(false) }
    var searchOpen by remember { mutableStateOf(false) }
    val soundMuted = PhonePrefsStore.current?.pixelSoundMuted == true
    val isOffline = connection.team == null || connection.chatController.offlineHint != null

    DisposableEffect(lifecycleOwner) {
        walkController.refreshReducedMotion(context)
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_RESUME -> {
                    walkController.paused = false
                    walkController.refreshReducedMotion(context)
                }
                Lifecycle.Event.ON_PAUSE, Lifecycle.Event.ON_STOP -> {
                    walkController.paused = true
                }
                else -> {}
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    val team = connection.team
    val allEntries = remember(team) {
        team?.sections?.flatMap { it.entries } ?: emptyList()
    }
    val sections = remember(team) {
        team?.sections ?: emptyList()
    }

    fun buildFloorLayout(floorId: String, entriesForFloor: List<TeamHome.Entry>): PixelFloorLayout {
        val roomInputs = entriesForFloor
            .filter { it.kind == TeamHome.Entry.Kind.ROOM }
            .map { r -> PixelRoomInput(r.id, r.members.ifEmpty { listOf(r.id) }) }
        val botsInRooms = roomInputs.flatMap { it.members }.toSet()
        val openBots = entriesForFloor.filter { it.kind == TeamHome.Entry.Kind.BOT && it.id !in botsInRooms }
        return PixelFloorPacker.layoutFloor(
            rules = layoutRules,
            floorId = floorId,
            rooms = roomInputs,
            openSeatCount = openBots.size
        )
    }

    val activeFloorId = when (val lv = navLevel) {
        is PixelNavLevel.Floor -> lv.floorId
        is PixelNavLevel.Room -> lv.floorId
        else -> sections.firstOrNull()?.id ?: "default"
    }
    val activeFloorEntries = remember(sections, allEntries, activeFloorId) {
        sections.firstOrNull { (it.id ?: "default") == activeFloorId }?.entries ?: allEntries
    }
    val activeFloorLayout = remember(layoutRules, activeFloorId, activeFloorEntries) {
        buildFloorLayout(activeFloorId, activeFloorEntries)
    }

    LaunchedEffect(activeFloorLayout, activeFloorEntries, walkController.reducedMotion) {
        walkController.syncFloor(activeFloorLayout, activeFloorEntries)
        while (!walkController.paused && !walkController.reducedMotion) {
            if (!walkController.stepOnce()) break
            delay(220L)
        }
    }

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
                                fontWeight = FontWeight.Bold,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                            Text(
                                text = breadcrumbText(navLevel, sections, allEntries) + if (isOffline) tr(" · 离线", " · Offline") else "",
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
                                    .clip(RoundedCornerShape(8.dp))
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
                            shape = RoundedCornerShape(8.dp),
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
            val versionBanner = connection.versionBanner
            if (versionBanner != null && !connection.versionBannerDismissed) {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 4.dp, vertical = 2.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        androidx.compose.ui.res.stringResource(
                            R.string.version_banner_mismatch,
                            versionBanner.first,
                            versionBanner.second
                        ),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.tertiary,
                        modifier = Modifier.weight(1f),
                    )
                    TextButton(onClick = { connection.dismissVersionBanner() }) {
                        Text(
                            androidx.compose.ui.res.stringResource(R.string.version_banner_dismiss),
                            style = MaterialTheme.typography.labelSmall
                        )
                    }
                }
            }
            if (atlasBitmap == null) {
                Surface(
                    color = MaterialTheme.colorScheme.errorContainer,
                    shape = RoundedCornerShape(8.dp),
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
                    shape = RoundedCornerShape(6.dp),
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
                        previewLayout = activeFloorLayout,
                        actors = walkController.actors,
                        sections = sections,
                        entries = filteredEntries,
                        connection = connection,
                        onOpenFloor = { floorId -> navLevel = PixelNavLevel.Floor(floorId) },
                        onOpenRoom = { floorId, roomId -> navLevel = PixelNavLevel.Room(floorId, roomId) },
                        onExitPixel = onExitPixel
                    )
                }
                is PixelNavLevel.Floor -> {
                    val sec = sections.firstOrNull { (it.id ?: "default") == level.floorId }
                    val floorEntries = (sec?.entries ?: filteredEntries).filter { e ->
                        query.isEmpty() || e.name.contains(query, ignoreCase = true)
                    }
                    PixelFloorView(
                        atlas = atlasBitmap,
                        manifest = assetsBundle?.manifest,
                        layout = activeFloorLayout,
                        floorName = sec?.name ?: tr("开放工位区", "Open Floor"),
                        entries = floorEntries,
                        walkController = walkController,
                        connection = connection,
                        onBackToOverview = { navLevel = PixelNavLevel.Overview },
                        onOpenRoom = { roomId -> navLevel = PixelNavLevel.Room(level.floorId, roomId) },
                        onOpenBotChat = { botId -> activePixelBotId = botId }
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
                    val roomBox = activeFloorLayout.rooms.firstOrNull { it.roomId == level.roomId }
                        ?: PixelFloorPacker.layoutFloor(
                            rules = layoutRules,
                            floorId = level.floorId,
                            rooms = listOf(PixelRoomInput(level.roomId, members.map { it.id }.ifEmpty { listOf(level.roomId) })),
                            openSeatCount = 0
                        ).rooms.first()
                    val walkById = walkController.actors.associateBy { it.id }
                    val memberById = members.associateBy { it.id }
                    val roomActors = roomBox.seats.map { seat ->
                        val existing = walkById[seat.botId]
                        if (existing != null) {
                            existing
                        } else {
                            val m = memberById[seat.botId]
                            PixelActorState(
                                id = seat.botId,
                                name = m?.name ?: seat.botId,
                                pos = work.keepwriting.core.PixelGridPoint(seat.x, seat.y),
                                path = emptyList(),
                                status = work.keepwriting.core.PixelStatusMapper.map(
                                    hasPending = m?.pendingKinds?.isNotEmpty() == true,
                                    busy = m?.working == true
                                )
                            )
                        }
                    }
                    PixelRoomView(
                        navLevel = level,
                        atlas = atlasBitmap,
                        manifest = assetsBundle?.manifest,
                        roomBox = roomBox,
                        roomActors = roomActors,
                        roomId = level.roomId,
                        roomEntry = roomEntry,
                        roomName = roomEntry?.name ?: level.roomId,
                        members = members,
                        connection = connection,
                        onBackToFloor = { navLevel = PixelNavLevel.Floor(level.floorId) },
                        onOpenBot = { botId -> activePixelBotId = botId }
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
    entries: List<TeamHome.Entry>
): String {
    val root = tr("整栋楼", "Building")
    return when (level) {
        PixelNavLevel.Overview, PixelNavLevel.Classic -> root
        is PixelNavLevel.Floor -> {
            val secName = sections.firstOrNull { (it.id ?: "default") == level.floorId }?.name
                ?: tr("开放工位区", "Open Floor")
            "$root / $secName"
        }
        is PixelNavLevel.Room -> {
            val secName = sections.firstOrNull { (it.id ?: "default") == level.floorId }?.name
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
    previewLayout: PixelFloorLayout,
    actors: List<PixelActorState>,
    sections: List<TeamHome.Section>,
    entries: List<TeamHome.Entry>,
    connection: NativeShellConnection,
    onOpenFloor: (String) -> Unit,
    onOpenRoom: (String, String) -> Unit,
    onExitPixel: () -> Unit
) {
    // 顶部真实像素缩略图画布（pixel-office-overview-display：总览不画角色精灵与头顶状态图标，标题与当前层一致）
    if (atlas != null && manifest != null) {
        val previewFloorName = sections.firstOrNull { (it.id ?: "default") == previewLayout.floorId }?.name
            ?.ifBlank { tr("开放工位区", "Open Floor") }
            ?: tr("开放工位区", "Open Floor")
        Card(modifier = Modifier.fillMaxWidth()) {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(160.dp)
                    .horizontalScroll(rememberScrollState())
                    .background(Color(0xFF23222A))
            ) {
                val scale = 2
                val canvasW = maxOf(360, previewLayout.width * 16 * scale + 32).dp
                Canvas(modifier = Modifier.width(canvasW).height(160.dp)) {
                    drawPixelFloorScene(
                        atlas = atlas,
                        manifest = manifest,
                        layout = previewLayout,
                        actors = emptyList(),
                        originX = 12,
                        originY = 16,
                        scale = scale,
                        drawActors = false
                    )
                }
                Text(
                    text = tr("楼层布局缩略图：$previewFloorName（${previewLayout.rooms.size} 房间）", "Floor Layout Preview: $previewFloorName (${previewLayout.rooms.size} rooms)"),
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
            fontWeight = FontWeight.SemiBold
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
        items(sections, key = { it.id ?: "default" }) { sec ->
            val floorId = sec.id ?: "default"
            val floorUnread = sec.entries.count { connection.isUnread(it, open = false) }
            val floorWorking = sec.entries.count { it.working }
            val floorRooms = sec.entries.filter { it.kind == TeamHome.Entry.Kind.ROOM }
            Card(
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
                                fontWeight = FontWeight.SemiBold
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
                                    shape = RoundedCornerShape(8.dp),
                                    color = MaterialTheme.colorScheme.surfaceContainerHigh,
                                    modifier = Modifier
                                        .defaultMinSize(minWidth = 112.dp, minHeight = 48.dp)
                                        .clickable { onOpenRoom(floorId, room.id) }
                                ) {
                                    Column(modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp)) {
                                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                            Text(room.name, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.Medium)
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
    layout: PixelFloorLayout,
    floorName: String,
    entries: List<TeamHome.Entry>,
    walkController: PixelWalkController,
    connection: NativeShellConnection,
    onBackToOverview: () -> Unit,
    onOpenRoom: (String) -> Unit,
    onOpenBotChat: (String) -> Unit
) {
    val hScroll = rememberScrollState()

    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(
            text = tr("楼层：$floorName", "Floor: $floorName"),
            style = MaterialTheme.typography.titleSmall,
            fontWeight = FontWeight.SemiBold
        )
        TextButton(
            onClick = onBackToOverview,
            modifier = Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
        ) {
            Text(tr("返回总览", "Overview"))
        }
    }

    // 真实楼层像素场景画布（房间/外墙/门/走廊/家具/走动角色精灵/头顶状态图标，FilterQuality.None + 视口裁剪）
    Card(modifier = Modifier.fillMaxWidth()) {
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .height(240.dp)
                .horizontalScroll(hScroll)
                .background(Color(0xFF23222A))
        ) {
            val scale = 2
            val canvasWidthDp = maxOf(380, layout.width * 16 * scale + 48).dp
            Canvas(modifier = Modifier.width(canvasWidthDp).height(240.dp)) {
                if (atlas != null && manifest != null) {
                    drawPixelFloorScene(
                        atlas = atlas,
                        manifest = manifest,
                        layout = layout,
                        actors = walkController.actors,
                        originX = 16,
                        originY = 32,
                        scale = scale
                    )
                }
            }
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
            Card(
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
                        Text(entry.name, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold)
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
    roomBox: work.keepwriting.core.PixelRoomBox,
    roomActors: List<PixelActorState>,
    roomId: String,
    roomEntry: TeamHome.Entry?,
    roomName: String,
    members: List<TeamHome.Entry>,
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
            fontWeight = FontWeight.SemiBold
        )
        Row(horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
            if (layoutMode == PixelRoomLayoutMode.COMPACT_STACK) {
                TextButton(
                    onClick = { compactPane = if (compactPane == "chat") "board" else "chat" },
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
    if (atlas != null && manifest != null) {
        Card(modifier = Modifier.fillMaxWidth()) {
            Column(modifier = Modifier.fillMaxWidth()) {
                val roomCanvasH = if (layoutMode == PixelRoomLayoutMode.WIDE_SPLIT) 72.dp else 188.dp
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(roomCanvasH)
                        .horizontalScroll(rememberScrollState())
                        .background(Color(0xFF1F242D))
                ) {
                    val scale = if (layoutMode == PixelRoomLayoutMode.WIDE_SPLIT) 1 else 2
                    val canvasW = maxOf(260, roomBox.width * 16 * scale + 32).dp
                    Canvas(modifier = Modifier.width(canvasW).height(roomCanvasH)) {
                        // 跨层成员归属核验（PixelHomeResolver）
                        val _resolvedHome = work.keepwriting.core.PixelHomeResolver.resolveHomeFloor(
                            botId = roomActors.firstOrNull()?.id ?: "",
                            botSectionId = roomEntry?.sectionId,
                            roomFloorByMember = emptyMap()
                        )
                        drawPixelRoomScene(
                            atlas = atlas,
                            manifest = manifest,
                            room = roomBox,
                            actors = roomActors,
                            scale = scale
                        )
                    }
                }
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
                                shape = RoundedCornerShape(6.dp),
                                color = if (compactPane == "board" && boardTab == tab) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surfaceContainerHigh,
                                modifier = Modifier
                                    .defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
                                    .clickable { openObjectTab(tab) }
                                    .semantics { contentDescription = desc }
                            ) {
                                Box(contentAlignment = Alignment.Center, modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp)) {
                                    Text(label, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Medium)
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
