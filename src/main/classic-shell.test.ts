import { describe, expect, it } from 'vitest'
import type { Session, WebContentsView } from 'electron'
import type { ConfigLoad } from './config'
import { ClassicShell } from './classic-shell'
import type { ClassicShellHost } from './classic-shell'
import type { ProbeRequest } from './probe'
import type { LocalState } from './view-state'

// 可控的假 Electron 运行时：记录每次调用，探测由测试决定何时完成。
function fakeRuntime(config: ConfigLoad, opts: { destroyed?: boolean } = {}) {
  const log: string[] = []
  const probes: { url: string; respond: () => void }[] = []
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
    executeJavaScriptInIsolatedWorld: () => Promise.resolve(null)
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
      probes.push({ url: target, respond: () => listeners['response']?.(new Error('response')) })
      return req
    },
    onLocalState: (state) => localStates.push(state)
  })

  return { shell, host, log, probes, localStates, loaded, fakeSession, permissionHandlers, attachedHandlers }
}

const saved: ConfigLoad = { status: 'ok', url: 'https://dsh.example.test/' }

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
})
