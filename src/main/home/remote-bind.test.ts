// 远程登记的保存与回滚（desktop-home-access/bind-by-paste、enrollment-checked）：家里激活之前一切照旧。
import { mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from 'vitest'
import type { BindError, HomeAccess } from './access'
import type { EnrollError } from './enroll'
import { sendOver } from './http'
import type { Registration } from './identity'
import { DeviceIdentity } from './identity'
import { CODE, Computer, FakeHome, HOST, LINE, RELAY, REMOTE_CODE, SECRET, SECRET_TEXT, TOKEN, refusal } from './testkit'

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

const OLD = '0011223344556601'
const NEW = '0011223344556602'
const READY = { kind: 'ready' }
const ignore = (): void => {}
const reasonOf = (run: Promise<unknown>): Promise<string> =>
  run.then(
    () => 'ok',
    (e: EnrollError | BindError) => e.reason ?? String(e)
  )
const saved = (): string => (JSON.parse(readFileSync(join(pc.dir, 'device.json'), 'utf8')) as { deviceId: string }).deviceId
// 与家里新建一条连接，返回家里看到的设备编号。
async function deviceSeen(access: HomeAccess): Promise<string | null> {
  const socket = await access.connector.open(HOST, 13080)
  await sendOver(socket, { method: 'GET', host: HOST, port: 13080, path: '/probe' })
  return home.seen.findLast((s) => s.line === 'GET /probe')!.device
}
// 记下交给 HomeAccess 保存的登记，检查密钥是否擦除。
function watchSecret(access: HomeAccess): { secret: Buffer | null } {
  const identity = (access as unknown as { identity: DeviceIdentity }).identity
  const stage = identity.stage.bind(identity)
  const seen: { secret: Buffer | null } = { secret: null }
  identity.stage = (next: Registration, beforeWrite: () => void) => {
    seen.secret = next.secret
    return stage(next, beforeWrite)
  }
  return seen
}

describe('远程登记的保存与回滚（bind-by-paste、enrollment-checked）', () => {
  // [req:desktop-home-access#bind-by-paste] [req:desktop-home-access#enrollment-checked]
  it('remote binding succeeds only after ack', async () => {
    const access = await pc.access()
    let atAck: unknown[] = []
    home.ackReply = (ok) => {
      atAck = [access.config, access.dshURL, home.codes.length, saved()]
      home.pending = null
      return { status: 200, body: JSON.stringify(ok) }
    }
    const binding = access.bind(REMOTE_CODE)
    expect(binding.remote).toBe(true)
    await binding.run(ignore)
    expect(atAck).toEqual([null, null, 0, OLD])
    expect(home.lines().slice(0, 4)).toEqual(['POST /enroll/preflight', 'POST /enroll', 'POST /enroll/ack', 'POST /enroll/receipt'])
    expect(pc.dials.slice(0, 4)).toEqual(Array(4).fill(`${HOST}:13083`))
    expect([access.config?.line, binding.abandon()]).toEqual([LINE, false])
    expect(await access.checkIn()).toEqual(READY)
    expect(await (await pc.access()).checkIn()).toEqual(READY)

    // 没有激活就不算成功
    const other = new Computer(home)
    onTestFinished(() => other.dispose())
    const fresh = await other.access()
    home.ackReply = (ok) => ({ status: 200, body: JSON.stringify({ ...ok, activated: false }) })
    expect(await reasonOf(fresh.bind(REMOTE_CODE).run(ignore))).toBe('not-confirmed')
    expect(fresh.config).toBeNull()
  })

  it.each([
    ['窗口已关闭', () => refusal(410, 'closed')],
    ['回执被拒', () => refusal(403, 'bad_proof')],
    ['设备编号不符', () => ({ status: 200, body: JSON.stringify({ ok: true, activated: true, device_id: 'ffffffffffffffff' }) })],
    ['没有收到答复', () => null]
  ])('remote ack failure restores previous binding：%s', async (_name, reply) => {
    const access = await pc.bound()
    const before = pc.files()
    const session = pc.jar.value
    pc.legacyCleared.length = 0
    const secret = watchSecret(access)
    let during: unknown[] = []
    home.ackReply = () => {
      during = [saved(), binding.abandon()]
      return reply()
    }
    const moved = REMOTE_CODE.replace(RELAY, '203.0.113.99')
    const binding = access.bind(moved)
    expect(await reasonOf(binding.run(ignore))).toBe('not-confirmed')
    expect(during).toEqual([NEW, false])
    expect(pc.files()).toBe(before)
    expect(secret.secret).toEqual(Buffer.alloc(20))
    expect([access.config?.line, pc.jar.value, pc.legacyCleared]).toEqual([LINE, session, []])
    expect(home.lines()).not.toContain('POST /enroll/receipt')
    expect([await access.checkIn(), await deviceSeen(access)]).toEqual([READY, OLD])
    expect(home.codes).toHaveLength(1)
    // 重启后仍是原有绑定；保存已经结束，可以再次绑定
    expect(await (await pc.access()).checkIn()).toEqual(READY)
    expect(binding.abandon()).toBe(true)
    home.ackReply = null
    pc.now += 60_000
    expect(await reasonOf(access.bind(moved).run(ignore))).toBe('ok')
    expect(access.config?.relay?.host).toBe('203.0.113.99')
  })

  it('remote binding without previous clears new identity on failure', async () => {
    const access = await pc.access()
    const secret = watchSecret(access)
    home.ackReply = () => {
      expect(readdirSync(pc.dir)).toEqual(['device.json', 'service-config.json'])
      return refusal(410, 'closed')
    }
    expect(await reasonOf(access.bind(REMOTE_CODE).run(ignore))).toBe('not-confirmed')
    expect([readdirSync(pc.dir), access.config, access.dshURL, pc.jar.value]).toEqual([[], null, null, null])
    expect(secret.secret).toEqual(Buffer.alloc(20))
    expect((await pc.access()).config).toBeNull()
  })

  it('remote ack is not visible to credential before commit', async () => {
    const access = await pc.bound()
    let during: unknown[] = []
    home.ackReply = async (ok) => {
      during = [saved(), await deviceSeen(access)]
      home.pending = null
      return { status: 200, body: JSON.stringify(ok) }
    }
    pc.now += 60_000
    await access.bind(REMOTE_CODE).run(ignore)
    expect(during).toEqual([NEW, OLD])
    expect(await deviceSeen(access)).toBe(NEW)
  })

  it('remote receipt is sent before discover and login', async () => {
    const bound: string[][] = []
    const access = await pc.access({ onBound: async () => void bound.push(home.lines()) })
    await access.bind(REMOTE_CODE).run(ignore)
    const lines = home.lines()
    const at = lines.indexOf('POST /enroll/receipt')
    expect(at).toBe(lines.indexOf('POST /enroll/ack') + 1)
    expect(bound).toEqual([lines.slice(0, at + 1)])
    expect(lines.indexOf('GET /api/discovery/v1')).toBeGreaterThan(at)
    expect(lines.indexOf('POST /__gw/api/login')).toBeGreaterThan(at)
  })

  it('签收没有送到不撤回已激活的绑定', async () => {
    home.receiptReply = () => null
    const access = await pc.access()
    expect(await reasonOf(access.bind(REMOTE_CODE).run(ignore))).toBe('ok')
    expect(home.lines().filter((l) => l === 'POST /enroll/receipt')).toHaveLength(3)
    expect([access.config?.line, await access.checkIn()]).toEqual([LINE, READY])
  })

  it('旧网关没有标明待确认、配对码被拒或家里没有同意时，不保存，原有绑定不变', async () => {
    const access = await pc.bound()
    const before = pc.files()
    for (const [reply, reason] of [
      [(ok: object) => ({ status: 200, body: JSON.stringify({ ...ok, pending: undefined }) }), 'bad-reply'],
      [() => refusal(403, 'pair_failed'), 'pair-rejected'],
      [() => refusal(403, 'declined'), 'declined']
    ] as const) {
      home.enrollReply = reply
      expect(await reasonOf(access.bind(REMOTE_CODE).run(ignore))).toBe(reason)
      expect(pc.files()).toBe(before)
    }
    expect(home.lines()).not.toContain('POST /enroll/ack')
    expect(await access.checkIn()).toEqual(READY)
  })

  it('家里作答后、写入前取消：不保存，不发回执，密钥已擦除', async () => {
    const access = await pc.bound()
    const before = pc.files()
    const secret = watchSecret(access)
    const binding = access.bind(REMOTE_CODE)
    const seal = pc.vault.seal.bind(pc.vault)
    pc.vault.seal = async (text) => {
      expect(binding.abandon()).toBe(true)
      return seal(text)
    }
    const pairings: unknown[] = []
    expect(await reasonOf(binding.run(ignore, (p) => pairings.push(p?.code.length ?? null)))).toBe('interrupted')
    pc.vault.seal = seal
    expect([pc.files(), pairings, secret.secret]).toEqual([before, [6, null], Buffer.alloc(20)])
    expect(home.lines()).not.toContain('POST /enroll/ack')
    expect(await access.checkIn()).toEqual(READY)
  })

  it('保存失败时不发回执，两个文件都不变', async () => {
    const access = await pc.bound()
    const before = pc.files()
    pc.vault.broken = true
    expect(await reasonOf(access.bind(REMOTE_CODE).run(ignore))).toBe('save-failed')
    pc.vault.broken = false
    expect(pc.files()).toBe(before)

    // 登记已写入、一行配置写不进去
    const device = readFileSync(join(pc.dir, 'device.json'), 'utf8')
    const path = join(pc.dir, 'service-config.json')
    unlinkSync(path)
    mkdirSync(join(path, '占位'), { recursive: true })
    expect(await reasonOf(access.bind(REMOTE_CODE).run(ignore))).toBe('save-failed')
    expect(readFileSync(join(pc.dir, 'device.json'), 'utf8')).toBe(device)
    expect(home.lines()).not.toContain('POST /enroll/ack')
    expect(await access.checkIn()).toEqual(READY)
  })

  it('配对码、注册码与动态码密钥都不落盘', async () => {
    const access = await pc.access()
    let code = ''
    let files = ''
    home.ackReply = (ok) => {
      files = pc.files()
      home.pending = null
      return { status: 200, body: JSON.stringify(ok) }
    }
    await access.bind(REMOTE_CODE).run(ignore, (p) => (code = p?.code ?? code))
    expect(code).toMatch(/^\d{6}$/)
    for (const text of [files, pc.files()]) for (const secret of [`"${code}"`, TOKEN, SECRET_TEXT, SECRET.toString('base64'), 'PRIVATE KEY', 'enrollhost', 'pairing']) expect(text).not.toContain(secret)
  })

  it('本机登记码不走两段确认', async () => {
    const access = await pc.access()
    const pairings: unknown[] = []
    const binding = access.bind(CODE)
    await binding.run(ignore, (p) => pairings.push(p))
    expect([binding.remote, pairings, home.lines().filter((l) => l.includes('/enroll'))]).toEqual([false, [], ['POST /enroll']])
  })
})

describe('登记文件的 stage、commit 与 rollback', () => {
  it('commit 之前使用的是原有登记，rollback 恢复原文；原来解不开的登记也原样恢复', async () => {
    await pc.bound()
    const first = readFileSync(join(pc.dir, 'device.json'), 'utf8')
    const identity = new DeviceIdentity(pc.dir, pc.vault)
    await identity.load()
    const old = identity.registered(HOST)!
    const credential = identity.credential()
    const next: Registration = { ...old, deviceId: NEW, secret: Buffer.from(old.secret) }
    const staged = await identity.stage(next, ignore)
    expect([saved(), identity.registered(HOST), identity.credential()]).toEqual([NEW, old, credential])
    identity.rollback(staged)
    expect([readFileSync(join(pc.dir, 'device.json'), 'utf8'), identity.registered(HOST)]).toEqual([first, old])
    identity.commit(await identity.stage(next, ignore))
    expect([saved(), identity.registered(HOST)?.deviceId]).toEqual([NEW, NEW])

    writeFileSync(join(pc.dir, 'device.json'), first)
    pc.vault.broken = true
    const locked = new DeviceIdentity(pc.dir, pc.vault)
    await locked.load()
    pc.vault.broken = false
    locked.rollback(await locked.stage(next, ignore))
    expect([readFileSync(join(pc.dir, 'device.json'), 'utf8'), locked.isLocked(HOST), locked.credential()]).toEqual([first, true, null])
  })
})
