// HUD 主题令牌与换算（electron-office-hud-skin，design 决策 theme-tokens-embedded-locked、theme-resolution-fallback、contrast-surface-matrix）。
// 内嵌 testdata/design/tokens.json 的 themes / semantic / accents：渲染层不直接读 testdata，由 src/main/pixel-hud-tokens.test.ts 逐项锁定无漂移。
// 纯逻辑：不导入 node 模块、不直接读 document/window；运行期接线在 main.tsx。
// 色值统一为小写 #rrggbb；对比度按 WCAG 相对亮度计算。

/** 主题调色板：与 tokens.json themes.<id>.<mode> 的 7 个键一致。 */
export interface HudPalette {
  bg: string
  bubble: string
  card: string
  text: string
  user: string
  userText: string
  accent: string
}

export interface HudThemeModes {
  light: HudPalette
  dark: HudPalette
}

/** 解析后的完整调色板：7 个主题色、派生色（muted/border）、强调色及其墨色、5 组语义前景与容器色。 */
export interface HudResolvedPalette {
  bg: string
  panel: string
  card: string
  bubble: string
  text: string
  user: string
  userText: string
  accent: string
  accentInk: string
  muted: string
  border: string
  ok: string
  warn: string
  danger: string
  info: string
  link: string
  okContainer: string
  warnContainer: string
  dangerContainer: string
  infoContainer: string
  linkContainer: string
}

export interface ResolvedHudTheme {
  themeId: string
  mode: 'light' | 'dark'
  palette: HudResolvedPalette
}

export interface HudThemeInput {
  prefs?: { theme?: string | null; accent?: string | null; themes?: Record<string, unknown> } | null
  appearance?: 'system' | 'light' | 'dark'
  systemDark?: boolean
}

interface HudSemanticColor {
  fg: string
  container: string
}

const FALLBACK_THEME = 'deepseek'
const PALETTE_KEYS = ['bg', 'bubble', 'card', 'text', 'user', 'userText', 'accent'] as const
const HEX_PATTERN = /^#[0-9a-f]{6}$/

export const HUD_THEMES: Record<string, HudThemeModes> = {
  deepseek: {
    light: { bg: '#fcfcfc', bubble: '#eeeeee', card: '#ffffff', text: '#141414', user: '#070707', userText: '#fcfcfc', accent: '#4d6bfe' },
    dark: { bg: '#141414', bubble: '#262626', card: '#1f1f1f', text: '#f2f2f2', user: '#f2f2f2', userText: '#141414', accent: '#5b7bff' }
  },
  mono: {
    light: { bg: '#ffffff', bubble: '#f0f0f0', card: '#ffffff', text: '#0d0d0d', user: '#0d0d0d', userText: '#ffffff', accent: '#0d0d0d' },
    dark: { bg: '#0f0f0f', bubble: '#242424', card: '#1c1c1c', text: '#f4f4f4', user: '#f4f4f4', userText: '#0f0f0f', accent: '#f4f4f4' }
  },
  paper: {
    light: { bg: '#faf9f5', bubble: '#ebe7dc', card: '#ffffff', text: '#1f1e1b', user: '#2b2a26', userText: '#faf9f5', accent: '#d97757' },
    dark: { bg: '#1f1e1b', bubble: '#34322d', card: '#2a2925', text: '#f3f0e8', user: '#f3f0e8', userText: '#1f1e1b', accent: '#e08a6d' }
  },
  moonlight: {
    light: { bg: '#f7f9fc', bubble: '#e5ebf5', card: '#ffffff', text: '#121826', user: '#1e3a8a', userText: '#ffffff', accent: '#1e86ff' },
    dark: { bg: '#0b1020', bubble: '#1a2340', card: '#141c33', text: '#e8edf7', user: '#3b6fd8', userText: '#ffffff', accent: '#4f9dff' }
  },
  fei: {
    light: { bg: '#faf6ee', bubble: '#efe8db', card: '#fdfbf7', text: '#211f1b', user: '#e2eeec', userText: '#163f46', accent: '#1e8294' },
    dark: { bg: '#1d1c19', bubble: '#2d2b26', card: '#27251f', text: '#f2ede3', user: '#1f4a51', userText: '#e6f1f0', accent: '#3fa9ba' }
  }
}

export const HUD_SEMANTIC: Record<string, { light: HudSemanticColor; dark: HudSemanticColor }> = {
  success: { light: { fg: '#166534', container: '#dcfce7' }, dark: { fg: '#4ade80', container: '#143522' } },
  warning: { light: { fg: '#92400e', container: '#fef3c7' }, dark: { fg: '#fbbf24', container: '#3a280c' } },
  danger: { light: { fg: '#b91c1c', container: '#fee2e2' }, dark: { fg: '#f87171', container: '#3b1518' } },
  info: { light: { fg: '#1d4ed8', container: '#dbeafe' }, dark: { fg: '#60a5fa', container: '#162a4a' } },
  link: { light: { fg: '#2563eb', container: '#eff6ff' }, dark: { fg: '#7ca2ff', container: '#192647' } },
  diffAdd: { light: { fg: '#166534', container: '#dcfce7' }, dark: { fg: '#6ee7b7', container: '#123526' } },
  diffRemove: { light: { fg: '#991b1b', container: '#fee2e2' }, dark: { fg: '#fca5a5', container: '#3b1619' } }
}

export const HUD_ACCENTS: ReadonlyArray<{ name: string; light: string; dark: string }> = [
  { name: 'deepseek', light: '#4d6bfe', dark: '#6a84ff' },
  { name: 'charcoal', light: '#141416', dark: '#f1f2f4' },
  { name: 'graphite', light: '#2d2d2d', dark: '#d6d6da' },
  { name: 'rose', light: '#ec2f6b', dark: '#ff5a7a' },
  { name: 'sky', light: '#0aa8d6', dark: '#2ee6e0' },
  { name: 'tangerine', light: '#ff6900', dark: '#ff8a2e' },
  { name: 'cobalt', light: '#082dff', dark: '#5c78ff' }
]

function normalizeHex(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const hex = value.trim().toLowerCase()
  return HEX_PATTERN.test(hex) ? hex : null
}

function parseChannels(hex: string): number[] {
  return [1, 3, 5].map((offset) => parseInt(hex.slice(offset, offset + 2), 16))
}

function toHex(channels: number[]): string {
  return '#' + channels.map((value) => Math.round(value).toString(16).padStart(2, '0')).join('')
}

/** 相对亮度（WCAG）：sRGB 各通道先线性化再加权。 */
function luminance(hex: string): number {
  const linear = parseChannels(hex).map((value) => {
    const s = value / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]
}

/** WCAG 对比度：两色相对亮度之比（范围 1–21），与参数顺序无关。 */
export function contrastRatio(first: string, second: string): number {
  const high = luminance(first)
  const low = luminance(second)
  return (Math.max(high, low) + 0.05) / (Math.min(high, low) + 0.05)
}

/** 颜色混合：weight 为 first 的占比（0–1，越界钳制），结果为 #rrggbb。 */
export function mixHex(first: string, second: string, weight: number): string {
  const ratio = Math.min(1, Math.max(0, weight))
  const a = parseChannels(first)
  const b = parseChannels(second)
  return toHex(a.map((value, index) => value * ratio + b[index] * (1 - ratio)))
}

/** 强调色上的墨色：在纯黑与纯白中取与 accent 对比度更高者（相等取纯黑），保证可读。 */
export function accentInk(accent: string): string {
  return contrastRatio(accent, '#000000') >= contrastRatio(accent, '#ffffff') ? '#000000' : '#ffffff'
}

/** 9×9 像素九宫格边框 SVG 的 data URI（供 border-image，3×3 切片）：1 像素切角外框加四角点缀，不含外部资源。 */
export function hudFrameDataUri(borderColor: string): string {
  const color = normalizeHex(borderColor) ?? borderColor
  const pixels: Array<[number, number]> = []
  for (let x = 1; x <= 7; x++) pixels.push([x, 0], [x, 8])
  for (let y = 1; y <= 7; y++) pixels.push([0, y], [8, y])
  pixels.push([1, 1], [7, 1], [1, 7], [7, 7])
  const rects = pixels.map(([x, y]) => `<rect x='${x}' y='${y}' width='1' height='1'/>`).join('')
  const svg =
    `<svg xmlns='http://www.w3.org/2000/svg' width='9' height='9' viewBox='0 0 9 9' shape-rendering='crispEdges'>` +
    `<g fill='${color}'>${rects}</g></svg>`
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`
}

/** 解析自定义主题的某一模式：7 个键都是合法 #rrggbb 才返回归一化调色板，否则 null。 */
function resolveCustomPalette(source: unknown, mode: 'light' | 'dark'): HudPalette | null {
  if (typeof source !== 'object' || source === null) return null
  const palette = source as Record<string, Record<string, unknown>>
  const entry = palette[mode]
  if (typeof entry !== 'object' || entry === null) return null
  const resolved: Record<string, string> = {}
  for (const key of PALETTE_KEYS) {
    const hex = normalizeHex(entry[key])
    if (hex === null) return null
    resolved[key] = hex
  }
  return {
    bg: resolved.bg,
    bubble: resolved.bubble,
    card: resolved.card,
    text: resolved.text,
    user: resolved.user,
    userText: resolved.userText,
    accent: resolved.accent
  }
}

/** 把团队偏好、本机外观与系统明暗解析为完整主题：内置主题 → 合法的 my-* 自定义主题 → 回退 deepseek。 */
export function resolveHudTheme(input: HudThemeInput): ResolvedHudTheme {
  const appearance = input.appearance
  const mode: 'light' | 'dark' = appearance === 'light' || appearance === 'dark' ? appearance : input.systemDark ? 'dark' : 'light'
  const prefs = input.prefs
  const requested = typeof prefs?.theme === 'string' ? prefs.theme : null
  const builtin = requested !== null && Object.prototype.hasOwnProperty.call(HUD_THEMES, requested) ? HUD_THEMES[requested] : undefined
  let themeId = FALLBACK_THEME
  let base: HudPalette = HUD_THEMES[FALLBACK_THEME][mode]
  if (requested !== null && builtin !== undefined) {
    themeId = requested
    base = builtin[mode]
  } else if (requested !== null && requested.startsWith('my-') && typeof prefs?.themes === 'object' && prefs.themes !== null) {
    const custom = (prefs.themes as Record<string, unknown>)[requested]
    const light = resolveCustomPalette(custom, 'light')
    const dark = resolveCustomPalette(custom, 'dark')
    if (light !== null && dark !== null) {
      themeId = requested
      base = mode === 'dark' ? dark : light
    }
  }
  let accent = base.accent
  const accentPref = typeof prefs?.accent === 'string' ? prefs.accent : null
  const accentHex = accentPref !== null ? normalizeHex(accentPref) : null
  if (accentHex !== null) {
    accent = accentHex
  } else if (accentPref !== null) {
    const named = HUD_ACCENTS.find((item) => item.name === accentPref.toLowerCase())
    if (named !== undefined) accent = named[mode]
  }
  const semantic = (key: string): HudSemanticColor => HUD_SEMANTIC[key][mode]
  return {
    themeId,
    mode,
    palette: {
      bg: base.bg,
      panel: base.bubble,
      card: base.card,
      bubble: base.bubble,
      text: base.text,
      user: base.user,
      userText: base.userText,
      accent,
      accentInk: accentInk(accent),
      muted: mixHex(base.text, base.bg, 0.7),
      border: mixHex(base.text, base.card, 0.25),
      ok: semantic('success').fg,
      warn: semantic('warning').fg,
      danger: semantic('danger').fg,
      info: semantic('info').fg,
      link: semantic('link').fg,
      okContainer: semantic('success').container,
      warnContainer: semantic('warning').container,
      dangerContainer: semantic('danger').container,
      infoContainer: semantic('info').container,
      linkContainer: semantic('link').container
    }
  }
}

/** 最小结构文档接口：既接收真实 Document，也便于单测传桩对象，无需类型断言。 */
export interface HudThemeDocument {
  documentElement: {
    style: { setProperty(name: string, value: string): void }
    setAttribute(name: string, value: string): void
  }
}

/** 把主题调色板写成文档根的 --px-* 变量（含九宫格 --px-frame 与 color-scheme），并写 data-pixel-theme / data-pixel-mode。 */
export function applyHudTheme(doc: HudThemeDocument, theme: ResolvedHudTheme): void {
  const palette = theme.palette
  const vars: Record<string, string> = {
    '--px-bg': palette.bg,
    '--px-panel': palette.panel,
    '--px-card': palette.card,
    '--px-bubble': palette.bubble,
    '--px-text': palette.text,
    '--px-user': palette.user,
    '--px-user-text': palette.userText,
    '--px-accent': palette.accent,
    '--px-accent-ink': palette.accentInk,
    '--px-muted': palette.muted,
    '--px-border': palette.border,
    '--px-ok': palette.ok,
    '--px-warn': palette.warn,
    '--px-danger': palette.danger,
    '--px-info': palette.info,
    '--px-link': palette.link,
    '--px-ok-container': palette.okContainer,
    '--px-warn-container': palette.warnContainer,
    '--px-danger-container': palette.dangerContainer,
    '--px-info-container': palette.infoContainer,
    '--px-link-container': palette.linkContainer,
    '--px-frame': hudFrameDataUri(palette.border)
  }
  const root = doc.documentElement
  for (const [name, value] of Object.entries(vars)) root.style.setProperty(name, value)
  root.style.setProperty('color-scheme', theme.mode)
  root.setAttribute('data-pixel-theme', theme.themeId)
  root.setAttribute('data-pixel-mode', theme.mode)
}
