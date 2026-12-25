// 绑定了家里电脑时，怎样理解各条网络路径收到的拒绝（desktop-home-access/problems-are-named）。
import type { DiagSendOutcome } from '../diagnostics-runtime'

// 接口请求的失败在 reason 里，取文件的在 code 里。
const UNAUTHORIZED: ReadonlySet<unknown> = new Set(['auth-expired', '401'])
const FORBIDDEN: ReadonlySet<unknown> = new Set(['forbidden-host', '403'])
const failureOf = (r: { ok: boolean; reason?: unknown; code?: unknown }): unknown => (r.ok ? null : (r.reason ?? r.code))

// softenRefusal：绑定后 401 与 403 不直接下结论，按断线重试；重试之前的检查会得出真正的原因。
// confirmed 表示刚向家里确认过没有问题：这时的 403 是 dsh 自己的拒绝，保留原因；dsh 自己的 401 仍按断线处理。
export function softenRefusal<T extends { ok: boolean }>(result: T, bound: boolean, confirmed = false): T {
  const failure = failureOf(result)
  const soften = bound && (UNAUTHORIZED.has(failure) || (FORBIDDEN.has(failure) && !confirmed))
  return soften ? { ...result, ...('code' in result ? { code: 'network' } : { reason: 'network' }) } : result
}

// askHome 发一次请求；被拒绝时先向家里确认（需要时会重新登录），确认没有问题就重发一次。
// 401 与 403 都表示请求没有被执行，重发是安全的。没有绑定时 check 为 null。
export async function askHome<T extends { ok: boolean }>(send: () => Promise<T>, check: (() => Promise<boolean>) | null): Promise<T> {
  const first = await send()
  const failure = failureOf(first)
  if (check === null || !(UNAUTHORIZED.has(failure) || FORBIDDEN.has(failure))) return first
  const confirmed = await check()
  return softenRefusal(confirmed ? await send() : first, true, confirmed)
}

export interface CompletedRequest {
  url: string
  statusCode: number
  resourceType: string
}

// pageRefusal 判断远程页面的一次请求是否说明家里拒绝了：会话失效时页面会被转到网关自己的登录页，其他请求得到 401 或 403。
// 返回 null 表示与此无关；page 表示主页面本身打不开。
export function pageRefusal(request: CompletedRequest): 'page' | 'request' | null {
  const main = request.resourceType === 'mainFrame'
  if (main && new URL(request.url).pathname.startsWith('/__gw/')) return 'page'
  if (request.statusCode !== 401 && request.statusCode !== 403) return null
  return main ? 'page' : 'request'
}

// reportOutcome 归类诊断上报的答复；家里因证书、会话或限流拒绝时保留报告，之后还能送达。
export function reportOutcome(status: number, bound: boolean): DiagSendOutcome {
  if (status >= 200 && status < 300) return 'delivered'
  if (status < 400 || status >= 500) return 'failed'
  return bound && [401, 403, 429].includes(status) ? 'failed' : 'rejected'
}
