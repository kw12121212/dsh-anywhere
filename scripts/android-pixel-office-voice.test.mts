// @vitest-environment node
// fix-pixel-office-voice-input：像素办公室聊天面板是否把语音转写通道传给 BotChatPage / RoomChatPage 的源码结构回归。
// 只读源码、不跑构建；每条断言都能在对应传参被撤掉时变红（变异演练见 evidence/rework/mutation-drill.log）。
// 背景：PixelChatPanel 原先没传 voiceTranscribe（BotChatPage 默认 null）→ 像素办公室里没有「按住说话」，离线语音队列在这条 UI 路径不可达（模拟器验收 D3）。
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const appDir = join(repoRoot, 'android/app/src/main/kotlin/work/keepwriting/dshanywhere')

/**
 * 剥掉注释后再解析：传参被注释掉（`// voiceTranscribe = ...`）等于没传，不能让注释里的文本冒充真实参数。
 * 保留换行数以便行号不变；字符串字面量里的 `//` 在这些文件里不出现在传参行上，按 Kotlin 源码惯例处理。
 */
function stripComments(src: string): string {
  let out = ''
  let i = 0
  let inStr: string | null = null
  while (i < src.length) {
    const c = src[i]!
    const n = src[i + 1]
    if (inStr) {
      out += c
      if (c === '\\') {
        out += n ?? ''
        i += 2
        continue
      }
      if (c === inStr) inStr = null
      i++
      continue
    }
    if (c === '"' || c === "'") {
      inStr = c
      out += c
      i++
      continue
    }
    if (c === '/' && n === '/') {
      while (i < src.length && src[i] !== '\n') i++
      continue
    }
    if (c === '/' && n === '*') {
      i += 2
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] === '\n') out += '\n'
        i++
      }
      i += 2
      continue
    }
    out += c
    i++
  }
  return out
}

const read = (name: string): string => stripComments(readFileSync(join(appDir, name), 'utf8').replaceAll('\r\n', '\n'))
const panel = read('PixelChatPanel.kt')
const router = read('ShellRouter.kt')
const botPage = read('BotChatPage.kt')
const roomPage = read('RoomChatPage.kt')
const count = (haystack: string, needle: string): number => haystack.split(needle).length - 1

/** 从 openIdx（指向开符号）起做括号配对，返回到匹配的闭符号为止的整段（含两端）。 */
function matching(src: string, openIdx: number, open: string, close: string): string {
  expect(src[openIdx], 'matching 必须指向开符号').toBe(open)
  let depth = 0
  for (let i = openIdx; i < src.length; i++) {
    if (src[i] === open) depth++
    else if (src[i] === close) {
      depth--
      if (depth === 0) return src.slice(openIdx, i + 1)
    }
  }
  throw new Error('括号不配对')
}

/** 顶层函数全文：从 `fun <name>(` 起到函数体 `{ ... }` 配对结束；要求文件中唯一。 */
function funBody(src: string, name: string): string {
  const sig = `fun ${name}(`
  const start = src.indexOf(sig)
  expect(start, `missing ${sig}`).toBeGreaterThanOrEqual(0)
  expect(src.indexOf(sig, start + 1), `${sig} 必须唯一`).toBe(-1)
  const params = matching(src, start + sig.length - 1, '(', ')')
  const open = start + sig.length - 1 + params.length + src.slice(start + sig.length - 1 + params.length).indexOf('{')
  return src.slice(start, open) + matching(src, open, '{', '}')
}

/** 调用全文：`<Name>(` 的参数表 + 紧随的尾随 lambda（若有）；参数表与 `{` 之间只能是空白。 */
function callBody(src: string, at: number, name: string): string {
  const prefix = `${name}(`
  expect(src.startsWith(prefix, at), `${prefix} 必须在 ${at}`).toBe(true)
  const params = matching(src, at + prefix.length - 1, '(', ')')
  const afterParams = at + prefix.length - 1 + params.length
  const rest = src.slice(afterParams)
  const trimmed = rest.trimStart()
  return trimmed.startsWith('{')
    ? params + ' ' + matching(src, afterParams + (rest.length - trimmed.length), '{', '}')
    : params
}

/** 在 scope 内找 `Name(` 调用（要求恰好 once 次），返回其全文。 */
function callIn(scope: string, name: string, once = 1): string {
  const hits: number[] = []
  for (let at = scope.indexOf(`${name}(`); at >= 0; at = scope.indexOf(`${name}(`, at + 1)) hits.push(at)
  expect(hits.length, `${name}( 在作用域内应出现 ${once} 次`).toBe(once)
  return callBody(scope, hits[0]!, name)
}

const PASS = 'voiceTranscribe = connection.manageApi.transcribe'

describe('fix-pixel-office-voice-input：像素办公室聊天面板补传语音转写通道', () => {
  it('pixel-panel-passes-transcribe：像素私聊 BotChatPage 与群聊 RoomChatPage 调用各恰含一次 voiceTranscribe = connection.manageApi.transcribe', () => {
    const botView = funBody(panel, 'PixelBotChatView')
    const roomView = funBody(panel, 'PixelRoomChatView')
    // 私聊：PixelBotChatView 内只有一处 BotChatPage( 调用，其参数表里恰含一次传参
    const botCall = callIn(botView, 'BotChatPage')
    expect(count(botCall, PASS), '像素私聊 BotChatPage 应恰含一次 voiceTranscribe 传参').toBe(1)
    // 群聊：PixelRoomChatView 内只有一处 RoomChatPage( 调用，其参数表里恰含一次传参
    const roomCall = callIn(roomView, 'RoomChatPage')
    expect(count(roomCall, PASS), '像素群聊 RoomChatPage 应恰含一次 voiceTranscribe 传参').toBe(1)
    // 传参落在各自的顶层视图里（不是写进别的函数、也不是注释里出现就算）
    expect(count(botView, PASS), 'PixelBotChatView 全文恰一次').toBe(1)
    expect(count(roomView, PASS), 'PixelRoomChatView 全文恰一次').toBe(1)
    // 两个视图都仍把 state 传下去（页面门控 speechLive(state) 依赖它）
    expect(botCall).toContain('state = rawState')
    expect(roomCall).toContain('state = rawState')
  })

  it('classic-shell-router-keeps-transcribe：ShellRouter.kt 经典界面两处仍传 connection.manageApi.transcribe', () => {
    // 经典界面原本就传：本变更不动它，这里是回归护栏，防止顺手把经典侧弄丢
    expect(count(router, PASS), 'ShellRouter 经典侧应恰有两处（BotChatPage / RoomChatPage）').toBe(2)
    expect(router).toContain('voiceTranscribe = connection.manageApi.transcribe')
  })

  it('pages-gate-on-speech-live：BotChatPage.kt 与 RoomChatPage.kt 仍以 voiceTranscribe != null && VoiceInput.speechLive(state) 门控听写', () => {
    for (const [name, src, idParam] of [
      ['BotChatPage.kt', botPage, 'botId'],
      ['RoomChatPage.kt', roomPage, 'roomId'],
    ] as const) {
      const gated = /val dictation = if \(voiceTranscribe != null && work\.keepwriting\.core\.VoiceInput\.speechLive\(state\)\)/
      expect(gated.test(src), `${name} 的听写门控应保持 voiceTranscribe != null && speechLive(state)`).toBe(true)
      // 门控成立时才接离线语音队列（offline-media-outbox）：三件套仍挂在同一个 rememberVoiceDictation 上；
      // 归属在开始录音时按本页的 botId / roomId 快照（fix-android-offline-voice-target：切聊天后离线录音仍排进原聊天）
      expect(src, `${name} 开始录音时须按 ${idParam} 快照聊天归属`).toContain(`d.captureOfflineTarget = { controller.snapshotOfflineVoiceTarget(${idParam}) }`)
      expect(src, `${name} 仍把离线录音接入队列，且按快照的归属入队`).toContain('d.onRecordedOffline = { bytes, target -> controller.queueOfflineVoice(bytes, target) }')
    }
  })
})
