import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { FakeDsh, VALID_TOKEN } from './fake-dsh'
import type { FakeTeam } from './fake-dsh'
import { seedPixelMode } from './pixel-mode'
import { installPixelDaylightClock } from './pixel-daylight-clock'

// 像素场景可点热区（electron-office-scene-hit-targets）：小镇全景（原楼层视图，pixel-town-map 两级导航）与房间内部的画布上方叠着透明、可聚焦的原生按钮热区。
// 真实 Chromium/Electron 里核对：点房间热区进房、点小人热区开聊天并聚焦它的待处理卡、四类对象热区打开与侧栏按钮相同的面板；
// 只用键盘 Tab + Enter 完成同样的导航且焦点框可见；悬停时位图缓冲出现高亮框、光标是像素指针；从小人热区拖动超过阈值不导航、画面不变。
// 沿用 pixel-scene-furniture 的 Electron 启动方式与 FakeDsh：每个 test 独立临时 userData 与 FakeDsh，
// 在线会话经设置窗口保存带 token 的地址换取（不直接写含 token 的 config.json）；证据图仅在 DSH_HIT_EVIDENCE_AFTER 设置时落盘。
test.setTimeout(120_000)

const PIXEL_URL = 'app://local/pixel.html'
const EVIDENCE = process.env.DSH_HIT_EVIDENCE_AFTER

const bot = (id: string, name: string, sectionId: string | null): Record<string, unknown> => ({
  id,
  name,
  role: '',
  color: null,
  capabilities: [],
  sessionId: `s-${id}`,
  sectionId
})

// 夹具：sec-a「研发」两间房——「平台组」Alice 与 Bob 各有一张待处理的工具审批卡，「客服组」没有成员；Carol 住开放工位区。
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

interface Session {
  app: ElectronApplication
  page: Page
  close(): Promise<void>
}

/** 启动 Electron（独立临时 userData，按语言设 locale），返回像素页。 */
async function launchPixel(lang: 'zh' | 'en' = 'zh'): Promise<Session> {
  const userDataDir = mkdtempSync(join(tmpdir(), 'dsh-hit-ud-'))
  seedPixelMode(userDataDir)
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && key !== 'ELECTRON_RENDERER_URL') env[key] = value
  }
  env['XDG_CONFIG_HOME'] = userDataDir
  const locale = lang === 'zh' ? 'zh_CN.UTF-8' : 'en_US.UTF-8'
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
  // 昼夜与四季（electron-office-daylight）：像素断言前把页面时钟冻结到春季白天并 reload
  await installPixelDaylightClock(page!)
  return { app, page: page!, close }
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
  const session = await launchPixel(lang)
  await session.page.emulateMedia({ reducedMotion: 'reduce' })
  await goOnline(fake, session)
  return session
}

/** 等镜头过渡结束、画面静止（减少动态效果与 quiet 下不播过渡，仍等一会儿让位图落定）。 */
async function settle(page: Page): Promise<void> {
  await expect(page.locator('[data-testid="town-canvas"], [data-testid="floor-canvas"]').first()).toBeVisible()
  await page.waitForTimeout(400)
}

/** 小镇全景：在线后默认就在全景（【适配理由】楼层视图取消，不再「先进房间再点楼层面包屑回退」）；等画面静止。 */
async function toFloorView(page: Page): Promise<void> {
  await expect(page.getByTestId('overview')).toBeVisible()
  await expect(page.getByTestId('town-canvas')).toBeVisible()
  await settle(page)
}

const hit = (page: Page, kind: string, id?: string) => page.locator(`[data-testid="scene-hit-target"][data-hit-kind="${kind}"]${id === undefined ? '' : `[data-target-id="${id}"]`}`)

/** 场景画布位图的指纹（逐字节散列）：悬停高亮出现、消失与拖拽前后都拿它对比。 */
async function canvasDigest(page: Page): Promise<string> {
  return page.evaluate(() => {
    const canvas = document.querySelector('[data-testid="town-canvas"], [data-testid="floor-canvas"]') as HTMLCanvasElement
    const ctx = canvas.getContext('2d') as CanvasRenderingContext2D
    const { width, height } = canvas
    const data = ctx.getImageData(0, 0, width, height).data
    let h = 2166136261
    for (let i = 0; i < data.length; i++) {
      h ^= data[i] as number
      h = Math.imul(h, 16777619) >>> 0
    }
    return `${width}x${height}:${h.toString(16)}`
  })
}

/** 当前焦点元素的关键信息。 */
function focused(page: Page): Promise<{ testid: string | null; kind: string | null; id: string | null; label: string | null; outline: string; outlineWidth: string }> {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null
    const style = el === null ? null : getComputedStyle(el)
    return {
      testid: el?.dataset.testid ?? null,
      kind: el?.dataset.hitKind ?? null,
      id: el?.dataset.targetId ?? null,
      label: el?.getAttribute('aria-label') ?? null,
      outline: style?.outlineStyle ?? 'none',
      outlineWidth: style?.outlineWidth ?? '0px'
    }
  })
}

/** 只按 Tab，直到焦点落在场景热区上（最多 80 下）。 */
async function tabToHit(page: Page): Promise<void> {
  for (let i = 0; i < 80; i++) {
    await page.keyboard.press('Tab')
    if ((await focused(page)).testid === 'scene-hit-target') return
  }
  throw new Error('Tab 80 次也没有落到场景热区上')
}

async function shot(page: Page, name: string): Promise<void> {
  if (EVIDENCE !== undefined && EVIDENCE !== '') await page.screenshot({ path: join(EVIDENCE, name) })
}

test.describe('像素场景可点热区', () => {
  test('热区 ① 小镇全景点建筑热区进房；房间内点小人热区开聊天并聚焦它的待处理卡；四类对象热区逐个可点，打开与侧栏按钮相同的面板', async () => {
    const fake = new FakeDsh()
    await fake.start()
    try {
      const session = await onlineSession(fake, TEAM)
      const { page } = session
      try {
        await toFloorView(page)
        // 小镇全景：两栋建筑各一个热区，带可读名称；点「平台组」进入房间内部
        await expect(hit(page, 'room')).toHaveCount(2)
        await expect(hit(page, 'room', 'room-1')).toHaveAttribute('aria-label', '平台组，2 名成员')
        await hit(page, 'room', 'room-1').click()
        await expect(page.getByTestId('floor-view')).toHaveAttribute('data-level', 'room')
        await expect(page.getByTestId('crumb-room')).toHaveText('平台组')
        await settle(page)
        // 房间内部：Alice、Bob 两个小人热区加白板、便签墙、目标条、成员名牌四个对象热区
        await expect(page.locator('[data-testid="scene-hit-target"]')).toHaveCount(6)
        await expect(hit(page, 'bot', 'bot-alice')).toHaveAttribute('aria-label', 'Alice（Bot）')
        await hit(page, 'bot', 'bot-alice').click()
        await expect(page.getByTestId('crumb-room')).toHaveText('Alice')
        await expect(page.getByTestId('approval-ap-1')).toBeVisible()
        await expect(page.getByTestId('approval-ap-2')).toBeVisible()
        // 焦点落在 Alice 的首张待处理卡，不落在 Bob 的卡
        await expect.poll(() => focused(page).then((f) => f.testid)).toBe('approval-ap-1')
        expect(await page.evaluate(() => (document.activeElement as HTMLElement).dataset.botId)).toBe('bot-alice')
        // 回到小镇全景再进房：四类对象热区逐个可点（小人身体框不遮挡它们），打开与侧栏按钮相同的面板
        await page.getByTestId('crumb-overview').click()
        await expect(page.getByTestId('overview')).toBeVisible()
        await settle(page)
        await hit(page, 'room', 'room-1').click()
        await expect(page.getByTestId('floor-view')).toHaveAttribute('data-level', 'room')
        await settle(page)
        await hit(page, 'whiteboard').click()
        await expect(page.getByTestId('room-board-view')).toBeVisible()
        await hit(page, 'sticky-wall').click()
        await expect(page.getByTestId('room-todos-view')).toBeVisible()
        await expect(page.getByTestId('room-goal-view')).toHaveCount(0)
        await hit(page, 'goal-bar').click()
        await expect(page.getByTestId('room-goal-view')).toBeVisible()
        await hit(page, 'member-nameplate').click()
        await expect(page.getByTestId('room-members-view')).toBeVisible()
        await expect(page.getByTestId('room-members-view')).toContainText('Alice')
        await expect(page.getByTestId('room-members-view')).toContainText('Bob')
        // 既有入口仍在：侧栏三按钮与房间内成员列表
        for (const testid of ['open-board', 'open-todos', 'open-goal']) await expect(page.getByTestId(testid)).toBeVisible()
        // 【适配理由：electron-office-fullscreen-scene 起房间对象面板是场景上方的居中浮层，关掉它再操作对话框；
        //  成员列表在聊天对话框的「成员」页签里，先切页签再断言；入口与成员名单仍在的意图不变】
        await page.keyboard.press('Escape')
        await expect(page.getByTestId('room-objects-panel')).toBeHidden()
        await page.getByTestId('chat-dialog-tab-members').click()
        await expect(page.locator('.pixel-floor__members')).toContainText('Alice')
      } finally {
        await session.close()
      }
    } finally {
      await fake.stop()
    }
  })

  test('热区 ② 只用键盘：Tab 到小镇全景的建筑热区按 Enter 进房，再 Tab 到小人与对象热区按 Enter 激活；焦点框可见、可读名称随语言切换，English 模式无中文', async () => {
    const fake = new FakeDsh()
    await fake.start()
    try {
      const session = await onlineSession(fake, TEAM)
      const { page } = session
      try {
        await toFloorView(page)
        await page.locator('[data-testid="crumb-overview"]').focus()
        await tabToHit(page)
        // 第一个热区是小镇全景左边的「平台组」：可聚焦、焦点框可见、可读名称是中文
        const first = await focused(page)
        expect(first).toMatchObject({ testid: 'scene-hit-target', kind: 'room', id: 'room-1', label: '平台组，2 名成员' })
        expect(first.outline).not.toBe('none')
        expect(first.outlineWidth).toBe('2px')
        await page.keyboard.press('Enter')
        await expect(page.getByTestId('floor-view')).toHaveAttribute('data-level', 'room')
        await expect(page.getByTestId('crumb-room')).toHaveText('平台组')
        await settle(page)
        // 房间内部 Tab 顺序按空间顺序（热区顶边 y 升序、再 x 升序）。
        // 【适配理由】electron-office-actor-interaction：Alice 与 Bob 都在等你处理，小人走到门口内侧的举手格——
        // Alice 取距门最近的 (9,6)，Bob 取下一个候选 (9,5)（在上一行）——不再站在工位上，于是排到顶行对象之后；
        // 顺序规则没变，只是小人的位置变了：白板、目标条、便签墙（顶行）→ Bob、Alice（举手格）→ 成员名牌（底行）。
        await page.locator('[data-testid="crumb-overview"]').focus()
        const order: string[] = []
        for (let i = 0; i < 6; i++) {
          await tabToHit(page)
          const f = await focused(page)
          order.push(`${f.kind}:${f.id}`)
          // 焦点框：2px 实线强调色轮廓
          expect(f.outline, `${f.kind}:${f.id}`).toBe('solid')
          expect(f.outlineWidth, `${f.kind}:${f.id}`).toBe('2px')
          if (f.kind === 'bot') {
            // 小人热区的可读名称随 id：Bob 在前、Alice 在后（见上方适配理由）
            expect(f.label).toBe(f.id === 'bot-bob' ? 'Bob（Bot）' : 'Alice（Bot）')
            // 证据图：房间内部的热区与焦点框
            if (f.id === 'bot-bob') await shot(page, 'hit-room-objects.png')
          }
        }
        expect(order).toEqual(['whiteboard:whiteboard', 'goal-bar:goal-bar', 'sticky-wall:sticky-wall', 'bot:bot-bob', 'bot:bot-alice', 'member-nameplate:member-nameplate'])
        // 焦点此刻在成员名牌热区上：Enter 打开成员页签
        await page.keyboard.press('Enter')
        await expect(page.getByTestId('room-members-view')).toBeVisible()
      } finally {
        await session.close()
      }
      // English：热区可读名称无中文
      const english = await onlineSession(fake, {
        ...TEAM,
        rooms: [
          { id: 'room-1', name: 'Platform', members: ['bot-alice', 'bot-bob'], admin: 'bot-alice', mode: 'admin', sectionId: 'sec-a' },
          { id: 'room-2', name: 'Support', members: [], admin: '', mode: 'admin', sectionId: 'sec-a' }
        ],
        sections: [{ id: 'sec-a', name: 'Engineering', collapsed: false }]
      } as unknown as FakeTeam, 'en')
      try {
        await toFloorView(english.page)
        await expect(hit(english.page, 'room', 'room-1')).toHaveAttribute('aria-label', 'Platform, 2 members')
        await hit(english.page, 'room', 'room-1').click()
        await expect(english.page.getByTestId('floor-view')).toHaveAttribute('data-level', 'room')
        await settle(english.page)
        const labels = await english.page.locator('[data-testid="scene-hit-target"]').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label') ?? ''))
        // 【适配理由】同上：等你处理的小人站在举手格上，热区按空间顺序排在顶行对象之后
        expect(labels).toEqual(['Whiteboard', 'Goal bar', 'Sticky wall', 'Bob (bot)', 'Alice (bot)', 'Member nameplate'])
      } finally {
        await english.close()
      }
    } finally {
      await fake.stop()
    }
  })

  test('热区 ③ 悬停房间热区：位图缓冲出现高亮框、光标为像素指针，移开后复原；从小人热区拖动超过阈值不触发导航，画面与场景不变', async () => {
    const fake = new FakeDsh()
    await fake.start()
    try {
      const session = await onlineSession(fake, TEAM)
      const { page } = session
      try {
        await toFloorView(page)
        // 鼠标先停在顶栏：画面上没有悬停高亮
        await page.mouse.move(600, 20)
        await settle(page)
        const plain = await canvasDigest(page)
        const room = hit(page, 'room', 'room-1')
        await room.hover()
        await settle(page)
        const lit = await canvasDigest(page)
        expect(lit).not.toBe(plain) // 悬停：位图缓冲里画出了高亮框
        expect(await room.evaluate((el) => getComputedStyle(el).cursor)).toContain('url(') // 像素指针
        // 证据图：小镇全景悬停建筑热区的高亮框
        await shot(page, 'hit-floor-hover.png')
        await page.mouse.move(600, 20)
        await settle(page)
        expect(await canvasDigest(page)).toBe(plain) // 移开：高亮消失，画面复原
        // 进房间：从小人热区中心拖动 20px 再释放——不进 Alice 的聊天，默认适配倍数下镜头钳住不动，画面逐字节不变
        await room.click()
        await expect(page.getByTestId('floor-view')).toHaveAttribute('data-level', 'room')
        await settle(page)
        await page.mouse.move(600, 20)
        await settle(page)
        const base = await canvasDigest(page)
        const alice = hit(page, 'bot', 'bot-alice')
        const box = await alice.boundingBox()
        expect(box).not.toBeNull()
        const cx = (box as { x: number; y: number; width: number; height: number }).x + (box as { width: number }).width / 2
        const cy = (box as { y: number }).y + (box as { height: number }).height / 2
        await page.mouse.move(cx, cy)
        await page.mouse.down()
        await page.mouse.move(cx + 20, cy + 10, { steps: 5 })
        await page.mouse.up()
        await settle(page)
        await expect(page.getByTestId('crumb-room')).toHaveText('平台组') // 仍停在房间内部，没有打开 Alice 的聊天
        await page.mouse.move(600, 20)
        await settle(page)
        expect(await canvasDigest(page)).toBe(base) // 小人位置与场景快照不变（no-manual-move）
        // 短按释放：click 照常触发，打开 Alice 的聊天
        await alice.click()
        await expect(page.getByTestId('crumb-room')).toHaveText('Alice')
      } finally {
        await session.close()
      }
    } finally {
      await fake.stop()
    }
  })
})
