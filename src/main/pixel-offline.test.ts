import { chmodSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { chatMessagesOf, openOfflineStore } from './pixel-offline'

const dirs: string[] = []
function tempDb(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-offline-'))
  dirs.push(dir)
  return join(dir, 'pixel-offline.db')
}

afterEach(() => {
  while (dirs.length > 0) {
    rmSync(dirs.pop()!, { recursive: true, force: true })
  }
})

describe('PixelOfflineStore（electron-office-offline）', () => {
  it('按源隔离、只缓存白名单只读端点、拒绝写端点、超限按时间淘汰', () => {
    const store = openOfflineStore(tempDb(), { maxReadBytes: 20 })
    expect(store.putReadCache('https://a.example', 'k1', 'send', '{"ok":true}')).toBe(false)
    expect(store.putReadCache('https://a.example', 'k1', 'state', '1234567890', 100)).toBe(true)
    expect(store.putReadCache('https://a.example', 'k2', 'chat', 'abcdefghij', 200)).toBe(true)
    expect(store.putReadCache('https://b.example', 'k1', 'state', 'other-origin', 150)).toBe(true)

    // 触发淘汰：a.example 总计 30 > 20，淘汰最旧 k1
    expect(store.putReadCache('https://a.example', 'k3', 'room-chat', 'zzzzzzzzzz', 300)).toBe(true)
    expect(store.getReadCache('https://a.example', 'k1')).toBeNull()
    expect(store.getReadCache('https://a.example', 'k2')).toBe('abcdefghij')
    expect(store.getReadCache('https://b.example', 'k1')).toBe('other-origin')
    store.close()
  })

  it('媒体缓存独立淘汰不影响读缓存；清除缓存保留离线发送队列；换源清除全部', () => {
    const store = openOfflineStore(tempDb(), { maxMediaBytes: 10 })
    store.putReadCache('https://a.example', 'r1', 'chat', 'keep-me', 100)
    store.putMedia('https://a.example', 'm1', 'image/png', new Uint8Array([1, 2, 3, 4, 5, 6]), 100)
    store.putMedia('https://a.example', 'm2', 'image/png', new Uint8Array([7, 8, 9, 10, 11, 12]), 200)
    expect(store.getMedia('https://a.example', 'm1')).toBeNull()
    expect(store.getMedia('https://a.example', 'm2')?.data.byteLength).toBe(6)
    expect(store.getReadCache('https://a.example', 'r1')).toBe('keep-me')

    store.enqueueSend('https://a.example', {
      localId: 'l1',
      targetId: 'bot-1',
      mode: 'chat',
      requestId: 'req-1',
      text: 'queued msg',
      createdAt: 100
    })
    expect(store.getUsage('https://a.example').totalBytes).toBeGreaterThan(0)
    store.clearCache('https://a.example')
    expect(store.getUsage('https://a.example').totalBytes).toBe(0)
    expect(store.listQueue('https://a.example')).toHaveLength(1)

    store.clearOriginAll('https://a.example')
    expect(store.listQueue('https://a.example')).toHaveLength(0)
    store.close()
  })

  it('离线消息搜索按源隔离，离线发送队列按序补发复用 requestId 且处理拒绝与断线', async () => {
    const store = openOfflineStore(tempDb(), { maxQueueSize: 3 })
    store.indexMessages('https://a.example', 'room-1', [
      { msgId: '1', text: 'deploy pixel office', time: 100 },
      { msgId: '2', text: 'hello world', time: 200 }
    ])
    store.indexMessages('https://b.example', 'room-1', [{ msgId: '3', text: 'deploy secret', time: 300 }])

    const hits = store.searchMessages('https://a.example', 'DEPLOY')
    expect(hits).toHaveLength(1)
    expect(hits[0]?.msgId).toBe('1')

    expect(store.enqueueSend('https://a.example', { localId: 'q1', targetId: 'r1', mode: 'room', requestId: 'req-1', text: 'first', createdAt: 1 })).toBe(true)
    expect(store.enqueueSend('https://a.example', { localId: 'q2', targetId: 'r1', mode: 'room', requestId: 'req-2', text: 'second', createdAt: 2 })).toBe(true)
    expect(store.enqueueSend('https://a.example', { localId: 'q3', targetId: 'r1', mode: 'room', requestId: 'req-3', text: 'third', createdAt: 3 })).toBe(true)
    expect(store.enqueueSend('https://a.example', { localId: 'q4', targetId: 'r1', mode: 'room', requestId: 'req-4', text: 'full', createdAt: 4 })).toBe(false)

    const seenReqIds: string[] = []
    const res = await store.flushQueue('https://a.example', async (item) => {
      seenReqIds.push(item.requestId)
      if (item.localId === 'q1') return 'ok'
      if (item.localId === 'q2') return 'rejected'
      return 'disconnected'
    })
    expect(seenReqIds).toEqual(['req-1', 'req-2', 'req-3'])
    expect(res).toEqual({ sent: 1, failed: 2 })
    expect(store.listQueue('https://a.example').map((i) => `${i.localId}:${i.status}`)).toEqual(['q2:failed', 'q3:failed'])
    store.close()
  })

  it('数据库文件损坏时自动删除并重建空库', () => {
    const dbPath = tempDb()
    writeFileSync(dbPath, 'not a valid sqlite file!!!', 'utf8')
    const store = openOfflineStore(dbPath)
    expect(store.getUsage('https://a.example').totalBytes).toBe(0)
    expect(store.putReadCache('https://a.example', 'k1', 'state', '{}')).toBe(true)
    store.close()
  })
})

describe('离线库接线约束（electron-office-chat-ops-wiring）', () => {
  it('库文件权限为 0600：新建、已存在且权限过宽、损坏重建三种情形', () => {
    const fresh = tempDb()
    openOfflineStore(fresh).close()
    expect(statSync(fresh).mode & 0o777).toBe(0o600)

    chmodSync(fresh, 0o644)
    openOfflineStore(fresh).close()
    expect(statSync(fresh).mode & 0o777).toBe(0o600)

    const broken = tempDb()
    writeFileSync(broken, 'not a valid sqlite file!!!', 'utf8')
    chmodSync(broken, 0o666)
    openOfflineStore(broken).close()
    expect(statSync(broken).mode & 0o777).toBe(0o600)
  })

  it('读缓存按源隔离，写端点与未登记端点的应答从不进入读缓存', () => {
    const store = openOfflineStore(tempDb())
    expect(store.putReadCache('https://a.example', 'chat:{}', 'chat', '{"items":[]}')).toBe(true)
    expect(store.putReadCache('https://a.example', 'send:{}', 'send', '{"ok":true}')).toBe(false)
    expect(store.putReadCache('https://a.example', 'secret-set:{}', 'secret-set', '{"ok":true}')).toBe(false)
    expect(store.putReadCache('https://a.example', 'image:{}', 'image', '{"data":"x"}')).toBe(false)
    expect(store.getReadCache('https://a.example', 'chat:{}')).toBe('{"items":[]}')
    expect(store.getReadCache('https://b.example', 'chat:{}')).toBeNull()
    expect(store.getReadCache('https://a.example', 'send:{}')).toBeNull()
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
})
