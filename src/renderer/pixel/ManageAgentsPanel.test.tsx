// @vitest-environment happy-dom
import { render } from 'preact'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PixelCallResult } from '../../main/pixel-channels'
import type { PixelTeamPayload } from './env'
import { ManageAgentsPanel } from './ManageAgentsPanel'

const flush = (ms = 15): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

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
  delete (window as { dshPixel?: unknown }).dshPixel
})

const byId = (root: HTMLElement, id: string): HTMLElement => {
  const el = root.querySelector(`[data-testid="${id}"]`)
  if (!el) throw new Error(`missing testid ${id}`)
  return el as HTMLElement
}

const TEAM_WITH_AGENT: PixelTeamPayload = {
  bots: [{ id: 'b1', name: 'Alice', engine: 'claude' }],
  agents: [{ id: 'ag-1', name: 'DSH Agent', sessions: [{ id: 's-1', title: 'Main' }] }],
  work: { agents: {} }
}

describe('ManageAgentsPanel', () => {
  it('DSH Agent 按 capabilities.agents 门控显隐，有能力位时兜底轮询 agent-chat', async () => {
    const call = vi.fn(async (endpoint: string): Promise<PixelCallResult> => {
      if (endpoint === 'agent-chat') return { ok: true, value: { items: [{ id: 'm1', text: 'polled reply' }] } }
      return { ok: true, value: {} }
    })

    const r1 = mount(<ManageAgentsPanel lang="zh" team={TEAM_WITH_AGENT} capabilities={[]} readOnly={false} onClose={() => {}} call={call} />)
    await flush()
    expect(byId(r1, 'dsh-agents-unsupported')).toBeTruthy()
    expect(call).not.toHaveBeenCalledWith('agent-chat', expect.anything())
    render(null, r1)
    r1.remove()
    host = null

    const r2 = mount(
      <ManageAgentsPanel
        lang="zh"
        team={TEAM_WITH_AGENT}
        capabilities={['agents']}
        readOnly={false}
        pollIntervalMs={30}
        onClose={() => {}}
        call={call}
      />
    )
    await flush(80)
    expect(byId(r2, 'dsh-agent-messages').textContent).toContain('polled reply')
    const chatCalls = call.mock.calls.filter(([ep]) => ep === 'agent-chat')
    expect(chatCalls.length).toBeGreaterThanOrEqual(2)
  })

  it('本地 Agent 表单校验与删除二次确认（取消不发请求，确认才发）', async () => {
    const call = vi.fn(async (endpoint: string): Promise<PixelCallResult> => {
      if (endpoint === 'local-agents') {
        return {
          ok: true,
          value: {
            available: true,
            detected: [{ route: 'local-claude@work', name: 'Claude', version: '1.0', signedIn: true }],
            custom: [{ id: 'c1', name: 'EchoTool', command: 'echo', args: ['hi'], route: 'local-custom-c1', available: true }]
          }
        }
      }
      return { ok: true, value: {} }
    })

    const root = mount(
      <ManageAgentsPanel lang="zh" team={TEAM_WITH_AGENT} capabilities={['agents']} readOnly={false} initialTab="local" onClose={() => {}} call={call} />
    )
    await flush()
    expect(byId(root, 'local-custom-c1')).toBeTruthy()

    // 表单空名被本地校验拦截
    byId(root, 'local-agent-add-btn').click()
    await flush()
    byId(root, 'local-agent-form-submit').click()
    await flush()
    expect(byId(root, 'manage-agents-error').textContent).toContain('名称不能为空')
    expect(call).not.toHaveBeenCalledWith('local-agent-add', expect.anything())

    // 删除二次确认：取消不发请求
    byId(root, 'local-custom-delete-c1').click()
    await flush()
    byId(root, 'manage-agents-confirm-cancel').click()
    await flush()
    expect(call).not.toHaveBeenCalledWith('local-agent-remove', expect.anything())

    // 确认才发请求
    byId(root, 'local-custom-delete-c1').click()
    await flush()
    byId(root, 'manage-agents-confirm-ok').click()
    await flush()
    expect(call).toHaveBeenCalledWith('local-agent-remove', { id: 'c1' })
  })

  it('只读宿主禁用写入口且 English 模式无中文', async () => {
    const call = vi.fn(async (): Promise<PixelCallResult> => ({ ok: true, value: { available: true, detected: [], custom: [] } }))
    const root = mount(
      <ManageAgentsPanel lang="en" team={TEAM_WITH_AGENT} capabilities={['agents']} readOnly={true} initialTab="local" onClose={() => {}} call={call} />
    )
    await flush()
    expect((byId(root, 'local-agent-add-btn') as HTMLButtonElement).disabled).toBe(true)
    expect(byId(root, 'manage-agents-panel').textContent).not.toMatch(/[\u4e00-\u9fff]/)
  })

  it('Agent会话先显示缓存再刷新', async () => {
    let releaseRefresh: () => void = () => {}
    const refreshGate = new Promise<void>((resolve) => {
      releaseRefresh = resolve
    })
    const offlineReadCache = vi.fn(async () => ({ hit: true, value: { items: [{ id: 'c1', text: 'cached agent reply' }] } }))
    ;(window as { dshPixel?: unknown }).dshPixel = { offlineReadCache }
    let fail = false
    const call = vi.fn(async (endpoint: string): Promise<PixelCallResult> => {
      if (endpoint !== 'agent-chat') return { ok: true, value: {} }
      if (fail) return { ok: false, reason: 'network', error: 'offline' }
      await refreshGate
      return { ok: true, value: { items: [{ id: 'c1', text: 'fresh agent reply' }] } }
    })
    const root = mount(
      <ManageAgentsPanel lang="zh" team={TEAM_WITH_AGENT} capabilities={['agents']} readOnly={false} pollIntervalMs={10_000} onClose={() => {}} call={call} />
    )
    await flush()
    await vi.waitFor(() => expect(byId(root, 'dsh-agent-messages').textContent).toContain('cached agent reply'))
    // 刷新尚未返回时缓存已上屏
    expect(byId(root, 'dsh-agent-messages').textContent).toContain('cached agent reply')
    expect(offlineReadCache).toHaveBeenCalledWith('agent-chat', { agentId: 'ag-1' })
    releaseRefresh()
    await flush()
    await vi.waitFor(() => expect(byId(root, 'dsh-agent-messages').textContent).toContain('fresh agent reply'))
    expect(byId(root, 'dsh-agent-messages').textContent).toContain('fresh agent reply')
    // 离线时刷新失败不清空缓存显示（不把缓存当在线成功，只是保留）
    fail = true
    render(
      <ManageAgentsPanel lang="zh" team={TEAM_WITH_AGENT} capabilities={['agents']} readOnly={false} pollIntervalMs={10_000} onClose={() => {}} call={call} />,
      root
    )
    await flush(40)
    await vi.waitFor(() => expect(byId(root, 'dsh-agent-messages').textContent).toContain('fresh agent reply'))
    expect(byId(root, 'dsh-agent-messages').textContent).toContain('fresh agent reply')
  })
})
