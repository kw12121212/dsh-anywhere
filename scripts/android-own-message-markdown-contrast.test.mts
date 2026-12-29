import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * fix-android-own-message-markdown-contrast 源码结构断言 + tokens 对比度实算：
 * 经典界面自己消息（用户气泡）里的 Markdown 列表标记与代码块标题改用气泡内容色 onPrimaryContainer，其余场景仍是 inkMuted。
 * 只读 Kotlin 源码文本与 testdata/design/tokens.json，不编译、不渲染；实际观感要在模拟器 / 真机上看。
 * 写法沿用 scripts/android-offline-queue-robustness.test.mts 的 read / funBody / inOrder（本文件自带一份，不改既有测试）；
 * 对比度算法与 scripts/android-pixel-hud-theme-follow.test.mts 相同（sRGB 线性化阈值 0.04045、同色空间合成半透明前景）。
 */
const KOT = 'android/app/src/main/kotlin/work/keepwriting/dshanywhere'
const read = (file: string) => readFileSync(resolve(process.cwd(), file), 'utf8')

/** 用户气泡里 Markdown 弱化色的取法：气泡底上是气泡内容色，其它场景（bot / flat）是 onSurfaceVariant（见 fix-android-chat-markdown-contrast）。 */
const MUTED_VAL = 'val markdownMuted = if (fromUser && !flat) MaterialTheme.colorScheme.onPrimaryContainer else MaterialTheme.colorScheme.onSurfaceVariant'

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

/**
 * 从签名处起，到函数体的右花括号。形参的缺省值里可能有 lambda（如 `onOpenMention: (String) -> Unit = {}`），
 * 所以先用括号配对越过形参表，再取与函数体左花括号配对的右花括号（函数体的字符串与注释里没有不配对的花括号）。
 */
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
  throw new Error(`括号未配对 ${signature}`)
}

/** 声明或调用的实参表（含两端括号）；decl 以左括号结尾。 */
function argsOf(src: string, decl: string, from = 0): string {
  const at = src.indexOf(decl, from)
  expect(at, `未找到 ${decl}`).toBeGreaterThanOrEqual(0)
  return parenGroup(src, at + decl.length - 1)
}

/** text 里每次 `head(…)` 调用的实参表；head 可以带 `(`，也可以只写到首个实参（如 `MarkdownText(markdown`）。 */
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

// ---- WCAG 对比度实算（同 scripts/android-pixel-hud-theme-follow.test.mts）----
type Rgb = [number, number, number]
type Mode = 'light' | 'dark'
interface Tokens {
  themes: Record<string, Record<Mode, Record<'bg' | 'bubble' | 'card' | 'text' | 'user' | 'userText' | 'accent', string>>>
}
const rgb = (h: string): Rgb => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as Rgb
const luminance = (c: Rgb): number => {
  const [r, g, b] = c.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)) as Rgb
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a: Rgb, b: Rgb): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number]
  return (hi + 0.05) / (lo + 0.05)
}
/** 半透明前景在实际表面上的合成色（ui/theme/Theme.kt 的 inkMuted 就是 onSurface.copy(alpha = …)）。 */
const over = (fg: Rgb, bg: Rgb, alpha: number): Rgb => fg.map((v, i) => Math.round(alpha * v + (1 - alpha) * bg[i]!)) as Rgb
/** 弱化墨色的透明度：深 0.56 / 浅 0.52（Theme.kt：inkMutedAlpha 的经典缺省值）。 */
const INK_MUTED_ALPHA: Record<Mode, number> = { light: 0.52, dark: 0.56 }
const BUILT_IN_THEMES = ['deepseek', 'fei', 'mono', 'moonlight', 'paper']

describe('自己消息气泡里 Markdown 列表标记 / 代码块标题的弱化色', () => {
  it('markdown-muted-threading：MarkdownText 增加 muted，列表标记与代码块标题只用 muted', () => {
    const src = read(`${KOT}/MarkdownText.kt`)
    expect(argsOf(src, 'fun MarkdownText('), 'MarkdownText 应有带缺省值的 muted 形参').toContain('muted: Color = AppColors().inkMuted')

    // 列表标记：形参接 muted，标记 Text 用 muted，函数体里不再出现 colors.inkMuted。
    const row = funBody(src, 'private fun ListItemRow(')
    expect(argsOf(row, 'private fun ListItemRow('), 'ListItemRow 应接 muted: Color').toContain('muted: Color')
    const marker = everyCall(row, 'Text(')
    expect(marker, 'ListItemRow 里应只有标记这一处 Text(').toHaveLength(1)
    expect(marker[0], '列表标记应着 muted').toContain('color = muted')
    expect(row, 'ListItemRow 不得再用 colors.inkMuted').not.toContain('colors.inkMuted')

    // 代码块标题：形参接 muted，「代码/Code」那次 Text 着 codeInk（按实际底色取黑 / 白，见 fix-android-chat-markdown-contrast），函数体里不再出现 colors.inkMuted。
    const code = funBody(src, 'private fun MdCodeBlock(')
    expect(argsOf(code, 'private fun MdCodeBlock('), 'MdCodeBlock 应接 muted: Color').toContain('muted: Color')
    const headerOpen = code.lastIndexOf('Text(', only(code, 'tr("代码", "Code")'))
    expect(headerOpen, '「代码/Code」标题前应有 Text(').toBeGreaterThanOrEqual(0)
    const header = parenGroup(code, headerOpen + 'Text('.length - 1)
    expect(header).toContain('tr("代码", "Code")')
    expect(header, '代码块标题应着 codeInk').toContain('color = codeInk')
    expect(code, 'MdCodeBlock 不得再用 color = colors.inkMuted').not.toContain('color = colors.inkMuted')

    // 四处调用都把 muted 传下去。
    for (const call of [
      'is MdBlock.Bullet -> ListItemRow(',
      'is MdBlock.Ordered -> ListItemRow(',
      'is MdBlock.Task -> ListItemRow(',
      'is MdBlock.Code -> MdCodeBlock(',
    ]) {
      const at = only(src, call)
      expect(parenGroup(src, at + call.length - 1), `${call} 应传 muted = muted`).toContain('muted = muted')
    }
  })

  it('bubble-uses-content-muted：两个气泡按 fromUser && !flat 选弱化色并透传；CollapsibleMessageBody 透传', () => {
    for (const [file, bubble] of [
      ['BotChatPage.kt', 'internal fun MessageBubble('],
      ['RoomChatPage.kt', 'private fun RoomMessageBubble('],
    ] as const) {
      const src = read(`${KOT}/${file}`)
      expect(src.split(MUTED_VAL).length - 1, `${file}：markdownMuted 只应定义一次`).toBe(1)
      const body = funBody(src, bubble)
      inOrder(body, ['val colors = AppColors()', MUTED_VAL], `${bubble} 内`)
      const collapsible = everyCall(body, 'CollapsibleMessageBody(')
      expect(collapsible, `${bubble} 内应只有一处 CollapsibleMessageBody(`).toHaveLength(1)
      expect(collapsible[0], `${bubble} 的 CollapsibleMessageBody 应传 muted = markdownMuted`).toContain('muted = markdownMuted')
      const direct = everyCall(body, 'MarkdownText(markdown')
      expect(direct, `${bubble} 内应只有一处 MarkdownText(markdown`).toHaveLength(1)
      expect(direct[0], `${bubble} 的 MarkdownText 应传 muted = markdownMuted`).toContain('muted = markdownMuted')
    }

    const col = read(`${KOT}/CollapsibleMessage.kt`)
    expect(argsOf(col, 'internal fun CollapsibleMessageBody('), 'CollapsibleMessageBody 应有带缺省值的 muted 形参').toContain('muted: Color = AppColors().inkMuted')
    const inner = everyCall(funBody(col, 'internal fun CollapsibleMessageBody('), 'MarkdownText(')
    expect(inner, 'CollapsibleMessageBody 内应有两处 MarkdownText(').toHaveLength(2)
    for (const args of inner) expect(args, 'CollapsibleMessageBody 内每处 MarkdownText 都应传 muted = muted').toContain('muted = muted')
  })

  it('user-muted-contrast-tokens：全部内置主题 light/dark 下 userText 对 user ≥ 4.5，旧 inkMuted 压法至少一档 < 4.5', () => {
    const tokens = JSON.parse(read('testdata/design/tokens.json')) as Tokens
    // 公式自检（WCAG 已知答案）：白对黑 21:1；#767676 对白约 4.54:1（AA 达标的最浅灰）。
    expect(contrast([255, 255, 255], [0, 0, 0])).toBeCloseTo(21, 0)
    expect(contrast([0x76, 0x76, 0x76], [255, 255, 255])).toBeCloseTo(4.54, 1)
    expect(over([0, 0, 0], [255, 255, 255], 0.5)).toEqual([128, 128, 128])
    const names = Object.keys(tokens.themes).sort()
    for (const name of BUILT_IN_THEMES) expect(names, `内置主题 ${name} 应在 tokens.themes 里`).toContain(name)
    expect(names.length, '内置主题数量不应少于现有 5 个').toBeGreaterThanOrEqual(BUILT_IN_THEMES.length)

    const fresh: string[] = []
    const old: string[] = []
    for (const [id, modes] of Object.entries(tokens.themes)) {
      for (const mode of ['light', 'dark'] as Mode[]) {
        const slot = modes[mode]
        const user = rgb(slot.user)
        const tag = `${id}/${mode}`
        const now = contrast(rgb(slot.userText), user)
        fresh.push(`${tag}=${now.toFixed(2)}`)
        // 旧做法：inkMuted 是 onSurface（tokens 的 text）按透明度叠在气泡底上。
        const legacy = contrast(over(rgb(slot.text), user, INK_MUTED_ALPHA[mode]), user)
        old.push(`${tag}=${legacy.toFixed(2)}`)
        expect(now, `${tag}：userText 对 user 应 ≥ 4.5（实算 ${now.toFixed(2)}）`).toBeGreaterThanOrEqual(4.5)
      }
    }
    expect(fresh.length, '应覆盖每个主题的 light 与 dark').toBeGreaterThanOrEqual(BUILT_IN_THEMES.length * 2)
    const below = old.filter((line) => Number(line.split('=')[1]) < 4.5)
    expect(below.length, `旧 inkMuted 压法应至少一档 < 4.5（实算：${old.join(' ')}）`).toBeGreaterThan(0)
  })
})
