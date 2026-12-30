import type { Pairing, RoutePreference, SpeedTestState } from './home/types'
import type { FailureReason } from './probe'

export type UiMode = 'pixel' | 'classic'

// 主窗口本地页面要显示的内容；由主进程下发，本地页面只负责渲染（经典外壳控制器经此向本地视图通报状态）。
export type LocalState =
  | { view: 'connecting' }
  | { view: 'error'; url: string; reason: FailureReason }
  | { view: 'unconfigured'; invalidConfig: boolean }
  | { view: 'reauth' }
  | { view: 'home-problem'; title: string; detail: string; action: 'retry' | 'settings' }

// 保存类 IPC（设置保存）的返回：失败时 error 为不含 token 的固定可读文本，
// 不经由抛错传递，避免 IPC 错误包装把通道名等细节暴露给页面。
export type SaveResult = { ok: true } | { ok: false; error: string }

// HomeView 是「家里电脑」在本地页面上的显示内容（desktop-home-access），不含注册码、密钥与会话。
// pairing 只在远程登记等家里作答期间有，离开等待就清除；不得写入日志、诊断或文件。
export interface HomeView {
  // 安装包内置了家里根证书。
  available: boolean
  // 绑定的家里主机名；没有绑定时为 null。
  host: string | null
  route: string
  // 已选的路线偏好，对下一次连接生效，所以可能与当前路线不同。
  routePreference: RoutePreference
  // 最近一次没连上时每条路线的原因；没有失败时为 null。
  routeProblem: string | null
  // 已绑定并登记了设备证书，才能选路线。
  routeSelectable: boolean
  // 连接路线测速，只在内存里。
  speedTest: SpeedTestState
  fetchedAt: number | null
  stale: boolean
  step: { kind: 'idle' } | { kind: 'waiting'; fingerprint: string | null; pairing?: Pairing } | { kind: 'failed'; message: string }
  unbinding: boolean
  notice: string | null
}

// 设置窗口与主进程之间的 IPC 通道。
export const IPC_CHANNELS = {
  getState: 'main-window:get-state',
  retry: 'main-window:retry',
  state: 'main-window:state',
  openSettings: 'main-window:open-settings',
  completeSetup: 'setup:complete',
  getSettingsURL: 'settings:get-url',
  saveSettings: 'settings:save',
  getUiMode: 'settings:get-ui-mode',
  setUiMode: 'settings:set-ui-mode',
  diagGetEndpoint: 'diag:get-endpoint',
  diagSaveEndpoint: 'diag:save-endpoint',
  diagClearEndpoint: 'diag:clear-endpoint',
  homeGet: 'home:get',
  homeView: 'home:view',
  homeBind: 'home:bind',
  homeCancelBind: 'home:cancel-bind',
  homeUnbind: 'home:unbind',
  homeSetRoute: 'home:set-route',
  homeRetry: 'home:retry',
  homeSpeedTestStart: 'home:speed-test-start',
  homeSpeedTestCancel: 'home:speed-test-cancel'
} as const
