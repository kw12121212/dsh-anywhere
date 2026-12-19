/**
 * 好感度纯逻辑（pixel-town-friendship）：只读账本 byBot 推算每个 Bot 的心数与已解锁的工位旁装饰。
 * 无 DOM / node / Electron / 墙钟 / 随机 / 日志 / 可见中文；不另存状态、不衰减。
 */
import type { Cell, Rect, RoomBox, Seat } from '../../main/scene/layout'

/** 每完成一个任务加的点数。 */
export const FRIENDSHIP_POINTS_PER_TASK = 2
/** 每个往来日加的点数。 */
export const FRIENDSHIP_POINTS_PER_INTERACTION_DAY = 1
/** 每颗心需要的点数。 */
export const FRIENDSHIP_POINTS_PER_HEART = 10
/** 心数上限。 */
export const FRIENDSHIP_MAX_HEARTS = 10

export type FriendshipDecorationId = 'plant' | 'frame' | 'lamp' | 'trophy' | 'rug'

export interface FriendshipDecoration {
  readonly hearts: number
  readonly id: FriendshipDecorationId
  readonly tile: string
}

/** 五档装饰：达到某档心数解锁该档，累计（达到高档位时低档位一并解锁）。 */
export const FRIENDSHIP_DECORATIONS: readonly FriendshipDecoration[] = [
  { hearts: 2, id: 'plant', tile: 'friend-plant' },
  { hearts: 4, id: 'frame', tile: 'friend-frame' },
  { hearts: 6, id: 'lamp', tile: 'friend-lamp' },
  { hearts: 8, id: 'trophy', tile: 'friend-trophy' },
  { hearts: 10, id: 'rug', tile: 'friend-rug' }
]

export interface FriendshipState {
  readonly botId: string
  readonly completed: number
  readonly interactionDays: number
  readonly points: number
  readonly hearts: number
  readonly decorations: readonly string[]
}

/** 账本里单个 Bot 的计数形状（与 town-ledger 的 LedgerBot 同构，这里只做结构类型、不 import 运行时）。 */
export interface FriendshipLedgerBot {
  readonly completed?: unknown
  readonly interactionDays?: unknown
}
export interface FriendshipLedger {
  readonly byBot?: Readonly<Record<string, FriendshipLedgerBot>> | unknown
}

/** 相对家工位格的装饰偏移：盆栽在工位下方两格、相框在右下两格、灯在下方三格、奖杯在右下三格、地毯在工位本格。 */
const DECORATION_OFFSETS: Readonly<Record<FriendshipDecorationId, readonly [number, number]>> = {
  plant: [0, 2],
  frame: [1, 2],
  lamp: [0, 3],
  trophy: [1, 3],
  rug: [0, 0]
}

/** 非负有限整数；其它（非数值、NaN、无穷、负数、小数）按 0 / 向下取整。 */
export function sanitizeCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.floor(Math.max(value, 0)) : 0
}

/** 心数 = min(10, floor((完成任务 × 2 + 往来日) / 10))。 */
export function heartCount(completed: unknown, interactionDays: unknown): number {
  const points = sanitizeCount(completed) * FRIENDSHIP_POINTS_PER_TASK + sanitizeCount(interactionDays) * FRIENDSHIP_POINTS_PER_INTERACTION_DAY
  return Math.min(FRIENDSHIP_MAX_HEARTS, Math.floor(points / FRIENDSHIP_POINTS_PER_HEART))
}

/** 达到某档心数时累计解锁的全部装饰 tile id（按档位升序）。 */
export function unlockedDecorations(hearts: number): readonly string[] {
  const count = sanitizeCount(hearts)
  return FRIENDSHIP_DECORATIONS.filter((decoration) => decoration.hearts <= count).map((decoration) => decoration.tile)
}

/** 单个 Bot 的好感度：账本 byBot 缺失 / 畸形按 0。 */
export function friendshipOf(ledger: FriendshipLedger | null | undefined, botId: string): FriendshipState {
  const byBot = (ledger ?? {}).byBot
  const entry = typeof byBot === 'object' && byBot !== null ? (byBot as Record<string, FriendshipLedgerBot>)[botId] : undefined
  const completed = sanitizeCount(entry?.completed)
  const interactionDays = sanitizeCount(entry?.interactionDays)
  const points = completed * FRIENDSHIP_POINTS_PER_TASK + interactionDays * FRIENDSHIP_POINTS_PER_INTERACTION_DAY
  const hearts = heartCount(completed, interactionDays)
  return { botId, completed, interactionDays, points, hearts, decorations: unlockedDecorations(hearts) }
}

/** 全部 Bot 的好感度（botId 码点升序）。 */
export function friendshipStates(ledger: FriendshipLedger | null | undefined): FriendshipState[] {
  const byBot = (ledger ?? {}).byBot
  const ids = typeof byBot === 'object' && byBot !== null ? Object.keys(byBot).sort(codepointCompare) : []
  return ids.map((botId) => friendshipOf(ledger, botId))
}

/** botId → 心数（静态签名与绘制都用这份）。 */
export function friendshipHearts(ledger: FriendshipLedger | null | undefined): ReadonlyMap<string, number> {
  return new Map(friendshipStates(ledger).map((state) => [state.botId, state.hearts] as const))
}

/** 画面签名：botId 码点序拼 `botId:hearts`，以 `|` 连接；空表为空串。 */
export function friendshipSignature(hearts: ReadonlyMap<string, number>): string {
  return [...hearts.entries()]
    .sort(([a], [b]) => codepointCompare(a, b))
    .map(([botId, count]) => `${botId}:${sanitizeCount(count)}`)
    .join('|')
}

export interface FriendshipTileAt {
  readonly botId: string
  readonly tile: string
  readonly x: number
  readonly y: number
}

const inside = (rect: Rect, x: number, y: number): boolean => x >= rect.x && y >= rect.y && x + 1 <= rect.x + rect.width && y + 1 <= rect.y + rect.height

function decorationsAt(seat: Seat, hearts: number | undefined, insideRect: (x: number, y: number) => boolean): FriendshipTileAt[] {
  const out: FriendshipTileAt[] = []
  if (hearts === undefined) return out
  for (const decoration of FRIENDSHIP_DECORATIONS) {
    if (decoration.hearts > hearts) continue
    const [dx, dy] = DECORATION_OFFSETS[decoration.id]
    const x = seat.x + dx
    const y = seat.y + dy
    if (insideRect(x, y)) out.push({ botId: seat.botId, tile: decoration.tile, x, y })
  }
  return out
}

/** 房间内按固定家工位（RoomBox.seats）绑定的装饰：只保留整格落在 room.interior 内的项；Bot 不在 hearts 里不画。 */
export function roomFriendshipDecorations(room: RoomBox, hearts: ReadonlyMap<string, number> | null | undefined): FriendshipTileAt[] {
  const out: FriendshipTileAt[] = []
  for (const seat of room.seats) out.push(...decorationsAt(seat, hearts?.get(seat.botId), (x, y) => inside(room.interior, x, y)))
  return out
}

/** 开放区按固定家工位（model.openMembers 的索引 → openAreaSeat）绑定的装饰：只保留整格落在 openArea 内的项。 */
export function openAreaFriendshipDecorations(
  layout: { readonly openArea: Rect },
  openMembers: readonly string[],
  hearts: ReadonlyMap<string, number> | null | undefined,
  openAreaSeat: (layout: { readonly openArea: Rect }, index: number) => Seat | Cell | null
): FriendshipTileAt[] {
  const out: FriendshipTileAt[] = []
  openMembers.forEach((botId, index) => {
    const seat = openAreaSeat(layout, index)
    if (seat === null) return // 该索引没有家工位（超出开放区座位数）：不画
    out.push(...decorationsAt({ botId, x: seat.x, y: seat.y }, hearts?.get(botId), (x, y) => inside(layout.openArea, x, y)))
  })
  return out
}

function codepointCompare(a: string, b: string): number {
  if (a === b) return 0
  return a < b ? -1 : 1
}
