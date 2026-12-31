import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseDiscovery } from './directory'
import { fingerprintOf, proofMessage } from './enroll'
import { sessionIn } from './gateway'
import { gatewayErrorOf } from './http'
import { systemVault } from './identity'
import { ConfigError, ServiceConfigStore, parseServiceConfig } from './service-config'
import { LINE } from './testkit'
import { decodeTotpSecret, totpCode, totpStep } from './totp'

const vectors = <T>(name: string): T => JSON.parse(readFileSync(new URL(`../../../testdata/${name}`, import.meta.url), 'utf8')) as T
const show = (a: { host: string; port: number } | null): string | null => (a === null ? null : `${a.host}:${a.port}`)

describe('一行配置（与 Android 共用向量）', () => {
  interface Case {
    name: string
    input: string
    valid: boolean
    origin?: string
    lan?: string | null
    relay?: string | null
    enroll?: string | null
    enrollhost?: string | null
    line?: string
    error?: string
    field?: string | null
  }
  const { cases } = vectors<{ cases: Case[] }>('dsh1-config-vectors.json')
  it.each(cases)('$name', (c) => {
    if (c.valid) {
      const { config, enrollToken, enrollHost } = parseServiceConfig(c.input)
      expect({ origin: config.origin, lan: show(config.lan), relay: show(config.relay), enroll: enrollToken, enrollhost: show(enrollHost), line: config.line }).toEqual({
        origin: c.origin,
        lan: c.lan,
        relay: c.relay,
        enroll: c.enroll,
        enrollhost: c.enrollhost ?? null,
        line: c.line
      })
      return
    }
    let error: unknown
    try {
      parseServiceConfig(c.input)
    } catch (e) {
      error = e
    }
    expect(error).toBeInstanceOf(ConfigError)
    expect((error as ConfigError).category).toBe(c.error)
    if (c.field !== undefined) expect((error as ConfigError).field).toBe(c.field)
  })

  it('保存后可读回，文件与目录只有当前用户能用', () => {
    const root = mkdtempSync(join(tmpdir(), 'cfg-'))
    const dir = join(root, 'home')
    try {
      const store = new ServiceConfigStore(dir)
      expect(store.load()).toBeNull()
      store.save(parseServiceConfig(LINE).config)
      expect(store.load()?.line).toBe(LINE)
      if (process.platform !== 'win32') {
        expect(statSync(dir).mode & 0o777).toBe(0o700)
        expect(statSync(join(dir, ServiceConfigStore.FILE)).mode & 0o777).toBe(0o600)
      }
      store.clear()
      expect(store.load()).toBeNull()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('动态码与登记证明（与网关、Android 共用向量）', () => {
  const v = vectors<{
    totp: { secret_base32: string; codes: { unix_seconds: number; code: string }[]; bad_secrets: string[] }
    enroll_proof: { token: string; spki_base64: string; message_sha256: string; fingerprint_shown: string }
  }>('device-auth-vectors.json')

  it('动态码', () => {
    const secret = decodeTotpSecret(v.totp.secret_base32)!
    for (const c of v.totp.codes) expect(totpCode(secret, totpStep(c.unix_seconds * 1000))).toBe(c.code)
    for (const bad of v.totp.bad_secrets) expect(decodeTotpSecret(bad)).toBeNull()
  })

  it('持有证明与指纹', () => {
    const spki = Buffer.from(v.enroll_proof.spki_base64, 'base64')
    expect(createHash('sha256').update(proofMessage(v.enroll_proof.token, spki)).digest('hex')).toBe(v.enroll_proof.message_sha256)
    expect(fingerprintOf(spki)).toBe(v.enroll_proof.fingerprint_shown)
  })
})

describe('发现内容', () => {
  const { config } = parseServiceConfig(LINE)
  const service = (url: string, dial = '192.168.77.1:1', kind = 'lan'): unknown => ({ url, routes: [{ kind, dial }] })
  const doc = (change: Record<string, unknown> = {}, schema = 'dsh-discovery/1'): string =>
    JSON.stringify({
      schema,
      services: {
        dsh: service('https://home.test:13080'),
        updates: service('https://home.test:18791/dsh-updates/'),
        diagnostics: service('https://home.test:18791/api/diagnostics/reports'),
        ...change
      }
    })

  it('接受合格内容，忽略不认识的路线种类，按优先顺序排列', () => {
    const dsh = {
      url: 'https://home.test:13080',
      routes: [
        { kind: 'relay', dial: '203.0.113.10:13080' },
        { kind: 'pigeon', dial: '?' },
        { kind: 'lan', dial: '192.168.77.1:13080' }
      ]
    }
    expect(parseDiscovery(doc({ dsh }), config)?.dsh).toMatchObject({ port: 13080, routes: [{ kind: 'lan' }, { kind: 'relay' }] })
  })

  it.each([
    ['版本不对', doc({}, 'dsh-discovery/2')],
    ['不是 JSON', '<html>'],
    ['缺一个服务', doc({ diagnostics: undefined })],
    ['指向别的主机', doc({ dsh: service('https://evil.test:13080') })],
    ['不是 https', doc({ dsh: service('http://home.test:13080') })],
    ['拨号地址不合法', doc({ dsh: service('https://home.test:13080', '127.0.0.1:1') })],
    ['没有路线', doc({ dsh: { url: 'https://home.test:13080', routes: [] } })],
    ['dsh 与更新共用端口', doc({ dsh: service('https://home.test:18791') })],
    ['同一端口两份路线', doc({ updates: service('https://home.test:18791/dsh-updates/', '192.168.0.9:1') })]
  ])('整份拒绝：%s', (_name, text) => {
    expect(parseDiscovery(text, config)).toBeNull()
  })
})

describe('网关答复', () => {
  const of = (status: number, body: string, headers: [string, string][] = []) => gatewayErrorOf({ status, headers, body })
  it('识别约定的错误码，其他按普通错误', () => {
    expect(of(401, '{"ok":false,"code":"login_required"}')?.code).toBe('login-required')
    expect(of(403, '{"ok":false,"code":"device_revoked"}')?.needsRebinding).toBe(true)
    expect(of(429, '{"ok":false,"code":"too_many_attempts"}', [['Retry-After', '61']])).toMatchObject({ code: 'throttled', retryAfterSeconds: 61 })
    expect(of(401, 'unauthorized')).toBeNull()
    expect(of(200, '{"ok":false,"code":"login_required"}')).toBeNull()
    expect(of(403, '{"ok":true,"code":"device_revoked"}')).toBeNull()
  })

  it('只接受合格的会话 cookie', () => {
    const good = '__Host-dsh_gw_session=abcdefghijklmnop1234; Path=/; Max-Age=60; Secure; HttpOnly'
    const of = (raw: string) => sessionIn({ status: 200, body: '', headers: [['Set-Cookie', raw]] })
    expect(of(good)).toEqual({ value: 'abcdefghijklmnop1234', maxAge: 60 })
    for (const bad of [good.replace('; Secure', ''), good.replace('Path=/', 'Path=/x'), `${good}; Domain=home.test`, good.replace('__Host-', ''), good.replace('abcdefghijklmnop1234', 'a b')])
      expect(of(bad), bad).toBeNull()
  })
})

describe('系统钥匙串（desktop-secrets-need-os-keyring）', () => {
  const storage = (available: boolean, backend?: string) => ({
    isEncryptionAvailable: () => available,
    ...(backend === undefined ? {} : { getSelectedStorageBackend: () => backend }),
    encryptStringAsync: async () => Buffer.alloc(0),
    decryptStringAsync: async () => ({ result: '' })
  })
  it.each([
    ['linux', true, 'gnome_libsecret', true],
    ['linux', true, 'kwallet6', true],
    ['linux', true, 'basic_text', false],
    ['linux', true, 'unknown', false],
    ['linux', true, undefined, false],
    ['linux', false, 'gnome_libsecret', false],
    ['win32', true, undefined, true],
    ['win32', false, undefined, false],
    ['darwin', true, undefined, true]
  ] as const)('%s 可用=%s 后端=%s → %s', (platform, available, backend, expected) => {
    expect(systemVault(storage(available, backend), platform).available()).toBe(expected)
  })
})
