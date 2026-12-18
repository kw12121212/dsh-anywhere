/**
 * 玩家化身在建筑内部画面里的绘制（pixel-office-player-avatar，t4）：不传 avatar 时 drawFloor 输出逐字节不变；
 * 传入室内化身时在其格上出现专属造型像素、室外的化身不在室内画面出现；待机取 idle 帧、走动取 walk 帧，
 * 减少动态效果或 quiet 取首帧并直接画在目标格；移动中按进度从上一格插值到目标格。图集与规格取仓库根真实文件。
 */
import { describe, expect, it } from 'vitest'
import { type Atlas, parseAtlas } from '../../main/scene/atlas'
import { avatarAppearance, type Appearance } from '../../main/scene/appearance'
import { buildScene, type Scene } from '../../main/scene/scene'
import { parseSceneSpec, type SceneSpec } from '../../main/scene/spec'
import { TILE_PX, drawFloor, frameCountOf, type AvatarDrawState } from './draw-floor'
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
const framesEqual = (a: PixelBuffer, b: PixelBuffer): boolean => bytes(a).length === bytes(b).length && bytes(a).every((byte, index) => byte === bytes(b)[index])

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
  })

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
  })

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
  })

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
  })
})
