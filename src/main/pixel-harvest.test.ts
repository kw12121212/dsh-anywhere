import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  HARVEST_KEEP_MS,
  HARVEST_MAX_ID_LENGTH,
  HARVEST_STORE_FILE,
  createHarvestStore,
  createHarvestStoreWith,
  normalizeHarvestHost,
  normalizeHarvestState,
  validHarvestId,
  validHarvestMark,
  validHarvestUpdatedAt,
  type HarvestFs
} from './pixel-harvest'

const HOST = 'https://dsh.example.test'
const OTHER = 'http://127.0.0.1:8787'
const DAY = 86400000
const NOW = 1_700_000_000_000
const PATH = '/data/pixel-harvest.json'
const dirs: string[] = []
afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true })
  }
})

/** 内存 fs：files 为空表示文件不存在；reads 抛错模拟读取失败。 */
function memoryFs(initial: Record<string, string> = {}, failing = false): HarvestFs & { files: Map<string, string>; writes: number } {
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

describe('validHarvestMark 与规范化', () => {
  it('id 为非空字符串且不超过 512 字符；updatedAt 为非负有限整数；标记恰含 id 与 updatedAt', () => {
    expect(HARVEST_MAX_ID_LENGTH).toBe(512)
    expect(validHarvestId('task-1')).toBe(true)
    expect(validHarvestId('x'.repeat(512))).toBe(true)
    expect(validHarvestId('')).toBe(false)
    expect(validHarvestId('x'.repeat(513))).toBe(false)
    expect(validHarvestId(7)).toBe(false)
    expect(validHarvestUpdatedAt(0)).toBe(true)
    expect(validHarvestUpdatedAt(1_700_000_000_000)).toBe(true)
    for (const bad of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '1', null]) expect(validHarvestUpdatedAt(bad)).toBe(false)
    expect(validHarvestMark({ id: 'task-1', updatedAt: 1 })).toBe(true)
    for (const bad of [
      null, 'x', [], {}, { id: 'a' }, { updatedAt: 1 }, { id: 'a', updatedAt: 1, extra: 1 }, { id: '', updatedAt: 1 },
      { id: 'x'.repeat(513), updatedAt: 1 }, { id: 'a', updatedAt: -1 }, { id: 'a', updatedAt: 1.5 }, { id: 'a', updatedAt: '1' },
      { id: 'a', updatedAt: Number.NaN }, { id: 'a', updatedAt: Number.POSITIVE_INFINITY }, { id: 7, updatedAt: 1 }
    ]) {
      expect(validHarvestMark(bad), JSON.stringify(bad)).toBe(false)
    }
  })

  it('单主机规范化：非对象整体为空；非法 id / updatedAt 的条目丢弃；满 30 天淘汰、前 1 毫秒保留', () => {
    expect(HARVEST_KEEP_MS).toBe(30 * DAY)
    expect(normalizeHarvestHost(null, NOW).size).toBe(0)
    expect(normalizeHarvestHost('x', NOW).size).toBe(0)
    expect(normalizeHarvestHost([], NOW).size).toBe(0)
    const kept = normalizeHarvestHost(
      {
        'kept': NOW - DAY,
        'edge': NOW - 30 * DAY,
        'before-edge': NOW - 30 * DAY + 1,
        'expired': NOW - 31 * DAY,
        '': 1,
        'bad-updated': '1',
        'neg': -1,
        'too-long': 1
      },
      NOW
    )
    expect([...kept.keys()].sort()).toEqual(['before-edge', 'kept'])
    expect(kept.get('kept')).toBe(NOW - DAY)
    // too-long 的 id 超过 512 字符：丢弃
    expect(normalizeHarvestHost({ ['x'.repeat(513)]: 1 }, NOW).size).toBe(0)
  })

  it('整个文件规范化：非对象整体为空；主机键非规范形态或记录非对象的主机丢弃；淘汰后为空的主机不保留；其他主机不受影响', () => {
    expect(normalizeHarvestState(null, NOW).size).toBe(0)
    expect(normalizeHarvestState('[]', NOW).size).toBe(0)
    const state = normalizeHarvestState(
      {
        [HOST]: { a: NOW - DAY },
        [OTHER]: 'corrupted',
        'dsh.example.test': { b: NOW - DAY },
        'https://dsh.example.test/': { c: NOW - DAY },
        'https://user@dsh.example.test': { d: NOW - DAY },
        'https://dsh.example.test:443': { e: NOW - DAY },
        'ftp://dsh.example.test': { f: NOW - DAY },
        'https://empty.example.test': { old: NOW - 40 * DAY }
      },
      NOW
    )
    expect([...state.keys()]).toEqual([HOST])
    expect([...state.get(HOST)?.keys() ?? []]).toEqual(['a'])
    // 默认端口会被 URL 规范化掉：https://x:443 的 hostKey 是 https://x，与原键不等 → 丢弃（不落盘、不采信）
    expect(normalizeHarvestState({ 'https://dsh.example.test:443': { e: NOW - DAY } }, NOW).size).toBe(0)
  })
})

describe('createHarvestStoreWith（内存 fs）', () => {
  it('缺失、读取失败、JSON 损坏、主机键或值非法都按空回退，且不写文件', () => {
    expect(createHarvestStoreWith(memoryFs(), PATH).list(HOST, NOW)).toEqual([])
    const failing = memoryFs({}, true)
    expect(createHarvestStoreWith(failing, PATH).list(HOST, NOW)).toEqual([])
    expect(failing.writes).toBe(0)
    expect(createHarvestStoreWith(memoryFs({ [PATH]: '{not json' }), PATH).list(HOST, NOW)).toEqual([])
    expect(createHarvestStoreWith(memoryFs({ [PATH]: JSON.stringify({ [HOST]: { a: 'x' } }) }), PATH).list(HOST, NOW)).toEqual([])
    // 局部损坏不拖垮其他主机与同主机其他条目
    const mixed = createHarvestStoreWith(memoryFs({ [PATH]: JSON.stringify({ [HOST]: { good: NOW - DAY, bad: -1 }, [OTHER]: 'x' }) }), PATH)
    expect(mixed.list(HOST, NOW)).toEqual(['good'])
    expect(mixed.list(OTHER, NOW)).toEqual([])
  })

  it('mark 写入后 list 读回为码点升序；同一 id 再次标记覆盖 updatedAt', () => {
    const fs = memoryFs()
    const store = createHarvestStoreWith(fs, PATH)
    expect(store.mark(HOST, { id: 'b', updatedAt: NOW - DAY }, NOW)).toBe(true)
    expect(store.mark(HOST, { id: 'a', updatedAt: NOW - 2 * DAY }, NOW)).toBe(true)
    expect(store.mark(HOST, { id: 'B', updatedAt: NOW - 3 * DAY }, NOW)).toBe(true)
    expect(store.list(HOST, NOW)).toEqual(['B', 'a', 'b'])
    expect(store.mark(HOST, { id: 'a', updatedAt: NOW }, NOW)).toBe(true)
    expect(JSON.parse(fs.files.get(PATH) ?? '{}')).toEqual({ [HOST]: { B: NOW - 3 * DAY, a: NOW, b: NOW - DAY } })
    expect(fs.writes).toBe(4)
  })

  it('按主机隔离；标记一个主机保留其他主机的记录；读取只返回本主机的 id', () => {
    const fs = memoryFs({ [PATH]: JSON.stringify({ [OTHER]: { other: NOW - DAY } }) })
    const store = createHarvestStoreWith(fs, PATH)
    expect(store.list(HOST, NOW)).toEqual([])
    expect(store.list(OTHER, NOW)).toEqual(['other'])
    expect(store.mark(HOST, { id: 'mine', updatedAt: NOW }, NOW)).toBe(true)
    expect(JSON.parse(fs.files.get(PATH) ?? '{}')).toEqual({ [HOST]: { mine: NOW }, [OTHER]: { other: NOW - DAY } })
    expect(store.list(HOST, NOW)).toEqual(['mine'])
    expect(store.list(OTHER, NOW)).toEqual(['other'])
  })

  it('读取与标记时淘汰满 30 天的记录：list 不返回，mark 把它们从写回的内容里去掉', () => {
    const fs = memoryFs({ [PATH]: JSON.stringify({ [HOST]: { expired: NOW - 30 * DAY, kept: NOW - 30 * DAY + 1 } }) })
    const store = createHarvestStoreWith(fs, PATH)
    expect(store.list(HOST, NOW)).toEqual(['kept'])
    expect(store.mark(HOST, { id: 'new', updatedAt: NOW }, NOW)).toBe(true)
    expect(JSON.parse(fs.files.get(PATH) ?? '{}')).toEqual({ [HOST]: { kept: NOW - 30 * DAY + 1, new: NOW } })
  })

  it('mark 拒绝已过保留期的标记（now - updatedAt 满 30 天）：返回 false 且不写文件；差 1 毫秒仍可写并读回', () => {
    const fs = memoryFs()
    const store = createHarvestStoreWith(fs, PATH)
    expect(store.mark(HOST, { id: 'expired', updatedAt: NOW - 30 * DAY }, NOW)).toBe(false)
    expect(store.mark(HOST, { id: 'long-gone', updatedAt: NOW - 31 * DAY }, NOW)).toBe(false)
    expect(fs.writes).toBe(0)
    expect(fs.files.size).toBe(0)
    expect(store.mark(HOST, { id: 'kept', updatedAt: NOW - 30 * DAY + 1 }, NOW)).toBe(true)
    expect(store.list(HOST, NOW)).toEqual(['kept'])
  })

  it('非法 id / updatedAt 或非法主机键返回 false 且不写文件', () => {
    const fs = memoryFs()
    const store = createHarvestStoreWith(fs, PATH)
    for (const bad of [null, {}, { id: '', updatedAt: 1 }, { id: 'x'.repeat(513), updatedAt: 1 }, { id: 'a', updatedAt: -1 }, { id: 'a', updatedAt: 1.5 }, { id: 'a', updatedAt: 1, extra: 1 }]) {
      expect(store.mark(HOST, bad as { id: string; updatedAt: number }, NOW), JSON.stringify(bad)).toBe(false)
    }
    expect(store.mark('dsh.example.test', { id: 'a', updatedAt: 1 }, NOW)).toBe(false)
    expect(store.mark('', { id: 'a', updatedAt: 1 }, NOW)).toBe(false)
    expect(store.list('dsh.example.test', NOW)).toEqual([])
    expect(fs.writes).toBe(0)
    expect(fs.files.size).toBe(0)
  })
})

describe('createHarvestStore（node fs，userData/pixel-harvest.json）', () => {
  it('首次标记后文件以 0600 落盘、无临时文件残留、内容只含 task id 与 updatedAt；同目录其他文件不受影响', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pixel-harvest-'))
    dirs.push(dir)
    writeFileSync(join(dir, 'config.json'), '{"harnessURL":"https://dsh.example.test"}')
    const store = createHarvestStore(dir)
    expect(store.list(HOST, NOW)).toEqual([])
    expect(store.mark(HOST, { id: 'task-1', updatedAt: NOW - 5 * DAY }, NOW)).toBe(true)
    const path = join(dir, HARVEST_STORE_FILE)
    expect(HARVEST_STORE_FILE).toBe('pixel-harvest.json')
    expect(existsSync(path)).toBe(true)
    expect(existsSync(`${path}.tmp`)).toBe(false)
    expect(statSync(path).mode & 0o777).toBe(0o600)
    expect(readFileSync(path, 'utf8')).toBe(JSON.stringify({ [HOST]: { 'task-1': NOW - 5 * DAY } }))
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ [HOST]: { 'task-1': NOW - 5 * DAY } })
    expect(readdirSync(dir).sort()).toEqual(['config.json', 'pixel-harvest.json'])
    expect(readFileSync(join(dir, 'config.json'), 'utf8')).toBe('{"harnessURL":"https://dsh.example.test"}')
    // 重启（新的 store 实例）读回
    expect(createHarvestStore(dir).list(HOST, NOW)).toEqual(['task-1'])
  })

  it('文件损坏时按空回退且不阻断；之后标记会以合法内容整体替换', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pixel-harvest-'))
    dirs.push(dir)
    writeFileSync(join(dir, HARVEST_STORE_FILE), '{broken')
    const store = createHarvestStore(dir)
    expect(store.list(HOST, NOW)).toEqual([])
    expect(store.mark(HOST, { id: 'a', updatedAt: NOW }, NOW)).toBe(true)
    expect(createHarvestStore(dir).list(HOST, NOW)).toEqual(['a'])
  })
})
