import { describe, expect, it } from 'vitest'
import { CELL_OPEN_FLOOR, type Cell, openAreaSeat, type Rect, type RoomBox } from '../../main/scene/layout'
import {
  FRIENDSHIP_DECORATIONS,
  FRIENDSHIP_MAX_HEARTS,
  FRIENDSHIP_POINTS_PER_HEART,
  FRIENDSHIP_POINTS_PER_INTERACTION_DAY,
  FRIENDSHIP_POINTS_PER_TASK,
  friendshipHearts,
  friendshipOf,
  friendshipSignature,
  friendshipStates,
  heartCount,
  openAreaFriendshipDecorations,
  roomFriendshipDecorations,
  sanitizeCount,
  unlockedDecorations
} from './town-friendship'

// 好感度纯逻辑（pixel-town-friendship）：心数只读账本 byBot 推算（完成任务 × 2 + 往来日，每 10 点一颗心、封顶 10），
// 不另存、不衰减；装饰按档位累计；房间 / 开放区装饰只按固定家工位绑定并裁到室内 / 开放区边界内。
interface FixtureResult {
  id: string
  byBot: Record<string, { completed: number; interactionDays: number }>
}
// 渲染层 tsconfig 不带 node 类型：经非字面量的动态 import 读夹具（与 town-development.test 同一惯例）
const FIXTURE = await (async () => {
  const fs = (await import('node:fs' as string)) as { readFileSync(path: URL): Uint8Array }
  return JSON.parse(new TextDecoder().decode(fs.readFileSync(new URL('../../../testdata/pixel-office/ledger/expected.json', import.meta.url)))) as { results: FixtureResult[] }
})()
const ledgerWith = (byBot: Record<string, { completed: number; interactionDays: number }>): { byBot: Record<string, unknown> } => ({ byBot })
const TILES = FRIENDSHIP_DECORATIONS.map((decoration) => decoration.tile)
const room = (interior: Rect, seats: readonly { botId: string; x: number; y: number }[]): RoomBox => ({ roomId: 'room-1', x: interior.x - 1, y: interior.y - 1, width: interior.width + 2, height: interior.height + 2, interior, seats, door: { x: interior.x, y: interior.y + interior.height } }) as unknown as RoomBox
const INTERIOR: Rect = { x: 2, y: 1, width: 5, height: 6 }

describe('town-friendship > 常量与心数', () => {
  it('常量：每任务 2 点、每往来日 1 点、每颗心 10 点、封顶 10 颗心、五档装饰 2/4/6/8/10 心', () => {
    expect([FRIENDSHIP_POINTS_PER_TASK, FRIENDSHIP_POINTS_PER_INTERACTION_DAY, FRIENDSHIP_POINTS_PER_HEART, FRIENDSHIP_MAX_HEARTS]).toEqual([2, 1, 10, 10])
    expect(FRIENDSHIP_DECORATIONS.map((decoration) => [decoration.hearts, decoration.id, decoration.tile])).toEqual([
      [2, 'plant', 'friend-plant'],
      [4, 'frame', 'friend-frame'],
      [6, 'lamp', 'friend-lamp'],
      [8, 'trophy', 'friend-trophy'],
      [10, 'rug', 'friend-rug']
    ])
  })

  it('sanitizeCount：非负有限整数原样；小数向下取整；负数、NaN、无穷、非数值按 0', () => {
    expect(sanitizeCount(0)).toBe(0)
    expect(sanitizeCount(7)).toBe(7)
    expect(sanitizeCount(1.9)).toBe(1)
    expect(sanitizeCount(-1)).toBe(0)
    expect(sanitizeCount(Number.NaN)).toBe(0)
    expect(sanitizeCount(Number.POSITIVE_INFINITY)).toBe(0)
    expect(sanitizeCount('3')).toBe(0)
    expect(sanitizeCount(null)).toBe(0)
    expect(sanitizeCount(undefined)).toBe(0)
  })

  it('心数边界：点数 0/1/9/10/19/20/29/30/39/40/59/60/79/80/99/100 各对应 floor(点/10)，101 与 1000 封顶 10', () => {
    for (const points of [0, 1, 9, 10, 19, 20, 29, 30, 39, 40, 59, 60, 79, 80, 99, 100]) {
      const completed = Math.floor(points / 2)
      const interactionDays = points % 2
      const state = friendshipOf(ledgerWith({ 'bot-a': { completed, interactionDays } }), 'bot-a')
      expect(state.points, `points ${points}`).toBe(points)
      expect(state.hearts, `points ${points}`).toBe(Math.floor(points / FRIENDSHIP_POINTS_PER_HEART))
    }
    expect(heartCount(50, 1)).toBe(10) // 101 点
    expect(heartCount(500, 0)).toBe(10) // 1000 点
    expect(heartCount(0, 0)).toBe(0)
    expect(friendshipOf(ledgerWith({ 'bot-a': { completed: 500, interactionDays: 0 } }), 'bot-a').hearts).toBe(FRIENDSHIP_MAX_HEARTS)
  })

  it('五档累计：0–1 心无装饰，2 心起逐档累加，10 心五片全有；unlockedDecorations 对非法心数按 0', () => {
    expect(unlockedDecorations(0)).toEqual([])
    expect(unlockedDecorations(1)).toEqual([])
    expect(unlockedDecorations(2)).toEqual(['friend-plant'])
    expect(unlockedDecorations(3)).toEqual(['friend-plant'])
    expect(unlockedDecorations(4)).toEqual(['friend-plant', 'friend-frame'])
    expect(unlockedDecorations(5)).toEqual(['friend-plant', 'friend-frame'])
    expect(unlockedDecorations(6)).toEqual(['friend-plant', 'friend-frame', 'friend-lamp'])
    expect(unlockedDecorations(7)).toEqual(['friend-plant', 'friend-frame', 'friend-lamp'])
    expect(unlockedDecorations(8)).toEqual(['friend-plant', 'friend-frame', 'friend-lamp', 'friend-trophy'])
    expect(unlockedDecorations(9)).toEqual(['friend-plant', 'friend-frame', 'friend-lamp', 'friend-trophy'])
    expect(unlockedDecorations(10)).toEqual(TILES)
    expect(unlockedDecorations(12)).toEqual(TILES)
    expect(unlockedDecorations(-3)).toEqual([])
    expect(unlockedDecorations(Number.NaN)).toEqual([])
  })
})

describe('town-friendship > 账本接线', () => {
  it('ledger 夹具：每个 Bot 的心数与手算一致（夹具里每 Bot 恰 1 个任务、至多 3 个往来日 → 2 或 5 点 → 0 心、无装饰）', () => {
    for (const result of FIXTURE.results) {
      for (const [botId, bot] of Object.entries(result.byBot)) {
        const state = friendshipOf(ledgerWith(result.byBot), botId)
        expect(state, `${result.id}:${botId}`).toEqual({ botId, completed: bot.completed, interactionDays: bot.interactionDays, points: bot.completed * 2 + bot.interactionDays, hearts: 0, decorations: [] })
      }
    }
  })

  it('friendshipOf：byBot 缺失 / 畸形 / Bot 不在表里按 0；计数畸形按 0；States 与 Hearts 按 botId 码点序', () => {
    expect(friendshipOf(null, 'bot-a')).toEqual({ botId: 'bot-a', completed: 0, interactionDays: 0, points: 0, hearts: 0, decorations: [] })
    expect(friendshipOf(undefined, 'bot-a').hearts).toBe(0)
    expect(friendshipOf({}, 'bot-a').hearts).toBe(0)
    expect(friendshipOf({ byBot: 'nope' }, 'bot-a').hearts).toBe(0)
    expect(friendshipOf({ byBot: null }, 'bot-a').hearts).toBe(0)
    expect(friendshipOf({ byBot: { 'bot-a': null } }, 'bot-a')).toMatchObject({ completed: 0, hearts: 0 })
    expect(friendshipOf({ byBot: { 'bot-a': 'x' } }, 'bot-a').hearts).toBe(0)
    expect(friendshipOf({ byBot: { 'bot-a': { completed: 'x', interactionDays: Number.NaN } } }, 'bot-a')).toMatchObject({ completed: 0, interactionDays: 0, points: 0 })
    expect(friendshipOf({ byBot: { 'bot-a': { completed: -5, interactionDays: 1.9 } } }, 'bot-a')).toMatchObject({ completed: 0, interactionDays: 1, points: 1 })
    expect(friendshipOf(ledgerWith({ 'bot-a': { completed: 10, interactionDays: 0 } }), 'bot-z')).toMatchObject({ completed: 0, hearts: 0 })

    const ledger = { byBot: { 'bot-b': { completed: 10, interactionDays: 0 }, 'bot-a': { completed: 1, interactionDays: 0 }, 'bot-a-2': { completed: 2, interactionDays: 0 } } }
    expect(friendshipStates(ledger).map((state) => state.botId)).toEqual(['bot-a', 'bot-a-2', 'bot-b'])
    expect(friendshipStates(ledger).map((state) => state.hearts)).toEqual([0, 0, 2])
    expect([...friendshipHearts(ledger).entries()]).toEqual([
      ['bot-a', 0],
      ['bot-a-2', 0],
      ['bot-b', 2]
    ])
    expect(friendshipStates(null)).toEqual([])
    expect(friendshipHearts({}).size).toBe(0)
  })

  it('friendshipSignature：botId 码点序拼 botId:hearts 以 | 连接；空表空串；与 Map 插入顺序无关', () => {
    expect(friendshipSignature(new Map())).toBe('')
    expect(friendshipSignature(new Map([
      ['bot-b', 4],
      ['bot-a', 0],
      ['bot-a-2', 10]
    ]))).toBe('bot-a:0|bot-a-2:10|bot-b:4')
    expect(friendshipSignature(new Map([
      ['bot-a', 0],
      ['bot-a-2', 10],
      ['bot-b', 4]
    ]))).toBe('bot-a:0|bot-a-2:10|bot-b:4')
    // 码点序：大写在小写前、数字在字母前
    expect(friendshipSignature(new Map([['Bot', 1], ['bot', 1], ['1bot', 1]]))).toBe('1bot:1|Bot:1|bot:1')
    expect(friendshipSignature(new Map([['bot-a', 1.9]]))).toBe('bot-a:1')
    expect(friendshipSignature(new Map([['bot-a', -1]]))).toBe('bot-a:0')
  })
})

describe('town-friendship > 装饰位置', () => {
  it('房间：按 RoomBox.seats 绑定，盆栽 (x,y+2)、相框 (x+1,y+2)、灯 (x,y+3)、奖杯 (x+1,y+3)、地毯 (x,y)；只保留落在 interior 内的项；Bot 不在 hearts 里不画', () => {
    const seats = [
      { botId: 'bot-ten', x: 3, y: 2 },
      { botId: 'bot-four', x: 5, y: 2 },
      { botId: 'bot-zero', x: 3, y: 5 }
    ]
    const hearts = new Map([
      ['bot-ten', 10],
      ['bot-four', 4],
      ['bot-zero', 0]
    ])
    const decorations = roomFriendshipDecorations(room(INTERIOR, seats), hearts)
    // 地毯整格落在 interior 内；(3,5) 的盆栽 (3,7) 超出 interior.y+height=7 不画
    expect(decorations).toEqual([
      { botId: 'bot-ten', tile: 'friend-plant', x: 3, y: 4 },
      { botId: 'bot-ten', tile: 'friend-frame', x: 4, y: 4 },
      { botId: 'bot-ten', tile: 'friend-lamp', x: 3, y: 5 },
      { botId: 'bot-ten', tile: 'friend-trophy', x: 4, y: 5 },
      { botId: 'bot-ten', tile: 'friend-rug', x: 3, y: 2 },
      { botId: 'bot-four', tile: 'friend-plant', x: 5, y: 4 },
      { botId: 'bot-four', tile: 'friend-frame', x: 6, y: 4 }
    ])
    // 相框 (6,4)：x+1=7 ≤ interior.x+width=7 在内；把 interior 收窄一格后相框与奖杯越界被省略
    const narrow: Rect = { x: 2, y: 1, width: 4, height: 6 }
    expect(roomFriendshipDecorations(room(narrow, [{ botId: 'bot-ten', x: 5, y: 2 }]), hearts)).toEqual([
      { botId: 'bot-ten', tile: 'friend-plant', x: 5, y: 4 },
      { botId: 'bot-ten', tile: 'friend-lamp', x: 5, y: 5 },
      { botId: 'bot-ten', tile: 'friend-rug', x: 5, y: 2 }
    ])
    // 不传 hearts / 空 Map：零记录
    expect(roomFriendshipDecorations(room(INTERIOR, seats), undefined)).toEqual([])
    expect(roomFriendshipDecorations(room(INTERIOR, seats), new Map())).toEqual([])
    expect(roomFriendshipDecorations(room(INTERIOR, []), hearts)).toEqual([])
  })

  it('开放区：按 openMembers 索引经 openAreaSeat 取家工位绑定，只保留落在 openArea 内的项；Agent 不在 openMembers 不画', () => {
    // 最小可走布局：16×16 格子里四个开放工位格登记为开放地板（openAreaSeat 只认可走格）
    const cells = new Uint8Array(16 * 16)
    for (const [x, y] of [[2, 11], [4, 11], [2, 14], [4, 14]]) cells[y! * 16 + x!] = CELL_OPEN_FLOOR
    const layout = { floorId: 'open', width: 16, height: 16, cells, openArea: { x: 0, y: 9, width: 5, height: 6 }, rules: { openWallThickness: 1, seatColumns: 2, seatColumnStride: 2, seatRowStride: 3 }, openSeatCount: 4 } as unknown as Parameters<typeof openAreaSeat>[0]
    // 家工位回调：签名与 openAreaSeat 一致（layout, index），断言时只用 index
    const seatOf = (_layout: unknown, index: number): Cell => {
      const cell = openAreaSeat(layout, index)
      if (cell === null) throw new Error('seat')
      return cell
    }
    // openAreaSeat：x = 0 + 1 + 1 + (index % 2) × 2，y = 9 + 1 + 1 + floor(index / 2) × 3
    expect([0, 1, 2, 3].map(seatOf as never)).toEqual([
      { x: 2, y: 11 },
      { x: 4, y: 11 },
      { x: 2, y: 14 },
      { x: 4, y: 14 }
    ])
    const hearts = new Map([
      ['bot-ten', 10],
      ['bot-six', 6],
      ['bot-two', 2]
    ])
    expect(openAreaFriendshipDecorations(layout, ['bot-ten', 'bot-six', 'bot-two'], hearts, seatOf as never)).toEqual([
      // bot-ten 家工位 (2,11)：盆栽 (2,13)、相框 (3,13)、灯 (2,14)、奖杯 (3,14)、地毯 (2,11) 都在 openArea (0..5, 9..15) 内
      { botId: 'bot-ten', tile: 'friend-plant', x: 2, y: 13 },
      { botId: 'bot-ten', tile: 'friend-frame', x: 3, y: 13 },
      { botId: 'bot-ten', tile: 'friend-lamp', x: 2, y: 14 },
      { botId: 'bot-ten', tile: 'friend-trophy', x: 3, y: 14 },
      { botId: 'bot-ten', tile: 'friend-rug', x: 2, y: 11 },
      // bot-six 家工位 (4,11)：相框 (5,13)、奖杯 (5,14) 越过 openArea 右缘（x+1=6 > 0+5）被省略
      { botId: 'bot-six', tile: 'friend-plant', x: 4, y: 13 },
      { botId: 'bot-six', tile: 'friend-lamp', x: 4, y: 14 },
      // bot-two 家工位 (2,14)：盆栽 (2,16) 超出 openArea 底（y=16 ≥ 9+6）被省略
    ])
    expect(openAreaFriendshipDecorations(layout, [], hearts, seatOf as never)).toEqual([])
    expect(openAreaFriendshipDecorations(layout, ['bot-two'], undefined, seatOf as never)).toEqual([])
  })
})
