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
