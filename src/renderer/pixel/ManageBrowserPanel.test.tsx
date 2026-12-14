// @vitest-environment happy-dom
import { render } from 'preact'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PixelCallResult } from '../../main/pixel-channels'
import type { PixelTeamPayload } from './env'
import { ManageBrowserPanel } from './ManageBrowserPanel'

const flush = (ms = 25): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

let host: HTMLDivElement | null = null
function mount(el: preact.VNode): HTMLDivElement {
  host = document.createElement('div')
  document.body.appendChild(host)
  render(el, host)
  return host
}
afterEach(() => {
  if (host) {
    render(null, host)
    host.remove()
    host = null
  }
})

const byId = (root: HTMLElement, id: string): HTMLElement => {
  const el = root.querySelector(`[data-testid="${id}"]`)
  if (!el) throw new Error(`missing testid ${id}`)
  return el as HTMLElement
}

const FRAME_SENTINEL = {
  mime: 'image/jpeg',
  data: 'U0VOVElORUxfRlJBTUVfQkFTRTY0',
  url: 'https://sentinel-browser.example.test/secret-page',
  title: 'SENTINEL_PAGE_TITLE'
}

describe('ManageBrowserPanel', () => {
  it('state.browser=false 时提示未启用且绝不轮询 browser-frame', async () => {
    const call = vi.fn(async (): Promise<PixelCallResult> => ({ ok: true, value: FRAME_SENTINEL }))
    const team: PixelTeamPayload = { bots: [{ id: 'b1', name: 'Alice' }], browser: false, browserHolds: {} }
    const root = mount(
      <ManageBrowserPanel lang="zh" team={team} online={true} readOnly={false} pollIntervalMs={30} onClose={() => {}} call={call} />
    )
    await flush(60)
    expect(byId(root, 'browser-disabled-hint')).toBeTruthy()
    expect(call).not.toHaveBeenCalledWith('browser-frame', expect.anything())
  })

  it('在线且启用时单飞轮询渲染内存帧；离线或卸载清空帧；面板交还不带 outcome；日志不含帧/URL/标题', async () => {
    const logs: string[] = []
    const call = vi.fn(async (endpoint: string): Promise<PixelCallResult> => {
      if (endpoint === 'browser-frame') return { ok: true, value: FRAME_SENTINEL }
      return { ok: true, value: { ok: true } }
    })
    const team: PixelTeamPayload = {
      bots: [{ id: 'b1', name: 'Alice' }],
      browser: true,
      browserHolds: { b1: { by: 'user', reason: 'takeover' } }
    }
    const root = mount(
      <ManageBrowserPanel lang="zh" team={team} online={true} readOnly={false} pollIntervalMs={50} onClose={() => {}} call={call} onLogSummary={(s) => logs.push(s)} />
    )
    await flush(40)
    expect(byId(root, 'browser-hold-state').getAttribute('data-hold')).toBe('user-taken')
    expect(byId(root, 'browser-frame-img').getAttribute('src')).toContain(FRAME_SENTINEL.data)

    // 面板交还不带 outcome/callId
    byId(root, 'browser-give-back-btn').click()
    await flush()
    expect(call).toHaveBeenCalledWith('browser-give-back', { botId: 'b1' })

    // 离线立即清空帧
    render(
      <ManageBrowserPanel lang="zh" team={team} online={false} readOnly={false} pollIntervalMs={50} onClose={() => {}} call={call} onLogSummary={(s) => logs.push(s)} />,
      root
    )
    await flush()
    expect(root.querySelector('[data-testid="browser-frame-img"]')).toBeNull()

    // 日志摘要绝不含图像、URL、标题
    const joined = logs.join('\n')
    expect(joined).not.toContain(FRAME_SENTINEL.data)
    expect(joined).not.toContain(FRAME_SENTINEL.url)
    expect(joined).not.toContain(FRAME_SENTINEL.title)
  })

  it('English 模式无中文且错误码 bot/browser-off 正确映射', async () => {
    const call = vi.fn(async (): Promise<PixelCallResult> => ({ ok: false, reason: 'refused', error: 'refused', code: 'bot/browser-off' }))
    const team: PixelTeamPayload = { bots: [{ id: 'b1', name: 'Alice' }], browser: true, browserHolds: {} }
    const root = mount(
      <ManageBrowserPanel lang="en" team={team} online={true} readOnly={false} pollIntervalMs={100} onClose={() => {}} call={call} />
    )
    await flush(40)
    expect(byId(root, 'manage-browser-panel').textContent).not.toMatch(/[\u4e00-\u9fff]/)
    expect(byId(root, 'browser-frame-hint').textContent).toContain('disabled')
  })
})
