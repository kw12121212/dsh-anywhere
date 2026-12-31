import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { backupCA, homeCA, publicCA, serverLeaf } from '../src/main/home/testkit.ts'
import { checkHomeRoots, homeRootsProblems, loadFingerprints, parseFingerprints, readHomeRoots } from './home-roots.mts'
import { pinnedFor } from './home-roots-testkit.mts'

const dir = mkdtempSync(join(tmpdir(), 'roots-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
const file = (name: string, text: string): string => {
  writeFileSync(join(dir, name), text)
  return join(dir, name)
}

describe('readHomeRoots', () => {
  it('没有缺省文件时照常构建，绑定不可用', () => {
    expect(readHomeRoots({}, dir)).toEqual([])
  })

  it('读入全部证书；指定的路径优先于缺省位置', () => {
    mkdirSync(join(dir, '.config/dsh-anywhere'), { recursive: true })
    writeFileSync(join(dir, '.config/dsh-anywhere/home-roots.pem'), `在用\n${homeCA.cert}\n备用\r\n${backupCA.cert}`)
    expect(readHomeRoots({}, dir)).toEqual([homeCA.cert, backupCA.cert])
    expect(readHomeRoots({ DSH_HOME_ROOTS: file('one.pem', homeCA.cert) }, dir)).toEqual([homeCA.cert])
  })

  it('指定的文件缺失、没有证书、证书损坏或混入私钥时失败', () => {
    const fails = (path: string, why: string): void => expect(() => readHomeRoots({ DSH_HOME_ROOTS: path }, dir)).toThrow(why)
    fails(join(dir, '没有这个文件'), '没有证书')
    fails(file('empty.pem', ''), '没有证书')
    fails(file('bad.pem', '-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----'), '损坏')
    fails(file('key.pem', `${homeCA.cert}${homeCA.key.export({ type: 'pkcs8', format: 'pem' }) as string}`), '私钥')
  })
})

const pinned = pinnedFor(homeCA.cert, backupCA.cert)

describe('checkHomeRoots', () => {
  it('恰好两张且逐张与清单一致时通过，与先后无关', () => {
    expect(checkHomeRoots([homeCA.cert, backupCA.cert], pinned)).toEqual([])
    expect(checkHomeRoots([backupCA.cert, homeCA.cert], pinned)).toEqual([])
  })

  it.each([
    ['一张都没有', [], ['实际 0 张', '缺少当前根', '缺少备用根']],
    ['少备用根', [homeCA.cert], ['实际 1 张', '缺少备用根']],
    ['多一张', [homeCA.cert, backupCA.cert, publicCA.cert], ['实际 3 张', '第 3 张根证书的指纹不在固定清单里']],
    ['重复', [homeCA.cert, homeCA.cert], ['有重复', '缺少备用根']],
    ['换成别的 CA', [homeCA.cert, publicCA.cert], ['第 2 张根证书的指纹不在固定清单里', '缺少备用根']]
  ])('%s时失败', (_name, certs, reasons) => {
    const text = checkHomeRoots(certs, pinned).join('\n')
    for (const reason of reasons) expect(text).toContain(reason)
    expect(text).not.toContain('BEGIN')
  })

  it('指纹相符但不是 CA 时失败', () => {
    const leaf = serverLeaf(homeCA).cert
    expect(checkHomeRoots([homeCA.cert, leaf], pinnedFor(homeCA.cert, leaf))).toEqual(['第 2 张根证书不是 CA 证书'])
  })

  it('指纹相符但已过期或尚未生效时失败', () => {
    for (const days of [400, -400]) {
      const now = new Date(Date.now() + days * 86_400_000)
      expect(checkHomeRoots([homeCA.cert, backupCA.cert], pinned, now)).toEqual(['第 1 张根证书不在有效期内', '第 2 张根证书不在有效期内'])
    }
  })
})

describe('固定指纹清单', () => {
  const good = pinned.current
  it.each([
    ['文件缺失', '', '缺失或不是合法 JSON'],
    ['不是 JSON', '{', '缺失或不是合法 JSON'],
    ['内容为 null', 'null', '当前根'],
    ['备用根待补', JSON.stringify({ current: good, backup: null }), '备用根'],
    ['备用根为空', JSON.stringify({ current: good, backup: '' }), '备用根'],
    ['备用根是占位', JSON.stringify({ current: good, backup: '0'.repeat(64) }), '备用根'],
    ['当前根缺项', JSON.stringify({ backup: good }), '当前根'],
    ['两项相同', JSON.stringify({ current: good, backup: good }), '相同']
  ])('%s时抛错', (_name, text, why) => {
    expect(() => parseFingerprints(text)).toThrow(why)
  })

  it('两项齐全时原样返回', () => {
    expect(parseFingerprints(JSON.stringify(pinned))).toEqual(pinned)
  })

  it('仓库里的清单要么完整可用，要么读取时失败，不会得到半份清单', () => {
    const text = readFileSync(new URL('./home-root-fingerprints.json', import.meta.url), 'utf8')
    const raw = JSON.parse(text) as Record<string, unknown>
    expect(Object.keys(raw)).toEqual(['current', 'backup'])
    expect(raw['current']).toMatch(/^[0-9a-f]{64}$/)
    if (raw['backup'] === null) expect(() => loadFingerprints()).toThrow('备用根')
    else expect(loadFingerprints()).toEqual(raw)
  })
})

describe('homeRootsProblems', () => {
  const both = file('both.pem', homeCA.cert + backupCA.cert)

  it('来源与清单都合规时没有问题', () => {
    expect(homeRootsProblems({ DSH_HOME_ROOTS: both }, { home: dir, pinned: () => pinned })).toEqual([])
  })

  it('没有来源文件时失败，不当作可以没有', () => {
    expect(homeRootsProblems({}, { home: join(dir, '空目录'), pinned: () => pinned })).toEqual([expect.stringContaining('没有家里根证书文件')])
  })

  it('清单与来源的问题一次列全', () => {
    const problems = homeRootsProblems({ DSH_HOME_ROOTS: join(dir, '没有这个文件') }, { pinned: () => parseFingerprints('') })
    expect(problems).toEqual([expect.stringContaining('指纹清单缺失'), expect.stringContaining('没有证书')])
  })
})
