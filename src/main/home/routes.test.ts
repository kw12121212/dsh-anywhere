import type { Socket } from 'node:net'
import { connect } from 'node:net'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { sendOver } from './http'
import { HomeConnector, ROUTE_TIMINGS, RouteError } from './routes'
import type { HomeTrust, Route, RouteKind, RoutePreference, RouteStatus, RouteTimings } from './routes'
import { FAST, FakeHome, HOST, LAN, REFUSED, RELAY, SILENT, backupCA, deviceCA, deviceCertificate, homeCA, publicCA, serverLeaf } from './testkit'
import { generateKeyPairSync } from 'node:crypto'

const lan: Route = { kind: 'lan', host: LAN, port: 1 }
const relay: Route = { kind: 'relay', host: RELAY, port: 1 }
const tail: Route = { kind: 'tailscale', host: HOST, port: 1 }

const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
const trust: HomeTrust = {
  roots: [homeCA.cert, backupCA.cert],
  systemRoots: [publicCA.cert],
  device: () => ({ key: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string, chain: deviceCertificate(publicKey, 'pc') + deviceCA.cert })
}

const homes: FakeHome[] = []
const start = async (...args: Parameters<typeof FakeHome.start>): Promise<FakeHome> => {
  const home = await FakeHome.start(...args)
  homes.push(home)
  return home
}
afterEach(() => homes.splice(0).forEach((h) => h.close()))

type Peer = FakeHome | (() => Socket)
function network(peers: { lan?: Peer; relay?: Peer; tail?: Peer }): { dials: string[]; at: Map<string, number>; dial: (host: string) => Socket; peers: typeof peers } {
  const dials: string[] = []
  const at = new Map<string, number>()
  const began = Date.now()
  return {
    dials,
    at,
    peers,
    dial: (host) => {
      dials.push(host)
      at.set(host, Date.now() - began)
      const peer = (host === LAN ? peers.lan : host === RELAY ? peers.relay : peers.tail) ?? REFUSED
      return peer instanceof FakeHome ? connect(peer.port, '127.0.0.1') : peer()
    }
  }
}

function connector(net: ReturnType<typeof network>, system = false, statuses: string[] = [], timings: RouteTimings = FAST, routes: Route[] = [lan, relay, tail]): HomeConnector {
  return new HomeConnector(
    (host, port) => (host === HOST && port === 13080 ? { routes, systemTrustOnTailscale: system } : null),
    trust,
    (host) => net.dial(host),
    timings,
    (_port, s) => statuses.push(`${s.phase}:${s.route ?? '-'}`)
  )
}
const timed = async <T>(run: () => Promise<T>): Promise<[T, number]> => {
  const t = Date.now()
  return [await run(), Date.now() - t]
}
const open = (c: HomeConnector) => c.open(HOST, 13080)
const now = (c: HomeConnector): RouteStatus => c.status(HOST, 13080)
const on = (route: RouteKind, preference: RoutePreference = 'auto'): RouteStatus => ({ phase: 'connected', route, preference, failures: {} })
const switching = (preference: RoutePreference = 'auto'): RouteStatus => ({ phase: 'switching', route: null, preference, failures: {} })
const failure = (c: HomeConnector): Promise<RouteError> =>
  open(c).then(
    () => Promise.reject(new Error('不该连上')),
    (e: RouteError) => e
  )
// 慢握手（高负载）下 FAST 的 80/120ms 错峰会先于握手完成而多拨一条：断言「不该拨下一条」的时段用大错峰 + 10s deadline（握手在 deadline 内完成即可），断言本身不变。
const NO_NEXT = { staggerMs: [60_000, 60_000], stickyGraceMs: 300, deadlineMs: 10_000 }

describe('选路（home-route-selection）', () => {
  let home: FakeHome
  beforeAll(() => {
    expect(ROUTE_TIMINGS).toEqual({ staggerMs: [800, 1200], stickyGraceMs: 3000, deadlineMs: 12_000 })
  })

  it('在家只用局域网；离家按间隔换到中转', async () => {
    home = await start()
    const atHome = network({ lan: home, relay: home, tail: home })
    ;(await open(connector(atHome, false, [], NO_NEXT))).destroy()
    expect(atHome.dials).toEqual([LAN])
    const away = network({ lan: SILENT, relay: home, tail: home })
    // 局域网静默：80ms 后按间隔试中转（>=75 下界保留）；中转握手慢也不该再拨下一条
    const c = connector(away, false, [], { staggerMs: [80, 60_000], stickyGraceMs: 300, deadlineMs: 10_000 })
    ;(await open(c)).destroy()
    expect(away.dials).toEqual([LAN, RELAY])
    expect(away.at.get(RELAY)! - away.at.get(LAN)!).toBeGreaterThanOrEqual(75)
    expect(c.status(HOST, 13080)).toEqual(on('relay'))
  })

  it('提前失败立即试下一条；全部失败时逐条说明，且不含地址', async () => {
    home = await start()
    // 大错峰 + deadline：正确实现局域网快速失败后立即试下一条（毫秒级）；若实现改成等错峰，60s 错峰会撞上 10s deadline 而失败。不依赖墙钟上界。
    const net = network({ relay: home })
    const c = connector(net, false, [], { staggerMs: [60_000, 60_000], stickyGraceMs: 60_000, deadlineMs: 10_000 })
    ;(await open(c)).destroy()
    expect(net.dials).toEqual([LAN, RELAY])
    expect(c.status(HOST, 13080)).toEqual(on('relay'))
    const d = connector(network({ lan: SILENT }))
    const e = await failure(d)
    expect(e.failures).toEqual({ lan: 'timeout', relay: 'refused', tailscale: 'refused' })
    expect(d.status(HOST, 13080).phase).toBe('offline')
    for (const secret of [LAN, RELAY, HOST]) expect(String(e)).not.toContain(secret)
  })

  it('记住路线；变慢时先独占再放开；网络变化后重新从局域网选', async () => {
    home = await start()
    const net = network({ lan: REFUSED, relay: home, tail: home })
    const statuses: string[] = []
    // 独占 grace 5s：中转变慢时要等 5s 才放开局域网（下界断言同步为 5_000 − 100）
    const c = connector(net, false, statuses, { staggerMs: [60_000, 60_000], stickyGraceMs: 5_000, deadlineMs: 10_000 })
    ;(await open(c)).destroy()
    net.dials.length = 0
    net.peers.lan = home
    ;(await open(c)).destroy()
    expect(net.dials).toEqual([RELAY])
    net.peers.relay = SILENT
    net.dials.length = 0
    const [socket, ms] = await timed(() => open(c))
    socket.destroy()
    expect(ms).toBeGreaterThanOrEqual(4_900)
    expect(net.dials).toEqual([RELAY, LAN])
    net.peers.relay = home
    c.networkChanged()
    net.dials.length = 0
    ;(await open(c)).destroy()
    expect(net.dials).toEqual([LAN])
    expect(statuses).toEqual(['switching:-', 'connected:relay', 'switching:relay', 'connected:lan', 'switching:-', 'connected:lan'])
  })

  it('网络变化之前开始的连接不改写之后的选择', async () => {
    home = await start()
    const net = network({ lan: SILENT, relay: home, tail: home })
    const c = connector(net)
    const old = open(c)
    net.peers.lan = home
    c.networkChanged()
    ;(await open(c)).destroy()
    ;(await old).destroy()
    expect(c.status(HOST, 13080)).toEqual(on('lan'))
  })

  it('局域网证书不对是不在家；公网路线证书不对就停止换路，且不发送内容', async () => {
    home = await start()
    const stranger = await start(serverLeaf(publicCA))
    const c = connector(network({ lan: stranger, relay: home }), false, [], NO_NEXT)
    ;(await open(c)).destroy()
    expect(c.status(HOST, 13080).route).toBe('relay')
    const net = network({ lan: REFUSED, relay: stranger, tail: home })
    const d = connector(net, false, [], NO_NEXT)
    const e = await failure(d)
    expect(e.untrusted).toBe('relay')
    expect(net.dials).not.toContain(HOST)
    expect(d.status(HOST, 13080).phase).toBe('untrusted')
    expect(stranger.seen).toEqual([])
  })

  // 本用例串行起 24 个 FakeHome 并逐个握手（2 系统 × 3 路线 × 4 张证书）：正常约 0.2–0.3 秒；铁匠 2026-12-30 在 fix-routes-slow-handshake-timings
  // 实测单次握手慢到 800ms 时累计超过 vitest 默认 15s 会假红（1 failed | 7 passed、15004ms）。它断言的是每条路线认哪种证书、是否出示设备证书，
  // 不测耗时；所以只给这一条显式 60s 预算，默认 testTimeout 与其余用例不动。
  it('信任表：每条路线认哪种证书、是否出示设备证书', { timeout: 60_000 }, async () => {
    const leaves = { home: serverLeaf(homeCA), backup: serverLeaf(backupCA), public: serverLeaf(publicCA), other: serverLeaf(homeCA, 'other.test') }
    for (const system of [false, true]) {
      for (const route of ['lan', 'relay', 'tail'] as const) {
        const usesSystem = system && route === 'tail'
        for (const [name, leaf] of Object.entries(leaves)) {
          const label = `${system ? '发现类' : 'dsh'} ${route} ${name}`
          const server = await start(leaf)
          const c = connector(network({ [route]: server }), system)
          const accepted = usesSystem ? name === 'public' : name === 'home' || name === 'backup'
          if (!accepted) {
            expect((await failure(c)).failures[route === 'tail' ? 'tailscale' : route], label).toBe('untrusted')
            expect(server.seen, label).toEqual([])
            continue
          }
          await sendOver(await open(c), { method: 'GET', host: HOST, port: 13080, path: '/x' })
          expect(server.seen[0], label).toMatchObject({ device: usesSystem ? null : 'pc', protocol: 'http/1.1' })
        }
      }
    }
  })

  it('不认识的目标不拨号', async () => {
    const net = network({})
    const c = connector(net)
    await expect(c.open('other.test', 13080)).rejects.toBeInstanceOf(RouteError)
    await expect(c.open(HOST, 80)).rejects.toBeInstanceOf(RouteError)
    expect(c.knows(HOST, 80)).toBe(false)
    expect(net.dials).toEqual([])
  })

  it('NODE_TLS_REJECT_UNAUTHORIZED=0 时仍核对证书：局域网冒充换中转，公网冒充报 untrusted 且对方未见任何内容', async () => {
    // 1.25.0 安全审查 I-1：该环境变量会让未显式指定 rejectUnauthorized 的 tls.connect 关掉证书核对；secureToHome 必须不受它影响。
    const prev = process.env.NODE_TLS_REJECT_UNAUTHORIZED
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'
    try {
      home = await start()
      const stranger = await start(serverLeaf(publicCA))
      const c = connector(network({ lan: stranger, relay: home }), false, [], NO_NEXT)
      ;(await open(c)).destroy()
      expect(c.status(HOST, 13080).route).toBe('relay')
      const net = network({ lan: REFUSED, relay: stranger, tail: home })
      const d = connector(net, false, [], NO_NEXT)
      const e = await failure(d)
      expect(e.untrusted).toBe('relay')
      expect(net.dials).not.toContain(HOST)
      expect(d.status(HOST, 13080).phase).toBe('untrusted')
      expect(stranger.seen).toEqual([])
    } finally {
      if (prev === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED
      else process.env.NODE_TLS_REJECT_UNAUTHORIZED = prev
    }
  })
})

// [req:home-route-selection#manual-route-choice]
describe('固定路线（manual-route-choice）', () => {
  const each = [
    { route: lan, key: 'lan' },
    { route: relay, key: 'relay' },
    { route: tail, key: 'tail' }
  ] as const
  // 错峰很短：若实现还会启动别的路线，等超时的那一例里一定会拨到。
  const fixedTo = (net: ReturnType<typeof network>, preference: RoutePreference, routes?: Route[]): HomeConnector => {
    const c = connector(net, false, [], { staggerMs: [50, 50], stickyGraceMs: 100, deadlineMs: 1_500 }, routes)
    c.setPreference(preference)
    return c
  }

  it('fixed route never falls back', async () => {
    const home = await start()
    for (const { route, key } of each) {
      const net = network({ lan: home, relay: home, tail: home })
      const c = fixedTo(net, route.kind)
      ;(await open(c)).destroy()
      ;(await open(c)).destroy()
      expect(net.dials, `${key} 可用时只拨自己`).toEqual([route.host, route.host])
      expect(now(c)).toEqual(on(route.kind, route.kind))
      for (const [bad, reason] of [[REFUSED, 'refused'], [SILENT, 'timeout']] as const) {
        net.peers[key] = bad
        net.dials.length = 0
        const e = await failure(c)
        expect([e.failures, e.untrusted]).toEqual([{ [route.kind]: reason }, null])
        expect(net.dials, `${key} ${reason} 时不得改走其他路线`).toEqual([route.host])
        expect(now(c)).toEqual({ phase: 'offline', route: route.kind, preference: route.kind, failures: { [route.kind]: reason } })
      }
      net.peers[key] = home
      ;(await open(c)).destroy()
      expect(now(c), '恢复后仍走这一条，失败原因随之清除').toEqual(on(route.kind, route.kind))
    }
  })

  it('fixed route unavailable fails without dialing', async () => {
    for (const { route } of each) {
      const net = network({})
      const c = fixedTo(net, route.kind, [lan, relay, tail].filter((r) => r !== route))
      expect((await failure(c)).failures).toEqual({ [route.kind]: 'unavailable' })
      expect(net.dials).toEqual([])
      expect(now(c)).toEqual({ phase: 'offline', route: route.kind, preference: route.kind, failures: { [route.kind]: 'unavailable' } })
    }
  })

  const stopsWhenUntrusted = async ({ route, key }: (typeof each)[number]): Promise<void> => {
    const home = await start()
    for (const leaf of [serverLeaf(publicCA), serverLeaf(homeCA, 'other.test')]) {
      const stranger = await start(leaf)
      const net = network({ lan: home, relay: home, tail: home, [key]: stranger })
      const c = fixedTo(net, route.kind)
      const e = await failure(c)
      expect([e.untrusted, e.failures]).toEqual([route.kind, { [route.kind]: 'untrusted' }])
      expect(net.dials).toEqual([route.host])
      expect(stranger.seen).toEqual([])
      expect(now(c)).toEqual({ phase: 'untrusted', route: route.kind, preference: route.kind, failures: { [route.kind]: 'untrusted' } })
    }
  }
  it('fixed route untrusted on lan stops without fallback', () => stopsWhenUntrusted(each[0]))
  it.each(each.slice(1))('fixed route untrusted on $key stops without fallback', stopsWhenUntrusted)

  it('network change keeps the fixed route', async () => {
    const home = await start()
    const net = network({ lan: home, relay: home, tail: home })
    const c = fixedTo(net, 'relay')
    ;(await open(c)).destroy()
    c.networkChanged()
    expect(now(c)).toEqual(switching('relay'))
    ;(await open(c)).destroy()
    net.peers.relay = REFUSED
    c.networkChanged()
    await failure(c)
    expect(net.dials).toEqual([RELAY, RELAY, RELAY])
  })

  it('preference change invalidates older selection', async () => {
    const home = await start()
    // 自动选路还在途时固定到 Tailscale
    const net = network({ lan: SILENT, relay: home, tail: home })
    const c = connector(net, false, [], { staggerMs: [200, 60_000], stickyGraceMs: 300, deadlineMs: 10_000 })
    const old = open(c)
    c.setPreference('tailscale')
    ;(await old).destroy()
    expect(now(c), '旧结果不得改写新选择').toEqual(switching('tailscale'))
    ;(await open(c)).destroy()
    expect(now(c)).toEqual(on('tailscale', 'tailscale'))
    // 反过来：固定路线还在途时切回自动，它的失败也不得改写
    c.setPreference('relay')
    net.peers.relay = await start(serverLeaf(publicCA))
    net.peers.lan = home
    const fixed = failure(c)
    c.setPreference('auto')
    ;(await open(c)).destroy()
    await fixed
    expect(now(c)).toEqual(on('lan'))
  })

  it('saving a preference keeps the open connection and its route', async () => {
    const home = await start()
    const net = network({ lan: home, relay: home, tail: home })
    const statuses: string[] = []
    const c = connector(net, false, statuses, NO_NEXT)
    const live = await open(c)
    c.setPreference('tailscale')
    expect(now(c), '现有连接仍走局域网').toEqual(on('lan', 'tailscale'))
    expect(net.dials, '保存偏好本身不拨号').toEqual([LAN])
    const answer = await sendOver(live, { method: 'GET', host: HOST, port: 13080, path: '/x' })
    expect(answer.status, '连接没有被关闭').toBeGreaterThan(0)
    ;(await open(c)).destroy()
    c.setPreference('auto')
    ;(await open(c)).destroy()
    expect(net.dials, '切回自动后从局域网重新比起').toEqual([LAN, HOST, LAN])
    const notices = statuses.length
    c.setPreference('auto')
    expect(statuses.length, '没有变化就不通知').toBe(notices)
  })

  // [req:home-route-selection#staggered-routes] [req:home-route-selection#sticky-route]
  it('自动选路全部失败时保留每条路线的原因，网络变化后清除', async () => {
    const c = connector(network({ lan: await start(serverLeaf(publicCA)) }), false, [], NO_NEXT)
    await failure(c)
    expect(now(c)).toEqual({ phase: 'offline', route: null, preference: 'auto', failures: { lan: 'untrusted', relay: 'refused', tailscale: 'refused' } })
    c.networkChanged()
    expect(now(c)).toEqual(switching())
  })
})
