import { contextBridge, ipcRenderer } from 'electron'
import type { ConnectionSnapshot } from '../main/dsbot/connection'
import { IPC_WHITELIST } from '../main/dsbot/ipc-whitelist.generated'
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
  PixelFileResult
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
  fetchFile: (filePath: string): Promise<PixelFileResult> => ipcRenderer.invoke(PIXEL_CHANNELS.fetchFile, filePath),
  offlineEnqueue: (item: { localId: string; targetId: string; mode: 'chat' | 'room'; requestId: string; text: string }): Promise<boolean> =>
    ipcRenderer.invoke(PIXEL_CHANNELS.offlineEnqueue, item),
  offlineListQueue: (): Promise<unknown[]> => ipcRenderer.invoke(PIXEL_CHANNELS.offlineListQueue),
  offlineSearch: (query: string): Promise<unknown[]> => ipcRenderer.invoke(PIXEL_CHANNELS.offlineSearch, query),
  offlineClearCache: (): Promise<boolean> => ipcRenderer.invoke(PIXEL_CHANNELS.offlineClearCache),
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
