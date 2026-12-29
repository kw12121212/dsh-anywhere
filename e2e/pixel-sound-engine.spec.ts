import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { FakeDsh, VALID_TOKEN } from './fake-dsh'
import type { FakeTeam } from './fake-dsh'
import { seedPixelMode } from './pixel-mode'

// 音效引擎（electron-office-sound-engine，规格 pixel-office-sound-engine）：真实 Electron 里把 window.AudioContext 换成计数替身，
// 核对同一页面只构造一次 AudioContext、脚步 / 进入房间 / 任务完成 / 收到提问或审批 / 发送失败与界面点击 / 悬停各有可区分的音序、
// 静音或音量 0 不产生新振荡器、设置面板开着时点顶栏静音再回面板调音量静音保持、设置页偏好页签的静音与音量重启后保持，English 模式音效控件无中文。
// Electron 启动时首屏已加载：每次 launchPixel（含重启那次）拿到 page 后先 addInitScript 注入替身，紧接着 reload 让替身在任何发声之前就位。
// 沿用 pixel-scene-hit-targets 的启动方式与 FakeDsh：每个 test 独立临时 userData 与 FakeDsh，证据图仅在 DSH_SOUND_EVIDENCE_AFTER 设置时落盘。
test.setTimeout(180_000)

const PIXEL_URL = 'app://local/pixel.html'
const EVIDENCE = process.env.DSH_SOUND_EVIDENCE_AFTER

// 替身 AudioContext：记录构造次数与每个音符（波形、频率、增益、起止时间）到 window.__soundProbe；接口与 browserSoundHost 的用法一致。
const AUDIO_STUB = `(() => {
  const probe = { contexts: 0, notes: [] }
  window.__soundProbe = probe
  class FakeGain {
    constructor() { this.gain = { value: 0 } }
    connect() {}
  }
  class FakeOscillator {
    constructor() {
      this.type = 'sine'
      this.frequency = { value: 0 }
      this.gainNode = null
      this.started = null
    }
    connect(node) { if (node && node.gain) this.gainNode = node }
    start(at) {
      this.started = { type: this.type, freq: this.frequency.value, gain: this.gainNode ? this.gainNode.gain.value : null, at, stop: null }
      probe.notes.push(this.started)
    }
    stop(at) { if (this.started) this.started.stop = at }
  }
  class FakeAudioContext {
    constructor() {
      probe.contexts += 1
      this.currentTime = 0
      this.destination = {}
    }
    createOscillator() { return new FakeOscillator() }
    createGain() { return new FakeGain() }
  }
  window.AudioContext = FakeAudioContext
})()`

// 事件 → 频率序列（与 src/renderer/pixel/sound.ts 的 SOUND_PATTERNS 一致，这里再锁一遍，免得实现与验收各说各话）。
const PATTERNS: Record<string, readonly number[]> = {
  step: [160],
  enter: [392, 523],
  hover: [1175],
  notice: [523, 659],
  done: [523, 659, 784],
  approval: [440, 587],
  error: [220, 185],
  click: [880]
}

interface ProbeNote {
  type: string
  freq: number
  gain: number | null
  at: number
  stop: number | null
}
interface SoundProbe {
  contexts: number
  notes: ProbeNote[]
}

/** 把探针里的频率序列解析成事件名（长音序优先，done 不会被拆成 notice）。 */
function toEvents(freqs: readonly number[]): string[] {
  const out: string[] = []
  const order = Object.entries(PATTERNS).sort((a, b) => b[1].length - a[1].length)
  for (let i = 0; i < freqs.length; ) {
    const found = order.find(([, pattern]) => pattern.every((freq, k) => freqs[i + k] === freq))
    if (found === undefined) {
      out.push('?')
      i += 1
      continue
    }
    out.push(found[0])
    i += found[1].length
  }
  return out
}

const bot = (id: string, name: string, sectionId: string | null): Record<string, unknown> => ({
  id,
  name,
  role: '',
  color: null,
  capabilities: [],
  sessionId: `s-${id}`,
  sectionId
})

// 夹具：sec-a「研发」两间房——「平台组」Alice 与 Bob 各有一张待处理的工具审批卡，「客服组」没有成员（脚步用例里 Alice 被委派过去）；Carol 住开放工位区。
const TEAM: FakeTeam = ({
  bots: [bot('bot-alice', 'Alice', 'sec-a'), bot('bot-bob', 'Bob', 'sec-a'), bot('bot-carol', 'Carol', 'open-floor')],
  sections: [{ id: 'sec-a', name: '研发', collapsed: false }],
  rooms: [
    { id: 'room-1', name: '平台组', members: ['bot-alice', 'bot-bob'], admin: 'bot-alice', mode: 'admin', sectionId: 'sec-a' },
    { id: 'room-2', name: '客服组', members: [], admin: '', mode: 'admin', sectionId: 'sec-a' }
  ],
  agents: [],
  prefs: { motion: 'quiet' },
  work: {
    approvals: [
      { id: 'ap-1', sessionId: 's-bot-alice', botId: 'bot-alice', roomId: 'room-1', taskTitle: 'Build', tool: 'bash', reason: 'run tests', answerable: true },
      { id: 'ap-2', sessionId: 's-bot-bob', botId: 'bot-bob', roomId: 'room-1', taskTitle: 'Lint', tool: 'bash', reason: 'lint', answerable: true }
    ]
  }
}) as unknown as FakeTeam

/** 起初没有任何待处理项的团队：稍后再追加审批，让待处理数从 0 变成 2。 */
const QUIET_TEAM = { ...TEAM, work: { ...(TEAM as { work?: Record<string, unknown> }).work, approvals: [] } } as unknown as FakeTeam

interface Session {
  app: ElectronApplication
  page: Page
  userDataDir: string
  /** 只关应用，保留 userData（重启用例要复用同一目录）。 */
  quit(): Promise<void>
  /** 关应用并清理自己建的临时目录。 */
  close(): Promise<void>
}

/** 启动 Electron（独立临时 userData 或调用方给的目录），注入替身 AudioContext 后 reload，返回像素页。 */
async function launchPixel(options: { lang?: 'zh' | 'en'; userDataDir?: string } = {}): Promise<Session> {
  const ownsDir = options.userDataDir === undefined
  const userDataDir = options.userDataDir ?? mkdtempSync(join(tmpdir(), 'dsh-sound-ud-'))
  seedPixelMode(userDataDir)
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && key !== 'ELECTRON_RENDERER_URL') env[key] = value
  }
  env['XDG_CONFIG_HOME'] = userDataDir
  const locale = options.lang === 'en' ? 'en_US.UTF-8' : 'zh_CN.UTF-8'
  env['LANG'] = locale
  env['LC_ALL'] = locale
  const app = await electron.launch({ args: ['.', `--user-data-dir=${userDataDir}`], env, timeout: 30_000 })
  const quit = async (): Promise<void> => {
    try {
      await app.close()
    } catch {
      // 应用可能已在测试中退出。
    }
  }
  const close = async (): Promise<void> => {
    await quit()
    if (ownsDir) rmSync(userDataDir, { recursive: true, force: true })
  }
  let page: Page | undefined
  await expect
    .poll(() => {
      page = app.windows().find((p) => p.url() === PIXEL_URL)
      return page !== undefined
    })
    .toBe(true)
  // 替身只对后续导航生效：首屏已在 launch 时加载完，必须 reload，否则首响会先建真实 AudioContext、探针也不存在。
  await page!.addInitScript(AUDIO_STUB)
  await page!.reload()
  await expect.poll(() => page!.evaluate(() => typeof (window as unknown as { __soundProbe?: SoundProbe }).__soundProbe)).toBe('object')
  return { app, page: page!, userDataDir, quit, close }
}

/** 经设置窗口保存带 token 的地址换取会话，等主页面在线且总览可见。 */
async function goOnline(fake: FakeDsh, session: Session): Promise<void> {
  const page = session.page
  await page.locator('button').first().click()
  let settings: Page | undefined
  await expect
    .poll(() => {
      settings = session.app.windows().find((p) => p.url().includes('view=settings'))
      return settings !== undefined
    })
    .toBe(true)
  await settings!.locator('#settings-url').fill(`${fake.baseURL}?token=${VALID_TOKEN}`)
  await settings!.locator('#save').click()
  await expect(page.getByTestId('connection-status')).toHaveAttribute('data-status', 'online', { timeout: 15000 })
  await expect(page.getByTestId('overview')).toBeVisible()
}

/** 在线启动：设置团队、启动、减少动态效果下在线（团队偏好 motion 已是 quiet）。 */
async function onlineSession(fake: FakeDsh, team: FakeTeam, lang: 'zh' | 'en' = 'zh'): Promise<Session> {
  fake.setTeam(team)
  const session = await launchPixel({ lang })
  await session.page.emulateMedia({ reducedMotion: 'reduce' })
  await goOnline(fake, session)
  return session
}

const notes = (page: Page): Promise<ProbeNote[]> =>
  page.evaluate(() => (window as unknown as { __soundProbe: SoundProbe }).__soundProbe.notes.map((note) => ({ ...note })))
const contexts = (page: Page): Promise<number> => page.evaluate(() => (window as unknown as { __soundProbe: SoundProbe }).__soundProbe.contexts)
const clearNotes = (page: Page): Promise<void> =>
  page.evaluate(() => {
    ;(window as unknown as { __soundProbe: SoundProbe }).__soundProbe.notes.length = 0
  })
const events = async (page: Page): Promise<string[]> => toEvents((await notes(page)).map((note) => note.freq))
const countOf = async (page: Page, event: string): Promise<number> => (await events(page)).filter((e) => e === event).length

/** 打开设置面板的偏好页签。 */
async function openSoundPrefs(page: Page): Promise<void> {
  await page.getByTestId('open-settings').click()
  await page.getByTestId('settings-tab-prefs').click()
  await expect(page.getByTestId('settings-sound-section')).toBeVisible()
}

async function shot(page: Page, name: string): Promise<void> {
  if (EVIDENCE !== undefined && EVIDENCE !== '') await page.screenshot({ path: join(EVIDENCE, name) })
}

test.describe('音效引擎', () => {
  test('音序 ① 同一页面只构造一次 AudioContext；脚步、进入房间、任务完成、收到提问或审批、发送失败与界面点击 / 悬停各有可区分的音序', async () => {
    const fake = new FakeDsh()
    await fake.start()
    const session = await onlineSession(fake, QUIET_TEAM)
    try {
      const page = session.page
      await clearNotes(page)
      // 界面悬停：进入「搜索」按钮响一次 hover；在同一按钮内再移动不重播；换到「需要你」按钮再响一次
      const search = page.getByTestId('open-search')
      await search.hover()
      await expect.poll(async () => countOf(page, 'hover')).toBe(1)
      const box = (await search.boundingBox()) as { x: number; y: number; width: number; height: number }
      await page.mouse.move(box.x + box.width * 0.8, box.y + box.height * 0.8)
      await page.waitForTimeout(200)
      expect(await countOf(page, 'hover')).toBe(1)
      await page.getByTestId('open-needsyou').hover()
      await expect.poll(async () => countOf(page, 'hover')).toBe(2)
      // 界面点击：点两次顶栏面包屑各响一次 click
      await clearNotes(page)
      await page.getByTestId('crumb-overview').click()
      await page.getByTestId('crumb-overview').click()
      await expect.poll(async () => countOf(page, 'click')).toBe(2)
      // 进入房间：从总览点「平台组」先播 enter、再冒泡播 click（按音序包含 enter 断言，不按精确段数）
      await clearNotes(page)
      await page.locator('[data-testid="room-cell"]').first().click()
      await expect(page.getByTestId('floor-view')).toHaveAttribute('data-level', 'room')
      await expect.poll(async () => (await events(page)).includes('enter')).toBe(true)
      expect(await events(page)).toContain('click')
      // 发送失败：打开 fake 的发送失败开关，在平台组里发一条消息 → error 仍响；纯文字失败不留未发送 / 重试入口，
      // 文字退回输入框成为草稿（pixel-office-chat-draft）；关掉开关后再点发送成功不再响 error
      await clearNotes(page)
      fake.setSendFail(true)
      await page.getByTestId('chat-input').fill('hello')
      await page.getByTestId('chat-send-btn').click()
      await expect(page.getByTestId('chat-input')).toHaveValue('hello')
      await expect(page.getByTestId('chat-retry-btn')).toHaveCount(0)
      await expect.poll(async () => (await events(page)).includes('error')).toBe(true)
      fake.setSendFail(false)
      await clearNotes(page)
      await page.getByTestId('chat-send-btn').click()
      await expect(page.getByTestId('chat-input')).toHaveValue('')
      await page.waitForTimeout(300)
      expect(await events(page)).not.toContain('error')
      // 给 Alice 一个去「客服组」的活动委派（live 的 work 整份下发：state 应答里 live 字段盖在团队字段之上）
      const delegation = { botId: 'bot-alice', id: 'del-1', roomId: 'room-2', status: 'active', startedAt: 2 }
      const workOf = (approvals: readonly unknown[]): Record<string, unknown> => ({
        activeRooms: [],
        approvals,
        bots: {},
        delegations: { 'room-2': [delegation] },
        paused: [],
        rooms: {},
        steered: {},
        turns: {},
        waiting: {}
      })
      // 脚步：Alice 在显示楼层（研发）上一拍走一格 → step
      await clearNotes(page)
      fake.setLive({ work: workOf([]) })
      await expect.poll(async () => (await events(page)).includes('step'), { timeout: 15_000 }).toBe(true)
      // 收到提问或审批：快照里出现两张待处理审批，待处理数从 0 变成 2 → approval
      await clearNotes(page)
      fake.setLive({ work: workOf((TEAM as unknown as { work: { approvals: unknown[] } }).work.approvals) })
      await expect.poll(async () => (await events(page)).includes('approval'), { timeout: 15_000 }).toBe(true)
      // 任务完成：同意 Alice 的工具审批 ap-1（写操作成功）→ done
      await clearNotes(page)
      await page.getByTestId('approval-allow-ap-1').click()
      await expect.poll(async () => (await events(page)).includes('done')).toBe(true)
      // 同一页面经历了全部事件：AudioContext 仍只构造过一次，每个音符都是方波
      expect(await contexts(page)).toBe(1)
      for (const note of await notes(page)) {
        expect(note.type).toBe('square')
        expect(note.gain).toBeCloseTo(0.028, 6) // 默认音量 70：0.04 × 70 / 100
      }
    } finally {
      await session.close()
      await fake.stop()
    }
  })

  test('静音与音量 ② 偏好页签的静音复选框与音量滑块可键盘操作；静音或音量 0 时不产生新振荡器，顶栏静音按钮同步，取消静音后按新音量恢复；设置面板开着时点顶栏静音，复选框同步且回面板调音量静音保持', async () => {
    const fake = new FakeDsh()
    await fake.start()
    const session = await onlineSession(fake, TEAM)
    try {
      const page = session.page
      await openSoundPrefs(page)
      const mute = page.getByTestId('prefs-sound-mute-checkbox')
      const range = page.getByTestId('prefs-sound-volume-range')
      await expect(mute).toBeEnabled()
      await expect(range).toBeEnabled()
      await expect(range).toHaveAttribute('min', '0')
      await expect(range).toHaveAttribute('max', '100')
      await expect(range).toHaveAttribute('step', '10')
      await expect(range).toHaveAttribute('aria-label', '音量')
      await expect(page.getByTestId('prefs-sound-volume-value')).toHaveText('音量 70%')
      await expect(page.getByTestId('sound-mute-btn')).toHaveAttribute('aria-pressed', 'false')
      // 键盘勾选静音：顶栏按钮同步为按下态
      await mute.focus()
      await page.keyboard.press('Space')
      await expect(mute).toBeChecked()
      await expect(page.getByTestId('sound-mute-btn')).toHaveAttribute('aria-pressed', 'true')
      // 静音后：点页签、按方向键调音量都不产生新振荡器
      await clearNotes(page)
      await page.getByTestId('settings-tab-prefs').click()
      await range.focus()
      for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowLeft')
      await expect(range).toHaveValue('40')
      await expect(page.getByTestId('prefs-sound-volume-value')).toHaveText('音量 40%')
      await page.waitForTimeout(250)
      expect(await notes(page)).toHaveLength(0)
      // 取消静音：顶栏按钮的控件处理器先恢复发声，这次点击的冒泡点击音就按音量 40 响起（增益 0.016）
      await page.getByTestId('settings-panel-close').click()
      await clearNotes(page)
      await page.getByTestId('sound-mute-btn').click()
      await expect(page.getByTestId('sound-mute-btn')).toHaveAttribute('aria-pressed', 'false')
      await expect.poll(async () => (await notes(page)).length).toBeGreaterThan(0)
      const clickNote = (await notes(page)).find((note) => note.freq === 880)
      expect(clickNote?.gain).toBeCloseTo(0.016, 6)
      // 两个入口同窗共存（规格 pixel-office-sound-mute：顶栏按钮与设置页静音状态同步）：面板开着在偏好页签时直接点顶栏静音，
      // 面板复选框随即勾选、顶栏按下态、存储为静音；鼠标移到顶栏那一下的悬停音发生在静音之前
      await openSoundPrefs(page)
      await page.getByTestId('sound-mute-btn').click()
      await expect(page.getByTestId('sound-mute-btn')).toHaveAttribute('aria-pressed', 'true')
      await expect(mute).toBeChecked()
      expect(await page.evaluate(() => localStorage.getItem('dsh.pixel.sound.muted'))).toBe('1')
      // 回面板把音量调低一格：静音保持（存储、顶栏、复选框三处一致），期间不产生新振荡器
      await clearNotes(page)
      await range.focus()
      await page.keyboard.press('ArrowLeft')
      await expect(range).toHaveValue('30')
      await expect(page.getByTestId('prefs-sound-volume-value')).toHaveText('音量 30%')
      await expect(page.getByTestId('sound-mute-btn')).toHaveAttribute('aria-pressed', 'true')
      await expect(mute).toBeChecked()
      expect(await page.evaluate(() => localStorage.getItem('dsh.pixel.sound.muted'))).toBe('1')
      await page.waitForTimeout(250)
      expect(await notes(page)).toHaveLength(0)
      // 再点顶栏取消静音：复选框同步为未勾选，这次点击的冒泡点击音按音量 30 响起（增益 0.012）
      await page.getByTestId('sound-mute-btn').click()
      await expect(page.getByTestId('sound-mute-btn')).toHaveAttribute('aria-pressed', 'false')
      await expect(mute).not.toBeChecked()
      await expect.poll(async () => (await notes(page)).length).toBeGreaterThan(0)
      expect((await notes(page)).find((note) => note.freq === 880)?.gain).toBeCloseTo(0.012, 6)
      await page.getByTestId('settings-panel-close').click()
      // 音量调到 0：同样不产生新振荡器
      await openSoundPrefs(page)
      await range.focus()
      await page.keyboard.press('Home')
      await expect(range).toHaveValue('0')
      await expect(page.getByTestId('prefs-sound-volume-value')).toHaveText('音量 0%')
      await page.getByTestId('settings-panel-close').click()
      await clearNotes(page)
      await page.getByTestId('crumb-overview').click()
      await page.waitForTimeout(250)
      expect(await notes(page)).toHaveLength(0)
      // 恢复音量到 50：点击重新发声，增益 0.02
      await openSoundPrefs(page)
      await range.focus()
      await page.keyboard.press('End')
      for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowLeft')
      await expect(range).toHaveValue('50')
      await page.getByTestId('settings-panel-close').click()
      await clearNotes(page)
      await page.getByTestId('crumb-overview').click()
      await expect.poll(async () => (await notes(page)).length).toBeGreaterThan(0)
      expect((await notes(page)).find((note) => note.freq === 880)?.gain).toBeCloseTo(0.02, 6)
    } finally {
      await session.close()
      await fake.stop()
    }
  })

  test('持久化 ③ 设置页设静音并把音量调到 30，同一 userData 重启后保持、顶栏按钮仍为按下态，取消静音后按音量 30 恢复；English 模式音效控件无中文', async () => {
    const fake = new FakeDsh()
    await fake.start()
    const userDataDir = mkdtempSync(join(tmpdir(), 'dsh-sound-ud-'))
    try {
      // 第一次启动：在偏好页签用键盘勾选静音、把音量调到 30
      fake.setTeam(TEAM)
      const first = await launchPixel({ userDataDir })
      await first.page.emulateMedia({ reducedMotion: 'reduce' })
      await goOnline(fake, first)
      const page = first.page
      await openSoundPrefs(page)
      const mute = page.getByTestId('prefs-sound-mute-checkbox')
      const range = page.getByTestId('prefs-sound-volume-range')
      await mute.focus()
      await page.keyboard.press('Space')
      await expect(mute).toBeChecked()
      await range.focus()
      for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowLeft')
      await expect(range).toHaveValue('30')
      await expect(page.getByTestId('prefs-sound-volume-value')).toHaveText('音量 30%')
      await page.getByTestId('settings-sound-section').scrollIntoViewIfNeeded()
      await shot(page, 'sound-settings-prefs.png')
      // 关掉应用，用同一 userData 重启：替身重新注入（addInitScript + reload），已保存的连接让应用自动上线
      await first.quit()
      const again = await launchPixel({ userDataDir })
      try {
        const page2 = again.page
        await expect(page2.getByTestId('connection-status')).toHaveAttribute('data-status', 'online', { timeout: 20000 })
        await expect(page2.getByTestId('overview')).toBeVisible()
        await expect(page2.getByTestId('sound-mute-btn')).toHaveAttribute('aria-pressed', 'true')
        expect(await contexts(page2)).toBe(0)
        expect(
          await page2.evaluate(() => ({
            muted: localStorage.getItem('dsh.pixel.sound.muted'),
            volume: localStorage.getItem('dsh.pixel.sound.volume')
          }))
        ).toEqual({ muted: '1', volume: '30' })
        await openSoundPrefs(page2)
        await expect(page2.getByTestId('prefs-sound-mute-checkbox')).toBeChecked()
        await expect(page2.getByTestId('prefs-sound-volume-range')).toHaveValue('30')
        await expect(page2.getByTestId('prefs-sound-volume-value')).toHaveText('音量 30%')
        // 证据图要把「顶栏按下态」与「同步后的音效区块」拍进同一画面
        await page2.getByTestId('settings-sound-section').scrollIntoViewIfNeeded()
        await shot(page2, 'sound-topbar-muted.png')
        // 取消静音：顶栏按钮恢复发声，冒泡的点击音按音量 30 响起（增益 0.012）
        await page2.getByTestId('settings-panel-close').click()
        await clearNotes(page2)
        await page2.getByTestId('sound-mute-btn').click()
        await expect(page2.getByTestId('sound-mute-btn')).toHaveAttribute('aria-pressed', 'false')
        await expect.poll(async () => (await notes(page2)).length).toBeGreaterThan(0)
        expect((await notes(page2)).find((note) => note.freq === 880)?.gain).toBeCloseTo(0.012, 6)
      } finally {
        await again.quit()
      }
      // English：音效控件的可见文案与可读名称无中文
      const en = await onlineSession(fake, TEAM, 'en')
      try {
        await openSoundPrefs(en.page)
        const section = en.page.getByTestId('settings-sound-section')
        await expect(section.locator('h3')).toHaveText('Sound')
        await expect(section).not.toContainText(/[\u4e00-\u9fff]/)
        await expect(en.page.getByTestId('prefs-sound-volume-range')).toHaveAttribute('aria-label', 'Volume')
        await expect(en.page.getByTestId('prefs-sound-volume-value')).toHaveText('Volume 70%')
        for (const control of await section.locator('input').all()) {
          expect((await control.getAttribute('aria-label')) ?? '').not.toMatch(/[\u4e00-\u9fff]/)
        }
      } finally {
        await en.close()
      }
    } finally {
      rmSync(userDataDir, { recursive: true, force: true })
      await fake.stop()
    }
  })
})
