import type { FailureReason } from './dsbot/api'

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
  fetchFile: 'pixel:fetch-file'
} as const

// 白名单调用的返回：失败时只有原因与固定哨兵文本。
export type PixelCallResult = { ok: true; value: unknown } | { ok: false; reason: FailureReason; error: string }

export type PixelFileResult =
  | { ok: true; mime: string; base64: string }
  | { ok: false; code: 'invalid-path' | 'cross-origin' | 'redirect-limit' | '413' | '404' | '403' | '401' | 'network' }
