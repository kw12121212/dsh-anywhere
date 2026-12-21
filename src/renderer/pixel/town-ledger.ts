// Town ledger (pixel-town-ledger): pure derivation of the local growth ledger from finished room tasks
// and the read-only `usage` response, plus a small host-local storage adapter keyed by the opaque host id.
//
// Rules this module keeps:
// - No DOM / node / Electron imports, no host clock, randomness or network, no logging, no user-facing text.
// - Time and dates only come from the injected IANA time zone and the task `updatedAt`.
// - Only the five task fields id / botId / roomId / status / updatedAt are ever read; no free-text task field can
//   reach the output or the cache.
// - Every malformed input degrades silently: a broken cache is dropped as a whole, a failed or malformed usage
//   response only removes the interaction-day source, and storage errors never throw.

export const TOWN_LEDGER_VERSION = 1
export const LEDGER_STORAGE_PREFIX = 'dsh.pixel.townLedger.'

const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/
const HOUR_KEY = /^\d{4}-\d{2}-\d{2} \d{2}$/
const INTERACTION_KINDS = new Set(['chat', 'group'])
/** The nine-tuple of a usage row: hour, owner index, model index, kind index, input, cacheRead, cacheWrite, output, calls. */
const USAGE_ROW_LENGTH = 9
const USAGE_OWNER_INDEX = 1
const USAGE_MODEL_INDEX = 2
const USAGE_KIND_INDEX = 3
const USAGE_CALLS_INDEX = 8

/** One room task reduced to the five fields the ledger may read. `updatedAt` is the raw value (validated later). */
export interface RoomTaskEntry {
  readonly id: string
  readonly botId: string | null
  readonly roomId: string
  readonly status: string
  readonly updatedAt: unknown
}

/** Per-bot counters; only bots with at least one non-zero counter are listed. */
export interface LedgerBot {
  readonly completed: number
  readonly interactionDays: number
}

export interface TownLedger {
  readonly totalCompleted: number
  readonly byBot: Readonly<Record<string, LedgerBot>>
  readonly byDay: Readonly<Record<string, number>>
}

/** One remembered finished task: ids and the local calendar day only. */
export interface LedgerTaskRecord {
  readonly botId: string | null
  readonly roomId: string
  readonly date: string
}

export interface TownLedgerCache {
  readonly version: number
  readonly tasks: Readonly<Record<string, LedgerTaskRecord>>
  readonly ledger: TownLedger
}

export interface TownLedgerInput {
  readonly tasks: readonly RoomTaskEntry[]
  readonly usage: unknown
  readonly cache: unknown
  readonly timeZone: string
}

export interface TownLedgerOutput {
  readonly ledger: TownLedger
  readonly cache: TownLedgerCache
}

/** The smallest storage surface the adapter needs (the browser's local storage satisfies it). */
export interface LedgerStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

export function codepointCompare(a: string, b: string): number {
  if (a === b) return 0
  return a < b ? -1 : 1
}

function asObject(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function asNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null
}

function asFiniteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

/** Resolved date formatter per time zone; an invalid time zone falls back to UTC. Formatters are cached per zone. */
const dayFormatters = new Map<string, Intl.DateTimeFormat>()
function dayFormatter(timeZone: string): Intl.DateTimeFormat {
  const key = asNonEmptyString(timeZone) ?? 'UTC'
  let formatter = dayFormatters.get(key)
  if (formatter === undefined) {
    try {
      formatter = new Intl.DateTimeFormat('en-US', { timeZone: key, year: 'numeric', month: '2-digit', day: '2-digit' })
    } catch {
      formatter = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' })
    }
    dayFormatters.set(key, formatter)
  }
  return formatter
}

/** Local calendar day `YYYY-MM-DD` of an epoch in the injected time zone (UTC when the zone is invalid). */
export function localDayKey(epochMs: number, timeZone: string): string {
  const parts = dayFormatter(timeZone).formatToParts(new Date(epochMs))
  const pick = (type: string): string => parts.find((part) => part.type === type)?.value ?? ''
  return `${pick('year')}-${pick('month')}-${pick('day')}`
}

/**
 * Reduce `rooms[].tasks` (an id → task map per room) to the five readable fields per task.
 * The task id is `task.id` when it is a non-empty string, otherwise the map key; rooms without a usable id and
 * tasks without any id are skipped. Nothing beyond the five fields is copied.
 */
export function roomTaskList(rooms: unknown): RoomTaskEntry[] {
  const out: RoomTaskEntry[] = []
  for (const rawRoom of Array.isArray(rooms) ? rooms : []) {
    const room = asObject(rawRoom)
    if (room === null) continue
    const roomId = typeof room['id'] === 'string' ? room['id'] : ''
    const tasks = asObject(room['tasks'])
    if (tasks === null) continue
    for (const [key, rawTask] of Object.entries(tasks)) {
      const task = asObject(rawTask)
      if (task === null) continue
      const id = asNonEmptyString(task['id']) ?? (key.trim() !== '' ? key : null)
      if (id === null) continue
      const status = typeof task['status'] === 'string' ? task['status'] : ''
      out.push({ id, botId: asNonEmptyString(task['botId']), roomId, status, updatedAt: task['updatedAt'] })
    }
  }
  return out
}

/** Validate a cache object shape; any violation makes the whole cache unusable (returns null). */
export function parseTownLedgerCache(value: unknown): TownLedgerCache | null {
  const cache = asObject(value)
  if (cache === null) return null
  if (cache['version'] !== TOWN_LEDGER_VERSION) return null
  const keys = Object.keys(cache)
  if (keys.length !== 3 || !('tasks' in cache) || !('ledger' in cache) || !('version' in cache)) return null
  const rawTasks = asObject(cache['tasks'])
  if (rawTasks === null) return null
  const tasks: Record<string, LedgerTaskRecord> = {}
  for (const id of Object.keys(rawTasks).sort(codepointCompare)) {
    if (id.trim() === '') return null
    const record = asObject(rawTasks[id])
    if (record === null) return null
    const recordKeys = Object.keys(record)
    if (recordKeys.length !== 3 || !('botId' in record) || !('roomId' in record) || !('date' in record)) return null
    const botId = record['botId']
    if (botId !== null && asNonEmptyString(botId) === null) return null
    const roomId = asNonEmptyString(record['roomId'])
    const date = record['date']
    if (roomId === null || typeof date !== 'string' || !DAY_KEY.test(date)) return null
    tasks[id] = { botId: botId as string | null, roomId, date }
  }
  const ledger = parseLedgerShape(cache['ledger'])
  return ledger === null ? null : { version: TOWN_LEDGER_VERSION, tasks, ledger }
}

function parseLedgerShape(value: unknown): TownLedger | null {
  const ledger = asObject(value)
  if (ledger === null) return null
  const keys = Object.keys(ledger)
  if (keys.length !== 3 || !('byBot' in ledger) || !('byDay' in ledger) || !('totalCompleted' in ledger)) return null
  if (!isNonNegativeInteger(ledger['totalCompleted'])) return null
  const rawByBot = asObject(ledger['byBot'])
  const rawByDay = asObject(ledger['byDay'])
  if (rawByBot === null || rawByDay === null) return null
  const byBot: Record<string, LedgerBot> = {}
  for (const botId of Object.keys(rawByBot).sort(codepointCompare)) {
    if (asNonEmptyString(botId) === null) return null
    const bot = asObject(rawByBot[botId])
    if (bot === null) return null
    const botKeys = Object.keys(bot)
    if (botKeys.length !== 2 || !isNonNegativeInteger(bot['completed']) || !isNonNegativeInteger(bot['interactionDays'])) return null
    byBot[botId] = { completed: bot['completed'], interactionDays: bot['interactionDays'] }
  }
  const byDay: Record<string, number> = {}
  for (const date of Object.keys(rawByDay).sort(codepointCompare)) {
    if (!DAY_KEY.test(date)) return null
    const count = rawByDay[date]
    if (!isNonNegativeInteger(count) || count === 0) return null
    byDay[date] = count
  }
  return { totalCompleted: ledger['totalCompleted'], byBot, byDay }
}

/** One (bot, local day) pair read from a usage response. */
export interface UsageRow {
  readonly botId: string
  readonly date: string
}

/**
 * Collect (botId, day) pairs from a usage response; every malformed row is skipped, a malformed response yields an
 * empty list. Exported for the town daily news (pixel-town-daily-news), which re-derives hearts per day from the same
 * rows; the parsing and the degrade behaviour are unchanged.
 */
export function usageBotDays(usage: unknown): UsageRow[] {
  const out: UsageRow[] = []
  const value = asObject(usage)
  if (value === null) return out
  const owners = value['owners']
  const models = value['models']
  const kinds = value['kinds']
  const rows = value['rows']
  if (!Array.isArray(owners) || !Array.isArray(kinds) || !Array.isArray(rows)) return out
  // A missing or non-array `models` counts as empty: every row's model index is then out of range and skipped.
  const modelCount = Array.isArray(models) ? models.length : 0
  for (const row of rows) {
    if (!Array.isArray(row) || row.length < USAGE_ROW_LENGTH) continue
    const hour = row[0]
    const ownerIdx = row[USAGE_OWNER_INDEX]
    const modelIdx = row[USAGE_MODEL_INDEX]
    const kindIdx = row[USAGE_KIND_INDEX]
    const calls = row[USAGE_CALLS_INDEX]
    if (typeof hour !== 'string' || !HOUR_KEY.test(hour)) continue
    // usage-endpoints: hour / owner / model / kind indices must all be valid, otherwise the whole row is skipped.
    if (!isNonNegativeInteger(ownerIdx) || !isNonNegativeInteger(kindIdx)) continue
    if (!isNonNegativeInteger(modelIdx) || modelIdx >= modelCount) continue
    const owner = asObject(owners[ownerIdx])
    const kind = kinds[kindIdx]
    if (owner === null || owner['kind'] !== 'bot') continue
    const botId = asNonEmptyString(owner['id'])
    if (botId === null) continue
    if (typeof kind !== 'string' || !INTERACTION_KINDS.has(kind)) continue
    if (typeof calls !== 'number' || !Number.isInteger(calls) || calls <= 0) continue
    out.push({ botId, date: hour.slice(0, 10) })
  }
  return out
}

/**
 * Derive the ledger. Finished tasks (`status === 'done'`, usable id / roomId / finite updatedAt) are deduplicated by
 * id: the cache record wins over a fresh one, and duplicates inside one input are resolved deterministically by the
 * codepoint order of (id, roomId, botId, date). Malformed tasks and non-done tasks are skipped. Interaction days come
 * from the usage rows per bot and are de-duplicated per day; a missing usage source contributes zero days.
 */
export function computeTownLedger(input: TownLedgerInput): TownLedgerOutput {
  const cache = parseTownLedgerCache(input.cache)
  const zone = input.timeZone
  const fresh = new Map<string, LedgerTaskRecord>()
  // Defensive: a malformed non-array tasks value is treated as empty instead of throwing.
  const candidates = (Array.isArray(input.tasks) ? input.tasks : [])
    .filter((task) => task.status === 'done' && task.id.trim() !== '' && asNonEmptyString(task.roomId) !== null)
    .map((task) => {
      const updatedAt = asFiniteNumber(task.updatedAt)
      return updatedAt === null ? null : { id: task.id, botId: asNonEmptyString(task.botId), roomId: task.roomId, date: localDayKey(updatedAt, zone) }
    })
    .filter((record): record is { id: string; botId: string | null; roomId: string; date: string } => record !== null)
    .sort((a, b) => codepointCompare(a.id, b.id) || codepointCompare(a.roomId, b.roomId) || codepointCompare(a.botId ?? '', b.botId ?? '') || codepointCompare(a.date, b.date))
  for (const record of candidates) if (!fresh.has(record.id)) fresh.set(record.id, { botId: record.botId, roomId: record.roomId, date: record.date })

  // The remembered record wins for the same id; everything else comes from the current input.
  const merged: Record<string, LedgerTaskRecord> = {}
  const ids = [...new Set([...fresh.keys(), ...Object.keys(cache?.tasks ?? {})])].sort(codepointCompare)
  for (const id of ids) {
    const remembered = cache?.tasks[id]
    merged[id] = remembered ?? (fresh.get(id) as LedgerTaskRecord)
  }

  const totalCompleted = Object.keys(merged).length
  const byDayCounter = new Map<string, number>()
  const completedByBot = new Map<string, number>()
  for (const id of Object.keys(merged)) {
    const record = merged[id] as LedgerTaskRecord
    byDayCounter.set(record.date, (byDayCounter.get(record.date) ?? 0) + 1)
    if (record.botId !== null) completedByBot.set(record.botId, (completedByBot.get(record.botId) ?? 0) + 1)
  }
  const daysByBot = new Map<string, Set<string>>()
  for (const row of usageBotDays(input.usage)) {
    const days = daysByBot.get(row.botId)
    if (days === undefined) daysByBot.set(row.botId, new Set([row.date]))
    else days.add(row.date)
  }
  const byBot: Record<string, LedgerBot> = {}
  for (const botId of [...new Set([...completedByBot.keys(), ...daysByBot.keys()])].sort(codepointCompare)) {
    const completed = completedByBot.get(botId) ?? 0
    const interactionDays = daysByBot.get(botId)?.size ?? 0
    if (completed === 0 && interactionDays === 0) continue
    byBot[botId] = { completed, interactionDays }
  }
  const byDay: Record<string, number> = {}
  for (const date of [...byDayCounter.keys()].sort(codepointCompare)) byDay[date] = byDayCounter.get(date) ?? 0
  const ledger: TownLedger = { totalCompleted, byBot, byDay }
  return { ledger, cache: { version: TOWN_LEDGER_VERSION, tasks: merged, ledger } }
}

/** Storage key of the ledger for one host: the prefix plus the opaque host id, never a URL or host name. */
export function ledgerStorageKey(hostId: string): string {
  return `${LEDGER_STORAGE_PREFIX}${hostId}`
}

export function isValidHostId(hostId: unknown): hostId is string {
  return asNonEmptyString(hostId) !== null && !/[/:]/.test(hostId as string)
}

/** Read and validate the cache of one host; missing, broken, stale or unreadable storage yields null and never throws. */
export function readTownLedgerCache(storage: LedgerStorage, hostId: string): TownLedgerCache | null {
  if (!isValidHostId(hostId)) return null
  let raw: string | null
  try {
    raw = storage.getItem(ledgerStorageKey(hostId))
  } catch {
    return null
  }
  if (typeof raw !== 'string') return null
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  return parseTownLedgerCache(parsed)
}

/**
 * Serialize and store the cache of one host. Returns false (and writes nothing) for an invalid host id, an
 * unchanged serialized value, a cache that does not validate, or a storage error; never throws.
 */
export function writeTownLedgerCache(storage: LedgerStorage, hostId: string, cache: TownLedgerCache): boolean {
  if (!isValidHostId(hostId)) return false
  const valid = parseTownLedgerCache(cache)
  if (valid === null) return false
  const key = ledgerStorageKey(hostId)
  const serialized = serializeTownLedgerCache(valid)
  try {
    const current = storage.getItem(key)
    if (current === serialized) return false
    storage.setItem(key, serialized)
    return true
  } catch {
    return false
  }
}

/** Deterministic JSON: keys in codepoint order, so equal caches always serialize to the same text. */
export function serializeTownLedgerCache(cache: TownLedgerCache): string {
  return JSON.stringify(cache)
}
