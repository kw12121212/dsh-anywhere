import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  ATLAS_WIDTH,
  EXPECTED_FRAME_COUNT,
  EXPECTED_STATUS_ICON_COUNT,
  EXPECTED_TILE_COUNT,
  FRAME_HEIGHT,
  FRAME_WIDTH,
  REQUIRED_TILE_IDS,
  STATUS_STATES,
  TILE_SIZE
} from '../../../scripts/pixel-atlas.mts'
import {
  AtlasError,
  animForStatus,
  framesOfAnim,
  indexAt,
  parseAtlas,
  readImageIndices,
  resolveRgba,
  statusIcon,
  tileImage,
  type Atlas,
  type PaletteEntry
} from './atlas'
import { loadAtlas, readJson, repoRoot } from './testkit'

const atlas: Atlas = loadAtlas()
const manifest = readJson(`${repoRoot}assets/pixel/generated/frames.json`) as Record<string, unknown>
const atlasBin = new Uint8Array(readFileSync(`${repoRoot}assets/pixel/generated/atlas.bin`))

/** 改坏一份帧清单副本再解析，断言解析拒绝它。 */
function rejectsWith(mutate: (copy: Record<string, unknown>) => void, fragment: string): void {
  const copy = JSON.parse(JSON.stringify(manifest)) as Record<string, unknown>
  mutate(copy)
  expect(() => parseAtlas(copy, atlasBin)).toThrow(AtlasError)
  expect(() => parseAtlas(copy, atlasBin)).toThrow(fragment)
}

describe('parseAtlas 的口径与 scripts/pixel-atlas.mts 一致（pixel-atlas-deterministic-committed）', () => {
  it('画布与小人帧尺寸取自生成脚本的权威常量', () => {
    expect(atlas.canvas.width).toBe(ATLAS_WIDTH)
    expect(atlas.characterFrame.width).toBe(FRAME_WIDTH)
    expect(atlas.characterFrame.height).toBe(FRAME_HEIGHT)
  })

  it('姿态帧的数量与 id 互异都对得上', () => {
    const ids = atlas.frames.map((frame) => frame.id)
    expect(ids.length).toBe(EXPECTED_FRAME_COUNT)
    expect(new Set(ids).size).toBe(EXPECTED_FRAME_COUNT)
  })

  it('瓦片的 id 集合与必需清单逐项相等，图像都是瓦片尺寸', () => {
    const tileIds = atlas.tiles.map((tile) => tile.id)
    expect(tileIds.length).toBe(EXPECTED_TILE_COUNT)
    expect([...tileIds].sort()).toEqual([...REQUIRED_TILE_IDS].sort())
    for (const tileId of REQUIRED_TILE_IDS) {
      const image = tileImage(atlas, tileId)
      expect(image, tileId).not.toBeNull()
      expect([image?.width, image?.height], tileId).toEqual([TILE_SIZE, TILE_SIZE])
    }
  })

  it('状态图标覆盖七个状态且 state 互异，色槽都在调色板里', () => {
    const states = atlas.statusIcons.map((icon) => icon.state)
    expect(states.length).toBe(EXPECTED_STATUS_ICON_COUNT)
    expect([...states].sort()).toEqual([...STATUS_STATES].sort())
    for (const state of STATUS_STATES) {
      const icon = statusIcon(atlas, state)
      expect(icon, state).not.toBeNull()
      expect(atlas.paletteByName.has(icon?.colorSlot ?? ''), state).toBe(true)
    }
    expect(statusIcon(atlas, 'not-a-state')).toBeNull()
  })

  it('状态到动作的映射对七个状态都有姿态帧（states-status-anim-map）', () => {
    for (const state of STATUS_STATES) {
      const anim = animForStatus(atlas, state)
      expect(anim, state).not.toBeNull()
      expect(framesOfAnim(atlas, anim ?? '').length, state).toBeGreaterThan(0)
    }
    expect(animForStatus(atlas, 'not-a-state')).toBeNull()
  })
})

describe('原始位图与帧清单对得上（pixel-clients-read-raw-only）', () => {
  it('atlas.bin 字节数等于画布宽乘高，sha256 与帧清单登记的校验和一致', () => {
    const checksums = manifest.checksums as Record<string, string>
    expect(atlasBin.length).toBe(atlas.canvas.width * atlas.canvas.height)
    const actual = `sha256:${createHash('sha256').update(atlasBin).digest('hex')}`
    expect(actual).toBe(checksums['atlas.bin'])
  })

  it('全部图像条目读出的调色板下标都在调色板范围内，0 为透明', () => {
    expect(atlas.palette[0]?.name).toBe('transparent')
    for (const image of atlas.images.values()) {
      const indices = readImageIndices(atlas, image)
      expect(indices.length, image.id).toBe(image.width * image.height)
      for (const index of indices) expect(index, image.id).toBeLessThan(atlas.palette.length)
    }
  })

  it('调色板下标连续且色槽名互异', () => {
    atlas.palette.forEach((entry, position) => expect(entry.index).toBe(position))
    expect(new Set(atlas.palette.map((entry) => entry.name)).size).toBe(atlas.palette.length)
  })

  it('按调色板解析下标：0 读作透明，其余取对应条目的 rgba，越界读作透明', () => {
    const transparent = { r: 0, g: 0, b: 0, a: 0 }
    expect(resolveRgba(atlas, 0)).toEqual(transparent)
    const first = atlas.palette[1] as PaletteEntry
    expect(resolveRgba(atlas, 1)).toEqual(first.rgba)
    const last = atlas.palette[atlas.palette.length - 1] as PaletteEntry
    expect(resolveRgba(atlas, last.index)).toEqual(last.rgba)
    expect(resolveRgba(atlas, atlas.palette.length)).toEqual(transparent)
    expect(resolveRgba(atlas, -1)).toEqual(transparent)
  })

  it('索引读取越界读作透明', () => {
    const image = tileImage(atlas, 'floor')
    expect(image).not.toBeNull()
    expect(indexAt(atlas, image!, -1, 0)).toBe(0)
    expect(indexAt(atlas, image!, 0, TILE_SIZE)).toBe(0)
    expect(indexAt(atlas, image!, TILE_SIZE - 1, TILE_SIZE - 1)).toBe(readImageIndices(atlas, image!)[TILE_SIZE * TILE_SIZE - 1])
  })
})

describe('帧清单登记了实现没支持的取值时解析拒绝（pixel-manifest-rule-fields-consumed）', () => {
  it('字节数与画布不符', () => {
    expect(() => parseAtlas(manifest, atlasBin.slice(1))).toThrow('应为')
  })

  it('哈希算法不是 fnv1a32', () => {
    const mutate = (copy: Record<string, unknown>): void => {
      const character = copy.character as { derivation: { hash: { algorithm: string } } }
      character.derivation.hash.algorithm = 'fnv1a64'
    }
    rejectsWith(mutate, 'fnv1a32')
  })

  it('维度归约不是 modulo', () => {
    const mutate = (copy: Record<string, unknown>): void => {
      const character = copy.character as { derivation: { dimensions: { hair: { reduce: string } } } }
      character.derivation.dimensions.hair.reduce = 'identity'
    }
    rejectsWith(mutate, 'modulo')
  })

  it('主 Bot 匹配方式不是 id-equals', () => {
    const mutate = (copy: Record<string, unknown>): void => {
      const character = copy.character as { derivation: { mainBot: { match: string } } }
      character.derivation.mainBot.match = 'prefix'
    }
    rejectsWith(mutate, 'id-equals')
  })

  // 玩家化身的固定专属造型（pixel-office-player-avatar）
  it('帧清单登记 derivation.avatar：种子来源 local.avatarSeed、固定 main 服装、不持道具', () => {
    expect(atlas.derivation.avatar).toEqual({ seedFrom: 'local.avatarSeed', outfit: 'main', prop: null })
  })

  it('化身种子来源不是本机 avatarSeed，或服装、道具不在登记的变体里时解析拒绝', () => {
    const seedFrom = (copy: Record<string, unknown>): void => {
      const character = copy.character as { derivation: { avatar: { seedFrom: string } } }
      character.derivation.avatar.seedFrom = 'state.mainBotIds'
    }
    rejectsWith(seedFrom, 'local.avatarSeed')
    const outfit = (copy: Record<string, unknown>): void => {
      const character = copy.character as { derivation: { avatar: { outfit: string } } }
      character.derivation.avatar.outfit = 'cape'
    }
    rejectsWith(outfit, 'avatar.outfit')
    const prop = (copy: Record<string, unknown>): void => {
      const character = copy.character as { derivation: { avatar: { prop: string | null } } }
      character.derivation.avatar.prop = 'sword'
    }
    rejectsWith(prop, 'avatar.prop')
  })

  it('叠层槽位的模板解析出没有登记的图像（pixel-manifest-part-ids-resolvable）', () => {
    const mutate = (copy: Record<string, unknown>): void => {
      const character = copy.character as { layouts: Record<string, { part: string }[]> }
      character.layouts.down[0]!.part = 'part.leg-unknown.{dir}'
    }
    rejectsWith(mutate, 'part.leg-unknown')
  })

  it('叠层模板用了没有登记取值的占位符', () => {
    const mutate = (copy: Record<string, unknown>): void => {
      const character = copy.character as { layouts: Record<string, { part: string }[]> }
      character.layouts.down[0]!.part = 'part.leg.{side}'
    }
    rejectsWith(mutate, '{side}')
  })

  it('状态映射到没有姿态帧的动作', () => {
    const mutate = (copy: Record<string, unknown>): void => {
      const character = copy.character as { derivation: { stateAnims: Record<string, string> } }
      character.derivation.stateAnims.done = 'dance'
    }
    rejectsWith(mutate, 'dance')
  })

  it('姿态帧 id 重复、图像超出位图、色槽不存在', () => {
    const duplicate = (copy: Record<string, unknown>): void => {
      const character = copy.character as { frames: { id: string }[] }
      character.frames[1]!.id = character.frames[0]!.id
    }
    rejectsWith(duplicate, '重复')
    const overflow = (copy: Record<string, unknown>): void => {
      const images = copy.images as Record<string, { offset: number }>
      images['tile.floor']!.offset = atlasBin.length
    }
    rejectsWith(overflow, '超出原始位图范围')
    const slot = (copy: Record<string, unknown>): void => {
      const icons = copy.statusIcons as { colorSlot: string }[]
      icons[0]!.colorSlot = 'status.unknown'
    }
    rejectsWith(slot, 'status.unknown')
  })
})
