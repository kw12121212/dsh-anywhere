import { APP_SCHEME, APP_HOST } from './app-protocol'
import { isRoutePreference } from './home/routes'
import type { RoutePreference } from './home/routes'
import { isUiMode } from './ui-mode'
import type { UiMode } from './ui-mode'
import { IPC_CHANNELS } from './view-state'
import type { HomeView, LocalState, SaveResult } from './view-state'

export const PACKAGED_ORIGIN = `${APP_SCHEME}://${APP_HOST}`

// allowedLocalOrigins 返回可调用 IPC 的本地页面来源：打包后只接受 app://local，
// 未打包且设置了开发服务器地址时额外接受该来源（技术标准 electron-layout-security/ipc-sender-validation）。
export function allowedLocalOrigins(isPackaged: boolean, devServerURL: string | undefined): string[] {
  const origins = [PACKAGED_ORIGIN]
  if (!isPackaged && devServerURL) {
    const dev = originOf(devServerURL)
    if (dev !== null) {
      origins.push(dev)
    }
  }
  return origins
}

// originOf 按“协议//主机[:端口]”计算来源；WHATWG URL 对 app: 等非特殊协议的 origin 为 "null"，不能直接使用。
function originOf(raw: string): string | null {
  try {
    const url = new URL(raw)
    return url.host === '' ? null : `${url.protocol}//${url.host}`
  } catch {
    return null
  }
}

export interface SenderFrame {
  url: string
  parent: unknown
}

export interface IpcEvent {
  senderFrame: SenderFrame | null
}

// isTrustedSender 只接受来自允许来源的主 frame。
export function isTrustedSender(event: IpcEvent, allowed: readonly string[]): boolean {
  const frame = event.senderFrame
  if (frame === null || frame.parent !== null) {
    return false
  }
  const origin = originOf(frame.url)
  return origin !== null && allowed.includes(origin)
}

export interface IpcRegistrar {
  handle(channel: string, listener: (event: IpcEvent, ...args: unknown[]) => unknown): void
}

// 单个地址参数的长度上限：harness 地址远短于此，超长输入直接拒绝。
const MAX_URL_ARGUMENT_LENGTH = 8192

export interface LocalPageIpcDeps {
  allowedOrigins: readonly string[]
  // 经典模式本地壳状态与动作。
  getState(): LocalState
  retry(): Promise<void> | void
  openSettings(): void
  completeSetup(raw: string): SaveResult
  // getSettingsURL 返回当前已保存的干净地址；未配置或配置无效时为空字符串。
  getSettingsURL(): string
  // saveSettings 校验并保存地址；成功后设置窗口由其页面自行 window.close() 关闭。
  saveSettings(raw: string): SaveResult
  // getUiMode / setUiMode 读取并切换 Electron 界面模式（pixel / classic）。
  getUiMode(): UiMode
  setUiMode(mode: UiMode): SaveResult | Promise<SaveResult>
  // getDiagEndpoint 返回已配置的诊断上报端点；未配置或配置无效为空字符串（diagnostics-reporting）。
  getDiagEndpoint(): string
  // saveDiagEndpoint 校验（仅 https）并原子保存诊断端点，成功后触发一轮补报。
  saveDiagEndpoint(raw: string): SaveResult
  // clearDiagEndpoint 清除诊断端点与待发队列，回到未配置。
  clearDiagEndpoint(): void
  // 家里电脑（desktop-home-access）：显示内容、粘贴一行文字绑定、取消等待、解除绑定。
  getHome(): HomeView
  bindHome(raw: string): Promise<SaveResult>
  cancelBindHome(): void
  unbindHome(): Promise<void>
  // 路线偏好（manual-route-choice）：保存只对下一次连接生效；retryHome 立即按现在的偏好重连。
  setHomeRoute(preference: RoutePreference): SaveResult
  retryHome(): Promise<void>
  // 连接路线测速（route-speed-test）：不能开始时返回 false；进度与结果经 getHome 与 home:view 给出。
  startHomeSpeedTest(): boolean
  cancelHomeSpeedTest(): void
}

// registerLocalPageIpc 注册设置窗口的全部 IPC：每个处理函数先校验发送方是允许来源的主 frame，
// 参数按白名单校验——无参通道不接受任何参数，地址通道只接受一个非超长字符串；不符即拒绝。
export function registerLocalPageIpc(ipc: IpcRegistrar, deps: LocalPageIpcDeps): void {
  const guardNoArgs = (event: IpcEvent, args: unknown[]): void => {
    if (!isTrustedSender(event, deps.allowedOrigins) || args.length !== 0) {
      throw new Error('拒绝来自非本地页面或参数无效的请求')
    }
  }
  const guardUrlArg = (event: IpcEvent, args: unknown[]): string => {
    if (!isTrustedSender(event, deps.allowedOrigins) || args.length !== 1) {
      throw new Error('拒绝来自非本地页面或参数无效的请求')
    }
    const raw = args[0]
    if (typeof raw !== 'string' || raw.length > MAX_URL_ARGUMENT_LENGTH) {
      throw new Error('拒绝来自非本地页面或参数无效的请求')
    }
    return raw
  }
  const guardModeArg = (event: IpcEvent, args: unknown[]): UiMode => {
    if (!isTrustedSender(event, deps.allowedOrigins) || args.length !== 1) {
      throw new Error('拒绝来自非本地页面或参数无效的请求')
    }
    const raw = args[0]
    if (!isUiMode(raw)) {
      throw new Error('拒绝来自非本地页面或参数无效的请求')
    }
    return raw
  }

  ipc.handle(IPC_CHANNELS.getState, (event, ...args) => {
    guardNoArgs(event, args)
    return deps.getState()
  })
  ipc.handle(IPC_CHANNELS.retry, (event, ...args) => {
    guardNoArgs(event, args)
    return deps.retry()
  })
  ipc.handle(IPC_CHANNELS.openSettings, (event, ...args) => {
    guardNoArgs(event, args)
    deps.openSettings()
  })
  ipc.handle(IPC_CHANNELS.completeSetup, (event, ...args) => {
    const raw = guardUrlArg(event, args)
    return deps.completeSetup(raw)
  })
  ipc.handle(IPC_CHANNELS.getSettingsURL, (event, ...args) => {
    guardNoArgs(event, args)
    return deps.getSettingsURL()
  })
  ipc.handle(IPC_CHANNELS.saveSettings, (event, ...args) => {
    const raw = guardUrlArg(event, args)
    return deps.saveSettings(raw)
  })
  ipc.handle(IPC_CHANNELS.getUiMode, (event, ...args) => {
    guardNoArgs(event, args)
    return deps.getUiMode()
  })
  ipc.handle(IPC_CHANNELS.setUiMode, (event, ...args) => {
    const mode = guardModeArg(event, args)
    return deps.setUiMode(mode)
  })
  ipc.handle(IPC_CHANNELS.diagGetEndpoint, (event, ...args) => {
    guardNoArgs(event, args)
    return deps.getDiagEndpoint()
  })
  ipc.handle(IPC_CHANNELS.diagSaveEndpoint, (event, ...args) => {
    const raw = guardUrlArg(event, args)
    return deps.saveDiagEndpoint(raw)
  })
  ipc.handle(IPC_CHANNELS.diagClearEndpoint, (event, ...args) => {
    guardNoArgs(event, args)
    deps.clearDiagEndpoint()
  })
  ipc.handle(IPC_CHANNELS.homeGet, (event, ...args) => {
    guardNoArgs(event, args)
    return deps.getHome()
  })
  ipc.handle(IPC_CHANNELS.homeBind, (event, ...args) => {
    const raw = guardUrlArg(event, args)
    return deps.bindHome(raw)
  })
  ipc.handle(IPC_CHANNELS.homeCancelBind, (event, ...args) => {
    guardNoArgs(event, args)
    deps.cancelBindHome()
  })
  ipc.handle(IPC_CHANNELS.homeUnbind, (event, ...args) => {
    guardNoArgs(event, args)
    return deps.unbindHome()
  })
  ipc.handle(IPC_CHANNELS.homeSetRoute, (event, ...args) => {
    const [preference] = args
    if (!isTrustedSender(event, deps.allowedOrigins) || args.length !== 1 || !isRoutePreference(preference)) {
      throw new Error('拒绝来自非本地页面或参数无效的请求')
    }
    return deps.setHomeRoute(preference)
  })
  ipc.handle(IPC_CHANNELS.homeRetry, (event, ...args) => {
    guardNoArgs(event, args)
    return deps.retryHome()
  })
  ipc.handle(IPC_CHANNELS.homeSpeedTestStart, (event, ...args) => {
    guardNoArgs(event, args)
    return deps.startHomeSpeedTest()
  })
  ipc.handle(IPC_CHANNELS.homeSpeedTestCancel, (event, ...args) => {
    guardNoArgs(event, args)
    deps.cancelHomeSpeedTest()
  })
}
