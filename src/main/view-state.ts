// 保存类 IPC（设置保存）的返回：失败时 error 为不含 token 的固定可读文本，
// 不经由抛错传递，避免 IPC 错误包装把通道名等细节暴露给页面。
export type SaveResult = { ok: true } | { ok: false; error: string }

// 设置窗口与主进程之间的 IPC 通道。
export const IPC_CHANNELS = {
  getSettingsURL: 'settings:get-url',
  saveSettings: 'settings:save',
  diagGetEndpoint: 'diag:get-endpoint',
  diagSaveEndpoint: 'diag:save-endpoint',
  diagClearEndpoint: 'diag:clear-endpoint'
} as const
