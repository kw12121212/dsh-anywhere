/**
 * 完成动效（electron-office-actor-interaction）的纯逻辑测试：完成年龄、打勾图标的跳动循环、四粒 2×2 粒子的位置随年龄向外散开，
 * 非完成态或没有 doneSeen 时不产生动效；全程确定性，颜色只用帧清单既有的调色板槽位 status.done。
 */
import { describe, expect, it } from 'vitest'
import { DONE_ICON_DY_CYCLE, DONE_PARTICLE_SIZE, DONE_PARTICLE_SLOT, doneEffectFor } from './done-effect'

const bot = (status: string, doneSeen: Record<string, number> = {}) => ({ status, doneSeen: new Map(Object.entries(doneSeen)) })
// 小人帧 32×48，完成态图标 8×8（仓库根真实尺寸由下面的用例核对）
const ARGS = [32, 48, 8, 8] as const

describe('doneEffectFor：何时没有动效', () => {
  it('状态不是 done、或虽是 done 但 doneSeen 为空时返回 null', () => {
    for (const status of ['idle', 'working', 'waiting', 'paused', 'error', 'offline']) {
      expect(doneEffectFor(bot(status, { d1: 0 }), 0, ...ARGS), status).toBeNull()
    }
    expect(doneEffectFor(bot('done'), 0, ...ARGS)).toBeNull()
    expect(doneEffectFor(bot('done', {}), 0, ...ARGS)).toBeNull()
  })
})

describe('doneEffectFor：完成年龄与图标跳动', () => {
  it('完成年龄取 tick 减 doneSeen 的最大值，tick 更早时按 0', () => {
    // 多条委派取最晚首次观察到的 tick：年龄由最新的那条算
    const several = bot('done', { 'd-old': 3, 'd-new': 10 })
    const at10 = doneEffectFor(several, 10, ...ARGS)
    const at11 = doneEffectFor(several, 11, ...ARGS)
    const singleAt10 = doneEffectFor(bot('done', { only: 10 }), 10, ...ARGS)
    const singleAt11 = doneEffectFor(bot('done', { only: 10 }), 11, ...ARGS)
    expect(at10).toEqual(singleAt10)
    expect(at11).toEqual(singleAt11)
    expect(at10).not.toEqual(at11)
    // 旧委派的年龄更大，不会把年龄拉大
    expect(at11).toEqual(doneEffectFor(bot('done', { only: 10 }), 11, ...ARGS))
    expect(doneEffectFor(bot('done', { only: 5 }), 3, ...ARGS)).toEqual(doneEffectFor(bot('done', { only: 5 }), 5, ...ARGS))
  })

  it('iconDy 按完成年龄循环 [0, -2, -1, 0] 源像素', () => {
    expect(DONE_ICON_DY_CYCLE).toEqual([0, -2, -1, 0])
    const cycle = [0, 1, 2, 3, 4, 5, 6, 7, 8].map((age) => doneEffectFor(bot('done', { d: 0 }), age, ...ARGS)?.iconDy)
    expect(cycle).toEqual([0, -2, -1, 0, 0, -2, -1, 0, 0])
  })
})

describe('doneEffectFor：四粒粒子', () => {
  it('四粒 2×2 粒子落在状态图标四角外侧，随完成年龄向外散开（距离 3 加年龄乘 2 源像素）', () => {
    expect(DONE_PARTICLE_SIZE).toBe(2)
    // 图标 8×8 水平居中于 32 宽的帧：左上角在 x 等于 12、贴在帧顶之上 y 等于 -8
    const age0 = doneEffectFor(bot('done', { d: 0 }), 0, ...ARGS)
    expect(age0?.particles).toEqual([
      { x: 12 - 2 - 3, y: -8 - 2 - 3 },
      { x: 12 + 8 + 3, y: -8 - 2 - 3 },
      { x: 12 - 2 - 3, y: -8 + 8 + 3 },
      { x: 12 + 8 + 3, y: -8 + 8 + 3 }
    ])
    const age3 = doneEffectFor(bot('done', { d: 0 }), 3, ...ARGS)
    const reach = 3 + 3 * 2
    expect(age3?.particles).toEqual([
      { x: 12 - 2 - reach, y: -8 - 2 - reach },
      { x: 12 + 8 + reach, y: -8 - 2 - reach },
      { x: 12 - 2 - reach, y: -8 + 8 + reach },
      { x: 12 + 8 + reach, y: -8 + 8 + reach }
    ])
    // 每粒粒子都随年龄远离图标：左上粒子的 x、y 变小，右下粒子的 x、y 变大
    expect(age3!.particles[0]!.x).toBeLessThan(age0!.particles[0]!.x)
    expect(age3!.particles[0]!.y).toBeLessThan(age0!.particles[0]!.y)
    expect(age3!.particles[3]!.x).toBeGreaterThan(age0!.particles[3]!.x)
    expect(age3!.particles[3]!.y).toBeGreaterThan(age0!.particles[3]!.y)
  })

  it('图标水平居中于帧宽：帧更宽时粒子跟着右移', () => {
    const narrow = doneEffectFor(bot('done', { d: 0 }), 0, 32, 48, 8, 8)
    const wide = doneEffectFor(bot('done', { d: 0 }), 0, 48, 48, 8, 8)
    const shift = ((48 - 8) / 2 | 0) - ((32 - 8) / 2 | 0)
    expect(wide?.particles.map((p) => p.x - shift)).toEqual(narrow?.particles.map((p) => p.x))
    expect(wide?.iconDy).toBe(narrow?.iconDy)
  })

  it('确定性：同一组输入重复计算结果逐项相同，不读随机数', () => {
    for (const age of [0, 1, 2, 3, 17, 1000]) {
      expect(doneEffectFor(bot('done', { a: 3, b: 7 }), age, ...ARGS)).toEqual(doneEffectFor(bot('done', { a: 3, b: 7 }), age, ...ARGS))
    }
  })

  it('粒子只用帧清单既有的调色板槽位 status.done', async () => {
    expect(DONE_PARTICLE_SLOT).toBe('status.done')
    // 渲染层 tsconfig 不带 node 类型：经非字面量的动态 import 读仓库根的帧清单
    const fs = (await import('node:fs' as string)) as { readFileSync(path: URL): Uint8Array }
    const manifest = JSON.parse(new TextDecoder().decode(fs.readFileSync(new URL('../../../assets/pixel/generated/frames.json', import.meta.url)))) as {
      palette: { name: string }[]
      statusIcons: { state: string; colorSlot: string }[]
    }
    expect(manifest.palette.some((slot) => slot.name === DONE_PARTICLE_SLOT)).toBe(true)
    expect(manifest.statusIcons.find((icon) => icon.state === 'done')?.colorSlot).toBe(DONE_PARTICLE_SLOT)
  })
})
