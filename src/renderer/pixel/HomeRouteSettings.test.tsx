// @vitest-environment happy-dom
import { render } from 'preact'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SpeedTestState } from '../../main/home/types'
import type { PixelHomeRoute } from '../../main/pixel-channels'
import { SETTINGS_STRINGS } from './i18n'
import { SettingsPrefsTab } from './SettingsPrefsTab'

// 设置面板「连接路线」区（home-route-manual-selection）：读写主进程里唯一的路线偏好。
const READY: PixelHomeRoute = { route: '公网中转', preference: 'auto', routeProblem: null, routeSelectable: true }
const flush = (ms = 20): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

let host: HTMLDivElement
let state: PixelHomeRoute
let saves: boolean
const getHomeRoute = vi.fn(async () => ({ ...state }))
const setHomeRoute = vi.fn(async (preference: PixelHomeRoute['preference']) => {
  if (saves) state = { ...state, preference }
  return saves
})
const retryHome = vi.fn(async () => {})
const call = vi.fn(async () => ({ ok: true as const, value: {} }))

async function mount(view: Partial<PixelHomeRoute> = {}, lang: 'zh' | 'en' = 'zh'): Promise<void> {
  state = { ...READY, ...view }
  const first = host.childElementCount === 0
  const before = getHomeRoute.mock.calls.length
  render(<SettingsPrefsTab lang={lang} team={null} readOnly call={call} />, host)
  // 机器忙时首次读取会晚于固定的等待时间
  if (first && window.dshPixel?.getHomeRoute) await vi.waitFor(() => expect(getHomeRoute.mock.calls.length).toBeGreaterThan(before))
  await flush()
}
const byId = <T extends HTMLElement>(id: string): T | null => host.querySelector<T>(`[data-testid="${id}"]`)
const select = (): HTMLSelectElement => byId<HTMLSelectElement>('home-route-select')!
const pick = async (value: string): Promise<void> => {
  select().value = value
  select().dispatchEvent(new Event('change', { bubbles: true }))
  await flush()
}

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  saves = true
  vi.clearAllMocks()
  Object.assign(window, { dshPixel: { getHomeRoute, setHomeRoute, retryHome } })
})
afterEach(() => {
  render(null, host)
  host.remove()
  vi.useRealTimers()
})

// [req:desktop-home-access#route-visible]（pixel-route-selector、desktop-unbound）
describe('连接路线', () => {
  it('显示当前路线与四个选项；选择只保存，不重连，也不调用端点；只读宿主下仍可用', async () => {
    const t = SETTINGS_STRINGS.zh
    await mount()
    expect(byId('settings-home-route-section')!.querySelector('h3')!.textContent).toBe('连接路线')
    expect([...select().options].map((o) => [o.value, o.textContent])).toEqual(Object.entries(t.homeRouteOptions))
    expect(byId('home-route-current')!.textContent).toBe('当前路线: 公网中转')
    expect([select().disabled, select().value, byId('home-route-auto'), byId('home-route-problem')]).toEqual([false, 'auto', null, null])
    const before = call.mock.calls.length
    await pick('lan')
    expect(setHomeRoute.mock.calls).toEqual([['lan']])
    expect([select().value, retryHome.mock.calls.length, call.mock.calls.length]).toEqual(['lan', 0, before])
    byId('home-route-retry')!.click()
    await flush()
    expect(retryHome).toHaveBeenCalledOnce()
    byId('home-route-auto')!.click()
    await flush()
    expect(setHomeRoute.mock.calls).toEqual([['lan'], ['auto']])
    expect([select().value, byId('home-route-auto')]).toEqual(['auto', null])
  })

  it('按路线说明失败原因；英文界面不出现中文', async () => {
    const failed: Partial<PixelHomeRoute> = { route: '连不上家里', preference: 'relay', routeProblem: '公网中转：证书不受信任，不是你家的电脑' }
    await mount(failed)
    expect(byId('home-route-problem')!.textContent).toBe(failed.routeProblem)
    await mount(failed, 'en')
    expect(byId('home-route-problem')!.textContent).toBe('relay: certificate not trusted, not your home computer')
    expect(byId('settings-home-route-section')!.textContent).not.toMatch(/[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/)
  })

  it('没有存下时说明，仍显示原来的偏好', async () => {
    await mount()
    saves = false
    await pick('tailscale')
    expect([select().value, byId('home-route-not-saved')!.textContent]).toEqual(['auto', SETTINGS_STRINGS.zh.homeRouteNotSaved])
    saves = true
    await pick('tailscale')
    expect([select().value, byId('home-route-not-saved')]).toEqual(['tailscale', null])
  })

  it('未绑定或没有登记时禁用并提示，没有重连与切回按钮', async () => {
    for (const view of [{ route: '', routeSelectable: false }, { routeSelectable: false, preference: 'lan' as const }]) {
      await mount(view)
      expect(select().disabled).toBe(true)
      expect(byId('home-route-hint')!.textContent).toBe('先绑定并登记设备证书后才能选择连接路线')
      expect([byId('home-route-retry'), byId('home-route-auto')]).toEqual([null, null])
      render(null, host)
    }
    Object.assign(window, { dshPixel: {} })
    await mount()
    expect(select().disabled, '接口不可用时同样禁用').toBe(true)
  })

  it('页签开着时跟着主进程的状态变化，关掉后不再读取', async () => {
    vi.useFakeTimers()
    state = { ...READY }
    render(<SettingsPrefsTab lang="zh" team={null} readOnly={false} call={call} />, host)
    await vi.advanceTimersByTimeAsync(50)
    expect(byId('home-route-current')!.textContent).toContain('公网中转')
    state = { ...READY, route: '局域网' }
    await vi.advanceTimersByTimeAsync(2_100)
    expect(byId('home-route-current')!.textContent).toContain('局域网')
    render(null, host)
    const reads = getHomeRoute.mock.calls.length
    await vi.advanceTimersByTimeAsync(10_000)
    expect(getHomeRoute.mock.calls.length).toBe(reads)
  })

  it('保存之前发出的读取晚到时，不盖掉新的选择', async () => {
    await mount()
    let late = (_: PixelHomeRoute): void => {}
    getHomeRoute.mockImplementationOnce(() => new Promise((resolve) => (late = resolve)))
    byId('home-route-retry')!.click()
    await flush()
    await pick('lan')
    late({ ...READY, preference: 'auto' })
    await flush()
    expect(select().value).toBe('lan')
  })
})

// [req:desktop-home-access#route-visible]（pixel-speed-test、desktop-speed-test-unbound）
describe('连接路线测速', () => {
  const IDLE: SpeedTestState = { phase: 'idle', results: [], fastest: null, fastestTtfb: null, cooldownMs: 0 }
  const DONE: SpeedTestState = {
    phase: 'done',
    results: [
      { route: 'relay', ok: true, connectMs: 40, ttfbMs: 21, requests: 12, bytesPerResponse: 900, bytesPerSec: 45_000 },
      { route: 'lan', ok: true, connectMs: 3, ttfbMs: 2, requests: 12, bytesPerResponse: 900, bytesPerSec: 30_500 },
      { route: 'tailscale', ok: false, reason: 'timeout' }
    ],
    fastest: 'relay',
    fastestTtfb: 'lan',
    cooldownMs: 29_200
  }
  let speed: SpeedTestState
  const homeSpeedTest = vi.fn(async (action: string) => {
    if (action === 'start') speed = { ...IDLE, phase: 'running' }
    if (action === 'cancel') speed = { ...IDLE, phase: 'cancelled', cooldownMs: 30_000 }
    return speed
  })
  const start = (): HTMLButtonElement | null => byId<HTMLButtonElement>('home-speed-test-start')
  const status = (): string => byId('home-speed-test-status')!.textContent!
  const rows = (): (string | null)[] => [...byId('home-speed-test-results')!.children].map((li) => li.textContent)
  beforeEach(() => {
    speed = IDLE
    Object.assign(window, { dshPixel: { getHomeRoute, setHomeRoute, retryHome, homeSpeedTest } })
  })

  it('pixel settings home speed test starts, cancels and renders ranked results', async () => {
    const t = SETTINGS_STRINGS.zh
    vi.useFakeTimers()
    state = { ...READY }
    render(<SettingsPrefsTab lang="zh" team={null} readOnly call={call} />, host)
    await vi.advanceTimersByTimeAsync(50)
    const before = call.mock.calls.length
    expect([start()!.textContent, start()!.disabled, status(), byId('home-speed-test-hint')!.textContent]).toEqual([t.homeSpeedTestStart, false, '', t.homeSpeedTestHint])

    start()!.click()
    await vi.advanceTimersByTimeAsync(50)
    expect([start(), status(), byId('home-speed-test-cancel')!.textContent]).toEqual([null, t.homeSpeedTestRunning, t.homeSpeedTestCancel])
    byId('home-speed-test-cancel')!.click()
    await vi.advanceTimersByTimeAsync(50)
    expect([start()!.disabled, status(), byId('home-speed-test-results')]).toEqual([true, t.homeSpeedTestCancelled, null])
    expect(byId('home-speed-test-cooldown')!.textContent).toBe('30 秒后可以再次测速')

    // 结果与剩余冷却跟着同一个 2 秒定时读取更新，顺序照主进程给的
    speed = DONE
    await vi.advanceTimersByTimeAsync(2_000)
    expect(rows()).toEqual([
      '公网中转：建连 40 毫秒，首字节 21 毫秒，速度 45.0 KB/s · 平均速度第一',
      '局域网：建连 3 毫秒，首字节 2 毫秒，速度 30.5 KB/s · 首字节最快',
      'Tailscale：连接超时'
    ])
    expect([start()!.disabled, byId('home-speed-test-cooldown')!.textContent]).toEqual([true, '30 秒后可以再次测速'])
    speed = { ...DONE, cooldownMs: 0 }
    await vi.advanceTimersByTimeAsync(2_000)
    expect([start()!.disabled, byId('home-speed-test-cooldown'), rows().length]).toEqual([false, null, 3])
    expect(vi.getTimerCount(), '只有一个定时读取').toBe(1)
    expect(homeSpeedTest.mock.calls.filter(([a]) => a !== 'status')).toEqual([['start'], ['cancel']])
    // 没有动过路线，也没有调用端点
    expect([setHomeRoute.mock.calls.length, retryHome.mock.calls.length, call.mock.calls.length]).toEqual([0, 0, before])
  })

  it('英文界面不出现中文；两种语言的文案都有', async () => {
    const chinese = /[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/
    const keys = Object.keys(SETTINGS_STRINGS.zh).filter((k) => k.startsWith('homeSpeedTest')) as (keyof typeof SETTINGS_STRINGS.zh)[]
    expect(keys).toHaveLength(10)
    // [req:home-route-selection#route-speed-test] 说明自动模式的优先顺序，不让人以为它按测速结果选
    expect([SETTINGS_STRINGS.zh.homeSpeedTestHint, SETTINGS_STRINGS.en.homeSpeedTestHint]).toEqual([
      '测速只做参考，不会改变当前路线或已保存的偏好；家里就是这台电脑时，自动模式优先走局域网，不按测速速度排序',
      'For reference only. This does not change the current route or your saved preference. Auto prefers LAN whenever this computer can reach home directly, regardless of speed-test rankings'
    ])
    for (const key of keys) expect([key, chinese.test(String(SETTINGS_STRINGS.zh[key])), chinese.test(String(SETTINGS_STRINGS.en[key]))]).toEqual([key, true, false])
    for (const view of [IDLE, { ...IDLE, phase: 'running' as const }, { ...IDLE, phase: 'cancelled' as const, cooldownMs: 5 }, DONE]) {
      speed = view
      await mount({}, 'en')
      expect(byId('home-speed-test')!.textContent).not.toMatch(chinese)
      if (view === DONE) {
        expect(rows()).toEqual([
          'Relay: connect 40 ms, first byte 21 ms, speed 45.0 KB/s · Fastest on average',
          'LAN: connect 3 ms, first byte 2 ms, speed 30.5 KB/s · Quickest first byte',
          'Tailscale: timed out'
        ])
      }
      render(null, host)
    }
    await mount({ routeSelectable: false }, 'en')
    expect(status()).toBe(SETTINGS_STRINGS.en.homeSpeedTestDisabled)
  })

  it('未绑定、没有登记或接口不可用时不能测', async () => {
    await mount({ route: '', routeSelectable: false })
    expect([start()!.disabled, status()]).toEqual([true, '先绑定并登记设备证书后才能测速'])
    start()!.click()
    await flush()
    expect(homeSpeedTest.mock.calls.every(([a]) => a === 'status')).toBe(true)
    render(null, host)
    Object.assign(window, { dshPixel: { getHomeRoute, setHomeRoute, retryHome } })
    await mount()
    expect(start()!.disabled).toBe(true)
  })

  it('操作之前发出的读取晚到时，不盖掉新的状态', async () => {
    await mount()
    let late = (_: SpeedTestState): void => {}
    homeSpeedTest.mockImplementationOnce(() => new Promise((resolve) => (late = resolve)))
    byId('home-route-retry')!.click()
    await flush()
    start()!.click()
    await flush()
    late(IDLE)
    await flush()
    expect(status()).toBe(SETTINGS_STRINGS.zh.homeSpeedTestRunning)
  })
})
