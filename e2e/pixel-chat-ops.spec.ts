// electron-office-chat-ops-wiring 的端到端验收：9 类卡片的真实端点与精确负载、IPC 对嵌套 answers 的原样放行、
// 密钥哨兵 4 处 0 命中、只读宿主、离线态（webRequest.onBeforeRequest 取消请求的离线模拟）、静音开关、
// English 模式与群聊看图。夹具的 state 键全部取自 tech/dsbot-api.yaml 的登记；fake-dsh 对旧/缺字段形态返回错误。
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { _electron as electron, expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { FakeDsh, VALID_TOKEN } from './fake-dsh'
import { seedPixelMode } from './pixel-mode'

const OFFLINE_SIM_ARG = '--dsh-test-offline-sim'
const PIXEL_URL = 'app://local/pixel.html'
const SECRET_SENTINEL = 'SENTINEL_SECRET_VALUE_9f8e7d6c5b4a'
const NOW = Date.now()
// 停靠区与聊天面板可能发出的全部写端点（scene-write-endpoints 中本 change 涉及的部分）
const WRITE_ENDPOINTS = [
  'send',
  'steer',
  'approval-answer',
  'session-question-answer',
  'session-question-dismiss',
  'answer-question',
  'dismiss-question',
  'secret-set',
  'secret-allow',
  'secret-cancel',
  'stop-member-work',
  'stop-room-work',
  'resume-work',
  'cancel-work',
  'resume-room-pause',
  'computer-app-answer',
  'computer-stop',
  'resume',
  'recover-session',
  'new-part',
  'bot-new-part',
  'connector-request-cancel',
  'learning-answer',
  'mail-send-answer'
]

interface OpsSession {
  fake: FakeDsh
  app: ElectronApplication
  page: Page
  userDataDir: string
  consoleLogs: string[]
  mainStdout: string[]
  mainStderr: string[]
  payloadsOf(endpoint: string): Record<string, unknown>[]
  close(): Promise<void>
}

// 带工作与待处理项的团队夹具（真实键：bots[].blocked/failures/sessionMissing/tasks、rooms[].idlePaused、
// live work.approvals/paused、userQuestions[]、computerLive、state.secretRequests/connectorRequests/mailRequests、live learning）。
const OPS_TEAM: Record<string, unknown> = {
  bots: [
    {
      id: 'bot-1',
      name: 'Coder',
      color: 'blue',
      sessionId: 'sess-bot-1',
      parts: ['sess-bot-1'],
      latestTurn: 3,
      failures: { 'sess-bot-1': { turn: 5, code: 'CONTEXT_WINDOW_EXCEEDED', message: 'context overflow', status: 500, at: NOW } }
    },
    { id: 'bot-2', name: 'Writer', color: 'green', sessionId: 'sess-bot-2', parts: ['sess-bot-2'], blocked: { code: 'QUOTA', provider: 'deepseek', status: 429, at: NOW } },
    { id: 'bot-3', name: 'Runner', color: 'red', sessionId: 'sess-bot-3', parts: ['sess-bot-3'], sessionMissing: 'sess-bot-3' },
    { id: 'bot-4', name: 'Helper', color: 'cyan', sessionId: 'sess-bot-4', parts: ['sess-bot-4'], tasks: [{ id: 'task-4', title: 'Side task', status: 'running', sessionId: 'sess-bot-4', startedAt: NOW, updatedAt: NOW, running: true }] }
  ],
  rooms: [
    { id: 'room-1', name: 'Ops Room', sectionId: 'sec-1', members: ['bot-1', 'bot-2'], admin: 'bot-1', mode: 'admin', idlePaused: { at: NOW, limit: 3, count: 3 } },
    { id: 'room-2', name: 'Quiet Room', sectionId: 'sec-1', members: ['bot-4'], admin: 'bot-4', mode: 'admin' }
  ],
  sections: [{ id: 'sec-1', name: 'Floor 1', collapsed: false }],
  agents: [],
  secretRequests: {
    'bot-1': [
      { id: 'sec-vault', callId: 'call-1', sessionId: 'sess-bot-1', name: 'API_TOKEN', purpose: 'Authenticate to the API', kind: 'fill', status: 'pending', askedAt: NOW },
      { id: 'sec-ref', callId: 'call-2', sessionId: 'sess-bot-1', name: 'TLS_CERT', purpose: 'TLS client certificate', kind: 'fill', status: 'pending', askedAt: NOW, delivery: 'ref' },
      { id: 'sec-file', callId: 'call-3', sessionId: 'sess-bot-1', name: 'PEM_KEY', purpose: 'Signing key', kind: 'fill', status: 'pending', askedAt: NOW, delivery: 'file' },
      { id: 'sec-allow', callId: 'call-4', sessionId: 'sess-bot-1', name: 'GITHUB_TOKEN', purpose: 'Read issues', kind: 'allow', status: 'pending', askedAt: NOW },
      { id: 'sec-ext', callId: 'call-5', sessionId: 'sess-bot-1', name: 'OP_VAULT', purpose: 'Vault reference', kind: 'external', status: 'pending', askedAt: NOW }
    ]
  },
  connectorRequests: {
    'bot-2': [{ id: 'con-1', callId: 'call-con', sessionId: 'sess-bot-2', connectorId: 'github', name: 'GitHub', purpose: 'Issues', status: 'pending', askedAt: NOW }]
  },
  mailRequests: {
    'bot-2': [
      {
        id: 'ml-1',
        callId: 'call-mail',
        sessionId: 'sess-bot-2',
        account: 'ops@corp.test',
        to: 'ops@example.com',
        cc: [],
        bcc: [],
        subject: 'Weekly report',
        body: 'Attached.',
        attachments: [],
        attachmentDetails: [],
        status: 'pending',
        askedAt: NOW
      },
      { id: 'ml-2', callId: 'call-mail-2', sessionId: 'sess-bot-2', account: 'ops@corp.test', to: 'ops@example.com', subject: 'Already sent', body: 'x', attachments: [], status: 'sent', askedAt: NOW }
    ]
  },
  work: {
    approvals: [
      { id: 'ap-1', sessionId: 'sess-bot-1', botId: 'bot-1', roomId: 'room-1', taskId: 'task-1', taskTitle: 'Build app', tool: 'bash', reason: 'run unit tests', detail: 'npm test', at: NOW, answerable: true },
      { id: 'ap-ro', sessionId: 'sess-bot-1', botId: 'bot-1', tool: 'bash', reason: 'delete build dir', at: NOW, answerable: true, review: { status: 'reviewing' } },
      { id: 'ap-na', sessionId: 'sess-bot-1', botId: 'bot-1', tool: 'bash', reason: 'auto handled', at: NOW, answerable: false }
    ],
    bots: { 'bot-1': { since: NOW, tool: 'bash', said: 'running tests', roomId: 'room-1' } },
    rooms: { 'room-1': [{ botId: 'bot-1', tool: 'bash' }] },
    paused: [
      { id: 'pw-1', from: 'bot-2', fromName: 'Writer', to: 'bot-1', toName: 'Coder', reason: 'needs a review', kind: 'handoff', goal: 'Ship v1', roomId: 'room-1', at: NOW },
      { id: 'pw-gone', from: 'bot-2', fromName: 'Writer', to: 'bot-1', toName: 'Coder', reason: 'resolved elsewhere', kind: 'handoff', goal: 'Old goal', roomId: 'room-1', at: NOW }
    ]
  },
  userQuestions: [
    {
      id: 'uq-1',
      sessionId: 'sess-bot-1',
      callId: 'call-q1',
      kind: 'question',
      mode: 'blocking',
      at: NOW,
      questions: [{ id: 'qq-1', question: 'Deploy to production now?', header: 'Deploy', detail: 'target: prod cluster', options: [{ label: 'Yes', description: 'ship it' }, { label: 'No', description: 'hold' }], multiSelect: false }]
    },
    { id: 'uq-2', sessionId: 'sess-bot-2', kind: 'question', mode: 'continued', at: NOW, questions: [{ id: 'qq-2', question: 'Which docs should I update?', options: [{ label: 'A' }, { label: 'B' }, { label: 'C' }], multiSelect: true }] },
    { id: 'uq-3', sessionId: 'sess-bot-2', kind: 'plan-review', mode: 'blocking', timed: true, deadlineAt: NOW - 1000, at: NOW - 60_000, questions: [{ id: 'qq-3', question: 'Review the plan?' }] }
  ],
  computerLive: {
    asks: { 'ask-1': { id: 'ask-1', botId: 'bot-2', sessionId: 'sess-bot-2', appName: 'Terminal', at: NOW, roomId: 'room-1', callId: 'call-pc' } },
    bots: { 'bot-2': { state: 'waiting', app: 'Terminal', waitingFor: 'ask-1', steps: [] }, 'bot-1': { state: 'bot', app: 'Code', steps: [] } }
  },
  learning: {
    'bot-1': [
      { id: 'lr-1', action: 'add', name: 'run-lint', description: 'Run lint before every commit', content: '---\nname: run-lint\n---', why: 'Keep the style consistent', previous: { content: '' } },
      { id: 'lr-2', path: 'AGENTS.md', edits: [{ op: 'replace', old: 'deploy on friday', text: 'deploy on monday', why: 'Friday releases were risky' }] }
    ]
  }
}

const ROOM_CHAT: Record<string, unknown> = {
  roomId: 'room-1',
  items: [
    { id: 'm-img', kind: 'bot', botId: 'bot-1', text: 'screenshot attached', time: 5, imageRefs: [{ attachmentId: 'att-1', mime: 'image/png', name: 'shot.png' }] },
    { id: 'm-cached', kind: 'bot', botId: 'bot-2', text: 'cached room message for offline search', time: 6 }
  ],
  cursor: null
}

async function openOpsSession(options: { langEnv?: string; readOnly?: boolean; team?: Record<string, unknown> } = {}): Promise<OpsSession> {
  const userDataDir = mkdtempSync(join(tmpdir(), 'dsh-chat-ops-e2e-'))
  const fake = new FakeDsh()
  await fake.start()
  const team = { ...(options.team ?? OPS_TEAM), readOnly: options.readOnly ? true : null }
  fake.setTeam(team as unknown as Parameters<FakeDsh['setTeam']>[0])
  fake.setChatResponse(ROOM_CHAT)

  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && k !== 'ELECTRON_RENDERER_URL') env[k] = v
  }
  if (options.langEnv) {
    env.LANG = options.langEnv
    env.LC_ALL = options.langEnv
  }

  env.XDG_CONFIG_HOME = userDataDir
  seedPixelMode(userDataDir)
  const app = await electron.launch({ args: ['.', OFFLINE_SIM_ARG, `--user-data-dir=${userDataDir}`], env, timeout: 30_000 })
  const mainStdout: string[] = [] // stdout / stderr 分开收集：混放同一数组时，密钥跨块中间夹另一条流的块会被隔断漏查
  const mainStderr: string[] = []
  const stdoutDecoder = new StringDecoder('utf8') // 按流解码，跨块的多字节 UTF-8 字符不乱码
  const stderrDecoder = new StringDecoder('utf8')
  const proc = app.process()
  proc.stdout?.on('data', (d) => mainStdout.push(stdoutDecoder.write(d)))
  proc.stderr?.on('data', (d) => mainStderr.push(stderrDecoder.write(d)))

  const findWin = async (match: (url: string) => boolean): Promise<Page> => {
    let found: Page | undefined
    await expect.poll(() => ((found = app.windows().find((p) => match(p.url()))), found !== undefined)).toBe(true)
    return found as Page
  }
  const page = await findWin((url) => url === PIXEL_URL)
  const consoleLogs: string[] = []
  page.on('console', (msg) => consoleLogs.push(msg.text()))
  await page.waitForLoadState('domcontentloaded')
  await page.locator('button').first().click()
  const settings = await findWin((url) => url.includes('view=settings'))
  await settings.locator('#settings-url').fill(`${fake.baseURL}?token=${VALID_TOKEN}`)
  await settings.locator('#save').click()
  await expect(page.getByTestId('connection-status')).toHaveAttribute('data-status', 'online')
  await page.getByTestId('room-cell').first().click()
  await expect(page.getByTestId('pixel-chat')).toBeVisible()

  return {
    fake,
    app,
    page,
    userDataDir,
    consoleLogs,
    mainStdout,
    mainStderr,
    payloadsOf: (endpoint) => fake.apiRequests.filter((r) => r.endpoint === endpoint).map((r) => r.payload ?? {}),
    async close() {
      try {
        await app.close()
      } catch {
        // ignore
      }
      await fake.stop()
      rmSync(userDataDir, { recursive: true, force: true })
    }
  }
}

// 递归列出 userData 下的文件（跳过 Chromium 缓存目录），供哨兵 grep。
function filesUnder(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.includes('Cache') || entry.name.includes('Dawn') || entry.name.endsWith('.sock')) continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) filesUnder(full, out)
    else if (entry.isFile()) out.push(full)
  }
  return out
}

function filesContaining(dir: string, needle: string): string[] {
  const bytes = Buffer.from(needle)
  return filesUnder(dir).filter((file) => {
    try {
      return readFileSync(file).includes(bytes)
    } catch {
      return false
    }
  })
}

test.setTimeout(180_000)

test.describe('electron-office-chat-ops-wiring', () => {
  let s: OpsSession

  test.beforeAll(async () => {
    s = await openOpsSession({ langEnv: 'zh_CN.UTF-8' })
  })

  test.afterAll(async () => {
    await s?.close()
  })

  test('① 工具审批读 live work.approvals[] 并调 approval-answer {id, choice}；answerable=false 与 reviewing 没有按钮', async () => {
    await expect(s.page.getByTestId('approval-who-ap-1')).toHaveText('Coder')
    await s.page.getByTestId('approval-allow-ap-1').click()
    await expect.poll(() => s.payloadsOf('approval-answer').length).toBe(1)
    expect(s.payloadsOf('approval-answer')[0]).toEqual({ id: 'ap-1', choice: 'allow' })
    await s.page.getByTestId('approval-reject-ap-1').click()
    await expect.poll(() => s.payloadsOf('approval-answer').length).toBe(2)
    expect(s.payloadsOf('approval-answer')[1]).toEqual({ id: 'ap-1', choice: 'reject' })
    await expect(s.page.getByTestId('approval-reviewing-ap-ro')).toHaveText('正在复核')
    await expect(s.page.getByTestId('approval-allow-ap-ro')).toHaveCount(0)
    await expect(s.page.getByTestId('approval-allow-ap-na')).toHaveCount(0)
    // 作答成功的画面不是空的：停靠区留下「已完成」行
    await expect(s.page.getByTestId('approval-done-item').filter({ hasText: 'run unit tests' })).toHaveCount(2)
  })

  test('② DSH 原生提问读 userQuestions[].questions[]，session-question-answer 的嵌套 answers 原样送达；session-question-dismiss 仅 blocking', async () => {
    await expect(s.page.getByTestId('question-who-uq-1')).toHaveText('Coder')
    await expect(s.page.getByTestId('question-submit-uq-1')).toBeDisabled()
    await s.page.getByTestId('question-opt-uq-1-qq-1-Yes').click()
    await expect(s.page.getByTestId('question-opt-uq-1-qq-1-Yes')).toHaveAttribute('aria-pressed', 'true')
    await s.page.getByTestId('question-submit-uq-1').click()
    await expect.poll(() => s.payloadsOf('session-question-answer').length).toBe(1)
    const first = s.payloadsOf('session-question-answer')[0]
    expect(first).toEqual({ sessionId: 'sess-bot-1', requestId: 'uq-1', answers: [{ id: 'qq-1', selected: ['Yes'] }] })
    // 嵌套对象没有被压成字符串
    expect(Array.isArray(first['answers'])).toBe(true)

    // 多选：选 A 与 C 后提交
    await s.page.getByTestId('question-opt-uq-2-qq-2-A').click()
    await s.page.getByTestId('question-opt-uq-2-qq-2-C').click()
    await s.page.getByTestId('question-submit-uq-2').click()
    await expect.poll(() => s.payloadsOf('session-question-answer').length).toBe(2)
    expect(s.payloadsOf('session-question-answer')[1]).toEqual({ sessionId: 'sess-bot-2', requestId: 'uq-2', answers: [{ id: 'qq-2', selected: ['A', 'C'] }] })

    // continued 的提问没有忽略；到期的限时提问只读
    await expect(s.page.getByTestId('question-dismiss-uq-2')).toHaveCount(0)
    await expect(s.page.getByTestId('question-expired-uq-3')).toBeVisible()
    await expect(s.page.getByTestId('question-submit-uq-3')).toHaveCount(0)

    // blocking 的提问可以忽略
    await s.page.getByTestId('question-dismiss-uq-1').click()
    await expect.poll(() => s.payloadsOf('session-question-dismiss').length).toBe(1)
    expect(s.payloadsOf('session-question-dismiss')[0]).toEqual({ sessionId: 'sess-bot-1', requestId: 'uq-1' })
  })

  test('③ 密钥请求：vault 密码框、ref/file 多行原样不带 scope、external 不提供值；哨兵在主进程输出、诊断日志、离线库、渲染页 console 四处 0 命中', async () => {
    const vault = s.page.getByTestId('secret-input-sec-vault')
    await expect(vault).toHaveAttribute('type', 'password')
    await vault.fill(SECRET_SENTINEL)
    await s.page.getByTestId('secret-submit-sec-vault').click()
    await expect.poll(() => s.payloadsOf('secret-set').length).toBe(1)
    expect(s.payloadsOf('secret-set')[0]).toEqual({ requestId: 'sec-vault', value: SECRET_SENTINEL })

    const refRaw = `line1\n${SECRET_SENTINEL}\n  `
    await expect(s.page.getByTestId('secret-input-sec-ref')).toHaveJSProperty('tagName', 'TEXTAREA')
    await s.page.getByTestId('secret-input-sec-ref').fill(refRaw)
    await s.page.getByTestId('secret-submit-sec-ref').click()
    await expect.poll(() => s.payloadsOf('secret-set').length).toBe(2)
    expect(s.payloadsOf('secret-set')[1]).toEqual({ requestId: 'sec-ref', value: refRaw })
    expect('scope' in s.payloadsOf('secret-set')[1]!).toBe(false)

    // file：不足 4 字符不可提交；合法值连同首尾空白与结尾换行原样提交
    const fileRaw = `  ${SECRET_SENTINEL}  \n`
    await s.page.getByTestId('secret-input-sec-file').fill('ab')
    await expect(s.page.getByTestId('secret-submit-sec-file')).toBeDisabled()
    await expect(s.page.getByTestId('secret-invalid-sec-file')).toBeVisible()
    await s.page.getByTestId('secret-input-sec-file').fill(fileRaw)
    await s.page.getByTestId('secret-submit-sec-file').click()
    await expect.poll(() => s.payloadsOf('secret-set').length).toBe(3)
    expect(s.payloadsOf('secret-set')[2]).toEqual({ requestId: 'sec-file', value: fileRaw })

    // allow 与 external：没有输入框，只能允许或取消
    await expect(s.page.getByTestId('secret-input-sec-allow')).toHaveCount(0)
    await s.page.getByTestId('secret-allow-sec-allow').click()
    await expect(s.page.getByTestId('secret-external-hint-sec-ext')).toBeVisible()
    await expect(s.page.getByTestId('secret-input-sec-ext')).toHaveCount(0)
    await s.page.getByTestId('secret-allow-sec-ext').click()
    await s.page.getByTestId('secret-cancel-sec-ext').click()
    await expect.poll(() => s.payloadsOf('secret-cancel').length).toBe(1)
    expect(s.payloadsOf('secret-allow')).toEqual([{ requestId: 'sec-allow' }, { requestId: 'sec-ext' }])
    expect(s.payloadsOf('secret-cancel')).toEqual([{ requestId: 'sec-ext' }])

    // 四处 grep 0 命中
    expect(s.mainStdout.join('')).not.toContain(SECRET_SENTINEL)
    expect(s.mainStderr.join('')).not.toContain(SECRET_SENTINEL)
    expect(s.consoleLogs.join('')).not.toContain(SECRET_SENTINEL)
    const dbPath = join(s.userDataDir, 'pixel-offline.sqlite')
    expect(existsSync(dbPath)).toBe(true)
    expect(readFileSync(dbPath).includes(Buffer.from(SECRET_SENTINEL))).toBe(false)
    const diagDir = join(s.userDataDir, 'diagnostics-queue')
    expect(existsSync(diagDir) ? filesContaining(diagDir, SECRET_SENTINEL) : []).toEqual([])
    // 兜底：整个 userData（除 Chromium 缓存目录）里也没有
    expect(filesContaining(s.userDataDir, SECRET_SENTINEL)).toEqual([])
  })

  test('④ 管控 5 端点（群内带真实 roomId、无工作不显示）、bot/stale 静默刷新、电脑操作、模型修复、连接器、学习、邮件', async () => {
    // 群内：停止群、按成员停止（带当前群真实 id）、恢复群接力
    await s.page.getByTestId('control-stop-room').click()
    await s.page.getByTestId('control-stop-member-bot-1').click()
    await s.page.getByTestId('control-resume-room-pause').click()
    await expect.poll(() => s.payloadsOf('resume-room-pause').length).toBe(1)
    expect(s.payloadsOf('stop-room-work')).toEqual([{ roomId: 'room-1' }])
    expect(s.payloadsOf('stop-member-work')).toEqual([{ roomId: 'room-1', botId: 'bot-1' }])
    expect(s.payloadsOf('resume-room-pause')).toEqual([{ roomId: 'room-1' }])

    // 暂停的工作：继续 / 取消；对已消失的项回 bot/stale → 只提示已变化，并静默补一次 state
    await s.page.getByTestId('control-resume-work-pw-1').click()
    await s.page.getByTestId('control-cancel-work-pw-1').click()
    await expect.poll(() => s.payloadsOf('cancel-work').length).toBe(1)
    expect(s.payloadsOf('resume-work')).toEqual([{ id: 'pw-1' }])
    expect(s.payloadsOf('cancel-work')).toEqual([{ id: 'pw-1' }])
    s.fake.markPausedStale('pw-gone')
    const stateBefore = s.fake.apiRequests.filter((r) => r.endpoint === 'state').length
    await s.page.getByTestId('control-resume-work-pw-gone').click()
    await expect(s.page.getByTestId('approval-notice')).toHaveText('该项已变化，已为你刷新')
    await expect(s.page.getByTestId('approval-error')).toHaveCount(0)
    await expect.poll(() => s.fake.apiRequests.filter((r) => r.endpoint === 'state').length).toBeGreaterThan(stateBefore)

    // 电脑操作：answer 键名（deny|once|always）与 computer-stop
    await s.page.getByTestId('computer-always-ask-1').click()
    await s.page.getByTestId('computer-deny-ask-1').click()
    await s.page.getByTestId('computer-once-ask-1').click()
    await expect.poll(() => s.payloadsOf('computer-app-answer').length).toBe(3)
    expect(s.payloadsOf('computer-app-answer')).toEqual([
      { id: 'ask-1', answer: 'always' },
      { id: 'ask-1', answer: 'deny' },
      { id: 'ask-1', answer: 'once' }
    ])
    await s.page.getByTestId('computer-active-bot-1').getByTestId('computer-stop-bot-1').click()
    await s.page.getByTestId('computer-ask-ask-1').getByTestId('computer-stop-bot-2').click()
    await expect.poll(() => s.payloadsOf('computer-stop').length).toBe(2)
    expect(s.payloadsOf('computer-stop')).toEqual([{ botId: 'bot-1' }, { botId: 'bot-2' }])

    // 模型修复：blocked → resume {botId}；溢出 → new-part {botId, sessionId}；会话丢失 → recover-session {botId}
    await s.page.getByTestId('recovery-resume-bot-2').click()
    await s.page.getByTestId('recovery-new-part-bot-1').click()
    await s.page.getByTestId('recovery-session-bot-3').click()
    await expect.poll(() => s.payloadsOf('recover-session').length).toBe(1)
    expect(s.payloadsOf('resume')).toEqual([{ botId: 'bot-2' }])
    expect(s.payloadsOf('new-part')).toEqual([{ botId: 'bot-1', sessionId: 'sess-bot-1' }])
    expect(s.payloadsOf('recover-session')).toEqual([{ botId: 'bot-3' }])

    // 连接器取消、学习审批、邮件发送确认（已发送的邮件没有按钮）
    await s.page.getByTestId('connector-cancel-con-1').click()
    await s.page.getByTestId('learning-approve-lr-1').click()
    await s.page.getByTestId('learning-reject-lr-2').click()
    await s.page.getByTestId('mail-send-ml-1').click()
    await expect.poll(() => s.payloadsOf('mail-send-answer').length).toBe(1)
    expect(s.payloadsOf('connector-request-cancel')).toEqual([{ requestId: 'con-1' }])
    expect(s.payloadsOf('learning-answer')).toEqual([
      { id: 'lr-1', approve: true },
      { id: 'lr-2', approve: false }
    ])
    expect(s.payloadsOf('mail-send-answer')).toEqual([{ requestId: 'ml-1', choice: 'send' }])
    await expect(s.page.getByTestId('mail-status-ml-2')).toHaveText('sent')
    await expect(s.page.getByTestId('mail-send-ml-2')).toHaveCount(0)

    // 没有在途工作也不暂停的会话不显示停止/暂停按钮；私聊里确有工作才显示，且 stop-member-work 不带 roomId
    await s.page.getByTestId('crumb-overview').click()
    await s.page.getByTestId('room-cell').nth(1).click()
    await expect(s.page.getByTestId('control-actions-card')).toHaveCount(0)
    await s.page.getByTestId('crumb-overview').click()
    await s.page.getByTestId('open-search').click()
    await s.page.getByTestId('search-input').fill('Runner')
    await s.page.getByTestId('search-hit').first().click()
    await expect(s.page.getByTestId('control-stop-member')).toHaveCount(0)
    await s.page.getByTestId('crumb-overview').click()
    await s.page.getByTestId('open-search').click()
    await s.page.getByTestId('search-input').fill('Helper')
    await s.page.getByTestId('search-hit').first().click()
    await s.page.getByTestId('control-stop-member').click()
    await expect.poll(() => s.payloadsOf('stop-member-work').length).toBe(2)
    expect(s.payloadsOf('stop-member-work')[1]).toEqual({ botId: 'bot-4' })

    // 回到 Ops Room 供后续用例使用
    await s.page.getByTestId('crumb-overview').click()
    await s.page.getByTestId('room-cell').first().click()
    await expect(s.page.getByTestId('pixel-chat')).toBeVisible()
  })

  test('⑨ 群聊看图调用 image { sessionId: roomId, attachmentId } 并打开放大灯箱', async () => {
    // 主进程会对各会话页内的图片做预取（electron-offline-first），image 请求不再只有点击产生的那一次。
    // 先等预取全部到齐再取基线：调度器（src/main/pixel-sync.ts 的 schedule/known）按目标去重（在途目标不重复入队；已完成的目标再次 schedule 会重新预取——团队数据更新 / 恢复在线会重新安排；失败按退避重试、最多 maxAttempts 次），
    // 等预取全部到齐、waitForApiQuiet() 静默之后，窗口内新增的 image 请求才只剩点击产生的那一份，可以恢复精确 toEqual（否则预取落进窗口时 toContainEqual 会假绿）。
    // 6 = 本夹具 4 个 bot + 2 个 room 共 6 个会话的图片预取目标；夹具会话数变化时同步改这个数。
    await expect
      .poll(() => new Set(s.payloadsOf('image').map((p) => p['sessionId'])).size, { timeout: 20_000 })
      .toBe(6)
    // 上面的轮询只保证 6 个会话各有过一次图片预取；再等后台请求整体静默，尾段的重发 / 追加才不会落进下面的窗口。
    await s.fake.waitForApiQuiet()
    const imageRequestsBefore = s.payloadsOf('image').length
    await s.page.getByTestId('chat-load-image-btn').first().click()
    await expect(s.page.getByTestId('rich-img-thumb').first()).toBeVisible()
    // 只数被测群聊（room-1）的新增 image 请求——断言关心的就是它；仍是精确 toEqual，静默成立时点击没发请求或多发都会红。
    expect(s.payloadsOf('image').slice(imageRequestsBefore).filter((p) => p['sessionId'] === 'room-1')).toEqual([{ sessionId: 'room-1', attachmentId: 'att-1' }])
    await s.page.getByTestId('rich-img-thumb').first().click()
    await expect(s.page.getByTestId('rich-img-lightbox')).toBeVisible()
    await s.page.getByTestId('rich-img-close').click()
    await expect(s.page.getByTestId('rich-img-lightbox')).toHaveCount(0)
  })

  test('⑥ 在线失败从不自动重发；离线态（webRequest.onBeforeRequest 取消请求）读缓存、入队并在恢复在线后按 FIFO 补发；离线搜索与清缓存界面可用', async () => {
    const dbPath = join(s.userDataDir, 'pixel-offline.sqlite')
    // Electron 主进程真实加载 node:sqlite 建库：userData 下、权限 0600、库内零 cookie
    expect(existsSync(dbPath)).toBe(true)
    expect(statSync(dbPath).mode & 0o777).toBe(0o600)
    expect(readFileSync(dbPath).includes(Buffer.from('dsh-auth='))).toBe(false)
    expect(readFileSync(dbPath).includes(Buffer.from('launch-token'))).toBe(false)

    // —— 在线失败从不自动重发 ——
    const sendsOf = (text: string) => s.fake.apiRequests.filter((r) => r.endpoint === 'send' && r.payload?.['text'] === text)
    s.fake.apiStatus(500)
    await s.page.getByTestId('chat-input').fill('online-fail-msg')
    await s.page.getByTestId('chat-send-btn').click()
    // 纯文字发送失败（pixel-office-chat-draft）：不留未发送行、不出重试入口，文字退回输入框成为草稿；应用从不自动重发
    await expect(s.page.getByTestId('chat-input')).toHaveValue('online-fail-msg')
    await expect(s.page.getByTestId('chat-retry-btn')).toHaveCount(0)
    await expect(s.page.locator('[data-testid="chat-outbox-row"]').filter({ hasText: 'online-fail-msg' })).toHaveCount(0)
    s.fake.apiStatus(null)
    // 恢复在线后的观察窗口用请求计数静默（waitForApiQuiet：默认约 1.5 秒 / 15 拍计数不变才返回），不用固定睡眠（fix-pixel-chat-ops-quiet-wait）
    await s.fake.waitForApiQuiet()
    expect(sendsOf('online-fail-msg')).toHaveLength(1)
    // 未编辑再次发送：只发送一次且复用原 requestId
    await s.page.getByTestId('chat-send-btn').click()
    await expect.poll(() => sendsOf('online-fail-msg').length).toBe(2)
    expect(sendsOf('online-fail-msg')[1]!.payload?.['requestId']).toBe(sendsOf('online-fail-msg')[0]!.payload?.['requestId'])
    await expect(s.page.getByTestId('chat-input')).toHaveValue('')

    // —— 离线模拟（带 --dsh-test-offline-sim 时暴露 offlineSetSimulated）：状态条与面包屑同时提示，场景无水印 ——
    const hasOfflineSim = await s.page.evaluate(
      () => typeof (window as unknown as { dshPixel?: { offlineSetSimulated?: unknown } }).dshPixel?.offlineSetSimulated === 'function'
    )
    expect(hasOfflineSim).toBe(true)
    const setOffline = (offline: boolean) =>
      s.page.evaluate((value) => (window as unknown as { dshPixel: { offlineSetSimulated(value: boolean): Promise<boolean> } }).dshPixel.offlineSetSimulated(value), offline)
    await setOffline(true)
    await expect(s.page.getByTestId('shell-offline-badge')).toBeVisible()
    await expect(s.page.getByTestId('crumb-offline')).toBeVisible()
    await expect(s.page.locator('[data-testid="floor-canvas"]')).toHaveAttribute('aria-label', /^(?!.*离线).*$/)
    await expect(s.page.locator('[data-testid*="watermark"], .pixel-watermark')).toHaveCount(0)

    // 离线时聊天读缓存：离开再回到 Ops Room，room-chat 请求被取消后用缓存应答顶上
    await s.page.getByTestId('crumb-overview').click()
    await s.page.getByTestId('room-cell').first().click()
    await expect(s.page.getByTestId('pixel-chat')).toBeVisible()
    await expect(s.page.locator('[data-testid="chat-msg-row"]').filter({ hasText: 'cached room message for offline search' })).toHaveCount(1)

    // 离线搜索与清缓存的界面入口
    await s.page.getByTestId('open-offline').click()
    await expect(s.page.getByTestId('offline-panel')).toBeVisible()
    await expect(s.page.getByTestId('offline-hint')).toBeVisible()
    await s.page.getByTestId('offline-search-input').fill('cached room')
    // 同一条缓存消息在去过的每个会话下各有一份索引，命中行标明来自哪个会话
    await expect(s.page.getByTestId('offline-hit').filter({ hasText: 'Ops Room' })).toHaveCount(1)
    await expect(s.page.getByTestId('offline-hit').first()).toContainText('cached room message for offline search')
    await s.page.keyboard.press('Escape')

    // 离线发送只入队，按先后顺序
    const queueTexts = async () =>
      (await s.page.evaluate(() => (window as unknown as { dshPixel: { offlineListQueue(): Promise<{ text: string }[]> } }).dshPixel.offlineListQueue())).map((item) => item.text)
    await s.page.getByTestId('chat-input').fill('offline-msg-1')
    await s.page.getByTestId('chat-send-btn').click()
    await s.page.getByTestId('chat-input').fill('offline-msg-2')
    await s.page.getByTestId('chat-send-btn').click()
    await expect(s.page.locator('[data-testid="chat-outbox-row"]').filter({ hasText: 'offline-msg-1' })).toContainText('离线排队中')
    await expect.poll(queueTexts).toEqual(['offline-msg-1', 'offline-msg-2'])
    await s.page.getByTestId('open-offline').click()
    await expect(s.page.getByTestId('offline-queue-item')).toHaveText(['offline-msg-1 · 排队中', 'offline-msg-2 · 排队中'])
    await s.page.keyboard.press('Escape')
    // 离线期间没有任何 send 打到远端
    expect(s.fake.apiRequests.filter((r) => r.endpoint === 'send' && String(r.payload?.['text']).startsWith('offline-msg'))).toEqual([])

    // 恢复在线：按 FIFO 补发到原会话，队列清空
    await setOffline(false)
    await expect(s.page.getByTestId('shell-offline-badge')).toHaveCount(0)
    await expect
      .poll(() =>
        s.fake.apiRequests
          .filter((r) => r.endpoint === 'send' && String(r.payload?.['text']).startsWith('offline-msg'))
          .map((r) => ({ text: r.payload?.['text'], sessionId: r.payload?.['sessionId'] }))
      )
      .toEqual([
        { text: 'offline-msg-1', sessionId: 'room-1' },
        { text: 'offline-msg-2', sessionId: 'room-1' }
      ])
    await expect.poll(queueTexts).toEqual([])

    // 清缓存改在离线模拟下验证：恢复在线后应用会在后台重读并按设计重建消息索引，
    // 那时断言「同一查询不再命中」是与后台重读赛跑；离线下没有后台重读，
    // 这里断言的才是「清缓存本身清掉了消息索引」。离线发送队列不受清缓存影响。
    await setOffline(true)
    await expect(s.page.getByTestId('shell-offline-badge')).toBeVisible()
    await s.page.getByTestId('open-offline').click()
    await expect(s.page.getByTestId('offline-queue-empty')).toBeVisible()
    await s.page.getByTestId('offline-clear-btn').click()
    await expect(s.page.getByTestId('offline-cleared')).toBeVisible()
    // 界面的 0 命中是弱断言：点清缓存时命中列表先被界面自己清空、新搜索又是异步的，不等搜索返回就能通过，
    // 「清缓存没删掉消息索引」时它仍然绿。所以直接问接口，确认索引真的被清掉了。
    expect(
      await s.page.evaluate(() => (window as unknown as { dshPixel: { offlineSearch(query: string): Promise<unknown[]> } }).dshPixel.offlineSearch('cached room'))
    ).toEqual([])
    await s.page.getByTestId('offline-search-input').fill('cached room ')
    await expect(s.page.getByTestId('offline-hit')).toHaveCount(0)
    // 清缓存只清读缓存与消息索引：离线发送队列不受影响，清完仍是空的
    await expect(s.page.getByTestId('offline-queue-empty')).toBeVisible()
    await setOffline(false)
    await expect(s.page.getByTestId('shell-offline-badge')).toHaveCount(0)
  })

  test('⑦ 静音开关：双语 aria-label 与键盘可达', async () => {
    const btn = s.page.getByTestId('sound-mute-btn')
    await expect(btn).toHaveAttribute('aria-pressed', 'false')
    await expect(btn).toHaveAttribute('aria-label', '静音')
    await btn.focus()
    await s.page.keyboard.press('Enter')
    await expect(btn).toHaveAttribute('aria-pressed', 'true')
    await expect(btn).toHaveAttribute('aria-label', '取消静音')
    await s.page.keyboard.press('Space')
    await expect(btn).toHaveAttribute('aria-pressed', 'false')
  })
})

test('②b 两类提问卡并存：userQuestions 与 state.questions 两键同时存在时两类卡都渲染——Bot ask_user 提问调 answer-question（嵌套 answer 原样）与 dismiss-question，DSH 原生提问照常走 session-question-answer', async () => {
  const s = await openOpsSession({
    langEnv: 'zh_CN.UTF-8',
    team: {
      ...OPS_TEAM,
      // 真实 0.4.7 实测：团队 Bot 只能用 ask_user，写入 state.questions{会话id→单卡}，与 userQuestions 并存
      questions: {
        'sess-bot-1': { id: 'aq-1', callId: 'call-ask-1', question: 'Ship the release tonight?', options: [{ label: 'Yes' }, { label: 'No' }], multiSelect: false, askedAt: NOW },
        'sess-bot-2': { id: 'aq-2', callId: 'call-ask-2', question: 'Which docs should I update?', detail: 'pick any', options: [{ label: 'A' }, { label: 'B' }], multiSelect: true, allowCustom: true, askedAt: NOW },
        'sess-bot-3': { id: 'aq-3', question: 'Handled in IM?', options: [{ label: 'Yes' }], multiSelect: false, askedAt: NOW, imWithheld: { reason: 'Answered in Lark', platform: 'lark' } }
      }
    }
  })
  try {
    // DSH 原生提问卡（userQuestions）照常渲染
    await expect(s.page.getByTestId('question-group-uq-1')).toBeVisible()
    // Bot ask_user 卡同时渲染，并按会话归属到 Bot——两键并存，互不降级
    await expect(s.page.getByTestId('ask-question-aq-1')).toContainText('Ship the release tonight?')
    await expect(s.page.getByTestId('ask-question-who-aq-1')).toHaveText('Coder')

    // 单选卡：点选项即作答；answer 是嵌套对象 {selected}，经 IPC 原样送达，没有被压成字符串
    await s.page.getByTestId('ask-question-opt-aq-1-Yes').click()
    await expect.poll(() => s.payloadsOf('answer-question').length).toBe(1)
    expect(s.payloadsOf('answer-question')[0]).toEqual({ sessionId: 'sess-bot-1', questionId: 'aq-1', answer: { selected: ['Yes'] } })
    expect(typeof s.payloadsOf('answer-question')[0]?.['answer']).toBe('object')

    // 多选 + 自由作答：先选后提交，selected 与 custom 原样送达
    await expect(s.page.getByTestId('ask-question-submit-aq-2')).toBeDisabled()
    await s.page.getByTestId('ask-question-opt-aq-2-B').click()
    await s.page.getByTestId('ask-question-opt-aq-2-A').click()
    await expect(s.page.getByTestId('ask-question-opt-aq-2-A')).toHaveAttribute('aria-pressed', 'true')
    await s.page.getByTestId('ask-question-custom-aq-2').fill('  also the README  ')
    await s.page.getByTestId('ask-question-submit-aq-2').click()
    await expect.poll(() => s.payloadsOf('answer-question').length).toBe(2)
    expect(s.payloadsOf('answer-question')[1]).toEqual({ sessionId: 'sess-bot-2', questionId: 'aq-2', answer: { selected: ['B', 'A'], custom: 'also the README' } })

    // 忽略
    await s.page.getByTestId('ask-question-dismiss-aq-1').click()
    await expect.poll(() => s.payloadsOf('dismiss-question')).toEqual([{ sessionId: 'sess-bot-1' }])

    // imWithheld 的卡只读
    await expect(s.page.getByTestId('ask-question-withheld-aq-3')).toContainText('Answered in Lark')
    await expect(s.page.getByTestId('ask-question-opt-aq-3-Yes')).toHaveCount(0)

    // DSH 原生提问仍走自己的端点，两类卡互不干扰
    await s.page.getByTestId('question-opt-uq-1-qq-1-Yes').click()
    await s.page.getByTestId('question-submit-uq-1').click()
    await expect.poll(() => s.payloadsOf('session-question-answer')).toEqual([{ sessionId: 'sess-bot-1', requestId: 'uq-1', answers: [{ id: 'qq-1', selected: ['Yes'] }] }])
  } finally {
    await s.close()
  }
})

test('⑤ 只读宿主下写入口全部禁用', async () => {
  const s = await openOpsSession({
    langEnv: 'zh_CN.UTF-8',
    readOnly: true,
    team: { ...OPS_TEAM, questions: { 'sess-bot-1': { id: 'aq-1', question: 'Ship the release tonight?', options: [{ label: 'Yes' }, { label: 'No' }], multiSelect: false, askedAt: NOW } } }
  })
  try {
    await expect(s.page.getByTestId('approval-readonly-hint')).toBeVisible()
    for (const testid of [
      'approval-allow-ap-1',
      'question-submit-uq-1',
      'ask-question-opt-aq-1-Yes',
      'ask-question-dismiss-aq-1',
      'secret-submit-sec-vault',
      'secret-cancel-sec-ext',
      'control-stop-room',
      'control-resume-work-pw-1',
      'computer-always-ask-1',
      'recovery-resume-bot-2',
      'connector-cancel-con-1',
      'learning-approve-lr-1',
      'mail-send-ml-1'
    ]) {
      await expect(s.page.getByTestId(testid), testid).toBeDisabled()
    }
    expect(
      s.fake.apiRequests.filter((r) => WRITE_ENDPOINTS.includes(r.endpoint ?? '') || r.path === '/api/file' || r.path.startsWith('/api/bot/upload'))
    ).toEqual([])
  } finally {
    await s.close()
  }
})

test('⑧ English 模式下全部新增界面无中文', async () => {
  const s = await openOpsSession({ langEnv: 'en_US.UTF-8' })
  try {
    const dockText = (await s.page.getByTestId('approval-dock').textContent()) ?? ''
    expect(dockText).not.toMatch(/[\u4e00-\u9fff]/)
    expect(dockText).toContain('Wants to use Terminal')
    expect(dockText).toContain('Reviewing')
    await expect(s.page.getByTestId('sound-mute-btn')).toHaveAttribute('aria-label', 'Mute sound')
    await s.page.getByTestId('sound-mute-btn').click()
    await expect(s.page.getByTestId('sound-mute-btn')).toHaveAttribute('aria-label', 'Unmute sound')
    await s.page.getByTestId('open-offline').click()
    const panelText = (await s.page.getByTestId('offline-panel').textContent()) ?? ''
    expect(panelText).not.toMatch(/[\u4e00-\u9fff]/)
    await s.page.keyboard.press('Escape')
    await s.page.evaluate(() => (window as unknown as { dshPixel: { offlineSetSimulated(value: boolean): Promise<boolean> } }).dshPixel.offlineSetSimulated(true))
    await expect(s.page.getByTestId('crumb-offline')).toHaveText('Offline')
    await expect(s.page.getByTestId('shell-offline-badge')).toHaveText('Offline')
  } finally {
    await s.close()
  }
})
