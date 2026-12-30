// 在三条路线间选路（home-route-selection）：错开启动，先完成 TLS 身份核对的胜出，之后一直用它，直到它失败或网络变化。
// 用户用 setPreference 固定了路线时只走那一条，失败也不换路（manual-route-choice）。
// 规则与 Android core 的 HomeConnector 一致。拿到连接之后的事（包括 401、403）与选路无关。
import type { Socket } from 'node:net'
import { connect as tlsConnect } from 'node:tls'
import type { TLSSocket } from 'node:tls'
import { isDeepStrictEqual } from 'node:util'
import type { RouteFailure, RouteKind, RouteReason, RouteStatus, RoutePreference as Preference } from './types'

export type { RouteFailure, RouteKind, RouteStatus }
export type RoutePreference = Preference
const ORDER: readonly RouteKind[] = ['lan', 'relay', 'tailscale']
export const isRouteKind = (value: unknown): value is RouteKind => ORDER.includes(value as RouteKind)
export const isRoutePreference = (value: unknown): value is RoutePreference => value === 'auto' || isRouteKind(value)

export interface Route {
  kind: RouteKind
  host: string
  port: number
}

export const byPreference = (routes: Route[]): Route[] => [...routes].sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind))

// 一个目标可走的路线；systemTrustOnTailscale 只对发现、更新、诊断为真。
export interface HomeTarget {
  routes: Route[]
  systemTrustOnTailscale: boolean
}

// RouteError 表示没有一条路线可用；untrusted 非空表示这条公网路线或用户固定的路线上有人冒充家里。信息里不含任何地址。
export class RouteError extends Error {
  constructor(
    readonly failures: Partial<Record<RouteKind, RouteReason>>,
    readonly untrusted: RouteKind | null = null
  ) {
    super(untrusted !== null ? `路线 ${untrusted} 的证书不受信任` : `没有可用路线 ${JSON.stringify(failures)}`)
  }
}

export interface DeviceCredential {
  key: string
  // 设备证书加签发它的设备 CA，PEM。
  chain: string
}

// HomeTrust 是两种信任：家里根证书（含备用根）加设备证书；或只认系统证书、不出示设备证书。
export interface HomeTrust {
  roots: readonly string[]
  device(): DeviceCredential | null
  // 系统信任的根；缺省用 Node 内置加操作系统的列表，测试时替换。
  systemRoots?: readonly string[]
}

export interface RouteTimings {
  staggerMs: readonly number[]
  stickyGraceMs: number
  deadlineMs: number
}

export const ROUTE_TIMINGS: RouteTimings = { staggerMs: [800, 1200], stickyGraceMs: 3000, deadlineMs: 12_000 }

export type Dial = (host: string, port: number) => Socket

const UNTRUSTED = /^(CERT_|CRL_|UNABLE_TO_|SELF_SIGNED|DEPTH_ZERO|INVALID_|PATH_LENGTH|HOSTNAME|ERROR_IN_CERT|ERR_TLS_CERT)/

export function classifyRouteError(error: unknown): RouteFailure {
  const code = String((error as NodeJS.ErrnoException | null)?.code ?? '')
  if (UNTRUSTED.test(code)) return 'untrusted'
  if (code === 'ETIMEDOUT') return 'timeout'
  if (code === 'ECONNREFUSED') return 'refused'
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'dns'
  return 'other'
}

// secureToHome 在 raw 上与家里握手并核对身份；cancel 立即断开。只协商 http/1.1，从不恢复旧的 TLS 会话。
export function secureToHome(
  raw: Socket,
  host: string,
  trust: HomeTrust,
  mode: 'home' | 'system' | 'home-without-device'
): { ready: Promise<TLSSocket>; cancel(): void } {
  const device = mode === 'home' ? trust.device() : null
  const ca = mode === 'system' ? trust.systemRoots : trust.roots
  const socket = tlsConnect({
    socket: raw,
    servername: host,
    ALPNProtocols: ['http/1.1'],
    minVersion: 'TLSv1.2',
    // 显式核对证书：不指定时 Node 会读 NODE_TLS_REJECT_UNAUTHORIZED，=0 时冒充家里的证书也会被接受。
    rejectUnauthorized: true,
    ...(ca === undefined ? {} : { ca: [...ca] }),
    ...(device === null ? {} : { key: device.key, cert: device.chain })
  })
  const cancel = (): void => {
    socket.destroy()
    raw.destroy()
  }
  const ready = new Promise<TLSSocket>((resolve, reject) => {
    const fail = (error: Error): void => {
      cancel()
      reject(error)
    }
    raw.once('error', fail)
    socket.once('error', fail)
    socket.once('close', () => fail(new Error('连接已关闭')))
    socket.once('secureConnect', () => {
      // 纵深兜底：即使上面的选项被误删或握手期间环境变化，也不把未经核对的连接交给调用方；CERT_ 前缀归为 untrusted。
      if (!socket.authorized) {
        fail(Object.assign(new Error('连接不安全'), { code: 'CERT_REJECTED' }))
        return
      }
      socket.setNoDelay(true)
      resolve(socket)
    })
  })
  // 握手之后的错误由使用者处理；这里兜底，避免无人监听时抛成未捕获异常。
  socket.on('error', () => {})
  raw.on('error', () => {})
  return { ready, cancel }
}

const keyOf = (host: string, port: number): string => `${host.toLowerCase()}:${port}`

export class HomeConnector {
  private generation = 0
  private preference: RoutePreference = 'auto'
  // 之后的连接先单独使用的路线，见 RouteTimings.stickyGraceMs。
  private readonly remembered = new Map<string, RouteKind>()
  private readonly statuses = new Map<string, RouteStatus>()

  constructor(
    private readonly target: (host: string, port: number) => HomeTarget | null,
    private readonly trust: HomeTrust,
    private readonly dial: Dial,
    private readonly timings: RouteTimings = ROUTE_TIMINGS,
    private readonly onStatus: (port: number, status: RouteStatus) => void = () => {}
  ) {}

  status(host: string, port: number): RouteStatus {
    return this.statuses.get(keyOf(host, port)) ?? this.without('idle')
  }

  // knows 表示这个目标归家里管，且有路线可走。
  knows(host: string, port: number): boolean {
    return (this.target(host.toLowerCase(), port)?.routes.length ?? 0) > 0
  }

  // networkChanged 忘掉已选路线，下一次连接重新从局域网比起；用户固定的路线不变。
  networkChanged(): void {
    this.restart()
    for (const key of [...this.statuses.keys()]) this.record(key, this.without('switching'))
  }

  // setPreference 换路线偏好，对下一次连接生效。已经建立的连接不断开，所以已连上时仍显示它走的路线。
  setPreference(preference: RoutePreference): void {
    if (this.preference === preference) return
    this.preference = preference
    this.restart()
    for (const [key, old] of [...this.statuses]) this.record(key, old.phase === 'connected' ? { ...old, preference } : this.without('switching'))
  }

  async open(host: string, port: number): Promise<TLSSocket> {
    const name = host.toLowerCase()
    const target = this.target(name, port)
    if (target === null || target.routes.length === 0) throw new RouteError({})
    const key = keyOf(name, port)
    const startedIn = this.generation
    const preference = this.preference
    const update = (phase: RouteStatus['phase'], route: RouteKind | null, failures: RouteStatus['failures'] = {}): void => {
      if (this.generation !== startedIn) return
      if (phase === 'connected') this.remembered.set(key, route!)
      else if (phase !== 'switching') this.remembered.delete(key)
      const status = { phase, route, preference, failures }
      if (!isDeepStrictEqual(this.statuses.get(key), status)) this.record(key, status)
    }
    const fixed = preference === 'auto' ? null : preference
    const routes = fixed === null ? target.routes : target.routes.filter((r) => r.kind === fixed)
    if (fixed !== null && routes.length === 0) {
      const error = new RouteError({ [fixed]: 'unavailable' })
      update('offline', fixed, error.failures)
      throw error
    }
    const sticky = this.remembered.get(key)
    const chosen = routes.find((r) => r.kind === sticky) ?? null
    const order = [...(chosen === null ? [] : [chosen]), ...routes.filter((r) => r !== chosen)]
    const gaps = chosen === null ? this.timings.staggerMs : [this.timings.stickyGraceMs, ...this.timings.staggerMs]
    if (chosen === null) update('switching', null)
    try {
      const { route, socket } = await this.race(name, target, order, gaps, fixed !== null, () => update('switching', chosen?.kind ?? null))
      update('connected', route.kind)
      return socket
    } catch (error) {
      const { untrusted, failures } = error as RouteError
      update(untrusted !== null ? 'untrusted' : 'offline', fixed, failures)
      throw error
    }
  }

  private without(phase: 'idle' | 'switching'): RouteStatus {
    return { phase, route: null, preference: this.preference, failures: {} }
  }

  // restart 让在途的选路作废，之后重新选；之前开始的连接不得改写之后的选择。
  private restart(): void {
    this.generation += 1
    this.remembered.clear()
  }

  private record(key: string, status: RouteStatus): void {
    this.statuses.set(key, status)
    this.onStatus(Number(key.slice(key.lastIndexOf(':') + 1)), status)
  }

  private race(host: string, target: HomeTarget, order: Route[], gaps: readonly number[], fixed: boolean, onSecond: () => void): Promise<{ route: Route; socket: TLSSocket }> {
    return new Promise((resolve, reject) => {
      const running = new Map<Route, () => void>()
      const failures: Partial<Record<RouteKind, RouteReason>> = {}
      let untrusted: RouteKind | null = null
      let next = 0
      let done = false
      let stagger: ReturnType<typeof setTimeout> | undefined
      const settle = (finish: () => void): void => {
        done = true
        clearTimeout(stagger)
        clearTimeout(deadline)
        finish()
        for (const cancel of running.values()) cancel()
      }
      const fail = (): void => settle(() => reject(new RouteError(failures, untrusted)))
      const deadline = setTimeout(() => {
        for (const route of running.keys()) failures[route.kind] = 'timeout'
        fail()
      }, this.timings.deadlineMs)
      const startNext = (): void => {
        clearTimeout(stagger)
        const route = order[next]
        if (done || untrusted !== null || route === undefined) return
        const gap = gaps[next] ?? 0
        next += 1
        if (next === 2) onSecond()
        const mode = route.kind === 'tailscale' && target.systemTrustOnTailscale ? 'system' : 'home'
        let attempt: ReturnType<typeof secureToHome>
        try {
          attempt = secureToHome(this.dial(route.host, route.port), host, this.trust, mode)
        } catch (error) {
          failed(route, error)
          return
        }
        running.set(route, attempt.cancel)
        attempt.ready.then(
          (socket) => {
            running.delete(route)
            if (done) socket.destroy()
            else settle(() => resolve({ route, socket }))
          },
          (error: unknown) => {
            if (!done && running.delete(route)) failed(route, error)
          }
        )
        if (next < order.length) stagger = setTimeout(startNext, gap)
      }
      const failed = (route: Route, error: unknown): void => {
        const failure = classifyRouteError(error)
        failures[route.kind] = failure
        // 自动选路时，局域网上证书不对是「不在家」；公网路线或用户固定的路线上则是有人冒充，只再等已经开始的局域网尝试。
        if (failure === 'untrusted' && (fixed || route.kind !== 'lan')) {
          untrusted = route.kind
          for (const [other, cancel] of running) {
            if (other.kind !== 'lan') {
              running.delete(other)
              cancel()
            }
          }
        }
        if (untrusted === null && next < order.length) startNext()
        else if (running.size === 0) fail()
      }
      startNext()
    })
  }
}
