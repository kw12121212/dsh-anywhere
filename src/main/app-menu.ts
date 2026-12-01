import type { MenuItemConstructorOptions } from 'electron'
import { ABOUT_TITLE, DISPLAY_NAME } from './app-info'

export const RELOAD_LABEL = '重新加载'
// macOS 上为 Cmd+R，其他平台为 Ctrl+R。
export const RELOAD_ACCELERATOR = 'CmdOrCtrl+R'
export const SETTINGS_LABEL = '设置…'
// macOS 上为 Cmd+,，其他平台为 Ctrl+,（settings-window 主规格 open-settings）。
export const SETTINGS_ACCELERATOR = 'CmdOrCtrl+,'

export interface MenuActions {
  reload(): void
  openSettings(): void
  showAbout(): void
}

// 编辑菜单：与 Electron 默认 editMenu 的结构一致，保留系统编辑角色（行为与快捷键由平台提供），只把标签改为中文。
// macOS 不再由 Electron 打包（macos-release-switch），darwin 专属菜单分支已删除。
function editMenu(): MenuItemConstructorOptions {
  return {
    label: '编辑',
    submenu: [
      { role: 'undo', label: '撤销' },
      { role: 'redo', label: '重做' },
      { type: 'separator' },
      { role: 'cut', label: '剪切' },
      { role: 'copy', label: '复制' },
      { role: 'paste', label: '粘贴' },
      { role: 'delete', label: '删除' },
      { type: 'separator' },
      { role: 'selectAll', label: '全选' }
    ]
  }
}

// macOS 应用菜单自建而非 role:'appMenu'：系统默认的 about 项无法显示版本号，
// “关于 DSH Anywhere”必须显示名称与版本（app-identity 主规格）；其余子项逐项
// 复刻 Electron 默认 appMenu 的角色与顺序（设计决策 macos-custom-app-menu）。
// buildMenuTemplate 生成应用菜单。“重新加载”重新探测并打开已保存地址，不使用 Chromium 的 reload 角色；
// “文件”提供设置与退出、“帮助”提供关于（macOS 不再由 Electron 打包，darwin 分支已删除）。
export function buildMenuTemplate(actions: MenuActions): MenuItemConstructorOptions[] {
  const view: MenuItemConstructorOptions = {
    label: '视图',
    submenu: [{ label: RELOAD_LABEL, accelerator: RELOAD_ACCELERATOR, click: () => actions.reload() }]
  }
  return [
    {
      label: '文件',
      submenu: [
        { label: SETTINGS_LABEL, accelerator: SETTINGS_ACCELERATOR, click: () => actions.openSettings() },
        { role: 'quit', label: '退出' }
      ]
    },
    editMenu(),
    view,
    { label: '帮助', submenu: [{ label: ABOUT_TITLE, click: () => actions.showAbout() }] }
  ]
}
