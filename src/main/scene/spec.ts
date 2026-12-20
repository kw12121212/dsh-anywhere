/**
 * 场景规格的读取与取参（tech/pixel-scene 的 scene-spec-single-source）。
 *
 * 场景逻辑的唯一真相源是 testdata/pixel-office/scene-spec.json：实现只读其中的规则 id 与参数，
 * 不把规格参数硬编码成实现内的常量。文件由调用方读入后交给 parseSceneSpec，本模块不读文件系统，
 * 因此不依赖 DOM、Electron API 与 node 模块。
 */

import { asArray, asObject, nonEmptyString } from './json'

export const SCENE_SPEC_PARTITION_NAMES = [
  'ambient',
  'conflict',
  'degrade',
  'interaction',
  'layout',
  'model',
  'pathfinding',
  'scale',
  'serialization',
  'states',
  'visiting'
] as const

export type SceneSpecPartitionName = (typeof SCENE_SPEC_PARTITION_NAMES)[number]

/** 规格里的一条规则：id、说明与参数（参数值只含整数与字符串常量）。 */
export interface SceneRule {
  readonly id: string
  readonly statement: string
  readonly params: Readonly<Record<string, unknown>>
}

/** 规格缺失、结构畸形或参数取值与实现不符时抛出。 */
export class SceneSpecError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SceneSpecError'
  }
}

export interface SceneSpec {
  /** 十一个分区各自的规则，保持规格文件里的顺序。 */
  readonly partitions: Readonly<Record<string, readonly SceneRule[]>>
  /** 取一条规则；分区或规则不存在时抛错。 */
  rule(partition: string, id: string): SceneRule
  /** 取字符串参数。 */
  string(partition: string, id: string, param: string): string
  /** 取整数参数。 */
  int(partition: string, id: string, param: string): number
  /** 取列表参数：逗号分隔的字符串或字符串数组，去掉空白项。 */
  list(partition: string, id: string, param: string): readonly string[]
  /** 断言字符串参数等于实现支持的取值，不等则抛错：规格把取值改成实现没跟上是硬失败，不静默降级。 */
  assertSupported(partition: string, id: string, param: string, expected: string): void
}

/**
 * 码点字典序比较（serialization-codepoint-order）：按 Unicode 码点逐字符比较，等价于 UTF-8 字节序；
 * 不使用区域敏感比较或规范等价比较。 JavaScript 字符串按 UTF-16 存储，代理对会让码元序偏离码点序，
 * 所以逐码点迭代而不是直接比较码元。
 */
export function codepointCompare(a: string, b: string): number {
  const left = a[Symbol.iterator]()
  const right = b[Symbol.iterator]()
  for (;;) {
    const x = left.next()
    const y = right.next()
    if (x.done || y.done) {
      if (x.done && y.done) return 0
      return x.done ? -1 : 1
    }
    if (x.value !== y.value) return (x.value.codePointAt(0) ?? 0) - (y.value.codePointAt(0) ?? 0)
  }
}

/** 去掉空字符串、去重后按码点字典序升序。 */
export function sortedDistinct(values: Iterable<string>): string[] {
  const seen = new Set<string>()
  for (const value of values) {
    if (value.length > 0) seen.add(value)
  }
  return [...seen].sort(codepointCompare)
}

/** 按码点字典序升序的副本。 */
export function byCodepoint(values: readonly string[]): string[] {
  return [...values].sort(codepointCompare)
}

function partitionOf(spec: SceneSpec, partition: string): readonly SceneRule[] {
  const rules = spec.partitions[partition]
  if (rules === undefined) throw new SceneSpecError(`场景规格缺少分区 ${partition}`)
  return rules
}

/** 解析场景规格 JSON 文本：十一个分区必须齐备，每条规则必须带非空字符串 id。 */
export function parseSceneSpec(raw: string): SceneSpec {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new SceneSpecError(`场景规格不是合法 JSON：${error instanceof Error ? error.message : String(error)}`)
  }
  const root = asObject(parsed)
  const partitionsValue = root === null ? null : asObject(root.partitions)
  if (partitionsValue === null) throw new SceneSpecError('场景规格缺少 partitions 对象')

  const partitions: Record<string, readonly SceneRule[]> = {}
  for (const name of Object.keys(partitionsValue)) {
    const body = asObject(partitionsValue[name])
    const rulesValue = body === null ? null : asArray(body.rules)
    if (rulesValue === null) throw new SceneSpecError(`场景规格分区 ${name} 缺少 rules 数组`)
    const rules: SceneRule[] = []
    const ids = new Set<string>()
    for (const item of rulesValue) {
      const rule = asObject(item)
      const id = rule === null ? null : nonEmptyString(rule.id)
      if (rule === null || id === null) throw new SceneSpecError(`场景规格分区 ${name} 里有规则缺 id 或 id 不是非空字符串`)
      if (ids.has(id)) throw new SceneSpecError(`场景规格分区 ${name} 里规则 id 重复：${id}`)
      ids.add(id)
      const statement = nonEmptyString(rule.statement)
      const params = asObject(rule.params)
      rules.push({ id, statement: statement ?? '', params: params ?? {} })
    }
    partitions[name] = rules
  }
  for (const name of SCENE_SPEC_PARTITION_NAMES) {
    if (partitions[name] === undefined) throw new SceneSpecError(`场景规格缺少分区 ${name}`)
  }

  const lookup = new Map<string, SceneRule>()
  for (const name of Object.keys(partitions)) {
    for (const rule of partitions[name]) lookup.set(`${name}/${rule.id}`, rule)
  }

  const spec: SceneSpec = {
    partitions,
    rule(partition: string, id: string): SceneRule {
      partitionOf(spec, partition)
      const rule = lookup.get(`${partition}/${id}`)
      if (rule === undefined) throw new SceneSpecError(`场景规格分区 ${partition} 缺少规则 ${id}`)
      return rule
    },
    string(partition, id, param): string {
      const value = nonEmptyString(spec.rule(partition, id).params[param])
      if (value === null) throw new SceneSpecError(`场景规格规则 ${id} 的参数 ${param} 缺失或不是非空字符串`)
      return value
    },
    int(partition, id, param): number {
      const value = spec.rule(partition, id).params[param]
      if (typeof value !== 'number' || !Number.isInteger(value)) {
        throw new SceneSpecError(`场景规格规则 ${id} 的参数 ${param} 缺失或不是整数`)
      }
      return value
    },
    list(partition, id, param): readonly string[] {
      const value = spec.rule(partition, id).params[param]
      if (typeof value === 'string') return value.split(',').map((item) => item.trim()).filter((item) => item.length > 0)
      if (Array.isArray(value)) {
        return value.filter((item): item is string => typeof item === 'string').map((item) => item.trim()).filter((item) => item.length > 0)
      }
      throw new SceneSpecError(`场景规格规则 ${id} 的参数 ${param} 缺失或不是字符串与字符串数组`)
    },
    assertSupported(partition, id, param, expected): void {
      const actual = spec.string(partition, id, param)
      if (actual !== expected) throw new SceneSpecError(`场景规格规则 ${id} 的参数 ${param} 取值为 ${actual}，实现只支持 ${expected}`)
    }
  }
  return spec
}
