import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DiagnosticsQueue } from './diagnostics-store'
import { DiagnosticsRuntime, type DiagSendOutcome } from './diagnostics-runtime'
import { reportOutcome } from './home/refusal'

// 运行时编排测试：未配置零行为、崩溃同步落盘、错误态同会话去重、
// 发送成功删除/失败保留/4xx 丢弃。发送经注入的假实现，不触网络。

let dir: string | undefined

afterEach(() => {
  if (dir !== undefined) {
    rmSync(dir, { recursive: true, force: true })
    dir = undefined
  }
})

interface Harness {
  runtime: DiagnosticsRuntime
  queue: DiagnosticsQueue
  endpoint: string | null
  sent: string[]
  outcome: DiagSendOutcome | 'throw'
}

function setup(endpoint: string | null = 'https://gamepc.example.ts.net:18790/'): Harness {
  dir = mkdtempSync(join(tmpdir(), 'diag-runtime-'))
  const queue = new DiagnosticsQueue(join(dir, 'queue'))
  const h: Harness = {
    queue,
    endpoint,
    sent: [],
    outcome: 'delivered',
    runtime: undefined as unknown as DiagnosticsRuntime
  }
  const runtime = new DiagnosticsRuntime({
    queue,
    loadEndpoint: () => h.endpoint,
    send: async (ep, body) => {
      h.sent.push(`${ep} ${body}`)
      if (h.outcome === 'throw') {
        throw new Error('network down')
      }
      return h.outcome
    },
    appVersion: '1.2.0',
    device: 'win32/x64',
    osVersion: '10.0'
  })
  h.runtime = runtime
  return h
}

describe('DiagnosticsRuntime 绑定家里电脑（desktop-home-access）', () => {
  it('上报到家里给出的完整地址', async () => {
    const h = setup('https://home.test:18791/api/diagnostics/reports')
    const runtime = new DiagnosticsRuntime({
      queue: h.queue,
      loadEndpoint: () => h.endpoint,
      reportsURL: () => 'https://home.test:18791/api/diagnostics/reports',
      send: async (url) => {
        h.sent.push(url)
        return 'delivered'
      },
      appVersion: '1',
      device: 'x',
      osVersion: '1'
    })
    runtime.recordLoadError('network', 'https://home.test:13080/')
    await runtime.flush()
    expect(h.sent).toEqual(['https://home.test:18791/api/diagnostics/reports'])
  })

  it('换地址后重新发一轮，不并入在途的那一轮', async () => {
    const h = setup('https://a.test')
    const answers: ((o: DiagSendOutcome) => void)[] = []
    const runtime = new DiagnosticsRuntime({
      queue: h.queue,
      loadEndpoint: () => h.endpoint,
      send: (url) => {
        h.sent.push(url)
        return new Promise((resolve) => answers.push(resolve))
      },
      appVersion: '1',
      device: 'x',
      osVersion: '1'
    })
    runtime.recordLoadError('network', 'https://a.test/')
    h.endpoint = 'https://b.test'
    const fresh = runtime.flushFresh()
    answers.shift()!('failed')
    await expect.poll(() => answers.length).toBe(1)
    answers.shift()!('delivered')
    await fresh
    expect(h.sent).toEqual(['https://a.test/api/diagnostics/reports', 'https://b.test/api/diagnostics/reports'])
    expect(h.queue.load()).toHaveLength(0)
  })

  it('家里因证书或限流拒绝时保留，其他 4xx 丢弃；没有绑定时照旧', () => {
    expect([200, 204, 400, 401, 403, 413, 429, 302, 500].map((s) => reportOutcome(s, true))).toEqual([
      'delivered',
      'delivered',
      'rejected',
      'failed',
      'failed',
      'rejected',
      'failed',
      'failed',
      'failed'
    ])
    expect([401, 403, 429, 503].map((s) => reportOutcome(s, false))).toEqual(['rejected', 'rejected', 'rejected', 'failed'])
  })
})

describe('DiagnosticsRuntime', () => {
  it('未配置端点时零行为：不落盘、不发送', () => {
    const h = setup(null)
    h.runtime.reportCrashSync('main', new Error('boom'))
    h.runtime.reportRenderCrash({ type: 'main', reason: 'oom', exitCode: 5 })
    h.runtime.recordLoadError('network', 'https://a.example.test/')
    expect(h.queue.load()).toHaveLength(0)
    return h.runtime.flush().then(() => {
      expect(h.sent).toHaveLength(0)
    })
  })

  it('崩溃类同步落盘且不发网络，flush 后送达并清空队列', async () => {
    const h = setup()
    h.runtime.reportCrashSync('main', new Error('boom https://h.example.test/x?token=secret'))
    expect(h.queue.load()).toHaveLength(1)
    expect(h.sent).toHaveLength(0)
    const queued = h.queue.load()[0]!
    expect(queued.report.kind).toBe('crash')
    expect(queued.report.message).not.toContain('secret')
    expect(queued.report.message).toContain('https://h.example.test/')
    await h.runtime.flush()
    expect(h.sent).toHaveLength(1)
    expect(h.sent[0]).toContain('/api/diagnostics/reports')
    expect(h.queue.load()).toHaveLength(0)
  })

  it('错误态同会话同原因只落盘一份；渲染崩溃独立成报（electron-pixel-connection-error-one-report）', async () => {
    const h = setup()
    h.runtime.recordLoadError('network', 'https://a.example.test/')
    h.runtime.recordLoadError('network', 'https://a.example.test/')
    h.runtime.recordLoadError('auth-expired', 'https://a.example.test/')
    h.runtime.recordLoadError('forbidden-host', 'https://a.example.test/')
    h.runtime.recordLoadError('server-error', 'https://a.example.test/')
    h.runtime.recordLoadError('path-defect', 'https://a.example.test/')
    h.runtime.reportRenderCrash({ type: 'main', reason: 'oom', exitCode: 5 })
    await h.runtime.flush()
    // 5 种真实 FailureReason 各一份 + 主渲染崩溃一份
    const bodies = h.sent.join('')
    expect((bodies.match(/"kind":"error"/g) ?? []).length).toBe(5)
    expect(bodies).toContain('"kind":"crash"')
    expect(h.queue.load()).toHaveLength(0)
  })

  it('网络失败保留队列；4xx 丢弃该批', async () => {
    const h = setup()
    h.runtime.reportCrashSync('main', new Error('a'))
    h.outcome = 'failed'
    await h.runtime.flush()
    expect(h.queue.load()).toHaveLength(1)
    h.outcome = 'throw'
    await h.runtime.flush()
    expect(h.queue.load()).toHaveLength(1)
    h.outcome = 'rejected'
    await h.runtime.flush()
    expect(h.queue.load()).toHaveLength(0)
    expect(h.sent).toHaveLength(3)
  })
})
