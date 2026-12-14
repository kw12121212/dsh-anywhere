import { describe, expect, it } from 'vitest'
import { buildSandboxedHtmlDoc, DOWNLOAD_CHUNK_BYTES, downloadInChunks, parseMarkdownBlocks, shouldCollapseLongText } from './chat-rich'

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
