import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import sharp from 'sharp'
import { FakeDsh, VALID_TOKEN } from './fake-dsh'
import { seedPixelMode } from './pixel-mode'

// 像素页入库字体（electron-office-pixel-font）：字体加载、四档设备像素比与中英双语清晰、缺字回退与对比度、设备像素比变化重算。
// 每个 test 用独立临时 userData 与 FakeDsh；在线会话按既有 shellOnline 同一路径经设置窗口换取（不写带 token 的 config.json，
// loadConfig 会剥掉 token，直接启动只会 401 停在 auth-expired）。两种语言都显式设置 LANG/LC_ALL（本机默认 LANG 是 C.UTF-8）。
// 字号：倍数 N = max(1, round(dpr))，正文 12N 设备像素、标题 2 倍档 24N（DPR 1/1.25/1.5/2 下正文 CSS 12/9.6/16/12 像素）。
// 清晰度：--disable-lcd-text 关闭次像素彩边后，12 设备像素整数倍的字号截图只应有前景与背景两色。
test.setTimeout(120_000) // 测试①要启动 8 次 Electron（2 种语言 × 4 档设备像素比），默认 60 秒不够

const PIXEL_URL = 'app://local/pixel.html'
const FAMILY = 'Fusion Pixel 12px Prop zh-Hans'
const BACKGROUND = '#06070f' // 像素页底色（:root background-color）
const FOREGROUND = '#e6e6e6' // 像素页默认文字色（:root color）
const DPRS = [1, 1.25, 1.5, 2] as const
const DPR_TAG: Record<number, string> = { 1: '1', 1.25: '125', 1.5: '150', 2: '2' }
type Lang = 'zh' | 'en'
const LANG_ENV: Record<Lang, string> = { zh: 'zh_CN.UTF-8', en: 'en_US.UTF-8' }
const CJK = /[\u4e00-\u9fff]/

// 夹具团队：两个分组各一个房间。中文模式用中文团队，英文模式用全英文团队（分组、房间与 Bot 名称均为英文）。
const bot = (id: string, name: string, sectionId: string | null): Record<string, unknown> => ({
  id,
  name,
  role: '',
  color: null,
  capabilities: [],
  sessionId: `s-${id}`,
  sectionId
})
const room = (id: string, name: string, member: string, sectionId: string): Record<string, unknown> => ({
  id,
  name,
  members: [member],
  admin: member,
  mode: 'admin',
  sectionId
})
const TEAM_ZH = {
  bots: [bot('bot-alice', 'Alice', 'sec-a'), bot('bot-bob', 'Bob', null)],
  sections: [
    { id: 'sec-a', name: '研发', collapsed: false },
    { id: 'sec-b', name: '运营', collapsed: false }
  ],
  rooms: [room('room-1', '平台组', 'bot-alice', 'sec-a'), room('room-2', '客服组', 'bot-bob', 'sec-b')],
  agents: []
}
const TEAM_EN = {
  bots: [bot('bot-alice', 'Alice', 'sec-a'), bot('bot-bob', 'Bob', null)],
  sections: [
    { id: 'sec-a', name: 'Engineering', collapsed: false },
    { id: 'sec-b', name: 'Operations', collapsed: false }
  ],
  rooms: [room('room-1', 'Platform', 'bot-alice', 'sec-a'), room('room-2', 'Support', 'bot-bob', 'sec-b')],
  agents: []
}

interface Session {
  app: ElectronApplication
  page: Page
  close(): Promise<void>
}

/** 按语言与目标设备像素比启动 Electron 并到达在线总览（经设置页保存带 token 的地址换取会话），等字体加载完成。 */
async function openOnline(fake: FakeDsh, lang: Lang, dpr: number): Promise<Session> {
  const userDataDir = mkdtempSync(join(tmpdir(), 'dsh-font-ud-'))
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && key !== 'ELECTRON_RENDERER_URL') env[key] = value
  }
  env['XDG_CONFIG_HOME'] = userDataDir
  env['LANG'] = LANG_ENV[lang]
  env['LC_ALL'] = LANG_ENV[lang]
  seedPixelMode(userDataDir)
  const app = await electron.launch({
    args: ['.', `--user-data-dir=${userDataDir}`, `--force-device-scale-factor=${dpr}`, '--disable-lcd-text'],
    env,
    timeout: 30_000
  })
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
  // 在线：与既有用例同一方式——经设置页保存带 token 的地址，由主进程换取会话
  await page!.locator('button').first().click()
  let settings: Page | undefined
  await expect
    .poll(() => {
      settings = app.windows().find((p) => p.url().includes('view=settings'))
      return settings !== undefined
    })
    .toBe(true)
  await settings!.locator('#settings-url').fill(`${fake.baseURL}?token=${VALID_TOKEN}`)
  await settings!.locator('#save').click()
  await expect(page!.getByTestId('connection-status')).toHaveAttribute('data-status', 'online', { timeout: 15000 })
  await expect(page!.getByTestId('overview')).toBeVisible()
  await page!.evaluate(async () => {
    await document.fonts.ready
  })
  return { app, page: page!, close }
}

interface FontProbe {
  dpr: number
  families: string[]
  faces: Array<{ family: string; status: string }>
  bodySize: number
  titleSize: number | null
}

/** 读页面的字体事实：设备像素比、body 字体栈（归一化去引号）、已登记 FontFace 的状态、正文与楼层标题的 computed 字号。 */
const probeFonts = (page: Page): Promise<FontProbe> =>
  page.evaluate(() => {
    const normalize = (value: string): string[] => value.split(',').map((item) => item.trim().replace(/^['"]|['"]$/g, ''))
    const body = getComputedStyle(document.body)
    const title = document.querySelector('.pixel-overview__floor h2')
    return {
      dpr: window.devicePixelRatio,
      families: normalize(body.fontFamily),
      faces: [...document.fonts].map((face) => ({ family: face.family.replace(/['"]/g, ''), status: face.status })),
      bodySize: parseFloat(body.fontSize),
      titleSize: title === null ? null : parseFloat(getComputedStyle(title).fontSize)
    }
  })

/** 截图逐像素统计：颜色数与偏离页面底色的像素数。 */
async function pixelStats(png: Buffer): Promise<{ colors: number; offBackground: number }> {
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const colors = new Set<number>()
  let offBackground = 0
  for (let offset = 0; offset < data.length; offset += info.channels) {
    const r = data[offset]
    const g = data[offset + 1]
    const b = data[offset + 2]
    colors.add((r << 16) | (g << 8) | b)
    if (r !== 6 || g !== 7 || b !== 15) offBackground++
  }
  return { colors: colors.size, offBackground }
}

interface ContrastItem {
  selector: string
  visible: boolean
  ratio: number | null
}

/** 代表元素文字色与最近不透明祖先背景色的 WCAG 对比度（透明背景沿祖先向上找并按 alpha 混合）。 */
const contrastOf = (page: Page, selectors: string[]): Promise<ContrastItem[]> =>
  page.evaluate((list) => {
    type Rgba = [number, number, number, number]
    const parse = (css: string): Rgba => {
      const parts = css.match(/[\d.]+/g)?.map(Number) ?? [0, 0, 0, 1]
      return [parts[0], parts[1], parts[2], parts[3] ?? 1]
    }
    const luminance = (rgb: number[]): number => {
      const channel = (value: number): number => {
        const s = value / 255
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
      }
      return 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2])
    }
    const ratio = (a: number[], b: number[]): number => {
      const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x)
      return (high + 0.05) / (low + 0.05)
    }
    const over = (top: Rgba, bottom: number[]): number[] => [
      top[0] * top[3] + bottom[0] * (1 - top[3]),
      top[1] * top[3] + bottom[1] * (1 - top[3]),
      top[2] * top[3] + bottom[2] * (1 - top[3])
    ]
    const backgroundOf = (element: Element): number[] => {
      const layers: Rgba[] = []
      let node: Element | null = element
      while (node !== null) {
        const layer = parse(getComputedStyle(node).backgroundColor)
        layers.push(layer)
        if (layer[3] >= 1) break
        node = node.parentElement
      }
      const base = layers.pop() ?? [6, 7, 15, 1] // 文档根有不透明底色；取不到时按页面底色兜底
      let composed: number[] = [base[0], base[1], base[2]]
      for (const layer of layers.reverse()) composed = over(layer, composed)
      return composed
    }
    return list.map((selector) => {
      const element = document.querySelector(selector)
      if (element === null || element.getClientRects().length === 0) return { selector, visible: false, ratio: null }
      const background = backgroundOf(element)
      const text = over(parse(getComputedStyle(element).color), background)
      return { selector, visible: true, ratio: Math.round(ratio(text, background) * 100) / 100 }
    })
  }, selectors)

test.describe('像素页入库字体', () => {
  test('字体 ① 加载与四档设备像素比清晰：zh/en × DPR 1/1.25/1.5/2 下 computed 字体为入库字体、字号乘 DPR 为 12N 与 24N（N=max(1, round(dpr))，正文 CSS 12/9.6/16/12 像素）、代表文本截图只有前景与背景两色', async () => {
    const fake = new FakeDsh()
    await fake.start()
    try {
      const evidenceDir = process.env.DSH_FONT_EVIDENCE_AFTER
      for (const lang of ['zh', 'en'] as const) {
        fake.setTeam(lang === 'zh' ? TEAM_ZH : TEAM_EN)
        for (const dpr of DPRS) {
          const session = await openOnline(fake, lang, dpr)
          try {
            const probe = await probeFonts(session.page)
            const steps = Math.max(1, Math.round(dpr)) // 正文 12N、标题 24N 设备像素
            // 代表文本截图一律 .first() 取唯一：总览有多个楼层标题与房间格
            const nameShot = await session.page.locator('.pixel-overview__cell-name').first().screenshot()
            const titleShot = await session.page.locator('.pixel-overview__floor h2').first().screenshot()
            const nameStats = await pixelStats(nameShot)
            const titleStats = await pixelStats(titleShot)
            console.log(
              `${lang} dpr${dpr}: dpr=${probe.dpr} N=${steps} family="${probe.families[0]}" body=${probe.bodySize}px title=${probe.titleSize}px` +
                ` | cell-name ${nameShot.length}B colors=${nameStats.colors} | h2 ${titleShot.length}B colors=${titleStats.colors}`
            )
            expect(Math.abs(probe.dpr - dpr), `${lang} DPR ${dpr} 的 window.devicePixelRatio`).toBeLessThan(0.01)
            expect(probe.families[0], `${lang} DPR ${dpr} body 字体栈首项`).toBe(FAMILY)
            expect(probe.faces.some((face) => face.family === FAMILY && face.status === 'loaded'), `${lang} DPR ${dpr} 字体加载状态`).toBe(true)
            expect(Math.abs(probe.bodySize * probe.dpr - 12 * steps), `${lang} DPR ${dpr} 正文字号 × DPR（应为 12N）`).toBeLessThan(0.01)
            expect(probe.titleSize, `${lang} DPR ${dpr} 楼层标题存在`).not.toBeNull()
            expect(Math.abs((probe.titleSize ?? 0) * probe.dpr - 24 * steps), `${lang} DPR ${dpr} 标题字号 × DPR（应为 24N）`).toBeLessThan(0.01)
            expect(nameStats.colors, `${lang} DPR ${dpr} 正文 1 倍档（房间名）`).toBe(2)
            expect(titleStats.colors, `${lang} DPR ${dpr} 标题 2 倍档（楼层标题）`).toBe(2)

            const shellText = await session.page.locator('.pixel-shell').innerText()
            const cellNames = await session.page.locator('.pixel-overview__cell-name').allInnerTexts()
            if (lang === 'en') {
              expect(CJK.test(shellText), 'English 模式可见文案无未本地化中文').toBe(false)
              expect(cellNames, 'English 模式关键文案为英文').toContain('Platform')
            } else {
              expect(shellText, '中文模式含中文文案').toMatch(CJK)
              expect(cellNames.join(''), '中文模式房间名为中文').toContain('平台组')
            }
            if (evidenceDir !== undefined && evidenceDir !== '') {
              await session.page.locator('.pixel-overview').screenshot({ path: join(evidenceDir, `font-${lang}-dpr${DPR_TAG[dpr]}.png`) })
            }
          } finally {
            await session.close()
          }
        }
      }
    } finally {
      await fake.stop()
    }
  })

  test('字体 ② 缺字回退、DOM 文本与语义色对比度：字体栈回退系统字体、缺字渲染出可见像素、文字仍是 DOM 文本且代表元素对比度不低于 4.5', async () => {
    const fake = new FakeDsh()
    await fake.start()
    try {
      fake.setTeam(TEAM_ZH)
      // 让「平台组」亮等待处理角标，对比度抽样能覆盖角标
      fake.setLive({ work: { approvals: [{ id: 'ap-1', roomId: 'room-1', botId: 'bot-alice', tool: 'shell' }] } })
      const session = await openOnline(fake, 'zh', 1)
      try {
        // 字体栈回退：首项为入库字体，其后是系统字体族
        const stack = await session.page.evaluate(() => getComputedStyle(document.body).fontFamily.split(',').map((item) => item.trim().replace(/^['"]|['"]$/g, '')))
        expect(stack[0]).toBe(FAMILY)
        expect(stack.slice(1)).toContain('system-ui')

        // 缺字可见：插入一个继承 body 字体族的固定定位 span，文本含 emoji 与扩展区汉字（入库字体未覆盖）
        const bodyFamily = await session.page.evaluate(() => getComputedStyle(document.body).fontFamily)
        await session.page.evaluate(
          ({ family, background, foreground }) => {
            const probe = document.createElement('span')
            probe.id = 'font-fallback-probe'
            probe.textContent = '😀 𠀀'
            probe.style.cssText = `position:fixed;left:0;top:0;z-index:9999;padding:4px;background:${background};color:${foreground};font-family:${family};font-size:12px;line-height:1.5;`
            document.body.appendChild(probe)
          },
          { family: bodyFamily, background: BACKGROUND, foreground: FOREGROUND }
        )
        await session.page.evaluate(async () => {
          await document.fonts.ready
          await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
        })
        const fallback = await pixelStats(await session.page.locator('#font-fallback-probe').screenshot())
        console.log(`fallback probe: offBackground=${fallback.offBackground} colors=${fallback.colors}`)
        expect(fallback.offBackground, '缺字经系统字体回退后渲染出可见非背景像素').toBeGreaterThan(0)

        // 文字仍是 DOM 文本、可读名称不受影响：连接状态带可读名称且使用入库字体；房间格文字非空
        const status = session.page.getByTestId('connection-status')
        await expect(status).toBeVisible()
        const statusInfo = await status.evaluate((element) => ({
          label: element.getAttribute('aria-label') ?? '',
          family: getComputedStyle(element).fontFamily,
          text: element.textContent ?? ''
        }))
        expect(statusInfo.label, '连接状态的可读名称含状态名与标签').toMatch(/^[^:\s][^:]*:\s*\S/)
        expect(statusInfo.family.split(',')[0].trim().replace(/^['"]|['"]$/g, '')).toBe(FAMILY)
        const cellText = await session.page.locator('.pixel-overview__cell').first().textContent()
        expect(cellText?.trim().length ?? 0, '房间格是 DOM 文本').toBeGreaterThan(0)

        // 语义色对比度：面包屑、房间格与（可见时的）等待处理角标，文字色对最近不透明背景不低于 4.5
        const report = await contrastOf(session.page, ['.pixel-shell__crumb', '.pixel-overview__cell', '.pixel-overview__badge'])
        console.log(`contrast: ${JSON.stringify(report)}`)
        const visible = report.filter((item) => item.visible)
        expect(visible.length).toBeGreaterThanOrEqual(2)
        expect(report.find((item) => item.selector === '.pixel-overview__badge')?.visible, '角标在有待处理项时可见').toBe(true)
        for (const item of visible) expect(item.ratio, item.selector).toBeGreaterThanOrEqual(4.5)
      } finally {
        await session.close()
      }
    } finally {
      await fake.stop()
    }
  })

  test('字体 ③ 设备像素比变化重算字号：DPR 1 下正文 12px；devicePixelRatio 变为 1.5 并 resize 后 --pixel-font-unit 为 16px，正文 16px（×1.5=24）、标题 32px（×1.5=48）', async () => {
    const fake = new FakeDsh()
    await fake.start()
    try {
      fake.setTeam(TEAM_ZH)
      const session = await openOnline(fake, 'zh', 1)
      try {
        await expect.poll(() => session.page.evaluate(() => getComputedStyle(document.body).fontSize)).toBe('12px')
        await session.page.evaluate(() => {
          Object.defineProperty(window, 'devicePixelRatio', { value: 1.5, configurable: true })
          window.dispatchEvent(new Event('resize'))
        })
        await expect.poll(() => session.page.evaluate(() => document.documentElement.style.getPropertyValue('--pixel-font-unit'))).toBe('16px')
        const sizes = await session.page.evaluate(() => ({
          body: parseFloat(getComputedStyle(document.body).fontSize),
          title: parseFloat(getComputedStyle(document.querySelector('.pixel-overview__floor h2') as Element).fontSize)
        }))
        expect(sizes.body).toBe(16)
        expect(Math.abs(sizes.body * 1.5 - 24)).toBeLessThan(0.01)
        expect(sizes.title).toBe(32)
        expect(Math.abs(sizes.title * 1.5 - 48)).toBeLessThan(0.01)
      } finally {
        await session.close()
      }
    } finally {
      await fake.stop()
    }
  })
})
