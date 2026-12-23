// 安卓输入框草稿即时持久化与发送失败回退（chat-draft-persist-and-restore）的源码结构断言：
// 草稿按会话键（宿主 + bot/agent/room + id）独立存在 chat_drafts 文件里，每次输入变化即保存、发送受理即清除；
// 纯文字发送失败（在线 / 离线补发 / 启动恢复 / 后台同步交接）不留「未发送」行，移除该行并把文字与待复用 requestId 退回草稿；
// 带附件 / 语音的失败行保持「未发送，点按重试」。
// Android :app 没有 Compose 单测环境，core 纯规则由 ChatDraftsTest 覆盖，这里按项目既有 scripts/*.test.mts 做法锁定端侧结构契约；
// 真机弱网 / 重启恢复仍待验收。
// [req:android-dsbot#chat-draft-persistence] [req:android-dsbot#chat-outbox] [req:android-dsbot#chat-offline-send-queue]
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const appDir = join(repoRoot, 'android/app/src/main/kotlin/work/keepwriting/dshanywhere')
const coreDir = join(repoRoot, 'android/core/src/main/kotlin/work/keepwriting/core')
const coreTestDir = join(repoRoot, 'android/core/src/test/kotlin/work/keepwriting/core')
const paths = {
  core: join(coreDir, 'ChatDrafts.kt'),
  coreTest: join(coreTestDir, 'ChatDraftsTest.kt'),
  prefs: join(appDir, 'PhonePrefsStore.kt'),
  chat: join(appDir, 'ChatController.kt'),
  room: join(appDir, 'RoomChatController.kt'),
  shell: join(appDir, 'NativeShell.kt'),
  sync: join(appDir, 'BackgroundSync.kt'),
  botPage: join(appDir, 'BotChatPage.kt'),
  roomPage: join(appDir, 'RoomChatPage.kt'),
}
const read = (path: string): string => readFileSync(path, 'utf8').replaceAll('\r\n', '\n')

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

/** 函数全文（参数表 + 函数体）：signature 以函数名后的 `(` 结尾（文件中唯一）。 */
function funBody(src: string, signature: string): string {
  const start = src.indexOf(signature)
  expect(start, `missing ${signature}`).toBeGreaterThanOrEqual(0)
  expect(src.indexOf(signature, start + 1), `${signature} 必须唯一`).toBe(-1)
  const params = matching(src, start + signature.length - 1, '(', ')')
  const open = start + signature.length - 1 + params.length + src.slice(start + signature.length - 1 + params.length).indexOf('{')
  return src.slice(start, open) + matching(src, open, '{', '}')
}

/** 从 from 起（含）找第一个以 prefix 开头、随后第一个 `{` 的块（lambda 或尾随 lambda）。 */
function blockAfter(src: string, from: number, prefix: string): string {
  const at = src.indexOf(prefix, from)
  expect(at, `missing ${prefix.trim()} after ${from}`).toBeGreaterThanOrEqual(0)
  const open = src.indexOf('{', at)
  return matching(src, open, '{', '}')
}

/** 取 nextNeedle 之前的区段（从 from 起）。 */
function until(src: string, from: number, nextNeedle: string): string {
  const end = src.indexOf(nextNeedle, from)
  expect(end, `missing ${nextNeedle} after ${from}`).toBeGreaterThan(from)
  return src.slice(from, end)
}

describe('安卓输入框草稿持久化与失败回退（chat-draft-persist-and-restore）', () => {
  it('core ChatDrafts：草稿键复用 ChatCache.key、队列通道到种类映射、回退合并与 requestId 保留规则，并有单测覆盖', () => {
    expect(existsSync(paths.core), '必须有 core/ChatDrafts.kt').toBe(true)
    expect(existsSync(paths.coreTest), '必须有 ChatDraftsTest.kt').toBe(true)
    const src = read(paths.core)
    expect(src, '草稿键复用 ChatCache.key').toContain('fun key(host: String?, kind: String, id: String): String = ChatCache.key(host, kind, id)')
    expect(src, '三种草稿种类').toContain('const val KIND_BOT = "bot"')
    expect(src, '三种草稿种类').toContain('const val KIND_AGENT = "agent"')
    expect(src, '三种草稿种类').toContain('const val KIND_ROOM = "room"')
    const via = funBody(src, 'fun kindOfVia(')
    expect(via, 'PROMPT → room').toContain('SendQueue.Via.PROMPT -> KIND_ROOM')
    expect(via, 'BOT_SEND → bot').toContain('SendQueue.Via.BOT_SEND -> KIND_BOT')
    expect(via, 'AGENT_SEND → agent').toContain('SendQueue.Via.AGENT_SEND -> KIND_AGENT')
    expect(funBody(src, 'fun mergeDraft('), '回退合并：失败文字在前、换行、既有草稿在后').toContain('failed + "\\n" + current')
    expect(funBody(src, 'fun mergeDraft('), '失败文字为空保留当前草稿').toContain('failed.isEmpty() -> current')
    expect(funBody(src, 'fun mergeDraft('), '当前草稿为空取失败文字').toContain('current.isEmpty() -> failed')
    expect(src, '仅当前草稿为空才保留原 requestId（表达式体）').toContain('fun keepRequestId(current: String): Boolean = current.isEmpty()')
    const test = read(paths.coreTest)
    for (const rule of ['ChatDrafts.key(', 'ChatDrafts.kindOfVia(', 'ChatDrafts.mergeDraft(', 'ChatDrafts.keepRequestId(']) {
      expect(test, `单测覆盖 ${rule}`).toContain(rule)
    }
    expect(count(test, '@Test'), '单测至少覆盖 6 个场景').toBeGreaterThanOrEqual(6)
  })

  it('PhonePrefsStore：草稿存独立文件 chat_drafts，每次变化即存并清待复用 requestId；restore 先写盘再在主线程递增 chatDraftRevision', () => {
    const src = read(paths.prefs)
    expect(src, '独立于 phone 偏好的存储文件').toContain('context.getSharedPreferences("chat_drafts", Context.MODE_PRIVATE)')
    expect(src, '可观察的草稿变化计数').toContain('var chatDraftRevision by mutableIntStateOf(0)')
    expect(src, '读草稿').toContain('fun loadChatDraft(key: String?): String')
    expect(src, '读待复用 requestId').toContain('fun chatDraftRequestId(key: String?): String?')
    expect(src, '清草稿').toContain('fun clearChatDraft(key: String?)')
    const save = funBody(src, 'fun saveChatDraft(')
    expect(save, '每次输入变化写文字').toContain('editor.putString(KEY_CHAT_DRAFT_TEXT + key, text)')
    expect(save, '用户编辑过就清掉待复用 requestId（写文字的同一处）').toContain('editor.putString(KEY_CHAT_DRAFT_TEXT + key, text).remove(KEY_CHAT_DRAFT_REQUEST_ID + key)')
    expect(save, '文字为空即删除该会话草稿与 requestId').toContain('editor.remove(KEY_CHAT_DRAFT_TEXT + key).remove(KEY_CHAT_DRAFT_REQUEST_ID + key)')
    const restore = funBody(src, 'fun restoreChatDraft(')
    expect(restore, '可在任意线程调用').toContain('fun restoreChatDraft(key: String?, failedText: String, requestId: String?)')
    expect(restore, '按合并规则回退').toContain('ChatDrafts.mergeDraft(current, failedText)')
    expect(restore, '仅当前草稿为空才保留 requestId').toContain('ChatDrafts.keepRequestId(current)')
    const writeAt = restore.indexOf('editor.apply()')
    const postAt = restore.indexOf('Handler(Looper.getMainLooper()).post { chatDraftRevision++ }')
    expect(writeAt, 'restore 先写 SharedPreferences').toBeGreaterThanOrEqual(0)
    expect(postAt, '再经主线程 Handler 递增 Compose 可观察的 revision').toBeGreaterThan(writeAt)
    expect(count(restore, 'chatDraftRevision++'), 'revision 只在主线程 post 里改：restore 里只递增这一处').toBe(1)
    const draftSection = until(src, src.indexOf('fun loadChatDraft('), 'fun pixelAvatarSeed(')
    expect(draftSection, '草稿不进日志').not.toContain('Log.')
    expect(draftSection, '草稿写入不混入 phone 偏好').not.toContain('prefs.edit()')
    expect(draftSection, '草稿文件与键前缀').toContain('KEY_CHAT_DRAFT_TEXT')
  })

  it('ChatController：暴露草稿键与 onRestoreDraft 通道；纯文字失败移除发送箱行并退回草稿，带附件行保持未发送', () => {
    const src = read(paths.chat)
    expect(src, '按会话取草稿键').toContain('fun draftKey(id: String? = botId): String? = id?.let { keyOf(it) }')
    expect(src, '可选的退回通道').toContain('private val onRestoreDraft: ((key: String, text: String, requestId: String?) -> Unit)? = null')
    expect(src, 'send 接收待复用 requestId，没传才按原逻辑生成')
      .toContain('val rid = requestId ?: if (!agent && (mode != null || attachmentMode() != work.keepwriting.core.StagedAttachments.Mode.LEGACY)) {')
    expect(src, '纯文字路径把 requestId 交给 send').toContain('if (attachments.isEmpty()) return send(text, mode = mode, requestId = requestId)')
    expect(src, 'send 签名').toContain('fun send(text: String, mode: String? = null, requestId: String? = null): Boolean')
    const dispatched = funBody(src, 'private fun onDispatched(')
    const plainAt = dispatched.indexOf('if (entry != null && isPlainTextEntry(entry) && onRestoreDraft != null) {')
    expect(plainAt, '失败分支先判纯文字').toBeGreaterThanOrEqual(0)
    const plain = matching(dispatched, dispatched.indexOf('{', plainAt), '{', '}')
    expect(plain, '纯文字失败：从发送箱移除该行').toContain('outboxStore.remove(id)')
    expect(plain, '退回草稿：键、文字、原 requestId').toContain('onRestoreDraft.invoke(entry.chatKey, entry.text, entry.requestId)')
    expect(plain, '提示内容已退回输入框').toContain('内容已退回输入框')
    expect(dispatched.slice(plainAt + plain.length), '带附件 / 回执行仍转未发送等用户重试').toContain('outboxStore.setState(id, work.keepwriting.core.Outbox.State.FAILED)')
    expect(dispatched.slice(plainAt + plain.length), '带附件行提示可点按重试').toContain('可点按重试')
    expect(funBody(src, 'private fun isPlainTextEntry('), '纯文字 = 无附件 / 回执且正文非空')
      .toContain('entry.receipts.isEmpty() && entry.stagedImages.isEmpty() && entry.stagedFiles.isEmpty() && entry.text.isNotBlank()')
    const queued = funBody(src, 'fun dispatchQueued(')
    expect(queued, '纯文字排队行补发失败的提示改为已退回输入框').toContain('noteQueuedFailure(row.chatId, outcome, textOnly = row.media.isEmpty() && !row.voicePending)')
    expect(funBody(src, 'private fun noteQueuedFailure('), '纯文字行提示').toContain('排队消息发送失败，内容已退回输入框')
    expect(funBody(src, 'private fun noteQueuedFailure('), '媒体行保持可点按重试').toContain('可点按重试')
  })

  it('RoomChatController：同样的草稿键 / 退回通道 / requestId 复用；三个失败分支统一走 failDispatched', () => {
    const src = read(paths.room)
    expect(src, '按群取草稿键').toContain('fun draftKey(id: String? = roomId): String? = id?.let { keyOf(it) }')
    expect(src, '可选的退回通道').toContain('private val onRestoreDraft: ((key: String, text: String, requestId: String?) -> Unit)? = null')
    expect(src, 'send 接收待复用 requestId').toContain('fun send(text: String, requestId: String? = null): Boolean')
    expect(src, '纯文字路径把 requestId 交给 send').toContain('if (attachments.isEmpty()) return send(text, requestId = requestId)')
    expect(src, '在线纯文字入发送箱带 requestId').toContain('execute(Runnable { enqueue(text, text, emptyList(), requestId = requestId) })')
    expect(src, '离线入队：传入的 requestId 优先，否则沿用原生成')
      .toContain('requestId = requestId ?: java.util.UUID.randomUUID().toString(),\n                mode = null,')
    expect(src, '纯文字离线入队把 requestId 传给 queueOffline').toContain('queueOffline(id, text, requestId)')
    const fail = funBody(src, 'private fun failDispatched(')
    expect(fail, '纯文字失败移除发送箱行').toContain('outboxStore.remove(entry.id)')
    expect(fail, '退回草稿').toContain('onRestoreDraft.invoke(entry.chatKey, entry.text, entry.requestId)')
    expect(fail, '提示内容已退回输入框').toContain('内容已退回输入框')
    expect(fail, '带附件 / 回执行保持未发送可重试').toContain('可点按重试')
    const dispatch = funBody(src, 'private fun dispatch(')
    expect(count(dispatch, 'failDispatched(entry, '), 'send 失败、网络失败、session/prompt 失败三个分支都走 failDispatched').toBe(3)
    expect(dispatch, '不再直接把失败行置为未发送').not.toContain('outboxStore.setState(entry.id, work.keepwriting.core.Outbox.State.FAILED)')
    expect(funBody(src, 'private fun isPlainTextEntry('), '纯文字 = 无附件 / 回执且正文非空')
      .toContain('entry.receipts.isEmpty() && entry.stagedImages.isEmpty() && entry.stagedFiles.isEmpty() && entry.text.isNotBlank()')
    expect(funBody(src, 'fun dispatchQueued('), '补发失败提示已退回输入框').toContain('排队消息发送失败，内容已退回输入框')
  })

  it('NativeShell：reclaimFailedTextRows 只在写线程调用（activate 之后、onQueuedResult 失败分支），remove 返回 true 才退回；控制器注入退回通道', () => {
    const src = read(paths.shell)
    const reclaim = funBody(src, 'internal fun reclaimFailedTextRows(')
    expect(reclaim, '返回收口行数').toContain('internal fun reclaimFailedTextRows(graph: AppGraph): Int')
    expect(reclaim, '只看未发送行').toContain('if (row.state != work.keepwriting.core.SendQueue.State.FAILED) continue')
    expect(reclaim, '带附件 / 待转写语音 / 空正文的行不动').toContain('if (row.media.isNotEmpty() || row.voicePending || row.text.isEmpty()) continue')
    expect(reclaim, 'remove 返回 true 才退回，避免重复拼接')
      .toContain('if (graph.sendQueue.remove(row.outboxId)) {\n            graph.phone.restoreChatDraft(row.chatKey, row.text, row.requestId)')
    // a) activate 之后、同一个 offlineWriter 块
    const activateAt = src.indexOf('graph.sendQueue.activate(origin)')
    expect(activateAt, '启动恢复入口').toBeGreaterThanOrEqual(0)
    const activateBlock = blockAfter(src, src.lastIndexOf('graph.offlineWriter.execute {', activateAt), 'graph.offlineWriter.execute {')
    expect(activateBlock, 'activate 之后同块调用 reclaimFailedTextRows').toContain('graph.sendQueue.activate(origin)')
    expect(activateBlock.indexOf('reclaimFailedTextRows(graph)'), 'reclaim 在 activate 之后').toBeGreaterThan(activateBlock.indexOf('graph.sendQueue.activate(origin)'))
    // b) onQueuedResult 写线程块：纯文字行先 markFailed 再 remove + restore；媒体行只 markFailed
    const result = funBody(src, 'private fun onQueuedResult(')
    const writeBlock = blockAfter(result, result.indexOf('graph.offlineWriter.execute {'), 'graph.offlineWriter.execute {')
    expect(writeBlock, '失败分支先转未发送').toContain('graph.sendQueue.markFailed(row.id)')
    const textOnly = writeBlock.indexOf('if (row.media.isEmpty() && !row.voicePending) {')
    expect(textOnly, '只对纯文字行回收').toBeGreaterThan(writeBlock.indexOf('graph.sendQueue.markFailed(row.id)'))
    expect(blockAfter(writeBlock, textOnly, 'if (row.media.isEmpty() && !row.voicePending) {'), '纯文字行 remove 返回 true 才退回草稿')
      .toContain('if (graph.sendQueue.remove(row.outboxId)) graph.phone.restoreChatDraft(row.chatKey, row.text, row.requestId)')
    expect(count(result, 'graph.sendQueue.remove('), 'onQueuedResult 只在写线程块里 remove 这一处').toBe(1)
    // 全文件的 sendQueue.remove 只有三处：reclaim、onQueuedResult 写线程块、既有的「删除排队行」处理（既有 offlineWriter 块）；
    // 不得在 executor 线程直接改队列
    expect(count(src, 'graph.sendQueue.remove('), 'sendQueue.remove 仅 reclaim、onQueuedResult 与既有删除排队行三处').toBe(3)
    const deleteAt = src.indexOf('val removed = graph.sendQueue.remove(outboxId)')
    expect(deleteAt, '既有的删除排队行处理仍在').toBeGreaterThanOrEqual(0)
    expect(blockAfter(src, src.lastIndexOf('graph.offlineWriter.execute {', deleteAt), 'graph.offlineWriter.execute {'), '既有删除排队行也在写线程块里')
      .toContain('val removed = graph.sendQueue.remove(outboxId)')
    expect(count(src, 'reclaimFailedTextRows(graph)'), 'NativeShell 里只在 activate 块调用一次（定义签名带类型标注，不匹配该字面量）').toBe(1)
    expect(count(src, 'onRestoreDraft = { k, t, r -> graph.phone.restoreChatDraft(k, t, r) },'), '三个聊天控制器都注入退回通道').toBe(3)
  })

  it('BackgroundSync：failSending 之后在同一写线程块里把纯文字未发送行收口为草稿', () => {
    const src = read(paths.sync)
    expect(src, '同一 submit 块：先 failSending 再 reclaim').toContain('graph.offlineWriter.submit { graph.sendQueue.failSending(); reclaimFailedTextRows(graph) }')
    expect(src.indexOf('reclaimFailedTextRows(graph)'), 'reclaim 在 failSending 之后').toBeGreaterThan(src.indexOf('graph.sendQueue.failSending()'))
  })

  it('BotChatPage / RoomChatPage：按会话键装载草稿、所有输入修改经 setDraft 即存、回填只在草稿与输入不同时、发送受理后清草稿并带待复用 requestId', () => {
    for (const [name, path, idParam] of [['BotChatPage', paths.botPage, 'botId'], ['RoomChatPage', paths.roomPage, 'roomId']] as const) {
      const src = read(path)
      const page = funBody(src, `fun ${name}(`)
      expect(page, `${name}：按会话键取草稿`).toContain(`val draftKey = controller.draftKey(${idParam})`)
      expect(page, `${name}：进入时装载草稿`).toContain('var input by remember(draftKey) { mutableStateOf(prefs?.loadChatDraft(draftKey) ?: "") }')
      const setDraft = funBody(page, 'fun setDraft(')
      expect(setDraft, `${name}：setDraft 写输入并立即保存`).toContain('prefs?.saveChatDraft(draftKey, value)')
      // 所有输入修改都经 setDraft：input 只在 setDraft 与回填的 LaunchedEffect 里被赋值
      expect(count(page, 'input = '), `${name}：input 只在 setDraft 与回填处赋值`).toBe(2)
      expect(page, `${name}：不得残留绕过保存的直接赋值`).not.toMatch(/input \+= |onValueChange = \{ input = |input = ""/)
      expect(page, `${name}：输入变化即存`).toContain('onValueChange = {')
      expect(page, `${name}：输入变化经 setDraft`).toMatch(/onValueChange = \{ (setDraft\(|fresh ->\n\s*setDraft\(fresh\))/)
      expect(page, `${name}：听写追加也经 setDraft`).toContain('d.onTranscribed = { text -> setDraft(input + text) }')
      const effectAt = page.indexOf('LaunchedEffect(draftRevision, draftKey) {')
      expect(effectAt, `${name}：以 revision 与会话键为键重读草稿`).toBeGreaterThanOrEqual(0)
      const effect = matching(page, page.indexOf('{', effectAt), '{', '}')
      expect(effect, `${name}：只在草稿与当前输入不同时回写`).toContain('if (loaded != input) input = loaded')
      expect(page, `${name}：读 chatDraftRevision`).toContain('val draftRevision = prefs?.chatDraftRevision ?: 0')
      // 发送：无附件时带待复用 requestId；受理后清草稿与输入
      expect(page, `${name}：仅无附件时取待复用 requestId`).toContain('val reusableRequestId = if (controller.attachments.isEmpty()) prefs?.chatDraftRequestId(draftKey) else null')
      const sends = page.match(/controller\.sendOrAttach\([^)]*\)/g) ?? []
      expect(sends.length, `${name}：发送调用数`).toBeGreaterThanOrEqual(1)
      for (const call of sends) expect(call, `${name}：每次发送都带待复用 requestId`).toContain('requestId = reusableRequestId')
      expect(count(page, 'prefs?.clearChatDraft(draftKey)'), `${name}：每处受理后清草稿`).toBe(sends.length)
      expect(count(page, 'setDraft("")'), `${name}：每处受理后清空输入`).toBe(sends.length)
      expect(page, `${name}：返回 true 才清草稿与输入（在受理判断块里）`).toMatch(/sendOrAttach\([^]*?\)\) \{\n\s*\/\/[^\n]*\n\s*prefs\?\.clearChatDraft\(draftKey\)\n\s*setDraft\(""\)/)
    }
    expect(read(paths.roomPage), '回车发送模式把换行压成空格也经 setDraft').toContain("if (enterToSend && input.contains('\\n')) setDraft(input.replace('\\n', ' '))")
    expect(read(paths.roomPage), '群聊不再直接改 input').not.toContain("input = input.replace('\\n', ' ')")
    expect(read(paths.roomPage), '@提及插入经 setDraft').toContain('setDraft(input.dropLast(1) + "@" + name + " ")')
    expect(read(paths.roomPage), '引用插入经 setDraft').toContain('setDraft((if (input.isBlank()) "" else input + " ") + tr("（引用了 $name 的聊天）", "(Quoted $name\'s chat)"))')
  })
})
