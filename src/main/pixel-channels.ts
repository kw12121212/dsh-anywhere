import type { FailureReason } from './dsbot/api'

// 像素办公室页面与主进程之间的 IPC 通道（主进程处理函数见 pixel-ipc.ts，页面侧暴露见 src/preload/pixel.ts）。
export const PIXEL_CHANNELS = {
  call: 'pixel:call',
  getSnapshot: 'pixel:get-snapshot',
  snapshot: 'pixel:snapshot',
  retry: 'pixel:retry',
  openSettings: 'pixel:open-settings'
} as const

// 白名单调用的返回：失败时只有原因与固定哨兵文本。
export type PixelCallResult = { ok: true; value: unknown } | { ok: false; reason: FailureReason; error: string }
