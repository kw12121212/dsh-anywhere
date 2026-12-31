import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { connect } from 'node:net'
import { SESSION_COOKIE } from './gateway'
import { clearLegacyCookies, sessionJar } from './cookies'
import type { CookieStore } from './cookies'
import { ROUTE_NOT_SAVED, ROUTE_NOT_SELECTABLE, bindMessage, problemText, routeProblemText, routeText, routeTextIn } from './messages'
import type { PartitionSession } from './partition'
import { HomeRuntime } from './runtime'
import { TEST_HOME_ARG, testHomeOverrides } from './test-overrides'
import { CODE, Computer, FAST, FakeHome, HOST, LABEL, LINE, RELAY, REMOTE_CODE, homeCA, publicCA, refusal } from './testkit'
import type { HomeView } from '../view-state'

class Partition implements PartitionSession {
  verify: Parameters<PartitionSession['setCertificateVerifyProc']>[0] = null
  proxy = 'DIRECT'
  log: string[] = []
  stuck = false
  setCertificateVerifyProc(proc: Parameters<PartitionSession['setCertificateVerifyProc']>[0]): void {
    this.verify = proc
    this.log.push(proc === null ? 'verify:default' : 'verify')
  }
  async setProxy(c: { mode?: string; pacScript?: string }): Promise<void> {
    const pac = Buffer.from(c.pacScript?.split('base64,')[1] ?? '', 'base64').toString()
    this.proxy = this.stuck ? 'DIRECT' : (/PROXY 127\.0\.0\.1:\d+/.exec(pac)?.[0] ?? 'DIRECT')
    this.log.push(`proxy:${c.mode}`)
  }
  async resolveProxy(): Promise<string> {
    return this.proxy
  }
  async closeAllConnections(): Promise<void> {
    this.log.push('close')
  }
  get port(): number {
    return Number(this.proxy.split(':')[1])
  }
  accepts(data: string): number {
    let r = 99
    this.verify!({ hostname: HOST, certificate: { data } }, (x) => (r = x))
    return r
  }
}

let home: FakeHome
let pc: Computer
let parts: Partition[]
let switched: number
let running: HomeRuntime[]
let steps: HomeView['step'][]
beforeEach(async () => {
  home = await FakeHome.start()
  pc = new Computer(home)
  parts = [new Partition(), new Partition(), new Partition()]
  switched = 0
  running = []
  steps = []
})
afterEach(() => {
  running.forEach((r) => r.close())
  home.close()
  pc.dispose()
})

async function runtime(roots = [homeCA.cert]): Promise<HomeRuntime> {
  const r = new HomeRuntime({
    dir: pc.dir,
    vault: pc.vault,
    roots,
    dial: (host, port) => {
      pc.dials.push(`${host}:${port}`)
      if (!pc.reachable(host)) throw Object.assign(new Error('refused'), { code: 'ECONNREFUSED' })
      return connect(home.port, '127.0.0.1')
    },
    jar: () => pc.jar,
    clearLegacyCookies: async () => {},
    clock: () => pc.now,
    sleep: async (ms) => void (pc.now += ms),
    timings: FAST,
    partitions: parts,
    onView: () => void steps.push(r.view().step),
    onSwitched: () => (switched += 1)
  })
  running.push(r)
  await r.start()
  return r
}
const settled = (r: HomeRuntime): Promise<void> =>
  expect.poll(() => r.view().step.kind !== 'waiting' && !r.view().unbinding).toBe(true) as unknown as Promise<void>
async function bound(): Promise<HomeRuntime> {
  const r = await runtime()
  expect(await r.bind(CODE)).toEqual({ ok: true })
  await settled(r)
  return r
}
const open = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const s = connect(port, '127.0.0.1')
    s.once('connect', () => (s.destroy(), resolve(true)))
    s.once('error', () => resolve(false))
  })

describe('没有绑定时（unbound-unchanged）', () => {
  it('不碰任何会话分区，不开转发口，不建目录里的文件', async () => {
    const r = await runtime()
    expect(parts.map((p) => p.log)).toEqual([[], [], []])
    expect([r.bound, r.dshURL, r.updatesURL, r.diagnosticsURL, r.serves(`https://${HOST}:13080/`)]).toEqual([false, null, null, null, false])
    expect(r.proxyLogin({ isProxy: true, host: '127.0.0.1', port: 1 })).toBeNull()
    expect(readdirSync(pc.dir)).toEqual([])
    r.networkChanged()
    expect(pc.dials).toEqual([])
  })
})

describe('绑定后', () => {
  it('每个分区都装上转发口，之后才切换连接；重启后同样装好', async () => {
    const r = await bound()
    expect(switched).toBe(1)
    for (const p of parts) {
      expect(p.proxy).toMatch(/^PROXY 127\.0\.0\.1:\d+$/)
      expect(p.log.slice(0, 2)).toEqual(['verify', 'verify'])
      expect(p.accepts(homeCA.cert)).toBe(-2)
    }
    expect(r.proxyLogin({ isProxy: true, host: '127.0.0.1', port: parts[0]!.port })?.password).toHaveLength(43)
    expect([r.serves(`https://${HOST}:13080/x`), r.serves(`https://${HOST}:18791/`), r.serves('不是地址')]).toEqual([true, false, false])
    expect(r.view()).toMatchObject({ host: HOST, route: '局域网', stale: false, step: { kind: 'idle' } })
    r.close()
    parts = [new Partition(), new Partition(), new Partition()]
    const again = await runtime()
    expect(parts.every((p) => p.proxy.startsWith('PROXY'))).toBe(true)
    expect(await again.checkIn()).toEqual({ kind: 'ready' })
  })

  it('转发口装不上时不放行，也不退回直接连接；恢复后自动装好', async () => {
    const r = await bound()
    r.close()
    parts = [new Partition(), new Partition(), new Partition()]
    parts[2]!.stuck = true
    const again = await runtime()
    expect(await again.checkIn()).toEqual({ kind: 'unreachable', reason: 'other' })
    expect(parts.map((p) => p.accepts(publicCA.cert))).toEqual([-2, -2, -2])
    parts[2]!.stuck = false
    expect(await again.checkIn()).toEqual({ kind: 'ready' })
  })

  it('显示指纹，取消后回到原样；失败说明原因；同时只进行一次', async () => {
    const r = await runtime()
    let answer = (): void => {}
    home.enrollReply = async () => {
      await new Promise<void>((resolve) => (answer = resolve))
      return refusal(403, 'declined')
    }
    await r.bind(CODE)
    await expect.poll(() => (r.view().step as { fingerprint?: string | null }).fingerprint ?? '').toMatch(/^[0-9A-F ]{19}$/)
    expect(await r.bind(CODE)).toEqual({ ok: false, error: '上一次操作还没有结束。' })
    r.cancelBind()
    expect(r.view().step).toEqual({ kind: 'idle' })
    answer()
    home.enrollReply = () => refusal(403, 'declined')
    await r.bind(CODE)
    await settled(r)
    expect(r.view().step).toEqual({ kind: 'failed', message: bindMessage('declined') })
    expect([switched, r.bound]).toEqual([0, false])
  })

  // [req:desktop-home-access#bind-by-paste]
  describe('远程登记的配对码只在等家里作答期间显示', () => {
    const pairings = (): (object | null)[] => steps.map((s) => (s.kind === 'waiting' ? (s.pairing ?? null) : null))
    const codeShown = (r: HomeRuntime): Promise<string> =>
      expect.poll(() => (r.view().step as { pairing?: { code: string } }).pairing?.code ?? '').toMatch(/^\d{6}$/).then(() => (r.view().step as { pairing: { code: string } }).pairing.code)

    it('remote pairing code is cleared before saving, on success', async () => {
      const r = await runtime()
      let during: HomeView['step'] | null = null
      home.ackReply = (ok) => {
        during = r.view().step
        r.cancelBind() // 开始保存之后不再受理
        home.pending = null
        return { status: 200, body: JSON.stringify(ok) }
      }
      expect(await r.bind(REMOTE_CODE)).toEqual({ ok: true })
      await settled(r)
      const shown = steps.find((s) => s.kind === 'waiting' && s.pairing !== undefined)
      expect(shown).toEqual({
        kind: 'waiting',
        fingerprint: expect.stringMatching(/^[0-9A-F ]{19}$/) as string,
        pairing: { code: expect.stringMatching(/^\d{6}$/) as string, host: HOST, label: LABEL }
      })
      expect(during).toEqual({ kind: 'waiting', fingerprint: null })
      expect([r.view().step, r.bound, switched]).toEqual([{ kind: 'idle' }, true, 1])
      expect(pairings().at(-1)).toBeNull()
    })

    it.each([
      ['配对码被拒', 'pair_failed', 'pair-rejected'],
      ['家里没有同意', 'declined', 'declined']
    ] as const)('失败时清除，说明里不含配对码：%s', async (_name, code, reason) => {
      const r = await runtime()
      let answer = (): void => {}
      home.enrollReply = async () => {
        await new Promise<void>((resolve) => (answer = resolve))
        return refusal(403, code)
      }
      await r.bind(REMOTE_CODE)
      await codeShown(r)
      // 配对码先于登记请求显示；请求到了家里，answer 才接得上
      await expect.poll(() => home.lines()).toContain('POST /enroll')
      answer()
      await settled(r)
      expect(r.view().step).toEqual({ kind: 'failed', message: bindMessage(reason) })
      expect([switched, r.bound, readdirSync(pc.dir)]).toEqual([0, false, []])
    })

    it('取消时清除；没有激活时说明没有确认成功', async () => {
      const r = await runtime()
      home.enrollReply = () => new Promise(() => {})
      await r.bind(REMOTE_CODE)
      const code = await codeShown(r)
      r.cancelBind()
      expect(r.view().step).toEqual({ kind: 'idle' })
      home.enrollReply = null
      home.ackReply = () => refusal(410, 'closed')
      await r.bind(REMOTE_CODE)
      await settled(r)
      expect(r.view().step).toEqual({ kind: 'failed', message: bindMessage('not-confirmed') })
      expect([switched, r.bound, JSON.stringify(r.view()).includes(code)]).toEqual([0, false, false])
    })

    it('连不上时提示检查系统 Tailscale', async () => {
      const r = await runtime()
      pc.reachable = () => false
      await r.bind(REMOTE_CODE)
      await settled(r)
      expect(r.view().step).toEqual({ kind: 'failed', message: bindMessage('unreachable', true) })
    })
  })

  it('不能用的文字与缺少条件时给出可读原因', async () => {
    const r = await runtime()
    const error = async (x: HomeRuntime, text: string): Promise<string> => ((await x.bind(text)) as { error: string }).error
    expect(await error(r, 'https://a.test/?token=1')).toContain('这不是绑定码')
    expect(await error(r, 'dsh1;origin=x')).toContain('不完整')
    expect(await error(r, LINE)).toBe(bindMessage('no-code'))
    pc.vault.ok = false
    expect(await error(r, CODE)).toContain('GNOME 钥匙串')
    const bare = await runtime([])
    expect([bare.view().available, await error(bare, CODE)]).toEqual([false, bindMessage('no-roots')])
    expect(pc.dials).toEqual([])
  })

  it('已绑定时粘贴不含注册码的一行只更新地址', async () => {
    const r = await bound()
    expect(await r.bind(LINE.replace(RELAY, '203.0.113.99'))).toEqual({ ok: true })
    expect(r.view().notice).toBe('地址已更新。')
    expect(switched).toBe(2)
    expect(await r.bind(LINE.replace(HOST, 'other.test'))).toEqual({ ok: false, error: bindMessage('other-home') })
  })

  it('换证、重新绑定与网络变化后，旧连接都会断开', async () => {
    const r = await bound()
    const door = (): Set<unknown> => (r as unknown as { door: { sockets: Set<unknown> } }).door.sockets
    const hold = async (): Promise<void> => {
      connect(parts[0]!.port, '127.0.0.1')
      await expect.poll(() => door().size).toBe(1)
    }
    await hold()
    const closed = (): number => parts[2]!.log.filter((l) => l === 'close').length
    const before = closed()
    r.networkChanged()
    await expect.poll(() => door().size).toBe(0)
    expect(closed()).toBe(before + 1)
    await hold()
    pc.now += 60_000
    await r.bind(CODE)
    await settled(r)
    await expect.poll(() => door().size).toBe(0)
    const port = parts[0]!.port
    await hold()
    home.renewDue = true
    const { deviceCertificate, deviceCA } = await import('./testkit')
    home.renewReply = (key) => ({ status: 200, body: JSON.stringify({ cert_chain: [deviceCertificate(key, 'n'), deviceCA.cert] }) })
    expect(await r.checkIn()).toEqual({ kind: 'ready' })
    await expect.poll(() => door().size).toBe(0)
    expect(parts[0]!.port).toBe(port)
  })

  it('解除绑定：关闭转发口，分区恢复原样，说明家里仍要吊销', async () => {
    const r = await bound()
    const port = parts[0]!.port
    expect(await open(port)).toBe(true)
    await r.unbind()
    expect(await open(port)).toBe(false)
    for (const p of parts) expect([p.log.slice(-3), p.verify, p.proxy]).toEqual([['close', 'proxy:system', 'verify:default'], null, 'DIRECT'])
    expect(r.view()).toMatchObject({ host: null, notice: '已解除绑定。请在家里电脑上吊销这台电脑。' })
    expect(switched).toBe(2)
    pc.now += 60_000
    await r.bind(CODE)
    await settled(r)
    pc.reachable = () => false
    await r.unbind()
    expect(r.view().notice).toContain('没能通知家里')
  })
})

describe('连接路线测速（route-speed-test）', () => {
  it('开始与结束都通知界面，不断开连接、不重新连接；退出后清空', async () => {
    const r = await bound()
    const logs = parts.map((p) => [...p.log])
    const before = r.view()
    steps.length = 0
    expect([r.startSpeedTest(), r.startSpeedTest(), r.speedTest().phase]).toEqual([true, false, 'running'])
    r.cancelSpeedTest()
    expect([r.speedTest().phase, r.speedTest().results, r.startSpeedTest()]).toEqual(['cancelled', [], false])
    expect(r.speedTest().cooldownMs).toBeGreaterThan(29_000)
    expect(r.view().speedTest).toMatchObject({ phase: 'cancelled', results: [] })
    expect(steps).toHaveLength(2)
    expect(r.view()).toMatchObject({ route: before.route, routePreference: before.routePreference, routeProblem: before.routeProblem })
    expect([parts.map((p) => p.log), switched]).toEqual([logs, 1])
    r.close()
    expect(r.speedTest()).toEqual({ phase: 'idle', results: [], fastest: null, fastestTtfb: null, cooldownMs: 0 })
  })

  it('没有绑定，或正在解除绑定时不能开始', async () => {
    expect((await runtime()).startSpeedTest()).toBe(false)
    const r = await bound()
    const leaving = r.unbind()
    expect(r.startSpeedTest()).toBe(false)
    await leaving
    expect([r.startSpeedTest(), r.speedTest().phase]).toEqual([false, 'idle'])
  })
})

// [req:desktop-home-access#route-visible]
describe('路线选择（manual-route-choice）', () => {
  const closes = (): number[] => parts.map((p) => p.log.filter((l) => l === 'close').length)

  it('saved route preference does not drop connections', async () => {
    const r = await bound()
    const before = [closes(), switched]
    const sockets = (r as unknown as { door: { sockets: Set<unknown> } }).door.sockets
    connect(parts[0]!.port, '127.0.0.1')
    await expect.poll(() => sockets.size).toBe(1)
    pc.dials.length = 0
    const shown = steps.length
    expect(r.setRoutePreference('relay')).toEqual({ ok: true })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect([closes(), switched]).toEqual(before)
    expect([sockets.size, pc.dials]).toEqual([1, []])
    expect(steps.length, '刷新显示').toBeGreaterThan(shown)
    expect(r.view()).toMatchObject({ route: '局域网', routePreference: 'relay', routeProblem: null })
  })

  it('retry now triggers reconnection', async () => {
    const r = await bound()
    r.setRoutePreference('relay')
    const [before, times] = [closes(), switched]
    const sockets = (r as unknown as { door: { sockets: Set<unknown> } }).door.sockets
    connect(parts[0]!.port, '127.0.0.1')
    await expect.poll(() => sockets.size).toBe(1)
    await r.retryNow()
    expect(r.view().route, '忘掉原来的路线').toBe('正在切换')
    expect(closes()).toEqual(before.map((n) => n + 1))
    await expect.poll(() => sockets.size).toBe(0)
    expect(switched).toBe(times + 1)
    pc.dials.length = 0
    expect(await r.checkIn()).toEqual({ kind: 'ready' })
    expect(pc.dials.every((d) => d.startsWith(`${RELAY}:`))).toBe(true)
    expect(r.view().route).toBe('公网中转')
    // 固定的路线连不上：说明是哪条、为什么，不换路
    pc.reachable = (host) => host !== RELAY
    await r.retryNow()
    await r.checkIn()
    expect(r.view()).toMatchObject({ route: '连不上家里', routePreference: 'relay', routeProblem: '公网中转：拒绝连接' })
    const idle = await (async () => (await r.unbind(), switched))()
    await r.retryNow()
    expect(switched, '没有绑定时什么都不做').toBe(idle)
  })

  it('route selectable requires registered device', async () => {
    const r = await runtime()
    expect(r.view()).toMatchObject({ routeSelectable: false, routePreference: 'auto', routeProblem: null })
    expect(r.setRoutePreference('lan')).toEqual({ ok: false, error: ROUTE_NOT_SELECTABLE })
    await r.bind(CODE)
    await settled(r)
    expect(r.view().routeSelectable).toBe(true)
    r.close()
    // 有一行配置，但本机的登记不在了
    for (const f of readdirSync(pc.dir)) if (f !== 'service-config.json') rmSync(join(pc.dir, f), { recursive: true })
    const lost = await runtime()
    expect(lost.view()).toMatchObject({ host: HOST, routeSelectable: false })
    expect(lost.setRoutePreference('lan')).toEqual({ ok: false, error: ROUTE_NOT_SELECTABLE })
    expect(existsSync(join(pc.dir, 'route-preference'))).toBe(false)
  })

  it('存不下时说明没有保存，原来的偏好不变', async () => {
    const r = await bound()
    mkdirSync(join(pc.dir, 'route-preference'))
    expect(r.setRoutePreference('relay')).toEqual({ ok: false, error: ROUTE_NOT_SAVED })
    expect(r.view().routePreference).toBe('auto')
  })
})

describe('会话 cookie', () => {
  class Store implements CookieStore {
    all: { name: string; value: string; domain: string; path: string; secure: boolean }[] = []
    removed: string[] = []
    lastSet: object = {}
    async get(f: { url?: string; name?: string }): Promise<Store['all']> {
      return this.all.filter((c) => (f.name === undefined || c.name === f.name) && (f.url === undefined || new URL(f.url).hostname === c.domain))
    }
    async set(d: Parameters<CookieStore['set']>[0]): Promise<void> {
      this.lastSet = d
      this.all.push({ name: d.name, value: d.value, domain: new URL(d.url).hostname, path: d.path, secure: d.secure })
    }
    async remove(url: string, name: string): Promise<void> {
      this.removed.push(`${url} ${name}`)
      this.all = this.all.filter((c) => c.name !== name)
    }
    async flushStore(): Promise<void> {}
  }

  it('按网关给的有效期保存，只属于这台主机', async () => {
    const store = new Store()
    const jar = sessionJar(store, HOST)
    expect(await jar.get()).toBeNull()
    await jar.set('v', 3600)
    expect(store.lastSet).toMatchObject({ url: `https://${HOST}/`, name: SESSION_COOKIE, path: '/', secure: true, httpOnly: true, sameSite: 'strict' })
    expect((store.lastSet as { expirationDate: number }).expirationDate).toBeGreaterThan(Date.now() / 1000 + 3500)
    expect(await jar.get()).toBe('v')
    await jar.clear()
    expect(await jar.get()).toBeNull()
  })

  it('只清除这台主机上旧方式的会话', async () => {
    const store = new Store()
    const c = (name: string, domain: string, secure = true): Store['all'][number] => ({ name, value: 'x', domain, path: '/', secure })
    store.all = [c('dsh-auth-13080', HOST), c('dsh-auth-b', HOST, false), c('dsh-auth-c', 'other.test'), c('theme', HOST)]
    await clearLegacyCookies(store, HOST)
    expect(store.removed).toEqual([`https://${HOST}/ dsh-auth-13080`, `http://${HOST}/ dsh-auth-b`])
    expect(store.all.map((x) => x.name)).toEqual(['dsh-auth-c', 'theme'])
  })
})

describe('说明文字', () => {
  it('问题说明带上秒数与路线，英文不含中文', () => {
    expect(problemText({ kind: 'throttled', retryAfterSeconds: 61 }).detail).toBe('请 61 秒后重试。')
    expect(problemText({ kind: 'throttled' }).detail).toBe('请稍后重试。')
    expect(problemText({ kind: 'impostor', route: 'relay' }).detail).toContain('公网中转路线上的服务器')
    expect(problemText({ kind: 'impostor', route: 'relay' }, 'en').detail).toContain('the relay route')
    for (const kind of ['code-rejected', 'throttled', 'revoked', 'certificate-expired', 'unknown-device', 'key-lost', 'impostor'] as const) {
      const t = problemText({ kind, retryAfterSeconds: 5, route: 'lan' }, 'en')
      expect(t.title + t.detail).not.toMatch(/[一-鿿]/)
    }
    expect(problemText({ kind: 'revoked' }).action).toBe('settings')
    expect(problemText({ kind: 'code-rejected' }).action).toBe('retry')
  })

  it('路线', () => {
    const t = (phase: Parameters<typeof routeText>[0]['phase'], route: Parameters<typeof routeText>[0]['route'] = null): string => routeText({ phase, route })
    expect([t('connected', 'lan'), t('connected', 'relay'), t('connected', 'tailscale'), t('switching'), t('offline'), t('untrusted'), t('idle')]).toEqual([
      '局域网',
      '公网中转',
      'Tailscale',
      '正在切换',
      '连不上家里',
      '已停止：对方不是你家的电脑',
      '未连接'
    ])
  })
})

describe('路线失败的说明', () => {
  const FAILURES = ['timeout', 'refused', 'dns', 'untrusted', 'other', 'unavailable'] as const

  it('逐条路线说明原因，各种原因说法不同', () => {
    expect(routeProblemText({ failures: {} })).toBeNull()
    expect(routeProblemText({ failures: { lan: 'timeout', relay: 'refused', tailscale: 'dns' } })).toBe('局域网：连接超时；公网中转：拒绝连接；Tailscale：找不到地址')
    expect(new Set(FAILURES.map((f) => routeProblemText({ failures: { lan: f } }))).size).toBe(FAILURES.length)
  })

  it('换成英文后不含中文', () => {
    const phases = ['idle', 'switching', 'connected', 'offline', 'untrusted'] as const
    const kinds = ['lan', 'relay', 'tailscale'] as const
    const texts = [
      ...phases.flatMap((phase) => [null, ...kinds].map((route) => routeText({ phase, route }))),
      ...FAILURES.map((f) => routeProblemText({ failures: { lan: f, relay: f, tailscale: f } })!)
    ]
    for (const t of texts) {
      expect(routeTextIn(t, 'zh')).toBe(t)
      expect(routeTextIn(t, 'en')).not.toMatch(/[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/)
    }
    expect(routeTextIn('局域网：连接超时；公网中转：证书不受信任，不是你家的电脑', 'en')).toBe('LAN: timed out; relay: certificate not trusted, not your home computer')
  })
})

describe('测试替身只在未打包时生效（desktop-secrets-need-os-keyring）', () => {
  it('打包后忽略开关', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ov-'))
    const path = join(root, 'o.json')
    try {
      writeFileSync(path, JSON.stringify({ roots: ['x'], dial: { 'a:1': 2 } }))
      expect(testHomeOverrides(true, [`${TEST_HOME_ARG}${path}`])).toBeNull()
      expect(testHomeOverrides(false, [])).toBeNull()
      const o = testHomeOverrides(false, [`${TEST_HOME_ARG}${path}`])!
      expect(o.dial).toEqual({ 'a:1': 2 })
      const sealed = await o.vault!.seal('秘密')
      expect(sealed.toString('utf8')).not.toContain('秘密')
      expect(await o.vault!.open(sealed)).toBe('秘密')
      writeFileSync(path, JSON.stringify({ roots: [], dial: {}, systemVault: true }))
      expect(testHomeOverrides(false, [`${TEST_HOME_ARG}${path}`])!.vault).toBeNull()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
