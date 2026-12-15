// @vitest-environment happy-dom
import { render } from 'preact'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ConnectionSnapshot } from '../../main/dsbot/connection'
import { StatusLamp, StatusPanel } from './StatusPanel'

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
