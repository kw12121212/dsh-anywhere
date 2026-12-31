// 连接路线测速（home-route-selection/route-speed-test）：每条路线各建一条独立连接，重复读取网关的固定登录页。
// 只读：不经过 HomeConnector，不碰当前连接、路线偏好与会话；结果只在内存里。口径与 Android core 的 HomeSpeedTest 一致。
import { Agent, request as httpRequest } from 'node:http'
import type { TLSSocket } from 'node:tls'
import { attemptLan, byPreference, classifyRouteError, secureToHome } from './routes'
import type { Dial, HomeTrust, Route, SetTimer } from './routes'
import type { RouteKind, SpeedTestFailure, SpeedTestRouteResult, SpeedTestState, SpeedTestSuccess } from './types'

export const SPEED_TEST_PAGE_PATH = '/__gw/login?next=/'
export const SPEED_TEST_K = 12
export const SPEED_TEST_PER_ROUTE_TIMEOUT_MS = 10_000
export const SPEED_TEST_TOTAL_TIMEOUT_MS = 30_000
export const SPEED_TEST_COOLDOWN_MS = 30_000
export const SPEED_TEST_MAX_BODY_BYTES = 65536
const ORDER: readonly RouteKind[] = ['lan', 'relay', 'tailscale']
// 总耗时的下限，避免除以零。
const MIN_ELAPSED_MS = 1
// 网关登录页（tools/dsh-authgw/page.go）里固定的两处，用来确认读到的就是它。
const PAGE_MARKS = ['<form method="post" action="/__gw/login">', 'id="code" name="code"']

export interface SpeedTestTarget {
  host: string
  port: number
  routes: readonly Route[]
}

export interface SpeedTestDeps {
  // 要测的 dsh 路线；没有绑定或没有登记时为 null。
  target(): SpeedTestTarget | null
  dial: Dial
  trust: HomeTrust
  onChange(): void
  // 单调时钟，毫秒。
  now?(): number
  setTimer?: SetTimer
}

interface Run {
  // 断开正在测的连接，取消它的时限。
  stop(): void
}

export class SpeedTestRunner {
  private readonly now: () => number
  private readonly setTimer: SetTimer
  private run: Run | null = null
  private phase: SpeedTestState['phase'] = 'idle'
  private results: SpeedTestRouteResult[] = []
  private cooldownUntil: number | null = null
  private stopCooldown = (): void => {}

  constructor(private readonly deps: SpeedTestDeps) {
    this.now = deps.now ?? (() => performance.now())
    this.setTimer =
      deps.setTimer ??
      ((run, ms) => {
        const timer = setTimeout(run, ms)
        return () => clearTimeout(timer)
      })
  }

  state(): SpeedTestState {
    const good = this.results.filter((r) => r.ok)
    return {
      phase: this.phase,
      results: this.results.map((r) => ({ ...r })),
      fastest: good[0]?.route ?? null,
      fastestTtfb: quickest(good),
      cooldownMs: this.cooldownUntil === null ? 0 : Math.max(0, Math.ceil(this.cooldownUntil - this.now()))
    }
  }

  // start 开始一轮；正在测、还在冷却、没有绑定或没有设备证书时返回 false，不拨号。
  start(): boolean {
    if (this.run !== null || this.state().cooldownMs > 0) return false
    const target = this.deps.target()
    if (target === null || target.routes.length === 0 || this.deps.trust.device() === null) return false
    this.stopCooldown()
    this.cooldownUntil = null
    const run: Run = { stop: () => {} }
    this.run = run
    this.phase = 'running'
    this.results = []
    this.deps.onChange()
    void this.measureAll(run, target).then((results) => {
      if (this.run === run) this.finish('done', results)
    })
    return true
  }

  // cancel 立即断开，已经测到的也不保留；没有在测时什么都不做。
  cancel(): void {
    const run = this.run
    if (run === null) return
    run.stop()
    this.finish('cancelled', [])
  }

  // reset 绑定变化或退出时回到最初，不通知。
  reset(): void {
    const run = this.run
    this.run = null
    this.phase = 'idle'
    this.results = []
    this.cooldownUntil = null
    this.stopCooldown()
    run?.stop()
  }

  private finish(phase: 'done' | 'cancelled', results: SpeedTestRouteResult[]): void {
    this.run = null
    this.phase = phase
    this.results = results
    this.cooldownUntil = this.now() + SPEED_TEST_COOLDOWN_MS
    // 只靠通知更新的界面要知道什么时候可以再测
    this.stopCooldown = this.setTimer(() => {
      this.cooldownUntil = null
      this.deps.onChange()
    }, SPEED_TEST_COOLDOWN_MS)
    this.deps.onChange()
  }

  // measureAll 逐条测，不让路线之间争抢带宽；整轮时间用完后，剩下的都记超时。
  private async measureAll(run: Run, target: SpeedTestTarget): Promise<SpeedTestRouteResult[]> {
    const begun = this.now()
    const results: SpeedTestRouteResult[] = []
    for (const route of byPreference([...target.routes])) {
      const left = SPEED_TEST_TOTAL_TIMEOUT_MS - (this.now() - begun)
      results.push(left > 0 ? await this.measure(run, target, route, Math.min(left, SPEED_TEST_PER_ROUTE_TIMEOUT_MS)) : failed(route, 'timeout'))
      if (this.run !== run) return []
    }
    const good = results.filter((r) => r.ok)
    // 排序是稳定的：速度相同时保持路线顺序
    return [...good.sort((a, b) => b.bytesPerSec - a.bytesPerSec), ...results.filter((r) => !r.ok)]
  }

  private async measure(run: Run, target: SpeedTestTarget, route: Route, limitMs: number): Promise<SpeedTestRouteResult> {
    // 没有设备证书时 secureToHome 会照样握手，所以每次拨号前都要看
    if (this.deps.trust.device() === null) return failed(route, 'other')
    let timedOut = false
    let secured = false
    let close = (): void => {}
    const stopTimer = this.setTimer(() => {
      timedOut = true
      close()
    }, limitMs)
    run.stop = () => {
      stopTimer()
      close()
    }
    try {
      const begun = this.now()
      let attempt: ReturnType<typeof secureToHome>
      if (route.kind === 'lan') attempt = this.secureLan(target, route)
      else {
        const raw = this.deps.dial(route.host, route.port)
        close = () => void raw.destroy()
        // 经 Tailscale 也只认家里的根证书
        attempt = secureToHome(raw, target.host, this.deps.trust, 'home', { omitSni: route.kind === 'relay' })
      }
      close = attempt.cancel
      const socket = await attempt.ready
      secured = true
      const connectMs = Math.round(this.now() - begun)
      return { route: route.kind, ok: true, connectMs, ...(await this.download(socket, target)) }
    } catch (error) {
      return failed(route, timedOut ? 'timeout' : secured ? 'other' : classifyRouteError(error))
    } finally {
      run.stop()
    }
  }

  // secureLan 与实际连接一样，同时试局域网地址与同机回环，测先核对完身份的那条。
  private secureLan(target: SpeedTestTarget, route: Route): ReturnType<typeof secureToHome> {
    let cancel = (): void => {}
    const ready = new Promise<TLSSocket>((resolve, reject) => {
      const attempt = attemptLan(
        { dial: this.deps.dial, host: target.host, route, trust: this.deps.trust, setTimer: this.setTimer },
        {
          won: (socket) => {
            cancel = () => void socket.destroy()
            resolve(socket)
          },
          lost: reject
        }
      )
      cancel = () => {
        attempt.cancel()
        reject(new Error('已取消'))
      }
    })
    return { ready, cancel: () => cancel() }
  }

  // download 在同一条连接上依次读取固定页，读完一次再发下一次。
  private async download(socket: TLSSocket, target: SpeedTestTarget): Promise<Omit<SpeedTestSuccess, 'route' | 'ok' | 'connectMs'>> {
    const agent = new Agent({ keepAlive: true, maxSockets: 1 })
    let used = false
    agent.createConnection = (_options, done) => {
      // 家里中途断开时不能另起连接，这条路线算失败
      if (used) done?.(new Error('家里提前断开了连接'), socket)
      else {
        used = true
        return socket
      }
      return undefined
    }
    try {
      const ttfbs: number[] = []
      let size = 0
      const begun = this.now()
      for (let i = 0; i < SPEED_TEST_K; i++) {
        const { ttfb, bytes } = await this.fetchPage(agent, socket, target)
        if (i > 0 && bytes !== size) throw new Error('各次读到的长度不同')
        size = bytes
        ttfbs.push(ttfb)
      }
      const elapsed = Math.max(this.now() - begun, MIN_ELAPSED_MS)
      return { ttfbMs: Math.round(median(ttfbs)), requests: SPEED_TEST_K, bytesPerResponse: size, bytesPerSec: Math.round((size * SPEED_TEST_K * 1000) / elapsed) }
    } finally {
      agent.destroy()
    }
  }

  private fetchPage(agent: Agent, socket: TLSSocket, { host, port }: SpeedTestTarget): Promise<{ ttfb: number; bytes: number }> {
    return new Promise((resolve, reject) => {
      let first: number | null = null
      const onFirst = (): void => void (first = this.now())
      const fail = (error: Error): void => {
        socket.off('data', onFirst)
        reject(error)
      }
      const sent = this.now()
      const request = httpRequest({ agent, method: 'GET', host, port, path: SPEED_TEST_PAGE_PATH, headers: { Host: `${host}${port === 443 ? '' : `:${port}`}` } })
      socket.once('data', onFirst)
      request.on('error', fail)
      request.on('response', (response) => {
        const chunks: Buffer[] = []
        let bytes = 0
        response.on('data', (chunk: Buffer) => {
          bytes += chunk.length
          if (bytes > SPEED_TEST_MAX_BODY_BYTES) request.destroy(new Error('页面太长'))
          else chunks.push(chunk)
        })
        response.on('error', fail)
        response.on('end', () => {
          const page = Buffer.concat(chunks).toString('utf8')
          const expected = response.statusCode === 200 && /^text\/html\b/i.test(response.headers['content-type'] ?? '') && PAGE_MARKS.every((m) => page.includes(m))
          if (expected && first !== null) resolve({ ttfb: first - sent, bytes })
          else fail(new Error('不是家里的登录页'))
        })
      })
      request.end()
    })
  }
}

const failed = (route: Route, reason: SpeedTestFailure): SpeedTestRouteResult => ({ route: route.kind, ok: false, reason })

// median 次数是偶数，取中间两个的平均。
function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = sorted.length / 2
  return (sorted[middle - 1]! + sorted[middle]!) / 2
}

// quickest 是首字节最快的路线；相同时取路线顺序在前的。
function quickest(good: readonly SpeedTestSuccess[]): RouteKind | null {
  return [...good].sort((a, b) => a.ttfbMs - b.ttfbMs || ORDER.indexOf(a.route) - ORDER.indexOf(b.route))[0]?.route ?? null
}
