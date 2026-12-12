import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { buildScene } from './scene'
import { directionBetween, findPath, readPathfindingRules } from './pathfinding'
import { parseSceneSpec, SceneSpecError } from './spec'
import { envelopeValue, fixturePath, loadAtlas, loadExpected, loadSceneSpec, repoRoot } from './testkit'

const spec = loadSceneSpec()
const atlas = loadAtlas()
const rules = readPathfindingRules(spec)

describe('网格 A 星寻路（pathfinding 分区）', () => {
  const expected = loadExpected('shortest-path')
  const state = envelopeValue(fixturePath('simple-packing', 'state'))
  const live = envelopeValue(fixturePath('simple-packing', 'live'))
  const scene = buildScene(spec, atlas, state, live, null, 0)
  const layout = scene.layouts.get('sec-alpha')!

  it('产出与 expected/shortest-path.json 逐格一致的最短路径', () => {
    const result = expected.result as { start: { x: number; y: number }; goal: { x: number; y: number }; path: { x: number; y: number }[]; pathLength: number }
    const path = findPath(rules, layout, result.start, result.goal)
    expect(path).not.toBeNull()
    expect(path!.length - 1).toBe(result.pathLength)
    expect(path).toEqual(result.path)
  })

  it('起点等于终点时路径只含起点一格（pathfinding-path-form）', () => {
    expect(findPath(rules, layout, { x: 3, y: 2 }, { x: 3, y: 2 })).toEqual([{ x: 3, y: 2 }])
  })

  it('起点或终点不可走（外墙/越界）时返回 null 不抛错（pathfinding-goal-unreachable）', () => {
    expect(findPath(rules, layout, { x: 1, y: 0 }, { x: 3, y: 2 })).toBeNull()
    expect(findPath(rules, layout, { x: 3, y: 2 }, { x: 1, y: 0 })).toBeNull()
    expect(findPath(rules, layout, { x: 3, y: 2 }, { x: 99, y: 99 })).toBeNull()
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
    const copy = JSON.parse(readFileSync(`${repoRoot}testdata/pixel-office/scene-spec.json`, 'utf8')) as {
      partitions: { pathfinding: { rules: { id: string; params: Record<string, unknown> }[] } }
    }
    const rule = copy.partitions.pathfinding.rules.find((r) => r.id === 'pathfinding-tie-break')!
    rule.params.tieBreak = 'f,insertion'
    expect(() => readPathfindingRules(parseSceneSpec(JSON.stringify(copy)))).toThrow(SceneSpecError)
  })
})
