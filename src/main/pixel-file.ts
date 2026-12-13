/**
 * 主进程 GET /api/file 取字节通道（tech/dsbot-api.yaml & tech/electron-layout-security.yaml）：
 * - 经注入的 RequestFactory（Electron net.request + persist:dsh 会话分区 useSessionCookies: true）发请求，
 *   严禁读取 cookie 为 JS 字符串、严禁使用 Node 全局 fetch
 * - 301/302/303/307/308 的相对 Location（如仅查询串 ?path=...&v=...）按 RFC 3986 解析，
 *   仅允许同源跳转（跨源直接拒绝），跳转次数封顶（默认 5）
 * - 主进程只返回结构化错误码，不含中文硬编码文案，由渲染层按 i18n 展示
 */
import type { RequestFactory } from './dsbot/transport'

export const MAX_FILE_REDIRECTS = 5

export type FileFetchErrorCode =
  | 'invalid-path'
  | 'cross-origin'
  | 'redirect-limit'
  | '413'
  | '404'
  | '403'
  | '401'
  | 'network'

export type FileFetchResult =
  | { ok: true; mime: string; bytes: Uint8Array; base64: string }
  | { ok: false; code: FileFetchErrorCode }

export interface FetchHarnessFileOptions {
  create: RequestFactory
  baseUrl: string
  filePath: string
  maxRedirects?: number
}

export function isAllowedApiFilePath(path: unknown): path is string {
  return typeof path === 'string' && path.startsWith('/api/file') && !path.includes('..') && path.length <= 2048
}

interface RawResponse {
  status: number
  headers: Record<string, string | string[]>
  body: Buffer
}

function headerFirst(headers: Record<string, string | string[]>, name: string): string | undefined {
  const lower = name.toLowerCase()
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) {
      return Array.isArray(v) ? v[0] : v
    }
  }
  return undefined
}

function sendGet(create: RequestFactory, url: string): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const req = create({ method: 'GET', url })
    let settled = false
    ;(req as unknown as { on(event: string, listener: (...args: unknown[]) => void): void }).on(
      'redirect',
      (statusCode: unknown, _method: unknown, redirectUrl: unknown, responseHeaders: unknown) => {
        if (settled) return
        settled = true
        req.abort()
        resolve({
          status: typeof statusCode === 'number' ? statusCode : 302,
          headers: {
            ...((typeof responseHeaders === 'object' && responseHeaders !== null ? responseHeaders : {}) as Record<string, string | string[]>),
            location: typeof redirectUrl === 'string' ? redirectUrl : ''
          },
          body: Buffer.alloc(0)
        })
      }
    )
    req.on('response', (res) => {
      const chunks: Buffer[] = []
      res.on('data', (chunk) => {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
      })
      res.on('end', () => {
        if (settled) return
        settled = true
        resolve({
          status: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks)
        })
      })
      res.on('error', (err) => {
        if (!settled) {
          settled = true
          reject(err)
        }
      })
    })
    req.on('error', (err) => {
      if (!settled) {
        settled = true
        reject(err)
      }
    })
    req.end()
  })
}

export async function fetchHarnessFile(opts: FetchHarnessFileOptions): Promise<FileFetchResult> {
  if (!isAllowedApiFilePath(opts.filePath)) {
    return { ok: false, code: 'invalid-path' }
  }
  const maxRedirects = opts.maxRedirects ?? MAX_FILE_REDIRECTS
  const baseOrigin = new URL(opts.baseUrl).origin
  let currentUrl = `${opts.baseUrl.replace(/\/+$/, '')}${opts.filePath}`

  for (let hop = 0; hop <= maxRedirects; hop++) {
    let res: RawResponse
    try {
      res = await sendGet(opts.create, currentUrl)
    } catch {
      return { ok: false, code: 'network' }
    }

    if (res.status === 301 || res.status === 302 || res.status === 303 || res.status === 307 || res.status === 308) {
      const loc = headerFirst(res.headers, 'location')
      if (!loc || hop === maxRedirects) {
        return { ok: false, code: 'redirect-limit' }
      }
      let nextUrl: URL
      try {
        // 按 RFC 3986 基于当前 URL 解析相对引用（如 ?path=...&v=...）
        nextUrl = new URL(loc, currentUrl)
      } catch {
        return { ok: false, code: 'cross-origin' }
      }
      if (nextUrl.origin !== baseOrigin) {
        return { ok: false, code: 'cross-origin' }
      }
      currentUrl = nextUrl.toString()
      continue
    }

    if (res.status === 413) return { ok: false, code: '413' }
    if (res.status === 404) return { ok: false, code: '404' }
    if (res.status === 403) return { ok: false, code: '403' }
    if (res.status === 401) return { ok: false, code: '401' }
    if (res.status < 200 || res.status >= 300) return { ok: false, code: 'network' }

    const mime = headerFirst(res.headers, 'content-type') || 'application/octet-stream'
    const bytes = new Uint8Array(res.body.buffer, res.body.byteOffset, res.body.byteLength)
    return {
      ok: true,
      mime,
      bytes,
      base64: res.body.toString('base64')
    }
  }

  return { ok: false, code: 'redirect-limit' }
}
