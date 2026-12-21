import { describe, expect, it } from 'vitest'
import { isWalkable } from './layout'
import { buildScene, parsePreviousScene, type PreviousSceneSnapshot, type Scene } from './scene'
import { loadAtlas, loadSceneSpec } from './testkit'

const spec = loadSceneSpec()
const atlas = loadAtlas()
const openFloorId = spec.string('model', 'model-floors-from-sections', 'openFloorId')

function twoRoomState(): Record<string, unknown> {
  return {
    sections: [{ id: 'sec-a', name: 'Alpha' }],
    rooms: [
      { id: 'room-1', name: 'R1', sectionId: 'sec-a', members: ['bot-a', 'bot-b'] },
      { id: 'room-2', name: 'R2', sectionId: 'sec-a', members: ['bot-c'] }
    ],
    bots: [
      { id: 'bot-a', name: 'A', sessionId: 'bot-a' },
      { id: 'bot-b', name: 'B', sessionId: 'bot-b' },
      { id: 'bot-c', name: 'C', sessionId: 'bot-c' }
    ]
  }
}

/** 两个分组各一栋建筑：room-1 在街区 0（北侧建筑 x 6..12），room-2 在街区 1（北侧建筑 x 14..20），主路行 y 等于 8。 */
function twoSectionState(): Record<string, unknown> {
  return {
    sections: [
      { id: 'sec-a', name: 'A' },
      { id: 'sec-b', name: 'B' }
    ],
    rooms: [
      { id: 'room-1', name: 'R1', sectionId: 'sec-a', members: ['bot-a'] },
      { id: 'room-2', name: 'R2', sectionId: 'sec-b', members: ['bot-b', 'bot-c'] }
    ],
    bots: [
      { id: 'bot-a', name: 'A', sessionId: 'bot-a' },
      { id: 'bot-b', name: 'B', sessionId: 'bot-b' },
      { id: 'bot-c', name: 'C', sessionId: 'bot-c' }
    ]
  }
}

const manhattan = (a: { x: number; y: number }, b: { x: number; y: number }): number => Math.abs(a.x - b.x) + Math.abs(a.y - b.y)

interface Trace {
  readonly cells: { x: number; y: number }[]
  readonly floors: string[]
  readonly scene: Scene
}
/** 逐 tick 推进到 botId 不再走动，记录它每 tick 的格与 floorId。 */
function walkUntilStill(state: unknown, live: unknown, previous: Scene, botId: string, maxTicks: number): Trace {
  const cells: { x: number; y: number }[] = []
  const floors: string[] = []
  let scene = previous
  for (let tick = previous.tick + 1; tick <= previous.tick + maxTicks; tick++) {
    scene = buildScene(spec, atlas, state, live, scene, tick)
    const bot = scene.bots.find((b) => b.botId === botId)!
    cells.push(bot.cell as { x: number; y: number })
    floors.push(bot.floorId)
    if (!bot.moving && manhattan(bot.cell!, bot.targetCell!) === 0) break
  }
  return { cells, floors, scene }
}

describe('走动、串门与冲突错位（visiting / conflict / pathfinding）', () => {
  it('委派驱动小人逐 tick 走到目标房间访客位并停下（visiting-delegation、visiting-arrival）', () => {
    const state = twoRoomState()
    const idleLive = { work: { bots: {}, delegations: {} } }
    let scene = buildScene(spec, atlas, state, idleLive, null, 0)
    const live = {
      work: {
        bots: {},
        delegations: {
          'room-2': [{ id: 'd1', botId: 'bot-a', status: 'running', startedAt: 10 }]
        }
      }
    }
    const start = scene.bots.find((b) => b.botId === 'bot-a')!.cell as { x: number; y: number }
    let steps = 0
    const cells: { x: number; y: number }[] = []
    for (let t = 1; t <= 30; t++) {
      scene = buildScene(spec, atlas, state, live, scene, t)
      const botA = scene.bots.find((b) => b.botId === 'bot-a')!
      if (botA.moving) steps++
      cells.push(botA.cell as { x: number; y: number })
      if (!botA.moving && botA.cell?.x === botA.targetCell?.x && botA.cell?.y === botA.targetCell?.y) break
    }
    const finalA = scene.bots.find((b) => b.botId === 'bot-a')!
    expect(steps).toBeGreaterThan(5)
    expect(finalA.moving).toBe(false)
    // 南侧建筑 room-2 的访客位是内部最上一行第一格
    expect(finalA.cell).toEqual({ x: 7, y: 10 })
    expect(finalA.cell).toEqual(finalA.targetCell)
    expect(finalA.currentRoomId).toBe('room-2')
    // 每 tick 最多走一格，走的格都可走
    let previousCell = start
    for (const cell of cells) {
      expect(manhattan(previousCell, cell)).toBeLessThanOrEqual(1)
      expect(isWalkable(scene.layouts.get('sec-a')!, cell.x, cell.y), `${cell.x},${cell.y}`).toBe(true)
      previousCell = cell
    }
  })

  it('工作目标房间变化与被加入群、被移出群分别驱动走动', () => {
    const state = twoRoomState()
    const s0 = buildScene(spec, atlas, state, { work: {} }, null, 0)
    // 工作目标房间变化（visiting-work-room-change）
    const s1 = buildScene(spec, atlas, state, { work: { bots: { 'bot-a': { roomId: 'room-2' } } } }, s0, 1)
    const botA1 = s1.bots.find((b) => b.botId === 'bot-a')!
    expect(botA1.currentRoomId).toBe('room-2')
    expect(botA1.moving).toBe(true)

    // 被加入群（visiting-joined-room）
    const joinedState = {
      ...state,
      rooms: [
        { id: 'room-1', name: 'R1', sectionId: 'sec-a', members: ['bot-a', 'bot-b'] },
        { id: 'room-2', name: 'R2', sectionId: 'sec-a', members: ['bot-a', 'bot-c'] }
      ]
    }
    const sJoin = buildScene(spec, atlas, joinedState, { work: {} }, s0, 1)
    const botAJoin = sJoin.bots.find((b) => b.botId === 'bot-a')!
    expect(botAJoin.currentRoomId).toBe('room-2')
    expect(botAJoin.moving).toBe(true)
  })

  it('同 tick 重建的寻路者：用同一 tick 再建一次场景（数据推送）时原样沿用上一拍的格、朝向、走动与等待计数，不重新寻路、不再走一步；下一 tick 才正常推进一格', () => {
    const state = twoRoomState()
    const live = { work: { bots: { 'bot-a': { roomId: 'room-2' } } } }
    const s0 = buildScene(spec, atlas, state, { work: {} }, null, 0)
    // 先让 bot-a 走动一格
    const s1 = buildScene(spec, atlas, state, live, s0, 1)
    const a0 = s0.bots.find((b) => b.botId === 'bot-a')!
    const a1 = s1.bots.find((b) => b.botId === 'bot-a')!
    expect(a1.moving).toBe(true)
    expect(manhattan(a0.cell!, a1.cell!)).toBe(1)

    // 同 tick 重建：格、朝向、走动、等待计数与上一拍逐项相同，没有多走一步
    const rebuilt = buildScene(spec, atlas, state, live, s1, 1)
    const same = rebuilt.bots.find((b) => b.botId === 'bot-a')!
    expect(rebuilt.tick).toBe(1)
    expect(same.cell).toEqual(a1.cell)
    expect(same.facing).toBe(a1.facing)
    expect(same.moving).toBe(a1.moving)
    expect(same.waitTicks).toBe(a1.waitTicks)

    // 等待中的寻路者：同 tick 重建不递增等待计数
    const waiting: PreviousSceneSnapshot = {
      tick: 1,
      bots: s1.bots.map((b) => (b.botId === 'bot-a' ? { ...b, moving: false, waitTicks: 7 } : b)),
      ambient: s1.ambient
    }
    const wSame = buildScene(spec, atlas, state, live, waiting, 1).bots.find((b) => b.botId === 'bot-a')!
    expect(wSame.cell).toEqual(a1.cell)
    expect(wSame.moving).toBe(false)
    expect(wSame.waitTicks).toBe(7)

    // 下一 tick 正常推进：相对上一拍恰好走一格，仍在走动
    const s2 = buildScene(spec, atlas, state, live, rebuilt, 2)
    const a2 = s2.bots.find((b) => b.botId === 'bot-a')!
    expect(manhattan(a1.cell!, a2.cell!)).toBe(1)
    expect(a2.moving).toBe(true)
  })

  it('同格冲突先递增 waitTicks，达到 maxWaitTicks=8 时执行 conflict-sidestep 错开并归零', () => {
    const state = twoRoomState()
    // 主路行 y 等于 8，room-1 的门在 (9,7)：bot-a 在 (10,8) 回工位、bot-b 在 (8,8) 回工位，第一步都想进 (9,8)。
    const prev: PreviousSceneSnapshot = {
      tick: 0,
      bots: [
        {
          botId: 'bot-a',
          floorId: 'sec-a',
          cell: { x: 10, y: 8 },
          facing: 'down',
          status: 'idle',
          moving: false,
          speaking: false,
          targetCell: { x: 8, y: 2 },
          waitTicks: 0,
          delegationStartedAt: null,
          doneSeen: new Map(),
          homeRoomId: 'room-1',
          currentRoomId: 'room-1',
          memberRoomIds: ['room-1']
        },
        {
          botId: 'bot-b',
          floorId: 'sec-a',
          cell: { x: 8, y: 8 },
          facing: 'left',
          status: 'idle',
          moving: false,
          speaking: false,
          targetCell: { x: 10, y: 2 },
          waitTicks: 6,
          delegationStartedAt: null,
          doneSeen: new Map(),
          homeRoomId: 'room-1',
          currentRoomId: 'room-1',
          memberRoomIds: ['room-1']
        },
        {
          botId: 'bot-c',
          floorId: 'sec-a',
          cell: { x: 8, y: 11 },
          facing: 'down',
          status: 'idle',
          moving: false,
          speaking: false,
          targetCell: { x: 8, y: 11 },
          waitTicks: 0,
          delegationStartedAt: null,
          doneSeen: new Map(),
          homeRoomId: 'room-2',
          currentRoomId: 'room-2',
          memberRoomIds: ['room-2']
        }
      ]
    }
    // tick 1：bot-a 先占 (9,8)，bot-b 等待 waitTicks 6 -> 7
    const s1 = buildScene(spec, atlas, state, { work: {} }, prev, 1)
    const a1 = s1.bots.find((b) => b.botId === 'bot-a')!
    const b1 = s1.bots.find((b) => b.botId === 'bot-b')!
    expect(a1.cell).toEqual({ x: 9, y: 8 })
    expect(b1.cell).toEqual({ x: 8, y: 8 })
    expect(b1.moving).toBe(false)
    expect(b1.waitTicks).toBe(7)

    // tick 2：同样的争抢再来一次（waitTicks 7 -> 8 达到 maxWaitTicks），bot-b 从 (9,8) 的邻格中按 up,right,down,left 错开到门格 (9,7)
    const prevSidestep: PreviousSceneSnapshot = {
      ...prev,
      tick: 1,
      bots: [prev.bots[0]!, { ...b1, doneSeen: new Map() }, prev.bots[2]!]
    }
    const s2 = buildScene(spec, atlas, state, { work: {} }, prevSidestep, 2)
    const b2 = s2.bots.find((b) => b.botId === 'bot-b')!
    expect(b2.moving).toBe(true)
    expect(b2.waitTicks).toBe(0)
    expect(b2.cell).toEqual({ x: 9, y: 7 })
  })

  it('parsePreviousScene 对非法输入返回 null，合法输入还原 doneSeen', () => {
    expect(parsePreviousScene(null)).toBeNull()
    const parsed = parsePreviousScene({
      tick: 3,
      bots: [{ botId: 'b1', floorId: 'f1', cell: { x: 1, y: 2 }, doneSeen: { d1: 2 }, memberRoomIds: ['r2', 'r1'] }]
    })
    expect(parsed?.tick).toBe(3)
    expect(parsed?.bots[0]?.doneSeen.get('d1')).toBe(2)
    expect(parsed?.bots[0]?.memberRoomIds).toEqual(['r1', 'r2'])
  })
})

describe('跨街区沿道路走（pathfinding-cross-block、conflict-occupancy-scope）', () => {
  it('委派到另一街区的群：不跳入口格，floorId 在开始走动的 tick 就指向目标街区，位置每 tick 沿道路挪一格直到走进目标建筑', () => {
    const state = twoSectionState()
    const first = buildScene(spec, atlas, state, { work: { bots: {}, delegations: {} } }, null, 0)
    const start = first.bots.find((b) => b.botId === 'bot-a')!
    expect([start.floorId, start.cell]).toEqual(['sec-a', { x: 8, y: 2 }])
    const live = { work: { bots: {}, delegations: { 'room-2': [{ id: 'd1', botId: 'bot-a', status: 'running', startedAt: 10 }] } } }
    const s1 = buildScene(spec, atlas, state, live, first, 1)
    const a1 = s1.bots.find((b) => b.botId === 'bot-a')!
    // 第一 tick：已标成目标街区、开始走动，但只挪了一格，绝不在目标建筑里
    expect(a1.floorId).toBe('sec-b')
    expect(a1.moving).toBe(true)
    expect(manhattan(start.cell!, a1.cell!)).toBe(1)
    expect(isWalkable(first.layouts.get('sec-a')!, a1.cell!.x, a1.cell!.y)).toBe(true)
    const target = a1.targetCell as { x: number; y: number }
    expect(target).toEqual({ x: 15, y: 1 })

    const trace = walkUntilStill(state, live, s1, 'bot-a', 80)
    const cells = [a1.cell as { x: number; y: number }, ...trace.cells]
    // 每 tick 最多一格、没有瞬移；沿途出 room-1 的门 (9,7)、经主路 (9,8) 向东到 (17,8)、再进 room-2 的门 (17,7)
    for (let index = 1; index < cells.length; index++) expect(manhattan(cells[index - 1]!, cells[index]!), `${index}`).toBeLessThanOrEqual(1)
    const keys = cells.map((cell) => `${cell.x},${cell.y}`)
    expect(keys.indexOf('9,8')).toBeGreaterThan(-1)
    expect(keys.indexOf('9,8')).toBeLessThan(keys.indexOf('17,8'))
    expect(keys.indexOf('17,8')).toBeLessThan(keys.indexOf('17,7'))
    // 到达前最后一格才在目标建筑内部（内部 x 15..19、y 1..6）
    const final = trace.scene.bots.find((b) => b.botId === 'bot-a')!
    expect(final.moving).toBe(false)
    expect(final.cell).toEqual(target)
    expect(final.floorId).toBe('sec-b')
    expect(final.currentRoomId).toBe('room-2')
    expect(trace.floors.every((floorId) => floorId === 'sec-b')).toBe(true)
    const insideTarget = (cell: { x: number; y: number }): boolean => cell.x >= 15 && cell.x <= 19 && cell.y >= 1 && cell.y <= 6
    // 切换街区标识的那一 tick 人还站在原街区自己的建筑里；进目标建筑之前的每一格都在道路上
    expect(insideTarget(cells[0]!)).toBe(false)
    const firstInside = cells.findIndex(insideTarget)
    expect(firstInside).toBeGreaterThan(keys.indexOf('17,8'))
    // 进目标建筑内部之前的最后一格是它朝街的门
    expect(cells[firstInside - 1]).toEqual({ x: 17, y: 7 })
    // 两个楼层键指向同一张小镇地图：room-2 在任一楼层键的布局里都是同一栋建筑
    expect(trace.scene.layouts.get('sec-a')!.rooms.map((room) => room.roomId)).toEqual(['room-1', 'room-2'])
    expect(trace.scene.layouts.get('sec-b')!.rooms[1]).toEqual(trace.scene.layouts.get('sec-a')!.rooms[1])
  })

  it('被移出群后沿道路走回它的家（visiting-removed-from-room）', () => {
    const state = twoSectionState()
    const live = { work: { bots: {}, delegations: { 'room-2': [{ id: 'd1', botId: 'bot-a', status: 'running', startedAt: 10 }] } } }
    const first = buildScene(spec, atlas, state, { work: { bots: {}, delegations: {} } }, null, 0)
    const visiting = buildScene(spec, atlas, state, live, first, 1)
    const away = walkUntilStill(state, live, visiting, 'bot-a', 80).scene
    const awayA = away.bots.find((b) => b.botId === 'bot-a')!
    expect([awayA.floorId, awayA.cell]).toEqual(['sec-b', { x: 15, y: 1 }])
    const home = walkUntilStill(state, { work: { bots: {}, delegations: {} } }, away, 'bot-a', 80).scene
    const homeA = home.bots.find((b) => b.botId === 'bot-a')!
    expect([homeA.floorId, homeA.cell, homeA.currentRoomId]).toEqual(['sec-a', { x: 8, y: 2 }, 'room-1'])
  })

  it('目标不可达时停在原格等待、不改 floorId；已站在目标格但街区标识不对时只改标识不走动', () => {
    const state = twoRoomState()
    const stuck = buildScene(
      spec,
      atlas,
      state,
      { work: {} },
      {
        tick: 0,
        bots: [
          { botId: 'bot-a', floorId: 'sec-b', cell: { x: 7, y: 0 }, facing: 'down', status: 'idle', moving: false, speaking: false, targetCell: null, waitTicks: 3, delegationStartedAt: null, doneSeen: new Map(), homeRoomId: 'room-1', currentRoomId: 'room-1', memberRoomIds: ['room-1'] },
          { botId: 'bot-b', floorId: 'sec-b', cell: { x: 10, y: 2 }, facing: 'down', status: 'idle', moving: false, speaking: false, targetCell: null, waitTicks: 0, delegationStartedAt: null, doneSeen: new Map(), homeRoomId: 'room-1', currentRoomId: 'room-1', memberRoomIds: ['room-1'] },
          { botId: 'bot-c', floorId: 'sec-a', cell: { x: 8, y: 11 }, facing: 'down', status: 'idle', moving: false, speaking: false, targetCell: null, waitTicks: 0, delegationStartedAt: null, doneSeen: new Map(), homeRoomId: 'room-2', currentRoomId: 'room-2', memberRoomIds: ['room-2'] }
        ]
      },
      1
    )
    // bot-a 卡在外墙格里：寻路失败，停在原格，floorId 不变
    const a = stuck.bots.find((b) => b.botId === 'bot-a')!
    expect([a.cell, a.moving, a.waitTicks, a.floorId]).toEqual([{ x: 7, y: 0 }, false, 3, 'sec-b'])
    // bot-b 已在自己的工位格：到达，只把 floorId 对齐到家所在的街区
    const b = stuck.bots.find((b2) => b2.botId === 'bot-b')!
    expect([b.cell, b.moving, b.floorId]).toEqual([{ x: 10, y: 2 }, false, 'sec-a'])
  })

  it('占用表全镇只有一张：不同街区标识的小人争同一格时后处理者等待（conflict-occupancy-scope 的 scope 为 town）', () => {
    // 广场 5 乘 6、开放区 Bot bot-x 的座位在 (1,7)；room-1 是北侧建筑，bot-y 的工位在 (8,2)；主路行 y 等于 8
    const state = {
      sections: [{ id: 'sec-a', name: 'A' }],
      rooms: [{ id: 'room-1', name: 'R1', sectionId: 'sec-a', members: ['bot-y'] }],
      bots: [
        { id: 'bot-x', name: 'X' },
        { id: 'bot-y', name: 'Y' }
      ]
    }
    // 【适配理由：electron-office-actor-interaction 的 SceneBot 新增第 14 个字段 delegationStartedAt（states-scene-bot-shape）；
    //   本文件手写的上一场景替身一律补 delegationStartedAt: null（上一场景没有活动委派），各用例的断言不变】
    const base = { facing: 'down', status: 'idle' as const, moving: false, speaking: false, targetCell: null, waitTicks: 0, delegationStartedAt: null, doneSeen: new Map<string, number>() }
    const scene = buildScene(
      spec,
      atlas,
      state,
      { work: {} },
      {
        tick: 0,
        bots: [
          // bot-x 标着另一个街区、站在主路 (10,8)，目标是广场座位：第一步进 (9,8)
          { ...base, botId: 'bot-x', floorId: 'sec-b', cell: { x: 10, y: 8 }, homeRoomId: null, currentRoomId: null, memberRoomIds: [] },
          // bot-y 在 (8,8) 回工位，第一步也想进 (9,8)
          { ...base, botId: 'bot-y', floorId: 'sec-a', cell: { x: 8, y: 8 }, homeRoomId: 'room-1', currentRoomId: 'room-1', memberRoomIds: ['room-1'] }
        ]
      },
      1
    )
    const x = scene.bots.find((b) => b.botId === 'bot-x')!
    const y = scene.bots.find((b) => b.botId === 'bot-y')!
    expect([x.cell, x.moving, x.floorId]).toEqual([{ x: 9, y: 8 }, true, openFloorId])
    // 同一张占用表：bot-y 看得到 bot-x 刚占的 (9,8)，停着等待
    expect([y.cell, y.moving, y.waitTicks, y.floorId]).toEqual([{ x: 8, y: 8 }, false, 1, 'sec-a'])
  })
})
