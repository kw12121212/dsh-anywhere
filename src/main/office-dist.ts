/**
 * DSH Office 三平台打包产物命名与自托管 latest.json 新键合并逻辑：
 * - 新增 office-windows / office-macos / office-linux 键，绝不修改 Android 与遗留旧键既有字段
 * - 产物命名统一 dsh-office_<version>_<os>_<arch>.<ext>
 */

export const OFFICE_MANIFEST_KEYS = ['office-windows', 'office-macos', 'office-linux'] as const
export type OfficeManifestKey = (typeof OFFICE_MANIFEST_KEYS)[number]

export interface OfficeArtifactEntry {
  version: string
  file: string
  sha256: string
}

export function officeArtifactNames(version: string): {
  windows: string
  macosDmg: string
  macosZip: string
  linuxAppImage: string
  linuxDeb: string
} {
  return {
    windows: `dsh-office_${version}_windows_amd64_setup.exe`,
    macosDmg: `dsh-office_${version}_macos_universal.dmg`,
    macosZip: `dsh-office_${version}_macos_universal.zip`,
    linuxAppImage: `dsh-office_${version}_linux_amd64.AppImage`,
    linuxDeb: `dsh-office_${version}_linux_amd64.deb`
  }
}

/**
 * 将 DSH Office 三平台条目合入 latest.json：
 * Android 与遗留的 windows / macos 旧键等既有键逐项原样保留，只写入 office-* 新键。
 */
export function mergeOfficeManifest(
  existing: Readonly<Record<string, unknown>>,
  officeEntries: Partial<Record<OfficeManifestKey, OfficeArtifactEntry>>
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...existing }
  for (const key of OFFICE_MANIFEST_KEYS) {
    const entry = officeEntries[key]
    if (entry) {
      next[key] = { ...entry }
    }
  }
  return next
}
