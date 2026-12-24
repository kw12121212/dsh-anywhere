// @vitest-environment happy-dom
import { render } from 'preact'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ConnectionSnapshot } from '../../main/dsbot/connection'
import { StatusLamp, StatusPanel, type StatusLampProps } from './StatusPanel'

const snapshot: ConnectionSnapshot = {
  status: 'online',
  capabilityMode: 'declared',
  versionHint: { dsBot: '0.4.3', dsh: '0.2.2-rc.3' },
  counts: { bots: 19, rooms: 6, sections: 7, agents: 0 },
  revision: 1,
  lastEventAt: 0
}

afterEach(() => {
  document.body.innerHTML = ''
})

function mount(props: Partial<Parameters<typeof StatusPanel>[0]> = {}): HTMLElement {
  const root = document.createElement('div')
  document.body.append(root)
  render(<StatusPanel snapshot={snapshot} lang="zh" onAction={() => {}} {...props} />, root)
  return root
}

describe('StatusPanel', () => {
  it('状态有可读名称，形状符号对读屏隐藏', () => {
    const root = mount()
    const status = root.querySelector('[data-testid="connection-status"]')
    expect(status?.getAttribute('aria-label')).toBe('连接状态: 在线')
    expect(status?.querySelector('[aria-hidden="true"]')?.textContent).toBe('✓')
    expect(root.querySelector('[data-testid="version-hint"]')?.textContent).toContain('0.4.3')
    expect(root.querySelector('[data-testid="team-counts"]')?.textContent).toContain('Bot19')
  })

  it('点击操作按钮回调对应动作', () => {
    const onAction = vi.fn()
    const root = mount({ snapshot: { ...snapshot, status: 'forbidden-host' }, onAction })
    const buttons = [...root.querySelectorAll('button')]
    expect(buttons.map((b) => b.textContent)).toEqual(['重试', '打开设置'])
    buttons[1]?.click()
    expect(onAction).toHaveBeenCalledWith('open-settings')
  })

  it('English 模式与无计数、无版本提示时的精简布局', () => {
    const root = mount({
      lang: 'en',
      snapshot: { ...snapshot, status: 'connecting', versionHint: null, counts: { bots: null, rooms: null, sections: null, agents: null }, lastEventAt: null }
    })
    expect(root.textContent).toContain('Connecting')
    expect(root.querySelector('[data-testid="team-counts"]')).toBeNull()
    expect(root.querySelector('[data-testid="version-hint"]')).toBeNull()
    expect(root.querySelector('button')).toBeNull()
  })

  it('StatusLamp 在线灯：保留 connection-status 钩子、data-status 与 role=status，可读名称为「状态名: 标签」，形状符号对读屏隐藏，不展开完整面板', () => {
    const root = document.createElement('div')
    document.body.append(root)
    render(<StatusLamp snapshot={snapshot} lang="zh" />, root)
    const lamp = root.querySelector('[data-testid="connection-status"]')
    expect(lamp?.classList.contains('pixel-status-lamp')).toBe(true)
    expect(lamp?.getAttribute('data-status')).toBe('online')
    expect(lamp?.getAttribute('role')).toBe('status')
    expect(lamp?.getAttribute('aria-label')).toBe('连接状态: 在线')
    expect(lamp?.getAttribute('title')).toBe('连接状态: 在线')
    expect(lamp?.getAttribute('data-tone')).toBe('ok')
    expect(lamp?.querySelector('[aria-hidden="true"]')?.textContent).toBe('✓')
    // 形状之外还有短标签，状态不只靠颜色与形状
    expect(lamp?.textContent).toBe('✓在线')
    // 紧凑灯不渲染完整面板的标题、计数、版本提示与操作按钮
    expect(root.querySelector('.pixel-status')).toBeNull()
    expect(root.querySelector('[data-testid="team-counts"]')).toBeNull()
    expect(root.querySelector('[data-testid="version-hint"]')).toBeNull()
    expect(root.querySelector('button')).toBeNull()
  })

  it('StatusLamp English 模式与非在线状态：可读名称为英文并随状态变化，tone 跟随状态', () => {
    const root = document.createElement('div')
    document.body.append(root)
    render(<StatusLamp snapshot={{ ...snapshot, status: 'connecting', versionHint: null }} lang="en" />, root)
    const lamp = root.querySelector('[data-testid="connection-status"]')
    expect(lamp?.getAttribute('data-status')).toBe('connecting')
    expect(lamp?.getAttribute('aria-label')).toBe('Connection status: Connecting')
    expect(lamp?.getAttribute('data-tone')).toBe('busy')
    expect(lamp?.textContent).not.toMatch(/[\u4e00-\u9fff]/)
  })
})

// 顶栏状态灯旁的重试按钮（add-pixel-status-lamp-retry）：出现条件与文案复用 statusView 的 retry 动作——
// 界面显示「离线」徽标的重连中（data-status=reconnecting）显示，在线、连接中不显示；按钮与 role=status 的灯并列。
describe('StatusLamp 重试按钮（status-lamp-retry）', () => {
  const reconnecting: ConnectionSnapshot = { ...snapshot, status: 'reconnecting', versionHint: null }
  const mountLamp = (props: Partial<StatusLampProps>): HTMLElement => {
    const root = document.createElement('div')
    document.body.append(root)
    render(<StatusLamp snapshot={reconnecting} lang="zh" {...props} />, root)
    return root
  }
  const retryOf = (root: HTMLElement): HTMLButtonElement | null => root.querySelector('[data-testid="status-lamp-retry"]')

  it('status-lamp-retry：zh 重连中在状态灯旁渲染「重试」按钮，点击恰调一次 onAction("retry")；状态灯钩子、role、可读名与短标签不变，按钮不在 role=status 元素内', () => {
    const onAction = vi.fn()
    const root = mountLamp({ onAction })
    const button = retryOf(root)
    expect(button).not.toBeNull()
    expect(button?.tagName).toBe('BUTTON')
    expect(button?.getAttribute('type')).toBe('button')
    expect(button?.textContent).toBe('重试')
    // 可读名与可见文本一致（按钮不另设 aria-label）
    expect(button?.getAttribute('aria-label') ?? button?.textContent).toBe('重试')
    // 既有状态灯：钩子、role、data-status、可读名与短标签都不变
    const lamp = root.querySelector('[data-testid="connection-status"]')
    expect(lamp?.classList.contains('pixel-status-lamp')).toBe(true)
    expect(lamp?.getAttribute('role')).toBe('status')
    expect(lamp?.getAttribute('data-status')).toBe('reconnecting')
    expect(lamp?.getAttribute('aria-label')).toBe('连接状态: 重连中')
    expect(lamp?.getAttribute('title')).toBe('连接状态: 重连中')
    expect(lamp?.textContent).toContain('重连中')
    // 按钮与灯并列：role=status 元素内没有任何 button，紧凑灯仍不展开完整面板
    expect(lamp?.querySelector('button')).toBeNull()
    expect(lamp?.contains(button as Node)).toBe(false)
    expect(root.querySelector('.pixel-status')).toBeNull()
    // 点击：恰调一次、参数 retry
    button?.click()
    expect(onAction).toHaveBeenCalledTimes(1)
    expect(onAction).toHaveBeenCalledWith('retry')
  })

  it('status-lamp-retry：English 重连中按钮文案为 Retry，根文本无未本地化中文', () => {
    const root = mountLamp({ lang: 'en' })
    expect(retryOf(root)?.textContent).toBe('Retry')
    expect(root.textContent).not.toMatch(/[\u4e00-\u9fff]/)
  })

  it('status-lamp-retry：在线与连接中没有 retry 动作，不渲染重试按钮（既有「紧凑灯无按钮」仍成立）', () => {
    for (const status of ['online', 'connecting'] as const) {
      document.body.innerHTML = ''
      const root = mountLamp({ snapshot: { ...snapshot, status, versionHint: null }, onAction: vi.fn() })
      expect(retryOf(root), status).toBeNull()
      expect(root.querySelector('button'), status).toBeNull()
      expect(root.querySelector('[data-testid="connection-status"]')?.getAttribute('data-status')).toBe(status)
    }
  })

  it('status-lamp-retry：未传 onAction 时点击不抛', () => {
    const root = mountLamp({})
    const button = retryOf(root)
    expect(button).not.toBeNull()
    expect(() => button?.click()).not.toThrow()
  })

  it('status-lamp-retry-hover：按钮带 pixel-status-lamp-retry 类取描边，内联样式不含 border（否则会盖过 :hover 的边框变色）', () => {
    const button = retryOf(mountLamp({}))
    expect(button?.classList.contains('pixel-status-lamp-retry')).toBe(true)
    const inline = button?.getAttribute('style') ?? ''
    // 圆角仍由内联给出；除它以外不得有任何 border 声明
    expect(inline).toContain('border-radius')
    expect(inline.replace(/border-radius/g, '')).not.toContain('border')
    expect(inline).toMatch(/white-space:\s*nowrap/)
  })

  it('status-lamp-retry-cooldown：首次点击立即触发，500ms 内连点忽略，满 500ms 后可再触发', () => {
    const clock = vi.spyOn(Date, 'now')
    try {
      const onAction = vi.fn()
      const button = retryOf(mountLamp({ onAction }))
      clock.mockReturnValue(10_000)
      button?.click()
      expect(onAction).toHaveBeenCalledTimes(1)
      button?.click()
      clock.mockReturnValue(10_499)
      button?.click()
      expect(onAction).toHaveBeenCalledTimes(1)
      clock.mockReturnValue(10_500)
      button?.click()
      expect(onAction).toHaveBeenCalledTimes(2)
      expect(onAction).toHaveBeenLastCalledWith('retry')
    } finally {
      clock.mockRestore()
    }
  })

  it('status-lamp-retry-focus-restore：聚焦按钮后恢复在线，焦点落到状态灯；焦点在其它元素上时不抢', async () => {
    const lampOf = (root: HTMLElement): HTMLElement | null => root.querySelector('[data-testid="connection-status"]')
    // 等 effect 跑完：preact 的 useEffect 在绘制后异步执行
    const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 60))

    const root = mountLamp({})
    expect(lampOf(root)?.tabIndex).toBe(-1)
    retryOf(root)?.focus()
    expect(document.activeElement).toBe(retryOf(root))
    render(<StatusLamp snapshot={snapshot} lang="zh" />, root)
    await settle()
    expect(retryOf(root)).toBeNull()
    expect(document.activeElement).toBe(lampOf(root))
    expect(lampOf(root)?.getAttribute('data-status')).toBe('online')

    // 焦点先到过按钮、随后移到别处：恢复在线时留在别处
    const other = mountLamp({})
    const elsewhere = document.createElement('input')
    document.body.append(elsewhere)
    retryOf(other)?.focus()
    elsewhere.focus()
    render(<StatusLamp snapshot={snapshot} lang="zh" />, other)
    await settle()
    expect(retryOf(other)).toBeNull()
    expect(document.activeElement).toBe(elsewhere)
  })
})
