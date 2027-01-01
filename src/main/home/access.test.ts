import { X509Certificate } from 'node:crypto'
import type { KeyObject } from 'node:crypto'
import { connect as tcp } from 'node:net'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from 'vitest'
import { BindError } from './access'
import type { HomeAccess } from './access'
import { EnrollError } from './enroll'
import { ConfigError } from './service-config'
import {
  CODE,
  Computer,
  FakeHome,
  HOST,
  LAN,
  LINE,
  RELAY,
  REMOTE_CODE,
  SECRET,
  SECRET_TEXT,
  TOKEN,
  deviceCA,
  deviceCertificate,
  FAST,
  homeCA,
  publicCA,
  refusal,
  serverLeaf
} from './testkit'

let home: FakeHome
let pc: Computer
beforeEach(async () => {
  home = await FakeHome.start()
  pc = new Computer(home)
})
afterEach(() => {
  home.close()
  pc.dispose()
})

const READY = { kind: 'ready' }
const problem = (kind: string, more: object = {}): object => ({ kind: 'problem', problem: { kind, ...more } })
const logins = (): number => home.codes.length
const ignore = (): void => {}
const reasonOf = (run: Promise<unknown>): Promise<string> =>
  run.then(
    () => 'ok',
    (e: EnrollError | BindError) => e.reason ?? String(e)
  )
const deferred = (): { promise: Promise<void>; resolve: () => void } => {
  let resolve = ignore
  const promise = new Promise<void>((r) => (resolve = r))
  return { promise, resolve }
}
// 会话失效：家里忘掉全部会话，时间走过一个时间步。
const expire = (): void => {
  home.sessions.clear()
  pc.now += 60_000
}

describe('绑定（bind-by-paste、enrollment-checked）', () => {
  it('粘贴一行文字后直接登录好，重启后仍可用', async () => {
    const access = await pc.access()
    expect([access.config, access.dshURL]).toEqual([null, null])
    let shown = ''
    await access.bind(CODE).run((f) => (shown = f))
    expect(shown).toMatch(/^([0-9A-F]{4} ){3}[0-9A-F]{4}$/)
    expect(access.dshURL).toBe(`https://${HOST}:13080/`)
    expect(access.updatesURL).toBe(`https://${HOST}:18791/dsh-updates/`)
    expect(access.diagnosticsURL).toBe(`https://${HOST}:18791/api/diagnostics/reports`)
    expect(pc.dials[0]).toBe(`${LAN}:13082`)
    expect(home.seen.find((s) => s.line === 'POST /enroll')?.device).toBeNull()
    expect(home.seen.filter((s) => s.line.includes('/__gw/')).every((s) => s.device === '0011223344556601')).toBe(true)
    expect(pc.legacyCleared).toEqual([HOST])
    expect(pc.jar.maxAge).toBe(2592000)
    expect(await access.checkIn()).toEqual(READY)
    const again = await pc.access()
    expect(again.dshURL).toBe(`https://${HOST}:13080/`)
    expect(await again.checkIn()).toEqual(READY)
    expect(logins()).toBe(1)
  })

  it('不能用的文字在联网之前就拒绝', async () => {
    const access = await pc.access()
    expect(() => access.bind('https://example.test/?token=1')).toThrow(ConfigError)
    expect(() => access.bind(LINE)).toThrow(new BindError('no-code'))
    const bare = await pc.access({ roots: [] })
    expect(bare.available).toBe(false)
    expect(() => bare.bind(CODE)).toThrow(new BindError('no-roots'))
    pc.vault.ok = false
    expect(() => access.bind(CODE)).toThrow(new BindError('no-keyring'))
    expect(pc.dials).toEqual([])
    expect(readdirSync(pc.dir)).toEqual([])
  })

  // [req:phone-home-access#bind-by-scan]
  it('远程登记码只连远程登记口，失败按原因说明；保存的一行配置不含注册码与远程登记地址', async () => {
    const fresh = await pc.access()
    pc.reachable = () => false
    expect(await reasonOf(fresh.bind(REMOTE_CODE).run(ignore))).toBe('unreachable')
    expect([pc.dials, readdirSync(pc.dir), fresh.config]).toEqual([[`${HOST}:13083`], [], null])
    pc.reachable = () => true
    await expect(fresh.updateAddresses(`${LINE};enrollhost=${HOST}:13083`)).rejects.toThrow(new ConfigError('BAD_ENROLL_HOST'))
    expect(await reasonOf(fresh.bind(REMOTE_CODE).run(ignore))).toBe('ok')
    expect(fresh.config?.line).toBe(LINE)
    expect(pc.files()).not.toContain('enroll')
  })

  it('拒绝与失败按原因说明，原有绑定、会话与旧 cookie 都不变', async () => {
    const access = await pc.bound()
    const before = pc.files()
    const session = pc.jar.value
    pc.legacyCleared.length = 0
    const again = (text = CODE): Promise<string> => reasonOf(access.bind(text).run(ignore))
    home.enrollReply = () => refusal(403, 'declined')
    expect(await again()).toBe('declined')
    home.enrollReply = () => refusal(403, 'bad_token')
    expect(await again()).toBe('bad-code')
    home.enrollReply = () => refusal(500, 'internal')
    expect(await again()).toBe('bad-reply')
    expect(await again(CODE.replace(`;lan=${LAN}:18791`, ''))).toBe('no-lan-address')
    pc.reachable = () => false
    expect(await again()).toBe('unreachable')
    pc.reachable = () => true
    expect(pc.files()).toBe(before)
    expect([pc.jar.value, pc.legacyCleared]).toEqual([session, []])
    expect(await access.checkIn()).toEqual(READY)
  })

  it('对方不是家里时不提交注册码', async () => {
    const stranger = await FakeHome.start(serverLeaf(publicCA))
    const other = new Computer(stranger)
    onTestFinished(() => other.dispose())
    expect(await reasonOf((await other.access()).bind(CODE).run(ignore))).toBe('not-home')
    expect(stranger.seen).toEqual([])
    stranger.close()
  })

  it.each([
    ['证书对应别的公钥', (ok: Record<string, unknown>) => ({ ...ok, cert_chain: [deviceCertificate(new X509Certificate(deviceCA.cert).publicKey, 'x'), deviceCA.cert] })],
    ['不是随附的 CA 签发', (ok: Record<string, unknown>) => ({ ...ok, cert_chain: [(ok['cert_chain'] as string[])[0], homeCA.cert] })],
    ['只有一张证书', (ok: Record<string, unknown>) => ({ ...ok, cert_chain: [(ok['cert_chain'] as string[])[0]] })],
    ['动态码算法不同', (ok: Record<string, unknown>) => ({ ...ok, totp: { ...(ok['totp'] as object), algorithm: 'SHA256' } })],
    ['动态码位数不同', (ok: Record<string, unknown>) => ({ ...ok, totp: { ...(ok['totp'] as object), digits: 8 } })],
    ['动态码周期不同', (ok: Record<string, unknown>) => ({ ...ok, totp: { ...(ok['totp'] as object), period: 60 } })],
    ['动态码密钥太短', (ok: Record<string, unknown>) => ({ ...ok, totp: { ...(ok['totp'] as object), secret: 'GEZDGNBV' } })],
    ['设备编号不合规', (ok: Record<string, unknown>) => ({ ...ok, device_id: '../x' })]
  ])('答复不合要求就整体不接受：%s', async (_name, change) => {
    const access = await pc.bound()
    const before = pc.files()
    home.enrollReply = (ok) => ({ status: 200, body: JSON.stringify(change(ok)) })
    expect(await reasonOf(access.bind(CODE).run(ignore))).toBe('bad-reply')
    expect(pc.files()).toBe(before)
    expect(await access.checkIn()).toEqual(READY)
  })

  it('取消等待立即结束；与家里的答复同时发生时，先取消就不保存', async () => {
    const access = await pc.bound()
    const before = pc.files()
    const asked = deferred()
    const answer = deferred()
    home.enrollReply = async (ok) => {
      asked.resolve()
      await answer.promise
      return { status: 200, body: JSON.stringify(ok) }
    }
    const waiting = access.bind(CODE)
    const result = reasonOf(waiting.run(ignore))
    await asked.promise
    expect(waiting.abandon()).toBe(true)
    expect(await result).toBe('interrupted')
    answer.resolve()

    // 答复已经收到、正在加密时取消
    home.enrollReply = null
    const sealing = access.bind(CODE)
    const seal = pc.vault.seal.bind(pc.vault)
    pc.vault.seal = async (text) => {
      expect(sealing.abandon()).toBe(true)
      return seal(text)
    }
    expect(await reasonOf(sealing.run(ignore))).toBe('interrupted')
    pc.vault.seal = seal
    expect(pc.files()).toBe(before)
    expect(await access.checkIn()).toEqual(READY)

    // 已经保存后不再受理
    const saved = access.bind(CODE)
    await saved.run(ignore)
    expect(saved.abandon()).toBe(false)
    expect(await access.checkIn()).toEqual(READY)
  })

  it('保存失败时登记与一行配置都不变', async () => {
    const access = await pc.bound()
    const before = pc.files()
    const moved = CODE.replace(RELAY, '203.0.113.99')
    pc.vault.broken = true
    expect(await reasonOf(access.bind(moved).run(ignore))).toBe('save-failed')
    pc.vault.broken = false
    expect(pc.files()).toBe(before)
    expect(await access.checkIn()).toEqual(READY)

    const fresh = new Computer(home)
    onTestFinished(() => fresh.dispose())
    fresh.now = pc.now + 60_000
    mkdirSync(join(fresh.dir, 'device.json', '占位'), { recursive: true })
    const first = await fresh.access()
    expect(await reasonOf(first.bind(CODE).run(ignore))).toBe('save-failed')
    expect(existsSync(join(fresh.dir, 'service-config.json'))).toBe(false)
    expect(first.config).toBeNull()
  })

  it('同一个家的一行地址只更新地址，别的家不接受', async () => {
    const access = await pc.bound()
    const device = readFileSync(join(pc.dir, 'device.json'), 'utf8')
    const moved = LINE.replace(RELAY, '203.0.113.99')
    await access.updateAddresses(moved)
    expect(access.config?.line).toBe(moved)
    expect(readFileSync(join(pc.dir, 'device.json'), 'utf8')).toBe(device)
    expect(await access.checkIn()).toEqual(READY)
    expect(await reasonOf(access.updateAddresses(LINE.replace(HOST, 'other.test')))).toBe('other-home')
    expect(access.config?.line).toBe(moved)
  })
})

describe('保密（secrets-encrypted）', () => {
  it('落盘只有密文，文件只有当前用户能用，会话不另存', async () => {
    const access = await pc.bound()
    const text = pc.files()
    for (const secret of ['PRIVATE KEY', SECRET.toString('base64'), SECRET.toString(), SECRET_TEXT, TOKEN, pc.jar.value!]) expect(text).not.toContain(secret)
    if (process.platform !== 'win32') {
      for (const f of readdirSync(pc.dir)) expect([f, statSync(join(pc.dir, f)).mode & 0o777]).toEqual([f, 0o600])
    }
    expect(JSON.stringify(await access.checkIn())).not.toContain(pc.jar.value!)
  })

  it('系统解不开时说明，不当作没有登记，也不联网登录', async () => {
    await pc.bound()
    pc.vault.broken = true
    const again = await pc.access()
    pc.dials.length = 0
    expect(await again.checkIn()).toEqual(problem('key-lost'))
    expect(pc.dials).toEqual([])
    pc.vault.broken = false
    expect(await (await pc.access()).checkIn()).toEqual(READY)
  })

  it('登记文件与密文对不上时不使用', async () => {
    await pc.bound()
    const path = join(pc.dir, 'device.json')
    const file = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
    writeFileSync(path, JSON.stringify({ ...file, deviceId: 'ffffffffffffffff' }))
    expect(await (await pc.access()).checkIn()).toEqual(problem('key-lost'))
    writeFileSync(path, '{')
    expect(await (await pc.access()).checkIn()).toEqual(problem('unknown-device'))
  })
})

describe('连接前检查（automatic-sign-in）', () => {
  let access: HomeAccess
  beforeEach(async () => {
    access = await pc.bound()
  })

  it('到期自动登录；同时要求连接只登录一次', async () => {
    expire()
    expect(await Promise.all([access.checkIn(), access.checkIn(), access.checkIn()])).toEqual([READY, READY, READY])
    expect(logins()).toBe(2)
  })

  it('同一时间步只提交一次，重启后仍然如此', async () => {
    home.sessions.clear()
    const again = await pc.access()
    expect(await again.checkIn()).toEqual(READY)
    expect(new Set(home.codes).size).toBe(2)
    expect(pc.slept).toEqual([30_000])
  })

  it('没有答复时下一个时间步再试一次', async () => {
    expire()
    home.dropLogins = 1
    expect(await access.checkIn()).toEqual(READY)
    expect(new Set(home.codes).size).toBe(3)
    expire()
    home.dropLogins = 5
    expect(await access.checkIn()).toEqual({ kind: 'unreachable', reason: 'other' })
    expect(logins()).toBe(5)
  })

  it('没有连上时动态码不算用掉', async () => {
    expire()
    pc.onDial = () => {
      if (home.seen.at(-1)?.line === 'GET /__gw/api/status') pc.reachable = () => false
    }
    expect((await access.checkIn()).kind).toBe('unreachable')
    expect(logins()).toBe(1)
    pc.onDial = ignore
    pc.reachable = () => true
    pc.slept.length = 0
    expect(await access.checkIn()).toEqual(READY)
    expect(pc.slept).toEqual([])
  })

  it.each([
    ['码不对', refusal(401, 'invalid_code'), problem('code-rejected')],
    ['尝试过多', refusal(429, 'too_many_attempts', { 'Retry-After': '61' }), problem('throttled', { retryAfterSeconds: 61 })]
  ])('%s：停止自动登录，点重试才再来', async (_name, reply, expected) => {
    expire()
    home.loginReply = reply
    expect(await access.checkIn()).toEqual(expected)
    expect(logins()).toBe(2)
    pc.now += 60_000
    home.loginReply = null
    expect(await access.checkIn()).toEqual(expected)
    expect(logins()).toBe(2)
    access.askAgain()
    expect(await access.checkIn()).toEqual(READY)
  })

  it('发现服务连不上时用旧地址，取得新内容后以它为准', async () => {
    pc.now += 400_000
    home.discoveryReply = () => ({ status: 500 })
    expect(await access.checkIn()).toEqual(READY)
    expect(access.fetched?.stale).toBe(true)
    home.discoveryReply = () => ({ status: 200, body: home.document(13443) })
    expect(await access.checkIn()).toEqual(READY)
    expect([access.dshURL, access.fetched?.stale]).toEqual([`https://${HOST}:13443/`, false])
  })

  it('从没取得过发现内容时，按约定端口访问', async () => {
    home.discoveryReply = () => ({ status: 500 })
    unlinkSync(join(pc.dir, 'discovery-cache.json'))
    const again = await pc.access()
    expect([again.dshURL, again.fetched]).toEqual([`https://${HOST}:13080/`, null])
    expect(await again.checkIn()).toEqual(READY)
  })

  it('经 Tailscale：dsh 只认家里的证书；发现服务只认系统证书且不出示设备证书', async () => {
    const front = await FakeHome.start(serverLeaf(publicCA))
    front.discoveryReply = () => ({ status: 200, body: home.document(13443) })
    let dshPeer = home
    const only = await pc.access({
      dial: (host, port) => {
        if (host !== HOST) throw Object.assign(new Error('x'), { code: 'ECONNREFUSED' })
        return tcp(port === 18791 ? front.port : dshPeer.port, '127.0.0.1')
      }
    })
    pc.now += 400_000
    expect(await only.checkIn()).toEqual(READY)
    expect(only.dshURL).toBe(`https://${HOST}:13443/`)
    expect(front.seen).toMatchObject([{ line: 'GET /api/discovery/v1', device: null }])
    dshPeer = front
    expect(await only.checkIn()).toEqual(problem('impostor', { route: 'tailscale' }))
    expect(front.seen).toHaveLength(1)
    front.close()
  })

  it('发现内容没变时续用缓存', async () => {
    pc.now += 400_000
    home.discoveryReply = () => ({ status: 304 })
    expect(await access.checkIn()).toEqual(READY)
    expect(access.fetched).toEqual({ atMs: pc.now, stale: false })
  })
})

describe('会话（session-follows-gateway）', () => {
  it('只有网关的说法才让会话失效', async () => {
    const access = await pc.bound()
    const session = pc.jar.value
    home.statusReply = () => ({ status: 401, body: 'dsh web authentication required' })
    expect((await access.checkIn()).kind).toBe('unreachable')
    home.statusReply = () => ({ status: 200, body: '<html>' })
    expect((await access.checkIn()).kind).toBe('unreachable')
    home.statusReply = () => refusal(503, 'state_unavailable')
    expect((await access.checkIn()).kind).toBe('unreachable')
    expect(pc.jar.value).toBe(session)
    home.statusReply = null
    expect(await access.checkIn()).toEqual(READY)
    expect(logins()).toBe(1)
  })
})

describe('问题按原因说明（problems-are-named）', () => {
  it.each([
    ['device_revoked', 'revoked'],
    ['device_expired', 'certificate-expired'],
    ['device_unknown', 'unknown-device']
  ])('%s 清除会话并停下', async (code, kind) => {
    const access = await pc.bound()
    home.deviceError = code
    expect(await access.checkIn()).toEqual(problem(kind))
    expect(pc.jar.value).toBeNull()
    expect(logins()).toBe(1)
  })

  it('有人冒充家里时说明在哪条路线，对方收不到内容', async () => {
    const access = await pc.bound()
    const impostor = await FakeHome.start(serverLeaf(publicCA))
    const fooled = await pc.access({
      dial: (host) => {
        if (host === LAN) throw Object.assign(new Error('x'), { code: 'ECONNREFUSED' })
        return tcp(impostor.port, '127.0.0.1')
      }
    })
    expect(await fooled.checkIn()).toEqual(problem('impostor', { route: 'relay' }))
    expect(impostor.seen).toEqual([])
    impostor.close()
    expect(await access.checkIn()).toEqual(READY)
  })

  it('连不上按原因给出', async () => {
    const access = await pc.bound()
    pc.reachable = () => false
    expect(await access.checkIn()).toEqual({ kind: 'unreachable', reason: 'refused' })
  })
})

describe('换证（certificate-refresh）', () => {
  it('到时间换新，之后的连接出示新证书；换新失败继续用旧的', async () => {
    const access = await pc.bound()
    home.renewDue = true
    home.renewReply = () => refusal(500, 'internal')
    expect(await access.checkIn()).toEqual(READY)
    home.renewReply = () => ({ status: 200, body: JSON.stringify({ cert_chain: [deviceCertificate(new X509Certificate(deviceCA.cert).publicKey, 'evil'), deviceCA.cert] }) })
    expect(await access.checkIn()).toEqual(READY)
    expect([home.seen.at(-1)?.device, pc.renewed]).toEqual(['0011223344556601', 0])
    home.renewReply = (key) => ({ status: 200, body: JSON.stringify({ cert_chain: [deviceCertificate(key, '0011223344556601#2'), deviceCA.cert] }) })
    expect(await access.checkIn()).toEqual(READY)
    expect([home.seen.at(-1)?.device, pc.renewed]).toEqual(['0011223344556601#2', 1])
    home.renewDue = false
    const again = await pc.access()
    expect(await again.checkIn()).toEqual(READY)
    expect(home.seen.at(-1)?.device).toBe('0011223344556601#2')
  })

  it('换新时才得知被吊销，当次就说明', async () => {
    const access = await pc.bound()
    home.renewDue = true
    home.renewReply = () => refusal(403, 'device_revoked')
    expect(await access.checkIn()).toEqual(problem('revoked'))
  })

  // 换新成功的同时发生一件事，之后立即用新证书查询时才看得到
  const renewedThen = (then: () => void) => (key: KeyObject) => {
    then()
    return { status: 200, body: JSON.stringify({ cert_chain: [deviceCertificate(key, '0011223344556601#2'), deviceCA.cert] }) }
  }

  it.each([
    ['device_revoked', 'revoked'],
    ['device_expired', 'certificate-expired'],
    ['device_unknown', 'unknown-device']
  ])('换新后立即查询得知 %s，当次就说明', async (code, kind) => {
    const access = await pc.bound()
    home.renewDue = true
    home.renewReply = renewedThen(() => (home.deviceError = code))
    expect(await access.checkIn()).toEqual(problem(kind))
    expect([pc.jar.value, pc.renewed]).toEqual([null, 1])
  })

  it('换新时或换新后会话已失效，当次重新登录', async () => {
    const access = await pc.bound()
    home.renewDue = true
    home.renewReply = renewedThen(expire)
    expect(await access.checkIn()).toEqual(READY)
    expect([logins(), home.sessions.has(pc.jar.value!)]).toEqual([2, true])
    home.renewReply = () => {
      expire()
      return refusal(401, 'login_required')
    }
    expect(await access.checkIn()).toEqual(READY)
    expect([logins(), home.sessions.has(pc.jar.value!)]).toEqual([3, true])
  })

  it('换新后的查询没有连上，不影响使用', async () => {
    const access = await pc.bound()
    home.renewDue = true
    home.renewReply = renewedThen(() => (pc.reachable = () => false))
    expect(await access.checkIn()).toEqual(READY)
    expect([pc.renewed, logins()]).toEqual([1, 1])
  })
})

// [req:home-route-selection#manual-route-choice]（default-auto、fixed-persists）
describe('路线偏好（manual-route-choice）', () => {
  const file = (): string => join(pc.dir, 'route-preference')

  it('route preference defaults to auto and persists across restarts', async () => {
    const unbound = await pc.access()
    expect(unbound.routePreference).toBe('auto')
    expect(() => unbound.setRoutePreference('lan')).toThrow()
    expect(existsSync(file())).toBe(false)

    const access = await pc.bound()
    expect([access.routePreference, existsSync(file())]).toEqual(['auto', false])
    for (const preference of ['lan', 'tailscale', 'auto', 'relay'] as const) {
      access.setRoutePreference(preference)
      expect(readFileSync(file(), 'utf8')).toBe(preference)
      if (process.platform !== 'win32') expect(statSync(file()).mode & 0o777).toBe(0o600)
      expect((await pc.access()).routePreference).toBe(preference)
    }
    // 重启后的第一次连接就只走固定的那条
    const again = await pc.access()
    pc.dials.length = 0
    expect(await again.checkIn()).toEqual(READY)
    expect(new Set(pc.dials.map((d) => d.split(':')[0]))).toEqual(new Set([RELAY]))
    expect(again.route).toMatchObject({ phase: 'connected', route: 'relay', preference: 'relay' })
    // 只更新地址、重新绑定同一个家都沿用偏好
    await again.updateAddresses(LINE)
    pc.dials.length = 0
    await again.checkIn()
    expect(pc.dials.every((d) => d.startsWith(`${RELAY}:`))).toBe(true)

    for (const bad of ['', 'RELAY', 'relay\n', '{"kind":"lan"}', 'wifi']) {
      writeFileSync(file(), bad)
      expect((await pc.access()).routePreference, JSON.stringify(bad)).toBe('auto')
    }
  })

  it('unbinding clears the route preference', async () => {
    const access = await pc.bound()
    access.setRoutePreference('relay')
    await access.unbind()
    expect([access.routePreference, existsSync(file())]).toEqual(['auto', false])
    pc.now += 60_000
    await access.bind(CODE).run(ignore)
    expect(access.routePreference).toBe('auto')
  })

  it('a preference that cannot be saved does not take effect', async () => {
    const access = await pc.bound()
    mkdirSync(file()) // 目录占住文件名，改名写入必然失败
    expect(() => access.setRoutePreference('relay')).toThrow()
    expect([access.routePreference, access.route.preference]).toEqual(['auto', 'auto'])
    expect(await access.checkIn()).toEqual(READY)
    expect(access.route.route).toBe('lan')
  })

  it('the fixed route is reported when it fails, and enrolling is not affected', async () => {
    const access = await pc.bound()
    access.setRoutePreference('tailscale')
    pc.reachable = (host) => host !== HOST
    pc.dials.length = 0
    expect(await access.checkIn()).toEqual({ kind: 'unreachable', reason: 'refused' })
    expect(pc.dials.every((d) => d.startsWith(`${HOST}:`))).toBe(true)
    expect(access.route).toEqual({ phase: 'offline', route: 'tailscale', preference: 'tailscale', failures: { tailscale: 'refused' } })
    // 家里没有这条路线：不拨号，也说得出原因
    await access.updateAddresses(LINE.replace(`;relay=${RELAY}:18791`, ''))
    const doc = JSON.parse(home.document()) as { services: Record<string, { routes: { kind: string }[] }> }
    for (const service of Object.values(doc.services)) service.routes = service.routes.filter((r) => r.kind !== 'relay')
    home.discoveryReply = () => ({ status: 200, body: JSON.stringify(doc) })
    pc.reachable = () => true
    access.setRoutePreference('auto')
    pc.now += 86_400_000
    await access.checkIn()
    access.setRoutePreference('relay')
    pc.dials.length = 0
    expect(await access.checkIn()).toEqual({ kind: 'unreachable', reason: 'other' })
    expect([pc.dials, access.route.failures]).toEqual([[], { relay: 'unavailable' }])
    // 登记口不归选路管，固定路线不影响重新绑定
    pc.dials.length = 0
    pc.now += 60_000
    expect(await reasonOf(access.bind(CODE).run(ignore))).toBe('ok')
    expect(pc.dials[0]).toBe(`${LAN}:13082`)
  })
})

describe('解除绑定（unbind-restores-old-way）', () => {
  it('清除全部内容；连不上家里也能解除', async () => {
    const access = await pc.bound()
    const order: string[] = []
    expect(await access.unbind(async () => void order.push(`detach:${access.config === null}`))).toBe(true)
    expect(order).toEqual(['detach:true'])
    expect(home.sessions.size).toBe(0)
    expect([access.config, access.dshURL, pc.jar.value]).toEqual([null, null, null])
    expect(readdirSync(pc.dir)).toEqual([])
    expect(access.connector.knows(HOST, 13080)).toBe(false)
    await expect(access.connector.open(HOST, 13080)).rejects.toThrow()
    expect((await pc.access()).config).toBeNull()

    pc.now += 60_000
    const offline = await pc.bound()
    pc.reachable = () => false
    expect(await offline.unbind()).toBe(false)
    expect(readdirSync(pc.dir)).toEqual([])
    expect(pc.jar.value).toBeNull()
  })

  it('等正在进行的登录结束后再清除，不留下会话', async () => {
    const access = await pc.bound()
    expire()
    const signIn = access.checkIn()
    const gone = access.unbind()
    expect(await signIn).toEqual(READY)
    await gone
    expect([pc.jar.value, readdirSync(pc.dir), home.sessions.size]).toEqual([null, [], 0])
    expect(await access.checkIn()).toEqual(problem('unknown-device'))
  })

  it('解除之后才收到的登记答复仍按新的绑定处理，不与解除交错', async () => {
    // 并行全量回归（12 worker、load1≈4）下 TLS 握手可能慢于 FAST.deadlineMs=1200 → checkIn() 得 unreachable/timeout 误红；该用例只验解除与登记答复的交错，选路 deadline 显式放宽（fix-timing-tests-under-load）
    const access = await pc.access({ timings: { ...FAST, deadlineMs: 5_000 } })
    await access.bind(CODE).run(ignore)
    pc.now += 60_000
    const binding = access.bind(CODE)
    const run = binding.run(ignore)
    await access.unbind()
    await run
    expect(access.config?.host).toBe(HOST)
    expect(await access.checkIn()).toEqual(READY)
  })
})
