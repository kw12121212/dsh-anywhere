// @vitest-environment happy-dom
import { render } from 'preact'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PixelCallResult } from '../../main/pixel-channels'
import type { PixelTeamPayload } from './env'
import { SettingsPanel } from './SettingsPanel'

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

// 等到条件成立（每 10ms 重试，超时抛错）：依赖异步返回或 effect 注册的断言不能靠固定 sleep——
// coverage 插桩加并发时 sleep 到点往往还没就绪
async function waitUntil(check: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() >= deadline) throw new Error(`waitUntil timed out after ${timeoutMs}ms`)
    await new Promise((r) => setTimeout(r, 10))
  }
}

const SAMPLE_TEAM = {
  bots: [{ id: 'b1', name: 'Alice' }],
  sections: [{ id: 'sec-1', name: 'Core' }],
  capabilities: [
    {
      name: 'mcp-demo',
      kind: 'mcp',
      transport: 'stdio',
      command: 'node',
      env: { API_TOKEN: '[SET]' },
      headers: { Authorization: '[SET]' }
    }
  ],
  capabilityStatuses: { 'mcp-demo': 'ready' },
  im: { platforms: ['feishu'], accounts: [] },
  secrets: [
    { name: 'LOCAL_SEC', kind: 'stored' },
    { name: 'EXT_SEC', kind: 'external', externalStatus: 'ok' }
  ],
  connectors: [{ id: 'github', name: 'GitHub', connected: false }],
  prefs: { theme: 'deepseek', layout: 'bubble', motion: 'normal', enterToSend: true, memoryAutoRecall: true, backgroundAfterSec: 30 }
} as unknown as PixelTeamPayload

describe('SettingsPanel', () => {
  it('API Key 密码框不回显不写日志；编辑已有 MCP 拒绝占位文字与部分提交；0.4.3 仅 Unknown endpoint 回退 provider-save', async () => {
    const logs: string[] = []
    const calls: { endpoint: string; payload: Record<string, unknown> }[] = []
    let modelsSaveMode: 'unknown' | 'other' = 'unknown'

    const call = vi.fn(async (endpoint: string, payload: Record<string, unknown>): Promise<PixelCallResult> => {
      calls.push({ endpoint, payload })
      if (endpoint === 'providers') return { ok: true, value: { providers: [{ id: 'deepseek', name: 'DeepSeek' }], revision: 3 } }
      if (endpoint === 'provider-models-save') {
        if (modelsSaveMode === 'unknown') {
          return { ok: false, reason: 'refused', error: 'Unknown endpoint', code: 'bot/not-found' }
        }
        return { ok: false, reason: 'refused', error: 'Denied', code: 'bot/refused' }
      }
      return { ok: true, value: { ok: true } }
    })

    const root = mount(
      <SettingsPanel lang="zh" team={SAMPLE_TEAM} readOnly={false} initialTab="models" onClose={() => {}} call={call} onLogSummary={(s) => logs.push(s)} />
    )
    await flush()

    // 1) API Key 密码框 type=password，提交后清空且日志不含密钥
    const keyInput = byId(root, 'provider-edit-key-input') as HTMLInputElement
    expect(keyInput.type).toBe('password')
    keyInput.value = 'sk-secret-unit-test-999'
    keyInput.dispatchEvent(new Event('input', { bubbles: true }))
    await flush()
    byId(root, 'provider-set-key-btn').click()
    await flush()
    expect(keyInput.value).toBe('')
    expect(logs.join('\n')).not.toContain('sk-secret-unit-test-999')

    // 2) 0.4.3 Unknown endpoint 回退 provider-save
    byId(root, 'provider-save-models-btn').click()
    await flush()
    expect(calls.some((c) => c.endpoint === 'provider-save')).toBe(true)

    // 非 Unknown endpoint 不回退 provider-save
    const saveCountBefore = calls.filter((c) => c.endpoint === 'provider-save').length
    modelsSaveMode = 'other'
    byId(root, 'provider-save-models-btn').click()
    await flush()
    expect(calls.filter((c) => c.endpoint === 'provider-save').length).toBe(saveCountBefore)

    // 3) 编辑已有 MCP：存在未重填既有键时拒绝部分提交；填占位文字被拒；全量重填才放行
    byId(root, 'capability-edit-mcp-demo').click()
    await flush()
    expect(byId(root, 'mcp-env-headers-warning')).toBeTruthy()
    byId(root, 'cap-save-submit').click()
    await flush()
    expect(calls.filter((c) => c.endpoint === 'capability-save')).toHaveLength(0)

    const envIn = byId(root, 'cap-env-input-API_TOKEN') as HTMLInputElement
    const hdrIn = byId(root, 'cap-header-input-Authorization') as HTMLInputElement
    envIn.value = '[SET]'
    envIn.dispatchEvent(new Event('input', { bubbles: true }))
    hdrIn.value = 'Bearer real'
    hdrIn.dispatchEvent(new Event('input', { bubbles: true }))
    await flush()
    byId(root, 'cap-save-submit').click()
    await flush()
    expect(calls.filter((c) => c.endpoint === 'capability-save')).toHaveLength(0)

    envIn.value = '$DSH_SECRET_API_TOKEN'
    envIn.dispatchEvent(new Event('input', { bubbles: true }))
    await flush()
    byId(root, 'cap-save-submit').click()
    await flush()
    const capSaves = calls.filter((c) => c.endpoint === 'capability-save')
    expect(capSaves).toHaveLength(1)
    expect(capSaves[0].payload['env']).toEqual({ API_TOKEN: '$DSH_SECRET_API_TOKEN' })
    expect(capSaves[0].payload['headers']).toEqual({ Authorization: 'Bearer real' })
    expect(JSON.stringify(capSaves[0].payload)).not.toContain('[SET]')
    expect(calls.some((c) => c.endpoint === 'state')).toBe(false)
  })

  it('集成页 usage 传 IANA 时区名、外部密钥只读不可删、偏好页只读宿主禁写但本机外观/语言可用、更新安装二次确认取消不发请求', async () => {
    const calls: { endpoint: string; payload: Record<string, unknown> }[] = []
    const store = new Map<string, string>()
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) }
    const call = vi.fn(async (endpoint: string, payload: Record<string, unknown>): Promise<PixelCallResult> => {
      calls.push({ endpoint, payload })
      if (endpoint === 'usage') {
        // usage 异步返回有延迟（≥80ms，大于一次 flush 的 25ms）：固定 sleep 后同步查调用记录查不到
        await new Promise((r) => setTimeout(r, 80))
        return {
          ok: true,
          value: {
            owners: ['b1'],
            models: ['deepseek/chat'],
            kinds: ['chat'],
            rows: [
              [1700000000, 0, 0, 0, 100, 50, 10, 40, 2],
              [1700003600, 0, 0, 0, 50, 150, 0, 100, 1]
            ],
            now: 1700003600,
            scanning: true
          }
        }
      }
      if (endpoint === 'schedules') return { ok: true, value: [] }
      if (endpoint === 'update-check') return { ok: true, value: { current: '0.4.7', latest: '0.4.8', available: true } }
      return { ok: true, value: { ok: true } }
    })

    // 1) 集成页：usage 传 timeZone、按 rows 汇总出精确非 0 指标（总 500 / 输入 160 / 命中率 56%）、scanning=true 显示「统计中」、外部密钥无删除按钮
    const root1 = mount(
      <SettingsPanel lang="zh" team={SAMPLE_TEAM} readOnly={false} initialTab="integrations" onClose={() => {}} call={call} />
    )
    await flush()
    // usage 延迟返回：等到统计提示渲染出来再查调用记录与指标（调用记录在发出时就有了，不能当等待条件）
    await waitUntil(() => root1.querySelector('[data-testid="usage-scanning-hint"]') !== null)
    const usageCall = calls.find((c) => c.endpoint === 'usage')
    expect(usageCall).toBeTruthy()
    expect(typeof usageCall!.payload['timeZone']).toBe('string')
    expect((usageCall!.payload['timeZone'] as string).length).toBeGreaterThan(0)
    expect(byId(root1, 'usage-scanning-hint').textContent).toContain('统计中')
    expect(byId(root1, 'usage-metrics-summary').textContent).toContain('500')
    expect(byId(root1, 'usage-metrics-summary').textContent).toContain('160')
    expect(root1.querySelector('[data-testid="secret-delete-EXT_SEC"]')).toBeNull()
    expect(root1.querySelector('[data-testid="secret-delete-LOCAL_SEC"]')).not.toBeNull()
    render(null, root1)
    root1.remove()
    host = null

    // 2) 偏好页（读写）：更新安装确认框取消不发 update-install，确认才发
    const root2 = mount(
      <SettingsPanel lang="zh" team={SAMPLE_TEAM} readOnly={false} initialTab="prefs" onClose={() => {}} call={call} storage={storage} />
    )
    await flush()
    await waitUntil(() => (byId(root2, 'about-version-info').textContent ?? '').includes('0.4.7'))
    expect(byId(root2, 'about-version-info').textContent).toContain('0.4.7')
    byId(root2, 'about-update-install-btn').click()
    await flush()
    byId(root2, 'settings-prefs-confirm-cancel').click()
    await flush()
    expect(calls.filter((c) => c.endpoint === 'update-install')).toHaveLength(0)

    byId(root2, 'about-update-install-btn').click()
    await flush()
    byId(root2, 'settings-prefs-confirm-ok').click()
    await flush()
    expect(calls.filter((c) => c.endpoint === 'update-install')).toHaveLength(1)
    render(null, root2)
    root2.remove()
    host = null

    // 3) 只读宿主：显示只读横幅、禁用写按钮，但本机外观/语言仍可切换
    const root3 = mount(
      <SettingsPanel lang="zh" team={SAMPLE_TEAM} readOnly={true} initialTab="prefs" onClose={() => {}} call={call} storage={storage} />
    )
    await flush()
    expect(byId(root3, 'settings-readonly-banner').textContent).toContain('此 DSH 为只读')
    expect((byId(root3, 'prefs-save-btn') as HTMLButtonElement).disabled).toBe(true)
    const appSel = byId(root3, 'local-appearance-select') as HTMLSelectElement
    expect(appSel.disabled).toBe(false)
    appSel.value = 'dark'
    appSel.dispatchEvent(new Event('change', { bubbles: true }))
    expect(store.get('dsh.pixel.appearance')).toBe('dark')
    expect(calls.some((c) => c.endpoint === 'state')).toBe(false)
  })

  it('偏好页切换本机外观：保存 localStorage 后派发 dsh-pixel-appearance 事件，让 HUD 主题接线立即重算（electron-office-hud-skin）', async () => {
    const store = new Map<string, string>()
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) }
    const events: string[] = []
    const listener = (event: Event): void => {
      events.push(event.type)
    }
    window.addEventListener('dsh-pixel-appearance', listener)
    try {
      const call = vi.fn(async (): Promise<PixelCallResult> => ({ ok: true, value: null }))
      const root = mount(
        <SettingsPanel lang="zh" team={SAMPLE_TEAM} readOnly={false} initialTab="prefs" onClose={() => {}} call={call} storage={storage} />
      )
      await flush()
      const appSel = byId(root, 'local-appearance-select') as HTMLSelectElement
      appSel.value = 'light'
      appSel.dispatchEvent(new Event('change', { bubbles: true }))
      expect(store.get('dsh.pixel.appearance')).toBe('light')
      expect(events).toEqual(['dsh-pixel-appearance'])
      appSel.value = 'system'
      appSel.dispatchEvent(new Event('change', { bubbles: true }))
      expect(store.get('dsh.pixel.appearance')).toBe('system')
      expect(events).toEqual(['dsh-pixel-appearance', 'dsh-pixel-appearance'])
    } finally {
      window.removeEventListener('dsh-pixel-appearance', listener)
    }
  })

  // 偏好页音效区块（electron-office-sound-engine）：静音与音量是本机偏好，只读宿主下仍可用，改动即时保存并派发 dsh-pixel-sound
  it('偏好页音效区块：渲染静音复选框与音量滑块并显示存储值；只读宿主下仍可用，不调远端 set-prefs', async () => {
    const store = new Map<string, string>([
      ['dsh.pixel.sound.muted', '1'],
      ['dsh.pixel.sound.volume', '30']
    ])
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) }
    const call = vi.fn(async (_endpoint: string, _payload: Record<string, unknown>): Promise<PixelCallResult> => ({ ok: true, value: null }))
    const root = mount(<SettingsPanel lang="zh" team={SAMPLE_TEAM} readOnly={true} initialTab="prefs" onClose={() => {}} call={call} storage={storage} />)
    await flush()
    const section = root.querySelector('[data-testid="settings-sound-section"]') as HTMLElement
    expect(section).not.toBeNull()
    expect(section.querySelector('h3')?.textContent).toBe('音效')
    const mute = byId(root, 'prefs-sound-mute-checkbox') as HTMLInputElement
    const range = byId(root, 'prefs-sound-volume-range') as HTMLInputElement
    expect(mute.type).toBe('checkbox')
    expect(mute.checked).toBe(true)
    expect(mute.disabled).toBe(false)
    expect(range.type).toBe('range')
    expect([range.min, range.max, range.step]).toEqual(['0', '100', '10'])
    expect(range.value).toBe('30')
    expect(range.disabled).toBe(false)
    expect(range.getAttribute('aria-label')).toBe('音量')
    expect(byId(root, 'prefs-sound-volume-value').textContent).toBe('音量 30%')
    expect(call.mock.calls.some((c) => c[0] === 'set-prefs')).toBe(false)
  })

  it('偏好页音效区块：切换静音与拖动音量即时写入本机存储并派发 dsh-pixel-sound，不调 set-prefs；English 文案无中文', async () => {
    const store = new Map<string, string>()
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) }
    const events: string[] = []
    const listener = (event: Event): void => {
      events.push(event.type)
    }
    window.addEventListener('dsh-pixel-sound', listener)
    try {
      const call = vi.fn(async (_endpoint: string, _payload: Record<string, unknown>): Promise<PixelCallResult> => ({ ok: true, value: null }))
      const root = mount(<SettingsPanel lang="zh" team={SAMPLE_TEAM} readOnly={false} initialTab="prefs" onClose={() => {}} call={call} storage={storage} />)
      await flush()
      const mute = byId(root, 'prefs-sound-mute-checkbox') as HTMLInputElement
      const range = byId(root, 'prefs-sound-volume-range') as HTMLInputElement
      // 缺省：未静音、音量 70
      expect(mute.checked).toBe(false)
      expect(range.value).toBe('70')
      expect(byId(root, 'prefs-sound-volume-value').textContent).toBe('音量 70%')
      mute.checked = true
      mute.dispatchEvent(new Event('change', { bubbles: true }))
      expect(store.get('dsh.pixel.sound.muted')).toBe('1')
      range.value = '40'
      range.dispatchEvent(new Event('input', { bubbles: true }))
      expect(store.get('dsh.pixel.sound.volume')).toBe('40')
      await flush()
      expect(byId(root, 'prefs-sound-volume-value').textContent).toBe('音量 40%')
      expect(events).toEqual(['dsh-pixel-sound', 'dsh-pixel-sound'])
      expect(call.mock.calls.some((c) => c[0] === 'set-prefs')).toBe(false)
      render(null, root)
      root.remove()
      host = null

      // English：静音与音量控件的可读名称与可见文案无中文
      const en = mount(<SettingsPanel lang="en" team={SAMPLE_TEAM} readOnly={false} initialTab="prefs" onClose={() => {}} call={call} storage={storage} />)
      await flush()
      expect(byId(en, 'prefs-sound-volume-value').textContent).toBe('Volume 40%')
      expect((byId(en, 'prefs-sound-mute-checkbox') as HTMLInputElement).checked).toBe(true)
      expect((byId(en, 'prefs-sound-volume-range') as HTMLInputElement).getAttribute('aria-label')).toBe('Volume')
      const enSection = en.querySelector('[data-testid="settings-sound-section"]') as HTMLElement
      expect(enSection.textContent).not.toMatch(/[\u4e00-\u9fff]/)
      for (const el of enSection.querySelectorAll('input')) expect(el.getAttribute('aria-label') ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    } finally {
      window.removeEventListener('dsh-pixel-sound', listener)
    }
  })

  // 顶栏静音按钮与偏好页音效区块是同一本机偏好的两个入口（规格 pixel-office-sound-mute：顶栏按钮与设置页静音状态同步）
  it('偏好页音效区块跨入口同步：面板开着时外部（模拟顶栏）写 storage 并派发 dsh-pixel-sound，复选框与音量显示同步；随后只调音量不会把静音冲掉', async () => {
    const store = new Map<string, string>()
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) }
    const call = vi.fn(async (_endpoint: string, _payload: Record<string, unknown>): Promise<PixelCallResult> => ({ ok: true, value: null }))
    // 监听在挂载后的 effect 里注册：记录 addEventListener，等它记到 dsh-pixel-sound 再派发，事件才不会早于监听丢失
    const addSpy = vi.spyOn(window, 'addEventListener')
    const root = mount(<SettingsPanel lang="zh" team={SAMPLE_TEAM} readOnly={false} initialTab="prefs" onClose={() => {}} call={call} storage={storage} />)
    const mute = byId(root, 'prefs-sound-mute-checkbox') as HTMLInputElement
    const range = byId(root, 'prefs-sound-volume-range') as HTMLInputElement
    expect(mute.checked).toBe(false)
    expect(range.value).toBe('70')
    try {
      // 外部入口（顶栏静音按钮的做法）：写存储后派发 dsh-pixel-sound，面板不重挂
      await waitUntil(() => addSpy.mock.calls.some((c) => c[0] === 'dsh-pixel-sound'))
      store.set('dsh.pixel.sound.muted', '1')
      store.set('dsh.pixel.sound.volume', '50')
      window.dispatchEvent(new Event('dsh-pixel-sound'))
      await flush()
      expect(mute.checked).toBe(true)
      expect(range.value).toBe('50')
      expect(byId(root, 'prefs-sound-volume-value').textContent).toBe('音量 50%')
      // 面板里只调音量：以存储里的最新偏好合并，静音保持
      range.value = '40'
      range.dispatchEvent(new Event('input', { bubbles: true }))
      await flush()
      expect(store.get('dsh.pixel.sound.muted')).toBe('1')
      expect(store.get('dsh.pixel.sound.volume')).toBe('40')
      expect(mute.checked).toBe(true)
      expect(byId(root, 'prefs-sound-volume-value').textContent).toBe('音量 40%')
      // 卸载时移除两个监听
      const removeSpy = vi.spyOn(window, 'removeEventListener')
      try {
        render(null, root)
        root.remove()
        host = null
        await waitUntil(() => ['dsh-pixel-sound', 'storage'].every((name) => removeSpy.mock.calls.some((c) => c[0] === name)))
        expect(removeSpy.mock.calls.map((c) => c[0])).toEqual(expect.arrayContaining(['dsh-pixel-sound', 'storage']))
      } finally {
        removeSpy.mockRestore()
      }
    } finally {
      addSpy.mockRestore()
    }
  })

  it('偏好页音效区块监听 storage 事件：别的窗口改了静音 / 音量，复选框与音量显示同步，只读不写回也不派发', async () => {
    const store = new Map<string, string>()
    const writes: string[] = []
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        writes.push(`${k}=${v}`)
        store.set(k, v)
      }
    }
    const call = vi.fn(async (_endpoint: string, _payload: Record<string, unknown>): Promise<PixelCallResult> => ({ ok: true, value: null }))
    // 监听在挂载后的 effect 里注册：等它记到 storage 再派发，事件才不会早于监听丢失
    const addSpy = vi.spyOn(window, 'addEventListener')
    const root = mount(<SettingsPanel lang="zh" team={SAMPLE_TEAM} readOnly={false} initialTab="prefs" onClose={() => {}} call={call} storage={storage} />)
    await waitUntil(() => addSpy.mock.calls.some((c) => c[0] === 'storage')).finally(() => addSpy.mockRestore())
    const mute = byId(root, 'prefs-sound-mute-checkbox') as HTMLInputElement
    const range = byId(root, 'prefs-sound-volume-range') as HTMLInputElement
    const dispatched: string[] = []
    const listener = (event: Event): void => {
      dispatched.push(event.type)
    }
    window.addEventListener('dsh-pixel-sound', listener)
    try {
      store.set('dsh.pixel.sound.muted', '1')
      store.set('dsh.pixel.sound.volume', '20')
      window.dispatchEvent(new Event('storage'))
      await flush()
      expect(mute.checked).toBe(true)
      expect(range.value).toBe('20')
      expect(byId(root, 'prefs-sound-volume-value').textContent).toBe('音量 20%')
      expect(writes).toEqual([])
      expect(dispatched).toEqual([])
    } finally {
      window.removeEventListener('dsh-pixel-sound', listener)
    }
  })

  it('偏好页音效区块提交前重读存储：存储已被外部改成静音但面板没收到事件，随后在面板里只调音量，静音不被冲掉且复选框随之同步', async () => {
    const store = new Map<string, string>()
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) }
    const call = vi.fn(async (_endpoint: string, _payload: Record<string, unknown>): Promise<PixelCallResult> => ({ ok: true, value: null }))
    const root = mount(<SettingsPanel lang="zh" team={SAMPLE_TEAM} readOnly={false} initialTab="prefs" onClose={() => {}} call={call} storage={storage} />)
    await flush()
    const mute = byId(root, 'prefs-sound-mute-checkbox') as HTMLInputElement
    expect(mute.checked).toBe(false)
    // 存储被外部改成静音，但事件没有送达（面板 state 仍是未静音）
    store.set('dsh.pixel.sound.muted', '1')
    const range = byId(root, 'prefs-sound-volume-range') as HTMLInputElement
    range.value = '60'
    range.dispatchEvent(new Event('input', { bubbles: true }))
    await flush()
    expect(store.get('dsh.pixel.sound.muted')).toBe('1')
    expect(store.get('dsh.pixel.sound.volume')).toBe('60')
    expect(mute.checked).toBe(true)
  })

  it('日程缺失 sessionId 时不回退 bots[0] 且禁用暂停/删除按钮；canPause=false 时隐藏暂停按钮（electron-l1-polish-and-stability）', async () => {
    const calls: Array<{ endpoint: string; payload: Record<string, unknown> }> = []
    const call = async (endpoint: string, payload: Record<string, unknown>): Promise<PixelCallResult> => {
      calls.push({ endpoint, payload })
      if (endpoint === 'schedules') {
        return {
          ok: true,
          value: {
            tasks: [
              { id: 'sc-no-sess', title: '无会话日程', active: true },
              { id: 'sc-no-pause', sessionId: 'sess-1', title: '不可暂停日程', active: true, canPause: false },
              { id: 'sc-ok', sessionId: 'sess-1', title: '正常日程', active: true, canPause: true }
            ]
          }
        }
      }
      return { ok: true, value: {} }
    }
    const root = mount(
      <SettingsPanel lang="zh" team={SAMPLE_TEAM} readOnly={false} initialTab="integrations" onClose={() => {}} call={call} />
    )
    // 有界等待异步 schedules 加载完成：默认并发 + v8 覆盖率下固定 flush(25ms) 会抢跑。
    const deadline = Date.now() + 2000
    while (root.querySelector('[data-testid="schedule-row-sc-no-sess"]') === null) {
      if (Date.now() >= deadline) {
        throw new Error('timed out waiting for schedule-row-sc-no-sess')
      }
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    expect((byId(root, 'schedule-pause-sc-no-sess') as HTMLButtonElement).disabled).toBe(true)
    expect((byId(root, 'schedule-delete-sc-no-sess') as HTMLButtonElement).disabled).toBe(true)
    expect(root.querySelector('[data-testid="schedule-pause-sc-no-pause"]')).toBeNull()
    expect((byId(root, 'schedule-delete-sc-no-pause') as HTMLButtonElement).disabled).toBe(false)
    expect((byId(root, 'schedule-pause-sc-ok') as HTMLButtonElement).disabled).toBe(false)
    ;(byId(root, 'schedule-pause-sc-no-sess') as HTMLButtonElement).click()
    await flush()
    expect(calls.some((c) => c.endpoint === 'schedule-pause')).toBe(false)
  })

  it('schedules status 优先于 active / paused 旧字段：status=paused 且 active=true 显示「恢复」、status=active 且 paused=true 显示「暂停」、无 status 按旧字段回退；点暂停 / 恢复时 schedule-pause 的 active 取 !isActive（fix-settings-schedule-status）', async () => {
    const calls: Array<{ endpoint: string; payload: Record<string, unknown> }> = []
    const call = async (endpoint: string, payload: Record<string, unknown>): Promise<PixelCallResult> => {
      calls.push({ endpoint, payload })
      if (endpoint === 'schedules') {
        return {
          ok: true,
          value: {
            tasks: [
              { id: 'sc-st-paused', sessionId: 'sess-1', title: '状态暂停日程', status: 'paused', active: true },
              { id: 'sc-st-active', sessionId: 'sess-1', title: '状态启用日程', status: 'active', paused: true },
              { id: 'sc-st-legacy', sessionId: 'sess-1', title: '旧字段日程', paused: true }
            ]
          }
        }
      }
      return { ok: true, value: {} }
    }
    const root = mount(
      <SettingsPanel lang="zh" team={SAMPLE_TEAM} readOnly={false} initialTab="integrations" onClose={() => {}} call={call} />
    )
    // 有界等待异步 schedules 加载完成：默认并发 + v8 覆盖率下固定 flush(25ms) 会抢跑。
    const deadline = Date.now() + 2000
    while (root.querySelector('[data-testid="schedule-row-sc-st-legacy"]') === null) {
      if (Date.now() >= deadline) {
        throw new Error('timed out waiting for schedule-row-sc-st-legacy')
      }
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    // status 优先：旧字段与 status 相反时仍按 status 显示
    expect(byId(root, 'schedule-pause-sc-st-paused').textContent).toBe('恢复')
    expect(byId(root, 'schedule-pause-sc-st-active').textContent).toBe('暂停')
    // 无 status：按旧字段回退（active 缺失 → !paused）
    expect(byId(root, 'schedule-pause-sc-st-legacy').textContent).toBe('恢复')
    calls.length = 0
    ;(byId(root, 'schedule-pause-sc-st-paused') as HTMLButtonElement).click()
    await flush()
    // 「恢复」= 重新启用：schedule-pause 的 active 与 status 口径一致（isActive=false → 发 active:true）
    expect(calls.filter((c) => c.endpoint === 'schedule-pause').map((c) => c.payload)).toEqual([{ sessionId: 'sess-1', id: 'sc-st-paused', active: true }])
    ;(byId(root, 'schedule-pause-sc-st-active') as HTMLButtonElement).click()
    await flush()
    expect(calls.filter((c) => c.endpoint === 'schedule-pause').map((c) => c.payload)).toEqual([
      { sessionId: 'sess-1', id: 'sc-st-paused', active: true },
      { sessionId: 'sess-1', id: 'sc-st-active', active: false }
    ])
  })

  it('小镇日历跳转的目标行（pixel-town-calendar）：focusScheduleId 对应的 schedule-row 带 data-target、高亮类与 tabIndex=-1，schedules 加载后获得焦点；其它行没有目标标记，不带 focusScheduleId 时没有目标行', async () => {
    const call = vi.fn(async (endpoint: string): Promise<PixelCallResult> =>
      endpoint === 'schedules'
        ? {
            ok: true,
            value: {
              available: true,
              tasks: [
                { id: 'sc-a', title: 'A', status: 'active', sessionId: 's1' },
                { id: 'sc-b', title: 'B', status: 'paused', sessionId: 's1' },
                { id: 'sc-c', title: 'C', status: 'active', sessionId: 's1' }
              ]
            }
          }
        : { ok: true, value: {} }
    )
    const root = mount(<SettingsPanel lang="zh" team={SAMPLE_TEAM} readOnly={false} initialTab="integrations" focusScheduleId="sc-b" onClose={() => {}} call={call} />)
    // 有界等待异步 schedules 加载与聚焦：默认并发 + 覆盖率下固定等待会抢跑
    const deadline = Date.now() + 3000
    while (root.querySelector('[data-testid="schedule-row-sc-b"][data-target="true"]') === null || document.activeElement?.getAttribute('data-testid') !== 'schedule-row-sc-b') {
      if (Date.now() > deadline) throw new Error('timed out waiting for the focused schedule-row-sc-b')
      await flush(10)
    }
    const target = byId(root, 'schedule-row-sc-b') as HTMLLIElement
    expect(target.className).toContain('pixel-manage-panel__item--target')
    expect(target.tabIndex).toBe(-1)
    for (const id of ['sc-a', 'sc-c']) {
      const row = byId(root, `schedule-row-${id}`)
      expect(row.getAttribute('data-target'), id).toBeNull()
      expect(row.hasAttribute('tabindex'), id).toBe(false)
    }
    render(null, root)
    root.remove()
    host = null
    // 其它入口打开设置（不带目标）：没有目标行
    const root2 = mount(<SettingsPanel lang="zh" team={SAMPLE_TEAM} readOnly={false} initialTab="integrations" onClose={() => {}} call={call} />)
    const deadline2 = Date.now() + 3000
    while (root2.querySelector('[data-testid="schedule-row-sc-a"]') === null) {
      if (Date.now() > deadline2) throw new Error('timed out waiting for schedule-row-sc-a')
      await flush(10)
    }
    expect(root2.querySelector('[data-target="true"]')).toBeNull()
    expect(call.mock.calls.filter((args) => args[0] === 'schedules').length).toBeGreaterThanOrEqual(2)
  })
})
