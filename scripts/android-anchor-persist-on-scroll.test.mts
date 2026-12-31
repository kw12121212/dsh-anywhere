import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * fix-android-anchor-persist-on-scroll 源码结构断言：ChatScrollSupport 的阅读锚点滚动期防抖保存。
 * 只读 Kotlin 源码文本（不编译）：锁「snapshotFlow 取离底状态 / 最靠底可见行 Long key / 偏移 → distinctUntilChanged → collectLatest →
 * 防抖后保存」的要素与先后，锁防抖常量恰 1 处、引用恰 2 处，锁离开页面时的 onDispose 即时保存仍在，锁私聊 / 群聊两页面共用。
 * Compose 防抖的真实行为（真机 / 模拟器）这里看不到；JVM 测试只覆盖控制器保存 / 恢复路径（HydrationAnchorTest）。
 * 写法沿用 scripts/android-load-earlier-stale-guard.test.mts 的 read / braceBlock / inOrder（本文件自带一份，不改既有测试）。
 */
const KOTLIN = 'android/app/src/main/kotlin/work/keepwriting/dshanywhere'
const read = (file: string) => readFileSync(resolve(process.cwd(), KOTLIN, file), 'utf8')
/** 子串计数（用 indexOf 循环实现：按分隔符切开的写法字面会撞 vitest 用例计数门）。 */
const count = (text: string, needle: string): number => {
  let n = 0
  for (let i = text.indexOf(needle); i >= 0; i = text.indexOf(needle, i + needle.length)) n++
  return n
}

/** 从 blockAt（某个调用的起点）起，到与它第一个 `{` 配对的 `}`（这段源码的字符串 / 注释里没有不配对的花括号）。 */
function braceBlock(src: string, blockAt: number): string {
  const open = src.indexOf('{', blockAt)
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

/** 定位全文件唯一的块起点并返回该块；不唯一时直接失败（防止锁到别处）。 */
function uniqueBlock(src: string, head: string, what: string): string {
  expect(count(src, head), `${what}：「${head}」须恰好出现 1 处`).toBe(1)
  return braceBlock(src, src.indexOf(head))
}

/** 按「出现顺序」断言一组片段依次出现，返回各自下标。 */
function inOrder(text: string, parts: string[], what: string): number[] {
  let from = 0
  const at: number[] = []
  for (const p of parts) {
    const i = text.indexOf(p, from)
    expect(i, `${what}：缺少或顺序不对「${p}」（应在前一片段之后）`).toBeGreaterThanOrEqual(0)
    at.push(i)
    from = i + p.length
  }
  return at
}

const DEBOUNCE_CONST = 'private const val ANCHOR_PERSIST_DEBOUNCE_MS = 400L'
const DEBOUNCE_NAME = 'ANCHOR_PERSIST_DEBOUNCE_MS'

describe('阅读锚点滚动期防抖保存（fix-android-anchor-persist-on-scroll）', () => {
  it('anchor-scroll-debounce-save：LaunchedEffect(chatId, listState) 内 snapshotFlow 取 away / key / offset → distinctUntilChanged → collectLatest → 离底一出现即置 wasAway → delay 后离底存行与偏移、仅此前离过底才存贴底并清 wasAway；全文无无条件写贴底；onDispose 即时保存仍在', () => {
    const src = read('ChatScrollSupport.kt')
    // force-stop / 进程被杀不执行 onDispose：滚动期必须自己防抖落盘；
    // R1 B1：首帧 / 未离过底时不写贴底（否则恢复 / 水合未完成时会把待恢复的锚点覆写成贴底），只有离过底再回底才存贴底
    const effect = uniqueBlock(src, 'LaunchedEffect(chatId, listState) {', '滚动期防抖保存的 LaunchedEffect')
    expect(effect, 'wasAway 守卫须在 LaunchedEffect 顶部声明').toContain('var wasAway = false')
    const [flowAt, distinctAt, collectAt] = inOrder(
      effect,
      ['snapshotFlow {', '.distinctUntilChanged()', '.collectLatest {'],
      '滚动期防抖保存块（snapshotFlow → distinctUntilChanged → collectLatest）',
    )
    expect(distinctAt, 'distinctUntilChanged 须在 snapshotFlow 块之后').toBeGreaterThan(flowAt)
    expect(collectAt, 'collectLatest 须在 distinctUntilChanged 之后').toBeGreaterThan(distinctAt)
    const flow = braceBlock(effect, flowAt)
    inOrder(
      flow,
      ['val key = ', 'val offset = if (firstInfo?.key is Long) listState.firstVisibleItemScrollOffset else 0', 'Triple(away, key, offset)'],
      'snapshotFlow 取值（最靠底可见行 Long key → 偏移：首可见项非消息行按 0，对齐 onDispose → Triple 打包）',
    )
    expect(flow, 'Triple 须带离底状态 away').toContain('Triple(away, key, offset)')
    const collect = braceBlock(effect, collectAt)
    inOrder(
      collect,
      [
        'if (awayNow) wasAway = true',
        'delay(ANCHOR_PERSIST_DEBOUNCE_MS)',
        'if (awayNow) {',
        'if (key != null) latestOnSave(false, key, offset)',
        'else if (wasAway) {',
        'latestOnSave(true, null, 0)',
        'wasAway = false',
      ],
      'collectLatest（离底一出现即置 wasAway → 防抖 → 离底存行 / 偏移；仅此前离过底才存贴底并清 wasAway）',
    )
    expect(count(src, 'else latestOnSave(true'), '全文不得有无条件写贴底（else latestOnSave(true）：会在恢复未完成时覆写锚点）').toBe(0)
    // 离开页面的即时保存保留：DisposableEffect(chatId) 的 onDispose 仍调用 latestOnSave
    const dispose = uniqueBlock(src, 'DisposableEffect(chatId) {', '离开页面的 DisposableEffect')
    expect(dispose, 'onDispose 块须在').toContain('onDispose {')
    const onDispose = braceBlock(dispose, dispose.indexOf('onDispose {'))
    expect(count(onDispose, 'latestOnSave('), 'onDispose 内仍按贴底 / 行 key 保存（现有三路）').toBeGreaterThanOrEqual(3)
    expect(effect.indexOf('latestOnSave('), '滚动期保存须在 LaunchedEffect 内调用 latestOnSave').toBeGreaterThan(0)
    expect(effect.indexOf('var wasAway = false'), 'wasAway 须声明在 snapshotFlow 之前').toBeLessThan(flowAt)
  })

  it('anchor-debounce-const：private const val ANCHOR_PERSIST_DEBOUNCE_MS = 400L 恰 1 处，全文件引用恰 2 处（常量 + delay 调用）', () => {
    const src = read('ChatScrollSupport.kt')
    expect(count(src, DEBOUNCE_CONST), '防抖常量声明恰 1 处').toBe(1)
    expect(count(src, DEBOUNCE_NAME), '防抖常量引用恰 2 处（声明 + delay），不得另有硬编码 400').toBe(2)
    expect(src, '防抖经 kotlinx.coroutines.delay').toContain('delay(ANCHOR_PERSIST_DEBOUNCE_MS)')
    expect(src, '须 import kotlinx.coroutines.delay').toContain('import kotlinx.coroutines.delay')
    expect(src, '须 import kotlinx.coroutines.flow.collectLatest').toContain('import kotlinx.coroutines.flow.collectLatest')
    expect(src, '须 import kotlinx.coroutines.flow.distinctUntilChanged').toContain('import kotlinx.coroutines.flow.distinctUntilChanged')
  })

  it('anchor-both-pages：BotChatPage 与 RoomChatPage 都经 ChatScrollSupport( 共用滚动期保存', () => {
    for (const page of ['BotChatPage.kt', 'RoomChatPage.kt']) {
      const src = read(page)
      expect(count(src, 'ChatScrollSupport('), `${page} 须调用 ChatScrollSupport(`).toBeGreaterThanOrEqual(1)
      expect(src, `${page} 须把 onSave 接到 saveScrollAnchor`).toContain('saveScrollAnchor(')
    }
  })
})
