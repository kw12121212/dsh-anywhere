import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import {
  OFFICE_UPDATE_MAX_BYTES,
  OfficeUpdateService,
  createDefaultInstallExecutor,
  isAllowedPixelSender,
  type OfficeHttpRequest,
  type OfficeInstallExecutor,
  type OfficeInstallFs
} from './office-update-ipc'

const sha256 = (data: Buffer | string): string => createHash('sha256').update(data).digest('hex')

interface FakeRoute {
  status: number
  body: Buffer
  headers?: Record<string, string>
}

class FakeNet {
  readonly routes = new Map<string, FakeRoute>()
  readonly requests: { url: string; headers: Record<string, string> }[] = []

  route(url: string, body: Buffer | string, status = 200, headers?: Record<string, string>): void {
    this.routes.set(url, { status, body: Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8'), headers })
  }

  redirect(url: string, location: string, status = 302): void {
    this.routes.set(url, { status, body: Buffer.alloc(0), headers: { Location: location } })
  }

  factory(): (options: { method: 'GET'; url: string }) => OfficeHttpRequest {
    return ({ url }) => {
      const headers: Record<string, string> = {}
      this.requests.push({ url, headers })
      let onResponse: ((res: unknown) => void) | null = null
      let onError: ((err: Error) => void) | null = null
      let aborted = false
      const req: OfficeHttpRequest = {
        setHeader: (name, value) => {
          headers[name] = value
        },
        on: ((event: 'response' | 'error', listener: (arg: unknown) => void) => {
          if (event === 'response') onResponse = listener
          if (event === 'error') onError = listener as (err: Error) => void
        }) as OfficeHttpRequest['on'],
        abort: () => {
          aborted = true
        },
        end: () => {
          queueMicrotask(() => {
            if (aborted) return
            const route = this.routes.get(url)
            if (!route) {
              onError?.(new Error('not found'))
              return
            }
            const resListeners: Record<string, (arg?: unknown) => void> = {}
            const res = {
              statusCode: route.status,
              headers: route.headers ?? {},
              on: (ev: string, l: (arg?: unknown) => void) => {
                resListeners[ev] = l
              }
            }
            onResponse?.(res)
            if (aborted) return
            if (route.status >= 200 && route.status < 300 && route.body.length > 0) {
              resListeners['data']?.(route.body)
            }
            if (!aborted) {
              resListeners['end']?.()
            }
          })
        }
      }
      return req
    }
  }
}

const tempRoots: string[] = []
function makeWorkDir(): { userDataDir: string; tempDir: string } {
  const root = mkdtempSync(join(tmpdir(), 'office-update-ipc-test-'))
  tempRoots.push(root)
  return { userDataDir: join(root, 'userData'), tempDir: join(root, 'tmp') }
}

afterEach(() => {
  while (tempRoots.length > 0) {
    rmSync(tempRoots.pop()!, { recursive: true, force: true })
  }
})

const GOOD_FILE = 'dsh-office_1.18.0_linux_amd64.AppImage'
const GOOD_BODY = Buffer.from('fake-appimage-binary-payload-v1.18.0')

describe('OfficeUpdateService（独立更新源、零 cookie、sha256 与单次安装）', () => {
  it('正式环境仅允许 HTTPS 更新源，支持保存与清除；请求不带 Cookie/Authorization', async () => {
    const { userDataDir, tempDir } = makeWorkDir()
    const net = new FakeNet()
    const service = new OfficeUpdateService({
      appName: 'DSH Office',
      version: '1.17.0',
      platform: 'linux',
      userDataDir,
      tempDir,
      allowHttpLoopback: false,
      getDiagEndpoint: () => 'https://diag.example.test/',
      requestFactory: net.factory(),
      installExecutor: async () => ({ ok: true, mode: 'revealed-in-folder' })
    })

    expect(service.setUpdateSource('http://127.0.0.1:8080')).toEqual({ ok: false, reason: 'https-only' })
    expect(service.setUpdateSource('https://u:p@updates.example.test')).toEqual({ ok: false, reason: 'has-credentials' })
    expect(service.setUpdateSource('https://updates.example.test/')).toEqual({
      ok: true,
      sourceUrl: 'https://updates.example.test'
    })
    expect(service.aboutInfo()).toMatchObject({
      appName: 'DSH Office',
      version: '1.17.0',
      platform: 'linux',
      updateSource: 'https://updates.example.test',
      diagEndpoint: 'https://diag.example.test/'
    })

    net.route(
      'https://updates.example.test/latest.json',
      JSON.stringify({
        'office-linux': { version: '1.18.0', file: GOOD_FILE, sha256: sha256(GOOD_BODY), size: GOOD_BODY.length }
      })
    )
    const checked = await service.checkUpdate()
    expect(checked).toMatchObject({ ok: true, status: 'available', candidate: { version: '1.18.0', file: GOOD_FILE } })
    expect(net.requests[0]?.headers['Cookie']).toBeUndefined()
    expect(net.requests[0]?.headers['Authorization']).toBeUndefined()

    expect(service.setUpdateSource('')).toEqual({ ok: true, sourceUrl: null })
    expect(service.aboutInfo().updateSource).toBeNull()
  })

  it('拒绝跨源重定向、降级重定向与超 256 MiB 上限', async () => {
    const { userDataDir, tempDir } = makeWorkDir()
    const net = new FakeNet()
    const service = new OfficeUpdateService({
      appName: 'DSH Office',
      version: '1.17.0',
      platform: 'linux',
      userDataDir,
      tempDir,
      allowHttpLoopback: false,
      getDiagEndpoint: () => '',
      requestFactory: net.factory(),
      installExecutor: async () => ({ ok: true, mode: 'revealed-in-folder' })
    })
    service.setUpdateSource('https://updates.example.test')

    // 跨源重定向被拒
    net.redirect('https://updates.example.test/latest.json', 'https://evil.example.test/latest.json')
    expect(await service.checkUpdate()).toEqual({ ok: false, code: 'redirect-blocked' })

    // 降级非 HTTPS 重定向被拒
    net.redirect('https://updates.example.test/latest.json', 'http://updates.example.test/latest.json')
    expect(await service.checkUpdate()).toEqual({ ok: false, code: 'redirect-blocked' })

    // 超 256 MiB 上限被拒
    net.route(`https://updates.example.test/${GOOD_FILE}`, Buffer.from('x'), 200, {
      'content-length': String(OFFICE_UPDATE_MAX_BYTES + 1)
    })
    const oversized = await service.downloadUpdate({
      version: '1.18.0',
      file: GOOD_FILE,
      sha256: sha256(GOOD_BODY)
    })
    expect(oversized).toEqual({ ok: false, code: 'size-exceeded' })
  })

  it('sha256 不匹配立即删除临时文件并拒绝安装；合法包校验通过且 downloadId 至多执行一次，伪造 id 被拒', async () => {
    const { userDataDir, tempDir } = makeWorkDir()
    const net = new FakeNet()
    const installed: string[] = []
    const executor: OfficeInstallExecutor = async ({ filePath }) => {
      installed.push(filePath)
      return { ok: true, mode: 'revealed-in-folder' }
    }
    const service = new OfficeUpdateService({
      appName: 'DSH Office',
      version: '1.17.0',
      platform: 'linux',
      userDataDir,
      tempDir,
      allowHttpLoopback: true,
      getDiagEndpoint: () => '',
      requestFactory: net.factory(),
      installExecutor: executor
    })
    service.setUpdateSource('http://127.0.0.1:18080')

    // 篡改包 → sha256-mismatch 且临时文件已删
    net.route(`http://127.0.0.1:18080/${GOOD_FILE}`, Buffer.from('tampered-bytes'), 200, { 'content-length': '14' })
    const bad = await service.downloadUpdate({ version: '1.18.0', file: GOOD_FILE, sha256: sha256(GOOD_BODY) })
    expect(bad).toEqual({ ok: false, code: 'sha256-mismatch' })
    expect(readdirSync(tempDir)).toEqual([])

    // 伪造 downloadId 被拒
    expect(await service.installUpdate('forged-id-123')).toEqual({ ok: false, code: 'invalid-download' })

    // 合法包 → 校验通过 → 首次安装成功 → 第二次重复消费被拒
    net.route(`http://127.0.0.1:18080/${GOOD_FILE}`, GOOD_BODY, 200, { 'content-length': String(GOOD_BODY.length) })
    const ok = await service.downloadUpdate({ version: '1.18.0', file: GOOD_FILE, sha256: sha256(GOOD_BODY) })
    expect(ok.ok).toBe(true)
    if (!ok.ok) return
    expect(await service.installUpdate(ok.downloadId)).toEqual({ ok: true, mode: 'revealed-in-folder' })
    expect(installed).toHaveLength(1)
    expect(await service.installUpdate(ok.downloadId)).toEqual({ ok: false, code: 'invalid-download' })

    // 磁盘文件在安装前被篡改 → 复核 sha256 拒绝执行
    const ok2 = await service.downloadUpdate({ version: '1.18.0', file: GOOD_FILE, sha256: sha256(GOOD_BODY) })
    expect(ok2.ok).toBe(true)
    if (!ok2.ok) return
    const saved = readdirSync(tempDir).find((f) => f.startsWith(ok2.downloadId))!
    writeFileSync(join(tempDir, saved), 'tampered-after-download')
    expect(await service.installUpdate(ok2.downloadId)).toEqual({ ok: false, code: 'sha256-mismatch' })
    expect(existsSync(join(tempDir, saved))).toBe(false)
  })
})

describe('createDefaultInstallExecutor（平台分支与边界）', () => {
  it('Linux AppImage 有 APPIMAGE 且可写：先复制到目标同目录临时文件 → chmod +x → 原子 rename → relaunch + exit(0)', async () => {
    const ops: string[] = []
    const fs: OfficeInstallFs = {
      accessWritable: (d) => ops.push(`access:${d}`),
      copyFile: (s, d) => ops.push(`copy:${s}->${d}`),
      chmod: (_p, m) => ops.push(`chmod:${m.toString(8)}`),
      rename: (_s, d) => ops.push(`rename->${d}`),
      unlink: (p) => ops.push(`unlink:${p}`)
    }
    const relaunch = vi.fn()
    const exit = vi.fn()
    const reveal = vi.fn()
    const exec = createDefaultInstallExecutor({
      fs,
      env: { APPIMAGE: '/opt/apps/DSH-Office.AppImage' },
      showItemInFolder: reveal,
      relaunch,
      exit
    })
    const res = await exec({ action: { kind: 'linux-appimage-replace' }, filePath: '/tmp/new.AppImage' })
    expect(res).toEqual({ ok: true, mode: 'appimage-replaced' })
    expect(ops[0]).toBe('access:/opt/apps')
    expect(ops[1]).toMatch(/^copy:\/tmp\/new\.AppImage->\/opt\/apps\/\.dsh-office-update-/)
    expect(ops[2]).toBe('chmod:755')
    expect(ops[3]).toBe('rename->/opt/apps/DSH-Office.AppImage')
    expect(relaunch).toHaveBeenCalledTimes(1)
    expect(exit).toHaveBeenCalledWith(0)
    expect(reveal).not.toHaveBeenCalled()
  })

  it('无 APPIMAGE、目标目录不可写、deb 与 Windows/macOS 统一回退 showItemInFolder', async () => {
    const reveal = vi.fn()
    const relaunch = vi.fn()
    const exit = vi.fn()

    const execNoEnv = createDefaultInstallExecutor({ env: {}, showItemInFolder: reveal, relaunch, exit })
    expect(await execNoEnv({ action: { kind: 'linux-appimage-replace' }, filePath: '/tmp/a.AppImage' })).toEqual({
      ok: true,
      mode: 'revealed-in-folder'
    })

    const execReadOnly = createDefaultInstallExecutor({
      fs: {
        accessWritable: () => {
          throw new Error('EACCES')
        },
        copyFile: () => {},
        chmod: () => {},
        rename: () => {},
        unlink: () => {}
      },
      env: { APPIMAGE: '/readonly/DSH-Office.AppImage' },
      showItemInFolder: reveal,
      relaunch,
      exit
    })
    expect(await execReadOnly({ action: { kind: 'linux-appimage-replace' }, filePath: '/tmp/b.AppImage' })).toEqual({
      ok: true,
      mode: 'revealed-in-folder'
    })

    expect(await execNoEnv({ action: { kind: 'linux-deb-open-dir' }, filePath: '/tmp/c.deb' })).toEqual({
      ok: true,
      mode: 'revealed-in-folder'
    })
    expect(await execNoEnv({ action: { kind: 'win-silent-with-fallback' }, filePath: '/tmp/d.exe' })).toEqual({
      ok: true,
      mode: 'revealed-in-folder'
    })
    expect(await execNoEnv({ action: { kind: 'macos-replace' }, filePath: '/tmp/e.dmg' })).toEqual({
      ok: true,
      mode: 'revealed-in-folder'
    })
    expect(reveal).toHaveBeenCalledTimes(5)
    expect(relaunch).not.toHaveBeenCalled()
    expect(exit).not.toHaveBeenCalled()
  })
})

describe('isAllowedPixelSender（仅像素页可调用）', () => {
  it('允许 app://local/pixel.html，拒绝 settings 与外源页面', () => {
    const allowed = ['app://local']
    expect(isAllowedPixelSender({ senderFrame: { url: 'app://local/pixel.html' } } as unknown as IpcMainInvokeEvent, allowed)).toBe(true)
    expect(isAllowedPixelSender({ senderFrame: { url: 'app://local/index.html?view=settings' } } as unknown as IpcMainInvokeEvent, allowed)).toBe(false)
    expect(isAllowedPixelSender({ senderFrame: { url: 'https://evil.example.test/pixel.html' } } as unknown as IpcMainInvokeEvent, allowed)).toBe(false)
  })
})
