import { describe, expect, it } from 'vitest'
import {
  applyOptimisticPatches,
  createGenerationGuard,
  detectAvatarMime,
  effectiveRoomMode,
  filterFolderEntries,
  hasDuplicateName,
  MAX_AVATAR_BYTES,
  MAX_AVATAR_DATA_URL_CHARS,
  validateAvatarUpload
} from './manage-bots'

describe('Bot 与群管理、头像与文件夹纯逻辑（electron-office-manage-bots）', () => {
  it('重名检查、群回复模式有效判定与乐观写叠加/回滚', () => {
    const bots = [
      { id: 'b1', name: 'Chief', role: 'admin' },
      { id: 'b2', name: 'Dev', role: 'coder' }
    ]
    expect(hasDuplicateName(bots, 'chief')).toBe(true)
    expect(hasDuplicateName(bots, 'chief', 'b1')).toBe(false)
    expect(hasDuplicateName(bots, 'QA')).toBe(false)

    const botIds = new Set(['b1', 'b2'])
    expect(effectiveRoomMode('admin', 'b1', botIds)).toBe('admin')
    expect(effectiveRoomMode('admin', 'removed', botIds)).toBe('everyone')
    expect(effectiveRoomMode('everyone', 'b1', botIds)).toBe('everyone')

    const patched = applyOptimisticPatches(bots, [{ id: 'b2', fields: { role: 'lead' } }])
    expect(patched[1]?.role).toBe('lead')
    // 写失败丢弃补丁即恢复原值
    expect(applyOptimisticPatches(bots, [])[1]?.role).toBe('coder')
  })

  it('头像魔数识别与字节/data URL 上限校验', () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0])
    const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50])
    const gif = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61])
    expect(detectAvatarMime(png)).toBe('image/png')
    expect(detectAvatarMime(jpeg)).toBe('image/jpeg')
    expect(detectAvatarMime(webp)).toBe('image/webp')
    expect(detectAvatarMime(gif)).toBe('image/gif')
    expect(detectAvatarMime(new Uint8Array([1, 2, 3]))).toBeNull()

    expect(validateAvatarUpload(png, 'data:image/png;base64,AA==')).toEqual({ ok: true, mime: 'image/png' })
    const bigJpeg = new Uint8Array(MAX_AVATAR_BYTES + 1)
    bigJpeg.set([0xff, 0xd8, 0xff], 0)
    expect(validateAvatarUpload(bigJpeg, 'data:image/jpeg;base64,AA==')).toEqual({
      ok: false,
      reason: 'bytes-exceeded'
    })
    expect(validateAvatarUpload(png, 'x'.repeat(MAX_AVATAR_DATA_URL_CHARS + 1))).toEqual({
      ok: false,
      reason: 'data-url-exceeded'
    })
  })

  it('工作文件夹隐藏项过滤与代际防过期', () => {
    const entries = [
      { name: 'src', path: '/p/src', hidden: false },
      { name: '.git', path: '/p/.git', hidden: true }
    ]
    expect(filterFolderEntries(entries, false).map((e) => e.name)).toEqual(['src'])
    expect(filterFolderEntries(entries, true)).toHaveLength(2)

    const guard = createGenerationGuard()
    const g1 = guard.next()
    const g2 = guard.next()
    expect(guard.isLatest(g1)).toBe(false)
    expect(guard.isLatest(g2)).toBe(true)
  })
})
