// 像素办公室 show_view 卡片渲染组件（electron-office-view-cards）：
// 渲染 deep-view 0.1.2 全部段类型（含图表段），校验不通过或超限时安全降级为只读摘要；
// 预留 onReply / onDismiss 回调供 electron-office-write-approvals 接线。
import { buildSandboxedHtmlDoc } from './chat-rich'
import { RICH_STRINGS, VIEW_CARD_STRINGS } from './i18n'
import { normalizeSeries, validateViewTree, type ViewNode } from './view-cards'
import type { Lang } from './status'

export interface ViewCardProps {
  lang: Lang
  title?: string
  view: unknown
  onReply?: (action: string, values: Record<string, unknown>) => void
  onDismiss?: () => void
}

function renderNode(node: ViewNode, lang: Lang, key: string): preact.JSX.Element {
  const s = VIEW_CARD_STRINGS[lang]
  switch (node.type) {
    case 'stack':
    case 'row': {
      const children = Array.isArray(node.children) ? (node.children as ViewNode[]) : []
      return (
        <div key={key} class={`pixel-view__${node.type}`} data-view-type={node.type}>
          {children.map((child, idx) => renderNode(child, lang, `${key}-${idx}`))}
        </div>
      )
    }
    case 'text':
      return (
        <p key={key} class="pixel-view__text" data-view-type="text">
          {String(node.text ?? '')}
        </p>
      )
    case 'metric':
      return (
        <div key={key} class="pixel-view__metric" data-view-type="metric">
          <span class="pixel-view__metric-label">{String(node.label ?? '')}</span>
          <strong class="pixel-view__metric-value">{String(node.value ?? '')}</strong>
        </div>
      )
    case 'progress': {
      const pct = typeof node.percent === 'number' ? Math.max(0, Math.min(100, node.percent)) : 0
      return (
        <div key={key} class="pixel-view__progress" data-view-type="progress">
          {typeof node.label === 'string' && <span>{node.label}</span>}
          <progress value={pct} max={100} aria-label={typeof node.label === 'string' ? node.label : 'progress'} />
        </div>
      )
    }
    case 'callout':
      return (
        <div key={key} class="pixel-view__callout" role="note" data-view-type="callout">
          {String(node.text ?? '')}
        </div>
      )
    case 'table': {
      const cols = Array.isArray(node.columns) ? (node.columns as { key?: string; label?: string }[]) : []
      const rows = Array.isArray(node.rows) ? (node.rows as unknown[][]) : []
      return (
        <table key={key} class="pixel-view__table" data-view-type="table">
          <thead>
            <tr>
              {cols.map((c, i) => (
                <th key={i}>{String(c.label ?? c.key ?? '')}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, ri) => (
              <tr key={ri}>
                {(Array.isArray(r) ? r : []).map((cell, ci) => (
                  <td key={ci}>{String(cell ?? '')}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      )
    }
    case 'chart': {
      const categories = Array.isArray(node.categories) ? (node.categories as unknown[]) : []
      const series = Array.isArray(node.series) ? (node.series as { name?: string; values?: unknown[] }[]) : []
      const first = series[0]
      const pcts = normalizeSeries(first?.values ?? [])
      return (
        <div key={key} class="pixel-view__chart" role="img" aria-label={s.chartLabel} data-view-type="chart" data-chart-kind={String(node.kind ?? 'bar')}>
          {categories.map((cat, idx) => (
            <div key={idx} class="pixel-view__chart-bar">
              <span>{String(cat)}</span>
              <span class="pixel-view__chart-fill" style={{ width: `${pcts[idx] ?? 0}%` }} />
            </div>
          ))}
        </div>
      )
    }
    case 'sources': {
      const items = Array.isArray(node.items) ? (node.items as { label?: string; url?: string }[]) : []
      return (
        <ul key={key} class="pixel-view__sources" aria-label={s.sourcesLabel} data-view-type="sources">
          {items.map((it, idx) => (
            <li key={idx}>{String(it.label ?? it.url ?? '')}</li>
          ))}
        </ul>
      )
    }
    case 'html': {
      const html = typeof node.html === 'string' ? node.html : ''
      if (html.length > 0) {
        return (
          <iframe
            key={key}
            class="pixel-rich__sandbox"
            title={typeof node.summary === 'string' && node.summary.length > 0 ? node.summary : RICH_STRINGS[lang].sandboxTitle}
            sandbox="allow-scripts"
            srcDoc={buildSandboxedHtmlDoc(html)}
            data-view-type="html"
            data-testid="rich-sandbox-iframe"
          />
        )
      }
      return (
        <div key={key} class="pixel-view__html-summary" data-view-type="html">
          {String(node.summary ?? '')}
        </div>
      )
    }
    default:
      return (
        <div key={key} class="pixel-view__control" data-view-type={node.type}>
          {String(node.label ?? node.id ?? s.readOnlyControl)}
        </div>
      )
  }
}

export function ViewCard({ lang, title, view, onDismiss }: ViewCardProps): preact.JSX.Element {
  const s = VIEW_CARD_STRINGS[lang]
  const validated = validateViewTree(view)

  return (
    <article class="pixel-view-card" data-testid="pixel-view-card" data-degraded={validated.ok ? 'false' : 'true'}>
      {(title || onDismiss) && (
        <header class="pixel-view-card__header">
          {title && <h3>{title}</h3>}
          {onDismiss && (
            <button type="button" onClick={onDismiss} aria-label={s.dismissLabel} data-testid="view-card-dismiss">
              {s.dismissLabel}
            </button>
          )}
        </header>
      )}
      {validated.ok ? (
        renderNode(validated.root, lang, 'root')
      ) : (
        <div class="pixel-view-card__degraded" data-testid="view-card-degraded">
          <strong>{s.degradedTitle}</strong>
          <p>{validated.summary || s.degradedHint}</p>
        </div>
      )}
    </article>
  )
}
