import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * fix-android-keystore-gate-scope 源码结构断言：android/app/build.gradle.kts 的 keystore 签名门只拦真正的出包任务。
 * 只读 Gradle 脚本文本（不跑 Gradle）；真实任务图的行为（无 keystore 时编译 / 单测放行，出包仍失败并提示）
 * 由本变更 tasks 的 t1 门用 --dry-run 与真实构建验证，这里锁的是判定式、抛错条件与注释的形状。
 * 写法沿用 scripts/android-offline-queue-robustness.test.mts 的 read / braceBlock / inOrder（本文件自带一份，不改既有测试）。
 */
const FILE = 'android/app/build.gradle.kts'
const GATE_CALL = 'gradle.taskGraph.whenReady {'
const GATE_HEAD = 'val signingWanted = allTasks.any {'
/** 抛错条件整行（trim 后）：门「缺 keystore 即失败」的开关，前面多一个 `false &&` 之类都会让门失效。 */
const THROW_GUARD = 'if (signingWanted && dshKeystore == null) {'
const HINT = '缺少 Android 签名 keystore'

const read = () => readFileSync(resolve(process.cwd(), FILE), 'utf8')

/** 片段在 text 里恰好出现一次，返回其下标（防别处再放一份同样的片段来凑断言）。 */
function only(text: string, needle: string): number {
  const at = text.indexOf(needle)
  expect(at, `未找到 ${needle}`).toBeGreaterThanOrEqual(0)
  expect(text.indexOf(needle, at + 1), `${needle} 应恰好出现一次`).toBe(-1)
  return at
}

/** 从 blockAt 起到与它第一个左花括号配对的右花括号（这段脚本的字符串里没有不配对的花括号）。 */
function braceBlock(src: string, blockAt: number): string {
  const open = src.indexOf('{', blockAt)
  expect(open, '块内没有左花括号').toBeGreaterThanOrEqual(0)
  let depth = 0
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}') {
      depth--
      if (depth === 0) return src.slice(blockAt, i + 1)
    }
  }
  throw new Error('括号未配对')
}

/** 紧挨着 at 上方的一段 `//` 注释（跳过空行，遇到第一条非注释行即停），逐行 trim 后以换行拼接。 */
function commentBlockAbove(src: string, at: number): string {
  const lines = src.slice(0, at).split('\n')
  const out: string[] = []
  for (let i = lines.length - 1; i >= 0; i--) {
    const t = lines[i].trim()
    if (t === '') continue
    if (!t.startsWith('//')) break
    out.unshift(t)
  }
  return out.join('\n')
}

/** 按「出现顺序」断言一组片段依次出现。 */
function inOrder(text: string, parts: string[], what: string): void {
  let from = 0
  for (const p of parts) {
    const i = text.indexOf(p, from)
    expect(i, `${what}：缺少或顺序不对「${p}」（应在前一片段之后）`).toBeGreaterThanOrEqual(0)
    from = i + p.length
  }
}

describe('android 签名门任务名匹配（android-uniform-signing：编译与单元测试不需要签名）', () => {
  it('signing-gate-narrow：只按 assemble* 与名称不含 Resources/Classes 的 bundle*/package* 判定', () => {
    const src = read()
    const gate = braceBlock(src, only(src, GATE_CALL))
    const block = braceBlock(gate, only(gate, GATE_HEAD))
    for (const part of [
      'val n = it.name',
      'n.startsWith("assemble")',
      'n.startsWith("package") && !n.contains("Resources")',
      'n.startsWith("bundle") && !n.contains("Classes") && !n.contains("Resources")',
    ]) {
      expect(block, `签名门判定缺少「${part}」`).toContain(part)
    }
    expect(block, '不再按任务名含 Apk 判定').not.toContain('contains("Apk"')
    expect(block, '不再有 ignoreCase').not.toContain('ignoreCase = true')
    // 捕获之后就只经 n 判定：另起一条经 it.name 的子句会把排除项重新放宽，而上面的片段仍然都在。
    expect(block, '捕获 n 之后不得再用 it.name 另起判定').not.toContain('it.name.')
    // 缺 keystore 即失败并提示生成方法：抛错条件整行不变（前面加 false && 之类会让门失效），抛错与提示都仍在门内、依次出现。
    const guards = gate.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('if (') && l.includes('signingWanted'))
    expect(guards, `抛错条件应恰为「${THROW_GUARD}」且只出现一次`).toEqual([THROW_GUARD])
    inOrder(gate, [THROW_GUARD, 'throw GradleException(', HINT], '门内的抛错')
  })

  it('signing-gate-comment：门上方注释说明只拦真正出包、编译与单测放行，旧句「命中面比出包宽」消失', () => {
    const src = read()
    const comment = commentBlockAbove(src, only(src, GATE_CALL))
    for (const sentence of [
      '本门只对真正的出包任务判定',
      'package*Resources、bundle*Classes* 等编译/单测依赖的任务不算',
      '无 keystore 的机器可照常编译与跑 :app 单测',
      '签名本身只用于出包，core 测试不受影响',
    ]) {
      expect(comment, `门上方注释缺少「${sentence}」`).toContain(sentence)
    }
    expect(comment, '旧注释「命中面比出包宽」应消失').not.toContain('命中面比出包宽')
  })
})
