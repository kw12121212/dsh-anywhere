// 像素办公室审批与写操作卡片组件（electron-office-write-approvals）：
// 覆盖工具审批、Bot 提问（含 imWithheld 只读呈现）、密钥请求（vault 密码框 / ref & file 多行原样提交，不回显不落日志）；
// 只读宿主禁用全部写入口并提示此 DSH 为只读；失败不自动重试。
import { useState } from 'preact/hooks'
import { APPROVAL_STRINGS } from './i18n'
import {
  sanitizeApprovalError,
  type QuestionCardItem,
  type SecretRequestItem,
  type ToolApprovalItem
} from './approvals'
import type { Lang } from './status'

export interface ApprovalDockProps {
  lang: Lang
  readOnly: boolean
  approvals?: readonly ToolApprovalItem[]
  questions?: readonly QuestionCardItem[]
  secrets?: readonly SecretRequestItem[]
}

export function ApprovalDock({ lang, readOnly, approvals = [], questions = [], secrets = [] }: ApprovalDockProps): preact.JSX.Element {
  const s = APPROVAL_STRINGS[lang]
  const [secretDrafts, setSecretDrafts] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | null>(null)

  const invoke = async (endpoint: string, payload: Record<string, unknown>, secretValue?: string): Promise<boolean> => {
    const call = window.dshPixel?.call
    if (!call || readOnly) return false
    setError(null)
    const res = await call(endpoint, payload)
    if (!res.ok) {
      setError(sanitizeApprovalError(res.error ?? res.reason ?? 'error', secretValue))
      return false
    }
    return true
  }

  return (
    <section class="pixel-approval-dock" data-testid="approval-dock">
      {readOnly && (
        <p class="pixel-approval-dock__readonly" data-testid="approval-readonly-hint">
          {s.readOnlyHint}
        </p>
      )}
      {error !== null && (
        <p class="pixel-approval-dock__error" role="alert" data-testid="approval-error">
          {error}
        </p>
      )}

      {approvals.map((item) => (
        <article key={item.id} class="pixel-approval-card" data-testid={`approval-${item.id}`}>
          <strong>{item.tool}</strong>
          <p>{item.reason}</p>
          {item.answerable && (
            <div>
              <button type="button" disabled={readOnly} onClick={() => void invoke('approval-answer', { id: item.id, choice: 'allow' })} data-testid={`approval-allow-${item.id}`}>
                {s.allow}
              </button>
              <button type="button" disabled={readOnly} onClick={() => void invoke('approval-answer', { id: item.id, choice: 'reject' })} data-testid={`approval-reject-${item.id}`}>
                {s.reject}
              </button>
            </div>
          )}
        </article>
      ))}

      {questions.map((q) => (
        <article key={q.id} class="pixel-approval-card" data-testid={`question-${q.id}`}>
          <p>{q.question}</p>
          {q.imWithheldReason !== null ? (
            <p data-testid={`question-withheld-${q.id}`}>
              {s.withheldPrefix}
              {q.imWithheldReason}
            </p>
          ) : (
            <div>
              {q.options.map((opt) => (
                <button
                  key={opt}
                  type="button"
                  disabled={readOnly}
                  onClick={() => void invoke('answer-question', { sessionId: q.sessionId, questionId: q.id, answer: { selected: [opt] } })}
                >
                  {opt}
                </button>
              ))}
              <button type="button" disabled={readOnly} onClick={() => void invoke('dismiss-question', { sessionId: q.sessionId })}>
                {s.dismiss}
              </button>
            </div>
          )}
        </article>
      ))}

      {secrets.map((sec) => (
        <article key={sec.id} class="pixel-approval-card" data-testid={`secret-${sec.id}`}>
          <strong>{sec.name}</strong>
          <p>{sec.purpose}</p>
          {sec.delivery === 'vault' ? (
            <input
              type="password"
              autoComplete="off"
              disabled={readOnly}
              placeholder={s.secretPlaceholder}
              aria-label={sec.name}
              value={secretDrafts[sec.id] ?? ''}
              onInput={(e) => setSecretDrafts((prev) => ({ ...prev, [sec.id]: (e.target as HTMLInputElement).value }))}
              data-testid={`secret-input-${sec.id}`}
            />
          ) : (
            <textarea
              disabled={readOnly}
              placeholder={s.secretPlaceholder}
              aria-label={sec.name}
              value={secretDrafts[sec.id] ?? ''}
              onInput={(e) => setSecretDrafts((prev) => ({ ...prev, [sec.id]: (e.target as HTMLTextAreaElement).value }))}
              data-testid={`secret-input-${sec.id}`}
            />
          )}
          <div>
            <button
              type="button"
              disabled={readOnly || (secretDrafts[sec.id] ?? '').length === 0}
              onClick={() => {
                const value = secretDrafts[sec.id] ?? ''
                setSecretDrafts((prev) => ({ ...prev, [sec.id]: '' }))
                void invoke('secret-set', { requestId: sec.id, value }, value)
              }}
              data-testid={`secret-submit-${sec.id}`}
            >
              {s.submit}
            </button>
            <button type="button" disabled={readOnly} onClick={() => void invoke('secret-cancel', { requestId: sec.id })}>
              {s.cancel}
            </button>
          </div>
        </article>
      ))}
    </section>
  )
}
