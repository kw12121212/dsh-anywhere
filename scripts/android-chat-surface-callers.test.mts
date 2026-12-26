import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * fix-android-chat-surface-contrast 源码结构断言 + tokens 对比度实算：
 * MarkdownText 的最后两个未传真实底色的调用点（StreamingBubble、TaskBriefCard）补传 surface，
 * 让 MdCodeBlock 的 codeInk（compositeOver 真实表面）与 MdTable 的 readableAccentOn(primary, surface) 按实际底色算。
 * 结构扫描：dshanywhere/*.kt 里每处 MarkdownText( 调用（除 fun MarkdownText( 定义、注释与字符串里的提及）都必须带 surface =。
 * 只读 Kotlin 源码文本与 testdata/design/tokens.json，不编译、不渲染。
 * 对比度算法与 scripts/android-chat-table-action-contrast.test.mts 相同（sRGB 线性化阈值 0.04045）；
 * Material 配色槽与 tokens 的对应取自 ui/theme/TeamColorScheme.kt（surfaceVariant = bubble、surfaceContainer = card）。
 * readableAccentOn 的镜像只断言结果 ≥ 4.5、不断言步数：Compose Color.lerp 走 Oklab，与 sRGB 逐通道插值不等价
 * （lesson compose-color-lerp-oklab-srgb-0ec2d3）。
 */
const KOT = 'android/app/src/main/kotlin/work/keepwriting/dshanywhere'
const read = (file: string) => readFileSync(resolve(process.cwd(), file), 'utf8')

/**
 * 词法级抹掉注释与字符串字面量：注释换成空格、字符串换成 ""，行数不变。
 * 必须先匹配字符串再匹配注释——否则 MIME 字符串（星号-斜杠-星号）里的斜杠-星号会被当成块注释开头，
 * 把后面的代码一路吞到下一个注释结束符（铁匠 R1 M1：BotChatPage.kt 因此 561/1002 行扫不到）。
 * 字符串整体抹空后，里面的 `MarkdownText(x)` 提及与括号都不再参与调用扫描。
 */
const stripComments = (src: string): string =>
  src.replace(
    /"""[\s\S]*?"""|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])'|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g,
    (m) => (m[0] === '/' ? ' ' : '""'),
  )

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

/** 表达式函数（签名以 `{` 结尾、无 lambda 缺省值的形参表）：从签名处起到函数体的右花括号，含两端。 */
function plainFunBody(src: string, signature: string): string {
  const at = only(src, signature)
  return src.slice(at, at + signature.length - 1) + braceGroup(src, at + signature.length - 1)
}

/** 块体函数（签名以 `(` 结尾）：先越过与它配对的形参表，再取函数体的右花括号；从签名处起含两端。 */
function funBody(src: string, signature: string): string {
  const at = only(src, signature)
  const openParen = at + signature.length - 1
  const afterParams = openParen + parenGroup(src, openParen).length
  const open = src.indexOf('{', afterParams)
  expect(open, `${signature} 后没有左花括号`).toBeGreaterThanOrEqual(0)
  return src.slice(at, afterParams) + braceGroup(src, open)
}

/** text 里每次 `head(…)` 出现：起始下标与实参表（含两端括号）。 */
function everyCall(text: string, head: string): { at: number; args: string }[] {
  const out: { at: number; args: string }[] = []
  let from = 0
  for (;;) {
    const i = text.indexOf(head, from)
    if (i < 0) return out
    const open = text.indexOf('(', i)
    expect(open, `${head} 后应有左括号`).toBeGreaterThanOrEqual(0)
    expect(open, `${head} 与左括号之间不应隔着别的字符`).toBeLessThan(i + head.length)
    out.push({ at: i, args: parenGroup(text, open) })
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

/** 扫一个目录下的 Kotlin 源：返回每处 MarkdownText( 的「文件名 + 折叠空白后的实参表」，fun MarkdownText( 定义单列。 */
function scanCallers(dir: string): { seen: string[]; missing: string[]; definitions: string[]; files: string[] } {
  const files = readdirSync(dir).filter((name) => name.endsWith('.kt'))
  // 词法扫描：抹掉注释与字符串后，每个 MarkdownText( 调用的实参表都必须带 surface =；fun MarkdownText( 定义排除
  //（形参表里的 `surface: Color = …` 不是调用传参，不能被当成调用放行）。
  const missing: string[] = []
  const seen: string[] = []
  const definitions: string[] = []
  for (const name of files) {
    const src = stripComments(readFileSync(resolve(dir, name), 'utf8'))
    for (const call of everyCall(src, 'MarkdownText(')) {
      const args = call.args.replace(/\s+/g, ' ')
      if (call.at >= 4 && src.slice(call.at - 4, call.at) === 'fun ') {
        definitions.push(`${name}${args}`)
        continue
      }
      seen.push(`${name}${args}`)
      if (!/(^|[(,\s])surface\s*=/.test(args)) missing.push(`${name}: ${args}`)
    }
  }
  return { seen, missing, definitions, files }
}

describe('聊天 Markdown 调用点传真实底色', () => {
  it('markdown-surface-callers：所有 MarkdownText( 调用都带 surface =；StreamingBubble / TaskBriefCard 传各自外层 Surface 的颜色', () => {
    // 先对最小样本自检扫描器本身（铁匠 R1 M1：旧扫描器把 CreateDocument("*/*") 里的 /* 当块注释开头，
    // 吞掉 BotChatPage.kt 561/1002 行，盲区里加漏传照样全绿）。自检必须能在扫描器退化时变红。
    const tmp = mkdtempSync(join(tmpdir(), 'md-surface-scan-'))
    const sample = (name: string, body: string) => writeFileSync(join(tmp, name), body)
    try {
      // 行数必须保持：注释换空格、字符串换 ""，都不能把后面的代码挪走或吞掉。
      const lines = 'val a = CreateDocument("*/*") { uri ->\nval b = "https://x.invalid/a//b"\n// MarkdownText(x)\n/* MarkdownText(y) */\nval c = 1\n'
      const stripped = stripComments(lines)
      expect(stripped.split('\n'), 'stripComments 应保持行数').toHaveLength(lines.split('\n').length)
      expect(stripped, '字符串里的 /* 与 // 不得触发注释').toContain('val b = ""')
      expect(stripped, '字符串应被抹成空串').not.toContain('*/*')

      // 自检 1："*/*" 之后（真实盲区的形态）出现漏传调用，必须被扫到。
      sample('A.kt', 'val mime = "*/*"\n@Composable\nprivate fun P(t: String) { MarkdownText(t) }\n')
      expect(scanCallers(tmp).missing, '"*/*" 之后加漏传调用应被扫到').toEqual(['A.kt: (t)'])

      // 自检 2：字符串里的 `//` 之后加漏传调用，必须被扫到。
      sample('A.kt', 'val url = "https://x.invalid/a//b"\nMarkdownText(u)\n')
      expect(scanCallers(tmp).missing, '字符串里的 // 之后加漏传调用应被扫到').toEqual(['A.kt: (u)'])

      // 自检 3：raw string 里的提及不算调用，但其后的漏传调用要被扫到。
      sample('A.kt', 'val raw = """MarkdownText(raw)"""\nMarkdownText(r)\n')
      expect(scanCallers(tmp).missing, 'raw string 之后加漏传调用应被扫到').toEqual(['A.kt: (r)'])

      // 自检 4：注释与字符串里的提及都不算调用（既不误红、也不凑 seen）。
      sample('A.kt', '// MarkdownText(x)\n/* MarkdownText(y) */\nval s = "MarkdownText(z)"\nval raw = """MarkdownText(w)"""\nMarkdownText(ok, surface = c)\n')
      const ok = scanCallers(tmp)
      expect(ok.missing, '注释 / 字符串里的提及不得被判成漏传').toEqual([])
      expect(ok.seen, '只应扫到真正的那一处调用').toEqual(['A.kt(ok, surface = c)'])

      // 自检 5：注释里的括号不参与配对。
      sample('A.kt', '// 不配对的 (\nMarkdownText(\n  text,\n  surface = c,\n)\n')
      expect(scanCallers(tmp).missing, '注释里的括号不得打乱多行调用的配对').toEqual([])
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }

    // 再扫真实源码。
    const dir = resolve(process.cwd(), KOT)
    const { seen, missing, definitions, files } = scanCallers(dir)
    expect(files.length, 'dshanywhere 目录应有 Kotlin 源文件').toBeGreaterThan(10)
    expect(definitions, 'fun MarkdownText( 定义应恰好 1 处').toHaveLength(1)
    expect(definitions[0], '定义的形参表应带 surface 缺省值').toContain('surface: Color = MaterialTheme.colorScheme.surface')
    expect(seen.length, '应扫到 MarkdownText 的调用点').toBeGreaterThanOrEqual(6)
    expect(missing, '这些 MarkdownText( 调用没有传 surface =').toEqual([])
    // 防回归：真实 BotChatPage.kt 第 173 / 728 行有 "*/*"（原盲区在其后），StreamingBubble 的调用必须仍被扫到。
    expect(seen.filter((line) => line.startsWith('BotChatPage.kt(')), 'BotChatPage.kt 应恰扫到 2 处调用（气泡 + 流式气泡，都在 "*/*" 之后）').toHaveLength(2)
    expect(seen, 'StreamingBubble 的调用应在扫描结果里（在 "*/*" 字符串之后）').toContain('BotChatPage.kt(text, surface = MaterialTheme.colorScheme.surfaceContainer)')
    // 本次补传的两处精确文本。
    const chat = read(`${KOT}/BotChatPage.kt`)
    const streaming = 'internal fun StreamingBubble(text: String) {'
    const streamBody = plainFunBody(chat, streaming)
    const streamCall = 'MarkdownText(text, surface = MaterialTheme.colorScheme.surfaceContainer)'
    expect(count(streamBody, streamCall), 'StreamingBubble 内新调用应恰好一处').toBe(1)
    expect(streamBody, 'StreamingBubble 不得再依赖缺省 surface').not.toContain('MarkdownText(text)')
    inOrder(streamBody, ['color = MaterialTheme.colorScheme.surfaceContainer,', streamCall], 'StreamingBubble 内（外层 Surface 在前、调用在后）')
    expect(count(chat, 'MarkdownText(text)'), 'BotChatPage.kt 里 MarkdownText(text) 应恰 0 处').toBe(0)

    const detail = read(`${KOT}/BotTaskDetailPage.kt`)
    const briefCall = 'MarkdownText(brief.text, onCopyBlock = onCopyBlock, onOpenLink = onOpenLink, surface = MaterialTheme.colorScheme.surfaceVariant)'
    const briefBody = funBody(detail, 'private fun TaskBriefCard(')
    expect(count(briefBody, briefCall), 'TaskBriefCard 内新调用应恰好一处').toBe(1)
    inOrder(briefBody, ['color = MaterialTheme.colorScheme.surfaceVariant,', briefCall], 'TaskBriefCard 内（外层 Surface 在前、调用在后）')
    expect(count(detail, briefCall), 'BotTaskDetailPage.kt 里新调用应恰好一处').toBe(1)
    // 本次不动的 4 处调用保持原样。
    const collapse = read(`${KOT}/CollapsibleMessage.kt`)
    expect(collapse, 'CollapsibleMessageBody 单行调用应仍传 surface = surface').toContain('MarkdownText(markdown, onCopyBlock = onCopyBlock, onOpenLink = onOpenLink, muted = muted, surface = surface)')
    expect(count(collapse, 'surface = surface,'), 'CollapsibleMessage 展开态多行调用应仍传 surface = surface').toBeGreaterThanOrEqual(1)
    const room = read(`${KOT}/RoomChatPage.kt`)
    for (const page of [chat, room]) expect(page, 'Bot / Room 气泡调用应仍传 surface = markdownSurface').toContain('muted = markdownMuted, surface = markdownSurface)')
  })

  it('markdown-surface-contrast-tokens：漏传 surface 时按缺省 bg 算出的可读强调色压在真实底色上，任务说明卡 5/10、流式气泡 1/10 档 < 4.5；补传后 10 档全部 ≥ 4.5', () => {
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
    /** Color.lerp 的 sRGB 镜像（逐通道线性插值）。与 Compose 实际的 Oklab 插值不等价，本测试只断言结果、不断言步数。 */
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

    const BUILT_IN_THEMES = ['deepseek', 'fei', 'mono', 'moonlight', 'paper']
    const tokens = JSON.parse(read('testdata/design/tokens.json')) as Tokens
    const names = Object.keys(tokens.themes).sort()
    for (const name of BUILT_IN_THEMES) expect(names, `内置主题 ${name} 应在 tokens.themes 里`).toContain(name)

    // 两处的实际底色：任务说明卡外层 Surface 是 surfaceVariant（= bubble）；流式气泡外层 Surface 是 surfaceContainer（= card）。
    const surfaces: [string, (slot: Tokens['themes'][string][Mode]) => string][] = [
      ['任务说明卡 surfaceVariant/bubble', (slot) => slot.bubble],
      ['流式气泡 surfaceContainer/card', (slot) => slot.card],
    ]
    // 旧路径口径（漏传 surface 的后果）：MarkdownText 的缺省 surface 是 MaterialTheme.colorScheme.surface（= bg），
    // 旧路径用 bg 算出可读强调色，实际却压在 bubble / card 上——拿这个结果对真实底色求比。
    const legacyBelow: Record<string, string[]> = {}
    const fixed: string[] = []
    const fallback: string[] = []
    for (const [label, pick] of surfaces) {
      legacyBelow[label] = []
      for (const id of names) {
        for (const mode of ['light', 'dark'] as Mode[]) {
          const slot = tokens.themes[id]![mode]!
          const accent = rgb(slot.accent)
          const surface = rgb(pick(slot))
          const tag = `${id}/${mode}`
          const legacy = contrastOn(readableAccentOn(accent, rgb(slot.bg)), surface)
          if (legacy < 4.5) legacyBelow[label]!.push(`${tag}=${legacy.toFixed(2)}`)
          const ink = readableAccentOn(accent, surface)
          const now = contrastOn(ink, surface)
          fixed.push(`${tag}:${label}=${now.toFixed(2)}`)
          expect(now, `${label} ${tag}：补传后可读强调色应 ≥ 4.5（实算 ${now.toFixed(2)}）`).toBeGreaterThanOrEqual(4.5)
          const pure = contrastOn(accentInk(surface), surface)
          fallback.push(`${tag}:${label}=${pure.toFixed(2)}`)
          expect(pure, `${label} ${tag}：纯黑 / 纯白择优（兜底 target）应 ≥ 4.5（实算 ${pure.toFixed(2)}）`).toBeGreaterThanOrEqual(4.5)
        }
      }
    }
    expect(fixed.length, '应覆盖每个主题明暗 × 两种表面').toBe(names.length * 2 * 2)
    // 只断言档数与 deepseek 深色的数值范围；不断言最小值、不断言步数（镜像 sRGB vs Compose Oklab 有差异）。
    const below = (label: string): string[] => legacyBelow[label]!
    const deepseekDark = (lines: string[]): number => Number(lines.find((line) => line.startsWith('deepseek/dark='))?.split('=')[1])
    // a) 任务说明卡实际底色 bubble：旧路径结果压 bubble 恰 5/10 档 < 4.5，其中 deepseek 深色 ≈ 4.12。
    const briefBelow = below('任务说明卡 surfaceVariant/bubble')
    expect(briefBelow.length, `任务说明卡：旧路径结果压实际底色应恰 5 档 < 4.5（实算：${briefBelow.join(' ')}）`).toBe(5)
    expect(Math.abs(deepseekDark(briefBelow) - 4.12), `任务说明卡：deepseek 深色旧路径值应 ≈ 4.12（实算 ${deepseekDark(briefBelow).toFixed(2)}）`).toBeLessThanOrEqual(0.05)
    // b) 流式气泡实际底色 card：同一旧路径结果压 card 恰 1/10 档 < 4.5，即 deepseek 深色 ≈ 4.49。
    const streamBelow = below('流式气泡 surfaceContainer/card')
    expect(streamBelow, `流式气泡：旧路径结果压实际底色应恰 1 档 < 4.5（实算：${streamBelow.join(' ')}）`).toHaveLength(1)
    expect(streamBelow[0], '流式气泡不达标的那一档应是 deepseek 深色').toMatch(/^deepseek\/dark=/)
    expect(Math.abs(deepseekDark(streamBelow) - 4.49), `流式气泡 deepseek 深色旧路径值应 ≈ 4.49（实算 ${deepseekDark(streamBelow).toFixed(2)}）`).toBeLessThanOrEqual(0.05)
  })
})
