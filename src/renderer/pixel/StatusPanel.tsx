import { useEffect, useRef } from 'preact/hooks'
import type { ConnectionSnapshot } from '../../main/dsbot/connection'
import { statusView } from './status'
import type { Action, Lang, Tone } from './status'

export interface StatusPanelProps {
  snapshot: ConnectionSnapshot
  lang: Lang
  onAction(action: Action): void
}

export interface StatusLampProps {
  snapshot: ConnectionSnapshot
  lang: Lang
  /** 状态灯上动作的回调（目前只有 retry）；缺省时点击不做任何事。 */
  onAction?: (action: Action) => void
}

// 顶栏状态灯的紧凑布局与语义色（electron-office-hud-skin）：布局用内联样式，
// 颜色经主题变量取语义色；状态同时有形状符号与短标签，不只靠颜色。
const LAMP_STYLE = { display: 'inline-flex', alignItems: 'center', gap: '0.3rem', padding: '0.1rem 0.4rem', border: '1px solid currentColor', lineHeight: '1.2', whiteSpace: 'nowrap' }
const LAMP_TONE_COLOR: Record<Tone, string> = { ok: 'var(--px-ok)', busy: 'var(--px-warn)', bad: 'var(--px-danger)' }
// 状态灯与灯旁按钮的并列容器，以及灯旁按钮的紧凑像素风（add-pixel-status-lamp-retry，lamp-retry-separate-button）：
// 按钮压掉全局 button 的大内边距，容器不换行。
// 描边与悬停变色在 pixel.css 的 .pixel-status-lamp-retry（lamp-hover-css-class）：写成内联会盖过 :hover，这里不要加回来。
const LAMP_WRAP_STYLE = { display: 'inline-flex', alignItems: 'center', gap: '0.3rem', whiteSpace: 'nowrap' }
const LAMP_ACTION_STYLE = { padding: '0.1rem 0.4rem', font: 'inherit', lineHeight: 1.2, whiteSpace: 'nowrap', borderRadius: 0, background: 'transparent', color: 'inherit', cursor: 'pointer' }
/** 重试按钮的防连点间隔：每次重试都会清零退避并作废在途握手，间隔内的重复点击忽略。 */
const LAMP_RETRY_COOLDOWN_MS = 500

// 顶栏状态灯（design 决策 online-status-lamp-layout）：在线时收进外壳顶栏的紧凑状态指示。
// 保留 connection-status 测试钩子、data-status 与 role=status；可读名称走 aria-label（状态名: 标签），形状符号对读屏隐藏。
// 灯旁的重试按钮（add-pixel-status-lamp-retry）：出现条件与文案复用 statusView 的 retry 动作（重连中，界面同时显示「离线」徽标），
// 与 role=status 的灯并列、不放进 live region 内；在线、连接中没有该动作就不渲染。
export function StatusLamp({ snapshot, lang, onAction }: StatusLampProps) {
  const view = statusView(snapshot, lang)
  const name = `${view.statusName}: ${view.label}`
  const retry = view.actions.find((a) => a.action === 'retry')
  const lampRef = useRef<HTMLSpanElement>(null)
  const lastRetryAt = useRef(Number.NEGATIVE_INFINITY)
  const retryFocused = useRef(false)
  const hasRetry = retry !== undefined
  // 按钮随状态变化卸载时，原本在按钮上的焦点会落回 body：移到状态灯，保住键盘位置；焦点已在别处则不抢。
  useEffect(() => {
    if (hasRetry || !retryFocused.current) return
    retryFocused.current = false
    const active = document.activeElement
    if (active === null || active === document.body) lampRef.current?.focus()
  }, [hasRetry])
  const handleRetry = (action: Action): void => {
    const now = Date.now()
    if (now - lastRetryAt.current < LAMP_RETRY_COOLDOWN_MS) return
    lastRetryAt.current = now
    onAction?.(action)
  }
  return (
    <span class="pixel-status-lamp-wrap" style={LAMP_WRAP_STYLE}>
      <span ref={lampRef} tabIndex={-1} class="pixel-status-lamp" role="status" data-testid="connection-status" data-status={snapshot.status} data-tone={view.tone} aria-label={name} title={name} style={{ ...LAMP_STYLE, color: LAMP_TONE_COLOR[view.tone] }}>
        <span class="pixel-status-lamp__shape" aria-hidden="true">
          {view.icon}
        </span>
        <span class="pixel-status-lamp__label">{view.label}</span>
      </span>
      {retry !== undefined && (
        <button
          type="button"
          class="pixel-status-lamp-retry"
          data-testid="status-lamp-retry"
          onClick={() => handleRetry(retry.action)}
          onFocus={() => {
            retryFocused.current = true
          }}
          style={LAMP_ACTION_STYLE}
        >
          {retry.label}
        </button>
      )}
    </span>
  )
}

// 像素办公室开发期入口的连接状态面板：状态带形状符号与文字标签，符号对读屏隐藏、由文字给出可读名称。
export function StatusPanel({ snapshot, lang, onAction }: StatusPanelProps) {
  const view = statusView(snapshot, lang)
  return (
    <main class="pixel-status">
      <h1>{view.title}</h1>
      <p class="pixel-status__state" data-tone={view.tone} role="status" aria-label={`${view.statusName}: ${view.label}`} data-testid="connection-status" data-status={snapshot.status}>
        <span class="pixel-status__icon" aria-hidden="true">
          {view.icon}
        </span>
        <span>{view.label}</span>
      </p>
      <p class="pixel-status__detail">{view.detail}</p>
      {view.versionHint !== null && (
        <p class="pixel-status__hint" role="note" data-testid="version-hint">
          {view.versionHint}
        </p>
      )}
      {view.legacy !== null && <p class="pixel-status__hint">{view.legacy}</p>}
      {view.counts.length > 0 && (
        <dl class="pixel-status__counts" data-testid="team-counts">
          {view.counts.map((c) => (
            <div class="pixel-status__count" key={c.label}>
              <dt>{c.label}</dt>
              <dd>{c.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {view.lastEvent !== null && <p class="pixel-status__detail">{view.lastEvent}</p>}
      {view.actions.length > 0 && (
        <div class="pixel-status__actions">
          {view.actions.map((a) => (
            <button type="button" key={a.action} onClick={() => onAction(a.action)}>
              {a.label}
            </button>
          ))}
        </div>
      )}
    </main>
  )
}
