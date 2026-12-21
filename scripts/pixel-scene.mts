// 场景规格与 golden 夹具校验（回归门禁）。
//
// 校验对象（testdata/pixel-office/）：
//   scene-spec.json           跨端中立的场景规格，三端 core 共读参数与规则 id
//   fixtures-manifest.json    夹具来源清单：类别、来源、依据、版本形态、已知缺口、所覆盖的规则 id
//   fixtures/<规则>/          规则夹具（合成变体，真实信封形态的 state / live / previous-scene）
//   expected/                 少量可手算的期望快照
//   farm/                     农场作物模型的跨端对齐夹具：cases.json 输入、expected.json 期望（checkFarmFixtures）
//   ledger/                   本机成长账本的跨端对齐夹具：cases.json 输入、expected.json 期望（checkLedgerFixtures）
// 另校验 assets/pixel/town-projects.json（小镇发展项目表：结构、门槛严格递增、基准六项锁定、瓦片存在于图集，checkTownProjects）
//
// 约定：只断言规格与夹具的结构与一致性，不实现房间装箱、走廊生成、A 星寻路与错位推进——
// Windows 实现才是场景逻辑的参考实现，校验脚本不得成为第四份实现。
//
// 用法：node scripts/pixel-scene.mts

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const PIXEL_OFFICE_DIR = join('testdata', 'pixel-office')
export const SPEC_FILE = join(PIXEL_OFFICE_DIR, 'scene-spec.json')
export const MANIFEST_FILE = join(PIXEL_OFFICE_DIR, 'fixtures-manifest.json')
export const FIXTURES_DIR = join(PIXEL_OFFICE_DIR, 'fixtures')
export const EXPECTED_DIR = join(PIXEL_OFFICE_DIR, 'expected')
export const DSBOT_DIR = join('testdata', 'dsbot')
export const FRAMES_FILE = join('assets', 'pixel', 'generated', 'frames.json')
export const BITMAP_FILE = join('assets', 'pixel', 'generated', 'atlas.bin')

/** 规格必须齐备的十一个分区，缺一或多一都算违例。 */
export const PARTITIONS = ['ambient', 'conflict', 'degrade', 'interaction', 'layout', 'model', 'pathfinding', 'scale', 'serialization', 'states', 'visiting'] as const
/** 设计要求的 7 个状态：优先级表与状态判定规则都必须逐个覆盖。 */
export const STATUS_STATES = ['idle', 'working', 'waiting', 'paused', 'error', 'offline', 'done'] as const
/** 不得留实现自定的规则：缺任何一条，三端就会产出同样合法但不同的结果。 */
export const REQUIRED_RULE_IDS = [
  'ambient-spawn',
  'ambient-anchors',
  'ambient-behavior',
  'ambient-collision',
  'model-scene-purity',
  'model-tick',
  'model-home-resolution',
  'layout-room-order',
  'layout-block-order',
  'layout-block-street',
  'layout-block-streets',
  'layout-plaza-and-roads',
  'layout-town-bounds',
  'layout-door',
  'layout-walkable',
  'layout-seat-assignment',
  'layout-visitor-seats',
  'pathfinding-heuristic',
  'pathfinding-neighbor-order',
  'pathfinding-tie-break',
  'pathfinding-insertion-order',
  'pathfinding-parent-update',
  'pathfinding-cross-block',
  'visiting-delegation',
  'visiting-priority',
  'conflict-processing-order',
  'conflict-occupied-cell',
  'conflict-sidestep',
  'interaction-facing-priority',
  'interaction-speaking-turn',
  'interaction-delegation-turn',
  'interaction-waiting-raise',
  'states-idle-stroll',
  'states-priority',
  'states-moving',
  'serialization-codepoint-order',
  'serialization-key-order',
  'serialization-integer-coordinates',
] as const
/** 确定性规则的参数取值：三端只读这些参数，改动任何一项都会让三端漂移，必须被断言锁住。 */
export const REQUIRED_RULE_PARAMS: Readonly<Record<string, Readonly<Record<string, number | string>>>> = {
  'model-tick': { initialTick: 0, step: 1 },
  'model-home-resolution': { step1: 'floor-of-bot-has-room', step2: 'min-room-id-global', step3: 'open-floor', tieBreak: 'room-id-codepoint-asc' },
  'layout-grid-coordinates': { originX: 0, originY: 0, tileSize: 16 },
  'layout-room-size': { minSeatRows: 1, seatColumnStride: 2, seatColumns: 2, seatRowStride: 5, wallThickness: 1 },
  'layout-room-order': { order: 'room-id-codepoint-asc' },
  'layout-block-order': { order: 'section-array-order', roomOrder: 'room-id-codepoint-asc', emptyBlock: 'no-width' },
  'layout-block-street': { maxPerSide: 6, maxPerStreet: 12, gapWidth: 1, sideOrder: 'north-south' },
  'layout-block-streets': { streetGapRows: 1, branchRoadWidth: 1, streetWidth: 1 },
  'layout-plaza-and-roads': { plazaGapWidth: 1, mainRoadRow: 'plaza-middle-row', mainRoadWidth: 1 },
  'layout-town-bounds': { origin: 'normalize-min-to-zero' },
  'layout-door': { wall: 'street-facing' },
  'layout-walkable': { furniture: 'decorative', stroll: 'exclude-placed-furniture-cells', walkable: 'room-interior,door,road,open-area' },
  'layout-seat-assignment': { order: 'bot-id-codepoint-asc' },
  'layout-visitor-seats': { capacity: 'interior-width', order: 'bot-id-codepoint-asc', overflow: 'queue-outside-door-along-street' },
  'pathfinding-astar': { connectivity: 'four', stepCost: 1 },
  'pathfinding-heuristic': { heuristic: 'manhattan' },
  'pathfinding-neighbor-order': { neighborOrder: 'up,right,down,left' },
  'pathfinding-tie-break': { tieBreak: 'f,h,insertion' },
  'pathfinding-insertion-order': { firstInsertion: 0 },
  'pathfinding-parent-update': { closedReopen: 'never', parentUpdate: 'strictly-better-only' },
  'pathfinding-cross-block': { movement: 'town-map-step', floorSwitch: 'target-block', teleport: 'none' },
  'visiting-delegation': { pick: 'startedAt-max', terminalStatuses: 'done,failed,stopped', tieBreak: 'room-id-codepoint-asc' },
  'visiting-priority': { priority: 'delegation,work-room-change,joined-room,removed-from-room' },
  'ambient-spawn': {
    array: "ambient",
    arrayOrder: "codepoint-asc",
    blockScope: "blocks-with-rooms",
    blockSpeciesCycle: "dog,butterfly",
    plazaCreatures: "cat,bird"
  },
  'ambient-anchors': {
    alertCell: "room.x+floor((room.width-1)/2),room.y-1",
    benchCells: "openArea.x+1,openArea.bottom;openArea.x+width-2,openArea.bottom",
    birdAnchor: "nearest-tree-to-plaza-centre-tie-y-x-else-plaza-centre",
    blockAnchor: "corridorColumns[i].x,corridorRows[0].y",
    butterflyAnchor: "nearest-meadow-to-block-anchor-tie-y-x-else-none",
    catAnchor: "bench0-right-if-inside-open-area-else-plaza-centre",
    lampCells: "corridor-rows-both-sides-first-meadow-not-alert-not-tree",
    lampColumnStride: 6,
    treeCells: "town-cell-void-and-(x*treeHashX+y*treeHashY)%treeHashModulus==0-not-alert",
    treeHashModulus: 17,
    treeHashX: 13,
    treeHashY: 29
  },
  'ambient-behavior': {
    birdRadius: 2,
    birdTerrain: "meadow",
    butterflyRadius: 4,
    butterflyTerrain: "meadow",
    catRadius: 2,
    catTerrain: "open-floor",
    directionOrder: "up,right,down,left",
    dogRadius: 6,
    dogTerrain: "corridor,open-floor,meadow",
    encoding: "utf8",
    facingDefault: "down",
    hash: "fnv1a32",
    hashInput: "ambientId:stepIndex",
    patrol: "dog,butterfly",
    stationary: "cat,bird",
    stepIntervalTicks: 20
  },
  'ambient-collision': {
    order: "ambient-id-codepoint-asc",
    previousMissing: "place-at-anchor-no-move",
    relocateFallback: "cell-null-then-return-to-anchor-if-free",
    relocateOrder: "up,right,down,left",
    relocateSearch: "allowed-cells-by-manhattan-then-y-then-x-asc",
    sameTickGuard: "prev.tick<tick-else-copy-prev",
    staleCell: "return-to-anchor-if-not-allowed",
    yield: "stay-if-target-occupied-by-bot-agent-ambient-bench-tree-lamp-or-out-of-terrain"
  },
  'conflict-processing-order': { order: 'bot-id-codepoint-asc' },
  'conflict-occupied-cell': { waitIncrement: 1 },
  'conflict-occupancy-scope': { scope: 'town' },
  'conflict-sidestep': { maxWaitTicks: 8, sidestepOrder: 'up,right,down,left' },
  'interaction-facing-priority': { noPrevious: 'default-facing', priority: 'displacement,speaking,new-delegation,retain-previous' },
  'interaction-speaking-turn': {
    directionOrder: 'up,right,down,left',
    directionToward: 'dominant-axis-x-first',
    listenerFacing: 'toward-speaker',
    multipleSpeakers: 'bot-id-codepoint-asc',
    noTarget: 'next-priority',
    sameBuilding: 'current-room-id-and-cell-in-room',
    speakerFacing: 'majority-of-other-bots'
  },
  'interaction-delegation-turn': {
    directionToward: 'dominant-axis-x-first',
    newWhen: 'startedAt-greater-than-previous',
    pick: 'active-startedAt-max-tie-room-id-codepoint-asc',
    previousField: 'SceneBot.delegationStartedAt',
    previousMissing: 'zero',
    source: 'live.work.delegations',
    target: 'target-room-door',
    terminalStatuses: 'done,failed,stopped'
  },
  'interaction-waiting-raise': {
    assignment: 'waiting-bot-id-codepoint-asc',
    exclude: 'interior-excluding-top-visitor-row-room-seats-and-placed-furniture',
    noRoom: 'keep-normal-target',
    order: 'manhattan-to-door-asc-then-y-asc-then-x-asc',
    overflow: 'keep-normal-target',
    source: 'states-waiting',
    targetRoom: 'current-room-id'
  },
  'states-idle-stroll': {
    intervalTicks: 40,
    minSteps: 1,
    maxSteps: 3,
    directionOrder: 'up,right,down,left',
    hash: 'fnv1a32',
    hashEncoding: 'utf8',
    hashInput: 'botId:segmentIndex',
    startParity: 'even',
    directionShift: 1,
    stepsShift: 3,
    openAreaRadius: 2,
    furnitureOrder: 'plant,sofa,goal-bar,sticky-wall,seat-desk,whiteboard',
    furniturePlacement:
      'plant@interior.bottom-right;sofa@interior.bottom-left;goal-bar@door.x,interior.top;sticky-wall@interior.top-right;seat-desk@seat(seat.x,seat.y+1)+monitor(seat.x+1,seat.y+1);whiteboard@interior.top-left',
    furnitureFit: 'inside-room-interior-not-door;priority-first-come;already-occupied-omitted;seat-desk-pair-both-or-none',
    furnitureEffect: 'exclude-placed-furniture-cells-from-stroll-only'
  },
  'states-priority': { priority: 'error,offline,paused,waiting,working,done,idle' },
  'states-done': { doneStatus: 'done', doneTicks: 4 },
  'states-moving': { defaultFacing: 'down', facings: 'up,right,down,left' },
  'scale-overview-scroll-threshold': { overviewScrollThreshold: 12 },
  'serialization-json-only': { bom: 'none', carrier: 'json', encoding: 'utf-8' },
  'serialization-key-order': { keyOrder: 'codepoint-asc' },
  'serialization-codepoint-order': { ordering: 'codepoint' },
}
export const FIXTURE_KINDS = ['rule', 'shape'] as const
export const FIXTURE_ORIGINS = ['measured-redacted', 'source-verified', 'synthetic'] as const
export const FIXTURE_FILE_KEYS = ['live', 'previousScene', 'state'] as const
/** 凭据类键名：命中且值为字符串时必须是占位符。 */
export const SENSITIVE_WORDS = ['token', 'cookie', 'password', 'passwd', 'authorization', 'apikey', 'secret', 'credential'] as const
/** 规格陈述里不得出现的留白措辞。 */
export const FORBIDDEN_PHRASES = ['实现自定', '自行决定', '由实现决定', '待定', 'TBD', 'TODO'] as const
/** 坐标字段：必须是整数。 */
export const COORDINATE_KEYS = ['x', 'y', 'xFrom', 'xTo', 'yFrom', 'yTo'] as const
/** 脱敏占位符：命中凭据键名的字符串值必须是其中之一。 */
export const PLACEHOLDER_PATTERNS: readonly RegExp[] = [
  /^$/,
  /^<redacted[^>]*>$/,
  /^\[secret\]$/,
  /^\[hidden until vault unlocks\]$/,
  /^\*+$/,
  /^REDACTED$/i,
]
/** 违规列表的展示上限：超出时补一条「另有 N 处同类违例未列出」，不静默截断。 */
export const VIOLATION_DISPLAY_LIMIT = 20

const KEBAB_CASE = /^[a-z0-9]+(-[a-z0-9]+)*$/

/** 码点字典序：按 Unicode 码点逐字符比较，禁用区域敏感与规范等价比较。 */
export function codepointCompare(a: string, b: string): number {
  const ca = Array.from(a)
  const cb = Array.from(b)
  const len = Math.min(ca.length, cb.length)
  for (let k = 0; k < len; k++) {
    const x = ca[k]!.codePointAt(0)!
    const y = cb[k]!.codePointAt(0)!
    if (x !== y) return x - y
  }
  return ca.length - cb.length
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function toPosix(path: string): string {
  return path.replace(/\\/g, '/')
}

function capViolations(violations: string[]): string[] {
  if (violations.length <= VIOLATION_DISPLAY_LIMIT) return violations
  const shown = violations.slice(0, VIOLATION_DISPLAY_LIMIT)
  shown.push(`另有 ${violations.length - VIOLATION_DISPLAY_LIMIT} 处同类违例未列出`)
  return shown
}

/** 扫描 JSON 原文，报告键序不是码点升序的对象。 */
export function findKeyOrderIssues(text: string): string[] {
  const issues: string[] = []
  let i = 0
  const n = text.length

  const skipWs = (): void => {
    while (i < n) {
      const c = text[i]
      if (c === ' ' || c === '\n' || c === '\r' || c === '\t') i++
      else break
    }
  }

  const readString = (): string => {
    let j = i + 1
    let raw = ''
    while (j < n) {
      const c = text[j]!
      if (c === '\\') {
        raw += c + (text[j + 1] ?? '')
        j += 2
        continue
      }
      if (c === '"') {
        i = j + 1
        return JSON.parse(`"${raw}"`) as string
      }
      raw += c
      j++
    }
    throw new Error('JSON 字符串未闭合')
  }

  const parseValue = (path: string): void => {
    skipWs()
    const c = text[i]
    if (c === '{') {
      i++
      const keys: string[] = []
      skipWs()
      if (text[i] === '}') {
        i++
        return
      }
      for (;;) {
        skipWs()
        if (text[i] !== '"') throw new Error(`JSON 对象键必须是字符串（${path}）`)
        const key = readString()
        keys.push(key)
        skipWs()
        if (text[i] !== ':') throw new Error(`JSON 对象键后缺少冒号（${path}）`)
        i++
        parseValue(path === '' ? key : `${path}.${key}`)
        skipWs()
        if (text[i] === ',') {
          i++
          continue
        }
        if (text[i] === '}') {
          i++
          break
        }
        throw new Error(`JSON 对象结构非法（${path}）`)
      }
      const sorted = [...keys].sort(codepointCompare)
      if (keys.length > 1 && keys.some((key, index) => key !== sorted[index])) {
        issues.push(`${path === '' ? '(根)' : path} 的键序不是码点升序：${keys.join('、')}`)
      }
      return
    }
    if (c === '[') {
      i++
      skipWs()
      if (text[i] === ']') {
        i++
        return
      }
      let index = 0
      for (;;) {
        parseValue(`${path}[${index}]`)
        index++
        skipWs()
        if (text[i] === ',') {
          i++
          continue
        }
        if (text[i] === ']') {
          i++
          break
        }
        throw new Error(`JSON 数组结构非法（${path}）`)
      }
      return
    }
    if (c === '"') {
      readString()
      return
    }
    const start = i
    while (i < n && !',]} \n\r\t'.includes(text[i]!)) i++
    if (start === i) throw new Error(`JSON 值非法（${path}）`)
  }

  parseValue('')
  return issues
}

function readJsonFile(repoRoot: string, relative: string, checkKeyOrder = true): { value: unknown; violations: string[] } {
  const absolute = join(repoRoot, relative)
  const label = toPosix(relative)
  if (!existsSync(absolute)) return { value: undefined, violations: [`缺少文件 ${label}`] }
  const buffer = readFileSync(absolute)
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return { value: undefined, violations: [`${label} 带 UTF-8 BOM`] }
  }
  const text = buffer.toString('utf8')
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (error) {
    return { value: undefined, violations: [`${label} 不是合法 JSON：${(error as Error).message}`] }
  }
  const violations = checkKeyOrder ? findKeyOrderIssues(text).map((issue) => `${label} ${issue}`) : []
  return { value, violations }
}

function listJsonFiles(dir: string): string[] {
  const out: string[] = []
  const walk = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile() && entry.name.endsWith('.json')) out.push(toPosix(full))
    }
  }
  if (existsSync(dir)) walk(dir)
  return out.sort(codepointCompare)
}

function splitKeyWords(key: string): string[] {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[._\-\s]+/)
    .filter((word) => word.length > 0)
    .map((word) => word.toLowerCase())
}

/** 键名是否命中凭据词（单数或复数，按点号、下划线、连字符与驼峰分词）。 */
export function isSensitiveKey(key: string): boolean {
  const words = splitKeyWords(key)
  const joined = words.join('')
  return SENSITIVE_WORDS.some((word) => words.includes(word) || words.includes(`${word}s`) || joined === word || joined === `${word}s`)
}

export function isPlaceholder(value: string): boolean {
  return PLACEHOLDER_PATTERNS.some((pattern) => pattern.test(value))
}

/** 敏感字段扫描：命中凭据键名且值为字符串（或字符串数组）时，值必须是占位符。 */
export function collectSensitiveViolations(value: unknown, path: string, out: string[], label: string): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => collectSensitiveViolations(item, `${path}[${index}]`, out, label))
    return
  }
  if (!isPlainObject(value)) return
  for (const key of Object.keys(value)) {
    const child = value[key]
    const childPath = path === '' ? key : `${path}.${key}`
    if (isSensitiveKey(key)) {
      if (typeof child === 'string' && !isPlaceholder(child)) {
        out.push(`${label} 敏感键 ${childPath} 的值不是占位符`)
      } else if (Array.isArray(child)) {
        child.forEach((item, index) => {
          if (typeof item === 'string' && !isPlaceholder(item)) {
            out.push(`${label} 敏感键 ${childPath}[${index}] 的值不是占位符`)
          }
        })
      }
    }
    collectSensitiveViolations(child, childPath, out, label)
  }
}

interface SpecRule {
  id: string
  statement: string
  params: Record<string, unknown>
}

interface SpecShape {
  partitions: Record<string, { rules: SpecRule[] }>
}

function checkSpec(spec: unknown, repoRoot: string): { ruleIds: Set<string>; rules: Map<string, SpecRule>; violations: string[] } {
  const violations: string[] = []
  const ruleIds = new Set<string>()
  const rules = new Map<string, SpecRule>()
  if (!isPlainObject(spec)) {
    return { ruleIds, rules, violations: ['scene-spec.json 顶层不是对象'] }
  }
  const partitions = (spec as Record<string, unknown>).partitions
  if (!isPlainObject(partitions)) {
    return { ruleIds, rules, violations: ['scene-spec.json 缺少 partitions 对象'] }
  }
  const present = Object.keys(partitions).sort(codepointCompare)
  const expected = [...PARTITIONS].sort(codepointCompare)
  if (present.length !== expected.length || present.some((name, index) => name !== expected[index])) {
    violations.push(`scene-spec.json 的分区集合应为 ${expected.join('、')}，实际为 ${present.join('、')}`)
  }
  for (const name of present) {
    const partition = partitions[name]
    if (!isPlainObject(partition) || !Array.isArray(partition.rules) || partition.rules.length === 0) {
      violations.push(`scene-spec.json 分区 ${name} 的 rules 必须是非空数组`)
      continue
    }
    partition.rules.forEach((raw, index) => {
      const where = `scene-spec.json 分区 ${name} 第 ${index + 1} 条规则`
      if (!isPlainObject(raw)) {
        violations.push(`${where} 不是对象`)
        return
      }
      const id = raw.id
      const statement = raw.statement
      const params = raw.params
      if (typeof id !== 'string' || !KEBAB_CASE.test(id)) {
        violations.push(`${where} 的 id 必须是 kebab-case 字符串`)
        return
      }
      if (ruleIds.has(id)) {
        violations.push(`scene-spec.json 规则 id 重复：${id}`)
        return
      }
      ruleIds.add(id)
      if (typeof statement !== 'string' || statement.trim().length === 0) {
        violations.push(`scene-spec.json 规则 ${id} 的 statement 必须是非空字符串`)
      } else {
        for (const phrase of FORBIDDEN_PHRASES) {
          if (statement.includes(phrase)) violations.push(`scene-spec.json 规则 ${id} 的 statement 含留白措辞「${phrase}」`)
        }
      }
      if (!isPlainObject(params)) {
        violations.push(`scene-spec.json 规则 ${id} 的 params 必须是对象`)
      } else {
        for (const key of Object.keys(params)) {
          const value = params[key]
          if (typeof value === 'string') continue
          if (typeof value === 'number' && Number.isInteger(value)) continue
          violations.push(`scene-spec.json 规则 ${id} 的 params.${key} 只能是整数或字符串`)
        }
      }
      rules.set(id, { id, statement: typeof statement === 'string' ? statement : '', params: isPlainObject(params) ? params : {} })
    })
  }
  for (const id of REQUIRED_RULE_IDS) {
    if (!ruleIds.has(id)) violations.push(`scene-spec.json 缺少不得留实现自定的规则 ${id}`)
  }
  for (const [id, expected] of Object.entries(REQUIRED_RULE_PARAMS)) {
    const rule = rules.get(id)
    if (rule === undefined) {
      violations.push(`scene-spec.json 缺少需要锁定参数的规则 ${id}`)
      continue
    }
    for (const [key, value] of Object.entries(expected)) {
      const actual = rule.params[key]
      if (actual !== value) {
        violations.push(`scene-spec.json 规则 ${id} 的 params.${key} 必须是 ${JSON.stringify(value)}，实际为 ${JSON.stringify(actual ?? null)}`)
      }
    }
  }

  const priority = rules.get('states-priority')?.params.priority
  if (typeof priority !== 'string') {
    violations.push('scene-spec.json 规则 states-priority 的 params.priority 必须是字符串')
  } else {
    const order = priority.split(',')
    if (order.length !== STATUS_STATES.length || new Set(order).size !== order.length) {
      violations.push(`scene-spec.json 规则 states-priority 的状态表必须恰好覆盖 ${STATUS_STATES.length} 个状态且不重复：${priority}`)
    } else {
      const missing = STATUS_STATES.filter((state) => !order.includes(state))
      if (missing.length > 0) violations.push(`scene-spec.json 规则 states-priority 缺状态：${missing.join('、')}`)
    }
  }
  for (const state of STATUS_STATES) {
    if (!ruleIds.has(`states-${state}`)) violations.push(`scene-spec.json 缺少状态判定规则 states-${state}`)
  }

  const appearance = rules.get('model-appearance-from-atlas')?.params
  if (appearance === undefined) {
    violations.push('scene-spec.json 缺少规则 model-appearance-from-atlas')
  } else {
    if (appearance.frames !== toPosix(FRAMES_FILE)) violations.push(`scene-spec.json 规则 model-appearance-from-atlas 的 params.frames 必须是 ${toPosix(FRAMES_FILE)}`)
    if (appearance.bitmap !== toPosix(BITMAP_FILE)) violations.push(`scene-spec.json 规则 model-appearance-from-atlas 的 params.bitmap 必须是 ${toPosix(BITMAP_FILE)}`)
  }
  for (const relative of [FRAMES_FILE, BITMAP_FILE]) {
    if (!existsSync(join(repoRoot, relative))) violations.push(`scene-spec.json 引用的 ${toPosix(relative)} 不存在`)
  }

  return { ruleIds, rules, violations }
}

function checkFramesAgainstSpec(repoRoot: string, violations: string[]): void {
  const absolute = join(repoRoot, FRAMES_FILE)
  if (!existsSync(absolute)) return
  let frames: unknown
  try {
    frames = JSON.parse(readFileSync(absolute, 'utf8'))
  } catch (error) {
    violations.push(`${toPosix(FRAMES_FILE)} 不是合法 JSON：${(error as Error).message}`)
    return
  }
  if (!isPlainObject(frames) || !isPlainObject(frames.character)) {
    violations.push(`${toPosix(FRAMES_FILE)} 缺少 character 对象`)
    return
  }
  const character = frames.character as Record<string, unknown>
  const derivation = character.derivation
  const stateAnims = isPlainObject(derivation) ? derivation.stateAnims : undefined
  if (!isPlainObject(stateAnims)) {
    violations.push(`${toPosix(FRAMES_FILE)} 缺少 character.derivation.stateAnims`)
    return
  }
  const anims = new Set<string>()
  if (Array.isArray(character.frames)) {
    for (const frame of character.frames) {
      if (isPlainObject(frame) && typeof frame.anim === 'string') anims.add(frame.anim)
    }
  }
  for (const state of STATUS_STATES) {
    const anim = stateAnims[state]
    if (typeof anim !== 'string') {
      violations.push(`${toPosix(FRAMES_FILE)} 的 stateAnims 缺状态 ${state}`)
      continue
    }
    if (!anims.has(anim)) violations.push(`${toPosix(FRAMES_FILE)} 的 stateAnims.${state} 指向不存在的动作 ${anim}`)
  }
}

interface ManifestEntry {
  id: string
  kind: string
  origin: string
  files: Record<string, string>
  coversRules: string[]
}

function checkManifest(manifest: unknown, ruleIds: Set<string>, repoRoot: string): { entries: ManifestEntry[]; violations: string[] } {
  const violations: string[] = []
  const entries: ManifestEntry[] = []
  if (!isPlainObject(manifest) || !Array.isArray(manifest.fixtures) || manifest.fixtures.length === 0) {
    return { entries, violations: ['fixtures-manifest.json 的 fixtures 必须是非空数组'] }
  }
  const seen = new Set<string>()
  manifest.fixtures.forEach((raw, index) => {
    const where = `fixtures-manifest.json 第 ${index + 1} 条`
    if (!isPlainObject(raw)) {
      violations.push(`${where} 不是对象`)
      return
    }
    const id = raw.id
    if (typeof id !== 'string' || !KEBAB_CASE.test(id)) {
      violations.push(`${where} 的 id 必须是 kebab-case 字符串`)
      return
    }
    if (seen.has(id)) {
      violations.push(`fixtures-manifest.json 夹具 id 重复：${id}`)
      return
    }
    seen.add(id)
    const kind = raw.kind
    if (typeof kind !== 'string' || !(FIXTURE_KINDS as readonly string[]).includes(kind)) {
      violations.push(`fixtures-manifest.json 夹具 ${id} 的 kind 必须是 ${FIXTURE_KINDS.join(' 或 ')}`)
      return
    }
    const origin = raw.origin
    if (typeof origin !== 'string' || !(FIXTURE_ORIGINS as readonly string[]).includes(origin)) {
      violations.push(`fixtures-manifest.json 夹具 ${id} 的 origin 必须是 ${FIXTURE_ORIGINS.join('、')}`)
      return
    }
    if (kind === 'shape' && origin !== 'measured-redacted') {
      violations.push(`fixtures-manifest.json 形态夹具 ${id} 的 origin 必须是 measured-redacted`)
    }
    if (kind === 'rule' && origin === 'measured-redacted') {
      violations.push(`fixtures-manifest.json 规则夹具 ${id} 不得标为 measured-redacted`)
    }
    if (typeof raw.originRef !== 'string' || raw.originRef.trim().length === 0) {
      violations.push(`fixtures-manifest.json 夹具 ${id} 缺 originRef`)
    }
    if (typeof raw.versionShape !== 'string' || raw.versionShape.trim().length === 0) {
      violations.push(`fixtures-manifest.json 夹具 ${id} 缺 versionShape`)
    }
    if (!Array.isArray(raw.knownGaps) || raw.knownGaps.some((gap) => typeof gap !== 'string')) {
      violations.push(`fixtures-manifest.json 夹具 ${id} 的 knownGaps 必须是字符串数组`)
    }
    if (typeof raw.tick !== 'number' || !Number.isInteger(raw.tick) || raw.tick < 0) {
      violations.push(`fixtures-manifest.json 夹具 ${id} 的 tick 必须是非负整数`)
    }
    const coversRules = raw.coversRules
    if (!Array.isArray(coversRules) || coversRules.length === 0 || coversRules.some((rule) => typeof rule !== 'string')) {
      violations.push(`fixtures-manifest.json 夹具 ${id} 的 coversRules 必须是非空字符串数组`)
    } else {
      for (const rule of coversRules) {
        if (!ruleIds.has(rule)) violations.push(`fixtures-manifest.json 夹具 ${id} 引用了规格中不存在的规则 ${rule}`)
      }
    }
    const files = raw.files
    if (!isPlainObject(files)) {
      violations.push(`fixtures-manifest.json 夹具 ${id} 的 files 必须是对象`)
      return
    }
    const keys = Object.keys(files)
    for (const key of keys) {
      if (!(FIXTURE_FILE_KEYS as readonly string[]).includes(key)) {
        violations.push(`fixtures-manifest.json 夹具 ${id} 的 files 含未知键 ${key}`)
      }
    }
    const filePaths: Record<string, string> = {}
    for (const key of keys) {
      const value = files[key]
      if (typeof value !== 'string') {
        violations.push(`fixtures-manifest.json 夹具 ${id} 的 files.${key} 必须是字符串`)
        continue
      }
      const normalized = toPosix(value)
      filePaths[key] = normalized
      if (!existsSync(join(repoRoot, normalized))) {
        violations.push(`fixtures-manifest.json 夹具 ${id} 的 files.${key} 指向不存在的文件 ${normalized}`)
      }
      if (kind === 'shape' && !normalized.startsWith(`${toPosix(DSBOT_DIR)}/`)) {
        violations.push(`fixtures-manifest.json 形态夹具 ${id} 的 files.${key} 必须引用 ${toPosix(DSBOT_DIR)}/ 下的真实脱敏响应`)
      }
      if (kind === 'rule' && !normalized.startsWith(`${toPosix(FIXTURES_DIR)}/`)) {
        violations.push(`fixtures-manifest.json 规则夹具 ${id} 的 files.${key} 必须在 ${toPosix(FIXTURES_DIR)}/ 下`)
      }
    }
    if (kind === 'rule' && (filePaths.state === undefined || filePaths.live === undefined)) {
      violations.push(`fixtures-manifest.json 规则夹具 ${id} 必须同时登记 state 与 live`)
    }
    entries.push({ id, kind, origin, files: filePaths, coversRules: Array.isArray(coversRules) ? (coversRules as string[]) : [] })
  })
  return { entries, violations }
}

function checkFixtureCoverage(entries: ManifestEntry[], repoRoot: string): string[] {
  const violations: string[] = []
  const registered = new Set<string>()
  for (const entry of entries) {
    for (const path of Object.values(entry.files)) registered.add(path)
  }
  const prefix = `${toPosix(join(repoRoot, FIXTURES_DIR))}/`
  for (const file of listJsonFiles(join(repoRoot, FIXTURES_DIR))) {
    const relative = file.startsWith(prefix) ? file.slice(prefix.length) : file
    const normalized = `${toPosix(FIXTURES_DIR)}/${relative}`
    if (!registered.has(normalized)) violations.push(`${normalized} 未在 fixtures-manifest.json 中登记`)
  }
  return violations
}

function checkExpected(repoRoot: string, ruleIds: Set<string>): string[] {
  const violations: string[] = []
  const seen = new Set<string>()
  for (const file of listJsonFiles(join(repoRoot, EXPECTED_DIR))) {
    const prefix = `${toPosix(join(repoRoot, EXPECTED_DIR))}/`
    const relative = file.startsWith(prefix) ? file.slice(prefix.length) : file
    const label = `${toPosix(EXPECTED_DIR)}/${relative}`
    const { value, violations: fileViolations } = readJsonFile(repoRoot, join(EXPECTED_DIR, relative))
    violations.push(...fileViolations)
    if (!isPlainObject(value)) {
      violations.push(`${label} 顶层不是对象`)
      continue
    }
    const id = value.id
    if (typeof id !== 'string' || !KEBAB_CASE.test(id)) {
      violations.push(`${label} 的 id 必须是 kebab-case 字符串`)
    } else if (seen.has(id)) {
      violations.push(`${label} 的 id 重复：${id}`)
    } else {
      seen.add(id)
    }
    if (typeof value.derivation !== 'string' || value.derivation.trim().length === 0) {
      violations.push(`${label} 缺手算推导过程 derivation`)
    }
    if (typeof value.schema !== 'string' || value.schema.trim().length === 0) {
      violations.push(`${label} 缺 schema`)
    }
    const coversRules = value.coversRules
    if (!Array.isArray(coversRules) || coversRules.length === 0 || coversRules.some((rule) => typeof rule !== 'string')) {
      violations.push(`${label} 的 coversRules 必须是非空字符串数组`)
    } else {
      for (const rule of coversRules) {
        if (!ruleIds.has(rule)) violations.push(`${label} 引用了规格中不存在的规则 ${rule}`)
      }
    }
    const inputs = value.inputs
    if (!Array.isArray(inputs) || inputs.length === 0 || inputs.some((input) => typeof input !== 'string')) {
      violations.push(`${label} 的 inputs 必须是非空字符串数组`)
    } else {
      for (const input of inputs) {
        if (!existsSync(join(repoRoot, toPosix(input as string)))) violations.push(`${label} 的 inputs 指向不存在的文件 ${toPosix(input as string)}`)
      }
    }
    if (!isPlainObject(value.result)) {
      violations.push(`${label} 的 result 必须是对象`)
      continue
    }
    checkIntegerNumbers(value.result, `${label} 的 result`, violations)
  }
  return violations
}

function checkIntegerNumbers(value: unknown, path: string, violations: string[]): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => checkIntegerNumbers(item, `${path}[${index}]`, violations))
    return
  }
  if (!isPlainObject(value)) return
  for (const key of Object.keys(value)) {
    const child = value[key]
    const childPath = `${path}.${key}`
    if (typeof child === 'number') {
      if (!Number.isInteger(child)) {
        violations.push((COORDINATE_KEYS as readonly string[]).includes(key) ? `${childPath} 必须是整数坐标` : `${childPath} 必须是整数`)
      }
      continue
    }
    checkIntegerNumbers(child, childPath, violations)
  }
}

function checkPreviousScene(repoRoot: string, relative: string, shapeFields: string, violations: string[]): void {
  const label = toPosix(relative)
  const { value, violations: fileViolations } = readJsonFile(repoRoot, relative)
  violations.push(...fileViolations)
  if (!isPlainObject(value) || !Array.isArray(value.bots)) {
    violations.push(`${label} 的 bots 必须是数组`)
    return
  }
  if (typeof value.tick !== 'number' || !Number.isInteger(value.tick) || value.tick < 0) {
    violations.push(`${label} 的 tick 必须是非负整数`)
  }
  const fields = shapeFields.split(',').filter((field) => field.length > 0)
  value.bots.forEach((bot, index) => {
    const where = `${label} 的 bots[${index}]`
    if (!isPlainObject(bot)) {
      violations.push(`${where} 不是对象`)
      return
    }
    for (const field of fields) {
      if (!(field in bot)) violations.push(`${where} 缺场景小人字段 ${field}`)
    }
  })
  checkIntegerNumbers(value, label, violations)
}

// ─── 农场作物夹具（pixel-office-farm-crops）────────────────────────────────────
// 只校验结构、枚举、双向对应、必备用例、覆盖与输出白名单，不重算任务到作物的映射：
// 参考实现在 src/renderer/pixel/farm-crops.ts，映射是否正确由 farm-crops.test.ts 逐例对比期望、
// Android core 断言同一份期望来锁。键序与敏感键由 validate 末尾对整个目录的扫描负责。

export const FARM_DIR = join(PIXEL_OFFICE_DIR, 'farm')
export const FARM_CASES_FILE = join(FARM_DIR, 'cases.json')
export const FARM_EXPECTED_FILE = join(FARM_DIR, 'expected.json')
export const FARM_CASES_SCHEMA = 'pixel-office-farm-cases/v1'
export const FARM_EXPECTED_SCHEMA = 'pixel-office-farm-expected/v1'
/** 夹具必须包含的用例：群任务五态与时长、种类与排序、私聊菜园、果树、缺字段与畸形。 */
export const FARM_REQUIRED_CASE_IDS = ['room-statuses-and-durations', 'species-and-ordering', 'private-garden', 'goal-trees', 'missing-and-malformed'] as const
export const FARM_CROP_SPECIES = ['wheat', 'carrot', 'tomato', 'corn', 'pumpkin', 'radish'] as const
export const FARM_CROP_STATUSES = ['active', 'review', 'blocked', 'done', 'cancelled'] as const
export const FARM_CROP_MARKERS = ['question', 'water'] as const
/** 作物形态到可读名称键的固定映射（文案由 pixel-town-farm-map 补进 I18n）。 */
export const FARM_CROP_LABEL_KEYS: Readonly<Record<string, string>> = {
  heading: 'farmCropHeading',
  large: 'farmCropLarge',
  mature: 'farmCropMature',
  seedling: 'farmCropSeedling',
  sprout: 'farmCropSprout',
  withered: 'farmCropWithered',
  yellowing: 'farmCropYellowing'
}
/** 果树形态到可读名称键的固定映射。 */
export const FARM_TREE_LABEL_KEYS: Readonly<Record<string, string>> = {
  blossom: 'farmTreeBlossom',
  fruiting: 'farmTreeFruiting',
  leafy: 'farmTreeLeafy',
  sapling: 'farmTreeSapling'
}
/** 输出白名单：多一个键（如任务标题）或少一个键都算违例。 */
const FARM_CASE_KEYS = ['bots', 'id', 'now', 'rooms'] as const
const FARM_RESULT_KEYS = ['garden', 'id', 'plots'] as const
const FARM_PLOT_KEYS = ['crops', 'roomId', 'tree'] as const
const FARM_CROP_KEYS = ['form', 'id', 'labelKey', 'marker', 'species', 'status', 'updatedAt'] as const
const FARM_TREE_KEYS = ['complete', 'form', 'labelKey'] as const

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function isOneOf(value: unknown, allowed: Readonly<Record<string, string>> | readonly string[]): value is string {
  const list = Array.isArray(allowed) ? allowed : Object.keys(allowed)
  return typeof value === 'string' && (list as readonly string[]).includes(value)
}

/** 键集合必须恰好等于白名单：多出与缺少都点名。 */
function exactKeys(value: Record<string, unknown>, allowed: readonly string[], where: string, violations: string[]): void {
  const unknown = Object.keys(value).filter((key) => !allowed.includes(key))
  if (unknown.length > 0) violations.push(`${where} 含白名单之外的键 ${unknown.join('、')}`)
  const missing = allowed.filter((key) => !(key in value))
  if (missing.length > 0) violations.push(`${where} 缺少键 ${missing.join('、')}`)
}

function checkFixedLabel(value: Record<string, unknown>, table: Readonly<Record<string, string>>, where: string, violations: string[]): string | null {
  const form = value['form']
  if (!isOneOf(form, table)) {
    violations.push(`${where} 的 form 必须是 ${Object.keys(table).join('、')} 之一，实际为 ${JSON.stringify(form ?? null)}`)
    return null
  }
  if (value['labelKey'] !== table[form]) {
    violations.push(`${where} 的 labelKey 必须是 ${table[form]}（与 form ${form} 固定对应），实际为 ${JSON.stringify(value['labelKey'] ?? null)}`)
  }
  return form
}

function checkFarmCrop(value: unknown, where: string, violations: string[], coverage: FarmCoverage): void {
  if (!isPlainObject(value)) {
    violations.push(`${where} 不是对象`)
    return
  }
  exactKeys(value, FARM_CROP_KEYS, where, violations)
  if (!isNonEmptyString(value['id'])) violations.push(`${where} 的 id 必须是非空字符串`)
  if (isOneOf(value['species'], FARM_CROP_SPECIES)) coverage.species.add(value['species'])
  else violations.push(`${where} 的 species 必须是 ${FARM_CROP_SPECIES.join('、')} 之一，实际为 ${JSON.stringify(value['species'] ?? null)}`)
  if (isOneOf(value['status'], FARM_CROP_STATUSES)) coverage.statuses.add(value['status'])
  else violations.push(`${where} 的 status 必须是 ${FARM_CROP_STATUSES.join('、')} 之一，实际为 ${JSON.stringify(value['status'] ?? null)}`)
  const form = checkFixedLabel(value, FARM_CROP_LABEL_KEYS, where, violations)
  if (form !== null) coverage.forms.add(form)
  const marker = value['marker']
  if (marker === null) coverage.unmarked = true
  else if (isOneOf(marker, FARM_CROP_MARKERS)) coverage.markers.add(marker)
  else violations.push(`${where} 的 marker 必须是 question、water 或 null，实际为 ${JSON.stringify(marker ?? null)}`)
  if (!Number.isInteger(value['updatedAt'])) violations.push(`${where} 的 updatedAt 必须是整数，实际为 ${JSON.stringify(value['updatedAt'] ?? null)}`)
}

function checkFarmTree(value: unknown, where: string, violations: string[], coverage: FarmCoverage): void {
  if (value === null) return
  if (!isPlainObject(value)) {
    violations.push(`${where} 必须是对象或 null`)
    return
  }
  exactKeys(value, FARM_TREE_KEYS, where, violations)
  const form = checkFixedLabel(value, FARM_TREE_LABEL_KEYS, where, violations)
  if (form !== null) coverage.treeForms.add(form)
  if (typeof value['complete'] === 'boolean') coverage.complete.add(value['complete'])
  else violations.push(`${where} 的 complete 必须是布尔值，实际为 ${JSON.stringify(value['complete'] ?? null)}`)
}

function checkFarmPlot(value: unknown, where: string, violations: string[], coverage: FarmCoverage): void {
  if (!isPlainObject(value)) {
    violations.push(`${where} 不是对象`)
    return
  }
  exactKeys(value, FARM_PLOT_KEYS, where, violations)
  if (!isNonEmptyString(value['roomId'])) violations.push(`${where} 的 roomId 必须是非空字符串`)
  checkFarmTree(value['tree'], `${where} 的 tree`, violations, coverage)
  const crops = value['crops']
  if (!Array.isArray(crops)) violations.push(`${where} 的 crops 必须是数组`)
  else crops.forEach((crop, index) => checkFarmCrop(crop, `${where} 的 crops[${index}]`, violations, coverage))
}

interface FarmCoverage {
  readonly forms: Set<string>
  readonly treeForms: Set<string>
  readonly species: Set<string>
  readonly statuses: Set<string>
  readonly markers: Set<string>
  readonly complete: Set<boolean>
  unmarked: boolean
}

function checkFarmCaseList(value: unknown, label: string, violations: string[]): string[] | null {
  if (!isPlainObject(value)) {
    violations.push(`${label} 顶层不是对象`)
    return null
  }
  if (value['schema'] !== FARM_CASES_SCHEMA) violations.push(`${label} 的 schema 必须是 ${FARM_CASES_SCHEMA}，实际为 ${JSON.stringify(value['schema'] ?? null)}`)
  const cases = value['cases']
  if (!Array.isArray(cases)) {
    violations.push(`${label} 的 cases 必须是数组`)
    return null
  }
  const ids: string[] = []
  cases.forEach((item, index) => {
    const where = `${label} 的 cases[${index}]`
    if (!isPlainObject(item)) {
      violations.push(`${where} 不是对象`)
      return
    }
    exactKeys(item, FARM_CASE_KEYS, where, violations)
    const id = item['id']
    if (!isNonEmptyString(id) || !KEBAB_CASE.test(id)) violations.push(`${where} 的 id 必须是 kebab-case 字符串，实际为 ${JSON.stringify(id ?? null)}`)
    else if (ids.includes(id)) violations.push(`${label} 用例 id 重复：${id}`)
    else ids.push(id)
    if (!Number.isInteger(item['now'])) violations.push(`${where} 的 now 必须是整数，实际为 ${JSON.stringify(item['now'] ?? null)}`)
  })
  return ids
}

function checkFarmExpected(value: unknown, label: string, violations: string[]): { ids: string[]; coverage: FarmCoverage } | null {
  const coverage: FarmCoverage = { complete: new Set(), forms: new Set(), markers: new Set(), species: new Set(), statuses: new Set(), treeForms: new Set(), unmarked: false }
  if (!isPlainObject(value)) {
    violations.push(`${label} 顶层不是对象`)
    return null
  }
  if (value['schema'] !== FARM_EXPECTED_SCHEMA) violations.push(`${label} 的 schema 必须是 ${FARM_EXPECTED_SCHEMA}，实际为 ${JSON.stringify(value['schema'] ?? null)}`)
  const results = value['results']
  if (!Array.isArray(results)) {
    violations.push(`${label} 的 results 必须是数组`)
    return null
  }
  const ids: string[] = []
  results.forEach((item, index) => {
    const where = `${label} 的 results[${index}]`
    if (!isPlainObject(item)) {
      violations.push(`${where} 不是对象`)
      return
    }
    exactKeys(item, FARM_RESULT_KEYS, where, violations)
    const id = item['id']
    if (!isNonEmptyString(id) || !KEBAB_CASE.test(id)) violations.push(`${where} 的 id 必须是 kebab-case 字符串，实际为 ${JSON.stringify(id ?? null)}`)
    else if (ids.includes(id)) violations.push(`${label} 期望 id 重复：${id}`)
    else ids.push(id)
    const garden = item['garden']
    if (!Array.isArray(garden)) violations.push(`${where} 的 garden 必须是数组`)
    else garden.forEach((crop, cropIndex) => checkFarmCrop(crop, `${where} 的 garden[${cropIndex}]`, violations, coverage))
    const plots = item['plots']
    if (!Array.isArray(plots)) violations.push(`${where} 的 plots 必须是数组`)
    else plots.forEach((plot, plotIndex) => checkFarmPlot(plot, `${where} 的 plots[${plotIndex}]`, violations, coverage))
  })
  return { coverage, ids }
}

/** 农场作物夹具的结构性校验：两文件存在且合法、schema、id 唯一 kebab、双向一一对应且顺序一致、必备用例、输出白名单、枚举与覆盖。 */
export function checkFarmFixtures(repoRoot: string, violations: string[]): void {
  const casesLabel = toPosix(FARM_CASES_FILE)
  const expectedLabel = toPosix(FARM_EXPECTED_FILE)
  const casesFile = readJsonFile(repoRoot, FARM_CASES_FILE, false)
  violations.push(...casesFile.violations)
  const expectedFile = readJsonFile(repoRoot, FARM_EXPECTED_FILE, false)
  violations.push(...expectedFile.violations)
  if (casesFile.value === undefined || expectedFile.value === undefined) return
  const caseIds = checkFarmCaseList(casesFile.value, casesLabel, violations)
  const expected = checkFarmExpected(expectedFile.value, expectedLabel, violations)
  if (caseIds === null || expected === null) return
  for (const id of caseIds) if (!expected.ids.includes(id)) violations.push(`${expectedLabel} 缺少用例 ${id} 的期望`)
  for (const id of expected.ids) if (!caseIds.includes(id)) violations.push(`${expectedLabel} 有用例 ${id} 的期望，但 ${casesLabel} 里没有这个用例`)
  if (caseIds.length === expected.ids.length && caseIds.every((id) => expected.ids.includes(id))) {
    for (let index = 0; index < caseIds.length; index++) {
      if (caseIds[index] !== expected.ids[index]) violations.push(`${expectedLabel} 第 ${index + 1} 项是 ${expected.ids[index]}，与 ${casesLabel} 同位置的 ${caseIds[index]} 不对应（期望与用例顺序必须一致）`)
    }
  }
  for (const id of FARM_REQUIRED_CASE_IDS) if (!caseIds.includes(id)) violations.push(`${casesLabel} 缺少必备用例 ${id}`)
  const missingForms = Object.keys(FARM_CROP_LABEL_KEYS).filter((form) => !expected.coverage.forms.has(form))
  if (missingForms.length > 0) violations.push(`${expectedLabel} 没有覆盖作物形态 ${missingForms.join('、')}`)
  const missingTreeForms = Object.keys(FARM_TREE_LABEL_KEYS).filter((form) => !expected.coverage.treeForms.has(form))
  if (missingTreeForms.length > 0) violations.push(`${expectedLabel} 没有覆盖果树形态 ${missingTreeForms.join('、')}`)
  const missingSpecies = FARM_CROP_SPECIES.filter((species) => !expected.coverage.species.has(species))
  if (missingSpecies.length > 0) violations.push(`${expectedLabel} 没有覆盖作物种类 ${missingSpecies.join('、')}`)
  const missingStatuses = FARM_CROP_STATUSES.filter((status) => !expected.coverage.statuses.has(status))
  if (missingStatuses.length > 0) violations.push(`${expectedLabel} 没有覆盖任务状态 ${missingStatuses.join('、')}`)
  const missingMarkers = FARM_CROP_MARKERS.filter((marker) => !expected.coverage.markers.has(marker))
  if (missingMarkers.length > 0) violations.push(`${expectedLabel} 没有覆盖作物标记 ${missingMarkers.join('、')}`)
  if (!expected.coverage.unmarked) violations.push(`${expectedLabel} 没有无标记（marker 为 null）的作物`)
  if (expected.coverage.complete.size !== 2) violations.push(`${expectedLabel} 的 complete 必须同时出现 true 与 false`)
}


// —— 成长账本夹具（pixel-town-ledger） ——
// ledger/                    本机成长账本的跨端对齐夹具：cases.json 输入（归一化 tasks / usage / timeZone / cache）、expected.json 期望（checkLedgerFixtures）
// 只校验结构、枚举、双向对应、必备用例与覆盖，不重算账本：参考实现在 src/renderer/pixel/town-ledger.ts，
// 账本是否正确由 town-ledger.test.ts 逐例对比期望、Android core 后续断言同一份期望来锁。键序与敏感键由 validate 末尾对整个目录的扫描负责。

export const LEDGER_DIR = join(PIXEL_OFFICE_DIR, 'ledger')
export const LEDGER_CASES_FILE = join(LEDGER_DIR, 'cases.json')
export const LEDGER_EXPECTED_FILE = join(LEDGER_DIR, 'expected.json')
export const LEDGER_CASES_SCHEMA = 'pixel-office-ledger-cases/v1'
export const LEDGER_EXPECTED_SCHEMA = 'pixel-office-ledger-expected/v1'
/** 夹具必须包含的用例（顺序与 tasks 文本一致）：done 去重与时区、缓存保留已清理任务、旧版本重算、损坏缓存重算、usage 往来日与非法行、usage 缺失降级。 */
export const LEDGER_REQUIRED_CASE_IDS = [
  'done-dedupe-and-timezone',
  'cache-preserves-cleaned-tasks',
  'stale-version-recompute',
  'corrupt-cache-recompute',
  'usage-days-and-invalid-rows',
  'usage-missing-degrade'
] as const
/** 与 farm-crops 同一张群任务状态表。 */
export const LEDGER_TASK_STATUSES = ['active', 'review', 'blocked', 'done', 'cancelled'] as const
/** 允许出现在归一化任务项上的任务正文哨兵键（只用于断言它们不进输出）；其它键一律算违例。 */
export const LEDGER_SENTINEL_KEYS = ['goal', 'notes', 'result', 'summary', 'title'] as const
export const LEDGER_OWNER_KINDS = ['agent', 'bot', 'other', 'room'] as const
/** 输出白名单：多一个键或少一个键都算违例。 */
const LEDGER_CASE_KEYS = ['cache', 'id', 'tasks', 'timeZone', 'usage'] as const
const LEDGER_TASK_REQUIRED_KEYS = ['id', 'roomId', 'status', 'updatedAt'] as const
const LEDGER_TASK_OPTIONAL_KEYS = ['botId', ...LEDGER_SENTINEL_KEYS] as const
const LEDGER_RESULT_KEYS = ['byBot', 'byDay', 'id', 'totalCompleted'] as const
const LEDGER_BOT_KEYS = ['completed', 'interactionDays'] as const
const LEDGER_DAY_KEY = /^\d{4}-\d{2}-\d{2}$/

interface LedgerCoverage {
  readonly statuses: Set<string>
  readonly ownerKinds: Set<string>
  readonly chatOrGroup: Set<string>
  cacheNull: boolean
  cacheObject: boolean
  cacheVersions: Set<unknown>
  usageNull: boolean
  usageObject: boolean
  noBotId: boolean
  sentinel: boolean
  updatedAtInvalid: boolean
  botCompleted: boolean
  botInteractionPositive: boolean
  botInteractionZero: boolean
}

function newLedgerCoverage(): LedgerCoverage {
  return {
    statuses: new Set(),
    ownerKinds: new Set(),
    chatOrGroup: new Set(),
    cacheNull: false,
    cacheObject: false,
    cacheVersions: new Set(),
    usageNull: false,
    usageObject: false,
    noBotId: false,
    sentinel: false,
    updatedAtInvalid: false,
    botCompleted: false,
    botInteractionPositive: false,
    botInteractionZero: false
  }
}

function checkLedgerTask(value: unknown, where: string, violations: string[], coverage: LedgerCoverage): void {
  if (!isPlainObject(value)) {
    violations.push(`${where} 不是对象`)
    return
  }
  const allowed: readonly string[] = [...LEDGER_TASK_REQUIRED_KEYS, ...LEDGER_TASK_OPTIONAL_KEYS]
  const unknown = Object.keys(value).filter((key) => !allowed.includes(key))
  if (unknown.length > 0) violations.push(`${where} 含白名单之外的键 ${unknown.join('、')}`)
  const missing = LEDGER_TASK_REQUIRED_KEYS.filter((key) => !(key in value))
  if (missing.length > 0) {
    violations.push(`${where} 缺少键 ${missing.join('、')}`)
    return
  }
  if (typeof value['id'] !== 'string') violations.push(`${where} 的 id 必须是字符串（空串表示应被跳过的非法 id），实际为 ${JSON.stringify(value['id'])}`)
  if (typeof value['roomId'] !== 'string') violations.push(`${where} 的 roomId 必须是字符串（空串表示应被跳过的非法 roomId），实际为 ${JSON.stringify(value['roomId'])}`)
  if (isOneOf(value['status'], LEDGER_TASK_STATUSES)) coverage.statuses.add(value['status'])
  else violations.push(`${where} 的 status 必须是 ${LEDGER_TASK_STATUSES.join('、')} 之一，实际为 ${JSON.stringify(value['status'] ?? null)}`)
  const updatedAt = value['updatedAt']
  if (Number.isInteger(updatedAt)) {
    // 合法的完成时间
  } else if (updatedAt === null || typeof updatedAt === 'string') coverage.updatedAtInvalid = true
  else violations.push(`${where} 的 updatedAt 必须是整数、null 或字符串（非法用例），实际为 ${JSON.stringify(updatedAt)}`)
  if ('botId' in value) {
    if (!isNonEmptyString(value['botId'])) violations.push(`${where} 的 botId 若存在必须是非空字符串，实际为 ${JSON.stringify(value['botId'])}`)
  } else coverage.noBotId = true
  for (const key of LEDGER_SENTINEL_KEYS) {
    if (!(key in value)) continue
    if (!isNonEmptyString(value[key])) violations.push(`${where} 的哨兵 ${key} 必须是非空字符串`)
    else coverage.sentinel = true
  }
}

function checkLedgerUsage(value: unknown, where: string, violations: string[], coverage: LedgerCoverage): void {
  if (value === null) {
    coverage.usageNull = true
    return
  }
  if (!isPlainObject(value)) {
    violations.push(`${where} 必须是完整的 usage 应答 value 对象或 null，实际为 ${JSON.stringify(value)}`)
    return
  }
  coverage.usageObject = true
  const owners = value['owners']
  const models = value['models']
  const kinds = value['kinds']
  const rows = value['rows']
  if (!Array.isArray(owners)) violations.push(`${where} 的 owners 必须是数组`)
  else
    owners.forEach((owner, index) => {
      const at = `${where} 的 owners[${index}]`
      if (!isPlainObject(owner)) {
        violations.push(`${at} 不是对象`)
        return
      }
      if (isOneOf(owner['kind'], LEDGER_OWNER_KINDS)) coverage.ownerKinds.add(owner['kind'])
      else violations.push(`${at} 的 kind 必须是 ${LEDGER_OWNER_KINDS.join('、')} 之一，实际为 ${JSON.stringify(owner['kind'] ?? null)}`)
      if (typeof owner['id'] !== 'string') violations.push(`${at} 的 id 必须是字符串（空串表示无 id 的 owner），实际为 ${JSON.stringify(owner['id'])}`)
    })
  // usage-endpoints：model 下标须落在 models 范围内，缺失或非数组时账本按空处理（全部行跳过），夹具必须显式给出数组。
  if (!Array.isArray(models)) violations.push(`${where} 的 models 必须是数组（缺失或非数组时账本按空处理、全部行跳过），实际为 ${JSON.stringify(models ?? null)}`)
  if (!Array.isArray(kinds)) violations.push(`${where} 的 kinds 必须是数组`)
  else
    kinds.forEach((kind, index) => {
      if (!isNonEmptyString(kind)) violations.push(`${where} 的 kinds[${index}] 必须是非空字符串（上游 kind 为开放枚举），实际为 ${JSON.stringify(kind ?? null)}`)
      else if (kind === 'chat' || kind === 'group') coverage.chatOrGroup.add(kind)
    })
  if (!Array.isArray(rows)) violations.push(`${where} 的 rows 必须是数组`)
  else
    rows.forEach((row, index) => {
      if (!Array.isArray(row)) violations.push(`${where} 的 rows[${index}] 必须是数组（非法行用长度或内容表达）`)
      else if (row.length >= 9 && typeof row[0] !== 'string') violations.push(`${where} 的 rows[${index}] 的小时键必须是字符串`)
    })
}

/** 输入缓存只做弱校验：损坏缓存是必备用例，形状错误由 town-ledger.test.ts 负责断言被整体丢弃。 */
function checkLedgerCache(value: unknown, where: string, violations: string[], coverage: LedgerCoverage): void {
  if (value === null) {
    coverage.cacheNull = true
    return
  }
  if (!isPlainObject(value)) {
    violations.push(`${where} 必须是缓存对象或 null，实际为 ${JSON.stringify(value)}`)
    return
  }
  coverage.cacheObject = true
  coverage.cacheVersions.add(value['version'])
  if (!('tasks' in value) || !('ledger' in value)) violations.push(`${where} 缺少 tasks 或 ledger`)
}

function checkLedgerCaseList(value: unknown, label: string, violations: string[], coverage: LedgerCoverage): string[] | null {
  if (!isPlainObject(value)) {
    violations.push(`${label} 顶层不是对象`)
    return null
  }
  if (value['schema'] !== LEDGER_CASES_SCHEMA) violations.push(`${label} 的 schema 必须是 ${LEDGER_CASES_SCHEMA}，实际为 ${JSON.stringify(value['schema'] ?? null)}`)
  const cases = value['cases']
  if (!Array.isArray(cases)) {
    violations.push(`${label} 的 cases 必须是数组`)
    return null
  }
  const ids: string[] = []
  cases.forEach((item, index) => {
    const where = `${label} 的 cases[${index}]`
    if (!isPlainObject(item)) {
      violations.push(`${where} 不是对象`)
      return
    }
    exactKeys(item, LEDGER_CASE_KEYS, where, violations)
    const id = item['id']
    if (!isNonEmptyString(id) || !KEBAB_CASE.test(id)) violations.push(`${where} 的 id 必须是 kebab-case 字符串，实际为 ${JSON.stringify(id ?? null)}`)
    else if (ids.includes(id)) violations.push(`${label} 用例 id 重复：${id}`)
    else ids.push(id)
    if (!isNonEmptyString(item['timeZone'])) violations.push(`${where} 的 timeZone 必须是非空 IANA 时区字符串`)
    const tasks = item['tasks']
    if (!Array.isArray(tasks)) violations.push(`${where} 的 tasks 必须是数组`)
    else tasks.forEach((task, taskIndex) => checkLedgerTask(task, `${where} 的 tasks[${taskIndex}]`, violations, coverage))
    checkLedgerUsage(item['usage'], `${where} 的 usage`, violations, coverage)
    checkLedgerCache(item['cache'], `${where} 的 cache`, violations, coverage)
  })
  if (ids.length > 1 && ids.some((id, index) => index > 0 && codepointCompare(ids[index - 1]!, id) >= 0)) {
    violations.push(`${label} 的用例 id 必须按码点升序排列：${ids.join('、')}`)
  }
  return ids
}

function checkLedgerExpected(value: unknown, label: string, violations: string[], coverage: LedgerCoverage): string[] | null {
  if (!isPlainObject(value)) {
    violations.push(`${label} 顶层不是对象`)
    return null
  }
  if (value['schema'] !== LEDGER_EXPECTED_SCHEMA) violations.push(`${label} 的 schema 必须是 ${LEDGER_EXPECTED_SCHEMA}，实际为 ${JSON.stringify(value['schema'] ?? null)}`)
  const results = value['results']
  if (!Array.isArray(results)) {
    violations.push(`${label} 的 results 必须是数组`)
    return null
  }
  const ids: string[] = []
  results.forEach((item, index) => {
    const where = `${label} 的 results[${index}]`
    if (!isPlainObject(item)) {
      violations.push(`${where} 不是对象`)
      return
    }
    exactKeys(item, LEDGER_RESULT_KEYS, where, violations)
    const id = item['id']
    if (!isNonEmptyString(id) || !KEBAB_CASE.test(id)) violations.push(`${where} 的 id 必须是 kebab-case 字符串，实际为 ${JSON.stringify(id ?? null)}`)
    else if (ids.includes(id)) violations.push(`${label} 期望 id 重复：${id}`)
    else ids.push(id)
    if (!Number.isInteger(item['totalCompleted']) || (item['totalCompleted'] as number) < 0) violations.push(`${where} 的 totalCompleted 必须是非负整数，实际为 ${JSON.stringify(item['totalCompleted'] ?? null)}`)
    const byBot = item['byBot']
    if (!isPlainObject(byBot)) violations.push(`${where} 的 byBot 必须是对象`)
    else {
      const botIds = Object.keys(byBot)
      if (botIds.some((botId, botIndex) => botIndex > 0 && codepointCompare(botIds[botIndex - 1]!, botId) >= 0)) violations.push(`${where} 的 byBot 键必须按码点升序：${botIds.join('、')}`)
      for (const botId of botIds) {
        if (!isNonEmptyString(botId)) violations.push(`${where} 的 byBot 键必须是非空字符串，实际为 ${JSON.stringify(botId)}`)
        const bot = byBot[botId]
        if (!isPlainObject(bot)) {
          violations.push(`${where} 的 byBot["${botId}"] 不是对象`)
          continue
        }
        exactKeys(bot, LEDGER_BOT_KEYS, `${where} 的 byBot["${botId}"]`, violations)
        for (const key of LEDGER_BOT_KEYS) {
          const count = bot[key]
          if (!Number.isInteger(count) || (count as number) < 0) violations.push(`${where} 的 byBot["${botId}"].${key} 必须是非负整数，实际为 ${JSON.stringify(count ?? null)}`)
        }
        if ((bot['completed'] as number) > 0) coverage.botCompleted = true
        if ((bot['interactionDays'] as number) > 0) coverage.botInteractionPositive = true
        else coverage.botInteractionZero = true
      }
    }
    const byDay = item['byDay']
    if (!isPlainObject(byDay)) violations.push(`${where} 的 byDay 必须是对象`)
    else {
      const days = Object.keys(byDay)
      if (days.some((day, dayIndex) => dayIndex > 0 && codepointCompare(days[dayIndex - 1]!, day) >= 0)) violations.push(`${where} 的 byDay 键必须按码点升序：${days.join('、')}`)
      for (const day of days) {
        if (!LEDGER_DAY_KEY.test(day)) violations.push(`${where} 的 byDay 键必须是 YYYY-MM-DD，实际为 ${JSON.stringify(day)}`)
        const count = byDay[day]
        if (!Number.isInteger(count) || (count as number) <= 0) violations.push(`${where} 的 byDay["${day}"] 必须是正整数，实际为 ${JSON.stringify(count ?? null)}`)
      }
    }
  })
  return ids
}

/** 成长账本夹具的结构性校验：两文件存在且合法、schema、id 唯一 kebab 且码点升序、双向一一对应且顺序一致、必备用例、输入输出形状、枚举与覆盖。 */
export function checkLedgerFixtures(repoRoot: string, violations: string[]): void {
  const casesLabel = toPosix(LEDGER_CASES_FILE)
  const expectedLabel = toPosix(LEDGER_EXPECTED_FILE)
  const casesFile = readJsonFile(repoRoot, LEDGER_CASES_FILE, false)
  violations.push(...casesFile.violations)
  const expectedFile = readJsonFile(repoRoot, LEDGER_EXPECTED_FILE, false)
  violations.push(...expectedFile.violations)
  if (casesFile.value === undefined || expectedFile.value === undefined) return
  const coverage = newLedgerCoverage()
  const caseIds = checkLedgerCaseList(casesFile.value, casesLabel, violations, coverage)
  const expectedIds = checkLedgerExpected(expectedFile.value, expectedLabel, violations, coverage)
  if (caseIds === null || expectedIds === null) return
  for (const id of caseIds) if (!expectedIds.includes(id)) violations.push(`${expectedLabel} 缺少用例 ${id} 的期望`)
  for (const id of expectedIds) if (!caseIds.includes(id)) violations.push(`${expectedLabel} 有用例 ${id} 的期望，但 ${casesLabel} 里没有这个用例`)
  if (caseIds.length === expectedIds.length && caseIds.every((id) => expectedIds.includes(id))) {
    for (let index = 0; index < caseIds.length; index++) {
      if (caseIds[index] !== expectedIds[index]) violations.push(`${expectedLabel} 第 ${index + 1} 项是 ${expectedIds[index]}，与 ${casesLabel} 同位置的 ${caseIds[index]} 不对应（期望与用例顺序必须一致）`)
    }
  }
  for (const id of LEDGER_REQUIRED_CASE_IDS) if (!caseIds.includes(id)) violations.push(`${casesLabel} 缺少必备用例 ${id}`)
  const missingStatuses = LEDGER_TASK_STATUSES.filter((status) => !coverage.statuses.has(status))
  if (missingStatuses.length > 0) violations.push(`${casesLabel} 没有覆盖任务状态 ${missingStatuses.join('、')}`)
  const missingOwnerKinds = LEDGER_OWNER_KINDS.filter((kind) => !coverage.ownerKinds.has(kind))
  if (missingOwnerKinds.length > 0) violations.push(`${casesLabel} 的 usage 没有覆盖 owner 类型 ${missingOwnerKinds.join('、')}`)
  for (const kind of ['chat', 'group']) if (!coverage.chatOrGroup.has(kind)) violations.push(`${casesLabel} 的 usage kinds 没有覆盖 ${kind}`)
  if (!coverage.usageNull) violations.push(`${casesLabel} 没有用例 usage 为 null（缺失降级）`)
  if (!coverage.usageObject) violations.push(`${casesLabel} 没有用例带完整 usage 应答`)
  if (!coverage.cacheNull) violations.push(`${casesLabel} 没有用例 cache 为 null`)
  if (!coverage.cacheObject) violations.push(`${casesLabel} 没有用例带输入缓存`)
  if (!coverage.cacheVersions.has(1)) violations.push(`${casesLabel} 的输入缓存没有 version=1 的合法缓存`)
  if ([...coverage.cacheVersions].every((version) => version === 1)) violations.push(`${casesLabel} 的输入缓存没有旧版本号（版本失效用例）`)
  if (!coverage.noBotId) violations.push(`${casesLabel} 没有缺 botId 的任务`)
  if (!coverage.sentinel) violations.push(`${casesLabel} 没有任务正文哨兵字段`)
  if (!coverage.updatedAtInvalid) violations.push(`${casesLabel} 没有非法 updatedAt 的任务`)
  if (!coverage.botCompleted) violations.push(`${expectedLabel} 没有完成数 > 0 的 Bot`)
  if (!coverage.botInteractionPositive) violations.push(`${expectedLabel} 没有往来天数 > 0 的 Bot`)
  if (!coverage.botInteractionZero) violations.push(`${expectedLabel} 没有往来天数为 0 的 Bot`)
}

// —— 小镇发展项目表（pixel-town-development） ——

export const TOWN_PROJECTS_FILE = join('assets', 'pixel', 'town-projects.json')
export const TOWN_PROJECTS_SCHEMA = 'pixel-office-town-projects/v1'
/** 受支持的位置规则（与渲染层 town-development.ts 的 TownProjectPlacement 一致）。 */
export const TOWN_PROJECT_PLACEMENTS = ['plaza-bottom-center', 'main-road-row', 'lamp-cells', 'plaza-bottom-corners', 'building-sign-rows', 'main-road-entry'] as const
/**
 * 基准六项（里程碑拍板）：id 顺序、threshold、nameKey、placement 与 tiles 锁定；新增项目只允许末尾追加且门槛继续严格递增，
 * placement 受支持且唯一，main-road-entry 恰 2 片瓦片、其余恰 1 片。
 */
export const TOWN_PROJECT_BASELINE: readonly { readonly id: string; readonly threshold: number; readonly nameKey: string; readonly placement: string; readonly tiles: readonly string[] }[] = [
  { id: 'fountain', threshold: 10, nameKey: 'townProjectFountain', placement: 'plaza-bottom-center', tiles: ['town-fountain'] },
  { id: 'slabs', threshold: 30, nameKey: 'townProjectSlabs', placement: 'main-road-row', tiles: ['town-slab-straight'] },
  { id: 'lamps', threshold: 60, nameKey: 'townProjectLamps', placement: 'lamp-cells', tiles: ['town-lamp-lit'] },
  { id: 'flowerbeds', threshold: 100, nameKey: 'townProjectFlowerbeds', placement: 'plaza-bottom-corners', tiles: ['town-flowerbed'] },
  { id: 'signs', threshold: 150, nameKey: 'townProjectSigns', placement: 'building-sign-rows', tiles: ['town-sign-gold'] },
  { id: 'arch', threshold: 250, nameKey: 'townProjectArch', placement: 'main-road-entry', tiles: ['town-arch-left', 'town-arch-right'] }
]
const TOWN_PROJECT_KEYS = ['id', 'nameKey', 'placement', 'threshold', 'tiles']
const TOWN_PROJECT_ID = /^[a-z0-9]+(-[a-z0-9]+)*$/

/** 图集里存在的瓦片 id：优先 frames.json 的 tiles[].id（fixtureRepo 只复制 generated/），tiles.json 作为回退。 */
function atlasTileIds(repoRoot: string): Set<string> {
  const out = new Set<string>()
  const frames = readJsonFile(repoRoot, FRAMES_FILE, false).value
  const frameTiles = isPlainObject(frames) ? frames['tiles'] : undefined
  if (Array.isArray(frameTiles)) {
    for (const entry of frameTiles) if (isPlainObject(entry) && typeof entry['id'] === 'string') out.add(entry['id'])
  }
  if (out.size === 0) {
    const tiles = readJsonFile(repoRoot, join('assets', 'pixel', 'tiles.json'), false).value
    const list = isPlainObject(tiles) ? tiles['tiles'] : undefined
    if (Array.isArray(list)) {
      for (const entry of list) if (isPlainObject(entry) && typeof entry['id'] === 'string') out.add(entry['id'])
    }
  }
  return out
}

/**
 * 校验小镇发展项目表：文件存在、JSON 合法、键序码点升序、schema 固定、顶层恰含 schema 与 projects、projects 非空；
 * 每项恰含 id / nameKey / placement / threshold / tiles，id 为 kebab-case 且唯一、nameKey 非空且唯一、threshold 为正整数且严格递增、
 * placement 受支持且唯一、tiles 非空且每片存在于图集（main-road-entry 恰 2 片、其余恰 1 片）；前六项与基准常量逐项一致。
 */
export function checkTownProjects(repoRoot: string, violations: string[]): void {
  const label = toPosix(TOWN_PROJECTS_FILE)
  const file = readJsonFile(repoRoot, TOWN_PROJECTS_FILE)
  violations.push(...file.violations)
  const value = file.value
  if (value === undefined) return
  if (!isPlainObject(value)) {
    violations.push(`${label} 必须是对象，实际为 ${JSON.stringify(value)}`)
    return
  }
  const topKeys = Object.keys(value)
  if (topKeys.length !== 2 || !topKeys.includes('schema') || !topKeys.includes('projects')) violations.push(`${label} 顶层必须恰含 schema 与 projects，实际为 ${JSON.stringify(topKeys)}`)
  if (value['schema'] !== TOWN_PROJECTS_SCHEMA) violations.push(`${label} 的 schema 必须是 ${TOWN_PROJECTS_SCHEMA}，实际为 ${JSON.stringify(value['schema'] ?? null)}`)
  const projects = value['projects']
  if (!Array.isArray(projects) || projects.length === 0) {
    violations.push(`${label} 的 projects 必须是非空数组，实际为 ${JSON.stringify(projects)}`)
    return
  }
  const tileIds = atlasTileIds(repoRoot)
  const seenIds = new Set<string>()
  const seenNameKeys = new Set<string>()
  const seenPlacements = new Set<string>()
  let previousThreshold = 0
  projects.forEach((raw, index) => {
    const at = `${label} 的 projects[${index}]`
    if (!isPlainObject(raw)) {
      violations.push(`${at} 不是对象，实际为 ${JSON.stringify(raw)}`)
      return
    }
    const keys = Object.keys(raw)
    if (keys.length !== TOWN_PROJECT_KEYS.length || TOWN_PROJECT_KEYS.some((key) => !keys.includes(key))) violations.push(`${at} 必须恰含 ${TOWN_PROJECT_KEYS.join(' / ')}，实际为 ${JSON.stringify(keys)}`)
    const id = raw['id']
    const nameKey = raw['nameKey']
    const placement = raw['placement']
    const threshold = raw['threshold']
    const tiles = raw['tiles']
    if (typeof id !== 'string' || !TOWN_PROJECT_ID.test(id)) violations.push(`${at} 的 id 必须是 kebab-case 字符串，实际为 ${JSON.stringify(id ?? null)}`)
    else if (seenIds.has(id)) violations.push(`${at} 的 id 重复：${id}`)
    else seenIds.add(id)
    if (!isNonEmptyString(nameKey)) violations.push(`${at} 的 nameKey 必须是非空字符串，实际为 ${JSON.stringify(nameKey ?? null)}`)
    else if (seenNameKeys.has(nameKey)) violations.push(`${at} 的 nameKey 重复：${nameKey}`)
    else seenNameKeys.add(nameKey)
    if (typeof placement !== 'string' || !(TOWN_PROJECT_PLACEMENTS as readonly string[]).includes(placement)) violations.push(`${at} 的 placement 必须是 ${TOWN_PROJECT_PLACEMENTS.join('、')} 之一，实际为 ${JSON.stringify(placement ?? null)}`)
    else if (seenPlacements.has(placement)) violations.push(`${at} 的 placement 重复：${placement}（每个位置规则只能有一个项目）`)
    else seenPlacements.add(placement)
    if (typeof threshold !== 'number' || !Number.isInteger(threshold) || threshold <= 0) violations.push(`${at} 的 threshold 必须是正整数，实际为 ${JSON.stringify(threshold ?? null)}`)
    else if (threshold <= previousThreshold) violations.push(`${at} 的 threshold ${threshold} 必须严格大于前一项的 ${previousThreshold}`)
    else previousThreshold = threshold
    if (!Array.isArray(tiles) || tiles.length === 0) {
      violations.push(`${at} 的 tiles 必须是非空数组，实际为 ${JSON.stringify(tiles)}`)
    } else {
      const expectedCount = placement === 'main-road-entry' ? 2 : 1
      if (tiles.length !== expectedCount) violations.push(`${at} 在 placement ${JSON.stringify(placement ?? null)} 下 tiles 必须恰 ${expectedCount} 片，实际 ${tiles.length} 片`)
      tiles.forEach((tile, tileIndex) => {
        if (typeof tile !== 'string' || !tileIds.has(tile)) violations.push(`${at} 的 tiles[${tileIndex}] 必须是图集里存在的瓦片 id，实际为 ${JSON.stringify(tile ?? null)}`)
      })
    }
  })
  // 基准六项锁定：顺序、门槛、nameKey、placement 与 tiles 逐项一致；新增只允许在其后追加。
  for (const [index, base] of TOWN_PROJECT_BASELINE.entries()) {
    const actual = projects[index]
    if (!isPlainObject(actual)) {
      violations.push(`${label} 的第 ${index + 1} 项必须是基准项目 ${base.id}（基准顺序不可改）`)
      continue
    }
    if (actual['id'] !== base.id) violations.push(`${label} 的第 ${index + 1} 项必须是基准项目 ${base.id}，实际为 ${JSON.stringify(actual['id'] ?? null)}（基准顺序不可改）`)
    if (actual['threshold'] !== base.threshold) violations.push(`${label} 的基准项目 ${base.id} 门槛必须保持 ${base.threshold}，实际为 ${JSON.stringify(actual['threshold'] ?? null)}`)
    if (actual['nameKey'] !== base.nameKey) violations.push(`${label} 的基准项目 ${base.id} 的 nameKey 必须保持 ${base.nameKey}，实际为 ${JSON.stringify(actual['nameKey'] ?? null)}`)
    if (actual['placement'] !== base.placement) violations.push(`${label} 的基准项目 ${base.id} 的 placement 必须保持 ${base.placement}，实际为 ${JSON.stringify(actual['placement'] ?? null)}`)
    if (JSON.stringify(actual['tiles']) !== JSON.stringify(base.tiles)) violations.push(`${label} 的基准项目 ${base.id} 的 tiles 必须保持 ${JSON.stringify(base.tiles)}，实际为 ${JSON.stringify(actual['tiles'] ?? null)}`)
  }
}

export function validate(repoRoot: string): string[] {
  const violations: string[] = []

  const specFile = readJsonFile(repoRoot, SPEC_FILE)
  violations.push(...specFile.violations)
  const { ruleIds, rules, violations: specViolations } = checkSpec(specFile.value, repoRoot)
  violations.push(...specViolations)
  checkFramesAgainstSpec(repoRoot, violations)

  const manifestFile = readJsonFile(repoRoot, MANIFEST_FILE)
  violations.push(...manifestFile.violations)
  const { entries, violations: manifestViolations } = checkManifest(manifestFile.value, ruleIds, repoRoot)
  violations.push(...manifestViolations)
  violations.push(...checkFixtureCoverage(entries, repoRoot))
  violations.push(...checkExpected(repoRoot, ruleIds))
  checkFarmFixtures(repoRoot, violations)
  checkLedgerFixtures(repoRoot, violations)
  checkTownProjects(repoRoot, violations)

  const shapeFields = rules.get('states-scene-bot-shape')?.params.fields
  for (const entry of entries) {
    const previousScene = entry.files.previousScene
    if (previousScene === undefined) continue
    if (typeof shapeFields !== 'string') {
      violations.push('scene-spec.json 规则 states-scene-bot-shape 的 params.fields 必须是字符串')
      continue
    }
    checkPreviousScene(repoRoot, previousScene, shapeFields, violations)
  }

  for (const file of listJsonFiles(join(repoRoot, PIXEL_OFFICE_DIR))) {
    const prefix = `${toPosix(join(repoRoot, PIXEL_OFFICE_DIR))}/`
    const relative = file.startsWith(prefix) ? file.slice(prefix.length) : file
    const label = `${toPosix(PIXEL_OFFICE_DIR)}/${relative}`
    const { value, violations: fileViolations } = readJsonFile(repoRoot, join(PIXEL_OFFICE_DIR, relative))
    violations.push(...fileViolations)
    if (value !== undefined) collectSensitiveViolations(value, '', violations, label)
  }
  const shapePaths = new Set<string>()
  for (const entry of entries) {
    if (entry.kind !== 'shape') continue
    for (const path of Object.values(entry.files)) shapePaths.add(path)
  }
  for (const path of shapePaths) {
    // 形态夹具是真实响应的脱敏副本，键序由服务端决定，不受 serialization-key-order 约束。
    const { value, violations: fileViolations } = readJsonFile(repoRoot, path, false)
    violations.push(...fileViolations)
    if (value !== undefined) collectSensitiveViolations(value, '', violations, path)
  }

  return capViolations([...new Set(violations)])
}

export function main(repoRoot: string): number {
  const violations = validate(repoRoot)
  if (violations.length > 0) {
    process.stderr.write(`场景规格与夹具校验失败（${violations.length} 处）：\n${violations.map((item) => `  - ${item}`).join('\n')}\n`)
    return 1
  }
  process.stdout.write('场景规格与夹具校验通过\n')
  return 0
}

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const selfPath = fileURLToPath(import.meta.url)
const entryPath = process.argv[1]
// 作为回归门禁不能静默放行：入口判定在 Windows 上按大小写不敏感比较。
const isEntry =
  entryPath !== undefined &&
  (process.platform === 'win32'
    ? resolve(entryPath).toLowerCase() === selfPath.toLowerCase()
    : resolve(entryPath) === selfPath)
if (isEntry) {
  try {
    process.exit(main(repoRoot))
  } catch (error) {
    process.stderr.write(`场景规格校验出错：${(error as Error).message}\n`)
    process.exit(1)
  }
}
