// DS-Bot API 信封、地址拼接与应答分类（tech/dsbot-api：exact-path-construction、
// auth-cookie-and-host、version-baseline-and-degrade）。纯逻辑，不依赖 Electron；传输由调用方注入。

// 失败原因：渲染页只拿到原因与固定哨兵文本，不含原始输入、地址或服务端正文。
export type FailureReason =
  | 'auth-expired' // 401：会话失效
  | 'forbidden-host' // 403：Host 或 Origin 被拒
  | 'path-defect' // 405 且 Allow: GET, HEAD：请求路径构造错误落入 SPA 兜底
  | 'unsupported' // bot/not-found 且 Unknown endpoint：此远端版本不支持
  | 'refused' // 其他 bot/* 业务错误
  | 'server-error' // 非 JSON、信封异常或 5xx
  | 'network' // 网络错误或其他 HTTP 状态
  | 'not-allowed' // 本地白名单拒绝（未登记端点或参数形状不符）

export type ApiResult = { ok: true; value: unknown } | { ok: false; reason: FailureReason; code?: string }

// 返回给渲染页与写入日志的固定文本（security-secrets/no-input-echo-errors）。
export const FAILURE_TEXT: Readonly<Record<FailureReason, string>> = {
  'auth-expired': 'DSH 会话已失效',
  'forbidden-host': 'DSH 拒绝了请求的 Host 或 Origin',
  'path-defect': '请求路径构造错误',
  unsupported: '此远端版本不支持',
  refused: 'DSH 拒绝了该请求',
  'server-error': 'DSH 返回了无法识别的应答',
  network: '无法连接 DSH',
  'not-allowed': '该调用不在允许范围内'
}

// apiURL 先去掉基准地址的尾部斜杠，再拼接以 /api/ 开头的子路径；基准里的查询与片段丢弃。
export function apiURL(base: string, path: string): string {
  if (!path.startsWith('/api/')) {
    throw new Error('DS-Bot 子路径必须以 /api/ 开头')
  }
  const url = new URL(base)
  const prefix = `${url.origin}${url.pathname}`.replace(/\/+$/, '')
  return `${prefix}${path}`
}

export function envelope(endpoint: string, payload: unknown): string {
  return JSON.stringify({ endpoint, payload: payload ?? {} })
}

// classifyResponse 按 HTTP 状态与信封判定结果；allowHeader 为响应的 Allow 头（可无）。
export function classifyResponse(status: number, allowHeader: string | undefined, body: string): ApiResult {
  if (status === 401) {
    return { ok: false, reason: 'auth-expired' }
  }
  if (status === 403) {
    return { ok: false, reason: 'forbidden-host' }
  }
  if (status === 405 && isSpaAllow(allowHeader)) {
    return { ok: false, reason: 'path-defect' }
  }
  if (status >= 500) {
    return { ok: false, reason: 'server-error' }
  }
  if (status !== 200) {
    return { ok: false, reason: 'network' }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    return { ok: false, reason: 'server-error' }
  }
  if (!isRecord(parsed)) {
    return { ok: false, reason: 'server-error' }
  }
  if (parsed['ok'] === true) {
    return { ok: true, value: parsed['value'] ?? null }
  }
  const error = parsed['error']
  if (isRecord(error)) {
    const code = typeof error['code'] === 'string' ? error['code'] : 'bot/error'
    const message = typeof error['message'] === 'string' ? error['message'] : ''
    if (code === 'bot/not-found' && message.startsWith('Unknown endpoint')) {
      return { ok: false, reason: 'unsupported', code }
    }
    return { ok: false, reason: 'refused', code }
  }
  return { ok: false, reason: 'server-error' }
}

function isSpaAllow(allow: string | undefined): boolean {
  if (allow === undefined) {
    return false
  }
  const methods = allow
    .split(',')
    .map((m) => m.trim().toUpperCase())
    .filter((m) => m !== '')
    .sort()
  return methods.length === 2 && methods[0] === 'GET' && methods[1] === 'HEAD'
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
