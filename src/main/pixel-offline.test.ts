import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { chatMessagesOf, MAX_MEDIA_ITEM_BYTES, openOfflineStore } from './pixel-offline'

const dirs: string[] = []
function tempDb(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-offline-'))
  dirs.push(dir)
  return join(dir, 'pixel-offline.db')
}
const queuePathOf = (dbPath: string): string => join(dirname(dbPath), 'pixel-send-queue.sqlite')
const ORIGIN = 'https://a.example'
const OTHER = 'https://b.example'

function attachment(bytes: number, kind: 'image' | 'file' = 'image') {
  const data = new Uint8Array(bytes)
  for (let i = 0; i < bytes; i += 1) data[i] = (i * 7 + bytes) % 251
  return { kind, name: `file-${bytes}.bin`, mediaType: 'application/octet-stream', data }
}

afterEach(() => {
  while (dirs.length > 0) {
    rmSync(dirs.pop()!, { recursive: true, force: true })
  }
})

describe('PixelOfflineStore（electron-office-offline → offline-first 存储升级）', () => {
  it('按源隔离、只缓存白名单只读端点、拒绝写端点、超限按时间淘汰', () => {
    const store = openOfflineStore(tempDb(), { maxReadBytes: 20 })
    expect(store.putReadCache(ORIGIN, 'k1', 'send', '{"ok":true}')).toBe(false)
    expect(store.putReadCache(ORIGIN, 'k1', 'state', '1234567890', 100)).toBe(true)
    expect(store.putReadCache(ORIGIN, 'k2', 'chat', 'abcdefghij', 200)).toBe(true)
    expect(store.putReadCache(OTHER, 'k1', 'state', 'other-origin', 150)).toBe(true)

    // 触发淘汰：a.example 总计 30 > 20，淘汰最旧且非置顶的 k1（k2 是聊天首页，置顶保留）
    expect(store.putReadCache(ORIGIN, 'k3', 'room-chat', 'zzzzzzzzzz', 300)).toBe(true)
    expect(store.getReadCache(ORIGIN, 'k1')).toBeNull()
    expect(store.getReadCache(ORIGIN, 'k2')).toBe('abcdefghij')
    expect(store.getReadCache(OTHER, 'k1')).toBe('other-origin')
    store.close()
  })

  it('媒体缓存独立淘汰不影响读缓存；清除缓存保留离线发送队列；换源清除全部', () => {
    const store = openOfflineStore(tempDb(), { maxMediaBytes: 10 })
    store.putReadCache(ORIGIN, 'r1', 'chat', 'keep-me', 100)
    store.putMedia(ORIGIN, 'm1', 'image/png', new Uint8Array([1, 2, 3, 4, 5, 6]), 100)
    store.putMedia(ORIGIN, 'm2', 'image/png', new Uint8Array([7, 8, 9, 10, 11, 12]), 200)
    expect(store.getMedia(ORIGIN, 'm1')).toBeNull()
    expect(store.getMedia(ORIGIN, 'm2')?.data.byteLength).toBe(6)
    expect(store.getReadCache(ORIGIN, 'r1')).toBe('keep-me')

    store.enqueueSend(ORIGIN, {
      localId: 'l1',
      targetId: 'bot-1',
      mode: 'chat',
      requestId: 'req-1',
      text: 'queued msg',
      createdAt: 100
    })
    expect(store.getUsage(ORIGIN).totalBytes).toBeGreaterThan(0)
    store.clearCache(ORIGIN)
    expect(store.getUsage(ORIGIN).totalBytes).toBe(0)
    expect(store.listQueue(ORIGIN)).toHaveLength(1)

    store.clearOriginAll(ORIGIN)
    expect(store.listQueue(ORIGIN)).toHaveLength(0)
    store.close()
  })

  it('离线消息搜索按源隔离，离线发送队列按序补发复用 requestId 且处理拒绝与断线', async () => {
    const store = openOfflineStore(tempDb(), { maxQueueSize: 3 })
    store.indexMessages(ORIGIN, 'room-1', [
      { msgId: '1', text: 'deploy pixel office', time: 100 },
      { msgId: '2', text: 'hello world', time: 200 }
    ])
    store.indexMessages(OTHER, 'room-1', [{ msgId: '3', text: 'deploy secret', time: 300 }])

    const hits = store.searchMessages(ORIGIN, 'DEPLOY')
    expect(hits).toHaveLength(1)
    expect(hits[0]?.msgId).toBe('1')

    const item = (localId: string, requestId: string, text: string, createdAt: number) => ({
      localId,
      targetId: 'r1',
      mode: 'room' as const,
      requestId,
      text,
      createdAt
    })
    expect(store.enqueueSend(ORIGIN, item('q1', 'req-1', 'first', 1))).toEqual({ ok: true })
    expect(store.enqueueSend(ORIGIN, item('q2', 'req-2', 'second', 2))).toEqual({ ok: true })
    expect(store.enqueueSend(ORIGIN, item('q3', 'req-3', 'third', 3))).toEqual({ ok: true })
    expect(store.enqueueSend(ORIGIN, item('q4', 'req-4', 'full', 4))).toEqual({ ok: false, reason: 'limit' })

    const seenReqIds: string[] = []
    const res = await store.flushQueue(ORIGIN, async (queued) => {
      seenReqIds.push(queued.requestId)
      if (queued.localId === 'q1') return 'ok'
      if (queued.localId === 'q2') return 'rejected'
      return 'disconnected'
    })
    expect(seenReqIds).toEqual(['req-1', 'req-2', 'req-3'])
    expect(res).toEqual({ sent: 1, failed: 2 })
    expect(store.listQueue(ORIGIN).map((i) => `${i.localId}:${i.status}`)).toEqual(['q2:failed', 'q3:failed'])
    store.close()
  })

  it('数据库文件损坏时自动删除并重建空库', () => {
    const dbPath = tempDb()
    writeFileSync(dbPath, 'not a valid sqlite file!!!', 'utf8')
    const store = openOfflineStore(dbPath)
    expect(store.getUsage(ORIGIN).totalBytes).toBe(0)
    expect(store.putReadCache(ORIGIN, 'k1', 'state', '{}')).toBe(true)
    store.close()
  })

  it('迁移保留旧队列并拆库', () => {
    const dbPath = tempDb()
    // 旧版单库：缓存三表（无 pinned 列）+ 混存的 offline_queue，user_version=0
    const old = new DatabaseSync(dbPath)
    old.exec(`
      CREATE TABLE read_cache (origin TEXT NOT NULL, cache_key TEXT NOT NULL, endpoint TEXT NOT NULL, body TEXT NOT NULL, bytes INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (origin, cache_key));
      CREATE TABLE media_cache (origin TEXT NOT NULL, media_key TEXT NOT NULL, mime TEXT NOT NULL, data BLOB NOT NULL, bytes INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (origin, media_key));
      CREATE TABLE message_index (origin TEXT NOT NULL, chat_id TEXT NOT NULL, msg_id TEXT NOT NULL, text TEXT NOT NULL, time INTEGER NOT NULL, PRIMARY KEY (origin, chat_id, msg_id));
      CREATE TABLE offline_queue (origin TEXT NOT NULL, local_id TEXT NOT NULL, target_id TEXT NOT NULL, mode TEXT NOT NULL, request_id TEXT NOT NULL, text TEXT NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (origin, local_id));
    `)
    old
      .prepare('INSERT INTO offline_queue (origin, local_id, target_id, mode, request_id, text, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(ORIGIN, 'legacy-1', 'bot-1', 'chat', 'req-legacy-1', 'legacy queued', 'queued', 5)
    old
      .prepare('INSERT INTO offline_queue (origin, local_id, target_id, mode, request_id, text, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(OTHER, 'legacy-2', 'room-1', 'room', 'req-legacy-2', 'legacy failed', 'failed', 6)
    old
      .prepare('INSERT INTO read_cache (origin, cache_key, endpoint, body, bytes, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(ORIGIN, 'state:{}', 'state', '{"bots":[]}', 11, 1)
    old.close()

    const store = openOfflineStore(dbPath)
    // 旧队列行进入独立的队列库，localId / requestId / status / createdAt 原样保留
    expect(store.listQueue(ORIGIN)).toEqual([
      { localId: 'legacy-1', targetId: 'bot-1', mode: 'chat', requestId: 'req-legacy-1', text: 'legacy queued', status: 'queued', createdAt: 5 }
    ])
    expect(store.listQueue(OTHER).map((i) => `${i.localId}:${i.status}`)).toEqual(['legacy-2:failed'])
    expect(existsSync(queuePathOf(dbPath))).toBe(true)
    // 缓存库里的缓存不受影响；旧表已删、pinned 列已加、版本已记
    expect(store.getReadCache(ORIGIN, 'state:{}')).toBe('{"bots":[]}')
    const cache = new DatabaseSync(dbPath)
    expect(cache.prepare("SELECT COUNT(*) AS cnt FROM sqlite_master WHERE type = 'table' AND name = 'offline_queue'").get()).toEqual({ cnt: 0 })
    expect((cache.prepare('PRAGMA table_info(read_cache)').all() as { name: string }[]).map((c) => c.name)).toContain('pinned')
    expect(cache.prepare('PRAGMA user_version').get()).toEqual({ user_version: 1 })
    cache.close()
    expect(new DatabaseSync(queuePathOf(dbPath)).prepare('PRAGMA user_version').get()).toEqual({ user_version: 1 })
    // 重复打开幂等：迁移不重做、队列不重复
    store.close()
    const again = openOfflineStore(dbPath)
    expect(again.listQueue(ORIGIN)).toHaveLength(1)
    expect(again.queueUsage(ORIGIN).count).toBe(1)
    again.close()
  })

  it('页面最近一页置顶与配额', () => {
    const store = openOfflineStore(tempDb(), { maxReadBytes: 100 })
    const home = 'chat:{"botId":"b1"}'
    const roomHome = 'room-chat:{"roomId":"r1"}'
    const roomTip = 'room-chat:{"roomId":"r1","after":{"seq":9}}'
    const chatEarlier = 'chat:{"botId":"b1","cursor":{"part":0,"beforeSeq":40}}'
    expect(store.putReadCache(ORIGIN, home, 'chat', 'a'.repeat(60), 100)).toBe(true)
    expect(store.putReadCache(ORIGIN, roomHome, 'room-chat', 'b'.repeat(30), 200)).toBe(true)
    // tip 增量刷新与更早页不是首页：不置顶，超限时先被淘汰
    expect(store.putReadCache(ORIGIN, roomTip, 'room-chat', 'c'.repeat(20), 300)).toBe(true)
    expect(store.getReadCache(ORIGIN, roomTip)).toBeNull()
    expect(store.getReadCache(ORIGIN, home)).toBe('a'.repeat(60))
    expect(store.getReadCache(ORIGIN, roomHome)).toBe('b'.repeat(30))
    expect(store.putReadCache(ORIGIN, chatEarlier, 'chat', 'x'.repeat(70), 400)).toBe(true)
    expect(store.getReadCache(ORIGIN, chatEarlier)).toBeNull()
    // 置顶行超过配额也不互相挤出
    expect(store.putReadCache(ORIGIN, 'agent-chat:{"agentId":"a1"}', 'agent-chat', 'd'.repeat(60), 500)).toBe(true)
    expect(store.getReadCache(ORIGIN, 'agent-chat:{"agentId":"a1"}')).toBe('d'.repeat(60))
    expect(store.getReadCache(ORIGIN, home)).toBe('a'.repeat(60))
    expect(store.getReadCache(ORIGIN, roomHome)).toBe('b'.repeat(30))
    // 非会话端点从不置顶：一旦超限就被淘汰
    expect(store.putReadCache(ORIGIN, 'state:{}', 'state', 'e'.repeat(60), 600)).toBe(true)
    expect(store.getReadCache(ORIGIN, 'state:{}')).toBeNull()
    expect(store.getUsage(ORIGIN).readBytes).toBe(150)
    store.close()
  })

  it('媒体单条超过16MiB不保存', () => {
    const store = openOfflineStore(tempDb())
    const tooBig = new Uint8Array(MAX_MEDIA_ITEM_BYTES + 1)
    expect(store.putMedia(ORIGIN, 'too-big', 'image/png', tooBig)).toBe(false)
    expect(store.getMedia(ORIGIN, 'too-big')).toBeNull()
    expect(store.getUsage(ORIGIN).mediaBytes).toBe(0)
    const exact = new Uint8Array(MAX_MEDIA_ITEM_BYTES)
    expect(store.putMedia(ORIGIN, 'exact', 'image/png', exact)).toBe(true)
    expect(store.getMedia(ORIGIN, 'exact')?.data.byteLength).toBe(16 * 1024 * 1024)
    // 其它条目不受超限条目影响
    expect(store.putMedia(ORIGIN, 'small', 'image/png', new Uint8Array([1, 2, 3]))).toBe(true)
    expect(store.getMedia(ORIGIN, 'small')?.data).toEqual(new Uint8Array([1, 2, 3]))
    store.close()
  })

  // 本用例做 200 次逐条 sqlite 事务落盘的 enqueueSend，再加几份小附件写入：空载约 0.9–4.8s，机器争用下曾实测 22429ms
  // （2026-12-27 主仓回归 Test timed out in 15000ms，超过默认 15s）。它断言的是队列 / 附件的上限逻辑，不测耗时；名字里的 512MiB
  // 只是默认上限的断言值，并不写 512MiB 数据。所以只给这一条显式 60s 预算；默认 testTimeout 与其余用例不动。
  it('队列200条与附件512MiB上限', { timeout: 60_000 }, () => {
    const store = openOfflineStore(tempDb())
    const usage = store.queueUsage(ORIGIN)
    expect(usage.maxCount).toBe(200)
    expect(usage.maxAttachmentBytes).toBe(512 * 1024 * 1024)
    expect(usage.count).toBe(0)
    const item = (localId: string, createdAt: number) => ({ localId, targetId: 'bot-1', mode: 'chat' as const, requestId: `req-${localId}`, text: `msg ${localId}`, createdAt })
    for (let i = 0; i < 200; i += 1) {
      expect(store.enqueueSend(ORIGIN, item(`q${i}`, i))).toEqual({ ok: true })
    }
    expect(store.enqueueSend(ORIGIN, item('q200', 200))).toEqual({ ok: false, reason: 'limit' })
    expect(store.listQueue(ORIGIN)).toHaveLength(200)
    expect(store.queueUsage(ORIGIN).count).toBe(200)
    store.close()

    // 附件字节上限：本源既有附件字节 + 新附件 > 上限即拒绝；恰等于上限允许（用小配额验证同一逻辑）
    const small = openOfflineStore(tempDb(), { maxAttachmentBytes: 1000 })
    const withAtt = (localId: string, bytes: number) => ({ item: item(localId, 1), att: attachment(bytes) })
    const first = withAtt('a1', 600)
    expect(small.enqueueSend(ORIGIN, first.item, [first.att])).toEqual({ ok: true })
    const second = withAtt('a2', 500)
    expect(small.enqueueSend(ORIGIN, second.item, [second.att])).toEqual({ ok: false, reason: 'limit' })
    expect(small.listQueue(ORIGIN)).toHaveLength(1)
    const third = withAtt('a3', 400)
    expect(small.enqueueSend(ORIGIN, third.item, [third.att])).toEqual({ ok: true })
    expect(small.queueUsage(ORIGIN)).toEqual({ count: 2, maxCount: 200, attachmentBytes: 1000, maxAttachmentBytes: 1000 })
    // 另一个源各有独立配额
    expect(small.enqueueSend(OTHER, { ...third.item, localId: 'b1' }, [attachment(1000)])).toEqual({ ok: true })
    expect(small.queueUsage(OTHER).attachmentBytes).toBe(1000)
    // 非法附件：超过 5 个、kind 非法、name 空、data 空
    const many = Array.from({ length: 6 }, (_, i) => attachment(1 + i))
    expect(small.enqueueSend(ORIGIN, item('bad1', 2), many)).toEqual({ ok: false, reason: 'invalid' })
    expect(small.enqueueSend(ORIGIN, item('bad2', 2), [{ ...attachment(3), kind: 'video' as unknown as 'image' }])).toEqual({ ok: false, reason: 'invalid' })
    expect(small.enqueueSend(ORIGIN, item('bad3', 2), [{ ...attachment(3), name: '' }])).toEqual({ ok: false, reason: 'invalid' })
    expect(small.enqueueSend(ORIGIN, item('bad4', 2), [{ ...attachment(3), data: new Uint8Array(0) }])).toEqual({ ok: false, reason: 'invalid' })
    expect(small.listQueue(ORIGIN).map((i) => i.localId)).toEqual(['a1', 'a3'])
    small.close()
  })

  it('清除缓存不动队列与附件', () => {
    const store = openOfflineStore(tempDb())
    const att = attachment(32)
    store.putReadCache(ORIGIN, 'chat:{"botId":"b1"}', 'chat', '{"items":[]}', 100)
    store.putMedia(ORIGIN, 'm1', 'image/png', new Uint8Array(8), 100)
    store.enqueueSend(ORIGIN, { localId: 'l1', targetId: 'b1', mode: 'chat', requestId: 'r1', text: 'with attachment', createdAt: 1 }, [att])
    store.enqueueSend(ORIGIN, { localId: 'l2', targetId: 'b1', mode: 'chat', requestId: 'r2', text: 'text only', createdAt: 2 })

    store.clearCache(ORIGIN)
    const usage = store.getUsage(ORIGIN)
    expect(usage.readBytes).toBe(0)
    expect(usage.mediaBytes).toBe(0)
    expect(usage.totalBytes).toBe(0)
    expect(usage.queueCount).toBe(2)
    expect(usage.attachmentBytes).toBe(32)
    expect(store.listQueue(ORIGIN).map((i) => i.localId)).toEqual(['l1', 'l2'])
    expect(store.readAttachment(ORIGIN, 'l1', 0)?.data).toEqual(att.data)
    expect(store.readAttachment(ORIGIN, 'l2', 0)).toBeNull()
    expect(store.getReadCache(ORIGIN, 'chat:{"botId":"b1"}')).toBeNull()
    store.close()
  })

  it('重复 localId 入队失败：同源同 localId 带附件二次入队抛错，原队列行与附件元数据不变、不新增孤儿文件；换新 localId 正常', () => {
    const dbPath = tempDb()
    const store = openOfflineStore(dbPath)
    const origin = ORIGIN
    const attDir = join(dirname(dbPath), 'pixel-offline-attachments')
    const item = (localId: string, text: string, createdAt: number) => ({ localId, targetId: 'b1', mode: 'chat' as const, requestId: `req-${localId}`, text, createdAt })
    const first = attachment(16)
    const second = attachment(24)

    // 首次入队：一条队列行 + 两个附件
    expect(store.enqueueSend(origin, item('dup-1', 'original', 1), [first, second])).toEqual({ ok: true })
    const filesAfterFirst = readdirSync(join(attDir)).flatMap((d) => readdirSync(join(attDir, d)))
    expect(filesAfterFirst).toHaveLength(2)
    const usageAfterFirst = store.queueUsage(origin)
    expect(usageAfterFirst.count).toBe(1)
    expect(usageAfterFirst.attachmentBytes).toBe(16 + 24)

    // 同源同 localId 再入队（带另一个附件）：INSERT OR REPLACE 会静默覆盖旧行并遗留旧附件引用；普通 INSERT 触发主键冲突 → 事务回滚 → 刚写的附件文件撤掉 → 抛错
    const intruder = attachment(8)
    expect(() => store.enqueueSend(origin, item('dup-1', 'silently replaced', 2), [intruder])).toThrow()

    // 原队列行与附件元数据不变
    const queue = store.listQueue(origin)
    expect(queue).toHaveLength(1)
    expect(queue[0]!.localId).toBe('dup-1')
    expect(queue[0]!.text).toBe('original')
    expect(queue[0]!.requestId).toBe('req-dup-1')
    expect((queue[0]!.attachments ?? []).map((a) => a.bytes)).toEqual([16, 24])
    expect(store.readAttachment(origin, 'dup-1', 0)?.data).toEqual(first.data)
    expect(store.readAttachment(origin, 'dup-1', 1)?.data).toEqual(second.data)
    expect(store.queueUsage(origin)).toEqual(usageAfterFirst)

    // 附件目录不新增孤儿文件（回滚后刚写入的那个文件已撤掉）
    const filesAfterDup = readdirSync(join(attDir)).flatMap((d) => readdirSync(join(attDir, d)))
    expect(filesAfterDup).toHaveLength(2)
    expect([...filesAfterDup].sort()).toEqual([...filesAfterFirst].sort())

    // 再入队新 localId 正常
    expect(store.enqueueSend(origin, item('dup-2', 'next', 3), [attachment(8)])).toEqual({ ok: true })
    expect(store.listQueue(origin).map((i) => i.localId)).toEqual(['dup-1', 'dup-2'])
    store.close()
  })

  it('清除附件队列跳过发送中', async () => {
    const dbPath = tempDb()
    const store = openOfflineStore(dbPath)
    const item = (localId: string, createdAt: number) => ({ localId, targetId: 'b1', mode: 'chat' as const, requestId: `r-${localId}`, text: localId, createdAt })
    store.enqueueSend(ORIGIN, item('l1', 1), [attachment(10)])
    store.enqueueSend(ORIGIN, item('l2', 2))
    store.enqueueSend(ORIGIN, item('l3', 3), [attachment(10), attachment(20, 'file')])
    // 把 l3 置为发送中（补发中途的状态）
    const raw = new DatabaseSync(queuePathOf(dbPath))
    raw.prepare("UPDATE offline_queue SET status = 'sending' WHERE local_id = 'l3'").run()
    raw.close()

    expect(store.clearAttachmentQueue(ORIGIN)).toEqual({ removed: 1 })
    expect(store.listQueue(ORIGIN).map((i) => `${i.localId}:${i.status}`)).toEqual(['l2:queued', 'l3:sending'])
    // 发送中那一行的附件文件还在，补发仍能读到；被清那一行的文件已删
    expect(store.readAttachment(ORIGIN, 'l3', 1)?.data.byteLength).toBe(20)
    expect(store.readAttachment(ORIGIN, 'l1', 0)).toBeNull()
    expect(store.queueUsage(ORIGIN).attachmentBytes).toBe(30)

    // 发送中的行不允许手动删除；失败的行可重试，重试后回到排队
    expect(store.removeQueueItem(ORIGIN, 'l3')).toBe(false)
    expect(store.retryQueueItem(ORIGIN, 'l2')).toBe(false)
    const res = await store.flushQueue(ORIGIN, async (queued) => (queued.localId === 'l2' ? 'rejected' : 'ok'))
    // 补发只领取排队行：发送中的 l3 不会被再次领取，停在 sending 等重启恢复
    expect(res).toEqual({ sent: 0, failed: 1 })
    expect(store.listQueue(ORIGIN).map((i) => `${i.localId}:${i.status}`)).toEqual(['l2:failed', 'l3:sending'])
    expect(store.retryQueueItem(ORIGIN, 'l2')).toBe(true)
    expect(store.listQueue(ORIGIN).map((i) => `${i.localId}:${i.status}`)).toEqual(['l2:queued', 'l3:sending'])
    expect(store.retryQueueItem(ORIGIN, 'l2')).toBe(false)
    expect(store.removeQueueItem(ORIGIN, 'missing')).toBe(false)
    expect(store.removeQueueItem(ORIGIN, 'l2')).toBe(true)
    expect(store.listQueue(ORIGIN).map((i) => `${i.localId}:${i.status}`)).toEqual(['l3:sending'])
    store.close()
  })

  it('队列库损坏改名搁置', () => {
    const dbPath = tempDb()
    const store = openOfflineStore(dbPath)
    store.putReadCache(ORIGIN, 'state:{}', 'state', '{"keep":true}', 100)
    store.enqueueSend(ORIGIN, { localId: 'l1', targetId: 'b1', mode: 'chat', requestId: 'r1', text: 'will be quarantined', createdAt: 1 })
    store.close()

    writeFileSync(queuePathOf(dbPath), 'not a valid sqlite file!!!', 'utf8')
    const reopened = openOfflineStore(dbPath)
    // 原队列文件改名搁置、内容原样保留；绝不删除
    const quarantined = readdirSync(dirname(dbPath)).filter((f) => f.startsWith('pixel-send-queue.sqlite.corrupt-'))
    expect(quarantined).toHaveLength(1)
    expect(readFileSync(join(dirname(dbPath), quarantined[0]!), 'utf8')).toBe('not a valid sqlite file!!!')
    // 新队列库是空库但可用；缓存库不受影响
    expect(reopened.listQueue(ORIGIN)).toHaveLength(0)
    expect(reopened.getReadCache(ORIGIN, 'state:{}')).toBe('{"keep":true}')
    expect(reopened.enqueueSend(ORIGIN, { localId: 'l2', targetId: 'b1', mode: 'chat', requestId: 'r2', text: 'after rebuild', createdAt: 2 })).toEqual({ ok: true })
    expect(statSync(queuePathOf(dbPath)).mode & 0o777).toBe(0o600)
    reopened.close()
  })

  it('换源清理旧源队列与附件', () => {
    const dbPath = tempDb()
    const store = openOfflineStore(dbPath)
    const attA = attachment(11)
    const attB = attachment(22)
    store.putReadCache(ORIGIN, 'chat:{"botId":"b1"}', 'chat', '{"items":[]}', 100)
    store.enqueueSend(ORIGIN, { localId: 'la', targetId: 'b1', mode: 'chat', requestId: 'ra', text: 'a', createdAt: 1 }, [attA])
    store.putReadCache(OTHER, 'chat:{"botId":"b1"}', 'chat', '{"items":[]}', 100)
    store.enqueueSend(OTHER, { localId: 'lb', targetId: 'b1', mode: 'chat', requestId: 'rb', text: 'b', createdAt: 1 }, [attB])

    store.clearOriginAll(ORIGIN)
    expect(store.listQueue(ORIGIN)).toHaveLength(0)
    expect(store.readAttachment(ORIGIN, 'la', 0)).toBeNull()
    expect(store.getReadCache(ORIGIN, 'chat:{"botId":"b1"}')).toBeNull()
    expect(store.queueUsage(ORIGIN)).toEqual({ count: 0, maxCount: 200, attachmentBytes: 0, maxAttachmentBytes: 512 * 1024 * 1024 })
    // 新源的内容与附件子目录原样保留
    expect(store.listQueue(OTHER).map((i) => i.localId)).toEqual(['lb'])
    expect(store.readAttachment(OTHER, 'lb', 0)?.data).toEqual(attB.data)
    expect(store.getReadCache(OTHER, 'chat:{"botId":"b1"}')).toBe('{"items":[]}')
    expect(readdirSync(join(dirname(dbPath), 'pixel-offline-attachments'))).toHaveLength(1)
    store.close()
  })

  it('未知队列状态按未发送降级', () => {
    const dbPath = tempDb()
    const store = openOfflineStore(dbPath)
    store.enqueueSend(ORIGIN, { localId: 'l1', targetId: 'b1', mode: 'chat', requestId: 'r1', text: 'odd status', createdAt: 1 })
    store.enqueueSend(ORIGIN, { localId: 'l2', targetId: 'b1', mode: 'chat', requestId: 'r2', text: 'odd with attachment', createdAt: 2 }, [attachment(10)])
    store.enqueueSend(ORIGIN, { localId: 'l3', targetId: 'b1', mode: 'chat', requestId: 'r3', text: 'odd with attachment 2', createdAt: 3 }, [attachment(10)])
    const raw = new DatabaseSync(queuePathOf(dbPath))
    raw.prepare("UPDATE offline_queue SET status = 'weird' WHERE local_id IN ('l1', 'l2', 'l3')").run()
    raw.close()

    expect(store.listQueue(ORIGIN).map((i) => i.status)).toEqual(['failed', 'failed', 'failed'])
    // 只在读取时降级，磁盘上的值不改
    const check = new DatabaseSync(queuePathOf(dbPath))
    expect(check.prepare("SELECT status FROM offline_queue WHERE local_id = 'l1'").get()).toEqual({ status: 'weird' })
    check.close()
    // 降级后的行按未发送处理：可重试（写路径与 normalizeStatus 一致，只拒绝 queued / sending）
    expect(store.retryQueueItem(ORIGIN, 'l1')).toBe(true)
    expect(store.listQueue(ORIGIN).map((i) => `${i.localId}:${i.status}`)).toEqual(['l1:queued', 'l2:failed', 'l3:failed'])
    expect(store.retryQueueItem(ORIGIN, 'l1')).toBe(false)
    // 未知状态带附件的行可删除，也可被「清除附件队列」清掉（只跳过发送中）
    expect(store.removeQueueItem(ORIGIN, 'l2')).toBe(true)
    expect(store.readAttachment(ORIGIN, 'l2', 0)).toBeNull()
    expect(store.clearAttachmentQueue(ORIGIN)).toEqual({ removed: 1 })
    expect(store.listQueue(ORIGIN).map((i) => `${i.localId}:${i.status}`)).toEqual(['l1:queued'])
    store.close()
  })

  it('重启恢复把发送中行转未发送', async () => {
    const dbPath = tempDb()
    const store = openOfflineStore(dbPath)
    const item = (localId: string, createdAt: number) => ({ localId, targetId: 'b1', mode: 'chat' as const, requestId: `r-${localId}`, text: localId, createdAt })
    store.enqueueSend(ORIGIN, item('s1', 1), [attachment(10)])
    store.enqueueSend(ORIGIN, item('q1', 2))
    store.enqueueSend(OTHER, item('x1', 3), [attachment(10)])
    // 模拟补发途中崩溃 / 被杀：带附件的行停在 sending（两个源各一行），排队行照旧
    const raw = new DatabaseSync(queuePathOf(dbPath))
    raw.prepare("UPDATE offline_queue SET status = 'sending' WHERE local_id IN ('s1', 'x1')").run()
    raw.close()
    store.close()

    // 同一路径重开：sending 行转为未发送（行与附件保留），queued 行保持排队
    const reopened = openOfflineStore(dbPath)
    expect(reopened.listQueue(ORIGIN).map((i) => `${i.localId}:${i.status}`)).toEqual(['s1:failed', 'q1:queued'])
    expect(reopened.listQueue(OTHER).map((i) => `${i.localId}:${i.status}`)).toEqual(['x1:failed'])
    expect(reopened.readAttachment(ORIGIN, 's1', 0)?.data.byteLength).toBe(10)
    expect(reopened.queueUsage(ORIGIN).attachmentBytes).toBe(10)
    // 不会被自动补发：本轮只领取排队行
    const seen: string[] = []
    const res = await reopened.flushQueue(ORIGIN, async (queued) => {
      seen.push(queued.localId)
      return 'ok'
    })
    expect(seen).toEqual(['q1'])
    expect(res).toEqual({ sent: 1, failed: 0 })
    expect(reopened.listQueue(ORIGIN).map((i) => `${i.localId}:${i.status}`)).toEqual(['s1:failed'])
    // 可手动重试，也可删除（删除连带附件文件）
    expect(reopened.retryQueueItem(ORIGIN, 's1')).toBe(true)
    expect(reopened.listQueue(ORIGIN).map((i) => `${i.localId}:${i.status}`)).toEqual(['s1:queued'])
    expect(reopened.removeQueueItem(ORIGIN, 's1')).toBe(true)
    expect(reopened.listQueue(ORIGIN)).toEqual([])
    expect(reopened.readAttachment(ORIGIN, 's1', 0)).toBeNull()
    // 再次重开幂等；公开的单源恢复方法保持不变
    reopened.close()
    const again = openOfflineStore(dbPath)
    expect(again.listQueue(ORIGIN)).toEqual([])
    expect(again.listQueue(OTHER).map((i) => i.status)).toEqual(['failed'])
    again.recoverSendingOnStartup(OTHER)
    expect(again.listQueue(OTHER).map((i) => i.status)).toEqual(['failed'])
    again.close()
  })

  it('冷启动读取最新缓存团队', () => {
    const store = openOfflineStore(tempDb())
    expect(store.latestReadCache(ORIGIN, 'state')).toBeNull()
    store.putReadCache(ORIGIN, 'state:{}', 'state', '{"v":1}', 100)
    store.putReadCache(ORIGIN, 'state:{"since":"x"}', 'state', '{"v":2}', 200)
    store.putReadCache(ORIGIN, 'chat:{"botId":"b1"}', 'chat', '{"items":[]}', 300)
    // 取该源该端点 updated_at 最新的一页；按源隔离；其它端点为空
    expect(store.latestReadCache(ORIGIN, 'state')).toBe('{"v":2}')
    expect(store.latestReadCache(OTHER, 'state')).toBeNull()
    expect(store.latestReadCache(ORIGIN, 'agent-chat')).toBeNull()
    // 覆盖同一条键但时间戳更旧，不影响「最新」的判定
    store.putReadCache(ORIGIN, 'state:{}', 'state', '{"v":3}', 50)
    expect(store.latestReadCache(ORIGIN, 'state')).toBe('{"v":2}')
    store.putReadCache(ORIGIN, 'state:{}', 'state', '{"v":4}', 400)
    expect(store.latestReadCache(ORIGIN, 'state')).toBe('{"v":4}')
    store.close()
  })
})

describe('离线库接线约束（electron-office-chat-ops-wiring）', () => {
  it('库文件权限为 0600：新建、已存在且权限过宽、损坏重建三种情形（缓存库与队列库）', () => {
    const fresh = tempDb()
    openOfflineStore(fresh).close()
    expect(statSync(fresh).mode & 0o777).toBe(0o600)
    expect(statSync(queuePathOf(fresh)).mode & 0o777).toBe(0o600)

    chmodSync(fresh, 0o644)
    chmodSync(queuePathOf(fresh), 0o644)
    openOfflineStore(fresh).close()
    expect(statSync(fresh).mode & 0o777).toBe(0o600)
    expect(statSync(queuePathOf(fresh)).mode & 0o777).toBe(0o600)

    const broken = tempDb()
    writeFileSync(broken, 'not a valid sqlite file!!!', 'utf8')
    chmodSync(broken, 0o666)
    openOfflineStore(broken).close()
    expect(statSync(broken).mode & 0o777).toBe(0o600)
  })

  it('读缓存按源隔离，写端点与未登记端点的应答从不进入读缓存', () => {
    const store = openOfflineStore(tempDb())
    expect(store.putReadCache(ORIGIN, 'chat:{}', 'chat', '{"items":[]}')).toBe(true)
    expect(store.putReadCache(ORIGIN, 'agent-chat:{}', 'agent-chat', '{"items":[]}')).toBe(true)
    expect(store.putReadCache(ORIGIN, 'send:{}', 'send', '{"ok":true}')).toBe(false)
    expect(store.putReadCache(ORIGIN, 'secret-set:{}', 'secret-set', '{"ok":true}')).toBe(false)
    expect(store.putReadCache(ORIGIN, 'image:{}', 'image', '{"data":"x"}')).toBe(false)
    expect(store.getReadCache(ORIGIN, 'chat:{}')).toBe('{"items":[]}')
    expect(store.getReadCache(ORIGIN, 'agent-chat:{}')).toBe('{"items":[]}')
    expect(store.getReadCache(OTHER, 'chat:{}')).toBeNull()
    expect(store.getReadCache(ORIGIN, 'send:{}')).toBeNull()
    store.close()
  })

  it('chatMessagesOf 只取 user/bot 行的非空正文；事件行、系统行、无 id 的行不入索引', () => {
    expect(
      chatMessagesOf({
        sessionId: 's1',
        items: [
          { id: 'm1', kind: 'user', text: 'quarterly report', time: 100 },
          { id: 'm2', role: 'bot', text: 'here it is', at: 200 },
          { messageId: 'm3', kind: 'bot', text: 'legacy id' },
          { id: 'e1', kind: 'event', event: 'done', text: 'done text', time: 300 },
          { id: 's1', kind: 'system', text: 'system text' },
          { id: 'm4', kind: 'bot', text: '   ' },
          { kind: 'bot', text: 'no id' },
          null
        ],
        cursor: null
      })
    ).toEqual([
      { msgId: 'm1', text: 'quarterly report', time: 100 },
      { msgId: 'm2', text: 'here it is', time: 200 },
      { msgId: 'm3', text: 'legacy id', time: 0 }
    ])
    expect(chatMessagesOf(null)).toEqual([])
    expect(chatMessagesOf({ items: 'not-a-list' })).toEqual([])
  })

  it('缓存写入代际：清缓存/换源后旧代际写入被拒，新代际与无代际写入正常，其它源不受影响', () => {
    const store = openOfflineStore(tempDb())
    const before = store.cacheWriteToken(ORIGIN)
    const other = store.cacheWriteToken(OTHER)
    expect(store.putReadCache(ORIGIN, 'k-before', 'state', '{"v":1}', 100, before)).toBe(true)
    expect(store.putMedia(ORIGIN, 'media-before', 'image/png', new Uint8Array([1, 2, 3]), 100, before)).toBe(true)
    store.indexMessages(ORIGIN, 'room-1', [{ msgId: 'm1', text: 'before hit', time: 1 }], before)
    expect(store.searchMessages(ORIGIN, 'before hit')).toHaveLength(1)
    store.clearCache(ORIGIN)
    const after = store.cacheWriteToken(ORIGIN)
    expect(after).not.toBe(before)
    expect(store.putReadCache(ORIGIN, 'k-stale', 'state', '{"v":2}', 200, before)).toBe(false)
    expect(store.getReadCache(ORIGIN, 'k-stale')).toBeNull()
    expect(store.putMedia(ORIGIN, 'media-stale', 'image/png', new Uint8Array([4, 5]), 200, before)).toBe(false)
    expect(store.getMedia(ORIGIN, 'media-stale')).toBeNull()
    store.indexMessages(ORIGIN, 'room-1', [{ msgId: 'm2', text: 'stale hit', time: 2 }], before)
    expect(store.searchMessages(ORIGIN, 'stale hit')).toEqual([])
    expect(store.putReadCache(ORIGIN, 'k-after', 'state', '{"v":3}', 300, after)).toBe(true)
    expect(store.getReadCache(ORIGIN, 'k-after')).toBe('{"v":3}')
    store.indexMessages(ORIGIN, 'room-1', [{ msgId: 'm3', text: 'after hit', time: 3 }], after)
    expect(store.searchMessages(ORIGIN, 'after hit')).toHaveLength(1)
    expect(store.cacheWriteToken(OTHER)).toBe(other)
    expect(store.putReadCache(OTHER, 'k-other', 'state', '{"o":1}', 400, other)).toBe(true)
    store.clearOriginAll(ORIGIN)
    expect(store.cacheWriteToken(ORIGIN)).not.toBe(after)
    expect(store.putReadCache(ORIGIN, 'k-stale-2', 'state', '{"v":4}', 500, after)).toBe(false)
    expect(store.putReadCache(ORIGIN, 'k-legacy', 'state', '{"legacy":true}', 600)).toBe(true)
    store.close()
  })
})
