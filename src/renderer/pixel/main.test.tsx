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

  it('没有挂载点时不渲染', async () => {
    Object.assign(window, { dshPixel: { onSnapshot: vi.fn(), getSnapshot: vi.fn(), onTeam: vi.fn(() => ({ close: vi.fn() })), onNotices: vi.fn(() => ({ close: vi.fn() })) } })
    const module = await import('./main')
    expect(typeof module.App).toBe('function')
    expect(document.body.innerHTML).toBe('')
  })
})
