// 桌面端绑定家里电脑（desktop-home-access）：真实的 dsh-authgw、dsh-relay、diagserve 跑在 scripts/home-lab.sh 的隔离网络里。
// 路线靠替身把测试地址转到本机端口；断开某条路线就是去掉它的转发。只在具备网络命名空间等工具的 Linux 上运行。
import { createHash } from 'node:crypto'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import type { Server } from 'node:net'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { _electron as electron, expect, test } from '@playwright/test'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import { seedPixelMode } from './pixel-mode'

const usable =
  process.platform === 'linux' &&
  ['go', 'socat', 'script', 'openssl', 'python3', 'curl'].every((c) => spawnSync('sh', ['-c', `command -v ${c}`]).status === 0) &&
  spawnSync('unshare', ['-rn', 'true']).status === 0

test.describe('绑定家里电脑（desktop-home-access）', () => {
  test.skip(!usable, '需要 Linux、非特权网络命名空间与 go、socat 等工具')
  test.describe.configure({ mode: 'serial', timeout: 90_000 })

  const root = mkdtempSync(join(tmpdir(), 'dsh-home-e2e-'))
  const lab = join(root, 'lab')
  let labProcess: ChildProcess
  const gates: { server: Server; open: boolean; sockets: Set<{ destroy(): void }> }[] = []
  const route: Record<'lan' | 'relay', boolean> = { lan: true, relay: true }
  let overrides: string

  const act = (...args: string[]): string => execFileSync('bash', ['scripts/home-lab.sh', 'do', lab, ...args], { encoding: 'utf8' }).trim()
  const gatewayLog = (): { msg: string; code?: string }[] =>
    readFileSync(join(lab, 'gateway.log'), 'utf8')
      .split('\n')
      .filter((l) => l.startsWith('{'))
      .map((l) => JSON.parse(l) as { msg: string; code?: string })
  const reports = (): number => Number(act('reports'))
  const count = (msg: string): number => gatewayLog().filter((l) => l.msg === msg).length

  // home-access:152 偶发取证：点绑定后等「指纹或错误提示」先出现，不再直接 textContent 干等 30 秒。
  async function bindAndReadFingerprint(block: Locator): Promise<string> {
    // 一次取回、不等元素：点击后区块会整块重画，分成 isVisible + textContent 两步时旧提示可能在中间被撤掉，textContent 会干等到 30 秒
    const errorText = async (): Promise<string | null> => (await block.locator('.error').allTextContents())[0]?.trim() ?? null
    let staleError = await errorText()
    let newError = ''
    await block.locator('#home-bind').click()
    const fingerprint = block.locator('#home-fingerprint')
    try {
      await expect
        .poll(
          async () => {
            if (await fingerprint.isVisible()) return 'fingerprint'
            const text = await errorText()
            if (text === null) staleError = null
            else if (text !== staleError) return `error:${(newError = text)}`
            return 'waiting'
          },
          { timeout: 30_000 }
        )
        .not.toBe('waiting')
    } catch (err) {
      const text = await block.innerText({ timeout: 5_000 }).catch((e: unknown) => `(未取到：${String(e)})`)
      let tail = ''
      try {
        tail = gatewayLog()
          .slice(-8)
          .map((l) => JSON.stringify(l))
          .join('\n')
      } catch (e) {
        tail = `(未取到：${String(e)})`
      }
      throw new Error(
        `绑定后没有等到指纹或新的错误提示（上限 30 秒）。原始错误：${err instanceof Error ? err.message : String(err)}\n区块当前文字：${JSON.stringify(text)}\n网关日志末尾：\n${tail || '(空)'}`
      )
    }
    if (newError === '') {
      const shown = (await fingerprint.textContent()) ?? ''
      if (!/^[0-9A-F]{4}( [0-9A-F]{4}){3}$/.test(shown)) throw new Error(`指纹格式不对：${JSON.stringify(shown)}`)
      return shown
    }
    throw new Error(`绑定未拿到指纹，页面显示错误提示：${newError}`)
  }

  // gate 在 App 与隔离环境之间转发，可以随时切断，模拟离家与回家。
  async function gate(kind: 'lan' | 'relay', port: number): Promise<number> {
    const sockets = new Set<{ destroy(): void }>()
    const server = createServer((client) => {
      if (!route[kind]) return client.destroy()
      const home = connect(port, '127.0.0.1')
      for (const s of [client, home]) {
        sockets.add(s)
        s.on('error', () => {})
        s.on('close', () => {
          sockets.delete(s)
          client.destroy()
          home.destroy()
        })
      }
      client.pipe(home).pipe(client)
    })
    gates.push({ server, open: true, sockets })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    return (server.address() as { port: number }).port
  }
  const setRoute = (kind: 'lan' | 'relay', on: boolean): void => {
    route[kind] = on
    if (!on) for (const g of gates) for (const s of g.sockets) s.destroy()
  }

  test.beforeAll(async () => {
    test.setTimeout(180_000)
    labProcess = spawn('bash', ['scripts/home-lab.sh', 'start', lab], { stdio: 'ignore' })
    await expect.poll(() => existsSync(join(lab, 'ready')), { timeout: 150_000 }).toBe(true)
    overrides = join(root, 'overrides.json')
    writeFileSync(
      overrides,
      JSON.stringify({
        roots: [readFileSync(join(lab, 'ca.pem'), 'utf8')],
        dial: {
          '192.168.77.1:13082': await gate('lan', 23082),
          '192.168.77.1:13080': await gate('lan', 23080),
          '192.168.77.1:18791': await gate('lan', 28791),
          '203.0.113.10:13080': await gate('relay', 33080),
          '203.0.113.10:18791': await gate('relay', 38791)
        }
      })
    )
  })

  test.afterAll(async () => {
    for (const g of gates) g.server.close()
    labProcess?.kill('SIGTERM')
    if (labProcess && labProcess.exitCode === null) await new Promise((resolve) => labProcess.once('exit', resolve))
    if (process.env['KEEP_LAB'] === undefined) rmSync(root, { recursive: true, force: true })
  })

  const running: ElectronApplication[] = []
  test.afterEach(async () => {
    for (const app of running.splice(0)) await app.close().catch(() => {})
    setRoute('lan', true)
    setRoute('relay', true)
  })

  async function launch(userData: string, override = overrides): Promise<{ app: ElectronApplication; page: Page; stdout: string[]; stderr: string[] }> {
    const env = Object.fromEntries(Object.entries(process.env).filter(([k, v]) => v !== undefined && k !== 'ELECTRON_RENDERER_URL')) as Record<string, string>
    const app = await electron.launch({
      args: ['.', `--user-data-dir=${userData}`, `--dsh-test-home=${override}`],
      env: { ...env, XDG_CONFIG_HOME: join(userData, 'xdg'), LANG: 'zh_CN.UTF-8', LC_ALL: 'zh_CN.UTF-8' },
      timeout: 30_000
    })
    running.push(app)
    const stdout: string[] = [] // stdout / stderr 分开收集：混放同一数组时，密钥跨块中间夹另一条流的块会被隔断漏查
    const stderr: string[] = []
    const stdoutDecoder = new StringDecoder('utf8') // 按流解码，跨块的多字节 UTF-8 字符不乱码
    const stderrDecoder = new StringDecoder('utf8')
    app.process().stdout?.on('data', (d: Buffer) => stdout.push(stdoutDecoder.write(d)))
    app.process().stderr?.on('data', (d: Buffer) => stderr.push(stderrDecoder.write(d)))
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    return { app, page, stdout, stderr }
  }

  async function settings(app: ElectronApplication): Promise<Page> {
    await app.evaluate(({ Menu }) => {
      for (const top of Menu.getApplicationMenu()?.items ?? []) for (const item of top.submenu?.items ?? []) if (item.label === '设置…') item.click()
    })
    let found: Page | undefined
    await expect.poll(() => (found = app.windows().find((w) => w.url().includes('view=settings'))) !== undefined).toBe(true)
    await found!.waitForLoadState('domcontentloaded')
    return found!
  }

  // remote 在远程页面里取值；远程视图不是窗口，经主进程访问。
  const remote = (app: ElectronApplication, script = 'location.href'): Promise<unknown> =>
    app.evaluate(async ({ webContents }, code) => {
      const view = webContents.getAllWebContents().find((c) => c.getURL().startsWith('https://home.test'))
      return view === undefined ? null : view.executeJavaScript(code)
    }, script)

  async function bind(page: Page, answer: 'approve' | 'decline' = 'approve'): Promise<string> {
    const code = act('onboard')
    expect(code).toMatch(/^dsh1;.*enroll=/)
    const block = page.locator('.home-block:visible')
    await block.getByLabel('绑定码').fill(code)
    const shown = await bindAndReadFingerprint(block)
    // 家里终端显示指纹之前的输入会被网关丢弃，等它显示同一串指纹再作答
    await expect.poll(() => readFileSync(join(lab, 'onboard.log'), 'latin1'), { timeout: 30_000 }).toContain(shown!)
    act(answer)
    return shown!
  }

  const files = (dir: string): string =>
    readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((f) => f.isFile())
      .map((f) => readFileSync(join(f.parentPath, f.name), 'latin1'))
      .join('\n')

  const userData = join(root, 'ud')

  test('首次设置页粘贴一行文字，核对指纹后直接进入远程页面，没有再要地址或 token', async () => {
    const { app, page, stdout, stderr } = await launch(userData)
    await expect(page.locator('#unconfigured')).toBeVisible()
    const code = act('onboard')
    const block = page.locator('#unconfigured .home-block')
    await block.getByLabel('绑定码').fill(code)
    const shown = await bindAndReadFingerprint(block)
    // 家里终端显示同一串指纹，核对后才按 y
    await expect.poll(() => readFileSync(join(lab, 'onboard.log'), 'latin1')).toContain(shown!)
    act('approve')
    await expect.poll(() => remote(app), { timeout: 30_000 }).toBe('https://home.test:13080/')
    expect(await remote(app, 'isSecureContext')).toBe(true)
    expect(count('login')).toBe(1)

    const s = await settings(app)
    const card = s.locator('#settings .home-block')
    await expect(card).toContainText('已绑定：home.test')
    await expect(card.locator('#home-route')).toHaveText('当前路线：局域网')
    await expect(s.locator('#old-settings-note')).toBeVisible()
    await expect(s.locator('#settings-url')).toBeDisabled()
    await expect(s.locator('#diag-endpoint')).toBeDisabled()

    const token = /enroll=([0-9a-f]+)/.exec(code)![1]!
    const cookie = await app.evaluate(async ({ session }) => (await session.fromPartition('persist:dsh').cookies.get({ name: '__Host-dsh_gw_session' }))[0])
    expect(cookie).toMatchObject({ secure: true, httpOnly: true, session: false, sameSite: 'strict', hostOnly: true })
    const home = join(userData, 'home')
    expect(statSync(home).mode & 0o777).toBe(0o700)
    for (const f of readdirSync(home)) expect([f, statSync(join(home, f)).mode & 0o777]).toEqual([f, 0o600])
    for (const secret of [token, 'PRIVATE KEY', cookie!.value]) expect(files(home)).not.toContain(secret)
    for (const secret of [token, cookie!.value]) {
      expect(stdout.join('')).not.toContain(secret)
      expect(stderr.join('')).not.toContain(secret)
    }
  })

  test('重启后直接可用；离家自动换到公网中转，页面请求也经它到达', async () => {
    const logins = count('login')
    const { app, page } = await launch(userData)
    await expect.poll(() => remote(app), { timeout: 30_000 }).toBe('https://home.test:13080/')
    expect(count('login')).toBe(logins)
    setRoute('lan', false)
    await page.evaluate(() => window.dsh.retry())
    await expect.poll(() => page.evaluate(async () => (await window.dsh.getHome()).route), { timeout: 30_000 }).toBe('公网中转')
    await expect.poll(() => remote(app), { timeout: 30_000 }).toBe('https://home.test:13080/')
    expect(await remote(app, `fetch('/').then(r=>r.status)`)).toBe(200)
    expect(gatewayLog().filter((l) => l.msg === 'device_refused')).toEqual([])
  })

  test('会话到期自动登录，不要求粘贴地址', async () => {
    const { app } = await launch(userData)
    await expect.poll(() => remote(app), { timeout: 30_000 }).toBe('https://home.test:13080/')
    const logins = count('login')
    act('expire')
    // 页面自己的下一个请求被拒绝，桌面端据此重新登录
    await remote(app, `fetch('/api/bot',{method:'POST',body:'{}'}).then(r=>r.status)`)
    await expect.poll(() => count('login'), { timeout: 45_000 }).toBe(logins + 1)
    await expect.poll(() => remote(app, `fetch('/api/bot',{method:'POST',headers:{'content-type':'application/json'},body:'{}'}).then(r=>r.status)`)).not.toBe(401)
  })

  test('像素办公室在线时会话到期：直接调用与取文件都自动重新登录并得到结果', async () => {
    seedPixelMode(userData)
    const { page } = await launch(userData)
    await expect(page.getByText('在线', { exact: true }).first()).toBeVisible({ timeout: 30_000 })
    interface Bridge {
      call(endpoint: string, payload: object): Promise<{ ok: boolean; reason?: string }>
      fetchFile(path: string): Promise<{ ok: boolean; code?: string }>
    }
    const bridge = (run: 'call' | 'file'): Promise<{ ok: boolean; reason?: string; code?: string }> =>
      page.evaluate((what) => {
        const b = (window as unknown as { dshPixel: Bridge }).dshPixel
        return what === 'call' ? b.call('update-check', {}) : b.fetchFile('/api/file?path=/home/a.png')
      }, run)
    for (const run of ['call', 'file'] as const) {
      const logins = count('login')
      // 上一次登录用过的动态码不能再用，登录最多要等 30 秒
      act('expire')
      expect(await bridge(run)).toMatchObject({ ok: true })
      expect(count('login')).toBe(logins + 1)
    }
  })

  test('像素办公室在线停着时被吊销：说明原因，不再重连；重新绑定时拒绝不影响说明', async () => {
    seedPixelMode(userData)
    const { app, page } = await launch(userData)
    await expect(page.getByText('在线', { exact: true }).first()).toBeVisible({ timeout: 30_000 })
    await page.waitForTimeout(3000)
    const delivered = reports()
    act('revoke')
    await expect(page.getByText('这台电脑已被吊销').first()).toBeVisible({ timeout: 20_000 })
    const refused = count('device_refused')
    await page.waitForTimeout(8000)
    expect(count('device_refused')).toBe(refused)
    // 上报也被家里拒绝：报告留在队列里，重新绑定后送达
    const queued = (): number => readdirSync(join(userData, 'diagnostics-queue')).length
    expect(queued()).toBeGreaterThan(0)
    expect(reports()).toBe(delivered)
    const s = await settings(app)
    await s.locator('#home-rebind').click()
    await bind(s, 'decline')
    await expect(s.locator('#settings .home-block .error')).toHaveText('家里电脑没有同意这次绑定。')
    // 重新绑定后恢复在线
    await s.locator('#home-rebind').click()
    await bind(s)
    await expect(page.getByText('在线', { exact: true }).first()).toBeVisible({ timeout: 30_000 })
    await expect.poll(reports, { timeout: 20_000 }).toBeGreaterThan(delivered)
    await expect.poll(queued).toBe(0)
  })

  test('系统没有钥匙串时拒绝绑定：说明原因，不联系家里，也不写文件', async () => {
    const plain = join(root, 'system-vault.json')
    writeFileSync(plain, JSON.stringify({ ...(JSON.parse(readFileSync(overrides, 'utf8')) as object), systemVault: true }))
    const fresh = join(root, 'ud-no-keyring')
    const { app, page } = await launch(fresh, plain)
    const backend = await app.evaluate(({ safeStorage }) => safeStorage.getSelectedStorageBackend())
    test.skip(backend !== 'basic_text', `这台机器有钥匙串（${backend}）`)
    const code = act('onboard')
    const block = page.locator('#unconfigured .home-block')
    await block.getByLabel('绑定码').fill(code)
    await block.locator('#home-bind').click()
    await expect(block.locator('.error')).toContainText('系统没有可用的密钥保管服务')
    act('cancel')
    expect(existsSync(join(fresh, 'home'))).toBe(false)
  })

  test('更新与诊断走家里的地址，手工填写的保留但只读', async () => {
    const version = '99.0.0'
    const file = `dsh-office_${version}_linux_amd64.AppImage`
    const body = Buffer.alloc(2_000_000, 7)
    writeFileSync(join(lab, 'updates', file), body)
    const entry = { version, file, sha256: createHash('sha256').update(body).digest('hex'), size: body.length }
    writeFileSync(join(lab, 'updates', 'latest.json'), JSON.stringify({ 'office-linux': entry, 'office-windows': entry, 'office-macos': entry }))
    writeFileSync(join(userData, 'office-update-source.json'), JSON.stringify({ sourceUrl: 'https://old.example.test/updates' }))
    const { app, page } = await launch(userData)
    await expect(page.getByText('在线', { exact: true }).first()).toBeVisible({ timeout: 30_000 })
    const about = () => page.evaluate(() => (window as unknown as { dshPixel: { officeAboutInfo(): Promise<Record<string, unknown>> } }).dshPixel.officeAboutInfo())
    await expect.poll(async () => (await about())['update'], { timeout: 30_000 }).toMatchObject({ phase: 'verified', candidate: { version } })
    expect(await about()).toMatchObject({ homeBound: true, updateSource: 'https://old.example.test/updates', diagEndpoint: 'https://home.test:18791/api/diagnostics/reports' })
    const refused = await page.evaluate(() =>
      (window as unknown as { dshPixel: { officeSetUpdateSource(s: string): Promise<unknown> } }).dshPixel.officeSetUpdateSource('https://new.example.test/')
    )
    expect(refused).toEqual({ ok: false, reason: 'home-bound' })

    const before = reports()
    // 断开全部路线产生一条「连接错误」报告，恢复后送达
    setRoute('lan', false)
    setRoute('relay', false)
    await expect(page.getByText('重连中', { exact: true }).first()).toBeVisible({ timeout: 30_000 })
    setRoute('lan', true)
    setRoute('relay', true)
    await expect(page.getByText('在线', { exact: true }).first()).toBeVisible({ timeout: 45_000 })
    // 实时推送同样可以只经公网中转
    setRoute('lan', false)
    await expect(page.getByText('重连中', { exact: true }).first()).toBeVisible({ timeout: 30_000 })
    await expect(page.getByText('在线', { exact: true }).first()).toBeVisible({ timeout: 45_000 })
    await app.close()
    setRoute('lan', true)
    const again = await launch(userData)
    await expect(again.page.getByText('在线', { exact: true }).first()).toBeVisible({ timeout: 30_000 })
    await expect.poll(reports, { timeout: 20_000 }).toBeGreaterThan(before)
  })

  test('解除绑定：清干净本机内容，回到原来的地址，设置恢复可改', async () => {
    writeFileSync(join(userData, 'config.json'), JSON.stringify({ harnessURL: 'http://127.0.0.1:9/' }))
    const { app, page } = await launch(userData)
    await expect(page.getByText('在线', { exact: true }).first()).toBeVisible({ timeout: 30_000 })
    const s = await settings(app)
    await expect(s.locator('#settings-url')).toHaveValue('http://127.0.0.1:9/')
    await s.locator('#home-unbind').click()
    await expect(s.locator('#home-unbind-no')).toBeVisible()
    await s.locator('#home-unbind-yes').click()
    await expect(s.locator('#settings .home-block')).toContainText('请在家里电脑上吊销这台电脑', { timeout: 30_000 })
    await expect(s.locator('#settings-url')).toBeEnabled()
    await expect(s.locator('#diag-endpoint')).toBeEnabled()
    expect(readdirSync(join(userData, 'home'))).toEqual([])
    const left = await app.evaluate(async ({ session }) => {
      const main = session.fromPartition('persist:dsh')
      return { cookies: (await main.cookies.get({ domain: 'home.test' })).length, proxy: await main.resolveProxy('https://home.test:13080/') }
    })
    expect(left).toEqual({ cookies: 0, proxy: 'DIRECT' })
    await expect(page.getByText('重连中', { exact: true }).first()).toBeVisible({ timeout: 30_000 })
    await app.close()
    const again = await launch(userData)
    await expect(again.page.getByText('重连中', { exact: true }).first()).toBeVisible({ timeout: 30_000 })
    // 全程没有不带设备证书的请求到达网关
    expect(gatewayLog().filter((l) => l.msg === 'device_refused' && l.code !== 'device_revoked')).toEqual([])
  })
})
