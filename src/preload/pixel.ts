import { contextBridge, ipcRenderer } from 'electron'
import type { ConnectionSnapshot } from '../main/dsbot/connection'
import { IPC_WHITELIST } from '../main/dsbot/ipc-whitelist.generated'
import { PIXEL_CHANNELS } from '../main/pixel-channels'
import type { PixelCallResult } from '../main/pixel-channels'

// 像素办公室页面专用 preload（electron-layout-security/pixel-renderer-preload-separate）：只暴露
// 由 tech/dsbot-api 登记清单生成的白名单调用与连接快照订阅；主进程处理函数会再次校验发送方与白名单。
// 页面拿不到 cookie、令牌与 harness 地址，也没有既有本地页面的 dsh 对象。
const CALLABLE = new Set(IPC_WHITELIST.filter((e) => e.kind === 'post').map((e) => e.endpoint))

contextBridge.exposeInMainWorld('dshPixel', {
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
  openSettings: (): Promise<void> => ipcRenderer.invoke(PIXEL_CHANNELS.openSettings)
})
