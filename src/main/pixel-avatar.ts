// 玩家化身的本机持久化（pixel-office-player-avatar；delta-tech：state-persistence 的 pixel-avatar-host-isolated）。
// 纯逻辑，不依赖 Electron：按 harness 主机键保存化身的格与所在建筑，文件形态 { "<host>": { cell: { x, y }, roomId } }。
// 缺失、读取错误、JSON 损坏、主机键形态不符、单值非法一律回退 null（当作没有保存状态，不阻断启动）；
// 写入读改写保留其他主机键、只更新当前主机的合法值；mkdir + 0600 临时文件 + rename 原子替换。
// 只读写本机文件，不触发任何 DS-Bot 调用。

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { hostKey } from './pixel-readonly'

export const AVATAR_MAX_COORD = 10000
export const AVATAR_STORE_FILE = 'pixel-avatar.json'

/** 化身保存值：格与所在建筑（室外为 null）。 */
export interface AvatarSaved {
  readonly cell: { readonly x: number; readonly y: number }
  readonly roomId: string | null
}

export interface AvatarStore {
  read(host: string): AvatarSaved | null
  save(host: string, state: AvatarSaved): boolean
}

/** 文件系统抽象：装配处注入 node fs，测试注入内存实现。 */
export interface AvatarFs {
  read(path: string): string | null
  write(path: string, text: string): void
}

const isPlainObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const isCoord = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= AVATAR_MAX_COORD

/** 严格形状：纯对象、恰含 cell{x,y} 与 roomId，坐标为 0..10000 的整数，roomId 为非空字符串或 null。 */
export function validAvatarState(value: unknown): value is AvatarSaved {
  if (!isPlainObject(value) || Object.keys(value).length !== 2 || !('cell' in value) || !('roomId' in value)) return false
  const cell = value.cell
  if (!isPlainObject(cell) || Object.keys(cell).length !== 2 || !('x' in cell) || !('y' in cell)) return false
  if (!isCoord(cell.x) || !isCoord(cell.y)) return false
  const roomId = value.roomId
  return roomId === null || (typeof roomId === 'string' && roomId !== '')
}

/** 读回的 JSON 规范化为主机 → 化身状态：非对象整体回退空；主机键不是「协议//主机[:端口]」的规范形态（hostKey 原样）或值非法的条目丢弃（局部损坏不拖垮其他主机）。 */
export function normalizeAvatarState(value: unknown): Map<string, AvatarSaved> {
  const out = new Map<string, AvatarSaved>()
  if (!isPlainObject(value)) return out
  for (const [host, state] of Object.entries(value)) {
    const key = hostKey(host)
    if (key === null || key !== host || !validAvatarState(state)) continue
    out.set(key, { cell: { x: state.cell.x, y: state.cell.y }, roomId: state.roomId })
  }
  return out
}

const serialize = (all: Map<string, AvatarSaved>): string =>
  JSON.stringify(
    Object.fromEntries(
      [...all]
        .map(([host, state]) => [host, { cell: { x: state.cell.x, y: state.cell.y }, roomId: state.roomId }] as const)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    )
  )

export function createAvatarStoreWith(fs: AvatarFs, path: string): AvatarStore {
  const load = (): Map<string, AvatarSaved> => {
    let text: string | null
    try {
      text = fs.read(path)
    } catch {
      return new Map() // 读取错误：当作没有保存状态
    }
    if (text === null) return new Map()
    try {
      return normalizeAvatarState(JSON.parse(text))
    } catch {
      return new Map() // 损坏：当作没有保存状态
    }
  }
  return {
    read(host) {
      const key = hostKey(host)
      if (key === null) return null
      return load().get(key) ?? null
    },
    save(host, state) {
      const key = hostKey(host)
      if (key === null || !validAvatarState(state)) return false
      const all = load()
      all.set(key, { cell: { x: state.cell.x, y: state.cell.y }, roomId: state.roomId })
      fs.write(path, serialize(all))
      return true
    }
  }
}

/** Node fs 实现：读写 userData/pixel-avatar.json，临时文件加 rename 原子写（state-persistence 的 atomic-tolerant-state-read）。 */
export function createAvatarStore(dir: string): AvatarStore {
  const path = join(dir, AVATAR_STORE_FILE)
  return createAvatarStoreWith(
    {
      read(p) {
        try {
          return readFileSync(p, 'utf8')
        } catch {
          return null // 缺失或无法读取：当作没有保存状态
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
