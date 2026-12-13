/**
 * Electron 像素版集成设置纯逻辑：
 * - 用量请求携带本机 IANA 时区（截断 64 字符）、token 汇总与缓存命中率计算
 * - 密钥条目 0.4.3 kind=external 只读展示判断与删除二次确认
 * - 设备码剪贴板管理器：复制后仅在当前剪贴板仍等于该设备码时清理
 * - 凭据脱敏日志摘要：绝不包含 IM token、密钥值、设备码或连接器 token
 */

export const TIME_ZONE_MAX = 64

export interface UsageTotals {
  input: number
  cacheRead: number
  cacheWrite: number
  output: number
  calls: number
}

export interface SecretItem {
  name: string
  purpose?: string
  kind?: 'stored' | 'external'
  externalStatus?: 'ok' | 'missing' | 'error'
}

export interface ClipboardAdapter {
  readText(): string
  writeText(text: string): void
}

/** 构造携带本机 IANA 时区的 usage / usage-summary 请求参数。 */
export function buildUsagePayload(timeZone?: string, botId?: string): { timeZone: string; botId?: string } {
  const resolved = (timeZone?.trim() || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC').slice(
    0,
    TIME_ZONE_MAX
  )
  return botId ? { botId, timeZone: resolved } : { timeZone: resolved }
}

/** 非法数值（null/NaN/负数/非整数）按 0 计入（对齐 usage-endpoints）。 */
export function safeCount(n: unknown): number {
  return typeof n === 'number' && Number.isInteger(n) && n >= 0 ? n : 0
}

/** 计算总 token、显示输入（含 cacheWrite）与缓存命中率。 */
export function computeUsageMetrics(totals: UsageTotals): {
  totalTokens: number
  shownInput: number
  cacheHitRate: number
} {
  const input = safeCount(totals.input)
  const cacheRead = safeCount(totals.cacheRead)
  const cacheWrite = safeCount(totals.cacheWrite)
  const output = safeCount(totals.output)
  const totalTokens = input + cacheRead + cacheWrite + output
  const shownInput = input + cacheWrite
  const denom = input + cacheWrite + cacheRead
  const cacheHitRate = denom > 0 ? cacheRead / denom : 0
  return { totalTokens, shownInput, cacheHitRate }
}

/** 0.4.3 外部密钥（kind === 'external'）只显示标签与状态，不可在此编辑或删除值。 */
export function isExternalSecretReadOnly(item: SecretItem): boolean {
  return item.kind === 'external'
}

/** 日程/密钥/IM 删除二次确认。 */
export function requireIntegrationConfirm(
  confirmed: boolean
): { ok: true } | { ok: false; reason: 'confirm-required' } {
  return confirmed ? { ok: true } : { ok: false, reason: 'confirm-required' }
}

/** 设备码剪贴板管理：复制设备码，并在流程完成或取消时清理剪贴板（不误清用户后续复制内容）。 */
export class DeviceCodeClipboard {
  private copiedCode: string | null = null

  copy(clipboard: ClipboardAdapter, code: string): void {
    this.copiedCode = code
    clipboard.writeText(code)
  }

  clearIfUnchanged(clipboard: ClipboardAdapter): boolean {
    if (!this.copiedCode) {
      return false
    }
    const target = this.copiedCode
    this.copiedCode = null
    if (clipboard.readText() === target) {
      clipboard.writeText('')
      return true
    }
    return false
  }
}

/** 脱敏日志摘要：绝不包含任何 IM token、密钥值、设备码或连接器凭据。 */
export function formatIntegrationLogSummary(
  area: 'im' | 'schedule' | 'usage' | 'secret' | 'connector',
  op: string,
  ok: boolean
): string {
  return `integration:${area}:${op} ok=${ok}`
}
