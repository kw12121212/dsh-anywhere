/**
 * Electron 像素版 Agent 管理纯逻辑：
 * - 成员 Agent / DSH Agent：能力位门控、会话派生、重命名截断、移除二次确认、工作态判定、不参与未读已读
 * - 本地 Agent（设置页）：按需加载降级、代次防乱序、配置档路由拆分、自定义 Agent 校验、删除二次确认
 */

export const AGENT_SESSION_TITLE_MAX = 80
export const LOCAL_AGENT_NAME_MAX = 40
export const PROFILE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/

export interface AgentSession {
  id: string
  title?: string
  archived?: boolean
}

export interface AgentRecord {
  id: string
  name: string
  sessions: AgentSession[]
  createdAt?: number
}

export interface AgentWorkEntry {
  since?: number
}

export interface DetectedLocalAgent {
  route: string
  name: string
  path?: string
  version: string | null
  signIn?: string
  signedIn: boolean | null
  supportsQuota?: boolean
}

export interface CustomLocalAgent {
  id: string
  name: string
  command: string
  args: string[]
  route: string
  available: boolean
}

export interface LocalAgentsResponse {
  available: boolean
  detected: DetectedLocalAgent[]
  custom: CustomLocalAgent[]
}

export type LocalAgentsPageStatus =
  | { kind: 'ready'; data: LocalAgentsResponse }
  | { kind: 'unsupported' }
  | { kind: 'unavailable'; data: LocalAgentsResponse }
  | { kind: 'error'; message: string }

/** 按 hello capabilities 的 agents 能力位与“团队至多一个 DSH Agent”规则判断是否允许添加 DSH Agent。 */
export function canAddDshAgent(
  capabilities: readonly string[],
  existingAgents: readonly AgentRecord[],
  readOnly: boolean
): boolean {
  if (readOnly) {
    return false
  }
  return capabilities.includes('agents') && existingAgents.length === 0
}

/** DSH Agent 与成员 Agent 均不参与未读/已读计数。 */
export function agentParticipatesInUnread(_agentId: string): false {
  return false
}

/** 取 Agent 最新未归档会话（sessions 末尾为最新）；全部归档或空时返回 null。 */
export function latestActiveAgentSession(agent: AgentRecord): AgentSession | null {
  for (let i = agent.sessions.length - 1; i >= 0; i--) {
    const s = agent.sessions[i]
    if (!s.archived) {
      return s
    }
  }
  return null
}

/** 判断 Agent 当前是否处于工作态（live.work.agents[agentId] 存在）。 */
export function isAgentWorking(
  agentId: string,
  workAgents: Readonly<Record<string, AgentWorkEntry | undefined>>
): boolean {
  return Boolean(workAgents[agentId])
}

/** 校验并规范化 Agent 会话重命名标题：trim 后非空，超长截断到 80 字。 */
export function normalizeAgentSessionTitle(
  raw: string
): { ok: true; title: string } | { ok: false; reason: 'empty' } {
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    return { ok: false, reason: 'empty' }
  }
  return { ok: true, title: trimmed.slice(0, AGENT_SESSION_TITLE_MAX) }
}

/** 不可逆操作（移除 Agent / 删除自定义本地 Agent）二次确认门控。 */
export function requireConfirmAction(confirmed: boolean): { ok: true } | { ok: false; reason: 'confirm-required' } {
  return confirmed ? { ok: true } : { ok: false, reason: 'confirm-required' }
}

/** 构造 DSH / 成员 Agent 常用写请求载荷。 */
export function buildAgentRenamePayload(
  agentId: string,
  sessionId: string,
  rawTitle: string
): { ok: true; payload: { agentId: string; sessionId: string; title: string } } | { ok: false; reason: 'empty' } {
  const res = normalizeAgentSessionTitle(rawTitle)
  if (!res.ok) {
    return res
  }
  return { ok: true, payload: { agentId, sessionId, title: res.title } }
}

export function buildAgentSendPayload(
  agent: AgentRecord,
  text: string,
  requestId?: string
): { ok: true; payload: { sessionId: string; text: string; requestId?: string } } | { ok: false; reason: 'no-session' | 'empty-text' } {
  const trimmed = text.trim()
  if (trimmed.length === 0) {
    return { ok: false, reason: 'empty-text' }
  }
  const session = latestActiveAgentSession(agent)
  if (!session) {
    return { ok: false, reason: 'no-session' }
  }
  return {
    ok: true,
    payload: requestId ? { sessionId: session.id, text: trimmed, requestId } : { sessionId: session.id, text: trimmed }
  }
}

/** 拆分本地 Agent 路由（兼容 0.4.3 `local-<cli>@<profileId>` 配置档路由）。 */
export function splitLocalRoute(route: string): { baseRoute: string; profileId: string | null } {
  const at = route.indexOf('@')
  if (at === -1) {
    return { baseRoute: route, profileId: null }
  }
  const baseRoute = route.slice(0, at)
  const profileId = route.slice(at + 1)
  return {
    baseRoute,
    profileId: PROFILE_ID_RE.test(profileId) ? profileId : null
  }
}

/** 按 local-agents 端点应答做页面降级（入口不经 hello 门控）。 */
export function resolveLocalAgentsPageStatus(
  result: { ok: true; value: LocalAgentsResponse } | { ok: false; code?: string; message?: string }
): LocalAgentsPageStatus {
  if (!result.ok) {
    if (result.code === 'bot/not-found') {
      return { kind: 'unsupported' }
    }
    return { kind: 'error', message: result.message || result.code || 'unknown' }
  }
  if (!result.value.available) {
    return { kind: 'unavailable', data: result.value }
  }
  return { kind: 'ready', data: result.value }
}

/** 本地 Agent 列表读取代次追踪器：防止乱序应答覆盖最新视图，写后立即推进代次。 */
export class LocalAgentGenTracker {
  private gen = 0

  next(): number {
    this.gen += 1
    return this.gen
  }

  isCurrent(token: number): boolean {
    return token === this.gen
  }

  invalidate(): number {
    this.gen += 1
    return this.gen
  }
}

export interface CustomLocalAgentDraft {
  name: string
  command: string
  args: readonly string[]
}

export type CustomLocalAgentValidation =
  | { ok: true; value: { name: string; command: string; args: string[] } }
  | { ok: false; reason: 'empty-name' | 'empty-command' | 'command-has-whitespace' | 'arg-has-newline' }

/** 校验自定义本地 Agent：名称必填截 40、命令无空白、参数不含换行。 */
export function validateCustomLocalAgent(draft: CustomLocalAgentDraft): CustomLocalAgentValidation {
  const name = draft.name.trim().slice(0, LOCAL_AGENT_NAME_MAX)
  if (name.length === 0) {
    return { ok: false, reason: 'empty-name' }
  }
  const command = draft.command.trim()
  if (command.length === 0) {
    return { ok: false, reason: 'empty-command' }
  }
  if (/\s/.test(command)) {
    return { ok: false, reason: 'command-has-whitespace' }
  }
  const args: string[] = []
  for (const a of draft.args) {
    if (/[\r\n]/.test(a)) {
      return { ok: false, reason: 'arg-has-newline' }
    }
    args.push(a)
  }
  return { ok: true, value: { name, command, args } }
}
