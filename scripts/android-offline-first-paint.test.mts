// 安卓缓存优先上屏的结构断言（fix-offline-first-display）：
// 冷启动与回前台时，本地缓存的团队列表与聊天页要先上屏，连接在后台进行、状态灯如实。根因是 NativeShell 把探活、
// 建会话、gate 与版本/能力读取等阻塞网络 I/O 同步跑在唯一的状态 executor 上，showCachedTeam 的团队上屏与聊天
// 两阶段读的 onCached 都只能排在它后面；start()/onForeground() 还在这个 executor 里等后台同步让出（最长 2 秒）。
// 修法：前台连接把网络阶段交给专用单线程 probeWorker，结果按代际（probeGeneration）回状态 executor 应用，
// stop()/退后台/手动重试/新连接周期都会让旧代际的结果作废；无界面同步（headless）保持原同步路径不变。
// 合并 dev（android-discovery-app）后，绑定家里电脑的连接前检查（home-checkin-async）同样如此：前台把 check-in 的
// 网络与等待交给 probeWorker，结论按代际回 executor 应用；无界面同步保持同步路径（checkInAtHomeSync）。
// 验收返工（home-checkin-rework）：check-in 通过后的版本与能力读取、以及「确认身份」的 askAgain，同样不在状态 executor 上做。
// 实现评审返工（foreground-renewal-guard、home-version-before-gate、home-checkin-cancel）：回前台的续段不再被代际守卫
// 整段丢掉；home 的版本与能力先取完再进 gate；stop() 会中断还在等用户确认的连接前检查。
// R2 复审返工（home-checkin-cancel-all）：在途的连接前检查按连接周期各留一份 Future（集合而非单值），被新周期取代、
// 仍在等用户确认的旧检查也留着，stop() 在交接锁内全部取消并中断；checkIn 抛出的异常兜底为不可达，不再被 submit 吞掉。
// Android :app 没有 Compose 单测环境，本测试按项目既有 scripts/*.test.mts 做法锁定端侧结构契约；
// 「缓存确实先于连接上屏」的时序仍需真机弱网验收。
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const appShell = join(repoRoot, 'android/app/src/main/kotlin/work/keepwriting/dshanywhere/NativeShell.kt')
const read = (path: string): string => readFileSync(path, 'utf8').replaceAll('\r\n', '\n')

/** 切出类内方法体（从 4 空格缩进的签名到下一个同级方法签名之前）。 */
function methodBody(src: string, signature: string): string {
  const start = src.indexOf(signature)
  expect(start, `missing ${signature.trim()}`).toBeGreaterThanOrEqual(0)
  expect(src.indexOf(signature, start + 1), `${signature.trim()} 必须唯一`).toBe(-1)
  const rest = src.slice(start + signature.length)
  const next = rest.search(/\n {4}(?:@[^\n]+\n {4})*(?:(?:override|private|internal|public|suspend)\s+)*fun /)
  return next >= 0 ? src.slice(start, start + signature.length + next) : src.slice(start)
}

const count = (haystack: string, needle: string): number => haystack.split(needle).length - 1

/** 从 openIdx（指向 `{`）起做花括号配对，返回到匹配的 `}` 为止的整段（含两端）。 */
function braceBlock(src: string, openIdx: number): string {
  expect(src[openIdx], 'braceBlock 必须指向 {').toBe('{')
  let depth = 0
  for (let i = openIdx; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}') {
      depth--
      if (depth === 0) return src.slice(openIdx, i + 1)
    }
  }
  throw new Error('花括号不配对')
}

/** idx 处是否落在某个 synchronized(probeHandoff) { … } 块内（交接锁的块用花括号配对切出来，不靠缩进）。 */
function insideProbeHandoffLock(src: string, idx: number): boolean {
  const head = 'synchronized(probeHandoff) {'
  for (let at = src.indexOf(head); at >= 0; at = src.indexOf(head, at + 1)) {
    const open = at + head.length - 1
    const end = open + braceBlock(src, open).length
    if (open > idx) return false
    if (idx >= open && idx < end) return true
  }
  return false
}

/** 只允许出现在状态 executor 上的写法：probeWorker 上的两个网络阶段函数体里一个都不许有。 */
const STATE_WRITES: Array<[string, RegExp]> = [
  ['连接状态机', /\bmachine\./],
  ['源同步', /syncOrigin\(/],
  ['诊断上报', /graph\.diagnostics/],
  ['待建会话地址的消费', /consumePendingRawUrl\(/],
  ['状态字段赋值', /\b(team|stateSnapshot|lastState|contentOrigin|versionBanner|capabilities|lastUpdate|lastRemoteVersion|offlineNotice|errorMessage|offlineReconnectActive|refreshing|shownQueueRows|homeProblem)\s*=[^=]/],
  ['离线查看与重连排期', /\b(enterOffline|onNetworkLayerFailure|scheduleOfflineRetry)\(/],
]

describe('安卓缓存优先上屏（fix-offline-first-display）', () => {
  it('NativeShell 为前台探活提供专用单线程 probeWorker 与代际 probeGeneration', () => {
    const src = read(appShell)
    expect(src).toContain('private val probeGeneration = AtomicLong(0)')
    const worker = src.indexOf('private val probeWorker = work.keepwriting.core.ShutdownTolerantExecutor(')
    expect(worker).toBeGreaterThanOrEqual(0)
    // 专用单线程、守护线程，且关闭后静默丢弃迟到投递（android-shutdown-tolerant-pools）
    const workerDecl = src.slice(worker, src.indexOf(')', src.indexOf('isDaemon = true', worker)))
    expect(workerDecl).toContain('Executors.newSingleThreadExecutor')
    expect(workerDecl).toContain('"dsbot-probe"')
    expect(workerDecl).toContain('isDaemon = true')
  })

  it('probeAndGate 入口先判 headless：无界面同步保持原同步路径，前台路径不再直接探活', () => {
    const src = read(appShell)
    const body = methodBody(src, '    override fun probeAndGate() {')
    const headlessAt = body.indexOf('if (headless)')
    expect(headlessAt, 'probeAndGate 必须先判断 headless').toBeGreaterThanOrEqual(0)
    const branch = body.slice(headlessAt)
    expect(branch, '无界面同步必须原样走同步路径并直接返回').toMatch(/^if \(headless\) \{\s*probeAndGateSync\(\)\s*return\s*\}/)
    const foreground = branch.slice(branch.indexOf('}') + 1)
    expect(foreground, '前台路径不得在状态 executor 上直接探活').not.toContain('DialProbe.probe(')
    expect(foreground, '前台路径不得直接建会话或读 gate').not.toMatch(/nativeSession\.(establish|migrateFromWebViewIfNeeded)\(/)
    expect(foreground).not.toContain('gateOf(')
    const bump = foreground.indexOf('probeGeneration.incrementAndGet()')
    const dispatch = foreground.indexOf('probeWorker.execute')
    expect(bump, '前台路径必须开新代际').toBeGreaterThanOrEqual(0)
    expect(dispatch, '前台路径必须把网络阶段投到 probeWorker').toBeGreaterThanOrEqual(0)
    expect(bump, '先开新代际再投递').toBeLessThan(dispatch)
    expect(foreground, '投递前按 stopped 与代际校验').toMatch(/if \(stopped \|\| probeGeneration\.get\(\) != gen\) return@execute/)
    expect(foreground).toContain('syncOrigin(offline.originOf(clean))')

    // headless=true 的原同步路径原样保留（探活 → 消费地址 → 建会话/迁移 → gate → 版本与能力），不经 probeWorker
    const sync = methodBody(src, '    private fun probeAndGateSync() {')
    expect(sync).toContain('DialProbe.probe(')
    expect(sync).toContain('graph.consumePendingRawUrl()')
    expect(sync).toContain('graph.nativeSession.establish(pendingRaw)')
    expect(sync).toContain('graph.nativeSession.migrateFromWebViewIfNeeded(originOf(clean))')
    expect(sync).toContain('gateOf(clean)')
    expect(sync).toContain('machine.onGate(gate)')
    expect(sync).toContain('checkVersion(clean)')
    expect(sync).not.toContain('probeWorker')
  })

  it('probeWorker 上只做网络 I/O：状态（含待建会话地址的消费）只在 executor 应用，结果先校验 stopped 与代际', () => {
    const src = read(appShell)
    const reach = methodBody(src, '    private fun probeReachability(clean: String, gen: Long) {')
    const gate = methodBody(src, '    private fun probeGate(clean: String, gen: Long, pendingRaw: String?) {')
    expect(reach).toContain('DialProbe.probe(')
    expect(reach).toContain('executor.execute { onProbeReachable(clean, gen, reason) }')
    expect(gate).toContain('graph.nativeSession.establish(pendingRaw)')
    expect(gate).toContain('gateOf(clean)')
    expect(gate).toContain('fetchRemoteVersion(clean)')
    expect(gate).toContain('executor.execute { applyProbeOutcome(clean, gen, result) }')
    for (const [name, body] of [['probeReachability', reach], ['probeGate', gate]] as const) {
      expect(body, `${name} 必须把结果投回状态 executor`).toContain('executor.execute')
      for (const [what, re] of STATE_WRITES) {
        expect(body, `${name} 跑在 probeWorker 上，不得写${what}`).not.toMatch(re)
      }
    }
    // 版本与能力集合：网络读取与状态应用拆开，两段都不在 probeWorker 上碰状态
    const fetchBody = methodBody(src, '    private fun fetchRemoteVersion(clean: String): RemoteVersionInfo {')
    expect(fetchBody).toContain('DsbotApi.buildRequest("update-check")')
    expect(fetchBody).toContain('DsbotApi.buildRequest("hello", DsbotHello.REQUEST_PAYLOAD)')
    for (const [what, re] of STATE_WRITES) {
      expect(fetchBody, `fetchRemoteVersion 跑在 probeWorker 上，不得写${what}`).not.toMatch(re)
    }
    const applyVersion = methodBody(src, '    private fun applyRemoteVersion(info: RemoteVersionInfo) {')
    expect(applyVersion).toContain('capabilities = info.capabilities')
    expect(applyVersion).toContain('versionBanner = DsbotVersions.banner(lastRemoteVersion, capabilities)')
    expect(applyVersion).toContain('mainHandler.post { queueUpdateSupported = true }')
    // 回到 executor 的两个入口都先校验：停用或代际已变的结果一律丢弃
    const guard = /if \(stopped \|\| probeGeneration\.get\(\) != gen\) return/
    const reachable = methodBody(src, '    private fun onProbeReachable(clean: String, gen: Long, reason: ProbeFailure.Reason?) {')
    expect(reachable).toMatch(guard)
    const apply = methodBody(src, '    private fun applyProbeOutcome(clean: String, gen: Long, outcome: ProbeOutcome) {')
    expect(apply).toMatch(guard)
    // 不可达仍走原同步路径的收尾（错误态报告、两连败闸、续排自动重连），且早于「取走待建会话地址」
    const unreachable = reachable.slice(0, reachable.indexOf('synchronized(probeHandoff)'))
    expect(unreachable).toContain('graph.diagnostics.recordLoadError(clean, reason)')
    expect(unreachable).toContain('onNetworkLayerFailure(clean, reason)')
    expect(unreachable).toContain('scheduleOfflineRetry()')
    expect(unreachable).not.toContain('consumePendingRawUrl(')
    // 建会话被拒分流会话失效；建会话的网络失败过两连败闸并续排自动重连
    expect(apply).toContain('machine.onGate(DsbotConnection.NativeGate.AUTH_EXPIRED)')
    expect(apply).toContain('onNetworkLayerFailure(clean, ProbeFailure.Reason.OTHER)')
    expect(apply).toContain('scheduleOfflineRetry()')
    // gate 为 OK 才读版本与能力；应用顺序与原同步路径一致（先 onGate，后版本与能力）
    const onGate = apply.indexOf('machine.onGate(outcome.gate)')
    const version = apply.indexOf('applyRemoteVersion(it)')
    expect(onGate).toBeGreaterThanOrEqual(0)
    expect(version).toBeGreaterThan(onGate)
    expect(gate).toContain('if (gate == DsbotConnection.NativeGate.OK) fetchRemoteVersion(clean) else null')
  })

  it('取走待建会话地址与投递第二段不可分割：stop() 对 probeWorker 只做优雅关闭，取走的 token 地址一定建会话一次', () => {
    const src = read(appShell)
    const reachable = methodBody(src, '    private fun onProbeReachable(clean: String, gen: Long, reason: ProbeFailure.Reason?) {')
    const lock = reachable.indexOf('synchronized(probeHandoff) {')
    // 交接锁块的闭合括号（8 空格缩进；块内的 if 收尾是 12 空格）
    const lockClose = reachable.indexOf('\n        }', lock)
    const consume = reachable.indexOf('graph.consumePendingRawUrl()')
    const dispatch = reachable.indexOf('probeWorker.execute { probeGate(clean, gen, pendingRaw) }')
    expect(lock, '取地址前必须先拿交接锁').toBeGreaterThanOrEqual(0)
    expect(consume).toBeGreaterThan(lock)
    expect(dispatch, '取走地址后必须在同一把锁内投递第二段').toBeGreaterThan(consume)
    expect(dispatch, '取地址与投递第二段都必须在交接锁块内').toBeLessThan(lockClose)
    expect(reachable.slice(lock, dispatch)).toContain('if (!stopped && probeGeneration.get() == gen)')
    expect(count(reachable, 'consumePendingRawUrl()')).toBe(1)

    const stop = methodBody(src, '    override fun stop() {')
    const stopLock = stop.indexOf('synchronized(probeHandoff)')
    expect(stopLock).toBeGreaterThanOrEqual(0)
    expect(stop.slice(stopLock, stop.indexOf('}', stopLock))).toContain('stopped = true')
    // 入队的第二段要跑完建会话：不能用 shutdownNow()（会清空队列），已取走的 token 地址只此一份
    expect(stop).toContain('probeWorker.shutdown()')
    expect(stop).not.toContain('probeWorker.shutdownNow()')

    // 第二段：带着已取走的地址时先建会话、不看代际；建完会话若已过期就不再往下走
    const gate = methodBody(src, '    private fun probeGate(clean: String, gen: Long, pendingRaw: String?) {')
    expect(gate).toContain('if (pendingRaw == null && !probeCurrent(gen)) return')
    expect(gate.indexOf('graph.nativeSession.establish(pendingRaw)')).toBeLessThan(gate.indexOf('if (!probeCurrent(gen)) return'))
    expect(methodBody(src, '    private fun probeCurrent(gen: Long): Boolean = ')).toContain('!stopped && probeGeneration.get() == gen')
  })

  it('start() 先上屏缓存团队，等待后台同步与连接不再占用状态 executor', () => {
    const src = read(appShell)
    const body = methodBody(src, '    override fun start() {')
    const show = body.indexOf('showCachedTeam()')
    const dispatch = body.indexOf('probeWorker.execute')
    const idle = body.indexOf('awaitBackgroundSyncIdle()')
    const connect = body.indexOf('machine.beginConnect()')
    expect(show, 'start 必须调用 showCachedTeam()').toBeGreaterThanOrEqual(0)
    expect(dispatch, '等待后台同步必须移到 probeWorker').toBeGreaterThanOrEqual(0)
    expect(idle).toBeGreaterThan(dispatch)
    expect(connect).toBeGreaterThan(idle)
    // 缓存上屏先于阻塞等待；executor 里只留回投的连接续段，且先校验 !stopped 再连接
    expect(show).toBeLessThan(idle)
    expect(body).not.toMatch(/executor\.execute\s*\{\s*awaitBackgroundSyncIdle\(/)
    expect(body.indexOf('if (stopped) return@execute')).toBeLessThan(connect)
  })

  it('onForeground() 不再在 executor 里等后台同步；外层续段只校验 !stopped 与 inForeground（foreground-renewal-guard），内层首探才看代际', () => {
    const src = read(appShell)
    const body = methodBody(src, '    fun onForeground() {')
    const dispatch = body.indexOf('probeWorker.execute')
    const idle = body.indexOf('awaitBackgroundSyncIdle()')
    // 锚定代码行（行首只有空白）：注释里也会提到 machine.onForeground()
    const resumed = body.search(/\n\s+machine\.onForeground\(\)\n/)
    expect(dispatch, '等待后台同步必须移到 probeWorker').toBeGreaterThanOrEqual(0)
    expect(idle).toBeGreaterThan(dispatch)
    expect(resumed, '回前台续段必须调用 machine.onForeground()').toBeGreaterThan(idle)
    expect(body).not.toMatch(/executor\.execute\s*\{\s*awaitBackgroundSyncIdle\(/)
    // foreground-renewal-guard：machine.onForeground() 之前的那段只看「还活着且仍在前台」。弱网下探活占着 probeWorker 时，
    // 续段要排队；排队期间的重试、发消息或网络变化都会递增 offlineRetryGeneration，不能因此把 machine.onForeground()
    // 整段丢掉——状态机会一直以为自己在后台，feed 轮换后停在连接中、不再自动重连
    const outer = body.slice(0, resumed)
    expect(outer).toContain('if (stopped || !inForeground) return@execute')
    expect(outer, '外层续段不得按 offlineRetryGeneration 丢弃').not.toContain('offlineRetryGeneration.get() != generation')
    expect(count(outer, 'return@execute'), 'machine.onForeground() 之前只允许这一个守卫').toBe(1)
    // 内层（reconnectWorker 上的回前台首探）仍按代际守卫：被取代的首探不跑，且守卫早于 onRetryTick
    const inner = body.slice(body.indexOf('reconnectWorker.execute {'))
    const innerGuard = inner.indexOf('if (stopped || !inForeground || offlineRetryGeneration.get() != generation) return@execute')
    expect(innerGuard).toBeGreaterThanOrEqual(0)
    expect(innerGuard).toBeLessThan(inner.indexOf('reconnectCoordinator.onRetryTick()'))
    expect(count(body, 'reconnectCoordinator.onRetryTick()')).toBe(1)
  })

  it('stop()/onBackground()/retry() 递增 probeGeneration，旧代际的探活结果作废', () => {
    const src = read(appShell)
    for (const signature of ['    override fun stop() {', '    fun onBackground() {', '    fun retry() {']) {
      expect(methodBody(src, signature), `${signature.trim()} 必须递增 probeGeneration`).toContain('probeGeneration.incrementAndGet()')
    }
    // 手动重试：作废在途探活发生在重新连接之前
    const retry = methodBody(src, '    fun retry() {')
    expect(retry.indexOf('probeGeneration.incrementAndGet()')).toBeLessThan(retry.indexOf('machine.beginConnect()'))
  })

  it('showCachedTeam 仍是读库在读线程、上屏在 executor，且不通知连接状态机（不把缓存当在线）', () => {
    const src = read(appShell)
    const body = methodBody(src, '    private fun showCachedTeam() {')
    expect(body).toContain('readExecutor.execute')
    expect(body).toContain('executor.execute')
    expect(body).toContain('applyTeamContent(full, origin)')
    expect(body).not.toMatch(/\bmachine\./)
    expect(body).not.toContain('onStatus(')
  })

  it('home-checkin-async：绑定家里电脑时前台连接前检查交给 probeWorker，状态 executor 不再同步等 check-in', () => {
    const src = read(appShell)
    const body = methodBody(src, '    override fun probeAndGate() {')
    const headlessAt = body.indexOf('if (headless)')
    expect(headlessAt, 'probeAndGate 必须先判断 headless').toBeGreaterThanOrEqual(0)
    const foreground = body.slice(headlessAt)
    // check-in 会刷新发现、确认登录，前台时还会等用户确认身份：这些都不能在状态 executor 上同步做
    expect(foreground, '前台路径不得在状态 executor 上同步做连接前检查').not.toMatch(/checkInAtHome(Sync)?\(\)/)
    expect(foreground, '前台路径不得直接调 home.checkIn').not.toContain('graph.home.checkIn(')
    const bump = foreground.indexOf('probeGeneration.incrementAndGet()')
    const bound = foreground.indexOf('if (graph.home.bound)')
    const dispatch = foreground.indexOf('probeWorker.submit { probeHomeCheckIn(gen) }')
    expect(bound, '前台路径必须在 executor 上判断是否绑定了家里电脑').toBeGreaterThan(headlessAt)
    expect(dispatch, '绑定后必须把连接前检查投到 probeWorker').toBeGreaterThan(bound)
    expect(bump, '连接前检查同样要开新代际：先开代际再投递').toBeGreaterThan(headlessAt)
    expect(bump).toBeLessThan(dispatch)
    // home 分支投递后直接返回，不落入非 home 的拨号探活
    const afterDispatch = foreground.slice(dispatch + 'probeWorker.submit { probeHomeCheckIn(gen) }'.length)
    const homeReturn = afterDispatch.indexOf('return')
    expect(homeReturn, 'home 分支投递后必须直接返回').toBeGreaterThanOrEqual(0)
    expect(afterDispatch.slice(0, homeReturn), '投递与 return 之间只允许闭合括号（登记 Future 的锁块）').toMatch(/^[\s)}]*$/)
    // 只有非 home 分支清空「绑定后不能继续的原因」，且仍在 executor 上（homeProblem 只在 executor 写）
    const clear = foreground.indexOf('homeProblem = null')
    const reach = foreground.indexOf('probeReachability(clean, gen)')
    expect(clear).toBeGreaterThan(bound)
    expect(clear).toBeLessThan(reach)
  })

  it('home-checkin-async：probeHomeCheckIn 在 probeWorker 上只做连接前检查的网络与等待，不写任何状态', () => {
    const src = read(appShell)
    const probe = methodBody(src, '    private fun probeHomeCheckIn(gen: Long) {')
    const guard = probe.indexOf('if (!probeCurrent(gen)) return')
    const checkIn = probe.indexOf('graph.home.checkIn(foreground = !headless && inForeground)')
    // 排队期间已被取代或连接已停用：不再白跑一次网络，也不再弹确认
    expect(guard, '连接前检查前先确认仍属于当前连接周期').toBeGreaterThanOrEqual(0)
    expect(checkIn).toBeGreaterThanOrEqual(0)
    expect(guard).toBeLessThan(checkIn)
    expect(probe).toContain('executor.execute { applyHomeCheckIn(gen, result) }')
    expect(count(probe, 'graph.home.checkIn(')).toBe(1)
    for (const [what, re] of STATE_WRITES) {
      expect(probe, `probeHomeCheckIn 跑在 probeWorker 上，不得写${what}`).not.toMatch(re)
    }
    for (const [what, needle] of [
      ['刷新家里地址', 'refreshHomeAddresses('],
      ['结束刷新指示', 'endRefresh('],
      ['读版本与能力', 'checkVersion('],
      ['消费待建会话地址', 'consumePendingRawUrl('],
    ] as const) {
      expect(probe, `probeHomeCheckIn 跑在 probeWorker 上，不得${what}`).not.toContain(needle)
    }
  })

  it('home-checkin-async：连接前检查的结论回状态 executor 才应用，先校验 stopped 与代际，各分支与无界面同步路径一致', () => {
    const src = read(appShell)
    const apply = methodBody(src, '    private fun applyHomeCheckIn(gen: Long, result: HomeAccess.CheckIn) {')
    const guard = apply.indexOf('if (stopped || probeGeneration.get() != gen) return')
    expect(guard, '应用结论前必须先校验 stopped 与代际').toBeGreaterThanOrEqual(0)
    // 一切状态应用都在守卫之后，顺序与 dev 的同步路径一致：刷新地址 → 取地址 → 源同步 → 记录不能继续的原因 → 分支
    const refresh = apply.indexOf('graph.refreshHomeAddresses()')
    const clean = apply.indexOf('val clean = graph.cleanUrl ?: return')
    const origin = apply.indexOf('syncOrigin(offline.originOf(clean))')
    const problem = apply.indexOf('homeProblem = result.takeIf { it != HomeAccess.CheckIn.Ready && it !is HomeAccess.CheckIn.Unreachable }')
    const steps = [guard, refresh, clean, origin, problem]
    for (let i = 1; i < steps.length; i += 1) {
      expect(steps[i], `第 ${i} 步必须在守卫之后，且顺序不变`).toBeGreaterThan(steps[i - 1])
    }
    // Ready：只投版本与能力的读取（home-version-before-gate 起进 gate 也挪到 probeHomeVersion 的 executor 续段里，细见下方用例）
    const ready = apply.indexOf('HomeAccess.CheckIn.Ready -> {')
    const version = apply.indexOf('probeWorker.execute { probeHomeVersion(clean, gen) }')
    expect(ready, 'Ready 分支').toBeGreaterThan(problem)
    expect(version, 'Ready 分支必须投出版本与能力的读取').toBeGreaterThan(ready)
    // Unreachable：错误态报告 → 网络层失败（两连败闸）→ 续排自动重连
    const unreachable = apply.indexOf('is HomeAccess.CheckIn.Unreachable -> {')
    const record = apply.indexOf('graph.diagnostics.recordLoadError(clean, result.reason)')
    const failure = apply.indexOf('onNetworkLayerFailure(clean, result.reason)')
    const retry = apply.indexOf('scheduleOfflineRetry()')
    expect(unreachable, 'Unreachable 分支').toBeGreaterThan(version)
    expect(record, '不可达必须产生错误态报告').toBeGreaterThan(unreachable)
    expect(failure, '不可达必须按网络层失败处理').toBeGreaterThan(record)
    expect(retry, '不可达必须续排自动重连').toBeGreaterThan(failure)
    // 其余（要确认身份、重新绑定、有人冒充）：结束刷新并分流会话失效，原因由 homeProblem 给出
    const otherwise = apply.indexOf('else -> {')
    const endRefresh = apply.indexOf('endRefresh()')
    const expired = apply.indexOf('machine.onGate(DsbotConnection.NativeGate.AUTH_EXPIRED)')
    expect(otherwise, '其余结论的分支').toBeGreaterThan(retry)
    expect(endRefresh).toBeGreaterThan(otherwise)
    expect(expired).toBeGreaterThan(endRefresh)
    // 前台应用不做无界面同步的「记结果收尾」：那条路径只属于 checkInAtHomeSync
    expect(apply).not.toContain('failHeadless(')
  })

  it('home-checkin-async：无界面同步保持同步路径（graph.home.bound → checkInAtHomeSync），探活沿用 dev 的 graph.connector', () => {
    const src = read(appShell)
    const sync = methodBody(src, '    private fun probeAndGateSync() {')
    const head = sync.slice(sync.indexOf('{') + 1, sync.indexOf('homeProblem = null'))
    expect(head.trimStart(), '无界面同步路径开头必须先判断是否绑定了家里电脑').toMatch(
      /^if \(graph\.home\.bound\) \{\s*checkInAtHomeSync\(\)\s*return\s*\}/,
    )
    expect(sync).not.toContain('probeWorker')
    expect(sync).not.toContain('executor.execute')
    // dev 原来的同步 checkInAtHome 已改名，且只被这条同步路径调用一次
    expect(src).not.toMatch(/\bcheckInAtHome\(/)
    expect(src.match(/(?<!fun )checkInAtHomeSync\(\)/g)?.length, 'checkInAtHomeSync 只能有一个调用点（无界面同步路径）').toBe(1)
    expect(sync.match(/(?<!fun )checkInAtHomeSync\(\)/g)?.length).toBe(1)
    const checkIn = methodBody(src, '    private fun checkInAtHomeSync() {')
    expect(checkIn).toContain('graph.home.checkIn(foreground = !headless && inForeground)')
    expect(checkIn).toContain('if (headless) failHeadless(BackgroundSyncPolicy.SyncResult.UNREACHABLE)')
    expect(checkIn).toContain('homeProblem = result.takeIf { it != HomeAccess.CheckIn.Ready && it !is HomeAccess.CheckIn.Unreachable }')
    expect(checkIn).not.toContain('probeWorker')
    // 探活拨号：前台第一段与同步路径都用 dev 的 graph.connector（发往家里主机名的连接走家里的路线），不再手工拼 nativeDial
    const reach = methodBody(src, '    private fun probeReachability(clean: String, gen: Long) {')
    expect(reach).toContain('DialProbe.probe(clean, graph.connector)')
    expect(sync).toContain('DialProbe.probe(clean, graph.connector)')
    expect(reach).not.toContain('nativeDial.dial')
    expect(sync).not.toContain('nativeDial.dial')
  })

  it('home-checkin-rework：check-in 通过后版本与能力的读取也交给 probeWorker，状态 executor 不再同步做 checkVersion 的两次网络', () => {
    const src = read(appShell)
    const apply = methodBody(src, '    private fun applyHomeCheckIn(gen: Long, result: HomeAccess.CheckIn) {')
    // update-check 与 hello 两个请求各自读超时 10 秒：不能留在状态 executor 上
    expect(apply, 'applyHomeCheckIn 跑在状态 executor 上，不得调用同步的 checkVersion').not.toContain('checkVersion(')
    expect(apply, 'applyHomeCheckIn 不得直接读版本与能力').not.toContain('fetchRemoteVersion(')
    const ready = apply.indexOf('HomeAccess.CheckIn.Ready -> {')
    const dispatch = apply.indexOf('probeWorker.execute { probeHomeVersion(clean, gen) }')
    const unreachable = apply.indexOf('is HomeAccess.CheckIn.Unreachable -> {')
    // home-version-before-gate：进 gate 挪到版本取完之后（见下方用例），这里不再出现
    expect(apply, 'applyHomeCheckIn 不得直接进 gate').not.toContain('machine.onGate(DsbotConnection.NativeGate.OK)')
    expect(dispatch, 'Ready 分支必须把版本与能力的读取投到 probeWorker').toBeGreaterThan(ready)
    expect(dispatch, '读取只在 Ready 分支投递').toBeLessThan(unreachable)
    // 其余两个分支不受返工影响：家里不可达过两连败闸并续排；要确认身份等仍结束刷新并分流会话失效
    expect(apply).toContain('onNetworkLayerFailure(clean, result.reason)')
    expect(apply).toContain('scheduleOfflineRetry()')
    expect(apply).toContain('endRefresh()')
    expect(apply).toContain('machine.onGate(DsbotConnection.NativeGate.AUTH_EXPIRED)')
    // 无界面同步的同步路径保持原样：仍在调用线程上同步读版本与能力，不经 probeWorker
    const syncCheckIn = methodBody(src, '    private fun checkInAtHomeSync() {')
    const syncOk = syncCheckIn.indexOf('machine.onGate(DsbotConnection.NativeGate.OK)')
    const syncVersion = syncCheckIn.indexOf('checkVersion(clean)')
    expect(syncVersion, '无界面同步路径仍同步 checkVersion').toBeGreaterThan(syncOk)
    expect(syncCheckIn).not.toContain('probeWorker')
  })

  it('home-checkin-rework：probeHomeVersion 在 probeWorker 上只读网络、回 executor 按代际应用；确认身份的 askAgain 也排到 probeWorker', () => {
    const src = read(appShell)
    const probe = methodBody(src, '    private fun probeHomeVersion(clean: String, gen: Long) {')
    const guard = probe.indexOf('if (!probeCurrent(gen)) return')
    const fetch = probe.indexOf('val remote = fetchRemoteVersion(clean)')
    const back = probe.indexOf('executor.execute')
    // 排队期间已被取代或连接已停用：不再白跑两次网络
    expect(guard, '读版本前先确认仍属于当前连接周期').toBeGreaterThanOrEqual(0)
    expect(fetch).toBeGreaterThan(guard)
    // 读到结果时连接可能已被取代：回到 executor 再查一次代际才应用
    const backGuard = probe.indexOf('if (probeCurrent(gen))', back)
    expect(back, '结果必须投回状态 executor').toBeGreaterThan(fetch)
    expect(backGuard, '回到 executor 后必须再查一次代际').toBeGreaterThan(back)
    expect(count(probe, 'fetchRemoteVersion(')).toBe(1)
    expect(count(probe, 'applyRemoteVersion(')).toBe(1)
    // probeWorker 上执行的那一段（投回 executor 之前）不写任何状态；进 gate 与应用都在投回去的续段里
    const onWorker = probe.slice(0, back)
    for (const [what, re] of STATE_WRITES) {
      expect(onWorker, `probeHomeVersion 跑在 probeWorker 上的部分不得写${what}`).not.toMatch(re)
    }
    expect(onWorker).not.toContain('machine.onGate(')

    // askAgain 持 HomeAccess 的 flow 锁：与 checkIn 同在 probeWorker 上串行，不占状态 executor
    const confirm = methodBody(src, '    fun confirmIdentity() {')
    const ask = confirm.indexOf('probeWorker.execute { graph.home.askAgain() }')
    expect(ask, 'askAgain 必须排到 probeWorker').toBeGreaterThanOrEqual(0)
    expect(confirm, 'confirmIdentity 不得在状态 executor 上等 flow 锁').not.toContain('executor.execute')
    // 先排 askAgain 再重试：单线程 probeWorker 上它排在旧 checkIn 之后、重试触发的新 checkIn 之前
    expect(ask).toBeLessThan(confirm.indexOf('retry()'))
    expect(count(confirm, 'retry()')).toBe(1)
  })

  it('home-version-before-gate：home 先在 probeWorker 取完版本与能力，再回 executor 先进 gate 后应用，feed 首帧 hello 不会再触发同步重读', () => {
    const src = read(appShell)
    const apply = methodBody(src, '    private fun applyHomeCheckIn(gen: Long, result: HomeAccess.CheckIn) {')
    const probe = methodBody(src, '    private fun probeHomeVersion(clean: String, gen: Long) {')
    // 进 gate 会开 feed：能力集合还是 LEGACY 时首帧 hello 先到，onFeedHello 就会在状态 executor 上同步重读版本
    const readyAt = apply.indexOf('HomeAccess.CheckIn.Ready -> {')
    const unreachable = apply.indexOf('is HomeAccess.CheckIn.Unreachable -> {')
    const ready = apply.slice(readyAt, unreachable)
    expect(ready, 'Ready 分支不得进 gate').not.toMatch(/\bmachine\./)
    expect(ready).toContain('probeWorker.execute { probeHomeVersion(clean, gen) }')
    // 顺序：取版本 → 投回 executor → 查代际 → 进 gate → 应用
    const fetch = probe.indexOf('val remote = fetchRemoteVersion(clean)')
    const back = probe.indexOf('executor.execute')
    const backGuard = probe.indexOf('if (probeCurrent(gen))', back)
    const gate = probe.indexOf('machine.onGate(DsbotConnection.NativeGate.OK)')
    const version = probe.indexOf('applyRemoteVersion(remote)')
    const steps = [fetch, back, backGuard, gate, version]
    for (let i = 1; i < steps.length; i += 1) {
      expect(steps[i], `第 ${i} 步必须在上一步之后`).toBeGreaterThan(steps[i - 1])
    }
    // 进 gate 与应用在同一个续段里，且都在代际守卫之内
    expect(probe.slice(back)).toMatch(
      /^executor\.execute \{\s*if \(probeCurrent\(gen\)\) \{\s*machine\.onGate\(DsbotConnection\.NativeGate\.OK\)\s*applyRemoteVersion\(remote\)\s*\}\s*\}/,
    )
    // 与非 home 路径同一顺序：先 gate，后版本与能力
    const applyProbe = methodBody(src, '    private fun applyProbeOutcome(clean: String, gen: Long, outcome: ProbeOutcome) {')
    expect(applyProbe.indexOf('machine.onGate(outcome.gate)')).toBeLessThan(applyProbe.indexOf('applyRemoteVersion(it)'))
  })

  it('home-checkin-cancel：等用户确认的连接前检查留着 Future，stop() 在交接锁内中断它；probeWorker 仍只做优雅关闭', () => {
    const src = read(appShell)
    // R2 返工起是 Future 集合（home-checkin-cancel-all）：每个连接周期各留一份，不覆盖被取代的旧检查
    expect(src).toContain('private val homeCheckInFuture = mutableSetOf<Future<*>>()')
    // 提交与登记都在交接锁内，且停用后不再提交：stop() 不会夹在「提交」与「登记」之间漏掉取消
    const body = methodBody(src, '    override fun probeAndGate() {')
    const foreground = body.slice(body.indexOf('if (headless)'))
    const submit = foreground.indexOf('homeCheckInFuture.add(probeWorker.submit { probeHomeCheckIn(gen) })')
    expect(submit, '连接前检查必须用 submit 提交并登记 Future').toBeGreaterThanOrEqual(0)
    expect(foreground, '不再用 execute 提交连接前检查').not.toContain('probeWorker.execute { probeHomeCheckIn(')
    const lock = foreground.lastIndexOf('synchronized(probeHandoff) {', submit)
    expect(lock, '提交前必须先拿交接锁').toBeGreaterThanOrEqual(0)
    const lockClose = foreground.indexOf('\n        }', lock)
    expect(submit, '提交与登记必须在交接锁块内').toBeLessThan(lockClose)
    expect(foreground.slice(lock, submit)).toContain('if (!stopped)')

    // stop()：交接锁内先置停用位、作废代际，再取消并中断在途的检查
    const stop = methodBody(src, '    override fun stop() {')
    const stopLock = stop.indexOf('synchronized(probeHandoff) {')
    const block = stop.slice(stopLock, stop.indexOf('\n        }', stopLock))
    const halted = block.indexOf('stopped = true')
    const bumped = block.indexOf('probeGeneration.incrementAndGet()')
    const cancel = block.indexOf('homeCheckInFuture.forEach { it.cancel(true) }')
    expect(halted).toBeGreaterThanOrEqual(0)
    expect(bumped, '先作废代际').toBeGreaterThan(halted)
    expect(cancel, '必须在交接锁内取消并中断在途的连接前检查').toBeGreaterThan(bumped)
    // 只取消这一项：已入队的 token 第二段要跑完，probeWorker 仍是优雅关闭
    expect(stop).toContain('probeWorker.shutdown()')
    expect(stop).not.toContain('probeWorker.shutdownNow()')

    // 结论回到 executor 先过守卫；Future 集合不在这里清理（home-checkin-cancel-all：在这里清会漏掉仍在途的旧检查）
    const apply = methodBody(src, '    private fun applyHomeCheckIn(gen: Long, result: HomeAccess.CheckIn) {')
    const guard = apply.indexOf('if (stopped || probeGeneration.get() != gen) return')
    expect(guard).toBeGreaterThanOrEqual(0)
    expect(apply, '应用结论时不得清理在途检查的 Future 集合').not.toContain('homeCheckInFuture')
    expect(count(src, 'cancel(true)')).toBe(1)
  })

  it('home-checkin-cancel-all：在途的连接前检查每一份都留着 Future（集合而非单值），提交只先清已完成的再加入，不覆盖被取代的旧检查', () => {
    const src = read(appShell)
    // 被新周期取代的旧检查不会自己结束（等用户确认时仍占着 HomeAccess 的流程锁）：单值引用会把它丢掉，stop() 就中断不到它
    expect(src).toContain('private val homeCheckInFuture = mutableSetOf<Future<*>>()')
    expect(src, '不再用单值引用存 Future').not.toContain('AtomicReference<Future')
    const body = methodBody(src, '    override fun probeAndGate() {')
    const bound = body.indexOf('if (graph.home.bound)')
    const lockAt = body.indexOf('synchronized(probeHandoff) {', bound)
    expect(lockAt, 'home 分支必须在交接锁内提交').toBeGreaterThanOrEqual(0)
    const lockBlock = braceBlock(body, lockAt + 'synchronized(probeHandoff) '.length)
    const live = lockBlock.indexOf('if (!stopped)')
    const prune = lockBlock.indexOf('homeCheckInFuture.removeAll { it.isDone }')
    const add = lockBlock.indexOf('homeCheckInFuture.add(probeWorker.submit { probeHomeCheckIn(gen) })')
    expect(live, '停用一旦开始不再提交').toBeGreaterThanOrEqual(0)
    expect(prune, '提交前先清掉已完成的检查').toBeGreaterThan(live)
    expect(add, '新的检查加入集合，而不是覆盖成单值').toBeGreaterThan(prune)
    // 只清「已完成」的：提交前清空整个集合等于丢掉仍在途的旧检查；也不得用单值的 set/赋值
    expect(lockBlock, '提交时不得清空集合').not.toContain('homeCheckInFuture.clear()')
    expect(lockBlock, '提交时不得把 Future 存成单值').not.toMatch(/homeCheckInFuture\.set\(|homeCheckInFuture\s*=[^=]/)
    // home 分支里集合只写这两处（先清已完成、再加入新的）
    const homeBranch = body.slice(bound, body.indexOf('\n        }', bound))
    expect(count(homeBranch, 'homeCheckInFuture')).toBe(2)
  })

  it('home-checkin-cancel-all：stop() 在交接锁内对全部在途检查 cancel(true) 再清空；集合只在交接锁内读写，applyHomeCheckIn 不碰它', () => {
    const src = read(appShell)
    const stop = methodBody(src, '    override fun stop() {')
    const stopLock = stop.indexOf('synchronized(probeHandoff) {')
    expect(stopLock, 'stop() 必须拿交接锁').toBeGreaterThanOrEqual(0)
    const block = braceBlock(stop, stopLock + 'synchronized(probeHandoff) '.length)
    const halted = block.indexOf('stopped = true')
    const bumped = block.indexOf('probeGeneration.incrementAndGet()')
    const cancelAll = block.indexOf('homeCheckInFuture.forEach { it.cancel(true) }')
    const cleared = block.indexOf('homeCheckInFuture.clear()')
    expect(halted).toBeGreaterThanOrEqual(0)
    expect(bumped, '先作废代际').toBeGreaterThan(halted)
    expect(cancelAll, '必须对集合里的每一项取消并中断：被取代、仍在等用户确认的旧检查也在里面').toBeGreaterThan(bumped)
    expect(cleared, '全部取消之后再清空').toBeGreaterThan(cancelAll)
    // 不是只取消最新一个：不得挑最后一项/第一项，也不得先清空再取消（那样一项都取消不到）
    expect(block, '不得只取消最新一个或用单值引用').not.toMatch(/\.last\(\)|lastOrNull|\.first\(\)|firstOrNull|\.single\(\)|singleOrNull|maxBy|minBy|getAndSet|\.set\(/)
    // 只取消这些：已入队的 token 第二段要跑完，probeWorker 仍是优雅关闭
    expect(stop).toContain('probeWorker.shutdown()')
    expect(stop).not.toContain('probeWorker.shutdownNow()')
    // 集合只在交接锁内读写：声明之外的每一处出现都必须落在某个 synchronized(probeHandoff) 块里
    const decl = src.indexOf('private val homeCheckInFuture')
    expect(decl).toBeGreaterThanOrEqual(0)
    const outside: string[] = []
    for (let at = src.indexOf('homeCheckInFuture'); at >= 0; at = src.indexOf('homeCheckInFuture', at + 1)) {
      if (at !== decl + 'private val '.length && !insideProbeHandoffLock(src, at)) outside.push(src.slice(at, at + 50).split('\n')[0])
    }
    expect(outside, 'Future 集合只能在交接锁内读写').toEqual([])
    expect(count(src, 'homeCheckInFuture.clear()'), '只在 stop() 清空一次').toBe(1)
    // 结论回到 executor 不清理集合：在这里清会漏掉仍在途的旧检查
    const apply = methodBody(src, '    private fun applyHomeCheckIn(gen: Long, result: HomeAccess.CheckIn) {')
    expect(apply.indexOf('if (stopped || probeGeneration.get() != gen) return')).toBeGreaterThanOrEqual(0)
    expect(apply, 'applyHomeCheckIn 不得清理 Future 集合').not.toContain('homeCheckInFuture')
    expect(count(src, 'cancel(true)')).toBe(1)
  })

  it('home-checkin-cancel-all：probeHomeCheckIn 对 checkIn 抛出的异常兜底为 Unreachable(OTHER) 并照常回 executor，日志不带正文', () => {
    const src = read(appShell)
    const probe = methodBody(src, '    private fun probeHomeCheckIn(gen: Long) {')
    // submit 会吞掉未捕获的异常：不兜底，连接就静默停在「连接中」
    const guard = probe.indexOf('if (!probeCurrent(gen)) return')
    const tryAt = probe.indexOf('try {')
    const checkIn = probe.indexOf('graph.home.checkIn(foreground = !headless && inForeground)')
    const catchAt = probe.indexOf('} catch (e: Exception) {')
    const logAt = probe.indexOf('android.util.Log.w(')
    const fallback = probe.indexOf('HomeAccess.CheckIn.Unreachable(ProbeFailure.Reason.OTHER)')
    const deliver = probe.indexOf('executor.execute { applyHomeCheckIn(gen, result) }')
    expect(guard).toBeGreaterThanOrEqual(0)
    expect(tryAt, '连接前检查必须在 try 里').toBeGreaterThan(guard)
    expect(tryAt).toBeLessThan(checkIn)
    expect(checkIn).toBeLessThan(catchAt)
    expect(catchAt, '必须兜底 checkIn 抛出的 Exception').toBeGreaterThanOrEqual(0)
    expect(logAt, '兜底时留一条日志').toBeGreaterThan(catchAt)
    expect(fallback, '兜底结论必须是 Unreachable(OTHER)：走既有的网络层失败处理').toBeGreaterThan(logAt)
    expect(fallback).toBeLessThan(deliver)
    expect(deliver, '兜底后照常把结论回状态 executor').toBeGreaterThanOrEqual(0)
    expect(count(probe, 'graph.home.checkIn(')).toBe(1)
    // 不打印 token/正文/密钥：日志只带异常类型，不带 message
    const logLine = probe.slice(logAt, probe.indexOf('\n', logAt))
    expect(logLine, '日志只带异常类型').toContain('e.javaClass.simpleName')
    expect(logLine, '日志不得带异常正文').not.toContain('e.message')
    expect(probe, '兜底处不得把异常正文写进别的日志').not.toContain('${e.message}')
    // 兜底仍在 probeWorker 上，不写状态
    for (const [what, re] of STATE_WRITES) {
      expect(probe, `probeHomeCheckIn 跑在 probeWorker 上，不得写${what}`).not.toMatch(re)
    }
  })
})
