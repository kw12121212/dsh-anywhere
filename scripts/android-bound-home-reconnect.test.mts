// 绑定家里电脑后的重连探活接线（BoundHomeReconnect，fix-bound-home-reconnect-loop）。
// 旧入口对网关接口答 404/401 时，DialProbe 会当成可达，外壳随即清零退避、约 1 秒重连一次且不转离线。
// 分类、退避与离线的行为由 android/core 的 BoundHomeReconnectTest 覆盖；这里只锁定 :app 里 JVM 驱动不到的接线。
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = fileURLToPath(new URL('..', import.meta.url))
const shell = readFileSync(join(root, 'android/app/src/main/kotlin/work/keepwriting/dshanywhere/NativeShell.kt'), 'utf8').replaceAll('\r\n', '\n')

/** 从 [start] 到其后第一个 [end] 之间的源码，去掉整行注释。 */
function between(start: string, end: string): string {
  const from = shell.indexOf(start)
  expect(from, `missing ${start}`).toBeGreaterThanOrEqual(0)
  const to = shell.indexOf(end, from + start.length)
  expect(to, `missing ${end}`).toBeGreaterThan(from)
  return shell.slice(from, to).replace(/^\s*(?:\/\/|\*|\/\*).*$/gm, '')
}

const dialer = () => between('probeDialer = work.keepwriting.core.NetworkReconnectCoordinator.ProbeDialer { timeoutMs ->', '\n        isTailnetTarget = ')

describe('绑定家里后的重连探活（BoundHomeReconnect）', () => {
  it('绑定的地址由网关状态决定可达，且先于普通探活返回', () => {
    const body = dialer()
    const bound = body.search(/if \(graph\.home\.handles\(clean\)\) return@ProbeDialer graph\.home\.probe\(timeoutMs\)\n/)
    expect(bound, '绑定分支必须直接采用 graph.home.probe 的结论').toBeGreaterThanOrEqual(0)
    expect(bound).toBeLessThan(body.indexOf('DialProbe.probe('))
  })

  it('绑定的地址不再用「有 HTTP 应答就算可达」的探活', () => {
    const body = dialer()
    expect(body).not.toMatch(/handles\(clean\)\)\s*\{?\s*DialProbe/)
    expect(body, '经 graph.connector 的普通探活只服务于绑定的地址').not.toContain('graph.connector')
  })

  it('没有绑定的地址仍走原来的探活与分类', () => {
    const body = dialer()
    expect(body.match(/DialProbe\.probe\(/g)).toHaveLength(1)
    expect(body).toContain('graph.nativeDial.dial(h, p, timeoutMs)')
    expect(body).toMatch(/DialProbe\.ProbeResult\.Reachable -> \S+ProbeOutcome\.Success/)
    expect(body).toMatch(/ProbeFailure\.Reason\.TLS -> \S+ProbeOutcome\.TlsError/)
  })

  it('探活失败仍经协调器排期与两连败闸转入离线', () => {
    const probe = between('private fun probeOffline(generation: Long) {', '\n    }\n')
    expect(probe).toContain('reconnectCoordinator.onRetryTick()')
    expect(probe).toContain('handleReconnectStep(generation, step)')
    const retry = between('is work.keepwriting.core.NetworkReconnectCoordinator.StepResult.RetryScheduled -> {', 'StepResult.WaitingNetwork -> {')
    expect(retry).toContain('offlineFailureGate.onNetworkFailure() || step.consecutiveFailures >= 2')
    expect(retry).toContain('machine.onUnreachable()')
    expect(retry).toContain('step.delayMs, TimeUnit.MILLISECONDS')
    expect(retry).not.toContain('offlineFailureGate.reset()')
  })
})
