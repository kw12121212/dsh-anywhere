import { describe, expect, it } from 'vitest'
import { decodeQuestionCard, decodeSecretRequest, decodeToolApproval, sanitizeApprovalError } from './approvals'

describe('审批与写操作纯逻辑（electron-office-write-approvals）', () => {
  it('密钥请求解码：answerPending=true 改写为 pending，区分 vault/ref/file', () => {
    expect(decodeSecretRequest({ id: 'sr-1', name: 'API_KEY', delivery: 'vault', status: 'answered', answerPending: true })).toEqual({
      id: 'sr-1',
      name: 'API_KEY',
      purpose: '',
      delivery: 'vault',
      status: 'pending'
    })
    expect(decodeSecretRequest({ id: 'sr-2', name: 'CERT', delivery: 'file' })?.delivery).toBe('file')
  })

  it('imWithheld 提问卡提取只读原因，工具审批保留 answerable 门控', () => {
    const q = decodeQuestionCard({ id: 'q1', question: 'Proceed?', options: [{ label: 'Yes' }], imWithheld: { reason: 'Handled in Lark' } }, 's1')
    expect(q?.imWithheldReason).toBe('Handled in Lark')
    expect(decodeToolApproval({ id: 'a1', tool: 'bash', reason: 'run', answerable: false })?.answerable).toBe(false)
  })

  it('错误文案脱敏剥离密钥值、URL token 与 Bearer 凭据', () => {
    const sanitized = sanitizeApprovalError('failed https://host/?token=abc123 Bearer xyz999 my-secret-val', 'my-secret-val')
    expect(sanitized).not.toContain('abc123')
    expect(sanitized).not.toContain('xyz999')
    expect(sanitized).not.toContain('my-secret-val')
  })
})
