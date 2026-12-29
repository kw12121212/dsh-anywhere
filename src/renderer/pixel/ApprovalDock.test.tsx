// @vitest-environment happy-dom
import { useEffect, useRef, useState } from 'preact/hooks'
import { render } from 'preact'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApprovalDock } from './ApprovalDock'
import { buildControlModel, buildDockModel } from './approvals'

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 10))

type Call = { endpoint: string; payload: Record<string, unknown> }

function mockPixel(override?: (endpoint: string) => unknown): Call[] {
  const calls: Call[] = []
  ;(window as { dshPixel?: unknown }).dshPixel = {
    call: vi.fn(async (endpoint: string, payload: Record<string, unknown>) => {
      calls.push({ endpoint, payload })
      if (override !== undefined) {
        const forced = override(endpoint)
        if (forced !== undefined) return forced
      }
      return { ok: true, value: true }
    })
  }
  return calls
}

// 夹具的键取自 tech/dsbot-api.yaml 的登记；now 固定让 deadlineAt=1000 的提问已到期。
const NOW = 5000
const team = {
  bots: [
    { id: 'bot-1', name: 'Coder', sessionId: 'sess-1', parts: ['sess-1'], latestTurn: 3, failures: { 'sess-1': { turn: 5, code: 'CONTEXT_WINDOW_EXCEEDED' } } },
    { id: 'bot-2', name: 'Writer', sessionId: 'sess-2', blocked: { code: 'QUOTA' } },
    { id: 'bot-3', name: 'Lost', sessionId: 'sess-3', sessionMissing: 'sess-3' }
  ],
  rooms: [{ id: 'room-1', name: 'Ops', members: ['bot-1', 'bot-2'], idlePaused: { limit: 3, count: 3 } }],
  work: {
    approvals: [
      { id: 'ap-1', sessionId: 'sess-1', botId: 'bot-1', roomId: 'room-1', taskTitle: 'Build', tool: 'bash', reason: 'run tests', answerable: true },
      { id: 'ap-ro', sessionId: 'sess-1', botId: 'bot-1', tool: 'bash', reason: 'rm build', answerable: true, review: { status: 'reviewing' } },
      { id: 'ap-na', sessionId: 'sess-1', botId: 'bot-1', tool: 'bash', reason: 'auto', answerable: false }
    ],
    bots: { 'bot-1': { since: 1, tool: 'bash', roomId: 'room-1' } },
    rooms: { 'room-1': [{ botId: 'bot-1', tool: 'bash' }] },
    paused: [{ id: 'pw-1', from: 'bot-2', fromName: 'Writer', to: 'bot-1', toName: 'Coder', reason: 'needs review', kind: 'handoff', goal: 'Ship v1', roomId: 'room-1', at: 1 }]
  },
  userQuestions: [
    {
      id: 'uq-1',
      sessionId: 'sess-1',
      kind: 'question',
      mode: 'blocking',
      at: 1,
      questions: [{ id: 'qq-1', question: 'Deploy now?', options: [{ label: 'Yes' }, { label: 'No' }], multiSelect: false }]
    },
    { id: 'uq-2', sessionId: 'sess-2', kind: 'plan-review', mode: 'continued', timed: true, deadlineAt: 1000, at: 2, questions: [{ id: 'qq-2', question: 'Review?' }] },
    { id: 'uq-3', sessionId: 'sess-2', kind: 'question', mode: 'continued', at: 3, questions: [{ id: 'qq-3', question: 'A?' }, { id: 'qq-4', question: 'B?' }] }
  ],
  secretRequests: {
    'bot-1': [
      { id: 'sec-vault', sessionId: 'sess-1', name: 'API_TOKEN', purpose: 'Auth', kind: 'fill', status: 'pending', askedAt: 1 },
      { id: 'sec-ref', sessionId: 'sess-1', name: 'TLS_CERT', purpose: 'Cert', kind: 'fill', status: 'pending', askedAt: 2, delivery: 'ref' },
      { id: 'sec-file', sessionId: 'sess-1', name: 'PEM_KEY', purpose: 'Key', kind: 'fill', status: 'pending', askedAt: 3, delivery: 'file' },
      { id: 'sec-allow', sessionId: 'sess-1', name: 'GITHUB_TOKEN', purpose: 'Read', kind: 'allow', status: 'pending', askedAt: 4 },
      { id: 'sec-ext', sessionId: 'sess-1', name: 'OP_VAULT', purpose: 'Vault', kind: 'external', status: 'pending', askedAt: 5 }
    ]
  },
  computerLive: {
    asks: { 'ask-1': { id: 'ask-1', botId: 'bot-2', sessionId: 'sess-2', appName: 'Terminal', at: 1, roomId: 'room-1' } },
    bots: { 'bot-2': { state: 'waiting', app: 'Terminal', waitingFor: 'ask-1', steps: [] }, 'bot-1': { state: 'bot' } }
  },
  connectorRequests: { 'bot-2': [{ id: 'con-1', sessionId: 'sess-2', connectorId: 'github', name: 'GitHub', purpose: 'Issues', status: 'pending', askedAt: 1 }] },
  learning: {
    'bot-1': [
      { id: 'lr-1', action: 'add', name: 'lint-rule', description: 'Run lint', content: '---', why: 'Style' },
      { id: 'lr-2', path: 'AGENTS.md', edits: [{ op: 'replace', old: 'a', text: 'b', why: 'Docs' }] }
    ]
  },
  mailRequests: {
    'bot-2': [
      { id: 'ml-1', sessionId: 'sess-2', account: 'ops@corp.test', to: 'ops@example.com', cc: [], bcc: [], subject: 'Report', body: 'hi', attachments: [], attachmentDetails: [], status: 'pending', askedAt: 1 },
      { id: 'ml-2', sessionId: 'sess-2', account: 'ops@corp.test', to: 'ops@example.com', subject: 'Sent', body: 'x', attachments: [], status: 'sent', askedAt: 2 }
    ]
  }
}

const roomTarget = { kind: 'room' as const, id: 'room-1' }
const botTarget = { kind: 'bot' as const, id: 'bot-1' }
const botNames = new Map([
  ['bot-1', 'Coder'],
  ['bot-2', 'Writer'],
  ['bot-3', 'Lost']
])
const sessionNames = new Map([
  ['sess-1', 'Coder'],
  ['sess-2', 'Writer'],
  ['sess-3', 'Lost']
])

function mount(options: { lang?: 'zh' | 'en'; readOnly?: boolean; target?: typeof roomTarget | typeof botTarget | null; team?: unknown } = {}): void {
  const source = options.team === undefined ? team : options.team
  render(
    <ApprovalDock
      lang={options.lang ?? 'en'}
      readOnly={options.readOnly ?? false}
      model={buildDockModel(source, NOW)}
      control={options.target === undefined ? buildControlModel(source, roomTarget) : options.target === null ? null : buildControlModel(source, options.target)}
      target={options.target === undefined ? roomTarget : options.target}
      botNames={botNames}
      sessionNames={sessionNames}
    />,
    document.body
  )
}

const q = (testid: string): HTMLElement => {
  const el = document.body.querySelector(`[data-testid="${testid}"]`)
  if (el === null) throw new Error(`missing ${testid}`)
  return el as HTMLElement
}
const maybe = (testid: string): Element | null => document.body.querySelector(`[data-testid="${testid}"]`)

afterEach(() => {
  render(null, document.body)
  document.body.innerHTML = ''
  delete (window as { dshPixel?: unknown }).dshPixel
})

describe('ApprovalDock > 工具审批（live work.approvals[]）', () => {
  it('作答 approval-answer {id, choice}；reviewing 与 answerable=false 的卡片没有按钮', async () => {
    const calls = mockPixel()
    mount()
    expect(q('approval-who-ap-1').textContent).toBe('Coder')
    ;(q('approval-allow-ap-1') as HTMLButtonElement).click()
    await flush()
    ;(q('approval-reject-ap-1') as HTMLButtonElement).click()
    await flush()
    expect(calls).toEqual([
      { endpoint: 'approval-answer', payload: { id: 'ap-1', choice: 'allow' } },
      { endpoint: 'approval-answer', payload: { id: 'ap-1', choice: 'reject' } }
    ])
    expect(q('approval-reviewing-ap-ro').textContent).toBe('Reviewing')
    expect(maybe('approval-allow-ap-ro')).toBeNull()
    expect(maybe('approval-allow-ap-na')).toBeNull()
    expect(q('approval-done-list').textContent).toContain('run tests')
  })
})

describe('ApprovalDock > DSH 原生提问（userQuestions[].questions[]）', () => {
  it('选完再提交 session-question-answer {sessionId, requestId, answers}（嵌套对象原样）；仅 blocking 可忽略', async () => {
    const calls = mockPixel()
    mount()
    expect(q('question-who-uq-1').textContent).toBe('Coder')
    const submit = q('question-submit-uq-1') as HTMLButtonElement
    expect(submit.disabled).toBe(true)
    ;(q('question-opt-uq-1-qq-1-Yes') as HTMLButtonElement).click()
    await flush()
    expect(q('question-opt-uq-1-qq-1-Yes').getAttribute('aria-pressed')).toBe('true')
    expect(submit.disabled).toBe(false)
    submit.click()
    await flush()
    ;(q('question-dismiss-uq-1') as HTMLButtonElement).click()
    await flush()
    expect(calls).toEqual([
      { endpoint: 'session-question-answer', payload: { sessionId: 'sess-1', requestId: 'uq-1', answers: [{ id: 'qq-1', selected: ['Yes'] }] } },
      { endpoint: 'session-question-dismiss', payload: { sessionId: 'sess-1', requestId: 'uq-1' } }
    ])
    // continued 的提问没有忽略按钮
    expect(maybe('question-dismiss-uq-3')).toBeNull()
  })

  it('deadlineAt 到期切只读；多问须全部作答才能提交，自由作答进 custom', async () => {
    const calls = mockPixel()
    mount()
    expect(q('question-expired-uq-2').textContent).toBe('Deadline passed (read-only)')
    expect(maybe('question-submit-uq-2')).toBeNull()
    const submit = q('question-submit-uq-3') as HTMLButtonElement
    expect(submit.disabled).toBe(true)
    const customA = q('question-custom-uq-3-qq-3') as HTMLInputElement
    customA.value = '  keep A  '
    customA.dispatchEvent(new Event('input', { bubbles: true }))
    await flush()
    expect(submit.disabled).toBe(true)
    const customB = q('question-custom-uq-3-qq-4') as HTMLInputElement
    customB.value = 'drop B'
    customB.dispatchEvent(new Event('input', { bubbles: true }))
    await flush()
    submit.click()
    await flush()
    expect(calls).toEqual([
      {
        endpoint: 'session-question-answer',
        payload: { sessionId: 'sess-2', requestId: 'uq-3', answers: [{ id: 'qq-3', selected: [], custom: 'keep A' }, { id: 'qq-4', selected: [], custom: 'drop B' }] }
      }
    ])
  })

  it('远端回 bot/stale 只提示已变化且不重试', async () => {
    const calls = mockPixel((endpoint) => (endpoint === 'resume-work' ? { ok: false, reason: 'refused', error: 'refused', stale: true } : undefined))
    // 「已变化」提示只停留片刻：用假计时器确定性驱动 6s 清除，不与真实 10ms flush 抢先后
    vi.useFakeTimers()
    try {
      mount()
      ;(q('control-resume-work-pw-1') as HTMLButtonElement).click()
      // preact effect 经 afterNextFrame（rAF 或 35ms 兜底 + setTimeout）才刷新：与下方焦点组的 settle() 同款节拍，推进 120ms 让 [notice] effect 确定注册 6s 清除计时器
      await vi.advanceTimersByTimeAsync(120)
      expect(q('approval-notice').textContent).toBe('This item changed; state refreshed')
      expect(maybe('approval-error')).toBeNull()
      expect(calls).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(6000)
      expect(maybe('approval-notice')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('ApprovalDock > 两类提问卡并存（userQuestions 与 state.questions）', () => {
  it('两键同时存在时两类卡都渲染、各调各的端点；answer-question 的 answer 是嵌套对象 {selected}；imWithheld 只读', async () => {
    const calls = mockPixel()
    mount({
      team: {
        ...team,
        questions: {
          'sess-1': { id: 'lq-1', callId: 'call-a', question: 'Ship the release tonight?', options: [{ label: 'Yes' }, { label: 'No' }], multiSelect: false, askedAt: 1 },
          'sess-2': { id: 'lq-2', question: 'IM?', options: [{ label: 'Yes' }], multiSelect: false, imWithheld: { reason: 'Handled in Lark' }, askedAt: 2 }
        }
      }
    })
    // DSH 原生提问卡照常渲染
    expect(maybe('question-group-uq-1')).not.toBeNull()
    // Bot ask_user 卡同时渲染，并按会话归属到 Bot
    expect(q('ask-question-lq-1').textContent).toContain('Ship the release tonight?')
    expect(q('ask-question-who-lq-1').textContent).toBe('Coder')
    ;(q('ask-question-opt-lq-1-Yes') as HTMLButtonElement).click()
    await flush()
    ;(q('ask-question-dismiss-lq-1') as HTMLButtonElement).click()
    await flush()
    expect(calls).toEqual([
      { endpoint: 'answer-question', payload: { sessionId: 'sess-1', questionId: 'lq-1', answer: { selected: ['Yes'] } } },
      { endpoint: 'dismiss-question', payload: { sessionId: 'sess-1' } }
    ])
    expect(q('ask-question-withheld-lq-2').textContent).toContain('Handled in Lark')
    expect(maybe('ask-question-opt-lq-2-Yes')).toBeNull()
  })

  it('多选先选后提交 {selected:[…], custom?}；allowCustom 的自由作答进 custom；空选不可提交', async () => {
    const calls = mockPixel()
    mount({
      team: {
        questions: {
          'sess-1': { id: 'lq-multi', question: 'Pick extras', detail: 'choose any', options: [{ label: 'A' }, { label: 'B' }], multiSelect: true, allowCustom: true, askedAt: 1 },
          'sess-2': { id: 'lq-custom', question: 'Where?', options: [{ label: 'Here' }, { label: 'There' }], multiSelect: false, allowCustom: true, askedAt: 2 }
        }
      }
    })
    expect(q('ask-question-lq-multi').textContent).toContain('choose any')
    const submitMulti = q('ask-question-submit-lq-multi') as HTMLButtonElement
    expect(submitMulti.disabled).toBe(true)
    ;(q('ask-question-opt-lq-multi-B') as HTMLButtonElement).click()
    ;(q('ask-question-opt-lq-multi-A') as HTMLButtonElement).click()
    await flush()
    expect(q('ask-question-opt-lq-multi-A').getAttribute('aria-pressed')).toBe('true')
    expect(submitMulti.disabled).toBe(false)
    const customMulti = q('ask-question-custom-lq-multi') as HTMLInputElement
    customMulti.value = '  also this  '
    customMulti.dispatchEvent(new Event('input', { bubbles: true }))
    await flush()
    submitMulti.click()
    await flush()
    // 单选 + allowCustom：点选项只选中不提交，要点提交
    ;(q('ask-question-opt-lq-custom-There') as HTMLButtonElement).click()
    await flush()
    expect(calls).toHaveLength(1)
    ;(q('ask-question-submit-lq-custom') as HTMLButtonElement).click()
    await flush()
    expect(calls).toEqual([
      { endpoint: 'answer-question', payload: { sessionId: 'sess-1', questionId: 'lq-multi', answer: { selected: ['B', 'A'], custom: 'also this' } } },
      { endpoint: 'answer-question', payload: { sessionId: 'sess-2', questionId: 'lq-custom', answer: { selected: ['There'] } } }
    ])
  })
})

describe('ApprovalDock > 密钥请求', () => {
  it('vault 用 password 框；ref 用多行框原样提交不带 scope；file 不足 4 字符不可提交；allow 与 external 不提供值', async () => {
    const calls = mockPixel()
    mount()
    const vault = q('secret-input-sec-vault') as HTMLInputElement
    expect(vault.type).toBe('password')
    vault.value = 'sk-super-secret'
    vault.dispatchEvent(new Event('input', { bubbles: true }))
    await flush()
    ;(q('secret-submit-sec-vault') as HTMLButtonElement).click()
    await flush()
    expect(vault.value).toBe('')

    const ref = q('secret-input-sec-ref') as HTMLTextAreaElement
    const raw = '  line1\nline2  \n'
    ref.value = raw
    ref.dispatchEvent(new Event('input', { bubbles: true }))
    await flush()
    ;(q('secret-submit-sec-ref') as HTMLButtonElement).click()
    await flush()

    const file = q('secret-input-sec-file') as HTMLTextAreaElement
    file.value = 'ab'
    file.dispatchEvent(new Event('input', { bubbles: true }))
    await flush()
    expect((q('secret-submit-sec-file') as HTMLButtonElement).disabled).toBe(true)
    expect(q('secret-invalid-sec-file').textContent).toBe('Value needs at least 4 characters')
    file.value = '-----BEGIN KEY-----\n'
    file.dispatchEvent(new Event('input', { bubbles: true }))
    await flush()
    ;(q('secret-submit-sec-file') as HTMLButtonElement).click()
    await flush()
    ;(q('secret-allow-sec-allow') as HTMLButtonElement).click()
    await flush()
    expect(maybe('secret-input-sec-ext')).toBeNull()
    expect(maybe('secret-input-sec-allow')).toBeNull()
    ;(q('secret-allow-sec-ext') as HTMLButtonElement).click()
    await flush()
    ;(q('secret-cancel-sec-ext') as HTMLButtonElement).click()
    await flush()
    expect(calls).toEqual([
      { endpoint: 'secret-set', payload: { requestId: 'sec-vault', value: 'sk-super-secret' } },
      { endpoint: 'secret-set', payload: { requestId: 'sec-ref', value: raw } },
      { endpoint: 'secret-set', payload: { requestId: 'sec-file', value: '-----BEGIN KEY-----\n' } },
      { endpoint: 'secret-allow', payload: { requestId: 'sec-allow' } },
      { endpoint: 'secret-allow', payload: { requestId: 'sec-ext' } },
      { endpoint: 'secret-cancel', payload: { requestId: 'sec-ext' } }
    ])
    for (const call of calls) expect('scope' in call.payload).toBe(false)
  })

  it('提交失败时错误文案不回显密钥值', async () => {
    mockPixel((endpoint) => (endpoint === 'secret-set' ? { ok: false, reason: 'refused', error: 'echoed sk-super-secret' } : undefined))
    mount()
    const vault = q('secret-input-sec-vault') as HTMLInputElement
    vault.value = 'sk-super-secret'
    vault.dispatchEvent(new Event('input', { bubbles: true }))
    await flush()
    ;(q('secret-submit-sec-vault') as HTMLButtonElement).click()
    await flush()
    expect(q('approval-error').textContent).toBe('Request refused by remote')
  })
})

describe('ApprovalDock > 管控（停止/暂停按是否有工作门控）', () => {
  it('群内：停止群、按成员停止（带当前群真实 id）、恢复群接力、继续/取消暂停的工作', async () => {
    const calls = mockPixel()
    mount()
    ;(q('control-stop-room') as HTMLButtonElement).click()
    await flush()
    ;(q('control-stop-member-bot-1') as HTMLButtonElement).click()
    await flush()
    ;(q('control-resume-room-pause') as HTMLButtonElement).click()
    await flush()
    ;(q('control-resume-work-pw-1') as HTMLButtonElement).click()
    await flush()
    ;(q('control-cancel-work-pw-1') as HTMLButtonElement).click()
    await flush()
    expect(calls).toEqual([
      { endpoint: 'stop-room-work', payload: { roomId: 'room-1' } },
      { endpoint: 'stop-member-work', payload: { roomId: 'room-1', botId: 'bot-1' } },
      { endpoint: 'resume-room-pause', payload: { roomId: 'room-1' } },
      { endpoint: 'resume-work', payload: { id: 'pw-1' } },
      { endpoint: 'cancel-work', payload: { id: 'pw-1' } }
    ])
  })

  it('私聊：停止成员不带 roomId；当前 Bot 没有工作也没有 paused 项时不出现管控卡', async () => {
    const calls = mockPixel()
    const privateWork = { ...team, work: { ...team.work, bots: { 'bot-1': { since: 1, tool: 'bash' } }, paused: [...team.work.paused, { id: 'pw-2', from: 'bot-2', to: 'bot-1', reason: 'stuck', kind: 'handoff', at: 2 }] } }
    mount({ target: botTarget, team: privateWork })
    ;(q('control-stop-member') as HTMLButtonElement).click()
    await flush()
    ;(q('control-resume-work-pw-2') as HTMLButtonElement).click()
    await flush()
    expect(calls).toEqual([
      { endpoint: 'stop-member-work', payload: { botId: 'bot-1' } },
      { endpoint: 'resume-work', payload: { id: 'pw-2' } }
    ])
    // pw-1 带 roomId（属于 room-1），在私聊里不出它的继续/取消按钮；群的工作也不算私聊工作
    expect(maybe('control-resume-work-pw-1')).toBeNull()
    expect(maybe('control-stop-room')).toBeNull()

    // 全新挂载：没有任何卡片时整个停靠区不渲染
    render(null, document.body)
    render(
      <ApprovalDock lang="en" readOnly={false} model={buildDockModel({ work: {} }, NOW)} control={buildControlModel({ work: {} }, botTarget)} target={botTarget} />,
      document.body
    )
    expect(maybe('control-actions-card')).toBeNull()
    expect(maybe('approval-dock')).toBeNull()
  })
})

describe('ApprovalDock > 电脑操作、模型修复、连接器、学习与邮件', () => {
  it('每类卡片按登记端点与精确负载作答', async () => {
    const calls = mockPixel()
    mount()
    ;(q('computer-always-ask-1') as HTMLButtonElement).click()
    await flush()
    ;(q('computer-deny-ask-1') as HTMLButtonElement).click()
    await flush()
    ;(q('computer-stop-bot-2') as HTMLButtonElement).click()
    await flush()
    ;(q('computer-stop-bot-1') as HTMLButtonElement).click()
    await flush()
    ;(q('recovery-resume-bot-2') as HTMLButtonElement).click()
    await flush()
    ;(q('recovery-new-part-bot-1') as HTMLButtonElement).click()
    await flush()
    ;(q('recovery-session-bot-3') as HTMLButtonElement).click()
    await flush()
    ;(q('connector-cancel-con-1') as HTMLButtonElement).click()
    await flush()
    ;(q('learning-approve-lr-1') as HTMLButtonElement).click()
    await flush()
    ;(q('learning-reject-lr-2') as HTMLButtonElement).click()
    await flush()
    ;(q('mail-cancel-ml-1') as HTMLButtonElement).click()
    await flush()
    expect(calls).toEqual([
      { endpoint: 'computer-app-answer', payload: { id: 'ask-1', answer: 'always' } },
      { endpoint: 'computer-app-answer', payload: { id: 'ask-1', answer: 'deny' } },
      { endpoint: 'computer-stop', payload: { botId: 'bot-2' } },
      { endpoint: 'computer-stop', payload: { botId: 'bot-1' } },
      { endpoint: 'resume', payload: { botId: 'bot-2' } },
      { endpoint: 'new-part', payload: { botId: 'bot-1', sessionId: 'sess-1' } },
      { endpoint: 'recover-session', payload: { botId: 'bot-3' } },
      { endpoint: 'connector-request-cancel', payload: { requestId: 'con-1' } },
      { endpoint: 'learning-answer', payload: { id: 'lr-1', approve: true } },
      { endpoint: 'learning-answer', payload: { id: 'lr-2', approve: false } },
      { endpoint: 'mail-send-answer', payload: { requestId: 'ml-1', choice: 'cancel' } }
    ])
    // 已发送的邮件没有作答按钮，只显示状态
    expect(maybe('mail-send-ml-2')).toBeNull()
    expect(q('mail-status-ml-2').textContent).toBe('sent')
  })

  it('new-part 远端不认识（reason=unsupported）时降级到旧端点 bot-new-part', async () => {
    const calls = mockPixel((endpoint) => (endpoint === 'new-part' ? { ok: false, reason: 'unsupported', error: 'nope' } : undefined))
    mount()
    ;(q('recovery-new-part-bot-1') as HTMLButtonElement).click()
    await flush()
    expect(calls).toEqual([
      { endpoint: 'new-part', payload: { botId: 'bot-1', sessionId: 'sess-1' } },
      { endpoint: 'bot-new-part', payload: { botId: 'bot-1' } }
    ])
  })

  it('失败只发一次（不自动重试）并按 reason 显示双语错误；在途时全部按钮禁用', async () => {
    let release: (value: unknown) => void = () => {}
    mockPixel((endpoint) => (endpoint === 'approval-answer' ? new Promise((resolve) => (release = resolve)) : undefined))
    mount({ lang: 'zh' })
    const allow = q('approval-allow-ap-1') as HTMLButtonElement
    allow.click()
    await flush()
    expect((q('approval-reject-ap-1') as HTMLButtonElement).disabled).toBe(true)
    expect((q('control-stop-room') as HTMLButtonElement).disabled).toBe(true)
    release({ ok: false, reason: 'network', error: '哨兵' })
    await flush()
    expect(q('approval-error').textContent).toBe('网络异常，请稍后重试')
    expect((q('approval-reject-ap-1') as HTMLButtonElement).disabled).toBe(false)
    expect(window.dshPixel.call).toHaveBeenCalledTimes(1)
  })
})

describe('ApprovalDock > 只读宿主', () => {
  it('显示只读提示并禁用全部写入口', () => {
    mockPixel()
    mount({ lang: 'zh', readOnly: true })
    expect(q('approval-readonly-hint').textContent).toContain('只读')
    for (const testid of ['approval-allow-ap-1', 'question-submit-uq-1', 'secret-submit-sec-vault', 'secret-cancel-sec-ext', 'control-stop-room', 'control-resume-work-pw-1', 'computer-always-ask-1', 'recovery-resume-bot-2', 'connector-cancel-con-1', 'learning-approve-lr-1', 'mail-cancel-ml-1']) {
      expect((q(testid) as HTMLButtonElement).disabled, testid).toBe(true)
    }
  })
})

// 待处理卡聚焦契约（electron-office-scene-hit-targets，design 决策 approval-dock-focus-contract）：
// 点击场景里的小人热区时，PixelShell 请求聚焦该 Bot 的首张待处理卡；卡片靠 data-bot-id 标明归属、靠 tabIndex={-1} 可被程序聚焦。
describe('ApprovalDock > 待处理卡聚焦契约（electron-office-scene-hit-targets）', () => {
  // 【适配理由：test-stability-fixes t4】消费聚焦请求并回调 onFocusHandled 的是被动 effect（Preact 在 afterPaint 定时器里冲洗），
  // 原来每步只等 10ms 真实时间：空闲时勉强够，并行负载下 effect 还没冲洗就断言（负载下复现：onFocusHandled 尚未被调用，handled 为 []）。
  // 组内改用假时钟、每步推进到 effect 冲洗之后；焦点契约断言不变。
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })
  const settle = async (): Promise<void> => {
    await vi.advanceTimersByTimeAsync(120)
  }
  const sessionBots = new Map([
    ['sess-1', 'bot-1'],
    ['sess-2', 'bot-2'],
    ['sess-3', 'bot-3']
  ])
  type Focus = { botId: string; seq: number } | null
  function mountFocus(focusRequest: Focus, target: typeof roomTarget | typeof botTarget = botTarget, source: unknown = team, handled?: number[]): void {
    render(
      <ApprovalDock
        lang="en"
        readOnly={false}
        model={buildDockModel(source, NOW)}
        control={buildControlModel(source, target)}
        target={target}
        botNames={botNames}
        sessionNames={sessionNames}
        sessionBots={sessionBots}
        focusRequest={focusRequest}
        onFocusHandled={handled === undefined ? undefined : (seq) => handled.push(seq)}
      />,
      document.body
    )
  }
  const cards = (): HTMLElement[] => [...document.body.querySelectorAll<HTMLElement>('article.pixel-approval-card')]
  /**
   * PixelShell 的最小替身（请求的过期语义靠父组件配合，单测里把这段父组件逻辑一并带上）：请求放在父组件 state，
   * 停靠区卸载重挂后仍在；props.request 的 seq 变化才采纳为新请求（对应点小人时递增 seq）；经 onFocusHandled 按 seq 清空；
   * shown 对应房间对象面板关（true，停靠区挂载）/开（false，停靠区卸载）。
   */
  function DockHost(props: { shown: boolean; request: Focus; source?: unknown; handled: number[] }): preact.JSX.Element | null {
    const [focusRequest, setFocusRequest] = useState<Focus>(props.request)
    const adoptedSeq = useRef<number | null>(props.request?.seq ?? null)
    useEffect(() => {
      if (props.request !== null && props.request.seq !== adoptedSeq.current) {
        adoptedSeq.current = props.request.seq
        setFocusRequest(props.request)
      }
    }, [props.request])
    return props.shown ? (
      <ApprovalDock
        lang="en"
        readOnly={false}
        model={buildDockModel(props.source ?? team, NOW)}
        control={buildControlModel(props.source ?? team, botTarget)}
        target={botTarget}
        botNames={botNames}
        sessionNames={sessionNames}
        sessionBots={sessionBots}
        focusRequest={focusRequest}
        onFocusHandled={(seq) => {
          props.handled.push(seq)
          setFocusRequest((prev) => (prev !== null && prev.seq === seq ? null : prev))
        }}
      />
    ) : null
  }

  it('每张待处理卡带 data-bot-id 与 tabIndex={-1}：提问卡经 sessionBots 从 sessionId 反查 Bot，其余卡取各自的 botId', async () => {
    mountFocus(null)
    await settle()
    const tagged = cards()
    expect(tagged.length).toBeGreaterThan(5)
    for (const card of tagged) {
      expect(card.tabIndex, card.dataset.testid ?? '').toBe(-1)
      expect(card.hasAttribute('data-bot-id'), card.dataset.testid ?? '').toBe(true)
    }
    // 提问卡只有 sessionId：经 sessionBots 反查到 Bot
    expect(q('question-group-uq-1').dataset.botId).toBe('bot-1')
    expect(q('question-group-uq-2').dataset.botId).toBe('bot-2')
    expect(q('approval-ap-1').dataset.botId).toBe('bot-1')
    expect(q('secret-sec-vault').dataset.botId).toBe('bot-1')
    expect(q('computer-ask-ask-1').dataset.botId).toBe('bot-2')
    expect(q('connector-con-1').dataset.botId).toBe('bot-2')
    expect(q('learning-lr-1').dataset.botId).toBe('bot-1')
    // 管控卡跟随当前会话目标：Bot 私聊里该 Bot 有在途工作时管控卡归该 Bot，群会话的管控卡不归属任何 Bot
    const privateWork = { ...team, work: { ...team.work, bots: { 'bot-1': { since: 1, tool: 'bash' } } } }
    mountFocus(null, botTarget, privateWork)
    await settle()
    expect(q('control-actions-card').dataset.botId).toBe('bot-1')
    mountFocus(null, roomTarget)
    await settle()
    expect(q('control-actions-card').hasAttribute('data-bot-id')).toBe(false)
  })

  it('聚焦请求把焦点落到目标 Bot 在文档顺序里的首张待处理卡，不落到其他 Bot 的卡；同一请求只处理一次，新请求再次聚焦；该 Bot 没有待处理卡时不聚焦任何卡', async () => {
    mountFocus({ botId: 'bot-2', seq: 1 })
    await settle()
    const focused = document.activeElement as HTMLElement
    const firstOfBot2 = cards().find((card) => card.dataset.botId === 'bot-2') as HTMLElement
    expect(focused).toBe(firstOfBot2)
    expect(firstOfBot2.dataset.testid).toBe('question-group-uq-2')
    // 用户把焦点移走后，同一请求不再把焦点抢回
    const other = q('question-group-uq-1')
    other.focus()
    await settle()
    mountFocus({ botId: 'bot-2', seq: 1 })
    await settle()
    expect(document.activeElement).toBe(other)
    // 新请求（seq 递增）聚焦另一个 Bot 的首张卡
    mountFocus({ botId: 'bot-1', seq: 2 })
    await settle()
    const firstOfBot1 = cards().find((card) => card.dataset.botId === 'bot-1') as HTMLElement
    expect(document.activeElement).toBe(firstOfBot1)
    expect(firstOfBot1.dataset.testid).toBe('question-group-uq-1')
    // 该 Bot 没有待处理卡：焦点原地不动，不落到任何别的 Bot 的卡
    mountFocus({ botId: 'bot-9', seq: 3 })
    await settle()
    expect(document.activeElement).toBe(firstOfBot1)
  })

  it('请求时目标 Bot 没有待处理卡：焦点留在原卡，请求照样被消费（onFocusHandled 对该请求恰一次）；之后该 Bot 的卡才到达，同一请求不再聚焦', async () => {
    // bot-4 此刻没有任何卡；「之后」才来一张工具审批（ap-late）
    const before = { ...team, bots: [...team.bots, { id: 'bot-4', name: 'Newbie', sessionId: 'sess-4' }] }
    const after = { ...before, work: { ...team.work, approvals: [...team.work.approvals, { id: 'ap-late', sessionId: 'sess-4', botId: 'bot-4', tool: 'bash', reason: 'late', answerable: true }] } }
    const handled: number[] = []
    render(<DockHost shown request={null} source={before} handled={handled} />, document.body)
    await settle()
    expect(cards().some((card) => card.dataset.botId === 'bot-4')).toBe(false)
    q('question-group-uq-2').focus()
    expect(document.activeElement).toBe(q('question-group-uq-2'))
    // 发出请求：bot-4 没有待处理卡 → 不聚焦任何别的 Bot 的卡，但请求当场算已消费
    render(<DockHost shown request={{ botId: 'bot-4', seq: 1 }} source={before} handled={handled} />, document.body)
    await settle()
    expect(document.activeElement).toBe(q('question-group-uq-2'))
    expect(handled).toEqual([1])
    // 卡片后到：父组件里仍是同一次请求（seq 未变，已被清空），焦点留在原卡，onFocusHandled 不再被调用
    render(<DockHost shown request={{ botId: 'bot-4', seq: 1 }} source={after} handled={handled} />, document.body)
    await settle()
    expect(q('approval-ap-late').dataset.botId).toBe('bot-4')
    expect(document.activeElement).toBe(q('question-group-uq-2'))
    expect(handled).toEqual([1])
  })

  it('请求找到卡并聚焦、消费后焦点移开：停靠区卸载再重新挂载，同一次请求不再抢焦点，onFocusHandled 仍只调用一次', async () => {
    const handled: number[] = []
    const request = { botId: 'bot-2', seq: 1 }
    render(<DockHost shown request={request} handled={handled} />, document.body)
    await settle()
    expect(document.activeElement).toBe(q('question-group-uq-2'))
    expect(handled).toEqual([1])
    // 用户把焦点移到 Writer 另一张提问卡里的自由作答输入框
    const input = q('question-custom-uq-3-qq-3') as HTMLInputElement
    input.focus()
    expect(document.activeElement).toBe(input)
    // 停靠区卸载（对应打开房间对象面板）再重新挂载（关闭面板）：请求已消费清空，焦点不再跳回卡片
    render(<DockHost shown={false} request={request} handled={handled} />, document.body)
    await settle()
    expect(maybe('approval-dock')).toBeNull()
    render(<DockHost shown request={request} handled={handled} />, document.body)
    await settle()
    expect(maybe('approval-dock')).not.toBeNull()
    expect(q('question-group-uq-2').tabIndex).toBe(-1)
    expect(cards().includes(document.activeElement as HTMLElement)).toBe(false)
    expect(handled).toEqual([1])
  })

  it('只有运行状态/控制卡的 Bot 不被聚焦：管控卡与电脑操作中卡保留 data-bot-id 归属、带 data-focus-role="status"，请求照样被消费', async () => {
    // Coder 没有任何待处理项：私聊里有在途工作（出管控卡）且正在操作电脑（出 computer-active 卡）
    const statusOnly = {
      bots: [{ id: 'bot-1', name: 'Coder', sessionId: 'sess-1' }],
      rooms: team.rooms,
      work: { approvals: [], bots: { 'bot-1': { since: 1, tool: 'bash' } }, rooms: {}, paused: [] },
      userQuestions: [],
      secretRequests: {},
      computerLive: { asks: {}, bots: { 'bot-1': { state: 'bot', app: 'Terminal', steps: [] } } },
      connectorRequests: {},
      learning: {},
      mailRequests: {}
    }
    const handled: number[] = []
    mountFocus(null, botTarget, statusOnly)
    await settle()
    expect(cards().map((card) => card.dataset.testid)).toEqual(['control-actions-card', 'computer-active-bot-1'])
    for (const testid of ['control-actions-card', 'computer-active-bot-1']) {
      expect(q(testid).dataset.botId, testid).toBe('bot-1')
      expect(q(testid).dataset.focusRole, testid).toBe('status')
    }
    // 其余卡片都不是运行状态卡：没有 data-focus-role
    mountFocus(null, botTarget, team)
    await settle()
    for (const card of cards()) {
      if (card.dataset.testid === 'control-actions-card' || (card.dataset.testid ?? '').startsWith('computer-active-')) continue
      expect(card.hasAttribute('data-focus-role'), card.dataset.testid ?? '').toBe(false)
    }
    // 焦点在停靠区之外的输入框上；请求聚焦只有运行状态卡的 Coder：不落到管控卡或电脑操作中卡
    const outside = document.createElement('input')
    document.body.appendChild(outside)
    outside.focus()
    expect(document.activeElement).toBe(outside)
    mountFocus({ botId: 'bot-1', seq: 1 }, botTarget, statusOnly, handled)
    await settle()
    expect(q('control-actions-card').dataset.botId).toBe('bot-1')
    expect(q('computer-active-bot-1').dataset.botId).toBe('bot-1')
    expect(document.activeElement).toBe(outside)
    expect(handled).toEqual([1])
  })
})
