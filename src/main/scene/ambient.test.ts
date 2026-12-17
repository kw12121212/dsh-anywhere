/**
 * 环境生物（场景规格 ambient 分区，pixel-office-ambient-actors）的参考实现测试：规则读取与硬失败、树格与路灯格同渲染层一致、
 * 长椅与各锚点、种群派生、首帧落锚点、同 tick 重建沿用、巡游步进与允许地形、让行与让位、cell 为 null 后回锚点（鸟的锚点是树格，
 * 回锚点只看占用）、全程不与村民同格。布局与坐标都取自真实规格与夹具。
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { townLampCells, townTreeCells } from '../../renderer/pixel/daylight'
import { ambientBlocks, ambientDecor, benchCells, blockAnchor, butterflyAnchor, deriveAmbient, isAmbientCellAllowed, lampCells, readAmbientRules, stepAmbient, treeCells, type AmbientCreature, type SceneAmbient } from './ambient'
import { CELL_OPEN_FLOOR, type Cell, cellKind, type FloorLayout } from './layout'
import { buildScene, encodeScene, parsePreviousScene, type PreviousSceneSnapshot, type Scene } from './scene'
import { parseSceneSpec, SceneSpecError, type SceneSpec } from './spec'
import { envelopeValue, fixturePath, loadAtlas, loadSceneSpec, manifestEntry, repoRoot } from './testkit'

const spec = loadSceneSpec()
const atlas = loadAtlas()
const rules = readAmbientRules(spec)
const EMPTY_LIVE = { work: { activeRooms: [], approvals: [], bots: {}, delegations: {}, paused: [], rooms: {}, steered: {}, turns: {}, waiting: {} } }
const BLOCKS = ['same-cell-conflict', 'cross-block-delegation', 'over-12-rooms', 'degrade-missing-fields', 'agent-sprite', 'idle-stroll']

const at = (cell: Cell | null): string => (cell === null ? 'null' : `${cell.x},${cell.y}`)
const keys = (cells: readonly Cell[]): string[] => cells.map(at).sort()
const creatureOf = (creatures: readonly AmbientCreature[], id: string): AmbientCreature => {
  const creature = creatures.find((item) => item.id === id)
  if (creature === undefined) throw new Error(`没有环境生物 ${id}`)
  return creature
}
const ambientOf = (scene: Scene, id: string): SceneAmbient => {
  const creature = scene.ambient.find((item) => item.id === id)
  if (creature === undefined) throw new Error(`场景里没有环境生物 ${id}`)
  return creature
}

function stateOf(fixtureId: string): unknown {
  return envelopeValue(fixturePath(fixtureId, 'state'))
}

function townOf(fixtureId: string): { town: FloorLayout; blocks: string[]; creatures: AmbientCreature[] } {
  const scene = buildScene(spec, atlas, stateOf(fixtureId), EMPTY_LIVE, null, 0)
  const town = scene.layouts.values().next().value as FloorLayout
  const blocks = ambientBlocks(scene.model.floors.map((floor) => floor.floorId), scene.model.rooms, scene.model.openFloorId)
  return { town, blocks, creatures: deriveAmbient(rules, town, blocks) }
}

/** 夹具登记的上一场景（没有登记时取首帧），可改写其中的环境生物。 */
function previousOf(fixtureId: string, tick: number, ambient: SceneAmbient[]): PreviousSceneSnapshot {
  const entry = manifestEntry(`rule-${fixtureId}`)
  const recorded = entry.files.previousScene ? parsePreviousScene(JSON.parse(readFileSync(`${repoRoot}${entry.files.previousScene}`, 'utf8'))) : null
  const source = recorded ?? buildScene(spec, atlas, stateOf(fixtureId), EMPTY_LIVE, null, 0)
  const bots = source.bots.map((bot) => ({ ...bot }))
  return { tick, bots, ambient }
}

function specWithParam(ruleId: string, param: string, value: unknown): SceneSpec {
  const copy = JSON.parse(readFileSync(`${repoRoot}testdata/pixel-office/scene-spec.json`, 'utf8')) as { partitions: { ambient: { rules: { id: string; params: Record<string, unknown> }[] } } }
  copy.partitions.ambient.rules.find((item) => item.id === ruleId)!.params[param] = value
  return parseSceneSpec(JSON.stringify(copy))
}

describe('ambient 规则读取', () => {
  it('读出规格登记的参数：步长 20、各物种地形与半径、方向表与哈希输入写法', () => {
    expect(rules.stepIntervalTicks).toBe(20)
    expect(rules.terrainsOf).toEqual({ cat: ['open-floor'], bird: ['meadow'], dog: ['corridor', 'open-floor', 'meadow'], butterfly: ['meadow'] })
    expect(rules.radiusOf).toEqual({ cat: 2, bird: 2, dog: 6, butterfly: 4 })
    expect(rules.behaviorOf).toEqual({ cat: 'stationary', bird: 'stationary', dog: 'patrol', butterfly: 'patrol' })
    expect(rules.plazaCreatures).toEqual(['cat', 'bird'])
    expect(rules.blockSpeciesCycle).toEqual(['dog', 'butterfly'])
    expect(rules).toMatchObject({ hashIdFirst: true, hashSeparator: ':', directionOrder: ['up', 'right', 'down', 'left'], lampColumnStride: 6, treeHashX: 13, treeHashY: 29, treeHashModulus: 17 })
  })

  it.each([
    ['ambient-spawn', 'array', 'critters'],
    ['ambient-anchors', 'catAnchor', 'plaza-centre'],
    ['ambient-behavior', 'catRadius', 3],
    ['ambient-behavior', 'dogTerrain', 'corridor,meadow'],
    ['ambient-behavior', 'stepIntervalTicks', 0],
    ['ambient-behavior', 'hashInput', 'ambientIdstepIndex'],
    ['ambient-behavior', 'directionOrder', 'up,right,down'],
    ['ambient-collision', 'yield', 'push-through'],
    ['ambient-collision', 'relocateOrder', 'up,right,down,down']
  ] as const)('规格把 %s 的 %s 改成实现不支持的取值时读规则即抛 SceneSpecError', (ruleId, param, value) => {
    expect(() => readAmbientRules(specWithParam(ruleId, param, value))).toThrow(SceneSpecError)
  })

  it('可以按规格配置的取值确实被读进来：换分隔符或先后顺序的 hashInput、换顺序的方向表', () => {
    expect(readAmbientRules(specWithParam('ambient-behavior', 'hashInput', 'stepIndex@ambientId'))).toMatchObject({ hashIdFirst: false, hashSeparator: '@' })
    expect(readAmbientRules(specWithParam('ambient-behavior', 'directionOrder', 'down,up,left,right')).directionOrder).toEqual(['down', 'up', 'left', 'right'])
  })
})

describe('长椅、树格与路灯格', () => {
  it.each(BLOCKS)('%s：按规格参数推出的树格与路灯格，同渲染层 townTreeCells / townLampCells 逐格相同', (fixtureId) => {
    const { town } = townOf(fixtureId)
    expect(keys(treeCells(town, rules))).toEqual(keys(townTreeCells(town)))
    expect(keys(lampCells(town, rules))).toEqual(keys(townLampCells(town)))
  })

  it('长椅格是广场开放区底行的两处；猫的锚点在第一张长椅右侧一格（广场开放区内）', () => {
    for (const fixtureId of BLOCKS) {
      const { town } = townOf(fixtureId)
      const area = town.openArea
      const bottom = area.y + area.height - 1
      expect(benchCells(town).map(at).sort(), fixtureId).toEqual([`${area.x + 1},${bottom}`, `${area.x + area.width - 2},${bottom}`].sort())
      const cat = creatureOf(deriveAmbient(rules, town, ambientBlocks(['x'], [], 'open')), 'ambient-plaza-cat')
      expect(manhattanOf(cat.anchor, { x: area.x + 2, y: bottom }), fixtureId).toBeLessThanOrEqual(2)
      expect(inRect(cat.anchor, area), fixtureId).toBe(true)
    }
  })

  it('鸟的锚点是树格（草地），狗的锚点在支路列与主路行的交点，蝴蝶的锚点在草地', () => {
    const { town, blocks, creatures } = townOf('cross-block-delegation')
    expect(blocks.length).toBeGreaterThanOrEqual(2)
    expect(cellKind(town, creatureOf(creatures, 'ambient-plaza-bird').anchor.x, creatureOf(creatures, 'ambient-plaza-bird').anchor.y)).toBe(0)
    expect(at(creatureOf(creatures, 'ambient-block-0-dog').anchor)).toBe(at(blockAnchor(town, 0)!))
    expect(at(creatureOf(creatures, 'ambient-block-1-butterfly').anchor)).toBe(at(butterflyAnchor(town, blockAnchor(town, 1))!))
    for (const creature of creatures) {
      if (creature.species !== 'butterfly') continue
      expect(cellKind(town, creature.anchor.x, creature.anchor.y), creature.id).toBe(0)
    }
  })
})

function manhattanOf(a: Cell, b: Cell): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y)
}

function inRect(cell: Cell, rect: { x: number; y: number; width: number; height: number }): boolean {
  return cell.x >= rect.x && cell.x < rect.x + rect.width && cell.y >= rect.y && cell.y < rect.y + rect.height
}

describe('种群派生与首帧', () => {
  it('广场猫与鸟，加上每个含房间的街区按顺序在狗、蝴蝶间循环各一只；id 码点升序；同一输入两次派生逐项相同', () => {
    const first = townOf('cross-block-delegation')
    expect(first.creatures.map((creature) => creature.id)).toEqual(['ambient-block-0-dog', 'ambient-block-1-butterfly', 'ambient-plaza-bird', 'ambient-plaza-cat'])
    expect(deriveAmbient(rules, first.town, first.blocks)).toEqual(first.creatures)
    const plazaOnly = townOf('agent-sprite')
    expect(plazaOnly.blocks).toEqual([])
    expect(plazaOnly.creatures.map((creature) => creature.id)).toEqual(['ambient-plaza-bird', 'ambient-plaza-cat'])
  })

  it('首帧：每只生物落在各自锚点，moving 为假、facing 为 down，字段固定为五项；猫与鸟之后每个 tick 都不动', () => {
    const { creatures } = townOf('cross-block-delegation')
    let scene = buildScene(spec, atlas, stateOf('cross-block-delegation'), EMPTY_LIVE, null, 0)
    for (const creature of creatures) expect(ambientOf(scene, creature.id)).toMatchObject({ cell: creature.anchor, moving: false, facing: 'down' })
    expect(Object.keys(scene.ambient[0]!).sort()).toEqual(['cell', 'facing', 'id', 'moving', 'species'])
    for (let tick = 1; tick <= 45; tick++) {
      scene = buildScene(spec, atlas, stateOf('cross-block-delegation'), EMPTY_LIVE, { tick: scene.tick, bots: scene.bots, ambient: scene.ambient }, tick)
      expect(at(ambientOf(scene, 'ambient-plaza-cat').cell)).toBe(at(creatureOf(creatures, 'ambient-plaza-cat').anchor))
      expect(at(ambientOf(scene, 'ambient-plaza-bird').cell)).toBe(at(creatureOf(creatures, 'ambient-plaza-bird').anchor))
      expect(ambientOf(scene, 'ambient-plaza-cat').moving).toBe(false)
    }
    expect(Object.keys(encodeScene(scene)).slice(0, 3)).toEqual(['agents', 'ambient', 'bots'])
  })

  it('没有 prev.ambient（旧夹具）时生物也落在锚点不动', () => {
    const { creatures } = townOf('same-cell-conflict')
    const previous = previousOf('same-cell-conflict', 0, [])
    const scene = buildScene(spec, atlas, stateOf('same-cell-conflict'), EMPTY_LIVE, previous, 1)
    for (const creature of creatures) expect(ambientOf(scene, creature.id)).toMatchObject({ cell: creature.anchor, moving: false })
  })
})

describe('巡游、让位与回锚点', () => {
  const fixture = 'cross-block-delegation'
  const entry = manifestEntry(`rule-${fixture}`)
  const live = envelopeValue(entry.files.live!)

  it('巡游类只在 20 的整数倍 tick 尝试走一格：其余 tick 原地不动；走到的格始终在允许地形与半径内且不在长椅、树、路灯格上', () => {
    const { town, creatures } = townOf(fixture)
    const decor = ambientDecor(town, rules)
    let scene = buildScene(spec, atlas, stateOf(fixture), live, null, 0)
    let moved = 0
    for (let tick = 1; tick <= 80; tick++) {
      const before = scene.ambient
      scene = buildScene(spec, atlas, stateOf(fixture), live, { tick: scene.tick, bots: scene.bots, ambient: scene.ambient }, tick)
      for (const creature of creatures) {
        const now = ambientOf(scene, creature.id)
        const was = before.find((item) => item.id === creature.id)!
        if (creature.behavior === 'patrol' && tick % 20 === 0 && now.moving) moved += 1
        if (tick % 20 !== 0 || !now.moving) expect(now.cell, `${creature.id}@${tick}`).toEqual(was.cell)
        if (now.moving) expect(manhattanOf(now.cell!, was.cell!), `${creature.id}@${tick} 走一格`).toBe(1)
        // 所在格要么是自己的锚点（鸟的锚点本身就是树格，按定义合法），要么是允许格
        if (now.cell !== null && at(now.cell) !== at(creature.anchor)) expect(isAmbientCellAllowed(town, rules, creature, now.cell, decor), `${creature.id}@${tick} ${at(now.cell)}`).toBe(true)
      }
    }
    expect(moved).toBeGreaterThan(0)
  })

  it('同 tick 重建：原样沿用上一拍的 cell、facing、moving，不重复走步', () => {
    let scene = buildScene(spec, atlas, stateOf(fixture), live, null, 0)
    for (let tick = 1; tick <= 20; tick++) scene = buildScene(spec, atlas, stateOf(fixture), live, { tick: scene.tick, bots: scene.bots, ambient: scene.ambient }, tick)
    const rebuilt = buildScene(spec, atlas, stateOf(fixture), live, { tick: 20, bots: scene.bots, ambient: scene.ambient }, 20)
    expect(rebuilt.ambient).toEqual(scene.ambient)
  })

  it('让位：Bot 本 tick 结算到生物所在格，生物立即挪到自身允许地形与半径内的合法格，不同任何村民同格（不受步长与同 tick 守卫限制）', () => {
    const { town, creatures } = townOf('same-cell-conflict')
    const sameLive = envelopeValue(fixturePath('same-cell-conflict', 'live'))
    const base = previousOf('same-cell-conflict', 0, [])
    // tick 1 时 session-bot-a 走到 (9,6)：让猫上一拍就站在 (9,6)
    const catCell = { x: 9, y: 6 }
    const ambient = creatures.map((creature) => ({ id: creature.id, species: creature.species, cell: creature.id === 'ambient-plaza-cat' ? catCell : creature.anchor, facing: 'down', moving: false }))
    const scene = buildScene(spec, atlas, stateOf('same-cell-conflict'), sameLive, { ...base, ambient }, 1)
    const cat = ambientOf(scene, 'ambient-plaza-cat')
    expect(at(ambientOf(scene, 'ambient-block-0-dog').cell)).not.toBe('9,6')
    expect(scene.bots.some((bot) => at(bot.cell) === at(catCell)), '夹具里应有 Bot 结算到 (9,6)').toBe(true)
    expect(at(cat.cell)).not.toBe('9,6')
    expect(cat.moving).toBe(true)
    expect(isAmbientCellAllowed(town, rules, creatureOf(creatures, 'ambient-plaza-cat'), cat.cell!, ambientDecor(town, rules))).toBe(true)
    // 同 tick 重建也让位（让位不受同 tick 守卫限制）
    const rebuilt = buildScene(spec, atlas, stateOf('same-cell-conflict'), sameLive, { tick: 1, bots: scene.bots, ambient }, 1)
    expect(at(ambientOf(rebuilt, 'ambient-plaza-cat').cell)).not.toBe('9,6')
  })

  it('cell 为 null 的生物下一 tick 回到锚点：狗回街道锚点，鸟回树格锚点（回锚点只看锚点有没有被占，不套树格排除）', () => {
    const { creatures } = townOf(fixture)
    const hidden = creatures.map((creature) => ({ id: creature.id, species: creature.species, cell: null, facing: 'left', moving: false }))
    const scene = buildScene(spec, atlas, stateOf(fixture), live, previousOf(fixture, 5, hidden), 6)
    for (const creature of creatures) {
      const now = ambientOf(scene, creature.id)
      expect(at(now.cell), creature.id).toBe(at(creature.anchor))
      expect(now.moving).toBe(false)
    }
    expect(cellKind(townOf(fixture).town, creatureOf(creatures, 'ambient-plaza-bird').anchor.x, creatureOf(creatures, 'ambient-plaza-bird').anchor.y)).toBe(0)
  })

  it('锚点被村民占着时 cell 为 null 的生物仍为 null，不与村民同格', () => {
    const { town, creatures } = townOf(fixture)
    const dog = creatureOf(creatures, 'ambient-block-0-dog')
    const hidden = creatures.map((creature) => ({ id: creature.id, species: creature.species, cell: null, facing: 'down', moving: false }))
    const step = stepAmbient(rules, town, creatures, hidden, 5, 6, [dog.anchor])
    const now = step.find((item) => item.id === dog.id)!
    expect(now.cell).toBeNull()
  })

  it('跨街区全程（走动中的村民经过街区）任何 tick 任何环境生物都不与任何 Bot 或 Agent 同格、生物之间也不同格', () => {
    let scene = buildScene(spec, atlas, stateOf(fixture), live, null, 0)
    for (let tick = 1; tick <= 90; tick++) {
      scene = buildScene(spec, atlas, stateOf(fixture), live, { tick: scene.tick, bots: scene.bots, ambient: scene.ambient }, tick)
      const villagers = [...scene.bots, ...scene.agents].map((item) => item.cell).filter((cell): cell is Cell => cell !== null).map(at)
      const held = scene.ambient.map((item) => item.cell).filter((cell): cell is Cell => cell !== null).map(at)
      for (const cell of held) expect(villagers, `tick ${tick} ${cell} 与村民同格`).not.toContain(cell)
      expect(new Set(held).size, `tick ${tick} 生物之间同格`).toBe(held.length)
    }
  })
})
