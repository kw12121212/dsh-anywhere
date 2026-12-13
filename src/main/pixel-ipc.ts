// 像素办公室页面的 IPC（electron-layout-security：ipc-sender-validation、dsbot-ipc-generated-whitelist）。
// 每个处理函数先校验发送方是允许来源的主 frame，再按生成的白名单校验端点名与参数形状；
// 返回给页面的错误只有失败原因与固定哨兵文本，不含 cookie、令牌、地址或原始输入。
import { FAILURE_TEXT } from './dsbot/api'
import type { ApiResult, FailureReason } from './dsbot/api'
import type { ConnectionSnapshot } from './dsbot/connection'
import { IPC_WHITELIST } from './dsbot/ipc-whitelist.generated'
import { isTrustedSender } from './ipc'
import { PIXEL_CHANNELS } from './pixel-channels'
import type { PixelCallResult, PixelFileResult } from './pixel-channels'
import { isAllowedApiFilePath } from './pixel-file'
import type { IpcEvent, IpcRegistrar } from './ipc'

export { PIXEL_CHANNELS }

export type { PixelCallResult }

export interface PixelIpcDeps {
  allowedOrigins: readonly string[]
  call(endpoint: string, payload: Record<string, unknown>): Promise<ApiResult>
  getSnapshot(): ConnectionSnapshot
  retry(): void
  openSettings(): void
  markRead?(chatId: string): boolean
  fetchFile?(filePath: string): Promise<PixelFileResult>
  offlineEnqueue?(item: { localId: string; targetId: string; mode: 'chat' | 'room'; requestId: string; text: string }): boolean
  offlineListQueue?(): unknown[]
  offlineSearch?(query: string): unknown[]
  offlineClearCache?(): boolean
  offlineSetSimulated?(offline: boolean): boolean
  /** 白名单调用收到远端 bot/stale 后的回调：装配处用它静默补一次 state（paused-work-043）。 */
  onStale?(): void
  /** 管理写端点或 models {} 调用成功后的回调：由主进程静默补一次带 since/models 的 state，渲染层不自发 state。 */
  onWriteSuccess?(endpoint: string, value: unknown): void
}

// 参数值只允许 JSON 原始值或原始值数组，常规端点序列化后不超过 4096 字节；
// 例外：cursor / after 是服务端下发、客户端原样回传的不透明游标，0.4.7 实测为对象
// （chat/room-chat cursor {part, beforeSeq}、room-chat tip {boot, sessionId, part, seq, roomSeq, openCounts}），
// 这两个键另外放行深度不超过 2 的普通 JSON 对象（叶子仍限原始值或原始值数组）。
// stage-image / stage-file 携带 base64 附件（≤16 MiB 原始字节膨胀约 21.3 MiB），单独放宽上限。
const MAX_PAYLOAD_LENGTH = 4096
const MAX_STAGED_PAYLOAD_LENGTH = 24 * 1024 * 1024
export const MAX_AVATAR_DATA_URL_CHARS = 160_000
const STAGED_ENDPOINTS = new Set(['stage-image', 'stage-file'])
const CURSOR_KEYS = new Set(['cursor', 'after'])
const MAX_CURSOR_DEPTH = 2
const REJECTED = '拒绝来自非本地页面或参数无效的请求'

// tech/dsbot-api.yaml 登记的真实结构化错误码白名单：仅透传此类已知 code，绝不透传原始 error.message。
const KNOWN_ERROR_CODES = new Set([
  'bot/invalid',
  'bot/refused',
  'bot/not-found',
  'bot/stale',
  'bot/read-only',
  'bot/forbidden',
  'bot/unavailable',
  'bot/internal',
  'bot/error',
  'bot/browser-off'
])

export function failure(reason: FailureReason, code?: string): PixelCallResult {
  const safeCode = code && KNOWN_ERROR_CODES.has(code) ? code : undefined
  return safeCode ? { ok: false, reason, error: FAILURE_TEXT[reason], code: safeCode } : { ok: false, reason, error: FAILURE_TEXT[reason] }
}

function isPrimitive(value: unknown): boolean {
  return value === null || typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))
}

function isPrimitiveOrList(value: unknown): boolean {
  return isPrimitive(value) || (Array.isArray(value) && value.every(isPrimitive))
}

// isCursorObject 判定游标对象：普通对象原型、嵌套不超过 MAX_CURSOR_DEPTH 层、叶子为原始值或原始值数组。
function isCursorObject(value: unknown, depth = 1): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) {
    return false
  }
  return Object.values(value).every((v) => isPrimitiveOrList(v) || (depth < MAX_CURSOR_DEPTH && isCursorObject(v, depth + 1)))
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype
}

function isStringArray(value: unknown): boolean {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

// 提问作答条目的形态（user-questions-043 / dock-fields-0310）：{id, selected[], custom?} 或 {selected[], custom?}。
// 只接受登记的键；selected 是字符串数组，custom 是字符串；至少带一个字段。
function isAnswerItem(value: unknown, requireId: boolean): boolean {
  if (!isPlainObject(value)) return false
  for (const key of Object.keys(value)) {
    if (key !== 'selected' && key !== 'custom' && !(requireId && key === 'id')) return false
  }
  if (requireId && !(typeof value['id'] === 'string' && value['id'] !== '')) return false
  if (value['selected'] === undefined && value['custom'] === undefined) return false
  if (value['selected'] !== undefined && !isStringArray(value['selected'])) return false
  return value['custom'] === undefined || typeof value['custom'] === 'string'
}

// 头像导入条目（avatar-library-endpoints-0310）：每次限 1 张，项为 {name, image}，仅 image 放宽至 MAX_AVATAR_DATA_URL_CHARS。
function isAvatarImportItems(value: unknown): boolean {
  if (!Array.isArray(value) || value.length !== 1) return false
  const item = value[0]
  if (!isPlainObject(item)) return false
  for (const key of Object.keys(item)) {
    if (key !== 'name' && key !== 'image') return false
  }
  return (
    typeof item['name'] === 'string' &&
    item['name'].length <= MAX_PAYLOAD_LENGTH &&
    typeof item['image'] === 'string' &&
    item['image'].length > 0 &&
    item['image'].length <= MAX_AVATAR_DATA_URL_CHARS
  )
}

// update-bot.avatar：null 清除，或 {shape?, image}（image 必填且非空，放宽至 MAX_AVATAR_DATA_URL_CHARS）。
function isUpdateBotAvatar(value: unknown): boolean {
  if (value === null) return true
  if (!isPlainObject(value)) return false
  const keys = Object.keys(value)
  if (keys.length === 0) return false
  for (const key of keys) {
    if (key !== 'shape' && key !== 'image') return false
  }
  if (value['shape'] !== undefined && (typeof value['shape'] !== 'string' || value['shape'].length > MAX_PAYLOAD_LENGTH)) return false
  return typeof value['image'] === 'string' && value['image'].length > 0 && value['image'].length <= MAX_AVATAR_DATA_URL_CHARS
}

// update-room.avatar（presets-room-avatar-043）：null 清除，或 {image}。
function isUpdateRoomAvatar(value: unknown): boolean {
  if (value === null) return true
  if (!isPlainObject(value)) return false
  const keys = Object.keys(value)
  if (keys.length !== 1 || keys[0] !== 'image') return false
  return typeof value['image'] === 'string' && value['image'].length > 0 && value['image'].length <= MAX_AVATAR_DATA_URL_CHARS
}

// create-bot.avatar（bot-manage-endpoints-0310）：{shape?}。
function isCreateBotAvatar(value: unknown): boolean {
  if (!isPlainObject(value)) return false
  const keys = Object.keys(value)
  for (const key of keys) {
    if (key !== 'shape') return false
  }
  return value['shape'] === undefined || (typeof value['shape'] === 'string' && value['shape'].length <= MAX_PAYLOAD_LENGTH)
}

/**
 * 嵌套负载的结构化放行：只有下列端点的登记键允许对象，形态按 tech/dsbot-api 登记；
 * 其余端点与键仍只放行原始值（游标键 cursor / after 另见 isCursorObject），4096 上限照常适用。
 * 严禁把嵌套负载压成字符串绕过。命中本表的键只按本表校验，不再套用游标规则。
 */
const NESTED_FIELDS: ReadonlyMap<string, ReadonlyMap<string, (value: unknown) => boolean>> = new Map([
  [
    'session-question-answer',
    new Map([['answers', (value: unknown) => Array.isArray(value) && value.length > 0 && value.every((item) => isAnswerItem(item, true))]])
  ],
  ['answer-question', new Map([['answer', (value: unknown) => isAnswerItem(value, false)]])],
  ['avatar-import', new Map([['items', isAvatarImportItems]])],
  ['update-bot', new Map([['avatar', isUpdateBotAvatar]])],
  ['update-room', new Map([['avatar', isUpdateRoomAvatar]])],
  ['create-bot', new Map([['avatar', isCreateBotAvatar]])]
])

// 提取头像负载中允许放宽的单个 image 字段长度（用于从总长度中扣除，确保其余字段仍受 4096 约束）。
function avatarImageExtraLength(endpoint: string, payload: Record<string, unknown>): number {
  if (endpoint === 'avatar-import' && Array.isArray(payload['items']) && payload['items'].length === 1) {
    const first = payload['items'][0]
    if (isPlainObject(first) && typeof first['image'] === 'string') {
      return JSON.stringify(first['image']).length
    }
  }
  if ((endpoint === 'update-bot' || endpoint === 'update-room') && isPlainObject(payload['avatar'])) {
    const img = payload['avatar']['image']
    if (typeof img === 'string') {
      return JSON.stringify(img).length
    }
  }
  return 0
}

// validCall 判定一次调用是否在白名单内：端点为可调用（post）登记端点，参数为普通对象且只含允许的键。
export function validCall(endpoint: unknown, payload: unknown): payload is Record<string, unknown> {
  const entry = IPC_WHITELIST.find((e) => e.endpoint === endpoint && e.kind === 'post')
  if (entry === undefined || typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    return false
  }
  if (Object.getPrototypeOf(payload) !== Object.prototype) {
    return false
  }
  for (const [key, value] of Object.entries(payload)) {
    if (!entry.payloadKeys.includes(key)) {
      return false
    }
    const nested = NESTED_FIELDS.get(entry.endpoint)?.get(key)
    if (nested !== undefined) {
      if (!nested(value)) {
        return false
      }
      continue
    }
    if (!isPrimitiveOrList(value) && !(CURSOR_KEYS.has(key) && isCursorObject(value))) {
      return false
    }
  }
  const limit = STAGED_ENDPOINTS.has(entry.endpoint) ? MAX_STAGED_PAYLOAD_LENGTH : MAX_PAYLOAD_LENGTH
  const totalLen = JSON.stringify(payload).length
  const extra = avatarImageExtraLength(entry.endpoint, payload as Record<string, unknown>)
  return totalLen - extra <= limit
}

const REFRESH_AFTER_SUCCESS_ENDPOINTS = new Set([
  'create-bot',
  'update-bot',
  'duplicate-bot',
  'delete-bot',
  'private-release',
  'set-main',
  'set-flags',
  'create-room',
  'update-room',
  'delete-room',
  'avatar-import',
  'avatar-delete',
  'add-agent',
  'agent-session',
  'agent-archive',
  'agent-rename',
  'agent-adopt',
  'remove-agent',
  'stop-agent',
  'local-agent-add',
  'local-agent-update',
  'local-agent-remove',
  'browser-takeover',
  'browser-give-back',
  'browser-stop',
  'models'
])

export function registerPixelIpc(ipc: IpcRegistrar, deps: PixelIpcDeps): void {
  const guard = (event: IpcEvent, args: unknown[], count: number): void => {
    if (!isTrustedSender(event, deps.allowedOrigins) || args.length !== count) {
      throw new Error(REJECTED)
    }
  }
  ipc.handle(PIXEL_CHANNELS.call, async (event, ...args): Promise<PixelCallResult> => {
    guard(event, args, 2)
    const [endpoint, payload] = args
    if (!validCall(endpoint, payload)) {
      return failure('not-allowed')
    }
    const result = await deps.call(endpoint as string, payload)
    if (result.ok) {
      if (REFRESH_AFTER_SUCCESS_ENDPOINTS.has(endpoint as string)) {
        deps.onWriteSuccess?.(endpoint as string, result.value)
      }
      return { ok: true, value: result.value }
    }
    // bot/stale：该项已变化。通知装配处静默刷新 state，并给页面一个可区分的标记（只提示，不自动重试）。
    if (result.code === 'bot/stale') {
      deps.onStale?.()
      return { ok: false, reason: result.reason, error: FAILURE_TEXT[result.reason], code: 'bot/stale', stale: true }
    }
    return failure(result.reason, result.code)
  })
  ipc.handle(PIXEL_CHANNELS.getSnapshot, (event, ...args) => {
    guard(event, args, 0)
    return deps.getSnapshot()
  })
  ipc.handle(PIXEL_CHANNELS.retry, (event, ...args) => {
    guard(event, args, 0)
    deps.retry()
  })
  ipc.handle(PIXEL_CHANNELS.openSettings, (event, ...args) => {
    guard(event, args, 0)
    deps.openSettings()
  })
  ipc.handle(PIXEL_CHANNELS.markRead, (event, ...args) => {
    guard(event, args, 1)
    const [chatId] = args
    if (typeof chatId !== 'string' || chatId === '' || !(deps.markRead?.(chatId) ?? false)) {
      throw new Error(REJECTED)
    }
  })
  ipc.handle(PIXEL_CHANNELS.fetchFile, async (event, ...args): Promise<PixelFileResult> => {
    guard(event, args, 1)
    const [filePath] = args
    if (!isAllowedApiFilePath(filePath) || !deps.fetchFile) {
      return { ok: false, code: 'invalid-path' }
    }
    return deps.fetchFile(filePath)
  })
  ipc.handle(PIXEL_CHANNELS.offlineEnqueue, (event, ...args) => {
    guard(event, args, 1)
    const item = args[0] as Record<string, unknown> | null
    if (
      !item ||
      typeof item.localId !== 'string' ||
      typeof item.targetId !== 'string' ||
      (item.mode !== 'chat' && item.mode !== 'room') ||
      typeof item.requestId !== 'string' ||
      typeof item.text !== 'string'
    ) {
      throw new Error(REJECTED)
    }
    return deps.offlineEnqueue?.({
      localId: item.localId,
      targetId: item.targetId,
      mode: item.mode,
      requestId: item.requestId,
      text: item.text
    }) ?? false
  })
  ipc.handle(PIXEL_CHANNELS.offlineListQueue, (event, ...args) => {
    guard(event, args, 0)
    return deps.offlineListQueue?.() ?? []
  })
  ipc.handle(PIXEL_CHANNELS.offlineSearch, (event, ...args) => {
    guard(event, args, 1)
    const [q] = args
    if (typeof q !== 'string') throw new Error(REJECTED)
    return deps.offlineSearch?.(q) ?? []
  })
  ipc.handle(PIXEL_CHANNELS.offlineClearCache, (event, ...args) => {
    guard(event, args, 0)
    return deps.offlineClearCache?.() ?? false
  })
  if (deps.offlineSetSimulated) {
    const setSimulated = deps.offlineSetSimulated
    ipc.handle(PIXEL_CHANNELS.offlineSetSimulated, (event, ...args) => {
      guard(event, args, 1)
      const [offline] = args
      if (typeof offline !== 'boolean') throw new Error(REJECTED)
      return setSimulated(offline)
    })
  }
}
