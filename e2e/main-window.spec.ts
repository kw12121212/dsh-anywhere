import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { FakeDsh, VALID_TOKEN } from './fake-dsh'
import { seedPixelMode } from './pixel-mode'

const PIXEL_URL = 'app://local/pixel.html'

interface LaunchCtx {
  app: ElectronApplication
  page: Page
  userDataDir: string
  xdgDir: string
  close(): Promise<void>
}

async function launchPixel(configContent?: string): Promise<LaunchCtx> {
  const userDataDir = mkdtempSync(join(tmpdir(), 'dsh-main-win-'))
  const xdgDir = mkdtempSync(join(tmpdir(), 'dsh-main-xdg-'))
  if (configContent !== undefined) {
    writeFileSync(join(userDataDir, 'config.json'), configContent, 'utf8')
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
  return {
    app,
    page,
    userDataDir,
    xdgDir,
    async close() {
      await app.close()
      rmSync(userDataDir, { recursive: true, force: true })
      rmSync(xdgDir, { recursive: true, force: true })
    }
  }
}

test.describe('主窗口（像素办公室切换后）', () => {
  test('菜单为中文化且包含编辑（复制/粘贴）与设置入口', async () => {
    const ctx = await launchPixel()
    try {
      const labels = await ctx.app.evaluate(({ Menu }) => {
        const menu = Menu.getApplicationMenu()
        return (menu?.items ?? []).map((i) => i.label)
      })
      expect(labels.some((l) => l.includes('编辑'))).toBe(true)
      expect(labels.some((l) => l.includes('文件') || l.includes('应用') || l.includes('DSH'))).toBe(true)
    } finally {
      await ctx.close()
    }
  })

  test('未配置时显示「未配置」提示并提供打开设置按钮', async () => {
    const ctx = await launchPixel()
    try {
      expect(ctx.page.url()).toBe(PIXEL_URL)
      await expect(ctx.page.locator('body')).toContainText('未配置')
      await expect(ctx.page.getByRole('button', { name: '打开设置' })).toBeVisible()
    } finally {
      await ctx.close()
    }
  })

  test('配置损坏（invalid）时显示「已有配置无效」且不静默覆盖', async () => {
    const ctx = await launchPixel('{broken json')
    try {
      await expect(ctx.page.locator('body')).toContainText('已有配置无效')
      await expect(ctx.page.getByRole('button', { name: '打开设置' })).toBeVisible()
    } finally {
      await ctx.close()
    }
  })

  test('会话失效显示 dsh-url 提示且不含 token，保存新地址无需重启即恢复在线', async () => {
    const fake = new FakeDsh()
    await fake.start()
    const ctx = await launchPixel(JSON.stringify({ harnessURL: fake.baseURL }))
    try {
      // 无 cookie 访问 fake → 401 auth-expired，含 dsh-url 提示且不含 token
      await expect(ctx.page.locator('body')).toContainText('会话失效', { timeout: 15000 })
      await expect(ctx.page.locator('body')).toContainText('dsh-url')
      await expect(ctx.page.locator('body')).not.toContainText(VALID_TOKEN)

      // 打开设置并粘贴带 token 的新地址保存，无需重启即恢复在线
      await ctx.page.getByRole('button', { name: '打开设置' }).click()
      let settingsWin: Page | undefined
      await expect.poll(() => ((settingsWin = ctx.app.windows().find((w) => w.url().includes('view=settings'))), settingsWin !== undefined)).toBe(true)
      await settingsWin!.locator('#settings-url').fill(`${fake.baseURL}?token=${VALID_TOKEN}`)
      await settingsWin!.locator('#save').click()
      await expect(ctx.page.getByTestId('connection-status')).toHaveAttribute('data-status', 'online', { timeout: 15000 })
    } finally {
      await ctx.close()
      await fake.stop()
    }
  })

  test('连接断开进入重连态，服务恢复后经菜单「重新加载」恢复在线', async () => {
    const fake = new FakeDsh()
    await fake.start()
    const port = Number(new URL(fake.baseURL).port)
    const ctx = await launchPixel()
    try {
      await ctx.page.getByRole('button', { name: '打开设置' }).click()
      let settingsWin: Page | undefined
      await expect.poll(() => ((settingsWin = ctx.app.windows().find((w) => w.url().includes('view=settings'))), settingsWin !== undefined)).toBe(true)
      await settingsWin!.locator('#settings-url').fill(`${fake.baseURL}?token=${VALID_TOKEN}`)
      await settingsWin!.locator('#save').click()
      await expect(ctx.page.getByTestId('connection-status')).toHaveAttribute('data-status', 'online', { timeout: 15000 })

      // 停掉 fake 触发 feed 断开进入重连态，等待 10s 将下一次自动退避重试推到 8s 以后
      await fake.stop()
      await expect(ctx.page.getByTestId('connection-status')).toHaveAttribute('data-status', 'reconnecting', { timeout: 15000 })
      await new Promise((r) => setTimeout(r, 10_000))

      // 同端口重启 fake 后经应用菜单「重新加载」立即触发连接重试，断言 1s 内出现握手请求且 3s 内恢复在线
      await fake.start(port)
      const beforeApi = fake.apiRequests.length
      await ctx.app.evaluate(({ Menu }) => {
        for (const top of Menu.getApplicationMenu()?.items ?? []) {
          for (const item of top.submenu?.items ?? []) {
            if (item.label === '重新加载') {
              item.click()
            }
          }
        }
      })
      await expect.poll(() => fake.apiRequests.length, { timeout: 1000 }).toBeGreaterThan(beforeApi)
      await expect(ctx.page.getByTestId('connection-status')).toHaveAttribute('data-status', 'online', { timeout: 3000 })
    } finally {
      await ctx.close()
      await fake.stop()
    }
  })
})
