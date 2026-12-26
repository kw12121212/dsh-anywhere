import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * fix-android-chat-table-contrast 源码结构断言 + tokens 对比度实算：
 * 聊天 Markdown 表格的动作按钮（「复制表格」「展开」与展开弹窗里的两个 TextButton）不再直接用强调色，
 * 改用 readableAccentOn(强调色, 所在表面)：强调色压在该表面上已 ≥ 4.5 就原样返回，否则朝纯黑 / 纯白逐级取首个 ≥ 4.5 的中间色。
 * 只读 Kotlin 源码文本与 testdata/design/tokens.json，不编译、不渲染；实际观感要在模拟器 / 真机上看。
 * 对比度算法与 scripts/android-own-message-markdown-contrast.test.mts 相同（sRGB 线性化阈值 0.04045）；
 * Material 配色槽与 tokens 的对应取自 ui/theme/TeamColorScheme.kt（surface = bg、surfaceContainer = card、primaryContainer = user、primary = accent）。
 */
const KOT = 'android/app/src/main/kotlin/work/keepwriting/dshanywhere'
const read = (file: string) => readFileSync(resolve(process.cwd(), file), 'utf8')

/** 片段在 text 里恰好出现一次，返回其下标（防别处再放一份同样的片段来凑断言）。 */
function only(text: string, needle: string): number {
  const at = text.indexOf(needle)
  expect(at, `未找到 ${needle}`).toBeGreaterThanOrEqual(0)
  expect(text.indexOf(needle, at + 1), `${needle} 应恰好出现一次`).toBe(-1)
  return at
}

/** 从 open（一个左括号）起到与它配对的右括号，含两端；这些实参里的字符串没有不配对的括号。 */
function parenGroup(src: string, open: number): string {
  expect(src[open], `下标 ${open} 应是左括号`).toBe('(')
  let depth = 0
  for (let i = open; i < src.length; i++) {
    if (src[i] === '(') depth++
    else if (src[i] === ')') {
      depth--
      if (depth === 0) return src.slice(open, i + 1)
    }
  }
  throw new Error('括号未配对')
}

/** 从签名处起，到函数体的右花括号（形参表里的 lambda 缺省值先按括号配对越过）。 */
function funBody(src: string, signature: string): string {
  const at = only(src, signature)
  const openParen = at + signature.length - 1
  const afterParams = openParen + parenGroup(src, openParen).length
  const open = src.indexOf('{', afterParams)
  expect(open, `${signature} 后没有左花括号`).toBeGreaterThanOrEqual(0)
  let depth = 0
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}') {
      depth--
      if (depth === 0) return src.slice(at, i + 1)
    }
  }
  throw new Error(`花括号未配对 ${signature}`)
}

/** 从 open（一个左花括号）起到与它配对的右花括号，含两端。 */
function braceGroup(src: string, open: number): string {
  expect(src[open], `下标 ${open} 应是左花括号`).toBe('{')
  let depth = 0
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}') {
      depth--
      if (depth === 0) return src.slice(open, i + 1)
    }
  }
  throw new Error('花括号未配对')
}

/** 表达式函数（签名以 `{` 结尾、无 lambda 缺省值的形参表）：从签名处起到函数体的右花括号，含两端。 */
function plainFunBody(src: string, signature: string): string {
  const at = only(src, signature)
  return src.slice(at, at + signature.length - 1) + braceGroup(src, at + signature.length - 1)
}

/** text 里每次 `head(…)` 调用的实参表（含两端括号）。 */
function everyCall(text: string, head: string): string[] {
  const out: string[] = []
  let from = 0
  for (;;) {
    const i = text.indexOf(head, from)
    if (i < 0) return out
    const open = text.indexOf('(', i)
    expect(open, `${head} 后应有左括号`).toBeGreaterThanOrEqual(0)
    expect(open, `${head} 与左括号之间不应隔着别的字符`).toBeLessThan(i + head.length)
    out.push(parenGroup(text, open))
    from = open + 1
  }
}

/** 按「出现顺序」断言一组片段依次出现。 */
function inOrder(text: string, parts: string[], what: string): void {
  let from = 0
  for (const p of parts) {
    const i = text.indexOf(p, from)
    expect(i, `${what}：缺少或顺序不对「${p}」（应在前一片段之后）`).toBeGreaterThanOrEqual(0)
    from = i + p.length
  }
}

const count = (text: string, needle: string): number => text.split(needle).length - 1

describe('聊天 Markdown 表格动作按钮的可读强调色', () => {
  it('markdown-table-action-ink-guard：Theme.kt 给出 contrastOn / readableAccentOn，MdTable 的动作文字与弹窗按钮都用它', () => {
    const theme = read(`${KOT}/ui/theme/Theme.kt`)
    inOrder(theme, ['import androidx.compose.ui.graphics.Color', 'import androidx.compose.ui.graphics.lerp', 'import androidx.compose.ui.graphics.luminance'], 'Theme.kt 的 import')
    expect(theme, 'Theme.kt 应 import 同包的 pixelAccentInk').toContain('import work.keepwriting.dshanywhere.pixelAccentInk')

    const contrastOn = plainFunBody(theme, 'internal fun contrastOn(a: Color, b: Color): Float {')
    inOrder(contrastOn, ['val la = a.luminance()', 'val lb = b.luminance()', 'val hi = maxOf(la, lb)', 'val lo = minOf(la, lb)', 'return (hi + 0.05f) / (lo + 0.05f)'], 'contrastOn 内')

    const readable = plainFunBody(theme, 'internal fun readableAccentOn(accent: Color, surface: Color): Color {')
    inOrder(
      readable,
      [
        'if (contrastOn(accent, surface) >= 4.5f) return accent',
        'val target = pixelAccentInk(surface)',
        'for (step in 1..20) {',
        'val candidate = lerp(accent, target, step / 20f)',
        'if (contrastOn(candidate, surface) >= 4.5f) return candidate',
        'return target',
      ],
      'readableAccentOn 内',
    )
    expect(readable.endsWith('return target\n}'), 'readableAccentOn 应以兜底 return target 结尾').toBe(true)
    expect(count(readable, '>= 4.5f'), 'readableAccentOn 的阈值 4.5f 应恰好两处（初判与逐步判定）').toBe(2)

    const src = read(`${KOT}/MarkdownText.kt`)
    expect(src, 'MarkdownText.kt 应 import readableAccentOn').toContain('import work.keepwriting.dshanywhere.ui.theme.readableAccentOn')
    expect(src, 'MarkdownText.kt 应 import ButtonDefaults').toContain('import androidx.compose.material3.ButtonDefaults')
    const call = 'is MdBlock.Table -> MdTable('
    expect(parenGroup(src, only(src, call) + call.length - 1), 'MdTable 调用应传 surface = surface').toBe('(block, onOpenLink, onCopyBlock, surface = surface)')

    const tableSig = 'private fun MdTable('
    const tableOpen = only(src, tableSig) + tableSig.length - 1
    expect(parenGroup(src, tableOpen), 'MdTable 签名应带 surface: Color').toBe('(table: MdBlock.Table, onOpenLink: ((String, Boolean) -> Unit)?, onCopy: ((String) -> Unit)?, surface: Color)')
    const table = funBody(src, tableSig)
    inOrder(
      table,
      [
        'val colors = AppColors()',
        'val actionInk = readableAccentOn(MaterialTheme.colorScheme.primary, surface)',
        'val dialogInk = readableAccentOn(MaterialTheme.colorScheme.primary, MaterialTheme.colorScheme.surface)',
        'tr("复制表格", "Copy table")',
        'tr("展开", "Expand")',
      ],
      'MdTable 内',
    )
    // 「复制表格」「展开」两处动作文字着 actionInk。
    for (const label of ['tr("复制表格", "Copy table")', 'tr("展开", "Expand")']) {
      // 「复制表格」在弹窗按钮里还会再出现一次，这里只看动作行里首次出现的那处 Text。
      const at = table.indexOf(label)
      expect(at, `MdTable 内应有 ${label}`).toBeGreaterThanOrEqual(0)
      const text = parenGroup(table, table.lastIndexOf('Text(', at) + 'Text('.length - 1)
      expect(text, `${label} 所在 Text 应着 actionInk`).toContain('color = actionInk')
    }
    expect(count(table, 'color = actionInk'), 'MdTable 内 color = actionInk 应恰好两处').toBe(2)
    expect(table, 'MdTable 不得再用 color = MaterialTheme.colorScheme.primary').not.toContain('color = MaterialTheme.colorScheme.primary')
    // 展开弹窗的两个 TextButton 都带可读内容色，按钮结构与回调不动。
    const buttons = everyCall(table, 'TextButton(')
    expect(buttons, 'MdTable 内应恰有两个 TextButton(').toHaveLength(2)
    for (const args of buttons) expect(args, '每个 TextButton 都应带 colors = ButtonDefaults.textButtonColors(contentColor = dialogInk)').toContain('colors = ButtonDefaults.textButtonColors(contentColor = dialogInk)')
    expect(buttons[0], '复制表格按钮的回调不动').toContain('onCopy(work.keepwriting.core.MarkdownParse.tsv(table))')
    expect(buttons[1], '关闭按钮的回调不动').toContain('onClick = { expanded = false }')
    expect(count(table, 'contentColor = dialogInk'), 'MdTable 内 contentColor = dialogInk 应恰好两处').toBe(2)
    expect(count(src, 'color = MaterialTheme.colorScheme.primary'), 'MarkdownText.kt 内 color = MaterialTheme.colorScheme.primary 应恰 0 处').toBe(0)
    expect(count(src, 'readableAccentOn('), 'MarkdownText.kt 内 readableAccentOn( 应恰好两处（actionInk / dialogInk）').toBe(2)
  })

  it('markdown-table-action-contrast-tokens：10 主题明暗 × 四种表面可读强调色全部 ≥ 4.5；旧强调色压自己气泡 8 档 < 4.5、mono 两档 ≈ 1.00', () => {
    type Rgb = [number, number, number]
    type Mode = 'light' | 'dark'
    interface Tokens {
      themes: Record<string, Record<Mode, Record<'bg' | 'bubble' | 'card' | 'text' | 'user' | 'accent', string>>>
    }
    const rgb = (h: string): Rgb => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as Rgb
    const channel = (v: number): number => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)
    const luminance = (c: Rgb): number => 0.2126 * channel(c[0]!) + 0.7152 * channel(c[1]!) + 0.0722 * channel(c[2]!)
    /** Theme.kt 的 contrastOn：两侧亮度取高 / 低后按 WCAG 求比。 */
    const contrastOn = (a: Rgb, b: Rgb): number => {
      const hi = Math.max(luminance(a), luminance(b))
      const lo = Math.min(luminance(a), luminance(b))
      return (hi + 0.05) / (lo + 0.05)
    }
    /** Color.lerp：逐通道线性插值，float 不取整。 */
    const lerp = (a: Rgb, b: Rgb, fraction: number): Rgb => a.map((v, i) => v + (b[i]! - v) * fraction) as Rgb
    /** pixelAccentInk（PixelTheme.kt）：按亮度在纯黑 / 纯白里取对比度更高者。 */
    const BLACK: Rgb = [0, 0, 0]
    const WHITE: Rgb = [255, 255, 255]
    const accentInk = (bg: Rgb): Rgb => ((luminance(bg) + 0.05) ** 2 > 1.05 * 0.05 ? BLACK : WHITE)
    /** Theme.kt 的 readableAccentOn 的镜像：已达标原样返回；否则朝纯黑 / 纯白 20 步取首个 ≥ 4.5 的中间色，兜底纯黑 / 白。 */
    const readableAccentOn = (accent: Rgb, surface: Rgb): Rgb => {
      if (contrastOn(accent, surface) >= 4.5) return accent
      const target = accentInk(surface)
      for (let step = 1; step <= 20; step++) {
        const candidate = lerp(accent, target, step / 20)
        if (contrastOn(candidate, surface) >= 4.5) return candidate
      }
      return target
    }
    // 公式自检（WCAG 已知答案）：白对黑 21:1；#767676 对白约 4.54:1（AA 达标的最浅灰）。
    expect(contrastOn(WHITE, BLACK)).toBeCloseTo(21, 0)
    expect(contrastOn([0x76, 0x76, 0x76], WHITE)).toBeCloseTo(4.54, 1)
    // 镜像自检：恰好达标时不动强调色；黑压白上不达标时一步到位应落在首个 ≥ 4.5 的中间色而非直接换成纯黑。
    const justEnough: Rgb = [0x76, 0x76, 0x76]
    expect(readableAccentOn(justEnough, WHITE)).toBe(justEnough)
    const stepped = readableAccentOn(BLACK, [0x11, 0x11, 0x11])
    expect(stepped, '黑压近黑底应被换成可读的中间色').not.toEqual(BLACK)
    expect(contrastOn(stepped, [0x11, 0x11, 0x11])).toBeGreaterThanOrEqual(4.5)

    const BUILT_IN_THEMES = ['deepseek', 'fei', 'mono', 'moonlight', 'paper']
    const tokens = JSON.parse(read('testdata/design/tokens.json')) as Tokens
    const names = Object.keys(tokens.themes).sort()
    for (const name of BUILT_IN_THEMES) expect(names, `内置主题 ${name} 应在 tokens.themes 里`).toContain(name)

    const fresh: string[] = []
    const oldOnUser: string[] = []
    const unchanged: string[] = []
    for (const id of names) {
      for (const mode of ['light', 'dark'] as Mode[]) {
        const slot = tokens.themes[id]![mode]!
        const accent = rgb(slot.accent)
        const user = rgb(slot.user)
        const tag = `${id}/${mode}`
        // 自己气泡（primaryContainer = user）与 bot 可能落在的三种表面（card、bubble、bg）。
        const surfaces: [string, Rgb][] = [['user', user], ['card', rgb(slot.card)], ['bubble', rgb(slot.bubble)], ['bg', rgb(slot.bg)]]
        for (const [surfaceName, surface] of surfaces) {
          const ink = readableAccentOn(accent, surface)
          const now = contrastOn(ink, surface)
          fresh.push(`${tag}:${surfaceName}=${now.toFixed(2)}`)
          expect(now, `${tag} ${surfaceName}：可读强调色应 ≥ 4.5（实算 ${now.toFixed(2)}）`).toBeGreaterThanOrEqual(4.5)
          expect(ink, `${tag} ${surfaceName}：结果是颜色三元组`).toHaveLength(3)
        }
        const legacy = contrastOn(accent, user)
        oldOnUser.push(`${tag}=${legacy.toFixed(2)}`)
        // 已达标的两档必须原样返回（同一个引用），不能悄悄换色。
        if ((id === 'deepseek' || id === 'paper') && mode === 'light') {
          expect(legacy, `${tag}：旧强调色压自己气泡本应已达标`).toBeGreaterThanOrEqual(4.5)
          expect(readableAccentOn(accent, user), `${tag}：已达标应原样返回强调色`).toBe(accent)
          unchanged.push(`${tag}=${legacy.toFixed(2)}`)
        }
      }
    }
    expect(fresh.length, '应覆盖每个主题明暗 × 四种表面').toBe(names.length * 2 * 4)
    const below = oldOnUser.filter((line) => Number(line.split('=')[1]) < 4.5)
    expect(below.length, `旧强调色压自己气泡应恰好 8 档 < 4.5（实算：${oldOnUser.join(' ')}）`).toBe(8)
    for (const mode of ['light', 'dark'] as Mode[]) {
      const mono = Number(oldOnUser.find((line) => line.startsWith(`mono/${mode}=`))!.split('=')[1])
      expect(Math.abs(mono - 1), `mono ${mode}：强调色与自己气泡同色，旧值应 ≈ 1.00（实算 ${mono.toFixed(2)}）`).toBeLessThanOrEqual(0.02)
    }
    expect(unchanged, '已达标原样返回的档数').toHaveLength(2)
  })
})
