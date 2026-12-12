import type { ConnectionSnapshot } from '../../main/dsbot/connection'
import { statusView } from './status'
import type { Action, Lang } from './status'

export interface StatusPanelProps {
  snapshot: ConnectionSnapshot
  lang: Lang
  onAction(action: Action): void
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
