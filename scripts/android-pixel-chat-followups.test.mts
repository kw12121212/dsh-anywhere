// @vitest-environment node
// fix-android-pixel-chat-followups：安卓像素聊天 UI 第二批的源码结构回归 + 对比度实算。
// 只读源码、文档与 testdata/design/tokens.json，不跑构建；焦点聚合的运行时表现要在模拟器上验，这里只锁写法。
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const appDir = join(repoRoot, 'android/app/src/main/kotlin/work/keepwriting/dshanywhere')
const paths = {
  dock: join(appDir, 'PendingDockViews.kt'),
  pixelTheme: join(appDir, 'PixelTheme.kt'),
  theme: join(appDir, 'ui/theme/Theme.kt'),
  botPage: join(appDir, 'BotChatPage.kt'),
  roomPage: join(appDir, 'RoomChatPage.kt'),
  docs: join(repoRoot, 'docs/pixel-office-must-disposition.md'),
  tokens: join(repoRoot, 'testdata/design/tokens.json'),
}
const read = (path: string): string => readFileSync(path, 'utf8').replaceAll('\r\n', '\n')

/** 更正前的错误说法：键盘弹起时上限其实通常仍由 cap 决定。 */
const STALE_CAP_CLAIM = '键盘弹起时仍取默认上限'

/** 去掉块注释与行注释：注释掉的代码不算实现。 */
const stripComments = (src: string): string => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1')

/** 只留注释文字并抹掉换行与 `*` / `//` 前缀：句子在注释里折行也能整句比对。 */
const commentText = (src: string): string =>
  [...src.matchAll(/\/\*[\s\S]*?\*\/|(?:^|\s)\/\/.*$/gm)].map((m) => m[0].replace(/^\s*(?:\/\*\*?|\*\/|\*|\/\/)\s?/gm, '').replaceAll('\n', '')).join('')

/** 从 openIdx（指向开符号）起做括号配对，返回含两端的整段。 */
function matching(src: string, openIdx: number, open: string, close: string): string {
  expect(src[openIdx], 'matching 必须指向开符号').toBe(open)
  let depth = 0
  for (let i = openIdx; i < src.length; i++) {
    if (src[i] === open) depth++
    else if (src[i] === close && --depth === 0) return src.slice(openIdx, i + 1)
  }
  throw new Error('括号不配对')
}

/** 找到唯一的 signature（以 `(` 结尾），返回参数表与紧随其后的 `{}` 块。 */
function callOf(src: string, signature: string): { params: string; body: string } {
  const at = src.indexOf(signature)
  expect(at, `找不到 ${signature}`).toBeGreaterThan(-1)
  expect(src.indexOf(signature, at + 1), `${signature} 必须唯一`).toBe(-1)
  const open = at + signature.length - 1
  const params = matching(src, open, '(', ')')
  const bodyAt = src.indexOf('{', open + params.length)
  expect(src.slice(open + params.length, bodyAt).trim(), `${signature} 之后要紧跟代码块`).toBe('')
  return { params, body: matching(src, bodyAt, '{', '}') }
}

// ---- WCAG 对比度实算 ----
const hex = (h: string): number[] => [1, 3, 5].map((i) => Number.parseInt(h.slice(i, i + 2), 16))
const luminance = (h: string): number => {
  const [r, g, b] = hex(h).map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)) as [number, number, number]
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a: string, b: string): number => {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y) as [number, number]
  return (high + 0.05) / (low + 0.05)
}
/** Compose `Color.copy(alpha)` 在背景上的合成结果。 */
const blend = (fg: string, bg: string, alpha: number): string => {
  const g = hex(bg)
  return `#${hex(fg).map((v, i) => Math.round(alpha * v + (1 - alpha) * g[i]!).toString(16).padStart(2, '0')).join('')}`
}

describe('安卓像素聊天 UI 第二批（fix-android-pixel-chat-followups）', () => {
  it('pending-dock-focus-floor：焦点在待处理卡内时上限保底 120dp，失焦后仍让位给 cap', () => {
    const src = read(paths.dock)
    const dock = callOf(stripComments(src), 'fun DockArea(')
    const order = [
      'val defaultMaxHeight = with(density) { (availablePx * 0.5f).coerceAtLeast(120.dp.toPx()).toDp() }',
      'val cappedMaxHeight = if (maxHeightCap != null) minOf(defaultMaxHeight, maxHeightCap) else defaultMaxHeight',
      'var cardFocused by remember { mutableStateOf(false) }',
      'val maxHeight = if (cardFocused && maxHeightCap != null) cappedMaxHeight.coerceAtLeast(120.dp) else cappedMaxHeight',
    ].map((line) => {
      const at = dock.body.indexOf(line)
      expect(at, `DockArea 缺少：${line}`).toBeGreaterThan(-1)
      return at
    })
    expect(order, '先算默认上限，再取 cap，最后按焦点保底').toEqual([...order].sort((a, b) => a - b))
    expect(dock.body, '旧的单行限高不能留着').not.toContain('val maxHeight = if (maxHeightCap != null)')

    // onFocusChanged 只认 Surface 的参数表：挂到标题等子节点上就收不到文本框的焦点。
    // 必须用 hasFocus：得焦的是后代文本框，容器这里 isFocused 恒为 false。
    const surface = callOf(dock.body, 'Surface(')
    expect(surface.params, 'onFocusChanged 必须挂在 Surface 的 modifier 上').toContain('.onFocusChanged { cardFocused = it.hasFocus }')
    expect(surface.params, '容器自己不能成为焦点目标，否则没打字也会保底').not.toMatch(/\.focus(Target|Group|able)\(/)
    expect(surface.body, '限高用按焦点算出的 maxHeight').toContain('Modifier.heightIn(max = maxHeight)')

    const doc = commentText(src)
    expect(doc, 'KDoc 不能再写错误的上限说法').not.toContain(STALE_CAP_CLAIM)
    expect(doc).toContain('剩余高')
    expect(doc).toContain('保底 120dp')
  })

  it('pixel-hud-extended-colors：像素主题覆盖 LocalExtendedColors，按固定深色取值', () => {
    const theme = callOf(stripComments(read(paths.pixelTheme)), 'fun PixelHudTheme(')
    expect(theme.body).toContain('val extended = remember { ExtendedColors(dark = true, fallback = PixelHudColors.accent, onSurface = PixelHudColors.ink) }')
    expect(theme.body, '必须向像素子树提供这份扩展色').toContain('CompositionLocalProvider(LocalExtendedColors provides extended)')
    const provider = callOf(theme.body.replace('CompositionLocalProvider(LocalExtendedColors provides extended)', 'PROVIDER()'), 'PROVIDER(')
    expect(provider.body, 'MaterialTheme 必须包在 provider 里').toContain('MaterialTheme(')
    expect(theme.body.split('MaterialTheme(').length - 1, 'provider 之外不能另有 MaterialTheme').toBe(1)

    // 透明度从 Theme.kt 的定义里读，那边改了这里会跟着重算。
    const alphas = /val inkMuted: Color = onSurface\.copy\(alpha = if \(dark\) ([\d.]+)f else ([\d.]+)f\)/.exec(stripComments(read(paths.theme)))
    expect(alphas, 'Theme.kt 里找不到 inkMuted 的明暗透明度').not.toBeNull()
    const [darkAlpha, lightAlpha] = [Number(alphas![1]), Number(alphas![2])]
    const { scene } = (JSON.parse(read(paths.tokens)) as { pixel: { scene: { wall: { light: string }; outline: { ink: string } } } }).pixel
    const ratio = (alpha: number): number => contrast(blend(scene.wall.light, scene.outline.ink, alpha), scene.outline.ink)
    expect(ratio(darkAlpha), '像素 inkMuted 在卡片底上').toBeGreaterThanOrEqual(4.5)
    expect(ratio(lightAlpha), '浅色口径不达标，所以 dark 必须为 true').toBeLessThan(4.5)
  })

  it('pending-dock-cap-docs：两页注释与处置文档更正上限说法', () => {
    for (const [name, path] of [['BotChatPage', paths.botPage], ['RoomChatPage', paths.roomPage]] as const) {
      const doc = commentText(read(path))
      expect(doc, `${name}：不能再写错误的上限说法`).not.toContain(STALE_CAP_CLAIM)
      expect(doc, name).toContain('剩余高')
      expect(doc, name).toContain('保底 120dp')
    }
    // 按内容找旧行、断言新行紧跟其后，不锁绝对行号：这份文档上方还会继续增行。
    // 关键词只对新行断言：LocalExtendedColors、PixelHudTheme 在旧行里本来就有。
    const lines = read(paths.docs).split('\n')
    const old = lines.findIndex((line) => line.startsWith('|') && line.includes('fix-android-pixel-chat-ime-and-layout 追加'))
    expect(old, '找不到上一批的处置行').toBeGreaterThan(-1)
    expect(lines[old], '旧行保留原文').toContain(STALE_CAP_CLAIM)
    const row = lines[old + 1]!
    expect(row, '新行紧跟旧行，仍在同一张表里').toMatch(/^\|.*\|$/)
    for (const word of ['fix-android-pixel-chat-followups', '剩余高', '保底 120dp', 'LocalExtendedColors', 'PixelHudTheme']) {
      expect(row, `新行缺少：${word}`).toContain(word)
    }
  })
})
