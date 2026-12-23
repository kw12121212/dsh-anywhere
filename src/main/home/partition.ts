// 让一个会话分区经本机转发口访问家里（electron-layout-security/home-traffic-through-local-door）。
import { X509Certificate } from 'node:crypto'
import { DOOR_USER } from './door'
import type { LocalDoor } from './door'

// PartitionSession 是 Electron Session 中用到的部分。
export interface PartitionSession {
  setCertificateVerifyProc(
    proc: ((request: { hostname: string; certificate: { data: string } }, callback: (result: number) => void) => void) | null
  ): void
  setProxy(config: { mode?: 'system' | 'pac_script'; pacScript?: string }): Promise<void>
  resolveProxy(url: string): Promise<string>
  closeAllConnections(): Promise<void>
}

const ACCEPT = 0
const REJECT = -2
const USE_CHROMIUM = -3
const READY_TRIES = 100
const READY_GAP_MS = 50

// guardHome 让发往 host 的请求一律因证书失败，直到 attachDoor 装好转发口。
export function guardHome(session: PartitionSession, host: string): void {
  session.setCertificateVerifyProc((request, callback) => callback(request.hostname.toLowerCase() === host ? REJECT : USE_CHROMIUM))
}

// attachDoor 先换成只认转发口证书，再设代理，直到代理确实生效才返回。这期间即使有请求直连出去，
// 也会因为证书不是转发口那一张而失败。没能生效时抛错，核对方式保持不变，不会退回直接连接。
export async function attachDoor(session: PartitionSession, door: LocalDoor, sleep: (ms: number) => Promise<void>): Promise<void> {
  session.setCertificateVerifyProc((request, callback) => {
    if (request.hostname.toLowerCase() !== door.host) return callback(USE_CHROMIUM)
    let known = false
    try {
      known = new X509Certificate(request.certificate.data).fingerprint256 === door.fingerprint
    } catch {
      // 读不出的证书按不认识处理
    }
    callback(known ? ACCEPT : REJECT)
  })
  const proxy = `PROXY 127.0.0.1:${door.port}`
  const script = `function FindProxyForURL(url, host) { return host.toLowerCase() === ${JSON.stringify(door.host)} ? ${JSON.stringify(proxy)} : "DIRECT" }`
  await session.setProxy({ mode: 'pac_script', pacScript: `data:application/x-ns-proxy-autoconfig;base64,${Buffer.from(script).toString('base64')}` })
  await session.closeAllConnections()
  for (let i = 0; i < READY_TRIES; i++) {
    if ((await session.resolveProxy(`https://${door.host}/`)).trim() === proxy) return
    await sleep(READY_GAP_MS)
  }
  throw new Error('本机转发口没有生效')
}

// detachDoor 断开现有连接，恢复系统代理与 Chromium 自己的证书核对。
export async function detachDoor(session: PartitionSession): Promise<void> {
  await session.closeAllConnections()
  await session.setProxy({ mode: 'system' })
  session.setCertificateVerifyProc(null)
}

export interface ProxyAuthInfo {
  isProxy: boolean
  host: string
  port: number
}

// doorLogin 给出转发口的口令；不是转发口在询问时返回 null。
export function doorLogin(door: LocalDoor | null, info: ProxyAuthInfo): { username: string; password: string } | null {
  if (door === null || !info.isProxy || info.host !== '127.0.0.1' || info.port !== door.port) return null
  return { username: DOOR_USER, password: door.secret }
}
