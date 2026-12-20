// 建筑内部只读信息面板的纯逻辑测试（electron-office-inworld-info t1）：
// 解码与上限/溢出、目标阶段归一化与 current、工具优先级、家具落定、缺失/空/畸形降级、面板几何与避让、compact 阈值、全景与私聊为空、不修改输入。
import { describe, expect, it } from 'vitest'
import type { FloorLayout, RoomBox } from '../../main/scene/layout'
import type { Scene, SceneAgentSprite, SceneBot } from '../../main/scene/scene'
import {
  computeInworldPanels,
  decodeInworldInfo,
  INWORLD_COMPACT_BELOW_CSS_SCALE,
  INWORLD_PALETTE_SLOTS,
  inworldPanelsSignature,
  toInworldDrawLayer,
  type InworldInput,
  type InworldPanel,
  type InworldRect
} from './inworld-info'

// 标准双人房（与热区测试同一夹具，simple-packing 的 session-room-a）：包围盒 (1,0) 7×8、内部 (2,1) 5×6、门 (4,7)、工位 (3,2) 与 (5,2)
const ROOM_A: RoomBox = {
  roomId: 'room-a',
  x: 1,
  y: 0,
  width: 7,
  height: 8,
  interior: { x: 2, y: 1, width: 5, height: 6 },
  door: { x: 4, y: 7 },
  seats: [
    { botId: 'bot-1', x: 3, y: 2 },
    { botId: 'bot-2', x: 5, y: 2 }
  ]
}
// 门在内部左列正下方的房间：目标条（门同列的内部顶行）与白板（左上）争同一格，目标条先占格，白板被省略
const ROOM_LOW_DOOR: RoomBox = { roomId: 'room-low-door', x: 1, y: 10, width: 5, height: 7, interior: { x: 2, y: 11, width: 3, height: 4 }, door: { x: 2, y: 15 }, seats: [] }
const layout = { floorId: 'sec-a', width: 16, height: 20, rooms: [ROOM_A, ROOM_LOW_DOOR] } as unknown as FloorLayout
const FRAME = { width: 32, height: 48 }

type BotRest = Partial<Pick<SceneBot, 'floorId' | 'moving' | 'targetCell' | 'status'>>
const bot = (botId: string, x: number, y: number, rest: BotRest = {}): SceneBot =>
  ({
    botId,
    floorId: 'sec-a',
    cell: { x, y },
    facing: 'down',
    status: 'idle',
    moving: false,
    speaking: false,
    targetCell: null,
    waitTicks: 0,
    // 【适配理由：electron-office-actor-interaction 的 SceneBot 新增第 14 个字段 delegationStartedAt；替身补 null，断言不变】
    delegationStartedAt: null,
    doneSeen: new Map<string, number>(),
    homeRoomId: null,
    currentRoomId: null,
    memberRoomIds: [],
    ...rest
  }) as SceneBot
const agent = (agentId: string, x: number, y: number): SceneAgentSprite => ({ agentId, floorId: 'sec-a', cell: { x, y }, facing: 'down', moving: false, status: 'idle' }) as SceneAgentSprite
const scene = (bots: readonly SceneBot[], agents: readonly SceneAgentSprite[] = []): Scene => ({ bots, agents, model: { roomById: new Map() } }) as unknown as Scene

const FULL_ROOM = {
  id: 'room-a',
  tasks: {
    t_1: { id: 't_1', botId: 'bot-1', goal: 'first task', status: 'active', startedAt: 100 },
    t_2: { id: 't_2', botId: 'bot-2', goal: 'second task', status: 'blocked', startedAt: 200 },
    t_3: { id: 't_3', botId: 'bot-1', goal: 'third task', status: 'review', startedAt: 300 }
  },
  todos: [
    { id: 'd1', text: 'done todo', done: true, createdAt: 10 },
    { id: 'o2', text: 'open todo b', done: false, createdAt: 30 },
    { id: 'o1', text: 'open todo a', done: false, createdAt: 20 }
  ],
  goal: { title: 'Ship v2', status: 'active', current: 's2', stages: [{ id: 's1', title: 'Design', status: 'done' }, { id: 's2', title: 'Build', status: 'active' }] }
}
const WORK = { rooms: { 'room-a': [{ botId: 'bot-1', tool: 'cargo' }] }, bots: { 'bot-1': { tool: 'bash' }, 'bot-2': { tool: 'git' } } }

const base = (over: Partial<InworldInput> = {}): InworldInput => ({
  level: 'room',
  roomId: 'room-a',
  layout,
  scene: scene([bot('bot-1', 3, 2), bot('bot-2', 5, 2)]),
  camera: { x: 0, y: 0, scale: 4 },
  view: { cssW: 800, cssH: 500, dpr: 1 },
  frame: FRAME,
  roomRaw: FULL_ROOM,
  work: WORK,
  ...over
})
/** 取第一个指定类别的面板，并按类别收窄到对应的联合成员。 */
const byKind = <K extends InworldPanel['kind']>(panels: readonly InworldPanel[], kind: K): Extract<InworldPanel, { readonly kind: K }> => {
  const found = panels.find((panel) => panel.kind === kind)
  if (found === undefined) throw new Error(`missing ${kind}`)
  return found as Extract<InworldPanel, { readonly kind: K }>
}
/** 世界源像素矩形 → [x, y, width, height] */
const box = (rect: InworldRect): [number, number, number, number] => [rect.x, rect.y, rect.width, rect.height]
const sameBox = (a: InworldRect, b: InworldRect): boolean => a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y

describe('inworld-info > 解码', () => {
  it('任务卡按 startedAt 升序最多 3 条并记溢出、历史任务不显示；待办未完成在前再按 createdAt 升序最多 4 条并记溢出', () => {
    const info = decodeInworldInfo(
      {
        tasks: {
          a: { id: 'a', goal: 'a', status: 'active', startedAt: 50 },
          b: { id: 'b', goal: 'b', status: 'active', startedAt: 10 },
          c: { id: 'c', goal: 'c', status: 'review', startedAt: 30 },
          d: { id: 'd', goal: 'd', status: 'blocked', startedAt: 20 },
          e: { id: 'e', goal: 'e', status: 'done', startedAt: 1 },
          f: { id: 'f', goal: '   ', status: 'active', startedAt: 5 }
        },
        todos: [1, 2, 3, 4, 5, 6].map((n) => ({ id: `t${n}`, text: `todo ${n}`, done: n > 3, createdAt: n }))
      },
      undefined,
      'room-a'
    )
    expect(info.tasks.map((task) => [task.id, task.status])).toEqual([
      ['b', 'active'],
      ['d', 'blocked'],
      ['c', 'review']
    ])
    expect(info.taskOverflow).toBe(1)
    expect(info.todos.map((todo) => [todo.id, todo.done])).toEqual([
      ['t1', false],
      ['t2', false],
      ['t3', false],
      ['t4', true]
    ])
    expect(info.todoOverflow).toBe(2)
    expect(info.goal).toBeNull()
    expect(info.tools.size).toBe(0)
  })

  it('目标条阶段进度：passed/done 计已完成、active 为当前、其余待开始；current 优先匹配阶段 id、其次标题、都没有再取首个 active', () => {
    const decode = (goal: unknown) => decodeInworldInfo({ goal }, undefined, 'room-a').goal
    const byId = decode({ title: 'Ship', current: 's2', stages: [{ id: 's1', title: 'A', status: 'passed' }, { id: 's2', title: 'B', status: 'active' }, { id: 's3', title: 'C', status: 'todo' }] })
    expect([byId?.done, byId?.total, byId?.currentIndex, byId?.currentTitle, byId?.currentState]).toEqual([1, 3, 1, 'B', 'active'])
    const byTitle = decode({ title: 'Ship', current: 'C', stages: [{ id: 's1', title: 'A', status: 'done' }, { id: 's2', title: 'C', status: 'pending' }] })
    expect([byTitle?.done, byTitle?.currentIndex, byTitle?.currentTitle, byTitle?.currentState]).toEqual([1, 1, 'C', 'pending'])
    const firstActive = decode({ title: 'Ship', stages: [{ id: 's1', title: 'A', status: 'pending' }, { id: 's2', title: 'B', status: 'active' }] })
    expect([firstActive?.currentIndex, firstActive?.currentTitle]).toEqual([1, 'B'])
    const none = decode({ title: 'Ship', stages: [] })
    expect([none?.done, none?.total, none?.currentIndex, none?.currentTitle, none?.currentState]).toEqual([0, 0, null, null, null])
  })

  it('工具：work.rooms[roomId] 条目优先、同 bot 取首个非空，缺失回退 work.bots[botId].tool；没有工具的成员不出现', () => {
    const tools = decodeInworldInfo(
      {},
      { rooms: { 'room-a': [{ botId: 'bot-1', tool: '' }, { botId: 'bot-1', tool: 'cargo' }, { botId: 'bot-1', tool: 'later' }, { tool: 'no-bot' }] }, bots: { 'bot-1': { tool: 'bash' }, 'bot-2': { tool: 'git' }, 'bot-3': {} } },
      'room-a'
    ).tools
    expect(Object.fromEntries(tools)).toEqual({ 'bot-1': 'cargo', 'bot-2': 'git' })
    // 换一个房间：别的工作房间条目与 work.bots 的回退互不串台
    const other = decodeInworldInfo({}, { rooms: { 'room-z': [{ botId: 'bot-9', tool: 'npm' }] }, bots: { 'bot-1': { tool: 'bash' } } }, 'room-a').tools
    expect(Object.fromEntries(other)).toEqual({ 'bot-1': 'bash' })
  })
})

describe('inworld-info > 面板产出与几何', () => {
  it('标准双人房：四类面板各在与家具同列的顶两行（16×32）、显示器面板在显示器正下方一格行内（16×12），颜色只用既有调色板槽位', () => {
    const panels = computeInworldPanels(base())
    expect(panels.map((panel) => panel.id)).toEqual(['whiteboard', 'sticky-wall', 'goal-bar', 'monitor:bot-1', 'monitor:bot-2'])
    expect(box(byKind(panels, 'whiteboard').rect)).toEqual([32, 16, 16, 32])
    expect(box(byKind(panels, 'goal-bar').rect)).toEqual([64, 16, 16, 32])
    expect(box(byKind(panels, 'sticky-wall').rect)).toEqual([96, 16, 16, 32])
    expect(box(byKind(panels, 'monitor').rect)).toEqual([64, 64, 16, 12])
    expect(box(panels[4]?.rect as InworldRect)).toEqual([96, 64, 16, 12])
    // 高度封顶：不进入第三行（y 48 起）的工位桌与显示器
    for (const panel of panels.slice(0, 3)) {
      expect(panel.rect.height).toBe(32)
      expect(panel.rect.y + panel.rect.height).toBeLessThanOrEqual(48)
    }
    // 本房间四类面板用到全部 8 个槽位名，都是图集调色板里已有的名字（assets/pixel/generated/frames.json 的 palette）
    const used = new Set(toInworldDrawLayer(panels).marks.map((mark) => INWORLD_PALETTE_SLOTS[mark.slot]))
    expect([...used].sort()).toEqual(['floor.light', 'outline.ink', 'status.done', 'status.error', 'status.waiting', 'status.working', 'wall.dark', 'wall.light'])
    expect(Object.values(INWORLD_PALETTE_SLOTS).sort()).toEqual(['floor.light', 'outline.ink', 'status.done', 'status.error', 'status.waiting', 'status.working', 'wall.dark', 'wall.light'])
    expect(INWORLD_PALETTE_SLOTS.done).toBe('status.done')
    // 状态形状各异：active 实心方块 1 块、blocked 叉形 8 块、review 空心方框 4 块；进度条 2 段（1 已完成 1 未完成）
    const whiteboardMarks = byKind(panels, 'whiteboard').marks
    expect(whiteboardMarks.filter((mark) => mark.slot === 'taskActive')).toHaveLength(1)
    expect(whiteboardMarks.filter((mark) => mark.slot === 'taskBlocked')).toHaveLength(8)
    expect(whiteboardMarks.filter((mark) => mark.slot === 'taskReview')).toHaveLength(4)
    const goalMarks = byKind(panels, 'goal-bar').marks
    expect(goalMarks.filter((mark) => mark.slot === 'done')).toHaveLength(1)
    expect(goalMarks.filter((mark) => mark.slot === 'pending')).toHaveLength(1)
    // 已完成分段高 3、未完成分段是高 1 的细线：形状本身区分，不只靠颜色
    expect(goalMarks.find((mark) => mark.slot === 'done')?.rect.height).toBe(3)
    expect(goalMarks.find((mark) => mark.slot === 'pending')?.rect.height).toBe(1)
    // 待办勾选：已完成实心方块、未完成空心方框
    const stickyMarks = byKind(panels, 'sticky-wall').marks
    expect(stickyMarks.filter((mark) => mark.slot === 'done')).toHaveLength(1)
  })

  it('面板不碰工位桌、显示器与其它家具；不与坐着成员的身体框和状态图标相交时文字可见', () => {
    const panels = computeInworldPanels(base())
    // 全部落定的家具格（placeRoomFurniture）：白板 (2,1)、目标条 (4,1)、便签墙 (6,1)、工位桌 (3,3) (5,3)、显示器 (4,3) (6,3)、沙发 (2,6)、绿植 (6,6)
    const furnitureCells: [number, number][] = [
      [2, 1],
      [4, 1],
      [6, 1],
      [3, 3],
      [5, 3],
      [4, 3],
      [6, 3],
      [2, 6],
      [6, 6]
    ]
    const furniture = furnitureCells.map(([x, y]) => ({ x: x * 16, y: y * 16, width: 16, height: 16 }))
    // 顶两行的三块面板各只盖住自己那一格家具瓦片，不碰工位桌、显示器、沙发与绿植
    const overlapsOf = (panel: InworldPanel): [number, number][] => furnitureCells.filter(([x, y]) => sameBox({ x: x * 16, y: y * 16, width: 16, height: 16 }, panel.rect))
    expect(overlapsOf(byKind(panels, 'whiteboard'))).toEqual([[2, 1]])
    expect(overlapsOf(byKind(panels, 'goal-bar'))).toEqual([[4, 1]])
    expect(overlapsOf(byKind(panels, 'sticky-wall'))).toEqual([[6, 1]])
    // 显示器面板在显示器正下方一格行内：不压任何家具
    for (const panel of panels.filter((p) => p.kind === 'monitor')) expect(overlapsOf(panel)).toEqual([])
    expect(furniture.length).toBe(9)
    // 坐着的成员：身体框在座位列 x 48..64 与 80..96，状态图标同列；三块面板各在 x 32..48 / 64..80 / 96..112，相邻不相交
    expect(panels.every((panel) => panel.textVisible)).toBe(true)
  })

  it('家具省略不产出面板：门在内部左列正下方的房间里目标条占了白板的格，只有目标条与便签墙；显示器未落定或无工具不出显示器面板', () => {
    const lowDoor = base({ roomId: 'room-low-door', roomRaw: { ...FULL_ROOM, id: 'room-low-door' }, view: { cssW: 800, cssH: 2000, dpr: 1 } })
    const panels = computeInworldPanels(lowDoor)
    expect(panels.map((panel) => panel.kind)).toEqual(['sticky-wall', 'goal-bar'])
    expect(box(byKind(panels, 'goal-bar').rect)).toEqual([32, 176, 16, 32])
    expect(box(byKind(panels, 'sticky-wall').rect)).toEqual([64, 176, 16, 32])
    // 没有工具的成员不出显示器面板；空集合不画空态面板
    const noTools = computeInworldPanels(base({ work: undefined }))
    expect(noTools.map((panel) => panel.kind)).toEqual(['whiteboard', 'sticky-wall', 'goal-bar'])
    // 房间条目里只有群目标、也没有工具数据：只出目标条（显示器面板的数据源是 work，与房间条目无关）
    const onlyGoal = computeInworldPanels(base({ roomRaw: { goal: FULL_ROOM.goal }, work: undefined }))
    expect(onlyGoal.map((panel) => panel.kind)).toEqual(['goal-bar'])
  })

  it('避让：访客坐在面板列时该面板只留图形不显示文字；只有状态图标伸进面板的小人同样让位；其它面板照常', () => {
    // 访客在白板列顶行 (2,1)：身体框 x 32..48 与白板相交
    const withVisitor = computeInworldPanels(base({ scene: scene([bot('bot-1', 3, 2), bot('bot-2', 5, 2), bot('bot-v', 2, 1)]) }))
    expect(byKind(withVisitor, 'whiteboard').textVisible).toBe(false)
    expect(byKind(withVisitor, 'goal-bar').textVisible).toBe(true)
    expect(byKind(withVisitor, 'sticky-wall').textVisible).toBe(true)
    // 位图图形仍在（被避让的面板照样有色块），签名随 textVisible 变化
    expect(byKind(withVisitor, 'whiteboard').marks.length).toBeGreaterThan(0)
    expect(inworldPanelsSignature(withVisitor)).not.toBe(inworldPanelsSignature(computeInworldPanels(base())))
    // 小人站在白板下方一格行 (2,5)：身体框在 y 53 起不相交，头顶状态图标 y 32..48 伸进白板
    const iconOnly = computeInworldPanels(base({ scene: scene([bot('bot-1', 3, 2), bot('bot-2', 5, 2), bot('bot-w', 2, 5)]) }))
    expect(byKind(iconOnly, 'whiteboard').textVisible).toBe(false)
    // Agent 小人同样参与避让
    const withAgent = computeInworldPanels(base({ scene: scene([bot('bot-1', 3, 2), bot('bot-2', 5, 2)], [agent('agent-1', 6, 1)]) }))
    expect(byKind(withAgent, 'sticky-wall').textVisible).toBe(false)
    expect(byKind(withAgent, 'whiteboard').textVisible).toBe(true)
  })
})

describe('inworld-info > 坐标换算、缩放摘要与降级', () => {
  it('CSS 锚点按镜头换算并钳在舞台内；完全在视口外的面板不产出', () => {
    const panels = computeInworldPanels(base({ camera: { x: 16, y: 16, scale: 4 } }))
    expect(byKind(panels, 'whiteboard').anchor).toEqual({ left: 64, top: 0, width: 64, height: 128 })
    // camera 越过面板左上：裁剪到舞台左上角
    const clipped = computeInworldPanels(base({ camera: { x: 40, y: 20, scale: 4 }, view: { cssW: 800, cssH: 500, dpr: 1 } }))
    expect(byKind(clipped, 'whiteboard').anchor).toEqual({ left: 0, top: 0, width: 32, height: 112 })
    // DPR 2：CSS 像素是物理像素的一半
    const hidpi = computeInworldPanels(base({ camera: { x: 0, y: 0, scale: 4 }, view: { cssW: 800, cssH: 500, dpr: 2 } }))
    expect(byKind(hidpi, 'whiteboard').anchor).toEqual({ left: 64, top: 32, width: 32, height: 64 })
    // 镜头推到别的街区：面板落在视口外
    expect(computeInworldPanels(base({ camera: { x: 4000, y: 0, scale: 4 } }))).toEqual([])
  })

  it(`compact：镜头 CSS 倍数小于 ${INWORLD_COMPACT_BELOW_CSS_SCALE} 时每面板只留摘要单行（文字行数为 1），等于阈值不进入摘要`, () => {
    const normal = computeInworldPanels(base({ camera: { x: 0, y: 0, scale: 3 } }))
    expect(normal.every((panel) => !panel.compact)).toBe(true)
    expect(byKind(normal, 'whiteboard').rows).toHaveLength(3)
    const compact = computeInworldPanels(base({ camera: { x: 0, y: 0, scale: 2 } }))
    expect(compact.every((panel) => panel.compact)).toBe(true)
    expect(compact.every((panel) => panel.rows.length === 1)).toBe(true)
    expect(byKind(compact, 'whiteboard').marks.some((mark) => mark.slot === 'taskActive')).toBe(false)
    // DPR 2 下 scale 5 的 CSS 倍数是 2.5
    const hidpi = computeInworldPanels(base({ camera: { x: 0, y: 0, scale: 5 }, view: { cssW: 800, cssH: 500, dpr: 2 } }))
    expect(hidpi.every((panel) => panel.compact)).toBe(true)
    // 摘要只改行与标记，数据仍在面板上
    expect(byKind(compact, 'whiteboard').tasks).toHaveLength(3)
    expect(inworldPanelsSignature(compact)).not.toBe(inworldPanelsSignature(normal))
  })

  it('小镇全景、Bot 私聊（目标不是布局里的房间）、没有布局时返回空集', () => {
    expect(computeInworldPanels(base({ level: 'overview', roomId: null }))).toEqual([])
    expect(computeInworldPanels(base({ roomId: 'bot-private' }))).toEqual([])
    expect(computeInworldPanels(base({ layout: undefined }))).toEqual([])
    // 房间在布局里但没有 interior 字段（楼层替身）：按没有面板处理，不抛错
    const bare = { floorId: 'sec-a', width: 16, height: 20, rooms: [{ roomId: 'room-a', x: 1, y: 0, width: 7, height: 8, door: { x: 4, y: 7 }, seats: [] }] } as unknown as FloorLayout
    expect(computeInworldPanels(base({ layout: bare }))).toEqual([])
  })

  it('字段缺失、空集合或畸形不产出对应面板且不抛错，不影响其它面板', () => {
    for (const roomRaw of [undefined, null, 'text', 42, [], {}]) {
      expect(computeInworldPanels(base({ roomRaw, work: undefined }))).toEqual([])
    }
    expect(decodeInworldInfo(undefined, undefined, 'room-a')).toMatchObject({ tasks: [], todos: [], goal: null })
    const malformed = computeInworldPanels(
      base({
        roomRaw: { tasks: 'bad', todos: [null, { id: 'ok', text: 'only todo' }, 7], goal: { stages: 'bad' } },
        work: { rooms: 'bad', bots: [1, 2] }
      })
    )
    expect(malformed.map((panel) => panel.kind)).toEqual(['sticky-wall'])
  })

  it('不修改输入：解码与面板计算后，房间数据、work、场景与布局保持原样', () => {
    const inputs = { roomRaw: FULL_ROOM, work: WORK, scene: scene([bot('bot-1', 3, 2), bot('bot-2', 5, 2)]), layout }
    const before = JSON.stringify(inputs)
    const sceneBefore = JSON.stringify(inputs.scene.bots.map((b) => [...b.doneSeen]))
    decodeInworldInfo(inputs.roomRaw, inputs.work, 'room-a')
    computeInworldPanels(base({ ...inputs }))
    expect(JSON.stringify(inputs)).toBe(before)
    expect(JSON.stringify(inputs.scene.bots.map((b) => [...b.doneSeen]))).toBe(sceneBefore)
    expect(inputs.layout).toBe(layout)
  })
})
