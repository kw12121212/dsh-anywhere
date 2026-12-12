// @vitest-environment happy-dom
import { render } from 'preact'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SideChatPanel } from './SideChatPanel'

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 10))

afterEach(() => {
  render(null, document.body)
  document.body.innerHTML = ''
  delete (window as { dshPixel?: unknown }).dshPixel
})

describe('SideChatPanel（electron-office-side-chat）', () => {
  it('支持新建旁路、提问、取消作答与关闭旁路', async () => {
    const calls: { endpoint: string; payload: Record<string, unknown> }[] = []
    ;(window as { dshPixel?: unknown }).dshPixel = {
      call: vi.fn(async (endpoint: string, payload: Record<string, unknown>) => {
        calls.push({ endpoint, payload })
        if (endpoint === 'side-new') return { ok: true, value: { chatId: 'sc-1' } }
        if (endpoint === 'side-ask') return { ok: true, value: { chatId: 'sc-1', entryId: 'e1' } }
        return { ok: true, value: {} }
      })
    }

    const onClose = vi.fn()
    render(
      <SideChatPanel
        lang="en"
        sessionId="bot-1"
        readOnly={false}
        sessions={[{ chatId: 'sc-1', sessionId: 'bot-1', entries: [{ entryId: 'e1', question: 'q1', answer: null, answering: true }] }]}
        onCloseDrawer={onClose}
      />,
      document.body
    )

    ;(document.body.querySelector('[data-testid="side-new-btn"]') as HTMLButtonElement).click()
    await flush()
    expect(calls[0]).toEqual({ endpoint: 'side-new', payload: { sessionId: 'bot-1' } })

    const input = document.body.querySelector('[data-testid="side-ask-input"]') as HTMLInputElement
    input.value = 'check this'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await flush()
    ;(document.body.querySelector('[data-testid="side-ask-btn"]') as HTMLButtonElement).click()
    await flush()
    expect(calls[1]).toEqual({ endpoint: 'side-ask', payload: { sessionId: 'bot-1', text: 'check this', chatId: 'sc-1' } })

    ;(document.body.querySelector('[data-testid="side-cancel-e1"]') as HTMLButtonElement).click()
    await flush()
    expect(calls[2]).toEqual({ endpoint: 'side-cancel', payload: { chatId: 'sc-1', entryId: 'e1' } })

    ;(document.body.querySelector('[data-testid="side-close-btn"]') as HTMLButtonElement).click()
    await flush()
    expect(calls[3]).toEqual({ endpoint: 'side-close', payload: { chatId: 'sc-1' } })
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
