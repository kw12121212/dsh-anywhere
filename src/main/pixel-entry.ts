import { APP_HOST, APP_SCHEME } from './app-protocol'

// 像素办公室开发期入口（electron-layout-security/pixel-dev-entry-gated）：只在未打包运行
// （npm run dev 与 Playwright e2e）且带启动参数 --dsh-pixel-office 时由主窗口加载；
// 打包产物不论是否带该参数都保持远程网页外壳。门控随 electron-office 切换变更删除。
// 开发期用法：npm run dev -- -- --dsh-pixel-office（第一个 -- 交给 npm，第二个 -- 由 electron-vite
// 经 ELECTRON_CLI_ARGS 透传给 Electron）；e2e 在 electron.launch 的 args 里直接传入。
export const PIXEL_ENTRY_ARG = '--dsh-pixel-office'
export const PIXEL_OFFLINE_SIM_ARG = '--dsh-test-offline-sim'
export const PIXEL_ENTRY_PAGE = 'pixel.html'

export function pixelEntryEnabled(isPackaged: boolean, argv: readonly string[]): boolean {
  return !isPackaged && argv.includes(PIXEL_ENTRY_ARG)
}

// 离线模拟测试通道门控：仅在未打包运行且显式携带 --dsh-test-offline-sim 时开启，
// 正式打包产物与常规运行均不注册该 IPC 通道、也不向像素页暴露 offlineSetSimulated。
export function pixelOfflineSimEnabled(isPackaged: boolean, argv: readonly string[]): boolean {
  return !isPackaged && argv.includes(PIXEL_OFFLINE_SIM_ARG)
}

// 开发服务器存在时加载其 pixel.html，否则加载 app:// 构建产物中的 pixel.html。
export function pixelEntryURL(isPackaged: boolean, devServerURL: string | undefined): string {
  if (!isPackaged && devServerURL) {
    return `${devServerURL.replace(/\/+$/, '')}/${PIXEL_ENTRY_PAGE}`
  }
  return `${APP_SCHEME}://${APP_HOST}/${PIXEL_ENTRY_PAGE}`
}
