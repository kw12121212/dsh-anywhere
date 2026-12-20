import { describe, expect, it } from 'vitest'
import {
  BACKGROUND_AFTER_MAX,
  BACKGROUND_AFTER_MIN,
  MEMORY_LIMIT_MAX,
  MEMORY_LIMIT_MIN,
  buildPrefsPatch,
  loadLocalAppearance,
  loadLocalLanguage,
  requireSystemConfirm,
  resolveThemeId,
  saveLocalAppearance,
  saveLocalLanguage,
  validateBackgroundAfterSec,
  validateMemoryLimit,
  DEFAULT_SOUND_MUTED,
  DEFAULT_SOUND_VOLUME,
  loadLocalSoundPrefs,
  saveLocalSoundPrefs,
  AVATAR_SEED_MAX_LENGTH,
  DEFAULT_AVATAR_SEED,
  LOCAL_AVATAR_SEED_KEY,
  loadLocalAvatarSeed,
  sanitizeAvatarSeed,
  saveLocalAvatarSeed,
  type StorageAdapter,
  type TeamPrefsSnapshot
} from './settings-prefs'

function memStorage(): StorageAdapter {
  const map = new Map<string, string>()
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v)
    }
  }
}

describe('settings-prefs', () => {
  it('未知主题回退 deepseek，保留已知与 my-* 用户主题', () => {
    expect(resolveThemeId(undefined)).toBe('deepseek')
    expect(resolveThemeId('paper')).toBe('paper')
    expect(resolveThemeId('fei')).toBe('fei')
    expect(resolveThemeId('my-warm-1')).toBe('my-warm-1')
    expect(resolveThemeId('unknown-theme')).toBe('deepseek')
  })

  it('校验记忆上限 1000..200000 与命令转后台 0..600s 整数范围', () => {
    expect(validateMemoryLimit(MEMORY_LIMIT_MIN - 1)).toEqual({ ok: false, reason: 'out-of-range' })
    expect(validateMemoryLimit(MEMORY_LIMIT_MAX + 1)).toEqual({ ok: false, reason: 'out-of-range' })
    expect(validateMemoryLimit(1000.5)).toEqual({ ok: false, reason: 'out-of-range' })
    expect(validateMemoryLimit(8000)).toEqual({ ok: true, value: 8000 })

    expect(validateBackgroundAfterSec(BACKGROUND_AFTER_MIN - 1)).toEqual({
      ok: false,
      reason: 'out-of-range'
    })
    expect(validateBackgroundAfterSec(BACKGROUND_AFTER_MAX + 1)).toEqual({
      ok: false,
      reason: 'out-of-range'
    })
    expect(validateBackgroundAfterSec(5.2)).toEqual({ ok: false, reason: 'out-of-range' })
    expect(validateBackgroundAfterSec(0)).toEqual({ ok: true, value: 0 })
    expect(validateBackgroundAfterSec(600)).toEqual({ ok: true, value: 600 })
  })

  it('set-prefs 仅发送改动键，无变化返回 null', () => {
    const cur = { theme: 'paper', enterToSend: true, backgroundAfterSec: 5 }
    expect(buildPrefsPatch(cur, { theme: 'paper', enterToSend: true, backgroundAfterSec: 5 })).toBeNull()
    expect(buildPrefsPatch(cur, { theme: 'mono', enterToSend: true, backgroundAfterSec: 10 })).toEqual({
      theme: 'mono',
      backgroundAfterSec: 10
    })
  })

  it('本机外观与语言持久化并在非法值时回退 system', () => {
    const s = memStorage()
    expect(loadLocalAppearance(s)).toBe('system')
    expect(loadLocalLanguage(s)).toBe('system')

    saveLocalAppearance(s, 'dark')
    saveLocalLanguage(s, 'en')
    expect(loadLocalAppearance(s)).toBe('dark')
    expect(loadLocalLanguage(s)).toBe('en')

    s.setItem('dsh.pixel.appearance', 'invalid')
    s.setItem('dsh.pixel.language', 'fr')
    expect(loadLocalAppearance(s)).toBe('system')
    expect(loadLocalLanguage(s)).toBe('system')
  })

  it('不可逆操作强制二次确认', () => {
    expect(requireSystemConfirm(false)).toEqual({ ok: false, reason: 'confirm-required' })
    expect(requireSystemConfirm(true)).toEqual({ ok: true })
  })

  // 本机音效偏好（electron-office-sound-engine）
  it('本机音效偏好：缺失时静音为关、音量为 70；保存后按 1/0 与整数写回并能读回', () => {
    const s = memStorage()
    expect(DEFAULT_SOUND_MUTED).toBe(false)
    expect(DEFAULT_SOUND_VOLUME).toBe(70)
    expect(loadLocalSoundPrefs(s)).toEqual({ muted: false, volume: 70 })
    saveLocalSoundPrefs(s, { muted: true, volume: 30 })
    expect(s.getItem('dsh.pixel.sound.muted')).toBe('1')
    expect(s.getItem('dsh.pixel.sound.volume')).toBe('30')
    expect(loadLocalSoundPrefs(s)).toEqual({ muted: true, volume: 30 })
    saveLocalSoundPrefs(s, { muted: false, volume: 100 })
    expect(s.getItem('dsh.pixel.sound.muted')).toBe('0')
    expect(loadLocalSoundPrefs(s)).toEqual({ muted: false, volume: 100 })
    // 保存时也收成 0–100 的整数
    saveLocalSoundPrefs(s, { muted: false, volume: 33.6 })
    expect(s.getItem('dsh.pixel.sound.volume')).toBe('34')
  })

  it('本机音效偏好：静音只认 1，音量缺失或非法回退 70、越界钳制到 0–100', () => {
    const s = memStorage()
    s.setItem('dsh.pixel.sound.muted', 'yes')
    s.setItem('dsh.pixel.sound.volume', 'abc')
    expect(loadLocalSoundPrefs(s)).toEqual({ muted: false, volume: 70 })
    for (const raw of ['', '  ', '12.7', '1e2', '70%']) {
      s.setItem('dsh.pixel.sound.volume', raw)
      expect(loadLocalSoundPrefs(s).volume, JSON.stringify(raw)).toBe(70)
    }
    s.setItem('dsh.pixel.sound.volume', '150')
    expect(loadLocalSoundPrefs(s).volume).toBe(100)
    s.setItem('dsh.pixel.sound.volume', '-5')
    expect(loadLocalSoundPrefs(s).volume).toBe(0)
    s.setItem('dsh.pixel.sound.volume', ' 30 ')
    expect(loadLocalSoundPrefs(s).volume).toBe(30)
    s.setItem('dsh.pixel.sound.muted', '1')
    expect(loadLocalSoundPrefs(s).muted).toBe(true)
  })

  it('音效偏好不进团队 set-prefs 补丁', () => {
    const cur = { theme: 'paper' }
    expect(buildPrefsPatch(cur, { ...cur, muted: true, volume: 10 } as never)).toBeNull()
    expect(buildPrefsPatch(cur, { ...cur, theme: 'mono', muted: true, volume: 10 } as never)).toEqual({ theme: 'mono' })
  })
})

describe('玩家化身的本机种子（pixel-office-player-avatar）', () => {
  it('缺失、非字符串、空串或超过 64 字符都回退 pixel-avatar；合法种子原样读回并写在本机 localStorage 键上', () => {
    const storage = memStorage()
    expect(DEFAULT_AVATAR_SEED).toBe('pixel-avatar')
    expect(LOCAL_AVATAR_SEED_KEY).toBe('dsh.pixel.avatarSeed')
    expect(AVATAR_SEED_MAX_LENGTH).toBe(64)
    expect(loadLocalAvatarSeed(storage)).toBe('pixel-avatar')
    expect(sanitizeAvatarSeed(undefined)).toBe('pixel-avatar')
    expect(sanitizeAvatarSeed(42)).toBe('pixel-avatar')
    expect(sanitizeAvatarSeed('')).toBe('pixel-avatar')
    expect(sanitizeAvatarSeed('x'.repeat(65))).toBe('pixel-avatar')
    expect(sanitizeAvatarSeed('x'.repeat(64))).toBe('x'.repeat(64))
    expect(sanitizeAvatarSeed('seed-7')).toBe('seed-7')
    saveLocalAvatarSeed(storage, 'seed-7')
    expect(storage.getItem(LOCAL_AVATAR_SEED_KEY)).toBe('seed-7')
    expect(loadLocalAvatarSeed(storage)).toBe('seed-7')
    // 非法种子不落盘：存进去的仍是上一次的合法值
    saveLocalAvatarSeed(storage, '')
    saveLocalAvatarSeed(storage, 'y'.repeat(65))
    expect(storage.getItem(LOCAL_AVATAR_SEED_KEY)).toBe('seed-7')
    // 存储里被写坏时读取回退默认
    storage.setItem(LOCAL_AVATAR_SEED_KEY, '')
    expect(loadLocalAvatarSeed(storage)).toBe('pixel-avatar')
    storage.setItem(LOCAL_AVATAR_SEED_KEY, 'z'.repeat(65))
    expect(loadLocalAvatarSeed(storage)).toBe('pixel-avatar')
  })

  it('化身种子不进团队 set-prefs 补丁', () => {
    const storage = memStorage()
    saveLocalAvatarSeed(storage, 'seed-7')
    const prefs: TeamPrefsSnapshot = { theme: 'deepseek', motion: 'normal' }
    expect(JSON.stringify(buildPrefsPatch(prefs, prefs) ?? {})).not.toContain('avatar')
  })
})
