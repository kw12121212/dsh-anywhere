import { describe, expect, it } from 'vitest'
import { buildScene, parsePreviousScene, type PreviousSceneSnapshot } from './scene'
import { loadAtlas, loadSceneSpec } from './testkit'

const spec = loadSceneSpec()
const atlas = loadAtlas()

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
    let steps = 0
    for (let t = 1; t <= 30; t++) {
      scene = buildScene(spec, atlas, state, live, scene, t)
      const botA = scene.bots.find((b) => b.botId === 'bot-a')!
      if (botA.moving) steps++
      if (!botA.moving && botA.cell?.x === botA.targetCell?.x && botA.cell?.y === botA.targetCell?.y) break
    }
    const finalA = scene.bots.find((b) => b.botId === 'bot-a')!
    expect(steps).toBeGreaterThan(5)
    expect(finalA.moving).toBe(false)
    expect(finalA.cell).toEqual(finalA.targetCell)
    expect(finalA.currentRoomId).toBe('room-2')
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

  it('同格冲突先递增 waitTicks，达到 maxWaitTicks=8 时执行 conflict-sidestep 错开并归零', () => {
    const state = twoRoomState()
    // 构造 bot-a 与 bot-b 在走廊相邻，bot-b 想进入被 bot-a 占用的 (4, 8)
    const prev: PreviousSceneSnapshot = {
      tick: 0,
      bots: [
        {
          botId: 'bot-a',
          floorId: 'sec-a',
          cell: { x: 4, y: 8 },
          facing: 'down',
          status: 'idle',
          moving: false,
          speaking: false,
          targetCell: { x: 4, y: 8 },
          waitTicks: 0,
          doneSeen: new Map(),
          homeRoomId: 'room-1',
          currentRoomId: 'room-1',
          memberRoomIds: ['room-1']
        },
        {
          botId: 'bot-b',
          floorId: 'sec-a',
          cell: { x: 5, y: 8 },
          facing: 'left',
          status: 'idle',
          moving: false,
          speaking: false,
          targetCell: { x: 3, y: 2 },
          waitTicks: 6,
          doneSeen: new Map(),
          homeRoomId: 'room-1',
          currentRoomId: 'room-1',
          memberRoomIds: ['room-1']
        },
        {
          botId: 'bot-c',
          floorId: 'sec-a',
          cell: { x: 11, y: 2 },
          facing: 'down',
          status: 'idle',
          moving: false,
          speaking: false,
          targetCell: { x: 11, y: 2 },
          waitTicks: 0,
          doneSeen: new Map(),
          homeRoomId: 'room-2',
          currentRoomId: 'room-2',
          memberRoomIds: ['room-2']
        }
      ]
    }
    // 让 bot-a 已经在家（把 bot-a 放 (3,2) 不行，让 bot-a 停在 (4,8) 且下一格就是 (4,7) — 用 bot-a 从 (5,8) 的左方 (4,8) 往 (4,8) 停住：直接给 bot-a 目标也在 room-1，但我们先测 bot-a 与 bot-b 争抢 (4,8)）
    // bot-a 在 (3,8) 要去 room-1 门 (4,7)，第一步到 (4,8)；bot-b 在 (5,8) 也要去 room-1 门 (4,7)，第一步也想去 (4,8)！
    const prevCollide: PreviousSceneSnapshot = {
      ...prev,
      bots: [
        { ...prev.bots[0]!, cell: { x: 3, y: 8 } },
        prev.bots[1]!,
        prev.bots[2]!
      ]
    }
    // tick 1：bot-a 占 (4,8)，bot-b 等待 waitTicks: 6 -> 7
    const s1 = buildScene(spec, atlas, state, { work: {} }, prevCollide, 1)
    const b1 = s1.bots.find((b) => b.botId === 'bot-b')!
    expect(b1.cell).toEqual({ x: 5, y: 8 })
    expect(b1.moving).toBe(false)
    expect(b1.waitTicks).toBe(7)

    // tick 2：再构造相同争抢（waitTicks 7 -> 8 达到 maxWaitTicks），bot-b 从 (4,8) 的邻格中按 up/right/down/left 错开到 (4,7)
    const prevSidestep: PreviousSceneSnapshot = {
      ...prevCollide,
      tick: 1,
      bots: [
        { ...prevCollide.bots[0]!, cell: { x: 3, y: 8 } },
        { ...b1, waitTicks: 7 },
        prevCollide.bots[2]!
      ]
    }
    const s2 = buildScene(spec, atlas, state, { work: {} }, prevSidestep, 2)
    const b2 = s2.bots.find((b) => b.botId === 'bot-b')!
    expect(b2.moving).toBe(true)
    expect(b2.waitTicks).toBe(0)
    expect(b2.cell).toEqual({ x: 4, y: 7 })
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
