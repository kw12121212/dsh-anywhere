package work.keepwriting.core

/**
 * 农场地图几何（pixel-town-farm-map，对齐 Electron src/renderer/pixel/farm-map.ts）：渲染侧的确定性规则，
 * 不进场景规格与 golden，也不改小镇布局、可走性与寻路。纯逻辑：当前时刻全部来自已入库的 buildFarmCrops 输出。
 *
 * 坐标是农场自有网格的格坐标（一格 16 源像素），与小镇布局互不相干；绘制方按 [buildFarmLayout] 的结果用图集瓦片绘制。
 */
data class FarmRect(val x: Int, val y: Int, val width: Int, val height: Int)

// —— 入口路牌 ——

/**
 * 小镇全景东侧主路行最东格：第一条走廊行（corridorRows[0]，主路行）的 xTo。
 * 没有走廊行，或该格落在小镇范围外时返回 null（不画路牌、不生成热区）。
 */
fun farmSignCell(layout: PixelFloorLayout): Cell? {
    val row = layout.corridorRows.firstOrNull() ?: return null
    val x = row.xTo
    val y = row.y
    if (x < 0 || y < 0 || x >= layout.width || y >= layout.height) return null
    return Cell(x, y)
}

// —— 垄序：同 pixel-town-scene-spec 的建筑顺序 ——

/**
 * 建筑顺序（roomId 序列）：街区顺序取 [townBlockOrder]（未归组房间所在的开放工位区在前，再按 state.sections 顺序），
 * 街区内按 roomId 码点升序。与 [buildingIndexMap] 同一口径。
 * 不能直接用 layout.rooms：layoutTown 把它按 roomId 全局排序，房间跨街区时与建筑顺序不同。
 */
fun farmBuildingOrder(model: SceneModel): List<String> {
    val blocks = townBlockOrder(model.floors.map { it.floorId }, model.rooms, model.openFloorId)
    val ordered = ArrayList<String>()
    for (blockId in blocks) {
        val roomIds = model.rooms.filter { it.floorId == blockId }.map { it.roomId }
        ordered.addAll(roomIds.sortedWith(::codepointCompare))
    }
    return ordered
}

/**
 * 按建筑顺序排列各群垄。order 是 [farmBuildingOrder] 的结果；空 tasks 的群仍保留一垄。
 * 建筑顺序里没有、但小镇布局里有的房间（模型与布局不一致时的防御）按 roomId 码点升序排在已知建筑之后；
 * 两者都没有的额外房间按输入顺序追加。输出的是输入里的同一批对象（不复制、不改输入）。
 */
fun orderedFarmPlots(layout: PixelFloorLayout, farm: FarmCrops, order: List<String>): List<FarmPlot> {
    val byRoom = HashMap<String, MutableList<Int>>()
    for ((index, plot) in farm.plots.withIndex()) byRoom.getOrPut(plot.roomId) { ArrayList() }.add(index)
    val placed = BooleanArray(farm.plots.size)
    val out = ArrayList<FarmPlot>()
    fun take(roomId: String) {
        for (index in byRoom[roomId] ?: emptyList()) {
            if (placed[index]) continue
            placed[index] = true
            out.add(farm.plots[index])
        }
    }
    for (roomId in order) take(roomId)
    val ordered = order.toHashSet()
    val layoutOnly = layout.rooms.map { it.roomId }.filter { it !in ordered }.sortedWith(::codepointCompare)
    for (roomId in layoutOnly) take(roomId)
    for ((index, plot) in farm.plots.withIndex()) {
        if (placed[index]) continue
        placed[index] = true
        out.add(plot)
    }
    return out
}

// —— 确定性几何 ——

/** 农舍所在的行；出货箱与农舍隔一格走道。 */
const val FARM_HOUSE_ROW = 0
const val FARM_GARDEN_ROW = 1
/** 农舍行、菜园行之后的走道行数；群垄从下一行起每群一行。 */
const val FARM_WALK_ROWS = 1
/** 第一条群垄所在的行：农舍行、菜园行、走道之后。 */
const val FARM_FIRST_PLOT_ROW = FARM_GARDEN_ROW + FARM_WALK_ROWS + 1
/**
 * 每条群垄占的行数（pixel-town-harvest）：垄行本身加其后一行可通行草地走道，最后一条垄后也留；
 * 走道让任一作物上方都有可站立的相邻格，农场化身才能走到成熟作物旁收获。
 */
const val FARM_PLOT_STRIDE = 2
/** 地图至少 8 格宽、菜园土垄至少 4 格长：空农场也画得出固定景物。 */
const val FARM_MIN_WIDTH = 8
const val FARM_GARDEN_MIN_LENGTH = 4
/** 空农场的那条空田土垄的长度。 */
const val FARM_EMPTY_FIELD_LENGTH = 6
/** 取景向四周多留的边距（格），与小镇取景的 1 格边距一致。 */
const val FARM_FRAMING_PAD = 1
/** 一格的边长（源像素），与相机口径一致。 */
const val FARM_CELL_PX = 16

/** 一条群垄的几何：垄头木牌、土垄上的作物与垄末果树。 */
data class FarmPlotRow(
    val roomId: String,
    val y: Int,
    /** 垄头木牌。 */
    val sign: Cell,
    /** 土垄格：作物格在前，果树格在末（有树时）。 */
    val soil: List<Cell>,
    /** 每株作物一格，与 plot.crops 同序、连续排列。 */
    val crops: List<Cell>,
    /** 垄末果树；没有目标树时为 null。 */
    val tree: Cell?,
    /** 垄长（格）：木牌 1 格 + 作物数 + 果树 1 格（有树时）。 */
    val length: Int
)

/** 私聊菜园行：固定在农舍下一行，从最左格起连续排列。 */
data class FarmGardenRow(
    val y: Int,
    val soil: List<Cell>,
    val crops: List<Cell>
)

data class FarmLayout(
    /** 地图尺寸（格）：宽度随最长一垄与菜园增长，高度按垄数增长。 */
    val width: Int,
    val height: Int,
    val house: Cell,
    val bin: Cell,
    val garden: FarmGardenRow,
    /** 已按建筑顺序排好；空 tasks 的群也有一垄。 */
    val plots: List<FarmPlotRow>,
    /** 没有任何作物与果树时的那条空田土垄；否则为 null。 */
    val emptyField: List<Cell>?,
    /** 取景矩形（世界格），含 1 格边距。 */
    val framing: FarmRect
)

/**
 * 农场的确定性几何。垄序由 order 给定（[farmBuildingOrder] → [orderedFarmPlots]）：
 * 农舍在 (0,0)、出货箱在 (2,0)，私聊菜园固定在第 1 行，群垄从第 3 行起每群一垄、每垄占两行——垄头木牌、作物连续一格一株、
 * 有果树时在垄末；垄行之后（包括最后一条垄之后）各留一行可通行草地走道，空田位于全部垄与走道之后。
 * 垄长随作物数增长并撑宽地图（宽度只随最长垄），高度随垄数与走道增长；没有任何作物与果树时画一条空田土垄，固定景物照旧。
 */
fun buildFarmLayout(layout: PixelFloorLayout, farm: FarmCrops, order: List<String>): FarmLayout {
    val plots = orderedFarmPlots(layout, farm, order)
    val firstPlotRow = FARM_FIRST_PLOT_ROW

    val gardenLength = maxOf(farm.garden.size, FARM_GARDEN_MIN_LENGTH)
    val garden = FarmGardenRow(
        y = FARM_GARDEN_ROW,
        soil = List(gardenLength) { Cell(it, FARM_GARDEN_ROW) },
        crops = farm.garden.mapIndexed { i, _ -> Cell(i, FARM_GARDEN_ROW) }
    )

    val rows = plots.mapIndexed { index, plot ->
        val y = firstPlotRow + index * FARM_PLOT_STRIDE
        val crops = plot.crops.mapIndexed { i, _ -> Cell(1 + i, y) }
        val tree = plot.tree?.let { Cell(1 + plot.crops.size, y) }
        val soil = if (tree == null) crops else crops + tree
        FarmPlotRow(
            roomId = plot.roomId,
            y = y,
            sign = Cell(0, y),
            soil = soil,
            crops = crops,
            tree = tree,
            length = 1 + plot.crops.size + (if (tree == null) 0 else 1)
        )
    }

    val empty = farm.plots.all { it.crops.isEmpty() && it.tree == null } && farm.garden.isEmpty()
    // 空田画在全部群垄及其走道之后，不与空群的垄重叠。
    val emptyFieldRow = firstPlotRow + rows.size * FARM_PLOT_STRIDE
    val emptyField = if (empty) List(FARM_EMPTY_FIELD_LENGTH) { Cell(it, emptyFieldRow) } else null

    val longest = maxOf(gardenLength, rows.maxOfOrNull { it.length } ?: 0, emptyField?.size ?: 0)
    val width = maxOf(FARM_MIN_WIDTH, longest + 1)
    val height = firstPlotRow + rows.size * FARM_PLOT_STRIDE + (if (emptyField == null) 0 else 1)
    return FarmLayout(
        width = width,
        height = height,
        house = Cell(0, FARM_HOUSE_ROW),
        bin = Cell(2, FARM_HOUSE_ROW),
        garden = garden,
        plots = rows,
        emptyField = emptyField,
        framing = FarmRect(
            x = -FARM_FRAMING_PAD,
            y = -FARM_FRAMING_PAD,
            width = width + 2 * FARM_FRAMING_PAD,
            height = height + 2 * FARM_FRAMING_PAD
        )
    )
}

// —— 瓦片映射 ——

/** 作物瓦片：按形态取 farm-crop-{species}-{form}；发黄与枯萎是通用片，不分种类。 */
fun cropTileId(crop: FarmCrop): String =
    if (isGenericCropForm(crop.form)) "farm-crop-${crop.form}" else "farm-crop-${crop.species}-${crop.form}"

/** 果树瓦片：四档各一片。 */
fun treeTileId(form: String): String = "farm-tree-$form"

/** 作物是否用通用片（发黄、枯萎）。 */
fun isGenericCropForm(form: String): Boolean = form == "yellowing" || form == "withered"

/** 取景矩形换算成源像素，供相机与绘制共用。 */
fun farmFramingPx(layout: FarmLayout): FarmRect = FarmRect(
    x = layout.framing.x * FARM_CELL_PX,
    y = layout.framing.y * FARM_CELL_PX,
    width = layout.framing.width * FARM_CELL_PX,
    height = layout.framing.height * FARM_CELL_PX
)
