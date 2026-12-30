import { describe, expect, it, vi } from 'vitest'
import type { ApiResult } from './dsbot/api'
import type { ConnectionSnapshot } from './dsbot/connection'
import { IPC_WHITELIST } from './dsbot/ipc-whitelist.generated'
import type { IpcEvent } from './ipc'
import type { AvatarSaved, HarvestMark, PixelOfflineEnqueueItem, PixelOfflineEnqueueResult, PixelOfflineNewAttachment } from './pixel-channels'
import type { SpeedTestState } from './home/types'
import { PIXEL_CHANNELS, registerPixelIpc, validCall } from './pixel-ipc'
import type { PixelIpcDeps } from './pixel-ipc'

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
  const calls = {
    call: [] as [string, unknown][],
    retries: 0,
    settings: 0,
    marked: [] as string[],
    avatarSaved: [] as unknown[],
    avatarState: null as AvatarSaved | null,
    harvestedList: ['h-b', 'h-a'] as string[],
    harvestMarks: [] as HarvestMark[]
  }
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
      },
      getAvatarState: () => calls.avatarState,
      saveAvatarState: (state) => {
        calls.avatarSaved.push(state)
        calls.avatarState = state
        return true
      },
      getHarvested: () => calls.harvestedList,
      markHarvested: (mark) => {
        calls.harvestMarks.push(mark)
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
    expect(validCall('chat', { botId: 'b1' })).toBe(true)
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
      'session-question-answer',
      'session-question-dismiss',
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
      'stop-member-work',
      'stop-room-work',
      'resume-work',
      'cancel-work',
      'resume-room-pause',
      'mail-send-answer',
      'stage-image',
      'stage-file',
      'steer',
      'create-bot',
      'update-bot',
      'duplicate-bot',
      'delete-bot',
      'private-release',
      'set-main',
      'set-flags',
      'efforts',
      'presets',
      'models',
      'create-room',
      'update-room',
      'delete-room',
      'avatar',
      'avatar-library',
      'avatar-import',
      'avatar-delete',
      'folders',
      'folder-list',
      'folder-mkdir',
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

describe('嵌套负载的结构化放行（electron-office-chat-ops-wiring）', () => {
  it('session-question-answer 的 answers[] 与 answer-question 的 answer 按登记形态放行', () => {
    expect(validCall('session-question-answer', { sessionId: 's1', requestId: 'uq-1', answers: [{ id: 'q1', selected: ['Yes'] }] })).toBe(true)
    expect(
      validCall('session-question-answer', {
        sessionId: 's1',
        requestId: 'uq-1',
        answers: [
          { id: 'q1', selected: [], custom: 'free text' },
          { id: 'q2', selected: ['A', 'B'] }
        ]
      })
    ).toBe(true)
    expect(validCall('answer-question', { sessionId: 's1', questionId: 'q1', answer: { selected: ['Yes'] } })).toBe(true)
    expect(validCall('answer-question', { sessionId: 's1', questionId: 'q1', answer: { custom: 'note' } })).toBe(true)
  })

  it('形态不符的嵌套负载被拒：空数组、缺 id、未知键、嵌套过深、类型不符、字符串化的 answers', () => {
    expect(validCall('session-question-answer', { sessionId: 's1', requestId: 'uq-1', answers: [] })).toBe(false)
    expect(validCall('session-question-answer', { sessionId: 's1', requestId: 'uq-1', answers: [{ selected: ['Yes'] }] })).toBe(false)
    expect(validCall('session-question-answer', { sessionId: 's1', requestId: 'uq-1', answers: [{ id: 'q1', selected: 'Yes' }] })).toBe(false)
    expect(validCall('session-question-answer', { sessionId: 's1', requestId: 'uq-1', answers: [{ id: 'q1', selected: [{ label: 'Yes' }] }] })).toBe(false)
    expect(validCall('session-question-answer', { sessionId: 's1', requestId: 'uq-1', answers: [{ id: 'q1', selected: ['Yes'], scope: 'all' }] })).toBe(false)
    expect(validCall('session-question-answer', { sessionId: 's1', requestId: 'uq-1', answers: [{ id: 'q1', custom: 42 }] })).toBe(false)
    expect(validCall('session-question-answer', { sessionId: 's1', requestId: 'uq-1', answers: '[{"id":"q1"}]' })).toBe(false)
    expect(validCall('answer-question', { sessionId: 's1', questionId: 'q1', answer: 'Yes' })).toBe(false)
    expect(validCall('answer-question', { sessionId: 's1', questionId: 'q1', answer: {} })).toBe(false)
    expect(validCall('answer-question', { sessionId: 's1', questionId: 'q1', answer: { selected: ['Yes'], extra: 1 } })).toBe(false)
  })

  it('其他端点仍只放行原始值，常规 4096 上限对嵌套负载照常适用', () => {
    expect(validCall('mail-send-answer', { requestId: 'ml-1', choice: 'send' })).toBe(true)
    expect(validCall('mail-send-answer', { requestId: 'ml-1', choice: 'send', fields: { to: 'a@b.test' } })).toBe(false)
    expect(validCall('mail-send-answer', { id: 'ml-1', approve: true })).toBe(false)
    expect(validCall('computer-app-answer', { id: 'ask-1', answer: 'always' })).toBe(true)
    expect(validCall('computer-app-answer', { id: 'ask-1', choice: 'always' })).toBe(false)
    expect(validCall('approval-answer', { id: 'ap-1', choice: { v: 'allow' } })).toBe(false)
    expect(validCall('session-question-answer', { sessionId: 's1', requestId: 'uq-1', answers: [{ id: 'q1', custom: 'x'.repeat(4090) }] })).toBe(false)
  })

  it('本条补齐的 8 个端点与更正的键全部在白名单内，参数键逐项与 tech 登记一致', () => {
    const keys = (endpoint: string): readonly string[] | undefined => IPC_WHITELIST.find((e) => e.endpoint === endpoint)?.payloadKeys
    expect(keys('session-question-answer')).toEqual(['sessionId', 'requestId', 'answers'])
    expect(keys('session-question-dismiss')).toEqual(['sessionId', 'requestId'])
    expect(keys('stop-member-work')).toEqual(['roomId', 'botId'])
    expect(keys('stop-room-work')).toEqual(['roomId'])
    expect(keys('resume-work')).toEqual(['id'])
    expect(keys('cancel-work')).toEqual(['id', 'reason'])
    expect(keys('resume-room-pause')).toEqual(['roomId'])
    expect(keys('mail-send-answer')).toEqual(['requestId', 'choice'])
    // 登记负载是 computer-app-answer {id, answer}，不是 choice
    expect(keys('computer-app-answer')).toEqual(['id', 'answer'])
  })

  it('resume 与 recover-session 白名单收敛为 {botId}（对齐 tech 登记）：带 roomId / sessionId 被拒', () => {
    const keys = (endpoint: string): readonly string[] | undefined => IPC_WHITELIST.find((e) => e.endpoint === endpoint)?.payloadKeys
    expect(keys('resume')).toEqual(['botId'])
    expect(keys('recover-session')).toEqual(['botId'])
    expect(validCall('resume', { botId: 'bot-1' })).toBe(true)
    expect(validCall('resume', { botId: 'bot-1', roomId: 'room-1' })).toBe(false)
    expect(validCall('recover-session', { botId: 'bot-1' })).toBe(true)
    expect(validCall('recover-session', { botId: 'bot-1', sessionId: 'sess-1' })).toBe(false)
  })

  it('握手专用端点 state 与 hello 由 validCall 显式拒绝（electron-shell-ipc-hardening）', () => {
    expect(validCall('state', {})).toBe(false)
    expect(validCall('state', { since: 1 })).toBe(false)
    expect(validCall('hello', { api: 1 })).toBe(false)
    expect(validCall('hello', {})).toBe(false)
  })

  it('白名单调用收到 bot/stale：转交 onStale 并给页面 stale 标记（只发一次、不带服务端正文）', async () => {
    const handlers = new Map<string, (event: IpcEvent, ...args: unknown[]) => unknown>()
    const onStale = vi.fn()
    const call = vi.fn((_endpoint: string, _payload: Record<string, unknown>): Promise<ApiResult> => Promise.resolve({ ok: false, reason: 'refused', code: 'bot/stale' }))
    registerPixelIpc(
      { handle: (channel, listener) => handlers.set(channel, listener) },
      { allowedOrigins: ['app://local'], call, getSnapshot: () => SNAPSHOT, retry: () => {}, openSettings: () => {}, onStale }
    )
    const handler = handlers.get(PIXEL_CHANNELS.call) as (event: IpcEvent, ...args: unknown[]) => unknown
    await expect(handler(local, 'resume-work', { id: 'pw-gone' })).resolves.toEqual({ ok: false, reason: 'refused', error: 'DSH 拒绝了该请求', code: 'bot/stale', stale: true })
    expect(onStale).toHaveBeenCalledTimes(1)
    expect(call).toHaveBeenCalledTimes(1)
  })
})

describe('registerPixelIpc', () => {
  it('默认仅注册全部正式像素通道（不含测试专用 offlineSetSimulated）', () => {
    expect([...setup().handlers.keys()].sort()).toEqual(
      [
        PIXEL_CHANNELS.avatarGet,
        PIXEL_CHANNELS.avatarSave,
        PIXEL_CHANNELS.call,
        PIXEL_CHANNELS.fetchFile,
        PIXEL_CHANNELS.getSnapshot,
        PIXEL_CHANNELS.harvestGet,
        PIXEL_CHANNELS.harvestMark,
        PIXEL_CHANNELS.homeRetry,
        PIXEL_CHANNELS.homeRouteGet,
        PIXEL_CHANNELS.homeRouteSet,
        PIXEL_CHANNELS.homeSpeedTest,
        PIXEL_CHANNELS.markRead,
        PIXEL_CHANNELS.offlineClearAttachmentQueue,
        PIXEL_CHANNELS.offlineClearCache,
        PIXEL_CHANNELS.offlineEnqueue,
        PIXEL_CHANNELS.offlineListQueue,
        PIXEL_CHANNELS.offlineQueueUsage,
        PIXEL_CHANNELS.offlineReadCache,
        PIXEL_CHANNELS.offlineRemoveQueueItem,
        PIXEL_CHANNELS.offlineRetryQueueItem,
        PIXEL_CHANNELS.offlineSearch,
        PIXEL_CHANNELS.openSettings,
       PIXEL_CHANNELS.retry
      ].sort()
    )
  })

  it('仅在显式提供 offlineSetSimulated 时才注册测试离线模拟通道', () => {
    const handlers = new Map<string, (event: IpcEvent, ...args: unknown[]) => unknown>()
    const setSim = vi.fn(() => true)
    registerPixelIpc(
      { handle: (channel, listener) => handlers.set(channel, listener) },
      {
        allowedOrigins: ['app://local'],
        call: () => Promise.resolve({ ok: true, value: {} }),
        getSnapshot: () => SNAPSHOT,
        retry: () => {},
        openSettings: () => {},
        offlineSetSimulated: setSim
      }
    )
    expect(handlers.has(PIXEL_CHANNELS.offlineSetSimulated)).toBe(true)
    expect(handlers.get(PIXEL_CHANNELS.offlineSetSimulated)!(local, true)).toBe(true)
    expect(setSim).toHaveBeenCalledWith(true)
  })

  it('白名单调用转交主进程并返回值', async () => {
    const { calls, invoke } = setup()
    await expect(invoke(PIXEL_CHANNELS.call, local, 'update-check', {})).resolves.toEqual({ ok: true, value: { revision: 1 } })
    expect(calls.call).toEqual([['update-check', {}]])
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
    await expect(invoke(PIXEL_CHANNELS.call, local, 'update-check', {})).resolves.toEqual({ ok: false, reason: 'auth-expired', error: 'DSH 会话已失效' })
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

  it('avatarGet 0 参返回当前主机的保存值（没有为 null）；avatarSave 恰 1 参且严格形状，多余键、越界、非整数与非本地来源一律拒绝且不触发端点调用', () => {
    const { calls, invoke } = setup()
    expect(invoke(PIXEL_CHANNELS.avatarGet, local)).toBeNull()
    expect(invoke(PIXEL_CHANNELS.avatarSave, local, { cell: { x: 9, y: 7 }, roomId: 'session-room-1' })).toBe(true)
    expect(calls.avatarSaved).toEqual([{ cell: { x: 9, y: 7 }, roomId: 'session-room-1' }])
    expect(invoke(PIXEL_CHANNELS.avatarGet, local), '读回最近一次保存的状态').toEqual({ cell: { x: 9, y: 7 }, roomId: 'session-room-1' })
    expect(invoke(PIXEL_CHANNELS.avatarSave, local, { cell: { x: 0, y: 10000 }, roomId: null })).toBe(true)
    for (const bad of [
      null, 'x', {}, { cell: { x: 1, y: 2 } }, { cell: { x: 1, y: 2 }, roomId: null, extra: 1 }, { cell: { x: 1, y: 2 }, roomId: '' },
      { cell: { x: 1.5, y: 2 }, roomId: null }, { cell: { x: -1, y: 2 }, roomId: null }, { cell: { x: 1, y: 10001 }, roomId: null }
    ]) {
      expect(() => invoke(PIXEL_CHANNELS.avatarSave, local, bad), JSON.stringify(bad)).toThrow()
    }
    expect(() => invoke(PIXEL_CHANNELS.avatarSave, local)).toThrow()
    expect(() => invoke(PIXEL_CHANNELS.avatarSave, local, { cell: { x: 1, y: 2 }, roomId: null }, 'extra')).toThrow()
    expect(() => invoke(PIXEL_CHANNELS.avatarGet, local, 'unexpected')).toThrow()
    expect(() => invoke(PIXEL_CHANNELS.avatarGet, mainFrame('https://dsh.example.test/'))).toThrow()
    expect(() => invoke(PIXEL_CHANNELS.avatarSave, mainFrame('https://dsh.example.test/'), { cell: { x: 1, y: 2 }, roomId: null })).toThrow()
    expect(calls.avatarSaved).toHaveLength(2)
    expect(calls.call).toHaveLength(0)
  })

  it('harvestGet 0 参返回当前主机的已收获 id 数组（委托装配处）；harvestMark 恰 1 参且严格 {id, updatedAt}，非法形状、多余键、超长、负数、非整数与非本地来源一律拒绝且不委托，两者都不触发端点调用', () => {
    const { calls, invoke } = setup()
    expect(invoke(PIXEL_CHANNELS.harvestGet, local)).toEqual(['h-b', 'h-a'])
    expect(invoke(PIXEL_CHANNELS.harvestMark, local, { id: 'task-1', updatedAt: 1700000000000 })).toBe(true)
    expect(calls.harvestMarks).toEqual([{ id: 'task-1', updatedAt: 1700000000000 }])
    expect(() => invoke(PIXEL_CHANNELS.harvestGet, local, 'unexpected')).toThrow()
    expect(() => invoke(PIXEL_CHANNELS.harvestMark, local)).toThrow()
    expect(() => invoke(PIXEL_CHANNELS.harvestMark, local, { id: 'task-2', updatedAt: 1 }, 'extra')).toThrow()
    for (const bad of [
      null, 'x', [], {}, { id: 'a' }, { updatedAt: 1 }, { id: 'a', updatedAt: 1, extra: true }, { id: '', updatedAt: 1 },
      { id: 'x'.repeat(513), updatedAt: 1 }, { id: 'a', updatedAt: -1 }, { id: 'a', updatedAt: 1.5 }, { id: 'a', updatedAt: '1' },
      { id: 'a', updatedAt: Number.POSITIVE_INFINITY }, { id: 'a', updatedAt: Number.NaN }, { id: 7, updatedAt: 1 }
    ]) {
      expect(() => invoke(PIXEL_CHANNELS.harvestMark, local, bad), JSON.stringify(bad)).toThrow()
    }
    expect(() => invoke(PIXEL_CHANNELS.harvestGet, mainFrame('https://dsh.example.test/'))).toThrow()
    expect(() => invoke(PIXEL_CHANNELS.harvestMark, mainFrame('https://dsh.example.test/'), { id: 'a', updatedAt: 1 })).toThrow()
    expect(calls.harvestMarks).toEqual([{ id: 'task-1', updatedAt: 1700000000000 }])
    expect(calls.call).toHaveLength(0)
  })

  it('未提供收获 deps 时 harvestGet 返回空数组、harvestMark 以固定哨兵拒绝，不影响其它处理器', () => {
    const handlers = new Map<string, (event: IpcEvent, ...args: unknown[]) => unknown>()
    registerPixelIpc(
      { handle: (channel, listener) => handlers.set(channel, listener) },
      { allowedOrigins: ['app://local'], call: () => Promise.resolve({ ok: true, value: {} }), getSnapshot: () => SNAPSHOT, retry: () => {}, openSettings: () => {} }
    )
    const invoke = (channel: string, event: IpcEvent, ...args: unknown[]): unknown => {
      const handler = handlers.get(channel)
      if (handler === undefined) {
        throw new Error(`no handler ${channel}`)
      }
      return handler(event, ...args)
    }
    expect(invoke(PIXEL_CHANNELS.harvestGet, local)).toEqual([])
    expect(() => invoke(PIXEL_CHANNELS.harvestMark, local, { id: 'a', updatedAt: 1 })).toThrow()
    expect(invoke(PIXEL_CHANNELS.getSnapshot, local)).toEqual(SNAPSHOT)
  })

  it('仅透传 tech 登记的真实结构化 code，绝不透传未知 code 或原始 message', async () => {
    const known = setup({ ok: false, reason: 'refused', code: 'bot/refused' })
    await expect(known.invoke(PIXEL_CHANNELS.call, local, 'delete-bot', { id: 'b1' })).resolves.toEqual({
      ok: false,
      reason: 'refused',
      error: 'DSH 拒绝了该请求',
      code: 'bot/refused'
    })
    const unknown = setup({ ok: false, reason: 'refused', code: 'bot/custom-leaked' })
    await expect(unknown.invoke(PIXEL_CHANNELS.call, local, 'delete-bot', { id: 'b1' })).resolves.toEqual({
      ok: false,
      reason: 'refused',
      error: 'DSH 拒绝了该请求'
    })
  })
})

describe('getSnapshot 的 onGetSnapshot 回调（fix-initial-team-snapshot-race）', () => {
  // 团队订阅只推不拉：页面 effect 先 getSnapshot() 再注册 onTeam，主进程借这次请求补推团队快照，时序确定。
  function setupWithSnapshotHook(onGetSnapshot?: () => void) {
    const handlers = new Map<string, (event: IpcEvent, ...args: unknown[]) => unknown>()
    registerPixelIpc(
      { handle: (channel, listener) => handlers.set(channel, listener) },
      {
        allowedOrigins: ['app://local'],
        call: () => Promise.resolve({ ok: true, value: {} }),
        getSnapshot: () => SNAPSHOT,
        retry: () => {},
        openSettings: () => {},
        onGetSnapshot
      }
    )
    return (channel: string, event: IpcEvent, ...args: unknown[]): unknown => {
      const handler = handlers.get(channel)
      if (handler === undefined) {
        throw new Error(`no handler ${channel}`)
      }
      return handler(event, ...args)
    }
  }
  it('合法本地请求返回快照并触发回调恰一次', () => {
    const onGetSnapshot = vi.fn()
    const invoke = setupWithSnapshotHook(onGetSnapshot)
    expect(invoke(PIXEL_CHANNELS.getSnapshot, local)).toEqual(SNAPSHOT)
    expect(onGetSnapshot).toHaveBeenCalledTimes(1)
  })
  it('未提供回调时既有调用方行为不变', () => {
    const invoke = setupWithSnapshotHook()
    expect(invoke(PIXEL_CHANNELS.getSnapshot, local)).toEqual(SNAPSHOT)
  })
  it('非本地来源与参数个数不符被 guard 拒绝时不触发回调', () => {
    const onGetSnapshot = vi.fn()
    const invoke = setupWithSnapshotHook(onGetSnapshot)
    expect(() => invoke(PIXEL_CHANNELS.getSnapshot, mainFrame('https://dsh.example.test/'))).toThrow()
    expect(() => invoke(PIXEL_CHANNELS.getSnapshot, mainFrame('app://local/pixel.html'), 'extra')).toThrow()
    expect(onGetSnapshot).not.toHaveBeenCalled()
  })
})

describe('validCall（electron-office-manage-core-ui 边界约束）', () => {
  it('models 仅放行空负载 {}，带 route/provider/baseURL/api/key 任一键被拒', () => {
    expect(validCall('models', {})).toBe(true)
    expect(validCall('models', { route: 'claude' })).toBe(false)
    expect(validCall('models', { provider: 'openai' })).toBe(false)
    expect(validCall('models', { baseURL: 'https://api.example.test' })).toBe(false)
    expect(validCall('models', { api: 'openai-completions' })).toBe(false)
    expect(validCall('models', { key: 'sk-secret' })).toBe(false)
  })

  it('头像嵌套结构与 160,000 单张上限边界', () => {
    const img160k = 'data:image/png;base64,' + 'A'.repeat(160_000 - 'data:image/png;base64,'.length)
    const img160k1 = img160k + 'A'
    expect(validCall('avatar-import', { items: [{ name: 'a.png', image: img160k }] })).toBe(true)
    expect(validCall('avatar-import', { items: [{ name: 'a.png', image: img160k1 }] })).toBe(false)
    // avatar-import 每次限 1 张，items > 1 被拒
    expect(
      validCall('avatar-import', {
        items: [
          { name: 'a.png', image: 'data:image/png;base64,AA==' },
          { name: 'b.png', image: 'data:image/png;base64,BB==' }
        ]
      })
    ).toBe(false)
    // 大串塞进他键被拒
    expect(validCall('avatar-import', { items: [{ name: 'x'.repeat(5000), image: 'data:image/png;base64,AA==' }] })).toBe(false)
    expect(validCall('update-bot', { id: 'b1', name: 'x'.repeat(5000), avatar: { image: 'data:image/png;base64,AA==' } })).toBe(false)
    expect(validCall('update-bot', { id: 'b1', avatar: { shape: 'cat', image: img160k } })).toBe(true)
    expect(validCall('update-bot', { id: 'b1', avatar: { shape: 'cat' } })).toBe(false)
    expect(validCall('update-bot', { id: 'b1', avatar: { image: '' } })).toBe(false)
    expect(validCall('update-bot', { id: 'b1', avatar: { image: img160k1 } })).toBe(false)
    expect(validCall('update-bot', { id: 'b1', avatar: null })).toBe(true)
    // update-room avatar:null 放行，avatar:{image} 放行
    expect(validCall('update-room', { id: 'r1', avatar: null })).toBe(true)
    expect(validCall('update-room', { id: 'r1', avatar: { image: img160k } })).toBe(true)
    expect(validCall('update-room', { id: 'r1', avatar: { image: img160k1 } })).toBe(false)
    // create-bot avatar 只允许 {shape?}
    expect(validCall('create-bot', { name: 'Bot', avatar: { shape: 'fox' }, agentPreset: 'default' })).toBe(true)
    expect(validCall('create-bot', { name: 'Bot', avatar: { image: 'data:image/png;base64,AA==' } })).toBe(false)
    // 非头像端点 >4096 被拒
    expect(validCall('update-bot', { id: 'b1', instructions: 'x'.repeat(5000) })).toBe(false)
    // local-agent-add 仅 {name, command, args[]}，无 env
    expect(validCall('local-agent-add', { name: 'a', command: 'echo', args: ['hi'] })).toBe(true)
    expect(validCall('local-agent-add', { name: 'a', command: 'echo', args: [], env: { FOO: '1' } })).toBe(false)
    // memory-view 已删除 summarize 键，强制绝不触发模型
    expect(validCall('memory-view', { botId: 'b1' })).toBe(true)
    expect(validCall('memory-view', { botId: 'b1', summarize: true })).toBe(false)
  })

  it('browser-takeover / browser-give-back / browser-stop 成功后触发 onWriteSuccess 刷新 live.browserHolds', async () => {
    const handlers = new Map<string, (event: IpcEvent, ...args: unknown[]) => unknown>()
    const onWriteSuccess = vi.fn()
    registerPixelIpc(
      { handle: (channel, listener) => handlers.set(channel, listener) },
      {
        allowedOrigins: ['app://local'],
        call: async () => ({ ok: true, value: { ok: true } }),
        getSnapshot: () => SNAPSHOT,
        retry: () => {},
        openSettings: () => {},
        onWriteSuccess
      }
    )
    const callHandler = handlers.get(PIXEL_CHANNELS.call)!
    await callHandler(local, 'browser-takeover', { botId: 'b1' })
    await callHandler(local, 'browser-give-back', { botId: 'b1' })
    await callHandler(local, 'browser-stop', { botId: 'b1' })
    expect(onWriteSuccess).toHaveBeenCalledTimes(3)
    expect(onWriteSuccess.mock.calls.map(([ep]) => ep)).toEqual(['browser-takeover', 'browser-give-back', 'browser-stop'])
  })

  it('electron-office-settings-ui：secret-set 两种形态放行、每个嵌套键的未登记字段反例被拒、超限与非白名单大串被拒', () => {
    // secret-set 两种形态均放行
    expect(validCall('secret-set', { requestId: 'req-1', value: 'v1' })).toBe(true)
    expect(validCall('secret-set', { name: 'MY_KEY', value: 'v2', purpose: 'test', scope: 'team' })).toBe(true)

    // 每个嵌套键各测一个合法样本 + 一个塞入未登记字段的反例被拒
    expect(validCall('provider-add', { custom: true, provider: 'p1', name: 'P1', models: [{ id: 'm1', name: 'M1' }] })).toBe(true)
    expect(validCall('provider-add', { custom: true, provider: 'p1', models: [{ id: 'm1', unknownKey: 1 }] })).toBe(false)

    expect(validCall('provider-models-save', { provider: 'p1', models: [{ id: 'm1' }] })).toBe(true)
    expect(validCall('provider-models-save', { provider: 'p1', models: [{ id: 'm1', extraField: true }] })).toBe(false)

    expect(validCall('provider-save', { provider: 'p1', revision: 1, patch: { displayName: 'New' } })).toBe(true)
    expect(validCall('provider-save', { provider: 'p1', revision: 1, patch: { unknownPatchKey: 'x' } })).toBe(false)

    expect(validCall('capability-save', { name: 'mcp-a', kind: 'mcp', transport: 'stdio', command: 'echo', env: { K: 'V' }, headers: { H: 'V' } })).toBe(true)
    expect(validCall('capability-save', { name: 'mcp-a', kind: 'mcp', env: { K: 123 } })).toBe(false)
    expect(validCall('capability-save', { name: 'mcp-a', kind: 'mcp', headers: { H: { nested: 1 } } })).toBe(false)
    expect(validCall('capability-save', { name: 'sk-a', kind: 'skill', content: 'a'.repeat(10_000) })).toBe(true)
    expect(validCall('capability-save', { name: 'sk-a', kind: 'skill', content: 'a'.repeat(128 * 1024 + 1) })).toBe(false)
    // 大字符串塞进非白名单键（description）仍受 4096 限制被拒
    expect(validCall('capability-save', { name: 'sk-a', kind: 'skill', description: 'a'.repeat(4097) })).toBe(false)

    expect(validCall('im-add', { platform: 'feishu', botId: 'b1', fields: { token: 't1' } })).toBe(true)
    expect(validCall('im-add', { platform: 'feishu', botId: 'b1', fields: { token: 42 } })).toBe(false)
    expect(validCall('im-update', { id: 'i1', fields: { token: 't2' } })).toBe(true)
    expect(validCall('im-update', { id: 'i1', fields: { token: null } })).toBe(false)

    expect(validCall('schedule-create', { target: 'b1', title: 'T', prompt: 'P', when: { kind: 'daily', time: '09:00', timeZone: 'Asia/Shanghai' } })).toBe(true)
    expect(validCall('schedule-create', { target: 'b1', title: 'T', prompt: 'P', when: { kind: 'daily', hour: 9 } })).toBe(false)

    expect(validCall('connector-add', { name: 'c1', headers: { A: 'B' }, env: { E: '1' }, oauth: { clientId: 'cid' } })).toBe(true)
    expect(validCall('connector-add', { name: 'c1', oauth: { clientId: 'cid', badOAuthKey: 'x' } })).toBe(false)
    expect(validCall('connector-add', { name: 'c1', headers: { A: 1 } })).toBe(false)
    expect(validCall('connector-add', { name: 'c1', env: { E: true } })).toBe(false)

    expect(validCall('connector-import', { items: [{ source: 'claude-desktop', name: 'c1' }] })).toBe(true)
    expect(validCall('connector-import', { items: [{ source: 'claude-desktop', name: 'c1', url: 'https://example.test' }] })).toBe(false)

    expect(validCall('set-prefs', { memoryLimits: { group: 12000, bot: 8000, team: 4000 } })).toBe(true)
    expect(validCall('set-prefs', { memoryLimits: { unknownScope: 1000 } })).toBe(false)
    expect(validCall('set-prefs', { memoryLimits: { group: 12000.5 } })).toBe(false)
  })

  it('settings 写端点成功后触发 onWriteSuccess（schedule-* 与 diagnostics-clear 不触发）', async () => {
    const handlers = new Map<string, (event: IpcEvent, ...args: unknown[]) => unknown>()
    const onWriteSuccess = vi.fn()
    registerPixelIpc(
      { handle: (channel, listener) => handlers.set(channel, listener) },
      {
        allowedOrigins: ['app://local'],
        call: async () => ({ ok: true, value: { ok: true } }),
        getSnapshot: () => SNAPSHOT,
        retry: () => {},
        openSettings: () => {},
        onWriteSuccess
      }
    )
    const callHandler = handlers.get(PIXEL_CHANNELS.call)!
    await callHandler(local, 'set-prefs', { theme: 'mono' })
    await callHandler(local, 'capability-save', { name: 'sk-1', kind: 'skill', content: 'hi' })
    await callHandler(local, 'schedule-delete', { sessionId: 'sess-1', id: 's1' })
    await callHandler(local, 'diagnostics-clear', {})
    expect(onWriteSuccess.mock.calls.map(([ep]) => ep)).toEqual(['set-prefs', 'capability-save'])
  })
})

// [req:pixel-office#pixel-office-background-sync]（no-preload-surface-change）
describe('连接路线通道（home-route-manual-selection：preload 28→31 键）', () => {
  function routeSetup(saved = true) {
    const handlers = new Map<string, (event: IpcEvent, ...args: unknown[]) => unknown>()
    const calls = { call: 0, set: [] as string[], retries: 0 }
    const view = { route: '公网中转', preference: 'relay' as const, routeProblem: null, routeSelectable: true }
    registerPixelIpc(
      { handle: (channel, listener) => handlers.set(channel, listener) },
      {
        allowedOrigins: ['app://local'],
        call: () => (calls.call++, Promise.resolve({ ok: true, value: {} })),
        getSnapshot: () => SNAPSHOT,
        retry: () => {},
        openSettings: () => {},
        getHomeRoute: () => view,
        setHomeRoute: (preference) => (calls.set.push(preference), saved),
        retryHome: async () => void calls.retries++
      }
    )
    return { calls, view, invoke: (channel: string, event: IpcEvent, ...args: unknown[]) => handlers.get(channel)!(event, ...args) }
  }

  it('读取只含四个字段；设置只接受四个值；三者都不触发端点调用', async () => {
    const { calls, view, invoke } = routeSetup()
    expect(invoke(PIXEL_CHANNELS.homeRouteGet, local)).toEqual(view)
    for (const preference of ['auto', 'lan', 'relay', 'tailscale']) expect(invoke(PIXEL_CHANNELS.homeRouteSet, local, preference)).toBe(true)
    await invoke(PIXEL_CHANNELS.homeRetry, local)
    expect(calls).toEqual({ call: 0, set: ['auto', 'lan', 'relay', 'tailscale'], retries: 1 })
    expect(routeSetup(false).invoke(PIXEL_CHANNELS.homeRouteSet, local, 'lan'), '没有存下').toBe(false)
  })

  it('非法值、多余或缺少参数、非本地来源一律以固定哨兵拒绝，不委托', async () => {
    const { calls, invoke } = routeSetup()
    const rejected = '拒绝来自非本地页面或参数无效的请求'
    for (const args of [[], ['LAN'], [''], [null], [['lan']], [{ kind: 'lan' }], ['lan', 'relay']]) {
      expect(() => invoke(PIXEL_CHANNELS.homeRouteSet, local, ...args), JSON.stringify(args)).toThrow(rejected)
    }
    expect(() => invoke(PIXEL_CHANNELS.homeRouteGet, local, 'x')).toThrow(rejected)
    await expect(invoke(PIXEL_CHANNELS.homeRetry, local, 'x')).rejects.toThrow(rejected)
    const remote = mainFrame('https://dsh.example.test/')
    expect(() => invoke(PIXEL_CHANNELS.homeRouteGet, remote)).toThrow(rejected)
    expect(() => invoke(PIXEL_CHANNELS.homeRouteSet, remote, 'lan')).toThrow(rejected)
    await expect(invoke(PIXEL_CHANNELS.homeRetry, remote)).rejects.toThrow(rejected)
    expect(calls).toEqual({ call: 0, set: [], retries: 0 })
  })
})

// [req:pixel-office#pixel-office-background-sync]（home-speed-test-channel-controlled）
describe('连接路线测速通道（home-route-speed-test：preload 31→32 键）', () => {
  it('pixel home speed test action is validated and returns state without addresses', () => {
    const handlers = new Map<string, (event: IpcEvent, ...args: unknown[]) => unknown>()
    const actions: string[] = []
    let calls = 0
    const state: SpeedTestState = {
      phase: 'done',
      results: [
        { route: 'relay', ok: true, connectMs: 40, ttfbMs: 21, requests: 12, bytesPerResponse: 900, bytesPerSec: 45_000 },
        { route: 'lan', ok: false, reason: 'timeout' }
      ],
      fastest: 'relay',
      fastestTtfb: 'relay',
      cooldownMs: 30_000
    }
    const deps = {
      allowedOrigins: ['app://local'],
      call: () => (calls++, Promise.resolve({ ok: true as const, value: {} })),
      getSnapshot: () => SNAPSHOT,
      retry: () => {},
      openSettings: () => {}
    }
    const ipc = { handle: (channel: string, listener: (event: IpcEvent, ...args: unknown[]) => unknown) => void handlers.set(channel, listener) }
    registerPixelIpc(ipc, { ...deps, homeSpeedTest: (action) => (actions.push(action), state) })
    const run = handlers.get(PIXEL_CHANNELS.homeSpeedTest)!
    // 原样是主进程的测速状态，没有多出主机名、地址、证书或会话
    for (const action of ['start', 'cancel', 'status']) expect(run(local, action)).toStrictEqual(state)
    expect(actions).toEqual(['start', 'cancel', 'status'])

    const rejected = '拒绝来自非本地页面或参数无效的请求'
    for (const args of [[], ['START'], [''], ['toString'], [null], [0], [['start']], [{ action: 'start' }], ['start', 'lan']]) {
      expect(() => run(local, ...args), JSON.stringify(args)).toThrow(rejected)
    }
    expect(() => run(mainFrame('https://dsh.example.test/'), 'start')).toThrow(rejected)
    expect([actions.length, calls]).toEqual([3, 0])

    // 没有接上时是空状态
    registerPixelIpc(ipc, deps)
    expect(handlers.get(PIXEL_CHANNELS.homeSpeedTest)!(local, 'start')).toEqual({ phase: 'idle', results: [], fastest: null, fastestTtfb: null, cooldownMs: 0 })
  })
})

describe('离线优先本地通道（electron-offline-first：preload 23→28 键）', () => {
  const REJECTED_TEXT = '拒绝来自非本地页面或参数无效的请求'
  const ITEM = { localId: 'l1', targetId: 'b1', mode: 'chat' as const, requestId: 'r1', text: 'hi' }
  const DEFAULT_USAGE = { count: 0, maxCount: 200, attachmentBytes: 0, maxAttachmentBytes: 512 * 1024 * 1024 }
  const att = (data = 'aGVsbG8=', extra: Partial<PixelOfflineNewAttachment> = {}): PixelOfflineNewAttachment => ({
    kind: 'image',
    name: 'a.png',
    mediaType: 'image/png',
    data,
    ...extra
  })

  // 只带离线 deps 的装配：每个 deps 都是 vi.fn，便于断言「被调用 / 从不被调用」
  function setupOffline(overrides: Partial<PixelIpcDeps> = {}) {
    const handlers = new Map<string, (event: IpcEvent, ...args: unknown[]) => unknown>()
    const fns = {
      call: vi.fn(() => Promise.resolve({ ok: true as const, value: {} })),
      offlineEnqueue: vi.fn((_item: PixelOfflineEnqueueItem): PixelOfflineEnqueueResult => ({ ok: true })),
      offlineReadCache: vi.fn((_endpoint: string, payload: Record<string, unknown>) => ({ hit: true, value: { echo: payload } })),
      offlineQueueUsage: vi.fn(() => ({ count: 1, maxCount: 200, attachmentBytes: 3, maxAttachmentBytes: 512 * 1024 * 1024 })),
      offlineRemoveQueueItem: vi.fn(() => true),
      offlineRetryQueueItem: vi.fn(() => true),
      offlineClearAttachmentQueue: vi.fn(() => true)
    }
    registerPixelIpc(
      { handle: (channel, listener) => handlers.set(channel, listener) },
      {
        allowedOrigins: ['app://local'],
        call: fns.call,
        getSnapshot: () => SNAPSHOT,
        retry: () => {},
        openSettings: () => {},
        offlineEnqueue: fns.offlineEnqueue,
        offlineReadCache: fns.offlineReadCache,
        offlineQueueUsage: fns.offlineQueueUsage,
        offlineRemoveQueueItem: fns.offlineRemoveQueueItem,
        offlineRetryQueueItem: fns.offlineRetryQueueItem,
        offlineClearAttachmentQueue: fns.offlineClearAttachmentQueue,
        ...overrides
      }
    )
    const invoke = (channel: string, event: IpcEvent, ...args: unknown[]): unknown => {
      const handler = handlers.get(channel)
      if (handler === undefined) throw new Error(`no handler ${channel}`)
      return handler(event, ...args)
    }
    return { handlers, fns, invoke }
  }

  it('新增本地离线通道', () => {
    const { fns, invoke } = setupOffline()
    expect(invoke(PIXEL_CHANNELS.offlineReadCache, local, 'chat', { botId: 'b1' })).toEqual({ hit: true, value: { echo: { botId: 'b1' } } })
    expect(fns.offlineReadCache).toHaveBeenCalledWith('chat', { botId: 'b1' })
    expect(invoke(PIXEL_CHANNELS.offlineReadCache, local, 'image', { sessionId: 's1', attachmentId: 'a1' })).toMatchObject({ hit: true })
    expect(invoke(PIXEL_CHANNELS.offlineReadCache, local, 'room-chat', { roomId: 'r1' })).toMatchObject({ hit: true })
    expect(invoke(PIXEL_CHANNELS.offlineReadCache, local, 'agent-chat', { agentId: 'g1' })).toMatchObject({ hit: true })
    expect(invoke(PIXEL_CHANNELS.offlineQueueUsage, local)).toEqual({ count: 1, maxCount: 200, attachmentBytes: 3, maxAttachmentBytes: 512 * 1024 * 1024 })
    expect(invoke(PIXEL_CHANNELS.offlineRemoveQueueItem, local, 'l1')).toBe(true)
    expect(invoke(PIXEL_CHANNELS.offlineRetryQueueItem, local, 'l2')).toBe(true)
    expect(invoke(PIXEL_CHANNELS.offlineClearAttachmentQueue, local)).toBe(true)
    expect(fns.offlineRemoveQueueItem).toHaveBeenCalledWith('l1')
    expect(fns.offlineRetryQueueItem).toHaveBeenCalledWith('l2')
    expect(fns.offlineClearAttachmentQueue).toHaveBeenCalledTimes(1)
    // offlineEnqueue：带附件时原样转交；不带附件时不附加 attachments 键
    expect(invoke(PIXEL_CHANNELS.offlineEnqueue, local, { ...ITEM, attachments: [att()] })).toEqual({ ok: true })
    expect(fns.offlineEnqueue).toHaveBeenLastCalledWith({ ...ITEM, attachments: [att()] })
    expect(invoke(PIXEL_CHANNELS.offlineEnqueue, local, ITEM)).toEqual({ ok: true })
    expect(fns.offlineEnqueue).toHaveBeenLastCalledWith(ITEM)
    expect(Object.keys(fns.offlineEnqueue.mock.calls[1]![0])).toEqual(['localId', 'targetId', 'mode', 'requestId', 'text'])
    // 上限 / 本地失败按原样透传
    fns.offlineEnqueue.mockReturnValueOnce({ ok: false, reason: 'limit' })
    expect(invoke(PIXEL_CHANNELS.offlineEnqueue, local, ITEM)).toEqual({ ok: false, reason: 'limit' })
    // 全程不触发任何远端请求
    expect(fns.call).not.toHaveBeenCalled()
  })

  it('非法参数与不可信来源被拒', () => {
    const { fns, invoke } = setupOffline()
    const remote = mainFrame('https://dsh.example.test/')
    const channels: [string, unknown[]][] = [
      [PIXEL_CHANNELS.offlineReadCache, ['chat', {}]],
      [PIXEL_CHANNELS.offlineQueueUsage, []],
      [PIXEL_CHANNELS.offlineRemoveQueueItem, ['l1']],
      [PIXEL_CHANNELS.offlineRetryQueueItem, ['l1']],
      [PIXEL_CHANNELS.offlineClearAttachmentQueue, []],
      [PIXEL_CHANNELS.offlineEnqueue, [ITEM]]
    ]
    // 非本地来源、无 frame、参数个数不符：一律固定哨兵，deps 不被调用
    for (const [channel, args] of channels) {
      expect(() => invoke(channel, remote, ...args)).toThrow(REJECTED_TEXT)
      expect(() => invoke(channel, { senderFrame: null }, ...args)).toThrow(REJECTED_TEXT)
      expect(() => invoke(channel, local, ...args, 'extra')).toThrow(REJECTED_TEXT)
      // 带参通道缺参同样被拒（无参通道 0 参是合法调用）
      if (args.length > 0) expect(() => invoke(channel, local)).toThrow(REJECTED_TEXT)
    }
    // offlineReadCache：端点不在名单（含握手端点与写端点）、载荷非普通对象、载荷超长
    for (const bad of ['state', 'hello', 'send', 'run-stats', '']) {
      expect(() => invoke(PIXEL_CHANNELS.offlineReadCache, local, bad, {})).toThrow(REJECTED_TEXT)
    }
    expect(() => invoke(PIXEL_CHANNELS.offlineReadCache, local, 'chat', 'x')).toThrow(REJECTED_TEXT)
    expect(() => invoke(PIXEL_CHANNELS.offlineReadCache, local, 'chat', [1])).toThrow(REJECTED_TEXT)
    expect(() => invoke(PIXEL_CHANNELS.offlineReadCache, local, 'chat', null)).toThrow(REJECTED_TEXT)
    expect(() => invoke(PIXEL_CHANNELS.offlineReadCache, local, 'chat', { botId: 'x'.repeat(4096) })).toThrow(REJECTED_TEXT)
    // remove / retry：localId 为空、超长、非字符串
    for (const bad of ['', 'x'.repeat(513), 1, null, {}]) {
      expect(() => invoke(PIXEL_CHANNELS.offlineRemoveQueueItem, local, bad)).toThrow(REJECTED_TEXT)
      expect(() => invoke(PIXEL_CHANNELS.offlineRetryQueueItem, local, bad)).toThrow(REJECTED_TEXT)
    }
    // offlineEnqueue 原字段非法
    for (const bad of [{ ...ITEM, mode: 'group' }, { ...ITEM, localId: 1 }, { ...ITEM, text: null }, null]) {
      expect(() => invoke(PIXEL_CHANNELS.offlineEnqueue, local, bad)).toThrow(REJECTED_TEXT)
    }
    expect(fns.offlineReadCache).not.toHaveBeenCalled()
    expect(fns.offlineQueueUsage).not.toHaveBeenCalled()
    expect(fns.offlineRemoveQueueItem).not.toHaveBeenCalled()
    expect(fns.offlineRetryQueueItem).not.toHaveBeenCalled()
    expect(fns.offlineClearAttachmentQueue).not.toHaveBeenCalled()
    expect(fns.offlineEnqueue).not.toHaveBeenCalled()
    expect(fns.call).not.toHaveBeenCalled()

    // deps 缺失：读缓存未命中、占用为默认值、删除 / 重试 / 清除为 false、入队 error
    const bare = setupOffline({
      offlineEnqueue: undefined,
      offlineReadCache: undefined,
      offlineQueueUsage: undefined,
      offlineRemoveQueueItem: undefined,
      offlineRetryQueueItem: undefined,
      offlineClearAttachmentQueue: undefined
    })
    expect(bare.invoke(PIXEL_CHANNELS.offlineReadCache, local, 'chat', {})).toEqual({ hit: false })
    expect(bare.invoke(PIXEL_CHANNELS.offlineQueueUsage, local)).toEqual(DEFAULT_USAGE)
    expect(bare.invoke(PIXEL_CHANNELS.offlineRemoveQueueItem, local, 'l1')).toBe(false)
    expect(bare.invoke(PIXEL_CHANNELS.offlineRetryQueueItem, local, 'l1')).toBe(false)
    expect(bare.invoke(PIXEL_CHANNELS.offlineClearAttachmentQueue, local)).toBe(false)
    expect(bare.invoke(PIXEL_CHANNELS.offlineEnqueue, local, ITEM)).toEqual({ ok: false, reason: 'error' })
    // deps 抛错：同样不把异常漏给页面
    const throwing = setupOffline({
      offlineEnqueue: () => {
        throw new Error('disk full')
      },
      offlineReadCache: () => {
        throw new Error('boom')
      },
      offlineQueueUsage: () => {
        throw new Error('boom')
      },
      offlineRemoveQueueItem: () => {
        throw new Error('boom')
      },
      offlineRetryQueueItem: () => {
        throw new Error('boom')
      },
      offlineClearAttachmentQueue: () => {
        throw new Error('boom')
      }
    })
    expect(throwing.invoke(PIXEL_CHANNELS.offlineReadCache, local, 'chat', {})).toEqual({ hit: false })
    expect(throwing.invoke(PIXEL_CHANNELS.offlineQueueUsage, local)).toEqual(DEFAULT_USAGE)
    expect(throwing.invoke(PIXEL_CHANNELS.offlineRemoveQueueItem, local, 'l1')).toBe(false)
    expect(throwing.invoke(PIXEL_CHANNELS.offlineRetryQueueItem, local, 'l1')).toBe(false)
    expect(throwing.invoke(PIXEL_CHANNELS.offlineClearAttachmentQueue, local)).toBe(false)
    expect(throwing.invoke(PIXEL_CHANNELS.offlineEnqueue, local, ITEM)).toEqual({ ok: false, reason: 'error' })
  })

  it('附件超限被拒', () => {
    const { fns, invoke } = setupOffline()
    const MIB = 1024 * 1024
    const big = (chars: number): string => 'A'.repeat(chars)
    // 超过 5 个
    expect(() => invoke(PIXEL_CHANNELS.offlineEnqueue, local, { ...ITEM, attachments: Array.from({ length: 6 }, () => att()) })).toThrow(REJECTED_TEXT)
    // 单条超过 24 MiB
    expect(() => invoke(PIXEL_CHANNELS.offlineEnqueue, local, { ...ITEM, attachments: [att(big(24 * MIB + 4))] })).toThrow(REJECTED_TEXT)
    // 各条未超但总和超过 24 MiB
    expect(() => invoke(PIXEL_CHANNELS.offlineEnqueue, local, { ...ITEM, attachments: [att(big(16 * MIB)), att(big(9 * MIB))] })).toThrow(REJECTED_TEXT)
    // 形状非法：非数组、非对象项、kind 非法、多余键、name 空 / 超长、data 空 / 非 base64、mediaType 超长
    expect(() => invoke(PIXEL_CHANNELS.offlineEnqueue, local, { ...ITEM, attachments: 'x' })).toThrow(REJECTED_TEXT)
    expect(() => invoke(PIXEL_CHANNELS.offlineEnqueue, local, { ...ITEM, attachments: [null] })).toThrow(REJECTED_TEXT)
    expect(() => invoke(PIXEL_CHANNELS.offlineEnqueue, local, { ...ITEM, attachments: [att('aaaa', { kind: 'video' as unknown as 'image' })] })).toThrow(REJECTED_TEXT)
    expect(() => invoke(PIXEL_CHANNELS.offlineEnqueue, local, { ...ITEM, attachments: [{ ...att(), path: '/etc/passwd' }] })).toThrow(REJECTED_TEXT)
    expect(() => invoke(PIXEL_CHANNELS.offlineEnqueue, local, { ...ITEM, attachments: [att('aaaa', { name: '' })] })).toThrow(REJECTED_TEXT)
    expect(() => invoke(PIXEL_CHANNELS.offlineEnqueue, local, { ...ITEM, attachments: [att('aaaa', { name: 'x'.repeat(513) })] })).toThrow(REJECTED_TEXT)
    expect(() => invoke(PIXEL_CHANNELS.offlineEnqueue, local, { ...ITEM, attachments: [att('')] })).toThrow(REJECTED_TEXT)
    expect(() => invoke(PIXEL_CHANNELS.offlineEnqueue, local, { ...ITEM, attachments: [att('not base64!')] })).toThrow(REJECTED_TEXT)
    expect(() => invoke(PIXEL_CHANNELS.offlineEnqueue, local, { ...ITEM, attachments: [att('aaaa', { mediaType: 'x'.repeat(256) })] })).toThrow(REJECTED_TEXT)
    expect(fns.offlineEnqueue).not.toHaveBeenCalled()
    // 边界：单条恰 24 MiB、多条总和恰 24 MiB、恰 5 个均通过；file 类与无 mediaType 也通过
    expect(invoke(PIXEL_CHANNELS.offlineEnqueue, local, { ...ITEM, attachments: [att(big(24 * MIB))] })).toEqual({ ok: true })
    expect(
      invoke(PIXEL_CHANNELS.offlineEnqueue, local, {
        ...ITEM,
        attachments: [att(big(8 * MIB)), att(big(8 * MIB), { kind: 'file', name: 'b.bin' }), att(big(8 * MIB))]
      })
    ).toEqual({ ok: true })
    const five = Array.from({ length: 5 }, (_, i) => att('QUJD', { name: `f${i}.bin`, kind: 'file' }))
    const noMediaType = (({ mediaType: _drop, ...rest }) => rest)(five[0]!)
    expect(invoke(PIXEL_CHANNELS.offlineEnqueue, local, { ...ITEM, attachments: [...five.slice(0, 4), noMediaType] })).toEqual({ ok: true })
    expect(fns.offlineEnqueue).toHaveBeenCalledTimes(3)
  })
})
