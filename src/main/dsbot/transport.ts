// 主进程 DS-Bot 传输：用注入的请求工厂（生产为 Electron net.request，绑定 persist:dsh 会话分区、
// useSessionCookies、redirect manual、不设 origin）发 POST /api/bot、GET /api/bot/feed 与 launch-token 换取。
// cookie 只存在于会话分区，本模块不读取、不记录 cookie 与地址（electron-layout-security/dsbot-requests-main-process-only）。
import { apiURL, classifyResponse, envelope } from './api'
import type { ApiResult, FailureReason } from './api'
import type { FeedCallbacks, FeedHandle } from './connection'

export const POST_TIMEOUT_MS = 15_000
// feed 读空闲上限：0.4.3+ 约 6 秒轮换、旧版每 20 秒保活注释，超过该时长无任何字节即判半开连接、按断线处理。
export const FEED_IDLE_TIMEOUT_MS = 45_000
const MAX_BODY_BYTES = 64 * 1024 * 1024

// 与 Electron IncomingMessage / ClientRequest 对齐的最小子集，便于单测注入假实现。
export interface TransportResponse {
  statusCode: number
  headers: Record<string, string | string[]>
  on(event: 'data', listener: (chunk: Buffer) => void): unknown
  on(event: 'end' | 'aborted', listener: () => void): unknown
  on(event: 'error', listener: (error: Error) => void): unknown
}

export interface TransportRequest {
  on(event: 'response', listener: (response: TransportResponse) => void): unknown
  on(event: 'redirect', listener: (statusCode: number) => void): unknown
  on(event: 'error', listener: (error: Error) => void): unknown
  setHeader(name: string, value: string): void
  write(chunk: string): void
  end(): void
  abort(): void
}

export interface RequestOptions {
  method: 'GET' | 'POST'
  url: string
}

export type RequestFactory = (options: RequestOptions) => TransportRequest

function header(headers: Record<string, string | string[]>, name: string): string | undefined {
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name)
  const value = key === undefined ? undefined : headers[key]
  return Array.isArray(value) ? value.join(', ') : value
}

// post 发一次 POST /api/bot 并分类应答；超时与网络错误归 network，不回显地址或正文。
export function post(create: RequestFactory, base: string, endpoint: string, payload: unknown, timeoutMs = POST_TIMEOUT_MS): Promise<ApiResult> {
  return new Promise((resolve) => {
    let settled = false
    let request: TransportRequest | null = null
    const finish = (result: ApiResult): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      resolve(result)
    }
    const timer = setTimeout(() => {
      request?.abort()
      finish({ ok: false, reason: 'network' })
    }, timeoutMs)
    try {
      request = create({ method: 'POST', url: apiURL(base, '/api/bot') })
    } catch {
      finish({ ok: false, reason: 'network' })
      return
    }
    request.on('redirect', () => {
      request?.abort()
      finish({ ok: false, reason: 'network' })
    })
    request.on('error', () => finish({ ok: false, reason: 'network' }))
    request.on('response', (response) => {
      const chunks: Buffer[] = []
      let size = 0
      response.on('data', (chunk) => {
        size += chunk.length
        if (size > MAX_BODY_BYTES) {
          request?.abort()
          finish({ ok: false, reason: 'server-error' })
          return
        }
        chunks.push(chunk)
      })
      response.on('end', () => {
        finish(classifyResponse(response.statusCode, header(response.headers, 'allow'), Buffer.concat(chunks).toString('utf8')))
      })
      response.on('aborted', () => finish({ ok: false, reason: 'network' }))
      response.on('error', () => finish({ ok: false, reason: 'network' }))
    })
    request.setHeader('Content-Type', 'application/json')
    request.write(envelope(endpoint, payload))
    request.end()
  })
}

// openFeed 打开 GET /api/bot/feed 的 SSE 连接；200 才算流建立，其余状态按 classifyResponse 分类。
// 流建立后超过 idleTimeoutMs 收不到任何字节即中止并按断线（clean 为 false）结束。
export function openFeed(
  create: RequestFactory,
  base: string,
  lastEventId: string | null,
  callbacks: FeedCallbacks,
  idleTimeoutMs = FEED_IDLE_TIMEOUT_MS
): FeedHandle {
  let ended = false
  let request: TransportRequest | null = null
  let idle: ReturnType<typeof setTimeout> | null = null
  const stopIdle = (): void => {
    if (idle !== null) {
      clearTimeout(idle)
      idle = null
    }
  }
  const armIdle = (): void => {
    stopIdle()
    idle = setTimeout(() => {
      request?.abort()
      end(false)
    }, idleTimeoutMs)
  }
  const end = (clean: boolean): void => {
    stopIdle()
    if (!ended) {
      ended = true
      callbacks.onEnd(clean)
    }
  }
  const fail = (reason: FailureReason): void => {
    stopIdle()
    if (!ended) {
      ended = true
      callbacks.onResponse({ ok: false, reason })
    }
  }
  try {
    request = create({ method: 'GET', url: apiURL(base, '/api/bot/feed') })
  } catch {
    queueMicrotask(() => fail('network'))
    return { abort: () => (ended = true) }
  }
  request.on('redirect', () => {
    request?.abort()
    fail('network')
  })
  request.on('error', () => end(false))
  request.on('response', (response) => {
    if (response.statusCode !== 200) {
      const result = classifyResponse(response.statusCode, header(response.headers, 'allow'), '')
      request?.abort()
      fail(result.ok ? 'server-error' : result.reason)
      return
    }
    callbacks.onResponse({ ok: true })
    armIdle()
    const decoder = new TextDecoder()
    response.on('data', (chunk) => {
      if (!ended) {
        armIdle()
        callbacks.onChunk(decoder.decode(chunk, { stream: true }))
      }
    })
    response.on('end', () => end(true))
    response.on('aborted', () => end(false))
    response.on('error', () => end(false))
  })
  request.setHeader('Accept', 'text/event-stream')
  if (lastEventId !== null) {
    request.setHeader('Last-Event-ID', lastEventId)
  }
  request.end()
  return {
    abort: () => {
      stopIdle()
      ended = true
      request?.abort()
    }
  }
}

// exchangeToken 以 GET 带 token 的原始地址让 dsh 在会话分区写入 cookie：2xx 与 3xx 视为成功
// （dsh 以 302/303 跳到去掉 token 的地址，不跟随），401 为令牌失效，403 为 Host 被拒。
export function exchangeToken(create: RequestFactory, raw: string, timeoutMs = POST_TIMEOUT_MS): Promise<{ ok: true } | { ok: false; reason: FailureReason }> {
  return new Promise((resolve) => {
    let settled = false
    let request: TransportRequest | null = null
    const finish = (result: { ok: true } | { ok: false; reason: FailureReason }): void => {
      if (!settled) {
        settled = true
        clearTimeout(timer)
        request?.abort()
        resolve(result)
      }
    }
    const timer = setTimeout(() => finish({ ok: false, reason: 'network' }), timeoutMs)
    try {
      request = create({ method: 'GET', url: raw })
    } catch {
      finish({ ok: false, reason: 'network' })
      return
    }
    request.on('redirect', () => finish({ ok: true }))
    request.on('error', () => finish({ ok: false, reason: 'network' }))
    request.on('response', (response) => {
      const status = response.statusCode
      if (status === 401) {
        finish({ ok: false, reason: 'auth-expired' })
      } else if (status === 403) {
        finish({ ok: false, reason: 'forbidden-host' })
      } else if (status >= 200 && status < 400) {
        finish({ ok: true })
      } else {
        finish({ ok: false, reason: 'network' })
      }
    })
    request.end()
  })
}
