// @vitest-environment happy-dom
import { render } from 'preact'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ChatPanel } from './ChatPanel'
import { chatDraftKey, queuedDraftKeyOf, readChatDraft, rememberQueuedDraftKey, writeChatDraft } from './chat-drafts'
const WAIT_FOR_TIMEOUT_MS = 5_000
// vi.waitFor 默认只等 1 秒（本套测试单用例预算 15 秒）：统一显式 5 秒预算，慢机器/高负载下不因默认值假红；调用处传的 options 可覆盖。
function waitFor<T>(callback: () => T | Promise<T>, options?: { timeout?: number; interval?: number }): Promise<T> {
  return vi.waitFor(callback, { timeout: WAIT_FOR_TIMEOUT_MS, ...options })
}

const flush = (ms = 10): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

afterEach(() => {
  render(null, document.body)
  document.body.innerHTML = ''
  delete (window as { dshPixel?: unknown }).dshPixel
  window.localStorage.clear()
})

const msgRows = (): { id: string; text: string }[] =>
  [...document.body.querySelectorAll<HTMLElement>('[data-testid="chat-msg-row"]')].map((row) => ({
    id: row.dataset['msgId'] ?? '',
    text: row.textContent ?? ''
  }))

// 模拟在文件选择框里选中（或取消选择）一个文件；往输入框里打字
const selectFile = (file: File | null): void => {
  const input = document.body.querySelector('[data-testid="chat-file-input"]') as HTMLInputElement
  Object.defineProperty(input, 'files', { value: file === null ? [] : [file], configurable: true })
  input.dispatchEvent(new Event('change', { bubbles: true }))
}
const typeDraft = (text: string): void => {
  const input = document.body.querySelector('[data-testid="chat-input"]') as HTMLInputElement
  input.value = text
  input.dispatchEvent(new Event('input', { bubbles: true }))
}
// 附件输入框只在服务端给出图片 / 文件上限且非只读时渲染
const IMAGE_LIMITS = { maxBytes: 1024 * 1024, maxFileBytes: 1024 * 1024, maxImagesPerMessage: 4, maxMessageImageBytes: 4 * 1024 * 1024 }

describe('ChatPanel（electron-office-chat-core）', () => {
  it('加载消息、渲染轮次事件系统行、发送清空输入框、纯文字失败退回输入框草稿且再次发送复用 requestId、不自动重发', async () => {
    const calls: { endpoint: string; payload: Record<string, unknown> }[] = []
    let failSend = true
    const mockCall = vi.fn(async (endpoint: string, payload: Record<string, unknown>) => {
      calls.push({ endpoint, payload })
      if (endpoint === 'room-chat') {
        return {
          ok: true,
          value: {
            roomId: 'r1',
            items: [
              { id: 'm1', kind: 'bot', botId: 'b1', text: 'ready', time: 100 },
              { id: 'e1', kind: 'event', event: 'done', time: 101 }
            ],
            cursor: null
          }
        }
      }
      if (endpoint === 'send') {
        if (failSend) return { ok: false, reason: 'unavailable', error: 'net' }
        return { ok: true, value: {} }
      }
      return { ok: true, value: {} }
    })
    ;(window as { dshPixel?: unknown }).dshPixel = { call: mockCall }

    const roster = new Map([['b1', { name: 'Alpha', color: 'blue' }]])
    render(<ChatPanel lang="en" mode="room" targetId="r1" title="Room 1" readOnly={false} roster={roster} />, document.body)
    await flush()

    expect(document.body.querySelectorAll('[data-testid="chat-msg-row"]')).toHaveLength(1)
    expect(document.body.querySelector('[data-testid="chat-event-row"]')?.textContent).toBe('Round completed')

    const input = document.body.querySelector('[data-testid="chat-input"]') as HTMLInputElement
    input.value = 'hello room'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await flush()
    ;(document.body.querySelector('[data-testid="chat-send-btn"]') as HTMLButtonElement).click()
    await flush()
    // mock 的失败回得快：flush 期间已走完失败分支，输入框随即被退回的草稿回填（「发送受理即清空」由专门用例覆盖）

    // 纯文字发送失败（pixel-office-chat-draft）：不留「未发送」行，文字退回输入框成为草稿；再次点发送才发出一次
    await waitFor(() => expect(input.value).toBe('hello room'))
    expect(document.body.querySelector('[data-testid="chat-retry-btn"]')).toBeNull()
    expect(document.body.querySelector('[data-testid="chat-outbox-row"]')).toBeNull()
    const sendCalls1 = calls.filter((c) => c.endpoint === 'send')
    expect(sendCalls1).toHaveLength(1)
    const firstReqId = sendCalls1[0]!.payload.requestId
    expect(sendCalls1[0]!.payload).toEqual({ sessionId: 'r1', text: 'hello room', requestId: firstReqId })
    expect('roomId' in sendCalls1[0]!.payload).toBe(false)

    // 未编辑再次发送：复用同一 requestId
    failSend = false
    ;(document.body.querySelector('[data-testid="chat-send-btn"]') as HTMLButtonElement).click()
    await flush()
    const sendCalls2 = calls.filter((c) => c.endpoint === 'send')
    expect(sendCalls2).toHaveLength(2)
    expect(sendCalls2[1]!.payload.requestId).toBe(firstReqId)
    expect(input.value).toBe('')
  })

  it('私聊命令栏支持运行统计与 Bot 间消息，只读宿主禁用输入', async () => {
    const mockCall = vi.fn(async (endpoint: string, _payload?: Record<string, unknown>) => {
      if (endpoint === 'chat') return { ok: true, value: { sessionId: 'b1', items: [], cursor: null } }
      if (endpoint === 'run-stats') {
        return {
          ok: true,
          value: {
            sessionStats: { turns: 2, steps: 4, llmMs: 100, toolMs: 50 },
            tokenUsage: { uncachedInputTokens: 10, outputTokens: 20, cacheReadTokens: 0 }
          }
        }
      }
      if (endpoint === 'exchange') {
        return { ok: true, value: [{ id: 'x1', from: 'A', to: 'B', text: 'hi' }] }
      }
      return { ok: true, value: {} }
    })
    ;(window as { dshPixel?: unknown }).dshPixel = { call: mockCall }

    render(<ChatPanel lang="zh" mode="chat" targetId="b1" title="Bot 1" readOnly={true} roster={new Map()} />, document.body)
    await flush()

    expect((document.body.querySelector('[data-testid="chat-input"]') as HTMLInputElement).disabled).toBe(true)
    ;(document.body.querySelector('[data-testid="chat-stats-btn"]') as HTMLButtonElement).click()
    await waitFor(() => expect(document.body.querySelector('[data-testid="chat-stats-drawer"]')?.textContent).toContain('2 / 4'))

    ;(document.body.querySelector('[data-testid="chat-exchange-btn"]') as HTMLButtonElement).click()
    await waitFor(() => expect(document.body.querySelector('[data-testid="chat-exchange-drawer"]')?.textContent).toContain('A → B'))
  })

  it('English 模式按 reason 显示英文错误（不泄露主进程中文哨兵）且大文件超 256 块报错不保存', async () => {
    const mockCall = vi.fn(async (endpoint: string, _payload?: Record<string, unknown>) => {
      if (endpoint === 'chat') {
        return {
          ok: true,
          value: {
            sessionId: 'b1',
            items: [
              {
                id: 'm-err',
                kind: 'bot',
                botId: 'b1',
                text: 'file and img',
                imageRefs: [{ attachmentId: 'att-bad', mime: 'image/png' }],
                files: [{ name: 'huge.bin', sessionId: 'b1', seq: 1, index: 0 }]
              }
            ],
            cursor: null
          }
        }
      }
      if (endpoint === 'image') {
        return { ok: false, reason: 'server-error', error: '主进程固定中文哨兵错误' }
      }
      if (endpoint === 'file-download') {
        return { ok: true, value: { bytes: 'AA==', mime: 'application/octet-stream', version: 'v1', nextOffset: 1, done: false } }
      }
      return { ok: true, value: {} }
    })
    ;(window as { dshPixel?: unknown }).dshPixel = { call: mockCall }

    render(<ChatPanel lang="en" mode="chat" targetId="b1" title="Bot 1" readOnly={false} roster={new Map()} />, document.body)
    await flush()

    // English 模式错误提示无中文
    ;(document.body.querySelector('[data-testid="chat-load-image-btn"]') as HTMLButtonElement).click()
    await flush()
    const errText = document.body.querySelector('[data-testid="chat-error-banner"]')?.textContent ?? ''
    expect(errText).toBe('Server error')
    expect(errText).not.toMatch(/[\u4e00-\u9fff]/)

    // 超过 256 块仍未 done：显式报错且不触发保存（无 download-status）
    ;(document.body.querySelector('[data-testid="chat-file-download-btn"]') as HTMLButtonElement).click()
    await new Promise((r) => setTimeout(r, 40))
    const errText2 = document.body.querySelector('[data-testid="chat-error-banner"]')?.textContent ?? ''
    expect(errText2).toContain('128 MiB')
    expect(document.body.querySelector('[data-testid="chat-download-status"]')).toBeNull()
  })

  it('new-part 返回 reason=unsupported 时回退调用 bot-new-part', async () => {
    const called: string[] = []
    const mockCall = vi.fn(async (endpoint: string, _payload?: Record<string, unknown>) => {
      called.push(endpoint)
      if (endpoint === 'chat') return { ok: true, value: { sessionId: 'b1', items: [], cursor: null } }
      if (endpoint === 'new-part') return { ok: false, reason: 'unsupported', error: '此远端版本不支持' }
      if (endpoint === 'bot-new-part') return { ok: true, value: { sessionId: 'b1-part-2' } }
      return { ok: true, value: {} }
    })
    ;(window as { dshPixel?: unknown }).dshPixel = { call: mockCall }

    render(<ChatPanel lang="en" mode="chat" targetId="b1" title="Bot 1" readOnly={false} roster={new Map()} />, document.body)
    await flush()

    ;(document.body.querySelector('[data-testid="chat-new-part"]') as HTMLButtonElement).click()
    // 等最终的 bot-new-part：new-part 失败后回退到 bot-new-part，前者出现时不保证后者已发出
    await waitFor(() => expect(called).toContain('bot-new-part'))
    expect(called).toContain('new-part')
    const chatCall = mockCall.mock.calls.find((c) => c[0] === 'chat')
    expect(chatCall?.[1]).toEqual({ botId: 'b1' })
  })

  it('私聊首屏与分页只按 botId/cursor 调 chat，不带 0.4.7 会忽略的 sessionId（含有真实会话时）', async () => {
    const cursor = { part: 2, beforeSeq: 593 }
    const mockCall = vi.fn(async (endpoint: string, payload?: Record<string, unknown>) => {
      if (endpoint === 'chat' && payload?.cursor === undefined) {
        return { ok: true, value: { sessionId: 'sess-1', items: [{ id: 'm2', kind: 'bot', text: 'new', seq: 605 }], cursor } }
      }
      if (endpoint === 'chat') {
        return { ok: true, value: { sessionId: 'sess-1', items: [{ id: 'm1', kind: 'bot', text: 'old', seq: 272 }], cursor: null } }
      }
      return { ok: true, value: {} }
    })
    ;(window as { dshPixel?: unknown }).dshPixel = { call: mockCall }

    render(<ChatPanel lang="en" mode="chat" targetId="b1" sessionId="sess-1" title="Bot 1" readOnly={false} roster={new Map()} />, document.body)
    await flush()
    ;(document.body.querySelector('[data-testid="chat-load-earlier"]') as HTMLButtonElement).click()
    await flush()

    const chatPayloads = mockCall.mock.calls.filter((c) => c[0] === 'chat').map((c) => c[1])
    expect(chatPayloads).toEqual([{ botId: 'b1' }, { botId: 'b1', cursor }])
    expect(mockCall.mock.calls.some((c) => c[0] === 'earlier')).toBe(false)
  })

  it('分段选择器列出旧分段加当前段，选旧段按 cursor {part} 查看，发送仍发往当前会话并回到最新段（fix-electron-part-view）', async () => {
    const calls: { endpoint: string; payload: Record<string, unknown> }[] = []
    const mockCall = vi.fn(async (endpoint: string, payload: Record<string, unknown>) => {
      calls.push({ endpoint, payload })
      if (endpoint === 'chat') {
        const part = (payload.cursor as { part?: number } | undefined)?.part
        const text = part === 0 ? 'from part one' : 'latest part'
        return { ok: true, value: { sessionId: 'cur', items: [{ id: `m-${part ?? 'cur'}`, kind: 'bot', text, seq: 1 }], cursor: null } }
      }
      return { ok: true, value: {} }
    })
    ;(window as { dshPixel?: unknown }).dshPixel = { call: mockCall }

    render(
      <ChatPanel lang="en" mode="chat" targetId="b1" sessionId="cur" parts={['p0', 'p1']} title="Bot 1" readOnly={false} roster={new Map()} />,
      document.body
    )
    await flush()
    const select = document.body.querySelector('[data-testid="chat-part-select"]') as HTMLSelectElement
    expect(select).not.toBeNull()
    expect(select.querySelectorAll('option').length).toBe(3)
    expect(select.value).toBe('2')

    select.value = '0'
    select.dispatchEvent(new Event('change'))
    await waitFor(() => expect(document.body.textContent).toContain('from part one'))
    expect(calls.filter((c) => c.endpoint === 'chat').at(-1)?.payload).toEqual({ botId: 'b1', cursor: { part: 0 } })
    expect(document.body.textContent).toContain('from part one')

    const input = document.body.querySelector('[data-testid="chat-input"]') as HTMLInputElement
    input.value = 'hi'
    input.dispatchEvent(new Event('input'))
    await flush()
    ;(document.body.querySelector('[data-testid="chat-send-btn"]') as HTMLButtonElement).click()
    await flush()
    expect(calls.find((c) => c.endpoint === 'send')?.payload.sessionId).toBe('cur')
    expect(calls.filter((c) => c.endpoint === 'chat').at(-1)?.payload).toEqual({ botId: 'b1' })
    expect(select.value).toBe('2')
  })
})

describe('ChatPanel 离线发送队列（electron-office-chat-ops-wiring）', () => {
  const roster = new Map<string, { name: string; color: string | null }>()
  const rowText = (localText: string): string => {
    const row = [...document.body.querySelectorAll('[data-testid="chat-outbox-row"]')].find((r) => r.textContent?.includes(localText))
    return row?.textContent ?? ''
  }
  async function type(text: string): Promise<void> {
    const input = document.body.querySelector('[data-testid="chat-input"]') as HTMLInputElement
    input.value = text
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await Promise.resolve()
    ;(document.body.querySelector('[data-testid="chat-send-btn"]') as HTMLButtonElement).click()
    await Promise.resolve()
  }

  afterEach(() => {
    vi.useRealTimers()
  })

  it('离线时发送只进入离线队列（目标会话不变、带 requestId），从不调用 send', async () => {
    const endpoints: string[] = []
    const enqueued: Record<string, unknown>[] = []
    ;(window as { dshPixel?: unknown }).dshPixel = {
      call: vi.fn(async (endpoint: string) => {
        endpoints.push(endpoint)
        return { ok: true, value: { items: [], cursor: null } }
      }),
      offlineEnqueue: vi.fn(async (item: Record<string, unknown>) => {
        enqueued.push(item)
        return { ok: true }
      })
    }
    render(<ChatPanel lang="en" mode="room" targetId="r1" title="Room 1" readOnly={false} roster={roster} online={false} />, document.body)
    await flush()
    await type('offline note')
    expect(enqueued).toHaveLength(1)
    expect(enqueued[0]).toMatchObject({ targetId: 'r1', mode: 'room', text: 'offline note' })
    expect(typeof enqueued[0]!.requestId).toBe('string')
    expect(endpoints).not.toContain('send')
    expect(rowText('offline note')).toContain('Queued offline')
  })

  it('在线失败从不自动重发：掉线再恢复也不重发、不入离线队列，纯文字退回草稿后只有再点发送才发一次且复用 requestId', async () => {
    const sent: Record<string, unknown>[] = []
    let fail = true
    const offlineEnqueue = vi.fn(async () => ({ ok: true }))
    ;(window as { dshPixel?: unknown }).dshPixel = {
      call: vi.fn(async (endpoint: string, payload: Record<string, unknown>) => {
        if (endpoint === 'send') {
          sent.push(payload)
          return fail ? { ok: false, reason: 'network', error: 'x' } : { ok: true, value: {} }
        }
        return { ok: true, value: { items: [], cursor: null } }
      }),
      offlineEnqueue
    }
    const props = { lang: 'en' as const, mode: 'room' as const, targetId: 'r1', title: 'Room 1', readOnly: false, roster }
    render(<ChatPanel {...props} online={true} />, document.body)
    await flush()
    await type('flaky note')
    expect(sent).toHaveLength(1)
    // 纯文字失败退回输入框草稿：不留未发送行
    await waitFor(() => expect((document.body.querySelector('[data-testid="chat-input"]') as HTMLInputElement).value).toBe('flaky note'))
    expect(document.body.querySelector('[data-testid="chat-outbox-row"]')).toBeNull()
    fail = false
    render(<ChatPanel {...props} online={false} />, document.body)
    await flush()
    render(<ChatPanel {...props} online={true} />, document.body)
    await flush()
    expect(sent).toHaveLength(1)
    expect(offlineEnqueue).not.toHaveBeenCalled()
    expect((document.body.querySelector('[data-testid="chat-input"]') as HTMLInputElement).value).toBe('flaky note')
    ;(document.body.querySelector('[data-testid="chat-send-btn"]') as HTMLButtonElement).click()
    await flush()
    expect(sent).toHaveLength(2)
    expect(sent[1]!.requestId).toBe(sent[0]!.requestId)
  })

  it('恢复在线后按离线队列对账：已补发受理的转等待确认并随服务端回显消失，仍在排队的保持，补发被拒的纯文字行回收为草稿', async () => {
    vi.useFakeTimers()
    const enqueued: Record<string, unknown>[] = []
    let echo = false
    let queue: { localId: string; status: string; text?: string; requestId?: string }[] = []
    ;(window as { dshPixel?: unknown }).dshPixel = {
      call: vi.fn(async (endpoint: string) => {
        if (endpoint === 'room-chat') {
          return { ok: true, value: { roomId: 'r1', items: echo ? [{ id: 'u1', kind: 'user', text: 'first note', time: 50 }] : [], cursor: null } }
        }
        return { ok: true, value: {} }
      }),
      offlineEnqueue: vi.fn(async (item: Record<string, unknown>) => {
        enqueued.push(item)
        return { ok: true }
      }),
      offlineListQueue: vi.fn(async () => queue),
      offlineRemoveQueueItem: vi.fn(async () => true)
    }
    const props = { lang: 'en' as const, mode: 'room' as const, targetId: 'r1', title: 'Room 1', readOnly: false, roster }
    render(<ChatPanel {...props} online={false} />, document.body)
    await vi.advanceTimersByTimeAsync(20)
    for (const text of ['first note', 'second note', 'third note']) await type(text)
    await vi.advanceTimersByTimeAsync(20)
    expect(enqueued.map((item) => item.text)).toEqual(['first note', 'second note', 'third note'])
    expect(document.body.querySelectorAll('[data-testid="chat-outbox-row"]')).toHaveLength(3)

    // 主进程补发结果：first 已受理并离开队列，second 仍在排队，third 被拒
    queue = [
      { localId: enqueued[1]!.localId as string, status: 'queued' },
      { localId: enqueued[2]!.localId as string, status: 'failed', text: 'third note', requestId: enqueued[2]!.requestId as string }
    ]
    echo = true
    render(<ChatPanel {...props} online={true} />, document.body)
    await vi.advanceTimersByTimeAsync(900)
    expect(window.dshPixel.offlineListQueue).toHaveBeenCalled()
    expect(rowText('second note')).toContain('Queued offline')
    expect(window.dshPixel.offlineRemoveQueueItem).toHaveBeenCalledWith(enqueued[2]!.localId)
    // 纯文字失败行回收（pixel-office-chat-draft）：恢复在线后的首次轮询把它从离线队列移除、文字退回本会话输入框，本地行随之消失；
    // 带附件的行才保留未发送（本例没有）
    expect(rowText('third note')).toBe('')
    const rows = [...document.body.querySelectorAll('[data-testid="chat-outbox-row"]')].map((r) => r.textContent)
    expect(rows).toHaveLength(1)
    expect(rows.some((text) => text?.includes('first note'))).toBe(false)
    expect((document.body.querySelector('[data-testid="chat-input"]') as HTMLInputElement).value).toBe('third note')
  })

  // ---- R1 返工（铁匠 B1）：离线点「重试」原先沿用原 localId 再 offlineEnqueue；enqueueSend 改普通 INSERT 后主键冲突必败。
  //      修法：离线先走 offlineRetryQueueItem 把队列行标回 queued，失败再回退原路径。
  /** 搭建 B1 / B2 场景：离线带附件入队 1 条 → 恢复在线对账成 failed（带附件的行保留未发送）→ 再次离线。返回 enqueued 项与各行引用。 */
  async function setupOfflineFailedWithAttachment(
    overrides: {
      offlineRetryQueueItem?: (localId: string) => Promise<boolean>
      /** 重复 localId 再入队按失败返回（真实 store 是普通 INSERT：主键冲突 → error） */
      rejectDuplicateLocalId?: boolean
    } = {}
  ) {
    const enqueued: Record<string, unknown>[] = []
    let queue: { localId: string; status: string; text?: string; requestId?: string; attachments?: { kind: string; name: string; bytes: number }[] }[] = []
    const offlineEnqueue = vi.fn(async (item: Record<string, unknown>): Promise<{ ok: boolean; reason?: string }> => {
      const duplicate = enqueued.some((e) => e.localId === item.localId)
      enqueued.push(item)
      if (duplicate && overrides.rejectDuplicateLocalId) return { ok: false, reason: 'error' }
      return { ok: true }
    })
    const offlineListQueue = vi.fn(async (): Promise<unknown> => queue)
    const offlineRemoveQueueItem = vi.fn(async () => true)
    const offlineRetryQueueItem = vi.fn(overrides.offlineRetryQueueItem ?? (async () => true))
    ;(window as { dshPixel?: unknown }).dshPixel = {
      call: vi.fn(async () => ({ ok: true, value: { items: [], cursor: null } })),
      offlineEnqueue,
      offlineListQueue,
      offlineRemoveQueueItem,
      offlineRetryQueueItem
    }
    const props = { lang: 'en' as const, mode: 'room' as const, targetId: 'r1', title: 'Room 1', readOnly: false, roster, imageLimits: IMAGE_LIMITS }
    render(<ChatPanel {...props} online={false} />, document.body)
    await flush()
    selectFile(new File([new Uint8Array([1, 2, 3])], 'a.png', { type: 'image/png' }))
    await flush()
    // 离线附件转 base64 是异步的：等它进待发送栏再打字、发送（否则 pending 为空、行不带附件名，对账后会被当纯文字回收）
    await waitFor(() => expect(document.body.querySelector('[data-testid="chat-pending-attachments"]')?.textContent).toContain('a.png'))
    typeDraft('retry me')
    await waitFor(() => expect(document.body.querySelector('[data-testid="chat-send-btn"]')).not.toBeNull())
    ;(document.body.querySelector('[data-testid="chat-send-btn"]') as HTMLButtonElement).click()
    await flush()
    expect(offlineEnqueue).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(rowText('retry me')).toContain('Queued offline'))
    await waitFor(() => expect(document.body.querySelector('[data-testid="chat-outbox-attachments"]')?.textContent).toBe('a.png'))
    const item = enqueued[0]!
    // 恢复在线：主进程补发被拒 → 对账成 failed；带附件的行保留为未发送（不回收成草稿）
    // 真实 offlineListQueue 的行带 attachments 元数据：回收逻辑靠它判定「带附件的行不回收」
    queue = [
      {
        localId: item.localId as string,
        status: 'failed',
        text: 'retry me',
        requestId: item.requestId as string,
        attachments: [{ kind: 'image', name: 'a.png', bytes: 3 }]
      }
    ]
    render(<ChatPanel {...props} online={true} />, document.body)
    // 对账靠 1.5 秒一次的 offlineListQueue 轮询，等它至少跑一轮
    await waitFor(() => expect(document.body.querySelector('[data-testid="chat-retry-btn"]')).not.toBeNull(), { timeout: 4000 })
    expect(offlineRemoveQueueItem, '带附件的 failed 行不得被当纯文字回收').not.toHaveBeenCalled()
    // 再次离线：此时点重试
    render(<ChatPanel {...props} online={false} />, document.body)
    await flush()
    /** 改写库里这一行的状态（B2：模拟状态灯队列先点过「重试」→ store.retryQueueItem 把行标回 queued / 补发取走变 sending）。 */
    const setQueueStatus = (status: 'queued' | 'sending'): void => {
      queue[0] = { ...queue[0]!, status }
    }
    return { offlineEnqueue, offlineListQueue, offlineRetryQueueItem, item, setQueueStatus }
  }

  it('离线重试优先复用队列行：offlineRetryQueueItem 被调一次且带该 localId、不调 offlineEnqueue、行回到 queued 且附件名保留、无「离线入队失败」', async () => {
    const { offlineEnqueue, offlineRetryQueueItem, item } = await setupOfflineFailedWithAttachment()
    expect(document.body.querySelector('[data-testid="chat-outbox-attachments"]')?.textContent).toBe('a.png')
    ;(document.body.querySelector('[data-testid="chat-retry-btn"]') as HTMLButtonElement).click()
    await waitFor(() => expect(offlineRetryQueueItem).toHaveBeenCalledTimes(1))
    expect(offlineRetryQueueItem).toHaveBeenCalledWith(item.localId)
    // 没有再走 offlineEnqueue（普通 INSERT 下重复 localId 会主键冲突 → 「离线入队失败」）
    expect(offlineEnqueue).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(rowText('retry me')).toContain('Queued offline'))
    expect(document.body.querySelector('[data-testid="chat-outbox-attachments"]')?.textContent).toBe('a.png')
    expect(document.body.querySelector('[data-testid="chat-retry-btn"]')).toBeNull()
    expect(document.body.querySelector('[data-testid="chat-error-banner"]')).toBeNull()
  })

  it('离线重试失败回退原路径：队列里已没有这一行时，offlineRetryQueueItem 返回 false 与抛错两种情况都回退 dispatchSend → offlineEnqueue 被调、行保留', async () => {
    // fix-electron-offline-retry-failed-window：回退入队的前提是查列表确认队列里没有这一行（absent）；
    // 队列行仍是 failed 时改为二次重试 / 保留未发送（见下方「二次队列重试…」用例）。这里让查列表返回空，模拟行已不在队列。
    // 情况一：返回 false
    const first = await setupOfflineFailedWithAttachment({ offlineRetryQueueItem: async () => false })
    first.offlineListQueue.mockResolvedValueOnce([])
    ;(document.body.querySelector('[data-testid="chat-retry-btn"]') as HTMLButtonElement).click()
    await waitFor(() => expect(first.offlineEnqueue).toHaveBeenCalledTimes(2))
    expect(first.offlineRetryQueueItem).toHaveBeenCalledTimes(1)
    // 回退路径成功入队：行保留在列表里（不再是 failed，也没有报错横幅）
    await waitFor(() => expect(rowText('retry me')).not.toContain('Not sent'))
    expect(rowText('retry me')).not.toBe('')
    expect(document.body.querySelector('[data-testid="chat-error-banner"]')).toBeNull()

    // 情况二：抛错（独立 mount：先卸载上一条，避免同容器复用组件实例）
    unmountChatPanel()
    const second = await setupOfflineFailedWithAttachment({
      offlineRetryQueueItem: async () => {
        throw new Error('ipc down')
      }
    })
    second.offlineListQueue.mockResolvedValueOnce([])
    ;(document.body.querySelector('[data-testid="chat-retry-btn"]') as HTMLButtonElement).click()
    await waitFor(() => expect(second.offlineEnqueue).toHaveBeenCalledTimes(2))
    expect(second.offlineRetryQueueItem).toHaveBeenCalledTimes(1)
    expect(rowText('retry me')).not.toBe('')
    expect(document.body.querySelector('[data-testid="chat-error-banner"]')).toBeNull()
  })

  it('在线重试不走队列重试：online=true 时点重试不调用 offlineRetryQueueItem，按原在线 dispatchSend 路径', async () => {
    const { offlineRetryQueueItem, item } = await setupOfflineFailedWithAttachment()
    // 回到在线：此时点重试
    const sent: Record<string, unknown>[] = []
    const call = vi.fn(async (endpoint: string, payload: Record<string, unknown>) => {
      if (endpoint === 'send') sent.push(payload)
      return { ok: true, value: { items: [], cursor: null } }
    })
    ;(window as { dshPixel?: unknown }).dshPixel = { ...window.dshPixel, call }
    render(<ChatPanel lang="en" mode="room" targetId="r1" title="Room 1" readOnly={false} roster={roster} imageLimits={IMAGE_LIMITS} online={true} />, document.body)
    await waitFor(() => expect(document.body.querySelector('[data-testid="chat-retry-btn"]')).not.toBeNull(), { timeout: 4000 })
    ;(document.body.querySelector('[data-testid="chat-retry-btn"]') as HTMLButtonElement).click()
    await waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]!.requestId).toBe(item.requestId)
    expect(offlineRetryQueueItem).not.toHaveBeenCalled()
  })

  // ---- R2 返工（铁匠 B2）：状态灯队列先点过「重试」后，库里这一行已是 queued / sending，主进程 retryQueueItem 对它返回 false。
  //      B1 的「false 即回退」会再去 offlineEnqueue，撞主键 → 误报「离线入队失败」且聊天行消失。修法：false / 抛错后先查 offlineListQueue。
  /** 点聊天行「重试」后的 B2 断言：没有再入队、行回到 queued 且附件名保留、无横幅。每条用例各用新实例（同一 it 里二次 render 会复用实例、留着上一条的行）。 */
  const expectRetryReusesQueuedRow = async (setup: Awaited<ReturnType<typeof setupOfflineFailedWithAttachment>>): Promise<void> => {
    ;(document.body.querySelector('[data-testid="chat-retry-btn"]') as HTMLButtonElement).click()
    await waitFor(() => expect(setup.offlineRetryQueueItem).toHaveBeenCalledTimes(1))
    expect(setup.offlineRetryQueueItem).toHaveBeenCalledWith(setup.item.localId)
    // 改前：false 即回退 → 再 offlineEnqueue → 主键冲突 → 行被移除、横幅「离线入队失败」
    await waitFor(() => expect(rowText('retry me')).toContain('Queued offline'))
    expect(setup.offlineEnqueue).toHaveBeenCalledTimes(1)
    expect(document.body.querySelector('[data-testid="chat-outbox-attachments"]')?.textContent).toBe('a.png')
    expect(document.body.querySelector('[data-testid="chat-retry-btn"]')).toBeNull()
    expect(document.body.querySelector('[data-testid="chat-error-banner"]')).toBeNull()
  }

  it('状态灯重试后聊天行重试复用排队行：offlineRetryQueueItem 返回 false 而 offlineListQueue 里同一 localId 已是 queued → 不调 offlineEnqueue、行仍在且 queued、附件名保留、无「离线入队失败」', async () => {
    const setup = await setupOfflineFailedWithAttachment({ offlineRetryQueueItem: async () => false, rejectDuplicateLocalId: true })
    setup.setQueueStatus('queued') // 状态灯队列那一步：store.retryQueueItem 把这行标回 queued
    await expectRetryReusesQueuedRow(setup)
  })

  it('状态灯重试后聊天行重试复用排队行（sending）：补发已取走尚未出结果、offlineListQueue 里同一 localId 是 sending，同样按复用成功处理、不调 offlineEnqueue', async () => {
    const setup = await setupOfflineFailedWithAttachment({ offlineRetryQueueItem: async () => false, rejectDuplicateLocalId: true })
    setup.setQueueStatus('sending')
    await expectRetryReusesQueuedRow(setup)
  })

  // ---- 铁匠 R3 跟进（N1 / N2）：offlineRetryQueueItem 返回 false 与查列表之间，补发可能恰好失败把队列行变成 failed。
  //      行还在队列里，这时回退 offlineEnqueue 同样撞主键。修法：列表里同 localId 为 failed 时再请主进程重试一次，
  //      仍不行就把本地行标回未发送；只有确认队列里没有这一行（absent）才回退入队。
  type RetrySetup = Awaited<ReturnType<typeof setupOfflineFailedWithAttachment>>
  const clickRetry = (): void => {
    ;(document.body.querySelector('[data-testid="chat-retry-btn"]') as HTMLButtonElement).click()
  }
  /** 与文件级 afterEach 相同的卸载：同一 it 里跑多种情况时，避免 preact 同容器复用组件实例、留着上一条的行。 */
  const unmountChatPanel = (): void => {
    render(null, document.body)
    document.body.innerHTML = ''
    window.localStorage.clear()
  }
  /** 回退入队后的断言：offlineEnqueue 以同一 localId 再入队一次且成功、聊天行保留为排队、无横幅。 */
  const expectRetryFallsBackToEnqueue = async (setup: RetrySetup): Promise<void> => {
    clickRetry()
    await waitFor(() => expect(setup.offlineRetryQueueItem).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(setup.offlineEnqueue).toHaveBeenCalledTimes(2))
    expect(setup.offlineEnqueue).toHaveBeenLastCalledWith(expect.objectContaining({ localId: setup.item.localId }))
    await waitFor(() => expect(rowText('retry me')).toContain('Queued offline'))
    expect(document.body.querySelector('[data-testid="chat-retry-btn"]')).toBeNull()
    expect(document.body.querySelector('[data-testid="chat-error-banner"]')).toBeNull()
  }

  it('二次队列重试成功复用排队行：offlineRetryQueueItem 首次 false、队列行 failed → 再调一次返回 true → 共调 2 次且都带 localId、offlineEnqueue 不再被调、行回 queued、附件名保留、无横幅', async () => {
    let attempts = 0
    const setup = await setupOfflineFailedWithAttachment({ offlineRetryQueueItem: async () => (attempts += 1) > 1, rejectDuplicateLocalId: true })
    clickRetry()
    await waitFor(() => expect(setup.offlineRetryQueueItem).toHaveBeenCalledTimes(2))
    expect(setup.offlineRetryQueueItem).toHaveBeenNthCalledWith(1, setup.item.localId)
    expect(setup.offlineRetryQueueItem).toHaveBeenNthCalledWith(2, setup.item.localId)
    // 改前：false 且队列行不是 queued / sending → 回退入队 → 主键冲突 → 行被移除、横幅「离线入队失败」
    await waitFor(() => expect(rowText('retry me')).toContain('Queued offline'))
    expect(setup.offlineEnqueue).toHaveBeenCalledTimes(1)
    expect(document.body.querySelector('[data-testid="chat-outbox-attachments"]')?.textContent).toBe('a.png')
    expect(document.body.querySelector('[data-testid="chat-retry-btn"]')).toBeNull()
    expect(document.body.querySelector('[data-testid="chat-error-banner"]')).toBeNull()
  })

  it('二次队列重试仍失败保留未发送行：offlineRetryQueueItem 始终 false、队列行 failed → 调 2 次、offlineEnqueue 不再被调、聊天行仍在且显示 Not sent、重试按钮仍在、附件名保留、无横幅', async () => {
    const setup = await setupOfflineFailedWithAttachment({ offlineRetryQueueItem: async () => false, rejectDuplicateLocalId: true })
    clickRetry()
    await waitFor(() => expect(setup.offlineRetryQueueItem).toHaveBeenCalledTimes(2))
    // 改前：回退入队撞主键 → 行被移除并误报失败
    await waitFor(() => expect(rowText('retry me')).toContain('Not sent'))
    expect(setup.offlineEnqueue).toHaveBeenCalledTimes(1)
    expect(document.body.querySelector('[data-testid="chat-outbox-attachments"]')?.textContent).toBe('a.png')
    expect(document.body.querySelector('[data-testid="chat-retry-btn"]')).not.toBeNull()
    expect(document.body.querySelector('[data-testid="chat-error-banner"]')).toBeNull()
  })

  it('二次队列重试抛错保留未发送行：首次 false、队列行 failed、第二次抛错 → 共调 2 次、offlineEnqueue 不再被调、行显示 Not sent 且重试按钮仍在、无横幅、无未处理拒绝', async () => {
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason)
    }
    const nodeProcess = (globalThis as unknown as { process?: { on(event: string, listener: (reason: unknown) => void): unknown; off(event: string, listener: (reason: unknown) => void): unknown } })
      .process
    nodeProcess?.on('unhandledRejection', onUnhandled)
    try {
      let attempts = 0
      const setup = await setupOfflineFailedWithAttachment({
        offlineRetryQueueItem: async () => {
          attempts += 1
          if (attempts > 1) throw new Error('ipc down')
          return false
        },
        rejectDuplicateLocalId: true
      })
      clickRetry()
      await waitFor(() => expect(setup.offlineRetryQueueItem).toHaveBeenCalledTimes(2))
      await waitFor(() => expect(rowText('retry me')).toContain('Not sent'))
      expect(setup.offlineEnqueue).toHaveBeenCalledTimes(1)
      expect(document.body.querySelector('[data-testid="chat-outbox-attachments"]')?.textContent).toBe('a.png')
      expect(document.body.querySelector('[data-testid="chat-retry-btn"]')).not.toBeNull()
      expect(document.body.querySelector('[data-testid="chat-error-banner"]')).toBeNull()
      await flush()
      expect(unhandled).toEqual([])
    } finally {
      nodeProcess?.off('unhandledRejection', onUnhandled)
    }
  })

  it('二次重试仍失败但队列行已回到排队：第二次返回 false 时状态灯已把队列行标回 queued / sending → 复查后行显示 Queued offline、重试按钮消失、offlineEnqueue 不再被调、无横幅', async () => {
    for (const status of ['queued', 'sending'] as const) {
      let attempts = 0
      let requeue = (): void => {}
      const setup = await setupOfflineFailedWithAttachment({
        offlineRetryQueueItem: async () => {
          attempts += 1
          // 第二次调用时，状态灯队列刚好先一步把这一行标回：主进程对非 failed 的行返回 false
          if (attempts === 2) requeue()
          return false
        },
        rejectDuplicateLocalId: true
      })
      requeue = () => setup.setQueueStatus(status)
      // 1.5 秒一次的对账轮询也会把误标的行改回排队：从点击起记录有没有再出现过 Not sent，只看复查本身的结果
      let sawNotSent = false
      const observer = new MutationObserver(() => {
        if (rowText('retry me')?.includes('Not sent')) sawNotSent = true
      })
      observer.observe(document.body, { childList: true, subtree: true, characterData: true })
      clickRetry()
      await waitFor(() => expect(setup.offlineRetryQueueItem).toHaveBeenCalledTimes(2))
      await waitFor(() => expect(rowText('retry me'), status).toContain('Queued offline'))
      await flush()
      observer.disconnect()
      expect(sawNotSent, status).toBe(false)
      expect(document.body.querySelector('[data-testid="chat-retry-btn"]'), status).toBeNull()
      expect(setup.offlineEnqueue, status).toHaveBeenCalledTimes(1)
      expect(document.body.querySelector('[data-testid="chat-error-banner"]'), status).toBeNull()
      unmountChatPanel()
    }
  })

  it('队列列表缺失回退入队：offlineListQueue 不存在、offlineRetryQueueItem 返回 false → 回退 offlineEnqueue、行保留', async () => {
    const setup = await setupOfflineFailedWithAttachment({ offlineRetryQueueItem: async () => false })
    delete (window.dshPixel as { offlineListQueue?: unknown }).offlineListQueue
    await expectRetryFallsBackToEnqueue(setup)
  })

  it('队列列表异常回退入队：offlineListQueue 抛错与返回非数组两种情况、offlineRetryQueueItem 返回 false → 均回退 offlineEnqueue 且不产生未处理异常', async () => {
    // 「不产生未处理异常」：除 vitest 自身的未处理拒绝检测（会让整轮变红）外，这里显式再收一次；渲染层 tsconfig 没有 node 类型，经 globalThis 弱类型拿 process
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason)
    }
    const nodeProcess = (globalThis as unknown as { process?: { on(event: string, listener: (reason: unknown) => void): unknown; off(event: string, listener: (reason: unknown) => void): unknown } })
      .process
    nodeProcess?.on('unhandledRejection', onUnhandled)
    try {
      // 情况一：列表调用抛错
      const throwing = await setupOfflineFailedWithAttachment({ offlineRetryQueueItem: async () => false })
      throwing.offlineListQueue.mockRejectedValueOnce(new Error('ipc down'))
      await expectRetryFallsBackToEnqueue(throwing)
      // 情况二：返回非数组——两种情况各自独立 mount
      unmountChatPanel()
      const nonArray = await setupOfflineFailedWithAttachment({ offlineRetryQueueItem: async () => false })
      nonArray.offlineListQueue.mockResolvedValueOnce({ not: 'an array' })
      await expectRetryFallsBackToEnqueue(nonArray)
      await flush()
      expect(unhandled).toEqual([])
    } finally {
      nodeProcess?.off('unhandledRejection', onUnhandled)
    }
  })

  it('队列只有其它 localId 回退入队：列表里的行不是这一条（localId 不同、状态 queued）、offlineRetryQueueItem 返回 false → 回退 offlineEnqueue', async () => {
    const setup = await setupOfflineFailedWithAttachment({ offlineRetryQueueItem: async () => false })
    setup.offlineListQueue.mockResolvedValueOnce([{ localId: 'someone-else', targetId: 'r1', mode: 'room', requestId: 'x', text: 'other', status: 'queued', createdAt: 1 }])
    await expectRetryFallsBackToEnqueue(setup)
  })

  it('离线选附件不立即上传并入队', async () => {
    const call = vi.fn(async (_endpoint: string) => ({ ok: true, value: {} }))
    const enqueued: Record<string, unknown>[] = []
    const offlineEnqueue = vi.fn(async (item: Record<string, unknown>) => {
      enqueued.push(item)
      return { ok: true }
    })
    ;(window as { dshPixel?: unknown }).dshPixel = { call, offlineEnqueue }
    render(
      <ChatPanel lang="zh" mode="room" targetId="r1" title="Room 1" readOnly={false} roster={new Map()} online={false} imageLimits={IMAGE_LIMITS} />,
      document.body
    )
    await flush()
    // 离线选图：不调用 stage-image / stage-file，转 base64 进入待发送栏并计入暂存数
    selectFile(new File([new Uint8Array([1, 2, 3])], 'a.png', { type: 'image/png' }))
    await flush()
    await waitFor(() => expect(document.body.querySelector('[data-testid="chat-staged-status"]')?.textContent).toContain('1 个附件'))
    await waitFor(() => expect(document.body.querySelector('[data-testid="chat-pending-attachments"]')?.textContent).toContain('a.png'))
    expect(call.mock.calls.map((c) => c[0])).not.toContain('stage-image')
    expect(call.mock.calls.map((c) => c[0])).not.toContain('stage-file')
    expect(document.body.querySelector('[data-testid="chat-staged-status"]')?.textContent).toContain('1 个附件')
    expect(document.body.querySelector('[data-testid="chat-pending-attachments"]')?.textContent).toContain('a.png')
    // 取消选择（无文件）不产生任何暂存
    selectFile(null)
    await flush()
    await waitFor(() => expect(document.body.querySelector('[data-testid="chat-staged-status"]')?.textContent).toContain('1 个附件'))
    expect(document.body.querySelector('[data-testid="chat-staged-status"]')?.textContent).toContain('1 个附件')
    // 发送：文字与附件一起进本地队列（附件为 base64，不经远端），不调用 send
    typeDraft('offline with pic')
    await flush()
    await waitFor(() => expect(document.body.querySelector('[data-testid="chat-send-btn"]')).not.toBeNull())
    ;(document.body.querySelector('[data-testid="chat-send-btn"]') as HTMLButtonElement).click()
    await flush()
    await waitFor(() => expect(offlineEnqueue).toHaveBeenCalledTimes(1))
    expect(offlineEnqueue).toHaveBeenCalledTimes(1)
    expect(enqueued[0]).toMatchObject({ targetId: 'r1', mode: 'room', text: 'offline with pic' })
    expect(typeof enqueued[0]!.requestId).toBe('string')
    expect(enqueued[0]!.attachments).toEqual([{ kind: 'image', name: 'a.png', mediaType: 'image/png', data: 'AQID' }])
    expect(call.mock.calls.map((c) => c[0])).not.toContain('send')
    // 排队行显示「离线排队中」与附件名；入队成功后清空输入与附件栏
    const row = document.body.querySelector('[data-testid="chat-outbox-row"]')
    expect(row?.textContent).toContain('离线排队中')
    expect(document.body.querySelector('[data-testid="chat-outbox-attachments"]')?.textContent).toBe('a.png')
    expect((document.body.querySelector('[data-testid="chat-input"]') as HTMLInputElement).value).toBe('')
    expect(document.body.querySelector('[data-testid="chat-pending-attachments"]')).toBeNull()
    expect(document.body.querySelector('[data-testid="chat-staged-status"]')).toBeNull()
  })

  it('离线入队超限保留输入与附件栏', async () => {
    const call = vi.fn(async () => ({ ok: true, value: {} }))
    const onSendFailure = vi.fn()
    let reason: 'limit' | 'error' = 'limit'
    const offlineEnqueue = vi.fn(async () => ({ ok: false, reason }))
    ;(window as { dshPixel?: unknown }).dshPixel = { call, offlineEnqueue }
    const view = (
      <ChatPanel
        lang="zh"
        mode="room"
        targetId="r1"
        title="Room 1"
        readOnly={false}
        roster={new Map()}
        online={false}
        imageLimits={IMAGE_LIMITS}
        onSendFailure={onSendFailure}
      />
    )
    render(view, document.body)
    await flush()
    selectFile(new File([new Uint8Array([9])], 'notes.bin'))
    await flush()
    typeDraft('keep me')
    await flush()
    await waitFor(() => expect(document.body.querySelector('[data-testid="chat-send-btn"]')).not.toBeNull())
    ;(document.body.querySelector('[data-testid="chat-send-btn"]') as HTMLButtonElement).click()
    await flush()
    await waitFor(() => expect(offlineEnqueue).toHaveBeenCalledTimes(1))
    // 队列满：不新增排队行，输入文本与待发送附件栏保留，横幅提示可重试；不算真实发送失败
    expect(offlineEnqueue).toHaveBeenCalledTimes(1)
    expect(document.body.querySelector('[data-testid="chat-outbox-row"]')).toBeNull()
    expect((document.body.querySelector('[data-testid="chat-input"]') as HTMLInputElement).value).toBe('keep me')
    expect(document.body.querySelector('[data-testid="chat-pending-attachments"]')?.textContent).toContain('notes.bin')
    expect(document.body.querySelector('[data-testid="chat-error-banner"]')?.textContent).toContain('离线队列已满')
    expect(onSendFailure).not.toHaveBeenCalled()
    // 本地写入失败走另一条文案；附件栏同样保留
    reason = 'error'
    ;(document.body.querySelector('[data-testid="chat-send-btn"]') as HTMLButtonElement).click()
    await flush()
    await waitFor(() => expect(offlineEnqueue).toHaveBeenCalledTimes(2))
    expect(offlineEnqueue).toHaveBeenCalledTimes(2)
    expect(document.body.querySelector('[data-testid="chat-error-banner"]')?.textContent).toContain('离线入队失败')
    expect(document.body.querySelector('[data-testid="chat-pending-attachments"]')?.textContent).toContain('notes.bin')
    expect((document.body.querySelector('[data-testid="chat-input"]') as HTMLInputElement).value).toBe('keep me')
    expect(onSendFailure).not.toHaveBeenCalled()
  })
})

describe('ChatPanel feed 实时刷新（electron-chat-live-refresh）', () => {
  const roster = new Map<string, { name: string; color: string | null }>()

  afterEach(() => {
    vi.useRealTimers()
  })

  it('私聊收到 feedTick 递增时实时拉取最新消息，无需重进聊天', async () => {
    let replyArrived = false
    const mockCall = vi.fn(async (endpoint: string) => {
      if (endpoint === 'chat') {
        const items = replyArrived
          ? [
              { id: 'm1', kind: 'user', text: 'hello', seq: 1 },
              { id: 'm2', kind: 'bot', text: 'live bot reply', seq: 2 }
            ]
          : [{ id: 'm1', kind: 'user', text: 'hello', seq: 1 }]
        return { ok: true, value: { sessionId: 's1', items, cursor: null } }
      }
      return { ok: true, value: {} }
    })
    ;(window as { dshPixel?: unknown }).dshPixel = { call: mockCall }

    render(<ChatPanel lang="zh" mode="chat" targetId="b1" sessionId="s1" title="Bot 1" readOnly={false} roster={roster} online={true} feedTick={0} />, document.body)
    await flush()
    expect(document.body.textContent).not.toContain('live bot reply')

    replyArrived = true
    render(<ChatPanel lang="zh" mode="chat" targetId="b1" sessionId="s1" title="Bot 1" readOnly={false} roster={roster} online={true} feedTick={1} />, document.body)
    await waitFor(() => expect(document.body.textContent).toContain('live bot reply'))
  })

  it('群聊收到 feedTick 递增时携带 tip 增量拉取新消息', async () => {
    const calls: Record<string, unknown>[] = []
    let step = 0
    const mockCall = vi.fn(async (endpoint: string, payload: Record<string, unknown>) => {
      if (endpoint === 'room-chat') {
        calls.push(payload)
        if (step === 0) {
          step = 1
          return {
            ok: true,
            value: {
              roomId: 'r1',
              items: [{ id: 'rm1', kind: 'bot', botId: 'b1', name: 'A', text: 'first', seq: 1 }],
              tip: { seq: 1 },
              cursor: null
            }
          }
        }
        return {
          ok: true,
          value: {
            roomId: 'r1',
            incremental: true,
            items: [{ id: 'rm2', kind: 'bot', botId: 'b1', name: 'A', text: 'room live msg', seq: 2 }],
            tip: { seq: 2 },
            cursor: null
          }
        }
      }
      return { ok: true, value: {} }
    })
    ;(window as { dshPixel?: unknown }).dshPixel = { call: mockCall }

    render(<ChatPanel lang="zh" mode="room" targetId="r1" title="Room 1" readOnly={false} roster={roster} online={true} feedTick={0} />, document.body)
    // 条件等待：全量并发下固定 10ms 可能等不到首屏（t8b）
    await waitFor(() => expect(document.body.textContent).toContain('first'))
    expect(document.body.textContent).toContain('first')

    render(<ChatPanel lang="zh" mode="room" targetId="r1" title="Room 1" readOnly={false} roster={roster} online={true} feedTick={1} />, document.body)
    await waitFor(() => expect(document.body.textContent).toContain('room live msg'))
    expect(calls.at(-1)).toEqual({ roomId: 'r1', after: { seq: 1 } })
    expect(document.body.textContent).toContain('room live msg')
  })

  it('高频 feedTick 单飞+尾合并+节流，不并发刷爆请求', async () => {
    vi.useFakeTimers()
    let chatCalls = 0
    let resolveInFlight: (() => void) | null = null
    const mockCall = vi.fn(async (endpoint: string) => {
      if (endpoint === 'chat') {
        chatCalls += 1
        if (chatCalls === 2) {
          await new Promise<void>((r) => {
            resolveInFlight = r
          })
        }
        return { ok: true, value: { sessionId: 's1', items: [{ id: `m${chatCalls}`, kind: 'bot', text: `msg-${chatCalls}`, seq: chatCalls }], cursor: null } }
      }
      return { ok: true, value: {} }
    })
    ;(window as { dshPixel?: unknown }).dshPixel = { call: mockCall }

    render(<ChatPanel lang="zh" mode="chat" targetId="b1" sessionId="s1" title="Bot 1" readOnly={false} roster={roster} online={true} feedTick={0} />, document.body)
    await vi.advanceTimersByTimeAsync(50)
    expect(chatCalls).toBe(1)

    // 连续推 4 次 feedTick：第 1 次在途，后 3 次合并为 1 次尾请求
    render(<ChatPanel lang="zh" mode="chat" targetId="b1" sessionId="s1" title="Bot 1" readOnly={false} roster={roster} online={true} feedTick={1} />, document.body)
    await vi.advanceTimersByTimeAsync(10)
    render(<ChatPanel lang="zh" mode="chat" targetId="b1" sessionId="s1" title="Bot 1" readOnly={false} roster={roster} online={true} feedTick={2} />, document.body)
    render(<ChatPanel lang="zh" mode="chat" targetId="b1" sessionId="s1" title="Bot 1" readOnly={false} roster={roster} online={true} feedTick={3} />, document.body)
    render(<ChatPanel lang="zh" mode="chat" targetId="b1" sessionId="s1" title="Bot 1" readOnly={false} roster={roster} online={true} feedTick={4} />, document.body)
    await vi.advanceTimersByTimeAsync(10)
    expect(chatCalls).toBe(2)

    ;(resolveInFlight as (() => void) | null)?.()
    await vi.advanceTimersByTimeAsync(350)
    expect(chatCalls).toBe(3)
  })

  it('查看历史旧分段与离线状态下，feedTick 递增不拉取不覆盖', async () => {
    let chatCalls = 0
    const mockCall = vi.fn(async (endpoint: string, payload: Record<string, unknown>) => {
      if (endpoint === 'chat') {
        chatCalls += 1
        const part = (payload.cursor as { part?: number } | undefined)?.part
        return { ok: true, value: { sessionId: 'cur', items: [{ id: `m-${part ?? 'cur'}`, kind: 'bot', text: part === 0 ? 'old-part-text' : 'latest', seq: 1 }], cursor: null } }
      }
      return { ok: true, value: {} }
    })
    ;(window as { dshPixel?: unknown }).dshPixel = { call: mockCall }

    render(<ChatPanel lang="zh" mode="chat" targetId="b1" sessionId="cur" parts={['p0', 'p1']} title="Bot 1" readOnly={false} roster={roster} online={true} feedTick={0} />, document.body)
    await flush()
    const select = document.body.querySelector('[data-testid="chat-part-select"]') as HTMLSelectElement
    select.value = '0'
    select.dispatchEvent(new Event('change'))
    await waitFor(() => expect(document.body.textContent).toContain('old-part-text'))
    const afterOldPart = chatCalls
    expect(document.body.textContent).toContain('old-part-text')

    // 查看旧分段时推 feedTick 不拉取
    render(<ChatPanel lang="zh" mode="chat" targetId="b1" sessionId="cur" parts={['p0', 'p1']} title="Bot 1" readOnly={false} roster={roster} online={true} feedTick={1} />, document.body)
    await flush()
    expect(chatCalls).toBe(afterOldPart)
    expect(document.body.textContent).toContain('old-part-text')

    // 离线状态下推 feedTick 不拉取
    render(<ChatPanel lang="zh" mode="chat" targetId="b1" sessionId="cur" parts={['p0', 'p1']} title="Bot 1" readOnly={false} roster={roster} online={false} feedTick={2} />, document.body)
    await flush()
    expect(chatCalls).toBe(afterOldPart)
  })

  it('不在底部时收到实时新消息累加 newBadge', async () => {
    // 【适配理由：test-stability-fixes t2】Preact 的被动效果要等 afterPaint（定时器）才冲洗，原来三步各只等 10ms 真实时间，
    // 合计压在冲洗阈值边缘：空闲时勉强过，全套并行负载下效果还没冲洗就断言，角标尚未出现。改用假时钟推进并等到角标出现，断言不变。
    vi.useFakeTimers()
    try {
      let step = 0
      const mockCall = vi.fn(async (endpoint: string) => {
        if (endpoint === 'chat') {
          step += 1
          const items = step === 1
            ? [{ id: 'm1', kind: 'user', text: 'first', seq: 1 }]
            : [
                { id: 'm1', kind: 'user', text: 'first', seq: 1 },
                { id: 'm2', kind: 'bot', text: 'arrived while scrolled up', seq: 2 }
              ]
          return { ok: true, value: { sessionId: 's1', items, cursor: null } }
        }
        return { ok: true, value: {} }
      })
      ;(window as { dshPixel?: unknown }).dshPixel = { call: mockCall }
  
      render(<ChatPanel lang="en" mode="chat" targetId="b1" sessionId="s1" title="Bot 1" readOnly={false} roster={roster} online={true} feedTick={0} />, document.body)
      await vi.advanceTimersByTimeAsync(120)
      const list = document.body.querySelector('[data-testid="chat-list"]') as HTMLDivElement
      Object.defineProperty(list, 'scrollHeight', { value: 1000, configurable: true })
      Object.defineProperty(list, 'clientHeight', { value: 300, configurable: true })
      Object.defineProperty(list, 'scrollTop', { value: 0, configurable: true })
      list.dispatchEvent(new Event('scroll'))
      await vi.advanceTimersByTimeAsync(120)
  
      render(<ChatPanel lang="en" mode="chat" targetId="b1" sessionId="s1" title="Bot 1" readOnly={false} roster={roster} online={true} feedTick={1} />, document.body)
      await vi.advanceTimersByTimeAsync(120)
      await waitFor(() => expect(document.body.textContent).toContain('1 new'))
    } finally {
      vi.useRealTimers()
    }
  })
})

// 发送失败通知（electron-office-sound-engine，规格 send-failure-sound）：send / steer 被拒或没有通道时回调，离线入队成功与正常发送不回调
describe('ChatPanel 发送失败通知（electron-office-sound-engine）', () => {
  const q = (testid: string): HTMLElement => {
    const el = document.body.querySelector(`[data-testid="${testid}"]`)
    if (el === null) throw new Error(`missing ${testid}`)
    return el as HTMLElement
  }
  async function typeAndSend(text: string): Promise<void> {
    const input = q('chat-input') as HTMLInputElement
    input.value = text
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await flush()
    ;(q('chat-send-btn') as HTMLButtonElement).click()
    await flush()
  }

  it('send 返回失败与失败后再次发送再失败都通知 onSendFailure；再次发送成功不再通知，纯文字失败退回输入框不出重试入口', async () => {
    let fail = true
    const calls: string[] = []
    ;(window as { dshPixel?: unknown }).dshPixel = {
      call: async (endpoint: string) => {
        calls.push(endpoint)
        if (endpoint === 'room-chat') return { ok: true, value: { roomId: 'r1', items: [], cursor: null } }
        if (endpoint === 'send') return fail ? { ok: false, reason: 'unavailable', error: 'net' } : { ok: true, value: {} }
        return { ok: true, value: {} }
      }
    }
    const onSendFailure = vi.fn()
    render(<ChatPanel lang="en" mode="room" targetId="r1" title="Room 1" readOnly={false} roster={new Map()} onSendFailure={onSendFailure} />, document.body)
    await flush()
    await typeAndSend('hello')
    await waitFor(() => expect(onSendFailure).toHaveBeenCalledTimes(1))
    expect(calls.filter((c) => c === 'send')).toHaveLength(1)
    // 纯文字失败退回输入框草稿：不出未发送 / 重试入口
    await waitFor(() => expect((q('chat-input') as HTMLInputElement).value).toBe('hello'))
    expect(document.body.querySelector('[data-testid="chat-retry-btn"]')).toBeNull()
    expect(document.body.querySelector('[data-testid="chat-outbox-row"]')).toBeNull()
    // 再次点发送仍失败：再通知一次（与首发走同一条分发路径）
    ;(q('chat-send-btn') as HTMLButtonElement).click()
    await flush()
    await waitFor(() => expect(onSendFailure).toHaveBeenCalledTimes(2))
    expect(calls.filter((c) => c === 'send')).toHaveLength(2)
    // 再次发送成功：不通知，输入框清空、没有未发送行
    fail = false
    ;(q('chat-send-btn') as HTMLButtonElement).click()
    await flush()
    await waitFor(() => expect(calls.filter((c) => c === 'send')).toHaveLength(3))
    expect(onSendFailure).toHaveBeenCalledTimes(2)
    expect(document.body.querySelector('[data-testid="chat-retry-btn"]')).toBeNull()
    expect((q('chat-input') as HTMLInputElement).value).toBe('')
  })

  it('忙碌时 steer 被拒通知 onSendFailure 且保留失败横幅；steer 成功与离线入队成功不通知；没有通道时通知', async () => {
    let fail = true
    const calls: string[] = []
    ;(window as { dshPixel?: unknown }).dshPixel = {
      call: async (endpoint: string) => {
        calls.push(endpoint)
        if (endpoint === 'chat') return { ok: true, value: { sessionId: 'b1', items: [], cursor: null } }
        if (endpoint === 'steer') return fail ? { ok: false, reason: 'busy', error: 'busy' } : { ok: true, value: {} }
        return { ok: true, value: {} }
      },
      offlineEnqueue: async () => ({ ok: true })
    }
    const onSendFailure = vi.fn()
    render(<ChatPanel lang="en" mode="chat" targetId="b1" title="Bot 1" readOnly={false} roster={new Map()} busy={true} onSendFailure={onSendFailure} />, document.body)
    await flush()
    await typeAndSend('steer me')
    expect(calls.filter((c) => c === 'steer')).toHaveLength(1)
    expect(onSendFailure).toHaveBeenCalledTimes(1)
    expect(document.body.querySelector('[data-testid="chat-error-banner"]')).not.toBeNull()
    // steer 成功：不通知
    fail = false
    await typeAndSend('again')
    expect(onSendFailure).toHaveBeenCalledTimes(1)
    // 离线：入队成功不通知，本地行显示待发送
    render(null, document.body)
    render(<ChatPanel lang="en" mode="chat" targetId="b1" title="Bot 1" readOnly={false} roster={new Map()} online={false} onSendFailure={onSendFailure} />, document.body)
    await flush()
    await typeAndSend('offline')
    expect(onSendFailure).toHaveBeenCalledTimes(1)
    expect(document.body.querySelector('[data-testid="chat-outbox-row"]')?.className).toContain('queued')
    // 没有通道（window.dshPixel 不存在）：纯文字退回输入框草稿并通知
    delete (window as { dshPixel?: unknown }).dshPixel
    render(null, document.body)
    render(<ChatPanel lang="en" mode="chat" targetId="b1" title="Bot 1" readOnly={false} roster={new Map()} onSendFailure={onSendFailure} />, document.body)
    await flush()
    await typeAndSend('no channel')
    await waitFor(() => expect(onSendFailure).toHaveBeenCalledTimes(2))
    // 纯文字没有通道：同样退回输入框草稿，不留未发送行
    await waitFor(() => expect((q('chat-input') as HTMLInputElement).value).toBe('no channel'))
    expect(document.body.querySelector('[data-testid="chat-retry-btn"]')).toBeNull()
  })

  it('聊天缓存先显示再后台刷新', async () => {
    let releaseRefresh: () => void = () => {}
    const refreshGate = new Promise<void>((resolve) => {
      releaseRefresh = resolve
    })
    const order: string[] = []
    const offlineReadCache = vi.fn(async (endpoint: string) => {
      order.push(`cache:${endpoint}`)
      return { hit: true, value: { sessionId: 'b1', items: [{ id: 'm1', kind: 'bot', botId: 'b1', text: 'cached reply', time: 1 }], cursor: null } }
    })
    const call = vi.fn(async (endpoint: string) => {
      order.push(`call:${endpoint}`)
      await refreshGate
      return {
        ok: true,
        value: {
          sessionId: 'b1',
          items: [
            { id: 'm1', kind: 'bot', botId: 'b1', text: 'fresh reply', time: 1 },
            { id: 'm2', kind: 'bot', botId: 'b1', text: 'appended', time: 2 }
          ],
          cursor: null
        }
      }
    })
    ;(window as { dshPixel?: unknown }).dshPixel = { call, offlineReadCache }
    render(<ChatPanel lang="en" mode="chat" targetId="b1" title="Bot 1" readOnly={false} roster={new Map()} online={true} />, document.body)
    await flush()
    await waitFor(() => expect(msgRows().map((r) => r.id)).toEqual(['m1']))
    // 刷新尚未返回时缓存页已上屏；先读缓存再请求，载荷与刷新一致
    expect(msgRows().map((r) => r.id)).toEqual(['m1'])
    expect(msgRows()[0]!.text).toContain('cached reply')
    expect(order).toEqual(['cache:chat', 'call:chat'])
    expect(offlineReadCache).toHaveBeenCalledWith('chat', { botId: 'b1' })
    releaseRefresh()
    await flush()
    await waitFor(() => expect(msgRows().map((r) => r.id)).toEqual(['m1', 'm2']))
    // 刷新按消息 id 原地合并：m1 原位更新、m2 追加，不清空已显示内容
    expect(msgRows().map((r) => r.id)).toEqual(['m1', 'm2'])
    expect(msgRows()[0]!.text).toContain('fresh reply')
    expect(msgRows()[0]!.text).not.toContain('cached reply')
  })

  it('断线保留进行中回复并在恢复后合并续接', async () => {
    let online = true
    let served = 0
    const call = vi.fn(async () => {
      served += 1
      if (!online) return { ok: false, reason: 'network', error: 'offline' }
      return {
        ok: true,
        value:
          served === 1
            ? {
                sessionId: 'b1',
                items: [
                  { id: 'm1', kind: 'user', text: 'q', time: 1 },
                  { id: 'm2', kind: 'bot', botId: 'b1', text: 'streaming par', time: 2 }
                ],
                cursor: null
              }
            : {
                sessionId: 'b1',
                items: [
                  { id: 'm1', kind: 'user', text: 'q', time: 1 },
                  { id: 'm2', kind: 'bot', botId: 'b1', text: 'streaming partial and complete', time: 2 },
                  { id: 'm3', kind: 'bot', botId: 'b1', text: 'tail', time: 3 }
                ],
                cursor: null
              }
      }
    })
    ;(window as { dshPixel?: unknown }).dshPixel = { call, offlineReadCache: vi.fn(async () => ({ hit: false })) }
    const props = { lang: 'en' as const, mode: 'chat' as const, targetId: 'b1', title: 'Bot 1', readOnly: false, roster: new Map() }
    render(<ChatPanel {...props} online={true} />, document.body)
    await flush()
    await waitFor(() => expect(msgRows().map((r) => r.id)).toEqual(['m1', 'm2']))
    expect(msgRows().map((r) => r.id)).toEqual(['m1', 'm2'])
    expect(msgRows()[1]!.text).toContain('streaming par')
    // 断线：已显示内容与进行中的回复保留，不清空
    online = false
    render(<ChatPanel {...props} online={false} />, document.body)
    await flush()
    await waitFor(() => expect(msgRows().map((r) => r.id)).toEqual(['m1', 'm2']))
    expect(msgRows().map((r) => r.id)).toEqual(['m1', 'm2'])
    expect(msgRows()[1]!.text).toContain('streaming par')
    // 恢复在线后 feed 推送触发刷新：按消息 id 合并续接，不重复不丢失
    online = true
    render(<ChatPanel {...props} online={true} feedTick={1} />, document.body)
    await flush()
    await waitFor(() => expect(msgRows().map((r) => r.id)).toEqual(['m1', 'm2', 'm3']))
    expect(msgRows().map((r) => r.id)).toEqual(['m1', 'm2', 'm3'])
    expect(msgRows()[1]!.text).toContain('streaming partial and complete')
    expect(msgRows().filter((r) => r.id === 'm2')).toHaveLength(1)
  })

  it('阅读锚点沿缓存更早分页最多水合3页', async () => {
    // 锚点停在 c2 那一页；记录的游标按加载顺序（新 → 旧），恢复时从最近到更早逐页试
    window.localStorage.setItem('dsh-pixel-anchor:local:chat:b1:b1', JSON.stringify({ messageId: 'mid', cursors: ['c3', 'c2'] }))
    const cache: Record<string, unknown> = {
      'chat:{"botId":"b1"}': { sessionId: 'b1', items: [{ id: 'n1', kind: 'bot', botId: 'b1', text: 'newest', time: 9 }], cursor: 'c3' },
      'chat:{"botId":"b1","cursor":"c2"}': { sessionId: 'b1', items: [{ id: 'mid', kind: 'bot', botId: 'b1', text: 'middle page', time: 5 }], cursor: 'c1' },
      'chat:{"botId":"b1","cursor":"c3"}': { sessionId: 'b1', items: [{ id: 'l1', kind: 'bot', botId: 'b1', text: 'between', time: 7 }], cursor: 'c2' }
    }
    const readKeys: string[] = []
    const offlineReadCache = vi.fn(async (endpoint: string, payload: Record<string, unknown>) => {
      const key = `${endpoint}:${JSON.stringify(payload)}`
      readKeys.push(key)
      return { hit: key in cache, value: cache[key] }
    })
    const call = vi.fn(async () => ({ ok: false, reason: 'network', error: 'offline' }))
    ;(window as { dshPixel?: unknown }).dshPixel = { call, offlineReadCache }
    render(<ChatPanel lang="en" mode="chat" targetId="b1" title="Bot 1" readOnly={false} roster={new Map()} online={false} />, document.body)
    await flush(40)
    await waitFor(() => expect(msgRows().map((r) => r.id)).toEqual(['mid', 'n1']))
    // 首页缓存上屏 → 从最近的游标 c2 水合一页即找到锚点并停止，不再试 c3
    expect(msgRows().map((r) => r.id)).toEqual(['mid', 'n1'])
    expect(readKeys).toEqual(['chat:{"botId":"b1"}', 'chat:{"botId":"b1","cursor":"c2"}'])
    // 除 loadLatest 自身的那次刷新请求外，水合全部命中缓存、不再发请求
    expect(call).toHaveBeenCalledTimes(1)
  })

  it('阅读锚点找不到回落最新底部', async () => {
    // 锚点指向不存在的消息；记录了 5 个游标，只试最近 3 个（离线且都未命中），之后回落最新底部、不清空、不报错
    window.localStorage.setItem(
      'dsh-pixel-anchor:local:chat:b1:b1',
      JSON.stringify({ messageId: 'missing', cursors: ['c5', 'c4', 'c3', 'c2', 'c1'] })
    )
    const readKeys: string[] = []
    const offlineReadCache = vi.fn(async (endpoint: string, payload: Record<string, unknown>) => {
      const key = `${endpoint}:${JSON.stringify(payload)}`
      readKeys.push(key)
      return key === 'chat:{"botId":"b1"}'
        ? { hit: true, value: { sessionId: 'b1', items: [{ id: 'n1', kind: 'bot', botId: 'b1', text: 'newest', time: 9 }], cursor: 'c5' } }
        : { hit: false }
    })
    const call = vi.fn(async () => ({ ok: false, reason: 'network', error: 'offline' }))
    ;(window as { dshPixel?: unknown }).dshPixel = { call, offlineReadCache }
    render(<ChatPanel lang="en" mode="chat" targetId="b1" title="Bot 1" readOnly={false} roster={new Map()} online={false} />, document.body)
    await flush(60)
    await waitFor(() => expect(readKeys.filter((k) => k.includes('cursor'))).toEqual(['chat:{"botId":"b1","cursor":"c1"}', 'chat:{"botId":"b1","cursor":"c2"}', 'chat:{"botId":"b1","cursor":"c3"}']))
    const earlierReads = readKeys.filter((k) => k.includes('cursor'))
    expect(earlierReads).toEqual(['chat:{"botId":"b1","cursor":"c1"}', 'chat:{"botId":"b1","cursor":"c2"}', 'chat:{"botId":"b1","cursor":"c3"}'])
    // loadLatest 自身的 1 次刷新 + 水合 3 页各 1 次（缓存未命中且离线）
    expect(call).toHaveBeenCalledTimes(4)
    expect(msgRows().map((r) => r.id)).toEqual(['n1'])
    expect(document.body.querySelector('[data-testid="chat-list"]')).toBeTruthy()
  })
})

// 输入框草稿（pixel-office-chat-draft）：输入即持久化、按会话隔离、发送受理即清除、纯文字失败退回草稿、离线入队边界、
// 带附件失败保留未发送行、未编辑文字复用 requestId。
// [req:pixel-office#pixel-office-chat-draft] [req:pixel-office#pixel-office-send-failure] [req:pixel-office#pixel-office-offline-queue]
describe('ChatPanel 输入框草稿（pixel-office-chat-draft）', () => {
  const q = (testid: string): HTMLElement => {
    const el = document.body.querySelector(`[data-testid="${testid}"]`)
    if (el === null) throw new Error(`missing ${testid}`)
    return el as HTMLElement
  }
  const inputValue = (): string => (q('chat-input') as HTMLInputElement).value
  const roomProps = { lang: 'en' as const, mode: 'room' as const, title: 'Room', readOnly: false, roster: new Map<string, { name: string; color: string | null }>() }
  const keyOf = (targetId: string, hostId?: string): string => chatDraftKey(hostId, 'room', targetId)
  const reads = vi.fn(async (endpoint: string) =>
    endpoint === 'room-chat' || endpoint === 'chat' ? { ok: true, value: { items: [], cursor: null } } : { ok: true, value: {} }
  )
  async function type(text: string): Promise<void> {
    const input = q('chat-input') as HTMLInputElement
    input.value = text
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await flush()
  }
  async function clickSend(): Promise<void> {
    ;(q('chat-send-btn') as HTMLButtonElement).click()
    await flush()
  }

  it('输入即持久化草稿并按会话隔离恢复', async () => {
    ;(window as { dshPixel?: unknown }).dshPixel = { call: reads }
    render(<ChatPanel {...roomProps} targetId="r1" />, document.body)
    await flush()
    await type('alpha for r1')
    // 输入即写入 localStorage（不依赖连接状态），键按 host + mode + targetId
    expect(readChatDraft(keyOf('r1'))).toEqual({ text: 'alpha for r1' })
    render(<ChatPanel {...roomProps} targetId="r2" />, document.body)
    await flush()
    expect(inputValue()).toBe('')
    await type('beta for r2')
    render(<ChatPanel {...roomProps} targetId="r1" />, document.body)
    await flush()
    expect(inputValue()).toBe('alpha for r1')
    render(<ChatPanel {...roomProps} targetId="r2" />, document.body)
    await flush()
    expect(inputValue()).toBe('beta for r2')
    // 重开页面（卸载再挂载）仍恢复；换主机不串稿
    render(null, document.body)
    render(<ChatPanel {...roomProps} targetId="r1" />, document.body)
    await flush()
    expect(inputValue()).toBe('alpha for r1')
    render(<ChatPanel {...roomProps} targetId="r1" hostId="other-host" />, document.body)
    await flush()
    expect(inputValue()).toBe('')
    // 清空输入即删除该会话草稿
    render(<ChatPanel {...roomProps} targetId="r2" />, document.body)
    await flush()
    await type('')
    expect(readChatDraft(keyOf('r2'))).toEqual({ text: '' })
  })

  it('发送成功后清除该会话草稿', async () => {
    const sent: Record<string, unknown>[] = []
    ;(window as { dshPixel?: unknown }).dshPixel = {
      call: vi.fn(async (endpoint: string, payload: Record<string, unknown>) => {
        if (endpoint === 'send') sent.push(payload)
        return reads(endpoint)
      })
    }
    render(<ChatPanel {...roomProps} targetId="r1" />, document.body)
    await flush()
    await type('hello')
    expect(readChatDraft(keyOf('r1')).text).toBe('hello')
    await clickSend()
    expect(sent).toHaveLength(1)
    expect(inputValue()).toBe('')
    expect(readChatDraft(keyOf('r1'))).toEqual({ text: '' })
    render(null, document.body)
    render(<ChatPanel {...roomProps} targetId="r1" />, document.body)
    await flush()
    expect(inputValue()).toBe('')
  })

  it('纯文字发送失败退回输入框草稿并移除未发送行', async () => {
    const sent: Record<string, unknown>[] = []
    const onSendFailure = vi.fn()
    ;(window as { dshPixel?: unknown }).dshPixel = {
      call: vi.fn(async (endpoint: string, payload: Record<string, unknown>) => {
        if (endpoint === 'send') {
          sent.push(payload)
          return { ok: false, reason: 'network', error: 'x' }
        }
        return reads(endpoint)
      })
    }
    render(<ChatPanel {...roomProps} targetId="r1" onSendFailure={onSendFailure} />, document.body)
    await flush()
    await type('keep me')
    await clickSend()
    expect(sent).toHaveLength(1)
    // 不出现未发送行与重试入口，文字退回输入框并成为草稿（带原 requestId 供未编辑重发复用）；失败音照旧
    await waitFor(() => expect(inputValue()).toBe('keep me'))
    expect(document.body.querySelector('[data-testid="chat-outbox-row"]')).toBeNull()
    expect(document.body.querySelector('[data-testid="chat-retry-btn"]')).toBeNull()
    expect(readChatDraft(keyOf('r1'))).toEqual({ text: 'keep me', requestId: sent[0]!.requestId as string })
    expect(onSendFailure).toHaveBeenCalledTimes(1)
    // 切走再回仍在；不是自动重发
    render(<ChatPanel {...roomProps} targetId="r2" />, document.body)
    await flush()
    render(<ChatPanel {...roomProps} targetId="r1" />, document.body)
    await flush()
    expect(inputValue()).toBe('keep me')
    expect(sent).toHaveLength(1)
  })

  it('离线入队被拒保留输入与草稿且不新增排队行', async () => {
    let failOnline = true
    const sent: Record<string, unknown>[] = []
    const offlineEnqueue = vi.fn(async () => ({ ok: false, reason: 'limit' as const }))
    ;(window as { dshPixel?: unknown }).dshPixel = {
      call: vi.fn(async (endpoint: string, payload: Record<string, unknown>) => {
        if (endpoint === 'send') {
          sent.push(payload)
          return failOnline ? { ok: false, reason: 'network', error: 'x' } : { ok: true, value: {} }
        }
        return reads(endpoint)
      }),
      offlineEnqueue
    }
    const props = { ...roomProps, targetId: 'r1' }
    render(<ChatPanel {...props} online={true} />, document.body)
    await flush()
    await type('keep me')
    await clickSend()
    // 先让在线失败把带 requestId 的草稿退回来
    await waitFor(() => expect(readChatDraft(keyOf('r1')).requestId).toBe(sent[0]!.requestId as string))
    // 离线：入队被拒 → 输入、草稿、原 requestId 都保留，不新增排队行
    render(<ChatPanel {...props} online={false} />, document.body)
    await flush()
    await clickSend()
    expect(offlineEnqueue).toHaveBeenCalledTimes(1)
    expect(document.body.querySelector('[data-testid="chat-outbox-row"]')).toBeNull()
    expect(inputValue()).toBe('keep me')
    expect(readChatDraft(keyOf('r1'))).toEqual({ text: 'keep me', requestId: sent[0]!.requestId as string })
    expect(document.body.querySelector('[data-testid="chat-error-banner"]')?.textContent).toContain('queue is full')
    // 没有入队通道同样视为失败：不标排队、不写映射
    delete (window as { dshPixel?: unknown }).dshPixel
    ;(window as { dshPixel?: unknown }).dshPixel = { call: reads }
    render(null, document.body)
    render(<ChatPanel {...props} online={false} />, document.body)
    await flush()
    await clickSend()
    expect(document.body.querySelector('[data-testid="chat-outbox-row"]')).toBeNull()
    expect(inputValue()).toBe('keep me')
    expect(readChatDraft(keyOf('r1')).text).toBe('keep me')
  })

  it('离线入队成功记录映射并在队列失败后回退对应会话草稿', async () => {
    const enqueued: Record<string, unknown>[] = []
    let queue: { localId: string; status: string; text: string; requestId: string }[] = []
    const offlineRemoveQueueItem = vi.fn(async () => true)
    ;(window as { dshPixel?: unknown }).dshPixel = {
      call: reads,
      offlineEnqueue: vi.fn(async (item: Record<string, unknown>) => {
        enqueued.push(item)
        // 与主进程一致：入队成功后离线队列里就有这一行（否则恢复在线时的映射清理会把它当作已不存在的行）
        queue = [...queue, { localId: item.localId as string, status: 'queued', text: item.text as string, requestId: item.requestId as string }]
        return { ok: true }
      }),
      offlineListQueue: vi.fn(async () => queue),
      offlineRemoveQueueItem
    }
    const props = { ...roomProps, targetId: 'r1' }
    render(<ChatPanel {...props} online={false} />, document.body)
    await flush()
    await type('queued note')
    await clickSend()
    expect(enqueued).toHaveLength(1)
    // 入队成功：输入清空、草稿清除、记下 localId → 草稿键映射
    expect(inputValue()).toBe('')
    expect(readChatDraft(keyOf('r1'))).toEqual({ text: '' })
    expect(queuedDraftKeyOf(undefined, enqueued[0]!.localId as string)).toBe(keyOf('r1'))
    // 用户在别的会话里先写了一段：r2 的输入不受回收影响
    render(<ChatPanel {...roomProps} targetId="r2" />, document.body)
    await flush()
    await type('typing in r2')
    // 补发失败：重新打开面板（恢复在线）时的首次轮询把该行从队列移除并把文字退回 r1 的草稿
    queue = queue.map((row) => ({ ...row, status: 'failed' }))
    render(null, document.body)
    render(<ChatPanel {...roomProps} targetId="r2" online={true} />, document.body)
    await flush()
    // 预算 1000ms 须早于产品 1500ms 兜底轮询，否则「立即读取」坏掉时会被兜底救回
    await waitFor(() => expect(offlineRemoveQueueItem).toHaveBeenCalledWith(enqueued[0]!.localId), { timeout: 1_000 })
    expect(readChatDraft(keyOf('r1'))).toEqual({ text: 'queued note', requestId: enqueued[0]!.requestId })
    expect(queuedDraftKeyOf(undefined, enqueued[0]!.localId as string)).toBeNull()
    expect(inputValue()).toBe('typing in r2')
    render(<ChatPanel {...props} online={true} />, document.body)
    await flush()
    expect(inputValue()).toBe('queued note')
  })

  it('忙碌时 steer 被拒同样把纯文字退回草稿', async () => {
    const call = vi.fn(async (endpoint: string) => {
      if (endpoint === 'chat') return { ok: true, value: { sessionId: 'b1', items: [], cursor: null } }
      if (endpoint === 'steer') return { ok: false, reason: 'busy', error: 'busy' }
      return { ok: true, value: {} }
    })
    ;(window as { dshPixel?: unknown }).dshPixel = { call }
    const onSendFailure = vi.fn()
    render(<ChatPanel lang="en" mode="chat" targetId="b1" title="Bot 1" readOnly={false} roster={new Map()} busy={true} onSendFailure={onSendFailure} />, document.body)
    await flush()
    await type('steer me')
    await clickSend()
    await waitFor(() => expect(inputValue()).toBe('steer me'))
    expect(document.body.querySelector('[data-testid="chat-outbox-row"]')).toBeNull()
    expect(document.body.querySelector('[data-testid="chat-error-banner"]')).not.toBeNull()
    expect(onSendFailure).toHaveBeenCalledTimes(1)
  })

  it('带附件发送失败保留未发送行不退回输入框', async () => {
    const call = vi.fn(async (endpoint: string) => {
      if (endpoint === 'stage-image') return { ok: true, value: { id: 'att-1' } }
      if (endpoint === 'send') return { ok: false, reason: 'server-error', error: 'x' }
      return reads(endpoint)
    })
    ;(window as { dshPixel?: unknown }).dshPixel = { call }
    render(<ChatPanel {...roomProps} targetId="r1" imageLimits={IMAGE_LIMITS} />, document.body)
    await flush()
    selectFile(new File([new Uint8Array([1, 2, 3])], 'a.png', { type: 'image/png' }))
    await waitFor(() => expect(call.mock.calls.map((c) => c[0])).toContain('stage-image'))
    await type('with pic')
    await clickSend()
    await waitFor(() => expect(document.body.querySelector('[data-testid="chat-retry-btn"]')).not.toBeNull())
    expect(document.body.querySelector('[data-testid="chat-outbox-row"]')?.textContent).toContain('Not sent')
    expect(inputValue()).toBe('')
    expect(readChatDraft(keyOf('r1'))).toEqual({ text: '' })
  })

  it('失败回退草稿再次发送复用原 requestId', async () => {
    const sent: Record<string, unknown>[] = []
    let fail = true
    ;(window as { dshPixel?: unknown }).dshPixel = {
      call: vi.fn(async (endpoint: string, payload: Record<string, unknown>) => {
        if (endpoint === 'send') {
          sent.push(payload)
          return fail ? { ok: false, reason: 'network', error: 'x' } : { ok: true, value: {} }
        }
        return reads(endpoint)
      })
    }
    render(<ChatPanel {...roomProps} targetId="r1" />, document.body)
    await flush()
    await type('reuse me')
    await clickSend()
    expect(sent).toHaveLength(1)
    await waitFor(() => expect(inputValue()).toBe('reuse me'))
    // 未编辑：再次发送复用原 requestId，且只发送一次
    fail = false
    await clickSend()
    expect(sent).toHaveLength(2)
    expect(sent[1]!.requestId).toBe(sent[0]!.requestId)
    expect(inputValue()).toBe('')
    // 编辑过的文字按新消息生成新 requestId
    fail = true
    await type('reuse me edited')
    await clickSend()
    expect(sent).toHaveLength(3)
    expect(sent[2]!.requestId).not.toBe(sent[0]!.requestId)
    await waitFor(() => expect(inputValue()).toBe('reuse me edited'))
    // 待复用 requestId 只在输入与存下的草稿一致时才用：存储里的文字已经是另一段（比如别处改过）就按新消息生成
    writeChatDraft(keyOf('r1'), { text: 'something else', requestId: 'r-manual' })
    await clickSend()
    expect(sent).toHaveLength(4)
    expect(sent[3]!.requestId).not.toBe('r-manual')
  })

  // 实现评审 R1（B1）：PixelShell 挂 ChatPanel 不带 key，切会话复用同一实例；切走期间后台失败的回退必须更新 draftRecord 正记着的
  // 那个会话键，否则切回时用的是内存里的旧空串，再打一个字就把退回文字永久覆盖
  const pendingSend = (): { fail: (value: unknown) => void; call: ReturnType<typeof vi.fn> } => {
    const holder: { fail?: (value: unknown) => void } = {}
    const call = vi.fn((endpoint: string) => (endpoint === 'send' ? new Promise((resolve) => { holder.fail = resolve }) : reads(endpoint)))
    ;(window as { dshPixel?: unknown }).dshPixel = { call }
    return { fail: (value) => holder.fail!(value), call }
  }

  it('切走期间发送失败，切回时输入框恢复退回的文字', async () => {
    const { fail } = pendingSend()
    render(<ChatPanel {...roomProps} targetId="r1" />, document.body)
    await flush()
    await type('lost?')
    await clickSend()
    render(<ChatPanel {...roomProps} targetId="r2" />, document.body)
    await flush()
    fail({ ok: false, reason: 'unavailable', error: 'x' })
    await flush()
    expect(readChatDraft(keyOf('r1')).text).toBe('lost?')
    render(<ChatPanel {...roomProps} targetId="r1" />, document.body)
    await flush()
    expect(inputValue()).toBe('lost?')
  })

  it('切走期间发送失败，切回后继续键入不覆盖退回的文字', async () => {
    const { fail } = pendingSend()
    render(<ChatPanel {...roomProps} targetId="r1" />, document.body)
    await flush()
    await type('lost?')
    await clickSend()
    render(<ChatPanel {...roomProps} targetId="r2" />, document.body)
    await flush()
    fail({ ok: false, reason: 'unavailable', error: 'x' })
    await flush()
    render(<ChatPanel {...roomProps} targetId="r1" />, document.body)
    await flush()
    await type(`${inputValue()}n`)
    expect(readChatDraft(keyOf('r1')).text).toContain('lost?')
    expect(inputValue()).toBe('lost?n')
  })

  // 实现评审 R1（B2）：离线发送要等 offlineEnqueue 返回才清输入（electron-offline-first），等待期间没有防重入——
  // 连点两次 / 连按回车会入队两条，requestId 不同，联网后两条都发出
  it('离线连点发送只入队一条', async () => {
    let done!: (value: unknown) => void
    const enqueue = vi.fn(() => new Promise((resolve) => { done = resolve }))
    ;(window as { dshPixel?: unknown }).dshPixel = { call: reads, offlineEnqueue: enqueue }
    render(<ChatPanel {...roomProps} targetId="r1" online={false} />, document.body)
    await flush()
    await type('once')
    await clickSend()
    await clickSend()
    expect(enqueue).toHaveBeenCalledTimes(1)
    done({ ok: true })
    await flush()
    expect(enqueue).toHaveBeenCalledTimes(1)
    expect(inputValue()).toBe('')
    // 入队完成后可以继续发下一条
    await type('twice')
    await clickSend()
    expect(enqueue).toHaveBeenCalledTimes(2)
    done({ ok: true })
  })

  // 实现评审 R1（N1）：读队列失败（抛异常 / 返回非数组）不能当成空队列——pruneQueuedDraftKeys 会清光 localId→草稿键映射，
  // 之后失败的纯文字行就退不回草稿；失败时跳过本轮，下一轮成功再继续
  const queueReadFailure = async (listQueue: ReturnType<typeof vi.fn>): Promise<void> => {
    rememberQueuedDraftKey(undefined, 'q1', keyOf('r1'))
    ;(window as { dshPixel?: unknown }).dshPixel = { call: reads, offlineListQueue: listQueue, offlineRemoveQueueItem: vi.fn(async () => true) }
    render(<ChatPanel {...roomProps} targetId="r1" online={true} />, document.body)
    await flush()
    await flush()
    expect(listQueue).toHaveBeenCalled()
    expect(queuedDraftKeyOf(undefined, 'q1')).toBe(keyOf('r1'))
  }

  it('离线队列读取失败（抛异常）时跳过本轮并保留映射', async () => {
    await queueReadFailure(vi.fn(async () => { throw new Error('ipc') }))
  })

  it('离线队列读取失败（非数组）时跳过本轮并保留映射', async () => {
    await queueReadFailure(vi.fn(async () => ({ ok: true }) as unknown as never[]))
  })

  // 实现评审 R2（NIT2）：入队在途时恰好恢复在线再点一次——拦截不能只看离线，否则走在线分支再发一份
  it('入队途中恢复在线再点发送仍只入队一次、不走在线发送', async () => {
    let done!: (value: unknown) => void
    const enqueue = vi.fn(() => new Promise((resolve) => { done = resolve }))
    const call = vi.fn(async (endpoint: string) => reads(endpoint))
    ;(window as { dshPixel?: unknown }).dshPixel = { call, offlineEnqueue: enqueue }
    render(<ChatPanel {...roomProps} targetId="r1" online={false} />, document.body)
    await flush()
    await type('once')
    await clickSend()
    expect(enqueue).toHaveBeenCalledTimes(1)
    render(<ChatPanel {...roomProps} targetId="r1" online={true} />, document.body)
    await flush()
    await clickSend()
    expect(enqueue).toHaveBeenCalledTimes(1)
    expect(call.mock.calls.filter((c) => c[0] === 'send')).toHaveLength(0)
    done({ ok: true })
    await flush()
    expect(enqueue).toHaveBeenCalledTimes(1)
    expect(inputValue()).toBe('')
  })

  // 实现评审 R2（NIT3）：offlineEnqueue 抛异常按入队失败处理——临时行移除、输入与草稿保留、横幅提示，之后还能再发
  it('离线入队抛异常时移除临时行并保留输入与草稿，之后可再次发送', async () => {
    let reject!: (reason: unknown) => void
    const enqueue = vi
      .fn()
      .mockImplementationOnce(() => new Promise((_, r) => { reject = r }))
      .mockResolvedValueOnce({ ok: true })
    ;(window as { dshPixel?: unknown }).dshPixel = { call: reads, offlineEnqueue: enqueue }
    render(<ChatPanel {...roomProps} targetId="r1" online={false} />, document.body)
    await flush()
    await type('keep me')
    await clickSend()
    expect(document.body.querySelector('[data-testid="chat-outbox-row"]')).not.toBeNull()
    reject(new Error('ipc down'))
    await flush()
    expect(document.body.querySelector('[data-testid="chat-outbox-row"]')).toBeNull()
    expect(inputValue()).toBe('keep me')
    expect(readChatDraft(keyOf('r1')).text).toBe('keep me')
    expect(q('chat-error-banner').textContent).toContain('Could not queue the message offline')
    await clickSend()
    expect(enqueue).toHaveBeenCalledTimes(2)
  })
})

describe('进入对话先本地后同步（chat-entry-cache-first）', () => {
  const q = (testid: string): HTMLElement | null => document.body.querySelector(`[data-testid="${testid}"]`) as HTMLElement | null
  const emptyEl = (): HTMLElement | null => document.body.querySelector('.pixel-chat__empty') as HTMLElement | null
  const propsFor = (targetId: string) => ({
    lang: 'en' as const,
    mode: 'chat' as const,
    targetId,
    title: `Bot ${targetId}`,
    readOnly: false,
    roster: new Map<string, { name: string; color: string | null }>(),
    online: true
  })

  it('chat-entry-cache-first：有缓存先显、慢同步期间内容可读并原地合并；无缓存先显示加载态而非空态', async () => {
    let releaseRefresh: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      releaseRefresh = resolve
    })
    const offlineReadCache = vi.fn(async () => ({
      hit: true,
      value: { sessionId: 'b1', items: [{ id: 'm1', kind: 'bot', botId: 'b1', text: 'cached reply', time: 1 }], cursor: null }
    }))
    const call = vi.fn(async () => {
      await gate
      return {
        ok: true,
        value: {
          sessionId: 'b1',
          items: [
            { id: 'm1', kind: 'bot', botId: 'b1', text: 'fresh reply', time: 1 },
            { id: 'm2', kind: 'bot', botId: 'b1', text: 'appended', time: 2 }
          ],
          cursor: null
        }
      }
    })
    ;(window as { dshPixel?: unknown }).dshPixel = { call, offlineReadCache }
    render(<ChatPanel {...propsFor('b1')} />, document.body)
    await waitFor(() => expect(msgRows().map((r) => r.id)).toEqual(['m1']))
    // 缓存先上屏，慢同步期间内容可读；不显示加载占位与空态
    expect(msgRows()[0]!.text).toContain('cached reply')
    expect(q('chat-loading')).toBeNull()
    expect(emptyEl()).toBeNull()
    releaseRefresh()
    await waitFor(() => expect(msgRows().map((r) => r.id)).toEqual(['m1', 'm2']))
    expect(msgRows()[0]!.text).toContain('fresh reply')
    expect(q('chat-loading')).toBeNull()

    // 无缓存进入：先显示明确加载态，不是空白也不先显示空态；首次结果确认无消息后才显示空态
    render(null, document.body)
    document.body.innerHTML = ''
    let releaseEmpty: () => void = () => {}
    const gate2 = new Promise<void>((resolve) => {
      releaseEmpty = resolve
    })
    const offlineReadCache2 = vi.fn(async () => ({ hit: false }))
    const call2 = vi.fn(async () => {
      await gate2
      return { ok: true, value: { sessionId: 'b2', items: [], cursor: null } }
    })
    ;(window as { dshPixel?: unknown }).dshPixel = { call: call2, offlineReadCache: offlineReadCache2 }
    render(<ChatPanel {...propsFor('b2')} />, document.body)
    await flush()
    expect(q('chat-loading')?.textContent).toContain('Loading')
    expect(emptyEl()).toBeNull()
    releaseEmpty()
    await waitFor(() => expect(emptyEl()).not.toBeNull())
    expect(q('chat-loading')).toBeNull()
  })

  it('chat-entry-cache-first：刷新失败保留缓存并显示同步失败提示与重试；重试成功清除且不重读旧缓存；无缓存失败显示可读失败而非空态', async () => {
    let attempt = 0
    const offlineReadCache = vi.fn(async () => ({
      hit: true,
      value: { sessionId: 'b1', items: [{ id: 'm1', kind: 'bot', botId: 'b1', text: 'cached reply', time: 1 }], cursor: null }
    }))
    const call = vi.fn(async () => {
      attempt += 1
      if (attempt === 1) return { ok: false, reason: 'network', error: 'offline' }
      return {
        ok: true,
        value: {
          sessionId: 'b1',
          items: [
            { id: 'm1', kind: 'bot', botId: 'b1', text: 'cached reply', time: 1 },
            { id: 'm2', kind: 'bot', botId: 'b1', text: 'fresh beta', time: 2 }
          ],
          cursor: null
        }
      }
    })
    ;(window as { dshPixel?: unknown }).dshPixel = { call, offlineReadCache }
    render(<ChatPanel {...propsFor('b1')} />, document.body)
    await waitFor(() => expect(q('chat-sync-failed')).not.toBeNull())
    // 失败不清空已显示缓存、不显示空态
    expect(msgRows().map((r) => r.id)).toEqual(['m1'])
    expect(q('chat-sync-failed')?.textContent).toContain('Sync failed, showing cached content')
    expect(emptyEl()).toBeNull()
    const retry = q('chat-sync-retry')
    expect(retry?.getAttribute('aria-label')).toBe('Retry')
    ;(retry as HTMLButtonElement).click()
    await waitFor(() => expect(q('chat-sync-failed')).toBeNull())
    expect(msgRows().map((r) => r.id)).toEqual(['m1', 'm2'])
    // 已有内容的手动重试直接走网络刷新，不重读旧缓存
    expect(offlineReadCache).toHaveBeenCalledTimes(1)

    // 无缓存且首次刷新失败：显示可读失败提示 + 重试而非空态，重试成功后清除
    render(null, document.body)
    document.body.innerHTML = ''
    let attempts2 = 0
    const offlineReadCache2 = vi.fn(async () => ({ hit: false }))
    const call2 = vi.fn(async () => {
      attempts2 += 1
      if (attempts2 === 1) return { ok: false, reason: 'network', error: 'offline' }
      return {
        ok: true,
        value: { sessionId: 'b3', items: [{ id: 'n1', kind: 'bot', botId: 'b3', text: 'recovered', time: 3 }], cursor: null }
      }
    })
    ;(window as { dshPixel?: unknown }).dshPixel = { call: call2, offlineReadCache: offlineReadCache2 }
    render(<ChatPanel {...propsFor('b3')} />, document.body)
    await waitFor(() => expect(q('chat-sync-failed')).not.toBeNull())
    expect(q('chat-sync-failed')?.textContent).toContain('Sync failed, please retry')
    expect(emptyEl()).toBeNull()
    ;(q('chat-sync-retry') as HTMLButtonElement).click()
    await waitFor(() => expect(msgRows().map((r) => r.id)).toEqual(['n1']))
    expect(q('chat-sync-failed')).toBeNull()
  })

  it('chat-entry-cache-first：切换目标首帧不显示旧会话，旧响应晚到不覆盖当前目标，草稿按目标保持', async () => {
    let releaseA: () => void = () => {}
    const gateA = new Promise<void>((resolve) => {
      releaseA = resolve
    })
    const offlineReadCache = vi.fn(async () => ({ hit: false }))
    const call = vi.fn(async (_endpoint: string, payload: Record<string, unknown>) => {
      if (payload['botId'] === 'b1') {
        await gateA
        return { ok: true, value: { sessionId: 'b1', items: [{ id: 'a1', kind: 'bot', botId: 'b1', text: 'from A', time: 1 }], cursor: null } }
      }
      return { ok: true, value: { sessionId: 'b2', items: [{ id: 'b1', kind: 'bot', botId: 'b2', text: 'from B', time: 2 }], cursor: null } }
    })
    ;(window as { dshPixel?: unknown }).dshPixel = { call, offlineReadCache }
    render(<ChatPanel {...propsFor('b1')} />, document.body)
    await flush()
    expect(q('chat-loading')).not.toBeNull()
    // 切到 B：首帧立即隐藏 A 的消息并显示 B 的加载态（即使 A 的响应尚未返回）
    render(<ChatPanel {...propsFor('b2')} />, document.body)
    expect(msgRows().map((r) => r.id)).not.toContain('a1')
    expect(q('chat-loading')).not.toBeNull()
    await waitFor(() => expect(msgRows().map((r) => r.id)).toEqual(['b1']))
    expect(msgRows()[0]!.text).toContain('from B')
    // A 的旧响应晚到：丢弃，不覆盖 B
    releaseA()
    await flush(40)
    expect(msgRows().map((r) => r.id)).toEqual(['b1'])
    expect(document.body.textContent).not.toContain('from A')
    // 草稿按目标保持：B 的草稿不串到 A，切回 B 仍在
    typeDraft('draft for B')
    await flush()
    render(<ChatPanel {...propsFor('b1')} />, document.body)
    expect((q('chat-input') as HTMLInputElement).value).toBe('')
    render(<ChatPanel {...propsFor('b2')} />, document.body)
    expect((q('chat-input') as HTMLInputElement).value).toBe('draft for B')
  })

  it('chat-entry-cache-first：缓存命中时恢复持久化阅读锚点，刷新合并不重置锚点、不清空已显示内容', async () => {
    window.localStorage.setItem('dsh-pixel-anchor:local:chat:b1:b1', JSON.stringify({ messageId: 'm0', cursors: [] }))
    const offlineReadCache = vi.fn(async () => ({
      hit: true,
      value: {
        sessionId: 'b1',
        items: [
          { id: 'm0', kind: 'bot', botId: 'b1', text: 'anchor row', time: 1 },
          { id: 'm1', kind: 'bot', botId: 'b1', text: 'latest', time: 2 }
        ],
        cursor: null
      }
    }))
    let releaseRefresh: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      releaseRefresh = resolve
    })
    const call = vi.fn(async () => {
      await gate
      return {
        ok: true,
        value: {
          sessionId: 'b1',
          items: [
            { id: 'm0', kind: 'bot', botId: 'b1', text: 'anchor row', time: 1 },
            { id: 'm1', kind: 'bot', botId: 'b1', text: 'latest', time: 2 },
            { id: 'm2', kind: 'bot', botId: 'b1', text: 'new', time: 3 }
          ],
          cursor: null
        }
      }
    })
    ;(window as { dshPixel?: unknown }).dshPixel = { call, offlineReadCache }
    render(<ChatPanel {...propsFor('b1')} />, document.body)
    await waitFor(() => expect(msgRows().map((r) => r.id)).toEqual(['m0', 'm1']))
    // 缓存上屏即启动锚点恢复（锚点行在当前页，无需等网络刷新）；刷新返回后按 id 合并、不清空
    releaseRefresh()
    await waitFor(() => expect(msgRows().map((r) => r.id)).toEqual(['m0', 'm1', 'm2']))
    expect(q('chat-sync-failed')).toBeNull()
    expect(q('chat-loading')).toBeNull()
  })

  it('chat-entry-cache-first-old-part-cache：离线/失败时切到已有缓存的旧分段先读并显示该分段缓存；已加载分段刷新/重试不重读旧缓存', async () => {
    const cacheReads: Record<string, unknown>[] = []
    const callPayloads: Record<string, unknown>[] = []
    const offlineReadCache = vi.fn(async (_endpoint: string, payload: Record<string, unknown>) => {
      cacheReads.push(payload)
      if (payload['cursor'] !== undefined) {
        return {
          hit: true,
          value: {
            sessionId: 's1',
            items: [{ id: 'old-1', kind: 'bot', botId: 'b1', text: 'old part cached', time: 2 }],
            cursor: null
          }
        }
      }
      return {
        hit: true,
        value: {
          sessionId: 's2',
          items: [{ id: 'new-1', kind: 'bot', botId: 'b1', text: 'latest cached', time: 1 }],
          cursor: { part: 0, beforeSeq: 9 }
        }
      }
    })
    const call = vi.fn(async (endpoint: string, payload: Record<string, unknown>) => {
      callPayloads.push(payload)
      if (endpoint !== 'chat') return { ok: true, value: {} }
      return { ok: false, reason: 'network', error: 'offline' }
    })
    ;(window as { dshPixel?: unknown }).dshPixel = { call, offlineReadCache }
    const withParts = { ...propsFor('b1'), sessionId: 's2', parts: ['s1', 's2'] }
    render(<ChatPanel {...withParts} />, document.body)
    await waitFor(() => expect(msgRows().map((r) => r.id)).toContain('new-1'))
    expect(msgRows()[0]!.text).toContain('latest cached')
    // 首次只读最新分段缓存
    expect(cacheReads).toHaveLength(1)
    expect(cacheReads[0]!['cursor']).toBeUndefined()

    // 切到旧分段：同一会话最新分段已有 items，但旧分段从未加载过 → 仍先读该分段缓存并上屏
    const sel = q('chat-part-select') as HTMLSelectElement
    expect(sel).not.toBeNull()
    sel.value = '0'
    sel.dispatchEvent(new Event('change', { bubbles: true }))
    await waitFor(() => expect(msgRows().map((r) => r.id)).toContain('old-1'))
    expect(msgRows().find((r) => r.id === 'old-1')?.text).toContain('old part cached')
    expect(cacheReads.some((p) => JSON.stringify(p['cursor']) === JSON.stringify({ part: 0 }))).toBe(true)
    await waitFor(() => expect(q('chat-sync-failed')).not.toBeNull())
    const cacheReadsAfterOldPart = cacheReads.length
    expect(cacheReadsAfterOldPart).toBe(2)

    // 已加载过的旧分段：手动重试直接走网络，不重读旧缓存
    const callsBeforeRetry = callPayloads.length
    ;(q('chat-sync-retry') as HTMLButtonElement).click()
    await waitFor(() => expect(callPayloads.length).toBeGreaterThan(callsBeforeRetry))
    expect(cacheReads.length).toBe(cacheReadsAfterOldPart)

    // 切回最新分段（已加载过）：不重读缓存；feedTick 刷新同样直接走网络
    sel.value = '1'
    sel.dispatchEvent(new Event('change', { bubbles: true }))
    await waitFor(() => expect(callPayloads.length).toBeGreaterThan(callsBeforeRetry + 1))
    expect(cacheReads.length).toBe(cacheReadsAfterOldPart)
    const callsBeforeFeed = callPayloads.length
    render(<ChatPanel {...withParts} feedTick={1} />, document.body)
    await waitFor(() => expect(callPayloads.length).toBeGreaterThan(callsBeforeFeed), { timeout: 1500 })
    expect(cacheReads.length).toBe(cacheReadsAfterOldPart)
  })

  it('chat-entry-cache-first-aba-request-seq：A→B→A 挂起响应时旧请求不得清掉新请求标记或让两个并发，旧结果不覆盖新结果', async () => {
    interface Pending {
      botId: string
      resolve: (value: unknown) => void
    }
    const pending: Pending[] = []
    ;(window as { dshPixel?: unknown }).dshPixel = {
      offlineReadCache: vi.fn(async () => ({ hit: false })),
      call: (endpoint: string, payload: Record<string, unknown>) =>
        endpoint === 'chat'
          ? new Promise((resolve) => {
              pending.push({ botId: String(payload['botId']), resolve })
            })
          : Promise.resolve({ ok: true, value: {} })
    }
    render(<ChatPanel {...propsFor('b1')} feedTick={0} />, document.body)
    await flush()
    render(<ChatPanel {...propsFor('b2')} feedTick={0} />, document.body)
    await flush()
    render(<ChatPanel {...propsFor('b1')} feedTick={0} />, document.body)
    await flush()
    expect(pending.map((p) => p.botId)).toEqual(['b1', 'b2', 'b1'])
    // 旧 A 请求（第一个）返回旧内容：目标代际已过期，丢弃；此时新 A 请求仍在途
    pending[0]!.resolve({
      ok: true,
      value: { sessionId: 'b1', items: [{ id: 'stale-a', kind: 'bot', botId: 'b1', text: 'stale A', time: 1 }], cursor: null }
    })
    await flush(40)
    expect(msgRows().map((r) => r.id)).not.toContain('stale-a')
    expect(q('chat-loading')).not.toBeNull()
    // 旧请求收尾后新 A 请求仍在途：feedTick 只能排队，不得让两个请求并发
    render(<ChatPanel {...propsFor('b1')} feedTick={1} />, document.body)
    await flush(380)
    expect(pending.length).toBe(3)
    // 旧 B 请求返回同样不得清新 A 的在途标记
    pending[1]!.resolve({ ok: true, value: { sessionId: 'b2', items: [{ id: 'stale-b', kind: 'bot', botId: 'b2', text: 'stale B', time: 1 }], cursor: null } })
    await flush(40)
    expect(pending.length).toBe(3)
    expect(msgRows().map((r) => r.id)).not.toContain('stale-b')
    // 新 A 请求返回：旧结果不覆盖新结果，排队的 feedTick 随即补发一次
    pending[2]!.resolve({
      ok: true,
      value: { sessionId: 'b1', items: [{ id: 'new-a', kind: 'bot', botId: 'b1', text: 'newer A', time: 2 }], cursor: null }
    })
    await waitFor(() => expect(msgRows().map((r) => r.id)).toEqual(['new-a']))
    await waitFor(() => expect(pending.length).toBe(4))
    expect(pending[3]!.botId).toBe('b1')
    pending[3]!.resolve({
      ok: true,
      value: {
        sessionId: 'b1',
        items: [
          { id: 'new-a', kind: 'bot', botId: 'b1', text: 'newest A', time: 3 },
          { id: 'extra-a', kind: 'bot', botId: 'b1', text: 'merged extra', time: 4 }
        ],
        cursor: null
      }
    })
    await waitFor(() => expect(msgRows().map((r) => r.id)).toEqual(['new-a', 'extra-a']))
    expect(msgRows().find((r) => r.id === 'new-a')?.text).toContain('newest A')
    expect(msgRows().find((r) => r.id === 'new-a')?.text).not.toContain('stale A')
  })

  it('chat-entry-cache-first-host-switch：换源（hostId 变化）清空旧源列表后立即为新源读取并显示，旧源在途响应晚到不落屏', async () => {
    let cacheCalls = 0
    const offlineReadCache = vi.fn(async () => {
      cacheCalls += 1
      if (cacheCalls === 1) return { hit: false }
      return {
        hit: true,
        value: {
          sessionId: 'b1',
          items: [{ id: 'b-cache', kind: 'bot', botId: 'b1', text: 'source B cache', time: 1 }],
          cursor: null
        }
      }
    })
    let chatCalls = 0
    let releaseOldA: (value: unknown) => void = () => {}
    let releaseNewB: (value: unknown) => void = () => {}
    const call = vi.fn((endpoint: string, payload: Record<string, unknown>) => {
      if (endpoint !== 'chat') return Promise.resolve({ ok: true, value: {} })
      chatCalls += 1
      if (chatCalls === 1) {
        return Promise.resolve({
          ok: true,
          value: { sessionId: 'b1', items: [{ id: 'a-1', kind: 'bot', botId: 'b1', text: 'source A content', time: 1 }], cursor: null }
        })
      }
      if (chatCalls === 2) {
        // 源 A 的第二次刷新在途（切源后晚到）
        return new Promise((resolve) => {
          releaseOldA = resolve
        })
      }
      // 源 B 的刷新在途：先由 B 的缓存上屏
      return new Promise((resolve) => {
        releaseNewB = resolve
      })
    })
    ;(window as { dshPixel?: unknown }).dshPixel = { call, offlineReadCache }
    // 源 A：先显示在线内容
    render(<ChatPanel {...propsFor('b1')} hostId="host-a" feedTick={0} />, document.body)
    await waitFor(() => expect(msgRows().map((r) => r.id)).toEqual(['a-1']))
    expect(msgRows()[0]!.text).toContain('source A content')
    expect(cacheCalls).toBe(1)
    expect(chatCalls).toBe(1)
    // 源 A 触发一次在途刷新（挂起）
    render(<ChatPanel {...propsFor('b1')} hostId="host-a" feedTick={1} />, document.body)
    await waitFor(() => expect(chatCalls).toBe(2), { timeout: 1500 })
    // 换源到 host-b：旧源列表清空，新源立即读缓存并上屏（不等轮询、不显示空态），并立即发起新源刷新
    render(<ChatPanel {...propsFor('b1')} hostId="host-b" feedTick={0} />, document.body)
    await waitFor(() => expect(msgRows().map((r) => r.id)).toEqual(['b-cache']))
    expect(msgRows()[0]!.text).toContain('source B cache')
    expect(msgRows().some((r) => r.text.includes('source A'))).toBe(false)
    expect(emptyEl()).toBeNull()
    expect(cacheCalls).toBe(2)
    expect(chatCalls).toBe(3)
    // 旧源在途响应晚到：不落屏、不覆盖新源
    releaseOldA({
      ok: true,
      value: { sessionId: 'b1', items: [{ id: 'a-late', kind: 'bot', botId: 'b1', text: 'source A late', time: 9 }], cursor: null }
    })
    await flush(40)
    expect(msgRows().map((r) => r.id)).toEqual(['b-cache'])
    expect(document.body.textContent).not.toContain('source A late')
    // 新源刷新返回：合入新源内容
    releaseNewB({
      ok: true,
      value: {
        sessionId: 'b1',
        items: [
          { id: 'b-cache', kind: 'bot', botId: 'b1', text: 'source B fresh', time: 2 },
          { id: 'b-2', kind: 'bot', botId: 'b1', text: 'source B more', time: 3 }
        ],
        cursor: null
      }
    })
    await waitFor(() => expect(msgRows().map((r) => r.id)).toEqual(['b-cache', 'b-2']))
    expect(msgRows()[0]!.text).toContain('source B fresh')
    expect(document.body.textContent).not.toContain('source A')
  })
})
