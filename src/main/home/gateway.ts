// 与家里认证网关的会话（desktop-home-access 的 automatic-sign-in、session-follows-gateway、certificate-refresh）。
// 会话只存在 Chromium 的会话分区里；本机另存的只有提交过动态码的最后一个时间步。调用方保证各方法不同时执行。
import { createPublicKey } from 'node:crypto'
import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { writeFileAtomic } from '../config'
import { GatewayError, gatewayErrorOf, jsonOf } from './http'
import type { HomeResponse } from './http'
import { acceptChain } from './identity'
import type { DeviceIdentity, Registration } from './identity'
import { RouteError } from './routes'
import { STEP_MS, totpCode, totpStep } from './totp'

export const SESSION_COOKIE = '__Host-dsh_gw_session'

// SessionJar 是会话分区里属于家里的会话 cookie。
export interface SessionJar {
  get(): Promise<string | null>
  set(value: string, maxAgeSeconds: number | null): Promise<void>
  clear(): Promise<void>
}

export type GatewaySend = (method: 'GET' | 'POST', action: string, headers: Record<string, string>, body?: string) => Promise<HomeResponse>

// sessionIn 只接受带 Secure、Path=/ 且没有 Domain 的会话 cookie。
export function sessionIn(r: HomeResponse): { value: string; maxAge: number | null } | null {
  for (const [name, raw] of r.headers) {
    if (name.toLowerCase() !== 'set-cookie') continue
    const [pair = '', ...rest] = raw.split(';').map((p) => p.trim())
    const attrs = new Map(rest.map((a) => [a.split('=', 1)[0]!.toLowerCase(), a.includes('=') ? a.slice(a.indexOf('=') + 1) : '']))
    const value = pair.startsWith(`${SESSION_COOKIE}=`) ? pair.slice(SESSION_COOKIE.length + 1) : ''
    if (!/^[A-Za-z0-9_-]{16,256}$/.test(value) || !attrs.has('secure') || attrs.get('path') !== '/' || attrs.has('domain')) continue
    const age = attrs.get('max-age') ?? ''
    return { value, maxAge: /^\d{1,9}$/.test(age) ? Number(age) : null }
  }
  return null
}

export class GatewaySession {
  static readonly FILE = 'gateway-state.json'
  private readonly path: string
  private used: { deviceId: string; lastStep: number } | null

  constructor(
    private readonly identity: DeviceIdentity,
    private readonly host: string,
    dir: string,
    private readonly send: GatewaySend,
    private readonly jar: SessionJar,
    private readonly clock: () => number,
    private readonly sleep: (ms: number) => Promise<void>
  ) {
    this.path = join(dir, GatewaySession.FILE)
    this.used = this.loadUsed()
  }

  async status(): Promise<{ authenticated: boolean; renewDue: boolean }> {
    const cookie = await this.jar.get()
    const body = jsonOf((await this.accepted('GET', 'status', cookie)).body)
    if (typeof body?.['authenticated'] !== 'boolean') throw new Error('网关答复不合要求')
    if (!body['authenticated'] && cookie !== null) await this.jar.clear()
    return { authenticated: body['authenticated'], renewDue: body['renew_due'] === true }
  }

  // login 提交动态码。发出后没有答复时，下一个时间步再试一次；没有连上任何路线时，这个码不算用掉。
  async login(): Promise<void> {
    const device = this.device()
    for (let retried = false; ; retried = true) {
      const before = this.lastStep(device)
      const step = await this.unusedStep(before)
      this.saveUsed(device, step)
      try {
        const r = await this.accepted('POST', 'login', null, JSON.stringify({ code: totpCode(device.secret, step) }))
        const session = sessionIn(r)
        if (session === null) throw new BadLogin()
        await this.jar.set(session.value, session.maxAge)
        return
      } catch (error) {
        if (error instanceof RouteError) this.saveUsed(device, before)
        if (error instanceof RouteError || error instanceof GatewayError || error instanceof BadLogin || retried) throw error
      }
    }
  }

  // logout 清除本机会话；返回家里是否已确认退出。
  async logout(): Promise<boolean> {
    const cookie = await this.jar.get()
    try {
      if (cookie !== null) await this.accepted('POST', 'logout', cookie)
      return true
    } catch {
      return false
    } finally {
      await this.jar.clear()
    }
  }

  // renew 换发设备证书；公钥变了就不接受。
  async renew(): Promise<void> {
    const device = this.device()
    const r = await this.accepted('POST', 'renew', await this.jar.get())
    const chain = acceptChain(jsonOf(r.body)?.['cert_chain'], createPublicKey(device.key))
    if (chain === null) throw new Error('换发的证书不合要求')
    this.identity.renew(chain)
    // 立即用一次新证书，让家里尽快停用旧的；失败不影响使用
    await this.status().catch(() => {})
  }

  static clear(dir: string): void {
    rmSync(join(dir, GatewaySession.FILE), { force: true })
  }

  private device(): Registration {
    const device = this.identity.registered(this.host)
    if (device === null) throw new GatewayError('device-unknown')
    return device
  }

  private async accepted(method: 'GET' | 'POST', action: string, cookie: string | null, body = ''): Promise<HomeResponse> {
    const r = await this.send(method, action, cookie === null ? {} : { Cookie: `${SESSION_COOKIE}=${cookie}` }, method === 'POST' ? body : undefined)
    if (r.status === 200) return r
    const error = gatewayErrorOf(r)
    if (error === null) throw new Error(`网关 HTTP ${r.status}`)
    // 只有网关明确说会话失效或设备不再受信任时才清除会话
    if (error.needsRebinding || (error.code === 'login-required' && cookie !== null)) await this.jar.clear()
    throw error
  }

  // unusedStep 返回当前时间步；已经用过就等到下一个。电脑时间被调回很多时不等，由家里判断。
  private async unusedStep(used: number | null): Promise<number> {
    const now = this.clock()
    const step = totpStep(now)
    if (used === null || used - step < 0 || used - step > 1) return step
    await this.sleep((used + 1) * STEP_MS - now)
    return used + 1
  }

  private lastStep(device: Registration): number | null {
    return this.used?.deviceId === device.deviceId ? this.used.lastStep : null
  }

  private saveUsed(device: Registration, step: number | null): void {
    this.used = step === null ? null : { deviceId: device.deviceId, lastStep: step }
    try {
      if (this.used === null) rmSync(this.path, { force: true })
      else writeFileAtomic(this.path, `${JSON.stringify(this.used)}\n`)
    } catch {
      // 写不进文件只影响重启之后
    }
  }

  private loadUsed(): { deviceId: string; lastStep: number } | null {
    try {
      const m = JSON.parse(readFileSync(this.path, 'utf8')) as { deviceId: unknown; lastStep: unknown }
      return typeof m.deviceId === 'string' && Number.isSafeInteger(m.lastStep) ? { deviceId: m.deviceId, lastStep: m.lastStep as number } : null
    } catch {
      return null
    }
  }
}

// BadLogin：家里收下了动态码，但答复里没有合格的会话；再试也一样。
class BadLogin extends Error {
  constructor() {
    super('登录答复里没有会话')
  }
}
