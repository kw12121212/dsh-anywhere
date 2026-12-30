// 绑定家里电脑之后的全部能力（desktop-home-access），界面与主进程只和它打交道：绑定、连接前检查、按问题分类、解除绑定。
// 没有绑定时一切照旧。不依赖 Electron，系统能力都由参数传入。
import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { writeFileAtomic } from '../config'
import { GatewayError, sendOver } from './http'
import { GatewaySession } from './gateway'
import type { SessionJar } from './gateway'
import { DeviceIdentity } from './identity'
import type { Registration, Staged, Vault } from './identity'
import { HomeDirectory } from './directory'
import { EnrollError, startEnrollment } from './enroll'
import type { Activation, Enrollment } from './enroll'
import { RouteError, isRoutePreference } from './routes'
import type { Dial, HomeTrust, RouteFailure, RouteKind, RoutePreference, RouteStatus, RouteTimings } from './routes'
import { ServiceConfigStore, parseServiceConfig } from './service-config'
import type { ServiceConfig } from './service-config'
import { SpeedTestRunner } from './speed-test'
import type { SpeedTestDeps } from './speed-test'
import type { BindReason, HomeProblem, HomeProblemKind, Pairing, SpeedTestState } from './types'

export class BindError extends Error {
  constructor(readonly reason: BindReason) {
    super(`不能绑定：${reason}`)
  }
}

export type CheckIn = { kind: 'ready' } | { kind: 'problem'; problem: HomeProblem } | { kind: 'unreachable'; reason: RouteFailure }

export interface HomeAccessDeps {
  dir: string
  vault: Vault
  // 内置的家里根证书；为空表示安装包没有内置，绑定功能不可用。
  roots: readonly string[]
  dial: Dial
  jar(host: string): SessionJar
  // 清除这台主机原有的 dsh 会话（旧的 token 方式）。
  clearLegacyCookies(host: string): Promise<void>
  // 新绑定已保存、开始使用之前：在这里装好本机转发口。失败不影响绑定，下次连接前再装。
  onBound?(): Promise<void>
  onRoute?(status: RouteStatus): void
  // 测速开始、结束，或可以再次开始。
  onSpeedTest?(): void
  // 设备证书换新之后。
  onRenewed?(): void
  clock?(): number
  sleep?(ms: number): Promise<void>
  systemRoots?: readonly string[]
  timings?: RouteTimings
  // 测速用的单调时钟与定时器，测试时替换。
  speedTimers?: Pick<SpeedTestDeps, 'now' | 'setTimer'>
}

interface Active {
  config: ServiceConfig
  directory: HomeDirectory
  session: GatewaySession
  jar: SessionJar
}

const PREFERENCE_FILE = 'route-preference'
const HOLD: ReadonlySet<HomeProblemKind> = new Set(['code-rejected', 'throttled'])

export class HomeAccess {
  private readonly store: ServiceConfigStore
  private readonly identity: DeviceIdentity
  private readonly trust: HomeTrust
  private readonly clock: () => number
  private readonly sleep: (ms: number) => Promise<void>
  private readonly preferenceFile: string
  private preference: RoutePreference = 'auto'
  private active: Active | null = null
  // 保存绑定、连接前检查与解除绑定依次进行：不会在解除之后又写入刚登录的会话。
  private flow: Promise<unknown> = Promise.resolve()
  // 动态码不被接受或尝试过多：用户点重试之前不再自动登录。
  private held: HomeProblem | null = null
  private readonly speed: SpeedTestRunner

  constructor(private readonly deps: HomeAccessDeps) {
    this.store = new ServiceConfigStore(deps.dir)
    this.identity = new DeviceIdentity(deps.dir, deps.vault)
    this.preferenceFile = join(deps.dir, PREFERENCE_FILE)
    this.trust = { roots: deps.roots, device: () => this.identity.credential(), ...(deps.systemRoots === undefined ? {} : { systemRoots: deps.systemRoots }) }
    this.clock = deps.clock ?? Date.now
    this.speed = new SpeedTestRunner({
      target: () => (this.registered ? { host: this.active!.config.host, port: this.active!.directory.dshPort, routes: this.active!.directory.dshRoutes } : null),
      dial: deps.dial,
      trust: this.trust,
      onChange: () => deps.onSpeedTest?.(),
      ...deps.speedTimers
    })
    this.sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
  }

  // load 在启动时读取已有的绑定。
  async load(): Promise<void> {
    const config = this.available ? this.store.load() : null
    if (config === null) return
    await this.identity.load()
    this.preference = this.loadPreference()
    this.active = this.open(config)
  }

  get available(): boolean {
    return this.deps.roots.length > 0
  }

  get config(): ServiceConfig | null {
    return this.active?.config ?? null
  }

  // 三个服务的地址；没有绑定时为 null。还没取得过发现内容时用约定的地址。
  get dshURL(): string | null {
    const a = this.active
    return a === null ? null : new URL(a.directory.discovery?.dsh.url ?? `https://${a.config.host}:${a.directory.dshPort}`).href
  }

  get updatesURL(): string | null {
    const a = this.active
    return a === null ? null : (a.directory.discovery?.updates.url ?? `${a.config.origin}/dsh-updates/`)
  }

  get diagnosticsURL(): string | null {
    const a = this.active
    return a === null ? null : (a.directory.discovery?.diagnostics.url ?? `${a.config.origin}/api/diagnostics/reports`)
  }

  get fetched(): { atMs: number; stale: boolean } | null {
    return this.active?.directory.fetched ?? null
  }

  get route(): RouteStatus {
    const a = this.active
    return a === null ? { phase: 'idle', route: null, preference: 'auto', failures: {} } : a.directory.connector.status(a.config.host, a.directory.dshPort)
  }

  // registered 表示已绑定，且本机有家里签发的设备证书。
  get registered(): boolean {
    const host = this.active?.config.host
    return host !== undefined && this.identity.registered(host) !== null
  }

  // routePreference 是用户选的路线偏好；没有选过、文件缺失或内容不认识时为 auto。
  get routePreference(): RoutePreference {
    return this.preference
  }

  // setRoutePreference 保存路线偏好，对下一次连接生效，不断开已有的连接。没有绑定或存不下时抛错，原来的偏好照旧生效。
  setRoutePreference(preference: RoutePreference): void {
    if (this.active === null) throw new Error('没有绑定')
    writeFileAtomic(this.preferenceFile, preference)
    this.preference = preference
    this.active.directory.connector.setPreference(preference)
  }

  // startSpeedTest 测一轮各条 dsh 路线；没有登记、正在测或还在冷却时返回 false。不影响当前连接与路线偏好。
  startSpeedTest(): boolean {
    return this.speed.start()
  }

  cancelSpeedTest(): void {
    this.speed.cancel()
  }

  speedTest(): SpeedTestState {
    return this.speed.state()
  }

  // close 在退出时调用。
  close(): void {
    this.speed.reset()
  }

  // connector 供本机转发口使用；没有绑定时什么都不认。
  readonly connector = {
    knows: (host: string, port: number): boolean => this.active?.directory.connector.knows(host, port) ?? false,
    open: (host: string, port: number) => this.active?.directory.connector.open(host, port) ?? Promise.reject(new RouteError({}))
  }

  networkChanged(): void {
    this.active?.directory.connector.networkChanged()
  }

  // askAgain 用户点了重试：下一次检查可以再次自动登录。
  askAgain(): void {
    this.held = null
  }

  // bind 校验一行文字；不可用时直接抛错，不发起任何连接，也不写文件。
  bind(text: string): Binding {
    const { config, enrollToken, enrollHost } = parseServiceConfig(text)
    if (!this.available) throw new BindError('no-roots')
    if (enrollToken === null) throw new BindError('no-code')
    if (!this.deps.vault.available()) throw new BindError('no-keyring')
    return new Binding(
      enrollHost !== null,
      (onFingerprint, onPairing) =>
        startEnrollment(config, enrollToken, this.trust, this.deps.dial, onFingerprint, enrollHost && { enrollHost, onPairing, sleep: this.sleep }),
      (enrollment, commit) => this.exclusive(() => this.finish(config, enrollment, commit))
    )
  }

  // updateAddresses 家里地址变了：text 是同一个家、不含注册码的一行配置。登记与会话不变。
  updateAddresses(text: string): Promise<void> {
    return this.exclusive(async () => {
      const { config } = parseServiceConfig(text)
      if (config.host !== this.active?.config.host) throw new BindError('other-home')
      try {
        this.store.save(config)
      } catch {
        throw new BindError('save-failed')
      }
      this.switchTo(this.open(config))
    })
  }

  // checkIn 每次连接前调用：刷新发现内容，确认已登录，需要时自动登录，证书到时间就换新。
  checkIn(): Promise<CheckIn> {
    return this.exclusive(async (): Promise<CheckIn> => {
      const a = this.active
      if (a === null) return { kind: 'problem', problem: { kind: 'unknown-device' } }
      if (this.identity.registered(a.config.host) === null) {
        return { kind: 'problem', problem: { kind: this.identity.isLocked(a.config.host) ? 'key-lost' : 'unknown-device' } }
      }
      await a.directory.discover().catch(() => {}) // 取不到就用上次的，或约定的地址
      try {
        const status = await a.session.status()
        if (!status.authenticated) {
          if (this.held !== null) return { kind: 'problem', problem: this.held }
          await a.session.login()
        }
        this.held = null
        if (status.renewDue && !(await this.renewed(a.session))) await a.session.login()
        return { kind: 'ready' }
      } catch (error) {
        return this.judge(error)
      }
    })
  }

  // unbind 清除本机的一切绑定内容；返回家里是否确认了退出。detach 在清除会话之前执行，让分区先停止访问家里。
  unbind(detach: () => Promise<void> = async () => {}): Promise<boolean> {
    return this.exclusive(async () => {
      const a = this.active
      this.speed.reset()
      const confirmed = (await a?.session.logout()) ?? true
      this.switchTo(null)
      this.preference = 'auto'
      this.held = null
      await detach().catch(() => {})
      await a?.jar.clear()
      this.identity.forget()
      this.store.clear()
      rmSync(this.preferenceFile, { force: true })
      HomeDirectory.clear(this.deps.dir)
      GatewaySession.clear(this.deps.dir)
      return confirmed
    })
  }

  // finish 保存登记与一行配置：要么都换新，要么都不变。远程登记还要等家里激活才算数。之后取发现内容并登录，失败不影响绑定。
  private async finish(config: ServiceConfig, enrollment: Enrollment, commit: () => void): Promise<void> {
    const device = await enrollment.result
    if (enrollment.activation === null) await this.replace(config, device, commit)
    else await this.activate(config, device, enrollment.activation, commit)
    this.held = null
    const previous = this.active
    const active = this.open(config)
    this.switchTo(active)
    await this.deps.onBound?.().catch(() => {})
    await previous?.jar.clear().catch(() => {})
    await active.jar.clear().catch(() => {})
    await this.deps.clearLegacyCookies(config.host).catch(() => {})
    await active.directory.discover(true).catch(() => {})
    await active.session.login().catch(() => {})
  }

  // replace 本机登记：家里同意就算完成，直接换上。
  private async replace(config: ServiceConfig, device: Registration, commit: () => void): Promise<void> {
    const old = this.store.load()
    try {
      const write = await this.identity.prepare(device)
      commit()
      this.store.save(config)
      try {
        write()
      } catch (error) {
        if (old === null) this.store.clear()
        else this.store.save(old)
        throw error
      }
    } catch (error) {
      if (error instanceof EnrollError) throw error
      throw new BindError('save-failed')
    }
  }

  // activate 远程登记：先写进文件，家里激活之后才换上，再签收。没有激活时恢复原来的文件；原有登记与会话一直没动过。
  private async activate(config: ServiceConfig, device: Registration, activation: Activation, commit: () => void): Promise<void> {
    const old = this.store.load()
    let staged: Staged | null = null
    try {
      staged = await this.identity.stage(device, commit)
      this.store.save(config)
      await activation.confirm()
    } catch (error) {
      if (staged !== null) this.restore(staged, old)
      device.secret.fill(0)
      // 只可能是 interrupted（写入之前已取消）或 not-confirmed；其余都是没能保存
      throw error instanceof EnrollError ? error : new BindError('save-failed')
    }
    // 家里已经激活：从这里起不再撤回，签收没送到也一样
    this.identity.commit(staged)
    await activation.receipt()
  }

  // restore 分别恢复登记与一行配置，一个失败不影响另一个。
  private restore(staged: Staged, old: ServiceConfig | null): void {
    try {
      this.identity.rollback(staged)
    } catch {
      // 正在使用的仍是原有登记
    }
    try {
      if (old === null) this.store.clear()
      else this.store.save(old)
    } catch {
      // 同上
    }
  }

  // renewed 换新证书，并立即用一次新的，让家里尽快停用旧的；返回会话是否仍有效。
  // 换新失败或之后没有连上都不影响使用，除非因此得知电脑已经不受信任。
  private async renewed(session: GatewaySession): Promise<boolean> {
    try {
      await session.renew()
      this.deps.onRenewed?.()
      return (await session.status()).authenticated
    } catch (error) {
      if (error instanceof GatewayError && error.needsRebinding) throw error
      return !(error instanceof GatewayError && error.code === 'login-required')
    }
  }

  private judge(error: unknown): CheckIn {
    const problem = (kind: HomeProblemKind, more: Omit<HomeProblem, 'kind'> = {}): CheckIn => {
      const p: HomeProblem = { kind, ...more }
      if (HOLD.has(kind)) this.held = p
      return { kind: 'problem', problem: p }
    }
    if (error instanceof GatewayError) {
      switch (error.code) {
        case 'invalid-code':
          return problem('code-rejected')
        case 'throttled':
          return problem('throttled', error.retryAfterSeconds === null ? {} : { retryAfterSeconds: error.retryAfterSeconds })
        case 'device-revoked':
          return problem('revoked')
        case 'device-expired':
          return problem('certificate-expired')
        case 'device-unknown':
          return problem('unknown-device')
        default:
          return { kind: 'unreachable', reason: 'other' }
      }
    }
    if (error instanceof RouteError) {
      if (error.untrusted !== null) return problem('impostor', { route: error.untrusted })
      // 固定的路线不存在时没有拨号，不属于任何一种网络失败；具体说明见 route 的 failures
      const reasons = Object.values(error.failures).filter((r) => r !== 'unavailable')
      return { kind: 'unreachable', reason: reasons.find((r) => r === 'timeout') ?? reasons.find((r) => r !== 'untrusted') ?? 'other' }
    }
    return { kind: 'unreachable', reason: 'other' }
  }

  private loadPreference(): RoutePreference {
    try {
      const saved = readFileSync(this.preferenceFile, 'utf8')
      return isRoutePreference(saved) ? saved : 'auto'
    } catch {
      return 'auto'
    }
  }

  // switchTo 换成另一份绑定，或解除；原来那份的测速结果不再有意义。
  private switchTo(active: Active | null): void {
    this.speed.reset()
    this.active = active
  }

  private open(config: ServiceConfig): Active {
    const directory: HomeDirectory = new HomeDirectory(
      config,
      this.deps.dir,
      this.trust,
      this.deps.dial,
      this.clock,
      (port, status) => {
        if (port === directory.dshPort) this.deps.onRoute?.(status)
      },
      this.deps.timings
    )
    directory.connector.setPreference(this.preference)
    const jar = this.deps.jar(config.host)
    const session = new GatewaySession(
      this.identity,
      config.host,
      this.deps.dir,
      async (method, action, headers, body) => {
        const port = directory.dshPort
        const socket = await directory.connector.open(config.host, port)
        return sendOver(socket, { method, host: config.host, port, path: `/__gw/api/${action}`, headers, ...(body === undefined ? {} : { body }) })
      },
      jar,
      this.clock,
      this.sleep
    )
    return { config, directory, session, jar }
  }

  private exclusive<T>(run: () => Promise<T>): Promise<T> {
    const next = this.flow.then(run)
    this.flow = next.catch(() => {})
    return next
  }
}

// Binding 是一次绑定：run 提交登记、等家里作答、保存并登录；abandon 可在任何时刻调用。remote 表示用的是远程登记码。
export class Binding {
  private enrollment: Enrollment | null = null
  private abandoned = false
  private saving = false

  constructor(
    readonly remote: boolean,
    private readonly enroll: (onFingerprint: (text: string) => void, onPairing: (pairing: Pairing) => void) => Enrollment,
    private readonly save: (enrollment: Enrollment, commit: () => void) => Promise<void>
  ) {}

  // onPairing 只在远程登记时调用：先给出配对码；家里作答之后给 null，配对码不再有用，应立即清除。
  async run(onFingerprint: (text: string) => void, onPairing: (pairing: Pairing | null) => void = () => {}): Promise<void> {
    const enrollment = this.enroll(onFingerprint, onPairing)
    this.enrollment = enrollment
    // 等家里作答期间不占用流程，原有绑定照常使用
    await enrollment.result
    if (this.remote) onPairing(null)
    try {
      await this.save(enrollment, () => {
        if (this.abandoned) throw new EnrollError('interrupted')
        this.saving = true
      })
    } catch (error) {
      this.saving = false
      throw error
    }
  }

  // abandon 停止等待并放弃；开始保存之后不再受理，返回 false。家里若已同意，要在那里吊销这台电脑。
  abandon(): boolean {
    if (this.saving) return false
    this.abandoned = true
    this.enrollment?.cancel()
    return true
  }
}
