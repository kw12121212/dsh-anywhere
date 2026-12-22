// 绑定了家里电脑时，怎样理解各条网络路径收到的拒绝（desktop-home-access/problems-are-named）。
import type { DiagSendOutcome } from '../diagnostics-runtime'

// softenRefusal：绑定后 401 与 403 不直接下结论，按断线重试；重试之前的检查会得出真正的原因。
export function softenRefusal<T extends { ok: boolean }>(result: T, bound: boolean): T {
  const reason = result.ok ? null : (result as { reason?: unknown }).reason
  return bound && (reason === 'auth-expired' || reason === 'forbidden-host') ? { ...result, reason: 'network' } : result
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
