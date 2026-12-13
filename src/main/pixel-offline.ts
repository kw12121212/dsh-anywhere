/**
 * Electron 像素版主进程离线存储（electron-office-offline）：
 * 基于 Node 内置 node:sqlite（无原生模块，免 asar 解包与三平台重编译）。
 *
 * 能力边界（对齐 windows-app 离线规格）：
 * - 按 harness origin 隔离，换源可清除，损坏自动删除重建
 * - 只缓存白名单只读端点应答，绝不保存 cookie 或任何写操作应答
 * - 媒体缓存独立配额与 LRU 淘汰，不影响读缓存
 * - 离线消息检索（仅当前源）
 * - 缓存占用统计与清除（清除缓存不影响离线发送队列）
 * - 离线发送队列：离线入队、联网按序补发并复用同一 requestId；在线失败从不自动重发
 */

import { chmodSync, existsSync, mkdirSync, unlinkSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

/** 允许进入离线读缓存的只读端点白名单（绝不含任何写端点）。 */
export const CACHEABLE_READ_ENDPOINTS = new Set([
  'state',
  'chat',
  'room-chat',
  'run-stats',
  'exchange',
  'hello',
  'update-check'
])

export interface OfflineStoreOptions {
  readonly maxReadBytes?: number
  readonly maxMediaBytes?: number
  readonly maxQueueSize?: number
}

export interface OfflineUsage {
  readonly readBytes: number
  readonly mediaBytes: number
  readonly totalBytes: number
  readonly messageCount: number
  readonly queueCount: number
}

export interface IndexedMessage {
  readonly msgId: string
  readonly text: string
  readonly time: number
}

export interface SearchHit {
  readonly chatId: string
  readonly msgId: string
  readonly text: string
  readonly time: number
}

export interface QueuedSendItem {
  readonly localId: string
  readonly targetId: string
  readonly mode: 'chat' | 'room'
  readonly requestId: string
  readonly text: string
  readonly status: 'queued' | 'sending' | 'failed'
  readonly createdAt: number
}

export type FlushSendResult = 'ok' | 'rejected' | 'disconnected'

const DEFAULT_MAX_READ_BYTES = 32 * 1024 * 1024
const DEFAULT_MAX_MEDIA_BYTES = 64 * 1024 * 1024
const DEFAULT_MAX_QUEUE_SIZE = 100

function removeDbFiles(dbPath: string): void {
  for (const suffix of ['', '-wal', '-shm']) {
    const file = `${dbPath}${suffix}`
    if (existsSync(file)) {
      try {
        unlinkSync(file)
      } catch {
        // 忽略清理失败
      }
    }
  }
}

function initSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS read_cache (
      origin TEXT NOT NULL,
      cache_key TEXT NOT NULL,
      endpoint TEXT NOT NULL,
      body TEXT NOT NULL,
      bytes INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (origin, cache_key)
    );
    CREATE TABLE IF NOT EXISTS media_cache (
      origin TEXT NOT NULL,
      media_key TEXT NOT NULL,
      mime TEXT NOT NULL,
      data BLOB NOT NULL,
      bytes INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (origin, media_key)
    );
    CREATE TABLE IF NOT EXISTS message_index (
      origin TEXT NOT NULL,
      chat_id TEXT NOT NULL,
      msg_id TEXT NOT NULL,
      text TEXT NOT NULL,
      time INTEGER NOT NULL,
      PRIMARY KEY (origin, chat_id, msg_id)
    );
    CREATE TABLE IF NOT EXISTS offline_queue (
      origin TEXT NOT NULL,
      local_id TEXT NOT NULL,
      target_id TEXT NOT NULL,
      mode TEXT NOT NULL,
      request_id TEXT NOT NULL,
      text TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (origin, local_id)
    );
  `)
}

export class PixelOfflineStore {
  private readonly db: DatabaseSync
  private readonly maxReadBytes: number
  private readonly maxMediaBytes: number
  private readonly maxQueueSize: number

  constructor(db: DatabaseSync, options: OfflineStoreOptions = {}) {
    this.db = db
    this.maxReadBytes = options.maxReadBytes ?? DEFAULT_MAX_READ_BYTES
    this.maxMediaBytes = options.maxMediaBytes ?? DEFAULT_MAX_MEDIA_BYTES
    this.maxQueueSize = options.maxQueueSize ?? DEFAULT_MAX_QUEUE_SIZE
  }

  close(): void {
    this.db.close()
  }

  /** 写入离线读应答缓存：仅允许白名单只读端点，超限时按 updated_at 淘汰最旧条目。 */
  putReadCache(origin: string, cacheKey: string, endpoint: string, body: string, now = Date.now()): boolean {
    if (!CACHEABLE_READ_ENDPOINTS.has(endpoint)) return false
    const bytes = Buffer.byteLength(body, 'utf8')
    this.db
      .prepare(
        'INSERT OR REPLACE INTO read_cache (origin, cache_key, endpoint, body, bytes, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .run(origin, cacheKey, endpoint, body, bytes, now)
    this.evictReadCache(origin)
    return true
  }

  getReadCache(origin: string, cacheKey: string): string | null {
    const row = this.db
      .prepare('SELECT body FROM read_cache WHERE origin = ? AND cache_key = ?')
      .get(origin, cacheKey) as { body: string } | undefined
    return row?.body ?? null
  }

  private evictReadCache(origin: string): void {
    const sumRow = this.db.prepare('SELECT COALESCE(SUM(bytes), 0) AS total FROM read_cache WHERE origin = ?').get(origin) as {
      total: number
    }
    let total = sumRow.total
    if (total <= this.maxReadBytes) return
    const rows = this.db
      .prepare('SELECT cache_key, bytes FROM read_cache WHERE origin = ? ORDER BY updated_at ASC, cache_key ASC')
      .all(origin) as { cache_key: string; bytes: number }[]
    const del = this.db.prepare('DELETE FROM read_cache WHERE origin = ? AND cache_key = ?')
    for (const row of rows) {
      if (total <= this.maxReadBytes) break
      del.run(origin, row.cache_key)
      total -= row.bytes
    }
  }

  /** 写入媒体缓存（独立配额，超限只淘汰最旧媒体，不影响读缓存）。 */
  putMedia(origin: string, mediaKey: string, mime: string, data: Uint8Array, now = Date.now()): void {
    const bytes = data.byteLength
    this.db
      .prepare('INSERT OR REPLACE INTO media_cache (origin, media_key, mime, data, bytes, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(origin, mediaKey, mime, data, bytes, now)
    this.evictMediaCache(origin)
  }

  getMedia(origin: string, mediaKey: string): { mime: string; data: Uint8Array } | null {
    const row = this.db
      .prepare('SELECT mime, data FROM media_cache WHERE origin = ? AND media_key = ?')
      .get(origin, mediaKey) as { mime: string; data: Uint8Array } | undefined
    return row ? { mime: row.mime, data: new Uint8Array(row.data) } : null
  }

  private evictMediaCache(origin: string): void {
    const sumRow = this.db.prepare('SELECT COALESCE(SUM(bytes), 0) AS total FROM media_cache WHERE origin = ?').get(origin) as {
      total: number
    }
    let total = sumRow.total
    if (total <= this.maxMediaBytes) return
    const rows = this.db
      .prepare('SELECT media_key, bytes FROM media_cache WHERE origin = ? ORDER BY updated_at ASC, media_key ASC')
      .all(origin) as { media_key: string; bytes: number }[]
    const del = this.db.prepare('DELETE FROM media_cache WHERE origin = ? AND media_key = ?')
    for (const row of rows) {
      if (total <= this.maxMediaBytes) break
      del.run(origin, row.media_key)
      total -= row.bytes
    }
  }

  /** 索引聊天消息用于离线搜索。 */
  indexMessages(origin: string, chatId: string, messages: readonly IndexedMessage[]): void {
    const stmt = this.db.prepare(
      'INSERT OR REPLACE INTO message_index (origin, chat_id, msg_id, text, time) VALUES (?, ?, ?, ?, ?)'
    )
    for (const msg of messages) {
      if (msg.text.trim().length === 0) continue
      stmt.run(origin, chatId, msg.msgId, msg.text, msg.time)
    }
  }

  searchMessages(origin: string, query: string, limit = 50): readonly SearchHit[] {
    const q = query.trim()
    if (q.length === 0) return []
    const rows = this.db
      .prepare(
        'SELECT chat_id, msg_id, text, time FROM message_index WHERE origin = ? AND INSTR(LOWER(text), LOWER(?)) > 0 ORDER BY time DESC LIMIT ?'
      )
      .all(origin, q, limit) as { chat_id: string; msg_id: string; text: string; time: number }[]
    return rows.map((r) => ({ chatId: r.chat_id, msgId: r.msg_id, text: r.text, time: r.time }))
  }

  /** 缓存占用统计。 */
  getUsage(origin: string): OfflineUsage {
    const read = (
      this.db.prepare('SELECT COALESCE(SUM(bytes), 0) AS total FROM read_cache WHERE origin = ?').get(origin) as { total: number }
    ).total
    const media = (
      this.db.prepare('SELECT COALESCE(SUM(bytes), 0) AS total FROM media_cache WHERE origin = ?').get(origin) as { total: number }
    ).total
    const messageCount = (
      this.db.prepare('SELECT COUNT(*) AS cnt FROM message_index WHERE origin = ?').get(origin) as { cnt: number }
    ).cnt
    const queueCount = (
      this.db.prepare('SELECT COUNT(*) AS cnt FROM offline_queue WHERE origin = ?').get(origin) as { cnt: number }
    ).cnt
    return { readBytes: read, mediaBytes: media, totalBytes: read + media, messageCount, queueCount }
  }

  /** 清除缓存：清空读缓存、媒体缓存与消息索引，保留离线发送队列不受影响。 */
  clearCache(origin: string): void {
    this.db.prepare('DELETE FROM read_cache WHERE origin = ?').run(origin)
    this.db.prepare('DELETE FROM media_cache WHERE origin = ?').run(origin)
    this.db.prepare('DELETE FROM message_index WHERE origin = ?').run(origin)
  }

  /** 换源清除：清除指定源的全部缓存与队列。 */
  clearOriginAll(origin: string): void {
    this.clearCache(origin)
    this.db.prepare('DELETE FROM offline_queue WHERE origin = ?').run(origin)
  }

  /** 离线发送队列入队（超容量上限返回 false）。 */
  enqueueSend(origin: string, item: Omit<QueuedSendItem, 'status'>): boolean {
    const count = (
      this.db.prepare('SELECT COUNT(*) AS cnt FROM offline_queue WHERE origin = ?').get(origin) as { cnt: number }
    ).cnt
    if (count >= this.maxQueueSize) return false
    this.db
      .prepare(
        'INSERT OR REPLACE INTO offline_queue (origin, local_id, target_id, mode, request_id, text, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run(origin, item.localId, item.targetId, item.mode, item.requestId, item.text, 'queued', item.createdAt)
    return true
  }

  listQueue(origin: string): readonly QueuedSendItem[] {
    const rows = this.db
      .prepare(
        'SELECT local_id, target_id, mode, request_id, text, status, created_at FROM offline_queue WHERE origin = ? ORDER BY created_at ASC, local_id ASC'
      )
      .all(origin) as {
      local_id: string
      target_id: string
      mode: 'chat' | 'room'
      request_id: string
      text: string
      status: 'queued' | 'sending' | 'failed'
      created_at: number
    }[]
    return rows.map((r) => ({
      localId: r.local_id,
      targetId: r.target_id,
      mode: r.mode,
      requestId: r.request_id,
      text: r.text,
      status: r.status,
      createdAt: r.created_at
    }))
  }

  removeQueueItem(origin: string, localId: string): void {
    this.db.prepare('DELETE FROM offline_queue WHERE origin = ? AND local_id = ?').run(origin, localId)
  }

  /** 异常退出恢复：上次停在 sending 的条目转为 failed 等用户处理，其余 queued 保持排队。 */
  recoverSendingOnStartup(origin: string): void {
    this.db.prepare("UPDATE offline_queue SET status = 'failed' WHERE origin = ? AND status = 'sending'").run(origin)
  }

  /**
   * 联网恢复后按序补发当前源的全部 queued 条目（复用同一 requestId）：
   * - ok：从队列移除
   * - rejected：标为 failed 不再自动重发，继续补发下一条
   * - disconnected：标为 failed 并中止本轮补发，剩余保持 queued
   */
  async flushQueue(origin: string, sender: (item: QueuedSendItem) => Promise<FlushSendResult>): Promise<{ sent: number; failed: number }> {
    let sent = 0
    let failed = 0
    const queued = this.listQueue(origin).filter((i) => i.status === 'queued')
    for (const item of queued) {
      this.db.prepare("UPDATE offline_queue SET status = 'sending' WHERE origin = ? AND local_id = ?").run(origin, item.localId)
      const outcome = await sender(item)
      if (outcome === 'ok') {
        this.removeQueueItem(origin, item.localId)
        sent += 1
      } else if (outcome === 'rejected') {
        this.db.prepare("UPDATE offline_queue SET status = 'failed' WHERE origin = ? AND local_id = ?").run(origin, item.localId)
        failed += 1
      } else {
        this.db.prepare("UPDATE offline_queue SET status = 'failed' WHERE origin = ? AND local_id = ?").run(origin, item.localId)
        failed += 1
        break
      }
    }
    return { sent, failed }
  }
}

/** 打开离线库；若文件损坏（打开或 quick_check 失败），自动删除损坏文件并重建空库。 */
export function openOfflineStore(dbPath: string, options: OfflineStoreOptions = {}): PixelOfflineStore {
  mkdirSync(dirname(dbPath), { recursive: true })
  const openFresh = (): DatabaseSync => {
    const db = new DatabaseSync(dbPath)
    initSchema(db)
    chmodPrivate(dbPath)
    return db
  }
  try {
    const db = new DatabaseSync(dbPath)
    const check = db.prepare('PRAGMA quick_check').get() as { quick_check?: string } | undefined
    if (check?.quick_check !== 'ok') {
      db.close()
      removeDbFiles(dbPath)
      return new PixelOfflineStore(openFresh(), options)
    }
    initSchema(db)
    chmodPrivate(dbPath)
    return new PixelOfflineStore(db, options)
  } catch {
    removeDbFiles(dbPath)
    return new PixelOfflineStore(openFresh(), options)
  }
}

// 库文件只属当前用户读写（0600）；非 POSIX 文件系统上设置失败不阻断打开。
function chmodPrivate(dbPath: string): void {
  try {
    chmodSync(dbPath, 0o600)
  } catch {
    // 忽略非 POSIX 文件系统权限设置
  }
}

/**
 * 从 chat / room-chat 应答里取可检索的消息（供离线消息索引）：只取 user/bot 行的非空正文；
 * 事件行与系统行不入索引。字段与页面解码一致（id/messageId、kind/role、text、time/at）。
 */
export function chatMessagesOf(page: unknown): IndexedMessage[] {
  if (typeof page !== 'object' || page === null) return []
  const items = (page as { items?: unknown }).items
  if (!Array.isArray(items)) return []
  const out: IndexedMessage[] = []
  for (const raw of items) {
    if (typeof raw !== 'object' || raw === null) continue
    const item = raw as Record<string, unknown>
    const kind = typeof item['kind'] === 'string' ? item['kind'] : typeof item['role'] === 'string' ? item['role'] : 'bot'
    if (kind !== 'user' && kind !== 'bot') continue
    const msgId = typeof item['id'] === 'string' ? item['id'] : typeof item['messageId'] === 'string' ? item['messageId'] : null
    const text = typeof item['text'] === 'string' ? item['text'] : ''
    if (msgId === null || msgId === '' || text.trim().length === 0) continue
    const time = typeof item['time'] === 'number' && Number.isFinite(item['time']) ? item['time'] : typeof item['at'] === 'number' && Number.isFinite(item['at']) ? item['at'] : 0
    out.push({ msgId, text, time })
  }
  return out
}
