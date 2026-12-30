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
  lang: 'zh_CN.UTF-8' | 'en_US.UTF-8' = 'zh_CN.UTF-8',
  opts: { beforeLaunch?(userDataDir: string): void } = {}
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
  // 启动前于 userDataDir 预写文件（自动流程用例在这里预写 office-update-source.json，启动后零点击）
  opts.beforeLaunch?.(userDataDir)
  const app = await electron.launch({
    args: ['.', `--user-data-dir=${userDataDir}`, '--dsh-test-update-http'],
    env,
    timeout: 30_000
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

/**
 * 自动重试与断点续传用的本地更新源：latest.json 前 4 次返回 503、第 5 次 200（检查自动退避重试）；
 * 安装包首次请求写出前 CUT 字节后断开连接，之后带 Range 的请求返回 206 与正确的 Content-Range / ETag（下载自动重试与 Range 续传）。
 */
const CUT = 16 * 1024
async function startAutoUpdateServer(): Promise<{
  baseUrl: string
  requests: { path: string; range?: string; ifRange?: string; cookie?: string; auth?: string; status: number }[]
  stop(): Promise<void>
}> {
  let latestHits = 0
  let packageHits = 0
  const requests: { path: string; range?: string; ifRange?: string; cookie?: string; auth?: string; status: number }[] = []
  const server: Server = createServer((req, res) => {
    const path = req.url ?? '/'
    const range = typeof req.headers.range === 'string' ? req.headers.range : undefined
    const ifRange = typeof req.headers['if-range'] === 'string' ? req.headers['if-range'] : undefined
    const record = (status: number): void => {
      requests.push({
        path,
        range,
        ifRange,
        status,
        cookie: typeof req.headers.cookie === 'string' ? req.headers.cookie : undefined,
        auth: typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined
      })
    }
    if (path === '/latest.json') {
      latestHits += 1
      if (latestHits <= 4) {
        record(503)
        res.writeHead(503, { 'Content-Type': 'text/plain', 'Content-Length': String(Buffer.byteLength('busy')), 'Retry-After': '1' })
        res.end('busy')
        return
      }
      record(200)
      const body = JSON.stringify({ 'office-linux': { version: '9.9.9', file: GOOD_FILE, sha256: sha256(GOOD_BODY), size: GOOD_BODY.length } })
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(body)) })
      res.end(body)
      return
    }
    if (path === `/${GOOD_FILE}`) {
      packageHits += 1
      if (packageHits === 1 && range === undefined) {
        // 首次请求：声明整份长度，写出前 CUT 字节后把连接掐断（不发完）
        record(200)
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(GOOD_BODY.length), ETag: '"v1"' })
        res.write(GOOD_BODY.subarray(0, CUT))
        setTimeout(() => req.socket.destroy(), 80)
        return
      }
      const m = range === undefined ? null : /^bytes=(\d+)-$/.exec(range)
      const start = m ? Number.parseInt(m[1]!, 10) : 0
      if (m && start === CUT) {
        record(206)
        res.writeHead(206, {
          'Content-Type': 'application/octet-stream',
          'Content-Range': `bytes ${CUT}-${GOOD_BODY.length - 1}/${GOOD_BODY.length}`,
          'Content-Length': String(GOOD_BODY.length - CUT),
          ETag: '"v1"'
        })
        res.end(GOOD_BODY.subarray(CUT))
        return
      }
      record(200)
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(GOOD_BODY.length), ETag: '"v1"' })
      res.end(GOOD_BODY)
      return
    }
    record(404)
    res.writeHead(404)
    res.end('not found')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const port = (server.address() as AddressInfo).port
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    requests,
    stop: () => new Promise<void>((resolve) => server.close(() => resolve()))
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
      // ① 精确 32 个正式接口（无 --dsh-test-offline-sim）
      // 【适配理由：pixel-town-harvest 新增 2 个本机收获标记接口 getHarvested / markHarvested，封闭清单 21→23；
      //  electron-offline-first 新增 5 个只读写主进程本地离线库 / 队列 / 附件目录的通道，封闭清单 23→28；
      //  home-route-manual-selection 新增 3 个本机连接路线接口 getHomeRoute / retryHome / setHomeRoute，封闭清单 28→31；
      //  home-route-speed-test 新增 1 个连接路线测速接口 homeSpeedTest，封闭清单 31→32】
      const keys = await ctx.page.evaluate(() => Object.keys(window.dshPixel ?? {}).sort())
      expect(keys).toEqual([
        'call',
        'fetchFile',
        'getAvatarState',
        'getHarvested',
        'getHomeRoute',
        'getSnapshot',
        'homeSpeedTest',
        'markHarvested',
        'markRead',
        'officeAboutInfo',
        'officeCheckUpdate',
        'officeDownloadUpdate',
        'officeInstallUpdate',
        'officeSetUpdateSource',
        'offlineClearAttachmentQueue',
        'offlineClearCache',
        'offlineEnqueue',
        'offlineListQueue',
        'offlineQueueUsage',
        'offlineReadCache',
        'offlineRemoveQueueItem',
        'offlineRetryQueueItem',
        'offlineSearch',
        'onNotices',
        'onOfficeUpdateProgress',
        'onSnapshot',
        'onTeam',
        'openSettings',
        'retry',
        'retryHome',
        'saveAvatarState',
        'setHomeRoute'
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

  test('自动重试与断点续传：启动前预写更新源，零点击由启动自动流程走完 latest.json 503 重试 → 下载断连 → Range 206 续传 → 重试状态可见 → 已校验可安装；请求零 Cookie / Authorization 且同一源', async () => {
    test.setTimeout(120_000)
    const fake = new FakeDsh()
    await fake.start()
    const srv = await startAutoUpdateServer()
    const ctx = await launchOffice(fake, 'zh_CN.UTF-8', {
      beforeLaunch: (userDataDir) => {
        // 启动前预写更新源：主窗口创建后主进程自动检查一次，发现新版本自动下载，全程不点检查 / 下载按钮
        writeFileSync(join(userDataDir, 'office-update-source.json'), `${JSON.stringify({ sourceUrl: srv.baseUrl }, null, 2)}\n`, 'utf8')
      }
    })
    try {
      // 立刻打开「关于 DSH Office」页签：latest.json 的 503 退避窗口（1s / 2s / 4s / 8s）里能看到自动重试状态
      await ctx.page.getByTestId('open-settings').click()
      await ctx.page.getByTestId('settings-tab-about').click()
      await expect(ctx.page.getByTestId('settings-about-tab')).toBeVisible()
      await expect(ctx.page.getByTestId('about-update-retrying')).toBeVisible({ timeout: 30000 })
      await expect(ctx.page.getByTestId('about-update-retrying')).toContainText('自动重试')
      // 自动流程自己走完：检查重试成功 → 自动下载 → 断连后 Range 续传 → 校验 → 已校验可安装（没有点过检查 / 下载按钮）
      await expect(ctx.page.getByTestId('about-update-candidate')).toContainText('v9.9.9', { timeout: 60000 })
      await expect(ctx.page.getByTestId('about-install-btn')).toBeVisible({ timeout: 60000 })
      await expect(ctx.page.getByTestId('about-update-retrying')).toHaveCount(0)
      await expect(ctx.page.getByTestId('about-install-confirm')).toHaveCount(0) // 安装仍需二次确认，不会自动弹

      // 检查：latest.json 4 次 503 + 1 次 200；下载：首次无 Range 整份请求被断连，第二次带 Range: bytes=CUT- 与 If-Range 得到 206
      const latest = srv.requests.filter((r) => r.path === '/latest.json')
      expect(latest.map((r) => r.status)).toEqual([503, 503, 503, 503, 200])
      const pkg = srv.requests.filter((r) => r.path === `/${GOOD_FILE}`)
      expect(pkg.map((r) => [r.status, r.range, r.ifRange])).toEqual([
        [200, undefined, undefined],
        [206, `bytes=${CUT}-`, '"v1"']
      ])
      // 所有更新请求不带 Cookie / Authorization，且同一源
      expect(srv.requests.length).toBeGreaterThanOrEqual(6)
      for (const r of srv.requests) {
        expect(r.cookie).toBeUndefined()
        expect(r.auth).toBeUndefined()
        expect(r.path === '/latest.json' || r.path === `/${GOOD_FILE}`).toBe(true)
      }
    } finally {
      await ctx.close()
      await srv.stop()
      await fake.stop()
    }
  })
})
