import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'

let app: ElectronApplication
let page: Page
let userDataDir: string

test.beforeEach(async () => {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && key !== 'ELECTRON_RENDERER_URL') {
      env[key] = value
    }
  }
  userDataDir = mkdtempSync(join(tmpdir(), 'dsh-office-chat-rich-e2e-'))
  app = await electron.launch({ args: ['.', '--dsh-pixel-office', `--user-data-dir=${userDataDir}`], env })
  page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
})

test.afterEach(async () => {
  await app.close()
  rmSync(userDataDir, { recursive: true, force: true })
})

test('pixel 入口加载 app://local/pixel.html 并暴露 fetchFile（非法路径被主进程拒绝）', async () => {
  expect(page.url()).toBe('app://local/pixel.html')
  const hasFetchFile = await page.evaluate(
    () => typeof (window as unknown as { dshPixel?: { fetchFile?: unknown } }).dshPixel?.fetchFile === 'function'
  )
  expect(hasFetchFile).toBe(true)

  const rejected = await page.evaluate(async () => {
    const fn = (window as unknown as { dshPixel: { fetchFile(p: string): Promise<{ ok: boolean; code?: string }> } }).dshPixel.fetchFile
    return fn('/etc/passwd')
  })
  expect(rejected.ok).toBe(false)
  expect(rejected.code).toBe('invalid-path')
})
