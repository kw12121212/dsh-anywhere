import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { FakeDsh, VALID_TOKEN } from './fake-dsh'
import { seedPixelMode } from './pixel-mode'

function cleanEnv(xdgDir: string): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && key !== 'ELECTRON_RENDERER_URL') {
      env[key] = value
    }
  }
  env['XDG_CONFIG_HOME'] = xdgDir
  return env
}

// 【mode-switcher:438 取证】主进程 stderr 的末尾片段（每个 ElectronApplication 一份，只留末尾 4000 字符）
const mainStderr = new WeakMap<ElectronApplication, string>()
async function launchApp(userDataDir: string, xdgDir: string, extraArgs: string[] = []): Promise<ElectronApplication> {
  const app = await electron.launch({
    args: ['.', `--user-data-dir=${userDataDir}`, ...extraArgs],
    env: cleanEnv(xdgDir),
    timeout: 30_000
  })
  const decoder = new StringDecoder('utf8') // 按流解码，跨块的多字节 UTF-8 字符不乱码
  app.process().stderr?.on('data', (chunk: Buffer) => {
    mainStderr.set(app, ((mainStderr.get(app) ?? '') + decoder.write(chunk)).slice(-4000))
  })
  return app
}

async function waitForWindowByUrl(app: ElectronApplication, predicate: (url: string) => boolean, timeoutMs = 15_000): Promise<Page> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    for (const win of app.windows()) {
      if (!win.isClosed() && predicate(win.url())) {
        return win
      }
    }
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error(`timed out waiting for window; current=${app.windows().map((w) => w.url()).join(', ')}`)
}

/** 点击会关闭该窗口的按钮：点击动作本身与 window.close() 抢先后 Playwright 会报 Target page closed，窗口确已关即视为点击成功。 */
async function clickClosing(win: Page, selector: string): Promise<void> {
  await win.locator(selector).click().catch((e) => {
    if (!win.isClosed()) throw e
  })
}

// 【mode-switcher:438 取证】用例 5 的 `#load-failed` 15 秒未出现的偶发（只在 fix-flaky-test-timing 第 3 轮出现过一次，根因未定）：
// 失败时附上现场诊断（可见 section、window.dsh.getState()、窗口列表、页面 URL、主进程 stderr 末段），用来区分「主进程卡住」「getState 晚到覆盖推送」等假设。
// 只在失败路径调用，每项 5 秒超时保护、不抛错；不改断言与超时值。
async function loadFailedDiagnostics(page: Page, app: ElectronApplication): Promise<string> {
  const guard = async (label: string, fn: () => Promise<unknown>): Promise<string> => {
    let timer: NodeJS.Timeout | undefined
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('5 秒超时')), 5_000)
    })
    try {
      const value = await Promise.race([fn(), timeout])
      return `${label}: ${typeof value === 'string' ? value : JSON.stringify(value)}`
    } catch (err) {
      return `${label}: (未取到：${err instanceof Error ? err.message : String(err)})`
    } finally {
      if (timer) clearTimeout(timer)
    }
  }
  const lines: string[] = []
  lines.push(await guard('页面 URL', async () => page.url()))
  lines.push(
    await guard('可见 section id', () =>
      page.evaluate(() => {
        const ids = Array.from(document.querySelectorAll('section'))
          .filter((s) => !s.hidden)
          .map((s) => s.id)
        return ids.length > 0 ? ids : ['(无)']
      })
    )
  )
  lines.push(
    await guard('window.dsh.getState()', () =>
      page.evaluate(async () => {
        // preload 的 getState 是 ipcRenderer.invoke 的返回（Promise），必须 await 再序列化，否则只会得到 {}
        const dsh = (window as unknown as { dsh?: { getState?: () => Promise<unknown> } }).dsh
        if (!dsh || typeof dsh.getState !== 'function') return '(无 window.dsh.getState)'
        return JSON.stringify(await dsh.getState())
      })
    )
  )
  lines.push(
    await guard('app.windows() URL', async () =>
      app.windows().map((w) => (w.isClosed() ? '(closed)' : w.url()))
    )
  )
  lines.push(
    await guard('主进程 stderr（末段）', async () => {
      const tail = (mainStderr.get(app) ?? '').trim()
      return tail === '' ? '(空)' : tail.slice(-1500)
    })
  )
  return lines.join('\n')
}

async function expectLoadFailedVisible(page: Page, app: ElectronApplication): Promise<void> {
  try {
    await expect(page.locator('#load-failed')).toBeVisible({ timeout: 15_000 })
  } catch (err) {
    const diag = await loadFailedDiagnostics(page, app)
    const message = `#load-failed 15s 内未出现：${err instanceof Error ? err.message : String(err)}
--- 现场诊断 ---
${diag}`
    // 主进程永久卡死时 finally 的 app.close() 会挂到用例超时，throw 的错误会丢；先把失败原因与现场诊断落到输出。
    console.error(message)
    throw new Error(message)
  }
}

async function clickMenuItem(app: ElectronApplication, menuLabel: string, itemLabel: string): Promise<void> {
  const clicked = await app.evaluate(
    ({ Menu }, { mLabel, iLabel }) => {
      const appMenu = Menu.getApplicationMenu()
      const top = appMenu?.items.find((i) => i.label === mLabel)
      const sub = top?.submenu?.items.find((i) => i.label === iLabel)
      if (!sub) return false
      sub.click()
      return true
    },
    { mLabel: menuLabel, iLabel: itemLabel }
  )
  expect(clicked).toBe(true)
}

async function getRemoteViewInfo(app: ElectronApplication): Promise<{
  count: number
  url: string
  hasPreload: boolean
  heading: string | null
}> {
  return app.evaluate(async ({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().includes('view=settings'))
    if (!win) return { count: 0, url: '', hasPreload: false, heading: null }
    const children = win.contentView.children as unknown as Array<{
      webContents?: {
        getURL(): string
        getLastWebPreferences(): Record<string, unknown>
        executeJavaScript(code: string): Promise<unknown>
      }
    }>
    const remote = children.find((c) => c.webContents !== undefined)
    if (!remote?.webContents) return { count: 0, url: '', hasPreload: false, heading: null }
    const prefs = remote.webContents.getLastWebPreferences()
    let heading: string | null = null
    try {
      heading = (await remote.webContents.executeJavaScript(
        'document.getElementById("harness")?.textContent ?? null'
      )) as string | null
    } catch {
      heading = null
    }
    return {
      count: children.length,
      url: remote.webContents.getURL(),
      hasPreload: typeof prefs['preload'] === 'string' && prefs['preload'].length > 0,
      heading
    }
  })
}

async function waitForRemoteHeading(app: ElectronApplication, expected: string, timeoutMs = 15_000): Promise<void> {
  await expect
    .poll(async () => (await getRemoteViewInfo(app)).heading, { timeout: timeoutMs })
    .toBe(expected)
}

async function openSettingsViaMenu(app: ElectronApplication): Promise<Page> {
  await clickMenuItem(app, '文件', '设置…')
  const settingsPage = await waitForWindowByUrl(app, (u) => u.includes('view=settings'))
  await settingsPage.waitForLoadState('domcontentloaded')
  await expect(settingsPage.locator('#settings')).toBeVisible()
  return settingsPage
}

test.describe('Electron 双模式切换（electron-mode-switcher）', () => {
  test('1. 无 ui-mode.json 默认经典页 app://local/index.html，未创建 ui-mode.json；损坏/非法 ui-mode.json 同样回退经典且不改 config.json', async () => {
    const userDataDir = mkdtempSync(join(tmpdir(), 'dsh-ems-1-'))
    const xdgDir = mkdtempSync(join(tmpdir(), 'dsh-ems-xdg-1-'))
    let app: ElectronApplication | null = null
    try {
      // 无配置文件、无 ui-mode.json：默认经典页显示未配置提示，并可经菜单打开设置窗口
      app = await launchApp(userDataDir, xdgDir)
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      expect(page.url()).toBe('app://local/index.html')
      await expect(page.locator('#unconfigured')).toBeVisible({ timeout: 10_000 })
      expect(existsSync(join(userDataDir, 'ui-mode.json'))).toBe(false)

      // 默认经典下经设置切到像素：ui-mode.json 落盘 pixel、重启保持像素、再切回经典
      const settings = await openSettingsViaMenu(app)
      await expect(settings.locator('#ui-mode-block')).toBeVisible()
      await expect(settings.locator('#ui-mode-classic')).toBeChecked()
      await settings.locator('#ui-mode-pixel').check()
      const pixelPage = await waitForWindowByUrl(app, (u) => u === 'app://local/pixel.html')
      await pixelPage.waitForLoadState('domcontentloaded')
      expect(JSON.parse(readFileSync(join(userDataDir, 'ui-mode.json'), 'utf8'))).toEqual({ mode: 'pixel' })
      await app.close()
      app = null

      app = await launchApp(userDataDir, xdgDir)
      const pixelAfterRestart = await app.firstWindow()
      await pixelAfterRestart.waitForLoadState('domcontentloaded')
      expect(pixelAfterRestart.url()).toBe('app://local/pixel.html')
      await clickMenuItem(app, '视图', '经典版')
      const classicPage = await waitForWindowByUrl(app, (u) => u === 'app://local/index.html')
      await classicPage.waitForLoadState('domcontentloaded')
      expect(JSON.parse(readFileSync(join(userDataDir, 'ui-mode.json'), 'utf8'))).toEqual({ mode: 'classic' })
      await app.close()
      app = null

      // 写入损坏的 ui-mode.json 与合法 config.json，重启必须安全回退经典且不改 config.json
      const configPath = join(userDataDir, 'config.json')
      const configBody = JSON.stringify({ harnessURL: 'https://dsh.example.test/' }, null, 2) + '\n'
      writeFileSync(configPath, configBody)
      writeFileSync(join(userDataDir, 'ui-mode.json'), '{broken-json')

      app = await launchApp(userDataDir, xdgDir)
      const page2 = await app.firstWindow()
      await page2.waitForLoadState('domcontentloaded')
      expect(page2.url()).toBe('app://local/index.html')
      expect(readFileSync(configPath, 'utf8')).toBe(configBody)
      await app.close()
      app = null

      // 非法 mode 字段同样回退经典且不改 config.json
      writeFileSync(join(userDataDir, 'ui-mode.json'), JSON.stringify({ mode: 'unknown' }))
      app = await launchApp(userDataDir, xdgDir)
      const page3 = await app.firstWindow()
      await page3.waitForLoadState('domcontentloaded')
      expect(page3.url()).toBe('app://local/index.html')
      expect(readFileSync(configPath, 'utf8')).toBe(configBody)
    } finally {
      if (app) await app.close()
      rmSync(userDataDir, { recursive: true, force: true })
      rmSync(xdgDir, { recursive: true, force: true })
    }
  })

  test('2. 像素模式登录并离线入队后，经顶栏视图菜单切经典版免重登录、无 preload、持久化 classic', async () => {
    const fake = new FakeDsh()
    await fake.start()
    const userDataDir = mkdtempSync(join(tmpdir(), 'dsh-ems-2-'))
    const xdgDir = mkdtempSync(join(tmpdir(), 'dsh-ems-xdg-2-'))
    let app: ElectronApplication | null = null
    try {
      seedPixelMode(userDataDir)
      app = await launchApp(userDataDir, xdgDir, ['--dsh-test-offline-sim'])
      const pixelPage = await app.firstWindow()
      await pixelPage.waitForLoadState('domcontentloaded')

      // 通过设置窗口保存带 token 的地址，建立 persist:dsh 会话
      const settings = await openSettingsViaMenu(app)
      await settings.locator('#settings-url').fill(`${fake.baseURL}?token=${VALID_TOKEN}`)
      await clickClosing(settings, '#save')
      await expect.poll(() => settings.isClosed()).toBe(true)

      await expect(pixelPage.getByTestId('connection-status')).toHaveAttribute('data-status', 'online', { timeout: 15_000 })

      // 切到离线模拟并入队 1 条离线消息
      const queued = await pixelPage.evaluate(async () => {
        const api = (window as unknown as {
          dshPixel: {
            offlineSetSimulated?: (offline: boolean) => Promise<boolean>
            offlineEnqueue: (item: {
              localId: string
              targetId: string
              mode: 'chat' | 'room'
              text: string
              requestId: string
            }) => Promise<{ ok: boolean; reason?: string }>
            offlineListQueue: () => Promise<unknown[]>
          }
        }).dshPixel
        await api.offlineSetSimulated?.(true)
        await api.offlineEnqueue({
          localId: 'local-ems-1',
          targetId: 'bot-1',
          mode: 'chat',
          text: 'queued-before-switch',
          requestId: 'req-ems-1'
        })
        return (await api.offlineListQueue()).length
      })
      expect(queued).toBe(1)

      // 经顶栏视图菜单切到经典版
      await clickMenuItem(app, '视图', '经典版')
      await waitForRemoteHeading(app, 'harness /')
      const remoteInfo = await getRemoteViewInfo(app)
      expect(remoteInfo.hasPreload).toBe(false)
      expect(remoteInfo.url).toBe(fake.baseURL)

      // 菜单勾选经典版且 ui-mode.json 落盘 classic
      const menuState = await app.evaluate(({ Menu }) => {
        const view = Menu.getApplicationMenu()?.items.find((i) => i.label === '视图')
        return {
          pixel: view?.submenu?.items.find((i) => i.label === '像素办公室')?.checked,
          classic: view?.submenu?.items.find((i) => i.label === '经典版')?.checked
        }
      })
      expect(menuState).toEqual({ pixel: false, classic: true })
      expect(JSON.parse(readFileSync(join(userDataDir, 'ui-mode.json'), 'utf8'))).toEqual({ mode: 'classic' })
    } finally {
      if (app) await app.close()
      await fake.stop()
      rmSync(userDataDir, { recursive: true, force: true })
      rmSync(xdgDir, { recursive: true, force: true })
    }
  })

  test('3. 经典模式同源留视图、异源外开、file: 忽略、重新加载正常，重启保持经典模式免重登录', async () => {
    const fake = new FakeDsh()
    await fake.start()
    const userDataDir = mkdtempSync(join(tmpdir(), 'dsh-ems-3-'))
    const xdgDir = mkdtempSync(join(tmpdir(), 'dsh-ems-xdg-3-'))
    let app: ElectronApplication | null = null
    try {
      writeFileSync(join(userDataDir, 'ui-mode.json'), JSON.stringify({ mode: 'classic' }))
      app = await launchApp(userDataDir, xdgDir)
      const mainPage = await app.firstWindow()
      await mainPage.waitForLoadState('domcontentloaded')
      await expect(mainPage.locator('#unconfigured')).toBeVisible({ timeout: 10_000 })

      // 首次在经典模式填带 token 地址
      await mainPage.locator('#harness-url').fill(`${fake.baseURL}?token=${VALID_TOKEN}`)
      await mainPage.locator('#start').click()
      await waitForRemoteHeading(app, 'harness /')

      // 拦截 shell.openExternal 记录外链打开
      await app.evaluate(({ shell }) => {
        const g = globalThis as unknown as { __extOpened?: string[] }
        g.__extOpened = []
        shell.openExternal = async (url: string) => {
          g.__extOpened?.push(url)
        }
      })

      // 同源 #same 留在视图
      await app.evaluate(async ({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0]
        const remote = (win.contentView.children as unknown as Array<{ webContents?: Electron.WebContents }>)[0]
        await remote?.webContents?.executeJavaScript('document.getElementById("same").click()')
      })
      await waitForRemoteHeading(app, 'harness /sessions/1')

      // 同源 target=_blank #blank 留在当前视图
      await app.evaluate(async ({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0]
        const remote = (win.contentView.children as unknown as Array<{ webContents?: Electron.WebContents }>)[0]
        await remote?.webContents?.executeJavaScript('document.getElementById("blank").click()')
      })
      await waitForRemoteHeading(app, 'harness /sessions/3')

      // 异源 #ext 与 #port 外开不换页；#file 忽略
      await app.evaluate(async ({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0]
        const remote = (win.contentView.children as unknown as Array<{ webContents?: Electron.WebContents }>)[0]
        await remote?.webContents?.executeJavaScript('document.getElementById("ext").click()')
        await remote?.webContents?.executeJavaScript('document.getElementById("port").click()')
        await remote?.webContents?.executeJavaScript('document.getElementById("file").click()')
      })
      const activeApp = app
      await expect
        .poll(async () => {
          const opened = await activeApp.evaluate(
            () => (globalThis as unknown as { __extOpened?: string[] }).__extOpened ?? []
          )
          return (
            opened.includes('https://example.org/docs') &&
            opened.some((u) => /^http:\/\/127\.0\.0\.1:[12]\/$/.test(u))
          )
        })
        .toBe(true)
      const openedAfterClicks = await activeApp.evaluate(
        () => (globalThis as unknown as { __extOpened?: string[] }).__extOpened ?? []
      )
      expect(openedAfterClicks.some((u) => u.startsWith('file:'))).toBe(false)
      expect((await getRemoteViewInfo(app)).heading).toBe('harness /sessions/3')

      // 视图 -> 重新加载回到已保存根路径
      await clickMenuItem(app, '视图', '重新加载')
      await waitForRemoteHeading(app, 'harness /')

      // 重启后仍保持经典模式且免重登录
      await app.close()
      app = null
      app = await launchApp(userDataDir, xdgDir)
      await waitForRemoteHeading(app, 'harness /')
      expect((await getRemoteViewInfo(app)).hasPreload).toBe(false)
    } finally {
      if (app) await app.close()
      await fake.stop()
      rmSync(userDataDir, { recursive: true, force: true })
      rmSync(xdgDir, { recursive: true, force: true })
    }
  })

  test('4. 经设置窗口 #ui-mode-block 切回像素办公室：23 键不变、无 dsh、免重登录且保留配置与离线队列', async () => {
    const fake = new FakeDsh()
    await fake.start()
    const userDataDir = mkdtempSync(join(tmpdir(), 'dsh-ems-4-'))
    const xdgDir = mkdtempSync(join(tmpdir(), 'dsh-ems-xdg-4-'))
    let app: ElectronApplication | null = null
    try {
      seedPixelMode(userDataDir)
      app = await launchApp(userDataDir, xdgDir, ['--dsh-test-offline-sim'])
      const pixelPage = await app.firstWindow()
      await pixelPage.waitForLoadState('domcontentloaded')

      const settings1 = await openSettingsViaMenu(app)
      await settings1.locator('#settings-url').fill(`${fake.baseURL}?token=${VALID_TOKEN}`)
      await clickClosing(settings1, '#save')
      await expect.poll(() => settings1.isClosed()).toBe(true)
      await expect(pixelPage.getByTestId('connection-status')).toHaveAttribute('data-status', 'online', { timeout: 15_000 })

      // 离线入队 1 条消息
      await pixelPage.evaluate(async () => {
        const api = (window as unknown as {
          dshPixel: {
            offlineSetSimulated?: (offline: boolean) => Promise<boolean>
            offlineEnqueue: (item: {
              localId: string
              targetId: string
              mode: 'chat' | 'room'
              text: string
              requestId: string
            }) => Promise<{ ok: boolean; reason?: string }>
          }
        }).dshPixel
        await api.offlineSetSimulated?.(true)
        await api.offlineEnqueue({
          localId: 'local-ems-4',
          targetId: 'bot-1',
          mode: 'chat',
          text: 'persist-across-roundtrip',
          requestId: 'req-ems-4'
        })
      })

      // 切到经典版
      await clickMenuItem(app, '视图', '经典版')
      await waitForRemoteHeading(app, 'harness /')

      // 打开设置窗口，经 #ui-mode-block 切回像素办公室
      const settings2 = await openSettingsViaMenu(app)
      await expect(settings2.locator('#ui-mode-block')).toBeVisible()
      await expect(settings2.locator('#ui-mode-classic')).toBeChecked()
      await settings2.locator('#ui-mode-pixel').check()

      const pixelPage2 = await waitForWindowByUrl(app, (u) => u === 'app://local/pixel.html')
      await pixelPage2.waitForLoadState('domcontentloaded')
      await expect(pixelPage2.getByTestId('connection-status')).toHaveAttribute('data-status', 'online', { timeout: 15_000 })

      // 校验 pixel preload 正式暴露面精确 32 键（不含 --dsh-test-offline-sim 测试键）且无 window.dsh
      // 【适配理由：pixel-town-harvest 新增本机收获标记接口 getHarvested / markHarvested，像素页暴露面 21 → 23；
      //  electron-offline-first 新增 5 个只读写主进程本地离线库 / 队列 / 附件目录的通道，23 → 28；
      //  home-route-manual-selection 新增 3 个本机连接路线接口，28 → 31；
      //  home-route-speed-test 新增 1 个连接路线测速接口，31 → 32；断言仍要求键数精确】
      const surface = await pixelPage2.evaluate(() => ({
        hasDsh: 'dsh' in window,
        pixelKeys: Object.keys((window as unknown as { dshPixel?: Record<string, unknown> }).dshPixel ?? {}).filter(
          (k) => k !== 'offlineSetSimulated'
        ).length
      }))
      expect(surface).toEqual({ hasDsh: false, pixelKeys: 32 })

      // config.json 未被污染且仅含 harnessURL
      expect(JSON.parse(readFileSync(join(userDataDir, 'config.json'), 'utf8'))).toEqual({ harnessURL: fake.baseURL })
      // 像素→经典→像素双向切换期间零重复 token 登录请求
      expect(fake.requests.filter((r) => r.path.includes('token=*'))).toHaveLength(1)
      // 离线队列在恢复在线后被自动补发（或留在队列里），验证服务端收到了该条 send 请求
      await expect
        .poll(() => fake.apiRequests.some((r) => r.endpoint === 'send' && r.payload?.['requestId'] === 'req-ems-4'), {
          timeout: 10_000
        })
        .toBe(true)
    } finally {
      if (app) await app.close()
      await fake.stop()
      rmSync(userDataDir, { recursive: true, force: true })
      rmSync(xdgDir, { recursive: true, force: true })
    }
  })

  test('5. 经典模式不可达错误页(reasons.ts)+重试+修改地址，及 401 重认证经设置保存新 token 恢复', async () => {
    const fake = new FakeDsh()
    await fake.start()
    const port = Number(new URL(fake.baseURL).port)
    await fake.stop()

    const userDataDir = mkdtempSync(join(tmpdir(), 'dsh-ems-5-'))
    const xdgDir = mkdtempSync(join(tmpdir(), 'dsh-ems-xdg-5-'))
    let app: ElectronApplication | null = null
    try {
      const deadUrl = `http://127.0.0.1:${port}/`
      writeFileSync(join(userDataDir, 'config.json'), JSON.stringify({ harnessURL: deadUrl }))
      writeFileSync(join(userDataDir, 'ui-mode.json'), JSON.stringify({ mode: 'classic' }))

      app = await launchApp(userDataDir, xdgDir)
      const mainPage = await app.firstWindow()
      await mainPage.waitForLoadState('domcontentloaded')

      // 不可达错误页显示干净地址与 reasons.ts 的「连接被拒绝」文案
      // （经 expectLoadFailedVisible：mode-switcher:438 的 15 秒未出现偶发取证，失败时附现场诊断）
      await expectLoadFailedVisible(mainPage, app)
      await expect(mainPage.locator('#failed-url')).toHaveText(deadUrl)
      await expect(mainPage.locator('#failed-reason')).toContainText('连接被拒绝')

      // 修改地址按钮打开设置窗口
      await mainPage.locator('#change-url').click()
      const settings1 = await waitForWindowByUrl(app, (u) => u.includes('view=settings'))
      await settings1.waitForLoadState('domcontentloaded')
      await clickClosing(settings1, '#cancel')
      await expect.poll(() => settings1.isClosed()).toBe(true)

      // 重启 fake 在原端口上，点击重试恢复（此时无 cookie → 401 重认证页）
      await fake.start(port)
      await mainPage.locator('#retry').click()
      await expect(mainPage.locator('#reauth')).toBeVisible({ timeout: 15_000 })

      // 重认证页点击「打开设置」，保存带新 token 的地址，无需重启直接恢复远程页
      await mainPage.locator('#open-settings').click()
      const settings2 = await waitForWindowByUrl(app, (u) => u.includes('view=settings'))
      await settings2.waitForLoadState('domcontentloaded')
      await settings2.locator('#settings-url').fill(`${fake.baseURL}?token=${VALID_TOKEN}`)
      await clickClosing(settings2, '#save')
      await expect.poll(() => settings2.isClosed()).toBe(true)
      await waitForRemoteHeading(app, 'harness /')
    } finally {
      if (app) await app.close()
      await fake.stop()
      rmSync(userDataDir, { recursive: true, force: true })
      rmSync(xdgDir, { recursive: true, force: true })
    }
  })
})
