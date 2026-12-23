// 仅供本次隔离测试：不读旧版配置，窗口一律不显示；一旦有窗口可见就记下来
require('../pw/node_modules/playwright-core/lib/server/electron/loader.js')
const { app, BrowserWindow } = require('electron')
const { appendFileSync } = require('node:fs')
const { join } = require('node:path')
const root = join(__dirname, '..')
app.setPath('appData', join(root, 'appdata'))
for (const m of ['show', 'showInactive', 'maximize', 'focus', 'restore', 'moveTop', 'flashFrame']) BrowserWindow.prototype[m] = function () {}
setInterval(() => {
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed() && w.isVisible()) { w.hide(); appendFileSync(join(root, 'visible.log'), w.webContents.getURL() + '\n') }
}, 100).unref()
appendFileSync(join(root, 'runs.log'), `${process.platform} packaged=${app.isPackaged} appData=${app.getPath('appData')} userData=${app.getPath('userData')} argv=${process.argv.slice(1).join(' ')}\n`)
require('./out/main/index.js')
