// 房间内名字标签与说话气泡几何的纯逻辑测试（electron-office-speech-bubbles t2）：
// 房间内选入与排除、文本四档优先级与空白底板、名字回退、镜头平移缩放与 DPR 换算、走动插值与静态落点、
// 状态图标上方锚点间隙、顶行访客位退让与视口钳制、左右侧选择与宽度上下限、排序稳定与畸形数据降级。
import { describe, expect, it } from 'vitest'
import type { FloorLayout, RoomBox } from '../../main/scene/layout'
import type { Scene, SceneAgentSprite, SceneBot } from '../../main/scene/scene'
import { fitFrame, roomFraming } from './camera'
import {
  ABOVE_MIN_TOP_CSS,
  NAME_TAG_HEIGHT_CSS,
  STATUS_ICON_PX,
  bubbleKey,
  computeSceneBubbles,
  sceneBubblesSignature,
  type SceneBubbleInput,
  type SceneBubbleOverlay
} from './scene-bubbles'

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
    { botId: 'alice', x: 3, y: 2 },
    { botId: 'bob', x: 5, y: 2 }
  ]
}
const layout = { floorId: 'sec-a', width: 16, height: 9, rooms: [ROOM_A] } as unknown as FloorLayout
const FRAME = { width: 32, height: 48 }

type BotRest = Partial<Pick<SceneBot, 'floorId' | 'moving' | 'targetCell' | 'speaking'>>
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
const scene = (bots: readonly SceneBot[], names: Record<string, string | null> = {}, agents: readonly SceneAgentSprite[] = []): Scene =>
  ({ bots, agents, model: { factOf: new Map(Object.entries(names).map(([id, name]) => [id, { name }])) } }) as unknown as Scene
const view = (cssW = 800, cssH = 500, dpr = 1): SceneBubbleInput['view'] => ({ cssW, cssH, dpr })
const CAM = { x: 0, y: -64, scale: 2 }
const base = (over: Partial<SceneBubbleInput> = {}): SceneBubbleInput => ({
  level: 'room',
  roomId: 'room-a',
  layout,
  scene: scene([]),
  camera: CAM,
  view: view(),
  frame: FRAME,
  fallbackName: 'Bot',
  ...over
})
const alice = (rest: BotRest = {}): SceneBot => bot('alice', 3, 2, rest)
const bob = (rest: BotRest = {}): SceneBot => bot('bob', 5, 2, rest)
/** 内部顶行中列的访客位 (interior.x + 2, interior.y)。 */
const carol = (rest: BotRest = {}): SceneBot => bot('carol', 4, 1, rest)
/** 内部顶行右列的访客位。 */
const dave = (rest: BotRest = {}): SceneBot => bot('dave', 6, 1, rest)
const of = (list: readonly SceneBubbleOverlay[], kind: string, botId: string): SceneBubbleOverlay => {
  const found = list.find((o) => o.kind === kind && o.botId === botId)
  if (found === undefined) throw new Error(`missing ${kind}:${botId}`)
  return found
}
const kindsOf = (list: readonly SceneBubbleOverlay[]): string[] => list.map((o) => bubbleKey(o))
/** 格 (x, y) 上 32×48 帧的世界原点与中心线（与 draw-floor 的 worldOrigin 同式）。 */
const geom = (x: number, y: number): { originX: number; originY: number; centerX: number; feetY: number } => {
  const originX = x * 16 + ((16 - FRAME.width) / 2 | 0)
  const originY = (y + 1) * 16 - FRAME.height
  return { originX, originY, centerX: originX + FRAME.width / 2, feetY: originY + FRAME.height }
}
// alice 的工位 (3,2)：帧左上 (40, 0)；中心 x = 56、脚底 y = 48、状态图标带 y ∈ [−16, 0)
const ALICE = geom(3, 2)

describe('scene-bubbles > 选入与排除', () => {
  it('房间内每个小人一个名字标签，只有 speaking 为真的小人再加气泡：锚点与宽度按镜头换算', () => {
    const list = computeSceneBubbles(base({ scene: scene([alice({ speaking: true }), bob()], { alice: 'Alice', bob: 'Bob' }) }))
    expect(kindsOf(list)).toEqual(['name-tag:alice', 'bubble:alice', 'name-tag:bob'])
    // 名字标签在脚下：k = 2 → left = 56×2 = 112、top = (48 + 64)×2 = 224
    expect(of(list, 'name-tag', 'alice')).toEqual({
      kind: 'name-tag',
      botId: 'alice',
      name: 'Alice',
      text: '',
      textSource: 'none',
      placement: null,
      anchor: { left: 112, top: 224 },
      maxWidth: 96
    })
    // bob 的工位 (5,2)：中心 x = 88 → 176
    expect(of(list, 'name-tag', 'bob').anchor).toEqual({ left: 176, top: 224 })
    // 气泡在状态图标上方：(56, 0 − 16 − 2) → top = (−18 + 64)×2 = 92；bob 是同排邻座（中心距 32 源像素 × 2 = 64）→ 宽度上限 64 − 2 = 62
    expect(of(list, 'bubble', 'alice')).toMatchObject({ name: 'Alice', text: '', textSource: 'none', placement: 'above', anchor: { left: 112, top: 92 }, maxWidth: 62 })
    expect(list.some((o) => o.kind === 'bubble' && o.botId === 'bob')).toBe(false)
  })

  it('楼层视图、缩略总览、Bot 私聊视图与没有布局时都是空集', () => {
    const inRoom = base({ scene: scene([alice({ speaking: true })]) })
    expect(computeSceneBubbles(inRoom)).toHaveLength(2)
    expect(computeSceneBubbles({ ...inRoom, level: 'overview' })).toEqual([])
    expect(computeSceneBubbles({ ...inRoom, level: 'overview' })).toEqual([])
    // Bot 私聊：roomId 是 Bot id，不在布局的房间列表里
    expect(computeSceneBubbles({ ...inRoom, roomId: 'alice' })).toEqual([])
    expect(computeSceneBubbles({ ...inRoom, roomId: null })).toEqual([])
    expect(computeSceneBubbles({ ...inRoom, layout: undefined })).toEqual([])
    // 楼层替身的房间没有 interior：不出叠层，也不抛错
    const bare = { ...inRoom, layout: { floorId: 'sec-a', rooms: [{ roomId: 'room-a', x: 1, y: 0, width: 7, height: 8 }] } as unknown as FloorLayout }
    expect(computeSceneBubbles(bare)).toEqual([])
  })

  it('跨层、没有格、房间外（外墙格与门口格）的小人以及 Agent 都不进叠层', () => {
    const noCell = bot('no-cell', 4, 3)
    ;(noCell as { cell: { x: number; y: number } | null }).cell = null
    const bots = [alice(), bot('other-floor', 4, 3, { floorId: 'sec-b', speaking: true }), noCell, bot('on-wall', 1, 0), bot('at-door', 4, 7)]
    const list = computeSceneBubbles(base({ scene: scene(bots, {}, [agent('agent-1', 4, 3)]) }))
    expect(kindsOf(list)).toEqual(['name-tag:alice'])
  })
})

describe('scene-bubbles > 文本与名字', () => {
  it('文本优先级：房间发言条目 said → work.bots[].said → botTails.preview → 空白底板；空白串按缺失，房间条目不 speaking 时不取', () => {
    const run = (work?: unknown, botTails?: unknown): SceneBubbleOverlay =>
      of(computeSceneBubbles(base({ scene: scene([alice({ speaking: true })]), work, botTails })), 'bubble', 'alice')
    const room = { rooms: { 'room-a': [{ botId: 'alice', speaking: true, said: '房间说' }] }, bots: { alice: { said: 'Bot 说' } } }
    expect(run(room, { alice: { preview: '预览' } })).toMatchObject({ text: '房间说', textSource: 'room-said' })
    expect(run({ ...room, rooms: { 'room-a': [{ botId: 'alice', speaking: false, said: '不算' }, { botId: 'bob', speaking: true, said: '别人的' }] } })).toMatchObject({ text: 'Bot 说', textSource: 'bot-said' })
    expect(run({ bots: { alice: { said: '  ' } } }, { alice: { preview: ' 预览 ' } })).toMatchObject({ text: '预览', textSource: 'preview' })
    expect(run({ rooms: { 'room-a': [{ botId: 'alice', speaking: true, said: '' }] }, bots: { alice: { said: '   ' } } }, { alice: { preview: ' \n ' } })).toMatchObject({ text: '', textSource: 'none', placement: 'above' })
    expect(run(undefined, undefined)).toMatchObject({ text: '', textSource: 'none' })
    // 房间条目的 speaking 兼容非空字符串与非空数组
    expect(run({ rooms: { 'room-a': [{ botId: 'alice', speaking: 'yes', said: '字符串真值' }] } })).toMatchObject({ text: '字符串真值', textSource: 'room-said' })
    expect(run({ rooms: { 'room-a': [{ botId: 'alice', speaking: ['x'], said: '数组真值' }] } })).toMatchObject({ text: '数组真值', textSource: 'room-said' })
    expect(run({ rooms: { 'room-a': [{ botId: 'alice', speaking: [], said: '空数组不算' }] } })).toMatchObject({ text: '', textSource: 'none' })
  })

  it('名字取名册；缺失或空白用通用名称 fallbackName，绝不回退原始 id', () => {
    const list = computeSceneBubbles(base({ scene: scene([alice({ speaking: true }), bob(), carol()], { alice: 'Alice', bob: '   ', carol: null }) }))
    expect(of(list, 'name-tag', 'alice').name).toBe('Alice')
    expect(of(list, 'bubble', 'alice').name).toBe('Alice')
    expect(of(list, 'name-tag', 'bob').name).toBe('Bot')
    expect(of(list, 'name-tag', 'carol').name).toBe('Bot')
    for (const o of list) expect(o.name).not.toBe(o.botId)
    // 没有名册（model 缺失）也不抛错
    const noModel = { bots: [alice()], agents: [] } as unknown as Scene
    expect(of(computeSceneBubbles(base({ scene: noModel })), 'name-tag', 'alice').name).toBe('Bot')
  })
})

describe('scene-bubbles > 镜头与走动', () => {
  it('镜头平移、缩放与 DPR 2 换算：left = (worldX − camera.x) × scale / dpr，锚点随镜头反向平移、按倍数放大', () => {
    const aliceTag = (over: Partial<SceneBubbleInput>): SceneBubbleOverlay => of(computeSceneBubbles(base({ scene: scene([alice()]), ...over })), 'name-tag', 'alice')
    // 平移：镜头右移 8 源像素，内容左移 8×2 = 16；镜头上移 16，内容下移 32
    expect(aliceTag({ camera: { x: 8, y: -64, scale: 2 } }).anchor).toEqual({ left: 96, top: 224 })
    expect(aliceTag({ camera: { x: 0, y: -80, scale: 2 } }).anchor).toEqual({ left: 112, top: 256 })
    // 缩放：8 倍 → left = 56×8 = 448、top = (48 + 64)×8 = 896
    expect(aliceTag({ camera: { x: 0, y: -64, scale: 8 } }).anchor).toEqual({ left: 448, top: 896 })
    // DPR 2：scale 4 ÷ 2 = 2 倍 CSS 像素，与 DPR 1 的 2 倍相同；dpr 非法时按 1
    expect(aliceTag({ camera: { x: 0, y: -64, scale: 4 }, view: view(800, 500, 2) }).anchor).toEqual({ left: 112, top: 224 })
    expect(aliceTag({ camera: { x: 0, y: -64, scale: 2 }, view: view(800, 500, 0) }).anchor).toEqual({ left: 112, top: 224 })
  })

  it('走动中的小人按节拍进度在上一格与当前格之间插值；静态态直接取目标格；speaking 的气泡跟随同一落点', () => {
    const moving = bot('alice', 4, 2, { moving: true, targetCell: { x: 4, y: 2 }, speaking: true })
    const prev = scene([alice()])
    const run = (over: Partial<SceneBubbleInput>): readonly SceneBubbleOverlay[] => computeSceneBubbles(base({ scene: scene([moving]), prevScene: prev, ...over }))
    // 当前格 (4,2)：中心 x = 72 → 144；进度 0.5：从 (3,2) 走了一半，左移 8 源像素 → 128；进度 1 回到 144
    expect(of(run({ stepProgress: 0.5 }), 'name-tag', 'alice').anchor.left).toBe(128)
    expect(of(run({ stepProgress: 1 }), 'name-tag', 'alice').anchor.left).toBe(144)
    expect(of(run({ stepProgress: 0.5, staticFrames: true }), 'name-tag', 'alice').anchor.left).toBe(144)
    expect(of(run({ stepProgress: 0.5 }), 'bubble', 'alice').anchor).toEqual({ left: 128, top: 92 })
    // 签名只随内容变化：走动（锚点变化）不改签名，文本变化才改
    const a = run({ stepProgress: 0.5 })
    expect(sceneBubblesSignature(a)).toBe(sceneBubblesSignature(run({ stepProgress: 1 })))
    expect(sceneBubblesSignature(run({ work: { bots: { alice: { said: '你好' } } } }))).not.toBe(sceneBubblesSignature(a))
    expect(kindsOf(a)).toEqual(['name-tag:alice', 'bubble:alice'])
  })
})

describe('scene-bubbles > 防遮挡', () => {
  // 高房间：内部 (2,1) 5×12，上下两个位置相隔 5 行（80 源像素，同真实房间的工位行距）
  const TALL: RoomBox = { roomId: 'room-a', x: 1, y: 0, width: 7, height: 14, interior: { x: 2, y: 1, width: 5, height: 12 }, door: { x: 4, y: 13 }, seats: [] }
  const tall = (over: Partial<SceneBubbleInput> = {}): SceneBubbleInput =>
    base({ layout: { floorId: 'sec-a', width: 16, height: 15, rooms: [TALL] } as unknown as FloorLayout, ...over })

  it('同排两邻座的 above 气泡 maxWidth 被中心距 − 2 限制且两盒不重叠；没有同排邻居或邻居在别排时不计邻座上限', () => {
    const both = computeSceneBubbles(base({ scene: scene([alice({ speaking: true }), bob({ speaking: true })]) }))
    const a = of(both, 'bubble', 'alice')
    const b = of(both, 'bubble', 'bob')
    // 中心距 32 源像素 × 2 = 64 CSS 像素 → 上限 62；两人都是 above，宽度不再取 160
    expect(a).toMatchObject({ placement: 'above', anchor: { left: 112 }, maxWidth: 62 })
    expect(b).toMatchObject({ placement: 'above', anchor: { left: 176 }, maxWidth: 62 })
    // 两盒各以锚点为中心：[81, 143] 与 [145, 207]，中间留 2 CSS 像素
    expect(b.anchor.left - b.maxWidth / 2 - (a.anchor.left + a.maxWidth / 2)).toBe(2)
    // 没有同排邻居：仍取 160 上限
    expect(of(computeSceneBubbles(base({ scene: scene([alice({ speaking: true })]) })), 'bubble', 'alice').maxWidth).toBe(160)
    // 邻居在上一排（原点 y 相差 16 源像素）不算同排：alice 的宽度不受它限制，它也不因 alice 变窄
    const rows = computeSceneBubbles(base({ scene: scene([alice({ speaking: true }), carol({ speaking: true })]) }))
    expect(of(rows, 'bubble', 'alice').maxWidth).toBe(160)
    expect(of(rows, 'bubble', 'carol').maxWidth).toBe(160)
  })

  it('above 气泡与上一排小人的名字标签盒相交时上移到底边 = 标签顶 − 2；上移后越出视口顶时退到侧贴', () => {
    const upper = bot('upper', 3, 2) // 不发言，只有名字标签：帧原点 y = 0、脚底 y = 48
    const speaker = bot('alice', 3, 7, { speaking: true }) // 同一列下方 5 行：帧原点 y = 80
    // 1 倍镜头（k = 1）：未避让时气泡盒 [38, 62] 压进标签盒 [48, 64]
    const list = computeSceneBubbles(tall({ scene: scene([upper, speaker], { upper: 'Upper', alice: 'Alice' }), camera: { x: 0, y: 0, scale: 1 } }))
    const bubble = of(list, 'bubble', 'alice')
    const upperTag = of(list, 'name-tag', 'upper')
    expect(upperTag.anchor).toEqual({ left: 56, top: 48 })
    expect(bubble.placement).toBe('above')
    expect(bubble.anchor).toEqual({ left: 56, top: 46 })
    // 底边 = 标签顶 − 2、盒底在标签顶之上、盒顶离视口顶不小于 2
    expect(bubble.anchor.top).toBe(upperTag.anchor.top - 2)
    expect(bubble.anchor.top).toBeLessThan(upperTag.anchor.top)
    expect(bubble.anchor.top - 24).toBeGreaterThanOrEqual(2)
    // 标签盒与气泡盒不再相交
    expect(bubble.anchor.top).toBeLessThanOrEqual(upperTag.anchor.top)
    expect(bubble.anchor.top - 24).toBeLessThan(upperTag.anchor.top + NAME_TAG_HEIGHT_CSS)
    // 没有上一排的人：气泡停在状态图标上方 2 源像素
    expect(of(computeSceneBubbles(tall({ scene: scene([speaker]), camera: { x: 0, y: 0, scale: 1 } })), 'bubble', 'alice').anchor).toEqual({ left: 56, top: 62 })
    // 镜头上移 30：标签盒 [18, 34]、气泡盒 [8, 32] 相交，上移到 16 后盒顶 −8 越出视口顶 → 走原侧贴逻辑（右 732 > 左 44）
    const pushed = of(computeSceneBubbles(tall({ scene: scene([upper, speaker]), camera: { x: 0, y: 30, scale: 1 } })), 'bubble', 'alice')
    expect(pushed).toEqual({ kind: 'bubble', botId: 'alice', name: 'Bot', text: '', textSource: 'none', placement: 'right', anchor: { left: 66, top: 42 }, maxWidth: 160 })
    // 同一镜头下没有上一排的人：仍是 above
    expect(of(computeSceneBubbles(tall({ scene: scene([speaker]), camera: { x: 0, y: 30, scale: 1 } })), 'bubble', 'alice').anchor).toEqual({ left: 56, top: 32 })
  })
})

describe('scene-bubbles > 几何边界', () => {
  it('above 气泡的底边在状态图标顶上方 2 源像素，不进入 [origin.y−16, origin.y) 的图标带，且与图标、名字标签同一条中心线', () => {
    for (const [camera, dpr] of [
      [{ x: 0, y: -64, scale: 2 }, 1],
      [{ x: 12, y: -100, scale: 5 }, 1],
      [{ x: 0, y: -48, scale: 6 }, 2]
    ] as const) {
      const k = camera.scale / dpr
      const list = computeSceneBubbles(base({ scene: scene([alice({ speaking: true })]), camera, view: view(800, 500, dpr) }))
      const bubble = of(list, 'bubble', 'alice')
      const iconTop = (ALICE.originY - STATUS_ICON_PX - camera.y) * k
      const iconBottom = (ALICE.originY - camera.y) * k
      expect(bubble.placement).toBe('above')
      // translate(-50%, -100%)：气泡底边落在锚点上 = 图标顶上方 2×k CSS 像素，整个图标带不被盖住
      expect(bubble.anchor.top).toBeCloseTo(iconTop - 2 * k, 10)
      expect(bubble.anchor.top).toBeLessThan(iconTop)
      expect(bubble.anchor.top).toBeLessThan(iconBottom)
      expect(bubble.anchor.left).toBeCloseTo((ALICE.centerX - camera.x) * k, 10)
      expect(bubble.anchor.left).toBe(of(list, 'name-tag', 'alice').anchor.left)
    }
  })

  it('顶行访客位在房间取景下 above 放不下（anchor.top < 26）时改贴头部一侧：锚点在图标右侧、钳在 [14, cssH−14]；工位上的小人仍是 above', () => {
    const camera = fitFrame(roomFraming(ROOM_A), 800, 500)
    const k = camera.scale
    const list = computeSceneBubbles(base({ scene: scene([alice({ speaking: true }), carol({ speaking: true })], { alice: 'Alice', carol: 'Carol' }), camera }))
    expect(of(list, 'bubble', 'alice').placement).toBe('above')
    const visitor = of(list, 'bubble', 'carol')
    const { originY, centerX } = geom(4, 1)
    // 访客 (4,1)：帧原点 y = 2×16 − 48 = −16；above 锚点 y = −34，在房间取景里离视口顶不足 26 CSS 像素
    expect((originY - STATUS_ICON_PX - 2 - camera.y) * k).toBeLessThan(ABOVE_MIN_TOP_CSS)
    expect(visitor.placement).toBe('right')
    expect(visitor.anchor.top).toBeGreaterThanOrEqual(14)
    expect(visitor.anchor.top).toBeLessThanOrEqual(500 - 14)
    expect(visitor.anchor.top).toBeCloseTo((originY - 8 - camera.y) * k, 10)
    // 气泡左边缘（translate(0, −50%)）在图标带右缘（中心 + 8 源像素）右侧 2 源像素之外：横向不与图标带重叠
    const iconRight = (centerX + STATUS_ICON_PX / 2 - camera.x) * k
    expect(visitor.anchor.left).toBeCloseTo(iconRight + 2 * k, 10)
    expect(visitor.anchor.left).toBeGreaterThan(iconRight)
    expect(visitor.maxWidth).toBe(160)
    // 钳制下界：镜头下移让一侧锚点为负 → 取 14（半高 12 + 跳动 2）
    const low = of(computeSceneBubbles(base({ scene: scene([carol({ speaking: true })]), camera: { x: 0, y: -20, scale: 2 } })), 'bubble', 'carol')
    expect(low.placement).toBe('right')
    expect(low.anchor.top).toBe(14)
    // 钳制上界：视口只有 70 CSS 像素高时，一侧锚点 64 被钳到 70 − 14 = 56
    const high = of(computeSceneBubbles(base({ scene: scene([carol({ speaking: true })]), camera: { x: 0, y: -40, scale: 4 }, view: view(800, 70) })), 'bubble', 'carol')
    expect(high.placement).toBe('right')
    expect(high.anchor.top).toBe(70 - 14)
    expect(high.anchor.top).toBeGreaterThan(0)
  })

  it('贴头部一侧时取可用宽度较大的一侧（相同取右），maxWidth 夹在 [24, 160]；above 的宽度取两侧较窄者的两倍', () => {
    // 访客 (4,1) 的帧原点 y = −16：镜头 y = −40、2 倍时 above 锚点 top = 12 < 26，改为贴头部一侧
    const SIDE_CAM = { x: 0, y: -40, scale: 2 }
    const side = (cssW: number, who: SceneBot, camera: { x: number; y: number; scale: number } = SIDE_CAM): SceneBubbleOverlay =>
      of(computeSceneBubbles(base({ scene: scene([who]), camera, view: view(cssW, 500) })), 'bubble', who.botId)
    // 访客 (4,1)：中心 x = 72 → CSS 144；右锚点 164、左锚点 124
    expect(side(300, carol({ speaking: true }))).toMatchObject({ placement: 'right', anchor: { left: 164 }, maxWidth: 134 }) // 右 134 > 左 122
    expect(side(288, carol({ speaking: true }))).toMatchObject({ placement: 'right', maxWidth: 122 }) // 左右各 122：相同取右
    // 内部右列的访客 (6,1)：中心 x = 104 → CSS 208；右 70 < 左 186 → 取左，宽度取 160 上限
    expect(side(300, dave({ speaking: true }))).toMatchObject({ placement: 'left', anchor: { left: 188 }, maxWidth: 160 })
    // 舞台很窄、小人居中：左右各 8 CSS 像素 → 取右，宽度抬到下限 24（此时一侧锚点 −24 被钳到 14）
    expect(side(40, carol({ speaking: true }), { x: 52, y: 0, scale: 1 })).toMatchObject({ placement: 'right', anchor: { left: 30, top: 14 }, maxWidth: 24 })
    // above：舞台 130 宽时右侧只剩 16 → 2×16 = 32；800 宽时取 160 上限
    const above = (cssW: number): number => of(computeSceneBubbles(base({ scene: scene([alice({ speaking: true })]), view: view(cssW, 500) })), 'bubble', 'alice').maxWidth
    expect(above(130)).toBe(32)
    expect(above(800)).toBe(160)
  })

  it('排序稳定（按 botId 码点序，同一 Bot 的名字标签在气泡前），畸形数据降级不抛错，输入不被修改', () => {
    const work = { rooms: { 'room-a': 'not-an-array' }, bots: null, delegations: 7 }
    const botTails = 42
    // speaking 是非空字符串：场景的 roundFlag 口径下算真值
    const zed = bot('zed', 4, 3, { speaking: 'yes' as unknown as boolean })
    const bots = [zed, alice({ speaking: true }), bob()]
    const names = { alice: 'Alice', bob: 'Bob', zed: null }
    const before = JSON.stringify({ bots, work, botTails, names })
    const list = computeSceneBubbles(base({ scene: scene(bots, names), work, botTails }))
    expect(kindsOf(list)).toEqual(['name-tag:alice', 'bubble:alice', 'name-tag:bob', 'name-tag:zed', 'bubble:zed'])
    expect(of(list, 'bubble', 'zed')).toMatchObject({ name: 'Bot', text: '', textSource: 'none' })
    expect(JSON.stringify({ bots, work, botTails, names })).toBe(before)
    // rooms 的条目不是对象、said 不是字符串、bots 条目不是对象、preview 不是字符串：都按缺失处理
    const junk = computeSceneBubbles(
      base({
        scene: scene([alice({ speaking: true })]),
        work: { rooms: { 'room-a': [null, 3, { botId: 'alice', speaking: true, said: 9 }] }, bots: { alice: 'text' } },
        botTails: { alice: ['preview'] }
      })
    )
    expect(of(junk, 'bubble', 'alice')).toMatchObject({ text: '', textSource: 'none' })
    expect(sceneBubblesSignature([])).toBe('[]')
    expect(sceneBubblesSignature(list)).toBe(JSON.stringify([['name-tag', 'alice', 'Alice', '', 'none'], ['bubble', 'alice', 'Alice', '', 'none'], ['name-tag', 'bob', 'Bob', '', 'none'], ['name-tag', 'zed', 'Bot', '', 'none'], ['bubble', 'zed', 'Bot', '', 'none']]))
  })
})
