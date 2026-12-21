import type { FailureReason } from './dsbot/api'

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
  // DSH Office 关于与自更新受控通道（delta-tech：独立更新源文件、临时目录下载、零 cookie、已校验 downloadId 单次安装）
  officeAboutInfo: 'pixel:office-about-info',
  officeSetUpdateSource: 'pixel:office-set-update-source',
  officeCheckUpdate: 'pixel:office-check-update',
  officeDownloadUpdate: 'pixel:office-download-update',
  officeInstallUpdate: 'pixel:office-install-update',
  officeUpdateProgress: 'pixel:office-update-progress'
} as const

export interface OfficeAboutInfo {
  appName: string
  version: string
  platform: 'win32' | 'darwin' | 'linux'
  updateSource: string | null
  diagEndpoint: string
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
  | { ok: false; reason: 'invalid' | 'https-only' | 'has-credentials' | 'write-failed' }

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
