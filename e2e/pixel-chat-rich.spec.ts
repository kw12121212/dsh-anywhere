import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { FakeDsh, VALID_TOKEN } from './fake-dsh'

const PIXEL_ARG = '--dsh-pixel-office'
const PIXEL_URL = 'app://local/pixel.html'

interface SessionHandle {
  fake: FakeDsh
  app: ElectronApplication
  page: Page
  userDataDir: string
  close(): Promise<void>
}

async function openPixelChat(options: {
  langEnv?: string
  withImageLimits?: boolean
  chatResponse?: Record<string, unknown>
}): Promise<SessionHandle> {
  const userDataDir = mkdtempSync(join(tmpdir(), 'dsh-office-chat-rich-e2e-'))
  const fake = new FakeDsh()
  await fake.start()

  const teamBase: Record<string, unknown> = {
    bots: [{ id: 'bot-1', name: 'Coder', color: 'blue', parts: ['bot-1'] }],
    rooms: [{ id: 'room-1', name: 'Dev Room', sectionId: 'sec-1', members: ['bot-1'] }],
    sections: [{ id: 'sec-1', name: 'Floor 1' }],
    agents: []
  }
  if (options.withImageLimits) {
    teamBase.imageLimits = { maxBytes: 5 * 1024 * 1024, maxCount: 4, accept: ['image/png'] }
  }
  fake.setTeam(teamBase as unknown as Parameters<FakeDsh['setTeam']>[0])
  if (options.chatResponse) {
    fake.setChatResponse(options.chatResponse)
  }

  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && key !== 'ELECTRON_RENDERER_URL') {
      env[key] = value
    }
  }
  if (options.langEnv) {
    env.LANG = options.langEnv
    env.LC_ALL = options.langEnv
  }

  const app = await electron.launch({
    args: ['.', PIXEL_ARG, `--user-data-dir=${userDataDir}`],
    env
  })
  const findWin = async (match: (url: string) => boolean): Promise<Page> => {
    let found: Page | undefined
    await expect
      .poll(() => {
        found = app.windows().find((p) => match(p.url()))
        return found !== undefined
      })
      .toBe(true)
    return found as Page
  }
  const targetPage = await findWin((url) => url === PIXEL_URL)
  await targetPage.waitForLoadState('domcontentloaded')
  await expect(targetPage.getByTestId('connection-status')).toHaveAttribute('data-status', 'unconfigured')
  await targetPage.locator('button').first().click()
  const settings = await findWin((url) => url.includes('view=settings'))
  await settings.locator('#settings-url').fill(`${fake.baseURL}?token=${VALID_TOKEN}`)
  await settings.locator('#save').click()
  await expect(targetPage.getByTestId('connection-status')).toHaveAttribute('data-status', 'online')
  // 进入房间聊天面板
  await targetPage.getByTestId('room-cell').first().click()
  await expect(targetPage.getByTestId('pixel-chat')).toBeVisible()

  return {
    fake,
    app,
    page: targetPage,
    userDataDir,
    async close() {
      try {
        await app.close()
      } catch {
        // 忽略已退出
      }
      await fake.stop()
      rmSync(userDataDir, { recursive: true, force: true })
    }
  }
}

const RICH_TEXT =
  '| ColA | ColB |\n| --- | --- |\n| v1 | v2 |\n\n- [x] Done task\n- [ ] Todo task\n\n```ts\nconst x = 42\n```\n\nHello @Coder check this'
const MENTION_START = RICH_TEXT.indexOf('@Coder')

const RICH_CHAT_PAYLOAD: Record<string, unknown> = {
  items: [
    {
      id: 'm1',
      kind: 'bot',
      botId: 'bot-1',
      text: RICH_TEXT,
      toolSteps: [{ id: 't1', name: 'bash', summary: 'echo ok' }],
      // 相对 302：/api/file?path=redirect.png → 302 Location: /api/file?path=final.png → 200 PNG
      imagePath: '/api/file?path=redirect.png',
      // 600 KiB：按 512 KiB 分块应为 2 块
      fileDownload: { path: '/api/file?path=large.bin', name: 'bundle.bin', size: 600 * 1024 },
      sandboxHtml: '<p>Safe card</p>',
      mentions: [{ start: MENTION_START, end: MENTION_START + '@Coder'.length, botId: 'bot-1', name: 'Coder' }]
    }
  ],
  views: [
    {
      id: 'v-chart',
      title: 'Metrics',
      view: {
        type: 'chart',
        kind: 'bar',
        categories: ['Q1', 'Q2'],
        series: [{ name: 'Perf', values: [40, 80] }]
      }
    },
    {
      id: 'v-bad',
      title: 'Broken',
      view: { type: 'unknown-malformed-node', foo: 1 }
    }
  ],
  btwCards: [{ cardId: 'btw-1', question: 'Quick Q', answer: 'Quick A' }],
  cursor: null
}

test.describe('electron-office-chat-rich-wiring 13 项 UI 交互 e2e', () => {
  let session: SessionHandle

  test.beforeAll(async () => {
    session = await openPixelChat({
      langEnv: 'zh_CN.UTF-8',
      withImageLimits: true,
      chatResponse: RICH_CHAT_PAYLOAD
    })
  })

  test.afterAll(async () => {
    await session?.close()
  })

  test('① Markdown 表格 / 任务列表 / 代码块渲染', async () => {
    const rich = session.page.getByTestId('pixel-rich').first()
    await expect(rich.locator('table.pixel-rich__table')).toBeVisible()
    await expect(rich.locator('ul.pixel-rich__tasks input[type="checkbox"]')).toHaveCount(2)
    await expect(rich.locator('pre.pixel-rich__code code')).toContainText('const x = 42')
  })

  test('② 工具步骤折叠（含 aria-expanded 状态切换）', async () => {
    const toggle = session.page.getByTestId('rich-tools-toggle').first()
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await expect(session.page.getByTestId('rich-tool-steps')).toContainText('echo ok')
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  })

  test('③ 图片缩略图点击经 /api/file（302→200）放大', async () => {
    await session.page.getByTestId('chat-load-image-btn').first().click()
    const thumb = session.page.getByTestId('rich-img-thumb').first()
    await expect(thumb).toBeVisible()
    // 主进程确实按 302 → 200 两跳取字节，且两跳都落在同源 /api/file。
    const fileHops = session.fake.apiRequests.filter((r) => r.path === '/api/file').map((r) => r.path)
    expect(fileHops.length).toBeGreaterThanOrEqual(2)
    await thumb.click()
    const lightbox = session.page.getByTestId('rich-img-lightbox').first()
    await expect(lightbox).toBeVisible()
    await expect(lightbox.locator('img')).toHaveAttribute('src', /^data:image\/png;base64,/)
    await session.page.getByTestId('rich-img-close').first().click()
    await expect(lightbox).toHaveCount(0)
  })

  test('④ 512 KiB 文件分块下载', async () => {
    await session.page.getByTestId('chat-file-download-btn').first().click()
    await expect(session.page.getByTestId('chat-download-status')).toContainText('bundle.bin: 614400B / 2 chunks')
  })

  test('⑤ 严格 CSP 沙箱 HTML 卡', async () => {
    const iframe = session.page.getByTestId('rich-sandbox-iframe').first()
    await expect(iframe).toBeVisible()
    await expect(iframe).toHaveAttribute('sandbox', 'allow-scripts')
    const srcdoc = await iframe.getAttribute('srcdoc')
    expect(srcdoc).toContain("default-src 'none'")
  })

  test('⑥ @提及渲染', async () => {
    const mention = session.page.getByTestId('chat-mention').first()
    await expect(mention).toBeVisible()
    await expect(mention).toHaveText('@Coder')
    await expect(mention).toHaveAttribute('data-bot-id', 'bot-1')
  })

  test('⑧ show_view 图表段渲染', async () => {
    const chart = session.page.locator('[data-view-type="chart"]').first()
    await expect(chart).toBeVisible()
    await expect(chart).toHaveAttribute('data-chart-kind', 'bar')
  })

  test('⑨ show_view 畸形/超限降级只读摘要', async () => {
    const card = session.page.locator('[data-testid="pixel-view-card"][data-degraded="true"]').first()
    await expect(card).toBeVisible()
    await expect(card.getByTestId('view-card-degraded')).toBeVisible()
    // 降级卡内不渲染任何交互控件。
    await expect(card.locator('button, input, select')).toHaveCount(0)
  })

  test('⑩ Side chat 新建 / 提问 / 关闭', async () => {
    await session.page.getByTestId('chat-side-btn').click()
    await expect(session.page.getByTestId('side-chat-panel')).toBeVisible()
    await session.page.getByTestId('side-new-btn').click()
    await expect(session.page.getByTestId('side-close-btn')).toBeVisible()
    await session.page.getByTestId('side-ask-input').fill('Ping side')
    await session.page.getByTestId('side-ask-btn').click()
    await expect(session.page.getByTestId('side-entry-row')).toContainText('Side reply ok')
    await session.page.getByTestId('side-close-btn').click()
    await expect(session.page.getByTestId('side-chat-panel')).toHaveCount(0)
  })

  test('⑪ btw 卡展示与删除', async () => {
    const card = session.page.getByTestId('btw-card').first()
    await expect(card).toBeVisible()
    await expect(card).toContainText('Quick Q')
    await session.page.getByTestId('btw-delete-btn').first().click()
    await expect(session.page.getByTestId('btw-card')).toHaveCount(0)
  })

  test('⑬ 仅图标按钮带中文 aria-label 且键盘可达', async () => {
    const attach = session.page.getByTestId('chat-attach-btn')
    await expect(attach).toBeVisible()
    await expect(attach).toHaveAttribute('aria-label', '添加附件')
    await attach.focus()
    await session.page.keyboard.press('Enter')
    await expect(session.page.getByTestId('chat-download-status')).toContainText('ready')
  })
})

test('⑦ state.imageLimits 缺失时不显示附件入口', async () => {
  const s = await openPixelChat({
    langEnv: 'zh_CN.UTF-8',
    withImageLimits: false,
    chatResponse: { items: [], cursor: null }
  })
  try {
    await expect(s.page.getByTestId('chat-attach-btn')).toHaveCount(0)
  } finally {
    await s.close()
  }
})

test('⑫ English 模式聊天面板无未本地化中文，且仅图标按钮带英文 aria-label', async () => {
  const s = await openPixelChat({
    langEnv: 'en_US.UTF-8',
    withImageLimits: true,
    chatResponse: RICH_CHAT_PAYLOAD
  })
  try {
    const chatText = (await s.page.getByTestId('pixel-chat').textContent()) ?? ''
    expect(chatText).not.toMatch(/[\u4e00-\u9fff]/)
    await expect(s.page.getByTestId('chat-attach-btn')).toHaveAttribute('aria-label', 'Attach file')
  } finally {
    await s.close()
  }
})
