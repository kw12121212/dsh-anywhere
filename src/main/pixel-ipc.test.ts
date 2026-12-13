import { describe, expect, it } from 'vitest'
import type { ApiResult } from './dsbot/api'
import type { ConnectionSnapshot } from './dsbot/connection'
import { IPC_WHITELIST } from './dsbot/ipc-whitelist.generated'
import type { IpcEvent } from './ipc'
import { PIXEL_CHANNELS, registerPixelIpc, validCall } from './pixel-ipc'

const mainFrame = (url: string): IpcEvent => ({ senderFrame: { url, parent: null } })
const local = mainFrame('app://local/pixel.html')

const SNAPSHOT: ConnectionSnapshot = {
  status: 'online',
  capabilityMode: 'declared',
  versionHint: null,
  counts: { bots: 1, rooms: 0, sections: 0, agents: 0 },
  revision: 1,
  lastEventAt: null
}

function setup(answer: ApiResult = { ok: true, value: { revision: 1 } }) {
  const handlers = new Map<string, (event: IpcEvent, ...args: unknown[]) => unknown>()
  const known = new Set(['r1', 'b1'])
  const calls = { call: [] as [string, unknown][], retries: 0, settings: 0, marked: [] as string[] }
  registerPixelIpc(
    { handle: (channel, listener) => handlers.set(channel, listener) },
    {
      allowedOrigins: ['app://local'],
      call: (endpoint, payload) => {
        calls.call.push([endpoint, payload])
        return Promise.resolve(answer)
      },
      getSnapshot: () => SNAPSHOT,
      retry: () => calls.retries++,
      openSettings: () => calls.settings++,
      markRead: (chatId) => {
        if (!known.has(chatId)) {
          return false
        }
        calls.marked.push(chatId)
        return true
      }
    }
  )
  const invoke = (channel: string, event: IpcEvent, ...args: unknown[]): unknown => {
    const handler = handlers.get(channel)
    if (handler === undefined) {
      throw new Error(`no handler ${channel}`)
    }
    return handler(event, ...args)
  }
  return { handlers, calls, invoke }
}

describe('validCall（dsbot-ipc-generated-whitelist）', () => {
  it('白名单内的可调用端点与允许的参数键通过', () => {
    expect(validCall('state', { since: 3, live: 'b:1' })).toBe(true)
    expect(validCall('hello', { api: [1] })).toBe(true)
    expect(validCall('update-check', {})).toBe(true)
  })

  it('未登记端点、SSE 端点、非字符串端点被拒', () => {
    expect(validCall('unregistered-endpoint', {})).toBe(false)
    expect(validCall('feed', {})).toBe(false)
    expect(validCall(42, {})).toBe(false)
  })

  it('chat 只收 botId/cursor/deliverables，send 不再收 roomId（fix-chat-sessionid-contract）', () => {
    expect(validCall('chat', { botId: 'b1' })).toBe(true)
    expect(validCall('chat', { botId: 'b1', cursor: 'c' })).toBe(true)
    expect(validCall('chat', { botId: 'b1', sessionId: 'b1' })).toBe(false)
    expect(validCall('send', { sessionId: 'r1', text: 'hi', requestId: 'q1' })).toBe(true)
    expect(validCall('send', { roomId: 'r1', text: 'hi', requestId: 'q1' })).toBe(false)
  })

  it('cursor/after 放行 0.4.7 真实形态的对象游标，其余形态仍拒（fix-chat-sessionid-contract）', () => {
    const tip = { boot: 'b', sessionId: 's', part: 2, seq: 10, roomSeq: 3, openCounts: { s: 1 } }
    expect(validCall('chat', { botId: 'b1', cursor: { part: 2, beforeSeq: 593 } })).toBe(true)
    expect(validCall('room-chat', { roomId: 'r1', cursor: { part: 0, beforeSeq: 12 } })).toBe(true)
    expect(validCall('room-chat', { roomId: 'r1', after: tip })).toBe(true)
    expect(validCall('room-chat', { roomId: 'r1', after: { ...tip, openCounts: {} } })).toBe(true)
    // 三层嵌套、非普通对象、对象数组、其他键传对象一律拒
    expect(validCall('room-chat', { roomId: 'r1', after: { a: { b: { c: 1 } } } })).toBe(false)
    expect(validCall('chat', { botId: 'b1', cursor: new Map([['part', 1]]) })).toBe(false)
    expect(validCall('chat', { botId: 'b1', cursor: Object.create({ part: 1 }) })).toBe(false)
    expect(validCall('chat', { botId: 'b1', cursor: [{ part: 1 }] })).toBe(false)
    expect(validCall('chat', { botId: { id: 'b1' } })).toBe(false)
    expect(validCall('chat', { botId: 'b1', cursor: { part: 1, junk: 'x'.repeat(5000) } })).toBe(false)
  })

  it('非普通对象参数、多余参数键、嵌套对象与超长参数被拒', () => {
    expect(validCall('state', null)).toBe(false)
    expect(validCall('state', [])).toBe(false)
    expect(validCall('state', new Map())).toBe(false)
    expect(validCall('state', { since: 1, cookie: 'x' })).toBe(false)
    expect(validCall('state', { since: { $gt: 1 } })).toBe(false)
    expect(validCall('hello', { api: [[1]] })).toBe(false)
    expect(validCall('state', { since: Number.NaN })).toBe(false)
    expect(validCall('state', { live: 'x'.repeat(5000) })).toBe(false)
    // stage-file / stage-image 允许 >4 KB 的 base64 负载
    expect(validCall('stage-file', { name: 'big.bin', data: 'A'.repeat(8000) })).toBe(true)
    expect(validCall('stage-image', { mediaType: 'image/png', data: 'A'.repeat(8000), name: 'big.png' })).toBe(true)
  })

  it('stage-* 负载上限恰为 24 MiB：等于上限通过，超出即被拒', () => {
    const LIMIT = 24 * 1024 * 1024
    // 精确压线：让序列化后的总长正好等于上限
    const overhead = JSON.stringify({ name: 'big.bin', data: '' }).length
    const atLimit = 'A'.repeat(LIMIT - overhead)
    expect(JSON.stringify({ name: 'big.bin', data: atLimit }).length).toBe(LIMIT)
    expect(validCall('stage-file', { name: 'big.bin', data: atLimit })).toBe(true)
    // 多 1 个字节即拒
    expect(validCall('stage-file', { name: 'big.bin', data: `${atLimit}A` })).toBe(false)
    // stage-image 同样受该上限约束
    const overLimit = 'A'.repeat(LIMIT + 64)
    expect(validCall('stage-image', { mediaType: 'image/png', data: overLimit, name: 'big.png' })).toBe(false)
  })

  it('白名单只来自生成文件，每项都有登记规则', () => {
    expect(IPC_WHITELIST.map((e) => e.endpoint)).toEqual([
      'hello',
      'update-check',
      'state',
      'feed',
      'chat',
      'room-chat',
      'send',
      'file-download',
      'image',
      'markdown-image',
      'new-part',
      'bot-new-part',
      'run-stats',
      'exchange',
      'room-progress',
      'room-todo',
      'task-note',
      'task-cancel',
      'side-new',
      'side-ask',
      'side-cancel',
      'side-close',
      'btw-delete',
      'answer-question',
      'dismiss-question',
      'view-reply',
      'dismiss-view',
      'approval-answer',
      'secret-set',
      'secret-allow',
      'secret-cancel',
      'connector-request-cancel',
      'learning-answer',
      'browser-give-back',
      'computer-app-answer',
      'computer-stop',
      'resume',
      'recover-session',
      'stage-image',
      'stage-file',
      'steer',
      'create-bot',
      'update-bot',
      'duplicate-bot',
      'delete-bot',
      'set-main',
      'set-flags',
      'efforts',
      'create-room',
      'update-room',
      'delete-room',
      'avatar-library',
      'avatar-import',
      'avatar-delete',
      'folders',
      'folder-list',
      'team-workspace',
      'add-agent',
      'agent-chat',
      'agent-session',
      'agent-archive',
      'agent-rename',
      'agent-adopt',
      'remove-agent',
      'stop-agent',
      'local-agents',
      'local-agent-refresh',
      'local-agent-models',
      'local-agent-add',
      'local-agent-update',
      'local-agent-remove',
      'memory-view',
      'memory-history',
      'memory-ask',
      'memory-add',
      'memory-edit',
      'memory-pin',
      'memory-move',
      'memory-layer',
      'memory-forget',
      'memory-restore',
      'memory-tidy-undo',
      'browser-frame',
      'browser-takeover',
      'browser-stop',
      'providers',
      'provider-key',
      'provider-add',
      'provider-models',
      'provider-models-save',
      'provider-detail',
      'provider-save',
      'provider-remove',
      'capability-save',
      'capability-delete',
      'capability-approve',
      'bot-capability',
      'im-add',
      'im-update',
      'im-remove',
      'im-pair',
      'im-unpair',
      'im-chat',
      'im-retry',
      'schedules',
      'schedule-create',
      'schedule-pause',
      'schedule-delete',
      'usage',
      'usage-summary',
      'secret-update',
      'secret-delete',
      'secret-store',
      'connector-connect',
      'connector-sign-in-code',
      'connector-set',
      'connector-add',
      'connector-remove',
      'connector-import-scan',
      'connector-import',
      'mail-account-add',
      'mail-account-remove',
      'mail-rule-set',
      'set-prefs',
      'section-save',
      'section-order',
      'section-delete',
      'update-install',
      'dsh-update-install',
      'repo-stars',
      'diagnostics',
      'diagnostics-log',
      'diagnostics-clear'
    ])
    for (const entry of IPC_WHITELIST) {
      expect(entry.rule).toMatch(/^[a-z0-9-]+$/)
    }
  })
})

describe('registerPixelIpc', () => {
  it('注册全部像素通道', () => {
    expect([...setup().handlers.keys()].sort()).toEqual(
      [
        PIXEL_CHANNELS.call,
        PIXEL_CHANNELS.fetchFile,
        PIXEL_CHANNELS.getSnapshot,
        PIXEL_CHANNELS.markRead,
        PIXEL_CHANNELS.openSettings,
        PIXEL_CHANNELS.retry
      ].sort()
    )
  })

  it('白名单调用转交主进程并返回值', async () => {
    const { calls, invoke } = setup()
    await expect(invoke(PIXEL_CHANNELS.call, local, 'state', { since: 1 })).resolves.toEqual({ ok: true, value: { revision: 1 } })
    expect(calls.call).toEqual([['state', { since: 1 }]])
  })

  it('未登记端点以固定哨兵拒绝且不发请求', async () => {
    const { calls, invoke } = setup()
    await expect(invoke(PIXEL_CHANNELS.call, local, 'unregistered-endpoint', { text: 'hi' })).resolves.toEqual({
      ok: false,
      reason: 'not-allowed',
      error: '该调用不在允许范围内'
    })
    expect(calls.call).toHaveLength(0)
  })

  it('失败结果只带原因与固定文本', async () => {
    const { invoke } = setup({ ok: false, reason: 'auth-expired' })
    await expect(invoke(PIXEL_CHANNELS.call, local, 'hello', {})).resolves.toEqual({ ok: false, reason: 'auth-expired', error: 'DSH 会话已失效' })
  })

  it('非本地来源、子 frame 与参数个数不符被拒', async () => {
    const { calls, invoke } = setup()
    await expect(invoke(PIXEL_CHANNELS.call, mainFrame('https://dsh.example.test/'), 'state', {})).rejects.toThrow()
    await expect(invoke(PIXEL_CHANNELS.call, { senderFrame: { url: 'app://local/pixel.html', parent: {} } }, 'state', {})).rejects.toThrow()
    await expect(invoke(PIXEL_CHANNELS.call, local, 'state')).rejects.toThrow()
    expect(() => invoke(PIXEL_CHANNELS.getSnapshot, mainFrame('https://dsh.example.test/'))).toThrow()
    expect(() => invoke(PIXEL_CHANNELS.retry, local, 'x')).toThrow()
    expect(() => invoke(PIXEL_CHANNELS.openSettings, { senderFrame: null })).toThrow()
    expect(calls.call).toHaveLength(0)
    expect(calls.retries).toBe(0)
    expect(calls.settings).toBe(0)
  })

  it('快照、重试与打开设置', () => {
    const { calls, invoke } = setup()
    expect(invoke(PIXEL_CHANNELS.getSnapshot, local)).toEqual(SNAPSHOT)
    invoke(PIXEL_CHANNELS.retry, local)
    invoke(PIXEL_CHANNELS.openSettings, local)
    expect(calls).toMatchObject({ retries: 1, settings: 1 })
  })

  it('markRead 只接受已知 chatId，未知/非法参数与非本地来源一律拒绝且不触发端点调用', () => {
    const { calls, invoke } = setup()
    invoke(PIXEL_CHANNELS.markRead, local, 'r1')
    invoke(PIXEL_CHANNELS.markRead, local, 'r1')
    expect(calls.marked).toEqual(['r1', 'r1'])
    expect(calls.call).toHaveLength(0)

    expect(() => invoke(PIXEL_CHANNELS.markRead, local, 'unknown-room')).toThrow()
    expect(() => invoke(PIXEL_CHANNELS.markRead, local, '')).toThrow()
    expect(() => invoke(PIXEL_CHANNELS.markRead, local, 123)).toThrow()
    expect(() => invoke(PIXEL_CHANNELS.markRead, local, 'r1', 'extra')).toThrow()
    expect(() => invoke(PIXEL_CHANNELS.markRead, mainFrame('https://dsh.example.test/'), 'r1')).toThrow()
    expect(calls.marked).toEqual(['r1', 'r1'])
    expect(calls.call).toHaveLength(0)
  })
})
