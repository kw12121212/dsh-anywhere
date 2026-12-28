// @vitest-environment happy-dom
import { render } from 'preact'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PixelCallResult } from '../../main/pixel-channels'
import type { PixelTeamPayload } from './env'
import { formatManageError } from './i18n'
import { ManageBotsPanel } from './ManageBotsPanel'
const WAIT_FOR_TIMEOUT_MS = 5_000
// vi.waitFor 默认只等 1 秒（本套测试单用例预算 15 秒）：统一显式 5 秒预算，慢机器/高负载下不因默认值假红；调用处传的 options 可覆盖。
function waitFor<T>(callback: () => T | Promise<T>, options?: { timeout?: number; interval?: number }): Promise<T> {
  return vi.waitFor(callback, { timeout: WAIT_FOR_TIMEOUT_MS, ...options })
}

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 15))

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

// 等到带 data-testid 的节点出现（每 10ms 重试，超时抛出最后一次的错误）：
// 依赖异步返回才渲染的节点不能靠固定 sleep 后同步查 DOM——coverage 插桩加并发时 sleep 到点往往还没渲染
async function waitForId(root: HTMLElement, id: string, timeoutMs = 2000): Promise<HTMLElement> {
  const deadline = Date.now() + timeoutMs
  let last: Error = new Error(`missing testid ${id}`)
  while (true) {
    try {
      return byId(root, id)
    } catch (e) {
      last = e as Error
    }
    if (Date.now() >= deadline) throw last
    await new Promise((r) => setTimeout(r, 10))
  }
}

const TEAM: PixelTeamPayload = {
  bots: [
    { id: 'bot-1', name: 'Alice', role: 'Dev', color: 'blue', main: true, model: 'deepseek/chat' },
    { id: 'bot-2', name: 'Bob', role: 'QA', color: 'green' },
    { id: 'bot-priv', name: 'SecretBot', private: true }
  ],
  rooms: [
    { id: 'room-1', name: 'Alpha', members: ['bot-1', 'bot-2'], admin: 'bot-1', mode: 'admin', notice: 'hello' }
  ],
  models: [{ ref: 'deepseek/chat', name: 'DeepSeek Chat' }],
  permissions: { options: [{ value: 'workspace-write', name: 'Workspace Write' }], defaultPreset: 'workspace-write' }
}

function makeCall(overrides: Record<string, (p: Record<string, unknown>) => Promise<PixelCallResult> | PixelCallResult> = {}) {
  const calls: { endpoint: string; payload: Record<string, unknown> }[] = []
  const call = vi.fn(async (endpoint: string, payload: Record<string, unknown>): Promise<PixelCallResult> => {
    calls.push({ endpoint, payload })
    if (overrides[endpoint]) return overrides[endpoint](payload)
    if (endpoint === 'presets') return { ok: true, value: { presets: [{ id: 'p1', name: 'Preset 1' }] } }
    if (endpoint === 'folders') return { ok: true, value: { picker: 'browse', team: '/tmp', folders: [] } }
    if (endpoint === 'folder-list') return { ok: true, value: { path: '/tmp', parent: '/', entries: [{ name: 'sub', path: '/tmp/sub', hidden: false }] } }
    if (endpoint === 'avatar-library') return { ok: true, value: { items: [], total: 0, next: 0 } }
    return { ok: true, value: { id: 'new-1' } }
  })
  return { call, calls }
}

describe('ManageBotsPanel', () => {
  it('本地预校验重名与群成员 2-12，拦截时不发请求', async () => {
    const { call, calls } = makeCall()
    const root = mount(<ManageBotsPanel lang="zh" team={TEAM} readOnly={false} onClose={() => {}} call={call} />)
    await flush()

    byId(root, 'new-bot-btn').click()
    await flush()
    const nameInput = byId(root, 'bot-name-input') as HTMLInputElement
    nameInput.value = 'alice'
    nameInput.dispatchEvent(new Event('input', { bubbles: true }))
    await flush()
    byId(root, 'bot-form-submit').click()
    await flush()
    expect(byId(root, 'manage-bots-error').textContent).toContain('名称已存在')
    expect(calls.filter((c) => c.endpoint === 'create-bot')).toHaveLength(0)

    byId(root, 'tab-groups').click()
    await flush()
    byId(root, 'new-group-btn').click()
    await flush()
    byId(root, 'group-member-bot-1').click()
    await flush()
    byId(root, 'group-form-submit').click()
    await flush()
    expect(byId(root, 'manage-bots-error').textContent).toContain('2 至 12')
    expect(calls.filter((c) => c.endpoint === 'create-room')).toHaveLength(0)
  })

  it('在途防重：连续点击提交只发 1 次请求，且切走页签后不触发跳转', async () => {
    let resolveCreate!: (res: PixelCallResult) => void
    const { call, calls } = makeCall({
      'create-bot': () => new Promise<PixelCallResult>((r) => { resolveCreate = r })
    })
    const onNav = vi.fn()
    const root = mount(<ManageBotsPanel lang="zh" team={TEAM} readOnly={false} onClose={() => {}} onNavigateTarget={onNav} call={call} />)
    await flush()

    byId(root, 'new-bot-btn').click()
    await flush()
    const nameInput = byId(root, 'bot-name-input') as HTMLInputElement
    nameInput.value = 'Charlie'
    nameInput.dispatchEvent(new Event('input', { bubbles: true }))
    await flush()
    byId(root, 'bot-form-submit').click()
    byId(root, 'bot-form-submit').click()
    await flush()
    expect(calls.filter((c) => c.endpoint === 'create-bot')).toHaveLength(1)

    // 切走到群聊页签后再完成，不应触发跳转，且渲染层不自发 state
    byId(root, 'tab-groups').click()
    await flush()
    resolveCreate({ ok: true, value: { id: 'bot-new' } })
    await flush()
    expect(calls.some((c) => c.endpoint === 'state')).toBe(false)
    expect(onNav).not.toHaveBeenCalled()
  })

  it('private-release 与 avatar-delete 两个不可逆操作均需二次确认：取消不发请求，确认才发', async () => {
    const teamWithArchive: PixelTeamPayload = {
      ...TEAM,
      privateArchives: [{ id: 'pa-1', name: 'OldPrivate' }]
    }
    const { call, calls } = makeCall({
      // 头像库异步返回有延迟（≥80ms，大于一次 flush 的 15ms）：固定 sleep 后同步查 DOM 等不到头像行
      'avatar-library': async (): Promise<PixelCallResult> => {
        await new Promise((r) => setTimeout(r, 80))
        return {
          ok: true,
          value: { items: [{ id: 'av-1', name: 'pic.png', image: 'data:image/png;base64,AA==' }], total: 1, next: 1 }
        }
      }
    })
    const root = mount(<ManageBotsPanel lang="zh" team={teamWithArchive} readOnly={false} onClose={() => {}} call={call} />)
    await flush()

    // private-release：取消不发，确认才发
    byId(root, 'private-release-pa-1').click()
    await flush()
    byId(root, 'manage-bots-confirm-cancel').click()
    await flush()
    expect(calls.filter((c) => c.endpoint === 'private-release')).toHaveLength(0)

    byId(root, 'private-release-pa-1').click()
    await flush()
    byId(root, 'manage-bots-confirm-ok').click()
    await flush()
    expect(calls.filter((c) => c.endpoint === 'private-release')).toEqual([{ endpoint: 'private-release', payload: { id: 'pa-1' } }])

    // avatar-delete：取消不发，确认才发
    byId(root, 'tab-avatars').click()
    // 头像行要等 avatar-library 异步返回才渲染：等到它出现再点
    await waitForId(root, 'avatar-delete-av-1')
    byId(root, 'avatar-delete-av-1').click()
    await flush()
    byId(root, 'manage-bots-confirm-cancel').click()
    await flush()
    expect(calls.filter((c) => c.endpoint === 'avatar-delete')).toHaveLength(0)

    byId(root, 'avatar-delete-av-1').click()
    await flush()
    byId(root, 'manage-bots-confirm-ok').click()
    await flush()
    expect(calls.filter((c) => c.endpoint === 'avatar-delete')).toEqual([{ endpoint: 'avatar-delete', payload: { id: 'av-1' } }])
  })

  it('无 room-avatars 能力时隐藏群头像入口；folders.picker 非 browse 时隐藏文件夹页签且从不调 folder-pick', async () => {
    const { call, calls } = makeCall({
      folders: () => ({ ok: true, value: { picker: 'native', team: '/tmp', folders: [] } })
    })
    const root = mount(<ManageBotsPanel lang="zh" team={TEAM} capabilities={[]} readOnly={false} onClose={() => {}} call={call} />)
    await flush()
    // folders 在挂载后的 effect 里发起，固定 sleep 到点时可能还没发出：等它出现
    await waitFor(() => expect(calls.some((c) => c.endpoint === 'folders')).toBe(true))
    expect(root.querySelector('[data-testid="tab-folders"]')).toBeNull()
    expect(calls.some((c) => c.endpoint === 'folder-pick')).toBe(false)

    byId(root, 'tab-groups').click()
    await flush()
    expect(root.querySelector('[data-testid="group-clear-avatar-room-1"]')).toBeNull()

    byId(root, 'tab-avatars').click()
    await flush()
    expect(root.querySelector('[data-testid="avatar-target-group"]')).toBeNull()
  })

  it('只读宿主禁用写入口，且真实 code 映射双语错误不回显原始 message', async () => {
    const { call } = makeCall()
    const root = mount(<ManageBotsPanel lang="en" team={TEAM} readOnly={true} onClose={() => {}} call={call} />)
    await flush()
    expect((byId(root, 'new-bot-btn') as HTMLButtonElement).disabled).toBe(true)
    expect(byId(root, 'manage-bots-panel').textContent).not.toMatch(/[\u4e00-\u9fff]/)

    expect(formatManageError('zh', { code: 'bot/invalid', reason: 'refused' })).toBe('参数无效，请检查输入')
    expect(formatManageError('zh', { code: 'bot/internal', reason: 'refused' })).toBe('服务发生内部错误，请稍后重试')
    expect(formatManageError('en', { code: 'bot/refused', reason: 'refused' })).toBe('Action refused by remote')
  })

  it('set-main 确认框在有现任 Main Bot 时点名并传 replace: true；无现任时不传 replace（electron-shell-ipc-hardening）', async () => {
    const { call: call1, calls: calls1 } = makeCall()
    const root1 = mount(<ManageBotsPanel lang="zh" team={TEAM} readOnly={false} onClose={() => {}} call={call1} />)
    await flush()
    byId(root1, 'bot-set-main-bot-2').click()
    await flush()
    const confirmText1 = byId(root1, 'manage-bots-confirm').textContent ?? ''
    expect(confirmText1).toContain('Alice')
    byId(root1, 'manage-bots-confirm-ok').click()
    await flush()
    expect(calls1.filter((c) => c.endpoint === 'set-main')).toEqual([
      { endpoint: 'set-main', payload: { id: 'bot-2', main: true, replace: true } }
    ])

    const noMainTeam: PixelTeamPayload = {
      ...TEAM,
      bots: (TEAM.bots as Array<Record<string, unknown>>).map((b) => ({ ...b, main: false }))
    }
    const { call: call2, calls: calls2 } = makeCall()
    const root2 = mount(<ManageBotsPanel lang="zh" team={noMainTeam} readOnly={false} onClose={() => {}} call={call2} />)
    await flush()
    byId(root2, 'bot-set-main-bot-2').click()
    await flush()
    const confirmText2 = byId(root2, 'manage-bots-confirm').textContent ?? ''
    expect(confirmText2).not.toContain('替换现任')
    byId(root2, 'manage-bots-confirm-ok').click()
    await flush()
    expect(calls2.filter((c) => c.endpoint === 'set-main')).toEqual([
      { endpoint: 'set-main', payload: { id: 'bot-2', main: true } }
    ])

    // 真实 DS-Bot 0.4.7 形态：bots[] 无 .main 字段，主 Bot 来自顶层 mainBotIds / mainBotId（含英文文案）
    const realShapeTeam: PixelTeamPayload = {
      ...TEAM,
      mainBotId: 'bot-1',
      mainBotIds: ['bot-1'],
      bots: [
        { id: 'bot-1', name: 'Alice', role: 'Dev', color: 'blue', model: 'deepseek/chat' },
        { id: 'bot-2', name: 'Bob', role: 'QA', color: 'green' }
      ]
    }
    const { call: call3, calls: calls3 } = makeCall()
    const root3 = mount(<ManageBotsPanel lang="en" team={realShapeTeam} readOnly={false} onClose={() => {}} call={call3} />)
    await flush()
    expect(byId(root3, 'bot-row-bot-1').textContent).toContain('★')
    expect(root3.querySelector('[data-testid="bot-set-main-bot-1"]')).toBeNull()
    byId(root3, 'bot-set-main-bot-2').click()
    await flush()
    const confirmText3 = byId(root3, 'manage-bots-confirm').textContent ?? ''
    expect(confirmText3).toContain('Alice')
    expect(confirmText3).toContain('replace')
    byId(root3, 'manage-bots-confirm-ok').click()
    await flush()
    expect(calls3.filter((c) => c.endpoint === 'set-main')).toEqual([
      { endpoint: 'set-main', payload: { id: 'bot-2', main: true, replace: true } }
    ])
  })
})
