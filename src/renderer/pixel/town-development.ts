// Pure logic of the town development (pixel-town-development): project table parsing, unlocking by the ledger total,
// placement rules, the community board and the celebrated-project storage. No DOM / node / Electron / wall clock /
// randomness / logging; layouts are read only, nothing here changes cells, walkability, pathfinding or scene output.
import { CELL_CORRIDOR, CELL_OPEN_FLOOR, type Cell, cellKind, type FloorLayout, openAreaSeat } from '../../main/scene/layout'
import { benchCells } from '../../main/scene/ambient'
import { bulletinBoardCells } from './bulletin-board'
import { calendarBoardCells } from './town-calendar'
import { farmSignCell } from './farm-map'
import { townLampCells } from './daylight'
import type { AvatarInteractable } from './avatar'
import { codepointCompare, isValidHostId, type LedgerStorage } from './town-ledger'

export const TOWN_PROJECTS_SCHEMA = 'pixel-office-town-projects/v1'
export const TOWN_CELEBRATED_VERSION = 1
export const CELEBRATED_STORAGE_PREFIX = 'dsh.pixel.townCelebrated.'

/** Position rules the renderer knows how to place; each project uses exactly one. */
export type TownProjectPlacement = 'plaza-bottom-center' | 'main-road-row' | 'lamp-cells' | 'plaza-bottom-corners' | 'building-sign-rows' | 'main-road-entry'
const TOWN_PROJECT_PLACEMENTS: readonly TownProjectPlacement[] = ['plaza-bottom-center', 'main-road-row', 'lamp-cells', 'plaza-bottom-corners', 'building-sign-rows', 'main-road-entry']
const TOWN_PROJECT_KEYS = ['id', 'nameKey', 'placement', 'threshold', 'tiles']
const TOWN_PROJECT_ID = /^[a-z0-9]+(-[a-z0-9]+)*$/

export interface TownProject {
  readonly id: string
  readonly threshold: number
  readonly nameKey: string
  readonly placement: TownProjectPlacement
  readonly tiles: readonly string[]
}

/** One tile the renderer paints for an unlocked project; later projects overwrite earlier ones on the same cell. */
export interface ResolvedProjectTile {
  readonly x: number
  readonly y: number
  readonly tile: string
  readonly projectId: string
  readonly placement: TownProjectPlacement
}

export interface TownProjectProgress {
  readonly current: number
  readonly threshold: number
}

type LayoutLike = Pick<FloorLayout, 'openArea'> | null | undefined

function asObject(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function asNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return asObject(value) !== null
}

function isPlacement(value: unknown): value is TownProjectPlacement {
  return typeof value === 'string' && (TOWN_PROJECT_PLACEMENTS as readonly string[]).includes(value)
}

/**
 * Strictly parse the project table (`assets/pixel/town-projects.json`). Any violation — wrong schema, extra or missing
 * keys, empty list, duplicate id / nameKey / placement, non-increasing or non-positive thresholds, unknown placement,
 * empty tiles or a tile count that does not match the placement — yields an empty list and never throws.
 */
export function parseTownProjects(value: unknown): TownProject[] {
  const root = asObject(value)
  if (root === null || root['schema'] !== TOWN_PROJECTS_SCHEMA) return []
  const keys = Object.keys(root)
  if (keys.length !== 2 || !keys.includes('projects')) return []
  const list = root['projects']
  if (!Array.isArray(list) || list.length === 0) return []
  const ids = new Set<string>()
  const nameKeys = new Set<string>()
  const placements = new Set<string>()
  let previous = 0
  const out: TownProject[] = []
  for (const raw of list) {
    const item = asObject(raw)
    if (item === null) return []
    const itemKeys = Object.keys(item)
    if (itemKeys.length !== TOWN_PROJECT_KEYS.length || TOWN_PROJECT_KEYS.some((key) => !itemKeys.includes(key))) return []
    const id = item['id']
    if (typeof id !== 'string' || !TOWN_PROJECT_ID.test(id) || ids.has(id)) return []
    const nameKey = asNonEmptyString(item['nameKey'])
    if (nameKey === null || nameKeys.has(nameKey)) return []
    const placement = item['placement']
    if (!isPlacement(placement) || placements.has(placement)) return []
    const threshold = item['threshold']
    if (typeof threshold !== 'number' || !Number.isInteger(threshold) || threshold <= 0 || threshold <= previous) return []
    const tiles = item['tiles']
    const expectedCount = placement === 'main-road-entry' ? 2 : 1
    if (!Array.isArray(tiles) || tiles.length !== expectedCount || tiles.some((tile) => asNonEmptyString(tile) === null)) return []
    ids.add(id)
    nameKeys.add(nameKey)
    placements.add(placement)
    previous = threshold
    out.push({ id, nameKey, placement, threshold, tiles: [...tiles] as string[] })
  }
  return out
}

/** The ledger total used for unlocking: finite, floored, never negative. */
export function sanitizeTotalCompleted(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.floor(Math.max(value, 0)) : 0
}

/** Unlocked projects in table order: every project whose threshold is at most the total. */
export function unlockedProjects(projects: readonly TownProject[], totalCompleted: unknown): TownProject[] {
  const total = sanitizeTotalCompleted(totalCompleted)
  return projects.filter((project) => project.threshold <= total)
}

/** The first project that is not unlocked yet, or null when everything is unlocked (or the table is empty). */
export function nextProject(projects: readonly TownProject[], totalCompleted: unknown): TownProject | null {
  const total = sanitizeTotalCompleted(totalCompleted)
  return projects.find((project) => project.threshold > total) ?? null
}

/** Progress towards one project: the total clamped into 0..threshold. */
export function projectProgress(project: TownProject, totalCompleted: unknown): TownProjectProgress {
  const total = sanitizeTotalCompleted(totalCompleted)
  return { current: Math.min(Math.max(total, 0), project.threshold), threshold: project.threshold }
}

const cellKey = (cell: Cell): string => `${cell.x},${cell.y}`

/** Cells that plaza-bottom projects must not paint over: bulletin board, calendar board, community board, benches, open seats. */
function plazaOccupiedCells(layout: FloorLayout, extra: readonly Cell[]): Set<string> {
  const occupied = new Set<string>()
  for (const cell of [...bulletinBoardCells(layout), ...calendarBoardCells(layout), ...benchCells(layout), ...extra]) occupied.add(cellKey(cell))
  const board = projectBoardCell(layout)
  if (board !== null) occupied.add(cellKey(board))
  for (let index = 0; index < layout.openSeatCount; index += 1) {
    const seat = openAreaSeat(layout, index)
    if (seat !== null) occupied.add(cellKey(seat))
  }
  return occupied
}

function plazaBottomCellFree(layout: FloorLayout, cell: Cell, occupied: ReadonlySet<string>): boolean {
  const area = layout.openArea
  if (cell.x < area.x || cell.x >= area.x + area.width || cell.y !== area.y + area.height - 1) return false
  if (cellKind(layout, cell.x, cell.y) !== CELL_OPEN_FLOOR) return false
  return !occupied.has(cellKey(cell))
}

/** Main road cells (the first corridor row) that are really road, within the town bounds. */
function mainRoadCells(layout: Pick<FloorLayout, 'corridorRows' | 'cells' | 'width' | 'height'>): Cell[] {
  const row = layout.corridorRows[0]
  if (row === undefined) return []
  const out: Cell[] = []
  for (let x = row.xFrom; x <= row.xTo; x += 1) {
    if (cellKind(layout as FloorLayout, x, row.y) === CELL_CORRIDOR) out.push({ x, y: row.y })
  }
  return out
}

/**
 * Resolve the tiles every unlocked project paints, in table order: a later project overwrites an earlier one on the
 * same cell (the gate arch sits on top of the paved road). Positions are read off the layout only; any cell that is
 * out of bounds or already taken by a bulletin / calendar / community board, a bench, an open seat or a fountain is skipped.
 */
export function resolveProjectTiles(projects: readonly TownProject[], layout: FloorLayout | null | undefined, totalCompleted: unknown): ResolvedProjectTile[] {
  if (layout === undefined || layout === null) return []
  const placed = new Map<string, ResolvedProjectTile>()
  const put = (cell: Cell, tile: string, projectId: string, placement: TownProjectPlacement): void => {
    placed.set(cellKey(cell), { x: cell.x, y: cell.y, tile, projectId, placement })
  }
  const unlocked = unlockedProjects(projects, totalCompleted)
  const area = layout.openArea
  const fountainUnlocked = unlocked.some((project) => project.placement === 'plaza-bottom-center')
  for (const project of unlocked) {
    switch (project.placement) {
      case 'plaza-bottom-center': {
        const tile = project.tiles[0]
        if (tile === undefined) break
        const occupied = plazaOccupiedCells(layout, [])
        const cell = { x: area.x + Math.floor((area.width - 1) / 2), y: area.y + area.height - 1 }
        if (plazaBottomCellFree(layout, cell, occupied)) put(cell, tile, project.id, project.placement)
        break
      }
      case 'plaza-bottom-corners': {
        const tile = project.tiles[0]
        if (tile === undefined) break
        const extra: Cell[] = []
        if (fountainUnlocked) extra.push({ x: area.x + Math.floor((area.width - 1) / 2), y: area.y + area.height - 1 })
        const occupied = plazaOccupiedCells(layout, extra)
        for (const x of [area.x, area.x + area.width - 1]) {
          const cell = { x, y: area.y + area.height - 1 }
          if (plazaBottomCellFree(layout, cell, occupied)) put(cell, tile, project.id, project.placement)
        }
        break
      }
      case 'main-road-row': {
        const tile = project.tiles[0]
        if (tile === undefined) break
        for (const cell of mainRoadCells(layout)) put(cell, tile, project.id, project.placement)
        break
      }
      case 'lamp-cells': {
        const tile = project.tiles[0]
        if (tile === undefined) break
        for (const cell of townLampCells(layout)) put(cell, tile, project.id, project.placement)
        break
      }
      case 'building-sign-rows': {
        const tile = project.tiles[0]
        if (tile === undefined) break
        for (const room of layout.rooms) {
          const y = room.y + room.height - 3
          if (y < room.y || y >= room.y + room.height) continue
          put({ x: room.door.x, y }, tile, project.id, project.placement)
        }
        break
      }
      case 'main-road-entry': {
        const [left, right] = project.tiles
        if (left === undefined || right === undefined) break
        const row = layout.corridorRows[0]
        if (row === undefined) break
        const road = mainRoadCells(layout)
        if (road.length < 3) break
        const sign = farmSignCell(layout)
        const signKey = sign === null ? null : cellKey(sign)
        const leftCell = { x: row.xFrom, y: row.y }
        const rightCell = { x: row.xFrom + 1, y: row.y }
        if (signKey !== null && (cellKey(leftCell) === signKey || cellKey(rightCell) === signKey)) break
        if (cellKind(layout, leftCell.x, leftCell.y) === CELL_CORRIDOR) put(leftCell, left, project.id, project.placement)
        if (cellKind(layout, rightCell.x, rightCell.y) === CELL_CORRIDOR) put(rightCell, right, project.id, project.placement)
        break
      }
    }
  }
  return [...placed.values()].sort((a, b) => a.y - b.y || a.x - b.x || codepointCompare(a.tile, b.tile))
}

/** The community board cell: the top-left cell of the plaza, unless the bulletin board or calendar board already uses it. */
export function projectBoardCell(layout: LayoutLike): Cell | null {
  const area = layout?.openArea
  if (area === undefined || area === null || area.width < 1) return null
  const cell = { x: area.x, y: area.y }
  const taken = [...bulletinBoardCells(layout), ...calendarBoardCells(layout)].map(cellKey)
  return taken.includes(cellKey(cell)) ? null : cell
}

/** Avatar interactable for the community board (same mechanism as the bulletin board): prompt avatarProjects, action open-projects. */
export function projectBoardInteractables(layout: LayoutLike): AvatarInteractable[] {
  const cell = projectBoardCell(layout)
  if (cell === null) return []
  return [{ id: 'project-board', cell, prompt: 'avatarProjects', action: { type: 'open-projects' } }]
}

/** Storage key of the celebrated project ids for one host: the prefix plus the opaque host id. */
export function celebrationStorageKey(hostId: string): string {
  return `${CELEBRATED_STORAGE_PREFIX}${hostId}`
}

/**
 * Read the celebrated project ids of one host. Missing, unreadable, corrupt, wrong-version or wrongly shaped data
 * yields an empty list and never throws; a valid list is de-duplicated and sorted by codepoint.
 */
export function readTownCelebrated(storage: LedgerStorage, hostId: string): string[] {
  if (!isValidHostId(hostId)) return []
  let raw: string | null
  try {
    raw = storage.getItem(celebrationStorageKey(hostId))
  } catch {
    return []
  }
  if (typeof raw !== 'string') return []
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return []
  }
  const value = asObject(parsed)
  if (value === null || value['version'] !== TOWN_CELEBRATED_VERSION) return []
  const keys = Object.keys(value)
  if (keys.length !== 2 || !keys.includes('projects')) return []
  const list = value['projects']
  if (!Array.isArray(list)) return []
  const ids = new Set<string>()
  for (const entry of list) {
    const id = asNonEmptyString(entry)
    if (id === null) return []
    ids.add(id)
  }
  return [...ids].sort(codepointCompare)
}

/**
 * Store the celebrated project ids of one host: de-duplicated, codepoint sorted, only `version` and `projects`.
 * Returns false (and writes nothing) for an invalid host id, an unchanged value or a storage error; never throws.
 */
export function writeTownCelebrated(storage: LedgerStorage, hostId: string, ids: readonly string[]): boolean {
  if (!isValidHostId(hostId)) return false
  const projects = [...new Set(ids.filter((id) => asNonEmptyString(id) !== null))].sort(codepointCompare)
  const serialized = JSON.stringify({ projects, version: TOWN_CELEBRATED_VERSION })
  const key = celebrationStorageKey(hostId)
  try {
    if (storage.getItem(key) === serialized) return false
    storage.setItem(key, serialized)
    return true
  } catch {
    return false
  }
}

/** Projects unlocked by this total that are not in the celebrated set yet, in table order. */
export function newlyUnlockedProjects(projects: readonly TownProject[], totalCompleted: unknown, celebrated: readonly string[]): TownProject[] {
  const seen = new Set(celebrated)
  return unlockedProjects(projects, totalCompleted).filter((project) => !seen.has(project.id))
}
