// 安卓缓存优先上屏的结构断言（fix-offline-first-display）：
// 冷启动与回前台时，本地缓存的团队列表与聊天页要先上屏，连接在后台进行、状态灯如实。根因是 NativeShell 把探活、
// 建会话、gate 与版本/能力读取等阻塞网络 I/O 同步跑在唯一的状态 executor 上，showCachedTeam 的团队上屏与聊天
// 两阶段读的 onCached 都只能排在它后面；start()/onForeground() 还在这个 executor 里等后台同步让出（最长 2 秒）。
// 修法：前台连接把网络阶段交给专用单线程 probeWorker，结果按代际（probeGeneration）回状态 executor 应用，
// stop()/退后台/手动重试/新连接周期都会让旧代际的结果作废；无界面同步（headless）保持原同步路径不变。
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

/** 只允许出现在状态 executor 上的写法：probeWorker 上的两个网络阶段函数体里一个都不许有。 */
const STATE_WRITES: Array<[string, RegExp]> = [
  ['连接状态机', /\bmachine\./],
  ['源同步', /syncOrigin\(/],
  ['诊断上报', /graph\.diagnostics/],
  ['待建会话地址的消费', /consumePendingRawUrl\(/],
  ['状态字段赋值', /\b(team|stateSnapshot|lastState|contentOrigin|versionBanner|capabilities|lastUpdate|lastRemoteVersion|offlineNotice|errorMessage|offlineReconnectActive|refreshing|shownQueueRows)\s*=[^=]/],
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

  it('onForeground() 不再在 executor 里等后台同步，续段校验 !stopped、inForeground 与 offlineRetryGeneration', () => {
    const src = read(appShell)
    const body = methodBody(src, '    fun onForeground() {')
    const dispatch = body.indexOf('probeWorker.execute')
    const idle = body.indexOf('awaitBackgroundSyncIdle()')
    const resumed = body.indexOf('machine.onForeground()')
    expect(dispatch, '等待后台同步必须移到 probeWorker').toBeGreaterThanOrEqual(0)
    expect(idle).toBeGreaterThan(dispatch)
    expect(resumed).toBeGreaterThan(idle)
    expect(body).not.toMatch(/executor\.execute\s*\{\s*awaitBackgroundSyncIdle\(/)
    expect(body.slice(0, resumed)).toContain('if (stopped || !inForeground || offlineRetryGeneration.get() != generation) return@execute')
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
})
