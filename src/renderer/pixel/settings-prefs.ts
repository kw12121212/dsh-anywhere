/**
 * Electron 像素版偏好、分组（楼层）管理、本机外观/语言持久化与关于 DS Bot 纯逻辑：
 * - set-prefs 只发送改动键、无变化返回 null 不发请求、不发送 width/flatWidth
 * - 未知主题回退默认 deepseek
 * - 记忆上限 1000..200000 整数校验、命令转后台 0..600s 整数校验
 * - 本机外观（system|light|dark）与语言（system|zh-CN|en）私有存储持久化
 * - 本机音效静音与音量持久化（全局本机设置、不按主机隔离，不进团队 set-prefs）
 * - 分组删除、远端更新安装与诊断清空二次确认
 */

import { clampSoundVolume } from './sound'

export const KNOWN_THEMES = new Set(['deepseek', 'mono', 'paper', 'moonlight', 'fei'])
export const MEMORY_LIMIT_MIN = 1000
export const MEMORY_LIMIT_MAX = 200000
export const BACKGROUND_AFTER_MIN = 0
export const BACKGROUND_AFTER_MAX = 600

export type LocalAppearance = 'system' | 'light' | 'dark'
export type LocalLanguage = 'system' | 'zh-CN' | 'en'

export interface TeamPrefsSnapshot {
  theme?: string
  accent?: string | null
  layout?: 'bubble' | 'flat'
  motion?: 'quiet' | 'normal' | 'lively'
  enterToSend?: boolean
  defaultBotModel?: string | null
  memoryAutoRecall?: boolean
  backgroundAfterSec?: number
}

export interface StorageAdapter {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

const APPEARANCE_KEY = 'dsh.pixel.appearance'
const LANGUAGE_KEY = 'dsh.pixel.language'

/** 未知主题回退默认 deepseek（支持 0.4.3 用户主题 my-*）。 */
export function resolveThemeId(raw: string | null | undefined): string {
  if (!raw) {
    return 'deepseek'
  }
  if (KNOWN_THEMES.has(raw) || /^my-[a-z0-9-]{1,28}$/.test(raw)) {
    return raw
  }
  return 'deepseek'
}

/** 校验单作用域记忆上限（1000..200000 整数）。 */
export function validateMemoryLimit(
  value: number
): { ok: true; value: number } | { ok: false; reason: 'out-of-range' } {
  if (!Number.isInteger(value) || value < MEMORY_LIMIT_MIN || value > MEMORY_LIMIT_MAX) {
    return { ok: false, reason: 'out-of-range' }
  }
  return { ok: true, value }
}

/** 校验命令转后台等待秒数（0..600 整数）。 */
export function validateBackgroundAfterSec(
  value: number
): { ok: true; value: number } | { ok: false; reason: 'out-of-range' } {
  if (!Number.isInteger(value) || value < BACKGROUND_AFTER_MIN || value > BACKGROUND_AFTER_MAX) {
    return { ok: false, reason: 'out-of-range' }
  }
  return { ok: true, value }
}

/**
 * 计算 set-prefs 差异补丁：只包含实际发生变化的键；无任何变化时返回 null（不发请求）。
 */
export function buildPrefsPatch(
  current: TeamPrefsSnapshot,
  next: TeamPrefsSnapshot
): Partial<TeamPrefsSnapshot> | null {
  const patch: Partial<TeamPrefsSnapshot> = {}
  const keys: (keyof TeamPrefsSnapshot)[] = [
    'theme',
    'accent',
    'layout',
    'motion',
    'enterToSend',
    'defaultBotModel',
    'memoryAutoRecall',
    'backgroundAfterSec'
  ]
  for (const key of keys) {
    if (key in next && next[key] !== current[key]) {
      ;(patch as Record<string, unknown>)[key] = next[key]
    }
  }
  return Object.keys(patch).length > 0 ? patch : null
}

/** 本机外观持久化（默认 system）。 */
export function loadLocalAppearance(storage: StorageAdapter): LocalAppearance {
  const v = storage.getItem(APPEARANCE_KEY)
  return v === 'light' || v === 'dark' || v === 'system' ? v : 'system'
}

export function saveLocalAppearance(storage: StorageAdapter, value: LocalAppearance): void {
  storage.setItem(APPEARANCE_KEY, value)
}

/** 本机语言持久化（默认 system）。 */
export function loadLocalLanguage(storage: StorageAdapter): LocalLanguage {
  const v = storage.getItem(LANGUAGE_KEY)
  return v === 'zh-CN' || v === 'en' || v === 'system' ? v : 'system'
}

export function saveLocalLanguage(storage: StorageAdapter, value: LocalLanguage): void {
  storage.setItem(LANGUAGE_KEY, value)
}

/** 本机音效偏好（electron-office-sound-engine，规格 pixel-office-sound-engine）：静音是全局本机设置、不按主机隔离。 */
export const DEFAULT_SOUND_MUTED = false
export const DEFAULT_SOUND_VOLUME = 70
export const LOCAL_SOUND_MUTED_KEY = 'dsh.pixel.sound.muted'
export const LOCAL_SOUND_VOLUME_KEY = 'dsh.pixel.sound.volume'

export interface LocalSoundPrefs {
  muted: boolean
  volume: number
}

const INTEGER_RE = /^-?\d+$/

/** 静音只认 '1'（其余值回退关）；音量须是整数字符串并钳制到 0–100，缺失或非法回退默认 70。 */
export function loadLocalSoundPrefs(storage: StorageAdapter): LocalSoundPrefs {
  const mutedRaw = storage.getItem(LOCAL_SOUND_MUTED_KEY)
  const volumeRaw = storage.getItem(LOCAL_SOUND_VOLUME_KEY)
  const text = volumeRaw === null ? '' : volumeRaw.trim()
  return {
    muted: mutedRaw === '1',
    volume: clampSoundVolume(INTEGER_RE.test(text) ? Number(text) : Number.NaN)
  }
}

export function saveLocalSoundPrefs(storage: StorageAdapter, prefs: LocalSoundPrefs): void {
  storage.setItem(LOCAL_SOUND_MUTED_KEY, prefs.muted ? '1' : '0')
  storage.setItem(LOCAL_SOUND_VOLUME_KEY, String(clampSoundVolume(prefs.volume)))
}

/**
 * 玩家化身的本机种子（pixel-office-player-avatar）：只存本机 localStorage，不进团队 prefs、不上传、不写日志。
 * 合法种子为非空且长度不超过 64 字符的字符串；缺失、非字符串、空串或超长一律回退 DEFAULT_AVATAR_SEED。
 */
export const DEFAULT_AVATAR_SEED = 'pixel-avatar'
export const LOCAL_AVATAR_SEED_KEY = 'dsh.pixel.avatarSeed'
export const AVATAR_SEED_MAX_LENGTH = 64

export function sanitizeAvatarSeed(raw: unknown): string {
  return typeof raw === 'string' && raw.length > 0 && raw.length <= AVATAR_SEED_MAX_LENGTH ? raw : DEFAULT_AVATAR_SEED
}

export function loadLocalAvatarSeed(storage: StorageAdapter): string {
  return sanitizeAvatarSeed(storage.getItem(LOCAL_AVATAR_SEED_KEY))
}

/** 只写合法种子：非法值不落盘（读回仍是默认值）。 */
export function saveLocalAvatarSeed(storage: StorageAdapter, seed: string): void {
  if (sanitizeAvatarSeed(seed) !== seed) return
  storage.setItem(LOCAL_AVATAR_SEED_KEY, seed)
}

/** 不可逆操作（section-delete / update-install / dsh-update-install / diagnostics-clear）二次确认。 */
export function requireSystemConfirm(
  confirmed: boolean
): { ok: true } | { ok: false; reason: 'confirm-required' } {
  return confirmed ? { ok: true } : { ok: false, reason: 'confirm-required' }
}
