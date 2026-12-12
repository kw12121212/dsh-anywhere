// @vitest-environment happy-dom
import { render } from 'preact'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ConnectionSnapshot } from '../../main/dsbot/connection'
import { StatusPanel } from './StatusPanel'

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
})
