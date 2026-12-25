// @vitest-environment node
// fix-android-late-voice-dictation：Android 换聊天后迟到的语音转写不得写进新聊天的输入框（源码结构回归）。
// 背景：rememberVoiceDictation 原先无键，页面组合跨聊天存活的宿主（像素办公面板）里同一调用点复用同一个 VoiceDictation，
// 而聊天页每次重组都把 d.onTranscribed 覆写成当前页面的 setDraft(input + text)；旧聊天的转写线程迟到回调时执行的是
// 新页面的 setDraft，把旧聊天的文字追加进新聊天输入框，并按新聊天的 draftKey 存了草稿。
// 修法一（fix-android-late-voice-dictation）：按聊天键隔离实例并留存。切到别的聊天用新实例，旧实例保留旧页面的回调，迟到的转写只落到
// 旧聊天；切回原聊天取回原实例，页面把 onTranscribed 重新接到当前输入框（只按 key 重建会让切回后的迟到转写只写存储、不显示，再打字草稿重复）。
// 修法二（fix-android-voice-dictation-return）：留存表原先放在页面组合里，经典壳每个聊天一份独立组合、离开即销毁，切回时取不回原实例。
// 现在表是 VoiceDictationStore，由 ChatController / RoomChatController 各持有一份（随连接存活），
// rememberVoiceDictation(store, key, transcribe) = remember(store, key) { store.instance(key, transcribe) }。
// Android :app 没有 Compose 单测环境，本测试按项目既有 scripts/android-*.test.mts 做法只读 Kotlin 源码锁定结构契约，
// 不执行 Compose 运行时；每条断言都能在对应结构被撤掉时变红（红 / 绿 / 变异日志见变更的 evidence 目录）。
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const appSrc = join(repoRoot, 'android/app/src')
const kotlinDir = join(appSrc, 'main/kotlin/work/keepwriting/dshanywhere')
const voiceInputUi = join(kotlinDir, 'VoiceInputUi.kt')
const voiceInputUiRel = relative(repoRoot, voiceInputUi)
const pages = [
  { name: 'BotChatPage.kt', path: join(kotlinDir, 'BotChatPage.kt'), idParam: 'botId' },
  { name: 'RoomChatPage.kt', path: join(kotlinDir, 'RoomChatPage.kt'), idParam: 'roomId' },
] as const
const read = (path: string): string => readFileSync(path, 'utf8').replaceAll('\r\n', '\n')
const squeeze = (s: string): string => s.replace(/\s+/g, ' ').trim()

/**
 * 只留代码：把 Kotlin 源码里的注释与字符串 / 字符字面量整段换成等长空格（换行保留）。
 * 注释或字面量里的文本（例如 KDoc 里提到的写法）冒充不了代码，也不会让「不再出现」类断言误红。
 * 处理行注释、可嵌套块注释、带转义与 ${…} 模板的字符串、raw 字符串与字符字面量。
 */
function codeOnly(src: string): string {
  const n = src.length
  const endOfString = (start: number): number => {
    const raw = src.startsWith('"""', start)
    let k = start + (raw ? 3 : 1)
    while (k < n) {
      if (!raw && src[k] === '\\') k += 2
      else if (src[k] === '$' && src[k + 1] === '{') k = endOfTemplate(k + 2)
      else if (raw ? src.startsWith('"""', k) : src[k] === '"') return k + (raw ? 3 : 1)
      else k++
    }
    return n
  }
  // 从 `${` 之后起到配对 `}` 之后；模板表达式里可再嵌字符串、字符与花括号。
  const endOfTemplate = (start: number): number => {
    let depth = 1
    let k = start
    while (k < n && depth > 0) {
      const c = src[k]
      if (c === '"') k = endOfString(k)
      else if (c === "'") k = endOfChar(k)
      else if (c === '{') {
        depth++
        k++
      } else if (c === '}') {
        depth--
        k++
      } else k++
    }
    return k
  }
  const endOfChar = (start: number): number => {
    const k = src[start + 1] === '\\' ? start + 3 : start + 2
    return src[k] === "'" ? k + 1 : k
  }
  const blank = new Uint8Array(n)
  let i = 0
  while (i < n) {
    const c = src[i]
    let end = -1
    if (c === '/' && src[i + 1] === '/') {
      const eol = src.indexOf('\n', i)
      end = eol < 0 ? n : eol
    } else if (c === '/' && src[i + 1] === '*') {
      let depth = 0
      let k = i
      do {
        if (src[k] === '/' && src[k + 1] === '*') {
          depth++
          k += 2
        } else if (src[k] === '*' && src[k + 1] === '/') {
          depth--
          k += 2
        } else k++
      } while (k < n && depth > 0)
      end = k
    } else if (c === '"') end = endOfString(i)
    else if (c === "'") end = endOfChar(i)
    if (end > i) {
      for (let k = i; k < Math.min(end, n); k++) blank[k] = 1
      i = end
    } else i++
  }
  let out = ''
  for (let k = 0; k < n; k++) out += blank[k] && src[k] !== '\n' ? ' ' : src[k]
  return out
}

/** code[open] 是左括号，返回配对右括号的下标；找不到返回 -1。 */
function matchParen(code: string, open: number): number {
  let depth = 0
  for (let k = open; k < code.length; k++) {
    if (code[k] === '(') depth++
    else if (code[k] === ')' && --depth === 0) return k
  }
  return -1
}

/**
 * 顶层函数声明切片：从 anchor 所在行起。参数表之后若是块体 `{ … }`，以配对花括号为界（闭括号在顶格，不能当成下一条声明）；
 * 表达式体则到其后第一条顶格（非空白）行之前。括号只在抹掉注释与字面量的代码上数。
 */
function topLevelFun(code: string, anchor: number): string {
  const lineStart = code.lastIndexOf('\n', anchor - 1) + 1
  const close = matchParen(code, code.indexOf('(', anchor))
  const after = close < 0 ? '' : code.slice(close + 1)
  if (/^\s*:\s*[^={]+?\{/.test(after)) {
    const open = close + 1 + after.indexOf('{')
    let depth = 0
    for (let k = open; k < code.length; k++) {
      if (code[k] === '{') depth++
      else if (code[k] === '}' && --depth === 0) return code.slice(lineStart, k + 1)
    }
    return code.slice(lineStart)
  }
  const next = /\n[^\s]/.exec(code.slice(anchor))
  return next ? code.slice(lineStart, anchor + next.index + 1) : code.slice(lineStart)
}

function listKotlin(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...listKotlin(path))
    else if (entry.isFile() && entry.name.endsWith('.kt')) out.push(path)
  }
  return out
}

const count = (text: string, re: RegExp): number => [...text.matchAll(re)].length

/** code[open] 是 `{`，返回配对 `}` 的下标；找不到返回 -1。只在抹掉注释与字面量的代码上数。 */
function matchBrace(code: string, open: number): number {
  let depth = 0
  for (let k = open; k < code.length; k++) {
    if (code[k] === '{') depth++
    else if (code[k] === '}' && --depth === 0) return k
  }
  return -1
}

/** 顶层 `class <name>`（可带主构造参数表）的类体区间 [start, end)：花括号内部。 */
function classBody(code: string, name: string): { start: number; end: number } {
  const hits = [...code.matchAll(new RegExp(`^(?:internal\\s+)?class\\s+${name}\\b`, 'gm'))]
  expect(hits.length, `必须恰有一处顶层 class ${name}`).toBe(1)
  let k = hits[0]!.index + hits[0]![0].length
  while (/\s/.test(code[k] ?? '')) k++
  const open = code.indexOf('{', code[k] === '(' ? matchParen(code, k) : k)
  const close = matchBrace(code, open)
  expect(close, `class ${name} 的类体必须闭合`).toBeGreaterThan(open)
  return { start: open + 1, end: close }
}

/** 全 app 源码里 re 的命中处。 */
function sitesOf(re: RegExp): { path: string; code: string; index: number }[] {
  return listKotlin(appSrc).flatMap((path) => {
    const code = codeOnly(read(path))
    return [...code.matchAll(re)].map((m) => ({ path, code, index: m.index }))
  })
}

const transcribeType = '(audioBase64: String, onDone: (text: String?, error: String?) -> Unit) -> Unit'

describe('安卓语音听写按聊天隔离并保留实例（fix-android-late-voice-dictation、fix-android-voice-dictation-return）', () => {
  it('voice-dictation-keyed-remember：VoiceDictationStore 按 key 取回或创建实例；rememberVoiceDictation(store, key, transcribe) = remember(store, key) { store.instance(key, transcribe) }，不在页面组合里持表，也不直接按 key 重建', () => {
    const code = codeOnly(read(voiceInputUi))
    // 留存表：私有 HashMap + 取回或创建，类体不多不少
    const store = classBody(code, 'VoiceDictationStore')
    expect(squeeze(code.slice(store.start, store.end)), 'VoiceDictationStore 的类体形状：同一张表，取不到才新建').toBe(
      `private val instances = HashMap<Any?, VoiceDictation>() fun instance(key: Any?, transcribe: ${transcribeType}): VoiceDictation = instances.getOrPut(key) { VoiceDictation(transcribe) }`,
    )
    const at = code.search(/\bfun\s+rememberVoiceDictation\s*\(/)
    expect(at, `${voiceInputUiRel} 必须定义 rememberVoiceDictation`).toBeGreaterThanOrEqual(0)
    const decl = topLevelFun(code, at)
    const open = decl.indexOf('(')
    const close = matchParen(decl, open)
    expect(close, 'rememberVoiceDictation 的参数列表必须闭合').toBeGreaterThan(open)
    // 首参是 controller 持有的留存表，次参是按聊天隔离的键；transcribe lambda 不能作 key（每次重组可能是新 lambda，会中断录音）
    expect(squeeze(decl.slice(open + 1, close)), 'rememberVoiceDictation 的参数：store、key、transcribe').toBe(
      `store: VoiceDictationStore, key: Any?, transcribe: ${transcribeType}`,
    )
    expect(squeeze(decl.slice(close + 1)), '函数体整体形状必须与制品一致：以 store 与 key 为记忆键，向 store 取回实例').toBe(
      ': VoiceDictation = remember(store, key) { store.instance(key, transcribe) }',
    )
    expect(code, '不得在页面组合里持有留存表：经典壳离开聊天即销毁组合，切回取不回原实例').not.toMatch(/remember\s*(?:\([^()]*\)\s*)?\{\s*(?:HashMap|mutableMapOf|VoiceDictationStore)\b/)
    expect(code, '不得出现 remember(key…) { VoiceDictation(…) } 直接按 key 重建（切回原聊天会丢掉原实例）').not.toMatch(
      /remember\s*\([^()]*\)\s*\{\s*VoiceDictation\s*\(/,
    )
    expect(code, `${voiceInputUiRel} 不得出现无键的 remember { VoiceDictation(…) }`).not.toMatch(/remember\s*\{\s*VoiceDictation\s*\(/)
    // 全 app 源码里 VoiceDictation 的构造点只有这一处（类声明不算），且就在 VoiceDictationStore 的类体里
    const sites = sitesOf(/\bVoiceDictation\s*\(/g).filter((s) => !/\bclass\s+$/.test(s.code.slice(0, s.index)))
    expect(sites.map((s) => relative(repoRoot, s.path)), 'VoiceDictation 只能经 VoiceDictationStore 构造（全 app 恰一处）').toEqual([voiceInputUiRel])
    expect(sitesOf(/::\s*VoiceDictation\b/g).map((s) => relative(repoRoot, s.path)), '全 app 不得用 ::VoiceDictation 构造器引用绕过唯一构造点').toEqual([])
    expect(sites[0]!.index > store.start && sites[0]!.index < store.end, '唯一的构造点必须在 VoiceDictationStore 的类体里').toBe(true)
  })

  it('voice-dictation-callers-pass-draft-key：BotChatPage / RoomChatPage 各恰一处 rememberVoiceDictation(controller.voiceDictations, draftKey, voiceTranscribe)，draftKey 取自 controller.draftKey(botId|roomId) 且恰一处，onTranscribed 接 setDraft(input + text) 恰一处，调用仍在 speechLive 门控内', () => {
    for (const page of pages) {
      const code = codeOnly(read(page.path))
      const calls = [...code.matchAll(/\brememberVoiceDictation\s*\(/g)]
      expect(calls.length, `${page.name} 必须恰有一处 rememberVoiceDictation 调用`).toBe(1)
      const at = calls[0]!.index
      expect(code.slice(at, at + 160), `${page.name} 必须传 (controller.voiceDictations, draftKey, voiceTranscribe)：表取自 controller，按聊天草稿键隔离听写实例`).toMatch(
        /^rememberVoiceDictation\s*\(\s*controller\s*\.\s*voiceDictations\s*,\s*draftKey\s*,\s*voiceTranscribe\s*\)/,
      )
      const draftKeyDecl = new RegExp(`\\bval\\s+draftKey\\s*=\\s*controller\\.draftKey\\(\\s*${page.idParam}\\s*\\)`, 'g')
      expect(count(code, draftKeyDecl), `${page.name} 的 draftKey 必须恰一处取自 controller.draftKey(${page.idParam})`).toBe(1)
      expect(count(code, /\b(?:val|var)\s+draftKey\s*(?::[^=]+)?=/g), `${page.name} 的 draftKey 全页只能声明一次（内层同名声明会遮蔽，听写按错的键取实例）`).toBe(1)
      // 调用必须是 `if (voiceTranscribe != null && …speechLive(state)) {` 块里的第一条语句：语音入口的显示条件不变
      const head = code.slice(0, at)
      const brace = head.lastIndexOf('{')
      expect(brace, `${page.name} 的调用必须在 if (…) { … } 内`).toBeGreaterThanOrEqual(0)
      expect(head.slice(brace + 1), `${page.name} 的调用必须是门控块里的第一条语句`).toMatch(/^\s*$/)
      const before = head.slice(0, brace)
      const gate = [...before.matchAll(/\bif\s*\(/g)].pop()
      expect(gate, `${page.name} 的调用必须在 if (…) { … } 内`).toBeDefined()
      const cond = before.slice(gate!.index + gate![0].length)
      expect(cond, `${page.name} 的门控条件里不得嵌套别的块`).not.toContain('{')
      expect(cond, `${page.name} 仍须以 voiceTranscribe != null 门控`).toContain('voiceTranscribe != null')
      expect(cond, `${page.name} 仍须以 VoiceInput.speechLive(state) 门控`).toContain('VoiceInput.speechLive(state)')
      expect(squeeze(cond), `${page.name} 的门控条件必须恰为 voiceTranscribe != null && …VoiceInput.speechLive(state)`).toMatch(
        /^voiceTranscribe != null && (?:[A-Za-z0-9_.]+\.)?VoiceInput\.speechLive\(state\)\)$/,
      )
      // 转写文字仍接到本页输入框：取回的实例靠这条赋值把 onTranscribed 接回当前输入框；只能有一处，多了会把别处也接上
      const wiring = /\bd\.onTranscribed\s*=\s*\{\s*text\s*->\s*setDraft\s*\(\s*input\s*\+\s*text\s*\)\s*\}/g
      expect(count(code, wiring), `${page.name} 的 d.onTranscribed = { text -> setDraft(input + text) } 必须恰一处`).toBe(1)
      expect(count(code, /\bonTranscribed\s*=(?!=)/g), `${page.name} 的 onTranscribed 全页只能赋值一次（换个写法再赋一次会覆盖上面的接线）`).toBe(1)
      expect(code.slice(at, at + 400), `${page.name} 的 onTranscribed 赋值必须紧随 rememberVoiceDictation 调用（.also { d -> … }）`).toMatch(
        /\.also\s*\{\s*d\s*->\s*d\.onTranscribed\s*=\s*\{\s*text\s*->\s*setDraft\s*\(\s*input\s*\+\s*text\s*\)\s*\}/,
      )
    }
  })

  it('voice-dictation-store-on-controllers：ChatController / RoomChatController 各恰一处类体成员 val voiceDictations = VoiceDictationStore()（建一次、随 controller 存活，不是 getter 也不是局部变量）；全 app 仅这两处建表', () => {
    const controllers = ['ChatController', 'RoomChatController'] as const
    const files = controllers.map((name) => join(kotlinDir, `${name}.kt`))
    for (const [i, name] of controllers.entries()) {
      const code = codeOnly(read(files[i]!))
      const body = classBody(code, name)
      const decls = [...code.matchAll(/^[^\n]*\b(?:val|var)\s+voiceDictations\b[^\n]*$/gm)]
      expect(decls.length, `${name} 必须恰有一处 voiceDictations 声明`).toBe(1)
      // 带初始化的只读属性：建一次。getter / by 委托 / private / 可空都不符合这个形状
      expect(squeeze(decls[0]![0]), `${name} 的 voiceDictations 必须是带初始化的只读属性（getter 每次新建一张表，留存失效）`).toBe(
        'val voiceDictations = VoiceDictationStore()',
      )
      const at = decls[0]!.index
      expect(at > body.start && at < body.end, `${name} 的 voiceDictations 必须在 ${name} 的类体里`).toBe(true)
      const inside = code.slice(body.start, at)
      const count1 = (re: RegExp): number => count(inside, re)
      expect(count1(/\{/g) - count1(/\}/g), `${name} 的 voiceDictations 必须是类体成员，不能是函数内局部变量或嵌套类成员`).toBe(0)
      expect(code.slice(at + decls[0]![0].length), `${name} 的 voiceDictations 不得另带访问器`).not.toMatch(/^\s*(?:get|set)\s*\(/)
    }
    // 全 app 只有这两处建表：页面、壳或进程级对象都不自行构造
    const built = sitesOf(/\bVoiceDictationStore\s*\(/g)
    expect(built.map((s) => s.path).sort(), 'VoiceDictationStore( 只能在两个 controller 各构造一次').toEqual([...files].sort())
  })
})
