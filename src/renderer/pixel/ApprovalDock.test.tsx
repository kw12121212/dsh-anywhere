// @vitest-environment happy-dom
import { render } from 'preact'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApprovalDock } from './ApprovalDock'

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 10))

afterEach(() => {
  render(null, document.body)
  document.body.innerHTML = ''
  delete (window as { dshPixel?: unknown }).dshPixel
})

describe('ApprovalDock（electron-office-write-approvals）', () => {
  it('密钥请求 vault 用 password 框、提交后立即清空且错误脱敏；imWithheld 不显示作答按钮', async () => {
    const calls: { endpoint: string; payload: Record<string, unknown> }[] = []
    ;(window as { dshPixel?: unknown }).dshPixel = {
      call: vi.fn(async (endpoint: string, payload: Record<string, unknown>) => {
        calls.push({ endpoint, payload })
        if (endpoint === 'secret-set') return { ok: false, error: 'echoed sk-super-secret' }
        return { ok: true, value: {} }
      })
    }

    render(
      <ApprovalDock
        lang="en"
        readOnly={false}
        approvals={[{ id: 'ap-1', tool: 'bash', reason: 'run test', answerable: true }]}
        questions={[{ id: 'q-1', sessionId: 's1', question: 'Choose?', options: ['A'], imWithheldReason: 'In IM' }]}
        secrets={[{ id: 'sr-1', name: 'TOKEN', purpose: 'auth', delivery: 'vault', status: 'pending' }]}
      />,
      document.body
    )

    // imWithheld 只显示原因，无作答按钮
    expect(document.body.querySelector('[data-testid="question-withheld-q-1"]')?.textContent).toContain('In IM')
    expect(document.body.querySelector('[data-testid="question-q-1"] button')).toBeNull()

    // 工具审批
    ;(document.body.querySelector('[data-testid="approval-allow-ap-1"]') as HTMLButtonElement).click()
    await flush()
    expect(calls[0]).toEqual({ endpoint: 'approval-answer', payload: { id: 'ap-1', choice: 'allow' } })

    // 密钥提交后清空且错误中不回显密钥值
    const input = document.body.querySelector('[data-testid="secret-input-sr-1"]') as HTMLInputElement
    expect(input.type).toBe('password')
    input.value = 'sk-super-secret'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await flush()
    ;(document.body.querySelector('[data-testid="secret-submit-sr-1"]') as HTMLButtonElement).click()
    await flush()
    expect(input.value).toBe('')
    expect(document.body.querySelector('[data-testid="approval-error"]')?.textContent).not.toContain('sk-super-secret')
  })

  it('只读宿主禁用全部写入口并显示提示', () => {
    render(
      <ApprovalDock
        lang="zh"
        readOnly={true}
        approvals={[{ id: 'ap-1', tool: 'bash', reason: 'run', answerable: true }]}
      />,
      document.body
    )
    expect(document.body.querySelector('[data-testid="approval-readonly-hint"]')?.textContent).toContain('只读')
    expect((document.body.querySelector('[data-testid="approval-allow-ap-1"]') as HTMLButtonElement).disabled).toBe(true)
  })
})
