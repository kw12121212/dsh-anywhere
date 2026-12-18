/**
 * 玩家化身（pixel-office-player-avatar）纯逻辑测试：出生与所在建筑、持久化记录校验与恢复回退、点击 A* 寻路与键盘单步、
 * 150ms 步进与门格进出建筑、镜头柔跟、相邻格交互登记与确定性选择。布局与坐标取自真实规格与夹具。
 */
import { describe, expect, it } from 'vitest'
import { CELL_VOID, cellKind, isWalkable, type Cell, type FloorLayout } from '../../main/scene/layout'
import { readPathfindingRules, type PathfindingRules } from '../../main/scene/pathfinding'
import { type Atlas, parseAtlas } from '../../main/scene/atlas'
import { buildScene, type Scene } from '../../main/scene/scene'
import type { SceneSpec } from '../../main/scene/spec'
import { parseSceneSpec } from '../../main/scene/spec'
import {
  AVATAR_EXTRA_INTERACTABLES,
  avatarLayoutUsable,
  BEAT_MS,
  advanceAvatar,
  avatarFollowFrame,
  avatarRoomOfCell,
  findAdjacentInteractable,
  planClickMove,
  planKeyboardMove,
  restoreAvatar,
  sanitizeAvatarSaved,
  spawnAvatarCell,
  villagerInteractables,
  type AvatarInteractable,
  type AvatarRuntime,
  type AvatarStep
} from './avatar'
import { fitFrame, fitScale, type CameraFrame } from './camera'

/** 仓库根的真实图集、场景规格与夹具（测试在 node 里跑）：渲染层 tsconfig 不带 node 类型、不引用 main 侧的夹具工具，经非字面量的动态 import 读文件。 */
async function loadRepo(): Promise<{ spec: SceneSpec; atlas: Atlas }> {
  const fs = (await import('node:fs' as string)) as { readFileSync(path: URL): Uint8Array }
  const root = new URL('../../../', import.meta.url)
  const text = (path: string): string => new TextDecoder().decode(fs.readFileSync(new URL(path, root)))
  return { spec: parseSceneSpec(text('testdata/pixel-office/scene-spec.json')), atlas: parseAtlas(JSON.parse(text('assets/pixel/generated/frames.json')) as unknown, fs.readFileSync(new URL('assets/pixel/generated/atlas.bin', root))) }
}
async function envelope(fixtureId: string, file: 'state' | 'live'): Promise<unknown> {
  const fs = (await import('node:fs' as string)) as { readFileSync(path: URL): Uint8Array }
  const raw = JSON.parse(new TextDecoder().decode(fs.readFileSync(new URL(`testdata/pixel-office/fixtures/${fixtureId}/${file}.json`, new URL('../../../', import.meta.url))))) as { value: unknown }
  return raw.value
}
const { spec, atlas } = await loadRepo()
const rules: PathfindingRules = readPathfindingRules(spec)
const fixtures = new Map<string, { state: unknown; live: unknown }>()
for (const fixtureId of ['cross-block-delegation', 'idle-stroll']) fixtures.set(fixtureId, { state: await envelope(fixtureId, 'state'), live: await envelope(fixtureId, 'live') })
const stateOf = (fixtureId: string): unknown => fixtures.get(fixtureId)!.state
const liveOf = (fixtureId: string): unknown => fixtures.get(fixtureId)!.live
const at = (cell: Cell | null): string => (cell === null ? 'null' : `${cell.x},${cell.y}`)
/** 夹具 cross-block-delegation 的小镇：广场 (0,6) 5×6、主路 y=8（x=5..20）、两栋建筑各在 (9,7) 与 (17,7) 开门。 */
const town = (): { layout: FloorLayout; scene: Scene } => {
  const scene = buildScene(spec, atlas, stateOf('cross-block-delegation'), liveOf('cross-block-delegation'), null, 0)
  return { layout: scene.layouts.values().next().value as FloorLayout, scene }
}
const { layout } = town()

function runtimeAt(cell: Cell, path: AvatarStep[] = [], stepStartedAt: number | null = null): AvatarRuntime {
  return { cell, facing: 'down', moving: path.length > 0, roomId: avatarRoomOfCell(layout, cell), path: [...path], stepStartedAt }
}

describe('出生点与所在建筑', () => {
  it('出生在广场开放区中心格；室内格与门格属于该房间，街道与广场格在室外；空团队首帧布局同样取中心', () => {
    expect(layout.openArea).toEqual({ x: 0, y: 6, width: 5, height: 6 })
    expect(at(spawnAvatarCell(layout))).toBe('2,8')
    expect(cellKind(layout, 2, 8)).toBe(5)
    expect(layout.rooms[0]!.interior).toEqual({ x: 7, y: 1, width: 5, height: 6 })
    expect(avatarRoomOfCell(layout, { x: 8, y: 3 })).toBe('session-room-1')
    expect(at(layout.rooms[0]!.door)).toBe('9,7')
    expect(avatarRoomOfCell(layout, layout.rooms[0]!.door)).toBe('session-room-1')
    expect(avatarRoomOfCell(layout, { x: 17, y: 2 })).toBe('session-room-2')
    for (const cell of [{ x: 9, y: 8 }, { x: 2, y: 8 }, { x: 6, y: 0 }, { x: 0, y: 0 }, { x: 12, y: 1 }]) expect(avatarRoomOfCell(layout, cell), at(cell)).toBeNull()
    const empty = buildScene(spec, atlas, {}, null, null, 0).layouts.values().next().value as FloorLayout
    expect(empty.openArea).toEqual({ x: 0, y: 0, width: 5, height: 6 })
    expect(at(spawnAvatarCell(empty))).toBe('2,2')
  })
})

describe('持久化记录的校验与恢复', () => {
  it('sanitize：恰含 cell{x,y} 与 roomId、坐标为 0..10000 的整数、roomId 为非空字符串或 null 才通过，其余一律 null', () => {
    expect(sanitizeAvatarSaved({ cell: { x: 9, y: 7 }, roomId: 'session-room-1' })).toEqual({ cell: { x: 9, y: 7 }, roomId: 'session-room-1' })
    expect(sanitizeAvatarSaved({ cell: { x: 10000, y: 0 }, roomId: null })).toEqual({ cell: { x: 10000, y: 0 }, roomId: null })
    for (const bad of [
      null, undefined, 'x', [], {}, { cell: { x: 1, y: 2 } }, { roomId: null }, { cell: { x: 1, y: 2 }, roomId: null, extra: 1 },
      { cell: { x: 1 }, roomId: null }, { cell: { x: 1, y: 2, z: 3 }, roomId: null }, { cell: [1, 2], roomId: null },
      { cell: { x: 1.5, y: 2 }, roomId: null }, { cell: { x: -1, y: 2 }, roomId: null }, { cell: { x: 1, y: 10001 }, roomId: null }, { cell: { x: '1', y: 2 }, roomId: null },
      { cell: { x: 1, y: 2 }, roomId: '' }, { cell: { x: 1, y: 2 }, roomId: 3 }, { cell: { x: NaN, y: 2 }, roomId: null }
    ]) {
      expect(sanitizeAvatarSaved(bad), JSON.stringify(bad)).toBeNull()
    }
  })

  it('restore：记录合法、格可走且 roomId 与当前布局一致才采用；越界、变墙、房间错配、室外格带房间或没有记录都回广场中心与室外', () => {
    const door = layout.rooms[0]!.door
    expect(restoreAvatar(layout, { cell: door, roomId: 'session-room-1' })).toEqual({ cell: door, roomId: 'session-room-1' })
    expect(restoreAvatar(layout, { cell: { x: 2, y: 10 }, roomId: null })).toEqual({ cell: { x: 2, y: 10 }, roomId: null })
    const spawn = { cell: spawnAvatarCell(layout), roomId: null }
    expect(restoreAvatar(layout, null)).toEqual(spawn)
    expect(restoreAvatar(layout, { cell: { x: 6, y: 0 }, roomId: null }), '墙格不可走').toEqual(spawn)
    expect(restoreAvatar(layout, { cell: { x: 99, y: 99 }, roomId: null }), '越界').toEqual(spawn)
    expect(restoreAvatar(layout, { cell: door, roomId: 'session-room-2' }), '房间错配').toEqual(spawn)
    expect(restoreAvatar(layout, { cell: { x: 9, y: 8 }, roomId: 'session-room-1' }), '室外格却带着房间').toEqual(spawn)
    expect(restoreAvatar(layout, sanitizeAvatarSaved({ cell: { x: 1.5, y: 2 }, roomId: null })), '非法记录').toEqual(spawn)
    // 布局变化：按空团队首帧保存的广场中心 (2,3)，在真实团队布局里是镇外草地（不可走）→ 回当前广场中心
    const empty = buildScene(spec, atlas, {}, null, null, 0).layouts.values().next().value as FloorLayout
    const savedOnEmpty = { cell: spawnAvatarCell(empty), roomId: null }
    expect(at(savedOnEmpty.cell)).toBe('2,2')
    expect(restoreAvatar(empty, savedOnEmpty)).toEqual(savedOnEmpty)
    expect(isWalkable(layout, 2, 2)).toBe(false)
    expect(restoreAvatar(layout, savedOnEmpty)).toEqual(spawn)
  })
})

describe('点击寻路与键盘单步', () => {
  it('点击不可走或越界的格返回 null；点击可走格得到从当前格出发、去掉起点的相邻步序列，终点是目标，每步都落在可走格', () => {
    const runtime = runtimeAt({ x: 2, y: 8 })
    expect(planClickMove(rules, layout, runtime, { x: 6, y: 0 })).toBeNull()
    expect(planClickMove(rules, layout, runtime, { x: 99, y: 99 })).toBeNull()
    expect(planClickMove(rules, layout, runtime, { x: 5, y: 9 }), '广场东侧是草地').toBeNull()
    const path = planClickMove(rules, layout, runtime, { x: 14, y: 8 })!
    expect(path).toHaveLength(12)
    expect(at(path[0]!.from)).toBe('2,8')
    expect(path.every((step) => step.direction === 'right')).toBe(true)
    expect(at(path[path.length - 1]!.to)).toBe('14,8')
    // 进建筑：沿主路到门前，再上门格进室内
    const intoRoom = planClickMove(rules, layout, runtime, { x: 9, y: 6 })!
    expect(at(intoRoom[intoRoom.length - 2]!.to)).toBe('9,7')
    expect(at(intoRoom[intoRoom.length - 1]!.to)).toBe('9,6')
    for (const [index, step] of intoRoom.entries()) {
      expect(Math.abs(step.to.x - step.from.x) + Math.abs(step.to.y - step.from.y), `第 ${index} 步走一格`).toBe(1)
      expect(isWalkable(layout, step.to.x, step.to.y), `第 ${index} 步落在可走格`).toBe(true)
      if (index > 0) expect(at(step.from), `第 ${index} 步接上一步`).toBe(at(intoRoom[index - 1]!.to))
    }
    expect(planClickMove(rules, layout, runtime, { x: 2, y: 8 }), '点击自己所在的格').toEqual([])
  })

  it('不可达返回 null：门格被堵死后建筑内部走不到', () => {
    const cells = Uint8Array.from(layout.cells)
    cells[7 * layout.width + 9] = CELL_VOID
    const blocked: FloorLayout = { ...layout, cells }
    expect(isWalkable(blocked, 9, 7)).toBe(false)
    expect(planClickMove(rules, blocked, runtimeAt({ x: 2, y: 8 }), { x: 9, y: 6 })).toBeNull()
  })

  it('移动中再点击：从队列最后一个 to 求路，正在走的一步保留、尚未开始的剩余队列被替换', () => {
    const first = planClickMove(rules, layout, runtimeAt({ x: 2, y: 8 }), { x: 6, y: 8 })!
    expect(first).toHaveLength(4)
    const walking = runtimeAt({ x: 2, y: 8 }, first, 0)
    const retarget = planClickMove(rules, layout, walking, { x: 9, y: 7 })!
    expect(retarget[0]).toEqual(first[0])
    expect(at(retarget[retarget.length - 1]!.to)).toBe('9,7')
    expect(retarget.slice(1)[0]!.from).toEqual(first[first.length - 1]!.to)
    expect(retarget.slice(1).map((step) => step.direction)).toEqual(['right', 'right', 'right', 'up'])
    expect(planClickMove(rules, layout, walking, { x: 6, y: 0 }), '移动中点墙仍返回 null').toBeNull()
  })

  it('键盘单步：移动中忽略；邻格可走时生成单步路径，不可走或越界不动', () => {
    const still = runtimeAt({ x: 9, y: 8 })
    expect(planKeyboardMove(layout, still, 'up')).toEqual([{ from: { x: 9, y: 8 }, to: { x: 9, y: 7 }, direction: 'up' }])
    expect(planKeyboardMove(layout, still, 'left')).toEqual([{ from: { x: 9, y: 8 }, to: { x: 8, y: 8 }, direction: 'left' }])
    expect(planKeyboardMove(layout, still, 'right')).toEqual([{ from: { x: 9, y: 8 }, to: { x: 10, y: 8 }, direction: 'right' }])
    expect(planKeyboardMove(layout, still, 'down'), '主路下方是草地').toBeNull()
    expect(planKeyboardMove(layout, runtimeAt({ x: 0, y: 8 }), 'left'), '广场西缘').toBeNull()
    expect(planKeyboardMove(layout, runtimeAt({ x: 8, y: 1 }), 'up'), '室内上沿是墙').toBeNull()
    const walking = runtimeAt({ x: 9, y: 9 }, [{ from: { x: 9, y: 8 }, to: { x: 8, y: 8 }, direction: 'left' }], 0)
    for (const direction of ['up', 'right', 'down', 'left'] as const) expect(planKeyboardMove(layout, walking, direction)).toBeNull()
  })
})

describe('150ms 步进与门格进出建筑', () => {
  it('每步 150ms：进度钳到 [0,1]；走完一步后 cell=to、facing=移动方向、roomId 重算，路径剩余就开始下一步，走完停下', () => {
    const below = { x: 9, y: 8 }
    const door = layout.rooms[0]!.door
    const path: AvatarStep[] = [
      { from: below, to: door, direction: 'up' },
      { from: door, to: { x: 9, y: 6 }, direction: 'up' },
      { from: { x: 9, y: 6 }, to: { x: 8, y: 6 }, direction: 'left' }
    ]
    const runtime = runtimeAt(below, path, 1000)
    expect(advanceAvatar(runtime, 900, layout)).toMatchObject({ progress: 0, prevCell: below, roomChanged: false })
    expect(advanceAvatar(runtime, 1000, layout)).toMatchObject({ progress: 0, prevCell: below, roomChanged: false })
    expect(advanceAvatar(runtime, 1075, layout)).toMatchObject({ progress: 0.5, prevCell: below, roomChanged: false })
    expect(runtime.cell).toEqual(below)
    // 150ms 到点：进入门格，所在建筑由室外变为 session-room-1
    expect(advanceAvatar(runtime, 1150, layout)).toEqual({ progress: 1, prevCell: below, roomChanged: true })
    expect(runtime).toMatchObject({ cell: door, facing: 'up', roomId: 'session-room-1', moving: true })
    expect(runtime.path).toHaveLength(2)
    expect(runtime.stepStartedAt).toBe(1150)
    // 再走一步仍在同一建筑：roomChanged 为假
    expect(advanceAvatar(runtime, 1300, layout)).toEqual({ progress: 1, prevCell: door, roomChanged: false })
    expect(runtime.cell).toEqual({ x: 9, y: 6 })
    // 最后一步走完：moving 为假、计时清空
    expect(advanceAvatar(runtime, 1450, layout)).toEqual({ progress: 1, prevCell: { x: 9, y: 6 }, roomChanged: false })
    expect(runtime).toMatchObject({ cell: { x: 8, y: 6 }, facing: 'left', roomId: 'session-room-1', moving: false, path: [], stepStartedAt: null })
    expect(advanceAvatar(runtime, 2000, layout), '没有在走的步').toEqual({ progress: 1, prevCell: null, roomChanged: false })
    // 超出的时间结转到下一步：第 1 步用了 300ms，第 2 步立即完成、只剩 10ms 的进度
    const two = runtimeAt(below, path.slice(0, 2), 0)
    expect(advanceAvatar(two, BEAT_MS * 2 + 10, layout).roomChanged).toBe(true)
    expect(two.stepStartedAt).toBe(BEAT_MS + 10)
    expect(two.cell).toEqual(door)
    expect(two.moving).toBe(true)
  })

  it('从门格走回街道：所在建筑由 session-room-1 变回室外', () => {
    const door = layout.rooms[0]!.door
    const runtime = runtimeAt(door, [{ from: door, to: { x: 9, y: 8 }, direction: 'down' }], 0)
    expect(runtime.roomId).toBe('session-room-1')
    expect(advanceAvatar(runtime, BEAT_MS, layout)).toEqual({ progress: 1, prevCell: door, roomChanged: true })
    expect(runtime).toMatchObject({ cell: { x: 9, y: 8 }, facing: 'down', roomId: null, moving: false })
  })
})

describe('镜头柔跟', () => {
  const bounds = { x: 0, y: 0, width: layout.width * 16, height: layout.height * 16 }
  const viewW = 800
  const viewH = 600

  it('未缩放的整镇取景：内容不大于视口，跟随结果与当前帧一致、scale 不变', () => {
    const minScale = fitScale(bounds, viewW, viewH)
    const whole = fitFrame(bounds, viewW, viewH)
    expect(whole.scale).toBe(minScale)
    for (const progress of [0, 0.5, 1]) expect(avatarFollowFrame(whole, { x: 9 * 16 + 8, y: 7 * 16 + 8 }, bounds, viewW, viewH, minScale, 0, progress)).toEqual(whole)
  })

  it('放大后跟随化身格中心并钳在边界内，scale 不变；进度 0 是当前帧、1 是目标帧，中间线性插值；对话框让位时在左侧可用区内居中', () => {
    const minScale = fitScale(bounds, viewW, viewH)
    // 整数倍放大（视口 800×600 下整镇适配约 2.38 倍）：可视世界 100×75，比小镇小，才会平移
    const zoomed: CameraFrame = { x: 100, y: 60, scale: 8 }
    expect(viewW / zoomed.scale).toBeLessThan(bounds.width)
    const centre = { x: 9 * 16 + 8, y: 7 * 16 + 8 }
    const followed = avatarFollowFrame(zoomed, centre, bounds, viewW, viewH, minScale, 0, 1)
    expect(followed.scale).toBe(zoomed.scale)
    expect(followed.x).toBe(centre.x - viewW / (2 * zoomed.scale))
    expect(followed.y).toBe(centre.y - viewH / (2 * zoomed.scale))
    expect(avatarFollowFrame(zoomed, centre, bounds, viewW, viewH, minScale, 0, 0)).toEqual(zoomed)
    const half = avatarFollowFrame(zoomed, centre, bounds, viewW, viewH, minScale, 0, 0.5)
    expect(half.x).toBeCloseTo(zoomed.x + (followed.x - zoomed.x) * 0.5)
    expect(half.y).toBeCloseTo(zoomed.y + (followed.y - zoomed.y) * 0.5)
    // 化身在镇角：目标帧被钳在边界内，不出镇
    const corner = avatarFollowFrame(zoomed, { x: 0, y: 0 }, bounds, viewW, viewH, minScale, 0, 1)
    expect(corner).toMatchObject({ x: 0, y: 0 })
    const far = avatarFollowFrame(zoomed, { x: bounds.width, y: bounds.height }, bounds, viewW, viewH, minScale, 0, 1)
    expect(far.x + viewW / zoomed.scale).toBeCloseTo(bounds.width)
    expect(far.y + viewH / zoomed.scale).toBeCloseTo(bounds.height)
    const inset = avatarFollowFrame(zoomed, centre, bounds, viewW, viewH, minScale, 200, 1)
    expect(inset.x).toBe(centre.x - (viewW - 200) / (2 * zoomed.scale))
    expect(inset.x).toBeGreaterThan(followed.x)
  })
})

describe('相邻格交互', () => {
  it('取曼哈顿距离恰 1 的候选里 y 升序、x 升序、id 码点序最小的一项；同格与距离 2 都不相邻；没有候选返回 null', () => {
    const cell = { x: 5, y: 5 }
    const item = (id: string, x: number, y: number): AvatarInteractable => ({ id, cell: { x, y }, prompt: 'avatarTalk', action: { type: 'open-bot', botId: id } })
    expect(findAdjacentInteractable(cell, [item('b', 6, 5), item('a', 5, 4), item('c', 4, 5), item('far', 7, 5), item('same', 5, 5)])).toEqual(item('a', 5, 4))
    expect(findAdjacentInteractable(cell, [item('b', 6, 5), item('c', 4, 5)])).toEqual(item('c', 4, 5))
    expect(findAdjacentInteractable(cell, [item('b', 6, 5), item('B', 6, 5)])!.id).toBe('B')
    expect(findAdjacentInteractable(cell, [])).toBeNull()
    expect(findAdjacentInteractable(cell, [item('same', 5, 5), item('far', 5, 7)])).toBeNull()
    expect(AVATAR_EXTRA_INTERACTABLES).toEqual([])
  })

  it('村民登记：小镇全景只登记室外村民，建筑内部只登记该房间里的村民，动作与热区相同（open-bot）；extras 叠加后同一次确认拿到同一动作', () => {
    const strollScene = buildScene(spec, atlas, stateOf('idle-stroll'), liveOf('idle-stroll'), null, 0)
    const stroll = strollScene.layouts.values().next().value as FloorLayout
    const plazaBot = strollScene.bots.find((bot) => bot.botId === 'idle-e-plaza-1')!
    expect(at(plazaBot.cell)).toBe('1,17')
    const overview = villagerInteractables(strollScene, stroll, { level: 'overview', roomId: null })
    expect(overview).toEqual([{ id: 'idle-e-plaza-1', cell: plazaBot.cell, prompt: 'avatarTalk', action: { type: 'open-bot', botId: 'idle-e-plaza-1' } }])
    const { scene } = town()
    expect(villagerInteractables(scene, layout, { level: 'overview', roomId: null })).toEqual([])
    // 建筑内部按所在楼层的布局登记：三个 Bot 都在 sec-beta 的房间二里
    const beta = scene.layouts.get('sec-beta') as FloorLayout
    const inRoom = villagerInteractables(scene, beta, { level: 'room', roomId: 'session-room-2' })
    expect(inRoom.map((item) => item.id)).toEqual(['session-bot-a', 'session-bot-b', 'session-bot-c'])
    expect(inRoom.every((item) => item.action.type === 'open-bot' && item.prompt === 'avatarTalk')).toBe(true)
    expect(villagerInteractables(scene, layout, { level: 'room', roomId: 'session-room-1' })).toEqual([])
    expect(villagerInteractables(scene, beta, { level: 'room', roomId: 'session-room-1' }), '别的楼层的布局里没有这间房').toEqual([])
    expect(villagerInteractables(scene, layout, { level: 'overview', roomId: null }, [])).toEqual([])
    // 未来的交互物只要登记 cell、词条与动作，就能被同一个选择函数选中并执行它的动作（公告栏样例）
    const bulletin: AvatarInteractable = { id: 'bulletin', cell: { x: 2, y: 17 }, prompt: 'avatarTalk', action: { type: 'room-object', tab: 'board' } }
    const combined = villagerInteractables(strollScene, stroll, { level: 'overview', roomId: null }, [bulletin])
    expect(combined.map((item) => item.id)).toEqual(['idle-e-plaza-1', 'bulletin'])
    const nextToBulletin = findAdjacentInteractable({ x: 3, y: 17 }, combined)!
    expect(nextToBulletin).toBe(bulletin)
    expect(nextToBulletin.action).toEqual({ type: 'room-object', tab: 'board' })
    expect(findAdjacentInteractable({ x: 1, y: 18 }, combined)!.id).toBe('idle-e-plaza-1')
    expect(villagerInteractables(strollScene, undefined, { level: 'overview', roomId: null })).toEqual([])
  })
})

describe('承载化身的布局', () => {
  it('带广场与房间包围盒的布局才承载化身：缺 openArea / rooms 的半成品布局或布局替身不承载', () => {
    const layout = town().layout
    expect(avatarLayoutUsable(layout)).toBe(true)
    expect(avatarLayoutUsable(undefined)).toBe(false)
    expect(avatarLayoutUsable({ ...layout, openArea: undefined } as unknown as FloorLayout)).toBe(false)
    expect(avatarLayoutUsable({ ...layout, rooms: undefined } as unknown as FloorLayout)).toBe(false)
  })
})
