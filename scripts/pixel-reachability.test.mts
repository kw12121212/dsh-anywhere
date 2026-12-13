import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { deriveEntryPoints, formatReport, scanReachability } from './pixel-reachability.mts'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const tempDirs: string[] = []

function makeTempProject(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-reach-'))
  tempDirs.push(dir)
  mkdirSync(join(dir, 'src'), { recursive: true })
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('pixel-reachability（入口可达性扫描与双向门禁）', () => {
  it('从 electron.vite.config.ts 与两个 html 动态推导出正好 5 个生产入口', () => {
    expect(deriveEntryPoints(REPO_ROOT)).toEqual([
      'src/main/index.ts',
      'src/preload/index.ts',
      'src/preload/pixel.ts',
      'src/renderer/pixel/main.tsx',
      'src/renderer/src/main.ts'
    ])
  })

  it('负样本 1：未登记的孤儿模块必报红且点名具体文件', () => {
    const dir = makeTempProject()
    writeFileSync(join(dir, 'src/entry.ts'), 'export const x = 1\n', 'utf8')
    writeFileSync(join(dir, 'src/orphan.ts'), 'export const y = 2\n', 'utf8')

    const report = scanReachability({
      rootDir: dir,
      entries: ['src/entry.ts'],
      exempt: [],
      pending: []
    })
    expect(report.ok).toBe(false)
    expect(report.unlistedOrphans).toEqual(['src/orphan.ts'])
    expect(formatReport(report)).toContain('src/orphan.ts')
  })

  it('负样本 2：已从入口可达但仍留在待接线名单的文件必报红且点名具体文件', () => {
    const dir = makeTempProject()
    writeFileSync(join(dir, 'src/wired.ts'), 'export const z = 3\n', 'utf8')
    writeFileSync(join(dir, 'src/entry.ts'), "import { z } from './wired'\nconsole.log(z)\n", 'utf8')

    const report = scanReachability({
      rootDir: dir,
      entries: ['src/entry.ts'],
      exempt: [],
      pending: ['src/wired.ts']
    })
    expect(report.ok).toBe(false)
    expect(report.stalePending).toEqual(['src/wired.ts'])
    expect(formatReport(report)).toContain('src/wired.ts')
  })

  it('当前仓库扫描全绿（本条 7 文件已可达、合法豁免 2 个、待接线名单 14 个）', () => {
    const report = scanReachability({ rootDir: REPO_ROOT })
    expect(report.ok).toBe(true)
    expect(report.unlistedOrphans).toEqual([])
    expect(report.stalePending).toEqual([])
    expect(report.missingListed).toEqual([])
  })
})
