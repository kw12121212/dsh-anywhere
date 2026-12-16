// 桌面端默认界面模式结构断言（desktop-default-classic）：
// 默认值不是只改一个常量就完事——主进程默认常量、loadUiMode 各回退分支、菜单缺省回退、设置页初始/读取失败回退
// 与注释文档必须同为经典版 classic；否则某些入口仍会悄悄回到像素办公室（pixel）。
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const read = (path: string): string => readFileSync(join(repoRoot, path), 'utf8').replaceAll('\r\n', '\n')

describe('desktop-default-classic 隐含默认点（scripts/ui-mode-defaults.test.mts）', () => {
  it('主进程默认界面模式为经典版且回退注释不再写回 pixel', () => {
    const src = read('src/main/ui-mode.ts')
    expect(src).toContain("export const DEFAULT_UI_MODE: UiMode = 'classic'")
    expect(src).not.toContain("export const DEFAULT_UI_MODE: UiMode = 'pixel'")
    expect(src).not.toContain('回退 pixel')
  })

  it('视图菜单与设置页的缺省/失败回退均为经典版', () => {
    const menu = read('src/main/app-menu.ts')
    expect(menu).toContain("actions.uiMode ?? 'classic'")
    expect(menu).not.toContain("actions.uiMode ?? 'pixel'")
    const settings = read('src/renderer/src/settings.ts')
    expect(settings).toContain("let currentMode: UiMode = 'classic'")
    expect(settings).toContain(".catch(() => syncRadios('classic'))")
    expect(settings).not.toContain("let currentMode: UiMode = 'pixel'")
    expect(settings).not.toContain(".catch(() => syncRadios('pixel'))")
  })

  it('文档与注释不再声称主窗口无条件加载像素办公室或默认启动仍为 pixel', () => {
    expect(read('AGENTS.md')).not.toContain('主窗口无条件加载像素办公室')
    expect(read('src/main/classic-shell.ts')).not.toContain('默认启动模式仍为 pixel')
  })
})
