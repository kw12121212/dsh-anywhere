import { describe, expect, it } from 'vitest'
import { buildSceneModel } from './model'
import { buildScene, type Scene } from './scene'
import { loadAtlas, loadSceneSpec } from './testkit'

const spec = loadSceneSpec()
const atlas = loadAtlas()
const openFloorId = spec.string('model', 'model-floors-from-sections', 'openFloorId')
const defaultFacing = spec.string('states', 'states-moving', 'defaultFacing')

interface Input {
  state: Record<string, unknown>
  live: { work: Record<string, unknown> }
}
const agentSprite = (): Input => ({
  state: {
    sections: [{ id: 'sec-alpha', name: '研发部' }],
    bots: [{ id: 'session-bot-a', name: 'A', sessionId: 'session-bot-a' }, { id: 'session-bot-b', name: 'B' }, { id: 'session-bot-c' }],
    rooms: [],
    agents: [
      { id: 'agent-dsh', name: 'DSH Agent', sectionId: 'sec-alpha', sessions: ['agent-session-1'] },
      { name: '缺 id 的 Agent 条目' },
      { id: 'agent-dsh', name: '重复 id 的 Agent 条目', sessions: [] }
    ],
    mainBotIds: ['session-bot-a']
  },
  live: { work: { agents: { 'agent-dsh': { since: 1795000000000 } }, bots: {}, rooms: {}, approvals: [] } }
})

describe('DSH Agent 小人（model-agent-sprite、states-scene-agent-shape）', () => {
  const input = agentSprite()
  const scene: Scene = buildScene(spec, atlas, input.state, input.live, null, 0)

  it('只取有 id 的条目，重复 id 取第一条，不进入 bots 数组，也不参与家的确定', () => {
    const model = buildSceneModel(spec, input.state)
    expect(model.agents).toEqual([{ agentId: 'agent-dsh', name: 'DSH Agent' }])
    expect(scene.agents.map((agent) => agent.agentId)).toEqual(['agent-dsh'])
    expect(scene.bots.map((bot) => bot.botId)).toEqual(['session-bot-a', 'session-bot-b', 'session-bot-c'])
    expect(model.homes.map((home) => home.botId)).toEqual(['session-bot-a', 'session-bot-b', 'session-bot-c'])
    expect(model.openMembers).toEqual(['session-bot-a', 'session-bot-b', 'session-bot-c'])
  })

  it('记录字段恰为六个，floorId 恒为开放工位区，不走动', () => {
    const agent = scene.agents[0]
    expect(Object.keys(agent as object).sort()).toEqual(['agentId', 'cell', 'facing', 'floorId', 'moving', 'status'])
    expect(agent?.floorId).toBe(openFloorId)
    expect(agent?.moving).toBe(false)
    expect(agent?.facing).toBe(defaultFacing)
  })

  it('坐在三个开放区 Bot 之后的工位：Bot 占序号 0 到 2，Agent 接着取序号 3', () => {
    expect(scene.bots.map((bot) => bot.cell)).toEqual([
      { x: 1, y: 1 },
      { x: 3, y: 1 },
      { x: 1, y: 6 }
    ])
    expect(scene.agents[0]?.cell).toEqual({ x: 3, y: 6 })
  })

  it('开放区成员数按开放区 Bot 数加 Agent 数计算：3 加 1 得两行工位', () => {
    const layout = scene.layouts.get(openFloorId)
    expect(layout?.openSeatCount).toBe(4)
    expect(layout?.openArea).toEqual({ x: 0, y: 0, width: 5, height: 11 })
  })

  it('sectionId 不参与楼层判定：Agent 指向已有分组也仍在开放工位区', () => {
    expect(scene.agents[0]?.floorId).toBe(openFloorId)
    expect(scene.model.floors.map((floor) => floor.floorId)).toEqual(['sec-alpha', openFloorId])
  })

  it('状态只分工作中与空闲（states-agent）', () => {
    expect(scene.agents[0]?.status).toBe('working')
    const idleLive = { work: { ...input.live.work, agents: {} } }
    expect(buildScene(spec, atlas, input.state, idleLive, null, 0).agents[0]?.status).toBe('idle')
    const noAgents = { work: { bots: {} } }
    expect(buildScene(spec, atlas, input.state, noAgents, null, 0).agents[0]?.status).toBe('idle')
    const malformed = { work: { agents: ['agent-dsh'] } }
    expect(buildScene(spec, atlas, input.state, malformed, null, 0).agents[0]?.status).toBe('idle')
  })

  it('没有 Agent 时 agents 为空数组，也不为它预留空工位', () => {
    const base = {
      sections: [],
      bots: [{ id: 'b1' }, { id: 'b2' }],
      rooms: [],
      agents: [{ id: 'a1' }]
    }
    const withAgent = buildScene(spec, atlas, base, { work: {} }, null, 0)
    const withoutAgent = buildScene(spec, atlas, { ...base, agents: [] }, { work: {} }, null, 0)
    expect(withoutAgent.agents).toEqual([])
    expect(withoutAgent.layouts.get(openFloorId)?.openArea).toEqual({ x: 0, y: 0, width: 5, height: 6 })
    expect(withAgent.layouts.get(openFloorId)?.openArea).toEqual({ x: 0, y: 0, width: 5, height: 11 })
  })

  it('多个 Agent 按 agentId 升序接着开放区 Bot 取工位序号', () => {
    const scene = buildScene(
      spec,
      atlas,
      { sections: [], bots: [{ id: 'b1' }, { id: 'b2' }], rooms: [], agents: [{ id: 'agent-z' }, { id: 'agent-a' }] },
      { work: { agents: { 'agent-a': {}, 'agent-z': {} } } },
      null,
      0
    )
    expect(scene.agents.map((agent) => [agent.agentId, agent.cell])).toEqual([
      ['agent-a', { x: 1, y: 6 }],
      ['agent-z', { x: 3, y: 6 }]
    ])
  })
})
