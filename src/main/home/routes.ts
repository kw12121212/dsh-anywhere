// 在三条路线间选路（home-route-selection）：错开启动，先完成 TLS 身份核对的胜出，之后一直用它，直到它失败或网络变化。
// 用户用 setPreference 固定了路线时只走那一条，失败也不换路（manual-route-choice）。
// 规则与 Android core 的 HomeConnector 一致。拿到连接之后的事（包括 401、403）与选路无关。
import type { Socket } from 'node:net'
import { checkServerIdentity, connect as tlsConnect } from 'node:tls'
import type { PeerCertificate, TLSSocket } from 'node:tls'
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

// 一个目标可走的路线；systemTrustOnTailscale 只对发现、更新、诊断为真，lanLoopback 只对 dsh 为真（见 LAN_LOOPBACK_PORT）。
export interface HomeTarget {
  routes: Route[]
  systemTrustOnTailscale: boolean
  lanLoopback?: boolean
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
  // 局域网地址与同机回环各最多等多久；缺省 LAN_MAIN_BUDGET_MS、LAN_LOOPBACK_BUDGET_MS。
  lanMainBudgetMs?: number
  lanLoopbackBudgetMs?: number
}

export const ROUTE_TIMINGS: RouteTimings = { staggerMs: [800, 1200], stickyGraceMs: 3000, deadlineMs: 12_000 }

// 网关在 WSL、桌面端在同一台 Windows 上时，局域网地址连不到，只有共用的回环能到：dsh 的局域网路线同时试网关的同机入口。
// 那里只有 dsh，准入与局域网入口相同；端口与 tools/dsh-authgw 的 loopbackDirectListen 一致。
export const LAN_LOOPBACK_HOST = '127.0.0.1'
export const LAN_LOOPBACK_PORT = 13085
export const LAN_MAIN_BUDGET_MS = 5_000
export const LAN_LOOPBACK_BUDGET_MS = 5_000

export type Dial = (host: string, port: number) => Socket
// 返回取消函数。
export type SetTimer = (run: () => void, ms: number) => () => void
const realTimer: SetTimer = (run, ms) => {
  const timer = setTimeout(run, ms)
  return () => clearTimeout(timer)
}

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
// omitSni 只给公网中转用：有的网络会按 SNI 重置连接，所以不发主机名，证书仍按 host 核对。
export function secureToHome(
  raw: Socket,
  host: string,
  trust: HomeTrust,
  mode: 'home' | 'system' | 'home-without-device',
  options: { omitSni?: boolean } = {}
): { ready: Promise<TLSSocket>; cancel(): void } {
  const device = mode === 'home' ? trust.device() : null
  const ca = mode === 'system' ? trust.systemRoots : trust.roots
  const socket = tlsConnect({
    socket: raw,
    // 不给 servername 时 Node 不知道该核对哪个主机名，必须自己指定。
    ...(options.omitSni === true ? { checkServerIdentity: (_name: string, cert: PeerCertificate) => checkServerIdentity(host, cert) } : { servername: host }),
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

// tryOnce 拨一次号并核对身份，到 budget 还没有结果就断开、按超时算。won 与 lost 只会有一个被调用，且不会在返回之前；取消之后都不调用。
function tryOnce(
  connect: () => ReturnType<typeof secureToHome>,
  won: (socket: TLSSocket) => void,
  lost: (error: unknown) => void,
  budget?: { ms: number; setTimer: SetTimer }
): () => void {
  let over = false
  let stopBudget = (): void => {}
  let hangUp = (): void => {}
  const end = (): boolean => {
    if (over) return false
    over = true
    stopBudget()
    return true
  }
  const fail = (error: unknown): void => {
    if (!end()) return
    hangUp()
    lost(error)
  }
  try {
    const dialed = connect()
    hangUp = dialed.cancel
    if (budget !== undefined) stopBudget = budget.setTimer(() => fail(Object.assign(new Error('没有及时连上'), { code: 'ETIMEDOUT' })), budget.ms)
    dialed.ready.then((socket) => {
      if (end()) won(socket)
      else socket.destroy()
    }, fail)
  } catch (error) {
    queueMicrotask(() => fail(error))
  }
  return () => {
    if (end()) hangUp()
  }
}

export interface LanAttemptOptions {
  dial: Dial
  // 规范主机名；两个地址都按它核对。
  host: string
  route: Route
  trust: HomeTrust
  mainBudgetMs?: number
  loopbackBudgetMs?: number
  setTimer?: SetTimer
  // 先只试同机回环，局域网地址等 startMain。
  loopbackOnly?: boolean
}

export interface LanAttemptEvents {
  won(socket: TLSSocket): void
  // 两个地址都不成；error 是局域网地址那次的。
  lost(error: unknown): void
  // 同机回环不成，局域网地址还没有结果或还没有试。
  loopbackLost?(): void
}

export interface LanAttempt {
  startMain(): void
  cancel(): void
}

// attemptLan 走一次 dsh 的局域网路线（same-machine-lan-loopback）：同时试局域网地址与同机回环，先核对完身份的胜出。
// 一个地址不成（包括证书不受信任）不影响另一个；各试一次，不重试。实际连接与测速共用。
export function attemptLan(options: LanAttemptOptions, events: LanAttemptEvents): LanAttempt {
  const { dial, host, route, trust, setTimer = realTimer } = options
  const cancels: (() => void)[] = []
  let main: 'waiting' | 'trying' | { error: unknown } = 'waiting'
  let loopbackFailed = false
  const cancel = (): void => cancels.forEach((f) => f())
  const attempt = (address: string, port: number, ms: number, lost: (error: unknown) => void): void => {
    const won = (socket: TLSSocket): void => {
      cancel()
      events.won(socket)
    }
    cancels.push(tryOnce(() => secureToHome(dial(address, port), host, trust, 'home', { omitSni: false }), won, lost, { ms, setTimer }))
  }
  const startMain = (): void => {
    if (main !== 'waiting') return
    main = 'trying'
    attempt(route.host, route.port, options.mainBudgetMs ?? LAN_MAIN_BUDGET_MS, (error) => {
      main = { error }
      if (loopbackFailed) events.lost(error)
    })
  }
  if (options.loopbackOnly !== true) startMain()
  attempt(LAN_LOOPBACK_HOST, LAN_LOOPBACK_PORT, options.loopbackBudgetMs ?? LAN_LOOPBACK_BUDGET_MS, () => {
    loopbackFailed = true
    if (typeof main === 'object') events.lost(main.error)
    else events.loopbackLost?.()
  })
  return { startMain, cancel }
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

  // race 选一次路，只清理自己开始的尝试与计时器；网络或偏好变化不打断它。
  private race(host: string, target: HomeTarget, order: Route[], gaps: readonly number[], fixed: boolean, onSecond: () => void): Promise<{ route: Route; socket: TLSSocket }> {
    return new Promise((resolve, reject) => {
      const waiting = [...order]
      const running = new Map<Route, () => void>()
      const failures: Partial<Record<RouteKind, RouteReason>> = {}
      let untrusted: RouteKind | null = null
      let started = 0
      let done = false
      let stagger: ReturnType<typeof setTimeout> | undefined
      // 自动选路时，同机回环有结果之前别的路线不能胜出：先连上的一条存在 held 里。
      const lan = target.lanLoopback === true ? order.find((r) => r.kind === 'lan') : undefined
      let probing = !fixed && lan !== undefined
      let held: { route: Route; socket: TLSSocket } | null = null
      let lanAttempt: LanAttempt | null = null
      const settle = (finish: () => void): void => {
        done = true
        clearTimeout(stagger)
        clearTimeout(deadline)
        finish()
        for (const cancel of running.values()) cancel()
        lanAttempt?.cancel()
        held?.socket.destroy()
      }
      const win = (route: Route, socket: TLSSocket): void => settle(() => resolve({ route, socket }))
      const fail = (): void => settle(() => reject(new RouteError(failures, untrusted)))
      const deadline = setTimeout(() => {
        for (const route of running.keys()) failures[route.kind] = 'timeout'
        fail()
      }, this.timings.deadlineMs)
      const startNext = (): void => {
        clearTimeout(stagger)
        if (done || untrusted !== null || held !== null) return
        const route = waiting.shift()
        if (route === undefined) return
        const gap = gaps[started] ?? 0
        started += 1
        if (started === 2) onSecond()
        if (waiting.length > 0) stagger = setTimeout(startNext, gap)
        if (route === lan) startLan(route)
        else attempt(route)
      }
      // dropOthers 取消局域网以外的尝试，返回取消了哪些。
      const dropOthers = (): Route[] => {
        const dropped = [...running.keys()].filter((r) => r.kind !== 'lan')
        for (const route of dropped) {
          running.get(route)!()
          running.delete(route)
        }
        return dropped
      }
      const attempt = (route: Route): void => {
        const mode = route.kind === 'tailscale' && target.systemTrustOnTailscale ? 'system' : 'home'
        const won = (socket: TLSSocket): void => {
          running.delete(route)
          if (!probing) return win(route, socket)
          held = { route, socket }
          clearTimeout(stagger)
          // 存着的这条可能在等待时断开，所以被取消的还要排回去。
          waiting.unshift(...dropOthers())
        }
        const connect = (): ReturnType<typeof secureToHome> => secureToHome(this.dial(route.host, route.port), host, this.trust, mode, { omitSni: route.kind === 'relay' })
        running.set(route, tryOnce(connect, won, (error) => failed(route, error)))
      }
      const openLan = (route: Route, loopbackOnly: boolean): LanAttempt =>
        attemptLan(
          { dial: this.dial, host, route, trust: this.trust, mainBudgetMs: this.timings.lanMainBudgetMs, loopbackBudgetMs: this.timings.lanLoopbackBudgetMs, loopbackOnly },
          { won: (socket) => win(route, socket), lost: (error) => failed(route, error), loopbackLost: () => release() }
        )
      const startLan = (route: Route): void => {
        if (lanAttempt === null) lanAttempt = openLan(route, false)
        else lanAttempt.startMain()
        running.set(route, lanAttempt.cancel)
      }
      // release 同机回环没有连上：采用存着的那条，它已经断开就算失败；没有存着的就照常等其余路线。
      const release = (): void => {
        probing = false
        if (held === null) return failIfIdle()
        const { route, socket } = held
        held = null
        if (socket.readyState === 'open') win(route, socket)
        else failed(route, new Error('等待期间断开了'))
      }
      const failIfIdle = (): void => {
        if (running.size === 0 && !probing) fail()
      }
      const failed = (route: Route, error: unknown): void => {
        running.delete(route)
        const failure = classifyRouteError(error)
        failures[route.kind] = failure
        if (route === lan) {
          probing = false
          if (held !== null) return release()
        }
        // 自动选路时，局域网上证书不对是「不在家」；公网路线或用户固定的路线上则是有人冒充，只再等已经开始的局域网尝试。
        if (failure === 'untrusted' && (fixed || route.kind !== 'lan')) {
          untrusted = route.kind
          dropOthers()
        }
        if (untrusted === null && waiting.length > 0) startNext()
        else failIfIdle()
      }
      if (probing && order[0] !== lan) lanAttempt = openLan(lan!, true)
      startNext()
    })
  }
}
