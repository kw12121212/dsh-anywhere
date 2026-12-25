/**
 * Electron 像素版主进程离线存储（electron-office-offline → electron-offline-first 存储升级）：
 * 基于 Node 内置 node:sqlite（无原生模块，免 asar 解包与三平台重编译）。
 *
 * 两个库分开存放（state-persistence 的 user-content-separate-from-cache-store）：
 * - 缓存库 pixel-offline.sqlite：读缓存 / 媒体缓存 / 消息索引，损坏时删除重建
 * - 队列库 pixel-send-queue.sqlite：离线发送队列与附件元数据，是用户内容，损坏时改名搁置、绝不删除
 * - 附件字节：userData/pixel-offline-attachments/<sha256(origin)>/<随机名>，0600，与缓存库分开
 *
 * 能力边界：
 * - 按 harness origin 隔离，换源可清除（缓存、队列、附件暂存一并清）
 * - 只缓存白名单只读端点应答，绝不保存 cookie 或任何写操作应答
 * - 页面缓存 128MiB（每会话最近一页置顶保留、其余 LRU）、媒体 256MiB（单条 ≤16MiB）、队列 200 条 / 附件 512MiB 每源
 * - 离线发送队列：离线入队（可带附件）、联网按序补发并复用同一 requestId；在线失败从不自动重发
 * - 两库各按 PRAGMA user_version 逐版迁移；首次升级把旧缓存库里混存的 offline_queue 迁入队列库
 */

import { randomBytes, createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

/** 允许进入离线读缓存的只读端点白名单（绝不含任何写端点）。 */
export const CACHEABLE_READ_ENDPOINTS = new Set([
  'state',
  'chat',
  'room-chat',
  'agent-chat',
  'run-stats',
  'exchange',
  'hello',
  'update-check'
])

export const DEFAULT_MAX_READ_BYTES = 128 * 1024 * 1024
export const DEFAULT_MAX_MEDIA_BYTES = 256 * 1024 * 1024
export const DEFAULT_MAX_QUEUE_SIZE = 200
/** 每源离线附件队列的字节上限。 */
export const DEFAULT_MAX_ATTACHMENT_BYTES = 512 * 1024 * 1024
/** 单条媒体超过此大小根本不写入（返回 false）。 */
export const MAX_MEDIA_ITEM_BYTES = 16 * 1024 * 1024

/** 每条排队消息最多携带的附件数。 */
const MAX_ATTACHMENTS_PER_ITEM = 5
const ATTACHMENT_NAME_MAX_LENGTH = 512
const QUEUE_DB_FILENAME = 'pixel-send-queue.sqlite'
const ATTACHMENTS_DIR_NAME = 'pixel-offline-attachments'
const SCHEMA_VERSION = 1
/** 首页（最近一页）判定的端点：载荷不含 cursor 与 after 的请求视为该会话最近一页。 */
const PINNED_PAGE_ENDPOINTS = new Set(['chat', 'room-chat', 'agent-chat'])

export interface OfflineStoreOptions {
  readonly maxReadBytes?: number
  readonly maxMediaBytes?: number
  readonly maxQueueSize?: number
  readonly maxAttachmentBytes?: number
  /** 队列库路径；缺省为缓存库同目录下的 pixel-send-queue.sqlite。 */
  readonly queueDbPath?: string
  /** 附件字节目录；缺省为缓存库同目录下的 pixel-offline-attachments。 */
  readonly attachmentsDir?: string
}

export interface OfflineUsage {
  readonly readBytes: number
  readonly mediaBytes: number
  readonly totalBytes: number
  readonly messageCount: number
  readonly queueCount: number
  /** 本源离线附件队列的字节合计（不计入 totalBytes）。 */
  readonly attachmentBytes: number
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

/** 排队行的附件元数据（字节在主进程私有目录，渲染层只拿到名称与大小）。 */
export interface QueuedAttachmentMeta {
  readonly kind: 'image' | 'file'
  readonly name: string
  readonly mediaType?: string
  readonly bytes: number
}

/** 入队时随行提交的附件字节。 */
export interface NewQueuedAttachment {
  readonly kind: 'image' | 'file'
  readonly name: string
  readonly mediaType?: string
  readonly data: Uint8Array
}

export type EnqueueSendResult = { readonly ok: true } | { readonly ok: false; readonly reason: 'limit' | 'invalid' }

export interface QueueUsage {
  readonly count: number
  readonly maxCount: number
  readonly attachmentBytes: number
  readonly maxAttachmentBytes: number
}

export interface QueuedSendItem {
  readonly localId: string
  readonly targetId: string
  readonly mode: 'chat' | 'room'
  readonly requestId: string
  readonly text: string
  readonly status: 'queued' | 'sending' | 'failed'
  readonly createdAt: number
  readonly attachments?: readonly QueuedAttachmentMeta[]
}

export type FlushSendResult = 'ok' | 'rejected' | 'disconnected'

type QueueStatus = QueuedSendItem['status']

// 行类型用 type（对象字面量类型）而非 interface：node:sqlite 返回 Record<string, SQLOutputValue>，
// 只有字面量类型才与其足够重叠、可直接断言。
type QueueRow = {
  local_id: string
  target_id: string
  mode: string
  request_id: string
  text: string
  status: string
  created_at: number
}

/** 旧版混存在缓存库里的队列行（多一列 origin）。 */
type LegacyQueueRow = QueueRow & {
  origin: string
}

type AttachmentRow = {
  local_id: string
  idx: number
  kind: string
  name: string
  media_type: string | null
  bytes: number
  stored_name: string
}

const CREATE_CACHE_TABLES = `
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
`

const CREATE_QUEUE_TABLES = `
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
  CREATE TABLE IF NOT EXISTS queue_attachments (
    origin TEXT NOT NULL,
    local_id TEXT NOT NULL,
    idx INTEGER NOT NULL,
    kind TEXT NOT NULL,
    name TEXT NOT NULL,
    media_type TEXT,
    bytes INTEGER NOT NULL,
    stored_name TEXT NOT NULL,
    PRIMARY KEY (origin, local_id, idx)
  );
`

const LEGACY_QUEUE_COLUMNS =
  'origin, local_id, target_id, mode, request_id, text, status, created_at'

/**
 * 首页判定：chat / room-chat / agent-chat 的请求载荷不含 cursor 与 after 时是该会话最近一页（置顶保留）；
 * room 的 after 是 tip 增量刷新、chat 的 cursor 是分段或更早页游标，都不是整页首页。载荷不是 JSON 对象时按首页处理。
 */
export function isPinnedPage(endpoint: string, cacheKey: string): boolean {
  if (!PINNED_PAGE_ENDPOINTS.has(endpoint)) return false
  const colon = cacheKey.indexOf(':')
  if (colon < 0) return true
  try {
    const payload: unknown = JSON.parse(cacheKey.slice(colon + 1))
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return true
    const record = payload as Record<string, unknown>
    return !('cursor' in record) && !('after' in record)
  } catch {
    return true
  }
}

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

/** 用户内容库损坏：库文件连同 -wal/-shm 改名加 .corrupt-<时间戳> 搁置，绝不删除原文件。 */
function quarantineDbFiles(dbPath: string): void {
  const stamp = Date.now()
  for (const suffix of ['', '-wal', '-shm']) {
    const file = `${dbPath}${suffix}`
    if (!existsSync(file)) continue
    try {
      renameSync(file, `${file}.corrupt-${stamp}`)
    } catch {
      // 改名失败也不删除：保留原文件，交给下一次打开重试
    }
  }
}

// 库文件只属当前用户读写（0600）；非 POSIX 文件系统上设置失败不阻断打开。
function chmodPrivate(path: string): void {
  try {
    chmodSync(path, 0o600)
  } catch {
    // 忽略非 POSIX 文件系统权限设置
  }
}

function tableExists(db: DatabaseSync, name: string): boolean {
  const row = db.prepare("SELECT COUNT(*) AS cnt FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) as { cnt: number }
  return row.cnt > 0
}

function hasColumn(db: DatabaseSync, table: string, column: string): boolean {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]
  return columns.some((c) => c.name === column)
}

function userVersion(db: DatabaseSync): number {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number } | undefined
  return row?.user_version ?? 0
}

/** 打开并校验一个库：打不开或 quick_check 不通过返回 null（由调用方决定删除还是搁置）。 */
function openChecked(dbPath: string): DatabaseSync | null {
  try {
    const db = new DatabaseSync(dbPath)
    try {
      const check = db.prepare('PRAGMA quick_check').get() as { quick_check?: string } | undefined
      if (check?.quick_check === 'ok') return db
      db.close()
      return null
    } catch (err) {
      db.close()
      throw err
    }
  } catch {
    return null
  }
}

function normalizeStatus(status: string): QueueStatus {
  return status === 'queued' || status === 'sending' ? status : 'failed'
}

function normalizeMode(mode: string): QueuedSendItem['mode'] {
  return mode === 'room' ? 'room' : 'chat'
}

function normalizeKind(kind: string): 'image' | 'file' {
  return kind === 'file' ? 'file' : 'image'
}

function sha256Hex(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

/**
 * 队列库迁移（逐版、幂等）：v0→v1 建离线队列与附件元数据表。
 */
function migrateQueueDb(db: DatabaseSync): void {
  if (userVersion(db) < 1) {
    db.exec(CREATE_QUEUE_TABLES)
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`)
  }
}

/**
 * 缓存库迁移（逐版、幂等）：v0→v1 建三张缓存表、给 read_cache 加 pinned 列；若旧版把 offline_queue 混存在缓存库里，
 * 先把既有行在一个事务内复制进队列库（INSERT OR IGNORE 保留 localId / requestId / status / createdAt），
 * 提交后再从缓存库 DROP 旧表。任一步失败保留旧表与旧库不删、不阻断打开（下次打开重试）。
 */
function migrateCacheDb(db: DatabaseSync, queueDb: DatabaseSync): void {
  db.exec(CREATE_CACHE_TABLES)
  if (!hasColumn(db, 'read_cache', 'pinned')) {
    db.exec('ALTER TABLE read_cache ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0')
  }
  if (tableExists(db, 'offline_queue')) {
    try {
      const rows = db.prepare(`SELECT ${LEGACY_QUEUE_COLUMNS} FROM offline_queue`).all() as LegacyQueueRow[]
      queueDb.exec('BEGIN')
      try {
        const insert = queueDb.prepare(
          `INSERT OR IGNORE INTO offline_queue (${LEGACY_QUEUE_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        for (const r of rows) {
          insert.run(r.origin, r.local_id, r.target_id, r.mode, r.request_id, r.text, r.status, r.created_at)
        }
        queueDb.exec('COMMIT')
      } catch (err) {
        queueDb.exec('ROLLBACK')
        throw err
      }
      db.exec('DROP TABLE offline_queue')
    } catch {
      // 迁移失败：旧表与旧库原样保留，不阻断打开
    }
  }
  db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`)
}

export class PixelOfflineStore {
  /** 按源的缓存写入代际（仅内存），clearCache 时递增。 */
  private readonly cacheEpochs = new Map<string, number>()
  private readonly cacheDb: DatabaseSync
  private readonly queueDb: DatabaseSync
  private readonly attachmentsDir: string
  private readonly maxReadBytes: number
  private readonly maxMediaBytes: number
  private readonly maxQueueSize: number
  private readonly maxAttachmentBytes: number

  constructor(cacheDb: DatabaseSync, queueDb: DatabaseSync, attachmentsDir: string, options: OfflineStoreOptions = {}) {
    this.cacheDb = cacheDb
    this.queueDb = queueDb
    this.attachmentsDir = attachmentsDir
    this.maxReadBytes = options.maxReadBytes ?? DEFAULT_MAX_READ_BYTES
    this.maxMediaBytes = options.maxMediaBytes ?? DEFAULT_MAX_MEDIA_BYTES
    this.maxQueueSize = options.maxQueueSize ?? DEFAULT_MAX_QUEUE_SIZE
    this.maxAttachmentBytes = options.maxAttachmentBytes ?? DEFAULT_MAX_ATTACHMENT_BYTES
  }

  close(): void {
    this.cacheDb.close()
    this.queueDb.close()
  }

  // ---- 读缓存 / 媒体缓存 / 消息索引（缓存库）----

  /** 写入离线读应答缓存：仅允许白名单只读端点；首页（见 isPinnedPage）置顶，超限时只淘汰非置顶的最旧条目。 */
  putReadCache(origin: string, cacheKey: string, endpoint: string, body: string, now = Date.now(), epoch?: number): boolean {
    if (epoch !== undefined && epoch !== this.cacheWriteToken(origin)) return false
    if (!CACHEABLE_READ_ENDPOINTS.has(endpoint)) return false
    const bytes = Buffer.byteLength(body, 'utf8')
    const pinned = isPinnedPage(endpoint, cacheKey) ? 1 : 0
    this.cacheDb
      .prepare(
        'INSERT OR REPLACE INTO read_cache (origin, cache_key, endpoint, body, bytes, updated_at, pinned) VALUES (?, ?, ?, ?, ?, ?, ?)'
      )
      .run(origin, cacheKey, endpoint, body, bytes, now, pinned)
    this.evictReadCache(origin)
    return true
  }

  getReadCache(origin: string, cacheKey: string): string | null {
    const row = this.cacheDb
      .prepare('SELECT body FROM read_cache WHERE origin = ? AND cache_key = ?')
      .get(origin, cacheKey) as { body: string } | undefined
    return row?.body ?? null
  }

  /** 该源该端点最近写入的一页应答（冷启动先用它显示缓存团队）；无则 null。 */
  latestReadCache(origin: string, endpoint: string): string | null {
    const row = this.cacheDb
      .prepare('SELECT body FROM read_cache WHERE origin = ? AND endpoint = ? ORDER BY updated_at DESC, cache_key ASC LIMIT 1')
      .get(origin, endpoint) as { body: string } | undefined
    return row?.body ?? null
  }

  private evictReadCache(origin: string): void {
    const sumRow = this.cacheDb
      .prepare('SELECT COALESCE(SUM(bytes), 0) AS total FROM read_cache WHERE origin = ?')
      .get(origin) as { total: number }
    let total = sumRow.total
    if (total <= this.maxReadBytes) return
    // 置顶行（每会话最近一页）永不被挤出：只按 updated_at 淘汰非置顶行
    const rows = this.cacheDb
      .prepare('SELECT cache_key, bytes FROM read_cache WHERE origin = ? AND pinned = 0 ORDER BY updated_at ASC, cache_key ASC')
      .all(origin) as { cache_key: string; bytes: number }[]
    const del = this.cacheDb.prepare('DELETE FROM read_cache WHERE origin = ? AND cache_key = ?')
    for (const row of rows) {
      if (total <= this.maxReadBytes) break
      del.run(origin, row.cache_key)
      total -= row.bytes
    }
  }

  /** 写入媒体缓存（独立配额，超限只淘汰最旧媒体且不删刚写入的一条）；单条超过 16MiB 根本不写入，返回 false。 */
  putMedia(origin: string, mediaKey: string, mime: string, data: Uint8Array, now = Date.now(), epoch?: number): boolean {
    if (epoch !== undefined && epoch !== this.cacheWriteToken(origin)) return false
    const bytes = data.byteLength
    if (bytes > MAX_MEDIA_ITEM_BYTES) return false
    this.cacheDb
      .prepare('INSERT OR REPLACE INTO media_cache (origin, media_key, mime, data, bytes, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(origin, mediaKey, mime, data, bytes, now)
    this.evictMediaCache(origin, mediaKey)
    return true
  }

  getMedia(origin: string, mediaKey: string): { mime: string; data: Uint8Array } | null {
    const row = this.cacheDb
      .prepare('SELECT mime, data FROM media_cache WHERE origin = ? AND media_key = ?')
      .get(origin, mediaKey) as { mime: string; data: Uint8Array } | undefined
    return row ? { mime: row.mime, data: new Uint8Array(row.data) } : null
  }

  private evictMediaCache(origin: string, keepKey: string): void {
    const sumRow = this.cacheDb
      .prepare('SELECT COALESCE(SUM(bytes), 0) AS total FROM media_cache WHERE origin = ?')
      .get(origin) as { total: number }
    let total = sumRow.total
    if (total <= this.maxMediaBytes) return
    const rows = this.cacheDb
      .prepare(
        'SELECT media_key, bytes FROM media_cache WHERE origin = ? AND media_key != ? ORDER BY updated_at ASC, media_key ASC'
      )
      .all(origin, keepKey) as { media_key: string; bytes: number }[]
    const del = this.cacheDb.prepare('DELETE FROM media_cache WHERE origin = ? AND media_key = ?')
    for (const row of rows) {
      if (total <= this.maxMediaBytes) break
      del.run(origin, row.media_key)
      total -= row.bytes
    }
  }

  /** 索引聊天消息用于离线搜索。 */
  indexMessages(origin: string, chatId: string, messages: readonly IndexedMessage[], epoch?: number): void {
    if (epoch !== undefined && epoch !== this.cacheWriteToken(origin)) return
    const stmt = this.cacheDb.prepare(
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
    const rows = this.cacheDb
      .prepare(
        'SELECT chat_id, msg_id, text, time FROM message_index WHERE origin = ? AND INSTR(LOWER(text), LOWER(?)) > 0 ORDER BY time DESC LIMIT ?'
      )
      .all(origin, q, limit) as { chat_id: string; msg_id: string; text: string; time: number }[]
    return rows.map((r) => ({ chatId: r.chat_id, msgId: r.msg_id, text: r.text, time: r.time }))
  }

  /** 缓存占用统计：totalBytes 严格等于 readBytes + mediaBytes；附件队列字节单列。 */
  getUsage(origin: string): OfflineUsage {
    const read = (
      this.cacheDb.prepare('SELECT COALESCE(SUM(bytes), 0) AS total FROM read_cache WHERE origin = ?').get(origin) as { total: number }
    ).total
    const media = (
      this.cacheDb.prepare('SELECT COALESCE(SUM(bytes), 0) AS total FROM media_cache WHERE origin = ?').get(origin) as { total: number }
    ).total
    const messageCount = (
      this.cacheDb.prepare('SELECT COUNT(*) AS cnt FROM message_index WHERE origin = ?').get(origin) as { cnt: number }
    ).cnt
    const usage = this.queueUsage(origin)
    return {
      readBytes: read,
      mediaBytes: media,
      totalBytes: read + media,
      messageCount,
      queueCount: usage.count,
      attachmentBytes: usage.attachmentBytes
    }
  }

  /** 该源当前的缓存写入代际：发起读取前取，写入时带上；期间清过缓存或换源，旧代际的写入会被丢弃。 */
  cacheWriteToken(origin: string): number {
    return this.cacheEpochs.get(origin) ?? 0
  }

  /** 清除缓存：只清缓存库三张表（队列库与附件目录不受影响），随后 checkpoint 与 VACUUM 回收空间。 */
  clearCache(origin: string): void {
    this.cacheEpochs.set(origin, (this.cacheEpochs.get(origin) ?? 0) + 1)
    this.cacheDb.prepare('DELETE FROM read_cache WHERE origin = ?').run(origin)
    this.cacheDb.prepare('DELETE FROM media_cache WHERE origin = ?').run(origin)
    this.cacheDb.prepare('DELETE FROM message_index WHERE origin = ?').run(origin)
    try {
      this.cacheDb.exec('PRAGMA wal_checkpoint(TRUNCATE)')
      this.cacheDb.exec('VACUUM')
    } catch {
      // 回收空间失败不影响清除结果
    }
  }

  // ---- 离线发送队列与附件（队列库 + 私有目录）----

  private attachmentDir(origin: string): string {
    return join(this.attachmentsDir, sha256Hex(origin))
  }

  private ensureAttachmentDir(origin: string): string {
    const dir = this.attachmentDir(origin)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    return dir
  }

  private attachmentBytes(origin: string): number {
    return (
      this.queueDb.prepare('SELECT COALESCE(SUM(bytes), 0) AS total FROM queue_attachments WHERE origin = ?').get(origin) as {
        total: number
      }
    ).total
  }

  /** 队列占用：当前源条数与附件字节，连同上限一起返回供页面展示。 */
  queueUsage(origin: string): QueueUsage {
    const count = (
      this.queueDb.prepare('SELECT COUNT(*) AS cnt FROM offline_queue WHERE origin = ?').get(origin) as { cnt: number }
    ).cnt
    return {
      count,
      maxCount: this.maxQueueSize,
      attachmentBytes: this.attachmentBytes(origin),
      maxAttachmentBytes: this.maxAttachmentBytes
    }
  }

  /**
   * 离线发送队列入队：可带 ≤5 个附件。参数不合法返回 invalid；每源条数达上限或附件字节合计超上限返回 limit；
   * 否则把附件字节写入私有目录（0600）并在一个事务里插入排队行与附件元数据。
   */
  enqueueSend(
    origin: string,
    item: Omit<QueuedSendItem, 'status' | 'attachments'>,
    attachments: readonly NewQueuedAttachment[] = []
  ): EnqueueSendResult {
    if (attachments.length > MAX_ATTACHMENTS_PER_ITEM) return { ok: false, reason: 'invalid' }
    let incoming = 0
    for (const att of attachments) {
      if (att.kind !== 'image' && att.kind !== 'file') return { ok: false, reason: 'invalid' }
      if (typeof att.name !== 'string' || att.name.length === 0 || att.name.length > ATTACHMENT_NAME_MAX_LENGTH) {
        return { ok: false, reason: 'invalid' }
      }
      if (!(att.data instanceof Uint8Array) || att.data.byteLength === 0) return { ok: false, reason: 'invalid' }
      incoming += att.data.byteLength
    }
    const count = (
      this.queueDb.prepare('SELECT COUNT(*) AS cnt FROM offline_queue WHERE origin = ?').get(origin) as { cnt: number }
    ).cnt
    if (count >= this.maxQueueSize) return { ok: false, reason: 'limit' }
    if (this.attachmentBytes(origin) + incoming > this.maxAttachmentBytes) return { ok: false, reason: 'limit' }

    const written: { att: NewQueuedAttachment; storedName: string; path: string }[] = []
    if (attachments.length > 0) {
      const dir = this.ensureAttachmentDir(origin)
      for (const att of attachments) {
        const storedName = randomBytes(16).toString('hex')
        const path = join(dir, storedName)
        writeFileSync(path, att.data, { mode: 0o600 })
        chmodPrivate(path)
        written.push({ att, storedName, path })
      }
    }
    try {
      this.queueDb.exec('BEGIN')
      try {
        this.queueDb
          .prepare(
            'INSERT INTO offline_queue (origin, local_id, target_id, mode, request_id, text, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
          )
          .run(origin, item.localId, item.targetId, item.mode, item.requestId, item.text, 'queued', item.createdAt)
        const insertAtt = this.queueDb.prepare(
          'INSERT INTO queue_attachments (origin, local_id, idx, kind, name, media_type, bytes, stored_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
        )
        written.forEach(({ att, storedName }, idx) => {
          insertAtt.run(origin, item.localId, idx, att.kind, att.name, att.mediaType ?? null, att.data.byteLength, storedName)
        })
        this.queueDb.exec('COMMIT')
      } catch (err) {
        this.queueDb.exec('ROLLBACK')
        throw err
      }
    } catch (err) {
      // 事务失败：撤掉刚写入的附件文件，不留暂存
      for (const { path } of written) {
        try {
          unlinkSync(path)
        } catch {
          // 忽略
        }
      }
      throw err
    }
    return { ok: true }
  }

  /** 列出当前源队列（按入队先后）；数据库里的未知 status 按 failed 读出，不改磁盘值。 */
  listQueue(origin: string): readonly QueuedSendItem[] {
    const rows = this.queueDb
      .prepare(
        'SELECT local_id, target_id, mode, request_id, text, status, created_at FROM offline_queue WHERE origin = ? ORDER BY created_at ASC, local_id ASC'
      )
      .all(origin) as QueueRow[]
    const attRows = this.queueDb
      .prepare(
        'SELECT local_id, idx, kind, name, media_type, bytes, stored_name FROM queue_attachments WHERE origin = ? ORDER BY local_id ASC, idx ASC'
      )
      .all(origin) as AttachmentRow[]
    const attachmentsByItem = new Map<string, QueuedAttachmentMeta[]>()
    for (const a of attRows) {
      const list = attachmentsByItem.get(a.local_id) ?? []
      list.push({ kind: normalizeKind(a.kind), name: a.name, mediaType: a.media_type ?? undefined, bytes: a.bytes })
      attachmentsByItem.set(a.local_id, list)
    }
    return rows.map((r) => {
      const attachments = attachmentsByItem.get(r.local_id)
      const base = {
        localId: r.local_id,
        targetId: r.target_id,
        mode: normalizeMode(r.mode),
        requestId: r.request_id,
        text: r.text,
        status: normalizeStatus(r.status),
        createdAt: r.created_at
      }
      return attachments === undefined ? base : { ...base, attachments }
    })
  }

  /** 读出某行第 index 个附件的字节；文件缺失、元数据缺失或越界返回 null。 */
  readAttachment(origin: string, localId: string, index: number): NewQueuedAttachment | null {
    const meta = this.queueDb
      .prepare('SELECT kind, name, media_type, stored_name FROM queue_attachments WHERE origin = ? AND local_id = ? AND idx = ?')
      .get(origin, localId, index) as { kind: string; name: string; media_type: string | null; stored_name: string } | undefined
    if (meta === undefined) return null
    const path = join(this.attachmentDir(origin), meta.stored_name)
    if (!existsSync(path)) return null
    try {
      const data = new Uint8Array(readFileSync(path))
      const kind = normalizeKind(meta.kind)
      return meta.media_type === null ? { kind, name: meta.name, data } : { kind, name: meta.name, mediaType: meta.media_type, data }
    } catch {
      return null
    }
  }

  private deleteAttachmentFiles(origin: string, localId: string): void {
    const metas = this.queueDb
      .prepare('SELECT stored_name FROM queue_attachments WHERE origin = ? AND local_id = ?')
      .all(origin, localId) as { stored_name: string }[]
    for (const meta of metas) {
      try {
        unlinkSync(join(this.attachmentDir(origin), meta.stored_name))
      } catch {
        // 文件已不存在
      }
    }
    this.queueDb.prepare('DELETE FROM queue_attachments WHERE origin = ? AND local_id = ?').run(origin, localId)
  }

  private deleteQueueRow(origin: string, localId: string): void {
    this.queueDb.prepare('DELETE FROM offline_queue WHERE origin = ? AND local_id = ?').run(origin, localId)
  }

  /** 删除排队行及其附件文件：除发送中外都可删（未知状态按未发送处理，与 normalizeStatus 一致）；发送中返回 false 且不删。不存在同样返回 false。 */
  removeQueueItem(origin: string, localId: string): boolean {
    const row = this.queueDb.prepare('SELECT status FROM offline_queue WHERE origin = ? AND local_id = ?').get(origin, localId) as
      | { status: string }
      | undefined
    if (row === undefined || normalizeStatus(row.status) === 'sending') return false
    this.deleteAttachmentFiles(origin, localId)
    this.deleteQueueRow(origin, localId)
    return true
  }

  /** 手动重试：把未发送（failed，含按未发送降级的未知状态）改回 queued；queued / sending 返回 false。 */
  retryQueueItem(origin: string, localId: string): boolean {
    const res = this.queueDb
      .prepare("UPDATE offline_queue SET status = 'queued' WHERE origin = ? AND local_id = ? AND status NOT IN ('queued', 'sending')")
      .run(origin, localId)
    return Number(res.changes) === 1
  }

  /** 清除离线附件队列：只删本源带附件的非发送中行（queued / failed / 未知状态）及其附件文件；sending 行、纯文字行与缓存不受影响。 */
  clearAttachmentQueue(origin: string): { removed: number } {
    const rows = this.queueDb
      .prepare(
        "SELECT local_id FROM offline_queue WHERE origin = ? AND status != 'sending' AND EXISTS (SELECT 1 FROM queue_attachments qa WHERE qa.origin = offline_queue.origin AND qa.local_id = offline_queue.local_id) ORDER BY created_at ASC"
      )
      .all(origin) as { local_id: string }[]
    for (const row of rows) {
      this.deleteAttachmentFiles(origin, row.local_id)
      this.deleteQueueRow(origin, row.local_id)
    }
    return { removed: rows.length }
  }

  /** 换源清除：缓存 + 本源全部队列行 + 附件元数据与文件 + 本源附件子目录。 */
  clearOriginAll(origin: string): void {
    this.clearCache(origin)
    const rows = this.queueDb.prepare('SELECT local_id FROM offline_queue WHERE origin = ?').all(origin) as { local_id: string }[]
    for (const row of rows) this.deleteAttachmentFiles(origin, row.local_id)
    this.queueDb.prepare('DELETE FROM queue_attachments WHERE origin = ?').run(origin)
    this.queueDb.prepare('DELETE FROM offline_queue WHERE origin = ?').run(origin)
    rmSync(this.attachmentDir(origin), { recursive: true, force: true })
  }

  /** 异常退出恢复：上次停在 sending 的条目转为 failed 等用户处理，其余 queued 保持排队。 */
  recoverSendingOnStartup(origin: string): void {
    this.queueDb.prepare("UPDATE offline_queue SET status = 'failed' WHERE origin = ? AND status = 'sending'").run(origin)
  }

  /**
   * 启动恢复（打开队列库并完成迁移后调用一次）：应用在上次补发途中崩溃 / 被杀 / 关闭时，所有源里停在 sending 的行
   * 一律转为 failed——保留行与附件，可手动重试 / 删除，不会被本轮自动补发；queued 行保持排队。事务内完成。
   */
  recoverSendingOnStartupForAllOrigins(): void {
    this.queueDb.exec('BEGIN')
    try {
      this.queueDb.prepare("UPDATE offline_queue SET status = 'failed' WHERE status = 'sending'").run()
      this.queueDb.exec('COMMIT')
    } catch (err) {
      this.queueDb.exec('ROLLBACK')
      throw err
    }
  }

  /**
   * 联网恢复后按序补发当前源的全部 queued 条目（复用同一 requestId）：
   * - ok：从队列移除并删除附件文件
   * - rejected：标为 failed 不再自动重发、保留附件文件等用户处理，继续补发下一条
   * - disconnected：标为 failed 并中止本轮补发，剩余保持 queued
   */
  async flushQueue(
    origin: string,
    sender: (item: QueuedSendItem, readAttachment: (index: number) => NewQueuedAttachment | null) => Promise<FlushSendResult>
  ): Promise<{ sent: number; failed: number }> {
    let sent = 0
    let failed = 0
    const queued = this.listQueue(origin).filter((i) => i.status === 'queued')
    for (const item of queued) {
      this.queueDb.prepare("UPDATE offline_queue SET status = 'sending' WHERE origin = ? AND local_id = ?").run(origin, item.localId)
      const outcome = await sender(item, (index) => this.readAttachment(origin, item.localId, index))
      if (outcome === 'ok') {
        this.deleteAttachmentFiles(origin, item.localId)
        this.deleteQueueRow(origin, item.localId)
        sent += 1
        continue
      }
      this.queueDb.prepare("UPDATE offline_queue SET status = 'failed' WHERE origin = ? AND local_id = ?").run(origin, item.localId)
      failed += 1
      if (outcome !== 'rejected') break
    }
    return { sent, failed }
  }
}

/**
 * 打开离线存储：缓存库打不开或损坏时删除重建（纯缓存，可丢）；队列库打不开或损坏时改名搁置后重建空库（用户内容，绝不删除）。
 * 两库各自迁移（见 migrateCacheDb / migrateQueueDb），互不影响。
 */
export function openOfflineStore(dbPath: string, options: OfflineStoreOptions = {}): PixelOfflineStore {
  mkdirSync(dirname(dbPath), { recursive: true })
  const queueDbPath = options.queueDbPath ?? join(dirname(dbPath), QUEUE_DB_FILENAME)
  const attachmentsDir = options.attachmentsDir ?? join(dirname(dbPath), ATTACHMENTS_DIR_NAME)
  mkdirSync(attachmentsDir, { recursive: true, mode: 0o700 })

  let cacheDb = openChecked(dbPath)
  if (cacheDb === null) {
    removeDbFiles(dbPath)
    cacheDb = new DatabaseSync(dbPath)
  }
  let queueDb = openChecked(queueDbPath)
  if (queueDb === null) {
    // 队列库是用户内容：损坏时改名搁置（绝不删除），再重建空库
    quarantineDbFiles(queueDbPath)
    try {
      queueDb = new DatabaseSync(queueDbPath)
    } catch (err) {
      cacheDb.close()
      throw err
    }
  }
  if (userVersion(queueDb) < SCHEMA_VERSION || !tableExists(queueDb, 'offline_queue') || !tableExists(queueDb, 'queue_attachments')) {
    try {
      migrateQueueDb(queueDb)
    } catch (err) {
      cacheDb.close()
      queueDb.close()
      throw err
    }
  }
  if (userVersion(cacheDb) < SCHEMA_VERSION || !hasColumn(cacheDb, 'read_cache', 'pinned')) {
    migrateCacheDb(cacheDb, queueDb)
  }
  const store = new PixelOfflineStore(cacheDb, queueDb, attachmentsDir, options)
  // 启动恢复：迁移与旧队列复制都完成后、库对外可用之前，把上次补发途中停在 sending 的行转为未发送
  try {
    store.recoverSendingOnStartupForAllOrigins()
  } catch (err) {
    store.close()
    throw err
  }
  chmodPrivate(dbPath)
  chmodPrivate(queueDbPath)
  return store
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
