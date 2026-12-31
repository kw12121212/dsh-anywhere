import { join, resolve as resolvePath } from 'node:path'
import os from 'node:os'
import { connect as tcpConnect } from 'node:net'
import { BrowserWindow, Menu, app, dialog, ipcMain, net, powerMonitor, protocol, safeStorage, screen, session, shell } from 'electron'
import type { ClientRequest } from 'electron'
import { ABOUT_TITLE, aboutMessage } from './app-info'
import { buildMenuTemplate } from './app-menu'
import { APP_HOST, APP_SCHEME, createAppProtocolHandler } from './app-protocol'
import { ClassicShell } from './classic-shell'
import { warmUpWebGlobals } from './web-globals'
import { APP_VERSION } from './version'
import { CONFIG_FILE_NAME, ensurePrivateDir, loadConfig, saveConfig, type ConfigLoad } from './config'
import { clearLegacyCookies, sessionJar } from './home/cookies'
import { systemVault } from './home/identity'
import { askHome, pageRefusal, reportOutcome, softenRefusal } from './home/refusal'
import { HOME_ROOTS } from './home/roots'
import { BOUND_READ_ONLY, HomeRuntime } from './home/runtime'
import { testHomeOverrides } from './home/test-overrides'
import {
  DIAGNOSTICS_CONFIG_FILE_NAME,
  DiagnosticsQueue,
  clearDiagEndpoint,
  loadDiagEndpoint,
  saveDiagEndpoint
} from './diagnostics-store'
import { DiagnosticsRuntime, type DiagSendOutcome } from './diagnostics-runtime'
import { URLValidationError, hasToken, redactURL } from './url-validation'
import { DsbotConnection } from './dsbot/connection'
import { exchangeToken, openFeed, post } from './dsbot/transport'
import type { RequestFactory, TransportRequest } from './dsbot/transport'
import {
  PIXEL_CHANNELS,
  PIXEL_OFFLINE_SIM_ARG,
  pixelOfflineSimEnabled,
  pixelUpdateHttpTestEnabled
} from './pixel-channels'
import {
  OfficeUpdateService,
  createDefaultInstallExecutor,
  registerOfficeUpdateIpc,
  type OfficeHttpRequest
} from './office-update-ipc'
import { fetchHarnessFile } from './pixel-file'
import { registerPixelIpc } from './pixel-ipc'
import { chatMessagesOf, openOfflineStore, type PixelOfflineStore } from './pixel-offline'
import {
  conversationTargets,
  createNetworkPowerObserver,
  createOriginChangeTracker,
  imageTargetsOf,
  PrefetchScheduler,
  readCachedTeam,
  sendQueuedItem
} from './pixel-sync'
import { createUnreadStore, hostKey, knownChatIds, noticePayload, teamPayload } from './pixel-readonly'
import { createAvatarStore } from './pixel-avatar'
import { createHarvestStore } from './pixel-harvest'
import type { AvatarSaved, HarvestMark } from './pixel-channels'
import { allowedLocalOrigins, registerLocalPageIpc } from './ipc'
import { readLegacyHarnessUrl } from './legacy-import'
import { SESSION_PARTITION } from './session'
import { SettingsWindowManager } from './settings-window'
import { SingleInstanceActivator } from './single-instance'
import { DEFAULT_UI_MODE, UI_MODE_FILE_NAME, loadUiMode, saveUiMode, type UiMode } from './ui-mode'
import { IPC_CHANNELS, type SaveResult } from './view-state'
import { type Screen, WINDOW_STATE_FILE_NAME, loadWindowState, resolve, saveWindowState } from './window-state'
import { createMainWindowOptions, createSettingsWindowOptions, rendererEntryURL, settingsEntryURL } from './window'

// 离线模拟测试通道门控：仅未打包且显式携带 --dsh-test-offline-sim 时开启。
const pixelOfflineSimMode = pixelOfflineSimEnabled(app.isPackaged, process.argv)
let pixelConnection: DsbotConnection | null = null
// 经典外壳控制器：仅在 classic 模式下创建并启动；pixel 模式下保持 null。
let classicShell: ClassicShell | null = null
export function getClassicShell(): ClassicShell | null {
  return classicShell
}
let currentUiMode: UiMode = DEFAULT_UI_MODE
let pixelCleanup: (() => void) | null = null
let legacyImportChecked = false
const swappingWindows = new WeakSet<BrowserWindow>()
let pixelMarkRead: ((chatId: string) => boolean) | null = null
// 页面取连接快照时的团队补推钩子（fix-initial-team-snapshot-race）：由 wirePixelWindow 赋值、cleanup 清空，IPC 装配处经 onGetSnapshot 调用。
let pixelTeamPush: (() => void) | null = null
// 玩家化身状态（pixel-office-player-avatar）：按 harness 主机键读写本机 userData/pixel-avatar.json，不触发任何 DS-Bot 请求。
let pixelAvatarGet: (() => AvatarSaved | null) | null = null
let pixelAvatarSave: ((state: AvatarSaved) => boolean) | null = null
// 已收获标记（pixel-town-harvest）：按 harness 主机键读写本机 userData/pixel-harvest.json，不触发任何 DS-Bot 请求、不写日志。
let pixelHarvestGet: (() => string[]) | null = null
let pixelHarvestMark: ((mark: HarvestMark) => boolean) | null = null
let pixelRequestFactory: RequestFactory | null = null
let pixelOfflineStore: PixelOfflineStore | null = null
let pixelOfflineSimulated = false
let pixelSetOfflineSimulated: ((offline: boolean) => boolean) | null = null
// 手动重试离线队列后的补发触发（electron-offline-first）：像素窗口装配时赋值为 flushOfflineQueue，窗口销毁后置空。
let nudgeOfflineFlush: (() => void) | null = null
// 全部会话预取调度器（electron-offline-first）：像素窗口装配时创建，供统一网络 / 电源观察者暂停、恢复与退出时停止。
let pixelPrefetch: PrefetchScheduler | null = null
let mainWindow: BrowserWindow | null = null
let diagRuntime: DiagnosticsRuntime | null = null
// 家里电脑（desktop-home-access）：没有绑定时不影响任何一条网络路径。
let home: HomeRuntime | null = null
const OFFICE_UPDATE_PARTITION = 'office-update-isolated'
const HOME_DIAGNOSTICS_PARTITION = 'home-diagnostics'

// currentConfig 是当前要连接的地址：绑定了家里电脑时用家里的，否则用保存的。
function currentConfig(configPath: string): ConfigLoad {
  const url = home?.dshURL ?? null
  return url === null ? loadConfig(configPath) : { status: 'ok', url }
}

// viaHome 让主进程请求能回答本机转发口的口令询问；没有绑定时询问不会出现。
function viaHome(request: ClientRequest): ClientRequest {
  request.on('login', (info, callback) => {
    const answer = home?.proxyLogin(info) ?? null
    if (answer === null) callback()
    else callback(answer.username, answer.password)
  })
  return request
}

// createHome 装配绑定所需的系统能力。三个会访问家里的会话分区都列在这里
// （electron-layout-security/home-traffic-through-local-door）。
function createHome(): HomeRuntime {
  const overrides = testHomeOverrides(app.isPackaged, process.argv)
  const main = session.fromPartition(SESSION_PARTITION)
  return new HomeRuntime({
    dir: join(app.getPath('userData'), 'home'),
    vault: overrides?.vault ?? systemVault(safeStorage, process.platform),
    roots: overrides?.roots ?? HOME_ROOTS,
    dial: (host, port) => {
      const local = overrides?.dial[`${host}:${port}`]
      if (overrides !== null) return tcpConnect({ host: '127.0.0.1', port: local ?? 1 })
      return tcpConnect({ host, port })
    },
    jar: (host) => sessionJar(main.cookies, host),
    clearLegacyCookies: (host) => clearLegacyCookies(main.cookies, host),
    partitions: [main, session.fromPartition(OFFICE_UPDATE_PARTITION), session.fromPartition(HOME_DIAGNOSTICS_PARTITION)],
    onView: pushHomeView,
    onSwitched: () => {
      officeUpdates?.sourceChanged()
      officeUpdates?.startAutoCheck()
      void diagRuntime?.flushFresh().catch(() => {})
      handleReload()
    }
  })
}

// pushHomeView 只发给挂着本地页面 preload 的窗口：经典模式主窗口与设置窗口。
function pushHomeView(): void {
  if (home === null) return
  const view = home.view()
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send(IPC_CHANNELS.homeView, view)
  }
}

let officeUpdates: OfficeUpdateService | null = null
const activator = new SingleInstanceActivator()
const settingsManager = new SettingsWindowManager()

// sendDiagBatch 用 Electron net 直连 POST 一批诊断报告（diagnostics-reporting：桌面端点
// 经系统网络直连）；目标地址由 runtime 拼好；15 秒超时或网络错误按 failed（保留队列重试），不读正文。
function sendDiagBatch(url: string, body: string): Promise<DiagSendOutcome> {
  return new Promise((resolve) => {
    const bound = home?.bound === true
    const request = bound
      ? viaHome(net.request({ url, method: 'POST', session: session.fromPartition(HOME_DIAGNOSTICS_PARTITION), useSessionCookies: false }))
      : net.request({ url, method: 'POST' })
    const timer = setTimeout(() => {
      request.abort()
      resolve('failed')
    }, 15_000)
    request.on('response', (response) => {
      clearTimeout(timer)
      const code = response.statusCode
      request.abort()
      resolve(reportOutcome(code, bound))
    })
    request.on('error', () => {
      clearTimeout(timer)
      resolve('failed')
    })
    request.setHeader('Content-Type', 'application/json; charset=utf-8')
    request.write(body)
    request.end()
  })
}

// Wayland 会话下窗口位置由合成器决定，传入空显示器列表使 resolve 只恢复尺寸与最大化。
function currentScreens(): Screen[] {
  if (process.env['XDG_SESSION_TYPE'] === 'wayland') {
    return []
  }
  const primaryId = screen.getPrimaryDisplay().id
  return screen.getAllDisplays().map((display) => ({
    bounds: display.bounds,
    workArea: display.workArea,
    isPrimary: display.id === primaryId
  }))
}

function showAbout(): void {
  const options = {
    type: 'info' as const,
    title: ABOUT_TITLE,
    message: aboutMessage(APP_VERSION),
    buttons: ['确定']
  }
  const parent = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined
  void (parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options))
}

// createSettingsWindow 新建设置窗口：与主窗口同为 app:// 本地页面，挂同一 preload；
// 本地页面不导航、不弹窗，标题固定为“设置”；应用正在退出（主窗口已销毁）时返回 null。
function createSettingsWindow(): BrowserWindow | null {
  if (mainWindow === null || mainWindow.isDestroyed()) {
    return null
  }
  const window = new BrowserWindow(createSettingsWindowOptions(join(__dirname, '../preload/index.js')))
  window.on('page-title-updated', (event) => event.preventDefault())
  const local = window.webContents
  local.on('will-navigate', (event) => event.preventDefault())
  local.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.once('ready-to-show', () => {
    window.show()
    window.focus()
  })
  local.loadURL(settingsEntryURL(app.isPackaged, process.env['ELECTRON_RENDERER_URL'])).catch(() => {
    console.error('failed to load settings page')
  })
  return window
}

function openSettings(): void {
  settingsManager.open(createSettingsWindow)
}

// 保存失败转换为返回给本地页面的固定可读文本：校验错误本身即固定文本，
// 文件系统错误不回显路径或输入（技术标准 security-secrets/no-input-echo-errors）。
function saveFailure(err: unknown): SaveResult {
  if (err instanceof URLValidationError) {
    return { ok: false, error: err.message }
  }
  console.error(`failed to save config: ${String(err instanceof Error ? err.message : err)}`)
  return { ok: false, error: '保存失败：无法写入配置文件。' }
}

function importLegacyConfigOnce(): void {
  if (legacyImportChecked) {
    return
  }
  legacyImportChecked = true
  const configPath = join(app.getPath('userData'), CONFIG_FILE_NAME)
  // 首启旧配置只读导入：仅当当前配置 missing 时从旧目录读取合法 harnessURL，绝不复制 cookie 或改写旧目录；
  // 已有配置 invalid 时照旧提示「已有配置无效」，绝不覆盖。
  if (loadConfig(configPath).status === 'missing') {
    const currentUserData = resolvePath(app.getPath('userData'))
    const appData = app.getPath('appData')
    const legacyDirs = [join(appData, 'DSH Anywhere'), join(appData, 'dsh-anywhere')].filter(
      (d) => resolvePath(d) !== currentUserData
    )
    const imported = readLegacyHarnessUrl(legacyDirs)
    if (imported !== null) {
      try {
        saveConfig(configPath, imported.harnessUrl)
      } catch {
        // 导入保存失败不影响后续正常进入未配置态
      }
    }
  }
}

function handleReload(): void {
  if (currentUiMode === 'classic') {
    void classicShell?.open()
    return
  }
  void pixelConnection?.start()
}

function refreshAppMenu(): void {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate(
      buildMenuTemplate({
        reload: handleReload,
        openSettings,
        showAbout,
        uiMode: currentUiMode,
        switchUiMode: (mode) => {
          switchUiMode(mode)
        }
      })
    )
  )
}

interface WindowPlacementOverride {
  x: number
  y: number
  width: number
  height: number
  maximised: boolean
  move: boolean
}

function createMainWindow(mode: UiMode, overridePlacement?: WindowPlacementOverride): void {
  importLegacyConfigOnce()
  const preload = mode === 'classic' ? '../preload/index.js' : '../preload/pixel.js'
  const extraArgs = mode === 'pixel' && pixelOfflineSimMode ? [PIXEL_OFFLINE_SIM_ARG] : undefined
  const window = new BrowserWindow(createMainWindowOptions(join(__dirname, preload), extraArgs))
  mainWindow = window
  // 窗口标题固定为应用名，不随本地页面标题变化。
  window.on('page-title-updated', (event) => event.preventDefault())

  // 窗口几何恢复（window-state 主规格）：隐藏创建后按解析结果应用尺寸、显示、位置、
  // 最大化，避免先按默认几何出现再跳动（顺序与 Go 版 Restore 一致）。
  const statePath = join(app.getPath('userData'), WINDOW_STATE_FILE_NAME)
  const placement = overridePlacement ?? resolve(loadWindowState(statePath), currentScreens())
  window.setSize(placement.width, placement.height)
  window.show()
  if (placement.move) {
    window.setPosition(placement.x, placement.y)
  }
  if (placement.maximised) {
    window.maximize()
  }

  activator.bind({
    isDestroyed: () => window.isDestroyed(),
    isMinimised: () => window.isMinimized(),
    restore: () => window.restore(),
    show: () => window.show(),
    focus: () => window.focus()
  })
  activator.start()

  // 关闭主窗口或退出应用时保存当前几何；窗口已销毁或几何非正时跳过，
  // 宁可保留旧状态（跳过语义与 Go 版 Manager.Save 一致）。
  window.on('close', () => {
    if (window.isDestroyed()) {
      return
    }
    const [width, height] = window.getSize()
    if (width <= 0 || height <= 0) {
      return
    }
    const [x, y] = window.getPosition()
    try {
      saveWindowState(statePath, { x, y, width, height, maximised: window.isMaximized() })
    } catch (error) {
      console.error(`failed to save window state: ${String(error)}`)
    }
  })

  const local = window.webContents
  // 本地页面不导航、不弹窗。
  local.on('will-navigate', (event) => event.preventDefault())
  local.setWindowOpenHandler(() => ({ action: 'deny' }))
  // 渲染进程崩溃报告（diagnostics-reporting）：进程仍存活，落盘后即时尝试发送。
  local.on('render-process-gone', (_event, details) => {
    diagRuntime?.reportRenderCrash({ type: 'main', reason: details.reason, exitCode: details.exitCode })
  })

  if (mode === 'classic') {
    wireClassicWindow(window)
  } else {
    wirePixelWindow(window)
  }
}

// wireClassicWindow 让主窗口显示经典外壳本地页与零 preload 远程 WebContentsView（复用 persist:dsh）。
function wireClassicWindow(window: BrowserWindow): void {
  const local = window.webContents
  const shellInstance = new ClassicShell({
    host: {
      contentSize: (): readonly [number, number] => {
        if (!window.isDestroyed()) {
          const [width, height] = window.getContentSize()
          return [width, height]
        }
        return [0, 0]
      },
      addChildView: (view) => {
        if (!window.isDestroyed()) {
          window.contentView.addChildView(view)
        }
      },
      removeChildView: (view) => {
        if (!window.isDestroyed()) {
          window.contentView.removeChildView(view)
        }
      },
      focusLocal: () => {
        if (!window.isDestroyed()) {
          window.webContents.focus()
        }
      },
      onResize: (fit) => {
        if (!window.isDestroyed()) {
          window.on('resize', fit)
        }
      },
      onClosed: (dispose) => {
        window.once('closed', dispose)
      }
    },
    loadConfig: () => currentConfig(join(app.getPath('userData'), CONFIG_FILE_NAME)),
    homeCheck: () => {
      const h = home
      return h?.bound === true ? () => h.checkIn() : null
    },
    fromPartition: (partition) => session.fromPartition(partition),
    openExternal: (url) => {
      shell.openExternal(url).catch(() => console.error(`failed to open external url ${redactURL(url)}`))
    },
    requestFactory: (target, sessionObj) =>
      net.request({ url: target, session: sessionObj, redirect: 'manual', useSessionCookies: false }) as never,
    onLocalState: (state) => {
      if (!local.isDestroyed()) {
        local.send(IPC_CHANNELS.state, state)
      }
    }
  })
  classicShell = shellInstance
  // 家里拒绝远程页面的请求：会话失效会转到网关的登录页，电脑被吊销时返回 403。
  let lastRefusal = 0
  session.fromPartition(SESSION_PARTITION).webRequest.onCompleted({ urls: ['https://*/*'] }, (details) => {
    if (home?.serves(details.url) !== true) return
    const refusal = pageRefusal(details)
    if (refusal === null || (refusal === 'request' && Date.now() - lastRefusal < 3000)) return
    lastRefusal = Date.now()
    void shellInstance.homeRefused(refusal === 'page')
  })
  window.on('closed', () => {
    shellInstance.dispose()
    if (classicShell === shellInstance) {
      classicShell = null
    }
    if (mainWindow === window) {
      mainWindow = null
    }
    if (!swappingWindows.has(window)) {
      app.quit()
    }
  })
  local.loadURL(rendererEntryURL(app.isPackaged, process.env['ELECTRON_RENDERER_URL'])).catch(() => {
    console.error('failed to load classic local page')
  })
  shellInstance.start()
  void shellInstance.open()
}

// switchUiMode 原子持久化目标模式，清理旧模式资源并用 WeakSet 防误退出，同几何重建主窗口并刷新菜单。
function switchUiMode(nextMode: UiMode): SaveResult {
  if (nextMode === currentUiMode) {
    return { ok: true }
  }
  const uiModePath = join(app.getPath('userData'), UI_MODE_FILE_NAME)
  try {
    saveUiMode(uiModePath, nextMode)
  } catch (err) {
    console.error(`failed to save ui mode: ${String(err instanceof Error ? err.message : err)}`)
    return { ok: false, error: '保存失败：无法写入界面模式配置。' }
  }

  const prevWindow = mainWindow
  let overridePlacement: WindowPlacementOverride | undefined
  if (prevWindow !== null && !prevWindow.isDestroyed()) {
    const [width, height] = prevWindow.getSize()
    const [x, y] = prevWindow.getPosition()
    if (width > 0 && height > 0) {
      overridePlacement = {
        x,
        y,
        width,
        height,
        maximised: prevWindow.isMaximized(),
        move: process.env['XDG_SESSION_TYPE'] !== 'wayland'
      }
    }
  }

  if (currentUiMode === 'pixel') {
    pixelCleanup?.()
  } else {
    classicShell?.dispose()
    classicShell = null
  }

  currentUiMode = nextMode
  if (prevWindow !== null && !prevWindow.isDestroyed()) {
    swappingWindows.add(prevWindow)
  }
  createMainWindow(nextMode, overridePlacement)
  if (prevWindow !== null && !prevWindow.isDestroyed()) {
    prevWindow.close()
  }
  refreshAppMenu()
  return { ok: true }
}

// wirePixelWindow 让主窗口显示像素办公室开发期页面：DS-Bot 请求全部由主进程经与远程视图共用的
// persist:dsh 会话分区发出（dsbot-requests-main-process-only），页面只收到连接快照。
function wirePixelWindow(window: BrowserWindow): void {
  const local = window.webContents
  const configPath = join(app.getPath('userData'), CONFIG_FILE_NAME)
  const remoteSession = session.fromPartition(SESSION_PARTITION)
  // 受控离线模拟（design：offline-simulation-and-sqlite）：开关开启时取消 persist:dsh 会话的新请求，
  // 让主进程 net.request 真实报网络错误且绝不碰远端；关闭后放行。
  remoteSession.webRequest.onBeforeRequest((_details, callback) => {
    callback({ cancel: pixelOfflineSimulated })
  })
  // 离线库建在 userData 下并按源隔离（pixel-offline 内以 origin 为键）；打开后权限 0600。
  const offlineDbPath = join(app.getPath('userData'), 'pixel-offline.sqlite')
  const offlineStore = openOfflineStore(offlineDbPath)
  pixelOfflineStore = offlineStore
  let flushingOffline = false
  const originOf = (base: string): string | null => {
    try {
      return new URL(base).origin
    } catch {
      return null
    }
  }
  // 换源跟踪（electron-offline-first）：读取配置与初始化当前地址时记录 origin；观察到不同 origin 时清除旧源的缓存、
  // 队列与附件暂存，保证旧源队列不再显示、不再补发。
  const originTracker = createOriginChangeTracker()
  const noteOriginChange = (base: string | null): void => {
    const previous = originTracker.note(base === null ? null : originOf(base))
    if (previous !== null) {
      try {
        offlineStore.clearOriginAll(previous)
      } catch {
        // 旧源清理失败不影响新源连接
      }
    }
  }
  const initialConfig = currentConfig(configPath)
  noteOriginChange(initialConfig.status === 'ok' ? initialConfig.url : null)
  // 离线读缓存：只缓存只读应答（state 的只读字段投影、chat、room-chat）与图片附件；
  // cookie 与任何写操作应答从不进入，缓存异常不影响主流程。聊天应答同时进入离线消息索引。
  const cacheRead = (origin: string, endpoint: string, cacheKey: string, payload: unknown, value: unknown, epoch: number): void => {
    try {
      if (endpoint === 'state') {
        offlineStore.putReadCache(origin, cacheKey, endpoint, JSON.stringify(teamPayload(value)), Date.now(), epoch)
      } else if (endpoint === 'agent-chat') {
        // DSH Agent 会话页进入只读缓存与预取（electron-offline-first），不建消息索引
        offlineStore.putReadCache(origin, cacheKey, endpoint, JSON.stringify(value), Date.now(), epoch)
      } else if (endpoint === 'chat' || endpoint === 'room-chat') {
        offlineStore.putReadCache(origin, cacheKey, endpoint, JSON.stringify(value), Date.now(), epoch)
        const p = payload as { roomId?: unknown; sessionId?: unknown; botId?: unknown } | null
        const chatId = [p?.roomId, p?.sessionId, p?.botId].find((id): id is string => typeof id === 'string' && id !== '')
        if (chatId !== undefined) offlineStore.indexMessages(origin, chatId, chatMessagesOf(value), epoch)
      } else if (endpoint === 'image') {
        const image = value as { mime?: unknown; data?: unknown } | null
        if (typeof image?.mime === 'string' && typeof image.data === 'string') {
          offlineStore.putMedia(origin, cacheKey, image.mime, Buffer.from(image.data, 'base64'), Date.now(), epoch)
        }
      }
    } catch {
      // 缓存写入异常不影响主流程
    }
  }
  // 离线（连接不在 online，或处于离线模拟）时的读缓存回退：只回退 chat / room-chat 与图片；
  // 握手类端点（hello / state / feed）绝不回退，以免把陈旧应答当成在线应答喂给连接状态机。
  const readCached = (origin: string, endpoint: string, cacheKey: string): { ok: true; value: unknown } | null => {
    if (endpoint !== 'chat' && endpoint !== 'room-chat' && endpoint !== 'agent-chat' && endpoint !== 'image') return null
    try {
      if (endpoint === 'image') {
        const media = offlineStore.getMedia(origin, cacheKey)
        return media === null ? null : { ok: true, value: { mime: media.mime, data: Buffer.from(media.data).toString('base64') } }
      }
      const body = offlineStore.getReadCache(origin, cacheKey)
      return body === null ? null : { ok: true, value: JSON.parse(body) }
    } catch {
      return null
    }
  }
  const create: RequestFactory = (options) =>
    viaHome(
      net.request({
        method: options.method,
        url: options.url,
        session: remoteSession,
        useSessionCookies: true,
        redirect: 'manual'
      })
    ) as unknown as TransportRequest
  pixelRequestFactory = create
  // 未读已读按 harness 主机隔离（state-persistence 的 pixel-unread-host-isolated）：
  // 读写只在主进程一处，页面经只读订阅拿到派生结果，经 markRead(chatId) 标记本地已读（参数经主进程校验）。
  const unread = createUnreadStore(app.getPath('userData'))
  const avatarStore = createAvatarStore(app.getPath('userData'))
  const harvestStore = createHarvestStore(app.getPath('userData'))
  pixelAvatarGet = () => {
    const key = hostKey(connection.baseUrl())
    return key === null ? null : avatarStore.read(key)
  }
  pixelAvatarSave = (state) => {
    const key = hostKey(connection.baseUrl())
    return key !== null && avatarStore.save(key, state)
  }
  pixelHarvestGet = () => {
    const key = hostKey(connection.baseUrl())
    return key === null ? [] : harvestStore.list(key, Date.now())
  }
  pixelHarvestMark = (mark) => {
    const key = hostKey(connection.baseUrl())
    return key !== null && harvestStore.mark(key, mark, Date.now())
  }
  const pushTeam = (state: unknown): void => {
    if (!local.isDestroyed()) {
      const key = hostKey(connection.baseUrl())
      const payload = teamPayload(state)
      // 已读集合作为只读派生输入随团队数据一并下发：键名固定，页面据此派生未读
      payload['readChats'] = key === null ? [] : [...unread.read(key)]
      local.send(PIXEL_CHANNELS.team, payload)
    }
    // 团队数据更新即安排全部会话预取（electron-offline-first）：调度器按目标键去重，新会话自动补预取
    pixelPrefetch?.schedule(conversationTargets(state))
  }
  // 冷启动缓存团队（electron-offline-first）：连接尚无在线 state 时先把当前源的缓存团队投影推给页面（只读投影，
  // 不把连接状态标为在线——状态仍由 DsbotConnection 决定），在线 state 到达后由 pushTeam 覆盖。
  const pushCachedTeam = (): void => {
    if (local.isDestroyed() || connection.team() !== null) return
    const base = connection.baseUrl()
    const origin = base === null ? null : originOf(base)
    if (origin === null) return
    const cached = readCachedTeam(offlineStore, origin)
    if (cached === null) return
    const key = hostKey(base)
    const payload = teamPayload(cached)
    payload['readChats'] = key === null ? [] : [...unread.read(key)]
    local.send(PIXEL_CHANNELS.team, payload)
  }
  const connection = new DsbotConnection({
    loadBase: () => {
      const config = currentConfig(configPath)
      const url = config.status === 'ok' ? config.url : null
      noteOriginChange(url)
      return url
    },
    isConfigInvalid: () => currentConfig(configPath).status === 'invalid',
    prepare: () => {
      const h = home
      if (h?.bound !== true || pixelOfflineSimulated) return null
      return h.checkIn().then((r) => (r.kind === 'unreachable' ? { kind: 'retry' as const } : r))
    },
    onError: (reason) => {
      const base = connection.baseUrl()
      if (base !== null) {
        diagRuntime?.recordLoadError(reason, redactURL(base))
      }
    },
    post: async (base, endpoint, payload, timeoutMs) => {
      const origin = originOf(base)
      const cacheKey = `${endpoint}:${JSON.stringify(payload ?? {})}`
      // 必须在请求前取：等待应答期间清过缓存或换过源，旧应答就不再写回缓存
      const cacheEpoch = origin === null ? null : offlineStore.cacheWriteToken(origin)
      const res = await askHome(() => post(create, base, endpoint, payload, timeoutMs), home?.bound === true ? () => connection.recheck() : null)
      if (res.ok) {
        if (origin !== null && cacheEpoch !== null) cacheRead(origin, endpoint, cacheKey, payload, res.value, cacheEpoch)
        return res
      }
      // 网络失败且当前离线：用同一请求的缓存应答顶上（没有缓存就原样返回失败）
      if (res.reason === 'network' && origin !== null && (pixelOfflineSimulated || connection.snapshot().status !== 'online')) {
        const cached = readCached(origin, endpoint, cacheKey)
        if (cached !== null) return cached
      }
      return res
    },
    openFeed: (base, lastEventId, callbacks, confirmed) =>
      openFeed(create, base, lastEventId, { ...callbacks, onResponse: (r) => callbacks.onResponse(softenRefusal(r, home?.bound === true, confirmed)) }),
    exchangeToken: (raw) => exchangeToken(create, raw),
    emit: (snapshot) => {
      if (!local.isDestroyed()) {
        local.send(PIXEL_CHANNELS.snapshot, snapshot)
      }
      // 快照进入在线（且不在离线模拟中）后：恢复预取并重新安排当前团队（断线期间调度器自暂停，任何进入在线的
      // 路径——重连、离线模拟解除——都要能唤醒它）、按 FIFO 补发离线队列；在线失败的条目从不自动重发
      if (snapshot.status === 'online') {
        pixelPrefetch?.resume()
        const team = connection.team()
        if (team !== null && team !== undefined) pixelPrefetch?.schedule(conversationTargets(team))
        flushOfflineQueue()
      }
    },
    // 只读数据订阅：payload 按 scene-read-fields 顶层键白名单构造，凭据与地址从不放入
    onTeam: pushTeam,
    onNotice: (notice) => {
      if (!local.isDestroyed()) {
        local.send(PIXEL_CHANNELS.notices, noticePayload(notice))
      }
    }
  })
  pixelConnection = connection
  // 全部会话预取（electron-offline-first）：主进程按 state 限流预取首页与页内图片（桌面联网即按配额预取，不新增移动网络开关）；
  // 不在线或离线模拟时按断线暂停，恢复在线后由观察者 resume 并重新 schedule 当前 state（新会话补预取）。
  const prefetch = new PrefetchScheduler({
    run: async (target) => {
      if (pixelOfflineSimulated || connection.snapshot().status !== 'online') return 'disconnected' as const
      const res = await connection.call(target.endpoint, target.payload)
      if (res.ok) return { outcome: 'ok' as const, value: res.value }
      return res.reason === 'network' ? ('disconnected' as const) : ('retry' as const)
    },
    onTargetDone: (target, value) => {
      if (target.endpoint === 'image') return
      prefetch.schedule(imageTargetsOf(target, value))
    }
  })
  pixelPrefetch = prefetch
  // 离线队列补发（electron-offline-first）：单一入口、单飞；触发点为快照进入在线、网络离线→在线、系统唤醒与手动重试。
  // 目标会话不变：入队时记的就是 send 的 sessionId（私聊为会话 id，群聊为群 id）。
  const flushOfflineQueue = (): void => {
    if (pixelOfflineSimulated || flushingOffline) return
    if (connection.snapshot().status !== 'online') return
    const base = connection.baseUrl()
    const origin = base === null ? null : originOf(base)
    if (origin === null) return
    flushingOffline = true
    void offlineStore
      .flushQueue(origin, (item, readAttachment) => sendQueuedItem((endpoint, payload) => connection.call(endpoint, payload), item, readAttachment))
      .catch(() => {})
      .finally(() => {
        flushingOffline = false
      })
  }
  nudgeOfflineFlush = () => {
    void flushOfflineQueue()
  }
  pixelSetOfflineSimulated = (offline) => {
    pixelOfflineSimulated = offline
    // 让真实连接状态机走一遍断开/重连：开启后握手与 state 请求被会话拦截取消（net.request 真实报
    // 网络错误），页面从连接快照得到离线；关闭后重新握手回到 online，并触发离线队列补发。
    void connection.start()
    return true
  }
  pixelMarkRead = (chatId) => {
    const state = connection.team()
    const key = hostKey(connection.baseUrl())
    if (state === null || key === null || !knownChatIds(state).has(chatId)) {
      return false
    }
    unread.markRead(key, chatId)
    pushTeam(state)
    return true
  }
  // 页面取连接快照时补推一次当前团队快照：团队订阅只推不拉，页面在被动 effect 里注册 onTeam，与 did-finish-load 的
  // 补推赛跑时会丢数据；effect 先调 getSnapshot() 再注册 onTeam（同一同步块），主进程处理该请求时监听必已注册。
  pixelTeamPush = () => {
    const team = connection.team()
    if (team !== null) {
      pushTeam(team)
    } else {
      pushCachedTeam()
    }
  }
  let cleaned = false
  const cleanup = (): void => {
    if (cleaned) {
      return
    }
    cleaned = true
    pixelOfflineSimulated = false
    connection.dispose()
    offlineStore.close()
    if (pixelConnection === connection) {
      pixelConnection = null
      pixelMarkRead = null
      pixelTeamPush = null
      pixelAvatarGet = null
      pixelAvatarSave = null
      pixelHarvestGet = null
      pixelHarvestMark = null
      pixelOfflineStore = null
      pixelSetOfflineSimulated = null
      nudgeOfflineFlush = null
      pixelPrefetch?.stop()
      pixelPrefetch = null
    }
    if (pixelCleanup === cleanup) {
      pixelCleanup = null
    }
  }
  pixelCleanup = cleanup
  window.on('closed', () => {
    cleanup()
    if (mainWindow === window) {
      mainWindow = null
    }
    if (!swappingWindows.has(window)) {
      app.quit()
    }
  })
  const pixelURL =
    !app.isPackaged && process.env['ELECTRON_RENDERER_URL']
      ? `${process.env['ELECTRON_RENDERER_URL'].replace(/\/+$/, '')}/pixel.html`
      : `${APP_SCHEME}://${APP_HOST}/pixel.html`
  local.loadURL(pixelURL).catch(() => {
    console.error('failed to load pixel page')
  })
  // 页面就绪时补推当前快照（test-stability-fixes t1）：团队与连接状态是只推不拉的订阅，预加载的订阅在页面注册监听之前
  // 收到的推送会被丢弃；harness 很快时初始 state 会在页面加载完成前就推完，总览一直空到下一次推送。
  // did-finish-load 时页面顶层脚本已执行（监听已注册），此时补推一次即可对齐；只发快照，不触发离线队列补发。
  local.on('did-finish-load', () => {
    const team = connection.team()
    if (team !== null) {
      pushTeam(team)
    } else {
      pushCachedTeam()
    }
    if (!local.isDestroyed()) {
      local.send(PIXEL_CHANNELS.snapshot, connection.snapshot())
    }
  })
  void connection.start()
}

// 先预热 Web 全局，避免第一个 app:// 请求触发 undici 懒加载竞态（见 web-globals.ts）。
warmUpWebGlobals()

// requestSingleInstanceLock 必须在 app ready 之前调用；未获锁的进程随即以成功状态退出，
// 只有获锁的实例继续初始化（single-instance 主规格）。
if (app.requestSingleInstanceLock()) {
  app.on('second-instance', () => activator.request())

  protocol.registerSchemesAsPrivileged([
    { scheme: APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } }
  ])

  // 远程页面经本机转发口时的口令询问；其他询问保持 Electron 的默认处理
  app.on('login', (event, _contents, _details, info, callback) => {
    const answer = home?.proxyLogin(info) ?? null
    if (answer !== null) {
      event.preventDefault()
      callback(answer.username, answer.password)
    }
  })

  void app.whenReady().then(async () => {
    ensurePrivateDir(app.getPath('userData'))
    protocol.handle(APP_SCHEME, createAppProtocolHandler(join(__dirname, '../renderer'), (url) => net.fetch(url)))
    const configPath = join(app.getPath('userData'), CONFIG_FILE_NAME)

    // 绑定了家里电脑时，在任何请求发出之前装好本机转发口
    home = createHome()
    await home.start().catch(() => console.error('failed to load the home binding'))

    // 诊断上报装配（diagnostics-reporting）：未配置端点时 runtime 内部全部零行为。
    const diagConfigPath = join(app.getPath('userData'), DIAGNOSTICS_CONFIG_FILE_NAME)
    const diagQueue = new DiagnosticsQueue(join(app.getPath('userData'), 'diagnostics-queue'))
    diagRuntime = new DiagnosticsRuntime({
      queue: diagQueue,
      loadEndpoint: () => {
        const reports = home?.diagnosticsURL ?? null
        if (reports !== null) return reports
        const load = loadDiagEndpoint(diagConfigPath)
        return load.status === 'ok' ? load.endpoint : null
      },
      reportsURL: () => home?.diagnosticsURL ?? null,
      send: sendDiagBatch,
      appVersion: APP_VERSION,
      device: `${process.platform}/${process.arch}`,
      osVersion: os.release()
    })
    // 主进程未捕获异常：同步落盘崩溃报告后交还默认行为（错误对话框与进程终止）；
    // 下次启动的 flush 补报。
    process.on('uncaughtException', (err) => {
      diagRuntime?.reportCrashSync('main', err)
      process.removeAllListeners('uncaughtException')
      throw err
    })
    void diagRuntime.flush().catch(() => {})

    registerLocalPageIpc(ipcMain, {
      allowedOrigins: allowedLocalOrigins(app.isPackaged, process.env['ELECTRON_RENDERER_URL']),
      getState: () => classicShell?.localState ?? { view: 'connecting' },
      retry: () => {
        home?.askAgain()
        if (currentUiMode === 'classic') {
          return classicShell?.open()
        }
        void pixelConnection?.start()
      },
      openSettings,
      completeSetup: (raw) => {
        if (home?.bound === true) return { ok: false, error: BOUND_READ_ONLY }
        try {
          saveConfig(configPath, raw)
        } catch (err) {
          return saveFailure(err)
        }
        if (currentUiMode === 'classic') {
          classicShell?.openRemote(raw)
        } else {
          void pixelConnection?.adoptURL(raw, hasToken(raw))
        }
        return { ok: true }
      },
      getSettingsURL: () => {
        // 与 Go 版 CurrentURL 一致：未配置或配置无效时为空字符串。
        const config = loadConfig(configPath)
        return config.status === 'ok' ? config.url : ''
      },
      saveSettings: (raw) => {
        if (home?.bound === true) return { ok: false, error: BOUND_READ_ONLY }
        const previous = loadConfig(configPath)
        let clean: string
        try {
          clean = saveConfig(configPath, raw)
        } catch (err) {
          return saveFailure(err)
        }
        if (currentUiMode === 'classic') {
          if (
            classicShell?.shouldReloadAfterSettingsSave({
              previous,
              clean,
              trimmedInput: raw.trim(),
              mainShowsHarness: classicShell.showsHarness
            })
          ) {
            classicShell.openRemote(raw)
          }
        } else {
          // 保存后由主进程换取会话（带 token 时）并重新连接，无需重启即恢复在线。
          void pixelConnection?.adoptURL(raw, hasToken(raw))
        }
        return { ok: true }
      },
      getUiMode: () => currentUiMode,
      setUiMode: (mode) => switchUiMode(mode),
      getDiagEndpoint: () => {
        const load = loadDiagEndpoint(diagConfigPath)
        return load.status === 'ok' ? load.endpoint : ''
      },
      saveDiagEndpoint: (raw) => {
        if (home?.bound === true) return { ok: false, error: BOUND_READ_ONLY }
        try {
          saveDiagEndpoint(diagConfigPath, raw)
        } catch {
          return { ok: false, error: '诊断端点仅支持 https 地址。' }
        }
        void diagRuntime?.flush().catch(() => {})
        return { ok: true }
      },
      clearDiagEndpoint: () => {
        if (home?.bound === true) return
        clearDiagEndpoint(diagConfigPath)
        diagQueue.clear()
      },
      getHome: () => home!.view(),
      bindHome: (raw) => home!.bind(raw),
      cancelBindHome: () => home!.cancelBind(),
      unbindHome: () => home!.unbind(),
      setHomeRoute: (preference) => home!.setRoutePreference(preference),
      retryHome: () => home!.retryNow(),
      startHomeSpeedTest: () => home!.startSpeedTest(),
      cancelHomeSpeedTest: () => home!.cancelSpeedTest()
    })
    // 当前连接的 origin（离线库 / 队列 / 附件目录都按源隔离）；未配置或地址非法时为 null，各离线通道据此返回默认值。
    const currentOrigin = (): string | null => {
      const base = pixelConnection?.baseUrl()
      if (!base) return null
      try {
        return new URL(base).origin
      } catch {
        return null
      }
    }
    registerPixelIpc(ipcMain, {
        allowedOrigins: allowedLocalOrigins(app.isPackaged, process.env['ELECTRON_RENDERER_URL']),
        call: (endpoint, payload) => pixelConnection?.call(endpoint, payload) ?? Promise.resolve({ ok: false, reason: 'network' }),
        getSnapshot: () => pixelConnection?.snapshot() ?? DsbotConnection.initialSnapshot(),
        retry: () => {
          home?.askAgain()
          void pixelConnection?.start()
        },
        openSettings,
        markRead: (chatId) => pixelMarkRead?.(chatId) ?? false,
        onGetSnapshot: () => pixelTeamPush?.(),
        getAvatarState: () => pixelAvatarGet?.() ?? null,
        saveAvatarState: (state) => pixelAvatarSave?.(state) ?? false,
        getHarvested: () => pixelHarvestGet?.() ?? [],
        markHarvested: (mark) => pixelHarvestMark?.(mark) ?? false,
        getHomeRoute: () => {
          const { route, routePreference: preference, routeProblem, routeSelectable } = home!.view()
          return { route, preference, routeProblem, routeSelectable }
        },
        setHomeRoute: (preference) => home!.setRoutePreference(preference).ok,
        retryHome: () => home!.retryNow(),
        homeSpeedTest: (action) => {
          if (action === 'start') home!.startSpeedTest()
          else if (action === 'cancel') home!.cancelSpeedTest()
          return home!.speedTest()
        },
        fetchFile: async (filePath) => {
          const baseUrl = pixelConnection?.baseUrl()
          const connection = pixelConnection
          const create = pixelRequestFactory
          if (!baseUrl || !connection || !create) {
            return { ok: false, code: 'network' }
          }
          const res = await askHome(() => fetchHarnessFile({ create, baseUrl, filePath }), home?.bound === true ? () => connection.recheck() : null)
          return res.ok ? { ok: true, mime: res.mime, base64: res.base64 } : res
        },
        offlineEnqueue: (item) => {
          const origin = currentOrigin()
          const store = pixelOfflineStore
          if (!origin || !store) return { ok: false, reason: 'error' }
          try {
            // 附件字节按 base64 解码后交主进程写入私有队列目录；参数形状已在 IPC 层校验
            const attachments = (item.attachments ?? []).map((att) => ({
              kind: att.kind,
              name: att.name,
              ...(att.mediaType === undefined ? {} : { mediaType: att.mediaType }),
              data: new Uint8Array(Buffer.from(att.data, 'base64'))
            }))
            const res = store.enqueueSend(
              origin,
              { localId: item.localId, targetId: item.targetId, mode: item.mode, requestId: item.requestId, text: item.text, createdAt: Date.now() },
              attachments
            )
            return res.ok ? res : { ok: false, reason: res.reason }
          } catch {
            return { ok: false, reason: 'error' }
          }
        },
        offlineListQueue: () => {
          const base = pixelConnection?.baseUrl()
          if (!base || !pixelOfflineStore) return []
          return [...pixelOfflineStore.listQueue(new URL(base).origin)]
        },
        offlineSearch: (query) => {
          const base = pixelConnection?.baseUrl()
          if (!base || !pixelOfflineStore) return []
          return [...pixelOfflineStore.searchMessages(new URL(base).origin, query)]
        },
        offlineClearCache: () => {
          const base = pixelConnection?.baseUrl()
          if (!base || !pixelOfflineStore) return false
          pixelOfflineStore.clearCache(new URL(base).origin)
          return true
        },
        // 离线优先本地通道（electron-offline-first）：只读写主进程本地离线库 / 队列 / 附件目录，不触发任何远端请求。
        offlineReadCache: (endpoint, payload) => {
          const origin = currentOrigin()
          const store = pixelOfflineStore
          if (!origin || !store) return { hit: false }
          try {
            const cacheKey = `${endpoint}:${JSON.stringify(payload)}`
            if (endpoint === 'image') {
              const media = store.getMedia(origin, cacheKey)
              return media === null ? { hit: false } : { hit: true, value: { mime: media.mime, data: Buffer.from(media.data).toString('base64') } }
            }
            const body = store.getReadCache(origin, cacheKey)
            return body === null ? { hit: false } : { hit: true, value: JSON.parse(body) }
          } catch {
            return { hit: false }
          }
        },
        offlineQueueUsage: () => {
          const origin = currentOrigin()
          const store = pixelOfflineStore
          return origin !== null && store !== null
            ? store.queueUsage(origin)
            : { count: 0, maxCount: 200, attachmentBytes: 0, maxAttachmentBytes: 512 * 1024 * 1024 }
        },
        offlineRemoveQueueItem: (localId) => {
          const origin = currentOrigin()
          const store = pixelOfflineStore
          return origin !== null && store !== null && store.removeQueueItem(origin, localId)
        },
        offlineRetryQueueItem: (localId) => {
          const origin = currentOrigin()
          const store = pixelOfflineStore
          if (!origin || !store) return false
          const retried = store.retryQueueItem(origin, localId)
          if (retried) nudgeOfflineFlush?.()
          return retried
        },
        offlineClearAttachmentQueue: () => {
          const origin = currentOrigin()
          const store = pixelOfflineStore
          if (!origin || !store) return false
          store.clearAttachmentQueue(origin)
          return true
        },
        ...(pixelOfflineSimMode
          ? { offlineSetSimulated: (offline: boolean) => pixelSetOfflineSimulated?.(offline) ?? false }
          : {}),
        // 收到 bot/stale：该项已变化，静默补一次 state（页面只提示，不自动重试）
        onStale: () => pixelConnection?.refresh(),
        // 管理写端点或 models {} 成功后由主进程静默补一次带 since/models 的 state，渲染层不自发 state
        onWriteSuccess: (endpoint, value) => {
          if (endpoint === 'models' && typeof value === 'object' && value !== null) {
            const key = (value as { modelsKey?: unknown }).modelsKey
            pixelConnection?.refreshModels(typeof key === 'string' ? key : null)
            return
          }
          pixelConnection?.refresh()
        }
      })
    const officeUpdateSession = session.fromPartition(OFFICE_UPDATE_PARTITION)
    const officeUpdateService = new OfficeUpdateService({
      appName: app.getName(),
      version: APP_VERSION,
      platform: process.platform === 'win32' || process.platform === 'darwin' ? process.platform : 'linux',
      userDataDir: app.getPath('userData'),
      tempDir: join(app.getPath('temp'), `dsh-office-updates-${process.pid}`),
      allowHttpLoopback: pixelUpdateHttpTestEnabled(app.isPackaged, process.argv),
      getDiagEndpoint: () => {
        const reports = home?.diagnosticsURL ?? null
        if (reports !== null) return reports
        const load = loadDiagEndpoint(diagConfigPath)
        return load.status === 'ok' ? load.endpoint : ''
      },
      homeSource: () => home?.updatesURL ?? null,
      requestFactory: ({ method, url }) =>
        viaHome(
          net.request({
            method,
            url,
            session: officeUpdateSession,
            useSessionCookies: false,
            redirect: 'manual'
          })
        ) as unknown as OfficeHttpRequest,
      installExecutor: createDefaultInstallExecutor({
        showItemInFolder: (filePath) => shell.showItemInFolder(filePath),
        relaunch: () => app.relaunch(),
        exit: (code) => app.exit(code)
      }),
      emitProgress: (event) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send(PIXEL_CHANNELS.officeUpdateProgress, event)
        }
      }
    })
    officeUpdates = officeUpdateService
    registerOfficeUpdateIpc(ipcMain, {
      allowedOrigins: allowedLocalOrigins(app.isPackaged, process.env['ELECTRON_RENDERER_URL']),
      service: officeUpdateService
    })
    // 统一网络 / 电源观察者（electron-offline-first）：用一个定时器轮询 net.isOnline，分发给自动更新、像素连接与经典外壳，
    // 不再另设 officeUpdateOnlinePoll（office-update-auto-retry-resume 的口径不变：离线→在线时续传 / 重试等待中的下载，
    // 回到前台与系统唤醒同样触发，自动检查 5 分钟内不重复，安装仍需用户在设置页二次确认）。
    // 像素侧：离线→在线与系统唤醒立即重连、刷新 state、触发预取与队列补发；suspend 暂停预取；窗口最小化 / 失焦不暂停。
    // 经典外壳（classic-shell-network-recovery）：本地错误页 / 连接中提示在役时自动走手动重试同一路径，其余视图不动。
    const resumePixelSync = (): void => {
      home?.networkChanged()
      void pixelConnection?.start()
      pixelPrefetch?.resume()
      const team = pixelConnection?.team()
      if (team !== null && team !== undefined) pixelPrefetch?.schedule(conversationTargets(team))
      nudgeOfflineFlush?.()
      classicShell?.recoverIfLocalFailure()
    }
    const networkPower = createNetworkPowerObserver({
      isOnline: () => net.isOnline(),
      onPoll: (online) => officeUpdateService.setNetworkOnline(online),
      onOfflineToOnline: resumePixelSync,
      onSuspend: () => pixelPrefetch?.pause(),
      onResume: () => {
        officeUpdateService.onForeground()
        resumePixelSync()
      }
    })
    officeUpdateService.setNetworkOnline(net.isOnline())
    networkPower.start()
    app.on('browser-window-focus', () => officeUpdateService.onForeground())
    powerMonitor.on('suspend', () => networkPower.notifySuspend())
    powerMonitor.on('resume', () => networkPower.notifyResume())
    app.on('will-quit', () => {
      networkPower.stop()
      pixelPrefetch?.stop()
      officeUpdateService.cleanupTempDir()
      home?.close()
    })
    currentUiMode = loadUiMode(join(app.getPath('userData'), UI_MODE_FILE_NAME))
    refreshAppMenu()
    createMainWindow(currentUiMode)
    // 主窗口创建后自动检查一次（已配置更新源且在线；发现新版本自动下载，不自动安装）
    officeUpdateService.startAutoCheck()
    app.on('activate', () => {
      if (mainWindow === null || mainWindow.isDestroyed()) {
        createMainWindow(currentUiMode)
        refreshAppMenu()
      }
    })
  })
} else {
  app.quit()
}
