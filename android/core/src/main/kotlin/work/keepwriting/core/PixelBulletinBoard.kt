package work.keepwriting.core

/**
 * 公告栏（pixel-office-bulletin-board）的纯逻辑：对齐 Electron src/renderer/pixel/bulletin-board.ts。
 * 公告栏是广场开放区顶行居中的两格：位置只由布局的广场开放区决定，瓦片只有「空白板 / 贴纸张」两套；
 * 只读布局，不改格子、可走性与寻路；参与相邻格交互登记（与村民同一套登记表）。
 */

/** 相邻提示词条 id：查看公告栏。 */
const val AVATAR_PROMPT_BULLETIN = "avatarBulletin"

/** 公告栏两格的左右半瓦片 id（帧清单 images 的 id）。 */
val BULLETIN_TILES_BLANK = "town-bulletin-left" to "town-bulletin-right"
val BULLETIN_TILES_PAPERS = "town-bulletin-papers-left" to "town-bulletin-papers-right"

/**
 * 公告栏两格：镇中心广场开放区顶行居中两格——x = openArea.x + floor((openArea.width − 2) / 2)、y = openArea.y，第二格在右邻。
 * 布局缺（没有像素场景）或广场宽小于 2 时没有公告栏（空列表）。
 */
fun bulletinBoardCells(layout: PixelFloorLayout?): List<Cell> {
    val area = layout?.openArea ?: return emptyList()
    if (area.width < 2) return emptyList()
    val x = area.x + Math.floorDiv(area.width - 2, 2)
    return listOf(Cell(x, area.y), Cell(x + 1, area.y))
}

/** 公告栏两格的左右半瓦片 id：有待处理项贴纸张，否则空白板。 */
fun bulletinBoardTiles(pending: Boolean): Pair<String, String> =
    if (pending) BULLETIN_TILES_PAPERS else BULLETIN_TILES_BLANK

/** 公告栏两格的世界像素矩形（两格宽、一格高）；没有公告栏时为 null。 */
fun bulletinBoardRect(layout: PixelFloorLayout?): PixelRect? {
    val first = bulletinBoardCells(layout).firstOrNull() ?: return null
    return PixelRect(
        x = first.x * PIXEL_CAMERA_CELL_PX,
        y = first.y * PIXEL_CAMERA_CELL_PX,
        width = 2 * PIXEL_CAMERA_CELL_PX,
        height = PIXEL_CAMERA_CELL_PX
    )
}

/**
 * 化身相邻交互物（复用 player-avatar 的通用登记表）：公告栏两格各一项，站在任一半的上下左右相邻格都出提示，
 * 提示 [AVATAR_PROMPT_BULLETIN]、动作与热区同为打开公告栏面板。没有公告栏时为空列表。
 */
fun bulletinBoardInteractables(layout: PixelFloorLayout?): List<AvatarInteractable> =
    bulletinBoardCells(layout).mapIndexed { index, cell ->
        AvatarInteractable(
            id = if (index == 0) "bulletin-board-left" else "bulletin-board-right",
            cell = cell,
            prompt = AVATAR_PROMPT_BULLETIN,
            action = AvatarAction.OpenBulletin
        )
    }

/** 待处理项种类 → 像素图标名（与收件箱的 kind 同一套种类 id）；未知名回退「需要你」图标。 */
fun pendingKindIcon(kind: String): String = when (kind) {
    "question", "approval", "secret", "connector", "learning", "browser" -> kind
    else -> "needsyou"
}
