// 已收获 task id 的本机持久化（pixel-town-harvest；delta-tech：state-persistence 的 pixel-harvest-host-isolated）。
// 纯逻辑，不依赖 Electron：按 harness 主机键保存已收获的 task id 与其有效更新时间，文件形态 { "<host>": { "<taskId>": <updatedAt> } }。
// 只存 task id 与数字 updatedAt，不含任务标题、目标、正文、结果、备注、cookie 或令牌。
// 缺失、读取错误、JSON 损坏、主机键形态不符、单条值非法一律按空回退（不阻断启动、不清除其他主机或其他状态）；
// 写入读改写保留其他主机键、只更新当前主机的合法值；mkdir + 0600 临时文件 + rename 原子替换。
// 读取与标记时以注入的 now 淘汰 updatedAt 距当前满 30 天的记录。只读写本机文件，不触发任何 DS-Bot 调用，不写日志或诊断。

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { codepointCompare } from './scene/spec'
import type { HarvestMark } from './pixel-channels'
import { hostKey } from './pixel-readonly'

export const HARVEST_MAX_ID_LENGTH = 512
/** 本机已收获标记的保留时长（毫秒）：now - updatedAt >= 30 天即淘汰；与渲染层 farm-harvest.ts 的 HARVEST_KEEP_MS 同口径。 */
export const HARVEST_KEEP_MS = 30 * 86400000
export const HARVEST_STORE_FILE = 'pixel-harvest.json'

export interface HarvestStore {
  /** 当前主机仍在保留期内的已收获 task id，码点升序；非法主机键或没有记录时为空数组。 */
  list(host: string, now: number): string[]
  /** 标记一株已收获：非法 id / updatedAt、非法主机键或已过保留期（now - updatedAt 满 30 天）返回 false 且不写文件。 */
  mark(host: string, mark: HarvestMark, now: number): boolean
}

/** 文件系统抽象：装配处注入 node fs，测试注入内存实现。 */
export interface HarvestFs {
  read(path: string): string | null
  write(path: string, text: string): void
}

const isPlainObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** task id：非空字符串且不超过 512 字符。 */
export function validHarvestId(value: unknown): value is string {
  return typeof value === 'string' && value !== '' && value.length <= HARVEST_MAX_ID_LENGTH
}

/** updatedAt：非负有限整数（epoch 毫秒）。 */
export function validHarvestUpdatedAt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

/** 严格形状：纯对象、恰含 id 与 updatedAt。 */
export function validHarvestMark(value: unknown): value is HarvestMark {
  if (!isPlainObject(value) || Object.keys(value).length !== 2 || !('id' in value) || !('updatedAt' in value)) return false
  return validHarvestId(value.id) && validHarvestUpdatedAt(value.updatedAt)
}

/** 某一主机记录的规范化：非对象整体为空；id 非法或 updatedAt 非法的条目丢弃；并淘汰 now - updatedAt >= 30 天的条目（局部损坏不拖垮其他条目）。 */
export function normalizeHarvestHost(value: unknown, now: number): Map<string, number> {
  const out = new Map<string, number>()
  if (!isPlainObject(value)) return out
  for (const [id, updatedAt] of Object.entries(value)) {
    if (!validHarvestId(id) || !validHarvestUpdatedAt(updatedAt)) continue
    if (now - updatedAt >= HARVEST_KEEP_MS) continue
    out.set(id, updatedAt)
  }
  return out
}

/** 整个文件的规范化：主机 → 记录。非对象整体为空；主机键不是「协议//主机[:端口]」的规范形态（hostKey 原样）或记录非对象的主机丢弃；淘汰后为空的主机不保留。 */
export function normalizeHarvestState(value: unknown, now: number): Map<string, Map<string, number>> {
  const out = new Map<string, Map<string, number>>()
  if (!isPlainObject(value)) return out
  for (const [host, marks] of Object.entries(value)) {
    const key = hostKey(host)
    if (key === null || key !== host) continue
    const hostMarks = normalizeHarvestHost(marks, now)
    if (hostMarks.size > 0) out.set(key, hostMarks)
  }
  return out
}

const byKey = (a: readonly [string, unknown], b: readonly [string, unknown]): number => codepointCompare(a[0], b[0])

/** 序列化：主机键与 task id 都按码点序，便于稳定比对。 */
const serialize = (all: Map<string, Map<string, number>>): string =>
  JSON.stringify(
    Object.fromEntries(
      [...all]
        .sort(byKey)
        .map(([host, marks]) => [host, Object.fromEntries([...marks].sort(byKey))] as const)
    )
  )

export function createHarvestStoreWith(fs: HarvestFs, path: string): HarvestStore {
  const load = (now: number): Map<string, Map<string, number>> => {
    let text: string | null
    try {
      text = fs.read(path)
    } catch {
      return new Map() // 读取错误：当作没有记录
    }
    if (text === null) return new Map() // 缺失：当作没有记录
    try {
      return normalizeHarvestState(JSON.parse(text), now)
    } catch {
      return new Map() // 损坏：当作没有记录
    }
  }
  return {
    list(host, now) {
      const key = hostKey(host)
      if (key === null) return []
      const marks = load(now).get(key)
      return marks === undefined ? [] : [...marks.keys()].sort(codepointCompare)
    },
    mark(host, mark, now) {
      const key = hostKey(host)
      if (key === null || !validHarvestMark(mark)) return false
      // 已过保留期的标记不写：写进去下一次读取也会被淘汰（now - updatedAt >= 30 天）
      if (now - mark.updatedAt >= HARVEST_KEEP_MS) return false
      const all = load(now)
      const marks = all.get(key) ?? new Map<string, number>()
      marks.set(mark.id, mark.updatedAt)
      all.set(key, marks)
      fs.write(path, serialize(all))
      return true
    }
  }
}

/** Node fs 实现：读写 userData/pixel-harvest.json，临时文件加 rename 原子写（state-persistence 的 atomic-tolerant-state-read）。 */
export function createHarvestStore(dir: string): HarvestStore {
  const path = join(dir, HARVEST_STORE_FILE)
  return createHarvestStoreWith(
    {
      read(p) {
        try {
          return readFileSync(p, 'utf8')
        } catch {
          return null // 缺失或无法读取：当作没有记录
        }
      },
      write(p, text) {
        mkdirSync(dir, { recursive: true })
        const tmp = `${p}.tmp`
        writeFileSync(tmp, text, { mode: 0o600 })
        renameSync(tmp, p)
      }
    },
    path
  )
}
