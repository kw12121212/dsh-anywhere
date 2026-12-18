import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AVATAR_STORE_FILE, createAvatarStore, createAvatarStoreWith, normalizeAvatarState, validAvatarState, type AvatarFs } from './pixel-avatar'

const HOST = 'https://dsh.example.test'
const OTHER = 'http://127.0.0.1:8787'
const dirs: string[] = []
afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true })
  }
})

/** 内存 fs：files 为空表示文件不存在；reads 抛错模拟读取失败。 */
function memoryFs(initial: Record<string, string> = {}, failing = false): AvatarFs & { files: Map<string, string>; writes: number } {
  const files = new Map(Object.entries(initial))
  return {
    files,
    writes: 0,
    read(path) {
      if (failing) throw new Error('EIO')
      return files.get(path) ?? null
    },
    write(path, text) {
      this.writes += 1
      files.set(path, text)
    }
  }
}

describe('validAvatarState 与 normalizeAvatarState', () => {
  it('只接受恰含 cell{x,y} 与 roomId、坐标为 0..10000 的整数、roomId 为非空字符串或 null 的纯对象', () => {
    expect(validAvatarState({ cell: { x: 9, y: 7 }, roomId: 'session-room-1' })).toBe(true)
    expect(validAvatarState({ cell: { x: 0, y: 10000 }, roomId: null })).toBe(true)
    for (const bad of [
      null, 'x', [], {}, { cell: { x: 1, y: 2 } }, { roomId: null }, { cell: { x: 1, y: 2 }, roomId: null, extra: 1 }, { cell: { x: 1 }, roomId: null },
      { cell: { x: 1, y: 2, z: 3 }, roomId: null }, { cell: [1, 2], roomId: null }, { cell: { x: 1.5, y: 2 }, roomId: null }, { cell: { x: -1, y: 2 }, roomId: null },
      { cell: { x: 1, y: 10001 }, roomId: null }, { cell: { x: '1', y: 2 }, roomId: null }, { cell: { x: 1, y: 2 }, roomId: '' }, { cell: { x: 1, y: 2 }, roomId: 3 },
      { cell: { x: NaN, y: 2 }, roomId: null }, { cell: { x: Infinity, y: 2 }, roomId: null }
    ]) {
      expect(validAvatarState(bad), JSON.stringify(bad)).toBe(false)
    }
  })

  it('规范化：主机键形态不符（没有协议、非 http/https、带路径）或值非法的条目丢弃，其余主机保留', () => {
    const map = normalizeAvatarState({
      [HOST]: { cell: { x: 1, y: 2 }, roomId: 'r1' },
      [OTHER]: { cell: { x: 3, y: 4 }, roomId: null },
      'dsh.example.test': { cell: { x: 1, y: 1 }, roomId: null },
      'ftp://dsh.example.test': { cell: { x: 1, y: 1 }, roomId: null },
      'https://dsh.example.test/path': { cell: { x: 1, y: 1 }, roomId: null },
      'https://broken.test': { cell: { x: -1, y: 1 }, roomId: null }
    })
    expect([...map.keys()]).toEqual([HOST, OTHER])
    expect(map.get(HOST)).toEqual({ cell: { x: 1, y: 2 }, roomId: 'r1' })
    expect(normalizeAvatarState(null).size).toBe(0)
    expect(normalizeAvatarState('x').size).toBe(0)
    expect(normalizeAvatarState([]).size).toBe(0)
  })
})

describe('createAvatarStoreWith（内存 fs）', () => {
  const PATH = '/userData/pixel-avatar.json'

  it('文件缺失、读取抛错或 JSON 损坏时读到 null；主机键形态不符的主机也读到 null', () => {
    expect(createAvatarStoreWith(memoryFs(), PATH).read(HOST)).toBeNull()
    expect(createAvatarStoreWith(memoryFs({}, true), PATH).read(HOST)).toBeNull()
    expect(createAvatarStoreWith(memoryFs({ [PATH]: '{not json' }), PATH).read(HOST)).toBeNull()
    expect(createAvatarStoreWith(memoryFs({ [PATH]: '[]' }), PATH).read(HOST)).toBeNull()
    expect(createAvatarStoreWith(memoryFs({ [PATH]: JSON.stringify({ [HOST]: { cell: { x: 1, y: 2 }, roomId: null } }) }), PATH).read('dsh.example.test')).toBeNull()
    expect(createAvatarStoreWith(memoryFs({ [PATH]: JSON.stringify({ [HOST]: { cell: { x: 1, y: 2 }, roomId: null } }) }), PATH).read(OTHER)).toBeNull()
  })

  it('按主机隔离：一个主机的保存不影响另一个主机，读回各自的状态；文件里单值非法的主机回退 null', () => {
    const fs = memoryFs()
    const store = createAvatarStoreWith(fs, PATH)
    expect(store.save(HOST, { cell: { x: 9, y: 7 }, roomId: 'session-room-1' })).toBe(true)
    expect(store.save(OTHER, { cell: { x: 2, y: 8 }, roomId: null })).toBe(true)
    expect(fs.writes).toBe(2)
    expect(store.read(HOST)).toEqual({ cell: { x: 9, y: 7 }, roomId: 'session-room-1' })
    expect(store.read(OTHER)).toEqual({ cell: { x: 2, y: 8 }, roomId: null })
    // 读改写保留其他主机键：再保存 HOST 时 OTHER 仍在
    expect(store.save(HOST, { cell: { x: 3, y: 3 }, roomId: null })).toBe(true)
    expect(store.read(OTHER)).toEqual({ cell: { x: 2, y: 8 }, roomId: null })
    expect(store.read(HOST)).toEqual({ cell: { x: 3, y: 3 }, roomId: null })
    expect(JSON.parse(fs.files.get(PATH)!)).toEqual({ [HOST]: { cell: { x: 3, y: 3 }, roomId: null }, [OTHER]: { cell: { x: 2, y: 8 }, roomId: null } })
    const corrupted = createAvatarStoreWith(memoryFs({ [PATH]: JSON.stringify({ [HOST]: { cell: { x: 1.5, y: 2 }, roomId: null }, [OTHER]: { cell: { x: 5, y: 5 }, roomId: 'r' } }) }), PATH)
    expect(corrupted.read(HOST)).toBeNull()
    expect(corrupted.read(OTHER)).toEqual({ cell: { x: 5, y: 5 }, roomId: 'r' })
    // 损坏主机的条目在下次读改写时被丢弃，不拖垮其他主机
    expect(corrupted.save(HOST, { cell: { x: 0, y: 0 }, roomId: null })).toBe(true)
    expect(corrupted.read(OTHER)).toEqual({ cell: { x: 5, y: 5 }, roomId: 'r' })
  })

  it('主机键形态不符或状态非法时不写并返回 false', () => {
    const fs = memoryFs()
    const store = createAvatarStoreWith(fs, PATH)
    expect(store.save('dsh.example.test', { cell: { x: 1, y: 2 }, roomId: null })).toBe(false)
    expect(store.save(HOST, { cell: { x: 1.5, y: 2 }, roomId: null } as unknown as { cell: { x: number; y: number }; roomId: null })).toBe(false)
    expect(store.save(HOST, { cell: { x: 1, y: 2 }, roomId: '' })).toBe(false)
    expect(fs.writes).toBe(0)
  })
})

describe('createAvatarStore（node fs）', () => {
  it('读写 userData/pixel-avatar.json：首次读为 null，保存后原子写入（临时文件 rename、不留 .tmp、权限 0600），再读回同一状态', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-avatar-store-'))
    dirs.push(dir)
    const store = createAvatarStore(dir)
    expect(store.read(HOST)).toBeNull()
    expect(store.save(HOST, { cell: { x: 9, y: 7 }, roomId: 'session-room-1' })).toBe(true)
    const file = join(dir, AVATAR_STORE_FILE)
    expect(existsSync(file)).toBe(true)
    expect(readdirSync(dir)).toEqual([AVATAR_STORE_FILE])
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ [HOST]: { cell: { x: 9, y: 7 }, roomId: 'session-room-1' } })
    expect(store.read(HOST)).toEqual({ cell: { x: 9, y: 7 }, roomId: 'session-room-1' })
    // 子目录不存在时也会创建
    const nested = join(dir, 'nested', 'deeper')
    dirs.push(dir)
    expect(createAvatarStore(nested).save(OTHER, { cell: { x: 0, y: 0 }, roomId: null })).toBe(true)
    expect(existsSync(join(nested, AVATAR_STORE_FILE))).toBe(true)
    // 损坏文件当作没有保存状态
    writeFileSync(file, '{oops')
    expect(store.read(HOST)).toBeNull()
  })
})
