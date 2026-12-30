// 远程登记协议（desktop-home-access/enrollment-checked），规则与网关、Android 一致。
import { createHash, createPublicKey, verify } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { connect } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { EnrollError, confirmMessage, fingerprintOf, pairCommit, startEnrollment } from './enroll'
import type { Enrollment } from './enroll'
import { bindMessage } from './messages'
import type { Dial } from './routes'
import { parseServiceConfig } from './service-config'
import { CODE, FakeHome, HOST, LABEL, LAN, REFUSED, REMOTE_CODE, TOKEN, homeCA, publicCA, refusal, serverLeaf } from './testkit'
import type { Pairing } from './types'

const vectors = <T>(name: string): T => JSON.parse(readFileSync(new URL(`../../../testdata/${name}`, import.meta.url), 'utf8')) as T

let home: FakeHome
let dials: string[]
let slept: number[]
let shown: { fingerprint: string | null; pairing: Pairing | null }
beforeEach(async () => {
  home = await FakeHome.start()
  dials = []
  slept = []
  shown = { fingerprint: null, pairing: null }
})
afterEach(() => home.close())

function start(text = REMOTE_CODE, dial: Dial = () => connect(home.port, '127.0.0.1')): Enrollment {
  const { config, enrollToken, enrollHost } = parseServiceConfig(text)
  return startEnrollment(
    config,
    enrollToken!,
    { roots: [homeCA.cert], device: () => null },
    (host, port) => {
      dials.push(`${host}:${port}`)
      return dial(host, port)
    },
    (fingerprint) => (shown.fingerprint = fingerprint),
    enrollHost && {
      enrollHost,
      onPairing: (pairing) => (shown.pairing = pairing),
      sleep: async (ms) => void slept.push(ms)
    }
  )
}
const reasonOf = (run: Promise<unknown>): Promise<string> =>
  run.then(
    () => 'ok',
    (e: unknown) => (e instanceof EnrollError ? e.reason : String(e))
  )
const sent = (path: string): Record<string, string>[] => home.seen.filter((s) => s.line === `POST ${path}`).map((s) => JSON.parse(s.body) as Record<string, string>)

describe('远程登记协议（enrollment-checked）', () => {
  // [req:desktop-home-access#enrollment-checked]
  it('remote enrollment uses preflight, pair code, pending and ack', async () => {
    const enrollment = start()
    const device = await enrollment.result
    expect(shown.pairing).toEqual({ code: expect.stringMatching(/^\d{6}$/) as string, host: HOST, label: LABEL })
    await enrollment.activation!.confirm()
    await enrollment.activation!.receipt()

    expect(home.lines()).toEqual(['POST /enroll/preflight', 'POST /enroll', 'POST /enroll/ack', 'POST /enroll/receipt'])
    expect(new Set(dials)).toEqual(new Set([`${HOST}:13083`]))
    const [preflight, request, ack, receipt] = home.seen.map((s) => JSON.parse(s.body) as Record<string, string>)
    const spki = Buffer.from(request!['spki']!, 'base64')
    expect(shown.fingerprint).toBe(fingerprintOf(spki))
    expect(Object.keys(preflight!).sort()).toEqual(['confirm', 'proof', 'spki', 'token'])
    expect([preflight!['confirm'], request!['confirm']]).toEqual(['ack-v1', 'ack-v1'])
    expect(request!['pair']).toBe(pairCommit(TOKEN, shown.pairing!.code))
    // 明文配对码不发给家里
    for (const s of home.seen) expect(Object.values(JSON.parse(s.body) as object)).not.toContain(shown.pairing!.code)
    const key = createPublicKey({ key: spki, type: 'spki', format: 'der' })
    for (const [body, domain] of [
      [ack!, 'dsh-enroll-ack-v1'],
      [receipt!, 'dsh-enroll-receipt-v1']
    ] as const) {
      expect({ token: body['token'], spki: body['spki'], device_id: body['device_id'] }).toEqual({ token: TOKEN, spki: request!['spki'], device_id: device.deviceId })
      expect(verify('sha256', confirmMessage(domain, TOKEN, device.deviceId, spki), key, Buffer.from(body['proof']!, 'base64')), domain).toBe(true)
    }
  })

  it('本机登记码不声明两段确认，不生成配对码，也没有回执与签收', async () => {
    const enrollment = start(CODE)
    await enrollment.result
    expect(enrollment.activation).toBeNull()
    expect([dials, home.lines(), shown.pairing]).toEqual([[`${LAN}:13082`], ['POST /enroll'], null])
    expect(Object.keys(sent('/enroll')[0]!).sort()).toEqual(['proof', 'spki', 'token'])
  })

  it('remote ack failure maps to not-confirmed', async () => {
    const confirm = async (reply: FakeHome['ackReply']): Promise<string> => {
      home.ackReply = reply
      const enrollment = start()
      await enrollment.result
      home.seen.length = 0
      return reasonOf(enrollment.activation!.confirm())
    }
    const json = (body: object) => () => ({ status: 200, body: JSON.stringify(body) })
    const id = '0123456789abcdef'
    // 家里明确答复了就不再试
    for (const reply of [
      () => refusal(410, 'closed'),
      () => refusal(403, 'bad_proof'),
      () => refusal(500, 'internal'),
      json({ ok: true }),
      json({ ok: true, activated: 'true' }),
      json({ ok: true, activated: true }),
      json({ ok: true, activated: true, device_id: id }),
      (ok: object) => json({ ...ok, activated: false })()
    ]) {
      expect(await confirm(reply)).toBe('not-confirmed')
      expect([home.seen.length, slept]).toEqual([1, []])
    }
    // 连接断开时再试两次
    expect(await confirm(() => null)).toBe('not-confirmed')
    expect([home.seen.length, slept]).toEqual([3, [500, 1000]])
    expect(bindMessage('not-confirmed')).toContain('没有确认成功')
  })

  it('回执的答复丢在路上时重试成功；签收失败从不抛错', async () => {
    let lost = 1
    home.ackReply = (ok) => (lost-- > 0 ? null : ((home.pending = null), { status: 200, body: JSON.stringify(ok) }))
    const enrollment = start()
    await enrollment.result
    await enrollment.activation!.confirm()
    expect([sent('/enroll/ack').length, slept]).toEqual([2, [500]])
    home.receiptReply = () => null
    await enrollment.activation!.receipt()
    expect(sent('/enroll/receipt')).toHaveLength(3)
    home.receiptReply = () => refusal(410, 'closed')
    await enrollment.activation!.receipt()
    expect(sent('/enroll/receipt')).toHaveLength(4)
  })

  it('remote response without pending is rejected', async () => {
    for (const pending of [undefined, false, 'true', 1]) {
      home.enrollReply = (ok) => ({ status: 200, body: JSON.stringify({ ...ok, pending }) })
      expect(await reasonOf(start().result), String(pending)).toBe('bad-reply')
    }
    expect(sent('/enroll/ack')).toEqual([])
  })

  it('家里拒绝时按错误码说明', async () => {
    const refused = async (status: number, code: string): Promise<string> => {
      home.enrollReply = () => refusal(status, code)
      return reasonOf(start().result)
    }
    expect(await refused(403, 'pair_failed')).toBe('pair-rejected')
    expect(await refused(403, 'declined')).toBe('declined')
    expect(await refused(409, 'token_used')).toBe('bad-code')
    expect(await refused(410, 'closed')).toBe('not-confirmed')
    expect(await refused(500, 'internal')).toBe('bad-reply')
  })

  it('预检没有通过就不生成配对码，也不提交登记', async () => {
    for (const [reply, reason] of [
      [() => refusal(403, 'bad_token'), 'bad-code'],
      [() => refusal(409, 'token_used'), 'bad-code'],
      [() => refusal(426, 'client_update_required'), 'bad-reply'],
      [() => refusal(404, 'not_found'), 'bad-reply'],
      [() => null, 'interrupted'],
      ...[undefined, '', ' ', 'a\nb', '字'.repeat(41)].map((label) => [() => ({ status: 200, body: JSON.stringify({ ok: true, label }) }), 'bad-reply'] as const)
    ] as const) {
      home.preflightReply = reply
      expect(await reasonOf(start().result)).toBe(reason)
    }
    expect([sent('/enroll'), shown]).toEqual([[], { fingerprint: null, pairing: null }])
  })

  it('连不上时说明要检查系统 Tailscale；对方不是家里时不提交任何内容', async () => {
    expect(await reasonOf(start(REMOTE_CODE, REFUSED).result)).toBe('unreachable')
    expect(bindMessage('unreachable', true)).toContain('系统 Tailscale 已连接')
    expect(bindMessage('unreachable')).not.toContain('Tailscale')
    expect(bindMessage('declined', true)).toBe(bindMessage('declined'))
    const stranger = await FakeHome.start(serverLeaf(publicCA))
    expect(await reasonOf(start(REMOTE_CODE, () => connect(stranger.port, '127.0.0.1')).result)).toBe('not-home')
    expect(stranger.seen).toEqual([])
    stranger.close()
  })

  it('等待时取消立即结束', async () => {
    let asked = (): void => {}
    const waiting = new Promise<void>((resolve) => (asked = resolve))
    home.enrollReply = () => {
      asked()
      return new Promise(() => {})
    }
    const enrollment = start()
    await waiting
    enrollment.cancel()
    expect(await reasonOf(enrollment.result)).toBe('interrupted')
  })
})

describe('与网关、Android 一致的固定向量', () => {
  it('remote enroll signature vector matches mobile', () => {
    const v = vectors<{ enroll_proof: { token: string; spki_base64: string } }>('device-auth-vectors.json').enroll_proof
    const digest = (domain: string): string =>
      createHash('sha256').update(confirmMessage(domain, v.token, '0123456789abcdef', Buffer.from(v.spki_base64, 'base64'))).digest('hex')
    expect(digest('dsh-enroll-ack-v1')).toBe('1d73cc26eb0786f5db49bf33b42185df1ff086bf280a5cd9c0a675fcea7c404f')
    expect(digest('dsh-enroll-receipt-v1')).toBe('df7a40d39f2584a92f35b397b6608dd2ba9915670dcc222c5640bbf3e3e6f974')
  })

  const { cases } = vectors<{ cases: { name: string; token: string; code: string; commit: string }[] }>('enroll-pair-vectors.json')
  it.each(cases)('配对码承诺：$name', (c) => expect(pairCommit(c.token, c.code)).toBe(c.commit))
})
