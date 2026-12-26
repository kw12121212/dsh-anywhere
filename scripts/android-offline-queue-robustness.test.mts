import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * fix-android-offline-queue-robustness 源码结构断言：四处 Android 离线队列 / 阅读锚点 / 重连健壮性修复。
 * 只读 Kotlin 源码文本（不编译）；按 design 锁定「切段时机」「代际清理顺序」「leaveOffline 触发条件」，而不只是关键字。
 */
const KOTLIN = 'android/app/src/main/kotlin/work/keepwriting/dshanywhere'
const read = (file: string) => readFileSync(resolve(process.cwd(), KOTLIN, file), 'utf8')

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

describe('Android 离线转写行被清除时回调 onDone（fix-android-offline-queue-robustness）', () => {
  it('transcribe-onDone-fallback：transcribeQueuedRow 的 !written 分支在 executor 上调用 onDone(REJECTED) 后返回，并说明行已不在队列', () => {
    const body = funBody(read('NativeShell.kt'), 'private fun transcribeQueuedRow(')
    const writtenAt = body.indexOf('val written = graph.sendQueue.updateTranscribed(row.id, text, text)')
    expect(writtenAt, '先写回文字').toBeGreaterThanOrEqual(0)
    const after = body.slice(writtenAt)
    const [guardAt, , returnAt, changedAt, dispatchAt] = inOrder(
      after,
      [
        'if (!written) {',
        'onDone(work.keepwriting.core.SendOutcome.REJECTED)',
        'return@execute',
        'onSendQueueChanged()',
        'dispatchQueuedRow(',
      ],
      '!written 分支',
    )
    const guard = braceBlock(after, guardAt)
    expect(guard, '!written 分支里不再往下发这一行').not.toContain('dispatchQueuedRow(')
    // 不再是静默返回
    expect(after).not.toContain('if (!written) return@execute')
    // 回调发生在 executor 块内：guard 之前最近的 executor.execute { 与 guard 在同一个块里
    const executorAt = after.lastIndexOf('executor.execute {', guardAt)
    expect(executorAt, '!written 分支须在 executor 上').toBeGreaterThanOrEqual(0)
    const executorBlock = braceBlock(after, executorAt)
    expect(executorBlock.indexOf('onDone(work.keepwriting.core.SendOutcome.REJECTED)')).toBeGreaterThan(0)
    // 说明注释（行已不在队列 / markFailed 空操作 / 不误触草稿回退 / 释放 flushing）与分支同一个 executor 块
    expect(executorBlock, '要说明行已不在队列').toMatch(/行已不在队列/)
    expect(executorBlock, '要说明 markFailed 空操作').toMatch(/markFailed/)
    expect(executorBlock, '要说明不误触草稿回退').toMatch(/草稿回退/)
    expect(executorBlock, '要说明释放 flushing').toMatch(/flushing/)
    expect(returnAt).toBeLessThan(changedAt)
    expect(changedAt).toBeLessThan(dispatchAt)
  })
})

describe('离线带附件发送在旧分段视图时切回最新段（fix-android-offline-queue-robustness）', () => {
  it('offline-media-viewpart：sendOfflineWithMedia 的切段只在 queue.enqueue 成功回调内、stageMedia 之后，入口不切段', () => {
    const body = funBody(read('ChatController.kt'), 'private fun sendOfflineWithMedia(')
    const [stageAt, enqueueAt, okArrowAt, okAt] = inOrder(
      body,
      ['queue.stageMedia(', 'queue.enqueue(', ') { ok ->', 'if (ok) {'],
      '入队流程',
    )
    // 入口（到暂存之前）不切段：预检 / 暂存失败不跳走
    expect(body.slice(0, stageAt), '入口不得切段').not.toContain('viewPart = null')
    expect(body.slice(stageAt, enqueueAt), '暂存与入队之间也不切段').not.toContain('viewPart = null')
    const okBlock = braceBlock(body, okAt)
    inOrder(
      okBlock,
      ['!agent && viewPart != null', 'botId == id', 'viewPart = null', 'invalidate(id)', 'openOnExecutor(id, jump = true)'],
      '入队成功回调',
    )
    // 全函数只在成功回调里切一次
    expect(body.match(/viewPart = null/g)).toHaveLength(1)
    expect(okArrowAt).toBeGreaterThan(enqueueAt)
    expect(okAt).toBeGreaterThan(okArrowAt)
  })
})

describe('阅读锚点水合防重入与代际（fix-android-offline-queue-robustness）', () => {
  const controllers: Array<[string, 'botId' | 'roomId', number]> = [
    ['ChatController.kt', 'botId', 2],
    ['RoomChatController.kt', 'roomId', 1],
  ]
  for (const [file, idExpr, minResets] of controllers) {
    it(`hydrating-anchor-guard：${file} 有单调 anchorHydrationGen，open 路径重置，resolvePendingAnchor 顶部守卫且回调先判代际与 ${idExpr}`, () => {
      const src = read(file)
      expect(src, '代际字段').toMatch(/private var anchorHydrationGen\s*=\s*0/)

      // open 路径的重置块：prefetchedEarlier.clear() → pendingAnchor = null → 代际 +1、清锁（换会话后旧水合回调必须作废）
      const openResets =
        src.match(/prefetchedEarlier\.clear\(\)\s*\n\s*pendingAnchor = null[^\n]*\n\s*anchorHydrationGen\+\+[^\n]*\n\s*hydratingAnchor = false/g) || []
      expect(openResets, 'open 清 pendingAnchor 处要同步 anchorHydrationGen++ 与 hydratingAnchor = false').toHaveLength(1)
      // 每一处代际重置之后紧跟着清锁
      const resets = [...src.matchAll(/anchorHydrationGen\+\+/g)]
      expect(resets.length, '代际重置次数').toBeGreaterThanOrEqual(minResets)
      for (const m of resets) {
        const tail = src.slice(m.index! + 'anchorHydrationGen++'.length)
        expect(tail, 'anchorHydrationGen++ 之后要紧跟 hydratingAnchor = false').toMatch(/^(?:[ \t]*\/\/[^\n]*)?\n\s*hydratingAnchor = false/)
      }
      // 代际只在声明处初始化、只增不减、不从外部赋值
      expect((src.match(/anchorHydrationGen\s*=/g) || []).length, 'anchorHydrationGen 只在声明处赋值').toBe(1)
      expect(src).not.toMatch(/anchorHydrationGen--/)

      const body = funBody(src, 'private fun resolvePendingAnchor(')
      // all-platform-chat-cache-first：fetchEarlierForAnchor 增加 cacheOnly 参数（缓存优先阶段只读本地缓存）；
      // R3：缓存阶段与网络阶段共享 HYDRATE_PAGES 总预算，实际发起一页读取才扣预算（不再按 pagesLeft 参数递归）。
      const [guardAt, idAt, startAt, trueAt, cbAt, checkAt, clearAt, budgetAt, recurseAt] = inOrder(
        body,
        [
          'if (hydratingAnchor) return',
          `val id = ${idExpr} ?: return`,
          'val gen = ++anchorHydrationGen',
          'hydratingAnchor = true',
          'fetchEarlierForAnchor(id, gen, cacheOnly) { ok ->',
          `if (gen != anchorHydrationGen || ${idExpr} != id) return@fetchEarlierForAnchor`,
          'hydratingAnchor = false',
          'anchorHydrationBudget -= 1',
          'if (ok) resolvePendingAnchor(cacheOnly)',
        ],
        'resolvePendingAnchor',
      )
      // 守卫是函数体的第一条语句
      expect(body.slice(body.indexOf('{', 0) + 1, guardAt).trim(), '重入守卫要在函数顶部').toBe('')
      expect(guardAt).toBeLessThan(idAt)
      expect(startAt).toBeLessThan(trueAt)
      // 回调：先判代际 / 会话，再清锁，再递归或回落
      const callback = braceBlock(body, cbAt)
      expect(clearAt, '清锁要在回调里').toBeGreaterThan(cbAt)
      expect(clearAt, '回调里要清锁').toBeLessThan(cbAt + callback.length)
      // 判代际 / 会话的那一行之后紧接着清锁，中间不能有别的语句
      expect(callback.slice(checkAt - cbAt, clearAt - cbAt), '回调先判代际 / 会话再清锁').toMatch(/^\S[^\n]*\n\s*$/)
      // 命中回收锚点；缓存优先阶段未命中且 onFresh 在途时保留 pendingAnchor（不提前跳底），其余回落底部
      expect(callback).toContain('if (ok) resolvePendingAnchor(cacheOnly)')
      expect(callback).not.toContain('resolvePendingAnchor(work.keepwriting.core.ChatReadingAnchor.HYDRATE_PAGES')
      expect(callback).toContain('else fallbackToBottom()')
      expect(callback).toContain('else if (cacheOnly && openPending)')
      expect(clearAt).toBeLessThan(recurseAt)
      expect(budgetAt).toBeLessThan(recurseAt)
    })
  }

  it('hydrating-anchor-guard：ChatController 切分段（invalidate）清 pendingAnchor 的同处也重置代际与锁', () => {
    const src = read('ChatController.kt')
    const invalidate = funBody(src, 'private fun invalidate(id: String)')
    const [anchorAt, genAt, lockAt] = inOrder(
      invalidate,
      ['pendingAnchor = null', 'anchorHydrationGen++', 'hydratingAnchor = false'],
      'invalidate',
    )
    const between = invalidate.slice(anchorAt + 'pendingAnchor = null'.length, genAt)
    expect(between.split('\n').length, '同处重置：清 pendingAnchor 后紧接着代际 +1').toBeLessThanOrEqual(3)
    const between2 = invalidate.slice(genAt + 'anchorHydrationGen++'.length, lockAt)
    expect(between2.split('\n').length, '代际 +1 后紧接着清锁').toBeLessThanOrEqual(2)
  })
})

describe('过期水合页不写进列表（fix-android-offline-stale-hydration）', () => {
  const controllers = [
    {
      file: 'ChatController.kt',
      idExpr: 'botId',
      capture: 'val cursor = earlierCursor ?: return onDone(false)',
      stale: 'if (earlierCursor != cursor) return@readApi onDone(true)',
      decode: 'DsbotModels.decodeChatPage(it)',
      cursorWrite: 'earlierCursor = ',
    },
    {
      file: 'RoomChatController.kt',
      idExpr: 'roomId',
      capture: 'val earlier = cursor ?: return onDone(false)',
      stale: 'if (cursor != earlier) return@readApi onDone(true)',
      decode: 'RoomChat.decodeRoomPage(it)',
      cursorWrite: 'cursor = ',
    },
  ]
  for (const { file, idExpr, capture, stale, decode, cursorWrite } of controllers) {
    it(`stale-hydration-page-guard：${file} 读取回调先判代际与 ${idExpr}、再判游标，两句都早于解码与列表 / 游标 / 缓存写入`, () => {
      // all-platform-chat-cache-first：回调抽成 handle 局部函数，供 readApi（网络阶段）与 readCachedEarlier（缓存优先阶段）
      // 共用同一套过期校验；两句过期检查、早于解码/列表/游标/缓存写入与标签 @handle 的口径不变。
      const body = funBody(read(file), 'private fun fetchEarlierForAnchor(id: String, gen: Int, cacheOnly: Boolean = false, onDone: (Boolean) -> Unit)')
      const handleAt = body.indexOf('val handle: (DsbotApi.Result?) -> Unit = handle@{ res ->')
      expect(handleAt, '要有共享的 handle 读取回调').toBeGreaterThanOrEqual(0)
      const captureAt = body.indexOf(capture)
      expect(captureAt, '发请求前捕获游标').toBeGreaterThanOrEqual(0)
      expect(captureAt, '捕获游标在回调定义之前').toBeLessThan(handleAt)
      // 回调块：handle@{ res -> … }，按花括号配对切出
      const callback = braceBlock(body, body.indexOf('{', handleAt))
      const statements = callback
        .slice(callback.indexOf('{ res ->') + '{ res ->'.length)
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line !== '' && !line.startsWith('//'))
      const genCheck = `if (gen != anchorHydrationGen || ${idExpr} != id) return@handle onDone(false)`
      const staleCheck = stale.replace('return@readApi', 'return@handle')
      expect(statements[0], '回调第一句：代际与会话').toBe(genCheck)
      expect(statements[1], '回调第二句：游标').toBe(staleCheck)
      inOrder(callback, [genCheck, staleCheck, 'val page =', decode, 'rows = ', cursorWrite, 'saveToCache()', 'onDone(true)'], '读取回调')
      // 网络阶段仍经 readApi；缓存优先阶段只走注入的本地缓存读（不发网络）
      expect(body, '网络水合仍走 readApi').toContain('readApi(')
      expect(body, '缓存优先阶段走 readCachedEarlier').toContain('val reader = readCachedEarlier')
      expect(body, '无 cache-only 通道时不发网络水合').toContain('if (reader != null)')
    })
  }

  it('offline-gate-comment-current：offlineFailureGate 的注释写明不复用协调器计数的现行原因，旧说法不再出现', () => {
    const src = read('NativeShell.kt')
    for (const point of ['不复用协调器的计数：它只数自己的探活，切网时还会归零', '首败转「重连中」不走 leaveOffline', '不会清协调器的退避与连败']) {
      expect(src).toContain(point)
    }
    for (const old of ['把协调器的退避与连败一起归零', '会经 onStatus → leaveOffline']) {
      expect(src).not.toContain(old)
    }
  })
})

describe('onStatus 收窄 leaveOffline（fix-android-offline-queue-robustness）', () => {
  it('leave-offline-narrowed：只在退出 OFFLINE 或进入 ONLINE / AUTH_EXPIRED / FORBIDDEN_HOST 时 leaveOffline，CONNECTING 抑制保留', () => {
    const body = funBody(read('NativeShell.kt'), 'override fun onStatus(next: DsbotConnection.Status)')
    const cond =
      '(previous == DsbotConnection.Status.OFFLINE && next != DsbotConnection.Status.OFFLINE) || next == DsbotConnection.Status.ONLINE || next == DsbotConnection.Status.AUTH_EXPIRED || next == DsbotConnection.Status.FORBIDDEN_HOST'
    const [suppressAt, prevAt, assignAt, condAt, leaveAt] = inOrder(
      body,
      [
        'if (next == DsbotConnection.Status.CONNECTING && offlineReconnectActive) return',
        'val previous = status',
        'status = next',
        cond,
        'leaveOffline()',
      ],
      'onStatus',
    )
    expect(body.match(/leaveOffline\(\)/g), 'onStatus 只保留这一处 leaveOffline 调用').toHaveLength(1)
    expect(body, '旧的「next != OFFLINE 一律 leaveOffline」块形态不得残留').not.toContain('if (next != DsbotConnection.Status.OFFLINE) {')
    expect(body, '不得再有 next != OFFLINE 包住 leaveOffline 的单行形态').not.toMatch(/if \(next != DsbotConnection\.Status\.OFFLINE\)\s*\n?\s*leaveOffline\(\)/)
    // leaveOffline 就在收窄条件的括号之后（同一个 if）
    expect(body.slice(condAt + cond.length, leaveAt), 'leaveOffline 必须紧跟收窄条件').toMatch(/^[ \t]*\)[ \t]*\n?[ \t]*\{?[ \t]*\n?[ \t]*(?:\/\/[^\n]*\n[ \t]*)?$/)
    // CONNECTING 抑制在保存 previous 之前
    expect(suppressAt).toBeLessThan(prevAt)
    expect(assignAt - prevAt, 'previous 要在赋 status 前保存').toBeLessThan(40)
  })
})
