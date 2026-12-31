// 同机 Windows + WSL：dsh 的局域网路线连不上时改走一次 127.0.0.1:13085。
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
import { HomeConnector, LAN_LOOPBACK_HOST, LAN_LOOPBACK_PORT, LAN_MAIN_BUDGET_MS, ROUTE_TIMINGS, RouteError } from './routes'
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

type Peer = FakeHome | (() => Socket)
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

// [req:home-route-selection#same-machine-lan-loopback]
describe('同机局域网回退（same-machine-lan-loopback）', () => {
  it('lan route falls back to loopback when primary fails before trusted tls', async () => {
    expect([LAN_LOOPBACK_HOST, LAN_LOOPBACK_PORT, LAN_MAIN_BUDGET_MS]).toEqual(['127.0.0.1', 13085, 5_000])
    const home = await start()
    // 收下连接、不完成握手就断开
    const hangup = createServer((s) => void s.destroy())
    await new Promise<void>((r) => hangup.listen(0, '127.0.0.1', r))
    cleanups.push(() => void hangup.close())
    const dropped = (): Socket => connect((hangup.address() as { port: number }).port, '127.0.0.1')
    for (const primary of [REFUSED, FAILS('ETIMEDOUT'), FAILS('ENOTFOUND'), FAILS('EHOSTUNREACH'), dropped]) {
      for (const preference of ['auto', 'lan'] as const) {
        const net = new Net({ [AT_LAN]: primary, [LOOPBACK]: home })
        const statuses: RouteStatus[] = []
        const c = connector(net, { preference, statuses })
        ;(await open(c)).destroy()
        // 假时钟没有走：失败后立即回退，不等预算，也不提前拨别的路线
        expect(net.dials).toEqual([AT_LAN, LOOPBACK])
        expect(now(c)).toEqual(on('lan', preference))
        expect(statuses.map((s) => [s.phase, s.failures]), '回退期间不报局域网失败').toEqual([['switching', {}], ['connected', {}]])
        expect(vi.getTimerCount(), '计时器全部清除').toBe(0)
      }
    }
  })

  it('lan route does not fall back on untrusted primary certificate', async () => {
    const home = await start()
    for (const leaf of [serverLeaf(publicCA), serverLeaf(homeCA, 'other.test')]) {
      const stranger = await start(leaf)
      const net = new Net({ [AT_LAN]: stranger, [LOOPBACK]: home, [AT_RELAY]: home })
      const auto = connector(net)
      ;(await open(auto)).destroy()
      expect(net.dials, '自动时继续其他路线').toEqual([AT_LAN, AT_RELAY])
      expect(now(auto)).toEqual(on('relay'))
      net.dials.length = 0
      const fixed = connector(net, { preference: 'lan' })
      const e = await failure(open(fixed))
      expect([e.untrusted, e.failures]).toEqual(['lan', { lan: 'untrusted' }])
      vi.advanceTimersByTime(60_000)
      await io()
      expect(net.dials, '固定时停止').toEqual([AT_LAN])
      expect(now(fixed)).toEqual({ phase: 'untrusted', route: 'lan', preference: 'lan', failures: { lan: 'untrusted' } })
      expect(stranger.seen).toEqual([])
    }
  })

  it('lan route does not fall back after trusted tls is verified', async () => {
    const home = await start()
    for (const preference of ['auto', 'lan'] as const) {
      const net = new Net({ [AT_LAN]: home, [LOOPBACK]: home, [AT_RELAY]: home })
      const c = connector(net, { preference, timings: { ...ROUTE_TIMINGS, lanMainBudgetMs: 50 } })
      const socket = await open(c)
      expect(socket).toBeInstanceOf(TLSSocket)
      expect(vi.getTimerCount()).toBe(0)
      vi.advanceTimersByTime(60_000)
      await io()
      expect(socket.destroyed, '越过预算不影响已核对的连接').toBe(false)
      socket.destroy(Object.assign(new Error('x'), { code: 'ECONNRESET' }))
      await io()
      vi.advanceTimersByTime(60_000)
      await io()
      expect(net.dials).toEqual([AT_LAN])
    }
  })

  it('lan route fallback uses home roots device certificate and canonical host', async () => {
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
          const e = await failure(opening)
          expect([e.untrusted, e.failures]).toEqual(['lan', { lan: 'untrusted' }])
          expect(server.seen).toEqual([])
        }
        expect(net.dials).toEqual([AT_LAN, LOOPBACK])
      }
    }
    // 自动时回退到的地方证书不对，与局域网证书不对同样处理：继续其他路线
    const home = await start()
    const net = new Net({ [LOOPBACK]: await start(serverLeaf(publicCA)), [AT_RELAY]: home })
    const c = connector(net)
    ;(await open(c)).destroy()
    expect(net.dials).toEqual([AT_LAN, LOOPBACK, AT_RELAY])
    expect(now(c)).toEqual(on('relay'))
  })

  it('lan route falls back only for dsh targets', async () => {
    // 没有标记的目标不回退；有标记时也只有局域网这一条回退
    for (const [lanLoopback, dials] of [[undefined, [AT_LAN, AT_RELAY, AT_TAIL]], [false, [AT_LAN, AT_RELAY, AT_TAIL]], [true, [AT_LAN, LOOPBACK, AT_RELAY, AT_TAIL]]] as const) {
      const net = new Net({})
      expect((await failure(open(connector(net, { target: { lanLoopback } })))).failures).toEqual({ lan: 'refused', relay: 'refused', tailscale: 'refused' })
      expect(net.dials).toEqual(dials)
    }
    for (const preference of ['relay', 'tailscale'] as const) {
      const net = new Net({})
      await failure(open(connector(net, { preference })))
      expect(net.dials).toEqual([preference === 'relay' ? AT_RELAY : AT_TAIL])
    }

    // 哪些端口算 dsh 由 HomeDirectory 决定
    const net = new Net({})
    const dir = mkdtempSync(join(tmpdir(), 'lan-loopback-'))
    try {
      const directory = new HomeDirectory(parseServiceConfig(LINE).config, dir, trust, net.dial, () => 0, () => {})
      const fallsBack = async (port: number): Promise<boolean> => {
        net.dials.length = 0
        await failure(directory.connector.open(HOST, port))
        expect(net.dials).toContain(`${LAN}:${port}`)
        return net.dials.includes(LOOPBACK)
      }
      expect(await fallsBack(13080), '没有发现内容时按约定端口').toBe(true)
      expect(await fallsBack(18791), '发现入口').toBe(false)
      const home = await start()
      const service = (port: number): unknown => ({ url: `https://${HOST}:${port}`, routes: [{ kind: 'lan', dial: `${LAN}:${port}` }] })
      home.discoveryReply = () => ({ status: 200, body: JSON.stringify({ schema: 'dsh-discovery/1', services: { dsh: service(14000), updates: service(18792), diagnostics: service(18793) } }) })
      net.peers[`${LAN}:18791`] = home
      await directory.discover()
      delete net.peers[`${LAN}:18791`]
      expect(await fallsBack(14000), '发现内容给出的 dsh 端口').toBe(true)
      for (const port of [18791, 18792, 18793]) expect(await fallsBack(port), `发现、更新、诊断 ${port}`).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('fixed lan route stays lan when fallback fails', async () => {
    const home = await start()
    for (const [fallback, reason] of [[REFUSED, 'refused'], [FAILS('ETIMEDOUT'), 'timeout'], [FAILS('ECONNRESET'), 'other'], [THROWS, 'other']] as const) {
      const net = new Net({ [LOOPBACK]: fallback, [AT_RELAY]: home, [AT_TAIL]: home })
      const c = connector(net, { preference: 'lan' })
      const e = await failure(open(c))
      expect([e.untrusted, e.failures]).toEqual([null, { lan: reason }])
      expect(vi.getTimerCount()).toBe(0)
      vi.advanceTimersByTime(60_000)
      await io()
      expect(net.dials).toEqual([AT_LAN, LOOPBACK])
      expect(now(c)).toEqual({ phase: 'offline', route: 'lan', preference: 'lan', failures: { lan: reason } })
      net.peers[LOOPBACK] = home
      ;(await open(c)).destroy()
      expect(now(c), '恢复后仍是局域网').toEqual(on('lan', 'lan'))
    }
    // 没有配置局域网：直接说明，不拨回环
    const net = new Net({ [LOOPBACK]: home })
    const c = connector(net, { preference: 'lan', target: { routes: [relay, tail] } })
    expect((await failure(open(c))).failures).toEqual({ lan: 'unavailable' })
    expect(net.dials).toEqual([])
  })

  it('lan route falls back once after primary budget and stays within deadline', async () => {
    const net = new Net({ [AT_LAN]: SILENT, [LOOPBACK]: SILENT })
    const opening = failure(open(connector(net, { preference: 'lan' })))
    let ended = false
    void opening.then(() => (ended = true))
    vi.advanceTimersByTime(4_999)
    await io()
    expect(net.dials).toEqual([AT_LAN])
    vi.advanceTimersByTime(1)
    expect(net.dials).toEqual([AT_LAN, LOOPBACK])
    expect(net.raws[0]!.destroyed, '主尝试已取消').toBe(true)
    // 被取消的主尝试迟到的失败：不再回退，也不结束选路
    await io()
    vi.advanceTimersByTime(6_999)
    await io()
    expect([net.dials.length, ended]).toEqual([2, false])
    vi.advanceTimersByTime(1)
    expect((await opening).failures, '整轮 12 秒').toEqual({ lan: 'timeout' })
    vi.advanceTimersByTime(60_000)
    await io()
    expect(net.dials).toEqual([AT_LAN, LOOPBACK])
    expect(vi.getTimerCount()).toBe(0)

    // 到预算后回退成功，仍算局域网
    const home = await start()
    const slow = new Net({ [AT_LAN]: SILENT, [LOOPBACK]: home })
    const c = connector(slow, { preference: 'lan' })
    const connecting = open(c)
    vi.advanceTimersByTime(LAN_MAIN_BUDGET_MS)
    ;(await connecting).destroy()
    expect(now(c)).toEqual(on('lan', 'lan'))
    expect(slow.dials).toEqual([AT_LAN, LOOPBACK])

    // 到预算后回退拨号同步抛错：立即报告，不留到整轮时限
    const broken = new Net({ [AT_LAN]: SILENT, [LOOPBACK]: THROWS })
    const failing = failure(open(connector(broken, { preference: 'lan' })))
    vi.advanceTimersByTime(LAN_MAIN_BUDGET_MS)
    expect((await failing).failures).toEqual({ lan: 'other' })
    expect([broken.raws[0]!.destroyed, vi.getTimerCount()]).toEqual([true, 0])

    // 整轮先到时限：不再拨回环
    const short = new Net({ [AT_LAN]: SILENT })
    const cut = failure(open(connector(short, { preference: 'lan', timings: { ...ROUTE_TIMINGS, deadlineMs: 1_000 } })))
    vi.advanceTimersByTime(1_000)
    expect((await cut).failures).toEqual({ lan: 'timeout' })
    vi.advanceTimersByTime(60_000)
    await io()
    expect(short.dials).toEqual([AT_LAN])
  })

  it('auto route keeps racing when lan falls back', async () => {
    const home = await start()
    // 主尝试没有回应：中转按 0.8 秒错开启动并胜出，之后不再拨回环
    const away = new Net({ [AT_LAN]: SILENT, [AT_RELAY]: home, [LOOPBACK]: home })
    const c = connector(away)
    const first = open(c)
    vi.advanceTimersByTime(799)
    expect(away.dials).toEqual([AT_LAN])
    vi.advanceTimersByTime(1)
    ;(await first).destroy()
    expect(vi.getTimerCount()).toBe(0)
    vi.advanceTimersByTime(60_000)
    await io()
    expect(away.dials).toEqual([AT_LAN, AT_RELAY])
    expect(now(c)).toEqual(on('relay'))

    // 回退在途：中转仍按原来的 0.8 秒启动，不提前也不推迟
    const stuck = new Net({ [LOOPBACK]: SILENT, [AT_RELAY]: home })
    const d = connector(stuck)
    const second = open(d)
    await until(() => stuck.dials.length === 2)
    vi.advanceTimersByTime(799)
    await io()
    expect(stuck.dials).toEqual([AT_LAN, LOOPBACK])
    vi.advanceTimersByTime(1)
    ;(await second).destroy()
    expect(stuck.dials).toEqual([AT_LAN, LOOPBACK, AT_RELAY])
    expect(now(d)).toEqual(on('relay'))
    await io()
    expect(stuck.raws[1]!.destroyed, '落败的回退已断开').toBe(true)

    // 回退胜出后记住局域网：下次先单独用它，中转要等 3 秒
    const same = new Net({ [LOOPBACK]: home, [AT_RELAY]: home })
    const e = connector(same)
    ;(await open(e)).destroy()
    expect(now(e)).toEqual(on('lan'))
    same.dials.length = 0
    same.peers[LOOPBACK] = SILENT
    const third = open(e)
    await until(() => same.dials.length === 2)
    vi.advanceTimersByTime(2_999)
    await io()
    expect(same.dials).toEqual([AT_LAN, LOOPBACK])
    vi.advanceTimersByTime(1)
    ;(await third).destroy()
    expect(same.dials).toEqual([AT_LAN, LOOPBACK, AT_RELAY])
  })

  it('lan route falls back when primary dial throws synchronously', async () => {
    const home = await start()
    const net = new Net({ [AT_LAN]: THROWS, [LOOPBACK]: home })
    const c = connector(net)
    ;(await open(c)).destroy()
    expect(net.dials).toEqual([AT_LAN, LOOPBACK])
    expect(now(c)).toEqual(on('lan'))

    // 转入回退后，下一条路线的错开计时照常
    const stuck = new Net({ [AT_LAN]: THROWS, [LOOPBACK]: SILENT, [AT_RELAY]: home })
    const racing = open(connector(stuck))
    vi.advanceTimersByTime(799)
    expect(stuck.dials).toEqual([AT_LAN, LOOPBACK])
    vi.advanceTimersByTime(1)
    ;(await racing).destroy()
    expect(stuck.dials).toEqual([AT_LAN, LOOPBACK, AT_RELAY])

    // 两次都抛错：算局域网失败，立即试下一条
    const both = new Net({ [AT_LAN]: THROWS, [LOOPBACK]: THROWS })
    expect((await failure(open(connector(both)))).failures).toEqual({ lan: 'other', relay: 'refused', tailscale: 'refused' })
    expect(both.dials).toEqual([AT_LAN, LOOPBACK, AT_RELAY, AT_TAIL])
  })
})
