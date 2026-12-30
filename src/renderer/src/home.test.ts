// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { HomeView, SaveResult } from '../../main/view-state'
import { addressText, startHomeBlock } from './home'

const base: HomeView = { available: true, host: null, route: '', routePreference: 'auto', routeProblem: null, routeSelectable: false, speedTest: { phase: 'idle', results: [], fastest: null, fastestTtfb: null, cooldownMs: 0 }, fetchedAt: null, stale: false, step: { kind: 'idle' }, unbinding: false, notice: null }
let push: (view: HomeView) => void
let root: HTMLElement
let bindResult: SaveResult
const bindHome = vi.fn(async (_raw: string) => bindResult)
const cancelBindHome = vi.fn(async () => {})
const unbindHome = vi.fn(async () => {})
let routeResult: SaveResult
const setHomeRoute = vi.fn(async (_preference: string) => routeResult)
const retryHome = vi.fn(async () => {})
const seen: (string | null)[] = []

async function show(view: Partial<HomeView> = {}): Promise<void> {
  Object.assign(window, { dsh: { getHome: async () => ({ ...base, ...view }), onHome: (l: typeof push) => (push = l), bindHome, cancelBindHome, unbindHome, setHomeRoute, retryHome } })
  await startHomeBlock(root, (v) => seen.push(v.host))
}
const $ = <T extends HTMLElement>(selector: string): T | null => root.querySelector<T>(selector)
const type = (value: string): void => {
  const input = $<HTMLInputElement>('.home-code')!
  input.value = value
  input.dispatchEvent(new Event('input'))
}
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

beforeEach(() => {
  document.body.innerHTML = '<div id="root"></div>'
  root = document.getElementById('root')!
  bindResult = routeResult = { ok: true }
  vi.clearAllMocks()
  seen.length = 0
})

describe('「家里电脑」区块（desktop-home-access）', () => {
  it('绑定码不显示，提交后立即从页面清除，并说明登录到期会自动重新登录', async () => {
    await show()
    const input = $<HTMLInputElement>('.home-code')!
    expect([input.type, $<HTMLButtonElement>('#home-bind')!.disabled]).toEqual(['password', true])
    expect(root.textContent).toContain('不再单独确认')
    expect(root.textContent).toContain('onboard --label 名称 --text')
    type('dsh1;enroll=秘密')
    $('#home-bind')!.click()
    await tick()
    expect(bindHome).toHaveBeenCalledWith('dsh1;enroll=秘密')
    expect(input.value).toBe('')
    expect(root.innerHTML).not.toContain('秘密')
  })

  it('等待时显示指纹并可取消，失败时说明原因', async () => {
    await show()
    push({ ...base, step: { kind: 'waiting', fingerprint: null } })
    expect(root.textContent).toContain('正在连接家里电脑')
    push({ ...base, step: { kind: 'waiting', fingerprint: 'ABCD 1234' } })
    expect($('#home-fingerprint')!.textContent).toBe('ABCD 1234')
    $('#home-cancel')!.click()
    expect(cancelBindHome).toHaveBeenCalledOnce()
    push({ ...base, step: { kind: 'failed', message: '家里电脑没有同意' } })
    expect($('.error')!.textContent).toBe('家里电脑没有同意')
    bindResult = { ok: false, error: '这不是绑定码' }
    push(base)
    type('x')
    $('#home-bind')!.click()
    await tick()
    expect($('.error')!.textContent).toBe('这不是绑定码')
  })

  it('remote binding shows pairing code and clears it', async () => {
    const pairing = { code: '004271', host: 'home.test', label: '书房的电脑' }
    const waiting: HomeView = { ...base, host: 'home.test', step: { kind: 'waiting', fingerprint: 'ABCD 1234', pairing } }
    const gone = (): void => {
      expect($('#home-pairing')).toBeNull()
      expect(root.innerHTML).not.toMatch(/004 ?271/)
    }
    await show({ host: 'home.test' })
    gone()

    push(waiting)
    expect($('#home-pairing')!.textContent).toBe('004 271')
    expect($('#home-fingerprint')!.textContent).toBe('ABCD 1234')
    for (const part of ['登记目标：home.test', '书房的电脑', '不要发群', '再按 y', '系统 Tailscale']) expect(root.textContent).toContain(part)
    $('#home-cancel')!.click()
    expect(cancelBindHome).toHaveBeenCalledOnce()

    // 家里已作答，正在保存
    push({ ...waiting, step: { kind: 'waiting', fingerprint: null } })
    gone()
    // 失败：说明原因，原有绑定仍显示
    push(waiting)
    push({ ...base, host: 'home.test', step: { kind: 'failed', message: '没有确认成功' } })
    gone()
    expect($('.error')!.textContent).toBe('没有确认成功')
    expect(root.textContent).toContain('已绑定：home.test')
    // 成功或取消
    push(waiting)
    push({ ...base, host: 'home.test' })
    gone()
    expect($('.error')).toBeNull()
  })

  it('绑定表单说明不在家时怎么登记', async () => {
    await show()
    expect(root.textContent).toContain('系统 Tailscale 已连接')
    expect(root.textContent).toContain('--remote')
  })

  it('已绑定时显示主机、路线与地址时间；解除要再次确认', async () => {
    await show({ host: 'home.test', route: '公网中转', fetchedAt: 1_800_000_000_000 })
    expect(root.textContent).toContain('已绑定：home.test')
    expect($('#home-route')!.textContent).toBe('当前路线：公网中转')
    $('#home-unbind')!.click()
    expect(root.textContent).toContain('家里电脑上还要吊销这台电脑')
    $('#home-unbind-no')!.click()
    expect(unbindHome).not.toHaveBeenCalled()
    $('#home-unbind')!.click()
    $('#home-unbind-yes')!.click()
    expect(unbindHome).toHaveBeenCalledOnce()
    push({ ...base, host: 'home.test', unbinding: true })
    expect($<HTMLButtonElement>('#home-unbind')!.disabled).toBe(true)
    push({ ...base, notice: '已解除绑定。' })
    expect(root.textContent).toContain('已解除绑定。')
    expect(seen).toEqual(['home.test', 'home.test', null])
  })

  it('重新绑定可以返回；没有内置根证书时说明不能绑定', async () => {
    await show({ host: 'home.test' })
    $('#home-rebind')!.click()
    expect($('.home-code')).not.toBeNull()
    $('#home-back')!.click()
    expect($('.home-code')).toBeNull()
    push({ ...base, available: false })
    expect(root.textContent).toContain('没有内置家里的根证书')
  })

  // [req:desktop-home-access#route-visible]（classic-route-selector、desktop-unbound）
  describe('连接路线', () => {
    const ready: HomeView = { ...base, host: 'home.test', route: '公网中转', routeSelectable: true }
    const select = (): HTMLSelectElement => $<HTMLSelectElement>('#home-route-pref')!
    const pick = async (value: string): Promise<void> => {
      select().value = value
      select().dispatchEvent(new Event('change'))
      await tick()
    }

    it('四个选项；选择只保存，不重连；立即重连另有按钮', async () => {
      await show(ready)
      expect([...select().options].map((o) => [o.value, o.textContent])).toEqual([
        ['auto', '自动（推荐）'],
        ['lan', '局域网'],
        ['relay', '公网中转'],
        ['tailscale', 'Tailscale']
      ])
      expect($<HTMLLabelElement>('label[for="home-route-pref"]')!.textContent).toBe('连接路线')
      expect([select().disabled, select().value, $('#home-route-auto'), $('#home-route-problem')]).toEqual([false, 'auto', null, null])
      await pick('relay')
      expect(setHomeRoute.mock.calls).toEqual([['relay']])
      expect(retryHome).not.toHaveBeenCalled()
      expect(select().value, '主进程确认之前仍显示原来的偏好').toBe('auto')
      push({ ...ready, route: '局域网', routePreference: 'relay' })
      expect([select().value, $('#home-route')!.textContent]).toEqual(['relay', '当前路线：局域网'])
      $('#home-retry')!.click()
      expect(retryHome).toHaveBeenCalledOnce()
    })

    it('固定的路线失败时说明原因，可以切回自动', async () => {
      await show({ ...ready, route: '连不上家里', routePreference: 'lan', routeProblem: '局域网：连接超时' })
      expect($('#home-route-problem')!.textContent).toBe('局域网：连接超时')
      expect($('#home-route')!.textContent).toBe('当前路线：连不上家里')
      $('#home-route-auto')!.click()
      await tick()
      expect(setHomeRoute.mock.calls).toEqual([['auto']])
      push(ready)
      expect([$('#home-route-problem'), $('#home-route-auto')]).toEqual([null, null])
    })

    it('没有存下时说明，仍显示原来的偏好', async () => {
      await show(ready)
      routeResult = { ok: false, error: '没有保存' }
      await pick('lan')
      expect([$('.error')!.textContent, select().value]).toEqual(['没有保存', 'auto'])
      setHomeRoute.mockRejectedValueOnce(new Error('ipc'))
      await pick('lan')
      expect($('.error')!.textContent).toContain('没有保存连接路线')
      routeResult = { ok: true }
      await pick('lan')
      expect($('.error')).toBeNull()
    })

    it('未绑定、已绑定但没有登记时禁用并提示，没有重连与切回按钮', async () => {
      await show()
      for (const view of [base, { ...base, host: 'home.test' }]) {
        push(view)
        expect(select().disabled).toBe(true)
        expect($('#home-route-disabled')!.textContent).toBe('先绑定并登记设备证书后才能选择连接路线')
        expect([$('#home-retry'), $('#home-route-auto')]).toEqual([null, null])
      }
      push({ ...ready, unbinding: true })
      expect([select().disabled, $<HTMLButtonElement>('#home-retry')!.disabled]).toEqual([true, true])
    })

    it('显示刷新时不丢焦点', async () => {
      await show(ready)
      select().focus()
      push({ ...ready, route: '局域网' })
      expect(document.activeElement).toBe(select())
    })
  })

  it('地址获取时间', () => {
    expect(addressText({ fetchedAt: null, stale: false })).toContain('还没有取得')
    expect(addressText({ fetchedAt: 1, stale: true })).toContain('旧地址')
    expect(addressText({ fetchedAt: 1, stale: false })).not.toContain('旧地址')
  })
})
