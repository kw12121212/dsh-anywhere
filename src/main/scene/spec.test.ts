import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { readLayoutRules } from './layout'
import { buildSceneModel } from './model'
import { byCodepoint, codepointCompare, parseSceneSpec, SCENE_SPEC_PARTITION_NAMES, SceneSpecError, sortedDistinct, type SceneSpec } from './spec'
import { StatusContext } from './states'
import { loadSceneSpec, repoRoot } from './testkit'

const raw = readFileSync(`${repoRoot}testdata/pixel-office/scene-spec.json`, 'utf8')

interface RuleCopy {
  id: string
  params: Record<string, unknown>
  statement: string
}
interface SpecCopy {
  partitions: Partial<Record<string, { rules?: RuleCopy[] }>>
}
const copy = (): SpecCopy => JSON.parse(raw) as SpecCopy
const ruleOf = (spec: SpecCopy, partition: string, id: string): RuleCopy => {
  const rule = spec.partitions[partition]?.rules?.find((item) => item.id === id)
  if (rule === undefined) throw new Error(`规格副本里没有 ${partition}/${id}`)
  return rule
}

describe('parseSceneSpec（scene-spec-single-source）', () => {
  it('九个分区齐备，规则 id 在分区内互异', () => {
    const spec = loadSceneSpec()
    for (const name of SCENE_SPEC_PARTITION_NAMES) {
      const ids = spec.partitions[name]?.map((rule) => rule.id)
      expect(ids, name).toBeDefined()
      expect(new Set(ids).size, name).toBe(ids?.length)
      for (const id of ids ?? []) expect(id, name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/)
    }
    // 【适配理由：electron-office-ambient-actors 新增 ambient 分区（场景规格单一来源：PARTITIONS 首项加 ambient），分区数 9 → 10；
    //   本条锁定「分区齐备、规则 id 在分区内互异且数量固定」的意图不变】
    // 【适配理由：electron-office-actor-interaction 新增 interaction 分区（村民互动朝向与举手格规则），分区数 10 → 11；
    //   锁定的意图同上一条适配理由，不变】
    expect(SCENE_SPEC_PARTITION_NAMES.length).toBe(11)
  })

  it('缺分区时报错并点名分区', () => {
    const spec = copy()
    delete spec.partitions.pathfinding
    expect(() => parseSceneSpec(JSON.stringify(spec))).toThrow(SceneSpecError)
    expect(() => parseSceneSpec(JSON.stringify(spec))).toThrow('pathfinding')
  })

  it('规则 id 不是非空字符串、id 重复或缺 rules 数组时报错', () => {
    const blank = copy()
    ruleOf(blank, 'model', 'model-tick').id = ''
    expect(() => parseSceneSpec(JSON.stringify(blank))).toThrow('model')
    const missing = copy()
    delete (ruleOf(missing, 'model', 'model-tick') as Partial<RuleCopy>).id
    expect(() => parseSceneSpec(JSON.stringify(missing))).toThrow('model')
    const duplicate = copy()
    ruleOf(duplicate, 'layout', 'layout-door').id = 'layout-walkable'
    expect(() => parseSceneSpec(JSON.stringify(duplicate))).toThrow('重复')
    const noRules = copy()
    delete noRules.partitions.states?.rules
    expect(() => parseSceneSpec(JSON.stringify(noRules))).toThrow('states')
  })

  it('不是合法 JSON 或缺 partitions 对象时报错', () => {
    expect(() => parseSceneSpec('{')).toThrow('合法 JSON')
    expect(() => parseSceneSpec('[]')).toThrow('partitions')
    expect(() => parseSceneSpec('{"partitions":[]}')).toThrow('partitions')
  })

  it('取参：string、int 与 list 的逗号字符串、字符串数组两种形态', () => {
    const spec = loadSceneSpec()
    expect(spec.string('model', 'model-floors-from-sections', 'openFloorId')).toBe('open-floor')
    expect(spec.int('layout', 'layout-room-size', 'seatColumns')).toBe(2)
    expect(spec.list('states', 'states-priority', 'priority')).toEqual(['error', 'offline', 'paused', 'waiting', 'working', 'done', 'idle'])
    expect(spec.list('visiting', 'visiting-delegation', 'terminalStatuses')).toEqual(['done', 'failed', 'stopped'])
    const arrayForm = copy()
    ruleOf(arrayForm, 'model', 'model-tick').params.listParam = ['b', 'a', '', 3, ' a ']
    expect(parseSceneSpec(JSON.stringify(arrayForm)).list('model', 'model-tick', 'listParam')).toEqual(['b', 'a', 'a'])
    expect(spec.rule('layout', 'layout-door').statement).toContain('门开在朝向所在街道的一侧外墙正中')
  })

  it('参数缺失或类型不符、规则不存在时报错', () => {
    const spec = loadSceneSpec()
    const at = (run: () => unknown, fragment: string): void => {
      expect(run).toThrow(SceneSpecError)
      expect(run).toThrow(fragment)
    }
    at(() => spec.int('layout', 'layout-door', 'wall'), 'wall')
    at(() => spec.string('layout', 'layout-room-size', 'seatColumns'), 'seatColumns')
    at(() => spec.int('layout', 'layout-room-size', 'notThere'), 'notThere')
    at(() => spec.string('layout', 'layout-door', 'notThere'), 'notThere')
    at(() => spec.list('layout', 'layout-room-size', 'seatColumns'), 'seatColumns')
    at(() => spec.rule('layout', 'not-a-rule'), 'not-a-rule')
    at(() => spec.rule('not-a-partition', 'layout-door'), 'not-a-partition')
  })

  it('assertSupported：取值相等通过，不等时抛错并点名两侧取值', () => {
    const spec = loadSceneSpec()
    expect(() => spec.assertSupported('layout', 'layout-door', 'wall', 'street-facing')).not.toThrow()
    expect(() => spec.assertSupported('layout', 'layout-door', 'wall', 'bottom')).toThrow('street-facing')
    expect(() => spec.assertSupported('layout', 'layout-door', 'wall', 'bottom')).toThrow('bottom')
  })
})

describe('实现只支持的规格取值有相等断言（scene-supported-values-asserted）', () => {
  const mutated = (partition: string, id: string, param: string, value: unknown): SceneSpec => {
    const copy = JSON.parse(raw) as SpecCopy
    ruleOf(copy, partition, id).params[param] = value
    return parseSceneSpec(JSON.stringify(copy))
  }

  it('家的判定三步、平局打破、当前房间回退与 Agent 的去重排序改了取值时建模抛错', () => {
    const cases: [string, string, string, unknown, string][] = [
      ['model', 'model-home-resolution', 'step2', 'min-room-name', 'model-home-resolution 的参数 step2'],
      ['model', 'model-home-resolution', 'tieBreak', 'room-name-asc', 'model-home-resolution 的参数 tieBreak'],
      ['model', 'model-current-room', 'fallback', 'first-room', 'model-current-room 的参数 fallback'],
      ['model', 'model-agent-sprite', 'dedupe', 'last-occurrence', 'model-agent-sprite 的参数 dedupe'],
      ['model', 'model-agent-sprite', 'order', 'agent-name-asc', 'model-agent-sprite 的参数 order']
    ]
    for (const [partition, id, param, value, fragment] of cases) {
      expect(() => buildSceneModel(mutated(partition, id, param, value), {}), `${id}.${param}`).toThrow(SceneSpecError)
      expect(() => buildSceneModel(mutated(partition, id, param, value), {}), `${id}.${param}`).toThrow(fragment)
    }
    expect(buildSceneModel(mutated('model', 'model-home-resolution', 'step1', 'floor-of-bot-has-room'), {}).floors.length).toBe(1)
  })

  it('家具不再是装饰、优先级清单混进不支持的状态时布局与状态判定抛错', () => {
    expect(() => readLayoutRules(mutated('layout', 'layout-walkable', 'furniture', 'blocking'))).toThrow('layout-walkable')
    expect(() => readLayoutRules(loadSceneSpec())).not.toThrow()
    expect(() => new StatusContext(mutated('states', 'states-priority', 'priority', 'error,sleeping,idle'), {}, null, [])).toThrow('sleeping')
    // 调整七个受支持状态的先后是允许的：实现按清单顺序取第一个成立的判定。
    const reordered = new StatusContext(mutated('states', 'states-priority', 'priority', 'idle,working,error'), { bots: [{ id: 'b', blocked: { x: 1 } }] }, null, [])
    expect(reordered.evaluate('b', [], null, null, 0).status).toBe('error')
  })
})

describe('码点字典序（serialization-codepoint-order）', () => {
  it('逐字符比较，前缀更小，相等为 0', () => {
    expect(codepointCompare('a', 'b')).toBeLessThan(0)
    expect(codepointCompare('b', 'a')).toBeGreaterThan(0)
    expect(codepointCompare('ab', 'abc')).toBeLessThan(0)
    expect(codepointCompare('abc', 'ab')).toBeGreaterThan(0)
    expect(codepointCompare('same', 'same')).toBe(0)
    expect(codepointCompare('session-room-2', 'session-room-10')).toBeGreaterThan(0)
  })

  it('按码点而不是 UTF-16 码元：U+E000 小于 U+10000，码元序恰好相反', () => {
    expect('\uE000' < '\u{10000}').toBe(false)
    expect(codepointCompare('\uE000', '\u{10000}')).toBeLessThan(0)
    expect(codepointCompare('\u{10000}', '\uE000')).toBeGreaterThan(0)
    expect(codepointCompare('\u{10000}a', '\u{10000}b')).toBeLessThan(0)
  })

  it('sortedDistinct 去空、去重并升序；byCodepoint 返回升序副本', () => {
    expect(sortedDistinct(['b', 'a', '', 'a', 'B'])).toEqual(['B', 'a', 'b'])
    expect(sortedDistinct([])).toEqual([])
    const source = ['room-10', 'room-2', 'room-1']
    expect(byCodepoint(source)).toEqual(['room-1', 'room-10', 'room-2'])
    expect(source).toEqual(['room-10', 'room-2', 'room-1'])
  })
})
