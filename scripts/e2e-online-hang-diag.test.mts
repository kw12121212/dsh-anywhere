// e2e 在线会话「卡住时点名」的结构断言（变更 fix-e2e-online-hang-diag）。
// 只读两份 spec 与 playwright.config.ts，不起 Electron、不跑 e2e。
// 背景：英文 locale 在线会话等待型 e2e 偶发挂住（pixel-hud-skin English ⑤、pixel-town-map English），只报通用的
// Test timeout、不点名卡在哪一步；Playwright action 默认无超时，page.evaluate / app.close() 也没有 timeout 选项。
// 口径（诊断向）：两 spec `test.use({ actionTimeout: 15_000 })`；page.evaluate 与 app.close() 用本地 bounded 包 15 秒
// 带名超时，close 超时先 SIGKILL 再抛；English 用例的 bar.innerText / bar.evaluate 显式 15s。
// 只改善点名、不保证偶发不再现：不加大任何 test timeout、不改 playwright.config.ts、不改断言与通过条件。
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
const ACTION_TIMEOUT = 'test.use({ actionTimeout: 15_000 })'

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

/** 第一条用例 / 钩子 / describe 的位置：test.use 必须在它之前才对后续用例生效。 */
function firstTestConstruct(source: string): number {
  const marks = ['\ntest.describe(', '\ntest.beforeEach(', '\ntest.afterEach(', '\ntest(']
  const found = marks.map((m) => source.indexOf(m)).filter((i) => i >= 0)
  expect(found.length, '找不到任何 test(...) / describe / 钩子').toBeGreaterThan(0)
  return Math.min(...found)
}

describe('在线会话 e2e 无超时 await 的诊断向带名超时（fix-e2e-online-hang-diag）', () => {
  it('两 spec 统一 actionTimeout 15s、bounded / isBoundedTimeout 到位，close / afterEach 与 English 用例的 15s 标记齐全', () => {
    for (const [name, file] of SPECS) {
      const source = repoFile(file)
      expect(source, `${name}：文件级 actionTimeout`).toContain(ACTION_TIMEOUT)
      expect(source.indexOf(ACTION_TIMEOUT), `${name}：test.use 须在第一条用例 / 钩子之前`).toBeLessThan(firstTestConstruct(source))
      const bounded = block(source, 'async function bounded', 'function isBoundedTimeout', `${name}：bounded`)
      expect(bounded, `${name}：超时错误带「e2e 步骤超时」前缀与标签`).toContain('e2e 步骤超时')
      expect(bounded, `${name}：被包调用超时后仍在途，须防 unhandled rejection`).toContain('void runPromise.catch(() => {})')
      expect(bounded, `${name}：离开时清定时器`).toContain('clearTimeout(timer)')
      const isTimeout = block(source, 'function isBoundedTimeout', '\n}\n', `${name}：isBoundedTimeout`)
      expect(isTimeout, `${name}：按「e2e 步骤超时」前缀识别`).toContain("startsWith('e2e 步骤超时')")
      expect(source, `${name}：注释写明只改善点名、不保证偶发不再现`).toContain('不保证偶发不再现')
    }

    const hud = repoFile(HUD)
    const close = block(hud, 'const close = async (): Promise<void> => {', '\n  let page: Page | undefined', 'hud：session.close')
    expect(close, 'hud：app.close() 用 bounded 包 15 秒带名超时').toContain("bounded('session.close：app.close()', 15_000, () => app.close())")
    expect(close, 'hud：close 超时先 SIGKILL 再抛').toContain("kill('SIGKILL')")
    expect(close, 'hud：rmSync 放 finally，超时也不漏清理').toMatch(/finally \{\s*rmSync\(userDataDir/)
    const hudEnglish = testCase(hud, 'English ⑤', 'hud：English ⑤')
    expect(hudEnglish, 'hud：English ⑤ 的 bar.innerText 显式 15s').toContain('bar.innerText({ timeout: 15_000 })')
    expect(hudEnglish, 'hud：English ⑤ 的 bar.evaluate 显式 15s').toMatch(/bar\.evaluate\([\s\S]*?,\s*undefined,\s*\{ timeout: 15_000 \}\s*\)/)
    expect(hudEnglish, 'hud：English ⑤ 不得残留无超时的 bar.innerText()').not.toContain('bar.innerText()')

    const town = repoFile(TOWN)
    const afterEach = block(town, 'test.afterEach(async () => {', '\n})\n', 'town：afterEach')
    expect(afterEach, 'town：afterEach 的 app.close() 用 bounded 包 15 秒带名超时').toContain("bounded('afterEach：app.close()', 15_000, async () => { await app?.close() })")
    expect(afterEach, 'town：close 超时先 SIGKILL').toContain("kill('SIGKILL')")
    expect(afterEach, 'town：先清完（app = null / fake.stop / rmSync）再抛带名错误').toMatch(/app = null[\s\S]*fake\.stop\(\)[\s\S]*rmSync\(userDataDir[\s\S]*throw closeTimeout/)
    const townEnglish = testCase(town, 'English：', 'town：English')
    expect(townEnglish, 'town：English 的 page.evaluate 用 bounded 包 15 秒带名超时').toMatch(/await bounded\('English[^'\n]*', 15_000, \(\) => page\.evaluate\(/)
  })

  it('诊断向不改通过条件：不关 action 超时、不加 retries、不加大 test timeout，playwright.config.ts 原样', () => {
    for (const [name, file] of SPECS) {
      const source = repoFile(file)
      expect(source, `${name}：不得关闭 action 超时`).not.toContain('actionTimeout: 0')
      expect(source, `${name}：不得加 retries`).not.toContain('retries:')
    }
    const hud = repoFile(HUD)
    expect(hud.match(/test\.setTimeout\(/g)?.length, 'hud：test.setTimeout 恰 1 处').toBe(1)
    expect(hud, 'hud：用例总预算 120s 原样').toContain('test.setTimeout(120_000)')
    expect(repoFile(TOWN), 'town：不得加 test.setTimeout（沿用 playwright.config.ts 的 60s）').not.toContain('test.setTimeout(')
    const config = repoFile('playwright.config.ts')
    expect(config).toContain('timeout: 60_000,')
    expect(config).toContain('retries: process.env.CI ? 2 : 0,')
  })
})
