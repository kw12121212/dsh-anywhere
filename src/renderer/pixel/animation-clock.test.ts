// 动画时钟的纯逻辑测试（electron-office-animation-clock t2）：时钟只在可见时排拍、隐藏不排、恢复补一拍；
// 场景 tick 的推进条件四种输入；取帧按帧数取模且静态态恒为首帧；格间偏移的对齐与跨层；可见动画的判定。
// 不依赖 DOM 与真实定时器：定时器、时间与可见性全部经注入的假环境控制。
import { describe, expect, it } from 'vitest'
import type { Scene, SceneAgentSprite, SceneBot } from '../../main/scene/scene'
import { BEAT_MS, createAnimationClock, frameIndexFor, hasVisibleAnimation, hasVisibleTownAnimation, needsSceneTick, stepOffset } from './animation-clock'

/** 假环境：定时器按到期时间排队，advance 推进虚拟时间并触发到期的拍；可见性可切换。 */
function fakeEnv(visible = true) {
  let now = 0
  let seq = 0
  let shown = visible
  const timers: { id: number; at: number; cb: () => void }[] = []
  return {
    env: {
      setTimer: (cb: () => void, ms: number) => {
        const id = ++seq
        timers.push({ id, at: now + ms, cb })
        return id
      },
      clearTimer: (handle: unknown) => {
        const i = timers.findIndex((t) => t.id === handle)
        if (i >= 0) timers.splice(i, 1)
      },
      now: () => now,
      isVisible: () => shown
    },
    advance(ms: number) {
      const target = now + ms
      for (;;) {
        const next = timers.filter((t) => t.at <= target).sort((a, b) => a.at - b.at)[0]
        if (next === undefined) break
        now = next.at
        timers.splice(timers.indexOf(next), 1)
        next.cb()
      }
      now = target
    },
    setVisible(v: boolean) {
      shown = v
    },
    pendingCount: () => timers.length
  }
}

function bot(over: Partial<SceneBot> = {}): SceneBot {
  return {
    botId: 'bot',
    floorId: 'f1',
    cell: { x: 0, y: 0 },
    facing: 'down',
    status: 'idle',
    moving: false,
    speaking: false,
    targetCell: null,
    waitTicks: 0,
    doneSeen: new Map<string, number>(),
    homeRoomId: null,
    currentRoomId: null,
    memberRoomIds: [],
    ...over
  } as SceneBot
}

function agent(over: Partial<SceneAgentSprite> = {}): SceneAgentSprite {
  return { agentId: 'agent', floorId: 'f1', cell: { x: 1, y: 1 }, facing: 'down', moving: false, status: 'idle', ...over } as SceneAgentSprite
}

/** 被测的纯函数只读 tick、bots 与 agents；其余成员给最小占位。 */
function scene(bots: readonly SceneBot[], agents: readonly SceneAgentSprite[] = [], tick = 0): Scene {
  return {
    tick,
    bots,
    agents,
    ambient: [],
    layouts: new Map(),
    appearanceOf: () => {
      throw new Error('not used')
    },
    agentAppearanceOf: () => {
      throw new Error('not used')
    }
  } as unknown as Scene
}

/** 帧清单登记的帧数：idle 2、work 4、raise 2、walk 4，error 与 done 单帧（测试内按清单取值的替身）。 */
const frameCountOf = (status: string, _facing: string): number =>
  ({ idle: 2, working: 4, waiting: 2, error: 1, done: 1 })[status] ?? 1

describe('createAnimationClock > 可见期间每 150 毫秒一拍，不可见不排定时器', () => {
  it('可见时每 150 毫秒给出一拍：推进 450 毫秒共 3 拍，拍间恰为 150 毫秒', () => {
    const f = fakeEnv(true)
    let beats = 0
    const clock = createAnimationClock(f.env, () => {
      beats++
    })
    clock.start()
    expect(f.pendingCount()).toBe(1)
    f.advance(BEAT_MS - 1)
    expect(beats).toBe(0)
    f.advance(1)
    expect(beats).toBe(1)
    f.advance(2 * BEAT_MS)
    expect(beats).toBe(3)
    expect(BEAT_MS).toBe(150)
    expect(clock.pending()).toBe(true)
  })

  it('隐藏后不再请求帧：不可见时 start 不排定时器，排队中的拍到点不推进也不续排', () => {
    const f = fakeEnv(false)
    let beats = 0
    const clock = createAnimationClock(f.env, () => {
      beats++
    })
    clock.start()
    expect(f.pendingCount()).toBe(0)
    expect(clock.pending()).toBe(false)
    f.setVisible(true)
    clock.resume()
    expect(beats).toBe(1) // 恢复可见补一拍
    expect(f.pendingCount()).toBe(1)
    f.setVisible(false)
    f.advance(5 * BEAT_MS)
    expect(beats).toBe(1) // 隐藏期间到期的拍不推进
    expect(f.pendingCount()).toBe(0) // 也不续排
    expect(clock.pending()).toBe(false)
  })

  it('pause 作废排队中的拍；resume 立即补一拍再按节拍继续；dispose 后不再排拍', () => {
    const f = fakeEnv(true)
    let beats = 0
    const clock = createAnimationClock(f.env, () => {
      beats++
    })
    clock.start()
    clock.pause()
    expect(f.pendingCount()).toBe(0)
    f.advance(10 * BEAT_MS)
    expect(beats).toBe(0)
    clock.resume()
    expect(beats).toBe(1)
    f.advance(BEAT_MS)
    expect(beats).toBe(2)
    clock.dispose()
    expect(f.pendingCount()).toBe(0)
    clock.resume()
    f.advance(10 * BEAT_MS)
    expect(beats).toBe(2)
  })
})

describe('needsSceneTick > 场景 tick 的推进条件', () => {
  it('四种输入：有走动为真、完成态未满为真、完成态已满为假、非空闲且静止为假', () => {
    // 有走动（没有完成态）
    expect(needsSceneTick(scene([bot({ moving: true, targetCell: { x: 1, y: 0 } })]), 4)).toBe(true)
    // 完成态未满：当前 tick 6，首次观察 tick 3，差 3 < doneTicks 4
    expect(needsSceneTick(scene([bot({ status: 'done', doneSeen: new Map([['d1', 3]]) })], [], 6), 4)).toBe(true)
    // 完成态已满：差恰为 doneTicks（states-done：小于 doneTicks 才算完成）
    expect(needsSceneTick(scene([bot({ status: 'done', doneSeen: new Map([['d1', 2]]) })], [], 6), 4)).toBe(false)
    expect(needsSceneTick(scene([bot({ status: 'done', doneSeen: new Map([['d1', 1]]) })], [], 6), 4)).toBe(false)
    // 两者皆无：取非空闲的静止小人（pixel-office-animation-clock 修订后，空闲小人本身就让 tick 推进，见下一条用例）
    expect(needsSceneTick(scene([bot({ status: 'working' })]), 4)).toBe(false)
    expect(needsSceneTick(scene([]), 4)).toBe(false)
    // 多个 Bot 里任一满足即为真
    expect(needsSceneTick(scene([bot(), bot({ botId: 'b2', moving: true })]), 4)).toBe(true)
    // 走动的 Agent 不推进场景 tick（Agent 不在状态机里，也不踱步）
    expect(needsSceneTick(scene([bot({ status: 'working' })], [agent({ moving: true })]), 4)).toBe(false)
  })

  it('全员空闲也推进：场景里存在 idle 的 Bot 时为真（空闲踱步需要场景 tick 持续推进，electron-office-idle-stroll）；只有 Agent 或没有 Bot 时为假', () => {
    expect(needsSceneTick(scene([bot()]), 4)).toBe(true)
    expect(needsSceneTick(scene([bot(), bot({ botId: 'b2' })]), 4)).toBe(true)
    // 完成态已满的 done 小人与工作中的静止小人都不触发；另有一个 idle 小人就推进
    expect(needsSceneTick(scene([bot({ status: 'done', doneSeen: new Map([['d1', 1]]) })], [], 6), 4)).toBe(false)
    expect(needsSceneTick(scene([bot({ status: 'working' }), bot({ botId: 'b2' })]), 4)).toBe(true)
    // Agent 不踱步：只有 Agent（idle 或走动）或空场景都不推进
    expect(needsSceneTick(scene([], [agent()]), 4)).toBe(false)
    expect(needsSceneTick(scene([], [agent({ moving: true })]), 4)).toBe(false)
    expect(needsSceneTick(scene([]), 4)).toBe(false)
  })

  it('巡游类环境生物让场景 tick 持续推进：有狗或蝴蝶时为真（哪怕它的 cell 为 null），只有猫、鸟或没有环境生物时不推进（pixel-office-ambient-actors）', () => {
    const creature = (species: Scene['ambient'][number]['species'], cell: { x: number; y: number } | null = { x: 0, y: 0 }) => ({ id: `ambient-${species}`, species, cell, facing: 'down', moving: false })
    const withAmbient = (ambient: ReturnType<typeof creature>[]): Scene => ({ ...scene([bot({ status: 'working' })]), ambient })
    expect(needsSceneTick(withAmbient([creature('dog')]), 4)).toBe(true)
    expect(needsSceneTick(withAmbient([creature('butterfly', null)]), 4)).toBe(true)
    // 按物种是否存在判定，与 cell 是否为 null 无关：被挤走的生物下一 tick 才能回到锚点
    expect(needsSceneTick(withAmbient([creature('cat'), creature('bird')]), 4)).toBe(false)
    expect(needsSceneTick(withAmbient([]), 4)).toBe(false)
  })
})

describe('frameIndexFor > 按帧数取模的帧序号', () => {
  it('非行走状态的帧序号随时钟轮播：2 帧的动作 0、1、0、1，4 帧的动作 0、1、2、3、0', () => {
    expect([0, 1, 2, 3, 4].map((t) => frameIndexFor(t, 2))).toEqual([0, 1, 0, 1, 0])
    expect([0, 1, 2, 3, 4, 5].map((t) => frameIndexFor(t, 4))).toEqual([0, 1, 2, 3, 0, 1])
  })

  it('reducedMotion 与 quiet（staticFrames）下恒为首帧；单帧动作与空帧集自然恒定', () => {
    for (const t of [0, 1, 2, 3, 7, 100]) {
      expect(frameIndexFor(t, 2, true)).toBe(0)
      expect(frameIndexFor(t, 4, true)).toBe(0)
    }
    expect(frameIndexFor(9, 1)).toBe(0)
    expect(frameIndexFor(9, 0)).toBe(0)
    expect(frameIndexFor(-3, 2)).toBe(1)
    expect(frameIndexFor(2.7, 4)).toBe(2)
  })
})

describe('stepOffset > 上一格到当前格的整数像素偏移', () => {
  const from = { floorId: 'f1', cell: { x: 3, y: 2 } }
  const to = { floorId: 'f1', cell: { x: 4, y: 2 } }

  it('对齐：进度 0 落在上一格、1 对齐当前格、中间取整数像素', () => {
    expect(stepOffset(from, to, 0, 16)).toEqual({ x: -16, y: 0 })
    expect(stepOffset(from, to, 1, 16)).toEqual({ x: 0, y: 0 })
    expect(stepOffset(from, to, 0.5, 16)).toEqual({ x: -8, y: 0 })
    expect(stepOffset(from, to, 0.25, 16)).toEqual({ x: -12, y: 0 })
    // 纵向走动与斜向（两轴）也成立；位移取整
    expect(stepOffset({ floorId: 'f1', cell: { x: 3, y: 2 } }, { floorId: 'f1', cell: { x: 3, y: 4 } }, 0.5, 16)).toEqual({ x: 0, y: -16 })
    expect(stepOffset({ floorId: 'f1', cell: { x: 3, y: 2 } }, { floorId: 'f1', cell: { x: 3, y: 4 } }, 0, 16)).toEqual({ x: 0, y: -32 })
    // 斜向（两轴）：-1 格 × 0.5 × 15 = -7.5，Math.round 向正无穷半入得 -7
    expect(stepOffset({ floorId: 'f1', cell: { x: 3, y: 2 } }, { floorId: 'f1', cell: { x: 4, y: 3 } }, 0.5, 15)).toEqual({ x: -7, y: -7 })
    // 超出 0 到 1 的进度被钳住
    expect(stepOffset(from, to, 2, 16)).toEqual({ x: 0, y: 0 })
    expect(stepOffset(from, to, -1, 16)).toEqual({ x: -16, y: 0 })
  })

  it('跨层、任一为空、格坐标缺失或格宽非正时偏移为 0（首帧与跨层切换不插值）', () => {
    expect(stepOffset({ floorId: 'f1', cell: { x: 3, y: 2 } }, { floorId: 'f2', cell: { x: 3, y: 2 } }, 0.5, 16)).toEqual({ x: 0, y: 0 })
    expect(stepOffset(null, to, 0.5, 16)).toEqual({ x: 0, y: 0 })
    expect(stepOffset(from, null, 0.5, 16)).toEqual({ x: 0, y: 0 })
    expect(stepOffset({ floorId: 'f1', cell: null }, to, 0.5, 16)).toEqual({ x: 0, y: 0 })
    expect(stepOffset(from, { floorId: 'f1', cell: null }, 0.5, 16)).toEqual({ x: 0, y: 0 })
    expect(stepOffset(from, to, 0.5, 0)).toEqual({ x: 0, y: 0 })
  })
})

describe('hasVisibleAnimation > 画面里是否有可见动画需要推进', () => {
  it('无可见动画为零：只有单帧状态（error、done）且无人走动；多帧状态在未显示楼层不计入；缩略总览恒为零', () => {
    const f1 = scene([bot({ status: 'error' }), bot({ botId: 'b2', status: 'done', doneSeen: new Map([['d', 0]]) })])
    expect(hasVisibleAnimation(f1, 'f1', frameCountOf)).toBe(false)
    // 多帧状态（working 4 帧）的小人在未显示楼层
    const f2 = scene([bot({ floorId: 'f2', status: 'working' })])
    expect(hasVisibleAnimation(f2, 'f1', frameCountOf)).toBe(false)
    // 缩略总览：画布未挂载
    const f3 = scene([bot({ status: 'working' }), bot({ moving: true })])
    expect(hasVisibleAnimation(f3, 'f1', frameCountOf, false)).toBe(false)
  })

  it('有可见动画：当前楼层走动的 Bot、多帧状态的 Bot 或 Agent（含 Agent 的多帧状态动画）都算', () => {
    expect(hasVisibleAnimation(scene([bot({ moving: true })]), 'f1', frameCountOf)).toBe(true)
    expect(hasVisibleAnimation(scene([bot({ status: 'working' })]), 'f1', frameCountOf)).toBe(true)
    expect(hasVisibleAnimation(scene([bot({ status: 'waiting' })]), 'f1', frameCountOf)).toBe(true)
    expect(hasVisibleAnimation(scene([bot({ status: 'error' })], [agent({ status: 'working' })]), 'f1', frameCountOf)).toBe(true)
    expect(hasVisibleAnimation(scene([bot({ status: 'error' })], [agent({ moving: true })]), 'f1', frameCountOf)).toBe(true)
    // Agent 在未显示楼层不计入
    expect(hasVisibleAnimation(scene([bot({ status: 'error' })], [agent({ floorId: 'f9', status: 'working' })]), 'f1', frameCountOf)).toBe(false)
  })
})

describe('hasVisibleTownAnimation > 小镇全景里是否有可见动画（pixel-town-map）', () => {
  it('全镇可见、不按 floorId 过滤：别的街区的小人走动或多帧状态都算；画在全景里的小人由 drawn 判定（在建筑里的不计）；画布未挂载为零', () => {
    // 别的街区（f9）的工作中小人：在全景里照常轮播
    expect(hasVisibleTownAnimation(scene([bot({ floorId: 'f9', status: 'working' })]), frameCountOf)).toBe(true)
    expect(hasVisibleTownAnimation(scene([], [agent({ floorId: 'f9', moving: true })]), frameCountOf)).toBe(true)
    expect(hasVisibleTownAnimation(scene([bot({ floorId: 'f9', status: 'waiting' })]), frameCountOf)).toBe(true)
    // 只有单帧状态且无人走动：没有可见动画
    expect(hasVisibleTownAnimation(scene([bot({ status: 'error' }), bot({ botId: 'b2', floorId: 'f9', status: 'done' })]), frameCountOf)).toBe(false)
    // 在建筑里的小人（屋顶之下不画）不计入：drawn 按格判定，画在全景里的才算
    const onStreet = (who: { readonly cell: { readonly x: number; readonly y: number } | null }): boolean => who.cell !== null && who.cell.x >= 9
    expect(hasVisibleTownAnimation(scene([bot({ status: 'working', cell: { x: 2, y: 1 } })]), frameCountOf, onStreet)).toBe(false)
    expect(hasVisibleTownAnimation(scene([bot({ status: 'working', cell: { x: 2, y: 1 } })]), frameCountOf)).toBe(true)
    expect(hasVisibleTownAnimation(scene([bot({ moving: true, cell: { x: 9, y: 1 } })]), frameCountOf, onStreet)).toBe(true)
    // 画布未挂载
    expect(hasVisibleTownAnimation(scene([bot({ moving: true })]), frameCountOf, undefined, false)).toBe(false)
  })

  it('环境生物计入全景可见动画（pixel-office-ambient-actors）：cell 非 null 且画在全景里的生物算（两帧轮换要推进相位），cell 为 null 或不画的不算；没有 ambient 字段按没有生物', () => {
    type Species = Scene['ambient'][number]['species']
    const creature = (species: Species, cell: { x: number; y: number } | null = { x: 0, y: 0 }) => ({ id: `ambient-${species}`, species, cell, facing: 'down', moving: false })
    const only = (ambient: ReturnType<typeof creature>[]): Scene => ({ ...scene([]), ambient })
    // 画面里没有小人、只有静止的环境生物：也算有可见动画（猫摆尾、鸟拍翅同样是两帧轮换）
    for (const species of ['cat', 'dog', 'bird', 'butterfly'] as const) {
      expect(hasVisibleTownAnimation(only([creature(species)]), frameCountOf), species).toBe(true)
      expect(hasVisibleTownAnimation(only([creature(species, null)]), frameCountOf), `${species} cell=null`).toBe(false) // 本拍不显示：不计入
    }
    // drawn 判定：画在全景里的才算（在建筑里的不计）
    const onStreet = (who: { readonly cell: { readonly x: number; readonly y: number } | null }): boolean => who.cell !== null && who.cell.x >= 9
    expect(hasVisibleTownAnimation(only([creature('dog', { x: 2, y: 1 })]), frameCountOf, onStreet)).toBe(false)
    expect(hasVisibleTownAnimation(only([creature('dog', { x: 9, y: 1 })]), frameCountOf, onStreet)).toBe(true)
    // 画布未挂载
    expect(hasVisibleTownAnimation(only([creature('dog')]), frameCountOf, undefined, false)).toBe(false)
    // 没有环境生物也没有小人：没有可见动画
    expect(hasVisibleTownAnimation(scene([]), frameCountOf)).toBe(false)
    // 单测替身按最小字段手拼、可能没有 ambient：按没有环境生物处理，不抛错
    expect(hasVisibleTownAnimation({ ...scene([]), ambient: undefined } as unknown as Scene, frameCountOf)).toBe(false)
  })
})
