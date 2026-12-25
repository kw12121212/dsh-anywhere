// 像素版输入框草稿（pixel-office-chat-draft）：按 host + mode + targetId 隔离，存渲染层 localStorage，独立于连接状态；
// 每次输入变化即写入（清空即删除），发送被受理即清除，纯文字发送失败把文字与待复用 requestId 退回草稿；
// 另管离线队列 localId → 草稿键的映射，供补发失败的纯文字队列行回收时定位会话。不写日志、不上传、不随清除离线缓存删除。

/** 一条会话草稿：输入框文字，以及失败回退留下的待复用 requestId（用户未编辑就重发时复用，避免重复投递）。 */
export interface ChatDraft {
  readonly text: string
  readonly requestId?: string
}

/** 草稿变更订阅者：收到被改动的草稿键。 */
export type ChatDraftChangeListener = (key: string) => void

/** 回收时需要的离线队列行字段（主进程 PixelQueuedSend 的子集，便于单测）。 */
export interface QueuedTextRow {
  readonly localId: string
  readonly status: string
  readonly text?: string
  readonly requestId?: string
  readonly attachments?: readonly unknown[]
}

const DRAFT_PREFIX = 'dsh-pixel-draft:'
const QUEUE_DRAFT_PREFIX = 'dsh-pixel-queue-draft:'
const listeners = new Set<ChatDraftChangeListener>()

const hostPart = (hostId: string | undefined): string => hostId ?? 'local'

/** 草稿键：dsh-pixel-draft:<host|local>:<mode>:<targetId>——换主机或换会话都不串稿。 */
export function chatDraftKey(hostId: string | undefined, mode: string, targetId: string): string {
  return `${DRAFT_PREFIX}${hostPart(hostId)}:${mode}:${targetId}`
}

/** 读草稿：坏 JSON、形状不对或存储异常一律按空草稿处理，不抛。 */
export function readChatDraft(key: string): ChatDraft {
  try {
    const raw = window.localStorage.getItem(key)
    if (raw === null) return { text: '' }
    const parsed = JSON.parse(raw) as unknown
    if (typeof parsed !== 'object' || parsed === null) return { text: '' }
    const record = parsed as { text?: unknown; requestId?: unknown }
    const text = typeof record.text === 'string' ? record.text : ''
    const requestId = typeof record.requestId === 'string' && record.requestId.length > 0 ? record.requestId : undefined
    return requestId === undefined ? { text } : { text, requestId }
  } catch {
    return { text: '' }
  }
}

/** 写草稿：文字为空即删除该键；存储异常吞掉不抛。不带 requestId 即把待复用 requestId 清掉。 */
export function writeChatDraft(key: string, draft: ChatDraft): void {
  try {
    if (draft.text.length === 0) {
      window.localStorage.removeItem(key)
      return
    }
    window.localStorage.setItem(key, JSON.stringify(draft.requestId === undefined ? { text: draft.text } : { text: draft.text, requestId: draft.requestId }))
  } catch {
    // 存储不可用（配额 / 隐私模式）：草稿只在内存里，本次会话仍可发送
  }
}

/** 输入框每次变化即保存：写文字并清掉待复用 requestId（编辑过的文字重发按新消息算）；空文字即删除草稿。 */
export function saveChatDraft(key: string, text: string): void {
  writeChatDraft(key, { text })
}

/** 发送被受理（在线派发或离线入队成功）后清除该会话草稿与待复用 requestId。 */
export function clearChatDraft(key: string): void {
  try {
    window.localStorage.removeItem(key)
  } catch {
    // 忽略存储异常
  }
}

/** 订阅草稿变更（失败回退 / 队列回收回填时通知）；返回退订函数。 */
export function subscribeChatDraftChanges(listener: ChatDraftChangeListener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/**
 * 发送失败的纯文字退回该会话草稿：现有草稿为空 → 文字原样并保留 requestId；现有草稿非空 → 失败文字 + 换行 + 现有草稿，
 * 且不保留 requestId。写后通知订阅者（已打开的会话立即回填输入框）。
 */
export function restoreChatDraft(key: string, failedText: string, requestId?: string): void {
  const current = readChatDraft(key)
  const merged = failedText.length === 0 ? current.text : current.text.length === 0 ? failedText : `${failedText}\n${current.text}`
  writeChatDraft(key, current.text.length === 0 ? { text: merged, requestId } : { text: merged })
  for (const listener of [...listeners]) listener(key)
}

// ---- 离线队列 localId → 草稿键映射（只在 offlineEnqueue 返回 ok 后写入）----

const queueDraftStorageKey = (hostId: string | undefined, localId: string): string => `${QUEUE_DRAFT_PREFIX}${hostPart(hostId)}:${localId}`

/** 某条排队行对应的草稿键；没有映射为 null。 */
export function queuedDraftKeyOf(hostId: string | undefined, localId: string): string | null {
  try {
    return window.localStorage.getItem(queueDraftStorageKey(hostId, localId))
  } catch {
    return null
  }
}

/** 离线入队成功后记下 localId → 草稿键，补发失败回收时据此把文字退回对应会话。 */
export function rememberQueuedDraftKey(hostId: string | undefined, localId: string, draftKey: string): void {
  try {
    window.localStorage.setItem(queueDraftStorageKey(hostId, localId), draftKey)
  } catch {
    // 忽略存储异常：最坏情况是回收时找不到会话，行保持未发送
  }
}

function forgetQueuedDraftKey(hostId: string | undefined, localId: string): void {
  try {
    window.localStorage.removeItem(queueDraftStorageKey(hostId, localId))
  } catch {
    // 忽略存储异常
  }
}

/** 清理当前主机下队列里已不存在（已补发受理、已删除）的行的映射。 */
export function pruneQueuedDraftKeys(hostId: string | undefined, presentLocalIds: readonly string[]): void {
  const prefix = `${QUEUE_DRAFT_PREFIX}${hostPart(hostId)}:`
  const present = new Set(presentLocalIds)
  try {
    const stale: string[] = []
    for (let i = 0; i < window.localStorage.length; i++) {
      const storageKey = window.localStorage.key(i)
      if (storageKey !== null && storageKey.startsWith(prefix) && !present.has(storageKey.slice(prefix.length))) stale.push(storageKey)
    }
    for (const storageKey of stale) window.localStorage.removeItem(storageKey)
  } catch {
    // 忽略存储异常
  }
}

/**
 * 回收失败的纯文字队列行：只看 status === 'failed'、无附件、正文非空且有映射的行；await removeItem(localId) 返回 true 才把
 * 文字与 requestId 退回映射的会话草稿并删除映射。remove 失败 / 无映射 / 带附件的行原样保留（媒体行仍可手动重试或删除）。
 * 返回被回收的 localId。
 */
export async function consumeFailedQueuedTextRows(
  hostId: string | undefined,
  queue: readonly QueuedTextRow[],
  removeItem: (localId: string) => Promise<boolean>
): Promise<string[]> {
  const removed: string[] = []
  for (const row of queue) {
    if (row.status !== 'failed' || (row.attachments?.length ?? 0) > 0 || (row.text?.length ?? 0) === 0) continue
    const draftKey = queuedDraftKeyOf(hostId, row.localId)
    if (draftKey === null) continue
    let ok = false
    try {
      ok = await removeItem(row.localId)
    } catch {
      ok = false
    }
    if (!ok) continue
    restoreChatDraft(draftKey, row.text ?? '', row.requestId)
    forgetQueuedDraftKey(hostId, row.localId)
    removed.push(row.localId)
  }
  return removed
}
