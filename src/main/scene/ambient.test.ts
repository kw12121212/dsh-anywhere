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
    ['ambient-collision', 'relocateOrder', 'up,right,down,down'],
    ['ambient-collision', 'staleCell', 'keep-stale-cell']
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
    // 【适配理由】staleCell 规则上线后，生物的上一拍 cell 必须是当前布局的允许格才会走让位；原用例把猫放在建筑内部的 (9,6)
    // （猫的非法格），现在会先被判过期、回锚点。换成真实碰撞：home-resolution 里狗站在街道允许格 (1,12)，tick 1 时 session-bot-d
    // 正好结算到 (1,12)。断言不变（Bot 真在该格、生物不在该格、moving 为真、落点是允许格、同 tick 重建也让位）。
    const fixture = 'home-resolution'
    const { town, creatures } = townOf(fixture)
    const live = envelopeValue(manifestEntry(`rule-${fixture}`).files.live!)
    const first = buildScene(spec, atlas, stateOf(fixture), live, null, 0)
    const dog = creatureOf(creatures, 'ambient-block-0-dog')
    const dogCell = { x: 1, y: 12 }
    expect(isAmbientCellAllowed(town, rules, dog, dogCell, ambientDecor(town, rules)), '狗上一拍所在的格应是它的允许格').toBe(true)
    const ambient = creatures.map((creature) => ({ id: creature.id, species: creature.species, cell: creature.id === dog.id ? dogCell : creature.anchor, facing: 'down', moving: false }))
    const scene = buildScene(spec, atlas, stateOf(fixture), live, { tick: 0, bots: first.bots, ambient }, 1)
    const moved = ambientOf(scene, dog.id)
    expect(scene.bots.some((bot) => at(bot.cell) === at(dogCell)), '夹具里应有 Bot 结算到狗所在格').toBe(true)
    expect(at(moved.cell)).not.toBe(at(dogCell))
    expect(scene.ambient.filter((item) => at(item.cell) === at(dogCell)), '没有任何生物与村民同格').toHaveLength(0)
    expect(moved.moving).toBe(true)
    expect(isAmbientCellAllowed(town, rules, dog, moved.cell!, ambientDecor(town, rules))).toBe(true)
    // 同 tick 重建也让位（让位不受同 tick 守卫限制）
    const rebuilt = buildScene(spec, atlas, stateOf(fixture), live, { tick: 1, bots: scene.bots, ambient }, 1)
    expect(at(ambientOf(rebuilt, dog.id).cell)).not.toBe(at(dogCell))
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

describe('布局变化后的过期格（ambient-collision 的 staleCell）', () => {
  const fixture = 'cross-block-delegation'
  /** 应用「未配置」时先建过一次场景：state 为空对象，小镇只有 5×6 的广场。 */
  const emptyTeamScene = (): Scene => buildScene(spec, atlas, {}, EMPTY_LIVE, null, 0)

  it('布局变化：空团队首帧（旧广场）→ 有街区的团队（新广场、新长椅）时，猫与鸟回到当前锚点而不是停在旧格', () => {
    const empty = emptyTeamScene()
    const oldCat = ambientOf(empty, 'ambient-plaza-cat').cell!
    const oldBird = ambientOf(empty, 'ambient-plaza-bird').cell!
    expect([at(oldCat), at(oldBird)]).toEqual(['2,5', '2,3'])
    const { town, creatures } = townOf(fixture)
    const cat = creatureOf(creatures, 'ambient-plaza-cat')
    const bird = creatureOf(creatures, 'ambient-plaza-bird')
    const decor = ambientDecor(town, rules)
    // 旧格在当前布局下既不是允许格也不等于新锚点：已过期
    expect(isAmbientCellAllowed(town, rules, cat, oldCat, decor)).toBe(false)
    expect(isAmbientCellAllowed(town, rules, bird, oldBird, decor)).toBe(false)
    expect([at(cat.anchor), at(bird.anchor)]).not.toContain(at(oldCat))
    const previous: PreviousSceneSnapshot = { tick: 0, bots: empty.bots, ambient: empty.ambient }
    for (const tick of [1, 0]) {
      const scene = buildScene(spec, atlas, stateOf(fixture), EMPTY_LIVE, previous, tick)
      for (const creature of [cat, bird]) expect(ambientOf(scene, creature.id), `${creature.id}@${tick}`).toMatchObject({ cell: creature.anchor, facing: 'down', moving: false })
      // 旧布局里没有的狗与蝴蝶照旧按「没有上一拍」落在各自锚点
      expect(ambientOf(scene, 'ambient-block-0-dog')).toMatchObject({ cell: creatureOf(creatures, 'ambient-block-0-dog').anchor, moving: false })
    }
  })

  it('布局变化但上一拍 cell 仍有效时保持原行为：等于当前锚点或仍在允许格上的生物，同 tick 重建原样沿用、不走步就不动', () => {
    const { town, creatures } = townOf(fixture)
    const cat = creatureOf(creatures, 'ambient-plaza-cat')
    const dog = creatureOf(creatures, 'ambient-block-0-dog')
    const decor = ambientDecor(town, rules)
    const beside = { x: dog.anchor.x + 1, y: dog.anchor.y }
    expect(isAmbientCellAllowed(town, rules, dog, beside, decor), '狗锚点右侧一格是它的允许格').toBe(true)
    const previous = creatures.map((creature) => ({ id: creature.id, species: creature.species, cell: creature.id === dog.id ? beside : creature.anchor, facing: creature.id === cat.id ? 'left' : 'down', moving: creature.id === cat.id }))
    // 同 tick 重建（上一场景 tick 不小于本 tick）：猫虽在锚点却带着 left/true，原样沿用而不重置为 down/false；狗停在允许格 beside
    expect(stepAmbient(rules, town, creatures, previous, 7, 7, [])).toEqual(previous)
    // 上一场景 tick 小于本 tick 的非步进 tick：都不动
    const atEight = stepAmbient(rules, town, creatures, previous, 7, 8, [])
    expect(atEight.find((item) => item.id === cat.id)).toMatchObject({ cell: cat.anchor, facing: 'left', moving: false })
    expect(atEight.find((item) => item.id === dog.id)).toMatchObject({ cell: beside, facing: 'down', moving: false })
  })

  it('布局变化：上一拍 cell 过期且锚点被 Bot 占用 → 视同没有上一拍再按让位规则挪到合法相邻格；半径内允许格全被占则 cell 为 null', () => {
    const { town, creatures } = townOf(fixture)
    const cat = creatureOf(creatures, 'ambient-plaza-cat')
    const decor = ambientDecor(town, rules)
    const stale = ambientOf(emptyTeamScene(), 'ambient-plaza-cat').cell!
    expect(isAmbientCellAllowed(town, rules, cat, stale, decor)).toBe(false)
    expect(at(stale)).not.toBe(at(cat.anchor))
    const previous = creatures.map((creature) => ({ id: creature.id, species: creature.species, cell: creature.id === cat.id ? stale : creature.anchor, facing: 'left', moving: true }))
    // 锚点被 Bot 占：按 relocateOrder 找第一个合法相邻格挪过去，既不在旧格也不在锚点
    const moved = stepAmbient(rules, town, creatures, previous, 0, 1, [cat.anchor]).find((item) => item.id === cat.id)!
    expect(at(moved.cell)).not.toBe(at(stale))
    expect(at(moved.cell)).not.toBe(at(cat.anchor))
    expect(moved.moving).toBe(true)
    expect(isAmbientCellAllowed(town, rules, cat, moved.cell!, decor)).toBe(true)
    // 同 tick 重建（上一场景 tick 不小于本 tick）同样先回锚点再让位
    expect(stepAmbient(rules, town, creatures, previous, 1, 1, [cat.anchor]).find((item) => item.id === cat.id)).toEqual(moved)
    // 锚点的合法相邻格与半径内允许格全被 Bot 占：cell 为 null
    const allowed: Cell[] = []
    for (let y = 0; y < town.height; y++) for (let x = 0; x < town.width; x++) if (isAmbientCellAllowed(town, rules, cat, { x, y }, decor)) allowed.push({ x, y })
    expect(allowed.length).toBeGreaterThan(1)
    expect(stepAmbient(rules, town, creatures, previous, 0, 1, allowed).find((item) => item.id === cat.id)!.cell).toBeNull()
  })
})

describe('缺少记录（上一场景没有该生物的记录）', () => {
  const fixture = 'cross-block-delegation'
  const STEP: Record<string, Cell> = { up: { x: 0, y: -1 }, right: { x: 1, y: 0 }, down: { x: 0, y: 1 }, left: { x: -1, y: 0 } }
  const allowedCells = (town: FloorLayout, creature: AmbientCreature, decor: ReadonlySet<string>): Cell[] => {
    const cells: Cell[] = []
    for (let y = 0; y < town.height; y++) for (let x = 0; x < town.width; x++) if (isAmbientCellAllowed(town, rules, creature, { x, y }, decor)) cells.push({ x, y })
    return cells
  }

  it('缺少记录：上一场景 ambient 为 [] 且村民站在各生物锚点上时，没有一只落在锚点上、都不与村民同格，落点在各自允许格内（改动前该用例必须红）', () => {
    const { town, creatures } = townOf(fixture)
    const decor = ambientDecor(town, rules)
    const villagers = creatures.map((creature) => creature.anchor)
    const settled = stepAmbient(rules, town, creatures, [], 0, 1, villagers)
    for (const creature of creatures) {
      const now = settled.find((item) => item.id === creature.id)!
      expect(at(now.cell), creature.id).not.toBe(at(creature.anchor))
      expect(villagers.map(at), creature.id).not.toContain(at(now.cell))
      expect(now, creature.id).toMatchObject({ moving: true })
      expect(rules.relocateOrder, creature.id).toContain(now.facing)
      expect(manhattanOf(now.cell!, creature.anchor), creature.id).toBeLessThanOrEqual(creature.radius)
      expect(isAmbientCellAllowed(town, rules, creature, now.cell!, decor), `${creature.id} ${at(now.cell)}`).toBe(true)
    }
    // 没有村民时保持原行为：全部落在锚点不动
    expect(stepAmbient(rules, town, creatures, [], 0, 1, [])).toEqual(creatures.map((creature) => ({ id: creature.id, species: creature.species, cell: creature.anchor, facing: 'down', moving: false })))
  })

  it('缺少记录：上一场景只缺狗的记录时，狗先落锚点再让位；有记录的三只同 tick 重建原样沿用上一拍，不受影响', () => {
    const { town, creatures } = townOf(fixture)
    const dog = creatureOf(creatures, 'ambient-block-0-dog')
    const decor = ambientDecor(town, rules)
    const recorded = creatures.filter((creature) => creature.id !== dog.id).map((creature) => ({ id: creature.id, species: creature.species, cell: creature.anchor, facing: 'left', moving: true }))
    const villagers = [dog.anchor]
    const settled = stepAmbient(rules, town, creatures, recorded, 1, 1, villagers)
    const moved = settled.find((item) => item.id === dog.id)!
    expect(at(moved.cell)).not.toBe(at(dog.anchor))
    expect(villagers.map(at)).not.toContain(at(moved.cell))
    expect(moved.moving).toBe(true)
    expect(isAmbientCellAllowed(town, rules, dog, moved.cell!, decor)).toBe(true)
    expect(settled.filter((item) => item.id !== dog.id)).toEqual(recorded)
  })

  it('缺少记录：锚点被占时按 relocateOrder 找第一个合法相邻格；四邻不可用再取允许格内最近格；允许格全被占则 cell 为 null', () => {
    const { town, creatures } = townOf(fixture)
    const cat = creatureOf(creatures, 'ambient-plaza-cat')
    const decor = ambientDecor(town, rules)
    const allowed = allowedCells(town, cat, decor)
    const neighbours = rules.relocateOrder.map((dir) => ({ x: cat.anchor.x + STEP[dir]!.x, y: cat.anchor.y + STEP[dir]!.y }))
    // 四邻：锚点被占 → 第一个合法相邻格（up 在前，(2,10) 可用）
    const toNeighbour = stepAmbient(rules, town, creatures, [], 0, 1, [cat.anchor]).find((item) => item.id === cat.id)!
    expect(manhattanOf(toNeighbour.cell!, cat.anchor)).toBe(1)
    expect(toNeighbour).toMatchObject({ moving: true, facing: 'up' })
    // 四邻里唯一合法的 (2,10) 也被占 → 允许格内距锚点最近的格：距离 2 的候选 (2,9)、(1,10)、(3,10)、(0,11)、(4,11) 里取 y 最小 → (2,9)
    const legalNeighbours = neighbours.filter((cell) => isAmbientCellAllowed(town, rules, cat, cell, decor))
    expect(legalNeighbours).toEqual([{ x: 2, y: 10 }])
    const boxed = stepAmbient(rules, town, creatures, [], 0, 1, [cat.anchor, ...legalNeighbours]).find((item) => item.id === cat.id)!
    expect(boxed).toMatchObject({ cell: { x: 2, y: 9 }, moving: true, facing: 'up' })
    // 允许格全被占 → cell 为 null
    expect(stepAmbient(rules, town, creatures, [], 0, 1, allowed).find((item) => item.id === cat.id)!.cell).toBeNull()
  })
})
