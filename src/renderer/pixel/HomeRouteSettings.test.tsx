// @vitest-environment happy-dom
import { render } from 'preact'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
  render(<SettingsPrefsTab lang={lang} team={null} readOnly call={call} />, host)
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
