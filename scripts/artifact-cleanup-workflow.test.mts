// artifact-cleanup workflow 的行为测试（fix-artifact-cleanup-workflow，L1）。
// 从 .github/workflows/artifact-cleanup.yml 切出真实的 run 脚本块，放进临时目录执行；PATH 前置一个
// 假 gh 桩模拟 GitHub API（不触网、不删真实制品），并把每次调用记进日志：
// - 桩对裸路径 actions/artifacts… 返回 404 / 退出 1，即 12-14 起连续 4 次 schedule run 的故障；
// - 桩对仓库路径 repos/<owner>/<repo>/actions/artifacts… 返回固定制品列表并记录 DELETE。
// 断言：修复后的脚本退出 0 且只删 72 小时前的未过期制品；把路径改回裸路径即复现 404 非零退出
// （证明本测试能失败）；删除持续失败时脚本非零退出且不死循环；并锁定 workflow 的权限、cron 与两处仓库路径。
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const workflowPath = join(repoRoot, '.github/workflows/artifact-cleanup.yml')
const REPO = 'kw12121212/dsh-anywhere'
const REPO_PATH = `repos/${REPO}/actions/artifacts`
/** 单次脚本的硬超时：改回裸路径或去掉零进展退出时会死循环，靠它把「卡住」变成可断言的失败。 */
const RUN_TIMEOUT_MS = 10_000

const workflow = readFileSync(workflowPath, 'utf8').replaceAll('\r\n', '\n')

// 假 gh：只实现本 workflow 用到的两个调用（列表与 DELETE）；裸路径一律 404；
// 制品夹具固定为「96 小时前、未过期的 101」与「1 小时前的 999」，删除 101 后列表只剩 999。
// GH_STUB_FAIL_DELETE=1 时 DELETE 一律 500 失败，用来验证不死循环。
const GH_STUB = `#!/usr/bin/env bash
set -euo pipefail
printf '%s\\n' "$*" >> "\${GH_STUB_DIR}/calls.log"
[ "\${1:-}" = "api" ] || { echo "gh stub: unsupported invocation: $*" >&2; exit 2; }
if [ "\${2:-}" = "-X" ]; then
  path="\${4:-}"
else
  path="\${2:-}"
fi
prefix="repos/\${GH_REPO}/actions/artifacts"
case "$path" in
  actions/artifacts*)
    echo "gh: Not Found (HTTP 404)" >&2
    exit 1
    ;;
  "\${prefix}"\\?*)
    deleted="$(cat "\${GH_STUB_DIR}/deleted" 2>/dev/null || true)"
    jq -n \\
      --argjson old "$(date -u -d '96 hours ago' +%s)" \\
      --argjson new "$(date -u -d '1 hour ago' +%s)" \\
      --arg deleted "$deleted" '
      [{ id: 101, created: $old }, { id: 999, created: $new }]
      | map(. as $artifact | select(((" " + $deleted + " ") | contains(" " + ($artifact.id | tostring) + " ")) | not))
      | { total_count: length, artifacts: map({ id: .id, expired: false, created_at: (.created | todate) }) }'
    ;;
  "\${prefix}/"[0-9]*)
    if [ "\${GH_STUB_FAIL_DELETE:-0}" = "1" ]; then
      echo "gh: Server Error (HTTP 500)" >&2
      exit 1
    fi
    printf '%s\\n' "\${path##*/}" >> "\${GH_STUB_DIR}/deleted"
    ;;
  *)
    echo "gh stub: unexpected path: $path" >&2
    exit 2
    ;;
esac
`

/** 切出第一个 `run: |` 块的脚本正文：按首行缩进反推，遇到更浅的非空行即结束。 */
function extractRunScript(source: string): string {
  const marker = 'run: |\n'
  const at = source.indexOf(marker)
  if (at < 0) throw new Error('workflow 缺少 run: | 块')
  const lines = source.slice(at + marker.length).split('\n')
  const first = lines[0]
  if (first === undefined || first.trim() === '') throw new Error('run 块首行为空，无法判定缩进')
  const indent = first.length - first.trimStart().length
  const out: string[] = []
  for (const line of lines) {
    if (line.trim() === '') {
      out.push('')
      continue
    }
    if (!line.startsWith(' '.repeat(indent))) break
    out.push(line.slice(indent))
  }
  return `${out.join('\n').trimEnd()}\n`
}

interface Run {
  status: number | null
  signal: string | null
  stdout: string
  stderr: string
  /** gh 桩收到的每次调用（参数原样）。 */
  calls: string[]
  /** DELETE 成功的制品 id。 */
  deleted: string[]
}

const sandboxes: string[] = []

function makeSandbox(script = extractRunScript(workflow)): string {
  const dir = mkdtempSync(join(tmpdir(), 'artifact-cleanup-'))
  sandboxes.push(dir)
  mkdirSync(join(dir, 'bin'))
  writeFileSync(join(dir, 'bin', 'gh'), GH_STUB)
  chmodSync(join(dir, 'bin', 'gh'), 0o755)
  writeFileSync(join(dir, 'script.sh'), script)
  return dir
}

function stubEnv(dir: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    ...process.env,
    PATH: `${join(dir, 'bin')}:${process.env.PATH ?? ''}`,
    GH_TOKEN: 'stub-token',
    GH_REPO: REPO,
    GH_STUB_DIR: dir,
    ...extra,
  }
}

function runGh(dir: string, args: string[]): { status: number | null; stderr: string } {
  const res = spawnSync('gh', args, { encoding: 'utf8', timeout: RUN_TIMEOUT_MS, env: stubEnv(dir) })
  return { status: res.status, stderr: res.stderr }
}

function runScript(dir: string, extra: Record<string, string> = {}): Run {
  const res = spawnSync('bash', [join(dir, 'script.sh')], {
    encoding: 'utf8',
    timeout: RUN_TIMEOUT_MS,
    env: stubEnv(dir, extra),
  })
  const read = (name: string): string[] => {
    try {
      return readFileSync(join(dir, name), 'utf8').split('\n').filter(Boolean)
    } catch {
      return []
    }
  }
  return {
    status: res.status,
    signal: res.signal,
    stdout: res.stdout,
    stderr: res.stderr,
    calls: read('calls.log'),
    deleted: read('deleted'),
  }
}

const listCalls = (calls: string[]): string[] => calls.filter((c) => c.startsWith(`api ${REPO_PATH}?`))
const deleteCalls = (calls: string[]): string[] => calls.filter((c) => c.startsWith('api -X DELETE '))

afterEach(() => {
  for (const dir of sandboxes.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('artifact-cleanup workflow', () => {
  it('workflow 锁定：两处仓库路径、无裸路径，权限 / cron / 72h 口径不变', () => {
    expect(workflow.match(/repos\/\$\{GH_REPO\}\/actions\/artifacts/g)?.length).toBe(2)
    expect(workflow.includes('"actions/artifacts')).toBe(false)
    expect(workflow).toMatch(/^permissions:\n {2}actions: write$/m)
    expect(workflow).toMatch(/cron: '17 19 \* \* \*'/)
    expect(workflow).toContain("date -u -d '72 hours ago' +%s")
    expect(workflow).toContain('select(.expired == false)')
  })

  it('gh 桩的负样本真实：裸路径的列表与 DELETE 都是 404 / 退出 1', () => {
    const dir = makeSandbox()
    const list = runGh(dir, ['api', 'actions/artifacts?per_page=100&page=1'])
    expect(list.status).toBe(1)
    expect(list.stderr).toContain('gh: Not Found (HTTP 404)')
    const del = runGh(dir, ['api', '-X', 'DELETE', 'actions/artifacts/101'])
    expect(del.status).toBe(1)
    expect(del.stderr).toContain('gh: Not Found (HTTP 404)')
  })

  it('修复后的脚本：退出 0，只删 72 小时前未过期的制品 101，新制品 999 保留', () => {
    const run = runScript(makeSandbox())
    expect(run.stderr).toBe('')
    expect(run.status).toBe(0)
    expect(run.deleted).toEqual(['101'])
    expect(deleteCalls(run.calls)).toEqual([`api -X DELETE ${REPO_PATH}/101`])
    expect(run.calls.some((c) => c.endsWith('/999'))).toBe(false)
    // 删除后回到第一页重扫：列表至少调用两次（首次命中 + 重扫收尾）。
    expect(listCalls(run.calls).length).toBeGreaterThanOrEqual(2)
    expect(run.stdout).toContain('deleted 1 artifacts older than 72h')
  })

  it('负样本：把两处路径改回裸路径即复现原故障（404、非零退出、零删除）', () => {
    const bare = extractRunScript(workflow).replaceAll(`repos/\${GH_REPO}/actions/artifacts`, 'actions/artifacts')
    expect(bare).not.toBe(extractRunScript(workflow))
    const run = runScript(makeSandbox(bare))
    expect(run.status).toBe(1)
    expect(run.stderr).toContain('gh: Not Found (HTTP 404)')
    expect(run.deleted).toEqual([])
    expect(deleteCalls(run.calls)).toEqual([])
  })

  it('删除持续失败：一轮零进展即非零退出，不死循环', () => {
    const run = runScript(makeSandbox(), { GH_STUB_FAIL_DELETE: '1' })
    expect(run.signal).toBeNull()
    expect(run.status).toBe(1)
    expect(`${run.stdout}${run.stderr}`).toContain('none were deleted')
    // 只列了一次、只尝试删一次：没有回到第一页反复重试同一批制品。
    expect(listCalls(run.calls).length).toBe(1)
    expect(deleteCalls(run.calls)).toEqual([`api -X DELETE ${REPO_PATH}/101`])
    expect(run.deleted).toEqual([])
  })
})
