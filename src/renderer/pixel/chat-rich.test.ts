import { describe, expect, it } from 'vitest'
import {
  buildSandboxedHtmlDoc,
  DOWNLOAD_CHUNK_BYTES,
  downloadInChunks,
  parseMarkdownBlocks,
  RICH_TAP_DRAG_TOLERANCE_PX,
  RICH_TOGGLE_IGNORE_SELECTOR,
  RICH_TAP_TOGGLE_DELAY_MS,
  shouldCollapseLongText,
  shouldToggleRichTextOnClick
} from './chat-rich'

describe('聊天富渲染纯逻辑（electron-office-chat-rich）', () => {
  it('解析代码块、表格、任务列表与段落，且不执行脚本', () => {
    const md = [
      'Intro <script>alert(1)</script>',
      '',
      '| ColA | ColB |',
      '| --- | --- |',
      '| 1 | 2 |',
      '',
      '- [x] Done item',
      '- [ ] Open item',
      '',
      '```ts',
      'const x = 1',
      '```'
    ].join('\n')
    const blocks = parseMarkdownBlocks(md)
    expect(blocks.map((b) => b.kind)).toEqual(['paragraph', 'table', 'tasks', 'code'])
    expect(blocks[1]).toEqual({ kind: 'table', headers: ['ColA', 'ColB'], rows: [['1', '2']] })
    expect(blocks[2]).toEqual({
      kind: 'tasks',
      items: [
        { checked: true, text: 'Done item' },
        { checked: false, text: 'Open item' }
      ]
    })
    expect(blocks[3]).toEqual({ kind: 'code', lang: 'ts', code: 'const x = 1' })
  })

  it('按 512 KiB 分块下载并拼装完整字节', async () => {
    const offsets: number[] = []
    const total = DOWNLOAD_CHUNK_BYTES + 128
    const result = await downloadInChunks(total, async (offset, length) => {
      offsets.push(offset)
      return new Uint8Array(length).fill(offset === 0 ? 1 : 2)
    })
    expect(offsets).toEqual([0, DOWNLOAD_CHUNK_BYTES])
    expect(result.byteLength).toBe(total)
    expect(result[0]).toBe(1)
    expect(result[DOWNLOAD_CHUNK_BYTES]).toBe(2)
  })

  it('沙箱 HTML 文档注入严格 CSP，长文本触发折叠判定', () => {
    const doc = buildSandboxedHtmlDoc('<div>hi</div>')
    expect(doc).toContain("default-src 'none'")
    expect(shouldCollapseLongText('a'.repeat(1300))).toBe(true)
    expect(shouldCollapseLongText('short')).toBe(false)
  })
})

describe('点按正文切换长文展开的判定（chat-tap-toggle-collapse）', () => {
  const base = { collapsible: true, interactiveTarget: false, selectionText: '', pointerDistance: 0 }

  it('可折叠 + 非交互目标 + 空选区 + 位移 ≤6px（含恰 6px 边界）返回 true', () => {
    expect(RICH_TAP_DRAG_TOLERANCE_PX).toBe(6)
    expect(shouldToggleRichTextOnClick(base)).toBe(true)
    expect(shouldToggleRichTextOnClick({ ...base, pointerDistance: 6 })).toBe(true)
    expect(shouldToggleRichTextOnClick({ ...base, pointerDistance: 2.5 })).toBe(true)
  })

  it('短消息（collapsible: false）点正文不切换', () => {
    expect(shouldToggleRichTextOnClick({ ...base, collapsible: false })).toBe(false)
  })

  it('点在交互元素上（按钮 / 链接 / 表单等）不切换', () => {
    expect(shouldToggleRichTextOnClick({ ...base, interactiveTarget: true })).toBe(false)
  })

  it('有非空选区不切换；空串与纯空白视为无选区', () => {
    expect(shouldToggleRichTextOnClick({ ...base, selectionText: 'selected' })).toBe(false)
    expect(shouldToggleRichTextOnClick({ ...base, selectionText: '' })).toBe(true)
    expect(shouldToggleRichTextOnClick({ ...base, selectionText: '   \n ' })).toBe(true)
  })

  it('拖拽（位移 >6px）不切换，6px 内切换', () => {
    expect(shouldToggleRichTextOnClick({ ...base, pointerDistance: 7 })).toBe(false)
    expect(shouldToggleRichTextOnClick({ ...base, pointerDistance: 60 })).toBe(false)
    expect(shouldToggleRichTextOnClick({ ...base, pointerDistance: 6 })).toBe(true)
  })
})

describe('点按忽略名单与延时常量（chat-tap-toggle-collapse R1 返工）', () => {
  it('RICH_TOGGLE_IGNORE_SELECTOR 以真实 DOM closest 命中复选框 / 输入控件 / [role="dialog"] 灯箱 / rich-tool-steps 工具步骤区 / iframe 沙箱；延后 300ms', async () => {
    // 本文件跑在 node 环境；借 happy-dom 的 Window 造一个真实 DOM 跑 closest（不切整个文件的环境）
    const { Window } = await import('happy-dom')
    const win = new Window()
    const host = win.document.createElement('div')
    host.innerHTML =
      '<ul data-testid="rich-tool-steps"><li><strong>bash</strong>: ok</li></ul><div role="dialog"><img alt="x" /></div>' +
      '<input type="checkbox" disabled /><input type="text" /><iframe title="sandbox"></iframe><p>正文段落</p>'
    type HasClosest = { closest(selector: string): unknown; outerHTML: string }
    const pick = (sel: string): HasClosest => host.querySelector(sel) as unknown as HasClosest
    for (const el of [
      pick('input[type="checkbox"]'),
      pick('input[type="text"]'),
      pick('[role="dialog"] img'),
      pick('[data-testid="rich-tool-steps"] li'),
      pick('iframe')
    ]) {
      expect(el.closest(RICH_TOGGLE_IGNORE_SELECTOR), el.outerHTML.slice(0, 60)).not.toBeNull()
    }
    expect(pick('p').closest(RICH_TOGGLE_IGNORE_SELECTOR)).toBeNull()
    expect(RICH_TAP_TOGGLE_DELAY_MS).toBe(300)
  })
})
