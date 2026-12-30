import { describe, expect, it } from 'vitest'
import { PACKAGED_ORIGIN, allowedLocalOrigins, isTrustedSender, registerLocalPageIpc } from './ipc'
import type { IpcEvent } from './ipc'
import type { UiMode } from './ui-mode'
import { IPC_CHANNELS } from './view-state'
import type { HomeView } from './view-state'

const HOME: HomeView = { available: true, host: null, route: '', routePreference: 'auto', routeProblem: null, routeSelectable: false, speedTest: { phase: 'idle', results: [], fastest: null, fastestTtfb: null, cooldownMs: 0 }, fetchedAt: null, stale: false, step: { kind: 'idle' }, unbinding: false, notice: null }

function mainFrame(url: string): IpcEvent {
  return { senderFrame: { url, parent: null } }
}

describe('allowedLocalOrigins', () => {
  it('打包后只接受 app://local，忽略任何开发服务器地址', () => {
    expect(allowedLocalOrigins(true, 'http://localhost:5173')).toEqual([PACKAGED_ORIGIN])
  })

  it('未打包且带开发服务器地址时额外接受该来源', () => {
    expect(allowedLocalOrigins(false, 'http://localhost:5173/index.html')).toEqual([PACKAGED_ORIGIN, 'http://localhost:5173'])
  })
})

describe('isTrustedSender', () => {
  it('仅接受允许来源的主 frame，拒绝远程来源、子 frame 与空 frame', () => {
    expect(isTrustedSender(mainFrame('app://local/index.html?view=settings'), [PACKAGED_ORIGIN])).toBe(true)
    expect(isTrustedSender(mainFrame('https://dsh.example.test/'), [PACKAGED_ORIGIN])).toBe(false)
    expect(isTrustedSender({ senderFrame: { url: 'app://local/index.html', parent: {} } }, [PACKAGED_ORIGIN])).toBe(false)
    expect(isTrustedSender({ senderFrame: null }, [PACKAGED_ORIGIN])).toBe(false)
  })
})

describe('registerLocalPageIpc', () => {
  function setup() {
    const handlers = new Map<string, (event: IpcEvent, ...args: unknown[]) => unknown>()
    let currentMode: UiMode = 'pixel'
    const calls = {
      retries: 0,
      openSettings: 0,
      completeSetup: [] as string[],
      saveSettings: [] as string[],
      setUiMode: [] as UiMode[],
      diagSaved: [] as string[],
      diagCleared: 0,
      homeBound: [] as string[],
      homeCancelled: 0,
      homeUnbound: 0,
      homeRoutes: [] as string[],
      homeRetries: 0,
      homeSpeedTests: [] as string[]
    }
    registerLocalPageIpc(
      { handle: (channel, listener) => handlers.set(channel, listener) },
      {
        allowedOrigins: [PACKAGED_ORIGIN],
        getState: () => ({ view: 'connecting' }),
        retry: () => {
          calls.retries++
        },
        openSettings: () => {
          calls.openSettings++
        },
        completeSetup: (raw) => {
          calls.completeSetup.push(raw)
          return { ok: true }
        },
        getSettingsURL: () => 'https://dsh.example.test/',
        saveSettings: (raw) => {
          calls.saveSettings.push(raw)
          return { ok: true }
        },
        getUiMode: () => currentMode,
        setUiMode: (mode) => {
          currentMode = mode
          calls.setUiMode.push(mode)
          return { ok: true }
        },
        getDiagEndpoint: () => '',
        saveDiagEndpoint: (raw) => {
          calls.diagSaved.push(raw)
          return { ok: true }
        },
        clearDiagEndpoint: () => calls.diagCleared++,
        getHome: () => HOME,
        bindHome: async (raw) => {
          calls.homeBound.push(raw)
          return { ok: true }
        },
        cancelBindHome: () => calls.homeCancelled++,
        unbindHome: async () => void calls.homeUnbound++,
        setHomeRoute: (preference) => {
          calls.homeRoutes.push(preference)
          return { ok: true }
        },
        retryHome: async () => void calls.homeRetries++,
        startHomeSpeedTest: () => calls.homeSpeedTests.push('start') === 1,
        cancelHomeSpeedTest: () => void calls.homeSpeedTests.push('cancel')
      }
    )
    return { handlers, calls }
  }

  const local = mainFrame('app://local/index.html?view=settings')

  it('本地设置窗口可读写设置与诊断端点', () => {
    const { handlers, calls } = setup()
    expect(handlers.get(IPC_CHANNELS.getSettingsURL)?.(local)).toBe('https://dsh.example.test/')
    expect(handlers.get(IPC_CHANNELS.saveSettings)?.(local, 'https://b.example.test/')).toEqual({ ok: true })
    expect(handlers.get(IPC_CHANNELS.diagGetEndpoint)?.(local)).toBe('')
    handlers.get(IPC_CHANNELS.diagSaveEndpoint)?.(local, 'https://gamepc.example.ts.net:18790')
    handlers.get(IPC_CHANNELS.diagClearEndpoint)?.(local)
    expect(calls).toEqual({
      retries: 0,
      openSettings: 0,
      completeSetup: [],
      saveSettings: ['https://b.example.test/'],
      setUiMode: [],
      diagSaved: ['https://gamepc.example.ts.net:18790'],
      diagCleared: 1,
      homeBound: [],
      homeCancelled: 0,
      homeUnbound: 0,
      homeRoutes: [],
      homeRetries: 0,
      homeSpeedTests: []
    })
  })

  it('经典本地页可调用 getState/retry/openSettings/completeSetup', () => {
    const { handlers, calls } = setup()
    const main = mainFrame('app://local/index.html')
    expect(handlers.get(IPC_CHANNELS.getState)?.(main)).toEqual({ view: 'connecting' })
    handlers.get(IPC_CHANNELS.retry)?.(main)
    handlers.get(IPC_CHANNELS.openSettings)?.(main)
    expect(handlers.get(IPC_CHANNELS.completeSetup)?.(main, 'https://dsh.example.test/?token=x')).toEqual({ ok: true })
    expect(calls.retries).toBe(1)
    expect(calls.openSettings).toBe(1)
    expect(calls.completeSetup).toEqual(['https://dsh.example.test/?token=x'])
  })

  it('getUiMode/setUiMode 仅接受本地来源与 pixel/classic 白名单值', () => {
    const { handlers, calls } = setup()
    const remote = mainFrame('https://dsh.example.test/')
    expect(handlers.get(IPC_CHANNELS.getUiMode)?.(local)).toBe('pixel')
    expect(handlers.get(IPC_CHANNELS.setUiMode)?.(local, 'classic')).toEqual({ ok: true })
    expect(handlers.get(IPC_CHANNELS.getUiMode)?.(local)).toBe('classic')
    expect(calls.setUiMode).toEqual(['classic'])
    expect(() => handlers.get(IPC_CHANNELS.setUiMode)?.(local, 'invalid')).toThrow()
    expect(() => handlers.get(IPC_CHANNELS.setUiMode)?.(local)).toThrow()
    expect(() => handlers.get(IPC_CHANNELS.setUiMode)?.(local, 'pixel', 'extra')).toThrow()
    expect(() => handlers.get(IPC_CHANNELS.setUiMode)?.(remote, 'pixel')).toThrow()
    expect(() => handlers.get(IPC_CHANNELS.getUiMode)?.(remote)).toThrow()
  })

  it('非本地来源与子 frame 的请求全部被拒绝', () => {
    const { handlers, calls } = setup()
    const remote = mainFrame('https://dsh.example.test/')
    const subframe: IpcEvent = { senderFrame: { url: 'app://local/index.html', parent: {} } }
    expect(() => handlers.get(IPC_CHANNELS.getSettingsURL)?.(remote)).toThrow()
    expect(() => handlers.get(IPC_CHANNELS.saveSettings)?.(subframe, 'https://b.example.test/')).toThrow()
    expect(() => handlers.get(IPC_CHANNELS.diagSaveEndpoint)?.(remote, 'https://x/')).toThrow()
    expect(calls.saveSettings).toHaveLength(0)
    expect(calls.diagSaved).toHaveLength(0)
  })

  it('家里电脑的通道只接受本地来源，绑定码按单个字符串校验', async () => {
    const { handlers, calls } = setup()
    expect(handlers.get(IPC_CHANNELS.homeGet)?.(local)).toEqual(HOME)
    expect(await handlers.get(IPC_CHANNELS.homeBind)?.(local, 'dsh1;x')).toEqual({ ok: true })
    handlers.get(IPC_CHANNELS.homeCancelBind)?.(local)
    await handlers.get(IPC_CHANNELS.homeUnbind)?.(local)
    expect(calls).toMatchObject({ homeBound: ['dsh1;x'], homeCancelled: 1, homeUnbound: 1 })
    const remote = mainFrame('https://dsh.example.test/')
    for (const channel of [IPC_CHANNELS.homeGet, IPC_CHANNELS.homeCancelBind, IPC_CHANNELS.homeUnbind]) {
      expect(() => handlers.get(channel)?.(remote)).toThrow()
      expect(() => handlers.get(channel)?.(local, '多余')).toThrow()
    }
    expect(() => handlers.get(IPC_CHANNELS.homeBind)?.(remote, 'dsh1;x')).toThrow()
    expect(() => handlers.get(IPC_CHANNELS.homeBind)?.(local, 1)).toThrow()
    expect(calls).toMatchObject({ homeCancelled: 1, homeUnbound: 1 })
  })

  it('路线偏好只接受四个值，立即重连不接受参数，都只认本地来源', async () => {
    const { handlers, calls } = setup()
    const set = handlers.get(IPC_CHANNELS.homeSetRoute)!
    for (const preference of ['auto', 'lan', 'relay', 'tailscale']) expect(set(local, preference)).toEqual({ ok: true })
    await handlers.get(IPC_CHANNELS.homeRetry)!(local)
    const remote = mainFrame('https://dsh.example.test/')
    for (const args of [[], ['LAN'], [''], [null], [['lan']], [{ kind: 'lan' }], ['lan', 'relay']]) expect(() => set(local, ...args), JSON.stringify(args)).toThrow()
    expect(() => set(remote, 'lan')).toThrow()
    expect(() => handlers.get(IPC_CHANNELS.homeRetry)!(remote)).toThrow()
    expect(() => handlers.get(IPC_CHANNELS.homeRetry)!(local, '多余')).toThrow()
    expect([calls.homeRoutes, calls.homeRetries]).toEqual([['auto', 'lan', 'relay', 'tailscale'], 1])
  })

  // [req:desktop-home-access#route-visible]（classic-speed-test）
  it('classic home speed test ipc starts and cancels without addresses', () => {
    const { handlers, calls } = setup()
    const [start, cancel] = [handlers.get(IPC_CHANNELS.homeSpeedTestStart)!, handlers.get(IPC_CHANNELS.homeSpeedTestCancel)!]
    // 只回答有没有开始，结果另经 HomeView 给出
    expect([start(local), start(local), cancel(local)]).toEqual([true, false, undefined])
    expect(calls.homeSpeedTests).toEqual(['start', 'start', 'cancel'])
    const remote = mainFrame('https://dsh.example.test/')
    for (const handler of [start, cancel]) {
      expect(() => handler(remote)).toThrow()
      expect(() => handler(local, 'lan')).toThrow()
    }
    expect(calls.homeSpeedTests).toHaveLength(3)
  })

  it('地址通道只接受单个字符串，参数缺失、多余、类型不符或超长即拒绝', () => {
    const { handlers, calls } = setup()
    const save = handlers.get(IPC_CHANNELS.saveSettings)
    expect(() => save?.(local)).toThrow()
    expect(() => save?.(local, 'a', 'b')).toThrow()
    expect(() => save?.(local, 42)).toThrow()
    expect(() => save?.(local, null)).toThrow()
    expect(() => save?.(local, 'x'.repeat(8193))).toThrow()
    expect(calls.saveSettings).toHaveLength(0)
  })
})
