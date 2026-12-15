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

// 音效宿主换成可观测的假宿主（happy-dom 没有 AudioContext）：记录每次实际发声的音序。
const soundLog = vi.hoisted(() => ({ notes: [] as unknown[] }))
vi.mock('./sound', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sound')>()
  return {
    ...actual,
    browserSoundHost: () => ({ isHidden: () => false, playNotes: (notes: unknown) => void soundLog.notes.push(notes) })
  }
})

import './i18n' // 文案表加载时注入双语名称
import { Shell } from './PixelShell'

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
