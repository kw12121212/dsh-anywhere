import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * fix-android-keystore-gate-scope 源码结构断言：android/app/build.gradle.kts 的 keystore 签名门只拦真正的出包任务。
 * 只读 Gradle 脚本文本（不跑 Gradle）；真实任务图的行为（无 keystore 时编译 / 单测放行，出包仍失败并提示）
 * 由本变更 tasks 的 t1 门用 --dry-run 与真实构建验证，这里锁的是判定式、抛错条件与注释的形状。
 * fix-android-signing-gate-test-lock：whenReady 整块去空白后与 EXPECTED_GATE_SQUASHED 精确比对（片段断言只作诊断，
 * 挡不住往块里插条件），并守 testOptions.unitTests 的 isIncludeAndroidResources 未开启。
 * 写法沿用 scripts/android-offline-queue-robustness.test.mts 的 read / braceBlock / inOrder（本文件自带一份，不改既有测试）。
 */
const FILE = 'android/app/build.gradle.kts'
const GATE_CALL = 'gradle.taskGraph.whenReady {'
const GATE_HEAD = 'val signingWanted = allTasks.any {'
/** 抛错条件整行（trim 后）：门「缺 keystore 即失败」的开关，前面多一个 `false &&` 之类都会让门失效。 */
const THROW_GUARD = 'if (signingWanted && dshKeystore == null) {'
const HINT = '缺少 Android 签名 keystore'
/**
 * 当前正确源码里 whenReady 整块去掉全部空白后的文本（含 signingWanted 的 any 块、抛错 if 与三段提示串）。
 * 块内任何增删改（收窄、放宽、提前返回……）都会让整块比对红；有意修改签名门时在同一变更里同步更新这里，并复核出包 / 编译 / 单测范围。
 */
const EXPECTED_GATE_SQUASHED =
  'gradle.taskGraph.whenReady{valsigningWanted=allTasks.any{valn=it.namen.startsWith("assemble")||(n.startsWith("package")&&!n.contains("Resources"))||(n.startsWith("bundle")&&!n.contains("Classes")&&!n.contains("Resources"))}if(signingWanted&&dshKeystore==null){throwGradleException("缺少Android签名keystore：先运行nodescripts/android-keystore.mts生成"+"（存放在~/.config/dsh-anywhere/keys/，不进仓库，请自行备份），"+"或用DSH_KEYSTORE_PROPS指向已有配置。")}}'
/** testOptions.unitTests 里开启 Android 资源的两种写法（Kotlin DSL 属性与旧写法），等号两侧允许空白差。 */
const RESOURCES_FLAG_ON = /(?:isIncludeAndroidResources|includeAndroidResources)\s*=\s*true/

const read = () => readFileSync(resolve(process.cwd(), FILE), 'utf8')

/** 片段在 text 里恰好出现一次，返回其下标（防别处再放一份同样的片段来凑断言）。 */
function only(text: string, needle: string): number {
  const at = text.indexOf(needle)
  expect(at, `未找到 ${needle}`).toBeGreaterThanOrEqual(0)
  expect(text.indexOf(needle, at + 1), `${needle} 应恰好出现一次`).toBe(-1)
  return at
}

/** 去掉全部空白：整块比对不绑定排版缩进与换行。 */
const squash = (s: string): string => s.replace(/\s+/g, '')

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
    // 整块精确比对：上面的片段 / 抛错条件 / 顺序断言只作诊断（往块里插条件时它们仍可能全绿），这里把 whenReady 块锁死。
    expect(squash(gate), '签名门 whenReady 整块与 EXPECTED_GATE_SQUASHED 不一致：块内有增删改；有意修改时同步更新该常量并复核出包 / 编译 / 单测范围').toBe(
      EXPECTED_GATE_SQUASHED,
    )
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

  it('signing-gate-resources-flag：unitTests.isIncludeAndroidResources 未开启', () => {
    const src = read()
    // 按全文扫描（注释里写出开启写法同样算）：开启后 :app:testDebugUnitTest 会依赖 packageDebugUnitTestForUnitTest，
    // 无 keystore 的机器就被签名门拦下，违背「编译与单元测试不需要签名」；本断言让开启当次回归就红并提示复核。
    expect(
      RESOURCES_FLAG_ON.test(src),
      '开启 isIncludeAndroidResources 后 :app:testDebugUnitTest 会依赖 packageDebugUnitTestForUnitTest，无 keystore 会被签名门拦下（fix-android-keystore-gate-scope R1 NIT 2），先复核签名门任务范围',
    ).toBe(false)
  })
})
