import { describe, expect, it } from 'vitest'
import {
  AGENT_SESSION_TITLE_MAX,
  LOCAL_AGENT_NAME_MAX,
  LocalAgentGenTracker,
  agentParticipatesInUnread,
  buildAgentRenamePayload,
  buildAgentSendPayload,
  canAddDshAgent,
  isAgentWorking,
  latestActiveAgentSession,
  normalizeAgentSessionTitle,
  requireConfirmAction,
  resolveLocalAgentsPageStatus,
  splitLocalRoute,
  validateCustomLocalAgent,
  type AgentRecord,
  type LocalAgentsResponse
} from './manage-agents'

const SAMPLE_AGENT: AgentRecord = {
  id: 'a1',
  name: 'DSH Agent',
  sessions: [
    { id: 's1', title: '旧会话', archived: true },
    { id: 's2', title: '进行中' },
    { id: 's3', title: '最新', archived: true }
  ]
}

describe('manage-agents: DSH Agent 与成员 Agent', () => {
  it('按 hello agents 能力位、单 Agent 上限与只读状态门控添加', () => {
    expect(canAddDshAgent(['agents'], [], false)).toBe(true)
    expect(canAddDshAgent(['room-avatars'], [], false)).toBe(false)
    expect(canAddDshAgent(['agents'], [SAMPLE_AGENT], false)).toBe(false)
    expect(canAddDshAgent(['agents'], [], true)).toBe(false)
  })

  it('Agent 不参与未读已读', () => {
    expect(agentParticipatesInUnread('a1')).toBe(false)
  })

  it('取最新未归档会话并在全归档时返回 null', () => {
    expect(latestActiveAgentSession(SAMPLE_AGENT)?.id).toBe('s2')
    expect(
      latestActiveAgentSession({ id: 'a2', name: 'A2', sessions: [{ id: 's1', archived: true }] })
    ).toBeNull()
  })

  it('工作态判定依赖 live.work.agents', () => {
    expect(isAgentWorking('a1', { a1: { since: 100 } })).toBe(true)
    expect(isAgentWorking('a2', { a1: { since: 100 } })).toBe(false)
  })

  it('会话重命名 trim 非空并截断到 80 字', () => {
    expect(normalizeAgentSessionTitle('   ')).toEqual({ ok: false, reason: 'empty' })
    const long = 'a'.repeat(120)
    const res = normalizeAgentSessionTitle(`  ${long}  `)
    expect(res).toEqual({ ok: true, title: 'a'.repeat(AGENT_SESSION_TITLE_MAX) })
    expect(buildAgentRenamePayload('a1', 's2', '  新标题  ')).toEqual({
      ok: true,
      payload: { agentId: 'a1', sessionId: 's2', title: '新标题' }
    })
    expect(buildAgentRenamePayload('a1', 's2', '   ')).toEqual({ ok: false, reason: 'empty' })
  })

  it('发送消息构造校验空文本与无活动会话', () => {
    expect(buildAgentSendPayload(SAMPLE_AGENT, '  ')).toEqual({ ok: false, reason: 'empty-text' })
    expect(
      buildAgentSendPayload({ id: 'a2', name: 'A2', sessions: [] }, 'hello')
    ).toEqual({ ok: false, reason: 'no-session' })
    expect(buildAgentSendPayload(SAMPLE_AGENT, ' 你好 ')).toEqual({
      ok: true,
      payload: { sessionId: 's2', text: '你好' }
    })
    expect(buildAgentSendPayload(SAMPLE_AGENT, ' 你好 ', 'req-1')).toEqual({
      ok: true,
      payload: { sessionId: 's2', text: '你好', requestId: 'req-1' }
    })
  })

  it('不可逆删除/移除需要二次确认', () => {
    expect(requireConfirmAction(false)).toEqual({ ok: false, reason: 'confirm-required' })
    expect(requireConfirmAction(true)).toEqual({ ok: true })
  })
})

describe('manage-agents: 本地 Agent（设置页）', () => {
  const readyData: LocalAgentsResponse = {
    available: true,
    detected: [{ route: 'local-codex-cli', name: 'Codex', version: '1.0.0', signedIn: true }],
    custom: []
  }

  it('按应答降级：bot/not-found -> unsupported，available=false -> unavailable，其他错误带消息', () => {
    expect(resolveLocalAgentsPageStatus({ ok: false, code: 'bot/not-found' })).toEqual({
      kind: 'unsupported'
    })
    expect(resolveLocalAgentsPageStatus({ ok: false, code: 'bot/internal', message: '失败' })).toEqual({
      kind: 'error',
      message: '失败'
    })
    expect(resolveLocalAgentsPageStatus({ ok: false })).toEqual({
      kind: 'error',
      message: 'unknown'
    })
    expect(
      resolveLocalAgentsPageStatus({ ok: true, value: { ...readyData, available: false } })
    ).toEqual({ kind: 'unavailable', data: { ...readyData, available: false } })
    expect(resolveLocalAgentsPageStatus({ ok: true, value: readyData })).toEqual({
      kind: 'ready',
      data: readyData
    })
  })

  it('代次追踪器防乱序并在写后使旧读取失效', () => {
    const tracker = new LocalAgentGenTracker()
    const g1 = tracker.next()
    const g2 = tracker.next()
    expect(tracker.isCurrent(g1)).toBe(false)
    expect(tracker.isCurrent(g2)).toBe(true)
    const g3 = tracker.invalidate()
    expect(tracker.isCurrent(g2)).toBe(false)
    expect(tracker.isCurrent(g3)).toBe(true)
  })

  it('拆分本地路由与 0.4.3 配置档路由', () => {
    expect(splitLocalRoute('local-claude-code')).toEqual({
      baseRoute: 'local-claude-code',
      profileId: null
    })
    expect(splitLocalRoute('local-claude-code@work_1')).toEqual({
      baseRoute: 'local-claude-code',
      profileId: 'work_1'
    })
    expect(splitLocalRoute('local-claude-code@INVALID!')).toEqual({
      baseRoute: 'local-claude-code',
      profileId: null
    })
  })

  it('校验自定义本地 Agent 名称、命令与参数', () => {
    expect(validateCustomLocalAgent({ name: '  ', command: 'acp', args: [] })).toEqual({
      ok: false,
      reason: 'empty-name'
    })
    expect(validateCustomLocalAgent({ name: 'My', command: '   ', args: [] })).toEqual({
      ok: false,
      reason: 'empty-command'
    })
    expect(validateCustomLocalAgent({ name: 'My', command: 'my bin', args: [] })).toEqual({
      ok: false,
      reason: 'command-has-whitespace'
    })
    expect(validateCustomLocalAgent({ name: 'My', command: 'my-bin', args: ['a\nb'] })).toEqual({
      ok: false,
      reason: 'arg-has-newline'
    })
    const longName = 'N'.repeat(60)
    expect(
      validateCustomLocalAgent({ name: `  ${longName}  `, command: ' /usr/bin/acp ', args: ['--stdio'] })
    ).toEqual({
      ok: true,
      value: { name: 'N'.repeat(LOCAL_AGENT_NAME_MAX), command: '/usr/bin/acp', args: ['--stdio'] }
    })
  })
})
