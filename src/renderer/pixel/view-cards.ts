/**
 * Electron 像素版 show_view 卡片纯逻辑（electron-office-view-cards）：
 * 解析并校验 deep-view 0.1.2 组件树（8 KB 上限、嵌套深度限额、18 种合法段类型），
 * 校验不通过、超限或未知段类型一律降级为只读摘要且不抛错。
 */

export const MAX_VIEW_BYTES = 8192
export const MAX_VIEW_DEPTH = 12
export const MAX_LAYOUT_CHILDREN = 16

export const KNOWN_VIEW_TYPES = new Set([
  'stack',
  'row',
  'text',
  'metric',
  'table',
  'chart',
  'progress',
  'callout',
  'sources',
  'html',
  'slider',
  'number',
  'choice',
  'toggle',
  'options',
  'confirm',
  'form',
  'submit'
])

export interface ViewNode {
  readonly type: string
  readonly [key: string]: unknown
}

export type ViewValidationResult =
  | { readonly ok: true; readonly root: ViewNode }
  | { readonly ok: false; readonly reason: string; readonly summary: string }

function asObj(v: unknown): Record<string, unknown> | null {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null
}

function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length
}

function extractSummary(raw: unknown): string {
  const obj = asObj(raw)
  if (obj === null) return ''
  for (const key of ['summary', 'title', 'text', 'label']) {
    if (typeof obj[key] === 'string' && (obj[key] as string).trim().length > 0) {
      return (obj[key] as string).trim().slice(0, 200)
    }
  }
  return ''
}

function validateNode(raw: unknown, depth: number): string | null {
  if (depth > MAX_VIEW_DEPTH) return 'depth-exceeded'
  const obj = asObj(raw)
  if (obj === null) return 'not-an-object'
  const type = obj.type
  if (typeof type !== 'string' || !KNOWN_VIEW_TYPES.has(type)) return 'unknown-type'
  if (type === 'stack' || type === 'row') {
    const children = obj.children
    if (!Array.isArray(children) || children.length === 0 || children.length > MAX_LAYOUT_CHILDREN) {
      return 'invalid-children'
    }
    for (const child of children) {
      const err = validateNode(child, depth + 1)
      if (err !== null) return err
    }
  }
  if (type === 'chart') {
    if (!Array.isArray(obj.categories) || !Array.isArray(obj.series) || obj.series.length === 0) {
      return 'invalid-chart'
    }
  }
  if (type === 'table') {
    if (!Array.isArray(obj.columns) || !Array.isArray(obj.rows)) {
      return 'invalid-table'
    }
  }
  return null
}

/** 解析并校验 deep-view 0.1.2 组件树；失败返回降级摘要而不抛错。 */
export function validateViewTree(raw: unknown): ViewValidationResult {
  let serialized = ''
  try {
    serialized = JSON.stringify(raw) ?? ''
  } catch {
    return { ok: false, reason: 'unserializable', summary: '' }
  }
  if (utf8Bytes(serialized) > MAX_VIEW_BYTES) {
    return { ok: false, reason: 'size-exceeded', summary: extractSummary(raw) }
  }
  const err = validateNode(raw, 0)
  if (err !== null) {
    return { ok: false, reason: err, summary: extractSummary(raw) }
  }
  return { ok: true, root: raw as ViewNode }
}

/** 计算图表柱状/折线归一化比例（0..100）。 */
export function normalizeSeries(values: readonly unknown[]): readonly number[] {
  const nums = values.map((v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0))
  const max = Math.max(1, ...nums.map((n) => Math.abs(n)))
  return nums.map((n) => Math.round((Math.max(0, n) / max) * 100))
}
