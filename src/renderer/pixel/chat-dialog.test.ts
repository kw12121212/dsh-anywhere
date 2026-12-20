// chat-dialog 纯逻辑单测（electron-office-fullscreen-scene t1）：对话框目标判定、快捷键正例与既有键位不冲突、
// 收起偏好的读写与各种静默回退、头像来源解析，以及像素小人头部裁剪——裁剪区由帧清单的头/发/帽槽位几何算出，
// 并包含全部非透明头/发/帽像素。不写场景数据；真实图集经动态 import 从仓库根读入。
import { describe, expect, it } from 'vitest'
import type { Appearance } from '../../main/scene/appearance'
import { type Atlas, type AtlasImage, type LayoutSlot, parseAtlas } from '../../main/scene/atlas'
import { firstFrame, resolvePart } from './draw-floor'
import {
  CHAT_DIALOG_PREFS_KEY,
  type ChatDialogPrefs,
  type DialogStorage,
  DIALOG_SHORTCUT_LABEL,
  HEAD_CROP_SIZE,
  avatarKeyOf,
  clearChatDialogCollapsed,
  composeCharacterIndices,
  cropHeadPixels,
  dialogTargetFor,
  headCropRect,
  imageFromAvatarResponse,
  isAvatarImage,
  isChatDialogCollapsed,
  isDialogShortcut,
  readChatDialogPrefs,
  resolveAvatarSource,
  setChatDialogCollapsed,
  withChatDialogCollapsed,
  withoutChatDialogCollapsed,
  writeChatDialogPrefs
} from './chat-dialog'

/** 与 town.test.ts 同款：经非字面量的动态 import 读仓库根的真实图集（渲染层 tsconfig 不带 node 类型，也不 import main 侧的 testkit）。 */
async function loadAtlasFixture(): Promise<Atlas> {
  const fs = (await import('node:fs' as string)) as { readFileSync(path: URL): Uint8Array }
  const root = new URL('../../../', import.meta.url)
  const text = (path: string): string => new TextDecoder().decode(fs.readFileSync(new URL(path, root)))
  return parseAtlas(JSON.parse(text('assets/pixel/generated/frames.json')) as unknown, fs.readFileSync(new URL('assets/pixel/generated/atlas.bin', root)))
}

const atlas = await loadAtlasFixture()

/** 内存存储：记录写入次数，用来断言「状态没变不写」「清空后删键」。 */
function memoryStorage(initial: Record<string, string> = {}): DialogStorage & { data: Map<string, string>; writes: number; removed: string[] } {
  const data = new Map(Object.entries(initial))
  const store = {
    data,
    writes: 0,
    removed: [] as string[],
    getItem: (key: string): string | null => data.get(key) ?? null,
    setItem: (key: string, value: string): void => {
      store.writes += 1
      data.set(key, value)
    },
    removeItem: (key: string): void => {
      store.writes += 1
      store.removed.push(key)
      data.delete(key)
    }
  }
  return store
}

/** 一访问就抛错的存储（隐私模式、配额、被禁用）。 */
function throwingStorage(): DialogStorage {
  return {
    getItem: () => {
      throw new Error('Storage denied')
    },
    setItem: () => {
      throw new Error('Storage denied')
    }
  }
}

function event(over: Partial<Parameters<typeof isDialogShortcut>[0]> = {}): Parameters<typeof isDialogShortcut>[0] {
  return { key: 'd', shiftKey: true, altKey: false, ctrlKey: false, metaKey: false, ...over }
}

describe('dialogTargetFor', () => {
  it('小镇全景没有对话框目标（即使带 roomId）', () => {
    expect(dialogTargetFor({ level: 'overview', roomId: null })).toBeNull()
    expect(dialogTargetFor({ level: 'overview', roomId: 'room-1' })).toBeNull()
  })

  it('room 级：目标是已知建筑为群聊，否则按 Bot 私聊', () => {
    expect(dialogTargetFor({ level: 'room', roomId: 'room-1' }, { id: 'room-1' })).toEqual({ kind: 'room', id: 'room-1' })
    expect(dialogTargetFor({ level: 'room', roomId: 'bot-1' })).toEqual({ kind: 'bot', id: 'bot-1' })
    expect(dialogTargetFor({ level: 'room', roomId: 'bot-1' }, null)).toEqual({ kind: 'bot', id: 'bot-1' })
    // 传入的建筑与当前目标不是同一个：不能当成群聊
    expect(dialogTargetFor({ level: 'room', roomId: 'room-1' }, { id: 'room-2' })).toEqual({ kind: 'bot', id: 'room-1' })
    expect(dialogTargetFor({ level: 'room', roomId: null })).toBeNull()
  })
})

describe('isDialogShortcut（Ctrl/Cmd+Shift+D）', () => {
  it('常量：可读写法与偏好键', () => {
    expect(DIALOG_SHORTCUT_LABEL).toBe('Ctrl/Cmd+Shift+D')
    expect(CHAT_DIALOG_PREFS_KEY).toBe('dsh.pixel.chat.dialog.collapsed')
  })

  it('正例：macOS 按 metaKey，其余平台按 ctrlKey；大写 D 同样命中', () => {
    expect(isDialogShortcut(event({ metaKey: true }), 'darwin')).toBe(true)
    expect(isDialogShortcut(event({ key: 'D', metaKey: true }), 'darwin')).toBe(true)
    expect(isDialogShortcut(event({ ctrlKey: true }), 'linux')).toBe(true)
    expect(isDialogShortcut(event({ ctrlKey: true }), 'win32')).toBe(true)
  })

  it('修饰键不对不命中：平台修饰键互换、两个修饰键同按、缺 shift、带 alt、按住重复', () => {
    expect(isDialogShortcut(event({ ctrlKey: true }), 'darwin')).toBe(false)
    expect(isDialogShortcut(event({ metaKey: true }), 'linux')).toBe(false)
    expect(isDialogShortcut(event({ metaKey: true, ctrlKey: true }), 'darwin')).toBe(false)
    expect(isDialogShortcut(event({ shiftKey: false, ctrlKey: true }), 'linux')).toBe(false)
    expect(isDialogShortcut(event({ altKey: true, ctrlKey: true }), 'linux')).toBe(false)
    expect(isDialogShortcut(event({ ctrlKey: true, repeat: true }), 'linux')).toBe(false)
    expect(isDialogShortcut(event(), 'linux')).toBe(false)
  })

  it('与既有像素快捷键 K / 1 / Shift+B/A/M/J/S 及菜单加速键 R / Shift+O / , 都不冲突', () => {
    for (const key of ['k', 'K', '1', 'b', 'B', 'a', 'A', 'm', 'M', 'j', 'J', 's', 'S', 'r', 'R', 'o', 'O', ',', '.']) {
      for (const shiftKey of [true, false]) {
        expect(isDialogShortcut(event({ key, shiftKey, ctrlKey: true }), 'linux'), `linux ${key} shift=${shiftKey}`).toBe(false)
        expect(isDialogShortcut(event({ key, shiftKey, metaKey: true }), 'darwin'), `darwin ${key} shift=${shiftKey}`).toBe(false)
      }
    }
  })
})

describe('收起偏好（localStorage）', () => {
  it('默认展开：没有记录即不收起', () => {
    const store = memoryStorage()
    const prefs = readChatDialogPrefs(store)
    expect(prefs).toEqual({})
    expect(isChatDialogCollapsed(prefs, 'building-a')).toBe(false)
  })

  it('按 targetId 记忆：收起写 true，展开移除条目；别的目标不受影响', () => {
    const store = memoryStorage()
    const collapsed = setChatDialogCollapsed('building-a', true, store)
    expect(store.data.get(CHAT_DIALOG_PREFS_KEY)).toBe('{"building-a":true}')
    expect(isChatDialogCollapsed(collapsed, 'building-a')).toBe(true)
    expect(isChatDialogCollapsed(collapsed, 'building-b')).toBe(false)
    const read = readChatDialogPrefs(store)
    expect(isChatDialogCollapsed(read, 'building-a')).toBe(true)
    setChatDialogCollapsed('building-b', true, store)
    expect(JSON.parse(store.data.get(CHAT_DIALOG_PREFS_KEY) ?? '{}')).toEqual({ 'building-a': true, 'building-b': true })
    const expanded = setChatDialogCollapsed('building-a', false, store)
    expect(isChatDialogCollapsed(expanded, 'building-a')).toBe(false)
    expect(isChatDialogCollapsed(expanded, 'building-b')).toBe(true)
    // 最后一条也展开：删键而不是留下空对象
    setChatDialogCollapsed('building-b', false, store)
    expect(store.data.has(CHAT_DIALOG_PREFS_KEY)).toBe(false)
    expect(store.removed).toContain(CHAT_DIALOG_PREFS_KEY)
  })

  it('clearChatDialogCollapsed 只清指定目标并写回展开；没有记录时不写存储', () => {
    const store = memoryStorage({ [CHAT_DIALOG_PREFS_KEY]: '{"a":true,"b":true}' })
    const after = clearChatDialogCollapsed('a', store)
    expect(isChatDialogCollapsed(after, 'a')).toBe(false)
    expect(isChatDialogCollapsed(after, 'b')).toBe(true)
    expect(JSON.parse(store.data.get(CHAT_DIALOG_PREFS_KEY) ?? '{}')).toEqual({ b: true })
    const writes = store.writes
    const again = clearChatDialogCollapsed('a', store)
    expect(store.writes).toBe(writes)
    expect(isChatDialogCollapsed(again, 'b')).toBe(true)
  })

  it('纯函数 withChatDialogCollapsed / withoutChatDialogCollapsed：不改入参，状态没变时返回原表', () => {
    const base: ChatDialogPrefs = { a: true, b: true }
    const expanded = withChatDialogCollapsed(base, 'a', false)
    expect(expanded).toEqual({ b: true })
    expect(base).toEqual({ a: true, b: true })
    expect(withChatDialogCollapsed(base, 'a', true)).toBe(base)
    expect(withoutChatDialogCollapsed(base, 'zzz')).toBe(base)
    expect(withoutChatDialogCollapsed(base, 'b')).toEqual({ a: true })
    expect(withChatDialogCollapsed(base, 'c', true)).toEqual({ a: true, b: true, c: true })
  })

  it('损坏 JSON、undefined、非对象、取值不是 true：一律回退默认展开且不抛错', () => {
    for (const raw of ['not json', 'undefined', '[1,2]', '"x"', '42', '{"a":"yes","b":1}', 'null']) {
      const prefs = readChatDialogPrefs(memoryStorage({ [CHAT_DIALOG_PREFS_KEY]: raw }))
      expect(prefs, raw).toEqual({})
    }
    expect(readChatDialogPrefs(memoryStorage({ [CHAT_DIALOG_PREFS_KEY]: '{"a":true,"b":false}' }))).toEqual({ a: true })
    expect(readChatDialogPrefs(memoryStorage({ [CHAT_DIALOG_PREFS_KEY]: '' }))).toEqual({})
  })

  it('存储抛错或不可用：读回空对象、写回 false，都不抛错', () => {
    expect(readChatDialogPrefs(throwingStorage())).toEqual({})
    expect(writeChatDialogPrefs({ a: true }, throwingStorage())).toBe(false)
    expect(() => setChatDialogCollapsed('a', true, throwingStorage())).not.toThrow()
    expect(() => clearChatDialogCollapsed('a', throwingStorage())).not.toThrow()
    // 缺省存储（运行时的全局 localStorage，node 下可能没有）：没有记录即读回空，空表写回不抛错
    expect(readChatDialogPrefs()).toEqual({})
    expect(() => writeChatDialogPrefs({})).not.toThrow()
    const prefs: ChatDialogPrefs = { a: true }
    expect(readChatDialogPrefs(null)).toEqual({})
    expect(writeChatDialogPrefs(prefs, null)).toBe(false)
  })

  it('存储不支持删键时，清空后写回 {}', () => {
    const data = new Map<string, string>()
    const store: DialogStorage = {
      getItem: (key) => data.get(key) ?? null,
      setItem: (key, value) => {
        data.set(key, value)
      }
    }
    expect(writeChatDialogPrefs({}, store)).toBe(true)
    expect(data.get(CHAT_DIALOG_PREFS_KEY)).toBe('{}')
  })
})

describe('头像来源', () => {
  const png = 'data:image/png;base64,iVBORw0KGgo='

  it('isAvatarImage：只接受非空且以 data:image/ 开头的字符串', () => {
    expect(isAvatarImage(png)).toBe(true)
    expect(isAvatarImage('data:image/')).toBe(false)
    expect(isAvatarImage('https://example.com/a.png')).toBe(false)
    expect(isAvatarImage('')).toBe(false)
    expect(isAvatarImage(undefined)).toBe(false)
    expect(isAvatarImage(null)).toBe(false)
  })

  it('image 是 data:image/ 图片时直接用（Bot 与群聊同源）', () => {
    expect(resolveAvatarSource('bot', { image: png })).toEqual({ kind: 'image', image: png })
    expect(resolveAvatarSource('room', { image: png, imageRef: 'ref-1' })).toEqual({ kind: 'image', image: png })
  })

  it('image 不可用而 imageRef 非空：标记需要调 avatar 端点（Bot 用 botId、群聊用 roomId）', () => {
    for (const image of ['https://example.com/a.png', '', 42, null, undefined]) {
      expect(resolveAvatarSource('bot', { image, imageRef: 'ref-1' }), String(image)).toEqual({ kind: 'ref', ref: 'ref-1', by: 'botId' })
    }
    expect(resolveAvatarSource('room', { imageRef: 'ref-2' })).toEqual({ kind: 'ref', ref: 'ref-2', by: 'roomId' })
  })

  it('缺失或非法一律回退：非对象、空对象、空串 imageRef、非字符串 imageRef', () => {
    for (const raw of [null, undefined, 'png', 42, [], {}, { image: '', imageRef: '' }, { imageRef: 7 }, { image: 'data:image/' }]) {
      expect(resolveAvatarSource('bot', raw), JSON.stringify(raw)).toEqual({ kind: 'fallback' })
      expect(resolveAvatarSource('room', raw), JSON.stringify(raw)).toEqual({ kind: 'fallback' })
    }
  })

  it('imageFromAvatarResponse：只取 value.image 里的 data:image/ 字符串', () => {
    expect(imageFromAvatarResponse({ image: png })).toBe(png)
    expect(imageFromAvatarResponse({ image: 'https://example.com/a.png' })).toBeNull()
    expect(imageFromAvatarResponse({})).toBeNull()
    expect(imageFromAvatarResponse(null)).toBeNull()
    expect(imageFromAvatarResponse('data:image/png;base64,AA')).toBeNull()
  })
})

describe('像素小人头部裁剪', () => {
  it('裁剪区由帧清单头/发/帽槽位几何算出：16×16，当前为 x=8..23、y=2..17', () => {
    const rect = headCropRect(atlas)
    expect(rect).toEqual({ x: 8, y: 2, width: HEAD_CROP_SIZE, height: HEAD_CROP_SIZE })
    expect(rect.width).toBe(16)
    expect(rect.height).toBe(16)
    // 并集范围（头 9..22 × 4..17、发 8..23 × 3..10、帽 9..22 × 3..8）落在裁剪区内
    expect(rect.x).toBeLessThanOrEqual(8)
    expect(rect.x + rect.width - 1).toBeGreaterThanOrEqual(23)
    expect(rect.y).toBeLessThanOrEqual(3)
    expect(rect.y + rect.height - 1).toBeGreaterThanOrEqual(17)
    expect(rect.x).toBeGreaterThanOrEqual(0)
    expect(rect.y).toBeGreaterThanOrEqual(0)
    expect(rect.x + rect.width).toBeLessThanOrEqual(atlas.characterFrame.width)
    expect(rect.y + rect.height).toBeLessThanOrEqual(atlas.characterFrame.height)
  })

  it('没有头/发/帽槽位的布局直接抛错（素材改动不能静默裁错）', () => {
    expect(() => headCropRect({ layouts: new Map([['x', []]]), images: new Map() })).toThrow(/no head/)
  })

  it('对全部发型 × 肤色 × 有无帽子的小人：裁剪包含全部非透明头/发/帽像素且下标一致', () => {
    const rect = headCropRect(atlas)
    const frame = firstFrame(atlas, 'idle', 'down')
    expect(frame).not.toBeNull()
    if (frame === null) return
    expect(frame.bob).toBe(0)
    const hairs = atlas.derivation.dimensions.hair?.variants ?? ['a']
    const skins = atlas.derivation.dimensions.skin?.variants ?? ['light']
    const slots = (atlas.layouts.get(frame.layout) ?? []) as readonly LayoutSlot[]
    let appearances = 0
    let headPixels = 0
    for (const hair of hairs) {
      for (const skin of skins) {
        for (const outfit of ['default', 'hat']) {
          const appearance: Appearance = { hair, skin, body: 'narrow', outfit, prop: null }
          const composed = composeCharacterIndices(atlas, frame, appearance)
          expect([composed.width, composed.height]).toEqual([atlas.characterFrame.width, atlas.characterFrame.height])
          const crop = cropHeadPixels(composed, rect)
          expect([crop.width, crop.height, crop.pixels.length]).toEqual([16, 16, 256])
          for (const slot of slots) {
            if (!['head', 'hair', 'hat'].includes(slot.slot)) continue
            const partId = resolvePart(slot, frame.resolvedDir, appearance)
            const image: AtlasImage | undefined = partId === null ? undefined : atlas.images.get(partId)
            if (image === undefined) continue
            for (let row = 0; row < image.height; row++) {
              for (let col = 0; col < image.width; col++) {
                const x = slot.dx + col
                const y = slot.dy + frame.bob + row
                const index = composed.pixels[y * composed.width + x] ?? 0
                if (index === 0) continue
                headPixels += 1
                // 该像素必须落在裁剪区内，且裁剪结果与原帧同位置的下标一致（颜色仍由 paletteFor 按外观解析）
                expect(x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height, `${hair}/${skin}/${outfit} ${slot.slot} (${x},${y})`).toBe(true)
                expect(crop.pixels[(y - rect.y) * crop.width + (x - rect.x)], `${hair}/${skin}/${outfit} ${slot.slot} (${x},${y})`).toBe(index)
              }
            }
          }
          // 裁剪里的非透明下标都在调色板范围内（0 为透明，不出现越界下标）
          for (const index of crop.pixels) expect(index).toBeLessThanOrEqual(atlas.palette.length)
          appearances += 1
        }
      }
    }
    expect(appearances).toBe(hairs.length * skins.length * 2)
    expect(headPixels).toBeGreaterThan(0)
  })

  it('cropHeadPixels：按矩形裁出，越界位置取 0', () => {
    const image = { width: 4, height: 3, pixels: Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]) }
    expect(Array.from(cropHeadPixels(image, { x: 1, y: 1, width: 2, height: 2 }).pixels)).toEqual([6, 7, 10, 11])
    const edge = cropHeadPixels(image, { x: 3, y: 2, width: 2, height: 2 })
    expect([edge.width, edge.height]).toEqual([2, 2])
    expect(Array.from(edge.pixels)).toEqual([12, 0, 0, 0])
  })
})

describe('avatarKeyOf：头像稳定 key（铁匠实现评审 B1）', () => {
  it('按头像值派生：同值的不同对象 key 相同，目标或头像值变了 key 才变', () => {
    const alice = { kind: 'bot', id: 'bot-alice' } as const
    const bob = { kind: 'bot', id: 'bot-bob' } as const
    expect(avatarKeyOf(alice, resolveAvatarSource('bot', { imageRef: 'r1' }))).toBe(avatarKeyOf(alice, resolveAvatarSource('bot', { imageRef: 'r1' })))
    expect(avatarKeyOf(alice, resolveAvatarSource('bot', { image: 'data:image/png;base64,AA' }))).toBe('bot:bot-alice|image:data:image/png;base64,AA')
    expect(avatarKeyOf(alice, resolveAvatarSource('bot', { imageRef: 'r1' }))).toBe('bot:bot-alice|ref:r1')
    expect(avatarKeyOf(alice, resolveAvatarSource('bot', { imageRef: 'r2' }))).not.toBe(avatarKeyOf(alice, resolveAvatarSource('bot', { imageRef: 'r1' })))
    expect(avatarKeyOf(bob, resolveAvatarSource('bot', { imageRef: 'r1' }))).not.toBe(avatarKeyOf(alice, resolveAvatarSource('bot', { imageRef: 'r1' })))
    expect(avatarKeyOf({ kind: 'room', id: 'room-1' }, resolveAvatarSource('room', null))).toBe('room:room-1|fallback')
  })
})
