using System.Globalization;

namespace Dsh.Core;

public sealed record PixelRect(int X, int Y, int Width, int Height);

public sealed record PixelCell(int X, int Y);

/// <summary>工位格：一个工位格只属于一个 botId（conflict-seat-exclusivity）。</summary>
public sealed record PixelSeat(string BotId, int X, int Y);

public sealed record PixelRoomBox(
    string RoomId,
    int X,
    int Y,
    int Width,
    int Height,
    PixelRect Interior,
    PixelCell Door,
    IReadOnlyList<PixelSeat> Seats);

public sealed record PixelCorridorColumn(int X, int YFrom, int YTo);

public sealed record PixelCorridorRow(int XFrom, int XTo, int Y);

public enum PixelCellKind : byte { Void, Wall, Floor, Door, Corridor, OpenFloor }

public enum PixelFurnitureKind : byte { Desk, Monitor }

public sealed record PixelFurniture(PixelFurnitureKind Kind, int X, int Y);

/// <summary>房间尺寸（layout-room-size）：成员数决定工位行数，进而决定内部尺寸与含外墙的包围盒尺寸。</summary>
public sealed record PixelRoomSize(
    int MemberCount, int SeatRows, int InteriorWidth, int InteriorHeight, int BoxWidth, int BoxHeight);

/// <summary>
/// 装箱、工位分配与访客位用到的规格参数，构造时一次性从场景规格读取（scene-spec-single-source）。
/// 规格把取值改成实现没跟上时构造失败。
/// </summary>
public sealed record PixelLayoutRules(
    int OriginX,
    int OriginY,
    int TileSize,
    int MinSeatRows,
    int SeatColumns,
    int SeatColumnStride,
    int SeatRowStride,
    int WallThickness,
    int CorridorWidth,
    int LeftCorridorX,
    int RowWidth,
    int FirstRowTop,
    int OpenAreaX,
    int OpenAreaY,
    int OpenWallThickness)
{
    public static PixelLayoutRules Read(PixelSceneSpec spec)
    {
        spec.Require("layout-room-order", "order", "room-id-codepoint-asc");
        spec.Require("layout-seat-assignment", "order", "bot-id-codepoint-asc");
        spec.Require("layout-row-height", "align", "top");
        spec.Require("layout-door", "wall", "bottom");
        spec.Require("layout-visitor-seats", "capacity", "interior-width");
        spec.Require("layout-visitor-seats", "order", "bot-id-codepoint-asc");
        spec.Require("layout-visitor-seats", "overflow", "queue-below-door");
        var corridorWidth = spec.Int("layout-row-packing", "corridorWidth");
        if (corridorWidth != spec.Int("layout-corridor", "corridorWidth"))
        {
            throw new PixelSceneSpecException("layout-row-packing 与 layout-corridor 的 corridorWidth 不一致");
        }
        return new PixelLayoutRules(
            OriginX: spec.Int("layout-grid-coordinates", "originX"),
            OriginY: spec.Int("layout-grid-coordinates", "originY"),
            TileSize: spec.Int("layout-grid-coordinates", "tileSize"),
            MinSeatRows: spec.Int("layout-room-size", "minSeatRows"),
            SeatColumns: spec.Int("layout-room-size", "seatColumns"),
            SeatColumnStride: spec.Int("layout-room-size", "seatColumnStride"),
            SeatRowStride: spec.Int("layout-room-size", "seatRowStride"),
            WallThickness: spec.Int("layout-room-size", "wallThickness"),
            CorridorWidth: corridorWidth,
            LeftCorridorX: spec.Int("layout-row-packing", "leftCorridorX"),
            RowWidth: spec.Int("layout-row-packing", "rowWidth"),
            FirstRowTop: spec.Int("layout-row-top", "firstRowTop"),
            OpenAreaX: spec.Int("layout-open-floor", "openAreaX"),
            OpenAreaY: spec.Int("layout-open-floor", "openAreaY"),
            OpenWallThickness: spec.Int("layout-open-floor", "wallThickness"));
    }

    /// <summary>
    /// 房间尺寸：工位行数取最小行数与按列数上取整的较大者；内部宽等于列数乘列步长加 1，
    /// 内部高等于行数乘行步长加 1；包围盒在内部四周各加一道外墙。
    /// </summary>
    public PixelRoomSize Measure(int memberCount)
    {
        var seatRows = Math.Max(MinSeatRows, (memberCount + SeatColumns - 1) / SeatColumns);
        var interiorWidth = SeatColumns * SeatColumnStride + 1;
        var interiorHeight = seatRows * SeatRowStride + 1;
        return new PixelRoomSize(
            memberCount,
            seatRows,
            interiorWidth,
            interiorHeight,
            interiorWidth + 2 * WallThickness,
            interiorHeight + 2 * WallThickness);
    }

    /// <summary>第 k 个座位（k 从 0 起）相对包围盒左上角的格偏移（layout-seat-assignment）。</summary>
    public PixelCell SeatOffset(int k) => new(
        WallThickness + 1 + (k % SeatColumns) * SeatColumnStride,
        WallThickness + 1 + (k / SeatColumns) * SeatRowStride);
}

/// <summary>
/// 一个楼层的格布局（scene-spec 的 layout 分区）：房间包围盒、门、工位、走廊与可走性。
/// 全部由规格参数与房间成员推出，不含视口或滚动位置（scale-visible-region）。
/// </summary>
public sealed class PixelFloorLayout
{
    private readonly PixelLayoutRules _rules;
    private readonly Dictionary<string, PixelRoomBox> _rooms;
    private readonly PixelCellKind[] _cells;
    private readonly int _openMemberCount;

    public string FloorId { get; }
    public int Width { get; }
    public int Height { get; }
    /// <summary>房间包围盒，按 roomId 码点升序（layout-room-order）。</summary>
    public IReadOnlyList<PixelRoomBox> Rooms { get; }
    public IReadOnlyList<PixelCorridorColumn> CorridorColumns { get; }
    public IReadOnlyList<PixelCorridorRow> CorridorRows { get; }
    /// <summary>开放工位区的开放区（无外墙）；有房间的楼层为 null。</summary>
    public PixelRect? OpenArea { get; }
    /// <summary>工位桌与显示器：只作装饰，不改变可走性（layout-walkable）。</summary>
    public IReadOnlyList<PixelFurniture> Furniture { get; }

    private PixelFloorLayout(
        PixelLayoutRules rules,
        string floorId,
        int width,
        int height,
        IReadOnlyList<PixelRoomBox> rooms,
        IReadOnlyList<PixelCorridorColumn> corridorColumns,
        IReadOnlyList<PixelCorridorRow> corridorRows,
        PixelRect? openArea,
        PixelCellKind[] cells,
        IReadOnlyList<PixelFurniture> furniture,
        int openMemberCount)
    {
        _rules = rules;
        _openMemberCount = openMemberCount;
        FloorId = floorId;
        Width = width;
        Height = height;
        Rooms = rooms;
        CorridorColumns = corridorColumns;
        CorridorRows = corridorRows;
        OpenArea = openArea;
        _cells = cells;
        _rooms = rooms.ToDictionary(r => r.RoomId, StringComparer.Ordinal);
        Furniture = furniture;
    }

    /// <summary>
    /// 按规格排布一个楼层：<paramref name="rooms"/> 是该层全部房间（顺序不限，内部按 roomId 码点升序处理），
    /// <paramref name="openAreaMembers"/> 是开放工位区里不属于任何房间的 Bot（已按码点升序）。
    /// </summary>
    public static PixelFloorLayout Build(
        PixelLayoutRules rules, string floorId, IReadOnlyList<PixelRoom> rooms, IReadOnlyList<string> openAreaMembers)
    {
        var ordered = rooms.OrderBy(r => r.RoomId, PixelCodepointComparer.Instance).ToList();
        var sizes = ordered.ToDictionary(r => r.RoomId, r => rules.Measure(r.Members.Count), StringComparer.Ordinal);

        // 装箱（layout-row-packing）：行内放不下下一间房时另起一行，已用宽度归零。
        var rows = new List<List<(PixelRoom Room, int X)>>();
        var current = new List<(PixelRoom Room, int X)>();
        var used = 0;
        foreach (var room in ordered)
        {
            var boxWidth = sizes[room.RoomId].BoxWidth;
            if (used > 0 && rules.LeftCorridorX + 1 + used + rules.CorridorWidth + boxWidth > rules.RowWidth)
            {
                rows.Add(current);
                current = [];
                used = 0;
            }
            current.Add((room, rules.LeftCorridorX + 1 + used));
            used += boxWidth + rules.CorridorWidth;
        }
        if (current.Count > 0) rows.Add(current);

        // 行高（layout-row-height）与楼层范围（layout-floor-bounds）。
        var rowHeights = rows.Select(row => row.Max(item => sizes[item.Room.RoomId].BoxHeight)).ToList();
        var roomFloorHeight = rowHeights.Sum(h => h + rules.CorridorWidth);
        var roomFloorWidth = rows.Count == 0 ? 0 : rows.Max(row => row.Max(item => item.X + sizes[item.Room.RoomId].BoxWidth));
        var floorWidth = Math.Max(rules.OpenAreaX, roomFloorWidth);
        var floorHeight = roomFloorHeight;

        // 开放区（layout-open-floor）：没有房间时就在规格登记的左上角。未归组的房间也落在这一层时
        // （model-room-floor-by-section-id），开放区排在房间行与其下方走廊之后，房间与开放区同层并存。
        PixelRect? openArea = null;
        if (rooms.Count == 0 || openAreaMembers.Count > 0)
        {
            var openSize = rules.Measure(openAreaMembers.Count);
            openArea = new PixelRect(
                rules.OpenAreaX,
                rows.Count > 0 ? roomFloorHeight : rules.OpenAreaY,
                openSize.InteriorWidth,
                openSize.InteriorHeight);
            floorWidth = Math.Max(floorWidth, openArea.X + openArea.Width);
            floorHeight = Math.Max(floorHeight, openArea.Y + openArea.Height);
        }

        var cells = new PixelCellKind[floorWidth * floorHeight];
        var boxes = new List<PixelRoomBox>();
        var furniture = new List<PixelFurniture>();
        var columns = new List<PixelCorridorColumn>();
        var corridorRows = new List<PixelCorridorRow>();
        var rowTop = rules.FirstRowTop;
        foreach (var (row, rowIndex) in rows.Select((row, index) => (row, index)))
        {
            var rowHeight = rowHeights[rowIndex];
            foreach (var (room, x) in row)
            {
                var size = sizes[room.RoomId];
                var interior = new PixelRect(
                    x + rules.WallThickness,
                    rowTop + rules.WallThickness,
                    size.InteriorWidth,
                    rowHeight - 2 * rules.WallThickness);
                Fill(cells, floorWidth, x, rowTop, size.BoxWidth, rowHeight, PixelCellKind.Wall);
                Fill(cells, floorWidth, interior.X, interior.Y, interior.Width, interior.Height, PixelCellKind.Floor);
                // 门开在底边外墙上（layout-door）。
                var door = new PixelCell(x + rules.WallThickness + (size.InteriorWidth - 1) / 2, rowTop + rowHeight - 1);
                Set(cells, floorWidth, door.X, door.Y, PixelCellKind.Door);
                var seats = new List<PixelSeat>(room.Members.Count);
                for (var k = 0; k < room.Members.Count; k++)
                {
                    var offset = rules.SeatOffset(k);
                    seats.Add(new PixelSeat(room.Members[k], x + offset.X, rowTop + offset.Y));
                    furniture.Add(new PixelFurniture(PixelFurnitureKind.Desk, x + offset.X, rowTop + offset.Y));
                    furniture.Add(new PixelFurniture(PixelFurnitureKind.Monitor, x + offset.X + 1, rowTop + offset.Y));
                }
                boxes.Add(new PixelRoomBox(room.RoomId, x, rowTop, size.BoxWidth, rowHeight, interior, door, seats));
            }

            // 行内相邻房间之间的走廊列（y 覆盖该行的行高）。
            for (var i = 1; i < row.Count; i++)
            {
                var from = row[i - 1].X + sizes[row[i - 1].Room.RoomId].BoxWidth;
                var to = row[i].X - 1;
                for (var columnX = from; columnX <= to; columnX++)
                {
                    Fill(cells, floorWidth, columnX, rowTop, 1, rowHeight, PixelCellKind.Corridor);
                    columns.Add(new PixelCorridorColumn(columnX, rowTop, rowTop + rowHeight - 1));
                }
            }

            // 每行下方的走廊行（x 从左走廊列到该行最右房间包围盒的右边界）。
            var rightmost = row.Max(item => item.X + sizes[item.Room.RoomId].BoxWidth) - 1;
            Fill(cells, floorWidth, rules.LeftCorridorX, rowTop + rowHeight, rightmost - rules.LeftCorridorX + 1, rules.CorridorWidth, PixelCellKind.Corridor);
            for (var offsetY = 0; offsetY < rules.CorridorWidth; offsetY++)
            {
                corridorRows.Add(new PixelCorridorRow(rules.LeftCorridorX, rightmost, rowTop + rowHeight + offsetY));
            }
            rowTop += rowHeight + rules.CorridorWidth;
        }
        if (rows.Count > 0)
        {
            // 左走廊列覆盖房间区的整个高度（layout-corridor）。
            Fill(cells, floorWidth, rules.LeftCorridorX, 0, 1, roomFloorHeight, PixelCellKind.Corridor);
            columns.Insert(0, new PixelCorridorColumn(rules.LeftCorridorX, 0, roomFloorHeight - 1));
        }

        if (openArea is { } area)
        {
            Fill(cells, floorWidth, area.X, area.Y, area.Width, area.Height, PixelCellKind.OpenFloor);
            for (var k = 0; k < openAreaMembers.Count; k++)
            {
                var seatX = area.X + rules.OpenWallThickness + 1 + (k % rules.SeatColumns) * rules.SeatColumnStride;
                var seatY = area.Y + rules.OpenWallThickness + 1 + (k / rules.SeatColumns) * rules.SeatRowStride;
                furniture.Add(new PixelFurniture(PixelFurnitureKind.Desk, seatX, seatY));
                furniture.Add(new PixelFurniture(PixelFurnitureKind.Monitor, seatX + 1, seatY));
            }
        }

        return new PixelFloorLayout(
            rules, floorId, floorWidth, floorHeight, boxes, columns, corridorRows, openArea, cells, furniture, openAreaMembers.Count);
    }
    private static void Fill(PixelCellKind[] cells, int floorWidth, int x, int y, int width, int height, PixelCellKind kind)
    {
        for (var row = y; row < y + height; row++)
        {
            for (var column = x; column < x + width; column++)
            {
                Set(cells, floorWidth, column, row, kind);
            }
        }
    }

    private static void Set(PixelCellKind[] cells, int floorWidth, int x, int y, PixelCellKind kind)
    {
        if (x < 0 || y < 0 || x >= floorWidth || (long)y * floorWidth + x >= cells.Length) return;
        cells[y * floorWidth + x] = kind;
    }

    public PixelCellKind CellKind(int x, int y)
    {
        if (x < 0 || y < 0 || x >= Width || y >= Height) return PixelCellKind.Void;
        return _cells[y * Width + x];
    }

    /// <summary>可走性（layout-walkable）：房间内部格、门格、走廊格与开放区格可走，外墙与楼层范围外不可走。</summary>
    public bool IsWalkable(int x, int y) => CellKind(x, y) is not (PixelCellKind.Void or PixelCellKind.Wall);

    public PixelRoomBox? Room(string roomId) => _rooms.TryGetValue(roomId, out var box) ? box : null;

    /// <summary>成员工位：工位按成员顺序固定分配，一个工位格只属于一个 botId。</summary>
    public PixelSeat? SeatOf(string roomId, string botId) =>
        Room(roomId) is { } box ? box.Seats.FirstOrDefault(seat => seat.BotId == botId) : null;

    /// <summary>
    /// 访客位（layout-visitor-seats）：房间内部最上一行按 x 递增依次占用；访客数超过内部宽时，
    /// 超出部分在走廊行上从门格正下方起按 x 递增排队等待。
    /// </summary>
    public PixelCell? VisitorCell(string roomId, int index)
    {
        if (index < 0 || Room(roomId) is not { } box) return null;
        if (index < box.Interior.Width) return new PixelCell(box.Interior.X + index, box.Interior.Y);
        var queue = new PixelCell(box.Door.X + (index - box.Interior.Width), box.Door.Y + 1);
        return IsWalkable(queue.X, queue.Y) ? queue : null;
    }

    /// <summary>开放区的第 index 个座位（与成员工位同一套座位规则）；不是开放区楼层或越过成员数时为 null。</summary>
    public PixelCell? OpenAreaSeat(int index)
    {
        if (index < 0 || index >= _openMemberCount || OpenArea is not { } area) return null;
        var seat = new PixelCell(
            area.X + _rules.OpenWallThickness + 1 + (index % _rules.SeatColumns) * _rules.SeatColumnStride,
            area.Y + _rules.OpenWallThickness + 1 + (index / _rules.SeatColumns) * _rules.SeatRowStride);
        return IsWalkable(seat.X, seat.Y) ? seat : null;
    }
}

/// <summary>把楼层布局编码为期望快照同形的 JSON 值（结构比较，键序不携带语义）。</summary>
public static class PixelLayoutJson
{
    public static DshJsonValue Encode(PixelFloorLayout layout)
    {
        var rooms = layout.Rooms.Select(room => PixelJson.Obj(
            PixelJson.Pair("roomId", PixelJson.Str(room.RoomId)),
            PixelJson.Pair("x", PixelJson.Num(room.X)),
            PixelJson.Pair("y", PixelJson.Num(room.Y)),
            PixelJson.Pair("width", PixelJson.Num(room.Width)),
            PixelJson.Pair("height", PixelJson.Num(room.Height)),
            PixelJson.Pair("interior", Rect(room.Interior)),
            PixelJson.Pair("door", Cell(room.Door)),
            PixelJson.Pair("seats", PixelJson.Arr(room.Seats.Select(seat => PixelJson.Obj(
                PixelJson.Pair("botId", PixelJson.Str(seat.BotId)),
                PixelJson.Pair("x", PixelJson.Num(seat.X)),
                PixelJson.Pair("y", PixelJson.Num(seat.Y)))).ToArray()))));
        var columns = layout.CorridorColumns.Select(column => PixelJson.Obj(
            PixelJson.Pair("x", PixelJson.Num(column.X)),
            PixelJson.Pair("yFrom", PixelJson.Num(column.YFrom)),
            PixelJson.Pair("yTo", PixelJson.Num(column.YTo))));
        var rows = layout.CorridorRows.Select(row => PixelJson.Obj(
            PixelJson.Pair("xFrom", PixelJson.Num(row.XFrom)),
            PixelJson.Pair("xTo", PixelJson.Num(row.XTo)),
            PixelJson.Pair("y", PixelJson.Num(row.Y))));
        return PixelJson.Obj(
            PixelJson.Pair("floorId", PixelJson.Str(layout.FloorId)),
            PixelJson.Pair("floorWidth", PixelJson.Num(layout.Width)),
            PixelJson.Pair("floorHeight", PixelJson.Num(layout.Height)),
            PixelJson.Pair("rooms", PixelJson.Arr(rooms.ToArray())),
            PixelJson.Pair("corridorColumns", PixelJson.Arr(columns.ToArray())),
            PixelJson.Pair("corridorRows", PixelJson.Arr(rows.ToArray())));
    }

    private static DshJsonValue Rect(PixelRect rect) => PixelJson.Obj(
        PixelJson.Pair("x", PixelJson.Num(rect.X)),
        PixelJson.Pair("y", PixelJson.Num(rect.Y)),
        PixelJson.Pair("width", PixelJson.Num(rect.Width)),
        PixelJson.Pair("height", PixelJson.Num(rect.Height)));

    private static DshJsonValue Cell(PixelCell cell) => PixelJson.Obj(
        PixelJson.Pair("x", PixelJson.Num(cell.X)),
        PixelJson.Pair("y", PixelJson.Num(cell.Y)));

}

/// <summary>像素场景侧拼 JSON 值的小工具（期望快照比较与诊断输出用）。</summary>
public static class PixelJson
{
    public static DshJsonObject Obj(params KeyValuePair<string, DshJsonValue>[] pairs) => new(pairs);

    public static KeyValuePair<string, DshJsonValue> Pair(string key, DshJsonValue value) => new(key, value);

    public static DshJsonValue Str(string value) => new DshJsonString(value);

    public static DshJsonValue Num(int value) => new DshJsonNumber(value.ToString(CultureInfo.InvariantCulture));

    public static DshJsonValue Arr(params DshJsonValue[] items) => new DshJsonArray(items);
}
