import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { classifyResponse } from './api'
import type { ApiResult, FailureReason } from './api'
import { DsbotConnection } from './connection'
import type { ConnectionDeps, ConnectionSnapshot, FeedCallbacks, Prepared } from './connection'
import { hostId } from '../host-id'
import { askHome, softenRefusal } from '../home/refusal'

const fixtureText = (name: string): string => readFileSync(join(__dirname, '../../../testdata/dsbot', name), 'utf8')
const fixture = (name: string): ApiResult => classifyResponse(200, undefined, fixtureText(name))

interface FakeFeed {
  lastEventId: string | null
  callbacks: FeedCallbacks
  confirmed: boolean
  aborted: boolean
}

// 可控的假传输：post 按端点给应答（可替换为挂起的 Promise），openFeed 记录每次连接。
class FakeRemote {
  base: string | null = 'https://dsh.example.test/'
  answers: Record<string, () => Promise<ApiResult>> = {}
  posts: { endpoint: string; payload: unknown }[] = []
  feeds: FakeFeed[] = []
  exchanges = 0
  exchangeResult: { ok: true } | { ok: false; reason: FailureReason } = { ok: true }
  snapshots: ConnectionSnapshot[] = []
  clock = 0
  prepare: (() => Promise<Prepared>) | null = null

  constructor() {
    this.answer('hello', fixture('hello.json'))
    this.answer('update-check', fixture('update-check-0414.json'))
    this.answer('state', { ok: true, value: { revision: 10, liveKey: 'b:1', bots: [1, 2], rooms: [1], sections: [], agents: [] } })
  }

  answer(endpoint: string, result: ApiResult): void {
    this.answers[endpoint] = () => Promise.resolve(result)
  }

  get deps(): ConnectionDeps {
    return {
      loadBase: () => this.base,
      post: (_base, endpoint, payload) => {
        this.posts.push({ endpoint, payload })
        const answer = this.answers[endpoint]
        return answer ? answer() : Promise.resolve({ ok: false, reason: 'unsupported' })
      },
      openFeed: (_base, lastEventId, callbacks, confirmed) => {
        const feed: FakeFeed = { lastEventId, callbacks, confirmed, aborted: false }
        this.feeds.push(feed)
        return { abort: () => (feed.aborted = true) }
      },
      exchangeToken: () => {
        this.exchanges += 1
        return Promise.resolve(this.exchangeResult)
      },
      emit: (snapshot) => this.snapshots.push(snapshot),
      now: () => this.clock
    }
  }

  get last(): ConnectionSnapshot {
    const snapshot = this.snapshots.at(-1)
    if (snapshot === undefined) {
      throw new Error('no snapshot')
    }
    return snapshot
  }

  get feed(): FakeFeed {
    const feed = this.feeds.at(-1)
    if (feed === undefined) {
      throw new Error('no feed')
    }
    return feed
  }

  postsOf(endpoint: string): unknown[] {
    return this.posts.filter((p) => p.endpoint === endpoint).map((p) => p.payload)
  }
}

const frame = (id: string, event: string, data: unknown): string => `id: ${id}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`

async function online(remote: FakeRemote): Promise<DsbotConnection> {
  const connection = new DsbotConnection(remote.deps)
  await connection.start()
  remote.feed.callbacks.onResponse({ ok: true })
  remote.feed.callbacks.onChunk(frame('b:1', 'hello', { revision: 10, boot: '237ee0c9-8b6b-4495-b63d-95bd2c05da59' }))
  await vi.advanceTimersByTimeAsync(0)
  return connection
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('DsbotConnection 握手与同步', () => {
  it('未配置时为 unconfigured，不发请求', async () => {
    const remote = new FakeRemote()
    remote.base = null
    await new DsbotConnection(remote.deps).start()
    expect(remote.last.status).toBe('unconfigured')
    expect(remote.posts).toHaveLength(0)
  })

  it('hello、update-check、state 全量后开 feed，首帧 hello 后在线且显示团队计数', async () => {
    const remote = new FakeRemote()
    await online(remote)
    expect(remote.posts.map((p) => p.endpoint)).toEqual(['hello', 'update-check', 'state'])
    expect(remote.postsOf('hello')[0]).toEqual({ api: [1] })
    expect(remote.postsOf('state')[0]).toEqual({})
    expect(remote.feed.lastEventId).toBeNull()
    expect(remote.last).toMatchObject({
      status: 'online',
      capabilityMode: 'declared',
      versionHint: null,
      counts: { bots: 2, rooms: 1, sections: 0, agents: 0 },
      revision: 10
    })
  })

  it('feed hello 的 revision 与本地相同不重取 state；revision 事件不同则以 since 与 live 增量', async () => {
    const remote = new FakeRemote()
    await online(remote)
    expect(remote.postsOf('state')).toHaveLength(1)
    remote.answer('state', fixture('state-unchanged.json'))
    remote.feed.callbacks.onChunk(frame('b:2', 'revision', { revision: 11 }))
    await vi.advanceTimersByTimeAsync(0)
    expect(remote.postsOf('state')[1]).toEqual({ since: 10, live: 'b:1' })
  })

  it('unchanged 零负载应答不推送新快照', async () => {
    const remote = new FakeRemote()
    await online(remote)
    remote.answer('state', { ok: true, value: { revision: 10, unchanged: true, liveKey: 'b:2' } })
    remote.feed.callbacks.onChunk(frame('b:2', 'live', {}))
    const before = remote.snapshots.length
    await vi.advanceTimersByTimeAsync(0)
    // live 帧本身推送一次（最近事件时间），unchanged 应答不再追加。
    expect(remote.snapshots.length).toBe(before)
  })

  it('重复的 revision 通知（与本地一致）被忽略', async () => {
    const remote = new FakeRemote()
    await online(remote)
    remote.feed.callbacks.onChunk(frame('b:2', 'revision', { revision: 10 }))
    await vi.advanceTimersByTimeAsync(0)
    expect(remote.postsOf('state')).toHaveLength(1)
  })

  it('state 增量单飞：进行中的多次事件只补一次', async () => {
    const remote = new FakeRemote()
    await online(remote)
    let release: (r: ApiResult) => void = () => {}
    remote.answers['state'] = () => new Promise((resolve) => (release = resolve))
    remote.feed.callbacks.onChunk(frame('b:2', 'live', {}) + frame('b:3', 'live', {}) + frame('b:4', 'live', {}))
    await vi.advanceTimersByTimeAsync(0)
    expect(remote.postsOf('state')).toHaveLength(2)
    release({ ok: true, value: { revision: 10, unchanged: true } })
    await vi.advanceTimersByTimeAsync(0)
    expect(remote.postsOf('state')).toHaveLength(3)
    release({ ok: true, value: { revision: 10, unchanged: true } })
    await vi.advanceTimersByTimeAsync(0)
    expect(remote.postsOf('state')).toHaveLength(3)
  })

  it('refresh 静默补一次 state 增量（收到 bot/stale 后用）：不改连接状态、不拆 feed；未配置时不发请求', async () => {
    const remote = new FakeRemote()
    const connection = await online(remote)
    const feedsBefore = remote.feeds.length
    expect(remote.postsOf('state')).toHaveLength(1)
    connection.refresh()
    await vi.advanceTimersByTimeAsync(0)
    expect(remote.postsOf('state')).toHaveLength(2)
    expect(remote.postsOf('state')[1]).toEqual({ since: 10, live: 'b:1' })
    expect(remote.last.status).toBe('online')
    expect(remote.feeds).toHaveLength(feedsBefore)
    expect(remote.feed.aborted).toBe(false)

    const idle = new FakeRemote()
    idle.base = null
    new DsbotConnection(idle.deps).refresh()
    expect(idle.posts).toHaveLength(0)
  })

  it('远端版本与基准不一致时快照带版本提示', async () => {
    const remote = new FakeRemote()
    remote.answer('update-check', fixture('update-check-043.json'))
    await online(remote)
    expect(remote.last.versionHint).toEqual({ dsBot: '0.4.3', dsh: '0.2.2-rc.3' })
  })

  it('hello 未知端点按 LEGACY 继续连接', async () => {
    const remote = new FakeRemote()
    remote.answer('hello', fixture('error-unknown-endpoint.json'))
    await online(remote)
    expect(remote.last).toMatchObject({ status: 'online', capabilityMode: 'legacy' })
  })

  it('feed hello 的 boot 变化时重读能力与版本', async () => {
    const remote = new FakeRemote()
    await online(remote)
    remote.feed.callbacks.onChunk(frame('c:1', 'hello', { revision: 10, boot: 'other-boot' }))
    await vi.advanceTimersByTimeAsync(0)
    expect(remote.postsOf('hello')).toHaveLength(2)
    expect(remote.postsOf('update-check')).toHaveLength(2)
  })
})

describe('DsbotConnection 会话与拒绝', () => {
  it('hello 401 判会话失效，不重试', async () => {
    const remote = new FakeRemote()
    remote.answer('hello', { ok: false, reason: 'auth-expired' })
    await new DsbotConnection(remote.deps).start()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(remote.last.status).toBe('auth-expired')
    expect(remote.postsOf('hello')).toHaveLength(1)
  })

  it('state 403 判 Host 或 Origin 被拒', async () => {
    const remote = new FakeRemote()
    remote.answer('state', { ok: false, reason: 'forbidden-host' })
    await new DsbotConnection(remote.deps).start()
    expect(remote.last.status).toBe('forbidden-host')
    expect(remote.feeds).toHaveLength(0)
  })

  it('feed 响应 401 判会话失效', async () => {
    const remote = new FakeRemote()
    const connection = new DsbotConnection(remote.deps)
    await connection.start()
    remote.feed.callbacks.onResponse({ ok: false, reason: 'auth-expired' })
    expect(remote.last.status).toBe('auth-expired')
  })

  it('带 token 的地址先换取会话再连接；不带 token 直接连接', async () => {
    const remote = new FakeRemote()
    const connection = new DsbotConnection(remote.deps)
    await connection.adoptURL('https://dsh.example.test/?token=abc123', true)
    expect(remote.exchanges).toBe(1)
    expect(remote.postsOf('hello')).toHaveLength(1)
    await connection.adoptURL('https://dsh.example.test/', false)
    expect(remote.exchanges).toBe(1)
    expect(remote.postsOf('hello')).toHaveLength(2)
  })

  it('token 失效（401）时进入会话失效，不发 hello', async () => {
    const remote = new FakeRemote()
    remote.exchangeResult = { ok: false, reason: 'auth-expired' }
    await new DsbotConnection(remote.deps).adoptURL('https://dsh.example.test/?token=old', true)
    expect(remote.last.status).toBe('auth-expired')
    expect(remote.posts).toHaveLength(0)
  })

  it('快照中不含任何地址或 token', async () => {
    const remote = new FakeRemote()
    const connection = await online(remote)
    await connection.adoptURL('https://dsh.example.test/?token=abc123', true)
    for (const snapshot of remote.snapshots) {
      expect(JSON.stringify(snapshot)).not.toMatch(/abc123|dsh\.example\.test/)
    }
  })

  it('握手后 ConnectionSnapshot 透出只读 capabilities 列表（electron-shell-ipc-hardening）', async () => {
    const remote = new FakeRemote()
    const connection = await online(remote)
    expect(Array.isArray(connection.snapshot().capabilities)).toBe(true)
    expect(connection.snapshot().capabilities).toContain('state-avatar-refs')
  })
})

describe('DsbotConnection feed 续传、轮换与退避（feed-rotation-resume-043）', () => {
  it('rotate 注释且存活不少于 1 秒：立即重连并以 Last-Event-ID 续传，不改状态', async () => {
    const remote = new FakeRemote()
    await online(remote)
    remote.clock = 6_000
    remote.feed.callbacks.onChunk(': rotate\n\n')
    const statusBefore = remote.last.status
    remote.feed.callbacks.onEnd(true)
    expect(remote.feeds).toHaveLength(2)
    expect(remote.feed.lastEventId).toBe('b:1')
    expect(remote.last.status).toBe(statusBefore)
  })

  it('收到过带 id 的帧并正常关流也按轮换处理', async () => {
    const remote = new FakeRemote()
    await online(remote)
    remote.clock = 2_000
    remote.feed.callbacks.onEnd(true)
    expect(remote.feeds).toHaveLength(2)
  })

  it('存活不足 1 秒或读异常按断线指数退避，首帧后退避归零', async () => {
    const remote = new FakeRemote()
    await online(remote)
    remote.feed.callbacks.onEnd(false)
    expect(remote.last.status).toBe('reconnecting')
    await vi.advanceTimersByTimeAsync(999)
    expect(remote.feeds).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(remote.feeds).toHaveLength(2)
    remote.feed.callbacks.onEnd(true) // 存活 0ms、无帧：断线
    await vi.advanceTimersByTimeAsync(1_999)
    expect(remote.feeds).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(remote.feeds).toHaveLength(3)
    remote.feed.callbacks.onChunk(frame('b:5', 'hello', { revision: 10 }))
    await vi.advanceTimersByTimeAsync(0)
    expect(remote.last.status).toBe('online')
    remote.feed.callbacks.onEnd(false)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(remote.feeds).toHaveLength(4)
  })

  it('半帧（id 行后断开）不推进续传游标', async () => {
    const remote = new FakeRemote()
    await online(remote)
    remote.feed.callbacks.onChunk('id: b:9\nevent: live\n')
    remote.clock = 6_000
    remote.feed.callbacks.onChunk(': rotate\n')
    remote.feed.callbacks.onEnd(true)
    expect(remote.feed.lastEventId).toBe('b:1')
  })

  it('被取代的连接迟到的帧不投递、不推进游标', async () => {
    const remote = new FakeRemote()
    await online(remote)
    const old = remote.feed
    remote.clock = 6_000
    old.callbacks.onChunk(': rotate\n')
    old.callbacks.onEnd(true)
    const postsBefore = remote.posts.length
    old.callbacks.onChunk(frame('b:99', 'live', {}))
    old.callbacks.onEnd(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(remote.posts.length).toBe(postsBefore)
    expect(remote.feeds).toHaveLength(2)
    remote.clock = 12_000
    remote.feed.callbacks.onChunk(': rotate\n')
    remote.feed.callbacks.onEnd(true)
    expect(remote.feed.lastEventId).toBe('b:1')
  })

  it('握手不可达时退避重试，重试计数跨周期累加直到成功', async () => {
    const remote = new FakeRemote()
    remote.answer('hello', { ok: false, reason: 'network' })
    await new DsbotConnection(remote.deps).start()
    expect(remote.last.status).toBe('reconnecting')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(remote.postsOf('hello')).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1_999)
    expect(remote.postsOf('hello')).toHaveLength(2)
    remote.answer('hello', fixture('hello.json'))
    await vi.advanceTimersByTimeAsync(1)
    expect(remote.postsOf('hello')).toHaveLength(3)
    expect(remote.feeds).toHaveLength(1)
  })

  it('state 非致命失败也走退避；退避上限 60 秒', async () => {
    const remote = new FakeRemote()
    remote.answer('state', { ok: false, reason: 'server-error' })
    await new DsbotConnection(remote.deps).start()
    // 1、2、4 … 32 秒之后封顶：先推进到封顶后的某次重试，再量下一次的间隔。
    await vi.advanceTimersByTimeAsync(400_000)
    let count = remote.postsOf('state').length
    while (remote.postsOf('state').length === count) {
      await vi.advanceTimersByTimeAsync(1)
    }
    count = remote.postsOf('state').length
    await vi.advanceTimersByTimeAsync(59_999)
    expect(remote.postsOf('state').length).toBe(count)
    await vi.advanceTimersByTimeAsync(1)
    expect(remote.postsOf('state').length).toBe(count + 1)
  })

  it('feed 响应非致命失败按退避；dispose 后不再有任何副作用', async () => {
    const remote = new FakeRemote()
    const connection = new DsbotConnection(remote.deps)
    await connection.start()
    remote.feed.callbacks.onResponse({ ok: false, reason: 'network' })
    expect(remote.last.status).toBe('reconnecting')
    connection.dispose()
    const snapshots = remote.snapshots.length
    await vi.advanceTimersByTimeAsync(120_000)
    expect(remote.feeds).toHaveLength(1)
    expect(remote.snapshots.length).toBe(snapshots)
    await connection.start()
    expect(remote.postsOf('hello')).toHaveLength(1)
  })

  it('在线时增量 state 失败只按退避重试 state：不开新 feed、不闪重连', async () => {
    const remote = new FakeRemote()
    await online(remote)
    remote.answer('state', { ok: false, reason: 'network' })
    remote.feed.callbacks.onChunk(frame('b:2', 'live', {}))
    await vi.advanceTimersByTimeAsync(0)
    expect(remote.last.status).toBe('online')
    expect(remote.postsOf('state')).toHaveLength(2)
    remote.answer('state', { ok: true, value: { revision: 11, liveKey: 'b:2', bots: [1, 2, 3] } })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(remote.postsOf('state')).toHaveLength(3)
    expect(remote.feeds).toHaveLength(1)
    expect(remote.feed.aborted).toBe(false)
    expect(remote.snapshots.every((s, i) => i < 3 || s.status === 'online')).toBe(true)
    expect(remote.last).toMatchObject({ status: 'online', counts: { bots: 3 }, revision: 11 })
  })

  it('同一连接迟到的重复结束不再排重试：只留一个定时器与一条 feed，dispose 中止在役流', async () => {
    const remote = new FakeRemote()
    const connection = await online(remote)
    const first = remote.feed
    first.callbacks.onEnd(false)
    first.callbacks.onEnd(false)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(remote.feeds).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(remote.feeds).toHaveLength(2)
    expect(remote.feed.aborted).toBe(false)
    connection.dispose()
    expect(remote.feed.aborted).toBe(true)
  })

  it('新周期开流前中止仍在役的旧流', async () => {
    const remote = new FakeRemote()
    const connection = await online(remote)
    const first = remote.feed
    await connection.start()
    expect(first.aborted).toBe(true)
    expect(remote.feeds).toHaveLength(2)
    expect(remote.feeds.filter((f) => !f.aborted)).toHaveLength(1)
  })

  it('空 id 行清空续传游标', async () => {
    const remote = new FakeRemote()
    await online(remote)
    remote.feed.callbacks.onChunk('id\nevent: live\ndata: {}\n\n')
    remote.clock = 6_000
    remote.feed.callbacks.onChunk(': rotate\n')
    remote.feed.callbacks.onEnd(true)
    expect(remote.feed.lastEventId).toBeNull()
  })

  it('新连接周期清空续传游标', async () => {
    const remote = new FakeRemote()
    const connection = await online(remote)
    await connection.start()
    expect(remote.feed.lastEventId).toBeNull()
  })

  it('挂起中的旧周期结果晚到不生效', async () => {
    const remote = new FakeRemote()
    let release: (r: ApiResult) => void = () => {}
    remote.answers['hello'] = () => new Promise((resolve) => (release = resolve))
    const connection = new DsbotConnection(remote.deps)
    const first = connection.start()
    remote.answer('hello', fixture('hello.json'))
    await connection.start()
    release({ ok: false, reason: 'auth-expired' })
    await first
    expect(remote.last.status).not.toBe('auth-expired')
  })

  it('fetchState 记录 state 应答中的 modelsKey，后续增量 state 自动携带 models', async () => {
    const remote = new FakeRemote()
    remote.answer('state', { ok: true, value: { revision: 1, liveKey: 'lk-1', modelsKey: 'mk-x', bots: [], rooms: [] } })
    const connection = await online(remote)
    connection.refresh()
    await Promise.resolve()
    await Promise.resolve()
    const statePosts = remote.postsOf('state')
    expect(statePosts.length).toBeGreaterThanOrEqual(2)
    expect(statePosts[1]).toMatchObject({ since: 1, live: 'lk-1', models: 'mk-x' })
  })
})

describe('DsbotConnection.call 与初始快照', () => {
  it('按已保存地址转发调用；未配置或已释放时按网络失败；memory-ask 使用 300_000ms 长读超时', async () => {
    const timeouts: [string, number | undefined][] = []
    const remote = new FakeRemote()
    const deps = remote.deps
    const origPost = deps.post
    deps.post = (base, endpoint, payload, timeoutMs) => {
      timeouts.push([endpoint, timeoutMs])
      return origPost(base, endpoint, payload, timeoutMs)
    }
    const connection = new DsbotConnection(deps)
    await expect(connection.call('update-check', {})).resolves.toMatchObject({ ok: true })
    // FakeRemote 对未配置应答的端点回 unsupported；这里只关心超时参数是否按端点下发
    await connection.call('memory-ask', { botId: 'b1', text: 'q' })
    expect(remote.postsOf('update-check')).toEqual([{}])
    expect(timeouts).toEqual([
      ['update-check', undefined],
      ['memory-ask', 300_000]
    ])
    remote.base = null
    await expect(connection.call('state', {})).resolves.toEqual({ ok: false, reason: 'network' })
    remote.base = 'https://dsh.example.test/'
    connection.dispose()
    await expect(connection.call('state', {})).resolves.toEqual({ ok: false, reason: 'network' })
  })

  it('初始快照为连接中且无团队数据', () => {
    expect(DsbotConnection.initialSnapshot()).toEqual({
      status: 'connecting',
      capabilityMode: 'legacy',
      versionHint: null,
      counts: { bots: null, rooms: null, sections: null, agents: null },
      revision: null,
      lastEventAt: null
    })
  })

  it('快照带不透明 hostId（pixel-town-ledger）：已配置主机时为主机哈希且随主机不同，未配置或非法 base 时不带；JSON 不含主机名 / URL / token / cookie', async () => {
    const remote = new FakeRemote()
    const connection = new DsbotConnection(remote.deps)
    await connection.start()
    // 连接中的快照就已带 hostId（只要 base 有效）
    expect(connection.snapshot().hostId).toBe(hostId('https://dsh.example.test/'))
    expect(connection.snapshot().hostId).toMatch(/^[0-9a-f]{64}$/)
    // 推送给渲染层的快照同样携带
    expect(remote.last.hostId).toBe(hostId('https://dsh.example.test/'))
    // 另一主机的连接：hostId 随主机不同而不同
    const otherRemote = new FakeRemote()
    otherRemote.base = 'https://other.example.test:8443/'
    const otherConnection = await online(otherRemote)
    expect(otherConnection.snapshot().hostId).toBe(hostId('https://other.example.test:8443/'))
    expect(otherConnection.snapshot().hostId).not.toBe(connection.snapshot().hostId)
    otherConnection.dispose()
    // 快照 JSON 不含主机名、协议、端口、token 或 cookie 明文
    const text = JSON.stringify(connection.snapshot())
    expect(text).toContain('"hostId"')
    for (const marker of ['example.test', 'https', '8443', 'token', 'cookie', 'dsh-auth']) expect(text).not.toContain(marker)
    // 未配置：新连接的快照不含 hostId 字段
    const unconfigured = new FakeRemote()
    unconfigured.base = null
    const bareConnection = new DsbotConnection(unconfigured.deps)
    await bareConnection.start()
    expect('hostId' in bareConnection.snapshot()).toBe(false)
    expect(JSON.stringify(bareConnection.snapshot())).not.toContain('hostId')
    // 非法 base 同样不带
    const invalid = new FakeRemote()
    invalid.base = 'not a url'
    const invalidConnection = new DsbotConnection(invalid.deps)
    await invalidConnection.start()
    expect('hostId' in invalidConnection.snapshot()).toBe(false)
    bareConnection.dispose()
    invalidConnection.dispose()
    connection.dispose()
  })

  it('onError 按真实 FailureReason 上报：5xx 为 server-error、401 为 auth-expired、feed 断开为 network', async () => {
    const errors: FailureReason[] = []
    const remote = new FakeRemote()
    const deps: ConnectionDeps = { ...remote.deps, onError: (reason) => errors.push(reason) }

    remote.answer('hello', { ok: false, reason: 'server-error' })
    const c1 = new DsbotConnection(deps)
    await c1.start()
    c1.dispose()

    remote.answer('hello', { ok: false, reason: 'auth-expired' })
    const c2 = new DsbotConnection(deps)
    await c2.start()
    c2.dispose()

    remote.answer('hello', fixture('hello.json'))
    const c3 = new DsbotConnection(deps)
    await c3.start()
    remote.feed.callbacks.onResponse({ ok: true })
    remote.feed.callbacks.onChunk(frame('b:1', 'hello', { revision: 10, boot: '237ee0c9-8b6b-4495-b63d-95bd2c05da59' }))
    remote.feed.callbacks.onEnd(false)
    c3.dispose()

    expect(errors).toEqual(['server-error', 'auth-expired', 'network'])
  })

  it('loadConfigStatus 返回 invalid 时快照为 unconfigured 且 configInvalid 为 true', async () => {
    const remote = new FakeRemote()
    remote.base = null
    const deps: ConnectionDeps = { ...remote.deps, isConfigInvalid: () => true }
    await new DsbotConnection(deps).start()
    expect(remote.last.status).toBe('unconfigured')
    expect(remote.last.configInvalid).toBe(true)
  })
})

describe('DsbotConnection 绑定家里电脑（desktop-home-access）', () => {
  const prepared = (remote: FakeRemote, results: Prepared[]) => {
    const calls: number[] = []
    const connection = new DsbotConnection({
      ...remote.deps,
      prepare: () => {
        calls.push(remote.posts.length)
        return Promise.resolve(results.length > 1 ? results.shift()! : results[0]!)
      }
    })
    return { connection, calls }
  }

  it('握手之前先检查；检查时取得的新地址立即生效', async () => {
    const remote = new FakeRemote()
    const { connection, calls } = prepared(remote, [{ kind: 'ready' }])
    const starting = connection.start()
    remote.base = 'https://dsh.example.test:13443/'
    await starting
    expect(calls).toEqual([0])
    expect(connection.baseUrl()).toBe('https://dsh.example.test:13443/')
  })

  it('需要用户处理时停下并带上原因，不再重试；重新开始后清除', async () => {
    const remote = new FakeRemote()
    const { connection, calls } = prepared(remote, [{ kind: 'problem', problem: { kind: 'revoked' } }, { kind: 'ready' }])
    await connection.start()
    expect(remote.last).toMatchObject({ status: 'auth-expired', homeProblem: { kind: 'revoked' } })
    await vi.advanceTimersByTimeAsync(120_000)
    expect([calls.length, remote.posts.length]).toEqual([1, 0])
    await connection.start()
    expect(remote.last.homeProblem).toBeUndefined()
  })

  it('连不上时按断线退避，再次检查通过后继续', async () => {
    const remote = new FakeRemote()
    const { connection, calls } = prepared(remote, [{ kind: 'retry' }, { kind: 'ready' }])
    await connection.start()
    expect(remote.last.status).toBe('reconnecting')
    expect(remote.posts).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(calls).toHaveLength(2)
    expect(remote.feeds).toHaveLength(1)
  })

  it('在线空闲时长连接断开：先检查再重连，已被吊销就不再开新的长连接', async () => {
    const remote = new FakeRemote()
    const { connection } = prepared(remote, [{ kind: 'ready' }, { kind: 'ready' }, { kind: 'problem', problem: { kind: 'revoked' } }])
    await connection.start()
    remote.feed.callbacks.onResponse({ ok: true })
    remote.feed.callbacks.onEnd(false)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(remote.feeds).toHaveLength(2)
    remote.feed.callbacks.onEnd(false)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(remote.feeds).toHaveLength(2)
    expect(remote.last).toMatchObject({ status: 'auth-expired', homeProblem: { kind: 'revoked' } })
  })

  // 与 index.ts 同样的接法：请求被家里拒绝时先检查，检查通过就重发一次
  const REFUSED: ApiResult = { ok: false, reason: 'auth-expired' }
  const guarded = async (remote: FakeRemote, results: Prepared[]) => {
    const checks: number[] = []
    const connection: DsbotConnection = new DsbotConnection({
      ...remote.deps,
      post: (base, endpoint, payload) => askHome(() => remote.deps.post(base, endpoint, payload), () => connection.recheck()),
      prepare: () => {
        checks.push(remote.posts.length)
        if (remote.prepare !== null) return remote.prepare()
        return Promise.resolve(results.length > 1 ? results.shift()! : results[0]!)
      }
    })
    await connection.start()
    remote.feed.callbacks.onResponse({ ok: true })
    remote.feed.callbacks.onChunk(frame('b:1', 'hello', { revision: 10, boot: '237ee0c9-8b6b-4495-b63d-95bd2c05da59' }))
    await vi.advanceTimersByTimeAsync(0)
    expect([remote.last.status, checks.length]).toEqual(['online', 1])
    return { connection, checks }
  }
  // 会话失效：检查（自动登录）之前一直被拒绝
  const refuseOnce = (remote: FakeRemote, endpoint: string, then: ApiResult): void => {
    const answers = [REFUSED]
    remote.answers[endpoint] = () => Promise.resolve(answers.shift() ?? then)
  }

  it('在线时增量 state 被拒绝：检查后立即补上，不拆长连接', async () => {
    const remote = new FakeRemote()
    const { checks } = await guarded(remote, [{ kind: 'ready' }])
    const before = remote.postsOf('state').length
    refuseOnce(remote, 'state', { ok: true, value: { revision: 11, bots: [1], rooms: [], sections: [], agents: [] } })
    remote.feed.callbacks.onChunk(frame('b:2', 'revision', { revision: 11 }))
    await vi.advanceTimersByTimeAsync(0)
    expect([checks.length, remote.postsOf('state').length - before, remote.feeds.length]).toEqual([2, 2, 1])
    expect(remote.last).toMatchObject({ status: 'online', revision: 11 })
  })

  it('在线时增量 state 被拒绝且已被吊销：说明原因，停止全部重试', async () => {
    const remote = new FakeRemote()
    const { checks } = await guarded(remote, [{ kind: 'ready' }, { kind: 'problem', problem: { kind: 'revoked' } }])
    remote.answer('state', REFUSED)
    remote.feed.callbacks.onChunk(frame('b:2', 'revision', { revision: 11 }))
    await vi.advanceTimersByTimeAsync(0)
    expect(remote.last).toMatchObject({ status: 'auth-expired', homeProblem: { kind: 'revoked' } })
    const sent = remote.posts.length
    await vi.advanceTimersByTimeAsync(120_000)
    expect([checks.length, remote.posts.length, remote.feeds.length, remote.feed.aborted]).toEqual([2, sent, 1, true])
  })

  it('检查通过后仍被拒绝是 dsh 自己的答复：每次退避各检查一次，不连续重发', async () => {
    const remote = new FakeRemote()
    const { connection, checks } = await guarded(remote, [{ kind: 'ready' }])
    remote.answer('send', REFUSED)
    expect(await connection.call('send', { text: 'a' })).toEqual({ ok: false, reason: 'network' })
    expect([remote.postsOf('send').length, checks.length, remote.last.status]).toEqual([2, 2, 'online'])
  })

  it('直接调用被拒绝：重新登录后重发并得到结果；已被吊销就说明原因', async () => {
    const remote = new FakeRemote()
    const { connection, checks } = await guarded(remote, [{ kind: 'ready' }, { kind: 'ready' }, { kind: 'problem', problem: { kind: 'revoked' } }])
    refuseOnce(remote, 'send', { ok: true, value: { ok: 1 } })
    expect(await connection.call('send', { text: 'a' })).toEqual({ ok: true, value: { ok: 1 } })
    remote.answer('send', REFUSED)
    expect(await connection.call('send', { text: 'b' })).toEqual({ ok: false, reason: 'network' })
    expect(remote.postsOf('send')).toHaveLength(3)
    expect(remote.last).toMatchObject({ status: 'auth-expired', homeProblem: { kind: 'revoked' } })
    // 已经说明原因之后不再检查
    expect([await connection.recheck(), checks.length]).toEqual([false, 3])
  })

  it('同时被拒绝的多个请求共用一次检查；检查没有连上时不重发，连接照旧', async () => {
    const remote = new FakeRemote()
    const { connection, checks } = await guarded(remote, [{ kind: 'ready' }, { kind: 'retry' }])
    remote.answer('send', REFUSED)
    const results = await Promise.all([connection.call('send', { n: 1 }), connection.call('send', { n: 2 })])
    expect(results).toEqual([{ ok: false, reason: 'network' }, { ok: false, reason: 'network' }])
    expect([checks.length, remote.postsOf('send').length, remote.last.status]).toEqual([2, 2, 'online'])
  })

  it('检查时取得新的地址：用新地址重新开始', async () => {
    const remote = new FakeRemote()
    const { connection } = await guarded(remote, [{ kind: 'ready' }])
    remote.answer('send', REFUSED)
    remote.base = 'https://dsh.example.test:13443/'
    expect(await connection.call('send', {})).toEqual({ ok: false, reason: 'network' })
    await vi.advanceTimersByTimeAsync(0)
    expect([connection.baseUrl(), remote.feeds.length, remote.postsOf('send').length]).toEqual(['https://dsh.example.test:13443/', 2, 1])
  })

  const FORBIDDEN: ApiResult = { ok: false, reason: 'forbidden-host' }

  it('检查通过后 dsh 仍以 403 拒绝：直接调用得到真实原因', async () => {
    const remote = new FakeRemote()
    const { connection, checks } = await guarded(remote, [{ kind: 'ready' }])
    remote.answer('send', FORBIDDEN)
    expect(await connection.call('send', {})).toEqual(FORBIDDEN)
    expect([remote.postsOf('send').length, checks.length, remote.last.status]).toEqual([2, 2, 'online'])
  })

  it('检查通过后 dsh 仍以 403 拒绝增量 state：说明被拒绝，停止全部重试', async () => {
    const remote = new FakeRemote()
    const { checks } = await guarded(remote, [{ kind: 'ready' }])
    const before = remote.postsOf('state').length
    remote.answer('state', FORBIDDEN)
    remote.feed.callbacks.onChunk(frame('b:2', 'revision', { revision: 11 }))
    await vi.advanceTimersByTimeAsync(120_000)
    expect([remote.last.status, checks.length, remote.postsOf('state').length - before]).toEqual(['forbidden-host', 2, 2])
    expect([remote.feeds.length, remote.feed.aborted]).toEqual([1, true])
  })

  it('检查通过后 dsh 仍以 403 拒绝长连接：说明被拒绝，不再重连；401 仍按断线重连', async () => {
    for (const [answer, status, feeds] of [
      [FORBIDDEN, 'forbidden-host', 2],
      [REFUSED, 'reconnecting', 3]
    ] as const) {
      const remote = new FakeRemote()
      await guarded(remote, [{ kind: 'ready' }])
      remote.feed.callbacks.onEnd(false)
      for (let i = 0; i < 2 && remote.last.status !== 'forbidden-host'; i += 1) {
        await vi.advanceTimersByTimeAsync(10_000)
        remote.feed.callbacks.onResponse(softenRefusal(answer, true, remote.feed.confirmed) as { ok: false; reason: FailureReason })
      }
      expect([remote.last.status, remote.feeds.length]).toEqual([status, feeds])
      await vi.advanceTimersByTimeAsync(120_000)
      if (answer === FORBIDDEN) expect(remote.feeds).toHaveLength(2)
    }
  })

  it('长连接第一次被拒绝时还没有确认，先检查再说', async () => {
    const remote = new FakeRemote()
    await guarded(remote, [{ kind: 'ready' }])
    expect(remote.feed.confirmed).toBe(false)
  })

  // 旧的一轮连接里开始、还没有结果的检查
  const switching = async () => {
    const remote = new FakeRemote()
    const pending: ((p: Prepared) => void)[] = []
    const { connection } = await guarded(remote, [{ kind: 'ready' }])
    remote.prepare = () => new Promise((resolve) => pending.push(resolve))
    remote.answer('send', REFUSED)
    const old = connection.call('send', { from: 'old' })
    await vi.advanceTimersByTimeAsync(0)
    const restarting = connection.start()
    pending[1]!({ kind: 'ready' })
    await restarting
    remote.feed.callbacks.onResponse({ ok: true })
    remote.feed.callbacks.onChunk(frame('b:1', 'hello', { revision: 10, boot: 'x' }))
    await vi.advanceTimersByTimeAsync(0)
    const fresh = connection.call('send', { from: 'new' })
    await vi.advanceTimersByTimeAsync(0)
    expect(pending).toHaveLength(3)
    const sent = (from: string): number => remote.postsOf('send').filter((p) => (p as { from: string }).from === from).length
    return { remote, connection, pending, old, fresh, sent }
  }

  it('旧一轮的检查说已被吊销，不会终止重新开始后的连接', async () => {
    const { remote, pending, old, fresh, sent } = await switching()
    pending[0]!({ kind: 'problem', problem: { kind: 'revoked' } })
    expect(await old).toEqual({ ok: false, reason: 'network' })
    expect([remote.last.status, remote.last.homeProblem, sent('old'), sent('new')]).toEqual(['online', undefined, 1, 1])
    pending[2]!({ kind: 'ready' })
    await fresh
    expect([remote.last.status, sent('new')]).toEqual(['online', 2])
  })

  it('旧一轮的检查通过，不会让新的请求提前重发，也不清除新一轮的检查', async () => {
    const { remote, connection, pending, old, fresh, sent } = await switching()
    pending[0]!({ kind: 'ready' })
    await old
    expect([sent('old'), sent('new')]).toEqual([1, 1])
    // 新一轮的检查仍由后来的请求共用
    const another = connection.call('send', { from: 'new' })
    await vi.advanceTimersByTimeAsync(0)
    expect(pending).toHaveLength(3)
    pending[2]!({ kind: 'problem', problem: { kind: 'revoked' } })
    await Promise.all([fresh, another])
    expect(sent('new')).toBe(2)
    expect(remote.last).toMatchObject({ status: 'auth-expired', homeProblem: { kind: 'revoked' } })
  })

  it('检查本身出错时按没有连上处理，下一次重新检查', async () => {
    const remote = new FakeRemote()
    const { connection } = await guarded(remote, [{ kind: 'ready' }])
    remote.prepare = () => Promise.reject(new Error('x'))
    expect(await connection.recheck()).toBe(false)
    remote.prepare = () => Promise.resolve({ kind: 'ready' })
    expect(await connection.recheck()).toBe(true)
  })

  it('没有绑定时不做检查，也不影响当前连接', async () => {
    const remote = new FakeRemote()
    const connection = await online(remote)
    expect(await connection.recheck()).toBe(false)
    expect([remote.last.status, remote.feeds.length]).toEqual(['online', 1])
  })
})
