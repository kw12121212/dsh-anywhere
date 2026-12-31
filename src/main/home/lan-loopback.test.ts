// 同机 Windows + WSL：dsh 的局域网路线同时试局域网地址与 127.0.0.1:13085，自动选路先等后者的结果。
// 计时器用假时钟、网络用真实 TLS：时序断言不受机器快慢影响。
import { generateKeyPairSync } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { Socket, connect, createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TLSSocket } from 'node:tls'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeDirectory } from './directory'
import { sendOver } from './http'
import { HomeConnector, LAN_LOOPBACK_BUDGET_MS, LAN_LOOPBACK_HOST, LAN_LOOPBACK_PORT, LAN_MAIN_BUDGET_MS, ROUTE_TIMINGS, RouteError } from './routes'
import type { HomeTarget, HomeTrust, Route, RoutePreference, RouteStatus, RouteTimings } from './routes'
import { parseServiceConfig } from './service-config'
import { FakeHome, HOST, LAN, LINE, REFUSED, RELAY, SILENT, backupCA, deviceCA, deviceCertificate, homeCA, publicCA, serverLeaf } from './testkit'

const lan: Route = { kind: 'lan', host: LAN, port: 13080 }
const relay: Route = { kind: 'relay', host: RELAY, port: 13080 }
const tail: Route = { kind: 'tailscale', host: HOST, port: 13080 }
const AT_LAN = `${LAN}:13080`
const AT_RELAY = `${RELAY}:13080`
const AT_TAIL = `${HOST}:13080`
const LOOPBACK = '127.0.0.1:13085'

const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
const trust: HomeTrust = {
  roots: [homeCA.cert, backupCA.cert],
  systemRoots: [publicCA.cert],
  device: () => ({ key: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string, chain: deviceCertificate(publicKey, 'pc') + deviceCA.cert })
}

const cleanups: (() => void)[] = []
const start = async (...args: Parameters<typeof FakeHome.start>): Promise<FakeHome> => {
  const home = await FakeHome.start(...args)
  cleanups.push(() => home.close())
  return home
}
beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }))
afterEach(() => {
  vi.useRealTimers()
  cleanups.splice(0).forEach((f) => f())
})

const FAILS = (code: string) => (): Socket => {
  const s = new Socket()
  queueMicrotask(() => s.destroy(Object.assign(new Error('x'), { code })))
  return s
}
const THROWS = (): Socket => {
  throw new Error('拨号同步抛错')
}
// 真实网络事件的往返；不推进假时钟。
const io = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r))
}
const until = async (ready: () => boolean): Promise<void> => {
  while (!ready()) await new Promise((r) => setImmediate(r))
}
const elapse = async (ms: number): Promise<void> => {
  vi.advanceTimersByTime(ms)
  await io()
}

// Gate 挡在 home 前面：连得上，但 open 之前握手没有回应。
interface Gate {
  dial(): Socket
  open(): void
}
async function gate(home: FakeHome): Promise<Gate> {
  let open = (): void => {}
  const opened = new Promise<void>((r) => (open = r))
  const proxy = createServer((client) => {
    client.on('error', () => {})
    void opened.then(() => {
      const up = connect(home.port, '127.0.0.1')
      up.on('error', () => {})
      client.on('close', () => up.destroy())
      client.pipe(up).pipe(client)
    })
  })
  await new Promise<void>((r) => proxy.listen(0, '127.0.0.1', r))
  cleanups.push(() => void proxy.close())
  return { dial: () => connect((proxy.address() as { port: number }).port, '127.0.0.1'), open }
}
// 这个家完成了几次握手；服务端完成时，客户端已经核对过证书。
function handshakes(home: FakeHome): { count: number; sockets: Socket[] } {
  const seen = { count: 0, sockets: [] as Socket[] }
  home.server.on('secureConnection', (s) => {
    seen.count += 1
    seen.sockets.push(s)
  })
  return seen
}

type Peer = FakeHome | (() => Socket)
const inTurn = (...peers: (() => Socket)[]) => (): Socket => peers.shift()!()
class Net {
  readonly dials: string[] = []
  readonly raws: Socket[] = []
  constructor(readonly peers: Record<string, Peer>) {}
  readonly dial = (host: string, port: number): Socket => {
    const at = `${host}:${port}`
    this.dials.push(at)
    const peer = this.peers[at] ?? REFUSED
    const raw = peer instanceof FakeHome ? connect(peer.port, '127.0.0.1') : peer()
    this.raws.push(raw)
    return raw
  }
  // 最近一次拨 at 的连接。
  raw(at: string): Socket {
    return this.raws[this.dials.lastIndexOf(at)]!
  }
  forget(): void {
    this.dials.length = 0
    this.raws.length = 0
  }
}

interface Options {
  preference?: RoutePreference
  timings?: RouteTimings
  target?: Partial<HomeTarget>
  statuses?: RouteStatus[]
}
function connector(net: Net, { preference = 'auto', timings = ROUTE_TIMINGS, target = {}, statuses = [] }: Options = {}): HomeConnector {
  const c = new HomeConnector(
    () => ({ routes: [lan, relay, tail], systemTrustOnTailscale: false, lanLoopback: true, ...target }),
    trust,
    net.dial,
    timings,
    (_port, s) => statuses.push(s)
  )
  c.setPreference(preference)
  return c
}
const open = (c: HomeConnector): Promise<TLSSocket> => c.open(HOST, 13080)
const now = (c: HomeConnector): RouteStatus => c.status(HOST, 13080)
const failure = (opening: Promise<TLSSocket>): Promise<RouteError> =>
  opening.then(
    () => Promise.reject(new Error('不该连上')),
    (e: RouteError) => e
  )
const on = (route: Route['kind'], preference: RoutePreference = 'auto'): RouteStatus => ({ phase: 'connected', route, preference, failures: {} })

// 等一次连接的结果，同时能看它有没有结束。
function watch(opening: Promise<TLSSocket>): { ended: boolean; result: Promise<TLSSocket> } {
  const w = { ended: false, result: opening }
  opening.then(
    () => (w.ended = true),
    () => (w.ended = true)
  )
  return w
}
const imposters = [serverLeaf(publicCA), serverLeaf(homeCA, 'other.test')]
const BOTH = ['auto', 'lan'] as const

// [req:home-route-selection#same-machine-lan-loopback]
describe('同机局域网入口（same-machine-lan-loopback）', () => {
  it('lan loopback is attempted in parallel without waiting for the primary budget', async () => {
    expect([LAN_LOOPBACK_HOST, LAN_LOOPBACK_PORT, LAN_MAIN_BUDGET_MS, LAN_LOOPBACK_BUDGET_MS]).toEqual(['127.0.0.1', 13085, 5_000, 5_000])
    const home = await start()
    for (const primary of [SILENT, REFUSED, FAILS('ETIMEDOUT'), FAILS('ENOTFOUND'), THROWS]) {
      for (const preference of BOTH) {
        const net = new Net({ [AT_LAN]: primary, [LOOPBACK]: home })
        const statuses: RouteStatus[] = []
        const c = connector(net, { preference, statuses })
        const opening = open(c)
        expect(net.dials, '一开始就同时拨').toEqual([AT_LAN, LOOPBACK])
        // 假时钟没有走
        const socket = await opening
        expect(now(c)).toEqual(on('lan', preference))
        expect(statuses.map((s) => [s.phase, s.failures]), '局域网地址失败不算这条路线失败').toEqual([['switching', {}], ['connected', {}]])
        expect(vi.getTimerCount(), '计时器全部清除').toBe(0)
        if (primary === SILENT) expect(net.raws[0]!.destroyed, '落败的已断开').toBe(true)
        await elapse(60_000)
        expect([net.dials.length, socket.destroyed], '预算不影响已核对的连接').toEqual([2, false])
        socket.destroy()
      }
    }

    // 局域网地址先核对完，同样立即断开回环
    for (const preference of BOTH) {
      const net = new Net({ [AT_LAN]: home, [LOOPBACK]: SILENT })
      const c = connector(net, { preference })
      const socket = await open(c)
      expect([now(c), net.raw(LOOPBACK).destroyed, vi.getTimerCount()]).toEqual([on('lan', preference), true, 0])
      await elapse(60_000)
      expect([net.dials, socket.destroyed]).toEqual([[AT_LAN, LOOPBACK], false])
      socket.destroy()
    }
  })

  // [req:home-route-selection#staggered-routes]
  it('auto does not let a verified relay win before the loopback attempt resolves', async () => {
    const home = await start()
    const relayHome = await start()
    const relayed = handshakes(relayHome)
    const verified = async (n: number): Promise<void> => {
      await until(() => relayed.count === n)
      await io()
    }

    // 中转按 0.8 秒启动并核对完，仍等回环；回环随后连上，用局域网
    const loopback = await gate(home)
    const net = new Net({ [AT_LAN]: SILENT, [LOOPBACK]: loopback.dial, [AT_RELAY]: relayHome, [AT_TAIL]: relayHome })
    const c = connector(net)
    const first = watch(open(c))
    vi.advanceTimersByTime(799)
    expect(net.dials).toEqual([AT_LAN, LOOPBACK])
    vi.advanceTimersByTime(1)
    expect(net.dials).toEqual([AT_LAN, LOOPBACK, AT_RELAY])
    await verified(1)
    await elapse(4_000)
    expect([first.ended, net.dials], '有了存着的连接就不再启动别的').toEqual([false, [AT_LAN, LOOPBACK, AT_RELAY]])
    expect(net.raw(AT_LAN).destroyed, '局域网地址仍在试').toBe(false)
    loopback.open()
    ;(await first.result).destroy()
    expect([now(c), net.raw(AT_RELAY).destroyed, vi.getTimerCount()]).toEqual([on('lan'), true, 0])

    // 局域网地址随后连上，同样用局域网
    const primary = await gate(home)
    const late = new Net({ [AT_LAN]: primary.dial, [LOOPBACK]: SILENT, [AT_RELAY]: relayHome })
    const d = connector(late)
    const second = open(d)
    vi.advanceTimersByTime(800)
    await verified(2)
    primary.open()
    ;(await second).destroy()
    expect([now(d), late.raw(AT_RELAY).destroyed]).toEqual([on('lan'), true])

    // 回环一直没有回应：到它的 5 秒预算才用中转，并断开局域网地址
    const primaryLeft = { ...ROUTE_TIMINGS, lanMainBudgetMs: 9_000 }
    const away = new Net({ [AT_LAN]: SILENT, [LOOPBACK]: SILENT, [AT_RELAY]: relayHome })
    const e = connector(away, { timings: primaryLeft })
    const third = watch(open(e))
    vi.advanceTimersByTime(800)
    await verified(3)
    await elapse(4_199)
    expect(third.ended).toBe(false)
    vi.advanceTimersByTime(1)
    const socket = await third.result
    expect([now(e), socket.destroyed, away.raws.map((s) => s.destroyed)]).toEqual([on('relay'), false, [true, true, false]])
    expect(vi.getTimerCount()).toBe(0)
    socket.destroy()

    // 回环立即不成：不再等，中转核对完就用
    const none = new Net({ [AT_LAN]: SILENT, [AT_RELAY]: relayHome })
    const f = connector(none)
    const fourth = open(f)
    await until(() => none.raw(LOOPBACK).destroyed)
    vi.advanceTimersByTime(800)
    await verified(4)
    ;(await fourth).destroy()
    expect([now(f), none.dials]).toEqual([on('relay'), [AT_LAN, LOOPBACK, AT_RELAY]])

    // 存下一条时，立即断开其它已经在试的
    const slow = new Net({ [AT_LAN]: SILENT, [LOOPBACK]: SILENT, [AT_RELAY]: SILENT, [AT_TAIL]: relayHome })
    const g = connector(slow)
    const fifth = open(g)
    vi.advanceTimersByTime(2_000)
    expect(slow.dials).toEqual([AT_LAN, LOOPBACK, AT_RELAY, AT_TAIL])
    await verified(5)
    expect(slow.raws.map((s) => s.destroyed)).toEqual([false, false, true, false])
    vi.advanceTimersByTime(3_000)
    ;(await fifth).destroy()
    expect([now(g), slow.dials.length]).toEqual([on('tailscale'), 4])
  })

  // [req:home-route-selection#sticky-route]
  it('auto probes loopback before reusing a remembered relay', async () => {
    const home = await start()
    for (const [kind, at] of [['relay', AT_RELAY], ['tailscale', AT_TAIL]] as const) {
      const net = new Net({ [at]: home })
      const c = connector(net)
      const remember = async (): Promise<void> => {
        net.peers[at] = home
        net.peers[AT_LAN] = net.peers[LOOPBACK] = REFUSED
        ;(await open(c)).destroy()
        expect(now(c)).toEqual(on(kind))
        net.forget()
      }
      await remember()

      // 回环不可用：记住的路线照用，不拨局域网地址
      ;(await open(c)).destroy()
      expect([net.dials, now(c)]).toEqual([[LOOPBACK, at], on(kind)])

      // 回环可用：即使记住的路线先核对完，也改用局域网
      const loopback = await gate(home)
      net.forget()
      const rival = await start()
      const done = handshakes(rival)
      net.peers[at] = rival
      net.peers[LOOPBACK] = loopback.dial
      const switching = watch(open(c))
      await until(() => done.count === 1)
      await elapse(4_999)
      expect([switching.ended, net.dials], '存着记住的路线时，也不去拨局域网地址').toEqual([false, [LOOPBACK, at]])
      loopback.open()
      ;(await switching.result).destroy()
      expect([now(c), net.raw(at).destroyed, vi.getTimerCount()]).toEqual([on('lan'), true, 0])

      // 记住的路线没有回应：3 秒后才拨局域网地址，回环不再试
      await remember()
      net.peers[at] = SILENT
      net.peers[AT_LAN] = home
      const waiting = open(c)
      await elapse(2_999)
      expect(net.dials).toEqual([LOOPBACK, at])
      vi.advanceTimersByTime(1)
      expect(net.dials).toEqual([LOOPBACK, at, AT_LAN])
      ;(await waiting).destroy()
      expect(now(c)).toEqual(on('lan'))

      // 记住的路线失败：立即拨局域网地址，回环仍是最初那一次
      await remember()
      net.peers[at] = REFUSED
      net.peers[LOOPBACK] = SILENT
      net.peers[AT_LAN] = home
      ;(await open(c)).destroy()
      expect([net.dials, now(c)]).toEqual([[LOOPBACK, at, AT_LAN], on('lan')])
      expect(net.raw(LOOPBACK).destroyed).toBe(true)
    }

    // 记住的是局域网：两个地址同时试，别的路线仍等 3 秒
    const net = new Net({ [LOOPBACK]: home, [AT_RELAY]: home })
    const c = connector(net)
    ;(await open(c)).destroy()
    net.forget()
    net.peers[AT_LAN] = net.peers[LOOPBACK] = SILENT
    const opening = open(c)
    await elapse(2_999)
    expect(net.dials).toEqual([AT_LAN, LOOPBACK])
    vi.advanceTimersByTime(1)
    expect(net.dials).toEqual([AT_LAN, LOOPBACK, AT_RELAY])
    await io()
    vi.advanceTimersByTime(2_000)
    ;(await opening).destroy()
    expect(now(c)).toEqual(on('relay'))
  })

  it('primary untrusted still accepts a trusted loopback', async () => {
    const home = await start()
    for (const leaf of imposters) {
      const stranger = await start(leaf)
      for (const preference of BOTH) {
        const loopback = await gate(home)
        const net = new Net({ [AT_LAN]: stranger, [LOOPBACK]: loopback.dial, [AT_RELAY]: home })
        const c = connector(net, { preference })
        const opening = watch(open(c))
        await until(() => net.raw(AT_LAN).destroyed)
        await io()
        expect([opening.ended, net.raw(LOOPBACK).destroyed, net.dials]).toEqual([false, false, [AT_LAN, LOOPBACK]])
        loopback.open()
        ;(await opening.result).destroy()
        expect([now(c), net.dials]).toEqual([on('lan', preference), [AT_LAN, LOOPBACK]])
      }
      expect(stranger.seen, '没有向它发送内容').toEqual([])
    }
  })

  it('primary untrusted and loopback failure make lan untrusted', async () => {
    const home = await start()
    const stranger = await start(imposters[0])
    for (const loopback of [REFUSED, FAILS('ECONNRESET'), THROWS, SILENT, stranger]) {
      const fail = async (net: Net, preference: RoutePreference): Promise<[HomeConnector, RouteError]> => {
        const c = connector(net, { preference })
        const failing = failure(open(c))
        await until(() => net.raw(AT_LAN).destroyed)
        await elapse(LAN_LOOPBACK_BUDGET_MS)
        return [c, await failing]
      }
      // 固定时停止
      const net = new Net({ [AT_LAN]: stranger, [LOOPBACK]: loopback, [AT_RELAY]: home })
      const [fixed, e] = await fail(net, 'lan')
      expect([e.untrusted, e.failures]).toEqual(['lan', { lan: 'untrusted' }])
      expect(now(fixed)).toEqual({ phase: 'untrusted', route: 'lan', preference: 'lan', failures: { lan: 'untrusted' } })
      await elapse(60_000)
      expect([net.dials.length, vi.getTimerCount()]).toEqual([2, 0])
      // 自动时是「不在家」，继续别的路线
      const [, all] = await fail(new Net({ [AT_LAN]: stranger, [LOOPBACK]: loopback }), 'auto')
      expect([all.untrusted, all.failures]).toEqual([null, { lan: 'untrusted', relay: 'refused', tailscale: 'refused' }])
    }
    const net = new Net({ [AT_LAN]: stranger, [AT_RELAY]: home })
    const c = connector(net)
    ;(await open(c)).destroy()
    expect([now(c), net.dials]).toEqual([on('relay'), [AT_LAN, LOOPBACK, AT_RELAY]])
    expect(stranger.seen).toEqual([])
  })

  it('untrusted loopback does not prevent the primary from winning', async () => {
    const home = await start()
    for (const leaf of imposters) {
      const stranger = await start(leaf)
      for (const preference of BOTH) {
        const primary = await gate(home)
        const net = new Net({ [AT_LAN]: primary.dial, [LOOPBACK]: stranger, [AT_RELAY]: home })
        const c = connector(net, { preference })
        const opening = watch(open(c))
        await until(() => net.raw(LOOPBACK).destroyed)
        await io()
        expect([opening.ended, net.raw(AT_LAN).destroyed]).toEqual([false, false])
        primary.open()
        ;(await opening.result).destroy()
        expect([now(c), net.dials]).toEqual([on('lan', preference), [AT_LAN, LOOPBACK]])
      }
      // 局域网地址也不成时，按局域网地址的原因
      const e = await failure(open(connector(new Net({ [LOOPBACK]: stranger }), { preference: 'lan' })))
      expect([e.untrusted, e.failures]).toEqual([null, { lan: 'refused' }])
      expect(stranger.seen).toEqual([])
    }
  })

  // [req:home-route-selection#manual-route-choice]
  it('fixed lan uses parallel loopback and never switches routes', async () => {
    const home = await start()
    // 局域网地址没有回应时不等它的预算
    const quick = new Net({ [AT_LAN]: SILENT, [LOOPBACK]: home })
    const q = connector(quick, { preference: 'lan' })
    const opening = open(q)
    expect(quick.dials).toEqual([AT_LAN, LOOPBACK])
    ;(await opening).destroy()
    expect(now(q)).toEqual(on('lan', 'lan'))

    // 两个都不成：说明局域网地址的原因，不换路线
    for (const [primary, reason] of [[REFUSED, 'refused'], [FAILS('ETIMEDOUT'), 'timeout'], [FAILS('ENOTFOUND'), 'dns'], [THROWS, 'other']] as const) {
      for (const loopback of [REFUSED, FAILS('ETIMEDOUT'), THROWS]) {
        const net = new Net({ [AT_LAN]: primary, [LOOPBACK]: loopback, [AT_RELAY]: home, [AT_TAIL]: home })
        const c = connector(net, { preference: 'lan' })
        const e = await failure(open(c))
        expect([e.untrusted, e.failures]).toEqual([null, { lan: reason }])
        expect(vi.getTimerCount()).toBe(0)
        await elapse(60_000)
        expect(net.dials).toEqual([AT_LAN, LOOPBACK])
        expect(now(c)).toEqual({ phase: 'offline', route: 'lan', preference: 'lan', failures: { lan: reason } })
        net.peers[LOOPBACK] = home
        ;(await open(c)).destroy()
        expect(now(c), '恢复后仍是局域网').toEqual(on('lan', 'lan'))
      }
    }

    // 没有配置局域网：直接说明，不拨回环
    const net = new Net({ [LOOPBACK]: home })
    const c = connector(net, { preference: 'lan', target: { routes: [relay, tail] } })
    expect((await failure(open(c))).failures).toEqual({ lan: 'unavailable' })
    expect(net.dials).toEqual([])
  })

  it('lan attempts are bounded and shared selection stays within the twelve second deadline', async () => {
    // 哪一个没有回应，都在自己的 5 秒预算结束；原因总是局域网地址的
    for (const [primary, loopback, reason] of [[SILENT, SILENT, 'timeout'], [SILENT, REFUSED, 'timeout'], [REFUSED, SILENT, 'refused']] as const) {
      const net = new Net({ [AT_LAN]: primary, [LOOPBACK]: loopback })
      const opening = watch(open(connector(net, { preference: 'lan' })))
      const failing = failure(opening.result)
      await elapse(4_999)
      expect(opening.ended).toBe(false)
      await elapse(1)
      expect(opening.ended).toBe(true)
      expect((await failing).failures).toEqual({ lan: reason })
      expect([net.raws.map((s) => s.destroyed), vi.getTimerCount()]).toEqual([[true, true], 0])
      await elapse(60_000)
      expect(net.dials).toEqual([AT_LAN, LOOPBACK])
    }

    // 两个预算各算各的：先到期的不影响另一个
    const home = await start()
    for (const [budgets, slow] of [[{ lanMainBudgetMs: 1_000 }, LOOPBACK], [{ lanLoopbackBudgetMs: 1_000 }, AT_LAN]] as const) {
      const held = await gate(home)
      const net = new Net({ [AT_LAN]: SILENT, [LOOPBACK]: SILENT, [slow]: held.dial })
      const c = connector(net, { preference: 'lan', timings: { ...ROUTE_TIMINGS, ...budgets } })
      const opening = open(c)
      await elapse(1_000)
      expect([net.raw(slow).destroyed, net.raw(slow === LOOPBACK ? AT_LAN : LOOPBACK).destroyed]).toEqual([false, true])
      held.open()
      ;(await opening).destroy()
      expect(now(c)).toEqual(on('lan', 'lan'))
    }

    // 自动时全部没有回应：整轮 12 秒
    const net = new Net({ [AT_LAN]: SILENT, [LOOPBACK]: SILENT, [AT_RELAY]: SILENT, [AT_TAIL]: SILENT })
    const opening = watch(open(connector(net)))
    const failing = failure(opening.result)
    await elapse(11_999)
    expect(opening.ended).toBe(false)
    vi.advanceTimersByTime(1)
    expect((await failing).failures).toEqual({ lan: 'timeout', relay: 'timeout', tailscale: 'timeout' })
    expect([net.dials, vi.getTimerCount()]).toEqual([[AT_LAN, LOOPBACK, AT_RELAY, AT_TAIL], 0])
    await io()
    expect(net.raws.every((s) => s.destroyed)).toBe(true)

    // 整轮时限先到：两个一起断开
    const short = new Net({ [AT_LAN]: SILENT, [LOOPBACK]: SILENT })
    const cut = failure(open(connector(short, { preference: 'lan', timings: { ...ROUTE_TIMINGS, deadlineMs: 1_000 } })))
    vi.advanceTimersByTime(1_000)
    expect((await cut).failures).toEqual({ lan: 'timeout' })
    expect([short.raws.map((s) => s.destroyed), vi.getTimerCount()]).toEqual([[true, true], 0])
  })

  it('loopback is never attempted for fixed relay tailscale or non-dsh targets', async () => {
    const home = await start()
    for (const preference of ['relay', 'tailscale'] as const) {
      for (const peers of [{ [LOOPBACK]: home }, { [LOOPBACK]: home, [AT_RELAY]: home, [AT_TAIL]: home }] as Record<string, Peer>[]) {
        const net = new Net(peers)
        await open(connector(net, { preference })).then(
          (s) => s.destroy(),
          () => {}
        )
        expect(net.dials).toEqual([preference === 'relay' ? AT_RELAY : AT_TAIL])
      }
    }
    for (const [lanLoopback, dials] of [[undefined, [AT_LAN, AT_RELAY, AT_TAIL]], [false, [AT_LAN, AT_RELAY, AT_TAIL]], [true, [AT_LAN, LOOPBACK, AT_RELAY, AT_TAIL]]] as const) {
      const net = new Net({})
      expect((await failure(open(connector(net, { target: { lanLoopback } })))).failures).toEqual({ lan: 'refused', relay: 'refused', tailscale: 'refused' })
      expect(net.dials).toEqual(dials)
    }

    // 哪些端口算 dsh 由 HomeDirectory 决定
    const net = new Net({})
    const dir = mkdtempSync(join(tmpdir(), 'lan-loopback-'))
    try {
      const directory = new HomeDirectory(parseServiceConfig(LINE).config, dir, trust, net.dial, () => 0, () => {})
      const probes = async (port: number): Promise<boolean> => {
        net.forget()
        await failure(directory.connector.open(HOST, port))
        expect(net.dials).toContain(`${LAN}:${port}`)
        return net.dials.includes(LOOPBACK)
      }
      expect(await probes(13080), '没有发现内容时按约定端口').toBe(true)
      expect(await probes(18791), '发现入口').toBe(false)
      const service = (port: number): unknown => ({ url: `https://${HOST}:${port}`, routes: [{ kind: 'lan', dial: `${LAN}:${port}` }] })
      home.discoveryReply = () => ({ status: 200, body: JSON.stringify({ schema: 'dsh-discovery/1', services: { dsh: service(14000), updates: service(18792), diagnostics: service(18793) } }) })
      net.peers[`${LAN}:18791`] = home
      await directory.discover()
      delete net.peers[`${LAN}:18791`]
      expect(await probes(14000), '发现内容给出的 dsh 端口').toBe(true)
      for (const port of [18791, 18792, 18793]) expect(await probes(port), `发现、更新、诊断 ${port}`).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('concurrent opens keep their own lan attempts and cleanup', async () => {
    const home = await start()
    const [one, two] = [await gate(home), await gate(home)]
    const net = new Net({ [AT_LAN]: SILENT, [LOOPBACK]: inTurn(one.dial, two.dial) })
    const c = connector(net)
    const first = open(c)
    const second = watch(open(c))
    expect(net.dials).toEqual([AT_LAN, LOOPBACK, AT_LAN, LOOPBACK])
    // 网络与偏好变化不打断在途的连接，只是不让它们改写之后的选择
    c.networkChanged()
    c.setPreference('relay')
    await io()
    expect(net.raws.map((s) => s.destroyed)).toEqual([false, false, false, false])
    one.open()
    const a = await first
    expect(net.raws.map((s) => s.destroyed), '只清理自己的').toEqual([true, false, false, false])
    expect([a.destroyed, second.ended]).toEqual([false, false])
    two.open()
    const b = await second.result
    expect(net.raws.map((s) => s.destroyed)).toEqual([true, false, true, false])
    expect([a.destroyed, b.destroyed, vi.getTimerCount()]).toEqual([false, false, 0])
    expect(now(c)).toEqual({ phase: 'switching', route: null, preference: 'relay', failures: {} })
    a.destroy()
    b.destroy()
  })

  it('closed held route is discarded and the next route is tried', async () => {
    const home = await start()
    const dying = await start()
    const held = handshakes(dying)
    // 存着的连接被对方断开；之后回环到期
    const dropHeld = async (n: number, raw: Socket): Promise<void> => {
      await until(() => held.count === n)
      await io()
      held.sockets.at(-1)!.destroy()
      await until(() => raw.destroyed)
      await io()
    }

    const net = new Net({ [AT_LAN]: SILENT, [LOOPBACK]: SILENT, [AT_RELAY]: dying, [AT_TAIL]: home })
    const c = connector(net)
    const first = open(c)
    vi.advanceTimersByTime(800)
    await dropHeld(1, net.raw(AT_RELAY))
    vi.advanceTimersByTime(4_199)
    expect(net.dials).toEqual([AT_LAN, LOOPBACK, AT_RELAY])
    vi.advanceTimersByTime(1)
    const socket = await first
    expect([net.dials, socket.destroyed, now(c)]).toEqual([[AT_LAN, LOOPBACK, AT_RELAY, AT_TAIL], false, on('tailscale')])
    socket.destroy()

    // 为它让路而断开的那条，重新试
    const again = new Net({ [AT_LAN]: SILENT, [LOOPBACK]: SILENT, [AT_RELAY]: inTurn(SILENT, () => connect(home.port, '127.0.0.1')), [AT_TAIL]: dying })
    const d = connector(again)
    const second = open(d)
    vi.advanceTimersByTime(2_000)
    await dropHeld(2, again.raw(AT_TAIL))
    vi.advanceTimersByTime(3_000)
    ;(await second).destroy()
    expect([again.dials, now(d)]).toEqual([[AT_LAN, LOOPBACK, AT_RELAY, AT_TAIL, AT_RELAY], on('relay')])

    // 没有别的路线了：等还在试的局域网地址
    const primary = await gate(home)
    const last = new Net({ [AT_LAN]: primary.dial, [LOOPBACK]: SILENT, [AT_RELAY]: dying })
    const e = connector(last, { target: { routes: [lan, relay] }, timings: { ...ROUTE_TIMINGS, lanLoopbackBudgetMs: 1_000 } })
    const third = watch(open(e))
    vi.advanceTimersByTime(800)
    await dropHeld(3, last.raw(AT_RELAY))
    await elapse(200)
    expect(third.ended).toBe(false)
    primary.open()
    ;(await third.result).destroy()
    expect(now(e)).toEqual(on('lan'))

    // 全都不成：存过的那条也算失败
    const none = new Net({ [AT_LAN]: SILENT, [LOOPBACK]: SILENT, [AT_RELAY]: dying })
    const failing = failure(open(connector(none)))
    vi.advanceTimersByTime(800)
    await dropHeld(4, none.raw(AT_RELAY))
    vi.advanceTimersByTime(4_200)
    const error = await failing
    expect([error.untrusted, error.failures, vi.getTimerCount()]).toEqual([null, { lan: 'timeout', relay: 'other', tailscale: 'refused' }, 0])
  })

  it('等回环时公网路线证书不对：不再启动别的路线，只等局域网', async () => {
    const home = await start()
    const stranger = await start(imposters[0])
    const begin = async (peers: Record<string, Peer>): Promise<{ net: Net; c: HomeConnector; opening: ReturnType<typeof watch> }> => {
      const net = new Net({ [AT_LAN]: SILENT, [AT_RELAY]: stranger, [AT_TAIL]: home, ...peers })
      const c = connector(net)
      const opening = watch(open(c))
      vi.advanceTimersByTime(800)
      await until(() => net.raw(AT_RELAY).destroyed)
      await elapse(2_000)
      expect([opening.ended, net.dials]).toEqual([false, [AT_LAN, LOOPBACK, AT_RELAY]])
      return { net, c, opening }
    }
    const loopback = await gate(home)
    const saved = await begin({ [LOOPBACK]: loopback.dial })
    loopback.open()
    ;(await saved.opening.result).destroy()
    expect(now(saved.c)).toEqual(on('lan'))

    const stopped = await begin({ [LOOPBACK]: SILENT })
    const failing = failure(stopped.opening.result)
    vi.advanceTimersByTime(2_200)
    const e = await failing
    expect([e.untrusted, e.failures]).toEqual(['relay', { lan: 'timeout', relay: 'untrusted' }])
    expect([stopped.net.dials.length, stranger.seen, vi.getTimerCount()]).toEqual([3, [], 0])
  })

  it('lan loopback uses home roots device certificate and canonical host', async () => {
    for (const systemTrustOnTailscale of [false, true]) {
      for (const [leaf, accepted] of [[serverLeaf(homeCA), true], [serverLeaf(backupCA), true], [serverLeaf(publicCA), false], [serverLeaf(homeCA, 'other.test'), false], [serverLeaf(homeCA, '127.0.0.1'), false]] as const) {
        const server = await start(leaf)
        const names: unknown[] = []
        server.server.on('secureConnection', (s) => names.push((s as TLSSocket & { servername?: unknown }).servername))
        const net = new Net({ [LOOPBACK]: server })
        const opening = open(connector(net, { preference: 'lan', target: { systemTrustOnTailscale } }))
        if (accepted) {
          await sendOver(await opening, { method: 'GET', host: HOST, port: 13080, path: '/x' })
          expect(names).toEqual([HOST])
          expect(server.seen[0]).toMatchObject({ device: 'pc', port: 13080, protocol: 'http/1.1' })
        } else {
          expect((await failure(opening)).failures).toEqual({ lan: 'refused' })
          expect(server.seen).toEqual([])
        }
        expect(net.dials).toEqual([AT_LAN, LOOPBACK])
      }
    }
  })
})
