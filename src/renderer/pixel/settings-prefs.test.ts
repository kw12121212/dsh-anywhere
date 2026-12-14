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
  type StorageAdapter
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
})
