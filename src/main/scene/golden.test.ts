import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { benchCells, readAmbientRules, treeCells } from './ambient'
import { readIdleStrollRules } from './idle-stroll'
import { encodeLayout, layoutTown, readLayoutRules } from './layout'
import { buildSceneModel } from './model'
import { buildScene, encodeScene, parsePreviousScene } from './scene'
import { codepointCompare, parseSceneSpec, SceneSpecError, type SceneSpec } from './spec'
import { envelopeValue, fixturePath, loadAtlas, loadExpected, loadSceneSpec, manifestEntry, repoRoot } from './testkit'

const spec = loadSceneSpec()
const atlas = loadAtlas()

/** 规范化：对象键按码点字典序重排，数组保持顺序（serialization-key-order、serialization-structural-compare）。 */
function normalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalize)
  if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>
    return Object.fromEntries(Object.keys(record).sort(codepointCompare).map((key) => [key, normalize(record[key])]))
  }
  return value
}

const inputs = (fixtureId: string): { state: unknown; live: unknown } => ({
  state: envelopeValue(fixturePath(fixtureId, 'state')),
  live: envelopeValue(fixturePath(fixtureId, 'live'))
})

describe('golden：家的判定（model-home-resolution）', () => {
  const expected = loadExpected('home-resolution')
  const model = buildSceneModel(spec, inputs('home-resolution').state)
  const result = {
    floors: model.floors.map((floor) => ({ floorId: floor.floorId, index: floor.index, name: floor.name })),
    homes: model.homes.map((home) => ({ botId: home.botId, floorId: home.floorId, roomId: home.roomId, appliedStep: home.appliedStep }))
  }

  it('输出与 expected/home-resolution.json 规范化后逐项一致', () => {
    expect(normalize(result)).toEqual(normalize(expected.result))
  })

  it('三步各有命中：六个 Bot 依次命中第 1、1、2、3、2、2 步', () => {
    expect(model.homes.map((home) => home.appliedStep)).toEqual([1, 1, 2, 3, 2, 2])
  })

  it('比较对取值变化敏感：改一个 roomId 或步数就不再相等', () => {
    const changed = JSON.parse(JSON.stringify(expected.result)) as { homes: { roomId: string | null; appliedStep: number }[] }
    changed.homes[0]!.roomId = 'session-room-9'
    expect(normalize(result)).not.toEqual(normalize(changed))
    const stepChanged = JSON.parse(JSON.stringify(expected.result)) as typeof changed
    stepChanged.homes[3]!.appliedStep = 2
    expect(normalize(result)).not.toEqual(normalize(stepChanged))
  })

  it('键序不携带语义：只换键序的快照算一致，输出的键按码点升序书写', () => {
    expect(Object.keys(result.homes[0] as object)).toEqual(['botId', 'floorId', 'roomId', 'appliedStep'])
    expect(Object.keys(result.floors[0] as object)).toEqual(['floorId', 'index', 'name'])
    const reordered = { homes: result.homes.map((home) => ({ roomId: home.roomId, floorId: home.floorId, botId: home.botId, appliedStep: home.appliedStep })), floors: result.floors }
    expect(normalize(reordered)).toEqual(normalize(expected.result))
  })

  it('快照引用的规则都存在于规格的 model 与 serialization 分区（scene-rule-ids-stable）', () => {
    const registered = new Set([...spec.partitions.model, ...spec.partitions.serialization].map((rule) => rule.id))
    for (const ruleId of expected.coversRules) expect(registered.has(ruleId), ruleId).toBe(true)
  })

  it('输入夹具与期望快照为 UTF-8 无 BOM（serialization-json-only）', () => {
    const paths = [...Object.values(manifestEntry('rule-home-resolution').files), 'testdata/pixel-office/expected/home-resolution.json']
    expect(paths.length).toBe(3)
    for (const path of paths) {
      const bytes = readFileSync(`${repoRoot}${path}`) as Buffer
      expect(bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), path).toBe(false)
    }
  })
})

describe('golden：小镇布局（layout 分区，simple-packing 夹具）', () => {
  const expected = loadExpected('simple-packing')
  const { state, live } = inputs('simple-packing')
  const scene = buildScene(spec, atlas, state, live, null, 0)
  const layout = scene.layouts.get('sec-alpha')

  it('楼层布局编码后与 expected/simple-packing.json 规范化后逐项一致', () => {
    expect(layout).toBeDefined()
    expect(normalize(encodeLayout(layout!))).toEqual(normalize(expected.result))
  })

  it('比较对取值变化敏感：挪动一扇门或一个工位就不再相等', () => {
    const changed = JSON.parse(JSON.stringify(expected.result)) as { rooms: { door: { x: number }; seats: { x: number }[] }[] }
    changed.rooms[0]!.door.x += 1
    expect(normalize(encodeLayout(layout!))).not.toEqual(normalize(changed))
    const seatMoved = JSON.parse(JSON.stringify(expected.result)) as typeof changed
    seatMoved.rooms[1]!.seats[0]!.x += 1
    expect(normalize(encodeLayout(layout!))).not.toEqual(normalize(seatMoved))
  })

  it('输出坐标全是整数（serialization-integer-coordinates）', () => {
    const encoded = encodeLayout(layout!) as { floorWidth: number; floorHeight: number; rooms: { x: number; y: number; door: { x: number; y: number } }[] }
    expect(Number.isInteger(encoded.floorWidth)).toBe(true)
    expect(Number.isInteger(encoded.floorHeight)).toBe(true)
    for (const room of encoded.rooms) expect([room.x, room.y, room.door.x, room.door.y].every(Number.isInteger)).toBe(true)
  })

  it('快照引用的规则都存在于规格的 layout 分区', () => {
    const registered = new Set(spec.partitions.layout.map((rule) => rule.id))
    for (const ruleId of expected.coversRules) expect(registered.has(ruleId), ruleId).toBe(true)
  })

  it('布局参数读自规格而不是写死：把广场与首个街区之间的道路列数改成 2 后整列建筑右移一格（scene-spec-single-source）', () => {
    const copy = JSON.parse(readFileSync(`${repoRoot}testdata/pixel-office/scene-spec.json`, 'utf8')) as {
      partitions: { layout: { rules: { id: string; params: Record<string, unknown> }[] } }
    }
    const roads = copy.partitions.layout.rules.find((rule) => rule.id === 'layout-plaza-and-roads')
    roads!.params.plazaGapWidth = 2
    const wider = readLayoutRules(parseSceneSpec(JSON.stringify(copy)))
    const model = buildSceneModel(parseSceneSpec(JSON.stringify(copy)), state)
    const boxes = (rules: ReturnType<typeof readLayoutRules>): { roomId: string; x: number; y: number }[] =>
      layoutTown(rules, 'sec-alpha', model.floors.map((floor) => floor.floorId), model.rooms, model.openFloorId, model.openMembers.length + model.agents.length)
        .rooms.map((box) => ({ roomId: box.roomId, x: box.x, y: box.y }))
    expect(boxes(readLayoutRules(spec))).toEqual([
      { roomId: 'session-room-a', x: 6, y: 0 },
      { roomId: 'session-room-b', x: 6, y: 9 }
    ])
    expect(boxes(wider)).toEqual([
      { roomId: 'session-room-a', x: 7, y: 0 },
      { roomId: 'session-room-b', x: 7, y: 9 }
    ])
  })
})

type RuleCopy = { id: string; params: Record<string, unknown> }
type SpecCopy = { partitions: { ambient: { rules: RuleCopy[] }; layout: { rules: RuleCopy[] }; states: { rules: RuleCopy[] } } }

/** 改一份规格副本里的一个参数（layout、states 或 ambient 分区），再按副本重新解析；用来证明快照确实读自规格。 */
function specWithParam(partition: 'layout' | 'states' | 'ambient', ruleId: string, param: string, value: unknown): SceneSpec {
  const copy = JSON.parse(readFileSync(`${repoRoot}testdata/pixel-office/scene-spec.json`, 'utf8')) as SpecCopy
  const rule = copy.partitions[partition].rules.find((item) => item.id === ruleId)
  if (rule === undefined) throw new Error(`场景规格里没有规则 ${ruleId}`)
  rule.params[param] = value
  return parseSceneSpec(JSON.stringify(copy))
}

function specWithLayoutParam(ruleId: string, param: string, value: unknown): SceneSpec {
  return specWithParam('layout', ruleId, param, value)
}

function frozenScene(id: string, specOverride: SceneSpec = spec) {
  const entry = manifestEntry(`rule-${id}`)
  const state = envelopeValue(entry.files.state!)
  const live = entry.files.live ? envelopeValue(entry.files.live) : null
  const prev = entry.files.previousScene ? parsePreviousScene(JSON.parse(readFileSync(`${repoRoot}${entry.files.previousScene}`, 'utf8'))) : null
  return buildScene(specOverride, atlas, state, live, prev, entry.tick)
}

describe('golden：完整冻结场景快照集（electron-office-walk 冻结，pixel-town-scene-spec 按小镇布局重冻）', () => {
  // 每份快照由参考实现 buildScene + encodeScene 产出（键按码点升序，比较前规范化）：
  // - removed-from-room：被移出群的小人从南侧建筑工位沿路走回家的第一 tick；
  // - same-cell-conflict：两个委派去同一栋建筑的小人下一格相同，后结算者单个 tick 内触发错位；
  // - cross-block-delegation：跨街区委派的第一 tick，只走到相邻格、floorId 指向目标街区，不跳入口格；
  // - over-12-rooms：13 栋建筑覆盖同一条街道 12 栋与第二条街道、支路；
  // - main-bot-outfit / degrade-missing-fields / agent-sprite：外观派生、降级与 Agent 小人，坐标随小镇布局重冻；
  // - idle-stroll：空闲踱步的 tick 1（electron-office-idle-stroll 冻结）：奇数不起步、步数 1 首段不走、工位桌阻挡、走一步、连走与广场半径。
  // - ambient-actors：环境生物的 tick 60（electron-office-ambient-actors 冻结）：两个街区的狗与蝴蝶各自第三次步进，狗撞外墙留在 (6,18)、蝴蝶飞到 (13,16)；猫与鸟在长椅旁、树旁不动。
  const frozenFixtures = [
    { id: 'removed-from-room', manifestId: 'rule-removed-from-room' },
    { id: 'same-cell-conflict', manifestId: 'rule-same-cell-conflict' },
    { id: 'cross-block-delegation', manifestId: 'rule-cross-block-delegation' },
    { id: 'over-12-rooms', manifestId: 'rule-over-12-rooms' },
    { id: 'main-bot-outfit', manifestId: 'rule-main-bot-outfit' },
    { id: 'degrade-missing-fields', manifestId: 'rule-degrade-missing-fields' },
    { id: 'agent-sprite', manifestId: 'rule-agent-sprite' },
    { id: 'idle-stroll', manifestId: 'rule-idle-stroll' },
    { id: 'ambient-actors', manifestId: 'rule-ambient-actors' }
  ] as const

  for (const { id, manifestId } of frozenFixtures) {
    it(`${id} 输出与冻结快照 expected/${id}.json 规范化后逐项一致`, () => {
      const expected = loadExpected(id)
      // manifestEntry 在来源清单里查不到 manifestId 时直接抛错：每份快照的输入都已登记。
      const scene = frozenScene(id)
      expect(normalize(encodeScene(scene))).toEqual(normalize(expected.result))
    })
  }

  type FrozenBot = { botId: string; cell: { x: number; y: number } | null }

  it('敏感性：街间隔行数 layout-block-streets.streetGapRows 由 1 改 0 后第二条街道上移一行，只有第 13 栋里的小人离开冻结格', () => {
    const frozen = normalize(loadExpected('over-12-rooms').result) as { bots: FrozenBot[] }
    const changed = normalize(encodeScene(frozenScene('over-12-rooms', specWithLayoutParam('layout-block-streets', 'streetGapRows', 0)))) as { bots: FrozenBot[] }
    expect(changed).not.toEqual(frozen)
    const moved = changed.bots.filter((bot, index) => JSON.stringify(bot.cell) !== JSON.stringify(frozen.bots[index]!.cell)).map((bot) => bot.botId)
    expect(moved).toEqual(['session-bot-13'])
    const frozenBot = frozen.bots.find((bot) => bot.botId === 'session-bot-13')!.cell!
    const changedBot = changed.bots.find((bot) => bot.botId === 'session-bot-13')!.cell!
    expect(changedBot).toEqual({ x: frozenBot.x, y: frozenBot.y - 1 })
  })

  it('敏感性：同侧建筑间隔 layout-block-street.gapWidth 由 1 改 2 后下一个街区整体右移，跨街区快照不再相等', () => {
    const frozen = normalize(loadExpected('cross-block-delegation').result)
    const changed = normalize(encodeScene(frozenScene('cross-block-delegation', specWithLayoutParam('layout-block-street', 'gapWidth', 2)))) as { bots: FrozenBot[] }
    expect(changed).not.toEqual(frozen)
    // sec-alpha 只有 x 等于 6 的一栋建筑，间距不影响它；sec-beta 的建筑从 x 等于 14 右移到 15。
    const cellOf = (bots: FrozenBot[], botId: string): string => JSON.stringify(bots.find((bot) => bot.botId === botId)!.cell)
    expect(cellOf(changed.bots, 'session-bot-a')).toBe(cellOf((frozen as { bots: FrozenBot[] }).bots, 'session-bot-a'))
    const beta = changed.bots.find((bot) => bot.botId === 'session-bot-b')!.cell!
    const frozenBeta = (frozen as { bots: FrozenBot[] }).bots.find((bot) => bot.botId === 'session-bot-b')!.cell!
    expect(beta).toEqual({ x: frozenBeta.x + 1, y: frozenBeta.y })
  })

  it('敏感性：门朝向 layout-door.wall 改成实现不支持的取值时读布局规则即抛错，不静默沿用旧朝向', () => {
    expect(() => readLayoutRules(specWithLayoutParam('layout-door', 'wall', 'bottom-only'))).toThrow(SceneSpecError)
  })
})

/** 从夹具登记的上一场景起逐 tick 推进到 until（含），返回末场景的编码；踱步是多 tick 行为，只看登记的那一 tick 不够。 */
function strollTo(id: string, specOverride: SceneSpec, until: number): ReturnType<typeof encodeScene> {
  const entry = manifestEntry(`rule-${id}`)
  const state = envelopeValue(entry.files.state!)
  const live = entry.files.live ? envelopeValue(entry.files.live) : null
  let previous = entry.files.previousScene ? parsePreviousScene(JSON.parse(readFileSync(`${repoRoot}${entry.files.previousScene}`, 'utf8'))) : null
  let last: ReturnType<typeof buildScene> | null = null
  for (let tick = (previous?.tick ?? -1) + 1; tick <= until; tick++) {
    last = buildScene(specOverride, atlas, state, live, previous, tick)
    previous = { tick, bots: last.bots }
  }
  if (last === null) throw new Error(`夹具 ${id} 没有推进到 tick ${until}`)
  return encodeScene(last)
}

describe('golden：空闲踱步（electron-office-idle-stroll，rule-idle-stroll 夹具由参考实现冻结）', () => {
  type StrollBot = { botId: string; cell: { x: number; y: number } | null; moving: boolean; facing: string; waitTicks: number; status: string }
  const botsOf = (scene: unknown): StrollBot[] => (normalize(scene) as { bots: StrollBot[] }).bots
  const cellOf = (bots: StrollBot[], botId: string): string => JSON.stringify(bots.find((bot) => bot.botId === botId)!.cell)

  it('冻结快照里：走一步的与连走的 moving 为假、朝向取踱步方向；奇数哈希、步数 1 首段不走、工位桌阻挡与另一房间的都留在工位；广场 Bot 在半径内走一格', () => {
    const bots = botsOf(loadExpected('idle-stroll').result)
    for (const [id, facing, cell] of [
      ['idle-c-left-2', 'left', { x: 7, y: 7 }],
      ['idle-f-up-27', 'up', { x: 8, y: 11 }],
      ['idle-e-plaza-1', 'left', { x: 0, y: 17 }]
    ] as const) {
      expect(cellOf(bots, id), id).toBe(JSON.stringify(cell))
      expect(bots.find((bot) => bot.botId === id), id).toMatchObject({ moving: false, facing, waitTicks: 0, status: 'idle' })
    }
    for (const [id, cell] of [
      ['idle-a-up-2', { x: 8, y: 2 }],
      ['idle-b-stay-0', { x: 10, y: 2 }],
      ['idle-d-desk-5', { x: 10, y: 7 }],
      ['session-bot-c', { x: 8, y: 21 }]
    ] as const) {
      expect(cellOf(bots, id), id).toBe(JSON.stringify(cell))
    }
  })

  it('连走的 Bot 在 tick 2 再走一步、tick 3 起留在原地，到本段在 tick 39 结束都不再动；tick 40 进入新的一段后各自按新的哈希决定', () => {
    const at2 = botsOf(strollTo('idle-stroll', spec, 2))
    expect(cellOf(at2, 'idle-f-up-27')).toBe(JSON.stringify({ x: 8, y: 10 }))
    for (const tick of [3, 20, 39]) {
      for (const bot of at2) expect(cellOf(botsOf(strollTo('idle-stroll', spec, tick)), bot.botId), `${bot.botId}@${tick}`).toBe(cellOf(at2, bot.botId))
    }
    // idle-b-stay-0 在段 0 是奇数，到 tick 40 换了哈希后起步，离开工位
    expect(cellOf(botsOf(strollTo('idle-stroll', spec, 40)), 'idle-b-stay-0')).not.toBe(JSON.stringify({ x: 10, y: 2 }))
  })

  it('敏感性：段长 intervalTicks 由 40 改 41 后 tick 41 落在不同的段，踱步结果不再等于按冻结规则推进的结果', () => {
    expect(normalize(strollTo('idle-stroll', specWithParam('states', 'states-idle-stroll', 'intervalTicks', 41), 41))).not.toEqual(normalize(strollTo('idle-stroll', spec, 41)))
  })

  it('敏感性：方向位段 directionShift 由 1 改 2 后起步方向改变，tick 1 的结果不再等于冻结快照', () => {
    const changed = normalize(encodeScene(frozenScene('idle-stroll', specWithParam('states', 'states-idle-stroll', 'directionShift', 2))))
    expect(changed).not.toEqual(normalize(loadExpected('idle-stroll').result))
  })

  it('敏感性：步数位段 stepsShift 由 3 改 6 后连走的 Bot 步数改变，tick 2 的结果不再等于按冻结规则推进的结果', () => {
    expect(normalize(strollTo('idle-stroll', specWithParam('states', 'states-idle-stroll', 'stepsShift', 6), 2))).not.toEqual(normalize(strollTo('idle-stroll', spec, 2)))
  })

  it('敏感性：哈希输入 hashInput 的分隔符改成实现不支持的取值时读踱步规则即抛错，不静默沿用旧输入', () => {
    expect(() => readIdleStrollRules(specWithParam('states', 'states-idle-stroll', 'hashInput', 'segmentIndex:botId'))).toThrow(SceneSpecError)
  })
})

/** 从首帧（没有上一场景）起逐 tick 推进到 until（含），上一场景连同环境生物一起带下去；返回末场景的编码。 */
function simulateTo(id: string, specOverride: SceneSpec, until: number): ReturnType<typeof encodeScene> {
  const entry = manifestEntry(`rule-${id}`)
  const state = envelopeValue(entry.files.state!)
  const live = entry.files.live ? envelopeValue(entry.files.live) : null
  let previous: ReturnType<typeof parsePreviousScene> = null
  let last: ReturnType<typeof buildScene> | null = null
  for (let tick = 0; tick <= until; tick++) {
    last = buildScene(specOverride, atlas, state, live, previous, tick)
    previous = { tick, bots: last.bots, ambient: last.ambient }
  }
  if (last === null) throw new Error(`夹具 ${id} 没有推进到 tick ${until}`)
  return encodeScene(last)
}

describe('golden：环境生物（electron-office-ambient-actors，rule-ambient-actors 夹具由参考实现冻结）', () => {
  type FrozenAmbient = { id: string; species: string; cell: { x: number; y: number } | null; facing: string; moving: boolean }
  const ambientOf = (scene: unknown): FrozenAmbient[] => (normalize(scene) as { ambient: FrozenAmbient[] }).ambient
  const one = (scene: unknown, id: string): FrozenAmbient => ambientOf(scene).find((item) => item.id === id)!

  it('冻结快照里：狗在 tick 40 走到 (6,18)、tick 60 撞外墙留在原格且朝向沿用 right；蝴蝶飞到 (13,16) 朝 up；猫在长椅旁 (2,21)、鸟在树旁 (1,23) 不动', () => {
    const frozen = loadExpected('ambient-actors').result
    expect(ambientOf(frozen).map((item) => item.id)).toEqual(['ambient-block-0-dog', 'ambient-block-1-butterfly', 'ambient-plaza-bird', 'ambient-plaza-cat'])
    expect(one(frozen, 'ambient-block-0-dog')).toMatchObject({ cell: { x: 6, y: 18 }, facing: 'right', moving: false })
    expect(one(frozen, 'ambient-block-1-butterfly')).toMatchObject({ cell: { x: 13, y: 16 }, facing: 'up', moving: true })
    for (const [id, cell] of [
      ['ambient-plaza-cat', { x: 2, y: 21 }],
      ['ambient-plaza-bird', { x: 1, y: 23 }]
    ] as const) {
      expect(one(frozen, id), id).toMatchObject({ cell, facing: 'down', moving: false })
    }
  })

  it('锚点与上一场景自洽：猫在第一张长椅右一格、鸟在最近的树格、狗在支路列与主路交点、蝴蝶在距街区锚点最近的草地；从首帧模拟到 tick 59 的记录就是登记的上一场景，到 tick 60 就是冻结快照', () => {
    const scene = frozenScene('ambient-actors')
    const town = scene.layouts.values().next().value!
    const rules = readAmbientRules(spec)
    const creature = (id: string) => scene.ambient.find((item) => item.id === id)!
    expect(creature('ambient-plaza-cat')).toMatchObject({ cell: { x: 2, y: 21 } })
    expect(benchCells(town)[0]).toEqual({ x: 1, y: 21 })
    expect(treeCells(town, rules)).toContainEqual({ x: 1, y: 23 })
    expect(creature('ambient-block-0-dog').cell).not.toEqual(null)
    const entry = manifestEntry('rule-ambient-actors')
    const recordedFile = JSON.parse(readFileSync(`${repoRoot}${entry.files.previousScene!}`, 'utf8')) as { tick: number; bots: unknown; ambient: FrozenAmbient[] }
    expect(recordedFile.tick).toBe(59)
    const at59 = simulateTo('ambient-actors', spec, 59) as { ambient: FrozenAmbient[]; bots: unknown }
    expect(at59.ambient).toEqual(recordedFile.ambient)
    expect(normalize(at59.bots)).toEqual(normalize(recordedFile.bots))
    expect(normalize(simulateTo('ambient-actors', spec, 60))).toEqual(normalize(loadExpected('ambient-actors').result))
  })

  it('敏感性：步长 stepIntervalTicks 由 20 改 21 后 tick 60 不再是步进时刻，蝴蝶留在 (13,17)，快照不再等于冻结结果', () => {
    const changed = normalize(encodeScene(frozenScene('ambient-actors', specWithParam('ambient', 'ambient-behavior', 'stepIntervalTicks', 21))))
    expect(changed).not.toEqual(normalize(loadExpected('ambient-actors').result))
    expect(one(changed, 'ambient-block-1-butterfly')).toMatchObject({ cell: { x: 13, y: 17 }, moving: false })
    expect(one(changed, 'ambient-block-0-dog')).toMatchObject({ cell: { x: 6, y: 18 }, moving: false })
  })

  it('敏感性：哈希输入 hashInput 的分隔符由 : 改 @ 后步进方向改变，从首帧模拟到 tick 60 的结果不再等于冻结快照', () => {
    const changed = simulateTo('ambient-actors', specWithParam('ambient', 'ambient-behavior', 'hashInput', 'ambientId@stepIndex'), 60)
    expect(normalize(changed)).not.toEqual(normalize(loadExpected('ambient-actors').result))
  })

  it('敏感性：方向表 directionOrder 换成 down,up,left,right 后同一个哈希落到另一个方向，快照不再等于冻结结果', () => {
    const changed = normalize(encodeScene(frozenScene('ambient-actors', specWithParam('ambient', 'ambient-behavior', 'directionOrder', 'down,up,left,right'))))
    expect(changed).not.toEqual(normalize(loadExpected('ambient-actors').result))
  })

  it('敏感性：街区物种循环 blockSpeciesCycle 由 dog,butterfly 改 butterfly,dog 后两个街区的生物对调、id 改变，快照不再等于冻结结果', () => {
    const changed = normalize(encodeScene(frozenScene('ambient-actors', specWithParam('ambient', 'ambient-spawn', 'blockSpeciesCycle', 'butterfly,dog')))) as { ambient: FrozenAmbient[] }
    expect(changed).not.toEqual(normalize(loadExpected('ambient-actors').result))
    expect(changed.ambient.map((item) => item.id)).toEqual(['ambient-block-0-butterfly', 'ambient-block-1-dog', 'ambient-plaza-bird', 'ambient-plaza-cat'])
  })
})
