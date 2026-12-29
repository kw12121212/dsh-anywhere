// electron-offline-first 的端到端验收：冷启动先显缓存再原地合并、离线附件入队与联网补发、最小化 / 唤醒期间主进程保持同步、
// 经典外壳联网恢复只对错误页与连接中生效。
// 离线态有两种夹具：offlineSetSimulated（带 --dsh-test-offline-sim 时暴露的离线模拟，不发任何请求）与
// fake.setPaused / fake.apiStatus（网络不通 / API 一律失败，连接会真实断开）。
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { FakeDsh, VALID_TOKEN } from './fake-dsh'
import { seedPixelMode } from './pixel-mode'

const OFFLINE_SIM_ARG = '--dsh-test-offline-sim'
const PIXEL_URL = 'app://local/pixel.html'
const CLASSIC_URL = 'app://local/index.html'
const NOW = Date.now()

interface QueuedItem {
  text: string
  requestId: string
}
type PixelBridge = {
  dshPixel: {
    retry(): Promise<void>
    offlineSetSimulated(offline: boolean): Promise<boolean>
    offlineListQueue(): Promise<QueuedItem[]>
  }
}

const TEAM: Record<string, unknown> = {
  bots: [{ id: 'bot-1', name: 'Coder', color: 'blue', sessionId: 'sess-bot-1', parts: ['sess-bot-1'] }],
  rooms: [{ id: 'room-1', name: 'Offline Room', sectionId: 'sec-1', members: ['bot-1'], admin: 'bot-1', mode: 'admin' }],
  sections: [{ id: 'sec-1', name: 'Floor 1', collapsed: false }],
  agents: [],
  imageLimits: { maxBytes: 1024 * 1024, maxFileBytes: 1024 * 1024, maxImagesPerMessage: 4, maxMessageImageBytes: 4 * 1024 * 1024 }
}
const LATE_ROOM = { id: 'room-late', name: 'Late Room', sectionId: 'sec-1', members: ['bot-1'], admin: 'bot-1', mode: 'admin' }
// 房间格的位置来自场景布局，新房间不会出现在总览里；页面是否收到新团队用「已有房间改名」验证。
const RENAMED_TEAM = (): Record<string, unknown> => ({
  ...TEAM,
  rooms: [
    { ...(TEAM['rooms'] as Record<string, unknown>[])[0], name: 'Renamed Room' },
    LATE_ROOM
  ]
})

const roomPage = (texts: string[]): Record<string, unknown> => ({
  roomId: 'room-1',
  items: texts.map((text, i) => ({ id: `m-${i}`, kind: 'bot', botId: 'bot-1', text, time: NOW + i })),
  cursor: null
})
// 服务端回显用户发出的消息（kind=user，对账只认用户行）
const echoPage = (botText: string, userText: string, userTime: number): Record<string, unknown> => ({
  roomId: 'room-1',
  items: [
    { id: 'm-0', kind: 'bot', botId: 'bot-1', text: botText, time: NOW },
    { id: 'echo-1', kind: 'user', text: userText, time: userTime }
  ],
  cursor: null
})

function buildEnv(xdgDir: string): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && key !== 'ELECTRON_RENDERER_URL') env[key] = value
  }
  env['XDG_CONFIG_HOME'] = xdgDir
  // 界面语言跟系统区域设置：固定为简体中文，断言中文文案
  env['LANG'] = 'zh_CN.UTF-8'
  env['LC_ALL'] = 'zh_CN.UTF-8'
  return env
}

async function waitForWindow(app: ElectronApplication, match: (url: string) => boolean, timeoutMs = 15_000): Promise<Page> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    for (const win of app.windows()) {
      if (!win.isClosed() && match(win.url())) return win
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error(`timed out waiting for window; current=${app.windows().map((w) => w.url()).join(', ')}`)
}

const launchPixel = (userDataDir: string, env: Record<string, string>): Promise<ElectronApplication> =>
  electron.launch({ args: ['.', OFFLINE_SIM_ARG, `--user-data-dir=${userDataDir}`], env, timeout: 30_000 })

// 像素页首屏有一个进入按钮（启用声音 / 进入办公室），夹具与既有 spec 一致先点掉。
async function enterPixel(page: Page): Promise<void> {
  await page.waitForLoadState('domcontentloaded')
  await page.locator('button').first().click()
}

async function connectOnline(app: ElectronApplication, fake: FakeDsh): Promise<Page> {
  const page = await waitForWindow(app, (url) => url === PIXEL_URL)
  await enterPixel(page)
  const settings = await waitForWindow(app, (url) => url.includes('view=settings'))
  await settings.locator('#settings-url').fill(`${fake.baseURL}?token=${VALID_TOKEN}`)
  await settings.locator('#save').click()
  await expect(page.getByTestId('connection-status')).toHaveAttribute('data-status', 'online', { timeout: 15_000 })
  return page
}

async function openRoom(page: Page): Promise<void> {
  await page.getByTestId('room-cell').first().click()
  await expect(page.getByTestId('pixel-chat')).toBeVisible()
}

const setOfflineSim = (page: Page, offline: boolean): Promise<boolean> =>
  page.evaluate((value) => (window as unknown as PixelBridge).dshPixel.offlineSetSimulated(value), offline)
const queueItems = (page: Page): Promise<QueuedItem[]> =>
  page.evaluate(() => (window as unknown as PixelBridge).dshPixel.offlineListQueue())
const queueTexts = async (page: Page): Promise<string[]> => (await queueItems(page)).map((item) => item.text)
const retryConnection = (page: Page): Promise<void> => page.evaluate(() => (window as unknown as PixelBridge).dshPixel.retry())

const emitResume = (app: ElectronApplication): Promise<void> =>
  app.evaluate(({ powerMonitor }) => {
    powerMonitor.emit('resume')
  })

// 最小化主窗口（不含设置窗口）。xvfb 下没有窗口管理器，isMinimized() 不保证立即可查，这里只保证调用发生。
const minimizeMainWindow = (app: ElectronApplication): Promise<number> =>
  app.evaluate(({ BrowserWindow }) => {
    let count = 0
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.webContents.getURL().includes('view=settings')) continue
      win.minimize()
      count += 1
    }
    return count
  })
const restoreMainWindow = (app: ElectronApplication): Promise<void> =>
  app.evaluate(({ BrowserWindow }) => {
    for (const win of BrowserWindow.getAllWindows()) win.restore()
  })

async function clickMenuItem(app: ElectronApplication, menuLabel: string, itemLabel: string): Promise<void> {
  const clicked = await app.evaluate(
    ({ Menu }, { mLabel, iLabel }) => {
      const top = Menu.getApplicationMenu()?.items.find((item) => item.label === mLabel)
      const sub = top?.submenu?.items.find((item) => item.label === iLabel)
      if (!sub) return false
      sub.click()
      return true
    },
    { mLabel: menuLabel, iLabel: itemLabel }
  )
  expect(clicked).toBe(true)
}

// 经典外壳的远程视图（主窗口 contentView 的子视图）：数量、是否带 preload、harness 标题。
async function remoteViewInfo(app: ElectronApplication): Promise<{ count: number; hasPreload: boolean; heading: string | null }> {
  return app.evaluate(async ({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().includes('view=settings'))
    if (!win) return { count: 0, hasPreload: false, heading: null }
    const children = win.contentView.children as unknown as Array<{
      webContents?: {
        getLastWebPreferences(): Record<string, unknown>
        executeJavaScript(code: string): Promise<unknown>
      }
    }>
    const remote = children.find((child) => child.webContents !== undefined)
    if (!remote?.webContents) return { count: 0, hasPreload: false, heading: null }
    const prefs = remote.webContents.getLastWebPreferences()
    let heading: string | null = null
    try {
      heading = (await remote.webContents.executeJavaScript('document.getElementById("harness")?.textContent ?? null')) as string | null
    } catch {
      heading = null
    }
    return {
      count: children.length,
      hasPreload: typeof prefs['preload'] === 'string' && prefs['preload'].length > 0,
      heading
    }
  })
}

const writesToRemote = (fake: FakeDsh): string[] =>
  fake.apiRequests.filter((r) => r.endpoint === 'stage-image' || r.endpoint === 'stage-file' || r.endpoint === 'send').map((r) => r.endpoint ?? '')

test('离线优先先显缓存并原地合并', async () => {
  test.setTimeout(150_000)
  const fake = new FakeDsh()
  await fake.start()
  fake.setTeam(TEAM as unknown as Parameters<FakeDsh['setTeam']>[0])
  fake.setChatResponse(roomPage(['cached alpha']))
  const userDataDir = mkdtempSync(join(tmpdir(), 'dsh-eof-cache-'))
  seedPixelMode(userDataDir)
  const env = buildEnv(userDataDir)
  let app: ElectronApplication | null = null
  try {
    // 首次运行：连上并打开聊天，缓存团队与缓存聊天落盘
    app = await launchPixel(userDataDir, env)
    let page = await connectOnline(app, fake)
    await openRoom(page)
    await expect(page.locator('[data-testid="chat-msg-row"]').filter({ hasText: 'cached alpha' })).toHaveCount(1)
    await app.close()
    app = null

    // 重启时网络未就绪（API 一律 503）：先看到缓存团队与缓存聊天内容
    fake.apiStatus(503)
    fake.setChatResponse(roomPage(['cached alpha', 'fresh beta']))
    app = await launchPixel(userDataDir, env)
    page = await waitForWindow(app, (url) => url === PIXEL_URL)
    await enterPixel(page)
    await expect(page.locator('[data-testid="room-cell"][aria-label*="Offline Room"]')).toBeVisible()
    await openRoom(page)
    await expect(page.locator('[data-testid="chat-msg-row"]').filter({ hasText: 'cached alpha' })).toHaveCount(1)
    await expect(page.locator('[data-testid="chat-msg-row"]').filter({ hasText: 'fresh beta' })).toHaveCount(0)
    // 此时连接尚未在线：看到的是本地缓存
    await expect(page.getByTestId('connection-status')).not.toHaveAttribute('data-status', 'online')

    // 网络恢复并重连：新消息合并进来，已显示的旧行原样保留（不断言整页清空）
    fake.apiStatus(null)
    await retryConnection(page)
    await expect(page.getByTestId('connection-status')).toHaveAttribute('data-status', 'online', { timeout: 20_000 })
    await expect(page.locator('[data-testid="chat-msg-row"]').filter({ hasText: 'fresh beta' })).toHaveCount(1, { timeout: 15_000 })
    await expect(page.locator('[data-testid="chat-msg-row"]').filter({ hasText: 'cached alpha' })).toHaveCount(1)
    await expect(page.locator('[data-testid="chat-msg-row"]')).toHaveText([/cached alpha/, /fresh beta/])
  } finally {
    if (app !== null) await app.close().catch(() => {})
    await fake.stop()
    rmSync(userDataDir, { recursive: true, force: true })
  }
})

test('离线附件入队与联网补发', async () => {
  test.setTimeout(150_000)
  const fake = new FakeDsh()
  await fake.start()
  fake.setTeam(TEAM as unknown as Parameters<FakeDsh['setTeam']>[0])
  fake.setChatResponse(roomPage(['cached alpha']))
  const userDataDir = mkdtempSync(join(tmpdir(), 'dsh-eof-attach-'))
  seedPixelMode(userDataDir)
  let app: ElectronApplication | null = null
  try {
    app = await launchPixel(userDataDir, buildEnv(userDataDir))
    const page = await connectOnline(app, fake)
    await openRoom(page)

    // 离线模拟：选附件不上传、进待发送栏；发送只入本地队列
    expect(await setOfflineSim(page, true)).toBe(true)
    await expect(page.getByTestId('shell-offline-badge')).toBeVisible()
    const upload = join(userDataDir, 'offline-note.txt')
    writeFileSync(upload, 'offline attachment body')
    await page.getByTestId('chat-file-input').setInputFiles(upload)
    await expect(page.getByTestId('chat-pending-attachments')).toContainText('offline-note.txt')
    await page.getByTestId('chat-input').fill('offline with attachment')
    await page.getByTestId('chat-send-btn').click()
    const row = page.locator('[data-testid="chat-outbox-row"]').filter({ hasText: 'offline with attachment' })
    await expect(row).toContainText('离线排队中')
    await expect(page.getByTestId('chat-outbox-attachments')).toHaveText('offline-note.txt')
    await expect.poll(async () => queueTexts(page)).toEqual(['offline with attachment'])
    const queued = await queueItems(page)
    expect(queued).toHaveLength(1)
    const requestId = queued[0]!.requestId
    // 离线期间没有任何 stage / send 打到远端
    expect(writesToRemote(fake)).toEqual([])

    // 恢复在线：先 stage-file 取附件 id 再 send，requestId 与入队时一致；服务端回显后本地排队行消失
    fake.setChatResponse(echoPage('cached alpha', 'offline with attachment', NOW + 60_000))
    expect(await setOfflineSim(page, false)).toBe(true)
    await expect(page.getByTestId('shell-offline-badge')).toHaveCount(0)
    await expect.poll(() => writesToRemote(fake), { timeout: 15_000 }).toEqual(['stage-file', 'send'])
    // 服务端回显：推进一次 state（feed 推送驱动页面刷新）
    fake.setTeam({ ...TEAM } as unknown as Parameters<FakeDsh['setTeam']>[0])
    const stageFile = fake.apiRequests.find((r) => r.endpoint === 'stage-file')
    const send = fake.apiRequests.find((r) => r.endpoint === 'send')
    expect(stageFile?.payload?.['name']).toBe('offline-note.txt')
    expect(send?.payload).toMatchObject({ sessionId: 'room-1', text: 'offline with attachment', requestId, files: ['file-staged-1'] })
    await expect.poll(async () => queueTexts(page)).toEqual([])
    await expect(row).toHaveCount(0, { timeout: 10_000 })
  } finally {
    if (app !== null) await app.close().catch(() => {})
    await fake.stop()
    rmSync(userDataDir, { recursive: true, force: true })
  }
})

test('最小化与联网恢复保持同步', async () => {
  test.setTimeout(180_000)
  const fake = new FakeDsh()
  await fake.start()
  fake.setTeam(TEAM as unknown as Parameters<FakeDsh['setTeam']>[0])
  fake.setChatResponse(roomPage(['cached alpha']))
  const userDataDir = mkdtempSync(join(tmpdir(), 'dsh-eof-minimize-'))
  seedPixelMode(userDataDir)
  let app: ElectronApplication | null = null
  try {
    app = await launchPixel(userDataDir, buildEnv(userDataDir))
    const page = await connectOnline(app, fake)
    await openRoom(page)
    const sendTexts = () => fake.apiRequests.filter((r) => r.endpoint === 'send').map((r) => String(r.payload?.['text']))

    // 离线入队一条；离线期间服务端多了新房间
    expect(await setOfflineSim(page, true)).toBe(true)
    await page.getByTestId('chat-input').fill('queued while minimized')
    await page.getByTestId('chat-send-btn').click()
    await expect(page.locator('[data-testid="chat-outbox-row"]').filter({ hasText: 'queued while minimized' })).toContainText('离线排队中')
    fake.setTeam(RENAMED_TEAM() as unknown as Parameters<FakeDsh['setTeam']>[0])
    fake.setChatResponse(roomPage(['reply after resume']))

    // 最小化主窗口期间离线→在线：队列补发、state 刷新、新会话预取都在主进程发生，页面也收到新团队
    expect(await minimizeMainWindow(app)).toBeGreaterThan(0)
    expect(await setOfflineSim(page, false)).toBe(true)
    await expect.poll(sendTexts, { timeout: 15_000 }).toContain('queued while minimized')
    await expect
      .poll(() => fake.apiRequests.some((r) => r.endpoint === 'room-chat' && r.payload?.['roomId'] === 'room-late'), { timeout: 15_000 })
      .toBe(true)
    // 页面（仍在房间内、且窗口已最小化）收到新团队：面包屑里的当前房间名随之更新
    await expect(page.locator('nav[aria-label="面包屑"]')).toContainText('Renamed Room', { timeout: 15_000 })
    await expect.poll(async () => queueTexts(page)).toEqual([])

    // 网络不通（连接真实断开）→ 入队；网络恢复后连接仍在退避，电源唤醒立即重连并补发
    fake.setPaused(true)
    await expect(page.getByTestId('connection-status')).not.toHaveAttribute('data-status', 'online', { timeout: 30_000 })
    await page.getByTestId('chat-input').fill('queued before resume')
    await page.getByTestId('chat-send-btn').click()
    await expect.poll(async () => queueTexts(page)).toEqual(['queued before resume'])
    fake.setPaused(false)
    await emitResume(app)
    await expect.poll(sendTexts, { timeout: 20_000 }).toEqual(['queued while minimized', 'queued before resume'])
    await expect(page.getByTestId('connection-status')).toHaveAttribute('data-status', 'online', { timeout: 20_000 })
    await restoreMainWindow(app)
  } finally {
    fake.setPaused(false)
    if (app !== null) await app.close().catch(() => {})
    await fake.stop()
    rmSync(userDataDir, { recursive: true, force: true })
  }
})

test('经典外壳联网恢复仅错误与连接中', async () => {
  test.setTimeout(180_000)
  const fake = new FakeDsh()
  await fake.start()
  const userDataDir = mkdtempSync(join(tmpdir(), 'dsh-eof-classic-'))
  writeFileSync(join(userDataDir, 'ui-mode.json'), JSON.stringify({ mode: 'classic' }))
  const app = await electron.launch({ args: ['.', `--user-data-dir=${userDataDir}`], env: buildEnv(userDataDir), timeout: 30_000 })
  try {
    const main = await waitForWindow(app, (url) => url === CLASSIC_URL)
    await main.waitForLoadState('domcontentloaded')
    // first-run（未配置地址）：联网恢复 / 唤醒不自动重探——仍停在未配置页，没有远程视图，也不发请求
    await expect(main.locator('#unconfigured')).toBeVisible()
    const requestsBefore = fake.apiRequests.length + fake.requests.length
    await emitResume(app)
    await new Promise((resolve) => setTimeout(resolve, 1500))
    await expect(main.locator('#unconfigured')).toBeVisible()
    expect((await remoteViewInfo(app)).count).toBe(0)
    expect(fake.apiRequests.length + fake.requests.length).toBe(requestsBefore)

    // 首次填带 token 地址：远程页加载、免 preload
    await main.locator('#harness-url').fill(`${fake.baseURL}?token=${VALID_TOKEN}`)
    await main.locator('#start').click()
    await expect.poll(async () => (await remoteViewInfo(app)).heading, { timeout: 15_000 }).toBe('harness /')
    const online = await remoteViewInfo(app)
    expect(online.count).toBe(1)
    expect(online.hasPreload).toBe(false)

    // 网络不通 + 重新加载：远程页加载失败 → 本地错误页；远程视图移除
    fake.setPaused(true)
    await clickMenuItem(app, '视图', '重新加载')
    await expect(main.locator('#load-failed')).toBeVisible({ timeout: 20_000 })
    expect((await remoteViewInfo(app)).count).toBe(0)

    // 网络恢复后由电源唤醒触发自动重探：不等用户点重试就重新加载远程页；仍无 preload
    fake.setPaused(false)
    await emitResume(app)
    await expect.poll(async () => (await remoteViewInfo(app)).heading, { timeout: 20_000 }).toBe('harness /')
    await expect(main.locator('#load-failed')).toBeHidden()
    const recovered = await remoteViewInfo(app)
    expect(recovered.count).toBe(1)
    expect(recovered.hasPreload).toBe(false)

    // 会话过期（dsh web 重启）：进入重新认证页；联网恢复 / 唤醒不自动重探，仍停在该页
    fake.expireSessions()
    await clickMenuItem(app, '视图', '重新加载')
    await expect(main.locator('#reauth')).toBeVisible({ timeout: 20_000 })
    const pageRequestsBefore = fake.requests.length
    await emitResume(app)
    await new Promise((resolve) => setTimeout(resolve, 1500))
    await expect(main.locator('#reauth')).toBeVisible()
    expect((await remoteViewInfo(app)).count).toBe(0)
    expect(fake.requests.length).toBe(pageRequestsBefore)
  } finally {
    fake.setPaused(false)
    await app.close().catch(() => {})
    await fake.stop()
    rmSync(userDataDir, { recursive: true, force: true })
  }
})

test('进入对话先本地后同步：缓存首屏、失败重试、切会话竞态与恢复在线自动同步（chat-entry-cache-first）', async () => {
  test.setTimeout(200_000)
  const fake = new FakeDsh()
  await fake.start()
  const roomPageFor = (roomId: string, texts: string[]): Record<string, unknown> => ({
    roomId,
    items: texts.map((text, i) => ({ id: `${roomId}-m-${i}`, kind: 'bot', botId: 'bot-1', text, time: NOW + i })),
    cursor: null
  })
  const twoRooms: Record<string, unknown> = {
    ...TEAM,
    rooms: [
      (TEAM['rooms'] as Record<string, unknown>[])[0],
      { id: 'room-2', name: 'Second Room', sectionId: 'sec-1', members: ['bot-1'], admin: 'bot-1', mode: 'admin' }
    ]
  }
  fake.setTeam(twoRooms as unknown as Parameters<FakeDsh['setTeam']>[0])
  fake.setRoomResponse('room-1', roomPageFor('room-1', ['cached alpha']))
  fake.setRoomResponse('room-2', roomPageFor('room-2', ['second cached']))
  const userDataDir = mkdtempSync(join(tmpdir(), 'dsh-eof-entry-'))
  seedPixelMode(userDataDir)
  const env = buildEnv(userDataDir)
  let app: ElectronApplication | null = null
  try {
    // 首次运行：连上并打开两个房间，离线缓存（页面与团队）落盘
    app = await launchPixel(userDataDir, env)
    let page = await connectOnline(app, fake)
    await page.getByTestId('room-cell').filter({ hasText: 'Offline Room' }).click()
    await expect(page.locator('[data-testid="chat-msg-row"]').filter({ hasText: 'cached alpha' })).toHaveCount(1)
    await page.getByTestId('crumb-overview').click()
    await page.getByTestId('room-cell').filter({ hasText: 'Second Room' }).click()
    await expect(page.locator('[data-testid="chat-msg-row"]').filter({ hasText: 'second cached' })).toHaveCount(1)
    await app.close()
    app = null

    // 第二次运行：地址已保存，直接等自动连上；进入有缓存的房间，先显示缓存；刷新被挂起也不显示加载态/空态
    app = await launchPixel(userDataDir, env)
    page = await waitForWindow(app, (url) => url === PIXEL_URL)
    await enterPixel(page)
    await expect(page.getByTestId('connection-status')).toHaveAttribute('data-status', 'online', { timeout: 20_000 })
    const releaseHeld = fake.holdRoomChat('room-1')
    await page.getByTestId('room-cell').filter({ hasText: 'Offline Room' }).click()
    await expect(page.locator('[data-testid="chat-msg-row"]').filter({ hasText: 'cached alpha' })).toHaveCount(1)
    await expect(page.getByTestId('chat-loading')).toHaveCount(0)

    // 在线刷新失败：保留缓存内容、显示内联同步失败提示与重试（不显示空态）
    fake.failEndpoint('room-chat', true)
    releaseHeld()
    await expect(page.getByTestId('chat-sync-failed')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('chat-sync-failed')).toContainText('同步失败，正在显示缓存内容')
    await expect(page.locator('[data-testid="chat-msg-row"]').filter({ hasText: 'cached alpha' })).toHaveCount(1)
    await expect(page.locator('.pixel-chat__empty')).toHaveCount(0)

    // 恢复并点重试：新内容合入、旧内容保留、提示清除
    fake.failEndpoint('room-chat', false)
    fake.setRoomResponse('room-1', roomPageFor('room-1', ['cached alpha', 'fresh beta']))
    await page.getByTestId('chat-sync-retry').click()
    await expect(page.locator('[data-testid="chat-msg-row"]').filter({ hasText: 'fresh beta' })).toHaveCount(1, { timeout: 20_000 })
    await expect(page.locator('[data-testid="chat-msg-row"]').filter({ hasText: 'cached alpha' })).toHaveCount(1)
    await expect(page.getByTestId('chat-sync-failed')).toHaveCount(0)

    // 切会话竞态：A（room-1）的刷新被挂起，进入 B（room-2）显示 B 的内容；A 的响应晚到必须被丢弃
    await page.getByTestId('crumb-overview').click()
    const releaseLateA = fake.holdRoomChat('room-1')
    fake.setRoomResponse('room-1', roomPageFor('room-1', ['late room1 sentinel']))
    await page.getByTestId('room-cell').filter({ hasText: 'Offline Room' }).click()
    await expect(page.locator('[data-testid="chat-msg-row"]').filter({ hasText: 'cached alpha' })).toHaveCount(1)
    await page.getByTestId('crumb-overview').click()
    fake.setRoomResponse('room-2', roomPageFor('room-2', ['second cached', 'second fresh']))
    await page.getByTestId('room-cell').filter({ hasText: 'Second Room' }).click()
    await expect(page.locator('[data-testid="chat-msg-row"]').filter({ hasText: 'second fresh' })).toHaveCount(1, { timeout: 20_000 })
    releaseLateA()
    await new Promise((resolve) => setTimeout(resolve, 800))
    await expect(page.locator('[data-testid="chat-msg-row"]').filter({ hasText: 'late room1 sentinel' })).toHaveCount(0)
    await expect(page.locator('[data-testid="chat-msg-row"]').filter({ hasText: 'second fresh' })).toHaveCount(1)

    // 离线：沿用既有离线徽标，不显示在线同步失败提示（PixelShell 透传 online=false）；缓存内容仍可读
    fake.setPaused(true)
    await expect(page.getByTestId('connection-status')).not.toHaveAttribute('data-status', 'online', { timeout: 30_000 })
    await page.getByTestId('crumb-overview').click()
    await page.getByTestId('room-cell').filter({ hasText: 'Second Room' }).click()
    await expect(page.locator('[data-testid="chat-msg-row"]').filter({ hasText: 'second fresh' })).toHaveCount(1)
    await expect(page.getByTestId('chat-sync-failed')).toHaveCount(0)

    // 恢复在线（不点重试）：既有重连 + 刷新自动合入最新内容并清除失败提示
    fake.setRoomResponse('room-2', roomPageFor('room-2', ['second cached', 'second fresh', 'auto synced']))
    fake.setPaused(false)
    await emitResume(app)
    await expect(page.getByTestId('connection-status')).toHaveAttribute('data-status', 'online', { timeout: 25_000 })
    await expect(page.locator('[data-testid="chat-msg-row"]').filter({ hasText: 'auto synced' })).toHaveCount(1, { timeout: 25_000 })
    await expect(page.locator('[data-testid="chat-msg-row"]').filter({ hasText: 'second fresh' })).toHaveCount(1)
    await expect(page.getByTestId('chat-sync-failed')).toHaveCount(0)
  } finally {
    fake.setPaused(false)
    if (app !== null) await app.close().catch(() => {})
    await fake.stop()
    rmSync(userDataDir, { recursive: true, force: true })
  }
})
