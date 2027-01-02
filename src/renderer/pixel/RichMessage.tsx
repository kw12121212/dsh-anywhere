// 像素办公室聊天富渲染组件（electron-office-chat-rich）：
// Markdown 表格/任务列表/代码块、默认折叠可展开的工具步骤、图片缩略图点击放大、长消息阅读全文、sandbox iframe HTML 卡。
import { useEffect, useRef, useState } from 'preact/hooks'
import { splitMentionSegments, type MentionRef } from './chat-interaction'
import {
  buildSandboxedHtmlDoc,
  LONG_TEXT_THRESHOLD,
  parseMarkdownBlocks,
  RICH_TOGGLE_IGNORE_SELECTOR,
  RICH_TAP_TOGGLE_DELAY_MS,
  shouldCollapseLongText,
  shouldToggleRichTextOnClick
} from './chat-rich'
import { RICH_STRINGS } from './i18n'
import type { Lang } from './status'

export interface ToolStep {
  readonly id: string
  readonly name: string
  readonly summary: string
}

export interface RichMessageProps {
  lang: Lang
  text: string
  mentionRefs?: readonly MentionRef[]
  toolSteps?: readonly ToolStep[]
  imageDataUrl?: string
  sandboxHtml?: string
}

export function RichMessage({ lang, text, mentionRefs, toolSteps = [], imageDataUrl, sandboxHtml }: RichMessageProps): preact.JSX.Element {
  const s = RICH_STRINGS[lang]
  const [expandedText, setExpandedText] = useState(false)
  const [toolsOpen, setToolsOpen] = useState(false)
  const [lightboxOpen, setLightboxOpen] = useState(false)
  const downPos = useRef<{ x: number; y: number } | null>(null)
  const hadSelection = useRef(false)
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null)
  const cancelPending = (): void => {
    if (pending.current !== null) clearTimeout(pending.current)
    pending.current = null
  }
  useEffect(() => cancelPending, [])

  const isLong = shouldCollapseLongText(text)
  const visibleText = isLong && !expandedText ? `${text.slice(0, LONG_TEXT_THRESHOLD)}…` : text
  const blocks = parseMarkdownBlocks(visibleText)

  return (
    <div
      class="pixel-rich"
      data-testid="pixel-rich"
      onPointerDown={(event) => {
        cancelPending()
        hadSelection.current = (window.getSelection()?.toString() ?? '') !== ''
        downPos.current = { x: event.clientX, y: event.clientY }
      }}
      onClick={(event) => {
        const target = event.target as Element | null
        const interactive = target?.closest(RICH_TOGGLE_IGNORE_SELECTOR) != null
        const selectionText =
          typeof window !== 'undefined' && window.getSelection ? (window.getSelection()?.toString() ?? '') : ''
        const pointerDistance =
          downPos.current === null ? 0 : Math.hypot(event.clientX - downPos.current.x, event.clientY - downPos.current.y)
        downPos.current = null
        if (event.detail > 1 || hadSelection.current) return
        if (
          shouldToggleRichTextOnClick({
            collapsible: isLong,
            interactiveTarget: interactive,
            selectionText,
            pointerDistance
          })
        ) {
          pending.current = setTimeout(() => {
            pending.current = null
            setExpandedText((v) => !v)
          }, RICH_TAP_TOGGLE_DELAY_MS)
        }
      }}
    >
      {blocks.map((block, idx) => {
        if (block.kind === 'code') {
          return (
            <pre key={idx} class="pixel-rich__code" data-lang={block.lang}>
              <code>{block.code}</code>
            </pre>
          )
        }
        if (block.kind === 'table') {
          return (
            <table key={idx} class="pixel-rich__table">
              <thead>
                <tr>
                  {block.headers.map((h, i) => (
                    <th key={i}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {block.rows.map((row, ri) => (
                  <tr key={ri}>
                    {row.map((cell, ci) => (
                      <td key={ci}>{cell}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          )
        }
        if (block.kind === 'tasks') {
          return (
            <ul key={idx} class="pixel-rich__tasks">
              {block.items.map((it, i) => (
                <li key={i}>
                  <input type="checkbox" checked={it.checked} disabled aria-label={it.text} />
                  <span>{it.text}</span>
                </li>
              ))}
            </ul>
          )
        }
        const blockOffset = visibleText.indexOf(block.text)
        const localRefs =
          mentionRefs && blockOffset >= 0
            ? mentionRefs
                .filter((r) => r.start >= blockOffset && r.end <= blockOffset + block.text.length)
                .map((r) => ({ ...r, start: r.start - blockOffset, end: r.end - blockOffset }))
            : undefined
        const segments = splitMentionSegments(block.text, localRefs)
        return (
          <p key={idx} class="pixel-rich__p">
            {segments.map((seg, si) =>
              seg.mention ? (
                <span key={si} class="pixel-chat__mention" data-testid="chat-mention" data-bot-id={seg.botId}>
                  {seg.text}
                </span>
              ) : (
                <span key={si}>{seg.text}</span>
              )
            )}
          </p>
        )
      })}

      {isLong && (
        <button
          type="button"
          onClick={() => {
            cancelPending() // 键盘 Enter 产生的 click 不经 pointerdown，正文已排入的 300ms 延后切换只能在这里取消，否则两次切换互相抵消
            setExpandedText((v) => !v)
          }}
          aria-expanded={expandedText}
          data-testid="rich-read-full"
        >
          {expandedText ? s.collapse : s.readFull}
        </button>
      )}

      {toolSteps.length > 0 && (
        <div class="pixel-rich__tools" data-testid="rich-tool-steps">
          <button
            type="button"
            aria-expanded={toolsOpen}
            onClick={() => setToolsOpen((v) => !v)}
            data-testid="rich-tools-toggle"
          >
            {s.toolSteps(toolSteps.length)}
          </button>
          {toolsOpen && (
            <ul>
              {toolSteps.map((st) => (
                <li key={st.id}>
                  <strong>{st.name}</strong>: {st.summary}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {imageDataUrl && (
        <div class="pixel-rich__image-wrap">
          <button type="button" onClick={() => setLightboxOpen(true)} aria-label={s.enlargeImage} data-testid="rich-img-thumb">
            <img src={imageDataUrl} alt={s.enlargeImage} />
          </button>
          {lightboxOpen && (
            <div class="pixel-rich__lightbox" role="dialog" aria-label={s.enlargeImage} data-testid="rich-img-lightbox">
              <img src={imageDataUrl} alt={s.enlargeImage} />
              <button type="button" onClick={() => setLightboxOpen(false)} aria-label={s.closeImage} data-testid="rich-img-close">
                {s.closeImage}
              </button>
            </div>
          )}
        </div>
      )}

      {sandboxHtml && (
        <iframe
          class="pixel-rich__sandbox"
          title={s.sandboxTitle}
          sandbox="allow-scripts"
          srcDoc={buildSandboxedHtmlDoc(sandboxHtml)}
          data-testid="rich-sandbox-iframe"
        />
      )}
    </div>
  )
}
