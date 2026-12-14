import { describe, expect, it } from 'vitest'
import {
  buildAskUserAnswer,
  buildControlModel,
  buildDockModel,
  buildQuestionAnswers,
  checkSecretDraft,
  decodeAskUserQuestion,
  decodeAskUserQuestions,
  decodeComputerActive,
  decodeComputerAsks,
  decodeConnectorRequests,
  decodeLearningApprovals,
  decodeMailRequests,
  decodeModelRecoveries,
  decodePausedWorks,
  decodeQuestionGroups,
  decodeSecretRequests,
  decodeToolApprovals,
  sanitizeApprovalError
} from './approvals'

// 夹具的键全部取自 tech/dsbot-api.yaml 的登记（dock-fields-0310、user-questions-043、chat-bars-fields-0310、
// paused-work-043、chat-recovery-043、connector-endpoints-0310），不含任何自编键。
const approvals = [
  { id: 'ap-1', sessionId: 'sess-1', botId: 'bot-1', roomId: 'room-1', taskId: 't-1', taskTitle: 'Build', tool: 'bash', reason: 'run tests', detail: 'npm test', at: 1, answerable: true },
  { id: 'ap-ro', sessionId: 'sess-1', botId: 'bot-1', tool: 'bash', reason: 'rm -rf build', at: 2, answerable: true, review: { status: 'reviewing' } },
  { id: 'ap-manual', sessionId: 'sess-1', botId: 'bot-1', tool: 'bash', reason: 'write file', at: 3, answerable: true, review: { status: 'manual', reason: 'Risky write' } },
  { id: 'ap-na', sessionId: 'sess-1', botId: 'bot-1', tool: 'bash', reason: 'auto handled', at: 4, answerable: false },
  { tool: 'no-id' }
]

const userQuestions = [
  {
    id: 'uq-1',
    sessionId: 'sess-1',
    callId: 'call-1',
    kind: 'question',
    mode: 'blocking',
    at: 1,
    questions: [{ id: 'qq-1', question: 'Deploy now?', header: 'Deploy', detail: 'to production', options: [{ label: 'Yes', description: 'ship it' }, { label: 'No' }], multiSelect: false }]
  },
  {
    id: 'uq-2',
    sessionId: 'sess-2',
    kind: 'plan-review',
    mode: 'continued',
    timed: true,
    deadlineAt: 1000,
    at: 2,
    questions: [{ id: 'qq-2', question: 'Review the plan?' }, { id: 'qq-3', question: 'Pick extras', options: [{ label: 'A' }, { label: 'B' }], multiSelect: true }]
  },
  { id: 'uq-open', sessionId: 'sess-2', kind: 'question', mode: 'continued', timed: true, deadlineAt: 99_999, at: 3, questions: [{ id: 'qq-9', question: 'Still open?' }] },
  { id: 'uq-bad', sessionId: 'sess-2', questions: [] },
  { id: 'uq-nosession', questions: [{ id: 'x', question: 'q' }] }
]

const bots = [
  {
    id: 'bot-1',
    name: 'Coder',
    sessionId: 'sess-1',
    parts: ['sess-1'],
    latestTurn: 3,
    failures: { 'sess-old': { turn: 1, code: 'CONTEXT_WINDOW_EXCEEDED' }, 'sess-1': { turn: 5, code: 'CONTEXT_WINDOW_EXCEEDED', message: 'context overflow', status: 500, at: 9 } }
  },
  { id: 'bot-2', name: 'Writer', sessionId: 'sess-2', blocked: { code: 'QUOTA', provider: 'deepseek', status: 429, at: 1 } },
  { id: 'bot-3', name: 'Lost', sessionId: 'sess-3', sessionMissing: 'sess-3' },
  {
    id: 'bot-4',
    name: 'Busy',
    sessionId: 'sess-4',
    tasks: [
      { id: 't-1', title: 'Build', status: 'running', sessionId: 'sess-4', roomId: 'room-1', startedAt: 1, updatedAt: 2, running: true },
      { id: 't-0', title: 'Old', status: 'done', sessionId: 'sess-4' }
    ]
  },
  { id: 'bot-5', name: 'Idle', sessionId: 'sess-5' },
  { id: 'bot-6', name: 'Waiting', sessionId: 'sess-6', tasks: [{ id: 't-6', title: 'Ask', status: 'waiting_approval', sessionId: 'sess-6' }] }
]

const rooms = [{ id: 'room-1', name: 'Ops', members: ['bot-1', 'bot-4'], idlePaused: { limit: 3, count: 3 } }]

const work = {
  approvals,
  bots: { 'bot-4': { since: 1, tool: 'bash', said: 'building', roomId: 'room-1' }, 'bot-6': { since: 2, tool: 'edit' } },
  rooms: { 'room-1': [{ botId: 'bot-4', tool: 'bash' }] },
  paused: [
    { id: 'pw-1', from: 'bot-2', fromName: 'Writer', to: 'bot-1', toName: 'Coder', reason: 'needs review', kind: 'handoff', goal: 'Ship v1', roomId: 'room-1', at: 1 },
    { id: 'pw-2', from: 'bot-5', to: 'bot-1', reason: 'stuck', kind: 'handoff', at: 2 }
  ]
}

const computerLive = {
  asks: { 'ask-1': { id: 'ask-1', botId: 'bot-2', sessionId: 'sess-2', appName: 'Terminal', at: 1, roomId: 'room-1', callId: 'call-9' } },
  bots: { 'bot-2': { state: 'waiting', app: 'Terminal', waitingFor: 'ask-1', steps: [] }, 'bot-4': { state: 'bot', app: 'Editor', steps: [{}] }, 'bot-1': { state: 'idle' } }
}

const secretRequests = {
  'bot-1': [
    { id: 'sec-vault', callId: 'c1', sessionId: 'sess-1', name: 'API_TOKEN', purpose: 'Auth', kind: 'fill', status: 'answered', askedAt: 1, answerPending: true },
    { id: 'sec-ref', sessionId: 'sess-1', name: 'TLS_CERT', purpose: 'Cert', kind: 'fill', status: 'pending', askedAt: 2, delivery: 'ref' },
    { id: 'sec-file', sessionId: 'sess-1', name: 'PEM_KEY', kind: 'fill', status: 'pending', askedAt: 3, delivery: 'file' },
    { id: 'sec-allow', sessionId: 'sess-1', name: 'GITHUB_TOKEN', purpose: 'Read issues', kind: 'allow', status: 'pending', askedAt: 4 },
    { id: 'sec-ext', sessionId: 'sess-1', name: 'OP_VAULT', kind: 'external', status: 'pending', askedAt: 5 }
  ]
}

const connectorRequests = { 'bot-2': [{ id: 'con-1', callId: 'c2', sessionId: 'sess-2', connectorId: 'github', name: 'GitHub', purpose: 'Issues', status: 'pending', askedAt: 1 }] }
const learning = {
  'bot-1': [
    { id: 'lr-1', action: 'add', name: 'lint-rule', description: 'Run lint before commit', content: '---', why: 'Keep style', previous: { content: 'old' } },
    { id: 'lr-2', path: 'AGENTS.md', edits: [{ op: 'replace', old: 'a', text: 'b', why: 'Document the release step' }] }
  ]
}
const mailRequests = {
  'bot-2': [
    { id: 'ml-1', callId: 'c3', sessionId: 'sess-2', account: 'ops@corp.test', to: ['ops@example.com'], cc: [], bcc: [], subject: 'Report', body: 'hi', attachments: [], attachmentDetails: [], status: 'pending', askedAt: 1 },
    { id: 'ml-2', sessionId: 'sess-2', account: 'ops@corp.test', to: 'ops@example.com', subject: 'Sent one', body: 'x', attachments: [], status: 'sent', askedAt: 2 },
    { id: 'ml-3', sessionId: 'sess-2', account: 'ops@corp.test', to: 'ops@example.com', subject: 'Failed one', attachments: [], status: 'failed', error: 'SMTP rejected' }
  ]
}

const team = { bots, rooms, work, userQuestions, computerLive, secretRequests, connectorRequests, learning, mailRequests }

// Bot ask_user 卡（dock-fields-0310）：真实 0.4.7 实测形态——ask_user 写入 state.questions[会话id]，
// publicCards 可附加 imWithheld {reason, platform?}。
const askUserCards = {
  'sess-1': { id: 'lq-1', callId: 'call-a', question: 'Ship the release tonight?', options: [{ label: 'Yes' }, { label: 'No', description: 'hold until tomorrow' }], multiSelect: false, askedAt: 1 },
  'sess-2': { id: 'lq-multi', question: 'Pick extras', detail: 'choose any', options: [{ label: 'A' }, { label: 'B' }], multiSelect: true, allowCustom: true, askedAt: 2 },
  'sess-3': { id: 'lq-im', question: 'IM?', options: [{ label: 'Yes' }], multiSelect: false, imWithheld: { reason: 'Handled in Lark', platform: 'lark' }, askedAt: 3 },
  'sess-4': { id: 'lq-bad' },
  'sess-5': 'not-a-card'
}

describe('工具审批：live work.approvals[]（dock-fields-0310、approval-review-043）', () => {
  it('按登记字段解码；answerable=false 或 review.status=reviewing 只读，manual 带退回原因', () => {
    const items = decodeToolApprovals(work)
    expect(items.map((a) => a.id)).toEqual(['ap-1', 'ap-ro', 'ap-manual', 'ap-na'])
    expect(items[0]).toMatchObject({ tool: 'bash', reason: 'run tests', detail: 'npm test', taskTitle: 'Build', botId: 'bot-1', roomId: 'room-1', answerable: true, reviewing: false, manualReason: null })
    expect(items[1]).toMatchObject({ answerable: false, reviewing: true })
    expect(items[2]).toMatchObject({ answerable: true, reviewing: false, manualReason: 'Risky write' })
    expect(items[3]).toMatchObject({ answerable: false, reviewing: false, manualReason: null })
  })

  it('0.4.7 实测形态：detail 是 {text, code} 对象时取 text；未登记的 displayReason 不使用', () => {
    // 取自 2026-12-13 真实 0.4.7 live.work.approvals 的脱敏样本
    const [item] = decodeToolApprovals({
      approvals: [
        {
          id: 'ap-real',
          sessionId: 'sess-1',
          botId: 'bot-1',
          tool: 'bash',
          reason: 'escalate sandbox to danger-full-access: write probe',
          displayReason: { en: 'Allow this operation', zh: '允许本次操作' },
          detail: { text: 'Write probe text to /tmp file', code: 'echo probe > /tmp/probe.txt' },
          at: 1797146264716,
          answerable: true
        },
        { id: 'ap-str', tool: 'bash', detail: 'plain detail' },
        { id: 'ap-bad', tool: 'bash', detail: 42 }
      ]
    })
    expect(item).toMatchObject({ id: 'ap-real', tool: 'bash', reason: 'escalate sandbox to danger-full-access: write probe', detail: 'Write probe text to /tmp file', answerable: true })
    expect('displayReason' in item).toBe(false)
    expect(decodeToolApprovals({ approvals: [{ id: 'ap-str', tool: 'bash', detail: 'plain detail' }] })[0]?.detail).toBe('plain detail')
    expect(decodeToolApprovals({ approvals: [{ id: 'ap-bad', tool: 'bash', detail: 42 }] })[0]?.detail).toBeNull()
  })

  it('work 或 approvals 缺失、非数组时不出卡', () => {
    expect(decodeToolApprovals(undefined)).toEqual([])
    expect(decodeToolApprovals({})).toEqual([])
    expect(decodeToolApprovals({ approvals: { 'ap-1': { id: 'ap-1', tool: 'x' } } })).toEqual([])
  })
})

describe('DSH 原生提问：顶层 userQuestions[].questions[]（user-questions-043）', () => {
  it('解码 kind/mode/timed/deadlineAt 与嵌套 questions；deadlineAt（epoch 毫秒）到期切只读；畸形条目丢弃', () => {
    const groups = decodeQuestionGroups(userQuestions, 5000)
    expect(groups.map((g) => g.id)).toEqual(['uq-1', 'uq-2', 'uq-open'])
    expect(groups[0]).toMatchObject({ sessionId: 'sess-1', kind: 'question', mode: 'blocking', timed: false, expired: false })
    expect(groups[0]!.questions).toEqual([
      { id: 'qq-1', question: 'Deploy now?', header: 'Deploy', detail: 'to production', options: [{ label: 'Yes', description: 'ship it' }, { label: 'No', description: null }], multiSelect: false }
    ])
    expect(groups[1]).toMatchObject({ kind: 'plan-review', mode: 'continued', timed: true, expired: true })
    expect(groups[1]!.questions[1]).toMatchObject({ multiSelect: true, options: [{ label: 'A', description: null }, { label: 'B', description: null }] })
    expect(groups[2]).toMatchObject({ expired: false })
    expect(decodeQuestionGroups('not-a-list', 5000)).toEqual([])
  })

  it('answers 须覆盖全部 question.id 各一次：缺一问返回 null；多选去重、未知选项过滤、自由作答进 custom', () => {
    const groups = decodeQuestionGroups(userQuestions, 5000)
    const single = groups[0]!
    const multi = groups[1]!
    expect(buildQuestionAnswers(single, { 'qq-1': ['Yes'] }, {})).toEqual([{ id: 'qq-1', selected: ['Yes'] }])
    expect(buildQuestionAnswers(single, {}, {})).toBeNull()
    expect(buildQuestionAnswers(single, { 'qq-1': ['Nope'] }, {})).toBeNull()
    expect(buildQuestionAnswers(multi, { 'qq-3': ['B', 'A', 'B', 'Nope'] }, { 'qq-2': '  looks good  ' })).toEqual([
      { id: 'qq-2', selected: [], custom: 'looks good' },
      { id: 'qq-3', selected: ['B', 'A'] }
    ])
    expect(buildQuestionAnswers(multi, { 'qq-3': ['A'] }, {})).toBeNull()
  })
})

describe('Bot ask_user 提问：state.questions{会话id→卡片}（dock-fields-0310，与 userQuestions 并存）', () => {
  it('按登记字段解码（detail/options/multiSelect/allowCustom/imWithheld）；畸形条目丢弃', () => {
    expect(decodeAskUserQuestions(askUserCards)).toEqual([
      {
        id: 'lq-1',
        sessionId: 'sess-1',
        question: 'Ship the release tonight?',
        detail: null,
        options: [
          { label: 'Yes', description: null },
          { label: 'No', description: 'hold until tomorrow' }
        ],
        multiSelect: false,
        allowCustom: false,
        imWithheldReason: null
      },
      {
        id: 'lq-multi',
        sessionId: 'sess-2',
        question: 'Pick extras',
        detail: 'choose any',
        options: [
          { label: 'A', description: null },
          { label: 'B', description: null }
        ],
        multiSelect: true,
        allowCustom: true,
        imWithheldReason: null
      },
      { id: 'lq-im', sessionId: 'sess-3', question: 'IM?', detail: null, options: [{ label: 'Yes', description: null }], multiSelect: false, allowCustom: false, imWithheldReason: 'Handled in Lark' }
    ])
    expect(decodeAskUserQuestions(undefined)).toEqual([])
    expect(decodeAskUserQuestions({})).toEqual([])
    expect(decodeAskUserQuestion({ id: 'x' }, 'sess-9')).toBeNull()
  })

  it('answer-question 的 answer：单选最多一项、未知选项过滤、自由作答去空白进 custom；全空为 null', () => {
    const [single, multi] = decodeAskUserQuestions(askUserCards)
    expect(buildAskUserAnswer(single!, ['No', 'Yes'], '')).toEqual({ selected: ['No'] })
    expect(buildAskUserAnswer(single!, ['Nope'], '')).toBeNull()
    expect(buildAskUserAnswer(multi!, ['B', 'A', 'B', 'Nope'], '  free text  ')).toEqual({ selected: ['B', 'A'], custom: 'free text' })
    expect(buildAskUserAnswer(multi!, [], ' free only ')).toEqual({ selected: [], custom: 'free only' })
    expect(buildAskUserAnswer(multi!, [], '   ')).toBeNull()
  })

  it('两键并存时两类卡各自独立解码、互不相斥：userQuestions 为空数组或有内容都不影响 state.questions 出卡', () => {
    const both = buildDockModel({ ...team, questions: askUserCards }, 5000)
    expect(both.questionGroups.map((g) => g.id)).toEqual(['uq-1', 'uq-2', 'uq-open'])
    expect(both.askUserQuestions.map((q) => q.id)).toEqual(['lq-1', 'lq-multi', 'lq-im'])
    // 真实 0.4.7：团队 Bot 只能用 ask_user，userQuestions 恒为 [] 而 questions 有卡——必须照常出卡
    const nativeEmpty = buildDockModel({ bots, userQuestions: [], questions: askUserCards }, 5000)
    expect(nativeEmpty.questionGroups).toEqual([])
    expect(nativeEmpty.askUserQuestions).toHaveLength(3)
    // 只有 userQuestions、没有 questions 键：Bot 提问为空且不报错
    expect(buildDockModel(team, 5000).askUserQuestions).toEqual([])
    expect(buildDockModel(null, 5000).askUserQuestions).toEqual([])
  })

  it('待处理数计入可作答的 ask_user 卡，imWithheld 的只读卡不计', () => {
    const base = buildDockModel(team, 5000).pendingCount
    expect(buildDockModel({ ...team, questions: askUserCards }, 5000).pendingCount).toBe(base + 2)
  })
})

describe('密钥请求：state.secretRequests（dock-fields-0310、secret-endpoints-0310）', () => {
  it('按 kind 区分 fill / allow / external；delivery 缺省 vault；answerPending 改写为 pending', () => {
    const items = decodeSecretRequests(secretRequests)
    expect(items).toEqual([
      { id: 'sec-vault', name: 'API_TOKEN', purpose: 'Auth', kind: 'fill', delivery: 'vault', status: 'pending', botId: 'bot-1' },
      { id: 'sec-ref', name: 'TLS_CERT', purpose: 'Cert', kind: 'fill', delivery: 'ref', status: 'pending', botId: 'bot-1' },
      { id: 'sec-file', name: 'PEM_KEY', purpose: '', kind: 'fill', delivery: 'file', status: 'pending', botId: 'bot-1' },
      { id: 'sec-allow', name: 'GITHUB_TOKEN', purpose: 'Read issues', kind: 'allow', delivery: 'vault', status: 'pending', botId: 'bot-1' },
      { id: 'sec-ext', name: 'OP_VAULT', purpose: '', kind: 'external', delivery: 'vault', status: 'pending', botId: 'bot-1' }
    ])
    expect(decodeSecretRequests({ 'bot-1': [{ name: 'NO_ID' }] })).toEqual([])
  })

  it('file 交付的值原长 ≤16384、去首尾空白后 ≥4 字符；vault 与 ref 不套用该长度规则', () => {
    expect(checkSecretDraft('file', '')).toBe('empty')
    expect(checkSecretDraft('file', '   \n')).toBe('too-short')
    expect(checkSecretDraft('file', ' ab ')).toBe('too-short')
    expect(checkSecretDraft('file', ' abcd ')).toBe('ok')
    expect(checkSecretDraft('file', 'x'.repeat(16384))).toBe('ok')
    expect(checkSecretDraft('file', 'x'.repeat(16385))).toBe('too-long')
    expect(checkSecretDraft('ref', 'x'.repeat(16385))).toBe('ok')
    expect(checkSecretDraft('vault', 'a')).toBe('ok')
  })
})

describe('管控：在途工作门控与 paused（stop-work-room-id、paused-work-043、chat-bars-fields-0310）', () => {
  it('群：成员有 running/waiting 任务、live.work.bots 指向本群或 live.work.rooms 有条目才算有工作', () => {
    const room = buildControlModel(team, { kind: 'room', id: 'room-1' })
    expect(room.roomWorking).toBe(true)
    expect(room.roomWorking && [...room.workingMembers].sort()).toEqual(['bot-4'])
    expect(room.roomPaused).toBe(true)
    expect(room.pausedWorks.map((pw) => pw.id)).toEqual(['pw-1'])
    expect(room.memberWorking).toBe(false)
  })

  it('私聊：只认不带 roomId 的任务与不带 roomId 的工作条目；群里接的任务不算私聊工作', () => {
    expect(buildControlModel(team, { kind: 'bot', id: 'bot-6' }).memberWorking).toBe(true)
    expect(buildControlModel(team, { kind: 'bot', id: 'bot-4' }).memberWorking).toBe(false)
    expect(buildControlModel(team, { kind: 'bot', id: 'bot-5' }).memberWorking).toBe(false)
    // 不带 roomId 的 paused 项按参与 Bot 归属到私聊；带 roomId 的只属于那个群
    expect(buildControlModel(team, { kind: 'bot', id: 'bot-5' }).pausedWorks.map((pw) => pw.id)).toEqual(['pw-2'])
    expect(buildControlModel(team, { kind: 'bot', id: 'bot-1' }).pausedWorks.map((pw) => pw.id)).toEqual(['pw-2'])
    expect(buildControlModel(team, { kind: 'bot', id: 'bot-5' })).toMatchObject({ roomWorking: false, roomPaused: false, workingMembers: [] })
  })

  it('没有任何在途工作与 paused 项时全部为假（按钮不显示）；群不存在或数据缺失同样为假', () => {
    const idle = { bots: [{ id: 'b', tasks: [{ id: 't', status: 'done' }] }], rooms: [{ id: 'r', members: ['b'] }], work: { bots: {}, rooms: {} } }
    expect(buildControlModel(idle, { kind: 'room', id: 'r' })).toEqual({ memberWorking: false, roomWorking: false, workingMembers: [], roomPaused: false, pausedWorks: [] })
    expect(buildControlModel(idle, { kind: 'bot', id: 'b' }).memberWorking).toBe(false)
    expect(buildControlModel(idle, { kind: 'room', id: 'missing' }).roomWorking).toBe(false)
    expect(buildControlModel(null, { kind: 'bot', id: 'b' }).memberWorking).toBe(false)
    expect(decodePausedWorks(undefined)).toEqual([])
  })
})

describe('电脑操作：computerLive.asks 与 computerLive.bots（chat-bars-fields-0310）', () => {
  it('asks 逐条出卡；bots 里 state 为 bot/waiting 的出「正在操作」卡，已有请求卡的 Bot 不重复', () => {
    expect(decodeComputerAsks(computerLive)).toEqual([{ id: 'ask-1', botId: 'bot-2', appName: 'Terminal', roomId: 'room-1' }])
    expect(decodeComputerActive(computerLive, new Set(['bot-2']))).toEqual([{ botId: 'bot-4', app: 'Editor', waitingFor: null }])
    expect(decodeComputerActive(computerLive)).toEqual([
      { botId: 'bot-2', app: 'Terminal', waitingFor: 'ask-1' },
      { botId: 'bot-4', app: 'Editor', waitingFor: null }
    ])
    expect(decodeComputerAsks(undefined)).toEqual([])
    expect(decodeComputerActive(null)).toEqual([])
  })
})

describe('模型失败修复：bots[].blocked / failures[sessionId] / sessionMissing（chat-recovery-043）', () => {
  it('blocked 出重试卡；未结算的溢出开新段，latestTurn 已超过的旧失败不出卡；sessionMissing 出找回卡', () => {
    expect(decodeModelRecoveries(bots)).toEqual([
      { key: 'bot-1:overflow:sess-1', botId: 'bot-1', kind: 'overflow', code: 'CONTEXT_WINDOW_EXCEEDED', sessionId: 'sess-1', message: 'context overflow' },
      { key: 'bot-2:blocked', botId: 'bot-2', kind: 'blocked', code: 'QUOTA', sessionId: 'sess-2', message: null },
      { key: 'bot-3:session-missing', botId: 'bot-3', kind: 'session-missing', code: null, sessionId: 'sess-3', message: null }
    ])
    expect(decodeModelRecoveries([])).toEqual([])
  })
})

describe('连接器、学习与邮件（dock-fields-0310、connector-endpoints-0310）', () => {
  it('连接器按 id 取消；学习区分 skill（name/description/why）与 agents（path/edits[].why）', () => {
    expect(decodeConnectorRequests(connectorRequests)).toEqual([{ requestId: 'con-1', name: 'GitHub', purpose: 'Issues', botId: 'bot-2' }])
    expect(decodeLearningApprovals(learning)).toEqual([
      { id: 'lr-1', botId: 'bot-1', kind: 'skill', title: 'lint-rule', description: 'Run lint before commit' },
      { id: 'lr-2', botId: 'bot-1', kind: 'agents', title: 'AGENTS.md', description: 'Document the release step' }
    ])
    expect(decodeConnectorRequests({})).toEqual([])
    expect(decodeLearningApprovals({ 'bot-1': [{ id: 'x', action: 'add' }] })).toEqual([])
  })

  it('邮件只对 pending（或缺省 status）出作答；sent/failed 只读；to 为数组时合并显示', () => {
    expect(decodeMailRequests(mailRequests)).toEqual([
      { requestId: 'ml-1', to: 'ops@example.com', subject: 'Report', botId: 'bot-2', pending: true, status: 'pending' },
      { requestId: 'ml-2', to: 'ops@example.com', subject: 'Sent one', botId: 'bot-2', pending: false, status: 'sent' },
      { requestId: 'ml-3', to: 'ops@example.com', subject: 'Failed one', botId: 'bot-2', pending: false, status: 'failed' }
    ])
    expect(decodeMailRequests({ 'bot-2': [{ id: 'ml-9', to: 'a@b.test', subject: 'No status', attachments: [] }] })[0]).toMatchObject({ pending: true, status: null })
  })
})

describe('停靠区模型与错误脱敏', () => {
  it('buildDockModel 汇总 9 类卡片并只数可作答的待处理项；畸形输入为空模型', () => {
    const model = buildDockModel(team, 5000)
    expect(model.approvals).toHaveLength(4)
    expect(model.questionGroups).toHaveLength(3)
    expect(model.secrets).toHaveLength(5)
    expect(model.computerAsks).toHaveLength(1)
    expect(model.computerActive).toHaveLength(1)
    expect(model.modelRecoveries).toHaveLength(3)
    expect(model.connectorRequests).toHaveLength(1)
    expect(model.learningApprovals).toHaveLength(2)
    expect(model.mailConfirms).toHaveLength(3)
    // 审批可作答 2（ap-ro、ap-na 只读）+ 提问未过期 2（uq-2 已到期）+ 密钥 5 + 电脑请求 1 + 修复 3 + 连接器 1 + 学习 2 + 邮件 pending 1
    expect(model.pendingCount).toBe(17)
    expect(buildDockModel(null, 5000).pendingCount).toBe(0)
    expect(buildDockModel('bad', 5000).approvals).toEqual([])
  })

  it('错误文案脱敏剥离密钥值、URL token 与 Bearer 凭据', () => {
    const sanitized = sanitizeApprovalError('failed https://host/?token=abc123 Bearer xyz999 my-secret-val', 'my-secret-val')
    expect(sanitized).not.toContain('abc123')
    expect(sanitized).not.toContain('xyz999')
    expect(sanitized).not.toContain('my-secret-val')
  })
})
