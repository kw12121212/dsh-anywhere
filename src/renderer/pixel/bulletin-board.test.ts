import { describe, expect, it } from 'vitest'
import { type Atlas, parseAtlas, readImageIndices, tileImage } from '../../main/scene/atlas'
import { alertCells, benchCells } from '../../main/scene/ambient'
import { CELL_OPEN_FLOOR, cellKind, type Cell, type FloorLayout, openAreaSeat } from '../../main/scene/layout'
import { buildScene, type Scene } from '../../main/scene/scene'
import { type SceneSpec, parseSceneSpec } from '../../main/scene/spec'
import { townLampCells, townTreeCells } from './daylight'
import { placeOpenAreaFurniture } from './draw-floor'
import { bulletinBoardCells, bulletinBoardInteractables, bulletinBoardRect, bulletinBoardTiles, pendingKindIcon } from './bulletin-board'

const { atlas, spec } = await loadFixture()

/** 仓库根的真实图集与场景规格（测试在 node 里跑）：渲染层 tsconfig 不带 node 类型，经非字面量的动态 import 读文件。 */
async function loadFixture(): Promise<{ atlas: Atlas; spec: SceneSpec }> {
  const fs = (await import('node:fs' as string)) as { readFileSync(path: URL): Uint8Array }
  const root = new URL('../../../', import.meta.url)
  const text = (path: string): string => new TextDecoder().decode(fs.readFileSync(new URL(path, root)))
  return {
    atlas: parseAtlas(JSON.parse(text('assets/pixel/generated/frames.json')) as unknown, fs.readFileSync(new URL('assets/pixel/generated/atlas.bin', root))),
    spec: parseSceneSpec(text('testdata/pixel-office/scene-spec.json'))
  }
}

interface Team {
  sections: { id: string; name?: string }[]
  rooms: { id: string; sectionId: string | null; members: string[]; name?: string }[]
  open?: string[]
  agents?: string[]
}

/** 手工团队快照：按场景管线建出首帧场景，取小镇布局。 */
function layoutOfTeam(team: Team): FloorLayout {
  const bots: Record<string, unknown>[] = []
  for (const room of team.rooms) {
    for (const memberId of room.members) bots.push({ id: memberId, name: `Bot ${memberId}`, sectionId: null, sessionId: memberId, role: '工程师' })
  }
  for (const openId of team.open ?? []) bots.push({ id: openId, name: `Bot ${openId}`, sectionId: null, sessionId: openId, role: '工程师' })
  const state = {
    mainBotIds: [] as string[],
    sections: team.sections,
    rooms: team.rooms.map((room) => ({ id: room.id, name: room.name, members: room.members, sectionId: room.sectionId, sessionId: room.id })),
    bots,
    agents: (team.agents ?? []).map((id) => ({ id, name: `Agent ${id}` }))
  }
  const scene: Scene = buildScene(spec, atlas, state, null, null, 0)
  return scene.layouts.values().next().value as FloorLayout
}

const key = (cell: Cell): string => `${cell.x},${cell.y}`
const keys = (cells: readonly Cell[]): string[] => cells.map(key)
/** 一间房、若干开放区 Bot 与 Agent 的小镇：广场宽度随开放工位数变化。 */
const town = (openCount: number, roomCount = 1, agents = 0): Team => ({
  sections: [{ id: 'sec-a', name: '研发' }],
  rooms: Array.from({ length: roomCount }, (_, index) => ({ id: `room-${index}`, name: `房间 ${index}`, sectionId: 'sec-a', members: [`m-${index}`] })),
  open: Array.from({ length: openCount }, (_, index) => `open-${index}`),
  agents: Array.from({ length: agents }, (_, index) => `agent-${index}`)
})

describe('公告栏位置（bulletin-board-plaza-placement）', () => {
  it('标准 5 格宽广场：两格在开放区顶行的 x+1、x+2', () => {
    const layout = layoutOfTeam(town(0))
    expect(layout.openArea.width).toBe(5)
    const [first, second] = bulletinBoardCells(layout)
    expect(first).toEqual({ x: layout.openArea.x + 1, y: layout.openArea.y })
    expect(second).toEqual({ x: layout.openArea.x + 2, y: layout.openArea.y })
  })

  it('宽广场：两格仍按 x + floor((width - 2) / 2) 居中，右半紧邻', () => {
    for (const openCount of [1, 3, 6, 7, 12, 13, 25]) {
      const layout = layoutOfTeam(town(openCount))
      const cells = bulletinBoardCells(layout)
      expect(cells, `open=${openCount}`).toHaveLength(2)
      const x = layout.openArea.x + Math.floor((layout.openArea.width - 2) / 2)
      expect(cells[0], `open=${openCount}`).toEqual({ x, y: layout.openArea.y })
      expect(cells[1], `open=${openCount}`).toEqual({ x: x + 1, y: layout.openArea.y })
    }
  })

  it('多种布局下两格都是广场开放区地板，不落在开放工位、广场家具、长椅、树、路灯、告警格或任何建筑上', () => {
    const cases: [number, number, number][] = [[0, 1, 0], [1, 1, 0], [3, 2, 0], [7, 2, 1], [12, 5, 0], [25, 12, 2]]
    for (const [openCount, roomCount, agents] of cases) {
      const label = `open=${openCount} rooms=${roomCount} agents=${agents}`
      const layout = layoutOfTeam(town(openCount, roomCount, agents))
      const cells = bulletinBoardCells(layout)
      expect(cells, label).toHaveLength(2)
      for (const cell of cells) {
        expect(cellKind(layout, cell.x, cell.y), `${label} ${key(cell)}`).toBe(CELL_OPEN_FLOOR)
        for (let index = 0; index < layout.openSeatCount; index++) {
          const seat = openAreaSeat(layout, index)
          if (seat !== null) expect(key(seat), `${label} 工位 ${key(seat)}`).not.toBe(key(cell))
        }
        expect(keys(placeOpenAreaFurniture(layout).map((item) => ({ x: item.x, y: item.y }))), label).not.toContain(key(cell))
        expect(keys(benchCells(layout)), label).not.toContain(key(cell))
        expect(keys(townTreeCells(layout)), label).not.toContain(key(cell))
        expect(keys(townLampCells(layout)), label).not.toContain(key(cell))
        expect(keys(alertCells(layout)), label).not.toContain(key(cell))
        for (const room of layout.rooms) {
          const inside = cell.x >= room.x && cell.x < room.x + room.width && cell.y >= room.y && cell.y < room.y + room.height
          expect(inside, `${label} ${room.roomId}`).toBe(false)
        }
      }
      // 两格左右紧邻、同在顶行，矩形是两格宽一格高
      expect(cells[1]!.x, label).toBe(cells[0]!.x + 1)
      expect(bulletinBoardRect(layout), label).toEqual({ x: cells[0]!.x * 16, y: cells[0]!.y * 16, width: 32, height: 16 })
    }
  })

  it('缺 openArea 或宽小于 2：没有公告栏（空格子与 null 矩形）', () => {
    expect(bulletinBoardCells(undefined)).toEqual([])
    expect(bulletinBoardCells(null)).toEqual([])
    expect(bulletinBoardCells({} as never)).toEqual([])
    expect(bulletinBoardRect(undefined)).toBeNull()
    expect(bulletinBoardRect({ openArea: { x: 2, y: 6, width: 1, height: 6 } })).toBeNull()
    // 手写最小开放区也按同一公式取格
    expect(bulletinBoardCells({ openArea: { x: 3, y: 4, width: 6, height: 5 } })).toEqual([
      { x: 5, y: 4 },
      { x: 6, y: 4 }
    ])
  })
})

describe('公告栏瓦片与种类图标', () => {
  it('化身相邻交互物：两格各一项，提示 avatarBulletin、动作 open-bulletin；没有公告栏时为空数组', () => {
    const layout = layoutOfTeam(town(0))
    const cells = bulletinBoardCells(layout)
    expect(bulletinBoardInteractables(layout)).toEqual([
      { id: 'bulletin-board-left', cell: cells[0], prompt: 'avatarBulletin', action: { type: 'open-bulletin' } },
      { id: 'bulletin-board-right', cell: cells[1], prompt: 'avatarBulletin', action: { type: 'open-bulletin' } }
    ])
    expect(bulletinBoardInteractables(undefined)).toEqual([])
    expect(bulletinBoardInteractables({ openArea: { x: 1, y: 1, width: 1, height: 2 } })).toEqual([])
  })

  it('无待处理项是空白板左右半，有待处理项是贴纸张左右半；四片都在图集里，两套像素不同', () => {
    expect(bulletinBoardTiles(false)).toEqual(['town-bulletin-left', 'town-bulletin-right'])
    expect(bulletinBoardTiles(true)).toEqual(['town-bulletin-papers-left', 'town-bulletin-papers-right'])
    /** 瓦片的 16×16 调色板槽位行（按图集像素索引回查调色板槽位名）。 */
    const rows = (tileId: string): string[][] => {
      const image = tileImage(atlas, tileId)
      if (image === null) throw new Error(`图集里没有 ${tileId}`)
      expect([image.width, image.height], tileId).toEqual([16, 16])
      const indices = readImageIndices(atlas, image)
      return Array.from({ length: 16 }, (_, row) => Array.from(indices.subarray(row * 16, row * 16 + 16), (index) => atlas.palette.find((entry) => entry.index === index)?.name ?? '?'))
    }
    const flat = (tileId: string): string[] => rows(tileId).flat()
    const blank = flat('town-bulletin-left').join() + flat('town-bulletin-right').join()
    const papers = flat('town-bulletin-papers-left').join() + flat('town-bulletin-papers-right').join()
    expect(blank).not.toBe(papers)
    // 两套都是 16×16、透明底（四角透明）、只用固定色槽：不引用保留槽位与状态槽位
    for (const tileId of [...bulletinBoardTiles(false), ...bulletinBoardTiles(true)]) {
      const lines = rows(tileId)
      expect(lines[0]![0], tileId).toBe('transparent')
      expect(lines[0]![15], tileId).toBe('transparent')
      expect(lines[15]![0], tileId).toBe('transparent')
      expect(lines[15]![15], tileId).toBe('transparent')
      // 透明、墙浅色 / 基色 / 暗色、家具木色三阶、轮廓：全是固定槽位
      const allowed = new Set(['transparent', 'wall.light', 'wall.base', 'wall.dark', 'furniture.light', 'furniture.base', 'furniture.dark', 'outline.ink'])
      for (const slot of flat(tileId)) expect(allowed.has(slot), `${tileId} 用了 ${slot}`).toBe(true)
    }
  })

  it('六类待处理项各有图标，未知名回退 needsyou', () => {
    expect(pendingKindIcon('question')).toBe('question')
    expect(pendingKindIcon('approval')).toBe('approval')
    expect(pendingKindIcon('secret')).toBe('secret')
    expect(pendingKindIcon('connector')).toBe('connector')
    expect(pendingKindIcon('learning')).toBe('learning')
    expect(pendingKindIcon('browser')).toBe('browser')
    expect(pendingKindIcon('unknown-kind')).toBe('needsyou')
    expect(pendingKindIcon('')).toBe('needsyou')
  })
})
