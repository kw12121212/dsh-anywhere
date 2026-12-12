// @vitest-environment happy-dom
// 只读骨架组件的 DOM 行为测试（electron-office-readonly-shell t4/t5）。
// Shell 依赖 scene-core 已解析的 Atlas 与 SceneSpec：这里用 vi.mock 替换 buildScene，
// 使组件测试不需要真实图集（渲染层保持无 node 依赖；真实图集的绘制由 node 侧的
// draw-floor.render.test 与 e2e 覆盖）。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { render } from 'preact'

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

vi.mock('../../main/scene/scene', () => ({ buildScene: () => scene }))
vi.mock('./canvas-painter', () => ({ createSurface: () => ({ ctx: {}, canvas: {} }), paint: vi.fn() }))

import './i18n' // 文案表加载时注入双语名称
import { Shell } from './Shell'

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

const atlas = {} as never
const spec = {} as never

// Preact 的 effect 挂载与状态更新需要几轮 tick 才落到 DOM
async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0))
}

function mount(props: Record<string, unknown> = {}): HTMLElement {
  const host = document.createElement('div')
  document.body.appendChild(host)
  render(<Shell lang="zh" platform="linux" team={team} online={true} atlas={atlas} spec={spec} {...props} />, host)
  return host
}

afterEach(() => {
  document.body.innerHTML = ''
})

describe('Shell > 三级导航', () => {
  it('总览→房间→返回楼层→返回总览，面包屑逐级可见', async () => {
    const host = mount()
    await flush()
    expect(host.querySelector('[data-testid="overview"]')).not.toBeNull()
    ;(host.querySelector('[data-testid="room-cell"]') as HTMLButtonElement).click()
    await flush()
    expect(host.querySelector('[data-testid="floor-view"]')?.getAttribute('data-level')).toBe('room')
    expect(host.querySelector('[data-testid="crumb-room"]')?.textContent).toContain('平台组')
    expect(host.querySelector('[data-testid="chat-placeholder"]')).not.toBeNull()
    ;(host.querySelector('[data-testid="crumb-floor"]') as HTMLButtonElement).click()
    await flush()
    expect(host.querySelector('[data-testid="floor-view"]')?.getAttribute('data-level')).toBe('floor')
    ;(host.querySelector('[data-testid="crumb-overview"]') as HTMLButtonElement).click()
    await flush()
    expect(host.querySelector('[data-testid="overview"]')).not.toBeNull()
  })
})

describe('Shell > 总览房间列表', () => {
  it('每层一个带可读名称的 ul，房间是 button；开放工位区恒存在', async () => {
    const host = mount()
    await flush()
    const lists = host.querySelectorAll('.pixel-overview__rooms')
    expect(lists.length).toBe(3) // 研发、运营、开放工位区
    for (const ul of lists) expect(ul.getAttribute('aria-label')).toBeTruthy()
    expect(host.querySelectorAll('[data-testid="room-cell"]').length).toBe(2)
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
    const { shellControl } = await import('./Shell')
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
    // 夹具的群名与分组名是中文数据（服务端给的），不属于界面文案：只断言顶栏、标题与楼层标题里的界面文案
    const openFloor = [...host.querySelectorAll('.pixel-overview__floor')].find((f) => f.querySelector('h2')?.textContent === '研发')?.nextElementSibling
    const chrome = [host.querySelector('.pixel-shell__bar')?.textContent, host.querySelector('.pixel-overview h1')?.textContent].join('\n')
    expect(chrome).not.toMatch(/[\u4e00-\u9fff]/)
    expect(chrome).toContain('Needs you')
    // 开放工位区恒存在，且在 English 模式下用英文名
    const floors = [...host.querySelectorAll('.pixel-overview__floor h2')].map((h) => h.textContent)
    expect(floors).toContain('Open desks')
    void openFloor
  })
})
