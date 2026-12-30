import type { RoutePreference } from '../../main/home/types'
import type { HomeView, LocalState, SaveResult, UiMode } from '../../main/view-state'

// preload 经 contextBridge 暴露的本地页面 API（主窗口与设置窗口共用）。
declare global {
  interface Window {
    dsh: {
      getState(): Promise<LocalState>
      onState(listener: (state: LocalState) => void): void
      retry(): Promise<void>
      openSettings(): Promise<void>
      completeSetup(raw: string): Promise<SaveResult>
      getSettingsURL(): Promise<string>
      saveSettings(raw: string): Promise<SaveResult>
      getUiMode(): Promise<UiMode>
      setUiMode(mode: UiMode): Promise<SaveResult>
      getDiagEndpoint(): Promise<string>
      saveDiagEndpoint(raw: string): Promise<SaveResult>
      clearDiagEndpoint(): Promise<void>
      getHome(): Promise<HomeView>
      onHome(listener: (view: HomeView) => void): void
      bindHome(raw: string): Promise<SaveResult>
      cancelBindHome(): Promise<void>
      unbindHome(): Promise<void>
      setHomeRoute(preference: RoutePreference): Promise<SaveResult>
      retryHome(): Promise<void>
      startHomeSpeedTest(): Promise<boolean>
      cancelHomeSpeedTest(): Promise<void>
    }
  }
}
