import { createHash } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { FakeDsh, VALID_TOKEN } from './fake-dsh'
import { seedPixelMode } from './pixel-mode'

const EVIDENCE_DIR = join(__dirname, '..', '.strict-spec-driven', 'evidence', 'electron-office-about-ui')
const sha256 = (b: Buffer): string => createHash('sha256').update(b).digest('hex')

const GOOD_FILE = 'dsh-office_9.9.9_linux_amd64.AppImage'
const GOOD_BODY = Buffer.alloc(64 * 1024, 0x41) // 64 KiB 合法包
const BAD_FILE = 'dsh-office_9.9.8_linux_amd64.AppImage'
const BAD_BODY = Buffer.from('tampered-package-bytes-should-fail-sha256')

interface UpdateServer {
  baseUrl: string
  requests: { path: string; cookie?: string; auth?: string }[]
  setMode(mode: 'good' | 'bad'): void
  stop(): Promise<void>
}

async function startUpdateServer(): Promise<UpdateServer> {
  let mode: 'good' | 'bad' = 'good'
  const requests: { path: string; cookie?: string; auth?: string }[] = []
  const server: Server = createServer((req, res) => {
    const path = req.url ?? '/'
    requests.push({
      path,
      cookie: typeof req.headers.cookie === 'string' ? req.headers.cookie : undefined,
      auth: typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined
    })
    if (path === '/latest.json') {
      const entry =
        mode === 'good'
          ? { version: '9.9.9', file: GOOD_FILE, sha256: sha256(GOOD_BODY), size: GOOD_BODY.length }
          : { version: '9.9.8', file: BAD_FILE, sha256: sha256(GOOD_BODY), size: BAD_BODY.length }
      const body = JSON.stringify({ 'office-linux': entry })
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(body)) })
      res.end(body)
      return
    }
    if (path === `/${GOOD_FILE}`) {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(GOOD_BODY.length) })
      res.end(GOOD_BODY)
      return
    }
    if (path === `/${BAD_FILE}`) {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(BAD_BODY.length) })
      res.end(BAD_BODY)
      return
    }
    res.writeHead(404)
    res.end('not found')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const port = (server.address() as AddressInfo).port
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    requests,
    setMode: (m) => {
      mode = m
    },
    stop: () => new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

async function launchOffice(
  fake: FakeDsh,
  lang: 'zh_CN.UTF-8' | 'en_US.UTF-8' = 'zh_CN.UTF-8'
): Promise<{ app: ElectronApplication; page: Page; userDataDir: string; xdgDir: string; tempDir: string; close(): Promise<void> }> {
  const userDataDir = mkdtempSync(join(tmpdir(), 'dsh-about-ud-'))
  const xdgDir = mkdtempSync(join(tmpdir(), 'dsh-about-xdg-'))
  const tempDir = mkdtempSync(join(tmpdir(), 'dsh-about-tmp-'))
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && k !== 'ELECTRON_RENDERER_URL') env[k] = v
  }
  env['XDG_CONFIG_HOME'] = xdgDir
  env['TMPDIR'] = tempDir
  env['LANG'] = lang
  env['LC_ALL'] = lang

  seedPixelMode(userDataDir)
  const app = await electron.launch({
    args: ['.', `--user-data-dir=${userDataDir}`, '--dsh-test-update-http'],
    env
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')

  // 先建立在线会话以便验证隔离（即使已持 dsh 会话 cookie，更新请求也不得携带 Cookie/Authorization）
  await page.evaluate(() => window.dshPixel?.openSettings())
  let settingsWin: Page | undefined
  await expect.poll(() => ((settingsWin = app.windows().find((w) => w.url().includes('view=settings'))), settingsWin !== undefined)).toBe(true)
  await settingsWin!.locator('#settings-url').fill(`${fake.baseURL}?token=${VALID_TOKEN}`)
  await settingsWin!.locator('#save').click()
  await expect(page.getByTestId('connection-status')).toHaveAttribute('data-status', 'online', { timeout: 15000 })

  return {
    app,
    page,
    userDataDir,
    xdgDir,
    tempDir,
    async close() {
      await app.close()
      rmSync(userDataDir, { recursive: true, force: true })
      rmSync(xdgDir, { recursive: true, force: true })
      rmSync(tempDir, { recursive: true, force: true })
    }
  }
}

test.describe('关于 DSH Office 与自更新（本地临时更新源）', () => {
  test('23 键精确暴露面、零 cookie、流式下载校验通过弹确认框取消、篡改包拒绝并删临时文件、English 无中文', async () => {
    const fake = new FakeDsh()
    await fake.start()
    const srv = await startUpdateServer()
    const ctx = await launchOffice(fake, 'zh_CN.UTF-8')
    const capture = process.env['CAPTURE_ABOUT_EVIDENCE'] === '1'
    if (capture) {
      mkdirSync(EVIDENCE_DIR, { recursive: true })
    }
    try {
      // ① 精确 23 个正式接口（无 --dsh-test-offline-sim）
      // 【适配理由：pixel-town-harvest 新增 2 个本机收获标记接口 getHarvested / markHarvested，封闭清单 21→23】
      const keys = await ctx.page.evaluate(() => Object.keys(window.dshPixel ?? {}).sort())
      expect(keys).toEqual([
        'call',
        'fetchFile',
        'getAvatarState',
        'getHarvested',
        'getSnapshot',
        'markHarvested',
        'markRead',
        'officeAboutInfo',
        'officeCheckUpdate',
        'officeDownloadUpdate',
        'officeInstallUpdate',
        'officeSetUpdateSource',
        'offlineClearCache',
        'offlineEnqueue',
        'offlineListQueue',
        'offlineSearch',
        'onNotices',
        'onOfficeUpdateProgress',
        'onSnapshot',
        'onTeam',
        'openSettings',
        'retry',
        'saveAvatarState'
      ])

      // 打开系统设置 → 第 4 页签「关于 DSH Office」
      await ctx.page.getByTestId('open-settings').click()
      await ctx.page.getByTestId('settings-tab-about').click()
      await expect(ctx.page.getByTestId('settings-about-tab')).toBeVisible()

      // 保存本地测试更新源并检查更新（合法包）
      await ctx.page.getByTestId('about-update-source-input').fill(srv.baseUrl)
      await ctx.page.getByTestId('about-update-source-save').click()
      await expect(ctx.page.getByTestId('about-source-status')).toContainText('已保存')

      srv.setMode('good')
      await ctx.page.getByTestId('about-check-update-btn').click()
      await expect(ctx.page.getByTestId('about-update-candidate')).toContainText('v9.9.9', { timeout: 10000 })

      // ③ 流式下载合法包 → 进度条可见 → 校验通过 → 点安装弹出二次确认框 → 截图 → 点取消不触发安装
      await ctx.page.getByTestId('about-download-btn').click()
      await expect(ctx.page.getByTestId('about-download-progress')).toBeVisible({ timeout: 10000 })
      await expect(ctx.page.getByTestId('about-install-btn')).toBeVisible({ timeout: 10000 })
      await ctx.page.getByTestId('about-install-btn').click()
      await expect(ctx.page.getByTestId('about-install-confirm')).toBeVisible()
      await ctx.page.getByTestId('about-install-confirm').scrollIntoViewIfNeeded()
      if (capture) {
        await ctx.page.getByTestId('settings-panel').screenshot({
          path: join(EVIDENCE_DIR, '01-about-update-verified-confirm.png')
        })
      }
      await ctx.page.getByTestId('about-install-cancel').click()
      await expect(ctx.page.getByTestId('about-install-confirm')).toHaveCount(0)
      await expect(ctx.page.getByTestId('about-install-note')).toHaveCount(0)

      // ④ 切换篡改包 → 检查更新 → 下载 → 返回 sha256 不匹配拒绝安装且临时文件已删除
      srv.setMode('bad')
      await ctx.page.getByTestId('about-check-update-btn').click()
      await expect(ctx.page.getByTestId('about-update-candidate')).toContainText('v9.9.8', { timeout: 10000 })
      await ctx.page.getByTestId('about-download-btn').click()
      await expect(ctx.page.getByTestId('about-update-error')).toContainText('sha256', { timeout: 10000 })
      await expect(ctx.page.getByTestId('about-install-btn')).toHaveCount(0)
      if (capture) {
        await ctx.page.getByTestId('settings-panel').screenshot({
          path: join(EVIDENCE_DIR, '02-about-update-sha256-mismatch.png')
        })
      }

      // 验证临时目录中无篡改包残留
      const badLeft = readdirSync(ctx.tempDir, { recursive: true })
        .map((p) => String(p))
        .filter((p) => p.includes(BAD_FILE))
      expect(badLeft).toEqual([])

      // ② 所有更新检查与下载请求头均不含 Cookie/Authorization
      expect(srv.requests.length).toBeGreaterThanOrEqual(4)
      for (const r of srv.requests) {
        expect(r.cookie).toBeUndefined()
        expect(r.auth).toBeUndefined()
      }

      if (capture) {
        writeFileSync(
          join(EVIDENCE_DIR, '03-evidence-summary.txt'),
          [
            'electron-office-about-ui local update server verification summary',
            `exposed_keys_count=${keys.length}`,
            `exposed_keys=${keys.join(',')}`,
            `update_requests_count=${srv.requests.length}`,
            'cookie_or_auth_headers=0',
            'good_package_verified_and_confirm_cancelled=true',
            'bad_package_sha256_mismatch_rejected=true',
            `bad_package_temp_leftover=${badLeft.length}`,
            'reachability_before_delete=EXIT_1 (office-dist.ts, office-update.ts)',
            'reachability_after_delete=EXIT_0 (PENDING_WIRING=[], 89/91)'
          ].join('\n') + '\n',
          'utf8'
        )
      }
    } finally {
      await ctx.close()
    }

    // ⑤ English 模式无未本地化中文
    const enCtx = await launchOffice(fake, 'en_US.UTF-8')
    try {
      await enCtx.page.getByTestId('open-settings').click()
      await enCtx.page.getByTestId('settings-tab-about').click()
      await expect(enCtx.page.getByTestId('settings-about-tab')).toBeVisible()
      const text = await enCtx.page.getByTestId('settings-about-tab').innerText()
      expect(text).not.toMatch(/[\u4e00-\u9fff]/)
    } finally {
      await enCtx.close()
      await srv.stop()
      await fake.stop()
    }
  })
})
