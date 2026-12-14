import { contextBridge, ipcRenderer } from 'electron'
import { IPC_CHANNELS } from '../main/view-state'
import type { SaveResult } from '../main/view-state'

// 仅挂在设置窗口的 app:// 本地页面上。
contextBridge.exposeInMainWorld('dsh', {
  getSettingsURL: (): Promise<string> => ipcRenderer.invoke(IPC_CHANNELS.getSettingsURL),
  saveSettings: (raw: string): Promise<SaveResult> => ipcRenderer.invoke(IPC_CHANNELS.saveSettings, raw),
  getDiagEndpoint: (): Promise<string> => ipcRenderer.invoke(IPC_CHANNELS.diagGetEndpoint),
  saveDiagEndpoint: (raw: string): Promise<SaveResult> => ipcRenderer.invoke(IPC_CHANNELS.diagSaveEndpoint, raw),
  clearDiagEndpoint: (): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.diagClearEndpoint)
})
