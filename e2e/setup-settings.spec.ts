import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { FakeDsh, VALID_TOKEN } from './fake-dsh'
import { seedPixelMode } from './pixel-mode'

interface SettingsCtx {
  app: ElectronApplication
  page: Page
  userDataDir: string
  xdgDir: string
  readSavedURL(): string | null
  openSettingsViaButton(): Promise<Page>
  openSettingsViaMenu(): Promise<Page>
  close(keepUserData?: boolean): Promise<void>
}

async function launchForSettings(initialConfig?: string, existingUserDataDir?: string): Promise<SettingsCtx> {
  const userDataDir = existingUserDataDir ?? mkdtempSync(join(tmpdir(), 'dsh-setup-ud-'))
  const xdgDir = mkdtempSync(join(tmpdir(), 'dsh-setup-xdg-'))
  if (initialConfig !== undefined) {
    writeFileSync(join(userDataDir, 'config.json'), initialConfig, 'utf8')
  }
  seedPixelMode(userDataDir)
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && k !== 'ELECTRON_RENDERER_URL') env[k] = v
  }
  env['XDG_CONFIG_HOME'] = xdgDir
  env['LANG'] = 'zh_CN.UTF-8'
  env['LC_ALL'] = 'zh_CN.UTF-8'

  const app = await electron.launch({ args: ['.', `--user-data-dir=${userDataDir}`], env, timeout: 30_000 })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')

  const waitSettingsPage = async (): Promise<Page> => {
    let found: Page | undefined
    await expect.poll(() => ((found = app.windows().find((w) => w.url().includes('view=settings'))), found !== undefined)).toBe(true)
    await found!.waitForLoadState('domcontentloaded')
    return found!
  }

  const openSettingsViaButton = async (): Promise<Page> => {
    // 连接设置窗口的正式入口：像素页 preload 的 openSettings 通道（状态面板「打开设置」按钮与应用菜单均走它）。
    await page.evaluate(() => window.dshPixel?.openSettings())
    return waitSettingsPage()
  }

  const openSettingsViaMenu = async (): Promise<Page> => {
    await app.evaluate(({ Menu }) => {
      for (const top of Menu.getApplicationMenu()?.items ?? []) {
        for (const item of top.submenu?.items ?? []) {
          if (item.label === '设置…') {
            item.click()
          }
        }
      }
    })
    return waitSettingsPage()
  }

  return {
    app,
    page,
    userDataDir,
    xdgDir,
    readSavedURL() {
      const p = join(userDataDir, 'config.json')
      if (!existsSync(p)) return null
      return (JSON.parse(readFileSync(p, 'utf8')) as { harnessURL?: string }).harnessURL ?? null
    },
    openSettingsViaButton,
    openSettingsViaMenu,
    async close(keepUserData = false) {
      await app.close()
      if (!keepUserData) {
        rmSync(userDataDir, { recursive: true, force: true })
      }
      rmSync(xdgDir, { recursive: true, force: true })
    }
  }
}

test.describe('设置窗口（像素办公室触发）', () => {
  test('打开设置窗口、重复打开聚焦不新建、保存新地址后只存干净地址且恢复在线', async () => {
    const fake = new FakeDsh()
    await fake.start()
    const ctx = await launchForSettings()
    try {
      const s1 = await ctx.openSettingsViaButton()
      await ctx.page.getByRole('button', { name: '打开设置' }).click()
      expect(ctx.app.windows().filter((w) => w.url().includes('view=settings'))).toHaveLength(1)

      await s1.locator('#settings-url').fill(`${fake.baseURL}?token=${VALID_TOKEN}`)
      await s1.locator('#save').click()
      await expect(ctx.page.getByTestId('connection-status')).toHaveAttribute('data-status', 'online', { timeout: 15000 })
      expect(ctx.readSavedURL()).toBe(fake.baseURL)
      expect(ctx.readSavedURL()).not.toContain(VALID_TOKEN)
    } finally {
      await ctx.close()
      await fake.stop()
    }
  })

  test('编辑后取消与直接关闭设置窗口均不改变配置', async () => {
    const initial = 'https://initial.example.test/'
    const ctx = await launchForSettings(JSON.stringify({ harnessURL: initial }))
    try {
      const s1 = await ctx.openSettingsViaButton()
      await expect(s1.locator('#settings-url')).toHaveValue(initial)
      await s1.locator('#settings-url').fill('https://other.example.test/')
      const s1Closed = s1.waitForEvent('close')
      await s1.evaluate(() => (document.getElementById('cancel') as HTMLButtonElement | null)?.click()).catch(() => {})
      await s1Closed
      await expect.poll(() => ctx.app.windows().filter((w) => w.url().includes('view=settings')).length).toBe(0)
      expect(ctx.readSavedURL()).toBe(initial)

      const s2 = await ctx.openSettingsViaButton()
      await s2.locator('#settings-url').fill('https://other2.example.test/')
      await s2.close()
      await expect.poll(() => ctx.app.windows().filter((w) => w.url().includes('view=settings')).length).toBe(0)
      expect(ctx.readSavedURL()).toBe(initial)
    } finally {
      await ctx.close()
    }
  })

  test('非法地址被实时校验拦截，保存按钮不可用', async () => {
    const ctx = await launchForSettings()
    try {
      const s = await ctx.openSettingsViaButton()
      await s.locator('#settings-url').fill('not-a-valid-url')
      await expect(s.locator('#save')).toBeDisabled()
    } finally {
      await ctx.close()
    }
  })

  test('关闭主窗口即退出应用，设置窗口不能让进程继续存活', async () => {
    const ctx = await launchForSettings()
    try {
      await ctx.openSettingsViaButton()
      const exited = new Promise<void>((resolve) => ctx.app.on('close', () => resolve()))
      await ctx.page.close()
      await expect(exited).resolves.toBeUndefined()
    } finally {
      rmSync(ctx.userDataDir, { recursive: true, force: true })
      rmSync(ctx.xdgDir, { recursive: true, force: true })
    }
  })

  test('从应用菜单打开设置并回显已保存地址', async () => {
    const initial = 'https://saved.example.test/'
    const ctx = await launchForSettings(JSON.stringify({ harnessURL: initial }))
    try {
      const s = await ctx.openSettingsViaMenu()
      await expect(s.locator('#settings-url')).toHaveValue(initial)
    } finally {
      await ctx.close()
    }
  })

  test('保存新地址后重启应用仍使用该新地址', async () => {
    const fake = new FakeDsh()
    await fake.start()
    const ctx1 = await launchForSettings()
    const sharedUserData = ctx1.userDataDir
    try {
      const s = await ctx1.openSettingsViaButton()
      await s.locator('#settings-url').fill(`${fake.baseURL}?token=${VALID_TOKEN}`)
      await s.locator('#save').click()
      await expect(ctx1.page.getByTestId('connection-status')).toHaveAttribute('data-status', 'online', { timeout: 15000 })
      await ctx1.close(true)

      const ctx2 = await launchForSettings(undefined, sharedUserData)
      try {
        await expect(ctx2.page.getByTestId('connection-status')).toHaveAttribute('data-status', 'online', { timeout: 15000 })
        expect(ctx2.readSavedURL()).toBe(fake.baseURL)
      } finally {
        await ctx2.close()
      }
    } finally {
      rmSync(sharedUserData, { recursive: true, force: true })
      await fake.stop()
    }
  })

  test('保存失败时设置窗口保持打开、错误信息不含 token 且主进程不重连', async () => {
    const fake = new FakeDsh()
    await fake.start()
    const ctx = await launchForSettings()
    try {
      const s1 = await ctx.openSettingsViaButton()
      await s1.locator('#settings-url').fill(`${fake.baseURL}?token=${VALID_TOKEN}`)
      await s1.locator('#save').click()
      await expect(ctx.page.getByTestId('connection-status')).toHaveAttribute('data-status', 'online', { timeout: 15000 })

      const s2 = await ctx.openSettingsViaMenu()
      // 取基线前先等后台请求静默（在线后主进程仍可能有延迟请求到达）；下面两条零新增断言不变。
      await fake.waitForApiQuiet()
      const baselineApi = fake.apiRequests.length
      const baselineReq = fake.requests.length
      const newToken = 'new-secret-token-999'
      // 令 userDataDir 只读，阻塞 config.json 原子写入（临时文件创建失败）
      chmodSync(ctx.userDataDir, 0o555)
      try {
        await s2.locator('#settings-url').fill(`${fake.baseURL}?token=${newToken}`)
        await s2.locator('#save').click()
        await expect(s2.locator('#settings-error')).toContainText('保存失败', { timeout: 5000 })
        const errText = await s2.locator('#settings-error').innerText()
        expect(errText).not.toContain(newToken)
        expect(ctx.app.windows().filter((w) => w.url().includes('view=settings'))).toHaveLength(1)
        await new Promise((r) => setTimeout(r, 800))
        expect(fake.apiRequests.length).toBe(baselineApi)
        expect(fake.requests.length).toBe(baselineReq)
        await expect(ctx.page.getByTestId('connection-status')).toHaveAttribute('data-status', 'online')
      } finally {
        chmodSync(ctx.userDataDir, 0o700)
      }
    } finally {
      await ctx.close()
      await fake.stop()
    }
  })
})
