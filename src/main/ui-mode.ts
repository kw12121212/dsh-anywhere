import { readFileSync } from 'node:fs'
import { writeFileAtomic } from './config'
import type { UiMode } from './view-state'

export type { UiMode }

// 界面模式独立存放在 userData/ui-mode.json，不向 config.json 追加字段（保护共享测试向量）。
export const UI_MODE_FILE_NAME = 'ui-mode.json'

export const DEFAULT_UI_MODE: UiMode = 'classic'

export function isUiMode(value: unknown): value is UiMode {
  return value === 'pixel' || value === 'classic'
}

// loadUiMode 读取持久化的界面模式：文件缺失、不可读、非 JSON 或字段非法时一律安全回退 classic。
export function loadUiMode(path: string): UiMode {
  let raw: string
  try {
    raw = readFileSync(path, 'utf8')
  } catch {
    return DEFAULT_UI_MODE
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return DEFAULT_UI_MODE
  }
  const mode = (parsed as { mode?: unknown } | null)?.mode
  return isUiMode(mode) ? mode : DEFAULT_UI_MODE
}

// saveUiMode 校验 mode 并经 writeFileAtomic 以 0o600 原子写入；非法模式抛错且不改写磁盘文件。
export function saveUiMode(path: string, mode: UiMode): UiMode {
  if (!isUiMode(mode)) {
    throw new Error('invalid ui mode')
  }
  writeFileAtomic(path, `${JSON.stringify({ mode }, null, 2)}\n`)
  return mode
}
