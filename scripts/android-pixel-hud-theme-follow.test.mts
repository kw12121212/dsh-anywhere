// @vitest-environment node
// fix-android-pixel-hud-theme-follow：安卓像素 HUD 与面板跟随团队主题 / 强调色 / 本机明暗的源码结构回归 + 对比度实算。
// 只读源码、文档与 testdata/design/tokens.json，不跑构建；切换主题后的即时变化要在模拟器上验。
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const appDir = join(repoRoot, 'android/app/src/main/kotlin/work/keepwriting/dshanywhere')
const read = (path: string): string => readFileSync(path, 'utf8').replaceAll('\r\n', '\n')
/** 去掉块注释与行注释：注释掉的代码不算实现。 */
const stripComments = (src: string): string => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1')
const code = (name: string): string => stripComments(read(join(appDir, name)))
const count = (haystack: string, needle: string | RegExp): number =>
  typeof needle === 'string' ? haystack.split(needle).length - 1 : [...haystack.matchAll(needle)].length
const flat = (src: string): string => src.replace(/\s+/g, ' ')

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
/** 从 anchor（必须唯一，以 `(` 结尾）起的整个调用 / 参数表。 */
function call(src: string, anchor: string): string {
  expect(count(src, anchor), `${anchor} 必须唯一`).toBe(1)
  const at = src.indexOf(anchor)
  return anchor.slice(0, -1) + matching(src, at + anchor.length - 1, '(', ')')
}
/** 函数体（含花括号）：signature 必须唯一，以 `(` 结尾。 */
function funBody(src: string, signature: string): string {
  expect(count(src, signature), `${signature} 必须唯一`).toBe(1)
  const paren = src.indexOf(signature) + signature.length - 1
  const params = matching(src, paren, '(', ')')
  return matching(src, src.indexOf('{', paren + params.length), '{', '}')
}

const SCHEME = 'MaterialTheme.colorScheme.'
const SEMANTIC = 'AppColors().semantic.'

/** 10 个像素 Compose 文件各槽位的最少出现次数：漏替换、少一处或换成别的槽位都会少于这个数。 */
const SLOTS: Record<string, Record<string, number>> = {
  'PixelTownBoards.kt': {
    [`${SCHEME}onSurface`]: 8, [`${SCHEME}onSurfaceVariant`]: 16, [`${SCHEME}surfaceContainer`]: 4, [`${SCHEME}surfaceVariant`]: 1,
    [`${SCHEME}onPrimaryContainer`]: 3, [`${SEMANTIC}warning`]: 3, [`${SEMANTIC}success`]: 1,
  },
  'PixelTownGrowth.kt': { [`${SCHEME}onSurface`]: 7, [`${SCHEME}onSurfaceVariant`]: 8, [`${SEMANTIC}success`]: 1, [`${SEMANTIC}warning`]: 1 },
  'PixelFarmView.kt': { [`${SCHEME}onSurface`]: 6, [`${SCHEME}onSurfaceVariant`]: 4 },
  'PixelRoomDialog.kt': {
    [`${SCHEME}onSurface`]: 3, [`${SCHEME}onSurfaceVariant`]: 1, [`${SCHEME}surfaceContainer`]: 1, [`${SCHEME}surfaceVariant`]: 1,
    [`${SEMANTIC}warning`]: 1, [`${SEMANTIC}warningContainer`]: 1,
  },
  'PixelDailyNewsView.kt': { [`${SCHEME}onSurface`]: 4, [`${SCHEME}onSurfaceVariant`]: 4 },
  'PixelTownView.kt': {
    [`${SCHEME}onSurface`]: 1, [`${SCHEME}onSurfaceVariant`]: 4, [`${SEMANTIC}success`]: 1, [`${SEMANTIC}warning`]: 1, [`${SEMANTIC}warningContainer`]: 1,
  },
  'PixelInworldOverlay.kt': { [`${SCHEME}onSurface`]: 1, [`${SCHEME}surfaceContainer`]: 1 },
  'PixelChatPanel.kt': { [`${SCHEME}onSurface`]: 1, [`${SCHEME}surfaceVariant`]: 1 },
  'PixelOfficeScreen.kt': { [`${SCHEME}onSurface`]: 1, [`${SEMANTIC}warning`]: 1 },
  'PixelAvatarView.kt': { [`${SCHEME}onSurface`]: 1 },
}

// ---- WCAG 对比度实算 ----
type Rgb = [number, number, number]
const rgb = (h: string): Rgb => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as Rgb
const luminance = (c: Rgb): number => {
  const [r, g, b] = c.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)) as Rgb
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a: Rgb, b: Rgb): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number]
  return (hi + 0.05) / (lo + 0.05)
}
/** 半透明前景在实际表面上的合成色。 */
const over = (fg: Rgb, bg: Rgb, alpha: number): Rgb => fg.map((v, i) => Math.round(alpha * v + (1 - alpha) * bg[i]!)) as Rgb
/** 像素口径的强调色文字：同 PixelTheme.kt 的 pixelAccentInk。 */
const pixelAccentInk = (accent: Rgb): Rgb => ((luminance(accent) + 0.05) ** 2 > 1.05 * 0.05 ? [0, 0, 0] : [255, 255, 255])

type Mode = 'light' | 'dark'
interface Tokens {
  themes: Record<string, Record<Mode, Record<'bg' | 'bubble' | 'card' | 'text' | 'user' | 'userText' | 'accent', string>>>
  accents: ({ name: string } & Record<Mode, string>)[]
  semantic: Record<string, Record<Mode, { fg: string; container: string }>>
}

describe('安卓像素 HUD 与面板跟随团队主题（fix-android-pixel-hud-theme-follow）', () => {
  it('pixel-hud-no-fixed-palette：没有固定 HUD 色板；场景画布固定色常量保留', () => {
    const theme = read(join(appDir, 'PixelTheme.kt'))
    expect(theme, 'PixelTheme.kt 不再有固定色板').not.toMatch(/PixelHudColors|PixelColorScheme|darkColorScheme|lightColorScheme/)
    expect(stripComments(theme), '像素主题不取场景令牌').not.toContain('PixelTokens')
    const files = readdirSync(appDir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.kt'))
    expect(files.length, '扫描到全部 Kotlin 源码').toBeGreaterThan(50)
    for (const file of files) expect(read(join(appDir, file)), `${file} 不再引用固定色板`).not.toMatch(/PixelHudColors|PixelColorScheme/)
    // 场景画布固定色不随主题
    const base = read(join(appDir, 'ui/theme/Theme.kt'))
    expect(base).toContain('val PixelHudCanvasBackground: Color = Color(0xFF23222A)')
    expect(base).toContain('val PixelHudCanvasOverlay: Color = Color(0xFF1F242D)')
    expect(base, '注释说明这是场景画布固定色').toContain('像素办公室场景画布固定色（HUD 已随主题')
    expect(base).not.toContain('像素办公室 HUD 固定色')
    const screen = code('PixelOfficeScreen.kt')
    expect(screen).toContain('background = PixelHudCanvasOverlay,')
    expect(screen).toContain('background: Color = PixelHudCanvasBackground,')
  })

  it('pixel-hud-theme-skin：PixelHudTheme 继承团队配色，只覆盖三个强调色文字槽位；弱化文字 0.7；面板取主题槽位；经典默认不变', () => {
    const src = code('PixelTheme.kt')
    const body = flat(funBody(src, 'fun PixelHudTheme('))
    expect(body, '配色来自外层主题').toContain('val inherited = MaterialTheme.colorScheme ')
    expect(body, '只覆盖三个强调色文字槽位').toContain(
      'val scheme = remember(inherited) { inherited.copy( onPrimary = pixelAccentInk(inherited.primary), onSecondary = pixelAccentInk(inherited.secondary), onTertiary = pixelAccentInk(inherited.tertiary) ) }',
    )
    expect(count(body, '.copy('), '没有第二处覆盖').toBe(1)
    const material = flat(call(funBody(src, 'fun PixelHudTheme('), 'MaterialTheme('))
    expect(material).toContain('colorScheme = scheme,')
    expect(material).toContain('shapes = PixelHudShapes,')
    expect(material).toContain('typography = PixelTypography(')
    // 强调色文字：黑白取对比度较高者
    const ink = flat(funBody(src, 'fun pixelAccentInk('))
    expect(ink).toContain('val l = color.luminance()')
    expect(ink).toContain('if ((l + 0.05f) * (l + 0.05f) > 1.05f * 0.05f) Color.Black else Color.White')
    // 像素子树的扩展色
    expect(body).toContain('val base = AppColors()')
    expect(body).toContain(
      'remember(scheme, base.dark) { ExtendedColors(dark = base.dark, fallback = scheme.primary, onSurface = scheme.onSurface, inkMutedAlpha = 0.7f) }',
    )
    expect(body, '提供给像素子树').toContain('LocalExtendedColors provides extended')
    // 面板皮肤
    expect(src, 'pixelPanel 在组合期取主题').toMatch(/@Composable\nfun Modifier\.pixelPanel\(borderWidth: Dp = 1\.dp\): Modifier = this\n/)
    const panel = src.slice(src.indexOf('fun Modifier.pixelPanel('), src.indexOf('fun PixelCard('))
    expect(panel).toContain(`.background(${SCHEME}surfaceVariant, RectangleShape)`)
    expect(panel).toContain(`.border(borderWidth, ${SCHEME}outline, RectangleShape)`)
    // 经典默认：不传 inkMutedAlpha 时仍是 0.56 / 0.52
    const base = code('ui/theme/Theme.kt')
    expect(base).toContain('inkMutedAlpha: Float? = null,')
    expect(base).toContain('val inkMuted: Color = onSurface.copy(alpha = inkMutedAlpha ?: if (dark) 0.56f else 0.52f)')
    expect(base, '经典 AppTheme 不传像素透明度').toContain('ExtendedColors(dark, colorScheme.primary, colorScheme.onSurface)')
  })

  it('pixel-hud-compose-colors：10 个像素 Compose 文件按槽位取色；选中态、警示容器、版本图标与烟花各取对应色', () => {
    for (const [file, slots] of Object.entries(SLOTS)) {
      const src = code(file)
      expect(src, `${file} 不写色值字面量`).not.toContain('Color(0x')
      for (const [slot, min] of Object.entries(slots)) {
        const hits = count(src, new RegExp(`${slot.replace(/[.()]/g, '\\$&')}\\b`, 'g'))
        expect(hits, `${file} 的 ${slot}`).toBeGreaterThanOrEqual(min)
      }
    }
    const boards = code('PixelTownBoards.kt')
    // 选中底是用户气泡色，文字必须配 onPrimaryContainer
    const day = flat(funBody(boards, 'private fun CalendarDayCellButton('))
    expect(day).toContain(`selected -> ${SCHEME}primaryContainer count > 0 -> ${SCHEME}surfaceContainer else -> ${SCHEME}surfaceVariant`)
    expect(day, '日期文字').toContain(`color = if (selected) ${SCHEME}onPrimaryContainer else if (count > 0) ${SEMANTIC}warning else ${SCHEME}onSurface )`)
    expect(day, '数量文字').toContain(`color = if (selected) ${SCHEME}onPrimaryContainer else ${SCHEME}onSurfaceVariant )`)
    const chip = flat(funBody(boards, 'private fun CalendarFilterChip('))
    expect(chip, '筛选片文字').toContain(`color = if (selected) ${SCHEME}onPrimaryContainer else ${SCHEME}onSurface,`)
    expect(flat(boards)).toContain(`color = if (selected) ${SCHEME}primaryContainer else ${SCHEME}surfaceContainer,`)
    // 收起把手与面板同底
    for (const file of ['PixelRoomDialog.kt', 'PixelChatPanel.kt']) {
      const src = code(file)
      expect(count(src, '.semantics { contentDescription = expandLabel }'), `${file} 只有一个收起把手`).toBe(1)
      const at = src.lastIndexOf('Surface(', src.indexOf('.semantics { contentDescription = expandLabel }'))
      expect(flat(matching(src, at + 'Surface('.length - 1, '(', ')')), `${file} 的收起把手`).toContain(`color = ${SCHEME}surfaceVariant,`)
    }
    // 警示底色
    const dock = flat(funBody(code('PixelRoomDialog.kt'), 'internal fun PixelRoomApprovalDock('))
    expect(dock, '审批停靠条').toContain(`color = ${SEMANTIC}warningContainer,`)
    expect(dock).toContain(`color = ${SEMANTIC}warning )`)
    const town = flat(code('PixelTownView.kt'))
    expect(town, '有人工作徽标').toContain(`color = ${SEMANTIC}success, container = ${SCHEME}surfaceContainerHighest`)
    expect(town, '等待处理徽标').toContain(`color = ${SEMANTIC}warning, container = ${SEMANTIC}warningContainer`)
    // 版本提示图标、气泡、房间内信息行、相邻提示
    const screen = code('PixelOfficeScreen.kt')
    expect(flat(screen), '版本提示图标').toContain(`R.string.version_mismatch_marker_desc), tint = ${SEMANTIC}warning )`)
    expect(funBody(screen, 'private fun PixelBubblePlate(')).toContain(`color = ${SCHEME}onSurface,`)
    expect(code('PixelInworldOverlay.kt')).toContain(`.background(${SCHEME}surfaceContainer)`)
    expect(funBody(code('PixelAvatarView.kt'), 'internal fun PixelAvatarPromptPlate(')).toContain(`color = ${SCHEME}onSurface,`)
    // 烟花与 Electron 的强调 / 成功 / 警示三色一致
    expect(code('PixelTownGrowth.kt'), '烟花').toContain(`listOf(${SCHEME}primary, ${SEMANTIC}success, ${SEMANTIC}warning)`)
  })

  it('pixel-hud-link-container：像素主题给链接底色，MarkdownText 每条链接路径都带上；经典界面默认没有', () => {
    const theme = code('PixelTheme.kt')
    expect(theme, '默认 null').toContain('val LocalPixelLinkBackground = staticCompositionLocalOf<Color?> { null }')
    expect(funBody(theme, 'fun PixelHudTheme(')).toContain('LocalPixelLinkBackground provides extended.semantic.linkContainer')
    const md = code('MarkdownText.kt')
    const inline = funBody(md, 'private fun InlineText(')
    expect(inline).toContain('val linkBackground = LocalPixelLinkBackground.current')
    expect(count(inline, 'linkColor, linkBackground, inlineCodeBg)'), '可点与不可点两条路径都传底色').toBe(2)
    expect(inline).toContain('linkAnnotation(url, linkColor, linkBackground)')
    const styled = 'SpanStyle(color = linkColor, background = linkBackground ?: Color.Unspecified)'
    expect(funBody(md, 'private fun linkAnnotation('), '可点链接的样式').toContain(styled)
    expect(count(md, styled), '链接样式三处').toBe(3)
    expect(count(md, 'SpanStyle(color = linkColor'), '没有不带底色的链接样式').toBe(3)
    expect(count(md, 'semantic.link'), '链接色只在 InlineText 一处取').toBe(1)
  })

  it('pixel-hud-theme-contrast：五个内置主题两档实算，正文、弱化文字、语义色、选中态、警示底与强调色文字都不低于 4.5:1', () => {
    const tokens = JSON.parse(read(join(repoRoot, 'testdata/design/tokens.json'))) as Tokens
    expect(Object.keys(tokens.themes).sort()).toEqual(['deepseek', 'fei', 'mono', 'moonlight', 'paper'])
    const atLeast = (fg: Rgb, bg: Rgb, what: string): void => {
      expect(contrast(fg, bg), what).toBeGreaterThanOrEqual(4.5)
    }
    for (const mode of ['light', 'dark'] as const) {
      for (const [id, modes] of Object.entries(tokens.themes)) {
        const t = modes[mode]
        const text = rgb(t.text)
        // teamColorScheme：surface = bg，surfaceContainer = card，surfaceVariant = bubble，primaryContainer = user
        for (const surface of ['bg', 'card', 'bubble'] as const) {
          const bg = rgb(t[surface])
          const at = `${id}.${mode} 在 ${surface}`
          atLeast(text, bg, `onSurface ${at}`)
          atLeast(over(text, bg, 0.7), bg, `onSurfaceVariant 与 inkMuted（同为 0.7）${at}`)
          for (const [name, pair] of Object.entries(tokens.semantic)) {
            // 链接在气泡底板上不达标，所以像素主题给它 linkContainer 底色
            if (name === 'link' && surface === 'bubble') continue
            atLeast(rgb(pair[mode].fg), bg, `${name} ${at}`)
          }
        }
        atLeast(rgb(t.userText), rgb(t.user), `用户气泡与选中态文字 ${id}.${mode}`)
        atLeast(text, rgb(tokens.semantic['warning']![mode].container), `警示底上的正文 ${id}.${mode}`)
        atLeast(pixelAccentInk(rgb(t.accent)), rgb(t.accent), `主题默认强调色上的文字 ${id}.${mode}`)
      }
      for (const [name, pair] of Object.entries(tokens.semantic)) {
        atLeast(rgb(pair[mode].fg), rgb(pair[mode].container), `${name} 在自己的容器上 ${mode}`)
      }
      for (const accent of tokens.accents) atLeast(pixelAccentInk(rgb(accent[mode])), rgb(accent[mode]), `强调色 ${accent.name}.${mode} 上的文字`)
    }
  })

  it('pixel-hud-docs：处置表在上一单的行后追加一行，更正「像素皮肤」旧说法并写明高对比度仍未收口；旧行保留', () => {
    const lines = read(join(repoRoot, 'docs/pixel-office-must-disposition.md')).split('\n')
    const old = lines.findIndex((l) => l.startsWith('| 待处理卡焦点保底与上限说法更正（fix-android-pixel-chat-followups 追加） |'))
    expect(old, '上一单的行保留').toBeGreaterThan(-1)
    expect(lines[old], '上一单的行原文保留').toContain('另立后续单让像素主题整体跟随团队主题 / 强调色 / 本机明暗')
    const row = lines[old + 1]!
    for (const part of [
      'fix-android-pixel-hud-theme-follow', 'PixelHudTheme', '团队主题', '强调色', '本机外观', 'PixelTokens', '场景', 'linkContainer', 'warningContainer', '无 delta',
      '更正第 300 行「像素皮肤」', '像素 HUD 已跟随主题', '场景 Canvas 色板仍固定', '经典界面默认配色不变', '系统高对比度回退在 Android 仍未收口',
    ]) expect(row, part).toContain(part)
    const skin = lines.filter((l) => l.startsWith('| 像素皮肤 |'))
    expect(skin.length, '旧的像素皮肤行保留').toBe(1)
    expect(skin[0]).toContain('像素配色全部取自共享设计令牌')
  })
})
