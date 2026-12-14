import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { applyState, normalizeRound, statePayload, teamCounts } from './state'

const value = (name: string): unknown =>
  (JSON.parse(readFileSync(join(__dirname, '../../../testdata/dsbot', name), 'utf8')) as { value: unknown }).value

describe('statePayload（incremental-sync）', () => {
  it('没有本地快照时请求全量', () => {
    expect(statePayload(null)).toEqual({})
  })
  it('有快照时带 since 与 live', () => {
    expect(statePayload({ revision: 1694, liveKey: 'boot:306' })).toEqual({ since: 1694, live: 'boot:306' })
    expect(statePayload({ revision: '7' })).toEqual({ since: '7' })
    expect(statePayload({})).toEqual({})
  })
})

describe('applyState', () => {
  const full = value('state-full.json') as Record<string, unknown>

  it('全量应答整份替换并标记变化', () => {
    const applied = applyState(null, full)
    expect(applied?.changed).toBe(true)
    expect(applied?.state['revision']).toBe(full['revision'])
  })

  it('unchanged 三键应答零负载：不变化，只翻新 liveKey', () => {
    const applied = applyState(full, value('state-unchanged.json'))
    expect(applied?.changed).toBe(false)
    expect(applied?.state['liveKey']).toBe('985ced2c-1533-4c38-ad0a-21fcfa30e416:306')
    expect(applied?.state['bots']).toBe(full['bots'])
  })

  it('unchanged 附带 live 字段时只覆盖这些字段', () => {
    const applied = applyState(full, value('state-unchanged-live.json'))
    expect(applied?.changed).toBe(true)
    expect(applied?.state['work']).toEqual((value('state-unchanged-live.json') as Record<string, unknown>)['work'])
    expect(applied?.state['rooms']).toBe(full['rooms'])
  })

  it('无本地快照时的 unchanged 与非对象应答无法应用', () => {
    expect(applyState(null, value('state-unchanged.json'))).toBeNull()
    expect(applyState(full, [])).toBeNull()
  })
})

describe('teamCounts', () => {
  it('按数组字段计数，缺失或形态不符为 null', () => {
    expect(teamCounts({ bots: [1, 2], rooms: [], sections: 'x' })).toEqual({ bots: 2, rooms: 0, sections: null, agents: null })
    expect(teamCounts(null)).toEqual({ bots: null, rooms: null, sections: null, agents: null })
  })
})

describe('normalizeRound（running 与 speaking 三种形态）', () => {
  it('布尔', () => {
    expect(normalizeRound(true)).toEqual({ active: true, members: [] })
    expect(normalizeRound(false)).toEqual({ active: false, members: [] })
  })
  it('单值', () => {
    expect(normalizeRound('bot-1')).toEqual({ active: true, members: ['bot-1'] })
    expect(normalizeRound('')).toEqual({ active: false, members: [] })
  })
  it('旧数组', () => {
    expect(normalizeRound(['a', '', 1, 'b'])).toEqual({ active: true, members: ['a', 'b'] })
    expect(normalizeRound([])).toEqual({ active: false, members: [] })
  })
  it('缺失或其他形态视为未进行', () => {
    expect(normalizeRound(undefined)).toEqual({ active: false, members: [] })
    expect(normalizeRound({})).toEqual({ active: false, members: [] })
  })
})
