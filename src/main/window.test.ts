import { describe, expect, it } from 'vitest'
import { APP_ENTRY_URL } from './app-protocol'
import { SESSION_PARTITION } from './session'
import { DEFAULT_WINDOW_HEIGHT, DEFAULT_WINDOW_WIDTH } from './window-state'
import {
  MAIN_WINDOW_TITLE,
  SETTINGS_WINDOW_HEIGHT,
  SETTINGS_WINDOW_TITLE,
  SETTINGS_WINDOW_WIDTH,
  createMainWindowOptions,
  createRemoteViewOptions,
  createSettingsWindowOptions,
  rendererEntryURL,
  settingsEntryURL
} from './window'

const secure = {
  contextIsolation: true,
  sandbox: true,
  nodeIntegration: false,
  nodeIntegrationInSubFrames: false,
  nodeIntegrationInWorker: false,
  webSecurity: true,
  allowRunningInsecureContent: false,
  experimentalFeatures: false
}

describe('createMainWindowOptions', () => {
  it('标题为 DSH Anywhere，启用上下文隔离与沙箱并关闭 Node 集成', () => {
    const options = createMainWindowOptions('/app/out/preload/index.js')
    expect(options.title).toBe(MAIN_WINDOW_TITLE)
    expect(MAIN_WINDOW_TITLE).toBe('DSH Office')
    expect(options.webPreferences).toEqual({ ...secure, preload: '/app/out/preload/index.js' })
  })

  it('默认几何为 1000x618 且隐藏创建，几何恢复后再显示（window-state 主规格 no-saved-state）', () => {
    const options = createMainWindowOptions('/app/out/preload/index.js')
    expect(options.width).toBe(DEFAULT_WINDOW_WIDTH)
    expect(options.height).toBe(DEFAULT_WINDOW_HEIGHT)
    expect(DEFAULT_WINDOW_WIDTH).toBe(1000)
    expect(DEFAULT_WINDOW_HEIGHT).toBe(618)
    expect(options.show).toBe(false)
    expect(options.x).toBeUndefined()
    expect(options.y).toBeUndefined()
  })
})

describe('createRemoteViewOptions', () => {
  it('远程视图使用持久化分区与安全设置，且不挂 preload（electron-classic-shell-restore）', () => {
    const prefs = createRemoteViewOptions().webPreferences ?? {}
    expect(prefs).toEqual({ ...secure, partition: SESSION_PARTITION })
    expect('preload' in prefs).toBe(false)
    expect(SESSION_PARTITION).toBe('persist:dsh')
  })
})

describe('createSettingsWindowOptions', () => {
  it('标题为设置，几何 560x320 与 Go 版一致，挂同一 preload 与安全设置', () => {
    const options = createSettingsWindowOptions('/app/out/preload/index.js')
    expect(options.title).toBe(SETTINGS_WINDOW_TITLE)
    expect(SETTINGS_WINDOW_TITLE).toBe('设置')
    expect(options.width).toBe(SETTINGS_WINDOW_WIDTH)
    expect(options.height).toBe(SETTINGS_WINDOW_HEIGHT)
    expect(SETTINGS_WINDOW_WIDTH).toBe(560)
    expect(SETTINGS_WINDOW_HEIGHT).toBe(320)
    expect(options.show).toBe(false)
    expect(options.webPreferences).toEqual({ ...secure, preload: '/app/out/preload/index.js' })
  })
})

describe('settingsEntryURL', () => {
  it('在主窗口入口上追加 view=settings 查询参数', () => {
    expect(settingsEntryURL(true, undefined)).toBe(`${APP_ENTRY_URL}?view=settings`)
    expect(settingsEntryURL(false, 'http://localhost:5173')).toBe('http://localhost:5173?view=settings')
  })
})

describe('rendererEntryURL', () => {
  it('未打包且有开发服务器地址时加载开发服务器', () => {
    expect(rendererEntryURL(false, 'http://localhost:5173')).toBe('http://localhost:5173')
  })

  it('未打包但没有开发服务器地址时加载 app:// 本地页面', () => {
    expect(rendererEntryURL(false, undefined)).toBe(APP_ENTRY_URL)
    expect(rendererEntryURL(false, '')).toBe(APP_ENTRY_URL)
  })

  it('打包后忽略开发服务器地址', () => {
    expect(rendererEntryURL(true, 'http://localhost:5173')).toBe(APP_ENTRY_URL)
  })
})
