import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { isWalkable } from './layout'
import { buildScene } from './scene'
import { directionBetween, findPath, readPathfindingRules } from './pathfinding'
import { parseSceneSpec, SceneSpecError } from './spec'
import { envelopeValue, fixturePath, loadAtlas, loadSceneSpec, repoRoot } from './testkit'

const spec = loadSceneSpec()
const atlas = loadAtlas()
const rules = readPathfindingRules(spec)

describe('网格 A 星寻路（pathfinding 分区）', () => {
  // 小镇里 session-room-b 是南侧建筑（工位 (8,11)），session-room-a 是北侧建筑（工位 (8,2)），两扇门是 (9,9) 与 (9,7)，中间隔着主路行 y 等于 8。
  const state = envelopeValue(fixturePath('simple-packing', 'state'))
  const live = envelopeValue(fixturePath('simple-packing', 'live'))
  const scene = buildScene(spec, atlas, state, live, null, 0)
  const layout = scene.layouts.get('sec-alpha')!

  it('两栋建筑工位之间的最短路径是 11 步：依次穿过两扇门与主路行，逐格相邻且都可走', () => {
    const start = { x: 8, y: 11 }
    const goal = { x: 8, y: 2 }
    const path = findPath(rules, layout, start, goal)
    expect(path).not.toBeNull()
    expect(path!.length - 1).toBe(11)
    expect(path![0]).toEqual(start)
    expect(path![path!.length - 1]).toEqual(goal)
    const keys = path!.map((cell) => `${cell.x},${cell.y}`)
    expect(keys.indexOf('9,9')).toBeGreaterThan(-1)
    expect(keys.indexOf('9,9')).toBeLessThan(keys.indexOf('9,8'))
    expect(keys.indexOf('9,8')).toBeLessThan(keys.indexOf('9,7'))
    for (let index = 1; index < path!.length; index++) {
      const step = path![index - 1]!
      const next = path![index]!
      expect(Math.abs(step.x - next.x) + Math.abs(step.y - next.y)).toBe(1)
    }
    for (const cell of path!) expect(isWalkable(layout, cell.x, cell.y), `${cell.x},${cell.y}`).toBe(true)
  })

  it('跨街区也在同一张小镇地图上寻路：从广场走到另一街区的建筑门口，路径连续、不跳格', () => {
    const twoSections = {
      sections: [
        { id: 'sec-a', name: 'A' },
        { id: 'sec-b', name: 'B' }
      ],
      rooms: [
        { id: 'room-1', name: 'R1', sectionId: 'sec-a', members: ['bot-a'] },
        { id: 'room-2', name: 'R2', sectionId: 'sec-b', members: ['bot-b'] }
      ],
      bots: [
        { id: 'bot-a', name: 'A' },
        { id: 'bot-b', name: 'B' },
        { id: 'bot-x', name: 'X' }
      ]
    }
    const town = buildScene(spec, atlas, twoSections, { work: {} }, null, 0)
    const anyLayout = town.layouts.get('sec-a')!
    expect(anyLayout.width).toBe(21)
    const path = findPath(rules, anyLayout, { x: 1, y: 7 }, { x: 17, y: 7 })!
    expect(path).not.toBeNull()
    expect(path.length - 1).toBe(18)
    for (let index = 1; index < path.length; index++) expect(Math.abs(path[index - 1]!.x - path[index]!.x) + Math.abs(path[index - 1]!.y - path[index]!.y)).toBe(1)
    for (const cell of path) expect(isWalkable(anyLayout, cell.x, cell.y)).toBe(true)
  })

  it('起点等于终点时路径只含起点一格（pathfinding-path-form）', () => {
    expect(findPath(rules, layout, { x: 8, y: 2 }, { x: 8, y: 2 })).toEqual([{ x: 8, y: 2 }])
  })

  it('起点或终点不可走（外墙/越界）时返回 null 不抛错（pathfinding-goal-unreachable）', () => {
    expect(findPath(rules, layout, { x: 6, y: 0 }, { x: 8, y: 2 })).toBeNull()
    expect(findPath(rules, layout, { x: 8, y: 2 }, { x: 6, y: 0 })).toBeNull()
    expect(findPath(rules, layout, { x: 8, y: 2 }, { x: 99, y: 99 })).toBeNull()
  })

  it('directionBetween 正确识别四个相邻方向，非相邻返回 null', () => {
    expect(directionBetween({ x: 5, y: 5 }, { x: 5, y: 4 })).toBe('up')
    expect(directionBetween({ x: 5, y: 5 }, { x: 6, y: 5 })).toBe('right')
    expect(directionBetween({ x: 5, y: 5 }, { x: 5, y: 6 })).toBe('down')
    expect(directionBetween({ x: 5, y: 5 }, { x: 4, y: 5 })).toBe('left')
    expect(directionBetween({ x: 5, y: 5 }, { x: 5, y: 5 })).toBeNull()
    expect(directionBetween({ x: 5, y: 5 }, { x: 6, y: 6 })).toBeNull()
  })

  it('规格枚举参数改成不支持取值时抛错（scene-supported-values-asserted）', () => {
    const mutate = (id: string, param: string, value: string): ReturnType<typeof parseSceneSpec> => {
      const copy = JSON.parse(readFileSync(`${repoRoot}testdata/pixel-office/scene-spec.json`, 'utf8')) as {
        partitions: { pathfinding: { rules: { id: string; params: Record<string, unknown> }[] } }
      }
      copy.partitions.pathfinding.rules.find((r) => r.id === id)!.params[param] = value
      return parseSceneSpec(JSON.stringify(copy))
    }
    expect(() => readPathfindingRules(mutate('pathfinding-tie-break', 'tieBreak', 'f,insertion'))).toThrow(SceneSpecError)
    // 跨街区规则不再是入口瞬移：teleport、movement、floorSwitch 任一改回别的取值都抛错
    expect(() => readPathfindingRules(mutate('pathfinding-cross-block', 'teleport', 'entrance'))).toThrow('pathfinding-cross-block')
    expect(() => readPathfindingRules(mutate('pathfinding-cross-block', 'movement', 'floor-switch'))).toThrow('pathfinding-cross-block')
    expect(() => readPathfindingRules(mutate('pathfinding-cross-block', 'floorSwitch', 'on-arrival'))).toThrow('pathfinding-cross-block')
  })
})
