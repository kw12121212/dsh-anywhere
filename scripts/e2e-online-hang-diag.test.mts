// e2e 在线会话「卡住时点名」的结构断言（变更 fix-e2e-online-hang-diag；R1 返工后锁新机制）。
// 只读两份 spec 与 playwright.config.ts，不起 Electron、不跑 e2e。
// 背景：英文 locale 在线会话等待型 e2e 偶发挂住（pixel-hud-skin English ⑤、pixel-town-map English），只报通用的
// Test timeout、不点名卡在哪一步。
// 口径（诊断向，R1 订正）：Playwright test.use 的 actionTimeout 对 _electron.launch 建的页面不生效（action 内置默认 30s），
// 须在 launch 之后 app.context().setDefaultTimeout(15_000)；page.evaluate / locator.evaluate / app.close() 都没有「求值超时」
// 选项（locator.evaluate 的 { timeout } 只管等元素、不管求值），统一用本地 bounded 包 15 秒带名超时，close 超时先 SIGKILL 再抛。
// 只改善点名、不保证偶发不再现：不加大任何 test timeout、不改 playwright.config.ts、不改断言与通过条件。
// 文本断言锁不住「是否生效」——行为证据见证据目录 repro/rework/ 的两条探针（等不到的 click 约 15s 点名、bounded 约 2s 点名）。
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const HUD = 'e2e/pixel-hud-skin.spec.ts'
const TOWN = 'e2e/pixel-town-map.spec.ts'
const SPECS: ReadonlyArray<readonly [string, string]> = [
  ['hud', HUD],
  ['town', TOWN]
]
const CONTEXT_TIMEOUT = 'setDefaultTimeout(15_000)'

// Windows 检出可能带 CRLF，读入后统一换行符再比较。
function repoFile(...segments: string[]): string {
  return readFileSync(join(repoRoot, ...segments), 'utf8').replaceAll('\r\n', '\n')
}

/** 从 start 标记起、到其后第一个 end 标记前（找不到 end 则到文末）的源码片段；起始标记缺失即失败。 */
function block(source: string, start: string, end: string, what: string): string {
  const from = source.indexOf(start)
  expect(from, `${what}：找不到起始标记 ${JSON.stringify(start)}`).toBeGreaterThanOrEqual(0)
  const to = source.indexOf(end, from + start.length)
  return source.slice(from, to < 0 ? undefined : to)
}

/** 某条用例的源码片段：从 test('<标题前缀> 起，到下一条用例之前（没有下一条则到文末）。 */
function testCase(source: string, titlePrefix: string, what: string): string {
  return block(source, `test('${titlePrefix}`, '\n  test(', what)
}

/** 某个函数 / 钩子的源码片段：从声明行起，到第一个顶格 `}` 之前。 */
function declaration(source: string, start: string, what: string): string {
  return block(source, start, '\n}\n', what)
}

describe('在线会话 e2e 无超时 await 的诊断向带名超时（fix-e2e-online-hang-diag）', () => {
  it('两 spec 在 electron.launch 后各设 1 处 context 默认超时 15s，bounded / isBoundedTimeout 到位，evaluate 与 close 都被 bounded 包、超时 ?.kill', () => {
    for (const [name, file] of SPECS) {
      const source = repoFile(file)
      expect(source.split(CONTEXT_TIMEOUT).length - 1, `${name}：setDefaultTimeout(15_000) 恰 1 处`).toBe(1)
      expect(source.indexOf(CONTEXT_TIMEOUT), `${name}：setDefaultTimeout 须在 electron.launch( 之后`).toBeGreaterThan(source.indexOf('electron.launch('))
      const bounded = block(source, 'async function bounded', 'function isBoundedTimeout', `${name}：bounded`)
      expect(bounded, `${name}：超时错误带「e2e 步骤超时」前缀与标签`).toContain('e2e 步骤超时')
      expect(bounded, `${name}：被包调用超时后仍在途，须防 unhandled rejection`).toContain('void runPromise.catch(() => {})')
      expect(bounded, `${name}：离开时清定时器`).toContain('clearTimeout(timer)')
      const isTimeout = block(source, 'function isBoundedTimeout', '\n}\n', `${name}：isBoundedTimeout`)
      expect(isTimeout, `${name}：按「e2e 步骤超时」前缀识别`).toContain("startsWith('e2e 步骤超时')")
      expect(source, `${name}：注释写明只改善点名、不保证偶发不再现`).toContain('不保证偶发不再现')
    }

    const hud = repoFile(HUD)
    const launchPixel = declaration(hud, 'async function launchPixel', 'hud：launchPixel')
    expect(launchPixel, 'hud：launch 之后立即 app.context().setDefaultTimeout(15_000)').toContain('app.context().setDefaultTimeout(15_000)')
    expect(launchPixel.indexOf('app.context().setDefaultTimeout(15_000)'), 'hud：setDefaultTimeout 在 electron.launch( 之后').toBeGreaterThan(launchPixel.indexOf('electron.launch('))
    const close = block(hud, 'const close = async (): Promise<void> => {', '\n  let page: Page | undefined', 'hud：session.close')
    expect(close, 'hud：app.close() 用 bounded 包 15 秒带名超时').toContain("bounded('session.close：app.close()', 15_000, () => app.close())")
    expect(close, 'hud：close 超时先 SIGKILL（防空写法）再抛').toContain("app.process()?.kill('SIGKILL')")
    expect(close, 'hud：rmSync 放 finally，超时也不漏清理').toMatch(/finally \{\s*rmSync\(userDataDir/)
    const hudEnglish = testCase(hud, 'English ⑤', 'hud：English ⑤')
    expect(hudEnglish, 'hud：English ⑤ 的 bar.innerText 显式 15s').toContain('bar.innerText({ timeout: 15_000 })')
    expect(hudEnglish, 'hud：English ⑤ 的 bar.evaluate 用 bounded 包 15 秒带名超时（回调原样）').toMatch(/await bounded\('English ⑤：读取顶栏可读名称', 15_000, \(\) => bar\.evaluate\(\(el\) =>/)
    expect(hudEnglish, 'hud：English ⑤ 不得残留无超时的 bar.innerText()').not.toContain('bar.innerText()')

    const town = repoFile(TOWN)
    const shellOnline = declaration(town, 'async function shellOnline', 'town：shellOnline')
    expect(shellOnline, 'town：app = launched 之后 launched.context().setDefaultTimeout(15_000)').toContain('launched.context().setDefaultTimeout(15_000)')
    expect(shellOnline.indexOf('launched.context().setDefaultTimeout(15_000)'), 'town：setDefaultTimeout 在 electron.launch( 与 app = launched 之后').toBeGreaterThan(shellOnline.indexOf('electron.launch('))
    expect(shellOnline.indexOf('launched.context().setDefaultTimeout(15_000)'), 'town：setDefaultTimeout 在 app = launched 之后').toBeGreaterThan(shellOnline.indexOf('app = launched'))
    expect(shellOnline, 'town：shellOnline 的 launched.evaluate 用 bounded 包 15 秒带名超时（回调原样）').toContain("bounded('shellOnline：读取 userData 路径', 15_000, () => launched.evaluate(({ app: a }) => a.getPath('userData')))")
    const afterEach = block(town, 'test.afterEach(async () => {', '\n})\n', 'town：afterEach')
    expect(afterEach, 'town：afterEach 的 app.close() 用 bounded 包 15 秒带名超时').toContain("bounded('afterEach：app.close()', 15_000, async () => { await app?.close() })")
    expect(afterEach, 'town：close 超时先 SIGKILL（防空写法）').toContain("app?.process()?.kill('SIGKILL')")
    expect(afterEach, 'town：先清完（app = null / fake.stop / rmSync）再抛带名错误').toMatch(/app = null[\s\S]*fake\.stop\(\)[\s\S]*rmSync\(userDataDir[\s\S]*throw closeTimeout/)
    const townEnglish = testCase(town, 'English：', 'town：English')
    expect(townEnglish, 'town：English 的 page.evaluate 用 bounded 包 15 秒带名超时').toMatch(/await bounded\('English：读取页面可见文案', 15_000, \(\) => page\.evaluate\(/)
  })

  it('诊断向不改通过条件：不再用对 Electron 无效的 test.use actionTimeout、不关 action 超时、不加 retries、不加大 test timeout，bar.evaluate 不靠 { timeout }，playwright.config.ts 原样', () => {
    for (const [name, file] of SPECS) {
      const source = repoFile(file)
      expect(source, `${name}：test.use 的 actionTimeout 对 Electron 页面不生效，不得保留`).not.toContain('test.use({ actionTimeout')
      expect(source, `${name}：不得残留 actionTimeout: 15_000`).not.toContain('actionTimeout: 15_000')
      expect(source, `${name}：不得关闭 action 超时`).not.toContain('actionTimeout: 0')
      expect(source, `${name}：不得加 retries`).not.toContain('retries:')
    }
    const hud = repoFile(HUD)
    expect(hud.match(/test\.setTimeout\(/g)?.length, 'hud：test.setTimeout 恰 1 处').toBe(1)
    expect(hud, 'hud：用例总预算 120s 原样').toContain('test.setTimeout(120_000)')
    expect(testCase(hud, 'English ⑤', 'hud：English ⑤'), 'hud：bar.evaluate 的 { timeout } 只管等元素、不管求值，不得靠它').not.toMatch(/bar\.evaluate\([^;]*\{ timeout: 15_000 \}/)
    expect(repoFile(TOWN), 'town：不得加 test.setTimeout（沿用 playwright.config.ts 的 60s）').not.toContain('test.setTimeout(')
    const config = repoFile('playwright.config.ts')
    expect(config).toContain('timeout: 60_000,')
    expect(config).toContain('retries: process.env.CI ? 2 : 0,')
  })
})
