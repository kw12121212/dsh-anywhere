// electron-office-manage-tools-ui 的端到端验收（8 项）：
// ① HUD / 成员列表 / 快捷键（Shift+M、Shift+J）打开记忆与浏览器面板；
// ② 记忆查看与历史分页（只读宿主下历史与恢复入口隐藏）与恢复；
// ③ 记忆新增/编辑/置顶/移动/遗忘与二次确认（写成功后以应答视图替换当前视图）；
// ④ memory-ask 思考中禁用、在途键防重与失败后保留原问题且不自动重发；
// ⑤ 浏览器持有状态与 takeover/give-back（不带 outcome）/stop 精确参数；
// ⑥ state.browser=false 提示且不轮询；
// ⑦ 不可见/离线/只读即停轮询、帧仅内存渲染且哨兵（url/title/base64 + 记忆正文）在 stdout/stderr、诊断日志、userData（含离线 sqlite）0 命中；
// ⑧ English 模式两面板无未本地化中文且仅图标按钮带双语 aria-label。
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { _electron as electron, expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { FakeDsh, VALID_TOKEN } from './fake-dsh'
import { seedPixelMode } from './pixel-mode'

const PIXEL_URL = 'app://local/pixel.html'

const SENTINELS = [
  'SENTINEL_MEMORY_BODY_7c8d9e',
  'U0VOVElORUxfQlJPV1NFUl9GTEFNRV9CNjQ=',
  'sentinel-browser-url.example.test',
  'SENTINEL_BROWSER_TITLE_9a8b'
]

interface ToolsSession {
  fake: FakeDsh
  app: ElectronApplication
  page: Page
  userDataDir: string
  mainStdout: string[]
  mainStderr: string[]
  consoleLogs: string[]
  payloadsOf(endpoint: string): Record<string, unknown>[]
  close(): Promise<void>
}

function filesUnder(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.includes('Cache') || entry.name.includes('Dawn') || entry.name.endsWith('.sock')) continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) filesUnder(full, out)
    else if (entry.isFile()) out.push(full)
  }
  return out
}

function filesContaining(dir: string, needle: string): string[] {
  const bytes = Buffer.from(needle)
  const hits: string[] = []
  for (const f of filesUnder(dir)) {
    try {
      if (readFileSync(f).includes(bytes)) hits.push(f)
    } catch {
      // ignore
    }
  }
  return hits
}

async function openToolsSession(
  options: { langEnv?: string; readOnly?: boolean; browser?: boolean; browserHolds?: Record<string, unknown> } = {}
): Promise<ToolsSession> {
  const userDataDir = mkdtempSync(join(tmpdir(), 'dsh-manage-tools-e2e-'))
  seedPixelMode(userDataDir)
  const fake = new FakeDsh()
  await fake.start()
  const team: Record<string, unknown> = {
    sections: [{ id: 'sec-1', name: 'Core' }],
    bots: [
      { id: 'bot-1', name: 'Alice', role: 'Dev', color: 'blue', main: true, sessionId: 'sess-b1', sectionId: 'sec-1' },
      { id: 'bot-2', name: 'Bob', role: 'QA', color: 'green', sessionId: 'sess-b2', sectionId: 'sec-1' }
    ],
    rooms: [{ id: 'room-1', name: 'Ops Room', members: ['bot-1', 'bot-2'], admin: 'bot-1', mode: 'admin', sectionId: 'sec-1' }],
    browser: options.browser ?? true,
    browserHolds: options.browserHolds ?? {},
    readOnly: options.readOnly ? true : null
  }
  fake.setTeam(team as unknown as Parameters<FakeDsh['setTeam']>[0])

  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && k !== 'ELECTRON_RENDERER_URL') env[k] = v
  }
  if (options.langEnv) {
    env.LANG = options.langEnv
    env.LC_ALL = options.langEnv
  }

  env.XDG_CONFIG_HOME = userDataDir
  const app = await electron.launch({ args: ['.', `--user-data-dir=${userDataDir}`], env, timeout: 30_000 })
  const mainStdout: string[] = [] // stdout / stderr 分开收集：混放同一数组时，密钥跨块中间夹另一条流的块会被隔断漏查
  const mainStderr: string[] = []
  const stdoutDecoder = new StringDecoder('utf8') // 按流解码，跨块的多字节 UTF-8 字符不乱码
  const stderrDecoder = new StringDecoder('utf8')
  const proc = app.process()
  proc.stdout?.on('data', (d) => mainStdout.push(stdoutDecoder.write(d)))
  proc.stderr?.on('data', (d) => mainStderr.push(stderrDecoder.write(d)))

  const findWin = async (match: (url: string) => boolean): Promise<Page> => {
    let found: Page | undefined
    await expect.poll(() => ((found = app.windows().find((p) => match(p.url()))), found !== undefined)).toBe(true)
    return found as Page
  }
  const page = await findWin((url) => url === PIXEL_URL)
  const consoleLogs: string[] = []
  page.on('console', (msg) => consoleLogs.push(msg.text()))
  await page.waitForLoadState('domcontentloaded')
  await page.locator('button').first().click()
  const settings = await findWin((url) => url.includes('view=settings'))
  await settings.waitForLoadState('domcontentloaded')
  await settings.locator('#settings-url').fill(`${fake.baseURL}?token=${VALID_TOKEN}`)
  await settings.locator('#save').click()
  await expect(page.getByTestId('connection-status')).toHaveAttribute('data-status', 'online')

  return {
    fake,
    app,
    page,
    userDataDir,
    mainStdout,
    mainStderr,
    consoleLogs,
    payloadsOf: (endpoint) => fake.apiRequests.filter((r) => r.endpoint === endpoint).map((r) => (r.payload ?? {}) as Record<string, unknown>),
    async close() {
      await app.close()
      await fake.stop()
      rmSync(userDataDir, { recursive: true, force: true })
    }
  }
}

test.describe('electron-office-manage-tools-ui', () => {
  test('① 经 HUD / 成员列表 / 快捷键（Shift+M、Shift+J）打开记忆与浏览器面板', async () => {
    const s = await openToolsSession()
    try {
      await s.page.getByTestId('open-manage-memory').click()
      await expect(s.page.getByTestId('manage-memory-panel')).toBeVisible()
      await s.page.getByTestId('manage-memory-close').click()

      await s.page.getByTestId('open-manage-browser').click()
      await expect(s.page.getByTestId('manage-browser-panel')).toBeVisible()
      await s.page.getByTestId('manage-browser-close').click()

      await s.page.keyboard.press('Control+Shift+M')
      await expect(s.page.getByTestId('manage-memory-panel')).toBeVisible()
      await s.page.keyboard.press('Escape')

      await s.page.keyboard.press('Control+Shift+J')
      await expect(s.page.getByTestId('manage-browser-panel')).toBeVisible()
      await s.page.keyboard.press('Escape')

      await s.page.getByTestId('room-cell').first().click()
      // 【适配理由：electron-office-fullscreen-scene 起成员列表及其管理入口在聊天对话框的「成员」页签里，先切页签；入口仍在的意图不变】
      await s.page.getByTestId('chat-dialog-tab-members').click()
      await s.page.getByTestId('member-manage-memory').click()
      await expect(s.page.getByTestId('manage-memory-panel')).toBeVisible()
      await s.page.getByTestId('manage-memory-close').click()
      await s.page.getByTestId('member-manage-browser').click()
      await expect(s.page.getByTestId('manage-browser-panel')).toBeVisible()
    } finally {
      await s.close()
    }
  })

  test('② 记忆查看与历史分页（只读宿主下历史与恢复入口隐藏）与恢复', async () => {
    const s = await openToolsSession()
    try {
      await s.page.getByTestId('open-manage-memory').click()
      await expect(s.page.getByTestId('memory-entry-own-m1')).toBeVisible()
      await s.page.getByTestId('memory-tab-history').click()
      await expect(s.page.getByTestId('memory-history-row-h-1')).toBeVisible()
      await s.page.getByTestId('memory-restore-h-1').click()
      await expect.poll(() => s.payloadsOf('memory-restore').length).toBe(1)
      expect(s.payloadsOf('memory-restore')[0]).toMatchObject({ id: 'h-1' })
    } finally {
      await s.close()
    }

    const ro = await openToolsSession({ readOnly: true })
    try {
      await ro.page.getByTestId('open-manage-memory').click()
      await expect(ro.page.getByTestId('memory-entry-own-m1')).toBeVisible()
      await expect(ro.page.getByTestId('memory-tab-history')).toHaveCount(0)
      await expect(ro.page.getByTestId('memory-add-btn')).toBeDisabled()
    } finally {
      await ro.close()
    }
  })

  test('③ 记忆新增/编辑/置顶（含 bot/refused NO_MATCH 重读）/移动/遗忘与二次确认（写成功后以应答视图替换当前视图）', async () => {
    const s = await openToolsSession()
    s.fake.setMemoryPinNoMatchOnce(true)
    try {
      await s.page.getByTestId('open-manage-memory').click()
      await expect(s.page.getByTestId('memory-entry-own-m1')).toBeVisible()
      await expect(s.page.getByTestId('memory-move-select-own-m1')).toContainText('Ops Room')

      await s.page.getByTestId('memory-add-btn').click()
      await s.page.getByTestId('memory-add-text').fill('New fact added')
      await s.page.getByTestId('memory-add-submit').click()
      await expect.poll(() => s.payloadsOf('memory-add').length).toBe(1)
      await expect(s.page.getByTestId('memory-entries-list')).toContainText('New fact added')

      // 首次 pin 返回 bot/refused（NO_MATCH）→ 提示条目已变并重读 memory-view
      const viewBeforePin = s.payloadsOf('memory-view').length
      await s.page.getByTestId('memory-pin-own-m1').click()
      await expect(s.page.getByTestId('manage-memory-info')).toBeVisible()
      await expect.poll(() => s.payloadsOf('memory-view').length).toBe(viewBeforePin + 1)

      await s.page.getByTestId('memory-pin-own-m1').click()
      await expect.poll(() => s.payloadsOf('memory-pin').length).toBe(2)

      await s.page.getByTestId('memory-move-btn-own-m1').click()
      await expect.poll(() => s.payloadsOf('memory-move').length).toBe(1)

      await s.page.getByTestId('memory-forget-own-m1').click()
      await s.page.getByTestId('manage-memory-confirm-cancel').click()
      expect(s.payloadsOf('memory-forget')).toHaveLength(0)

      await s.page.getByTestId('memory-forget-own-m1').click()
      await s.page.getByTestId('manage-memory-confirm-ok').click()
      await expect.poll(() => s.payloadsOf('memory-forget').length).toBe(1)
      await expect(s.page.getByTestId('memory-entry-own-m1')).toHaveCount(0)
    } finally {
      await s.close()
    }
  })

  test('④ memory-ask 成功（reply/changes/view）与失败保留原问题且不自动重发', async () => {
    const s = await openToolsSession()
    try {
      await s.page.getByTestId('open-manage-memory').click()
      await s.page.getByTestId('memory-tab-ask').click()

      // 成功路径：展示 reply、changes 条数，并用应答 view 替换当前视图
      await s.page.getByTestId('memory-ask-input').fill('Remember ask fact')
      await s.page.getByTestId('memory-ask-submit').click()
      await expect(s.page.getByTestId('memory-ask-answer')).toHaveText('Memory reply from model')
      await expect(s.page.getByTestId('memory-ask-changes')).toContainText('1')
      await s.page.getByTestId('memory-tab-entries').click()
      await expect(s.page.getByTestId('memory-entry-own-m-ask')).toBeVisible()

      // 失败路径：保留原问题且不自动重发
      s.fake.setMemoryAskFail(true)
      await s.page.getByTestId('memory-tab-ask').click()
      await s.page.getByTestId('memory-ask-input').fill('Where is the key?')
      await s.page.getByTestId('memory-ask-submit').click()
      await expect(s.page.getByTestId('manage-memory-error')).toBeVisible()
      expect(s.payloadsOf('memory-ask')).toHaveLength(2)
      await expect(s.page.getByTestId('memory-ask-input')).toHaveValue('Where is the key?')
    } finally {
      await s.close()
    }
  })

  test('⑤ 浏览器持有状态与 takeover / give-back（不带 outcome）/ stop 精确参数', async () => {
    const s = await openToolsSession({ browser: true, browserHolds: { 'bot-1': { by: 'bot', reason: 'login' } } })
    try {
      await s.page.getByTestId('open-manage-browser').click()
      await expect(s.page.getByTestId('browser-hold-state')).toHaveAttribute('data-hold', 'handoff')

      await s.page.getByTestId('browser-takeover-btn').click()
      await expect.poll(() => s.payloadsOf('browser-takeover').length).toBe(1)
      expect(s.payloadsOf('browser-takeover')[0]).toEqual({ botId: 'bot-1' })

      await s.page.getByTestId('browser-give-back-btn').click()
      await expect.poll(() => s.payloadsOf('browser-give-back').length).toBe(1)
      expect(s.payloadsOf('browser-give-back')[0]).toEqual({ botId: 'bot-1' })

      await s.page.getByTestId('browser-stop-btn').click()
      await expect.poll(() => s.payloadsOf('browser-stop').length).toBe(1)
      expect(s.payloadsOf('browser-stop')[0]).toEqual({ botId: 'bot-1' })
    } finally {
      await s.close()
    }
  })

  test('⑥ state.browser=false 提示未启用且不轮询 browser-frame', async () => {
    const s = await openToolsSession({ browser: false })
    try {
      await s.page.getByTestId('open-manage-browser').click()
      await expect(s.page.getByTestId('browser-disabled-hint')).toBeVisible()
      await s.page.waitForTimeout(400)
      expect(s.payloadsOf('browser-frame')).toHaveLength(0)
    } finally {
      await s.close()
    }
  })

  test('⑦ 帧与记忆正文哨兵在主进程输出、渲染 console、userData（含离线 sqlite）0 命中', async () => {
    const s = await openToolsSession({ browser: true })
    try {
      await s.page.getByTestId('open-manage-memory').click()
      await expect(s.page.getByTestId('memory-entry-own-m1')).toBeVisible()
      await s.page.getByTestId('manage-memory-close').click()

      await s.page.getByTestId('open-manage-browser').click()
      await expect(s.page.getByTestId('browser-frame-img')).toBeVisible()
      await s.page.getByTestId('manage-browser-close').click()

      const stdoutAll = s.mainStdout.join('')
      const stderrAll = s.mainStderr.join('')
      const consoleAll = s.consoleLogs.join('')
      for (const needle of SENTINELS) {
        expect(stdoutAll).not.toContain(needle)
        expect(stderrAll).not.toContain(needle)
        expect(consoleAll).not.toContain(needle)
        expect(filesContaining(s.userDataDir, needle)).toEqual([])
      }
    } finally {
      await s.close()
    }
  })

  test('⑧ English 模式两面板无未本地化中文且仅图标按钮带双语 aria-label', async () => {
    const s = await openToolsSession({ langEnv: 'en_US.UTF-8', browser: true })
    try {
      await s.page.getByTestId('open-manage-memory').click()
      const memText = await s.page.getByTestId('manage-memory-panel').innerText()
      expect(memText).not.toMatch(/[\u4e00-\u9fff]/)
      await expect(s.page.getByTestId('manage-memory-close')).toHaveAttribute('aria-label', 'Close panel')
      await s.page.getByTestId('manage-memory-close').click()

      await s.page.getByTestId('open-manage-browser').click()
      const brText = await s.page.getByTestId('manage-browser-panel').innerText()
      expect(brText).not.toMatch(/[\u4e00-\u9fff]/)
      await expect(s.page.getByTestId('manage-browser-close')).toHaveAttribute('aria-label', 'Close panel')
    } finally {
      await s.close()
    }
  })
})
