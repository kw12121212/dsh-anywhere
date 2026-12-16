import type { MenuItemConstructorOptions } from 'electron'
import { describe, expect, it } from 'vitest'
import { ABOUT_TITLE, DISPLAY_NAME, aboutMessage } from './app-info'
import {
  CLASSIC_MODE_LABEL,
  PIXEL_MODE_LABEL,
  RELOAD_ACCELERATOR,
  RELOAD_LABEL,
  SETTINGS_ACCELERATOR,
  SETTINGS_LABEL,
  TOGGLE_UI_MODE_ACCELERATOR,
  TOGGLE_UI_MODE_LABEL,
  buildMenuTemplate
} from './app-menu'
import type { UiMode } from './ui-mode'

function findReload(template: MenuItemConstructorOptions[]): MenuItemConstructorOptions | undefined {
  for (const item of template) {
    if (Array.isArray(item.submenu)) {
      const found = item.submenu.find((sub) => sub.label === RELOAD_LABEL)
      if (found) {
        return found
      }
    }
  }
  return undefined
}

function findAbout(template: MenuItemConstructorOptions[]): MenuItemConstructorOptions | undefined {
  for (const item of template) {
    if (Array.isArray(item.submenu)) {
      const found = item.submenu.find((sub) => sub.label === ABOUT_TITLE)
      if (found) {
        return found
      }
    }
  }
  return undefined
}

function findSettings(template: MenuItemConstructorOptions[]): MenuItemConstructorOptions | undefined {
  for (const item of template) {
    if (Array.isArray(item.submenu)) {
      const found = item.submenu.find((sub) => sub.label === SETTINGS_LABEL)
      if (found) {
        return found
      }
    }
  }
  return undefined
}

function topLabels(template: MenuItemConstructorOptions[]): (string | undefined)[] {
  return template.map((item) => item.label ?? item.role)
}

// 与 Electron 默认 editMenu 的结构一致，只把标签改为中文。
const COMMON_EDIT_ITEMS = [
  { role: 'undo', label: '撤销' },
  { role: 'redo', label: '重做' },
  { type: 'separator' },
  { role: 'cut', label: '剪切' },
  { role: 'copy', label: '复制' },
  { role: 'paste', label: '粘贴' }
]
const WIN_LINUX_EDIT_ITEMS = [
  ...COMMON_EDIT_ITEMS,
  { role: 'delete', label: '删除' },
  { type: 'separator' },
  { role: 'selectAll', label: '全选' }
]

const ACTIONS = { reload: () => {}, openSettings: () => {}, showAbout: () => {} }

describe('buildMenuTemplate', () => {
  it('“重新加载”（CmdOrCtrl+R）点击调用重新探测而不是 Chromium reload', () => {
    let reloads = 0
    const reload = findReload(buildMenuTemplate({ ...ACTIONS, reload: () => reloads++ }))
    expect(reload?.accelerator).toBe(RELOAD_ACCELERATOR)
    expect(reload?.role).toBeUndefined()
    ;(reload?.click as () => void)()
    expect(reloads).toBe(1)
  })

  it('“关于 DSH Office”点击调用 showAbout', () => {
    let abouts = 0
    const about = findAbout(buildMenuTemplate({ ...ACTIONS, showAbout: () => abouts++ }))
    expect(about?.label).toBe(ABOUT_TITLE)
    ;(about?.click as () => void)()
    expect(abouts).toBe(1)
  })

  it('“设置…”（CmdOrCtrl+,）点击调用 openSettings', () => {
    let opens = 0
    const settings = findSettings(buildMenuTemplate({ ...ACTIONS, openSettings: () => opens++ }))
    expect(settings?.label).toBe(SETTINGS_LABEL)
    expect(settings?.accelerator).toBe(SETTINGS_ACCELERATOR)
    expect(SETTINGS_ACCELERATOR).toBe('CmdOrCtrl+,')
    ;(settings?.click as () => void)()
    expect(opens).toBe(1)
  })


  it('菜单栏为文件、编辑、视图、帮助，“文件”中提供设置…与退出，“帮助”中提供关于', () => {
    const template = buildMenuTemplate(ACTIONS)
    expect(topLabels(template)).toEqual(['文件', '编辑', '视图', '帮助'])
    expect(template[0]?.submenu).toEqual([
      { label: SETTINGS_LABEL, accelerator: SETTINGS_ACCELERATOR, click: expect.any(Function) },
      { role: 'quit', label: '退出' }
    ])
    expect(template[3]?.submenu).toEqual([{ label: ABOUT_TITLE, click: expect.any(Function) }])
  })

  it('编辑菜单子项为中文，结构与 Electron 默认编辑菜单一致并保留系统编辑角色', () => {
    const edit = buildMenuTemplate(ACTIONS).find((item) => item.label === '编辑')
    expect(edit?.role).toBeUndefined()
    expect(edit?.submenu).toEqual(WIN_LINUX_EDIT_ITEMS)
  })

  it('视图菜单提供像素办公室/经典版 radio 单选并随 uiMode 反映勾选状态', () => {
    const switched: UiMode[] = []
    const pixelTemplate = buildMenuTemplate({ ...ACTIONS, uiMode: 'pixel', switchUiMode: (m) => switched.push(m) })
    const pixelView = pixelTemplate.find((item) => item.label === '视图')?.submenu as MenuItemConstructorOptions[]
    const pixelItem = pixelView.find((i) => i.label === PIXEL_MODE_LABEL)
    const classicItem = pixelView.find((i) => i.label === CLASSIC_MODE_LABEL)
    expect(pixelItem?.type).toBe('radio')
    expect(pixelItem?.checked).toBe(true)
    expect(classicItem?.type).toBe('radio')
    expect(classicItem?.checked).toBe(false)
    ;(classicItem?.click as () => void)()
    expect(switched).toEqual(['classic'])

    const classicTemplate = buildMenuTemplate({ ...ACTIONS, uiMode: 'classic', switchUiMode: (m) => switched.push(m) })
    const classicView = classicTemplate.find((item) => item.label === '视图')?.submenu as MenuItemConstructorOptions[]
    expect(classicView.find((i) => i.label === PIXEL_MODE_LABEL)?.checked).toBe(false)
    expect(classicView.find((i) => i.label === CLASSIC_MODE_LABEL)?.checked).toBe(true)
  })

  it('未提供 uiMode 时菜单默认按经典版勾选，切换键指向像素办公室', () => {
    const switched: UiMode[] = []
    const template = buildMenuTemplate({ ...ACTIONS, switchUiMode: (m) => switched.push(m) })
    const view = template.find((item) => item.label === '视图')?.submenu as MenuItemConstructorOptions[]
    expect(view.find((i) => i.label === PIXEL_MODE_LABEL)?.checked).toBe(false)
    expect(view.find((i) => i.label === CLASSIC_MODE_LABEL)?.checked).toBe(true)
    ;(view.find((i) => i.label === TOGGLE_UI_MODE_LABEL)?.click as () => void)()
    expect(switched).toEqual(['pixel'])
  })

  it('视图菜单提供 CmdOrCtrl+Shift+O 一键切换经典/像素模式', () => {
    const switched: UiMode[] = []
    const fromPixel = buildMenuTemplate({ ...ACTIONS, uiMode: 'pixel', switchUiMode: (m) => switched.push(m) })
    const viewFromPixel = fromPixel.find((item) => item.label === '视图')?.submenu as MenuItemConstructorOptions[]
    const toggle1 = viewFromPixel.find((i) => i.label === TOGGLE_UI_MODE_LABEL)
    expect(toggle1?.accelerator).toBe(TOGGLE_UI_MODE_ACCELERATOR)
    expect(TOGGLE_UI_MODE_ACCELERATOR).toBe('CmdOrCtrl+Shift+O')
    ;(toggle1?.click as () => void)()

    const fromClassic = buildMenuTemplate({ ...ACTIONS, uiMode: 'classic', switchUiMode: (m) => switched.push(m) })
    const viewFromClassic = fromClassic.find((item) => item.label === '视图')?.submenu as MenuItemConstructorOptions[]
    const toggle2 = viewFromClassic.find((i) => i.label === TOGGLE_UI_MODE_LABEL)
    ;(toggle2?.click as () => void)()
    expect(switched).toEqual(['classic', 'pixel'])
  })
})

describe('应用身份与关于文案', () => {
  it('显示名称与关于标题同源', () => {
    expect(DISPLAY_NAME).toBe('DSH Office')
    expect(ABOUT_TITLE).toBe('关于 DSH Office')
  })

  it('关于正文同时显示应用名称与版本号（标签构建与未打标签构建）', () => {
    expect(aboutMessage('0.1.0')).toBe('DSH Office\n版本 0.1.0')
    expect(aboutMessage('dev')).toBe('DSH Office\n版本 dev')
  })
})
