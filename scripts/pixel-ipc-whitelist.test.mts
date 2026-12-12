import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CONSUMED_FILE,
  GENERATED_FILE,
  REGISTRY_FILE,
  generate,
  main,
  mentions,
  parseConsumed,
  parseRules,
  verifyRegistered
} from './pixel-ipc-whitelist.mts'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))

const REGISTRY = `schema: x
rules:
  hello-capabilities:
    strength: MUST
    statement: 以 POST /api/bot hello 返回的 capabilities 为准
  feed-rotation:
    statement: GET /api/bot/feed 的轮换
  state-rule:
    statement: state.bots 与 state-full 的形态
other:
  not-a-rule:
    statement: room-chat
`

let tmp: string | null = null
afterEach(() => {
  vi.restoreAllMocks()
  if (tmp !== null) {
    rmSync(tmp, { recursive: true, force: true })
    tmp = null
  }
})

function fakeRepo(consumed: unknown, registry = REGISTRY): string {
  tmp = mkdtempSync(join(tmpdir(), 'pixel-ipc-'))
  for (const [file, content] of [
    [CONSUMED_FILE, JSON.stringify(consumed)],
    [REGISTRY_FILE, registry]
  ] as const) {
    mkdirSync(dirname(join(tmp, file)), { recursive: true })
    writeFileSync(join(tmp, file), content)
  }
  return tmp
}

describe('parseRules 与 mentions', () => {
  it('只切 rules 段下的规则 id', () => {
    const rules = parseRules(REGISTRY)
    expect([...rules.keys()]).toEqual(['hello-capabilities', 'feed-rotation', 'state-rule'])
    expect(rules.get('feed-rotation')).toContain('/api/bot/feed')
  })

  it('按完整词形检索端点名：state-full 不算 state，state.bots 算', () => {
    expect(mentions('state-full', 'state')).toBe(false)
    expect(mentions('read state.bots', 'state')).toBe(true)
    expect(mentions('/api/bot/feed 的', 'feed')).toBe(true)
    expect(mentions('update-checker', 'update-check')).toBe(false)
  })
})

describe('verifyRegistered', () => {
  const entry = (endpoint: string, rule: string) => ({ endpoint, rule, kind: 'post' as const, payloadKeys: [] })

  it('规则存在且正文含端点名即通过', () => {
    expect(verifyRegistered([entry('hello', 'hello-capabilities'), entry('feed', 'feed-rotation')], parseRules(REGISTRY))).toEqual([])
  })

  it('未登记端点被拒绝：规则不存在或规则里检索不到端点名', () => {
    const problems = verifyRegistered([entry('room-chat', 'not-a-rule'), entry('send', 'hello-capabilities')], parseRules(REGISTRY))
    expect(problems).toHaveLength(2)
    expect(problems[0]).toContain('not-a-rule')
    expect(problems[1]).toContain('send')
  })
})

describe('parseConsumed', () => {
  it('拒绝非数组、非法名称、未知 kind、非法参数键与重复端点', () => {
    expect(() => parseConsumed('{}')).toThrow()
    expect(() => parseConsumed('[{"endpoint":"Hello","rule":"r","kind":"post","payloadKeys":[]}]')).toThrow()
    expect(() => parseConsumed('[{"endpoint":"hello","rule":"r","kind":"get","payloadKeys":[]}]')).toThrow()
    expect(() => parseConsumed('[{"endpoint":"hello","rule":"r","kind":"post","payloadKeys":["a-b"]}]')).toThrow()
    expect(() => parseConsumed('[{"endpoint":"hello","rule":"r","kind":"post"}]')).toThrow()
    const dup = '{"endpoint":"hello","rule":"r","kind":"post","payloadKeys":[]}'
    expect(() => parseConsumed(`[${dup},${dup}]`)).toThrow(/重复/)
  })
})

describe('真实仓库', () => {
  it('入库的生成结果与 tech/dsbot-api 登记一致', () => {
    expect(readFileSync(join(repoRoot, GENERATED_FILE), 'utf8')).toBe(generate(repoRoot))
  })
})

describe('main', () => {
  it('-h 只打印用法、零副作用', () => {
    const out = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
    const root = fakeRepo([{ endpoint: 'hello', rule: 'hello-capabilities', kind: 'post', payloadKeys: ['api'] }])
    expect(main(['-h'], root)).toBe(0)
    expect(main(['--help', '--write'], root)).toBe(0)
    expect(out.mock.calls.join('')).toContain('用法')
    expect(() => readFileSync(join(root, GENERATED_FILE))).toThrow()
  })

  it('缺生成文件时校验失败，--write 后校验通过；未知参数返回 2', () => {
    vi.spyOn(process.stdout, 'write').mockReturnValue(true)
    const err = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
    const root = fakeRepo([{ endpoint: 'hello', rule: 'hello-capabilities', kind: 'post', payloadKeys: ['api'] }])
    expect(main([], root)).toBe(1)
    expect(main(['--write'], root)).toBe(0)
    expect(main([], root)).toBe(0)
    expect(readFileSync(join(root, GENERATED_FILE), 'utf8')).toContain("endpoint: 'hello'")
    expect(main(['--bogus'], root)).toBe(2)
    expect(err).toHaveBeenCalled()
  })

  it('消费未登记端点时生成失败', () => {
    const root = fakeRepo([{ endpoint: 'send', rule: 'hello-capabilities', kind: 'post', payloadKeys: [] }])
    expect(() => main(['--write'], root)).toThrow(/检索不到端点名 send/)
  })
})
