// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ConnectionSnapshot } from '../../main/dsbot/connection'

const online: ConnectionSnapshot = {
  status: 'auth-expired',
  capabilityMode: 'declared',
  versionHint: null,
  counts: { bots: 3, rooms: 1, sections: 1, agents: 0 },
  revision: 9,
  lastEventAt: null
}

afterEach(() => {
  document.body.innerHTML = ''
  vi.resetModules()
})

describe('像素页入口', () => {
  it('挂载后读取快照、订阅推送，并把按钮转成 preload 调用', async () => {
    document.body.innerHTML = '<div id="pixel-root"></div>'
    let push: (s: ConnectionSnapshot) => void = () => {}
    const api = {
      call: vi.fn(),
      getSnapshot: vi.fn(() => Promise.resolve(online)),
      onSnapshot: vi.fn((listener: (s: ConnectionSnapshot) => void) => {
        push = listener
      }),
      retry: vi.fn(() => Promise.resolve()),
      openSettings: vi.fn(() => Promise.resolve()),
      // 只读数据订阅（本用例只测连接状态面板的既有行为）：给空订阅器，断言不变
      onTeam: vi.fn(() => ({ close: vi.fn() })),
      onNotices: vi.fn(() => ({ close: vi.fn() }))
    }
    Object.assign(window, { dshPixel: api })
    Object.defineProperty(navigator, 'language', { value: 'zh-CN', configurable: true })
    await import('./main')
    expect(document.documentElement.lang).toBe('zh-CN')
    await vi.waitFor(() => expect(document.body.textContent).toContain('会话失效'))
    document.querySelector('button')?.click()
    expect(api.openSettings).toHaveBeenCalled()
    push({ ...online, status: 'reconnecting' })
    await vi.waitFor(() => expect(document.body.textContent).toContain('重连中'))
    document.querySelector('button')?.click()
    expect(api.retry).toHaveBeenCalled()
  })

  it('loadShellAssets 并行加载项目表 ./pixel/town-projects.json：合法表解析为项目；缺失、畸形或请求失败时降级为空项目表，不阻断其余资产（pixel-town-development）', async () => {
    vi.doMock('../../main/scene/atlas', () => ({ parseAtlas: () => ({ mockedAtlas: true }) }))
    vi.doMock('../../main/scene/spec', () => ({ parseSceneSpec: () => ({ mockedSpec: true }) }))
    const { loadShellAssets } = await import('./main')
    const table = { schema: 'pixel-office-town-projects/v1', projects: [{ id: 'fountain', nameKey: 'townProjectFountain', placement: 'plaza-bottom-center', threshold: 10, tiles: ['town-fountain'] }] }
    const fetcherFor = (mode: 'ok' | 'malformed' | 'missing' | 'reject') =>
      vi.fn(async (url: string) => {
        if (url.endsWith('frames.json')) return { json: async () => ({}) }
        if (url.endsWith('scene-spec.json')) return { text: async () => '' }
        if (url.endsWith('atlas.bin')) return { arrayBuffer: async () => new ArrayBuffer(0) }
        if (url.endsWith('town-projects.json')) {
          if (mode === 'reject') throw new Error('network down')
          if (mode === 'missing') return { json: async () => Promise.reject(new Error('404')) }
          if (mode === 'malformed') return { json: async () => ({ schema: 'other/v1', projects: [] }) }
          return { json: async () => table }
        }
        throw new Error(`unexpected url ${url}`)
      })
    const ok = fetcherFor('ok')
    const assets = await loadShellAssets(ok as unknown as typeof fetch)
    expect(assets).not.toBeNull()
    expect(assets?.projects.map((project) => project.id)).toEqual(['fountain'])
    expect(ok.mock.calls.map((call) => call[0]).sort()).toEqual(['./pixel/atlas.bin', './pixel/frames.json', './pixel/scene-spec.json', './pixel/town-projects.json'])
    for (const mode of ['malformed', 'missing', 'reject'] as const) {
      const degraded = await loadShellAssets(fetcherFor(mode) as unknown as typeof fetch)
      expect(degraded, mode).not.toBeNull()
      expect(degraded?.projects, mode).toEqual([])
    }
  })

  it('没有挂载点时不渲染', async () => {
    Object.assign(window, { dshPixel: { onSnapshot: vi.fn(), getSnapshot: vi.fn(), onTeam: vi.fn(() => ({ close: vi.fn() })), onNotices: vi.fn(() => ({ close: vi.fn() })) } })
    const module = await import('./main')
    expect(typeof module.App).toBe('function')
    expect(document.body.innerHTML).toBe('')
  })

  it('在线快照：不再渲染完整状态面板，外壳顶栏出现状态灯（data-status=online）与版本提示条，仍能点顶栏按钮；推送非在线后完整面板回到外壳上方（electron-office-hud-skin）', async () => {
    document.body.innerHTML = '<div id="pixel-root"></div>'
    // 像素资产与场景换成桩（与 PixelShell.test 同款）：本用例只验入口的在线/非在线分支，不验真实绘制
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
    const frame = (anim: string, index: number): Record<string, unknown> => ({ id: `${anim}-down-${index}`, anim, dir: 'down', index, layout: 'down', flip: false, showProp: false, bob: 0, resolvedDir: 'down' })
    // 【适配理由】玩家化身的外观由帧清单登记的 avatar / hash / dimensions 派生（electron-office-player-avatar），外壳挂载时会算一次；
    // 图集替身按真实帧清单的形态补一份最小的派生登记，既有断言不变。
    const dimension = (offset: number, variants: string[]): Record<string, unknown> => ({ reduce: 'modulo', bits: 4, offset, variants })
    const atlas = {
      derivation: {
        stateAnims: { idle: 'idle', working: 'work', waiting: 'raise', paused: 'idle', error: 'error', offline: 'idle', done: 'done' },
        hash: { algorithm: 'fnv1a32', encoding: 'utf8', offsetUnit: 'bit' },
        dimensions: { hair: dimension(0, ['a', 'b']), skin: dimension(4, ['light', 'tan']), body: dimension(8, ['narrow', 'wide']) },
        avatar: { seedFrom: 'local.avatarSeed', outfit: 'default', prop: null }
      },
      frames: [frame('idle', 0), frame('idle', 1), frame('work', 0), frame('work', 1), frame('work', 2), frame('work', 3), frame('raise', 0), frame('raise', 1), frame('walk', 0), frame('walk', 1), frame('error', 0), frame('done', 0)]
    }
    const mocked = ['./canvas-painter', './sound', './draw-floor', '../../main/scene/scene', '../../main/scene/atlas', '../../main/scene/spec']
    vi.doMock('../../main/scene/scene', () => ({ buildScene: () => scene }))
    vi.doMock('./canvas-painter', () => ({ createSurface: () => ({ ctx: {}, canvas: {} }), paint: vi.fn() }))
    vi.doMock('./sound', async (importOriginal) => {
      const actual = await importOriginal<typeof import('./sound')>()
      return { ...actual, browserSoundHost: () => ({ isHidden: () => false, playNotes: vi.fn() }) }
    })
    vi.doMock('./draw-floor', async (importOriginal) => {
      const actual = await importOriginal<typeof import('./draw-floor')>()
      return { ...actual, drawFloor: vi.fn(() => ({ width: 1, height: 1, data: new Uint8Array(4) })) }
    })
    vi.doMock('../../main/scene/atlas', () => ({ parseAtlas: () => atlas }))
    vi.doMock('../../main/scene/spec', () => ({ parseSceneSpec: () => ({ int: () => 4 }) }))
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url.endsWith('frames.json')
          ? { json: async () => ({}) }
          : url.endsWith('scene-spec.json')
            ? { text: async () => '' }
            : { arrayBuffer: async () => new ArrayBuffer(0) }
      )
    )
    // 快照监听器：收集全部订阅者，推送时逐个通知（与主进程向订阅者推送一致，不依赖注册顺序）
    const listeners: Array<(s: ConnectionSnapshot) => void> = []
    const live: ConnectionSnapshot = {
      ...online,
      status: 'online',
      versionHint: { dsBot: '0.4.3', dsh: '0.2.2-rc.3' },
      counts: { bots: 2, rooms: 1, sections: 1, agents: 0 }
    }
    const api = {
      call: vi.fn(),
      getSnapshot: vi.fn(() => Promise.resolve(live)),
      onSnapshot: vi.fn((listener: (s: ConnectionSnapshot) => void) => {
        listeners.push(listener)
      }),
      retry: vi.fn(() => Promise.resolve()),
      openSettings: vi.fn(() => Promise.resolve()),
      onTeam: vi.fn(() => ({ close: vi.fn() })),
      onNotices: vi.fn(() => ({ close: vi.fn() }))
    }
    Object.assign(window, { dshPixel: api })
    try {
      Object.defineProperty(navigator, 'language', { value: 'zh-CN', configurable: true })
      await import('./main')
      await vi.waitFor(() => expect(document.querySelector('.pixel-shell__bar [data-testid="connection-status"]')?.getAttribute('data-status')).toBe('online'))
      // 在线：完整状态面板不显示（无面板根节点、无「DSH Office 连接状态」标题、无计数），状态灯与版本提示条在外壳顶栏
      expect(document.querySelector('.pixel-status')).toBeNull()
      expect(document.body.textContent).not.toContain('DSH Office 连接状态')
      // 页面标题是小镇全景（pixel-town-map：缩略总览与楼层视图收为两级导航，标题由「整栋楼」改为「小镇全景」）
      expect([...document.querySelectorAll('h1')].map((h) => h.textContent)).toEqual(['小镇全景'])
      expect(document.querySelector('[data-testid="team-counts"]')).toBeNull()
      expect(document.querySelector('[data-testid="connection-status"]')?.getAttribute('role')).toBe('status')
      expect(document.querySelector('[data-testid="version-hint"]')?.textContent).toContain('0.4.3')
      // 顶栏按钮仍可点
      ;(document.querySelector('[data-testid="open-search"]') as HTMLButtonElement | null)?.click()
      await vi.waitFor(() => expect(document.querySelector('[data-testid="search-input"]')).not.toBeNull())
      // 推送非在线：完整面板回到外壳上方，状态钩子随之切换
      expect(listeners.length).toBeGreaterThan(0)
      for (const listener of [...listeners]) listener({ ...live, status: 'reconnecting', versionHint: null })
      await vi.waitFor(() => expect(document.querySelector('.pixel-status [data-testid="connection-status"]')?.getAttribute('data-status')).toBe('reconnecting'))
      expect(document.querySelector('.pixel-status h1')?.textContent).toContain('DSH Office')
    } finally {
      vi.unstubAllGlobals()
      for (const path of mocked) vi.doUnmock(path)
    }
  })
})
