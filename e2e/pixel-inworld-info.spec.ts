import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import { FakeDsh, VALID_TOKEN } from './fake-dsh'
import type { FakeTeam } from './fake-dsh'
import { installPixelDaylightClock } from './pixel-daylight-clock'
import { seedPixelMode } from './pixel-mode'

// 建筑内部场景内的只读信息面板（electron-office-inworld-info，规格 pixel-office-inworld-info）：真实 Electron 里核对
// 白板任务卡 / 便签墙待办 / 目标条阶段进度 / 显示器工具名的数据与点击打开的完整面板一致；小镇全景与 Bot 私聊不显示；
// 字段缺失 / 空 / 畸形不渲染且无 console error；English 无未本地化中文；只读不拦截、不进 Tab 顺序、文本不进存储；
// 减少动态效果下静态；与气泡、名字标签共存时信息层在其下且不压小人的身体框与状态图标。
// 启动、上线与 FakeDsh 流程沿用 pixel-speech-bubbles / pixel-scene-hit-targets：每个 test 独立临时 userData 与 FakeDsh；
// 读全景位图的用例用既有 pixel-daylight-clock 冻结到春季白天。证据图仅在 DSH_INWORLD_EVIDENCE_DIR 设置时落盘。
//
// 夹具固定 2 名成员：room-1 内部 (7,1,5,6)、门 (9,7)、工位 (8,2) 与 (10,2)，白板在第 7 列、目标条第 9 列、便签墙第 11 列，
// 两个小人的身体框恰好占第 8、10 列——身体框与面板只相接不相交，四块面板都显示文字。第 3 名成员会成为访客坐进第 7 列
// 而遮住白板文字；访客避让由单测覆盖，这里不放访客。
test.setTimeout(180_000)

const PIXEL_URL = 'app://local/pixel.html'
const EVIDENCE = process.env.DSH_INWORLD_EVIDENCE_DIR
const ROOM = 'room-1'
const BOTS = ['bot-alice', 'bot-bob'] as const

type PanelKind = 'whiteboard' | 'sticky-wall' | 'goal-bar' | 'monitor'
const KINDS: readonly PanelKind[] = ['whiteboard', 'sticky-wall', 'goal-bar', 'monitor']
const PANEL_TESTID: Record<PanelKind, string> = {
  whiteboard: 'inworld-whiteboard',
  'sticky-wall': 'inworld-sticky-wall',
  'goal-bar': 'inworld-goal-bar',
  monitor: 'inworld-monitor'
}
const PANEL_ARIA_ZH: Record<PanelKind, string> = { whiteboard: '白板任务', 'sticky-wall': '便签墙待办', 'goal-bar': '目标条进度', monitor: '显示器工具' }
const PANEL_ARIA_EN: Record<PanelKind, string> = { whiteboard: 'Whiteboard tasks', 'sticky-wall': 'Sticky notes', 'goal-bar': 'Goal progress', monitor: 'Monitor tool' }

const TASK = { active: '整理接口文档', blocked: '等依赖仓库放行', history: '上周已完成的旧任务' } as const
const TODO = { open: '补回归用例', done: '更新发布清单' } as const
const GOAL_TITLE = '把像素小镇做完'
const STAGE = { passed: '定稿小镇规格', active: '对齐 Android' } as const
const SAID = { alice: '我先把接口文档理一遍', bob: '依赖仓库那边还没放行' } as const
const TOOL = { room: 'cargo', bot: 'bash' } as const

const EN = {
  section: 'Engineering',
  room: 'Platform',
  taskActive: 'Write the API guide',
  taskBlocked: 'Wait for the repo approval',
  todoOpen: 'Add regression cases',
  todoDone: 'Update the release checklist',
  goal: 'Ship the pixel office',
  stagePassed: 'Freeze the town spec',
  stageActive: 'Align Android',
  saidAlice: 'I will draft the guide first',
  saidBob: 'Waiting on the repository owner'
} as const

const bot = (id: string, name: string): Record<string, unknown> => ({ id, name, role: '', color: null, capabilities: [], sessionId: `s-${id}`, sectionId: 'sec-a' })

/** work：两名成员都在房间里工作。工具只在指定处给（显示器面板取房间条目的 tool，缺失回退 work.bots 的 tool）。 */
function workOf(options: { roomTool?: string; botTool?: string; said?: readonly [string, string]; rooms?: unknown } = {}): Record<string, unknown> {
  const said = options.said ?? ['', '']
  return {
    activeRooms: [],
    approvals: [],
    bots: {
      'bot-alice': { roomId: ROOM, running: true, ...(options.botTool === undefined ? {} : { tool: options.botTool }), said: said[0] },
      'bot-bob': { roomId: ROOM, running: true, said: said[1] }
    },
    delegations: {},
    paused: [],
    rooms:
      options.rooms !== undefined
        ? options.rooms
        : {
            [ROOM]: [
              { botId: 'bot-alice', ...(options.roomTool === undefined ? {} : { tool: options.roomTool }), speaking: true, said: said[0], callId: 'c1' },
              { botId: 'bot-bob', speaking: true, said: said[1], callId: 'c2' }
            ]
          },
    steered: {},
    turns: {},
    waiting: {}
  }
}

interface TeamSpec {
  section: string
  roomName: string
  bots: readonly [string, string]
  roomFields: Record<string, unknown>
  work: Record<string, unknown>
}

function teamOf(spec: TeamSpec): FakeTeam {
  return {
    bots: [bot('bot-alice', spec.bots[0]), bot('bot-bob', spec.bots[1])],
    sections: [{ id: 'sec-a', name: spec.section, collapsed: false }],
    rooms: [{ id: ROOM, name: spec.roomName, members: ['bot-alice', 'bot-bob'], admin: 'bot-alice', mode: 'admin', sectionId: 'sec-a', ...spec.roomFields }],
    agents: [],
    prefs: { motion: 'quiet' },
    work: spec.work
  } as unknown as FakeTeam
}

/** 数据形状取 room-objects.ts 的解码口径：任务是对象映射、待办是数组、目标是 {title, status, stages[{id, title, status}], current}。 */
const FULL_ROOM: Record<string, unknown> = {
  tasks: {
    'task-1': { id: 'task-1', botId: 'bot-alice', goal: TASK.active, status: 'active', startedAt: 1 },
    'task-2': { id: 'task-2', botId: 'bot-bob', goal: TASK.blocked, status: 'blocked', startedAt: 2 },
    'task-old': { id: 'task-old', botId: 'bot-alice', goal: TASK.history, status: 'done', startedAt: 0 }
  },
  todos: [
    { id: 'todo-1', text: TODO.open, done: false, createdAt: 1 },
    { id: 'todo-2', text: TODO.done, done: true, createdAt: 2 }
  ],
  goal: {
    title: GOAL_TITLE,
    status: 'active',
    current: 'stage-2',
    stages: [
      { id: 'stage-1', title: STAGE.passed, status: 'passed' },
      { id: 'stage-2', title: STAGE.active, status: 'active' }
    ]
  }
}
const SAID_PAIR: readonly [string, string] = [SAID.alice, SAID.bob]
const FULL: FakeTeam = teamOf({ section: '研发', roomName: '平台组', bots: ['Alice', 'Bob'], roomFields: FULL_ROOM, work: workOf({ roomTool: TOOL.room, botTool: TOOL.bot, said: SAID_PAIR }) })

const EN_TEAM: FakeTeam = teamOf({
  section: EN.section,
  roomName: EN.room,
  bots: ['Alice', 'Bob'],
  roomFields: {
    tasks: {
      'task-1': { id: 'task-1', botId: 'bot-alice', goal: EN.taskActive, status: 'active', startedAt: 1 },
      'task-2': { id: 'task-2', botId: 'bot-bob', goal: EN.taskBlocked, status: 'blocked', startedAt: 2 }
    },
    todos: [
      { id: 'todo-1', text: EN.todoOpen, done: false, createdAt: 1 },
      { id: 'todo-2', text: EN.todoDone, done: true, createdAt: 2 }
    ],
    goal: {
      title: EN.goal,
      status: 'active',
      current: 'stage-2',
      stages: [
        { id: 'stage-1', title: EN.stagePassed, status: 'passed' },
        { id: 'stage-2', title: EN.stageActive, status: 'active' }
      ]
    }
  },
  work: workOf({ roomTool: TOOL.room, botTool: TOOL.bot, said: [EN.saidAlice, EN.saidBob] })
})

interface Degraded {
  name: string
  roomFields: Record<string, unknown>
  work: Record<string, unknown>
}

/** 降级夹具：房间数据字段缺失 / 空集合 / 畸形，work 的房间条目同样缺失、为空或畸形。 */
const DEGRADED: Degraded[] = [
  { name: '字段缺失', roomFields: {}, work: workOf({ said: SAID_PAIR }) },
  { name: '空集合', roomFields: { tasks: {}, todos: [], goal: {} }, work: workOf({ rooms: [], said: SAID_PAIR }) },
  { name: '畸形', roomFields: { tasks: 'not-a-map', todos: [{ id: 7, text: 42 }], goal: 41 }, work: workOf({ rooms: 'oops', said: SAID_PAIR }) }
]

interface Session {
  app: ElectronApplication
  page: Page
  userDataDir: string
  /** 渲染进程的 pageerror 与 console.error（启动起收集）。 */
  errors: string[]
  /** 关应用并清理自己建的临时目录。 */
  close(): Promise<void>
}

/** 启动 Electron（独立临时 userData）：装假时钟（春季白天）、减少动态效果（画面稳定），并收集渲染进程报错。 */
async function launchPixel(options: { lang?: 'zh' | 'en' } = {}): Promise<Session> {
  const userDataDir = mkdtempSync(join(tmpdir(), 'dsh-inworld-ud-'))
  seedPixelMode(userDataDir)
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && key !== 'ELECTRON_RENDERER_URL') env[key] = value
  }
  env['XDG_CONFIG_HOME'] = userDataDir
  const locale = options.lang === 'en' ? 'en_US.UTF-8' : 'zh_CN.UTF-8'
  env['LANG'] = locale
  env['LC_ALL'] = locale
  const app = await electron.launch({ args: ['.', `--user-data-dir=${userDataDir}`], env, timeout: 30_000 })
  const close = async (): Promise<void> => {
    try {
      await app.close()
    } catch {
      // 应用可能已在测试中退出。
    }
    rmSync(userDataDir, { recursive: true, force: true })
  }
  let page: Page | undefined
  await expect
    .poll(() => {
      page = app.windows().find((p) => p.url() === PIXEL_URL)
      return page !== undefined
    })
    .toBe(true)
  const main: Page = page!
  const errors: string[] = []
  main.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`))
  main.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console.error: ${message.text()}`)
  })
  // 读全景位图的用例要与真实时钟解耦：既有假时钟冻结到春季白天后 reload
  await installPixelDaylightClock(main)
  await main.emulateMedia({ reducedMotion: 'reduce' })
  return { app, page: main, userDataDir, errors, close }
}

/** 经设置窗口保存带 token 的地址换取会话，等主页面在线且小镇全景可见。 */
async function goOnline(fake: FakeDsh, session: Session): Promise<void> {
  const page = session.page
  await page.locator('button').first().click()
  let settings: Page | undefined
  await expect
    .poll(() => {
      settings = session.app.windows().find((p) => p.url().includes('view=settings'))
      return settings !== undefined
    })
    .toBe(true)
  await settings!.locator('#settings-url').fill(`${fake.baseURL}?token=${VALID_TOKEN}`)
  await settings!.locator('#save').click()
  await expect(page.getByTestId('connection-status')).toHaveAttribute('data-status', 'online', { timeout: 15000 })
  await expect(page.getByTestId('overview')).toBeVisible()
}

/** 在线启动：设置团队并上线。 */
async function onlineSession(fake: FakeDsh, team: FakeTeam, options: { lang?: 'zh' | 'en' } = {}): Promise<Session> {
  fake.setTeam(team)
  const session = await launchPixel(options)
  await goOnline(fake, session)
  return session
}

async function enterRoom(page: Page): Promise<void> {
  await page.locator('[data-testid="room-cell"]').first().click()
  await expect(page.getByTestId('floor-view')).toHaveAttribute('data-level', 'room')
}

/** tokens.pixel.character.status.done 的原色（已完成进度色；位图直写关闭插值，按精确相等匹配）。 */
function statusDoneRgb(): { r: number; g: number; b: number } {
  const tokens = JSON.parse(readFileSync(join(process.cwd(), 'testdata/design/tokens.json'), 'utf8')) as { pixel: { character: { status: Record<string, string> } } }
  const n = Number.parseInt(tokens.pixel.character.status.done.slice(1), 16)
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 }
}
const DONE_RGB = statusDoneRgb()

/** 小镇全景缓冲里 status.done（已完成进度色）的像素数；画布不存在时返回 -1。 */
function countStatusDone(page: Page): Promise<number> {
  return page.evaluate((rgb) => {
    const canvas = document.querySelector('[data-testid="town-canvas"]') as HTMLCanvasElement | null
    const ctx = canvas?.getContext('2d') ?? null
    if (canvas === null || ctx === null) return -1
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data
    let count = 0
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] === rgb.r && data[i + 1] === rgb.g && data[i + 2] === rgb.b && data[i + 3] === 255) count += 1
    }
    return count
  }, DONE_RGB)
}

interface Box {
  x: number
  y: number
  width: number
  height: number
}

async function mustBox(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox()
  if (box === null) throw new Error('element has no box')
  return box
}

/** 两个包围盒是否重叠（相接不算：两轴的重叠都要超过 0.5 CSS 像素）。 */
function crosses(a: Box, b: Box): boolean {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  return w > 0.5 && h > 0.5
}

const layer = (page: Page) => page.getByTestId('inworld-layer')
const panel = (page: Page, kind: PanelKind) => page.getByTestId(PANEL_TESTID[kind])
const hit = (page: Page, kind: string) => page.locator(`[data-testid="scene-hit-target"][data-hit-kind="${kind}"]`)
/** 小人的身体框热区（16×38 源像素）：面板与状态图标的几何断言都相对它来算。 */
const botHit = (page: Page, botId: string) => page.locator(`[data-testid="scene-hit-target"][data-hit-kind="bot"][data-target-id="${botId}"]`)

/** 四块面板都已渲染且带文字（本夹具两个小人都坐工位，身体框与面板列只相接不相交）。 */
async function expectPanelsWithText(page: Page): Promise<void> {
  for (const kind of KINDS) {
    await expect(panel(page, kind)).toHaveCount(1)
    await expect(panel(page, kind)).toHaveAttribute('data-text-visible', 'true')
  }
}

async function storageText(page: Page): Promise<string> {
  return page.evaluate(() => {
    const dump = (storage: Storage): string => {
      const out: string[] = []
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i) ?? ''
        out.push(`${key}=${storage.getItem(key) ?? ''}`)
      }
      return out.join('\n')
    }
    return `${dump(localStorage)}\n${dump(sessionStorage)}`
  })
}

/** 窗口内容区尺寸：用 setContentSize（不含菜单栏的尺寸），等到页面 innerWidth/innerHeight 达到目标再稳定一帧。 */
async function resizeWindow(session: Session, size: { width: number; height: number }): Promise<void> {
  await session.app.evaluate(({ BrowserWindow }, s) => {
    BrowserWindow.getAllWindows()[0]?.setContentSize(s.width, s.height)
  }, size)
  await expect.poll(() => session.page.evaluate(() => [window.innerWidth, window.innerHeight]), { timeout: 5000 }).toEqual([size.width, size.height])
  await session.page.waitForTimeout(150)
}

async function shot(page: Page, name: string): Promise<void> {
  if (EVIDENCE !== undefined && EVIDENCE !== '') {
    mkdirSync(EVIDENCE, { recursive: true })
    await page.screenshot({ path: join(EVIDENCE, name) })
  }
}

/** 当前焦点是否落在信息层内，以及焦点元素的 testid。 */
function focusSite(page: Page): Promise<{ inInfo: boolean; testid: string }> {
  return page.evaluate(() => {
    const el = document.activeElement
    const info = document.querySelector('[data-testid="inworld-layer"]')
    return { inInfo: el !== null && info !== null && info.contains(el), testid: el?.getAttribute('data-testid') ?? '' }
  })
}

const CJK = /[\u4e00-\u9fff]/

test.describe('建筑内部场景内的只读信息面板', () => {
  test('信息面板 ① 房间内部四类面板的数据与点击打开的完整面板一致：白板开放任务卡、便签墙待办、目标条阶段进度、显示器工具名（房间条目优先于 work.bots，无工具的工位不出面板）', async () => {
    const fake = new FakeDsh()
    await fake.start()
    const session = await onlineSession(fake, FULL)
    try {
      const page = session.page
      await enterRoom(page)
      await expect(page.getByTestId('crumb-room')).toContainText('平台组')
      await expectPanelsWithText(page)
      for (const kind of KINDS) {
        await expect(panel(page, kind)).toHaveAttribute('role', 'group')
        await expect(panel(page, kind)).toHaveAttribute('aria-label', PANEL_ARIA_ZH[kind])
        await expect(panel(page, kind)).toHaveAttribute('data-compact', 'false')
      }
      // 白板：2 条开放任务按 startedAt 升序，状态形状之外还有状态文字；历史任务不上白板
      const whiteboard = panel(page, 'whiteboard')
      await expect(whiteboard).toHaveAttribute('data-count', '2')
      await expect(whiteboard).toHaveAttribute('data-overflow', '0')
      const cards = whiteboard.getByTestId('inworld-task-card')
      await expect(cards).toHaveCount(2)
      await expect(cards.nth(0)).toHaveAttribute('data-status', 'active')
      await expect(cards.nth(0)).toHaveText(`${TASK.active} · 进行中`)
      await expect(cards.nth(0)).toHaveAttribute('role', 'note')
      await expect(cards.nth(0)).toHaveAttribute('aria-label', `任务：${TASK.active}（进行中）`)
      await expect(cards.nth(1)).toHaveAttribute('data-status', 'blocked')
      await expect(cards.nth(1)).toHaveText(`${TASK.blocked} · 受阻`)
      await expect(whiteboard).not.toContainText(TASK.history)
      // 便签墙：未完成在前再按 createdAt 升序，勾选形状之外还有完成 / 未完成文字
      const stickyWall = panel(page, 'sticky-wall')
      await expect(stickyWall).toHaveAttribute('data-count', '2')
      const todos = stickyWall.getByTestId('inworld-todo')
      await expect(todos).toHaveCount(2)
      await expect(todos.nth(0)).toHaveAttribute('data-done', 'false')
      await expect(todos.nth(0)).toHaveText(`${TODO.open} · 未完成`)
      await expect(todos.nth(0)).toHaveAttribute('aria-label', `待办：${TODO.open}（未完成）`)
      await expect(todos.nth(1)).toHaveAttribute('data-done', 'true')
      await expect(todos.nth(1)).toHaveText(`${TODO.done} · 已完成`)
      // 目标条：群目标标题 + 已完成 / 总阶段数 + 当前阶段标题与阶段状态（passed 计已完成，goal.current 指向的阶段为当前）
      const goalBar = panel(page, 'goal-bar')
      await expect(goalBar).toHaveAttribute('data-done', '1')
      await expect(goalBar).toHaveAttribute('data-total', '2')
      await expect(goalBar.getByTestId('inworld-goal-title')).toHaveText(GOAL_TITLE)
      await expect(goalBar.getByTestId('inworld-goal-title')).toHaveAttribute('aria-label', `群目标：${GOAL_TITLE}`)
      const progress = goalBar.getByTestId('inworld-goal-progress')
      await expect(progress).toHaveAttribute('data-done', '1')
      await expect(progress).toHaveAttribute('data-total', '2')
      await expect(progress).toHaveAttribute('data-current', '1')
      await expect(progress).toHaveText(`1/2 · ${STAGE.active}`)
      await expect(progress).toHaveAttribute('aria-label', `已完成 1/2 个阶段，当前阶段：${STAGE.active}（进行中）`)
      // 显示器：只有 alice 的工位出面板；工具名取 work.rooms 房间条目的 cargo，而不是 work.bots 的 bash
      const monitors = page.locator('[data-testid="inworld-monitor"]')
      await expect(monitors).toHaveCount(1)
      await expect(monitors).toHaveAttribute('data-bot-id', 'bot-alice')
      await expect(monitors).toHaveAttribute('data-tool', TOOL.room)
      await expect(monitors.getByTestId('inworld-tool')).toHaveText(TOOL.room)
      await expect(monitors.getByTestId('inworld-tool')).toHaveAttribute('aria-label', `正在使用的工具：${TOOL.room}`)
      await expect(layer(page)).not.toContainText(TOOL.bot)
      // 证据图：默认取景的房间（面板都带文字，浮层未开）
      await shot(page, 'inworld-room-default.png')
      // 与点击打开的完整面板一致：白板 → 任务看板（开放任务与历史）、便签墙 → 群待办、目标条 → 群目标与阶段
      await hit(page, 'whiteboard').click()
      const board = page.getByTestId('room-board-view')
      await expect(board).toBeVisible()
      await expect(board.locator('[data-testid="room-task-row"]')).toHaveCount(2)
      await expect(board.locator('[data-testid="room-task-row"]')).toContainText([TASK.active, TASK.blocked])
      await expect(board).toContainText(TASK.history)
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('room-objects-panel')).toBeHidden()
      await hit(page, 'sticky-wall').click()
      const todosView = page.getByTestId('room-todos-view')
      await expect(todosView).toBeVisible()
      await expect(todosView.locator('[data-testid="room-todo-row"]')).toHaveCount(2)
      await expect(todosView.locator('[data-testid="room-todo-row"]')).toContainText([TODO.open, TODO.done])
      await expect(todosView.getByTestId('todo-check-todo-1')).not.toBeChecked()
      await expect(todosView.getByTestId('todo-check-todo-2')).toBeChecked()
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('room-objects-panel')).toBeHidden()
      await hit(page, 'goal-bar').click()
      const goalView = page.getByTestId('room-goal-view')
      await expect(goalView).toBeVisible()
      await expect(goalView).toContainText(GOAL_TITLE)
      await expect(goalView).toContainText(`${STAGE.passed} · passed`)
      await expect(goalView).toContainText(`${STAGE.active} · active`)
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('room-objects-panel')).toBeHidden()
      // 1024 窄窗（右侧浮动列让位后面板仍带文字）供验收看可读性
      await resizeWindow(session, { width: 1024, height: 720 })
      await expectPanelsWithText(page)
      await shot(page, 'inworld-room-1024.png')
    } finally {
      await session.close()
      await fake.stop()
    }
  })

  test('信息面板 ② 小镇全景不显示任何信息面板、进度像素与任务 / 待办 / 目标 / 百分比 / 工具文案，floor-overlays 为空；再进房才显示', async () => {
    const fake = new FakeDsh()
    await fake.start()
    const session = await onlineSession(fake, FULL)
    try {
      const page = session.page
      await enterRoom(page)
      await expectPanelsWithText(page)
      // 小镇全景：面包屑「小镇」回来，画布上只有屋顶外观，没有面板与叠层
      await page.getByTestId('crumb-overview').click()
      await expect(page.getByTestId('overview')).toBeVisible()
      await expect(page.getByTestId('town-canvas')).toBeVisible()
      await page.waitForTimeout(400) // 等全景首帧落定
      await expect(page.locator('[data-testid^="inworld-"]:not([data-testid="inworld-layer"])')).toHaveCount(0)
      await expect(layer(page)).toBeEmpty()
      await expect(page.getByTestId('floor-overlays')).toBeEmpty()
      const body = await page.evaluate(() => document.body.innerText)
      for (const text of [TASK.active, TASK.blocked, TODO.open, TODO.done, GOAL_TITLE, STAGE.active, TOOL.room]) expect(body).not.toContain(text)
      expect(body).not.toContain('%') // 夹具任务不带 progress：全景的整页文本里不该有任何进度百分比
      // 全景缓冲不含已完成进度色（夹具里广场上没有 Bot，建筑内的小人在屋顶之下不画）
      expect(await countStatusDone(page)).toBe(0)
      // 再进房：面板重新出现
      await enterRoom(page)
      await expectPanelsWithText(page)
    } finally {
      await session.close()
      await fake.stop()
    }
  })

  for (const degraded of DEGRADED) {
    test(`信息面板 ③ 房间数据${degraded.name}：不渲染任何信息面板、既有完整面板照常可开，且无 console error / pageerror`, async () => {
      const fake = new FakeDsh()
      await fake.start()
      const session = await onlineSession(fake, teamOf({ section: '研发', roomName: '平台组', bots: ['Alice', 'Bob'], roomFields: degraded.roomFields, work: degraded.work }))
      try {
        const page = session.page
        await enterRoom(page)
        await expect(page.getByTestId('crumb-room')).toContainText('平台组')
        await expect(page.locator('[data-testid^="inworld-"]:not([data-testid="inworld-layer"])')).toHaveCount(0)
        await expect(layer(page)).toBeEmpty()
        await page.waitForTimeout(400) // 给重绘留出报错的时间
        // 既有完整面板照常可开（空态由完整面板自己显示）
        await hit(page, 'whiteboard').click()
        await expect(page.getByTestId('room-board-view')).toBeVisible()
        await hit(page, 'sticky-wall').click()
        await expect(page.getByTestId('room-todos-view')).toBeVisible()
        await hit(page, 'goal-bar').click()
        await expect(page.getByTestId('room-goal-view')).toBeVisible()
        expect(session.errors).toEqual([])
      } finally {
        await session.close()
        await fake.stop()
      }
    })
  }

  test('信息面板 ④ English 模式：面板与条目的可读名称、任务 / 阶段状态、待办与工具文案为英文，页面可见文本无中文，数据文本按原样', async () => {
    const fake = new FakeDsh()
    await fake.start()
    const session = await onlineSession(fake, EN_TEAM, { lang: 'en' })
    try {
      const page = session.page
      await enterRoom(page)
      await expect(page.getByTestId('crumb-room')).toContainText(EN.room)
      await expectPanelsWithText(page)
      for (const kind of KINDS) await expect(panel(page, kind)).toHaveAttribute('aria-label', PANEL_ARIA_EN[kind])
      const cards = panel(page, 'whiteboard').getByTestId('inworld-task-card')
      await expect(cards.nth(0)).toHaveText(`${EN.taskActive} · Active`)
      await expect(cards.nth(0)).toHaveAttribute('aria-label', `Task: ${EN.taskActive} (Active)`)
      await expect(cards.nth(1)).toHaveText(`${EN.taskBlocked} · Blocked`)
      const todos = panel(page, 'sticky-wall').getByTestId('inworld-todo')
      await expect(todos.nth(0)).toHaveText(`${EN.todoOpen} · Open`)
      await expect(todos.nth(0)).toHaveAttribute('aria-label', `To-do: ${EN.todoOpen} (Open)`)
      await expect(todos.nth(1)).toHaveText(`${EN.todoDone} · Done`)
      const goalBar = panel(page, 'goal-bar')
      await expect(goalBar.getByTestId('inworld-goal-title')).toHaveText(EN.goal)
      await expect(goalBar.getByTestId('inworld-goal-title')).toHaveAttribute('aria-label', `Group goal: ${EN.goal}`)
      const progress = goalBar.getByTestId('inworld-goal-progress')
      await expect(progress).toHaveText(`1/2 · ${EN.stageActive}`)
      await expect(progress).toHaveAttribute('aria-label', `1 of 2 stages done，Current stage: ${EN.stageActive} (Active)`)
      const tool = panel(page, 'monitor').getByTestId('inworld-tool')
      await expect(tool).toHaveText(TOOL.room)
      await expect(tool).toHaveAttribute('aria-label', `Tool in use: ${TOOL.room}`)
      // 页面可见文本无未本地化中文（整页，含信息层、气泡与 HUD）；信息层的可读名称同样无中文
      expect(await page.evaluate(() => document.body.innerText)).not.toMatch(CJK)
      const labels = await layer(page).locator('[aria-label]').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label') ?? ''))
      expect(labels.length).toBeGreaterThan(0)
      for (const label of labels) expect(label).not.toMatch(CJK)
      await shot(page, 'inworld-room-english.png')
    } finally {
      await session.close()
      await fake.stop()
    }
  })

  test('信息面板 ⑤ 只读与交互：信息层内没有按钮 / 输入框 / 链接 / 可聚焦元素、pointer-events none、不进 Tab 顺序；白板 / 便签墙 / 目标条 / 小人热区照常可点；Bot 私聊不显示面板；面板文本不写 localStorage / sessionStorage', async () => {
    const fake = new FakeDsh()
    await fake.start()
    const session = await onlineSession(fake, FULL)
    try {
      const page = session.page
      await enterRoom(page)
      await expectPanelsWithText(page)
      const pointerEvents = (locator: Locator): Promise<string> => locator.evaluate((el) => getComputedStyle(el).pointerEvents)
      expect(await pointerEvents(layer(page))).toBe('none')
      const whiteboard = panel(page, 'whiteboard')
      expect(await pointerEvents(whiteboard)).toBe('none')
      expect(await pointerEvents(whiteboard.getByTestId('inworld-task-card').first())).toBe('none')
      await expect(
        page.locator(
          [
            '[data-testid="inworld-layer"] button',
            '[data-testid="inworld-layer"] a',
            '[data-testid="inworld-layer"] input',
            '[data-testid="inworld-layer"] [tabindex]',
            '[data-testid="floor-overlays"] button',
            '[data-testid="floor-overlays"] a',
            '[data-testid="floor-overlays"] input',
            '[data-testid="floor-overlays"] [tabindex]'
          ].join(', ')
        )
      ).toHaveCount(0)
      // Tab 顺序：从面包屑起逐次 Tab 走到全部六个场景热区，焦点从不落进信息层
      await page.getByTestId('crumb-overview').focus()
      const reached: string[] = []
      for (let presses = 0; presses < 80 && reached.filter((testid) => testid === 'scene-hit-target').length < 6; presses++) {
        await page.keyboard.press('Tab')
        const site = await focusSite(page)
        expect(site.inInfo, '焦点落进了信息层').toBe(false)
        reached.push(site.testid)
      }
      expect(reached.filter((testid) => testid === 'scene-hit-target')).toHaveLength(6)
      // 既有热区照常可点：三类对象各打开自己的完整面板，关掉再点下一个
      const objectsPanel = page.getByTestId('room-objects-panel')
      await hit(page, 'whiteboard').click()
      await expect(page.getByTestId('room-board-view')).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(objectsPanel).toBeHidden()
      await hit(page, 'sticky-wall').click()
      await expect(page.getByTestId('room-todos-view')).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(objectsPanel).toBeHidden()
      await hit(page, 'goal-bar').click()
      await expect(page.getByTestId('room-goal-view')).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(objectsPanel).toBeHidden()
      // 小人热区照常可点：进 Alice 的聊天后是 Bot 私聊视图，信息面板不再显示
      await botHit(page, 'bot-alice').click()
      await expect(page.getByTestId('crumb-room')).toContainText('Alice')
      await expect(page.locator('[data-testid^="inworld-"]:not([data-testid="inworld-layer"])')).toHaveCount(0)
      await expect(layer(page)).toBeEmpty()
      // 隐私：两种存储的任何键值都不含任务 / 待办 / 目标 / 工具文本
      const stored = await storageText(page)
      for (const text of [TASK.active, TASK.blocked, TODO.open, TODO.done, GOAL_TITLE, TOOL.room]) expect(stored).not.toContain(text)
    } finally {
      await session.close()
      await fake.stop()
    }
  })

  test('信息面板 ⑥ 减少动态效果：信息照常显示且为静态画面——信息层内没有 CSS 动画 / 过渡，间隔采样的文本与包围盒不变', async () => {
    const fake = new FakeDsh()
    await fake.start()
    const session = await onlineSession(fake, FULL)
    try {
      const page = session.page
      await enterRoom(page)
      await expectPanelsWithText(page)
      await expect(page.getByTestId('speech-bubble')).toHaveCount(2)
      await expect(page.getByTestId('floor-overlays')).toHaveAttribute('data-motion', 'static')
      const motion = await layer(page)
        .locator('*')
        .evaluateAll((els) => els.map((el) => ({ animation: getComputedStyle(el).animationName, transitions: getComputedStyle(el).transitionDuration.split(',').map((part) => part.trim()) })))
      expect(motion.length).toBeGreaterThan(0)
      for (const item of motion) {
        expect(item.animation).toBe('none')
        for (const duration of item.transitions) expect(duration).toBe('0s')
      }
      const snapshot = (): Promise<unknown> =>
        layer(page)
          .locator('[data-panel-id]')
          .evaluateAll((els) =>
            els.map((el) => {
              const r = (el as HTMLElement).getBoundingClientRect()
              return { id: el.getAttribute('data-panel-id'), text: (el as HTMLElement).innerText, box: [r.x, r.y, r.width, r.height].map((n) => Math.round(n * 100) / 100) }
            })
          )
      const before = await snapshot()
      expect(before).toHaveLength(4)
      await page.waitForTimeout(500)
      expect(await snapshot()).toEqual(before)
    } finally {
      await session.close()
      await fake.stop()
    }
  })

  test('信息面板 ⑧ 与气泡 / 名字标签共存：信息层在 floor-overlays 之前（其下）；临时把信息层与气泡层设为可点后，每个名字标签与气泡中心点的最上层元素仍是它自己；面板不压小人的身体框与状态图标', async () => {
    const fake = new FakeDsh()
    await fake.start()
    const session = await onlineSession(fake, FULL)
    try {
      const page = session.page
      await enterRoom(page)
      await expectPanelsWithText(page)
      await expect(page.getByTestId('speech-bubble')).toHaveCount(2)
      await expect(page.getByTestId('name-tag')).toHaveCount(2)
      // DOM 顺序：信息层排在 floor-overlays 之前
      const order = await page.evaluate(() => {
        const info = document.querySelector('[data-testid="inworld-layer"]')
        const overlays = document.querySelector('[data-testid="floor-overlays"]')
        if (info === null || overlays === null) return 'missing'
        return (info.compareDocumentPosition(overlays) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0 ? 'inworld-before-overlays' : 'overlays-not-after-inworld'
      })
      expect(order).toBe('inworld-before-overlays')
      // 遮挡断言（沿用气泡 spec 的做法）：叠层默认 pointer-events:none 会被 elementFromPoint 跳过，
      // 所以先把气泡层、信息层及其下元素临时设为 auto（测完还原），再对每个名字标签与气泡的中心点取最上层元素
      const result = await page.evaluate(() => {
        const info = document.querySelector<HTMLElement>('[data-testid="inworld-layer"]')
        const overlays = document.querySelector<HTMLElement>('[data-testid="floor-overlays"]')
        if (info === null || overlays === null) return { error: 'no inworld-layer or floor-overlays' as string | null, hits: [] as Array<{ key: string; self: boolean; top: string }> }
        const bubbles = Array.from(overlays.querySelectorAll<HTMLElement>('[data-testid="name-tag"], [data-testid="speech-bubble"]'))
        const touched = [overlays, ...bubbles, info, ...Array.from(info.querySelectorAll<HTMLElement>('*'))]
        const saved = touched.map((el) => el.style.pointerEvents)
        for (const el of touched) el.style.pointerEvents = 'auto'
        const hits: Array<{ key: string; self: boolean; top: string }> = []
        try {
          for (const el of bubbles) {
            const r = el.getBoundingClientRect()
            const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
            hits.push({
              key: `${String(el.getAttribute('data-testid'))}:${String(el.getAttribute('data-bot-id'))}`,
              self: top !== null && (top === el || el.contains(top)),
              top: top === null ? 'none' : `${String(top.getAttribute('data-testid') ?? top.className)}`
            })
          }
        } finally {
          touched.forEach((el, i) => {
            el.style.pointerEvents = saved[i] ?? ''
          })
        }
        return { error: null as string | null, hits }
      })
      expect(result.error).toBeNull()
      expect(result.hits.filter((h) => h.key.startsWith('name-tag:'))).toHaveLength(2)
      expect(result.hits.filter((h) => h.key.startsWith('speech-bubble:'))).toHaveLength(2)
      const covered = result.hits.filter((h) => !h.self)
      expect(covered, covered.map((h) => `${h.key} 被 ${h.top} 盖住`).join('\n')).toEqual([])
      // 几何：每块面板与每个小人的身体框、状态图标框（身体框顶上方 21 源像素起、16 源像素高）都不相交
      for (const kind of KINDS) {
        const panelBox = await mustBox(panel(page, kind))
        for (const botId of BOTS) {
          const body = await mustBox(botHit(page, botId))
          const k = body.width / 16
          const icon = { x: body.x, y: body.y - 21 * k, width: body.width, height: 16 * k }
          expect(crosses(panelBox, body), `${kind} 面板压住 ${botId} 的身体框`).toBe(false)
          expect(crosses(panelBox, icon), `${kind} 面板压住 ${botId} 的状态图标`).toBe(false)
        }
      }
      await shot(page, 'inworld-room-with-bubbles.png')
    } finally {
      await session.close()
      await fake.stop()
    }
  })
})
