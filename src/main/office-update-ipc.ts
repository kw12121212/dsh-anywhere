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
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { dirname, join } from 'node:path'
import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { OFFICE_MANIFEST_KEYS, type OfficeManifestKey } from './office-dist'
import {
  buildIsolatedUpdateFetchInit,
  classifyHttpStatus,
  decideResume,
  isTransientUpdateCode,
  OFFICE_ARTIFACT_RE,
  OFFICE_UPDATE_MAX_ATTEMPTS,
  OFFICE_UPDATE_MAX_BYTES,
  parseContentRange,
  pickOfficeUpdate,
  resolveOfficeInstallAction,
  SHA256_HEX_RE,
  strongEtag,
  updateRetryDelayMs,
  validateUpdateSourceUrl,
  verifyDownloadedFileSha256,
  type OfficeInstallAction,
  type UpdateHttpClass
} from './office-update'
import {
  PIXEL_CHANNELS,
  type OfficeAboutInfo,
  type OfficeCheckUpdateResult,
  type OfficeDownloadUpdateResult,
  type OfficeInstallUpdateResult,
  type OfficeUpdateProgressEvent,
  type OfficeUpdateSourceResult,
  type OfficeUpdateState
} from './pixel-channels'

export const OFFICE_UPDATE_SOURCE_FILE = 'office-update-source.json'
export { OFFICE_UPDATE_MAX_BYTES }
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
  /** 连接在 end 之前被断开（office-update-auto-retry-resume：未收齐预期字节按临时 network 保留部分文件）。 */
  on(event: 'aborted', listener: () => void): void
  on(event: 'close', listener: () => void): void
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
  /** 绑定了家里电脑时的更新源；没有绑定时为 null，使用手工填写的（desktop-home-access）。 */
  homeSource?(): string | null
  requestFactory: OfficeUpdateRequestFactory
  installExecutor: OfficeInstallExecutor
  emitProgress?(event: OfficeUpdateProgressEvent): void
  /** 时钟（epoch 毫秒）：自动检查的 5 分钟节流用；默认 Date.now。 */
  now?(): number
  /** 退避重试的调度器：delayMs 后跑 run，返回取消函数；默认 setTimeout。测试用假实现驱动，不真实等待。 */
  scheduleRetry?(delayMs: number, run: () => void): () => void
}

/** 自动检查的最小间隔：回前台 / 联网触发的自动检查 5 分钟内不重复（手动检查不受限）。 */
export const OFFICE_UPDATE_AUTO_CHECK_INTERVAL_MS = 5 * 60_000

type UpdateCandidate = { version: string; file: string; sha256: string; size?: number }
type UpdateFailure = 'redirect-blocked' | 'timeout' | 'network' | 'http-4xx' | 'http-5xx' | 'http-429' | 'size-exceeded' | 'invalid-manifest' | 'no-source'
/** 会进入退避重试、失败后可能留下等待的操作：下载续传、手动检查、自动检查。 */
type UpdateWait = 'download' | 'check' | 'check-auto'

/** 进行中（含等待续传）的一次下载：临时文件、已写字节与持有的校验器；临时失败时保留，下次续传。 */
interface PendingDownload {
  candidate: UpdateCandidate
  downloadId: string
  destPath: string
  sourceUrl: string
  targetUrl: string
  bytes: number
  total: number | null
  etag: string | null
  lastModified: string | null
}

const candidateKey = (c: UpdateCandidate): string => `${c.version}:${c.sha256}:${c.file}`

const percentOf = (received: number, total: number | null): number | null =>
  total !== null && total > 0 ? Math.min(99, Math.round((received / total) * 100)) : null

export class OfficeUpdateService {
  private readonly sourcePath: string
  private readonly verified = new Map<string, VerifiedDownload>()
  private downloading = false
  /** 联网状态：由主进程轮询 net.isOnline() 经 setNetworkOnline 喂入；离线时的临时失败直接进入等待网络。 */
  private online = true
  private state: OfficeUpdateState | null = null
  private pending: PendingDownload | null = null
  /** 重试耗尽 / 离线 / 被取消后留下的等待：下次联网或回前台时续传（download）、重查（check 手动 / check-auto 自动，自动的查到新版本会自动下载）。 */
  private waiting: UpdateWait | null = null
  /** 最近一次校验通过的候选：同一候选不重复自动下载。 */
  private verifiedKey: string | null = null
  private lastAutoCheckAt = 0
  /** 挂起的退避定时器（记着是哪类操作在等）。 */
  private pendingRetry: { kind: UpdateWait; cancel(): void } | null = null
  /** 在途检查锁：启动自动检查、联网恢复、回前台可能在短时间内连发，同一时刻只跑一次检查。 */
  private checking = false
  /** 在途下载的收尾信号：手动下载取消了退避中的自动下载后，等它收尾再接手续传。 */
  private downloadSettled: Promise<void> | null = null
  /** 换源 / 清理时递增：在途的检查回来后若代次已变，结果作废（不落地、不自动下载）。 */
  private sourceGeneration = 0

  constructor(private readonly deps: OfficeUpdateServiceDeps) {
    this.sourcePath = join(deps.userDataDir, OFFICE_UPDATE_SOURCE_FILE)
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  private scheduleRetry(delayMs: number, run: () => void): () => void {
    if (this.deps.scheduleRetry) return this.deps.scheduleRetry(delayMs, run)
    const timer = setTimeout(run, delayMs)
    return () => clearTimeout(timer)
  }

  /** 当前生效的更新源：绑定了家里电脑时用家里的，否则用手工填写的。 */
  private effectiveSource(): string | null {
    const home = this.deps.homeSource?.() ?? null
    if (home === null) return this.loadUpdateSource()
    const check = validateOfficeSourceUrlWithGate(home, false)
    return check.ok ? check.url : null
  }

  /** 手工填写的更新源；绑定期间保留但不使用。 */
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

  /** 当前更新状态快照；尚无任何更新活动时为 null。 */
  getUpdateState(): OfficeUpdateState | null {
    return this.state
  }

  aboutInfo(): OfficeAboutInfo {
    return {
      appName: this.deps.appName,
      version: this.deps.version,
      platform: this.deps.platform,
      updateSource: this.loadUpdateSource(),
      diagEndpoint: this.deps.getDiagEndpoint(),
      ...((this.deps.homeSource?.() ?? null) === null ? {} : { homeBound: true }),
      update: this.state ?? undefined
    }
  }

  /** 换源 / 清源 / 绑定或解除绑定家里电脑：取消挂起的重试与等待、删掉待续传的临时文件；不立即自动下载（下次联网 / 回前台 / 重启时再自动检查）。 */
  sourceChanged(): void {
    this.cancelPendingRetry()
    this.sourceGeneration += 1
    this.discardPending()
    this.waiting = null
    this.verifiedKey = null
    this.lastAutoCheckAt = 0
    this.state = null
  }

  setUpdateSource(raw: string): OfficeUpdateSourceResult {
    if ((this.deps.homeSource?.() ?? null) !== null) return { ok: false, reason: 'home-bound' }
    const trimmed = raw.trim()
    this.sourceChanged()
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

  // ── 自动流程（office-update-auto-retry-resume）────────────────────────────────
  /** 启动后自动检查一次：须已配置更新源且在线；离线时等离线→在线转换再查。no-source 不记节流时间。 */
  startAutoCheck(): void {
    if (this.effectiveSource() === null || !this.online) return
    void this.autoCheck()
  }

  /** 主进程轮询 net.isOnline() 的结果：离线→在线转换时，有等待中的下载 / 检查就续传 / 重试，否则自动检查。 */
  setNetworkOnline(online: boolean): void {
    const wasOnline = this.online
    this.online = online
    if (!wasOnline && online) void this.resumeOrAutoCheck()
  }

  /** 应用回到前台 / 系统唤醒：有等待就续传 / 重试，否则自动检查（5 分钟内不重复）。 */
  onForeground(): void {
    void this.resumeOrAutoCheck()
  }

  /** 等待中的手动检查恢复（联网 / 回前台）：同一时刻只跑一次，仍按手动语义（查到新版本不自动下载）。 */
  private async resumeCheck(): Promise<void> {
    if (this.checking) return
    this.checking = true
    try {
      await this.checkUpdate()
    } finally {
      this.checking = false
    }
  }

  private async resumeOrAutoCheck(): Promise<void> {
    if (!this.online) return
    if (this.waiting === 'download' && this.pending !== null) {
      if (!this.downloading) await this.downloadUpdate(this.pending.candidate, { auto: true })
      return
    }
    if (this.waiting === 'check' || this.waiting === 'check-auto') {
      // 命中等待中的检查：先摘掉等待标记再触发——短时间内连发时，后来的触发不会再去恢复同一次检查（由在途检查锁拦住）
      const kind = this.waiting
      this.waiting = null
      if (kind === 'check') await this.resumeCheck()
      else await this.autoCheck(true)
      return
    }
    if (this.downloading || this.checking) return
    await this.autoCheck()
  }

  private async autoCheck(force = false): Promise<void> {
    const sourceUrl = this.effectiveSource()
    if (!sourceUrl) return
    if (this.checking) return
    const now = this.now()
    if (!force && now - this.lastAutoCheckAt < OFFICE_UPDATE_AUTO_CHECK_INTERVAL_MS) return
    this.lastAutoCheckAt = now
    this.checking = true
    let result: OfficeCheckUpdateResult
    try {
      result = await this.checkUpdate({ auto: true })
    } finally {
      this.checking = false
    }
    if (!result.ok || result.status !== 'available') return
    const candidate = result.candidate
    // 同一候选已校验可安装：不重复自动下载；同一候选仍在进行 / 等待续传：接着它而不是重开
    if (this.verifiedKey === candidateKey(candidate)) return
    if (this.pending !== null && candidateKey(this.pending.candidate) === candidateKey(candidate) && this.waiting === null) return
    await this.downloadUpdate(candidate, { auto: true })
  }

  // ── 检查 / 下载（自动流程与手动按钮共用，均带退避重试）──────────────────────────
  async checkUpdate(options: { auto?: boolean } = {}): Promise<OfficeCheckUpdateResult> {
    if (options.auto !== true) {
      // 手动检查取消挂起的退避：被取消的若是一次自动下载的退避，留下它的等待续传（联网 / 回前台接着传）；
      // 被取消的检查由这次手动检查接替，不留等待标记
      if (this.cancelPendingRetry() === 'download' && this.pending !== null) this.waiting = 'download'
    }
    const sourceUrl = this.effectiveSource()
    if (!sourceUrl) {
      return { ok: false, code: 'no-source' }
    }
    const generation = this.sourceGeneration
    this.setState({
      phase: 'checking',
      downloadId: null,
      candidate: undefined,
      actionKind: undefined,
      receivedBytes: 0,
      totalBytes: null,
      percent: null,
      attempt: 1,
      nextRetryMs: null,
      code: undefined
    })
    const result = await this.withRetry(() => this.fetchManifest(sourceUrl), (r) => (r.ok ? false : r.code), options.auto === true ? 'check-auto' : 'check')
    if (!result.ok) return result
    // 请求在途期间换了源 / 清理过：这份清单针对的已不是当前源，作废
    if (generation !== this.sourceGeneration) return { ok: false, code: 'no-source' }
    if (this.waiting === 'download') {
      // 等待续传的下载：已无更新 / 候选已换才作废，否则留给联网 / 回前台接着传（手动检查不自动下载，也不打断它）
      const keep =
        result.status === 'available' && this.pending !== null && candidateKey(this.pending.candidate) === candidateKey(result.candidate)
      if (!keep) {
        this.discardPending()
        this.waiting = null
      }
    } else {
      this.waiting = null
    }
    if (result.status === 'up-to-date') this.setState({ phase: 'up-to-date', candidate: undefined })
    else this.setState({ phase: 'available', candidate: result.candidate })
    return result
  }

  async downloadUpdate(candidate: UpdateCandidate, options: { auto?: boolean } = {}): Promise<OfficeDownloadUpdateResult> {
    if (options.auto !== true) {
      const cancelled = this.cancelPendingRetry()
      if (this.downloading) {
        if (cancelled !== 'download') {
          return { ok: false, code: 'busy' }
        }
        // 自动下载停在退避等待、刚被这次手动下载取消：等它收尾，再由这次手动下载接着同一次下载续传（不另起，也不误报 busy）
        const settled = this.downloadSettled
        if (settled !== null) await settled
        if (this.downloading) {
          return { ok: false, code: 'busy' }
        }
      }
    }
    const sourceUrl = this.effectiveSource()
    if (!sourceUrl) {
      return { ok: false, code: 'no-source' }
    }
    const file = typeof candidate?.file === 'string' ? candidate.file.trim() : ''
    const sha256 = typeof candidate?.sha256 === 'string' ? candidate.sha256.trim().toLowerCase() : ''
    const version = typeof candidate?.version === 'string' ? candidate.version.trim() : ''
    if (!OFFICE_ARTIFACT_RE.test(file) || !SHA256_HEX_RE.test(sha256) || !/^\d+\.\d+\.\d+$/.test(version)) {
      return { ok: false, code: 'invalid-candidate' }
    }
    const cand: UpdateCandidate = { version, file, sha256, size: candidate.size }

    this.downloading = true
    const settled = { release: (): void => {} }
    this.downloadSettled = new Promise<void>((resolve) => {
      settled.release = resolve
    })
    try {
      // 同一候选已有待续传的临时文件就接着它（Range 续传）；换候选则丢弃旧的从新建
      let target = this.pending
      if (target === null || candidateKey(target.candidate) !== candidateKey(cand)) {
        this.discardPending()
        const downloadId = randomUUID()
        mkdirSync(this.deps.tempDir, { recursive: true })
        target = {
          candidate: cand,
          downloadId,
          destPath: join(this.deps.tempDir, `${downloadId}-${file}`),
          sourceUrl,
          targetUrl: `${sourceUrl}/${file}`,
          bytes: 0,
          total: cand.size ?? null,
          etag: null,
          lastModified: null
        }
        this.pending = target
      }
      this.waiting = null
      const p = target
      this.setState({
        phase: 'downloading',
        candidate: cand,
        downloadId: p.downloadId,
        actionKind: undefined,
        receivedBytes: p.bytes,
        totalBytes: p.total,
        percent: percentOf(p.bytes, p.total),
        attempt: 1,
        nextRetryMs: null,
        code: undefined
      })
      const streamed = await this.withRetry(
        () => this.streamAttempt(p, p.targetUrl, OFFICE_UPDATE_DOWNLOAD_TIMEOUT_MS),
        (r) => (r.ok ? false : r.code),
        'download'
      )
      if (!streamed.ok) {
        if (isTransientUpdateCode(streamed.code) && this.pending === p) {
          // 临时失败（重试耗尽 / 离线 / 被取消）：保留临时文件与待续传状态，由联网 / 回前台 / 再次调用续传
          return { ok: false, code: streamed.code }
        }
        this.discardPending()
        this.setState({ phase: 'failed', code: streamed.code, nextRetryMs: null })
        return { ok: false, code: streamed.code }
      }

      const bytes = p.bytes
      this.setState({ phase: 'verifying', receivedBytes: bytes, totalBytes: bytes, percent: 100, attempt: 1, nextRetryMs: null, code: undefined })
      const verified = await verifyDownloadedFileSha256(p.destPath, sha256)
      if (!verified.ok) {
        this.discardPending()
        this.setState({ phase: 'failed', code: 'sha256-mismatch', nextRetryMs: null })
        return { ok: false, code: 'sha256-mismatch' }
      }

      const action = resolveOfficeInstallAction(this.deps.platform, file)
      this.verified.set(p.downloadId, { filePath: p.destPath, sha256, action, consumed: false })
      this.verifiedKey = candidateKey(cand)
      this.pending = null
      this.waiting = null
      this.setState({ phase: 'verified', actionKind: action.kind, receivedBytes: bytes, totalBytes: bytes, percent: 100 })
      return { ok: true, downloadId: p.downloadId, version, file, sha256, actionKind: action.kind }
    } finally {
      this.downloading = false
      this.downloadSettled = null
      settled.release()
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
    // 安装消费：取消等待并清掉待续传状态（已校验的文件由 installExecutor 使用）
    this.cancelPendingRetry()
    this.discardPending()
    this.waiting = null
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
    this.cancelPendingRetry()
    this.sourceGeneration += 1
    this.verified.clear()
    this.pending = null
    this.waiting = null
    try {
      rmSync(this.deps.tempDir, { recursive: true, force: true })
    } catch {
      // 忽略清理失败
    }
  }

  // ── 内部：状态、重试与等待 ──────────────────────────────────────────────────────
  /** 每次状态变化都发一条进度事件（事件字段即快照字段），设置页挂载时另经 aboutInfo().update 读快照恢复。 */
  private setState(patch: Partial<OfficeUpdateState>): void {
    const prev: OfficeUpdateState = this.state ?? {
      phase: 'checking',
      candidate: undefined,
      downloadId: null,
      actionKind: undefined,
      receivedBytes: 0,
      totalBytes: null,
      percent: null,
      attempt: 1,
      nextRetryMs: null,
      code: undefined
    }
    this.state = { ...prev, ...patch }
    const s = this.state
    this.deps.emitProgress?.({
      downloadId: s.downloadId ?? '',
      receivedBytes: s.receivedBytes,
      totalBytes: s.totalBytes,
      percent: s.percent,
      phase: s.phase,
      attempt: s.attempt,
      nextRetryMs: s.nextRetryMs ?? undefined,
      code: s.code,
      candidate: s.candidate,
      actionKind: s.actionKind
    })
  }

  private async waitBeforeRetry(delayMs: number, kind: UpdateWait): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      let settled = false
      const finish = (elapsed: boolean): void => {
        if (settled) return
        settled = true
        this.pendingRetry = null
        resolve(elapsed)
      }
      const cancelTimer = this.scheduleRetry(delayMs, () => finish(true))
      this.pendingRetry = {
        kind,
        cancel: () => {
          cancelTimer()
          finish(false)
        }
      }
    })
  }

  /**
   * 手动检查 / 下载、换源、安装、退出前调用：取消挂起的退避定时器，返回被取消的是哪类操作的等待（null 表示没有挂起的定时器）。
   * 被取消的那次操作随即按临时失败返回；之后是否保留等待、是否续传由调用方决定（清源 / 换源 / 安装 / 清理会摘掉等待，
   * 手动检查会为待续传的下载留下等待），被取消方自己不再回写等待标记。
   */
  private cancelPendingRetry(): UpdateWait | null {
    const pending = this.pendingRetry
    this.pendingRetry = null
    pending?.cancel()
    return pending?.kind ?? null
  }

  private discardPending(): void {
    const p = this.pending
    this.pending = null
    if (p === null) return
    try {
      if (existsSync(p.destPath)) unlinkSync(p.destPath)
    } catch {
      // 忽略清理失败
    }
  }

  /**
   * 临时失败（network / timeout / http-5xx / http-429）按 1s/2s/4s/8s 退避重试，最多 OFFICE_UPDATE_MAX_ATTEMPTS 次；
   * 重试耗尽或离线 → 进入 waiting-network 并保留待续传状态；等待中被取消 → 直接返回，后续状态由取消方决定；非临时失败立即 failed。
   */
  private async withRetry<T>(run: () => Promise<T>, failureOf: (r: T) => false | UpdateFailure, kind: UpdateWait): Promise<T> {
    let attempt = 1
    for (;;) {
      const r = await run()
      const code = failureOf(r)
      if (code === false) return r
      if (!isTransientUpdateCode(code)) {
        this.waiting = null
        this.setState({ phase: 'failed', code, attempt, nextRetryMs: null })
        return r
      }
      if (attempt >= OFFICE_UPDATE_MAX_ATTEMPTS || !this.online) {
        this.waiting = kind
        this.setState({ phase: 'waiting-network', code, attempt, nextRetryMs: null })
        return r
      }
      const delay = updateRetryDelayMs(attempt)
      this.setState({ phase: 'retrying', attempt, nextRetryMs: delay, code })
      const elapsed = await this.waitBeforeRetry(delay, kind)
      // 被手动操作 / 换源取消：不回写等待标记，后续状态由取消方决定（否则会盖掉清源 / 换源刚清掉的等待）
      if (!elapsed) return r
      attempt += 1
    }
  }

  private async fetchManifest(sourceUrl: string): Promise<OfficeCheckUpdateResult> {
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

  private async fetchText(
    sourceUrl: string,
    url: string,
    timeoutMs: number,
    redirects = 0
  ): Promise<{ ok: true; text: string } | { ok: false; code: 'redirect-blocked' | 'timeout' | 'network' | UpdateHttpClass }> {
    const sourceOrigin = new URL(sourceUrl).origin
    const init = buildIsolatedUpdateFetchInit()
    const accept = (init.headers as Record<string, string>)['Accept'] ?? 'application/json'

    return new Promise((resolve) => {
      let settled = false
      const done = (r: { ok: true; text: string } | { ok: false; code: 'redirect-blocked' | 'timeout' | 'network' | UpdateHttpClass }): void => {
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
        // 响应对象一旦出错（连接中途断开、Content-Length 不符）必须有监听，否则 error 事件无人接会让主进程崩掉；done 幂等
        res.on('error', () => done({ ok: false, code: 'network' }))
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
          // 非 2xx 按状态码分类：只有 408 / 429 / 5xx 会自动重试，404 / 403 等立即失败
          done({ ok: false, code: classifyHttpStatus(res.statusCode) })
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
        res.on('end', () => done({ ok: true, text: Buffer.concat(chunks).toString('utf8') }))
      })
      req.end()
    })
  }

  /**
   * 一次下载尝试（含同源重定向透传 Range / If-Range）：已下载字节 > 0 时带 Range 续传；
   * 206 经 decideResume 裁决追加（累计字节守 256 MiB）、200 截断重写、416 已完整交校验；
   * 响应流提前结束 / aborted / close 且未收齐预期字节按临时 network 保留部分文件供续传。
   */
  private async streamAttempt(
    p: PendingDownload,
    url: string,
    timeoutMs: number,
    redirects = 0
  ): Promise<{ ok: true; complete: true } | { ok: false; code: UpdateFailure }> {
    const sourceOrigin = new URL(p.sourceUrl).origin
    const init = buildIsolatedUpdateFetchInit()
    const accept = (init.headers as Record<string, string>)['Accept'] ?? 'application/octet-stream'

    return new Promise((resolve) => {
      let settled = false
      let stream: ReturnType<typeof createWriteStream> | null = null
      let ended = false
      let sessionBytes = 0
      let expectedTotal: number | null = null
      const done = (r: { ok: true; complete: true } | { ok: false; code: UpdateFailure }): void => {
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
      /** 失败收尾：先把写入流里已收到的字节刷到盘，再以磁盘实际字节数更新待续传进度（没写进去的不计）。 */
      const failWith = (code: UpdateFailure): void => {
        if (settled) return
        const closing = stream
        stream = null
        const finish = (): void => {
          if (settled) return
          p.bytes = fileBytes(p.destPath)
          done({ ok: false, code })
        }
        if (closing === null) {
          finish()
          return
        }
        closing.on('error', finish)
        closing.end(finish)
      }

      const req = this.deps.requestFactory({ method: 'GET', url })
      req.setHeader('Accept', accept)
      if (p.bytes > 0) {
        req.setHeader('Range', `bytes=${p.bytes}-`)
        // If-Range 只带强 ETag 或 Last-Modified；弱 ETag（W/）不能证明资源未变，不带
        const etag = strongEtag(p.etag)
        if (etag !== null) req.setHeader('If-Range', etag)
        else if (p.lastModified !== null && p.lastModified !== '') req.setHeader('If-Range', p.lastModified)
      }
      const timer = setTimeout(() => {
        req.abort()
        failWith('timeout')
      }, timeoutMs)

      req.on('error', () => failWith('network'))
      req.on('response', (res) => {
        // 同 fetchText：响应流出错必须有监听（提前 return 的分支也不例外），failWith 对已结算的调用幂等
        res.on('error', () => failWith('network'))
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
          // 传原 p（不浅拷贝）：重定向之后写入的 bytes / etag / lastModified / total 都要留在同一次下载上，断连后才续传得上
          void this.streamAttempt(p, nextUrl.toString(), timeoutMs, redirects + 1).then(done)
          return
        }
        const status = res.statusCode
        if (status !== 200 && status !== 206 && status !== 416) {
          done({ ok: false, code: classifyHttpStatus(status) })
          return
        }
        const receivedEtag = headerFirst(res.headers, 'etag') ?? null
        const receivedModified = headerFirst(res.headers, 'last-modified') ?? null
        const decision = decideResume({
          status,
          contentRange: parseContentRange(headerFirst(res.headers, 'content-range')),
          existingBytes: p.bytes,
          expectedSize: p.candidate.size ?? null,
          held: { etag: p.etag, lastModified: p.lastModified },
          received: { etag: receivedEtag, lastModified: receivedModified }
        })
        if (status === 416) {
          if (decision === 'complete') {
            // 已下载字节就是整个文件：交 sha256 校验
            p.total = p.bytes
            done({ ok: true, complete: true })
            return
          }
          // 服务端说范围不满足但本地又不完整：从头重下（按临时失败进入退避重试，重试时 bytes 已清零）
          p.bytes = 0
          p.etag = null
          p.lastModified = null
          try {
            if (existsSync(p.destPath)) unlinkSync(p.destPath)
          } catch {
            // 忽略
          }
          done({ ok: false, code: 'network' })
          return
        }
        const append = decision === 'append'
        if (!append) {
          // 200（服务端忽略 Range）或校验器变化：截断从头写，丢掉旧的部分文件与校验器
          p.bytes = 0
          p.etag = null
          p.lastModified = null
          try {
            if (existsSync(p.destPath)) unlinkSync(p.destPath)
          } catch {
            // 忽略
          }
        }
        // 记下本次响应的校验器（下次续传的 If-Range）；追加时沿用已有的
        p.etag = receivedEtag ?? p.etag
        p.lastModified = receivedModified ?? p.lastModified

        const range = parseContentRange(headerFirst(res.headers, 'content-range'))
        const lenRaw = headerFirst(res.headers, 'content-length')
        const contentLength = lenRaw && /^\d+$/.test(lenRaw) ? Number.parseInt(lenRaw, 10) : null
        if (status === 206 && range !== null && range.kind === 'range' && range.total !== null) expectedTotal = range.total
        else if (contentLength !== null) expectedTotal = p.bytes + contentLength
        else expectedTotal = null
        if (expectedTotal !== null && expectedTotal > OFFICE_UPDATE_MAX_BYTES) {
          req.abort()
          done({ ok: false, code: 'size-exceeded' })
          return
        }
        p.total = expectedTotal ?? p.total

        stream = createWriteStream(p.destPath, append ? { flags: 'a' } : undefined)
        stream.on('error', () => {
          req.abort()
          failWith('network')
        })
        res.on('data', (chunk: Buffer) => {
          if (settled) return
          sessionBytes += chunk.length
          if (p.bytes + sessionBytes > OFFICE_UPDATE_MAX_BYTES) {
            req.abort()
            done({ ok: false, code: 'size-exceeded' })
            return
          }
          stream?.write(chunk)
          const received = p.bytes + sessionBytes
          const total = expectedTotal ?? p.total
          this.setState({ phase: 'downloading', receivedBytes: received, totalBytes: total, percent: percentOf(received, total) })
        })
        res.on('aborted', () => {
          if (!ended) failWith('network')
        })
        res.on('close', () => {
          if (!ended && !settled) failWith('network')
        })
        res.on('end', () => {
          ended = true
          if (settled || !stream) return
          const closing = stream
          stream = null
          closing.end(() => {
            if (settled) return
            p.bytes += sessionBytes
            // 提前结束（连接被断、未收齐预期字节）：按临时 network 保留已写部分供续传
            if (expectedTotal !== null && p.bytes < expectedTotal) {
              done({ ok: false, code: 'network' })
              return
            }
            if (expectedTotal === null && p.candidate.size !== undefined && p.bytes < p.candidate.size) {
              done({ ok: false, code: 'network' })
              return
            }
            p.total = expectedTotal ?? p.bytes
            done({ ok: true, complete: true })
          })
        })
      })
      req.end()
    })
  }
}

function fileBytes(path: string): number {
  try {
    return statSync(path).size
  } catch {
    return 0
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
