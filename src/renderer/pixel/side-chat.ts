/**
 * Electron 像素版 Side chat 旁路与 btw 卡纯逻辑（electron-office-side-chat）：
 * - 解码 state.sideChats 下的旁路会话与问答条目（不走 feed，从 state 顶层读取）
 * - 解码聊天流中的 btw 卡
 * - 构造严格符合 0.4.7 契约的 side-new / side-ask / side-cancel / side-close / btw-delete 请求体
 */

export interface SideChatEntry {
  readonly entryId: string
  readonly question: string
  readonly answer: string | null
  readonly answering: boolean
}

export interface SideChatSession {
  readonly chatId: string
  readonly sessionId: string
  readonly entries: readonly SideChatEntry[]
}

export interface BtwCard {
  readonly cardId: string
  readonly question: string
  readonly answer: string
}

function asObj(v: unknown): Record<string, unknown> | null {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null
}

function asStr(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null
}

/** 从 state.sideChats 解码指定私聊会话的旁路列表。 */
export function decodeSideChats(rawSideChats: unknown, sessionId: string): readonly SideChatSession[] {
  const list: unknown[] = Array.isArray(rawSideChats)
    ? rawSideChats
    : asObj(rawSideChats) !== null
      ? Object.values(rawSideChats as Record<string, unknown>)
      : []
  const result: SideChatSession[] = []
  for (const raw of list) {
    const obj = asObj(raw)
    if (obj === null) continue
    const chatId = asStr(obj.chatId) ?? asStr(obj.id)
    const sid = asStr(obj.sessionId)
    if (chatId === null || (sid !== null && sid !== sessionId)) continue
    const rawEntries = Array.isArray(obj.entries) ? obj.entries : []
    const entries: SideChatEntry[] = []
    for (let i = 0; i < rawEntries.length; i++) {
      const e = asObj(rawEntries[i])
      if (e === null) continue
      const entryId = asStr(e.entryId) ?? asStr(e.id) ?? `e-${i}`
      const question = typeof e.question === 'string' ? e.question : typeof e.q === 'string' ? e.q : ''
      const answer = typeof e.answer === 'string' ? e.answer : typeof e.a === 'string' ? e.a : null
      entries.push({ entryId, question, answer, answering: e.answering === true || answer === null })
    }
    result.push({ chatId, sessionId: sid ?? sessionId, entries })
  }
  return result
}

/** 从聊天条目解码 btw 卡（kind=btw 或带 btw 对象）。 */
export function decodeBtwCard(raw: unknown): BtwCard | null {
  const obj = asObj(raw)
  if (obj === null) return null
  const cardId = asStr(obj.cardId) ?? asStr(obj.id)
  if (cardId === null) return null
  const question = typeof obj.question === 'string' ? obj.question : typeof obj.q === 'string' ? obj.q : ''
  const answer = typeof obj.answer === 'string' ? obj.answer : typeof obj.a === 'string' ? obj.a : typeof obj.text === 'string' ? obj.text : ''
  if (question.length === 0 && answer.length === 0) return null
  return { cardId, question, answer }
}

export function buildSideNewPayload(sessionId: string): Record<string, unknown> {
  return { sessionId }
}

export function buildSideAskPayload(sessionId: string, text: string, chatId: string | null): Record<string, unknown> {
  return chatId !== null ? { sessionId, text, chatId } : { sessionId, text, recent: true }
}

export function buildSideCancelPayload(chatId: string, entryId: string): Record<string, unknown> {
  return { chatId, entryId }
}

export function buildSideClosePayload(chatId: string): Record<string, unknown> {
  return { chatId }
}

export function buildBtwDeletePayload(sessionId: string, cardId: string): Record<string, unknown> {
  return { sessionId, cardId }
}
