// @vitest-environment happy-dom
import { render } from 'preact'
import { afterEach, describe, expect, it } from 'vitest'
import { RichMessage } from './RichMessage'

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 10))

afterEach(() => {
  render(null, document.body)
  document.body.innerHTML = ''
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
