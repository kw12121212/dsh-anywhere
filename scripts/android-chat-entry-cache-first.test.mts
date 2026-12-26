// 安卓「进入对话先本地后同步」结构断言（all-platform-chat-cache-first）：
// 只读 Kotlin 源码，不跑构建。锁住：目标级呈现（页面只在 contentTarget 等于本目标时渲染，目标未绑定/加载中不显示旧内容或空态）、
// loading vs empty 文案、缓存票据过期丢弃、缓存优先阶段锚点水合只走本地缓存且未命中且 onFresh 在途时保留 pendingAnchor、
// fromCache Ok 不覆盖非空行/不误清 syncFailed/不改会话与已读、不跳底重试、首次 state 守卫未改等契约。
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const appDir = join(repoRoot, 'android/app/src/main/kotlin/work/keepwriting/dshanywhere')
const coreDir = join(repoRoot, 'android/core/src/main/kotlin/work/keepwriting/core')
const coreTestDir = join(repoRoot, 'android/core/src/test/kotlin/work/keepwriting/core')
const read = (path: string): string => readFileSync(path, 'utf8').replaceAll('\r\n', '\n')
const app = (name: string): string => read(join(appDir, name))
const count = (s: string, needle: string): number => s.split(needle).length - 1

/** 从签名起按花括号配对切出函数体（含签名）。 */
function funBody(src: string, signature: string): string {
  const at = src.indexOf(signature)
  expect(at, `missing ${signature}`).toBeGreaterThanOrEqual(0)
  const open = src.indexOf('{', at)
  expect(open, `missing { after ${signature}`).toBeGreaterThanOrEqual(0)
  let depth = 0
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}') {
      depth--
      if (depth === 0) return src.slice(at, i + 1)
    }
  }
  throw new Error(`unterminated ${signature}`)
}

describe('安卓进入对话先本地后同步（chat-entry-cache-first）', () => {
  it('chat-entry-cache-first：两个聊天页只在目标匹配时渲染，目标未绑定/加载中显示加载态而非空态，并显示内联同步失败提示与重试', () => {
    const bot = app('BotChatPage.kt')
    expect(bot).toContain('val targetBound = controller.contentTarget == botId')
    expect(bot).toContain('val rows = if (targetBound) controller.rows else emptyList()')
    expect(bot).toContain('val outbox = if (targetBound) controller.outbox else emptyList()')
    expect(bot).toContain('val streamingText = if (targetBound) controller.streamingText else null')
    expect(bot).toContain('val entryPhase = work.keepwriting.core.ChatEntryState.phase(')
    expect(bot).toContain('val entryLoading = work.keepwriting.core.ChatEntryState.isEntryLoading(entryPhase)')
    expect(bot).toContain('(if (targetBound) controller.notice else null)?.let {')
    expect(bot).toContain('SyncFailedNotice(onRetry = { controller.retrySync() })')
    expect(bot).toContain('if (targetBound && controller.offlineHint == null && rows.isNotEmpty() && controller.syncFailed)')
    // loading 文案先于空态文案出现（空态只在加载完成且确认无内容时显示）
    const botLoading = bot.indexOf('title = tr("加载中…", "Loading…")')
    const botEmpty = bot.indexOf('tr("还没有消息，发送第一条开始对话"')
    expect(botLoading, 'BotChatPage 要有加载中…/Loading… 文案').toBeGreaterThanOrEqual(0)
    expect(botEmpty, 'BotChatPage 保留空态文案').toBeGreaterThanOrEqual(0)
    expect(botLoading, '加载态分支必须在空态分支之前').toBeLessThan(botEmpty)

    const room = app('RoomChatPage.kt')
    expect(room).toContain('val targetBound = controller.contentTarget == roomId')
    expect(room).toContain('val rows = if (targetBound) controller.rows else emptyList()')
    expect(room).toContain('val outbox = if (targetBound) controller.outbox else emptyList()')
    expect(room).toContain('val streamingText = if (targetBound) controller.streamingText else null')
    expect(room).toContain('val entryPhase = work.keepwriting.core.ChatEntryState.phase(')
    expect(room).toContain('val entryLoading = work.keepwriting.core.ChatEntryState.isEntryLoading(entryPhase)')
    expect(room).toContain('(if (targetBound) controller.notice else null)?.let {')
    expect(room).toContain('SyncFailedNotice(onRetry = { controller.retrySync() })')
    expect(room).toContain('if (targetBound && controller.offlineHint == null && rows.isNotEmpty() && controller.syncFailed)')
    const roomLoading = room.indexOf('entryLoading -> tr("加载中…", "Loading…")')
    const roomEmpty = room.indexOf('tr("群聊还没有消息", "No messages in this group yet")')
    expect(roomLoading, 'RoomChatPage 要有加载中…/Loading… 文案').toBeGreaterThanOrEqual(0)
    expect(roomEmpty, 'RoomChatPage 保留空态文案').toBeGreaterThanOrEqual(0)
    expect(roomLoading, '加载态分支必须在空态分支之前').toBeLessThan(roomEmpty)

    const chrome = app('ChatChrome.kt')
    expect(chrome).toContain('internal fun SyncFailedNotice(onRetry: () -> Unit)')
    expect(chrome).toContain('tr("同步失败，正在显示缓存内容",')
    expect(chrome).toContain('tr("重试", "Retry")')

    // 群聊首次加载失败态（R2）：RoomChatPage 不再写死 failed = false，控制器暴露失败码并给出重试入口
    expect(room, 'RoomChatPage 不再把 failed 写死为 false').not.toContain('failed = false')
    expect(room).toContain('failed = controller.loadErrorCode != null')
    expect(room).toContain('controller.retryOpen()')
  })

  it('chat-entry-cache-first：控制器按目标绑定呈现并维护 syncFailed；缓存回调带票据；fromCache Ok 不当作真实成功', () => {
    const chat = app('ChatController.kt')
    expect(chat).toContain('var contentTarget by mutableStateOf<String?>(null)')
    expect(chat).toContain('var syncFailed by mutableStateOf(false)')
    expect(chat).toContain('@Volatile private var cacheTicket = 0')

    // 目标切换：同一 executor 提交步内解绑呈现目标并清同步失败
    const switchBlock = chat.slice(chat.indexOf('if (botId != id) {'), chat.indexOf('} else if (!keepStream) {'))
    expect(switchBlock, '换聊天要递增缓存票据').toContain('cacheTicket++')
    expect(switchBlock, '换聊天先解绑呈现目标（首帧不显示上一会话）').toContain('contentTarget = null')
    expect(switchBlock, '换聊天清同步失败').toContain('syncFailed = false')
    expect(chat).toContain('@Volatile private var cachedSessionId: String? = null')
    expect(switchBlock, '换聊天清空只读缓存会话标识').toContain('cachedSessionId = null')
    // 缓存命中时同一提交步绑定目标
    expect(chat).toContain('replaceAll(hit.items)\n                contentTarget = id')
    expect(chat, '内存缓存命中时恢复只读缓存会话标识').toContain('cachedSessionId = hit.sessionId')

    // 票据：每次发起读取领新票据；缓存回调与网络回调都按票据丢弃过期结果
    expect(chat).toContain('val ticket = ++cacheTicket')
    expect(chat, '缓存回调按票据判过期').toContain('ticket == cacheTicket')
    expect(chat, '网络回调按票据判过期').toContain('ticket != cacheTicket')

    // fromCache 分支：空行或切旧分段（forceReset）时整体替换上屏并清标记；不清 syncFailed/不改会话与已读/不写缓存
    const fromAt = chat.indexOf('if (res.fromCache) {')
    expect(fromAt, 'onFresh 要区分缓存回退').toBeGreaterThanOrEqual(0)
    const elseAt = chat.indexOf('} else {\n                    syncFailed = false', fromAt)
    expect(elseAt, '真实网络 Ok 分支保留 syncFailed = false').toBeGreaterThan(fromAt)
    const fallbackBranch = chat.slice(fromAt, elseAt)
    expect(fallbackBranch, 'fromCache 在 rows 为空或切旧分段 forceReset 时都整体替换（R3）').toContain('if (rows.isEmpty() || forceReset) {')
    expect(fallbackBranch).toContain('replaceAll(rendered.items)')
    expect(fallbackBranch).toContain('syncFailed = true')
    expect(fallbackBranch, 'fromCache 另存只读缓存会话标识').toContain('cachedSessionId = page.sessionId')
    expect(fallbackBranch, '整体替换旧分段缓存后清除 forceReset').toContain('forceReset = false')
    // R4：整体替换前记录 forceReset；切段替换且本轮 open 带滚动最新意图时补发一次跳底信号，普通首屏 wasEmpty 规则保持
    expect(fallbackBranch, '整体替换前记录 forceReset（R4）').toContain('val wasForceReset = forceReset')
    expect(fallbackBranch, '切段整体替换且本轮 open 带跳最新意图时补发一次 jumpSignal（R4）').toContain('if (pendingAnchor == null && (wasEmpty || (wasForceReset && jump))) jumpSignal++')
    expect(fallbackBranch.indexOf('val wasForceReset = forceReset')).toBeLessThan(fallbackBranch.indexOf('if (rows.isEmpty() || forceReset) {'))
    expect(fallbackBranch.indexOf('if (rows.isEmpty() || forceReset) {')).toBeLessThan(fallbackBranch.indexOf('(wasForceReset && jump)'))
    expect(fallbackBranch, '普通缓存首屏保留 wasEmpty 规则且不重复跳').toContain('wasEmpty || (wasForceReset && jump)')
    for (const forbidden of ['currentSessionId =', 'shownSessionId =', 'bumpNewest(', 'saveToCache()', 'syncFailed = false']) {
      expect(fallbackBranch, `fromCache 分支不得包含 ${forbidden}`).not.toContain(forbidden)
    }
    expect(fallbackBranch).not.toContain('if (wasEmpty || jump) jumpSignal++')
    const freshBranch = chat.slice(elseAt, chat.indexOf('is DsbotApi.Result.BotError ->', elseAt))
    expect(freshBranch, '真实网络成功才清 syncFailed').toContain('syncFailed = false')
    expect(freshBranch).toContain('currentSessionId = page.sessionId')
    expect(freshBranch).toContain('contentTarget = id')
    expect(freshBranch).toContain('saveToCache()')

    // 失败（BotError / Failure）有行时保留内容只置同步失败；无行才走错误卡
    expect(count(chat, 'if (rows.isNotEmpty()) syncFailed = true')).toBe(2)
    expect(chat).toContain('contentTarget = id')

    // 缓存优先阶段锚点水合只走本地缓存；未命中且 onFresh 在途保留 pendingAnchor；不提前跳底
    const applyCached = funBody(chat, 'private fun applyCachedPage(cached: DsbotApi.Result, ticket: Int)')
    expect(applyCached).toContain('if (ticket != cacheTicket) return')
    expect(applyCached).toContain('contentTarget = botId')
    expect(applyCached, '缓存页上屏时记录只读缓存会话标识').toContain('cachedSessionId = page.sessionId')
    expect(applyCached).toContain('resolvePendingAnchor(cacheOnly = true)')
    const resolve = funBody(chat, 'private fun resolvePendingAnchor(')
    expect(chat, '锚点水合预算字段（缓存/网络共享 HYDRATE_PAGES）').toContain('private var anchorHydrationBudget = work.keepwriting.core.ChatReadingAnchor.HYDRATE_PAGES')
    expect(resolve).toContain('cacheOnly: Boolean = false')
    expect(resolve).toContain('if (cacheOnly && openPending) return')
    expect(resolve, '实际发起一页更早读取才扣预算').toContain('anchorHydrationBudget -= 1')
    expect(resolve).toContain('if (ok) resolvePendingAnchor(cacheOnly)')
    expect(resolve).toContain('else if (cacheOnly && openPending)')
    expect(resolve, '缓存未命中且 onFresh 已落定时转入网络阶段水合').toContain('else if (cacheOnly) {')
    expect(resolve, '转网络阶段用剩余预算继续，不重置为 HYDRATE_PAGES').toContain('resolvePendingAnchor(cacheOnly = false)')
    expect(resolve, '阶段切换不得重置 3 页预算').not.toContain('resolvePendingAnchor(work.keepwriting.core.ChatReadingAnchor.HYDRATE_PAGES')
    expect(resolve, '未注入缓存读回调时本阶段不扣预算').toContain('if (cacheOnly && readCachedEarlier == null)')
    const fetchEarlier = funBody(chat, 'private fun fetchEarlierForAnchor(')
    expect(fetchEarlier).toContain('cacheOnly: Boolean = false')
    expect(fetchEarlier, 'DSH Agent 水合会话比对只接受单一当前已知标识').toContain('page.sessionId != (currentSessionId ?: cachedSessionId)')
    expect(fetchEarlier, '不得同时接受新旧两个会话标识').not.toContain('page.sessionId != currentSessionId')
    const cacheOnlyAt = fetchEarlier.indexOf('if (cacheOnly) {')
    const elseAt2 = fetchEarlier.indexOf('} else {', cacheOnlyAt)
    expect(cacheOnlyAt).toBeGreaterThanOrEqual(0)
    const cacheOnlyBranch = fetchEarlier.slice(cacheOnlyAt, elseAt2)
    expect(cacheOnlyBranch, '缓存优先阶段经 readCachedEarlier 读本地缓存').toContain('val reader = readCachedEarlier')
    expect(cacheOnlyBranch, '缓存优先阶段不得发网络读').not.toContain('readApi(')
    expect(fetchEarlier.slice(elseAt2), '网络阶段仍走 readApi').toContain('readApi(')

    // 重试：不清行、不跳底的刷新
    const retry = funBody(chat, 'fun retrySync()')
    expect(retry).toContain('openOnExecutor(id, keepStream = true)')
    expect(retry, '同步失败重试不跳底').not.toContain('jump = true')
    // 换分段/清缓存令缓存票据作废并清同步失败
    const invalidate = funBody(chat, 'private fun invalidate(id: String)')
    expect(invalidate).toContain('cacheTicket++')
    expect(invalidate).toContain('contentTarget = null')
    expect(invalidate).toContain('syncFailed = false')
    expect(invalidate, '切分段清空只读缓存会话标识').toContain('cachedSessionId = null')
    const clearChat = funBody(chat, 'fun clearOfflineCaches()')
    expect(clearChat).toContain('cacheTicket++')
    expect(clearChat).toContain('syncFailed = false')
    expect(clearChat, '清缓存复位打开中标记').toContain('openingEmpty = false')
    expect(clearChat).toContain('openPending = false')
    expect(clearChat, '清缓存作废在途锚点水合').toContain('anchorHydrationGen++')
    expect(clearChat).toContain('hydratingAnchor = false')
    expect(clearChat, '清缓存作废在途更早分页').toContain('loadEarlierGen++')
    expect(clearChat).toContain('loadingEarlier = false')
    expect(clearChat, '清缓存清空只读缓存会话标识').toContain('cachedSessionId = null')
    expect(clearChat, '清缓存首屏在途且无行时重绑目标并重新发起既有读取').toContain('contentTarget = rebindId')
    expect(clearChat).toContain('openOnExecutor(rebindId, keepStream = true)')

    // 只读缓存会话标识：离线入队（文字/附件/语音）、加载更早与 Agent 水合比对可用；在线发送仍只认 currentSessionId
    const sendBody = funBody(chat, 'fun send(')
    expect(sendBody).toContain('offlineHint != null && cachedSessionId != null')
    expect(sendBody, '离线停在旧分段发送先捕获可用会话标识再切段/invalidate').toContain('val offlineSid = if (queue != null) currentSessionId ?: cachedSessionId else null')
    const offlineSidAt = sendBody.indexOf('val offlineSid = if (queue != null) currentSessionId ?: cachedSessionId else null')
    const switchPartAt = sendBody.indexOf('if (!agent && viewPart != null) {')
    expect(switchPartAt, '切回最新段分支存在').toBeGreaterThan(0)
    expect(offlineSidAt, '会话标识捕获必须早于切回最新段/invalidate').toBeGreaterThan(0)
    expect(offlineSidAt).toBeLessThan(switchPartAt)
    expect(sendBody, '离线发送同时捕获发送时目标 botId（R4）').toContain('val offlineTarget = botId')
    const offlineTargetAt = sendBody.indexOf('val offlineTarget = botId')
    expect(offlineTargetAt, '目标捕获必须早于切回最新段/invalidate').toBeGreaterThan(0)
    expect(offlineTargetAt).toBeLessThan(switchPartAt)
    expect(sendBody, '入队时仅当目标仍一致才采用捕获的会话标识（R4）').toContain('queueOffline(text, mode, rid, offlineSid.takeIf { botId == offlineTarget })')
    expect(sendBody, '不得无守卫地把捕获标识传给 queueOffline').not.toContain('queueOffline(text, mode, rid, offlineSid)')
    expect(sendBody.indexOf('offlineSid.takeIf { botId == offlineTarget }'), '目标守卫入队必须在切段/invalidate 分支之后').toBeGreaterThan(switchPartAt)
    const queueOffline = funBody(chat, 'private fun queueOffline(')
    expect(queueOffline, '离线入队接受切换前捕获的会话标识').toContain('val sid = sessionId ?: currentSessionId ?: cachedSessionId ?: return false')
    const loadEarlier = funBody(chat, 'fun loadEarlier()')
    expect(loadEarlier).toContain('currentSessionId ?: cachedSessionId')
    expect(loadEarlier, '离线加载更早经注入的 cache-only 读回调回退').toContain('if (offlineHint != null && reader != null)')
    expect(loadEarlier).toContain('reader(endpoint, payload) { cached ->')
    const offlineMedia = funBody(chat, 'private fun sendOfflineWithMedia(')
    expect(offlineMedia).toContain('currentSessionId ?: cachedSessionId')
    expect(chat).toContain('offlineHint != null && (currentSessionId != null || cachedSessionId != null)')
    const voiceTarget = funBody(chat, 'fun snapshotOfflineVoiceTarget(')
    expect(voiceTarget).toContain('currentSessionId ?: cachedSessionId')

    // 群聊控制器同口径
    const room = app('RoomChatController.kt')
    expect(room).toContain('var contentTarget by mutableStateOf<String?>(null)')
    expect(room).toContain('var syncFailed by mutableStateOf(false)')
    expect(room).toContain('@Volatile private var cacheTicket = 0')
    const roomSwitch = room.slice(room.indexOf('if (roomId != id) {'), room.indexOf('if (!keepStream) streamingText = null'))
    expect(roomSwitch).toContain('cacheTicket++')
    expect(roomSwitch).toContain('contentTarget = null')
    expect(roomSwitch).toContain('syncFailed = false')
    expect(room).toContain('val ticket = ++cacheTicket')
    expect(room).toContain('ticket == cacheTicket')
    expect(room).toContain('ticket != cacheTicket')
    const roomFromAt = room.indexOf('if (res.fromCache) {')
    const roomElseAt = room.indexOf('} else {\n                    syncFailed = false', roomFromAt)
    expect(roomElseAt).toBeGreaterThan(roomFromAt)
    const roomFallback = room.slice(roomFromAt, roomElseAt)
    expect(roomFallback).toContain('if (rows.isEmpty())')
    expect(roomFallback).toContain('syncFailed = true')
    for (const forbidden of ['currentSessionId =', 'saveToCache()', 'syncFailed = false']) {
      expect(roomFallback, `群聊 fromCache 分支不得包含 ${forbidden}`).not.toContain(forbidden)
    }
    expect(count(room, 'if (rows.isNotEmpty()) syncFailed = true')).toBe(2)
    const roomApplyCached = funBody(room, 'private fun applyCachedPage(id: String, cached: DsbotApi.Result, ticket: Int)')
    expect(roomApplyCached).toContain('if (ticket != cacheTicket) return')
    expect(roomApplyCached).toContain('contentTarget = id')
    expect(roomApplyCached).toContain('resolvePendingAnchor(cacheOnly = true)')
    const roomResolve = funBody(room, 'private fun resolvePendingAnchor(')
    expect(roomResolve).toContain('cacheOnly: Boolean = false')
    expect(roomResolve).toContain('if (cacheOnly && openPending) return')
    expect(roomResolve, '群聊同样在缓存未命中且 onFresh 已落定时转入网络阶段水合').toContain('else if (cacheOnly) {')
    expect(room, '群聊锚点水合预算字段').toContain('private var anchorHydrationBudget = work.keepwriting.core.ChatReadingAnchor.HYDRATE_PAGES')
    expect(roomResolve, '群聊实际发起一页更早读取才扣预算').toContain('anchorHydrationBudget -= 1')
    expect(roomResolve, '群聊转网络阶段用剩余预算继续，不重置为 HYDRATE_PAGES').toContain('resolvePendingAnchor(cacheOnly = false)')
    expect(roomResolve, '群聊阶段切换不得重置 3 页预算').not.toContain('resolvePendingAnchor(work.keepwriting.core.ChatReadingAnchor.HYDRATE_PAGES')
    expect(roomResolve).toContain('if (cacheOnly && readCachedEarlier == null)')
    const roomFetch = funBody(room, 'private fun fetchEarlierForAnchor(')
    const roomCacheOnlyAt = roomFetch.indexOf('if (cacheOnly) {')
    const roomElseAt2 = roomFetch.indexOf('} else {', roomCacheOnlyAt)
    expect(roomFetch.slice(roomCacheOnlyAt, roomElseAt2)).toContain('val reader = readCachedEarlier')
    expect(roomFetch.slice(roomCacheOnlyAt, roomElseAt2)).not.toContain('readApi(')
    expect(roomFetch.slice(roomElseAt2)).toContain('readApi(')
    const roomRetry = funBody(room, 'fun retrySync()')
    expect(roomRetry).toContain('openOnExecutor(id, keepStream = true)')
    expect(roomRetry).not.toContain('jump = true')
    const roomClear = funBody(room, 'fun clearOfflineCaches()')
    expect(roomClear).toContain('cacheTicket++')
    expect(roomClear).toContain('syncFailed = false')
    expect(roomClear, '群聊清缓存复位打开中标记').toContain('openingEmpty = false')
    expect(roomClear).toContain('openPending = false')
    expect(roomClear, '群聊清缓存作废在途锚点水合').toContain('anchorHydrationGen++')
    expect(roomClear).toContain('hydratingAnchor = false')
    expect(roomClear, '群聊清缓存作废在途更早分页').toContain('loadEarlierGen++')
    expect(roomClear).toContain('loadingEarlier = false')
    expect(room, '群聊控制器离线加载更早经 cache-only 读回调回退').toContain('if (offlineHint != null && reader != null)')
    const roomLoadEarlier = funBody(room, 'fun loadEarlier()')
    expect(roomLoadEarlier, '群聊离线加载更早发 cache-only 读回调').toContain('reader(endpoint, payload) { cached -> handle(cached ?: DsbotApi.Result.Failure(null, DsbotApi.Reason.NETWORK)) }')
    expect(roomLoadEarlier, '群聊在线加载更早仍走 api').toContain('api(endpoint, payload) { res -> handle(res) }')
    expect(roomClear, '群聊清缓存首屏在途且无行时重绑目标并重新读取').toContain('openOnExecutor(rebindId, keepStream = true)')
    expect(room, '群聊控制器暴露加载失败码与重试入口').toContain('var loadErrorCode by mutableStateOf<String?>(null)')
    expect(room).toContain('fun retryOpen()')
  })

  it('chat-entry-cache-first：core 进入/加载/失败判定、fromCache 结果标记与 cache-only 读通道注入就位，首次 state 守卫未改', () => {
    const state = read(join(coreDir, 'ChatEntryState.kt'))
    expect(state).toContain('object ChatEntryState')
    expect(state).toContain('enum class Phase { LOADING, OFFLINE_LOADING, CONTENT, EMPTY, ERROR, OFFLINE_EMPTY }')
    expect(state).toContain('fun phase(input: Input): Phase')
    expect(state).toContain('fun isEntryLoading(phase: Phase): Boolean')
    expect(state).toContain('fun showSyncFailed(online: Boolean, targetBound: Boolean, hasRows: Boolean, syncFailed: Boolean): Boolean')
    expect(state).toContain('input.offlineEmpty -> Phase.OFFLINE_EMPTY')
    const stateTest = read(join(coreTestDir, 'ChatEntryStateTest.kt'))
    expect(stateTest).toContain('class ChatEntryStateTest')
    for (const token of ['Phase.LOADING', 'Phase.OFFLINE_LOADING', 'Phase.CONTENT', 'Phase.EMPTY', 'Phase.ERROR', 'showSyncFailed']) {
      expect(stateTest, `ChatEntryStateTest 要覆盖 ${token}`).toContain(token)
    }

    const api = read(join(coreDir, 'DsbotApi.kt'))
    expect(api).toContain('data class Ok(val value: Json.Value, val fromCache: Boolean = false)')
    const offlineCache = read(join(coreDir, 'OfflineCache.kt'))
    expect(count(offlineCache, 'copy(fromCache = true)'), '回退与本地缓存读两处都要标记 fromCache').toBe(2)
    expect(offlineCache).toContain('fun fallback(')
    expect(offlineCache).toContain('fun cached(')

    const shell = app('NativeShell.kt')
    expect(shell).toContain('private val readCachedEarlier: (endpoint: String, payloadJson: String, onResult: (DsbotApi.Result?) -> Unit) -> Unit')
    const readCachedDef = shell.slice(shell.indexOf('private val readCachedEarlier:'), shell.indexOf('private val readCachedFirst = TwoPhaseRead'))
    expect(readCachedDef, 'cache-only 读通道只经 offline.cached 读本地库').toContain('offline.cached(')
    expect(readCachedDef, 'cache-only 读通道不得发网络').not.toContain('postBot(')
    expect(count(shell, 'readCachedEarlier = readCachedEarlier,'), '三个控制器（私聊/Agent/群聊）都要注入 cache-only 读通道').toBe(3)

    // 首次 state 守卫（fix-android-retry-before-first-state，dev 已合入）未被本次改动：
    // 手动重试仍经 retryBlockedByPendingState() 拦截（在线但当前连接尚无在线 state），自动补发守卫保持原样。
    expect(shell).toContain('if (retryBlockedByPendingState()) {')
    const blocked = funBody(shell, 'private fun retryBlockedByPendingState(): Boolean')
    expect(blocked).toContain('if (stateIsCurrent()) return false')
    expect(blocked).toContain('if (!stateFetchRunning) fetchStateOnce(null, null, quiet = true)')
    expect(shell).toContain('if (lastState == null && stateFetchRunning)')
  })
})
