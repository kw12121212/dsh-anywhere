// 守卫测试：全仓零歧义，加临时夹具撞名恰报 1 条（证明守卫有牙，不依赖仓库当前状态）。
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { findImportCaseCollisions } from './import-case-collisions.mts'

const dirs: string[] = []
afterEach(() => {
  while (dirs.length > 0) {
    const d = dirs.pop()
    if (d) rmSync(d, { recursive: true, force: true })
  }
})

describe('import 大小写解析歧义守卫', () => {
  it('全仓 src、e2e、scripts 的省略扩展名相对 import 在两种文件系统上解析一致', () => {
    expect(findImportCaseCollisions(['src', 'e2e', 'scripts'])).toEqual([])
  })

  it('夹具：同基名仅大小写不同的 .ts 与 .tsx 能被抓到', () => {
    const root = mkdtempSync(join(tmpdir(), 'import-case-'))
    dirs.push(root)
    writeFileSync(join(root, 'shell.ts'), 'export const x = 1\n')
    writeFileSync(join(root, 'Shell.tsx'), 'export function Shell() { return 1 }\n')
    writeFileSync(join(root, 'main.tsx'), "import { Shell } from './Shell'\nexport const y = Shell\n")
    const problems = findImportCaseCollisions([root])
    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain("'./Shell'")
    expect(problems[0]).toContain('Shell.tsx')
    expect(problems[0]).toContain('shell.ts')
  })
})
