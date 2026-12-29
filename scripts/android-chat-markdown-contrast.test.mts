import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * fix-android-chat-markdown-contrast 源码结构断言 + tokens 对比度实算：
 * 聊天 Markdown 气泡的三处对比度——
 * ① 代码块标题与「复制」按钮改用 codeInk：按代码块底色（onSurface 的半透明叠层）压在所在表面后的实际底色，取纯黑 / 纯白里对比度更高者；
 * ② bot / flat 气泡的 Markdown 弱化色改用 onSurfaceVariant（文字色 0.7 透明度），自己气泡仍是 onPrimaryContainer；
 * ③ MarkdownText / CollapsibleMessageBody 新增 surface 形参，两个气泡按所在表面（flat → surface、自己 → primaryContainer、其它 → surfaceContainer）传入。
 * 只读 Kotlin 源码文本与 testdata/design/tokens.json，不编译、不渲染；实际观感要在模拟器 / 真机上看。
 * 对比度算法与 scripts/android-own-message-markdown-contrast.test.mts 相同（sRGB 线性化阈值 0.04045、同色空间合成半透明前景）；
 * Material 配色槽与 tokens 的对应取自 ui/theme/TeamColorScheme.kt（surface = bg、surfaceContainer = card、primaryContainer = user、onSurface = text）。
 */
const KOT = 'android/app/src/main/kotlin/work/keepwriting/dshanywhere'
const read = (file: string) => readFileSync(resolve(process.cwd(), file), 'utf8')

/** 两个气泡里 Markdown 弱化色的取法：自己气泡（非 flat）用气泡内容色，bot / flat 用 onSurfaceVariant。 */
const MUTED_VAL = 'val markdownMuted = if (fromUser && !flat) MaterialTheme.colorScheme.onPrimaryContainer else MaterialTheme.colorScheme.onSurfaceVariant'
const CODE_INK_VAL = 'val codeInk = pixelAccentInk(colors.codeBg.compositeOver(surface))'
const SURFACE_PARAM = 'surface: Color = MaterialTheme.colorScheme.surface'
const SURFACE_WHEN = 'val markdownSurface = when {'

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

const count = (text: string, needle: string): number => text.split(needle).length - 1

describe('聊天 Markdown 气泡的对比度：代码块标题 / 复制按钮用 codeInk，bot 气泡弱化色用 onSurfaceVariant', () => {
  it('markdown-code-ink-guard：MarkdownText 增加 surface，代码块标题与复制按钮都着按实际底色算出的 codeInk', () => {
    const src = read(`${KOT}/MarkdownText.kt`)
    expect(argsOf(src, 'fun MarkdownText('), 'MarkdownText 应有带缺省值的 surface 形参').toContain(SURFACE_PARAM)

    // 代码块调用把 surface 传下去。
    const call = 'is MdBlock.Code -> MdCodeBlock('
    const callAt = only(src, call)
    const callArgs = parenGroup(src, callAt + call.length - 1)
    expect(callArgs, 'MdCodeBlock 调用应传 surface = surface').toContain('surface = surface')
    expect(callArgs, 'MdCodeBlock 调用应仍传 muted = muted').toContain('muted = muted')

    // MdCodeBlock 接 surface，按「codeBg 压在 surface 上的实际底色」取 codeInk。
    const code = funBody(src, 'private fun MdCodeBlock(')
    expect(argsOf(code, 'private fun MdCodeBlock('), 'MdCodeBlock 应接 surface: Color').toContain('surface: Color')
    expect(code, 'MdCodeBlock 应有 codeInk').toContain(CODE_INK_VAL)
    inOrder(code, ['val colors = AppColors()', CODE_INK_VAL, 'Text('], 'MdCodeBlock 内')

    // 标题与复制按钮两处 Text 都着 codeInk。
    const headerAt = only(code, 'tr("代码", "Code")')
    const header = parenGroup(code, code.lastIndexOf('Text(', headerAt) + 'Text('.length - 1)
    expect(header).toContain('tr("代码", "Code")')
    expect(header, '代码块标题应着 codeInk（不再着 muted）').toContain('color = codeInk')
    expect(header).not.toContain('color = muted')
    const copyAt = only(code, 'tr("复制", "Copy")')
    const copy = parenGroup(code, code.lastIndexOf('Text(', copyAt) + 'Text('.length - 1)
    expect(copy).toContain('tr("复制", "Copy")')
    expect(copy, '复制按钮应着 codeInk').toContain('color = codeInk')
    expect(copy, '复制按钮不得再用 primary').not.toContain('primary')
    expect(count(code, 'color = codeInk'), 'MdCodeBlock 内 codeInk 应恰好着在标题与复制两处').toBe(2)
    expect(code, 'MdCodeBlock 内不得再出现 MaterialTheme.colorScheme.primary').not.toContain('MaterialTheme.colorScheme.primary')
  })

  it('markdown-bubble-muted-contrast：两个气泡按所在表面选弱化色并透传 surface；CollapsibleMessageBody 透传；10 主题明暗 tokens 实算新旧对比度', () => {
    // ---- 结构 ----
    for (const [file, bubble] of [
      ['BotChatPage.kt', 'internal fun MessageBubble('],
      ['RoomChatPage.kt', 'private fun RoomMessageBubble('],
    ] as const) {
      const src = read(`${KOT}/${file}`)
      expect(count(src, MUTED_VAL), `${file}：markdownMuted 只应定义一次`).toBe(1)
      expect(src, `${file}：气泡不得再用 colors.inkMuted 当 Markdown 弱化色`).not.toContain('else colors.inkMuted')
      const body = funBody(src, bubble)
      expect(count(body, SURFACE_WHEN), `${bubble} 内 markdownSurface 只应定义一次`).toBe(1)
      // 弱化色与所在表面都在 colors 之后、气泡 Surface 之前算好。
      inOrder(body, ['val colors = AppColors()', MUTED_VAL, SURFACE_WHEN, 'Surface('], `${bubble} 内`)
      const whenBlock = braceGroup(body, only(body, SURFACE_WHEN) + SURFACE_WHEN.length - 1)
      inOrder(
        whenBlock,
        ['flat -> MaterialTheme.colorScheme.surface', 'fromUser -> MaterialTheme.colorScheme.primaryContainer', 'else -> MaterialTheme.colorScheme.surfaceContainer'],
        `${bubble} 的 markdownSurface`,
      )
      expect(count(whenBlock, '->'), `${bubble} 的 markdownSurface 应恰好三支`).toBe(3)

      const collapsible = everyCall(body, 'CollapsibleMessageBody(')
      expect(collapsible, `${bubble} 内应只有一处 CollapsibleMessageBody(`).toHaveLength(1)
      expect(collapsible[0], `${bubble} 的 CollapsibleMessageBody 应传 surface = markdownSurface`).toContain('surface = markdownSurface')
      expect(collapsible[0], `${bubble} 的 CollapsibleMessageBody 应仍传 muted = markdownMuted`).toContain('muted = markdownMuted')
      const direct = everyCall(body, 'MarkdownText(markdown')
      expect(direct, `${bubble} 内应只有一处 MarkdownText(markdown`).toHaveLength(1)
      expect(direct[0], `${bubble} 的 MarkdownText 应传 surface = markdownSurface`).toContain('surface = markdownSurface')
      expect(direct[0], `${bubble} 的 MarkdownText 应仍传 muted = markdownMuted`).toContain('muted = markdownMuted')
      expect(count(body, 'surface = markdownSurface'), `${bubble} 内 surface = markdownSurface 应恰好两处`).toBe(2)
    }

    const col = read(`${KOT}/CollapsibleMessage.kt`)
    expect(argsOf(col, 'internal fun CollapsibleMessageBody('), 'CollapsibleMessageBody 应有带缺省值的 surface 形参').toContain(SURFACE_PARAM)
    const inner = everyCall(funBody(col, 'internal fun CollapsibleMessageBody('), 'MarkdownText(')
    expect(inner, 'CollapsibleMessageBody 内应有两处 MarkdownText(').toHaveLength(2)
    for (const args of inner) {
      expect(args, 'CollapsibleMessageBody 内每处 MarkdownText 都应传 surface = surface').toContain('surface = surface')
      expect(args, 'CollapsibleMessageBody 内每处 MarkdownText 都应仍传 muted = muted').toContain('muted = muted')
    }
    expect(count(col, 'surface = surface'), 'CollapsibleMessage.kt 内 surface = surface 应恰好两处').toBe(2)

    // ---- WCAG 对比度实算 ----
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
    /** 半透明前景在实际表面上的合成色（Compose 的 Color.compositeOver 同样按通道合成）。 */
    const over = (fg: Rgb, bg: Rgb, alpha: number): Rgb => fg.map((v, i) => Math.round(alpha * v + (1 - alpha) * bg[i]!)) as Rgb
    /** pixelAccentInk（PixelTheme.kt）：按亮度在纯黑 / 纯白里取对比度更高者。 */
    const BLACK: Rgb = [0, 0, 0]
    const WHITE: Rgb = [255, 255, 255]
    const accentInk = (bg: Rgb): Rgb => ((luminance(bg) + 0.05) ** 2 > 1.05 * 0.05 ? BLACK : WHITE)
    /** 代码块底色是 onSurface（tokens 的 text）的透明度叠层（ui/theme/Theme.kt：深 0.11 / 浅 0.055）。 */
    const CODE_BG_ALPHA: Record<Mode, number> = { light: 0.055, dark: 0.11 }
    /** onSurfaceVariant 是 onSurface 的 0.7 透明度（ui/theme/TeamColorScheme.kt）。 */
    const ON_SURFACE_VARIANT_ALPHA = 0.7
    /** 旧弱化色 inkMuted 的透明度：浅 0.52 / 深 0.56（Theme.kt：inkMutedAlpha 的经典缺省值）。 */
    const INK_MUTED_ALPHA: Record<Mode, number> = { light: 0.52, dark: 0.56 }
    const BUILT_IN_THEMES = ['deepseek', 'fei', 'mono', 'moonlight', 'paper']
    const tokens = JSON.parse(read('testdata/design/tokens.json')) as Tokens
    // 公式自检（WCAG 已知答案）：白对黑 21:1；#767676 对白约 4.54:1（AA 达标的最浅灰）。
    expect(contrast(WHITE, BLACK)).toBeCloseTo(21, 0)
    expect(contrast([0x76, 0x76, 0x76], WHITE)).toBeCloseTo(4.54, 1)
    const names = Object.keys(tokens.themes).sort()
    for (const name of BUILT_IN_THEMES) expect(names, `内置主题 ${name} 应在 tokens.themes 里`).toContain(name)

    const codeInkLines: string[] = []
    const oldCopyLines: string[] = []
    const newMutedLines: string[] = []
    const oldMutedLight: number[] = []
    let modesWhereSkippingCompositeFails = 0
    for (const id of names) {
      for (const mode of ['light', 'dark'] as Mode[]) {
        const slot = tokens.themes[id]![mode]!
        const text = rgb(slot.text)
        const user = rgb(slot.user)
        const tag = `${id}/${mode}`
        // 自己气泡（primaryContainer = tokens 的 user）与 bot 可能落在的三种表面（surfaceContainer = card、bubble、bg）。
        const surfaces: [string, Rgb][] = [['user', user], ['card', rgb(slot.card)], ['bubble', rgb(slot.bubble)], ['bg', rgb(slot.bg)]]
        let badWithoutComposite = 0
        for (const [surfaceName, surface] of surfaces) {
          const actual = over(text, surface, CODE_BG_ALPHA[mode])
          const now = contrast(accentInk(actual), actual)
          codeInkLines.push(`${tag}:${surfaceName}=${now.toFixed(2)}`)
          expect(now, `${tag} ${surfaceName}：codeInk 对合成后的代码块底应 ≥ 4.5（实算 ${now.toFixed(2)}）`).toBeGreaterThanOrEqual(4.5)
          // 不合成直接按 codeBg 取墨色：叠层的亮度只看文字色，会选反，压在真实底色上不达标。
          if (contrast(accentInk(text), actual) < 4.5) badWithoutComposite++
        }
        if (badWithoutComposite > 0) modesWhereSkippingCompositeFails++

        const userCodeBg = over(text, user, CODE_BG_ALPHA[mode])
        // b) 旧标题（自己气泡用 userText）压在 moonlight 深色的实际代码块底上只有 3.98。
        if (id === 'moonlight' && mode === 'dark') {
          const legacyHeader = contrast(rgb(slot.userText), userCodeBg)
          expect(legacyHeader, 'moonlight 深色：旧标题 userText 对代码块底应 < 4.5').toBeLessThan(4.5)
          expect(legacyHeader).toBeCloseTo(3.98, 2)
        }
        // c) 旧复制按钮用强调色。
        oldCopyLines.push(`${tag}=${contrast(rgb(slot.accent), userCodeBg).toFixed(2)}`)
        // d) 新弱化色 onSurfaceVariant 压在 bot 气泡 / 卡片上。
        for (const [surfaceName, surface] of surfaces.slice(1, 3)) {
          const now = contrast(over(text, surface, ON_SURFACE_VARIANT_ALPHA), surface)
          newMutedLines.push(`${tag}:${surfaceName}=${now.toFixed(2)}`)
          expect(now, `${tag} ${surfaceName}：onSurfaceVariant 应 ≥ 4.5（实算 ${now.toFixed(2)}）`).toBeGreaterThanOrEqual(4.5)
        }
        // e) 旧弱化色 inkMuted 压在 bot 气泡上。
        const legacyMuted = contrast(over(text, rgb(slot.bubble), INK_MUTED_ALPHA[mode]), rgb(slot.bubble))
        if (mode === 'light') oldMutedLight.push(legacyMuted)
      }
    }
    const modes = names.length * 2
    expect(codeInkLines.length, '应覆盖每个主题明暗 × 四种表面').toBe(modes * 4)
    expect(modesWhereSkippingCompositeFails, `不合成就取墨色应每一档都有表面 < 4.5（实算：${codeInkLines.join(' ')}）`).toBe(modes)
    const copyBelow = oldCopyLines.filter((line) => Number(line.split('=')[1]) < 4.5)
    expect(copyBelow.length, `旧复制按钮强调色应至少 8 档 < 4.5（实算：${oldCopyLines.join(' ')}）`).toBeGreaterThanOrEqual(8)
    for (const mode of ['light', 'dark'] as Mode[]) {
      const mono = oldCopyLines.find((line) => line.startsWith(`mono/${mode}=`))
      expect(Number(mono?.split('=')[1]), `mono ${mode}：强调色与自己气泡同色，旧复制按钮对比度应为 1.00`).toBeCloseTo(1, 2)
    }
    expect(newMutedLines.length, '应覆盖每个主题明暗 × bubble/card').toBe(modes * 2)
    expect(oldMutedLight.length, '浅色档数应等于内置主题数').toBeGreaterThanOrEqual(BUILT_IN_THEMES.length)
    for (const v of oldMutedLight) expect(v, `浅色旧 inkMuted 压在 bot 气泡上应 < 4.5（实算 ${v.toFixed(2)}）`).toBeLessThan(4.5)
    expect(Math.min(...oldMutedLight), '浅色五档旧值下限').toBeGreaterThanOrEqual(3.26)
    expect(Math.max(...oldMutedLight), '浅色五档旧值上限').toBeLessThanOrEqual(3.77)
  })
})
