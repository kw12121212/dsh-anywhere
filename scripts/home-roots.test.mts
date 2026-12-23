import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { backupCA, homeCA } from '../src/main/home/testkit.ts'
import { readHomeRoots } from './home-roots.mts'

const dir = mkdtempSync(join(tmpdir(), 'roots-'))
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
