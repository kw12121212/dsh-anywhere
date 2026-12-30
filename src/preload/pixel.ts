import { contextBridge, ipcRenderer } from 'electron'
import type { ConnectionSnapshot } from '../main/dsbot/connection'
import { IPC_WHITELIST } from '../main/dsbot/ipc-whitelist.generated'
import type { RoutePreference, SpeedTestState } from '../main/home/types'
import { PIXEL_CHANNELS, PIXEL_OFFLINE_SIM_ARG } from '../main/pixel-channels'
import type {
  AvatarSaved,
  HarvestMark,
  OfficeAboutInfo,
  OfficeCheckUpdateResult,
  OfficeDownloadUpdateResult,
  OfficeInstallUpdateResult,
  OfficeUpdateProgressEvent,
  OfficeUpdateSourceResult,
  PixelCallResult,
  PixelFileResult,
  PixelHomeRoute,
  PixelOfflineCacheHit,
  PixelOfflineEnqueueItem,
  PixelOfflineEnqueueResult,
  PixelOfflineQueueUsage,
  PixelSpeedTestAction
} from '../main/pixel-channels'

// 像素办公室页面专用 preload（electron-layout-security/pixel-renderer-preload-separate）：只暴露
// 由 tech/dsbot-api 登记清单生成的白名单调用、连接快照订阅，以及两条只读数据订阅
//（团队数据快照与应用内提醒：只读、单向、无参数、不触发端点调用、不暴露写能力）；
// 主进程处理函数会再次校验发送方与白名单。页面拿不到 cookie、令牌与 harness 地址，也没有既有本地页面的 dsh 对象。
const CALLABLE = new Set(IPC_WHITELIST.filter((e) => e.kind === 'post').map((e) => e.endpoint))

// 只读订阅注册表：同一监听器重复订阅只保留一份（幂等）；返回的句柄可取消；
// 页面卸载时由 did-finish-load / unload 之外的进程级卸载信号清空，防监听器随重载累积。
function readonlySubscription<T>(channel: string): (listener: (payload: T) => void) => { close(): void } {
  const listeners = new Set<(payload: T) => void>()
  const handler = (_event: unknown, payload: T): void => {
    for (const listener of [...listeners]) {
      listener(payload)
    }
  }
  ipcRenderer.on(channel, handler)
  return (listener) => {
    listeners.add(listener) // Set：同一函数重复订阅不叠加
    let open = true
    return {
      close() {
        if (open) {
          open = false
          listeners.delete(listener)
        }
      }
    }
  }
}

// 正式暴露面恰为 32 键（28 键加 home-route-manual-selection 的 3 个本机连接路线接口与 home-route-speed-test 的 1 个测速接口）。
const pixelApi: Record<string, unknown> = {
  call: (endpoint: string, payload: Record<string, unknown>): Promise<PixelCallResult> => {
    if (!CALLABLE.has(endpoint)) {
      return Promise.resolve({ ok: false, reason: 'not-allowed', error: '该调用不在允许范围内' })
    }
    return ipcRenderer.invoke(PIXEL_CHANNELS.call, endpoint, payload)
  },
  getSnapshot: (): Promise<ConnectionSnapshot> => ipcRenderer.invoke(PIXEL_CHANNELS.getSnapshot),
  onSnapshot: (listener: (snapshot: ConnectionSnapshot) => void): void => {
    ipcRenderer.on(PIXEL_CHANNELS.snapshot, (_event, snapshot: ConnectionSnapshot) => listener(snapshot))
  },
  retry: (): Promise<void> => ipcRenderer.invoke(PIXEL_CHANNELS.retry),
  openSettings: (): Promise<void> => ipcRenderer.invoke(PIXEL_CHANNELS.openSettings),
  onTeam: readonlySubscription<Record<string, unknown>>(PIXEL_CHANNELS.team),
  onNotices: readonlySubscription<Record<string, unknown>>(PIXEL_CHANNELS.notices),
  markRead: (chatId: string): Promise<void> => ipcRenderer.invoke(PIXEL_CHANNELS.markRead, chatId),
  // 玩家化身状态（pixel-office-player-avatar）：只读写本机文件，不触发端点调用；参数形状由主进程校验。
  getAvatarState: (): Promise<AvatarSaved | null> => ipcRenderer.invoke(PIXEL_CHANNELS.avatarGet),
  saveAvatarState: (state: AvatarSaved): Promise<boolean> => ipcRenderer.invoke(PIXEL_CHANNELS.avatarSave, state),
  // 已收获标记（pixel-town-harvest）：只读写本机文件，不触发端点调用；参数形状由主进程校验。
  getHarvested: (): Promise<string[]> => ipcRenderer.invoke(PIXEL_CHANNELS.harvestGet),
  markHarvested: (mark: HarvestMark): Promise<boolean> => ipcRenderer.invoke(PIXEL_CHANNELS.harvestMark, mark),
  // 本机连接路线（manual-route-choice）：读写主进程里唯一的路线偏好、立即重连家里；不触发端点调用，参数由主进程校验。
  getHomeRoute: (): Promise<PixelHomeRoute> => ipcRenderer.invoke(PIXEL_CHANNELS.homeRouteGet),
  setHomeRoute: (preference: RoutePreference): Promise<boolean> => ipcRenderer.invoke(PIXEL_CHANNELS.homeRouteSet, preference),
  retryHome: (): Promise<void> => ipcRenderer.invoke(PIXEL_CHANNELS.homeRetry),
  // 连接路线测速（route-speed-test）：开始、取消或读取状态；不触发端点调用，动作由主进程校验，状态不含地址与凭据。
  homeSpeedTest: (action: PixelSpeedTestAction): Promise<SpeedTestState> => ipcRenderer.invoke(PIXEL_CHANNELS.homeSpeedTest, action),
  fetchFile: (filePath: string): Promise<PixelFileResult> => ipcRenderer.invoke(PIXEL_CHANNELS.fetchFile, filePath),
  // 离线发送队列（electron-offline-first）：可带 ≤5 个附件（data 为 base64）；返回 { ok, reason? } 供页面决定是否保留输入与附件栏。
  offlineEnqueue: (item: PixelOfflineEnqueueItem): Promise<PixelOfflineEnqueueResult> =>
    ipcRenderer.invoke(PIXEL_CHANNELS.offlineEnqueue, item),
  offlineListQueue: (): Promise<unknown[]> => ipcRenderer.invoke(PIXEL_CHANNELS.offlineListQueue),
  offlineSearch: (query: string): Promise<unknown[]> => ipcRenderer.invoke(PIXEL_CHANNELS.offlineSearch, query),
  offlineClearCache: (): Promise<boolean> => ipcRenderer.invoke(PIXEL_CHANNELS.offlineClearCache),
  // 离线优先本地通道（electron-offline-first）：只读写主进程本地离线库 / 队列 / 私有附件目录，不触发端点调用；
  // 来源与参数形状由主进程逐通道校验，非法一律以固定哨兵拒绝。
  offlineReadCache: (endpoint: string, payload: Record<string, unknown>): Promise<PixelOfflineCacheHit> =>
    ipcRenderer.invoke(PIXEL_CHANNELS.offlineReadCache, endpoint, payload),
  offlineQueueUsage: (): Promise<PixelOfflineQueueUsage> =>
    ipcRenderer.invoke(PIXEL_CHANNELS.offlineQueueUsage),
  offlineRemoveQueueItem: (localId: string): Promise<boolean> =>
    ipcRenderer.invoke(PIXEL_CHANNELS.offlineRemoveQueueItem, localId),
  offlineRetryQueueItem: (localId: string): Promise<boolean> =>
    ipcRenderer.invoke(PIXEL_CHANNELS.offlineRetryQueueItem, localId),
  offlineClearAttachmentQueue: (): Promise<boolean> => ipcRenderer.invoke(PIXEL_CHANNELS.offlineClearAttachmentQueue),
  officeAboutInfo: (): Promise<OfficeAboutInfo> => ipcRenderer.invoke(PIXEL_CHANNELS.officeAboutInfo),
  officeSetUpdateSource: (sourceUrl: string): Promise<OfficeUpdateSourceResult> =>
    ipcRenderer.invoke(PIXEL_CHANNELS.officeSetUpdateSource, sourceUrl),
  officeCheckUpdate: (): Promise<OfficeCheckUpdateResult> => ipcRenderer.invoke(PIXEL_CHANNELS.officeCheckUpdate),
  officeDownloadUpdate: (candidate: {
    version: string
    file: string
    sha256: string
    size?: number
  }): Promise<OfficeDownloadUpdateResult> => ipcRenderer.invoke(PIXEL_CHANNELS.officeDownloadUpdate, candidate),
  officeInstallUpdate: (downloadId: string): Promise<OfficeInstallUpdateResult> =>
    ipcRenderer.invoke(PIXEL_CHANNELS.officeInstallUpdate, downloadId),
  onOfficeUpdateProgress: readonlySubscription<OfficeUpdateProgressEvent>(PIXEL_CHANNELS.officeUpdateProgress)
}

// 离线模拟仅在未打包且主进程经 additionalArguments 显式传入 --dsh-test-offline-sim 时暴露；
// 正式打包产物与常规运行均不暴露该测试开关。
if (process.argv.includes(PIXEL_OFFLINE_SIM_ARG)) {
  pixelApi.offlineSetSimulated = (offline: boolean): Promise<boolean> =>
    ipcRenderer.invoke(PIXEL_CHANNELS.offlineSetSimulated, offline)
}

contextBridge.exposeInMainWorld('dshPixel', pixelApi)
