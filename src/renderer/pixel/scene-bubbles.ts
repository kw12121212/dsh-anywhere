// 房间内名字标签与说话气泡的几何（electron-office-speech-bubbles）：纯逻辑，零 node/DOM 依赖，风格同 scene-hit-targets.ts。
// 按镜头帧、视口、房间布局、场景与团队数据算出叠在画布上方的名字标签与气泡的 CSS 像素锚点、放置侧与最大宽度；
// 元素的渲染、每帧定位与文案留在 PixelShell.tsx。
// 规格依据：pixel-office-speech-bubbles（只在真实房间内部显示；speaking 为真的小人头部上方出气泡，默认在状态图标上方留间隙、
// 顶部空间不足时贴头部一侧并留在视口内；文本按房间发言 said → work.bots[].said → botTails.preview → 空白底板；文本只在内存流转）。

import type { FloorLayout, Rect, RoomBox } from '../../main/scene/layout'
import type { Scene } from '../../main/scene/scene'
import type { SceneBot } from '../../main/scene/scene'
import { codepointCompare } from '../../main/scene/spec'
import type { CameraFrame } from './camera'
import { spriteWorldOrigin } from './draw-floor'

/** 叠层元素类别：每个房间内小人一个名字标签，speaking 为真的再加一个气泡。 */
export type BubbleKind = 'bubble' | 'name-tag'

/** 气泡放置侧：状态图标上方，或空间不足时贴头部一侧。 */
export type BubblePlacement = 'above' | 'right' | 'left'

/** 气泡文本来源（按优先级），none 为空白气泡底板。 */
export type BubbleTextSource = 'room-said' | 'bot-said' | 'preview' | 'none'

/** 相对 stage 左上角的 CSS 像素锚点；元素由 CSS 的基础 transform 相对锚点平移。 */
export interface BubbleAnchor {
  readonly left: number
  readonly top: number
}

export interface SceneBubbleOverlay {
  readonly kind: BubbleKind
  readonly botId: string
  /** 名册名字，缺失时为通用名称（input.fallbackName）；绝不回退原始 id。 */
  readonly name: string
  /** 气泡文本（已 trim）；名字标签与空白底板为空字符串。 */
  readonly text: string
  readonly textSource: BubbleTextSource
  /** 只有气泡有放置侧；名字标签为 null。 */
  readonly placement: BubblePlacement | null
  readonly anchor: BubbleAnchor
  readonly maxWidth: number
}

/** 视口：stage 的 CSS 尺寸与设备像素比。 */
export interface BubbleView {
  readonly cssW: number
  readonly cssH: number
  readonly dpr: number
}

export interface SceneBubbleInput {
  /** 两级导航：只有 room 级输出叠层；小镇全景返回空集。 */
  readonly level: 'overview' | 'room'
  readonly roomId: string | null
  readonly layout: FloorLayout | undefined
  readonly scene: Scene
  readonly camera: CameraFrame
  readonly view: BubbleView
  /** 上一拍场景、静态态与节拍进度：走动中的小人跟随小人层的落点（与热区同一口径）。 */
  readonly prevScene?: Scene | null
  readonly staticFrames?: boolean
  readonly stepProgress?: number
  /** 角色帧尺寸（atlas.characterFrame）；缺省按 32×48。 */
  readonly frame?: { readonly width: number; readonly height: number }
  /** 团队数据里的 work（rooms[roomId][] 条目的 speaking/said、bots[botId].said）与 botTails（[botId].preview）：形状不保证，缺失或畸形按缺失降级。 */
  readonly work?: unknown
  readonly botTails?: unknown
  /** 名册缺名时的双语通用名称（Shell 传 s.chatFallback）。 */
  readonly fallbackName: string
}

/** 角色帧的缺省尺寸（源像素）。 */
const DEFAULT_FRAME = { width: 32, height: 48 }

/** 状态图标：画在小人帧上方的 16×16 源像素图标，横向居中（draw-floor 的落点）。 */
export const STATUS_ICON_PX = 16
/** 气泡底边与状态图标顶之间留的间隙（源像素）。 */
export const ICON_GAP_SRC = 2
/** 气泡固定高度与纵向跳动的幅度（CSS 像素，与 pixel.css 一致）。 */
export const BUBBLE_HEIGHT_CSS = 24
export const BUBBLE_BOUNCE_CSS = 2
/** 叠层离视口边缘的边距（CSS 像素）。 */
const VIEW_MARGIN_CSS = 2
/** 贴头部一侧：气泡紧邻状态图标横向留的间隙（源像素）、锚点取头部（状态图标）的纵向中点。 */
const SIDE_GAP_SRC = 2
const SIDE_HEAD_OFFSET_SRC = 8
export const NAME_TAG_MAX_WIDTH = 96
export const BUBBLE_MAX_WIDTH = 160
export const OVERLAY_MIN_WIDTH = 24
/** 名字标签盒高（CSS 像素，与 pixel.css 的 .pixel-name-tag 一致）：above 气泡避让其他小人的名字标签盒时用。 */
export const NAME_TAG_HEIGHT_CSS = 16
/** 防遮挡留的间隙（CSS 像素）：above 气泡与同排邻座、与被避让的名字标签盒之间。 */
const NEIGHBOR_GAP_CSS = 2
/** 同排判定：其他选入房间小人的精灵世界原点 y 与当前相差小于该值（源像素）。 */
const SAME_ROW_EPS_SRC = 0.5
/** 气泡锚点到视口顶的最小距离：固定高 24 + 顶边边距 2；小于它说明上方放不下。 */
export const ABOVE_MIN_TOP_CSS = BUBBLE_HEIGHT_CSS + VIEW_MARGIN_CSS
/** 贴头部一侧时锚点的钳制范围：半高 12 + 跳动 2。 */
const SIDE_HALF_CSS = BUBBLE_HEIGHT_CSS / 2 + BUBBLE_BOUNCE_CSS

/** 叠层元素的稳定标识：类别加 Bot id，用作 key 与 DOM 同步的查找键。 */
export function bubbleKey(overlay: { readonly kind: string; readonly botId: string }): string {
  return `${overlay.kind}:${overlay.botId}`
}

/**
 * 叠层集合的内容签名：只在内容（类别、Bot、名字、文本与来源）变化时才不同，锚点与宽度变化（镜头平移缩放、走动）不影响它。
 * 外壳据此决定重建元素还是只更新位置。
 */
export function sceneBubblesSignature(overlays: readonly SceneBubbleOverlay[]): string {
  return JSON.stringify(overlays.map((o) => [o.kind, o.botId, o.name, o.text, o.textSource]))
}

/** 群轮次 / 场景 speaking 的真值口径：布尔取其真值，字符串取其是否非空，数组取长度大于零（与场景 states 的 roundFlag 一致）。 */
function flag(value: unknown): boolean {
  if (typeof value === 'boolean') return value
  if (typeof value === 'string') return value.length > 0
  if (Array.isArray(value)) return value.length > 0
  return false
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function nonEmptyText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null
}

function inBox(cell: { readonly x: number; readonly y: number }, box: Rect): boolean {
  return cell.x >= box.x && cell.x < box.x + box.width && cell.y >= box.y && cell.y < box.y + box.height
}

/** 气泡文本的优先级：当前房间该 Bot 且 speaking 成立的条目 said → work.bots[botId].said → botTails[botId].preview → 空白底板。 */
function resolveBubbleText(botId: string, roomId: string, work: unknown, botTails: unknown): { text: string; source: BubbleTextSource } {
  const rooms = asRecord(asRecord(work)?.rooms)
  for (const raw of asArray(rooms?.[roomId])) {
    const entry = asRecord(raw)
    if (entry === null || entry['botId'] !== botId || !flag(entry['speaking'])) continue
    const said = nonEmptyText(entry['said'])
    if (said !== null) return { text: said, source: 'room-said' }
  }
  const botSaid = nonEmptyText(asRecord(asRecord(asRecord(work)?.bots)?.[botId])?.['said'])
  if (botSaid !== null) return { text: botSaid, source: 'bot-said' }
  const preview = nonEmptyText(asRecord(asRecord(botTails)?.[botId])?.['preview'])
  if (preview !== null) return { text: preview, source: 'preview' }
  return { text: '', source: 'none' }
}

/** 同排邻座：其他选入房间小人的精灵中心线与世界原点 y（源像素）。 */
interface BubbleNeighbor {
  readonly centerX: number
  readonly originY: number
}

interface PlacedBubble {
  readonly placement: BubblePlacement
  readonly anchor: BubbleAnchor
  readonly maxWidth: number
}

/**
 * 气泡的放置：默认状态图标上方；上方放不下（气泡框顶边越过视口顶边距）时贴头部一侧，取可用宽度较大的一侧（相同取右），锚点钳在视口内。
 * 防遮挡（design 决策 bubble-occlusion-and-stacking）：
 * - above 的 maxWidth 在视口可用宽度之外，再对同排邻座（原点 y 相差 < 0.5 源像素）的中心距取 min，上限 = 中心距 − 2，同排气泡不互盖；
 * - above 气泡盒（锚点左右各 maxWidth/2、锚点上方的 24）若与其他小人的名字标签盒（标签中心两侧各 48、标签顶起高 16 CSS 像素）相交，
 *   锚点上移到最高相交标签顶上方 2 CSS 像素，直到不进入任何名字标签盒；上移后气泡顶越出视口顶边距时改走原侧贴逻辑。
 * others 与 tagAnchors 都不含自己；侧贴与名字标签的宽度口径不变。
 */
function placeBubble(
  centerX: number,
  originY: number,
  camera: CameraFrame,
  k: number,
  view: BubbleView,
  others: readonly BubbleNeighbor[],
  tagAnchors: readonly BubbleAnchor[]
): PlacedBubble {
  const css = (worldX: number, worldY: number): BubbleAnchor => ({ left: (worldX - camera.x) * k, top: (worldY - camera.y) * k })
  const fit = (available: number): number => Math.min(BUBBLE_MAX_WIDTH, Math.max(OVERLAY_MIN_WIDTH, available))
  const lo = SIDE_HALF_CSS
  const hi = Math.max(lo, view.cssH - SIDE_HALF_CSS)
  const top = Math.min(hi, Math.max(lo, (originY - SIDE_HEAD_OFFSET_SRC - camera.y) * k))
  const right = { left: (centerX + STATUS_ICON_PX / 2 + SIDE_GAP_SRC - camera.x) * k, top }
  const left = { left: (centerX - STATUS_ICON_PX / 2 - SIDE_GAP_SRC - camera.x) * k, top }
  const rightAvailable = view.cssW - VIEW_MARGIN_CSS - right.left
  const leftAvailable = left.left - VIEW_MARGIN_CSS
  const useRight = rightAvailable >= leftAvailable
  const beside = (): PlacedBubble => ({ placement: useRight ? 'right' : 'left', anchor: useRight ? right : left, maxWidth: fit(useRight ? rightAvailable : leftAvailable) })
  const above = css(centerX, originY - STATUS_ICON_PX - ICON_GAP_SRC)
  if (above.top < ABOVE_MIN_TOP_CSS) return beside()
  const viewAvailable = 2 * Math.min(above.left - VIEW_MARGIN_CSS, view.cssW - VIEW_MARGIN_CSS - above.left)
  const neighborCaps = others
    .filter((other) => Math.abs(other.originY - originY) < SAME_ROW_EPS_SRC)
    .map((other) => Math.max(0, Math.abs(other.centerX - centerX) * k - NEIGHBOR_GAP_CSS))
  const maxWidth = fit(Math.min(viewAvailable, ...neighborCaps))
  // 每让开一个标签，锚点至少上移 2 CSS 像素，且不会再碰到同一个标签：最多让开 tagAnchors.length 次
  let anchorTop = above.top
  for (let guard = 0; guard <= tagAnchors.length; guard++) {
    const hit = tagAnchors.filter(
      (tag) => Math.abs(tag.left - above.left) < maxWidth / 2 + NAME_TAG_MAX_WIDTH / 2 && tag.top < anchorTop && tag.top + NAME_TAG_HEIGHT_CSS > anchorTop - BUBBLE_HEIGHT_CSS
    )
    if (hit.length === 0) break
    anchorTop = Math.min(...hit.map((tag) => tag.top)) - NEIGHBOR_GAP_CSS
  }
  if (anchorTop - BUBBLE_HEIGHT_CSS < VIEW_MARGIN_CSS) return beside()
  return { placement: 'above', anchor: { left: above.left, top: anchorTop }, maxWidth }
}

/**
 * 算出房间内部当前画面上的名字标签与说话气泡。
 * 只有 level 为 room 且 roomId 命中布局里的房间时生效（楼层、总览、Bot 私聊、无布局均为空）；
 * 选入 cell 落在该房间 interior 内的 Bot（不含 Agent），按 botId 码点序排列，同一 Bot 的名字标签在气泡之前。
 * 坐标换算与热区一致：left = (worldX − camera.x) × scale / dpr。不修改输入，不读写存储或日志。
 */
export function computeSceneBubbles(input: SceneBubbleInput): SceneBubbleOverlay[] {
  const { layout, scene, camera, view } = input
  if (layout === undefined || input.level !== 'room' || input.roomId === null) return []
  const room: RoomBox | undefined = (layout.rooms ?? []).find((box) => box.roomId === input.roomId)
  const interior = room?.interior
  if (room === undefined || interior === undefined) return []
  const frame = input.frame ?? DEFAULT_FRAME
  const k = camera.scale / (view.dpr > 0 ? view.dpr : 1)
  const factOf = scene.model?.factOf
  const seated: Array<{ bot: SceneBot; name: string; centerX: number; originY: number; tag: SceneBubbleOverlay }> = []
  const out: SceneBubbleOverlay[] = []
  for (const bot of scene.bots ?? []) {
    if (bot.floorId !== layout.floorId || bot.cell === null || !inBox(bot.cell, interior)) continue
    // spriteWorldOrigin 按 who.id 在上一拍场景里找同一个 Bot：传它与热区相同的最小形状
    const origin = spriteWorldOrigin(
      { id: bot.botId, floorId: bot.floorId, cell: bot.cell, moving: bot.moving === true, targetCell: bot.targetCell ?? null },
      input.prevScene ?? null,
      input.staticFrames === true,
      input.stepProgress ?? 1,
      frame
    )
    if (origin === null) continue
    const rosterName = typeof factOf?.get === 'function' ? nonEmptyText(factOf.get(bot.botId)?.name) : null
    const name = rosterName ?? (typeof input.fallbackName === 'string' ? input.fallbackName : '')
    const centerX = origin.x + frame.width / 2
    seated.push({
      bot,
      name,
      centerX,
      originY: origin.y,
      tag: {
      kind: 'name-tag',
      botId: bot.botId,
      name,
      text: '',
      textSource: 'none',
      placement: null,
      anchor: { left: (centerX - camera.x) * k, top: (origin.y + frame.height - camera.y) * k },
      maxWidth: NAME_TAG_MAX_WIDTH
      }
    })
  }
  // 先定下房间里每个人的名字标签，再放气泡：气泡要让开的是其他小人的名字标签盒与同排邻座
  for (const seat of seated) {
    const { bot } = seat
    out.push(seat.tag)
    if (!flag(bot.speaking)) continue
    const { text, source } = resolveBubbleText(bot.botId, room.roomId, input.work, input.botTails)
    const others = seated.filter((other) => other.bot.botId !== bot.botId)
    out.push({
      kind: 'bubble',
      botId: bot.botId,
      name: seat.name,
      text,
      textSource: source,
      ...placeBubble(seat.centerX, seat.originY, camera, k, view, others, others.map((other) => other.tag.anchor))
    })
  }
  return out.sort(
    (a, b) => codepointCompare(a.botId, b.botId) || (a.kind === b.kind ? 0 : a.kind === 'name-tag' ? -1 : 1)
  )
}
