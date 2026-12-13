/**
 * 主进程 GET /api/file 取字节通道（tech/dsbot-api.yaml）：
 * - cookie 仅留主进程且绝不向非同源附带
 * - 301/302/303/307/308 的相对 Location 按 RFC 3986 解析，跳转次数封顶（默认 5）
 * - 413 / 404 / 403 / 401 分别映射可读错误文案，不回显凭据或原始 URL
 */

export const MAX_FILE_REDIRECTS = 5

export type FileFetchErrorCode =
  | 'invalid-path'
  | 'too-many-redirects'
  | 'too-large'
  | 'not-found'
  | 'forbidden'
  | 'unauthorized'
  | 'network'

export type FileFetchResult =
  | { ok: true; mime: string; bytes: Uint8Array; base64: string }
  | { ok: false; code: FileFetchErrorCode; error: string }

export const FILE_FETCH_ERRORS: Record<FileFetchErrorCode, string> = {
  'invalid-path': '仅允许访问 /api/file 路径',
  'too-many-redirects': '文件跳转次数过多，已中止请求',
  'too-large': '文件过大，超出允许上限（413）',
  'not-found': '文件不存在或已过期（404）',
  forbidden: '无权访问该文件（403）',
  unauthorized: '会话已失效，请重新登录（401）',
  network: '文件读取失败，请检查网络连接'
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

export interface FetchHarnessFileOptions {
  baseUrl: string
  filePath: string
  cookie?: string
  maxRedirects?: number
  fetchImpl?: FetchLike
}

export function isAllowedApiFilePath(path: unknown): path is string {
  return typeof path === 'string' && path.startsWith('/api/file') && !path.includes('..') && path.length <= 2048
}

export async function fetchHarnessFile(opts: FetchHarnessFileOptions): Promise<FileFetchResult> {
  if (!isAllowedApiFilePath(opts.filePath)) {
    return { ok: false, code: 'invalid-path', error: FILE_FETCH_ERRORS['invalid-path'] }
  }
  const fetchFn = opts.fetchImpl ?? fetch
  const maxRedirects = opts.maxRedirects ?? MAX_FILE_REDIRECTS
  const baseOrigin = new URL(opts.baseUrl).origin
  let currentUrl = `${opts.baseUrl.replace(/\/+$/, '')}${opts.filePath}`

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const headers: Record<string, string> = {}
    if (opts.cookie && new URL(currentUrl).origin === baseOrigin) {
      headers.Cookie = opts.cookie
    }
    let res: Response
    try {
      res = await fetchFn(currentUrl, { method: 'GET', redirect: 'manual', headers })
    } catch {
      return { ok: false, code: 'network', error: FILE_FETCH_ERRORS.network }
    }

    if (res.status === 301 || res.status === 302 || res.status === 303 || res.status === 307 || res.status === 308) {
      const loc = res.headers.get('location')
      if (!loc || hop === maxRedirects) {
        return { ok: false, code: 'too-many-redirects', error: FILE_FETCH_ERRORS['too-many-redirects'] }
      }
      // 按 RFC 3986 基于当前 URL 解析相对或绝对 Location
      currentUrl = new URL(loc, currentUrl).toString()
      continue
    }

    if (res.status === 413) {
      return { ok: false, code: 'too-large', error: FILE_FETCH_ERRORS['too-large'] }
    }
    if (res.status === 404) {
      return { ok: false, code: 'not-found', error: FILE_FETCH_ERRORS['not-found'] }
    }
    if (res.status === 403) {
      return { ok: false, code: 'forbidden', error: FILE_FETCH_ERRORS.forbidden }
    }
    if (res.status === 401) {
      return { ok: false, code: 'unauthorized', error: FILE_FETCH_ERRORS.unauthorized }
    }
    if (!res.ok) {
      return { ok: false, code: 'network', error: FILE_FETCH_ERRORS.network }
    }

    const buf = new Uint8Array(await res.arrayBuffer())
    const mime = res.headers.get('content-type') || 'application/octet-stream'
    return {
      ok: true,
      mime,
      bytes: buf,
      base64: Buffer.from(buf).toString('base64')
    }
  }

  return { ok: false, code: 'too-many-redirects', error: FILE_FETCH_ERRORS['too-many-redirects'] }
}
