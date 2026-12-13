// @vitest-environment happy-dom
import { render } from 'preact'
import { afterEach, describe, expect, it, vi } from 'vitest'
import memoryWriteFixture from '../../../testdata/dsbot/memory-write-response-047.json'
import type { PixelCallResult } from '../../main/pixel-channels'
import { decodeMemoryView, ManageMemoryPanel } from './ManageMemoryPanel'

const flush = (ms = 20): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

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

const INITIAL_VIEW = {
  entries: [
    { id: 'e1', scope: 'own', topic: null, text: 'MEMORY_SECRET_BODY_1', pinned: false },
    { id: 'e1', scope: 'team', topic: 'ops', text: 'TEAM_SHARED_RULE', pinned: true }
  ],
  places: [{ key: 'group:r1', kind: 'group', name: 'Ops Room' }],
  tidy: { scope: 'own', batch: 'b-2026', at: 1700000000, merged: 1, moved: 0, retired: 0, items: [] }
}

describe('ManageMemoryPanel', () => {
  it('写成功直接以应答视图替换当前视图（不补 state），NO_MATCH 时重读 memory-view，遗忘走二次确认，日志不含正文', async () => {
    const logs: string[] = []
    const calls: { endpoint: string; payload: Record<string, unknown> }[] = []
    let pinCount = 0
    const call = vi.fn(async (endpoint: string, payload: Record<string, unknown>): Promise<PixelCallResult> => {
      calls.push({ endpoint, payload })
      if (endpoint === 'memory-view') return { ok: true, value: INITIAL_VIEW }
      if (endpoint === 'memory-pin') {
        pinCount += 1
        if (pinCount === 1) {
          return { ok: false, reason: 'refused', error: 'refused', code: 'bot/refused' }
        }
        return {
          ok: true,
          value: {
            ...INITIAL_VIEW,
            entries: [{ id: 'e1', scope: 'own', topic: null, text: 'MEMORY_SECRET_BODY_1', pinned: true }]
          }
        }
      }
      if (endpoint === 'memory-forget') {
        return { ok: true, value: { entries: [], places: [], tidy: null } }
      }
      return { ok: true, value: INITIAL_VIEW }
    })

    const root = mount(
      <ManageMemoryPanel lang="zh" target={{ botId: 'b1' }} targetName="Alice" readOnly={false} onClose={() => {}} call={call} onLogSummary={(s) => logs.push(s)} />
    )
    await flush()

    // scope+id 区分同 id 不同 scope 的条目；places 下拉展示 name；tidy 单对象渲染撤销整理按钮
    expect(byId(root, 'memory-entry-own-e1')).toBeTruthy()
    expect(byId(root, 'memory-entry-team-e1')).toBeTruthy()
    expect(byId(root, 'memory-move-select-own-e1').textContent).toContain('Ops Room')
    expect(byId(root, 'memory-tidy-undo-own-b-2026')).toBeTruthy()

    // 第一次 pin 返回 bot/refused（服务端 NO_MATCH 对外码）→ 提示条目已变并重读 memory-view
    byId(root, 'memory-pin-own-e1').click()
    await flush()
    expect(calls.filter((c) => c.endpoint === 'memory-view').length).toBe(2)
    expect(byId(root, 'manage-memory-info').textContent).toContain('重新读取')

    // 第二次 pin 成功 → 直接以应答视图替换，不补 state
    byId(root, 'memory-pin-own-e1').click()
    await flush()
    expect(calls.some((c) => c.endpoint === 'state')).toBe(false)
    expect(root.querySelector('[data-testid="memory-entry-team-e1"]')).toBeNull()

    // 遗忘二次确认：取消不发，确认才发
    byId(root, 'memory-forget-own-e1').click()
    await flush()
    byId(root, 'manage-memory-confirm-cancel').click()
    await flush()
    expect(calls.filter((c) => c.endpoint === 'memory-forget')).toHaveLength(0)

    byId(root, 'memory-forget-own-e1').click()
    await flush()
    byId(root, 'manage-memory-confirm-ok').click()
    await flush()
    expect(calls.filter((c) => c.endpoint === 'memory-forget')).toHaveLength(1)

    // 日志摘要绝不含记忆正文
    expect(logs.join('\n')).not.toContain('MEMORY_SECRET_BODY_1')
  })

  it('memory-ask 失败保留原问题并重读 memory-view，绝不自动重发', async () => {
    const calls: string[] = []
    const call = vi.fn(async (endpoint: string): Promise<PixelCallResult> => {
      calls.push(endpoint)
      if (endpoint === 'memory-view') return { ok: true, value: INITIAL_VIEW }
      if (endpoint === 'memory-ask') return { ok: false, reason: 'network', error: 'timeout' }
      return { ok: true, value: {} }
    })

    const root = mount(
      <ManageMemoryPanel lang="zh" target={{ botId: 'b1' }} targetName="Alice" readOnly={false} initialTab="ask" onClose={() => {}} call={call} />
    )
    await flush()

    const input = byId(root, 'memory-ask-input') as HTMLInputElement
    input.value = 'What is my favorite color?'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await flush()
    byId(root, 'memory-ask-submit').click()
    await flush()

    expect(calls.filter((c) => c === 'memory-ask')).toHaveLength(1)
    expect(calls.filter((c) => c === 'memory-view').length).toBeGreaterThanOrEqual(2)
    expect((byId(root, 'memory-ask-input') as HTMLInputElement).value).toBe('What is my favorite color?')
  })

  it('只读宿主隐藏历史与恢复入口并禁用写入口；English 模式无中文', async () => {
    const call = vi.fn(async (): Promise<PixelCallResult> => ({ ok: true, value: INITIAL_VIEW }))
    const root = mount(
      <ManageMemoryPanel lang="en" target={{ botId: 'b1' }} targetName="Alice" readOnly={true} onClose={() => {}} call={call} />
    )
    await flush()
    expect(root.querySelector('[data-testid="memory-tab-history"]')).toBeNull()
    expect((byId(root, 'memory-add-btn') as HTMLButtonElement).disabled).toBe(true)
    expect(byId(root, 'manage-memory-panel').textContent).not.toMatch(/[\u4e00-\u9fff]/)
  })

  it('memory-ask 成功读取 reply、展示 changes 条数并以应答 view 替换当前视图', async () => {
    const call = vi.fn(async (endpoint: string): Promise<PixelCallResult> => {
      if (endpoint === 'memory-view') return { ok: true, value: INITIAL_VIEW }
      if (endpoint === 'memory-ask') {
        return {
          ok: true,
          value: {
            reply: 'Your favorite color is blue.',
            changes: [{ op: 'add', scope: 'own', text: 'Favorite color is blue', ok: true }],
            view: {
              entries: [{ id: 'e2', scope: 'own', topic: null, text: 'Favorite color is blue', pinned: false }],
              places: [{ key: 'group:r1', kind: 'group', name: 'Ops Room' }],
              tidy: null
            }
          }
        }
      }
      return { ok: true, value: {} }
    })

    const root = mount(
      <ManageMemoryPanel lang="zh" target={{ botId: 'b1' }} targetName="Alice" readOnly={false} initialTab="ask" onClose={() => {}} call={call} />
    )
    await flush()

    const input = byId(root, 'memory-ask-input') as HTMLInputElement
    input.value = 'Remember my color'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await flush()
    byId(root, 'memory-ask-submit').click()
    await flush()

    expect(byId(root, 'memory-ask-answer').textContent).toBe('Your favorite color is blue.')
    expect(byId(root, 'memory-ask-changes').textContent).toContain('1')
    byId(root, 'memory-tab-entries').click()
    await flush()
    expect(byId(root, 'memory-entry-own-e2').textContent).toContain('Favorite color is blue')
  })

  it('按真实 0.4.7 脱敏夹具（testdata/dsbot/memory-write-response-047.json）解码 memory-add/edit 应答', () => {
    expect(memoryWriteFixture.addOk).toBe(true)
    expect(memoryWriteFixture.editOk).toBe(true)
    const decoded = decodeMemoryView(memoryWriteFixture.value)
    expect(decoded).not.toBeNull()
    expect(decoded!.entries.length).toBeGreaterThanOrEqual(1)
    expect(decoded!.entries[0].scope).toBe('own')
    expect(decoded!.places[0]).toEqual({ key: 'group:room-sample', kind: 'group', name: 'Sample Room' })
    expect(decoded!.tidy).toBeNull()
  })
})
