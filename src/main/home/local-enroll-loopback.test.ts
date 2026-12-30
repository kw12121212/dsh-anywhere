// 与家里电脑在同一台 Windows 主机上时的本机登记（desktop-home-access/bind-by-paste 的 local-loopback-fallback）：
// 局域网地址连不上才改连 127.0.0.1，核对的内容一样不少。
import { generateKeyPairSync } from 'node:crypto'
import { connect } from 'node:net'
import type { Socket } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EnrollError, startEnrollment } from './enroll'
import type { Enrollment } from './enroll'
import type { DeviceCredential, Dial } from './routes'
import { parseServiceConfig } from './service-config'
import { CODE, FakeHome, HOST, LAN, REFUSED, REMOTE_CODE, SILENT, deviceCA, deviceCertificate, homeCA, publicCA, refusal, serverLeaf } from './testkit'

const VIA_LAN = `${LAN}:13082`
const VIA_LOOPBACK = '127.0.0.1:13082'

let home: FakeHome
let dials: string[]
beforeEach(async () => {
  home = await FakeHome.start()
  dials = []
})
afterEach(() => {
  vi.useRealTimers()
  home.close()
})

const to = (h: FakeHome): Socket => connect(h.port, '127.0.0.1')

// 已有登记的设备证书：登记时不应出示。
function credential(): DeviceCredential {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  return { key: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string, chain: `${deviceCertificate(publicKey, 'existing-device')}\n${deviceCA.cert}` }
}

function start(dial: Dial, { text = CODE, lanHost = LAN } = {}): Enrollment {
  const { config, enrollToken, enrollHost } = parseServiceConfig(text)
  return startEnrollment(
    { ...config, lan: { host: lanHost, port: config.lan!.port } },
    enrollToken!,
    { roots: [homeCA.cert], systemRoots: [publicCA.cert], device: credential },
    (host, port) => {
      dials.push(`${host}:${port}`)
      return dial(host, port)
    },
    () => {},
    enrollHost && { enrollHost, onPairing: () => {}, sleep: async () => {} }
  )
}
const reasonOf = (run: Promise<unknown>): Promise<string> =>
  run.then(
    () => 'ok',
    (e: unknown) => (e instanceof EnrollError ? e.reason : String(e))
  )
// 局域网地址按 lan 处理，回环地址到 loopback。
const split =
  (lan: () => Socket, loopback: () => Socket = () => to(home)): Dial =>
  (host) =>
    host === '127.0.0.1' ? loopback() : lan()

describe('本机登记改连回环地址（bind-by-paste）', () => {
  // [req:desktop-home-access#bind-by-paste]
  it('local enrollment falls back to loopback when LAN unreachable', async () => {
    expect((await start(split(REFUSED)).result).host).toBe(HOST)
    expect(dials).toEqual([VIA_LAN, VIA_LOOPBACK])
    expect(home.lines()).toEqual(['POST /enroll'])

    // 同一台 Windows 主机上的实际表现是没有任何回应
    dials = []
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const silent = start(split(SILENT))
    await vi.advanceTimersByTimeAsync(5_000)
    vi.useRealTimers()
    expect(await reasonOf(silent.result)).toBe('ok')
    expect(dials).toEqual([VIA_LAN, VIA_LOOPBACK])
  })

  it('两个地址都连不上时按连不上说明，各只试一次', async () => {
    expect(await reasonOf(start(REFUSED).result)).toBe('unreachable')
    expect(dials).toEqual([VIA_LAN, VIA_LOOPBACK])
  })

  it('局域网能连上时不碰回环地址', async () => {
    expect(await reasonOf(start(() => to(home)).result)).toBe('ok')
    expect(dials).toEqual([VIA_LAN])
  })

  it('local enrollment does not fall back on untrusted certificate', async () => {
    for (const leaf of [serverLeaf(publicCA), serverLeaf(homeCA, 'other.test')]) {
      const stranger = await FakeHome.start(leaf)
      dials = []
      expect(await reasonOf(start(split(() => to(stranger))).result)).toBe('not-home')
      expect([dials, stranger.seen, home.seen]).toEqual([[VIA_LAN], [], []])
      stranger.close()
    }
  })

  it('local enrollment does not fall back after TLS verified', async () => {
    // 核对通过、内容已发出之后连接断开
    let raw: Socket | null = null
    home.enrollReply = () => {
      raw!.destroy()
      return new Promise(() => {})
    }
    expect(await reasonOf(start(split(() => (raw = to(home)))).result)).toBe('interrupted')
    expect([dials, home.lines()]).toEqual([[VIA_LAN], ['POST /enroll']])

    // 家里答复 403 not_lan：对外的说明同样是连不上，但不是连接失败
    dials = []
    home.enrollReply = () => refusal(403, 'not_lan')
    expect(await reasonOf(start(split(() => to(home))).result)).toBe('unreachable')
    expect([dials, home.lines()]).toEqual([[VIA_LAN], ['POST /enroll', 'POST /enroll']])
  })

  it('remote enrollment never falls back to loopback', async () => {
    expect(await reasonOf(start(split(REFUSED), { text: REMOTE_CODE }).result)).toBe('unreachable')
    expect([dials, home.seen]).toEqual([[`${HOST}:13083`], []])

    // 按 y 之后的回执连不上时会重试，同样只连远程登记口
    dials = []
    let up = true
    const enrollment = start(split(() => (up ? to(home) : REFUSED())), { text: REMOTE_CODE })
    await enrollment.result
    up = false
    expect(await reasonOf(enrollment.activation!.confirm())).toBe('not-confirmed')
    expect(new Set(dials)).toEqual(new Set([`${HOST}:13083`]))
  })

  it('loopback fallback still verifies home roots and hostname', async () => {
    // 回环上不是家里：系统信任的证书、家里签给别的主机名的证书都不接受，什么都不提交
    for (const leaf of [serverLeaf(publicCA), serverLeaf(homeCA, 'other.test'), serverLeaf(homeCA, 'localhost')]) {
      const stranger = await FakeHome.start(leaf)
      dials = []
      expect(await reasonOf(start(split(REFUSED, () => to(stranger))).result)).toBe('not-home')
      expect([dials, stranger.seen]).toEqual([[VIA_LAN, VIA_LOOPBACK], []])
      stranger.close()
    }
    // 是家里时照常提交，不出示已有的设备证书，也不带会话
    await start(split(REFUSED)).result
    expect(home.seen.map((s) => [s.line, s.port, s.device, s.cookie])).toEqual([['POST /enroll', 13082, null, null]])
  })

  it('局域网地址就是 127.0.0.1 时不再试一次', async () => {
    expect(await reasonOf(start(REFUSED, { lanHost: '127.0.0.1' }).result)).toBe('unreachable')
    expect(dials).toEqual([VIA_LOOPBACK])
  })

  it('连接途中取消时不改连回环', async () => {
    const enrollment = start(split(SILENT))
    await vi.waitFor(() => expect(dials).toEqual([VIA_LAN]))
    enrollment.cancel()
    expect(await reasonOf(enrollment.result)).toBe('interrupted')
    expect([dials, home.seen]).toEqual([[VIA_LAN], []])
  })
})
