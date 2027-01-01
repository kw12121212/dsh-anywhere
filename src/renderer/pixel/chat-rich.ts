/**
 * Electron 像素版聊天富渲染纯逻辑（electron-office-chat-rich）：
 * - 白名单 Markdown 块级解析（代码块、表格、任务列表、段落）：不输出 raw HTML、不执行脚本、不加载远程资源
 * - 文件 512 KiB 分块下载编排
 * - 沙箱 HTML 卡 CSP 包装（配合无 allow-same-origin 的 sandbox iframe 阻断 IPC 与 cookie）
 */

export const DOWNLOAD_CHUNK_BYTES = 512 * 1024
export const LONG_TEXT_THRESHOLD = 1200

/** 点按正文切换长文展开时，落在这类交互元素上的点击不算（按钮 / 链接 / 表单 / 灯箱 dialog / 工具步骤区 / 可编辑区等维持自身行为）。 */
export const RICH_TOGGLE_IGNORE_SELECTOR =
  'button, a, input, select, textarea, label, summary, iframe, [role="button"], [role="link"], [role="checkbox"], [role="dialog"], [data-testid="rich-tool-steps"], [contenteditable="true"]'

/** 点按与按下点的最大位移（px）：超过视为拖拽 / 划选，不切换。 */
export const RICH_TAP_DRAG_TOLERANCE_PX = 6

/** 正文单击切换的延后（ms）：给双击选词留出时间，期间再次按下即取消；按钮不受此延后影响。 */
export const RICH_TAP_TOGGLE_DELAY_MS = 300

export interface RichToggleClickInput {
  readonly collapsible: boolean
  readonly interactiveTarget: boolean
  readonly selectionText: string
  readonly pointerDistance: number
}

/** 点按正文是否切换长文展开：仅可折叠、非交互元素、无选区、位移在容差内。 */
export function shouldToggleRichTextOnClick(input: RichToggleClickInput): boolean {
  return (
    input.collapsible &&
    !input.interactiveTarget &&
    input.selectionText.trim() === '' &&
    input.pointerDistance <= RICH_TAP_DRAG_TOLERANCE_PX
  )
}

export type MarkdownBlock =
  | { readonly kind: 'code'; readonly lang: string; readonly code: string }
  | { readonly kind: 'table'; readonly headers: readonly string[]; readonly rows: readonly (readonly string[])[] }
  | { readonly kind: 'tasks'; readonly items: readonly { readonly checked: boolean; readonly text: string }[] }
  | { readonly kind: 'paragraph'; readonly text: string }

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim())
}

function isTableSeparator(line: string): boolean {
  return /^\|?(\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?$/.test(line.trim())
}

/** 白名单 Markdown 块级解析：仅产出纯文本结构，天然免疫脚本注入与远程资源加载。 */
export function parseMarkdownBlocks(input: string): readonly MarkdownBlock[] {
  const lines = input.replace(/\r\n/g, '\n').split('\n')
  const blocks: MarkdownBlock[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]!
    const trimmed = line.trim()
    if (trimmed.length === 0) {
      i += 1
      continue
    }

    // 代码块 ```lang
    if (trimmed.startsWith('```')) {
      const lang = trimmed.slice(3).trim()
      const codeLines: string[] = []
      i += 1
      while (i < lines.length && !lines[i]!.trim().startsWith('```')) {
        codeLines.push(lines[i]!)
        i += 1
      }
      if (i < lines.length) i += 1
      blocks.push({ kind: 'code', lang, code: codeLines.join('\n') })
      continue
    }

    // 表格
    if (trimmed.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1]!)) {
      const headers = splitTableRow(trimmed)
      i += 2
      const rows: string[][] = []
      while (i < lines.length && lines[i]!.trim().includes('|')) {
        rows.push(splitTableRow(lines[i]!))
        i += 1
      }
      blocks.push({ kind: 'table', headers, rows })
      continue
    }

    // 任务列表
    if (/^- \[[ xX]\] /.test(trimmed)) {
      const items: { checked: boolean; text: string }[] = []
      while (i < lines.length && /^- \[[ xX]\] /.test(lines[i]!.trim())) {
        const cur = lines[i]!.trim()
        items.push({ checked: cur[3] === 'x' || cur[3] === 'X', text: cur.slice(6) })
        i += 1
      }
      blocks.push({ kind: 'tasks', items })
      continue
    }

    // 普通段落
    const para: string[] = [line]
    i += 1
    while (
      i < lines.length &&
      lines[i]!.trim().length > 0 &&
      !lines[i]!.trim().startsWith('```') &&
      !/^- \[[ xX]\] /.test(lines[i]!.trim()) &&
      !(lines[i]!.trim().includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1]!))
    ) {
      para.push(lines[i]!)
      i += 1
    }
    blocks.push({ kind: 'paragraph', text: para.join('\n') })
  }

  return blocks
}

/** 按 512 KiB 分块下载文件并拼装完整字节流。 */
export async function downloadInChunks(
  totalSize: number,
  fetchChunk: (offset: number, length: number) => Promise<Uint8Array>,
  chunkSize = DOWNLOAD_CHUNK_BYTES
): Promise<Uint8Array> {
  const out = new Uint8Array(Math.max(0, totalSize))
  let offset = 0
  while (offset < totalSize) {
    const len = Math.min(chunkSize, totalSize - offset)
    const part = await fetchChunk(offset, len)
    out.set(part.subarray(0, len), offset)
    offset += len
  }
  return out
}

/** 构造带严格 CSP 的沙箱 HTML 文档（禁止网络请求、禁止外部导航，配合无 allow-same-origin 的 sandbox iframe）。 */
export function buildSandboxedHtmlDoc(rawHtml: string): string {
  const csp = "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:;"
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"></head><body>${rawHtml}</body></html>`
}

export function shouldCollapseLongText(text: string): boolean {
  return text.length > LONG_TEXT_THRESHOLD
}
