/**
 * 玩家化身在建筑内部画面里的绘制（pixel-office-player-avatar，t4）：不传 avatar 时 drawFloor 输出逐字节不变；
 * 传入室内化身时在其格上出现专属造型像素、室外的化身不在室内画面出现；待机取 idle 帧、走动取 walk 帧，
 * 减少动态效果或 quiet 取首帧并直接画在目标格；移动中按进度从上一格插值到目标格。图集与规格取仓库根真实文件。
 */
import { describe, expect, it } from 'vitest'
import { type Atlas, parseAtlas, readImageIndices, tileImage } from '../../main/scene/atlas'
import { avatarAppearance, type Appearance } from '../../main/scene/appearance'
import { buildScene, type Scene } from '../../main/scene/scene'
import { parseSceneSpec, type SceneSpec } from '../../main/scene/spec'
import { avatarFacingOverride, TILE_PX, drawFloor, firstFrame, frameCountOf, selectFrame, type AvatarDrawState } from './draw-floor'
import { doneEffectFor } from './done-effect'
import { roomFriendshipDecorations } from './town-friendship'
import type { PixelBuffer, Rgba } from './blit'

/** 渲染层 tsconfig 不带 node 类型，也不引用 main 侧的夹具工具：经非字面量的动态 import 读仓库根文件。 */
async function loadRepo(): Promise<{ spec: SceneSpec; atlas: Atlas }> {
  const fs = (await import('node:fs' as string)) as { readFileSync(path: URL): Uint8Array }
  const root = new URL('../../../', import.meta.url)
  const text = (path: string): string => new TextDecoder().decode(fs.readFileSync(new URL(path, root)))
  return { spec: parseSceneSpec(text('testdata/pixel-office/scene-spec.json')), atlas: parseAtlas(JSON.parse(text('assets/pixel/generated/frames.json')) as unknown, fs.readFileSync(new URL('assets/pixel/generated/atlas.bin', root))) }
}
const { spec, atlas } = await loadRepo()
const BACKGROUND: Rgba = { r: 6, g: 7, b: 15, a: 255 }
type FloorView = Parameters<typeof drawFloor>[0]['view']

/** 一栋建筑、一名成员加一名开放 Bot 的首帧场景（化身画在建筑内部画面里）。 */
function makeScene(): Scene {
  const state = {
    mainBotIds: [],
    sections: [{ id: 'sec-alpha', name: '研发' }],
    rooms: [{ id: 'room-1', name: '平台组', members: ['bot-a'], sectionId: 'sec-alpha', sessionId: 'room-1' }],
    bots: [
      { id: 'bot-a', name: 'Bot a', sectionId: null, sessionId: 'bot-a', role: '工程师' },
      { id: 'bot-o1', name: 'Bot o1', sectionId: null, sessionId: 'bot-o1', role: '工程师' }
    ],
    agents: []
  }
  return buildScene(spec, atlas, state, null, null, 0)
}
const scene = makeScene()
const floorId = scene.layouts.keys().next().value as string
const layout = scene.layouts.get(floorId)!
const room = layout.rooms[0]!
// 只渲染建筑周围的一小块视口（化身帧比一格高，上方多留 32px）：画面小，比对快。
const floorView: FloorView = { width: 8 * TILE_PX, height: 10 * TILE_PX, scrollX: room.x * TILE_PX - TILE_PX, scrollY: room.y * TILE_PX - 32, scale: 1 }
const appearance: Appearance = avatarAppearance(atlas, 'pixel-avatar')
/** 室内中间一格：不在工位列上，也不与家具重叠。 */
const inside = { x: room.interior.x + 2, y: room.interior.y + room.interior.height - 2 }
const outside = { x: layout.openArea.x + 1, y: layout.openArea.y + 1 }

const avatar = (extra: Partial<AvatarDrawState> = {}): AvatarDrawState => ({ cell: inside, prevCell: null, facing: 'down', moving: false, roomId: room.roomId, appearance, ...extra })
const render = (extra: Partial<Parameters<typeof drawFloor>[0]> = {}): PixelBuffer => drawFloor({ scene, floorId, atlas, view: floorView, background: BACKGROUND, ...extra })
const bytes = (buffer: PixelBuffer): Uint8Array => new Uint8Array(buffer.data)
const framesEqual = (a: PixelBuffer, b: PixelBuffer): boolean => {
  const x = bytes(a)
  const y = bytes(b)
  return x.length === y.length && x.every((byte, index) => byte === y[index])
}

/** 两幅画面的差异像素数，以及差异是否都落在某个格上小人帧的矩形里（32×48，脚底对齐格底边）。 */
function diff(a: PixelBuffer, b: PixelBuffer, cell: { x: number; y: number } = inside): { changed: number; insideFrame: boolean } {
  const { scrollX, scrollY } = floorView
  let changed = 0
  let insideFrame = true
  const frameX = cell === undefined ? 0 : cell.x * TILE_PX - ((32 - TILE_PX) / 2 | 0)
  const frameY = cell === undefined ? 0 : (cell.y + 1) * TILE_PX - 48
  for (let y = 0; y < a.height; y++) {
    for (let x = 0; x < a.width; x++) {
      const o = (y * a.width + x) * 4
      if (a.data[o] === b.data[o] && a.data[o + 1] === b.data[o + 1] && a.data[o + 2] === b.data[o + 2] && a.data[o + 3] === b.data[o + 3]) continue
      changed += 1
      // 缓冲坐标换回世界坐标再比对帧矩形
      const worldX = x + scrollX
      const worldY = y + scrollY
      if (worldX < frameX || worldX >= frameX + 32 || worldY < frameY || worldY >= frameY + 48) insideFrame = false
    }
  }
  return { changed, insideFrame }
}

describe('drawFloor 的玩家化身（pixel-office-player-avatar）', () => {
  it('不传 avatar 或传 null 时输出逐字节不变', () => {
    const baseline = render()
    expect(framesEqual(render({ avatar: null }), baseline)).toBe(true)
    expect(framesEqual(render({ avatar: undefined }), baseline)).toBe(true)
  }, 60_000)

  it('传入室内化身：像素只在该格的小人帧矩形里变化，且数量可观（专属造型确实画出来了）；室外的化身不在室内画面出现', () => {
    const baseline = render()
    const drawn = render({ avatar: avatar() })
    const { changed, insideFrame } = diff(drawn, baseline, inside)
    expect(changed).toBeGreaterThan(40)
    expect(insideFrame, '化身像素不伸进别的格的帧矩形').toBe(true)
    // 对照：把化身放到同房间的另一格，差异矩形跟着走
    const otherCell = { x: inside.x + 1, y: inside.y }
    const elsewhere = diff(render({ avatar: avatar({ cell: otherCell }) }), baseline, otherCell)
    expect(elsewhere.changed).toBeGreaterThan(40)
    expect(elsewhere.insideFrame).toBe(true)
    // 室外（roomId 为 null）的化身：建筑内部一笔不画
    expect(framesEqual(render({ avatar: avatar({ cell: outside, roomId: null }) }), baseline)).toBe(true)
    // 专属造型：同一种子的外观只取决于种子，换种子画面可以不同（发型/肤色/体型走同一套哈希派生）
    const otherLook = render({ avatar: avatar({ appearance: avatarAppearance(atlas, 'another-seed') }) })
    expect(framesEqual(otherLook, drawn)).toBe(false)
  }, 60_000)

  it('待机取 idle 帧；走动取 walk 帧（随动画相位轮转，迈步帧与站立帧不同）；减少动态效果或 quiet 取首帧并直接画在目标格、不插值', () => {
    const idle = render({ avatar: avatar() })
    const walking = render({ avatar: avatar({ moving: true }) })
    const walkingNext = render({ avatar: avatar({ moving: true }), animPhase: 1 })
    const idleNext = render({ avatar: avatar(), animPhase: 1 })
    // walk 的第 0 帧是站立姿势，与 idle 第 0 帧相同；walk 第 1 帧是迈步帧，与站立帧和待机首帧都不同；idle 第 1 帧是待机轮换帧
    expect(framesEqual(walking, idle)).toBe(true)
    expect(framesEqual(walkingNext, walking)).toBe(false)
    expect(framesEqual(walkingNext, idle)).toBe(false)
    expect(framesEqual(idleNext, idle)).toBe(false)
    // 静态态：moving 不再取 walk，而是 idle 首帧，画面与待机完全一致
    expect(framesEqual(render({ avatar: avatar({ moving: true }), reducedMotion: true }), idle)).toBe(true)
    expect(framesEqual(render({ avatar: avatar({ moving: true }), quiet: true }), idle)).toBe(true)
    // 朝向：帧清单的 idle 只有部分朝向，缺的朝向回退 down 首帧（待机 up 与 down 同画面）；walk 四向齐全，走动 up 与 down 不同
    expect(frameCountOf(atlas, 'idle', 'up')).toBe(0)
    expect(render({ avatar: avatar({ facing: 'up' }) }).data.every((byte, index) => byte === idle.data[index])).toBe(true)
    expect(framesEqual(render({ avatar: avatar({ facing: 'up', moving: true }) }), walking)).toBe(false)
  }, 60_000)

  it('移动中按进度从上一格插值到目标格：进度 0 等于画在上一格、进度 1 等于画在目标格，中间态与两端都不同', () => {
    const from = { x: inside.x, y: inside.y - 1 }
    const atFrom = render({ avatar: avatar({ cell: from }) })
    const atTo = render({ avatar: avatar({ cell: inside }) })
    expect(framesEqual(atFrom, atTo), '两个不同格的待机画面不同').toBe(false)
    // 进度 0：落点在上一格（walk 第 0 帧是站立姿势，与画在上一格的待机相同）
    expect(framesEqual(render({ avatar: avatar({ moving: true, prevCell: from }), stepProgress: 0 }), render({ avatar: avatar({ cell: from, moving: true }) }))).toBe(true)
    expect(framesEqual(render({ avatar: avatar({ moving: true, prevCell: from }), stepProgress: 0 }), atFrom)).toBe(true)
    expect(framesEqual(render({ avatar: avatar({ moving: true, prevCell: from }), stepProgress: 1 }), render({ avatar: avatar({ moving: true }) }))).toBe(true)
    const midway = render({ avatar: avatar({ moving: true, prevCell: from }), stepProgress: 0.5 })
    expect(framesEqual(midway, render({ avatar: avatar({ moving: true, prevCell: from }), stepProgress: 0 }))).toBe(false)
    expect(framesEqual(midway, render({ avatar: avatar({ moving: true, prevCell: from }), stepProgress: 1 }))).toBe(false)
    expect(framesEqual(midway, atFrom), '中间态不在上一格').toBe(false)
    expect(framesEqual(midway, atTo), '中间态不在目标格').toBe(false)
    // 静态态不插值：直接画在目标格
    expect(framesEqual(render({ avatar: avatar({ moving: true, prevCell: from }), stepProgress: 0.5, reducedMotion: true }), render({ avatar: avatar() }))).toBe(true)
  }, 60_000)
})

describe('drawFloor 的村民互动（electron-office-actor-interaction）：举手帧、化身同房间举手朝向覆盖与完成动效', () => {
  type Bot = Scene['bots'][number]
  const seat = scene.bots[0]!.cell as { x: number; y: number }
  const patchBot = (botId: string, patch: Partial<Bot>): Scene => ({ ...scene, bots: scene.bots.map((b) => (b.botId === botId ? { ...b, ...patch } : b)) })
  interface Rect {
    readonly x: number
    readonly y: number
    readonly width: number
    readonly height: number
  }
  /** 小人帧原点（32×48，脚底对齐格底边）在缓冲里的坐标。 */
  const frameOrigin = (cell: { x: number; y: number }): { x: number; y: number } => ({ x: cell.x * TILE_PX - 8 - floorView.scrollX, y: (cell.y + 1) * TILE_PX - 48 - floorView.scrollY })
  /** 某格小人帧连同头顶 16 源像素图标带的缓冲矩形。 */
  const zoneOf = (cell: { x: number; y: number }): Rect => ({ ...frameOrigin(cell), width: 32, height: 64 })
  const inRect = (x: number, y: number, rect: Rect): boolean => x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height
  /** 两幅缓冲在矩形内不同的像素数。 */
  const rectDiff = (a: PixelBuffer, b: PixelBuffer, rect: Rect): number => {
    let count = 0
    for (let y = rect.y; y < rect.y + rect.height; y++) {
      for (let x = rect.x; x < rect.x + rect.width; x++) {
        const o = (y * a.width + x) * 4
        if (a.data[o] !== b.data[o] || a.data[o + 1] !== b.data[o + 1] || a.data[o + 2] !== b.data[o + 2] || a.data[o + 3] !== b.data[o + 3]) count++
      }
    }
    return count
  }
  /** 两幅缓冲在给定矩形之外不同的像素数。 */
  const diffOutside = (a: PixelBuffer, b: PixelBuffer, rects: readonly Rect[]): number => {
    let count = 0
    for (let y = 0; y < a.height; y++) {
      for (let x = 0; x < a.width; x++) {
        const o = (y * a.width + x) * 4
        if (a.data[o] === b.data[o] && a.data[o + 1] === b.data[o + 1] && a.data[o + 2] === b.data[o + 2] && a.data[o + 3] === b.data[o + 3]) continue
        if (!rects.some((rect) => inRect(x, y, rect))) count++
      }
    }
    return count
  }

  it('举手帧四个方向各 2 帧：朝左取 raise-left-0、raise-left-1 且不翻转，朝右取 raise-right-0、raise-right-1 且翻转，朝上、朝下各取本向帧', () => {
    const left = [selectFrame(atlas, 'raise', 'left', 0), selectFrame(atlas, 'raise', 'left', 1)]
    expect(left.map((frame) => frame?.id)).toEqual(['raise-left-0', 'raise-left-1'])
    expect(left.every((frame) => frame?.flip === false && frame?.dir === 'left' && frame?.resolvedDir === 'left')).toBe(true)
    const right = [selectFrame(atlas, 'raise', 'right', 0), selectFrame(atlas, 'raise', 'right', 1)]
    expect(right.map((frame) => frame?.id)).toEqual(['raise-right-0', 'raise-right-1'])
    expect(right.every((frame) => frame?.flip === true && frame?.dir === 'right' && frame?.resolvedDir === 'left')).toBe(true)
    expect([selectFrame(atlas, 'raise', 'up', 0)?.id, selectFrame(atlas, 'raise', 'up', 1)?.id]).toEqual(['raise-up-0', 'raise-up-1'])
    expect([selectFrame(atlas, 'raise', 'down', 0)?.id, selectFrame(atlas, 'raise', 'down', 1)?.id]).toEqual(['raise-0', 'raise-1'])
    for (const facing of ['up', 'right', 'down', 'left']) expect(frameCountOf(atlas, 'raise', facing), facing).toBe(2)
  }, 60_000)

  it('朝左行走只取左帧、不混入翻转的右帧：4 帧全部不翻转；朝右 4 帧全部翻转；待机只有朝下的帧，别的朝向回退到朝下首帧', () => {
    expect(frameCountOf(atlas, 'walk', 'left')).toBe(4)
    const left = [0, 1, 2, 3].map((index) => selectFrame(atlas, 'walk', 'left', index))
    expect(left.every((frame) => frame?.dir === 'left' && frame?.flip === false)).toBe(true)
    expect(left.map((frame) => frame?.id)).toEqual(['walk-left-0', 'walk-left-1', 'walk-left-2', 'walk-left-3'])
    expect(frameCountOf(atlas, 'walk', 'right')).toBe(4)
    expect([0, 1, 2, 3].map((index) => selectFrame(atlas, 'walk', 'right', index)).every((frame) => frame?.dir === 'right' && frame?.flip === true)).toBe(true)
    for (const facing of ['left', 'right', 'up']) {
      expect(frameCountOf(atlas, 'idle', facing), facing).toBe(0)
      expect(firstFrame(atlas, 'idle', facing), facing).toBeNull()
    }
    expect(firstFrame(atlas, 'idle', 'down')?.id).toBe('idle-0')
  }, 60_000)

  it('avatarFacingOverride：只在化身与举手的 Bot 同房间、同楼层且不同格时给出朝向，同格、不同房间、不同状态或没有化身时为 null', () => {
    const waiting = patchBot('bot-a', { status: 'waiting' })
    const bot = waiting.bots[0]!
    const avatarAt = (cell: { x: number; y: number }, roomId: string | null = room.roomId): AvatarDrawState => ({ cell, prevCell: null, facing: 'down', moving: false, roomId, appearance })
    expect(avatarFacingOverride(bot, avatarAt({ x: seat.x + 3, y: seat.y + 3 }), floorId)).toBe('right')
    expect(avatarFacingOverride(bot, avatarAt({ x: seat.x, y: seat.y + 3 }), floorId)).toBe('down')
    expect(avatarFacingOverride(bot, avatarAt(seat), floorId)).toBeNull()
    expect(avatarFacingOverride(bot, avatarAt({ x: seat.x + 3, y: seat.y + 3 }, 'room-elsewhere'), floorId)).toBeNull()
    expect(avatarFacingOverride(bot, avatarAt({ x: seat.x + 3, y: seat.y + 3 }, null), floorId)).toBeNull()
    expect(avatarFacingOverride(bot, null, floorId)).toBeNull()
    expect(avatarFacingOverride(bot, avatarAt({ x: seat.x + 3, y: seat.y + 3 }), 'another-floor')).toBeNull()
    expect(avatarFacingOverride(patchBot('bot-a', { status: 'working' }).bots[0]!, avatarAt({ x: seat.x + 3, y: seat.y + 3 }), floorId)).toBeNull()
    expect(avatarFacingOverride({ ...bot, cell: null }, avatarAt({ x: seat.x + 3, y: seat.y + 3 }), floorId)).toBeNull()
  }, 60_000)

  it('建筑内部里举手的 Bot 面向同房间的化身：像素与「场景 facing 朝向化身」的画面一致；不同房间或不是 waiting 时不覆盖；小镇全景不在此层', () => {
    const waiting = patchBot('bot-a', { status: 'waiting', facing: 'down' })
    // 化身在工位右下方 3 格：两轴绝对值相等取水平轴，举手的小人面向 right；两帧水平不重叠
    const farCell = { x: seat.x + 3, y: seat.y + 3 }
    const avatarNear: AvatarDrawState = { cell: farCell, prevCell: null, facing: 'down', moving: false, roomId: room.roomId, appearance }
    const drawn = render({ scene: waiting, avatar: avatarNear })
    const referenceRight = render({ scene: patchBot('bot-a', { status: 'waiting', facing: 'right' }) })
    const referenceDown = render({ scene: waiting })
    const botZone = zoneOf(seat)
    expect(rectDiff(drawn, referenceRight, botZone), '举手小人的帧与图标带同「面向 right」的画面逐像素一致').toBe(0)
    expect(rectDiff(drawn, referenceDown, botZone), '面向化身后与场景 facing 的画面不同').toBeGreaterThan(0)
    expect(rectDiff(drawn, referenceRight, zoneOf(farCell)), '化身确实画进了画面').toBeGreaterThan(0)
    // 对照：化身在别的房间、或 Bot 不是 waiting 时不覆盖
    const elsewhere: AvatarDrawState = { ...avatarNear, roomId: 'room-elsewhere' }
    expect(rectDiff(render({ scene: waiting, avatar: elsewhere }), referenceDown, botZone)).toBe(0)
    const working = patchBot('bot-a', { status: 'working', facing: 'down' })
    expect(rectDiff(render({ scene: working, avatar: avatarNear }), render({ scene: working }), botZone)).toBe(0)
  }, 60_000)

  it('完成动效：正常动效下打勾图标按完成年龄上下跳动、四周四粒 2×2 的 status.done 色粒子随年龄向外散开；减少动态效果或 quiet 只画静态图标', () => {
    const doneIcon = atlas.statusIcons.find((icon) => icon.state === 'done')!
    const doneImage = atlas.images.get(doneIcon.image)!
    const doneColour = atlas.paletteByName.get('status.done')!.rgba
    const doneAt = (tick: number): Scene => ({ ...patchBot('bot-a', { status: 'done', doneSeen: new Map([['d-1', 0]]) }), tick })
    const origin = frameOrigin(seat)
    const iconRect = (iconDy: number): Rect => ({ x: origin.x + ((32 - doneImage.width) / 2 | 0), y: origin.y - doneImage.height + iconDy, width: doneImage.width, height: doneImage.height })
    const particleRects = (tick: number): Rect[] =>
      doneEffectFor({ status: 'done', doneSeen: new Map([['d-1', 0]]) }, tick, 32, 48, doneImage.width, doneImage.height)!.particles.map((particle) => ({ x: origin.x + particle.x, y: origin.y + particle.y, width: 2, height: 2 }))
    const pixelIs = (buffer: PixelBuffer, x: number, y: number, colour: Rgba): boolean => {
      const o = (y * buffer.width + x) * 4
      return buffer.data[o] === colour.r && buffer.data[o + 1] === colour.g && buffer.data[o + 2] === colour.b && buffer.data[o + 3] === colour.a
    }
    const baseline = render()
    // 无动效的完成态（减少动态效果）：同一个 done 姿态帧，只画原位的静态打勾图标
    const staticDone = render({ scene: doneAt(1), reducedMotion: true })
    // 完成年龄 0：图标不偏移，相对无动效的完成态只多出四粒 2×2 的 status.done 色粒子
    const age0 = render({ scene: doneAt(0) })
    const particles0 = particleRects(0)
    expect(diffOutside(age0, staticDone, particles0)).toBe(0)
    for (const rect of particles0) {
      expect(rectDiff(age0, staticDone, rect), '一粒粒子是 2×2 共 4 个像素').toBe(4)
      for (let y = rect.y; y < rect.y + 2; y++) for (let x = rect.x; x < rect.x + 2; x++) expect(pixelIs(age0, x, y, doneColour), `粒子像素 (${x},${y})`).toBe(true)
    }
    // 完成年龄 1：图标上移 2 源像素，粒子外移到距图标 5 源像素
    const age1 = render({ scene: doneAt(1) })
    const particles1 = particleRects(1)
    expect(diffOutside(age1, staticDone, [iconRect(0), iconRect(-2), ...particles1])).toBe(0)
    for (const rect of particles1) {
      expect(rectDiff(age1, staticDone, rect)).toBe(4)
      for (let y = rect.y; y < rect.y + 2; y++) for (let x = rect.x; x < rect.x + 2; x++) expect(pixelIs(age1, x, y, doneColour), `粒子像素 (${x},${y})`).toBe(true)
    }
    // 粒子随图标一起跳动并相对图标中心向外散开（距图标 3 加年龄乘 2 源像素）：扣掉各自的图标偏移后，年龄 1 的粒子更远离中心
    expect(particles1[0]!.x).toBeLessThan(particles0[0]!.x)
    expect(particles1[0]!.y - -2).toBeLessThan(particles0[0]!.y - 0)
    expect(particles1[3]!.x).toBeGreaterThan(particles0[3]!.x)
    expect(particles1[3]!.y - -2).toBeGreaterThan(particles0[3]!.y - 0)
    // 图标整体上移 2 源像素：上移后的图标矩形里每个像素与年龄 0 的图标对应像素相同
    const moved = iconRect(-2)
    const still = iconRect(0)
    for (let y = 0; y < moved.height; y++) {
      for (let x = 0; x < moved.width; x++) {
        const at = ((moved.y + y) * age1.width + moved.x + x) * 4
        const from = ((still.y + y) * age0.width + still.x + x) * 4
        expect([age1.data[at], age1.data[at + 1], age1.data[at + 2], age1.data[at + 3]], `上移后的图标像素 (${x},${y})`).toEqual([age0.data[from], age0.data[from + 1], age0.data[from + 2], age0.data[from + 3]])
      }
    }
    // 静态态（减少动态效果或 quiet）：没有跳动也没有粒子——粒子所在的位置与静态的空闲小人画面逐像素相同
    const staticBaseline = render({ reducedMotion: true })
    const quietDone = render({ scene: doneAt(1), quiet: true })
    expect(quietDone.data.every((byte, index) => byte === staticDone.data[index])).toBe(true)
    for (const rect of [...particles0, ...particles1]) expect(rectDiff(staticDone, staticBaseline, rect), '静态态不画粒子').toBe(0)
    // 没有完成态 Bot 时输出不变：状态不是 done 的同一个小人画面与基线逐字节一致
    const settled = render({ scene: patchBot('bot-a', { doneSeen: new Map([['d-1', 0]]) }) })
    expect(settled.data.every((byte, index) => byte === baseline.data[index])).toBe(true)
  }, 60_000)
})

describe('drawFloor 的好感装饰（pixel-town-friendship）', () => {
  const seat = room.seats[0]!
  const ten = new Map([[seat.botId, 10]])
  const four = new Map([[seat.botId, 4]])
  /** 缓冲里格 (gx, gy) 的像素必须逐像素等于瓦片的不透明像素（装饰画在家具之上）。 */
  const tilePixels = (buffer: PixelBuffer, tileId: string, gx: number, gy: number): void => {
    const image = tileImage(atlas, tileId)
    if (image === null) throw new Error(`图集缺瓦片 ${tileId}`)
    const indices = readImageIndices(atlas, image)
    for (let ty = 0; ty < 16; ty++) {
      for (let tx = 0; tx < 16; tx++) {
        const want = atlas.palette[indices[ty * 16 + tx] as number]?.rgba
        if (want === undefined || want.a === 0) continue
        const o = ((gy * TILE_PX + ty - floorView.scrollY) * buffer.width + gx * TILE_PX + tx - floorView.scrollX) * 4
        expect([buffer.data[o], buffer.data[o + 1], buffer.data[o + 2]], `${tileId} @${gx},${gy} +${tx},${ty}`).toEqual([want.r, want.g, want.b])
      }
    }
  }
  /** 两幅画面有差异像素的格（去重、排序）。 */
  const diffCells = (a: PixelBuffer, b: PixelBuffer): string[] => {
    const cells = new Set<string>()
    for (let y = 0; y < a.height; y++) for (let x = 0; x < a.width; x++) {
      const o = (y * a.width + x) * 4
      if (a.data[o] !== b.data[o] || a.data[o + 1] !== b.data[o + 1] || a.data[o + 2] !== b.data[o + 2] || a.data[o + 3] !== b.data[o + 3]) cells.add(`${Math.floor((x + floorView.scrollX) / TILE_PX)},${Math.floor((y + floorView.scrollY) / TILE_PX)}`)
    }
    return [...cells].sort()
  }
  const cellsKey = (items: readonly { x: number; y: number }[]): string[] => items.map((item) => `${item.x},${item.y}`).sort()

  it('不传 friendship、传 undefined / null / 空表 / 0 心：与基线逐字节相同', () => {
    const base = render()
    for (const extra of [{}, { friendship: undefined }, { friendship: null }, { friendship: new Map() }, { friendship: new Map([[seat.botId, 0]]) }]) {
      expect(framesEqual(base, render(extra as never)), JSON.stringify([...(extra.friendship as Map<string, number> | undefined)?.entries() ?? []])).toBe(true)
    }
  }, 60_000)

  it('10 心：家的工位旁五片装饰按固定偏移画出（每格像素等于瓦片不透明像素），差异只落在装饰格；4 心只画盆栽与相框；都不画到房间外', () => {
    const base = render()
    const full = render({ friendship: ten })
    expect(framesEqual(base, full)).toBe(false)
    const expected = roomFriendshipDecorations(room, ten)
    expect(expected.map((item) => item.tile)).toEqual(['friend-plant', 'friend-frame', 'friend-lamp', 'friend-trophy', 'friend-rug'])
    // 地毯在工位本格、画在坐着的村民帧之下（村民帧透明处露出地毯），像素在下面「Bot 不在家」用例里核对
    for (const item of expected) if (item.tile !== 'friend-rug') tilePixels(full, item.tile, item.x, item.y)
    expect(diffCells(base, full)).toEqual(cellsKey(expected))
    for (const item of expected) expect(item.x >= room.interior.x && item.x < room.interior.x + room.interior.width && item.y >= room.interior.y && item.y < room.interior.y + room.interior.height, `${item.tile} 在房间内`).toBe(true)
    const partial = render({ friendship: four })
    expect(diffCells(base, partial)).toEqual(cellsKey(roomFriendshipDecorations(room, four)))
    expect(roomFriendshipDecorations(room, four).map((item) => item.tile)).toEqual(['friend-plant', 'friend-frame'])
  }, 60_000)

  it('Bot 被委派到别的楼层、不在本房间的 scene.bots 里，装饰仍画在家的工位旁；只给 Agent / 非本房间工位的 Bot 心数时不画', () => {
    const away = { ...scene, bots: scene.bots.map((bot) => (bot.botId === seat.botId ? { ...bot, floorId: 'elsewhere', cell: null } : bot)) } as Scene
    const baseAway = drawFloor({ scene: away, floorId, atlas, view: floorView, background: BACKGROUND })
    const awayWithHearts = drawFloor({ scene: away, floorId, atlas, view: floorView, background: BACKGROUND, friendship: ten })
    expect(framesEqual(baseAway, awayWithHearts)).toBe(false)
    for (const item of roomFriendshipDecorations(room, ten)) tilePixels(awayWithHearts, item.tile, item.x, item.y)
    expect(diffCells(baseAway, awayWithHearts)).toEqual(cellsKey(roomFriendshipDecorations(room, ten)))
    expect(framesEqual(render(), render({ friendship: new Map([['agent-dsh', 10], ['not-a-seat', 10]]) }))).toBe(true)
  }, 60_000)

  it('装饰不改布局与格子：绘制前后 layout 的格子种类、座位与可走格一致', () => {
    const before = [...layout.cells]
    render({ friendship: ten })
    expect([...layout.cells]).toEqual(before)
    expect(room.seats).toEqual([seat])
    expect(roomFriendshipDecorations(room, ten).every((item) => item.x !== seat.x || item.y !== seat.y || item.tile === 'friend-rug')).toBe(true) // 工位本格只允许地毯
  }, 60_000)
})
