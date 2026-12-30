import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * fix-android-load-earlier-stale-guard 源码结构断言：ChatController / RoomChatController 的 loadEarlier() 过期应答守卫。
 * 只读 Kotlin 源码文本（不编译）；按 design 锁定「先置位、后捕获代际、再捕获其余」「回调前三句守卫及其先后」与「重置点恰好两处 / 一处」，而不是只数关键字。
 * 线程交错本身（实现评审 R1 的 M1）源码文本看不到，这里锁的是防卡死的次序：置位在途标记必须早于捕获代际。
 * 换分段次序锁（fix-android-open-part-order-lock）：ChatController.openPart 先改 viewPart → 作废代际 invalidate(id) → openOnExecutor；只锁次序与各恰 1 处（现三处次序都对、无现存 bug，属回归防护）。
 * 铁匠 R1 扩范围：同条 it 并锁 send() 的回最新段块（`if (!agent && viewPart != null)`，此前无守卫；离线带附件的回最新段已由 android-offline-queue-robustness 锁住）；两处都先经 statements() 去注释再 inOrder/count。
 * 写法沿用 scripts/android-offline-queue-robustness.test.mts 的 read / funBody / braceBlock / inOrder（本文件自带一份，不改既有测试）。
 */
const KOTLIN = 'android/app/src/main/kotlin/work/keepwriting/dshanywhere'
const read = (file: string) => readFileSync(resolve(process.cwd(), KOTLIN, file), 'utf8')

/** 代际声明：UI 线程读取、executor 线程递增，必须 volatile。 */
const GEN_DECL = '@Volatile private var loadEarlierGen = 0'

/** 从签名处起到配对的右花括号（这几段源码的字符串 / 注释里没有不配对的花括号）。 */
function funBody(src: string, signature: string): string {
  const at = src.indexOf(signature)
  if (at < 0) throw new Error(`未找到 ${signature}`)
  let depth = 0
  for (let i = src.indexOf('{', at); i < src.length; i++) {
    const c = src[i]
    if (c === '{') depth++
    else if (c === '}') {
      depth--
      if (depth === 0) return src.slice(at, i + 1)
    }
  }
  throw new Error(`括号未配对 ${signature}`)
}

/** 从 blockAt（某个 `if (...) {` / lambda 的起点）起，到与它第一个 `{` 配对的 `}`。 */
function braceBlock(src: string, blockAt: number): string {
  const open = src.indexOf('{', blockAt)
  let depth = 0
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}') {
      depth--
      if (depth === 0) return src.slice(blockAt, i + 1)
    }
  }
  throw new Error('括号未配对')
}

/** 按「出现顺序」断言一组片段依次出现，返回各自下标。 */
function inOrder(text: string, parts: string[], what: string): number[] {
  let from = 0
  const at: number[] = []
  for (const p of parts) {
    const i = text.indexOf(p, from)
    expect(i, `${what}：缺少或顺序不对「${p}」（应在前一片段之后）`).toBeGreaterThanOrEqual(0)
    at.push(i)
    from = i + p.length
  }
  return at
}

const count = (text: string, needle: string) => text.split(needle).length - 1

/** 去掉行尾 `//` 注释与空行并逐行 trim（字符串字面量里的 `//` 不动），得到按行排列的语句。 */
function statements(block: string): string[] {
  const out: string[] = []
  for (const raw of block.split('\n')) {
    let line = ''
    let quote = ''
    for (let i = 0; i < raw.length; i++) {
      const c = raw[i]
      if (quote) {
        line += c
        if (c === '\\') {
          line += raw[++i] ?? ''
          continue
        }
        if (c === quote) quote = ''
      } else if (c === '"' || c === "'") {
        quote = c
        line += c
      } else if (c === '/' && raw[i + 1] === '/') {
        break
      } else {
        line += c
      }
    }
    const trimmed = line.trim()
    if (trimmed) out.push(trimmed)
  }
  return out
}

/** `api(...) { res -> ... }` 的 lambda 体（不含首尾花括号）。 */
function apiCallback(fun: string, callHead: string, what: string): string {
  const at = fun.indexOf(callHead)
  if (at < 0) throw new Error(`${what}：未找到 ${callHead}`)
  const call = braceBlock(fun, at)
  const open = call.indexOf('{ res ->')
  expect(open, `${what}：lambda 起点须在调用内`).toBeGreaterThan(0)
  return call.slice(open + '{ res ->'.length, call.length - 1)
}

/** 定位全文件唯一的块起点并返回该块；不唯一时直接失败（防止锁到别处）。 */
function uniqueBlock(src: string, head: string, what: string): string {
  expect(count(src, head), `${what}：「${head}」须恰好出现 1 处`).toBe(1)
  return braceBlock(src, src.indexOf(head))
}

describe('loadEarlier 过期应答守卫（fix-android-load-earlier-stale-guard）', () => {
  it('chat-load-earlier-stale-guard：先置位、后捕获 gen、再捕获其余；回调前三句依次为代际/会话/视图守卫、复位 loadingEarlier、游标守卫，且都早于任何写入', () => {
    const src = read('ChatController.kt')
    expect(count(src, GEN_DECL), '代际须 volatile：UI 线程读取、executor 线程递增').toBe(1)
    const fun = funBody(src, 'fun loadEarlier() {')
    // R2 返工（all-platform-chat-cache-first）：离线时经 cache-only 读回调，回调体收敛到共用的 handle lambda
    const callHead = 'val handle: (DsbotApi.Result) -> Unit = handle@{ res ->'
    const apiAt = fun.indexOf(callHead)
    expect(apiAt, 'loadEarlier 仍保留同一应答处理回调').toBeGreaterThan(0)
    const before = fun.slice(0, apiAt)
    inOrder(
      before,
      [
        // R2 返工（all-platform-chat-cache-first）：会话标识接受只读缓存会话标识 cachedSessionId（离线缓存会话也能加载更早）
        'if (loadingEarlier || earlierCursor == null || botId == null) return',
        'loadingEarlier = true',
        'val gen = loadEarlierGen',
        'val sid = currentSessionId ?: cachedSessionId ?: run { loadingEarlier = false; return }',
        'val cursor = earlierCursor ?: run { loadingEarlier = false; return }',
        'val target = botId ?: run { loadingEarlier = false; return }',
        'val part = viewPart',
      ],
      'Chat 发请求前（置位须早于捕获 gen，gen 须早于其余捕获）',
    )
    expect(count(fun, 'loadingEarlier = true'), '每次请求只置位一次').toBe(1)

    const cb = apiCallback(fun, callHead, 'Chat loadEarlier')
    const guard = 'if (gen != loadEarlierGen || botId != target || viewPart != part) return@handle'
    const cursorGuard = 'if (earlierCursor != cursor) return@handle'
    expect(statements(cb).slice(0, 3), '回调去注释/空行后的前三条语句').toEqual([guard, 'loadingEarlier = false', cursorGuard])
    inOrder(
      cb,
      [guard, 'loadingEarlier = false', cursorGuard, 'when (res) {', 'DsbotModels.decodeChatPage', 'rows =', 'earlierCursor =', 'saveToCache()', 'notice ='],
      'Chat loadEarlier 回调',
    )
  })

  it('chat-load-earlier-reset-points：切聊天分支、invalidate(id) 与 clearOfflineCaches 三处都重置；loadEarlierGen++ 全文件恰 3 处、loadingEarlier = false 恰 7 处', () => {
    const src = read('ChatController.kt')
    const switched = uniqueBlock(src, 'if (botId != id) {', 'Chat 切聊天分支')
    // 切换入口次序锁（fix-android-load-earlier-list-gen，stale-guard CLOSURE §6 #5）：先改目标 → 作废代际 → 复位在途标记
    inOrder(switched, ['botId = id', 'loadEarlierGen++', 'loadingEarlier = false'], 'Chat 切聊天分支（先改目标→作废代际→复位在途）')
    expect(funBody(src, 'private fun openOnExecutor('), '切聊天分支须在 openOnExecutor 内').toContain('if (botId != id) {')
    const invalidated = funBody(src, 'private fun invalidate(id: String) {')
    inOrder(invalidated, ['loadEarlierGen++', 'loadingEarlier = false'], 'invalidate(id)')
    // R2 返工（all-platform-chat-cache-first）：清缓存也要作废在途更早分页并复位在途标记
    const cleared = funBody(src, 'fun clearOfflineCaches()')
    inOrder(cleared, ['loadEarlierGen++', 'loadingEarlier = false'], 'clearOfflineCaches()')
    expect(count(src, 'loadEarlierGen++'), 'Chat 的重置点恰 3 处（openOnExecutor 切聊天 + invalidate + clearOfflineCaches），不得在 openPart / 发送路径另加').toBe(3)
    expect(count(src, 'loadingEarlier = false'), 'Chat 的 loadingEarlier 复位恰 7 处（三处重置点 + 回调 + 三处捕获到 null 的复位）').toBe(7)
  })

  it('room-load-earlier-stale-guard：先置位、后捕获 gen、再捕获其余；回调前三句依次为代际/群守卫、复位 loadingEarlier、游标守卫，且都早于任何写入', () => {
    const src = read('RoomChatController.kt')
    expect(count(src, GEN_DECL), '代际须 volatile：UI 线程读取、executor 线程递增').toBe(1)
    const fun = funBody(src, 'fun loadEarlier() {')
    // R3 返工（all-platform-chat-cache-first）：离线经 cache-only 读回调，回调体收敛到共用的 handle lambda
    const callHead = 'val handle: (DsbotApi.Result) -> Unit = handle@{ res ->'
    const apiAt = fun.indexOf(callHead)
    expect(apiAt, 'loadEarlier 仍保留同一应答处理回调').toBeGreaterThan(0)
    const before = fun.slice(0, apiAt)
    inOrder(
      before,
      [
        'if (loadingEarlier || roomId == null || cursor == null) return',
        'loadingEarlier = true',
        'val gen = loadEarlierGen',
        'val id = roomId ?: run { loadingEarlier = false; return }',
        'val cur = cursor ?: run { loadingEarlier = false; return }',
      ],
      'Room 发请求前（置位须早于捕获 gen，gen 须早于其余捕获）',
    )
    expect(count(fun, 'loadingEarlier = true'), '每次请求只置位一次').toBe(1)

    const cb = apiCallback(fun, callHead, 'Room loadEarlier')
    const guard = 'if (gen != loadEarlierGen || roomId != id) return@handle'
    const cursorGuard = 'if (cursor != cur) return@handle'
    expect(statements(cb).slice(0, 3), '回调去注释/空行后的前三条语句').toEqual([guard, 'loadingEarlier = false', cursorGuard])
    inOrder(
      cb,
      [guard, 'loadingEarlier = false', cursorGuard, 'when (res) {', 'RoomChat.decodeRoomPage', 'rows =', 'serverCount +=', 'cursor =', 'saveToCache()', 'notice ='],
      'Room loadEarlier 回调',
    )
  })

  it('room-load-earlier-reset-on-switch：切群块在读缓存前重置、clearOfflineCaches 也重置；loadEarlierGen++ 恰 2 处、loadingEarlier = false 恰 5 处', () => {
    const src = read('RoomChatController.kt')
    const switched = uniqueBlock(src, 'if (roomId != id) {', 'Room 切群块')
    // 切换入口次序锁（fix-android-load-earlier-list-gen，stale-guard CLOSURE §6 #5）：先改目标 → 作废代际 → 复位在途标记 → 再读缓存
    const [idAt, genAt, flagAt, hitAt] = inOrder(switched, ['roomId = id', 'loadEarlierGen++', 'loadingEarlier = false', 'val hit = cache[k]'], 'Room 切群块（先改目标→作废代际→复位在途）')
    expect(idAt, '须先改目标再作废代际').toBeGreaterThan(0)
    expect(genAt).toBeGreaterThan(idAt)
    expect(flagAt).toBeLessThan(hitAt)
    expect(funBody(src, 'private fun openOnExecutor('), '切群块须在 openOnExecutor 内').toContain('if (roomId != id) {')
    // R2 返工（all-platform-chat-cache-first）：清缓存也要作废在途更早分页并复位在途标记
    const cleared = funBody(src, 'fun clearOfflineCaches()')
    inOrder(cleared, ['loadEarlierGen++', 'loadingEarlier = false'], 'clearOfflineCaches()')
    expect(count(src, 'loadEarlierGen++'), 'Room 的重置点恰 2 处（切群块 + clearOfflineCaches）').toBe(2)
    expect(count(src, 'loadingEarlier = false'), 'Room 的 loadingEarlier 复位恰 5 处（两处重置点 + 回调 + 两处捕获到 null 的复位），未命中分支的重复已删').toBe(5)
  })

  it('chat-open-part-order：换分段先改 viewPart、再 invalidate(id)、再 openOnExecutor（换分段次序锁）', () => {
    const src = read('ChatController.kt')
    // 先经 statements() 去注释再匹配：整行注释掉的语句不会假绿、注释里提到片段也不会误红（铁匠 R1 NIT 1）
    const body = statements(funBody(src, 'fun openPart(partIndex: Int, total: Int) {')).join('\n')
    // 换分段次序锁（fix-android-open-part-order-lock）：与切聊天 / 切群入口同口径——先改目标（视图分段）→ 作废代际 → 再打开。
    // 锁的是现状约定（现次序正确、无现存 bug），不主张另一种次序一定出错；线程交错本身源码文本看不到。
    inOrder(body, ['val id = botId ?: return@Runnable', 'viewPart = if (partIndex >= total - 1) null else partIndex', 'invalidate(id)', 'openOnExecutor(id,'], 'openPart（先改 viewPart→作废代际→openOnExecutor）')
    expect(count(body, 'viewPart ='), 'openPart 里 viewPart 赋值恰 1 处（换分段只在这里改目标分段）').toBe(1)
    expect(count(body, 'invalidate(id)'), 'openPart 里 invalidate(id) 恰 1 处（换分段只作废一次代际）').toBe(1)
    // 旧分段视图里发送时的「回到最新段」是同一种换分段（铁匠 R1 ⑤ 并入）；离线带附件的回最新段已由 android-offline-queue-robustness 锁住，这里不重复
    const sendFun = funBody(src, 'fun send(text: String, mode: String? = null, requestId: String? = null): Boolean {')
    const back = statements(uniqueBlock(sendFun, 'if (!agent && viewPart != null) {', 'send() 回最新段块')).join('\n')
    inOrder(back, ['val id = botId ?: return@Runnable', 'viewPart = null', 'invalidate(id)', 'openOnExecutor(id, jump = true)'], 'send() 回最新段（先改 viewPart→作废代际→openOnExecutor）')
    expect(count(back, 'viewPart = null'), 'send() 回最新段 viewPart 赋值恰 1 处').toBe(1)
    expect(count(back, 'invalidate(id)'), 'send() 回最新段 invalidate(id) 恰 1 处').toBe(1)
  })
})
