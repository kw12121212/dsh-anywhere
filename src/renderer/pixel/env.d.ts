import type { ConnectionSnapshot } from '../../main/dsbot/connection'
import type { PixelCallResult } from '../../main/pixel-channels'

// 像素办公室页面专用 preload（src/preload/pixel.ts）经 contextBridge 暴露的 API。
declare global {
  interface Window {
    dshPixel: {
      call(endpoint: string, payload: Record<string, unknown>): Promise<PixelCallResult>
      getSnapshot(): Promise<ConnectionSnapshot>
      onSnapshot(listener: (snapshot: ConnectionSnapshot) => void): void
      retry(): Promise<void>
      openSettings(): Promise<void>
    }
  }
}
