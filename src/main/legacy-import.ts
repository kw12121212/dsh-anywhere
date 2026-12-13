import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { normalizeHarnessURL } from './url-validation'

export interface LegacyImportResult {
  harnessUrl: string
  sourcePath: string
}

/**
 * 首次启动时只读检测旧版 dsh-anywhere 配置目录中的 config.json，
 * 仅提取合法的 harnessUrl 用于预填，绝不写入旧目录、绝不复制 cookie、会话、窗口状态或诊断数据。
 */
export function readLegacyHarnessUrl(legacyDirs: readonly string[]): LegacyImportResult | null {
  for (const dir of legacyDirs) {
    const configPath = join(dir, 'config.json')
    if (!existsSync(configPath)) {
      continue
    }
    try {
      const raw = readFileSync(configPath, 'utf8')
      const parsed = JSON.parse(raw) as Record<string, unknown>
      const url = typeof parsed?.harnessUrl === 'string' ? parsed.harnessUrl.trim() : ''
      if (url) {
        const clean = normalizeHarnessURL(url)
        return { harnessUrl: clean, sourcePath: configPath }
      }
    } catch {
      // 忽略损坏或不可读的旧配置
    }
  }
  return null
}
