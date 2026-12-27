// @vitest-environment node
// fix-android-offline-voice-target：Android 离线录音按「开始录音时的聊天归属」入队（源码结构回归）。
// 背景：离线在聊天 A 按住录音后切到聊天 B，按住手势被取消 → finally 调 stopAndTranscribe()；WAV 在后台封装完、main.post 回来时
// 共享 controller 的当前聊天已是 B。原先 onRecordedOffline 只带字节，controller.queueOfflineVoice 在入队时才读当前 botId / roomId /
// currentSessionId / maxKnownSeq() / window() 造行，语音行排进 B、联网转写后发给 B（主 spec android-dsbot.yaml 要求「发送到原聊天」）。
// window 还决定本地行与服务端消息的对账（服务端顺序值 > window 且文本相同才确认）：行属于 A 而 window 取 B，A 的新消息确认不了，
// 或旧的同文消息被误确认（铁匠方案预审 R1 用真实 Outbox.matchPending 跑出的反例）。
// 现在：开始录音时（重复 / 忙碌守卫之后）把归属 OfflineVoiceTarget(chatKey, chatId, sessionId, window) 快照进 VoiceDictation 实例；
// 离线 WAV 回调把归属随字节交回页面；页面原样交 controller.queueOfflineVoice(bytes, target)，后者只用快照字段建行，拿不到归属即拒绝、
// 不回落去读当前聊天；入队成功只在当前聊天就是目标聊天时才滚动。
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
const chatController = join(kotlinDir, 'ChatController.kt')
const roomChatController = join(kotlinDir, 'RoomChatController.kt')
const read = (path: string): string => readFileSync(path, 'utf8').replaceAll('\r\n', '\n')
const squeeze = (s: string): string => s.replace(/\s+/g, ' ').trim()
const count = (text: string, re: RegExp): number => [...text.matchAll(re)].length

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

/** code[open] 是 `{`，返回配对 `}` 的下标；找不到返回 -1。括号只在抹掉注释与字面量的代码上数。 */
function matchBrace(code: string, open: number): number {
  let depth = 0
  for (let k = open; k < code.length; k++) {
    if (code[k] === '{') depth++
    else if (code[k] === '}' && --depth === 0) return k
  }
  return -1
}

/**
 * 以 funAt（指向 `fun name(` 的 f）为起点的函数：返回 { params, body, start, end }。
 * params 是参数表内部文本，body 是块体花括号内部文本；只用于块体函数。
 */
function funAt(code: string, funAt: number): { params: string; body: string; start: number; end: number } {
  const open = code.indexOf('(', funAt)
  expect(open, '函数必须带参数表').toBeGreaterThan(funAt)
  const close = matchParen(code, open)
  expect(close, '参数表必须闭合').toBeGreaterThan(open)
  const brace = code.indexOf('{', close)
  const end = matchBrace(code, brace)
  expect(brace, '必须是块体函数 fun … { … }').toBeGreaterThan(close)
  expect(end, '函数体花括号必须闭合').toBeGreaterThan(brace)
  return { params: code.slice(open + 1, close), body: code.slice(brace + 1, end), start: funAt, end: end + 1 }
}

/** scope 内 `fun <name>(` 的声明（不含参数表）；要求恰好 once 次，返回其位置与函数切片。 */
function memberFun(scope: string, name: string, once = 1): ReturnType<typeof funAt> & { at: number } {
  const re = new RegExp(`\\bfun\\s+${name}\\s*\\(`, 'g')
  const hits = [...scope.matchAll(re)]
  expect(hits.length, `fun ${name}( 在作用域内应出现 ${once} 次`).toBe(once)
  const fn = funAt(scope, hits[0]!.index)
  return { ...fn, at: hits[0]!.index }
}

/** `Name(` 调用的参数表内部文本；at 指向调用名首字母。 */
function callArgs(code: string, at: number, name: string): string {
  const open = at + name.length
  expect(code[open], `${name}( 必须紧跟参数表`).toBe('(')
  const close = matchParen(code, open)
  expect(close, `${name}(…) 参数表必须闭合`).toBeGreaterThan(open)
  return code.slice(open + 1, close)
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

/** 各处 `Name(` 的出现（排除 `fun Name(` 定义），附带所在文件与实参表。 */
function callSites(name: string): { where: string; args: string }[] {
  const re = new RegExp(`(?<!\\bfun\\s)\\b${name}\\s*\\(`, 'g')
  return listKotlin(appSrc).flatMap((path) => {
    const code = codeOnly(read(path))
    return [...code.matchAll(re)].map((m) => ({ where: relative(repoRoot, path), args: squeeze(callArgs(code, m.index, name)) }))
  })
}

const draftFields = ['chatKey', 'chatId', 'sessionId', 'window'] as const

describe('安卓离线录音按开始录音时的聊天归属入队（fix-android-offline-voice-target）', () => {
  it('offline-voice-target-captured-at-start：OfflineVoiceTarget 四字段顶层声明；VoiceDictation 在重复/忙碌守卫之后、开始录音之前快照 offlineTarget，离线时拿不到归属不开录；离线 WAV 回调带目标', () => {
    const code = codeOnly(read(voiceInputUi))
    // 1) 顶层不可变归属：四个字段按序，含对账窗口 window
    const decl = [...code.matchAll(/\bdata\s+class\s+OfflineVoiceTarget\s*\(/g)]
    expect(decl.length, 'VoiceInputUi.kt 必须恰有一处 data class OfflineVoiceTarget(').toBe(1)
    const declAt = decl[0]!.index
    const lineStart = code.lastIndexOf('\n', declAt - 1) + 1
    expect(code.slice(lineStart, declAt), 'data class OfflineVoiceTarget 必须是顶层声明（顶格，不嵌在类或函数里）').toMatch(/^\s*$/)
    const open = code.indexOf('(', declAt)
    expect(squeeze(code.slice(open + 1, matchParen(code, open))), 'OfflineVoiceTarget 的四个字段（按序）：chatKey / chatId / sessionId / window: Long').toBe(
      'val chatKey: String, val chatId: String, val sessionId: String, val window: Long',
    )
    // 2) VoiceDictation 的新契约
    const classAt = code.search(/\bclass\s+VoiceDictation\s*\(/)
    expect(classAt, '必须定义 class VoiceDictation').toBeGreaterThanOrEqual(0)
    expect(declAt, 'OfflineVoiceTarget 声明在 VoiceDictation 之前（顶层类型先声明）').toBeLessThan(classAt)
    const classOpen = code.indexOf('{', matchParen(code, code.indexOf('(', classAt)))
    const classEnd = matchBrace(code, classOpen)
    const classBody = code.slice(classOpen + 1, classEnd)
    const capture = /var\s+captureOfflineTarget\s*:\s*\(\s*\)\s*->\s*OfflineVoiceTarget\s*\?\s*=\s*\{\s*null\s*\}/g
    expect(count(classBody, capture), '必须恰有一处 var captureOfflineTarget: () -> OfflineVoiceTarget? = { null }').toBe(1)
    const recorded = /var\s+onRecordedOffline\s*:\s*\(\s*ByteArray\s*,\s*OfflineVoiceTarget\s*\?\s*\)\s*->\s*Unit\s*=\s*\{\s*_\s*,\s*_\s*->\s*\}/g
    expect(count(classBody, recorded), 'onRecordedOffline 必须是 (ByteArray, OfflineVoiceTarget?) -> Unit = { _, _ -> }，且恰一处').toBe(1)
    expect(code, '不得残留旧的一参 onRecordedOffline: (ByteArray) -> Unit').not.toMatch(/\bonRecordedOffline\s*:\s*\(\s*ByteArray\s*\)\s*->/)
    expect(count(classBody, /private\s+var\s+offlineTarget\s*:\s*OfflineVoiceTarget\s*\?\s*=\s*null/g), '实例私有归属必须恰有一处：private var offlineTarget: OfflineVoiceTarget? = null').toBe(1)
    // 3) start()：守卫 → 取离线态并快照 → 离线且（队列不可用或拿不到归属）则提示不录 → … → recorder = r → recording = true
    const start = memberFun(classBody, 'start')
    const s = start.body
    const guard = s.search(/\bif\s*\(\s*recording\s*\|\|\s*busy\s*\)\s*return\b/)
    expect(guard, 'start() 必须有重复 / 忙碌守卫 if (recording || busy) return').toBeGreaterThanOrEqual(0)
    expect(s.slice(0, guard).trim(), '守卫之前不得有别的语句（快照不能放在守卫前：录音中再次触发会用当前聊天覆盖进行中录音的目标）').toBe('')
    const takeOffline = s.search(/\bval\s+offline\s*=\s*offlineAvailable\s*\(\s*\)/)
    const snapshot = s.search(/\bofflineTarget\s*=\s*captureOfflineTarget\s*\(\s*\)/)
    const offlineCheck = s.search(
      /\bif\s*\(\s*offline\s*&&\s*\(\s*!\s*canQueueOffline\s*\(\s*\)\s*\|\|\s*offlineTarget\s*==\s*null\s*\)\s*\)\s*\{\s*message\s*=\s*tr\s*\(/,
    )
    const setRecorder = s.search(/\brecorder\s*=\s*r\b/)
    const setRecording = s.search(/\brecording\s*=\s*true\b/)
    for (const [name, at] of [['val offline = offlineAvailable()', takeOffline], ['offlineTarget = captureOfflineTarget()', snapshot], ['离线检查 if (offline && (!canQueueOffline() || offlineTarget == null)) { message = tr(…', offlineCheck], ['recorder = r', setRecorder], ['recording = true', setRecording]] as const) {
      expect(at, `start() 必须有 ${name}`).toBeGreaterThanOrEqual(0)
    }
    expect(guard, '顺序：守卫 < 取离线态 < 快照 < 离线检查 < recorder = r < recording = true').toBeLessThan(takeOffline)
    expect(takeOffline).toBeLessThan(snapshot)
    expect(snapshot, '快照必须早于 recorder = r / recording = true，且在线时也快照（录音中变离线时用得上）').toBeLessThan(offlineCheck)
    expect(offlineCheck).toBeLessThan(setRecorder)
    expect(setRecorder).toBeLessThan(setRecording)
    expect(count(s, /\bofflineTarget\s*=\s*captureOfflineTarget\s*\(\s*\)/g), 'start() 里的快照语句必须恰一处').toBe(1)
    expect(count(s, /\bval\s+offline\s*=/g), 'start() 里的 val offline 必须恰一处').toBe(1)
    expect(s, '离线检查必须同时拦「队列不可用」与「拿不到归属」，并沿用既有提示 + messageSeq += 1 + return').toMatch(
      /\bif\s*\(\s*offline\s*&&\s*\(\s*!\s*canQueueOffline\s*\(\s*\)\s*\|\|\s*offlineTarget\s*==\s*null\s*\)\s*\)\s*\{\s*message\s*=\s*tr\s*\(\s*,\s*\)\s*;?\s*messageSeq\s*\+=\s*1\s*;?\s*return\s*\}/,
    )
    expect(s, '不得保留旧的无归属离线检查 if (offlineAvailable() && !canQueueOffline())').not.toMatch(/offlineAvailable\s*\(\s*\)\s*&&\s*!/)
    // 4) stopAndTranscribe()：离线分支在主线程取好目标（已存的优先，拿不到才现取），再进线程封装 WAV，回调带目标
    const stop = memberFun(classBody, 'stopAndTranscribe')
    const t = stop.body
    const offlineBranch = t.search(/\bif\s*\(\s*offlineAvailable\s*\(\s*\)\s*\)\s*\{/)
    expect(offlineBranch, 'stopAndTranscribe() 必须有离线分支 if (offlineAvailable()) { … }').toBeGreaterThanOrEqual(0)
    const branchEnd = matchBrace(t, t.indexOf('{', offlineBranch))
    const branch = t.slice(offlineBranch, branchEnd + 1)
    const takeTarget = branch.search(/\bval\s+target\s*=\s*offlineTarget\s*\?\:\s*captureOfflineTarget\s*\(\s*\)/)
    expect(takeTarget, '离线分支必须取 val target = offlineTarget ?: captureOfflineTarget()（已存目标优先，拿不到才现取一次）').toBeGreaterThanOrEqual(0)
    expect(branch, '离线 WAV 回调必须带目标：main.post { onRecordedOffline(wav, target) }').toMatch(/main\s*\.\s*post\s*\{\s*onRecordedOffline\s*\(\s*wav\s*,\s*target\s*\)\s*\}/)
    expect(takeTarget, '目标必须在进后台线程之前取好（offlineTarget 只在主线程读写）').toBeLessThan(branch.search(/\bThread\s*\{/))
    expect(code, '不得残留旧的一参回调 onRecordedOffline(wav)').not.toMatch(/\bonRecordedOffline\s*\(\s*wav\s*\)/)
    const calls = [...code.matchAll(/\bonRecordedOffline\s*\(/g)]
    expect(calls.length, 'onRecordedOffline( 调用全文件恰一处').toBe(1)
    expect(count(code, /\bcaptureOfflineTarget\s*\(\s*\)/g), 'captureOfflineTarget() 的调用全文件恰两处（start 快照、stop 兜底各一）').toBe(2)
    expect(count(code, /\bofflineTarget\s*=(?!=)/g), 'offlineTarget 的赋值全文件恰一处（start 快照；声明不算）：别处清空或改写会丢掉进行中录音的归属').toBe(1)
  })

  it('offline-voice-target-enqueue：两控制器的 snapshotOfflineVoiceTarget 校验当前聊天并带对账窗口；queueOfflineVoice 只用快照字段建行、拿不到归属即拒绝、不读当前聊天；滚动只在当前聊天是目标时', () => {
    const controllers = [
      {
        name: 'ChatController.kt',
        path: chatController,
        notice: '会话未就绪，稍后再录',
        guard: 'if (agent) return false',
        // R2 返工（all-platform-chat-cache-first）：离线缓存会话标识 cachedSessionId 也可作为离线录音归属
        snapshotBody: 'if (agent || chatId != botId) return null val sid = currentSessionId ?: cachedSessionId ?: return null return OfflineVoiceTarget(keyOf(chatId), chatId, sid, maxKnownSeq())',
        currentId: 'botId',
        via: 'BOT_SEND',
      },
      {
        name: 'RoomChatController.kt',
        path: roomChatController,
        notice: '群会话未就绪，稍后再录',
        guard: '',
        snapshotBody: 'if (chatId != roomId) return null val id = roomId ?: return null return OfflineVoiceTarget(keyOf(id), id, id, window())',
        currentId: 'roomId',
        via: 'PROMPT',
      },
    ] as const
    for (const c of controllers) {
      const raw = read(c.path)
      const code = codeOnly(raw)
      // 快照：校验仍是当前聊天（Chat 另拒 Agent 会话）、会话就绪；window 取此刻已知最大顺序值（Room 为 window()）
      const snap = memberFun(code, 'snapshotOfflineVoiceTarget')
      expect(squeeze(snap.params), `${c.name} 的 snapshotOfflineVoiceTarget 参数`).toBe('chatId: String')
      expect(squeeze(snap.body), `${c.name} 的 snapshotOfflineVoiceTarget 函数体形状`).toBe(c.snapshotBody)
      // 入队签名：收 bytes 与可空归属；旧的一参签名不得残留
      const queue = memberFun(code, 'queueOfflineVoice')
      expect(squeeze(queue.params), `${c.name} 的 queueOfflineVoice 参数`).toBe('bytes: ByteArray, target: OfflineVoiceTarget?')
      expect(code, `${c.name} 不得残留旧的一参 queueOfflineVoice(bytes: ByteArray)`).not.toMatch(
        /\bfun\s+queueOfflineVoice\s*\(\s*bytes\s*:\s*ByteArray\s*\)\s*:/,
      )
      const q = queue.body
      // 取队列之后、解包之前只剩 Agent 检查（Room 什么都没有）：松手时已判离线就入队，不再按 offlineHint 早退；
      // 拿不到归属即提示拒绝，不回落当前聊天
      const takeQueue = /\bval\s+queue\s*=\s*sendQueue\s*\?\:\s*return\s+false\b/
      const head = q.search(takeQueue)
      expect(head, `${c.name} 必须先取队列 val queue = sendQueue ?: return false`).toBeGreaterThanOrEqual(0)
      expect(q.slice(0, head).trim(), `${c.name} 取队列之前不得有别的语句`).toBe('')
      const unpack = q.search(/\bval\s+voice\s*=\s*target\s*\?\:\s*run\s*\{/)
      expect(unpack, `${c.name} 必须有 val voice = target ?: run { … }（拿不到归属即拒绝）`).toBeGreaterThan(head)
      expect(squeeze(q.slice(head, unpack).replace(takeQueue, '')), `${c.name} 取队列与解包之间只能是 ${c.guard || '空'}（不得有 offlineHint 早退）`).toBe(c.guard)
      expect(q, `${c.name} 入队函数体不得读 offlineHint`).not.toContain('offlineHint')
      expect(q, `${c.name} 拒绝时必须写 notice、清 noticeIsLoadError 并 return false`).toMatch(
        /\bval\s+voice\s*=\s*target\s*\?\:\s*run\s*\{\s*notice\s*=\s*tr\s*\(\s*,\s*\)\s*;?\s*noticeIsLoadError\s*=\s*false\s*;?\s*return\s+false\s*\}/,
      )
      expect(raw, `${c.name} 拒绝提示文案护栏`).toContain(`tr("${c.notice}"`)
      expect(count(q, /\btarget\b/g), `${c.name} 的入队函数体里 target 只在解包处出现一次（其余一律用快照 voice）`).toBe(1)
      // 行字段全取快照；入队函数体不读当前聊天的会话 / 对账窗口 / 键
      const draftAt = q.search(/\bDraft\s*\(/)
      expect(draftAt, `${c.name} 必须构造 SendQueue.Draft`).toBeGreaterThanOrEqual(0)
      const draft = callArgs(q, draftAt, 'Draft')
      for (const field of draftFields) {
        expect(count(draft, new RegExp(`\\b${field}\\s*=\\s*voice\\.${field}\\s*,`, 'g')), `${c.name} 的 Draft.${field} 必须恰为 ${field} = voice.${field}（后面紧跟逗号，不得再参与运算）`).toBe(1)
      }
      for (const banned of ['botId', 'roomId', 'currentSessionId', 'maxKnownSeq', 'keyOf', 'window(']) {
        expect(draft, `${c.name} 的 Draft 实参表不得出现 ${banned}（行字段不从当前聊天取）`).not.toContain(banned)
      }
      expect(count(q, /\bmaxKnownSeq\s*\(/g), `${c.name} 入队函数体不得调用 maxKnownSeq()`).toBe(0)
      expect(count(q, /\bwindow\s*\(/g), `${c.name} 入队函数体不得调用 window()`).toBe(0)
      expect(count(q, /\bkeyOf\s*\(/g), `${c.name} 入队函数体不得用当前聊天算键`).toBe(0)
      expect(q, `${c.name} 入队函数体不得读 currentSessionId`).not.toContain('currentSessionId')
      // 当前聊天 id 只出现在滚动门控里（门控合法地读它；行字段不读）
      const idHits = [...q.matchAll(new RegExp(`\\b${c.currentId}\\b`, 'g'))].map((m) => m.index)
      expect(idHits.length, `${c.name} 入队函数体里当前聊天 ${c.currentId} 只出现一次，且用于滚动门控`).toBe(1)
      expect(
        q.slice(Math.max(0, idHits[0]! - 4), idHits[0]! + `== voice.chatId) sendScrollSignal++`.length + 12),
        `${c.name} 入队成功后只在当前聊天是目标聊天时滚动：if (${c.currentId} == voice.chatId) sendScrollSignal++`,
      ).toMatch(new RegExp(`if\\s*\\(\\s*${c.currentId}\\s*==\\s*voice\\.chatId\\s*\\)\\s*sendScrollSignal\\+\\+`))
      expect(count(q, /\bsendScrollSignal\s*\+\+/g), `${c.name} 入队函数体里 sendScrollSignal++ 必须恰一处（不得另有无条件滚动）`).toBe(1)
      expect(draft, `${c.name} 的入队路径不变`).toContain(`via = work.keepwriting.core.SendQueue.Via.${c.via}`)
      expect(draft, `${c.name} 仍标为待转写语音行`).toContain('voicePending = true')
    }
  })

  it('offline-voice-restore-still-queued：松手时已判离线就入队，封装期间恢复在线（hint 被清空）也不拒绝；录音前预检仍看 offlineHint；NativeShell 入队成功后立即请求补发', () => {
    // 1) 两控制器入队不读 offlineHint：它由连接线程在离开 OFFLINE 时清空，再据此拒绝会悄悄丢掉录音
    for (const [name, path, precheck] of [
      // R2 返工（all-platform-chat-cache-first）：离线缓存会话标识 cachedSessionId 也可用于离线录音预检
      ['ChatController.kt', chatController, 'fun canQueueOfflineVoice(): Boolean = offlineHint != null && (currentSessionId != null || cachedSessionId != null) && sendQueue?.canAccept(0) == true'],
      ['RoomChatController.kt', roomChatController, 'fun canQueueOfflineVoice(): Boolean = offlineHint != null && roomId != null && sendQueue?.canAccept(0) == true'],
    ] as const) {
      const code = codeOnly(read(path))
      expect(memberFun(code, 'queueOfflineVoice').body, `${name} 的 queueOfflineVoice 不得读 offlineHint`).not.toContain('offlineHint')
      expect(squeeze(code), `${name} 的录音前预检不变`).toContain(precheck)
    }
    // 2) 入队结果回到 executor 后：重画 → 告知结果 → 成功才补发，一条不多一条不少
    const shell = codeOnly(read(join(kotlinDir, 'NativeShell.kt')))
    const enqueue = memberFun(shell, 'enqueue').body
    const posts = [...enqueue.matchAll(/\bexecutor\s*\.\s*execute\s*\{/g)]
    expect(posts.length, 'sendQueueAccess.enqueue 应恰有一处 executor.execute { … }').toBe(1)
    const open = enqueue.indexOf('{', posts[0]!.index)
    expect(squeeze(enqueue.slice(open + 1, matchBrace(enqueue, open))), '入队回调：onDone(ok) 之后、仅成功时请求补发').toBe(
      'onSendQueueChanged() onDone(ok) if (ok) flushQueuedSends()',
    )
    // 3) 补发入口自己挡住不在线的情况，入队处不用先判状态
    expect(squeeze(memberFun(shell, 'flushQueuedSends').body), 'flushQueuedSends 首句仍须在不在线时返回').toMatch(
      /^if \(status != DsbotConnection\.Status\.ONLINE\) return (?=if )/,
    )
  })

  it('offline-voice-target-pages：BotChatPage / RoomChatPage 各恰一处快照回调（botId|roomId）与两参入队回调，挂在 speechLive 门控的同一个 rememberVoiceDictation 上；全 app 没有别的调用点', () => {
    const pages = [
      { name: 'BotChatPage.kt', path: join(kotlinDir, 'BotChatPage.kt'), idParam: 'botId' },
      { name: 'RoomChatPage.kt', path: join(kotlinDir, 'RoomChatPage.kt'), idParam: 'roomId' },
    ] as const
    for (const page of pages) {
      const code = codeOnly(read(page.path))
      const capture = `d.captureOfflineTarget = { controller.snapshotOfflineVoiceTarget(${page.idParam}) }`
      const enqueue = 'd.onRecordedOffline = { bytes, target -> controller.queueOfflineVoice(bytes, target) }'
      expect(count(code, new RegExp(capture.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')), `${page.name} 必须恰一处 ${capture}`).toBe(1)
      expect(count(code, new RegExp(enqueue.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')), `${page.name} 必须恰一处 ${enqueue}`).toBe(1)
      expect(code, `${page.name} 不得残留旧的一参入队回调`).not.toMatch(/queueOfflineVoice\s*\(\s*it\s*\)/)
      // 两条回调都在 rememberVoiceDictation(draftKey, voiceTranscribe).also { d -> … } 里，块内仍是离线三件套
      const at = code.search(/\.also\s*\{\s*d\s*->\s*d\.onTranscribed/)
      expect(at, `${page.name} 必须有 rememberVoiceDictation(…).also { d -> … }`).toBeGreaterThanOrEqual(0)
      const brace = code.indexOf('{', at + '.also'.length)
      const end = matchBrace(code, brace)
      const also = code.slice(brace + 1, end)
      expect(also, `${page.name} 的快照回调必须在 .also 块内`).toContain(capture)
      expect(also, `${page.name} 的入队回调必须在 .also 块内`).toContain(enqueue)
      for (const keep of ['d.offlineAvailable = { controller.offlineHint != null }', 'd.canQueueOffline = { controller.canQueueOfflineVoice() }']) {
        expect(count(also, new RegExp(keep.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')), `${page.name} 仍须保留 ${keep}`).toBe(1)
      }
      // .also 块仍在 speechLive 门控内（门控块里的第一条语句就是 rememberVoiceDictation 调用）
      const head = code.slice(0, code.lastIndexOf('rememberVoiceDictation', at))
      const gateBrace = head.lastIndexOf('{')
      expect(head.slice(gateBrace + 1).trim(), `${page.name} 的 rememberVoiceDictation 仍是门控块的第一条语句`).toBe('')
      const gate = [...head.slice(0, gateBrace).matchAll(/\bif\s*\(/g)].pop()
      expect(gate, `${page.name} 的听写必须在 if (…) { … } 内`).toBeDefined()
      const cond = head.slice(0, gateBrace).slice(gate!.index + gate![0].length)
      expect(cond, `${page.name} 仍须以 voiceTranscribe != null 门控`).toContain('voiceTranscribe != null')
      expect(cond, `${page.name} 仍须以 VoiceInput.speechLive(state) 门控`).toContain('VoiceInput.speechLive(state)')
    }
    // 全 app：快照与入队只有两页这两个调用点，入队一律转交 bytes 与 target
    const snaps = callSites('snapshotOfflineVoiceTarget')
    const mainSnaps = snaps.filter((s) => s.where.includes('/src/main/'))
    expect(mainSnaps.map((s) => s.where).sort(), 'snapshotOfflineVoiceTarget( 只在两页各调用一次').toEqual(
      ['android/app/src/main/kotlin/work/keepwriting/dshanywhere/BotChatPage.kt', 'android/app/src/main/kotlin/work/keepwriting/dshanywhere/RoomChatPage.kt'].sort(),
    )
    expect(mainSnaps.map((s) => s.args).sort(), '两页分别传 botId / roomId').toEqual(['botId', 'roomId'])
    // R2 返工（all-platform-chat-cache-first）：JUnit 单元测试直接调用快照校验缓存会话的离线语音目标（唯一允许的测试调用点）
    expect(
      snaps.filter((s) => !s.where.includes('/src/main/')).map((s) => s.where),
      '生产代码之外只允许 R2 单元测试调用快照',
    ).toEqual(['android/app/src/test/kotlin/work/keepwriting/dshanywhere/HydrationAnchorTest.kt'])
    const enqueues = callSites('queueOfflineVoice')
    expect(enqueues.map((s) => s.where).sort(), 'queueOfflineVoice( 只在两页各调用一次').toEqual(
      ['android/app/src/main/kotlin/work/keepwriting/dshanywhere/BotChatPage.kt', 'android/app/src/main/kotlin/work/keepwriting/dshanywhere/RoomChatPage.kt'].sort(),
    )
    for (const e of enqueues) expect(e.args, `${e.where} 必须原样转交 bytes 与 target`).toBe('bytes, target')
  })
})
