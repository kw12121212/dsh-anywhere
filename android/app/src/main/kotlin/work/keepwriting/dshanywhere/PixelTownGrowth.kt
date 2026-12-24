package work.keepwriting.dshanywhere

import android.os.SystemClock
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.dialog
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import kotlinx.coroutines.delay
import work.keepwriting.core.Cell
import work.keepwriting.core.FriendshipTileAt
import work.keepwriting.core.FriendshipState
import work.keepwriting.core.I18n
import work.keepwriting.core.PIXEL_CAMERA_CELL_PX
import work.keepwriting.core.PixelCameraFrame
import work.keepwriting.core.PixelFloorLayout
import work.keepwriting.core.ResolvedProjectTile
import work.keepwriting.core.TownProject
import work.keepwriting.core.nextProject
import work.keepwriting.core.projectBoardCell
import work.keepwriting.core.projectProgress
import work.keepwriting.core.resolveProjectTiles
import work.keepwriting.core.unlockedProjects
import kotlin.math.cos
import kotlin.math.roundToInt
import kotlin.math.sin
import work.keepwriting.dshanywhere.ui.theme.AppColors

/**
 * 小镇成长显示（android-pixel-farm-growth t5，对齐 Electron PixelShell 的 growth 部分）：
 * - [townGrowthPaint] 给出项目瓦片与社区告示牌的绘制数据（供 drawPixelTownScene 的 growth 参数与 PixelTownView 使用）；
 * - [PixelProjectsDialog] 是 role=dialog 的只读像素面板（社区告示）；
 * - [PixelTownFireworks] 是首次解锁项目时在小镇全景播一次的像素烟花覆盖层（无焦点元素）；
 * - [FriendshipHearts] 是成员名片 / 私聊标题区的心数（心形图标 + n/10 文字，role=img）。
 * 新增文案全部经 I18n 中英双语；色值只取团队主题槽位与语义色；触控 ≥ 48dp。
 */

/** 社区告示牌的瓦片 id。 */
internal const val TOWN_TILE_PROJECT_BOARD = "town-project-board"

/** 烟花播放时长（毫秒）。 */
internal const val TOWN_FIREWORKS_MS = 1200L

/** 点亮路灯项目的瓦片 id（替换路灯格的 town-lamp）。 */
internal const val TOWN_TILE_LAMP_LIT = "town-lamp-lit"

/**
 * 小镇成长的绘制数据（返工 B2a：按落位分三组，对齐 Electron draw-town 的层序）：
 * - [groundTiles] 地面类项目（石板 / 喷泉 / 花坛 / 拱门）：地面之后、装饰与建筑之前，按表顺序同格后者覆盖前者；
 * - [lampCells] 点亮路灯的格：在季节装饰段替换路灯瓦片，沿用路灯调色板与光晕（不压暗、不盖光晕）；
 * - [signTiles] 金色招牌：画在对应建筑立面之后，不被建筑盖住。
 */
data class PixelTownGrowthPaint(
    val groundTiles: List<ResolvedProjectTile>,
    val lampCells: List<Cell>,
    val signTiles: List<ResolvedProjectTile>,
    val projectBoard: Cell?,
    val projectBoardTile: String = TOWN_TILE_PROJECT_BOARD,
    /** 广场开放区工位旁的好感度装饰（core openAreaFriendshipDecorations）。 */
    val decorations: List<FriendshipTileAt> = emptyList()
)

/** 按账本总数算出当前该画的项目瓦片（按落位分组）与社区告示牌；没有布局时只有空瓦片与无告示牌。 */
fun townGrowthPaint(
    projects: List<TownProject>,
    layout: PixelFloorLayout?,
    totalCompleted: Int,
    decorations: List<FriendshipTileAt> = emptyList()
): PixelTownGrowthPaint {
    val tiles = resolveProjectTiles(projects, layout, totalCompleted)
    return PixelTownGrowthPaint(
        groundTiles = tiles.filter { it.placement != "lamp-cells" && it.placement != "building-sign-rows" },
        lampCells = tiles.filter { it.placement == "lamp-cells" }.map { Cell(it.x, it.y) },
        signTiles = tiles.filter { it.placement == "building-sign-rows" },
        projectBoard = projectBoardCell(layout),
        decorations = decorations
    )
}

/** 广场信箱的绘制数据：格与瓦片（已读 town-mailbox / 未读 town-mailbox-flag，由 core mailboxTile 给出）。 */
data class PixelMailboxPaint(
    val cell: Cell,
    val tile: String = "town-mailbox"
)

/** 项目名的双语文案（沿用 Electron 的 nameKey）；未知键给通用占位，不显示原始 key。 */
internal fun townProjectName(project: TownProject): String = when (project.nameKey) {
    "townProjectFountain" -> tr("广场喷泉", "Plaza fountain")
    "townProjectSlabs" -> tr("主路石板", "Paved main road")
    "townProjectLamps" -> tr("点亮路灯", "Lit street lamps")
    "townProjectFlowerbeds" -> tr("广场花坛", "Plaza flowerbeds")
    "townProjectSigns" -> tr("金色招牌", "Golden signs")
    "townProjectArch" -> tr("镇口拱门", "Town gate arch")
    else -> tr("项目", "Project")
}

// ———————————————————————— 社区告示面板 ————————————————————————

/**
 * 社区告示（role=dialog，只读）：全镇累计完成任务数、已完成项目（名与门槛）、下一个未解锁项目与进度条
 * （progressbar 语义 + 可见「当前 / 门槛」文字）、全部完成 / 空态、说明「数值来自本机推算」。
 */
@Composable
internal fun PixelProjectsDialog(totalCompleted: Int, projects: List<TownProject>, onClose: () -> Unit) {
    val title = remember(I18n.lang) { tr("社区告示", "Community board") }
    val unlocked = remember(projects, totalCompleted) { unlockedProjects(projects, totalCompleted) }
    val next = remember(projects, totalCompleted) { nextProject(projects, totalCompleted) }
    val closeLabel = remember(I18n.lang) { tr("关闭", "Close") }
    val totalText = remember(totalCompleted, I18n.lang) { tr("全镇累计完成任务 $totalCompleted 个", "$totalCompleted tasks completed in town") }
    val completedHeading = remember(I18n.lang) { tr("已完成的项目", "Completed projects") }
    val emptyText = remember(I18n.lang) { tr("还没有完成的项目", "No projects completed yet") }
    val nextHeading = remember(I18n.lang) { tr("下一个项目", "Next project") }
    val allDone = remember(I18n.lang) { tr("所有项目已完成", "All projects completed") }
    val localNote = remember(I18n.lang) { tr("数值来自本机推算", "Figures are derived on this device") }
    Dialog(onDismissRequest = onClose, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(16.dp)
                .pixelPanel()
                .verticalScroll(rememberScrollState())
                .semantics {
                    dialog()
                    paneTitle = title
                }
        ) {
            Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(text = title, style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.onSurface, modifier = Modifier.weight(1f).padding(start = 8.dp, top = 6.dp, bottom = 6.dp))
                TextButton(onClick = onClose, modifier = Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)) {
                    Text(closeLabel)
                }
            }
            Text(text = totalText, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurface, modifier = Modifier.padding(horizontal = 12.dp, vertical = 4.dp))
            Text(text = completedHeading, style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurface, modifier = Modifier.padding(horizontal = 12.dp, vertical = 4.dp).semantics { heading() })
            if (unlocked.isEmpty()) {
                Text(text = emptyText, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(horizontal = 12.dp, vertical = 2.dp))
            }
            for (project in unlocked) {
                val name = townProjectName(project)
                val threshold = remember(project.threshold, I18n.lang) { tr("门槛 ${project.threshold}", "Threshold ${project.threshold}") }
                Text(text = "$name · $threshold", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurface, modifier = Modifier.padding(horizontal = 12.dp, vertical = 2.dp))
            }
            val progress = next?.let { projectProgress(it, totalCompleted) }
            if (next != null && progress != null) {
                val name = townProjectName(next)
                val fraction = if (progress.threshold == 0) 1f else progress.current.toFloat() / progress.threshold.toFloat()
                val progressAria = remember(name, I18n.lang) { tr("$name 的进度", "Progress of $name") }
                val progressText = remember(progress, I18n.lang) { tr("${progress.current} / ${progress.threshold}", "${progress.current} / ${progress.threshold}") }
                Text(text = nextHeading, style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurface, modifier = Modifier.padding(horizontal = 12.dp, vertical = 4.dp).semantics { heading() })
                Text(text = name, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurface, modifier = Modifier.padding(horizontal = 12.dp, vertical = 2.dp))
                Row(modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                    LinearProgressIndicator(
                        progress = { fraction },
                        modifier = Modifier
                            .weight(1f)
                            .height(8.dp)
                            .semantics {
                                contentDescription = progressAria
                                progressBarRangeInfo = ProgressBarRangeInfo(fraction, 0f..1f)
                            }
                    )
                    Spacer(Modifier.width(8.dp))
                    Text(text = progressText, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            } else if (projects.isNotEmpty()) {
                Text(text = allDone, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(horizontal = 12.dp, vertical = 4.dp))
            }
            Text(text = localNote, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(horizontal = 12.dp, vertical = 4.dp))
        }
    }
}

// ———————————————————————— 烟花覆盖层 ————————————————————————

/**
 * 像素烟花：每个新解锁项目的落位格上方向四周散开的两圈像素粒子，约 [TOWN_FIREWORKS_MS] 后由调用方移除。
 * 无焦点元素、不接收指针（清空语义），排在气泡层之前；调用方只在正常动效且当前为小镇全景时挂载。
 */
@Composable
internal fun PixelTownFireworks(
    anchors: List<Cell>,
    frame: PixelCameraFrame?,
    density: Float,
    onDone: () -> Unit
) {
    var startedAt by remember { mutableLongStateOf(0L) }
    // 自管动画状态：Canvas 的绘制 lambda 显式读 tick，静止场景才会逐帧重绘
    var tick by remember { mutableIntStateOf(0) }
    LaunchedEffect(Unit) {
        startedAt = SystemClock.elapsedRealtime()
        val end = startedAt + TOWN_FIREWORKS_MS
        while (SystemClock.elapsedRealtime() < end) {
            withFrameNanos { }
            tick += 1
        }
        onDone()
    }
    val resolvedFrame = frame ?: return
    if (anchors.isEmpty()) return
    val k = resolvedFrame.scale / density
    val palette = listOf(MaterialTheme.colorScheme.primary, AppColors().semantic.success, AppColors().semantic.warning)
    val particle = with(LocalDensity.current) { 3.dp.toPx() }
    Canvas(modifier = Modifier.fillMaxSize().clearAndSetSemantics { }) {
        // 在绘制 lambda 里读 tick：烟花按帧推进
        @Suppress("UNUSED_VARIABLE") val subscribed = tick
        val t = if (startedAt == 0L) 0f else ((SystemClock.elapsedRealtime() - startedAt).toFloat() / TOWN_FIREWORKS_MS).coerceIn(0f, 1f)
        val radius = t * 40.dp.toPx()
        for ((index, anchor) in anchors.withIndex()) {
            val cx = (((anchor.x + 0.5) * PIXEL_CAMERA_CELL_PX - resolvedFrame.x) * k).toFloat()
            val cy = (((anchor.y + 0.5) * PIXEL_CAMERA_CELL_PX - resolvedFrame.y) * k).toFloat() - 12.dp.toPx()
            val color = palette[index % palette.size]
            for (i in 0 until 12) {
                val angle = Math.toRadians((i * 30).toDouble())
                val px = cx + cos(angle).toFloat() * radius
                val py = cy + sin(angle).toFloat() * radius + t * t * 16.dp.toPx()
                val size = particle * (1f - 0.5f * t)
                drawRect(color = color.copy(alpha = 1f - t), topLeft = Offset(px - size / 2f, py - size / 2f), size = Size(size, size))
            }
        }
    }
}

// ———————————————————————— 心数 ————————————————————————

/** 一颗像素心的位图（5×4）：实心格为 true。 */
private val HEART_PIXELS = arrayOf(
    booleanArrayOf(false, true, true, false, true, true, false),
    booleanArrayOf(true, true, true, true, true, true, true),
    booleanArrayOf(false, true, true, true, true, true, false),
    booleanArrayOf(false, false, true, true, true, false, false)
)

/**
 * 心数（role=img，可读名「好感度：n/10 颗心」/「Affection: n/10 hearts」）：十颗像素心，实心为已得；右侧「n/10」文字。
 * 心形不只靠颜色：未得的心画轮廓格。Agent 不展示好感度（调用方传 null 即全部空心）。
 */
@Composable
internal fun FriendshipHearts(state: FriendshipState?, modifier: Modifier = Modifier, showText: Boolean = true) {
    val hearts = state?.hearts ?: 0
    val aria = remember(hearts, I18n.lang) { tr("好感度：$hearts/10 颗心", "Affection: $hearts/10 hearts") }
    val filled = MaterialTheme.colorScheme.primary
    val outline = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.35f)
    Row(
        modifier = modifier.semantics { role = Role.Image; contentDescription = aria },
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp)
    ) {
    Canvas(modifier = Modifier.size(width = 132.dp, height = 6.dp)) {
        val px = 1.5.dp.toPx()
        val heartW = 7 * px
        val gap = 3.dp.toPx()
        val heartH = 4 * px
        for (index in 0 until 10) {
            val x0 = index * (heartW + gap)
            for (row in HEART_PIXELS.indices) {
                for (col in 0 until 7) {
                    val cell = HEART_PIXELS[row][col]
                    val on = index < hearts
                    if (!cell) continue
                    drawRect(if (on) filled else outline, topLeft = Offset(x0 + col * px, row * px), size = Size(px, px))
                }
            }
        }
    }
    if (showText) {
        Text(text = "$hearts/10", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurface)
    }
    }
}

/** 成员名片 / 私聊标题用的两行：「一起完成的任务：N」「来往天数：N」；没有账本时为空。 */
@Composable
internal fun FriendshipLines(state: FriendshipState?, modifier: Modifier = Modifier) {
    if (state == null) return
    val completed = remember(state.completed, I18n.lang) { tr("一起完成的任务：${state.completed}", "Tasks completed together: ${state.completed}") }
    val days = remember(state.interactionDays, I18n.lang) { tr("来往天数：${state.interactionDays}", "Days interacted: ${state.interactionDays}") }
    val note = remember(I18n.lang) { tr("数值来自本机推算", "Figures are derived on this device") }
    Column(modifier = modifier) {
        Text(text = completed, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(text = days, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(text = note, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}
