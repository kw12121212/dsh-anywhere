import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openOfflineStore, type NewQueuedAttachment } from './pixel-offline'
import {
  conversationTargets,
  createNetworkPowerObserver,
  createOriginChangeTracker,
  imageTargetsOf,
  PrefetchScheduler,
  readCachedTeam,
  sendQueuedItem,
  type PrefetchTarget
} from './pixel-sync'

// 手动时钟：注入的 setTimeout 只登记到期时刻，测试用 advance(ms) 推进虚拟时间并执行到期回调；
// 调度器的 run 是异步的，每次推进后 await settle() 让 microtask 跑完。
type Handle = ReturnType<typeof setTimeout>

function manualClock(start = 1_000_000) {
  let now = start
  let seq = 1
  const pending = new Map<number, { at: number; fn: () => void }>()
  return {
    now: () => now,
    setTimeout: (fn: () => void, ms: number): Handle => {
      const id = seq++
      pending.set(id, { at: now + ms, fn })
      return id as unknown as Handle
    },
    clearTimeout: (handle: Handle) => {
      pending.delete(handle as unknown as number)
    },
    advance(ms: number) {
      const target = now + ms
      for (;;) {
        const due = [...pending.entries()].filter(([, t]) => t.at <= target).sort((a, b) => a[1].at - b[1].at)[0]
        if (due === undefined) break
        pending.delete(due[0])
        now = Math.max(now, due[1].at)
        due[1].fn()
      }
      now = target
    },
    pendingCount: () => pending.size
  }
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 60; i += 1) await Promise.resolve()
}

const chat = (id: string): PrefetchTarget => ({ endpoint: 'chat', key: id, payload: { botId: id } })
const ORIGIN_A = 'https://a.example'
const ORIGIN_B = 'https://b.example'
const ORIGIN_C = 'https://c.example'

const dirs: string[] = []
function tempStore() {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-pixel-sync-'))
  dirs.push(dir)
  return openOfflineStore(join(dir, 'pixel-offline.db'))
}
const attachment = (bytes: number): NewQueuedAttachment => {
  const data = new Uint8Array(bytes)
  for (let i = 0; i < bytes; i += 1) data[i] = (i * 13 + bytes) % 251
  return { kind: 'image', name: `file-${bytes}.png`, mediaType: 'image/png', data }
}

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true })
})

describe('主进程同步管线（electron-offline-first）', () => {
  it('全部会话目标列表', () => {
    const state = {
      bots: [{ id: 'bot-1' }, { name: 'no id' }, { id: '' }, null, { id: 'bot-2' }],
      rooms: [{ id: 'room-1' }, { id: 'room-1' }, 'x'],
      agents: [{ id: 'agent-1' }]
    }
    expect(conversationTargets(state)).toEqual([
      { endpoint: 'chat', key: 'bot-1', payload: { botId: 'bot-1' } },
      { endpoint: 'chat', key: 'bot-2', payload: { botId: 'bot-2' } },
      { endpoint: 'room-chat', key: 'room-1', payload: { roomId: 'room-1' } },
      { endpoint: 'agent-chat', key: 'agent-1', payload: { agentId: 'agent-1' } }
    ])
    // 缺字段 / 非数组 / 非对象都不产生目标；同 id 不同端点是不同目标
    expect(conversationTargets({ bots: 'x', rooms: null })).toEqual([])
    expect(conversationTargets(null)).toEqual([])
    expect(conversationTargets({ bots: [{ id: 'same' }], rooms: [{ id: 'same' }] })).toEqual([
      { endpoint: 'chat', key: 'same', payload: { botId: 'same' } },
      { endpoint: 'room-chat', key: 'same', payload: { roomId: 'same' } }
    ])
  })

  it('预取限流并发1与间隔200ms', async () => {
    const clock = manualClock()
    const t0 = clock.now()
    const started: number[] = []
    let running = 0
    let maxRunning = 0
    const sched = new PrefetchScheduler({
      run: async () => {
        running += 1
        maxRunning = Math.max(maxRunning, running)
        started.push(clock.now())
        for (let i = 0; i < 3; i += 1) await Promise.resolve()
        running -= 1
        return 'ok'
      },
      now: clock.now,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout
    })
    sched.schedule([chat('a')])
    await settle()
    expect(started).toEqual([t0])
    expect(sched.isIdle()).toBe(true)
    // 追加目标不清空已有队列
    sched.schedule([chat('b'), chat('c')])
    await settle()
    expect(started).toHaveLength(1)
    // 相邻启动间隔 ≥ 200ms：199ms 时未启动，200ms 时启动
    clock.advance(199)
    await settle()
    expect(started).toHaveLength(1)
    clock.advance(1)
    await settle()
    expect(started).toHaveLength(2)
    clock.advance(199)
    await settle()
    expect(started).toHaveLength(2)
    clock.advance(1)
    await settle()
    expect(started).toHaveLength(3)
    expect(maxRunning).toBe(1)
    expect(started[1]! - started[0]!).toBeGreaterThanOrEqual(200)
    expect(started[2]! - started[1]!).toBeGreaterThanOrEqual(200)
    expect(sched.isIdle()).toBe(true)
    expect(clock.pendingCount()).toBe(0)
    // 同一批里重复的目标只执行一次（已完成的目标再次 schedule 会重新预取，供恢复在线时重新安排）
    sched.schedule([chat('d'), chat('d')])
    clock.advance(1000)
    await settle()
    expect(started).toHaveLength(4)
  })

  it('预取退避重试与新会话补预取', async () => {
    const clock = manualClock()
    const t0 = clock.now()
    const attempts = new Map<string, number>()
    let releaseX: (() => void) | null = null
    const sched = new PrefetchScheduler({
      run: async (t) => {
        const n = (attempts.get(t.key) ?? 0) + 1
        attempts.set(t.key, n)
        if (t.key === 'x') {
          await new Promise<void>((resolve) => {
            releaseX = resolve
          })
          return 'ok'
        }
        return t.key === 'y' ? 'ok' : t.key === 'flaky' ? (n < 3 ? 'retry' : 'ok') : 'retry'
      },
      now: clock.now,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout
    })
    sched.schedule([chat('flaky'), chat('doomed')])
    await settle()
    // flaky 第 1 次 retry → 退避 1s 后再试；doomed 受 200ms 间隔限制
    expect([...attempts]).toEqual([['flaky', 1]])
    clock.advance(200)
    await settle()
    expect([...attempts]).toEqual([['flaky', 1], ['doomed', 1]])
    // 退避未到（t0+999）不重试
    clock.advance(799)
    await settle()
    expect(attempts.get('flaky')).toBe(1)
    // t0+1000：flaky 第 2 次 retry → 退避 2s
    clock.advance(1)
    await settle()
    expect(attempts.get('flaky')).toBe(2)
    // t0+1200：doomed 第 2 次 retry → 退避 2s
    clock.advance(200)
    await settle()
    expect(attempts.get('doomed')).toBe(2)
    // t0+3000：flaky 第 3 次成功
    clock.advance(1800)
    await settle()
    expect(attempts.get('flaky')).toBe(3)
    // t0+3200：doomed 第 3 次仍 retry → 达到上限丢弃，之后不再尝试
    clock.advance(200)
    await settle()
    expect(attempts.get('doomed')).toBe(3)
    expect(sched.isIdle()).toBe(true)
    clock.advance(60_000)
    await settle()
    expect(attempts.get('doomed')).toBe(3)
    expect(attempts.get('flaky')).toBe(3)

    // 新会话补预取：x 在途时再 schedule 新旧目标，x 不重复、y 追加
    sched.schedule([chat('x')])
    await settle()
    expect(attempts.get('x')).toBe(1)
    sched.schedule([chat('y'), chat('x')])
    await settle()
    expect(attempts.get('x')).toBe(1)
    expect(attempts.has('y')).toBe(false)
    releaseX!()
    await settle()
    expect(attempts.get('x')).toBe(1)
    clock.advance(200)
    await settle()
    expect(attempts.get('y')).toBe(1)
    expect(sched.isIdle()).toBe(true)
    expect(t0).toBe(1_000_000)
  })

  it('预取页内图片受配额与条数限制', async () => {
    const target = chat('b1')
    const page = {
      items: [
        { imageRefs: [{ attachmentId: 'a' }, { attachmentId: 'a' }, { attachmentId: '' }, { mime: 'image/png' }] },
        { sessionId: 'sess-b1-current', imageRefs: [{ attachmentId: 'b' }, { attachmentId: 'c' }, { attachmentId: 'd' }, { attachmentId: 'e' }, { attachmentId: 'f' }, { attachmentId: 'g' }] },
        { text: 'no refs' },
        { imageRefs: 'not-a-list' }
      ]
    }
    // 去重、跳过空 / 非字符串、最多 limit 条；sessionId 取消息自带的会话 id，缺失时回退目标键
    expect(imageTargetsOf(target, page).map((t) => t.payload)).toEqual([
      { sessionId: 'b1', attachmentId: 'a' },
      { sessionId: 'sess-b1-current', attachmentId: 'b' },
      { sessionId: 'sess-b1-current', attachmentId: 'c' },
      { sessionId: 'sess-b1-current', attachmentId: 'd' },
      { sessionId: 'sess-b1-current', attachmentId: 'e' }
    ])
    expect(imageTargetsOf(target, page, 2)).toHaveLength(2)
    expect(imageTargetsOf(target, page, 0)).toEqual([])
    expect(imageTargetsOf(target, { items: 'x' })).toEqual([])
    expect(imageTargetsOf(target, null)).toEqual([])

    // 调度器：页目标完成后经 onTargetDone 追加图片目标，全部经同一调度器限流；图片目标完成不再派生
    const clock = manualClock()
    const ran: string[] = []
    const sched = new PrefetchScheduler({
      run: async (t) => {
        ran.push(`${t.endpoint}:${JSON.stringify(t.payload)}`)
        return t.endpoint === 'chat' ? { outcome: 'ok', value: page } : 'ok'
      },
      onTargetDone: (t, value) => {
        if (t.endpoint === 'chat') sched.schedule(imageTargetsOf(t, value))
      },
      now: clock.now,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout
    })
    sched.schedule([target])
    await settle()
    expect(ran).toHaveLength(1)
    for (let i = 0; i < 6; i += 1) {
      clock.advance(200)
      await settle()
    }
    expect(ran).toEqual([
      'chat:{"botId":"b1"}',
      'image:{"sessionId":"b1","attachmentId":"a"}',
      'image:{"sessionId":"sess-b1-current","attachmentId":"b"}',
      'image:{"sessionId":"sess-b1-current","attachmentId":"c"}',
      'image:{"sessionId":"sess-b1-current","attachmentId":"d"}',
      'image:{"sessionId":"sess-b1-current","attachmentId":"e"}'
    ])
    expect(sched.isIdle()).toBe(true)
  })

  it('统一网络与电源观察者只触发一次', () => {
    const clock = manualClock()
    let online = false
    const events: string[] = []
    const polls: boolean[] = []
    const obs = createNetworkPowerObserver({
      isOnline: () => online,
      intervalMs: 3000,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
      onPoll: (o) => polls.push(o),
      onOfflineToOnline: () => events.push('online'),
      onSuspend: () => events.push('suspend'),
      onResume: () => events.push('resume')
    })
    obs.start()
    expect(events).toEqual([])
    expect(clock.pendingCount()).toBe(1)
    obs.start() // 幂等：不新增定时器
    expect(clock.pendingCount()).toBe(1)
    clock.advance(3000) // 离线：不触发
    expect(events).toEqual([])
    online = true
    clock.advance(3000) // 离线→在线：触发一次
    expect(events).toEqual(['online'])
    clock.advance(6000) // 持续在线：不重复
    expect(events).toEqual(['online'])
    online = false
    clock.advance(3000)
    expect(events).toEqual(['online'])
    online = true
    clock.advance(3000) // 再次离线→在线
    expect(events).toEqual(['online', 'online'])
    // 暂停期间离线→在线不触发上线回调；唤醒回调一次，之后持续在线仍不触发
    obs.notifySuspend()
    expect(events).toEqual(['online', 'online', 'suspend'])
    online = false
    clock.advance(3000)
    online = true
    clock.advance(3000)
    expect(events).toEqual(['online', 'online', 'suspend'])
    obs.notifyResume()
    expect(events).toEqual(['online', 'online', 'suspend', 'resume'])
    clock.advance(3000)
    expect(events).toEqual(['online', 'online', 'suspend', 'resume'])
    // 每次轮询都报告联网状态
    expect(polls).toEqual([false, true, true, true, false, true, false, true, true])
    obs.stop()
    expect(clock.pendingCount()).toBe(0)
    clock.advance(30_000)
    expect(polls).toHaveLength(9)

    // 初始即在线：不触发上线回调
    const clock2 = manualClock()
    const events2: string[] = []
    const obs2 = createNetworkPowerObserver({
      isOnline: () => true,
      intervalMs: 3000,
      setTimeout: clock2.setTimeout,
      clearTimeout: clock2.clearTimeout,
      onOfflineToOnline: () => events2.push('online'),
      onSuspend: () => events2.push('suspend'),
      onResume: () => events2.push('resume')
    })
    obs2.start()
    clock2.advance(9000)
    expect(events2).toEqual([])
    obs2.stop()
  })

  it('补发附件先上传再发送且同一requestId', async () => {
    const calls: [string, Record<string, unknown>][] = []
    const call = vi.fn(async (endpoint: string, payload: Record<string, unknown>) => {
      calls.push([endpoint, payload])
      if (endpoint === 'stage-image') return { ok: true, value: { id: 'img-1' } }
      if (endpoint === 'stage-file') return { ok: true, value: { attachmentId: 'file-1' } }
      return { ok: true, value: { ok: true } }
    })
    const item = {
      localId: 'l1',
      targetId: 'bot-1',
      mode: 'chat' as const,
      requestId: 'req-1',
      text: 'hi',
      status: 'queued' as const,
      createdAt: 1,
      attachments: [
        { kind: 'image' as const, name: 'a.png', mediaType: 'image/png', bytes: 3 },
        { kind: 'file' as const, name: 'b.bin', bytes: 2 }
      ]
    }
    const read = (i: number): NewQueuedAttachment | null =>
      i === 0
        ? { kind: 'image', name: 'a.png', mediaType: 'image/png', data: new Uint8Array([1, 2, 3]) }
        : i === 1
          ? { kind: 'file', name: 'b.bin', data: new Uint8Array([9, 8]) }
          : null
    expect(await sendQueuedItem(call, item, read)).toBe('ok')
    expect(calls.map((c) => c[0])).toEqual(['stage-image', 'stage-file', 'send'])
    expect(calls[0]![1]).toEqual({ mediaType: 'image/png', data: Buffer.from([1, 2, 3]).toString('base64'), name: 'a.png' })
    expect(calls[1]![1]).toEqual({ name: 'b.bin', data: Buffer.from([9, 8]).toString('base64') })
    expect(calls[2]![1]).toEqual({ sessionId: 'bot-1', text: 'hi', requestId: 'req-1', images: ['img-1'], files: ['file-1'] })
    // 图片缺 mediaType 时按 octet-stream
    calls.length = 0
    const readNoMime = (i: number): NewQueuedAttachment | null =>
      i === 0 ? { kind: 'image', name: 'a.png', data: new Uint8Array([1]) } : null
    expect(await sendQueuedItem(call, { ...item, attachments: [{ kind: 'image', name: 'a.png', bytes: 1 }] }, readNoMime)).toBe('ok')
    expect(calls[0]![1]).toMatchObject({ mediaType: 'application/octet-stream' })
    // 纯文字直接 send，不带 images / files
    calls.length = 0
    expect(await sendQueuedItem(call, { ...item, attachments: undefined }, () => null)).toBe('ok')
    expect(calls).toEqual([['send', { sessionId: 'bot-1', text: 'hi', requestId: 'req-1' }]])
    // 附件字节读不出 / 附件 id 缺失 / 业务拒绝 → rejected
    expect(await sendQueuedItem(call, item, () => null)).toBe('rejected')
    const noId = vi.fn(async () => ({ ok: true, value: {} }))
    expect(await sendQueuedItem(noId, { ...item, attachments: [{ kind: 'file', name: 'b.bin', bytes: 1 }] }, () => ({ kind: 'file', name: 'b.bin', data: new Uint8Array([1]) }))).toBe('rejected')
    const rejected = vi.fn(async (endpoint: string) => (endpoint === 'send' ? { ok: false, reason: 'bot/invalid' } : { ok: true, value: { id: 'x' } }))
    expect(await sendQueuedItem(rejected, item, read)).toBe('rejected')
    // 网络失败 → disconnected
    const net = vi.fn(async () => ({ ok: false, reason: 'network' }))
    expect(await sendQueuedItem(net, { ...item, attachments: undefined }, () => null)).toBe('disconnected')
    expect(await sendQueuedItem(net, item, read)).toBe('disconnected')
  })

  it('补发失败转未发送不自动重发', async () => {
    const store = tempStore()
    const item = (localId: string, requestId: string, text: string, createdAt: number) => ({ localId, targetId: 'b1', mode: 'chat' as const, requestId, text, createdAt })
    expect(store.enqueueSend(ORIGIN_A, item('l1', 'r1', 'one', 1), [attachment(4)])).toEqual({ ok: true })
    expect(store.enqueueSend(ORIGIN_A, item('l2', 'r2', 'two', 2), [attachment(4)])).toEqual({ ok: true })
    expect(store.enqueueSend(ORIGIN_A, item('l3', 'r3', 'three', 3))).toEqual({ ok: true })
    const sends: string[] = []
    const call = async (endpoint: string, payload: Record<string, unknown>) => {
      if (endpoint === 'stage-image') return { ok: true, value: { id: 'img-1' } }
      if (endpoint === 'send') {
        const requestId = String(payload['requestId'])
        sends.push(requestId)
        if (requestId === 'r1') return { ok: false, reason: 'bot/invalid' }
        if (requestId === 'r2') return { ok: false, reason: 'network' }
      }
      return { ok: true, value: {} }
    }
    const sender = (queued: Parameters<typeof sendQueuedItem>[1], read: (i: number) => NewQueuedAttachment | null) =>
      sendQueuedItem(call, queued, read)
    // 第一轮：l1 被业务拒绝转未发送；l2 网络失败转未发送并停止本轮；l3 保持排队
    expect(await store.flushQueue(ORIGIN_A, sender)).toEqual({ sent: 0, failed: 2 })
    expect(store.listQueue(ORIGIN_A).map((i) => `${i.localId}:${i.status}`)).toEqual(['l1:failed', 'l2:failed', 'l3:queued'])
    expect(sends).toEqual(['r1', 'r2'])
    // 第二轮：只补发仍排队的 l3；l1 / l2 从不自动重发
    expect(await store.flushQueue(ORIGIN_A, sender)).toEqual({ sent: 1, failed: 0 })
    expect(store.listQueue(ORIGIN_A).map((i) => `${i.localId}:${i.status}`)).toEqual(['l1:failed', 'l2:failed'])
    expect(sends).toEqual(['r1', 'r2', 'r3'])
    // 第三轮无排队行：不再发送
    expect(await store.flushQueue(ORIGIN_A, sender)).toEqual({ sent: 0, failed: 0 })
    expect(sends).toHaveLength(3)
    // 手动重试 l1：回到排队后再补发一次（仍被拒绝则再次转未发送），附件文件保留
    expect(store.retryQueueItem(ORIGIN_A, 'l1')).toBe(true)
    expect(store.readAttachment(ORIGIN_A, 'l1', 0)).not.toBeNull()
    expect(await store.flushQueue(ORIGIN_A, sender)).toEqual({ sent: 0, failed: 1 })
    expect(sends).toEqual(['r1', 'r2', 'r3', 'r1'])
    expect(store.listQueue(ORIGIN_A).map((i) => `${i.localId}:${i.status}`)).toEqual(['l1:failed', 'l2:failed'])
    store.close()
  })

  it('换源清理旧源缓存队列与附件', () => {
    const tracker = createOriginChangeTracker()
    expect(tracker.note(null)).toBeNull()
    expect(tracker.note(ORIGIN_A)).toBeNull()
    expect(tracker.note(ORIGIN_A)).toBeNull()
    expect(tracker.note(null)).toBeNull()
    expect(tracker.note(ORIGIN_B)).toBe(ORIGIN_A)
    expect(tracker.note(ORIGIN_B)).toBeNull()
    expect(tracker.note(ORIGIN_C)).toBe(ORIGIN_B)

    // 配合存储：换到 B 时 A 的缓存、队列与附件暂存一并清除，B 的内容保留；换回 A 时清 B
    const store = tempStore()
    store.putReadCache(ORIGIN_A, 'chat:{"botId":"b1"}', 'chat', '{"items":[]}', 100)
    store.enqueueSend(ORIGIN_A, { localId: 'la', targetId: 'b1', mode: 'chat', requestId: 'ra', text: 'a', createdAt: 1 }, [attachment(5)])
    store.enqueueSend(ORIGIN_B, { localId: 'lb', targetId: 'b1', mode: 'chat', requestId: 'rb', text: 'b', createdAt: 1 }, [attachment(6)])
    const t2 = createOriginChangeTracker()
    expect(t2.note(ORIGIN_A)).toBeNull()
    const previous = t2.note(ORIGIN_B)
    expect(previous).toBe(ORIGIN_A)
    store.clearOriginAll(previous!)
    expect(store.listQueue(ORIGIN_A)).toHaveLength(0)
    expect(store.getReadCache(ORIGIN_A, 'chat:{"botId":"b1"}')).toBeNull()
    expect(store.readAttachment(ORIGIN_A, 'la', 0)).toBeNull()
    expect(store.listQueue(ORIGIN_B).map((i) => i.localId)).toEqual(['lb'])
    expect(store.readAttachment(ORIGIN_B, 'lb', 0)?.data.byteLength).toBe(6)
    const back = t2.note(ORIGIN_A)
    expect(back).toBe(ORIGIN_B)
    store.clearOriginAll(back!)
    expect(store.listQueue(ORIGIN_B)).toHaveLength(0)
    store.close()
  })

  it('冷启动读取缓存团队不标在线', () => {
    const store = tempStore()
    expect(readCachedTeam(store, ORIGIN_A)).toBeNull()
    store.putReadCache(ORIGIN_A, 'state:{}', 'state', '{"bots":[{"id":"b1"}],"rooms":[]}', 100)
    store.putReadCache(ORIGIN_A, 'state:{"since":"x"}', 'state', '{"bots":[]}', 50)
    // 取该源最近一次写入的 state 缓存并解析；按源隔离
    expect(readCachedTeam(store, ORIGIN_A)).toEqual({ bots: [{ id: 'b1' }], rooms: [] })
    expect(readCachedTeam(store, ORIGIN_B)).toBeNull()
    // 非法 JSON / 非对象 → null
    const spy = {
      latestReadCache: vi.fn((_origin: string, endpoint: string): string | null => (endpoint === 'state' ? 'not json' : null))
    }
    expect(readCachedTeam(spy, ORIGIN_A)).toBeNull()
    spy.latestReadCache.mockReturnValueOnce('[]')
    expect(readCachedTeam(spy, ORIGIN_A)).toBeNull()
    spy.latestReadCache.mockReturnValueOnce('42')
    expect(readCachedTeam(spy, ORIGIN_A)).toBeNull()
    // 只读：只调用 latestReadCache 读缓存，不写缓存；连接状态由 DsbotConnection 决定（index.ts 的 pushCachedTeam 不改快照）
    expect(spy.latestReadCache).toHaveBeenCalledTimes(3)
    expect(spy.latestReadCache.mock.calls[0]).toEqual([ORIGIN_A, 'state'])
    expect(Object.keys(spy)).toEqual(['latestReadCache'])
    store.close()
  })
})
