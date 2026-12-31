// 登记这台电脑（desktop-home-access/enrollment-checked），协议见 tools/dsh-authgw/enroll.go。
// 默认在家里局域网，家里同意就算完成。登记码带远程登记地址时只连那个地址，并且多几步：先预检，家里认可之后才生成配对码
// 给用户看，请求里只带它的承诺；家里同意后设备还没有生效，本机保存好再发回执请家里激活，最后签收。
import { createHash, generateKeyPairSync, randomInt, sign } from 'node:crypto'
import type { KeyObject } from 'node:crypto'
import type { TLSSocket } from 'node:tls'
import { jsonOf, sendOver } from './http'
import { acceptChain } from './identity'
import type { Registration } from './identity'
import { classifyRouteError, secureToHome } from './routes'
import type { Dial, HomeTrust } from './routes'
import type { HostPort, ServiceConfig } from './service-config'
import { decodeTotpSecret } from './totp'
import type { EnrollReason, Pairing } from './types'

// EnrollError 的信息里不含注册码，也不含家里返回的原文。
export class EnrollError extends Error {
  constructor(readonly reason: EnrollReason) {
    super(`登记没有完成：${reason}`)
  }
}

const PORT = 13082
// 家里电脑的网关若在同一台 Windows 主机的 WSL 里，局域网地址从 Windows 这边连不上，只有两边共用的回环地址能到；
// 登记命令在本机登记窗口期间会在这里转发（tools/dsh-authgw/loopback_relay.go）。
const LOOPBACK_HOST = '127.0.0.1'
const CONNECT_TIMEOUT_MS = 5_000
// 家里电脑的登记窗口是 5 分钟，略多等一会儿让它先给出答复。
const WAIT_MS = 330_000

// 预检不等人，家里立即作答。
const PREFLIGHT_MS = 15_000
// 回执与签收也不等人。三次回执要在家里按 y 之后的 2 分钟之内试完。
const ACK_MS = 20_000
const RECEIPT_MS = 10_000
const CONFIRM_ATTEMPTS = 3
const RETRY_MS = 500
// 声明支持两段确认；家里据此拒绝旧版。
const CONFIRM_CAPABILITY = 'ack-v1'
const ACK_DOMAIN = 'dsh-enroll-ack-v1'
const RECEIPT_DOMAIN = 'dsh-enroll-receipt-v1'

const REFUSALS: Record<string, EnrollReason> = {
  not_lan: 'unreachable',
  bad_token: 'bad-code',
  token_used: 'bad-code',
  declined: 'declined',
  pair_failed: 'pair-rejected',
  closed: 'not-confirmed'
}

// proofMessage 是证明持有私钥时签名的内容：绑定用途、注册码与公钥。
export const proofMessage = (token: string, spki: Buffer): Buffer => Buffer.concat([Buffer.from(`dsh-enroll-v1\0${token}\0`), spki])

// confirmMessage 是回执与签收的签名内容：绑定用途、注册码、设备编号与公钥，与网关、Android 一致。
export const confirmMessage = (domain: string, token: string, deviceId: string, spki: Buffer): Buffer =>
  Buffer.concat([Buffer.from(`${domain}\0${token}\0${deviceId}\0`), spki])

// pairCommit 是配对码的承诺，绑定这次的注册码；与网关、Android 共用 testdata/enroll-pair-vectors.json 核对。
export const pairCommit = (token: string, code: string): string => createHash('sha256').update(`dsh-enroll-pair-v1\0${token}\0${code}`).digest('hex')

// newPairCode 是 6 位数字，含前导零。
const newPairCode = (): string => String(randomInt(1_000_000)).padStart(6, '0')

// readable：家里给的终端标签要显示给用户，规则与家里的 checkLabel 一致。
// eslint-disable-next-line no-control-regex
const readable = (label: unknown): label is string => typeof label === 'string' && label.trim() !== '' && [...label].length <= 40 && !/[\u0000-\u001f\u007f]/.test(label)

// fingerprintOf 供人核对的公钥指纹：SHA-256 前 8 字节，与家里电脑显示的写法一致。
export const fingerprintOf = (spki: Buffer): string =>
  createHash('sha256').update(spki).digest('hex').slice(0, 16).toUpperCase().match(/.{4}/g)!.join(' ')

// Activation 是远程登记在本机保存之后的两步。
export interface Activation {
  // confirm 告诉家里登记已保存；返回即家里已激活这台电脑，没有得到激活确认一律是 not-confirmed。
  confirm(): Promise<void>
  // receipt 告诉家里已收到激活成功，登记命令可以结束；尽力而为，从不失败。
  receipt(): Promise<void>
}

export interface Enrollment {
  result: Promise<Registration>
  // 本机登记没有这两步，为 null。
  activation: Activation | null
  cancel(): void
}

// RemoteEnrollment 是远程登记码多出来的内容；onPairing 在预检通过后调用一次，配对码只在内存里，这里不保留。
export interface RemoteEnrollment {
  enrollHost: HostPort
  onPairing(pairing: Pairing): void
  sleep(ms: number): Promise<void>
}

// startEnrollment 提交公钥并等家里电脑作答，最长约 5 分钟；onFingerprint 收到供人核对的指纹。
export function startEnrollment(
  config: ServiceConfig,
  token: string,
  trust: HomeTrust,
  dial: Dial,
  onFingerprint: (text: string) => void,
  remote: RemoteEnrollment | null = null
): Enrollment {
  let cancelled = false
  let stop = (): void => {}
  let granted: { deviceId: string; key: KeyObject; spki: Buffer } | null = null

  // reach 建立连接并核对家里证书；此时还没有发出任何内容。
  const reach = async (at: HostPort): Promise<TLSSocket> => {
    if (cancelled) throw new Error('已取消')
    const attempt = secureToHome(dial(at.host, at.port), config.host, trust, 'home-without-device')
    stop = attempt.cancel
    const timer = setTimeout(attempt.cancel, CONNECT_TIMEOUT_MS)
    return attempt.ready.finally(() => clearTimeout(timer))
  }

  // post 每次新建连接，先核对家里证书再发内容；不是 200 时按家里给的错误码抛出。
  const post = async (at: HostPort, path: string, body: Record<string, string>, timeoutMs: number): Promise<Record<string, unknown> | null> => {
    let verified = false
    let reply
    try {
      // 本机登记连不上局域网地址时改连一次回环，核对的内容不变；证书不是家里的说明已经连到了别处，不再试
      const socket = await reach(at).catch((error: unknown) => {
        if (cancelled || remote !== null || at.host === LOOPBACK_HOST || classifyRouteError(error) === 'untrusted') throw error
        return reach({ host: LOOPBACK_HOST, port: PORT })
      })
      verified = true
      if (cancelled) throw new Error('已取消')
      reply = await sendOver(socket, { method: 'POST', host: config.host, port: at.port, path, timeoutMs, body: JSON.stringify(body) })
    } catch (error) {
      throw new EnrollError(verified || cancelled ? 'interrupted' : classifyRouteError(error) === 'untrusted' ? 'not-home' : 'unreachable')
    }
    const content = jsonOf(reply.body)
    if (reply.status !== 200) throw new EnrollError(REFUSALS[String(content?.['code'])] ?? 'bad-reply')
    return content
  }

  // signed 是各请求共有的内容：注册码、公钥与对 message 的签名。
  const signed = (key: KeyObject, spki: Buffer, message: Buffer): Record<string, string> => ({
    token,
    spki: spki.toString('base64'),
    proof: sign('sha256', message, key).toString('base64')
  })

  const run = async (): Promise<Registration> => {
    const at = remote?.enrollHost ?? (config.lan === null ? null : { host: config.lan.host, port: PORT })
    if (at === null) throw new EnrollError('no-lan-address')
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
    const spki = publicKey.export({ type: 'spki', format: 'der' })
    let request = signed(privateKey, spki, proofMessage(token, spki))
    if (remote === null) {
      onFingerprint(fingerprintOf(spki))
    } else {
      request = { ...request, confirm: CONFIRM_CAPABILITY }
      const label = (await post(at, '/enroll/preflight', request, PREFLIGHT_MS))?.['label']
      if (!readable(label)) throw new EnrollError('bad-reply')
      if (cancelled) throw new EnrollError('interrupted')
      const code = newPairCode()
      request = { ...request, pair: pairCommit(token, code) }
      // 预检通过才有东西可核对：指纹与配对码一起给出
      onFingerprint(fingerprintOf(spki))
      remote.onPairing({ code, host: config.host, label })
    }
    const body = await post(at, '/enroll', request, WAIT_MS)
    // 没有标明待确认的是旧网关：它不等电脑确认就算完成，不能接受
    if (remote !== null && body?.['pending'] !== true) throw new EnrollError('bad-reply')
    const deviceId = body?.['device_id']
    const chain = acceptChain(body?.['cert_chain'], publicKey)
    const totp = body?.['totp'] as Record<string, unknown> | null | undefined
    const secret = typeof totp?.['secret'] === 'string' ? decodeTotpSecret(totp['secret']) : null
    const sound = totp?.['algorithm'] === 'SHA1' && totp['digits'] === 6 && totp['period'] === 30
    if (typeof deviceId !== 'string' || !/^[0-9a-f]{16}$/.test(deviceId) || chain === null || secret === null || !sound) throw new EnrollError('bad-reply')
    granted = { deviceId, key: privateKey, spki }
    return { host: config.host, deviceId, chain, key: privateKey, secret }
  }

  // settle 发送回执或签收。答复可能丢在路上，连接出错时再试两次；家里对重复的照常答复。
  const settle = async (r: RemoteEnrollment, path: string, domain: string, timeoutMs: number): Promise<{ deviceId: string; body: Record<string, unknown> | null }> => {
    if (granted === null) throw new Error('家里还没有同意')
    const { deviceId, key, spki } = granted
    const request = { ...signed(key, spki, confirmMessage(domain, token, deviceId, spki)), device_id: deviceId }
    for (let failed = 1; ; failed++) {
      try {
        return { deviceId, body: await post(r.enrollHost, path, request, timeoutMs) }
      } catch (error) {
        const again = error instanceof EnrollError && (error.reason === 'interrupted' || error.reason === 'unreachable')
        if (!again || failed === CONFIRM_ATTEMPTS) throw error
      }
      await r.sleep(RETRY_MS * failed)
    }
  }

  return {
    result: run(),
    activation: remote && {
      confirm: async () => {
        const reply = await settle(remote, '/enroll/ack', ACK_DOMAIN, ACK_MS).catch(() => null)
        if (reply?.body?.['activated'] !== true || reply.body['device_id'] !== reply.deviceId) throw new EnrollError('not-confirmed')
      },
      receipt: async () => {
        await settle(remote, '/enroll/receipt', RECEIPT_DOMAIN, RECEIPT_MS).catch(() => {})
      }
    },
    cancel: () => {
      cancelled = true
      stop()
    }
  }
}
