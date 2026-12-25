// 一行配置（home-route-selection/one-line-config）：只含公开地址，与 Android core 的 ServiceConfig 用同一份
// testdata/dsh1-config-vectors.json 核对。登记合一码多一个一次性注册码，
// 远程合一码再多一个远程登记地址，解析后单独给出，从不保存。
import { readFileSync, rmSync } from 'node:fs'
import { isIPv4 } from 'node:net'
import { join } from 'node:path'
import { writeFileAtomic } from '../config'

export interface HostPort {
  host: string
  port: number
}

const DOMAIN = /^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]([a-z0-9-]*[a-z0-9])?$/
const NAME = /^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)*[a-z]([a-z0-9-]*[a-z0-9])?$/

function portOf(text: string): number | null {
  const port = /^\d{1,5}$/.test(text) ? Number(text) : 0
  return port >= 1 && port <= 65535 ? port : null
}

// parseHostPort 接受「主机:端口」；主机是 IPv4 或主机名，不接受本机地址。
export function parseHostPort(text: string): HostPort | null {
  const at = text.lastIndexOf(':')
  const host = text.slice(0, Math.max(at, 0)).toLowerCase()
  const port = portOf(text.slice(at + 1))
  const loopback = host === 'localhost' || host.endsWith('.localhost') || (isIPv4(host) && host.startsWith('127.'))
  return port === null || (!isIPv4(host) && !NAME.test(host)) || loopback ? null : { host, port }
}

export interface HttpsAddress extends HostPort {
  path: string
}

// parseHttps 接受 https 绝对地址：主机是域名，没有账号、查询与片段；端口缺省为 443，主机转小写。
export function parseHttps(text: string): HttpsAddress | null {
  const m = /^https:\/\/([^\s/?#@:\\]+)(?::(\d+))?(\/[^\s?#\\]*)?$/i.exec(text)
  if (m === null) return null
  const host = m[1]!.toLowerCase()
  const port = portOf(m[2] ?? '443')
  return port === null || !DOMAIN.test(host) ? null : { host, port, path: m[3] ?? '' }
}

export type ConfigErrorCategory =
  | 'NOT_DSH1'
  | 'TOO_LONG'
  | 'MALFORMED'
  | 'UNKNOWN_FIELD'
  | 'DUPLICATE_FIELD'
  | 'BAD_ORIGIN'
  | 'BAD_LAN'
  | 'BAD_RELAY'
  | 'BAD_ENROLL'
  | 'BAD_ENROLL_HOST'

// ConfigError 的信息从不含输入原文；field 只在字段名本身形态正常时给出。
export class ConfigError extends Error {
  constructor(
    readonly category: ConfigErrorCategory,
    readonly field: string | null = null
  ) {
    super(category)
  }
}

export interface ServiceConfig extends HostPort {
  lan: HostPort | null
  relay: HostPort | null
  origin: string
  // 规范写法：用于保存与再次显示。
  line: string
}

const show = (a: HostPort): string => `${a.host}:${a.port}`

// 远程登记口固定端口（tools/dsh-authgw 的 remoteEnrollPort）。
const REMOTE_ENROLL_PORT = 13083

// enrollHost 不为 null 表示远程登记码：只能指向同一个家的远程登记口。
export function parseServiceConfig(raw: string): { config: ServiceConfig; enrollToken: string | null; enrollHost: HostPort | null } {
  const text = raw.trim()
  if (!text.startsWith('dsh1;')) throw new ConfigError('NOT_DSH1')
  if (Buffer.byteLength(text) > 512) throw new ConfigError('TOO_LONG')
  // eslint-disable-next-line no-control-regex
  if (/[\s\u0000-\u001f\u007f-\u009f]/.test(text)) throw new ConfigError('MALFORMED')
  const fields = new Map<string, string>()
  const body = text.slice('dsh1;'.length)
  for (const part of body === '' ? [] : body.split(';')) {
    const eq = part.indexOf('=')
    if (eq < 0) throw new ConfigError('MALFORMED')
    const name = part.slice(0, eq)
    const shown = /^[a-zA-Z]{1,16}$/.test(name) ? name : null
    if (!['origin', 'lan', 'relay', 'enroll', 'enrollhost'].includes(name)) throw new ConfigError('UNKNOWN_FIELD', shown)
    if (fields.has(name)) throw new ConfigError('DUPLICATE_FIELD', shown)
    fields.set(name, part.slice(eq + 1))
  }
  const at = parseHttps(fields.get('origin') ?? '')
  if (at === null || (at.path !== '' && at.path !== '/')) throw new ConfigError('BAD_ORIGIN')
  const address = (name: string, category: ConfigErrorCategory): HostPort | null => {
    const value = fields.get(name) ?? ''
    if (value === '') return null
    const parsed = parseHostPort(value)
    if (parsed === null) throw new ConfigError(category)
    return parsed
  }
  const lan = address('lan', 'BAD_LAN')
  const relay = address('relay', 'BAD_RELAY')
  const enrollToken = fields.get('enroll') ?? null
  if (enrollToken !== null && !/^[0-9a-f]{32}$/.test(enrollToken)) throw new ConfigError('BAD_ENROLL')
  const remote = fields.get('enrollhost')
  const enrollHost = remote === undefined ? null : parseHostPort(remote)
  if (remote !== undefined && (enrollToken === null || enrollHost?.host !== at.host || enrollHost.port !== REMOTE_ENROLL_PORT)) {
    throw new ConfigError('BAD_ENROLL_HOST')
  }
  const origin = `https://${at.host}${at.port === 443 ? '' : `:${at.port}`}`
  const line = `dsh1;origin=${origin}${lan ? `;lan=${show(lan)}` : ''}${relay ? `;relay=${show(relay)}` : ''}`
  return { config: { host: at.host, port: at.port, lan, relay, origin, line }, enrollToken, enrollHost }
}

// ServiceConfigStore 与旧的 harness 地址分文件存放，互不影响；缺失或损坏时 load 返回 null。
export class ServiceConfigStore {
  static readonly FILE = 'service-config.json'
  private readonly path: string

  constructor(dir: string) {
    this.path = join(dir, ServiceConfigStore.FILE)
  }

  load(): ServiceConfig | null {
    try {
      return parseServiceConfig((JSON.parse(readFileSync(this.path, 'utf8')) as { serviceConfig: string }).serviceConfig).config
    } catch {
      return null
    }
  }

  save(config: ServiceConfig): void {
    writeFileAtomic(this.path, `${JSON.stringify({ serviceConfig: config.line })}\n`)
  }

  clear(): void {
    rmSync(this.path, { force: true })
  }
}
