// state 全量与 since/live 增量合并（tech/dsbot-api：incremental-sync、live-sync-043）。纯逻辑。
import { isRecord } from './api'

export type TeamState = Record<string, unknown>

// 增量应答中只表示锚点、不带数据的键。
const ANCHOR_KEYS = new Set(['revision', 'unchanged', 'liveKey'])

// statePayload：已有同步锚点时以 since（revision 原样）与 live 键请求增量，否则请求全量；
// 携带 modelsKey 时附带 models 字段以刷新模型目录（dsbot-api/provider-endpoints）。
export function statePayload(current: TeamState | null, modelsKey?: string | null): Record<string, unknown> {
  const payload: Record<string, unknown> = {}
  if (current !== null) {
    if (typeof current['revision'] === 'number' || typeof current['revision'] === 'string') {
      payload['since'] = current['revision']
    }
    if (typeof current['liveKey'] === 'string') {
      payload['live'] = current['liveKey']
    }
  }
  if (typeof modelsKey === 'string' && modelsKey !== '') {
    payload['models'] = modelsKey
  }
  return payload
}

export interface StateApplied {
  state: TeamState
  // changed 为 false 表示 unchanged 且无 live 字段：零负载，不推送也不刷新。
  changed: boolean
}

// applyState 把 state 应答并入当前快照：非 unchanged 应答整份替换；unchanged 应答只覆盖
// 随附的 live 字段并翻新 liveKey；无法识别的应答返回 null（调用方保留旧快照）。
export function applyState(current: TeamState | null, value: unknown): StateApplied | null {
  if (!isRecord(value)) {
    return null
  }
  if (value['unchanged'] !== true) {
    return { state: { ...value }, changed: true }
  }
  if (current === null) {
    return null
  }
  const liveKeys = Object.keys(value).filter((k) => !ANCHOR_KEYS.has(k))
  const next: TeamState = { ...current }
  if (typeof value['liveKey'] === 'string') {
    next['liveKey'] = value['liveKey']
  }
  for (const key of liveKeys) {
    next[key] = value[key]
  }
  return { state: next, changed: liveKeys.length > 0 }
}

export interface TeamCounts {
  bots: number | null
  rooms: number | null
  sections: number | null
  agents: number | null
}

// teamCounts：字段缺失或形态不符时为 null（不显示、不报错）。
export function teamCounts(state: TeamState | null): TeamCounts {
  const count = (key: string): number | null => {
    const value = state?.[key]
    return Array.isArray(value) ? value.length : null
  }
  return { bots: count('bots'), rooms: count('rooms'), sections: count('sections'), agents: count('agents') }
}

// normalizeRound 把群轮次 running / speaking 的三种形态归一为是否进行中与成员 id 列表：
// 布尔（只知是否进行中，成员为空）、单值字符串（一个成员）、旧数组（多个成员）。
export interface RoundMembers {
  active: boolean
  members: string[]
}

export function normalizeRound(value: unknown): RoundMembers {
  if (typeof value === 'boolean') {
    return { active: value, members: [] }
  }
  if (typeof value === 'string') {
    return value === '' ? { active: false, members: [] } : { active: true, members: [value] }
  }
  if (Array.isArray(value)) {
    const members = value.filter((m): m is string => typeof m === 'string' && m !== '')
    return { active: members.length > 0, members }
  }
  return { active: false, members: [] }
}
