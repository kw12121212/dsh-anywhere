import { createHash } from 'node:crypto'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { FakeDsh, VALID_TOKEN } from './fake-dsh'
import { seedPixelMode } from './pixel-mode'
import { installPixelDaylightClock } from './pixel-daylight-clock'

// 本机成长账本（pixel-town-ledger）：像素页在线后无界面地把 rooms[].tasks 的 done 任务与既有只读端点 usage 的交互日
// 合并进当前主机的 localStorage 缓存（键 dsh.pixel.townLedger.<hostId>，hostId 是主机键的 SHA-256，不含地址明文）。
// 三条：① 正常 usage 写缓存且快照 / 键 / 缓存 / 请求都不泄露地址、token、cookie 与任务正文；② usage 降级仍只记完成任务、
// 零写端点与零离线队列动作；③ 同 userData 重启且远端已清理该任务后缓存保留。宿主时区固定 Asia/Shanghai。
const PIXEL_URL = 'app://local/pixel.html'
const ZONE = 'Asia/Shanghai'
const PREFIX = 'dsh.pixel.townLedger.'
const WRITE_ENDPOINTS = ['send', 'steer', 'schedule-create', 'schedule-pause', 'schedule-delete', 'approval-answer', 'session-question-answer', 'secret-set', 'room-todo', 'task-cancel', 'task-note']
const SENTINEL = 'SENTINEL-LEDGER-BODY-7d2a'
/** 时间基准取真实当下：done 任务的 updatedAt 落在宿主时区的「今天」，账本按注入时区折算本地日。 */
const nowMs = Date.now()
const localDayKey = (ms: number): string => new Intl.DateTimeFormat('en-CA', { timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms))
const TODAY = localDayKey(nowMs)

const bot = (id: string, name: string, sectionId: string): Record<string, unknown> => ({ id, name, role: '', color: null, capabilities: [], sessionId: `sess-${id.replace('bot-', '')}`, sectionId, tasks: [] })
const room = (id: string, name: string, sectionId: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ id, name, members: [], admin: null, mode: 'admin', sectionId, ...extra })
/** room-1：t-done（今天 done，正文类字段全是哨兵）与 t-active（进行中，不得入账）。 */
const ledgerTeam = (): Record<string, unknown> => ({
  bots: [bot('bot-alice', 'Alice', 'sec-alpha')],
  sections: [{ id: 'sec-alpha', name: '研发', collapsed: false }],
  rooms: [
    room('room-1', '平台组', 'sec-alpha', {
      members: ['bot-alice'],
      admin: 'bot-alice',
      tasks: {
        't-done': { id: 't-done', status: 'done', botId: 'bot-alice', updatedAt: nowMs, goal: `Goal ${SENTINEL}`, summary: `Summary ${SENTINEL}`, result: `Result ${SENTINEL}`, title: `Title ${SENTINEL}`, notes: `Notes ${SENTINEL}` },
        't-active': { id: 't-active', status: 'active', botId: 'bot-alice', updatedAt: nowMs, goal: `Goal ${SENTINEL}` }
      }
    }),
    room('room-2', '客服组', 'sec-alpha')
  ],
  agents: []
})
/** 远端已清理 t-done（只剩进行中的任务）。 */
const cleanedTeam = (): Record<string, unknown> => {
  const base = ledgerTeam() as { rooms: { tasks: Record<string, unknown> }[] }
  const rooms = base.rooms.map((entry, index) => (index === 0 ? { ...entry, tasks: { 't-active': entry.tasks['t-active'] } } : entry))
  return { ...base, rooms }
}
/** usage 应答：bot-alice 在三个不同日期的 chat / group 往来（hour 前 10 位是日期），另有 room owner 与 calls 非正的行不得计日。 */
const USAGE = {
  owners: [
    { key: 'bot-alice', kind: 'bot', id: 'bot-alice', name: 'Alice' },
    { key: 'room-1', kind: 'room', id: 'room-1', name: '平台组' }
  ],
  models: [{ key: 'deepseek/chat', provider: 'deepseek', model: 'chat', name: 'DeepSeek Chat', providerName: 'DeepSeek' }],
  kinds: ['chat', 'group'],
  rows: [
    ['2026-11-20 10', 0, 0, 0, 10, 0, 0, 5, 2],
    ['2026-11-21 11', 0, 0, 1, 10, 0, 0, 5, 3],
    ['2026-11-22 09', 0, 0, 0, 10, 0, 0, 5, 1],
    ['2026-11-22 23', 1, 0, 1, 10, 0, 0, 5, 4],
    ['2026-11-23 08', 0, 0, 0, 10, 0, 0, 5, 0]
  ],
  now: '2026-11-24 13',
  scanning: false
}

interface LedgerCache {
  version: number
  tasks: Record<string, { botId: string | null; roomId: string; date: string }>
  ledger: { totalCompleted: number; byBot: Record<string, { completed: number; interactionDays: number }>; byDay: Record<string, number> }
}

let userDataDir = ''
let fake: FakeDsh
let app: ElectronApplication | null = null
const pageErrors: string[] = []

test.beforeEach(() => {
  userDataDir = mkdtempSync(join(tmpdir(), 'dsh-anywhere-e2e-ledger-'))
  seedPixelMode(userDataDir)
  fake = new FakeDsh()
  pageErrors.length = 0
  return fake.start()
})

test.afterEach(async () => {
  try {
    await app?.close()
  } catch {
    // 应用可能已在测试中退出。
  }
  app = null
  await fake.stop()
  rmSync(userDataDir, { recursive: true, force: true })
})

function launchEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && key !== 'ELECTRON_RENDERER_URL') env[key] = value
  }
  env['XDG_CONFIG_HOME'] = userDataDir
  env['LANG'] = 'zh_CN.UTF-8'
  env['LC_ALL'] = 'zh_CN.UTF-8'
  env['TZ'] = ZONE
  return env
}

async function findPage(match: (url: string) => boolean): Promise<Page> {
  let found: Page | undefined
  await expect
    .poll(() => {
      found = app?.windows().find((p) => match(p.url()))
      return found !== undefined
    })
    .toBe(true)
  return found as Page
}

async function launch(): Promise<void> {
  const launched = await electron.launch({ args: ['.', `--user-data-dir=${userDataDir}`], env: launchEnv(), timeout: 30_000 })
  app = launched
  expect(realpathSync(await launched.evaluate(({ app: a }) => a.getPath('userData')))).toBe(realpathSync(userDataDir))
}

async function settle(page: Page): Promise<void> {
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await installPixelDaylightClock(page, new Date(nowMs).toISOString())
  await expect(page.getByTestId('connection-status')).toHaveAttribute('data-status', 'online')
  await expect(page.getByTestId('town-canvas')).toBeVisible()
  await expect.poll(() => fake.openFeeds).toBeGreaterThan(0)
}

/** 首次启动：保存带 token 的地址，到在线并停在小镇全景。 */
async function townOnline(team: Record<string, unknown>): Promise<Page> {
  fake.setTeam(team as unknown as Parameters<FakeDsh['setTeam']>[0])
  await launch()
  const page = await findPage((url) => url === PIXEL_URL)
  await page.locator('button').first().click()
  const settings = await findPage((url) => url.includes('view=settings'))
  await settings.locator('#settings-url').fill(`${fake.baseURL}?token=${VALID_TOKEN}`)
  await settings.locator('#save').click()
  await settle(page)
  return page
}
/** 同一 userData 再次启动（配置已保存）：到在线并停在小镇全景。 */
async function relaunchOnline(): Promise<Page> {
  await launch()
  const page = await findPage((url) => url === PIXEL_URL)
  await settle(page)
  return page
}

/** 主机不透明标识：hostKey（协议//主机[:端口]）的 SHA-256 小写十六进制，与主进程同算法（node:crypto 在测试侧算）。 */
const hostIdOf = (baseURL: string): string => createHash('sha256').update(new URL(baseURL).origin, 'utf8').digest('hex')
const storageKey = (): string => `${PREFIX}${hostIdOf(fake.baseURL)}`

/** 读页面 localStorage 里所有账本键（键 → 原文）。 */
function ledgerStorage(page: Page): Promise<Record<string, string>> {
  return page.evaluate((prefix) => {
    const out: Record<string, string> = {}
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (key !== null && key.startsWith(prefix)) out[key] = localStorage.getItem(key) ?? ''
    }
    return out
  }, PREFIX)
}
async function readLedger(page: Page): Promise<LedgerCache | null> {
  const raw = (await ledgerStorage(page))[storageKey()]
  return raw === undefined ? null : (JSON.parse(raw) as LedgerCache)
}
/** 等账本落定到给定谓词（usage 应答到达后 interactionDays 才非 0）。 */
async function waitLedger(page: Page, ready: (cache: LedgerCache) => boolean): Promise<LedgerCache> {
  let cache: LedgerCache | null = null
  await expect
    .poll(
      async () => {
        cache = await readLedger(page)
        return cache !== null && ready(cache)
      },
      { timeout: 10_000 }
    )
    .toBe(true)
  return (await readLedger(page)) as LedgerCache
}
const writeCalls = (): unknown[] => fake.apiRequests.filter((r) => WRITE_ENDPOINTS.includes(r.endpoint ?? ''))
const usageCalls = () => fake.apiRequests.filter((r) => r.endpoint === 'usage')

test('在线后自动记成长账本：usage 只读且 payload 仅 timeZone、快照 hostId 为 64 位十六进制且不含主机明文、localStorage 按主机隔离、缓存只记 id / 计数 / 日期、无界面、preload 仍 23 键', async () => {
  fake.setUsage('custom', USAGE)
  const page = await townOnline(ledgerTeam())
  const key = storageKey()
  // 账本落定：usage 到达后交互日按三个不同日期计（room owner 与 calls 为 0 的行不计）
  const cache = await waitLedger(page, (c) => c.ledger.byBot['bot-alice']?.interactionDays === 3)
  expect(cache.version).toBe(1)
  expect(Object.keys(cache.tasks)).toEqual(['t-done'])
  expect(cache.tasks['t-done']).toEqual({ botId: 'bot-alice', roomId: 'room-1', date: TODAY })
  expect(cache.ledger.totalCompleted).toBe(1)
  expect(cache.ledger.byDay).toEqual({ [TODAY]: 1 })
  expect(cache.ledger.byBot).toEqual({ 'bot-alice': { completed: 1, interactionDays: 3 } })

  // 快照：hostId 恰 64 位小写十六进制、与主进程同算法；快照 JSON 不含主机名 / 地址 / token / cookie
  const snap = await page.evaluate(async () => await (window as unknown as { dshPixel: { getSnapshot(): Promise<Record<string, unknown>> } }).dshPixel.getSnapshot())
  expect(snap['hostId']).toBe(key.slice(PREFIX.length))
  expect(String(snap['hostId'])).toMatch(/^[0-9a-f]{64}$/)
  expect(hostIdOf(fake.baseURL)).toBe(snap['hostId'])
  const snapText = JSON.stringify(snap)
  for (const marker of [new URL(fake.baseURL).host, '127.0.0.1', 'http', VALID_TOKEN, 'token', 'cookie', 'dsh-auth']) expect(snapText).not.toContain(marker)

  // localStorage：恰有这一个账本键，键不含 URL / host / 端口明文；缓存文本不含任务正文哨兵与正文类字段名
  const storage = await ledgerStorage(page)
  expect(Object.keys(storage)).toEqual([key])
  expect(key).not.toMatch(/https?:|127\.0\.0|:/)
  const text = storage[key] ?? ''
  for (const forbidden of [SENTINEL, 'goal', 'summary', 'result', 'title', 'notes', 'http', VALID_TOKEN]) expect(text).not.toContain(forbidden)

  // usage 请求：只读端点，payload 恰只含 timeZone 且为宿主时区
  const calls = usageCalls()
  expect(calls.length).toBeGreaterThanOrEqual(1)
  for (const call of calls) {
    expect(Object.keys(call.payload ?? {}).sort()).toEqual(['timeZone'])
    expect(call.payload?.['timeZone']).toBe(ZONE)
  }
  expect(await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone)).toBe(ZONE)

  // 无界面：没有新增可见文案或 DOM 元素；零写端点、无 pageerror
  await expect(page.locator('[data-testid*="ledger"]')).toHaveCount(0)
  await expect(page.getByText(/账本|ledger/i)).toHaveCount(0)
  await expect(page.getByTestId('overview')).toBeVisible()
  expect(writeCalls()).toEqual([])
  expect(pageErrors).toEqual([])

  // preload 恰 32 键（pixel-renderer-preload-separate；electron-offline-first 起由 23 扩为 28，home-route-manual-selection 起扩为 31，home-route-speed-test 起扩为 32）
  const pixelKeys = await page.evaluate(() => Object.keys((window as unknown as { dshPixel?: Record<string, unknown> }).dshPixel ?? {}).filter((k) => k !== 'offlineSetSimulated').length)
  expect(pixelKeys).toBe(32)
})

test('usage 降级（失败 / not-found / 畸形）下账本仍写入只完成任务缓存、interactionDays 为 0、无 pageerror、零写端点与零离线队列动作', async () => {
  let first = true
  for (const mode of ['fail', 'not-found', 'malformed'] as const) {
    fake.setUsage(mode)
    const usageBefore = usageCalls().length
    const page = first ? await townOnline(ledgerTeam()) : await relaunchOnline()
    first = false
    // 先等这一次只读 usage 真正发到 fake（失败路径走完）再读账本，避免先读到任务-only 缓存的时序抖动
    await expect.poll(() => usageCalls().length).toBeGreaterThan(usageBefore)
    const cache = await waitLedger(page, (c) => c.ledger.totalCompleted === 1)
    // 只记完成任务：交互日为 0，usage 请求确实发过且失败
    expect(cache.ledger.byBot).toEqual({ 'bot-alice': { completed: 1, interactionDays: 0 } })
    expect(cache.ledger.byDay).toEqual({ [TODAY]: 1 })
    const raw = (await ledgerStorage(page))[storageKey()] ?? ''
    for (const forbidden of [SENTINEL, 'goal', 'summary', 'result']) expect(raw).not.toContain(forbidden)
    // 零写端点、零离线队列动作、无 pageerror、页面照常
    expect(writeCalls()).toEqual([])
    const queueLen = await page.evaluate(async () => await (window as unknown as { dshPixel: { offlineListQueue(): Promise<unknown[]> } }).dshPixel.offlineListQueue().then((q) => q.length))
    expect(queueLen).toBe(0)
    expect(pageErrors).toEqual([])
    await expect(page.getByTestId('overview')).toBeVisible()
    // 换下一模式前关掉应用（usage 只在恢复在线时读一次）
    await app?.close()
    app = null
  }
})

test('同一 userData 重启且远端已清理该 done 任务后，缓存与账本仍保留该已完成条目（totalCompleted 不减），宿主时区仍为 Asia/Shanghai', async () => {
  fake.setUsage('custom', USAGE)
  const page = await townOnline(ledgerTeam())
  const before = await waitLedger(page, (c) => c.ledger.byBot['bot-alice']?.interactionDays === 3)
  await app?.close()
  app = null
  // 远端已清理：团队里不再有 t-done
  fake.setTeam(cleanedTeam() as unknown as Parameters<FakeDsh['setTeam']>[0])
  const page2 = await relaunchOnline()
  const after = await waitLedger(page2, (c) => c.ledger.byBot['bot-alice']?.interactionDays === 3)
  // 缓存记住的条目优先：id、本地日与计数都保留，远端清理不倒扣
  expect(Object.keys(after.tasks)).toEqual(['t-done'])
  expect(after.tasks['t-done']).toEqual(before.tasks['t-done'])
  expect(after.ledger.totalCompleted).toBe(1)
  expect(after.ledger.byDay).toEqual({ [TODAY]: 1 })
  expect(after.ledger.byBot).toEqual({ 'bot-alice': { completed: 1, interactionDays: 3 } })
  expect(Object.keys(await ledgerStorage(page2))).toEqual([storageKey()])
  expect(await page2.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone)).toBe(ZONE)
  expect(writeCalls()).toEqual([])
  expect(pageErrors).toEqual([])
})
