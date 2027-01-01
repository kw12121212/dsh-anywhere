// @vitest-environment happy-dom
// 只读骨架组件的 DOM 行为测试（electron-office-readonly-shell t4/t5）。
// Shell 依赖 scene-core 已解析的 Atlas 与 SceneSpec：这里用 vi.mock 替换 buildScene，
// 使组件测试不需要真实图集（渲染层保持无 node 依赖；真实图集的绘制由 node 侧的
// draw-floor.render.test 与 e2e 覆盖）。
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { render } from 'preact'
import type { PixelCallResult } from '../../main/pixel-channels'
import type { Scene, SceneAgentSprite, SceneBot } from '../../main/scene/scene'
import { type Atlas, parseAtlas } from '../../main/scene/atlas'
import { parseSceneSpec, type SceneSpec } from '../../main/scene/spec'
import { CELL_OPEN_FLOOR, isWalkable, type Cell, type FloorLayout } from '../../main/scene/layout'
import { bulletinBoardCells } from './bulletin-board'
import { calendarBoardCells, calendarMonthGrid, epochOf, localClock, localDateKey, monthDayCounts } from './town-calendar'
const WAIT_FOR_TIMEOUT_MS = 5_000
// vi.waitFor 默认只等 1 秒（本套测试单用例预算 15 秒）：统一显式 5 秒预算，慢机器/高负载下不因默认值假红；调用处传的 options 可覆盖。
function waitFor<T>(callback: () => T | Promise<T>, options?: { timeout?: number; interval?: number }): Promise<T> {
  return vi.waitFor(callback, { timeout: WAIT_FOR_TIMEOUT_MS, ...options })
}

const scene = {
  tick: 0,
  model: { floors: [], rooms: [], botFacts: [], agents: [], openMembers: [], openFloorId: 'open-floor', homeOf: new Map(), roomById: new Map(), membership: new Map(), sessions: new Map(), factOf: new Map() },
  layoutRules: {},
  layouts: new Map(),
  bots: [],
  agents: [],
  appearanceOf: () => ({ hair: 'a', skin: 'light', body: 'narrow', outfit: 'default', prop: null }),
  agentAppearanceOf: () => ({ hair: 'a', skin: 'light', body: 'narrow', outfit: 'default', prop: null })
}

// buildScene 桩：默认返回固定场景；动画时钟用例经 sceneStub.impl 按（上一场景, tick）返回不同场景（状态机替身）。
// 小镇全景的 DOM 街区与建筑列表与导航只读场景模型（model.floors / rooms），所以替身场景没带模型时，
// 按组件收到的团队快照补一份等价的模型（分组按 sections 顺序、开放工位区恒在最后；房间归分组，未归组归开放工位区）。
const sceneStub = vi.hoisted(() => ({ impl: null as null | ((previous: unknown, tick: number) => unknown) }))
function modelOf(team: unknown): Record<string, unknown> {
  const t = (team ?? {}) as { sections?: { id: string; name?: string }[]; rooms?: { id: string; name?: string; members?: string[]; sectionId?: string | null }[] }
  const sections = t.sections ?? []
  const known = new Set(sections.map((sec) => sec.id))
  const floors = [...sections.map((sec, index) => ({ floorId: sec.id, index, name: sec.name ? sec.name : null })), { floorId: 'open-floor', index: sections.length, name: '开放工位区' }]
  const rooms = (t.rooms ?? []).map((room) => ({
    roomId: room.id,
    floorId: room.sectionId !== null && room.sectionId !== undefined && known.has(room.sectionId) ? room.sectionId : 'open-floor',
    name: room.name ? room.name : null,
    members: room.members ?? [],
    idlePaused: false
  }))
  return { ...scene.model, floors, rooms, roomById: new Map(rooms.map((room) => [room.roomId, room])) }
}
vi.mock('../../main/scene/scene', () => ({
  buildScene: (_spec: unknown, _atlas: unknown, team: unknown, _live: unknown, previous: unknown, tick: number) => {
    const out = (sceneStub.impl === null ? scene : sceneStub.impl(previous, tick)) as { model?: { rooms?: unknown[] } }
    const model = out.model ?? scene.model
    if ((model.rooms?.length ?? 0) !== 0) return out
    const base = modelOf(team)
    return { ...out, model: { ...base, ...model, rooms: base.rooms, floors: base.floors, roomById: base.roomById } }
  }
}))
vi.mock('./canvas-painter', () => ({ createSurface: () => ({ ctx: {}, canvas: {} }), paint: vi.fn() }))
// drawFloor（建筑内部）与 drawTown（小镇全景）换成同一个记录入参的桩（按调用顺序记在同一处）：
// 组件测试只验接线（相位、quiet、上一拍场景、节拍进度、取景），真实绘制由 node 侧渲染测试覆盖
const drawCalls = vi.hoisted(() => vi.fn(() => ({ width: 1, height: 1, data: new Uint8Array(4) })))
vi.mock('./draw-floor', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./draw-floor')>()
  return { ...actual, drawFloor: drawCalls }
})
vi.mock('./draw-town', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./draw-town')>()
  return { ...actual, drawTown: drawCalls }
})
// draw-farm（农场画布，pixel-town-farm-map）同样换成记录入参的桩：组件测试只验接线（农场视图、取景、昼夜、隔离），
// 真实绘制由 node 侧的 draw-farm.test 用真实图集覆盖
const farmDraws = vi.hoisted(() => vi.fn(() => ({ width: 1, height: 1, data: new Uint8Array(4) })))
vi.mock('./draw-farm', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./draw-farm')>()
  return { ...actual, drawFarm: farmDraws }
})

// 音效宿主换成可观测的假宿主（happy-dom 没有 AudioContext）：记录每次实际发声的音序；hidden 可切到「窗口隐藏」。
const soundLog = vi.hoisted(() => ({ notes: [] as unknown[], hidden: false }))
vi.mock('./sound', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sound')>()
  return {
    ...actual,
    browserSoundHost: () => ({ isHidden: () => soundLog.hidden, playNotes: (notes: unknown) => void soundLog.notes.push(notes) })
  }
})

import { SHELL_STRINGS } from './i18n' // 文案表加载时注入双语名称
import { paint } from './canvas-painter'
import { drawFloor, TILE_PX, type AvatarDrawState, type DrawFloorInput, type Viewport } from './draw-floor'
import { drawFarm, type DrawFarmInput } from './draw-farm'
import { BEAT_MS } from './animation-clock'
import { fnv1a32 } from '../../main/scene/appearance'
import { CROP_SPECIES, type CropSpecies } from './farm-crops'
import { SOUND_PATTERNS } from './sound'
import { MAX_SCALE } from './camera'
import { createDaylightTracker, DAYLIGHT_MINUTE_MS, daylightStateAt, floorSceneSignature, Shell, shellControl, staticSignature } from './PixelShell'
import { LEDGER_STORAGE_PREFIX, localDayKey, TOWN_LEDGER_VERSION } from './town-ledger'
import { CELEBRATED_STORAGE_PREFIX, parseTownProjects, projectBoardCell, type TownProject } from './town-development'
import { DAILY_NEWS_VERSION, DAILY_READ_STORAGE_PREFIX, mailboxCell, previousDayKey } from './town-daily-news'
import { buildUsagePayload } from './settings-integrations'
/** 真实项目表（pixel-town-development）：渲染层测试不带 node 类型，经非字面量的动态 import 读文件。 */
const TOWN_PROJECTS_TABLE: unknown = await (async () => {
  // happy-dom 下 import.meta.url 不是 file://，按 vitest 的工作目录（仓库根）定位
  const fs = (await import('node:fs' as string)) as { readFileSync(path: string): Uint8Array }
  const path = (await import('node:path' as string)) as { join(...parts: string[]): string }
  const cwd = (globalThis as unknown as { process: { cwd(): string } }).process.cwd()
  return JSON.parse(new TextDecoder().decode(fs.readFileSync(path.join(cwd, 'assets/pixel/town-projects.json')))) as unknown
})()

const team = {
  revision: 7,
  bots: [
    { id: 'bot-alice', name: 'Alice', sectionId: 'sec-a', sessionId: 's-a', role: '', capabilities: [] },
    { id: 'bot-bob', name: 'Bob', sectionId: null, sessionId: 's-b', role: '', capabilities: [] }
  ],
  sections: [
    { id: 'sec-a', name: '研发', collapsed: false },
    { id: 'sec-b', name: '运营', collapsed: false }
  ],
  rooms: [
    { id: 'room-1', name: '平台组', members: ['bot-alice'], admin: 'bot-alice', mode: 'admin', sectionId: 'sec-a' },
    { id: 'room-2', name: '客服组', members: ['bot-bob'], admin: 'bot-bob', mode: 'admin', sectionId: 'sec-b' }
  ],
  agents: [],
  work: { approvals: [{ id: 'ap-1', roomId: 'room-1', botId: 'bot-alice', tool: 'shell' }] },
  userQuestions: { 's-b': [{ id: 'q-1', question: '继续吗？' }] },
  unread: { 'room-2': 4 },
  readChats: ['room-1']
}

// 图集只给帧清单的最小替身：状态到动作的映射，以及各动作在 down 朝向登记的帧数（idle 2、work 4、raise 2、walk 2、error/done 1）
const frame = (anim: string, index: number): Record<string, unknown> => ({ id: `${anim}-down-${index}`, anim, dir: 'down', index, layout: 'down', flip: false, showProp: false, bob: 0, resolvedDir: 'down' })
// 【适配理由】玩家化身的外观由帧清单登记的 avatar / hash / dimensions 派生（electron-office-player-avatar），外壳挂载时会算一次；
// 既有图集替身只有 stateAnims 与帧清单，这里按真实帧清单的形态补一份最小的派生登记，既有断言不变。
const dimension = (offset: number, variants: string[]): Record<string, unknown> => ({ reduce: 'modulo', bits: 4, offset, variants })
const atlas = {
  derivation: {
    stateAnims: { idle: 'idle', working: 'work', waiting: 'raise', paused: 'idle', error: 'error', offline: 'idle', done: 'done' },
    hash: { algorithm: 'fnv1a32', encoding: 'utf8', offsetUnit: 'bit' },
    dimensions: { hair: dimension(0, ['a', 'b']), skin: dimension(4, ['light', 'tan']), body: dimension(8, ['narrow', 'wide']) },
    avatar: { seedFrom: 'local.avatarSeed', outfit: 'default', prop: null }
  },
  frames: [frame('idle', 0), frame('idle', 1), frame('work', 0), frame('work', 1), frame('work', 2), frame('work', 3), frame('raise', 0), frame('raise', 1), frame('walk', 0), frame('walk', 1), frame('error', 0), frame('done', 0)]
} as never
const spec = { int: () => 4 } as never // doneTicks 取自场景规格 states-done

// Preact 的 effect 挂载与状态更新需要几轮 tick 才落到 DOM
// 等到条件成立（每 stepMs 轮询，超时抛出带说明的错误）：替代「固定 sleep 后同步断言」——coverage 插桩加并发时
// sleep 到点往往还没渲染 / 还没推进，等条件而不是等时间才确定。meets 把一条断言包成布尔，谓词里可逐字复用原断言。
let lastMiss: unknown = null
function meets(check: () => void): boolean {
  try {
    check()
    return true
  } catch (e) {
    lastMiss = e
    return false
  }
}
async function waitUntil(check: () => boolean, timeoutMs = 4000, stepMs = 20): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() >= deadline) {
      const why = lastMiss instanceof Error ? `；最后一次未满足：${lastMiss.message.split('\n')[0]}` : ''
      throw new Error(`waitUntil timed out after ${timeoutMs}ms${why}`)
    }
    await new Promise((r) => setTimeout(r, Math.min(stepMs, Math.max(0, deadline - Date.now()))))
  }
}
async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0))
}

const hosts: HTMLElement[] = []
function mount(props: Record<string, unknown> = {}): HTMLElement {
  const host = document.createElement('div')
  document.body.appendChild(host)
  hosts.push(host)
  render(<Shell lang="zh" platform="linux" team={team} online={true} atlas={atlas} spec={spec} {...props} />, host)
  return host
}

afterEach(() => {
  // 真正卸载组件：停掉动画时钟与重绘调度器，不让定时器跨用例泄漏
  for (const host of hosts) render(null, host)
  hosts.length = 0
  sceneStub.impl = null
  // 音效静音与音量存在本机 localStorage：点过顶栏静音按钮的用例不能把静音态带给后面的挂载
  try {
    localStorage.removeItem('dsh.pixel.sound.muted')
    localStorage.removeItem('dsh.pixel.sound.volume')
    // 聊天对话框的收起偏好也按 targetId 记在 localStorage：不能把收起态带给后面的挂载
    localStorage.removeItem('dsh.pixel.chat.dialog.collapsed')
  } catch {
    // 没有 localStorage 的环境按默认值启动
  }
  soundLog.hidden = false
  document.body.innerHTML = ''
})

/**
 * stage 的 CSS 尺寸桩（left/top 为 0；happy-dom 里量出来恒为 0）。聊天对话框的宽度按 pixel.css 的 clamp(18rem, 28vw, 22rem) 给定——
 * 镜头为右侧浮动列让出「列宽 + 16px」（electron-office-fullscreen-scene；列里有展开的对话框或停在列顶的审批浮层时都让位）；其余元素沿用 stage 尺寸（既有夹具口径）。
 */
function stubStageSize(width: number, height: number): void {
  const dialogWidth = Math.min(352, Math.max(288, 0.28 * width))
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const w = this.classList.contains('pixel-chat-dialog') ? dialogWidth : width
    return { width: w, height, top: 0, left: 0, right: w, bottom: height, x: 0, y: 0, toJSON: () => ({}) } as DOMRect
  })
}

describe('Shell > 两级导航', () => {
  it('小镇全景 → 建筑内部 → 面包屑「小镇」返回小镇全景，面包屑为「小镇 › 建筑名」', async () => {
    const host = mount()
    await flush()
    expect(host.querySelector('[data-testid="overview"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="crumb-overview"]')?.textContent).toBe('小镇')
    expect(host.querySelector('[data-testid="crumb-overview"]')?.getAttribute('aria-current')).toBe('page')
    ;(host.querySelector('[data-testid="room-cell"]') as HTMLButtonElement).click()
    await flush()
    expect(host.querySelector('[data-testid="floor-view"]')?.getAttribute('data-level')).toBe('room')
    expect(host.querySelector('[data-testid="overview"]')).toBeNull()
    expect(host.querySelector('[data-testid="crumb-sep"]')?.textContent).toBe('›')
    expect(host.querySelector('[data-testid="crumb-sep"]')?.getAttribute('aria-hidden')).toBe('true')
    expect(host.querySelector('[data-testid="crumb-room"]')?.textContent).toContain('平台组')
    expect(host.querySelector('[data-testid="crumb-floor"]')).toBeNull()
    expect(host.querySelector('[data-testid="chat-placeholder"]')).not.toBeNull()
    ;(host.querySelector('[data-testid="crumb-overview"]') as HTMLButtonElement).click()
    await flush()
    expect(host.querySelector('[data-testid="overview"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="floor-view"]')).toBeNull()
    expect(host.querySelector('[data-testid="crumb-sep"]')).toBeNull()
  })
})

describe('Shell > 总览房间列表', () => {
  it('每个街区一个带可读名称的 ul，建筑是 button；没有建筑的分组不单列（广场不是街区）', async () => {
    const host = mount()
    await flush()
    const lists = host.querySelectorAll('.pixel-overview__rooms')
    expect(lists.length).toBe(2) // 研发、运营；开放工位区没有建筑
    for (const ul of lists) expect(ul.getAttribute('aria-label')).toBeTruthy()
    expect([...host.querySelectorAll('.pixel-overview__floor h2')].map((h) => h.textContent)).toEqual(['研发', '运营'])
    expect(host.querySelector('.pixel-overview h1')?.textContent).toBe('小镇全景')
    expect(host.querySelectorAll('[data-testid="room-cell"]').length).toBe(2)
    // 招牌叠层：每栋建筑一块，带房间 id，显示群名与成员数，对读屏隐藏
    const signs = [...host.querySelectorAll<HTMLElement>('[data-testid="town-sign"]')]
    expect(signs.map((el) => el.dataset.roomId)).toEqual(['room-1', 'room-2'])
    expect(signs[0]?.textContent).toContain('平台组')
    expect(signs[0]?.parentElement?.getAttribute('aria-hidden')).toBe('true')
    // 街区跳转：整镇、广场与各街区
    const options = [...host.querySelectorAll<HTMLOptionElement>('[data-testid="block-jump"] option')].map((o) => o.textContent)
    expect(options).toEqual(['整镇', '广场', '研发，1 栋建筑', '运营，1 栋建筑'])
  })

  it('有等待处理项的房间亮角标并写进可读名称', async () => {
    const host = mount()
    await flush()
    const room1 = [...host.querySelectorAll('[data-testid="room-cell"]')].find((c) => c.textContent?.includes('平台组')) as HTMLElement
    const room2 = [...host.querySelectorAll('[data-testid="room-cell"]')].find((c) => c.textContent?.includes('客服组')) as HTMLElement
    expect(room1.getAttribute('data-pending')).toBe('true') // 审批 ap-1 在 room-1
    expect(room1.getAttribute('aria-label')).toContain('等待处理')
    expect(room2.getAttribute('data-pending')).toBe('true') // 提问 q-1 的会话 s-b 属于成员 bot-bob
    expect(room2.getAttribute('aria-label')).toContain('等待处理')
  })
})

describe('Shell > 搜索与需要你', () => {
  it('搜索：输入即筛选，确认进入目标', async () => {
    const host = mount()
    await flush()
    ;(host.querySelector('[data-testid="open-search"]') as HTMLButtonElement).click()
    await flush()
    const input = host.querySelector('[data-testid="search-input"]') as HTMLInputElement
    input.value = 'alice'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await flush()
    expect(host.querySelectorAll('[data-testid="search-hit"]').length).toBe(1)
    ;(host.querySelector('[data-testid="search-hit"]') as HTMLButtonElement).click()
    await flush()
    expect(host.querySelector('[data-testid="search-panel"]')).toBeNull()
    expect(host.querySelector('[data-testid="floor-view"]')).not.toBeNull()
  })

  it('需要你：总数与分节，点击跳到聊天占位，面板内无输入框（不含写操作）', async () => {
    const host = mount()
    await flush()
    ;(host.querySelector('[data-testid="open-needsyou"]') as HTMLButtonElement).click()
    await flush()
    expect(host.querySelector('[data-testid="needsyou-total"]')?.textContent).toContain('2')
    expect([...host.querySelectorAll('.pixel-panel__section')].map((s) => s.getAttribute('data-kind'))).toEqual(['question', 'approval'])
    expect(host.querySelector('[data-testid="needsyou-panel"] input')).toBeNull()
    ;(host.querySelector('[data-testid="needsyou-item"]') as HTMLButtonElement).click()
    await flush()
    expect(host.querySelector('[data-testid="chat-placeholder"]')).not.toBeNull()
  })
})

describe('Shell > 未读、离线与快捷键', () => {
  it('未读由团队数据与已读集合派生', async () => {
    const host = mount()
    await flush()
    expect(host.querySelector('[data-testid="unread-total"]')?.textContent).toContain('4')
  })

  it('离线时状态条显示离线提示', async () => {
    const host = mount({ online: false })
    await flush()
    expect(host.querySelector('.pixel-shell__offline')?.textContent).toBe('离线')
  })

  it('Ctrl+K 与 Ctrl+1 打开对应面板，Escape 关闭', async () => {
    mount()
    await flush()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }))
    await flush()
    expect(document.querySelector('[data-testid="search-panel"]')).not.toBeNull()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '1', ctrlKey: true, bubbles: true }))
    await flush()
    expect(document.querySelector('[data-testid="needsyou-panel"]')).not.toBeNull()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flush()
    expect(document.querySelector('[data-testid="needsyou-panel"]')).toBeNull()
  })
})

describe('Shell > 提醒横幅与 English', () => {
  it('提醒经控制句柄推进来后显示为可跳转横幅', async () => {
    mount()
    await flush()
    const { shellControl } = await import('./PixelShell')
    shellControl()?.pushNotice({ seq: 1, time: 1, botId: 'bot-alice', name: 'Alice', kind: 'message', text: '新消息' })
    await flush()
    const banner = document.querySelector('[data-testid="notice-banner"]')
    expect(banner).not.toBeNull()
    expect(banner?.textContent).toContain('新消息')
    ;(banner as HTMLButtonElement).click()
    await flush()
    expect(document.querySelector('[data-testid="floor-view"]')).not.toBeNull()
  })

  it('English 模式下界面文案为英文', async () => {
    const host = mount({ lang: 'en' })
    await flush()
    // 夹具的群名与分组名是中文数据（服务端给的），不属于界面文案：只断言顶栏与页面标题里的界面文案
    const openFloor = [...host.querySelectorAll('.pixel-overview__floor')].find((f) => f.querySelector('h2')?.textContent === '研发')?.nextElementSibling
    // 顶栏操作按钮已改为像素图标按钮：可读名称在各按钮的 aria-label 上，连同顶栏文本一起锁定
    const bar = host.querySelector('.pixel-shell__bar')
    const barLabels = [...(bar?.querySelectorAll('button[aria-label]') ?? [])].map((b) => b.getAttribute('aria-label') ?? '')
    const chrome = [bar?.textContent, ...barLabels, host.querySelector('.pixel-overview h1')?.textContent].join('\n')
    expect(chrome).not.toMatch(/[\u4e00-\u9fff]/)
    expect(chrome).toContain('Needs you')
    expect(barLabels).toContain('Search')
    expect(barLabels).toContain('Settings')
    // 街区标题是分组名（数据），界面文案部分（标题、街区跳转的可读名称与选项前缀）无中文
    expect(host.querySelector('.pixel-overview h1')?.textContent).toBe('Town')
    expect(host.querySelector('[data-testid="block-jump"]')?.getAttribute('aria-label')).toBe('Jump to a block')
    expect(host.querySelector('[data-testid="crumb-overview"]')?.textContent).toBe('Town')
    void openFloor
  })

  it('顶栏操作按钮是像素图标按钮：各有双语 aria-label 与快捷键 title，图标 svg 对读屏隐藏、按钮无可读文字', async () => {
    const host = mount()
    await flush()
    // title 保留原快捷键提示：Linux 平台 shortcutFor 给出小写组合键，搜索与需要你用文案表原文（含 K 与 1）
    const expectations: Array<[string, string, string]> = [
      ['sound-mute-btn', '静音', ''],
      ['open-manage-bots', 'Bot 与群', 'shift+b'],
      ['open-manage-agents', 'Agent 管理', 'shift+a'],
      ['open-manage-memory', '记忆管理', 'shift+m'],
      ['open-settings', '系统设置', 'shift+s'],
      ['open-offline', '离线与缓存', '离线与缓存'],
      ['open-search', '搜索', 'K'],
      ['open-needsyou', '需要你（2）', '1']
    ]
    for (const [testid, label, titlePart] of expectations) {
      const button = host.querySelector(`[data-testid="${testid}"]`) as HTMLButtonElement
      expect(button, testid).not.toBeNull()
      expect(button.classList.contains('pixel-icon-btn'), testid).toBe(true)
      expect(button.getAttribute('aria-label'), testid).toBe(label)
      if (titlePart !== '') expect(button.getAttribute('title'), testid).toContain(titlePart)
      const svg = button.querySelector('svg')
      expect(svg?.getAttribute('aria-hidden'), testid).toBe('true')
      expect(svg?.getAttribute('shape-rendering'), testid).toBe('crispEdges')
    }
    // 图标按钮的可见文字全部消失，只剩「需要你」的数量角标（对读屏隐藏）
    expect((host.querySelector('[data-testid="open-search"]') as HTMLElement).textContent?.trim()).toBe('')
    const badge = host.querySelector('[data-testid="open-needsyou"] .pixel-icon-btn__badge')
    expect(badge?.getAttribute('aria-hidden')).toBe('true')
    expect(badge?.textContent).toBe('2')
    // 浏览器按钮只在团队数据声明 browser 字段时出现
    expect(host.querySelector('[data-testid="open-manage-browser"]')).toBeNull()
    // 静音：图标不变，aria-pressed 与 aria-label 切换
    const muted = host.querySelector('[data-testid="sound-mute-btn"]') as HTMLButtonElement
    expect(muted.getAttribute('aria-pressed')).toBe('false')
    muted.click()
    await flush()
    expect(muted.getAttribute('aria-pressed')).toBe('true')
    expect(muted.getAttribute('aria-label')).toBe('取消静音')
  })

  it('传入在线快照时顶栏渲染状态灯与紧凑提示条；不传快照（既有挂法）时不渲染', async () => {
    const snapshot = {
      status: 'online',
      capabilityMode: 'legacy',
      versionHint: { dsBot: '0.4.3', dsh: '0.2.2' },
      counts: { bots: 2, rooms: 2, sections: 2, agents: 0 },
      revision: 1,
      lastEventAt: null
    } as never
    const host = mount({ snapshot })
    await flush()
    const lamp = host.querySelector('.pixel-shell__bar [data-testid="connection-status"]')
    expect(lamp?.getAttribute('data-status')).toBe('online')
    expect(lamp?.getAttribute('role')).toBe('status')
    expect(lamp?.getAttribute('aria-label')).toBe('连接状态: 在线')
    expect(host.querySelector('[data-testid="version-hint"]')?.textContent).toContain('0.4.3')
    expect(host.querySelector('[data-testid="legacy-hint"]')).not.toBeNull()
    // 在线时完整状态面板的标题与计数不进入外壳
    expect(host.querySelector('.pixel-status')).toBeNull()
    expect(host.querySelector('[data-testid="team-counts"]')).toBeNull()

    const bare = mount()
    await flush()
    expect(bare.querySelector('[data-testid="connection-status"]')).toBeNull()
    expect(bare.querySelector('[data-testid="version-hint"]')).toBeNull()
  })

  // 缓存内容先上屏时的状态灯与离线徽标（fix-offline-first-display）：外壳带着非在线快照挂载是常态，
  // 顶栏状态灯如实显示连接中 / 重连中（不伪装在线），离线徽标与面包屑只在真实断开（重连中）时出现。
  // 入参 online 与入口一致：快照非在线即 false。
  describe('缓存优先显示时的状态灯与离线徽标', () => {
    const snapshotOf = (status: 'connecting' | 'reconnecting'): Record<string, unknown> => ({
      status,
      capabilityMode: 'declared',
      versionHint: null,
      counts: { bots: 2, rooms: 2, sections: 2, agents: 0 },
      revision: 1,
      lastEventAt: null
    })
    const lampOf = (host: HTMLElement): Element | null => host.querySelector('.pixel-shell__bar [data-testid="connection-status"]')

    it('缓存内容显示时顶栏状态灯按真实连接状态显示', async () => {
      const host = mount({ online: false, snapshot: snapshotOf('connecting') })
      await waitUntil(() => meets(() => expect(lampOf(host)).not.toBeNull()))
      const lamp = lampOf(host)
      expect(lamp?.getAttribute('data-status')).toBe('connecting')
      expect(lamp?.getAttribute('role')).toBe('status')
      expect(lamp?.getAttribute('aria-label')).toBe('连接状态: 连接中')
      // 缓存内容照常显示，不因连接中而空白
      expect(host.querySelector('.pixel-overview h1')?.textContent).toBe('小镇全景')
      expect(host.querySelector('[data-testid="room-cell"]')).not.toBeNull()
    })

    it('离线和重连中不伪装在线', async () => {
      const host = mount({ online: false, snapshot: snapshotOf('reconnecting') })
      await waitUntil(() => meets(() => expect(lampOf(host)?.getAttribute('data-status')).toBe('reconnecting')))
      expect(lampOf(host)?.getAttribute('aria-label')).toBe('连接状态: 重连中')
      // 整个外壳没有任何元素把状态标成在线
      expect(host.querySelector('[data-status="online"]')).toBeNull()
    })

    it('连接中不显示离线徽标', async () => {
      const host = mount({ online: false, snapshot: snapshotOf('connecting') })
      await waitUntil(() => meets(() => expect(lampOf(host)).not.toBeNull()))
      expect(host.querySelector('[data-testid="shell-offline-badge"]')).toBeNull()
      expect(host.querySelector('[data-testid="crumb-offline"]')).toBeNull()
      expect(lampOf(host)?.getAttribute('data-status')).toBe('connecting')
      // 进到建筑内部：面包屑里同样没有离线项
      ;(host.querySelector('[data-testid="room-cell"]') as HTMLButtonElement).click()
      await waitUntil(() => meets(() => expect(host.querySelector('[data-testid="floor-view"]')).not.toBeNull()))
      expect(host.querySelector('nav[aria-label="面包屑"] [data-testid="crumb-offline"]')).toBeNull()
    })

    it('重连中显示离线徽标与面包屑', async () => {
      const host = mount({ online: false, snapshot: snapshotOf('reconnecting') })
      await waitUntil(() => meets(() => expect(host.querySelector('[data-testid="shell-offline-badge"]')).not.toBeNull()))
      expect(host.querySelector('[data-testid="shell-offline-badge"]')?.textContent).toBe('离线')
      expect(host.querySelector('nav[aria-label="面包屑"] [data-testid="crumb-offline"]')?.textContent).toBe('离线')
      expect(lampOf(host)?.getAttribute('data-status')).toBe('reconnecting')
    })
  })

  it('面包屑与列表缺名显示通用名称：缺名分组「街区」、缺名房间「房间」、缺名 Bot「Bot」，绝不出现原始 id', async () => {
    const nameless = {
      ...team,
      sections: [{ id: 'sec-x', name: '', collapsed: false }],
      rooms: [{ id: 'room-raw-id', name: '', members: ['session-raw-bot-id'], admin: 'session-raw-bot-id', mode: 'admin', sectionId: 'sec-x' }],
      bots: [
        { id: 'bot-alice', name: 'Alice', sectionId: null, sessionId: 's-a', role: '', capabilities: [] },
        { id: 'session-raw-bot-id', name: '', sectionId: null, sessionId: 's-c', role: '', capabilities: [] }
      ],
      work: {},
      userQuestions: {}
    }
    const host = mount({ team: nameless })
    await flush()
    // 列表：缺名的分组显示「街区」、缺名的房间显示「房间」
    expect(host.querySelector('.pixel-overview__floor h2')?.textContent).toBe('街区')
    expect(host.querySelector('[data-testid="room-cell"] .pixel-overview__cell-name')?.textContent).toBe('房间')
    ;(host.querySelector('[data-testid="room-cell"]') as HTMLButtonElement).click()
    await flush()
    expect(host.querySelector('[data-testid="crumb-room"]')?.textContent).toBe('房间')
    expect(host.querySelector('[data-testid="chat-placeholder"]')?.getAttribute('aria-label')).toBe('房间 的聊天面板')
    // 从成员列表进入缺名 Bot 的聊天：面包屑显示通用名称「Bot」（成员列表在对话框的「成员」页签里）
    ;(host.querySelector('[data-testid="chat-dialog-tab-members"]') as HTMLButtonElement).click()
    await flush()
    ;(host.querySelector('.pixel-floor__members button') as HTMLButtonElement).click()
    await flush()
    expect(host.querySelector('[data-testid="crumb-room"]')?.textContent).toBe('Bot')
    const crumbs = host.querySelector('.pixel-shell__crumbs')?.textContent ?? ''
    expect(crumbs).not.toMatch(/room-raw-id|session-raw-bot-id|sec-x/)
    // 有名数据照常显示名称（既有行为不退化）
    const named = mount()
    await flush()
    ;(named.querySelector('[data-testid="room-cell"]') as HTMLButtonElement).click()
    await flush()
    expect(named.querySelector('[data-testid="crumb-room"]')?.textContent).toBe('平台组')
  })
})

describe('Shell > 音效（electron-office-chat-ops-wiring）', () => {
  it('提醒按 kind 触发对应音效（消息到达/审批待处理/完成/错误），未登记的 kind 不响；静音后 host 不再被调用', async () => {
    soundLog.notes.length = 0
    const host = mount()
    await flush()
    const { shellControl } = await import('./PixelShell')
    shellControl()?.pushNotice({ seq: 1, time: 1, botId: 'bot-alice', name: 'Alice', kind: 'message', text: '新消息' })
    shellControl()?.pushNotice({ seq: 2, time: 2, botId: 'bot-alice', name: 'Alice', kind: 'approval', text: '审批' })
    shellControl()?.pushNotice({ seq: 3, time: 3, botId: 'bot-alice', name: 'Alice', kind: 'done', text: '完成' })
    shellControl()?.pushNotice({ seq: 4, time: 4, botId: 'bot-alice', name: 'Alice', kind: 'blocked', text: '异常' })
    shellControl()?.pushNotice({ seq: 5, time: 5, botId: 'bot-alice', name: 'Alice', kind: 'not-a-kind', text: 'x' })
    await flush()
    expect(soundLog.notes).toHaveLength(4)

    ;(host.querySelector('[data-testid="sound-mute-btn"]') as HTMLButtonElement).click()
    await flush()
    expect(host.querySelector('[data-testid="sound-mute-btn"]')?.getAttribute('aria-pressed')).toBe('true')
    shellControl()?.pushNotice({ seq: 6, time: 6, botId: 'bot-alice', name: 'Alice', kind: 'message', text: '静音后' })
    await flush()
    expect(soundLog.notes).toHaveLength(4)
  })

  it('新快照的待处理项变多时响一次「审批待处理」；不变少不响', async () => {
    soundLog.notes.length = 0
    const host = mount()
    await flush()
    expect(soundLog.notes).toHaveLength(0)
    const morePending = { ...team, work: { approvals: [...team.work.approvals, { id: 'ap-2', roomId: 'room-1', botId: 'bot-alice', tool: 'shell' }] } }
    render(<Shell lang="zh" platform="linux" team={morePending} online={true} atlas={atlas} spec={spec} />, host)
    await flush()
    expect(soundLog.notes).toHaveLength(1)
    render(<Shell lang="zh" platform="linux" team={team} online={true} atlas={atlas} spec={spec} />, host)
    await flush()
    expect(soundLog.notes).toHaveLength(1)
  })
})

describe('Shell > 离线提示、离线面板与管控门控（electron-office-chat-ops-wiring）', () => {
  afterEach(() => {
    delete (window as { dshPixel?: unknown }).dshPixel
  })

  it('离线队列占用显示与清除附件队列', async () => {
    const offlineListQueue = vi.fn(async () => [
      {
        localId: 'q1',
        targetId: 'room-1',
        mode: 'room',
        requestId: 'r1',
        text: 'pic note',
        status: 'queued',
        createdAt: 1,
        attachments: [
          { kind: 'image', name: 'a.png', bytes: 1048576 },
          { kind: 'file', name: 'b.bin', bytes: 524288 }
        ]
      },
      { localId: 'q2', targetId: 'room-1', mode: 'room', requestId: 'r2', text: 'plain note', status: 'queued', createdAt: 2 }
    ])
    const offlineQueueUsage = vi.fn(async () => ({ count: 2, maxCount: 128, attachmentBytes: 1572864, maxAttachmentBytes: 536870912 }))
    const offlineClearAttachmentQueue = vi.fn(async () => true)
    const offlineClearCache = vi.fn(async () => true)
    ;(window as { dshPixel?: unknown }).dshPixel = { offlineListQueue, offlineQueueUsage, offlineClearAttachmentQueue, offlineClearCache }
    const host = mount({ online: false })
    await flush()
    await waitFor(() => expect(host.querySelector('[data-testid="open-offline"]')).not.toBeNull())
    ;(host.querySelector('[data-testid="open-offline"]') as HTMLButtonElement).click()
    await flush()
    // 预算 1000ms 须早于产品 1500ms 兜底轮询，否则「立即读取」坏掉时会被兜底救回
    await waitFor(() => expect(offlineQueueUsage).toHaveBeenCalledTimes(1), { timeout: 1_000 })
    // 打开面板即显示当前源的条数 / 上限与附件字节 / 上限
    expect(offlineQueueUsage).toHaveBeenCalledTimes(1)
    const usage = host.querySelector('[data-testid="offline-queue-usage"]')?.textContent ?? ''
    expect(usage).toContain('队列 2/128 条')
    expect(usage).toContain('1.5 MiB/512.0 MiB')
    // 队列行：状态文本元素严格是「{text} · {状态}」（兼容 e2e），附件名在兄弟元素
    expect([...host.querySelectorAll('[data-testid="offline-queue-item"]')].map((el) => el.textContent)).toEqual([
      'pic note · 排队中',
      'plain note · 排队中'
    ])
    expect(host.querySelector('[data-testid="offline-queue-item-attachments"]')?.textContent).toBe('附件: a.png, b.bin')
    // 清除附件队列要二次确认：第一次点击只出确认、不调用；取消也不调用
    const clearBtn = host.querySelector('[data-testid="offline-clear-attachments-btn"]') as HTMLButtonElement
    clearBtn.click()
    await flush()
    expect(offlineClearAttachmentQueue).not.toHaveBeenCalled()
    expect(host.querySelector('[data-testid="offline-clear-attachments-confirm"]')).not.toBeNull()
    ;(host.querySelector('[data-testid="offline-clear-attachments-cancel-btn"]') as HTMLButtonElement).click()
    await flush()
    expect(offlineClearAttachmentQueue).not.toHaveBeenCalled()
    expect(host.querySelector('[data-testid="offline-clear-attachments-confirm"]')).toBeNull()
    // 确认后调用一次、显示结果并刷新队列与占用；清缓存是另一个按钮，不受影响
    clearBtn.click()
    await flush()
    await waitFor(() => expect(host.querySelector('[data-testid="offline-clear-attachments-confirm-btn"]')).not.toBeNull())
    ;(host.querySelector('[data-testid="offline-clear-attachments-confirm-btn"]') as HTMLButtonElement).click()
    await flush()
    await waitFor(() => expect(offlineClearAttachmentQueue).toHaveBeenCalledTimes(1))
    expect(offlineClearAttachmentQueue).toHaveBeenCalledTimes(1)
    expect(host.querySelector('[data-testid="offline-attachments-cleared"]')?.textContent).toContain('离线附件队列已清除')
    expect(offlineQueueUsage.mock.calls.length).toBeGreaterThanOrEqual(2)
    expect(offlineListQueue.mock.calls.length).toBeGreaterThanOrEqual(2)
    expect(offlineClearCache).not.toHaveBeenCalled()
  })

  it('未发送行可重试与删除', async () => {
    const offlineListQueue = vi.fn(async () => [
      {
        localId: 'f1',
        targetId: 'room-1',
        mode: 'room',
        requestId: 'r1',
        text: 'bad note',
        status: 'failed',
        createdAt: 1,
        attachments: [{ kind: 'file', name: 'x.bin', bytes: 3 }]
      }
    ])
    const offlineRetryQueueItem = vi.fn(async () => true)
    const offlineRemoveQueueItem = vi.fn(async () => true)
    ;(window as { dshPixel?: unknown }).dshPixel = { offlineListQueue, offlineRetryQueueItem, offlineRemoveQueueItem }
    const host = mount({ online: false })
    await flush()
    await waitFor(() => expect(host.querySelector('[data-testid="open-offline"]')).not.toBeNull())
    ;(host.querySelector('[data-testid="open-offline"]') as HTMLButtonElement).click()
    await flush()
    // 预算 1000ms 须早于产品 1500ms 兜底轮询，否则「立即读取」坏掉时会被兜底救回
    await waitFor(() => expect(host.querySelector('[data-testid="offline-queue-row"]')?.getAttribute('data-status')).toBe('failed'), { timeout: 1_000 })
    const row = host.querySelector('[data-testid="offline-queue-row"]')
    expect(row?.getAttribute('data-status')).toBe('failed')
    expect(host.querySelector('[data-testid="offline-queue-item"]')?.textContent).toBe('bad note · 未发出')
    expect(host.querySelector('[data-testid="offline-queue-item-attachments"]')?.textContent).toBe('附件: x.bin')
    // 未发送行提供重试与删除：点重试调 offlineRetryQueueItem 并刷新队列；点删除调 offlineRemoveQueueItem 并刷新
    const listsAfterOpen = offlineListQueue.mock.calls.length
    ;(host.querySelector('[data-testid="offline-retry-btn"]') as HTMLButtonElement).click()
    await flush()
    await waitFor(() => expect(offlineRetryQueueItem).toHaveBeenCalledTimes(1))
    expect(offlineRetryQueueItem).toHaveBeenCalledTimes(1)
    expect(offlineRetryQueueItem).toHaveBeenCalledWith('f1')
    expect(offlineListQueue.mock.calls.length).toBe(listsAfterOpen + 1)
    ;(host.querySelector('[data-testid="offline-remove-btn"]') as HTMLButtonElement).click()
    await flush()
    await waitFor(() => expect(offlineRemoveQueueItem).toHaveBeenCalledTimes(1))
    expect(offlineRemoveQueueItem).toHaveBeenCalledTimes(1)
    expect(offlineRemoveQueueItem).toHaveBeenCalledWith('f1')
    expect(offlineListQueue.mock.calls.length).toBe(listsAfterOpen + 2)
  })

  it('清除附件队列跳过发送中', async () => {
    // 补发中的行（恢复在线后主进程正在发送）：不提供重试 / 删除；清除附件队列交由主进程处理，发送中行由主进程保留
    const queue = [
      {
        localId: 's1',
        targetId: 'room-1',
        mode: 'room',
        requestId: 'r1',
        text: 'sending note',
        status: 'sending',
        createdAt: 1,
        attachments: [{ kind: 'image', name: 'a.png', bytes: 10 }]
      },
      { localId: 'q1', targetId: 'room-1', mode: 'room', requestId: 'r2', text: 'queued note', status: 'queued', createdAt: 2 }
    ]
    const offlineListQueue = vi.fn(async () => queue)
    const offlineQueueUsage = vi.fn(async () => ({ count: 2, maxCount: 128, attachmentBytes: 10, maxAttachmentBytes: 536870912 }))
    const offlineClearAttachmentQueue = vi.fn(async () => true)
    const offlineRetryQueueItem = vi.fn(async () => true)
    const offlineRemoveQueueItem = vi.fn(async () => true)
    ;(window as { dshPixel?: unknown }).dshPixel = {
      offlineListQueue,
      offlineQueueUsage,
      offlineClearAttachmentQueue,
      offlineRetryQueueItem,
      offlineRemoveQueueItem
    }
    const host = mount({ online: true })
    await flush()
    await waitFor(() => expect(host.querySelector('[data-testid="open-offline"]')).not.toBeNull())
    ;(host.querySelector('[data-testid="open-offline"]') as HTMLButtonElement).click()
    await flush()
    // 预算 1000ms 须早于产品 1500ms 兜底轮询，否则「立即读取」坏掉时会被兜底救回
    await waitFor(() => expect([...host.querySelectorAll<HTMLElement>('[data-testid="offline-queue-row"]')].map((r) => r.getAttribute('data-status'))).toEqual(['sending', 'queued']), { timeout: 1_000 })
    const rows = [...host.querySelectorAll<HTMLElement>('[data-testid="offline-queue-row"]')]
    expect(rows.map((r) => r.getAttribute('data-status'))).toEqual(['sending', 'queued'])
    expect(rows[0]!.querySelector('[data-testid="offline-queue-actions"] button')).toBeNull()
    expect(rows[0]!.querySelector('[data-testid="offline-queue-item"]')?.textContent).toBe('sending note · 补发中')
    expect(rows[1]!.querySelector('[data-testid="offline-retry-btn"]')).toBeNull()
    expect(rows[1]!.querySelector('[data-testid="offline-remove-btn"]')).not.toBeNull()
    // 清除附件队列经二次确认后调用一次；刷新后发送中行仍在（主进程保留），渲染层不替它做删除 / 重试
    ;(host.querySelector('[data-testid="offline-clear-attachments-btn"]') as HTMLButtonElement).click()
    await flush()
    await waitFor(() => expect(host.querySelector('[data-testid="offline-clear-attachments-confirm-btn"]')).not.toBeNull())
    ;(host.querySelector('[data-testid="offline-clear-attachments-confirm-btn"]') as HTMLButtonElement).click()
    await flush()
    await waitFor(() => expect(offlineClearAttachmentQueue).toHaveBeenCalledTimes(1))
    expect(offlineClearAttachmentQueue).toHaveBeenCalledTimes(1)
    expect(host.querySelector('[data-testid="offline-queue-row"][data-status="sending"]')).not.toBeNull()
    expect(offlineRetryQueueItem).not.toHaveBeenCalled()
    expect(offlineRemoveQueueItem).not.toHaveBeenCalled()
  })

  it('离线时状态条与面包屑同时提示；离线面板列出队列、可搜索缓存消息并清除缓存', async () => {
    const offlineSearch = vi.fn(async (query: string) => (query.includes('report') ? [{ chatId: 'room-1', msgId: 'm1', text: 'quarterly report', time: 1 }] : []))
    const offlineClearCache = vi.fn(async () => true)
    const offlineListQueue = vi.fn(async () => [{ localId: 'l1', targetId: 'room-1', mode: 'room', requestId: 'r1', text: 'queued note', status: 'queued', createdAt: 1 }])
    ;(window as { dshPixel?: unknown }).dshPixel = { offlineSearch, offlineClearCache, offlineListQueue }
    const host = mount({ online: false })
    await flush()
    expect(host.querySelector('[data-testid="shell-offline-badge"]')?.textContent).toBe('离线')
    expect(host.querySelector('nav[aria-label="面包屑"] [data-testid="crumb-offline"]')?.textContent).toBe('离线')
    // 进到楼层视图：离线提示仍在 HUD 与面包屑里，像素场景的画布上不画水印
    ;(host.querySelector('[data-testid="room-cell"]') as HTMLButtonElement).click()
    await flush()
    expect(host.querySelector('nav[aria-label="面包屑"] [data-testid="crumb-offline"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="floor-canvas"]')?.getAttribute('aria-label') ?? '').not.toContain('离线')

    ;(host.querySelector('[data-testid="open-offline"]') as HTMLButtonElement).click()
    await flush()
    expect(host.querySelector('[data-testid="offline-hint"]')?.textContent).toContain('离线队列')
    expect(offlineListQueue).toHaveBeenCalled()
    expect(host.querySelector('[data-testid="offline-queue-item"]')?.textContent).toContain('queued note')
    const input = host.querySelector('[data-testid="offline-search-input"]') as HTMLInputElement
    input.value = 'report'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await flush()
    expect(offlineSearch).toHaveBeenCalledWith('report')
    expect(host.querySelector('[data-testid="offline-hit"]')?.textContent).toContain('quarterly report')
    // 命中行标明来源会话（群名）
    expect(host.querySelector('[data-testid="offline-hit"]')?.textContent).toContain('平台组')
    ;(host.querySelector('[data-testid="offline-clear-btn"]') as HTMLButtonElement).click()
    await flush()
    expect(offlineClearCache).toHaveBeenCalledTimes(1)
    expect(host.querySelector('[data-testid="offline-cleared"]')?.textContent).toContain('缓存已清除')
  })

  it('清缓存后旧搜索结果不回填：已有命中立即清掉、在途旧响应作废、再搜新查询仍正常空结果', async () => {
    // 旧查询（report）的响应被挂起，等清缓存之后再 resolve：这种迟到响应不得把已清除缓存的命中写回界面
    let releaseStale: ((hits: readonly { chatId: string; msgId: string; text: string; time: number }[]) => void) | null = null
    const offlineSearch = vi.fn((query: string) => {
      if (query.includes('report')) {
        return new Promise((resolve) => {
          releaseStale = () => resolve([{ chatId: 'room-1', msgId: 'm1', text: 'quarterly report', time: 1 }])
        })
      }
      return Promise.resolve([])
    })
    const offlineClearCache = vi.fn(async () => true)
    const offlineListQueue = vi.fn(async () => [])
    ;(window as { dshPixel?: unknown }).dshPixel = { offlineSearch, offlineClearCache, offlineListQueue }
    const host = mount({ online: false })
    await flush()
    ;(host.querySelector('[data-testid="open-offline"]') as HTMLButtonElement).click()
    await flush()
    const input = host.querySelector('[data-testid="offline-search-input"]') as HTMLInputElement
    const type = async (value: string) => {
      input.value = value
      input.dispatchEvent(new Event('input', { bubbles: true }))
      await flush()
    }
    const hits = () => host.querySelectorAll('[data-testid="offline-hit"]').length

    // 先有一次正常命中（第一轮），证明搜索本身能把命中画出来
    await type('report')
    expect(offlineSearch).toHaveBeenCalledWith('report')
    ;(releaseStale as unknown as () => void)()
    await flush()
    expect(hits()).toBe(1)

    // 第二轮：旧搜索在途（响应未回）时点清缓存——已有命中应立即清掉，而不是等到下一次输入
    await type('report ')
    expect(offlineSearch).toHaveBeenCalledTimes(2)
    ;(host.querySelector('[data-testid="offline-clear-btn"]') as HTMLButtonElement).click()
    await flush()
    expect(offlineClearCache).toHaveBeenCalledTimes(1)
    expect(host.querySelector('[data-testid="offline-cleared"]')?.textContent).toContain('缓存已清除')
    expect(hits()).toBe(0)
    // 查询文本不清空（用户还看得到自己搜的是什么）
    expect(input.value).toBe('report ')

    // 迟到的旧命中现在才回来：不得回填
    ;(releaseStale as unknown as () => void)()
    await flush()
    expect(hits()).toBe(0)
    expect(host.querySelector('[data-testid="offline-hit"]')).toBeNull()

    // 再输入新查询：正常走空结果路径（无命中、无异常）
    await type('nothing-matches')
    expect(offlineSearch).toHaveBeenLastCalledWith('nothing-matches')
    expect(hits()).toBe(0)
  })

  it('在线时没有离线提示；群内没有在途工作也不暂停时不出现管控卡，有工作时才出现', async () => {
    const idle = mount()
    await flush()
    expect(idle.querySelector('[data-testid="crumb-offline"]')).toBeNull()
    ;(idle.querySelector('[data-testid="room-cell"]') as HTMLButtonElement).click()
    await flush()
    expect(idle.querySelector('[data-testid="approval-ap-1"]')).not.toBeNull()
    expect(idle.querySelector('[data-testid="control-actions-card"]')).toBeNull()

    const working = { ...team, work: { ...team.work, rooms: { 'room-1': [{ botId: 'bot-alice', tool: 'shell' }] } } }
    const host = document.createElement('div')
    document.body.appendChild(host)
    render(<Shell lang="zh" platform="linux" team={working} online={true} atlas={atlas} spec={spec} />, host)
    await flush()
    ;(host.querySelector('[data-testid="room-cell"]') as HTMLButtonElement).click()
    await flush()
    expect(host.querySelector('[data-testid="control-stop-room"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="control-stop-member-bot-alice"]')).not.toBeNull()
  })

  it('进入 Bot 私聊时面包屑显示 Bot 名称而非 sessionId/botId（electron-pixel-chat-l1-fixes）', async () => {
    const host = mount()
    await flush()
    // 从「需要你」或搜索直接跳进开放工位 Bot（bot-bob）的私聊
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }))
    await flush()
    const input = document.querySelector('[data-testid="search-input"]') as HTMLInputElement
    input.value = 'Bob'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await flush()
    ;(document.querySelector('[data-testid="search-hit"]') as HTMLButtonElement).click()
    await flush()
    expect(host.querySelector('[data-testid="crumb-room"]')?.textContent).toBe('Bob')
  })

  it('不经 IPC 调用 hello，挂载时单次订阅 getSnapshot/onSnapshot 读取 capabilities 并驱动面板能力门控（electron-shell-ipc-hardening）', async () => {
    const callSpy = vi.fn(async (_endpoint: string, _payload: Record<string, unknown>) => ({ ok: true as const, value: {} }))
    let snapshotListener: ((snap: unknown) => void) | null = null
    const getSnapshotSpy = vi.fn(async () => ({
      status: 'online' as const,
      capabilityMode: 'declared' as const,
      capabilities: [] as string[],
      versionHint: null,
      counts: { bots: 0, rooms: 0, agents: 0 },
      revision: 1,
      lastEventAt: null
    }))
    const onSnapshotSpy = vi.fn((listener: (snap: unknown) => void) => {
      snapshotListener = listener
    })
    const prev = window.dshPixel
    window.dshPixel = {
      ...prev,
      call: callSpy,
      getSnapshot: getSnapshotSpy,
      onSnapshot: onSnapshotSpy
    } as unknown as typeof window.dshPixel
    try {
      const host = document.createElement('div')
      document.body.appendChild(host)
      render(<Shell lang="zh" platform="linux" team={team} online={true} atlas={atlas} spec={spec} />, host)
      await flush()
      // 翻转 online 不应重复订阅 onSnapshot 或重复拉取 getSnapshot
      render(<Shell lang="zh" platform="linux" team={team} online={false} atlas={atlas} spec={spec} />, host)
      await flush()
      render(<Shell lang="zh" platform="linux" team={team} online={true} atlas={atlas} spec={spec} />, host)
      await flush()
      expect(callSpy.mock.calls.some((c) => c[0] === 'hello')).toBe(false)
      expect(getSnapshotSpy).toHaveBeenCalledTimes(1)
      expect(onSnapshotSpy).toHaveBeenCalledTimes(1)

      // 打开 manage-agents 面板切到 DSH Agent 页签：初始无 agents 能力时显示不支持提示；onSnapshot 推送 agents 能力后提示消失
      ;(host.querySelector('[data-testid="open-manage-agents"]') as HTMLButtonElement).click()
      await flush()
      ;(host.querySelector('[data-testid="tab-dsh-agents"]') as HTMLButtonElement).click()
      await flush()
      expect(host.querySelector('[data-testid="dsh-agents-unsupported"]')).not.toBeNull()
      const pushSnap = snapshotListener as ((snap: unknown) => void) | null
      pushSnap?.({
        status: 'online',
        capabilityMode: 'declared',
        capabilities: ['agents', 'room-avatars'],
        versionHint: null,
        counts: { bots: 0, rooms: 0, agents: 0 },
        revision: 2,
        lastEventAt: null
      })
      await flush()
      expect(host.querySelector('[data-testid="dsh-agents-unsupported"]')).toBeNull()
      render(null, host)
      host.remove()
    } finally {
      window.dshPixel = prev
    }
  })
})

// ── 动画时钟接线（electron-office-animation-clock t3）────────────────────────────
// 用真实节拍（150 毫秒）观察接线：buildScene 桩按 tick 返回不同场景，drawFloor 桩记录每次重绘的输入，
// paint 的调用次数就是真正画出的帧数。时钟与取帧的纯逻辑由 animation-clock.test.ts 锁定，这里只验接线。
describe('Shell > 动画时钟', () => {
  type Bot = Partial<SceneBot> & { botId: string }
  // 替身布局带一间房（room-1）：点房间格进入的是真正的建筑内部（画面走 drawFloor）
  const floor = { floorId: 'sec-a', width: 20, height: 12, rooms: [{ roomId: 'room-1', x: 0, y: 0, width: 5, height: 5, interior: { x: 1, y: 1, width: 3, height: 3 }, door: { x: 2, y: 4 }, seats: [] }] }
  function clockScene(bots: Bot[], agents: Partial<SceneAgentSprite>[] = [], tick = 0): Scene {
    return {
      ...scene,
      tick,
      layouts: new Map([['sec-a', floor]]),
      bots: bots.map(({ botId, ...rest }) => ({
        botId,
        floorId: 'sec-a',
        cell: { x: 1, y: 1 },
        facing: 'down',
        status: 'idle',
        moving: false,
        speaking: false,
        targetCell: null,
        waitTicks: 0,
        doneSeen: new Map<string, number>(),
        homeRoomId: null,
        currentRoomId: null,
        memberRoomIds: [],
        ...rest
      })),
      agents: agents.map((a) => ({ agentId: 'agent', floorId: 'sec-a', cell: { x: 2, y: 2 }, facing: 'down', moving: false, status: 'working', ...a }))
    } as unknown as Scene
  }
  /** 状态机替身：按 tick 出场景，并记录每次 buildScene 收到的（上一场景, tick）。 */
  function machine(build: (tick: number) => Scene): { calls: Array<{ previous: unknown; tick: number }> } {
    const calls: Array<{ previous: unknown; tick: number }> = []
    sceneStub.impl = (previous, tick) => {
      calls.push({ previous, tick })
      return build(tick)
    }
    return { calls }
  }
  const paints = (): number => vi.mocked(paint).mock.calls.length
  const draws = (): DrawFloorInput[] => vi.mocked(drawFloor).mock.calls.map((c) => c[0])
  const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
  async function enterRoom(host: HTMLElement): Promise<void> {
    ;(host.querySelector('[data-testid="room-cell"]') as HTMLButtonElement).click()
    await flush()
    expect(host.querySelector('[data-testid="floor-canvas"]')).not.toBeNull()
  }
  function setVisibility(state: 'hidden' | 'visible'): void {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
    document.dispatchEvent(new Event('visibilitychange'))
  }
  /** 系统减少动态效果的设置替身：可推送 change 事件。 */
  function motionQuery(initial = false): { push(matches: boolean): void } {
    const listeners: Array<(event: { matches: boolean }) => void> = []
    vi.spyOn(window, 'matchMedia').mockReturnValue({
      matches: initial,
      addEventListener: (_type: string, cb: (event: { matches: boolean }) => void) => {
        listeners.push(cb)
      },
      removeEventListener: () => {}
    } as never)
    return { push: (matches) => listeners.forEach((cb) => cb({ matches })) }
  }

  it('帧轮播：建筑内部里有多帧状态的 Bot 时，动画相位随节拍加一并逐拍重绘；场景 tick 不推进', async () => {
    const m = machine(() => clockScene([{ botId: 'w', status: 'working' }]))
    const host = mount()
    await enterRoom(host)
    vi.mocked(paint).mockClear()
    vi.mocked(drawFloor).mockClear()
    await wait(520) // 至少 3 拍
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        const phases = draws().map((d) => d.animPhase ?? 0)
        expect(Math.max(...phases)).toBeGreaterThanOrEqual(3)
        expect(new Set(phases).size).toBeGreaterThanOrEqual(3) // 逐拍换相位，不是一拍多画
        expect(paints()).toBeGreaterThanOrEqual(3)
      }),
    )
    const phases = draws().map((d) => d.animPhase ?? 0)
    expect(Math.max(...phases)).toBeGreaterThanOrEqual(3)
    expect(new Set(phases).size).toBeGreaterThanOrEqual(3) // 逐拍换相位，不是一拍多画
    expect(paints()).toBeGreaterThanOrEqual(3)
    expect(m.calls).toHaveLength(1) // 无人走动也没有完成态：场景不重建
    expect(draws().every((d) => d.quiet === false && d.reducedMotion === false)).toBe(true)
  })

  it('不再请求帧：画面里没有可见动画（只有单帧状态且无人走动；多帧状态的小人在别的街区）时不推进相位、不请求重绘', async () => {
    const m = machine(() => clockScene([{ botId: 'e', status: 'error' }, { botId: 'w', status: 'working', floorId: 'sec-b' }]))
    const host = mount()
    await enterRoom(host)
    const before = paints()
    expect(before).toBeGreaterThanOrEqual(1)
    await wait(500)
    expect(paints()).toBe(before)
    expect(draws().every((d) => d.animPhase === 0)).toBe(true)
    expect(m.calls).toHaveLength(1)
  })

  it('未显示楼层有走动：建筑内部里别的街区有 Bot 走动时场景 tick 照常推进，但不推进相位、不请求重绘（动画时钟 MUST：没有任何可见动画需要推进时不重绘）', async () => {
    // 走动在未显示的街区（sec-b）：它让场景 tick 每拍重建场景，但当前楼层（sec-a）里只有单帧状态的 e，画面没有变
    const m = machine((tick) =>
      clockScene([{ botId: 'e', status: 'error' }, { botId: 'walk', moving: true, floorId: 'sec-b', cell: { x: 1 + Math.min(tick, 8), y: 2 }, targetCell: { x: 9, y: 2 } }], [], tick)
    )
    const host = mount()
    await enterRoom(host)
    const before = paints()
    const drawn = draws().length
    await wait(520) // 至少 3 拍
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(m.calls.length).toBeGreaterThanOrEqual(3) // 场景 tick 照常推进（needsSceneTick 语义不变）
      }),
    )
    expect(m.calls.length).toBeGreaterThanOrEqual(3) // 场景 tick 照常推进（needsSceneTick 语义不变）
    expect(paints()).toBe(before)
    expect(draws().length).toBe(drawn)
  })

  it('未显示楼层完成态不重绘：别的街区有完成态未满的委派与多帧状态的小人时场景 tick 照常推进，但不推进相位、不请求重绘', async () => {
    const m = machine((tick) =>
      clockScene(
        [
          { botId: 'e', status: 'error' },
          { botId: 'd', status: tick < 4 ? 'done' : 'error', floorId: 'sec-b', doneSeen: tick < 4 ? new Map([['del-1', 0]]) : new Map<string, number>() },
          { botId: 'w', status: 'working', floorId: 'sec-b' }
        ],
        [],
        tick
      )
    )
    const host = mount()
    await enterRoom(host)
    const before = paints()
    const drawn = draws().length
    await wait(650) // 完成态 4 拍内至少推进 3 拍
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(m.calls.length).toBeGreaterThanOrEqual(3)
      }),
    )
    expect(m.calls.length).toBeGreaterThanOrEqual(3)
    expect(paints()).toBe(before)
    expect(draws().length).toBe(drawn)
  })

  it('可见完成态仍重绘：建筑内部当前楼层有 done 且 doneSeen 非空的静止 Bot（同层只配单帧 error Bot）时，纯 tick 推进仍逐拍重绘并向 drawFloor 传入新 scene.tick——打勾跳动与粒子由 doneEffectFor(bot, scene.tick) 驱动，done 只有 1 帧、不进 hasVisibleAnimation', async () => {
    // 可见的 d 在前 8 拍保持 done（doneSeen 从 0 起）：它让场景每拍重建（needsSceneTick），而画面签名（doneSeen 是 Map，序列化为 {}）
    // 与可见动画（done 单帧、不走动）都不变——门控必须按「当前楼层有可见完成动效」放行，否则打勾动效在过期前冻结
    const m = machine((tick) =>
      clockScene(
        [
          { botId: 'e', status: 'error' },
          { botId: 'd', status: tick < 8 ? 'done' : 'error', doneSeen: tick < 8 ? new Map([['del-1', 0]]) : new Map<string, number>() }
        ],
        [],
        tick
      )
    )
    const host = mount()
    await enterRoom(host)
    const drawnAt = draws().length
    await wait(520) // 至少 3 拍
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        const ticks = draws().slice(drawnAt).map((d) => d.scene.tick)
        expect(m.calls.length).toBeGreaterThanOrEqual(3) // 场景 tick 照常推进
        expect(new Set(ticks).size).toBeGreaterThanOrEqual(3) // 逐拍重绘，每帧拿到新的 scene.tick（doneEffectFor 按它算 age）
      }),
    )
    expect(m.calls.length).toBeGreaterThanOrEqual(3) // 场景 tick 照常推进
    const ticks = draws().slice(drawnAt).map((d) => d.scene.tick)
    expect(new Set(ticks).size).toBeGreaterThanOrEqual(3) // 逐拍重绘，每帧拿到新的 scene.tick（doneEffectFor 按它算 age）
    expect(ticks.every((t) => t < 8)).toBe(true)
  })

  it('可见踱步换格：当前楼层里可见小人的格子变了就重绘并画出新格，之后格子不变不再重绘；数据推送（团队快照换新）即使小人记录不变也重绘', async () => {
    // 可见的 e 在 tick 2 挪一格（替身踱步换格，单帧状态）；别的街区的空闲小人让场景 tick 每拍推进
    const m = machine((tick) =>
      clockScene([{ botId: 'e', status: 'error', cell: { x: 1 + (tick >= 2 ? 1 : 0), y: 1 } }, { botId: 'far', status: 'idle', floorId: 'sec-b' }], [], tick)
    )
    const host = mount()
    await enterRoom(host)
    const drawnAt = draws().length
    const deadline = Date.now() + 3000
    while (m.calls.length < 4 && Date.now() < deadline) await wait(20) // 走到 tick 3（tick 2 换格）
    expect(m.calls.length).toBeGreaterThanOrEqual(4)
    const cells = draws().slice(drawnAt).map((d) => d.scene.bots.find((b) => b.botId === 'e')?.cell)
    expect(cells[cells.length - 1]).toEqual({ x: 2, y: 1 }) // 换格后的那一帧画出新格
    const afterStroll = draws().length
    await wait(400) // 再过约两拍：格子没再变，不重绘
    expect(draws().length).toBe(afterStroll)
    // 数据推送：团队快照换新（内容不变、场景里的小人记录不变）→ 仍重绘
    const settled = paints()
    render(<Shell lang="zh" platform="linux" team={{ ...team, revision: team.revision + 1 }} online={true} atlas={atlas} spec={spec} />, host)
    await flush()
    expect(paints()).toBeGreaterThan(settled)
  })

  it('floorSceneSignature：只含当前楼层上的 Bot 与 Agent 记录（字段全量）；别的楼层的小人不进签名，可见小人的记录变了签名就变', () => {
    const shown = clockScene([{ botId: 'e', status: 'error' }, { botId: 'far', status: 'idle', floorId: 'sec-b' }], [{ agentId: 'agent', floorId: 'sec-b' }])
    expect(floorSceneSignature(shown, 'sec-a')).toBe(JSON.stringify([shown.bots[0]]))
    expect(floorSceneSignature(shown, 'sec-a')).not.toContain('far')
    expect(floorSceneSignature(shown, 'sec-b')).toBe(JSON.stringify([shown.bots[1], shown.agents[0]]))
    const moved = clockScene([{ botId: 'e', status: 'error', cell: { x: 2, y: 1 } }, { botId: 'far', status: 'idle', floorId: 'sec-b' }])
    expect(floorSceneSignature(moved, 'sec-a')).not.toBe(floorSceneSignature(shown, 'sec-a'))
    // 别的楼层的小人挪一格：当前楼层的签名不变
    const farMoved = clockScene([{ botId: 'e', status: 'error' }, { botId: 'far', status: 'idle', floorId: 'sec-b', cell: { x: 9, y: 9 } }])
    expect(floorSceneSignature(farMoved, 'sec-a')).toBe(floorSceneSignature(shown, 'sec-a'))
  })

  it('不再请求帧：窗口隐藏后时钟停止、不请求重绘；恢复可见补一拍并补画一帧', async () => {
    const m = machine(() => clockScene([{ botId: 'w', status: 'working' }]))
    const host = mount()
    await enterRoom(host)
    await wait(320)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(paints()).toBeGreaterThanOrEqual(2)
      }),
    )
    expect(paints()).toBeGreaterThanOrEqual(2)
    setVisibility('hidden')
    const hidden = { paints: paints(), phases: draws().length }
    await wait(500)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(paints()).toBe(hidden.paints)
        expect(draws().length).toBe(hidden.phases)
      }),
    )
    expect(paints()).toBe(hidden.paints)
    expect(draws().length).toBe(hidden.phases)
    setVisibility('visible')
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(paints()).toBeGreaterThan(hidden.paints) // 补画一帧
        expect(m.calls.length).toBeGreaterThanOrEqual(1)
      }),
    )
    expect(paints()).toBeGreaterThan(hidden.paints) // 补画一帧
    expect(m.calls.length).toBeGreaterThanOrEqual(1)
  })

  it('小镇全景下隐藏再恢复：窗口隐藏让时钟停摆、恢复可见后续跑（场景 tick 继续推进）', async () => {
    // 验收发现的缺陷：visibilitychange 原先只绑在「有画布时创建调度器」的 effect 里，总览下无人 pause/resume；
    // 隐藏期间到期的拍因不可见不续排，恢复后也没有 resume，时钟就此停摆。走动中的 Bot 让场景 tick 每拍都该推进。
    const m = machine((tick) => clockScene([{ botId: 'walk', moving: true, cell: { x: 1 + Math.min(tick, 8), y: 2 }, targetCell: { x: 9, y: 2 } }], [], tick))
    const host = mount() // 默认在小镇全景：画布常驻挂载
    expect(host.querySelector('[data-testid="town-canvas"]')).not.toBeNull()
    await wait(320)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(m.calls.length).toBeGreaterThanOrEqual(2) // 时钟在走：场景 tick 已推进
      }),
    )
    expect(m.calls.length).toBeGreaterThanOrEqual(2) // 时钟在走：场景 tick 已推进
    setVisibility('hidden')
    const hiddenAt = m.calls.length
    await wait(450)
    expect(m.calls.length).toBeLessThanOrEqual(hiddenAt + 1) // 隐藏后停：允许已排队的最多 1 拍
    const hiddenEnd = m.calls.length
    setVisibility('visible')
    await wait(400)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(m.calls.length).toBeGreaterThan(hiddenEnd) // 恢复可见：时钟续跑
      }),
    )
    expect(m.calls.length).toBeGreaterThan(hiddenEnd) // 恢复可见：时钟续跑
  })

  it('完成打勾：无人走动但有 done 委派时场景 tick 仍每拍加一并传上一场景，完成态满且没有空闲小人时停止推进', async () => {
    // 【适配理由：electron-office-idle-stroll 起只要场景里有 idle 的 Bot，场景 tick 就持续推进（空闲踱步）；本条验证的是「打勾期间照常推进、
    //   打勾结束且没有空闲小人时停止」，所以替身小人在完成态满后转成 offline（非空闲）而不是 idle，断言原样保留；转回 idle 的情形见下一条】
    const m = machine((tick) => clockScene([{ botId: 'd', status: tick < 4 ? 'done' : 'offline', doneSeen: tick < 4 ? new Map([['del-1', 0]]) : new Map<string, number>() }], [], tick))
    mount() // 小镇全景下场景 tick 照常推进：走动与完成态不因没人看而冻结
    await wait(800)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        const ticks = m.calls.map((c) => c.tick)
        expect(ticks).toEqual([0, 1, 2, 3, 4])
      }),
    )
    const ticks = m.calls.map((c) => c.tick)
    expect(ticks).toEqual([0, 1, 2, 3, 4])
    expect(m.calls.slice(1).every((c) => (c.previous as { tick: number } | null)?.tick !== undefined)).toBe(true) // 推进时传上一场景
    await wait(350)
    expect(m.calls).toHaveLength(5) // 完成态已满、没有空闲小人：不再推进
  })

  it('完成态满后小人转回空闲：场景 tick 继续每拍加一并传上一场景（空闲踱步需要持续推进，electron-office-idle-stroll）', async () => {
    // 替身小人与上一条相同，只是完成态满后回到 idle（states-done：打勾 doneTicks 拍后回空闲）
    const m = machine((tick) => clockScene([{ botId: 'd', status: tick < 4 ? 'done' : 'idle', doneSeen: tick < 4 ? new Map([['del-1', 0]]) : new Map<string, number>() }], [], tick))
    mount()
    await wait(1100)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        const ticks = m.calls.map((c) => c.tick)
        expect(ticks.length).toBeGreaterThanOrEqual(7) // 打勾结束后（tick 4 起为 idle）仍按拍继续推进
      }),
    )
    const ticks = m.calls.map((c) => c.tick)
    expect(ticks.slice(0, 5)).toEqual([0, 1, 2, 3, 4]) // 打勾期间照常推进
    expect(ticks.length).toBeGreaterThanOrEqual(7) // 打勾结束后（tick 4 起为 idle）仍按拍继续推进
    expect(ticks).toEqual(ticks.map((_, index) => index)) // 每拍加一、不跳拍
    expect(m.calls.slice(1).every((c) => (c.previous as { tick: number } | null)?.tick !== undefined)).toBe(true) // 推进时传上一场景
  })

  it('恒为首帧：motion 为 quiet 时动画相位不推进、恒取首帧，走动中的小人直接画在目标格，场景 tick 照常推进（完成态仍会结束）', async () => {
    const m = machine((tick) =>
      clockScene(
        [
          { botId: 'walk', moving: true, cell: { x: 1 + tick, y: 2 }, targetCell: { x: 9, y: 2 } },
          { botId: 'd', status: tick < 4 ? 'done' : 'idle', doneSeen: tick < 4 ? new Map([['del-1', 0]]) : new Map<string, number>() }
        ],
        [],
        tick
      )
    )
    const host = mount({ team: { ...team, prefs: { motion: 'quiet' } } })
    await enterRoom(host)
    vi.mocked(paint).mockClear()
    vi.mocked(drawFloor).mockClear()
    await wait(520)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        const seen = draws()
        const walker = seen[seen.length - 1].scene.bots.find((b) => b.botId === 'walk')
        expect(m.calls.length).toBeGreaterThanOrEqual(3) // 场景 tick 照常推进
        expect(seen.length).toBeGreaterThanOrEqual(1)
      }),
    )
    expect(m.calls.length).toBeGreaterThanOrEqual(3) // 场景 tick 照常推进
    expect(m.calls.slice(1).every((c) => (c.previous as { tick: number } | null)?.tick !== undefined)).toBe(true)
    const seen = draws()
    expect(seen.length).toBeGreaterThanOrEqual(1)
    expect(seen.every((d) => d.quiet === true && d.animPhase === 0)).toBe(true) // 恒取首帧
    // 静态态下只在画面签名变化时重绘：走动中的小人一直画在目标格，签名只在完成态结束时变一次
    expect(paints()).toBeLessThanOrEqual(2)
    const walker = seen[seen.length - 1].scene.bots.find((b) => b.botId === 'walk')
    expect(walker?.moving).toBe(true)
  })

  it('静态模式下只有环境生物换格也请求重绘一帧；cell 为 null 的生物不进画面签名、moving 变化不触发重绘（electron-office-ambient-actors）', async () => {
    // 替身场景里只有一只巡游的狗：它让场景 tick 每拍推进（needsSceneTick），而静态态的画面签名只含生物的 id 与 cell
    let dog: { cell: { x: number; y: number } | null; moving: boolean } = { cell: { x: 10, y: 2 }, moving: false }
    const m = machine((tick) => {
      const base = clockScene([], [], tick)
      return { ...base, ambient: [{ id: 'ambient-block-0-dog', species: 'dog', cell: dog.cell, facing: 'down', moving: dog.moving }] } as unknown as Scene
    })
    mount({ team: { ...team, prefs: { motion: 'quiet' } } }) // 默认在小镇全景
    await wait(450)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(m.calls.length).toBeGreaterThanOrEqual(2) // 有狗：场景 tick 在推进
      }),
    )
    expect(m.calls.length).toBeGreaterThanOrEqual(2) // 有狗：场景 tick 在推进
    vi.mocked(drawFloor).mockClear()
    const before = m.calls.length
    await wait(320) // 再过至少 2 拍：生物没换格
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(m.calls.length).toBeGreaterThanOrEqual(before + 2) // 场景照常重建
      }),
    )
    expect(m.calls.length).toBeGreaterThanOrEqual(before + 2) // 场景照常重建
    expect(draws()).toHaveLength(0) // 画面签名没变：一帧都不画
    dog = { cell: { x: 11, y: 2 }, moving: true } // 只有环境生物换了格
    await wait(320)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        const seen = draws()
        expect(seen[0]?.scene.ambient.map((creature) => creature.cell)).toEqual([{ x: 11, y: 2 }])
        expect(seen[0]?.scene.tick).toBeGreaterThan(before) // 画的是换格之后的那一拍
      }),
    )
    const seen = draws()
    expect(seen).toHaveLength(1) // 恰好请求重绘一帧
    expect(seen[0]?.quiet).toBe(true)
    expect(seen[0]?.scene.ambient.map((creature) => creature.cell)).toEqual([{ x: 11, y: 2 }])
    expect(seen[0]?.scene.tick).toBeGreaterThan(before) // 画的是换格之后的那一拍
    dog = { cell: { x: 11, y: 2 }, moving: false } // 只有 moving 变了、格没变：静态态画的就是当前格，签名不变
    await wait(320)
    expect(draws()).toHaveLength(1) // 不重绘
    dog = { cell: null, moving: false } // 生物本拍不显示：签名变（少了这一条），补画一帧
    await wait(320)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        const hidden = draws()
        expect(hidden[1]?.scene.ambient.map((creature) => creature.cell)).toEqual([null])
      }),
    )
    const hidden = draws()
    expect(hidden).toHaveLength(2)
    expect(hidden[1]?.scene.ambient.map((creature) => creature.cell)).toEqual([null])
    await wait(320)
    expect(draws()).toHaveLength(2) // 签名又稳定：不再重绘
  })

  it('静态模式下小人只换了朝向（格子、状态、走动都不变）也请求重绘一帧：同建筑发言与新委派让静止的小人转身（electron-office-actor-interaction）', async () => {
    // 替身场景里另有一个走动中的小人让场景 tick 每拍推进；静态态下它一直画在目标格，不进签名变化。
    // 静止的小人从 tick 10 起转身：此前一帧都不画，转身那一拍恰好补画一帧，之后签名又稳定。
    const m = machine((tick) =>
      clockScene(
        [
          { botId: 'still', status: 'working', facing: tick < 10 ? 'down' : 'left' },
          { botId: 'walk', moving: true, cell: { x: 1 + tick, y: 2 }, targetCell: { x: 2, y: 2 } }
        ],
        [],
        tick
      )
    )
    const host = mount({ team: { ...team, prefs: { motion: 'quiet' } } })
    await enterRoom(host)
    await wait(600) // 让进房间后的初始帧画完（此时约第 4 拍，还没到转身那一拍）
    vi.mocked(drawFloor).mockClear()
    await wait(450) // 再过 3 拍：小人格子、状态、朝向都没变
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(m.calls.length).toBeGreaterThanOrEqual(5) // 有人在走：场景 tick 在推进
      }),
    )
    expect(m.calls.length).toBeGreaterThanOrEqual(5) // 有人在走：场景 tick 在推进
    expect(draws()).toHaveLength(0) // 画面签名没变：一帧都不画
    // 用真实节拍推进到转身那一拍（tick 10 起朝向由 down 变 left）
    await wait(900)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        const seen = draws()
        expect(seen[0]?.scene.bots.find((b) => b.botId === 'still')?.facing).toBe('left')
        expect(seen[0]?.scene.tick).toBeGreaterThanOrEqual(10)
      }),
    )
    const seen = draws()
    expect(seen).toHaveLength(1) // 恰好请求重绘一帧
    expect(seen[0]?.quiet).toBe(true)
    expect(seen[0]?.scene.bots.find((b) => b.botId === 'still')?.facing).toBe('left')
    expect(seen[0]?.scene.tick).toBeGreaterThanOrEqual(10)
    await wait(320)
    expect(draws()).toHaveLength(1) // 签名又稳定：不再重绘
  })

  it('恒为首帧：系统减少动态效果的设置变化即时生效——变化后相位不再推进、重绘收到 reducedMotion', async () => {
    const mq = motionQuery(false)
    machine(() => clockScene([{ botId: 'w', status: 'working' }]))
    const host = mount()
    await enterRoom(host)
    await wait(320)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        const before = draws().length
        expect(Math.max(...draws().map((d) => d.animPhase ?? 0))).toBeGreaterThanOrEqual(1)
      }),
    )
    expect(Math.max(...draws().map((d) => d.animPhase ?? 0))).toBeGreaterThanOrEqual(1)
    const before = draws().length
    mq.push(true)
    await flush()
    await wait(350)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        const after = draws().slice(before)
        const frozen = after[after.length - 1].animPhase ?? 0
        expect(after.length).toBeGreaterThanOrEqual(1) // 设置变化即时生效：补画一帧
      }),
    )
    const after = draws().slice(before)
    expect(after.length).toBeGreaterThanOrEqual(1) // 设置变化即时生效：补画一帧
    expect(after.every((d) => d.reducedMotion === true)).toBe(true)
    const frozen = after[after.length - 1].animPhase ?? 0
    expect(after.every((d) => (d.animPhase ?? 0) === frozen)).toBe(true) // 之后相位不再推进
  })

  it('格间：有 Bot 走动时按 requestAnimationFrame 的进度逐帧重绘，stepProgress 介于 0 与 1 之间，新节拍对齐格坐标并带上一拍场景', async () => {
    machine((tick) => clockScene([{ botId: 'walk', moving: true, cell: { x: 1 + tick, y: 2 }, targetCell: { x: 9, y: 2 } }], [], tick))
    const host = mount()
    await enterRoom(host)
    vi.mocked(drawFloor).mockClear()
    await wait(520)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        const seen = draws()
        const progresses = seen.map((d) => d.stepProgress ?? 1)
        expect(progresses.some((p) => p > 0 && p < 1)).toBe(true) // 两格之间
        expect(progresses.some((p) => p >= 0.95)).toBe(true) // 到达时对齐
        expect(seen.some((d) => d.scene.tick >= 1 && (d.prevScene as { tick: number } | null | undefined)?.tick === d.scene.tick - 1)).toBe(true)
        expect(seen.filter((d) => d.stepProgress !== undefined && d.stepProgress < 0.95).length).toBeGreaterThanOrEqual(3) // 逐帧，不是只画两帧
      }),
    )
    const seen = draws()
    const progresses = seen.map((d) => d.stepProgress ?? 1)
    expect(progresses.some((p) => p > 0 && p < 1)).toBe(true) // 两格之间
    expect(progresses.some((p) => p >= 0.95)).toBe(true) // 到达时对齐
    expect(seen.some((d) => d.scene.tick >= 1 && (d.prevScene as { tick: number } | null | undefined)?.tick === d.scene.tick - 1)).toBe(true)
    expect(seen.filter((d) => d.stepProgress !== undefined && d.stepProgress < 0.95).length).toBeGreaterThanOrEqual(3) // 逐帧，不是只画两帧
  })
})

// ── 镜头接线（electron-office-camera t3）────────────────────────────────────────
// 用绘制桩（drawFloor / drawTown 共用一个记录器）记录的 view 断言取景：stage 的尺寸经 getBoundingClientRect 桩给定（happy-dom 里恒为 0），
// DPR 取 window.devicePixelRatio。小镇全景点建筑（房间格）进入的是建筑内部（首次进入直接切到目标取景），再点面包屑「小镇」回到小镇全景。
// 小镇全景取景 = 整张布局换算源像素并在顶部多留一行（y 从 −16 起、高多 16）给建筑上方的「!」。
describe('Shell > 镜头', () => {
  type Bot = Partial<SceneBot> & { botId: string }
  const ROOM = { roomId: 'room-1', x: 2, y: 1, width: 5, height: 5 }
  const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
  const draws = (): DrawFloorInput[] => vi.mocked(drawFloor).mock.calls.map((c) => c[0])
  const views = (): Viewport[] => draws().map((d) => d.view)
  const lastView = (): Viewport => views()[views().length - 1]
  /** 视口在源像素坐标里覆盖的矩形（scrollX/scrollY 为视口左上角的世界源像素 × scale，可为负）。 */
  const worldOf = (view: Viewport): { left: number; top: number; right: number; bottom: number } => ({
    left: view.scrollX / view.scale,
    top: view.scrollY / view.scale,
    right: (view.scrollX + view.width) / view.scale,
    bottom: (view.scrollY + view.height) / view.scale
  })
  const canvasOf = (host: HTMLElement): HTMLCanvasElement => host.querySelector('canvas') as HTMLCanvasElement
  /** 布局替身：20×12 格（320×192 源像素）配一间房；大楼层 100×40 格（1600×640）在 1280×720 下放得下高、放不下宽，可沿 X 平移。 */
  function useCameraScene(floor: { width: number; height: number; rooms?: unknown[] }, botsByTick: (tick: number) => Bot[] = () => []): void {
    sceneStub.impl = (_previous, tick) =>
      ({
        ...scene,
        tick,
        layouts: new Map([['sec-a', { floorId: 'sec-a', ...floor }]]),
        bots: botsByTick(tick).map(({ botId, ...rest }) => ({
          botId,
          floorId: 'sec-a',
          cell: { x: 1, y: 1 },
          facing: 'down',
          status: 'idle',
          moving: false,
          speaking: false,
          targetCell: null,
          waitTicks: 0,
          doneSeen: new Map<string, number>(),
          homeRoomId: null,
          currentRoomId: null,
          memberRoomIds: [],
          ...rest
        })),
        agents: []
      }) as unknown as Scene
  }
  /** stage 的 CSS 尺寸（left/top 为 0）。 */
  function stageSize(width: number, height: number): void {
    stubStageSize(width, height)
  }
  /** 系统减少动态效果的设置替身：可推送 change 事件。 */
  function motionQuery(initial = false): { push(matches: boolean): void } {
    const listeners: Array<(event: { matches: boolean }) => void> = []
    vi.spyOn(window, 'matchMedia').mockReturnValue({
      matches: initial,
      addEventListener: (_type: string, cb: (event: { matches: boolean }) => void) => {
        listeners.push(cb)
      },
      removeEventListener: () => {}
    } as never)
    return { push: (matches) => listeners.forEach((cb) => cb({ matches })) }
  }
  async function openRoom(host: HTMLElement): Promise<void> {
    ;(host.querySelector('[data-testid="room-cell"]') as HTMLButtonElement).click()
    await flush()
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(canvasOf(host)).not.toBeNull()
      }),
    )
    expect(canvasOf(host)).not.toBeNull()
  }
  /** 面包屑「小镇」：从建筑内部回到小镇全景（整镇取景）。 */
  async function backToTown(host: HTMLElement): Promise<void> {
    ;(host.querySelector('[data-testid="crumb-overview"]') as HTMLButtonElement).click()
    await flush()
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(host.querySelector('[data-testid="overview"]')).not.toBeNull()
        expect(host.querySelector('[data-testid="town-canvas"]')).not.toBeNull()
      }),
    )
    expect(host.querySelector('[data-testid="overview"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="town-canvas"]')).not.toBeNull()
  }
  function pointer(canvas: HTMLCanvasElement, type: string, clientX: number, clientY: number): void {
    canvas.dispatchEvent(new MouseEvent(type, { clientX, clientY, button: 0, bubbles: true, cancelable: true }))
  }
  /** happy-dom 的 WheelEvent 不带入 ctrlKey/clientX，这里显式定义。 */
  function wheel(canvas: HTMLCanvasElement, init: { deltaX?: number; deltaY?: number; ctrlKey?: boolean; clientX?: number; clientY?: number }): void {
    const event = new WheelEvent('wheel', { deltaX: init.deltaX ?? 0, deltaY: init.deltaY ?? 0, bubbles: true, cancelable: true })
    Object.defineProperty(event, 'ctrlKey', { value: init.ctrlKey ?? false })
    Object.defineProperty(event, 'clientX', { value: init.clientX ?? 640 })
    Object.defineProperty(event, 'clientY', { value: init.clientY ?? 360 })
    canvas.dispatchEvent(event)
  }
  afterEach(() => {
    vi.restoreAllMocks()
    Object.defineProperty(window, 'devicePixelRatio', { value: 1, configurable: true })
  })

  it('取景：小镇全景整镇按整数倍缩放并居中（顶部留一行给「!」，scrollX/scrollY 为负的居中值，物理宽高与画布一致）', async () => {
    useCameraScene({ width: 20, height: 12, rooms: [ROOM] })
    stageSize(1280, 720)
    const host = mount({ team: { ...team, prefs: { motion: 'quiet' } } })
    await openRoom(host)
    await backToTown(host)
    expect(lastView()).toEqual({ width: 1280, height: 720, scale: 3, scrollX: -160, scrollY: -96 }) // 整镇 320×208 源像素（含顶部一行）×3 = 960×624，两侧各留 160/48，再上移一行 16×3
  })

  it('推近：进入房间时镜头推近到房间包围盒并向上留 32 源像素（房间取景居中，倍数高于整层）', async () => {
    useCameraScene({ width: 20, height: 12, rooms: [ROOM] })
    stageSize(1280, 720)
    const host = mount({ team: { ...team, prefs: { motion: 'quiet' } } })
    await openRoom(host)
    // 房间 (2,1,5,5)：取景 x=32、y=−16、80×112 源像素；适配倍数 min(16, 6) = 6。
    // 对话框默认展开、让出右侧 368px（对话框 352 + 间距 16）：在左侧 912px 可用区居中，两侧各留 216（electron-office-fullscreen-scene）
    expect(lastView()).toEqual({ width: 1280, height: 720, scale: 6, scrollX: -24, scrollY: -120 })
  })

  it('拉远：从建筑内部返回小镇全景时镜头拉远回整镇取景', async () => {
    useCameraScene({ width: 20, height: 12, rooms: [ROOM] })
    stageSize(1280, 720)
    const host = mount({ team: { ...team, prefs: { motion: 'quiet' } } })
    await openRoom(host)
    expect(lastView().scale).toBe(6)
    await backToTown(host)
    expect(lastView()).toEqual({ width: 1280, height: 720, scale: 3, scrollX: -160, scrollY: -96 })
  })

  it('推近：roomId 不在布局的房间包围盒里时（Bot 私聊）画面仍是小镇全景、取整镇取景，不抛错（布局替身没有 rooms 也不报错）', async () => {
    useCameraScene({ width: 20, height: 12 })
    stageSize(1280, 720)
    const host = mount({ team: { ...team, prefs: { motion: 'quiet' } } })
    await openRoom(host)
    // 目标不是布局里的建筑：画面仍是小镇全景（整镇取景）；room 级的对话框让出右侧 368px，整镇在左侧 912px 可用区按 2 倍居中
    expect(lastView()).toEqual({ width: 1280, height: 720, scale: 2, scrollX: -136, scrollY: -184 })
  })

  it('平移：拖拽与滚轮平移改变 scrollX/scrollY 并被钳制在小镇边界内；镜头不移动面包屑，键盘焦点留在原元素', async () => {
    useCameraScene({ width: 100, height: 40, rooms: [ROOM] }) // 1600×640 源像素：X 可平移，Y 放得下
    stageSize(1280, 720)
    const host = mount({ team: { ...team, prefs: { motion: 'quiet' } } })
    await openRoom(host)
    await backToTown(host)
    expect(lastView()).toEqual({ width: 1280, height: 720, scale: 1, scrollX: 160, scrollY: -48 })
    const crumb = host.querySelector('[data-testid="crumb-overview"]') as HTMLButtonElement
    crumb.focus()
    const canvas = canvasOf(host)
    pointer(canvas, 'pointerdown', 500, 300)
    pointer(canvas, 'pointermove', 400, 300) // 内容左移 100 物理像素
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(lastView()).toEqual({ width: 1280, height: 720, scale: 1, scrollX: 260, scrollY: -48 })
      }),
    )
    expect(lastView()).toEqual({ width: 1280, height: 720, scale: 1, scrollX: 260, scrollY: -48 })
    pointer(canvas, 'pointermove', 0, 300) // 再左移 400：钳在楼层右边界（1600 − 1280）
    pointer(canvas, 'pointerup', 0, 300)
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(lastView().scrollX).toBe(320)
      }),
    )
    expect(lastView().scrollX).toBe(320)
    wheel(canvas, { deltaX: -120 }) // 滚轮向左：内容右移 120（滚轮平移与拖拽同向于内容、反向于滚轮）
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(lastView().scrollX).toBe(200)
      }),
    )
    expect(lastView().scrollX).toBe(200)
    wheel(canvas, { deltaY: 300 }) // 短轴放得下：保持居中
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(lastView().scrollY).toBe(-48)
      }),
    )
    expect(lastView().scrollY).toBe(-48)
    pointer(canvas, 'pointerdown', 300, 300)
    pointer(canvas, 'pointermove', 900, 300) // 向右拖 600：钳在左边界 0
    pointer(canvas, 'pointerup', 900, 300)
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(lastView().scrollX).toBe(0)
      }),
    )
    expect(lastView().scrollX).toBe(0)
    expect(host.querySelector('[data-testid="crumb-overview"]')).toBe(crumb) // 面包屑没有被重建
    expect(document.activeElement).toBe(crumb) // 焦点留在原元素
  })

  it('缩放：Ctrl+滚轮按整数倍步进缩放并钳制在适配倍数到 16 倍之间，指针下的世界点保持不动', async () => {
    useCameraScene({ width: 100, height: 40, rooms: [ROOM] })
    stageSize(1280, 720)
    const host = mount({ team: { ...team, prefs: { motion: 'quiet' } } })
    await openRoom(host)
    await backToTown(host)
    const canvas = canvasOf(host)
    wheel(canvas, { deltaY: -100, ctrlKey: true, clientX: 640, clientY: 360 }) // 中心锚点放大一步：2 倍
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(lastView()).toEqual({ width: 1280, height: 720, scale: 2, scrollX: 960, scrollY: 264 })
      }),
    )
    expect(lastView()).toEqual({ width: 1280, height: 720, scale: 2, scrollX: 960, scrollY: 264 })
    wheel(canvas, { deltaY: -100, ctrlKey: true, clientX: 640, clientY: 360 })
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        const zoomed = lastView()
        expect(zoomed.scale).toBe(3)
      }),
    )
    const zoomed = lastView()
    expect(zoomed.scale).toBe(3)
    expect(zoomed.scrollX / zoomed.scale + 640 / zoomed.scale).toBeCloseTo(800, 5) // 锚点下的世界点 x = 160 + 640
    expect(zoomed.scrollY / zoomed.scale + 360 / zoomed.scale).toBeCloseTo(312, 5)
    for (let i = 0; i < 3; i++) wheel(canvas, { deltaY: 100, ctrlKey: true })
    await wait(60)
    expect(lastView().scale).toBe(1) // 缩回适配倍数后不再变小
    for (let i = 0; i < 17; i++) wheel(canvas, { deltaY: -100, ctrlKey: true })
    await wait(60)
    expect(lastView().scale).toBe(MAX_SCALE) // 封顶 16 倍
    wheel(canvas, { deltaY: 100 }) // 普通滚轮不缩放
    await wait(60)
    expect(lastView().scale).toBe(MAX_SCALE)
  })

  it('缩放：非整数 DPR（1.5）下视口物理宽高向下取整，取景按物理像素适配', async () => {
    useCameraScene({ width: 20, height: 12, rooms: [ROOM] })
    stageSize(643, 361)
    Object.defineProperty(window, 'devicePixelRatio', { value: 1.5, configurable: true })
    const host = mount({ team: { ...team, prefs: { motion: 'quiet' } } })
    await openRoom(host)
    expect(lastView().width).toBe(964) // floor(643 × 1.5)
    expect(lastView().height).toBe(541) // floor(361 × 1.5)
    expect(Number.isInteger(lastView().width)).toBe(true)
    expect(Number.isInteger(lastView().height)).toBe(true)
    expect(lastView().scale).toBe(4) // 房间 80×112：min(12, floor(541/112)) = 4
  })

  it('取景：视口尺寸变化时按当前视图重新取景并补一帧（空闲态重算适配倍数并居中）', async () => {
    useCameraScene({ width: 20, height: 12, rooms: [ROOM] })
    stageSize(1280, 720)
    const host = mount({ team: { ...team, prefs: { motion: 'quiet' } } })
    await openRoom(host)
    await backToTown(host)
    expect(lastView().scale).toBe(3)
    stageSize(1920, 1080)
    window.dispatchEvent(new Event('resize'))
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(lastView()).toEqual({ width: 1920, height: 1080, scale: 5, scrollX: -160, scrollY: -100 })
      }),
    )
    expect(lastView()).toEqual({ width: 1920, height: 1080, scale: 5, scrollX: -160, scrollY: -100 })
  })

  it('缩小窗口：房间视图下把 stage 从 1280×720 缩到 640×360，倍数降到新适配倍数并按新视口居中，房间与上方留白不被裁', async () => {
    useCameraScene({ width: 20, height: 12, rooms: [ROOM] })
    stageSize(1280, 720)
    const host = mount({ team: { ...team, prefs: { motion: 'quiet' } } })
    await openRoom(host)
    expect(lastView()).toEqual({ width: 1280, height: 720, scale: 6, scrollX: -24, scrollY: -120 }) // 对话框让出右侧 368px，房间在左侧 912px 居中
    stageSize(640, 360)
    window.dispatchEvent(new Event('resize'))
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        const world = worldOf(lastView())
        expect(lastView()).toEqual({ width: 640, height: 360, scale: 3, scrollX: 48, scrollY: -60 })
        expect(world.right).toBeGreaterThanOrEqual(112) // 房间右缘
        expect(world.bottom).toBeGreaterThanOrEqual(96) // 房间底缘
      }),
    )
    // 没有放大过（6 = 旧适配倍数）：跟到新视口的适配倍数 min(4, 3) = 3；窄窗下对话框 288px、让位 304px，在左侧 336px 可用区居中后 scrollX = 48、scrollY = −60
    expect(lastView()).toEqual({ width: 640, height: 360, scale: 3, scrollX: 48, scrollY: -60 })
    const world = worldOf(lastView())
    expect(world.left).toBeLessThanOrEqual(32) // 房间左缘
    expect(world.right).toBeGreaterThanOrEqual(112) // 房间右缘
    expect(world.top).toBeLessThanOrEqual(-16) // 上方 32 源像素留白（状态图标）
    expect(world.bottom).toBeGreaterThanOrEqual(96) // 房间底缘
  })

  it('缩小窗口：小镇全景下把 stage 从 1280×720 缩到 640×360，倍数降到新适配倍数且整镇仍居中（不停在旧倍数被裁）', async () => {
    useCameraScene({ width: 20, height: 12, rooms: [ROOM] })
    stageSize(1280, 720)
    const host = mount({ team: { ...team, prefs: { motion: 'quiet' } } })
    await openRoom(host)
    await backToTown(host)
    expect(lastView()).toEqual({ width: 1280, height: 720, scale: 3, scrollX: -160, scrollY: -96 })
    stageSize(640, 360)
    window.dispatchEvent(new Event('resize'))
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        const world = worldOf(lastView())
        expect(lastView()).toEqual({ width: 640, height: 360, scale: 1, scrollX: -160, scrollY: -92 })
        expect(world.right).toBe(480)
        expect(world.bottom).toBe(268)
      }),
    )
    // 整镇 320×208 源像素（y 从 −16 起）：新适配倍数 min(2, 1) = 1，居中后两侧各留 160、上下各留 76
    expect(lastView()).toEqual({ width: 640, height: 360, scale: 1, scrollX: -160, scrollY: -92 })
    const world = worldOf(lastView())
    expect(world.left).toBe(-160) // 视口左缘在世界 x = −160：整镇（0..320）左侧留白 160、右侧留白 480 − 320 = 160
    expect(world.top).toBe(-92) // 整镇（−16..192）上方留白 76、下方留白 268 − 192 = 76
    expect(world.right).toBe(480)
    expect(world.bottom).toBe(268)
  })

  it('缩小窗口：用户放大过再缩小窗口时保留用户倍数并重新钳制（不回落到新适配倍数）', async () => {
    useCameraScene({ width: 100, height: 40, rooms: [ROOM] }) // 1600×640 源像素：适配倍数 1，可平移可放大
    stageSize(1280, 720)
    const host = mount({ team: { ...team, prefs: { motion: 'quiet' } } })
    await openRoom(host)
    await backToTown(host)
    const canvas = canvasOf(host)
    wheel(canvas, { deltaY: -100, ctrlKey: true, clientX: 640, clientY: 360 })
    wheel(canvas, { deltaY: -100, ctrlKey: true, clientX: 640, clientY: 360 }) // 中心锚点放大两步：3 倍
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(lastView().scale).toBe(3)
      }),
    )
    expect(lastView().scale).toBe(3)
    wheel(canvas, { deltaX: 4000, deltaY: 4000 }) // 平移到楼层右下角：3 倍下 scrollX 上限 3520、scrollY 上限 1200
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(lastView()).toEqual({ width: 1280, height: 720, scale: 3, scrollX: 3520, scrollY: 1200 })
      }),
    )
    expect(lastView()).toEqual({ width: 1280, height: 720, scale: 3, scrollX: 3520, scrollY: 1200 })
    stageSize(640, 360)
    window.dispatchEvent(new Event('resize'))
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(lastView()).toEqual({ width: 640, height: 360, scale: 3, scrollX: 3520, scrollY: 1200 })
      }),
    )
    // 放大过（3 > 上次适配倍数 1）：保留 3 倍，世界位置不动（缩小后可平移范围更宽，钳制不改位置）
    expect(lastView()).toEqual({ width: 640, height: 360, scale: 3, scrollX: 3520, scrollY: 1200 })
    stageSize(1920, 1080)
    window.dispatchEvent(new Event('resize'))
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(lastView()).toEqual({ width: 1920, height: 1080, scale: 3, scrollX: 2880, scrollY: 840 })
      }),
    )
    // 窗口放大：仍保留 3 倍（新适配倍数 1），但按新视口重新钳制到楼层边界内
    expect(lastView()).toEqual({ width: 1920, height: 1080, scale: 3, scrollX: 2880, scrollY: 840 })
  })

  it('取景：团队偏好 motion 为 quiet 时导航目标改变不播过渡、直接切到目标取景（没有中间过渡帧）', async () => {
    useCameraScene({ width: 20, height: 12, rooms: [ROOM] })
    stageSize(1280, 720)
    const host = mount({ team: { ...team, prefs: { motion: 'quiet' } } })
    await openRoom(host)
    await backToTown(host)
    await wait(320)
    expect(new Set(views().map((v) => v.scale))).toEqual(new Set([6, 3])) // 只出现两个目标取景的整数倍
  })

  it('取景：系统减少动态效果的设置变化即时生效——开启后导航目标改变直接切到目标取景', async () => {
    const mq = motionQuery(false)
    useCameraScene({ width: 20, height: 12, rooms: [ROOM] })
    stageSize(1280, 720)
    const host = mount()
    await openRoom(host)
    mq.push(true)
    await flush()
    vi.mocked(drawFloor).mockClear()
    await backToTown(host)
    await wait(320)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(new Set(views().map((v) => v.scale))).toEqual(new Set([3]))
        expect(lastView()).toEqual({ width: 1280, height: 720, scale: 3, scrollX: -160, scrollY: -96 })
      }),
    )
    expect(new Set(views().map((v) => v.scale))).toEqual(new Set([3]))
    expect(lastView()).toEqual({ width: 1280, height: 720, scale: 3, scrollX: -160, scrollY: -96 })
  })

  it('推近：建筑内部与小镇全景之间播一次过渡（约 250 毫秒，中间帧仍取整数倍），结束后停在最终取景', async () => {
    useCameraScene({ width: 20, height: 12, rooms: [ROOM] })
    stageSize(1280, 720)
    const host = mount()
    await openRoom(host)
    // 先等建筑内部的取景 effect 真正落定（scale 6）：openRoom 只等到画布出现；高负载下 effect 可能晚于它返回，
    // 此时点「小镇」会被当成首次取景直接切到终点（lastRectRef 仍为 null），过渡根本不播
    await waitUntil(() =>
      meets(() => {
        expect(lastView()?.scale).toBe(6)
      }),
    )
    vi.mocked(drawFloor).mockClear()
    // 接管 rAF 与 performance.now（手动帧队列 + 假时钟）逐帧推进过渡：并行全量回归高负载下真实 rAF 一帧可能迟到 >250ms，
    // tick 直接落到终点、中间帧从未画出（旧写法 waitUntil 超时误红）。第一帧在 backToTown 内排入手动队列（fix-timing-tests-under-load）
    const frameQueue = new Map<number, FrameRequestCallback>()
    let nextHandle = 1
    let fakeNow = performance.now()
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb: FrameRequestCallback) => {
      frameQueue.set(nextHandle, cb)
      return nextHandle++
    })
    const cafSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((handle: number) => {
      frameQueue.delete(handle)
    })
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => fakeNow)
    /** 推进一帧：假时钟 +16ms、以当前假时刻调用队列里的回调，再让出宏任务（preact effect / scheduler 的 paint 链经 setTimeout / rAF 排队，要让出才能接上）。 */
    const frame = async (): Promise<void> => {
      fakeNow += 16
      const pending = [...frameQueue.entries()]
      frameQueue.clear()
      for (const [, cb] of pending) cb(fakeNow)
      for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0))
    }
    /** 手动推进假时钟 ms 毫秒（每 16ms 一帧；tick 用回调实参算进度）。 */
    const pump = async (ms: number): Promise<void> => {
      for (let t = 0; t < ms; t += 16) await frame()
    }
    try {
      await backToTown(host) // 建筑内部 → 小镇全景：同一张常驻画布，播一次过渡
      // preact passive effect 经真实 rAF / 宏任务调度（高负载下可晚于 flush 返回）：先等 startTransition 把第一帧排进手动队列再逐帧推进
      await waitUntil(() => frameQueue.size > 0)
      await pump(240)
      const middle = views().filter((v) => v.scale !== 6 && v.scale !== 3)
      expect(middle.length).toBeGreaterThan(0) // 插值矩形的整数倍（4 或 5）
      expect(middle.every((v) => Number.isInteger(v.scale))).toBe(true)
      await pump(80) // 余量：过渡 250ms ≈ 16 帧，80 帧留足，免得并行负载下差一帧（fix-test-assertion-strength）
      expect(lastView()).toEqual({ width: 1280, height: 720, scale: 3, scrollX: -160, scrollY: -96 })
    } finally {
      nowSpy.mockRestore()
      rafSpy.mockRestore()
      cafSpy.mockRestore()
    }
  })

  it('推近：数据更新与场景 tick 推进不重播过渡、不重置相机（用户平移后的取景保持）', async () => {
    useCameraScene({ width: 100, height: 40, rooms: [ROOM] }, (tick) => [{ botId: 'walk', moving: true, cell: { x: 1 + Math.min(tick, 8), y: 2 }, targetCell: { x: 9, y: 2 } }])
    stageSize(1280, 720)
    const host = mount()
    await openRoom(host)
    await backToTown(host)
    await wait(320) // 过渡结束
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        const canvas = canvasOf(host)
        expect(lastView()).toEqual({ width: 1280, height: 720, scale: 1, scrollX: 160, scrollY: -48 })
      }),
    )
    expect(lastView()).toEqual({ width: 1280, height: 720, scale: 1, scrollX: 160, scrollY: -48 })
    const canvas = canvasOf(host)
    pointer(canvas, 'pointerdown', 500, 300)
    pointer(canvas, 'pointermove', 400, 300)
    pointer(canvas, 'pointerup', 400, 300)
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(lastView().scrollX).toBe(260)
      }),
    )
    expect(lastView().scrollX).toBe(260)
    vi.mocked(drawFloor).mockClear()
    // 数据更新：换一份团队快照（总览重算、场景重建）；场景 tick 由走动的 Bot 每拍推进
    render(<Shell lang="zh" platform="linux" team={{ ...team, revision: team.revision + 1 }} online={true} atlas={atlas} spec={spec} />, host)
    await wait(500)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(views().length).toBeGreaterThanOrEqual(2) // 确有重绘
      }),
    )
    expect(views().length).toBeGreaterThanOrEqual(2) // 确有重绘
    expect(new Set(views().map((v) => `${v.scale}:${v.scrollX}:${v.scrollY}`))).toEqual(new Set(['1:260:-48'])) // 取景纹丝不动
  })
  it('对话框让位（electron-office-fullscreen-scene）：默认展开时房间在右侧浮动列左侧的可用区居中；收起后列里只剩把手，镜头回到整块主区域取景（播一次过渡、画布不变）；再展开重新让位；有待处理审批时收起后列仍让位', async () => {
    useCameraScene({ width: 20, height: 12, rooms: [ROOM] })
    stageSize(1280, 720)
    const host = mount({ team: { ...team, work: { approvals: [] }, userQuestions: {} } }) // 没有待处理卡：收起后列里只剩把手
    await openRoom(host)
    await wait(320)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        const canvas = canvasOf(host)
        expect(lastView()).toEqual({ width: 1280, height: 720, scale: 6, scrollX: -24, scrollY: -120 })
      }),
    )
    // 展开：对话框 352 + 间距 16 = 让出右侧 368px，房间在左侧 912px 可用区按 6 倍居中（两侧各留 216）
    expect(lastView()).toEqual({ width: 1280, height: 720, scale: 6, scrollX: -24, scrollY: -120 })
    const canvas = canvasOf(host)
    ;(host.querySelector('[data-testid="chat-dialog-toggle"]') as HTMLButtonElement).click()
    await flush()
    await wait(320)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        const between = views().filter((view) => view.scrollX !== -24 && view.scrollX !== -208 && view.scrollX > -208 && view.scrollX < -24)
        expect(lastView()).toEqual({ width: 1280, height: 720, scale: 6, scrollX: -208, scrollY: -120 })
        expect(between.length).toBeGreaterThan(0) // 收起是导航目标改变：播了一次过渡，中间帧介于两个取景之间
      }),
    )
    // 收起：inset 为 0，房间回到整块 1280px 居中（两侧各留 400）；画布仍是同一个元素、物理尺寸不变
    expect(lastView()).toEqual({ width: 1280, height: 720, scale: 6, scrollX: -208, scrollY: -120 })
    expect(canvasOf(host)).toBe(canvas)
    const between = views().filter((view) => view.scrollX !== -24 && view.scrollX !== -208 && view.scrollX > -208 && view.scrollX < -24)
    expect(between.length).toBeGreaterThan(0) // 收起是导航目标改变：播了一次过渡，中间帧介于两个取景之间
    ;(host.querySelector('[data-testid="chat-dialog-handle"]') as HTMLButtonElement).click()
    await flush()
    await wait(320)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        const before = views().length
        expect(lastView()).toEqual({ width: 1280, height: 720, scale: 6, scrollX: -24, scrollY: -120 })
      }),
    )
    expect(lastView()).toEqual({ width: 1280, height: 720, scale: 6, scrollX: -24, scrollY: -120 })
    // 数据更新（换一份团队快照）不重播：同一导航目标与展开状态下取景保持
    const before = views().length
    render(<Shell lang="zh" platform="linux" team={{ ...team, revision: team.revision + 1 }} online={true} atlas={atlas} spec={spec} />, host)
    await flush()
    await wait(320)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        const withDock = mount()
        expect(lastView()).toEqual({ width: 1280, height: 720, scale: 6, scrollX: -24, scrollY: -120 })
        expect(views().slice(before).some((view) => view.scrollX !== -24)).toBe(false)
      }),
    )
    expect(lastView()).toEqual({ width: 1280, height: 720, scale: 6, scrollX: -24, scrollY: -120 })
    expect(views().slice(before).some((view) => view.scrollX !== -24)).toBe(false)
    // 有待处理审批（架构师裁定 A）：收起后审批浮层停在列顶，列仍让位——镜头不回整块，热区与气泡不会被它盖住
    const withDock = mount()
    await openRoom(withDock)
    await wait(320)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(withDock.querySelector('[data-testid="approval-dock"]')).not.toBeNull()
      }),
    )
    expect(withDock.querySelector('[data-testid="approval-dock"]')).not.toBeNull()
    ;(withDock.querySelector('[data-testid="chat-dialog-toggle"]') as HTMLButtonElement).click()
    await flush()
    await wait(320)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(withDock.querySelector('[data-testid="approval-dock"]')).not.toBeNull()
        expect(lastView()).toEqual({ width: 1280, height: 720, scale: 6, scrollX: -24, scrollY: -120 })
      }),
    )
    expect(withDock.querySelector('[data-testid="approval-dock"]')).not.toBeNull()
    expect(lastView()).toEqual({ width: 1280, height: 720, scale: 6, scrollX: -24, scrollY: -120 })
  })
})

// ── 场景可点热区（electron-office-scene-hit-targets t2）──────────────────────────
// 小镇全景的建筑热区、建筑内部的小人与四类对象热区：位置按镜头帧换算、可聚焦、带可读名称，动作与既有入口同一套；
// 悬停把高亮目标传给 drawFloor；从热区起手拖拽只平移镜头，短按才触发点击。stage 尺寸经 getBoundingClientRect 桩给定。
describe('Shell > 场景可点热区', () => {
  type Bot = Partial<SceneBot> & { botId: string }
  // 标准单人房（simple-packing 的 session-room-a）：包围盒 (1,0) 7×8、内部 (2,1) 5×6、门 (4,7)、工位 (3,2)
  const ROOM = { roomId: 'room-1', x: 1, y: 0, width: 7, height: 8, interior: { x: 2, y: 1, width: 5, height: 6 }, door: { x: 4, y: 7 }, seats: [{ botId: 'bot-alice', x: 3, y: 2 }] }
  const quietTeam = { ...team, prefs: { motion: 'quiet' } }
  const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
  const draws = (): DrawFloorInput[] => vi.mocked(drawFloor).mock.calls.map((c) => c[0])
  const lastDraw = (): DrawFloorInput => draws()[draws().length - 1] as DrawFloorInput
  const lastView = (): Viewport => draws()[draws().length - 1]?.view as Viewport
  const hitButtons = (host: HTMLElement): HTMLButtonElement[] => [...host.querySelectorAll<HTMLButtonElement>('[data-testid="scene-hit-target"]')]
  const hitOf = (host: HTMLElement, kind: string, id?: string): HTMLButtonElement => {
    const found = hitButtons(host).find((b) => b.dataset.hitKind === kind && (id === undefined || b.dataset.targetId === id))
    if (found === undefined) throw new Error(`missing hit ${kind}:${id ?? ''}`)
    return found
  }
  const keys = (host: HTMLElement): string[] => hitButtons(host).map((b) => `${b.dataset.hitKind}:${b.dataset.targetId}`)
  /** 热区按钮的位置与尺寸（重绘回调写进 style 的 transform 与宽高）。 */
  const box = (el: HTMLElement): { left: number; top: number; width: number; height: number } => {
    const m = /^translate\(([-\d.]+)px, ([-\d.]+)px\)$/.exec(el.style.transform)
    return { left: Number(m?.[1]), top: Number(m?.[2]), width: parseFloat(el.style.width), height: parseFloat(el.style.height) }
  }
  function stageSize(width: number, height: number): void {
    stubStageSize(width, height)
  }
  /** 楼层替身：一间标准单人房；Alice 坐在自己的工位 (3,2)，Bob 站在房间包围盒之外的 (12,2)。 */
  function useHitScene(floor: { width: number; height: number }): void {
    const bots: Bot[] = [
      { botId: 'bot-alice', cell: { x: 3, y: 2 } },
      { botId: 'bot-bob', cell: { x: 12, y: 2 } }
    ]
    sceneStub.impl = (_previous, tick) =>
      ({
        ...scene,
        tick,
        layouts: new Map([['sec-a', { floorId: 'sec-a', ...floor, rooms: [ROOM] }]]),
        bots: bots.map(({ botId, ...rest }) => ({
          botId,
          floorId: 'sec-a',
          cell: { x: 1, y: 1 },
          facing: 'down',
          status: 'idle',
          moving: false,
          speaking: false,
          targetCell: null,
          waitTicks: 0,
          doneSeen: new Map<string, number>(),
          homeRoomId: null,
          currentRoomId: null,
          memberRoomIds: [],
          ...rest
        })),
        agents: []
      }) as unknown as Scene
  }
  function pointer(el: Element, type: string, clientX: number, clientY: number): void {
    el.dispatchEvent(new MouseEvent(type, { clientX, clientY, button: 0, bubbles: true, cancelable: true }))
  }
  async function openRoomView(host: HTMLElement): Promise<void> {
    ;(host.querySelector('[data-testid="room-cell"]') as HTMLButtonElement).click()
    await flush()
    await wait(60)
  }
  /** 小镇全景：默认视图（挂载后就是），不用先进建筑。 */
  async function floorView(host: HTMLElement): Promise<void> {
    await flush()
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(host.querySelector('[data-testid="overview"]')).not.toBeNull()
      }),
    )
    expect(host.querySelector('[data-testid="overview"]')).not.toBeNull()
  }
  /** 当前层级：主容器的 data-level（overview = 小镇全景，room = 建筑内部）。 */
  const level = (host: HTMLElement): string | null => host.querySelector('main')?.getAttribute('data-level') ?? null
  const crumbRoom = (host: HTMLElement): string | null | undefined => host.querySelector('[data-testid="crumb-room"]')?.textContent
  const canvasOf = (host: HTMLElement): HTMLCanvasElement => host.querySelector('canvas') as HTMLCanvasElement
  const snapshot = (draw: DrawFloorInput): string => JSON.stringify([...draw.scene.bots, ...draw.scene.agents].map((who) => ['botId' in who ? who.botId : '', who.cell]))
  afterEach(() => {
    vi.restoreAllMocks()
    delete (window as { dshPixel?: unknown }).dshPixel // 日历用例换上的 call 替身不跨用例
  })

  it('小镇全景：每栋建筑一个可聚焦的原生按钮热区，带可读名称并按镜头定位；点击进入建筑内部', async () => {
    useHitScene({ width: 16, height: 9 })
    stageSize(1280, 720)
    const host = mount({ team: quietTeam })
    await floorView(host)
    // 整镇 16×9 格 = 256×160 源像素（含顶部「!」余量一行），在 1280×720 下按 4 倍居中：镜头 (−32, −26)；房间 (1,0) 7×8 格 → (192,104) 448×512
    const hits = hitButtons(host)
    expect(hits).toHaveLength(1)
    const hit = hits[0] as HTMLButtonElement
    expect(hit.tagName).toBe('BUTTON')
    expect(hit.getAttribute('type')).toBe('button')
    expect(hit.dataset.hitKind).toBe('room')
    expect(hit.dataset.targetId).toBe('room-1')
    expect(hit.className).toBe('pixel-hit-target')
    expect(hit.getAttribute('aria-label')).toBe('平台组，1 名成员')
    expect(box(hit)).toEqual({ left: 192, top: 104, width: 448, height: 512 })
    // 键盘可聚焦；激活与点击是同一个动作
    hit.focus()
    expect(document.activeElement).toBe(hit)
    hit.click()
    await flush()
    expect(level(host)).toBe('room')
    expect(crumbRoom(host)).toContain('平台组')
    // 回到小镇全景：画布保持显示，建筑热区随之回来
    ;(host.querySelector('[data-testid="crumb-overview"]') as HTMLButtonElement).click()
    await flush()
    expect(level(host)).toBe('overview')
    expect(host.querySelector('[data-testid="town-canvas"]')).not.toBeNull()
    expect(hitButtons(host)).toHaveLength(1)
  })

  it('房间内部：小人热区只占座位列宽（不遮挡白板、目标条、便签墙），打开该 Bot 的聊天；先关掉房间对象面板，再把焦点落到它的首张待处理卡', async () => {
    useHitScene({ width: 16, height: 9 })
    stageSize(1280, 720)
    // 两个 Bot 各有一张待处理的工具审批卡
    const host = mount({ team: { ...quietTeam, work: { ...quietTeam.work, approvals: [...quietTeam.work.approvals, { id: 'ap-2', roomId: 'room-2', botId: 'bot-bob', tool: 'shell' }] } } })
    await openRoomView(host)
    // 房间取景 4 倍：身体框 (48,5) 16×38 源像素 → (544,188) 64×152；顶行对象在 y=232。
    // 对话框默认展开、让出右侧 368px：镜头在左侧 912px 可用区重新居中，比整块居中左移 184px → (360,188)，顶行对象 y 不变
    expect(keys(host)).toEqual(['bot:bot-alice', 'whiteboard:whiteboard', 'goal-bar:goal-bar', 'sticky-wall:sticky-wall', 'member-nameplate:member-nameplate'])
    const hit = hitOf(host, 'bot', 'bot-alice')
    expect(hit.getAttribute('aria-label')).toBe('Alice（Bot）')
    expect(box(hit)).toEqual({ left: 360, top: 188, width: 64, height: 152 })
    const body = box(hit)
    for (const [kind, left] of [['whiteboard', 296], ['goal-bar', 424], ['sticky-wall', 552]] as const) {
      const other = box(hitOf(host, kind))
      expect(other, kind).toEqual({ left, top: 232, width: 64, height: 64 })
      expect(other.left + other.width <= body.left || other.left >= body.left + body.width, `${kind} 与小人热区零水平重叠`).toBe(true)
    }
    // 房间包围盒之外的 Bob 没有热区
    expect(hitButtons(host).some((b) => b.dataset.targetId === 'bot-bob')).toBe(false)
    // 先打开房间对象面板：它是场景上方的浮层，审批停靠区与聊天对话框照常挂着（electron-office-fullscreen-scene）
    ;(host.querySelector('[data-testid="open-board"]') as HTMLButtonElement).click()
    await flush()
    expect(host.querySelector('[data-testid="room-objects-panel"]')?.closest('.pixel-floating-panel')).not.toBeNull()
    expect(host.querySelector('[data-testid="approval-dock"]')).not.toBeNull()
    hit.click()
    await flush()
    // 面板已关，进了 Alice 的聊天；审批浮层仍在
    expect(host.querySelector('[data-testid="room-objects-panel"]')).toBeNull()
    expect(host.querySelector('[data-testid="approval-dock"]')).not.toBeNull()
    expect(level(host)).toBe('room')
    expect(crumbRoom(host)).toContain('Alice')
    // 焦点落在 Alice 的首张待处理卡（工具审批 ap-1），不落在 Bob 的审批卡 ap-2
    const focused = document.activeElement as HTMLElement
    expect(focused.dataset.testid).toBe('approval-ap-1')
    expect(focused.dataset.botId).toBe('bot-alice')
    const bobs = host.querySelector<HTMLElement>('article.pixel-approval-card[data-bot-id="bot-bob"]')
    expect(bobs?.dataset.testid).toBe('approval-ap-2')
    expect(focused).not.toBe(bobs)
  })

  it('四类对象热区打开与侧栏按钮相同的面板：白板→看板、便签墙→待办、目标条→目标、成员名牌→成员页签；侧栏按钮与成员列表仍在', async () => {
    useHitScene({ width: 16, height: 9 })
    stageSize(1280, 720)
    const host = mount({ team: quietTeam })
    await openRoomView(host)
    hitOf(host, 'whiteboard').click()
    await flush()
    expect(host.querySelector('[data-testid="room-board-view"]')).not.toBeNull()
    hitOf(host, 'sticky-wall').click()
    await flush()
    expect(host.querySelector('[data-testid="room-todos-view"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="room-board-view"]')).toBeNull()
    hitOf(host, 'goal-bar').click()
    await flush()
    expect(host.querySelector('[data-testid="room-goal-view"]')).not.toBeNull()
    hitOf(host, 'member-nameplate').click()
    await flush()
    const members = host.querySelector('[data-testid="room-members-view"]')
    expect(members).not.toBeNull()
    expect(members?.textContent).toContain('Alice')
    // 与对话框页签栏的入口同一套状态：面板页签高亮在「成员」；既有入口按钮与页签都还在
    expect(host.querySelector('[data-testid="tab-members"]')?.getAttribute('aria-selected')).toBe('true')
    for (const testid of ['open-board', 'open-todos', 'open-goal', 'tab-board', 'tab-todos', 'tab-goal', 'tab-members']) expect(host.querySelector(`[data-testid="${testid}"]`), testid).not.toBeNull()
    // 对话框自己的「成员」页签在对话框体内显示成员列表（electron-office-fullscreen-scene）；随后切回聊天页签
    ;(host.querySelector('[data-testid="chat-dialog-tab-members"]') as HTMLButtonElement).click()
    await flush()
    expect(host.querySelector('.pixel-floor__members')?.textContent).toContain('Alice')
    ;(host.querySelector('[data-testid="chat-dialog-tab-chat"]') as HTMLButtonElement).click()
    await flush()
    ;(host.querySelector('[data-testid="open-board"]') as HTMLButtonElement).click()
    await flush()
    expect(host.querySelector('[data-testid="room-board-view"]')).not.toBeNull()
    // English：四类对象的可读名称是英文
    render(<Shell lang="en" platform="linux" team={quietTeam} online={true} atlas={atlas} spec={spec} />, host)
    await flush()
    expect(hitOf(host, 'whiteboard').getAttribute('aria-label')).toBe('Whiteboard')
    expect(hitOf(host, 'sticky-wall').getAttribute('aria-label')).toBe('Sticky wall')
    expect(hitOf(host, 'goal-bar').getAttribute('aria-label')).toBe('Goal bar')
    expect(hitOf(host, 'member-nameplate').getAttribute('aria-label')).toBe('Member nameplate')
    for (const hit of hitButtons(host)) expect(hit.getAttribute('aria-label')).not.toMatch(/[\u4e00-\u9fff]/)
  })

  it('悬停房间或小人热区时把高亮目标传给 drawFloor，移开后清除；四类对象热区不高亮', async () => {
    useHitScene({ width: 16, height: 9 })
    stageSize(1280, 720)
    const host = mount({ team: quietTeam })
    await floorView(host)
    vi.mocked(drawFloor).mockClear()
    const room = hitOf(host, 'room')
    room.dispatchEvent(new MouseEvent('pointerenter'))
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(lastDraw().highlight).toEqual({ kind: 'room', id: 'room-1' })
      }),
    )
    expect(lastDraw().highlight).toEqual({ kind: 'room', id: 'room-1' })
    room.dispatchEvent(new MouseEvent('pointerleave'))
    await wait(60)
    expect(lastDraw().highlight ?? null).toBeNull()
    room.click()
    await flush()
    await wait(60)
    vi.mocked(drawFloor).mockClear()
    const bot = hitOf(host, 'bot', 'bot-alice')
    bot.dispatchEvent(new MouseEvent('pointerenter'))
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(lastDraw().highlight).toEqual({ kind: 'bot', id: 'bot-alice' })
      }),
    )
    expect(lastDraw().highlight).toEqual({ kind: 'bot', id: 'bot-alice' })
    bot.dispatchEvent(new MouseEvent('pointerleave'))
    hitOf(host, 'whiteboard').dispatchEvent(new MouseEvent('pointerenter'))
    await wait(60)
    expect(lastDraw().highlight ?? null).toBeNull()
  })

  it('拖拽与短按：视口外的房间没有热区；从热区起手位移超过阈值才平移镜头、不触发热区点击、不改小人位置，按钮不重建且焦点不丢；短按后 click 照常触发', async () => {
    useHitScene({ width: 100, height: 40 }) // 1600×640 源像素：X 可平移
    stageSize(1280, 720)
    const host = mount({ team: quietTeam })
    await floorView(host)
    expect(lastView()).toEqual({ width: 1280, height: 720, scale: 1, scrollX: 160, scrollY: -48 })
    // 房间（源像素 x 16–128）完全在视口（x ≥ 160）左侧之外：没有热区
    expect(hitButtons(host)).toHaveLength(0)
    const canvas = canvasOf(host)
    pointer(canvas, 'pointerdown', 300, 300)
    pointer(canvas, 'pointermove', 900, 300)
    pointer(canvas, 'pointerup', 900, 300)
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        const hit = hitOf(host, 'room')
        expect(lastView().scrollX).toBe(0)
        expect(box(hit)).toEqual({ left: 16, top: 48, width: 112, height: 128 })
      }),
    )
    expect(lastView().scrollX).toBe(0)
    const hit = hitOf(host, 'room')
    expect(box(hit)).toEqual({ left: 16, top: 48, width: 112, height: 128 })
    hit.focus()
    const before = snapshot(lastDraw())
    // 从热区起手：5 CSS px 以内的移动既不平移也不算拖拽
    pointer(hit, 'pointerdown', 600, 300)
    pointer(hit, 'pointermove', 597, 301)
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(lastView().scrollX).toBe(0)
      }),
    )
    expect(lastView().scrollX).toBe(0)
    // 越过阈值：只平移镜头（内容左移 100）
    pointer(hit, 'pointermove', 500, 300)
    pointer(hit, 'pointerup', 500, 300)
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(lastView().scrollX).toBe(100)
        expect(level(host)).toBe('overview')
      }),
    )
    expect(lastView().scrollX).toBe(100)
    expect(level(host)).toBe('overview')
    expect(snapshot(lastDraw())).toBe(before) // 拖动小人（热区）不改变位置与场景快照
    // 拖拽之后落到按钮上的 click 被拦下：不导航
    hit.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    await flush()
    expect(level(host)).toBe('overview')
    // 热区按钮没有被重建、焦点还在；位置跟随镜头并裁到视口左边
    expect(hitOf(host, 'room')).toBe(hit)
    expect(document.activeElement).toBe(hit)
    expect(box(hit)).toEqual({ left: 0, top: 48, width: 28, height: 128 })
    // 热区上的滚轮与 Ctrl+滚轮同样操作镜头：滚轮向左把内容右移回 120（钳在左边界），房间完整回到视口，热区跟着变宽
    const hitWheel = (init: { deltaX?: number; deltaY?: number; ctrlKey?: boolean; clientX?: number; clientY?: number }): void => {
      const event = new WheelEvent('wheel', { deltaX: init.deltaX ?? 0, deltaY: init.deltaY ?? 0, bubbles: true, cancelable: true })
      Object.defineProperty(event, 'ctrlKey', { value: init.ctrlKey ?? false })
      Object.defineProperty(event, 'clientX', { value: init.clientX ?? 600 })
      Object.defineProperty(event, 'clientY', { value: init.clientY ?? 300 })
      hit.dispatchEvent(event)
    }
    hitWheel({ deltaX: -120 })
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(lastView().scrollX).toBe(0)
        expect(box(hit)).toEqual({ left: 16, top: 48, width: 112, height: 128 })
      }),
    )
    expect(lastView().scrollX).toBe(0)
    expect(hitOf(host, 'room')).toBe(hit)
    expect(box(hit)).toEqual({ left: 16, top: 48, width: 112, height: 128 })
    // 以房间中心为锚点放大一步到 2 倍：锚点下的世界点 (72,56) 不动，相机落到 (36,4)；房间世界 x 16–128、y 0–128
    // 换算后左上角越出视口，热区裁成 (0,0) 184×248，按钮仍是同一个、焦点还在
    hitWheel({ deltaY: -100, ctrlKey: true, clientX: 72, clientY: 104 })
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(lastView().scale).toBe(2)
        expect(box(hit)).toEqual({ left: 0, top: 0, width: 184, height: 248 })
      }),
    )
    expect(lastView().scale).toBe(2)
    expect(hitOf(host, 'room')).toBe(hit)
    expect(document.activeElement).toBe(hit)
    expect(box(hit)).toEqual({ left: 0, top: 0, width: 184, height: 248 })
    // 回到适配倍数后短按（不超过阈值）释放，click 照常触发：进入房间
    hitWheel({ deltaY: 100, ctrlKey: true })
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(lastView().scale).toBe(1)
      }),
    )
    expect(lastView().scale).toBe(1)
    pointer(hit, 'pointerdown', 600, 300)
    pointer(hit, 'pointermove', 603, 301)
    pointer(hit, 'pointerup', 603, 301)
    hit.click()
    await flush()
    expect(level(host)).toBe('room')
    expect(crumbRoom(host)).toContain('平台组')
  })

  it('进别的街区的建筑：热区与重绘按当前街区的那份布局副本过滤（副本只差 floorId 标签），楼里的小人照常可点', async () => {
    // 小镇布局每个楼层键各贴一份只差 floorId 的副本；曾经误拿第一份（研发街区）去算运营街区建筑里的热区，小人被按 floorId 全过滤掉
    sceneStub.impl = (_previous, tick) =>
      ({
        ...scene,
        tick,
        layouts: new Map([
          ['sec-a', { floorId: 'sec-a', width: 16, height: 9, rooms: [ROOM] }],
          ['sec-b', { floorId: 'sec-b', width: 16, height: 9, rooms: [{ ...ROOM, roomId: 'room-2' }] }]
        ]),
        bots: [
          {
            botId: 'bot-bob',
            floorId: 'sec-b',
            cell: { x: 3, y: 2 },
            facing: 'down',
            status: 'idle',
            moving: false,
            speaking: false,
            targetCell: null,
            waitTicks: 0,
            doneSeen: new Map<string, number>(),
            homeRoomId: null,
            currentRoomId: null,
            memberRoomIds: []
          }
        ],
        agents: []
      }) as unknown as Scene
    const host = mount({ team: quietTeam })
    await flush()
    const cell = [...host.querySelectorAll<HTMLButtonElement>('[data-testid="room-cell"]')].find((b) => b.textContent?.includes('客服组')) as HTMLButtonElement
    cell.click()
    await flush()
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(level(host)).toBe('room')
        expect(crumbRoom(host)).toContain('客服组')
        expect(keys(host)).toContain('bot:bot-bob')
        expect(lastDraw().floorId).toBe('sec-b')
      }),
    )
    expect(level(host)).toBe('room')
    expect(crumbRoom(host)).toContain('客服组')
    expect(keys(host)).toContain('bot:bot-bob')
    expect(lastDraw().floorId).toBe('sec-b')
  })

  it('聚焦请求只消费一次（迟到的卡不抢焦点）：点没有待处理项的小人热区，请求当场被消费清空；之后它的待处理卡才到达，聊天输入框里的焦点不被拽走', async () => {
    useHitScene({ width: 16, height: 9 })
    stageSize(1280, 720)
    // 起初 Alice 没有任何待处理项（去掉她唯一的审批 ap-1）
    const noWork = { ...quietTeam, work: { ...quietTeam.work, approvals: [] } }
    const host = mount({ team: noWork })
    await openRoomView(host)
    hitOf(host, 'bot', 'bot-alice').click()
    await flush()
    expect(crumbRoom(host)).toContain('Alice')
    // 没有卡：停靠区不渲染，焦点不落到任何卡
    expect(host.querySelector('[data-testid="approval-dock"]')).toBeNull()
    const input = host.querySelector('[data-testid="chat-input"]') as HTMLInputElement
    input.focus()
    expect(document.activeElement).toBe(input)
    // 迟到的卡：Alice 的工具审批 ap-1 到达（停靠区随之渲染）；焦点留在用户正在打字的输入框
    render(<Shell lang="zh" platform="linux" team={quietTeam} online={true} atlas={atlas} spec={spec} />, host)
    await flush()
    expect(host.querySelector('[data-testid="approval-ap-1"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="chat-input"]')).toBe(input)
    expect(document.activeElement).toBe(input)
  })

  it('聚焦请求只消费一次（停靠区重挂不抢焦点）：点有待处理项的小人热区后焦点落到它的首张卡；焦点移开后停靠区卸载再重新挂载，不再跳回卡片', async () => {
    useHitScene({ width: 16, height: 9 })
    stageSize(1280, 720)
    const host = mount({ team: quietTeam })
    await openRoomView(host)
    hitOf(host, 'bot', 'bot-alice').click()
    await flush()
    expect((document.activeElement as HTMLElement).dataset.testid).toBe('approval-ap-1')
    const input = host.querySelector('[data-testid="chat-input"]') as HTMLInputElement
    input.focus()
    expect(document.activeElement).toBe(input)
    // 停靠区卸载（回总览）再重新挂载（从总览再进平台组，不经小人热区、不发新请求）：ap-1 仍在，但焦点不再被它抢走
    ;(host.querySelector('[data-testid="crumb-overview"]') as HTMLButtonElement).click()
    await flush()
    expect(host.querySelector('[data-testid="approval-dock"]')).toBeNull()
    const cell = host.querySelector('[data-testid="room-cell"]') as HTMLButtonElement
    cell.focus()
    expect(document.activeElement).toBe(cell)
    cell.click()
    await flush()
    expect(host.querySelector('[data-testid="approval-ap-1"]')).not.toBeNull()
    const focusedCard = [...host.querySelectorAll('article.pixel-approval-card')].find((card) => card === document.activeElement)
    expect(focusedCard).toBeUndefined()
  })

  it('悬停加固（热区集合变化）：悬停的房间热区因镜头平移离开视口、或因点击导航进入房间而从热区集合里消失时，悬停被清空，之后的绘制不再带它的高亮框', async () => {
    useHitScene({ width: 100, height: 40 }) // 1600×640 源像素：X 可平移
    stageSize(1280, 720)
    const host = mount({ team: quietTeam })
    await floorView(host)
    const canvas = canvasOf(host)
    // 房间起初在视口左侧之外；向右拖 600 把镜头钳回左边界，房间热区出现
    pointer(canvas, 'pointerdown', 300, 300)
    pointer(canvas, 'pointermove', 900, 300)
    pointer(canvas, 'pointerup', 900, 300)
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(lastView().scrollX).toBe(0)
      }),
    )
    expect(lastView().scrollX).toBe(0)
    vi.mocked(drawFloor).mockClear()
    hitOf(host, 'room').dispatchEvent(new MouseEvent('pointerenter'))
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(lastDraw().highlight).toEqual({ kind: 'room', id: 'room-1' })
      }),
    )
    expect(lastDraw().highlight).toEqual({ kind: 'room', id: 'room-1' })
    // 向左拖 160 把房间推出视口（指针没有离开热区、也没有 pointerleave）：热区消失，悬停随之清空
    pointer(canvas, 'pointerdown', 600, 300)
    pointer(canvas, 'pointermove', 440, 300)
    pointer(canvas, 'pointerup', 440, 300)
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(lastView().scrollX).toBe(160)
      }),
    )
    expect(lastView().scrollX).toBe(160)
    expect(hitButtons(host)).toHaveLength(0)
    expect(lastDraw().highlight ?? null).toBeNull()
    // 拖回左边让房间回到视口，再次悬停后点击它进房：导航让房间热区从集合里消失，悬停同样被清空
    pointer(canvas, 'pointerdown', 300, 300)
    pointer(canvas, 'pointermove', 540, 300)
    pointer(canvas, 'pointerup', 540, 300)
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        const room = hitOf(host, 'room')
        expect(lastView().scrollX).toBe(0)
      }),
    )
    expect(lastView().scrollX).toBe(0)
    const room = hitOf(host, 'room')
    room.dispatchEvent(new MouseEvent('pointerenter'))
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(lastDraw().highlight).toEqual({ kind: 'room', id: 'room-1' })
      }),
    )
    expect(lastDraw().highlight).toEqual({ kind: 'room', id: 'room-1' })
    // 上一步拖拽后的 click 会被拦下：先在房间热区上短按（位移为 0）再点击
    pointer(room, 'pointerdown', 72, 104)
    pointer(room, 'pointerup', 72, 104)
    room.click()
    await flush()
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(level(host)).toBe('room')
      }),
    )
    expect(level(host)).toBe('room')
    expect(keys(host)).not.toContain('room:room-1')
    expect(lastDraw().highlight ?? null).toBeNull()
  })

  it('悬停加固（热区动作）：悬停小人时激活另一个热区也清空悬停——即使该小人的热区仍在集合里，面板打开后的绘制不再残留高亮框', async () => {
    useHitScene({ width: 16, height: 9 })
    stageSize(1280, 720)
    const host = mount({ team: quietTeam })
    await openRoomView(host)
    vi.mocked(drawFloor).mockClear()
    hitOf(host, 'bot', 'bot-alice').dispatchEvent(new MouseEvent('pointerenter'))
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(lastDraw().highlight).toEqual({ kind: 'bot', id: 'bot-alice' })
      }),
    )
    expect(lastDraw().highlight).toEqual({ kind: 'bot', id: 'bot-alice' })
    // 指针没有离开小人热区（没有 pointerleave）：激活白板热区打开看板
    hitOf(host, 'whiteboard').click()
    await flush()
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(host.querySelector('[data-testid="room-board-view"]')).not.toBeNull()
        expect(keys(host)).toContain('bot:bot-alice')
      }),
    )
    expect(host.querySelector('[data-testid="room-board-view"]')).not.toBeNull()
    // 小人热区仍在集合里（不是靠集合变化清掉的），高亮框照样不再画
    expect(keys(host)).toContain('bot:bot-alice')
    expect(lastDraw().highlight ?? null).toBeNull()
  })

  // ── 公告栏（pixel-town-bulletin-board）：小镇全景里「需要你」的第二个同源入口 ──
  /** 一栋标准单人房加广场 (0,9) 5×6 的小镇：公告栏落在广场顶行居中两格 (1,9) 与 (2,9)，不与建筑、道路重叠；广场格登记为开放地板（化身恢复要读格子种类）。 */
  const plazaLayout = (): Record<string, unknown> => {
    const cells = new Uint8Array(16 * 16)
    for (let y = 9; y < 15; y++) for (let x = 0; x < 5; x++) cells[y * 16 + x] = CELL_OPEN_FLOOR
    return { floorId: 'sec-a', width: 16, height: 16, openArea: { x: 0, y: 9, width: 5, height: 6 }, rooms: [ROOM], cells }
  }
  function usePlazaScene(): void {
    sceneStub.impl = (_previous, tick) =>
      ({ ...scene, tick, layouts: new Map([['sec-a', plazaLayout()]]) }) as unknown as Scene
  }
  /** 团队快照：提问、工具审批与一条带值哨兵的密钥请求（与「需要你」同一数据来源）。 */
  const bulletinTeam = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    ...quietTeam,
    work: { approvals: [{ id: 'ap-1', roomId: 'room-1', botId: 'bot-alice', tool: 'shell' }] },
    userQuestions: { 's-b': [{ id: 'q-1', question: '继续吗？' }] },
    secretRequests: { 'bot-bob': [{ id: 'sr-1', sessionId: 's-b', name: 'API_KEY', value: 'SENTINEL-SECRET-7f3a' }] },
    ...extra
  })
  const pendingFree = { ...quietTeam, work: { approvals: [] }, userQuestions: {} }
  const SECRET_SENTINEL = 'SENTINEL-SECRET-7f3a'
  type Paper = { kind: string; chat: string; bot: string; label: string; text: string; el: HTMLButtonElement }
  const papersOf = (host: HTMLElement): Paper[] =>
    [...host.querySelectorAll<HTMLButtonElement>('[data-testid="bulletin-paper"]')].map((el) => ({
      kind: el.dataset.kind ?? '',
      chat: el.dataset.chatId ?? '',
      bot: el.dataset.botId ?? '',
      label: el.getAttribute('aria-label') ?? '',
      text: el.textContent ?? '',
      el
    }))
  const paperTriples = (host: HTMLElement): string[][] => papersOf(host).map((paper) => [paper.kind, paper.chat, paper.bot])
  const needsYouTriples = (host: HTMLElement): string[][] =>
    [...host.querySelectorAll<HTMLButtonElement>('[data-testid="needsyou-item"]')].map((el) => [el.dataset.kind ?? '', el.dataset.chatId ?? '', el.dataset.botId ?? ''])
  const openBulletin = async (host: HTMLElement): Promise<void> => {
    hitOf(host, 'bulletin-board').click()
    await flush()
  }
  /** 最近一次小镇全景绘制收到的「公告栏是否有待处理项」。 */
  const pendingFlag = (): boolean | undefined => {
    const last = draws().filter((draw) => draw.floorId === undefined).at(-1) as { bulletinBoardPending?: boolean } | undefined
    return last?.bulletinBoardPending
  }

  it('公告栏热区：小镇全景里一个可聚焦的原生按钮，可读名称含待处理总数；点击打开公告栏浮层，Escape 关闭并把焦点还给热区', async () => {
    usePlazaScene()
    stageSize(1280, 720)
    const host = mount({ team: bulletinTeam() })
    await floorView(host)
    // 空间顺序：建筑在上一行，公告栏在广场顶行，排在建筑之后
    // 【适配理由：pixel-town-calendar 起广场顶行最右一格多一个日历牌热区，按空间顺序排在公告栏之后】
    // 【适配理由：pixel-town-development 起广场顶行最左一格多一个社区告示牌热区，按空间顺序（x 最小）排在公告栏之前】
    // 【适配理由：pixel-town-daily-news 起广场顶行倒数第二格多一个信箱热区，按空间顺序（x=信箱格）排在公告栏与日历牌之间；原断言意图（全景热区按空间顺序排入 Tab）不变】
    expect(keys(host)).toEqual(['room:room-1', 'project-board:project-board', 'bulletin-board:bulletin-board', 'mailbox:mailbox', 'calendar-board:calendar-board'])
    const hit = hitOf(host, 'bulletin-board')
    expect(hit.tagName).toBe('BUTTON')
    expect(hit.className).toBe('pixel-hit-target')
    expect(hit.getAttribute('aria-label')).toBe('公告栏，3 项待处理')
    // 两格宽：宽是高的两倍
    const frame = box(hit)
    expect(frame.width).toBe(frame.height * 2)
    hit.focus()
    expect(document.activeElement).toBe(hit)
    hit.click()
    await flush()
    const panel = host.querySelector('[data-testid="bulletin-panel"]')
    expect(panel).not.toBeNull()
    expect(panel?.getAttribute('role')).toBe('dialog')
    expect(panel?.getAttribute('aria-label')).toBe('公告栏')
    expect(host.querySelector('[data-testid="needsyou-panel"]')).toBeNull()
    expect(level(host)).toBe('overview') // 不改导航
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flush()
    expect(host.querySelector('[data-testid="bulletin-panel"]')).toBeNull()
    expect(document.activeElement).toBe(hit)
  })

  it('纸条与「需要你」同源：总数一致，纸条的种类 / 跳转目标 / 村民与「需要你」条目逐项一致；每张有村民名、头像位、种类图标加可见种类文字与摘要，密钥值哨兵不出现在 DOM', async () => {
    usePlazaScene()
    stageSize(1280, 720)
    const host = mount({ team: bulletinTeam() })
    await floorView(host)
    await openBulletin(host)
    expect(host.querySelector('[data-testid="bulletin-total"]')?.getAttribute('data-total')).toBe('3')
    expect(host.querySelector('[data-testid="bulletin-total"]')?.textContent).toBe('共 3 项求助')
    expect(host.querySelector('[data-testid="bulletin-empty"]')).toBeNull()
    expect(host.querySelector('[data-testid="bulletin-readonly-hint"]')).toBeNull()
    const list = papersOf(host)
    // 分节顺序与「需要你」相同：提问、工具审批、密钥请求
    expect(list.map((paper) => paper.kind)).toEqual(['question', 'approval', 'secret'])
    // 跳转目标与「需要你」同一规则：村民所在群优先（Bob 属于客服组 room-2），botId 只用于头像位
    expect(list[0]).toMatchObject({ kind: 'question', chat: 'room-2', bot: 'bot-bob' })
    expect(list[0]?.label).toBe('Bob的提问：继续吗？')
    expect(list[1]).toMatchObject({ kind: 'approval', chat: 'room-1', bot: 'bot-alice' })
    expect(list[2]).toMatchObject({ kind: 'secret', chat: 'room-2', bot: 'bot-bob' })
    expect(list[2]?.label).toBe('Bob的密钥请求：API_KEY') // 摘要只有请求名
    for (const paper of list) {
      // 头像位（对读屏隐藏）、种类图标（对读屏隐藏）与旁边的可见种类文字、发起村民名
      expect(paper.el.querySelector('.pixel-bulletin-paper__avatar[aria-hidden="true"]'), paper.kind).not.toBeNull()
      expect(paper.el.querySelector('svg.pixel-icon[aria-hidden="true"]'), paper.kind).not.toBeNull()
      expect(paper.el.querySelector('.pixel-bulletin-paper__kind')?.textContent, paper.kind).toBe(
        { question: '提问', approval: '工具审批', secret: '密钥请求' }[paper.kind as 'question' | 'approval' | 'secret']
      )
      expect(paper.text).toContain(paper.kind === 'approval' ? 'Alice' : 'Bob')
    }
    // 密钥值哨兵不在任何 DOM 文本、属性或可读名称里
    expect(host.innerHTML.includes(SECRET_SENTINEL)).toBe(false)
    // 与「需要你」面板逐项对照（同一时刻只开一个面板：先取纸条，再切到「需要你」）
    const triples = paperTriples(host)
    ;(host.querySelector('[data-testid="open-needsyou"]') as HTMLButtonElement).click()
    await flush()
    expect(host.querySelector('[data-testid="needsyou-total"]')?.textContent).toBe('共 3 项待处理')
    expect(needsYouTriples(host)).toEqual(triples)
  })

  it('点纸条与点「需要你」条目执行同一跳转：打开对应聊天占位并关面板；面板里没有输入框', async () => {
    usePlazaScene()
    stageSize(1280, 720)
    const host = mount({ team: bulletinTeam() })
    await floorView(host)
    await openBulletin(host)
    const panel = host.querySelector('[data-testid="bulletin-panel"]')
    expect(panel?.querySelector('input, textarea, select')).toBeNull()
    papersOf(host)[0]!.el.click()
    await flush()
    expect(host.querySelector('[data-testid="bulletin-panel"]')).toBeNull()
    expect(host.querySelector('[data-testid="chat-placeholder"]')).not.toBeNull()
    expect(crumbRoom(host)).toContain('客服组') // 跳到提问所在的群会话
    // 同一条目从「需要你」进入到达同一处
    ;(host.querySelector('[data-testid="open-needsyou"]') as HTMLButtonElement).click()
    await flush()
    ;(host.querySelector('[data-testid="needsyou-item"]') as HTMLButtonElement).click()
    await flush()
    expect(crumbRoom(host)).toContain('客服组')
  })

  it('没有待处理项：公告栏仍可打开，显示总数 0 与空状态、没有纸条；drawTown 收到的 bulletinBoardPending 为 false', async () => {
    usePlazaScene()
    stageSize(1280, 720)
    const host = mount({ team: pendingFree })
    await floorView(host)
    expect(hitOf(host, 'bulletin-board').getAttribute('aria-label')).toBe('公告栏，没有待处理项')
    await openBulletin(host)
    expect(host.querySelector('[data-testid="bulletin-total"]')?.getAttribute('data-total')).toBe('0')
    expect(host.querySelector('[data-testid="bulletin-empty"]')?.textContent).toBe('公告栏上没有求助纸条')
    expect(papersOf(host)).toEqual([])
    expect(pendingFlag()).toBe(false)
  })

  it('只读宿主：公告栏显示「此 DSH 为只读」，纸条不禁用、照常可点并跳转到对应聊天；面板里除纸条外没有任何动作控件', async () => {
    usePlazaScene()
    stageSize(1280, 720)
    const host = mount({ team: bulletinTeam({ readOnly: true }) })
    await floorView(host)
    await openBulletin(host)
    expect(host.querySelector('[data-testid="bulletin-readonly-hint"]')?.textContent).toBe('此 DSH 为只读')
    const list = papersOf(host)
    expect(list).toHaveLength(3)
    for (const paper of list) expect(paper.el.disabled, paper.kind).toBe(false)
    const panel = host.querySelector('[data-testid="bulletin-panel"]')
    expect(panel?.querySelectorAll('button, input, textarea, select')).toHaveLength(3) // 只有纸条
    expect(panel?.querySelector('input, textarea')).toBeNull()
    list[1]!.el.click()
    await flush()
    expect(host.querySelector('[data-testid="bulletin-panel"]')).toBeNull()
    expect(host.querySelector('[data-testid="chat-placeholder"]')).not.toBeNull()
  })

  it('English：公告栏热区可读名称、标题、总数与纸条的可读名称没有未本地化中文', async () => {
    usePlazaScene()
    stageSize(1280, 720)
    const host = mount({ team: bulletinTeam(), lang: 'en' })
    await floorView(host)
    const hit = hitOf(host, 'bulletin-board')
    expect(hit.getAttribute('aria-label')).toBe('Bulletin board, 3 pending items')
    hit.click()
    await flush()
    expect(host.querySelector('[data-testid="bulletin-panel"]')?.getAttribute('aria-label')).toBe('Bulletin board')
    expect(host.querySelector('[data-testid="bulletin-total"]')?.textContent).toBe('3 requests')
    expect(papersOf(host).map((paper) => paper.label)).toEqual([
      'Question from Bob: 继续吗？',
      'Tool approval from Alice: shell',
      'Secret request from Bob: API_KEY'
    ])
    // 团队数据里的名字与提问正文是数据不翻译：剔除后再查界面文案
    const dataNames = ['Alice', 'Bob', 'API_KEY', '继续吗？']
    let rest = host.querySelector('[data-testid="bulletin-panel"]')?.textContent ?? ''
    for (const name of dataNames) rest = rest.split(name).join('')
    expect(/[\u4e00-\u9fff]+/.exec(rest)?.[0] ?? null, '纸条里有未本地化中文').toBeNull()
    for (const paper of papersOf(host)) {
      let label = paper.label
      for (const name of dataNames) label = label.split(name).join('')
      expect(/[\u4e00-\u9fff]+/.exec(label)?.[0] ?? null, '纸条可读名称里有未本地化中文').toBeNull()
    }
  })

  it('静态态（quiet）下只有待处理有无变化也请求重绘一帧：空白板 ↔ 贴纸张；同一状态重建不重复请求；有待处理项时 drawTown 收到 true', async () => {
    usePlazaScene()
    stageSize(1280, 720)
    const host = mount({ team: pendingFree })
    await floorView(host)
    await wait(400) // 初始帧画完
    expect(pendingFlag()).toBe(false)
    const rerender = async (next: Record<string, unknown>): Promise<void> => {
      render(<Shell lang="zh" platform="linux" team={next} online={true} atlas={atlas} spec={spec} />, host)
      await flush()
      await wait(320)
    }
    const before = draws().length
    await rerender(bulletinTeam()) // 无 → 有：恰好一帧
    expect(draws().length - before).toBe(1)
    expect(pendingFlag()).toBe(true)
    const afterOn = draws().length
    await rerender(bulletinTeam()) // 同一状态重建（新对象）：签名不变，不重绘
    expect(draws().length).toBe(afterOn)
    await rerender(pendingFree) // 有 → 无：恰好一帧
    expect(draws().length - afterOn).toBe(1)
    expect(pendingFlag()).toBe(false)
  })

  it('公告栏贴纸张边界：恰 1 项待处理时 drawTown 收到的 bulletinBoardPending 为 true；0 项为 false', async () => {
    usePlazaScene()
    stageSize(1280, 720)
    // 恰 1 项：只有一条密钥请求（没有提问与审批）
    const single = { ...quietTeam, work: { approvals: [] }, userQuestions: {}, secretRequests: { 'bot-bob': [{ id: 'sr-1', sessionId: 's-b', name: 'API_KEY' }] } }
    const host = mount({ team: single })
    await floorView(host)
    await wait(320)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(hitOf(host, 'bulletin-board').getAttribute('aria-label')).toBe('公告栏，1 项待处理')
      }),
    )
    expect(pendingFlag()).toBe(true)
    expect(hitOf(host, 'bulletin-board').getAttribute('aria-label')).toBe('公告栏，1 项待处理')
    // 0 项：空白板（与既有空态用例同口径）
    render(<Shell lang="zh" platform="linux" team={pendingFree} online={true} atlas={atlas} spec={spec} />, host)
    await flush()
    await wait(320)
    expect(pendingFlag()).toBe(false)
  })

  it('Bot 私聊仍画小镇全景：公告栏热区照常存在；进入真实房间不生成', async () => {
    usePlazaScene()
    stageSize(1280, 720)
    const host = mount({ team: bulletinTeam() })
    await floorView(host)
    ;(host.querySelector('[data-testid="open-search"]') as HTMLButtonElement).click()
    await flush()
    const input = host.querySelector('[data-testid="search-input"]') as HTMLInputElement
    input.value = 'bob'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await flush()
    ;(host.querySelector('[data-testid="search-hit"]') as HTMLButtonElement).click()
    await flush()
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(level(host)).toBe('room')
        expect(crumbRoom(host)).toContain('Bob')
        expect(host.querySelector('[data-testid="town-canvas"], [data-testid="floor-canvas"]')).not.toBeNull() // 画面仍是小镇全景
        expect(keys(host)).toEqual(['room:room-1', 'project-board:project-board', 'bulletin-board:bulletin-board', 'mailbox:mailbox', 'calendar-board:calendar-board'])
      }),
    )
    expect(level(host)).toBe('room')
    expect(crumbRoom(host)).toContain('Bob')
    expect(host.querySelector('[data-testid="town-canvas"], [data-testid="floor-canvas"]')).not.toBeNull() // 画面仍是小镇全景
    // 【适配理由：pixel-town-calendar 起广场顶行最右一格多一个日历牌热区，按空间顺序排在公告栏之后】
    // 【适配理由：pixel-town-development 起广场顶行最左一格多一个社区告示牌热区，按空间顺序排在公告栏之前】
    // 【适配理由：pixel-town-daily-news 起广场顶行倒数第二格多一个信箱热区，按空间顺序排在公告栏与日历牌之间；原断言意图不变】
    expect(keys(host)).toEqual(['room:room-1', 'project-board:project-board', 'bulletin-board:bulletin-board', 'mailbox:mailbox', 'calendar-board:calendar-board'])
    hitOf(host, 'bulletin-board').click()
    await flush()
    expect(host.querySelector('[data-testid="bulletin-panel"]')).not.toBeNull()
    hitOf(host, 'room', 'room-1').click()
    await flush()
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(keys(host).some((key) => key.startsWith('bulletin-board:'))).toBe(false)
      }),
    )
    expect(keys(host).some((key) => key.startsWith('bulletin-board:'))).toBe(false)
  })

  // ── 小镇日历（pixel-town-calendar）：只读查看 schedules、月 / 日视图、点日程跳设置目标行 ──
  const CAL_NOW = Date.parse('2026-11-15T12:00:00.000Z') // 月中正午：任何时区下本地日期都还在 11 月，有效任务也都落在默认显示的月份
  const CAL_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  const CAL_SENTINEL = 'SENTINEL-CALENDAR-PROMPT-7f3a'
  const schedule = (id: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    id,
    title: `任务 ${id}`,
    prompt: CAL_SENTINEL,
    kind: 'daily',
    time: '09:00:00',
    timeZone: null,
    weekdays: [],
    expression: null,
    everySeconds: null,
    status: 'active',
    state: 'scheduled',
    sessionId: 'sess-x',
    botId: null,
    roomId: null,
    scheduledAt: '2026-11-15T12:00:00.000Z',
    ...extra
  })
  /** 与 B1 一致性用例共用的夹具：Bot 任务、群任务、同时带 botId 与 roomId 的任务、暂停、归属不在团队、已结束、日期无效。 */
  const CAL_TASKS = [
    schedule('s-bot', { title: '晨报', botId: 'bot-alice', scheduledAt: '2026-11-10T12:00:00.000Z' }),
    schedule('s-both', { title: '群里的 Bot 任务', botId: 'bot-bob', roomId: 'room-2', scheduledAt: '2026-11-20T12:00:00.000Z' }),
    schedule('s-room', { title: '群任务', roomId: 'room-2', scheduledAt: '2026-11-20T12:00:00.000Z' }),
    schedule('s-ghost', { title: '归属不在团队', botId: 'bot-ghost', scheduledAt: '2026-11-20T12:00:00.000Z' }),
    schedule('s-paused', { title: '暂停的', status: 'paused', state: 'paused', scheduledAt: '2026-11-25T12:00:00.000Z' }),
    schedule('s-ended', { title: '已结束', status: 'ended', state: 'finished', scheduledAt: '2026-11-12T12:00:00.000Z' }),
    schedule('s-invalid', { title: '日期无效', scheduledAt: 'not-a-date' })
  ]
  /** 按夹具手算的「日历可见」集合：status 为 active / paused 且 scheduledAt 可解析（不借实现算出来）。 */
  const CAL_VISIBLE = ['s-bot', 's-both', 's-room', 's-ghost', 's-paused']
  const SCHEDULES_OK = { available: true, canPause: true, tasks: CAL_TASKS }
  const CAL_OK = async (): Promise<PixelCallResult> => ({ ok: true, value: SCHEDULES_OK })
  /** 给 window.dshPixel 换上只记录端点的 call 替身（afterEach 统一清掉）。 */
  function stubPixelCall(impl: (endpoint: string) => Promise<PixelCallResult>): Mock<(endpoint: string) => Promise<PixelCallResult>> {
    const call = vi.fn<(endpoint: string) => Promise<PixelCallResult>>((endpoint) => impl(endpoint))
    ;(window as unknown as { dshPixel?: unknown }).dshPixel = { call }
    return call
  }
  const openCalendar = async (host: HTMLElement): Promise<void> => {
    hitOf(host, 'calendar-board').click()
    await flush()
  }
  const calDay = (id: string): string => localDateKey(epochOf(CAL_TASKS.find((task) => task.id === id)!.scheduledAt as string)!, CAL_ZONE)
  const clickDay = async (host: HTMLElement, dateKey: string): Promise<void> => {
    host.querySelector<HTMLButtonElement>(`[data-testid="calendar-day"][data-date="${dateKey}"]`)!.click()
    await flush()
  }
  const listIds = (host: HTMLElement): string[] => [...host.querySelectorAll<HTMLButtonElement>('[data-testid="calendar-schedule"]')].map((el) => el.dataset.scheduleId ?? '')
  const markedDates = (host: HTMLElement): string[] =>
    [...host.querySelectorAll<HTMLElement>('[data-testid="calendar-day"][data-has-schedules="true"]')].map((el) => el.dataset.date ?? '').sort()
  const monthAfter = (year: number, month: number, delta: number): { year: number; month: number } => {
    const first = new Date(Date.UTC(year, month - 1 + delta, 1))
    return { year: first.getUTCFullYear(), month: first.getUTCMonth() + 1 }
  }
  const zh = SHELL_STRINGS.zh

  it('日历热区：原生可聚焦按钮、可读名称经 I18n；点击打开日历浮层并只调用一次 schedules {}（入口不门控、不改导航）；Escape 关闭并把焦点还给热区', async () => {
    usePlazaScene()
    stageSize(1280, 720)
    const call = stubPixelCall(CAL_OK)
    const host = mount({ team: { ...quietTeam, capabilities: { schedules: false } }, now: () => CAL_NOW })
    await floorView(host)
    const hit = hitOf(host, 'calendar-board')
    expect(hit.tagName).toBe('BUTTON')
    expect(hit.getAttribute('aria-label')).toBe('日历牌')
    expect(hit.getAttribute('type')).toBe('button')
    const frame = box(hit)
    expect(frame.width).toBe(frame.height) // 单格：正方形
    hit.focus()
    hit.click()
    await flush()
    const panel = host.querySelector('[data-testid="calendar-panel"]')
    expect(panel?.getAttribute('role')).toBe('dialog')
    expect(panel?.getAttribute('aria-label')).toBe('日历')
    expect(call).toHaveBeenCalledTimes(1)
    expect(call.mock.calls[0]).toEqual(['schedules', {}])
    expect(level(host)).toBe('overview')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flush()
    expect(host.querySelector('[data-testid="calendar-panel"]')).toBeNull()
    expect(document.activeElement).toBe(hit)
  })

  it('日历视图：默认显示并选中本地今天；有日程的日子带可见标记与含日程数的可读名称；选日列出当天日程（本地时刻、标题、所属、状态、规则与下次运行文案）；按村民或建筑过滤同时作用于月标记与日列表；切月选中目标月 1 日', async () => {
    usePlazaScene()
    stageSize(1280, 720)
    stubPixelCall(CAL_OK)
    const host = mount({ team: quietTeam, now: () => CAL_NOW })
    await floorView(host)
    await openCalendar(host)
    expect(host.querySelector('[data-testid="calendar-loading"]')).toBeNull()
    const todayKey = localDateKey(CAL_NOW, CAL_ZONE)
    const [year, month] = todayKey.split('-').map(Number) as [number, number]
    expect(host.querySelector('[data-testid="calendar-month-label"]')?.textContent).toBe(zh.calendarMonthLabel(year, month))
    expect(host.querySelector('[data-testid="calendar-day"][aria-pressed="true"]')?.getAttribute('data-date')).toBe(todayKey)
    expect(host.querySelector('[data-testid="calendar-day-heading"]')?.textContent).toBe(zh.calendarDateLabel(month, Number(todayKey.slice(8))))
    // 星期栏周一起始；日期按钮数 = 月网格的月内天数
    expect([...host.querySelectorAll('.pixel-calendar__weekday')].map((el) => el.textContent)).toEqual([...zh.calendarWeekdays])
    expect(host.querySelectorAll('[data-testid="calendar-day"]')).toHaveLength(calendarMonthGrid(year, month).filter((cell) => cell !== null).length)
    // 月标记（独立算出的期望）：有日程的日子、每格的日程数与可读名称
    const counts = monthDayCounts(CAL_TASKS as never, year, month, CAL_ZONE)
    expect(markedDates(host)).toEqual(Object.keys(counts).sort())
    for (const el of host.querySelectorAll<HTMLElement>('[data-testid="calendar-day"][data-has-schedules="true"]')) {
      const count = counts[el.dataset.date!]!
      expect(el.dataset.count, el.dataset.date).toBe(String(count))
      expect(el.getAttribute('aria-label'), el.dataset.date).toBe(zh.calendarDayAria(zh.calendarDateLabel(month, Number(el.dataset.date!.slice(8))), count))
      expect(el.querySelector('.pixel-calendar__mark'), el.dataset.date).not.toBeNull()
    }
    // 选日：小甲的晨报
    await clickDay(host, calDay('s-bot'))
    expect(listIds(host)).toEqual(['s-bot'])
    const row = host.querySelector<HTMLButtonElement>('[data-testid="calendar-schedule"][data-schedule-id="s-bot"]')!
    const at = Date.parse('2026-11-10T12:00:00.000Z')
    expect(row.querySelector('.pixel-calendar__time')?.textContent).toBe(localClock(at, CAL_ZONE))
    expect(row.querySelector('.pixel-calendar__title')?.textContent).toBe('晨报')
    expect(row.querySelector('.pixel-calendar__owner')?.textContent).toBe('Alice')
    expect(row.querySelector('.pixel-calendar__status')?.textContent).toBe('启用')
    expect(row.dataset.status).toBe('active')
    expect(row.dataset.ownerId).toBe('bot-alice')
    expect(row.dataset.scheduleKind).toBe('daily')
    expect(row.querySelector('[data-testid="calendar-schedule-rule"]')?.textContent).toBe('每天 09:00')
    expect(row.querySelector('[data-testid="calendar-schedule-next"]')?.textContent).toMatch(/^下次：/)
    expect(row.getAttribute('aria-label')).toBe(zh.calendarScheduleAria('晨报', localClock(at, CAL_ZONE), 'Alice', '启用'))
    // 同一天三条：同一时刻按 id 码点升序（s-both、s-ghost、s-room）；Bot 带 roomId 的注明群聊；纯群任务显示群名；归属不在团队显示未归属
    await clickDay(host, calDay('s-room'))
    expect(listIds(host)).toEqual(['s-both', 's-ghost', 's-room'])
    expect([...host.querySelectorAll('.pixel-calendar__owner')].map((el) => el.textContent)).toEqual(['Bob（群聊：客服组）', '未归属', '客服组'])
    // 暂停的任务：状态文字与下次运行文案都是「已暂停」
    await clickDay(host, calDay('s-paused'))
    expect(listIds(host)).toEqual(['s-paused'])
    expect(host.querySelector('[data-schedule-id="s-paused"] .pixel-calendar__status')?.textContent).toBe('已暂停')
    expect(host.querySelector('[data-schedule-id="s-paused"] [data-testid="calendar-schedule-next"]')?.textContent).toBe('已暂停')
    // 过滤：按村民、按建筑同时作用于月标记与日列表
    const filter = host.querySelector<HTMLSelectElement>('[data-testid="calendar-owner-filter"]')!
    expect([...filter.options].map((option) => option.value)).toEqual(['', 'bot-alice', 'bot-bob', 'room-1', 'room-2'])
    for (const [ownerId, expectedMarked, expectedDay] of [
      ['bot-alice', [calDay('s-bot')], calDay('s-bot')],
      ['room-2', [calDay('s-room')], calDay('s-room')],
      ['bot-bob', [calDay('s-room')], calDay('s-room')]
    ] as const) {
      filter.value = ownerId
      filter.dispatchEvent(new Event('change', { bubbles: true }))
      await flush()
      expect(markedDates(host), ownerId).toEqual(expectedMarked)
      await clickDay(host, expectedDay)
      expect(listIds(host), ownerId).toEqual(ownerId === 'room-2' ? ['s-room'] : ownerId === 'bot-bob' ? ['s-both'] : ['s-bot'])
    }
    // 切月：下个月选中 1 日、没有日程（任务都在本月）；上个月回到本月、再上一次到上个月
    host.querySelector<HTMLButtonElement>('[data-testid="calendar-next-month"]')!.click()
    await flush()
    const next = monthAfter(year, month, 1)
    expect(host.querySelector('[data-testid="calendar-month-label"]')?.textContent).toBe(zh.calendarMonthLabel(next.year, next.month))
    expect(host.querySelector('[data-testid="calendar-day"][aria-pressed="true"]')?.getAttribute('data-date')).toBe(`${next.year}-${String(next.month).padStart(2, '0')}-01`)
    expect(markedDates(host)).toEqual([])
    expect(host.querySelector('[data-testid="calendar-day-empty"]')?.textContent).toBe(zh.calendarEmptyDay)
    const prev = (): void => host.querySelector<HTMLButtonElement>('[data-testid="calendar-prev-month"]')!.click()
    prev()
    await flush()
    expect(host.querySelector('[data-testid="calendar-month-label"]')?.textContent).toBe(zh.calendarMonthLabel(year, month))
    prev()
    await flush()
    const last = monthAfter(year, month, -1)
    expect(host.querySelector('[data-testid="calendar-month-label"]')?.textContent).toBe(zh.calendarMonthLabel(last.year, last.month))
    expect(host.querySelector('[data-testid="calendar-prev-month"]')?.getAttribute('aria-label')).toBe('上个月')
    expect(host.querySelector('[data-testid="calendar-next-month"]')?.getAttribute('aria-label')).toBe('下个月')
    // 日历自身不调用任何写端点
    expect([...host.querySelectorAll('button, select, input, textarea')].some((el) => el.matches('input, textarea'))).toBe(false)
  })

  it('点日程：关掉日历、打开设置面板的「集成与用量 → 定时日程」并给目标行 data-target、加载后聚焦；其它入口打开设置不携带残留目标；目标行缺失时设置面板照常打开', async () => {
    usePlazaScene()
    stageSize(1280, 720)
    stubPixelCall(CAL_OK)
    const host = mount({ team: quietTeam, now: () => CAL_NOW })
    await floorView(host)
    await openCalendar(host)
    await clickDay(host, calDay('s-bot'))
    host.querySelector<HTMLButtonElement>('[data-testid="calendar-schedule"][data-schedule-id="s-bot"]')!.click()
    await flush()
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        const target = host.querySelector<HTMLLIElement>('[data-testid="schedule-row-s-bot"]')!
        expect(host.querySelector('[data-testid="settings-panel"]')).not.toBeNull()
        expect(host.querySelector('[data-testid="settings-tab-integrations"]')?.getAttribute('aria-selected')).toBe('true')
        expect(host.querySelector('[data-testid="settings-schedules-section"]')).not.toBeNull()
        expect(target.getAttribute('data-target')).toBe('true')
        expect(target.className).toContain('pixel-manage-panel__item--target')
        expect(target.tabIndex).toBe(-1)
      }),
    )
    expect(host.querySelector('[data-testid="calendar-panel"]')).toBeNull()
    expect(host.querySelector('[data-testid="settings-panel"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="settings-tab-integrations"]')?.getAttribute('aria-selected')).toBe('true')
    expect(host.querySelector('[data-testid="settings-schedules-section"]')).not.toBeNull()
    const target = host.querySelector<HTMLLIElement>('[data-testid="schedule-row-s-bot"]')!
    expect(target.getAttribute('data-target')).toBe('true')
    expect(target.className).toContain('pixel-manage-panel__item--target')
    expect(target.tabIndex).toBe(-1)
    expect(document.activeElement).toBe(target)
    for (const other of host.querySelectorAll<HTMLElement>('[data-testid^="schedule-row-"]')) {
      if (other !== target) expect(other.getAttribute('data-target'), other.dataset.testid).toBeNull()
    }
    // 其它入口（顶栏设置 → 集成页签）：没有残留目标
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flush()
    ;(host.querySelector('[data-testid="open-settings"]') as HTMLButtonElement).click()
    await flush()
    ;(host.querySelector('[data-testid="settings-tab-integrations"]') as HTMLButtonElement).click()
    await flush()
    await wait(40)
    expect(host.querySelectorAll('[data-testid^="schedule-row-"][data-target]')).toHaveLength(0)
    // 目标行缺失：日历与设置拿到的是两份不同的应答，设置面板照常打开、不崩溃、无目标标记
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flush()
    let served = 0
    stubPixelCall(async () => ({ ok: true, value: { available: true, tasks: [schedule(served++ === 0 ? 's-only-calendar' : 's-other', { scheduledAt: '2026-11-10T12:00:00.000Z' })] } }))
    await openCalendar(host)
    await clickDay(host, calDay('s-bot'))
    host.querySelector<HTMLButtonElement>('[data-testid="calendar-schedule"]')!.click()
    await flush()
    await wait(40)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(host.querySelector('[data-testid="schedule-row-s-other"]')).not.toBeNull()
        expect(host.querySelectorAll('[data-target="true"]').length).toBe(0)
      }),
    )
    expect(host.querySelector('[data-testid="schedule-row-s-other"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="schedule-row-s-only-calendar"]')).toBeNull()
    expect(host.querySelectorAll('[data-target="true"]').length).toBe(0)
  })

  it('降级：available 为 false、bot/not-found、其它失败分别显示经 I18n 的提示，不显示日程、不抛错、可关闭；prompt 哨兵不出现在 DOM；除 schedules 外没有任何端点调用', async () => {
    usePlazaScene()
    stageSize(1280, 720)
    const cases: [PixelCallResult, string, string][] = [
      [{ ok: true, value: { available: false, tasks: CAL_TASKS } }, 'calendar-degraded-disabled', '需在 DSH 插件页开启 Automation tasks'],
      [{ ok: false, reason: 'refused', error: 'Target not found', code: 'bot/not-found' }, 'calendar-degraded-unsupported', '此远端不支持'],
      [{ ok: false, reason: 'network', error: 'offline' }, 'calendar-error', '定时日程加载失败']
    ]
    for (const [result, testid, text] of cases) {
      const call = stubPixelCall(async () => result)
      const host = mount({ team: quietTeam, now: () => CAL_NOW })
      await floorView(host)
      await openCalendar(host)
      await wait(20)
      // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
      await waitUntil(() =>
        meets(() => {
          expect(call.mock.calls.map((args) => args[0])).toEqual(['schedules'])
        }),
      )
      expect(host.querySelector(`[data-testid="${testid}"]`)?.textContent, testid).toBe(text)
      expect(host.querySelectorAll('[data-testid="calendar-day"], [data-testid="calendar-schedule"]')).toHaveLength(0)
      expect(host.innerHTML.includes(CAL_SENTINEL)).toBe(false)
      expect(call.mock.calls.map((args) => args[0])).toEqual(['schedules'])
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      await flush()
      expect(host.querySelector('[data-testid="calendar-panel"]')).toBeNull()
      render(null, host)
      hosts.splice(hosts.indexOf(host), 1)
    }
    // dshPixel 缺失（调用入口不存在）：显示加载失败，不抛错
    delete (window as { dshPixel?: unknown }).dshPixel
    const bare = mount({ team: quietTeam, now: () => CAL_NOW })
    await floorView(bare)
    await openCalendar(bare)
    await wait(20)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(bare.querySelector('[data-testid="calendar-error"]')?.textContent).toBe('定时日程加载失败')
      }),
    )
    expect(bare.querySelector('[data-testid="calendar-error"]')?.textContent).toBe('定时日程加载失败')
  })

  it('只读宿主：日历照常查看与点日程跳转，设置面板既有写控件禁用，全程无写端点调用', async () => {
    usePlazaScene()
    stageSize(1280, 720)
    const call = stubPixelCall(CAL_OK)
    const host = mount({ team: { ...quietTeam, readOnly: true }, now: () => CAL_NOW })
    await floorView(host)
    await openCalendar(host)
    await clickDay(host, calDay('s-bot'))
    const row = host.querySelector<HTMLButtonElement>('[data-testid="calendar-schedule"]')!
    expect(row.disabled).toBe(false)
    row.click()
    await flush()
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(host.querySelector('[data-testid="schedule-row-s-bot"][data-target="true"]')).not.toBeNull()
        expect(host.querySelector('[data-testid="settings-readonly-banner"]')).not.toBeNull()
      }),
    )
    expect(host.querySelector('[data-testid="schedule-row-s-bot"][data-target="true"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="settings-readonly-banner"]')).not.toBeNull()
    for (const testid of ['schedule-pause-s-bot', 'schedule-delete-s-bot']) expect(host.querySelector<HTMLButtonElement>(`[data-testid="${testid}"]`)?.disabled, testid).toBe(true)
    // 设置的集成页签自己会读 usage（只读）：这里断言的是没有任何写端点调用
    expect(call.mock.calls.map((args) => args[0]).filter((endpoint) => endpoint !== 'schedules' && endpoint !== 'usage')).toEqual([])
  })

  it('日历与定时任务面板一致：同一份 schedules 应答（注入 now、本地时区）下，日历可见任务 id 集合 = 设置面板 schedule-row-* 中 active/paused 且 scheduledAt 有效的行；标题一致且每条落在其 scheduledAt 的本地日期；ended/finished 与无效排期只在设置面板可见（有意差异）', async () => {
    usePlazaScene()
    stageSize(1280, 720)
    stubPixelCall(CAL_OK)
    const host = mount({ team: quietTeam, now: () => CAL_NOW })
    await floorView(host)
    // 日历侧：逐个点开有日程的日子，收集每条日程的标题与所在日期（全部有效任务都在默认显示的月份，不漏跨月）
    await openCalendar(host)
    const seen = new Map<string, { title: string; date: string }>()
    for (const date of markedDates(host)) {
      await clickDay(host, date)
      for (const row of host.querySelectorAll<HTMLButtonElement>('[data-testid="calendar-schedule"]')) {
        seen.set(row.dataset.scheduleId ?? '', { title: row.querySelector('.pixel-calendar__title')?.textContent ?? '', date })
      }
    }
    // 设置面板侧：全部行（含已结束与日期无效的）
    ;(host.querySelector('[data-testid="open-settings"]') as HTMLButtonElement).click()
    await flush()
    ;(host.querySelector('[data-testid="settings-tab-integrations"]') as HTMLButtonElement).click()
    await flush()
    await wait(40)
    const settings = new Map<string, string>()
    for (const row of host.querySelectorAll<HTMLElement>('[data-testid^="schedule-row-"]')) {
      settings.set(row.dataset.testid!.slice('schedule-row-'.length), row.querySelector('.pixel-manage-panel__item-name')?.textContent ?? '')
    }
    expect([...settings.keys()].sort()).toEqual([...CAL_VISIBLE, 's-ended', 's-invalid'].sort())
    expect([...seen.keys()].sort()).toEqual([...CAL_VISIBLE].sort())
    expect(seen.has('s-ended')).toBe(false) // 有意差异：已结束的只在设置面板可见
    expect(seen.has('s-invalid')).toBe(false) // 有意差异：排期无效的只在设置面板可见
    for (const id of CAL_VISIBLE) {
      expect(seen.get(id)?.title, id).toBe(settings.get(id))
      expect(seen.get(id)?.date, id).toBe(calDay(id))
    }
    // 无效排期不会偷偷落到别的月份：无法解析的日期若被当成 0，会落到 1970-01-01（负时区下是 1969-12-31）。
    // 把时钟拨到 1970 年 1 月再开日历：那个月与其前一月都不该有任何日程标记。
    render(null, host)
    const early = mount({ team: quietTeam, now: () => Date.UTC(1970, 0, 4) })
    await floorView(early)
    await openCalendar(early)
    expect(early.querySelector('[data-testid="calendar-month-label"]')?.textContent).toBe(zh.calendarMonthLabel(1970, 1))
    expect(markedDates(early)).toEqual([])
    early.querySelector<HTMLButtonElement>('[data-testid="calendar-prev-month"]')!.click()
    await flush()
    expect(early.querySelector('[data-testid="calendar-month-label"]')?.textContent).toBe(zh.calendarMonthLabel(1969, 12))
    expect(markedDates(early)).toEqual([])
  })

  it('English：日历热区、标题、关闭、切月、月份、星期、日期、筛选、状态、空态与日程可读名称没有未本地化中文（日程标题与村民名是数据不翻译）', async () => {
    usePlazaScene()
    stageSize(1280, 720)
    stubPixelCall(CAL_OK)
    const host = mount({
      team: {
        ...quietTeam,
        rooms: [
          { id: 'room-1', name: 'Platform', members: ['bot-alice'], admin: 'bot-alice', mode: 'admin', sectionId: 'sec-a' },
          { id: 'room-2', name: 'Support', members: ['bot-bob'], admin: 'bot-bob', mode: 'admin', sectionId: 'sec-b' }
        ]
      },
      lang: 'en',
      now: () => CAL_NOW
    })
    await floorView(host)
    const en = SHELL_STRINGS.en
    const hit = hitOf(host, 'calendar-board')
    expect(hit.getAttribute('aria-label')).toBe('Calendar board')
    hit.click()
    await flush()
    const panel = host.querySelector('[data-testid="calendar-panel"]')!
    expect(panel.getAttribute('aria-label')).toBe('Calendar')
    expect(host.querySelector('[data-testid="calendar-close"]')?.getAttribute('aria-label')).toBe('Close')
    expect(host.querySelector('[data-testid="calendar-prev-month"]')?.getAttribute('aria-label')).toBe('Previous month')
    expect(host.querySelector('[data-testid="calendar-next-month"]')?.getAttribute('aria-label')).toBe('Next month')
    const todayKey = localDateKey(CAL_NOW, CAL_ZONE)
    const [year, month] = todayKey.split('-').map(Number) as [number, number]
    expect(host.querySelector('[data-testid="calendar-month-label"]')?.textContent).toBe(en.calendarMonthLabel(year, month))
    expect([...host.querySelectorAll('.pixel-calendar__weekday')].map((el) => el.textContent)).toEqual([...en.calendarWeekdays])
    // 没有日程的日子：可读名称写明 no schedules；选中的今天没有日程 → 空态文案
    for (const el of host.querySelectorAll<HTMLElement>('[data-testid="calendar-day"][data-has-schedules="false"]')) {
      expect(el.getAttribute('aria-label'), el.dataset.date).toBe(en.calendarDayAria(en.calendarDateLabel(month, Number(el.dataset.date!.slice(8))), 0))
    }
    expect(host.querySelector('[data-testid="calendar-day-empty"]')?.textContent).toBe('No schedules on this day')
    await clickDay(host, calDay('s-room'))
    const rows = host.querySelectorAll<HTMLButtonElement>('[data-testid="calendar-schedule"]')
    expect([...rows].map((row) => row.querySelector('.pixel-calendar__status')?.textContent)).toEqual(['Active', 'Active', 'Active'])
    expect([...rows].map((row) => row.querySelector('.pixel-calendar__owner')?.textContent)).toEqual(['Bob (room: Support)', 'Unassigned', 'Support'])
    expect(rows[0]?.querySelector('[data-testid="calendar-schedule-rule"]')?.textContent).toBe('Every day at 09:00')
    expect(rows[0]?.querySelector('[data-testid="calendar-schedule-next"]')?.textContent).toMatch(/^Next: /)
    expect(rows[0]?.getAttribute('aria-label')).toBe(
      en.calendarScheduleAria('群里的 Bot 任务', localClock(Date.parse('2026-11-20T12:00:00.000Z'), CAL_ZONE), 'Bob (room: Support)', 'Active')
    )
    // 界面文案里没有中文：剔除数据里的日程标题与村民名后再查（文本与全部可读名称）
    const dataNames = CAL_TASKS.map((task) => task.title as string)
    const visibleTexts = [panel.textContent ?? '', ...[...panel.querySelectorAll('[aria-label]')].map((el) => el.getAttribute('aria-label') ?? '')]
    for (let text of visibleTexts) {
      for (const name of dataNames) text = text.split(name).join('')
      expect(/[\u4e00-\u9fff]+/.exec(text)?.[0] ?? null, '日历里有未本地化中文').toBeNull()
    }
  })

  // ── 实现评审返工（calendar-local-timezone-tests，评审阻塞 B1）：组件层的本地时区取值要有能失败的测试 ──
  // 纯函数层的跨时区用例锁不住 CalendarPanel：它的时区来自 Intl.DateTimeFormat().resolvedOptions().timeZone，
  // 只要这里被换成写死的 UTC（或别的时区），「今天」、月份标记与按天分组就整体偏移；而既有用例的当前时刻都是正午、
  // 日程都排在前后 90 分钟内，任何时区下都是同一天，照样全绿。这里把进程时区固定为 Asia/Shanghai，
  // 取一个本地已过午夜、UTC 还没过的时刻，让两种算法给出不同结果。
  describe('日历本地时区（Asia/Shanghai）', () => {
    /** 渲染层 tsconfig 不带 node 类型：经自述类型读写测试进程的环境变量（vitest 把环境交给每个测试进程）。 */
    const procEnv = (globalThis as unknown as { process: { env: Record<string, string | undefined> } }).process.env
    let priorTz: string | undefined
    beforeAll(() => {
      priorTz = procEnv['TZ']
      procEnv['TZ'] = 'Asia/Shanghai'
    })
    afterAll(() => {
      if (priorTz === undefined) delete procEnv['TZ']
      else procEnv['TZ'] = priorTz
    })

    it('日历本地时区：今天、月份标记与按天分组按本地时区计算（Asia/Shanghai 的 01:30 已是次日：默认选中次日，00:30 的日程落在次日格、23:30 的落在当日格）', async () => {
      usePlazaScene()
      stageSize(1280, 720)
      // 时区确实被固定住了：这条设置在测试进程里没生效时，后面的断言说明不了任何问题
      expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe('Asia/Shanghai')
      const now = Date.parse('2026-11-15T17:30:00.000Z') // 上海 2026-11-16 01:30；UTC 还是 11-15 17:30
      // 两条日程分跨本地午夜：A 的 UTC 时刻 11-15 16:30 = 上海 11-16 00:30；B 的 UTC 时刻 11-15 15:30 = 上海 11-15 23:30
      const schedules = async (): Promise<PixelCallResult> => ({
        ok: true,
        value: {
          available: true,
          canPause: true,
          tasks: [
            schedule('tz-a', { title: '次日凌晨的 A', scheduledAt: '2026-11-15T16:30:00.000Z' }),
            schedule('tz-b', { title: '当天午夜的 B', scheduledAt: '2026-11-15T15:30:00.000Z' })
          ]
        }
      })
      stubPixelCall(schedules)
      const host = mount({ team: quietTeam, now: () => now })
      await floorView(host)
      await openCalendar(host)
      expect(host.querySelector('[data-testid="calendar-loading"]')).toBeNull()
      const day = (dateKey: string): HTMLButtonElement | null => host.querySelector<HTMLButtonElement>(`[data-testid="calendar-day"][data-date="${dateKey}"]`)
      const pressedDate = (): string | null | undefined => host.querySelector('[data-testid="calendar-day"][aria-pressed="true"]')?.getAttribute('data-date')
      // 今天：上海 01:30 已是 11-16（按 UTC 算会停在 11-15）
      expect(host.querySelector('[data-testid="calendar-month-label"]')?.textContent).toBe(zh.calendarMonthLabel(2026, 11))
      expect(host.querySelectorAll('[data-testid="calendar-day"][aria-pressed="true"]')).toHaveLength(1)
      expect(pressedDate()).toBe('2026-11-16')
      // 当天列表：只有 A，时刻是本地 00:30（按 UTC 分组会把 A 归到 11-15、今天列表变空；时刻按 UTC 会显示 16:30）
      expect(listIds(host)).toEqual(['tz-a'])
      expect(host.querySelector('[data-testid="calendar-schedule"][data-schedule-id="tz-a"] .pixel-calendar__time')?.textContent).toBe('00:30')
      // 月份标记：11-15 与 11-16 两格各 1 条（按 UTC 算两条都挤进 11-15）
      expect(day('2026-11-15')?.getAttribute('data-count')).toBe('1')
      expect(day('2026-11-16')?.getAttribute('data-count')).toBe('1')
      expect(markedDates(host)).toEqual(['2026-11-15', '2026-11-16'])
      // 点 11-15：只有 B，时刻 23:30
      await clickDay(host, '2026-11-15')
      expect(pressedDate()).toBe('2026-11-15')
      expect(listIds(host)).toEqual(['tz-b'])
      expect(host.querySelector('[data-testid="calendar-schedule"][data-schedule-id="tz-b"] .pixel-calendar__time')?.textContent).toBe('23:30')
    })
  })
})

// 音效引擎接线（electron-office-sound-engine，规格 pixel-office-sound-engine）：脚步、进入房间、界面点击 / 悬停、发送失败与本机偏好同步
describe('Shell > 音效引擎接线（electron-office-sound-engine）', () => {
  type Pos = { floorId: string; cell: { x: number; y: number } | null }
  const quietTeam = { ...team, prefs: { motion: 'quiet' } }
  const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
  /** 假宿主实际收到的音序换算成事件名（播放器传的就是 SOUND_PATTERNS 里的同一份音序）。 */
  const events = (): string[] => soundLog.notes.map((notes) => (Object.entries(SOUND_PATTERNS).find(([, pattern]) => pattern === notes) ?? ['?'])[0])
  const level = (host: HTMLElement): string | null => host.querySelector('main')?.getAttribute('data-level') ?? null
  const crumbRoom = (host: HTMLElement): string | null | undefined => host.querySelector('[data-testid="crumb-room"]')?.textContent
  const byId = (host: HTMLElement, testid: string): HTMLElement => {
    const el = host.querySelector(`[data-testid="${testid}"]`)
    if (el === null) throw new Error(`missing ${testid}`)
    return el as HTMLElement
  }
  /** 场景替身：小人位置取自 where（键 bot:<id> / agent:<id>），不走动、不推进场景 tick。 */
  function useStepScene(where: Record<string, Pos>): { bump: () => Promise<void> } {
    let seq = 0
    sceneStub.impl = (_previous, tick) =>
      ({
        ...scene,
        tick,
        // 布局带一间房（平台组 room-1）：点房间格进入的是真正的建筑内部（脚步只看当前楼层）
        layouts: new Map([['sec-a', { floorId: 'sec-a', width: 16, height: 9, rooms: [{ roomId: 'room-1', x: 1, y: 0, width: 7, height: 8, interior: { x: 2, y: 1, width: 5, height: 6 }, door: { x: 4, y: 7 }, seats: [] }] }]]),
        bots: Object.entries(where)
          .filter(([key]) => key.startsWith('bot:'))
          .map(([key, pos]) => ({
            botId: key.slice(4),
            floorId: pos.floorId,
            cell: pos.cell,
            facing: 'down',
            status: 'idle',
            moving: false,
            speaking: false,
            targetCell: null,
            waitTicks: 0,
            doneSeen: new Map<string, number>(),
            homeRoomId: null,
            currentRoomId: null,
            memberRoomIds: []
          })),
        agents: Object.entries(where)
          .filter(([key]) => key.startsWith('agent:'))
          .map(([key, pos]) => ({ agentId: key.slice(6), floorId: pos.floorId, cell: pos.cell, facing: 'down', status: 'idle', moving: false, speaking: false, targetCell: null, waitTicks: 0 }))
      }) as unknown as Scene
    return {
      // 场景只在输入变化时重建：换一份 team 快照触发一次重建（等价于数据更新或场景 tick 推进后来了一份新场景）
      bump: async () => {
        seq += 1
        render(<Shell lang="zh" platform="linux" team={{ ...quietTeam, revision: team.revision + seq }} online={true} atlas={atlas} spec={spec} />, hosts[0] as HTMLElement)
        await flush()
      }
    }
  }

  it('脚步：同拍双人位移只播一次 step，间隔不足 120 毫秒的再位移不播、间隔够后恢复；首次快照、空位都不响；小镇全景里全镇可见（别的街区、跨街区出发的首拍都算一步），建筑内部只看当前楼层', async () => {
    const where: Record<string, Pos> = {
      'bot:bot-alice': { floorId: 'sec-a', cell: { x: 3, y: 2 } },
      'bot:bot-bob': { floorId: 'sec-a', cell: { x: 8, y: 2 } },
      'bot:bot-carol': { floorId: 'sec-b', cell: { x: 2, y: 2 } }
    }
    const { bump } = useStepScene(where)
    const host = mount({ team: quietTeam })
    await flush()
    soundLog.notes.length = 0
    // 首次快照只记基线
    where['bot:bot-alice'] = { floorId: 'sec-a', cell: { x: 4, y: 2 } }
    await bump()
    expect(events()).toEqual(['step']) // 小镇全景：全镇可见，走一格就是一步
    await wait(200) // 两次脚步最小间隔 120 毫秒：等间隔够后再走
    soundLog.notes.length = 0
    // 同一拍两个人各走一格：合并为一次脚步
    where['bot:bot-alice'] = { floorId: 'sec-a', cell: { x: 5, y: 2 } }
    where['bot:bot-bob'] = { floorId: 'sec-a', cell: { x: 9, y: 2 } }
    await bump()
    expect(events()).toEqual(['step'])
    // 紧接着再走一步（间隔不足 120 毫秒）：不播，也不刷新间隔基线
    where['bot:bot-alice'] = { floorId: 'sec-a', cell: { x: 6, y: 2 } }
    await bump()
    expect(events()).toEqual(['step'])
    // 距上一次脚步已超过 120 毫秒：恢复；别的街区的小人走动也算一步
    await wait(200)
    where['bot:bot-carol'] = { floorId: 'sec-b', cell: { x: 3, y: 2 } }
    await bump()
    expect(events()).toEqual(['step', 'step'])
    // 跨街区出发的首拍：位置只挪一格、floorId 已指向目标街区，仍是一步
    await wait(200)
    where['bot:bot-alice'] = { floorId: 'sec-b', cell: { x: 7, y: 2 } }
    await bump()
    expect(events()).toEqual(['step', 'step', 'step'])
    // 走进空位、从空位出现都不算一步
    where['bot:bot-bob'] = { floorId: 'sec-a', cell: null }
    await bump()
    where['bot:bot-bob'] = { floorId: 'sec-a', cell: { x: 1, y: 1 } }
    await bump()
    expect(events()).toEqual(['step', 'step', 'step'])
    // 建筑内部只看当前楼层：进了研发街区的平台组后，运营街区（sec-b）的小人走动不响
    byId(host, 'room-cell').click()
    await flush()
    expect(level(host)).toBe('room')
    soundLog.notes.length = 0
    await wait(200)
    where['bot:bot-carol'] = { floorId: 'sec-b', cell: { x: 4, y: 2 } }
    await bump()
    expect(events()).toEqual([])
  })

  it('进入房间：切到新的房间级目标播 enter、随后冒泡播 click；返回小镇全景与在同一目标里重复进入都不响 enter', async () => {
    const host = mount({ team: quietTeam })
    await flush()
    soundLog.notes.length = 0
    byId(host, 'room-cell').click()
    await flush()
    expect(level(host)).toBe('room')
    expect(events()).toEqual(['enter', 'click'])
    // 在同一目标里重复进入（搜索命中当前房间再点一次）：不响 enter，只有点击音
    soundLog.notes.length = 0
    byId(host, 'open-search').click()
    await flush()
    expect(events()).toEqual(['click'])
    const input = byId(host, 'search-input') as HTMLInputElement
    input.value = '平台'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await flush()
    soundLog.notes.length = 0
    byId(host, 'search-hit').click()
    await flush()
    expect(crumbRoom(host)).toContain('平台组')
    expect(events()).toEqual(['click'])
    // 换一个房间级目标（成员列表进 Alice 的私聊）：响 enter。成员列表在对话框的「成员」页签里：先切页签，切页签的那次 click 不计入
    ;(host.querySelector('[data-testid="chat-dialog-tab-members"]') as HTMLButtonElement).click()
    await flush()
    soundLog.notes.length = 0
    ;(host.querySelector('.pixel-floor__members button') as HTMLButtonElement).click()
    await flush()
    expect(crumbRoom(host)).toContain('Alice')
    expect(events()).toEqual(['enter', 'click'])
    // 回小镇全景：不响 enter
    soundLog.notes.length = 0
    byId(host, 'crumb-overview').click()
    await flush()
    expect(level(host)).toBe('overview')
    expect(events()).toEqual(['click'])
  })

  it('界面点击与悬停：点交互控件播 click，禁用控件与非交互区不响；指针进入不同控件播 hover，同一控件内移动或再次进入不重播，移到非交互区后才重播', async () => {
    const host = mount({ team: quietTeam })
    await flush()
    const shell = host.querySelector('.pixel-shell') as HTMLElement
    const crumb = byId(host, 'crumb-overview')
    const mute = byId(host, 'sound-mute-btn')
    // 点击：按钮响；根节点与非交互区不响
    soundLog.notes.length = 0
    byId(host, 'open-search').click()
    await flush()
    expect(events()).toEqual(['click'])
    soundLog.notes.length = 0
    shell.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    byId(host, 'overview').dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()
    expect(events()).toEqual([])
    // 禁用控件（原生 disabled 与 aria-disabled）不响；同形的可用控件响
    const disabledBtn = document.createElement('button')
    disabledBtn.disabled = true
    disabledBtn.textContent = 'x'
    const ariaDisabled = document.createElement('div')
    ariaDisabled.setAttribute('role', 'button')
    ariaDisabled.setAttribute('aria-disabled', 'true')
    const roleButton = document.createElement('div')
    roleButton.setAttribute('role', 'button')
    shell.append(disabledBtn, ariaDisabled, roleButton)
    disabledBtn.click()
    ariaDisabled.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()
    expect(events()).toEqual([])
    roleButton.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(events()).toEqual(['click'])
    // 悬停：进入面包屑按钮响一次；它的子树与再次进入不重播
    // 【适配理由】真实的指针移动是 pointerover 之后紧跟同坐标的 pointermove（悬停音只认这种），用例按真实事件序列派发
    let spot = 100
    const hover = (el: Element | null): void => {
      if (el === null) return
      spot += 1
      const init = { clientX: spot, clientY: 10, bubbles: true }
      el.dispatchEvent(new MouseEvent('pointerover', init))
      el.dispatchEvent(new MouseEvent('pointermove', init))
    }
    soundLog.notes.length = 0
    hover(crumb)
    expect(events()).toEqual(['hover'])
    hover(crumb.firstElementChild)
    hover(crumb)
    expect(events()).toEqual(['hover'])
    // 换一个控件响；在它的图标子元素上移动不重播
    hover(mute)
    expect(events()).toEqual(['hover', 'hover'])
    hover(mute.firstElementChild)
    expect(events()).toEqual(['hover', 'hover'])
    // 移到非交互区清空记录：之后回到同一控件才算新的一次进入
    hover(byId(host, 'overview'))
    expect(events()).toEqual(['hover', 'hover'])
    hover(mute)
    expect(events()).toEqual(['hover', 'hover', 'hover'])
  })

  it('悬停音只认真正的移动：版面在静止的指针下方变化时浏览器只补发同坐标的 pointerover（小镇全景首帧后建筑热区出现在指针下、列表重排），不响；真实移动是 pointerover 之后紧跟同坐标的 pointermove，才响', async () => {
    const host = mount({ team: quietTeam })
    await flush()
    const shell = host.querySelector('.pixel-shell') as HTMLElement
    const mute = byId(host, 'sound-mute-btn')
    const search = byId(host, 'open-search')
    const at = (el: HTMLElement, type: string, x: number, y: number): void => {
      el.dispatchEvent(new MouseEvent(type, { clientX: x, clientY: y, bubbles: true }))
    }
    soundLog.notes.length = 0
    // 指针停在画布上，全景首帧后建筑热区出现在它下方：浏览器补发 pointerover（坐标不变、没有 pointermove）——不是悬停
    at(shell, 'pointermove', 500, 279)
    at(mute, 'pointerover', 500, 279)
    expect(events()).toEqual([])
    // 真的移过去：pointerover 之后紧跟同坐标的 pointermove → 响一次
    at(mute, 'pointerover', 20, 20)
    at(mute, 'pointermove', 20, 20)
    expect(events()).toEqual(['hover'])
    // 在同一按钮内再移动、再次进入：不重播
    at(mute.firstElementChild as HTMLElement, 'pointerover', 25, 25)
    at(mute, 'pointermove', 25, 25)
    expect(events()).toEqual(['hover'])
    // 指针又静止，版面变化补发的 pointerover 落到搜索按钮上：不响；真的移过去才响
    at(search, 'pointerover', 25, 25)
    expect(events()).toEqual(['hover'])
    at(search, 'pointerover', 600, 20)
    at(search, 'pointermove', 600, 20)
    expect(events()).toEqual(['hover', 'hover'])
  })

  it('聊天发送失败播 error：ChatPanel 经 onSendFailure 通知外壳；纯文字失败退回输入框且无重试入口，再点发送成功不再响', async () => {
    let fail = true
    const calls: string[] = []
    ;(window as { dshPixel?: unknown }).dshPixel = {
      call: async (endpoint: string) => {
        calls.push(endpoint)
        if (endpoint === 'send') return fail ? { ok: false, reason: 'unavailable', error: 'net' } : { ok: true, value: {} }
        if (endpoint === 'room-chat') return { ok: true, value: { roomId: 'room-1', items: [], cursor: null } }
        return { ok: true, value: {} }
      }
    }
    const host = mount({ team: quietTeam })
    await flush()
    byId(host, 'room-cell').click()
    await flush()
    soundLog.notes.length = 0
    const input = byId(host, 'chat-input') as HTMLInputElement
    input.value = 'hello'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await flush()
    byId(host, 'chat-send-btn').click()
    await flush()
    // 点击音先响（冒泡），发送失败的错误音随后（send 返回失败）
    expect(events()).toEqual(['click', 'error'])
    expect(calls.filter((c) => c === 'send')).toHaveLength(1)
    // 新规格（pixel-office-send-failure）：纯文字失败不留未发送行、不出重试入口，文字退回输入框草稿
    expect(host.querySelector('[data-testid="chat-retry-btn"]')).toBeNull()
    expect(input.value).toBe('hello')
    fail = false
    soundLog.notes.length = 0
    byId(host, 'chat-send-btn').click()
    await flush()
    expect(events()).toEqual(['click'])
    expect(calls.filter((c) => c === 'send')).toHaveLength(2)
    expect(host.querySelector('[data-testid="chat-retry-btn"]')).toBeNull()
    expect(input.value).toBe('')
    delete (window as { dshPixel?: unknown }).dshPixel
  })

  it('音效偏好双向同步：顶栏静音按钮写本机存储；设置页事件与 storage 事件同步按钮与播放器；静音或窗口隐藏时不发声，新挂载按存储值启动', async () => {
    const host = mount({ team: quietTeam })
    await flush()
    const { shellControl } = await import('./PixelShell')
    const push = (seq: number): void => shellControl()?.pushNotice({ seq, time: seq, botId: 'bot-alice', name: 'Alice', kind: 'message', text: `消息 ${seq}` })
    const muteBtn = byId(host, 'sound-mute-btn')
    expect(muteBtn.getAttribute('aria-pressed')).toBe('false')
    // 顶栏静音：写回本机偏好（静音 + 当前音量），当次点击不响，之后的事件都不发声
    soundLog.notes.length = 0
    muteBtn.click()
    await flush()
    expect(muteBtn.getAttribute('aria-pressed')).toBe('true')
    expect(localStorage.getItem('dsh.pixel.sound.muted')).toBe('1')
    expect(localStorage.getItem('dsh.pixel.sound.volume')).toBe('70')
    expect(events()).toEqual([])
    push(1)
    await flush()
    expect(events()).toEqual([])
    // 设置页取消静音、把音量调到 50 并派发 dsh-pixel-sound：按钮同步为未按下，声音恢复
    localStorage.setItem('dsh.pixel.sound.muted', '0')
    localStorage.setItem('dsh.pixel.sound.volume', '50')
    window.dispatchEvent(new Event('dsh-pixel-sound'))
    await flush()
    expect(muteBtn.getAttribute('aria-pressed')).toBe('false')
    push(2)
    await flush()
    expect(events()).toEqual(['notice'])
    // 跨窗口的 storage 事件：音量调到 0 后不发声（宿主一次都不被调用）
    localStorage.setItem('dsh.pixel.sound.volume', '0')
    window.dispatchEvent(new Event('storage'))
    await flush()
    push(3)
    await flush()
    expect(events()).toEqual(['notice'])
    localStorage.setItem('dsh.pixel.sound.volume', '50')
    window.dispatchEvent(new Event('storage'))
    await flush()
    // 窗口隐藏时不发声，恢复可见后恢复
    soundLog.hidden = true
    push(4)
    await flush()
    expect(events()).toEqual(['notice'])
    soundLog.hidden = false
    push(5)
    await flush()
    expect(events()).toEqual(['notice', 'notice'])
    // 新挂载按存储值启动：存的是静音时按钮为按下态；再点一下取消静音并写回，冒泡的点击照常发声
    render(null, host)
    localStorage.setItem('dsh.pixel.sound.muted', '1')
    const again = mount({ team: quietTeam })
    await flush()
    const againBtn = byId(again, 'sound-mute-btn')
    expect(againBtn.getAttribute('aria-pressed')).toBe('true')
    soundLog.notes.length = 0
    againBtn.click()
    await flush()
    expect(againBtn.getAttribute('aria-pressed')).toBe('false')
    expect(localStorage.getItem('dsh.pixel.sound.muted')).toBe('0')
    expect(events()).toEqual(['click'])
  })

  // 顶栏静音按钮与设置面板偏好页签是同一本机偏好的两个入口（规格 pixel-office-sound-mute：顶栏按钮与设置页静音状态同步）
  it('顶栏静音按钮跨入口通知：点击后既写本机存储又派发一次 dsh-pixel-sound，监听者在事件里读到的已是最新静音值；取消静音同样通知', async () => {
    const host = mount({ team: quietTeam })
    await flush()
    const muteBtn = byId(host, 'sound-mute-btn')
    const seen: Array<string | null> = []
    const listener = (): void => {
      seen.push(localStorage.getItem('dsh.pixel.sound.muted'))
    }
    window.addEventListener('dsh-pixel-sound', listener)
    try {
      muteBtn.click()
      await flush()
      expect(muteBtn.getAttribute('aria-pressed')).toBe('true')
      expect(localStorage.getItem('dsh.pixel.sound.muted')).toBe('1')
      expect(seen).toEqual(['1'])
      muteBtn.click()
      await flush()
      expect(muteBtn.getAttribute('aria-pressed')).toBe('false')
      expect(localStorage.getItem('dsh.pixel.sound.muted')).toBe('0')
      expect(seen).toEqual(['1', '0'])
    } finally {
      window.removeEventListener('dsh-pixel-sound', listener)
    }
  })

  it('设置面板开着时点顶栏静音：偏好页签的静音复选框同步为已勾选，随后在面板里只调音量静音保持；在面板里取消静音，顶栏同步恢复', async () => {
    // 面板的默认 call 走 window.dshPixel：给个不做事的替身，免得未处理的拒绝打断用例
    ;(window as { dshPixel?: unknown }).dshPixel = { call: async () => ({ ok: true, value: null }) }
    const host = mount({ team: quietTeam })
    await flush()
    byId(host, 'open-settings').click()
    await flush()
    byId(host, 'settings-tab-prefs').click()
    await flush()
    const mute = byId(host, 'prefs-sound-mute-checkbox') as HTMLInputElement
    const range = byId(host, 'prefs-sound-volume-range') as HTMLInputElement
    const muteBtn = byId(host, 'sound-mute-btn')
    expect(mute.checked).toBe(false)
    // 面板开着直接点顶栏静音：这次点击不响，之后也不响
    soundLog.notes.length = 0
    muteBtn.click()
    await flush()
    expect(muteBtn.getAttribute('aria-pressed')).toBe('true')
    expect(mute.checked).toBe(true)
    expect(localStorage.getItem('dsh.pixel.sound.muted')).toBe('1')
    // 面板里把音量调到 60：静音不被面板的旧状态冲掉，三处一致
    range.value = '60'
    range.dispatchEvent(new Event('input', { bubbles: true }))
    await flush()
    expect(localStorage.getItem('dsh.pixel.sound.muted')).toBe('1')
    expect(localStorage.getItem('dsh.pixel.sound.volume')).toBe('60')
    expect(muteBtn.getAttribute('aria-pressed')).toBe('true')
    expect(mute.checked).toBe(true)
    expect(soundLog.notes).toEqual([])
    // 面板里取消静音：顶栏按钮同步恢复
    mute.checked = false
    mute.dispatchEvent(new Event('change', { bubbles: true }))
    await flush()
    expect(localStorage.getItem('dsh.pixel.sound.muted')).toBe('0')
    expect(muteBtn.getAttribute('aria-pressed')).toBe('false')
    delete (window as { dshPixel?: unknown }).dshPixel
  })

  it('存储不可用时点顶栏静音：本次会话内静音照常生效、不被自己的同步事件回滚，也不派发；存储恢复后再点照常写回并通知', async () => {
    const host = mount({ team: quietTeam })
    await flush()
    const muteBtn = byId(host, 'sound-mute-btn')
    const spy = vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new DOMException('The operation is insecure.', 'SecurityError')
    })
    const seen: string[] = []
    const listener = (event: Event): void => {
      seen.push(event.type)
    }
    window.addEventListener('dsh-pixel-sound', listener)
    try {
      muteBtn.click()
      await flush()
      expect(muteBtn.getAttribute('aria-pressed')).toBe('true')
      expect(seen).toEqual([])
      // 存储恢复：会话里已是静音，再点一下取消静音，照常写回并通知一次
      spy.mockRestore()
      muteBtn.click()
      await flush()
      expect(muteBtn.getAttribute('aria-pressed')).toBe('false')
      expect(localStorage.getItem('dsh.pixel.sound.muted')).toBe('0')
      expect(seen).toEqual(['dsh-pixel-sound'])
    } finally {
      spy.mockRestore()
      window.removeEventListener('dsh-pixel-sound', listener)
    }
  })
})

// 房间内部的名字标签与说话气泡（electron-office-speech-bubbles t3，规格 pixel-office-speech-bubbles）：DOM 叠层的渲染、文本优先级、
// 可读名称、动效开关与定位方式；叠层不拦截既有热区，气泡文本不进存储。几何细节由 scene-bubbles.test.ts 覆盖。
describe('Shell > 房间内部的名字标签与说话气泡（electron-office-speech-bubbles）', () => {
  type Bot = Partial<SceneBot> & { botId: string }
  // 标准双人房：包围盒 (1,0) 7×8、内部 (2,1) 5×6、门 (4,7)、工位 (3,2) 与 (5,2)
  const ROOM = {
    roomId: 'room-1',
    x: 1,
    y: 0,
    width: 7,
    height: 8,
    interior: { x: 2, y: 1, width: 5, height: 6 },
    door: { x: 4, y: 7 },
    seats: [
      { botId: 'bot-alice', x: 3, y: 2 },
      { botId: 'bot-bob', x: 5, y: 2 }
    ]
  }
  const quietTeam = { ...team, prefs: { motion: 'quiet' } }
  const normalTeam = { ...team, prefs: { motion: 'normal' } }
  const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
  const bubbles = (host: HTMLElement): HTMLElement[] => [...host.querySelectorAll<HTMLElement>('[data-testid="speech-bubble"]')]
  const tags = (host: HTMLElement): HTMLElement[] => [...host.querySelectorAll<HTMLElement>('[data-testid="name-tag"]')]
  const bubbleOf = (host: HTMLElement, botId: string): HTMLElement => {
    const found = bubbles(host).find((el) => el.dataset.botId === botId)
    if (found === undefined) throw new Error(`missing speech-bubble of ${botId}`)
    return found
  }
  const tagOf = (host: HTMLElement, botId: string): HTMLElement => {
    const found = tags(host).find((el) => el.dataset.botId === botId)
    if (found === undefined) throw new Error(`missing name-tag of ${botId}`)
    return found
  }
  const overlayLayer = (host: HTMLElement): HTMLElement => host.querySelector('[data-testid="floor-overlays"]') as HTMLElement
  const level = (host: HTMLElement): string | null => host.querySelector('main')?.getAttribute('data-level') ?? null
  const crumbRoom = (host: HTMLElement): string | null | undefined => host.querySelector('[data-testid="crumb-room"]')?.textContent
  const canvasOf = (host: HTMLElement): HTMLCanvasElement => host.querySelector('canvas') as HTMLCanvasElement
  const draws = (): DrawFloorInput[] => vi.mocked(drawFloor).mock.calls.map((c) => c[0])
  const lastView = (): Viewport => draws()[draws().length - 1]?.view as Viewport
  const hitKeys = (host: HTMLElement): string[] =>
    [...host.querySelectorAll<HTMLElement>('[data-testid="scene-hit-target"]')].map((b) => `${b.dataset.hitKind}:${b.dataset.targetId}`)
  function stageSize(width: number, height: number): void {
    stubStageSize(width, height)
  }
  /** happy-dom 的 WheelEvent 不带入 ctrlKey / clientX，这里显式定义。 */
  function wheel(canvas: HTMLCanvasElement, init: { deltaY?: number; ctrlKey?: boolean; clientX?: number; clientY?: number }): void {
    const event = new WheelEvent('wheel', { deltaX: 0, deltaY: init.deltaY ?? 0, bubbles: true, cancelable: true })
    Object.defineProperty(event, 'ctrlKey', { value: init.ctrlKey ?? false })
    Object.defineProperty(event, 'clientX', { value: init.clientX ?? 640 })
    Object.defineProperty(event, 'clientY', { value: init.clientY ?? 360 })
    canvas.dispatchEvent(event)
  }
  /** 场景替身：Alice、Bob 坐在房间里，Carol 站在房间包围盒之外；speaking 取自参数，名册名字取自 names（缺省无名册）。 */
  function useBubbleScene(speaking: Record<string, boolean> = {}, names: Record<string, string> = {}): void {
    const bots: Bot[] = [
      { botId: 'bot-alice', cell: { x: 3, y: 2 }, speaking: speaking['bot-alice'] === true },
      { botId: 'bot-bob', cell: { x: 5, y: 2 }, speaking: speaking['bot-bob'] === true },
      { botId: 'bot-carol', cell: { x: 12, y: 2 }, speaking: true }
    ]
    sceneStub.impl = (_previous, tick) =>
      ({
        ...scene,
        tick,
        model: { ...scene.model, factOf: new Map(Object.entries(names).map(([id, name]) => [id, { name }])) },
        layouts: new Map([['sec-a', { floorId: 'sec-a', width: 16, height: 9, rooms: [ROOM] }]]),
        bots: bots.map(({ botId, ...rest }) => ({
          botId,
          floorId: 'sec-a',
          cell: { x: 1, y: 1 },
          facing: 'down',
          status: 'idle',
          moving: false,
          speaking: false,
          targetCell: null,
          waitTicks: 0,
          doneSeen: new Map<string, number>(),
          homeRoomId: null,
          currentRoomId: null,
          memberRoomIds: [],
          ...rest
        })),
        agents: []
      }) as unknown as Scene
  }
  async function openRoomView(host: HTMLElement): Promise<void> {
    ;(host.querySelector('[data-testid="room-cell"]') as HTMLButtonElement).click()
    await flush()
    await wait(60)
  }
  async function rerender(host: HTMLElement, nextTeam: Record<string, unknown>, lang: 'zh' | 'en' = 'zh'): Promise<void> {
    render(<Shell lang={lang} platform="linux" team={nextTeam as never} online={true} atlas={atlas} spec={spec} />, host)
    await flush()
    await wait(60)
  }
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('房间内部：每个房间内小人一个名字标签，只有 speaking 为真的小人出气泡；位置按镜头帧写 left / top / maxWidth，气泡在状态图标上方', async () => {
    useBubbleScene({ 'bot-alice': true }, { 'bot-alice': 'Alice', 'bot-bob': 'Bob' })
    stageSize(1280, 720)
    const host = mount({ team: quietTeam })
    await openRoomView(host)
    expect(level(host)).toBe('room')
    // 房间外的 Carol 没有任何叠层；非发言的 Bob 只有名字标签
    expect(bubbles(host).map((el) => el.dataset.botId)).toEqual(['bot-alice'])
    expect(tags(host).map((el) => el.dataset.botId)).toEqual(['bot-alice', 'bot-bob'])
    // 房间取景 4 倍、镜头 (−134, −42)（对话框让出右侧 368px 后左移 46 源像素）：Alice 工位 (3,2) 的帧中心 x = 56、脚底 y = 48 → 名字标签 (392, 360)
    const tag = tagOf(host, 'bot-alice')
    expect(tag.textContent).toBe('Alice')
    expect(tag.getAttribute('aria-label')).toBe('Alice（Bot）')
    expect(tag.getAttribute('role')).toBe('note')
    expect([tag.style.left, tag.style.top, tag.style.maxWidth]).toEqual(['392px', '360px', '96px'])
    expect([tagOf(host, 'bot-bob').style.left, tagOf(host, 'bot-bob').style.top]).toEqual(['520px', '360px'])
    // 气泡锚在状态图标上方 (56, −18) → (392, 96)，above 放置；Bob 是同排邻座（中心距 32 源像素 × 4 = 128）→ 最大宽度 128 − 2 = 126
    const bubble = bubbleOf(host, 'bot-alice')
    expect(bubble.getAttribute('class')).toBe('pixel-speech-bubble')
    expect(bubble.getAttribute('role')).toBe('note')
    expect(bubble.dataset.side).toBe('above')
    expect([bubble.style.left, bubble.style.top, bubble.style.maxWidth]).toEqual(['392px', '96px', '126px'])
    // 气泡底边（锚点）在状态图标顶 (−16 → 104) 上方 2×4 = 8 CSS 像素
    expect(parseFloat(bubble.style.top)).toBe(104 - 8)
    // 没有文本：空白底板，元素仍在
    expect(bubble.textContent).toBe('')
    expect(bubble.dataset.textSource).toBe('none')
  })

  it('小镇全景与 Bot 私聊视图不显示任何气泡与名字标签', async () => {
    useBubbleScene({ 'bot-alice': true, 'bot-bob': true })
    stageSize(1280, 720)
    const host = mount({ team: quietTeam })
    await openRoomView(host)
    expect(bubbles(host)).toHaveLength(2)
    expect(tags(host)).toHaveLength(2)
    // 面包屑「小镇」回到小镇全景：叠层层常驻但为空
    ;(host.querySelector('[data-testid="crumb-overview"]') as HTMLButtonElement).click()
    await flush()
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(level(host)).toBe('overview')
        expect(host.querySelector('[data-testid="overview"]')).not.toBeNull()
        expect(overlayLayer(host).children.length).toBe(0)
      }),
    )
    expect(level(host)).toBe('overview')
    expect(host.querySelector('[data-testid="overview"]')).not.toBeNull()
    expect(bubbles(host)).toHaveLength(0)
    expect(tags(host)).toHaveLength(0)
    expect(overlayLayer(host).children.length).toBe(0)
    // Bot 私聊：从成员列表进 Alice 的聊天，房间视图容器还在，但不出叠层（成员列表在对话框的「成员」页签里）
    await openRoomView(host)
    expect(bubbles(host)).toHaveLength(2)
    ;(host.querySelector('[data-testid="chat-dialog-tab-members"]') as HTMLButtonElement).click()
    await flush()
    ;(host.querySelector('.pixel-floor__members button') as HTMLButtonElement).click()
    await flush()
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(level(host)).toBe('room')
        expect(crumbRoom(host)).toContain('Alice')
      }),
    )
    expect(level(host)).toBe('room')
    expect(crumbRoom(host)).toContain('Alice')
    expect(bubbles(host)).toHaveLength(0)
    expect(tags(host)).toHaveLength(0)
  })

  it('文本优先级与空白底板：房间发言 said → work.bots.said → botTails.preview → 空白；quiet 房间内团队更新后文本随之刷新', async () => {
    useBubbleScene({ 'bot-alice': true })
    stageSize(1280, 720)
    const workWith = (work: Record<string, unknown>): Record<string, unknown> => ({ ...quietTeam, work })
    const host = mount({ team: workWith({ approvals: [], rooms: { 'room-1': [{ botId: 'bot-alice', speaking: true, said: '房间说' }] }, bots: { 'bot-alice': { said: 'Bot 说' } } }) })
    await openRoomView(host)
    expect([bubbleOf(host, 'bot-alice').textContent, bubbleOf(host, 'bot-alice').dataset.textSource]).toEqual(['房间说', 'room-said'])
    await rerender(host, workWith({ approvals: [], bots: { 'bot-alice': { said: 'Bot 说' } } }))
    expect([bubbleOf(host, 'bot-alice').textContent, bubbleOf(host, 'bot-alice').dataset.textSource]).toEqual(['Bot 说', 'bot-said'])
    await rerender(host, { ...quietTeam, work: { approvals: [] }, botTails: { 'bot-alice': { preview: '预览' } } })
    expect([bubbleOf(host, 'bot-alice').textContent, bubbleOf(host, 'bot-alice').dataset.textSource]).toEqual(['预览', 'preview'])
    // 都缺失：空白底板，元素与可读名称都在
    await rerender(host, workWith({ approvals: [] }))
    expect(bubbleOf(host, 'bot-alice').textContent).toBe('')
    expect(bubbleOf(host, 'bot-alice').dataset.textSource).toBe('none')
    // 不再 speaking：气泡消失，名字标签保留
    useBubbleScene({}, {})
    await rerender(host, workWith({ approvals: [] }))
    expect(bubbles(host)).toHaveLength(0)
    expect(tags(host).map((el) => el.dataset.botId).sort()).toEqual(['bot-alice', 'bot-bob'])
  })

  it('可读名称双语：气泡读出发言者与内容（空白气泡说明正在发言），English 无中文；名字缺失用通用名称，不回退原始 id', async () => {
    useBubbleScene({ 'bot-alice': true })
    stageSize(1280, 720)
    const said = { approvals: [], bots: { 'bot-alice': { said: '你好' } } }
    const zh = mount({ team: { ...quietTeam, work: said } })
    await openRoomView(zh)
    expect(bubbleOf(zh, 'bot-alice').getAttribute('aria-label')).toBe('Bot 说：你好')
    expect(tagOf(zh, 'bot-alice').textContent).toBe('Bot')
    expect(tagOf(zh, 'bot-alice').getAttribute('aria-label')).toBe('Bot（Bot）')
    for (const el of [...bubbles(zh), ...tags(zh)]) expect(el.textContent).not.toContain('bot-alice')
    render(null, zh)
    zh.remove()
    hosts.pop()
    // English：有文本 `${name}: ${text}`，空白 `${name} is speaking`；叠层里的可读名称与可见文字无中文
    const en = mount({ team: { ...quietTeam, work: said }, lang: 'en' })
    await openRoomView(en)
    expect(bubbleOf(en, 'bot-alice').getAttribute('aria-label')).toBe('Bot: 你好')
    expect(tagOf(en, 'bot-alice').getAttribute('aria-label')).toBe('Bot (bot)')
    await rerender(en, { ...quietTeam, work: { approvals: [] } }, 'en')
    expect(bubbleOf(en, 'bot-alice').getAttribute('aria-label')).toBe('Bot is speaking')
    const layer = overlayLayer(en)
    for (const el of [...layer.querySelectorAll('[aria-label]')]) {
      // 气泡文本是数据不翻译：只查界面文案部分（去掉数据文本后的可读名称）
      const label = el.getAttribute('aria-label') ?? ''
      expect(label.replace('你好', '')).not.toMatch(/[\u4e00-\u9fff]/)
    }
    for (const el of tags(en)) expect(el.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
  })

  it('data-motion：团队 motion 为 quiet 或系统减少动态效果时叠层为 static，正常动效时为 normal', async () => {
    useBubbleScene({ 'bot-alice': true })
    stageSize(1280, 720)
    const quiet = mount({ team: quietTeam })
    await openRoomView(quiet)
    expect(overlayLayer(quiet).dataset.motion).toBe('static')
    render(null, quiet)
    quiet.remove()
    hosts.pop()
    // 正常动效
    const normal = mount({ team: normalTeam })
    await openRoomView(normal)
    expect(overlayLayer(normal).dataset.motion).toBe('normal')
    expect(bubbleOf(normal, 'bot-alice')).toBeTruthy()
    // 系统减少动态效果：即便团队 motion 正常也静止
    vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: true, addEventListener: () => {}, removeEventListener: () => {} } as never)
    const reduced = mount({ team: normalTeam })
    await openRoomView(reduced)
    expect(overlayLayer(reduced).dataset.motion).toBe('static')
  })

  it('位置同步只写 style.left / top / maxWidth 与 data-side，不写内联 transform；镜头缩放后气泡与名字标签随镜头更新且仍同一条中心线', async () => {
    useBubbleScene({ 'bot-alice': true })
    stageSize(1280, 720)
    const host = mount({ team: quietTeam })
    await openRoomView(host)
    const bubble = bubbleOf(host, 'bot-alice')
    const tag = tagOf(host, 'bot-alice')
    for (const el of [bubble, tag]) {
      expect(el.style.transform).toBe('')
      expect(el.getAttribute('style') ?? '').not.toContain('transform')
      expect(el.style.length).toBe(3)
    }
    // 中心锚点 Ctrl+滚轮放大一步：镜头倍数变化，气泡与名字标签的 left / top 按新镜头帧重算
    const before = lastView()
    wheel(canvasOf(host), { deltaY: -100, ctrlKey: true, clientX: 640, clientY: 360 })
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        const after = lastView()
        const k = after.scale
        expect(bubble.style.transform).toBe('')
        expect(bubble.dataset.side).toBe('above')
        expect(bubble.style.length).toBe(3)
      }),
    )
    const after = lastView()
    expect(after.scale).not.toBe(before.scale)
    const k = after.scale
    // Viewport 的 scrollX / scrollY 是镜头坐标 × 倍数的物理像素（取整）：CSS left = worldX × k − scrollX
    // Alice 工位 (3,2)：帧中心 x = 56、脚底 y = 48、状态图标上方锚点 y = −18
    expect(Math.abs(parseFloat(tag.style.left) - (56 * k - after.scrollX))).toBeLessThanOrEqual(1)
    expect(Math.abs(parseFloat(tag.style.top) - (48 * k - after.scrollY))).toBeLessThanOrEqual(1)
    expect(parseFloat(bubble.style.left)).toBeCloseTo(parseFloat(tag.style.left), 6)
    expect(Math.abs(parseFloat(bubble.style.top) - (-18 * k - after.scrollY))).toBeLessThanOrEqual(1)
    expect(bubble.style.transform).toBe('')
    expect(bubble.dataset.side).toBe('above')
    expect(bubble.style.length).toBe(3)
  })

  it('叠层不拦截交互也不改既有热区：热区数量与顺序不变、小人热区仍可点；气泡文本不进 localStorage / sessionStorage，叠层不进 Tab 顺序', async () => {
    useBubbleScene({ 'bot-alice': true })
    stageSize(1280, 720)
    const secret = '只在内存的发言内容-7f3a'
    const host = mount({ team: { ...quietTeam, work: { approvals: [], rooms: { 'room-1': [{ botId: 'bot-alice', speaking: true, said: secret }] } } } })
    await openRoomView(host)
    // 热区与没有叠层时相同：Alice、Bob 各一个身体框热区，加四类对象热区，空间顺序不变
    expect(hitKeys(host)).toEqual(['bot:bot-alice', 'bot:bot-bob', 'whiteboard:whiteboard', 'goal-bar:goal-bar', 'sticky-wall:sticky-wall', 'member-nameplate:member-nameplate'])
    const layer = overlayLayer(host)
    expect([...layer.querySelectorAll('button, a, input, [tabindex]')]).toEqual([])
    expect(bubbleOf(host, 'bot-alice').textContent).toBe(secret)
    // 叠层存在时点小人热区照常进 Alice 的聊天
    const hit = host.querySelector<HTMLElement>('[data-testid="scene-hit-target"][data-target-id="bot-alice"]') as HTMLElement
    expect(hit.tagName).toBe('BUTTON')
    hit.click()
    await flush()
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(level(host)).toBe('room')
        expect(crumbRoom(host)).toContain('Alice')
      }),
    )
    expect(level(host)).toBe('room')
    expect(crumbRoom(host)).toContain('Alice')
    // 气泡文本只在内存 DOM 与可读名称里：两种存储的任何键值都不含它
    for (const storage of [localStorage, sessionStorage]) {
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i) ?? ''
        expect(`${key}=${storage.getItem(key) ?? ''}`).not.toContain(secret)
      }
    }
  })
})

// —— 昼夜与四季（electron-office-daylight）：可注入时钟的档位状态、按分钟节流、隐藏不读钟、静态态切档重绘 ——
describe('Shell > 昼夜与四季', () => {
  /** 本地时间 → epoch 毫秒（与被测页面同一时区）。 */
  const localMs = (year: number, month: number, day: number, hour: number, minute = 0, second = 0): number =>
    new Date(year, month - 1, day, hour, minute, second).getTime()
  const SPRING_DAY = localMs(2026, 4, 15, 12, 0, 10)
  const DAYLIGHT = (input: Record<string, unknown>): { phase: string; season: string } | undefined =>
    input.daylight as { phase: string; season: string } | undefined
  /** drawTown 的入参（与 drawFloor 共用同一个记录桩：drawFloor 带 floorId，drawTown 不带）。 */
  const drawInputs = (): Record<string, unknown>[] =>
    (vi.mocked(drawFloor).mock.calls as unknown as Array<[Record<string, unknown>]>).map((call) => call[0])
  const townInputs = (): Record<string, unknown>[] => drawInputs().filter((input) => !('floorId' in input))
  const floorInputs = (): Record<string, unknown>[] => drawInputs().filter((input) => 'floorId' in input)
  const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
  /** 带一间房（room-1）的替身布局：全景画 drawTown，点房间格进建筑内部画 drawFloor。 */
  function townScene(): void {
    const floor = { floorId: 'sec-a', width: 20, height: 12, rooms: [{ roomId: 'room-1', x: 0, y: 0, width: 5, height: 5, interior: { x: 1, y: 1, width: 3, height: 3 }, door: { x: 2, y: 4 }, seats: [] }] }
    sceneStub.impl = () => ({ ...scene, layouts: new Map([['sec-a', floor]]) }) as unknown as Scene
  }
  function setVisibility(state: 'hidden' | 'visible'): void {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
    document.dispatchEvent(new Event('visibilitychange'))
  }
  function reducedMotion(initial: boolean): void {
    vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: initial, addEventListener: () => {}, removeEventListener: () => {} } as never)
  }

  it('daylightStateAt：本地小时定档（6–17 白天、18–20 傍晚、21–5 夜晚）、本地月份定季（3–5 春、6–8 夏、9–11 秋、12–2 冬）', () => {
    expect(daylightStateAt(localMs(2026, 4, 15, 12))).toEqual({ phase: 'day', season: 'spring' })
    expect(daylightStateAt(localMs(2026, 4, 15, 17, 59, 59))).toEqual({ phase: 'day', season: 'spring' })
    expect(daylightStateAt(localMs(2026, 4, 15, 18))).toEqual({ phase: 'dusk', season: 'spring' })
    expect(daylightStateAt(localMs(2026, 7, 15, 19))).toEqual({ phase: 'dusk', season: 'summer' })
    expect(daylightStateAt(localMs(2026, 7, 15, 21))).toEqual({ phase: 'night', season: 'summer' })
    expect(daylightStateAt(localMs(2026, 10, 15, 23))).toEqual({ phase: 'night', season: 'autumn' })
    expect(daylightStateAt(localMs(2026, 5, 31, 5, 59, 59))).toEqual({ phase: 'night', season: 'spring' })
    expect(daylightStateAt(localMs(2026, 5, 31, 6))).toEqual({ phase: 'day', season: 'spring' })
    expect(daylightStateAt(localMs(2026, 6, 1, 6))).toEqual({ phase: 'day', season: 'summer' })
    expect(daylightStateAt(localMs(2026, 9, 1, 0))).toEqual({ phase: 'night', season: 'autumn' })
    expect(daylightStateAt(localMs(2026, 12, 1, 12))).toEqual({ phase: 'day', season: 'winter' })
    expect(daylightStateAt(localMs(2026, 1, 15, 3))).toEqual({ phase: 'night', season: 'winter' })
    expect(DAYLIGHT_MINUTE_MS).toBe(60_000)
  })

  it('分钟节流器：同一分钟内多次拍只重算一次；跨分钟但档位与季节不变不回报变化；跨进另一档或另一季才回报新状态', () => {
    const clock = { ms: SPRING_DAY }
    const recompute = vi.fn((ms: number) => daylightStateAt(ms))
    const tracker = createDaylightTracker(() => clock.ms, { phase: 'day', season: 'spring' }, recompute)
    // 首拍对齐当前分钟：重算一次，结果不变
    expect(tracker.tick()).toBeNull()
    expect(recompute).toHaveBeenCalledTimes(1)
    clock.ms = SPRING_DAY + 49_000 // 12:00:59，同一分钟
    expect(tracker.tick()).toBeNull()
    expect(recompute).toHaveBeenCalledTimes(1)
    clock.ms = SPRING_DAY + 50_000 // 12:01:00，跨分钟仍是春白天：重算但不回报
    expect(tracker.tick()).toBeNull()
    expect(recompute).toHaveBeenCalledTimes(2)
    expect(tracker.tick()).toBeNull()
    expect(recompute).toHaveBeenCalledTimes(2)
    // 跨到傍晚：回报一次，之后同一分钟不再重算
    clock.ms = localMs(2026, 4, 15, 18, 0, 1)
    expect(tracker.tick()).toEqual({ phase: 'dusk', season: 'spring' })
    expect(recompute).toHaveBeenCalledTimes(3)
    clock.ms = localMs(2026, 4, 15, 18, 0, 40)
    expect(tracker.tick()).toBeNull()
    expect(recompute).toHaveBeenCalledTimes(3)
    // 换季（5 月 31 日 23:59 → 6 月 1 日 00:00：夜晚 → 夜晚、春 → 夏）
    clock.ms = localMs(2026, 5, 31, 23, 59, 30)
    expect(tracker.tick()).toEqual({ phase: 'night', season: 'spring' })
    clock.ms = localMs(2026, 6, 1, 0, 0, 5)
    expect(tracker.tick()).toEqual({ phase: 'night', season: 'summer' })
    expect(recompute).toHaveBeenCalledTimes(5)
  })

  it('小镇全景把当前档位与季节经 ref 传给 drawTown；同一分钟内多拍不因时钟重画，跨分钟档位不变也不重画', async () => {
    townScene()
    const clock = { ms: SPRING_DAY }
    mount({ now: () => clock.ms })
    await flush()
    await wait(350) // 至少 2 拍
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        const draws = townInputs().length
        expect(townInputs().length).toBeGreaterThan(0)
      }),
    )
    expect(townInputs().length).toBeGreaterThan(0)
    expect(townInputs().every((input) => DAYLIGHT(input)?.phase === 'day' && DAYLIGHT(input)?.season === 'spring')).toBe(true)
    expect(floorInputs()).toHaveLength(0) // 全景不画建筑内部
    const draws = townInputs().length
    clock.ms = SPRING_DAY + 20_000 // 同一分钟
    await wait(500)
    expect(townInputs()).toHaveLength(draws)
    clock.ms = localMs(2026, 4, 15, 12, 1, 5) // 跨分钟，仍是春白天
    await wait(500)
    expect(townInputs()).toHaveLength(draws)
  })

  it('跨进傍晚：分钟跨越后的下一拍更新档位并补画一帧，drawTown 收到 dusk；之后不再因时钟重画', async () => {
    townScene()
    const clock = { ms: localMs(2026, 4, 15, 17, 59, 50) }
    mount({ now: () => clock.ms })
    await flush()
    await wait(350)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        const before = townInputs().length
        expect(before).toBeGreaterThan(0)
      }),
    )
    const before = townInputs().length
    expect(before).toBeGreaterThan(0)
    expect(townInputs().every((input) => DAYLIGHT(input)?.phase === 'day')).toBe(true)
    clock.ms = localMs(2026, 4, 15, 18, 0, 3) // 跨过 18:00：白天 → 傍晚
    await wait(450) // 至少 2 拍 + 一帧
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        const after = townInputs()
        const settled = after.length
        expect(after.length).toBeGreaterThan(before)
      }),
    )
    const after = townInputs()
    expect(after.length).toBeGreaterThan(before)
    expect(after.slice(before).every((input) => DAYLIGHT(input)?.phase === 'dusk' && DAYLIGHT(input)?.season === 'spring')).toBe(true)
    const settled = after.length
    await wait(500)
    expect(townInputs()).toHaveLength(settled)
  })

  it('窗口隐藏：动画时钟停摆、不读钟也不重画；恢复可见后第一拍按当前时间切档', async () => {
    townScene()
    const clock = { ms: SPRING_DAY }
    const now = vi.fn(() => clock.ms)
    mount({ now })
    await flush()
    await wait(350)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(now.mock.calls.length).toBeGreaterThan(0)
      }),
    )
    expect(now.mock.calls.length).toBeGreaterThan(0)
    setVisibility('hidden')
    await wait(200) // 让已排队的至多一拍落定
    const hiddenReads = now.mock.calls.length
    const hiddenDraws = townInputs().length
    clock.ms = localMs(2026, 4, 15, 23, 0, 0) // 隐藏期间进入夜晚
    await wait(500)
    expect(now.mock.calls.length).toBe(hiddenReads) // 隐藏不读钟
    expect(townInputs()).toHaveLength(hiddenDraws) // 隐藏不重画
    setVisibility('visible')
    await wait(450)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(now.mock.calls.length).toBeGreaterThan(hiddenReads)
        expect(townInputs().slice(hiddenDraws).some((input) => DAYLIGHT(input)?.phase === 'night')).toBe(true)
      }),
    )
    expect(now.mock.calls.length).toBeGreaterThan(hiddenReads)
    expect(townInputs().slice(hiddenDraws).some((input) => DAYLIGHT(input)?.phase === 'night')).toBe(true)
  })

  it('减少动态效果（静态态）：场景没变也按新档位直接重画一帧，不播过渡', async () => {
    reducedMotion(true)
    townScene()
    const clock = { ms: SPRING_DAY }
    mount({ now: () => clock.ms })
    await flush()
    await wait(350)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        const before = townInputs().length
        expect(before).toBeGreaterThan(0)
      }),
    )
    const before = townInputs().length
    expect(before).toBeGreaterThan(0)
    expect(townInputs().every((input) => input.reducedMotion === true)).toBe(true)
    clock.ms = localMs(2026, 4, 15, 19, 0, 0) // 傍晚
    await wait(450)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        const after = townInputs()
        const settled = after.length
        expect(after.length).toBeGreaterThan(before)
      }),
    )
    const after = townInputs()
    expect(after.length).toBeGreaterThan(before)
    expect(after.slice(before).every((input) => DAYLIGHT(input)?.phase === 'dusk' && input.reducedMotion === true)).toBe(true)
    const settled = after.length
    await wait(400)
    expect(townInputs()).toHaveLength(settled)
  })

  it('建筑内部的 drawFloor 不传 daylight（室内配色不随昼夜变化）；回到全景仍带当前档位', async () => {
    townScene()
    mount({ now: () => localMs(2026, 1, 15, 23, 0, 0) }) // 冬夜
    await flush()
    await wait(350)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(townInputs().some((input) => DAYLIGHT(input)?.phase === 'night' && DAYLIGHT(input)?.season === 'winter')).toBe(true)
      }),
    )
    expect(townInputs().some((input) => DAYLIGHT(input)?.phase === 'night' && DAYLIGHT(input)?.season === 'winter')).toBe(true)
    ;(document.querySelector('[data-testid="room-cell"]') as HTMLButtonElement).click()
    await flush()
    await wait(200)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(floorInputs().length).toBeGreaterThan(0)
      }),
    )
    expect(floorInputs().length).toBeGreaterThan(0)
    expect(floorInputs().every((input) => input.daylight === undefined)).toBe(true)
  })
})

describe('Shell > 全屏场景与聊天对话框（electron-office-fullscreen-scene）', () => {
  const PREFS = 'dsh.pixel.chat.dialog.collapsed'
  const PNG = 'data:image/png;base64,iVBORw0KGgo='
  const byId = (host: HTMLElement, testid: string): HTMLElement | null => host.querySelector(`[data-testid="${testid}"]`)
  const dialogHidden = (host: HTMLElement): boolean | undefined => byId(host, 'chat-dialog')?.hasAttribute('hidden')
  async function openRoom(host: HTMLElement, index = 0): Promise<void> {
    ;(host.querySelectorAll('[data-testid="room-cell"]')[index] as HTMLButtonElement).click()
    await flush()
  }
  async function openMembersTab(host: HTMLElement): Promise<void> {
    ;(byId(host, 'chat-dialog-tab-members') as HTMLButtonElement).click()
    await flush()
  }
  async function openBotChat(host: HTMLElement, index = 0): Promise<void> {
    await openMembersTab(host)
    ;(host.querySelectorAll('.pixel-floor__members button')[index] as HTMLButtonElement).click()
    await flush()
  }
  /** 从对话框「成员」页签按名字点成员进私聊（单测夹具里管理入口按钮也在成员列表容器内，不能按下标取）。 */
  async function openBotChatNamed(host: HTMLElement, name: string): Promise<void> {
    await openMembersTab(host)
    const button = [...host.querySelectorAll<HTMLButtonElement>('.pixel-floor__members button')].find((b) => (b.textContent ?? '').includes(name))
    expect(button, `成员列表里有 ${name}`).toBeDefined()
    button!.click()
    await flush()
  }
  function key(key: string, init: { ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean; altKey?: boolean } = {}): void {
    window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }))
  }
  beforeEach(() => {
    try {
      localStorage.removeItem(PREFS)
    } catch {
      // 没有 localStorage 的环境按默认展开
    }
  })

  it('默认展开：场景铺满主区域（没有固定侧栏），对话框是带可读名称的区域，标题带头像与名称；群聊显示建筑招牌与成员数、Bot 私聊显示 Bot 名与像素头部帧；顶栏有对话气泡按钮', async () => {
    const host = mount()
    await flush()
    // 小镇全景：没有对话框，也没有顶栏的对话气泡按钮
    expect(byId(host, 'chat-placeholder')).toBeNull()
    expect(byId(host, 'chat-dialog-top-toggle')).toBeNull()
    await openRoom(host)
    expect(host.querySelector('.pixel-floor__side')).toBeNull()
    expect(host.querySelector('main > .pixel-floor__side, main > aside:not(.pixel-chat-dialog)')).toBeNull()
    const placeholder = byId(host, 'chat-placeholder')
    expect(placeholder?.getAttribute('data-collapsed')).toBe('false')
    expect(placeholder?.getAttribute('aria-label')).toBe('平台组 的聊天面板')
    const dialog = byId(host, 'chat-dialog')
    expect(dialog?.getAttribute('role')).toBe('region')
    expect(dialog?.getAttribute('aria-label')).toBe('平台组 的聊天对话框')
    expect(dialog?.hasAttribute('hidden')).toBe(false)
    expect(host.querySelector('.pixel-chat-dialog__title')?.textContent).toBe('平台组 · 1 名成员')
    const sign = host.querySelector('.pixel-chat-dialog__sign')
    expect(sign?.getAttribute('role')).toBe('img')
    expect(sign?.getAttribute('aria-label')).toBe('平台组 的建筑招牌，1 名成员')
    const toggle = byId(host, 'chat-dialog-toggle')
    expect(toggle?.getAttribute('aria-expanded')).toBe('true')
    expect(toggle?.getAttribute('aria-label')).toBe('收起聊天对话框')
    expect(toggle?.getAttribute('title')).toBe('快捷键 Ctrl/Cmd+Shift+D')
    const top = byId(host, 'chat-dialog-top-toggle')
    expect(top?.getAttribute('aria-expanded')).toBe('true')
    expect(top?.getAttribute('aria-label')).toBe('收起或展开聊天对话框')
    expect(top?.getAttribute('title')).toBe('快捷键 Ctrl/Cmd+Shift+D')
    expect(top?.classList.contains('pixel-icon-btn')).toBe(true)
    expect(byId(host, 'chat-dialog-handle')).toBeNull()
    // 聊天消息照常在对话框里；页签栏保留房间对象入口
    expect(host.querySelector('[data-testid="chat-dialog"] [data-testid="chat-list"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="chat-dialog"] [data-testid="pixel-chat"]')?.getAttribute('data-mode')).toBe('room')
    for (const testid of ['chat-dialog-tab-chat', 'chat-dialog-tab-members', 'open-board', 'open-todos', 'open-goal']) expect(byId(host, testid), testid).not.toBeNull()
    // Bot 私聊：标题是 Bot 名，头像回退像素小人头部帧（32×32 画布，带可读名称）
    await openBotChat(host)
    expect(host.querySelector('.pixel-chat-dialog__title')?.textContent).toBe('Alice')
    const avatar = host.querySelector('canvas.pixel-chat-dialog__avatar')
    expect(avatar?.getAttribute('width')).toBe('32')
    expect(avatar?.getAttribute('height')).toBe('32')
    expect(avatar?.getAttribute('aria-label')).toBe('Alice 的头像')
    expect(host.querySelector('[data-testid="pixel-chat"]')?.getAttribute('data-mode')).toBe('chat')
    // English：对话框与头像的可读名称是英文（建筑名是数据，保留原名）
    render(<Shell lang="en" platform="linux" team={team} online={true} atlas={atlas} spec={spec} />, host)
    await flush()
    expect(byId(host, 'chat-dialog')?.getAttribute('aria-label')).toBe('Alice chat dialog')
    expect(host.querySelector('canvas.pixel-chat-dialog__avatar')?.getAttribute('aria-label')).toBe('Alice avatar')
    expect(byId(host, 'chat-dialog-toggle')?.getAttribute('aria-label')).toBe('Collapse the chat dialog')
    expect(byId(host, 'chat-dialog-top-toggle')?.getAttribute('aria-label')).toBe('Collapse or expand the chat dialog')
    expect(byId(host, 'chat-dialog-tab-members')?.textContent).toBe('Members')
  })

  it('收起与展开：按钮、顶栏气泡按钮与 Ctrl/Cmd+Shift+D 都切换；收起后把手可见、焦点在把手、ChatPanel 不卸载并按 targetId 写 localStorage；展开后焦点落消息区', async () => {
    const host = mount()
    await openRoom(host)
    const input = byId(host, 'chat-input')
    expect(input).not.toBeNull()
    ;(byId(host, 'chat-dialog-toggle') as HTMLButtonElement).click()
    await flush()
    expect(dialogHidden(host)).toBe(true)
    expect(byId(host, 'chat-placeholder')?.getAttribute('data-collapsed')).toBe('true')
    const handle = byId(host, 'chat-dialog-handle')
    expect(handle?.getAttribute('aria-label')).toBe('展开聊天对话框')
    expect(handle?.getAttribute('title')).toBe('快捷键 Ctrl/Cmd+Shift+D')
    expect(document.activeElement).toBe(handle)
    expect(byId(host, 'chat-input')).toBe(input) // ChatPanel 没有卸载
    expect(localStorage.getItem(PREFS)).toBe('{"room-1":true}')
    expect(byId(host, 'chat-dialog-toggle')?.getAttribute('aria-expanded')).toBe('false')
    expect(byId(host, 'chat-dialog-top-toggle')?.getAttribute('aria-expanded')).toBe('false')
    ;(handle as HTMLButtonElement).click()
    await flush()
    expect(dialogHidden(host)).toBe(false)
    expect(byId(host, 'chat-dialog-handle')).toBeNull()
    expect((document.activeElement as HTMLElement).dataset.testid).toBe('chat-list')
    expect(localStorage.getItem(PREFS)).toBeNull()
    // 快捷键（非 macOS 用 ctrlKey）：输入框聚焦时同样切换
    ;(input as HTMLInputElement).focus()
    key('D', { ctrlKey: true, shiftKey: true })
    await flush()
    expect(dialogHidden(host)).toBe(true)
    expect(localStorage.getItem(PREFS)).toBe('{"room-1":true}')
    key('D', { ctrlKey: true, shiftKey: true })
    await flush()
    expect(dialogHidden(host)).toBe(false)
    // 修饰键或键位不对不切换：没有 shift、换成 metaKey、按住重复、带 altKey
    key('d', { ctrlKey: true })
    key('D', { metaKey: true, shiftKey: true })
    key('D', { ctrlKey: true, shiftKey: true, altKey: true })
    await flush()
    expect(dialogHidden(host)).toBe(false)
    // 顶栏气泡按钮：同一动作
    ;(byId(host, 'chat-dialog-top-toggle') as HTMLButtonElement).click()
    await flush()
    expect(dialogHidden(host)).toBe(true)
    // macOS 用 metaKey
    render(<Shell lang="zh" platform="darwin" team={team} online={true} atlas={atlas} spec={spec} />, host)
    await flush()
    key('D', { metaKey: true, shiftKey: true })
    await flush()
    expect(dialogHidden(host)).toBe(false)
    key('D', { ctrlKey: true, shiftKey: true })
    await flush()
    expect(dialogHidden(host)).toBe(false)
    // 小镇全景下快捷键不生效、也不写偏好
    ;(byId(host, 'crumb-overview') as HTMLButtonElement).click()
    await flush()
    key('D', { ctrlKey: true, shiftKey: true })
    await flush()
    expect(byId(host, 'chat-placeholder')).toBeNull()
    expect(localStorage.getItem(PREFS)).toBeNull()
  })

  it('按建筑记忆：A 收起后经列表进 B 默认展开，回到 A 保持收起；localStorage 按 targetId 记录，损坏的记录按展开处理', async () => {
    const host = mount()
    await openRoom(host)
    ;(byId(host, 'chat-dialog-toggle') as HTMLButtonElement).click()
    await flush()
    expect(dialogHidden(host)).toBe(true)
    ;(byId(host, 'crumb-overview') as HTMLButtonElement).click()
    await flush()
    await openRoom(host, 1)
    expect(host.querySelector('[data-testid="crumb-room"]')?.textContent).toBe('客服组')
    expect(dialogHidden(host)).toBe(false)
    ;(byId(host, 'crumb-overview') as HTMLButtonElement).click()
    await flush()
    await openRoom(host, 0)
    expect(host.querySelector('[data-testid="crumb-room"]')?.textContent).toBe('平台组')
    expect(dialogHidden(host)).toBe(true)
    expect(localStorage.getItem(PREFS)).toBe('{"room-1":true}')
    // 损坏的记录：重新挂载后按展开处理，不抛错
    localStorage.setItem(PREFS, '{not json')
    render(null, host)
    render(<Shell lang="zh" platform="linux" team={team} online={true} atlas={atlas} spec={spec} />, host)
    await flush()
    await openRoom(host, 0)
    expect(dialogHidden(host)).toBe(false)
  })

  it('头像：data:image 自定义头像直接显示；imageRef 经白名单 avatar 端点取图（Bot 用 botId、群聊用 roomId），失败、非法或加载失败都回退；头像只进对话框 DOM', async () => {
    const prev = window.dshPixel
    const call = vi.fn(async (_endpoint: string, payload: Record<string, unknown>) =>
      payload.botId === 'bot-alice' ? { ok: true, value: { image: PNG } } : payload.roomId === 'room-2' ? { ok: true, value: { image: 'https://example.com/a.png' } } : { ok: false, value: null }
    )
    window.dshPixel = { call } as unknown as typeof window.dshPixel
    try {
      const withAvatars = {
        ...team,
        bots: [
          { ...team.bots[0], avatar: { imageRef: 'ref-alice' } },
          { ...team.bots[1], avatar: { imageRef: 'ref-bob' } }
        ],
        rooms: [{ ...team.rooms[0] }, { ...team.rooms[1], avatar: { imageRef: 'ref-room-2' } }]
      }
      const host = mount({ team: withAvatars })
      // 先挂载时在全景：不调 avatar 端点（没有对话框）
      expect(call).not.toHaveBeenCalled()
      await openRoom(host)
      await openBotChat(host)
      await flush()
      expect(call).toHaveBeenCalledWith('avatar', { botId: 'bot-alice' })
      const img = host.querySelector('img.pixel-chat-dialog__avatar')
      expect(img?.getAttribute('src')).toBe(PNG)
      expect(img?.getAttribute('alt')).toBe('Alice 的头像')
      // 加载失败（onError）回退像素头部帧
      img?.dispatchEvent(new Event('error'))
      await flush()
      expect(host.querySelector('img.pixel-chat-dialog__avatar')).toBeNull()
      expect(host.querySelector('canvas.pixel-chat-dialog__avatar')?.getAttribute('aria-label')).toBe('Alice 的头像')
      // 端点失败（ok 为 false）：Bob 回退像素头部帧
      ;(byId(host, 'crumb-overview') as HTMLButtonElement).click()
      await flush()
      await openRoom(host, 1)
      await openBotChat(host)
      expect(call).toHaveBeenCalledWith('avatar', { botId: 'bot-bob' })
      expect(host.querySelector('img.pixel-chat-dialog__avatar')).toBeNull()
      expect(host.querySelector('canvas.pixel-chat-dialog__avatar')?.getAttribute('aria-label')).toBe('Bob 的头像')
      // 群聊 imageRef：端点回来的不是 data:image/ → 回退建筑招牌
      ;(byId(host, 'crumb-overview') as HTMLButtonElement).click()
      await flush()
      await openRoom(host, 1)
      await flush()
      expect(call).toHaveBeenCalledWith('avatar', { roomId: 'room-2' })
      expect(host.querySelector('img.pixel-chat-dialog__avatar')).toBeNull()
      expect(host.querySelector('.pixel-chat-dialog__sign')?.getAttribute('aria-label')).toBe('客服组 的建筑招牌，1 名成员')
      // data:image 的 image 直接显示，不调端点
      const direct = mount({ team: { ...team, rooms: [{ ...team.rooms[0], avatar: { image: PNG } }] } })
      await openRoom(direct, 0)
      expect(direct.querySelector('img.pixel-chat-dialog__avatar')?.getAttribute('src')).toBe(PNG)
      expect(direct.querySelector('img.pixel-chat-dialog__avatar')?.getAttribute('alt')).toBe('平台组 的头像')
      // 头像不进场景只读字段：场景绘制入参里没有头像数据
      const sceneDraws = vi.mocked(drawFloor).mock.calls.map((c) => c[0].scene)
      expect(JSON.stringify(sceneDraws)).not.toContain('data:image/')
    } finally {
      window.dshPixel = prev
    }
  })

  it('主动打开聊天强制展开并清除收起记忆：收起过某目标后，经搜索结果、需要你条目、提醒横幅、成员名打开它都是展开的；经列表进入仍保持收起', async () => {
    const host = mount()
    await openRoom(host)
    ;(byId(host, 'chat-dialog-toggle') as HTMLButtonElement).click()
    await flush()
    expect(localStorage.getItem(PREFS)).toBe('{"room-1":true}')
    const backToTown = async (): Promise<void> => {
      ;(byId(host, 'crumb-overview') as HTMLButtonElement).click()
      await flush()
    }
    // 搜索结果
    ;(byId(host, 'open-search') as HTMLButtonElement).click()
    await flush()
    const search = byId(host, 'search-input') as HTMLInputElement
    search.value = '平台'
    search.dispatchEvent(new Event('input', { bubbles: true }))
    await flush()
    ;(byId(host, 'search-hit') as HTMLButtonElement).click()
    await flush()
    expect(host.querySelector('[data-testid="crumb-room"]')?.textContent).toBe('平台组')
    expect(dialogHidden(host)).toBe(false)
    expect(localStorage.getItem(PREFS)).toBeNull()
    // 需要你条目（Alice 的工具审批 ap-1 属于平台组）
    await backToTown()
    await openRoom(host)
    ;(byId(host, 'chat-dialog-toggle') as HTMLButtonElement).click()
    await flush()
    await backToTown()
    ;(byId(host, 'open-needsyou') as HTMLButtonElement).click()
    await flush()
    // 需要你的第一节是 Bob 的提问（跳客服组）：这里选审批那一节（Alice 的工具审批属于平台组）
    ;(host.querySelector('[data-testid="needsyou-panel"] [data-kind="approval"] [data-testid="needsyou-item"]') as HTMLButtonElement).click()
    await flush()
    expect(host.querySelector('[data-testid="crumb-room"]')?.textContent).toBe('平台组')
    expect(dialogHidden(host)).toBe(false)
    expect(localStorage.getItem(PREFS)).toBeNull()
    // 提醒横幅（上一步已在平台组）：先收起对话框，回小镇全景后点横幅打开
    ;(byId(host, 'chat-dialog-toggle') as HTMLButtonElement).click()
    await flush()
    await backToTown()
    shellControl()?.pushNotice({ seq: 91, time: 0, botId: 'bot-alice', name: 'Alice', kind: 'message', roomId: 'room-1', text: 'hello' })
    await flush()
    ;(host.querySelector('[data-testid="notice-banner"]') as HTMLButtonElement).click()
    await flush()
    expect(host.querySelector('[data-testid="crumb-room"]')?.textContent).toBe('平台组')
    expect(dialogHidden(host)).toBe(false)
    expect(localStorage.getItem(PREFS)).toBeNull()
    // 成员名：先收起 Alice 的私聊，回平台组后从成员页签点 Alice → Alice 的聊天是展开的
    await openBotChat(host)
    ;(byId(host, 'chat-dialog-toggle') as HTMLButtonElement).click()
    await flush()
    expect(localStorage.getItem(PREFS)).toBe('{"bot-alice":true}')
    await backToTown()
    await openRoom(host)
    expect(dialogHidden(host)).toBe(false)
    await openBotChat(host)
    expect(host.querySelector('.pixel-chat-dialog__title')?.textContent).toBe('Alice')
    expect(dialogHidden(host)).toBe(false)
    expect(localStorage.getItem(PREFS)).toBeNull()
  })

  it('审批浮层（架构师裁定 A）：有待处理卡时停在右侧浮动列顶、对话框上方（同列同宽），在对话框之外，不随对话框收起而隐藏；无待处理时不渲染空壳', async () => {
    const host = mount()
    await openRoom(host) // 平台组有 Alice 的工具审批 ap-1
    const dock = byId(host, 'approval-dock')
    expect(dock).not.toBeNull()
    expect(dock?.classList.contains('pixel-floating-panel')).toBe(true)
    expect(dock?.classList.contains('pixel-floating-panel--dock')).toBe(true)
    // 在右侧浮动列里（外层 chat-placeholder）、对话框（chat-dialog）之外：列顶的审批浮层承载区
    expect(dock?.closest('[data-testid="chat-placeholder"]')).not.toBeNull()
    expect(dock?.parentElement?.classList.contains('pixel-chat-dialog__dock')).toBe(true)
    expect(dock?.closest('[data-testid="chat-dialog"]')).toBeNull()
    expect(byId(host, 'approval-ap-1')).not.toBeNull()
    ;(byId(host, 'chat-dialog-toggle') as HTMLButtonElement).click()
    await flush()
    expect(dialogHidden(host)).toBe(true)
    expect(byId(host, 'approval-dock')).not.toBeNull()
    expect(byId(host, 'approval-dock')?.closest('[hidden]')).toBeNull()
    expect(byId(host, 'approval-ap-1')).not.toBeNull()
    // 没有待处理项：不渲染空壳
    const quiet = mount({ team: { ...team, work: { approvals: [] }, userQuestions: {} } })
    await openRoom(quiet)
    expect(byId(quiet, 'approval-dock')).toBeNull()
  })

  it('成员页签：在对话框体内切换显示成员列表与管理入口；ChatPanel 始终挂载（只是隐藏），输入草稿不丢；对象入口打开居中浮层', async () => {
    const host = mount()
    await openRoom(host)
    const input = byId(host, 'chat-input') as HTMLInputElement
    input.value = 'draft message'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await flush()
    expect(host.querySelector('.pixel-floor__members')).toBeNull()
    await openMembersTab(host)
    expect(byId(host, 'chat-dialog-tab-members')?.getAttribute('aria-selected')).toBe('true')
    expect(byId(host, 'chat-dialog-tab-chat')?.getAttribute('aria-selected')).toBe('false')
    const members = host.querySelector('.pixel-floor__members')
    expect(members?.textContent).toContain('Alice')
    expect(members?.getAttribute('aria-label')).toBe('平台组 的成员列表')
    for (const testid of ['member-manage-bots', 'member-manage-agents', 'member-manage-memory']) expect(byId(host, testid), testid).not.toBeNull()
    expect(host.querySelector('.pixel-chat-dialog__chat')?.hasAttribute('hidden')).toBe(true)
    expect(byId(host, 'chat-input')).toBe(input)
    expect(input.value).toBe('draft message')
    ;(byId(host, 'chat-dialog-tab-chat') as HTMLButtonElement).click()
    await flush()
    expect(host.querySelector('.pixel-chat-dialog__chat')?.hasAttribute('hidden')).toBe(false)
    expect(host.querySelector('.pixel-floor__members')).toBeNull()
    expect(byId(host, 'chat-input')).toBe(input)
    expect(input.value).toBe('draft message')
    // 对象入口：房间对象面板是场景上方的居中浮层，聊天与审批都还在
    ;(byId(host, 'open-todos') as HTMLButtonElement).click()
    await flush()
    expect(host.querySelector('[data-testid="room-objects-panel"]')?.closest('.pixel-floating-panel--center')).not.toBeNull()
    expect(byId(host, 'chat-input')).toBe(input)
    expect(byId(host, 'approval-dock')).not.toBeNull()
  })

  it('焦点契约：浮层打开时焦点进入，Escape 或关闭按钮后回到触发元素；触发元素在收起的对话框里时回贴边把手', async () => {
    const host = mount()
    await flush()
    const search = byId(host, 'open-search') as HTMLButtonElement
    search.focus()
    search.click()
    await flush()
    expect(byId(host, 'search-panel')).not.toBeNull()
    expect(document.activeElement).toBe(byId(host, 'search-input'))
    key('Escape')
    await flush()
    expect(byId(host, 'search-panel')).toBeNull()
    expect(document.activeElement).toBe(search)
    await openRoom(host)
    const board = byId(host, 'open-board') as HTMLButtonElement
    board.focus()
    board.click()
    await flush()
    expect(byId(host, 'room-objects-panel')).not.toBeNull()
    expect((document.activeElement as HTMLElement).dataset.testid).toBe('tab-board')
    key('Escape')
    await flush()
    expect(byId(host, 'room-objects-panel')).toBeNull()
    expect(document.activeElement).toBe(board)
    // 面板开着时收起对话框：触发元素（收起的对话框里的入口）不可见 → 关面板后回贴边把手
    board.click()
    await flush()
    key('D', { ctrlKey: true, shiftKey: true })
    await flush()
    expect(dialogHidden(host)).toBe(true)
    ;(byId(host, 'room-objects-close') as HTMLButtonElement).click()
    await flush()
    expect(byId(host, 'room-objects-panel')).toBeNull()
    expect(document.activeElement).toBe(byId(host, 'chat-dialog-handle'))
  })
  it('同值头像：团队数据每次推送都是新对象——头像值不变时不重取 avatar 端点、图片一直显示（应答迟到期间 img 也不消失）、坏图的失败状态不被重置；头像值变了才重取', async () => {
    const prev = window.dshPixel
    const pending = new Map<string, (value: unknown) => void>()
    // 桩拦下全部端点：ChatPanel 的 room-chat / chat 也经它发出，所以只数 avatar 调用（avatarCalls）
    const call = vi.fn((_endpoint: string, payload: { botId?: string }) => new Promise<unknown>((resolve) => { if (_endpoint === 'avatar' && payload.botId !== undefined) pending.set(String(payload.botId), resolve) }))
    const avatarCalls = (): unknown[][] => call.mock.calls.filter((c) => c[0] === 'avatar')
    window.dshPixel = { call } as unknown as typeof window.dshPixel
    const BROKEN = 'data:image/png;base64,AAAA'
    try {
      // Alice 用 imageRef（经端点取图），Bob 用一张解不出图的 data:image（加载失败回退）
      const withAvatars = (revision: number, aliceRef = 'ref-alice') => ({
        ...team,
        revision,
        rooms: [{ ...team.rooms[0], members: ['bot-alice', 'bot-bob'] }, ...team.rooms.slice(1)],
        bots: [{ ...team.bots[0], avatar: { imageRef: aliceRef } }, { ...team.bots[1], avatar: { image: BROKEN } }]
      })
      const push = async (next: ReturnType<typeof withAvatars>): Promise<void> => {
        render(<Shell lang="zh" platform="linux" team={next} online={true} atlas={atlas} spec={spec} />, host)
        await flush()
      }
      const host = mount({ team: withAvatars(1) })
      await openRoom(host)
      await openBotChat(host)
      expect(avatarCalls()).toHaveLength(1)
      expect(avatarCalls()).toContainEqual(['avatar', { botId: 'bot-alice' }])
      // 同值新对象连推 3 次、应答还没回来：端点不被重复调用，也没有闪回像素头
      for (const revision of [2, 3, 4]) await push(withAvatars(revision))
      expect(avatarCalls()).toHaveLength(1)
      pending.get('bot-alice')?.({ ok: true, value: { image: PNG } })
      await flush()
      expect(host.querySelector('img.pixel-chat-dialog__avatar')?.getAttribute('src')).toBe(PNG)
      // 图片显示后再推送同值新对象：图片一直在、不重取
      await push(withAvatars(5))
      expect(avatarCalls()).toHaveLength(1)
      expect(host.querySelector('img.pixel-chat-dialog__avatar')?.getAttribute('src')).toBe(PNG)
      expect(host.querySelector('canvas.pixel-chat-dialog__avatar')).toBeNull()
      // 头像值变了（另一个 imageRef）才重取
      await push(withAvatars(6, 'ref-alice-2'))
      expect(avatarCalls()).toHaveLength(2)
      expect(avatarCalls().at(-1)).toEqual(['avatar', { botId: 'bot-alice' }])
      // 坏图：加载失败回退像素头部帧后，同值新对象重渲染不重置失败状态——不会再次出现 img，也不会反复加载
      ;(byId(host, 'crumb-overview') as HTMLButtonElement).click()
      await flush()
      await openRoom(host)
      await openBotChatNamed(host, 'Bob')
      const bad = host.querySelector('img.pixel-chat-dialog__avatar')
      expect(bad?.getAttribute('src')).toBe(BROKEN)
      bad?.dispatchEvent(new Event('error'))
      await flush()
      expect(host.querySelector('img.pixel-chat-dialog__avatar')).toBeNull()
      expect(host.querySelector('canvas.pixel-chat-dialog__avatar')?.getAttribute('aria-label')).toBe('Bob 的头像')
      for (const revision of [7, 8]) await push(withAvatars(revision))
      expect(host.querySelector('img.pixel-chat-dialog__avatar')).toBeNull()
      expect(host.querySelector('canvas.pixel-chat-dialog__avatar')?.getAttribute('aria-label')).toBe('Bob 的头像')
      expect(avatarCalls()).toHaveLength(2)
    } finally {
      window.dshPixel = prev
    }
  })

  it('迟到：先切到 Bob，再让 Alice 的 imageRef 应答迟到返回——不覆盖 Bob 的头像、不多发请求', async () => {
    const prev = window.dshPixel
    const pending = new Map<string, (value: unknown) => void>()
    // 桩拦下全部端点：ChatPanel 的 room-chat / chat 也经它发出，所以只数 avatar 调用（avatarCalls）
    const call = vi.fn((_endpoint: string, payload: { botId?: string }) => new Promise<unknown>((resolve) => { if (_endpoint === 'avatar' && payload.botId !== undefined) pending.set(String(payload.botId), resolve) }))
    const avatarCalls = (): unknown[][] => call.mock.calls.filter((c) => c[0] === 'avatar')
    window.dshPixel = { call } as unknown as typeof window.dshPixel
    try {
      const PNG_BOB = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8DwDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
      const teamLate = { ...team, rooms: [{ ...team.rooms[0], members: ['bot-alice', 'bot-bob'] }, ...team.rooms.slice(1)], bots: [{ ...team.bots[0], avatar: { imageRef: 'ref-alice' } }, { ...team.bots[1], avatar: { imageRef: 'ref-bob' } }] }
      const host = mount({ team: teamLate })
      await openRoom(host)
      await openBotChat(host)
      expect(avatarCalls()).toHaveLength(1)
      // Alice 的应答还没回来就直接切到 Bob：在 Alice 的私聊里经搜索打开 Bob（不经过小镇全景，DialogAvatar 不卸载，
      // 迟到的应答真的会落到同一个组件实例上）
      ;(byId(host, 'open-search') as HTMLButtonElement).click()
      await flush()
      const search = byId(host, 'search-input') as HTMLInputElement
      search.value = 'Bob'
      search.dispatchEvent(new Event('input', { bubbles: true }))
      await flush()
      ;(byId(host, 'search-hit') as HTMLButtonElement).click()
      await flush()
      expect(host.querySelector('[data-testid="crumb-room"]')?.textContent).toBe('Bob')
      expect(avatarCalls()).toHaveLength(2)
      expect(avatarCalls().at(-1)).toEqual(['avatar', { botId: 'bot-bob' }])
      pending.get('bot-bob')?.({ ok: true, value: { image: PNG_BOB } })
      await flush()
      expect(host.querySelector('img.pixel-chat-dialog__avatar')?.getAttribute('src')).toBe(PNG_BOB)
      // Alice 的迟到应答这时才到：丢弃，不写进 Bob 的头像
      pending.get('bot-alice')?.({ ok: true, value: { image: PNG } })
      await flush()
      expect(host.querySelector('img.pixel-chat-dialog__avatar')?.getAttribute('src')).toBe(PNG_BOB)
      expect(host.querySelector('.pixel-chat-dialog__title')?.textContent).toBe('Bob')
      expect(avatarCalls()).toHaveLength(2)
    } finally {
      window.dshPixel = prev
    }
  })

})

// 建筑内部场景内的只读信息面板（electron-office-inworld-info t2，规格 pixel-office-inworld-info）：DOM 文字叠层的渲染、条目与数据属性、
// 与气泡层的先后、定位方式、无交互元素、English 文案、缺失字段降级、缩放摘要与避让。面板几何与位图图形由 inworld-info.test 与
// inworld-info.render.test 覆盖；这里只验接线。
describe('Shell > 建筑内部场景内的只读信息面板（electron-office-inworld-info）', () => {
  type Bot = Partial<SceneBot> & { botId: string }
  // 标准双人房：包围盒 (1,0) 7×8、内部 (2,1) 5×6、门 (4,7)、工位 (3,2) 与 (5,2)
  const ROOM = {
    roomId: 'room-1',
    x: 1,
    y: 0,
    width: 7,
    height: 8,
    interior: { x: 2, y: 1, width: 5, height: 6 },
    door: { x: 4, y: 7 },
    seats: [
      { botId: 'bot-alice', x: 3, y: 2 },
      { botId: 'bot-bob', x: 5, y: 2 }
    ]
  }
  const quietTeam = { ...team, prefs: { motion: 'quiet' } }
  const infoRoom = {
    ...team.rooms[0],
    members: ['bot-alice', 'bot-bob'],
    tasks: {
      t1: { id: 't1', botId: 'bot-alice', goal: 'Write docs', status: 'active', startedAt: 1 },
      t2: { id: 't2', botId: 'bot-bob', goal: 'Review PR', status: 'review', startedAt: 2 },
      t3: { id: 't3', botId: 'bot-alice', goal: 'Fix build', status: 'blocked', startedAt: 3 },
      t4: { id: 't4', botId: 'bot-bob', goal: 'Ship release', status: 'active', startedAt: 4 }
    },
    todos: [
      { id: 'd1', text: 'done item', done: true, createdAt: 1 },
      { id: 'o1', text: 'open item', done: false, createdAt: 2 }
    ],
    goal: { title: 'Ship', status: 'active', current: 's2', stages: [{ id: 's1', title: 'Design', status: 'done' }, { id: 's2', title: 'Build', status: 'active' }] }
  }
  const infoTeam = {
    ...quietTeam,
    rooms: [infoRoom, team.rooms[1]],
    // bot-alice 在房间条目里是 cargo、work.bots 里是 bash：房间条目优先；bot-bob 只在 work.bots 有 git：回退取得
    work: { ...team.work, rooms: { 'room-1': [{ botId: 'bot-alice', tool: 'cargo' }] }, bots: { 'bot-alice': { tool: 'bash' }, 'bot-bob': { tool: 'git' } } }
  }
  const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
  /** 场景替身：Alice、Bob 坐在房间里，extra 是站到别处的小人（如访客）。 */
  function useInworldScene(extra: Bot[] = []): void {
    const bots: Bot[] = [{ botId: 'bot-alice', cell: { x: 3, y: 2 } }, { botId: 'bot-bob', cell: { x: 5, y: 2 } }, ...extra]
    sceneStub.impl = (_previous, tick) =>
      ({
        ...scene,
        tick,
        layouts: new Map([['sec-a', { floorId: 'sec-a', width: 16, height: 9, rooms: [ROOM] }]]),
        bots: bots.map(({ botId, ...rest }) => ({
          botId,
          floorId: 'sec-a',
          cell: { x: 1, y: 1 },
          facing: 'down',
          status: 'idle',
          moving: false,
          speaking: false,
          targetCell: null,
          waitTicks: 0,
          doneSeen: new Map<string, number>(),
          homeRoomId: null,
          currentRoomId: null,
          memberRoomIds: [],
          ...rest
        })),
        agents: []
      }) as unknown as Scene
  }
  const layerOf = (host: HTMLElement): HTMLElement => host.querySelector('[data-testid="inworld-layer"]') as HTMLElement
  const panelsOf = (host: HTMLElement): HTMLElement[] => [...host.querySelectorAll<HTMLElement>('[data-panel-id]')]
  const panelOf = (host: HTMLElement, testid: string, botId?: string): HTMLElement => {
    const found = [...host.querySelectorAll<HTMLElement>(`[data-testid="${testid}"]`)].find((el) => botId === undefined || el.dataset.botId === botId)
    if (found === undefined) throw new Error(`missing ${testid}${botId === undefined ? '' : ` of ${botId}`}`)
    return found
  }
  const rowsOf = (el: HTMLElement): HTMLElement[] => [...el.querySelectorAll<HTMLElement>(':scope > .pixel-inworld__row')]
  const draws = (): DrawFloorInput[] => vi.mocked(drawFloor).mock.calls.map((c) => c[0])
  async function openRoomView(host: HTMLElement): Promise<void> {
    ;(host.querySelector('[data-testid="room-cell"]') as HTMLButtonElement).click()
    await flush()
    await wait(60)
  }
  async function rerender(host: HTMLElement, nextTeam: Record<string, unknown>, lang: 'zh' | 'en'): Promise<void> {
    render(<Shell lang={lang} platform="linux" team={nextTeam as never} online={true} atlas={atlas} spec={spec} />, host)
    await flush()
    await wait(60)
  }
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('房间内部：四类面板带可读名称、条目 testid 与数据属性；文本是数据加状态文字；工具取房间条目、缺失回退 work.bots', async () => {
    useInworldScene()
    stubStageSize(1280, 720)
    const host = mount({ team: infoTeam })
    await openRoomView(host)
    expect(host.querySelector('main')?.getAttribute('data-level')).toBe('room')
    const layer = layerOf(host)
    expect(layer.getAttribute('class')).toBe('pixel-inworld')
    expect(panelsOf(host).map((el) => [el.dataset.testid, el.dataset.panelId])).toEqual([
      ['inworld-whiteboard', 'whiteboard'],
      ['inworld-sticky-wall', 'sticky-wall'],
      ['inworld-goal-bar', 'goal-bar'],
      ['inworld-monitor', 'monitor:bot-alice'],
      ['inworld-monitor', 'monitor:bot-bob']
    ])
    // 白板：3 条任务卡（startedAt 升序）与溢出 +1；状态文字与数据拼在一行，可读名称经 I18n
    const whiteboard = panelOf(host, 'inworld-whiteboard')
    expect(whiteboard.getAttribute('role')).toBe('group')
    expect(whiteboard.getAttribute('aria-label')).toBe('白板任务')
    expect([whiteboard.dataset.count, whiteboard.dataset.overflow, whiteboard.dataset.compact, whiteboard.dataset.textVisible]).toEqual(['3', '1', 'false', 'true'])
    const cards = [...whiteboard.querySelectorAll<HTMLElement>('[data-testid="inworld-task-card"]')]
    expect(cards.map((el) => [el.dataset.status, el.textContent])).toEqual([
      ['active', 'Write docs · 进行中'],
      ['review', 'Review PR · 待复核'],
      ['blocked', 'Fix build · 受阻']
    ])
    expect(cards[0]?.getAttribute('role')).toBe('note')
    expect(cards[0]?.getAttribute('aria-label')).toBe('任务：Write docs（进行中）')
    const overflow = whiteboard.querySelector<HTMLElement>('[data-testid="inworld-task-overflow"]')
    expect([overflow?.dataset.overflow, overflow?.textContent, overflow?.getAttribute('aria-label')]).toEqual(['1', '+1', '还有 1 项任务'])
    // 便签墙：未完成在前；勾选状态同时以形状（位图）与文字表达
    const sticky = panelOf(host, 'inworld-sticky-wall')
    expect([...sticky.querySelectorAll<HTMLElement>('[data-testid="inworld-todo"]')].map((el) => [el.dataset.done, el.textContent])).toEqual([
      ['false', 'open item · 未完成'],
      ['true', 'done item · 已完成']
    ])
    // 目标条：标题 + 已完成/总数 + 当前阶段
    const goalBar = panelOf(host, 'inworld-goal-bar')
    expect([goalBar.querySelector<HTMLElement>('[data-testid="inworld-goal-title"]')?.textContent]).toEqual(['Ship'])
    const progress = goalBar.querySelector<HTMLElement>('[data-testid="inworld-goal-progress"]')
    expect([progress?.dataset.done, progress?.dataset.total, progress?.dataset.current, progress?.textContent]).toEqual(['1', '2', '1', '1/2 · Build'])
    // 显示器：bot-alice 取房间条目的 cargo（不是 work.bots 的 bash），bot-bob 回退取得 git
    const alice = panelOf(host, 'inworld-monitor', 'bot-alice')
    expect([alice.dataset.tool, rowsOf(alice).map((el) => el.textContent), rowsOf(alice)[0]?.getAttribute('aria-label')]).toEqual(['cargo', ['cargo'], '正在使用的工具：cargo'])
    expect(rowsOf(panelOf(host, 'inworld-monitor', 'bot-bob')).map((el) => [el.dataset.tool, el.textContent])).toEqual([['git', 'git']])
    // 面板把图形层交给 drawFloor（位图里画面板底与形状）
    const last = draws()[draws().length - 1]
    expect(last?.inworld?.marks.length ?? 0).toBeGreaterThan(0)
  })

  it('叠层排在气泡与名字标签之下（DOM 顺序在 floor-overlays 之前）；位置按镜头帧写 left / top / width / height', async () => {
    useInworldScene()
    stubStageSize(1280, 720)
    const host = mount({ team: infoTeam })
    await openRoomView(host)
    const layer = layerOf(host)
    const overlays = host.querySelector('[data-testid="floor-overlays"]') as HTMLElement
    expect(layer.compareDocumentPosition(overlays) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0)
    // 热区按钮层也在信息层之后：热区照常可点
    const hits = host.querySelector('.pixel-floor__hits') as HTMLElement
    expect(layer.compareDocumentPosition(hits) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0)
    // 房间取景 4 倍、镜头 (−42, −42)：对话框列让出右侧 368px 后，房间包围盒 (16,0) 112×128 源像素在 912 宽的可用区居中
    // （左边距 232 CSS 像素 → camera.x = 16 − 232/4）。白板 (32,16) 16×32 源像素 → (296, 232) 64×128
    const whiteboard = panelOf(host, 'inworld-whiteboard')
    expect([whiteboard.style.left, whiteboard.style.top, whiteboard.style.width, whiteboard.style.height]).toEqual(['296px', '232px', '64px', '128px'])
    const goalBar = panelOf(host, 'inworld-goal-bar')
    expect([goalBar.style.left, goalBar.style.width]).toEqual(['424px', '64px'])
    // 显示器面板在显示器正下方一格行内：(4,3) 显示器 → 面板 (64,64) 16×12 → (424, 424) 64×48
    const monitor = panelOf(host, 'inworld-monitor', 'bot-alice')
    expect([monitor.style.left, monitor.style.top, monitor.style.width, monitor.style.height]).toEqual(['424px', '424px', '64px', '48px'])
    // 行按比例排在面板内：白板 3 条任务 + 溢出行 → 4 行，各占面板文字区（30 源像素）的 1/4，从形状右侧 9 源像素处起
    const rows = rowsOf(whiteboard)
    expect(rows).toHaveLength(4)
    expect(rows[0]?.style.height).toBe(`${(7.5 / 32) * 100}%`)
    expect(rows[0]?.style.left).toBe(`${(9 / 16) * 100}%`)
    expect(rows[1]?.style.top).toBe(`${(1 + 7.5) / 32 * 100}%`)
  })

  it('叠层没有按钮、输入、链接或可聚焦元素，不进 Tab 顺序；既有白板 / 便签墙 / 目标条 / 小人热区照常可点', async () => {
    useInworldScene()
    stubStageSize(1280, 720)
    const host = mount({ team: infoTeam })
    await openRoomView(host)
    const layer = layerOf(host)
    expect(layer.querySelectorAll('button, a, input, select, textarea, [tabindex]')).toHaveLength(0)
    expect(panelsOf(host).every((el) => el.getAttribute('class') === 'pixel-inworld__panel')).toBe(true)
    const hitKinds = [...host.querySelectorAll<HTMLElement>('[data-testid="scene-hit-target"]')].map((b) => `${b.dataset.hitKind}:${b.dataset.targetId}`)
    expect(hitKinds).toEqual(expect.arrayContaining(['whiteboard:whiteboard', 'sticky-wall:sticky-wall', 'goal-bar:goal-bar', 'bot:bot-alice', 'bot:bot-bob']))
    // 点白板热区仍打开任务看板（既有完整面板）
    ;(host.querySelector('[data-testid="scene-hit-target"][data-hit-kind="whiteboard"]') as HTMLButtonElement).click()
    await flush()
    expect(host.querySelector('[data-testid="room-objects-panel"]')).not.toBeNull()
  })

  it('English：面板可读名称与状态文字是英文，数据原样；切换语言后文字按新语言重建', async () => {
    useInworldScene()
    stubStageSize(1280, 720)
    const host = mount({ team: infoTeam, lang: 'en' })
    await openRoomView(host)
    expect(panelOf(host, 'inworld-whiteboard').getAttribute('aria-label')).toBe('Whiteboard tasks')
    expect([...panelOf(host, 'inworld-whiteboard').querySelectorAll<HTMLElement>('[data-testid="inworld-task-card"]')].map((el) => el.textContent)).toEqual([
      'Write docs · Active',
      'Review PR · Review',
      'Fix build · Blocked'
    ])
    expect(panelOf(host, 'inworld-sticky-wall').querySelector<HTMLElement>('[data-testid="inworld-todo"]')?.textContent).toBe('open item · Open')
    expect(panelOf(host, 'inworld-goal-bar').querySelector<HTMLElement>('[data-testid="inworld-goal-progress"]')?.textContent).toBe('1/2 · Build')
    expect(panelOf(host, 'inworld-monitor', 'bot-alice').getAttribute('aria-label')).toBe('Monitor tool')
    expect(rowsOf(panelOf(host, 'inworld-monitor', 'bot-alice'))[0]?.getAttribute('aria-label')).toBe('Tool in use: cargo')
    // 切回中文：数据签名没变，文字仍要按新语言重建
    await rerender(host, infoTeam, 'zh')
    expect(panelOf(host, 'inworld-whiteboard').getAttribute('aria-label')).toBe('白板任务')
    expect(panelOf(host, 'inworld-whiteboard').querySelector<HTMLElement>('[data-testid="inworld-task-card"]')?.textContent).toBe('Write docs · 进行中')
  })

  it('字段缺失或为空不渲染对应面板，不影响其它面板；小镇全景不渲染任何面板', async () => {
    useInworldScene()
    stubStageSize(1280, 720)
    const bare = { ...quietTeam, rooms: [{ ...team.rooms[0], members: ['bot-alice', 'bot-bob'] }, team.rooms[1]], work: {} }
    const host = mount({ team: bare })
    // 小镇全景：层常驻但没有面板
    expect(panelsOf(host)).toHaveLength(0)
    await openRoomView(host)
    expect(panelsOf(host)).toHaveLength(0)
    // 只有群目标：只出目标条
    await rerender(host, { ...bare, rooms: [{ ...bare.rooms[0], goal: infoRoom.goal }, team.rooms[1]] }, 'zh')
    expect(panelsOf(host).map((el) => el.dataset.testid)).toEqual(['inworld-goal-bar'])
    // 空集合不画空态面板；任务目标为空的任务不显示
    await rerender(host, { ...bare, rooms: [{ ...bare.rooms[0], tasks: { t1: { id: 't1', goal: '   ', status: 'active', startedAt: 1 } }, todos: [] }, team.rooms[1]] }, 'zh')
    expect(panelsOf(host)).toHaveLength(0)
  })

  it('镜头缩放较小：每面板只显示一行摘要（data-compact="true"），数据属性仍在', async () => {
    useInworldScene()
    stubStageSize(520, 300)
    const host = mount({ team: infoTeam })
    await openRoomView(host)
    const whiteboard = panelOf(host, 'inworld-whiteboard')
    expect(whiteboard.dataset.compact).toBe('true')
    expect(panelsOf(host).every((el) => el.dataset.compact === 'true' && rowsOf(el).length === 1)).toBe(true)
    expect(rowsOf(whiteboard)[0]?.textContent).toBe('4 项任务')
    expect([whiteboard.dataset.count, whiteboard.dataset.overflow]).toEqual(['3', '1'])
    expect(rowsOf(panelOf(host, 'inworld-goal-bar'))[0]?.textContent).toBe('1/2')
    expect(rowsOf(panelOf(host, 'inworld-monitor', 'bot-alice'))[0]?.textContent).toBe('cargo')
  })

  it('小人站进面板列（访客坐在白板格）时该面板只留位图图形、不渲染文字；其它面板照常', async () => {
    useInworldScene([{ botId: 'bot-v', cell: { x: 2, y: 1 } }])
    stubStageSize(1280, 720)
    const host = mount({ team: infoTeam })
    await openRoomView(host)
    const whiteboard = panelOf(host, 'inworld-whiteboard')
    expect([whiteboard.dataset.textVisible, rowsOf(whiteboard).length]).toEqual(['false', 0])
    // 面板元素仍在，位图里的面板图形照常交给 drawFloor
    expect(draws()[draws().length - 1]?.inworld?.marks.some((mark) => mark.slot === 'panel' || mark.slot === 'monitorPanel')).toBe(true)
    expect(panelOf(host, 'inworld-sticky-wall').dataset.textVisible).toBe('true')
    expect(rowsOf(panelOf(host, 'inworld-sticky-wall'))).toHaveLength(2)
    expect(panelOf(host, 'inworld-goal-bar').dataset.textVisible).toBe('true')
  })

  it('任务、待办、目标与工具文本只进 DOM：不写入本机存储', async () => {
    useInworldScene()
    stubStageSize(1280, 720)
    const host = mount({ team: infoTeam })
    await openRoomView(host)
    expect(rowsOf(panelOf(host, 'inworld-whiteboard')).length).toBe(4)
    const dataTexts = ['Write docs', 'open item', 'Ship', 'cargo', 'Design']
    for (const store of [window.localStorage, window.sessionStorage]) {
      const dump = JSON.stringify(Object.keys(store).map((key) => [key, store.getItem(key)]))
      for (const text of dataTexts) expect(dump.includes(text)).toBe(false)
    }
  })

})

// ── 玩家化身（electron-office-player-avatar）────────────────────────────────────────
// 用仓库根的真实图集与场景规格建真实场景（布局带广场、房间包围盒与门格），drawTown / drawFloor 仍是记录入参的桩：
// 经绘制入参里的 avatar 断言化身画在哪、有没有画；经 window.dshPixel 替身断言读取与保存；点击 / 拖拽 / 按键走真实的 DOM 事件。
describe('Shell > 玩家化身（electron-office-player-avatar）', () => {
  const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
  let realSpec: SceneSpec
  let realAtlas: Atlas
  let realBuild: typeof import('../../main/scene/scene').buildScene
  beforeAll(async () => {
    // happy-dom 下 import.meta.url 不是 file 协议：按 vitest 的工作目录（仓库根）读真实文件
    const fs = (await import('node:fs' as string)) as { readFileSync(path: string): Uint8Array }
    const text = (path: string): string => new TextDecoder().decode(fs.readFileSync(path))
    realSpec = parseSceneSpec(text('testdata/pixel-office/scene-spec.json'))
    realAtlas = parseAtlas(JSON.parse(text('assets/pixel/generated/frames.json')) as unknown, fs.readFileSync('assets/pixel/generated/atlas.bin'))
    realBuild = (await vi.importActual<typeof import('../../main/scene/scene')>('../../main/scene/scene')).buildScene
  })
  const api = { getAvatarState: vi.fn<() => Promise<unknown>>(), saveAvatarState: vi.fn<(state: unknown) => Promise<boolean>>(), markRead: vi.fn<(chatId: string) => Promise<void>>() }
  beforeEach(() => {
    api.getAvatarState.mockReset().mockResolvedValue(null)
    api.saveAvatarState.mockReset().mockResolvedValue(true)
    api.markRead.mockReset().mockResolvedValue()
    window.dshPixel = api as unknown as typeof window.dshPixel
    stubStageSize(1280, 720)
    drawCalls.mockClear()
  })
  afterEach(() => {
    delete (window as { dshPixel?: unknown }).dshPixel
    // 小镇日报（pixel-town-daily-news）的已读键按主机记在本机 localStorage：不让上一个用例的已读态带给后面的挂载
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i)
      if (key !== null && key.startsWith(DAILY_READ_STORAGE_PREFIX)) localStorage.removeItem(key)
    }
  })
  /** 用真实场景管线替身建场景（团队快照 → 带广场 / 建筑 / 门格的布局）。 */
  const useRealScene = (payload: unknown): void => {
    sceneStub.impl = (previous, tick) => realBuild(realSpec, realAtlas, payload, null, previous as never, tick)
  }
  const buildFor = (payload: unknown): { layout: FloorLayout; bots: { botId: string; cell: Cell | null }[] } => {
    const built = realBuild(realSpec, realAtlas, payload, null, null, 0)
    const layout = built.layouts.values().next().value as FloorLayout
    return { layout, bots: built.bots.map((b) => ({ botId: b.botId, cell: b.cell })) }
  }
  const spawn = (layout: FloorLayout): Cell => ({ x: layout.openArea.x + Math.floor((layout.openArea.width - 1) / 2), y: layout.openArea.y + Math.floor((layout.openArea.height - 1) / 2) })
  /** 广场中心旁第一个可走的格（点击 / 按键的目标）。 */
  const walkableNear = (layout: FloorLayout, from: Cell): Cell => {
    for (const cell of [{ x: from.x + 1, y: from.y }, { x: from.x - 1, y: from.y }, { x: from.x, y: from.y + 1 }, { x: from.x, y: from.y - 1 }]) {
      if (isWalkable(layout, cell.x, cell.y)) return cell
    }
    throw new Error('广场中心旁没有可走格')
  }
  /** 村民下方那格（不可走时取任意一格既可走、又不与公告栏两格相邻的邻格）。 */
  const belowNear = (layout: FloorLayout, from: Cell): Cell => {
    const board = bulletinBoardCells(layout)
    const nearBoard = (cell: Cell): boolean => board.some((at) => Math.abs(at.x - cell.x) + Math.abs(at.y - cell.y) <= 1)
    const candidates = [{ x: from.x, y: from.y + 1 }, { x: from.x - 1, y: from.y }, { x: from.x + 1, y: from.y }, { x: from.x, y: from.y - 1 }]
    const found = candidates.find((cell) => isWalkable(layout, cell.x, cell.y) && !nearBoard(cell))
    if (found === undefined) throw new Error('村民旁没有不与公告栏相邻的可走格')
    return found
  }
  type Drawn = DrawFloorInput & { avatar?: AvatarDrawState | null }
  const draws = (): Drawn[] => (drawCalls.mock.calls as unknown as [Drawn][]).map((c) => c[0])
  const lastDraw = (): Drawn => draws()[draws().length - 1]!
  const lastTownDraw = (): Drawn => draws().filter((d) => d.floorId === undefined).at(-1)!
  const lastRoomDraw = (): Drawn => draws().filter((d) => d.floorId !== undefined).at(-1)!
  const canvasOf = (host: HTMLElement): HTMLCanvasElement => host.querySelector('canvas') as HTMLCanvasElement
  /** 世界格中心换算成画布上的 CSS 坐标（按最近一次绘制的视口：scrollX = frame.x × scale）。 */
  const clientOf = (cell: Cell): { x: number; y: number } => {
    const view = lastDraw().view
    const dpr = window.devicePixelRatio || 1
    return { x: ((cell.x + 0.5) * TILE_PX * view.scale - view.scrollX) / dpr, y: ((cell.y + 0.5) * TILE_PX * view.scale - view.scrollY) / dpr }
  }
  const clickCell = (host: HTMLElement, cell: Cell): void => {
    const { x, y } = clientOf(cell)
    canvasOf(host).dispatchEvent(new MouseEvent('click', { clientX: x, clientY: y, bubbles: true, cancelable: true }))
  }
  const key = (code: string, target: EventTarget = window): void => {
    target.dispatchEvent(new KeyboardEvent('keydown', { code, key: code, bubbles: true, cancelable: true }))
  }
  const hitOf = (host: HTMLElement, kind: string, id: string): HTMLButtonElement =>
    host.querySelector(`[data-testid="scene-hit-target"][data-hit-kind="${kind}"][data-target-id="${id}"]`) as HTMLButtonElement
  const mountReal = (payload: unknown, extra: Record<string, unknown> = {}): HTMLElement => {
    useRealScene(payload)
    return mount({ team: payload, atlas: realAtlas, spec: realSpec, ...extra })
  }

  it('事件优先级：建筑热区优先（点击进入建筑内部、化身不动）；拖拽之后的 click 不触发化身穿行；画布短按才移动化身并保存', async () => {
    const host = mountReal(team)
    await flush()
    await wait(40)
    const { layout } = buildFor(team)
    const centre = spawn(layout)
    expect(api.getAvatarState).toHaveBeenCalledTimes(1)
    expect(api.getAvatarState.mock.calls[0]).toEqual([]) // 0 参
    expect(lastTownDraw().avatar?.cell).toEqual(centre)
    // 热区优先：点建筑热区进入建筑内部，化身不动、不保存
    hitOf(host, 'room', 'room-1').click()
    await flush()
    await wait(40)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(host.querySelector('[data-testid="floor-view"]')).not.toBeNull()
      }),
    )
    expect(host.querySelector('[data-testid="floor-view"]')).not.toBeNull()
    expect(api.saveAvatarState).not.toHaveBeenCalled()
    ;(host.querySelector('[data-testid="crumb-overview"]') as HTMLButtonElement).click()
    await flush()
    await wait(40)
    // 拖拽：越过阈值后释放，随后的 click 在捕获阶段被拦下，化身不动、不保存
    const canvas = canvasOf(host)
    const from = clientOf(centre)
    canvas.dispatchEvent(new MouseEvent('pointerdown', { clientX: from.x, clientY: from.y, button: 0, bubbles: true, cancelable: true }))
    canvas.dispatchEvent(new MouseEvent('pointermove', { clientX: from.x + 40, clientY: from.y, button: 0, bubbles: true, cancelable: true }))
    canvas.dispatchEvent(new MouseEvent('pointerup', { clientX: from.x + 40, clientY: from.y, button: 0, bubbles: true, cancelable: true }))
    clickCell(host, walkableNear(layout, centre))
    await flush()
    await wait(250)
    expect(lastTownDraw().avatar?.cell).toEqual(centre)
    expect(api.saveAvatarState).not.toHaveBeenCalled()
    // 画布短按：移到相邻可走格，走完保存一次 { cell, roomId }
    const target = walkableNear(layout, centre)
    clickCell(host, target)
    await flush()
    await wait(300)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(lastTownDraw().avatar).toMatchObject({ cell: target, moving: false, roomId: null })
        expect(api.saveAvatarState.mock.calls[0]![0]).toEqual({ cell: target, roomId: null })
      }),
    )
    expect(lastTownDraw().avatar).toMatchObject({ cell: target, moving: false, roomId: null })
    expect(api.saveAvatarState).toHaveBeenCalledTimes(1)
    expect(api.saveAvatarState.mock.calls[0]![0]).toEqual({ cell: target, roomId: null })
  })

  it('化身在 R1、用户看 R2：点击画布与按方向键都不动、不保存、导航不变；化身在室内而用户看小镇全景时按键不动且镜头不变', async () => {
    const { layout } = buildFor(team)
    const room1 = layout.rooms.find((box) => box.roomId === 'room-1')!
    const inside: Cell = { x: room1.interior.x + 2, y: room1.interior.y + room1.interior.height - 2 }
    api.getAvatarState.mockResolvedValue({ cell: inside, roomId: 'room-1' })
    const host = mountReal(team)
    await flush()
    await wait(40)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(host.querySelector('[data-testid="floor-view"]'), '恢复在建筑内时直接切到该建筑内部').not.toBeNull()
      }),
    )
    expect(host.querySelector('[data-testid="floor-view"]'), '恢复在建筑内时直接切到该建筑内部').not.toBeNull()
    ;(host.querySelector('[data-testid="crumb-overview"]') as HTMLButtonElement).click()
    await flush()
    await wait(350) // 回全景的镜头过渡落定
    // 全景：室内的化身不画在全景上；按键不动且镜头不变
    const before = lastTownDraw().view
    key('ArrowDown')
    key('KeyW')
    await flush()
    await wait(250)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        const still = lastTownDraw()
        expect(host.querySelector('[data-testid="overview"]')).not.toBeNull()
      }),
    )
    const still = lastTownDraw()
    expect(still.avatar == null).toBe(true) // 室内的化身不画在全景上
    expect(still.view).toEqual(before)
    expect(host.querySelector('[data-testid="overview"]')).not.toBeNull()
    expect(api.saveAvatarState).not.toHaveBeenCalled()
    // 进入 R2：化身在 R1，看 R2 时点击与按键都不动、不保存、导航不变
    hitOf(host, 'room', 'room-2').click()
    await flush()
    await wait(40)
    expect(lastRoomDraw().avatar == null).toBe(true) // 化身在 R1，看 R2 时不画
    clickCell(host, { x: room1.door.x, y: room1.door.y })
    key('ArrowDown')
    await flush()
    await wait(250)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(host.querySelector('[data-testid="floor-view"]')).not.toBeNull()
        expect(host.querySelector('[data-testid="chat-placeholder"]')?.getAttribute('aria-label') ?? '').toContain('客服组')
      }),
    )
    expect(host.querySelector('[data-testid="floor-view"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="chat-placeholder"]')?.getAttribute('aria-label') ?? '').toContain('客服组')
    expect(api.saveAvatarState).not.toHaveBeenCalled()
    // 回全景再进入 R1：化身仍在保存的格上（刚才在 R2 时的点击与按键都没动它）
    ;(host.querySelector('[data-testid="crumb-overview"]') as HTMLButtonElement).click()
    await flush()
    await wait(40)
    hitOf(host, 'room', 'room-1').click()
    await flush()
    await wait(40)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(lastRoomDraw().avatar).toMatchObject({ cell: inside, roomId: 'room-1', moving: false })
      }),
    )
    expect(lastRoomDraw().avatar).toMatchObject({ cell: inside, roomId: 'room-1', moving: false })
    // 在 R1 里按键：化身在当前取景里，照常走一格
    key('ArrowDown')
    await flush()
    await wait(300)
    expect(api.saveAvatarState).toHaveBeenCalledTimes(1)
    expect(lastRoomDraw().avatar?.moving).toBe(false)
  })

  it('提示与 Enter：站在开放区村民旁边时显示「对话」，Enter 打开该村民的聊天，化身不动', async () => {
    const openTeam = { ...team, sections: [team.sections[0]!], rooms: [team.rooms[0]!], bots: [team.bots[0]!, { ...team.bots[1]!, sectionId: null }] }
    const { layout, bots } = buildFor(openTeam)
    const bob = bots.find((b) => b.botId === 'bot-bob')!.cell!
    // 【适配理由：pixel-town-bulletin-board 起广场顶行居中两格是公告栏；村民右侧那格现在同时与上方的公告栏相邻，
//   相邻交互按空间序取上面那格，提示成了「查看公告栏」。原意「站在村民旁边显示对话」不变：改取村民下方那格（不与公告栏相邻）】
    const beside = belowNear(layout, bob)
    api.getAvatarState.mockResolvedValue({ cell: beside, roomId: null })
    const host = mountReal(openTeam)
    await flush()
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        const prompt = host.querySelector('[data-testid="avatar-prompt"]')
        expect(prompt?.textContent).toBe('对话')
        expect(prompt?.getAttribute('aria-hidden')).toBe('true')
      }),
    )
    const prompt = host.querySelector('[data-testid="avatar-prompt"]')
    expect(prompt?.textContent).toBe('对话')
    expect(prompt?.getAttribute('aria-hidden')).toBe('true')
    expect((prompt as HTMLElement | null)?.style.left ?? '').not.toBe('')
    key('Enter')
    await flush()
    await wait(40)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(host.querySelector('[data-testid="floor-view"]')).not.toBeNull()
        expect(host.querySelector('[data-testid="chat-placeholder"]')).not.toBeNull()
      }),
    )
    expect(host.querySelector('[data-testid="floor-view"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="chat-placeholder"]')).not.toBeNull()
    expect(api.saveAvatarState).not.toHaveBeenCalled()
  })

  it('静态态（motion 为 quiet）换格：点击可走格后化身直接出现在目标格并保存一次，没有中间格', async () => {
    const quiet = { ...team, prefs: { motion: 'quiet' } }
    const host = mountReal(quiet)
    await flush()
    await wait(40)
    const { layout } = buildFor(quiet)
    const centre = spawn(layout)
    const target = walkableNear(layout, centre)
    const drawnBefore = draws().length
    clickCell(host, target)
    await flush()
    await wait(40)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        const seen = draws().slice(drawnBefore).map((d) => d.avatar?.cell)
        expect(seen.length).toBeGreaterThan(0)
        expect(api.saveAvatarState.mock.calls[0]![0]).toEqual({ cell: target, roomId: null })
      }),
    )
    const seen = draws().slice(drawnBefore).map((d) => d.avatar?.cell)
    expect(seen.length).toBeGreaterThan(0)
    expect(seen.every((cell) => cell !== undefined && cell.x === target.x && cell.y === target.y)).toBe(true)
    expect(api.saveAvatarState).toHaveBeenCalledTimes(1)
    expect(api.saveAvatarState.mock.calls[0]![0]).toEqual({ cell: target, roomId: null })
  })

  it('先空团队后真实团队：就绪前只用广场中心、不读不存；真实团队到来后读一次并恢复建筑内的记录，中途不写广场中心', async () => {
    useRealScene(null)
    const host = document.createElement('div')
    document.body.appendChild(host)
    hosts.push(host)
    render(<Shell lang="zh" platform="linux" team={null} online={true} atlas={realAtlas} spec={realSpec} />, host)
    await flush()
    await wait(40)
    const { layout } = buildFor(team)
    expect(lastTownDraw().avatar?.cell).toEqual(spawn(buildFor(null).layout)) // 就绪前：当前（空团队）布局的广场中心
    expect(api.getAvatarState).not.toHaveBeenCalled()
    expect(api.saveAvatarState).not.toHaveBeenCalled()
    const room1 = layout.rooms.find((box) => box.roomId === 'room-1')!
    const inside: Cell = { x: room1.interior.x + 2, y: room1.interior.y + room1.interior.height - 2 }
    api.getAvatarState.mockResolvedValue({ cell: inside, roomId: 'room-1' })
    useRealScene(team)
    render(<Shell lang="zh" platform="linux" team={team} online={true} atlas={realAtlas} spec={realSpec} />, host)
    await flush()
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(host.querySelector('[data-testid="floor-view"]'), '恢复在建筑内时直接切到该建筑内部').not.toBeNull()
        expect(lastRoomDraw().avatar).toMatchObject({ cell: inside, roomId: 'room-1' })
      }),
    )
    expect(api.getAvatarState).toHaveBeenCalledTimes(1)
    expect(api.saveAvatarState).not.toHaveBeenCalled() // 中途不保存，更不会写广场中心
    expect(host.querySelector('[data-testid="floor-view"]'), '恢复在建筑内时直接切到该建筑内部').not.toBeNull()
    expect(lastRoomDraw().avatar).toMatchObject({ cell: inside, roomId: 'room-1' })
  })

  it('首次读取尚未返回时布局就变化：不把空团队布局的广场中心当合法位置重校验、不保存；读取返回后按记录恢复', async () => {
    const { layout } = buildFor(team)
    const room1 = layout.rooms.find((box) => box.roomId === 'room-1')!
    const inside: Cell = { x: room1.interior.x + 2, y: room1.interior.y + room1.interior.height - 2 }
    let resolveRead: (value: unknown) => void = () => {}
    api.getAvatarState.mockImplementation(() => new Promise<unknown>((resolve) => (resolveRead = resolve)))
    useRealScene(null)
    const host = document.createElement('div')
    document.body.appendChild(host)
    hosts.push(host)
    render(<Shell lang="zh" platform="linux" team={null} online={true} atlas={realAtlas} spec={realSpec} />, host)
    await flush()
    await wait(40)
    // 真实团队到达：读取挂起（未返回），此时布局已经变成带建筑的真实布局
    useRealScene(team)
    render(<Shell lang="zh" platform="linux" team={team} online={true} atlas={realAtlas} spec={realSpec} />, host)
    await flush()
    // 读取返回前布局再变一次（例如在线快照到达重建场景）：不得重校验、不得保存广场中心
    useRealScene({ ...team, revision: 8 })
    render(<Shell lang="zh" platform="linux" team={{ ...team, revision: 8 }} online={true} atlas={realAtlas} spec={realSpec} />, host)
    await flush()
    await wait(40)
    expect(api.getAvatarState).toHaveBeenCalledTimes(1)
    expect(api.saveAvatarState).not.toHaveBeenCalled()
    resolveRead({ cell: inside, roomId: 'room-1' })
    await flush()
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(host.querySelector('[data-testid="floor-view"]'), '恢复在建筑内时直接切到该建筑内部').not.toBeNull()
        expect(lastRoomDraw().avatar).toMatchObject({ cell: inside, roomId: 'room-1' })
      }),
    )
    expect(api.saveAvatarState).not.toHaveBeenCalled()
    expect(host.querySelector('[data-testid="floor-view"]'), '恢复在建筑内时直接切到该建筑内部').not.toBeNull()
    expect(lastRoomDraw().avatar).toMatchObject({ cell: inside, roomId: 'room-1' })
  })

  it('布局变化回退：已恢复在建筑内，换成没有这栋建筑的团队快照后回广场中心与小镇全景并保存一次，不重读保存记录', async () => {
    const { layout } = buildFor(team)
    const room1 = layout.rooms.find((box) => box.roomId === 'room-1')!
    const inside: Cell = { x: room1.interior.x + 2, y: room1.interior.y + room1.interior.height - 2 }
    api.getAvatarState.mockResolvedValue({ cell: inside, roomId: 'room-1' })
    const host = mountReal(team)
    await flush()
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        const smaller = { ...team, sections: [team.sections[1]!], rooms: [team.rooms[1]!], bots: [team.bots[1]!] }
        expect(host.querySelector('[data-testid="floor-view"]'), '恢复在建筑内时直接切到该建筑内部').not.toBeNull()
        expect(lastRoomDraw().avatar).toMatchObject({ cell: inside, roomId: 'room-1' })
      }),
    )
    expect(host.querySelector('[data-testid="floor-view"]'), '恢复在建筑内时直接切到该建筑内部').not.toBeNull()
    expect(lastRoomDraw().avatar).toMatchObject({ cell: inside, roomId: 'room-1' })
    // 新快照：只剩 R2（R1 不在布局里）
    const smaller = { ...team, sections: [team.sections[1]!], rooms: [team.rooms[1]!], bots: [team.bots[1]!] }
    useRealScene(smaller)
    render(<Shell lang="zh" platform="linux" team={smaller} online={true} atlas={realAtlas} spec={realSpec} />, host)
    await flush()
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        const next = buildFor(smaller).layout
        expect(api.saveAvatarState.mock.calls[0]![0]).toEqual({ cell: spawn(next), roomId: null })
        expect(host.querySelector('[data-testid="overview"]')).not.toBeNull()
        expect(lastTownDraw().avatar).toMatchObject({ cell: spawn(next), roomId: null })
      }),
    )
    const next = buildFor(smaller).layout
    expect(api.getAvatarState).toHaveBeenCalledTimes(1)
    expect(api.saveAvatarState).toHaveBeenCalledTimes(1)
    expect(api.saveAvatarState.mock.calls[0]![0]).toEqual({ cell: spawn(next), roomId: null })
    expect(host.querySelector('[data-testid="overview"]')).not.toBeNull()
    expect(lastTownDraw().avatar).toMatchObject({ cell: spawn(next), roomId: null })
  })

  it('焦点在输入框或按钮上时不响应方向键；焦点不在这些控件上才走；面板打开时不响应', async () => {
    const host = mountReal(team)
    await flush()
    await wait(40)
    const { layout } = buildFor(team)
    const centre = spawn(layout)
    const input = document.createElement('input')
    host.appendChild(input)
    key('ArrowDown', input)
    await flush()
    await wait(250)
    expect(lastTownDraw().avatar?.cell).toEqual(centre)
    key('ArrowDown', hitOf(host, 'room', 'room-1'))
    await flush()
    await wait(250)
    expect(lastTownDraw().avatar?.cell).toEqual(centre)
    expect(api.saveAvatarState).not.toHaveBeenCalled()
    // 带修饰键的按键归快捷键，不是化身
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'ArrowDown', key: 'ArrowDown', ctrlKey: true, bubbles: true, cancelable: true }))
    await flush()
    await wait(250)
    expect(lastTownDraw().avatar?.cell).toEqual(centre)
    // 焦点不在控件上：走一格
    const down = { x: centre.x, y: centre.y + 1 }
    if (isWalkable(layout, down.x, down.y)) {
      key('ArrowDown')
      await flush()
      await wait(300)
      expect(lastTownDraw().avatar?.cell).toEqual(down)
      expect(api.saveAvatarState).toHaveBeenCalledTimes(1)
    }
  })

  it('inbox / save IPC：getAvatarState 恰在首次收到团队数据时调用一次；saveAvatarState 只在到达终点时写一次（中途每一步不写）', async () => {
    const host = mountReal(team)
    await flush()
    await wait(40)
    const { layout } = buildFor(team)
    const centre = spawn(layout)
    // 往广场里走远一点：沿可走格找 4 格以外的目标
    let target: Cell | null = null
    for (let dx = 1; dx < layout.openArea.width; dx++) {
      const cell = { x: centre.x + dx, y: centre.y }
      if (isWalkable(layout, cell.x, cell.y)) target = cell
      else break
    }
    expect(target).not.toBeNull()
    expect(target!.x - centre.x).toBeGreaterThanOrEqual(2)
    clickCell(host, target!)
    await flush()
    await wait(60) // 走到一半：已有中间格的绘制，但还没保存
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(draws().some((d) => d.avatar?.moving === true)).toBe(true)
      }),
    )
    expect(draws().some((d) => d.avatar?.moving === true)).toBe(true)
    expect(api.saveAvatarState).not.toHaveBeenCalled()
    // 等到条件成立再断言：固定墙钟等待在慢环境/负载下 rAF 迟到、化身还没走完，等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(lastTownDraw().avatar).toMatchObject({ cell: target, moving: false })
      }),
    )
    await wait(200) // 到达终点后再观察一段：中途任何一步多写的 saveAvatarState 都会被下面的 toHaveBeenCalledTimes(1) 抓到（fix-test-assertion-strength）
    expect(lastTownDraw().avatar).toMatchObject({ cell: target, moving: false })
    expect(api.saveAvatarState).toHaveBeenCalledTimes(1)
    expect(api.getAvatarState).toHaveBeenCalledTimes(1)
  })
  it('恢复建筑内取景：保存记录在建筑内时，首次读取后直接切到该建筑内部画面（面包屑为建筑名、化身画在保存的格上），不响进门音效、不保存', async () => {
    const { layout } = buildFor(team)
    const room1 = layout.rooms.find((box) => box.roomId === 'room-1')!
    const inside: Cell = { x: room1.interior.x + 2, y: room1.interior.y + room1.interior.height - 2 }
    api.getAvatarState.mockResolvedValue({ cell: inside, roomId: 'room-1' })
    const notesBefore = soundLog.notes.length
    const host = mountReal(team)
    await flush()
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(host.querySelector('[data-testid="floor-view"]')).not.toBeNull()
        expect(host.querySelector('[data-testid="floor-canvas"]')).not.toBeNull()
        expect(host.querySelector('[data-testid="crumb-room"]')?.textContent ?? '').toContain('平台组')
        expect(lastRoomDraw().avatar).toMatchObject({ cell: inside, roomId: 'room-1', moving: false })
      }),
    )
    expect(api.getAvatarState).toHaveBeenCalledTimes(1)
    expect(host.querySelector('[data-testid="floor-view"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="floor-canvas"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="crumb-room"]')?.textContent ?? '').toContain('平台组')
    expect(lastRoomDraw().avatar).toMatchObject({ cell: inside, roomId: 'room-1', moving: false })
    expect(api.saveAvatarState).not.toHaveBeenCalled() // 记录合法：不保存
    expect(api.markRead).not.toHaveBeenCalled() // 不走 enterRoom：不标记已读
    expect(soundLog.notes.length, '不响进门音效').toBe(notesBefore)
    // 回全景后再进 R1：化身仍在保存的格上
    ;(host.querySelector('[data-testid="crumb-overview"]') as HTMLButtonElement).click()
    await flush()
    await wait(40)
    hitOf(host, 'room', 'room-1').click()
    await flush()
    await wait(40)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(lastRoomDraw().avatar).toMatchObject({ cell: inside, roomId: 'room-1' })
      }),
    )
    expect(lastRoomDraw().avatar).toMatchObject({ cell: inside, roomId: 'room-1' })
  })

  it('不合法回退并保存：保存记录在当前布局下不合法（格越界）时回退广场中心与小镇全景，并保存一次新状态', async () => {
    const { layout } = buildFor(team)
    api.getAvatarState.mockResolvedValue({ cell: { x: 999, y: 999 }, roomId: null })
    const host = mountReal(team)
    await flush()
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(host.querySelector('[data-testid="overview"]')).not.toBeNull()
        expect(lastTownDraw().avatar).toMatchObject({ cell: spawn(layout), roomId: null })
        expect(api.saveAvatarState.mock.calls[0]![0]).toEqual({ cell: spawn(layout), roomId: null })
      }),
    )
    expect(host.querySelector('[data-testid="overview"]')).not.toBeNull()
    expect(lastTownDraw().avatar).toMatchObject({ cell: spawn(layout), roomId: null })
    expect(api.saveAvatarState).toHaveBeenCalledTimes(1)
    expect(api.saveAvatarState.mock.calls[0]![0]).toEqual({ cell: spawn(layout), roomId: null })
    // 对照：没有保存记录（首次运行）时不写文件
    api.getAvatarState.mockResolvedValue(null)
    api.saveAvatarState.mockClear()
    drawCalls.mockClear()
    mountReal(team)
    await flush()
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(lastTownDraw().avatar).toMatchObject({ cell: spawn(layout), roomId: null })
      }),
    )
    expect(lastTownDraw().avatar).toMatchObject({ cell: spawn(layout), roomId: null })
    expect(api.saveAvatarState).not.toHaveBeenCalled()
  })

  it('放大后走多步：镜头随化身平滑跟随，每一步的镜头 x 单调不回跳（不每步跳回出发时的位置）', async () => {
    const host = mountReal(team)
    await flush()
    await wait(40)
    const { layout } = buildFor(team)
    const centre = spawn(layout)
    // Ctrl+滚轮放大三档（每个滚轮事件一档）：整镇放不下，镜头才会随化身平移
    const canvas = canvasOf(host)
    const wheelStep = (): void => {
      const event = new WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true })
      Object.defineProperty(event, 'ctrlKey', { value: true })
      Object.defineProperty(event, 'clientX', { value: 640 })
      Object.defineProperty(event, 'clientY', { value: 360 })
      canvas.dispatchEvent(event)
    }
    wheelStep()
    wheelStep()
    wheelStep()
    await flush()
    await wait(40)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        const startView = lastTownDraw().view
        const target = { x: centre.x + 2, y: centre.y + 3 }
        const drawnBefore = draws().length
        expect(lastTownDraw().view.scale).toBeGreaterThanOrEqual(4)
      }),
    )
    expect(lastTownDraw().view.scale).toBeGreaterThanOrEqual(4)
    const startView = lastTownDraw().view
    // 沿广场往右再往下走 5 步
    const target = { x: centre.x + 2, y: centre.y + 3 }
    const drawnBefore = draws().length
    clickCell(host, target)
    await flush()
    await wait(150 * 5 + 300)
    expect(api.saveAvatarState).toHaveBeenCalledTimes(1)
    expect(api.saveAvatarState.mock.calls[0]![0]).toEqual({ cell: target, roomId: null })
    const xs = draws().slice(drawnBefore).filter((d) => d.avatar?.moving === true).map((d) => d.view.scrollX)
    expect(xs.length).toBeGreaterThan(5)
    // 镜头一路朝化身所在方向平滑移动：不能出现锯齿（往一个方向走之后又跳回出发位置再走一遍）——只允许单调
    const backSteps = [...xs.keys()].filter((i) => i > 0 && xs[i]! > xs[i - 1]!).length
    const forthSteps = [...xs.keys()].filter((i) => i > 0 && xs[i]! < xs[i - 1]!).length
    expect(backSteps === 0 || forthSteps === 0, `镜头 x 锯齿：${xs.filter((_x, i) => i === 0 || xs[i] !== xs[i - 1]).join(',')}（起点 ${startView.scrollX}）`).toBe(true)
    // 最终镜头确实跟着化身离开了出发时的位置
    expect(xs[xs.length - 1]!).not.toBe(startView.scrollX)
  })

  it('中途切走画面：全景里走多步途中用户进入 R2，之后导航与镜头都不变，化身走完当前一步就停在下一格并保存，不进建筑、不切全景', async () => {
    const { layout } = buildFor(team)
    const centre = spawn(layout)
    const host = mountReal(team)
    await flush()
    await wait(40)
    const target = { x: centre.x + 2, y: centre.y + 3 }
    clickCell(host, target)
    await flush()
    await wait(60) // 走到一半
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(draws().some((d) => d.avatar?.moving === true)).toBe(true)
      }),
    )
    expect(draws().some((d) => d.avatar?.moving === true)).toBe(true)
    hitOf(host, 'room', 'room-2').click()
    await flush()
    await wait(350) // 房间过渡落定
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        const viewAfterNav = lastRoomDraw().view
        expect(host.querySelector('[data-testid="floor-view"]')).not.toBeNull()
      }),
    )
    expect(host.querySelector('[data-testid="floor-view"]')).not.toBeNull()
    const viewAfterNav = lastRoomDraw().view
    await wait(600)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        const stopped = api.saveAvatarState.mock.calls[0]![0] as { cell: Cell; roomId: string | null }
        expect(host.querySelector('[data-testid="floor-view"]')).not.toBeNull()
        expect(Math.abs(stopped.cell.x - centre.x) + Math.abs(stopped.cell.y - centre.y)).toBe(1)
      }),
    )
    // 导航不变、镜头不变（步进循环不再跟随镜头）
    expect(host.querySelector('[data-testid="floor-view"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="overview"]')).toBeNull()
    expect(lastRoomDraw().view).toEqual(viewAfterNav)
    expect(api.markRead).toHaveBeenCalledTimes(1) // 只进了 R2 这一次；化身没有再切画面
    // 化身停在下一格（与出生格相邻）并保存一次，不在建筑里
    expect(api.saveAvatarState).toHaveBeenCalledTimes(1)
    const stopped = api.saveAvatarState.mock.calls[0]![0] as { cell: Cell; roomId: string | null }
    expect(stopped.roomId).toBeNull()
    expect(Math.abs(stopped.cell.x - centre.x) + Math.abs(stopped.cell.y - centre.y)).toBe(1)
    // 回全景：化身就停在那格，没有继续走
    ;(host.querySelector('[data-testid="crumb-overview"]') as HTMLButtonElement).click()
    await flush()
    await wait(300)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(lastTownDraw().avatar).toMatchObject({ cell: stopped.cell, roomId: null, moving: false })
      }),
    )
    expect(lastTownDraw().avatar).toMatchObject({ cell: stopped.cell, roomId: null, moving: false })
    expect(api.saveAvatarState).toHaveBeenCalledTimes(1)
  })

  it('公告栏（pixel-town-bulletin-board）：化身走到公告栏相邻格显示「查看公告栏」，Enter 打开公告栏面板、化身不动；进真实房间后不登记', async () => {
    const openTeam = { ...team, sections: [team.sections[0]!], rooms: [team.rooms[0]!], bots: [team.bots[0]!, { ...team.bots[1]!, sectionId: null }] }
    const { layout } = buildFor(openTeam)
    const [left] = bulletinBoardCells(layout)
    const beside: Cell = { x: left!.x, y: left!.y + 1 } // 公告栏左半的正下方一格
    expect(isWalkable(layout, beside.x, beside.y)).toBe(true)
    api.getAvatarState.mockResolvedValue({ cell: beside, roomId: null })
    const host = mountReal(openTeam)
    await flush()
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        const prompt = host.querySelector('[data-testid="avatar-prompt"]')
        expect(prompt?.textContent).toBe('查看公告栏')
        expect(prompt?.getAttribute('aria-hidden')).toBe('true')
      }),
    )
    const prompt = host.querySelector('[data-testid="avatar-prompt"]')
    expect(prompt?.textContent).toBe('查看公告栏')
    expect(prompt?.getAttribute('aria-hidden')).toBe('true')
    key('Enter')
    await flush()
    await wait(40)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(host.querySelector('[data-testid="bulletin-panel"]')).not.toBeNull()
      }),
    )
    expect(host.querySelector('[data-testid="bulletin-panel"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="chat-placeholder"]')).toBeNull() // 不改导航
    expect(api.saveAvatarState).not.toHaveBeenCalled()
  })

  it('社区告示牌（pixel-town-development）化身相邻：化身走到广场顶行最左社区告示格的相邻格显示「查看社区告示」（English 下为 Community board），Enter 打开 projects-panel、化身不动；不相邻时不提示', async () => {
    const { layout } = buildFor(team)
    const board = projectBoardCell(layout)
    expect(board).toEqual({ x: layout.openArea.x, y: layout.openArea.y }) // 广场顶行最左一格
    const beside: Cell = { x: board!.x, y: board!.y + 1 } // 告示牌正下方一格（与公告栏不相邻：公告栏在 (x+1, y) 与 (x+2, y)）
    expect(isWalkable(layout, beside.x, beside.y)).toBe(true)
    const projects = parseTownProjects(TOWN_PROJECTS_TABLE)
    api.getAvatarState.mockResolvedValue({ cell: beside, roomId: null })
    const host = mountReal(team, { projects })
    await flush()
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        const prompt = host.querySelector('[data-testid="avatar-prompt"]')
        expect(prompt?.textContent).toBe('查看社区告示')
        expect(prompt?.getAttribute('aria-hidden')).toBe('true')
      }),
    )
    const prompt = host.querySelector('[data-testid="avatar-prompt"]')
    expect(prompt?.textContent).toBe('查看社区告示')
    expect(prompt?.getAttribute('aria-hidden')).toBe('true')
    key('Enter')
    await flush()
    await wait(40)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(host.querySelector('[data-testid="projects-panel"]')).not.toBeNull()
      }),
    )
    expect(host.querySelector('[data-testid="projects-panel"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="chat-placeholder"]')).toBeNull() // 不改导航
    expect(api.saveAvatarState).not.toHaveBeenCalled() // 化身不动
    render(null, host)
    // English：提示文案为 Community board
    api.getAvatarState.mockResolvedValue({ cell: beside, roomId: null })
    const en = mountReal(team, { lang: 'en', projects })
    await flush()
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(en.querySelector('[data-testid="avatar-prompt"]')?.textContent).toBe('Community board')
      }),
    )
    expect(en.querySelector('[data-testid="avatar-prompt"]')?.textContent).toBe('Community board')
    render(null, en)
    // 不相邻（广场中心出生格）：不提示
    api.getAvatarState.mockResolvedValue({ cell: spawn(layout), roomId: null })
    const far = mountReal(team, { projects })
    await flush()
    await wait(60)
    expect(far.querySelector('[data-testid="avatar-prompt"]')).toBeNull()
    expect(far.querySelector('[data-testid="projects-panel"]')).toBeNull()
  })

  it('Bot 私聊仍画小镇全景：化身在公告栏相邻格显示「查看公告栏」，Enter 打开公告栏面板', async () => {
    const openTeam = { ...team, sections: [team.sections[0]!], rooms: [team.rooms[0]!], bots: [team.bots[0]!, { ...team.bots[1]!, sectionId: null }] }
    const { layout } = buildFor(openTeam)
    const [left] = bulletinBoardCells(layout)
    const beside: Cell = { x: left!.x, y: left!.y + 1 } // 公告栏左半的正下方一格
    api.getAvatarState.mockResolvedValue({ cell: beside, roomId: null })
    const host = mountReal(openTeam)
    await flush()
    await wait(60)
    // 经搜索打开开放区村民 Bob 的私聊：导航进入私聊，画面仍是小镇全景
    ;(host.querySelector('[data-testid="open-search"]') as HTMLButtonElement).click()
    await flush()
    const input = host.querySelector('[data-testid="search-input"]') as HTMLInputElement
    input.value = 'bob'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await flush()
    ;(host.querySelector('[data-testid="search-hit"]') as HTMLButtonElement).click()
    await flush()
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(host.querySelector('[data-testid="floor-view"]')).not.toBeNull()
        expect(host.querySelector('[data-testid="crumb-room"]')?.textContent).toContain('Bob')
        expect(host.querySelector('[data-testid="avatar-prompt"]')?.textContent).toBe('查看公告栏')
      }),
    )
    expect(host.querySelector('[data-testid="floor-view"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="crumb-room"]')?.textContent).toContain('Bob')
    expect(host.querySelector('[data-testid="overview"]')).toBeNull() // 不在全景导航层级
    expect(lastTownDraw().avatar).toMatchObject({ cell: beside, roomId: null, moving: false }) // 画面仍是小镇全景，化身还在公告栏旁
    expect(host.querySelector('[data-testid="avatar-prompt"]')?.textContent).toBe('查看公告栏')
    key('Enter')
    await flush()
    await wait(40)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(host.querySelector('[data-testid="bulletin-panel"]')).not.toBeNull()
      }),
    )
    expect(host.querySelector('[data-testid="bulletin-panel"]')).not.toBeNull()
    expect(api.saveAvatarState).not.toHaveBeenCalled() // 化身不动
    expect(lastTownDraw().avatar?.cell).toEqual(beside)
  })

  it('小镇日历（pixel-town-calendar）：Bot 私聊仍画小镇全景时，化身在日历牌相邻格显示「查看日历」，Enter 打开日历面板、化身不动；进入真实房间不提示', async () => {
    const openTeam = { ...team, sections: [team.sections[0]!], rooms: [team.rooms[0]!], bots: [team.bots[0]!, { ...team.bots[1]!, sectionId: null }] }
    const { layout } = buildFor(openTeam)
    const [board] = calendarBoardCells(layout)
    const beside: Cell = { x: board!.x, y: board!.y + 1 } // 日历牌正下方一格：只挨着日历牌（x+3 那格同时挨着公告栏右半）
    expect(isWalkable(layout, beside.x, beside.y)).toBe(true)
    const call = vi.fn<(endpoint: string) => Promise<PixelCallResult>>(async () => ({ ok: true, value: { available: true, tasks: [] } }))
    ;(api as unknown as { call?: unknown }).call = call
    api.getAvatarState.mockResolvedValue({ cell: beside, roomId: null })
    const host = mountReal(openTeam)
    await flush()
    await wait(60)
    // 经搜索打开开放区村民 Bob 的私聊：导航进入私聊，画面仍是小镇全景
    ;(host.querySelector('[data-testid="open-search"]') as HTMLButtonElement).click()
    await flush()
    const input = host.querySelector('[data-testid="search-input"]') as HTMLInputElement
    input.value = 'bob'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await flush()
    ;(host.querySelector('[data-testid="search-hit"]') as HTMLButtonElement).click()
    await flush()
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(lastTownDraw().avatar).toMatchObject({ cell: beside, roomId: null, moving: false })
        expect(host.querySelector('[data-testid="avatar-prompt"]')?.textContent).toBe('查看日历')
      }),
    )
    expect(host.querySelector('[data-testid="overview"]')).toBeNull()
    expect(lastTownDraw().avatar).toMatchObject({ cell: beside, roomId: null, moving: false })
    expect(host.querySelector('[data-testid="avatar-prompt"]')?.textContent).toBe('查看日历')
    key('Enter')
    await flush()
    await wait(40)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(host.querySelector('[data-testid="calendar-panel"]')).not.toBeNull()
      }),
    )
    expect(host.querySelector('[data-testid="calendar-panel"]')).not.toBeNull()
    expect(call.mock.calls.map((args) => args[0]).filter((endpoint) => endpoint !== 'chat')).toEqual(['schedules']) // 进私聊读 chat 是只读调用
    expect(api.saveAvatarState).not.toHaveBeenCalled()
    expect(lastTownDraw().avatar?.cell).toEqual(beside)
    // 进入真实房间：化身在建筑内部取景里，不再登记广场上的日历牌
    key('Escape')
    await flush()
    hitOf(host, 'room', 'room-1').click()
    await flush()
    await wait(350)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(host.querySelector('[data-testid="floor-view"]')).not.toBeNull()
      }),
    )
    expect(host.querySelector('[data-testid="floor-view"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="avatar-prompt"]')?.textContent).not.toBe('查看日历')
  })

  it('信箱（pixel-town-daily-news）化身相邻：化身走到广场顶行倒数第二格信箱的正下方显示「查看小镇日报」（English 下为 Open town daily news），Enter 打开日报浮层并写今日已读、化身不动；不相邻时不提示', async () => {
    const HOST = '3'.repeat(64)
    const READ_KEY = `${DAILY_READ_STORAGE_PREFIX}${HOST}`
    const { layout } = buildFor(team)
    const box = mailboxCell(layout)
    expect(box).toEqual({ x: layout.openArea.x + layout.openArea.width - 2, y: layout.openArea.y })
    const beside: Cell = { x: box!.x, y: box!.y + 1 } // 信箱正下方一格：只挨着信箱（左右两格分别是公告栏右半与日历牌的斜下方，不相邻）
    expect(isWalkable(layout, beside.x, beside.y)).toBe(true)
    const call = vi.fn<(endpoint: string) => Promise<PixelCallResult>>(async () => ({ ok: true, value: { available: true, tasks: [] } }))
    ;(api as unknown as { call?: unknown }).call = call
    const snapshot = { status: 'online', capabilityMode: 'legacy', versionHint: null, counts: { bots: 2, rooms: 2, sections: 2, agents: 0 }, revision: 1, lastEventAt: null, hostId: HOST } as never
    api.getAvatarState.mockResolvedValue({ cell: beside, roomId: null })
    const host = mountReal(team, { snapshot })
    try {
      await flush()
      await wait(60)
      // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
      await waitUntil(() =>
        meets(() => {
          const prompt = host.querySelector('[data-testid="avatar-prompt"]')
          expect(lastTownDraw().avatar).toMatchObject({ cell: beside, roomId: null, moving: false })
          expect(prompt?.textContent).toBe('查看小镇日报')
          expect(prompt?.getAttribute('aria-hidden')).toBe('true')
        }),
      )
      expect(lastTownDraw().avatar).toMatchObject({ cell: beside, roomId: null, moving: false })
      const prompt = host.querySelector('[data-testid="avatar-prompt"]')
      expect(prompt?.textContent).toBe('查看小镇日报')
      expect(prompt?.getAttribute('aria-hidden')).toBe('true')
      expect(localStorage.getItem(READ_KEY)).toBeNull()
      key('Enter')
      await flush()
      await wait(40)
      // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
      await waitUntil(() =>
        meets(() => {
          expect(host.querySelector('[data-testid="daily-news-panel"]')).not.toBeNull()
          expect(JSON.parse(localStorage.getItem(READ_KEY) ?? 'null')).toEqual({ version: DAILY_NEWS_VERSION, day: localDayKey(Date.now(), buildUsagePayload().timeZone) })
        }),
      )
      expect(host.querySelector('[data-testid="daily-news-panel"]')).not.toBeNull()
      expect(host.querySelector('[data-testid="chat-placeholder"]')).toBeNull() // 不改导航
      // 打开即写今日已读（按注入时钟缺省的当前时刻与本机时区）
      expect(JSON.parse(localStorage.getItem(READ_KEY) ?? 'null')).toEqual({ version: DAILY_NEWS_VERSION, day: localDayKey(Date.now(), buildUsagePayload().timeZone) })
      expect(call.mock.calls.map((args) => args[0]).filter((endpoint) => endpoint !== 'usage')).toEqual(['schedules']) // 日报打开只读一次 schedules（usage 是账本自己读的）
      expect(api.saveAvatarState).not.toHaveBeenCalled() // 化身不动
      expect(lastTownDraw().avatar?.cell).toEqual(beside)
    } finally {
      // 带主机标识挂载会写该主机的账本缓存键与已读键：都清掉，不带给后面的用例
      localStorage.removeItem(READ_KEY)
      localStorage.removeItem(`${LEDGER_STORAGE_PREFIX}${HOST}`)
      render(null, host)
    }
    // English：提示文案为 Open town daily news（不带主机标识：提示只看化身位置）
    api.getAvatarState.mockResolvedValue({ cell: beside, roomId: null })
    const en = mountReal(team, { lang: 'en' })
    await flush()
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(en.querySelector('[data-testid="avatar-prompt"]')?.textContent).toBe('Open town daily news')
      }),
    )
    expect(en.querySelector('[data-testid="avatar-prompt"]')?.textContent).toBe('Open town daily news')
    render(null, en)
    // 不相邻（广场中心出生格）：不提示、也没有日报浮层
    api.getAvatarState.mockResolvedValue({ cell: spawn(layout), roomId: null })
    const far = mountReal(team)
    await flush()
    await wait(60)
    expect(far.querySelector('[data-testid="avatar-prompt"]')).toBeNull()
    expect(far.querySelector('[data-testid="daily-news-panel"]')).toBeNull()
  })
})

describe('Shell > 农场视图（pixel-town-farm-map）', () => {
  const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
  /** 注入时钟的起点：作物形态与任务时间都相对它写。 */
  const T0 = Date.UTC(2026, 11, 19, 2, 0, 0)
  const HOUR = 3_600_000
  const fixed = (offsetMs: number): number => T0 + offsetMs
  const zh = SHELL_STRINGS.zh
  const en = SHELL_STRINGS.en
  let realSpec: SceneSpec
  let realAtlas: Atlas
  let realBuild: typeof import('../../main/scene/scene').buildScene
  beforeAll(async () => {
    // 与「玩家化身」分组同一套真实场景管线（团队快照 → 带走廊行的小镇布局），农场路牌与作物热区都要真实布局
    const fs = (await import('node:fs' as string)) as { readFileSync(path: string): Uint8Array }
    const text = (path: string): string => new TextDecoder().decode(fs.readFileSync(path))
    realSpec = parseSceneSpec(text('testdata/pixel-office/scene-spec.json'))
    realAtlas = parseAtlas(JSON.parse(text('assets/pixel/generated/frames.json')) as unknown, fs.readFileSync('assets/pixel/generated/atlas.bin'))
    realBuild = (await vi.importActual<typeof import('../../main/scene/scene')>('../../main/scene/scene')).buildScene
  })
  const api = {
    getAvatarState: vi.fn<() => Promise<unknown>>(),
    saveAvatarState: vi.fn<(state: unknown) => Promise<boolean>>(),
    markRead: vi.fn<(chatId: string) => Promise<void>>(),
    /** 收获标记（pixel-town-harvest）：本机 IPC 的替身。 */
    getHarvested: vi.fn<() => Promise<string[]>>(),
    markHarvested: vi.fn<(mark: unknown) => Promise<boolean>>()
  }
  beforeEach(() => {
    api.getAvatarState.mockReset().mockResolvedValue(null)
    api.saveAvatarState.mockReset().mockResolvedValue(true)
    api.markRead.mockReset().mockResolvedValue()
    api.getHarvested.mockReset().mockResolvedValue([])
    api.markHarvested.mockReset().mockResolvedValue(true)
    window.dshPixel = api as unknown as typeof window.dshPixel
    // 本组默认正常动态效果：前面分组对 matchMedia 的桩可能泄漏，这里显式桩成不减少动态效果（用例内需要时再覆盖）
    vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: false, addEventListener: () => {}, removeEventListener: () => {} } as never)
    stubStageSize(1280, 720)
    drawCalls.mockClear()
    farmDraws.mockClear()
  })
  afterEach(() => {
    delete (window as { dshPixel?: unknown }).dshPixel
  })
  /** 带群任务与群目标、私聊任务的团队快照：room-1 两株（待复核 t-2、进行中 2 小时 t-1）与一棵开花果树，room-2 一株受阻；菜园两条私聊任务。 */
  const farmTeam = (): Record<string, unknown> => ({
    ...team,
    rooms: [
      {
        ...(team.rooms[0] as Record<string, unknown>),
        tasks: {
          't-1': { id: 't-1', status: 'active', startedAt: fixed(-2 * HOUR), updatedAt: fixed(0), goal: '迁移数据库' },
          't-2': { id: 't-2', status: 'review', startedAt: fixed(-8 * HOUR), goal: '补验收测试' }
        },
        goal: {
          title: '发布 v2',
          stages: [
            { id: 's1', title: '一', status: 'done' },
            { id: 's2', title: '二', status: 'active' },
            { id: 's3', title: '三', status: 'pending' },
            { id: 's4', title: '四', status: 'pending' }
          ]
        }
      },
      {
        ...(team.rooms[1] as Record<string, unknown>),
        tasks: { 't-3': { id: 't-3', status: 'blocked', startedAt: fixed(-HOUR) } }
      }
    ],
    bots: [
      { ...(team.bots[0] as Record<string, unknown>), tasks: [{ id: 'p-1', title: '整理周报', status: 'running', startedAt: fixed(-30 * 60_000), updatedAt: fixed(-5 * 60_000) }] },
      { ...(team.bots[1] as Record<string, unknown>), tasks: [{ id: 'p-2', title: '', status: 'completed' }] }
    ]
  })
  const q = <T extends Element = HTMLElement>(host: HTMLElement, testid: string): T => host.querySelector(`[data-testid="${testid}"]`) as T
  const all = <T extends Element = HTMLElement>(host: HTMLElement, testid: string): T[] => [...host.querySelectorAll<T>(`[data-testid="${testid}"]`)]
  const click = async (host: HTMLElement, testid: string): Promise<void> => {
    q(host, testid).click()
    await flush()
    await wait(40)
  }
  /** 带属性筛选的点击（testid + 额外属性）。 */
  const clickSel = async (host: HTMLElement, selector: string): Promise<void> => {
    ;(host.querySelector(selector) as HTMLElement).click()
    await flush()
    await wait(40)
  }
  const key = (code: string): void => {
    window.dispatchEvent(new KeyboardEvent('keydown', { code, key: code, bubbles: true, cancelable: true }))
  }
  const useRealScene = (payload: unknown): void => {
    sceneStub.impl = (previous, tick) => realBuild(realSpec, realAtlas, payload, null, previous as never, tick)
  }
  const mountFarm = (payload: unknown, extra: Record<string, unknown> = {}): HTMLElement => {
    useRealScene(payload)
    return mount({ team: payload, atlas: realAtlas, spec: realSpec, now: () => T0, ...extra })
  }
  const farmInputs = (): DrawFarmInput[] => vi.mocked(drawFarm).mock.calls.map((c) => c[0])
  const lastFarm = (): DrawFarmInput | undefined => farmInputs().at(-1)
  const lastTownAvatar = (): { cell: Cell | null; facing: string } | null | undefined => {
    const townDraws = (drawCalls.mock.calls as unknown as [DrawFloorInput][]).map((c) => c[0]).filter((draw) => draw.floorId === undefined)
    return (townDraws.at(-1) as (DrawFloorInput & { avatar?: { cell: Cell | null; facing: string } | null }) | undefined)?.avatar
  }
  /** 卡片上时间的期望：本地时区的「YYYY-MM-DD HH:mm」（与实现的格式约定一致，独立拼出）。 */
  const fmt = (ms: number): string => {
    const d = new Date(ms)
    const p = (n: number): string => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
  }
  const speciesOf = (id: string): CropSpecies => CROP_SPECIES[fnv1a32(id) % CROP_SPECIES.length]

  it('总览列表始终有「进入农场」；进入后主区域只渲染农场（画布、热区、侧栏），面包屑为「小镇 › 农场」，点「小镇」回全景', async () => {
    const host = mountFarm(farmTeam())
    await flush()
    await wait(40)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        const drawsBefore = drawCalls.mock.calls.length
        expect(q(host, 'open-farm')?.textContent).toBe(zh.farmEntry)
      }),
    )
    expect(q(host, 'open-farm')?.textContent).toBe(zh.farmEntry)
    const drawsBefore = drawCalls.mock.calls.length
    await click(host, 'open-farm')
    expect(host.querySelector('main')?.getAttribute('data-level')).toBe('farm')
    expect(q(host, 'farm-view')).not.toBeNull()
    expect(q(host, 'farm-canvas')?.getAttribute('aria-label')).toBe(zh.farmViewLabel)
    expect(q(host, 'town-canvas')).toBeNull()
    expect(q(host, 'block-list')).toBeNull()
    expect(q(host, 'town-signs')).toBeNull()
    expect(all(host, 'scene-hit-target')).toHaveLength(0)
    expect(q(host, 'crumb-farm')?.textContent).toBe(zh.farmCrumb)
    expect(q(host, 'crumb-farm')?.getAttribute('aria-current')).toBe('page')
    expect(q(host, 'crumb-overview')?.getAttribute('aria-current')).toBeNull()
    expect(q(host, 'crumb-room')).toBeNull()
    // 农场画布由 drawFarm 画：吃作物模型与建筑顺序，带昼夜；不再画小镇
    const input = lastFarm()
    expect(input?.farm.plots.map((plot) => plot.roomId)).toEqual(['room-1', 'room-2'])
    expect(input?.order).toEqual(['room-1', 'room-2'])
    expect(input?.daylight).toEqual(daylightStateAt(T0))
    expect(drawCalls.mock.calls.length).toBe(drawsBefore)
    await click(host, 'crumb-overview')
    expect(q(host, 'farm-view')).toBeNull()
    expect(q(host, 'overview')).not.toBeNull()
    expect(q(host, 'town-canvas')).not.toBeNull()
    expect(drawCalls.mock.calls.length).toBeGreaterThan(drawsBefore)
  })

  it('小镇全景在主路行最东格有农场路牌热区，点它与点入口按钮是同一动作', async () => {
    const host = mountFarm(farmTeam())
    await flush()
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        const sign = host.querySelector<HTMLButtonElement>('[data-testid="scene-hit-target"][data-hit-kind="farm-sign"][data-target-id="farm-sign"]')
        expect(sign).not.toBeNull()
        expect(sign?.getAttribute('aria-label')).toBe(zh.farmSignLabel)
      }),
    )
    const sign = host.querySelector<HTMLButtonElement>('[data-testid="scene-hit-target"][data-hit-kind="farm-sign"][data-target-id="farm-sign"]')
    expect(sign).not.toBeNull()
    expect(sign?.getAttribute('aria-label')).toBe(zh.farmSignLabel)
    sign?.click()
    await flush()
    await wait(40)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(q(host, 'farm-view')).not.toBeNull()
      }),
    )
    expect(q(host, 'farm-view')).not.toBeNull()
    expect(all(host, 'scene-hit-target')).toHaveLength(0)
  })

  it('没有任何任务与目标时是空农场：显示提示，固定景物照画，每群一块群名标签且已按镜头定位，没有作物行与作物热区', async () => {
    const host = mountFarm(team)
    await flush()
    await wait(40)
    await click(host, 'open-farm')
    expect(q(host, 'farm-empty')?.textContent).toBe(zh.farmEmpty)
    expect(all(host, 'farm-crop-item')).toHaveLength(0)
    expect(all(host, 'farm-garden-item')).toHaveLength(0)
    expect(all(host, 'farm-crop-hit')).toHaveLength(0)
    const signs = all(host, 'farm-plot-sign')
    expect(signs.map((el) => el.textContent)).toEqual(['平台组', '客服组'])
    for (const sign of signs) expect(sign.style.left).toMatch(/^-?[\d.]+px$/)
    expect(lastFarm()?.farm).toEqual({
      plots: [
        { roomId: 'room-1', crops: [], tree: null },
        { roomId: 'room-2', crops: [], tree: null }
      ],
      garden: []
    })
  })

  it('列表按建筑顺序每群一垄：作物行带 task / room / form / status / species，可见文字含群名、形态、状态与目标数据，不出现计数或百分比', async () => {
    const host = mountFarm(farmTeam())
    await flush()
    await wait(40)
    await click(host, 'open-farm')
    expect(q(host, 'farm-empty')).toBeNull()
    const plots = all(host, 'farm-plot')
    expect(plots.map((el) => el.getAttribute('data-room-id'))).toEqual(['room-1', 'room-2'])
    // room-1 的目标走到第 2 / 4 阶段：开花；room-2 没有目标：省略果树
    expect(plots[0]?.querySelector('h2')?.textContent).toBe(`${zh.farmPlotLabel('平台组')} · ${zh.farmTreeLabel('平台组', zh.farmTreeBlossom)}`)
    expect(plots[1]?.querySelector('h2')?.textContent).toBe(zh.farmPlotLabel('客服组'))
    const items = all(host, 'farm-crop-item')
    expect(items.map((el) => [el.dataset.taskId, el.dataset.roomId, el.dataset.form, el.dataset.status, el.dataset.species])).toEqual([
      ['t-2', 'room-1', 'heading', 'review', speciesOf('t-2')],
      ['t-1', 'room-1', 'sprout', 'active', speciesOf('t-1')],
      ['t-3', 'room-2', 'yellowing', 'blocked', speciesOf('t-3')]
    ])
    const first = items[0]
    expect(first?.getAttribute('aria-label')).toBe(zh.farmCropAria('平台组', zh.farmCropHeading, '补验收测试'))
    for (const text of ['平台组', zh.farmCropHeading, '待复核', '补验收测试']) expect(first?.textContent).toContain(text)
    // 目标缺失时回退任务 id
    expect(items[2]?.textContent).toContain('t-3')
    expect(q(host, 'farm-view')?.textContent ?? '').not.toMatch(/完成率|\d+\s*%/)
    // 每株作物一个热区（群垄 3 株 + 菜园 2 株），与列表同 data-task-id，按镜头定位
    const hits = all(host, 'farm-crop-hit')
    // 空间顺序：菜园行（y=1）在前，再是各垄（y 升序），同行按 x 升序
    expect(hits.map((el) => [el.dataset.hitKind, el.dataset.taskId])).toEqual([
      ['farm-crop', 'p-1'],
      ['farm-crop', 'p-2'],
      ['farm-crop', 't-2'],
      ['farm-crop', 't-1'],
      ['farm-crop', 't-3']
    ])
    expect(hits[0]?.getAttribute('aria-label')).toBe(zh.farmCropAria(zh.farmGardenLabel, '进行中', '整理周报'))
    for (const hit of hits) expect(hit.style.transform).toMatch(/^translate\(/)
    expect(all(host, 'scene-hit-target')).toHaveLength(0)
    expect(all(host, 'farm-plot-sign').map((el) => el.textContent)).toEqual(['平台组', '客服组'])
  })

  it('点群垄上的作物打开该群任务面板的白板页签并聚焦到那一行；Escape 关面板但留在农场', async () => {
    const host = mountFarm(farmTeam())
    await flush()
    await wait(40)
    await click(host, 'open-farm')
    all(host, 'farm-crop-item')
      .find((el) => el.dataset.taskId === 't-2')
      ?.click()
    await flush()
    expect(q(host, 'room-objects-panel')).not.toBeNull()
    expect(q(host, 'tab-board')).not.toBeNull()
    const row = host.querySelector<HTMLElement>('[data-testid="room-task-row"][data-task-id="t-2"]')
    expect(row).not.toBeNull()
    expect(document.activeElement).toBe(row)
    key('Escape')
    await flush()
    expect(q(host, 'room-objects-panel')).toBeNull()
    expect(q(host, 'farm-view')).not.toBeNull()
    // 关闭后焦点回到触发的作物（不是 body，也不是已卸载的任务行）：触发元素在打开时同步记下，不被面板里的聚焦覆盖
    expect(document.activeElement).toBe(all(host, 'farm-crop-item').find((el) => el.dataset.taskId === 't-2'))
  })

  it('点私聊菜园的作物打开只读任务卡：标题、状态、原始时间（本地时区）与 Bot 可读名；焦点进卡，Escape 关闭后焦点回触发作物；不写任何端点', async () => {
    const host = mountFarm(farmTeam())
    await flush()
    await wait(40)
    await click(host, 'open-farm')
    const garden = all(host, 'farm-garden-item')
    expect(garden.map((el) => [el.dataset.taskId, el.dataset.status])).toEqual([
      ['p-1', 'active'],
      ['p-2', 'done']
    ])
    expect(garden[0]?.textContent).toContain('整理周报')
    garden[0]?.focus()
    garden[0]?.click()
    await flush()
    const card = q(host, 'farm-private-task-card')
    expect(card).not.toBeNull()
    expect(q(host, 'farm-private-card-title')?.textContent).toBe('整理周报')
    expect(q(host, 'farm-private-card-status')?.textContent).toBe('进行中')
    expect(q(host, 'farm-private-card-started')?.textContent).toBe(fmt(fixed(-30 * 60_000)))
    expect(q(host, 'farm-private-card-updated')?.textContent).toBe(fmt(fixed(-5 * 60_000)))
    expect(q(host, 'farm-private-card-bot')?.textContent).toBe('Alice')
    expect(card?.contains(document.activeElement)).toBe(true)
    expect(api.saveAvatarState).not.toHaveBeenCalled()
    expect(api.markRead).not.toHaveBeenCalled()
    key('Escape')
    await flush()
    expect(q(host, 'farm-private-task-card')).toBeNull()
    expect(q(host, 'farm-view')).not.toBeNull()
    expect(document.activeElement).toBe(garden[0])
  })

  it('两个时间字段都缺的私聊任务：卡上显示占位与 Bot 名，不出现按当前时间伪造的时间', async () => {
    const host = mountFarm(farmTeam())
    await flush()
    await wait(40)
    await click(host, 'open-farm')
    all(host, 'farm-garden-item')[1]?.click()
    await flush()
    expect(q(host, 'farm-private-card-title')?.textContent).toBe(zh.farmPrivateUntitled)
    expect(q(host, 'farm-private-card-status')?.textContent).toBe('已完成')
    expect(q(host, 'farm-private-card-started')?.textContent).toBe(zh.farmTimeUnknown)
    expect(q(host, 'farm-private-card-updated')?.textContent).toBe(zh.farmTimeUnknown)
    expect(q(host, 'farm-private-card-bot')?.textContent).toBe('Bob')
    expect(q(host, 'farm-private-task-card')?.textContent ?? '').not.toContain(fmt(T0))
  })

  it('任务卡「打开私聊」复用既有聊天跳转：关闭任务卡与农场，进入该 Bot 的聊天', async () => {
    const host = mountFarm(farmTeam())
    await flush()
    await wait(40)
    await click(host, 'open-farm')
    await click(host, 'farm-garden-item')
    await click(host, 'farm-private-card-open-chat')
    expect(q(host, 'farm-private-task-card')).toBeNull()
    expect(q(host, 'farm-view')).toBeNull()
    expect(host.querySelector('main')?.getAttribute('data-level')).toBe('room')
    expect(q(host, 'crumb-room')?.textContent).toBe('Alice')
    expect(api.markRead).toHaveBeenCalledWith('bot-alice')
  })

  // 【适配理由：pixel-town-harvest 农场启用了独立化身——方向键 / WASD 在可通行格逐格移动、Enter 收获相邻成熟作物（私聊菜园 p-2 恰在出生格上方且 done）；
  //  仍然不保存、不读写 pixel-avatar.json、不动小镇化身；原「不处理按键」断言按 MODIFIED 规范改为「处理按键但只动农场化身」】
  it('农场化身独立于小镇化身：出生 (1,2) 朝下，方向键 / WASD 在可通行格逐格移动（不可通行不动），Enter 收获相邻成熟作物并走本机标记；不保存、不读写 pixel-avatar.json；回小镇后小镇化身格与朝向不变', async () => {
    const host = mountFarm(farmTeam())
    await flush()
    await wait(40)
    // 先在小镇里走一步并保存位置，作为回小镇后的对照
    key('ArrowRight')
    await flush()
    await wait(500)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        const before = lastTownAvatar()
        expect(api.saveAvatarState.mock.calls.length).toBeGreaterThan(0)
        expect(before).not.toBeNull()
      }),
    )
    expect(api.saveAvatarState.mock.calls.length).toBeGreaterThan(0)
    const before = lastTownAvatar()
    expect(before).not.toBeNull()
    await click(host, 'open-farm')
    const savedBeforeFarm = api.saveAvatarState.mock.calls.length
    const getBeforeFarm = api.getAvatarState.mock.calls.length
    // 出生：农场化身在 (1,2) 朝下，上方 (1,1) 是菜园里成熟的 p-2 → 头顶提示「收获」
    expect(lastFarm()?.avatar?.cell).toEqual({ x: 1, y: 2 })
    expect(lastFarm()?.avatar?.facing).toBe('down')
    expect(q(host, 'avatar-prompt')?.textContent).toBe(zh.farmHarvestPrompt)
    key('ArrowRight')
    await flush()
    await wait(40)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(lastFarm()?.avatar?.cell).toEqual({ x: 2, y: 2 })
        expect(lastFarm()?.avatar?.facing).toBe('right')
      }),
    )
    expect(lastFarm()?.avatar?.cell).toEqual({ x: 2, y: 2 })
    expect(lastFarm()?.avatar?.facing).toBe('right')
    expect(q(host, 'avatar-prompt')).toBeNull()
    // WASD（e.code 形态）：左回 (1,2)；上方是菜园土垄不可通行，只转向不移动
    key('KeyA')
    await flush()
    await wait(40)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(lastFarm()?.avatar?.cell).toEqual({ x: 1, y: 2 })
      }),
    )
    expect(lastFarm()?.avatar?.cell).toEqual({ x: 1, y: 2 })
    key('KeyW')
    await flush()
    await wait(40)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(lastFarm()?.avatar?.cell).toEqual({ x: 1, y: 2 })
        expect(lastFarm()?.avatar?.facing).toBe('up')
      }),
    )
    expect(lastFarm()?.avatar?.cell).toEqual({ x: 1, y: 2 })
    expect(lastFarm()?.avatar?.facing).toBe('up')
    // Enter：收获相邻的 p-2（updatedAt 回退为有效开始时间 = T0）
    soundLog.notes.length = 0
    key('Enter')
    await flush()
    await wait(40)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(api.markHarvested.mock.calls[0]?.[0]).toEqual({ id: 'p-2', updatedAt: T0 })
        expect(soundLog.notes).toEqual([SOUND_PATTERNS.harvest])
        expect(lastFarm()?.hidden).toEqual(new Set(['p-2']))
      }),
    )
    expect(api.markHarvested).toHaveBeenCalledTimes(1)
    expect(api.markHarvested.mock.calls[0]?.[0]).toEqual({ id: 'p-2', updatedAt: T0 })
    expect(host.querySelector('[data-testid="farm-garden-item"][data-task-id="p-2"]')).toBeNull()
    expect(soundLog.notes).toEqual([SOUND_PATTERNS.harvest])
    expect(lastFarm()?.hidden).toEqual(new Set(['p-2']))
    // 不保存、不再读化身状态、不开面板；回小镇后小镇化身格与朝向不变
    expect(api.saveAvatarState.mock.calls.length).toBe(savedBeforeFarm)
    expect(api.getAvatarState.mock.calls.length).toBe(getBeforeFarm)
    expect(host.querySelector('.pixel-panel')).toBeNull()
    await click(host, 'crumb-overview')
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        const after = lastTownAvatar()
        expect(after?.cell).toEqual(before?.cell)
        expect(after?.facing).toEqual(before?.facing)
      }),
    )
    const after = lastTownAvatar()
    expect(after?.cell).toEqual(before?.cell)
    expect(after?.facing).toEqual(before?.facing)
    expect(api.saveAvatarState.mock.calls.length).toBe(savedBeforeFarm)
  })

  /** 带今天 / 昨天 / 4 天前 done 作物与一个 review 作物的团队：room-1 三株，room-2 一株 review；菜园 p-1 进行中。 */
  const harvestTeam = (): Record<string, unknown> => ({
    ...team,
    rooms: [
      {
        ...(team.rooms[0] as Record<string, unknown>),
        tasks: {
          't-today': { id: 't-today', status: 'done', startedAt: fixed(-3 * HOUR), updatedAt: fixed(-HOUR), goal: '今天完成' },
          't-yesterday': { id: 't-yesterday', status: 'done', startedAt: fixed(-30 * HOUR), updatedAt: fixed(-26 * HOUR), goal: '昨天完成' },
          't-old': { id: 't-old', status: 'done', startedAt: fixed(-5 * 24 * HOUR), updatedAt: fixed(-4 * 24 * HOUR), goal: '四天前完成' }
        }
      },
      { ...(team.rooms[1] as Record<string, unknown>), tasks: { 't-review': { id: 't-review', status: 'review', startedAt: fixed(-HOUR) } } }
    ],
    bots: [{ ...(team.bots[0] as Record<string, unknown>), tasks: [{ id: 'p-1', title: '整理周报', status: 'running', startedAt: fixed(-30 * 60_000), updatedAt: fixed(-5 * 60_000) }] }]
  })
  const DAY = 24 * HOUR
  expect(DAY).toBe(86_400_000)

  it('收获入口：可收获的成熟作物有收获按钮与「可收获」文字（不只靠颜色），非 done 没有收获入口，4 天前的 done 作物进入即隐藏且不出热区；收获按钮可读名称含群名与种类', async () => {
    const host = mountFarm(harvestTeam())
    await flush()
    await click(host, 'open-farm')
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(all(host, 'farm-crop-item').map((el) => el.getAttribute('data-task-id')).sort()).toEqual(['t-review', 't-today', 't-yesterday'])
        expect(all(host, 'farm-harvest-btn').map((b) => b.getAttribute('data-task-id')).sort()).toEqual(['t-today', 't-yesterday'])
        expect(host.querySelector('[data-testid="farm-crop-item"][data-task-id="t-today"]')?.getAttribute('data-harvestable')).toBe('true')
        expect(host.querySelector('[data-testid="farm-crop-item"][data-task-id="t-review"]')?.getAttribute('data-harvestable')).toBe('false')
        expect(host.querySelector('[data-testid="farm-crop-item"][data-task-id="t-today"]')?.textContent).toContain(zh.farmHarvestable)
        expect(host.querySelector('[data-testid="farm-harvest-btn"][data-task-id="t-today"]')?.getAttribute('aria-label')).toBe(zh.farmHarvestAria('平台组', zh.farmSpecies[speciesOf('t-today')]))
        expect(all(host, 'farm-harvest-hit').map((b) => b.getAttribute('data-target-id')).sort()).toEqual(['harvest/plot/room-1/t-today', 'harvest/plot/room-1/t-yesterday'])
        expect(q(host, 'farm-bin-hit')).not.toBeNull()
        expect(q(host, 'farm-bin-button')?.textContent).toBe(zh.farmBinButton)
      }),
    )
    expect(all(host, 'farm-crop-item').map((el) => el.getAttribute('data-task-id')).sort()).toEqual(['t-review', 't-today', 't-yesterday'])
    expect(all(host, 'farm-harvest-btn').map((b) => b.getAttribute('data-task-id')).sort()).toEqual(['t-today', 't-yesterday'])
    expect(host.querySelector('[data-testid="farm-crop-item"][data-task-id="t-today"]')?.getAttribute('data-harvestable')).toBe('true')
    expect(host.querySelector('[data-testid="farm-crop-item"][data-task-id="t-review"]')?.getAttribute('data-harvestable')).toBe('false')
    expect(host.querySelector('[data-testid="farm-crop-item"][data-task-id="t-today"]')?.textContent).toContain(zh.farmHarvestable)
    expect(host.querySelector('[data-testid="farm-crop-item"][data-task-id="t-review"]')?.textContent).not.toContain(zh.farmHarvestable)
    expect(host.querySelector('[data-testid="farm-harvest-btn"][data-task-id="t-today"]')?.getAttribute('aria-label')).toBe(zh.farmHarvestAria('平台组', zh.farmSpecies[speciesOf('t-today')]))
    // 画布：可收获作物有收获子热区（右下角 8×8）；自动入箱的 t-old 没有作物热区也没有收获热区；出货箱有热区
    expect(all(host, 'farm-harvest-hit').map((b) => b.getAttribute('data-target-id')).sort()).toEqual(['harvest/plot/room-1/t-today', 'harvest/plot/room-1/t-yesterday'])
    expect(host.querySelector('[data-testid="farm-crop-hit"][data-task-id="t-old"]')).toBeNull()
    expect(q(host, 'farm-bin-hit')).not.toBeNull()
    expect(q(host, 'farm-bin-button')?.textContent).toBe(zh.farmBinButton)
    // 点作物格的其余区域（作物热区 / 列表作物行）仍打开任务面板：收获是独立入口
    await clickSel(host, '[data-testid="farm-crop-item"][data-task-id="t-today"]')
    expect(q(host, 'farm-private-task-card')).toBeNull()
    expect(host.querySelector('.pixel-floating-panel')).not.toBeNull()
    key('Escape')
    await flush()
  })

  it('点收获按钮或画布收获子热区：只调本机 markHarvested({id,updatedAt})、立即从列表与热区隐藏、播 harvest 音效；正常动态效果播收获动画与出货箱提示约 450ms 后移除；减少动态效果直接消失', async () => {
    const host = mountFarm(harvestTeam())
    await flush()
    await click(host, 'open-farm')
    await wait(60)
    soundLog.notes.length = 0
    await clickSel(host, '[data-testid="farm-harvest-btn"][data-task-id="t-today"]')
    expect(api.markHarvested).toHaveBeenCalledTimes(1)
    expect(api.markHarvested.mock.calls[0]?.[0]).toEqual({ id: 't-today', updatedAt: fixed(-HOUR) })
    expect(host.querySelector('[data-testid="farm-crop-item"][data-task-id="t-today"]')).toBeNull()
    expect(host.querySelector('[data-testid="farm-harvest-btn"][data-task-id="t-today"]')).toBeNull()
    // 点按钮本身还有一声界面 click（既有全局 onClick），收获音效恰播一次
    expect(soundLog.notes.filter((notes) => notes === SOUND_PATTERNS.harvest)).toHaveLength(1)
    expect(soundLog.notes.length).toBeLessThanOrEqual(2)
    expect(q(host, 'farm-harvest-effect')?.textContent).toBe(zh.farmHarvestEffect)
    expect(q(host, 'farm-bin-cue')?.textContent).toBe(zh.farmBinCue)
    expect(q(host, 'farm-effects')?.getAttribute('aria-hidden')).toBe('true')
    await wait(600)
    expect(q(host, 'farm-harvest-effect')).toBeNull()
    expect(q(host, 'farm-bin-cue')).toBeNull()
    // 画布子热区收获另一株
    await click(host, 'farm-harvest-hit')
    expect(api.markHarvested).toHaveBeenCalledTimes(2)
    expect(api.markHarvested.mock.calls[1]?.[0]).toEqual({ id: 't-yesterday', updatedAt: fixed(-26 * HOUR) })
    expect(all(host, 'farm-harvest-btn')).toEqual([])
    expect(all(host, 'farm-harvest-hit')).toEqual([])
    expect(lastFarm()?.hidden).toEqual(new Set(['t-today', 't-yesterday', 't-old']))
    // 减少动态效果：收获直接消失，不渲染动画覆盖层
    const mm = vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: true, addEventListener: () => {}, removeEventListener: () => {} } as never)
    api.getHarvested.mockResolvedValue([])
    api.markHarvested.mockClear()
    const still = mountFarm(harvestTeam())
    await flush()
    await click(still, 'open-farm')
    await wait(60)
    await clickSel(still, '[data-testid="farm-harvest-btn"][data-task-id="t-today"]')
    expect(api.markHarvested).toHaveBeenCalledTimes(1)
    expect(api.markHarvested.mock.calls[0]?.[0]).toEqual({ id: 't-today', updatedAt: fixed(-HOUR) })
    expect(still.querySelector('[data-testid="farm-crop-item"][data-task-id="t-today"]')).toBeNull()
    expect(q(still, 'farm-harvest-effect')).toBeNull()
    expect(q(still, 'farm-bin-cue')).toBeNull()
    mm.mockRestore()
  })

  it('本机已收获标记：getHarvested 返回的 id 进入即隐藏且不可收获；标记失败只影响下次启动前的会话（本次仍隐藏）；只读宿主可收获且零远端调用', async () => {
    api.getHarvested.mockResolvedValue(['t-yesterday'])
    api.markHarvested.mockRejectedValue(new Error('EIO'))
    const host = mountFarm({ ...harvestTeam(), readOnly: true })
    await flush()
    await click(host, 'open-farm')
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(api.getHarvested.mock.calls[0]).toEqual([])
        expect(all(host, 'farm-harvest-btn').map((b) => b.getAttribute('data-task-id'))).toEqual(['t-today'])
      }),
    )
    expect(api.getHarvested).toHaveBeenCalledTimes(1)
    expect(api.getHarvested.mock.calls[0]).toEqual([])
    expect(host.querySelector('[data-testid="farm-crop-item"][data-task-id="t-yesterday"]')).toBeNull()
    expect(all(host, 'farm-harvest-btn').map((b) => b.getAttribute('data-task-id'))).toEqual(['t-today'])
    await click(host, 'farm-harvest-btn')
    expect(api.markHarvested).toHaveBeenCalledTimes(1)
    expect(host.querySelector('[data-testid="farm-crop-item"][data-task-id="t-today"]')).toBeNull()
    expect(lastFarm()?.hidden).toEqual(new Set(['t-today', 't-yesterday', 't-old']))
  })

  it('本机已收获标记按主机整体替换：换主机后重新进入农场读到新主机的标记，不与上一主机并集（上一主机的标记不再隐藏作物）', async () => {
    const snapshotOf = (hostId: string): unknown => ({ status: 'online', capabilityMode: 'legacy', versionHint: null, counts: { bots: 2, rooms: 2, sections: 2, agents: 0 }, revision: 1, lastEventAt: null, hostId })
    api.getHarvested.mockResolvedValue(['t-yesterday'])
    const payload = harvestTeam()
    const host = mountFarm(payload, { snapshot: snapshotOf('host-a') })
    try {
      await flush()
      await click(host, 'open-farm')
      await wait(60)
      // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
      await waitUntil(() =>
        meets(() => {
          expect(lastFarm()?.hidden).toContain('t-yesterday')
        }),
      )
      expect(host.querySelector('[data-testid="farm-crop-item"][data-task-id="t-yesterday"]')).toBeNull()
      expect(lastFarm()?.hidden).toContain('t-yesterday')
      // 回小镇，换到主机 b（它没有任何标记），再进农场：读到空集并整体替换，t-yesterday 重新可见
      await click(host, 'crumb-overview')
      await wait(60)
      api.getHarvested.mockResolvedValue([])
      render(<Shell lang="zh" platform="linux" team={payload} online={true} atlas={realAtlas} spec={realSpec} now={() => T0} snapshot={snapshotOf('host-b') as never} />, host)
      await flush()
      await click(host, 'open-farm')
      await wait(60)
      // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
      await waitUntil(() =>
        meets(() => {
          expect(host.querySelector('[data-testid="farm-crop-item"][data-task-id="t-yesterday"]')).not.toBeNull()
        }),
      )
      expect(api.getHarvested).toHaveBeenCalledTimes(2)
      expect(host.querySelector('[data-testid="farm-crop-item"][data-task-id="t-yesterday"]')).not.toBeNull()
      expect(lastFarm()?.hidden).not.toContain('t-yesterday')
    } finally {
      // 带主机快照的挂载会让账本 effect 写这两个主机的本机缓存：清掉，不带给后面的账本 / 日报用例
      for (const hostId of ['host-a', 'host-b']) {
        localStorage.removeItem(`${LEDGER_STORAGE_PREFIX}${hostId}`)
        localStorage.removeItem(`${DAILY_READ_STORAGE_PREFIX}${hostId}`)
      }
    }
  })

  it('换主机后乐观收获不泄漏：host-a 收获一株后不刷新切到 host-b 再进农场，该株重新可见（会话乐观集随主机清空），host-a 晚到的本机标记应答被丢弃', async () => {
    const snapshotOf = (hostId: string): unknown => ({ status: 'online', capabilityMode: 'legacy', versionHint: null, counts: { bots: 2, rooms: 2, sections: 2, agents: 0 }, revision: 1, lastEventAt: null, hostId })
    const lateA: { resolve: ((ids: string[]) => void) | null } = { resolve: null }
    api.getHarvested.mockImplementationOnce(() => new Promise<string[]>((resolve) => (lateA.resolve = resolve))) // host-a 的那次读取先挂着
    const payload = harvestTeam()
    const host = mountFarm(payload, { snapshot: snapshotOf('host-a') })
    try {
      await flush()
      await click(host, 'open-farm')
      await wait(60)
      // 在 host-a 收获 t-yesterday：进会话乐观集，立即隐藏
      await clickSel(host, '[data-testid="farm-harvest-btn"][data-task-id="t-yesterday"]')
      expect(lastFarm()?.hidden).toContain('t-yesterday')
      // 回小镇，不刷新切到 host-b（本机没有标记）再进农场：乐观集随主机清空，t-yesterday 重新可见
      await click(host, 'crumb-overview')
      await wait(60)
      api.getHarvested.mockResolvedValue([])
      render(<Shell lang="zh" platform="linux" team={payload} online={true} atlas={realAtlas} spec={realSpec} now={() => T0} snapshot={snapshotOf('host-b') as never} />, host)
      await flush()
      await click(host, 'open-farm')
      await wait(60)
      // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
      await waitUntil(() =>
        meets(() => {
          expect(host.querySelector('[data-testid="farm-crop-item"][data-task-id="t-yesterday"]')).not.toBeNull()
        }),
      )
      expect(api.getHarvested).toHaveBeenCalledTimes(2)
      expect(lastFarm()?.hidden).not.toContain('t-yesterday')
      expect(host.querySelector('[data-testid="farm-crop-item"][data-task-id="t-yesterday"]')).not.toBeNull()
      // host-a 的那次读取这时才回来（带着 t-today）：主机已经换了，这份应答丢弃，t-today 不被隐藏
      lateA.resolve?.(['t-today'])
      await flush()
      await wait(20)
      expect(lastFarm()?.hidden).not.toContain('t-today')
    } finally {
      for (const hostId of ['host-a', 'host-b']) {
        localStorage.removeItem(`${LEDGER_STORAGE_PREFIX}${hostId}`)
        localStorage.removeItem(`${DAILY_READ_STORAGE_PREFIX}${hostId}`)
      }
    }
  })

  it('出货箱 Enter 回焦：化身走到出货箱旁按 Enter 打开（没有触发控件、焦点在 body），关闭后回焦舞台容器并令其可聚焦（tabIndex=-1），焦点不落空', async () => {
    const host = mountFarm(farmTeam())
    await flush()
    await click(host, 'open-farm')
    await wait(40)
    // 从出生格 (1,2) 绕过菜园土垄（第 1 行 x 0..3）走到出货箱 (2,0) 右侧的 (3,0)：右三步到 (4,2)，上两步到 (4,0)，左一步
    for (const code of ['ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowUp', 'ArrowUp', 'ArrowLeft']) {
      key(code)
      await flush()
      await wait(40)
    }
    expect(lastFarm()?.avatar?.cell).toEqual({ x: 3, y: 0 })
    expect(q(host, 'avatar-prompt')?.textContent).toBe(zh.farmBinPrompt)
    // 没有触发控件：焦点落在 body 上按 Enter
    ;(document.activeElement as HTMLElement | null)?.blur()
    expect(document.activeElement).toBe(document.body)
    key('Enter')
    await flush()
    expect(q(host, 'farm-bin-panel')).not.toBeNull()
    expect(document.activeElement).toBe(q(host, 'farm-bin-close'))
    key('Escape')
    await flush()
    expect(q(host, 'farm-bin-panel')).toBeNull()
    const stage = q(host, 'farm-canvas')?.parentElement ?? null
    expect(stage).not.toBeNull()
    expect(document.activeElement).toBe(stage)
    expect(stage?.getAttribute('tabindex')).toBe('-1')
  })

  it('化身提示挂载即定位：农场化身走到出货箱旁，「看出货箱」提示一出现就带 left / top（不等下一帧重绘——农场视图纯 tick 推进不重绘），再按越界方向键位置不变', async () => {
    const host = mountFarm(harvestTeam())
    await flush()
    await click(host, 'open-farm')
    await wait(40)
    expect(q(host, 'avatar-prompt')).toBeNull()
    const px = /^-?\d+(\.\d+)?px$/
    const labels: string[] = []
    // 与回焦用例同一条路：右三步到 (4,2)，上两步到 (4,0)，左一步到 (3,0)——邻出货箱 (2,0)「看出货箱」；途中路过可收获作物时提示「收获」。
    // 每一步提示只要出现就必须已经带位置：提示挂载的那一帧 ref 还是 null，不能等「后续重绘」补写
    for (const code of ['ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowUp', 'ArrowUp']) {
      key(code)
      await flush()
      await wait(40)
      const prompt = q<HTMLElement>(host, 'avatar-prompt')
      if (prompt !== null) {
        expect(prompt.style.left).toMatch(px)
        expect(prompt.style.top).toMatch(px)
        labels.push(prompt.textContent ?? '')
      }
    }
    key('ArrowLeft')
    await flush()
    await wait(40)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        const first = q<HTMLElement>(host, 'avatar-prompt')
        expect(lastFarm()?.avatar?.cell).toEqual({ x: 3, y: 0 })
        expect(first?.textContent).toBe(zh.farmBinPrompt)
        expect(labels).toContain(zh.farmHarvestPrompt)
      }),
    )
    const first = q<HTMLElement>(host, 'avatar-prompt')
    expect(lastFarm()?.avatar?.cell).toEqual({ x: 3, y: 0 })
    expect(first?.textContent).toBe(zh.farmBinPrompt)
    expect(first?.style.left).toMatch(px)
    expect(first?.style.top).toMatch(px)
    // 途中至少出现过一次「收获」提示（它才是首次挂载的那条）
    expect(labels).toContain(zh.farmHarvestPrompt)
    // 再上越界不动（第 0 行是顶行）：化身与提示位置都不变
    key('ArrowUp')
    await flush()
    await wait(40)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(lastFarm()?.avatar?.cell).toEqual({ x: 3, y: 0 })
        expect(q<HTMLElement>(host, 'avatar-prompt')?.style.left).toBe(first?.style.left)
        expect(q<HTMLElement>(host, 'avatar-prompt')?.style.top).toBe(first?.style.top)
      }),
    )
    expect(lastFarm()?.avatar?.cell).toEqual({ x: 3, y: 0 })
    expect(q<HTMLElement>(host, 'avatar-prompt')?.style.left).toBe(first?.style.left)
    expect(q<HTMLElement>(host, 'avatar-prompt')?.style.top).toBe(first?.style.top)
  })

  it('出货箱面板经热区打开后不等下一帧立刻 Escape：焦点回到热区（打开时聚焦关闭按钮在 DOM 提交后同步完成；慢机器上关闭前不会被补刷的 effect 把焦点拉进已卸载的面板）', async () => {
    const host = mountFarm(harvestTeam())
    await flush()
    await click(host, 'open-farm')
    await wait(40)
    const hit = q<HTMLButtonElement>(host, 'farm-bin-hit')
    hit.focus()
    // 不走 click 帮手（它内部 wait(40) 会让 passive effect 刷完）：只让渲染提交（微任务），不碰宏任务——
    // happy-dom 的 requestAnimationFrame 是 setImmediate，等任何一次宏任务 passive effect 就刷了；
    // 打开面板的 passive effect 若还没刷，Preact 会在下一次重绘前先补刷它
    hit.click()
    for (let i = 0; i < 5; i++) await Promise.resolve()
    expect(q(host, 'farm-bin-panel')).not.toBeNull()
    key('Escape')
    await flush()
    expect(q(host, 'farm-bin-panel')).toBeNull()
    expect(document.activeElement).toBe(hit)
  })

  it('出货箱面板：按钮 / 画布热区 / 化身相邻 Enter 都能打开；今天与昨天按固定种类顺序计数（data-species / data-count），空日空态，不显示金额；Escape 关闭焦点回触发按钮；计数不看本机标记', async () => {
    const host = mountFarm(harvestTeam())
    await flush()
    await click(host, 'open-farm')
    await wait(60)
    const binBtn = q<HTMLButtonElement>(host, 'farm-bin-button')
    binBtn.focus()
    await click(host, 'farm-bin-button')
    const panel = q(host, 'farm-bin-panel')
    expect(panel).not.toBeNull()
    expect(panel?.getAttribute('role')).toBe('dialog')
    expect(panel?.getAttribute('aria-label')).toBe(zh.farmBinTitle)
    expect(q(host, 'farm-bin-today')?.textContent).toBe(zh.farmBinToday)
    expect(q(host, 'farm-bin-yesterday')?.textContent).toBe(zh.farmBinYesterday)
    const rows = (testid: string): string[][] => [...(q(host, testid)?.querySelectorAll<HTMLElement>('[data-testid="farm-bin-row"]') ?? [])].map((row) => [row.dataset.species ?? '', row.dataset.count ?? '', row.textContent ?? ''])
    const sToday = speciesOf('t-today')
    const sYesterday = speciesOf('t-yesterday')
    expect(rows('farm-bin-today-list')).toEqual([[sToday, '1', zh.farmBinRow(zh.farmSpecies[sToday], 1)]])
    expect(rows('farm-bin-yesterday-list')).toEqual([[sYesterday, '1', zh.farmBinRow(zh.farmSpecies[sYesterday], 1)]])
    // 不显示金额 / 货币 / 小数：面板文字只有种类名、计数与分组标题
    expect(panel?.textContent).not.toMatch(/[¥$€£]|\d+\.\d+/)
    // 焦点进面板；Escape 关闭后回到触发按钮
    expect(document.activeElement).toBe(q(host, 'farm-bin-close'))
    key('Escape')
    await flush()
    expect(q(host, 'farm-bin-panel')).toBeNull()
    expect(document.activeElement).toBe(binBtn)
    // 画布热区打开；面板开着时方向键不动农场化身；Escape 回热区
    const hit = q<HTMLButtonElement>(host, 'farm-bin-hit')
    hit.focus()
    await click(host, 'farm-bin-hit')
    expect(q(host, 'farm-bin-panel')).not.toBeNull()
    const cellBefore = lastFarm()?.avatar?.cell
    key('ArrowRight')
    await flush()
    await wait(40)
    expect(lastFarm()?.avatar?.cell).toEqual(cellBefore)
    key('Escape')
    await flush()
    expect(q(host, 'farm-bin-panel')).toBeNull()
    expect(document.activeElement).toBe(hit)
    // 空日空态：没有今天 / 昨天 done 作物时两组都显示空态
    const quiet = mountFarm(team)
    await flush()
    await click(quiet, 'open-farm')
    await wait(60)
    await click(quiet, 'farm-bin-button')
    expect(q(quiet, 'farm-bin-today-empty')?.textContent).toBe(zh.farmBinEmpty)
    expect(q(quiet, 'farm-bin-yesterday-empty')?.textContent).toBe(zh.farmBinEmpty)
    // 本机标记不改变计数：收获一株后重开面板，今天仍是 1
    await click(host, 'farm-bin-button')
    await click(host, 'farm-bin-close')
    await click(host, 'farm-harvest-btn')
    await click(host, 'farm-bin-button')
    expect(rows('farm-bin-today-list')).toEqual([[sToday, '1', zh.farmBinRow(zh.farmSpecies[sToday], 1)]])
  })

  it('English：收获与出货箱文案是英文（可收获 / 收获 / 看出货箱 / 出货箱 / 今天 / 昨天 / 空态 / 计数行），数据名称原样', async () => {
    const host = mountFarm(harvestTeam(), { lang: 'en' })
    await flush()
    await click(host, 'open-farm')
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        const btn = host.querySelector('[data-testid="farm-harvest-btn"][data-task-id="t-today"]')
        expect(q(host, 'farm-bin-button')?.textContent).toBe(en.farmBinButton)
        expect(host.querySelector('[data-testid="farm-crop-item"][data-task-id="t-today"]')?.textContent).toContain(en.farmHarvestable)
        expect(btn?.textContent).toBe(en.farmHarvestable)
        expect(btn?.getAttribute('aria-label')).toBe(en.farmHarvestAria('平台组', en.farmSpecies[speciesOf('t-today')]))
      }),
    )
    expect(q(host, 'farm-bin-button')?.textContent).toBe(en.farmBinButton)
    expect(host.querySelector('[data-testid="farm-crop-item"][data-task-id="t-today"]')?.textContent).toContain(en.farmHarvestable)
    const btn = host.querySelector('[data-testid="farm-harvest-btn"][data-task-id="t-today"]')
    expect(btn?.textContent).toBe(en.farmHarvestable)
    expect(btn?.getAttribute('aria-label')).toBe(en.farmHarvestAria('平台组', en.farmSpecies[speciesOf('t-today')]))
    // 相邻提示：走到成熟作物下方走道的化身头顶显示 Harvest
    await click(host, 'farm-bin-button')
    expect(q(host, 'farm-bin-panel')?.getAttribute('aria-label')).toBe(en.farmBinTitle)
    expect(q(host, 'farm-bin-today')?.textContent).toBe(en.farmBinToday)
    expect(q(host, 'farm-bin-yesterday')?.textContent).toBe(en.farmBinYesterday)
    expect(q(host, 'farm-bin-close')?.textContent).toBe(en.farmBinClose)
    expect(q(host, 'farm-bin-row')?.textContent).toBe(en.farmBinRow(en.farmSpecies[speciesOf('t-today')], 1))
    key('Escape')
    await flush()
    await click(host, 'farm-harvest-btn')
    expect(q(host, 'farm-harvest-effect')?.textContent).toBe(en.farmHarvestEffect)
    expect(q(host, 'farm-bin-cue')?.textContent).toBe(en.farmBinCue)
    // 收获相关文案在 English 下没有未本地化中文
    for (const testid of ['farm-bin-button', 'farm-harvest-effect', 'farm-bin-cue', 'farm-crop-list', 'farm-garden']) {
      const el = q(host, testid)
      // 群名、任务目标是数据（中文），只检查收获 / 出货箱相关文字：列表里的「可收获」文字与按钮
      if (testid === 'farm-crop-list' || testid === 'farm-garden') {
        for (const node of el?.querySelectorAll('.pixel-farm__crop-harvestable, .pixel-farm__harvest') ?? []) expect(node.textContent).not.toMatch(/[\u4e00-\u9fff]/)
      } else expect(el?.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    }
  })

  it('作物模型页面可见时最多每分钟重算一次：同一分钟内团队数据变化不立即反映，过一分钟后随动画时钟补算', async () => {
    const clock = { now: T0 }
    const base = farmTeam()
    useRealScene(base)
    const host = mount({ team: base, atlas: realAtlas, spec: realSpec, now: () => clock.now })
    await flush()
    await wait(40)
    await click(host, 'open-farm')
    const has = (): boolean => all(host, 'farm-crop-item').some((el) => el.dataset.taskId === 't-9')
    expect(has()).toBe(false)
    const rooms = base['rooms'] as { tasks?: Record<string, unknown> }[]
    const next = { ...base, rooms: [rooms[0], { ...rooms[1], tasks: { ...rooms[1]?.tasks, 't-9': { id: 't-9', status: 'active', startedAt: T0, goal: '新增任务' } } }] }
    useRealScene(next)
    render(<Shell lang="zh" platform="linux" team={next} online={true} atlas={realAtlas} spec={realSpec} now={() => clock.now} />, host)
    await flush()
    await wait(40)
    // 同一分钟：团队数据变了也不重算（最多每分钟一次）
    expect(has()).toBe(false)
    clock.now = T0 + DAYLIGHT_MINUTE_MS + 1000
    await wait(BEAT_MS * 4)
    await flush()
    expect(has()).toBe(true)
  })

  it('English：农场界面文案是英文（群名与任务目标是数据，原样显示）', async () => {
    const host = mountFarm(farmTeam(), { lang: 'en' })
    await flush()
    await wait(40)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(q(host, 'open-farm')?.textContent).toBe(en.farmEntry)
      }),
    )
    expect(q(host, 'open-farm')?.textContent).toBe(en.farmEntry)
    await click(host, 'open-farm')
    expect(q(host, 'crumb-farm')?.textContent).toBe(en.farmCrumb)
    expect(q(host, 'farm-canvas')?.getAttribute('aria-label')).toBe(en.farmViewLabel)
    expect(q(host, 'farm-garden')?.querySelector('h2')?.textContent).toBe(en.farmGardenLabel)
    const items = all(host, 'farm-crop-item')
    expect(items[0]?.querySelector('.pixel-farm__crop-form')?.textContent).toBe(en.farmCropHeading)
    expect(items[0]?.querySelector('.pixel-farm__crop-status')?.textContent).toBe('Review')
    expect(items[0]?.querySelector('.pixel-farm__crop-goal')?.textContent).toBe('补验收测试')
    expect(q(host, 'farm-empty')).toBeNull()
  })
})

describe('Shell > 本机成长账本（pixel-town-ledger）', () => {
  const HOST_A = 'a'.repeat(64)
  const HOST_B = 'b'.repeat(64)
  const KEY_A = LEDGER_STORAGE_PREFIX + HOST_A
  const KEY_B = LEDGER_STORAGE_PREFIX + HOST_B
  const SENTINEL = 'SENTINEL-LEDGER-BODY-7d2a'
  const DONE_AT = Date.UTC(2026, 10, 24, 2)
  const ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  const DONE_DAY = localDayKey(DONE_AT, ZONE)
  const USAGE = {
    owners: [{ key: 'bot-alice', kind: 'bot', id: 'bot-alice', name: 'Alice' }],
    models: [{ key: 'deepseek/chat', provider: 'deepseek', model: 'chat', name: 'DeepSeek Chat', providerName: 'DeepSeek' }],
    kinds: ['chat'],
    rows: [
      ['2026-11-20 10', 0, 0, 0, 10, 0, 0, 5, 2],
      ['2026-11-21 10', 0, 0, 0, 10, 0, 0, 5, 2],
      ['2026-11-22 10', 0, 0, 0, 10, 0, 0, 5, 2]
    ],
    now: '2026-11-24 13',
    scanning: false
  }
  /** room-1 带一条 done 与一条 active 任务，正文类字段全是哨兵：账本只能记 id / 计数 / 日期。 */
  const ledgerTeam = () => ({
    ...team,
    rooms: [
      {
        ...team.rooms[0],
        tasks: {
          't-done': { id: 't-done', status: 'done', updatedAt: DONE_AT, botId: 'bot-alice', goal: SENTINEL, summary: SENTINEL, result: SENTINEL },
          't-active': { id: 't-active', status: 'active', updatedAt: DONE_AT, botId: 'bot-alice', goal: SENTINEL }
        }
      },
      team.rooms[1]
    ]
  })
  const snapshotWith = (hostId?: string): unknown => ({
    status: 'online',
    capabilityMode: 'legacy',
    versionHint: null,
    counts: { bots: 2, rooms: 2, sections: 2, agents: 0 },
    revision: 1,
    lastEventAt: null,
    ...(hostId === undefined ? {} : { hostId })
  })
  type Call = (endpoint: string, payload: Record<string, unknown>) => Promise<PixelCallResult>
  /** 给 window.dshPixel 换上只记录 (endpoint, payload) 的 call 替身；usage 之外一律 ok 空应答。 */
  function stubCall(usage: () => Promise<PixelCallResult>): Mock<Call> {
    const call = vi.fn<Call>((endpoint) => (endpoint === 'usage' ? usage() : Promise.resolve({ ok: true, value: null })))
    ;(window as unknown as { dshPixel?: unknown }).dshPixel = { call }
    return call
  }
  const readCache = (key: string): Record<string, unknown> | null => {
    const raw = localStorage.getItem(key)
    return raw === null ? null : (JSON.parse(raw) as Record<string, unknown>)
  }
  const ledgerKeys = (): string[] => {
    const out: string[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (key !== null && key.startsWith(LEDGER_STORAGE_PREFIX)) out.push(key)
    }
    return out.sort()
  }
  afterEach(() => {
    for (const key of ledgerKeys()) localStorage.removeItem(key)
    delete (window as { dshPixel?: unknown }).dshPixel
  })

  it('在线且快照带主机标识时经 usage 读交互日并写当前主机缓存：payload 仅 timeZone、键含 hostId、内容无正文哨兵、无新增 DOM / 文案', async () => {
    const call = stubCall(async () => ({ ok: true, value: USAGE }))
    const host = mount({ team: ledgerTeam(), snapshot: snapshotWith(HOST_A) })
    await expect.poll(() => readCache(KEY_A)).not.toBeNull()
    await flush()
    // 只读 usage：请求只带本机时区，不带 botId / 地址 / 凭据
    expect(call.mock.calls.map((c) => c[0])).toEqual(['usage'])
    const payload = call.mock.calls[0]?.[1] as Record<string, unknown>
    expect(Object.keys(payload).sort()).toEqual(['timeZone'])
    expect(payload['timeZone']).toBe(ZONE)
    // 键：前缀 + 不透明主机标识，恰一个，不含任何地址明文
    expect(ledgerKeys()).toEqual([KEY_A])
    expect(KEY_A).not.toMatch(/https?:|\//)
    // 缓存：版本 1、只记 done 的 id 与本地日、计数与交互日正确
    const cache = readCache(KEY_A) as { version: number; tasks: Record<string, { date: string }>; ledger: { totalCompleted: number; byDay: Record<string, number>; byBot: Record<string, { completed: number; interactionDays: number }> } }
    expect(cache.version).toBe(TOWN_LEDGER_VERSION)
    expect(Object.keys(cache.tasks)).toEqual(['t-done'])
    expect(cache.tasks['t-done']?.date).toBe(DONE_DAY)
    expect(cache.ledger.totalCompleted).toBe(1)
    expect(cache.ledger.byDay).toEqual({ [DONE_DAY]: 1 })
    expect(cache.ledger.byBot).toEqual({ 'bot-alice': { completed: 1, interactionDays: 3 } })
    // 内容不含正文类字段与哨兵
    const text = localStorage.getItem(KEY_A) as string
    for (const forbidden of [SENTINEL, 'goal', 'summary', 'result', 'title', 'notes', 'http']) expect(text).not.toContain(forbidden)
    // 无界面：没有新增 DOM 元素或文案
    expect(host.querySelector('[data-testid*="ledger"]')).toBeNull()
    expect(host.querySelector('[class*="ledger"]')).toBeNull()
    expect(host.textContent).not.toMatch(/账本|ledger/i)
    expect(host.querySelector('[data-testid="overview"]')).not.toBeNull()
  })

  it('usage 失败、拒绝或畸形都静默降级：仍写入只完成任务缓存，interactionDays 为 0，页面不崩', async () => {
    const outcomes: Array<() => Promise<PixelCallResult>> = [
      async () => ({ ok: false, reason: 'server-error', error: 'boom' }),
      async () => {
        throw new Error('ipc down')
      },
      async () => ({ ok: true, value: 'not-an-object' }),
      async () => ({ ok: true, value: { rows: 'nope' } })
    ]
    for (const outcome of outcomes) {
      localStorage.removeItem(KEY_A)
      stubCall(outcome)
      const host = mount({ team: ledgerTeam(), snapshot: snapshotWith(HOST_A) })
      await expect.poll(() => readCache(KEY_A)?.['ledger']).not.toBeNull()
      await flush()
      const cache = readCache(KEY_A) as { ledger: { totalCompleted: number; byBot: Record<string, { completed: number; interactionDays: number }> } }
      expect(cache.ledger.totalCompleted).toBe(1)
      expect(cache.ledger.byBot).toEqual({ 'bot-alice': { completed: 1, interactionDays: 0 } })
      expect(host.querySelector('[data-testid="overview"]')).not.toBeNull()
      render(null, host)
      for (let i = hosts.length - 1; i >= 0; i--) if (hosts[i] === host) hosts.splice(i, 1)
    }
  })

  it('主机隔离：换主机写不同键、互不串账；离线或快照无主机标识时不读 usage、不写缓存', async () => {
    const call = stubCall(async () => ({ ok: true, value: USAGE }))
    // 快照无 hostId：不读、不写
    const bare = mount({ team: ledgerTeam(), snapshot: snapshotWith() })
    await flush()
    expect(call).not.toHaveBeenCalled()
    expect(ledgerKeys()).toEqual([])
    render(null, bare)
    // 离线即便带 hostId 也不读、不写
    const offline = mount({ team: ledgerTeam(), online: false, snapshot: snapshotWith(HOST_A) })
    await flush()
    expect(call).not.toHaveBeenCalled()
    expect(ledgerKeys()).toEqual([])
    render(null, offline)
    // 主机 A
    mount({ team: ledgerTeam(), snapshot: snapshotWith(HOST_A) })
    await expect.poll(() => readCache(KEY_A)).not.toBeNull()
    await flush()
    expect(ledgerKeys()).toEqual([KEY_A])
    // 主机 B：另一个键，A 的缓存原样保留
    mount({ team: ledgerTeam(), snapshot: snapshotWith(HOST_B) })
    await expect.poll(() => readCache(KEY_B)).not.toBeNull()
    await flush()
    expect(ledgerKeys()).toEqual([KEY_A, KEY_B])
    expect(call.mock.calls.map((c) => c[0])).toEqual(['usage', 'usage'])
    expect(readCache(KEY_A)?.['ledger']).toEqual(readCache(KEY_B)?.['ledger'])
    // B 的缓存只在 B 的键下：去掉 A 后 B 不受影响
    localStorage.removeItem(KEY_A)
    expect(readCache(KEY_B)).not.toBeNull()
  })

  it('旧主机的迟到应答按主机与取消标记丢弃：换主机后 A 的 usage 晚到也不写进 B', async () => {
    let resolveA: (value: PixelCallResult) => void = () => {}
    let calls = 0
    const call = vi.fn<Call>((endpoint) => {
      if (endpoint !== 'usage') return Promise.resolve({ ok: true, value: null })
      calls += 1
      if (calls === 1) return new Promise<PixelCallResult>((resolve) => {
        resolveA = resolve
      })
      // B 自己的 usage 只交互 1 天：与 A 的（3 天）可区分
      return Promise.resolve({ ok: true, value: { ...USAGE, rows: USAGE.rows.slice(0, 1) } })
    })
    ;(window as unknown as { dshPixel?: unknown }).dshPixel = { call }
    // 主机 A：usage 悬而不决，先按只完成任务落账
    const first = mount({ team: ledgerTeam(), snapshot: snapshotWith(HOST_A) })
    await expect.poll(() => readCache(KEY_A)?.['ledger']).not.toBeNull()
    expect(call).toHaveBeenCalledTimes(1)
    // 切到主机 B（卸载 A = 旧 effect 清理，A 的取消标记置位）
    render(null, first)
    mount({ team: ledgerTeam(), snapshot: snapshotWith(HOST_B) })
    await expect.poll(() => (readCache(KEY_B) as { ledger?: { byBot?: Record<string, { interactionDays: number }> } } | null)?.['ledger']?.['byBot']?.['bot-alice']?.interactionDays).toBe(1)
    expect(call).toHaveBeenCalledTimes(2)
    const bBefore = localStorage.getItem(KEY_B)
    const aBefore = localStorage.getItem(KEY_A)
    expect(aBefore).toContain('"interactionDays":0')
    // A 的 usage 现在才到：A 已被取消标记挡住、B 按主机不认 A 的应答，两边缓存都不变
    resolveA({ ok: true, value: USAGE })
    await flush()
    await flush()
    expect(localStorage.getItem(KEY_B)).toBe(bBefore)
    expect(localStorage.getItem(KEY_A)).toBe(aBefore)
  })

  it('存储抛错不崩：localStorage 不可用时账本静默，页面照常渲染', async () => {
    stubCall(async () => ({ ok: true, value: USAGE }))
    const spy = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    try {
      const host = mount({ team: ledgerTeam(), snapshot: snapshotWith(HOST_A) })
      await flush()
      await flush()
      expect(host.querySelector('[data-testid="overview"]')).not.toBeNull()
      expect(ledgerKeys()).toEqual([])
    } finally {
      spy.mockRestore()
    }
  })

  it('按五字段任务签名触发：团队对象换新但内容不变时不重读账本缓存、不重解析 usage、不重读 usage；签名变化才重算且仍不重读 usage', async () => {
    const call = stubCall(async () => ({ ok: true, value: USAGE }))
    const getSpy = vi.spyOn(localStorage, 'getItem')
    const ledgerReads = (): number => getSpy.mock.calls.filter((c) => c[0] === KEY_A).length
    const host = document.createElement('div')
    document.body.appendChild(host)
    hosts.push(host)
    const props = (t: unknown): Record<string, unknown> => ({ team: t, snapshot: snapshotWith(HOST_A) })
    const rerenderWith = (t: unknown): void => render(<Shell lang="zh" platform="linux" team={team} online={true} atlas={atlas} spec={spec} {...props(t)} />, host)
    rerenderWith(ledgerTeam())
    await expect.poll(() => (readCache(KEY_A) as { ledger: { byBot: Record<string, { interactionDays: number }> } } | null)?.['ledger']?.['byBot']?.['bot-alice']?.interactionDays).toBe(3)
    await flush()
    const readsAfterSettle = ledgerReads()
    expect(call).toHaveBeenCalledTimes(1)
    expect(readsAfterSettle).toBeGreaterThan(0)
    // 同一内容的 team 新对象（浅拷贝 / 深拷贝）：签名不变 → 不读账本键、不重读 usage
    rerenderWith({ ...ledgerTeam() })
    await flush()
    rerenderWith(JSON.parse(JSON.stringify(ledgerTeam()) as string))
    await flush()
    expect(ledgerReads()).toBe(readsAfterSettle)
    expect(call).toHaveBeenCalledTimes(1)
    // 签名变化（t-active → done）：重算一次（读账本键）、缓存更新为 2；usage 仍不重读
    const changed = ledgerTeam() as { rooms: { tasks: Record<string, { status: string }> }[] }
    ;(changed.rooms[0] as { tasks: Record<string, { status: string }> }).tasks['t-active']!.status = 'done'
    rerenderWith(changed)
    await expect.poll(() => (readCache(KEY_A) as { ledger: { totalCompleted: number } } | null)?.['ledger']?.totalCompleted).toBe(2)
    expect(ledgerReads()).toBeGreaterThan(readsAfterSettle)
    expect(call).toHaveBeenCalledTimes(1)
    getSpy.mockRestore()
  })
})

describe('Shell > 小镇发展（pixel-town-development）', () => {
  const PROJECTS: readonly TownProject[] = parseTownProjects(TOWN_PROJECTS_TABLE)
  const HOST_A = 'c'.repeat(64)
  const HOST_B = 'd'.repeat(64)
  const LEDGER_KEY_A = `${LEDGER_STORAGE_PREFIX}${HOST_A}`
  const CELEBRATED_KEY_A = `${CELEBRATED_STORAGE_PREFIX}${HOST_A}`
  const CELEBRATED_KEY_B = `${CELEBRATED_STORAGE_PREFIX}${HOST_B}`
  const DONE_AT = Date.UTC(2026, 10, 24, 2)
  /** room-1 带 count 个 done 任务（账本累计数 = count）；readOnly 为只读宿主。 */
  const doneTeam = (count: number, readOnly = false): Record<string, unknown> => ({
    ...team,
    ...(readOnly ? { readOnly: true } : {}),
    rooms: [
      {
        ...team.rooms[0],
        tasks: Object.fromEntries(
          Array.from({ length: count }, (_, index) => {
            const id = `t-${String(index).padStart(3, '0')}`
            return [id, { id, status: 'done', updatedAt: DONE_AT, botId: 'bot-alice' }]
          })
        )
      },
      team.rooms[1]
    ]
  })
  const snapshotOf = (hostId: string): unknown => ({ status: 'online', capabilityMode: 'legacy', versionHint: null, counts: { bots: 2, rooms: 2, sections: 2, agents: 0 }, revision: 1, lastEventAt: null, hostId })
  const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
  const hitButtons = (host: HTMLElement): HTMLButtonElement[] => [...host.querySelectorAll<HTMLButtonElement>('[data-testid="scene-hit-target"]')]
  const hitOf = (host: HTMLElement, kind: string): HTMLButtonElement => {
    const found = hitButtons(host).find((b) => b.dataset.hitKind === kind)
    if (found === undefined) throw new Error(`missing hit ${kind}`)
    return found
  }
  const keys = (host: HTMLElement): string[] => hitButtons(host).map((b) => `${b.dataset.hitKind}:${b.dataset.targetId}`)
  const q = (host: HTMLElement, testid: string): HTMLElement | null => host.querySelector(`[data-testid="${testid}"]`)
  const text = (host: HTMLElement, testid: string): string | null => q(host, testid)?.textContent ?? null
  async function townView(host: HTMLElement): Promise<void> {
    await flush()
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(host.querySelector('[data-testid="overview"]')).not.toBeNull()
      }),
    )
    expect(host.querySelector('[data-testid="overview"]')).not.toBeNull()
  }
  /** 等账本累计数落定：社区告示浮层的总数文案出现给定数字。 */
  async function boardTotal(host: HTMLElement, expected: number): Promise<void> {
    hitOf(host, 'project-board').click()
    await flush()
    await expect.poll(() => text(host, 'projects-total')).toContain(String(expected))
  }
  const celebrated = (key: string): string[] | null => {
    const raw = localStorage.getItem(key)
    return raw === null ? null : (JSON.parse(raw) as { projects: string[] }).projects
  }
  /** 捕获烟花的 1200ms 清除定时器（其它定时器照常），测试里手动触发到期。 */
  function captureFireworkTimers(): { fire(): void; pending(): number } {
    const original = window.setTimeout.bind(window)
    const timers: Array<() => void> = []
    vi.spyOn(window, 'setTimeout').mockImplementation(((fn: () => void, ms?: number) => {
      if (ms === 1200) {
        timers.push(fn)
        return 9999
      }
      return original(fn, ms)
    }) as never)
    return { fire: () => timers.splice(0).forEach((fn) => fn()), pending: () => timers.length }
  }
  const motionQuery = (reduced: boolean): { mockRestore(): void } =>
    vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: reduced, addEventListener: () => {}, removeEventListener: () => {} } as never)
  const fireworkIds = (host: HTMLElement): string[] => [...host.querySelectorAll<HTMLElement>('[data-testid="town-fireworks"]')].map((el) => el.dataset.projectIds ?? '')

  /** 一栋标准单人房加广场 (0,9) 5×6 的小镇替身（与「场景可点热区」同一布局）：社区告示牌落在广场顶行最左格 (0,9)。 */
  const ROOM = { roomId: 'room-1', x: 1, y: 0, width: 7, height: 8, interior: { x: 2, y: 1, width: 5, height: 6 }, door: { x: 4, y: 7 }, seats: [{ botId: 'bot-alice', x: 3, y: 2 }] }
  const plazaLayout = (): Record<string, unknown> => {
    const cells = new Uint8Array(16 * 16)
    for (let y = 9; y < 15; y++) for (let x = 0; x < 5; x++) cells[y * 16 + x] = CELL_OPEN_FLOOR
    return { floorId: 'sec-a', width: 16, height: 16, openArea: { x: 0, y: 9, width: 5, height: 6 }, rooms: [ROOM], cells }
  }
  const usePlazaScene = (): void => {
    sceneStub.impl = (_previous, tick) => ({ ...scene, tick, layouts: new Map([['sec-a', plazaLayout()]]) }) as unknown as Scene
  }
  afterEach(() => {
    for (const key of [LEDGER_KEY_A, CELEBRATED_KEY_A, CELEBRATED_KEY_B]) localStorage.removeItem(key)
    delete (window as { dshPixel?: unknown }).dshPixel
    vi.restoreAllMocks() // 还原本组的 setTimeout / matchMedia / Storage spy，不带给后面的用例
  })

  it('社区告示牌热区：小镇全景有 kind / id project-board 的原生按钮，可读名称经 I18n，按空间顺序排在公告栏之前；点击打开 role=dialog 的 projects-panel，Escape 关闭并把焦点还给热区；建筑内部不生成', async () => {
    usePlazaScene()
    stubStageSize(1280, 720)
    const host = mount({ team: doneTeam(10), snapshot: snapshotOf(HOST_A), projects: PROJECTS })
    await townView(host)
    const hit = hitOf(host, 'project-board')
    expect(hit.tagName).toBe('BUTTON')
    expect(hit.className).toBe('pixel-hit-target')
    expect(hit.getAttribute('aria-label')).toBe('社区告示')
    expect(keys(host).indexOf('project-board:project-board')).toBe(keys(host).indexOf('bulletin-board:bulletin-board') - 1)
    // 挂载即累计 10：首次解锁 fountain 的烟花覆盖层在场（aria-hidden，不影响焦点与面板）
    expect(q(host, 'town-fireworks')?.getAttribute('aria-hidden')).toBe('true')
    hit.focus()
    hit.click()
    await flush()
    const panel = q(host, 'projects-panel')
    expect(panel?.getAttribute('role')).toBe('dialog')
    expect(panel?.getAttribute('aria-label')).toBe('社区告示')
    expect(host.querySelector('main')?.getAttribute('data-level')).toBe('overview')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flush()
    expect(q(host, 'projects-panel')).toBeNull()
    expect(document.activeElement).toBe(hit)
    // 建筑内部：进房间后不再有 project-board 热区
    ;(host.querySelector('[data-testid="room-cell"]') as HTMLButtonElement).click()
    await flush()
    expect(host.querySelector('main')?.getAttribute('data-level')).toBe('room')
    expect(hitButtons(host).some((b) => b.dataset.hitKind === 'project-board')).toBe(false)
  })

  it('浮层内容：累计数 10 显示总数、已完成项目（名称与门槛）、下一个项目 slabs 的 progressbar（aria 值与可见文字）；250 显示全完成；项目表为空只显示空态', async () => {
    usePlazaScene()
    stubStageSize(1280, 720)
    const host = mount({ team: doneTeam(10), snapshot: snapshotOf(HOST_A), projects: PROJECTS })
    await townView(host)
    await boardTotal(host, 10)
    expect(text(host, 'projects-total')).toBe('全镇累计完成任务 10 个')
    expect([...host.querySelectorAll<HTMLElement>('[data-testid="projects-completed-item"]')].map((el) => [el.dataset.projectId, el.textContent])).toEqual([['fountain', '广场喷泉 · 门槛 10']])
    expect(q(host, 'projects-empty')).toBeNull()
    expect(q(host, 'projects-next')?.dataset.projectId).toBe('slabs')
    const bar = q(host, 'projects-progress')
    expect(bar?.getAttribute('role')).toBe('progressbar')
    expect(bar?.getAttribute('aria-label')).toBe('主路石板 的进度')
    expect(bar?.getAttribute('aria-valuemin')).toBe('0')
    expect(bar?.getAttribute('aria-valuemax')).toBe('30')
    expect(bar?.getAttribute('aria-valuenow')).toBe('10')
    expect(text(host, 'projects-progress-text')).toBe('10 / 30')
    expect((bar?.firstElementChild as HTMLElement).style.width).toBe('33%')
    expect(q(host, 'projects-all-done')).toBeNull()
    // 推送到 250：全部完成
    const rerender = document.createElement('div')
    document.body.appendChild(rerender)
    hosts.push(rerender)
    render(<Shell lang="zh" platform="linux" team={doneTeam(250) as never} online={true} atlas={atlas} spec={spec} snapshot={snapshotOf(HOST_A) as never} projects={PROJECTS} />, rerender)
    await townView(rerender)
    hitOf(rerender, 'project-board').click()
    await flush()
    await expect.poll(() => text(rerender, 'projects-total')).toContain('250')
    await expect.poll(() => q(rerender, 'projects-all-done')).not.toBeNull()
    expect(q(rerender, 'projects-next')).toBeNull()
    expect(rerender.querySelectorAll('[data-testid="projects-completed-item"]')).toHaveLength(6)
    // 空项目表：只有空态，没有全完成
    const empty = mount({ team: doneTeam(0), snapshot: snapshotOf(HOST_A), projects: [] })
    await townView(empty)
    hitOf(empty, 'project-board').click()
    await flush()
    expect(q(empty, 'projects-empty')).not.toBeNull()
    expect(q(empty, 'projects-all-done')).toBeNull()
    expect(q(empty, 'projects-next')).toBeNull()
  })

  it('烟花首次解锁：跨过 10 时渲染 town-fireworks（aria-hidden、data-project-ids=fountain、无焦点元素、在 floor-overlays 之前），约 1.2 秒后移除；团队推送未跨门槛不重复，再跨门槛播新的', async () => {
    usePlazaScene()
    stubStageSize(1280, 720)
    const timers = captureFireworkTimers()
    const host = mount({ team: doneTeam(9), snapshot: snapshotOf(HOST_A), projects: PROJECTS })
    await townView(host)
    await boardTotal(host, 9)
    expect(q(host, 'town-fireworks')).toBeNull()
    expect(celebrated(CELEBRATED_KEY_A)).toBeNull()
    // 团队推送：9 → 10 跨门槛
    render(<Shell lang="zh" platform="linux" team={doneTeam(10) as never} online={true} atlas={atlas} spec={spec} snapshot={snapshotOf(HOST_A) as never} projects={PROJECTS} />, host)
    await expect.poll(() => fireworkIds(host)).toEqual(['fountain'])
    const fw = q(host, 'town-fireworks')
    expect(fw?.getAttribute('aria-hidden')).toBe('true')
    expect(fw?.className).toBe('pixel-fireworks')
    expect(fw?.querySelectorAll('i').length).toBe(12)
    expect(fw?.querySelector('button, a, input, [tabindex]')).toBeNull()
    expect(fw).not.toBeNull()
    expect((fw as Node).compareDocumentPosition(q(host, 'floor-overlays') as Node) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(celebrated(CELEBRATED_KEY_A)).toEqual(['fountain'])
    expect(timers.pending()).toBe(1)
    // 同一累计数的团队推送（新对象）不重复播、不重复写
    render(<Shell lang="zh" platform="linux" team={doneTeam(10) as never} online={true} atlas={atlas} spec={spec} snapshot={snapshotOf(HOST_A) as never} projects={PROJECTS} />, host)
    await flush()
    expect(timers.pending()).toBe(1)
    timers.fire()
    await flush()
    expect(q(host, 'town-fireworks')).toBeNull()
    expect(celebrated(CELEBRATED_KEY_A)).toEqual(['fountain'])
    // 再跨门槛：播 slabs
    render(<Shell lang="zh" platform="linux" team={doneTeam(30) as never} online={true} atlas={atlas} spec={spec} snapshot={snapshotOf(HOST_A) as never} projects={PROJECTS} />, host)
    await expect.poll(() => fireworkIds(host)).toEqual(['slabs'])
    expect(celebrated(CELEBRATED_KEY_A)).toEqual(['fountain', 'slabs'])
    timers.fire()
    await flush()
  })

  it('重启不重播、清除已庆祝键后同一累计数只重播一次且解锁状态与账本缓存不变、再次重启不播', async () => {
    usePlazaScene()
    stubStageSize(1280, 720)
    const timers = captureFireworkTimers()
    const first = mount({ team: doneTeam(10), snapshot: snapshotOf(HOST_A), projects: PROJECTS })
    await townView(first)
    await expect.poll(() => fireworkIds(first)).toEqual(['fountain'])
    timers.fire()
    await flush()
    const ledgerBefore = localStorage.getItem(LEDGER_KEY_A)
    // 重启（卸载后同 localStorage 重挂载）：不播
    render(null, first)
    const second = mount({ team: doneTeam(10), snapshot: snapshotOf(HOST_A), projects: PROJECTS })
    await townView(second)
    await wait(80)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(timers.pending()).toBe(0)
        expect(celebrated(CELEBRATED_KEY_A)).toEqual(['fountain'])
      }),
    )
    expect(q(second, 'town-fireworks')).toBeNull()
    expect(timers.pending()).toBe(0)
    expect(celebrated(CELEBRATED_KEY_A)).toEqual(['fountain'])
    // 清除已庆祝键：同一累计数重播一次（fountain），账本缓存不变、面板仍显示 fountain 已完成
    render(null, second)
    localStorage.removeItem(CELEBRATED_KEY_A)
    const third = mount({ team: doneTeam(10), snapshot: snapshotOf(HOST_A), projects: PROJECTS })
    await townView(third)
    await expect.poll(() => fireworkIds(third)).toEqual(['fountain'])
    expect(localStorage.getItem(LEDGER_KEY_A)).toBe(ledgerBefore)
    timers.fire()
    await flush()
    render(null, third)
    const fourth = mount({ team: doneTeam(10), snapshot: snapshotOf(HOST_A), projects: PROJECTS })
    await townView(fourth)
    await wait(80)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(celebrated(CELEBRATED_KEY_A)).toEqual(['fountain'])
      }),
    )
    expect(q(fourth, 'town-fireworks')).toBeNull()
    expect(celebrated(CELEBRATED_KEY_A)).toEqual(['fountain'])
  })

  it('减少动态效果或 quiet：不渲染 town-fireworks 但仍写已庆祝集合（之后不补播）；面板照常解锁', async () => {
    usePlazaScene()
    stubStageSize(1280, 720)
    const reducedMotion = motionQuery(true)
    const reduced = mount({ team: doneTeam(10), snapshot: snapshotOf(HOST_A), projects: PROJECTS })
    await townView(reduced)
    await boardTotal(reduced, 10)
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(celebrated(CELEBRATED_KEY_A)).toEqual(['fountain'])
        expect(text(reduced, 'projects-total')).toBe('全镇累计完成任务 10 个')
        expect(q(reduced, 'projects-completed-item')?.dataset.projectId).toBe('fountain')
      }),
    )
    expect(q(reduced, 'town-fireworks')).toBeNull()
    expect(celebrated(CELEBRATED_KEY_A)).toEqual(['fountain'])
    expect(text(reduced, 'projects-total')).toBe('全镇累计完成任务 10 个')
    expect(q(reduced, 'projects-completed-item')?.dataset.projectId).toBe('fountain')
    reducedMotion.mockRestore()
    // quiet（团队偏好 motion: quiet）：同样只标记不播
    const quietTeam = { ...doneTeam(10), prefs: { motion: 'quiet' } }
    const quiet = mount({ team: quietTeam, snapshot: snapshotOf(HOST_B), projects: PROJECTS })
    await townView(quiet)
    await boardTotal(quiet, 10)
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(celebrated(CELEBRATED_KEY_B)).toEqual(['fountain'])
      }),
    )
    expect(q(quiet, 'town-fireworks')).toBeNull()
    expect(celebrated(CELEBRATED_KEY_B)).toEqual(['fountain'])
  })

  it('两个 hostId 互不影响：A 已庆祝后切到 B 仍首次播，B 的键独立；切回 A 不播', async () => {
    usePlazaScene()
    stubStageSize(1280, 720)
    const timers = captureFireworkTimers()
    const a = mount({ team: doneTeam(10), snapshot: snapshotOf(HOST_A), projects: PROJECTS })
    await townView(a)
    await expect.poll(() => fireworkIds(a)).toEqual(['fountain'])
    timers.fire()
    await flush()
    render(null, a)
    const b = mount({ team: doneTeam(10), snapshot: snapshotOf(HOST_B), projects: PROJECTS })
    await townView(b)
    await expect.poll(() => fireworkIds(b)).toEqual(['fountain'])
    expect(celebrated(CELEBRATED_KEY_B)).toEqual(['fountain'])
    expect(celebrated(CELEBRATED_KEY_A)).toEqual(['fountain'])
    timers.fire()
    await flush()
    render(null, b)
    const back = mount({ team: doneTeam(10), snapshot: snapshotOf(HOST_A), projects: PROJECTS })
    await townView(back)
    await wait(80)
    expect(q(back, 'town-fireworks')).toBeNull()
  })

  it('存储抛错静默：localStorage 不可用时页面照常、面板可用，烟花只播一次（内存集合防重复）', async () => {
    usePlazaScene()
    stubStageSize(1280, 720)
    const timers = captureFireworkTimers()
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    try {
      const host = mount({ team: doneTeam(10), snapshot: snapshotOf(HOST_A), projects: PROJECTS })
      await townView(host)
      await expect.poll(() => fireworkIds(host)).toEqual(['fountain'])
      timers.fire()
      await flush()
      // 同一累计数再渲染：不再播
      render(<Shell lang="zh" platform="linux" team={doneTeam(10) as never} online={true} atlas={atlas} spec={spec} snapshot={snapshotOf(HOST_A) as never} projects={PROJECTS} />, host)
      await flush()
      expect(q(host, 'town-fireworks')).toBeNull()
      expect(host.querySelector('[data-testid="overview"]')).not.toBeNull()
      hitOf(host, 'project-board').click()
      await flush()
      expect(q(host, 'projects-panel')).not.toBeNull()
    } finally {
      spy.mockRestore()
    }
  })

  it('只读宿主：面板照常打开且显示解锁，全程没有任何写端点调用；English 模式面板与热区可读名称为英文、可见文本无 CJK', async () => {
    usePlazaScene()
    stubStageSize(1280, 720)
    const call = vi.fn(async () => ({ ok: true, value: null }))
    ;(window as unknown as { dshPixel?: unknown }).dshPixel = { call }
    const readOnly = mount({ team: doneTeam(30, true), snapshot: snapshotOf(HOST_A), projects: PROJECTS })
    await townView(readOnly)
    await boardTotal(readOnly, 30)
    expect(readOnly.querySelectorAll('[data-testid="projects-completed-item"]')).toHaveLength(2)
    expect(call.mock.calls.map((c) => (c as unknown as [string])[0]).filter((e) => e !== 'usage')).toEqual([])
    // English
    const en = mount({ lang: 'en', team: doneTeam(10), snapshot: snapshotOf(HOST_B), projects: PROJECTS })
    await townView(en)
    expect(hitOf(en, 'project-board').getAttribute('aria-label')).toBe('Community board')
    hitOf(en, 'project-board').click()
    await flush()
    await expect.poll(() => text(en, 'projects-total')).toContain('10')
    const cjk = /[\u3400-\u9fff\uf900-\ufaff]/
    const panel = q(en, 'projects-panel')
    expect(panel?.getAttribute('aria-label')).toBe('Community board')
    expect(text(en, 'projects-total')).toBe('10 tasks completed in town')
    expect(en.querySelector<HTMLElement>('[data-testid="projects-completed-item"]')?.textContent).toBe('Plaza fountain · Threshold 10')
    expect(q(en, 'projects-progress')?.getAttribute('aria-label')).toBe('Progress of Paved main road')
    for (const el of [panel, hitOf(en, 'project-board'), ...en.querySelectorAll('[data-testid="projects-close"]')]) {
      expect(el?.textContent ?? '', 'CJK').not.toMatch(cjk)
      expect(el?.getAttribute('aria-label') ?? '', 'CJK aria').not.toMatch(cjk)
    }
  })

  it('已解锁项目集合进静态态画面签名（unlockedKey 变化即签名变化，公告栏与项目各自独立成段）；静态态下累计数跨门槛后的那一帧把 projects / totalCompleted 传给 drawTown', async () => {
    usePlazaScene()
    stubStageSize(1280, 720)
    const sceneNow = { ...scene, tick: 3 }
    const base = staticSignature(sceneNow as unknown as Scene, true, '')
    expect(staticSignature(sceneNow as unknown as Scene, true, '')).toBe(base) // 确定性
    expect(staticSignature(sceneNow as unknown as Scene, true, 'fountain')).not.toBe(base)
    expect(staticSignature(sceneNow as unknown as Scene, true, 'fountain')).toContain('projects:fountain')
    expect(staticSignature(sceneNow as unknown as Scene, false, '')).not.toBe(base) // 公告栏仍进签名
    expect(staticSignature(sceneNow as unknown as Scene, true, 'fountain|slabs')).not.toBe(staticSignature(sceneNow as unknown as Scene, true, 'fountain'))
    const host = mount({ team: { ...doneTeam(9), prefs: { motion: 'quiet' } }, snapshot: snapshotOf(HOST_A), projects: PROJECTS })
    await townView(host)
    await wait(200)
    vi.mocked(drawCalls).mockClear()
    // 9 → 10 跨门槛：静态态请求重绘，画出喷泉；那一帧收到完整项目表与账本累计数
    render(<Shell lang="zh" platform="linux" team={{ ...doneTeam(10), prefs: { motion: 'quiet' } } as never} online={true} atlas={atlas} spec={spec} snapshot={snapshotOf(HOST_A) as never} projects={PROJECTS} />, host)
    await expect.poll(() => drawCalls.mock.calls.length).toBeGreaterThanOrEqual(1)
    await wait(150)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        const frames = drawCalls.mock.calls.map((call) => (call as unknown as [{ projects?: readonly TownProject[]; totalCompleted?: number }])[0])
        expect(frames[frames.length - 1]?.totalCompleted).toBe(10)
      }),
    )
    const frames = drawCalls.mock.calls.map((call) => (call as unknown as [{ projects?: readonly TownProject[]; totalCompleted?: number }])[0])
    expect(frames[frames.length - 1]?.projects).toBe(PROJECTS)
    expect(frames[frames.length - 1]?.totalCompleted).toBe(10)
    expect(frames.every((frame) => frame.projects === PROJECTS)).toBe(true)
  })
})

describe('Shell > 村民好感度（pixel-town-friendship）', () => {
  const HOST_A = 'e'.repeat(64)
  const HOST_B = 'f'.repeat(64)
  const KEY_A = `${LEDGER_STORAGE_PREFIX}${HOST_A}`
  const KEY_B = `${LEDGER_STORAGE_PREFIX}${HOST_B}`
  const DONE_AT = Date.UTC(2026, 10, 24, 2)
  /** room-1（Alice 与 Bob 同住）带每个 Bot 的 done 任务：每个 2 点、每 10 点 1 心（Alice 20 个 = 4 心、Bob 50 个 = 10 心）；extra 可带 readOnly / prefs。 */
  const friendTeam = (alice: number, bob: number, extra: Record<string, unknown> = {}): Record<string, unknown> => {
    const tasks = (prefix: string, botId: string, count: number): Record<string, unknown> =>
      Object.fromEntries(
        Array.from({ length: count }, (_, index) => {
          const id = `${prefix}-${String(index).padStart(3, '0')}`
          return [id, { id, status: 'done', updatedAt: DONE_AT, botId }]
        })
      )
    return { ...team, ...extra, rooms: [{ ...team.rooms[0], members: ['bot-alice', 'bot-bob'], tasks: { ...tasks('ta', 'bot-alice', alice), ...tasks('tb', 'bot-bob', bob) } }, team.rooms[1]] }
  }
  const snapshotOf = (hostId?: string): unknown => ({ status: 'online', capabilityMode: 'legacy', versionHint: null, counts: { bots: 2, rooms: 2, sections: 2, agents: 0 }, revision: 1, lastEventAt: null, ...(hostId === undefined ? {} : { hostId }) })
  const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
  const q = (host: HTMLElement, testid: string): HTMLElement | null => host.querySelector(`[data-testid="${testid}"]`)
  const within = (root: ParentNode | null, testid: string): HTMLElement | null => root?.querySelector(`[data-testid="${testid}"]`) ?? null
  const cardOf = (host: HTMLElement, botId: string): HTMLElement | null => [...host.querySelectorAll<HTMLElement>('[data-testid="member-card"]')].find((el) => el.dataset.botId === botId) ?? null
  const hitOf = (host: HTMLElement, kind: string): HTMLButtonElement => {
    const found = [...host.querySelectorAll<HTMLButtonElement>('[data-testid="scene-hit-target"]')].find((b) => b.dataset.hitKind === kind)
    if (found === undefined) throw new Error(`missing hit ${kind}`)
    return found
  }
  const focusables = (root: ParentNode | null): Element[] => [...(root?.querySelectorAll('button, a, input, select, textarea, [tabindex]') ?? [])]
  /** drawFloor 与 drawTown 共用记录桩：按入参形状区分（全景带 daylight、房间带 floorId）。 */
  type Frame = Record<string, unknown>
  const frames = (): Frame[] => vi.mocked(drawFloor).mock.calls.map((call) => call[0] as unknown as Frame)
  const lastFrame = (where: (frame: Frame) => boolean): Frame | undefined => frames().filter(where).at(-1)
  const inTown = (frame: Frame): boolean => 'daylight' in frame
  const inRoom = (frame: Frame): boolean => 'floorId' in frame
  const heartsOf = (frame: Frame | undefined, botId: string): number | undefined => (frame?.['friendship'] as Map<string, number> | undefined)?.get(botId)
  const ROOM = { roomId: 'room-1', x: 1, y: 0, width: 7, height: 8, interior: { x: 2, y: 1, width: 5, height: 6 }, door: { x: 4, y: 7 }, seats: [{ botId: 'bot-alice', x: 3, y: 2 }] }
  /** 一栋标准单人房加广场 (0,9) 5×6：小镇全景有社区告示牌；Alice 坐在工位 (3,2)，Bob 站在房间包围盒之外的 (12,2)。 */
  const useFriendScene = (): void => {
    const cells = new Uint8Array(16 * 16)
    for (let y = 9; y < 15; y++) for (let x = 0; x < 5; x++) cells[y * 16 + x] = CELL_OPEN_FLOOR
    sceneStub.impl = (_previous, tick) =>
      ({
        ...scene,
        tick,
        layouts: new Map([['sec-a', { floorId: 'sec-a', width: 16, height: 16, openArea: { x: 0, y: 9, width: 5, height: 6 }, rooms: [ROOM], cells }]]),
        bots: [['bot-alice', 3], ['bot-bob', 12]].map(([botId, x]) => ({ botId, floorId: 'sec-a', cell: { x, y: 2 }, facing: 'down', status: 'idle', moving: false, speaking: false, targetCell: null, waitTicks: 0, doneSeen: new Map<string, number>(), homeRoomId: null, currentRoomId: null, memberRoomIds: [] })),
        agents: []
      }) as unknown as Scene
  }
  async function openRoomView(host: HTMLElement): Promise<void> {
    ;(host.querySelector('[data-testid="room-cell"]') as HTMLButtonElement).click()
    await flush()
    await wait(60)
  }
  /** 经成员名牌热区打开成员面板的成员页签。 */
  async function openMembers(host: HTMLElement): Promise<void> {
    hitOf(host, 'member-nameplate').click()
    await flush()
  }
  const rerender = (host: HTMLElement, props: Record<string, unknown>): void => render(<Shell lang="zh" platform="linux" team={team} online={true} atlas={atlas} spec={spec} {...props} />, host)
  afterEach(() => {
    for (const key of [KEY_A, KEY_B]) localStorage.removeItem(key)
    delete (window as { dshPixel?: unknown }).dshPixel
  })

  it('成员名牌打开的成员面板：每位成员有村民名片（心数 n/10 带 role=img 与可读名称、两行计数、本机推算说明），原按钮文字不变且名片不新增可聚焦元素；点按钮进私聊后标题区有 chat-hearts，群聊标题不显示单人心数', async () => {
    useFriendScene()
    stubStageSize(1280, 720)
    const host = mount({ team: friendTeam(20, 50), snapshot: snapshotOf(HOST_A) })
    await openRoomView(host)
    // 进房间先是群聊：标题区不显示单个村民的心数
    expect(q(host, 'chat-hearts')).toBeNull()
    expect(host.querySelector('.pixel-chat-dialog__title')?.textContent).toBe('平台组 · 2 名成员')
    await openMembers(host)
    await expect.poll(() => cardOf(host, 'bot-alice')?.dataset.hearts).toBe('4')
    expect(host.querySelectorAll('[data-testid="room-members-view"] > li[data-testid="member-card"]')).toHaveLength(2)
    expect(q(host, 'tab-members')?.getAttribute('aria-selected')).toBe('true')
    const alice = cardOf(host, 'bot-alice')
    const bob = cardOf(host, 'bot-bob')
    expect(within(alice, 'member-hearts')?.textContent).toBe('4/10')
    expect(within(alice, 'member-hearts')?.getAttribute('aria-label')).toBe('好感度：4/10 颗心')
    expect(within(alice, 'member-completed')?.textContent).toBe('一起完成的任务：20')
    expect(within(alice, 'member-interaction-days')?.textContent).toBe('来往天数：0')
    expect(within(alice, 'member-local-note')?.textContent).toBe('数值来自本机推算')
    expect(bob?.dataset.hearts).toBe('10')
    expect(within(bob, 'member-hearts')?.textContent).toBe('10/10')
    expect(within(bob, 'member-completed')?.textContent).toBe('一起完成的任务：50')
    expect(within(bob, 'member-interaction-days')?.textContent).toBe('来往天数：0')
    // 原成员按钮文字不变；名片里只有它是可聚焦元素
    const button = alice?.querySelector('button') ?? null
    expect(button?.textContent).toBe('Alice · 空闲')
    expect(focusables(alice)).toEqual([button])
    expect(focusables(bob)).toHaveLength(1)
    // 点原按钮：关闭面板并进入 Alice 的私聊；标题区的 h2 之后出现心数
    ;(button as HTMLButtonElement).click()
    await flush()
    expect(q(host, 'room-objects-panel')).toBeNull()
    expect(host.querySelector('[data-testid="pixel-chat"]')?.getAttribute('data-mode')).toBe('chat')
    const title = host.querySelector('.pixel-chat-dialog__title') as HTMLElement
    expect(title.textContent).toBe('Alice')
    const hearts = q(host, 'chat-hearts')
    expect(hearts?.tagName).toBe('SPAN')
    expect(hearts?.className).toBe('pixel-hearts')
    expect(hearts?.getAttribute('role')).toBe('img')
    expect(hearts?.getAttribute('aria-label')).toBe('好感度：4/10 颗心')
    expect(hearts?.textContent).toBe('4/10')
    expect(hearts?.closest('.pixel-chat-dialog__header')).not.toBeNull()
    expect(title.compareDocumentPosition(hearts as Node) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // 既有的收起按钮仍在心数之后；心数本身不可聚焦
    expect(hearts?.compareDocumentPosition(q(host, 'chat-dialog-toggle') as Node)! & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(focusables(hearts)).toEqual([])
    // 回到群聊（总览 → 再进房间）：标题区没有 chat-hearts，h2 仍是群聊标题
    ;(q(host, 'crumb-overview') as HTMLButtonElement).click()
    await flush()
    await openRoomView(host)
    expect(q(host, 'chat-hearts')).toBeNull()
    expect(host.querySelector('.pixel-chat-dialog__title')?.textContent).toBe('平台组 · 2 名成员')
  })

  it('账本随团队推送重算：名片与私聊标题的心数实时更新；小镇全景与房间内的每一帧都收到按 Bot 的心数表 friendship', async () => {
    useFriendScene()
    stubStageSize(1280, 720)
    const host = mount({ team: friendTeam(20, 50), snapshot: snapshotOf(HOST_A) })
    await flush()
    await wait(60)
    // 小镇全景：账本落定后 drawTown 收到 Alice 4 心、Bob 10 心
    await expect.poll(() => heartsOf(lastFrame(inTown), 'bot-alice')).toBe(4)
    expect(heartsOf(lastFrame(inTown), 'bot-bob')).toBe(10)
    await openRoomView(host)
    await expect.poll(() => heartsOf(lastFrame(inRoom), 'bot-alice')).toBe(4)
    await openMembers(host)
    await expect.poll(() => cardOf(host, 'bot-alice')?.dataset.hearts).toBe('4')
    // 团队推送：Alice 45 个 done（90 点 = 9 心）、Bob 不变 → 名片实时更新
    rerender(host, { team: friendTeam(45, 50), snapshot: snapshotOf(HOST_A) })
    await expect.poll(() => within(cardOf(host, 'bot-alice'), 'member-hearts')?.textContent).toBe('9/10')
    expect(within(cardOf(host, 'bot-alice'), 'member-completed')?.textContent).toBe('一起完成的任务：45')
    expect(within(cardOf(host, 'bot-bob'), 'member-hearts')?.textContent).toBe('10/10')
    await expect.poll(() => heartsOf(lastFrame(inRoom), 'bot-alice')).toBe(9)
    // 进私聊：标题心数取同一份账本
    ;(cardOf(host, 'bot-alice')?.querySelector('button') as HTMLButtonElement).click()
    await flush()
    expect(q(host, 'chat-hearts')?.textContent).toBe('9/10')
    // 再推送：Alice 50 个（100 点 = 10 心，封顶）→ 标题与帧更新
    rerender(host, { team: friendTeam(50, 50), snapshot: snapshotOf(HOST_A) })
    await expect.poll(() => q(host, 'chat-hearts')?.textContent).toBe('10/10')
    // Bot 私聊时画面仍是小镇全景（既有口径）：这一帧由 drawTown 收到新的心数表
    await expect.poll(() => heartsOf(lastFrame(inTown), 'bot-alice')).toBe(10)
    expect(heartsOf(lastFrame(inTown), 'bot-bob')).toBe(10)
  })

  it('心数只取当前主机的账本：换主机后从新主机的账本起算，快照无主机标识时不取任何主机的账本，切回原主机恢复', async () => {
    useFriendScene()
    stubStageSize(1280, 720)
    const host = mount({ team: friendTeam(20, 50), snapshot: snapshotOf(HOST_A) })
    await openRoomView(host)
    await openMembers(host)
    await expect.poll(() => cardOf(host, 'bot-alice')?.dataset.hearts).toBe('4')
    // 换到主机 B：B 的账本从空起算（这次的团队推送没有任务）→ 0 心，不沿用 A 的 4 心
    rerender(host, { team: friendTeam(0, 0), snapshot: snapshotOf(HOST_B) })
    await expect.poll(() => cardOf(host, 'bot-alice')?.dataset.hearts).toBe('0')
    expect(within(cardOf(host, 'bot-bob'), 'member-hearts')?.textContent).toBe('0/10')
    // 快照无主机标识：不取任何主机的账本
    rerender(host, { team: friendTeam(20, 50), snapshot: snapshotOf() })
    await flush()
    await wait(80)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(cardOf(host, 'bot-alice')?.dataset.hearts).toBe('0')
      }),
    )
    expect(cardOf(host, 'bot-alice')?.dataset.hearts).toBe('0')
    expect(heartsOf(lastFrame(inRoom), 'bot-alice')).toBeUndefined()
    // 切回主机 A：A 的账本恢复（缓存里记着 Alice 的 20 个任务）
    rerender(host, { team: friendTeam(20, 50), snapshot: snapshotOf(HOST_A) })
    await expect.poll(() => cardOf(host, 'bot-alice')?.dataset.hearts).toBe('4')
    expect(within(cardOf(host, 'bot-bob'), 'member-hearts')?.textContent).toBe('10/10')
    expect(localStorage.getItem(KEY_A)).not.toBeNull()
    expect(localStorage.getItem(KEY_B)).not.toBeNull()
  })

  it('只读宿主：成员面板与 Bot 私聊照常打开、名片与标题心数照常显示，全程除只读的账本 usage 与消息拉取外没有任何端点调用', async () => {
    useFriendScene()
    stubStageSize(1280, 720)
    const call = vi.fn(async () => ({ ok: true, value: null }))
    ;(window as unknown as { dshPixel?: unknown }).dshPixel = { call }
    const host = mount({ team: friendTeam(20, 50, { readOnly: true }), snapshot: snapshotOf(HOST_A) })
    await openRoomView(host)
    await openMembers(host)
    await expect.poll(() => cardOf(host, 'bot-alice')?.dataset.hearts).toBe('4')
    ;(cardOf(host, 'bot-alice')?.querySelector('button') as HTMLButtonElement).click()
    await flush()
    expect(q(host, 'chat-hearts')?.textContent).toBe('4/10')
    expect(host.querySelector('[data-testid="pixel-chat"]')).not.toBeNull()
    // 账本自己只读 usage；进私聊会按游标拉取消息（room-chat / chat，只读）：这里断言的是没有任何写端点调用
    expect(call.mock.calls.map((c) => (c as unknown as [string])[0]).filter((e) => e !== 'usage' && e !== 'room-chat' && e !== 'chat')).toEqual([])
    expect(call.mock.calls.some((c) => (c as unknown as [string])[0] === 'usage')).toBe(true)
  })

  it('English：名片、标题心数、两行与说明、社区告示浮层的本机推算说明都是英文且无 CJK；中文下说明行是「数值来自本机推算」', async () => {
    useFriendScene()
    stubStageSize(1280, 720)
    // 中文：社区告示浮层底部有本机推算说明
    const zh = mount({ team: friendTeam(20, 50), snapshot: snapshotOf(HOST_A) })
    await flush()
    await wait(60)
    hitOf(zh, 'project-board').click()
    await flush()
    expect(q(zh, 'projects-local-note')?.textContent).toBe('数值来自本机推算')
    expect(q(zh, 'projects-local-note')?.className).toBe('pixel-projects__note')
    render(null, zh)
    // English
    const en = mount({ lang: 'en', team: friendTeam(20, 50), snapshot: snapshotOf(HOST_B) })
    await openRoomView(en)
    await openMembers(en)
    await expect.poll(() => cardOf(en, 'bot-alice')?.dataset.hearts).toBe('4')
    const cjk = /[\u3400-\u9fff\uf900-\ufaff]/
    const view = q(en, 'room-members-view')
    expect(within(cardOf(en, 'bot-alice'), 'member-hearts')?.getAttribute('aria-label')).toBe('Affection: 4/10 hearts')
    expect(within(cardOf(en, 'bot-alice'), 'member-completed')?.textContent).toBe('Tasks completed together: 20')
    expect(within(cardOf(en, 'bot-alice'), 'member-interaction-days')?.textContent).toBe('Days interacted: 0')
    expect(within(cardOf(en, 'bot-alice'), 'member-local-note')?.textContent).toBe('Figures are derived on this device')
    expect(cardOf(en, 'bot-alice')?.querySelector('button')?.textContent).toBe('Alice · Idle')
    expect(view?.textContent ?? '').not.toMatch(cjk)
    for (const el of view?.querySelectorAll('[aria-label]') ?? []) expect(el.getAttribute('aria-label') ?? '', 'CJK aria').not.toMatch(cjk)
    ;(cardOf(en, 'bot-alice')?.querySelector('button') as HTMLButtonElement).click()
    await flush()
    expect(q(en, 'chat-hearts')?.textContent).toBe('4/10')
    expect(q(en, 'chat-hearts')?.getAttribute('aria-label')).toBe('Affection: 4/10 hearts')
    // 社区告示浮层的说明行
    render(null, en)
    const board = mount({ lang: 'en', team: friendTeam(20, 50), snapshot: snapshotOf(HOST_B) })
    await flush()
    await wait(60)
    hitOf(board, 'project-board').click()
    await flush()
    expect(q(board, 'projects-local-note')?.textContent).toBe('Figures are derived on this device')
    expect(q(board, 'projects-total')?.textContent).toBe('70 tasks completed in town')
  })

  it('friendshipKey 进静态态画面签名（独立成段；默认空串与三参调用相同）；静态态下心数跨档后的那一帧把按 Bot 的心数表传给 drawFloor / drawTown', async () => {
    const sceneNow = { ...scene, tick: 5 }
    const base = staticSignature(sceneNow as unknown as Scene, true, '')
    expect(staticSignature(sceneNow as unknown as Scene, true, '', '')).toBe(base) // 默认空串兼容既有三参调用
    expect(staticSignature(sceneNow as unknown as Scene, true, '', 'bot-alice:4|bot-bob:10')).not.toBe(base)
    expect(staticSignature(sceneNow as unknown as Scene, true, '', 'bot-alice:4')).toContain('|friendship:bot-alice:4')
    expect(staticSignature(sceneNow as unknown as Scene, true, '', 'bot-alice:4')).not.toBe(staticSignature(sceneNow as unknown as Scene, true, '', 'bot-alice:5'))
    expect(staticSignature(sceneNow as unknown as Scene, false, '', 'bot-alice:4')).not.toBe(staticSignature(sceneNow as unknown as Scene, true, '', 'bot-alice:4')) // 其余各段照常进签名
    // 静态态（团队偏好 motion: quiet）：房间内
    useFriendScene()
    stubStageSize(1280, 720)
    const host = mount({ team: friendTeam(20, 50, { prefs: { motion: 'quiet' } }), snapshot: snapshotOf(HOST_A) })
    await openRoomView(host)
    await expect.poll(() => heartsOf(lastFrame(inRoom), 'bot-alice')).toBe(4)
    await wait(200)
    vi.mocked(drawCalls).mockClear()
    // 4 → 9 心：签名变化请求重绘，这一帧收到新的心数表（团队推送本身还会经既有路径再画一帧，同样读到新表；不断言恰一帧）
    rerender(host, { team: friendTeam(45, 50, { prefs: { motion: 'quiet' } }), snapshot: snapshotOf(HOST_A) })
    await expect.poll(() => heartsOf(lastFrame(inRoom), 'bot-alice')).toBe(9)
    await wait(150)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        const roomFrames = frames().filter(inRoom)
        const crossed = roomFrames.filter((frame) => heartsOf(frame, 'bot-alice') === 9)
        expect(crossed.length).toBeGreaterThanOrEqual(1)
      }),
    )
    const roomFrames = frames().filter(inRoom)
    const crossed = roomFrames.filter((frame) => heartsOf(frame, 'bot-alice') === 9)
    expect(crossed.length).toBeGreaterThanOrEqual(1)
    expect(crossed.every((frame) => heartsOf(frame, 'bot-bob') === 10)).toBe(true)
    // 跨档前的心数表不再出现：账本落定后的每一帧都是新表
    expect(frames().filter(inRoom).every((frame) => heartsOf(frame, 'bot-alice') === 9)).toBe(true)
    // 小镇全景同理
    ;(q(host, 'crumb-overview') as HTMLButtonElement).click()
    await flush()
    await wait(200)
    vi.mocked(drawCalls).mockClear()
    rerender(host, { team: friendTeam(50, 50, { prefs: { motion: 'quiet' } }), snapshot: snapshotOf(HOST_A) })
    await expect.poll(() => heartsOf(lastFrame(inTown), 'bot-alice')).toBe(10)
    await wait(150)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(frames().filter(inTown).filter((frame) => heartsOf(frame, 'bot-alice') === 10).length).toBeGreaterThanOrEqual(1)
      }),
    )
    expect(frames().filter(inTown).filter((frame) => heartsOf(frame, 'bot-alice') === 10).length).toBeGreaterThanOrEqual(1)
    expect(frames().filter(inTown).every((frame) => heartsOf(frame, 'bot-bob') === 10)).toBe(true)
  })

})

describe('Shell > 信箱与小镇日报（pixel-town-daily-news）', () => {
  const PROJECTS: readonly TownProject[] = parseTownProjects(TOWN_PROJECTS_TABLE)
  const HOST_A = '1'.repeat(64)
  const HOST_B = '2'.repeat(64)
  const READ_KEY_A = `${DAILY_READ_STORAGE_PREFIX}${HOST_A}`
  const READ_KEY_B = `${DAILY_READ_STORAGE_PREFIX}${HOST_B}`
  const MINUTE = 60_000
  /** 2026-12-20 00:30（Asia/Shanghai）：注入时钟，不读墙钟；日键按 Shell 用的本机时区折算。 */
  const NOW = Date.UTC(2026, 11, 19, 16, 30)
  const zone = buildUsagePayload().timeZone
  const TODAY = localDayKey(NOW, zone)
  const YESTERDAY = previousDayKey(TODAY)
  const BEFORE_YESTERDAY = previousDayKey(YESTERDAY)
  const NEXT_DAY = localDayKey(NOW + 24 * 60 * MINUTE, zone)
  /** dayKey 当天该时区约 02:00 的 epoch：无论测试进程在哪个时区都落在该日。 */
  const epochOn = (dayKey: string): number => {
    let t = Date.parse(`${dayKey}T00:00:00Z`) - 15 * 60 * MINUTE
    while (localDayKey(t, zone) !== dayKey) t += 15 * MINUTE
    return t + 2 * 60 * MINUTE
  }
  const GOAL_SENTINEL = 'GOAL-SENTINEL-昨日完成的任务目标'
  const SCHEDULE_SENTINEL = 'SCHEDULE-SENTINEL-今日站会'
  /** room-1 的 done 任务：older 个在前一日之前一天、yesterday 个在昨日（带目标哨兵）、today 个在今天；全部属于 Alice；extra 合并到团队对象。 */
  const newsTeam = (counts: { older: number; yesterday: number; today?: number }, extra: Record<string, unknown> = {}): Record<string, unknown> => {
    const tasks: Record<string, unknown> = {}
    let index = 0
    const add = (count: number, at: number, goal?: string): void => {
      for (let n = 0; n < count; n++) {
        const id = `t-${String(index++).padStart(3, '0')}`
        tasks[id] = { id, status: 'done', updatedAt: at, botId: 'bot-alice', ...(goal === undefined ? {} : { goal }) }
      }
    }
    add(counts.older, epochOn(BEFORE_YESTERDAY))
    add(counts.yesterday, epochOn(YESTERDAY), GOAL_SENTINEL)
    if (counts.today !== undefined) add(counts.today, epochOn(TODAY))
    return { ...team, ...extra, rooms: [{ ...team.rooms[0], tasks }, team.rooms[1]] }
  }
  const USAGE_OK = { ok: true, value: { owners: [], models: [], kinds: [], rows: [] } }
  const USAGE_FAIL = { ok: false, code: 'boom' }
  const SCHEDULES = { available: true, tasks: [{ id: 's-1', title: SCHEDULE_SENTINEL, kind: 'at', scheduledAt: new Date(NOW + 10 * MINUTE).toISOString(), status: 'active' }] }
  /** 像素页端点替身：usage 按参数成功或失败，schedules 返回今天一条带标题哨兵的日程；记录每次调用的端点名。 */
  const stubCalls = (usage: unknown = USAGE_OK, schedules: unknown = SCHEDULES) => {
    const call = vi.fn(async (endpoint: string) => {
      if (endpoint === 'usage') return usage
      if (endpoint === 'schedules') return { ok: true, value: schedules }
      return { ok: false, code: 'not-found' }
    })
    ;(window as unknown as { dshPixel?: unknown }).dshPixel = { call }
    return call
  }
  const snapshotOf = (hostId?: string): unknown => ({ status: 'online', capabilityMode: 'legacy', versionHint: null, counts: { bots: 2, rooms: 2, sections: 2, agents: 0 }, revision: 1, lastEventAt: null, ...(hostId === undefined ? {} : { hostId }) })
  const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
  const q = (host: HTMLElement, testid: string): HTMLElement | null => host.querySelector(`[data-testid="${testid}"]`)
  const all = (host: HTMLElement, testid: string): HTMLElement[] => [...host.querySelectorAll<HTMLElement>(`[data-testid="${testid}"]`)]
  const text = (host: HTMLElement, testid: string): string | null => q(host, testid)?.textContent ?? null
  const hitButtons = (host: HTMLElement): HTMLButtonElement[] => [...host.querySelectorAll<HTMLButtonElement>('[data-testid="scene-hit-target"]')]
  const hitOf = (host: HTMLElement, kind: string): HTMLButtonElement => {
    const found = hitButtons(host).find((b) => b.dataset.hitKind === kind)
    if (found === undefined) throw new Error(`missing hit ${kind}`)
    return found
  }
  const keys = (host: HTMLElement): string[] => hitButtons(host).map((b) => `${b.dataset.hitKind}:${b.dataset.targetId}`)
  /** 一栋标准单人房加广场 (0,9) 5×6 的小镇替身（与「小镇发展」同一布局）：信箱落在广场顶行倒数第二格 (3,9)。 */
  const ROOM = { roomId: 'room-1', x: 1, y: 0, width: 7, height: 8, interior: { x: 2, y: 1, width: 5, height: 6 }, door: { x: 4, y: 7 }, seats: [{ botId: 'bot-alice', x: 3, y: 2 }] }
  const usePlazaScene = (): void => {
    const cells = new Uint8Array(16 * 16)
    for (let y = 9; y < 15; y++) for (let x = 0; x < 5; x++) cells[y * 16 + x] = CELL_OPEN_FLOOR
    sceneStub.impl = (_previous, tick) => ({ ...scene, tick, layouts: new Map([['sec-a', { floorId: 'sec-a', width: 16, height: 16, openArea: { x: 0, y: 9, width: 5, height: 6 }, rooms: [ROOM], cells }]]) }) as unknown as Scene
  }
  async function townView(host: HTMLElement): Promise<void> {
    await flush()
    await wait(60)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(host.querySelector('[data-testid="overview"]')).not.toBeNull()
      }),
    )
    expect(host.querySelector('[data-testid="overview"]')).not.toBeNull()
  }
  /** drawFloor 与 drawTown 共用记录桩：全景帧带 daylight。 */
  type Frame = Record<string, unknown>
  const frames = (): Frame[] => vi.mocked(drawFloor).mock.calls.map((call) => call[0] as unknown as Frame)
  const townFrames = (): Frame[] => frames().filter((frame) => 'daylight' in frame)
  const unreadOf = (frame: Frame): unknown => frame['mailboxUnread']
  const rerender = (host: HTMLElement, props: Record<string, unknown>): void => render(<Shell lang="zh" platform="linux" team={team} online={true} atlas={atlas} spec={spec} {...props} />, host)
  const readKeys = (): string[] => {
    const out: string[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (key !== null && key.startsWith(DAILY_READ_STORAGE_PREFIX)) out.push(key)
    }
    return out.sort()
  }
  const storedText = (): string => readKeys().map((key) => `${key}=${localStorage.getItem(key) ?? ''}`).join('\n')
  const cjk = /[\u3400-\u9fff\uf900-\ufaff]/
  afterEach(() => {
    for (const key of [READ_KEY_A, READ_KEY_B, `${LEDGER_STORAGE_PREFIX}${HOST_A}`, `${LEDGER_STORAGE_PREFIX}${HOST_B}`]) localStorage.removeItem(key)
    delete (window as { dshPixel?: unknown }).dshPixel
  })

  it('信箱热区与首进未读：kind / id mailbox 的原生按钮、可读名称「广场信箱」、按空间顺序排在公告栏与日历牌之间；首进的全景帧都带 mailboxUnread=true；点击打开 role=dialog 的 daily-news-panel 并写已读键 {version:1, day:今日}，之后的全景帧 mailboxUnread=false；Escape 关闭并把焦点还给热区；进入建筑内部不生成', async () => {
    usePlazaScene()
    stubStageSize(1280, 720)
    const call = stubCalls()
    const host = mount({ team: newsTeam({ older: 9, yesterday: 1 }), snapshot: snapshotOf(HOST_A), projects: PROJECTS, now: () => NOW })
    await townView(host)
    const hit = hitOf(host, 'mailbox')
    expect(hit.tagName).toBe('BUTTON')
    expect(hit.className).toBe('pixel-hit-target')
    expect(hit.getAttribute('aria-label')).toBe('广场信箱')
    expect(keys(host).indexOf('mailbox:mailbox')).toBe(keys(host).indexOf('bulletin-board:bulletin-board') + 1)
    expect(keys(host).indexOf('mailbox:mailbox')).toBe(keys(host).indexOf('calendar-board:calendar-board') - 1)
    // 首进未读：没有已读键，每一张全景帧都画带红旗的信箱
    await expect.poll(() => townFrames().length).toBeGreaterThan(0)
    expect(townFrames().every((frame) => unreadOf(frame) === true)).toBe(true)
    expect(localStorage.getItem(READ_KEY_A)).toBeNull()
    expect(readKeys()).toEqual([])
    hit.focus()
    hit.click()
    await flush()
    const panel = q(host, 'daily-news-panel')
    expect(panel?.getAttribute('role')).toBe('dialog')
    expect(panel?.getAttribute('aria-label')).toBe('小镇日报')
    expect(panel?.className).toContain('pixel-panel')
    expect(host.querySelector('main')?.getAttribute('data-level')).toBe('overview') // 不改导航
    expect(JSON.parse(localStorage.getItem(READ_KEY_A) ?? 'null')).toEqual({ version: DAILY_NEWS_VERSION, day: TODAY })
    // 打开即已读：之后的每一张全景帧都是普通信箱
    await expect.poll(() => townFrames().at(-1)).toMatchObject({ mailboxUnread: false })
    await wait(120)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(townFrames().filter((frame) => unreadOf(frame) === true).length).toBeGreaterThan(0) // 打开前的帧确实带旗标
        expect(call.mock.calls.map((args) => args[0]).filter((endpoint) => endpoint === 'schedules')).toEqual(['schedules'])
      }),
    )
    expect(townFrames().filter((frame) => unreadOf(frame) === true).length).toBeGreaterThan(0) // 打开前的帧确实带旗标
    expect(townFrames().slice(townFrames().findIndex((frame) => unreadOf(frame) === false)).every((frame) => unreadOf(frame) === false)).toBe(true)
    // 打开只读一次 schedules
    expect(call.mock.calls.map((args) => args[0]).filter((endpoint) => endpoint === 'schedules')).toEqual(['schedules'])
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flush()
    expect(q(host, 'daily-news-panel')).toBeNull()
    expect(document.activeElement).toBe(hit)
    // 进入建筑内部：不再有 mailbox 热区
    ;(host.querySelector('[data-testid="room-cell"]') as HTMLButtonElement).click()
    await flush()
    expect(host.querySelector('main')?.getAttribute('data-level')).toBe('room')
    expect(hitButtons(host).some((b) => b.dataset.hitKind === 'mailbox')).toBe(false)
  })

  it('已读按主机与日期：同主机重挂载不再亮旗也不再写；换主机从未读重新起算、各写各的键；拨钟到次日重新未读、打开写次日；离线或快照无主机标识时不亮旗、打开也不写', async () => {
    usePlazaScene()
    stubStageSize(1280, 720)
    stubCalls()
    const first = mount({ team: newsTeam({ older: 0, yesterday: 0 }), snapshot: snapshotOf(HOST_A), projects: PROJECTS, now: () => NOW })
    await townView(first)
    hitOf(first, 'mailbox').click()
    await flush()
      expect(JSON.parse(localStorage.getItem(READ_KEY_A) ?? 'null')).toEqual({ version: DAILY_NEWS_VERSION, day: TODAY })
      render(null, first)
      vi.mocked(drawCalls).mockClear() // 记录桩跨挂载共享：只看本次挂载之后的帧
      // 同主机重挂载：已读，旗标不亮
    const again = mount({ team: newsTeam({ older: 0, yesterday: 0 }), snapshot: snapshotOf(HOST_A), projects: PROJECTS, now: () => NOW })
    await townView(again)
    await expect.poll(() => townFrames().length).toBeGreaterThan(0)
      expect(townFrames().every((frame) => unreadOf(frame) === false)).toBe(true)
      render(null, again)
      vi.mocked(drawCalls).mockClear()
      // 换主机 B：从未读起算；打开写 B 自己的键，A 的不变
    const hostB = mount({ team: newsTeam({ older: 0, yesterday: 0 }), snapshot: snapshotOf(HOST_B), projects: PROJECTS, now: () => NOW })
    await townView(hostB)
    await expect.poll(() => townFrames().length).toBeGreaterThan(0)
    expect(townFrames().every((frame) => unreadOf(frame) === true)).toBe(true)
    expect(localStorage.getItem(READ_KEY_B)).toBeNull()
    hitOf(hostB, 'mailbox').click()
    await flush()
    expect(JSON.parse(localStorage.getItem(READ_KEY_B) ?? 'null')).toEqual({ version: DAILY_NEWS_VERSION, day: TODAY })
    expect(JSON.parse(localStorage.getItem(READ_KEY_A) ?? 'null')).toEqual({ version: DAILY_NEWS_VERSION, day: TODAY })
      expect(readKeys()).toEqual([READ_KEY_A, READ_KEY_B])
      render(null, hostB)
      vi.mocked(drawCalls).mockClear()
      // 拨钟到次日：A 的已读日期已是昨天 → 重新未读；打开写次日
    const nextDay = mount({ team: newsTeam({ older: 0, yesterday: 0 }), snapshot: snapshotOf(HOST_A), projects: PROJECTS, now: () => NOW + 24 * 60 * MINUTE })
    await townView(nextDay)
    await expect.poll(() => townFrames().length).toBeGreaterThan(0)
    expect(townFrames().every((frame) => unreadOf(frame) === true)).toBe(true)
    hitOf(nextDay, 'mailbox').click()
    await flush()
      expect(JSON.parse(localStorage.getItem(READ_KEY_A) ?? 'null')).toEqual({ version: DAILY_NEWS_VERSION, day: NEXT_DAY })
      render(null, nextDay)
      vi.mocked(drawCalls).mockClear()
      // 离线 / 快照无主机标识：不亮旗（没有可归属的主机），日报照常能打开，但不写任何已读键
      const before = readKeys()
      for (const props of [{ online: false, snapshot: snapshotOf(HOST_A) }, { snapshot: snapshotOf() }]) {
        vi.mocked(drawCalls).mockClear()
        const noHost = mount({ team: newsTeam({ older: 0, yesterday: 0 }), projects: PROJECTS, now: () => NOW + 2 * 24 * 60 * MINUTE, ...props })
      await townView(noHost)
      await expect.poll(() => townFrames().length).toBeGreaterThan(0)
      expect(townFrames().every((frame) => unreadOf(frame) === false), JSON.stringify(props)).toBe(true)
      hitOf(noHost, 'mailbox').click()
      await flush()
      expect(q(noHost, 'daily-news-panel')).not.toBeNull()
      render(null, noHost)
    }
    expect(readKeys()).toEqual(before)
  })

  it('未读状态进静态态画面签名（mailbox:flag / none 独立成段；默认 false 与四参调用相同）；静态态（motion: quiet）下打开信箱使未读 → 已读，请求重绘且之后的每一张全景帧 drawTown 都收到 mailboxUnread=false', async () => {
    const sceneNow = { ...scene, tick: 9 }
    const base = staticSignature(sceneNow as unknown as Scene, true, '', '')
    expect(staticSignature(sceneNow as unknown as Scene, true, '', '', false)).toBe(base) // 默认 false 兼容既有四参调用
    expect(base).toContain('|mailbox:none')
    expect(staticSignature(sceneNow as unknown as Scene, true, '', '', true)).not.toBe(base)
    expect(staticSignature(sceneNow as unknown as Scene, true, '', '', true)).toContain('|mailbox:flag')
    expect(staticSignature(sceneNow as unknown as Scene, true, '', '', true)).not.toContain('mailbox:none')
    // 其余各段照常进签名
    expect(staticSignature(sceneNow as unknown as Scene, false, '', '', true)).not.toBe(staticSignature(sceneNow as unknown as Scene, true, '', '', true))
    usePlazaScene()
    stubStageSize(1280, 720)
    stubCalls()
    const host = mount({ team: newsTeam({ older: 0, yesterday: 0 }, { prefs: { motion: 'quiet' } }), snapshot: snapshotOf(HOST_A), projects: PROJECTS, now: () => NOW })
    await townView(host)
    await wait(250)
    vi.mocked(drawCalls).mockClear()
    // 静态态：场景照常推进但画面签名不变，不再重绘
    await wait(250)
    expect(townFrames()).toHaveLength(0)
    hitOf(host, 'mailbox').click()
    await flush()
    // 未读 → 已读：签名变化请求重绘，重绘后的全景帧都是普通信箱
    await expect.poll(() => townFrames().length).toBeGreaterThanOrEqual(1)
    await wait(150)
    // 等到条件成立再断言：固定 sleep 到点时往往还没就绪（coverage 插桩加并发），等条件而不是只等时间
    await waitUntil(() =>
      meets(() => {
        expect(townFrames().length).toBeGreaterThanOrEqual(1)
        expect(q(host, 'daily-news-panel')).not.toBeNull()
      }),
    )
    expect(townFrames().length).toBeGreaterThanOrEqual(1)
    expect(townFrames().every((frame) => unreadOf(frame) === false)).toBe(true)
    expect(q(host, 'daily-news-panel')).not.toBeNull()
  })

  it('浮层四栏：昨日收成（村民名、数量、目标）、等你处理（总数与最早一项的等待时长）、今日日程（数量与最近一条）、小镇新闻（新解锁的心与项目）；账本推送后收成与小镇新闻随新数据更新；回看前一日只两栏并注记', async () => {
    usePlazaScene()
    stubStageSize(1280, 720)
    stubCalls()
    const approvals = { work: { approvals: [{ id: 'ap-1', roomId: 'room-1', botId: 'bot-alice', tool: 'shell', at: NOW - 90 * MINUTE }] } }
    const host = mount({ team: newsTeam({ older: 9, yesterday: 1 }, approvals), snapshot: snapshotOf(HOST_A), projects: PROJECTS, now: () => NOW })
    await townView(host)
    hitOf(host, 'mailbox').click()
    await flush()
    await expect.poll(() => text(host, 'daily-news-schedule-count')).toBe('今天有 1 项日程')
    expect(text(host, 'daily-news-date')).toContain(localDayKey(NOW, zone).slice(0, 4))
    expect(q(host, 'daily-news-harvest')?.getAttribute('data-day')).toBe(YESTERDAY)
    expect(all(host, 'daily-news-harvest-group').map((el) => [el.dataset.botId, el.textContent])).toEqual([['bot-alice', 'Alice完成 1 个任务' + GOAL_SENTINEL]])
    expect(all(host, 'daily-news-goal').map((el) => el.textContent)).toEqual([GOAL_SENTINEL])
    expect(text(host, 'daily-news-pending-total')).toBe('共 2 项待处理') // 1 个审批 + 1 个提问
    expect(text(host, 'daily-news-pending-wait')).toBe('最早一项已等待 1 小时 30 分钟')
    expect(text(host, 'daily-news-schedule-nearest')).toContain(SCHEDULE_SENTINEL)
    expect(text(host, 'daily-news-heart')).toBe('Alice 的好感度升到 2 颗心') // 9 个 = 18 点（1 心）→ 再 1 个 = 20 点（2 心）
    expect(q(host, 'daily-news-heart')?.dataset.hearts).toBe('2')
    expect(all(host, 'daily-news-project').map((el) => [el.dataset.projectId, el.textContent])).toEqual([['fountain', '广场喷泉']]) // 累计 9 → 10 跨过 fountain 的门槛
    expect(q(host, 'daily-news-lookback-note')).toBeNull()
    expect(q(host, 'daily-news-news-empty')).toBeNull()
    // 账本推送：昨日再完成 5 个 → 收成 6 个、累计 15（3 心）
    rerender(host, { team: newsTeam({ older: 9, yesterday: 6 }, approvals), snapshot: snapshotOf(HOST_A), projects: PROJECTS, now: () => NOW })
    await expect.poll(() => all(host, 'daily-news-goal').length).toBe(6)
    expect(text(host, 'daily-news-heart')).toBe('Alice 的好感度升到 3 颗心')
    // 回看前一日：只显示昨日收成与小镇新闻，并注记
    ;(all(host, 'daily-news-day').find((el) => el.dataset.day === YESTERDAY) as HTMLButtonElement).click()
    await flush()
    expect(text(host, 'daily-news-lookback-note')).toBe('回看只显示昨日收成与小镇新闻')
    expect(q(host, 'daily-news-waiting')).toBeNull()
    expect(q(host, 'daily-news-schedule')).toBeNull()
    expect(q(host, 'daily-news-harvest')?.getAttribute('data-day')).toBe(BEFORE_YESTERDAY)
    expect(all(host, 'daily-news-harvest-group').map((el) => el.textContent)).toEqual(['Alice完成 9 个任务']) // 远端已清理的旧任务只计数量
    expect(all(host, 'daily-news-goal')).toHaveLength(0)
    // 回看 12-19 那期：收成日 12-18 的 9 个任务让 Alice 当天从 0 升到 1 心（项目累计 9 未达门槛）
    expect(all(host, 'daily-news-heart').map((el) => [el.dataset.botId, el.dataset.from, el.dataset.hearts, el.textContent])).toEqual([['bot-alice', '0', '1', 'Alice 的好感度升到 1 颗心']])
    expect(q(host, 'daily-news-news-empty')).toBeNull()
    ;(all(host, 'daily-news-day').find((el) => el.dataset.day === TODAY) as HTMLButtonElement).click()
    await flush()
    expect(q(host, 'daily-news-waiting')).not.toBeNull()
  })

  it('只读宿主：日报照常打开显示四栏、已读日期照常记在本机；全程除只读的 usage 与 schedules 外没有任何端点调用；任务目标与日程标题不进 localStorage', async () => {
    usePlazaScene()
    stubStageSize(1280, 720)
    const call = stubCalls()
    const host = mount({ team: newsTeam({ older: 9, yesterday: 1 }, { readOnly: true }), snapshot: snapshotOf(HOST_A), projects: PROJECTS, now: () => NOW })
    await townView(host)
    hitOf(host, 'mailbox').click()
    await flush()
    await expect.poll(() => text(host, 'daily-news-schedule-count')).toBe('今天有 1 项日程')
    expect(q(host, 'daily-news-panel')).not.toBeNull()
    expect(JSON.parse(localStorage.getItem(READ_KEY_A) ?? 'null')).toEqual({ version: DAILY_NEWS_VERSION, day: TODAY })
    const endpoints = call.mock.calls.map((args) => args[0])
    expect([...new Set(endpoints)].sort()).toEqual(['schedules', 'usage'])
    expect(storedText()).not.toContain('GOAL-SENTINEL')
    expect(storedText()).not.toContain('SCHEDULE-SENTINEL')
  })

  it('English：信箱热区可读名称、标题、关闭、日期、四栏标题、空态与回看注记都是英文且无 CJK（任务目标与日程标题是数据）', async () => {
    usePlazaScene()
    stubStageSize(1280, 720)
    stubCalls()
    const en = mount({ lang: 'en', team: newsTeam({ older: 9, yesterday: 1 }), snapshot: snapshotOf(HOST_A), projects: PROJECTS, now: () => NOW })
    await townView(en)
    const hit = hitOf(en, 'mailbox')
    expect(hit.getAttribute('aria-label')).toBe('Town mailbox')
    hit.click()
    await flush()
    await expect.poll(() => text(en, 'daily-news-schedule-count')).toBe('1 schedule today')
    const panel = q(en, 'daily-news-panel')
    expect(panel?.getAttribute('aria-label')).toBe('Town Daily News')
    expect(q(en, 'daily-news-close')?.getAttribute('aria-label')).toBe('Close')
    expect(all(en, 'daily-news-day')[0]?.parentElement?.getAttribute('aria-label')).toBe('Last 7 days')
    expect(all(en, 'daily-news-day').every((el) => !(cjk.test(el.textContent ?? '') || cjk.test(el.getAttribute('aria-label') ?? '')))).toBe(true)
    for (const [testid, heading] of [['daily-news-harvest', "Yesterday's harvest"], ['daily-news-waiting', 'Waiting for you'], ['daily-news-schedule', "Today's schedule"], ['daily-news-news', 'Town news']] as const) {
      const section = q(en, testid)
      expect(section?.getAttribute('aria-label'), testid).toBe(heading)
      expect(section?.querySelector('h3')?.textContent, testid).toBe(heading)
    }
    expect(text(en, 'daily-news-heart')).toBe('Alice reached 2 hearts')
    expect(text(en, 'daily-news-project')).toBe('Plaza fountain')
    expect(text(en, 'daily-news-pending-total')).toBe('2 items waiting')
    expect(q(en, 'daily-news-pending-wait')).toBeNull() // 这个团队的待处理项没有时间戳
    // 界面模板无 CJK：只核对模板自己的节点（标题、日期按钮、心的条目、项目名、计数行）与可读名称；
    // 任务目标（GOAL-SENTINEL）与日程标题（SCHEDULE-SENTINEL）是中文数据，不在这里查
    const labelled = [panel, hit, q(en, 'daily-news-harvest'), q(en, 'daily-news-waiting'), q(en, 'daily-news-schedule'), q(en, 'daily-news-news'), ...all(en, 'daily-news-day')].filter((el): el is HTMLElement => el !== null)
    for (const el of labelled) expect(el.getAttribute('aria-label') ?? '', `CJK aria <${el.getAttribute('data-testid') ?? el.tagName}>`).not.toMatch(cjk)
    const templateText = [
      ...labelled.flatMap((el) => [...el.querySelectorAll('h2, h3')]).map((node) => node.textContent),
      ...all(en, 'daily-news-day').map((el) => el.textContent),
      ...all(en, 'daily-news-heart').map((el) => el.textContent),
      ...all(en, 'daily-news-project').map((el) => el.textContent),
      text(en, 'daily-news-pending-total'),
      text(en, 'daily-news-schedule-count')
    ]
    for (const value of templateText) expect(value ?? '', 'CJK text').not.toMatch(cjk)
    expect(all(en, 'daily-news-harvest-group').map((el) => el.querySelector('.pixel-daily-news__count')?.textContent)).toEqual(['1 task completed'])
    // 回看注记与空态
    ;(all(en, 'daily-news-day').find((el) => el.dataset.day === BEFORE_YESTERDAY) as HTMLButtonElement).click()
    await flush()
    expect(text(en, 'daily-news-lookback-note')).toBe("Looking back shows only yesterday's harvest and town news")
    expect(text(en, 'daily-news-harvest-empty')).toBe('No tasks were completed yesterday')
    expect(text(en, 'daily-news-news-empty')).toBe('No new hearts or town projects yesterday')
    expect(q(en, 'daily-news-lookback-note')?.textContent ?? '').not.toMatch(cjk)
    render(null, en)
    // 没有待处理项时的空态
    const emptyTeam = { ...newsTeam({ older: 0, yesterday: 0 }), userQuestions: {}, work: { approvals: [] } } // 没有任务、没有待处理项
    stubCalls(USAGE_OK, { available: true, tasks: [] }) // 今天没有日程
    // 换一台没有账本缓存的主机 B：主机 A 的缓存里还记着上面几次挂载的任务，收成不会是空的
    const enEmpty = mount({ lang: 'en', team: emptyTeam, snapshot: snapshotOf(HOST_B), projects: PROJECTS, now: () => NOW })
    await townView(enEmpty)
    hitOf(enEmpty, 'mailbox').click()
    await flush()
    await expect.poll(() => q(enEmpty, 'daily-news-schedule')?.querySelector('.pixel-panel__empty')?.textContent).toBe('No schedules today')
    expect(q(enEmpty, 'daily-news-waiting')?.querySelector('.pixel-panel__empty')?.textContent).toBe('Nothing is waiting for you')
    expect(q(enEmpty, 'daily-news-schedule-nearest')).toBeNull()
    await expect.poll(() => text(enEmpty, 'daily-news-harvest-empty')).toBe('No tasks were completed yesterday')
    await expect.poll(() => text(enEmpty, 'daily-news-news-empty')).toBe('No new hearts or town projects yesterday')
  })

  it('降级：usage 失败时隐藏新解锁的心（项目照常）；项目表为空时隐藏项目（心照常）；两者皆不可用时隐藏整栏；没有可归属主机的账本时不显示昨日收成与小镇新闻', async () => {
    usePlazaScene()
    stubStageSize(1280, 720)
    stubCalls(USAGE_FAIL)
    const noUsage = mount({ team: newsTeam({ older: 9, yesterday: 1 }), snapshot: snapshotOf(HOST_A), projects: PROJECTS, now: () => NOW })
    await townView(noUsage)
    hitOf(noUsage, 'mailbox').click()
    await flush()
    await expect.poll(() => q(noUsage, 'daily-news-news')).not.toBeNull()
    expect(q(noUsage, 'daily-news-hearts')).toBeNull()
    expect(all(noUsage, 'daily-news-heart')).toHaveLength(0)
    expect(all(noUsage, 'daily-news-project')).toHaveLength(1)
    render(null, noUsage)
    stubCalls()
    const noProjects = mount({ team: newsTeam({ older: 9, yesterday: 1 }), snapshot: snapshotOf(HOST_A), projects: [], now: () => NOW })
    await townView(noProjects)
    hitOf(noProjects, 'mailbox').click()
    await flush()
    await expect.poll(() => all(noProjects, 'daily-news-heart').length).toBe(1)
    expect(q(noProjects, 'daily-news-projects')).toBeNull()
    expect(all(noProjects, 'daily-news-project')).toHaveLength(0)
    render(null, noProjects)
    stubCalls(USAGE_FAIL)
    const neither = mount({ team: newsTeam({ older: 9, yesterday: 1 }), snapshot: snapshotOf(HOST_A), projects: [], now: () => NOW })
    await townView(neither)
    hitOf(neither, 'mailbox').click()
    await flush()
    await expect.poll(() => q(neither, 'daily-news-harvest')).not.toBeNull()
    expect(q(neither, 'daily-news-news')).toBeNull()
    render(null, neither)
    // 快照无主机标识：账本不归属任何主机 → 不显示昨日收成与小镇新闻，等你处理与今日日程照常
    stubCalls()
    const noHost = mount({ team: newsTeam({ older: 9, yesterday: 1 }), snapshot: snapshotOf(), projects: PROJECTS, now: () => NOW })
    await townView(noHost)
    hitOf(noHost, 'mailbox').click()
    await flush()
    await expect.poll(() => text(noHost, 'daily-news-schedule-count')).toBe('今天有 1 项日程')
    expect(q(noHost, 'daily-news-harvest')).toBeNull()
    expect(q(noHost, 'daily-news-news')).toBeNull()
    expect(text(noHost, 'daily-news-pending-total')).toBe('共 2 项待处理')
  })
})

// 顶栏状态灯旁的重试按钮（add-pixel-status-lamp-retry）：界面把重连中同时显示为「离线」徽标（没有独立的 offline 状态），
// 按钮与徽标并存，判定一律按 data-status=reconnecting；点击走与完整面板相同的 window.dshPixel.retry() 通道。
describe('Shell > 状态灯重试按钮（status-lamp-retry）', () => {
  const snapshotOf = (status: 'online' | 'reconnecting'): Record<string, unknown> => ({
    status,
    capabilityMode: 'declared',
    versionHint: null,
    counts: { bots: 2, rooms: 2, sections: 2, agents: 0 },
    revision: 1,
    lastEventAt: null
  })
  const badgeOf = (host: HTMLElement): Element | null => host.querySelector('[data-testid="shell-offline-badge"]')
  const lampOf = (host: HTMLElement): Element | null => host.querySelector('.pixel-shell__bar [data-testid="connection-status"]')
  const retryOf = (host: HTMLElement): HTMLButtonElement | null => host.querySelector('.pixel-shell__bar [data-testid="status-lamp-retry"]')
  const setDshPixel = (value: unknown): void => {
    ;(window as { dshPixel?: unknown }).dshPixel = value
  }

  afterEach(() => {
    delete (window as { dshPixel?: unknown }).dshPixel
  })

  it('status-lamp-retry：重连中状态灯旁显示重试按钮并与离线徽标并存；点击调用 dshPixel.retry 一次、不展开完整面板；在线快照无该按钮；retry 缺失时点击不抛', async () => {
    const retry = vi.fn(async () => {})
    setDshPixel({ retry })
    const host = mount({ online: false, snapshot: snapshotOf('reconnecting') })
    await waitUntil(() => meets(() => expect(retryOf(host)).not.toBeNull()))
    // 并存：离线徽标 + 状态灯（data-status 仍 reconnecting）+ 重试按钮
    expect(badgeOf(host)?.textContent).toBe('离线')
    expect(lampOf(host)?.getAttribute('data-status')).toBe('reconnecting')
    expect(lampOf(host)?.getAttribute('role')).toBe('status')
    expect(retryOf(host)?.tagName).toBe('BUTTON')
    expect(retryOf(host)?.textContent).toBe('重试')
    expect(host.querySelector('.pixel-status')).toBeNull()
    ;(retryOf(host) as HTMLButtonElement).click()
    await waitFor(() => expect(retry).toHaveBeenCalledTimes(1))
    expect(retry).toHaveBeenCalledTimes(1)
    // 点击后仍不展开完整面板，按钮与徽标都还在
    expect(host.querySelector('.pixel-status')).toBeNull()
    expect(retryOf(host)).not.toBeNull()
    expect(badgeOf(host)).not.toBeNull()
    // 在线快照：有状态灯，没有重试按钮，也没有离线徽标
    const online = mount({ online: true, snapshot: snapshotOf('online') })
    await waitUntil(() => meets(() => expect(lampOf(online)).not.toBeNull()))
    expect(lampOf(online)?.getAttribute('data-status')).toBe('online')
    expect(retryOf(online)).toBeNull()
    expect(badgeOf(online)).toBeNull()
    // retry 缺失（接口没暴露）：点击不抛
    setDshPixel({})
    const bare = mount({ online: false, snapshot: snapshotOf('reconnecting') })
    await waitUntil(() => meets(() => expect(retryOf(bare)).not.toBeNull()))
    expect(() => (retryOf(bare) as HTMLButtonElement).click()).not.toThrow()
  })

  it('status-lamp-retry-error-safe：retry 返回 rejected Promise 或同步抛错时点击不产生未处理拒绝 / 未捕获异常，页面不崩；正常 resolve 不受影响', async () => {
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason)
    }
    const nodeProcess = (globalThis as unknown as { process?: { on(event: string, listener: (reason: unknown) => void): unknown; off(event: string, listener: (reason: unknown) => void): unknown } })
      .process
    nodeProcess?.on('unhandledRejection', onUnhandled)
    try {
      // 拒绝：点击后等微任务跑完，没有未处理拒绝，页面照旧。
      // retry 这里不能用 vi.fn：vitest 的 spy 为了记录 settledResults 会给 mock 返回的 promise 挂上处理，它就成了「已处理」的拒绝，
      // 去掉实现里的 .catch 也不会产生未处理拒绝（变异演练实测的假绿）。用普通函数 + 手工计数。
      let rejectCalls = 0
      const rejecting = (): Promise<void> => {
        rejectCalls += 1
        return Promise.reject(new Error('retry ipc down'))
      }
      setDshPixel({ retry: rejecting })
      const rejectingHost = mount({ online: false, snapshot: snapshotOf('reconnecting') })
      await waitUntil(() => meets(() => expect(retryOf(rejectingHost)).not.toBeNull()))
      ;(retryOf(rejectingHost) as HTMLButtonElement).click()
      await flush()
      expect(rejectCalls).toBe(1)
      expect(unhandled).toEqual([])
      expect(retryOf(rejectingHost)).not.toBeNull()
      expect(badgeOf(rejectingHost)).not.toBeNull()
      // 同步抛错：直接 click、外面不包 try——异常若冒出来用例本身就红，不能靠吞掉异常来断言「没崩」
      const throwing = vi.fn(() => {
        throw new Error('retry sync boom')
      })
      setDshPixel({ retry: throwing })
      const throwingHost = mount({ online: false, snapshot: snapshotOf('reconnecting') })
      await waitUntil(() => meets(() => expect(retryOf(throwingHost)).not.toBeNull()))
      ;(retryOf(throwingHost) as HTMLButtonElement).click()
      await flush()
      expect(throwing).toHaveBeenCalledTimes(1)
      expect(retryOf(throwingHost)).not.toBeNull()
      expect(badgeOf(throwingHost)).not.toBeNull()
      // 正常 resolve：照常调用一次
      const resolving = vi.fn(async () => {})
      setDshPixel({ retry: resolving })
      const resolvingHost = mount({ online: false, snapshot: snapshotOf('reconnecting') })
      await waitUntil(() => meets(() => expect(retryOf(resolvingHost)).not.toBeNull()))
      ;(retryOf(resolvingHost) as HTMLButtonElement).click()
      await waitFor(() => expect(resolving).toHaveBeenCalledTimes(1))
      expect(resolving).toHaveBeenCalledTimes(1)
      await flush()
      expect(unhandled).toEqual([])
    } finally {
      nodeProcess?.off('unhandledRejection', onUnhandled)
    }
  })
})
