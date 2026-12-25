// @vitest-environment node
// fix-android-state-fetch-off-executor：NativeShell 的 state 请求网络是否已移出状态 executor 的源码结构回归。
// 只读源码、不跑构建；每条断言都能在对应结构被撤掉时变红（变异演练见 evidence/rework/mutation-drill.log）。
// 背景：fetchStateOnce 原先在状态 executor 线程上同步执行 requestState（含 30s 超时与弱网退避重试），慢网下
// feed 事件触发的补拉、写操作后的刷新与收尾都排在它后面。现在网络在专用单线程 stateFetchWorker 上执行，
// executor 只做单飞登记，应答回投后再应用。
// R1 返工追加（铁匠 B1）：转在线早于首个 state 应用时，补发等这次 state 请求结束再放行，见文末 describe（变异演练见 evidence/rework-r2/mutation-drill.log）。
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const shellPath = join(repoRoot, 'android/app/src/main/kotlin/work/keepwriting/dshanywhere/NativeShell.kt')

/**
 * 单遍词法扫描，把每个字符归为「注释」「字符串 / 字符字面量」或代码，产出两份与源码等长的文本（偏移可互换）：
 * - code：注释与字面量内容都换成空格（换行保留）——括号配对与调用名查找只在这份上做，注释或字符串里的文本冒充不了代码；
 * - plain：只去注释——需要看字符串字面量（线程名）的断言用这份。
 * 处理 Kotlin 的行注释、可嵌套块注释、raw 字符串、含 ${…} 模板（模板里可再嵌字符串）的字符串与转义、字符字面量。
 */
function scan(src: string): { code: string; plain: string } {
  const n = src.length
  const comment = new Uint8Array(n)
  const literal = new Uint8Array(n)
  const mark = (flags: Uint8Array, from: number, to: number): void => {
    for (let k = from; k < to; k++) flags[k] = 1
  }
  let i = 0
  while (i < n) {
    const c = src[i]!
    const d = src[i + 1]
    if (c === '/' && d === '/') {
      const start = i
      while (i < n && src[i] !== '\n') i++
      mark(comment, start, i)
      continue
    }
    if (c === '/' && d === '*') {
      const start = i
      let depth = 0
      do {
        if (src[i] === '/' && src[i + 1] === '*') {
          depth++
          i += 2
        } else if (src[i] === '*' && src[i + 1] === '/') {
          depth--
          i += 2
        } else i++
      } while (i < n && depth > 0)
      mark(comment, start, i)
      continue
    }
    if (c === '"') {
      const start = i
      if (d === '"' && src[i + 2] === '"') {
        i += 3
        while (i < n && !(src[i] === '"' && src[i + 1] === '"' && src[i + 2] === '"')) i++
        i = Math.min(n, i + 3)
        mark(literal, start, i)
        continue
      }
      i++
      let templateDepth = 0
      while (i < n) {
        const ch = src[i]!
        if (ch === '\\') {
          i += 2
          continue
        }
        if (ch === '$' && src[i + 1] === '{') {
          templateDepth++
          i += 2
          continue
        }
        if (ch === '}' && templateDepth > 0) {
          templateDepth--
          i++
          continue
        }
        if (ch === '"') {
          i++
          if (templateDepth === 0) break
          // 模板里的嵌套字符串：走到它的收尾引号
          while (i < n && src[i] !== '"') {
            if (src[i] === '\\') i++
            i++
          }
          i++
          continue
        }
        i++
      }
      mark(literal, start, i)
      continue
    }
    if (c === "'") {
      const start = i
      i++
      while (i < n && src[i] !== "'") {
        if (src[i] === '\\') i++
        i++
      }
      i++
      mark(literal, start, i)
      continue
    }
    i++
  }
  const blank = (flags: Uint8Array): string => {
    let out = ''
    for (let k = 0; k < n; k++) out += flags[k] ? (src[k] === '\n' ? '\n' : ' ') : src[k]
    return out
  }
  const both = new Uint8Array(n)
  for (let k = 0; k < n; k++) both[k] = comment[k]! | literal[k]!
  return { code: blank(both), plain: blank(comment) }
}

const raw = readFileSync(shellPath, 'utf8').replaceAll('\r\n', '\n')
const { code, plain } = scan(raw)

type Range = { start: number; end: number }

/** 从 openIdx（指向开符号）起做括号配对，返回闭符号后的位置；只接受完整的配对。 */
function matching(src: string, openIdx: number, open: string, close: string): number {
  expect(src[openIdx], 'matching 必须指向开符号').toBe(open)
  let depth = 0
  for (let i = openIdx; i < src.length; i++) {
    if (src[i] === open) depth++
    else if (src[i] === close) {
      depth--
      if (depth === 0) return i + 1
    }
  }
  throw new Error('括号不配对')
}

/** 函数全文范围：签名 `sig`（以 `(` 结尾）在文件中唯一，参数表配对后第一个 `{` 起到函数体配对结束。 */
function funRange(sig: string): Range {
  const start = code.indexOf(sig)
  expect(start, `缺少 ${sig}`).toBeGreaterThanOrEqual(0)
  expect(code.indexOf(sig, start + 1), `${sig} 必须唯一`).toBe(-1)
  const paramsEnd = matching(code, start + sig.length - 1, '(', ')')
  const open = code.indexOf('{', paramsEnd)
  return { start, end: matching(code, open, '{', '}') }
}

/** `anchor` 之后第一个 `{` 起的配对块（如 `xxx.execute` 的尾随 lambda、`if (…)` / `finally` 的块），限定在 within 内。 */
function blockAfter(anchor: string, within: Range, from = within.start): Range {
  const at = code.indexOf(anchor, from)
  expect(at, `缺少 ${anchor}`).toBeGreaterThanOrEqual(from)
  expect(at, `${anchor} 必须在给定范围内`).toBeLessThan(within.end)
  const open = code.indexOf('{', at)
  return { start: open, end: matching(code, open, '{', '}') }
}

/** [from, to) 内 `needle` 的全部位置。 */
function positions(needle: string, from: number, to: number): number[] {
  const hits: number[] = []
  for (let at = code.indexOf(needle, from); at >= 0 && at < to; at = code.indexOf(needle, at + 1)) hits.push(at)
  return hits
}

const count = (text: string, needle: string): number => text.split(needle).length - 1
const text = (r: Range): string => code.slice(r.start, r.end)

describe('scan 自检：注释 / 字符串 / 字符字面量的划分（下面四条断言都靠它）', () => {
  it('嵌套块注释、带模板与嵌套字符串的字符串、raw 字符串、字符字面量、行注释里的引号各归各位，三份文本等长且换行数不变', () => {
    const snippet = [
      'val a = "x /* not a comment */" // line with "quotes" and \'char\'',
      '/* outer /* nested */ still comment */ val b = 1',
      'val c = "tpl ${if (x) "yes" else "no"} end"',
      'val d = \'"\'',
      'val e = """raw " string"""',
      'val f = "line // not comment"',
    ].join('\n')
    const { code: c, plain: p } = scan(snippet)
    expect(c).toHaveLength(snippet.length)
    expect(p).toHaveLength(snippet.length)
    const codeLines = c.split('\n')
    const plainLines = p.split('\n')
    expect(codeLines).toHaveLength(6)
    expect(plainLines).toHaveLength(6)
    // 代码文本：字面量与注释整段（含引号）抹成空格，只剩真正的代码
    expect(codeLines.map((l) => l.trim())).toEqual(['val a =', 'val b = 1', 'val c =', 'val d =', 'val e =', 'val f ='])
    // 仅去注释的文本：字符串内容原样保留
    expect(plainLines.map((l) => l.trim())).toEqual([
      'val a = "x /* not a comment */"',
      'val b = 1',
      'val c = "tpl ${if (x) "yes" else "no"} end"',
      'val d = \'"\'',
      'val e = """raw " string"""',
      'val f = "line // not comment"',
    ])
  })
})

interface Structure {
  /** fetchStateOnce 全文。 */
  fn: Range
  /** fetchStateOnce 里投给 stateFetchWorker 的 lambda。 */
  worker: Range
  /** worker lambda 里回投到 executor 的 lambda。 */
  callback: Range
  /** fetchStateOnce 去掉 worker lambda 后的同步部分（executor 线程上直接执行的内容）。 */
  syncPart: string
  /** worker lambda 去掉回投 lambda 后的部分（真正在 worker 线程上执行的内容）。 */
  workerOnly: string
}

// 惰性提取：放进用例里做，结构缺失时是「这一条用例红」而不是整个文件加载失败
let cached: Structure | null = null
function structure(): Structure {
  if (cached) return cached
  const fn = funRange('private fun fetchStateOnce(')
  const worker = blockAfter('stateFetchWorker.execute', fn)
  const callback = blockAfter('executor.execute', worker)
  cached = {
    fn,
    worker,
    callback,
    syncPart: code.slice(fn.start, worker.start) + code.slice(worker.end, fn.end),
    workerOnly: code.slice(worker.start, callback.start) + code.slice(callback.end, worker.end),
  }
  return cached
}

describe('fix-android-state-fetch-off-executor：state 请求的网络移出状态 executor', () => {
  it('state-fetch-off-executor：requestState 只在 stateFetchWorker 的 lambda 内执行，fetchStateOnce 的同步路径与回投回调都没有网络；worker 是单线程且线程名 dsbot-state-fetch', () => {
    const { fn, worker, callback, syncPart, workerOnly } = structure()
    expect(worker.start, 'stateFetchWorker.execute 必须在 fetchStateOnce 里').toBeGreaterThan(fn.start)
    expect(worker.end).toBeLessThanOrEqual(fn.end)
    // 网络调用只落在 worker lambda 里
    const calls = positions('requestState(', fn.start, fn.end)
    expect(calls.length, 'fetchStateOnce 里应有 requestState 调用').toBeGreaterThanOrEqual(1)
    for (const p of calls) expect(p > worker.start && p < callback.start, 'requestState( 必须在 worker lambda 内、回投回调之外').toBe(true)
    // executor 线程上直接执行的部分没有网络；回投回调里也没有
    expect(count(syncPart, 'requestState('), 'fetchStateOnce 的同步路径不得再调 requestState').toBe(0)
    expect(count(text(callback), 'requestState('), '回投回调不得调 requestState').toBe(0)
    // 专用单线程、守护线程、固定线程名
    const decl = /stateFetchWorker\s*=\s*work\.keepwriting\.core\.ShutdownTolerantExecutor\(\s*Executors\.newSingleThreadExecutor\s*\{\s*r\s*->\s*Thread\(r,\s*"dsbot-state-fetch"\)\.apply\s*\{\s*isDaemon\s*=\s*true\s*\}\s*,?\s*\}\s*,?\s*\)/
    expect(decl.test(plain), 'stateFetchWorker 应为 ShutdownTolerantExecutor(Executors.newSingleThreadExecutor { Thread(r, "dsbot-state-fetch") … isDaemon = true })').toBe(true)
    expect(count(code, 'stateFetchWorker'), 'stateFetchWorker 的出现次数（声明 + 调度 + stop 关闭）').toBeGreaterThanOrEqual(3)
  })

  it('state-fetch-worker-serial：在途时只登记 pending（合并 full / quiet）并 return，完成后在 finally 里清在途并按最新 lastState 重跑；stop() 关闭 stateFetchWorker', () => {
    const { fn, worker, callback, syncPart, workerOnly } = structure()
    expect(syncPart).toContain('val full = localRevision == null')
    // 单飞分支：登记 + 合并 + return
    const inflight = blockAfter('if (stateFetchRunning)', fn, fn.start)
    const inflightText = text(inflight)
    expect(inflightText).toContain('stateFetchPending = true')
    expect(inflightText).toContain('stateFetchPendingFull = stateFetchPendingFull || full')
    expect(inflightText).toContain('stateFetchPendingQuiet = stateFetchPendingQuiet && quiet')
    expect(inflightText.trimEnd().match(/return\s*}$/), '单飞分支必须以 return 结束、不再调度').not.toBeNull()
    expect(count(inflightText, 'stateFetchWorker.execute'), '在途时不得再调度').toBe(0)
    // 顺序：单飞分支 → 置在途 → 调度
    expect(inflight.start).toBeGreaterThan(fn.start)
    const running = code.indexOf('stateFetchRunning = true', fn.start)
    expect(running, '应置 stateFetchRunning = true').toBeGreaterThan(inflight.end)
    expect(running).toBeLessThan(worker.start)
    // 完成后的清理与重跑在回投回调的 finally 里
    const fin = blockAfter('finally', callback, callback.start)
    const finText = text(fin)
    for (const needle of [
      'stateFetchRunning = false',
      'val needFull = stateFetchPendingFull',
      'val needQuiet = stateFetchPendingQuiet',
      'stateFetchPending = false',
      'stateFetchPendingFull = false',
      'stateFetchPendingQuiet = true',
      'val base = lastState',
    ]) {
      expect(finText, `finally 里应有：${needle}`).toContain(needle)
    }
    const rerun = blockAfter('if (stateFetchPending)', fin, fin.start)
    expect(text(rerun), '重跑必须以最新 lastState 为基准：full 则 null/null，否则 base 的 revision/liveKey').toMatch(
      /fetchStateOnce\(if \(needFull\) null else base\?\.revision, if \(needFull\) null else base\?\.liveKey, needQuiet\)/,
    )
    expect(count(text(callback), 'finally'), '回投回调里 finally 应唯一').toBe(1)
    // stop() 关闭 worker
    const stop = funRange('override fun stop(')
    expect(text(stop)).toContain('stateFetchWorker.shutdownNow()')
  })

  it('state-fetch-apply-on-executor：applyStateResult 与 failHeadless 只在 executor.execute 回投回调里调用，不在 worker lambda 里', () => {
    const { fn, worker, callback, syncPart, workerOnly } = structure()
    for (const name of ['applyStateResult(', 'failHeadless(']) {
      const hits = positions(name, fn.start, fn.end)
      expect(hits.length, `fetchStateOnce 里应有 ${name} 调用`).toBeGreaterThanOrEqual(1)
      for (const p of hits) expect(p > callback.start && p < callback.end, `${name} 必须在 executor.execute 回投回调里`).toBe(true)
      expect(count(workerOnly, name), `worker lambda（回投回调之外）不得调 ${name}`).toBe(0)
    }
    expect(text(callback)).toMatch(/else\s*\{\s*applyStateResult\(reply, quiet, generation\)\s*\}/)
  })

  it('state-fetch-stopped-guard：调度前、worker 内、回投应用前都检查 stopped；reply == null 且 headless 时调 failHeadless(UNREACHABLE)', () => {
    const { fn, worker, callback, syncPart, workerOnly } = structure()
    // 调度前（executor 同步路径）
    const guardSync = syncPart.indexOf('if (stopped) return')
    expect(guardSync, '调度前应有 if (stopped) return').toBeGreaterThanOrEqual(0)
    expect(guardSync).toBeLessThan(syncPart.indexOf('stateFetchRunning = true'))
    // worker 内：检查在 requestState 之前
    const workerText = text(worker)
    const guardWorker = workerText.indexOf('if (stopped) return@execute')
    expect(guardWorker, 'worker lambda 开头应有 stopped 检查').toBeGreaterThanOrEqual(0)
    expect(guardWorker).toBeLessThan(workerText.indexOf('requestState('))
    // 回投应用前：检查在 applyStateResult / failHeadless 之前
    const callbackText = text(callback)
    const guardCallback = callbackText.indexOf('if (stopped) return@execute')
    expect(guardCallback, '回投回调开头应有 stopped 检查').toBeGreaterThanOrEqual(0)
    expect(guardCallback).toBeLessThan(callbackText.indexOf('try {'))
    expect(guardCallback).toBeLessThan(callbackText.indexOf('applyStateResult('))
    expect(guardCallback).toBeLessThan(callbackText.indexOf('failHeadless('))
    // 没取回且 headless：记不可达后收尾
    const nullBranch = blockAfter('if (reply == null)', callback, callback.start)
    expect(text(nullBranch)).toContain('if (headless) failHeadless(BackgroundSyncPolicy.SyncResult.UNREACHABLE)')
    expect(count(text(nullBranch), 'applyStateResult('), 'reply 为 null 时不得应用').toBe(0)
  })
})

describe('fix-android-state-fetch-off-executor R1 返工（铁匠 B1）：转在线早于首个 state 应用时，补发等这次 state 请求结束再放行', () => {
  // 背景：fetchStateOnce 改为异步后，首帧 hello 触发的转在线 / 补发可能早于 state 应用；空快照会让 0.4.3+ 远端的
  // 文件附件误走旧上传链路（staged-attachments-043）。因此 lastState 为空且 state 请求在途时，补发只记标记，
  // 由回投 finally 在清在途与 pending 重跑之后放行（成功失败都放行）。

  it('state-fetch-flush-after-state：flushQueuedSends 在在线判断之后、flushing 判断之前，lastState 为空且 state 请求在途时只记 flushAfterState 并 return，不进入补发；flushAfterState 声明初始为 false', () => {
    const fn = funRange('private fun flushQueuedSends(')
    const body = text(fn)
    const onlineCheck = 'if (status != DsbotConnection.Status.ONLINE) return'
    const onlineAt = body.indexOf(onlineCheck)
    expect(onlineAt, '应先判断在线，不在线直接返回').toBeGreaterThanOrEqual(0)
    const guard = blockAfter('if (lastState == null && stateFetchRunning)', fn, fn.start)
    const guardText = text(guard)
    expect(guard.start, 'guard 必须在在线判断之后').toBeGreaterThan(fn.start + onlineAt + onlineCheck.length)
    const flushingAt = code.indexOf('if (flushing)', fn.start)
    expect(flushingAt, '缺少 if (flushing)').toBeGreaterThan(fn.start)
    expect(guard.end, 'guard 必须在 flushing 判断之前').toBeLessThan(flushingAt)
    // guard 分支只做两件事：记标记、返回——不置 flushing、不认领、不调度
    expect(guardText, 'guard 分支应只有 flushAfterState = true 与 return').toMatch(/^\{\s*flushAfterState = true;?\s+return;?\s*\}$/)
    expect(count(guardText, 'claimNextQueued('), 'guard 之内不得认领').toBe(0)
    expect(count(guardText, 'stateFetchWorker'), 'guard 之内不得调度 state 请求').toBe(0)
    // guard 之后仍是原有补发路径（置 flushing → 认领）
    const rest = body.slice(guard.end - fn.start)
    expect(rest).toContain('flushing = true')
    expect(rest).toContain('claimNextQueued()')
    // 标记声明：executor 线程上的普通字段，初始 false，全文件只声明一次
    expect(count(code, 'var flushAfterState'), 'flushAfterState 应只声明一次').toBe(1)
    expect(code, 'flushAfterState 应声明为 private var flushAfterState = false').toContain('private var flushAfterState = false')
  })

  it('state-fetch-flush-after-state-release：fetchStateOnce 回调的 finally 里，清在途与 pending 重跑分支之后才放行：清 flushAfterState 并调 flushQueuedSends()', () => {
    const { callback } = structure()
    const fin = blockAfter('finally', callback, callback.start)
    const finText = text(fin)
    const runningOff = finText.indexOf('stateFetchRunning = false')
    expect(runningOff, 'finally 里应先清在途').toBeGreaterThanOrEqual(0)
    const rerun = blockAfter('if (stateFetchPending)', fin, fin.start)
    const release = blockAfter('if (flushAfterState)', fin, fin.start)
    // 顺序：清在途 → pending 重跑分支 → 放行。重跑先登记（stateFetchRunning 为真），放行的 flush 若仍无 state 会再等一次，不以空快照抢跑
    expect(rerun.start, 'pending 重跑分支应在清在途之后').toBeGreaterThan(fin.start + runningOff)
    expect(release.start, '放行必须在清在途之后').toBeGreaterThan(fin.start + runningOff)
    expect(release.start, '放行必须在 pending 重跑分支之后').toBeGreaterThan(rerun.end)
    expect(release.end, '放行必须在 finally 之内').toBeLessThanOrEqual(fin.end)
    expect(text(release), '放行分支应只有 flushAfterState = false 与 flushQueuedSends()').toMatch(/^\{\s*flushAfterState = false;?\s+flushQueuedSends\(\);?\s*\}$/)
    // 放行判断在回投回调里唯一；不在 pending 重跑分支之内
    expect(count(text(callback), 'if (flushAfterState)'), '回投回调里放行判断应唯一').toBe(1)
    expect(count(text(rerun), 'flushAfterState'), 'pending 重跑分支之内不得放行').toBe(0)
  })
})
