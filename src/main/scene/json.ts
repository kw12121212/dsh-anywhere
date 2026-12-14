/**
 * 场景逻辑用的 JSON 取值工具。
 *
 * 这些函数不依赖 DOM、Electron API 与 node 模块：主进程与渲染页都可以引用。
 * 类型不符或结构畸形一律按缺失处理（degrade-missing-field：字段缺失不显示且不报错）。
 */

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }

/** 值是普通对象时返回它，否则返回 null。数组不算对象。 */
export function asObject(value: unknown): { [key: string]: unknown } | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as { [key: string]: unknown }) : null
}

/** 值是数组时返回它，否则返回 null。 */
export function asArray(value: unknown): unknown[] | null {
  return Array.isArray(value) ? value : null
}

/** 值是非空字符串时返回它，空白字符串也算缺失。 */
export function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null
}

/** 取数组里的全部字符串元素（空字符串除外）；不是数组时返回空数组。 */
export function stringList(value: unknown): string[] {
  const items = asArray(value)
  if (items === null) return []
  const result: string[] = []
  for (const item of items) {
    if (typeof item === 'string' && item.length > 0) result.push(item)
  }
  return result
}

/** 值是布尔时返回它，否则返回 null。 */
export function asBoolean(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null
}

/** 值是整数时返回它；小数、NaN、字符串数字都按缺失处理。 */
export function asInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) ? value : null
}
