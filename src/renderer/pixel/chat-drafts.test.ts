// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  chatDraftKey,
  clearChatDraft,
  consumeFailedQueuedTextRows,
  pruneQueuedDraftKeys,
  queuedDraftKeyOf,
  readChatDraft,
  rememberQueuedDraftKey,
  restoreChatDraft,
  saveChatDraft,
  subscribeChatDraftChanges,
  writeChatDraft
} from './chat-drafts'

// 像素版输入框草稿（pixel-office-chat-draft）：键隔离、坏数据降级、保存清 requestId、回退合并与订阅、队列映射与回收。
// [req:pixel-office#pixel-office-chat-draft] [req:pixel-office#pixel-office-send-failure] [req:pixel-office#pixel-office-offline-queue]

afterEach(() => {
  window.localStorage.clear()
})

describe('chat-drafts：草稿键、读写与降级', () => {
  it('键按 host + mode + targetId 隔离，没有主机时用 local', () => {
    expect(chatDraftKey('h1', 'chat', 'b1')).toBe('dsh-pixel-draft:h1:chat:b1')
    expect(chatDraftKey(undefined, 'room', 'r1')).toBe('dsh-pixel-draft:local:room:r1')
    expect(new Set([chatDraftKey('h1', 'chat', 'x'), chatDraftKey('h2', 'chat', 'x'), chatDraftKey('h1', 'room', 'x')]).size).toBe(3)
  })

  it('写入即落 localStorage，读取还原文字与 requestId', () => {
    writeChatDraft('k', { text: 'hi', requestId: 'r-1' })
    expect(readChatDraft('k')).toEqual({ text: 'hi', requestId: 'r-1' })
    expect(window.localStorage.getItem('k')).toBe(JSON.stringify({ text: 'hi', requestId: 'r-1' }))
  })

  it('坏 JSON、形状不对、存储异常都按空草稿处理，不抛', () => {
    window.localStorage.setItem('bad', '{not json')
    window.localStorage.setItem('shape', JSON.stringify('text'))
    window.localStorage.setItem('empty', JSON.stringify({}))
    window.localStorage.setItem('blankRid', JSON.stringify({ text: 't', requestId: '' }))
    expect(readChatDraft('missing')).toEqual({ text: '' })
    expect(readChatDraft('bad')).toEqual({ text: '' })
    expect(readChatDraft('shape')).toEqual({ text: '' })
    expect(readChatDraft('empty')).toEqual({ text: '' })
    expect(readChatDraft('blankRid')).toEqual({ text: 't' })
    const spy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('quota')
    })
    expect(readChatDraft('k')).toEqual({ text: '' })
    spy.mockRestore()
  })

  it('写入异常吞掉不抛；空文字即删除键', () => {
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota')
    })
    expect(() => writeChatDraft('k', { text: 'x' })).not.toThrow()
    spy.mockRestore()
    writeChatDraft('k', { text: 'x' })
    expect(window.localStorage.getItem('k')).not.toBeNull()
    writeChatDraft('k', { text: '' })
    expect(window.localStorage.getItem('k')).toBeNull()
  })

  it('saveChatDraft 写文字并清掉待复用 requestId；clearChatDraft 删除整条', () => {
    writeChatDraft('k', { text: 'old', requestId: 'r-1' })
    saveChatDraft('k', 'edited')
    expect(readChatDraft('k')).toEqual({ text: 'edited' })
    saveChatDraft('k', '')
    expect(window.localStorage.getItem('k')).toBeNull()
    writeChatDraft('k', { text: 'again', requestId: 'r-2' })
    clearChatDraft('k')
    expect(readChatDraft('k')).toEqual({ text: '' })
  })
})

describe('chat-drafts：失败回退合并与订阅', () => {
  it('现有草稿为空：文字原样并保留 requestId', () => {
    restoreChatDraft('k', 'failed text', 'r-9')
    expect(readChatDraft('k')).toEqual({ text: 'failed text', requestId: 'r-9' })
  })

  it('现有草稿非空：失败文字 + 换行 + 现有草稿，且不保留 requestId', () => {
    saveChatDraft('k', 'typing now')
    restoreChatDraft('k', 'failed text', 'r-9')
    expect(readChatDraft('k')).toEqual({ text: 'failed text\ntyping now' })
  })

  it('失败文字为空：保留现有草稿不动', () => {
    saveChatDraft('k', 'typing now')
    restoreChatDraft('k', '', 'r-9')
    expect(readChatDraft('k')).toEqual({ text: 'typing now' })
  })

  it('restore 通知订阅者并带上键；退订后不再通知；save 不通知', () => {
    const seen: string[] = []
    const unsubscribe = subscribeChatDraftChanges((key) => seen.push(key))
    saveChatDraft('k', 'typing')
    expect(seen).toEqual([])
    restoreChatDraft('k', 'failed', 'r-1')
    expect(seen).toEqual(['k'])
    unsubscribe()
    restoreChatDraft('k', 'again')
    expect(seen).toEqual(['k'])
  })
})

describe('chat-drafts：离线队列 localId → 草稿键映射', () => {
  it('remember 写入、queuedDraftKeyOf 读出、按主机隔离；prune 清掉队列里已不存在的行', () => {
    rememberQueuedDraftKey('h1', 'L1', chatDraftKey('h1', 'room', 'r1'))
    rememberQueuedDraftKey('h1', 'L2', chatDraftKey('h1', 'chat', 'b1'))
    expect(queuedDraftKeyOf('h1', 'L1')).toBe('dsh-pixel-draft:h1:room:r1')
    expect(queuedDraftKeyOf('h2', 'L1')).toBeNull()
    expect(queuedDraftKeyOf('h1', 'nope')).toBeNull()
    pruneQueuedDraftKeys('h1', ['L2'])
    expect(queuedDraftKeyOf('h1', 'L1')).toBeNull()
    expect(queuedDraftKeyOf('h1', 'L2')).toBe('dsh-pixel-draft:h1:chat:b1')
    pruneQueuedDraftKeys('h2', [])
    expect(queuedDraftKeyOf('h1', 'L2')).toBe('dsh-pixel-draft:h1:chat:b1')
  })

  it('consume：只回收 failed、无附件、正文非空且有映射的行；remove 返回 true 才回填草稿并删映射', async () => {
    const draftKey = chatDraftKey('h1', 'room', 'r1')
    rememberQueuedDraftKey('h1', 'L1', draftKey)
    rememberQueuedDraftKey('h1', 'L2', chatDraftKey('h1', 'room', 'r2'))
    rememberQueuedDraftKey('h1', 'L3', chatDraftKey('h1', 'room', 'r3'))
    rememberQueuedDraftKey('h1', 'L4', chatDraftKey('h1', 'room', 'r4'))
    const removeItem = vi.fn(async (localId: string) => localId !== 'L3')
    const removed = await consumeFailedQueuedTextRows(
      'h1',
      [
        { localId: 'L1', status: 'failed', text: 'first', requestId: 'q-1' },
        { localId: 'L2', status: 'queued', text: 'still queued' },
        { localId: 'L3', status: 'failed', text: 'remove refused' },
        { localId: 'L4', status: 'failed', text: 'with pic', attachments: [{ name: 'a.png' }] },
        { localId: 'L9', status: 'failed', text: 'no mapping' },
        { localId: 'L5', status: 'failed', text: '' }
      ],
      removeItem
    )
    expect(removed).toEqual(['L1'])
    expect(removeItem.mock.calls.map((c) => c[0])).toEqual(['L1', 'L3'])
    expect(readChatDraft(draftKey)).toEqual({ text: 'first', requestId: 'q-1' })
    expect(queuedDraftKeyOf('h1', 'L1')).toBeNull()
    // remove 被拒：行保留、映射保留、草稿不动
    expect(queuedDraftKeyOf('h1', 'L3')).toBe('dsh-pixel-draft:h1:room:r3')
    expect(readChatDraft(chatDraftKey('h1', 'room', 'r3'))).toEqual({ text: '' })
    // 带附件 / 无映射 / 空正文：不消费
    expect(queuedDraftKeyOf('h1', 'L4')).toBe('dsh-pixel-draft:h1:room:r4')
    expect(readChatDraft(chatDraftKey('h1', 'room', 'r4'))).toEqual({ text: '' })
    expect(readChatDraft(chatDraftKey('h1', 'room', 'r9'))).toEqual({ text: '' })
  })

  it('consume：目标会话已有草稿时按合并规则拼接且不保留 requestId', async () => {
    const draftKey = chatDraftKey(undefined, 'chat', 'b1')
    saveChatDraft(draftKey, 'typing')
    rememberQueuedDraftKey(undefined, 'L1', draftKey)
    const removed = await consumeFailedQueuedTextRows('h-local?', [{ localId: 'L1', status: 'failed', text: 'failed', requestId: 'q-1' }], async () => true)
    expect(removed).toEqual([])
    const removed2 = await consumeFailedQueuedTextRows(undefined, [{ localId: 'L1', status: 'failed', text: 'failed', requestId: 'q-1' }], async () => true)
    expect(removed2).toEqual(['L1'])
    expect(readChatDraft(draftKey)).toEqual({ text: 'failed\ntyping' })
  })

  it('consume：removeItem 抛异常按失败处理，行与映射保留', async () => {
    rememberQueuedDraftKey('h1', 'L1', chatDraftKey('h1', 'room', 'r1'))
    const removed = await consumeFailedQueuedTextRows('h1', [{ localId: 'L1', status: 'failed', text: 'x' }], async () => {
      throw new Error('ipc down')
    })
    expect(removed).toEqual([])
    expect(queuedDraftKeyOf('h1', 'L1')).not.toBeNull()
    expect(readChatDraft(chatDraftKey('h1', 'room', 'r1'))).toEqual({ text: '' })
  })
})
