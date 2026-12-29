import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { FakeDsh, VALID_TOKEN } from './fake-dsh'
import { seedPixelMode } from './pixel-mode'
import { installPixelDaylightClock } from './pixel-daylight-clock'

// 村民好感度（pixel-town-friendship）：每个 Bot 的心数只读本机账本推算（每任务 2 点、每往来日 1 点、每 10 点 1 心、封顶 10 心），
// 成员面板的村民名片与 Bot 私聊对话框标题区显示心数，固定家工位旁按心数档位累计出现装饰（2 心绿植 / 4 心相框 / 6 心台灯 / 8 心奖杯 / 10 心地毯）。
// 五条：① 同住一间的三个 Bot 心数不同（Alice 4 心、Bob 10 心、Carol 0 心对照）时成员名片的心数、两行与说明，原成员按钮可用；
// ② 减少动态效果与 quiet 下工位旁装饰仍画出来（画布像素只在该 Bot 工位旁变化、0 心对照不变），账本推送跨档后装饰更新；
// ③ Bot 私聊标题区有心数、群聊没有；④ 只读宿主照常显示且全程零写端点；⑤ English 无 CJK。宿主时区固定 Asia/Shanghai。
const PIXEL_URL = 'app://local/pixel.html'
const ZONE = 'Asia/Shanghai'
const EVIDENCE_DIR = '/tmp/dnr-town-friendship'
const LEDGER_PREFIX = 'dsh.pixel.townLedger.'
const WRITE_ENDPOINTS = ['send', 'steer', 'schedule-create', 'schedule-pause', 'schedule-delete', 'approval-answer', 'session-question-answer', 'secret-set', 'room-todo', 'task-cancel', 'task-note']
const nowMs = Date.now()

const bot = (id: string, name: string, sectionId: string): Record<string, unknown> => ({ id, name, role: '', color: null, capabilities: [], sessionId: `sess-${id.replace('bot-', '')}`, sectionId, tasks: [] })
const room = (id: string, name: string, sectionId: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ id, name, members: [], admin: null, mode: 'admin', sectionId, ...extra })
/** 同住 room-1 的三个 Bot 各带 count 个 done 任务（每个 2 点、每 10 点 1 心）：Alice 20 个 = 4 心、Bob 50 个 = 10 心、Carol 0 个 = 0 心对照。 */
function friendTeam(alice: number, bob: number, extra: Record<string, unknown> = {}): Record<string, unknown> {
  const tasks: Record<string, unknown> = {}
  for (const [prefix, botId, count] of [['a', 'bot-alice', alice], ['b', 'bot-bob', bob]] as const) {
    for (let index = 0; index < count; index += 1) {
      const id = `t-done-${prefix}${String(index).padStart(4, '0')}`
      tasks[id] = { id, status: 'done', botId, updatedAt: nowMs, goal: `Goal ${prefix}${index}`, summary: `Summary ${prefix}${index}` }
    }
  }
  return {
    bots: [bot('bot-alice', 'Alice', 'sec-alpha'), bot('bot-bob', 'Bob', 'sec-alpha'), bot('bot-carol', 'Carol', 'sec-alpha')],
    sections: [{ id: 'sec-alpha', name: '研发', collapsed: false }],
    rooms: [room('room-1', '平台组', 'sec-alpha', { members: ['bot-alice', 'bot-bob', 'bot-carol'], admin: 'bot-alice', tasks }), room('room-2', '客服组', 'sec-alpha')],
    agents: [],
    ...extra
  }
}

interface LedgerCache {
  ledger: { totalCompleted: number; byBot: Record<string, { completed: number; interactionDays: number }> }
}
/** 小人热区在画布内的 CSS 矩形（1 格宽 = 热区宽）。 */
interface Box {
  left: number
  top: number
  width: number
  height: number
}
interface Diff {
  total: number
  inside: Record<string, number>
  outside: number
  box: { left: number; top: number; right: number; bottom: number } | null
}

let userDataDir = ''
let fake: FakeDsh
let app: ElectronApplication | null = null
const pageErrors: string[] = []

test.beforeEach(() => {
  userDataDir = mkdtempSync(join(tmpdir(), 'dsh-anywhere-e2e-town-friendship-'))
  mkdirSync(EVIDENCE_DIR, { recursive: true })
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
  expect(pageErrors).toEqual([])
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
  env['TZ'] = ZONE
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

async function launch(lang: 'zh' | 'en' = 'zh'): Promise<void> {
  const launched = await electron.launch({ args: ['.', `--user-data-dir=${userDataDir}`], env: launchEnv(lang), timeout: 30_000 })
  app = launched
  expect(realpathSync(await launched.evaluate(({ app: a }) => a.getPath('userData')))).toBe(realpathSync(userDataDir))
}

async function settle(page: Page): Promise<void> {
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await installPixelDaylightClock(page, new Date(nowMs).toISOString())
  await expect(page.getByTestId('connection-status')).toHaveAttribute('data-status', 'online')
  await expect(page.getByTestId('town-canvas')).toBeVisible()
  await expect.poll(() => fake.openFeeds).toBeGreaterThan(0)
}

/** 首次启动：保存带 token 的地址，到在线并停在小镇全景。 */
async function townOnline(team: Record<string, unknown>, lang: 'zh' | 'en' = 'zh'): Promise<Page> {
  fake.setTeam(team as unknown as Parameters<FakeDsh['setTeam']>[0])
  await launch(lang)
  const page = await findPage((url) => url === PIXEL_URL)
  await page.locator('button').first().click()
  const settings = await findPage((url) => url.includes('view=settings'))
  await settings.locator('#settings-url').fill(`${fake.baseURL}?token=${VALID_TOKEN}`)
  await settings.locator('#save').click()
  await settle(page)
  return page
}

const hit = (page: Page, kind: string, id?: string) => page.locator(`[data-testid="scene-hit-target"][data-hit-kind="${kind}"]${id === undefined ? '' : `[data-target-id="${id}"]`}`)
const card = (page: Page, botId: string) => page.locator(`[data-testid="member-card"][data-bot-id="${botId}"]`)
const CANVAS = '[data-testid="town-canvas"], [data-testid="floor-canvas"]'

/** 等画面静止。 */
async function still(page: Page): Promise<void> {
  await expect(page.locator(CANVAS).first()).toBeVisible()
  await page.waitForTimeout(400)
}

/** 从小镇全景进 room-1（成员名牌与三个小人热区都在房间内）。 */
async function enterRoom(page: Page): Promise<void> {
  await hit(page, 'room', 'room-1').click()
  await expect(page.getByTestId('floor-view')).toHaveAttribute('data-level', 'room')
  await still(page)
}

const hostIdOf = (baseURL: string): string => createHash('sha256').update(new URL(baseURL).origin, 'utf8').digest('hex')
async function readLedger(page: Page): Promise<LedgerCache | null> {
  const raw = await page.evaluate((key) => localStorage.getItem(key), `${LEDGER_PREFIX}${hostIdOf(fake.baseURL)}`)
  return raw === null ? null : (JSON.parse(raw) as LedgerCache)
}
/** 等账本里每个 Bot 的完成任务数落定（团队推送后 PixelShell 重算并写缓存）。 */
async function waitLedger(page: Page, expected: Record<string, number>): Promise<void> {
  await expect
    .poll(
      async () => {
        const cache = await readLedger(page)
        if (cache === null) return false
        return Object.entries(expected).every(([botId, completed]) => cache.ledger.byBot[botId]?.completed === completed)
      },
      { timeout: 10_000 }
    )
    .toBe(true)
}

/** 等账本缓存写入且夹具里的三个 Bot 都还没有条目（账本只为有完成任务或往来日的 Bot 建条目；usage 样例里其它 owner 的条目不算）。 */
async function waitLedgerEmpty(page: Page): Promise<void> {
  const fixtures = ['bot-alice', 'bot-bob', 'bot-carol']
  await expect
    .poll(async () => {
      const cache = await readLedger(page)
      return cache !== null && fixtures.every((botId) => cache.ledger.byBot[botId] === undefined)
    }, { timeout: 10_000 })
    .toBe(true)
}

/** 三个小人的热区在画布内的 CSS 矩形。 */
async function hitBoxes(page: Page): Promise<Record<string, Box>> {
  return page.evaluate(
    (canvasSelector) => {
      const canvas = document.querySelector(canvasSelector) as HTMLCanvasElement
      const origin = canvas.getBoundingClientRect()
      const out: Record<string, { left: number; top: number; width: number; height: number }> = {}
      for (const el of document.querySelectorAll<HTMLElement>('[data-testid="scene-hit-target"][data-hit-kind="bot"]')) {
        const r = el.getBoundingClientRect()
        out[el.dataset.targetId ?? ''] = { left: r.left - origin.left, top: r.top - origin.top, width: r.width, height: r.height }
      }
      return out
    },
    CANVAS
  )
}
/** 记下当前画布位图，作为之后装饰差异的基线。 */
async function rememberCanvas(page: Page): Promise<void> {
  await page.evaluate((canvasSelector) => {
    const canvas = document.querySelector(canvasSelector) as HTMLCanvasElement
    const ctx = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D
    const store = window as unknown as { __friendBase?: Uint8ClampedArray }
    store.__friendBase = ctx.getImageData(0, 0, canvas.width, canvas.height).data
  }, CANVAS)
}
/**
 * 当前画布与基线的差异像素：总数、落在每个小人「工位旁邻域」里的数量、邻域之外的数量。
 * 小人热区是身体框，脚踩在工位格的底边：工位格 = 身体框底边那一格；邻域取工位格及其下三格、工位列与右邻列（水平不外扩，相邻 Bot 的邻域互不重叠），
 * 盖住绿植 / 相框（下方两格）、台灯 / 奖杯（下方三格）与地毯在工位格两侧露出的部分。
 */
async function canvasDiff(page: Page, boxes: Record<string, Box>): Promise<Diff> {
  return page.evaluate(
    ({ canvasSelector, boxes }) => {
      const canvas = document.querySelector(canvasSelector) as HTMLCanvasElement
      const ctx = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D
      const base = (window as unknown as { __friendBase?: Uint8ClampedArray }).__friendBase
      if (base === undefined) throw new Error('no baseline')
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data
      const dpr = canvas.width / canvas.getBoundingClientRect().width
      const neighborhoods = Object.entries(boxes).map(([botId, box]) => {
        const w = box.width
        return {
          botId,
          left: box.left * dpr,
          right: (box.left + 2 * w) * dpr,
          top: (box.top + box.height - w - 4) * dpr,
          bottom: (box.top + box.height + 3.5 * w) * dpr
        }
      })
      const inside: Record<string, number> = {}
      let total = 0
      let outside = 0
      let left = Number.POSITIVE_INFINITY
      let top = Number.POSITIVE_INFINITY
      let right = Number.NEGATIVE_INFINITY
      let bottom = Number.NEGATIVE_INFINITY
      for (let index = 0; index < data.length; index += 4) {
        if (data[index] === base[index] && data[index + 1] === base[index + 1] && data[index + 2] === base[index + 2] && data[index + 3] === base[index + 3]) continue
        const x = (index / 4) % canvas.width
        const y = Math.floor(index / 4 / canvas.width)
        total += 1
        if (x < left) left = x
        if (x > right) right = x
        if (y < top) top = y
        if (y > bottom) bottom = y
        let hitAny = false
        for (const n of neighborhoods) {
          if (x >= n.left && x <= n.right && y >= n.top && y <= n.bottom) {
            inside[n.botId] = (inside[n.botId] ?? 0) + 1
            hitAny = true
          }
        }
        if (!hitAny) outside += 1
      }
      return { total, inside, outside, box: total === 0 ? null : { left, top, right, bottom } }
    },
    { canvasSelector: CANVAS, boxes }
  )
}

const writeCalls = (): unknown[] => fake.apiRequests.filter((r) => WRITE_ENDPOINTS.includes(r.endpoint ?? ''))
const cjk = /[\u3400-\u9fff\uf900-\ufaff]/

test('①成员名片：同住一间的三个 Bot 心数不同时，名片显示 n/10（role=img 与可读名称）、两行计数与本机推算说明，原成员按钮仍可点', async () => {
  const page = await townOnline(friendTeam(20, 50))
  await enterRoom(page)
  await waitLedger(page, { 'bot-alice': 20, 'bot-bob': 50 })
  await hit(page, 'member-nameplate').click()
  await expect(page.getByTestId('room-members-view')).toBeVisible()
  await expect(page.getByTestId('room-members-view')).toContainText('Carol')
  // [botId, 心数, 一起完成的任务]
  const expected: ReadonlyArray<readonly [string, string, string]> = [
    ['bot-alice', '4', '一起完成的任务：20'],
    ['bot-bob', '10', '一起完成的任务：50'],
    ['bot-carol', '0', '一起完成的任务：0']
  ]
  for (const [botId, hearts, completed] of expected) {
    const item = card(page, botId)
    await expect(item).toHaveAttribute('data-hearts', hearts)
    await expect(item).toHaveClass(/pixel-member-card/)
    await expect(item.getByTestId('member-hearts')).toHaveText(`${hearts}/10`)
    await expect(item.getByTestId('member-hearts')).toHaveAttribute('role', 'img')
    await expect(item.getByTestId('member-hearts')).toHaveAttribute('aria-label', `好感度：${hearts}/10 颗心`)
    await expect(item.getByTestId('member-completed')).toHaveText(completed)
    await expect(item.getByTestId('member-interaction-days')).toHaveText('来往天数：0')
    await expect(item.getByTestId('member-local-note')).toHaveText('数值来自本机推算')
    // 名片里只有原来的成员按钮能获得焦点；心数、两行与说明都不是可聚焦元素
    expect(await item.evaluate((el) => el.querySelectorAll('button, a, input, select, textarea, [tabindex]').length), botId).toBe(1)
    await expect(item.locator('button')).toContainText(botId === 'bot-alice' ? 'Alice · ' : botId === 'bot-bob' ? 'Bob · ' : 'Carol · ')
  }
  await page.screenshot({ path: join(EVIDENCE_DIR, 'member-panel.png') })

  // ③ 点原成员按钮进 Alice 的私聊：对话框标题区在标题之后出现心数；回到群聊后没有
  await card(page, 'bot-alice').locator('button').click()
  await expect(page.getByTestId('room-objects-panel')).toHaveCount(0)
  await expect(page.getByTestId('crumb-room')).toHaveText('Alice')
  await expect(page.locator('.pixel-chat-dialog__title')).toHaveText('Alice')
  const hearts = page.getByTestId('chat-hearts')
  await expect(hearts).toHaveCount(1)
  await expect(hearts).toHaveText('4/10')
  await expect(hearts).toHaveAttribute('role', 'img')
  await expect(hearts).toHaveAttribute('aria-label', '好感度：4/10 颗心')
  expect(await hearts.evaluate((el) => el.tagName)).toBe('SPAN')
  expect(await hearts.evaluate((el) => (el.compareDocumentPosition(document.querySelector('.pixel-chat-dialog__title') as Node) & Node.DOCUMENT_POSITION_PRECEDING) !== 0)).toBe(true)
  expect(await hearts.evaluate((el) => el.closest('.pixel-chat-dialog__header') !== null)).toBe(true)
  expect(await hearts.evaluate((el) => el.matches('button, a, input, [tabindex]'))).toBe(false)
  await page.screenshot({ path: join(EVIDENCE_DIR, 'chat-title-hearts.png') })
  await page.getByTestId('crumb-overview').click()
  await expect(page.getByTestId('overview')).toBeVisible()
  await still(page)
  await hit(page, 'room', 'room-1').click()
  await expect(page.getByTestId('floor-view')).toHaveAttribute('data-level', 'room')
  await expect(page.locator('.pixel-chat-dialog__title')).toHaveText('平台组 · 3 名成员')
  await expect(page.getByTestId('chat-hearts')).toHaveCount(0)
  expect(writeCalls()).toEqual([])
})

test('②工位旁装饰：减少动态效果与 quiet 下，账本落定后装饰画在各 Bot 的固定家工位旁（0 心对照不变）；推送跨档后装饰更新；小镇全景不为房间里的 Bot 画装饰', async () => {
  // 以全 0 心启动：三个 Bot 的工位旁都没有装饰
  const page = await townOnline(friendTeam(0, 0, { prefs: { motion: 'quiet' } }))
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await enterRoom(page)
  await waitLedgerEmpty(page)
  const boxes = await hitBoxes(page)
  expect(Object.keys(boxes).sort()).toEqual(['bot-alice', 'bot-bob', 'bot-carol'])
  await rememberCanvas(page)
  // 推送：Alice 4 心（绿植 + 相框）、Bob 10 心（五档）、Carol 0 心
  fake.setTeam(friendTeam(20, 50, { prefs: { motion: 'quiet' } }) as unknown as Parameters<FakeDsh['setTeam']>[0])
  await waitLedger(page, { 'bot-alice': 20, 'bot-bob': 50 })
  await expect.poll(async () => (await canvasDiff(page, boxes)).total, { timeout: 10_000 }).toBeGreaterThan(50)
  await still(page)
  const first = await canvasDiff(page, boxes)
  // 变化只落在 Alice 与 Bob 的工位旁；Carol 0 心没有装饰，邻域内零变化，邻域外也零变化
  expect(first.outside).toBe(0)
  expect(first.inside['bot-alice']).toBeGreaterThan(100)
  expect(first.inside['bot-bob']).toBeGreaterThan(first.inside['bot-alice'] ?? 0)
  expect(first.inside['bot-carol'] ?? 0).toBe(0)
  await page.screenshot({ path: join(EVIDENCE_DIR, 'room-decorations.png') })
  // 跨档：Alice 推到 8 心（40 个任务 = 80 点，新增台灯与奖杯两档）→ 她的工位旁再出现变化，Bob 与 Carol 不变
  await rememberCanvas(page)
  fake.setTeam(friendTeam(40, 50, { prefs: { motion: 'quiet' } }) as unknown as Parameters<FakeDsh['setTeam']>[0])
  await waitLedger(page, { 'bot-alice': 40 })
  await expect.poll(async () => (await canvasDiff(page, boxes)).inside['bot-alice'] ?? 0, { timeout: 10_000 }).toBeGreaterThan(10)
  await still(page)
  const second = await canvasDiff(page, boxes)
  expect(second.outside).toBe(0)
  expect(second.inside['bot-bob'] ?? 0).toBe(0)
  expect(second.inside['bot-carol'] ?? 0).toBe(0)
  // 小镇全景只画开放区成员的装饰：房间里三个 Bot 的装饰不出现在全景（推送前后全景在同样的静止画面下逐像素一致）
  await page.getByTestId('crumb-overview').click()
  await expect(page.getByTestId('overview')).toBeVisible()
  await still(page)
  await rememberCanvas(page)
  // Alice 8 → 9 心（45 个任务 = 90 点）跨档：心数表变了，全景请求重绘，但她与 Bob、Carol 都在房间里，全景画面不变。
  // 累计数只到 95：不跨小镇发展的项目门槛（100 解锁广场花坛会改变全景画面）
  fake.setTeam(friendTeam(45, 50, { prefs: { motion: 'quiet' } }) as unknown as Parameters<FakeDsh['setTeam']>[0])
  await waitLedger(page, { 'bot-alice': 45, 'bot-bob': 50 })
  await still(page)
  await page.waitForTimeout(600)
  const overviewDiff = await page.evaluate(
    (canvasSelector) => {
      const canvas = document.querySelector(canvasSelector) as HTMLCanvasElement
      const ctx = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D
      const base = (window as unknown as { __friendBase?: Uint8ClampedArray }).__friendBase
      if (base === undefined) throw new Error('no baseline')
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data
      let diff = 0
      for (let index = 0; index < data.length; index += 4) {
        if (data[index] !== base[index] || data[index + 1] !== base[index + 1] || data[index + 2] !== base[index + 2] || data[index + 3] !== base[index + 3]) diff += 1
      }
      return diff
    },
    CANVAS
  )
  expect(overviewDiff).toBe(0)
})

test('④只读宿主：成员面板与 Bot 私聊照常打开、名片与标题心数照常显示，全程零写端点调用', async () => {
  const page = await townOnline(friendTeam(20, 50, { readOnly: true }))
  await enterRoom(page)
  await waitLedger(page, { 'bot-alice': 20, 'bot-bob': 50 })
  await hit(page, 'member-nameplate').click()
  await expect(card(page, 'bot-alice').getByTestId('member-hearts')).toHaveText('4/10')
  await expect(card(page, 'bot-bob').getByTestId('member-hearts')).toHaveText('10/10')
  await expect(card(page, 'bot-bob').getByTestId('member-completed')).toHaveText('一起完成的任务：50')
  await card(page, 'bot-bob').locator('button').click()
  await expect(page.getByTestId('crumb-room')).toHaveText('Bob')
  await expect(page.getByTestId('chat-hearts')).toHaveText('10/10')
  await expect(page.getByTestId('chat-hearts')).toHaveAttribute('aria-label', '好感度：10/10 颗心')
  expect(writeCalls()).toEqual([])
})

test('⑤English：名片、标题心数、两行与说明、社区告示浮层的本机推算说明都是英文且无 CJK', async () => {
  const page = await townOnline(friendTeam(20, 50), 'en')
  await enterRoom(page)
  await waitLedger(page, { 'bot-alice': 20, 'bot-bob': 50 })
  await hit(page, 'member-nameplate').click()
  const alice = card(page, 'bot-alice')
  await expect(alice.getByTestId('member-hearts')).toHaveText('4/10')
  await expect(alice.getByTestId('member-hearts')).toHaveAttribute('aria-label', 'Affection: 4/10 hearts')
  await expect(alice.getByTestId('member-completed')).toHaveText('Tasks completed together: 20')
  await expect(alice.getByTestId('member-interaction-days')).toHaveText('Days interacted: 0')
  await expect(alice.getByTestId('member-local-note')).toHaveText('Figures are derived on this device')
  const view = page.getByTestId('room-members-view')
  expect(await view.textContent(), 'CJK').not.toMatch(cjk)
  for (const el of await view.locator('[aria-label]').all()) expect(await el.getAttribute('aria-label'), 'CJK aria').not.toMatch(cjk)
  await alice.locator('button').click()
  await expect(page.getByTestId('chat-hearts')).toHaveText('4/10')
  await expect(page.getByTestId('chat-hearts')).toHaveAttribute('aria-label', 'Affection: 4/10 hearts')
  await page.screenshot({ path: join(EVIDENCE_DIR, 'english.png') })
  // 社区告示浮层底部的本机推算说明
  await page.getByTestId('crumb-overview').click()
  await expect(page.getByTestId('overview')).toBeVisible()
  await still(page)
  await hit(page, 'project-board').click()
  await expect(page.getByTestId('projects-local-note')).toHaveText('Figures are derived on this device')
  expect(writeCalls()).toEqual([])
})
