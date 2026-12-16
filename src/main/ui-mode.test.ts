import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_UI_MODE, UI_MODE_FILE_NAME, isUiMode, loadUiMode, saveUiMode } from './ui-mode'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ui-mode-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('ui-mode persistence', () => {
  it('returns classic by default when ui-mode.json is missing', () => {
    const dir = makeTempDir()
    expect(loadUiMode(join(dir, UI_MODE_FILE_NAME))).toBe(DEFAULT_UI_MODE)
    expect(DEFAULT_UI_MODE).toBe('classic')
  })

  it('saves and loads both classic and pixel modes', () => {
    const dir = makeTempDir()
    const file = join(dir, UI_MODE_FILE_NAME)
    expect(saveUiMode(file, 'classic')).toBe('classic')
    expect(loadUiMode(file)).toBe('classic')
    expect(saveUiMode(file, 'pixel')).toBe('pixel')
    expect(loadUiMode(file)).toBe('pixel')
  })

  it('overwrites atomically without leaving temporary files behind', () => {
    const dir = makeTempDir()
    const file = join(dir, UI_MODE_FILE_NAME)
    saveUiMode(file, 'classic')
    saveUiMode(file, 'pixel')
    saveUiMode(file, 'classic')
    expect(readdirSync(dir)).toEqual([UI_MODE_FILE_NAME])
  })

  it('writes ui-mode.json with 0o600 permissions on POSIX', () => {
    const dir = makeTempDir()
    const file = join(dir, UI_MODE_FILE_NAME)
    saveUiMode(file, 'classic')
    if (process.platform !== 'win32') {
      expect(statSync(file).mode & 0o777).toBe(0o600)
    }
  })

  it('falls back to classic when file is corrupted, non-JSON, or has invalid mode', () => {
    const dir = makeTempDir()
    const file = join(dir, UI_MODE_FILE_NAME)
    writeFileSync(file, '{not-json')
    expect(loadUiMode(file)).toBe('classic')
    writeFileSync(file, JSON.stringify({ mode: 'unknown' }))
    expect(loadUiMode(file)).toBe('classic')
    writeFileSync(file, JSON.stringify(null))
    expect(loadUiMode(file)).toBe('classic')
    expect(isUiMode('pixel')).toBe(true)
    expect(isUiMode('classic')).toBe(true)
    expect(isUiMode('other')).toBe(false)
  })

  it('rejects invalid mode on save without touching existing file', () => {
    const dir = makeTempDir()
    const file = join(dir, UI_MODE_FILE_NAME)
    saveUiMode(file, 'classic')
    expect(() => saveUiMode(file, 'bogus' as never)).toThrow('invalid ui mode')
    expect(loadUiMode(file)).toBe('classic')
  })
})
