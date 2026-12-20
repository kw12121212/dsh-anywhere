import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { encodeLayout, layoutTown, readLayoutRules } from './layout'
import { buildSceneModel, type SceneModel } from './model'
import { parseSceneSpec } from './spec'
import { envelopeValue, fixturePath, loadSceneSpec, repoRoot } from './testkit'

const spec = loadSceneSpec()
const rules = readLayoutRules(spec)
const stateOf = (fixtureId: string): unknown => envelopeValue(fixturePath(fixtureId, 'state'))
const openFloorId = spec.string('model', 'model-floors-from-sections', 'openFloorId')

describe('缺字段降级（degrade-missing-field、degrade-member-fallback）', () => {
  const model = buildSceneModel(spec, stateOf('degrade-missing-fields'))

  it('没有 sections 时只有开放工位区一层', () => {
    expect(model.floors.map((floor) => [floor.floorId, floor.index])).toEqual([[openFloorId, 0]])
  })

  it('房间的 sectionId 缺失时归开放工位区', () => {
    expect(model.rooms.map((room) => [room.roomId, room.floorId])).toEqual([['session-room-1', openFloorId]])
  })

  it('mainBotIds 缺失时取 mainBotId 单值', () => {
    expect(model.botFacts.map((fact) => [fact.botId, fact.isMainBot])).toEqual([
      ['session-bot-a', true],
      ['session-bot-b', false]
    ])
  })

  it('名称与颜色缺失为 null，能力缺失为空数组，家的判定照常命中第一步', () => {
    const a = model.factOf.get('session-bot-a')
    expect([a?.name, a?.color, a?.capabilities, a?.role]).toEqual([null, null, [], '分析师'])
    expect(model.homes).toEqual([
      { botId: 'session-bot-a', floorId: openFloorId, roomId: 'session-room-1', appliedStep: 1 },
      { botId: 'session-bot-b', floorId: openFloorId, roomId: 'session-room-1', appliedStep: 1 }
    ])
  })

  it('整份 state 缺失或畸形时也不报错：只有开放工位区，没有任何小人与房间', () => {
    for (const state of [null, undefined, 42, [], { bots: 'x', rooms: [null, 3], sections: [{}] }]) {
      const degraded = buildSceneModel(spec, state)
      expect(degraded.floors.map((floor) => floor.floorId)).toEqual([openFloorId])
      expect(degraded.rooms).toEqual([])
      expect(degraded.homes).toEqual([])
      expect(degraded.agents).toEqual([])
    }
  })
})

describe('超过 12 间房的小镇街区（layout-block-order、layout-block-street、layout-block-streets）', () => {
  const model: SceneModel = buildSceneModel(spec, stateOf('over-12-rooms'))
  const floors = model.floors.map((floor) => floor.floorId)
  const layout = layoutTown(rules, 'sec-alpha', floors, model.rooms, openFloorId, model.openMembers.length + model.agents.length)

  it('13 栋排成一条街道 12 栋加下方第二条街道 1 栋，街道行依次在 8 与 26', () => {
    expect(layout.rooms.length).toBe(13)
    expect(layout.rooms.filter((room) => room.y === 0).length).toBe(6)
    expect(layout.rooms.filter((room) => room.y === 9).length).toBe(6)
    expect(layout.rooms.filter((room) => room.y === 18).length).toBe(1)
    expect(layout.corridorRows.map((row) => [row.xFrom, row.xTo, row.y])).toEqual([
      [5, 52, 8],
      [6, 52, 26]
    ])
  })

  it('小镇宽等于最右建筑右边界加 1，高等于最下街道行加 1；支路列从主路行铺到最后一条街道行', () => {
    expect(layout.width).toBe(53)
    expect(layout.height).toBe(27)
    expect(layout.corridorColumns).toEqual([{ x: 5, yFrom: 8, yTo: 26 }])
  })

  it('建筑按 roomId 码点升序处理，不依赖 rooms 数组顺序', () => {
    const ids = layout.rooms.map((room) => room.roomId)
    expect(ids[0]).toBe('session-room-01')
    expect(ids[12]).toBe('session-room-13')
    const base = stateOf('over-12-rooms') as { rooms: unknown[] }
    const shuffled = buildSceneModel(spec, { ...base, rooms: [...base.rooms].reverse() })
    const relaid = layoutTown(rules, 'sec-alpha', floors, shuffled.rooms, openFloorId, shuffled.openMembers.length + shuffled.agents.length)
    expect(encodeLayout(relaid)).toEqual(encodeLayout(layout))
  })
})

describe('楼层、名册与 Agent 建模（model-floors-from-sections、model-main-bot、model-agent-sprite）', () => {
  it('楼层按 sections 数组顺序；与开放工位区同名的分组和重复分组不单列', () => {
    const model = buildSceneModel(spec, {
      sections: [{ id: openFloorId, name: '冒名' }, { id: 's1', name: '一' }, { id: 's1', name: '重复' }, null, { name: '缺 id' }],
      bots: [],
      rooms: []
    })
    expect(model.floors.map((floor) => [floor.floorId, floor.index, floor.name])).toEqual([
      ['s1', 0, '一'],
      [openFloorId, 1, '开放工位区']
    ])
  })

  it('开放工位区的名称取规格登记的名称（model-floors-from-sections）', () => {
    expect(spec.string('model', 'model-floors-from-sections', 'openFloorName')).toBe('开放工位区')
    expect(buildSceneModel(spec, {}).floors[0]?.name).toBe('开放工位区')
  })

  it('mainBotIds 数组优先于 mainBotId 单值', () => {
    const model = buildSceneModel(spec, { bots: [{ id: 'a' }, { id: 'b' }], mainBotIds: ['b'], mainBotId: 'a', rooms: [] })
    expect(model.botFacts.map((fact) => fact.isMainBot)).toEqual([false, true])
  })

  it('名册里没有的群成员只有 id、归开放工位区，家按第二步落到房间所在楼层（model-member-attribution）', () => {
    const model = buildSceneModel(spec, { sections: [{ id: 's1', name: '一' }], rooms: [{ id: 'r1', sectionId: 's1', members: ['ghost', 'ghost'] }], bots: [] })
    const ghost = model.factOf.get('ghost')
    expect([ghost?.name, ghost?.role, ghost?.color, model.botFloor.get('ghost')]).toEqual([null, null, null, openFloorId])
    expect(model.homeOf.get('ghost')).toEqual({ botId: 'ghost', floorId: 's1', roomId: 'r1', appliedStep: 2 })
    expect(model.openMembers).toEqual([])
  })

  it('会话 id 集合取 sessionId 与 parts 的并集，去重后升序（model-bot-sessions）', () => {
    const model = buildSceneModel(spec, { bots: [{ id: 'a', sessionId: 's2', parts: ['s1', 's2', ''] }], rooms: [] })
    expect(model.sessions.get('a')).toEqual(['s1', 's2'])
  })

  it('重复 id 的 Bot 与房间都只取第一条', () => {
    const model = buildSceneModel(spec, {
      bots: [{ id: 'a', name: '甲' }, { id: 'a', name: '乙' }],
      rooms: [{ id: 'r1', name: '一', members: ['a'] }, { id: 'r1', name: '二', members: [] }]
    })
    expect(model.botFacts.length).toBe(1)
    expect(model.factOf.get('a')?.name).toBe('甲')
    expect(model.rooms.length).toBe(1)
    expect(model.rooms[0]?.name).toBe('一')
  })

  it('Agent 只取有 id 的条目、重复 id 取第一条、按 agentId 升序，sectionId 不参与楼层判定', () => {
    const model = buildSceneModel(spec, {
      agents: [{ id: 'z', sectionId: 'nope' }, null, { name: '缺 id' }, 3, { id: 'a', name: '甲' }, { id: 'a', name: '重复' }, { id: 'm', sectionId: '' }]
    })
    expect(model.agents).toEqual([
      { agentId: 'a', name: '甲' },
      { agentId: 'm', name: null },
      { agentId: 'z', name: null }
    ])
    expect(buildSceneModel(spec, { agents: 'not-an-array' }).agents).toEqual([])
    expect(buildSceneModel(spec, { agents: [{ id: '' }, { id: '  ' }] }).agents).toEqual([])
  })
})

describe('布局规则的一致性门（scene-determinism-no-impl-freedom）', () => {
  it('每条街道的栋数不是每侧上限的两倍时拒绝布局', () => {
    const copy = JSON.parse(readFileSync(`${repoRoot}testdata/pixel-office/scene-spec.json`, 'utf8')) as { partitions: { layout: { rules: { id: string; params: Record<string, unknown> }[] } } }
    copy.partitions.layout.rules.find((rule) => rule.id === 'layout-block-street')!.params.maxPerStreet = 14
    expect(() => readLayoutRules(parseSceneSpec(JSON.stringify(copy)))).toThrow('maxPerStreet')
  })
})
