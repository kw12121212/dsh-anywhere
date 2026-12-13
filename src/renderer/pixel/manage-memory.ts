/**
 * Electron 像素版记忆管理纯逻辑：
 * - 面板定位（botId / roomId）与条目定位（scope, topic, text）
 * - 长度校验（条目 <= 300、提问 <= 2000）
 * - 团队层级切换（memory-layer 仅限 scope === 'team'）
 * - 遗忘二次确认（memory-forget）
 * - 脱敏日志摘要（绝不包含记忆正文、提问正文或回复正文）
 */

export const MEMORY_ENTRY_MAX = 300
export const MEMORY_ASK_MAX = 2000

export type MemoryScope = 'own' | 'team' | 'group'

export type MemoryPanelTarget = { botId: string } | { roomId: string }

export interface MemoryEntryRef {
  scope: MemoryScope
  topic: string | null
  text: string
}

export interface MemoryEntry extends MemoryEntryRef {
  id: string
  added?: string
  by?: string
  source?: string
  until?: string | null
  pinned?: boolean
  expired?: boolean
}

/** 校验单条记忆文本：trim 后非空且不超过上限（默认 300）。 */
export function validateMemoryText(
  raw: string,
  limit = MEMORY_ENTRY_MAX
): { ok: true; text: string } | { ok: false; reason: 'empty' | 'too-long' } {
  const text = raw.trim()
  if (text.length === 0) {
    return { ok: false, reason: 'empty' }
  }
  if (text.length > limit) {
    return { ok: false, reason: 'too-long' }
  }
  return { ok: true, text }
}

/** 校验记忆提问文本：trim 后非空且不超过 2000 字符。 */
export function validateMemoryAsk(
  raw: string
): { ok: true; text: string } | { ok: false; reason: 'empty' | 'too-long' } {
  return validateMemoryText(raw, MEMORY_ASK_MAX)
}

/** 构造 memory-forget 请求载荷：必须经过二次确认。 */
export function buildMemoryForgetPayload(
  target: MemoryPanelTarget,
  entry: MemoryEntryRef,
  confirmed: boolean
):
  | { ok: true; payload: MemoryPanelTarget & MemoryEntryRef }
  | { ok: false; reason: 'confirm-required' } {
  if (!confirmed) {
    return { ok: false, reason: 'confirm-required' }
  }
  return {
    ok: true,
    payload: { ...target, scope: entry.scope, topic: entry.topic, text: entry.text }
  }
}

/** 构造 memory-layer 请求载荷：仅团队条目允许切换 always 层级。 */
export function buildMemoryLayerPayload(
  target: MemoryPanelTarget,
  entry: MemoryEntryRef,
  always: boolean
):
  | { ok: true; payload: MemoryPanelTarget & { topic: string | null; text: string; always: boolean } }
  | { ok: false; reason: 'team-only' } {
  if (entry.scope !== 'team') {
    return { ok: false, reason: 'team-only' }
  }
  return {
    ok: true,
    payload: { ...target, topic: entry.topic, text: entry.text, always }
  }
}

/** 构造 memory-move 请求载荷：目标须非空（places[].key 或 'team'）。 */
export function buildMemoryMovePayload(
  target: MemoryPanelTarget,
  entry: MemoryEntryRef,
  to: string
):
  | { ok: true; payload: MemoryPanelTarget & MemoryEntryRef & { to: string } }
  | { ok: false; reason: 'empty-destination' } {
  const dest = to.trim()
  if (dest.length === 0) {
    return { ok: false, reason: 'empty-destination' }
  }
  return {
    ok: true,
    payload: { ...target, scope: entry.scope, topic: entry.topic, text: entry.text, to: dest }
  }
}

/** 构造 memory-tidy-undo 请求载荷。 */
export function buildMemoryTidyUndoPayload(
  target: MemoryPanelTarget,
  scope: MemoryScope,
  batch: string
): MemoryPanelTarget & { scope: MemoryScope; batch: string } {
  return { ...target, scope, batch }
}

/**
 * 面向日志与诊断的安全摘要：只记录操作名、面板类型、作用域与条目数量，
 * 绝不输出任何记忆正文、提问内容或服务端返回正文。
 */
export function formatMemoryLogSummary(
  op: string,
  target: MemoryPanelTarget,
  meta: { scope?: MemoryScope; count?: number; ok: boolean; code?: string }
): string {
  const panel = 'botId' in target ? 'bot' : 'room'
  const parts = [`memory:${op}`, `panel=${panel}`, `ok=${meta.ok}`]
  if (meta.scope) {
    parts.push(`scope=${meta.scope}`)
  }
  if (typeof meta.count === 'number') {
    parts.push(`count=${meta.count}`)
  }
  if (meta.code) {
    parts.push(`code=${meta.code}`)
  }
  return parts.join(' ')
}
