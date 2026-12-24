import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { backupCA, homeCA, publicCA } from '../src/main/home/testkit.ts'
import { main } from './ci-home-roots.mts'
import { pinnedFor } from './home-roots-testkit.mts'
import { parseFingerprints, readHomeRoots } from './home-roots.mts'

const dir = mkdtempSync(join(tmpdir(), 'ci-roots-'))
const target = join(dir, 'home-roots.pem')
const b64 = (text: string): string => Buffer.from(text).toString('base64')
const both = b64(homeCA.cert + backupCA.cert)
const privateKey = homeCA.key.export({ type: 'pkcs8', format: 'pem' }) as string
const pinned = () => pinnedFor(homeCA.cert, backupCA.cert)

afterEach(() => {
  vi.restoreAllMocks()
  rmSync(target, { force: true })
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

function run(secret: string | undefined, pins = pinned, file: string | undefined = target): { code: number; text: string } {
  const lines: string[] = []
  vi.spyOn(console, 'log').mockImplementation((l: string) => void lines.push(l))
  vi.spyOn(console, 'error').mockImplementation((l: string) => void lines.push(l))
  const code = main({ DSH_HOME_ROOTS_B64: secret, DSH_HOME_ROOTS: file }, pins)
  return { code, text: lines.join('\n') }
}

describe('ci-home-roots', () => {
  it('合规时写出打包脚本能直接读的文件，权限 0600，已有文件的权限也收紧', () => {
    writeFileSync(target, '旧内容', { mode: 0o644 })
    const { code, text } = run(both)
    expect(code).toBe(0)
    expect(readHomeRoots({ DSH_HOME_ROOTS: target })).toEqual([homeCA.cert, backupCA.cert])
    if (process.platform !== 'win32') expect(statSync(target).mode & 0o777).toBe(0o600)
    expect(text).not.toContain('BEGIN')
  })

  it('接受带换行的 base64；只写证书，不写其他文字', () => {
    expect(run(`${b64(`备注\n${homeCA.cert}${backupCA.cert}`).replace(/(.{76})/g, '$1\n')}\n`).code).toBe(0)
    expect(readFileSync(target, 'utf8')).toBe(homeCA.cert + backupCA.cert)
  })

  it.each([
    ['没有配置 secret', undefined, '未设置'],
    ['secret 为空', '', '未设置'],
    ['不是 base64', '这不是编码', '不是合法的 base64'],
    ['base64 混入杂字符', `${both.slice(0, 40)}*${both.slice(40)}`, '不是合法的 base64'],
    ['base64 被截断', both.slice(0, 41), '不是合法的 base64'],
    ['直接贴了 PEM 原文', homeCA.cert + backupCA.cert, '不是合法的 base64'],
    ['内容不是证书', b64('hello'), '没有证书'],
    ['证书损坏', b64('-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----'), '损坏'],
    ['混入私钥', b64(homeCA.cert + backupCA.cert + privateKey), '私钥'],
    ['只有一张', b64(homeCA.cert), '缺少备用根'],
    ['多一张', b64(homeCA.cert + backupCA.cert + publicCA.cert), '实际 3 张'],
    ['重复', b64(homeCA.cert + homeCA.cert), '有重复'],
    ['换成别的根', b64(homeCA.cert + publicCA.cert), '指纹不在固定清单里']
  ])('%s时失败，不写文件，也不回显内容', (_name, secret, why) => {
    const { code, text } = run(secret)
    expect(code).toBe(1)
    expect(text).toContain(why)
    expect(existsSync(target)).toBe(false)
    if (secret) expect(text).not.toContain(secret.slice(0, 24))
    for (const leak of ['BEGIN', homeCA.cert.split('\n')[1]!, privateKey.split('\n')[1]!]) expect(text).not.toContain(leak)
  })

  it('指纹清单没补齐时，证书正确也失败', () => {
    const { code, text } = run(both, () => parseFingerprints(JSON.stringify({ current: pinned().current, backup: null })))
    expect(code).toBe(1)
    expect(text).toContain('备用根')
    expect(existsSync(target)).toBe(false)
  })

  it('没给写出路径时失败', () => {
    expect(run(both, pinned, '').text).toContain('DSH_HOME_ROOTS 未设置')
  })
})
