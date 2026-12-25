package work.keepwriting.dshanywhere

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import work.keepwriting.core.PIXEL_CAMERA_CELL_PX
import work.keepwriting.core.Atlas
import work.keepwriting.core.PixelAppearance
import work.keepwriting.core.DaylightClock
import work.keepwriting.core.DaylightState
import work.keepwriting.core.DaylightTracker
import work.keepwriting.core.PixelBuiltScene
import work.keepwriting.core.PixelCameraFrame
import work.keepwriting.core.PixelChatPolicy
import work.keepwriting.core.PixelCssRect
import work.keepwriting.core.PixelFloorLayout
import work.keepwriting.core.PixelFramesManifest
import work.keepwriting.core.PixelHitTargets
import work.keepwriting.core.PixelRoomLayoutMode
import work.keepwriting.core.PixelView
import work.keepwriting.core.PixelViewport
import work.keepwriting.core.TownBlock
import work.keepwriting.core.TownBlocks
import work.keepwriting.core.TownBuilding
import work.keepwriting.core.TeamHome
import work.keepwriting.core.buildingIndexMap
import work.keepwriting.core.isIndoors
import work.keepwriting.core.phaseAtHour
import work.keepwriting.core.searchTown
import work.keepwriting.core.seasonAtMonth
import work.keepwriting.core.workingRoomIds
import work.keepwriting.core.AvatarInteractable
import work.keepwriting.core.AvatarView
import work.keepwriting.core.AvatarViewLevel
import work.keepwriting.core.ambientVisibleInSeason
import work.keepwriting.core.findAdjacentInteractable
import work.keepwriting.core.villagerInteractables
import work.keepwriting.core.I18n
import work.keepwriting.core.Json
import work.keepwriting.core.PixelRect
import work.keepwriting.core.TeamInbox
import work.keepwriting.core.bulletinBoardInteractables
import work.keepwriting.core.bulletinBoardRect
import work.keepwriting.core.calendarBoardInteractables
import work.keepwriting.core.calendarBoardRect
import work.keepwriting.core.Cell
import work.keepwriting.core.TownProject
import work.keepwriting.core.farmSignCell
import work.keepwriting.core.openAreaFriendshipDecorations
import work.keepwriting.core.openAreaSeat
import work.keepwriting.core.mailboxCell
import work.keepwriting.core.mailboxInteractables
import work.keepwriting.core.mailboxTile
import work.keepwriting.core.projectBoardCell
import work.keepwriting.core.projectBoardInteractables
import work.keepwriting.core.PixelGridPoint
import java.util.Calendar
import kotlinx.coroutines.delay
import work.keepwriting.dshanywhere.ui.theme.AppColors

/**
 * 小镇全景（android-pixel-building t3）：取代旧的楼层总览缩略图与楼层视图，成为像素办公室的默认视图。
 * - 画布：同一份 scene-spec 布局画整座小镇（[drawPixelTownScene]）：草地 / 道路 / 广场与开放工位家具、建筑外观（屋顶、窗行、门墙立面，
 *   有人工作亮窗）、室外小人与状态图标、等待处理建筑上方的「!」；建筑里的小人不画在屋顶上，全景不画进度、气泡与名字标签；
 *   镜头沿用 PixelCamera（整镇 / 广场 / 街区取景、整数倍、拖拽平移、双指缩放）
 * - 叠层：每栋建筑一块招牌（群名与成员数，对读屏隐藏、不接收指针）与一个透明热区（不小于 48dp、双语可读名、按空间顺序），点热区进入建筑
 * - 等价入口：街区跳转（整镇 / 广场 / 各街区，只移镜头不离开全景）与街区、建筑列表（唯一数据源是 core 的 [TownBlocks]；
 *   没有建筑的分组不列；单街区建筑多时横向滚动）
 * - 顶栏搜索框（既有能力保留）：有关键字时街区跳转与列表只显示命中的街区、建筑与 Bot（匹配在 core 的 [searchTown]），
 *   没有命中给双语空态；画布照常画整座小镇
 * 规格依据：pixel-office-three-level-navigation（两级导航）、pixel-office-overview-display、pixel-office-camera。
 */

/** 建筑招牌至少要有这么宽（dp）才显示：再窄放不下群名，读屏与点选交给下方列表与热区。 */
private const val TOWN_SIGN_MIN_WIDTH_DP = 72f

/** 街区跳转选项的文案（与 Electron i18n 的 blockEntry 同一措辞）。 */
internal fun blockEntryLabel(name: String, count: Int): String =
    tr("$name，$count 栋建筑", "$name, $count ${if (count == 1) "building" else "buildings"}")

/** 列表按钮与建筑热区的可读名称：群名、成员数、有人工作、等待处理（与 Electron 的 roomEntry + joinLabels 同一措辞）。 */
internal fun townBuildingLabel(name: String, memberCount: Int, working: Boolean, pending: Boolean): String {
    val zh = listOf("$name，$memberCount 名成员", if (working) "有人工作" else "", if (pending) "等待处理" else "")
        .filter { it.isNotEmpty() }.joinToString("，")
    val en = listOf("$name, $memberCount members", if (working) "Working" else "", if (pending) "Needs you" else "")
        .filter { it.isNotEmpty() }.joinToString(", ")
    return tr(zh, en)
}

/** 搜索结果里 Bot 的可读名称：名字与角色（都是数据，原样显示不翻译）。 */
internal fun townBotLabel(name: String, role: String?): String =
    if (role.isNullOrEmpty()) name else tr("$name，$role", "$name, $role")

@Composable
internal fun ColumnScope.PixelTownView(
    atlas: ImageBitmap?,
    manifest: PixelFramesManifest?,
    sceneAtlas: Atlas?,
    scene: PixelBuiltScene?,
    layout: PixelFloorLayout?,
    town: TownBlocks?,
    walkController: PixelWalkController,
    cameraMemory: PixelCameraMemory,
    /** 顶栏搜索框的关键字（connection.teamQuery）：不区分大小写匹配房间名、街区名与 Bot 名；空白表示没有在搜索。 */
    query: String,
    /** 全部 Bot 条目：搜索按名字匹配，命中的 Bot 点开进私聊。 */
    bots: List<TeamHome.Entry>,
    onSound: () -> Unit,
    /** 从画布热区进入建筑：对话框按本机记住的收起状态显示。 */
    onOpenRoom: (floorId: String, roomId: String) -> Unit,
    /** 从搜索结果进入建筑：主动打开，由调用方清除该房间的对话框收起记录（进建筑后对话框展开）。 */
    onOpenRoomFromSearch: (floorId: String, roomId: String) -> Unit,
    /** 从搜索结果打开 Bot 私聊。 */
    onOpenBot: (botId: String) -> Unit,
    /** 玩家化身（android-pixel-avatar t3）：在室外时画在小镇全景里，并接受点按寻路；外观为 null（像素资源没就绪）时不画。 */
    avatar: PixelAvatarHolder,
    avatarAppearance: PixelAppearance?,
    avatarFollow: PixelCameraFollow,
    /** 点按可走格寻路移动：化身在室外时才由视图转交。 */
    onAvatarTap: (Int, Int) -> Unit,
    /** 公告栏与日历面板要用的连接：真实作答链路（聊天控制器的 answerCard）与只读 schedules 端点（ManageApi read）。 */
    connection: NativeShellConnection,
    rawState: Json.Value.Object?,
    /** 全部条目：公告栏按 Bot 条目汇集该 Bot 会话的真实待处理项。 */
    entries: List<TeamHome.Entry>,
    /** 只读宿主（SecretsSettings.readOnlyReason(rawState) != null）：两个面板仍可查看并显示「此 DSH 为只读」，公告栏不出作答卡。 */
    readOnlyHost: Boolean,
    readOnlyReason: String?,
    /** 公告栏纸条的站内目标：Chat 进像素内聊天，设置 / 详情类退出像素后开经典页。 */
    onOpenInboxTarget: (TeamInbox.Target) -> Unit,
    /** 日历点日程：关闭日历后打开设置（不新增路由）。 */
    onOpenSettings: () -> Unit,
    onExitPixel: () -> Unit,
    /** 进农场（android-pixel-farm-growth t4）：主路行最东格的农场路牌热区与标题行「农场」入口；农场由 PixelOfficeScreen 的内部视图态承载。 */
    onOpenFarm: () -> Unit,
    /** 小镇成长（android-pixel-farm-growth t5）：项目表与账本总数，视图按布局算出项目瓦片、社区告示牌与开放区装饰（townGrowthPaint）。 */
    projects: List<TownProject> = emptyList(),
    totalCompleted: Int = 0,
    /** 好感度心数（botId → 心）：null 表示账本不可用（离线 / 主机不符），不串账。 */
    hearts: Map<String, Int>? = null,
    /** 点社区告示牌热区 / 相邻提示：打开社区告示面板。 */
    onOpenProjects: () -> Unit = {},
    /** 首次解锁项目的烟花爆心格（正常动效且当前为小镇全景时播一次）。 */
    fireworks: List<Cell> = emptyList(),
    onFireworksDone: () -> Unit = {},
    /** 广场信箱（android-pixel-farm-growth t6）：未读时画带红旗的瓦片；热区与相邻提示打开小镇日报。 */
    mailboxUnread: Boolean = false,
    onOpenMailbox: () -> Unit = {}
) {
    val wide = PixelChatPolicy.layoutModeForWidthDp(LocalConfiguration.current.screenWidthDp) == PixelRoomLayoutMode.WIDE_SPLIT
    // 街区跳转：只换取景目标，不离开小镇全景；取景一变，画布从上一次取景过渡过去
    var framed by remember { mutableStateOf<String?>(null) }
    val target = remember(layout, scene, framed) { townFramingFor(layout, scene, framed) }
    // 没有建筑的分组不单列（core 的 buildTownBlocks 保留空街区，是否显示由视图层决定）
    val visibleBlocks = remember(town) { town?.blocks?.filter { it.buildings.isNotEmpty() } ?: emptyList() }
    // 顶栏搜索框：有关键字时街区跳转与列表只显示命中的街区、建筑与 Bot，没有命中给空态；画布照常画整座小镇。
    // 匹配规则在 core（searchTown），这里只排结果
    val searching = query.isNotBlank()
    val search = remember(town, bots, query) { searchTown(town, bots, query) }
    val shownBlocks = if (searching) search.blocks else visibleBlocks
    val shownBots = if (searching) search.bots else emptyList()
    // 公告栏 / 日历面板（android-pixel-avatar t5）：同一时刻只开一个，返回键先关面板
    var board by remember { mutableStateOf<PixelTownBoard?>(null) }
    BackHandler(enabled = board != null) { board = null }
    // 贴纸与公告栏面板列表同源：TeamInbox.decode(rawState) 的 count / items；0.3.x 远端没有 state.inbox 时为 null（不贴纸、不列条目），
    // 不用顶栏 allEntries.pendingKinds 的计数作公告栏来源。文案随界面语言取：缓存键带 I18n.lang
    val inbox = remember(rawState, I18n.lang) { TeamInbox.decode(rawState) }

    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(
            text = tr("小镇全景", "Town"),
            style = MaterialTheme.typography.titleSmall,
        )
        Row {
        TextButton(
            onClick = { onSound(); onOpenFarm() },
            modifier = Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
        ) {
            Text(tr("农场", "Farm"))
        }
        TextButton(
            onClick = onExitPixel,
            modifier = Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
        ) {
            Text(tr("返回经典界面", "Classic View"))
        }
        }
    }

    val canvas: @Composable (Modifier) -> Unit = { modifier ->
        val townLayout = layout
        val signs = remember(townLayout, scene, town) {
            PixelTownSigns(
                roofOf = if (townLayout != null && scene != null) buildingIndexMap(townLayout, scene) else emptyMap(),
                working = scene?.let(::workingRoomIds) ?: emptySet(),
                pending = town?.blocks?.flatMap { it.buildings }?.filter { it.pending }?.mapTo(HashSet()) { it.roomId } ?: emptySet()
            )
        }
        if (atlas != null && manifest != null && sceneAtlas != null && townLayout != null && target != null && town != null) {
            // 昼夜与四季（android-pixel-building t6）：按本机时钟每一拍检查、同一分钟最多重算一次，档位或季节变化才更新并重绘
            val daylight = rememberPixelDaylight(walkController)
    // 成长绘制数据（android-pixel-farm-growth t5）：按布局与账本总数算项目瓦片与社区告示牌；心数可用时加开放区工位旁的装饰（0 心不画）
    val growth = remember(layout, projects, totalCompleted, hearts, scene) {
        layout?.let { map ->
            townGrowthPaint(
                projects = projects,
                layout = map,
                totalCompleted = totalCompleted,
                decorations = if (hearts == null) emptyList() else openAreaFriendshipDecorations(map, scene?.model?.openMembers ?: emptyList(), hearts, ::openAreaSeat)
            )
        }
    }
            // 走动插值：有走动中的小人且非静态态时逐帧重绘
            val frameNanos = walkRepaintFrames(walkController)
            // 玩家小人只在其在室外时出现（读到的是可观察状态，进出建筑时重组）
            val avatarHere = avatar.roomId == null
            // 完成态动效的取值来源（android-pixel-avatar t4）：每次场景重建换一份
            val fx = remember(walkController.scene) { PixelActorFx.of(walkController.scene) }
            val season = daylight.season
            val townSprites: (PixelViewport) -> List<PixelSpriteDraw> = { viewport ->
                frameNanos.value
                val stepProgress = walkController.beatProgress()
                // 室外的小人（在建筑里的被屋顶盖住，不画）与环境生物：环境生物不进建筑，蝴蝶只在春 / 夏显示（core ambientVisibleInSeason），
                // 减少动态效果取首帧
                val actors = walkController.actors
                    .filter { actor ->
                        when {
                            actor.kind != PixelActorKind.AMBIENT -> !isIndoors(townLayout, actor.pos)
                            isIndoors(townLayout, actor.pos) -> false
                            else -> ambientVisibleInSeason(actor.ambient?.id ?: "", season)
                        }
                    }
                    .mapNotNull { actor ->
                        actor.toSpriteDraw(
                            sceneAtlas,
                            viewport,
                            walkController.animFor(actor, sceneAtlas),
                            walkController.frameIndexFor(actor, sceneAtlas),
                            walkController.reducedMotion,
                            stepProgress,
                            // 小镇全景不做举手朝向覆盖（只在建筑内部）；完成态的图标跳动与粒子照常
                            done = fx?.done(actor, sceneAtlas, walkController.reducedMotion)
                        )
                    }
                // 玩家小人：与小人同一画家序与叠层规则，不画状态图标
                if (avatarHere) {
                    actors + listOfNotNull(avatarSpriteDraw(avatar, avatarAppearance, sceneAtlas, viewport, walkController.reducedMotion))
                } else {
                    actors
                }
            }
            val density = LocalDensity.current.density
            // 档位或季节一变先把当季草地 / 装饰树 / 路灯的变体位图解码进缓存，首帧不在绘制里逐块解码
            LaunchedEffect(daylight, sceneAtlas) {
                prewarmTownDaylight(sceneAtlas, daylight)
            }
            PixelCard(modifier = modifier) {
                Box(modifier = Modifier.fillMaxSize()) {
                    PixelCameraCanvas(
                        atlas = atlas,
                        manifest = manifest,
                        sceneAtlas = sceneAtlas,
                        layout = townLayout,
                        target = target,
                        reducedMotion = walkController.reducedMotion,
                        sprites = townSprites,
                        modifier = Modifier.fillMaxSize(),
                        memory = cameraMemory,
                        painter = { _, viewport ->
                            drawPixelTownScene(atlas, manifest, sceneAtlas, townLayout, signs, townSprites(viewport), viewport, daylight = daylight, boards = townBoardsPaint(townLayout, inbox), farmSign = farmSignCell(townLayout)?.let { PixelGridPoint(it.x, it.y) }, growth = growth, mailbox = mailboxCell(townLayout)?.let { PixelMailboxPaint(it, mailboxTile(mailboxUnread)) })
                        },
                        // 叠层：建筑招牌（只显示）在下，透明建筑热区在上
                        overlay = { frame, canvasSize ->
                            if (frame != null && canvasSize != IntSize.Zero) {
                                // 相邻提示（android-pixel-avatar t4）：化身与室外可见村民上下左右相邻时，村民头顶出非聚焦的双语提示「对话 / Talk」
                                val sceneNow = walkController.scene
                                val adjacent = if (avatarHere && sceneNow != null) {
                                    findAdjacentInteractable(
                                        avatar.cellState,
                                        villagerInteractables(
                                            sceneNow,
                                            townLayout,
                                            AvatarView(AvatarViewLevel.OVERVIEW, null),
                                            bulletinBoardInteractables(townLayout) + calendarBoardInteractables(townLayout) + projectBoardInteractables(townLayout) + mailboxInteractables(townLayout)
                                        )
                                    )
                                } else {
                                    null
                                }
                                PixelTownOverlay(
                                    frame = frame,
                                    canvasSize = canvasSize,
                                    density = density,
                                    layout = townLayout,
                                    town = town,
                                    onOpenRoom = onOpenRoom,
                                    onOpenBoard = { target ->
                                        onSound()
                                        board = target
                                    },
                                    inboxCount = inbox?.count ?: 0,
                                    prompt = adjacent,
                                    onOpenFarm = onOpenFarm,
                                    onOpenProjects = onOpenProjects,
                                    onOpenMailbox = onOpenMailbox
                                )
                                // 烟花（android-pixel-farm-growth t5）：正常动效且在小镇全景时播一次；无焦点元素、不接收指针
                                if (fireworks.isNotEmpty() && !walkController.reducedMotion) {
                                    PixelTownFireworks(anchors = fireworks, frame = frame, density = density, onDone = onFireworksDone)
                                }
                            }
                        },
                        onTapCell = { x, y -> if (avatar.roomId == null) onAvatarTap(x, y) },
                        follow = avatarFollow,
                        followActive = avatar.moving
                    )
                }
            }
        }
    }

    val openRoom: (String, String) -> Unit = { floorId, roomId ->
        onSound()
        onOpenRoom(floorId, roomId)
    }
    // 列表按钮在搜索时是搜索结果：主动进入，由调用方清除该房间的对话框收起记录
    val openRoomFromList: (String, String) -> Unit = { floorId, roomId ->
        onSound()
        (if (searching) onOpenRoomFromSearch else onOpenRoom)(floorId, roomId)
    }
    val openBot: (String) -> Unit = { botId ->
        onSound()
        onOpenBot(botId)
    }
    // 列表区：搜索没有命中时是空态，其余时候是街区、建筑列表（搜索时末尾加命中的 Bot）
    val listContent: @Composable (Modifier) -> Unit = { modifier ->
        if (searching && search.isEmpty) {
            TownSearchEmpty(query = query.trim(), modifier = modifier)
        } else {
            TownBlockList(blocks = shownBlocks, modifier = modifier, onOpenRoom = openRoomFromList, onOpenBot = openBot, bots = shownBots)
        }
    }
    Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
        if (wide) {
            // 宽屏分栏：画布占左侧大部分，跳转与列表在右列
            Row(
                modifier = Modifier.fillMaxSize(),
                horizontalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                Box(modifier = Modifier.weight(0.62f).fillMaxHeight()) { canvas(Modifier.fillMaxSize()) }
                Column(modifier = Modifier.weight(0.38f).fillMaxHeight(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    TownJumpRow(framed = framed, blocks = shownBlocks) { framed = it }
                    listContent(Modifier.weight(1f).fillMaxWidth())
                }
            }
        } else {
            // 竖屏：跳转在上，画布与列表上下分摊
            Column(modifier = Modifier.fillMaxSize()) {
                TownJumpRow(framed = framed, blocks = shownBlocks) { framed = it }
                canvas(Modifier.fillMaxWidth().weight(0.6f))
                listContent(Modifier.fillMaxWidth().weight(0.4f))
            }
        }
        // 公告栏 / 小镇日历面板：场景上方的居中面板，场景在周围仍可见
        board?.let { current ->
            PixelTownBoardSheet(
                board = current,
                connection = connection,
                rawState = rawState,
                entries = entries,
                readOnlyHost = readOnlyHost,
                readOnlyReason = readOnlyReason,
                onOpenInboxTarget = { target ->
                    board = null
                    onOpenInboxTarget(target)
                },
                onOpenSettings = onOpenSettings,
                onClose = {
                    onSound()
                    board = null
                }
            )
        }
    }
}

/** 街区跳转：整镇 / 广场 / 各街区（有建筑的分组）；选中只移镜头，仍在小镇全景内。每个选项触控区不小于 48dp。 */
@Composable
private fun TownJumpRow(framed: String?, blocks: List<TownBlock>, onJump: (String?) -> Unit) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState())
            .semantics { contentDescription = tr("街区跳转", "Jump to a block") },
        horizontalArrangement = Arrangement.spacedBy(6.dp)
    ) {
        TownJumpChip(selected = framed == null, label = tr("整镇", "Whole town")) { onJump(null) }
        TownJumpChip(selected = framed == TOWN_FRAME_PLAZA, label = tr("广场", "Plaza")) { onJump(TOWN_FRAME_PLAZA) }
        for (block in blocks) {
            val blockName = block.name ?: tr("街区", "Block")
            TownJumpChip(selected = framed == block.blockId, label = blockEntryLabel(blockName, block.buildings.size)) { onJump(block.blockId) }
        }
    }
}

@Composable
private fun TownJumpChip(selected: Boolean, label: String, onClick: () -> Unit) {
    Surface(
        shape = RectangleShape,
        color = if (selected) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surfaceContainerHigh,
        modifier = Modifier
            .defaultMinSize(minHeight = 48.dp)
            .clickable(onClickLabel = tr("移到该取景", "Move the camera")) { onClick() }
    ) {
        Box(modifier = Modifier.padding(horizontal = 10.dp), contentAlignment = Alignment.Center) {
            Text(text = label, style = MaterialTheme.typography.labelMedium, maxLines = 1)
        }
    }
}

/**
 * 街区与建筑列表（读屏等价入口）：每街区一节列出街区名，建筑按钮显示群名、成员数与所在街区；单街区建筑多时横向滚动，不分页。
 * 搜索时（[bots] 非空）在末尾加一节列出命中的 Bot，点按进私聊。
 */
@Composable
private fun TownBlockList(
    blocks: List<TownBlock>,
    modifier: Modifier,
    onOpenRoom: (String, String) -> Unit,
    onOpenBot: (String) -> Unit,
    bots: List<TeamHome.Entry> = emptyList()
) {
    LazyColumn(modifier = modifier, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        for (block in blocks) {
            item(key = "block:${block.blockId}") {
                val blockName = block.name ?: tr("街区", "Block")
                Column(modifier = Modifier.fillMaxWidth()) {
                    Text(text = blockName, style = MaterialTheme.typography.titleSmall, modifier = Modifier.padding(bottom = 4.dp))
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .horizontalScroll(rememberScrollState())
                            .semantics { contentDescription = tr("${blockName} 的建筑列表", "Buildings in $blockName") },
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        for (building in block.buildings) {
                            TownBuildingButton(building = building, blockName = blockName) { onOpenRoom(block.blockId, building.roomId) }
                        }
                    }
                }
            }
        }
        if (bots.isNotEmpty()) {
            item(key = "search:bots") {
                Column(modifier = Modifier.fillMaxWidth()) {
                    Text(text = tr("Bot", "Bots"), style = MaterialTheme.typography.titleSmall, modifier = Modifier.padding(bottom = 4.dp))
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .horizontalScroll(rememberScrollState())
                            .semantics { contentDescription = tr("匹配的 Bot", "Matching bots") },
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        for (bot in bots) TownBotButton(bot = bot) { onOpenBot(bot.id) }
                    }
                }
            }
        }
    }
}

/**
 * 列表里的一栋建筑：原生按钮，可读名称由群名、成员数、有人工作、等待处理拼成（合并读屏，内部文字不重复朗读）；
 * 有人工作徽标与等待处理角标用形状（方块 / 菱形符号）加颜色双重区分，不只靠颜色。
 */
@Composable
private fun TownBuildingButton(building: TownBuilding, blockName: String, onClick: () -> Unit) {
    val name = building.name ?: tr("房间", "Room")
    Surface(
        shape = RectangleShape,
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
        modifier = Modifier
            .defaultMinSize(minWidth = 132.dp, minHeight = 48.dp)
            .clickable(onClickLabel = tr("进入建筑", "Enter building")) { onClick() }
            .semantics(mergeDescendants = true) {
                contentDescription = townBuildingLabel(name, building.memberCount, building.working, building.pending)
            }
    ) {
        Column(
            modifier = Modifier
                .padding(horizontal = 10.dp, vertical = 8.dp)
                .clearAndSetSemantics { },
            verticalArrangement = Arrangement.spacedBy(4.dp)
        ) {
            Text(text = name, style = MaterialTheme.typography.labelLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(
                text = tr("${building.memberCount} 名成员 · $blockName", "${building.memberCount} members · $blockName"),
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            if (building.working || building.pending) {
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    if (building.working) {
                        TownBadge(
                            text = tr("■ 有人工作", "■ Working"),
                            color = AppColors().semantic.success,
                            container = MaterialTheme.colorScheme.surfaceContainerHighest
                        )
                    }
                    if (building.pending) {
                        TownBadge(
                            text = tr("◆ 等待处理", "◆ Needs you"),
                            color = AppColors().semantic.warning,
                            container = AppColors().semantic.warningContainer
                        )
                    }
                }
            }
        }
    }
}

/** 文字徽标：1dp 同色边框，符号在前区分形状。 */
@Composable
private fun TownBadge(text: String, color: Color, container: Color) {
    Text(
        text = text,
        style = MaterialTheme.typography.labelSmall,
        color = color,
        maxLines = 1,
        modifier = Modifier
            .border(1.dp, color, RectangleShape)
            .background(container, RectangleShape)
            .padding(horizontal = 4.dp)
    )
}

/** 搜索结果里的一个 Bot：原生按钮，显示名字与角色，可读名称同文；触控区不小于 48dp，点按进私聊。 */
@Composable
private fun TownBotButton(bot: TeamHome.Entry, onClick: () -> Unit) {
    val role = bot.role?.takeIf { it.isNotEmpty() }
    Surface(
        shape = RectangleShape,
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
        modifier = Modifier
            .defaultMinSize(minWidth = 132.dp, minHeight = 48.dp)
            .clickable(onClickLabel = tr("打开私聊", "Open chat")) { onClick() }
            .semantics(mergeDescendants = true) { contentDescription = townBotLabel(bot.name, role) }
    ) {
        Column(
            modifier = Modifier
                .padding(horizontal = 10.dp, vertical = 8.dp)
                .clearAndSetSemantics { },
            verticalArrangement = Arrangement.spacedBy(4.dp)
        ) {
            Text(text = bot.name, style = MaterialTheme.typography.labelLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (role != null) {
                Text(
                    text = role,
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
        }
    }
}

/** 搜索没有命中：双语空态（关键字是用户的输入，原样显示、不翻译）。 */
@Composable
private fun TownSearchEmpty(query: String, modifier: Modifier = Modifier) {
    Text(
        text = tr("没有匹配「$query」的房间、街区或 Bot", "No rooms, blocks or bots match \"$query\""),
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = modifier.padding(10.dp)
    )
}

/**
 * 小镇全景叠层：每栋建筑一块招牌（横跨包围盒居中、贴在屋顶上方；只显示，对读屏隐藏、不接收指针）
 * 与一个透明热区（不小于 48dp、钳在画布内、按空间顺序排列；可读名称与列表按钮同文），点热区进入建筑。
 */
@Composable
private fun PixelTownOverlay(
    frame: PixelCameraFrame,
    canvasSize: IntSize,
    density: Float,
    layout: PixelFloorLayout,
    town: TownBlocks,
    onOpenRoom: (String, String) -> Unit,
    /** 点公告栏 / 日历牌热区（android-pixel-avatar t5）。 */
    onOpenBoard: (PixelTownBoard) -> Unit = {},
    /** 公告栏待处理总数（与面板列表同源），进热区的可读名称。 */
    inboxCount: Int = 0,
    /** 相邻提示要指的交互物（化身上下左右相邻时 core 选中的那一项）；null 不出提示。 */
    prompt: AvatarInteractable? = null,
    /** 点农场路牌热区（android-pixel-farm-growth t4）。 */
    onOpenFarm: () -> Unit = {},
    /** 点社区告示牌热区（android-pixel-farm-growth t5）。 */
    onOpenProjects: () -> Unit = {},
    /** 点广场信箱热区（android-pixel-farm-growth t6）。 */
    onOpenMailbox: () -> Unit = {}
) {
    val view = PixelView(
        cssW = canvasSize.width / density.toDouble(),
        cssH = canvasSize.height / density.toDouble(),
        dpr = density.toDouble()
    )
    val k = frame.scale / view.dpr
    val roomById = remember(layout) { layout.rooms.associateBy { it.roomId } }
    val buildings = remember(town, roomById) {
        town.blocks.flatMap { it.buildings }.mapNotNull { building -> roomById[building.roomId]?.let { building to it } }
    }
    val fallbackName = tr("房间", "Room")

    Box(modifier = Modifier.fillMaxSize()) {
        // 相邻提示（android-pixel-avatar t4）：只显示，排在招牌与建筑热区之下，不接收指针
        PixelAvatarPrompt(prompt, frame, density)
        // 招牌：只作视觉呈现，读屏信息由下方列表承载
        for ((building, room) in buildings) {
            val left = ((room.x * PIXEL_CAMERA_CELL_PX - frame.x) * k).toFloat()
            val top = ((room.y * PIXEL_CAMERA_CELL_PX - frame.y) * k).toFloat()
            val width = (room.width * PIXEL_CAMERA_CELL_PX * k).toFloat()
            if (width < TOWN_SIGN_MIN_WIDTH_DP || top < 0f || left > view.cssW || left + width < 0f) continue
            TownSign(
                name = building.name ?: fallbackName,
                count = tr("${building.memberCount} 名成员", "${building.memberCount} members"),
                modifier = Modifier.placeAnchor(left + width / 2f, top, anchorX = 0.5f, anchorY = 1f)
            )
        }
        // 建筑、公告栏与日历牌热区：同一裁剪（钳在画布内）与空间排序（y 升序、x 升序）
        val zones = ArrayList<TownZone>()
        for ((building, room) in buildings) {
            zones.add(
                TownZone(
                    row = room.y,
                    column = room.x,
                    rect = PixelCssRect(
                        x = (room.x * PIXEL_CAMERA_CELL_PX - frame.x) * k,
                        y = (room.y * PIXEL_CAMERA_CELL_PX - frame.y) * k,
                        width = room.width * PIXEL_CAMERA_CELL_PX * k,
                        height = room.height * PIXEL_CAMERA_CELL_PX * k
                    ),
                    label = townBuildingLabel(building.name ?: fallbackName, building.memberCount, building.working, building.pending),
                    action = tr("进入建筑", "Enter building")
                ) { onOpenRoom(building.floorId, building.roomId) }
            )
        }
        // 公告栏：广场开放区顶行居中两格，一个两格宽的热区；日历牌：顶行最右一格的单格热区（core 给位置，缺广场或宽度不足时没有）
        fun worldRect(rect: PixelRect) = PixelCssRect(
            x = (rect.x - frame.x) * k,
            y = (rect.y - frame.y) * k,
            width = rect.width * k,
            height = rect.height * k
        )
        bulletinBoardRect(layout)?.let { rect ->
            zones.add(
                TownZone(
                    row = rect.y / PIXEL_CAMERA_CELL_PX,
                    column = rect.x / PIXEL_CAMERA_CELL_PX,
                    rect = worldRect(rect),
                    label = bulletinBoardLabel(inboxCount),
                    action = tr("打开公告栏", "Open bulletin board")
                ) { onOpenBoard(PixelTownBoard.BULLETIN) }
            )
        }
        calendarBoardRect(layout)?.let { rect ->
            zones.add(
                TownZone(
                    row = rect.y / PIXEL_CAMERA_CELL_PX,
                    column = rect.x / PIXEL_CAMERA_CELL_PX,
                    rect = worldRect(rect),
                    label = calendarBoardLabel(),
                    action = tr("打开日历", "Open calendar")
                ) { onOpenBoard(PixelTownBoard.CALENDAR) }
            )
        }
        // 农场路牌：主路行最东格（core farmSignCell），单格热区；没有主路行时没有
        // 广场信箱（android-pixel-farm-growth t6）：开放区顶行倒数第二格（core mailboxCell），单格热区；缺省 / 冲突时没有
        val mailbox: Cell? = mailboxCell(layout)
        if (mailbox != null) {
            val px = PIXEL_CAMERA_CELL_PX
            zones.add(
                TownZone(
                    row = mailbox.y,
                    column = mailbox.x,
                    rect = worldRect(PixelRect(mailbox.x * px, mailbox.y * px, px, px)),
                    label = tr("广场信箱", "Town mailbox"),
                    action = tr("查看小镇日报", "Open town daily news"),
                    onClick = onOpenMailbox
                )
            )
        }
        // 社区告示牌（android-pixel-farm-growth t5）：广场最左上角（core projectBoardCell），单格热区；缺省不画不点
        val board: Cell? = projectBoardCell(layout)
        if (board != null) {
            val px = PIXEL_CAMERA_CELL_PX
            zones.add(
                TownZone(
                    row = board.y,
                    column = board.x,
                    rect = worldRect(PixelRect(board.x * px, board.y * px, px, px)),
                    label = tr("社区告示", "Community board"),
                    action = tr("查看社区告示", "View community board"),
                    onClick = onOpenProjects
                )
            )
        }
        val farmSign: Cell? = farmSignCell(layout)
        if (farmSign != null) {
            val px = PIXEL_CAMERA_CELL_PX
            zones.add(
                TownZone(
                    row = farmSign.y,
                    column = farmSign.x,
                    rect = worldRect(PixelRect(farmSign.x * px, farmSign.y * px, px, px)),
                    label = tr("农场路牌", "Farm sign"),
                    action = tr("进入农场", "Open farm"),
                    onClick = onOpenFarm
                )
            )
        }
        for (zone in zones.sortedWith(compareBy({ it.row }, { it.column }))) {
            val rect = zone.rect
            val x0 = max(0.0, rect.x)
            val y0 = max(0.0, rect.y)
            val x1 = min(view.cssW, rect.x + rect.width)
            val y1 = min(view.cssH, rect.y + rect.height)
            // 裁剪后不足 1 像素的点不中，也不留脱离画面的不可见热区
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

/** 小镇全景叠层里的一块透明热区：空间排序键（行、列）、画布 CSS 像素矩形、可读名称与动作。 */
private class TownZone(
    val row: Int,
    val column: Int,
    val rect: PixelCssRect,
    val label: String,
    val action: String,
    val onClick: () -> Unit
)

/** 建筑招牌：像素面板底板，两行（群名、成员数），单行截断；对读屏隐藏，不接收指针。 */
@Composable
private fun TownSign(name: String, count: String, modifier: Modifier = Modifier) {
    Column(
        modifier = modifier
            .pixelPanel()
            .widthIn(max = 112.dp)
            .clearAndSetSemantics { }
            .padding(horizontal = 4.dp, vertical = 2.dp),
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        Text(text = name, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis)
        Text(text = count, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

/** 没有动画时钟的拍（减少动态效果、时钟暂停后恢复）时的查钟间隔：一分钟。 */
private const val PIXEL_DAYLIGHT_CHECK_MS = 60_000L

/** 本机时钟 → 档位与季节：按系统时区折算本地小时与月份，规则仍在 core（phaseAtHour / seasonAtMonth）。 */
internal fun systemDaylightStateAt(nowMs: Long): DaylightState {
    val calendar = Calendar.getInstance()
    calendar.timeInMillis = nowMs
    return DaylightState(
        phase = phaseAtHour(calendar.get(Calendar.HOUR_OF_DAY).toDouble()),
        season = seasonAtMonth((calendar.get(Calendar.MONTH) + 1).toDouble())
    )
}

/**
 * 小镇全景的昼夜与季节状态（android-pixel-building t6，对齐 Electron 的 createDaylightTracker）：
 * - 动画时钟每一拍经 DaylightTracker 读一次注入时钟（可替换 [clock]），同一分钟最多重算一次；档位或季节变化才更新状态并重绘
 * - 页面不可见（时钟暂停）时不读钟、不重绘；减少动态效果时动画时钟不走，改由分钟定时器检查——档位或季节一变直接切，不做渐变
 * - 场景逻辑、布局、寻路与 golden 都不读时钟；建筑内部不随昼夜季节变色
 */
@Composable
internal fun rememberPixelDaylight(
    walkController: PixelWalkController,
    clock: DaylightClock = DaylightClock { System.currentTimeMillis() }
): DaylightState {
    val tracker = remember(clock) { DaylightTracker(clock, ::systemDaylightStateAt) }
    var state by remember(clock) { mutableStateOf(tracker.current()) }
    // 每拍检查：拍数一变就查一次（节流器保证同一分钟只重算一次）
    LaunchedEffect(tracker, walkController.animTick) {
        if (walkController.paused) return@LaunchedEffect
        tracker.tick()?.let { state = it }
    }
    // 减少动态效果或时钟暂停期间没有拍：按分钟定时检查；恢复可见后的第一次检查就切到当前档位
    LaunchedEffect(tracker, walkController.paused, walkController.reducedMotion) {
        if (!walkController.paused && !walkController.reducedMotion) return@LaunchedEffect
        while (true) {
            delay(PIXEL_DAYLIGHT_CHECK_MS)
            if (!walkController.paused) tracker.tick()?.let { state = it }
        }
    }
    return state
}
