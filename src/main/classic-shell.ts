// 经典外壳控制器：Electron 双模式（经典远程外壳 + 像素办公室）中「经典远程 WebContentsView」的唯一编排入口。
// 本模块是 remote-view / navigator / navigation-policy / permissions / settings-policy / probe 全部恢复模块的静态引用点
// （electron-layout-security/dual-mode-classic-pixel-isolation）。
// 默认启动模式为 classic（用户显式选择 pixel 时按像素办公室启动）：实例被构造但未 start() 前不创建任何远程视图、不发起任何探测或加载。
import { WebContentsView } from 'electron'
import type { Session } from 'electron'
import type { ConfigLoad } from './config'
import { isRemotePermissionAllowed } from './permissions'
import type { CheckIn } from './home/access'
import type { RouteFailure } from './home/routes'
import type { HomeProblem } from './home/types'
import { classifyOpen } from './navigation-policy'
import { Navigator } from './navigator'
import { probe } from './probe'
import type { FailureReason, ProbeRequest, ProbeResult } from './probe'
import { attachRemoteView } from './remote-view'
import { shouldOpenRemoteAfterSettingsSave } from './settings-policy'
import type { SettingsSaveInput } from './settings-policy'
import { SESSION_PARTITION } from './session'
import type { LocalState } from './view-state'
import { createRemoteViewOptions } from './window'

// 控制器宿主窗口与 Electron 能力的最小抽象，便于单测注入。
export interface ClassicShellHost {
  // 内容尺寸，用于把远程视图铺满窗口。
  contentSize(): readonly [number, number]
  addChildView(view: WebContentsView): void
  removeChildView(view: WebContentsView): void
  focusLocal(): void
  onResize(fit: () => void): void
  onClosed(dispose: () => void): void
}

export interface ClassicShellDeps {
  host: ClassicShellHost
  loadConfig(): ConfigLoad
  // 远程视图所用会话分区（persist:dsh），与主进程 DsbotConnection 的 net.request 共享认证 Cookie。
  sessionPartition?: string
  // Electron 运行时对象由装配处（index.ts）注入，控制器本体不直接依赖 electron 运行时，便于单测。
  fromPartition(partition: string): Session
  createView?(): WebContentsView
  openExternal(url: string): void
  // 探测请求工厂：单测注入假的 RequestFactory；运行时由装配处注入 Electron net.request 工厂。
  requestFactory?: (target: string, sessionObj: Session) => ProbeRequest
  // 绑定了家里电脑时返回连接前检查（desktop-home-access），代替普通探测；没有绑定时返回 null。
  homeCheck?(): (() => Promise<CheckIn>) | null
  now?(): number
  // 本地状态通报：经典模式下由本地页面渲染；像素模式下仅记录，不触达像素页。
  onLocalState?(state: LocalState): void
}

// 家里拒绝了主页面时，检查通过后重新打开；这段时间内又被拒绝就不再重开，避免来回刷新。
const HOME_REOPEN_GAP_MS = 30_000

const failureOf = (reason: RouteFailure): FailureReason => (reason === 'untrusted' ? 'tls' : reason)

export type ClassicShellMode = 'idle' | 'remote' | 'local'

// ClassicShell 封装「创建远程 WebContentsView（createRemoteViewOptions）→ attachRemoteView → Navigator.open/openRemote/
// sessionExpired/loadFailed → dispose」生命周期。所有 Electron 对象经构造函数注入；未 start() 前零副作用。
export class ClassicShell {
  private readonly nav: Navigator
  private remote: WebContentsView | null = null
  private remoteShown = false
  private disposed = false
  private started = false
  private mode: ClassicShellMode = 'idle'
  private lastLocalState: LocalState | null = null
  private rechecking = false
  private pageRefused = false
  private homeReopenedAt = Number.NEGATIVE_INFINITY

  constructor(private readonly deps: ClassicShellDeps) {
    this.nav = new Navigator({
      loadConfig: () => this.deps.loadConfig(),
      probe: (url) => this.probeRemote(url),
      showLocal: (state) => this.showLocal(state),
      showRemote: (url) => this.showRemote(url)
    })
  }

  get isStarted(): boolean {
    return this.started
  }

  get isDisposed(): boolean {
    return this.disposed
  }

  get currentMode(): ClassicShellMode {
    return this.mode
  }

  get showsHarness(): boolean {
    return this.nav.showsHarness
  }

  get harnessURL(): string | null {
    return this.nav.harnessURL
  }

  get localState(): LocalState | null {
    return this.lastLocalState
  }

  // start 把控制器接到宿主窗口：安装权限策略、创建（但不加载）远程视图、挂导航守卫，并监听窗口关闭以随窗释放。
  // 像素模式下不会被调用；用户切到经典模式时由模式切换逻辑调用。
  start(): void {
    if (this.disposed || this.started) {
      return
    }
    this.started = true
    const partition = this.deps.sessionPartition ?? SESSION_PARTITION
    const remoteSession = this.deps.fromPartition(partition)
    remoteSession.setPermissionRequestHandler((_contents, permission, callback) => callback(isRemotePermissionAllowed(permission)))
    remoteSession.setPermissionCheckHandler((_contents, permission) => isRemotePermissionAllowed(permission))
    this.remote = this.deps.createView?.() ?? new WebContentsView(createRemoteViewOptions())
    this.deps.host.onResize(() => this.fit())
    attachRemoteView(this.remote.webContents, {
      harnessURL: () => this.nav.harnessURL,
      openExternal: (url) => this.deps.openExternal(url),
      generation: () => this.nav.generationId,
      sessionExpired: (observed) => (this.homeCheck() === null ? this.nav.sessionExpired(observed) : void this.homeRefused(true)),
      loadFailed: (reason) => this.nav.loadFailed(reason)
    })
    this.deps.host.onClosed(() => this.dispose())
  }

  // open 读取配置并探测已保存地址，成功则显示远程视图（Navigator 代次串行化）。
  async open(): Promise<void> {
    if (this.disposed || !this.started) {
      return
    }
    await this.nav.open()
  }

  // openRemote 用原始地址（可能带 token）打开远程视图一次；同源守卫由 attachRemoteView 内的 classifyOpen 保证。
  openRemote(raw: string): void {
    if (this.disposed || !this.started) {
      return
    }
    this.nav.openRemote(raw)
  }

  // recoverIfLocalFailure 联网恢复（electron-offline-first，classic-shell-network-recovery）：经典模式的本地错误页或
  // 「连接中」提示在役时，不等用户点按，走与手动重试同一条路径（重新读配置 → 探测 → 可达则重载远程页，不可达保持本地页）。
  // 首次启动、配置无效、会话过期与远程页在役时直接返回 false：不重探、不覆盖、不强刷、不改变远程页。
  recoverIfLocalFailure(): boolean {
    if (this.disposed || !this.started || this.mode !== 'local') {
      return false
    }
    const view = this.lastLocalState?.view
    if (view !== 'error' && view !== 'connecting') {
      return false
    }
    void this.open()
    return true
  }

  // homeRefused 家里拒绝了远程页面的请求（会话失效或电脑不再受信任）：重新检查一次，需要用户处理就说明原因；
  // 主页面本身打不开时，检查通过就重新打开，没有连上就显示错误页等待重试。同一波拒绝只检查一次。
  async homeRefused(mainPage: boolean): Promise<void> {
    const check = this.homeCheck()
    if (check === null || !this.nav.showsHarness) {
      return
    }
    this.pageRefused ||= mainPage
    if (this.rechecking) {
      return
    }
    this.rechecking = true
    try {
      const observed = this.nav.generationId
      const result = await check()
      if (observed !== this.nav.generationId || !this.nav.showsHarness) {
        return
      }
      if (result.kind === 'problem') {
        this.nav.homeProblem(result.problem)
      } else if (!this.pageRefused) {
        return
      } else if (result.kind === 'unreachable') {
        this.nav.loadFailed(failureOf(result.reason))
      } else {
        const now = this.deps.now?.() ?? Date.now()
        if (now - this.homeReopenedAt < HOME_REOPEN_GAP_MS) {
          this.nav.loadFailed('other')
          return
        }
        this.homeReopenedAt = now
        void this.nav.open()
      }
    } finally {
      this.rechecking = false
      this.pageRefused = false
    }
  }

  // shouldReloadAfterSettingsSave 把 settings-policy 的判定暴露给调用方（设置保存后是否需重开远程）。
  shouldReloadAfterSettingsSave(input: SettingsSaveInput): boolean {
    return shouldOpenRemoteAfterSettingsSave({ ...input, mainShowsHarness: this.showsHarness })
  }

  // classifyOpen 暴露同源导航判定，供宿主在创建视图前预判目标地址去向。
  classifyOpen(target: string): 'stay' | 'external' | 'ignore' {
    const harness = this.nav.harnessURL
    return harness === null ? 'ignore' : classifyOpen(harness, target)
  }

  // dispose 随窗释放：作废 Navigator 代次、销毁远程视图；之后任何调用与晚到的异步结果均无副作用。
  dispose(): void {
    if (this.disposed) {
      return
    }
    this.disposed = true
    this.nav.dispose()
    const view = this.remote
    const wasShown = this.remoteShown
    this.remote = null
    this.remoteShown = false
    this.mode = 'idle'
    this.lastLocalState = null
    if (view !== null) {
      if (wasShown) {
        try {
          this.deps.host.removeChildView(view)
        } catch {
          // 宿主窗口可能正在关闭，忽略移除异常。
        }
      }
      if (typeof view.webContents.isDestroyed !== 'function' || !view.webContents.isDestroyed()) {
        view.webContents.close()
      }
    }
  }

  private fit(): void {
    const view = this.remote
    if (view === null || !this.remoteShown) {
      return
    }
    const [width = 0, height = 0] = this.deps.host.contentSize()
    view.setBounds({ x: 0, y: 0, width, height })
  }

  private showLocal(state: LocalState): void {
    if (this.disposed) {
      return
    }
    const view = this.remote
    if (view !== null && this.remoteShown) {
      this.deps.host.removeChildView(view)
      this.remoteShown = false
    }
    this.mode = 'local'
    this.lastLocalState = state
    this.deps.onLocalState?.(state)
    this.deps.host.focusLocal()
  }

  private showRemote(url: string): void {
    if (this.disposed) {
      return
    }
    const view = this.remote
    if (view === null) {
      return
    }
    if (!this.remoteShown) {
      this.deps.host.addChildView(view)
      this.remoteShown = true
      this.fit()
    }
    view.webContents.loadURL(url).catch(() => {
      // 失败由 did-fail-load 处理。
    })
    this.mode = 'remote'
    this.lastLocalState = null
    view.webContents.focus()
  }

  private homeCheck(): (() => Promise<CheckIn>) | null {
    return this.deps.homeCheck?.() ?? null
  }

  private async probeRemote(url: string): Promise<ProbeResult | { ok: false; problem: HomeProblem }> {
    const check = this.homeCheck()
    if (check !== null) {
      const result = await check()
      if (result.kind === 'problem') {
        return { ok: false, problem: result.problem }
      }
      return result.kind === 'ready' ? { ok: true } : { ok: false, reason: failureOf(result.reason) }
    }
    const factory = this.deps.requestFactory
    if (factory === undefined) {
      return { ok: false, reason: 'other' }
    }
    const partition = this.deps.sessionPartition ?? SESSION_PARTITION
    const remoteSession = this.deps.fromPartition(partition)
    return probe(url, (target) => factory(target, remoteSession))
  }
}
