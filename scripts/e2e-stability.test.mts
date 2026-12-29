// e2e 稳定性的结构断言（变更 fix-e2e-stability-offline-clear）。
// 只读 package.json、scripts/run-e2e.sh、e2e/pixel-chat-ops.spec.ts、e2e/home-access.spec.ts 与 playwright.config.ts，不起 Electron、不跑 e2e；
// 也读取 src/main/index.ts 与 src/main/pixel-offline.ts，锁住「清除缓存后旧应答不写回」的接线（变更 fix-offline-clear-stale-writeback）。
// 三条断言各自对应一个已复现的偶发根因：
//   1) 多个 worktree 并行跑 Electron e2e 时窗口、剪贴板与 fake 远端的时序互相干扰 → test:e2e 经跨 worktree 的 flock 串行。
//      锁收在 scripts/run-e2e.sh：排队时打印等待提示，等满 2400 秒以 75 退出并说明没有启动测试（变更 fix-e2e-lock-wait-message）。
//   2) pixel-chat-ops ⑥ 在恢复在线后清缓存并立刻断言 0 命中，而恢复在线后的后台重读会按设计重建索引 → 清缓存改到离线模拟下断言。
//   3) home-access 的 bind() 在桌面显示指纹后立刻作答，可能早于家里终端显示指纹；网关按设计丢弃提前的输入 → 等终端显示同一指纹再作答
//      （变更 fix-e2e-bind-and-sdk-preflight）。
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))

// Windows 检出可能带 CRLF，读入后统一换行符再比较。
function repoFile(...segments: string[]): string {
  return readFileSync(join(repoRoot, ...segments), 'utf8').replaceAll('\r\n', '\n')
}

const CHAT_OPS_TITLE_6 = '⑥ 在线失败从不自动重发'

/** 取 ⑥ 用例的正文：从用例标题所在行起，到下一个顶层 `test(` 之前。 */
function chatOpsCase6Body(): string {
  const lines = repoFile('e2e', 'pixel-chat-ops.spec.ts').split('\n')
  const start = lines.findIndex((line) => /^\s*test\('/.test(line) && line.includes(CHAT_OPS_TITLE_6))
  expect(start, 'e2e/pixel-chat-ops.spec.ts 里找不到 ⑥ 用例').toBeGreaterThan(-1)
  const end = lines.findIndex((line, index) => index > start && /^\s*test\('/.test(line))
  return lines.slice(start, end === -1 ? undefined : end).join('\n')
}

/** 返回 needle 在 haystack 中 from 起第一次出现的位置；找不到时给出带上下文的失败而不是 -1 参与比较。 */
function positionOf(haystack: string, needle: string, from = 0): number {
  const index = haystack.indexOf(needle, from)
  expect(index, `在 ⑥ 用例体内找不到片段（位置 ${from} 之后）：${needle}`).toBeGreaterThan(-1)
  return index
}

/** 返回 needle 在 haystack 中 before 之前最后一次出现的位置；找不到时同样给出带上下文的失败。 */
function lastPositionOf(haystack: string, needle: string, before: number): number {
  const index = haystack.lastIndexOf(needle, before)
  expect(index, `在 ⑥ 用例体内找不到片段（位置 ${before} 之前）：${needle}`).toBeGreaterThan(-1)
  return index
}

/** 取 e2e/pixel-player-avatar.spec.ts 中标题含 title 的用例正文：从用例标题所在行起，到下一个顶层 `test(` 之前。 */
function avatarCaseBody(spec: string, title: string): string {
  const lines = spec.split('\n')
  const start = lines.findIndex((line) => /^\s*test\('/.test(line) && line.includes(title))
  expect(start, `e2e/pixel-player-avatar.spec.ts 里找不到用例：${title}`).toBeGreaterThan(-1)
  const end = lines.findIndex((line, index) => index > start && /^\s*test\('/.test(line))
  return lines.slice(start, end === -1 ? undefined : end).join('\n')
}

/** 断言 needles 在 body 中依次出现（每一项都从上一项结束处往后找）。 */
function expectInOrder(body: string, title: string, needles: string[]): void {
  let from = 0
  for (const needle of needles) {
    const index = body.indexOf(needle, from)
    expect(index, `「${title}」用例里位置 ${from} 之后找不到片段：${needle}`).toBeGreaterThan(-1)
    from = index + needle.length
  }
}

describe('e2e 稳定性（fix-e2e-stability-offline-clear）', () => {
  it('e2e-lock-serializes-electron-runs：test:e2e 经跨 worktree 的 flock 串行，且不新增依赖、不改 playwright 并发口径', () => {
    const pkg = JSON.parse(repoFile('package.json')) as {
      scripts: Record<string, string>
      dependencies?: Record<string, string>
      devDependencies?: Record<string, string>
    }

    // 锁、等待提示与超时说明都在 scripts/run-e2e.sh 里，由 e2e-lock-wait-message 锁住。
    expect(pkg.scripts['test:e2e']).toBe('bash scripts/run-e2e.sh')
    // flock 是 util-linux 自带命令，不引入任何 npm 依赖。
    expect({ ...pkg.dependencies, ...pkg.devDependencies }).not.toHaveProperty('flock')

    // 锁只负责串行；playwright 的并发、重试与超时口径不变。
    const config = repoFile('playwright.config.ts')
    expect(config).toMatch(/^\s*workers:\s*1,\s*$/m)
    expect(config).toMatch(/^\s*retries:\s*process\.env\.CI\s*\?\s*2\s*:\s*0,\s*$/m)
    expect(config).toMatch(/^\s*timeout:\s*60_000,\s*$/m)
  })

  it('e2e-lock-wait-message：test:e2e 等锁时打印提示，等满 2400 秒以 75 退出并说明超时', () => {
    const script = repoFile('scripts', 'run-e2e.sh')
    // 同一用户下所有 worktree 共用一把锁，路径在运行时展开。
    positionOf(script, 'XDG_RUNTIME_DIR:-/tmp')
    positionOf(script, 'dsh-anywhere-electron-e2e.lock')
    positionOf(script, 'playwright test "$@"')
    // 先探测、忙时提示，再等锁执行；75 只表示没等到锁，测试自身的退出码原样返回。
    const probe = positionOf(script, 'flock -n -E 75')
    const waiting = positionOf(script, '等待锁（最多 2400 秒）', probe)
    const run = positionOf(script, 'flock -w 2400 -E 75', waiting)
    const timedOut = positionOf(script, '等待 Electron e2e 锁超时（2400 秒）', run)
    positionOf(script, 'exit "$status"', timedOut)
    expect(script.split('-E 75').length - 1, '两处 flock 都要用 -E 75').toBe(2)
  })

  it('e2e-offline-clear-runs-offline：pixel-chat-ops ⑥ 的清缓存与 0 命中断言在离线模拟下进行', () => {
    const body = chatOpsCase6Body()

    // 用例里离线徽标与 setOffline 都可能出现多次（前面的离线读写段也用），所以以「清缓存点击」为锚：
    // 进入离线取其前最后一次，徽标出现取其后第一次，恢复在线取清缓存之后第一次。
    const clearClick = positionOf(body, "await s.page.getByTestId('offline-clear-btn').click()")
    const offlineOn = lastPositionOf(body, 'await setOffline(true)', clearClick)
    const badgeVisible = positionOf(body, "await expect(s.page.getByTestId('shell-offline-badge')).toBeVisible()", offlineOn)
    const offlineOff = positionOf(body, 'await setOffline(false)', clearClick)
    expect(offlineOn, '清缓存前必须先 setOffline(true)').toBeLessThan(clearClick)
    expect(badgeVisible, 'setOffline(true) 之后必须等 shell-offline-badge 可见').toBeGreaterThan(offlineOn)
    expect(badgeVisible, '清缓存必须在离线徽标出现之后').toBeLessThan(clearClick)

    // 进入离线与清缓存之间不能再恢复在线：否则「之前的 setOffline(true)」可以落在更早的离线段里，
    // 清缓存实际是在线状态下做的，上面的断言却仍然成立。
    const offlineStaysOn = body.slice(offlineOn, clearClick)
    expect(offlineStaysOn, '清缓存与进入离线之间不能夹着 setOffline(false)').not.toContain('await setOffline(false)')

    // 0 命中的断言必须落在离线段内：在进入离线之后、恢复在线之前。
    const zeroHit = positionOf(body, "await expect(s.page.getByTestId('offline-hit')).toHaveCount(0)")
    expect(zeroHit, 'offline-hit 0 断言必须在清缓存之后').toBeGreaterThan(clearClick)
    expect(zeroHit, 'offline-hit 0 断言必须在恢复在线之前').toBeLessThan(offlineOff)

    // 只断界面 0 命中是弱的：点清缓存时界面自己先把命中列表清空，新搜索又是异步的，
    // toHaveCount(0) 第一次检查就满足、不等搜索返回——「清缓存不删消息索引」时它仍然绿。
    // 所以还要直接问接口：offline-cleared 可见之后、恢复在线之前，offlineSearch('cached room') 必须返回 []。
    const clearedVisible = positionOf(body, "await expect(s.page.getByTestId('offline-cleared')).toBeVisible()", clearClick)
    expect(clearedVisible, 'offline-cleared 断言必须在清缓存之后').toBeGreaterThan(clearClick)
    const clearedToOff = body.slice(clearedVisible, offlineOff)
    const directSearch = positionOf(clearedToOff, "offlineSearch('cached room')")
    // 对 [] 的断言要属于这次直接调用所在的语句（语句可以跨行，断言常写在末行），而不是别处另有一句 toEqual([])。
    // 语句边界：下一条顶格缩进 4 空格的新语句，或本段结束。
    const afterSearch = clearedToOff.slice(directSearch)
    const nextStatement = afterSearch.search(/\n {4}(?:await|expect|const|let|\}|\]\)|\/\/)/)
    const statement = nextStatement === -1 ? afterSearch : afterSearch.slice(0, nextStatement)
    expect(statement, 'offlineSearch 直接调用的同一语句里必须断言 toEqual([])').toContain('toEqual([])')
    expect(clearedToOff.slice(0, directSearch), 'offline-cleared 与直接调用之间不能再点一次清缓存').not.toContain(
      "getByTestId('offline-clear-btn').click()"
    )

    // 清缓存后离线发送队列不受影响：点击前队列为空的提示可见，清完之后仍然可见。
    const queueEmptyBefore = positionOf(body, "await expect(s.page.getByTestId('offline-queue-empty')).toBeVisible()", offlineOn)
    expect(queueEmptyBefore, 'offline-queue-empty 必须在进入离线之后').toBeGreaterThan(offlineOn)
    expect(queueEmptyBefore, 'offline-queue-empty 必须在清缓存之前').toBeLessThan(clearClick)
    const queueEmptyAfter = positionOf(body, "await expect(s.page.getByTestId('offline-queue-empty')).toBeVisible()", clearClick)
    expect(queueEmptyAfter, '清缓存之后 offline-queue-empty 必须仍可见').toBeGreaterThan(clearClick)
    expect(queueEmptyAfter, '清缓存之后的 offline-queue-empty 断言必须在恢复在线之前').toBeLessThan(offlineOff)

    // 查询文本不变。
    expect(body).toContain("await s.page.getByTestId('offline-search-input').fill('cached room ')")

    // 恢复在线后要等离线徽标消失，用例不能停在离线态：取清缓存之后的那一次。
    const badgeGone = positionOf(body, "await expect(s.page.getByTestId('shell-offline-badge')).toHaveCount(0)", clearClick)
    expect(badgeGone).toBeGreaterThan(offlineOff)
  })

  it('e2e-home-access-bind-waits：home-access 的 bind() 等家里终端显示同一指纹后才作答', () => {
    const spec = repoFile('e2e', 'home-access.spec.ts')
    const body = /^  async function bind\(.*\n([\s\S]*?)^  \}$/m.exec(spec)?.[1]
    expect(body, 'e2e/home-access.spec.ts 里找不到 bind()').toBeDefined()
    // 按整行匹配，注释掉的语句不算。
    const lines = body!.split('\n').map((line) => line.trim())
    const shown = lines.findIndex((line) => line === 'const shown = await bindAndReadFingerprint(block)')
    const wait = lines.findIndex((line) => /^await expect\.poll\(.*'onboard\.log'.*\{ timeout: [\d_]+ \}\)\.toContain\(shown!?\)$/.test(line))
    const answers = lines.flatMap((line, i) => (/^act\(/.test(line) ? [i] : []))
    expect(shown, 'bind() 必须先经 bindAndReadFingerprint(block) 取得桌面显示的指纹').toBeGreaterThan(-1)
    expect(wait, 'bind() 必须有界等待 onboard.log 出现桌面显示的指纹').toBeGreaterThan(shown)
    expect(answers.map((i) => lines[i]), 'bind() 只作答一次').toEqual(['act(answer)'])
    expect(answers[0], '作答必须在等待之后').toBeGreaterThan(wait)

    // 指纹取自 helper：等 #home-fingerprint 可见（有界轮询），返回前校验指纹格式，错误提示只作失败分支；检查前先去掉注释行。
    const helper = /^  async function bindAndReadFingerprint\(block: Locator\): Promise<string> \{\n([\s\S]*?)^  \}$/m.exec(spec)?.[1]
    expect(helper, 'e2e/home-access.spec.ts 里找不到 bindAndReadFingerprint(block)').toBeDefined()
    const helperLines = helper!
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => !line.startsWith('//'))
    const helperBody = helperLines.join('\n')
    for (const fragment of [
      "'#home-fingerprint'",
      '.poll(',
      'timeout: 30_000',
      "return 'fingerprint'",
      '/^[0-9A-F]{4}( [0-9A-F]{4}){3}$/.test(shown)',
      '指纹格式不对'
    ]) {
      expect(helperBody, `bindAndReadFingerprint 必须包含：${fragment}`).toContain(fragment)
    }
    const shownLine = helperLines.findIndex((line) => line === "const shown = (await fingerprint.textContent()) ?? ''")
    const formatCheck = helperLines.findIndex((line) => line.includes('/^[0-9A-F]{4}( [0-9A-F]{4}){3}$/.test(shown)'))
    const fpReturn = helperLines.findIndex((line) => line === 'return shown')
    const errorThrow = helperLines.findIndex((line) => line.includes('绑定未拿到指纹'))
    expect(shownLine, 'bindAndReadFingerprint 必须读取指纹文本').toBeGreaterThan(-1)
    expect(formatCheck, 'bindAndReadFingerprint 返回前必须校验指纹格式').toBeGreaterThan(shownLine)
    expect(fpReturn, 'bindAndReadFingerprint 必须在指纹可见时返回指纹').toBeGreaterThan(formatCheck)
    expect(errorThrow, 'bindAndReadFingerprint 必须在错误提示先出现时带文案失败').toBeGreaterThan(fpReturn)
  })

  // pixel-player-avatar「对话 ③」：进建筑有 250ms 镜头过渡，过渡中读白板热区换算坐标再点击会落错格，avatar-prompt 不出现
  // （变更 fix-e2e-pixel-avatar-room-wait）。
  it('e2e-pixel-avatar-room-wait：进房后先等镜头落定再读热区点击', () => {
    const spec = repoFile('e2e', 'pixel-player-avatar.spec.ts')
    const helper = /^async function waitRoomViewSettled\(page: Page\): Promise<void> \{\n([\s\S]*?)^\}$/m.exec(spec)?.[1]
    expect(helper, 'e2e/pixel-player-avatar.spec.ts 里找不到顶层辅助 waitRoomViewSettled(page)').toBeDefined()
    for (const fragment of [
      "await expect(page.getByTestId('floor-view')).toBeVisible()",
      "await expect(page.getByTestId('crumb-overview')).toBeVisible()",
      "hitRect(page, 'whiteboard', 'whiteboard')",
      '.poll(',
      '.toBe(true)'
    ]) {
      expect(helper, `waitRoomViewSettled 必须包含：${fragment}`).toContain(fragment)
    }

    const cases = [
      { title: '对话 ③：走进平台组站在小甲旁边', page: 'page', tail: [] },
      { title: '对话 ③ English 模式', page: 'english', tail: ["toHaveText('Talk')"] }
    ]
    for (const { title, page, tail } of cases) {
      // 进房之前也有出门点击与 waitSaved，所以从进房那次 waitSaved 起按偏移往后找。
      expectInOrder(avatarCaseBody(spec, title), title, [
        `await waitSaved(${page}, DOOR, 'room-1')`,
        `await waitRoomViewSettled(${page})`,
        `worldMapRoom(${page})`,
        `clickCell(${page}`,
        `await waitSaved(${page}, { x: SEAT.x, y: SEAT.y + 1 }, 'room-1')`,
        "getByTestId('avatar-prompt')",
        ...tail
      ])
    }
  })

  // pixel-actor-interaction 的 openRoomView：原来固定等 400ms 躲 250ms 镜头过渡，负载高时仍可能读到过渡中的热区
  // （变更 fix-e2e-room-wait-and-done-clock）。
  it('e2e-pixel-actor-room-wait：pixel-actor-interaction 进房先等镜头落定再读热区', () => {
    const spec = repoFile('e2e', 'pixel-actor-interaction.spec.ts')
    const helper = /^async function waitRoomViewSettled\(page: Page\): Promise<void> \{\n([\s\S]*?)^\}$/m.exec(spec)?.[1]
    expect(helper, 'e2e/pixel-actor-interaction.spec.ts 里找不到顶层辅助 waitRoomViewSettled(page)').toBeDefined()
    for (const fragment of [
      "getByTestId('floor-view')",
      "getByTestId('crumb-overview')",
      "hitRect(page, 'whiteboard', 'whiteboard')",
      '.poll(',
      '.toBe(true)'
    ]) {
      expect(helper, `waitRoomViewSettled 必须包含：${fragment}`).toContain(fragment)
    }

    const open = /^async function openRoomView\(page: Page\): Promise<WorldMap> \{\n([\s\S]*?)^\}$/m.exec(spec)?.[1]
    expect(open, 'e2e/pixel-actor-interaction.spec.ts 里找不到 openRoomView(page)').toBeDefined()
    expect(open, 'openRoomView 不得再用固定睡眠躲镜头过渡').not.toContain('waitForTimeout(')
    expectInOrder(open!, 'openRoomView', ['await waitRoomViewSettled(page)', 'return worldMapRoom(page)'])
  })

  // pixel-office 动画时钟：打勾期望显示 4 × 150 = 600ms，探针每 25ms 采样一次，并行负载下实测过 446.1ms，450 的下界会误报
  // （变更 fix-e2e-room-wait-and-done-clock）。
  it('e2e-done-clock-tolerance：动画时钟 ①② 的下界为 300ms（容忍并行负载采样延迟），上界与 fadedAt 断言保留', () => {
    const lines = repoFile('e2e', 'pixel-office.spec.ts').split('\n')
    for (const title of ['动画时钟 ①', '动画时钟 ②']) {
      const start = lines.findIndex((line) => /^\s*test\('/.test(line) && line.includes(title))
      expect(start, `e2e/pixel-office.spec.ts 里找不到用例：${title}`).toBeGreaterThan(-1)
      const end = lines.findIndex((line, index) => index > start && /^\s*test\('/.test(line))
      const body = lines.slice(start, end === -1 ? undefined : end).join('\n')
      for (const fragment of [
        'expect(shown).toBeGreaterThanOrEqual(300)',
        'expect(shown).toBeLessThanOrEqual(1100)',
        'expect(probe.fadedAt'
      ]) {
        expect(body, `「${title}」必须包含：${fragment}`).toContain(fragment)
      }
      expect(body, `「${title}」不得把下界收回 450ms`).not.toContain('toBeGreaterThanOrEqual(450)')
    }
  })

  it('e2e-offline-hit-stale-writeback：读请求捕获缓存代际，清除缓存后旧应答不写回读缓存/媒体/消息索引', () => {
    const locate = (file: string, source: string, needle: string, from = 0): number => {
      const at = source.indexOf(needle, from)
      expect(at, `${file} 里位置 ${from} 之后找不到片段：${needle}`).toBeGreaterThan(-1)
      return at
    }
    /** 取 source 中从 head 起到其后第一个 tail 之前的代码块。 */
    const blockOf = (file: string, source: string, head: string, tail: string): string => {
      const start = locate(file, source, head)
      return source.slice(start, locate(file, source, tail, start))
    }

    const indexFile = 'src/main/index.ts'
    const index = repoFile('src', 'main', 'index.ts')
    // 令牌必须在请求发出前取：应答回来后再取，旧应答也会拿到新代际而写回。
    const post = blockOf(indexFile, index, '\n    post: async (', '\n    },\n')
    const capture = locate(`${indexFile} 的 post`, post, 'const cacheEpoch = origin === null ? null : offlineStore.cacheWriteToken(origin)')
    const request = locate(`${indexFile} 的 post`, post, 'await askHome(')
    expect(capture, `${indexFile} 的 post 必须先捕获缓存代际再发请求`).toBeLessThan(request)
    locate(`${indexFile} 的 post`, post, 'cacheRead(origin, endpoint, cacheKey, payload, res.value, cacheEpoch)', request)

    const cacheRead = blockOf(indexFile, index, '\n  const cacheRead = (', '\n  }\n')
    expect(cacheRead, `${indexFile} 的 cacheRead 不得重取当前代际`).not.toContain('cacheWriteToken(')
    for (const [name, count] of [['putReadCache', 3], ['putMedia', 1]] as const) {
      const calls = cacheRead.split('\n').filter((line) => line.includes(`offlineStore.${name}(`))
      expect(calls, `${indexFile} 的 cacheRead 里 ${name} 调用数`).toHaveLength(count)
      for (const call of calls) expect(call, `${indexFile} 的 cacheRead 里 ${name} 必须带代际`).toContain(', Date.now(), epoch)')
    }
    locate(`${indexFile} 的 cacheRead`, cacheRead, 'indexMessages(origin, chatId, chatMessagesOf(value), epoch)')

    const storeFile = 'src/main/pixel-offline.ts'
    const store = repoFile('src', 'main', 'pixel-offline.ts')
    locate(storeFile, store, 'cacheWriteToken(origin: string): number')
    const method = (name: string): string => blockOf(storeFile, store, `\n  ${name}(origin: string`, '\n  }\n')
    expect(method('clearCache'), `${storeFile} 的 clearCache 必须递增代际`).toContain('this.cacheEpochs.set(origin')
    for (const name of ['putReadCache', 'putMedia', 'indexMessages']) {
      expect(method(name), `${storeFile} 的 ${name} 必须拒绝旧代际`).toContain('epoch !== undefined && epoch !== this.cacheWriteToken(origin)')
    }
  })
})
