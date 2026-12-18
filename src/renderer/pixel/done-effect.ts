/**
 * 完成动效（pixel-office-actor-interaction）：完成态小人头顶打勾图标的上下跳动与四粒 2×2 像素粒子的位置。
 *
 * 纯逻辑、确定性、不读随机数与墙钟：完成年龄只由场景的 doneSeen 与 tick 算出；颜色只用帧清单既有的
 * 调色板槽位 status.done，不新增资产、色值或令牌。减少动态效果或团队 motion 为 quiet 时调用方不应用本动效。
 */

/** 粒子与跳动图标所用的既有调色板槽位（帧清单 statusIcons 的 done 色槽）。 */
export const DONE_PARTICLE_SLOT = 'status.done'

/** 打勾图标按完成年龄循环的纵向偏移（源像素）。 */
export const DONE_ICON_DY_CYCLE: readonly number[] = [0, -2, -1, 0]

/** 每粒粒子的边长（源像素）。 */
export const DONE_PARTICLE_SIZE = 2

/** 一粒 2×2 粒子左上角相对小人帧原点的源像素坐标。 */
export interface DoneParticle {
  readonly x: number
  readonly y: number
}

export interface DoneEffect {
  /** 打勾图标的纵向偏移（源像素）。 */
  readonly iconDy: number
  /** 四粒粒子，依次在图标的左上、右上、左下、右下外侧。 */
  readonly particles: readonly DoneParticle[]
}

/** doneEffectFor 用到的小人事实：状态与委派 id 到首次观察到 done 的 tick（场景里的小人与测试替身都满足）。 */
export interface DoneEffectBot {
  readonly status: string
  readonly doneSeen: ReadonlyMap<string, number>
}

/**
 * 完成动效：status 为 done 且 doneSeen 非空时返回图标偏移与四粒粒子；其余返回 null（既有渲染输出不变）。
 * 完成年龄 age 取 tick 减 doneSeen 的最大值，至少为 0；iconDy 按 DONE_ICON_DY_CYCLE 循环；
 * 粒子以状态图标（水平居中于帧宽 frameW、贴在帧顶之上 iconH 高）为基准，四象限各一粒，
 * 距图标边缘 3 加 age 乘 2 源像素向外散开。frameH 是帧高，图标纵向落点由调用方按帧顶对齐，这里不需要。
 */
export function doneEffectFor(bot: DoneEffectBot, tick: number, frameW: number, frameH: number, iconW: number, iconH: number): DoneEffect | null {
  if (bot.status !== 'done') return null
  let latest: number | null = null
  for (const seen of bot.doneSeen.values()) {
    if (latest === null || seen > latest) latest = seen
  }
  if (latest === null) return null
  const age = Math.max(0, tick - latest)
  const iconDy = DONE_ICON_DY_CYCLE[age % DONE_ICON_DY_CYCLE.length] as number
  const reach = 3 + age * 2
  const iconX = ((frameW - iconW) / 2) | 0
  const iconY = -iconH + iconDy
  const left = iconX - DONE_PARTICLE_SIZE - reach
  const right = iconX + iconW + reach
  const top = iconY - DONE_PARTICLE_SIZE - reach
  const bottom = iconY + iconH + reach
  return {
    iconDy,
    particles: [
      { x: left, y: top },
      { x: right, y: top },
      { x: left, y: bottom },
      { x: right, y: bottom }
    ]
  }
}
