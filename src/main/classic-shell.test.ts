import { describe, expect, it } from 'vitest'
import { EXPIRED_MARKER } from './session'
import type { Session, WebContentsView } from 'electron'
import type { ConfigLoad } from './config'
import { ClassicShell } from './classic-shell'
import type { ClassicShellHost } from './classic-shell'
import type { CheckIn } from './home/access'
import type { ProbeRequest } from './probe'
import type { LocalState } from './view-state'

// 可控的假 Electron 运行时：记录每次调用，探测由测试决定何时完成。
function fakeRuntime(config: ConfigLoad, opts: { destroyed?: boolean; expiredDoc?: unknown; home?: () => Promise<CheckIn>; now?: () => number } = {}) {
  const log: string[] = []
  const probes: { url: string; respond: () => void; fail: () => void }[] = []
  const localStates: LocalState[] = []
  const loaded: string[] = []
  const attachedHandlers: Record<string, ((...args: unknown[]) => void)[]> = {}
  let destroyed = opts.destroyed ?? false

  const webContents = {
    on(event: string, listener: (...args: unknown[]) => void): void {
      ;(attachedHandlers[event] ??= []).push(listener)
      log.push(`wc.on:${event}`)
    },
    setWindowOpenHandler(): void {
      log.push('wc.on:setWindowOpenHandler')
    },
    loadURL(url: string): Promise<void> {
      loaded.push(url)
      log.push(`wc.loadURL:${url}`)
      return Promise.resolve()
    },
    focus(): void {
      log.push('wc.focus')
    },
    isDestroyed(): boolean {
      return destroyed
    },
    close(): void {
      destroyed = true
      log.push('wc.close')
    },
    navigationHistory: { getAllEntries: () => [], getActiveIndex: () => 0, removeEntryAtIndex: () => {} },
    // 会话过期检测读取远程页正文：测试可注入 401 text/plain 的过期标记
    executeJavaScriptInIsolatedWorld: () => Promise.resolve(opts.expiredDoc ?? null)
  }
  const view = {
    webContents,
    setBounds(bounds: unknown): void {
      log.push(`view.setBounds:${JSON.stringify(bounds)}`)
    }
  }
  const fakeSession = {
    setPermissionRequestHandler(cb: (c: unknown, permission: string, callback: (allow: boolean) => void) => void): void {
      ;(fakeSession as unknown as { _req: unknown })._req = cb
      permissionHandlers.request = cb
    },
    setPermissionCheckHandler(cb: (c: unknown, permission: string) => boolean): void {
      permissionHandlers.check = cb
    }
  }
  const permissionHandlers: { request?: (c: unknown, p: string, cb: (a: boolean) => void) => void; check?: (c: unknown, p: string) => boolean } = {}
  // 权限策略的真正校验走 permissions 白名单：测试里直接调用处理器回调。
  Object.defineProperty(fakeSession, 'requestHandler', { get: () => permissionHandlers.request })
  Object.defineProperty(fakeSession, 'checkHandler', { get: () => permissionHandlers.check })

  const host: ClassicShellHost & { children: WebContentsView[]; closed: () => void } = {
    children: [],
    contentSize: () => [1000, 618],
    addChildView(v): void {
      host.children.push(v)
      log.push('host.addChildView')
    },
    removeChildView(v): void {
      host.children = host.children.filter((x) => x !== v)
      log.push('host.removeChildView')
    },
    focusLocal(): void {
      log.push('host.focusLocal')
    },
    onResize(): void {
      log.push('host.onResize')
    },
    onClosed(cb): void {
      host.closed = cb
      log.push('host.onClosed')
    },
    closed: () => {}
  }

  const shell = new ClassicShell({
    host,
    loadConfig: () => config,
    ...(opts.home === undefined ? {} : { homeCheck: () => opts.home! }),
    ...(opts.now === undefined ? {} : { now: opts.now }),
    fromPartition: (partition) => {
      log.push(`fromPartition:${partition}`)
      return fakeSession as unknown as Session
    },
    createView: () => {
      log.push('createView')
      return view as unknown as WebContentsView
    },
    openExternal: (url) => log.push(`openExternal:${url}`),
    requestFactory: (target) => {
      log.push(`probe:${target}`)
      // 挂起的假请求：测试通过 probes[i].respond() 触发 response，探测 Promise 才完成。
      const listeners: Record<string, (arg: Error) => void> = {}
      const req: ProbeRequest = {
        on(event, listener) {
          listeners[event] = listener
          return req
        },
        abort() {},
        end() {}
      }
      probes.push({
        url: target,
        respond: () => listeners['response']?.(new Error('response')),
        // 探测失败：触发 error 事件（连接被拒），与断网时的真实表现一致
        fail: () => listeners['error']?.(new Error('net::ERR_CONNECTION_REFUSED'))
      })
      return req
    },
    onLocalState: (state) => localStates.push(state)
  })

  return { shell, host, log, probes, localStates, loaded, fakeSession, permissionHandlers, attachedHandlers }
}

const saved: ConfigLoad = { status: 'ok', url: 'https://dsh.example.test/' }

// 等待 open() 内部的异步探测链路跑完（recoverIfLocalFailure 不返回 Promise）
const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

describe('ClassicShell（electron-classic-shell-restore）', () => {
  it('默认不启动：构造后不创建视图、不装权限策略、不探测、不加载远程', () => {
    const r = fakeRuntime(saved)
    expect(r.shell.isStarted).toBe(false)
    expect(r.shell.isDisposed).toBe(false)
    expect(r.shell.currentMode).toBe('idle')
    expect(r.log).toEqual([])
  })

  it('start 后装配权限策略（默认拒绝、仅白名单放行）并挂载导航守卫，但仍不加载远程', () => {
    const r = fakeRuntime(saved)
    r.shell.start()
    expect(r.shell.isStarted).toBe(true)
    expect(r.log).toContain('fromPartition:persist:dsh')
    expect(r.log).toContain('createView')
    expect(r.log).toContain('wc.on:will-navigate')
    expect(r.log).toContain('wc.on:setWindowOpenHandler')
    expect(r.loaded).toEqual([])
    // 权限策略：clipboard-sanitized-write / fullscreen 放行，其余默认拒绝
    let decision: boolean | undefined
    r.permissionHandlers.request?.({}, 'fullscreen', (a) => (decision = a))
    expect(decision).toBe(true)
    decision = undefined
    r.permissionHandlers.request?.({}, 'geolocation', (a) => (decision = a))
    expect(decision).toBe(false)
    expect(r.permissionHandlers.check?.({}, 'clipboard-sanitized-write')).toBe(true)
    expect(r.permissionHandlers.check?.({}, 'notifications')).toBe(false)
    // 重复 start 幂等
    const before = r.log.length
    r.shell.start()
    expect(r.log.length).toBe(before)
  })

  it('open 探测成功后把远程视图加进窗口、铺满并加载干净地址', async () => {
    const r = fakeRuntime(saved)
    r.shell.start()
    const opening = r.shell.open()
    expect(r.localStates).toEqual([{ view: 'connecting' }])
    expect(r.log).toContain('host.focusLocal')
    expect(r.host.children).toHaveLength(0)
    expect(r.probes).toHaveLength(1)
    expect(r.probes[0]?.url).toBe('https://dsh.example.test/')
    r.probes[0]?.respond()
    await opening
    expect(r.host.children).toHaveLength(1)
    expect(r.loaded).toEqual(['https://dsh.example.test/'])
    expect(r.log).toContain('view.setBounds:{"x":0,"y":0,"width":1000,"height":618}')
    expect(r.shell.currentMode).toBe('remote')
    expect(r.shell.showsHarness).toBe(true)
  })

  it('代次丢弃：探测未完成时再次 open，旧探测的晚到结果不再显示远程', async () => {
    const r = fakeRuntime(saved)
    r.shell.start()
    const first = r.shell.open()
    const second = r.shell.open()
    expect(r.probes).toHaveLength(2)
    r.probes[0]?.respond() // 旧代次晚到
    await first
    expect(r.host.children).toHaveLength(0)
    expect(r.loaded).toEqual([])
    r.probes[1]?.respond()
    await second
    expect(r.host.children).toHaveLength(1)
    expect(r.loaded).toEqual(['https://dsh.example.test/'])
  })

  it('openRemote 用原始地址打开一次并建立 harness；loadFailed 后回到本地并移除远程视图', () => {
    const r = fakeRuntime({ status: 'missing' })
    r.shell.start()
    r.shell.openRemote('https://dsh.example.test/?token=abc')
    expect(r.loaded).toEqual(['https://dsh.example.test/?token=abc'])
    expect(r.shell.harnessURL).toBe('https://dsh.example.test/')
    expect(r.shell.showsHarness).toBe(true)
    // 模拟 did-fail-load 主帧网络错误 → 回本地错误态并移除视图
    const failHandlers = r.attachedHandlers['did-fail-load'] ?? []
    const listener = failHandlers[0]
    expect(listener).toBeTypeOf('function')
    listener({}, -102, 'net::ERR_CONNECTION_REFUSED', 'https://dsh.example.test/', true)
    expect(r.host.children).toHaveLength(0)
    expect(r.localStates.at(-1)).toEqual({ view: 'error', url: 'https://dsh.example.test/', reason: 'refused' })
    expect(r.log).toContain('host.focusLocal')
  })

  it('dispose 后再 open / openRemote / 晚到的探测结果均无副作用', async () => {
    const r = fakeRuntime(saved)
    r.shell.start()
    const pending = r.shell.open()
    expect(r.probes).toHaveLength(1)
    r.host.closed()
    expect(r.shell.isDisposed).toBe(true)
    expect(r.log).toContain('wc.close')
    const afterDispose = r.log.length
    r.probes[0]?.respond()
    await pending
    expect(r.host.children).toHaveLength(0)
    expect(r.loaded).toEqual([])
    expect(r.shell.currentMode).toBe('idle')
    expect(r.log.length).toBe(afterDispose)
    await r.shell.open()
    r.shell.openRemote('https://dsh.example.test/?token=x')
    expect(r.log.length).toBe(afterDispose)
    expect(r.shell.currentMode).toBe('idle')
    expect(r.shell.showsHarness).toBe(false)
  })

  it('shouldReloadAfterSettingsSave 按 settings-policy 判定并以控制器 showsHarness 为准', () => {
    const r = fakeRuntime(saved)
    expect(r.shell.showsHarness).toBe(false)
    expect(
      r.shell.shouldReloadAfterSettingsSave({ previous: saved, clean: saved.url, trimmedInput: saved.url, mainShowsHarness: true })
    ).toBe(true)
    expect(
      r.shell.shouldReloadAfterSettingsSave({ previous: saved, clean: 'https://other.example.test/', trimmedInput: 'https://other.example.test/', mainShowsHarness: false })
    ).toBe(true)
    // showsHarness === true 且保存同地址无 token 时不需要重开远程
    r.shell.start()
    r.shell.openRemote(saved.url)
    expect(r.shell.showsHarness).toBe(true)
    expect(
      r.shell.shouldReloadAfterSettingsSave({ previous: saved, clean: saved.url, trimmedInput: saved.url, mainShowsHarness: false })
    ).toBe(false)
  })

  it('classifyOpen 在无 harness 时一律 ignore，有 harness 时按同源判定', () => {
    const r = fakeRuntime(saved)
    expect(r.shell.classifyOpen('https://dsh.example.test/x')).toBe('ignore')
    r.shell.start()
    r.shell.openRemote(saved.url)
    expect(r.shell.classifyOpen('https://dsh.example.test/x')).toBe('stay')
    expect(r.shell.classifyOpen('https://other.example.test/x')).toBe('external')
    expect(r.shell.classifyOpen('javascript:alert(1)')).toBe('ignore')
  })

  it('dispose 在 webContents 已销毁时跳过 close，且视图已显示时先 removeChildView', () => {
    const r = fakeRuntime(saved, { destroyed: true })
    r.shell.start()
    r.shell.openRemote(saved.url)
    expect(r.host.children).toHaveLength(1)
    r.shell.dispose()
    expect(r.host.children).toHaveLength(0)
    expect(r.log).toContain('host.removeChildView')
    expect(r.log).not.toContain('wc.close')
  })

  it('localState 追踪最新 LocalState，进入远程或 dispose 后归零', async () => {
    const r = fakeRuntime(saved)
    expect(r.shell.localState).toBeNull()
    r.shell.start()
    const opening = r.shell.open()
    expect(r.shell.localState).toEqual({ view: 'connecting' })
    r.probes[0]?.respond()
    await opening
    expect(r.shell.localState).toBeNull()
    const failHandlers = r.attachedHandlers['did-fail-load'] ?? []
    failHandlers[0]?.({}, -102, 'net::ERR_CONNECTION_REFUSED', 'https://dsh.example.test/', true)
    expect(r.shell.localState).toEqual({ view: 'error', url: 'https://dsh.example.test/', reason: 'refused' })
    r.shell.dispose()
    expect(r.shell.localState).toBeNull()
  })

  it('联网恢复仅本地错误与连接中触发', async () => {
    // 错误页：探测被拒 → 本地 error；恢复联网后自动重探，可达则重载远程页
    const r = fakeRuntime(saved)
    r.shell.start()
    const opening = r.shell.open()
    r.probes[0]?.fail()
    await opening
    expect(r.shell.currentMode).toBe('local')
    expect(r.shell.localState).toEqual({ view: 'error', url: 'https://dsh.example.test/', reason: 'refused' })
    expect(r.shell.recoverIfLocalFailure()).toBe(true)
    expect(r.probes).toHaveLength(2)
    r.probes[1]?.respond()
    await settled()
    expect(r.loaded).toEqual(['https://dsh.example.test/'])
    expect(r.shell.currentMode).toBe('remote')
    expect(r.shell.localState).toBeNull()

    // 不可达：保持本地错误页，不加载远程页，不改变视图种类
    const u = fakeRuntime(saved)
    u.shell.start()
    const first = u.shell.open()
    u.probes[0]?.fail()
    await first
    const errorsBefore = u.localStates.filter((s) => s.view === 'error').length
    expect(u.shell.recoverIfLocalFailure()).toBe(true)
    expect(u.probes).toHaveLength(2)
    u.probes[1]?.fail()
    await settled()
    expect(u.shell.currentMode).toBe('local')
    expect(u.shell.localState?.view).toBe('error')
    expect(u.localStates.filter((s) => s.view === 'error')).toHaveLength(errorsBefore + 1)
    expect(u.loaded).toEqual([])
    expect(u.host.children).toHaveLength(0)

    // 连接中：探测挂起时恢复联网 → 重新探测，旧代次的晚到结果被丢弃
    const c = fakeRuntime(saved)
    c.shell.start()
    void c.shell.open()
    expect(c.shell.localState).toEqual({ view: 'connecting' })
    expect(c.shell.recoverIfLocalFailure()).toBe(true)
    expect(c.probes).toHaveLength(2)
    c.probes[0]?.respond()
    await settled()
    expect(c.loaded).toEqual([])
    c.probes[1]?.respond()
    await settled()
    expect(c.loaded).toEqual(['https://dsh.example.test/'])
    expect(c.shell.currentMode).toBe('remote')

    // 未启动 / 已销毁：不触发、无副作用
    const idle = fakeRuntime(saved)
    expect(idle.shell.recoverIfLocalFailure()).toBe(false)
    expect(idle.probes).toHaveLength(0)
    expect(idle.log).toEqual([])
    const gone = fakeRuntime(saved)
    gone.shell.start()
    gone.shell.dispose()
    expect(gone.shell.recoverIfLocalFailure()).toBe(false)
    expect(gone.probes).toHaveLength(0)
  })

  it('其他本地视图不被自动重探', async () => {
    // 方案里的 first-run / invalid-config / session-expired 对应现网 LocalState：
    // unconfigured(invalidConfig=false) / unconfigured(invalidConfig=true) / reauth
    // first-run：从未保存地址
    const firstRun = fakeRuntime({ status: 'missing' })
    firstRun.shell.start()
    await firstRun.shell.open()
    expect(firstRun.shell.localState).toEqual({ view: 'unconfigured', invalidConfig: false })
    // invalid-config：地址无效
    const invalid = fakeRuntime({ status: 'invalid' })
    invalid.shell.start()
    await invalid.shell.open()
    expect(invalid.shell.localState).toEqual({ view: 'unconfigured', invalidConfig: true })
    // session-expired：远程页以 401 text/plain 返回过期标记
    const expired = fakeRuntime(saved, { expiredDoc: { contentType: 'text/plain', text: EXPIRED_MARKER } })
    expired.shell.start()
    expired.shell.openRemote('https://dsh.example.test/?token=t')
    ;(expired.attachedHandlers['did-navigate'] ?? [])[0]?.({}, 'https://dsh.example.test/', 401)
    ;(expired.attachedHandlers['did-finish-load'] ?? [])[0]?.()
    await settled()
    expect(expired.shell.localState).toEqual({ view: 'reauth' })

    // 三种视图都不调用 probe / loadURL，视图不变
    for (const r of [firstRun, invalid, expired]) {
      const probesBefore = r.probes.length
      const loadsBefore = r.loaded.length
      const logBefore = r.log.length
      expect(r.shell.recoverIfLocalFailure()).toBe(false)
      await settled()
      expect(r.probes).toHaveLength(probesBefore)
      expect(r.loaded).toHaveLength(loadsBefore)
      expect(r.log).toHaveLength(logBefore)
      expect(r.shell.currentMode).toBe('local')
    }
    expect(firstRun.shell.localState).toEqual({ view: 'unconfigured', invalidConfig: false })
    expect(invalid.shell.localState).toEqual({ view: 'unconfigured', invalidConfig: true })
    expect(expired.shell.localState).toEqual({ view: 'reauth' })
  })

  it('远程页在役不覆盖不强刷', async () => {
    const r = fakeRuntime(saved)
    r.shell.start()
    const opening = r.shell.open()
    r.probes[0]?.respond()
    await opening
    expect(r.shell.currentMode).toBe('remote')
    const logBefore = r.log.length
    expect(r.shell.recoverIfLocalFailure()).toBe(false)
    await settled()
    // 没有再探测、没有再 loadURL、远程视图仍在窗口里
    expect(r.probes).toHaveLength(1)
    expect(r.loaded).toEqual(['https://dsh.example.test/'])
    expect(r.log).toHaveLength(logBefore)
    expect(r.host.children).toHaveLength(1)
    expect(r.shell.currentMode).toBe('remote')
    expect(r.shell.localState).toBeNull()
  })
})

describe('ClassicShell 绑定家里电脑（desktop-home-access）', () => {
  const homeShell = async (first: CheckIn = { kind: 'ready' }) => {
    const state = { result: first, checks: 0, now: 1_000_000 }
    const r = fakeRuntime(saved, {
      home: async () => {
        state.checks += 1
        return state.result
      },
      now: () => state.now
    })
    r.shell.start()
    await r.shell.open()
    return { ...r, state }
  }

  it('用连接前检查代替探测；问题与连不上分别说明', async () => {
    const ready = await homeShell()
    expect([ready.probes.length, ready.state.checks, ready.loaded]).toEqual([0, 1, ['https://dsh.example.test/']])
    const revoked = await homeShell({ kind: 'problem', problem: { kind: 'revoked' } })
    expect(revoked.localStates.at(-1)).toMatchObject({ view: 'home-problem', title: '这台电脑已被吊销' })
    expect(revoked.loaded).toEqual([])
    expect((await homeShell({ kind: 'unreachable', reason: 'timeout' })).localStates.at(-1)).toMatchObject({ view: 'error', reason: 'timeout' })
    expect((await homeShell({ kind: 'unreachable', reason: 'untrusted' })).localStates.at(-1)).toMatchObject({ reason: 'tls' })
  })

  it('页面的请求被拒绝：检查通过就不打扰，被吊销就说明原因', async () => {
    const r = await homeShell()
    await r.shell.homeRefused(false)
    expect([r.state.checks, r.loaded.length, r.shell.showsHarness]).toEqual([2, 1, true])
    r.state.result = { kind: 'problem', problem: { kind: 'revoked' } }
    await Promise.all([r.shell.homeRefused(false), r.shell.homeRefused(false)])
    expect(r.state.checks).toBe(3)
    expect(r.localStates.at(-1)).toMatchObject({ view: 'home-problem' })
    await r.shell.homeRefused(false)
    expect(r.state.checks).toBe(3)
  })

  it('主页面被拒绝：重新登录后重新打开，短时间内又被拒绝就停下', async () => {
    const r = await homeShell()
    await r.shell.homeRefused(true)
    await settled()
    expect(r.loaded).toHaveLength(2)
    r.state.now += 5_000
    await r.shell.homeRefused(true)
    expect(r.localStates.at(-1)).toMatchObject({ view: 'error', reason: 'other' })
    expect(r.loaded).toHaveLength(2)
  })

  it('主页面被拒绝而检查没有连上：显示错误页，网络恢复或重试后重新打开', async () => {
    const r = await homeShell()
    r.state.result = { kind: 'unreachable', reason: 'timeout' }
    await r.shell.homeRefused(true)
    expect([r.shell.showsHarness, r.shell.currentMode]).toEqual([false, 'local'])
    expect(r.localStates.at(-1)).toMatchObject({ view: 'error', reason: 'timeout' })
    r.state.result = { kind: 'ready' }
    expect(r.shell.recoverIfLocalFailure()).toBe(true)
    await settled()
    expect([r.shell.showsHarness, r.loaded.length]).toEqual([true, 2])
    r.state.result = { kind: 'unreachable', reason: 'untrusted' }
    await r.shell.homeRefused(true)
    expect(r.localStates.at(-1)).toMatchObject({ view: 'error', reason: 'tls' })
  })

  it('只是页面里的请求被拒绝而检查没有连上：页面保持不动', async () => {
    const r = await homeShell()
    r.state.result = { kind: 'unreachable', reason: 'timeout' }
    await r.shell.homeRefused(false)
    expect([r.shell.showsHarness, r.loaded.length]).toEqual([true, 1])
  })

  it('检查期间主页面也被拒绝：检查通过后仍会重新打开', async () => {
    const r = await homeShell()
    await Promise.all([r.shell.homeRefused(false), r.shell.homeRefused(true)])
    await settled()
    expect([r.state.checks, r.loaded.length]).toEqual([3, 2])
    // 已经处理过的拒绝不影响下一次
    r.state.now += 60_000
    await r.shell.homeRefused(false)
    await settled()
    expect(r.loaded).toHaveLength(2)
  })

  it('没有绑定时不做检查，会话失效仍显示重新认证页', async () => {
    const r = fakeRuntime(saved)
    r.shell.start()
    const opening = r.shell.open()
    r.probes[0]?.respond()
    await opening
    await r.shell.homeRefused(true)
    expect(r.loaded).toHaveLength(1)
  })
})
