import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { FakeDsh, VALID_TOKEN } from './fake-dsh'
import { seedPixelMode } from './pixel-mode'
import { installPixelDaylightClock } from './pixel-daylight-clock'

// 收获与出货箱（pixel-town-harvest）：农场独立化身（出生 (1,2) 朝下、方向键 / WASD 逐格移动、相邻提示与 Enter）、
// 收获按钮（画布 farm-harvest-hit / 列表 farm-harvest-btn）、本机已收获标记（userData/pixel-harvest.json，按主机隔离、
// 重启保持、删文件恢复）、3 天自动入箱、出货箱面板（今天 / 昨天按种类计数、无金额、Escape 焦点归还）、harvest 音效（无 pageerror）、
// 减少动态效果直接消失、只读宿主可收获且零写端点、键盘可达、English 无未本地化中文；截图写 /tmp/dnr-harvest。
const PIXEL_URL = 'app://local/pixel.html'
const EVIDENCE_DIR = '/tmp/dnr-harvest'
const ZONE = 'Asia/Shanghai'
const HARVEST_FILE = 'pixel-harvest.json'
const WRITE_ENDPOINTS = ['send', 'steer', 'schedule-create', 'schedule-pause', 'schedule-delete', 'approval-answer', 'session-question-answer', 'secret-set', 'room-todo', 'task-cancel', 'task-note']
/** 时间基准取真实当下：主进程的 pixel-harvest 标记按真实时间做 30 天淘汰，渲染层假时钟也装成同一时刻（settle）；「今天」「昨天」按 Asia/Shanghai 本地日构造。 */
const nowMs = Date.now()
const HOUR = 3_600_000
const DAY = 24 * HOUR
const ago = (hours: number): number => nowMs - hours * HOUR
const localDayKey = (ms: number): string => new Intl.DateTimeFormat('en-CA', { timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms))
const dayStart = (ms: number): number => Date.parse(`${localDayKey(ms)}T00:00:00+08:00`)
const TODAY_AT = Math.max(dayStart(nowMs), nowMs - HOUR)
const YESTERDAY_AT = dayStart(nowMs) - 1

const bot = (id: string, name: string, sectionId: string, tasks: Record<string, unknown>[] = []): Record<string, unknown> => ({
  id,
  name,
  role: '',
  color: null,
  capabilities: [],
  sessionId: `sess-${id.replace('bot-', '')}`,
  sectionId,
  tasks
})
const room = (id: string, name: string, sectionId: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  id,
  name,
  members: [],
  admin: null,
  mode: 'admin',
  sectionId,
  ...extra
})
/** room-1：t-today（今天 1 小时前 done，可收获）、t-yesterday（昨天 done，可收获）、t-old（4 天前 done，自动入箱）、t-review（不可收获）；私聊菜园 p-done（今天 done，可收获）。 */
const harvestTeam = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  bots: [bot('bot-alice', '小甲', 'sec-alpha', [{ id: 'p-done', title: '整理周报', status: 'completed', startedAt: TODAY_AT - 3 * HOUR, updatedAt: TODAY_AT }])],
  sections: [{ id: 'sec-alpha', name: '研发', collapsed: false }, { id: 'sec-beta', name: '运营', collapsed: false }],
  rooms: [
    room('room-1', '平台组', 'sec-alpha', {
      members: ['bot-alice'],
      admin: 'bot-alice',
      tasks: {
        't-today': { id: 't-today', status: 'done', startedAt: TODAY_AT - 2 * HOUR, updatedAt: TODAY_AT, goal: '今天上线' },
        't-yesterday': { id: 't-yesterday', status: 'done', startedAt: YESTERDAY_AT - 4 * HOUR, updatedAt: YESTERDAY_AT, goal: '昨天上线' },
        't-old': { id: 't-old', status: 'done', startedAt: ago(5 * 24), updatedAt: ago(4 * 24), goal: '四天前上线' },
        't-review': { id: 't-review', status: 'review', startedAt: ago(2), goal: '补验收测试' }
      }
    }),
    room('room-2', '客服组', 'sec-beta')
  ],
  agents: [],
  ...extra
})
/** English 模式：群名、任务目标与私聊标题都换成英文（数据），便于断言收获 / 出货箱文案无中文。 */
const englishTeam = (): Record<string, unknown> => {
  const base = harvestTeam() as Record<string, unknown>
  const rooms = (base['rooms'] as Record<string, unknown>[]).map((entry) => ({
    ...entry,
    name: { 'room-1': 'Platform', 'room-2': 'Support' }[entry['id'] as string] ?? entry['name'],
    tasks: Object.fromEntries(Object.entries((entry['tasks'] as Record<string, Record<string, unknown>> | undefined) ?? {}).map(([key, task]) => [key, { ...task, goal: `Goal of ${task['id'] ?? key}` }]))
  }))
  const bots = (base['bots'] as Record<string, unknown>[]).map((entry) => ({ ...entry, name: 'Alice', tasks: (entry['tasks'] as Record<string, unknown>[]).map((task) => ({ ...task, title: 'Private task' })) }))
  const sections = (base['sections'] as Record<string, unknown>[]).map((entry) => ({ ...entry, name: 'R&D' }))
  return { ...base, rooms, bots, sections }
}

let userDataDir = ''
let fake: FakeDsh
let app: ElectronApplication | null = null
const pageErrors: string[] = []

test.beforeEach(() => {
  mkdirSync(EVIDENCE_DIR, { recursive: true })
  userDataDir = mkdtempSync(join(tmpdir(), 'dsh-anywhere-e2e-harvest-'))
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

/** 首次启动：保存带 token 的地址，到在线并停在小镇全景（像素时钟冻结在春季白天）。 */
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
/** 同一 userData 再次启动（配置已保存）：到在线并停在小镇全景。 */
async function relaunchOnline(lang: 'zh' | 'en' = 'zh'): Promise<Page> {
  await launch(lang)
  const page = await findPage((url) => url === PIXEL_URL)
  await settle(page)
  return page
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
  await page.waitForTimeout(600)
}
async function enterFarm(page: Page): Promise<void> {
  await page.getByTestId('open-farm').click()
  await expect(page.getByTestId('farm-view')).toBeVisible()
  await expect(page.getByTestId('farm-plot-sign').first()).toHaveAttribute('style', /left:/, { timeout: 5000 })
  await page.waitForTimeout(450)
}
const cropItem = (page: Page, taskId: string) => page.locator(`[data-testid="farm-crop-item"][data-task-id="${taskId}"]`)
const gardenItem = (page: Page, taskId: string) => page.locator(`[data-testid="farm-garden-item"][data-task-id="${taskId}"]`)
const harvestBtn = (page: Page, taskId: string) => page.locator(`[data-testid="farm-harvest-btn"][data-task-id="${taskId}"]`)
const harvestHit = (page: Page, taskId: string) => page.locator(`[data-testid="farm-harvest-hit"][data-target-id$="/${taskId}"]`)
const prompt = (page: Page) => page.getByTestId('avatar-prompt')
const binPanel = (page: Page) => page.getByTestId('farm-bin-panel')
const writeCalls = (): unknown[] => fake.apiRequests.filter((r) => WRITE_ENDPOINTS.includes(r.endpoint ?? ''))
const harvestFile = (): string => join(userDataDir, HARVEST_FILE)
/** 出货箱面板某组的行：[species, count, text]。 */
const binRows = (page: Page, group: 'today' | 'yesterday'): Promise<string[][]> =>
  page.locator(`[data-testid="farm-bin-${group}-list"] [data-testid="farm-bin-row"]`).evaluateAll((els) =>
    els.map((el) => [((el as HTMLElement).dataset.species ?? ''), ((el as HTMLElement).dataset.count ?? ''), (el.textContent ?? '')])
  )
const key = async (page: Page, k: string): Promise<void> => {
  await page.keyboard.press(k)
  await page.waitForTimeout(120)
}

test.describe('收获与出货箱（pixel-town-harvest）', () => {
  test('① 农场化身从 (1,2) 朝下出发：方向键在可通行格逐格移动、土垄不可通行不动；走到成熟作物相邻格显示「收获」提示，Enter 收获：作物隐藏、动画约 450ms 后消失、无页面错误；减少动态效果直接消失', async () => {
    const page = await townOnline(harvestTeam())
    await enterFarm(page)
    // 出生格 (1,2)：上方 (1,1) 是菜园土垄（无作物）→ 没有提示；可收获的成熟作物有收获按钮，自动入箱的 t-old 不出现
    await expect(prompt(page)).toHaveCount(0)
    await expect(cropItem(page, 't-old')).toHaveCount(0)
    await expect(page.locator('[data-testid="farm-harvest-btn"]')).toHaveCount(3)
    // 上方是土垄：ArrowUp 只转向不移动（提示仍无）；左移到 (0,2)：上方 (0,1) 是菜园里成熟的 p-done → 「收获」提示
    await key(page, 'ArrowUp')
    await expect(prompt(page)).toHaveCount(0)
    await key(page, 'ArrowLeft')
    await expect(prompt(page)).toHaveText('收获')
    const leftAtZero = await prompt(page).evaluate((el) => (el as HTMLElement).style.left)
    // 再左越界不动（提示位置不变）；右移回 (1,2) 提示消失；WASD 同样有效
    await key(page, 'ArrowLeft')
    expect(await prompt(page).evaluate((el) => (el as HTMLElement).style.left)).toBe(leftAtZero)
    await key(page, 'KeyD')
    await expect(prompt(page)).toHaveCount(0)
    await key(page, 'KeyA')
    await expect(prompt(page)).toHaveText('收获')
    // Enter 收获 p-done：私聊行从列表消失、收获动画出现、harvest 音效不崩（无 pageerror）、动画约 450ms 后移除
    await page.keyboard.press('Enter')
    await expect(gardenItem(page, 'p-done')).toHaveCount(0)
    await expect(page.getByTestId('farm-harvest-effect')).toBeVisible()
    await expect(page.getByTestId('farm-bin-cue')).toBeVisible()
    await expect(page.getByTestId('farm-harvest-effect')).toHaveCount(0, { timeout: 2000 })
    await expect(prompt(page)).toHaveCount(0)
    expect(pageErrors).toEqual([])
    expect(existsSync(harvestFile())).toBe(true)
    const stored = JSON.parse(readFileSync(harvestFile(), 'utf8')) as Record<string, Record<string, number>>
    expect(Object.values(stored).flatMap((host) => Object.keys(host))).toEqual(['p-done'])
    expect(JSON.stringify(stored)).not.toContain('整理周报')
    // 减少动态效果：再收获 t-today 直接消失，不渲染动画覆盖层
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.waitForTimeout(100)
    await harvestBtn(page, 't-today').click()
    await expect(cropItem(page, 't-today')).toHaveCount(0)
    await expect(page.getByTestId('farm-harvest-effect')).toHaveCount(0)
    await expect(page.getByTestId('farm-bin-cue')).toHaveCount(0)
    await page.screenshot({ path: join(EVIDENCE_DIR, 'farm-harvest.png') })
    expect(writeCalls()).toEqual([])
    expect(pageErrors).toEqual([])
  })

  test('② 点击画布收获子热区与列表收获按钮都能收获；非 done 作物没有收获入口；点作物格其余区域仍打开任务面板 / 私聊任务卡', async () => {
    const page = await townOnline(harvestTeam())
    await enterFarm(page)
    // 非 done：没有收获按钮、没有收获子热区、行上标 data-harvestable=false
    await expect(harvestBtn(page, 't-review')).toHaveCount(0)
    await expect(harvestHit(page, 't-review')).toHaveCount(0)
    await expect(cropItem(page, 't-review')).toHaveAttribute('data-harvestable', 'false')
    await expect(cropItem(page, 't-today')).toHaveAttribute('data-harvestable', 'true')
    await expect(cropItem(page, 't-today')).toContainText('可收获')
    await expect(harvestHit(page, 't-today')).toBeVisible()
    await expect(harvestHit(page, 't-today')).toHaveAttribute('aria-label', /收获 平台组 的/)
    // 子热区是作物格右下角的一小块：比作物热区小
    const cropBox = await page.locator('[data-testid="farm-crop-hit"][data-task-id="t-today"]').boundingBox()
    const hitBox = await harvestHit(page, 't-today').boundingBox()
    expect(hitBox!.width).toBeLessThan(cropBox!.width)
    expect(hitBox!.width).toBeGreaterThan(0)
    // 画布子热区收获
    await harvestHit(page, 't-today').click()
    await expect(cropItem(page, 't-today')).toHaveCount(0)
    await expect(harvestHit(page, 't-today')).toHaveCount(0)
    // 列表按钮收获（另一株）
    await harvestBtn(page, 't-yesterday').click()
    await expect(cropItem(page, 't-yesterday')).toHaveCount(0)
    await expect(page.locator('[data-testid="farm-harvest-btn"]')).toHaveCount(1)
    // 点作物格其余区域（作物热区 / 列表作物行）仍打开任务面板；私聊行仍打开只读任务卡
    await cropItem(page, 't-review').click()
    await expect(page.getByTestId('room-objects-panel')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('room-objects-panel')).toHaveCount(0)
    await page.locator('[data-testid="farm-crop-hit"][data-task-id="t-review"]').click()
    await expect(page.getByTestId('room-objects-panel')).toBeVisible()
    await page.keyboard.press('Escape')
    await gardenItem(page, 'p-done').click()
    await expect(page.getByTestId('farm-private-task-card')).toBeVisible()
    await page.keyboard.press('Escape')
    expect(writeCalls()).toEqual([])
    expect(pageErrors).toEqual([])
  })

  test('③ 出货箱面板：按钮 / 画布热区 / 相邻 Enter 打开；今天与昨天按种类计数（data-species / data-count），空日空态，不显示金额；Escape 关闭焦点回触发控件；清除本机标记后作物恢复而计数不变', async () => {
    const page = await townOnline(harvestTeam())
    await enterFarm(page)
    const binBtn = page.getByTestId('farm-bin-button')
    await binBtn.focus()
    await binBtn.click()
    await expect(binPanel(page)).toBeVisible()
    await expect(binPanel(page)).toHaveAttribute('role', 'dialog')
    await expect(page.getByTestId('farm-bin-today')).toHaveText('今天')
    await expect(page.getByTestId('farm-bin-yesterday')).toHaveText('昨天')
    const today = await binRows(page, 'today')
    const yesterday = await binRows(page, 'yesterday')
    // 今天：私聊 p-done（小麦）与群任务 t-today（萝卜）各 1，按固定种类顺序 wheat 在 radish 前；昨天：t-yesterday 1
    expect(today).toHaveLength(2)
    expect(yesterday).toHaveLength(1)
    expect(today[0]?.[1]).toBe('1')
    expect(today[1]?.[1]).toBe('1')
    expect(yesterday[0]?.[1]).toBe('1')
    expect(today[0]?.[0]).toMatch(/^(wheat|carrot|tomato|corn|pumpkin|radish)$/)
    expect(today.map((row) => row[0])).toEqual([...today.map((row) => row[0])].sort((a, b) => ['wheat', 'carrot', 'tomato', 'corn', 'pumpkin', 'radish'].indexOf(a) - ['wheat', 'carrot', 'tomato', 'corn', 'pumpkin', 'radish'].indexOf(b)))
    expect(today[0]?.[2]).toMatch(/ × 1$/)
    expect((await binPanel(page).textContent()) ?? '').not.toMatch(/[¥$€£]|\d+\.\d+/)
    await page.screenshot({ path: join(EVIDENCE_DIR, 'farm-harvest-bin.png') })
    // 焦点在面板里；Escape 关闭后回到触发按钮
    await expect(page.getByTestId('farm-bin-close')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(binPanel(page)).toHaveCount(0)
    await expect(binBtn).toBeFocused()
    // 画布热区打开；面板开着时方向键不动化身；Escape 回热区
    const binHit = page.getByTestId('farm-bin-hit')
    await binHit.focus()
    await binHit.click()
    await expect(binPanel(page)).toBeVisible()
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('Escape')
    await expect(binPanel(page)).toHaveCount(0)
    await expect(binHit).toBeFocused()
    // 收获今天那株后重开面板：计数不变（只由任务数据推导）
    await harvestBtn(page, 't-today').click()
    await binBtn.click()
    expect(await binRows(page, 'today')).toEqual(today)
    await page.keyboard.press('Escape')
    // 重启同一 userData：已收获的保持隐藏、不出现在 DOM / 热区
    await app!.close()
    app = null
    let again = await relaunchOnline()
    await enterFarm(again)
    await expect(cropItem(again, 't-today')).toHaveCount(0)
    await expect(again.locator('[data-testid="farm-crop-hit"][data-task-id="t-today"]')).toHaveCount(0)
    await expect(again.locator('[data-testid="farm-harvest-hit"][data-target-id$="/t-today"]')).toHaveCount(0)
    // 没收获的 t-yesterday 仍在且仍可收获；自动入箱的 t-old 仍隐藏
    await expect(cropItem(again, 't-yesterday')).toBeVisible()
    await expect(harvestBtn(again, 't-yesterday')).toBeVisible()
    await expect(cropItem(again, 't-old')).toHaveCount(0)
    await expect(again.getByTestId('farm-bin-button')).toBeVisible()
    // 清除本机标记（删除 userData/pixel-harvest.json）后重启：未自动入箱的恢复成熟可收获，已自动入箱的 t-old 仍隐藏，bin 计数不变
    await app!.close()
    app = null
    expect(existsSync(harvestFile())).toBe(true)
    unlinkSync(harvestFile())
    again = await relaunchOnline()
    await enterFarm(again)
    await expect(cropItem(again, 't-today')).toBeVisible()
    await expect(harvestBtn(again, 't-today')).toBeVisible()
    await expect(cropItem(again, 't-yesterday')).toBeVisible()
    await expect(cropItem(again, 't-old')).toHaveCount(0)
    await again.getByTestId('farm-bin-button').click()
    expect(await binRows(again, 'today')).toEqual(today)
    expect(writeCalls()).toEqual([])
    expect(pageErrors).toEqual([])
  })

  test('④ 相邻出货箱按 Enter 打开面板（化身绕过菜园土垄走到出货箱右侧走道 (3,0)）；只读宿主可收获且零写端点', async () => {
    const page = await townOnline(harvestTeam({ readOnly: true }))
    await enterFarm(page)
    // 出生 (1,2)：上方 (1,1) 是菜园土垄，ArrowUp 不动；出货箱 (2,0) 的下方 (2,1) 也是菜园土垄，只能从右侧草地 (3,0) 靠近：
    // 右 ×3 到 (4,2)，上 ×2 到 (4,0)，左到 (3,0) → 左邻是出货箱 → 提示「看出货箱」
    await key(page, 'ArrowRight')
    await expect(prompt(page)).toHaveText('收获') // (2,2) 下方 (2,3) 是 room-1 垄上可收获的 t-yesterday
    await key(page, 'ArrowUp')
    await expect(prompt(page)).toHaveText('收获') // (2,1) 菜园土垄不可通行，仍在 (2,2)
    await key(page, 'ArrowRight')
    await key(page, 'ArrowRight')
    await key(page, 'ArrowUp')
    await key(page, 'ArrowUp')
    await expect(prompt(page)).toHaveCount(0)
    await key(page, 'ArrowLeft')
    await expect(prompt(page)).toHaveText('看出货箱')
    await page.keyboard.press('Enter')
    await expect(binPanel(page)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(binPanel(page)).toHaveCount(0)
    await expect(harvestBtn(page, 't-today')).toBeVisible()
    await harvestBtn(page, 't-today').click()
    await expect(cropItem(page, 't-today')).toHaveCount(0)
    expect(writeCalls()).toEqual([])
    expect(pageErrors).toEqual([])
  })

  test('⑤ 键盘：Tab 能到达列表收获按钮与出货箱按钮并操作；English 下收获 / 出货箱文案无未本地化中文（群名 / 目标 / 标题是数据）', async () => {
    const page = await townOnline(englishTeam(), 'en')
    await enterFarm(page)
    await expect(page.getByTestId('farm-bin-button')).toHaveText('Bin')
    await expect(cropItem(page, 't-today')).toContainText('Harvestable')
    await expect(harvestBtn(page, 't-today')).toHaveText('Harvestable')
    await expect(harvestBtn(page, 't-today')).toHaveAttribute('aria-label', /^Harvest (wheat|carrot|tomato|corn|pumpkin|radish) for Platform$/)
    await expect(page.getByTestId('farm-bin-hit')).toHaveAttribute('aria-label', 'Bin')
    // Tab 走到出货箱按钮并 Enter 打开；Escape 回到它；再 Tab 到收获按钮并 Enter 收获
    await page.getByTestId('farm-crop-list').locator('h1').focus()
    await page.keyboard.press('Tab')
    await expect(page.getByTestId('farm-bin-button')).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(binPanel(page)).toBeVisible()
    await expect(binPanel(page)).toHaveAttribute('aria-label', 'Shipping bin')
    await expect(page.getByTestId('farm-bin-today')).toHaveText('Today')
    await expect(page.getByTestId('farm-bin-yesterday')).toHaveText('Yesterday')
    await expect(page.getByTestId('farm-bin-close')).toHaveText('Close bin')
    const binText = (await binPanel(page).textContent()) ?? ''
    expect(binText).not.toMatch(/[\u4e00-\u9fff]/)
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('farm-bin-button')).toBeFocused()
    await harvestBtn(page, 't-today').focus()
    await page.keyboard.press('Enter')
    await expect(cropItem(page, 't-today')).toHaveCount(0)
    await expect(page.getByTestId('farm-harvest-effect')).toHaveText('Harvested!')
    await expect(page.getByTestId('farm-bin-cue')).toHaveText('Added to the bin')
    await page.screenshot({ path: join(EVIDENCE_DIR, 'farm-harvest-english.png') })
    for (const testid of ['farm-bin-button', 'farm-harvest-effect', 'farm-bin-cue']) {
      expect((await page.getByTestId(testid).first().textContent()) ?? '', testid).not.toMatch(/[\u4e00-\u9fff]/)
    }
    expect(pageErrors).toEqual([])
  })
})
