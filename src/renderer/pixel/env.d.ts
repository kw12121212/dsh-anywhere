import type { ConnectionSnapshot } from '../../main/dsbot/connection'
import type { RoutePreference, SpeedTestState } from '../../main/home/types'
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
  PixelOfflineNewAttachment,
  PixelOfflineQueueUsage,
  PixelQueuedAttachmentMeta,
  PixelSpeedTestAction
} from '../../main/pixel-channels'

export type {
  PixelOfflineCacheHit,
  PixelOfflineEnqueueItem,
  PixelOfflineEnqueueResult,
  PixelOfflineNewAttachment,
  PixelOfflineQueueUsage,
  PixelQueuedAttachmentMeta
}

// 像素办公室页面专用 preload（src/preload/pixel.ts）经 contextBridge 暴露的 API。
// 暴露面是封闭集合（electron-layout-security：dsbot-ipc-generated-whitelist 与
// pixel-renderer-preload-separate 的 delta，electron-offline-first 起 28 键，home-route-manual-selection 起 31 键，
// home-route-speed-test 起 32 键）：白名单调用、连接控制，
// 两条只读数据订阅（onTeam / onNotices：只读、单向、无参数、不触发端点调用、不暴露写能力），
// 只读写主进程本地离线库 / 队列 / 私有附件目录的离线通道，只操作本机路线偏好与家里连接的 3 个接口，以及连接路线测速（都不触发端点调用）。
export interface PixelTeamPayload {
  revision?: unknown
  bots?: unknown
  rooms?: unknown
  sections?: unknown
  agents?: unknown
  readChats?: string[]
  [key: string]: unknown
}

export interface PixelNotice {
  seq: number
  time: number | string
  botId: string
  name: string
  kind: string
  sessionId?: string
  roomId?: string
  title?: string
  text: string
}

export interface PixelSubscription {
  close(): void
}

/** 离线发送队列条目（主进程 pixel-offline 的 QueuedSendItem 原样下发）。 */
export interface PixelQueuedSend {
  localId: string
  targetId: string
  mode: 'chat' | 'room'
  requestId: string
  text: string
  status: 'queued' | 'sending' | 'failed'
  createdAt: number
  attachments?: PixelQueuedAttachmentMeta[]
}

/** 离线消息搜索命中（仅当前源）。 */
export interface PixelSearchHit {
  chatId: string
  msgId: string
  text: string
  time: number
}

declare global {
  interface Window {
    dshPixel: {
      call(endpoint: string, payload: Record<string, unknown>): Promise<PixelCallResult>
      getSnapshot(): Promise<ConnectionSnapshot>
      onSnapshot(listener: (snapshot: ConnectionSnapshot) => void): void
      retry(): Promise<void>
      openSettings(): Promise<void>
      onTeam(listener: (payload: PixelTeamPayload) => void): PixelSubscription
      onNotices(listener: (notice: PixelNotice) => void): PixelSubscription
      markRead(chatId: string): Promise<void>
      /** 玩家化身状态（pixel-office-player-avatar）：只读写本机 userData/pixel-avatar.json，不触发 DS-Bot 请求。 */
      getAvatarState?(): Promise<AvatarSaved | null>
      saveAvatarState?(state: AvatarSaved): Promise<boolean>
      /** 已收获标记（pixel-town-harvest）：只读写本机 userData/pixel-harvest.json，不触发 DS-Bot 请求。 */
      getHarvested?(): Promise<string[]>
      markHarvested?(mark: HarvestMark): Promise<boolean>
      /** 本机连接路线（manual-route-choice）：读写主进程里唯一的路线偏好、立即重连家里；setHomeRoute 没有存下时返回 false。 */
      getHomeRoute?(): Promise<PixelHomeRoute>
      setHomeRoute?(preference: RoutePreference): Promise<boolean>
      retryHome?(): Promise<void>
      /** 连接路线测速（route-speed-test）：开始、取消或读取状态；状态不含家里主机名、地址与凭据。 */
      homeSpeedTest?(action: PixelSpeedTestAction): Promise<SpeedTestState>
      fetchFile?(filePath: string): Promise<PixelFileResult>
      /** 离线入队（electron-offline-first）：可带附件；只写主进程本地队列，不触发 DS-Bot 请求。 */
      offlineEnqueue?(item: PixelOfflineEnqueueItem): Promise<PixelOfflineEnqueueResult>
      offlineListQueue?(): Promise<PixelQueuedSend[]>
      offlineSearch?(query: string): Promise<PixelSearchHit[]>
      offlineClearCache?(): Promise<boolean>
      offlineSetSimulated?(offline: boolean): Promise<boolean>
      /** 离线优先本地通道（electron-offline-first）：只读写主进程本地离线库 / 队列 / 私有附件目录，不触发 DS-Bot 请求。 */
      offlineReadCache?(endpoint: string, payload: Record<string, unknown>): Promise<PixelOfflineCacheHit>
      offlineQueueUsage?(): Promise<PixelOfflineQueueUsage>
      offlineRemoveQueueItem?(localId: string): Promise<boolean>
      offlineRetryQueueItem?(localId: string): Promise<boolean>
      offlineClearAttachmentQueue?(): Promise<boolean>
      officeAboutInfo?(): Promise<OfficeAboutInfo>
      officeSetUpdateSource?(sourceUrl: string): Promise<OfficeUpdateSourceResult>
      officeCheckUpdate?(): Promise<OfficeCheckUpdateResult>
      officeDownloadUpdate?(candidate: {
        version: string
        file: string
        sha256: string
        size?: number
      }): Promise<OfficeDownloadUpdateResult>
      officeInstallUpdate?(downloadId: string): Promise<OfficeInstallUpdateResult>
      onOfficeUpdateProgress?(listener: (event: OfficeUpdateProgressEvent) => void): PixelSubscription
    }
  }
}
