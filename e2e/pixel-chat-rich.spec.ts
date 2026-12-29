import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import { FakeDsh, VALID_TOKEN } from './fake-dsh'
import { seedPixelMode } from './pixel-mode'

const PIXEL_URL = 'app://local/pixel.html'

interface SessionHandle {
  fake: FakeDsh
  app: ElectronApplication
  page: Page
  userDataDir: string
  close(): Promise<void>
}

const RICH_TEXT =
  '| ColA | ColB |\n| --- | --- |\n| v1 | v2 |\n\n- [x] Done task\n- [ ] Todo task\n\n```ts\nconst x = 42\n```\n\nHello @Coder check this'
const MENTION_START = RICH_TEXT.indexOf('@Coder')

// 全部使用 tech/dsbot-api.yaml 登记的真实协议字段（脱敏形态）
const RICH_CHAT_PAYLOAD: Record<string, unknown> = {
  items: [
    {
      id: 'm1',
      kind: 'bot',
      botId: 'bot-1',
      seq: 10,
      text: RICH_TEXT,
      mentionRefs: [{ start: MENTION_START, end: MENTION_START + '@Coder'.length, botId: 'bot-1' }],
      imageRefs: [{ attachmentId: 'att-1', mime: 'image/png', name: 'snap.png' }],
      files: [{ name: 'report.bin', sessionId: 'room-1', seq: 10, index: 0 }],
      steps: [{ id: 't1', name: 'bash', summary: 'echo ok' }]
    },
    {
      id: 'btw-1',
      kind: 'btw',
      cardId: 'btw-1',
      question: 'Quick Q',
      answer: 'Quick A'
    }
  ],
  cursor: null
}

const TEAM_VIEWS: Record<string, unknown> = {
  'room-1': [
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
      id: 'v-html',
      title: 'Sandbox',
      view: {
        type: 'html',
        summary: 'Safe card',
        html: '<p>Safe card</p>'
      }
    },
    {
      id: 'v-bad',
      title: 'Broken',
      view: { type: 'unknown-malformed-node', foo: 1 }
    }
  ]
}

async function openPixelChat(options: {
  langEnv?: string
  withImageLimits?: boolean
  withBusyWork?: boolean
  chatResponse?: Record<string, unknown>
}): Promise<SessionHandle> {
  const userDataDir = mkdtempSync(join(tmpdir(), 'dsh-office-chat-rich-e2e-'))
  const fake = new FakeDsh()
  await fake.start()

  const teamBase: Record<string, unknown> = {
    bots: [{ id: 'bot-1', name: 'Coder', color: 'blue', parts: ['bot-1'] }],
    rooms: [{ id: 'room-1', name: 'Dev Room', sectionId: 'sec-1', members: ['bot-1'] }],
    sections: [{ id: 'sec-1', name: 'Floor 1' }],
    agents: [],
    views: TEAM_VIEWS
  }
  if (options.withImageLimits) {
    teamBase.imageLimits = { maxBytes: 16 * 1024 * 1024, maxFileBytes: 64 * 1024 * 1024, maxImagesPerMessage: 8 }
  }
  if (options.withBusyWork) {
    teamBase.work = { bots: { 'bot-1': { status: 'working' }, 'room-1': { status: 'working' } } }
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

  seedPixelMode(userDataDir)
  // setup 链各步给出显式超时（毫秒）：探针实测冷启动整链约 1.3s、暖启动 1.2–1.6s（evidence/impl/repro-beforeall.log），
  // 正常远低于这些数字；显式化只为异常时在 hook 预算内尽早指出卡在哪一步，而不是让整段静默耗尽 60s 后只报 hook timeout。
  // electron.launch 45s：Electron 进程启动与握手（原故障是握手未完成而非进程起得慢；小于 standalone 用例 60s 总预算，卡住时点名）。
  const app = await electron.launch({
    args: ['.', `--user-data-dir=${userDataDir}`],
    env: { ...env, XDG_CONFIG_HOME: userDataDir },
    timeout: 45_000
  })
  const findWin = async (match: (url: string) => boolean): Promise<Page> => {
    let found: Page | undefined
    // 窗口出现 30s：expect.poll 默认只有 5s，冷启动 + 负载下不够；超时直接点名「窗口没出来」。
    await expect
      .poll(
        () => {
          found = app.windows().find((p) => match(p.url()))
          return found !== undefined
        },
        { timeout: 30_000, message: '窗口应在 30 秒内出现' }
      )
      .toBe(true)
    return found as Page
  }
  const targetPage = await findWin((url) => url === PIXEL_URL)
  // 以下各步 15s：页面加载 30s、属性等待 / 点击 / 填写 15s（探针实测单步最长约 0.3s）。
  await targetPage.waitForLoadState('domcontentloaded', { timeout: 30_000 })
  await expect(targetPage.getByTestId('connection-status')).toHaveAttribute('data-status', 'unconfigured', { timeout: 15_000 })
  await targetPage.locator('button').first().click({ timeout: 15_000 })
  const settings = await findWin((url) => url.includes('view=settings'))
  await settings.locator('#settings-url').fill(`${fake.baseURL}?token=${VALID_TOKEN}`, { timeout: 15_000 })
  await settings.locator('#save').click({ timeout: 15_000 })
  await expect(targetPage.getByTestId('connection-status')).toHaveAttribute('data-status', 'online', { timeout: 15_000 })
  await targetPage.getByTestId('room-cell').first().click({ timeout: 15_000 })
  await expect(targetPage.getByTestId('pixel-chat')).toBeVisible({ timeout: 15_000 })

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

// 在线连接状态收成顶栏状态灯后页面变矮，消息列表里的按钮要靠整页滚动才进视口；
// xvfb 软件渲染下点击前的自动滚动量偏小时，滚动后的首个鼠标事件会丢失（点击落空）。
// 点击前先显式滚入视口并等一帧让滚动落定，再执行原点击（design 决策 e2e-scroll-stabilization，不改断言与超时）。
async function scrollIntoViewAndSettle(page: Page, target: Locator): Promise<void> {
  await target.scrollIntoViewIfNeeded()
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())))
}

test.describe('electron-office-chat-rich-wiring 13 项 UI 交互 e2e（真实协议字段）', () => {
  let session: SessionHandle

  test.beforeAll(async () => {
    // 仅本 hook 的预算显式放宽到 120s（config 的 60s 不变）：build 后首次冷启动 + 机器高负载时 Electron 首启链偶发超过 60s
    //（上单首轮 beforeAll hook timeout）；各步已显式超时、正常整链约 1.3s（探针），120s 只是给冷启动链留余量，不是靶标。
    test.setTimeout(120_000)
    session = await openPixelChat({
      langEnv: 'zh_CN.UTF-8',
      withImageLimits: true,
      withBusyWork: true,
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
    await scrollIntoViewAndSettle(session.page, toggle)
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await expect(session.page.getByTestId('rich-tool-steps')).toContainText('echo ok')
    await scrollIntoViewAndSettle(session.page, toggle)
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  })

  test('③ 图片缩略图经 image 端点放大 + 主进程 /api/file 仅查询串 302→200 与跨源/413 防护', async () => {
    const loadImageButton = session.page.getByTestId('chat-load-image-btn').first()
    // 主进程预取也会对页内图片发 image 请求（整份 spec 连跑时与点击交错）：只看点击后新增的请求，
    // 且预取对 room-1 页同一张图的载荷与点击相同、无法区分来源，故断言新增请求包含该载荷而不数条数；
    // 页面自己拿到了图片由其后「缩略图可见 + lightbox 为 data:image」证明（预取只写离线缓存，不回传页面）
    const imageRequestsBefore = session.fake.apiRequests.filter((r) => r.endpoint === 'image').length
    await scrollIntoViewAndSettle(session.page, loadImageButton)
    await loadImageButton.click()
    const thumb = session.page.getByTestId('rich-img-thumb').first()
    await expect(thumb).toBeVisible()
    const addedImageRequests = session.fake.apiRequests.filter((r) => r.endpoint === 'image').slice(imageRequestsBefore)
    expect(addedImageRequests.map((r) => r.payload)).toContainEqual({ sessionId: 'room-1', attachmentId: 'att-1' })
    await thumb.click()
    const lightbox = session.page.getByTestId('rich-img-lightbox').first()
    await expect(lightbox).toBeVisible()
    await expect(lightbox.locator('img')).toHaveAttribute('src', /^data:image\/png;base64,/)
    await session.page.getByTestId('rich-img-close').first().click()
    await expect(lightbox).toHaveCount(0)

    // 同步验证主进程 net.request GET /api/file 通道：仅查询串 302→200、跨源拒绝、413 错误码
    const fileRes = await session.page.evaluate(async () => {
      const fn = (window as unknown as { dshPixel: { fetchFile(p: string): Promise<{ ok: boolean; code?: string; mime?: string }> } }).dshPixel
        .fetchFile
      const ok = await fn('/api/file?path=%2Ftmp%2Fredirect.png')
      const cross = await fn('/api/file?path=%2Ftmp%2Fcross.png')
      const large = await fn('/api/file?path=%2Ftmp%2F413.bin')
      return { ok, cross, large }
    })
    expect(fileRes.ok.ok).toBe(true)
    expect(fileRes.ok.mime).toBe('image/png')
    expect(fileRes.cross).toEqual({ ok: false, code: 'cross-origin' })
    expect(fileRes.large).toEqual({ ok: false, code: '413' })
  })

  test('④ 512 KiB 文件真实分块下载（经 file-download 端点拉取 2 块）', async () => {
    const downloadButton = session.page.getByTestId('chat-file-download-btn').first()
    await scrollIntoViewAndSettle(session.page, downloadButton)
    await downloadButton.click()
    await expect(session.page.getByTestId('chat-download-status')).toContainText('report.bin: 614400B (2)')
    const dlCalls = session.fake.apiRequests.filter((r) => r.endpoint === 'file-download')
    expect(dlCalls.length).toBeGreaterThanOrEqual(2)
  })

  test('⑤ 严格 CSP 沙箱 HTML 卡（随 state.views 内联下发，不走文件端点）', async () => {
    const iframe = session.page.getByTestId('rich-sandbox-iframe').first()
    await expect(iframe).toBeVisible()
    await expect(iframe).toHaveAttribute('sandbox', 'allow-scripts')
    const srcdoc = await iframe.getAttribute('srcdoc')
    expect(srcdoc).toContain("default-src 'none'")
  })

  test('⑥ @提及在正文内联渲染（不在正文上方重复显示）', async () => {
    const mention = session.page.getByTestId('chat-mention')
    await expect(mention).toHaveCount(1)
    await expect(mention).toHaveText('@Coder')
    await expect(mention).toHaveAttribute('data-bot-id', 'bot-1')
    const msgText = (await session.page.getByTestId('chat-msg-row').first().textContent()) ?? ''
    expect(msgText.split('@Coder').length - 1).toBe(1)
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

  test('⑪ btw 卡展示与删除（调 btw-delete）', async () => {
    const card = session.page.getByTestId('btw-card').first()
    await expect(card).toBeVisible()
    await expect(card).toContainText('Quick Q')
    const btwDeleteButton = session.page.getByTestId('btw-delete-btn').first()
    await scrollIntoViewAndSettle(session.page, btwDeleteButton)
    await btwDeleteButton.click()
    await expect(session.page.getByTestId('btw-card')).toHaveCount(0)
    expect(session.fake.apiRequests.some((r) => r.endpoint === 'btw-delete')).toBe(true)
  })

  test('⑬ 仅图标按钮带中文 aria-label、大于 4 KB 附件参数键与 images/files 分流、真实忙碌插话 steer', async () => {
    const attach = session.page.getByTestId('chat-attach-btn')
    await expect(attach).toBeVisible()
    await expect(attach).toHaveAttribute('aria-label', '添加附件')
    await attach.focus()
    // 大于 4 KB 的普通文件（8 KB）触发 stage-file，断言精确参数键 {name, data}
    await session.page.getByTestId('chat-file-input').setInputFiles({
      name: 'big-note.txt',
      mimeType: 'text/plain',
      buffer: Buffer.alloc(8 * 1024, 0x61)
    })
    await expect(session.page.getByTestId('chat-staged-status')).toContainText('1')
    const fileReq = session.fake.apiRequests.find((r) => r.endpoint === 'stage-file')
    expect(fileReq).toBeDefined()
    expect(Object.keys(fileReq?.payload ?? {}).sort()).toEqual(['data', 'name'])

    // 大于 4 KB 的图片（8 KB）触发 stage-image，断言精确参数键 {data, mediaType, name}
    await session.page.getByTestId('chat-file-input').setInputFiles({
      name: 'big-pic.png',
      mimeType: 'image/png',
      buffer: Buffer.alloc(8 * 1024, 0x89)
    })
    await expect(session.page.getByTestId('chat-staged-status')).toContainText('2')
    const imgReq = session.fake.apiRequests.find((r) => r.endpoint === 'stage-image')
    expect(imgReq).toBeDefined()
    expect(Object.keys(imgReq?.payload ?? {}).sort()).toEqual(['data', 'mediaType', 'name'])

    // 真实忙碌插话触发 steer
    await session.page.getByTestId('chat-input').fill('urgent steer')
    await session.page.getByTestId('chat-send-btn').click()
    await expect.poll(() => session.fake.apiRequests.some((r) => r.endpoint === 'steer')).toBe(true)
  })
})

test('⑭ 空闲 Bot 发送普通消息走 send（带 images/files 分流）且私聊 show_view 按 sessionId 显示', async () => {
  const userDataDir = mkdtempSync(join(tmpdir(), 'dsh-office-chat-rich-dm-'))
  const fake = new FakeDsh()
  await fake.start()
  const team = {
    // 0.4.7 真实形态：parts 只列旧分段，不含当前段 sess-idle-1
    bots: [{ id: 'bot-idle', name: 'IdleBot', color: 'green', sessionId: 'sess-idle-1', parts: ['sess-idle-0'] }],
    rooms: [{ id: 'room-idle', name: 'Idle Room', sectionId: 'sec-1', members: ['bot-idle'] }],
    sections: [{ id: 'sec-1', name: 'Floor 1' }],
    agents: [],
    // 只有其他 Bot 在忙，当前 bot-idle 空闲
    work: { bots: { 'other-bot': { status: 'working' } } },
    imageLimits: { maxBytes: 16 * 1024 * 1024, maxFileBytes: 64 * 1024 * 1024, maxImagesPerMessage: 8 },
    views: {
      'sess-idle-1': {
        id: 'dm-view-1',
        title: 'DM Metric',
        view: { type: 'metric', label: 'Score', value: '99' }
      }
    }
  }
  fake.setTeam(team as unknown as Parameters<FakeDsh['setTeam']>[0])
  // 0.4.7 真实形态：chat 应答 cursor 为 {part, beforeSeq} 对象，原样回传 chat {botId, cursor} 翻到更早
  const earlierCursor = { part: 1, beforeSeq: 593 }
  fake.setChatResponse({ sessionId: 'sess-idle-1', items: [{ id: 'm-new', kind: 'bot', botId: 'bot-idle', text: 'newest reply', seq: 605 }], cursor: earlierCursor })
  fake.setChatEarlierResponse({ sessionId: 'sess-idle-1', items: [{ id: 'm-old', kind: 'bot', botId: 'bot-idle', text: 'older reply', seq: 272 }], cursor: null })
  fake.setChatPartResponse(0, { sessionId: 'sess-idle-1', items: [{ id: 'm-part0', kind: 'bot', botId: 'bot-idle', sessionId: 'sess-idle-0', text: 'part one reply', seq: 40 }], cursor: null })
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && k !== 'ELECTRON_RENDERER_URL') env[k] = v
  }
  seedPixelMode(userDataDir)
  const app = await electron.launch({ args: ['.', `--user-data-dir=${userDataDir}`], env: { ...env, XDG_CONFIG_HOME: userDataDir }, timeout: 45_000 })
  try {
    const findWin = async (match: (url: string) => boolean): Promise<Page> => {
      let found: Page | undefined
      await expect.poll(() => ((found = app.windows().find((p) => match(p.url()))), found !== undefined)).toBe(true)
      return found as Page
    }
    const page = await findWin((url) => url === PIXEL_URL)
    await page.waitForLoadState('domcontentloaded')
    await page.locator('button').first().click()
    const settings = await findWin((url) => url.includes('view=settings'))
    await settings.locator('#settings-url').fill(`${fake.baseURL}?token=${VALID_TOKEN}`)
    await settings.locator('#save').click()
    await expect(page.getByTestId('connection-status')).toHaveAttribute('data-status', 'online')
    // 进入群再点成员进入私聊
    await page.getByTestId('room-cell').first().click()
    // 【适配理由：electron-office-fullscreen-scene 起成员列表在聊天对话框的「成员」页签里，先切页签再点成员名；进入私聊的意图不变】
    await page.getByTestId('chat-dialog-tab-members').click()
    await page.locator('.pixel-floor__members button').first().click()
    // 私聊按 sessionId 正确渲染 show_view
    await expect(page.locator('[data-view-type="metric"]')).toContainText('99')
    // 0.4.7 的 chat 只按 botId 定位、不读 sessionId：私聊 chat 负载只有 botId，run-stats 的 botId 仍是 Bot id
    await expect(page.getByTestId('pixel-chat')).toContainText('newest reply')
    const chatReqs = fake.apiRequests.filter((r) => r.endpoint === 'chat')
    expect(chatReqs.length).toBeGreaterThan(0)
    expect(chatReqs.every((r) => r.payload?.botId === 'bot-idle' && !('sessionId' in (r.payload ?? {})))).toBe(true)
    // 加载更早：对象 cursor 必须穿过 IPC 白名单原样到达远端，并渲染更早一页
    await page.getByTestId('chat-load-earlier').click()
    await expect(page.getByTestId('pixel-chat')).toContainText('older reply')
    const pageReq = fake.apiRequests.find((r) => r.endpoint === 'chat' && r.payload?.cursor !== undefined)
    expect(pageReq?.payload).toEqual({ botId: 'bot-idle', cursor: earlierCursor })
    // 分段选择器：旧分段 + 当前段共 2 项，默认最新；选第 1 段按 cursor {part: 0} 查看该段
    const partSelect = page.getByTestId('chat-part-select')
    await expect(partSelect.locator('option')).toHaveCount(2)
    await expect(partSelect).toHaveValue('1')
    const beforeSelect = fake.apiRequests.length
    await partSelect.selectOption('0')
    await expect(page.getByTestId('pixel-chat')).toContainText('part one reply')
    // 选旧分段发出带 cursor part 0 的 chat 请求并渲染旧段文本；后台刷新可能在其后再发无 cursor 请求，故不要求它是最后一个
    const newChats = fake.apiRequests.slice(beforeSelect).filter((r) => r.endpoint === 'chat')
    expect(newChats.map((r) => r.payload)).toContainEqual({ botId: 'bot-idle', cursor: { part: 0 } })
    await page.getByTestId('chat-stats-btn').click()
    await expect.poll(() => fake.apiRequests.some((r) => r.endpoint === 'run-stats')).toBe(true)
    expect(fake.apiRequests.find((r) => r.endpoint === 'run-stats')?.payload?.botId).toBe('bot-idle')
    // 暂存 1 图片 + 1 文件后发送，空闲 Bot 走 send 且 images/files 分流
    await page.getByTestId('chat-file-input').setInputFiles({ name: 'a.png', mimeType: 'image/png', buffer: Buffer.alloc(6 * 1024, 1) })
    await expect(page.getByTestId('chat-staged-status')).toContainText('1')
    await page.getByTestId('chat-file-input').setInputFiles({ name: 'b.txt', mimeType: 'text/plain', buffer: Buffer.alloc(6 * 1024, 2) })
    await expect(page.getByTestId('chat-staged-status')).toContainText('2')
    await page.getByTestId('chat-input').fill('hello idle')
    await page.getByTestId('chat-send-btn').click()
    await expect.poll(() => fake.apiRequests.some((r) => r.endpoint === 'send')).toBe(true)
    const sendReq = fake.apiRequests.find((r) => r.endpoint === 'send')
    // 在旧分段视图里发送：仍发往当前会话，并回到最新分段
    expect(sendReq?.payload?.sessionId).toBe('sess-idle-1')
    await expect(partSelect).toHaveValue('1')
    expect(sendReq?.payload?.images).toEqual(['img-staged-1'])
    expect(sendReq?.payload?.files).toEqual(['file-staged-1'])
    expect(fake.apiRequests.some((r) => r.endpoint === 'steer')).toBe(false)
  } finally {
    await app.close()
    await fake.stop()
    rmSync(userDataDir, { recursive: true, force: true })
  }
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
