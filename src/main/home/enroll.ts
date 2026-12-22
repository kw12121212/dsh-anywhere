// 在家里局域网登记这台电脑（desktop-home-access/enrollment-checked），协议见 tools/dsh-authgw/enroll.go。
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { jsonOf, sendOver } from './http'
import { acceptChain } from './identity'
import type { Registration } from './identity'
import { classifyRouteError, secureToHome } from './routes'
import type { Dial, HomeTrust } from './routes'
import type { ServiceConfig } from './service-config'
import { decodeTotpSecret } from './totp'

export type EnrollReason = 'no-lan-address' | 'unreachable' | 'not-home' | 'bad-code' | 'declined' | 'interrupted' | 'bad-reply'

// EnrollError 的信息里不含注册码，也不含家里返回的原文。
export class EnrollError extends Error {
  constructor(readonly reason: EnrollReason) {
    super(`登记没有完成：${reason}`)
  }
}

const PORT = 13082
const CONNECT_TIMEOUT_MS = 5_000
// 家里电脑的登记窗口是 5 分钟，略多等一会儿让它先给出答复。
const WAIT_MS = 330_000

const REFUSALS: Record<string, EnrollReason> = { not_lan: 'unreachable', bad_token: 'bad-code', token_used: 'bad-code', declined: 'declined' }

// proofMessage 是证明持有私钥时签名的内容：绑定用途、注册码与公钥。
export const proofMessage = (token: string, spki: Buffer): Buffer => Buffer.concat([Buffer.from(`dsh-enroll-v1\0${token}\0`), spki])

// fingerprintOf 供人核对的公钥指纹：SHA-256 前 8 字节，与家里电脑显示的写法一致。
export const fingerprintOf = (spki: Buffer): string =>
  createHash('sha256').update(spki).digest('hex').slice(0, 16).toUpperCase().match(/.{4}/g)!.join(' ')

export interface Enrollment {
  result: Promise<Registration>
  cancel(): void
}

// startEnrollment 提交公钥并等家里电脑作答，最长约 5 分钟；onFingerprint 收到供人核对的指纹。
export function startEnrollment(config: ServiceConfig, token: string, trust: HomeTrust, dial: Dial, onFingerprint: (text: string) => void): Enrollment {
  let cancelled = false
  let stop = (): void => {}
  const run = async (): Promise<Registration> => {
    if (config.lan === null) throw new EnrollError('no-lan-address')
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
    const spki = publicKey.export({ type: 'spki', format: 'der' })
    onFingerprint(fingerprintOf(spki))
    let verified = false
    let reply
    try {
      const attempt = secureToHome(dial(config.lan.host, PORT), config.host, trust, 'home-without-device')
      stop = attempt.cancel
      const timer = setTimeout(attempt.cancel, CONNECT_TIMEOUT_MS)
      const socket = await attempt.ready.finally(() => clearTimeout(timer))
      verified = true
      if (cancelled) throw new Error('已取消')
      reply = await sendOver(socket, {
        method: 'POST',
        host: config.host,
        port: PORT,
        path: '/enroll',
        timeoutMs: WAIT_MS,
        body: JSON.stringify({ token, spki: spki.toString('base64'), proof: sign('sha256', proofMessage(token, spki), privateKey).toString('base64') })
      })
    } catch (error) {
      throw new EnrollError(verified || cancelled ? 'interrupted' : classifyRouteError(error) === 'untrusted' ? 'not-home' : 'unreachable')
    }
    const body = jsonOf(reply.body)
    if (reply.status !== 200) throw new EnrollError(REFUSALS[String(body?.['code'])] ?? 'bad-reply')
    const deviceId = body?.['device_id']
    const chain = acceptChain(body?.['cert_chain'], publicKey)
    const totp = body?.['totp'] as Record<string, unknown> | null | undefined
    const secret = typeof totp?.['secret'] === 'string' ? decodeTotpSecret(totp['secret']) : null
    const sound = totp?.['algorithm'] === 'SHA1' && totp['digits'] === 6 && totp['period'] === 30
    if (typeof deviceId !== 'string' || !/^[0-9a-f]{16}$/.test(deviceId) || chain === null || secret === null || !sound) throw new EnrollError('bad-reply')
    return { host: config.host, deviceId, chain, key: privateKey, secret }
  }
  return {
    result: run(),
    cancel: () => {
      cancelled = true
      stop()
    }
  }
}
