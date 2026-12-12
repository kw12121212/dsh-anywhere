/**
 * Electron 像素版写操作与审批卡片纯逻辑（electron-office-write-approvals）：
 * - 密钥请求按 delivery 区分输入形态（vault 密码框 / ref 与 file 多行原样提交），answerPending 改写为 pending
 * - imWithheld 提问卡只读呈现，不显示作答控件
 * - 错误文案脱敏：剥离 token/cookie/bearer 等凭据与原始密钥值
 */

export type SecretDelivery = 'vault' | 'ref' | 'file'

export interface SecretRequestItem {
  readonly id: string
  readonly name: string
  readonly purpose: string
  readonly delivery: SecretDelivery
  readonly status: string
}

export interface QuestionCardItem {
  readonly id: string
  readonly sessionId: string
  readonly question: string
  readonly options: readonly string[]
  readonly imWithheldReason: string | null
}

export interface ToolApprovalItem {
  readonly id: string
  readonly tool: string
  readonly reason: string
  readonly answerable: boolean
}

function asObj(v: unknown): Record<string, unknown> | null {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null
}

function asStr(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null
}

/** 解码密钥请求：answerPending=true 时按 0.4.7 规则将 status 改写为 pending（degrade-secret-requests）。 */
export function decodeSecretRequest(raw: unknown): SecretRequestItem | null {
  const obj = asObj(raw)
  const id = asStr(obj?.id)
  const name = asStr(obj?.name)
  if (obj === null || id === null || name === null) return null
  const rawDelivery = asStr(obj.delivery)
  const delivery: SecretDelivery = rawDelivery === 'ref' || rawDelivery === 'file' ? rawDelivery : 'vault'
  const status = obj.answerPending === true ? 'pending' : (asStr(obj.status) ?? 'pending')
  return { id, name, purpose: asStr(obj.purpose) ?? '', delivery, status }
}

/** 解码 Bot 提问卡：提取 imWithheld.reason（degrade-im-withheld）。 */
export function decodeQuestionCard(raw: unknown, sessionId: string): QuestionCardItem | null {
  const obj = asObj(raw)
  const id = asStr(obj?.id)
  const question = asStr(obj?.question)
  if (obj === null || id === null || question === null) return null
  const options = Array.isArray(obj.options)
    ? obj.options.map((o) => asStr(asObj(o)?.label)).filter((l): l is string => l !== null)
    : []
  const withheld = asObj(obj.imWithheld)
  const imWithheldReason = asStr(withheld?.reason)
  return { id, sessionId, question, options, imWithheldReason }
}

export function decodeToolApproval(raw: unknown): ToolApprovalItem | null {
  const obj = asObj(raw)
  const id = asStr(obj?.id)
  if (obj === null || id === null) return null
  return {
    id,
    tool: asStr(obj.tool) ?? 'tool',
    reason: asStr(obj.reason) ?? '',
    answerable: obj.answerable !== false
  }
}

/** 脱敏错误文案：确保不含密钥值、token 参数或 Bearer 凭据。 */
export function sanitizeApprovalError(raw: string, secretValue?: string): string {
  let out = raw
  if (secretValue && secretValue.length > 0) {
    out = out.split(secretValue).join('[redacted]')
  }
  out = out.replace(/([?&](?:token|key|secret|auth)=)[^&\s]+/gi, '$1[redacted]')
  out = out.replace(/(Bearer\s+)\S+/gi, '$1[redacted]')
  return out
}
