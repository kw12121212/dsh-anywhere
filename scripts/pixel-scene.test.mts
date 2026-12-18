import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import {
  BITMAP_FILE,
  EXPECTED_DIR,
  FARM_CASES_FILE,
  FARM_EXPECTED_FILE,
  FARM_REQUIRED_CASE_IDS,
  FIXTURES_DIR,
  FRAMES_FILE,
  MANIFEST_FILE,
  PARTITIONS,
  PIXEL_OFFICE_DIR,
  REQUIRED_RULE_IDS,
  SPEC_FILE,
  STATUS_STATES,
  VIOLATION_DISPLAY_LIMIT,
  codepointCompare,
  findKeyOrderIssues,
  isPlaceholder,
  isSensitiveKey,
  main,
  validate,
} from './pixel-scene.mts'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function fixtureRepo(mutate?: (root: string) => void): string {
  const root = mkdtempSync(join(tmpdir(), 'dsh-anywhere-pixel-scene-'))
  tempDirs.push(root)
  cpSync(join(repoRoot, PIXEL_OFFICE_DIR), join(root, PIXEL_OFFICE_DIR), { recursive: true })
  mkdirSync(join(root, 'assets', 'pixel', 'generated'), { recursive: true })
  cpSync(join(repoRoot, FRAMES_FILE), join(root, FRAMES_FILE))
  cpSync(join(repoRoot, BITMAP_FILE), join(root, BITMAP_FILE))
  mkdirSync(join(root, 'testdata', 'dsbot'), { recursive: true })
  for (const file of ['state-full.json', 'state-unchanged-live.json', 'live-inbox-043.json', 'live-sync-bottails-043.json', 'live-sync-room-inc-043.json']) {
    cpSync(join(repoRoot, 'testdata', 'dsbot', file), join(root, 'testdata', 'dsbot', file))
  }
  mutate?.(root)
  return root
}

function editJson(root: string, relative: string, mutate: (value: any) => void): void {
  const path = join(root, relative)
  const value = JSON.parse(readFileSync(path, 'utf8'))
  mutate(value)
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`)
}

function specOf(root: string): any {
  return JSON.parse(readFileSync(join(root, SPEC_FILE), 'utf8'))
}

function ruleOf(spec: any, id: string): any {
  for (const partition of Object.values(spec.partitions) as any[]) {
    const found = partition.rules.find((rule: any) => rule.id === id)
    if (found) return found
  }
  throw new Error(`规格里找不到规则 ${id}`)
}

describe('仓库根', () => {
  it('校验通过且无违例', () => {
    expect(validate(repoRoot)).toEqual([])
  })

  it('main 返回 0', () => {
    expect(main(repoRoot)).toBe(0)
  })

  it('main 在有违例时返回 1', () => {
    const root = fixtureRepo((dir) => {
      editJson(dir, SPEC_FILE, (spec) => {
        delete spec.partitions.scale
      })
    })
    expect(main(root)).toBe(1)
  })
})

describe('规格结构', () => {
  it('分区缺失时报违例', () => {
    const root = fixtureRepo((dir) => {
      editJson(dir, SPEC_FILE, (spec) => {
        delete spec.partitions.scale
      })
    })
    expect(validate(root).some((item) => item.includes('分区集合应为'))).toBe(true)
  })

  it('分区多出时报违例', () => {
    const root = fixtureRepo((dir) => {
      editJson(dir, SPEC_FILE, (spec) => {
        spec.partitions.extra = { rules: [{ id: 'extra-rule', params: {}, statement: '多余分区' }] }
      })
    })
    expect(validate(root).some((item) => item.includes('分区集合应为'))).toBe(true)
  })

  it('缺 interaction 分区时报违例，违例点名必需的分区集合', () => {
    const root = fixtureRepo((dir) => {
      editJson(dir, SPEC_FILE, (spec) => {
        delete spec.partitions.interaction
      })
    })
    const violations = validate(root)
    expect(violations.some((item) => item.includes('分区集合应为') && item.includes('interaction'))).toBe(true)
  })

  it('分区的 rules 为空数组时报违例', () => {
    const root = fixtureRepo((dir) => {
      editJson(dir, SPEC_FILE, (spec) => {
        spec.partitions.scale.rules = []
      })
    })
    expect(validate(root).some((item) => item.includes('分区 scale 的 rules 必须是非空数组'))).toBe(true)
  })

  it('规则 id 重复时报违例', () => {
    const root = fixtureRepo((dir) => {
      editJson(dir, SPEC_FILE, (spec) => {
        spec.partitions.scale.rules.push({ ...ruleOf(spec, 'scale-no-pagination'), id: 'scale-no-pagination' })
      })
    })
    expect(validate(root).some((item) => item.includes('规则 id 重复：scale-no-pagination'))).toBe(true)
  })

  it('规则 id 不是 kebab-case 时报违例', () => {
    const root = fixtureRepo((dir) => {
      editJson(dir, SPEC_FILE, (spec) => {
        ruleOf(spec, 'scale-no-pagination').id = 'Scale_NoPagination'
      })
    })
    expect(validate(root).some((item) => item.includes('id 必须是 kebab-case 字符串'))).toBe(true)
  })

  it('params 含浮点数时报违例', () => {
    const root = fixtureRepo((dir) => {
      editJson(dir, SPEC_FILE, (spec) => {
        ruleOf(spec, 'layout-grid-coordinates').params.tileSize = 16.5
      })
    })
    expect(validate(root).some((item) => item.includes('params.tileSize 只能是整数或字符串'))).toBe(true)
  })

  it('params 含布尔值时报违例', () => {
    const root = fixtureRepo((dir) => {
      editJson(dir, SPEC_FILE, (spec) => {
        ruleOf(spec, 'layout-walkable').params.furnitureWalkable = true
      })
    })
    expect(validate(root).some((item) => item.includes('params.furnitureWalkable 只能是整数或字符串'))).toBe(true)
  })

  it('params 不是对象时报违例', () => {
    const root = fixtureRepo((dir) => {
      editJson(dir, SPEC_FILE, (spec) => {
        ruleOf(spec, 'layout-walkable').params = []
      })
    })
    expect(validate(root).some((item) => item.includes('的 params 必须是对象'))).toBe(true)
  })

  it('statement 为空时报违例', () => {
    const root = fixtureRepo((dir) => {
      editJson(dir, SPEC_FILE, (spec) => {
        ruleOf(spec, 'scale-no-pagination').statement = '   '
      })
    })
    expect(validate(root).some((item) => item.includes('statement 必须是非空字符串'))).toBe(true)
  })

  it('statement 含留白措辞时报违例', () => {
    const root = fixtureRepo((dir) => {
      editJson(dir, SPEC_FILE, (spec) => {
        ruleOf(spec, 'pathfinding-tie-break').statement = '开放集平局由实现自定'
      })
    })
    expect(validate(root).some((item) => item.includes('含留白措辞「实现自定」'))).toBe(true)
  })

  it('缺少不得留实现自定的规则时报违例', () => {
    const root = fixtureRepo((dir) => {
      editJson(dir, SPEC_FILE, (spec) => {
        spec.partitions.pathfinding.rules = spec.partitions.pathfinding.rules.filter((rule: any) => rule.id !== 'pathfinding-tie-break')
      })
    })
    expect(validate(root).some((item) => item.includes('缺少不得留实现自定的规则 pathfinding-tie-break'))).toBe(true)
  })

  it('必需规则清单与规格实际规则对齐', () => {
    const spec = specOf(repoRoot)
    const ids = new Set<string>()
    for (const partition of Object.values(spec.partitions) as any[]) {
      for (const rule of partition.rules) ids.add(rule.id)
    }
    for (const id of REQUIRED_RULE_IDS) expect(ids.has(id)).toBe(true)
    for (const name of PARTITIONS) expect(spec.partitions[name]).toBeDefined()
  })
})

describe('状态映射', () => {
  it('优先级表缺状态时报违例', () => {
    const root = fixtureRepo((dir) => {
      editJson(dir, SPEC_FILE, (spec) => {
        ruleOf(spec, 'states-priority').params.priority = 'error,offline,paused,waiting,working,done'
      })
    })
    expect(validate(root).some((item) => item.includes('状态表必须恰好覆盖') || item.includes('缺状态'))).toBe(true)
  })

  it('优先级表有重复状态时报违例', () => {
    const root = fixtureRepo((dir) => {
      editJson(dir, SPEC_FILE, (spec) => {
        ruleOf(spec, 'states-priority').params.priority = 'error,error,offline,paused,waiting,working,done'
      })
    })
    expect(validate(root).some((item) => item.includes('不重复'))).toBe(true)
  })

  it('缺状态判定规则时报违例', () => {
    const root = fixtureRepo((dir) => {
      editJson(dir, SPEC_FILE, (spec) => {
        spec.partitions.states.rules = spec.partitions.states.rules.filter((rule: any) => rule.id !== 'states-offline')
      })
    })
    expect(validate(root).some((item) => item.includes('缺少状态判定规则 states-offline'))).toBe(true)
  })

  it('帧清单的 stateAnims 缺状态时报违例', () => {
    const root = fixtureRepo((dir) => {
      editJson(dir, FRAMES_FILE, (frames) => {
        delete frames.character.derivation.stateAnims.offline
      })
    })
    expect(validate(root).some((item) => item.includes('stateAnims 缺状态 offline'))).toBe(true)
  })

  it('帧清单的 stateAnims 指向不存在的动作时报违例', () => {
    const root = fixtureRepo((dir) => {
      editJson(dir, FRAMES_FILE, (frames) => {
        frames.character.derivation.stateAnims.waiting = 'wave'
      })
    })
    expect(validate(root).some((item) => item.includes('指向不存在的动作 wave'))).toBe(true)
  })

  it('规格与帧清单覆盖同一组状态', () => {
    const spec = specOf(repoRoot)
    const priority = ruleOf(spec, 'states-priority').params.priority as string
    expect(priority.split(',').sort()).toEqual([...STATUS_STATES].sort())
  })
})

describe('序列化约定', () => {
  it('serialization 参数不符时报违例', () => {
    const root = fixtureRepo((dir) => {
      editJson(dir, SPEC_FILE, (spec) => {
        ruleOf(spec, 'serialization-json-only').params.encoding = 'utf-16'
      })
    })
    expect(validate(root).some((item) => item.includes('serialization-json-only 的 params.encoding'))).toBe(true)
  })

  it('确定性规则参数被清空时报违例', () => {
    const root = fixtureRepo((dir) => {
      editJson(dir, SPEC_FILE, (spec) => {
        ruleOf(spec, 'pathfinding-neighbor-order').params = {}
      })
    })
    expect(validate(root).some((item) => item.includes('pathfinding-neighbor-order 的 params.neighborOrder'))).toBe(true)
  })

  it('确定性规则参数被改写时报违例', () => {
    const root = fixtureRepo((dir) => {
      editJson(dir, SPEC_FILE, (spec) => {
        ruleOf(spec, 'conflict-sidestep').params.maxWaitTicks = 3
      })
    })
    expect(validate(root).some((item) => item.includes('conflict-sidestep 的 params.maxWaitTicks'))).toBe(true)
  })

  it('互动规则（interaction 分区）的参数被改写或清空时报违例：朝向优先级、方向表、举手格排除与分配都是锁定的唯一取值', () => {
    const changed = fixtureRepo((dir) => {
      editJson(dir, SPEC_FILE, (spec) => {
        ruleOf(spec, 'interaction-facing-priority').params.priority = 'speaking,displacement,new-delegation,retain-previous'
        ruleOf(spec, 'interaction-waiting-raise').params.exclude = 'interior-only'
        ruleOf(spec, 'interaction-waiting-raise').params.assignment = 'waiting-bot-id-codepoint-desc'
      })
    })
    const violations = validate(changed)
    expect(violations.some((item) => item.includes('interaction-facing-priority 的 params.priority'))).toBe(true)
    expect(violations.some((item) => item.includes('interaction-waiting-raise 的 params.exclude'))).toBe(true)
    expect(violations.some((item) => item.includes('interaction-waiting-raise 的 params.assignment'))).toBe(true)
    const cleared = fixtureRepo((dir) => {
      editJson(dir, SPEC_FILE, (spec) => {
        ruleOf(spec, 'interaction-speaking-turn').params = {}
      })
    })
    expect(validate(cleared).some((item) => item.includes('interaction-speaking-turn 的 params.directionOrder'))).toBe(true)
  })

  it('键序不是码点升序时报违例', () => {
    const root = fixtureRepo((dir) => {
      const path = join(dir, SPEC_FILE)
      const spec = JSON.parse(readFileSync(path, 'utf8'))
      writeFileSync(path, `{"version":${spec.version},"schema":${JSON.stringify(spec.schema)},"partitions":${JSON.stringify(spec.partitions)}}`)
    })
    expect(validate(root).some((item) => item.includes('的键序不是码点升序'))).toBe(true)
  })

  it('文件带 BOM 时报违例', () => {
    const root = fixtureRepo((dir) => {
      const path = join(dir, SPEC_FILE)
      writeFileSync(path, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), readFileSync(path)]))
    })
    expect(validate(root).some((item) => item.includes('带 UTF-8 BOM'))).toBe(true)
  })

  it('JSON 非法时报违例', () => {
    const root = fixtureRepo((dir) => {
      writeFileSync(join(dir, SPEC_FILE), '{')
    })
    expect(validate(root).some((item) => item.includes('不是合法 JSON'))).toBe(true)
  })

  it('findKeyOrderIssues 对升序键无报告', () => {
    expect(findKeyOrderIssues('{"a":1,"b":{"c":2,"d":3}}')).toEqual([])
  })

  it('findKeyOrderIssues 报告降序键与嵌套路径', () => {
    // 嵌套对象先于父对象报告：对象闭合时才收集完它的键序。
    expect(findKeyOrderIssues('{"b":1,"a":{"z":1,"y":2}}')).toEqual(['a 的键序不是码点升序：z、y', '(根) 的键序不是码点升序：b、a'])
  })

  it('findKeyOrderIssues 忽略数组顺序与字符串内的引号', () => {
    expect(findKeyOrderIssues('{"a":["x,y","z"],"b":2}')).toEqual([])
  })

  it('codepointCompare 按码点比较而非区域敏感', () => {
    expect(codepointCompare('a', 'b')).toBeLessThan(0)
    expect(codepointCompare('B', 'a')).toBeLessThan(0)
    expect(codepointCompare('a', 'ab')).toBeLessThan(0)
    expect(codepointCompare('ab', 'ab')).toBe(0)
  })
})

describe('夹具来源清单', () => {
  it('fixtures 不是非空数组时报违例', () => {
    const root = fixtureRepo((dir) => {
      editJson(dir, MANIFEST_FILE, (manifest) => {
        manifest.fixtures = []
      })
    })
    expect(validate(root).some((item) => item.includes('fixtures 必须是非空数组'))).toBe(true)
  })

  it('夹具 id 重复时报违例', () => {
    const root = fixtureRepo((dir) => {
      editJson(dir, MANIFEST_FILE, (manifest) => {
        manifest.fixtures.push({ ...manifest.fixtures[0] })
      })
    })
    expect(validate(root).some((item) => item.includes('夹具 id 重复'))).toBe(true)
  })

  it('kind 非法时报违例', () => {
    const root = fixtureRepo((dir) => {
      editJson(dir, MANIFEST_FILE, (manifest) => {
        manifest.fixtures[0].kind = 'sample'
      })
    })
    expect(validate(root).some((item) => item.includes('的 kind 必须是'))).toBe(true)
  })

  it('origin 非法时报违例', () => {
    const root = fixtureRepo((dir) => {
      editJson(dir, MANIFEST_FILE, (manifest) => {
        manifest.fixtures[0].origin = 'guessed'
      })
    })
    expect(validate(root).some((item) => item.includes('的 origin 必须是'))).toBe(true)
  })

  it('形态夹具未标为实测脱敏时报违例', () => {
    const root = fixtureRepo((dir) => {
      editJson(dir, MANIFEST_FILE, (manifest) => {
        manifest.fixtures[0].origin = 'synthetic'
      })
    })
    expect(validate(root).some((item) => item.includes('形态夹具') && item.includes('必须是 measured-redacted'))).toBe(true)
  })

  it('规则夹具标为实测脱敏时报违例', () => {
    const root = fixtureRepo((dir) => {
      editJson(dir, MANIFEST_FILE, (manifest) => {
        const rule = manifest.fixtures.find((entry: any) => entry.kind === 'rule')
        rule.origin = 'measured-redacted'
      })
    })
    expect(validate(root).some((item) => item.includes('不得标为 measured-redacted'))).toBe(true)
  })

  it('缺 originRef 时报违例', () => {
    const root = fixtureRepo((dir) => {
      editJson(dir, MANIFEST_FILE, (manifest) => {
        delete manifest.fixtures[0].originRef
      })
    })
    expect(validate(root).some((item) => item.includes('缺 originRef'))).toBe(true)
  })

  it('缺 versionShape 时报违例', () => {
    const root = fixtureRepo((dir) => {
      editJson(dir, MANIFEST_FILE, (manifest) => {
        delete manifest.fixtures[0].versionShape
      })
    })
    expect(validate(root).some((item) => item.includes('缺 versionShape'))).toBe(true)
  })

  it('knownGaps 含非字符串时报违例', () => {
    const root = fixtureRepo((dir) => {
      editJson(dir, MANIFEST_FILE, (manifest) => {
        manifest.fixtures[0].knownGaps = [1]
      })
    })
    expect(validate(root).some((item) => item.includes('knownGaps 必须是字符串数组'))).toBe(true)
  })

  it('tick 为负数时报违例', () => {
    const root = fixtureRepo((dir) => {
      editJson(dir, MANIFEST_FILE, (manifest) => {
        manifest.fixtures[0].tick = -1
      })
    })
    expect(validate(root).some((item) => item.includes('tick 必须是非负整数'))).toBe(true)
  })

  it('coversRules 引用不存在的规则时报违例', () => {
    const root = fixtureRepo((dir) => {
      editJson(dir, MANIFEST_FILE, (manifest) => {
        manifest.fixtures[0].coversRules = ['no-such-rule']
      })
    })
    expect(validate(root).some((item) => item.includes('引用了规格中不存在的规则 no-such-rule'))).toBe(true)
  })

  it('files 含未知键时报违例', () => {
    const root = fixtureRepo((dir) => {
      editJson(dir, MANIFEST_FILE, (manifest) => {
        manifest.fixtures[0].files.snapshot = 'testdata/dsbot/state-full.json'
      })
    })
    expect(validate(root).some((item) => item.includes('含未知键 snapshot'))).toBe(true)
  })

  it('files 指向不存在的文件时报违例', () => {
    const root = fixtureRepo((dir) => {
      editJson(dir, MANIFEST_FILE, (manifest) => {
        manifest.fixtures[0].files.state = 'testdata/dsbot/missing.json'
      })
    })
    expect(validate(root).some((item) => item.includes('指向不存在的文件 testdata/dsbot/missing.json'))).toBe(true)
  })

  it('形态夹具引用非 testdata/dsbot 路径时报违例', () => {
    const root = fixtureRepo((dir) => {
      editJson(dir, MANIFEST_FILE, (manifest) => {
        manifest.fixtures[0].files.state = 'testdata/pixel-office/fixtures/home-resolution/state.json'
      })
    })
    expect(validate(root).some((item) => item.includes('必须引用 testdata/dsbot/ 下的真实脱敏响应'))).toBe(true)
  })

  it('规则夹具缺 live 时报违例', () => {
    const root = fixtureRepo((dir) => {
      editJson(dir, MANIFEST_FILE, (manifest) => {
        const rule = manifest.fixtures.find((entry: any) => entry.id === 'rule-home-resolution')
        delete rule.files.live
      })
    })
    expect(validate(root).some((item) => item.includes('必须同时登记 state 与 live'))).toBe(true)
  })

  it('夹具目录下有文件未登记时报违例', () => {
    const root = fixtureRepo((dir) => {
      writeFileSync(join(dir, FIXTURES_DIR, 'home-resolution', 'extra.json'), '{}\n')
    })
    expect(validate(root).some((item) => item.includes('未在 fixtures-manifest.json 中登记'))).toBe(true)
  })
})

describe('期望快照', () => {
  it('缺 derivation 时报违例', () => {
    const root = fixtureRepo((dir) => {
      editJson(dir, join(EXPECTED_DIR, 'simple-packing.json'), (snapshot) => {
        delete snapshot.derivation
      })
    })
    expect(validate(root).some((item) => item.includes('缺手算推导过程 derivation'))).toBe(true)
  })

  it('缺 schema 时报违例', () => {
    const root = fixtureRepo((dir) => {
      editJson(dir, join(EXPECTED_DIR, 'simple-packing.json'), (snapshot) => {
        delete snapshot.schema
      })
    })
    expect(validate(root).some((item) => item.includes('缺 schema'))).toBe(true)
  })

  it('coversRules 引用不存在的规则时报违例', () => {
    const root = fixtureRepo((dir) => {
      editJson(dir, join(EXPECTED_DIR, 'shortest-path.json'), (snapshot) => {
        snapshot.coversRules = ['no-such-rule']
      })
    })
    expect(validate(root).some((item) => item.includes('引用了规格中不存在的规则 no-such-rule'))).toBe(true)
  })

  it('inputs 指向不存在的文件时报违例', () => {
    const root = fixtureRepo((dir) => {
      editJson(dir, join(EXPECTED_DIR, 'shortest-path.json'), (snapshot) => {
        snapshot.inputs = ['testdata/pixel-office/fixtures/missing/state.json']
      })
    })
    expect(validate(root).some((item) => item.includes('inputs 指向不存在的文件'))).toBe(true)
  })

  it('result 含非整数坐标时报违例', () => {
    const root = fixtureRepo((dir) => {
      editJson(dir, join(EXPECTED_DIR, 'shortest-path.json'), (snapshot) => {
        snapshot.result.start.x = 11.5
      })
    })
    expect(validate(root).some((item) => item.includes('result.start.x 必须是整数坐标'))).toBe(true)
  })

  it('result 含非整数数值时报违例', () => {
    const root = fixtureRepo((dir) => {
      editJson(dir, join(EXPECTED_DIR, 'simple-packing.json'), (snapshot) => {
        snapshot.result.rooms[0].width = 7.5
      })
    })
    expect(validate(root).some((item) => item.includes('result.rooms[0].width 必须是整数'))).toBe(true)
  })

  it('快照 id 重复时报违例', () => {
    const root = fixtureRepo((dir) => {
      editJson(dir, join(EXPECTED_DIR, 'shortest-path.json'), (snapshot) => {
        snapshot.id = 'simple-packing'
      })
    })
    expect(validate(root).some((item) => item.includes('的 id 重复：simple-packing'))).toBe(true)
  })

  it('result 不是对象时报违例', () => {
    const root = fixtureRepo((dir) => {
      editJson(dir, join(EXPECTED_DIR, 'home-resolution.json'), (snapshot) => {
        snapshot.result = []
      })
    })
    expect(validate(root).some((item) => item.includes('的 result 必须是对象'))).toBe(true)
  })
})

describe('敏感字段', () => {
  it('凭据键的字符串值不是占位符时报违例', () => {
    const root = fixtureRepo((dir) => {
      editJson(dir, join(FIXTURES_DIR, 'home-resolution', 'state.json'), (state) => {
        state.value.bots[0].apiKey = 'sk-real-value'
      })
    })
    expect(validate(root).some((item) => item.includes('敏感键') && item.includes('不是占位符'))).toBe(true)
  })

  it('凭据键的字符串数组含非占位符时报违例', () => {
    const root = fixtureRepo((dir) => {
      editJson(dir, join(FIXTURES_DIR, 'home-resolution', 'state.json'), (state) => {
        state.value.bots[0].tokens = ['<redacted:content 8 chars>', 'sk-real-value']
      })
    })
    expect(validate(root).some((item) => item.includes('tokens[1]') && item.includes('不是占位符'))).toBe(true)
  })

  it('凭据键的布尔值不判违例', () => {
    const root = fixtureRepo((dir) => {
      editJson(dir, join(FIXTURES_DIR, 'home-resolution', 'state.json'), (state) => {
        state.value.bots[0].auth = { token: true }
      })
    })
    expect(validate(root).some((item) => item.includes('敏感键'))).toBe(false)
  })

  it('形态夹具的敏感键同样受检', () => {
    const root = fixtureRepo((dir) => {
      editJson(dir, 'testdata/dsbot/state-full.json', (state) => {
        state.value.connectors.connectors[0].auth.token = 'sk-real-value'
      })
    })
    expect(validate(root).some((item) => item.includes('testdata/dsbot/state-full.json') && item.includes('不是占位符'))).toBe(true)
  })

  it('isSensitiveKey 识别单数、复数与驼峰', () => {
    expect(isSensitiveKey('token')).toBe(true)
    expect(isSensitiveKey('apiKey')).toBe(true)
    expect(isSensitiveKey('api_key')).toBe(true)
    expect(isSensitiveKey('tokens')).toBe(true)
    expect(isSensitiveKey('secretRequests')).toBe(true)
    expect(isSensitiveKey('sessionId')).toBe(false)
    expect(isSensitiveKey('tokenizer')).toBe(false)
  })

  it('isPlaceholder 接受脱敏占位符', () => {
    expect(isPlaceholder('')).toBe(true)
    expect(isPlaceholder('<redacted:content 5 chars>')).toBe(true)
    expect(isPlaceholder('[secret]')).toBe(true)
    expect(isPlaceholder('[hidden until vault unlocks]')).toBe(true)
    expect(isPlaceholder('***')).toBe(true)
    expect(isPlaceholder('sk-real-value')).toBe(false)
  })
})

describe('上一场景', () => {
  const previousScene = join(FIXTURES_DIR, 'same-cell-conflict', 'previous-scene.json')

  it('缺场景小人字段时报违例', () => {
    const root = fixtureRepo((dir) => {
      editJson(dir, previousScene, (scene) => {
        delete scene.bots[0].memberRoomIds
      })
    })
    expect(validate(root).some((item) => item.includes('缺场景小人字段 memberRoomIds'))).toBe(true)
  })

  it('缺 delegationStartedAt 字段时报违例（states-scene-bot-shape 的十四个字段逐一核对）', () => {
    const root = fixtureRepo((dir) => {
      editJson(dir, previousScene, (scene) => {
        delete scene.bots[0].delegationStartedAt
      })
    })
    expect(validate(root).some((item) => item.includes('缺场景小人字段 delegationStartedAt'))).toBe(true)
  })

  it('坐标非整数时报违例', () => {
    const root = fixtureRepo((dir) => {
      editJson(dir, previousScene, (scene) => {
        scene.bots[0].cell.x = 3.5
      })
    })
    expect(validate(root).some((item) => item.includes('bots[0].cell.x 必须是整数坐标'))).toBe(true)
  })

  it('waitTicks 非整数时报违例', () => {
    const root = fixtureRepo((dir) => {
      editJson(dir, previousScene, (scene) => {
        scene.bots[1].waitTicks = 1.5
      })
    })
    expect(validate(root).some((item) => item.includes('bots[1].waitTicks 必须是整数'))).toBe(true)
  })

  it('tick 非负整数不成立时报违例', () => {
    const root = fixtureRepo((dir) => {
      editJson(dir, previousScene, (scene) => {
        scene.tick = -1
      })
    })
    expect(validate(root).some((item) => item.includes('的 tick 必须是非负整数'))).toBe(true)
  })

  it('bots 不是数组时报违例', () => {
    const root = fixtureRepo((dir) => {
      editJson(dir, previousScene, (scene) => {
        scene.bots = {}
      })
    })
    expect(validate(root).some((item) => item.includes('的 bots 必须是数组'))).toBe(true)
  })
})

describe('违规列表', () => {
  it('超出展示上限时补一条汇总而不静默截断', () => {
    const root = fixtureRepo((dir) => {
      editJson(dir, SPEC_FILE, (spec) => {
        for (let index = 0; index < VIOLATION_DISPLAY_LIMIT + 5; index++) {
          spec.partitions.scale.rules.push({ id: `scale-extra-${index}`, params: { bad: 1.5 }, statement: '多余规则' })
        }
      })
    })
    const violations = validate(root)
    expect(violations.length).toBe(VIOLATION_DISPLAY_LIMIT + 1)
    expect(violations[violations.length - 1]).toContain('另有')
  })
})

describe('农场作物夹具（checkFarmFixtures：只做结构校验，不重算映射）', () => {
  const farmViolations = (root: string): string[] => validate(root).filter((item) => item.includes('/farm/'))
  const farmResult = (value: any, id: string): any => {
    const found = value.results.find((result: any) => result.id === id)
    if (found === undefined) throw new Error(`期望里没有用例 ${id}`)
    return found
  }

  it('必备用例 id 固定为五个', () => {
    expect([...FARM_REQUIRED_CASE_IDS]).toStrictEqual(['room-statuses-and-durations', 'species-and-ordering', 'private-garden', 'goal-trees', 'missing-and-malformed'])
  })

  it('缺 cases.json 或 expected.json 时报违例并点名文件', () => {
    const noCases = fixtureRepo((dir) => rmSync(join(dir, FARM_CASES_FILE)))
    expect(farmViolations(noCases).some((item) => item.includes('缺少文件') && item.endsWith('/farm/cases.json'))).toBe(true)
    const noExpected = fixtureRepo((dir) => rmSync(join(dir, FARM_EXPECTED_FILE)))
    expect(farmViolations(noExpected).some((item) => item.includes('缺少文件') && item.endsWith('/farm/expected.json'))).toBe(true)
  })

  it('不是合法 JSON 或 schema 不符时报违例', () => {
    const broken = fixtureRepo((dir) => writeFileSync(join(dir, FARM_CASES_FILE), '{"cases": [\n'))
    expect(farmViolations(broken).some((item) => item.includes('farm/cases.json 不是合法 JSON'))).toBe(true)
    const wrongSchema = fixtureRepo((dir) => editJson(dir, FARM_CASES_FILE, (value) => value.schema = 'pixel-office-farm-cases/v2'))
    expect(farmViolations(wrongSchema).some((item) => item.includes('farm/cases.json 的 schema 必须是 pixel-office-farm-cases/v1，实际为 "pixel-office-farm-cases/v2"'))).toBe(true)
    const wrongExpectedSchema = fixtureRepo((dir) => editJson(dir, FARM_EXPECTED_FILE, (value) => value.schema = 'pixel-office-farm-cases/v1'))
    expect(farmViolations(wrongExpectedSchema).some((item) => item.includes('farm/expected.json 的 schema 必须是 pixel-office-farm-expected/v1'))).toBe(true)
  })

  it('用例 id 重复时报违例', () => {
    const root = fixtureRepo((dir) => editJson(dir, FARM_CASES_FILE, (value) => value.cases[1].id = value.cases[0].id))
    expect(farmViolations(root).some((item) => item.includes('用例 id 重复：room-statuses-and-durations'))).toBe(true)
  })

  it('期望缺少对应用例、或多出没有用例的期望时都报违例（双向一一对应）', () => {
    const missing = fixtureRepo((dir) => editJson(dir, FARM_EXPECTED_FILE, (value) => value.results.splice(3, 1)))
    expect(farmViolations(missing).some((item) => item.includes('缺少用例 goal-trees 的期望'))).toBe(true)
    const extra = fixtureRepo((dir) => editJson(dir, FARM_EXPECTED_FILE, (value) => value.results[0].id = 'no-such-case'))
    expect(farmViolations(extra).some((item) => item.includes('有用例 no-such-case 的期望，但 testdata/pixel-office/farm/cases.json 里没有这个用例'))).toBe(true)
    expect(farmViolations(extra).some((item) => item.includes('缺少用例 room-statuses-and-durations 的期望'))).toBe(true)
  })

  it('期望与用例顺序不一致时报违例', () => {
    const root = fixtureRepo((dir) => editJson(dir, FARM_EXPECTED_FILE, (value) => [value.results[0], value.results[1]] = [value.results[1], value.results[0]]))
    expect(farmViolations(root).some((item) => item.includes('第 1 项是 species-and-ordering') && item.includes('顺序必须一致'))).toBe(true)
  })

  it('缺少必备用例时报违例', () => {
    const root = fixtureRepo((dir) => {
      editJson(dir, FARM_CASES_FILE, (value) => value.cases.splice(3, 1))
      editJson(dir, FARM_EXPECTED_FILE, (value) => value.results.splice(3, 1))
    })
    expect(farmViolations(root).some((item) => item === 'testdata/pixel-office/farm/cases.json 缺少必备用例 goal-trees')).toBe(true)
  })

  it('species、form 与 marker 不在固定枚举内时报违例', () => {
    const root = fixtureRepo((dir) => editJson(dir, FARM_EXPECTED_FILE, (value) => {
      const crop = farmResult(value, 'room-statuses-and-durations').plots[0].crops[0]
      crop.species = 'rice'
      crop.form = 'huge'
      crop.marker = 'alert'
    }))
    const violations = farmViolations(root)
    expect(violations.some((item) => item.includes('species 必须是 wheat、carrot、tomato、corn、pumpkin、radish 之一，实际为 "rice"'))).toBe(true)
    expect(violations.some((item) => item.includes('form 必须是 heading、large、mature、seedling、sprout、withered、yellowing 之一，实际为 "huge"'))).toBe(true)
    expect(violations.some((item) => item.includes('marker 必须是 question、water 或 null，实际为 "alert"'))).toBe(true)
  })

  it('labelKey 与 form 不固定对应时报违例', () => {
    const root = fixtureRepo((dir) => editJson(dir, FARM_EXPECTED_FILE, (value) => {
      const crop = farmResult(value, 'room-statuses-and-durations').plots[0].crops[0]
      crop.labelKey = 'farmCropMature'
      farmResult(value, 'goal-trees').plots[0].tree.labelKey = 'farmCropMature'
    }))
    const violations = farmViolations(root)
    expect(violations.some((item) => item.includes('labelKey 必须是 farmCropWithered（与 form withered 固定对应），实际为 "farmCropMature"'))).toBe(true)
    expect(violations.some((item) => item.includes('labelKey 必须是 farmTreeLeafy（与 form leafy 固定对应），实际为 "farmCropMature"'))).toBe(true)
  })

  it('输出含白名单之外的键、updatedAt 不是整数、complete 不是布尔时报违例', () => {
    const root = fixtureRepo((dir) => editJson(dir, FARM_EXPECTED_FILE, (value) => {
      const crop = farmResult(value, 'room-statuses-and-durations').plots[0].crops[0]
      crop.title = 'task text'
      crop.updatedAt = 1.5
      farmResult(value, 'goal-trees').plots[0].tree.complete = 'yes'
      delete farmResult(value, 'private-garden').garden
    }))
    const violations = farmViolations(root)
    expect(violations.some((item) => item.includes('含白名单之外的键 title'))).toBe(true)
    expect(violations.some((item) => item.includes('updatedAt 必须是整数，实际为 1.5'))).toBe(true)
    expect(violations.some((item) => item.includes('complete 必须是布尔值，实际为 "yes"'))).toBe(true)
    expect(violations.some((item) => item.includes('缺少键 garden'))).toBe(true)
  })

  it('垄的 roomId 与作物的 id 不是非空字符串时报违例', () => {
    const root = fixtureRepo((dir) => editJson(dir, FARM_EXPECTED_FILE, (value) => {
      farmResult(value, 'private-garden').plots[0].roomId = ''
      farmResult(value, 'private-garden').garden[0].id = 7
    }))
    const violations = farmViolations(root)
    expect(violations.some((item) => item.includes('roomId 必须是非空字符串'))).toBe(true)
    expect(violations.some((item) => item.includes('id 必须是非空字符串'))).toBe(true)
  })

  it('期望不再覆盖全部作物形态、果树形态、种类、状态与标记时报违例', () => {
    const root = fixtureRepo((dir) => editJson(dir, FARM_EXPECTED_FILE, (value) => {
      // 把等你验收与受阻的两株都改成成熟：结穗、发黄、问号与水滴从此不再出现
      for (const plot of farmResult(value, 'room-statuses-and-durations').plots) {
        for (const crop of plot.crops) {
          if (crop.status === 'review' || crop.status === 'blocked') Object.assign(crop, { form: 'mature', labelKey: 'farmCropMature', marker: null, status: 'done' })
        }
      }
    }))
    const violations = farmViolations(root)
    expect(violations.some((item) => item.includes('没有覆盖作物形态 heading、yellowing'))).toBe(true)
    expect(violations.some((item) => item.includes('没有覆盖任务状态 review、blocked'))).toBe(true)
    expect(violations.some((item) => item.includes('没有覆盖作物标记 question、water'))).toBe(true)
  })

  it('期望里 complete 只有 true 或只有 false 时报违例', () => {
    const onlyTrue = fixtureRepo((dir) => editJson(dir, FARM_EXPECTED_FILE, (value) => {
      for (const result of value.results) for (const plot of result.plots) if (plot.tree !== null) plot.tree.complete = true
    }))
    expect(farmViolations(onlyTrue).some((item) => item.includes('complete 必须同时出现 true 与 false'))).toBe(true)
  })

  it('键序不是码点升序时报违例（与其他夹具同一约定）', () => {
    const root = fixtureRepo((dir) => writeFileSync(join(dir, FARM_CASES_FILE), '{"schema":"pixel-office-farm-cases/v1","cases":[]}\n'))
    expect(validate(root).some((item) => item.includes('testdata/pixel-office/farm/cases.json (根) 的键序不是码点升序：schema、cases'))).toBe(true)
  })
})
