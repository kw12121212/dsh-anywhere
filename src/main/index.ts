import { join } from 'node:path'
import os from 'node:os'
import { BrowserWindow, Menu, WebContentsView, app, dialog, ipcMain, net, protocol, screen, session, shell } from 'electron'
import { ABOUT_TITLE, aboutMessage } from './app-info'
import { buildMenuTemplate } from './app-menu'
import { APP_SCHEME, createAppProtocolHandler } from './app-protocol'
import { warmUpWebGlobals } from './web-globals'
import { APP_VERSION } from './version'
import { CONFIG_FILE_NAME, ensurePrivateDir, loadConfig, saveConfig } from './config'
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
import { PIXEL_CHANNELS } from './pixel-channels'
import { PIXEL_OFFLINE_SIM_ARG, pixelEntryEnabled, pixelEntryURL, pixelOfflineSimEnabled } from './pixel-entry'
import { fetchHarnessFile } from './pixel-file'
import { registerPixelIpc } from './pixel-ipc'
import { chatMessagesOf, openOfflineStore, type PixelOfflineStore, type QueuedSendItem } from './pixel-offline'
import { createUnreadStore, hostKey, knownChatIds, noticePayload, teamPayload } from './pixel-readonly'
import { allowedLocalOrigins, registerLocalPageIpc } from './ipc'
import { Navigator } from './navigator'
import { isRemotePermissionAllowed } from './permissions'
import { probe } from './probe'
import { attachRemoteView } from './remote-view'
import { SESSION_PARTITION } from './session'
import { shouldOpenRemoteAfterSettingsSave } from './settings-policy'
import { SettingsWindowManager } from './settings-window'
import { SingleInstanceActivator } from './single-instance'
import { IPC_CHANNELS } from './view-state'
import type { SaveResult } from './view-state'
import { type Screen, WINDOW_STATE_FILE_NAME, loadWindowState, resolve, saveWindowState } from './window-state'
import {
  createMainWindowOptions,
  createRemoteViewOptions,
  createSettingsWindowOptions,
  rendererEntryURL,
  settingsEntryURL
} from './window'

let navigator: Navigator | null = null
// 像素办公室开发期入口（pixel-dev-entry-gated）：只在未打包且带 --dsh-pixel-office 时开启。
const pixelMode = pixelEntryEnabled(app.isPackaged, process.argv)
// 离线模拟测试通道门控：仅未打包且显式携带 --dsh-test-offline-sim 时开启。
const pixelOfflineSimMode = pixelOfflineSimEnabled(app.isPackaged, process.argv)
let pixelConnection: DsbotConnection | null = null
let pixelMarkRead: ((chatId: string) => boolean) | null = null
let pixelRequestFactory: RequestFactory | null = null
let pixelOfflineStore: PixelOfflineStore | null = null
let pixelOfflineSimulated = false
let pixelSetOfflineSimulated: ((offline: boolean) => boolean) | null = null
let mainWindow: BrowserWindow | null = null
let diagRuntime: DiagnosticsRuntime | null = null
const activator = new SingleInstanceActivator()
const settingsManager = new SettingsWindowManager()

// sendDiagBatch 用 Electron net 直连 POST 一批诊断报告（diagnostics-reporting：桌面端点
// 经系统网络直连）；目标地址由 runtime 拼好；15 秒超时或网络错误按 failed（保留队列重试），不读正文。
function sendDiagBatch(url: string, body: string): Promise<DiagSendOutcome> {
  return new Promise((resolve) => {
    const request = net.request({ url, method: 'POST' })
    const timer = setTimeout(() => {
      request.abort()
      resolve('failed')
    }, 15_000)
    request.on('response', (response) => {
      clearTimeout(timer)
      const code = response.statusCode
      request.abort()
      resolve(code >= 200 && code < 300 ? 'delivered' : code >= 400 && code < 500 ? 'rejected' : 'failed')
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

function createMainWindow(): void {
  const preload = pixelMode ? '../preload/pixel.js' : '../preload/index.js'
  const extraArgs = pixelMode && pixelOfflineSimMode ? [PIXEL_OFFLINE_SIM_ARG] : undefined
  const window = new BrowserWindow(createMainWindowOptions(join(__dirname, preload), extraArgs))
  mainWindow = window
  // 窗口标题固定为应用名，不随本地页面标题变化。
  window.on('page-title-updated', (event) => event.preventDefault())

  // 窗口几何恢复（window-state 主规格）：隐藏创建后按解析结果应用尺寸、显示、位置、
  // 最大化，避免先按默认几何出现再跳动（顺序与 Go 版 Restore 一致）。
  const statePath = join(app.getPath('userData'), WINDOW_STATE_FILE_NAME)
  const placement = resolve(loadWindowState(statePath), currentScreens())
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
    diagRuntime?.reportRenderCrash({ type: 'local', reason: details.reason, exitCode: details.exitCode })
  })

  if (pixelMode) {
    wirePixelWindow(window)
    return
  }

  const remote = new WebContentsView(createRemoteViewOptions())
  let remoteShown = false
  const fitRemote = (): void => {
    const [width = 0, height = 0] = window.getContentSize()
    remote.setBounds({ x: 0, y: 0, width, height })
  }
  window.on('resize', fitRemote)

  const configPath = join(app.getPath('userData'), CONFIG_FILE_NAME)
  const remoteSession = session.fromPartition(SESSION_PARTITION)
  remoteSession.setPermissionRequestHandler((_contents, permission, callback) => callback(isRemotePermissionAllowed(permission)))
  remoteSession.setPermissionCheckHandler((_contents, permission) => isRemotePermissionAllowed(permission))
  const nav = new Navigator({
    loadConfig: () => loadConfig(configPath),
    probe: (url) => probe(url, (target) => net.request({ url: target, session: remoteSession, redirect: 'manual', useSessionCookies: false })),
    showLocal: (state) => {
      if (state.view === 'error') {
        // 错误态报告（diagnostics-reporting）：未配置端点时 runtime 内部零行为。
        diagRuntime?.recordLoadError(state.reason, redactURL(state.url))
      }
      if (remoteShown) {
        window.contentView.removeChildView(remote)
        remoteShown = false
      }
      local.send(IPC_CHANNELS.state, state)
      local.focus()
    },
    showRemote: (url) => {
      if (!remoteShown) {
        window.contentView.addChildView(remote)
        remoteShown = true
        fitRemote()
      }
      remote.webContents.loadURL(url).catch(() => {
        // 失败由 did-fail-load 处理。
      })
      remote.webContents.focus()
    }
  })
  navigator = nav

  attachRemoteView(remote.webContents, {
    harnessURL: () => nav.harnessURL,
    openExternal: (url) => {
      shell.openExternal(url).catch(() => console.error(`failed to open external url ${redactURL(url)}`))
    },
    generation: () => nav.generationId,
    sessionExpired: (observed) => nav.sessionExpired(observed),
    loadFailed: (reason) => nav.loadFailed(reason)
  })
  remote.webContents.on('render-process-gone', (_event, details) => {
    diagRuntime?.reportRenderCrash({ type: 'remote', reason: details.reason, exitCode: details.exitCode })
  })

  window.on('closed', () => {
    nav.dispose()
    remote.webContents.close()
    if (navigator === nav) {
      navigator = null
    }
    if (mainWindow === window) {
      mainWindow = null
    }
    // 关闭主窗口即退出应用（Go 版 main.go 语义）：设置窗口等辅助窗口不能让进程继续存活。
    app.quit()
  })

  local.loadURL(rendererEntryURL(app.isPackaged, process.env['ELECTRON_RENDERER_URL'])).catch(() => {
    console.error('failed to load local page')
  })
  void nav.open()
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
  // 离线读缓存：只缓存只读应答（state 的只读字段投影、chat、room-chat）与图片附件；
  // cookie 与任何写操作应答从不进入，缓存异常不影响主流程。聊天应答同时进入离线消息索引。
  const cacheRead = (origin: string, endpoint: string, cacheKey: string, payload: unknown, value: unknown): void => {
    try {
      if (endpoint === 'state') {
        offlineStore.putReadCache(origin, cacheKey, endpoint, JSON.stringify(teamPayload(value)))
      } else if (endpoint === 'chat' || endpoint === 'room-chat') {
        offlineStore.putReadCache(origin, cacheKey, endpoint, JSON.stringify(value))
        const p = payload as { roomId?: unknown; sessionId?: unknown; botId?: unknown } | null
        const chatId = [p?.roomId, p?.sessionId, p?.botId].find((id): id is string => typeof id === 'string' && id !== '')
        if (chatId !== undefined) offlineStore.indexMessages(origin, chatId, chatMessagesOf(value))
      } else if (endpoint === 'image') {
        const image = value as { mime?: unknown; data?: unknown } | null
        if (typeof image?.mime === 'string' && typeof image.data === 'string') {
          offlineStore.putMedia(origin, cacheKey, image.mime, Buffer.from(image.data, 'base64'))
        }
      }
    } catch {
      // 缓存写入异常不影响主流程
    }
  }
  // 离线（连接不在 online，或处于离线模拟）时的读缓存回退：只回退 chat / room-chat 与图片；
  // 握手类端点（hello / state / feed）绝不回退，以免把陈旧应答当成在线应答喂给连接状态机。
  const readCached = (origin: string, endpoint: string, cacheKey: string): { ok: true; value: unknown } | null => {
    if (endpoint !== 'chat' && endpoint !== 'room-chat' && endpoint !== 'image') return null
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
    net.request({
      method: options.method,
      url: options.url,
      session: remoteSession,
      useSessionCookies: true,
      redirect: 'manual'
    }) as unknown as TransportRequest
  pixelRequestFactory = create
  // 未读已读按 harness 主机隔离（state-persistence 的 pixel-unread-host-isolated）：
  // 读写只在主进程一处，页面经只读订阅拿到派生结果，经 markRead(chatId) 标记本地已读（参数经主进程校验）。
  const unread = createUnreadStore(app.getPath('userData'))
  const pushTeam = (state: unknown): void => {
    if (!local.isDestroyed()) {
      const key = hostKey(connection.baseUrl())
      const payload = teamPayload(state)
      // 已读集合作为只读派生输入随团队数据一并下发：键名固定，页面据此派生未读
      payload['readChats'] = key === null ? [] : [...unread.read(key)]
      local.send(PIXEL_CHANNELS.team, payload)
    }
  }
  const connection = new DsbotConnection({
    loadBase: () => {
      const config = loadConfig(configPath)
      return config.status === 'ok' ? config.url : null
    },
    post: async (base, endpoint, payload, timeoutMs) => {
      const origin = originOf(base)
      const cacheKey = `${endpoint}:${JSON.stringify(payload ?? {})}`
      const res = await post(create, base, endpoint, payload, timeoutMs)
      if (res.ok) {
        if (origin !== null) cacheRead(origin, endpoint, cacheKey, payload, res.value)
        return res
      }
      // 网络失败且当前离线：用同一请求的缓存应答顶上（没有缓存就原样返回失败）
      if (res.reason === 'network' && origin !== null && (pixelOfflineSimulated || connection.snapshot().status !== 'online')) {
        const cached = readCached(origin, endpoint, cacheKey)
        if (cached !== null) return cached
      }
      return res
    },
    openFeed: (base, lastEventId, callbacks) => openFeed(create, base, lastEventId, callbacks),
    exchangeToken: (raw) => exchangeToken(create, raw),
    emit: (snapshot) => {
      if (!local.isDestroyed()) {
        local.send(PIXEL_CHANNELS.snapshot, snapshot)
      }
      // 恢复在线（且不在离线模拟中）后按 FIFO 补发离线队列；在线失败的条目从不自动重发
      if (snapshot.status !== 'online' || pixelOfflineSimulated || flushingOffline) return
      const base = connection.baseUrl()
      const origin = base === null ? null : originOf(base)
      if (origin === null) return
      flushingOffline = true
      void offlineStore
        .flushQueue(origin, async (item: QueuedSendItem) => {
          // 目标会话不变：入队时记的就是 send 的 sessionId（私聊为会话 id，群聊为群 id）
          const r = await connection.call('send', {
            sessionId: item.targetId,
            text: item.text,
            requestId: item.requestId
          })
          if (r.ok) return 'ok'
          return r.reason === 'network' ? 'disconnected' : 'rejected'
        })
        .catch(() => {})
        .finally(() => {
          flushingOffline = false
        })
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
  window.on('closed', () => {
    connection.dispose()
    offlineStore.close()
    if (pixelConnection === connection) {
      pixelConnection = null
      pixelMarkRead = null
      pixelOfflineStore = null
      pixelSetOfflineSimulated = null
    }
    if (mainWindow === window) {
      mainWindow = null
    }
    app.quit()
  })
  local.loadURL(pixelEntryURL(app.isPackaged, process.env['ELECTRON_RENDERER_URL'])).catch(() => {
    console.error('failed to load pixel page')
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

  void app.whenReady().then(() => {
    ensurePrivateDir(app.getPath('userData'))
    protocol.handle(APP_SCHEME, createAppProtocolHandler(join(__dirname, '../renderer'), (url) => net.fetch(url)))
    const configPath = join(app.getPath('userData'), CONFIG_FILE_NAME)

    // 诊断上报装配（diagnostics-reporting）：未配置端点时 runtime 内部全部零行为。
    const diagConfigPath = join(app.getPath('userData'), DIAGNOSTICS_CONFIG_FILE_NAME)
    const diagQueue = new DiagnosticsQueue(join(app.getPath('userData'), 'diagnostics-queue'))
    diagRuntime = new DiagnosticsRuntime({
      queue: diagQueue,
      loadEndpoint: () => {
        const load = loadDiagEndpoint(diagConfigPath)
        return load.status === 'ok' ? load.endpoint : null
      },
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
      getState: () => navigator?.localState ?? { view: 'connecting' },
      retry: () => void navigator?.open(),
      openSettings,
      completeSetup: (raw) => {
        // 初始化完成：保存干净地址后用原始地址（可能带 token）打开主窗口一次以建立会话
        // （first-run-setup 主规格 complete-setup）；失败时不导航，页面留在初始化界面。
        try {
          saveConfig(configPath, raw)
        } catch (err) {
          return saveFailure(err)
        }
        if (pixelConnection !== null) {
          void pixelConnection.adoptURL(raw, hasToken(raw))
        } else {
          navigator?.openRemote(raw)
        }
        return { ok: true }
      },
      getSettingsURL: () => {
        // 与 Go 版 CurrentURL 一致：未配置或配置无效时为空字符串。
        const config = loadConfig(configPath)
        return config.status === 'ok' ? config.url : ''
      },
      saveSettings: (raw) => {
        // 设置保存：保存干净地址，按 settings-policy 判定主窗口是否用原始地址打开一次。
        // 成功后设置窗口由其页面自行 window.close() 关闭；主进程不在该窗口自己的 IPC
        // 处理函数里同步关窗，销毁竞态曾导致主进程在部分环境下崩溃。
        const previous = loadConfig(configPath)
        let clean: string
        try {
          clean = saveConfig(configPath, raw)
        } catch (err) {
          return saveFailure(err)
        }
        if (pixelConnection !== null) {
          // 像素开发期入口：保存后由主进程换取会话（带 token 时）并重新连接，不加载远程网页。
          void pixelConnection.adoptURL(raw, hasToken(raw))
          return { ok: true }
        }
        if (
          shouldOpenRemoteAfterSettingsSave({
            previous,
            clean,
            trimmedInput: raw.trim(),
            mainShowsHarness: navigator?.showsHarness ?? false
          })
        ) {
          navigator?.openRemote(raw)
        }
        return { ok: true }
      },
      getDiagEndpoint: () => {
        const load = loadDiagEndpoint(diagConfigPath)
        return load.status === 'ok' ? load.endpoint : ''
      },
      saveDiagEndpoint: (raw) => {
        try {
          saveDiagEndpoint(diagConfigPath, raw)
        } catch {
          return { ok: false, error: '诊断端点仅支持 https 地址。' }
        }
        void diagRuntime?.flush().catch(() => {})
        return { ok: true }
      },
      clearDiagEndpoint: () => {
        clearDiagEndpoint(diagConfigPath)
        diagQueue.clear()
      }
    })
    if (pixelMode) {
      registerPixelIpc(ipcMain, {
        allowedOrigins: allowedLocalOrigins(app.isPackaged, process.env['ELECTRON_RENDERER_URL']),
        call: (endpoint, payload) => pixelConnection?.call(endpoint, payload) ?? Promise.resolve({ ok: false, reason: 'network' }),
        getSnapshot: () => pixelConnection?.snapshot() ?? DsbotConnection.initialSnapshot(),
        retry: () => void pixelConnection?.start(),
        openSettings,
        markRead: (chatId) => pixelMarkRead?.(chatId) ?? false,
        fetchFile: async (filePath) => {
          const baseUrl = pixelConnection?.baseUrl()
          if (!baseUrl || !pixelRequestFactory) {
            return { ok: false, code: 'network' }
          }
          const res = await fetchHarnessFile({ create: pixelRequestFactory, baseUrl, filePath })
          return res.ok ? { ok: true, mime: res.mime, base64: res.base64 } : res
        },
        offlineEnqueue: (item) => {
          const base = pixelConnection?.baseUrl()
          if (!base || !pixelOfflineStore) return false
          return pixelOfflineStore.enqueueSend(new URL(base).origin, { ...item, createdAt: Date.now() })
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
    }
    Menu.setApplicationMenu(
      Menu.buildFromTemplate(
        buildMenuTemplate({ reload: () => void (pixelConnection?.start() ?? navigator?.open()), openSettings, showAbout })
      )
    )
    createMainWindow()
  })
} else {
  app.quit()
}
