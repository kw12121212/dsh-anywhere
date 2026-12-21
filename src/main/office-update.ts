import { createHash } from 'node:crypto'
import { createReadStream, unlinkSync } from 'node:fs'
import type { OfficeManifestKey } from './office-dist'

export const OFFICE_ARTIFACT_RE =
  /^dsh-office_\d+\.\d+\.\d+_(windows_amd64_setup\.exe|macos_universal\.(dmg|zip)|linux_amd64\.(AppImage|deb))$/
export const SHA256_HEX_RE = /^[a-f0-9]{64}$/

export interface OfficeUpdateCandidate {
  key: OfficeManifestKey
  version: string
  file: string
  sha256: string
  size?: number
}

export type OfficeInstallAction =
  | { kind: 'win-silent-with-fallback' }
  | { kind: 'macos-replace' }
  | { kind: 'linux-appimage-replace' }
  | { kind: 'linux-deb-open-dir' }

/** 仅允许 https 自托管更新源，禁止 http 与内嵌凭据。 */
export function validateUpdateSourceUrl(
  raw: string
): { ok: true; url: string } | { ok: false; reason: 'invalid' | 'https-only' | 'has-credentials' } {
  let parsed: URL
  try {
    parsed = new URL(raw.trim())
  } catch {
    return { ok: false, reason: 'invalid' }
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, reason: 'https-only' }
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'has-credentials' }
  }
  return { ok: true, url: parsed.toString().replace(/\/+$/, '') }
}

/** 语义化版本比较（a > b 返回 1，相等 0，a < b 返回 -1）。 */
export function compareSemver(a: string, b: string): number {
  const pa = a.split('.').map((n) => Number.parseInt(n, 10))
  const pb = b.split('.').map((n) => Number.parseInt(n, 10))
  for (let i = 0; i < 3; i++) {
    const va = pa[i] ?? 0
    const vb = pb[i] ?? 0
    if (va !== vb) {
      return va > vb ? 1 : -1
    }
  }
  return 0
}

/** 从 latest.json 中读取指定平台键的 DSH Office 条目并严格校验文件名与 sha256。 */
export function pickOfficeUpdate(
  manifest: Readonly<Record<string, unknown>>,
  key: OfficeManifestKey,
  currentVersion: string
):
  | { status: 'available'; candidate: OfficeUpdateCandidate }
  | { status: 'up-to-date' }
  | { status: 'invalid'; reason: string } {
  const raw = manifest[key]
  if (!raw || typeof raw !== 'object') {
    return { status: 'invalid', reason: 'missing-entry' }
  }
  const obj = raw as Record<string, unknown>
  const version = typeof obj.version === 'string' ? obj.version.trim() : ''
  const file = typeof obj.file === 'string' ? obj.file.trim() : ''
  const sha256 = typeof obj.sha256 === 'string' ? obj.sha256.trim().toLowerCase() : ''
  const size = typeof obj.size === 'number' && Number.isInteger(obj.size) && obj.size > 0 ? obj.size : undefined

  if (!/^\d+\.\d+\.\d+$/.test(version)) {
    return { status: 'invalid', reason: 'bad-version' }
  }
  if (!OFFICE_ARTIFACT_RE.test(file)) {
    return { status: 'invalid', reason: 'bad-filename' }
  }
  if (!SHA256_HEX_RE.test(sha256)) {
    return { status: 'invalid', reason: 'bad-sha256' }
  }
  if (compareSemver(version, currentVersion) <= 0) {
    return { status: 'up-to-date' }
  }
  return { status: 'available', candidate: { key, version, file, sha256, size } }
}

/** 构造与 harness 会话完全隔离的更新请求 init（显式 credentials: 'omit'，无 Cookie/Auth 头）。 */
export function buildIsolatedUpdateFetchInit(): RequestInit {
  return {
    method: 'GET',
    credentials: 'omit',
    cache: 'no-store',
    headers: { Accept: 'application/json, application/octet-stream' }
  }
}

/** 流式计算本地文件 sha256，与期望不符时立即删除临时文件。 */
export async function verifyDownloadedFileSha256(
  filePath: string,
  expectedSha256: string
): Promise<{ ok: true; actual: string } | { ok: false; actual: string; deleted: boolean }> {
  const actual = await new Promise<string>((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(filePath)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', reject)
    stream.on('end', () => resolve(hash.digest('hex')))
  })
  if (actual === expectedSha256.toLowerCase()) {
    return { ok: true, actual }
  }
  let deleted = false
  try {
    unlinkSync(filePath)
    deleted = true
  } catch {
    deleted = false
  }
  return { ok: false, actual, deleted }
}

/** 按平台与安装包类型决定安装动作（Linux deb 不申请 root，打开下载目录交给用户）。 */
export function resolveOfficeInstallAction(
  platform: 'win32' | 'darwin' | 'linux',
  filename: string
): OfficeInstallAction {
  if (platform === 'win32') {
    return { kind: 'win-silent-with-fallback' }
  }
  if (platform === 'darwin') {
    return { kind: 'macos-replace' }
  }
  if (filename.endsWith('.AppImage')) {
    return { kind: 'linux-appimage-replace' }
  }
  return { kind: 'linux-deb-open-dir' }
}

// ── 自动重试与断点续传的纯逻辑（office-update-auto-retry-resume）──────────────────

/** 每次操作（检查 / 下载）最多尝试次数：首次 + 4 次退避重试。 */
export const OFFICE_UPDATE_MAX_ATTEMPTS = 5
/** 退避上限（毫秒）：1s / 2s / 4s / 8s / 16s，更远的尝试封顶 30s。 */
export const OFFICE_UPDATE_RETRY_CAP_MS = 30_000
/** 单个安装包累计下载字节上限（256 MiB），续传追加时同样按累计守。 */
export const OFFICE_UPDATE_MAX_BYTES = 256 * 1024 * 1024

/** HTTP 状态码的失败分类：只有 timeout / http-5xx / http-429 与网络层 network 算临时失败。 */
export type UpdateHttpClass = 'timeout' | 'http-429' | 'http-5xx' | 'http-4xx'

/** 非 2xx 的状态码分类：408→timeout、429→http-429、5xx→http-5xx、其余 4xx→http-4xx；非 4xx/5xx 归 http-4xx（不重试）。 */
export function classifyHttpStatus(status: number): UpdateHttpClass {
  if (status === 408) return 'timeout'
  if (status === 429) return 'http-429'
  if (status >= 500 && status <= 599) return 'http-5xx'
  return 'http-4xx'
}

/** 临时失败码才自动退避重试：network / timeout / http-5xx / http-429；http-4xx、sha256-mismatch 等一律不重试。 */
export function isTransientUpdateCode(code: string): boolean {
  return code === 'network' || code === 'timeout' || code === 'http-5xx' || code === 'http-429'
}

/** 第 attempt 次尝试（从 1 起）失败后的退避毫秒：1000 · 2^(attempt-1)，封顶 30s；attempt ≤ 0 按 1 计。 */
export function updateRetryDelayMs(attempt: number): number {
  const n = Math.max(1, Math.trunc(attempt))
  return Math.min(OFFICE_UPDATE_RETRY_CAP_MS, 1000 * 2 ** (n - 1))
}

/** 解析后的 Content-Range：206 的 `bytes start-end/total`（total 未知为 null）或 416 的 `bytes 星号/total`（请求范围不满足）。 */
export type ParsedContentRange =
  | { kind: 'range'; start: number; end: number; total: number | null }
  | { kind: 'unsatisfied'; total: number | null }

/**
 * 解析 Content-Range 头：`bytes <start>-<end>/<total 或 星号>` → range（start ≤ end，均非负整数，total 已知时 end < total）；
 * `bytes 星号/<total 或 星号>`（416 的形式）→ unsatisfied；其它形式一律 null。
 */
export function parseContentRange(raw: string | null | undefined): ParsedContentRange | null {
  if (typeof raw !== 'string') return null
  const m = /^bytes\s+(\*|\d+-\d+)\/(\d+|\*)\s*$/i.exec(raw.trim())
  if (m === null) return null
  const total = m[2] === '*' ? null : Number.parseInt(m[2], 10)
  if (!Number.isSafeInteger(total === null ? 0 : total) || (total !== null && total < 0)) return null
  if (m[1] === '*') return { kind: 'unsatisfied', total }
  const [s, e] = m[1].split('-')
  const start = Number.parseInt(s!, 10)
  const end = Number.parseInt(e!, 10)
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start) return null
  if (total !== null && end >= total) return null
  return { kind: 'range', start, end, total }
}

/** 续传校验器：强 ETag（弱 ETag `W/` 开头视为没有）与 Last-Modified。 */
export interface ResumeValidator {
  etag: string | null
  lastModified: string | null
}

/** 弱 ETag（`W/"…"`）不能进 If-Range，也不能证明资源未变：返回 null。 */
export function strongEtag(etag: string | null | undefined): string | null {
  if (typeof etag !== 'string') return null
  const trimmed = etag.trim()
  return trimmed.length > 0 && !trimmed.startsWith('W/') ? trimmed : null
}

export interface DecideResumeInput {
  status: number
  contentRange: ParsedContentRange | null
  /** 临时文件已写入的字节数（0 表示没有可续传的部分）。 */
  existingBytes: number
  /** 候选给出的文件大小；未给出为 null。 */
  expectedSize: number | null
  /** 本地持有的校验器（发起续传时 If-Range 用的那一个）。 */
  held: ResumeValidator
  /** 本次响应头上的校验器。 */
  received: ResumeValidator
}

/**
 * 续传裁决：append（把本次响应体追加到临时文件）/ restart（截断从头写）/ complete（已完整，交 sha256 校验）。
 * - 200：服务端忽略 Range，一律 restart。
 * - 206：须 kind=range、start 等于已下载字节、total 合法且与 expectedSize 一致（若给出）、
 *   强 ETag 或 Last-Modified 与本地一致（本地没有强校验器、或对不上）才 append，否则 restart。
 * - 416：须 kind=unsatisfied，且已下载字节等于响应给出的 total 才 complete（total 未知时才回退 expectedSize），否则 restart。
 */
export function decideResume(input: DecideResumeInput): 'append' | 'restart' | 'complete' {
  const { status, contentRange, existingBytes, expectedSize } = input
  if (status === 416) {
    if (contentRange === null || contentRange.kind !== 'unsatisfied' || existingBytes <= 0) return 'restart'
    // 服务端在 416 里给出的 total 才是权威：已下载字节与它不等就不能判完整（哪怕碰巧等于候选给的 expectedSize）；
    // 只有 `bytes */*`（total 未知）才回退 expectedSize
    if (contentRange.total !== null && contentRange.total === existingBytes) return 'complete'
    if (contentRange.total !== null) return 'restart'
    if (expectedSize !== null && expectedSize === existingBytes) return 'complete'
    return 'restart'
  }
  if (status !== 206) return 'restart'
  if (contentRange === null || contentRange.kind !== 'range') return 'restart'
  if (existingBytes <= 0 || contentRange.start !== existingBytes || contentRange.end < contentRange.start) return 'restart'
  if (contentRange.total === null || contentRange.total <= contentRange.end) return 'restart'
  if (expectedSize !== null && contentRange.total !== expectedSize) return 'restart'
  if (existingBytes + (contentRange.end - contentRange.start + 1) > OFFICE_UPDATE_MAX_BYTES) return 'restart'
  // 校验器：有强 ETag 时只认强 ETag 相等；否则须双方都有同一 Last-Modified；都没有则无法证明未变
  const heldEtag = strongEtag(input.held.etag)
  if (heldEtag !== null) return strongEtag(input.received.etag) === heldEtag ? 'append' : 'restart'
  if (input.held.lastModified !== null && input.held.lastModified !== '') {
    return input.received.lastModified === input.held.lastModified ? 'append' : 'restart'
  }
  return 'restart'
}
