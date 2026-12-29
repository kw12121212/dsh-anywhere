// @vitest-environment happy-dom
import { render } from 'preact'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OfficeAboutInfo, OfficeUpdateProgressEvent, OfficeUpdateSourceResult } from '../../main/pixel-channels'
import { SettingsAboutTab, type OfficeUpdateApi } from './SettingsAboutTab'

const flush = (ms = 25): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

let host: HTMLDivElement | null = null
function mount(el: preact.VNode): HTMLDivElement {
  host = document.createElement('div')
  document.body.appendChild(host)
  render(el, host)
  return host
}
afterEach(() => {
  if (host) {
    render(null, host)
    host.remove()
    host = null
  }
})

const byId = (root: HTMLElement, id: string): HTMLElement => {
  const el = root.querySelector(`[data-testid="${id}"]`)
  if (!el) throw new Error(`missing testid ${id}`)
  return el as HTMLElement
}

function makeApi(overrides: Partial<OfficeUpdateApi> = {}): {
  api: OfficeUpdateApi
  emitProgress(ev: OfficeUpdateProgressEvent): void
  installMock: ReturnType<typeof vi.fn>
} {
  let progressListener: ((ev: OfficeUpdateProgressEvent) => void) | null = null
  const installMock = vi.fn(async () => ({ ok: true as const, mode: 'revealed-in-folder' as const }))
  const api: OfficeUpdateApi = {
    officeAboutInfo: vi.fn(async () => ({
      appName: 'DSH Office',
      version: '1.17.0',
      platform: 'linux' as const,
      updateSource: 'https://updates.example.test',
      diagEndpoint: 'https://diag.example.test/'
    })),
    officeSetUpdateSource: vi.fn(async (raw: string) =>
      raw.startsWith('https://')
        ? { ok: true as const, sourceUrl: raw }
        : { ok: false as const, reason: 'https-only' as const }
    ),
    officeCheckUpdate: vi.fn(async () => ({
      ok: true as const,
      status: 'available' as const,
      currentVersion: '1.17.0',
      candidate: {
        key: 'office-linux',
        version: '1.18.0',
        file: 'dsh-office_1.18.0_linux_amd64.AppImage',
        sha256: 'a'.repeat(64),
        size: 1024
      }
    })),
    officeDownloadUpdate: vi.fn(async () => ({
      ok: true as const,
      downloadId: 'dl-1',
      version: '1.18.0',
      file: 'dsh-office_1.18.0_linux_amd64.AppImage',
      sha256: 'a'.repeat(64),
      actionKind: 'linux-appimage-replace' as const
    })),
    officeInstallUpdate: installMock,
    onOfficeUpdateProgress: (l) => {
      progressListener = l
      return { close: () => (progressListener = null) }
    },
    openSettings: vi.fn(async () => {}),
    ...overrides
  }
  return {
    api,
    emitProgress: (ev) => progressListener?.(ev),
    installMock
  }
}

describe('SettingsAboutTab（关于 DSH Office 与自更新）', () => {
  it('展示版本号、校验仅 HTTPS 更新源、展示下载进度，并在安装二次确认框点取消时不调用 officeInstallUpdate', async () => {
    const { api, emitProgress, installMock } = makeApi()
    const root = mount(<SettingsAboutTab lang="zh" api={api} />)
    await flush()

    expect(byId(root, 'about-office-version').textContent).toContain('v1.17.0')

    // 非 HTTPS 更新源被拒
    const input = byId(root, 'about-update-source-input') as HTMLInputElement
    input.value = 'http://insecure.example.test'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await flush()
    byId(root, 'about-update-source-save').click()
    await flush()
    expect(byId(root, 'about-source-error').textContent).toContain('HTTPS')

    // 检查更新 → 下载 → 进度更新 → 校验通过 → 二次确认框点取消绝不触发安装
    byId(root, 'about-check-update-btn').click()
    await flush()
    expect(byId(root, 'about-update-candidate').textContent).toContain('v1.18.0')

    byId(root, 'about-download-btn').click()
    emitProgress({ downloadId: 'dl-1', receivedBytes: 512, totalBytes: 1024, percent: 50, phase: 'downloading' })
    await flush()
    expect(byId(root, 'about-download-progress').textContent).toContain('50%')
    expect(byId(root, 'about-install-btn')).toBeTruthy()

    byId(root, 'about-install-btn').click()
    await flush()
    expect(byId(root, 'about-install-confirm')).toBeTruthy()
    byId(root, 'about-install-cancel').click()
    await flush()
    expect(root.querySelector('[data-testid="about-install-confirm"]')).toBeNull()
    expect(installMock).not.toHaveBeenCalled()
  })

  it('晚到的挂载快照不覆盖用户已输入的更新源：点保存仍提交该地址并显示已保存', async () => {
    // 挂载快照晚到：officeAboutInfo 先挂起，等用户已经输入之后才 resolve（负载下 IPC 变慢时的真实时序）
    let resolveAbout: (v: OfficeAboutInfo) => void = () => {}
    const lateAbout = new Promise<OfficeAboutInfo>((resolve) => {
      resolveAbout = resolve
    })
    const { api } = makeApi({ officeAboutInfo: () => lateAbout })
    const root = mount(<SettingsAboutTab lang="zh" api={api} />)
    const url = 'https://updates.example.test/new'
    const input = byId(root, 'about-update-source-input') as HTMLInputElement
    input.value = url
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await flush()
    expect(input.value).toBe(url)

    // 快照此刻才到，且 updateSource 为 null：它只是初始值，不得盖掉用户已输入的地址
    const base = makeApi()
    const defaultInfo = await base.api.officeAboutInfo()
    resolveAbout({ ...defaultInfo, updateSource: null })
    await flush()
    expect(input.value).toBe(url)

    byId(root, 'about-update-source-save').click()
    await flush()
    expect(api.officeSetUpdateSource).toHaveBeenCalledTimes(1)
    expect(api.officeSetUpdateSource).toHaveBeenCalledWith(url)
    expect(byId(root, 'about-source-status').textContent).toContain('已保存')
  })

  it('已绑定时晚到的快照仍把手工更新源显示为已存源且只读', async () => {
    let resolveAbout: (v: OfficeAboutInfo) => void = () => {}
    const lateAbout = new Promise<OfficeAboutInfo>((resolve) => {
      resolveAbout = resolve
    })
    const { api } = makeApi({ officeAboutInfo: () => lateAbout })
    const root = mount(<SettingsAboutTab lang="zh" api={api} />)
    const input = byId(root, 'about-update-source-input') as HTMLInputElement
    input.value = 'https://updates.example.test/new'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await flush()
    expect(input.value).toBe('https://updates.example.test/new')

    // 快照此刻才到，且已绑定家里电脑：绑定期间输入本来就不能保存，应以快照里的已存源为准（old-settings-while-bound）
    const base = makeApi()
    const defaultInfo = await base.api.officeAboutInfo()
    resolveAbout({ ...defaultInfo, homeBound: true, updateSource: 'https://updates.example.test/saved' })
    await flush()
    expect(input.value).toBe('https://updates.example.test/saved')
    expect(input.readOnly).toBe(true)
  })

  it('清除在途时晚到的快照不把已存源填回输入框，清除完成后显示已清除', async () => {
    // 快照未到、什么都没输就点清除：清除请求在途时快照才到（带着已存源），不得填回输入框
    let resolveAbout: (v: OfficeAboutInfo) => void = () => {}
    let resolveClear: (v: OfficeUpdateSourceResult) => void = () => {}
    const lateAbout = new Promise<OfficeAboutInfo>((resolve) => {
      resolveAbout = resolve
    })
    const pendingClear = new Promise<OfficeUpdateSourceResult>((resolve) => {
      resolveClear = resolve
    })
    const { api } = makeApi({ officeAboutInfo: () => lateAbout, officeSetUpdateSource: vi.fn(() => pendingClear) })
    const root = mount(<SettingsAboutTab lang="zh" api={api} />)
    const input = byId(root, 'about-update-source-input') as HTMLInputElement
    byId(root, 'about-update-source-clear').click()
    await flush()
    expect(api.officeSetUpdateSource).toHaveBeenCalledTimes(1)
    expect(api.officeSetUpdateSource).toHaveBeenCalledWith('')

    const base = makeApi()
    const defaultInfo = await base.api.officeAboutInfo()
    resolveAbout({ ...defaultInfo, updateSource: 'https://updates.example.test/saved' })
    await flush()
    expect(input.value).toBe('')

    resolveClear({ ok: true, sourceUrl: null })
    await flush()
    expect(input.value).toBe('')
    expect(byId(root, 'about-source-status').textContent).toContain('已清除')
  })

  it('sha256 校验失败显示拒绝提示且不渲染安装按钮', async () => {
    const { api } = makeApi({
      officeDownloadUpdate: vi.fn(async () => ({ ok: false as const, code: 'sha256-mismatch' as const }))
    })
    const root = mount(<SettingsAboutTab lang="zh" api={api} />)
    await flush()

    byId(root, 'about-check-update-btn').click()
    await flush()
    byId(root, 'about-download-btn').click()
    await flush()
    expect(byId(root, 'about-update-error').textContent).toContain('sha256')
    expect(root.querySelector('[data-testid="about-install-btn"]')).toBeNull()
  })

  it('English 模式无未本地化中文', async () => {
    const { api } = makeApi()
    const root = mount(<SettingsAboutTab lang="en" api={api} />)
    await flush()

    byId(root, 'about-check-update-btn').click()
    await flush()
    byId(root, 'about-download-btn').click()
    await flush()
    byId(root, 'about-install-btn').click()
    await flush()
    expect(root.textContent).not.toMatch(/[\u4e00-\u9fff]/)
  })

  /** 不抛缺失的查询：断言元素不存在 / 存在时用。 */
  const q = (root: HTMLElement, id: string): HTMLElement | null => root.querySelector(`[data-testid="${id}"]`)

  const CANDIDATE = { version: '1.18.0', file: 'dsh-office_1.18.0_linux_amd64.AppImage', sha256: 'a'.repeat(64), size: 1024 }

  it('重试与等待网络状态可见：自动检查中、第 N 次重试倒计时、等待网络恢复各有状态行；进度条只在下载/校验/重试/等待且已有进度时显示，检查中不显示 0% 进度条', async () => {
    const { api, emitProgress } = makeApi()
    const host = mount(<SettingsAboutTab lang="zh" api={api} />)
    await flush()
    expect(q(host, 'about-update-checking')).toBeNull()
    expect(q(host, 'about-download-progress')).toBeNull()
    emitProgress({ downloadId: '', receivedBytes: 0, totalBytes: null, percent: null, phase: 'checking' })
    await flush()
    expect(q(host, 'about-update-checking')?.textContent).toContain('自动检查')
    expect(q(host, 'about-download-progress')).toBeNull() // 检查中没有进度条
    emitProgress({ downloadId: 'dl-1', receivedBytes: 100, totalBytes: 1024, percent: 9, phase: 'downloading' })
    await flush()
    expect(q(host, 'about-download-progress')).not.toBeNull()
    emitProgress({ downloadId: 'dl-1', receivedBytes: 100, totalBytes: 1024, percent: 9, phase: 'retrying', attempt: 2, nextRetryMs: 4000, code: 'http-5xx' })
    await flush()
    const retrying = q(host, 'about-update-retrying')
    expect(retrying?.textContent).toContain('第 2 次')
    expect(retrying?.textContent).toContain('4 秒')
    expect(q(host, 'about-download-progress')).not.toBeNull() // 重试期间保留已有进度
    emitProgress({ downloadId: 'dl-1', receivedBytes: 100, totalBytes: 1024, percent: 9, phase: 'waiting-network', code: 'network', attempt: 5 })
    await flush()
    expect(q(host, 'about-update-retrying')).toBeNull()
    expect(q(host, 'about-update-waiting-network')?.textContent).toContain('等待网络恢复')
    // English：同样可见且无 CJK
    const en = makeApi()
    const enHost = mount(<SettingsAboutTab lang="en" api={en.api} />)
    await flush()
    en.emitProgress({ downloadId: 'dl-1', receivedBytes: 100, totalBytes: 1024, percent: 9, phase: 'retrying', attempt: 3, nextRetryMs: 8000, code: 'timeout' })
    await flush()
    expect(q(enHost, 'about-update-retrying')?.textContent).toBe('Temporary failure, attempt 3; retrying automatically in 8 s')
    en.emitProgress({ downloadId: 'dl-1', receivedBytes: 100, totalBytes: 1024, percent: 9, phase: 'waiting-network', code: 'network' })
    await flush()
    expect(/[^\x00-\x7f]/.test(q(enHost, 'about-update-waiting-network')?.textContent ?? '')).toBe(false)
  })

  it('自动下载校验通过后显示安装入口：事件路径（available → downloading → verified）与挂载快照路径都能显示已校验可安装，安装仍经二次确认', async () => {
    // ① 事件驱动：设置页开着，主进程自动流程一路推事件
    const { api, emitProgress, installMock } = makeApi()
    const host = mount(<SettingsAboutTab lang="zh" api={api} />)
    await flush()
    expect(q(host, 'about-download-btn')).toBeNull() // 没点检查：初始没有候选卡
    emitProgress({ downloadId: '', receivedBytes: 0, totalBytes: null, percent: null, phase: 'available', candidate: CANDIDATE })
    await flush()
    expect(q(host, 'about-update-candidate')?.textContent).toContain('1.18.0')
    expect(q(host, 'about-download-btn')).not.toBeNull()
    emitProgress({ downloadId: 'dl-auto', receivedBytes: 1024, totalBytes: 1024, percent: 100, phase: 'downloading' })
    await flush()
    emitProgress({ downloadId: 'dl-auto', receivedBytes: 1024, totalBytes: 1024, percent: 100, phase: 'verified', candidate: CANDIDATE, actionKind: 'linux-appimage-replace' })
    await flush()
    expect(q(host, 'about-update-verified')?.textContent).toContain('可安装')
    expect(q(host, 'about-download-progress')).not.toBeNull() // 已校验后保留 100% 完成态的进度条
    expect(installMock).not.toHaveBeenCalled()
    q(host, 'about-install-btn')!.click()
    await flush()
    expect(q(host, 'about-install-confirm')).not.toBeNull() // 二次确认
    expect(installMock).not.toHaveBeenCalled()
    q(host, 'about-install-proceed')!.click()
    await flush()
    expect(installMock).toHaveBeenCalledWith('dl-auto')
    // ② 挂载快照：自动流程在设置页关着时已完成，重开页面从 officeAboutInfo().update 恢复
    const snapshot = makeApi({
      officeAboutInfo: vi.fn(async () => ({
        appName: 'DSH Office',
        version: '1.17.0',
        platform: 'linux' as const,
        updateSource: 'https://updates.example.test',
        diagEndpoint: '',
        update: {
          phase: 'verified' as const,
          candidate: CANDIDATE,
          downloadId: 'dl-snap',
          actionKind: 'linux-appimage-replace' as const,
          receivedBytes: 1024,
          totalBytes: 1024,
          percent: 100,
          attempt: 1,
          nextRetryMs: null
        }
      }))
    })
    const snapHost = mount(<SettingsAboutTab lang="zh" api={snapshot.api} />)
    await flush()
    expect(q(snapHost, 'about-update-verified')?.textContent).toContain('可安装')
    q(snapHost, 'about-install-btn')!.click()
    await flush()
    q(snapHost, 'about-install-proceed')!.click()
    await flush()
    expect(snapshot.installMock).toHaveBeenCalledWith('dl-snap')
    // 进行中的快照：等待网络 + 已有进度 → 状态行与进度条都恢复
    const waiting = makeApi({
      officeAboutInfo: vi.fn(async () => ({
        appName: 'DSH Office',
        version: '1.17.0',
        platform: 'linux' as const,
        updateSource: 'https://updates.example.test',
        diagEndpoint: '',
        update: { phase: 'waiting-network' as const, candidate: CANDIDATE, downloadId: 'dl-w', receivedBytes: 512, totalBytes: 1024, percent: 50, attempt: 5, nextRetryMs: null, code: 'network' as const }
      }))
    })
    const waitHost = mount(<SettingsAboutTab lang="zh" api={waiting.api} />)
    await flush()
    expect(q(waitHost, 'about-update-waiting-network')).not.toBeNull()
    expect(q(waitHost, 'about-download-progress')).not.toBeNull()
  })

  it('等待网络时手动检查与下载按钮可用：waiting-network 是静止态（主进程没有在途下载），手动检查与手动下载（续传）都不能被锁死；检查类重试不锁按钮；检查失败的提示是「检查更新失败」', async () => {
    const { api, emitProgress } = makeApi()
    const host = mount(<SettingsAboutTab lang="zh" api={api} />)
    await flush()
    const disabled = (id: string): boolean => (q(host, id) as HTMLButtonElement).disabled
    // 自动流程：发现候选 → 下载中 → 等待网络（重试耗尽）
    emitProgress({ downloadId: '', receivedBytes: 0, totalBytes: null, percent: null, phase: 'available', candidate: CANDIDATE })
    emitProgress({ downloadId: 'dl-auto', receivedBytes: 512, totalBytes: 1024, percent: 50, phase: 'downloading' })
    await flush()
    expect(disabled('about-download-btn')).toBe(true) // 下载中确实锁着
    expect(disabled('about-check-update-btn')).toBe(true)
    emitProgress({ downloadId: 'dl-auto', receivedBytes: 512, totalBytes: 1024, percent: 50, phase: 'waiting-network', code: 'network', attempt: 5 })
    await flush()
    expect(q(host, 'about-update-waiting-network')).not.toBeNull()
    expect(disabled('about-check-update-btn')).toBe(false)
    expect(disabled('about-download-btn')).toBe(false)
    // 等待网络时点手动下载：照常调用 officeDownloadUpdate（主进程接着部分文件续传）
    q(host, 'about-download-btn')!.click()
    await flush()
    expect(api.officeDownloadUpdate).toHaveBeenCalledTimes(1)

    // 检查类重试（没有 downloadId）不锁手动按钮；下载类重试才锁
    const again = makeApi()
    const host2 = mount(<SettingsAboutTab lang="zh" api={again.api} />)
    await flush()
    const disabled2 = (id: string): boolean => (q(host2, id) as HTMLButtonElement).disabled
    again.emitProgress({ downloadId: '', receivedBytes: 0, totalBytes: null, percent: null, phase: 'retrying', attempt: 2, nextRetryMs: 2000, code: 'http-5xx' })
    await flush()
    expect(q(host2, 'about-update-retrying')).not.toBeNull()
    expect(disabled2('about-check-update-btn')).toBe(false)
    again.emitProgress({ downloadId: 'dl-auto', receivedBytes: 100, totalBytes: 1024, percent: 9, phase: 'retrying', attempt: 2, nextRetryMs: 2000, code: 'network' })
    await flush()
    expect(disabled2('about-check-update-btn')).toBe(true)
    // 检查失败（没有 downloadId）的提示是「检查更新失败」，不是「下载更新失败」
    again.emitProgress({ downloadId: '', receivedBytes: 0, totalBytes: null, percent: null, phase: 'failed', code: 'http-4xx' })
    await flush()
    expect(q(host2, 'about-update-error')?.textContent).toContain('检查更新失败')
  })

  it('快照未到、未输入时点保存不提交空串；快照到达后未绑定未操作时填上已存源且保存仍可用', async () => {
    // 快照未到、用户什么都没输：输入框只是空串，点保存不得把空串发给主进程（主进程把空串当清源）
    let resolveAbout: (v: OfficeAboutInfo) => void = () => {}
    const lateAbout = new Promise<OfficeAboutInfo>((resolve) => {
      resolveAbout = resolve
    })
    const { api } = makeApi({ officeAboutInfo: () => lateAbout })
    const root = mount(<SettingsAboutTab lang="zh" api={api} />)
    const input = byId(root, 'about-update-source-input') as HTMLInputElement
    expect(input.value).toBe('')

    byId(root, 'about-update-source-save').click()
    await flush()
    expect(api.officeSetUpdateSource).not.toHaveBeenCalled()

    // 快照到达：未绑定、用户未操作 → 输入框填上已存源（快照只是初始值，此刻没人跟它抢）
    const base = makeApi()
    const defaultInfo = await base.api.officeAboutInfo()
    resolveAbout({ ...defaultInfo, updateSource: 'https://updates.example.test/saved' })
    await flush()
    expect(input.value).toBe('https://updates.example.test/saved')
    expect(input.readOnly).toBe(false)

    // 之后再点保存：按钮可用，照常提交已存源并显示已保存
    expect((byId(root, 'about-update-source-save') as HTMLButtonElement).disabled).toBe(false)
    byId(root, 'about-update-source-save').click()
    await flush()
    expect(api.officeSetUpdateSource).toHaveBeenCalledTimes(1)
    expect(api.officeSetUpdateSource).toHaveBeenCalledWith('https://updates.example.test/saved')
    expect(byId(root, 'about-source-status').textContent).toContain('已保存')
  })

  it('快照未到、已输入时保存仍提交该地址，晚到快照不覆盖', async () => {
    // 快照未到但用户已经输入：保存照常提交该地址，不被「快照未到」的守卫挡住
    let resolveAbout: (v: OfficeAboutInfo) => void = () => {}
    const lateAbout = new Promise<OfficeAboutInfo>((resolve) => {
      resolveAbout = resolve
    })
    const { api } = makeApi({ officeAboutInfo: () => lateAbout })
    const root = mount(<SettingsAboutTab lang="zh" api={api} />)
    const url = 'https://updates.example.test/new'
    const input = byId(root, 'about-update-source-input') as HTMLInputElement
    input.value = url
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await flush()
    expect(input.value).toBe(url)

    // 快照到达之前点保存：以该地址提交一次并显示已保存
    byId(root, 'about-update-source-save').click()
    await flush()
    expect(api.officeSetUpdateSource).toHaveBeenCalledTimes(1)
    expect(api.officeSetUpdateSource).toHaveBeenCalledWith(url)
    expect(byId(root, 'about-source-status').textContent).toContain('已保存')

    // 晚到的快照（updateSource 为 null）不覆盖用户已输入的地址
    const base = makeApi()
    const defaultInfo = await base.api.officeAboutInfo()
    resolveAbout({ ...defaultInfo, updateSource: null })
    await flush()
    expect(input.value).toBe(url)
  })
})

describe('绑定了家里电脑时的更新源（desktop-home-access）', () => {
  it('手工填写的更新源照样显示但只读，仍可检查更新', async () => {
    const { api } = makeApi()
    const info = await api.officeAboutInfo()
    const root = mount(<SettingsAboutTab lang="zh" api={{ ...api, officeAboutInfo: async () => ({ ...info, homeBound: true }) }} />)
    await flush()
    const input = byId(root, 'about-update-source-input') as HTMLInputElement
    expect([input.readOnly, input.value]).toEqual([true, 'https://updates.example.test'])
    for (const id of ['about-update-source-save', 'about-update-source-clear']) expect((byId(root, id) as HTMLButtonElement).disabled, id).toBe(true)
    expect((byId(root, 'about-check-update-btn') as HTMLButtonElement).disabled).toBe(false)
    expect(byId(root, 'about-home-bound').textContent).toContain('解除绑定后恢复使用')
  })
})
