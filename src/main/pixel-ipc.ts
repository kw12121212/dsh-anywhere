// 像素办公室页面的 IPC（electron-layout-security：ipc-sender-validation、dsbot-ipc-generated-whitelist）。
// 每个处理函数先校验发送方是允许来源的主 frame，再按生成的白名单校验端点名与参数形状；
// 返回给页面的错误只有失败原因与固定哨兵文本，不含 cookie、令牌、地址或原始输入。
import { FAILURE_TEXT } from './dsbot/api'
import type { ApiResult, FailureReason } from './dsbot/api'
import type { ConnectionSnapshot } from './dsbot/connection'
import { IPC_WHITELIST } from './dsbot/ipc-whitelist.generated'
import { isRoutePreference } from './home/routes'
import type { RoutePreference } from './home/routes'
import type { SpeedTestState } from './home/types'
import { isTrustedSender } from './ipc'
import { PIXEL_CHANNELS, PIXEL_SPEED_TEST_ACTIONS } from './pixel-channels'
import type {
  HarvestMark,
  PixelCallResult,
  PixelFileResult,
  PixelHomeRoute,
  PixelOfflineCacheHit,
  PixelOfflineEnqueueItem,
  PixelOfflineEnqueueResult,
  PixelOfflineNewAttachment,
  PixelOfflineQueueUsage,
  PixelSpeedTestAction
} from './pixel-channels'
import { validAvatarState, type AvatarSaved } from './pixel-avatar'
import { validHarvestMark } from './pixel-harvest'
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
  /** 玩家化身状态（pixel-office-player-avatar）：只读写本机文件，不触发 DS-Bot 调用。 */
  getAvatarState?(): AvatarSaved | null
  saveAvatarState?(state: AvatarSaved): boolean
  /** 已收获标记（pixel-town-harvest）：只读写本机文件，不触发 DS-Bot 调用；参数形状由处理器先校验。 */
  getHarvested?(): string[]
  markHarvested?(mark: HarvestMark): boolean
  fetchFile?(filePath: string): Promise<PixelFileResult>
  /** 离线发送队列入队（electron-offline-first）：可带附件；只写主进程本地队列，不触发端点调用。 */
  offlineEnqueue?(item: PixelOfflineEnqueueItem): PixelOfflineEnqueueResult
  offlineListQueue?(): unknown[]
  offlineSearch?(query: string): unknown[]
  offlineClearCache?(): boolean
  /** 离线优先本地通道（electron-offline-first）：只读写主进程本地离线库 / 队列 / 私有附件目录，不触发端点调用。 */
  offlineReadCache?(endpoint: string, payload: Record<string, unknown>): PixelOfflineCacheHit
  offlineQueueUsage?(): PixelOfflineQueueUsage
  offlineRemoveQueueItem?(localId: string): boolean
  offlineRetryQueueItem?(localId: string): boolean
  offlineClearAttachmentQueue?(): boolean
  offlineSetSimulated?(offline: boolean): boolean
  /** 本机连接路线（manual-route-choice）：读写主进程里唯一的路线偏好、重连家里；不触发端点调用。setHomeRoute 没有存下时返回 false。 */
  getHomeRoute?(): PixelHomeRoute
  setHomeRoute?(preference: RoutePreference): boolean
  retryHome?(): Promise<void>
  /** 连接路线测速（route-speed-test）：执行动作后返回当时的状态；不触发端点调用。 */
  homeSpeedTest?(action: PixelSpeedTestAction): SpeedTestState
  /** 白名单调用收到远端 bot/stale 后的回调：装配处用它静默补一次 state（paused-work-043）。 */
  onStale?(): void
  /** 管理写端点或 models {} 调用成功后的回调：由主进程静默补一次带 since/models 的 state，渲染层不自发 state。 */
  onWriteSuccess?(endpoint: string, value: unknown): void
  /** 页面取连接快照后的回调：装配处用它补推一次当前团队快照（团队订阅只推不拉，页面注册监听前的推送会被丢弃）。 */
  onGetSnapshot?(): void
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

// 离线优先本地通道的参数上限（electron-offline-first）：本地读缓存只放行会话页与图片端点、载荷 ≤4096；
// 入队附件 ≤5 个，每项恰含 kind / name / data（可选 mediaType），data 为 base64 字符串且各条与总和 ≤24 MiB（与在线 stage-* 同上限）；
// 本地 id 为非空字符串 ≤512。全部只操作主进程本地离线库 / 队列 / 附件目录，不触发任何远端请求。
const OFFLINE_READ_ENDPOINTS = new Set(['chat', 'room-chat', 'agent-chat', 'image'])
const MAX_OFFLINE_PAYLOAD_LENGTH = 4096
const MAX_OFFLINE_ATTACHMENTS = 5
const MAX_OFFLINE_ATTACHMENT_DATA_CHARS = 24 * 1024 * 1024
const MAX_OFFLINE_ATTACHMENT_NAME = 512
const MAX_OFFLINE_MEDIA_TYPE = 255
const MAX_LOCAL_ID_LENGTH = 512
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/
const DEFAULT_QUEUE_USAGE: PixelOfflineQueueUsage = {
  count: 0,
  maxCount: 200,
  attachmentBytes: 0,
  maxAttachmentBytes: 512 * 1024 * 1024
}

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

function isValidLocalId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_LOCAL_ID_LENGTH
}

// 入队附件（可选）：≤5 项，每项恰含 kind∈{image,file}、name(非空≤512)、data(非空 base64)，可选 mediaType(≤255)；
// 各条与总和均 ≤24 MiB 字符；多余键 / 非法值一律不通过。
function validOfflineAttachments(value: unknown): value is PixelOfflineNewAttachment[] {
  if (value === undefined) return true
  if (!Array.isArray(value) || value.length > MAX_OFFLINE_ATTACHMENTS) return false
  let total = 0
  for (const att of value) {
    if (!isPlainObject(att)) return false
    for (const key of Object.keys(att)) {
      if (key !== 'kind' && key !== 'name' && key !== 'data' && key !== 'mediaType') return false
    }
    if (att['kind'] !== 'image' && att['kind'] !== 'file') return false
    if (typeof att['name'] !== 'string' || att['name'].length === 0 || att['name'].length > MAX_OFFLINE_ATTACHMENT_NAME) return false
    if (att['mediaType'] !== undefined && (typeof att['mediaType'] !== 'string' || att['mediaType'].length > MAX_OFFLINE_MEDIA_TYPE)) {
      return false
    }
    const data = att['data']
    if (typeof data !== 'string' || data.length === 0 || data.length > MAX_OFFLINE_ATTACHMENT_DATA_CHARS || !BASE64_PATTERN.test(data)) {
      return false
    }
    total += data.length
  }
  return total <= MAX_OFFLINE_ATTACHMENT_DATA_CHARS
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

// —— 系统设置嵌套负载逐键形态校验（settings-nested-ipc-limits） ——
const MAX_PROVIDER_MODELS_COUNT = 500
const MAX_PROVIDER_MODELS_BYTES = 256 * 1024
const MAX_PROVIDER_PATCH_BYTES = 64 * 1024
const MAX_CAPABILITY_MAP_BYTES = 16 * 1024
const MAX_CAPABILITY_CONTENT_BYTES = 128 * 1024
const MAX_IM_FIELDS_BYTES = 16 * 1024
const MAX_SCHEDULE_WHEN_BYTES = 4 * 1024
const MAX_CONNECTOR_NESTED_BYTES = 16 * 1024
const MAX_CONNECTOR_IMPORT_BYTES = 32 * 1024
const MAX_MEMORY_LIMITS_BYTES = 4 * 1024

const PROVIDER_MODEL_KEYS = new Set(['id', 'name', 'contextWindow', 'maxTokens', 'input', 'reasoning', 'reasoningEfforts'])
const PROVIDER_PATCH_KEYS = new Set(['displayName', 'baseURL', 'api', 'models', 'modelOverrides', 'retryPolicy'])
const SCHEDULE_WHEN_KEYS = new Set(['kind', 'at', 'time', 'timeZone', 'weekdays', 'minutes'])
const CONNECTOR_OAUTH_KEYS = new Set(['clientId', 'clientSecret', 'authUrl', 'tokenUrl', 'scopes', 'scope', 'redirectUri'])
const CONNECTOR_IMPORT_ITEM_KEYS = new Set(['source', 'name'])
const MEMORY_LIMIT_SCOPES = new Set(['group', 'bot', 'team'])

function isStringMap(value: unknown, maxBytes: number): boolean {
  if (!isPlainObject(value)) return false
  for (const v of Object.values(value)) {
    if (typeof v !== 'string') return false
  }
  return JSON.stringify(value).length <= maxBytes
}

function isProviderModelItem(value: unknown): boolean {
  if (!isPlainObject(value)) return false
  for (const key of Object.keys(value)) {
    if (!PROVIDER_MODEL_KEYS.has(key)) return false
  }
  if (typeof value['id'] !== 'string' || value['id'].length === 0) return false
  if (value['name'] !== undefined && typeof value['name'] !== 'string') return false
  if (value['contextWindow'] !== undefined && !(typeof value['contextWindow'] === 'number' && Number.isFinite(value['contextWindow']))) return false
  if (value['maxTokens'] !== undefined && !(typeof value['maxTokens'] === 'number' && Number.isFinite(value['maxTokens']))) return false
  if (value['input'] !== undefined && !isStringArray(value['input'])) return false
  if (value['reasoning'] !== undefined && typeof value['reasoning'] !== 'boolean') return false
  if (value['reasoningEfforts'] !== undefined && !isStringArray(value['reasoningEfforts'])) return false
  return true
}

function isProviderModelsList(value: unknown): boolean {
  if (!Array.isArray(value) || value.length > MAX_PROVIDER_MODELS_COUNT) return false
  if (!value.every(isProviderModelItem)) return false
  return JSON.stringify(value).length <= MAX_PROVIDER_MODELS_BYTES
}

function isProviderPatch(value: unknown): boolean {
  if (!isPlainObject(value)) return false
  for (const key of Object.keys(value)) {
    if (!PROVIDER_PATCH_KEYS.has(key)) return false
  }
  if (value['displayName'] !== undefined && value['displayName'] !== null && typeof value['displayName'] !== 'string') return false
  if (value['baseURL'] !== undefined && value['baseURL'] !== null && typeof value['baseURL'] !== 'string') return false
  if (value['api'] !== undefined && value['api'] !== null && typeof value['api'] !== 'string') return false
  if (value['models'] !== undefined && value['models'] !== null && !isProviderModelsList(value['models'])) return false
  if (value['modelOverrides'] !== undefined && value['modelOverrides'] !== null && !isPlainObject(value['modelOverrides'])) return false
  if (value['retryPolicy'] !== undefined && value['retryPolicy'] !== null && !isPlainObject(value['retryPolicy'])) return false
  return JSON.stringify(value).length <= MAX_PROVIDER_PATCH_BYTES
}

function isScheduleWhen(value: unknown): boolean {
  if (!isPlainObject(value)) return false
  for (const [k, v] of Object.entries(value)) {
    if (!SCHEDULE_WHEN_KEYS.has(k)) return false
    if (!isPrimitiveOrList(v)) return false
  }
  return JSON.stringify(value).length <= MAX_SCHEDULE_WHEN_BYTES
}

function isConnectorOAuth(value: unknown): boolean {
  if (!isPlainObject(value)) return false
  for (const [k, v] of Object.entries(value)) {
    if (!CONNECTOR_OAUTH_KEYS.has(k)) return false
    if (k === 'scopes') {
      if (!isStringArray(v)) return false
    } else if (typeof v !== 'string') {
      return false
    }
  }
  return JSON.stringify(value).length <= MAX_CONNECTOR_NESTED_BYTES
}

function isConnectorImportItems(value: unknown): boolean {
  if (!Array.isArray(value) || value.length === 0 || value.length > 200) return false
  for (const item of value) {
    if (!isPlainObject(item)) return false
    for (const key of Object.keys(item)) {
      if (!CONNECTOR_IMPORT_ITEM_KEYS.has(key)) return false
    }
    if (typeof item['source'] !== 'string' || item['source'].length === 0) return false
    if (typeof item['name'] !== 'string' || item['name'].length === 0) return false
  }
  return JSON.stringify(value).length <= MAX_CONNECTOR_IMPORT_BYTES
}

function isMemoryLimitsMap(value: unknown): boolean {
  if (!isPlainObject(value)) return false
  for (const [k, v] of Object.entries(value)) {
    if (!MEMORY_LIMIT_SCOPES.has(k)) return false
    if (typeof v !== 'number' || !Number.isInteger(v)) return false
  }
  return JSON.stringify(value).length <= MAX_MEMORY_LIMITS_BYTES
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
  ['create-bot', new Map([['avatar', isCreateBotAvatar]])],
  ['provider-add', new Map([['models', isProviderModelsList]])],
  ['provider-models-save', new Map([['models', isProviderModelsList]])],
  ['provider-save', new Map([['patch', isProviderPatch]])],
  [
    'capability-save',
    new Map<string, (value: unknown) => boolean>([
      ['env', (v) => isStringMap(v, MAX_CAPABILITY_MAP_BYTES)],
      ['headers', (v) => isStringMap(v, MAX_CAPABILITY_MAP_BYTES)],
      ['content', (v) => typeof v === 'string' && v.length <= MAX_CAPABILITY_CONTENT_BYTES]
    ])
  ],
  ['im-add', new Map([['fields', (v: unknown) => isStringMap(v, MAX_IM_FIELDS_BYTES)]])],
  ['im-update', new Map([['fields', (v: unknown) => isStringMap(v, MAX_IM_FIELDS_BYTES)]])],
  ['schedule-create', new Map([['when', isScheduleWhen]])],
  [
    'connector-add',
    new Map<string, (value: unknown) => boolean>([
      ['headers', (v) => isStringMap(v, MAX_CONNECTOR_NESTED_BYTES)],
      ['env', (v) => isStringMap(v, MAX_CONNECTOR_NESTED_BYTES)],
      ['oauth', isConnectorOAuth]
    ])
  ],
  ['connector-import', new Map([['items', isConnectorImportItems]])],
  ['set-prefs', new Map([['memoryLimits', isMemoryLimitsMap]])]
])

const RELAXED_NESTED_ENDPOINTS = new Set([
  'provider-add',
  'provider-models-save',
  'provider-save',
  'capability-save',
  'im-add',
  'im-update',
  'schedule-create',
  'connector-add',
  'connector-import',
  'set-prefs'
])

// 提取已单独校验上限的嵌套/放宽字段长度，从总长度中扣除，确保其余非白名单键仍严格受 4096 字符上限约束。
function extraAllowedLength(endpoint: string, payload: Record<string, unknown>): number {
  let extra = 0
  if (endpoint === 'avatar-import' && Array.isArray(payload['items']) && payload['items'].length === 1) {
    const first = payload['items'][0]
    if (isPlainObject(first) && typeof first['image'] === 'string') {
      extra += JSON.stringify(first['image']).length
    }
  }
  if ((endpoint === 'update-bot' || endpoint === 'update-room') && isPlainObject(payload['avatar'])) {
    const img = payload['avatar']['image']
    if (typeof img === 'string') {
      extra += JSON.stringify(img).length
    }
  }
  if (RELAXED_NESTED_ENDPOINTS.has(endpoint)) {
    const nestedMap = NESTED_FIELDS.get(endpoint)
    if (nestedMap) {
      for (const key of nestedMap.keys()) {
        if (key in payload && payload[key] !== undefined) {
          extra += JSON.stringify(payload[key]).length
        }
      }
    }
  }
  return extra
}

// state / hello 属主进程握手专用端点，不向像素渲染页开放直接 IPC 调用（状态与能力经快照/推送下发）。
const HANDSHAKE_ONLY_ENDPOINTS = new Set(['state', 'hello'])

// validCall 判定一次调用是否在白名单内：端点为可调用（post）登记端点，参数为普通对象且只含允许的键。
export function validCall(endpoint: unknown, payload: unknown): payload is Record<string, unknown> {
  if (typeof endpoint !== 'string' || HANDSHAKE_ONLY_ENDPOINTS.has(endpoint)) {
    return false
  }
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
  const extra = extraAllowedLength(entry.endpoint, payload as Record<string, unknown>)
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
  // settings 写端点（不含 schedule-* 与 diagnostics-clear）
  'provider-add',
  'provider-save',
  'provider-key',
  'provider-remove',
  'provider-models-save',
  'capability-save',
  'capability-delete',
  'capability-approve',
  'bot-capability',
  'im-add',
  'im-update',
  'im-remove',
  'im-pair',
  'im-unpair',
  'secret-set',
  'secret-update',
  'secret-delete',
  'secret-store',
  'connector-connect',
  'connector-sign-in-code',
  'connector-set',
  'connector-add',
  'connector-remove',
  'connector-import',
  'mail-account-add',
  'mail-account-remove',
  'mail-rule-set',
  'set-prefs',
  'section-save',
  'section-order',
  'section-delete',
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
    const snapshot = deps.getSnapshot()
    deps.onGetSnapshot?.()
    return snapshot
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
  // 玩家化身：0 参读当前主机的保存值（没有为 null）；保存恰 1 参且严格形状，非法/多余键/越界一律拒绝，两条都不触发端点调用。
  ipc.handle(PIXEL_CHANNELS.avatarGet, (event, ...args): AvatarSaved | null => {
    guard(event, args, 0)
    return deps.getAvatarState?.() ?? null
  })
  ipc.handle(PIXEL_CHANNELS.avatarSave, (event, ...args): boolean => {
    guard(event, args, 1)
    const [state] = args
    if (!validAvatarState(state) || !(deps.saveAvatarState?.(state) ?? false)) {
      throw new Error(REJECTED)
    }
    return true
  })
  // 已收获标记（pixel-town-harvest）：get 无参返回当前主机保留的 task id 数组；mark 恰 1 参且严格形状 {id, updatedAt}，
  // 非法 / 多余键 / 超长 / 负数一律以固定哨兵拒绝；两者都不触发端点调用。
  ipc.handle(PIXEL_CHANNELS.harvestGet, (event, ...args): string[] => {
    guard(event, args, 0)
    return deps.getHarvested?.() ?? []
  })
  ipc.handle(PIXEL_CHANNELS.harvestMark, (event, ...args): boolean => {
    guard(event, args, 1)
    const [mark] = args
    if (!validHarvestMark(mark) || !(deps.markHarvested?.(mark) ?? false)) {
      throw new Error(REJECTED)
    }
    return true
  })
  ipc.handle(PIXEL_CHANNELS.homeRouteGet, (event, ...args): PixelHomeRoute => {
    guard(event, args, 0)
    return deps.getHomeRoute?.() ?? { route: '', preference: 'auto', routeProblem: null, routeSelectable: false }
  })
  ipc.handle(PIXEL_CHANNELS.homeRouteSet, (event, ...args): boolean => {
    guard(event, args, 1)
    const [preference] = args
    if (!isRoutePreference(preference)) {
      throw new Error(REJECTED)
    }
    return deps.setHomeRoute?.(preference) ?? false
  })
  ipc.handle(PIXEL_CHANNELS.homeRetry, async (event, ...args): Promise<void> => {
    guard(event, args, 0)
    await deps.retryHome?.()
  })
  ipc.handle(PIXEL_CHANNELS.homeSpeedTest, (event, ...args): SpeedTestState => {
    guard(event, args, 1)
    const [action] = args
    if (!PIXEL_SPEED_TEST_ACTIONS.includes(action as PixelSpeedTestAction)) {
      throw new Error(REJECTED)
    }
    return deps.homeSpeedTest?.(action as PixelSpeedTestAction) ?? { phase: 'idle', results: [], fastest: null, fastestTtfb: null, cooldownMs: 0 }
  })
  ipc.handle(PIXEL_CHANNELS.fetchFile, async (event, ...args): Promise<PixelFileResult> => {
    guard(event, args, 1)
    const [filePath] = args
    if (!isAllowedApiFilePath(filePath) || !deps.fetchFile) {
      return { ok: false, code: 'invalid-path' }
    }
    return deps.fetchFile(filePath)
  })
  // 离线入队（electron-offline-first）：原字段照旧校验，附件按 validOfflineAttachments 校验；deps 缺失或本地写入抛错返回 error。
  ipc.handle(PIXEL_CHANNELS.offlineEnqueue, (event, ...args): PixelOfflineEnqueueResult => {
    guard(event, args, 1)
    const item = args[0] as Record<string, unknown> | null
    if (
      !item ||
      typeof item.localId !== 'string' ||
      typeof item.targetId !== 'string' ||
      (item.mode !== 'chat' && item.mode !== 'room') ||
      typeof item.requestId !== 'string' ||
      typeof item.text !== 'string' ||
      !validOfflineAttachments(item.attachments)
    ) {
      throw new Error(REJECTED)
    }
    try {
      return (
        deps.offlineEnqueue?.({
          localId: item.localId,
          targetId: item.targetId,
          mode: item.mode,
          requestId: item.requestId,
          text: item.text,
          ...(item.attachments === undefined ? {} : { attachments: item.attachments })
        }) ?? { ok: false, reason: 'error' }
      )
    } catch {
      return { ok: false, reason: 'error' }
    }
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
  // 离线优先本地通道（electron-offline-first）：端点 / 载荷 / 本地 id 不合法以固定哨兵拒绝；
  // deps 缺失或本地读写抛错时返回「未命中 / 默认占用 / false」，不让缓存异常影响页面。
  ipc.handle(PIXEL_CHANNELS.offlineReadCache, (event, ...args): PixelOfflineCacheHit => {
    guard(event, args, 2)
    const [endpoint, payload] = args
    if (
      typeof endpoint !== 'string' ||
      !OFFLINE_READ_ENDPOINTS.has(endpoint) ||
      !isPlainObject(payload) ||
      JSON.stringify(payload).length > MAX_OFFLINE_PAYLOAD_LENGTH
    ) {
      throw new Error(REJECTED)
    }
    try {
      return deps.offlineReadCache?.(endpoint, payload) ?? { hit: false }
    } catch {
      return { hit: false }
    }
  })
  ipc.handle(PIXEL_CHANNELS.offlineQueueUsage, (event, ...args): PixelOfflineQueueUsage => {
    guard(event, args, 0)
    try {
      return deps.offlineQueueUsage?.() ?? DEFAULT_QUEUE_USAGE
    } catch {
      return DEFAULT_QUEUE_USAGE
    }
  })
  ipc.handle(PIXEL_CHANNELS.offlineRemoveQueueItem, (event, ...args): boolean => {
    guard(event, args, 1)
    const [localId] = args
    if (!isValidLocalId(localId)) throw new Error(REJECTED)
    try {
      return deps.offlineRemoveQueueItem?.(localId) ?? false
    } catch {
      return false
    }
  })
  ipc.handle(PIXEL_CHANNELS.offlineRetryQueueItem, (event, ...args): boolean => {
    guard(event, args, 1)
    const [localId] = args
    if (!isValidLocalId(localId)) throw new Error(REJECTED)
    try {
      return deps.offlineRetryQueueItem?.(localId) ?? false
    } catch {
      return false
    }
  })
  ipc.handle(PIXEL_CHANNELS.offlineClearAttachmentQueue, (event, ...args): boolean => {
    guard(event, args, 0)
    try {
      return deps.offlineClearAttachmentQueue?.() ?? false
    } catch {
      return false
    }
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
