// 像素办公室只读骨架的视图模型（纯逻辑，不依赖 DOM 与 Preact）：
// 导航状态机、缩略总览房间格、搜索索引、「需要你」分节、未读派生、整数倍缩放与可见区域。
// t1 空签名（失败回归族先行）；t4/t5 填实现。

export type Level = 'overview' | 'floor' | 'room'

export interface NavState {
  level: Level
  floorId: string | null
  roomId: string | null
  trail: Level[]
}

export interface RoomCell {
  roomId: string
  name: string
  memberCount: number
  pending: boolean
}

export interface FloorRow {
  floorId: string
  name: string
  rooms: RoomCell[]
  scrolls: boolean
}

export interface PendingItem {
  kind: string
  chatId: string
  chatKind: 'room' | 'bot'
  title: string
  summary: string
}

export interface NeedsYou {
  total: number
  sections: { kind: string; items: PendingItem[] }[]
}

export interface SearchHit {
  kind: 'room' | 'bot'
  id: string
  name: string
  floorId: string | null
}

export interface UnreadView {
  counts: Record<string, number>
  total: number
}

export const initialNav = (): NavState => ({ level: 'overview', floorId: null, roomId: null, trail: [] })
export function navOpen(state: NavState, level: Level, id: string): NavState { return state }
export function navBack(state: NavState): NavState { return state }
export function buildOverview(state: unknown, live: Record<string, unknown> | null): FloorRow[] { return [] }
export function buildNeedsYou(state: unknown, live: Record<string, unknown> | null): NeedsYou { return { total: 0, sections: [] } }
export function buildSearchIndex(state: unknown): SearchHit[] { return [] }
export function search(index: SearchHit[], query: string): SearchHit[] { return [] }
export function deriveUnread(state: unknown, readIds: ReadonlySet<string>): UnreadView { return { counts: {}, total: 0 } }
export function integerScale(contentW: number, contentH: number, viewW: number, viewH: number, dpr: number): number { return 1 }
export function visibleRange(contentW: number, contentH: number, scrollX: number, scrollY: number, viewW: number, viewH: number): { x: number; y: number; w: number; h: number } { return { x: 0, y: 0, w: 0, h: 0 } }
export function statusShape(status: string): { shape: string; name: string } { return { shape: '', name: '' } }
export function shortcutFor(key: string, platform: string): string { return '' }
