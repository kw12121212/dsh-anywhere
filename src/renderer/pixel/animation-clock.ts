// 动画时钟（纯逻辑、可注入，风格同 scheduler.ts）：页面可见期间每 150 毫秒给出一拍，不可见时不排定时器，
// 恢复可见时补一拍再继续。定时器、当前时间与可见性都经接口注入，渲染层只做接线。
// 节拍推进条件、取帧与格间偏移也都是纯函数：时钟的推进条件是最容易写错的地方，放在 node 侧单测里锁定。
// 规格依据：pixel-office-animation-clock（可见期间常驻低频时钟；没有可见动画不重绘；隐藏即停）。

import { type Cell } from '../../main/scene/layout'
import { type Scene } from '../../main/scene/scene'

/** 节拍间隔（毫秒）。里程碑 intake animation-clock-rate 拍板约 150 到 250；沿用现状值，走动仍是 150 毫秒一格。 */
export const BEAT_MS = 150

export interface AnimationClockEnv {
  setTimer(callback: () => void, ms: number): unknown
  clearTimer(handle: unknown): void
  now(): number
  isVisible(): boolean
}

export interface AnimationClock {
  /** 开始走时：可见即排第一拍。 */
  start(): void
  /** 窗口隐藏或最小化：停止并清掉排队中的拍。 */
  pause(): void
  /** 恢复可见：立即补一拍，然后按节拍继续。 */
  resume(): void
  /** 当前是否有排队中的一拍。 */
  pending(): boolean
  dispose(): void
}

export function createAnimationClock(env: AnimationClockEnv, onBeat: () => void): AnimationClock {
  let handle: unknown = null
  let started = false
  let disposed = false
  const clear = (): void => {
    if (handle !== null) {
      env.clearTimer(handle)
      handle = null
    }
  }
  const schedule = (): void => {
    if (disposed || !started || !env.isVisible()) return // 不可见时不排定时器
    if (handle !== null) return
    handle = env.setTimer(() => {
      handle = null
      if (!started || !env.isVisible()) return // 不可见期间到期的拍不推进，也不续排
      onBeat()
      schedule()
    }, BEAT_MS)
  }
  return {
    start() {
      started = true
      schedule()
    },
    pause() {
      started = false
      clear()
    },
    resume() {
      started = true
      if (disposed || !env.isVisible()) return
      onBeat() // 恢复可见补一拍
      schedule()
    },
    pending() {
      return handle !== null
    },
    dispose() {
      disposed = true
      started = false
      clear()
    }
  }
}

/**
 * 场景 tick 是否需要加一：有 Bot 在走动，或场景里存在处于空闲状态（idle）的 Bot，或某 Bot 的 doneSeen 里存在
 * 「当前 tick 减首次观察 tick 小于 doneTicks」的委派（完成态未满）。空闲 Bot 让 tick 持续推进，以便按场景规格
 * states-idle-stroll 踱步（electron-office-idle-stroll）；Agent 不踱步，只有 Agent 时不推进。
 * 场景里有巡游类环境生物（species 为 dog 或 butterfly）时同样推进，生物才能按步长巡游（pixel-office-ambient-actors）：
 * 按物种是否存在判定，与 cell 是否为 null 无关，被挤走的生物下一 tick 才能回到锚点。
 * 减少动态效果与 quiet 下条件不变（场景规格 states-reduced-motion 的 affectsScene=false）。
 */
export function needsSceneTick(scene: Scene, doneTicks: number): boolean {
  for (const bot of scene.bots) {
    if (bot.moving || bot.status === 'idle') return true
    for (const firstSeen of bot.doneSeen.values()) {
      if (scene.tick - firstSeen < doneTicks) return true
    }
  }
  // 单测里的替身场景按最小字段手拼、可能没有 ambient：缺省按没有环境生物处理。
  for (const creature of scene.ambient ?? []) {
    if (creature.species === 'dog' || creature.species === 'butterfly') return true
  }
  return false
}

/** 按帧数取模得到帧序号；staticFrames（减少动态效果或 quiet）时恒为首帧，单帧动作自然恒定。 */
export function frameIndexFor(animTick: number, frameCount: number, staticFrames = false): number {
  if (staticFrames) return 0
  if (frameCount <= 0) return 0
  return Math.abs(Math.trunc(animTick)) % frameCount
}

/** 小人在某一拍的位置：楼层与格。 */
export interface SpritePos {
  readonly floorId: string
  readonly cell: Cell | null
}

/**
 * 上一格到当前格的整数像素偏移（加在当前格的落点上）：progress 为 0 时落在上一格，为 1 时对齐当前格；
 * 两格楼层不同、任一为空或当前没有在走时偏移为 0（首帧与跨层切换不插值）。像素风格下取整，避免亚像素模糊。
 */
export function stepOffset(from: SpritePos | null, to: SpritePos | null, progress: number, cellPx: number): { x: number; y: number } {
  const zero = { x: 0, y: 0 }
  if (from === null || to === null || from.cell === null || to.cell === null) return zero
  if (from.floorId !== to.floorId) return zero
  if (cellPx <= 0) return zero
  const p = Math.min(1, Math.max(0, progress))
  if (p >= 1) return { x: 0, y: 0 }
  const remain = 1 - p
  return {
    x: Math.round((from.cell.x - to.cell.x) * remain * cellPx),
    y: Math.round((from.cell.y - to.cell.y) * remain * cellPx)
  }
}

/**
 * 画面里是否有可见动画需要推进：只看当前显示楼层上的 Bot 与 Agent——有走动的 Bot，或有处于多帧状态动画
 * （帧清单 stateAnims 对应动作的帧数大于 1）的 Bot 或 Agent。缩略总览（画布未挂载）与未显示楼层里的小人不计入。
 * frameCountOf 由调用方按帧清单提供（渲染层不硬编码各动作的帧数）：按状态与朝向取该动作登记的帧数。
 */
export function hasVisibleAnimation(
  scene: Scene,
  floorId: string,
  frameCountOf: (status: string, facing: string) => number,
  viewMounted = true
): boolean {
  if (!viewMounted) return false
  for (const bot of scene.bots) {
    if (bot.floorId !== floorId) continue
    if (bot.moving) return true
    if (frameCountOf(bot.status, bot.facing) > 1) return true
  }
  for (const agent of scene.agents) {
    if (agent.floorId !== floorId) continue
    if (agent.moving) return true
    if (frameCountOf(agent.status, agent.facing) > 1) return true
  }
  return false
}

/**
 * 小镇全景里是否有可见动画：全镇所有小人都画在同一张小镇地图上（不按 floorId 过滤），所以有任何一个画在全景里的小人在走动、
 * 或处于多帧状态动画就返回 true。drawn 由调用方给出「这个小人是否画在全景里」（在建筑里的小人在屋顶之下，不画，不计入）；
 * 画布未挂载时同样没有可见动画。
 */
export function hasVisibleTownAnimation(
  scene: Scene,
  frameCountOf: (status: string, facing: string) => number,
  drawn: (who: { readonly cell: { readonly x: number; readonly y: number } | null }) => boolean = () => true,
  viewMounted = true
): boolean {
  if (!viewMounted) return false
  for (const bot of scene.bots) {
    if (!drawn(bot)) continue
    if (bot.moving) return true
    if (frameCountOf(bot.status, bot.facing) > 1) return true
  }
  for (const agent of scene.agents) {
    if (!drawn(agent)) continue
    if (agent.moving) return true
    if (frameCountOf(agent.status, agent.facing) > 1) return true
  }
  // 环境生物（pixel-office-ambient-actors）两帧轮换：全景只要画着一只生物就有可见动画；cell 为 null 的不画，不计入
  for (const creature of scene.ambient ?? []) {
    if (creature.cell !== null && drawn(creature)) return true
  }
  return false
}
