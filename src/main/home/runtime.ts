// 把绑定（HomeAccess）、本机转发口与会话分区装在一起，供 index.ts 使用；Electron 对象都由参数传入。
import { BindError, HomeAccess } from './access'
import type { Binding, CheckIn, HomeAccessDeps } from './access'
import { LocalDoor } from './door'
import { EnrollError } from './enroll'
import { BAD_CODE_LINE, NOT_CODE_LINE, ROUTE_NOT_SAVED, ROUTE_NOT_SELECTABLE, bindMessage, routeProblemText, routeText } from './messages'
import { attachDoor, detachDoor, doorLogin, guardHome } from './partition'
import type { PartitionSession, ProxyAuthInfo } from './partition'
import { ConfigError } from './service-config'
import type { RoutePreference, SpeedTestState } from './types'
import type { HomeView, SaveResult } from '../view-state'

export interface HomeRuntimeDeps extends Omit<HomeAccessDeps, 'onBound' | 'onRoute' | 'onSpeedTest' | 'onRenewed'> {
  // 所有会访问家里的会话分区；漏掉任何一个，它的请求就不会带设备证书。
  partitions: readonly PartitionSession[]
  // 显示内容变化：绑定进度、路线、测速、地址时间。
  onView(): void
  // 换了连接方式或地址：重新连接。
  onSwitched(): void
}

export const BOUND_READ_ONLY = '已绑定家里电脑，解除绑定后才能修改。'

export class HomeRuntime {
  private readonly access: HomeAccess
  private readonly sleep: (ms: number) => Promise<void>
  private door: LocalDoor | null = null
  private attaching: Promise<void> | null = null
  private binding: Binding | null = null
  private step: HomeView['step'] = { kind: 'idle' }
  private unbinding = false
  private notice: string | null = null

  constructor(private readonly deps: HomeRuntimeDeps) {
    this.sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
    this.access = new HomeAccess({
      ...deps,
      onBound: async () => {
        await this.attach()
        // 同一个家重新绑定时转发口不变，但 Chromium 保留着用旧证书建立的连接
        await this.dropConnections()
      },
      onRoute: () => deps.onView(),
      onSpeedTest: () => deps.onView(),
      // 之后的连接都出示新证书
      onRenewed: () => void this.dropConnections()
    })
  }

  // start 在创建窗口之前调用：读取绑定，装好转发口。装不好时请求会失败，连接前检查会再试。
  async start(): Promise<void> {
    await this.access.load()
    if (this.bound) await this.attach().catch(() => {})
  }

  get bound(): boolean {
    return this.access.config !== null
  }

  get dshURL(): string | null {
    return this.access.dshURL
  }

  get updatesURL(): string | null {
    return this.access.updatesURL
  }

  get diagnosticsURL(): string | null {
    return this.access.diagnosticsURL
  }

  // serves 表示 url 是绑定的家里的 dsh 地址。
  serves(url: string): boolean {
    const home = this.access.dshURL
    if (home === null) return false
    try {
      return new URL(url).origin === new URL(home).origin
    } catch {
      return false
    }
  }

  async checkIn(): Promise<CheckIn> {
    try {
      await this.attach()
    } catch {
      return { kind: 'unreachable', reason: 'other' }
    }
    const before = this.access.dshURL
    const result = await this.access.checkIn()
    if (this.access.dshURL !== before) void this.dropConnections()
    this.deps.onView()
    return result
  }

  askAgain(): void {
    this.access.askAgain()
  }

  // networkChanged 网络恢复或系统唤醒：断开走旧路线的连接，下一次从局域网选起。
  networkChanged(): void {
    this.access.networkChanged()
    void this.dropConnections()
  }

  // setRoutePreference 只保存路线偏好，对下一次连接生效；不断开当前连接。
  setRoutePreference(preference: RoutePreference): SaveResult {
    if (!this.access.registered) return { ok: false, error: ROUTE_NOT_SELECTABLE }
    try {
      this.access.setRoutePreference(preference)
    } catch {
      return { ok: false, error: ROUTE_NOT_SAVED }
    }
    this.deps.onView()
    return { ok: true }
  }

  // retryNow 用户点了「立即重连」：断开现有连接，按现在的路线偏好重新选路并连接。
  async retryNow(): Promise<void> {
    if (!this.bound) return
    this.access.networkChanged()
    await this.dropConnections()
    this.deps.onSwitched()
  }

  // startSpeedTest 测一轮各条路线；不能开始时返回 false。与连接、路线偏好无关。
  startSpeedTest(): boolean {
    return !this.unbinding && this.access.startSpeedTest()
  }

  cancelSpeedTest(): void {
    this.access.cancelSpeedTest()
  }

  speedTest(): SpeedTestState {
    return this.access.speedTest()
  }

  proxyLogin(info: ProxyAuthInfo): { username: string; password: string } | null {
    return doorLogin(this.door, info)
  }

  view(): HomeView {
    const { config, fetched, route } = this.access
    return {
      available: this.access.available,
      host: config?.host ?? null,
      route: config === null ? '' : routeText(route),
      routePreference: this.access.routePreference,
      routeProblem: routeProblemText(route),
      routeSelectable: this.access.registered,
      speedTest: this.speedTest(),
      fetchedAt: fetched?.atMs ?? null,
      stale: fetched?.stale ?? false,
      step: this.step,
      unbinding: this.unbinding,
      notice: this.notice
    }
  }

  // bind 校验后立即返回，登记在后台进行，进度经 onView 通知。已绑定同一个家、又不含注册码时只更新地址。
  async bind(text: string): Promise<SaveResult> {
    if (this.binding !== null || this.unbinding) return { ok: false, error: '上一次操作还没有结束。' }
    this.notice = null
    let binding: Binding
    try {
      binding = this.access.bind(text)
    } catch (error) {
      if (error instanceof BindError && error.reason === 'no-code' && this.bound) return this.updateAddresses(text)
      return { ok: false, error: messageOf(error) }
    }
    this.binding = binding
    this.show({ kind: 'waiting', fingerprint: null })
    let fingerprint: string | null = null
    const waiting = (step: HomeView['step']): void => {
      if (this.binding === binding) this.show(step)
    }
    const run = binding.run(
      (text) => waiting({ kind: 'waiting', fingerprint: (fingerprint = text) }),
      // 家里作答之后配对码与指纹都不用再核对
      (pairing) => waiting(pairing === null ? { kind: 'waiting', fingerprint: null } : { kind: 'waiting', fingerprint, pairing })
    )
    void run.then(
      () => {
        if (this.binding === binding) this.binding = null
        this.show({ kind: 'idle' })
        this.deps.onSwitched()
      },
      (error: unknown) => {
        if (this.binding !== binding) return
        this.binding = null
        this.show({ kind: 'failed', message: messageOf(error, binding.remote) })
      }
    )
    return { ok: true }
  }

  // cancelBind 停止等待；已经开始保存时不受理。
  cancelBind(): void {
    if (this.binding?.abandon() === false) return
    this.binding = null
    this.show({ kind: 'idle' })
  }

  async unbind(): Promise<void> {
    if (!this.bound || this.unbinding || this.binding !== null) return
    this.unbinding = true
    this.deps.onView()
    try {
      const confirmed = await this.access.unbind(() => this.detach())
      this.notice = confirmed ? '已解除绑定。请在家里电脑上吊销这台电脑。' : '已解除绑定，但没能通知家里。请务必在家里电脑上吊销这台电脑。'
    } finally {
      this.unbinding = false
      this.show({ kind: 'idle' })
    }
    this.deps.onSwitched()
  }

  close(): void {
    this.access.close()
    this.closeDoor()
  }

  private closeDoor(): void {
    this.door?.close()
    this.door = null
  }

  private async updateAddresses(text: string): Promise<SaveResult> {
    try {
      await this.access.updateAddresses(text)
    } catch (error) {
      return { ok: false, error: messageOf(error) }
    }
    this.notice = '地址已更新。'
    await this.dropConnections()
    this.deps.onView()
    this.deps.onSwitched()
    return { ok: true }
  }

  // dropConnections 断开全部现有连接。两头都要断：只断转发口这头，Chromium 可能仍把下一个请求发到已断的连接上。
  private async dropConnections(): Promise<void> {
    if (this.door === null) return
    this.door.drop()
    await Promise.all(this.deps.partitions.map((p) => p.closeAllConnections().catch(() => {})))
  }

  private show(step: HomeView['step']): void {
    this.step = step
    this.deps.onView()
  }

  // attach 给每个分区装上转发口；已经装好且还是同一个家时什么都不做。
  private attach(): Promise<void> {
    const host = this.access.config?.host
    if (host === undefined || (this.door !== null && this.door.host === host)) return Promise.resolve()
    this.attaching ??= (async () => {
      // 先让发往家里的请求一律失败，装好之后才放行
      for (const partition of this.deps.partitions) guardHome(partition, host)
      this.closeDoor()
      const door = new LocalDoor(host, this.access.connector)
      try {
        await door.start()
        for (const partition of this.deps.partitions) await attachDoor(partition, door, this.sleep)
        this.door = door
      } catch (error) {
        door.close()
        throw error
      }
    })().finally(() => (this.attaching = null))
    return this.attaching
  }

  private async detach(): Promise<void> {
    await this.attaching?.catch(() => {})
    this.closeDoor()
    for (const partition of this.deps.partitions) await detachDoor(partition)
  }
}

function messageOf(error: unknown, remote = false): string {
  if (error instanceof BindError || error instanceof EnrollError) return bindMessage(error.reason, remote)
  if (error instanceof ConfigError) return error.category === 'NOT_DSH1' ? NOT_CODE_LINE : BAD_CODE_LINE
  return bindMessage('save-failed')
}
