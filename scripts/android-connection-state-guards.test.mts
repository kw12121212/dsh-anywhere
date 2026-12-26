// @vitest-environment node
// fix-android-connection-state-guards：NativeShell / ChatController / RoomChatController 的连接与上传状态守卫（源码结构回归）。
// 只读 Kotlin 源码、不跑构建。四条用例分别锁：
//  - retry-failed-first-state-guard：retryFailed 在 ONLINE 判断之后、写线程认领之前加「当前连接尚未应用在线 state」守卫（不认领、不派发）；
//    fix-android-retry-before-first-state 把条件从 lastState == null 加固为统一 helper retryBlockedByPendingState()；
//  - retry-failed-pending-state-guard：stateReady 只随离开 ONLINE 失效（feed 轮换不失效）；统一 helper 接到 retryFailed 与
//    ChatController / RoomChatController 的 retryOutbox 顶部（在线发送失败的未发送行也走这里）；flushQueuedSends 自动补发守卫未改；
//  - binary-upload-dynamic：二进制上传通道始终注入，由控制器在发送时按当前 imageLimits 判定，两条上传路径都门控；
//  - state-reply-generation-guard：state 应答带发起时的 probeGeneration，旧周期的迟到应答在 applyStateResult 入口丢弃。
// 断言只看词法扫描后的代码文本（注释与字符串字面量抹成空格）：注释或文案里的同名文本冒充不了代码。
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const ktDir = join(repoRoot, 'android/app/src/main/kotlin/work/keepwriting/dshanywhere')

/**
 * 单遍词法扫描，把注释与字符串 / 字符字面量的内容换成空格（换行保留），产出与源码等长的代码文本：
 * 括号配对与调用名查找只在这份上做。处理 Kotlin 的行注释、可嵌套块注释、raw 字符串、含 ${…} 模板的字符串与转义、字符字面量。
 */
function scan(src: string): string {
  const n = src.length
  const blank = new Uint8Array(n)
  const mark = (from: number, to: number): void => {
    for (let k = from; k < to; k++) blank[k] = 1
  }
  let i = 0
  while (i < n) {
    const c = src[i]!
    const d = src[i + 1]
    if (c === '/' && d === '/') {
      const start = i
      while (i < n && src[i] !== '\n') i++
      mark(start, i)
      continue
    }
    if (c === '/' && d === '*') {
      const start = i
      let depth = 0
      do {
        if (src[i] === '/' && src[i + 1] === '*') {
          depth++
          i += 2
        } else if (src[i] === '*' && src[i + 1] === '/') {
          depth--
          i += 2
        } else i++
      } while (i < n && depth > 0)
      mark(start, i)
      continue
    }
    if (c === '"') {
      const start = i
      if (d === '"' && src[i + 2] === '"') {
        i += 3
        while (i < n && !(src[i] === '"' && src[i + 1] === '"' && src[i + 2] === '"')) i++
        i = Math.min(n, i + 3)
        mark(start, i)
        continue
      }
      i++
      let templateDepth = 0
      while (i < n) {
        const ch = src[i]!
        if (ch === '\\') {
          i += 2
          continue
        }
        if (ch === '$' && src[i + 1] === '{') {
          templateDepth++
          i += 2
          continue
        }
        if (ch === '}' && templateDepth > 0) {
          templateDepth--
          i++
          continue
        }
        if (ch === '"') {
          i++
          if (templateDepth === 0) break
          while (i < n && src[i] !== '"') {
            if (src[i] === '\\') i++
            i++
          }
          i++
          continue
        }
        i++
      }
      mark(start, i)
      continue
    }
    if (c === "'") {
      const start = i
      i++
      while (i < n && src[i] !== "'") {
        if (src[i] === '\\') i++
        i++
      }
      i++
      mark(start, i)
      continue
    }
    i++
  }
  let out = ''
  for (let k = 0; k < n; k++) out += blank[k] ? (src[k] === '\n' ? '\n' : ' ') : src[k]
  return out
}

type Range = { start: number; end: number }

const codeOf = (name: string): string => scan(readFileSync(join(ktDir, name), 'utf8').replaceAll('\r\n', '\n'))
const text = (code: string, r: Range): string => code.slice(r.start, r.end)
const count = (s: string, needle: string): number => s.split(needle).length - 1
const norm = (s: string): string => s.replace(/\s+/g, ' ').trim()
const positions = (code: string, needle: string, from: number, to: number): number[] => {
  const hits: number[] = []
  for (let at = code.indexOf(needle, from); at >= 0 && at < to; at = code.indexOf(needle, at + 1)) hits.push(at)
  return hits
}

/** 从 openIdx（指向开符号）起做括号配对，返回闭符号后的位置。 */
function matching(src: string, openIdx: number, open: string, close: string): number {
  expect(src[openIdx], 'matching 必须指向开符号').toBe(open)
  let depth = 0
  for (let i = openIdx; i < src.length; i++) {
    if (src[i] === open) depth++
    else if (src[i] === close) {
      depth--
      if (depth === 0) return i + 1
    }
  }
  throw new Error('括号不配对')
}

/** 块体函数全文范围：签名 sig 在 code 中唯一，参数表配对后第一个 `{` 起到函数体配对结束；bodyOpen 指向函数体的 `{`。 */
function funRange(code: string, sig: string): Range & { bodyOpen: number } {
  const start = code.indexOf(sig)
  expect(start, `缺少 ${sig}`).toBeGreaterThanOrEqual(0)
  expect(code.indexOf(sig, start + 1), `${sig} 必须唯一`).toBe(-1)
  const paramsEnd = matching(code, start + sig.length - 1, '(', ')')
  const bodyOpen = code.indexOf('{', paramsEnd)
  return { start, end: matching(code, bodyOpen, '{', '}'), bodyOpen }
}

/** `anchor` 之后第一个 `{` 起的配对块，限定在 within 内。 */
function blockAfter(code: string, anchor: string, within: Range, from = within.start): Range {
  const at = code.indexOf(anchor, from)
  expect(at, `缺少 ${anchor}`).toBeGreaterThanOrEqual(from)
  expect(at, `${anchor} 必须在给定范围内`).toBeLessThan(within.end)
  const open = code.indexOf('{', at)
  return { start: open, end: matching(code, open, '{', '}') }
}

/** 名为 `name` 的构造调用的每一处实参表范围（`Name(` 起到配对的 `)`），前面不能紧跟标识符字符。 */
function callRanges(code: string, name: string): Range[] {
  const re = new RegExp(`(?<![A-Za-z0-9_])${name}\\(`, 'g')
  const out: Range[] = []
  for (const m of code.matchAll(re)) {
    const at = m.index!
    out.push({ start: at, end: matching(code, at + name.length, '(', ')') })
  }
  return out
}

/** 函数范围内恰一处 `val generation = probeGeneration.get()`：返回其位置，多了、少了或不是捕获语句都红。 */
function captureOf(code: string, within: Range, fn: string): number {
  const hits = positions(code, 'probeGeneration.get()', within.start, within.end)
  expect(hits.length, `${fn} 里 probeGeneration.get() 应恰一处，且是发起前的捕获`).toBe(1)
  const prefix = 'val generation = '
  expect(code.slice(hits[0]! - prefix.length, hits[0]!), `${fn}：应以 val generation = 捕获发起时的代际`).toBe(prefix)
  return hits[0]!
}

describe('fix-android-connection-state-guards：retryFailed 的首份 state 守卫', () => {
  it('retry-failed-first-state-guard：守卫在 ONLINE 判断之后、写线程认领之前；不在途先补拉 state，回 onStarted(false) 并 return；守卫内不认领、不派发', () => {
    const code = codeOf('NativeShell.kt')
    const fn = funRange(code, 'override fun retryFailed(')
    const online = blockAfter(code, 'if (status != DsbotConnection.Status.ONLINE)', fn, fn.start)
    const claim = 'graph.offlineWriter.execute {'
    expect(count(text(code, fn), claim), 'retryFailed 里应恰有一处写线程认领').toBe(1)
    const claimAt = code.indexOf(claim, fn.start)
    // fix-android-retry-before-first-state：统一 helper 判「在线但当前连接尚未应用在线 state」，不再只查 lastState == null（重连后旧快照非空）
    const cond = 'if (retryBlockedByPendingState())'
    const guards = positions(code, cond, fn.start, fn.end)
    expect(guards.length, 'retryFailed 里应恰有一处 if (retryBlockedByPendingState()) 守卫').toBe(1)
    expect(positions(code, 'if (lastState == null)', fn.start, fn.end).length, '守卫不得退回只查 lastState == null').toBe(0)
    const guard = blockAfter(code, cond, fn, fn.start)
    expect(online.start, '应先判断在线').toBeGreaterThan(fn.start)
    expect(guard.start, '守卫必须在 ONLINE 分支之后').toBeGreaterThan(online.end)
    expect(guard.end, '守卫必须在写线程认领之前').toBeLessThanOrEqual(claimAt)
    const g = norm(text(code, guard))
    expect(g, '守卫分支应只有：onStarted(false) → return（补拉在 helper 里）').toBe('{ executor.execute { onStarted(false) } return }')
    // 子断言：整体不符时给出具体原因
    expect(g, '应告知没开始（行保持未发送）').toContain('executor.execute { onStarted(false) }')
    expect(g.endsWith('return }'), '守卫必须以 return 结束，不进入认领 / 派发').toBe(true)
    expect(g.includes('fetchStateOnce('), '守卫分支不得内联补拉（统一在 helper）').toBe(false)
    expect(count(g, 'retryFailed('), '守卫内不得认领行').toBe(0)
    expect(count(g, 'dispatchQueuedRow('), '守卫内不得派发').toBe(0)
    expect(count(g, 'offlineWriter'), '守卫内不得进写线程').toBe(0)
  })
})

describe('fix-android-retry-before-first-state：首份 state 守卫按 stateReady 判定，覆盖全部未发送行重试入口', () => {
  it('retry-failed-pending-state-guard：stateReady 只随离开 ONLINE 失效；retryFailed 与两个控制器 retryOutbox 统一守卫；flush 未改', () => {
    const code = codeOf('NativeShell.kt')
    // 字段与谓词：各恰一处
    const field = 'private var stateReady = false'
    const predicate = 'private fun stateIsCurrent(): Boolean = lastState != null && stateReady'
    expect(count(code, field), 'stateReady 初值应为 false 且恰一处').toBe(1)
    expect(count(code, predicate), 'stateIsCurrent 应恰一处：lastState 非空且当前连接已应用 state').toBe(1)
    // 统一 helper：定义恰一处，函数体恰为「非在线不拦 → 已应用 state 不拦 → 不在途先补拉 → 拦」
    const helperSig = 'private fun retryBlockedByPendingState(): Boolean {'
    expect(count(code, helperSig), 'retryBlockedByPendingState 定义应恰一处').toBe(1)
    const helper = funRange(code, 'private fun retryBlockedByPendingState(')
    expect(norm(text(code, { start: helper.bodyOpen, end: helper.end })), 'helper 函数体应为：非在线不拦 → 已应用 state 不拦 → 不在途先补拉 → 拦').toBe(
      '{ if (status != DsbotConnection.Status.ONLINE) return false if (stateIsCurrent()) return false if (!stateFetchRunning) fetchStateOnce(null, null, quiet = true) return true }',
    )
    // onStatus：离开 ONLINE 即作废当前连接的 state 就绪，位于 status = next 之后（feed 轮换不改状态、不触发）
    const invalidate = 'if (next != DsbotConnection.Status.ONLINE) stateReady = false'
    const onStatus = funRange(code, 'override fun onStatus(')
    expect(count(text(code, onStatus), invalidate), 'onStatus 内应恰一处离开 ONLINE 的失效').toBe(1)
    const statusAt = code.indexOf('status = next', onStatus.bodyOpen)
    const invalidateAt = code.indexOf(invalidate, onStatus.start)
    expect(statusAt, 'onStatus 应有 status = next').toBeGreaterThan(onStatus.bodyOpen)
    expect(statusAt).toBeLessThan(onStatus.end)
    expect(invalidateAt, '失效行应在 status = next 之后').toBeGreaterThan(statusAt)
    expect(invalidateAt).toBeLessThan(onStatus.end)
    // applyStateResult：应用成功才就绪，位于状态 when 之后、scheduleAllChatPrefetch() 之前
    const ready = 'if (applied) stateReady = true'
    expect(count(code, ready), 'stateReady 置真应恰一处').toBe(1)
    const apply = funRange(code, 'private fun applyStateResult(')
    const readyAt = code.indexOf(ready)
    const stateWhen = blockAfter(code, 'when {', apply, apply.bodyOpen)
    const prefetchAt = code.indexOf('scheduleAllChatPrefetch()', apply.bodyOpen)
    expect(prefetchAt, 'applyStateResult 应调用 scheduleAllChatPrefetch()').toBeGreaterThan(stateWhen.end)
    expect(prefetchAt).toBeLessThan(apply.end)
    expect(readyAt, '置真应在状态 when 之后').toBeGreaterThan(stateWhen.end)
    expect(readyAt, '置真应在 scheduleAllChatPrefetch() 之前').toBeLessThan(prefetchAt)
    // 失效恰四处：onStatus / applyTeamContent / syncOrigin / onOfflineCacheCleared 各一处，后三处紧随 lastState 的清空或覆盖
    // 字段初值声明 private var stateReady = false 也含同一子串：全文件出现次数 − 声明次数 = 失效语句数
    expect(count(code, 'stateReady = false') - count(code, field), 'stateReady 失效语句应恰四处（不含字段初值声明）').toBe(4)
    for (const [sig, name] of [
      ['override fun onStatus(', 'onStatus'],
      ['private fun applyTeamContent(', 'applyTeamContent'],
      ['private fun syncOrigin(', 'syncOrigin'],
      ['private fun onOfflineCacheCleared(', 'onOfflineCacheCleared'],
    ] as const) {
      const range = funRange(code, sig)
      expect(positions(code, 'stateReady = false', range.start, range.end).length, `${name} 内应恰一处 stateReady = false`).toBe(1)
    }
    const team = funRange(code, 'private fun applyTeamContent(')
    const teamFull = code.indexOf('lastState = full', team.bodyOpen)
    expect(teamFull, 'applyTeamContent 应有 lastState = full').toBeGreaterThan(team.bodyOpen)
    expect(teamFull).toBeLessThan(team.end)
    expect(
      norm(code.slice(teamFull, code.indexOf('stateReady = false', team.start) + 'stateReady = false'.length)),
      'applyTeamContent：失效应紧随 lastState = full（离线回填不是当前连接的在线 state）',
    ).toBe('lastState = full stateReady = false')
    const sync = funRange(code, 'private fun syncOrigin(')
    const syncClear = blockAfter(code, 'if (origin != null && contentOrigin != null && contentOrigin != origin)', sync, sync.start)
    expect(positions(code, 'stateReady = false', syncClear.start, syncClear.end).length, 'syncOrigin：失效应在清空 lastState 的分支内').toBe(1)
    const cleared = funRange(code, 'private fun onOfflineCacheCleared(')
    const clearedBranch = blockAfter(code, 'if (offlineViewing)', cleared, cleared.start)
    expect(positions(code, 'stateReady = false', clearedBranch.start, clearedBranch.end).length, 'onOfflineCacheCleared：失效应在离线查看清空分支内').toBe(1)
    // retryFailed：统一 helper 守卫恰一处，在 ONLINE 分支之后、写线程认领之前；守卫体只回 onStarted(false) 并 return
    const retry = funRange(code, 'override fun retryFailed(')
    const online = blockAfter(code, 'if (status != DsbotConnection.Status.ONLINE)', retry, retry.start)
    const guards = positions(code, 'if (retryBlockedByPendingState()) {', retry.start, retry.end)
    expect(guards.length, 'retryFailed 里应恰一处 if (retryBlockedByPendingState()) { 守卫').toBe(1)
    const guard = blockAfter(code, 'if (retryBlockedByPendingState()) {', retry, retry.start)
    const claimAt = code.indexOf('graph.offlineWriter.execute {', retry.start)
    expect(claimAt, 'retryFailed 里应有写线程认领').toBeGreaterThan(retry.start)
    expect(guard.start, '守卫必须在 ONLINE 分支之后').toBeGreaterThan(online.end)
    expect(guard.end, '守卫必须在写线程认领之前').toBeLessThanOrEqual(claimAt)
    const g = norm(text(code, guard))
    expect(g, '守卫体应为：回 onStarted(false) → return（补拉在 helper 里）').toBe('{ executor.execute { onStarted(false) } return }')
    expect(g.includes('fetchStateOnce('), 'retryFailed 守卫体不得内联补拉（统一在 helper）').toBe(false)
    expect(count(g, 'retryFailed('), '守卫内不得认领行').toBe(0)
    expect(count(g, 'dispatchQueuedRow('), '守卫内不得派发').toBe(0)
    expect(count(g, 'offlineWriter'), '守卫内不得进写线程').toBe(0)
    // 接线：bot / agent / room 三处控制器构造各注入一次 helper
    const wire = 'retryBlockedByPendingState = ::retryBlockedByPendingState'
    expect(count(code, wire), 'NativeShell 应恰三处注入 retryBlockedByPendingState（bot / agent / room）').toBe(3)
    for (const [ctor, n] of [
      ['ChatController', 2],
      ['RoomChatController', 1],
    ] as const) {
      const ctors = callRanges(code, ctor)
      expect(ctors.length, `${ctor} 构造处数`).toBe(n)
      for (const r of ctors) expect(count(text(code, r), wire), `${ctor} 构造应恰注入一次 retryBlockedByPendingState`).toBe(1)
    }
    // 两个控制器：构造参数缺省 false；retryOutbox 顶部守卫位于队列行判定与 FAILED entry 分支之前，只提示并 return@Runnable
    const notice = '尚未连接或该条已不在未发送状态，稍后再试'
    for (const name of ['ChatController.kt', 'RoomChatController.kt'] as const) {
      const raw = readFileSync(join(ktDir, name), 'utf8').replaceAll('\r\n', '\n')
      const ctl = scan(raw)
      expect(count(ctl, 'retryBlockedByPendingState: () -> Boolean = { false }'), `${name} 应恰一处构造参数 retryBlockedByPendingState（缺省 false 不拦）`).toBe(1)
      const retryOutbox = funRange(ctl, 'fun retryOutbox(')
      const tops = positions(ctl, 'if (retryBlockedByPendingState()) {', retryOutbox.start, retryOutbox.end)
      expect(tops.length, `${name}.retryOutbox 应恰一处守卫`).toBe(1)
      const top = blockAfter(ctl, 'if (retryBlockedByPendingState()) {', retryOutbox, retryOutbox.start)
      const queueCheck = ctl.indexOf('SendQueue.isQueueEntry(', retryOutbox.bodyOpen)
      const failedEntry = ctl.indexOf('outboxStore.get(', retryOutbox.bodyOpen)
      expect(queueCheck, `${name}.retryOutbox 应有队列行判定`).toBeGreaterThan(retryOutbox.bodyOpen)
      expect(failedEntry, `${name}.retryOutbox 应有 FAILED entry 分支`).toBeGreaterThan(retryOutbox.bodyOpen)
      expect(top.start, `${name}.retryOutbox 守卫应在 execute 开头`).toBeGreaterThan(retryOutbox.bodyOpen)
      expect(top.end, `${name}.retryOutbox 守卫必须在队列行判定之前`).toBeLessThanOrEqual(queueCheck)
      expect(top.end, `${name}.retryOutbox 守卫必须在 FAILED entry 分支之前`).toBeLessThanOrEqual(failedEntry)
      const tg = norm(text(ctl, top))
      expect(tg, `${name}.retryOutbox 守卫体形状应为：提示 → noticeIsLoadError = false → return@Runnable`).toBe('{ notice = tr( , ) noticeIsLoadError = false return@Runnable }')
      expect(raw.slice(top.start, top.end), `${name}.retryOutbox 守卫应含既有提示文案`).toContain(notice)
      expect(count(tg, 'isQueueEntry('), `${name} 守卫内不得认领队列行`).toBe(0)
      expect(count(tg, 'takeFailed('), `${name} 守卫内不得移出队列`).toBe(0)
      expect(count(tg, 'dispatch('), `${name} 守卫内不得派发`).toBe(0)
    }
    // flushQueuedSends：自动补发守卫保持不动（本单不拦自动补发，也不拦直接发送新消息）
    const flushText = text(code, funRange(code, 'private fun flushQueuedSends('))
    expect(count(flushText, 'if (lastState == null && stateFetchRunning) {'), 'flushQueuedSends 的自动补发守卫应保持且恰一处').toBe(1)
    expect(count(code, 'if (lastState == null && stateFetchRunning) {'), '全文件该自动补发守卫应恰一处').toBe(1)
    expect(flushText.includes('stateReady'), 'flushQueuedSends 不得引用 stateReady').toBe(false)
    expect(flushText.includes('retryBlockedByPendingState'), 'flushQueuedSends 不得调用统一守卫').toBe(false)
  })
})

describe('fix-android-connection-state-guards：二进制上传按发送时的 limits 动态判定', () => {
  it('binary-upload-dynamic：NativeShell 恰两处 binaryUpload = ::binaryUploadChannel（bot / room），agent 控制器不接且无构造期门控；两控制器都定义 binaryUploadEnabled，两条上传路径都经它门控', () => {
    const shellCode = codeOf('NativeShell.kt')
    // 装配：通道始终注入，不再按构造时的 state 快照决定
    expect(count(shellCode, 'binaryUpload = ::binaryUploadChannel'), 'NativeShell 里 binaryUpload = ::binaryUploadChannel 应恰两处').toBe(2)
    expect(shellCode.includes('binaryUploadAvailable'), 'NativeShell 不得再有 binaryUploadAvailable()（构造期门控与该函数都已删除）').toBe(false)
    const chatCalls = callRanges(shellCode, 'ChatController')
    const roomCalls = callRanges(shellCode, 'RoomChatController')
    expect(chatCalls.length, 'ChatController( 构造应恰两处：bot 聊天与 agent 聊天').toBe(2)
    expect(roomCalls.length, 'RoomChatController( 构造应恰一处').toBe(1)
    const isAgent = (r: Range): boolean => /agent\s*=\s*true/.test(text(shellCode, r))
    const agent = chatCalls.filter(isAgent)
    const bot = chatCalls.filter((r) => !isAgent(r))
    expect(agent.length, '应恰有一处 agent = true 的 ChatController 构造').toBe(1)
    expect(bot.length, '应恰有一处非 agent 的 ChatController 构造').toBe(1)
    expect(count(text(shellCode, bot[0]!), 'binaryUpload = ::binaryUploadChannel'), 'bot 聊天控制器应注入二进制上传通道').toBe(1)
    expect(count(text(shellCode, roomCalls[0]!), 'binaryUpload = ::binaryUploadChannel'), '群聊控制器应注入二进制上传通道').toBe(1)
    expect(count(text(shellCode, agent[0]!), 'binaryUpload'), 'agent 聊天为纯文字，构造不得含 binaryUpload').toBe(0)
    // 控制器：发送时按当前 imageLimits 判定，两条上传路径都经它门控
    const definition = 'private fun binaryUploadEnabled(): Boolean = binaryUpload != null && work.keepwriting.core.StagedAttachments.binaryUploadAvailable(imageLimits())'
    for (const [name, controller] of [['ChatController.kt', codeOf('ChatController.kt')], ['RoomChatController.kt', codeOf('RoomChatController.kt')]] as const) {
      expect(count(norm(controller), definition), `${name} 应恰定义一次 binaryUploadEnabled()，按当前 imageLimits() 判定`).toBe(1)
      const queued = funRange(controller, 'private fun uploadQueuedMedia(')
      const queuedText = text(controller, queued)
      expect(count(queuedText, 'binaryUploadEnabled()'), `${name} uploadQueuedMedia 应恰经一处 binaryUploadEnabled() 门控`).toBe(1)
      expect(queuedText, `${name} uploadQueuedMedia：binaryFirst 应取 binaryUploadEnabled()`).toMatch(/^[ \t]*val\s+binaryFirst\s*=\s*binaryUploadEnabled\(\)[ \t]*$/m)
      expect(/\bval\s+limits\b/.test(queuedText), `${name} uploadQueuedMedia 不再残留 val limits`).toBe(false)
      expect(queuedText.includes('binaryUploadAvailable('), `${name} uploadQueuedMedia 不得绕过 binaryUploadEnabled()`).toBe(false)
      const attachment = funRange(controller, 'private fun uploadAttachment(')
      const attachmentText = text(controller, attachment)
      expect(count(attachmentText, 'val channel = binaryUpload'), `${name} uploadAttachment 应保留 val channel = binaryUpload（智能转换所需）`).toBe(1)
      expect(
        norm(attachmentText),
        `${name} uploadAttachment 普通文件二进制分支应为 !att.isImage && channel != null && binaryUploadEnabled() && att.bytes != null`,
      ).toContain('if (!att.isImage && channel != null && binaryUploadEnabled() && att.bytes != null) {')
      expect(count(attachmentText, 'binaryUploadEnabled()'), `${name} uploadAttachment 应恰经一处 binaryUploadEnabled() 门控`).toBe(1)
    }
  })
})

describe('fix-android-connection-state-guards：state 应答的连接代际守卫', () => {
  it('state-reply-generation-guard：applyStateResult 首行（refreshing = false 之前）丢弃 generation 不符的迟到应答；fetchStateOnce / refreshStateQuietly / pollTick 都在派发前捕 generation 并传入', () => {
    const code = codeOf('NativeShell.kt')
    const apply = funRange(code, 'private fun applyStateResult(')
    expect(norm(text(code, { start: apply.start, end: apply.bodyOpen })), 'applyStateResult 签名').toBe(
      'private fun applyStateResult(reply: StateReply, quiet: Boolean, generation: Long)',
    )
    expect(norm(code.slice(apply.bodyOpen, apply.end)), '方法体最前、refreshing = false 之前应比较 generation 与当前 probeGeneration').toMatch(
      /^\{ if \(generation != probeGeneration\.get\(\)\) return refreshing = false/,
    )
    // 三处调用都传入捕获的 generation（签名里的那一处不算调用）
    const name = 'applyStateResult('
    const calls = positions(code, name, 0, code.length).filter((p) => p < apply.start || p >= apply.bodyOpen)
    expect(calls.length, 'applyStateResult 应恰有三处调用（三个入口）').toBe(3)
    const shapes = new Set(calls.map((p) => norm(text(code, { start: p, end: matching(code, p + name.length - 1, '(', ')') }))))
    expect(shapes, '三处调用应为 (reply, quiet, generation) / (parsed, quiet = true, generation) / (reply, quiet = true, generation)').toEqual(
      new Set(['applyStateResult(reply, quiet, generation)', 'applyStateResult(parsed, quiet = true, generation)', 'applyStateResult(reply, quiet = true, generation)']),
    )
    // fetchStateOnce：置在途之后、投 worker 之前取
    const fetch = funRange(code, 'private fun fetchStateOnce(')
    const running = code.indexOf('stateFetchRunning = true', fetch.start)
    expect(running, 'fetchStateOnce 应置 stateFetchRunning = true').toBeGreaterThan(fetch.start)
    const worker = blockAfter(code, 'stateFetchWorker.execute', fetch, fetch.start)
    const fetchCapture = captureOf(code, fetch, 'fetchStateOnce')
    expect(fetchCapture, 'fetchStateOnce：置在途之后才取 generation').toBeGreaterThan(running)
    expect(fetchCapture, 'fetchStateOnce：投 worker 之前取 generation').toBeLessThan(worker.start)
    const fetchCallback = blockAfter(code, 'executor.execute', worker, worker.start)
    expect(count(text(code, fetchCallback), 'probeGeneration.get()'), 'fetchStateOnce 回投回调里不得才取 generation（守卫会永远放行）').toBe(0)
    expect(norm(text(code, fetchCallback))).toContain('else { applyStateResult(reply, quiet, generation) }')
    // refreshStateQuietly / pollTick：派发 readExecutor 之前取
    for (const [fn, sig, call] of [
      ['refreshStateQuietly', 'private fun refreshStateQuietly(', 'if (!stopped) applyStateResult(parsed, quiet = true, generation)'],
      ['pollTick', 'private fun pollTick(', 'if (status == DsbotConnection.Status.ONLINE && reply != null) applyStateResult(reply, quiet = true, generation)'],
    ] as const) {
      const range = funRange(code, sig)
      const capture = captureOf(code, range, fn)
      const read = blockAfter(code, 'readExecutor.execute', range, range.start)
      expect(capture, `${fn}：派发 readExecutor 之前取 generation`).toBeLessThan(read.start)
      const callback = blockAfter(code, 'executor.execute', read, read.start)
      expect(count(text(code, callback), 'probeGeneration.get()'), `${fn} 回投回调里不得才取 generation（守卫会永远放行）`).toBe(0)
      expect(norm(text(code, callback)), `${fn} 回投回调应为完整的受守卫调用，并传入捕获的 generation`).toContain(call)
    }
  })
})
