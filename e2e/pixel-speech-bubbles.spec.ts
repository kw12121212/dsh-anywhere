import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import { FakeDsh, VALID_TOKEN } from './fake-dsh'
import type { FakeTeam } from './fake-dsh'
import { seedPixelMode } from './pixel-mode'

// 房间内部的名字标签与说话气泡（electron-office-speech-bubbles，规格 pixel-office-speech-bubbles）：真实 Electron 里核对
// 房间内部每个小人一个名字标签、speaking 的小人头顶有气泡且文本按 said → work.bots.said → botTails.preview → 空白底板取值；
// 楼层 / 总览 / Bot 私聊不出叠层；叠层不拦截既有热区与镜头；气泡文本不进存储；English 可读名称无中文；
// quiet / 减少动态效果时 data-motion=static，正常动效下气泡与名字标签水平对齐、不落在舞台左上角、随镜头更新且留在舞台内。
// 启动、上线与 FakeDsh 流程沿用 pixel-scene-sound-engine / pixel-scene-hit-targets：每个 test 独立临时 userData 与 FakeDsh；
// 证据图仅在 DSH_BUBBLE_EVIDENCE_AFTER 设置时落盘。
test.setTimeout(180_000)

const PIXEL_URL = 'app://local/pixel.html'
const EVIDENCE = process.env.DSH_BUBBLE_EVIDENCE_AFTER
const ROOM = 'room-1'

const bot = (id: string, name: string, sectionId: string | null): Record<string, unknown> => ({
  id,
  name,
  role: '',
  color: null,
  capabilities: [],
  sessionId: `s-${id}`,
  sectionId
})

// 夹具：五人房「平台组」，人人都在工作（work.bots 有条目 → 坐在工位敲键盘、不走动），只有发言情况不同：
//  alice 房间发言条目带 said；bob 房间条目 speaking 但 said 缺失、work.bots.said 有；carol 只有 botTails.preview；
//  dave speaking 但三处都没有文本（空白底板）；erin 不发言（只有名字标签）。
const MEMBERS = ['bot-alice', 'bot-bob', 'bot-carol', 'bot-dave', 'bot-erin']
const TEXTS = { 'room-said': '房间里的发言内容', 'bot-said': 'Bot 自己说的话', preview: '聊天预览片段' } as const
const speakingEntry = (botId: string, said?: string): Record<string, unknown> => ({ botId, speaking: true, ...(said === undefined ? {} : { said }) })
const workOf = (): Record<string, unknown> => ({
  activeRooms: [],
  approvals: [],
  bots: Object.fromEntries(
    MEMBERS.map((id) => [
      id,
      { roomId: ROOM, running: true, ...(id === 'bot-bob' ? { said: TEXTS['bot-said'] } : id === 'bot-erin' ? {} : { said: '' }) }
    ])
  ),
  delegations: {},
  paused: [],
  rooms: {
    [ROOM]: [
      { ...speakingEntry('bot-alice', TEXTS['room-said']), callId: 'c1' },
      { ...speakingEntry('bot-bob'), callId: 'c2' },
      { ...speakingEntry('bot-carol'), callId: 'c3' },
      { ...speakingEntry('bot-dave'), callId: 'c4' }
    ]
  },
  steered: {},
  turns: {},
  waiting: {}
})
const makeTeam = (motion: 'quiet' | 'normal'): FakeTeam =>
  ({
    bots: [
      bot('bot-alice', 'Alice', 'sec-a'),
      bot('bot-bob', 'Bob', 'sec-a'),
      bot('bot-carol', 'Carol', 'sec-a'),
      bot('bot-dave', 'Dave', 'sec-a'),
      bot('bot-erin', 'Erin', 'sec-a')
    ],
    sections: [{ id: 'sec-a', name: '研发', collapsed: false }],
    rooms: [{ id: ROOM, name: '平台组', members: MEMBERS, admin: 'bot-alice', mode: 'admin', sectionId: 'sec-a' }],
    agents: [],
    prefs: { motion },
    work: workOf(),
    botTails: { 'bot-carol': { preview: TEXTS.preview }, 'bot-erin': { preview: '不该出现的预览' } }
  }) as unknown as FakeTeam

interface Session {
  app: ElectronApplication
  page: Page
  userDataDir: string
  /** 关应用并清理自己建的临时目录。 */
  close(): Promise<void>
}

/** 启动 Electron（独立临时 userData）；reduceMotion 缺省为 true（画面稳定），normal 动效用例传 false。 */
async function launchPixel(options: { lang?: 'zh' | 'en'; reduceMotion?: boolean } = {}): Promise<Session> {
  const userDataDir = mkdtempSync(join(tmpdir(), 'dsh-bubble-ud-'))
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
  const close = async (): Promise<void> => {
    try {
      await app.close()
    } catch {
      // 应用可能已在测试中退出。
    }
    rmSync(userDataDir, { recursive: true, force: true })
  }
  let page: Page | undefined
  await expect
    .poll(() => {
      page = app.windows().find((p) => p.url() === PIXEL_URL)
      return page !== undefined
    })
    .toBe(true)
  await page!.emulateMedia({ reducedMotion: options.reduceMotion === false ? 'no-preference' : 'reduce' })
  return { app, page: page!, userDataDir, close }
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

/** 在线启动：设置团队并上线。 */
async function onlineSession(fake: FakeDsh, team: FakeTeam, options: { lang?: 'zh' | 'en'; reduceMotion?: boolean } = {}): Promise<Session> {
  fake.setTeam(team)
  const session = await launchPixel(options)
  await goOnline(fake, session)
  return session
}

const overlays = (page: Page) => page.getByTestId('floor-overlays')
const bubble = (page: Page, botId: string) => page.locator(`[data-testid="speech-bubble"][data-bot-id="${botId}"]`)
const tag = (page: Page, botId: string) => page.locator(`[data-testid="name-tag"][data-bot-id="${botId}"]`)
/** 该小人的身体框热区（16×38 源像素）：几何断言都相对它来算，不依赖座标的绝对位置。 */
const hitOf = (page: Page, botId: string) => page.locator(`[data-testid="scene-hit-target"][data-hit-kind="bot"][data-target-id="${botId}"]`)

async function enterRoom(page: Page): Promise<void> {
  await page.locator('[data-testid="room-cell"]').first().click()
  await expect(page.getByTestId('floor-view')).toHaveAttribute('data-level', 'room')
}

interface Box {
  x: number
  y: number
  width: number
  height: number
}

async function boxOf(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox()
  if (box === null) throw new Error('element has no box')
  return box
}

/** 轮询失败时把三个元素的真实包围盒与内联样式打进日志（Playwright 失败时回显），再原样抛出。 */
async function diagnose(page: Page, botId: string): Promise<void> {
  const info = await page.evaluate((id) => {
    const pick = (selector: string): unknown => {
      const el = document.querySelector<HTMLElement>(selector)
      if (el === null) return null
      const r = el.getBoundingClientRect()
      return { box: [r.x, r.y, r.width, r.height].map((n) => Math.round(n * 10) / 10), style: el.getAttribute('style'), transform: getComputedStyle(el).transform }
    }
    return {
      bubble: pick(`[data-testid="speech-bubble"][data-bot-id="${id}"]`),
      tag: pick(`[data-testid="name-tag"][data-bot-id="${id}"]`),
      hit: pick(`[data-testid="scene-hit-target"][data-hit-kind="bot"][data-target-id="${id}"]`),
      stage: pick('.pixel-floor__stage'),
      level: document.querySelector('[data-testid="floor-view"]')?.getAttribute('data-level')
    }
  }, botId)
  console.log(`GEOM_DIAG ${botId} ${JSON.stringify(info)}`)
}

/** 等元素的包围盒稳定：横向不动、宽度不变，纵向只容许 bounce（气泡 2 CSS 像素跳动；镜头过渡与走动会让它连续变化）。 */
async function stableBox(page: Page, locator: Locator, botId: string, bounce: number): Promise<Box> {
  let last = await locator.boundingBox()
  try {
    await expect
      .poll(async () => {
        const next = await locator.boundingBox()
        const same = last !== null && next !== null && Math.abs(next.x - last.x) < 0.01 && Math.abs(next.width - last.width) < 0.01 && Math.abs(next.y - last.y) <= bounce
        last = next
        return same
      })
      .toBe(true)
  } catch (error) {
    await diagnose(page, botId)
    throw error
  }
  return boxOf(locator)
}

type Side = 'above' | 'right' | 'left'

interface Geometry {
  bubble: Box
  tag: Box
  hit: Box
  /** 源像素到 CSS 像素的倍数：身体框宽 16 源像素。 */
  k: number
  side: Side
  /** 气泡当帧写出的 style.maxWidth（CSS 像素）：纯逻辑按它、而不是实际宽度，判断与别的名字标签盒是否相交。 */
  maxWidth: number
}

/** 某小人的气泡 / 名字标签 / 身体框热区的包围盒与气泡放置侧（三者由同一帧写出，都稳定后即一致）。 */
async function geometryOf(page: Page, botId: string): Promise<Geometry> {
  const hit = await stableBox(page, hitOf(page, botId), botId, 0)
  const tagBox = await stableBox(page, tag(page, botId), botId, 0)
  const bubbleBox = await stableBox(page, bubble(page, botId), botId, 2.01)
  const side = (await bubble(page, botId).getAttribute('data-side')) as Side | null
  if (side !== 'above' && side !== 'right' && side !== 'left') throw new Error(`unexpected data-side ${String(side)}`)
  const maxWidth = await bubble(page, botId).evaluate((el) => parseFloat((el as HTMLElement).style.maxWidth))
  return { bubble: bubbleBox, tag: tagBox, hit, k: hit.width / 16, side, maxWidth }
}

/** 不发言的小人只有名字标签：名字标签与身体框热区的包围盒。 */
async function tagGeometryOf(page: Page, botId: string): Promise<{ tag: Box; hit: Box }> {
  const hit = await stableBox(page, hitOf(page, botId), botId, 0)
  const tagBox = await stableBox(page, tag(page, botId), botId, 0)
  return { tag: tagBox, hit }
}

/** 身体框热区是否被视口边裁剪（完整高度是 38 源像素）：裁剪后推不出它与头顶、脚底的相对位置。 */
function clippedBody(hit: Box): boolean {
  return hit.height < (38 * hit.width) / 16 - 1
}

/** 名字标签在脚下（顶边 = 脚底，身体框底下方 5 源像素），与小人同一条中心线。 */
function expectTagAligned(g: { tag: Box; hit: Box }): void {
  const k = g.hit.width / 16
  expect(Math.abs(g.tag.x + g.tag.width / 2 - (g.hit.x + g.hit.width / 2))).toBeLessThanOrEqual(2)
  if (!clippedBody(g.hit)) expect(Math.abs(g.tag.y - (g.hit.y + g.hit.height + 5 * k))).toBeLessThanOrEqual(1.5)
}

/**
 * 按放置侧核对气泡相对小人的位置：
 * above = 底边在状态图标顶上方 2 源像素（容许 2 CSS 像素跳动）、不压角色、与小人同中心线；
 *   为避让其他小人的名字标签盒（纯逻辑保守按标签中心两侧各 48 CSS 像素、高 16）上移时，底边停在原位置相交的标签里最高那个的顶边上方 2 CSS 像素；
 * right / left = 整只气泡在状态图标带（中心两侧各 8 源像素）外侧，不低于身体框底。
 * 身体框被视口裁剪时推不出头顶位置，above 只核中心线。
 */
function expectPlaced(g: Geometry, otherTags: readonly Box[] = []): void {
  const cx = g.hit.x + g.hit.width / 2
  if (g.side === 'above') {
    expect(Math.abs(g.bubble.x + g.bubble.width / 2 - cx)).toBeLessThanOrEqual(2)
    if (clippedBody(g.hit)) return
    const bubbleBottom = g.bubble.y + g.bubble.height
    const iconTop = g.hit.y - 21 * g.k // 身体框顶在帧顶下方 5 源像素，状态图标 16 源像素高：图标顶 = 身体框顶 − (5 + 16) 源像素
    const gapBottom = iconTop - 2 * g.k
    const bubbleCx = g.bubble.x + g.bubble.width / 2
    // 未上移时气泡盒是 [gapBottom − 24, gapBottom]：只把与它相交的标签算作遮挡
    const blocking = otherTags.filter((t) => Math.abs(t.x + t.width / 2 - bubbleCx) < 48 + g.maxWidth / 2 && t.y < gapBottom && t.y + 16 > gapBottom - 24)
    expect(Math.abs(bubbleBottom - Math.min(gapBottom, ...blocking.map((t) => t.y - 2)))).toBeLessThanOrEqual(2.5)
    expect(bubbleBottom).toBeLessThan(g.hit.y) // 不压在角色身体上
    return
  }
  if (g.side === 'right') expect(g.bubble.x).toBeGreaterThanOrEqual(cx + 8 * g.k - 1)
  else expect(g.bubble.x + g.bubble.width).toBeLessThanOrEqual(cx - 8 * g.k + 1)
  expect(g.bubble.y + g.bubble.height / 2).toBeLessThan(g.hit.y + 38 * g.k)
}

function inside(inner: Box, outer: Box): boolean {
  return inner.x >= outer.x - 0.5 && inner.y >= outer.y - 0.5 && inner.x + inner.width <= outer.x + outer.width + 0.5 && inner.y + inner.height <= outer.y + outer.height + 0.5
}

/**
 * 遮挡断言：叠层默认 pointer-events:none，elementFromPoint 会跳过它们，所以先把叠层容器与其下元素临时设为 auto（测完还原），
 * 再对每个名字标签与气泡的包围盒中心点取最上层元素，必须是它自己或自身后代：名字标签整体压在气泡之上，
 * 气泡不进入其他小人的名字标签盒、同排气泡不互盖。
 */
async function expectNoOcclusion(page: Page): Promise<void> {
  const result = await page.evaluate(() => {
    const root = document.querySelector<HTMLElement>('[data-testid="floor-overlays"]')
    if (root === null) return { error: 'no floor-overlays', hits: [] }
    const els = Array.from(root.querySelectorAll<HTMLElement>('[data-testid="name-tag"], [data-testid="speech-bubble"]'))
    const touched = [root, ...els]
    const saved = touched.map((el) => el.style.pointerEvents)
    for (const el of touched) el.style.pointerEvents = 'auto'
    const hits: Array<{ key: string; self: boolean; top: string }> = []
    try {
      for (const el of els) {
        const r = el.getBoundingClientRect()
        const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
        hits.push({
          key: `${String(el.getAttribute('data-testid'))}:${String(el.getAttribute('data-bot-id'))}@${Math.round(r.x + r.width / 2)},${Math.round(r.y + r.height / 2)}`,
          self: top !== null && (top === el || el.contains(top)),
          top: top === null ? 'none' : `${String(top.getAttribute('data-testid') ?? top.className)}:${String(top.getAttribute('data-bot-id') ?? '')}`
        })
      }
    } finally {
      touched.forEach((el, i) => {
        el.style.pointerEvents = saved[i] ?? ''
      })
    }
    return { error: null as string | null, hits }
  })
  expect(result.error).toBeNull()
  expect(result.hits.filter((h) => h.key.startsWith('name-tag:'))).toHaveLength(5)
  expect(result.hits.filter((h) => h.key.startsWith('speech-bubble:'))).toHaveLength(4)
  const covered = result.hits.filter((h) => !h.self)
  expect(covered, covered.map((h) => `${h.key} 被 ${h.top} 盖住`).join('\n')).toEqual([])
}

async function storageText(page: Page): Promise<string> {
  return page.evaluate(() => {
    const dump = (storage: Storage): string => {
      const out: string[] = []
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i) ?? ''
        out.push(`${key}=${storage.getItem(key) ?? ''}`)
      }
      return out.join('\n')
    }
    return `${dump(localStorage)}\n${dump(sessionStorage)}`
  })
}

async function shot(page: Page, name: string): Promise<void> {
  if (EVIDENCE !== undefined && EVIDENCE !== '') await page.screenshot({ path: join(EVIDENCE, name) })
}

test.describe('房间内部的名字标签与说话气泡', () => {
  test('气泡 ① 房间内部每个小人一个名字标签，发言小人头顶有气泡：文本按房间 said → work.bots.said → botTails.preview → 空白底板，带可读名称，气泡在状态图标上方、名字标签在脚下且三者对齐', async () => {
    const fake = new FakeDsh()
    await fake.start()
    const session = await onlineSession(fake, makeTeam('quiet'))
    try {
      const page = session.page
      await enterRoom(page)
      await expect(page.getByTestId('crumb-room')).toContainText('平台组')
      // 名字标签：房间里五个人各一个，显示名册名字，带双语可读名称
      await expect(page.getByTestId('name-tag')).toHaveCount(5)
      for (const id of MEMBERS) {
        const name = id.slice(4, 5).toUpperCase() + id.slice(5)
        await expect(tag(page, id)).toHaveText(name)
        await expect(tag(page, id)).toHaveAttribute('role', 'note')
        await expect(tag(page, id)).toHaveAttribute('aria-label', `${name}（Bot）`)
      }
      // 气泡：四个发言小人各一个，非发言的 Erin 没有
      await expect(page.getByTestId('speech-bubble')).toHaveCount(4)
      await expect(bubble(page, 'bot-erin')).toHaveCount(0)
      // 文本优先级与 data-text-source；气泡 role=note、可读名称读出发言者与内容（空白气泡说明正在发言）
      const expected: Array<[string, string, string]> = [
        ['bot-alice', TEXTS['room-said'], 'room-said'],
        ['bot-bob', TEXTS['bot-said'], 'bot-said'],
        ['bot-carol', TEXTS.preview, 'preview'],
        ['bot-dave', '', 'none']
      ]
      for (const [id, text, source] of expected) {
        await expect(bubble(page, id)).toHaveAttribute('data-text-source', source)
        await expect(bubble(page, id)).toHaveText(text)
        await expect(bubble(page, id)).toHaveAttribute('role', 'note')
        const name = id.slice(4, 5).toUpperCase() + id.slice(5)
        await expect(bubble(page, id)).toHaveAttribute('aria-label', text === '' ? `${name} 正在发言` : `${name} 说：${text}`)
        await expect(bubble(page, id)).toHaveAttribute('data-side', 'above')
      }
      // Erin 的 botTails.preview 不该出气泡：不发言就没有气泡
      await expect(page.getByTestId('floor-overlays')).not.toContainText('不该出现的预览')
      // 遮挡：每个名字标签与气泡的中心点，最上层元素都是它自己（先于几何断言：未修实现上这条先红）
      await expectNoOcclusion(page)
      // 几何：气泡在状态图标上方（不压角色、不遮图标），名字标签在脚下，气泡 / 名字标签 / 小人同一条中心线
      // 刚进房时镜头取景是房间包围盒：工位上的小人上方放得下，气泡都是 above；
      // 1 倍视图行距只有 80 源像素，第二排气泡原本会压到上一排名字标签：按避让口径上移到标签顶上方 2 CSS 像素
      const geometries = new Map<string, Geometry>()
      for (const id of MEMBERS) {
        if (id === 'bot-erin') continue
        const g = await geometryOf(page, id)
        expect(g.side).toBe('above')
        geometries.set(id, g)
      }
      const erinTag = (await tagGeometryOf(page, 'bot-erin')).tag
      for (const [id, g] of geometries) {
        const otherTags = [...[...geometries].filter(([other]) => other !== id)].map(([, other]) => other.tag).concat(erinTag)
        expectPlaced(g, otherTags)
        expectTagAligned(g)
      }
      expectTagAligned({ tag: erinTag, hit: await boxOf(hitOf(page, 'bot-erin')) })
      // quiet：叠层静止
      await expect(overlays(page)).toHaveAttribute('data-motion', 'static')
      await shot(page, 'speech-bubbles-room.png')
    } finally {
      await session.close()
      await fake.stop()
    }
  })

  // 【适配理由：楼层视图与缩略总览合并为小镇全景（画布常驻），叠层层也常驻但为空】
  test('气泡 ② 小镇全景与 Bot 私聊视图不显示任何气泡与名字标签', async () => {
    const fake = new FakeDsh()
    await fake.start()
    const session = await onlineSession(fake, makeTeam('quiet'))
    try {
      const page = session.page
      await enterRoom(page)
      await expect(page.getByTestId('speech-bubble')).toHaveCount(4)
      await expect(page.getByTestId('name-tag')).toHaveCount(5)
      // 小镇全景：面包屑「小镇」回来，只有状态图标与建筑热区，叠层层为空
      await page.getByTestId('crumb-overview').click()
      await expect(page.getByTestId('overview')).toBeVisible()
      await expect(page.getByTestId('speech-bubble')).toHaveCount(0)
      await expect(page.getByTestId('name-tag')).toHaveCount(0)
      await expect(page.locator('[data-testid="scene-hit-target"][data-hit-kind="room"]')).toHaveCount(1)
      await expect(page.getByTestId('floor-overlays')).toBeEmpty()
      await shot(page, 'speech-bubbles-floor.png')
      // Bot 私聊：从成员列表进 Alice 的聊天，仍是房间级视图但不出叠层
      await enterRoom(page)
      await expect(page.getByTestId('speech-bubble')).toHaveCount(4)
      // 【适配理由：electron-office-fullscreen-scene 起成员列表在聊天对话框的「成员」页签里，先切页签再点成员名；进入私聊的意图不变】
      await page.getByTestId('chat-dialog-tab-members').click()
      await page.locator('.pixel-floor__members button').first().click()
      await expect(page.getByTestId('crumb-room')).toContainText('Alice')
      await expect(page.getByTestId('speech-bubble')).toHaveCount(0)
      await expect(page.getByTestId('name-tag')).toHaveCount(0)
    } finally {
      await session.close()
      await fake.stop()
    }
  })

  test('气泡 ③ 叠层不拦截交互：指针事件为 none、不进 Tab 顺序，白板与小人热区照常可点，滚轮缩放与拖拽平移后气泡与名字标签随镜头更新且留在舞台内；气泡文本不进 localStorage / sessionStorage', async () => {
    const fake = new FakeDsh()
    await fake.start()
    const session = await onlineSession(fake, makeTeam('quiet'))
    try {
      const page = session.page
      await enterRoom(page)
      await expect(page.getByTestId('speech-bubble')).toHaveCount(4)
      await expect(page.getByTestId('name-tag')).toHaveCount(5)
      const stage = (await page.locator('.pixel-floor__stage').boundingBox()) as { x: number; y: number; width: number; height: number }
      expect(await overlays(page).evaluate((el) => getComputedStyle(el).pointerEvents)).toBe('none')
      expect(await bubble(page, 'bot-alice').evaluate((el) => getComputedStyle(el).pointerEvents)).toBe('none')
      await expect(page.locator('[data-testid="floor-overlays"] a, [data-testid="floor-overlays"] button, [data-testid="floor-overlays"] input, [data-testid="floor-overlays"] [tabindex]')).toHaveCount(0)
      // 既有热区照常可点：白板热区打开看板
      await page.locator('[data-testid="scene-hit-target"][data-hit-kind="whiteboard"]').click()
      await expect(page.getByTestId('room-objects-panel')).toBeVisible()
      await page.getByTestId('room-objects-close').click()
      await expect(page.getByTestId('room-objects-panel')).toBeHidden()
      // 开关房间对象面板会改变舞台尺寸并触发重新取景：回楼层再进房，镜头回到刚进房时的房间取景
      await page.getByTestId('crumb-overview').click()
      await expect(page.getByTestId('overview')).toBeVisible()
      await enterRoom(page)
      await expect(page.getByTestId('speech-bubble')).toHaveCount(4)
      const stageNow = (await page.locator('.pixel-floor__stage').boundingBox()) as Box
      const before = await geometryOf(page, 'bot-alice')
      expectPlaced(before)
      expectTagAligned(before)
      // 滚轮缩放两步（光标停在舞台中部）：镜头倍数变化，气泡与名字标签随镜头移动（气泡是固定字号的 DOM，尺寸不随镜头变），
      // 仍按放置侧贴着小人、留在舞台内
      await page.mouse.move(stageNow.x + stageNow.width / 2, stageNow.y + stageNow.height / 2)
      await page.keyboard.down('Control')
      await page.mouse.wheel(0, -120)
      await page.waitForTimeout(120)
      await page.mouse.wheel(0, -120)
      await page.keyboard.up('Control')
      const zoomed = await geometryOf(page, 'bot-alice')
      expectPlaced(zoomed)
      expectTagAligned(zoomed)
      expect(zoomed.k).toBeGreaterThan(before.k)
      expect(Math.abs(zoomed.bubble.x - before.bubble.x) + Math.abs(zoomed.bubble.y - before.bubble.y)).toBeGreaterThan(1)
      for (const box of [zoomed.bubble, zoomed.tag, zoomed.hit]) expect(inside(box, stageNow)).toBe(true)
      // 拖拽平移：从舞台下方的空白处起手（指针可能落在叠层元素上，叠层不接收指针事件，画布照常拖动）；
      // 放大后内容高过视口，镜头可上下平移；气泡与名字标签随镜头移动
      const sx = stageNow.x + stageNow.width / 2
      const sy = stageNow.y + stageNow.height - 24
      await page.mouse.move(sx, sy)
      await page.mouse.down()
      await page.mouse.move(sx, sy + 80, { steps: 8 })
      await page.mouse.up()
      await expect(page.getByTestId('floor-view')).toHaveAttribute('data-level', 'room')
      const panned = await geometryOf(page, 'bot-alice')
      expectPlaced(panned)
      expectTagAligned(panned)
      expect(panned.k).toBe(zoomed.k)
      // 名字标签不受视口钳制：它随镜头下移证明拖拽平移生效；气泡可能因贴一侧被钳在视口顶而钉在原处，只核仍贴合小人
      expect(panned.tag.y - zoomed.tag.y).toBeGreaterThan(4)
      expect(inside(panned.bubble, stageNow)).toBe(true)
      expect(inside(panned.tag, stageNow)).toBe(true)
      // 小人热区照常可点：进 Alice 的聊天后不再出叠层
      await hitOf(page, 'bot-alice').click()
      await expect(page.getByTestId('crumb-room')).toContainText('Alice')
      await expect(page.getByTestId('speech-bubble')).toHaveCount(0)
      // 隐私：两种存储的任何键值都不含气泡文本
      const stored = await storageText(page)
      for (const text of [TEXTS['room-said'], TEXTS['bot-said'], TEXTS.preview]) expect(stored).not.toContain(text)
    } finally {
      await session.close()
      await fake.stop()
    }
  })

  test('气泡 ④ English 模式：名字标签与气泡的可读名称为英文、可见界面文案无中文（气泡文本是数据不翻译）；quiet 下叠层 data-motion=static', async () => {
    const fake = new FakeDsh()
    await fake.start()
    const session = await onlineSession(fake, makeTeam('quiet'), { lang: 'en' })
    try {
      const page = session.page
      await enterRoom(page)
      await expect(page.getByTestId('speech-bubble')).toHaveCount(4)
      await expect(page.getByTestId('name-tag')).toHaveCount(5)
      await expect(overlays(page)).toHaveAttribute('data-motion', 'static')
      for (const id of MEMBERS) {
        const name = id.slice(4, 5).toUpperCase() + id.slice(5)
        await expect(tag(page, id)).toHaveAttribute('aria-label', `${name} (bot)`)
        if (id === 'bot-erin') continue // 不发言：没有气泡
        expect(await tag(page, id).textContent()).not.toMatch(/[\u4e00-\u9fff]/)
        // 气泡可读名称 = 界面文案 + 数据文本：去掉这段数据文本后的界面文案无中文
        const ownText = (await bubble(page, id).textContent()) ?? ''
        const label = (await bubble(page, id).getAttribute('aria-label')) ?? ''
        expect(label.replace(ownText, '')).not.toMatch(/[\u4e00-\u9fff]/)
      }
      await expect(bubble(page, 'bot-alice')).toHaveAttribute('aria-label', `Alice: ${TEXTS['room-said']}`)
      await expect(bubble(page, 'bot-dave')).toHaveAttribute('aria-label', 'Dave is speaking')
    } finally {
      await session.close()
      await fake.stop()
    }
  })

  test('气泡 ⑤ 正常动效：叠层 data-motion=normal，气泡与名字标签水平中心对齐（纵向跳动不影响）、不落在舞台左上角；镜头缩放后随镜头更新且留在舞台内', async () => {
    const fake = new FakeDsh()
    await fake.start()
    const session = await onlineSession(fake, makeTeam('normal'), { reduceMotion: false })
    try {
      const page = session.page
      await enterRoom(page)
      await expect(page.getByTestId('speech-bubble')).toHaveCount(4)
      await expect(overlays(page)).toHaveAttribute('data-motion', 'normal')
      // 等动画运行一段再采样：跳动只改纵向，水平中心线不受影响
      await page.waitForTimeout(300)
      const stage = (await page.locator('.pixel-floor__stage').boundingBox()) as { x: number; y: number; width: number; height: number }
      const normal = await geometryOf(page, 'bot-alice')
      // 常规工位上的发言者：above 放置，气泡中心与名字标签中心水平差 ≤ 2 CSS px（纵向跳动不影响）
      expect(normal.side).toBe('above')
      expectPlaced(normal)
      expect(Math.abs(normal.bubble.x + normal.bubble.width / 2 - (normal.tag.x + normal.tag.width / 2))).toBeLessThanOrEqual(2)
      expectTagAligned(normal)
      // 不落在舞台左上角（锚点平移没有丢）、有宽度、留在舞台内
      expect(normal.bubble.width).toBeGreaterThan(0)
      expect(normal.bubble.x).toBeGreaterThan(stage.x + 8)
      expect(normal.bubble.y).toBeGreaterThan(stage.y + 2)
      expect(inside(normal.bubble, stage)).toBe(true)
      expect(inside(normal.tag, stage)).toBe(true)
      // 镜头缩放：气泡与名字标签的包围盒随镜头变化，仍对齐、仍在舞台内
      await page.mouse.move(stage.x + stage.width / 2, stage.y + stage.height / 2)
      await page.keyboard.down('Control')
      await page.mouse.wheel(0, -120)
      await page.keyboard.up('Control')
      const zoomed = await geometryOf(page, 'bot-alice')
      expectPlaced(zoomed)
      expectTagAligned(zoomed)
      expect(zoomed.k).not.toBe(normal.k)
      expect(inside(zoomed.bubble, stage)).toBe(true)
      expect(inside(zoomed.tag, stage)).toBe(true)
      await expect(page.getByTestId('speech-bubble')).toHaveCount(4)
    } finally {
      await session.close()
      await fake.stop()
    }
  })
})
