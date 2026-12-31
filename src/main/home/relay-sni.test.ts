// 公网中转不发 SNI，主机名与证书照样核对。与 Android 的 RelaySniTest 对应。
import { generateKeyPairSync } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:https'
import type { Server } from 'node:https'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TLSSocket } from 'node:tls'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HomeDirectory } from './directory'
import { startEnrollment } from './enroll'
import { sendOver } from './http'
import { HomeConnector, RouteError } from './routes'
import type { HomeTrust, Route } from './routes'
import { parseServiceConfig } from './service-config'
import { SpeedTestRunner } from './speed-test'
import type { SpeedTestRouteResult } from './types'
import { CODE, FakeHome, HOST, LAN, LINE, REFUSED, RELAY, REMOTE_CODE, backupCA, deviceCA, deviceCertificate, homeCA, publicCA, serverLeaf } from './testkit'
import type { Leaf } from './testkit'

const lan: Route = { kind: 'lan', host: LAN, port: 13080 }
const relay: Route = { kind: 'relay', host: RELAY, port: 13080 }
const tail: Route = { kind: 'tailscale', host: HOST, port: 13080 }

const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
const trust: HomeTrust = {
  roots: [homeCA.cert, backupCA.cert],
  systemRoots: [publicCA.cert],
  device: () => ({ key: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string, chain: deviceCertificate(publicKey, 'pc') + deviceCA.cert })
}

const closing: (() => void)[] = []
afterEach(() => closing.splice(0).forEach((close) => close()))

// watch 每次完成的握手记一项：客户端发来的 SNI；没有发时 Node 给的是 false。
function watch(server: Server): unknown[] {
  const names: unknown[] = []
  server.on('secureConnection', (s) => names.push((s as TLSSocket & { servername?: unknown }).servername))
  closing.push(() => {
    server.closeAllConnections()
    server.close()
  })
  return names
}

const PAGE = '<form method="post" action="/__gw/login"><input id="code" name="code"></form>'

interface Peer {
  port: number
  names: unknown[]
  devices: (string | null)[]
}

// peer 扮演路线那头的家里，每个请求记下设备证书；rejectSni 时拒绝带 SNI 的握手。
async function peer(leaf: Leaf = serverLeaf(homeCA), rejectSni = false): Promise<Peer> {
  const devices: Peer['devices'] = []
  const server = createServer(
    {
      key: leaf.key,
      cert: leaf.cert,
      ca: [deviceCA.cert],
      requestCert: true,
      rejectUnauthorized: false,
      ...(rejectSni ? { SNICallback: (_name: string, done: (error: Error) => void) => done(new Error('不接受 SNI')) } : {})
    },
    (req, res) => {
      devices.push(((req.socket as TLSSocket).getPeerCertificate()?.subject as { CN?: string } | undefined)?.CN ?? null)
      res.writeHead(200, { 'Content-Type': 'text/html' })
      res.end(PAGE)
    }
  )
  const names = watch(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { port: (server.address() as { port: number }).port, names, devices }
}

const connector = (route: Route, to: Peer, systemTrustOnTailscale = false): HomeConnector =>
  new HomeConnector(() => ({ routes: [route], systemTrustOnTailscale }), trust, () => connect(to.port, '127.0.0.1'))
const get = async (c: HomeConnector): Promise<string> => (await sendOver(await c.open(HOST, 13080), { method: 'GET', host: HOST, port: 13080, path: '/' })).body
const failure = (run: Promise<unknown>): Promise<RouteError> =>
  run.then(
    () => Promise.reject(new Error('不该连上')),
    (e: unknown) => (e instanceof RouteError ? e : Promise.reject(e as Error))
  )

// [req:home-route-selection#relay-omits-sni]
describe('公网中转省略 SNI（relay-omits-sni）', () => {
  it('relay route omits sni and still verifies home hostname and device certificate', async () => {
    for (const ca of [homeCA, backupCA]) {
      const home = await peer(serverLeaf(ca))
      const c = connector(relay, home)
      expect(await get(c)).toBe(PAGE)
      expect(home.names).toEqual([false])
      expect(home.devices).toEqual(['pc'])
      expect(c.status(HOST, 13080)).toMatchObject({ phase: 'connected', route: 'relay' })
    }
  })

  it('relay route rejects wrong hostname and wrong ca without sni', async () => {
    // localhost 是 Node 不知道主机名时默认核对的名字
    for (const leaf of [serverLeaf(homeCA, 'other.test'), serverLeaf(homeCA, 'localhost'), serverLeaf(publicCA)]) {
      const home = await peer(leaf)
      const e = await failure(get(connector(relay, home)))
      expect([e.untrusted, e.failures]).toEqual(['relay', { relay: 'untrusted' }])
      expect(home.devices, '不发送请求').toEqual([])
    }
  })

  it('relay route succeeds when server rejects sni', async () => {
    const home = await peer(serverLeaf(homeCA), true)
    expect(await get(connector(relay, home))).toBe(PAGE)
    expect(home.names).toEqual([false])
    // 带 SNI 的路线在这台服务端上连不上，说明它真的在拒绝
    expect((await failure(get(connector(lan, home)))).failures).toEqual({ lan: 'other' })
  })

  it('lan and tailscale routes still send canonical sni', async () => {
    for (const [route, ca, system, device] of [[lan, homeCA, false, 'pc'], [tail, homeCA, false, 'pc'], [tail, publicCA, true, null]] as const) {
      const home = await peer(serverLeaf(ca))
      expect(await get(connector(route, home, system))).toBe(PAGE)
      expect(home.names).toEqual([HOST])
      expect(home.devices).toEqual([device])
    }
  })

  const measure = async (route: Route, to: Peer): Promise<SpeedTestRouteResult> => {
    const r = new SpeedTestRunner({ target: () => ({ host: HOST, port: 13080, routes: [route] }), dial: () => connect(to.port, '127.0.0.1'), trust, onChange: () => {} })
    closing.push(() => r.reset())
    expect(r.start()).toBe(true)
    await vi.waitFor(() => expect(r.state().phase).toBe('done'), { timeout: 5_000 })
    return r.state().results[0]!
  }

  it('relay speed test probe omits sni', async () => {
    for (const [route, name] of [[relay, false], [lan, HOST], [tail, HOST]] as const) {
      const home = await peer()
      expect(await measure(route, home)).toMatchObject({ route: route.kind, ok: true })
      expect(home.names).toEqual([name])
      expect(new Set(home.devices)).toEqual(new Set(['pc']))
    }
    const impostor = await peer(serverLeaf(homeCA, 'other.test'))
    expect(await measure(relay, impostor)).toEqual({ route: 'relay', ok: false, reason: 'untrusted' })
    expect(impostor.devices).toEqual([])
  })

  it('relay discovery target omits sni too', async () => {
    const home = await FakeHome.start()
    const names = watch(home.server)
    const dir = mkdtempSync(join(tmpdir(), 'relay-sni-'))
    closing.push(() => rmSync(dir, { recursive: true, force: true }))
    const directory = new HomeDirectory(parseServiceConfig(LINE).config, dir, trust, (host) => (host === RELAY ? connect(home.port, '127.0.0.1') : REFUSED()), () => 0, () => {})
    await directory.discover()
    expect(directory.discovery).not.toBeNull()
    // 更新与诊断走同一个入口
    await sendOver(await directory.connector.open(HOST, 18791), { method: 'GET', host: HOST, port: 18791, path: '/dsh-updates/' })
    expect(directory.connector.status(HOST, 18791).route).toBe('relay')
    expect(home.lines()).toEqual(['GET /api/discovery/v1', 'GET /dsh-updates/'])
    expect(names).toEqual([false, false])
  })

  // 登记没有中转这条路：本机登记走局域网，远程登记走 Tailscale。
  it('enrollment still sends canonical sni', async () => {
    const home = await FakeHome.start()
    const names = watch(home.server)
    const dials: string[] = []
    for (const code of [CODE, REMOTE_CODE]) {
      const { config, enrollToken, enrollHost } = parseServiceConfig(code)
      const dial = (host: string): ReturnType<typeof connect> => {
        dials.push(host)
        return connect(home.port, '127.0.0.1')
      }
      await startEnrollment(config, enrollToken!, { ...trust, device: () => null }, dial, () => {}, enrollHost && { enrollHost, onPairing: () => {}, sleep: async () => {} }).result
    }
    // 本机一次；远程预检、提交各一次
    expect(dials).toEqual([LAN, HOST, HOST])
    expect(names).toEqual([HOST, HOST, HOST])
  })
})
