import { randomUUID } from 'node:crypto'
import {
  accessSync,
  chmodSync,
  constants as fsConstants,
  copyFileSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { dirname, join } from 'node:path'
import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { OFFICE_MANIFEST_KEYS, type OfficeManifestKey } from './office-dist'
import {
  buildIsolatedUpdateFetchInit,
  OFFICE_ARTIFACT_RE,
  pickOfficeUpdate,
  resolveOfficeInstallAction,
  SHA256_HEX_RE,
  validateUpdateSourceUrl,
  verifyDownloadedFileSha256,
  type OfficeInstallAction
} from './office-update'
import {
  PIXEL_CHANNELS,
  type OfficeAboutInfo,
  type OfficeCheckUpdateResult,
  type OfficeDownloadUpdateResult,
  type OfficeInstallUpdateResult,
  type OfficeUpdateProgressEvent,
  type OfficeUpdateSourceResult
} from './pixel-channels'

export const OFFICE_UPDATE_SOURCE_FILE = 'office-update-source.json'
export const OFFICE_UPDATE_MAX_BYTES = 256 * 1024 * 1024 // 256 MiB
export const OFFICE_UPDATE_CHECK_TIMEOUT_MS = 15_000
export const OFFICE_UPDATE_DOWNLOAD_TIMEOUT_MS = 5 * 60_000
const MAX_REDIRECTS = 5

/** 与 Electron net.request 解耦的只读请求抽象（遵守 main-net-injected-factory）。 */
export interface OfficeHttpResponse {
  statusCode: number
  headers: Record<string, string | string[] | undefined>
  on(event: 'data', listener: (chunk: Buffer) => void): void
  on(event: 'end', listener: () => void): void
  on(event: 'error', listener: (err: Error) => void): void
}

export interface OfficeHttpRequest {
  setHeader(name: string, value: string): void
  on(event: 'response', listener: (res: OfficeHttpResponse) => void): void
  on(event: 'error', listener: (err: Error) => void): void
  abort(): void
  end(): void
}

export type OfficeUpdateRequestFactory = (options: { method: 'GET'; url: string }) => OfficeHttpRequest

export interface OfficeInstallFs {
  accessWritable(dirPath: string): void
  copyFile(src: string, dest: string): void
  chmod(path: string, mode: number): void
  rename(src: string, dest: string): void
  unlink(path: string): void
}

export interface OfficeInstallExecutorDeps {
  fs?: OfficeInstallFs
  env?: Readonly<Record<string, string | undefined>>
  showItemInFolder(filePath: string): void
  relaunch(): void
  exit(code: number): void
}

export type OfficeInstallExecutor = (args: {
  action: OfficeInstallAction
  filePath: string
}) => Promise<{ ok: true; mode: 'appimage-replaced' | 'revealed-in-folder' } | { ok: false }>

const defaultInstallFs: OfficeInstallFs = {
  accessWritable: (dirPath) => accessSync(dirPath, fsConstants.W_OK),
  copyFile: (src, dest) => copyFileSync(src, dest),
  chmod: (path, mode) => chmodSync(path, mode),
  rename: (src, dest) => renameSync(src, dest),
  unlink: (path) => unlinkSync(path)
}

/**
 * 平台安装执行器：
 * - Linux AppImage：先复制到 process.env.APPIMAGE 同目录临时文件（防 EXDEV），chmod +x 后原子 rename，relaunch + exit(0)；
 *   若无 APPIMAGE 或目标目录不可写，安全回退 showItemInFolder。
 * - Linux deb 与 Windows/macOS：统一回退 showItemInFolder。
 */
export function createDefaultInstallExecutor(deps: OfficeInstallExecutorDeps): OfficeInstallExecutor {
  const fsOps = deps.fs ?? defaultInstallFs
  const env = deps.env ?? process.env
  return async ({ action, filePath }) => {
    if (action.kind === 'linux-appimage-replace') {
      const target = env['APPIMAGE']?.trim()
      if (!target) {
        deps.showItemInFolder(filePath)
        return { ok: true, mode: 'revealed-in-folder' }
      }
      const targetDir = dirname(target)
      try {
        fsOps.accessWritable(targetDir)
      } catch {
        deps.showItemInFolder(filePath)
        return { ok: true, mode: 'revealed-in-folder' }
      }
      const staged = join(targetDir, `.dsh-office-update-${Date.now()}-${randomUUID().slice(0, 8)}.AppImage`)
      try {
        fsOps.copyFile(filePath, staged)
        fsOps.chmod(staged, 0o755)
        fsOps.rename(staged, target)
      } catch {
        try {
          fsOps.unlink(staged)
        } catch {
          // 忽略清理失败
        }
        deps.showItemInFolder(filePath)
        return { ok: true, mode: 'revealed-in-folder' }
      }
      deps.relaunch()
      deps.exit(0)
      return { ok: true, mode: 'appimage-replaced' }
    }
    deps.showItemInFolder(filePath)
    return { ok: true, mode: 'revealed-in-folder' }
  }
}

export function platformToManifestKey(platform: 'win32' | 'darwin' | 'linux'): OfficeManifestKey {
  if (platform === 'win32') return OFFICE_MANIFEST_KEYS[0]
  if (platform === 'darwin') return OFFICE_MANIFEST_KEYS[1]
  return OFFICE_MANIFEST_KEYS[2]
}

/** 校验更新源 URL：正式环境仅允许 HTTPS；未打包测试门控开启时允许 127.0.0.1 / localhost HTTP。 */
export function validateOfficeSourceUrlWithGate(
  raw: string,
  allowHttpLoopback: boolean
): { ok: true; url: string } | { ok: false; reason: 'invalid' | 'https-only' | 'has-credentials' } {
  const strict = validateUpdateSourceUrl(raw)
  if (strict.ok || !allowHttpLoopback || strict.reason !== 'https-only') {
    return strict
  }
  let parsed: URL
  try {
    parsed = new URL(raw.trim())
  } catch {
    return { ok: false, reason: 'invalid' }
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'has-credentials' }
  }
  if (parsed.protocol === 'http:' && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost')) {
    return { ok: true, url: parsed.toString().replace(/\/+$/, '') }
  }
  return { ok: false, reason: 'https-only' }
}

function headerFirst(headers: Record<string, string | string[] | undefined>, key: string): string | undefined {
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === key.toLowerCase()) {
      return Array.isArray(v) ? v[0] : v
    }
  }
  return undefined
}

function isRedirectStatus(code: number): boolean {
  return code === 301 || code === 302 || code === 303 || code === 307 || code === 308
}

interface VerifiedDownload {
  filePath: string
  sha256: string
  action: OfficeInstallAction
  consumed: boolean
}

export interface OfficeUpdateServiceDeps {
  appName: string
  version: string
  platform: 'win32' | 'darwin' | 'linux'
  userDataDir: string
  tempDir: string
  allowHttpLoopback: boolean
  getDiagEndpoint(): string
  requestFactory: OfficeUpdateRequestFactory
  installExecutor: OfficeInstallExecutor
  emitProgress?(event: OfficeUpdateProgressEvent): void
}

export class OfficeUpdateService {
  private readonly sourcePath: string
  private readonly verified = new Map<string, VerifiedDownload>()
  private downloading = false

  constructor(private readonly deps: OfficeUpdateServiceDeps) {
    this.sourcePath = join(deps.userDataDir, OFFICE_UPDATE_SOURCE_FILE)
  }

  loadUpdateSource(): string | null {
    if (!existsSync(this.sourcePath)) return null
    try {
      const parsed = JSON.parse(readFileSync(this.sourcePath, 'utf8')) as { sourceUrl?: unknown }
      if (typeof parsed.sourceUrl !== 'string') return null
      const check = validateOfficeSourceUrlWithGate(parsed.sourceUrl, this.deps.allowHttpLoopback)
      return check.ok ? check.url : null
    } catch {
      return null
    }
  }

  aboutInfo(): OfficeAboutInfo {
    return {
      appName: this.deps.appName,
      version: this.deps.version,
      platform: this.deps.platform,
      updateSource: this.loadUpdateSource(),
      diagEndpoint: this.deps.getDiagEndpoint()
    }
  }

  setUpdateSource(raw: string): OfficeUpdateSourceResult {
    const trimmed = raw.trim()
    if (trimmed === '') {
      try {
        if (existsSync(this.sourcePath)) unlinkSync(this.sourcePath)
        return { ok: true, sourceUrl: null }
      } catch {
        return { ok: false, reason: 'write-failed' }
      }
    }
    const check = validateOfficeSourceUrlWithGate(trimmed, this.deps.allowHttpLoopback)
    if (!check.ok) {
      return { ok: false, reason: check.reason }
    }
    try {
      mkdirSync(dirname(this.sourcePath), { recursive: true })
      const tmp = `${this.sourcePath}.tmp`
      writeFileSync(tmp, `${JSON.stringify({ sourceUrl: check.url }, null, 2)}\n`, 'utf8')
      renameSync(tmp, this.sourcePath)
      return { ok: true, sourceUrl: check.url }
    } catch {
      return { ok: false, reason: 'write-failed' }
    }
  }

  async checkUpdate(): Promise<OfficeCheckUpdateResult> {
    const sourceUrl = this.loadUpdateSource()
    if (!sourceUrl) {
      return { ok: false, code: 'no-source' }
    }
    const fetched = await this.fetchText(sourceUrl, `${sourceUrl}/latest.json`, OFFICE_UPDATE_CHECK_TIMEOUT_MS)
    if (!fetched.ok) {
      return fetched
    }
    let manifest: unknown
    try {
      manifest = JSON.parse(fetched.text)
    } catch {
      return { ok: false, code: 'invalid-manifest' }
    }
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
      return { ok: false, code: 'invalid-manifest' }
    }
    const key = platformToManifestKey(this.deps.platform)
    const picked = pickOfficeUpdate(manifest as Record<string, unknown>, key, this.deps.version)
    if (picked.status === 'invalid') {
      return { ok: false, code: 'invalid-manifest' }
    }
    if (picked.status === 'up-to-date') {
      return { ok: true, status: 'up-to-date', currentVersion: this.deps.version }
    }
    return { ok: true, status: 'available', currentVersion: this.deps.version, candidate: picked.candidate }
  }

  async downloadUpdate(candidate: {
    version: string
    file: string
    sha256: string
    size?: number
  }): Promise<OfficeDownloadUpdateResult> {
    if (this.downloading) {
      return { ok: false, code: 'busy' }
    }
    const sourceUrl = this.loadUpdateSource()
    if (!sourceUrl) {
      return { ok: false, code: 'no-source' }
    }
    const file = typeof candidate?.file === 'string' ? candidate.file.trim() : ''
    const sha256 = typeof candidate?.sha256 === 'string' ? candidate.sha256.trim().toLowerCase() : ''
    const version = typeof candidate?.version === 'string' ? candidate.version.trim() : ''
    if (!OFFICE_ARTIFACT_RE.test(file) || !SHA256_HEX_RE.test(sha256) || !/^\d+\.\d+\.\d+$/.test(version)) {
      return { ok: false, code: 'invalid-candidate' }
    }

    this.downloading = true
    const downloadId = randomUUID()
    mkdirSync(this.deps.tempDir, { recursive: true })
    const destPath = join(this.deps.tempDir, `${downloadId}-${file}`)
    const targetUrl = `${sourceUrl}/${file}`

    try {
      const streamed = await this.streamToFile(sourceUrl, targetUrl, destPath, downloadId, OFFICE_UPDATE_DOWNLOAD_TIMEOUT_MS)
      if (!streamed.ok) {
        try {
          if (existsSync(destPath)) unlinkSync(destPath)
        } catch {
          // 忽略
        }
        this.deps.emitProgress?.({ downloadId, receivedBytes: 0, totalBytes: null, percent: null, phase: 'failed' })
        return streamed
      }

      this.deps.emitProgress?.({
        downloadId,
        receivedBytes: streamed.bytes,
        totalBytes: streamed.bytes,
        percent: 100,
        phase: 'verifying'
      })
      const verified = await verifyDownloadedFileSha256(destPath, sha256)
      if (!verified.ok) {
        this.deps.emitProgress?.({
          downloadId,
          receivedBytes: streamed.bytes,
          totalBytes: streamed.bytes,
          percent: 100,
          phase: 'failed'
        })
        return { ok: false, code: 'sha256-mismatch' }
      }

      const action = resolveOfficeInstallAction(this.deps.platform, file)
      this.verified.set(downloadId, { filePath: destPath, sha256, action, consumed: false })
      this.deps.emitProgress?.({
        downloadId,
        receivedBytes: streamed.bytes,
        totalBytes: streamed.bytes,
        percent: 100,
        phase: 'verified'
      })
      return { ok: true, downloadId, version, file, sha256, actionKind: action.kind }
    } finally {
      this.downloading = false
    }
  }

  async installUpdate(downloadId: string): Promise<OfficeInstallUpdateResult> {
    if (typeof downloadId !== 'string' || !downloadId) {
      return { ok: false, code: 'invalid-download' }
    }
    const entry = this.verified.get(downloadId)
    if (!entry || entry.consumed || !existsSync(entry.filePath)) {
      return { ok: false, code: 'invalid-download' }
    }
    entry.consumed = true
    const recheck = await verifyDownloadedFileSha256(entry.filePath, entry.sha256)
    if (!recheck.ok) {
      this.verified.delete(downloadId)
      return { ok: false, code: 'sha256-mismatch' }
    }
    const res = await this.deps.installExecutor({ action: entry.action, filePath: entry.filePath })
    if (!res.ok) {
      return { ok: false, code: 'install-failed' }
    }
    return { ok: true, mode: res.mode }
  }

  cleanupTempDir(): void {
    this.verified.clear()
    try {
      rmSync(this.deps.tempDir, { recursive: true, force: true })
    } catch {
      // 忽略清理失败
    }
  }

  private async fetchText(
    sourceUrl: string,
    url: string,
    timeoutMs: number,
    redirects = 0
  ): Promise<{ ok: true; text: string } | { ok: false; code: 'redirect-blocked' | 'timeout' | 'network' }> {
    const sourceOrigin = new URL(sourceUrl).origin
    const init = buildIsolatedUpdateFetchInit()
    const accept = (init.headers as Record<string, string>)['Accept'] ?? 'application/json'

    return new Promise((resolve) => {
      let settled = false
      const done = (r: { ok: true; text: string } | { ok: false; code: 'redirect-blocked' | 'timeout' | 'network' }): void => {
        if (!settled) {
          settled = true
          clearTimeout(timer)
          resolve(r)
        }
      }
      const req = this.deps.requestFactory({ method: 'GET', url })
      req.setHeader('Accept', accept)
      const timer = setTimeout(() => {
        req.abort()
        done({ ok: false, code: 'timeout' })
      }, timeoutMs)

      req.on('error', () => done({ ok: false, code: 'network' }))
      req.on('response', (res) => {
        if (isRedirectStatus(res.statusCode)) {
          const loc = headerFirst(res.headers, 'location')
          if (!loc || redirects >= MAX_REDIRECTS) {
            done({ ok: false, code: 'redirect-blocked' })
            return
          }
          let nextUrl: URL
          try {
            nextUrl = new URL(loc, url)
          } catch {
            done({ ok: false, code: 'redirect-blocked' })
            return
          }
          if (nextUrl.origin !== sourceOrigin || (!this.deps.allowHttpLoopback && nextUrl.protocol !== 'https:')) {
            done({ ok: false, code: 'redirect-blocked' })
            return
          }
          void this.fetchText(sourceUrl, nextUrl.toString(), timeoutMs, redirects + 1).then(done)
          return
        }
        if (res.statusCode < 200 || res.statusCode >= 300) {
          done({ ok: false, code: 'network' })
          return
        }
        const chunks: Buffer[] = []
        let total = 0
        res.on('data', (chunk) => {
          total += chunk.length
          if (total > 2 * 1024 * 1024) {
            req.abort()
            done({ ok: false, code: 'network' })
            return
          }
          chunks.push(chunk)
        })
        res.on('error', () => done({ ok: false, code: 'network' }))
        res.on('end', () => done({ ok: true, text: Buffer.concat(chunks).toString('utf8') }))
      })
      req.end()
    })
  }

  private async streamToFile(
    sourceUrl: string,
    url: string,
    destPath: string,
    downloadId: string,
    timeoutMs: number,
    redirects = 0
  ): Promise<{ ok: true; bytes: number } | { ok: false; code: 'redirect-blocked' | 'size-exceeded' | 'timeout' | 'network' }> {
    const sourceOrigin = new URL(sourceUrl).origin
    const init = buildIsolatedUpdateFetchInit()
    const accept = (init.headers as Record<string, string>)['Accept'] ?? 'application/octet-stream'

    return new Promise((resolve) => {
      let settled = false
      let stream: ReturnType<typeof createWriteStream> | null = null
      const done = (
        r: { ok: true; bytes: number } | { ok: false; code: 'redirect-blocked' | 'size-exceeded' | 'timeout' | 'network' }
      ): void => {
        if (!settled) {
          settled = true
          clearTimeout(timer)
          if (stream) {
            stream.destroy()
            stream = null
          }
          resolve(r)
        }
      }

      const req = this.deps.requestFactory({ method: 'GET', url })
      req.setHeader('Accept', accept)
      const timer = setTimeout(() => {
        req.abort()
        done({ ok: false, code: 'timeout' })
      }, timeoutMs)

      req.on('error', () => done({ ok: false, code: 'network' }))
      req.on('response', (res) => {
        if (isRedirectStatus(res.statusCode)) {
          const loc = headerFirst(res.headers, 'location')
          if (!loc || redirects >= MAX_REDIRECTS) {
            done({ ok: false, code: 'redirect-blocked' })
            return
          }
          let nextUrl: URL
          try {
            nextUrl = new URL(loc, url)
          } catch {
            done({ ok: false, code: 'redirect-blocked' })
            return
          }
          if (nextUrl.origin !== sourceOrigin || (!this.deps.allowHttpLoopback && nextUrl.protocol !== 'https:')) {
            done({ ok: false, code: 'redirect-blocked' })
            return
          }
          void this.streamToFile(sourceUrl, nextUrl.toString(), destPath, downloadId, timeoutMs, redirects + 1).then(done)
          return
        }
        if (res.statusCode < 200 || res.statusCode >= 300) {
          done({ ok: false, code: 'network' })
          return
        }

        const lenRaw = headerFirst(res.headers, 'content-length')
        const totalBytes = lenRaw && /^\d+$/.test(lenRaw) ? Number.parseInt(lenRaw, 10) : null
        if (totalBytes !== null && totalBytes > OFFICE_UPDATE_MAX_BYTES) {
          req.abort()
          done({ ok: false, code: 'size-exceeded' })
          return
        }

        stream = createWriteStream(destPath)
        let receivedBytes = 0
        stream.on('error', () => {
          req.abort()
          done({ ok: false, code: 'network' })
        })
        res.on('data', (chunk) => {
          if (settled) return
          receivedBytes += chunk.length
          if (receivedBytes > OFFICE_UPDATE_MAX_BYTES) {
            req.abort()
            done({ ok: false, code: 'size-exceeded' })
            return
          }
          stream?.write(chunk)
          const percent = totalBytes && totalBytes > 0 ? Math.min(99, Math.round((receivedBytes / totalBytes) * 100)) : null
          this.deps.emitProgress?.({ downloadId, receivedBytes, totalBytes, percent, phase: 'downloading' })
        })
        res.on('error', () => done({ ok: false, code: 'network' }))
        res.on('end', () => {
          if (settled || !stream) return
          const closing = stream
          stream = null
          closing.end(() => done({ ok: true, bytes: receivedBytes }))
        })
      })
      req.end()
    })
  }
}

export function isAllowedPixelSender(event: IpcMainInvokeEvent, allowedOrigins: readonly string[]): boolean {
  const url = event.senderFrame?.url
  if (!url) return false
  try {
    const parsed = new URL(url)
    const origin = parsed.origin !== 'null' ? parsed.origin : `${parsed.protocol}//${parsed.host}`
    return allowedOrigins.includes(origin) && parsed.pathname.endsWith('/pixel.html')
  } catch {
    return false
  }
}

export interface RegisterOfficeUpdateIpcOptions {
  allowedOrigins: readonly string[]
  service: OfficeUpdateService
}

export function registerOfficeUpdateIpc(ipcMain: IpcMain, options: RegisterOfficeUpdateIpcOptions): void {
  const guard = (event: IpcMainInvokeEvent): void => {
    if (!isAllowedPixelSender(event, options.allowedOrigins)) {
      throw new Error('forbidden sender')
    }
  }
  ipcMain.handle(PIXEL_CHANNELS.officeAboutInfo, (event) => {
    guard(event)
    return options.service.aboutInfo()
  })
  ipcMain.handle(PIXEL_CHANNELS.officeSetUpdateSource, (event, raw: unknown) => {
    guard(event)
    return options.service.setUpdateSource(typeof raw === 'string' ? raw : '')
  })
  ipcMain.handle(PIXEL_CHANNELS.officeCheckUpdate, (event) => {
    guard(event)
    return options.service.checkUpdate()
  })
  ipcMain.handle(PIXEL_CHANNELS.officeDownloadUpdate, (event, candidate: unknown) => {
    guard(event)
    const obj = candidate && typeof candidate === 'object' ? (candidate as Record<string, unknown>) : {}
    return options.service.downloadUpdate({
      version: typeof obj['version'] === 'string' ? obj['version'] : '',
      file: typeof obj['file'] === 'string' ? obj['file'] : '',
      sha256: typeof obj['sha256'] === 'string' ? obj['sha256'] : '',
      size: typeof obj['size'] === 'number' ? obj['size'] : undefined
    })
  })
  ipcMain.handle(PIXEL_CHANNELS.officeInstallUpdate, (event, downloadId: unknown) => {
    guard(event)
    return options.service.installUpdate(typeof downloadId === 'string' ? downloadId : '')
  })
}
