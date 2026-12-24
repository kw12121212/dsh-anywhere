// @vitest-environment node
// fix-android-late-voice-dictation：Android 换聊天后迟到的语音转写不得写进新聊天的输入框（源码结构回归）。
// 背景：rememberVoiceDictation 原先无键，页面组合跨聊天存活的宿主（像素办公面板）里同一调用点复用同一个 VoiceDictation，
// 而聊天页每次重组都把 d.onTranscribed 覆写成当前页面的 setDraft(input + text)；旧聊天的转写线程迟到回调时执行的是
// 新页面的 setDraft，把旧聊天的文字追加进新聊天输入框，并按新聊天的 draftKey 存了草稿。
// 现在 rememberVoiceDictation(key, transcribe) 在页面组合内用无键 remember 持有一张按 key 留存实例的表，
// 返回 remember(key) { dictations.getOrPut(key) { VoiceDictation(transcribe) } }：切到别的聊天用新实例，旧实例保留旧页面的回调，
// 迟到的转写只落到旧聊天；切回原聊天取回原实例，页面把 onTranscribed 重新接到当前输入框（实现评审 R1 的 B1：只按 key 重建
// 会让切回后的迟到转写只写存储、不显示，再打字草稿重复）。
// 留存表随页面组合存活，只在页面组合跨聊天存活的宿主生效；经典壳按聊天重建页面组合，留存不可达（基线既有残余，另立）。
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

describe('安卓语音听写按聊天隔离并保留实例（fix-android-late-voice-dictation）', () => {
  it('voice-dictation-keyed-remember：rememberVoiceDictation 首参是 key，函数体是无键 remember 的 HashMap 留存表 + remember(key) { dictations.getOrPut(key) { VoiceDictation(transcribe) } }，不直接按 key 重建', () => {
    const code = codeOnly(read(voiceInputUi))
    const at = code.search(/\bfun\s+rememberVoiceDictation\s*\(/)
    expect(at, `${voiceInputUiRel} 必须定义 rememberVoiceDictation`).toBeGreaterThanOrEqual(0)
    const declStart = code.lastIndexOf('\n', at - 1) + 1
    const decl = topLevelFun(code, at)
    const open = decl.indexOf('(')
    const close = matchParen(decl, open)
    expect(close, 'rememberVoiceDictation 的参数列表必须闭合').toBeGreaterThan(open)
    const body = decl.slice(close + 1)
    // 首参：切聊天即换 key，不能用 transcribe lambda 作 key（每次重组可能是新 lambda，会中断录音）
    expect(decl.slice(open + 1, close).split(',')[0], '首参必须是 key（按聊天隔离的记忆键）').toMatch(/^\s*key\s*:/)
    expect(body, '必须是块体函数 fun … : VoiceDictation { … }（要在里面持有留存表）').toMatch(/^\s*:\s*VoiceDictation\s*\{/)
    // 留存表：无键 remember 持有，才不随 key 变化而重建；切回原聊天时从这里取回原实例
    const table = /\bval\s+dictations\s*=\s*remember\s*\{\s*HashMap\s*<\s*Any\s*\?\s*,\s*VoiceDictation\s*>\s*\(\s*\)\s*\}/g
    expect(count(body, table), '必须有且只有一张无键 remember 的留存表：val dictations = remember { HashMap<Any?, VoiceDictation>() }').toBe(1)
    // 取回或创建：remember(key) { dictations.getOrPut(key) { … } }
    expect(
      body,
      '必须返回 remember(key) { dictations.getOrPut(key) { VoiceDictation(transcribe) } }（取回原实例，取不到才新建）',
    ).toMatch(/return\s+remember\s*\(\s*key\s*\)\s*\{\s*dictations\s*\.\s*getOrPut\s*\(\s*key\s*\)\s*\{\s*VoiceDictation\s*\(\s*transcribe\s*\)\s*\}\s*\}/)
    expect(code, '不得出现 remember(key…) { VoiceDictation(…) } 直接按 key 重建（B1 回归：切回原聊天会丢掉原实例）').not.toMatch(
      /remember\s*\([^()]*\)\s*\{\s*VoiceDictation\s*\(/,
    )
    expect(code, `${voiceInputUiRel} 不得出现无键的 remember { VoiceDictation(…) }`).not.toMatch(/remember\s*\{\s*VoiceDictation\s*\(/)
    // 整体形状：函数体只做「持表 + 取回或创建」两件事，不多不少
    expect(
      squeeze(body),
      '函数体整体形状必须与制品一致',
    ).toBe(
      ': VoiceDictation { val dictations = remember { HashMap<Any?, VoiceDictation>() } return remember(key) { dictations.getOrPut(key) { VoiceDictation(transcribe) } } }',
    )
    // 加严：全 app 源码里 VoiceDictation 的构造点只有这一处（类声明不算），且就在 rememberVoiceDictation 的函数体里
    const bodyStart = declStart + close
    const bodyEnd = declStart + decl.length
    const sites = listKotlin(appSrc).flatMap((path) => {
      const c = codeOnly(read(path))
      return [...c.matchAll(/\bVoiceDictation\s*\(/g)]
        .filter((m) => !/\bclass\s+$/.test(c.slice(0, m.index)))
        .map((m) => ({ where: relative(repoRoot, path), inside: path === voiceInputUi && m.index > bodyStart && m.index < bodyEnd }))
    })
    expect(sites, 'VoiceDictation 只能经 rememberVoiceDictation 构造（全 app 恰一处）').toHaveLength(1)
    expect(sites[0]!.where, '唯一的构造点必须在 rememberVoiceDictation 所在文件').toBe(voiceInputUiRel)
    expect(sites[0]!.inside, '唯一的构造点必须在 rememberVoiceDictation 的函数体里').toBe(true)
  })

  it('voice-dictation-callers-pass-draft-key：BotChatPage / RoomChatPage 各恰一处 rememberVoiceDictation(draftKey, voiceTranscribe)，draftKey 取自 controller.draftKey(botId|roomId) 且恰一处，onTranscribed 接 setDraft(input + text) 恰一处，调用仍在 speechLive 门控内', () => {
    for (const page of pages) {
      const code = codeOnly(read(page.path))
      const calls = [...code.matchAll(/\brememberVoiceDictation\s*\(/g)]
      expect(calls.length, `${page.name} 必须恰有一处 rememberVoiceDictation 调用`).toBe(1)
      const at = calls[0]!.index
      expect(code.slice(at, at + 80), `${page.name} 必须传 (draftKey, voiceTranscribe)：按聊天草稿键隔离听写实例`).toMatch(
        /^rememberVoiceDictation\s*\(\s*draftKey\s*,\s*voiceTranscribe\s*\)/,
      )
      const draftKeyDecl = new RegExp(`\\bval\\s+draftKey\\s*=\\s*controller\\.draftKey\\(\\s*${page.idParam}\\s*\\)`, 'g')
      expect(count(code, draftKeyDecl), `${page.name} 的 draftKey 必须恰一处取自 controller.draftKey(${page.idParam})`).toBe(1)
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
      // 转写文字仍接到本页输入框：取回的实例靠这条赋值把 onTranscribed 接回当前输入框；只能有一处，多了会把别处也接上
      const wiring = /\bd\.onTranscribed\s*=\s*\{\s*text\s*->\s*setDraft\s*\(\s*input\s*\+\s*text\s*\)\s*\}/g
      expect(count(code, wiring), `${page.name} 的 d.onTranscribed = { text -> setDraft(input + text) } 必须恰一处`).toBe(1)
      expect(code.slice(at, at + 400), `${page.name} 的 onTranscribed 赋值必须紧随 rememberVoiceDictation 调用（.also { d -> … }）`).toMatch(
        /\.also\s*\{\s*d\s*->\s*d\.onTranscribed\s*=\s*\{\s*text\s*->\s*setDraft\s*\(\s*input\s*\+\s*text\s*\)\s*\}/,
      )
    }
  })
})
