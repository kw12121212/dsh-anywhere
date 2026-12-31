// 连接路线测速：对着真实的 TLS 服务测，时钟与定时器由测试推进。
import { generateKeyPairSync } from 'node:crypto'
import { createServer } from 'node:https'
import type { Server } from 'node:https'
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http'
import { connect } from 'node:net'
import type { Socket } from 'node:net'
import type { TLSSocket } from 'node:tls'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HomeAccess } from './access'
import { HomeConnector, LAN_LOOPBACK_BUDGET_MS, LAN_LOOPBACK_HOST, LAN_LOOPBACK_PORT, RouteError } from './routes'
import type { DeviceCredential, HomeTrust, Route, RouteKind, RoutePreference } from './routes'
import { SPEED_TEST_COOLDOWN_MS, SPEED_TEST_MAX_BODY_BYTES, SpeedTestRunner } from './speed-test'
import type { SpeedTestRouteResult, SpeedTestState } from './types'
import { CODE, Computer, FakeHome, HOST, LAN, LINE, REFUSED, RELAY, SILENT, backupCA, deviceCA, deviceCertificate, gate, homeCA, publicCA, serverLeaf } from './testkit'
import type { Gate, Leaf } from './testkit'

const PORT = 13080
const ROUTES: Route[] = [
  { kind: 'lan', host: LAN, port: PORT },
  { kind: 'relay', host: RELAY, port: PORT },
  { kind: 'tailscale', host: HOST, port: PORT }
]
const page = (size = 900): string => {
  const text = '<!doctype html><form method="post" action="/__gw/login"><input id="code" name="code"></form>'
  return text + ' '.repeat(size - text.length)
}

// 推进时间时触发到点的定时器。
class Clock {
  now = 5_000.25
  readonly timers = new Set<{ run: () => void; at: number; ms: number }>()
  readonly setTimer = (run: () => void, ms: number): (() => void) => {
    const timer = { run, at: this.now + ms, ms }
    this.timers.add(timer)
    return () => void this.timers.delete(timer)
  }
  advance(ms: number): void {
    this.now += ms
    for (const timer of [...this.timers]) {
      if (timer.at <= this.now && this.timers.delete(timer)) timer.run()
    }
  }
}

interface Got {
  line: string
  headers: IncomingHttpHeaders
  device: string | null
  socket: Socket
}

// Gateway 扮演一条路线那头的网关，只有登录页。
class Gateway {
  readonly seen: Got[] = []
  connections = 0
  open = 0
  reply: (n: number, res: ServerResponse, req: IncomingMessage) => void = (_n, res) => this.send(res)

  private constructor(
    readonly server: Server,
    readonly port: number
  ) {}

  static async start(leaf: Leaf = serverLeaf(homeCA)): Promise<Gateway> {
    let gateway: Gateway | null = null
    const server = createServer({ key: leaf.key, cert: leaf.cert, ca: [deviceCA.cert], requestCert: true, rejectUnauthorized: false }, (req, res) => {
      const peer = (req.socket as TLSSocket).getPeerCertificate()?.subject as { CN?: string } | undefined
      gateway!.seen.push({ line: `${req.method} ${req.url}`, headers: req.headers, device: peer?.CN ?? null, socket: req.socket })
      gateway!.reply(gateway!.seen.length, res, req)
    })
    server.on('connection', (socket) => {
      gateway!.connections += 1
      gateway!.open += 1
      socket.on('close', () => (gateway!.open -= 1))
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    gateway = new Gateway(server, (server.address() as { port: number }).port)
    gateways.push(gateway)
    return gateway
  }

  send(res: ServerResponse, body = page(), headers: Record<string, string> = { 'Content-Type': 'text/html; charset=utf-8' }, status = 200): void {
    res.writeHead(status, headers)
    res.end(body)
  }

  // takes 让第 n 次答复用去 times[n-1] 毫秒。
  takes(times: number[], size = 900): void {
    this.reply = (n, res) => {
      clock.now += times[n - 1]!
      this.send(res, page(size))
    }
  }

  readonly dial = (): Socket => connect(this.port, '127.0.0.1')
}

let gateways: Gateway[] = []
let gates: Gate[] = []
let clock: Clock
let dials: string[]
let raws: Partial<Record<Way, Socket>>
let device: DeviceCredential | null
let states: SpeedTestState[]
const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
const DEVICE: DeviceCredential = {
  key: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
  chain: `${deviceCertificate(publicKey, 'this-computer')}\n${deviceCA.cert}`
}

beforeEach(() => {
  clock = new Clock()
  dials = []
  raws = {}
  device = DEVICE
  states = []
})
afterEach(() => {
  for (const g of gateways) {
    g.server.closeAllConnections()
    g.server.close()
  }
  gateways = []
  gates.splice(0).forEach((g) => g.close())
})

// loopback 是局域网路线的同机入口，不给时拒绝连接。
type Way = RouteKind | 'loopback'
type Dials = Partial<Record<Way, () => Socket>>
const trust: HomeTrust = { roots: [homeCA.cert, backupCA.cert], systemRoots: [publicCA.cert], device: () => device }
const dialing = (by: Dials) => (host: string, port: number): Socket => {
  const way = host === LAN_LOOPBACK_HOST && port === LAN_LOOPBACK_PORT ? 'loopback' : ROUTES.find((x) => x.host === host)!.kind
  dials.push(way)
  return (raws[way] = (by[way] ?? REFUSED)())
}

// 只有给出拨号方式的路线才算配置了。
function runner(by: Dials): SpeedTestRunner {
  const r: SpeedTestRunner = new SpeedTestRunner({
    // 顺序故意打乱
    target: () => ({ host: HOST, port: PORT, routes: ROUTES.filter((x) => by[x.kind] !== undefined).reverse() }),
    dial: dialing(by),
    trust,
    onChange: () => void states.push(r.state()),
    now: () => clock.now,
    setTimer: clock.setTimer
  })
  return r
}
const done = (r: { state(): SpeedTestState }): Promise<void> => vi.waitFor(() => expect(r.state().phase).toBe('done'), { timeout: 5_000 })
const byRoute = (s: SpeedTestState): Record<string, SpeedTestRouteResult> => Object.fromEntries(s.results.map((r) => [r.route, r]))
const reasons = (s: SpeedTestState): string[] => s.results.map((r) => `${r.route}:${r.ok ? 'ok' : r.reason}`)
const failing = (code: string) => (): Socket => {
  const s = SILENT()
  queueMicrotask(() => s.destroy(Object.assign(new Error('x'), { code })))
  return s
}

// [req:home-route-selection#route-speed-test]
describe('测量与排序（speed-test-ranking-and-failures）', () => {
  it('speed test measures each configured route on an independent trusted connection', async () => {
    const [lan, relay, tailscale] = [await Gateway.start(), await Gateway.start(serverLeaf(backupCA)), await Gateway.start()]
    // 一次只有一条路线、一个请求在进行
    const order: Gateway[] = []
    let busy = 0
    for (const g of [lan, relay, tailscale]) {
      g.reply = (_n, res) => {
        order.push(g)
        expect(++busy).toBe(1)
        setImmediate(() => {
          busy -= 1
          g.send(res)
        })
      }
    }
    const r = runner({ lan: lan.dial, relay: relay.dial, tailscale: tailscale.dial })
    expect(r.start()).toBe(true)
    expect(r.state()).toEqual({ phase: 'running', results: [], fastest: null, fastestTtfb: null, cooldownMs: 0 })
    await done(r)
    expect(dials).toEqual(['lan', 'loopback', 'relay', 'tailscale'])
    expect(order).toEqual([lan, relay, tailscale].flatMap((g) => Array(12).fill(g) as Gateway[]))
    for (const g of [lan, relay, tailscale]) {
      expect([g.connections, new Set(g.seen.map((s) => s.socket)).size, g.seen.length]).toEqual([1, 1, 12])
      for (const s of g.seen) {
        expect([s.line, s.device]).toEqual(['GET /__gw/login?next=/', 'this-computer'])
        // 没有 Cookie、Origin、Referer 或别的东西
        expect(s.headers).toEqual({ host: `${HOST}:13080`, connection: 'keep-alive' })
      }
      await vi.waitFor(() => expect(g.open).toBe(0))
    }
    expect(clock.timers.size).toBe(1) // 只剩冷却
  })

  it('speed test ranks by average speed and marks the lowest median ttfb', async () => {
    const [lan, relay, tailscale] = [await Gateway.start(), await Gateway.start(), await Gateway.start()]
    // 中位数取排序后第 6、7 个的平均：(4 + 9) / 2 = 6.5；平均数是 88.5，差得很远
    lan.takes([1, 1000, 2, 3, 4, 9, 9, 9, 10, 10, 1, 4])
    relay.takes(Array(12).fill(20) as number[])
    tailscale.takes(Array(12).fill(20) as number[])
    const r = runner({
      lan: () => ((clock.now += 12.6), lan.dial()),
      relay: relay.dial,
      tailscale: tailscale.dial
    })
    r.start()
    await done(r)
    const s = r.state()
    // 总耗时 1062 毫秒与 240 毫秒；速度相同时按路线顺序
    expect(s.results).toEqual([
      { route: 'relay', ok: true, connectMs: 0, ttfbMs: 20, requests: 12, bytesPerResponse: 900, bytesPerSec: 45_000 },
      { route: 'tailscale', ok: true, connectMs: 0, ttfbMs: 20, requests: 12, bytesPerResponse: 900, bytesPerSec: 45_000 },
      { route: 'lan', ok: true, connectMs: 13, ttfbMs: 7, requests: 12, bytesPerResponse: 900, bytesPerSec: 10_169 }
    ])
    expect([s.fastest, s.fastestTtfb]).toEqual(['relay', 'lan'])
  })

  it('首字节同样快时按路线顺序标记；快到测不出耗时也给出有限的整数', async () => {
    const [lan, relay] = [await Gateway.start(), await Gateway.start()]
    lan.takes(Array(12).fill(5) as number[], 500)
    relay.takes(Array(12).fill(5) as number[], 1000)
    const r = runner({ lan: lan.dial, relay: relay.dial })
    r.start()
    await done(r)
    expect([r.state().fastest, r.state().fastestTtfb]).toEqual(['relay', 'lan'])

    const instant = await Gateway.start()
    const q = runner({ lan: instant.dial })
    q.start()
    await done(q)
    expect(q.state().results).toEqual([{ route: 'lan', ok: true, connectMs: 0, ttfbMs: 0, requests: 12, bytesPerResponse: 900, bytesPerSec: 10_800_000 }])
  })

  it('speed test excludes failed routes with reasons', async () => {
    const good = await Gateway.start()
    const r = runner({ lan: REFUSED, relay: failing('ENOTFOUND'), tailscale: good.dial })
    r.start()
    await done(r)
    expect(reasons(r.state())).toEqual(['tailscale:ok', 'lan:refused', 'relay:dns'])
    expect([r.state().fastest, r.state().fastestTtfb]).toEqual(['tailscale', 'tailscale'])
    expect(r.state().results[1]).toEqual({ route: 'lan', ok: false, reason: 'refused' })

    // 拨号本身抛错也一样；全部失败时没有最快
    const none = runner({
      lan: () => {
        throw Object.assign(new Error('x'), { code: 'ETIMEDOUT' })
      }
    })
    none.start()
    await done(none)
    expect(none.state()).toMatchObject({ results: [{ route: 'lan', ok: false, reason: 'timeout' }], fastest: null, fastestTtfb: null })
  })

  it('读到的不是固定登录页，或中途断开，都算失败', async () => {
    const html = { 'Content-Type': 'text/html' }
    const cases: [string, Gateway['reply']][] = [
      ['状态码', (_n, res) => good.send(res, page(), html, 403)],
      ['类型', (_n, res) => good.send(res, page(), { 'Content-Type': 'application/json' })],
      ['没有表单', (_n, res) => good.send(res, page().replace('action="/__gw/login"', 'action="/login"'))],
      ['没有输入框', (_n, res) => good.send(res, page().replace('id="code"', 'id="other"'))],
      ['太长', (_n, res) => good.send(res, page(SPEED_TEST_MAX_BODY_BYTES + 1))],
      ['长度变了', (n, res) => good.send(res, page(n === 12 ? 901 : 900))],
      ['中途断开', (n, res, req) => (n === 5 ? req.socket.destroy() : good.send(res))],
      ['答复之后断开', (n, res) => good.send(res, page(), n === 5 ? { ...html, Connection: 'close' } : html)],
      ['没收完', (_n, res, req) => (res.writeHead(200, { ...html, 'Content-Length': '900' }), res.write(page(800)), setImmediate(() => req.socket.destroy()))]
    ]
    let good: Gateway
    for (const [name, reply] of cases) {
      good = await Gateway.start()
      good.reply = reply
      dials = []
      const r = runner({ lan: good.dial })
      r.start()
      await done(r)
      expect([name, reasons(r.state()), dials, good.connections]).toEqual([name, ['lan:other'], ['lan', 'loopback'], 1])
    }
    // 正好 64 KiB 可以
    good = await Gateway.start()
    good.reply = (_n, res) => good.send(res, page(SPEED_TEST_MAX_BODY_BYTES))
    const r = runner({ lan: good.dial })
    r.start()
    await done(r)
    expect(reasons(r.state())).toEqual(['lan:ok'])
  })

  it('单条路线最多 10 秒，整轮最多 30 秒；没轮到的记超时，测完的保留', async () => {
    const stuck = await Gateway.start()
    stuck.reply = (n, res) => void (n < 3 && stuck.send(res))
    const good = await Gateway.start()
    const r = runner({ lan: SILENT, relay: stuck.dial, tailscale: good.dial })
    r.start()
    // 整条路线的时限，和两个地址各自的预算
    expect([...clock.timers].map((t) => t.ms)).toEqual([10_000, 5_000, 5_000])
    clock.advance(4_999)
    await new Promise(setImmediate)
    expect(dials).toEqual(['lan', 'loopback'])
    clock.advance(1)
    // 登录页答到一半不再答复，同样是超时
    await vi.waitFor(() => expect(stuck.seen).toHaveLength(3))
    clock.advance(9_999)
    await new Promise(setImmediate)
    expect(dials).toEqual(['lan', 'loopback', 'relay'])
    clock.advance(1)
    await done(r)
    expect(reasons(r.state())).toEqual(['tailscale:ok', 'lan:timeout', 'relay:timeout'])
    await vi.waitFor(() => expect(stuck.open).toBe(0))

    // 前两条用去 25 秒，第三条只剩 5 秒
    dials = []
    const slow = await Gateway.start()
    slow.takes([25_000, ...(Array(11).fill(0) as number[])])
    const cut = runner({ lan: slow.dial, relay: SILENT, tailscale: good.dial })
    cut.start()
    await vi.waitFor(() => expect(dials).toEqual(['lan', 'loopback', 'relay']))
    expect([...clock.timers].map((t) => t.ms)).toContain(5_000)
    clock.advance(5_000)
    await done(cut)
    expect(reasons(cut.state())).toEqual(['lan:ok', 'relay:timeout', 'tailscale:timeout'])
    expect(dials).toEqual(['lan', 'loopback', 'relay'])
  })
})

describe('信任（speed-test-probe-and-trust）', () => {
  it('speed test requires home trust and device certificate on every route', async () => {
    // 系统信任的证书、签给别人的证书，在哪条路线上都不接受，也不发请求
    for (const leaf of [serverLeaf(publicCA), serverLeaf(homeCA, 'other.test')]) {
      const stranger = await Gateway.start(leaf)
      const r = runner({ lan: stranger.dial, loopback: stranger.dial, relay: stranger.dial, tailscale: stranger.dial })
      r.start()
      await done(r)
      expect(reasons(r.state())).toEqual(['lan:untrusted', 'relay:untrusted', 'tailscale:untrusted'])
      expect(stranger.seen).toEqual([])
    }

    const good = await Gateway.start()
    const all = runner({ lan: good.dial, relay: good.dial, tailscale: good.dial })
    all.start()
    await done(all)
    expect(good.seen.map((s) => s.device)).toEqual(Array(36).fill('this-computer'))
  })

  it('没有设备证书时不拨号；中途没有了，后面的路线也不拨号', async () => {
    const good = await Gateway.start()
    const r = runner({ lan: good.dial, relay: good.dial })
    device = null
    expect(r.start()).toBe(false)
    expect([dials, r.state().phase, states]).toEqual([[], 'idle', []])

    device = DEVICE
    good.reply = (n, res) => {
      if (n === 12) device = null
      good.send(res)
    }
    expect(r.start()).toBe(true)
    await done(r)
    expect(reasons(r.state())).toEqual(['lan:ok', 'relay:other'])
    expect(dials).toEqual(['lan', 'loopback'])
  })
})

describe('局域网同时试同机入口（与实际连接一致）', () => {
  const gated = async (g: Gateway): Promise<Gate> => {
    const made = await gate(g.port)
    gates.push(made)
    return made
  }
  const imposters = [serverLeaf(publicCA), serverLeaf(homeCA, 'other.test')]
  // 一个地址已经失败、测速还在等另一个。
  const failedFirst = async (r: SpeedTestRunner, way: Way): Promise<void> => {
    await vi.waitFor(() => expect(raws[way]!.destroyed).toBe(true))
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(r.state().phase).toBe('running')
  }

  it('lan probe races primary and loopback without waiting for the primary budget', async () => {
    const good = await Gateway.start()
    const r = runner({ lan: SILENT, loopback: good.dial })
    r.start()
    expect(dials, '一开始就同时拨').toEqual(['lan', 'loopback'])
    // 时钟没有走
    await done(r)
    expect(r.state().results).toMatchObject([{ route: 'lan', ok: true, connectMs: 0, requests: 12 }])
    expect([good.connections, good.seen.length, raws.lan!.destroyed, dials.length]).toEqual([1, 12, true, 2])
    expect([...clock.timers].map((t) => t.ms), '只剩冷却').toEqual([30_000])
  })

  it('lan probe measures the winning loopback connection', async () => {
    const [primary, loopback] = [await Gateway.start(), await Gateway.start()]
    primary.takes(Array(12).fill(500) as number[])
    loopback.takes(Array(12).fill(20) as number[])
    const r = runner({ lan: (await gated(primary)).dial, loopback: () => ((clock.now += 40.4), loopback.dial()) })
    r.start()
    await done(r)
    expect(r.state().results).toEqual([{ route: 'lan', ok: true, connectMs: 40, ttfbMs: 20, requests: 12, bytesPerResponse: 900, bytesPerSec: 45_000 }])
    expect([primary.seen.length, loopback.seen.length, new Set(loopback.seen.map((s) => s.socket)).size]).toEqual([0, 12, 1])

    // 局域网地址先核对完就测它
    const q = runner({ lan: primary.dial, loopback: (await gated(loopback)).dial })
    q.start()
    await done(q)
    expect(q.state().results).toMatchObject([{ route: 'lan', ok: true, ttfbMs: 500 }])
    expect([primary.seen.length, loopback.seen.length]).toEqual([12, 12])
  })

  it('lan probe accepts a trusted loopback when the primary is untrusted', async () => {
    for (const leaf of imposters) {
      const [stranger, good] = [await Gateway.start(leaf), await Gateway.start()]
      const loopback = await gated(good)
      const r = runner({ lan: stranger.dial, loopback: loopback.dial })
      r.start()
      await failedFirst(r, 'lan')
      loopback.open()
      await done(r)
      expect(reasons(r.state())).toEqual(['lan:ok'])
      expect([stranger.seen.length, good.seen.length]).toEqual([0, 12])
    }
  })

  it('lan probe reports untrusted when the primary is untrusted and the loopback also fails', async () => {
    for (const leaf of imposters) {
      const stranger = await Gateway.start(leaf)
      for (const loopback of [REFUSED, failing('ETIMEDOUT'), stranger.dial]) {
        const r = runner({ lan: stranger.dial, loopback })
        r.start()
        await done(r)
        expect(reasons(r.state())).toEqual(['lan:untrusted'])
      }
      // 回环没有回应：等到它的预算
      const r = runner({ lan: stranger.dial, loopback: SILENT })
      r.start()
      await failedFirst(r, 'lan')
      clock.advance(LAN_LOOPBACK_BUDGET_MS)
      await done(r)
      expect(reasons(r.state())).toEqual(['lan:untrusted'])
      expect(stranger.seen).toEqual([])
    }
  })

  it('lan probe ignores an untrusted loopback when the primary verifies', async () => {
    for (const leaf of imposters) {
      const [stranger, good] = [await Gateway.start(leaf), await Gateway.start()]
      const primary = await gated(good)
      const r = runner({ lan: primary.dial, loopback: stranger.dial })
      r.start()
      await failedFirst(r, 'loopback')
      primary.open()
      await done(r)
      expect(reasons(r.state())).toEqual(['lan:ok'])
      expect([stranger.seen.length, good.seen.length]).toEqual([0, 12])
    }
  })

  it('lan probe reports the primary failure when both lan attempts fail', async () => {
    const stranger = await Gateway.start(imposters[0])
    for (const [lan, reason] of [[REFUSED, 'refused'], [failing('ENOTFOUND'), 'dns'], [failing('ECONNRESET'), 'other'], [SILENT, 'timeout']] as const) {
      for (const loopback of [failing('EAI_AGAIN'), REFUSED, stranger.dial, SILENT]) {
        dials = []
        const r = runner({ lan, loopback })
        r.start()
        if (lan === SILENT || loopback === SILENT) {
          await new Promise((resolve) => setTimeout(resolve, 10))
          clock.advance(4_999)
          expect(r.state().phase).toBe('running')
          clock.advance(1)
        }
        await done(r)
        expect([reasons(r.state()), dials]).toEqual([[`lan:${reason}`], ['lan', 'loopback']])
      }
    }
  })

  it('lan probe verifies home trust and canonical sni on the loopback attempt', async () => {
    for (const [leaf, ok] of [[serverLeaf(homeCA), true], [serverLeaf(backupCA), true], [serverLeaf(publicCA), false], [serverLeaf(homeCA, 'other.test'), false], [serverLeaf(homeCA, '127.0.0.1'), false]] as const) {
      const server = await Gateway.start(leaf)
      const names: unknown[] = []
      server.server.on('secureConnection', (s) => names.push((s as TLSSocket & { servername?: unknown }).servername))
      const r = runner({ lan: REFUSED, loopback: server.dial })
      r.start()
      await done(r)
      expect(reasons(r.state())).toEqual([ok ? 'lan:ok' : 'lan:refused'])
      expect(server.seen.map((s) => s.device)).toEqual(Array(ok ? 12 : 0).fill('this-computer'))
      if (ok) expect(names).toEqual([HOST])
      for (const s of server.seen) expect(s.headers).toEqual({ host: `${HOST}:13080`, connection: 'keep-alive' })
    }
    device = null
    dials = []
    expect([runner({ lan: REFUSED, loopback: REFUSED }).start(), dials], '没有设备证书时哪个地址都不拨').toEqual([false, []])
  })

  it('lan probe stays within route and round deadlines', async () => {
    const stuck = await Gateway.start()
    stuck.reply = () => {}
    const r = runner({ lan: SILENT, loopback: stuck.dial, relay: stuck.dial, tailscale: stuck.dial })
    r.start()
    // 核对通过之后不再受 5 秒预算约束，但整条路线仍是 10 秒，整轮 30 秒
    for (const [n, dialed] of [[1, ['lan', 'loopback']], [2, ['lan', 'loopback', 'relay']], [3, ['lan', 'loopback', 'relay', 'tailscale']]] as const) {
      await vi.waitFor(() => expect(stuck.seen).toHaveLength(n))
      clock.advance(9_999)
      await new Promise(setImmediate)
      expect([r.state().phase, dials]).toEqual(['running', dialed])
      clock.advance(1)
    }
    await done(r)
    expect(reasons(r.state())).toEqual(['lan:timeout', 'relay:timeout', 'tailscale:timeout'])
    await vi.waitFor(() => expect(stuck.open).toBe(0))
    expect(clock.timers.size).toBe(1)
  })

  it('cancelling the speed test cancels both lan attempts', async () => {
    for (const end of ['cancel', 'reset'] as const) {
      dials = []
      clock.timers.clear()
      const r = runner({ lan: SILENT, loopback: SILENT, relay: REFUSED })
      r.start()
      r[end]()
      expect([raws.lan!.destroyed, raws.loopback!.destroyed]).toEqual([true, true])
      expect([...clock.timers].map((t) => t.ms)).toEqual(end === 'cancel' ? [30_000] : [])
      clock.advance(20_000)
      await new Promise((resolve) => setTimeout(resolve, 10))
      expect([dials, r.state().results]).toEqual([['lan', 'loopback'], []])
    }
  })

  // 同样的网络，实际连接选哪条。
  const choose = async (by: Dials, preference: RoutePreference): Promise<string> => {
    const c = new HomeConnector(() => ({ routes: ROUTES, systemTrustOnTailscale: false, lanLoopback: true }), trust, dialing(by))
    c.setPreference(preference)
    try {
      ;(await c.open(HOST, PORT)).destroy()
      return c.status(HOST, PORT).route!
    } catch (error) {
      return `untrusted:${(error as RouteError).untrusted}`
    }
  }
  const measured = async (by: Dials): Promise<string> => {
    const r = runner(by)
    r.start()
    await done(r)
    const lan = byRoute(r.state())['lan']!
    return lan.ok ? 'ok' : lan.reason
  }

  it('speed test route availability matches automatic selection for silent lan loopback', async () => {
    const good = await Gateway.start()
    const by = { lan: SILENT, loopback: good.dial, relay: good.dial, tailscale: good.dial }
    expect([await measured(by), await choose(by, 'auto'), await choose(by, 'lan')]).toEqual(['ok', 'lan', 'lan'])
  })

  it('speed test route availability matches automatic selection for untrusted lan', async () => {
    const [stranger, good] = [await Gateway.start(imposters[0]), await Gateway.start()]
    const away = { lan: stranger.dial, loopback: REFUSED, relay: good.dial, tailscale: good.dial }
    expect([await measured(away), await choose(away, 'auto'), await choose(away, 'lan')]).toEqual(['untrusted', 'relay', 'untrusted:lan'])
    const same = { ...away, loopback: good.dial }
    expect([await measured(same), await choose(same, 'auto'), await choose(same, 'lan')]).toEqual(['ok', 'lan', 'lan'])
    expect(stranger.seen).toEqual([])
  })
})

describe('控制（speed-test-control-and-isolation）', () => {
  it('speed test enforces single flight and thirty second cooldown', async () => {
    const good = await Gateway.start()
    const r = runner({ lan: good.dial })
    expect([r.start(), r.start()]).toEqual([true, false])
    await done(r)
    expect(dials).toEqual(['lan', 'loopback'])
    expect([r.state().cooldownMs, r.start()]).toEqual([30_000, false])
    // 读取时计算，不等通知
    clock.now += 12_345.5
    expect(r.state().cooldownMs).toBe(17_655)
    clock.now += 17_654
    expect([r.state().cooldownMs, r.start()]).toEqual([1, false])
    clock.now += 0.5
    expect([r.state().cooldownMs, r.start()]).toEqual([0, true])
    expect([...clock.timers].map((t) => t.ms)).toEqual([10_000, 5_000, 5_000]) // 上一次冷却的通知已取消，只剩这条路线的时限
    await done(r)
  })

  it('speed test notifies when cooldown expires', async () => {
    const good = await Gateway.start()
    const r = runner({ lan: good.dial })
    r.start()
    await done(r)
    expect(states.map((s) => [s.phase, s.cooldownMs])).toEqual([
      ['running', 0],
      ['done', SPEED_TEST_COOLDOWN_MS]
    ])
    clock.advance(SPEED_TEST_COOLDOWN_MS - 1)
    expect(states).toHaveLength(2)
    clock.advance(1)
    // 结果仍在，可以再测
    expect(states.slice(2)).toMatchObject([{ phase: 'done', results: [{ route: 'lan', ok: true }], cooldownMs: 0 }])
    expect(r.start()).toBe(true)

    // 取消之后同样会通知
    r.cancel()
    clock.advance(SPEED_TEST_COOLDOWN_MS)
    expect(states.slice(3).map((s) => [s.phase, s.cooldownMs])).toEqual([
      ['running', 0],
      ['cancelled', SPEED_TEST_COOLDOWN_MS],
      ['cancelled', 0]
    ])

    // 定时器比时钟略早触发时，也不能停在不可用
    r.start()
    r.cancel()
    const [early] = [...clock.timers]
    clock.now += SPEED_TEST_COOLDOWN_MS - 0.4
    early!.run()
    expect(states.at(-1)!.cooldownMs).toBe(0)

    // 解除绑定时一并取消，不再通知
    r.start()
    r.cancel()
    const before = states.length
    r.reset()
    expect([clock.timers.size, r.state()]).toEqual([0, { phase: 'idle', results: [], fastest: null, fastestTtfb: null, cooldownMs: 0 }])
    clock.advance(SPEED_TEST_COOLDOWN_MS)
    expect(states).toHaveLength(before)
  })

  it('speed test cancels active connection without results', async () => {
    const [lan, relay] = [await Gateway.start(), await Gateway.start()]
    relay.reply = (n, res) => void (n < 4 && relay.send(res))
    const r = runner({ lan: lan.dial, relay: relay.dial, tailscale: lan.dial })
    r.start()
    await vi.waitFor(() => expect(relay.seen).toHaveLength(4))
    r.cancel()
    const cancelled = { phase: 'cancelled', results: [], fastest: null, fastestTtfb: null, cooldownMs: 30_000 }
    expect(r.state()).toEqual(cancelled)
    await vi.waitFor(() => expect(relay.open).toBe(0))
    await new Promise((resolve) => setTimeout(resolve, 30))
    // 之后没有新的请求与拨号，状态也不变
    expect([r.state(), relay.seen.length, dials]).toEqual([cancelled, 4, ['lan', 'loopback', 'relay']])
    expect(states.map((s) => s.phase)).toEqual(['running', 'cancelled'])
    r.cancel()
    expect([states.length, r.start()]).toEqual([2, false])

    // 还没连上时取消，立即断开
    let raw: Socket | null = null
    const connecting = runner({ lan: () => (raw = SILENT()) })
    connecting.start()
    connecting.cancel()
    expect([raw!.destroyed, connecting.state().phase]).toEqual([true, 'cancelled'])
    expect([...clock.timers].map((t) => t.ms)).toEqual([30_000, 30_000]) // 两次的冷却，没有遗留时限
  })
})

describe('装进 HomeAccess', () => {
  let home: FakeHome
  let pc: Computer
  let gateway: Gateway
  let testing: boolean
  // 测速期间改到别的 gateway，或平时连不上的地址。
  let elsewhere: Record<string, Gateway>
  let blocked: string[]
  let notified: number
  beforeEach(async () => {
    home = await FakeHome.start()
    pc = new Computer(home)
    gateway = await Gateway.start()
    testing = false
    elsewhere = {}
    blocked = []
    notified = 0
  })
  afterEach(() => {
    home.close()
    pc.dispose()
  })

  // 平时连家里；测速期间的拨号都到 gateway。
  async function bound(): Promise<HomeAccess> {
    const access = await pc.access({
      dial: (host, port) => {
        pc.dials.push(`${host}:${port}`)
        if (!testing && blocked.includes(host)) return REFUSED()
        return connect(testing ? (elsewhere[host] ?? gateway).port : home.port, '127.0.0.1')
      },
      onSpeedTest: () => (notified += 1),
      speedTimers: { now: () => clock.now, setTimer: clock.setTimer }
    })
    await access.bind(CODE).run(() => {})
    pc.dials.length = 0
    testing = true
    return access
  }
  const IDLE = { phase: 'idle', results: [], fastest: null, fastestTtfb: null, cooldownMs: 0 }
  const finished = (access: HomeAccess): Promise<void> => done({ state: () => access.speedTest() })

  it('speed test does not change route preference or current route status', async () => {
    const access = await bound()
    testing = false
    access.setRoutePreference('relay')
    expect(await access.checkIn()).toEqual({ kind: 'ready' })
    testing = true
    const before = { route: access.route, preference: access.routePreference, files: pc.files(), session: pc.jar.value, fetched: access.fetched }
    expect(before.route).toMatchObject({ phase: 'connected', route: 'relay', preference: 'relay' })
    const [notices, asked] = [pc.routes.length, home.seen.length]
    pc.dials.length = 0
    expect(access.startSpeedTest()).toBe(true)
    await finished(access)
    // 固定了公网中转，三条路线照样都测；局域网同时试同机入口
    expect(pc.dials).toEqual([`${LAN}:13080`, '127.0.0.1:13085', `${RELAY}:13080`, `${HOST}:13080`])
    expect(gateway.seen).toHaveLength(36)
    expect(gateway.seen.every((s) => s.headers.cookie === undefined && s.device === '0011223344556601')).toBe(true)
    expect({ route: access.route, preference: access.routePreference, files: pc.files(), session: pc.jar.value, fetched: access.fetched }).toEqual(before)
    // 没有路线通知，也没有刷新发现内容
    expect([pc.routes.length, home.seen.length, notified]).toEqual([notices, asked, 2])
    // 之后的连接仍走原来那条
    testing = false
    pc.dials.length = 0
    expect(await access.checkIn()).toEqual({ kind: 'ready' })
    expect(new Set(pc.dials)).toEqual(new Set([`${RELAY}:13080`]))
  })

  it('speed test ranking does not drive automatic selection', async () => {
    const access = await bound()
    testing = false
    expect(await access.checkIn()).toEqual({ kind: 'ready' })
    const before = { route: access.route, preference: access.routePreference, files: pc.files() }
    expect(before).toMatchObject({ route: { phase: 'connected', route: 'lan', preference: 'auto' }, preference: 'auto' })
    const notices = pc.routes.length
    testing = true
    gateway.takes(Array(36).fill(50) as number[])
    elsewhere[RELAY] = await Gateway.start()
    access.startSpeedTest()
    await finished(access)
    expect([access.speedTest().fastest, access.speedTest().results.map((r) => r.route)]).toEqual(['relay', ['relay', 'lan', 'tailscale']])
    expect({ route: access.route, preference: access.routePreference, files: pc.files() }).toEqual(before)
    expect(pc.routes.length).toBe(notices)

    // 之后仍用局域网，包括网络变化后重新选、以及只有同机入口能到时
    testing = false
    for (const [unreachable, forget] of [[[], false], [[], true], [[LAN], false], [[LAN], true]] as const) {
      blocked = [...unreachable]
      if (forget) access.networkChanged()
      pc.dials.length = 0
      expect(await access.checkIn()).toEqual({ kind: 'ready' })
      expect(access.route).toMatchObject({ phase: 'connected', route: 'lan', preference: 'auto' })
      expect(pc.dials).toContain('127.0.0.1:13085')
      expect(pc.dials).not.toContain(`${RELAY}:13080`)
    }
  })

  it('speed test results stay in memory and clear on unbind', async () => {
    const access = await bound()
    const files = pc.files()
    access.startSpeedTest()
    await finished(access)
    const state = access.speedTest()
    expect(state.results).toHaveLength(3)
    expect(JSON.stringify(state)).not.toMatch(new RegExp([HOST, LAN, RELAY, '13080', 'BEGIN', 'session'].join('|')))
    expect(Object.keys(byRoute(state)['lan']!).sort()).toEqual(['bytesPerResponse', 'bytesPerSec', 'connectMs', 'ok', 'requests', 'route', 'ttfbMs'])
    expect(pc.files()).toBe(files)
    // 重启之后没有
    expect((await pc.access()).speedTest()).toEqual(IDLE)

    testing = false
    await access.unbind()
    expect([access.speedTest(), clock.timers.size]).toEqual([IDLE, 0])
    pc.dials.length = 0
    expect([access.startSpeedTest(), pc.dials]).toEqual([false, []])
  })

  it('正在测时解除绑定、重新绑定、换地址或退出，立即断开并清空', async () => {
    const ends: [string, (access: HomeAccess) => Promise<unknown> | void][] = [
      ['解除绑定', (a) => a.unbind()],
      ['重新绑定', (a) => a.bind(CODE).run(() => {})],
      ['换地址', (a) => a.updateAddresses(LINE)],
      ['退出', (a) => a.close()]
    ]
    for (const [name, end] of ends) {
      gateway = await Gateway.start()
      gateway.reply = () => {}
      testing = false
      const access = await bound()
      expect([name, access.startSpeedTest()]).toEqual([name, true])
      await vi.waitFor(() => expect(gateway.seen).toHaveLength(1))
      testing = false
      const before = notified
      await end(access)
      await vi.waitFor(() => expect(gateway.open).toBe(0))
      await new Promise(setImmediate)
      expect([name, access.speedTest(), clock.timers.size, notified]).toEqual([name, IDLE, 0, before])
    }
  })

  it('没有绑定时不能开始', async () => {
    const access = await pc.access()
    expect([access.startSpeedTest(), access.speedTest(), pc.dials]).toEqual([false, IDLE, []])
  })
})
