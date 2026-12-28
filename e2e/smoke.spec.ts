import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test'

let app: ElectronApplication
let userDataDir: string
let xdgDir: string

test.beforeAll(async () => {
  userDataDir = mkdtempSync(join(tmpdir(), 'dsh-anywhere-e2e-'))
  xdgDir = mkdtempSync(join(tmpdir(), 'dsh-anywhere-xdg-'))
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && key !== 'ELECTRON_RENDERER_URL') {
      env[key] = value
    }
  }
  env['XDG_CONFIG_HOME'] = xdgDir
  app = await electron.launch({ args: ['.', `--user-data-dir=${userDataDir}`], env, timeout: 30_000 })
})

test.afterAll(async () => {
  if (app) {
    await app.close()
  }
  if (userDataDir) {
    rmSync(userDataDir, { recursive: true, force: true })
  }
  if (xdgDir) {
    rmSync(xdgDir, { recursive: true, force: true })
  }
})

test('无旗标启动默认显示经典页 app://local/index.html 且不创建 ui-mode.json，并使用临时 userData', async () => {
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')

  expect(page.url()).toBe('app://local/index.html')
  expect(existsSync(join(userDataDir, 'ui-mode.json'))).toBe(false)
  const actualUserData = await app.evaluate(({ app: electronApp }) => electronApp.getPath('userData'))
  expect(actualUserData).toBe(userDataDir)
})

test('主窗口使用安全的 webPreferences', async () => {
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')

  const prefs = await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    const contents = win.webContents as unknown as { getLastWebPreferences(): Record<string, unknown> }
    const last = contents.getLastWebPreferences()
    return {
      contextIsolation: last.contextIsolation,
      nodeIntegration: last.nodeIntegration,
      sandbox: last.sandbox,
      webSecurity: last.webSecurity,
      allowRunningInsecureContent: last.allowRunningInsecureContent
    }
  })
  expect(prefs).toEqual({
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    webSecurity: true,
    allowRunningInsecureContent: false
  })
})

test('渲染进程中没有 Node 能力', async () => {
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')

  const globals = await page.evaluate(() => ({
    hasRequire: typeof (globalThis as Record<string, unknown>).require !== 'undefined',
    hasProcess: typeof (globalThis as Record<string, unknown>).process !== 'undefined',
    hasBuffer: typeof (globalThis as Record<string, unknown>).Buffer !== 'undefined'
  }))
  expect(globals).toEqual({ hasRequire: false, hasProcess: false, hasBuffer: false })
})

test('本地页面的 CSP 拒绝字符串求值与内联脚本', async () => {
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')

  const cspHeader = await page.evaluate(async () => (await fetch('app://local/pixel.html')).headers.get('content-security-policy') ?? '')
  expect(cspHeader).toContain("script-src 'self'")
  expect(cspHeader).not.toContain('unsafe-eval')
  expect(cspHeader).not.toContain('unsafe-inline')

  const inlineExecuted = await page.evaluate(() => {
    const s = document.createElement('script')
    s.textContent = 'window.__cspInlineRan = true'
    document.head.appendChild(s)
    return Boolean((window as unknown as Record<string, unknown>).__cspInlineRan)
  })
  expect(inlineExecuted).toBe(false)
})

test('app:// 响应头带 CSP，越界路径返回 404，其他来源被 CSP 拦截', async () => {
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')

  const res = await page.evaluate(async () => {
    const ok = await fetch('app://local/pixel.html')
    const missing = await fetch('app://local/../package.json')
    return {
      okStatus: ok.status,
      csp: ok.headers.get('content-security-policy') ?? '',
      missingStatus: missing.status
    }
  })
  expect(res.okStatus).toBe(200)
  expect(res.csp).toContain("default-src 'self'")
  expect(res.missingStatus).toBe(404)
})

test('首启旧配置只读导入：仅导入合法 harnessURL，不复制 Cookies/Partitions、persist:dsh 无 cookie、旧目录哈希不变', async () => {
  const freshUserData = mkdtempSync(join(tmpdir(), 'dsh-legacy-ud-'))
  const freshXdg = mkdtempSync(join(tmpdir(), 'dsh-legacy-xdg-'))
  const legacyDir = join(freshXdg, 'dsh-anywhere')
  const partDir = join(legacyDir, 'Partitions', 'dsh')
  mkdirSync(partDir, { recursive: true })
  const cfgPath = join(legacyDir, 'config.json')
  const cookiePath = join(legacyDir, 'Cookies')
  const partCookiePath = join(partDir, 'Cookies')
  writeFileSync(cfgPath, JSON.stringify({ harnessURL: 'https://legacy-import.example.test/' }), 'utf8')
  writeFileSync(cookiePath, 'legacy-cookie-bytes', 'utf8')
  writeFileSync(partCookiePath, 'legacy-partition-cookie-bytes', 'utf8')
  const hashFiles = () =>
    createHash('sha256')
      .update(readFileSync(cfgPath))
      .update(readFileSync(cookiePath))
      .update(readFileSync(partCookiePath))
      .digest('hex')
  const beforeHash = hashFiles()

  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && key !== 'ELECTRON_RENDERER_URL') env[key] = value
  }
  env['XDG_CONFIG_HOME'] = freshXdg
  const legacyApp = await electron.launch({ args: ['.', `--user-data-dir=${freshUserData}`], env, timeout: 30_000 })
  try {
    const page = await legacyApp.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    // 等待主进程完成首启导入并写入新 config.json
    const newConfigPath = join(freshUserData, 'config.json')
    await expect.poll(() => existsSync(newConfigPath)).toBe(true)
    expect(JSON.parse(readFileSync(newConfigPath, 'utf8'))).toEqual({ harnessURL: 'https://legacy-import.example.test/' })
    // 1) 新 userData 未复制旧 Cookies（Electron 自建空分区库不含旧 cookie 字节）
    expect(existsSync(join(freshUserData, 'Cookies'))).toBe(false)
    const newPartCookie = join(freshUserData, 'Partitions', 'dsh', 'Cookies')
    if (existsSync(newPartCookie)) {
      expect(readFileSync(newPartCookie).includes(Buffer.from('legacy-partition-cookie-bytes'))).toBe(false)
    }
    // 2) persist:dsh 分区无 cookie
    const cookies = await legacyApp.evaluate(async ({ session }) => {
      return (await session.fromPartition('persist:dsh').cookies.get({})).length
    })
    expect(cookies).toBe(0)
    // 3) 旧目录前后哈希完全不变
    expect(hashFiles()).toBe(beforeHash)
  } finally {
    await legacyApp.close()
    rmSync(freshUserData, { recursive: true, force: true })
    rmSync(freshXdg, { recursive: true, force: true })
  }
})
