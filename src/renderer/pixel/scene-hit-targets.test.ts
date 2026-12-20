// 场景可点热区几何的纯逻辑测试（electron-office-scene-hit-targets t2）：
// 坐标换算（平移、缩放、DPR）、房间内小人身体框与四类对象热区及空间顺序、标准双人房五者零水平重叠、视口裁剪与过渡帧重算、拖拽阈值。
import { describe, expect, it } from 'vitest'
import type { FloorLayout, RoomBox } from '../../main/scene/layout'
import type { Scene, SceneAgentSprite, SceneBot } from '../../main/scene/scene'
import { fitFrame, roomFraming, townFraming, transitionFrame } from './camera'
import { SPRITE_BODY } from './draw-floor'
import { computeFarmHitTargets, computeHitTargets, FARM_HARVEST_HIT_PX, farmCropAnchors, hitTargetKey, hitTargetsSignature, isDragPast, type HitInput, type HitTarget } from './scene-hit-targets'
import { buildFarmLayout, orderedFarmPlots } from './farm-map'
import type { FarmCrop, FarmCrops } from './farm-crops'
import { projectBoardInteractables } from './town-development'
import { mailboxInteractables } from './town-daily-news'

// 标准双人房（simple-packing 的 session-room-a）：包围盒 (1,0) 7×8、内部 (2,1) 5×6、门 (4,7)、工位 (3,2) 与 (5,2)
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
const ROOM_B: RoomBox = { roomId: 'room-b', x: 9, y: 0, width: 7, height: 8, interior: { x: 10, y: 1, width: 5, height: 6 }, door: { x: 12, y: 7 }, seats: [{ botId: 'bot-3', x: 11, y: 2 }] }
const layout = { floorId: 'sec-a', width: 16, height: 9, rooms: [ROOM_A, ROOM_B] } as unknown as FloorLayout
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
// 场景桩带 model.roomById：楼层视图的房间热区按房间自己的楼层 id 进入（共享小镇布局下画面里有全部街区的建筑）。
const ROOM_FLOORS: Record<string, string> = { 'room-a': 'sec-a', 'room-b': 'sec-a' }
const scene = (bots: readonly SceneBot[], agents: readonly SceneAgentSprite[] = [], roomFloors: Record<string, string> = ROOM_FLOORS): Scene =>
  ({
    bots,
    agents,
    model: { roomById: new Map(Object.entries(roomFloors).map(([roomId, floorId]) => [roomId, { floorId }])) }
  } as unknown as Scene)
const view = (cssW = 800, cssH = 500, dpr = 1): HitInput['view'] => ({ cssW, cssH, dpr })
const base = (over: Partial<HitInput> = {}): HitInput => ({ level: 'overview', roomId: null, layout, scene: scene([]), camera: { x: 0, y: 0, scale: 3 }, view: view(), frame: FRAME, ...over })
const inRoom = (bots: readonly SceneBot[], agents: readonly SceneAgentSprite[] = [], over: Partial<HitInput> = {}): HitTarget[] =>
  computeHitTargets(base({ level: 'room', roomId: 'room-a', camera: { x: 0, y: 0, scale: 1 }, scene: scene(bots, agents), ...over }))
const byKey = (targets: readonly HitTarget[], kind: string, id?: string): HitTarget => {
  const found = targets.find((t) => t.kind === kind && (id === undefined || t.id === id))
  if (found === undefined) throw new Error(`missing ${kind}:${id ?? ''}`)
  return found
}

describe('scene-hit-targets > 小镇全景的建筑热区', () => {
  it('每栋建筑一个热区：坐标按镜头帧换算，平移随 camera 反向移动、缩放按整数倍放大、DPR 2 时除以 2', () => {
    const [a, b] = computeHitTargets(base())
    expect(a).toMatchObject({ kind: 'room', id: 'room-a', action: { type: 'enter-room', roomId: 'room-a', floorId: 'sec-a' } })
    // 房间 a：(1,0) 7×8 格 = (16,0) 112×128 源像素；3 倍、DPR 1
    expect(a.rect).toEqual({ x: 48, y: 0, width: 336, height: 384 })
    expect(b.rect).toEqual({ x: 432, y: 0, width: 336, height: 384 })
    // 平移：camera 移到 (16, 8) 源像素，内容左移 48、上移 24 CSS px
    const [panned] = computeHitTargets(base({ camera: { x: 16, y: 8, scale: 3 } }))
    expect(panned.rect).toEqual({ x: 0, y: 0, width: 336, height: 360 })
    // 缩放：6 倍下高 768 超出视口 500，裁剪到视口
    const [zoomed] = computeHitTargets(base({ camera: { x: 0, y: 0, scale: 6 } }))
    expect(zoomed.rect).toEqual({ x: 96, y: 0, width: 672, height: 500 })
    // DPR 2：CSS 像素是物理像素的一半
    const [hidpi] = computeHitTargets(base({ camera: { x: 0, y: 0, scale: 4 }, view: view(800, 500, 2) }))
    expect(hidpi.rect).toEqual({ x: 32, y: 0, width: 224, height: 256 })
  })

  it('共享小镇布局：画面里有全部街区的建筑，点别的街区的建筑时带着那栋建筑自己的楼层 id 进入（pixel-town-scene-spec）', () => {
    // 房间 b 属于 sec-b；当前楼层视图是 sec-a（layout.floorId），热区位置照常按小镇坐标换算。
    const [, b] = computeHitTargets(base({ scene: scene([], [], { 'room-a': 'sec-a', 'room-b': 'sec-b' }) }))
    expect(b.action).toEqual({ type: 'enter-room', roomId: 'room-b', floorId: 'sec-b' })
    expect(b.rect).toEqual({ x: 432, y: 0, width: 336, height: 384 })
    // 模型里查不到的房间（楼层替身）退回当前楼层 id，不抛错。
    const [orphan] = computeHitTargets(base({ scene: scene([], [], {}) }))
    expect(orphan.action).toEqual({ type: 'enter-room', roomId: 'room-a', floorId: 'sec-a' })
  })

  it('视口裁剪与过渡帧重算：完全在视口外的目标不生成，跨边界的裁剪到视口；镜头过渡中每一帧按当帧取景重算位置', () => {
    // camera.x = 150：房间 a（源像素 x 16–128）完全在视口左侧之外，不生成；房间 b（144–256）跨左边界，裁成 106 源像素宽
    const clipped = computeHitTargets(base({ camera: { x: 150, y: 0, scale: 3 } }))
    expect(clipped.map((t) => t.id)).toEqual(['room-b'])
    expect(clipped[0]?.rect).toEqual({ x: 0, y: 0, width: 318, height: 384 })
    // 小镇全景就是建筑热区（两级导航下没有「无热区的缩略总览」）；小镇布局未知时没有热区
    expect(computeHitTargets(base({ level: 'overview' })).map((t) => hitTargetKey(t))).toEqual(['room:room-a', 'room:room-b'])
    expect(computeHitTargets(base({ layout: undefined }))).toEqual([])
    // 过渡：小镇全景（整镇）→ 建筑内部 a，首末帧分别等于两个目标各自的取景，中间帧的位置与首末都不同（每帧重算）
    const [w, h] = [2400, 1500]
    const start = fitFrame(townFraming(layout), w, h)
    const end = fitFrame(roomFraming(ROOM_A), w, h)
    const mid = transitionFrame(townFraming(layout), roomFraming(ROOM_A), 0.5, w, h)
    const roomA = (camera: HitInput['camera']): HitTarget => byKey(computeHitTargets(base({ camera, view: view(800, 500) })), 'room', 'room-a')
    const xs = [start, mid, end].map((camera) => roomA(camera).rect.x)
    expect(xs[0]).not.toBe(xs[1])
    expect(xs[1]).not.toBe(xs[2])
    expect(new Set(xs).size).toBe(3)
  })
})

describe('scene-hit-targets > 小镇全景的公告栏热区（pixel-town-bulletin-board）', () => {
  // 广场开放区 (3,6) 5×2：公告栏落在顶行居中两格 (4,6) 与 (5,6)，世界矩形 x 64..96、y 96..112（两格宽一格高）
  const withPlaza = { ...layout, openArea: { x: 3, y: 6, width: 5, height: 2 } } as unknown as FloorLayout
  const keysOf = (targets: readonly HitTarget[]): string[] => targets.map(hitTargetKey)

  it('全景在每栋建筑之外另有一个两格宽的公告栏热区：矩形取自布局，动作 open-bulletin，按空间顺序排入 Tab 顺序', () => {
    const targets = computeHitTargets(base({ layout: withPlaza }))
    const board = targets.find((target) => target.kind === 'bulletin-board')
    expect(board).toEqual({
      kind: 'bulletin-board',
      id: 'bulletin-board',
      rect: { x: 4 * 16 * 3, y: 6 * 16 * 3, width: 32 * 3, height: 16 * 3 },
      action: { type: 'open-bulletin' }
    })
    // 空间顺序按顶边 y 升序、再 x 升序：两栋建筑在上一行，广场顶行的社区告示牌（x=3）、公告栏（x=4）与日历牌（x=7）排在建筑之后
    // 【适配理由：pixel-town-calendar 起广场顶行最右一格多一个日历牌热区，同一空间顺序】
    // 【适配理由：pixel-town-development 起广场顶行最左一格多一个社区告示牌热区（x 最小，排在公告栏之前），同一空间顺序】
    // 【适配理由：pixel-town-daily-news 起广场顶行倒数第二格多一个信箱热区（x=6，排在公告栏与日历牌之间），同一空间顺序；原断言意图（全景热区按 y / x / key 排序）不变】
    expect(keysOf(targets)).toEqual(['room:room-a', 'room:room-b', 'project-board:project-board', 'bulletin-board:bulletin-board', 'mailbox:mailbox', 'calendar-board:calendar-board'])
    expect(hitTargetsSignature(targets)).toBe('room:room-a|room:room-b|project-board:project-board|bulletin-board:bulletin-board|mailbox:mailbox|calendar-board:calendar-board')
    // 日历牌（pixel-town-calendar）：广场顶行最右一格 (7,6) 的单格热区，动作 open-calendar
    expect(targets.find((target) => target.kind === 'calendar-board')).toEqual({
      kind: 'calendar-board',
      id: 'calendar-board',
      rect: { x: 7 * 16 * 3, y: 6 * 16 * 3, width: 16 * 3, height: 16 * 3 },
      action: { type: 'open-calendar' }
    })
  })

  it('社区告示牌热区（pixel-town-development）：广场顶行最左一格，动作 open-projects，与化身交互物同格同动作；随镜头裁剪与放大；缺 openArea、被公告栏 / 日历牌占住、真实房间不生成；Bot 私聊仍画全景时照常生成', () => {
    const ofKind = (targets: readonly HitTarget[], kind: string): HitTarget[] => targets.filter((target) => target.kind === kind)
    // 广场 (3,6) 5×2：社区告示牌在最左一格 (3,6)，世界 x 48..64
    expect(ofKind(computeHitTargets(base({ layout: withPlaza })), 'project-board')).toEqual([
      { kind: 'project-board', id: 'project-board', rect: { x: 3 * 16 * 3, y: 6 * 16 * 3, width: 16 * 3, height: 16 * 3 }, action: { type: 'open-projects' } }
    ])
    // 与化身相邻交互物同格同动作（同一真相源）
    expect(projectBoardInteractables(withPlaza)).toEqual([{ id: 'project-board', cell: { x: 3, y: 6 }, prompt: 'avatarProjects', action: { type: 'open-projects' } }])
    // 镜头右移 20：左缘 (48 − 20) × 3 = 84，右缘 132 超出 100 宽视口 → 裁到宽 16；再右移到 70 → 完全在视口外不生成；6 倍放大
    expect(ofKind(computeHitTargets(base({ layout: withPlaza, camera: { x: 20, y: 0, scale: 3 }, view: view(100, 500) })), 'project-board')[0]?.rect).toEqual({ x: 84, y: 288, width: 100 - 84, height: 48 })
    expect(ofKind(computeHitTargets(base({ layout: withPlaza, camera: { x: 70, y: 0, scale: 3 }, view: view(100, 500) })), 'project-board')).toEqual([])
    expect(ofKind(computeHitTargets(base({ layout: withPlaza, camera: { x: 0, y: 0, scale: 6 }, view: view(1600, 1000) })), 'project-board')[0]?.rect).toEqual({ x: 288, y: 576, width: 96, height: 96 })
    // 真实房间 / 缺 openArea / 被公告栏（宽 2）或日历牌（宽 3）占住时不生成；Bot 私聊仍画全景时照常生成
    expect(ofKind(computeHitTargets(base({ level: 'room', roomId: 'room-a', camera: { x: 0, y: 0, scale: 1 }, layout: withPlaza })), 'project-board')).toEqual([])
    expect(ofKind(computeHitTargets(base()), 'project-board')).toEqual([])
    for (const width of [2, 3]) {
      const taken = { ...withPlaza, openArea: { x: 3, y: 6, width, height: 2 } } as unknown as FloorLayout
      expect(ofKind(computeHitTargets(base({ layout: taken })), 'project-board'), `width ${width}`).toEqual([])
    }
    expect(ofKind(computeHitTargets(base({ level: 'room', roomId: null, layout: withPlaza })), 'project-board')[0]?.action).toEqual({ type: 'open-projects' })
  })

  it('随镜头换算与裁剪：跨出视口边界的裁到视口，完全在视口外的不生成；缩放按整数倍放大', () => {
    const clipped = computeHitTargets(base({ layout: withPlaza, camera: { x: 20, y: 0, scale: 3 }, view: view(100, 500) }))
    const board = clipped.find((target) => target.kind === 'bulletin-board')
    // left = (64 − 20) × 3 = 132，超出 100 宽的视口：整条不生成；把镜头再往右移让左缘进视口后才出现并被裁剪
    expect(board).toBeUndefined()
    const half = computeHitTargets(base({ layout: withPlaza, camera: { x: 50, y: 0, scale: 3 }, view: view(100, 500) }))
    expect(half.find((target) => target.kind === 'bulletin-board')?.rect).toEqual({ x: (64 - 50) * 3, y: 288, width: 100 - 42, height: 48 })
    const zoomed = computeHitTargets(base({ layout: withPlaza, camera: { x: 0, y: 0, scale: 6 }, view: view(1600, 1000) }))
    expect(zoomed.find((target) => target.kind === 'bulletin-board')?.rect).toEqual({ x: 384, y: 576, width: 192, height: 96 })
  })

  it('建筑内部不生成；布局缺 openArea 或宽小于 2 不生成；Bot 私聊仍画小镇全景时照常生成', () => {
    expect(computeHitTargets(base({ level: 'room', roomId: 'room-a', camera: { x: 0, y: 0, scale: 1 }, layout: withPlaza })).some((target) => target.kind === 'bulletin-board')).toBe(false)
    expect(computeHitTargets(base()).some((target) => target.kind === 'bulletin-board')).toBe(false)
    const narrow = { ...withPlaza, openArea: { x: 3, y: 6, width: 1, height: 2 } } as unknown as FloorLayout
    expect(computeHitTargets(base({ layout: narrow })).some((target) => target.kind === 'bulletin-board')).toBe(false)
    const privateChat = computeHitTargets(base({ level: 'room', roomId: null, layout: withPlaza }))
    expect(privateChat.find((target) => target.kind === 'bulletin-board')?.action).toEqual({ type: 'open-bulletin' })
  })

  it('日历牌热区（pixel-town-calendar）：广场顶行最右一格；缺 openArea、宽小于 3、真实房间不生成；Bot 私聊仍画全景时照常生成并随镜头裁剪', () => {
    const ofKind = (targets: readonly HitTarget[], kind: string): HitTarget[] => targets.filter((target) => target.kind === kind)
    // 广场 (3,6) 5×2：日历牌在 (7,6)，世界 x 112；镜头右移 100 后热区左缘 = (112 − 100) × 3 = 36，仍在 100 宽视口内
    const clipped = computeHitTargets(base({ layout: withPlaza, camera: { x: 100, y: 0, scale: 3 }, view: view(100, 500) }))
    expect(ofKind(clipped, 'calendar-board')).toEqual([{ kind: 'calendar-board', id: 'calendar-board', rect: { x: 36, y: 288, width: 48, height: 48 }, action: { type: 'open-calendar' } }])
    const outside = computeHitTargets(base({ layout: withPlaza, camera: { x: 130, y: 0, scale: 3 }, view: view(100, 500) })) // 右缘 = (128 − 130) × 3 < 0
    expect(ofKind(outside, 'calendar-board')).toEqual([])
    expect(ofKind(computeHitTargets(base({ layout: withPlaza, camera: { x: 0, y: 0, scale: 6 }, view: view(1600, 1000) })), 'calendar-board')[0]?.rect).toEqual({ x: 672, y: 576, width: 96, height: 96 })
    expect(ofKind(computeHitTargets(base({ level: 'room', roomId: 'room-a', camera: { x: 0, y: 0, scale: 1 }, layout: withPlaza })), 'calendar-board')).toEqual([])
    expect(ofKind(computeHitTargets(base()), 'calendar-board')).toEqual([])
    const twoWide = { ...layout, openArea: { x: 3, y: 6, width: 2, height: 2 } } as unknown as FloorLayout
    expect(ofKind(computeHitTargets(base({ layout: twoWide })), 'calendar-board')).toEqual([]) // 宽 2：公告栏占满顶行两格
    expect(ofKind(computeHitTargets(base({ layout: twoWide })), 'bulletin-board')).toHaveLength(1)
    const threeWide = { ...layout, openArea: { x: 3, y: 6, width: 3, height: 2 } } as unknown as FloorLayout
    expect(ofKind(computeHitTargets(base({ layout: threeWide })), 'calendar-board')[0]?.rect).toEqual({ x: 5 * 16 * 3, y: 288, width: 48, height: 48 })
    const privateChat = computeHitTargets(base({ level: 'room', roomId: null, layout: withPlaza }))
    expect(ofKind(privateChat, 'calendar-board')[0]?.action).toEqual({ type: 'open-calendar' })
  })

  it('信箱热区（pixel-town-daily-news）：广场顶行倒数第二格（宽 5 时 x=6），单格、动作 open-mailbox，与化身交互物同格同动作；随镜头裁剪与放大；建筑内部、缺 openArea、宽 1–4 不生成；Bot 私聊仍画全景时照常生成', () => {
    const ofKind = (targets: readonly HitTarget[], kind: string): HitTarget[] => targets.filter((target) => target.kind === kind)
    // 广场 (3,6) 5×2：信箱在 (6,6)，世界 x 96..112
    const targets = computeHitTargets(base({ layout: withPlaza }))
    expect(ofKind(targets, 'mailbox')).toEqual([{ kind: 'mailbox', id: 'mailbox', rect: { x: 6 * 16 * 3, y: 6 * 16 * 3, width: 16 * 3, height: 16 * 3 }, action: { type: 'open-mailbox' } }])
    // 与化身相邻交互物同格同动作（同一真相源）；热区矩形由该格换算
    const interactable = mailboxInteractables(withPlaza)
    expect(interactable).toEqual([{ id: 'mailbox', cell: { x: 6, y: 6 }, prompt: 'avatarMailbox', action: { type: 'open-mailbox' } }])
    const cell = interactable[0]!.cell
    expect(ofKind(targets, 'mailbox')[0]?.rect).toEqual({ x: cell.x * 16 * 3, y: cell.y * 16 * 3, width: 16 * 3, height: 16 * 3 })
    // 信箱与其它广场热区互不重叠：x = 3、4（两格宽）、6、7 各占一格
    const plazaRow = targets.filter((target) => target.rect.y === 6 * 16 * 3).sort((a, b) => a.rect.x - b.rect.x)
    expect(plazaRow.map((target) => [hitTargetKey(target), target.rect.x / (16 * 3), target.rect.width / (16 * 3)])).toEqual([
      ['project-board:project-board', 3, 1],
      ['bulletin-board:bulletin-board', 4, 2],
      ['mailbox:mailbox', 6, 1],
      ['calendar-board:calendar-board', 7, 1]
    ])
    // 镜头右移 70：左缘 (96 − 70) × 3 = 78，右缘 126 超出 100 宽视口 → 裁到宽 22；再右移到 112 → 完全在视口外不生成；6 倍放大
    expect(ofKind(computeHitTargets(base({ layout: withPlaza, camera: { x: 70, y: 0, scale: 3 }, view: view(100, 500) })), 'mailbox')[0]?.rect).toEqual({ x: 78, y: 288, width: 22, height: 48 })
    expect(ofKind(computeHitTargets(base({ layout: withPlaza, camera: { x: 112, y: 0, scale: 3 }, view: view(100, 500) })), 'mailbox')).toEqual([])
    expect(ofKind(computeHitTargets(base({ layout: withPlaza, camera: { x: 0, y: 0, scale: 6 }, view: view(1600, 1000) })), 'mailbox')[0]?.rect).toEqual({ x: 576, y: 576, width: 96, height: 96 })
    // 真实房间 / 缺 openArea / 宽 1（候选格在开放区外）、2（撞社区告示牌）、3 与 4（撞公告栏）时不生成；Bot 私聊仍画全景时照常生成
    expect(ofKind(computeHitTargets(base({ level: 'room', roomId: 'room-a', camera: { x: 0, y: 0, scale: 1 }, layout: withPlaza })), 'mailbox')).toEqual([])
    expect(ofKind(computeHitTargets(base()), 'mailbox')).toEqual([])
    for (const width of [1, 2, 3, 4]) {
      const narrow = { ...withPlaza, openArea: { x: 3, y: 6, width, height: 2 } } as unknown as FloorLayout
      expect(ofKind(computeHitTargets(base({ layout: narrow })), 'mailbox'), `width ${width}`).toEqual([])
    }
    // 宽 6：信箱在 x+4 = 7，与社区告示牌 (3)、公告栏 (5–6)、日历牌 (8) 互不重叠
    const sixWide = { ...layout, openArea: { x: 3, y: 6, width: 6, height: 2 } } as unknown as FloorLayout
    expect(ofKind(computeHitTargets(base({ layout: sixWide })), 'mailbox')[0]?.rect).toEqual({ x: 7 * 16 * 3, y: 6 * 16 * 3, width: 16 * 3, height: 16 * 3 })
    expect(ofKind(computeHitTargets(base({ level: 'room', roomId: null, layout: withPlaza })), 'mailbox')[0]?.action).toEqual({ type: 'open-mailbox' })
  })
})

describe('scene-hit-targets > 房间内部的小人与对象热区', () => {
  it('房间包围盒内的每个 Bot 与 Agent 小人一个身体框热区，白板、便签墙、目标条、成员名牌各一个，按空间顺序（y、x、id）输出', () => {
    const targets = inRoom(
      [bot('bot-1', 3, 2), bot('bot-2', 5, 2), bot('bot-3', 11, 2), bot('other-floor', 13, 4, { floorId: 'sec-b' })],
      [agent('agent-dsh', 2, 1)]
    )
    // 房间 b 的 bot-3 与别的楼层的 Bot 不在房间 a 里：不生成
    expect(targets.map((t) => hitTargetKey(t))).toEqual([
      'bot:agent-dsh',
      'bot:bot-1',
      'bot:bot-2',
      'whiteboard:whiteboard',
      'goal-bar:goal-bar',
      'sticky-wall:sticky-wall',
      'member-nameplate:member-nameplate'
    ])
    // 小人身体框：帧左上角 (cellX×16−8, (cellY+1)×16−48) 加身体偏移；坐在 (3,2) 的 bot-1 = (48,5) 16×38
    expect(byKey(targets, 'bot', 'bot-1').rect).toEqual({ x: 48, y: 5, width: 16, height: 38 })
    expect(byKey(targets, 'bot', 'bot-2').rect).toEqual({ x: 80, y: 5, width: 16, height: 38 })
    expect(byKey(targets, 'bot', 'bot-1').action).toEqual({ type: 'open-bot', botId: 'bot-1' })
    // 站在内部顶行 (2,1) 的 Agent：身体框顶在 y=−11，裁到视口顶边后高 27
    expect(byKey(targets, 'bot', 'agent-dsh').rect).toEqual({ x: 32, y: 0, width: 16, height: 27 })
    // 四类对象与家具层同一位置：白板左上 (2,1)、目标条门列顶行 (4,1)、便签墙右上 (6,1)、成员名牌在底行中央 (4,6)
    expect(byKey(targets, 'whiteboard').rect).toEqual({ x: 32, y: 16, width: 16, height: 16 })
    expect(byKey(targets, 'goal-bar').rect).toEqual({ x: 64, y: 16, width: 16, height: 16 })
    expect(byKey(targets, 'sticky-wall').rect).toEqual({ x: 96, y: 16, width: 16, height: 16 })
    expect(byKey(targets, 'member-nameplate').rect).toEqual({ x: 64, y: 96, width: 16, height: 16 })
    expect(byKey(targets, 'whiteboard').action).toEqual({ type: 'room-object', tab: 'board' })
    expect(byKey(targets, 'sticky-wall').action).toEqual({ type: 'room-object', tab: 'todos' })
    expect(byKey(targets, 'goal-bar').action).toEqual({ type: 'room-object', tab: 'goal' })
    expect(byKey(targets, 'member-nameplate').action).toEqual({ type: 'room-object', tab: 'members' })
  })

  it('标准双人房：whiteboard / bot0 / goal-bar / bot1 / sticky-wall 五者零水平重叠——小人热区只占座位列宽 16 源像素，goal-bar 落在两个小人之间', () => {
    for (const [scale, dpr] of [
      [1, 1],
      [3, 1],
      [4, 2],
      [6, 2]
    ] as const) {
      const k = scale / dpr
      const targets = inRoom([bot('bot-0', 3, 2), bot('bot-1', 5, 2)], [], { camera: { x: 0, y: 0, scale }, view: view(2000, 2000, dpr) })
      const strip = targets.filter((t) => t.kind !== 'member-nameplate').sort((a, b) => a.rect.x - b.rect.x)
      expect(strip.map((t) => hitTargetKey(t)), `×${scale}/dpr${dpr}`).toEqual(['whiteboard:whiteboard', 'bot:bot-0', 'goal-bar:goal-bar', 'bot:bot-1', 'sticky-wall:sticky-wall'])
      // 横向：白板 ix、bot0 ix+1、目标条 ix+2（门列）、bot1 ix+3、便签墙 ix+4，各占一格
      expect(byKey(targets, 'whiteboard').rect.x).toBe(2 * 16 * k)
      expect(byKey(targets, 'bot', 'bot-0').rect.x).toBe(3 * 16 * k)
      expect(byKey(targets, 'goal-bar').rect.x).toBe(4 * 16 * k)
      expect(byKey(targets, 'bot', 'bot-1').rect.x).toBe(5 * 16 * k)
      expect(byKey(targets, 'sticky-wall').rect.x).toBe(6 * 16 * k)
      for (const target of strip) expect(target.rect.width).toBe(16 * k)
      for (let i = 1; i < strip.length; i++) {
        const prev = strip[i - 1] as HitTarget
        const next = strip[i] as HitTarget
        expect(next.rect.x, `${hitTargetKey(prev)} 与 ${hitTargetKey(next)} 零水平重叠`).toBeGreaterThanOrEqual(prev.rect.x + prev.rect.width)
      }
      // 纵向：身体框高 38 源像素，顶在座位格上方 27 源像素
      expect(byKey(targets, 'bot', 'bot-0').rect.height).toBe(SPRITE_BODY.height * k)
      expect(byKey(targets, 'bot', 'bot-0').rect.y).toBe((2 * 16 - 32 + SPRITE_BODY.y) * k)
    }
  })

  it('走动中的小人热区跟随小人层落点：按节拍进度在上一格与当前格之间插值，静态态直接取目标格', () => {
    const moving = [bot('walker', 4, 2, { moving: true, targetCell: { x: 4, y: 2 } })]
    const prev = scene([bot('walker', 3, 2)])
    // 当前格 (4,2)：不插值时身体框左边在 4×16 = 64
    expect(byKey(inRoom(moving), 'bot', 'walker').rect.x).toBe(64)
    // 进度 0.5：从上一格 (3,2) 向当前格走了一半，身体框左移 8 源像素
    expect(byKey(inRoom(moving, [], { prevScene: prev, stepProgress: 0.5 }), 'bot', 'walker').rect.x).toBe(56)
    expect(byKey(inRoom(moving, [], { prevScene: prev, stepProgress: 1 }), 'bot', 'walker').rect.x).toBe(64)
    // 减少动态效果 / quiet：走动中的小人直接画在目标格
    const fromOld = [bot('walker', 3, 2, { moving: true, targetCell: { x: 4, y: 2 } })]
    expect(byKey(inRoom(fromOld, [], { prevScene: prev, stepProgress: 0.2, staticFrames: true }), 'bot', 'walker').rect.x).toBe(64)
    // 房间目标不在布局的房间包围盒里（Bot 私聊视图，画面仍是小镇全景）：只有建筑热区，没有小人与对象热区
    expect(computeHitTargets(base({ level: 'room', roomId: 'bot-1', scene: scene([bot('bot-1', 3, 2)]) })).map((t) => t.kind)).toEqual(['room', 'room'])
  })
})

describe('scene-hit-targets > 拖拽阈值与稳定标识', () => {
  it('位移不超过 5 CSS px 不算拖拽，超过才算；热区键取「类别:id」，签名按顺序拼接', () => {
    expect(isDragPast(100, 100, 104, 103)).toBe(false) // 5
    expect(isDragPast(100, 100, 103, 104)).toBe(false) // 5
    expect(isDragPast(100, 100, 100, 105)).toBe(false)
    expect(isDragPast(100, 100, 100, 106)).toBe(true)
    expect(isDragPast(100, 100, 105, 104)).toBe(true) // ≈5.1
    expect(isDragPast(0, 0, 8, 0, 10)).toBe(false) // 自定义阈值
    expect(hitTargetKey({ kind: 'bot', id: 'bot-1' })).toBe('bot:bot-1')
    const targets = computeHitTargets(base())
    expect(hitTargetsSignature(targets)).toBe('room:room-a|room:room-b')
    expect(hitTargetsSignature([])).toBe('')
  })
})

describe('scene-hit-targets > 农场路牌与农场作物（pixel-town-farm-map）', () => {
  const withRoad = { ...layout, corridorRows: [{ xFrom: 1, xTo: 15, y: 8 }] } as unknown as FloorLayout

  it('小镇全景在主路行最东格追加一个单格路牌热区（动作 open-farm），走同一坐标换算并排进空间顺序末尾；没有走廊行时不生成', () => {
    const targets = computeHitTargets(base({ layout: withRoad }))
    expect(targets.find((target) => target.kind === 'farm-sign')).toEqual({
      kind: 'farm-sign',
      id: 'farm-sign',
      rect: { x: 15 * 16 * 3, y: 8 * 16 * 3, width: 48, height: 48 },
      action: { type: 'open-farm' }
    })
    expect(targets.map(hitTargetKey)).toEqual(['room:room-a', 'room:room-b', 'farm-sign:farm-sign'])
    // 路牌滚出视口（镜头右移到路牌左侧之外）时不留脱离画面的热区
    const gone = computeHitTargets(base({ layout: withRoad, camera: { x: 16 * 16, y: 0, scale: 3 } }))
    expect(gone.some((target) => target.kind === 'farm-sign')).toBe(false)
    expect(computeHitTargets(base()).some((target) => target.kind === 'farm-sign')).toBe(false)
  })

  it('农场作物热区：每株作物一格，身份在全部作物里唯一（同 task id 的私聊任务不撞键），视口裁剪与空间顺序和场景热区同一口径', () => {
    const crop = (id: string): FarmCrop => ({ id, species: 'wheat', status: 'active', form: 'seedling', marker: null, labelKey: 'farmCropSeedling', updatedAt: 0 })
    const farm: FarmCrops = { plots: [{ roomId: 'room-a', crops: [crop('t-1'), crop('t-2')], tree: null }], garden: [crop('p-1'), crop('p-1'), crop('p-3'), crop('p-4')] }
    const order = ['room-a']
    const farmLayout = buildFarmLayout(layout, farm, order)
    const plots = orderedFarmPlots(layout, farm, order)
    expect(farmCropAnchors(farmLayout, plots, farm).map((anchor) => [anchor.id, anchor.roomId, anchor.world])).toEqual([
      ['garden/0/p-1', null, { x: 0, y: 1 }],
      ['garden/1/p-1', null, { x: 1, y: 1 }],
      ['garden/2/p-3', null, { x: 2, y: 1 }],
      ['garden/3/p-4', null, { x: 3, y: 1 }],
      ['plot/room-a/t-1', 'room-a', { x: 1, y: 3 }],
      ['plot/room-a/t-2', 'room-a', { x: 2, y: 3 }]
    ])
    const targets = computeFarmHitTargets({ farmLayout, plots, farm, camera: { x: 0, y: 0, scale: 3 }, view: view(200, 500) })
    // 【适配理由：pixel-town-harvest 农场热区多了出货箱格（farm-bin，bin 固定在 (2,0)，按 y/x 排在最前）；未传 harvestable 时没有收获子热区】
    expect(targets.map((target) => [hitTargetKey(target), target.rect, target.action])).toEqual([
      ['farm-bin:farm-bin', { x: 96, y: 0, width: 48, height: 48 }, { type: 'open-farm-bin' }],
      ['farm-crop:garden/0/p-1', { x: 0, y: 48, width: 48, height: 48 }, { type: 'farm-task', taskId: 'p-1', roomId: null }],
      ['farm-crop:garden/1/p-1', { x: 48, y: 48, width: 48, height: 48 }, { type: 'farm-task', taskId: 'p-1', roomId: null }],
      ['farm-crop:garden/2/p-3', { x: 96, y: 48, width: 48, height: 48 }, { type: 'farm-task', taskId: 'p-3', roomId: null }],
      // 第 4 株 144–192，仍在 200 宽的视口里，不裁
      ['farm-crop:garden/3/p-4', { x: 144, y: 48, width: 48, height: 48 }, { type: 'farm-task', taskId: 'p-4', roomId: null }],
      ['farm-crop:plot/room-a/t-1', { x: 48, y: 144, width: 48, height: 48 }, { type: 'farm-task', taskId: 't-1', roomId: 'room-a' }],
      ['farm-crop:plot/room-a/t-2', { x: 96, y: 144, width: 48, height: 48 }, { type: 'farm-task', taskId: 't-2', roomId: 'room-a' }]
    ])
    // 整格落在视口外的作物不生成热区
    const narrow = computeFarmHitTargets({ farmLayout, plots, farm, camera: { x: 0, y: 0, scale: 3 }, view: view(140, 500) })
    expect(narrow.map((target) => [hitTargetKey(target), target.rect.width])).toEqual([
      ['farm-bin:farm-bin', 44],
      ['farm-crop:garden/0/p-1', 48],
      ['farm-crop:garden/1/p-1', 48],
      ['farm-crop:garden/2/p-3', 44],
      ['farm-crop:plot/room-a/t-1', 48],
      ['farm-crop:plot/room-a/t-2', 44]
    ])
    const short = computeFarmHitTargets({ farmLayout, plots, farm, camera: { x: 0, y: 0, scale: 3 }, view: view(800, 100) })
    // 出货箱在 (2,0)，与菜园行（第 1 行）一起落在 100 高的视口里；第 3 行起的群垄不在
    expect(short.map(hitTargetKey)).toEqual(['farm-bin:farm-bin', 'farm-crop:garden/0/p-1', 'farm-crop:garden/1/p-1', 'farm-crop:garden/2/p-3', 'farm-crop:garden/3/p-4'])
  })
  it('收获子热区（pixel-town-harvest）：可收获的成熟作物在右下角多一个 8×8 源像素的 farm-harvest 子热区（id harvest/<anchor.id>、动作 farm-harvest），作物格本身仍是打开任务面板的热区；隐藏的作物（本机已标记 / 自动入箱）不生成任何热区', () => {
    const crop = (id: string): FarmCrop => ({ id, species: 'wheat', status: 'done', form: 'mature', marker: null, labelKey: 'farmCropMature', updatedAt: 0 })
    const farm: FarmCrops = { plots: [{ roomId: 'room-a', crops: [crop('t-1'), crop('t-2'), crop('t-3')], tree: null }], garden: [crop('p-1')] }
    const order = ['room-a']
    const farmLayout = buildFarmLayout(layout, farm, order)
    const plots = orderedFarmPlots(layout, farm, order)
    const camera = { x: 0, y: 0, scale: 1 }
    const targets = computeFarmHitTargets({ farmLayout, plots, farm, camera, view: view(800, 500), harvestable: new Set(['t-1', 'p-1']), hidden: new Set(['t-3']) })
    expect(targets.map((target) => [hitTargetKey(target), target.rect, target.action])).toEqual([
      ['farm-bin:farm-bin', { x: 32, y: 0, width: 16, height: 16 }, { type: 'open-farm-bin' }],
      ['farm-crop:garden/0/p-1', { x: 0, y: 16, width: 16, height: 16 }, { type: 'farm-task', taskId: 'p-1', roomId: null }],
      // 收获子热区：作物格右下角 8×8（16 − 8 = 8 起）；空间顺序按裁剪后矩形的 y / x / key，所以它排在所在格之后、下一行作物之前或之后视 y 而定
      ['farm-harvest:harvest/garden/0/p-1', { x: 8, y: 24, width: 8, height: 8 }, { type: 'farm-harvest', taskId: 'p-1' }],
      ['farm-crop:plot/room-a/t-1', { x: 16, y: 48, width: 16, height: 16 }, { type: 'farm-task', taskId: 't-1', roomId: 'room-a' }],
      // t-2 不可收获：只有作物热区；t-3 隐藏：没有任何热区
      ['farm-crop:plot/room-a/t-2', { x: 32, y: 48, width: 16, height: 16 }, { type: 'farm-task', taskId: 't-2', roomId: 'room-a' }],
      ['farm-harvest:harvest/plot/room-a/t-1', { x: 24, y: 56, width: 8, height: 8 }, { type: 'farm-harvest', taskId: 't-1' }]
    ])
    expect(FARM_HARVEST_HIT_PX).toBe(8)
  })
})
