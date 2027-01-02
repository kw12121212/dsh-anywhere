// @vitest-environment happy-dom
import { render } from 'preact'
import { afterEach, describe, expect, it } from 'vitest'
import { RICH_TAP_TOGGLE_DELAY_MS } from './chat-rich'
import { RichMessage } from './RichMessage'

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 10))

afterEach(() => {
  render(null, document.body)
  document.body.innerHTML = ''
  window.getSelection()?.removeAllRanges() // 清文字选区，防用例间污染（残留选区会让下一条用例的正文点击被当成拖选）
})

describe('RichMessage（electron-office-chat-rich）', () => {
  it('渲染 Markdown 表格/代码块/折叠工具步骤、缩略图点击放大与严格隔离的 sandbox iframe', async () => {
    render(
      <RichMessage
        lang="en"
        text={'| A | B |\n| --- | --- |\n| 1 | 2 |\n\n```js\n1+1\n```'}
        toolSteps={[{ id: 't1', name: 'bash', summary: 'ok' }]}
        imageDataUrl="data:image/png;base64,iVBORw0KGgo="
        sandboxHtml="<p>hello</p>"
      />,
      document.body
    )

    expect(document.body.querySelector('table')).toBeTruthy()
    expect(document.body.querySelector('pre code')?.textContent).toBe('1+1')
    const toolsToggle = document.body.querySelector('[data-testid="rich-tools-toggle"]') as HTMLButtonElement
    expect(toolsToggle.getAttribute('aria-expanded')).toBe('false')
    toolsToggle.click()
    await flush()
    expect(toolsToggle.getAttribute('aria-expanded')).toBe('true')

    // 缩略图点击放大
    ;(document.body.querySelector('[data-testid="rich-img-thumb"]') as HTMLButtonElement).click()
    await flush()
    expect(document.body.querySelector('[data-testid="rich-img-lightbox"]')).toBeTruthy()

    // 沙箱 iframe：仅 allow-scripts，绝无 allow-same-origin
    const iframe = document.body.querySelector('[data-testid="rich-sandbox-iframe"]') as HTMLIFrameElement
    expect(iframe.getAttribute('sandbox')).toBe('allow-scripts')
    expect(iframe.getAttribute('sandbox')).not.toContain('allow-same-origin')
  })
})

// ---- 点按整条长消息正文切换展开 / 收起（chat-tap-toggle-collapse）----
const LONG_TEXT = '段落一。' + '正文内容。'.repeat(260) + '\n\n第二段也是正文。' + '继续。'.repeat(120)
const rich = (): HTMLElement => document.body.querySelector('[data-testid="pixel-rich"]') as HTMLElement
const readFullBtn = (): HTMLButtonElement | null =>
  document.body.querySelector('[data-testid="rich-read-full"]') as HTMLButtonElement | null
const paragraphs = (): HTMLParagraphElement[] => Array.from(rich().querySelectorAll('p'))
const textOf = (): string => Array.from(rich().querySelectorAll('p')).map((p) => p.textContent ?? '').join('\n')

/** 以 MouseEvent 派发 pointerdown + click（happy-dom 有 PointerEvent，但统一用 MouseEvent 以保证 bubbles 与坐标可读）。
 *  正文单击切换按设计延后 RICH_TAP_TOGGLE_DELAY_MS（300ms）执行；settled = 等过延后（真定时器：preact effect 调度走 rAF/setTimeout，fake timers 会一起冻住）。 */
const settleToggle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, RICH_TAP_TOGGLE_DELAY_MS + 40))
async function tap(el: Element, dx = 0, dy = 0, from: Element | null = null, detail = 1): Promise<void> {
  ;(from ?? el).dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 10, clientY: 10 }))
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 10 + dx, clientY: 10 + dy, detail }))
  await flush()
}
async function tapAndSettle(el: Element, dx = 0, dy = 0, detail = 1): Promise<void> {
  await tap(el, dx, dy, null, detail)
  await settleToggle()
}

function selectParagraphText(): void {
  const p = paragraphs()[0]!
  const range = document.createRange()
  range.selectNodeContents(p)
  const sel = window.getSelection()!
  sel.removeAllRanges()
  sel.addRange(range)
  expect(sel.toString().length).toBeGreaterThan(0)
}

describe('RichMessage 点按正文切换长文展开（chat-tap-toggle-collapse）', () => {
  it('长文本默认折叠；点正文展开（全文可见、按钮变「收起」、aria-expanded=true）；再点正文收起', async () => {
    render(<RichMessage lang="en" text={LONG_TEXT} />, document.body)
    const collapsedText = textOf()
    expect(collapsedText.endsWith('…')).toBe(true)
    expect(readFullBtn()?.textContent).toBe('Read full text')
    expect(readFullBtn()?.getAttribute('aria-expanded')).toBe('false')

    await tapAndSettle(paragraphs()[0]!)
    expect(textOf()).toBe(LONG_TEXT.replace(/\n\n/g, '\n'))
    expect(textOf().endsWith('…')).toBe(false)
    expect(readFullBtn()?.textContent).toBe('Collapse')
    expect(readFullBtn()?.getAttribute('aria-expanded')).toBe('true')

    await tapAndSettle(paragraphs()[paragraphs().length - 1]!)
    expect(textOf()).toBe(collapsedText)
    expect(readFullBtn()?.textContent).toBe('Read full text')
    expect(readFullBtn()?.getAttribute('aria-expanded')).toBe('false')
  })

  it('点「阅读全文」再点「收起」按钮每次只切一次（不被冒泡到正文的点击抵消）', async () => {
    render(<RichMessage lang="en" text={LONG_TEXT} />, document.body)
    const collapsedText = textOf()
    const fullText = LONG_TEXT.replace(/\n\n/g, '\n')
    await tap(readFullBtn()!)
    expect(textOf()).toBe(fullText) // 按钮立即切换
    await settleToggle()
    expect(textOf()).toBe(fullText) // 延后窗口过后也没有被正文点击抵消
    expect(readFullBtn()?.getAttribute('aria-expanded')).toBe('true')
    await tap(readFullBtn()!)
    expect(textOf()).toBe(collapsedText)
    await settleToggle()
    expect(textOf()).toBe(collapsedText)
    expect(readFullBtn()?.getAttribute('aria-expanded')).toBe('false')
  })

  it('点工具步骤按钮、图片缩略图、任务复选框只做自身动作，不改变长文本展开状态', async () => {
    const md = `- [x] done\n- [ ] open\n\n${'正文。'.repeat(500)}`
    render(
      <RichMessage lang="en" text={md} toolSteps={[{ id: 't1', name: 'bash', summary: 'ok' }]} imageDataUrl="data:image/png;base64,iVBORw0KGgo=" />,
      document.body
    )
    const collapsedText = textOf()
    expect(readFullBtn()?.getAttribute('aria-expanded')).toBe('false')
    const toolsToggle = document.body.querySelector('[data-testid="rich-tools-toggle"]') as HTMLButtonElement
    await tapAndSettle(toolsToggle)
    expect(toolsToggle.getAttribute('aria-expanded')).toBe('true')
    expect(textOf()).toBe(collapsedText)
    expect(readFullBtn()?.getAttribute('aria-expanded')).toBe('false')

    await tapAndSettle(document.body.querySelector('[data-testid="rich-img-thumb"]')!)
    expect(document.body.querySelector('[data-testid="rich-img-lightbox"]')).toBeTruthy()
    expect(textOf()).toBe(collapsedText)

    const checkbox = rich().querySelector('input[type="checkbox"]') as HTMLInputElement
    await tapAndSettle(checkbox)
    expect(textOf()).toBe(collapsedText)
    expect(readFullBtn()?.getAttribute('aria-expanded')).toBe('false')
  })

  it('选中文字或拖拽（pointerdown 与 click 坐标差 >6px）时点正文不切换', async () => {
    render(<RichMessage lang="en" text={LONG_TEXT} />, document.body)
    const collapsedText = textOf()
    const p0 = paragraphs()[0]!

    // 按下时无选区、松开时已有选区（拖选一段文字）
    p0.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 10, clientY: 10 }))
    selectParagraphText()
    p0.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 10, clientY: 10, detail: 1 }))
    await settleToggle()
    expect(window.getSelection()?.toString().length ?? 0).toBeGreaterThan(0)
    expect(textOf()).toBe(collapsedText)
    window.getSelection()?.removeAllRanges()

    await tapAndSettle(p0, 7, 0)
    expect(textOf()).toBe(collapsedText)
    await tapAndSettle(p0, 0, 40)
    expect(textOf()).toBe(collapsedText)
    expect(readFullBtn()?.getAttribute('aria-expanded')).toBe('false')

    await tapAndSettle(p0, 6, 0)
    expect(textOf().endsWith('…')).toBe(false)
  })

  it('短消息点正文无变化且不显示「阅读全文」', async () => {
    const short = '短消息，不折叠。'
    render(<RichMessage lang="en" text={short} />, document.body)
    expect(readFullBtn()).toBeNull()
    await tapAndSettle(paragraphs()[0]!)
    expect(textOf()).toBe(short)
    expect(readFullBtn()).toBeNull()
  })
})

describe('RichMessage 点按守卫（chat-tap-toggle-collapse R1 返工：灯箱 / 双击选词 / 拖选后取消 / 工具步骤内容）', () => {
  it('① 点灯箱图片不切换长文（灯箱 role="dialog" 在忽略名单）', async () => {
    render(<RichMessage lang="en" text={LONG_TEXT} imageDataUrl="data:image/png;base64,iVBORw0KGgo=" />, document.body)
    const collapsedText = textOf()
    await tap(document.body.querySelector('[data-testid="rich-img-thumb"]')!)
    const lightbox = document.body.querySelector('[data-testid="rich-img-lightbox"]') as HTMLElement
    expect(lightbox).toBeTruthy()
    expect(lightbox.getAttribute('role')).toBe('dialog')
    await tapAndSettle(lightbox.querySelector('img')!)
    expect(textOf()).toBe(collapsedText)
    expect(readFullBtn()?.getAttribute('aria-expanded')).toBe('false')
  })

  it('② 双击正文不切换且 300ms 后仍不变；单击 300ms 前不切换、300ms 后切换；「阅读全文」按钮仍立即切换', async () => {
    render(<RichMessage lang="en" text={LONG_TEXT} />, document.body)
    const collapsedText = textOf()
    const p0 = paragraphs()[0]!
    // 双击：detail 1 的 pointerdown+click，紧接 detail 2 的 pointerdown+click（第二次按下取消第一次的延后）
    await tap(p0, 0, 0, null, 1)
    expect(textOf()).toBe(collapsedText) // 300ms 前未切
    await tap(p0, 0, 0, null, 2)
    await settleToggle()
    expect(textOf()).toBe(collapsedText) // 300ms 后仍未切
    // 单击：300ms 前不切换
    await tap(p0)
    expect(textOf()).toBe(collapsedText)
    expect(readFullBtn()?.getAttribute('aria-expanded')).toBe('false')
    await settleToggle()
    expect(textOf().endsWith('…')).toBe(false)
    expect(readFullBtn()?.getAttribute('aria-expanded')).toBe('true')
    // 按钮立即切换（不等延后）
    await tap(readFullBtn()!)
    expect(textOf()).toBe(collapsedText)
    expect(readFullBtn()?.getAttribute('aria-expanded')).toBe('false')
  })

  it('③ pointerdown 时已有选区、随后选区被清空再 click：不切换（拖选后点别处取消选区）', async () => {
    render(<RichMessage lang="en" text={LONG_TEXT} />, document.body)
    const collapsedText = textOf()
    const p0 = paragraphs()[0]!
    selectParagraphText()
    p0.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 10, clientY: 10 }))
    window.getSelection()?.removeAllRanges() // 浏览器：pointerdown 后清选区，再派发 click
    p0.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 10, clientY: 10 }))
    await settleToggle()
    expect(textOf()).toBe(collapsedText)
    expect(readFullBtn()?.getAttribute('aria-expanded')).toBe('false')
  })

  it('④ 点已展开的工具步骤内容（非按钮文本）不切换长文', async () => {
    const md = `${'正文。'.repeat(500)}`
    render(<RichMessage lang="en" text={md} toolSteps={[{ id: 't1', name: 'bash', summary: 'ok' }]} />, document.body)
    const collapsedText = textOf()
    await tap(document.body.querySelector('[data-testid="rich-tools-toggle"]')!)
    const content = rich().querySelector('[data-testid="rich-tool-steps"] li strong')!
    expect(content.textContent).toBe('bash')
    await tapAndSettle(content)
    expect(textOf()).toBe(collapsedText)
    expect(readFullBtn()?.getAttribute('aria-expanded')).toBe('false')
  })
})

describe('RichMessage「阅读全文 / 收起」按钮取消待处理的正文切换（fix-rich-tap-button-cancel：chat-tap R2/R3 NIT）', () => {
  it('正文单击排入 300ms 延后切换后、触发前按按钮（键盘 Enter 产生的 click，没有 pointerdown）：按钮先取消待处理切换，最终只切一次并保持按钮后的状态', async () => {
    render(<RichMessage lang="en" text={LONG_TEXT} />, document.body)
    const collapsedText = textOf()
    const fullText = LONG_TEXT.replace(/\n\n/g, '\n')
    // 折叠 → 点正文：排入 300ms 延后展开
    await tap(paragraphs()[0]!)
    expect(textOf()).toBe(collapsedText) // 300ms 前未切
    // 300ms 内按「阅读全文」：键盘 Enter 产生的 click 不经 pointerdown（正文的 onPointerDown 取消不到），只能靠按钮 onClick 自己取消
    readFullBtn()!.click()
    await flush()
    expect(textOf()).toBe(fullText) // 按钮立即展开
    expect(readFullBtn()?.textContent).toBe('Collapse')
    expect(readFullBtn()?.getAttribute('aria-expanded')).toBe('true')
    await settleToggle() // 等过延后窗口（340ms）：旧写法在此被排入的切换抵消回折叠
    expect(textOf()).toBe(fullText)
    expect(readFullBtn()?.getAttribute('aria-expanded')).toBe('true')

    // 反向：展开 → 点正文排入 300ms 延后收起 → 300ms 内按「收起」
    await tap(paragraphs()[0]!)
    expect(textOf()).toBe(fullText)
    readFullBtn()!.click()
    await flush()
    expect(textOf()).toBe(collapsedText)
    expect(readFullBtn()?.getAttribute('aria-expanded')).toBe('false')
    await settleToggle()
    expect(textOf()).toBe(collapsedText)
    expect(readFullBtn()?.textContent).toBe('Read full text')
    expect(readFullBtn()?.getAttribute('aria-expanded')).toBe('false')
  })
})
