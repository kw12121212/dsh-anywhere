// 小镇全景视图模型与取景几何的纯逻辑测试（pixel-town-map t1）：
// 取景矩形（整镇顶部余量、广场、街区并集与扩展、无建筑返回 null）、屋顶取色编号与跨街区奇偶翻转、
// 有人工作集合、等待处理「!」位置、DOM 街区与建筑列表的字段与排序。
import { describe, expect, it } from 'vitest'
import { layoutTown, type RoomBox } from '../../main/scene/layout'
import { type Atlas, parseAtlas } from '../../main/scene/atlas'
import { buildScene, type Scene } from '../../main/scene/scene'
import { type SceneSpec, parseSceneSpec } from '../../main/scene/spec'
import { blockFraming, buildingIndexMap, buildTownBlocks, plazaFraming, townAlertCell, townFraming, workingRoomIds } from './town'

const { atlas, spec } = await loadTownFixture()
/**
 * 仓库根的真实图集与场景规格（测试在 node 里跑）。渲染层 tsconfig 不带 node 类型，也不 import main 侧的 testkit，
 * 所以经非字面量的动态 import 读文件：类型上只当它是「读出字节的函数」。
 */
async function loadTownFixture(): Promise<{ atlas: Atlas; spec: SceneSpec }> {
  const fs = (await import('node:fs' as string)) as { readFileSync(path: URL): Uint8Array }
  const root = new URL('../../../', import.meta.url)
  const text = (path: string): string => new TextDecoder().decode(fs.readFileSync(new URL(path, root)))
  return {
    atlas: parseAtlas(JSON.parse(text('assets/pixel/generated/frames.json')) as unknown, fs.readFileSync(new URL('assets/pixel/generated/atlas.bin', root))),
    spec: parseSceneSpec(text('testdata/pixel-office/scene-spec.json'))
  }
}
const OPEN = spec.string('model', 'model-floors-from-sections', 'openFloorId')

interface Team {
  sections: { id: string; name?: string }[]
  rooms: { id: string; sectionId: string | null; members: string[]; name?: string }[]
  /** 开放工位区（没有房间）的 Bot。 */
  open?: string[]
  agents?: string[]
}

/** 手工团队快照：每个成员一名 Bot（带会话 id），按场景管线建出首帧场景。 */
function makeScene(team: Team, live: Record<string, unknown> | null = null): Scene {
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
  return buildScene(spec, atlas, state, live, null, 0)
}

const layoutOf = (scene: Scene): ReturnType<typeof layoutTown> => scene.layouts.values().next().value as ReturnType<typeof layoutTown>
const byId = (scene: Scene, roomId: string): RoomBox => {
  const room = layoutOf(scene).rooms.find((box) => box.roomId === roomId)
  if (room === undefined) throw new Error(`布局里没有 ${roomId}`)
  return room
}

// 两个街区：A 三栋、B 四栋（都是双人房，包围盒同尺寸）；B 的房间声明顺序与码点序不同，用来验证街区内按 roomId 码点升序。
const TWO_BLOCKS: Team = {
  sections: [
    { id: 'sec-a', name: '研发' },
    { id: 'sec-b', name: '' },
    { id: 'sec-empty', name: '空分组' }
  ],
  rooms: [
    { id: 'room-a1', sectionId: 'sec-a', members: ['bot-a1a', 'bot-a1b'], name: '后端组' },
    { id: 'room-a2', sectionId: 'sec-a', members: ['bot-a2a', 'bot-a2b'] },
    { id: 'room-a3', sectionId: 'sec-a', members: ['bot-a3a', 'bot-a3b'] },
    { id: 'room-b4', sectionId: 'sec-b', members: ['bot-b4a', 'bot-b4b'] },
    { id: 'room-b1', sectionId: 'sec-b', members: ['bot-b1a', 'bot-b1b'] },
    { id: 'room-b3', sectionId: 'sec-b', members: ['bot-b3a', 'bot-b3b'] },
    { id: 'room-b2', sectionId: 'sec-b', members: ['bot-b2a', 'bot-b2b'] }
  ]
}

describe('town > 取景矩形', () => {
  it('townFraming：整张小镇换算源像素，顶部多留一行给建筑上方的「!」', () => {
    const layout = layoutOf(makeScene(TWO_BLOCKS))
    expect(townFraming(layout)).toEqual({ x: 0, y: -16, width: layout.width * 16, height: (layout.height + 1) * 16 })
  })

  it('plazaFraming：广场开放区换算源像素并向四周各扩 1 格', () => {
    const layout = layoutOf(makeScene(TWO_BLOCKS))
    const area = layout.openArea
    expect(plazaFraming(layout)).toEqual({
      x: (area.x - 1) * 16,
      y: (area.y - 1) * 16,
      width: (area.width + 2) * 16,
      height: (area.height + 2) * 16
    })
  })

  it('blockFraming：按 model.roomById 归街，取该街区建筑包围盒并集向四周各扩 1 格；没有建筑或未知街区返回 null', () => {
    const scene = makeScene(TWO_BLOCKS)
    const layout = layoutOf(scene)
    const union = (blockId: string): { x: number; y: number; width: number; height: number } => {
      const rooms = layout.rooms.filter((box) => scene.model.roomById.get(box.roomId)?.floorId === blockId)
      const minX = Math.min(...rooms.map((r) => r.x))
      const minY = Math.min(...rooms.map((r) => r.y))
      const maxX = Math.max(...rooms.map((r) => r.x + r.width))
      const maxY = Math.max(...rooms.map((r) => r.y + r.height))
      return { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
    }
    // 只归自己街区的建筑：A 的取景不因 B 的建筑而变大
    const a = union('sec-a')
    expect(blockFraming(layout, scene, 'sec-a')).toEqual({ x: (a.x - 1) * 16, y: (a.y - 1) * 16, width: (a.width + 2) * 16, height: (a.height + 2) * 16 })
    const b = union('sec-b')
    expect(blockFraming(layout, scene, 'sec-b')).toEqual({ x: (b.x - 1) * 16, y: (b.y - 1) * 16, width: (b.width + 2) * 16, height: (b.height + 2) * 16 })
    // 只归自己街区的建筑：把 B 整个街区拿掉，A 的取景逐字段不变
    const onlyA = makeScene({ sections: [{ id: 'sec-a', name: '研发' }], rooms: TWO_BLOCKS.rooms.filter((r) => r.sectionId === 'sec-a') })
    expect(blockFraming(layoutOf(onlyA), onlyA, 'sec-a')).toEqual(blockFraming(layout, scene, 'sec-a'))
    // 两个街区在同一排街道上：y 相同、x 不交叠
    expect(a.y).toBe(b.y)
    expect(a.x + a.width).toBeLessThanOrEqual(b.x)
    // 没有建筑的分组与未知街区：null
    expect(blockFraming(layout, scene, 'sec-empty')).toBeNull()
    expect(blockFraming(layout, scene, 'no-such-block')).toBeNull()
  })
})

describe('town > 屋顶取色编号与活动迹象', () => {
  it('buildingIndexMap：按街区顺序、街区内 roomId 码点升序从 0 编号；街区 A 3 栋、B 4 栋时 B 的编号从 3 起（奇偶翻转）', () => {
    const scene = makeScene(TWO_BLOCKS)
    const layout = layoutOf(scene)
    const index = buildingIndexMap(layout, scene)
    expect([...index.entries()]).toEqual([
      ['room-a1', 0],
      ['room-a2', 1],
      ['room-a3', 2],
      ['room-b1', 3],
      ['room-b2', 4],
      ['room-b3', 5],
      ['room-b4', 6]
    ])
    // 北侧建筑（门在底墙）在街道上占偶数槽位：A 的 #0、#2 在北侧（偶数 → town-roof）；
    // B 从奇数号 #3 起，北侧 #3、#5 是奇数（town-roof-alt），南侧 #4、#6 是偶数（town-roof）。
    const north = (roomId: string): boolean => byId(scene, roomId).door.y === byId(scene, roomId).y + byId(scene, roomId).height - 1
    for (const roomId of ['room-a1', 'room-a3', 'room-b1', 'room-b3']) expect(north(roomId), `${roomId} 在北侧`).toBe(true)
    for (const roomId of ['room-a2', 'room-b2', 'room-b4']) expect(north(roomId), `${roomId} 在南侧`).toBe(false)
    expect(['room-a1', 'room-a3'].map((id) => (index.get(id) ?? -1) % 2)).toEqual([0, 0])
    expect(['room-b1', 'room-b3'].map((id) => (index.get(id) ?? -1) % 2)).toEqual([1, 1])
    expect(['room-b2', 'room-b4'].map((id) => (index.get(id) ?? -1) % 2)).toEqual([0, 0])
  })

  it('未归组的房间组成首街区，排在各分组之前编号', () => {
    const scene = makeScene({ sections: [{ id: 'sec-a', name: 'A' }], rooms: [{ id: 'room-x', sectionId: 'no-such-section', members: ['bot-x1', 'bot-x2'] }, ...TWO_BLOCKS.rooms.filter((r) => r.sectionId === 'sec-a')] })
    const index = buildingIndexMap(layoutOf(scene), scene)
    expect(index.get('room-x')).toBe(0)
    expect(index.get('room-a1')).toBe(1)
    expect(scene.model.roomById.get('room-x')?.floorId).toBe(OPEN)
  })

  it('workingRoomIds：存在 Bot 满足 currentRoomId 为该房间且 status 为 working 的房间集合', () => {
    const scene = makeScene(TWO_BLOCKS, { work: { bots: { 'bot-a1b': { state: 'running' }, 'bot-b2a': { state: 'running' } } } })
    expect(scene.bots.find((b) => b.botId === 'bot-a1b')?.status).toBe('working')
    expect(scene.bots.find((b) => b.botId === 'bot-a1a')?.status).not.toBe('working')
    expect([...workingRoomIds(scene)].sort()).toEqual(['room-a1', 'room-b2'])
    expect(workingRoomIds(makeScene(TWO_BLOCKS)).size).toBe(0)
    // 只认 currentRoomId：working 但没有当前房间的 Bot 不产生任何房间
    const stub = { bots: [{ botId: 'w', status: 'working', currentRoomId: null }] } as unknown as Scene
    expect(workingRoomIds(stub).size).toBe(0)
  })

  it('townAlertCell：包围盒顶行正上方一行、水平居中的那一格', () => {
    const scene = makeScene(TWO_BLOCKS)
    for (const room of layoutOf(scene).rooms) {
      expect(townAlertCell(room)).toEqual({ x: room.x + Math.floor((room.width - 1) / 2), y: room.y - 1 })
      expect(townAlertCell(room).x).toBe(room.door.x)
    }
  })
})

describe('town > DOM 街区与建筑列表', () => {
  it('buildTownBlocks：按 model.floors 顺序列街区、街区内按 roomId 码点升序，带街区名、建筑名、成员数、working、pending 与广场信息', () => {
    const scene = makeScene(TWO_BLOCKS, { work: { bots: { 'bot-a1b': {} } } })
    const model = buildTownBlocks(scene, new Set(['room-b3', 'room-a2']), workingRoomIds(scene))
    // 街区顺序 = 分组按 sections 数组顺序，开放工位区恒在最后
    expect(model.blocks.map((b) => b.blockId)).toEqual(['sec-a', 'sec-b', 'sec-empty', OPEN])
    expect(model.blocks.map((b) => b.name)).toEqual(['研发', null, '空分组', scene.model.floors.find((f) => f.floorId === OPEN)?.name])
    // 空名分组名记为 null（界面显示通用名称）；没有建筑的分组保留为空列表
    expect(model.blocks[2]?.buildings).toEqual([])
    // 街区内建筑按 roomId 码点升序，与声明顺序无关
    expect(model.blocks[0]?.buildings.map((b) => b.roomId)).toEqual(['room-a1', 'room-a2', 'room-a3'])
    expect(model.blocks[1]?.buildings.map((b) => b.roomId)).toEqual(['room-b1', 'room-b2', 'room-b3', 'room-b4'])
    expect(model.blocks[0]?.buildings[0]).toEqual({ roomId: 'room-a1', floorId: 'sec-a', name: '后端组', memberCount: 2, working: true, pending: false })
    expect(model.blocks[0]?.buildings[1]).toEqual({ roomId: 'room-a2', floorId: 'sec-a', name: null, memberCount: 2, working: false, pending: true })
    expect(model.blocks[1]?.buildings[2]).toMatchObject({ roomId: 'room-b3', floorId: 'sec-b', pending: true })
    expect(model.blocks[1]?.buildings.every((b) => !b.working)).toBe(true)
    // 广场：开放工位区 id、名称、开放工位 Bot 数与 Agent 数
    expect(model.plaza).toEqual({ floorId: OPEN, name: scene.model.floors.find((f) => f.floorId === OPEN)?.name ?? null, openMemberCount: 0, agentCount: 0 })
  })

  it('buildTownBlocks：未归组的房间归开放工位区那个街区，广场信息带开放工位 Bot 与 Agent 数', () => {
    const scene = makeScene({ ...TWO_BLOCKS, rooms: [...TWO_BLOCKS.rooms, { id: 'room-x', sectionId: 'no-such-section', members: ['bot-x1', 'bot-x2'] }], open: ['bot-open1'], agents: ['agent-dsh'] })
    const model = buildTownBlocks(scene)
    const openBlock = model.blocks.find((b) => b.blockId === OPEN)
    expect(openBlock?.buildings.map((b) => b.roomId)).toEqual(['room-x'])
    expect(openBlock?.buildings[0]).toMatchObject({ floorId: OPEN, memberCount: 2 })
    expect(model.plaza).toMatchObject({ floorId: OPEN, openMemberCount: 1, agentCount: 1 })
  })
})
