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
