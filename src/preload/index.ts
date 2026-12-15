import { contextBridge, ipcRenderer } from 'electron'
import type { UiMode } from '../main/ui-mode'
import { IPC_CHANNELS } from '../main/view-state'
import type { LocalState, SaveResult } from '../main/view-state'

// 挂在经典模式主窗口本地壳与独立设置窗口的 app:// 本地页面上；绝不挂在像素页或远程视图上。
contextBridge.exposeInMainWorld('dsh', {
  getState: (): Promise<LocalState> => ipcRenderer.invoke(IPC_CHANNELS.getState),
  onState: (listener: (state: LocalState) => void): void => {
    ipcRenderer.on(IPC_CHANNELS.state, (_event, state: LocalState) => listener(state))
  },
  retry: (): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.retry),
  openSettings: (): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.openSettings),
  completeSetup: (raw: string): Promise<SaveResult> => ipcRenderer.invoke(IPC_CHANNELS.completeSetup, raw),
  getSettingsURL: (): Promise<string> => ipcRenderer.invoke(IPC_CHANNELS.getSettingsURL),
  saveSettings: (raw: string): Promise<SaveResult> => ipcRenderer.invoke(IPC_CHANNELS.saveSettings, raw),
  getUiMode: (): Promise<UiMode> => ipcRenderer.invoke(IPC_CHANNELS.getUiMode),
  setUiMode: (mode: UiMode): Promise<SaveResult> => ipcRenderer.invoke(IPC_CHANNELS.setUiMode, mode),
  getDiagEndpoint: (): Promise<string> => ipcRenderer.invoke(IPC_CHANNELS.diagGetEndpoint),
  saveDiagEndpoint: (raw: string): Promise<SaveResult> => ipcRenderer.invoke(IPC_CHANNELS.diagSaveEndpoint, raw),
  clearDiagEndpoint: (): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.diagClearEndpoint)
})
