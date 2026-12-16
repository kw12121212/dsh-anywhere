// 安卓重连前台状态机结构断言（android-reconnect-foreground-deadend）：
// 锁屏/退后台后回前台，协调器前台标志必须与 App 前台状态同步更新，不能只在会被代际检查跳过的
// worker 探测任务里恢复；否则首探失败（如解锁瞬间隧道/网络尚未就绪）后定时重试会被
// onRetryTick 的 DeferredInBackground 早退吞掉，自动重连循环停摆到手动点状态胶囊。
// 前台标志只由主线程的 onForeground()/onBackground() 写入（单一写者）；回前台 worker 的探测走
// onRetryTick()：它在 ioLock 内原子读取 inForeground，退后台即返回 DeferredInBackground（零 I/O、
// 不改写标志），不再调 coordinator.onForeground() 或事后 setForeground(false)（会与主线程形成写-写竞态）。
// Android :app 没有 Compose 单测环境，本测试按项目既有 scripts/*.test.mts 做法锁定端侧结构契约，
// 协调器的后台零探测/前台恢复行为另有 android/core 的 ReconnectForegroundTest 行为测试。
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const appShell = join(repoRoot, 'android/app/src/main/kotlin/work/keepwriting/dshanywhere/NativeShell.kt')
const coreCoordinator = join(repoRoot, 'android/core/src/main/kotlin/work/keepwriting/core/NetworkReconnectCoordinator.kt')
const read = (path: string): string => readFileSync(path, 'utf8').replaceAll('\r\n', '\n')

/** 切出类内方法体（从 4 空格缩进的签名到下一个同级方法签名之前）。 */
function methodBody(src: string, signature: string): string {
  const start = src.indexOf(signature)
  expect(start, `missing ${signature}`).toBeGreaterThanOrEqual(0)
  const rest = src.slice(start + signature.length)
  const next = rest.search(/\n {4}(?:@[^\n]+\n {4})*(?:(?:override|private|internal|public|suspend)\s+)*fun /)
  return next >= 0 ? src.slice(start, start + signature.length + next) : src.slice(start)
}

describe('安卓重连回前台同步（android-reconnect-foreground-deadend）', () => {
  it('onForeground 在提交异步任务前同步恢复协调器前台标志，worker 探测改走 onRetryTick 且不反写前台标志', () => {
    const src = read(appShell)
    const body = methodBody(src, '    fun onForeground() {')
    const setFg = body.indexOf('reconnectCoordinator.setForeground(true)')
    const exec = body.indexOf('executor.execute')
    const worker = body.indexOf('reconnectWorker.execute')
    expect(setFg, 'onForeground 必须调用 reconnectCoordinator.setForeground(true)').toBeGreaterThanOrEqual(0)
    expect(exec, 'missing executor.execute').toBeGreaterThanOrEqual(0)
    expect(setFg, 'setForeground(true) 必须在 executor.execute 之前同步执行').toBeLessThan(exec)
    expect(worker, 'missing reconnectWorker.execute').toBeGreaterThanOrEqual(0)
    expect(setFg, 'setForeground(true) 必须在 reconnectWorker.execute 之前同步执行').toBeLessThan(worker)
    expect(body, '回前台 worker 探测必须走 onRetryTick()').toContain('reconnectCoordinator.onRetryTick()')
    expect(body, '回前台不得再调 coordinator.onForeground()（会与主线程形成前台标志写-写竞态）').not.toContain('reconnectCoordinator.onForeground()')
    expect(body, '回前台不得事后 setForeground(false) 回正（会反写回前台标志）').not.toContain('reconnectCoordinator.setForeground(false)')
  })

  it('onBackground 同步清除协调器前台标志，不再把清除只放在 executor 任务里（避免迟到任务盖掉回前台的恢复）', () => {
    const src = read(appShell)
    const body = methodBody(src, '    fun onBackground() {')
    const setFg = body.indexOf('reconnectCoordinator.setForeground(false)')
    const exec = body.indexOf('executor.execute')
    expect(setFg, 'onBackground 必须调用 reconnectCoordinator.setForeground(false)').toBeGreaterThanOrEqual(0)
    expect(exec, 'missing executor.execute').toBeGreaterThanOrEqual(0)
    expect(setFg, 'setForeground(false) 必须在 executor.execute 之前同步执行').toBeLessThan(exec)
    expect(body).not.toContain('reconnectCoordinator.onBackground()')
  })

  it('协调器提供同步 setForeground，onForeground/onBackground 复用同一标志入口', () => {
    const src = read(coreCoordinator)
    expect(src).toContain('fun setForeground(foreground: Boolean)')
    const onBg = methodBody(src, '    fun onBackground() {')
    expect(onBg).toContain('setForeground(false)')
    const onFg = methodBody(src, '    fun onForeground(): StepResult = synchronized(ioLock) {')
    expect(onFg).toContain('setForeground(true)')
  })
})
