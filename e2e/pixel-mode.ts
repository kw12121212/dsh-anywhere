// desktop-default-classic：桌面端默认界面模式为经典版；原先依赖「无 ui-mode.json 默认进像素页」的
// e2e 用例必须在启动 Electron 前显式把临时 userData 种子为像素模式，不再依赖产品默认值。
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** 把临时 userData 的 ui-mode.json 写为 pixel（仅用于需要像素办公室页的 e2e 用例）。 */
export function seedPixelMode(userDataDir: string): void {
  writeFileSync(join(userDataDir, 'ui-mode.json'), `${JSON.stringify({ mode: 'pixel' }, null, 2)}\n`)
}
