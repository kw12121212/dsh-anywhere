import type { FailureReason } from './dsbot/api'
import type { RoutePreference } from './home/types'

// 离线模拟测试通道门控：仅在未打包运行且显式携带 --dsh-test-offline-sim 时开启，
// 正式打包产物与常规运行均不注册该 IPC 通道、也不向像素页暴露 offlineSetSimulated。
export const PIXEL_OFFLINE_SIM_ARG = '--dsh-test-offline-sim'

export function pixelOfflineSimEnabled(isPackaged: boolean, argv: readonly string[]): boolean {
  return !isPackaged && argv.includes(PIXEL_OFFLINE_SIM_ARG)
}

// 本地回环 HTTP 更新源测试门控：仅在未打包运行且显式携带 --dsh-test-update-http 时开启，
// 正式打包产物恒为关闭，仅允许 HTTPS 更新源。
export const PIXEL_UPDATE_HTTP_TEST_ARG = '--dsh-test-update-http'

export function pixelUpdateHttpTestEnabled(isPackaged: boolean, argv: readonly string[]): boolean {
  return !isPackaged && argv.includes(PIXEL_UPDATE_HTTP_TEST_ARG)
}

// 像素办公室页面与主进程之间的 IPC 通道（主进程处理函数见 pixel-ipc.ts / office-update-ipc.ts，页面侧暴露见 src/preload/pixel.ts）。
export const PIXEL_CHANNELS = {
  call: 'pixel:call',
  getSnapshot: 'pixel:get-snapshot',
  snapshot: 'pixel:snapshot',
  retry: 'pixel:retry',
  openSettings: 'pixel:open-settings',
  // 只读数据订阅（delta-tech：只读、单向、无参数、不触发端点调用、不暴露写能力）
  team: 'pixel:team',
  notices: 'pixel:notices',
  // 本地未读标记（delta-tech：仅写本地状态文件、不触发端点调用、参数经主进程校验）
  markRead: 'pixel:mark-read',
  // 玩家化身状态（pixel-office-player-avatar：只读写本机 userData/pixel-avatar.json、按主机隔离、严格参数校验、不触发端点调用）
  avatarGet: 'pixel:avatar-get',
  avatarSave: 'pixel:avatar-save',
  // 已收获标记（pixel-town-harvest：只读写本机 userData/pixel-harvest.json、按主机隔离、严格参数校验、不触发端点调用）
  harvestGet: 'pixel:harvest-get',
  harvestMark: 'pixel:harvest-mark',
  // 主进程 GET /api/file 取字节通道（cookie 仅留主进程）
  fetchFile: 'pixel:fetch-file',
  offlineEnqueue: 'pixel:offline-enqueue',
  offlineListQueue: 'pixel:offline-list-queue',
  offlineSearch: 'pixel:offline-search',
  offlineClearCache: 'pixel:offline-clear-cache',
  offlineSetSimulated: 'pixel:offline-set-simulated',
  // 离线优先本地通道（electron-offline-first：只读写主进程本地离线库 / 队列 / 私有附件目录，不触发端点调用；
  // 来源与参数形状由主进程逐通道校验，非法一律以固定哨兵拒绝）
  offlineReadCache: 'pixel:offline-read-cache',
  offlineQueueUsage: 'pixel:offline-queue-usage',
  offlineRemoveQueueItem: 'pixel:offline-remove-queue-item',
  offlineRetryQueueItem: 'pixel:offline-retry-queue-item',
  offlineClearAttachmentQueue: 'pixel:offline-clear-attachment-queue',
  // 本机连接路线（manual-route-choice）：只读写主进程里唯一的路线偏好、重连家里，不触发端点调用；不含凭据、家里主机名与地址
  homeRouteGet: 'pixel:home-route-get',
  homeRouteSet: 'pixel:home-route-set',
  homeRetry: 'pixel:home-retry',
  // 连接路线测速（route-speed-test）：只在本机测，不触发端点调用；返回的状态不含家里主机名、地址、证书与会话
  homeSpeedTest: 'pixel:home-speed-test',
  // DSH Office 关于与自更新受控通道（delta-tech：独立更新源文件、临时目录下载、零 cookie、已校验 downloadId 单次安装）
  officeAboutInfo: 'pixel:office-about-info',
  officeSetUpdateSource: 'pixel:office-set-update-source',
  officeCheckUpdate: 'pixel:office-check-update',
  officeDownloadUpdate: 'pixel:office-download-update',
  officeInstallUpdate: 'pixel:office-install-update',
  officeUpdateProgress: 'pixel:office-update-progress'
} as const

/** 测速接口只接受这三个动作；都返回当时的状态。 */
export const PIXEL_SPEED_TEST_ACTIONS = ['start', 'cancel', 'status'] as const
export type PixelSpeedTestAction = (typeof PIXEL_SPEED_TEST_ACTIONS)[number]

/** 连接路线的显示内容（manual-route-choice）：含义同 HomeView 的对应字段，不含凭据、家里主机名与地址。 */
export interface PixelHomeRoute {
  route: string
  preference: RoutePreference
  routeProblem: string | null
  routeSelectable: boolean
}

export interface OfficeAboutInfo {
  appName: string
  version: string
  platform: 'win32' | 'darwin' | 'linux'
  updateSource: string | null
  diagEndpoint: string
  /** 绑定了家里电脑：更新与诊断使用家里的地址，手工填写的更新源只读（desktop-home-access）。 */
  homeBound?: boolean
  /** 自动更新状态快照（office-update-auto-retry-resume）：尚无任何更新活动时省略。 */
  update?: OfficeUpdateState
}

/** 玩家化身的保存值：格与所在建筑（室外为 null）。 */
export interface AvatarSaved {
  cell: { x: number; y: number }
  roomId: string | null
}

/** 已收获标记（pixel-town-harvest）：task id 与其有效更新时间（epoch 毫秒），不含任何任务正文。 */
export interface HarvestMark {
  id: string
  updatedAt: number
}

export type OfficeUpdateSourceResult =
  | { ok: true; sourceUrl: string | null }
  | { ok: false; reason: 'invalid' | 'https-only' | 'has-credentials' | 'write-failed' | 'home-bound' }

/** 更新检查 / 下载的失败码：network / timeout / http-5xx / http-429 为临时失败（自动退避重试），其余立即失败（office-update-auto-retry-resume）。 */
export type OfficeUpdateFailureCode =
  | 'no-source'
  | 'invalid-manifest'
  | 'redirect-blocked'
  | 'timeout'
  | 'network'
  | 'http-4xx'
  | 'http-5xx'
  | 'http-429'
  | 'busy'
  | 'invalid-candidate'
  | 'size-exceeded'
  | 'sha256-mismatch'

export type OfficeCheckUpdateResult =
  | { ok: true; status: 'up-to-date'; currentVersion: string }
  | {
      ok: true
      status: 'available'
      currentVersion: string
      candidate: { key: string; version: string; file: string; sha256: string; size?: number }
    }
  | {
      ok: false
      code: 'no-source' | 'invalid-manifest' | 'redirect-blocked' | 'timeout' | 'network' | 'http-4xx' | 'http-5xx' | 'http-429'
    }

/** 自动更新流程的阶段：检查 / 发现候选 / 下载 / 退避重试 / 等待网络恢复 / 校验 / 已校验可安装 / 失败 / 已是最新。 */
export type OfficeUpdatePhase =
  | 'checking'
  | 'available'
  | 'downloading'
  | 'retrying'
  | 'waiting-network'
  | 'verifying'
  | 'verified'
  | 'failed'
  | 'up-to-date'

export type OfficeUpdateActionKind = 'win-silent-with-fallback' | 'macos-replace' | 'linux-appimage-replace' | 'linux-deb-open-dir'

export interface OfficeUpdateCandidateInfo {
  version: string
  file: string
  sha256: string
  size?: number
}

/** 关于页更新状态快照（officeAboutInfo 返回；设置页挂载时据此恢复进行中 / 已校验状态）。 */
export interface OfficeUpdateState {
  phase: OfficeUpdatePhase
  candidate?: OfficeUpdateCandidateInfo
  downloadId: string | null
  actionKind?: OfficeUpdateActionKind
  receivedBytes: number
  totalBytes: number | null
  percent: number | null
  attempt: number
  nextRetryMs: number | null
  code?: OfficeUpdateFailureCode
}

export interface OfficeUpdateProgressEvent {
  downloadId: string
  receivedBytes: number
  totalBytes: number | null
  percent: number | null
  phase: OfficeUpdatePhase
  /** 第几次尝试（从 1 起）；retrying / waiting-network 时有意义。 */
  attempt?: number
  /** 下一次重试的退避毫秒；retrying 时有意义。 */
  nextRetryMs?: number
  code?: OfficeUpdateFailureCode
  candidate?: OfficeUpdateCandidateInfo
  actionKind?: OfficeUpdateActionKind
}

export type OfficeDownloadUpdateResult =
  | {
      ok: true
      downloadId: string
      version: string
      file: string
      sha256: string
      actionKind: OfficeUpdateActionKind
    }
  | {
      ok: false
      code: OfficeUpdateFailureCode
    }

export type OfficeInstallUpdateResult =
  | { ok: true; mode: 'appimage-replaced' | 'revealed-in-folder' }
  | { ok: false; code: 'invalid-download' | 'sha256-mismatch' | 'install-failed' }

// 白名单调用的返回：失败时只有原因、固定哨兵文本与可选的 tech 登记结构化 code（严禁透传原始 error.message）。
// stale=true 表示远端回 bot/stale（该项已变化）：主进程已静默刷新 state，页面只提示「已变化」且不自动重试。
export type PixelCallResult =
  | { ok: true; value: unknown }
  | { ok: false; reason: FailureReason; error: string; code?: string; stale?: true }

export type PixelFileResult =
  | { ok: true; mime: string; base64: string }
  | { ok: false; code: 'invalid-path' | 'cross-origin' | 'redirect-limit' | '413' | '404' | '403' | '401' | 'network' }

// ---- 离线优先本地通道的类型（electron-offline-first）：页面与主进程共用，只描述本地离线库 / 队列 / 附件目录的数据形状 ----

/** 排队行的附件元数据（字节在主进程私有目录，页面只拿到名称与大小）。 */
export interface PixelQueuedAttachmentMeta {
  kind: 'image' | 'file'
  name: string
  mediaType?: string
  bytes: number
}

/** 离线入队时随行提交的附件（data 为 base64，不经远端）。 */
export interface PixelOfflineNewAttachment {
  kind: 'image' | 'file'
  name: string
  mediaType?: string
  data: string
}

export interface PixelOfflineEnqueueItem {
  localId: string
  targetId: string
  mode: 'chat' | 'room'
  requestId: string
  text: string
  attachments?: readonly PixelOfflineNewAttachment[]
}

/** 离线入队结果：limit 为队列条数或附件字节达上限，invalid 为参数不合法，error 为本地写入失败。 */
export interface PixelOfflineEnqueueResult {
  ok: boolean
  reason?: 'limit' | 'invalid' | 'error'
}

/** 离线队列占用（当前源）。 */
export interface PixelOfflineQueueUsage {
  count: number
  maxCount: number
  attachmentBytes: number
  maxAttachmentBytes: number
}

/** 本地缓存读取结果：hit 为假时无 value。 */
export interface PixelOfflineCacheHit {
  hit: boolean
  value?: unknown
}
