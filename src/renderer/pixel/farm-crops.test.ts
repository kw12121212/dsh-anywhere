// 农场作物模型（pixel-office-farm-crops）参考实现的单元测试：内联断言覆盖全部映射边界；
// 末尾读取跨端对齐夹具（testdata/pixel-office/farm/）逐例对比期望。
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  CROP_LABEL_KEYS,
  CROP_SPECIES,
  SEEDLING_UNTIL_MS,
  SPROUT_UNTIL_MS,
  TREE_BLOSSOM_BELOW,
  TREE_LABEL_KEYS,
  TREE_LEAFY_BELOW,
  TREE_SAPLING_BELOW,
  WITHER_KEEP_MS,
  buildFarmCrops,
  type CropForm,
  type CropMarker,
  type CropStatus,
  type FarmCrop,
  type FarmCrops,
  type FarmCropsInput,
  type FarmTree,
  type TreeForm
} from './farm-crops'

const NOW = 1_760_000_000_000
const HOUR = 3600000
const DAY = 86400000
/** 任务正文里混进的值：输出、序列化文本与日志都不得出现它。 */
const SENTINEL = 'SENTINEL-FARM-PRIVATE-5c1e'

const room = (id: string, tasks?: unknown, goal?: unknown): Record<string, unknown> => (goal === undefined ? { id, tasks } : { goal, id, tasks })
/** 任务条目：第一个参数是 status（省略即没有 status 字段），其余字段原样合并。 */
const task = (status?: string, extra: Record<string, unknown> = {}): Record<string, unknown> => (status === undefined ? { ...extra } : { status, ...extra })
const plotOf = (farm: FarmCrops, roomId: string) => farm.plots.find((plot) => plot.roomId === roomId)
const cropsOf = (farm: FarmCrops, roomId: string): readonly FarmCrop[] => plotOf(farm, roomId)?.crops ?? []
const cropOf = (farm: FarmCrops, roomId: string, id: string): FarmCrop => {
  const crop = cropsOf(farm, roomId).find((item) => item.id === id)
  if (crop === undefined) throw new Error(`missing crop ${roomId}/${id}`)
  return crop
}
const ids = (crops: readonly FarmCrop[]): string[] => crops.map((crop) => crop.id)
const formsOf = (crops: readonly FarmCrop[]): CropForm[] => crops.map((crop) => crop.form)
const allCrops = (farm: FarmCrops): FarmCrop[] => [...farm.plots.flatMap((plot) => plot.crops), ...farm.garden]
const allTrees = (farm: FarmCrops): FarmTree[] => farm.plots.map((plot) => plot.tree).filter((tree): tree is FarmTree => tree !== null)
/** 形态、标记与可读名称键的固定对应（种类、状态与时间另行断言）。 */
const shape = (form: CropForm, marker: CropMarker): Pick<FarmCrop, 'form' | 'labelKey' | 'marker'> => ({ form, labelKey: CROP_LABEL_KEYS[form], marker })
const treeShape = (form: TreeForm, complete = false): FarmTree => ({ complete, form, labelKey: TREE_LABEL_KEYS[form] })
/** 阶段数组：[标题, status, id]。 */
const stages = (...specs: Array<[title: string, status?: string, id?: string]>): Record<string, unknown>[] =>
  specs.map(([title, status, id]) => (id === undefined ? { status, title } : { id, status, title }))

afterEach(() => {
  vi.restoreAllMocks()
})

describe('常量与固定键', () => {
  it('CROP_SPECIES 是固定表，顺序即哈希取模的下标', () => {
    expect([...CROP_SPECIES]).toStrictEqual(['wheat', 'carrot', 'tomato', 'corn', 'pumpkin', 'radish'])
  })

  it('分档阈值是拍板的唯一参数：1 小时、6 小时、24 小时与 0.25 / 0.5 / 0.75', () => {
    expect(SEEDLING_UNTIL_MS).toBe(3600000)
    expect(SPROUT_UNTIL_MS).toBe(21600000)
    expect(WITHER_KEEP_MS).toBe(86400000)
    expect(TREE_SAPLING_BELOW).toBe(0.25)
    expect(TREE_LEAFY_BELOW).toBe(0.5)
    expect(TREE_BLOSSOM_BELOW).toBe(0.75)
  })

  it('labelKey 是固定映射：7 个作物形态键与 4 个果树形态键，值互不重复且都是纯数据键', () => {
    expect(CROP_LABEL_KEYS).toStrictEqual({
      heading: 'farmCropHeading',
      large: 'farmCropLarge',
      mature: 'farmCropMature',
      seedling: 'farmCropSeedling',
      sprout: 'farmCropSprout',
      withered: 'farmCropWithered',
      yellowing: 'farmCropYellowing'
    })
    expect(TREE_LABEL_KEYS).toStrictEqual({ blossom: 'farmTreeBlossom', fruiting: 'farmTreeFruiting', leafy: 'farmTreeLeafy', sapling: 'farmTreeSapling' })
    const keys = [...Object.values(CROP_LABEL_KEYS), ...Object.values(TREE_LABEL_KEYS)]
    expect(new Set(keys).size).toBe(11)
    for (const key of keys) expect(key).toMatch(/^farm(Crop|Tree)[A-Z][a-z]+$/)
  })
})

describe('群任务：五态与 active 时长分档', () => {
  const farm = buildFarmCrops({
    now: NOW,
    rooms: [
      room('room-1', {
        'under-1h': task('active', { startedAt: NOW - HOUR + 1 }),
        'at-1h': task('active', { startedAt: NOW - HOUR }),
        'under-6h': task('active', { startedAt: NOW - 6 * HOUR + 1 }),
        'at-6h': task('active', { startedAt: NOW - 6 * HOUR }),
        'just-now': task('active', { startedAt: NOW }),
        future: task('active', { startedAt: NOW + 5 * DAY }),
        'days-old': task('active', { startedAt: NOW - 3 * DAY })
      })
    ]
  })

  it('active 按距有效开始时间的时长分三档：不足 1 小时幼苗、1 小时起到不足 6 小时发芽、6 小时起大株', () => {
    expect(cropOf(farm, 'room-1', 'under-1h')).toMatchObject(shape('seedling', null))
    expect(cropOf(farm, 'room-1', 'at-1h')).toMatchObject(shape('sprout', null))
    expect(cropOf(farm, 'room-1', 'under-6h')).toMatchObject(shape('sprout', null))
    expect(cropOf(farm, 'room-1', 'at-6h')).toMatchObject(shape('large', null))
    expect(cropOf(farm, 'room-1', 'days-old')).toMatchObject(shape('large', null))
  })

  it('刚开始与开始时间在未来的任务都是幼苗（时长为负或零）', () => {
    expect(cropOf(farm, 'room-1', 'just-now')).toMatchObject(shape('seedling', null))
    expect(cropOf(farm, 'room-1', 'future')).toMatchObject(shape('seedling', null))
  })

  it('review 结穗并带问号、blocked 发黄并带水滴、done 成熟且无标记', () => {
    const cropFarm = buildFarmCrops({
      now: NOW,
      rooms: [room('room-1', { blocked: task('blocked', { startedAt: NOW - 10 * HOUR }), done: task('done'), review: task('review') })]
    })
    expect(cropOf(cropFarm, 'room-1', 'review')).toMatchObject({ form: 'heading', labelKey: 'farmCropHeading', marker: 'question', status: 'review' })
    expect(cropOf(cropFarm, 'room-1', 'blocked')).toMatchObject({ form: 'yellowing', labelKey: 'farmCropYellowing', marker: 'water', status: 'blocked' })
    expect(cropOf(cropFarm, 'room-1', 'done')).toMatchObject({ form: 'mature', labelKey: 'farmCropMature', marker: null, status: 'done' })
  })

  it('cancelled 枯萎并保留到有效更新时间满 24 小时：差 1 毫秒还在，恰好 24 小时即消失，更久也消失', () => {
    const withered = buildFarmCrops({
      now: NOW,
      rooms: [
        room('room-1', {
          'still-there': task('cancelled', { startedAt: NOW - 5 * DAY, updatedAt: NOW - DAY + 1 }),
          'at-24h': task('cancelled', { startedAt: NOW - 5 * DAY, updatedAt: NOW - DAY }),
          'long-gone': task('cancelled', { startedAt: NOW - 5 * DAY, updatedAt: NOW - 2 * DAY })
        })
      ]
    })
    expect(ids(cropsOf(withered, 'room-1'))).toStrictEqual(['still-there'])
    expect(cropOf(withered, 'room-1', 'still-there')).toStrictEqual({
      form: 'withered',
      id: 'still-there',
      labelKey: 'farmCropWithered',
      marker: null,
      species: 'pumpkin',
      status: 'cancelled',
      updatedAt: NOW - DAY + 1
    })
  })

  it('cancelled 没有 updatedAt 时按有效开始时间算 24 小时', () => {
    const cancelledFarm = buildFarmCrops({
      now: NOW,
      rooms: [room('room-1', { fresh: task('cancelled', { createdAt: NOW - HOUR }), old: task('cancelled', { createdAt: NOW - DAY }) })]
    })
    expect(ids(cropsOf(cancelledFarm, 'room-1'))).toStrictEqual(['fresh'])
    expect(cropOf(cancelledFarm, 'room-1', 'fresh').updatedAt).toBe(NOW - HOUR)
  })

  it('status 缺失、不是字符串或不在五态时按 active（与 decodeRoomTasks 一致）', () => {
    const degraded = buildFarmCrops({
      now: NOW,
      rooms: [
        room('room-1', {
          missing: task(undefined, { startedAt: NOW - 7 * HOUR }),
          empty: task('', { startedAt: NOW - 7 * HOUR }),
          unknown: task('paused', { startedAt: NOW - 7 * HOUR }),
          numeric: { startedAt: NOW - 7 * HOUR, status: 42 }
        })
      ]
    })
    for (const id of ['missing', 'empty', 'unknown', 'numeric']) {
      expect(cropOf(degraded, 'room-1', id)).toMatchObject({ form: 'large', status: 'active' })
    }
  })

  it('畸形条目跳过；id 取非空 obj.id，否则取映射键，空键跳过；obj.id 优先于映射键', () => {
    const decoded = buildFarmCrops({
      now: NOW,
      rooms: [
        room('room-1', {
          'null-item': null,
          'array-item': [task('done')],
          'string-item': 'done',
          'number-item': 7,
          '': task('done'),
          'key-only': task('done'),
          'key-vs-id': task('done', { id: 'real-id' }),
          'empty-id': task('done', { id: '' })
        })
      ]
    })
    // 空键且没有 id 的条目被跳过；'key-only' 取映射键；'key-vs-id' 取 obj.id；'empty-id' 的 id 是空串，回退到映射键
    expect(ids(cropsOf(decoded, 'room-1'))).toStrictEqual(['empty-id', 'key-only', 'real-id'])
  })
})

describe('有效开始时间与有效更新时间', () => {
  it('有效开始时间依次取有限的 startedAt、有限的 createdAt、now；有效更新时间依次取有限的 updatedAt、有效开始时间', () => {
    const farm = buildFarmCrops({
      now: NOW,
      rooms: [
        room('room-1', {
          both: task('active', { createdAt: NOW - 10 * HOUR, startedAt: NOW - 2 * HOUR, updatedAt: NOW - HOUR }),
          'created-only': task('active', { createdAt: NOW - 10 * HOUR, updatedAt: NOW - 30 * 60000 }),
          'neither': task('active', { title: 'no time fields' }),
          'non-finite': task('active', { createdAt: '2026-01-01T00:00:00.000Z', startedAt: Number.NaN, updatedAt: Number.POSITIVE_INFINITY })
        })
      ]
    })
    // both：开始取 startedAt（2 小时 → 发芽），更新取 updatedAt
    expect(cropOf(farm, 'room-1', 'both')).toMatchObject({ form: 'sprout', updatedAt: NOW - HOUR })
    // created-only：开始回退到 createdAt（10 小时 → 大株），更新取自己的 updatedAt
    expect(cropOf(farm, 'room-1', 'created-only')).toMatchObject({ form: 'large', updatedAt: NOW - 30 * 60000 })
    // neither：开始与更新都是 now（幼苗）
    expect(cropOf(farm, 'room-1', 'neither')).toMatchObject({ form: 'seedling', updatedAt: NOW })
    // 非有限数视作缺失：ISO 字符串、NaN、Infinity 都不算时间
    expect(cropOf(farm, 'room-1', 'non-finite')).toMatchObject({ form: 'seedling', updatedAt: NOW })
  })

  it('0 是有限的时间：1970 年的开始时间是大株，更新时间回退为它', () => {
    const farm = buildFarmCrops({ now: NOW, rooms: [room('room-1', { zero: task('active', { startedAt: 0 }) })] })
    expect(cropOf(farm, 'room-1', 'zero')).toMatchObject({ form: 'large', updatedAt: 0 })
  })
})

describe('排序与 plots', () => {
  it('垄内作物按有效开始时间升序，时间相同再按 id 的 UTF-16 码元序（a-10 排在 a-2 前、大写排在小写前）', () => {
    const farm = buildFarmCrops({
      now: NOW,
      rooms: [
        room('room-1', {
          'a-2': task('active', { startedAt: NOW - 3 * HOUR }),
          'aB': task('active', { startedAt: NOW - HOUR }),
          'a-10': task('active', { startedAt: NOW - 3 * HOUR }),
          late: task('active', { startedAt: NOW - 60000 }),
          ab: task('active', { startedAt: NOW - HOUR }),
          'zz-earliest': task('active', { createdAt: NOW - 9 * HOUR })
        })
      ]
    })
    // 开始时间早的在前：9 小时前 → 3 小时前（a-10、a-2）→ 1 小时前（aB、ab）→ 1 分钟前
    expect(ids(cropsOf(farm, 'room-1'))).toStrictEqual(['zz-earliest', 'a-10', 'a-2', 'aB', 'ab', 'late'])
  })

  it('回退后的时间参与排序：缺 startedAt 有 createdAt 的按 createdAt，两者都缺的按 now 排在最后', () => {
    const farm = buildFarmCrops({
      now: NOW,
      rooms: [
        room('room-1', {
          queued: task(undefined),
          created: task('active', { createdAt: NOW - 2 * HOUR }),
          started: task('active', { startedAt: NOW - 4 * HOUR })
        })
      ]
    })
    expect(ids(cropsOf(farm, 'room-1'))).toStrictEqual(['started', 'created', 'queued'])
    expect(formsOf(cropsOf(farm, 'room-1'))).toStrictEqual(['sprout', 'sprout', 'seedling'])
  })

  it('plots 按输入 rooms 顺序每群一垄：空 tasks 保留空 crops，没有 tasks 也是空；非对象或缺 id 的房间项跳过', () => {
    const farm = buildFarmCrops({
      now: NOW,
      rooms: [room('room-b', {}), null, room('room-a', { x: task('done') }), { id: '', tasks: {} }, 'room-c', { tasks: { y: task('done') } }, room('room-c', [], null)]
    })
    expect(farm.plots.map((plot) => plot.roomId)).toStrictEqual(['room-b', 'room-a', 'room-c'])
    expect(plotOf(farm, 'room-b')).toStrictEqual({ crops: [], roomId: 'room-b', tree: null })
    expect(ids(cropsOf(farm, 'room-a'))).toStrictEqual(['x'])
    expect(plotOf(farm, 'room-c')).toStrictEqual({ crops: [], roomId: 'room-c', tree: null })
  })

  it('tasks 是数组或 null 时该垄没有作物，不抛错', () => {
    const farm = buildFarmCrops({ now: NOW, rooms: [room('room-1', [task('done')]), room('room-2', null), room('room-3', 'text')] })
    for (const roomId of ['room-1', 'room-2', 'room-3']) expect(cropsOf(farm, roomId)).toStrictEqual([])
  })

  it('模型不去重 id：同一垄里 id 相同的两个条目都保留，时间相同保持输入顺序', () => {
    const farm = buildFarmCrops({
      now: NOW,
      rooms: [room('room-1', { first: task('done', { id: 'dup', startedAt: NOW - HOUR }), second: task('review', { id: 'dup', startedAt: NOW - HOUR }) })]
    })
    expect(cropsOf(farm, 'room-1').map((crop) => [crop.id, crop.status])).toStrictEqual([
      ['dup', 'done'],
      ['dup', 'review']
    ])
  })
})

describe('作物种类（FNV-1a 模 6）', () => {
  it('种类由 id 的哈希在固定表里选取，六种各有一例（期望是独立手算的，不借实现）', () => {
    const expected: Array<[id: string, species: FarmCrop['species']]> = [
      ['task-1', 'wheat'],
      ['task-2', 'carrot'],
      ['task-3', 'tomato'],
      ['task-6', 'corn'],
      ['task-7', 'pumpkin'],
      ['task-0', 'radish']
    ]
    const farm = buildFarmCrops({ now: NOW, rooms: [room('room-1', Object.fromEntries(expected.map(([id]) => [id, task('done')]))) ] })
    for (const [id, species] of expected) expect(cropOf(farm, 'room-1', id).species, id).toBe(species)
    expect(new Set(allCrops(farm).map((crop) => crop.species))).toEqual(new Set(CROP_SPECIES))
  })

  it('哈希只认 id 本身：同一种作物换一个 id 可能换种类，私聊作物用同一张表', () => {
    const expected: Array<[id: string, species: FarmCrop['species']]> = [
      ['seedling-task', 'tomato'],
      ['review-task', 'corn'],
      ['blocked-task', 'radish'],
      ['done-task', 'carrot'],
      ['cancelled-task', 'wheat'],
      ['g-1', 'pumpkin']
    ]
    const farm = buildFarmCrops({
      bots: [{ tasks: expected.map(([id]) => task('running', { id })) }],
      now: NOW,
      rooms: [room('room-1', Object.fromEntries(expected.map(([id]) => [id, task('done')])))]
    })
    for (const [id, species] of expected) {
      expect(cropOf(farm, 'room-1', id).species, `plot ${id}`).toBe(species)
      expect(farm.garden.find((crop) => crop.id === id)?.species, `garden ${id}`).toBe(species)
    }
  })
})

describe('私聊菜园', () => {
  it('三种进行态是 active（同三档时长）、completed 与 done 是 done、四种终止态是 cancelled（24 小时后消失）', () => {
    const farm = buildFarmCrops({
      bots: [
        {
          tasks: [
            task('running', { id: 'p-running', startedAt: NOW - 30 * 60000 }),
            task('waiting_work', { id: 'p-waiting-work', startedAt: NOW - 3 * HOUR }),
            task('waiting_approval', { id: 'p-waiting-approval', startedAt: NOW - 8 * HOUR }),
            task('completed', { id: 'p-completed' }),
            task('done', { id: 'p-done' }),
            task('failed', { id: 'p-failed', updatedAt: NOW - HOUR }),
            task('stopped', { id: 'p-stopped', updatedAt: NOW - DAY + 1 }),
            task('interrupted', { id: 'p-interrupted', updatedAt: NOW - DAY }),
            task('cancelled', { id: 'p-cancelled', updatedAt: NOW - 3 * DAY })
          ]
        }
      ],
      now: NOW
    })
    const statusAndForm = Object.fromEntries(farm.garden.map((crop) => [crop.id, [crop.status, crop.form, crop.marker]]))
    expect(statusAndForm).toStrictEqual({
      'p-completed': ['done', 'mature', null],
      'p-done': ['done', 'mature', null],
      'p-failed': ['cancelled', 'withered', null],
      'p-running': ['active', 'seedling', null],
      'p-stopped': ['cancelled', 'withered', null],
      'p-waiting-approval': ['active', 'large', null],
      'p-waiting-work': ['active', 'sprout', null]
    })
    // 满 24 小时的两条（p-interrupted、p-cancelled）已经消失
    expect(ids(farm.garden)).toStrictEqual(['p-waiting-approval', 'p-waiting-work', 'p-running', 'p-completed', 'p-done', 'p-failed', 'p-stopped'])
  })

  it('带非空 roomId 的条目属于群，不进菜园；roomId 缺失、不是字符串或为空串才进', () => {
    const farm = buildFarmCrops({
      bots: [
        {
          tasks: [
            task('running', { id: 'no-room' }),
            task('running', { id: 'empty-room', roomId: '' }),
            task('running', { id: 'null-room', roomId: null }),
            task('running', { id: 'number-room', roomId: 0 }),
            task('running', { id: 'group-task', roomId: 'room-9' })
          ]
        }
      ],
      now: NOW
    })
    expect(ids(farm.garden)).toStrictEqual(['empty-room', 'no-room', 'null-room', 'number-room'])
    expect(farm.plots).toStrictEqual([])
  })

  it('未知状态、缺失状态、缺 id 与畸形条目跳过；tasks 不是数组时跳过该 Bot；按 bots 输入顺序收集后统一排序', () => {
    const farm = buildFarmCrops({
      bots: [
        { tasks: [task('queued', { id: 'p-queued' }), task(undefined, { id: 'p-no-status' }), task('running'), null, 'x', task('running', { id: '' })] },
        { tasks: 'not-an-array' },
        null,
        { tasks: [task('done', { id: 'p-late', startedAt: NOW - HOUR })] },
        { tasks: [task('running', { id: 'p-early', startedAt: NOW - 2 * HOUR })] }
      ],
      now: NOW
    })
    expect(ids(farm.garden)).toStrictEqual(['p-early', 'p-late'])
  })

  it('私聊任务缺 startedAt 时按 createdAt、两者都缺按 now：排队未开工的都是幼苗', () => {
    const farm = buildFarmCrops({
      bots: [{ tasks: [task('running', { id: 'p-queued' }), task('running', { id: 'p-created', createdAt: NOW - 10 * HOUR })] }],
      now: NOW
    })
    expect(farm.garden.map((crop) => [crop.id, crop.form, crop.updatedAt])).toStrictEqual([
      ['p-created', 'large', NOW - 10 * HOUR],
      ['p-queued', 'seedling', NOW]
    ])
  })

  it('bots 缺失、为 null 或不是数组时菜园为空，不抛错', () => {
    for (const bots of [undefined, null, 'bot', 7, {}]) {
      expect(buildFarmCrops({ bots, now: NOW }).garden).toStrictEqual([])
    }
  })
})

describe('群目标果树', () => {
  const farmOf = (goal: unknown) => buildFarmCrops({ now: NOW, rooms: [room('room-1', {}, goal)] })
  const treeOf = (goal: unknown) => plotOf(farmOf(goal), 'room-1')?.tree

  it('goal 缺失、不是对象，或既没有 title 也没有 objective 时没有果树；objective 可以顶替 title', () => {
    expect(treeOf(undefined)).toBeNull()
    expect(treeOf(null)).toBeNull()
    expect(treeOf([])).toBeNull()
    expect(treeOf('goal')).toBeNull()
    expect(treeOf({ stages: stages(['s1', 'active']) })).toBeNull()
    expect(treeOf({ objective: '', title: '', stages: stages(['s1', 'active']) })).toBeNull()
    expect(treeOf({ objective: 'objective text', stages: stages(['s1', 'active']) })).toStrictEqual(treeShape('fruiting'))
  })

  it('stages 只保留有非空标题的项：status 缺省 pending，passed / done 是 done，active 是 active，其余 pending；id 取非空字符串否则 null', () => {
    // 四个阶段里只有一个无标题的被丢掉：剩下 pending、done、active → current 匹配 active（下标 2）→ 3/3 = 1 → 结果
    const tree = treeOf({
      current: 's-active',
      stages: [null, 'text', { title: '', status: 'active' }, { status: 'passed', title: 's-passed' }, { id: 9, status: 'done', title: 's-done' }, { id: 's-active', status: 'active', title: 'active one' }, { status: 'weird', title: 's-weird' }],
      title: 'goal'
    })
    expect(tree).toStrictEqual(treeShape('fruiting'))
  })

  it('current 依次按阶段 id、阶段标题、首个 active 解析；都没有时按已完成比例', () => {
    const specs = stages(['first', 'pending', 's-first'], ['second', 'pending', 's-second'], ['third', 'pending', 's-third'], ['fourth', 'pending', 's-fourth'])
    // 2/4 = 0.5 → 开花；按标题匹配到第三个 → 3/4 = 0.75 → 结果；首个 active 是第二个 → 0.5 → 开花；都不匹配且无 done → 0 → 幼苗
    expect(treeOf({ current: 's-second', stages: specs, title: 'goal' })).toStrictEqual(treeShape('blossom'))
    expect(treeOf({ current: 'third', stages: specs, title: 'goal' })).toStrictEqual(treeShape('fruiting'))
    expect(treeOf({ current: 'nope', stages: stages(['first', 'pending', 'a'], ['second', 'active', 'b'], ['third', 'pending', 'c'], ['fourth', 'pending', 'd']), title: 'goal' })).toStrictEqual(treeShape('blossom'))
    expect(treeOf({ stages: specs, title: 'goal' })).toStrictEqual(treeShape('sapling'))
  })

  it('id 匹配优先于标题：一个阶段 id 等于另一个阶段的标题时取 id 匹配的那个', () => {
    // 按 id 匹配到第二个（2/3 → 开花）；若按标题匹配会取第一个（1/3 → 长叶）
    const tree = treeOf({ current: 'b', stages: stages(['b', 'pending', 'a'], ['x', 'pending', 'b'], ['c', 'pending', 'c']), title: 'goal' })
    expect(tree).toStrictEqual(treeShape('blossom'))
  })

  it('四档边界：比例 0 是 sapling，0.25 是 leafy，0.5 是 blossom，0.75 起是 fruiting', () => {
    const byRatio = (index: number, total: number) => treeOf({ current: `s${index}`, stages: stages(...Array.from({ length: total }, (_, i) => [`t${i}`, 'pending', `s${i}`] as [string, string, string])), title: 'goal' })
    expect(byRatio(0, 0)).toStrictEqual(treeShape('sapling'))
    expect(byRatio(0, 5)).toStrictEqual(treeShape('sapling'))
    expect(byRatio(0, 4)).toStrictEqual(treeShape('leafy'))
    expect(byRatio(1, 8)).toStrictEqual(treeShape('leafy'))
    expect(byRatio(1, 4)).toStrictEqual(treeShape('blossom'))
    expect(byRatio(3, 8)).toStrictEqual(treeShape('blossom'))
    expect(byRatio(2, 4)).toStrictEqual(treeShape('fruiting'))
    expect(byRatio(3, 4)).toStrictEqual(treeShape('fruiting'))
  })

  it('没有 current 时首个 active 决定比例；多个 active 取第一个；全部 pending 且没有 done 是 0', () => {
    expect(treeOf({ stages: stages(['a', 'pending', 'a'], ['b', 'active', 'b'], ['c', 'active', 'c'], ['d', 'pending', 'd']), title: 'goal' })).toStrictEqual(treeShape('blossom'))
    expect(treeOf({ stages: stages(['a', 'pending', 'a'], ['b', 'pending', 'b'], ['c', 'pending', 'c'], ['d', 'pending', 'd']), title: 'goal' })).toStrictEqual(treeShape('sapling'))
  })

  it('没有可解析的 current 时按已完成比例：done 的个数除以总数', () => {
    expect(treeOf({ current: 'missing', stages: stages(['a', 'done', 'a'], ['b', 'passed', 'b'], ['c', 'pending', 'c'], ['d', 'pending', 'd']), title: 'goal' })).toStrictEqual(treeShape('blossom'))
    expect(treeOf({ stages: stages(['a', 'done', 'a'], ['b', 'passed', 'b'], ['c', 'pending', 'c'], ['d', 'pending', 'd']), title: 'goal' })).toStrictEqual(treeShape('blossom'))
  })

  it('complete：goal.status 是 complete，或全部阶段 done；complete 的树满树结果', () => {
    expect(treeOf({ stages: stages(['a', 'pending', 'a'], ['b', 'pending', 'b']), status: 'complete', title: 'goal' })).toStrictEqual(treeShape('fruiting', true))
    expect(treeOf({ stages: stages(['a', 'passed', 'a'], ['b', 'done', 'b']), status: 'active', title: 'goal' })).toStrictEqual(treeShape('fruiting', true))
    // 单阶段进行中：比例 1 → 满树结果，但目标没完成
    expect(treeOf({ stages: stages(['only', 'active', 'only']), status: 'active', title: 'goal' })).toStrictEqual(treeShape('fruiting', false))
    // status 是 complete 时即使还有未完成阶段也算完成
    expect(treeOf({ stages: stages(['a', 'done', 'a'], ['b', 'pending', 'b']), status: 'complete', title: 'goal' })).toStrictEqual(treeShape('fruiting', true))
    expect(treeOf({ status: 'complete', title: 'goal' })).toStrictEqual(treeShape('fruiting', true))
  })

  it('goal.status 为 stopped / paused / drafting 或缺失时按同一规则计算，complete 只认 complete', () => {
    for (const status of ['stopped', 'paused', 'drafting', undefined, '', 'COMPLETE']) {
      // 一半已完成、没有进行中的阶段：按已完成比例是开花，目标没完成
      expect(treeOf({ stages: stages(['a', 'done', 'a'], ['b', 'pending', 'b']), status, title: 'goal' }), String(status)).toStrictEqual(treeShape('blossom'))
      expect(treeOf({ stages: stages(['a', 'done', 'a'], ['b', 'done', 'b']), status, title: 'goal' }), String(status)).toStrictEqual(treeShape('fruiting', true))
    }
  })

  it('stages 不是数组、为空或全是无效项时比例是 0（幼苗），有标题才成为目标', () => {
    expect(treeOf({ stages: null, title: 'goal' })).toStrictEqual(treeShape('sapling'))
    expect(treeOf({ stages: {}, title: 'goal' })).toStrictEqual(treeShape('sapling'))
    expect(treeOf({ stages: [], title: 'goal' })).toStrictEqual(treeShape('sapling'))
    expect(treeOf({ stages: [null, { title: '' }, 5], title: 'goal' })).toStrictEqual(treeShape('sapling'))
  })

  it('果树只输出 complete、form 与 labelKey 三项', () => {
    // 两个阶段、当前是第一个：1/2 → 开花
    expect(treeOf({ current: 's1', stages: stages(['stage title', 'active', 's1'], ['second', 'pending', 's2']), status: 'active', title: 'goal' })).toStrictEqual({ complete: false, form: 'blossom', labelKey: 'farmTreeBlossom' })
  })
})

describe('缺字段与畸形输入一律按空降级，不抛错', () => {
  it('只有 now 时既没有垄也没有菜园', () => {
    expect(buildFarmCrops({ now: NOW })).toStrictEqual({ garden: [], plots: [] })
  })

  it('rooms 缺失、为 null 或不是数组时没有垄', () => {
    for (const rooms of [undefined, null, 'room', 7, { id: 'room-1' }]) {
      expect(buildFarmCrops({ now: NOW, rooms }).plots).toStrictEqual([])
    }
  })

  it('now 不是有限数时按 0 计算时长与回退', () => {
    // 开始时间早于 0 十小时：相对 0 已过 10 小时，是大株
    expect(buildFarmCrops({ now: Number.NaN, rooms: [room('room-1', { a: task('active', { startedAt: -10 * HOUR }) })] }).plots[0]?.crops[0]).toMatchObject({ form: 'large', updatedAt: -10 * HOUR })
    expect(buildFarmCrops({ now: Number.POSITIVE_INFINITY, rooms: [room('room-1', { a: task('active') })] }).plots[0]?.crops[0]).toMatchObject({ form: 'seedling', updatedAt: 0 })
  })

  it('嵌套畸形（房间里的任务值、目标值、Bot 的任务值）都不抛错', () => {
    const weird = { bots: [{ tasks: [{}, null, 1, true, { id: 'ok', status: 'running', startedAt: {}, updatedAt: [] }] }], now: NOW, rooms: [{}, null, 3, { goal: { stages: [[], {}], title: 'g' }, id: 'room-1', tasks: { a: { startedAt: {}, status: 'active', updatedAt: null } } }] }
    expect(() => buildFarmCrops(weird)).not.toThrow()
    expect(buildFarmCrops(weird)).toStrictEqual({
      garden: [{ form: 'seedling', id: 'ok', labelKey: 'farmCropSeedling', marker: null, species: 'corn', status: 'active', updatedAt: NOW }],
      plots: [{ crops: [{ form: 'seedling', id: 'a', labelKey: 'farmCropSeedling', marker: null, species: 'pumpkin', status: 'active', updatedAt: NOW }], roomId: 'room-1', tree: { complete: false, form: 'sapling', labelKey: 'farmTreeSapling' } }]
    })
  })

  it('纯函数：同样的输入与 now 得到同样的输出，不修改输入', () => {
    const input = { bots: [{ tasks: [task('running', { id: 'p1', startedAt: NOW - HOUR })] }], now: NOW, rooms: [room('room-1', { a: task('review', { startedAt: NOW - 2 * HOUR }) }, { stages: stages(['s', 'active']), title: 'goal' })] }
    const snapshot = JSON.stringify(input)
    expect(buildFarmCrops(input)).toStrictEqual(buildFarmCrops(input))
    expect(JSON.stringify(input)).toBe(snapshot)
  })
})

describe('隐私、可读名称键与纯度', () => {
  const privateInput = {
    bots: [{ tasks: [task('running', { goal: SENTINEL, id: 'p1', notes: [{ text: SENTINEL }], progress: SENTINEL, result: SENTINEL, startedAt: NOW - HOUR, title: SENTINEL })] }],
    now: NOW,
    rooms: [
      {
        goal: { current: SENTINEL, objective: SENTINEL, stages: [{ id: SENTINEL, title: SENTINEL }], status: 'active', title: SENTINEL },
        id: 'room-1',
        tasks: {
          t1: { blocked: { cause: SENTINEL }, botId: SENTINEL, goal: SENTINEL, id: 't1', notes: [{ text: SENTINEL }], progress: SENTINEL, result: SENTINEL, startedAt: NOW - 2 * HOUR, status: 'review' },
          t2: { cancelled: true, id: 't2', reason: SENTINEL, startedAt: NOW - DAY, status: 'cancelled', title: SENTINEL, updatedAt: NOW - 2 * DAY }
        }
      }
    ]
  }

  it('输出只含约定的白名单字段，任务正文（goal、title、progress、result、备注）不进入输出', () => {
    const farm = buildFarmCrops(privateInput)
    for (const crop of allCrops(farm)) expect(Object.keys(crop).sort()).toStrictEqual(['form', 'id', 'labelKey', 'marker', 'species', 'status', 'updatedAt'])
    for (const plot of farm.plots) expect(Object.keys(plot).sort()).toStrictEqual(['crops', 'roomId', 'tree'])
    for (const tree of allTrees(farm)) expect(Object.keys(tree).sort()).toStrictEqual(['complete', 'form', 'labelKey'])
    expect(Object.keys(farm).sort()).toStrictEqual(['garden', 'plots'])
  })

  it('哨兵正文不出现在输出对象与序列化文本里', () => {
    const farm = buildFarmCrops(privateInput)
    expect(JSON.stringify(farm)).not.toContain(SENTINEL)
    expect(allCrops(farm).length).toBeGreaterThan(0)
    expect(allTrees(farm).length).toBeGreaterThan(0)
  })

  it('不写日志：调用期间 console 的任何方法都没被调用；不读墙钟与随机数', () => {
    const spies = ['debug', 'error', 'info', 'log', 'warn'].map((name) => vi.spyOn(console, name as 'log').mockImplementation(() => undefined))
    const dateNow = vi.spyOn(Date, 'now')
    const random = vi.spyOn(Math, 'random')
    buildFarmCrops(privateInput)
    for (const spy of spies) expect(spy).not.toHaveBeenCalled()
    expect(dateNow).not.toHaveBeenCalled()
    expect(random).not.toHaveBeenCalled()
  })

  it('每株作物与每棵果树都带固定 labelKey，且都在 11 个键之内', () => {
    const farm = buildFarmCrops(privateInput)
    const allowed = new Set<string>([...Object.values(CROP_LABEL_KEYS), ...Object.values(TREE_LABEL_KEYS)])
    for (const crop of allCrops(farm)) expect(allowed.has(crop.labelKey)).toBe(true)
    for (const tree of allTrees(farm)) expect(allowed.has(tree.labelKey)).toBe(true)
    // 垄里的 review 任务结穗；菜园里的私聊任务恰好开始 1 小时，是发芽
    expect(allCrops(farm).map((crop) => crop.labelKey)).toStrictEqual(['farmCropHeading', 'farmCropSprout'])
  })

  it('farm-crops.ts 的非注释行没有中文字面量（文案留给 I18n）', async () => {
    const fs = (await import('node:fs' as string)) as { readFileSync(path: URL): Uint8Array }
    const source = new TextDecoder().decode(fs.readFileSync(new URL('farm-crops.ts', import.meta.url)))
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\/\/.*$/gm, '')
    expect(/[\u4e00-\u9fff]+/.exec(code)?.[0] ?? null).toBeNull()
  })

  it('全部七种作物形态与四种果树形态都能出现，并且各带自己的 labelKey', () => {
    const farm = buildFarmCrops({
      now: NOW,
      rooms: [
        room('room-1', { m: task('done'), s: task('active', { startedAt: NOW - HOUR + 1 }) }, { stages: stages(['a', 'pending']), title: 'g' }),
        room('room-2', { b: task('blocked'), h: task('review'), l: task('active', { startedAt: NOW - DAY }), w: task('cancelled', { updatedAt: NOW }), y: task('active', { startedAt: NOW - 2 * HOUR }) }, { stages: stages(['a', 'active']), title: 'g' }),
        room('room-3', {}, { stages: stages(['a', 'done'], ['b', 'pending']), title: 'g' }),
        room('room-4', {}, { stages: stages(['a', 'done'], ['b', 'done']), title: 'g' }),
        // 一半已完成是开花（room-3）；四分之一已完成是长叶（room-5）
        room('room-5', {}, { stages: stages(['a', 'done'], ['b', 'pending'], ['c', 'pending'], ['d', 'pending']), title: 'g' })
      ]
    })
    expect(new Set(allCrops(farm).map((crop) => crop.form))).toEqual(new Set(['seedling', 'sprout', 'large', 'heading', 'mature', 'yellowing', 'withered']))
    expect(new Set(allTrees(farm).map((tree) => tree.form))).toEqual(new Set(['sapling', 'leafy', 'blossom', 'fruiting']))
    for (const crop of allCrops(farm)) expect(crop.labelKey).toBe(CROP_LABEL_KEYS[crop.form])
    for (const tree of allTrees(farm)) expect(tree.labelKey).toBe(TREE_LABEL_KEYS[tree.form])
    const statusOf: CropStatus[] = allCrops(farm).map((crop) => crop.status)
    for (const status of ['active', 'review', 'blocked', 'done', 'cancelled']) expect(statusOf).toContain(status)
  })
})

describe('跨端对齐夹具（testdata/pixel-office/farm：Android core 后续断言同一份期望）', () => {
  const root = new URL('../../../', import.meta.url)
  const readText = async (name: string): Promise<string> => {
    const fs = (await import('node:fs' as string)) as { readFileSync(path: URL): Uint8Array }
    return new TextDecoder().decode(fs.readFileSync(new URL(`testdata/pixel-office/farm/${name}`, root)))
  }
  const FARM_CASE_IDS = ['room-statuses-and-durations', 'species-and-ordering', 'private-garden', 'goal-trees', 'missing-and-malformed']
  let casesText = ''
  let expectedText = ''
  const caseOf = (id: string): Record<string, unknown> => {
    const found = (JSON.parse(casesText) as { cases: Array<Record<string, unknown> & { id: string }> }).cases.find((item) => item.id === id)
    if (found === undefined) throw new Error(`夹具里没有用例 ${id}`)
    return found
  }
  const expectedOf = (id: string): { garden: unknown; plots: unknown } => {
    const found = (JSON.parse(expectedText) as { results: Array<{ garden: unknown; id: string; plots: unknown }> }).results.find((item) => item.id === id)
    if (found === undefined) throw new Error(`期望里没有用例 ${id}`)
    return { garden: found.garden, plots: found.plots }
  }
  beforeAll(async () => {
    casesText = await readText('cases.json')
    expectedText = await readText('expected.json')
  })

  it('两份文件的 schema、必备用例与顺序：cases 与 results 的 id 逐项相同', () => {
    expect((JSON.parse(casesText) as { schema: string }).schema).toBe('pixel-office-farm-cases/v1')
    expect((JSON.parse(expectedText) as { schema: string }).schema).toBe('pixel-office-farm-expected/v1')
    const caseIds = (JSON.parse(casesText) as { cases: Array<{ id: string }> }).cases.map((item) => item.id)
    const resultIds = (JSON.parse(expectedText) as { results: Array<{ id: string }> }).results.map((item) => item.id)
    expect(caseIds).toStrictEqual(FARM_CASE_IDS)
    expect(resultIds).toStrictEqual(caseIds)
  })

  it.each(FARM_CASE_IDS)('参考实现对用例 %s 的输出深度等于期望', (id) => {
    const output = buildFarmCrops(caseOf(id) as unknown as FarmCropsInput)
    expect(output).toStrictEqual(expectedOf(id))
  })

  it('期望覆盖 7 种作物形态、4 种果树形态、6 种种类、5 种状态与问号 / 水滴标记，complete 两值都有', () => {
    const farm = buildFarmCrops(caseOf('room-statuses-and-durations') as unknown as FarmCropsInput)
    expect(new Set(allCrops(farm).map((crop) => crop.form))).toEqual(new Set(['seedling', 'sprout', 'large', 'heading', 'mature', 'yellowing', 'withered']))
    expect(new Set(allCrops(farm).map((crop) => crop.status))).toEqual(new Set(['active', 'review', 'blocked', 'done', 'cancelled']))
    expect(new Set(allCrops(farm).map((crop) => crop.marker)).has(null)).toBe(true)
    const trees = buildFarmCrops(caseOf('goal-trees') as unknown as FarmCropsInput)
    expect(new Set(allTrees(trees).map((tree) => tree.form))).toEqual(new Set(['sapling', 'leafy', 'blossom', 'fruiting']))
    expect(new Set(allTrees(trees).map((tree) => tree.complete))).toEqual(new Set([true, false]))
    const species = buildFarmCrops(caseOf('species-and-ordering') as unknown as FarmCropsInput)
    expect(new Set(allCrops(species).map((crop) => crop.species))).toEqual(new Set(CROP_SPECIES))
  })

  it('夹具输入带哨兵正文；期望文本与参考实现的序列化输出都不含哨兵', () => {
    expect(casesText).toContain(SENTINEL)
    expect(expectedText).not.toContain(SENTINEL)
    for (const id of FARM_CASE_IDS) expect(JSON.stringify(buildFarmCrops(caseOf(id) as unknown as FarmCropsInput)), id).not.toContain(SENTINEL)
  })

  it('私聊菜园夹具确有两类回退：缺 startedAt 有 createdAt（大株）与两者都缺（幼苗）', () => {
    const garden = buildFarmCrops(caseOf('private-garden') as unknown as FarmCropsInput).garden
    expect(garden.find((crop) => crop.id === 'p-queued')).toMatchObject({ form: 'large', updatedAt: NOW - 10 * HOUR })
    expect(garden.find((crop) => crop.id === 'p-just-queued')).toMatchObject({ form: 'seedling', updatedAt: NOW })
    // 带 roomId 的群任务没有进菜园
    expect(garden.map((crop) => crop.id)).not.toContain('p-group')
  })
})
