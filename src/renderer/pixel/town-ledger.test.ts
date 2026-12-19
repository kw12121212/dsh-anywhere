import { describe, expect, it } from 'vitest'
import {
  LEDGER_STORAGE_PREFIX,
  TOWN_LEDGER_VERSION,
  computeTownLedger,
  isValidHostId,
  ledgerStorageKey,
  localDayKey,
  parseTownLedgerCache,
  readTownLedgerCache,
  roomTaskList,
  serializeTownLedgerCache,
  writeTownLedgerCache,
  type LedgerStorage,
  type RoomTaskEntry
} from './town-ledger'

// 夹具：cases.json（归一化 tasks / usage / timeZone / cache）与 expected.json（逐例期望）。渲染层 tsconfig 不带 node 类型，文件读取经动态 import（与 draw-farm.test.ts 同一做法）。
interface Fs {
  readFileSync(path: URL): Uint8Array
}
const fs = (await import('node:fs' as string)) as Fs
const readText = (path: URL): string => new TextDecoder().decode(fs.readFileSync(path))
const fixtureCases = JSON.parse(readText(new URL('../../../testdata/pixel-office/ledger/cases.json', import.meta.url))) as {
  cases: { id: string; tasks: RoomTaskEntry[]; usage: unknown; timeZone: string; cache: unknown }[]
}
const fixtureExpected = JSON.parse(readText(new URL('../../../testdata/pixel-office/ledger/expected.json', import.meta.url))) as {
  results: { id: string; totalCompleted: number; byBot: Record<string, { completed: number; interactionDays: number }>; byDay: Record<string, number> }[]
}

const SENT = 'SENTINEL-LEDGER-BODY-7d2a'
const SH = 'Asia/Shanghai'
/** 02:00Z = 10:00 Asia/Shanghai of the same day. */
const at = (day: number, hour = 2): number => Date.UTC(2026, 3, day, hour, 0, 0)
const done = (id: string, roomId: string, updatedAt: unknown, botId?: string): RoomTaskEntry => ({ id, botId: botId ?? null, roomId, status: 'done', updatedAt })
const MODEL = { key: 'p/m', model: 'm', name: 'M', provider: 'p' }
const usageOf = (owners: unknown[], kinds: string[], rows: unknown[], models: unknown[] = [MODEL]): unknown => ({ owners, models, kinds, rows, now: '2026-04-15 13', scanning: false })
const BOT = { id: 'bot-alice', key: 'bot-alice', kind: 'bot', name: 'Alice' }

function memoryStorage(initial: Record<string, string> = {}): LedgerStorage & { data: Map<string, string>; writes: number } {
  const store = {
    data: new Map(Object.entries(initial)),
    writes: 0,
    getItem(key: string): string | null {
      return store.data.get(key) ?? null
    },
    setItem(key: string, value: string): void {
      store.writes += 1
      store.data.set(key, value)
    }
  }
  return store
}
const throwingStorage = (): LedgerStorage => ({
  getItem(): string | null {
    throw new Error('storage disabled')
  },
  setItem(): void {
    throw new Error('QuotaExceededError')
  }
})

describe('本机成长账本（pixel-town-ledger）', () => {
  describe('roomTaskList：只从 rooms[].tasks 提取五个字段', () => {
    it('id 取 task.id 否则映射键；缺 botId 记 null；非对象房间 / 任务与无 id 的条目跳过；rooms 非数组按空', () => {
      const rooms = [
        { id: 'room-1', name: '研发', tasks: { 't-1': { id: 't-1', botId: 'bot-alice', status: 'done', updatedAt: 1, goal: SENT, summary: SENT }, 't-2': { status: 'active', updatedAt: 2 }, bad: 'nope' } },
        { id: 'room-2', tasks: { '': { status: 'done', updatedAt: 3 } } },
        { id: 'room-3', tasks: [] },
        'not-a-room',
        { id: 'room-4', tasks: { 't-4': { id: '   ', status: 'done', updatedAt: 4 }, 't-5': { id: 't-5', botId: '', status: 'review', updatedAt: 5 } } }
      ]
      expect(roomTaskList(rooms)).toEqual([
        { id: 't-1', botId: 'bot-alice', roomId: 'room-1', status: 'done', updatedAt: 1 },
        { id: 't-2', botId: null, roomId: 'room-1', status: 'active', updatedAt: 2 },
        { id: 't-4', botId: null, roomId: 'room-4', status: 'done', updatedAt: 4 },
        { id: 't-5', botId: null, roomId: 'room-4', status: 'review', updatedAt: 5 }
      ])
      expect(roomTaskList(null)).toEqual([])
      expect(roomTaskList({ rooms: [] })).toEqual([])
    })

    it('提取结果不含任务正文：goal / summary / title / notes / result 哨兵一个都不进来', () => {
      const rooms = [{ id: 'r', tasks: { t: { id: 't', status: 'done', updatedAt: 1, goal: SENT, summary: SENT, title: SENT, notes: SENT, result: SENT } } }]
      const text = JSON.stringify(roomTaskList(rooms))
      for (const key of ['goal', 'summary', 'title', 'notes', 'result']) expect(text).not.toContain(`"${key}"`)
      expect(text).not.toContain(SENT)
    })
  })

  describe('computeTownLedger：完成收成', () => {
    it('仅 done 按 id 去重：重复 id 按 (id, roomId, botId, date) 码点序确定性取一，打乱输入顺序结果不变，两次推算深度相等', () => {
      const tasks = [
        done('t-dup', 'room-2', at(4), 'bot-bob'),
        done('t-dup', 'room-1', at(3), 'bot-alice'),
        done('t-dup', 'room-1', at(3), 'bot-aa'),
        done('t-a', 'room-1', at(3), 'bot-alice')
      ]
      const first = computeTownLedger({ tasks, usage: null, cache: null, timeZone: SH })
      // room-1 的两条按 botId 码点序：bot-aa < bot-alice，取 bot-aa
      expect(first.ledger).toEqual({ totalCompleted: 2, byBot: { 'bot-aa': { completed: 1, interactionDays: 0 }, 'bot-alice': { completed: 1, interactionDays: 0 } }, byDay: { '2026-04-03': 2 } })
      const shuffled = computeTownLedger({ tasks: [...tasks].reverse(), usage: null, cache: null, timeZone: SH })
      expect(shuffled).toEqual(first)
      expect(computeTownLedger({ tasks, usage: null, cache: null, timeZone: SH })).toEqual(first)
    })

    it('完成日期按注入时区折算本地日（跨月）；非法时区回退 UTC', () => {
      const tasks = [done('t-m', 'room-1', Date.UTC(2026, 2, 31, 17, 0, 0), 'bot-alice')]
      expect(computeTownLedger({ tasks, usage: null, cache: null, timeZone: SH }).ledger.byDay).toEqual({ '2026-04-01': 1 })
      expect(computeTownLedger({ tasks, usage: null, cache: null, timeZone: 'Mars/Olympus' }).ledger.byDay).toEqual({ '2026-03-31': 1 })
      expect(localDayKey(Date.UTC(2026, 2, 31, 17, 0, 0), 'UTC')).toBe('2026-03-31')
    })

    it('缺 botId 计入 totalCompleted 与 byDay 但不入 byBot；非法 updatedAt、非 done、空 id、空 roomId 跳过', () => {
      const tasks = [
        done('t-nobot', 'room-1', at(3)),
        done('t-null', 'room-1', null, 'bot-alice'),
        done('t-str', 'room-1', '2026-04-03', 'bot-alice'),
        done('t-nan', 'room-1', Number.NaN, 'bot-alice'),
        done('t-inf', 'room-1', Number.POSITIVE_INFINITY, 'bot-alice'),
        { ...done('t-active', 'room-1', at(3), 'bot-alice'), status: 'active' },
        { ...done('t-review', 'room-1', at(3), 'bot-alice'), status: 'review' },
        { ...done('t-blocked', 'room-1', at(3), 'bot-alice'), status: 'blocked' },
        { ...done('t-cancelled', 'room-1', at(3), 'bot-alice'), status: 'cancelled' },
        done('', 'room-1', at(3), 'bot-alice'),
        done('t-no-room', '', at(3), 'bot-alice')
      ]
      const { ledger } = computeTownLedger({ tasks, usage: null, cache: null, timeZone: SH })
      expect(ledger).toEqual({ totalCompleted: 1, byBot: {}, byDay: { '2026-04-03': 1 } })
    })

    it('byDay 只列 >0 项且键码点序；byBot 只列非零项且键码点序', () => {
      const tasks = [done('b', 'room-1', at(9), 'bot-zeta'), done('a', 'room-1', at(3), 'bot-alpha'), done('c', 'room-1', at(3), 'bot-alpha')]
      const { ledger } = computeTownLedger({ tasks, usage: null, cache: null, timeZone: SH })
      expect(Object.keys(ledger.byDay)).toEqual(['2026-04-03', '2026-04-09'])
      expect(Object.keys(ledger.byBot)).toEqual(['bot-alpha', 'bot-zeta'])
      expect(ledger.byBot['bot-alpha']).toEqual({ completed: 2, interactionDays: 0 })
    })
  })

  describe('computeTownLedger：usage 往来日与降级', () => {
    it('仅 owner.kind=bot 且 id 非空、kind 为 chat/group、hour 合法、calls 正整数的行计入该 Bot 往来日并按日期去重；非法行跳过不影响其它行', () => {
      const usage = usageOf(
        [BOT, { id: 'room-1', key: 'room-1', kind: 'room', name: 'R' }, { id: 'agent-1', key: 'agent-1', kind: 'agent', name: 'A' }, { id: '', key: 'x', kind: 'bot', name: 'N' }],
        ['chat', 'group', 'other'],
        [
          ['2026-04-06 10', 0, 0, 0, 1, 0, 0, 1, 2],
          ['2026-04-06 11', 0, 0, 0, 1, 0, 0, 1, 1],
          ['2026-04-07 09', 0, 0, 1, 1, 0, 0, 1, 3],
          ['2026-04-07 10', 0, 0, 2, 1, 0, 0, 1, 3],
          ['2026-04-07 11', 1, 0, 0, 1, 0, 0, 1, 3],
          ['2026-04-07 12', 2, 0, 0, 1, 0, 0, 1, 3],
          ['2026-04-07 13', 3, 0, 0, 1, 0, 0, 1, 3],
          ['2026-04-07 14', 0, 0, 0, 1, 0, 0, 1, 0],
          ['2026-04-07 15', 0, 0, 0, 1, 0, 0, 1, -1],
          ['2026-04-07 16', 0, 0, 0, 1, 0, 0, 1, 1.5],
          ['2026-04-07 17', 0, 0, 0, 1, 0, 0, 1, '4'],
          ['2026-04-07 18', 0, 0, 0, 1, 0, 0, 1],
          ['2026-04-07 19', 99, 0, 0, 1, 0, 0, 1, 1],
          ['2026-04-07 20', 0, 0, -1, 1, 0, 0, 1, 1],
          ['2026-04-07 21', 0, 99, 0, 1, 0, 0, 1, 1],
          ['2026-04-07 22', 0, -1, 0, 1, 0, 0, 1, 1],
          ['2026-04-07 23', 0, 0.5, 0, 1, 0, 0, 1, 1],
          ['2026/04/07 21', 0, 0, 0, 1, 0, 0, 1, 1],
          ['2026-04-08 08', 0, 0, 0, 1, 0, 0, 1, 1],
          ['2026-04-09 08', 0, '0', 0, 1, 0, 0, 1, 1],
          ['2026-04-10 08', 0, null, 0, 1, 0, 0, 1, 1],
          'not-a-row'
        ]
      )
      const { ledger } = computeTownLedger({ tasks: [], usage, cache: null, timeZone: SH })
      expect(ledger).toEqual({ totalCompleted: 0, byBot: { 'bot-alice': { completed: 0, interactionDays: 3 } }, byDay: {} })
    })

    it('model 下标按 usage-endpoints 校验：越界 / 负数 / 小数 / 非整数 / null 都跳过该行，其它行照常计日', () => {
      const rows = [
        ['2026-04-06 10', 0, 0, 0, 1, 0, 0, 1, 1],
        ['2026-04-06 11', 0, 1, 0, 1, 0, 0, 1, 1],
        ['2026-04-07 10', 0, -1, 0, 1, 0, 0, 1, 1],
        ['2026-04-07 11', 0, 1.5, 0, 1, 0, 0, 1, 1],
        ['2026-04-08 10', 0, '0', 0, 1, 0, 0, 1, 1],
        ['2026-04-09 10', 0, null, 0, 1, 0, 0, 1, 1]
      ]
      // models 只有一项：下标 0 合法，1 越界
      const { ledger } = computeTownLedger({ tasks: [], usage: usageOf([BOT], ['chat'], rows), cache: null, timeZone: SH })
      expect(ledger.byBot['bot-alice']).toEqual({ completed: 0, interactionDays: 1 })
      // models 两项时下标 1 也合法，多出 04-06 一天仍去重为 1 天、04-07 / 04-08 / 04-09 仍全跳过
      const two = computeTownLedger({ tasks: [], usage: usageOf([BOT], ['chat'], rows, [MODEL, { ...MODEL, key: 'p/m2' }]), cache: null, timeZone: SH })
      expect(two.ledger.byBot['bot-alice']).toEqual({ completed: 0, interactionDays: 1 })
    })

    it('models 缺失或非数组按空处理：全部 rows 跳过，只按完成任务计、interactionDays 记 0 且不报错', () => {
      const tasks = [done('t-1', 'room-1', at(3), 'bot-alice')]
      const rows = [['2026-04-06 10', 0, 0, 0, 1, 0, 0, 1, 1]]
      const withoutModel: unknown[] = [usageOf([BOT], ['chat'], rows, [] as unknown[]), { ...(usageOf([BOT], ['chat'], rows) as object), models: 'm' }, { ...(usageOf([BOT], ['chat'], rows) as object), models: null }]
      const { models: _dropped, ...noModels } = usageOf([BOT], ['chat'], rows) as { models: unknown }
      withoutModel.push(noModels)
      for (const usage of withoutModel) {
        const { ledger } = computeTownLedger({ tasks, usage, cache: null, timeZone: SH })
        expect(ledger).toEqual({ totalCompleted: 1, byBot: { 'bot-alice': { completed: 1, interactionDays: 0 } }, byDay: { '2026-04-03': 1 } })
      }
    })

    it('usage 缺失或畸形（null、非对象、owners/kinds/rows 非数组）只按完成任务推算、interactionDays 记 0 且不报错', () => {
      const tasks = [done('t-1', 'room-1', at(3), 'bot-alice')]
      const degraded: unknown[] = [null, undefined, 'x', 7, [], { owners: null, kinds: [], rows: [] }, { owners: [], kinds: 'chat', rows: [] }, { owners: [], kinds: [], rows: {} }]
      for (const usage of degraded) {
        const { ledger } = computeTownLedger({ tasks, usage, cache: null, timeZone: SH })
        expect(ledger).toEqual({ totalCompleted: 1, byBot: { 'bot-alice': { completed: 1, interactionDays: 0 } }, byDay: { '2026-04-03': 1 } })
      }
    })

    it('usage 行只读 owners 的 kind 与 id、kinds 与 calls：owners 的 name 与 models 不进输出', () => {
      const usage = usageOf([{ ...BOT, name: SENT }], ['chat'], [['2026-04-06 10', 0, 0, 0, 1, 0, 0, 1, 1]])
      const out = computeTownLedger({ tasks: [], usage, cache: null, timeZone: SH })
      expect(JSON.stringify(out)).not.toContain(SENT)
      expect(out.cache.tasks).toEqual({})
    })
  })

  describe('computeTownLedger：缓存、版本与只少不多', () => {
    const remembered = {
      version: 1,
      tasks: { 't-gone': { botId: 'bot-bob', roomId: 'room-2', date: '2026-03-20' } },
      ledger: { totalCompleted: 1, byBot: { 'bot-bob': { completed: 1, interactionDays: 0 } }, byDay: { '2026-03-20': 1 } }
    }

    it('合法缓存与远端合并后仍计入已清理条目；同 id 以缓存为准（日期与归属不随远端变化）', () => {
      const cache = { ...remembered, tasks: { ...remembered.tasks, 't-dup': { botId: 'bot-cache', roomId: 'room-9', date: '2026-01-01' } } }
      const { ledger, cache: written } = computeTownLedger({ tasks: [done('t-dup', 'room-1', at(3), 'bot-alice'), done('t-new', 'room-1', at(4), 'bot-alice')], usage: null, cache, timeZone: SH })
      expect(ledger).toEqual({ totalCompleted: 3, byBot: { 'bot-alice': { completed: 1, interactionDays: 0 }, 'bot-bob': { completed: 1, interactionDays: 0 }, 'bot-cache': { completed: 1, interactionDays: 0 } }, byDay: { '2026-01-01': 1, '2026-03-20': 1, '2026-04-04': 1 } })
      expect(written.tasks['t-dup']).toEqual({ botId: 'bot-cache', roomId: 'room-9', date: '2026-01-01' })
      expect(written.version).toBe(TOWN_LEDGER_VERSION)
    })

    it('删除缓存后重算的 totalCompleted、byDay、byBot.completed 与 interactionDays 都不多于原结果', () => {
      const usage = usageOf([BOT], ['chat'], [['2026-04-03 10', 0, 0, 0, 1, 0, 0, 1, 1]])
      const tasks = [done('t-keep', 'room-1', at(3), 'bot-alice')]
      const withCache = computeTownLedger({ tasks, usage, cache: remembered, timeZone: SH })
      const without = computeTownLedger({ tasks, usage, cache: null, timeZone: SH })
      expect(without.ledger.totalCompleted).toBeLessThanOrEqual(withCache.ledger.totalCompleted)
      for (const [day, count] of Object.entries(without.ledger.byDay)) expect(count).toBeLessThanOrEqual(withCache.ledger.byDay[day] ?? 0)
      for (const [botId, bot] of Object.entries(without.ledger.byBot)) {
        expect(bot.completed).toBeLessThanOrEqual(withCache.ledger.byBot[botId]?.completed ?? 0)
        expect(bot.interactionDays).toBeLessThanOrEqual(withCache.ledger.byBot[botId]?.interactionDays ?? 0)
      }
      // 再用自己写出的缓存重算：结果相同（幂等）
      expect(computeTownLedger({ tasks, usage, cache: withCache.cache, timeZone: SH })).toEqual(withCache)
    })

    it('版本不符或缓存形状/任一条目非法时整体丢弃、按当前输入重算并写出 version=1 的新缓存', () => {
      const tasks = [done('t-new', 'room-1', at(5), 'bot-alice')]
      const expected = { totalCompleted: 1, byBot: { 'bot-alice': { completed: 1, interactionDays: 0 } }, byDay: { '2026-04-05': 1 } }
      const broken: unknown[] = [
        { ...remembered, version: 0 },
        { ...remembered, version: '1' },
        { ...remembered, extra: 1 },
        { ...remembered, tasks: { 't-gone': { botId: 'bot-bob', roomId: 'room-2' } } },
        { ...remembered, tasks: { 't-gone': { botId: 'bot-bob', roomId: 'room-2', date: '2026/03/20' } } },
        { ...remembered, tasks: { 't-gone': { botId: 7, roomId: 'room-2', date: '2026-03-20' } } },
        { ...remembered, ledger: { totalCompleted: 'one', byBot: {}, byDay: {} } },
        { ...remembered, ledger: { ...remembered.ledger, byDay: { '2026-03-20': 0 } } },
        { ...remembered, ledger: { ...remembered.ledger, byBot: { 'bot-bob': { completed: 1, interactionDays: -1 } } } },
        'nope',
        42,
        []
      ]
      for (const cache of broken) {
        expect(parseTownLedgerCache(cache)).toBeNull()
        const out = computeTownLedger({ tasks, usage: null, cache, timeZone: SH })
        expect(out.ledger).toEqual(expected)
        expect(out.cache).toEqual({ version: 1, tasks: { 't-new': { botId: 'bot-alice', roomId: 'room-1', date: '2026-04-05' } }, ledger: expected })
      }
      expect(parseTownLedgerCache(remembered)).toEqual(remembered)
    })

    it('输出与序列化缓存只含 id、计数、日期与版本：不含任务正文哨兵，键按码点序', () => {
      const rooms = [{ id: 'room-1', tasks: { 't-b': { id: 't-b', botId: 'bot-zeta', status: 'done', updatedAt: at(9), goal: SENT }, 't-a': { id: 't-a', botId: 'bot-alpha', status: 'done', updatedAt: at(3), summary: SENT } } }]
      const out = computeTownLedger({ tasks: roomTaskList(rooms), usage: null, cache: null, timeZone: SH })
      const text = serializeTownLedgerCache(out.cache)
      expect(text).not.toContain(SENT)
      for (const key of ['goal', 'summary', 'title', 'notes', 'result', 'status', 'updatedAt']) expect(text).not.toContain(`"${key}":`)
      expect(Object.keys(out.cache.tasks)).toEqual(['t-a', 't-b'])
      expect(Object.keys(out.cache)).toEqual(['version', 'tasks', 'ledger'])
      expect(Object.keys(out.ledger)).toEqual(['totalCompleted', 'byBot', 'byDay'])
      expect(serializeTownLedgerCache(parseTownLedgerCache(JSON.parse(text)) as never)).toBe(text)
    })
  })

  describe('localStorage 适配：按主机隔离、只含允许字段、异常静默', () => {
    const cacheA = { version: 1, tasks: { 't-1': { botId: 'bot-alice', roomId: 'room-1', date: '2026-04-03' } }, ledger: { totalCompleted: 1, byBot: { 'bot-alice': { completed: 1, interactionDays: 0 } }, byDay: { '2026-04-03': 1 } } }
    const cacheB = { version: 1, tasks: {}, ledger: { totalCompleted: 0, byBot: {}, byDay: {} } }
    const HOST_A = 'a'.repeat(64)
    const HOST_B = 'b'.repeat(64)

    it('键名为 dsh.pixel.townLedger.<hostId>（含主机哈希，不含 host/URL 明文）；A/B 互不可见', () => {
      expect(LEDGER_STORAGE_PREFIX).toBe('dsh.pixel.townLedger.')
      expect(ledgerStorageKey(HOST_A)).toBe(`dsh.pixel.townLedger.${HOST_A}`)
      expect(ledgerStorageKey(HOST_A)).not.toMatch(/https?:\/\/|\/\//)
      expect(ledgerStorageKey(HOST_A)).not.toContain('host')
      expect(isValidHostId(HOST_A)).toBe(true)
      for (const bad of ['', '  ', 'http://x', 'a/b', undefined, null, 7]) expect(isValidHostId(bad)).toBe(false)
      const storage = memoryStorage()
      expect(writeTownLedgerCache(storage, HOST_A, cacheA)).toBe(true)
      expect(writeTownLedgerCache(storage, HOST_B, cacheB)).toBe(true)
      expect([...storage.data.keys()]).toEqual([ledgerStorageKey(HOST_A), ledgerStorageKey(HOST_B)])
      expect(readTownLedgerCache(storage, HOST_A)).toEqual(cacheA)
      expect(readTownLedgerCache(storage, HOST_B)).toEqual(cacheB)
      expect(readTownLedgerCache(storage, 'c'.repeat(64))).toBeNull()
    })

    it('读：缺失、损坏 JSON、旧版本、形状非法都回退 null；写出的文本只有允许字段', () => {
      const key = ledgerStorageKey(HOST_A)
      const broken = ['', '{nope', JSON.stringify({ ...cacheA, version: 0 }), JSON.stringify({ ...cacheA, tasks: { t: { botId: null, roomId: 'r', date: 'x' } } }), 'null', '[]']
      for (const raw of broken) expect(readTownLedgerCache(memoryStorage({ [key]: raw }), HOST_A), raw).toBeNull()
      const storage = memoryStorage()
      writeTownLedgerCache(storage, HOST_A, cacheA)
      const text = storage.data.get(key) ?? ''
      expect(text).toBe('{"version":1,"tasks":{"t-1":{"botId":"bot-alice","roomId":"room-1","date":"2026-04-03"}},"ledger":{"totalCompleted":1,"byBot":{"bot-alice":{"completed":1,"interactionDays":0}},"byDay":{"2026-04-03":1}}}')
      expect(text).not.toMatch(/goal|summary|title|notes|result|token|cookie|updatedAt/)
    })

    it('写：序列化结果未变不重写（返回 false、写入计数不增）；非法 hostId 或非法缓存不写', () => {
      const storage = memoryStorage()
      expect(writeTownLedgerCache(storage, HOST_A, cacheA)).toBe(true)
      expect(writeTownLedgerCache(storage, HOST_A, cacheA)).toBe(false)
      expect(storage.writes).toBe(1)
      expect(writeTownLedgerCache(storage, HOST_A, { ...cacheA, version: 9 })).toBe(false)
      expect(writeTownLedgerCache(storage, '', cacheA)).toBe(false)
      expect(writeTownLedgerCache(storage, 'https://host', cacheA)).toBe(false)
      expect(storage.writes).toBe(1)
      expect(writeTownLedgerCache(storage, HOST_A, cacheB)).toBe(true)
      expect(storage.writes).toBe(2)
      expect(readTownLedgerCache(storage, HOST_A)).toEqual(cacheB)
    })

    it('存储抛错（读或写）静默：不抛、不阻断', () => {
      const storage = throwingStorage()
      expect(readTownLedgerCache(storage, HOST_A)).toBeNull()
      expect(writeTownLedgerCache(storage, HOST_A, cacheA)).toBe(false)
      const writeOnly = memoryStorage({ [ledgerStorageKey(HOST_A)]: JSON.stringify(cacheA) })
      writeOnly.getItem = (): string | null => {
        throw new Error('blocked')
      }
      expect(readTownLedgerCache(writeOnly, HOST_A)).toBeNull()
      expect(writeTownLedgerCache(writeOnly, HOST_A, cacheB)).toBe(false)
    })
  })

  describe('夹具逐例比对（testdata/pixel-office/ledger）', () => {
    it('六个必备用例与期望一一对应、同序，模块输出等于 expected', () => {
      expect(fixtureCases.cases.map((c) => c.id)).toEqual(['cache-preserves-cleaned-tasks', 'corrupt-cache-recompute', 'done-dedupe-and-timezone', 'stale-version-recompute', 'usage-days-and-invalid-rows', 'usage-missing-degrade'])
      expect(fixtureExpected.results.map((r) => r.id)).toEqual(fixtureCases.cases.map((c) => c.id))
      fixtureCases.cases.forEach((fixture, index) => {
        const out = computeTownLedger({ tasks: fixture.tasks, usage: fixture.usage, cache: fixture.cache, timeZone: fixture.timeZone })
        const { id: _id, ...ledger } = fixtureExpected.results[index] as { id: string } & Record<string, unknown>
        expect(out.ledger, fixture.id).toEqual(ledger)
        expect(JSON.stringify(out), fixture.id).not.toContain('SENTINEL-LEDGER')
        expect(out.cache.version).toBe(1)
      })
    })
  })

  describe('源码扫描', () => {
    const source = readText(new URL('./town-ledger.ts', import.meta.url))
    it('不读宿主时钟 / 随机 / 网络 / 控制台 / 全局存储，不出现中文与任务正文字段名', () => {
      for (const forbidden of ['Date.now', 'Math.random', 'console', 'fetch', 'XMLHttpRequest', 'localStorage', 'process.env', 'require(', 'from \'node:', 'from \'electron']) expect(source).not.toContain(forbidden)
      expect(source).not.toMatch(/[\u4e00-\u9fff]/)
      expect(source).not.toMatch(/\b(goal|summary|title|notes|result)\b/)
    })
    it('版本常量与键前缀固定', () => {
      expect(TOWN_LEDGER_VERSION).toBe(1)
      expect(LEDGER_STORAGE_PREFIX).toBe('dsh.pixel.townLedger.')
    })
  })
})
