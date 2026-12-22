// 主进程发往家里的小请求（发现、登录、换证、登记）：在已核对身份的连接上走一次 HTTP/1.1，不经 Chromium。
import { request as httpRequest } from 'node:http'
import type { TLSSocket } from 'node:tls'

export interface HomeResponse {
  status: number
  // 保留重复的响应头（Set-Cookie）。
  headers: [string, string][]
  body: string
}

export interface HomeRequest {
  method: 'GET' | 'POST'
  host: string
  port: number
  path: string
  headers?: Record<string, string>
  body?: string
  timeoutMs?: number
}

const MAX_BODY = 64 * 1024

export const headerOf = (r: HomeResponse, name: string): string | null => r.headers.find(([k]) => k.toLowerCase() === name)?.[1] ?? null

export function jsonOf(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text)
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null
  } catch {
    return null
  }
}

export function sendOver(socket: TLSSocket, r: HomeRequest): Promise<HomeResponse> {
  return new Promise((resolve, reject) => {
    const fail = (error: Error): void => {
      clearTimeout(timer)
      socket.destroy()
      reject(error)
    }
    const timer = setTimeout(() => fail(Object.assign(new Error('家里没有答复'), { code: 'ETIMEDOUT' })), r.timeoutMs ?? 30_000)
    const request = httpRequest({
      createConnection: () => socket,
      method: r.method,
      host: r.host,
      port: r.port,
      path: r.path,
      headers: {
        Host: `${r.host}${r.port === 443 ? '' : `:${r.port}`}`,
        Connection: 'close',
        ...r.headers,
        ...(r.body === undefined ? {} : { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(r.body)) })
      }
    })
    request.on('error', fail)
    request.on('response', (response) => {
      const chunks: Buffer[] = []
      let size = 0
      response.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > MAX_BODY) fail(new Error('家里的答复太长'))
        else chunks.push(chunk)
      })
      response.on('error', fail)
      response.on('close', () => {
        if (!response.complete) fail(new Error('家里的答复没有收完'))
      })
      response.on('end', () => {
        clearTimeout(timer)
        const raw = response.rawHeaders
        const headers: [string, string][] = []
        for (let i = 0; i + 1 < raw.length; i += 2) headers.push([raw[i]!, raw[i + 1]!])
        socket.destroy()
        resolve({ status: response.statusCode ?? 0, headers, body: Buffer.concat(chunks).toString('utf8') })
      })
    })
    request.end(r.body)
  })
}

export type GatewayCode =
  | 'login-required'
  | 'invalid-code'
  | 'device-revoked'
  | 'device-expired'
  | 'device-unknown'
  | 'throttled'
  | 'unavailable'

const CODES: Record<string, GatewayCode> = {
  login_required: 'login-required',
  invalid_code: 'invalid-code',
  device_revoked: 'device-revoked',
  device_expired: 'device-expired',
  device_unknown: 'device-unknown',
  device_certificate_required: 'device-unknown',
  too_many_attempts: 'throttled',
  too_many_requests: 'throttled',
  upstream_unavailable: 'unavailable',
  state_unavailable: 'unavailable',
  device_list_unavailable: 'unavailable'
}

// GatewayError 是家里明确给出的拒绝原因；收到它就不该换路重试。
export class GatewayError extends Error {
  constructor(
    readonly code: GatewayCode,
    readonly retryAfterSeconds: number | null = null
  ) {
    super(`家里拒绝了请求：${code}`)
  }

  // 只能回家重新登记。
  get needsRebinding(): boolean {
    return this.code.startsWith('device-')
  }
}

// gatewayErrorOf 识别约定的错误格式；不是时返回 null，按普通 HTTP 错误处理。
export function gatewayErrorOf(r: HomeResponse): GatewayError | null {
  if (r.status < 400) return null
  const body = jsonOf(r.body)
  const code = body?.['ok'] === false && typeof body['code'] === 'string' ? CODES[body['code']] : undefined
  if (code === undefined) return null
  const after = headerOf(r, 'retry-after')?.trim() ?? ''
  return new GatewayError(code, /^\d{1,9}$/.test(after) ? Number(after) : null)
}
