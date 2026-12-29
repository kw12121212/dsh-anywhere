import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { FakeDsh, VALID_TOKEN } from './fake-dsh'
import { seedPixelMode } from './pixel-mode'
import { installPixelDaylightClock } from './pixel-daylight-clock'

// 小镇发展（pixel-town-development）：账本累计数跨过项目表门槛后项目画进小镇（喷泉 / 石板 / 路灯亮灯 / 花坛 / 金招牌 / 拱门），
// 广场顶行最左一格的社区告示牌是热区，浮层显示总数 / 已完成 / 下一个项目进度；首次解锁播一次烟花并把已庆祝 id 按主机记在 localStorage。
// 五条：① 热区与键盘、浮层内容与进度、Escape 回焦、只读宿主零写端点；② 推送 0→10→30→60→100→150→250 每档核对面板并等烟花消失后截图；
// ③ 烟花只播一次（重启不重播、清除已庆祝键重播一次、再重启不播）；④ 减少动态效果不播烟花但面板照常解锁；⑤ English 无 CJK。宿主时区固定 Asia/Shanghai。
const PIXEL_URL = 'app://local/pixel.html'
const ZONE = 'Asia/Shanghai'
const EVIDENCE_DIR = '/tmp/dnr-town-development'
const LEDGER_PREFIX = 'dsh.pixel.townLedger.'
const CELEBRATED_PREFIX = 'dsh.pixel.townCelebrated.'
const WRITE_ENDPOINTS = ['send', 'steer', 'schedule-create', 'schedule-pause', 'schedule-delete', 'approval-answer', 'session-question-answer', 'secret-set', 'room-todo', 'task-cancel', 'task-note']
/** 项目表基准六项（与 assets/pixel/town-projects.json 同序）：id → 门槛。 */
const THRESHOLDS: ReadonlyArray<readonly [string, number]> = [
  ['fountain', 10],
  ['slabs', 30],
  ['lamps', 60],
  ['flowerbeds', 100],
  ['signs', 150],
  ['arch', 250]
]
const unlockedAt = (total: number): string[] => THRESHOLDS.filter(([, threshold]) => total >= threshold).map(([id]) => id)
const nextAt = (total: number): readonly [string, number] | undefined => THRESHOLDS.find(([, threshold]) => total < threshold)
const nowMs = Date.now()

const bot = (id: string, name: string, sectionId: string): Record<string, unknown> => ({ id, name, role: '', color: null, capabilities: [], sessionId: `sess-${id.replace('bot-', '')}`, sectionId, tasks: [] })
const room = (id: string, name: string, sectionId: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ id, name, members: [], admin: null, mode: 'admin', sectionId, ...extra })
/** room-1 带 count 个 done 任务（id 唯一、botId bot-alice、updatedAt 取真实当下）；readOnly 为只读宿主。 */
function teamWithDone(count: number, readOnly = false): Record<string, unknown> {
  const tasks: Record<string, unknown> = {}
  for (let index = 0; index < count; index += 1) {
    const id = `t-done-${String(index).padStart(4, '0')}`
    tasks[id] = { id, status: 'done', botId: 'bot-alice', updatedAt: nowMs, goal: `Goal ${index}`, summary: `Summary ${index}` }
  }
  return {
    bots: [bot('bot-alice', 'Alice', 'sec-alpha')],
    sections: [{ id: 'sec-alpha', name: '研发', collapsed: false }],
    rooms: [room('room-1', '平台组', 'sec-alpha', { members: ['bot-alice'], admin: 'bot-alice', tasks }), room('room-2', '客服组', 'sec-alpha')],
    agents: [],
    ...(readOnly ? { readOnly: true } : {})
  }
}

interface LedgerCache {
  version: number
  ledger: { totalCompleted: number }
}

let userDataDir = ''
let fake: FakeDsh
let app: ElectronApplication | null = null
const pageErrors: string[] = []

test.beforeEach(() => {
  userDataDir = mkdtempSync(join(tmpdir(), 'dsh-anywhere-e2e-town-development-'))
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

async function settle(page: Page, options: { clock?: boolean } = {}): Promise<void> {
  page.on('pageerror', (error) => pageErrors.push(error.message))
  // 装像素时钟会 reload 页面；重启观察烟花时不装（像素页在 reload 前就会按已恢复的账本播烟花并写键，reload 会打断观察）
  if (options.clock !== false) await installPixelDaylightClock(page, new Date(nowMs).toISOString())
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
/** 关掉当前应用实例（同一 userData 下一次 launch 之前）。 */
async function closeApp(): Promise<void> {
  const current = app
  app = null
  if (current !== null) await current.close()
}
/** 同一 userData 再次启动（配置已保存）：到在线并停在小镇全景。 */
async function relaunchOnline(lang: 'zh' | 'en' = 'zh'): Promise<Page> {
  await launch(lang)
  const page = await findPage((url) => url === PIXEL_URL)
  await settle(page)
  return page
}
/** 重启并从页面一出现就观察烟花：账本缓存是同步恢复的，重启后的烟花可能在 settle 完成前就播完，
 *  所以观察者要在 settle 之前挂上。返回这期间（settle + 再等 1.5 秒覆盖整个 1.2 秒的烟花窗口）是否出现过 town-fireworks。 */
async function relaunchWatchingFireworks(lang: 'zh' | 'en' = 'zh'): Promise<{ page: Page; seen: boolean; ids: string | null }> {
  await launch(lang)
  const page = await findPage((url) => url === PIXEL_URL)
  // 轮询而不是 waitFor：settle 会 reload 页面，waitFor 可能在导航时被打断；轮询在「执行上下文被销毁」时忽略并继续
  const watch = (async (): Promise<{ seen: boolean; ids: string | null }> => {
    const deadline = Date.now() + 8_000
    while (Date.now() < deadline) {
      try {
        if ((await fireworks(page).count()) > 0) {
          const ids = await fireworks(page).getAttribute('data-project-ids').catch(() => null)
          return { seen: true, ids }
        }
      } catch {
        // 页面导航中：下一轮再看
      }
      await page.waitForTimeout(100)
    }
    return { seen: false, ids: null }
  })()
  await settle(page, { clock: false })
  const result = await watch
  return { page, seen: result.seen, ids: result.ids }
}

const hostIdOf = (baseURL: string): string => createHash('sha256').update(new URL(baseURL).origin, 'utf8').digest('hex')
const ledgerKey = (): string => `${LEDGER_PREFIX}${hostIdOf(fake.baseURL)}`
async function readLedger(page: Page): Promise<LedgerCache | null> {
  const raw = await page.evaluate((key) => localStorage.getItem(key), ledgerKey())
  return raw === null ? null : (JSON.parse(raw) as LedgerCache)
}
/** 等账本累计数落定到 total（团队推送后 PixelShell 重算并写缓存）。 */
async function waitTotal(page: Page, total: number): Promise<void> {
  await expect
    .poll(
      async () => {
        const cache = await readLedger(page)
        return cache !== null && cache.ledger.totalCompleted === total
      },
      { timeout: 10_000 }
    )
    .toBe(true)
}
/** 读页面 localStorage 里所有已庆祝键（键 → 原文）。 */
function celebratedStorage(page: Page): Promise<Record<string, string>> {
  return page.evaluate((prefix) => {
    const out: Record<string, string> = {}
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (key !== null && key.startsWith(prefix)) out[key] = localStorage.getItem(key) ?? ''
    }
    return out
  }, CELEBRATED_PREFIX)
}
async function clearCelebrated(page: Page): Promise<number> {
  return page.evaluate((prefix) => {
    const keys: string[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (key !== null && key.startsWith(prefix)) keys.push(key)
    }
    for (const key of keys) localStorage.removeItem(key)
    return keys.length
  }, CELEBRATED_PREFIX)
}

const boardHit = (page: Page) => page.locator('[data-testid="scene-hit-target"][data-hit-kind="project-board"]')
const fireworks = (page: Page) => page.getByTestId('town-fireworks')
const completedItems = (page: Page): Promise<string[][]> =>
  page.locator('[data-testid="projects-completed-item"]').evaluateAll((els) => els.map((el) => [el.getAttribute('data-project-id') ?? '', el.textContent ?? '']))
/** 打开社区告示并核对：总数、已完成列表（名称 · 门槛 n）、下一个项目与进度条 aria / 可见文字；全部完成或空表时不显示下一个项目。 */
async function openBoardAndCheck(page: Page, total: number, names: Readonly<Record<string, { name: string; done: string; next: string }>>, lang: 'zh' | 'en' = 'zh'): Promise<void> {
  await boardHit(page).click()
  const panel = page.getByTestId('projects-panel')
  await expect(panel).toBeVisible()
  await expect(panel).toHaveAttribute('role', 'dialog')
  await expect(panel).toHaveAttribute('aria-label', lang === 'en' ? 'Community board' : '社区告示')
  const expected = unlockedAt(total)
  const items = await completedItems(page)
  expect(items.map(([id]) => id)).toEqual(expected)
  for (const [id, text] of items) expect(text).toBe(names[id]?.done ?? `__missing__ ${id}`)
  // 下一个项目：累计数跨过全部门槛后显示「全部完成」；否则（含累计 0）都显示下一个项目与进度条，没有空态与全完成
  const next = nextAt(total)
  if (next === undefined) {
    await expect(page.getByTestId('projects-all-done')).toBeVisible()
    await expect(page.getByTestId('projects-next')).toHaveCount(0)
    await expect(page.getByTestId('projects-progress')).toHaveCount(0)
    await expect(page.getByTestId('projects-empty')).toHaveCount(0)
  } else {
    const [nextId, threshold] = next
    await expect(page.getByTestId('projects-next')).toHaveAttribute('data-project-id', nextId)
    const bar = page.getByTestId('projects-progress')
    await expect(bar).toHaveAttribute('role', 'progressbar')
    await expect(bar).toHaveAttribute('aria-valuemin', '0')
    await expect(bar).toHaveAttribute('aria-valuemax', String(threshold))
    await expect(bar).toHaveAttribute('aria-valuenow', String(total))
    await expect(page.getByTestId('projects-progress-text')).toHaveText(`${total} / ${threshold}`)
    await expect(page.getByTestId('projects-all-done')).toHaveCount(0)
    // 空态只表示「还没有已完成的项目」：累计 0 时与下一个项目的进度条并存，跨过第一个门槛后消失
    if (expected.length === 0) await expect(page.getByTestId('projects-empty')).toBeVisible()
    else await expect(page.getByTestId('projects-empty')).toHaveCount(0)
    expect(names[nextId]).toBeDefined()
  }
}
/** 关闭浮层（Escape）并确认焦点回到热区。 */
async function escapeToHit(page: Page): Promise<void> {
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('projects-panel')).toHaveCount(0)
  await expect(boardHit(page)).toBeFocused()
}
const writeCalls = (): unknown[] => fake.apiRequests.filter((r) => WRITE_ENDPOINTS.includes(r.endpoint ?? ''))

const ZH = {
  fountain: { name: '广场喷泉', done: '广场喷泉 · 门槛 10', next: '主路石板' },
  slabs: { name: '主路石板', done: '主路石板 · 门槛 30', next: '点亮路灯' },
  lamps: { name: '点亮路灯', done: '点亮路灯 · 门槛 60', next: '广场花坛' },
  flowerbeds: { name: '广场花坛', done: '广场花坛 · 门槛 100', next: '金色招牌' },
  signs: { name: '金色招牌', done: '金色招牌 · 门槛 150', next: '镇口拱门' },
  arch: { name: '镇口拱门', done: '镇口拱门 · 门槛 250', next: '' }
} as const
const EN = {
  fountain: { name: 'Plaza fountain', done: 'Plaza fountain · Threshold 10', next: 'Paved main road' },
  slabs: { name: 'Paved main road', done: 'Paved main road · Threshold 30', next: 'Lit street lamps' },
  lamps: { name: 'Lit street lamps', done: 'Lit street lamps · Threshold 60', next: 'Plaza flowerbeds' },
  flowerbeds: { name: 'Plaza flowerbeds', done: 'Plaza flowerbeds · Threshold 100', next: 'Golden signs' },
  signs: { name: 'Golden signs', done: 'Golden signs · Threshold 150', next: 'Town gate arch' },
  arch: { name: 'Town gate arch', done: 'Town gate arch · Threshold 250', next: '' }
} as const

test('热区与浮层 ①：小镇全景有 project-board 热区（可读名称「社区告示」）、Tab 可达、Enter 打开 role=dialog 浮层显示空态与进度、Escape 关闭焦点回热区，全程零写端点', async () => {
  const page = await townOnline(teamWithDone(0))
  await waitTotal(page, 0)
  const hit = boardHit(page)
  await expect(hit).toHaveCount(1)
  await expect(hit).toHaveAttribute('data-target-id', 'project-board')
  await expect(hit).toHaveAttribute('aria-label', '社区告示')
  await expect(hit).toBeVisible()
  await expect(fireworks(page)).toHaveCount(0)
  // 空态：累计 0 时已完成列表为空、下一个项目 fountain 进度 0 / 10
  await openBoardAndCheck(page, 0, ZH)
  await expect(page.getByTestId('projects-total')).toHaveText('全镇累计完成任务 0 个')
  await escapeToHit(page)
  // 键盘：Tab 落到告示牌热区（广场顶行最左，排在公告栏之前），Enter 打开、Escape 关闭并回焦
  await page.getByTestId('crumb-overview').focus()
  let focused = ''
  for (let i = 0; i < 24 && !focused.startsWith('project-board'); i++) {
    await page.keyboard.press('Tab')
    focused = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null
      const kind = el?.getAttribute('data-hit-kind')
      return kind === null || kind === undefined ? '' : `${kind}:${el?.getAttribute('data-target-id') ?? ''}`
    })
  }
  expect(focused).toBe('project-board:project-board')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('projects-panel')).toBeVisible()
  await escapeToHit(page)
  expect(writeCalls()).toEqual([])
})

test('只读宿主 ①b：累计 30 已解锁 fountain 与 slabs，社区告示照常打开且显示总数 / 已完成 / 下一个项目，Escape 回焦，全程零写端点', async () => {
  const page = await townOnline(teamWithDone(30, true))
  await waitTotal(page, 30)
  await openBoardAndCheck(page, 30, ZH)
  await expect(page.getByTestId('projects-total')).toHaveText('全镇累计完成任务 30 个')
  await escapeToHit(page)
  expect(writeCalls()).toEqual([])
})

test('推送跨门槛 ②：done 任务 0→10→30→60→100→150→250 每档等账本落定后面板核对已完成 / 下一个 / 进度，烟花出现后消失再截图', async () => {
  const page = await townOnline(teamWithDone(0))
  await waitTotal(page, 0)
  // 每档：累计数 → 这一档新解锁的 id（烟花的 data-project-ids 只列本次新解锁）
  const steps: ReadonlyArray<readonly [number, string[]]> = [
    [0, []],
    [10, ['fountain']],
    [30, ['slabs']],
    [60, ['lamps']],
    [100, ['flowerbeds']],
    [150, ['signs']],
    [250, ['arch']]
  ]
  for (const [total, newlyUnlocked] of steps) {
    if (total > 0) fake.setTeam(teamWithDone(total) as unknown as Parameters<FakeDsh['setTeam']>[0])
    await waitTotal(page, total)
    if (newlyUnlocked.length > 0) {
      await fireworks(page).waitFor({ state: 'attached', timeout: 5_000 })
      await expect(fireworks(page)).toHaveAttribute('data-project-ids', newlyUnlocked.join(','))
      await expect(fireworks(page)).toHaveAttribute('aria-hidden', 'true')
    }
    // 等烟花消失（约 1.2 秒）后再截图：画面只剩已解锁的项目瓦片
    await expect(fireworks(page)).toHaveCount(0, { timeout: 5_000 })
    await openBoardAndCheck(page, total, ZH)
    await expect(page.getByTestId('projects-total')).toHaveText(`全镇累计完成任务 ${total} 个`)
    await escapeToHit(page)
    const celebrated = await celebratedStorage(page)
    if (total === 0) {
      // 还没有解锁任何项目：不写已庆祝键
      expect(celebrated).toEqual({})
    } else {
      expect(Object.keys(celebrated)).toEqual([`${CELEBRATED_PREFIX}${hostIdOf(fake.baseURL)}`])
      // 已庆祝键按码点排序存储（序列化确定性），比较时两边都排序
      expect((JSON.parse(Object.values(celebrated)[0] ?? '{}') as { version: number; projects: string[] }).projects.slice().sort()).toEqual(unlockedAt(total).slice().sort())
    }
    await page.screenshot({ path: join(EVIDENCE_DIR, `town-${total}.png`) })
  }
  expect(writeCalls()).toEqual([])
})

test('烟花只播一次 ③：同一 userData 重启不再出现；清除已庆祝键后重启出现一次并消失、面板解锁状态与账本缓存不变；再次重启不出现', async () => {
  const page = await townOnline(teamWithDone(30))
  await waitTotal(page, 30)
  await expect(fireworks(page)).toHaveCount(0, { timeout: 5_000 })
  const ledgerBefore = await page.evaluate((key) => localStorage.getItem(key), ledgerKey())
  await closeApp()
  // 重启：累计 30 已庆祝，不播（观察者从页面一出现就挂着）
  const secondRun = await relaunchWatchingFireworks()
  const second = secondRun.page
  await waitTotal(second, 30)
  expect(secondRun.seen, '重启后不再播烟花').toBe(false)
  await openBoardAndCheck(second, 30, ZH)
  await escapeToHit(second)
  // 清除已庆祝键后重启：同一累计数重播一次（fountain,slabs）并消失；账本缓存与面板状态不变
  expect(await clearCelebrated(second)).toBe(1)
  await closeApp()
  const thirdRun = await relaunchWatchingFireworks()
  const third = thirdRun.page
  await waitTotal(third, 30)
  expect(thirdRun.seen, '清除已庆祝键后重播一次').toBe(true)
  // 抓到时读到的 id 列表：初始页面在 settle 的 reload 前就播完的情况下 DOM 已消失，只有仍在场时才能读到
  if (thirdRun.ids !== null) expect(thirdRun.ids).toBe('fountain,slabs')
  await expect(fireworks(third)).toHaveCount(0, { timeout: 5_000 })
  expect(await third.evaluate((key) => localStorage.getItem(key), ledgerKey())).toBe(ledgerBefore)
  await openBoardAndCheck(third, 30, ZH)
  await escapeToHit(third)
  const celebrated = await celebratedStorage(third)
  expect((JSON.parse(Object.values(celebrated)[0] ?? '{}') as { projects: string[] }).projects).toEqual(['fountain', 'slabs'])
  // 再次重启：不播
  await closeApp()
  const fourthRun = await relaunchWatchingFireworks()
  const fourth = fourthRun.page
  await waitTotal(fourth, 30)
  expect(fourthRun.seen, '再次重启不再播烟花').toBe(false)
  expect(writeCalls()).toEqual([])
})

test('减少动态效果 ④：reducedMotion 下推送 10 个 done 任务不出现 town-fireworks，但面板显示 fountain 已完成且已庆祝键已写', async () => {
  const page = await townOnline(teamWithDone(0))
  await waitTotal(page, 0)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.waitForTimeout(200)
  fake.setTeam(teamWithDone(10) as unknown as Parameters<FakeDsh['setTeam']>[0])
  await waitTotal(page, 10)
  await page.waitForTimeout(600)
  await expect(fireworks(page)).toHaveCount(0)
  await openBoardAndCheck(page, 10, ZH)
  await expect(page.getByTestId('projects-total')).toHaveText('全镇累计完成任务 10 个')
  await escapeToHit(page)
  const celebrated = await celebratedStorage(page)
  expect((JSON.parse(Object.values(celebrated)[0] ?? '{}') as { version: number; projects: string[] })).toEqual({ version: 1, projects: ['fountain'] })
  await page.screenshot({ path: join(EVIDENCE_DIR, 'town-reduced-motion.png') })
  expect(writeCalls()).toEqual([])
})

test('English ⑤：热区可读名称与浮层为英文、可见文本无 CJK，进度条 aria 与可见文字一致', async () => {
  const page = await townOnline(teamWithDone(60), 'en')
  await waitTotal(page, 60)
  await expect(fireworks(page)).toHaveCount(0, { timeout: 5_000 })
  const hit = boardHit(page)
  await expect(hit).toHaveAttribute('aria-label', 'Community board')
  await openBoardAndCheck(page, 60, EN, 'en')
  await expect(page.getByTestId('projects-total')).toHaveText('60 tasks completed in town')
  const cjk = /[\u3400-\u9fff\uf900-\ufaff]/
  const texts = await page.getByTestId('projects-panel').evaluate((el) => [el.getAttribute('aria-label') ?? '', el.textContent ?? '', ...Array.from(el.querySelectorAll('*')).flatMap((node) => [node.textContent ?? '', node.getAttribute('aria-label') ?? ''])])
  for (const text of texts) expect(text, 'CJK').not.toMatch(cjk)
  await page.screenshot({ path: join(EVIDENCE_DIR, 'town-english.png') })
  await escapeToHit(page)
  expect(writeCalls()).toEqual([])
})
