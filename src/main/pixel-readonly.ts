// 像素办公室只读通道与未读存储（delta-tech：electron-layout-security 的
// dsbot-ipc-generated-whitelist 与 pixel-renderer-preload-separate 两条 MODIFIED、
// state-persistence 的 pixel-unread-host-isolated）。纯逻辑，不依赖 Electron。
//
// 边界：只读、单向、无参数、不触发任何端点调用；写能力一律不得经此暴露。
// payload 在这里按白名单字段构造——凭据与地址不是「过滤掉」而是「从不放入」。

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// 未读已读存储：按 harness 主机（协议+主机+端口）键保存已读聊天 id 集合。
// 文件形态 { "<host>": ["chatId", ...], ... }；缺失、损坏、主机键不符一律回退为空集合。
export interface UnreadStore {
  read(host: string): ReadonlySet<string>
  markRead(host: string, chatId: string): void
}

// 团队数据快照的 payload：按 tech/pixel-endpoints 的 scene-read-fields 顶层键白名单构造。
// 不是黑名单过滤——未登记的顶层键（包括将来服务端新增的、或夹具里混入的凭据与地址）一律不外发。
export const TEAM_FIELD_ALLOWLIST = [
  'revision',
  'readOnly',
  'mainBotId',
  'mainBotIds',
  'bots',
  'rooms',
  'sections',
  'agents',
  'userQuestions',
  'secretRequests',
  'connectorRequests',
  // 以下三个键供审批/写操作卡片读取（electron-office-chat-ops-wiring，已登记进 scene-read-fields）：
  // 邮件发送确认、电脑操作、Bot ask_user 提问卡（state.questions 与 userQuestions 并存，页面各自独立解码）
  'mailRequests',
  'computerLive',
  'questions',
  // 以下三个键供管理表单与聊天命令栏读取（electron-office-manage-core-ui，已登记进 scene-read-fields）：
  // 模型目录（经 state {models: modelsKey} 刷新）、权限预设选项、可释放的私有归档；均为只读
  'models',
  'permissions',
  'privateArchives',
  // 浏览器桌面通道门控（electron-office-manage-tools-ui，已登记进 scene-read-fields）
  'browser',
  // 系统设置只读字段（electron-office-settings-ui，已登记进 scene-read-fields；不含不存在的 state.version；
  // capabilities 经 projectCapabilities 投影脱敏，MCP env/headers 只保留键名，值统一替换为占位）
  'capabilities',
  'capabilityStatuses',
  'im',
  'imStatus',
  'secrets',
  'secretStore',
  'connectors',
  'prefs',
  'views',
  'imageLimits',
  'inbox',
  // live 键并入顶层的合并全量对象（buildScene 的输入形态）
  'work',
  'learning',
  'browserHolds',
  'botTails',
  'inboxLive',
  'notices'
] as const

export const CAPABILITY_SECRET_PLACEHOLDER = '[SET]'

function redactStringMap(raw: unknown): Record<string, string> | unknown {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return raw
  const out: Record<string, string> = {}
  for (const key of Object.keys(raw as Record<string, unknown>)) {
    out[key] = CAPABILITY_SECRET_PLACEHOLDER
  }
  return out
}

function projectCapabilityItem(item: unknown): unknown {
  if (typeof item !== 'object' || item === null || Array.isArray(item)) return item
  const src = item as Record<string, unknown>
  if (!('env' in src) && !('headers' in src)) return src
  const copy: Record<string, unknown> = { ...src }
  if ('env' in copy && copy['env'] !== undefined && copy['env'] !== null) {
    copy['env'] = redactStringMap(copy['env'])
  }
  if ('headers' in copy && copy['headers'] !== undefined && copy['headers'] !== null) {
    copy['headers'] = redactStringMap(copy['headers'])
  }
  return copy
}

// capabilities 脱敏投影：保留结构与键名，MCP 条目的 env / headers 值统一替换为占位，绝不外发明文或落盘离线 sqlite。
export function projectCapabilities(raw: unknown): unknown {
  if (Array.isArray(raw)) {
    return raw.map(projectCapabilityItem)
  }
  if (typeof raw === 'object' && raw !== null) {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (Array.isArray(v)) {
        out[k] = v.map(projectCapabilityItem)
      } else {
        out[k] = projectCapabilityItem(v)
      }
    }
    return out
  }
  return raw
}

export function teamPayload(state: unknown): Record<string, unknown> {
  if (typeof state !== 'object' || state === null || Array.isArray(state)) {
    return {}
  }
  const src = state as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const key of TEAM_FIELD_ALLOWLIST) {
    if (key in src && src[key] !== undefined) {
      out[key] = key === 'capabilities' ? projectCapabilities(src[key]) : src[key]
    }
  }
  return out
}

// 应用内提醒的 payload：只保留 notices-fields-0310 登记的条目字段，其余键（包括混入的凭据）丢弃。
const NOTICE_FIELDS = ['seq', 'time', 'botId', 'name', 'kind', 'sessionId', 'roomId', 'title', 'text'] as const

export function noticePayload(notice: unknown): Record<string, unknown> {
  if (typeof notice !== 'object' || notice === null || Array.isArray(notice)) {
    return {}
  }
  const src = notice as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const key of NOTICE_FIELDS) {
    if (key in src && src[key] !== undefined) {
      out[key] = src[key]
    }
  }
  return out
}

// 订阅注册表：同一监听器重复订阅只保留一份（幂等）；close 只移除自己那一份；
// dispose 清空（页面卸载时由 preload 调用，防监听器随重载累积）。
export interface Subscription {
  close(): void
}

export interface SubscriptionRegistry {
  subscribe(listener: (payload: unknown) => void): Subscription
  listenerCount(): number
  emit(payload: unknown): void
  dispose(): void
}

export function createSubscriptionRegistry(): SubscriptionRegistry {
  const listeners = new Set<(payload: unknown) => void>()
  return {
    subscribe(listener) {
      listeners.add(listener) // Set 语义：同一函数重复订阅不叠加
      let open = true
      return {
        close() {
          if (open) {
            open = false
            listeners.delete(listener)
          }
        }
      }
    },
    listenerCount() {
      return listeners.size
    },
    emit(payload) {
      for (const listener of [...listeners]) {
        listener(payload)
      }
    },
    dispose() {
      listeners.clear()
    }
  }
}

// —— 未读存储（文件实现） ——

// hostKey：主机隔离键。只接受 http/https 绝对地址的「协议//主机[:端口]」，其余返回 null（不落盘）。
export function hostKey(base: string | null | undefined): string | null {
  if (base === undefined || base === null || base === '') {
    return null
  }
  let url: URL
  try {
    url = new URL(base)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return null
  }
  return `${url.protocol}//${url.host}`
}

// normalizeUnread：把读回的 JSON 规范化为主机 → 已读集合；非对象整体回退空，
// 单个键的值不是字符串数组时丢弃该键（局部损坏不拖垮其他主机）。
export function normalizeUnread(value: unknown): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>()
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return out
  }
  for (const [host, ids] of Object.entries(value as Record<string, unknown>)) {
    if (hostKey(host) === null) {
      continue // 主机键形态不符：不采信
    }
    if (!Array.isArray(ids) || !ids.every((id): id is string => typeof id === 'string' && id !== '')) {
      continue
    }
    out.set(host, new Set(ids))
  }
  return out
}

// 文件系统抽象：由装配处注入 fs，测试注入内存实现。
export interface UnreadFs {
  read(path: string): string | null
  write(path: string, text: string): void
}

export function createUnreadStoreWith(fs: UnreadFs, path: string): UnreadStore {
  return {
    read(host) {
      const key = hostKey(host)
      if (key === null) {
        return new Set()
      }
      const text = fs.read(path)
      if (text === null) {
        return new Set()
      }
      let parsed: unknown
      try {
        parsed = JSON.parse(text)
      } catch {
        return new Set() // 损坏：当作没有保存状态
      }
      return normalizeUnread(parsed).get(key) ?? new Set()
    },
    markRead(host, chatId) {
      const key = hostKey(host)
      if (key === null || chatId === '') {
        return
      }
      const text = fs.read(path)
      let parsed: unknown = null
      if (text !== null) {
        try {
          parsed = JSON.parse(text)
        } catch {
          parsed = null
        }
      }
      const all = normalizeUnread(parsed)
      const ids = all.get(key) ?? new Set<string>()
      if (ids.has(chatId)) {
        return // 幂等：已存在时不产生额外写入
      }
      ids.add(chatId)
      all.set(key, ids)
      fs.write(path, JSON.stringify(Object.fromEntries([...all].map(([h, s]) => [h, [...s].sort()]))))
    }
  }
}

// knownChatIds：从当前团队快照提取已知的房间与私聊 id，供 markRead 主进程校验。
export function knownChatIds(state: unknown): ReadonlySet<string> {
  const out = new Set<string>()
  if (typeof state !== 'object' || state === null || Array.isArray(state)) {
    return out
  }
  const src = state as Record<string, unknown>
  for (const field of ['rooms', 'bots'] as const) {
    const list = src[field]
    if (!Array.isArray(list)) {
      continue
    }
    for (const item of list) {
      if (typeof item === 'object' && item !== null && typeof (item as Record<string, unknown>)['id'] === 'string') {
        const id = (item as Record<string, unknown>)['id'] as string
        if (id !== '') {
          out.add(id)
        }
      }
    }
  }
  return out
}

// createUnreadStore：Node fs 实现，临时文件加 rename 原子写（state-persistence 的 atomic-tolerant-state-read）。
export function createUnreadStore(dir: string): UnreadStore {
  const path = join(dir, 'pixel-unread.json')
  return createUnreadStoreWith(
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
