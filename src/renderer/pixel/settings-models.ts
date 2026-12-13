/**
 * Electron 像素版模型与服务商、能力库设置纯逻辑：
 * - API key 校验（非空、非 NAME=value、无引号、仅可见 ASCII）与脱敏日志（不回显、不落日志）
 * - 0.4.3 provider-detail / provider-save 优先，仅在 provider-detail 返回 bot/not-found + Unknown endpoint 时回退 0.3.10 provider-models-save
 * - 本地路由判定（local-acp-*、local-<已知 CLI>、local-<已知 CLI>@<profileId>）
 * - 能力库名称校验、按严重程度合成能力状态（error > needs-approval > connecting > ready）、删除二次确认
 */

export const PROVIDER_ID_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/
export const CAPABILITY_NAME_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/
export const CAPABILITY_NAME_MAX = 32
export const RESERVED_CAPABILITY_NAMES = new Set(['github', 'mail'])
export const KNOWN_LOCAL_CLIS = new Set([
  'local-claude-code',
  'local-codex-cli',
  'local-gemini-cli',
  'local-opencode',
  'local-antigravity'
])

export type CapabilityState = 'ready' | 'connecting' | 'needs-approval' | 'error'

const SEVERITY: Record<CapabilityState, number> = {
  ready: 0,
  connecting: 1,
  'needs-approval': 2,
  error: 3
}

/** 校验 API key（与上游 providers.js checkKey 对齐）。 */
export function validateApiKey(
  raw: string
): { ok: true; value: string } | { ok: false; reason: 'empty' | 'env-assignment' | 'quotes' | 'non-ascii' } {
  const value = raw.trim()
  if (value.length === 0) {
    return { ok: false, reason: 'empty' }
  }
  if (/^[A-Z][A-Z0-9_]*=/.test(value)) {
    return { ok: false, reason: 'env-assignment' }
  }
  if (/['"`]/.test(value)) {
    return { ok: false, reason: 'quotes' }
  }
  if (!/^[\x21-\x7e]+$/.test(value)) {
    return { ok: false, reason: 'non-ascii' }
  }
  return { ok: true, value }
}

/**
 * 0.4.3 保存链路回退判定：
 * 仅在 provider-detail 返回 bot/not-found 且 message 含 Unknown endpoint 时，回退 0.3.10 provider-models-save。
 */
export function shouldFallbackToLegacyModelsSave(error: {
  code?: string
  message?: string
}): boolean {
  return error.code === 'bot/not-found' && Boolean(error.message?.includes('Unknown endpoint'))
}

/** 判定模型/服务商路由是否为本地 Agent 路由（支持 local-acp-* 与 0.4.3 配置档路由 @<profileId>）。 */
export function isLocalAgentRoute(routeOrRef: string): boolean {
  const providerPart = routeOrRef.split('/')[0] ?? ''
  const baseRoute = providerPart.split('@')[0] ?? ''
  if (baseRoute.startsWith('local-acp-')) {
    return baseRoute.length > 'local-acp-'.length
  }
  return KNOWN_LOCAL_CLIS.has(baseRoute)
}

/** 校验能力名称（小写字母数字连字符、<= 32、非保留名）。 */
export function validateCapabilityName(
  raw: string
): { ok: true; name: string } | { ok: false; reason: 'invalid' | 'too-long' | 'reserved' } {
  const name = raw.trim()
  if (name.length > CAPABILITY_NAME_MAX) {
    return { ok: false, reason: 'too-long' }
  }
  if (!CAPABILITY_NAME_RE.test(name)) {
    return { ok: false, reason: 'invalid' }
  }
  if (RESERVED_CAPABILITY_NAMES.has(name)) {
    return { ok: false, reason: 'reserved' }
  }
  return { ok: true, name }
}

/** 按严重程度合成多个能力（或能力包子项）的聚合状态：error > needs-approval > connecting > ready。 */
export function aggregateCapabilityState(states: readonly CapabilityState[]): CapabilityState {
  let worst: CapabilityState = 'ready'
  for (const s of states) {
    if (SEVERITY[s] > SEVERITY[worst]) {
      worst = s
    }
  }
  return worst
}

/** 不可逆删除（provider-remove / capability-delete）二次确认。 */
export function requireDeleteConfirm(
  confirmed: boolean
): { ok: true } | { ok: false; reason: 'confirm-required' } {
  return confirmed ? { ok: true } : { ok: false, reason: 'confirm-required' }
}

/** 脱敏日志摘要：绝不记录 API key 或密钥引用原文。 */
export function formatProviderLogSummary(
  op: 'key-set' | 'key-clear' | 'save' | 'remove' | 'capability-save' | 'capability-delete',
  targetId: string,
  ok: boolean
): string {
  return `settings:${op} target=${targetId} ok=${ok}`
}
