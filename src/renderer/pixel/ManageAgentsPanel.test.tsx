// @vitest-environment happy-dom
import { render } from 'preact'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PixelCallResult } from '../../main/pixel-channels'
import type { PixelTeamPayload } from './env'
import { ManageAgentsPanel } from './ManageAgentsPanel'
const WAIT_FOR_TIMEOUT_MS = 5_000
// vi.waitFor 默认只等 1 秒（本套测试单用例预算 15 秒）：统一显式 5 秒预算，慢机器/高负载下不因默认值假红；调用处传的 options 可覆盖。
function waitFor<T>(callback: () => T | Promise<T>, options?: { timeout?: number; interval?: number }): Promise<T> {
  return vi.waitFor(callback, { timeout: WAIT_FOR_TIMEOUT_MS, ...options })
}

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
    await waitFor(() => expect(byId(root, 'dsh-agent-messages').textContent).toContain('cached agent reply'))
    // 刷新尚未返回时缓存已上屏
    expect(byId(root, 'dsh-agent-messages').textContent).toContain('cached agent reply')
    expect(offlineReadCache).toHaveBeenCalledWith('agent-chat', { agentId: 'ag-1' })
    releaseRefresh()
    await flush()
    await waitFor(() => expect(byId(root, 'dsh-agent-messages').textContent).toContain('fresh agent reply'))
    expect(byId(root, 'dsh-agent-messages').textContent).toContain('fresh agent reply')
    // 离线时刷新失败不清空缓存显示（不把缓存当在线成功，只是保留）
    fail = true
    render(
      <ManageAgentsPanel lang="zh" team={TEAM_WITH_AGENT} capabilities={['agents']} readOnly={false} pollIntervalMs={10_000} onClose={() => {}} call={call} />,
      root
    )
    await flush(40)
    await waitFor(() => expect(byId(root, 'dsh-agent-messages').textContent).toContain('fresh agent reply'))
    expect(byId(root, 'dsh-agent-messages').textContent).toContain('fresh agent reply')
  })
})

const TEAM_WITH_TWO_AGENTS: PixelTeamPayload = {
  bots: [{ id: 'b1', name: 'Alice', engine: 'claude' }],
  agents: [
    { id: 'ag-1', name: 'DSH Agent', sessions: [{ id: 's-1', title: 'Main' }] },
    { id: 'ag-2', name: 'Second Agent', sessions: [{ id: 's-2', title: 'Second' }] }
  ],
  work: { agents: {} }
}

describe('ManageAgentsPanel 进入 Agent 会话先本地后同步（chat-entry-cache-first）', () => {
  it('chat-entry-cache-first：切换 Agent 首帧不显示旧 Agent 消息/空态并显示加载态，缓存先显后刷新，旧 Agent 响应晚到被丢弃', async () => {
    let releaseA: () => void = () => {}
    let releaseB: () => void = () => {}
    const gateA = new Promise<void>((resolve) => {
      releaseA = resolve
    })
    const gateB = new Promise<void>((resolve) => {
      releaseB = resolve
    })
    const offlineReadCache = vi.fn(async (_endpoint: string, payload: Record<string, unknown>) => {
      if (payload['agentId'] === 'ag-1') {
        return { hit: true, value: { items: [{ id: 'c1', text: 'agent1 cached' }] } }
      }
      return { hit: false }
    })
    ;(window as { dshPixel?: unknown }).dshPixel = { offlineReadCache }
    const call = vi.fn(async (endpoint: string, payload: Record<string, unknown>): Promise<PixelCallResult> => {
      if (endpoint !== 'agent-chat') return { ok: true, value: {} }
      if (payload['agentId'] === 'ag-1') {
        await gateA
        return { ok: true, value: { items: [{ id: 'a1', text: 'agent1 late response' }] } }
      }
      await gateB
      return { ok: true, value: { items: [{ id: 'b1', text: 'agent2 fresh' }] } }
    })
    const root = mount(
      <ManageAgentsPanel
        lang="zh"
        team={TEAM_WITH_TWO_AGENTS}
        capabilities={['agents']}
        readOnly={false}
        pollIntervalMs={10_000}
        onClose={() => {}}
        call={call}
      />
    )
    // 先显示第一个 Agent 的本地缓存，随后刷新在途
    await waitFor(() => expect(byId(root, 'dsh-agent-messages').textContent).toContain('agent1 cached'))
    expect(byId(root, 'dsh-agent-messages').textContent).not.toContain('agent1 late response')
    // 切到第二个 Agent：首帧不显示上一 Agent 的消息/空态，显示加载态
    const ag2Button = byId(root, 'dsh-agent-ag-2').querySelector('button') as HTMLButtonElement
    ag2Button.click()
    // 切 Agent 后缓存读取在 preact passive effect 里异步发生（经 rAF / setTimeout 调度）：用条件等待，固定 sleep 在高负载下会早于 effect 返回（fix-manage-agents-cache-first-wait）
    await waitFor(() => expect(byId(root, 'chat-loading').textContent).toContain('加载中'))
    expect(byId(root, 'dsh-agent-messages').textContent).not.toContain('agent1 cached')
    expect(byId(root, 'dsh-agent-messages').textContent).not.toContain('agent1 late response')
    expect(byId(root, 'chat-loading').textContent).toContain('加载中')
    expect(root.querySelector('[data-testid="dsh-agent-empty"]')).toBeNull()
    await waitFor(() => expect(offlineReadCache).toHaveBeenCalledWith('agent-chat', { agentId: 'ag-2' }))
    releaseB()
    await waitFor(() => expect(byId(root, 'dsh-agent-messages').textContent).toContain('agent2 fresh'))
    // 旧 Agent 的响应晚到：丢弃，不写当前 Agent 状态
    releaseA()
    await flush(60)
    expect(byId(root, 'dsh-agent-messages').textContent).toContain('agent2 fresh')
    expect(byId(root, 'dsh-agent-messages').textContent).not.toContain('agent1 cache')
    expect(byId(root, 'dsh-agent-messages').textContent).not.toContain('agent1 late response')
  })

  it('chat-entry-cache-first：轮询单飞且不重读缓存；online=false 不显示同步失败，online=true 失败保留缓存并显示提示+重试，成功后清除，草稿不清空', async () => {
    let releaseFirst: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    let calls = 0
    let fail = true
    const offlineReadCache = vi.fn(async () => ({ hit: true, value: { items: [{ id: 'c1', text: 'cached agent reply' }] } }))
    ;(window as { dshPixel?: unknown }).dshPixel = { offlineReadCache }
    const call = vi.fn(async (endpoint: string): Promise<PixelCallResult> => {
      if (endpoint !== 'agent-chat') return { ok: true, value: {} }
      calls += 1
      if (calls === 1) await gate
      if (fail) return { ok: false, reason: 'network', error: 'offline' }
      return { ok: true, value: { items: [{ id: 'f1', text: 'fresh agent reply' }] } }
    })
    const root = mount(
      <ManageAgentsPanel
        lang="zh"
        team={TEAM_WITH_AGENT}
        capabilities={['agents']}
        readOnly={false}
        online={false}
        pollIntervalMs={20}
        onClose={() => {}}
        call={call}
      />
    )
    await waitFor(() => expect(byId(root, 'dsh-agent-messages').textContent).toContain('cached agent reply'))
    // 轮询周期已到多次，但同 Agent 单飞：首个请求在途时不并发重入，也不重读缓存
    await flush(90)
    expect(calls).toBe(1)
    expect(offlineReadCache).toHaveBeenCalledTimes(1)
    // 草稿不因刷新/失败/重试清空
    const draftInput = byId(root, 'dsh-agent-send-input') as HTMLInputElement
    draftInput.value = 'agent draft keep'
    draftInput.dispatchEvent(new Event('input', { bubbles: true }))
    await flush()
    releaseFirst()
    await flush(60)
    // online=false：离线沿用既有徽标，不显示同步失败提示
    expect(root.querySelector('[data-testid="chat-sync-failed"]')).toBeNull()
    expect(byId(root, 'dsh-agent-messages').textContent).toContain('cached agent reply')
    // online=true：已有的失败状态显示同步失败提示与重试
    render(
      <ManageAgentsPanel
        lang="zh"
        team={TEAM_WITH_AGENT}
        capabilities={['agents']}
        readOnly={false}
        online={true}
        pollIntervalMs={10_000}
        onClose={() => {}}
        call={call}
      />,
      root
    )
    await waitFor(() => expect(byId(root, 'chat-sync-failed')).toBeTruthy())
    expect(byId(root, 'chat-sync-failed').textContent).toContain('同步失败，正在显示缓存内容')
    expect(byId(root, 'dsh-agent-messages').textContent).toContain('cached agent reply')
    expect((byId(root, 'dsh-agent-send-input') as HTMLInputElement).value).toBe('agent draft keep')
    // 重试成功：提示清除、新内容上屏、缓存不重读
    fail = false
    byId(root, 'chat-sync-retry').click()
    await waitFor(() => expect(byId(root, 'dsh-agent-messages').textContent).toContain('fresh agent reply'))
    expect(root.querySelector('[data-testid="chat-sync-failed"]')).toBeNull()
    expect(offlineReadCache).toHaveBeenCalledTimes(1)
    expect((byId(root, 'dsh-agent-send-input') as HTMLInputElement).value).toBe('agent draft keep')
  })

  it('chat-entry-cache-first：无缓存刷新失败显示可读失败与重试而不是空态，重试成功清除', async () => {
    let fail = true
    ;(window as { dshPixel?: unknown }).dshPixel = { offlineReadCache: vi.fn(async () => ({ hit: false })) }
    const call = vi.fn(async (endpoint: string): Promise<PixelCallResult> => {
      if (endpoint !== 'agent-chat') return { ok: true, value: {} }
      if (fail) return { ok: false, reason: 'network', error: 'offline' }
      return { ok: true, value: { items: [{ id: 'n1', text: 'agent recovered' }] } }
    })
    const root = mount(
      <ManageAgentsPanel
        lang="zh"
        team={TEAM_WITH_AGENT}
        capabilities={['agents']}
        readOnly={false}
        online={true}
        pollIntervalMs={10_000}
        onClose={() => {}}
        call={call}
      />
    )
    await waitFor(() => expect(byId(root, 'chat-sync-failed')).toBeTruthy())
    expect(byId(root, 'chat-sync-failed').textContent).toContain('同步失败，请重试')
    expect(root.querySelector('[data-testid="dsh-agent-empty"]')).toBeNull()
    expect(byId(root, 'chat-sync-retry').getAttribute('aria-label')).toBe('重试')
    fail = false
    byId(root, 'chat-sync-retry').click()
    await waitFor(() => expect(byId(root, 'dsh-agent-messages').textContent).toContain('agent recovered'))
    expect(root.querySelector('[data-testid="chat-sync-failed"]')).toBeNull()
  })

  it('chat-entry-cache-first-tab-switch-refresh：在途请求时切走页签再切回仍补发刷新，旧请求不吞新请求、同 Agent 不并发', async () => {
    const pending: { agentId: string; resolve: (value: PixelCallResult) => void }[] = []
    let active = 0
    let maxActive = 0
    ;(window as { dshPixel?: unknown }).dshPixel = { offlineReadCache: vi.fn(async () => ({ hit: false })) }
    const call = vi.fn((endpoint: string, payload: Record<string, unknown>): Promise<PixelCallResult> => {
      if (endpoint !== 'agent-chat') return Promise.resolve({ ok: true, value: {} })
      active += 1
      maxActive = Math.max(maxActive, active)
      return new Promise((resolve) => {
        pending.push({
          agentId: String(payload['agentId']),
          resolve: (value) => {
            active -= 1
            resolve(value)
          }
        })
      })
    })
    const root = mount(
      <ManageAgentsPanel
        lang="zh"
        team={TEAM_WITH_AGENT}
        capabilities={['agents']}
        readOnly={false}
        pollIntervalMs={100_000}
        onClose={() => {}}
        call={call}
      />
    )
    await flush()
    expect(pending.length).toBe(1)
    expect(pending[0]!.agentId).toBe('ag-1')
    expect(byId(root, 'chat-loading')).toBeTruthy()
    // 请求在途时切走页签再切回
    byId(root, 'tab-member-agents').click()
    await flush()
    byId(root, 'tab-dsh-agents').click()
    await flush()
    // 返回页签后首帧仍是加载态（不显示空态），不因旧请求的在途标记而卡住
    expect(byId(root, 'chat-loading')).toBeTruthy()
    expect(root.querySelector('[data-testid="dsh-agent-empty"]')).toBeNull()
    // 旧页签代际的请求返回：丢弃，不写当前状态；收尾时立即补发排队的刷新（不等下一次轮询）
    pending[0]!.resolve({ ok: true, value: { items: [{ id: 'old', text: 'old tab response' }] } })
    await waitFor(() => expect(pending.length).toBe(2))
    expect(maxActive).toBe(1)
    expect(byId(root, 'dsh-agent-messages').textContent).not.toContain('old tab response')
    // 补发的刷新返回：上屏并结束加载态
    pending[1]!.resolve({ ok: true, value: { items: [{ id: 'f1', text: 'returned fresh' }] } })
    await waitFor(() => expect(byId(root, 'dsh-agent-messages').textContent).toContain('returned fresh'))
    expect(byId(root, 'dsh-agent-messages').textContent).not.toContain('old tab response')
    expect(root.querySelector('[data-testid="chat-loading"]')).toBeNull()
    expect(root.querySelector('[data-testid="dsh-agent-empty"]')).toBeNull()
  })

  it('chat-entry-cache-first-empty-copy：DSH Agent 会话无消息空态显示「暂无消息」/ No messages yet，Agent 列表空态仍是「暂无 DSH Agent」', async () => {
    ;(window as { dshPixel?: unknown }).dshPixel = { offlineReadCache: vi.fn(async () => ({ hit: false })) }
    const call = vi.fn(async (endpoint: string): Promise<PixelCallResult> =>
      endpoint === 'agent-chat' ? { ok: true, value: { items: [] } } : { ok: true, value: {} }
    )
    const root = mount(
      <ManageAgentsPanel
        lang="zh"
        team={TEAM_WITH_AGENT}
        capabilities={['agents']}
        readOnly={false}
        pollIntervalMs={10_000}
        onClose={() => {}}
        call={call}
      />
    )
    await waitFor(() => expect(root.querySelector('[data-testid="dsh-agent-empty"]')).toBeTruthy())
    expect(byId(root, 'dsh-agent-empty').textContent).toContain('暂无消息')
    expect(byId(root, 'dsh-agent-empty').textContent).not.toContain('暂无 DSH Agent')
    render(null, root)
    root.remove()
    host = null

    const rootEn = mount(
      <ManageAgentsPanel
        lang="en"
        team={TEAM_WITH_AGENT}
        capabilities={['agents']}
        readOnly={false}
        pollIntervalMs={10_000}
        onClose={() => {}}
        call={call}
      />
    )
    await waitFor(() => expect(rootEn.querySelector('[data-testid="dsh-agent-empty"]')).toBeTruthy())
    expect(byId(rootEn, 'dsh-agent-empty').textContent).toContain('No messages')
    expect(byId(rootEn, 'dsh-agent-empty').textContent).not.toMatch(/[\u4e00-\u9fff]/)
    render(null, rootEn)
    rootEn.remove()
    host = null

    // Agent 列表为空的文案仍保留原样
    const emptyTeam = { bots: [], agents: [], work: { agents: {} } } as PixelTeamPayload
    const rootNoAgents = mount(
      <ManageAgentsPanel
        lang="zh"
        team={emptyTeam}
        capabilities={['agents']}
        readOnly={false}
        pollIntervalMs={10_000}
        onClose={() => {}}
        call={call}
      />
    )
    await flush()
    expect(byId(rootNoAgents, 'dsh-agents-empty').textContent).toContain('暂无 DSH Agent')
  })
})
