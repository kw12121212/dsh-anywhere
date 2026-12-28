import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { FakeDsh, VALID_TOKEN } from './fake-dsh'
import { seedPixelMode } from './pixel-mode'
import { installPixelDaylightClock } from './pixel-daylight-clock'

// 小镇公告栏（pixel-town-bulletin-board，MUST pixel-office-bulletin-board）：广场开放区顶行居中两格的公告板，
// 有待处理项时贴纸张；两格上一个可聚焦热区，化身走到相邻格出提示；浮层与 HUD「需要你」同一选择器、计数与排序，
// 点纸条与「需要你」条目共用同一跳转打开相同作答卡；只读宿主仍可查看并提示，纸条照常跳转、作答卡内的写入口由既有只读逻辑禁用。
// 夹具：平台组（room-1）的小甲 bot-alice 有一张可答复的工具审批卡；客服组（room-2）的小乙 bot-bob 有一张提问卡与一条密钥请求。
// 广场 5 格宽（x 0..4、y 6..11）：公告栏落在 (1,6) 与 (2,6)，化身出生在广场中心 (2,8)，正上方一格 (2,7) 与公告栏右半相邻。
// 期望位置按 bulletin-board 的位置公式手算：x = 0 + floor((5 − 2) / 2) = 1。
const PIXEL_URL = 'app://local/pixel.html'
const EVIDENCE_DIR = '/tmp/dnr-bulletin-board'
const ROOM1 = { x: 6, y: 0, width: 7, height: 8 }
const SPAWN = { x: 2, y: 8 }
const BOARD = { left: { x: 1, y: 6 }, right: { x: 2, y: 6 } }
const NOW = 1_761_000_000_000
/** 密钥请求条目里混进来的值：公告栏的纸条与整个 DOM 都不得出现它。 */
const SECRET_VALUE_SENTINEL = 'SENTINEL-SECRET-VALUE-7f3a'
/** 会改动远端状态的端点：只读宿主下全程不得出现。 */
const WRITE_ENDPOINTS = ['send', 'steer', 'approval-answer', 'session-question-answer', 'session-question-dismiss', 'secret-set', 'secret-allow', 'secret-cancel']

interface Cell {
  x: number
  y: number
}
interface CssRect {
  x: number
  y: number
  width: number
  height: number
}
interface WorldMap {
  r1: CssRect
  k: number
}
interface Saved {
  cell: Cell
  roomId: string | null
}
type Paper = { kind: string; chat: string; bot: string; label: string; text: string }

const bot = (id: string, name: string, sectionId: string): Record<string, unknown> => ({ id, name, role: '', color: null, capabilities: [], sessionId: `sess-${id.replace('bot-', '')}`, sectionId })
const APPROVAL = { id: 'ap-1', sessionId: 'sess-alice', botId: 'bot-alice', roomId: 'room-1', taskId: 'task-1', taskTitle: '构建应用', tool: 'bash', reason: '跑单元测试', detail: 'npm test', at: NOW, answerable: true }
const QUESTION = { id: 'uq-1', sessionId: 'sess-bob', callId: 'call-q1', kind: 'question', mode: 'blocking', at: NOW, questions: [{ id: 'qq-1', question: '现在发布吗？', options: [{ label: '是' }, { label: '否' }], multiSelect: false }] }
const SECRET = { id: 'sec-vault', callId: 'call-1', sessionId: 'sess-bob', name: 'API_TOKEN', purpose: 'Authenticate', kind: 'fill', status: 'pending', askedAt: NOW, value: SECRET_VALUE_SENTINEL }

/** 团队快照：三项待处理（小乙的提问、小甲的工具审批、小乙的密钥请求）；extra 覆盖任意键。 */
const teamWith = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  bots: [bot('bot-alice', '小甲', 'sec-alpha'), bot('bot-bob', '小乙', 'sec-beta')],
  sections: [
    { id: 'sec-alpha', name: '研发', collapsed: false },
    { id: 'sec-beta', name: '运营', collapsed: false }
  ],
  rooms: [
    { id: 'room-1', name: '平台组', members: ['bot-alice'], admin: 'bot-alice', mode: 'admin', sectionId: 'sec-alpha' },
    { id: 'room-2', name: '客服组', members: ['bot-bob'], admin: 'bot-bob', mode: 'admin', sectionId: 'sec-beta' }
  ],
  agents: [],
  work: { approvals: [APPROVAL] },
  userQuestions: [QUESTION],
  secretRequests: { 'bot-bob': [SECRET] },
  ...extra
})
const ENGLISH_NAMES: Record<string, unknown> = {
  bots: [bot('bot-alice', 'Alice', 'sec-alpha'), bot('bot-bob', 'Bob', 'sec-beta')],
  sections: [
    { id: 'sec-alpha', name: 'Engineering', collapsed: false },
    { id: 'sec-beta', name: 'Operations', collapsed: false }
  ],
  rooms: [
    { id: 'room-1', name: 'Platform', members: ['bot-alice'], admin: 'bot-alice', mode: 'admin', sectionId: 'sec-alpha' },
    { id: 'room-2', name: 'Support', members: ['bot-bob'], admin: 'bot-bob', mode: 'admin', sectionId: 'sec-beta' }
  ]
}

let userDataDir = ''
let fake: FakeDsh
let app: ElectronApplication | null = null
const pageErrors: string[] = []

test.beforeEach(() => {
  mkdirSync(EVIDENCE_DIR, { recursive: true })
  userDataDir = mkdtempSync(join(tmpdir(), 'dsh-anywhere-e2e-bulletin-'))
  seedPixelMode(userDataDir)
  fake = new FakeDsh()
  pageErrors.length = 0
  return fake.start()
})

test.afterEach(async () => {
  try {
    await app?.close()
  } catch {
    // 应用可能已在测试中退出。
  }
  app = null
  await fake.stop()
  rmSync(userDataDir, { recursive: true, force: true })
})

function launchEnv(lang: 'zh' | 'en'): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && key !== 'ELECTRON_RENDERER_URL') env[key] = value
  }
  env['XDG_CONFIG_HOME'] = userDataDir
  const locale = lang === 'en' ? 'en_US.UTF-8' : 'zh_CN.UTF-8'
  env['LANG'] = locale
  env['LC_ALL'] = locale
  return env
}

async function findPage(match: (url: string) => boolean): Promise<Page> {
  let found: Page | undefined
  await expect
    .poll(() => {
      found = app?.windows().find((p) => match(p.url()))
      return found !== undefined
    })
    .toBe(true)
  return found as Page
}

/** 到达在线并停在小镇全景；像素时钟冻结在春季白天。 */
async function townOnline(team: Record<string, unknown>, lang: 'zh' | 'en' = 'zh'): Promise<Page> {
  fake.setTeam(team as unknown as Parameters<FakeDsh['setTeam']>[0])
  const launched = await electron.launch({ args: ['.', `--user-data-dir=${userDataDir}`], env: launchEnv(lang), timeout: 30_000 })
  app = launched
  expect(realpathSync(await launched.evaluate(({ app: a }) => a.getPath('userData')))).toBe(realpathSync(userDataDir))
  const page = await findPage((url) => url === PIXEL_URL)
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await installPixelDaylightClock(page)
  await page.locator('button').first().click()
  const settings = await findPage((url) => url.includes('view=settings'))
  await settings.locator('#settings-url').fill(`${fake.baseURL}?token=${VALID_TOKEN}`)
  await settings.locator('#save').click()
  await expect(page.getByTestId('connection-status')).toHaveAttribute('data-status', 'online')
  await expect(page.getByTestId('town-canvas')).toBeVisible()
  await expect.poll(() => fake.openFeeds).toBe(1)
  await page.waitForTimeout(600) // 镜头落定
  return page
}

/** 场景热区的 CSS 像素矩形：位置由重绘回调写成内联 transform，宽高是内联 width / height。 */
async function hitRect(page: Page, kind: string, id: string): Promise<CssRect | null> {
  return page.evaluate(
    ([k, i]) => {
      const el = document.querySelector(`[data-testid="scene-hit-target"][data-hit-kind="${k}"][data-target-id="${i}"]`) as HTMLElement | null
      if (el === null) return null
      const style = el.style
      const match = /translate\(([-0-9.]+)px,\s*([-0-9.]+)px\)/.exec(style.transform)
      return { x: match === null ? 0 : Number.parseFloat(match[1]!), y: match === null ? 0 : Number.parseFloat(match[2]!), width: Number.parseFloat(style.width) || 0, height: Number.parseFloat(style.height) || 0 }
    },
    [kind, id] as const
  )
}

/** 小镇全景的换算基准：平台组热区（7 格宽）给出每源像素多少 CSS 像素。 */
async function worldMap(page: Page): Promise<WorldMap> {
  const hit: { rect: CssRect | null } = { rect: null }
  await expect
    .poll(async () => {
      hit.rect = await hitRect(page, 'room', 'room-1')
      return hit.rect !== null && hit.rect.width > 0
    }, { timeout: 5000, message: '找不到平台组的全景热区，无法换算世界坐标' })
    .toBe(true)
  const r1 = hit.rect as CssRect
  return { r1, k: r1.width / (ROOM1.width * 16) }
}

async function savedState(page: Page): Promise<Saved | null> {
  return page.evaluate(() => {
    const api = (window as unknown as { dshPixel: { getAvatarState: () => Promise<Saved | null> } }).dshPixel
    return api.getAvatarState()
  })
}
async function waitSaved(page: Page, cell: Cell, roomId: string | null): Promise<void> {
  await expect.poll(() => savedState(page), { timeout: 8000 }).toEqual({ cell, roomId })
}

const boardHit = (page: Page) => page.locator('[data-testid="scene-hit-target"][data-hit-kind="bulletin-board"]')
async function openBulletin(page: Page): Promise<void> {
  await boardHit(page).click()
  await expect(page.getByTestId('bulletin-panel')).toBeVisible()
}

/** 公告栏纸条：种类、跳转目标、村民与可读名称（按面板里的顺序）。 */
async function papers(page: Page): Promise<Paper[]> {
  return page.locator('[data-testid="bulletin-paper"]').evaluateAll((els) =>
    els.map((el) => ({
      kind: el.getAttribute('data-kind') ?? '',
      chat: el.getAttribute('data-chat-id') ?? '',
      bot: el.getAttribute('data-bot-id') ?? '',
      label: el.getAttribute('aria-label') ?? '',
      text: el.textContent ?? ''
    }))
  )
}
/** 「需要你」面板里的条目三元组（种类、跳转目标、村民）。 */
async function needsYouTriples(page: Page): Promise<string[][]> {
  await page.getByTestId('open-needsyou').click()
  await expect(page.getByTestId('needsyou-panel')).toBeVisible()
  return page.locator('[data-testid="needsyou-item"]').evaluateAll((els) => els.map((el) => [el.getAttribute('data-kind') ?? '', el.getAttribute('data-chat-id') ?? '', el.getAttribute('data-bot-id') ?? '']))
}
const writeCalls = (): unknown[] => fake.apiRequests.filter((r) => WRITE_ENDPOINTS.includes(r.endpoint ?? ''))
/** 点纸条会进入对应聊天（建筑内部视图里没有公告栏热区）：先经面包屑回到小镇全景，再打开公告栏。 */
async function backToTownAndOpen(page: Page): Promise<void> {
  await page.getByTestId('crumb-overview').click()
  await expect(page.getByTestId('town-canvas')).toBeVisible()
  await expect(boardHit(page)).toBeVisible()
  await openBulletin(page)
}

test.describe('小镇公告栏（pixel-bulletin-board）', () => {
  test('求助 ①：全景里公告栏热区可读名称含待处理总数；点开浮层后总数、纸条顺序与「需要你」逐项一致，纸条有村民名、头像位、种类图标加文字与摘要，密钥值不出现在 DOM', async () => {
    const page = await townOnline(teamWith())
    // 广场顶行居中两格画着贴纸张的公告栏：热区是两格宽一格高，位置与公告栏两格重合
    const map = await worldMap(page)
    const board = (await hitRect(page, 'bulletin-board', 'bulletin-board')) as CssRect | null
    expect(board).not.toBeNull()
    const boardBox = board as CssRect
    expect(boardBox.width).toBeCloseTo(boardBox.height * 2, 5)
    expect(boardBox.x).toBeCloseTo(map.r1.x + (BOARD.left.x - ROOM1.x) * 16 * map.k, 0)
    expect(boardBox.y).toBeCloseTo(map.r1.y + (BOARD.left.y - ROOM1.y) * 16 * map.k, 0)
    await expect(boardHit(page)).toHaveAttribute('aria-label', '公告栏，3 项待处理')

    await openBulletin(page)
    await expect(page.getByTestId('bulletin-panel')).toHaveAttribute('role', 'dialog')
    await expect(page.getByTestId('bulletin-total')).toHaveAttribute('data-total', '3')
    await expect(page.getByTestId('bulletin-total')).toHaveText('共 3 项求助')
    const list = await papers(page)
    expect(list.map((paper) => [paper.kind, paper.chat, paper.bot])).toEqual([
      ['question', 'room-2', 'bot-bob'],
      ['approval', 'room-1', 'bot-alice'],
      ['secret', 'room-2', 'bot-bob']
    ])
    expect(list[0]?.label).toBe('小乙的提问：现在发布吗？')
    expect(list[1]?.label).toBe('小甲的工具审批：bash')
    expect(list[2]?.label).toBe('小乙的密钥请求：API_TOKEN')
    for (const paper of await page.locator('[data-testid="bulletin-paper"]').all()) {
      await expect(paper.locator('.pixel-bulletin-paper__avatar[aria-hidden="true"]')).toHaveCount(1)
      await expect(paper.locator('svg.pixel-icon[aria-hidden="true"]')).toHaveCount(1)
    }
    expect(list.map((paper) => paper.text)).toEqual(['提问小乙现在发布吗？', '工具审批小甲bash', '密钥请求小乙API_TOKEN'])
    // 密钥值哨兵不在任何 DOM 文本与属性里
    expect((await page.content()).includes(SECRET_VALUE_SENTINEL)).toBe(false)
    await page.screenshot({ path: join(EVIDENCE_DIR, 'bulletin-panel.png') })

    // 与「需要你」面板逐项对照（同一时刻只开一个面板）
    const reference = await needsYouTriples(page)
    expect(reference).toEqual([
      ['question', 'room-2', 'bot-bob'],
      ['approval', 'room-1', 'bot-alice'],
      ['secret', 'room-2', 'bot-bob']
    ])
    await expect(page.getByTestId('needsyou-total')).toHaveText('共 3 项待处理')
    expect(pageErrors).toEqual([])
  })

  test('作答 ②：逐类点纸条打开与「需要你」相同的作答卡；对审批与提问作答后不做本地乐观改写，服务端推送后卡片消失、公告栏计数与纸条同步减少', async () => {
    test.setTimeout(90000)
    const page = await townOnline(teamWith())
    // 提问：点纸条打开小乙的聊天与提问卡
    await openBulletin(page)
    await page.locator('[data-testid="bulletin-paper"][data-kind="question"]').click()
    await expect(page.getByTestId('bulletin-panel')).toHaveCount(0)
    await expect(page.getByTestId('question-submit-uq-1')).toBeVisible()
    await expect(page.getByTestId('question-who-uq-1')).toHaveText('小乙')
    await page.screenshot({ path: join(EVIDENCE_DIR, 'bulletin-answer-card.png') })
    // 审批：回到全景再开公告栏，点纸条打开平台组聊天与小甲的审批卡（与从「需要你」条目进入是同一张卡）
    await backToTownAndOpen(page)
    await page.locator('[data-testid="bulletin-paper"][data-kind="approval"]').click()
    await expect(page.getByTestId('approval-allow-ap-1')).toBeVisible()
    await expect(page.getByTestId('approval-who-ap-1')).toHaveText('小甲')
    // 密钥：点纸条打开密钥卡，输入框不回显值
    await backToTownAndOpen(page)
    await page.locator('[data-testid="bulletin-paper"][data-kind="secret"]').click()
    await expect(page.getByTestId('secret-input-sec-vault')).toBeVisible()
    expect(await page.getByTestId('secret-input-sec-vault').inputValue()).toBe('')
    expect((await page.content()).includes(SECRET_VALUE_SENTINEL)).toBe(false)

    // 作答：先答审批（allow），再答提问（选「是」并提交）；端点负载与既有卡片一致
    await page.getByTestId('open-needsyou').click()
    await page.locator('[data-testid="needsyou-item"][data-kind="approval"]').click()
    await page.getByTestId('approval-allow-ap-1').click()
    await expect.poll(() => fake.apiRequests.filter((r) => r.endpoint === 'approval-answer').length).toBe(1)
    expect(fake.apiRequests.find((r) => r.endpoint === 'approval-answer')?.payload).toEqual({ id: 'ap-1', choice: 'allow' })
    await backToTownAndOpen(page)
    await page.locator('[data-testid="bulletin-paper"][data-kind="question"]').click()
    await page.getByTestId('question-opt-uq-1-qq-1-是').click()
    await page.getByTestId('question-submit-uq-1').click()
    await expect.poll(() => fake.apiRequests.filter((r) => r.endpoint === 'session-question-answer').length).toBe(1)
    expect(fake.apiRequests.find((r) => r.endpoint === 'session-question-answer')?.payload).toEqual({ sessionId: 'sess-bob', requestId: 'uq-1', answers: [{ id: 'qq-1', selected: ['是'] }] })
    // 不做本地乐观改写：作答后公告栏仍是 3 项，纸条还在
    await backToTownAndOpen(page)
    await expect(page.getByTestId('bulletin-total')).toHaveAttribute('data-total', '3')
    expect(await papers(page)).toHaveLength(3)

    // 服务端推送最新团队快照：审批与提问已处理，只剩密钥请求
    fake.setTeam(teamWith({ work: { approvals: [] }, userQuestions: [] }) as unknown as Parameters<FakeDsh['setTeam']>[0])
    await expect(page.getByTestId('bulletin-total')).toHaveAttribute('data-total', '1')
    const after = await papers(page)
    expect(after.map((paper) => paper.kind)).toEqual(['secret'])
    await expect(boardHit(page)).toHaveAttribute('aria-label', '公告栏，1 项待处理')
    expect(pageErrors).toEqual([])
  })

  test('走近 ③：化身走到公告栏相邻格显示「查看公告栏」，Enter 打开浮层、化身不动；键盘 Tab 聚焦公告栏热区按 Enter 打开、Escape 关闭并把焦点还给热区', async () => {
    const page = await townOnline(teamWith())
    const map = await worldMap(page)
    expect(await savedState(page)).toBeNull() // 未保存状态：出生在广场中心，走第一步才保存
    await page.keyboard.press('ArrowUp')
    await waitSaved(page, { x: SPAWN.x, y: SPAWN.y - 1 }, null) // (2,7)：公告栏右半正下方
    const prompt = page.getByTestId('avatar-prompt')
    await expect(prompt).toHaveText('查看公告栏')
    await expect(prompt).toHaveAttribute('aria-hidden', 'true')
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('bulletin-panel')).toBeVisible()
    expect(await savedState(page)).toEqual({ cell: { x: SPAWN.x, y: SPAWN.y - 1 }, roomId: null })
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('bulletin-panel')).toHaveCount(0)

    // 只用键盘：从面包屑的「小镇」起按 Tab，落到公告栏热区
    await page.getByTestId('crumb-overview').focus()
    let focused = ''
    for (let i = 0; i < 24 && !focused.startsWith('bulletin-board'); i++) {
      await page.keyboard.press('Tab')
      focused = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null
        const kind = el?.getAttribute('data-hit-kind')
        return kind === null || kind === undefined ? '' : `${kind}:${el?.getAttribute('data-target-id') ?? ''}`
      })
    }
    expect(focused).toBe('bulletin-board:bulletin-board')
    const hit = boardHit(page)
    await expect(hit).toBeFocused()
    await expect(hit).toHaveAttribute('aria-label', '公告栏，3 项待处理')
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('bulletin-panel')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('bulletin-panel')).toHaveCount(0)
    await expect(hit).toBeFocused()
    // 公告栏两格的画面里能看到木框色（家具基色）与纸色（墙浅色）：贴纸张公告板确实画在广场上
    const colors = await page.evaluate(
      ([r1, k]) => {
        const canvas = document.querySelector('[data-testid="town-canvas"]') as HTMLCanvasElement
        const ctx = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D
        const dpr = window.devicePixelRatio || 1
        const data = ctx.getImageData(Math.round(r1.x * dpr), Math.round(r1.y * dpr), Math.round(r1.width * dpr), Math.round(r1.height * dpr)).data
        const seen = new Set<string>()
        for (let i = 0; i < data.length; i += 4) seen.add(`${data[i]!.toString(16).padStart(2, '0')}${data[i + 1]!.toString(16).padStart(2, '0')}${data[i + 2]!.toString(16).padStart(2, '0')}`)
        return [...seen]
      },
      // 公告栏两格的世界像素矩形：左上角在世界 (16, 96)，换算到画布（r1 是世界 (96, 0) 在画布上的位置）
      [{ x: map.r1.x + (BOARD.left.x - ROOM1.x) * 16 * map.k, y: map.r1.y + (BOARD.left.y - ROOM1.y) * 16 * map.k, width: 32 * map.k, height: 16 * map.k }, map.k] as const
    )
    expect(colors).toContain('a66b48') // 家具基色：公告板木框
    expect(colors).toContain('e6e1d6') // 墙浅色：纸张
    expect(pageErrors).toEqual([])
  })

  test('只读 ④：只读宿主下公告栏显示「此 DSH 为只读」；纸条照常可点并跳转到对应聊天，作答卡内的作答按钮禁用，全程没有写端点调用', async () => {
    const page = await townOnline(teamWith({ readOnly: true }))
    await openBulletin(page)
    await expect(page.getByTestId('bulletin-readonly-hint')).toHaveText('此 DSH 为只读')
    for (const paper of await page.locator('[data-testid="bulletin-paper"]').all()) await expect(paper).toBeEnabled()
    await page.screenshot({ path: join(EVIDENCE_DIR, 'bulletin-readonly.png') })
    // 审批纸条：跳到平台组，审批卡的按钮禁用
    await page.locator('[data-testid="bulletin-paper"][data-kind="approval"]').click()
    await expect(page.getByTestId('approval-allow-ap-1')).toBeDisabled()
    await expect(page.getByTestId('approval-reject-ap-1')).toBeDisabled()
    await expect(page.getByTestId('approval-readonly-hint')).toBeVisible()
    // 提问纸条：跳到客服组，提问卡的提交禁用
    await backToTownAndOpen(page)
    await page.locator('[data-testid="bulletin-paper"][data-kind="question"]').click()
    await expect(page.getByTestId('question-submit-uq-1')).toBeDisabled()
    // 密钥纸条：密钥卡的提交禁用
    await backToTownAndOpen(page)
    await page.locator('[data-testid="bulletin-paper"][data-kind="secret"]').click()
    await expect(page.getByTestId('secret-submit-sec-vault')).toBeDisabled()
    expect(writeCalls()).toEqual([])
    expect(pageErrors).toEqual([])
  })

  test('English ⑤：公告栏热区可读名称、标题、总数、种类文字与纸条的可读名称没有未本地化中文', async () => {
    const page = await townOnline(teamWith(ENGLISH_NAMES), 'en')
    await expect(boardHit(page)).toHaveAttribute('aria-label', 'Bulletin board, 3 pending items')
    await openBulletin(page)
    const panel = page.getByTestId('bulletin-panel')
    await expect(panel).toHaveAttribute('aria-label', 'Bulletin board')
    await expect(page.getByTestId('bulletin-total')).toHaveText('3 requests')
    const list = await papers(page)
    expect(list.map((paper) => paper.label)).toEqual([
      'Question from Bob: 现在发布吗？',
      'Tool approval from Alice: bash',
      'Secret request from Bob: API_TOKEN'
    ])
    // 团队数据里的名字、提问正文与工具名是数据不翻译：剔除后再查界面文案
    const dataNames = ['Alice', 'Bob', 'API_TOKEN', '现在发布吗？', 'bash']
    let rest = (await panel.textContent()) ?? ''
    for (const name of dataNames) rest = rest.split(name).join('')
    expect(/[\u4e00-\u9fff]+/.exec(rest)?.[0] ?? null, '面板里有未本地化中文').toBeNull()
    await page.screenshot({ path: join(EVIDENCE_DIR, 'bulletin-english.png') })
    expect(pageErrors).toEqual([])
  })
})
