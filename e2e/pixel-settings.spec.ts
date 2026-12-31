// electron-office-settings-ui 端到端测试（8 项核心用例）：
// ① HUD 按钮与 Ctrl/Cmd+Shift+S 打开系统设置三页签及中英文切换；
// ② 服务商 API Key 密码框不回显与 0.4.3 Unknown endpoint 回退 provider-save（非 Unknown endpoint 不回退）；
// ③ 能力库保存/批准/删除二次确认与按 Bot 挂载；
// ④ 集成页 IM/日程/矢量 SVG 用量图（传 IANA 时区名）/外部密钥只读/连接器/邮箱；
// ⑤ 模型失败修复卡与连接器请求卡直达对应设置页签；
// ⑥ 偏好页团队偏好 patch、分组增删、本机外观语言切换与关于 DS Bot 走 update-check 比对且更新安装取消不发 update-install；
// ⑦ 只读宿主全部写入口禁用且提示「此 DSH 为只读」；
// ⑧ 凭据哨兵（API Key、密钥值、邮箱密码、IM 密钥、MCP env 值、MCP headers 值）在主进程输出、渲染 console 与 userData（含离线 sqlite）0 命中。
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { FakeDsh, VALID_TOKEN } from './fake-dsh'
import { seedPixelMode } from './pixel-mode'

const PIXEL_URL = 'app://local/pixel.html'

const SENTINEL_API_KEY = 'sk-e2e-settings-apikey-9911'
const SENTINEL_SECRET_VAL = 'sec-e2e-settings-value-9922'
const SENTINEL_MAIL_PASS = 'mail-e2e-settings-pass-9933'
const SENTINEL_IM_TOKEN = 'im-e2e-settings-token-9944'
const SENTINEL_MCP_ENV = 'mcp-e2e-env-secret-9955'
const SENTINEL_MCP_HDR = 'mcp-e2e-header-secret-9966'

function scanDirForText(root: string, needles: string[]): string[] {
  const hits: string[] = []
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry)
      let st
      try {
        st = statSync(full)
      } catch {
        continue
      }
      if (st.isDirectory()) {
        walk(full)
      } else if (st.isFile() && st.size <= 32 * 1024 * 1024) {
        let buf: Buffer
        try {
          buf = readFileSync(full)
        } catch {
          continue
        }
        for (const n of needles) {
          if (buf.includes(Buffer.from(n))) {
            hits.push(`${n}@${full}`)
          }
        }
      }
    }
  }
  walk(root)
  return hits
}

interface SettingsSession {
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

async function openSettingsSession(options: { readOnly?: boolean; withRecoveryAndConnector?: boolean } = {}): Promise<SettingsSession> {
  const fake = new FakeDsh()
  await fake.start()
  fake.setTeam({
    revision: 1,
    readOnly: options.readOnly ? true : null,
    mainBotId: 'bot-1',
    bots: [
      {
        id: 'bot-1',
        name: 'Alice',
        role: 'Dev',
        color: 'blue',
        sessionId: 'sess-1',
        sectionId: 'sec-1',
        ...(options.withRecoveryAndConnector ? { blocked: { code: 'provider_error', provider: 'deepseek', at: 1 } } : {})
      }
    ],
    rooms: [{ id: 'room-1', name: 'Ops Room', members: ['bot-1'], sectionId: 'sec-1' }],
    sections: [{ id: 'sec-1', name: 'Core' }],
    capabilities: [
      {
        name: 'mcp-secret',
        kind: 'mcp',
        transport: 'stdio',
        command: 'echo',
        env: { API_TOKEN: SENTINEL_MCP_ENV },
        headers: { Authorization: SENTINEL_MCP_HDR },
        needsApproval: true
      }
    ],
    capabilityStatuses: { 'mcp-secret': 'needs-approval' },
    im: { platforms: ['feishu'], accounts: [] },
    imStatus: {},
    secrets: [
      { name: 'LOCAL_KEY', kind: 'stored' },
      { name: 'EXT_KEY', kind: 'external', externalStatus: 'ok' }
    ],
    secretStore: { backend: 'vault' },
    connectors: [{ id: 'github', name: 'GitHub', connected: false }],
    prefs: { theme: 'deepseek', layout: 'bubble', motion: 'normal', enterToSend: true, memoryAutoRecall: true, backgroundAfterSec: 30 },
    ...(options.withRecoveryAndConnector
      ? {
          connectorRequests: {
            'bot-1': [{ id: 'con-req-1', sessionId: 'sess-1', connectorId: 'github', name: 'GitHub', purpose: 'Sync issues', status: 'pending', askedAt: 1 }]
          }
        }
      : {})
  } as unknown as Parameters<FakeDsh['setTeam']>[0])

  const userDataDir = mkdtempSync(join(tmpdir(), 'dsh-e2e-settings-'))
  seedPixelMode(userDataDir)
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && k !== 'ELECTRON_RENDERER_URL') env[k] = v
  }
  env['LANG'] = 'zh_CN.UTF-8'
  env['LC_ALL'] = 'zh_CN.UTF-8'

  env['XDG_CONFIG_HOME'] = userDataDir
  const app = await electron.launch({
    args: ['.', `--user-data-dir=${userDataDir}`],
    env,
    timeout: 30_000
  })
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
    return found!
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

test.describe('electron-office-settings-ui', () => {
  test('① HUD 按钮与 Ctrl/Cmd+Shift+S 打开系统设置三页签及中英文切换', async () => {
    const s = await openSettingsSession()
    try {
      await s.page.getByTestId('open-settings').click()
      await expect(s.page.getByTestId('settings-panel')).toBeVisible()
      await expect(s.page.getByTestId('settings-models-tab')).toBeVisible()
      await s.page.getByTestId('settings-tab-integrations').click()
      await expect(s.page.getByTestId('settings-integrations-tab')).toBeVisible()
      await s.page.getByTestId('settings-tab-prefs').click()
      await expect(s.page.getByTestId('settings-prefs-tab')).toBeVisible()

      // 切换语言为 English 后标题切为英文
      await s.page.getByTestId('local-language-select').selectOption('en')
      await expect(s.page.getByTestId('settings-panel')).toContainText('System Settings')
      await s.page.getByTestId('settings-panel-close').click()

      await s.page.keyboard.press('Control+Shift+S')
      await expect(s.page.getByTestId('settings-panel')).toBeVisible()
    } finally {
      await s.close()
    }
  })

  test('② 服务商 API Key 密码框不回显与 0.4.3 Unknown endpoint 回退 provider-save（非 Unknown endpoint 不回退）', async () => {
    const s = await openSettingsSession()
    try {
      await s.page.getByTestId('open-settings').click()
      const keyInput = s.page.getByTestId('provider-edit-key-input')
      await expect(keyInput).toHaveAttribute('type', 'password')
      await keyInput.fill(SENTINEL_API_KEY)
      await s.page.getByTestId('provider-set-key-btn').click()
      await expect.poll(() => s.payloadsOf('provider-key').length).toBe(1)
      await expect(keyInput).toHaveValue('')

      // 0.4.3 Unknown endpoint 回退 provider-save
      s.fake.setProviderModelsSaveMode('unknown')
      await s.page.getByTestId('provider-save-models-btn').click()
      await expect.poll(() => s.payloadsOf('provider-save').length).toBe(1)

      // 非 Unknown endpoint 不回退
      s.fake.setProviderModelsSaveMode('refused')
      await s.page.getByTestId('provider-save-models-btn').click()
      await expect(s.page.getByTestId('settings-models-error')).toBeVisible()
      expect(s.payloadsOf('provider-save')).toHaveLength(1)
    } finally {
      await s.close()
    }
  })

  test('③ 能力库保存/批准/删除二次确认与按 Bot 挂载', async () => {
    const s = await openSettingsSession()
    try {
      await s.page.getByTestId('open-settings').click()
      await s.page.getByTestId('capability-approve-mcp-secret').click()
      await expect.poll(() => s.payloadsOf('capability-approve').length).toBe(1)

      await s.page.getByTestId('capability-attach-mcp-secret').click()
      await expect.poll(() => s.payloadsOf('bot-capability').length).toBe(1)

      await s.page.getByTestId('capability-delete-mcp-secret').click()
      await s.page.getByTestId('settings-models-confirm-cancel').click()
      expect(s.payloadsOf('capability-delete')).toHaveLength(0)

      await s.page.getByTestId('capability-delete-mcp-secret').click()
      await s.page.getByTestId('settings-models-confirm-ok').click()
      await expect.poll(() => s.payloadsOf('capability-delete').length).toBe(1)

      await s.page.getByTestId('cap-name-input').fill('test-skill-one')
      await s.page.getByTestId('cap-content-input').fill('Skill body')
      await s.page.getByTestId('cap-save-submit').click()
      await expect.poll(() => s.payloadsOf('capability-save').length).toBe(1)
    } finally {
      await s.close()
    }
  })

  test('④ 集成页 IM/日程/矢量 SVG 用量图（传 IANA 时区名）/外部密钥只读/连接器/邮箱', async () => {
    const s = await openSettingsSession()
    try {
      await s.page.getByTestId('open-settings').click()
      await s.page.getByTestId('settings-tab-integrations').click()

      await expect(s.page.getByTestId('usage-chart-svg')).toBeVisible()
      await expect.poll(() => s.payloadsOf('usage').length).toBeGreaterThanOrEqual(1)
      expect(typeof s.payloadsOf('usage')[0]['timeZone']).toBe('string')
      await expect(s.page.getByTestId('usage-metrics-summary')).toContainText('400')

      // 外部密钥只读无删除按钮
      await expect(s.page.getByTestId('secret-delete-EXT_KEY')).toHaveCount(0)
      await expect(s.page.getByTestId('secret-delete-LOCAL_KEY')).toHaveCount(1)

      await s.page.getByTestId('im-field-appId').fill('cli_test_app_id')
      await s.page.getByTestId('im-field-appSecret').fill(SENTINEL_IM_TOKEN)
      await s.page.getByTestId('im-add-submit').click()
      await expect.poll(() => s.payloadsOf('im-add').length).toBe(1)
      await expect(s.page.getByTestId('im-field-appSecret')).toHaveValue('')

      await s.page.getByTestId('schedule-title-input').fill('Morning Check')
      await s.page.getByTestId('schedule-prompt-input').fill('Run check')
      await s.page.getByTestId('schedule-add-submit').click()
      await expect.poll(() => s.payloadsOf('schedule-create').length).toBe(1)
      await s.page.getByTestId('schedule-pause-sc-1').click()
      await expect.poll(() => s.payloadsOf('schedule-pause').length).toBe(1)
      expect(s.payloadsOf('schedule-pause')[0]).toMatchObject({ id: 'sc-1', active: false })

      await s.page.getByTestId('secret-name-input').fill('NEW_TEST_SECRET')
      await s.page.getByTestId('secret-value-input').fill(SENTINEL_SECRET_VAL)
      await s.page.getByTestId('secret-add-submit').click()
      await expect.poll(() => s.payloadsOf('secret-set').length).toBe(1)

      await s.page.getByTestId('connector-connect-github').click()
      await expect.poll(() => s.payloadsOf('connector-connect').length).toBe(1)

      await s.page.getByTestId('mail-address-input').fill('ops@example.test')
      await s.page.getByTestId('mail-password-input').fill(SENTINEL_MAIL_PASS)
      await s.page.getByTestId('mail-add-submit').click()
      await expect.poll(() => s.payloadsOf('mail-account-add').length).toBe(1)
    } finally {
      await s.close()
    }
  })

  test('⑤ 模型失败修复卡与连接器请求卡直达对应设置页签', async () => {
    const s = await openSettingsSession({ withRecoveryAndConnector: true })
    try {
      await s.page.getByTestId('room-cell').first().click()
      await s.page.getByTestId('recovery-open-models-bot-1').click()
      await expect(s.page.getByTestId('settings-models-tab')).toBeVisible()
      await s.page.getByTestId('settings-panel-close').click()

      await s.page.getByTestId('connector-open-settings-con-req-1').click()
      await expect(s.page.getByTestId('settings-integrations-tab')).toBeVisible()
    } finally {
      await s.close()
    }
  })

  test('⑥ 偏好页团队偏好 patch、分组增删、本机外观语言与关于 DS Bot update-check 比对且更新安装取消不发 update-install', async () => {
    const s = await openSettingsSession()
    try {
      await s.page.getByTestId('open-settings').click()
      await s.page.getByTestId('settings-tab-prefs').click()

      await expect(s.page.getByTestId('about-version-info')).toContainText('0.4.7')
      expect(s.payloadsOf('update-check').length).toBeGreaterThanOrEqual(1)

      await s.page.getByTestId('prefs-theme-select').selectOption('mono')
      await s.page.getByTestId('prefs-save-btn').click()
      await expect.poll(() => s.payloadsOf('set-prefs').length).toBe(1)
      expect(s.payloadsOf('set-prefs')[0]).toEqual({ theme: 'mono' })

      await s.page.getByTestId('section-name-input').fill('NewFloor')
      await s.page.getByTestId('section-add-btn').click()
      await expect.poll(() => s.payloadsOf('section-save').length).toBe(1)

      await s.page.getByTestId('about-update-install-btn').click()
      await s.page.getByTestId('settings-prefs-confirm-cancel').click()
      expect(s.payloadsOf('update-install')).toHaveLength(0)
    } finally {
      await s.close()
    }
  })

  test('⑦ 只读宿主全部写入口禁用且提示「此 DSH 为只读」', async () => {
    const s = await openSettingsSession({ readOnly: true })
    try {
      await s.page.getByTestId('open-settings').click()
      await expect(s.page.getByTestId('settings-readonly-banner')).toContainText('此 DSH 为只读')
      await expect(s.page.getByTestId('provider-add-submit')).toBeDisabled()
      await expect(s.page.getByTestId('cap-save-submit')).toBeDisabled()
      await s.page.getByTestId('settings-tab-prefs').click()
      await expect(s.page.getByTestId('prefs-save-btn')).toBeDisabled()
      await expect(s.page.getByTestId('local-appearance-select')).toBeEnabled()
    } finally {
      await s.close()
    }
  })

  test('⑧ 凭据哨兵（含 MCP env/headers 值）在主进程输出、渲染 console 与 userData（含离线 sqlite）全部 0 命中', async () => {
    const s = await openSettingsSession()
    try {
      await s.page.getByTestId('open-settings').click()
      await s.page.getByTestId('provider-edit-key-input').fill(SENTINEL_API_KEY)
      await s.page.getByTestId('provider-set-key-btn').click()
      await s.page.getByTestId('settings-tab-integrations').click()
      await s.page.getByTestId('im-field-appId').fill('cli_sentinel_app')
      await s.page.getByTestId('im-field-appSecret').fill(SENTINEL_IM_TOKEN)
      await s.page.getByTestId('im-add-submit').click()
      await s.page.getByTestId('secret-name-input').fill('SENTINEL_SEC')
      await s.page.getByTestId('secret-value-input').fill(SENTINEL_SECRET_VAL)
      await s.page.getByTestId('secret-add-submit').click()
      await s.page.getByTestId('mail-address-input').fill('u@example.test')
      await s.page.getByTestId('mail-password-input').fill(SENTINEL_MAIL_PASS)
      await s.page.getByTestId('mail-add-submit').click()
      await s.page.waitForTimeout(300)

      const needles = [
        SENTINEL_API_KEY,
        SENTINEL_SECRET_VAL,
        SENTINEL_MAIL_PASS,
        SENTINEL_IM_TOKEN,
        SENTINEL_MCP_ENV,
        SENTINEL_MCP_HDR
      ]
      const stdoutOut = s.mainStdout.join('')
      const stderrOut = s.mainStderr.join('')
      const consoleOut = s.consoleLogs.join('')
      for (const n of needles) {
        expect(stdoutOut).not.toContain(n)
        expect(stderrOut).not.toContain(n)
        expect(consoleOut).not.toContain(n)
      }
      expect(scanDirForText(s.userDataDir, needles)).toEqual([])
    } finally {
      await s.close()
    }
  })
})
