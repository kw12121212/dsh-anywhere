// 像素办公室 IPC 白名单生成与校验（electron-layout-security/dsbot-ipc-generated-whitelist）。
//
// 输入：src/main/dsbot/consumed-endpoints.json（像素连接层消费的端点、登记它的规则 id、调用形态与允许的参数键）
//       .strict-spec-driven/tech/dsbot-api.yaml（DS-Bot 端点登记清单）
// 输出：src/main/dsbot/ipc-whitelist.generated.ts（入库）
//
// 每个端点必须在 tech/dsbot-api 中按名称检索到登记规则（endpoint-rules-standalone 的判定标准）：
// 声明的规则 id 存在，且该规则正文以完整词形包含端点名；任一不满足即失败——新端点只能先登记再生成。
//
// 用法：node scripts/pixel-ipc-whitelist.mts            校验生成结果与登记一致（不一致非零退出）
//       node scripts/pixel-ipc-whitelist.mts --write    重新生成并写入
//       node scripts/pixel-ipc-whitelist.mts -h|--help  打印用法（无副作用）

import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const CONSUMED_FILE = join('src', 'main', 'dsbot', 'consumed-endpoints.json')
export const REGISTRY_FILE = join('.strict-spec-driven', 'tech', 'dsbot-api.yaml')
export const GENERATED_FILE = join('src', 'main', 'dsbot', 'ipc-whitelist.generated.ts')

const USAGE = `用法：node scripts/pixel-ipc-whitelist.mts [--write]

  （无参数）  校验 ${GENERATED_FILE} 与登记清单一致，不一致时非零退出
  --write     按 ${CONSUMED_FILE} 与 ${REGISTRY_FILE} 重新生成并写入
  -h, --help  打印本用法
`

export interface ConsumedEndpoint {
  endpoint: string
  rule: string
  kind: 'post' | 'sse'
  payloadKeys: string[]
}

const NAME = /^[a-z][a-z0-9-]*$/

export function parseConsumed(text: string): ConsumedEndpoint[] {
  const raw: unknown = JSON.parse(text)
  if (!Array.isArray(raw)) {
    throw new Error('消费端点清单必须是数组')
  }
  const seen = new Set<string>()
  return raw.map((item, index) => {
    const entry = item as Partial<ConsumedEndpoint>
    const { endpoint, rule, kind, payloadKeys } = entry
    if (typeof endpoint !== 'string' || !NAME.test(endpoint) || typeof rule !== 'string' || !NAME.test(rule)) {
      throw new Error(`第 ${index + 1} 项的 endpoint 或 rule 不是 kebab-case 名称`)
    }
    if (kind !== 'post' && kind !== 'sse') {
      throw new Error(`端点 ${endpoint} 的 kind 只能是 post 或 sse`)
    }
    if (!Array.isArray(payloadKeys) || !payloadKeys.every((k) => typeof k === 'string' && /^[A-Za-z][A-Za-z0-9]*$/.test(k))) {
      throw new Error(`端点 ${endpoint} 的 payloadKeys 必须是字段名数组`)
    }
    if (seen.has(endpoint)) {
      throw new Error(`端点 ${endpoint} 重复`)
    }
    seen.add(endpoint)
    return { endpoint, rule, kind, payloadKeys: [...payloadKeys] }
  })
}

// parseRules 把登记标准的 rules 段按两格缩进的规则 id 切成 规则 id → 规则正文。
export function parseRules(yaml: string): Map<string, string> {
  const rules = new Map<string, string>()
  let inRules = false
  let current: string | null = null
  let body: string[] = []
  const flush = (): void => {
    if (current !== null) {
      rules.set(current, body.join('\n'))
    }
  }
  for (const line of yaml.split('\n')) {
    if (/^\S/.test(line)) {
      flush()
      current = null
      body = []
      inRules = line.trimEnd() === 'rules:'
      continue
    }
    const id = inRules ? /^ {2}([a-z0-9-]+):\s*$/.exec(line) : null
    if (id) {
      flush()
      current = id[1] ?? null
      body = []
    } else if (current !== null) {
      body.push(line)
    }
  }
  flush()
  return rules
}

export function mentions(text: string, name: string): boolean {
  const escaped = name.replace(/[-]/g, '\\-')
  return new RegExp(`(?<![A-Za-z0-9-])${escaped}(?![A-Za-z0-9-])`).test(text)
}

// verifyRegistered 返回未登记的问题列表（空即全部可检索到）。
export function verifyRegistered(consumed: readonly ConsumedEndpoint[], rules: ReadonlyMap<string, string>): string[] {
  const problems: string[] = []
  for (const entry of consumed) {
    const body = rules.get(entry.rule)
    if (body === undefined) {
      problems.push(`端点 ${entry.endpoint} 声明的登记规则 ${entry.rule} 不存在于 tech/dsbot-api`)
    } else if (!mentions(body, entry.endpoint)) {
      problems.push(`登记规则 ${entry.rule} 中检索不到端点名 ${entry.endpoint}`)
    }
  }
  return problems
}

export function render(consumed: readonly ConsumedEndpoint[]): string {
  const lines = consumed.map(
    (e) => `  { endpoint: '${e.endpoint}', rule: '${e.rule}', kind: '${e.kind}', payloadKeys: [${e.payloadKeys.map((k) => `'${k}'`).join(', ')}] }`
  )
  return `// 由 scripts/pixel-ipc-whitelist.mts 生成，勿手工编辑；新增端点须先在 tech/dsbot-api 登记，
// 再改 consumed-endpoints.json 并运行 node scripts/pixel-ipc-whitelist.mts --write。

export interface WhitelistEntry {
  endpoint: string
  rule: string
  kind: 'post' | 'sse'
  payloadKeys: readonly string[]
}

export const IPC_WHITELIST: readonly WhitelistEntry[] = [
${lines.join(',\n')}
]
`
}

export function generate(repoRoot: string): string {
  const consumed = parseConsumed(readFileSync(join(repoRoot, CONSUMED_FILE), 'utf8'))
  const problems = verifyRegistered(consumed, parseRules(readFileSync(join(repoRoot, REGISTRY_FILE), 'utf8')))
  if (problems.length > 0) {
    throw new Error(problems.join('；'))
  }
  return render(consumed)
}

export function main(argv: readonly string[], repoRoot: string): number {
  if (argv.includes('-h') || argv.includes('--help')) {
    process.stdout.write(USAGE)
    return 0
  }
  const unknown = argv.filter((a) => a !== '--write')
  if (unknown.length > 0) {
    process.stderr.write(`未知参数：${unknown.join(' ')}\n${USAGE}`)
    return 2
  }
  const expected = generate(repoRoot)
  const target = join(repoRoot, GENERATED_FILE)
  if (argv.includes('--write')) {
    writeFileSync(target, expected)
    process.stdout.write(`已写入 ${GENERATED_FILE}\n`)
    return 0
  }
  let actual = ''
  try {
    actual = readFileSync(target, 'utf8')
  } catch {
    // 缺失按不一致处理。
  }
  if (actual !== expected) {
    process.stderr.write(`${GENERATED_FILE} 与登记清单不一致，请运行 node scripts/pixel-ipc-whitelist.mts --write\n`)
    return 1
  }
  process.stdout.write('IPC 白名单与登记清单一致\n')
  return 0
}

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const selfPath = fileURLToPath(import.meta.url)
const entryPath = process.argv[1]
const isEntry =
  entryPath !== undefined &&
  (process.platform === 'win32' ? resolve(entryPath).toLowerCase() === selfPath.toLowerCase() : resolve(entryPath) === selfPath)
if (isEntry) {
  try {
    process.exit(main(process.argv.slice(2), repoRoot))
  } catch (error) {
    process.stderr.write(`IPC 白名单生成失败：${(error as Error).message}\n`)
    process.exit(1)
  }
}
