import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { encodeLayout, layoutTown, readLayoutRules } from './layout'
import { buildSceneModel } from './model'
import { buildScene, encodeScene, parsePreviousScene } from './scene'
import { codepointCompare, parseSceneSpec } from './spec'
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

describe('golden：简单装箱（layout 分区）', () => {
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

describe('golden：完整冻结场景快照集（electron-office-walk）', () => {
  const frozenFixtures = [
    { id: 'removed-from-room', manifestId: 'rule-removed-from-room' },
    { id: 'same-cell-conflict', manifestId: 'rule-same-cell-conflict' },
    { id: 'cross-floor-delegation', manifestId: 'rule-cross-floor-delegation' },
    { id: 'over-12-rooms', manifestId: 'rule-over-12-rooms' },
    { id: 'main-bot-outfit', manifestId: 'rule-main-bot-outfit' },
    { id: 'degrade-missing-fields', manifestId: 'rule-degrade-missing-fields' },
    { id: 'agent-sprite', manifestId: 'rule-agent-sprite' }
  ] as const

  for (const { id, manifestId } of frozenFixtures) {
    it(`${id} 输出与冻结快照 expected/${id}.json 规范化后逐项一致`, () => {
      const entry = manifestEntry(manifestId)
      const expected = loadExpected(id)
      const state = envelopeValue(entry.files.state!)
      const live = entry.files.live ? envelopeValue(entry.files.live) : null
      const prev = entry.files.previousScene
        ? parsePreviousScene(JSON.parse(readFileSync(`${repoRoot}${entry.files.previousScene}`, 'utf8')))
        : null
      const scene = buildScene(spec, atlas, state, live, prev, entry.tick)
      expect(normalize(encodeScene(scene))).toEqual(normalize(expected.result))
    })
  }
})
