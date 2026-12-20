// @vitest-environment happy-dom
import { render } from 'preact'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ChatPanel } from './ChatPanel'

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 10))

afterEach(() => {
  render(null, document.body)
  document.body.innerHTML = ''
  delete (window as { dshPixel?: unknown }).dshPixel
})

describe('ChatPanel（electron-office-chat-core）', () => {
  it('加载消息、渲染轮次事件系统行、发送清空输入框、失败后手动重试复用 requestId 且不自动重发', async () => {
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
    expect(input.value).toBe('')

    const retryBtn = document.body.querySelector('[data-testid="chat-retry-btn"]') as HTMLButtonElement
    expect(retryBtn).toBeTruthy()
    const sendCalls1 = calls.filter((c) => c.endpoint === 'send')
    expect(sendCalls1).toHaveLength(1)
    const firstReqId = sendCalls1[0]!.payload.requestId
    expect(sendCalls1[0]!.payload).toEqual({ sessionId: 'r1', text: 'hello room', requestId: firstReqId })
    expect('roomId' in sendCalls1[0]!.payload).toBe(false)

    // 手动重试复用同一 requestId
    failSend = false
    retryBtn.click()
    await flush()
    const sendCalls2 = calls.filter((c) => c.endpoint === 'send')
    expect(sendCalls2).toHaveLength(2)
    expect(sendCalls2[1]!.payload.requestId).toBe(firstReqId)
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
    await flush()
    expect(document.body.querySelector('[data-testid="chat-stats-drawer"]')?.textContent).toContain('2 / 4')

    ;(document.body.querySelector('[data-testid="chat-exchange-btn"]') as HTMLButtonElement).click()
    await flush()
    expect(document.body.querySelector('[data-testid="chat-exchange-drawer"]')?.textContent).toContain('A → B')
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
    await flush()
    expect(called).toContain('new-part')
    expect(called).toContain('bot-new-part')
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
    await flush()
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
        return true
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

  it('在线失败从不自动重发：掉线再恢复也不重发、不入离线队列，只有点重试才再发一次且复用 requestId', async () => {
    const sent: Record<string, unknown>[] = []
    let fail = true
    const offlineEnqueue = vi.fn(async () => true)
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
    expect(rowText('flaky note')).toContain('Not sent')
    fail = false
    render(<ChatPanel {...props} online={false} />, document.body)
    await flush()
    render(<ChatPanel {...props} online={true} />, document.body)
    await flush()
    expect(sent).toHaveLength(1)
    expect(offlineEnqueue).not.toHaveBeenCalled()
    ;(document.body.querySelector('[data-testid="chat-retry-btn"]') as HTMLButtonElement).click()
    await flush()
    expect(sent).toHaveLength(2)
    expect(sent[1]!.requestId).toBe(sent[0]!.requestId)
  })

  it('恢复在线后按离线队列对账：已补发受理的转等待确认并随服务端回显消失，仍在排队的保持，补发被拒的转未发送', async () => {
    vi.useFakeTimers()
    const enqueued: Record<string, unknown>[] = []
    let echo = false
    let queue: { localId: string; status: string }[] = []
    ;(window as { dshPixel?: unknown }).dshPixel = {
      call: vi.fn(async (endpoint: string) => {
        if (endpoint === 'room-chat') {
          return { ok: true, value: { roomId: 'r1', items: echo ? [{ id: 'u1', kind: 'user', text: 'first note', time: 50 }] : [], cursor: null } }
        }
        return { ok: true, value: {} }
      }),
      offlineEnqueue: vi.fn(async (item: Record<string, unknown>) => {
        enqueued.push(item)
        return true
      }),
      offlineListQueue: vi.fn(async () => queue)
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
      { localId: enqueued[2]!.localId as string, status: 'failed' }
    ]
    echo = true
    render(<ChatPanel {...props} online={true} />, document.body)
    await vi.advanceTimersByTimeAsync(900)
    expect(window.dshPixel.offlineListQueue).toHaveBeenCalled()
    expect(rowText('second note')).toContain('Queued offline')
    expect(rowText('third note')).toContain('Not sent')
    const rows = [...document.body.querySelectorAll('[data-testid="chat-outbox-row"]')].map((r) => r.textContent)
    expect(rows).toHaveLength(2)
    expect(rows.some((text) => text?.includes('first note'))).toBe(false)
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
    await flush()
    expect(document.body.textContent).toContain('live bot reply')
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
    await flush()
    expect(document.body.textContent).toContain('first')

    render(<ChatPanel lang="zh" mode="room" targetId="r1" title="Room 1" readOnly={false} roster={roster} online={true} feedTick={1} />, document.body)
    await flush()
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
    await flush()
    await flush()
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
      await vi.waitFor(() => expect(document.body.textContent).toContain('1 new'))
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

  it('send 返回失败与失败后的手动重试再失败都通知 onSendFailure；重试成功不再通知，未发送 / 重试入口照常保留', async () => {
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
    expect(onSendFailure).toHaveBeenCalledTimes(1)
    expect(calls.filter((c) => c === 'send')).toHaveLength(1)
    expect(document.body.querySelector('[data-testid="chat-retry-btn"]')).not.toBeNull()
    // 重试仍失败：再通知一次（重试与首发走同一条分发路径）
    ;(q('chat-retry-btn') as HTMLButtonElement).click()
    await flush()
    expect(onSendFailure).toHaveBeenCalledTimes(2)
    expect(calls.filter((c) => c === 'send')).toHaveLength(2)
    // 重试成功：不通知，未发送行随之消失
    fail = false
    ;(q('chat-retry-btn') as HTMLButtonElement).click()
    await flush()
    expect(onSendFailure).toHaveBeenCalledTimes(2)
    expect(calls.filter((c) => c === 'send')).toHaveLength(3)
    expect(document.body.querySelector('[data-testid="chat-retry-btn"]')).toBeNull()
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
      offlineEnqueue: async () => ({ ok: true, value: true })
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
    // 没有通道（window.dshPixel 不存在）：本地行标未发送并通知
    delete (window as { dshPixel?: unknown }).dshPixel
    render(null, document.body)
    render(<ChatPanel lang="en" mode="chat" targetId="b1" title="Bot 1" readOnly={false} roster={new Map()} onSendFailure={onSendFailure} />, document.body)
    await flush()
    await typeAndSend('no channel')
    expect(onSendFailure).toHaveBeenCalledTimes(2)
    expect(document.body.querySelector('[data-testid="chat-retry-btn"]')).not.toBeNull()
  })
})
