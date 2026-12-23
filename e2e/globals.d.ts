// e2e 专用全局类型：像素页 preload（src/preload/pixel.ts）经 contextBridge 暴露的最小只读连接设置入口。
// 仅用于测试中打开连接设置窗口（window.dshPixel.openSettings），不扩大任何运行时暴露面。
interface Window {
  dshPixel?: {
    openSettings(): Promise<void>
  }
  // 经典版主窗口与设置窗口的 preload（src/preload/index.ts）
  dsh: {
    retry(): Promise<void>
    getHome(): Promise<{ host: string | null; route: string }>
  }
}
