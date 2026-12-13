import type { FailureReason } from './dsbot/api'

// 离线模拟测试通道门控：仅在未打包运行且显式携带 --dsh-test-offline-sim 时开启，
// 正式打包产物与常规运行均不注册该 IPC 通道、也不向像素页暴露 offlineSetSimulated。
export const PIXEL_OFFLINE_SIM_ARG = '--dsh-test-offline-sim'

export function pixelOfflineSimEnabled(isPackaged: boolean, argv: readonly string[]): boolean {
  return !isPackaged && argv.includes(PIXEL_OFFLINE_SIM_ARG)
}

// 像素办公室页面与主进程之间的 IPC 通道（主进程处理函数见 pixel-ipc.ts，页面侧暴露见 src/preload/pixel.ts）。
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
  // 主进程 GET /api/file 取字节通道（cookie 仅留主进程）
  fetchFile: 'pixel:fetch-file',
  offlineEnqueue: 'pixel:offline-enqueue',
  offlineListQueue: 'pixel:offline-list-queue',
  offlineSearch: 'pixel:offline-search',
  offlineClearCache: 'pixel:offline-clear-cache',
  offlineSetSimulated: 'pixel:offline-set-simulated'
} as const

// 白名单调用的返回：失败时只有原因、固定哨兵文本与可选的 tech 登记结构化 code（严禁透传原始 error.message）。
// stale=true 表示远端回 bot/stale（该项已变化）：主进程已静默刷新 state，页面只提示「已变化」且不自动重试。
export type PixelCallResult =
  | { ok: true; value: unknown }
  | { ok: false; reason: FailureReason; error: string; code?: string; stale?: true }

export type PixelFileResult =
  | { ok: true; mime: string; base64: string }
  | { ok: false; code: 'invalid-path' | 'cross-origin' | 'redirect-limit' | '413' | '404' | '403' | '401' | 'network' }
