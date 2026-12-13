// @vitest-environment happy-dom
import { render } from 'preact'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OfficeUpdateProgressEvent } from '../../main/pixel-channels'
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
})
