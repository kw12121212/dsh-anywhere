/**
 * 昼夜与四季的纯逻辑（electron-office-daylight，design 决策 daylight-clock-and-buckets 与 daylight-rendering 的取色部分）。
 * 不依赖 DOM、Canvas 与 Electron API，也不直接调用 Date：时段与季节由调用方按时钟折算成本地小时与月份后传入
 *（PixelShell 每分钟最多重算一次）；场景逻辑、布局、寻路与 golden 都不读时钟。
 *
 * 时段按本地小时：6–17 白天、18–20 傍晚、21–5 夜晚；季节按本地月份：3–5 春、6–8 夏、9–11 秋、12–2 冬。
 * 渲染页不读 testdata 的 tokens.json：DAYLIGHT_COLORS 内嵌 pixel.scene.daylight 三色，
 * 由 src/main/pixel-daylight-tokens.test.ts 逐项锁定无漂移（与 hud-theme.ts 同一套做法）。
 */

import { CELL_VOID, cellKind, type Cell, type FloorLayout } from '../../main/scene/layout'
import type { Rgba } from './blit'
import { townAlertCell } from './town'

export type DayPhase = 'day' | 'dusk' | 'night'
export type Season = 'spring' | 'summer' | 'autumn' | 'winter'

export const DAY_PHASES: readonly DayPhase[] = ['day', 'dusk', 'night']
export const SEASONS: readonly Season[] = ['spring', 'summer', 'autumn', 'winter']

/** daylight 三个色键（与 scripts/pixel-tokens.mts 的 DAYLIGHT_KEYS、tokens.json 的 pixel.scene.daylight 同序）。 */
export const DAYLIGHT_COLOR_KEYS = ['dusk', 'night', 'lamp'] as const
export type DaylightColorKey = (typeof DAYLIGHT_COLOR_KEYS)[number]

/**
 * 运行期内嵌的昼夜灯光三色：dusk 傍晚叠加色、night 夜晚叠加色、lamp 路灯暖色。
 * 逐项等于 testdata/design/tokens.json 的 pixel.scene.daylight，小写 #rrggbb；改这里必须同步令牌与 Android 镜像。
 */
export const DAYLIGHT_COLORS: Readonly<Record<DaylightColorKey, string>> = {
  dusk: '#4a4e73',
  night: '#141833',
  lamp: '#f2c66d'
}

/** 傍晚叠加的固定透明度（约 0.28）：非灯光场景瓦片与 dusk 色预混合。 */
export const DUSK_ALPHA = 0.28
/** 夜晚叠加的固定透明度（约 0.52）：非灯光场景瓦片与 night 色预混合。 */
export const NIGHT_ALPHA = 0.52
/** 路灯光晕：路灯格本格的透明度与四周一圈（1 格）的透明度。 */
export const LAMP_GLOW_CENTER_ALPHA = 0.32
export const LAMP_GLOW_RING_ALPHA = 0.14

/** 小人当前所处的时段与季节（drawTown 的 daylight 入参）。 */
export interface DaylightState {
  readonly phase: DayPhase
  readonly season: Season
}

// —— 时段与季节 ——

function truncOrThrow(value: number, name: string): number {
  if (!Number.isFinite(value)) throw new RangeError(`${name} must be a finite number, got ${String(value)}`)
  return Math.trunc(value)
}

/** 本地小时 → 时段：6–17 白天、18–20 傍晚、21–5 夜晚；越界或负数按模 24 归一。 */
export function phaseAtHour(hour: number): DayPhase {
  const h = ((truncOrThrow(hour, 'hour') % 24) + 24) % 24
  if (h >= 6 && h <= 17) return 'day'
  if (h >= 18 && h <= 20) return 'dusk'
  return 'night'
}

/** 本地月份（1–12）→ 季节：3–5 春、6–8 夏、9–11 秋、12–2 冬；越界或负数按模 12 归一。 */
export function seasonAtMonth(month: number): Season {
  const m = (((truncOrThrow(month, 'month') - 1) % 12) + 12) % 12 + 1
  if (m >= 3 && m <= 5) return 'spring'
  if (m >= 6 && m <= 8) return 'summer'
  if (m >= 9 && m <= 11) return 'autumn'
  return 'winter'
}

// —— 季节瓦片 ——

/**
 * 带季节的草地瓦片：春、夏沿用既有杂草哈希（0 → town-grass-weeds-a、1 → town-grass-weeds-b，其余为当季草地），
 * 秋、冬全用当季草地（冬季为静态积雪）。hash 与 draw-town 的地面哈希 (x*7+y*13) 同源，按模 7 归一。
 */
export function seasonGroundTile(season: Season, hash: number): string {
  if (season === 'spring' || season === 'summer') {
    const h = ((Math.trunc(hash) % 7) + 7) % 7
    if (h === 0) return 'town-grass-weeds-a'
    if (h === 1) return 'town-grass-weeds-b'
  }
  return `town-grass-${season}`
}

/** 季节装饰树：pixel-town-tileset 入库的 town-tree-b-<season> 四季变体。 */
export function seasonTreeTile(season: Season): string {
  return `town-tree-b-${season}`
}

// —— 叠加与预混合 ——

/** 一个固定透明度的叠加：drawTown 用它把非灯光场景瓦片的调色板预混合，而不是在画面上再盖一层。 */
export interface DaylightOverlay {
  readonly color: Rgba
  readonly alpha: number
}

/** 井号加六位十六进制 → RGBA（alpha 255）。 */
export function hexToRgba(hex: string): Rgba {
  if (!/^#[0-9a-fA-F]{6}$/.test(hex)) throw new RangeError(`color must be #rrggbb, got ${hex}`)
  return {
    r: Number.parseInt(hex.slice(1, 3), 16),
    g: Number.parseInt(hex.slice(3, 5), 16),
    b: Number.parseInt(hex.slice(5, 7), 16),
    a: 255
  }
}

/** 白天不叠加；傍晚用 dusk 色、夜晚用 night 色，透明度固定。 */
export function daylightOverlay(phase: DayPhase, colors: Readonly<Record<DaylightColorKey, string>> = DAYLIGHT_COLORS): DaylightOverlay | null {
  if (phase === 'dusk') return { color: hexToRgba(colors.dusk), alpha: DUSK_ALPHA }
  if (phase === 'night') return { color: hexToRgba(colors.night), alpha: NIGHT_ALPHA }
  return null
}

/** 预混合一个颜色：base 按 (1 − alpha) 与叠加色按 alpha 线性混合后取整；透明项保持透明。 */
export function mixRgba(base: Rgba, tint: Rgba, alpha: number): Rgba {
  if (base.a === 0) return { r: base.r, g: base.g, b: base.b, a: 0 }
  const t = Math.min(1, Math.max(0, alpha))
  return {
    r: Math.round(base.r * (1 - t) + tint.r * t),
    g: Math.round(base.g * (1 - t) + tint.g * t),
    b: Math.round(base.b * (1 - t) + tint.b * t),
    a: base.a
  }
}

/** 把整份调色板与叠加色预混合（亮窗、路灯、「!」、高亮、小人与状态图标不经过这里，保持原色）。 */
export function mixPalette(palette: readonly Rgba[], tint: Rgba, alpha: number): Rgba[] {
  return palette.map((entry) => mixRgba(entry, tint, alpha))
}

/** 路灯光晕：白天不亮；傍晚与夜晚用 daylight.lamp 暖色，路灯格本格与四周一圈各按固定透明度叠在地面之上。 */
export interface LampGlow {
  readonly color: Rgba
  readonly centerAlpha: number
  readonly ringAlpha: number
}

export function lampGlow(phase: DayPhase, lampColor: Rgba): LampGlow | null {
  if (phase === 'day') return null
  return { color: lampColor, centerAlpha: LAMP_GLOW_CENTER_ALPHA, ringAlpha: LAMP_GLOW_RING_ALPHA }
}

// —— 确定性装饰位次（只装饰，不改布局、可走性、热区与寻路）——

const cellKey = (x: number, y: number): string => `${x},${y}`

function alertCellKeys(layout: FloorLayout): ReadonlySet<string> {
  return new Set(layout.rooms.map((room) => {
    const alert = townAlertCell(room)
    return cellKey(alert.x, alert.y)
  }))
}

/** 装饰用地：镇范围外的草地格——不可走、不在任何建筑包围盒内、不是道路也不是广场。 */
export function isTownMeadow(layout: FloorLayout, x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < layout.width && y < layout.height && cellKind(layout, x, y) === CELL_VOID
}

/** 装饰树哈希：(x*13+y*29) 对 17 取模为 0 的装饰用地才种树。 */
export function isTownTreeCell(layout: FloorLayout, x: number, y: number, alerts: ReadonlySet<string> = alertCellKeys(layout)): boolean {
  return isTownMeadow(layout, x, y) && !alerts.has(cellKey(x, y)) && (x * 13 + y * 29) % 17 === 0
}

/** 全部装饰树格（按 y 再 x 升序）：哈希命中的装饰用地，避开等待处理建筑上方「!」所在的格。 */
export function townTreeCells(layout: FloorLayout): Cell[] {
  const alerts = alertCellKeys(layout)
  const out: Cell[] = []
  for (let y = 0; y < layout.height; y++) {
    for (let x = 0; x < layout.width; x++) {
      if (isTownTreeCell(layout, x, y, alerts)) out.push({ x, y })
    }
  }
  return out
}

/** 路灯的列步长：沿每条道路行两侧，每 6 列取一盏。 */
export const TOWN_LAMP_COLUMN_STRIDE = 6

/**
 * 全部路灯格（按道路行顺序、先北侧后南侧、列升序）：沿主路与街道行两侧紧邻的那一行，每 6 列取第一块
 * 非建筑、非道路、非广场且非「!」所在格的草地；该段没有这样的格就不立灯。
 * 灯格跳树格：同一块草地已经种了装饰树时顺延到该段内下一块可用草地，不同格叠画（架构师 2026-12-17 裁定）。
 */
export function townLampCells(layout: FloorLayout): Cell[] {
  const alerts = alertCellKeys(layout)
  const trees = new Set(townTreeCells(layout).map((at) => cellKey(at.x, at.y)))
  const out: Cell[] = []
  const taken = new Set<string>()
  for (const row of layout.corridorRows) {
    for (const side of [-1, 1]) {
      const y = row.y + side
      for (let x0 = row.xFrom; x0 <= row.xTo; x0 += TOWN_LAMP_COLUMN_STRIDE) {
        const xEnd = Math.min(row.xTo, x0 + TOWN_LAMP_COLUMN_STRIDE - 1)
        for (let x = x0; x <= xEnd; x++) {
          const key = cellKey(x, y)
          if (taken.has(key) || trees.has(key) || !isTownMeadow(layout, x, y) || alerts.has(key)) continue
          out.push({ x, y })
          taken.add(key)
          break
        }
      }
    }
  }
  return out
}
