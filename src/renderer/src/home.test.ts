// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { HomeView, SaveResult } from '../../main/view-state'
import { addressText, startHomeBlock } from './home'

const base: HomeView = { available: true, host: null, route: '', fetchedAt: null, stale: false, step: { kind: 'idle' }, unbinding: false, notice: null }
let push: (view: HomeView) => void
let root: HTMLElement
let bindResult: SaveResult
const bindHome = vi.fn(async (_raw: string) => bindResult)
const cancelBindHome = vi.fn(async () => {})
const unbindHome = vi.fn(async () => {})
const seen: (string | null)[] = []

async function show(view: Partial<HomeView> = {}): Promise<void> {
  Object.assign(window, { dsh: { getHome: async () => ({ ...base, ...view }), onHome: (l: typeof push) => (push = l), bindHome, cancelBindHome, unbindHome } })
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
  bindResult = { ok: true }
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

  it('地址获取时间', () => {
    expect(addressText({ fetchedAt: null, stale: false })).toContain('还没有取得')
    expect(addressText({ fetchedAt: 1, stale: true })).toContain('旧地址')
    expect(addressText({ fetchedAt: 1, stale: false })).not.toContain('旧地址')
  })
})
