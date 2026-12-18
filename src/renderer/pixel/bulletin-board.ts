import { type Cell, type FloorLayout } from '../../main/scene/layout'
import type { AvatarInteractable } from './avatar'

/** 一格的源像素边长（与 draw-floor 的 TILE_PX 相同；公告栏是两格宽的纯逻辑，不依赖绘制模块）。 */
const TILE_PX = 16

/** 只读广场开放区：公告栏的位置只由它决定，测试替身与真实布局都能传。 */
export type BulletinLayout = Pick<FloorLayout, 'openArea'> | null | undefined

/**
 * 公告栏两格（pixel-office-bulletin-board）：镇中心广场开放区顶行居中两格——
 * x = openArea.x + floor((openArea.width - 2) / 2)、y = openArea.y，第二格在右邻。
 * 布局缺 openArea 或宽小于 2 时没有公告栏（空数组）；只读布局，不改格子、可走性与寻路。
 */
export function bulletinBoardCells(layout: BulletinLayout): Cell[] {
  const area = layout?.openArea
  if (area === undefined || area === null || area.width < 2) return []
  const x = area.x + Math.floor((area.width - 2) / 2)
  return [
    { x, y: area.y },
    { x: x + 1, y: area.y }
  ]
}

/** 公告栏两格的左右半瓦片 id：有待处理项贴纸张，否则空白板。 */
export function bulletinBoardTiles(pending: boolean): readonly [string, string] {
  return pending ? ['town-bulletin-papers-left', 'town-bulletin-papers-right'] : ['town-bulletin-left', 'town-bulletin-right']
}

/** 公告栏两格的世界像素矩形（两格宽、一格高）；没有公告栏时为 null。 */
export function bulletinBoardRect(layout: BulletinLayout): { x: number; y: number; width: number; height: number } | null {
  const [first] = bulletinBoardCells(layout)
  if (first === undefined) return null
  return { x: first.x * TILE_PX, y: first.y * TILE_PX, width: 2 * TILE_PX, height: TILE_PX }
}

/**
 * 化身相邻交互物（复用 player-avatar 的通用登记表）：公告栏两格各一项，站在任一半的上下左右相邻格都出提示，
 * 提示 avatarBulletin、动作与热区同为 open-bulletin。没有公告栏时为空数组。
 */
export function bulletinBoardInteractables(layout: BulletinLayout): AvatarInteractable[] {
  return bulletinBoardCells(layout).map((cell, index): AvatarInteractable => ({
    id: index === 0 ? 'bulletin-board-left' : 'bulletin-board-right',
    cell,
    prompt: 'avatarBulletin',
    action: { type: 'open-bulletin' }
  }))
}

/** 待处理项种类对应的像素图标名（与 i18n 的 pendingKind 同一套种类 id）。 */
export type PendingKindIcon = 'question' | 'approval' | 'secret' | 'connector' | 'learning' | 'browser' | 'needsyou'

/** 待处理项种类 → 图标名；未知名回退「需要你」图标。 */
export function pendingKindIcon(kind: string): PendingKindIcon {
  switch (kind) {
    case 'question':
    case 'approval':
    case 'secret':
    case 'connector':
    case 'learning':
    case 'browser':
      return kind
    default:
      return 'needsyou'
  }
}
