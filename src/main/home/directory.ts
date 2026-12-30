// 按一行配置找到家里（home-route-selection/discovery-cache）：读取并缓存发现内容，并决定每个端口能走哪些路线、认哪种证书。
import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { writeFileAtomic } from '../config'
import { gatewayErrorOf, headerOf, jsonOf, sendOver } from './http'
import { HomeConnector, byPreference, isRouteKind } from './routes'
import type { Dial, HomeTarget, HomeTrust, Route, RouteStatus, RouteTimings } from './routes'
import { parseHostPort, parseHttps } from './service-config'
import type { ServiceConfig } from './service-config'

export interface HomeService {
  url: string
  port: number
  routes: Route[]
}

export interface Discovery {
  dsh: HomeService
  updates: HomeService
  diagnostics: HomeService
}

// dsh 入口的约定端口；取得发现内容后以它为准。
export const DSH_PORT = 13080
const TTL_MS = 300_000

function serviceOf(value: unknown, config: ServiceConfig): HomeService | null {
  const m = value as { url?: unknown; routes?: unknown } | null
  if (typeof m?.url !== 'string' || !Array.isArray(m.routes)) return null
  const at = parseHttps(m.url)
  if (at === null || at.host !== config.host) return null
  const routes: Route[] = []
  for (const item of m.routes as unknown[]) {
    const r = item as { kind?: unknown; dial?: unknown } | null
    if (typeof r !== 'object' || r === null) return null
    const kind = r.kind
    if (!isRouteKind(kind)) continue // 不认识的路线种类忽略，便于以后扩展
    const address = parseHostPort(typeof r.dial === 'string' ? r.dial : '')
    if (address === null) return null
    if (!routes.some((x) => x.kind === kind)) routes.push({ kind, ...address })
  }
  return routes.length === 0 ? null : { url: m.url, port: at.port, routes: byPreference(routes) }
}

// parseDiscovery 任何一处不合要求都整份拒绝：内容决定请求与会话发往哪里，不允许它指向别的主机。
export function parseDiscovery(text: string, config: ServiceConfig): Discovery | null {
  const root = jsonOf(text)
  const services = root?.['services'] as Record<string, unknown> | null | undefined
  if (root?.['schema'] !== 'dsh-discovery/1' || typeof services !== 'object' || services === null) return null
  const dsh = serviceOf(services['dsh'], config)
  const updates = serviceOf(services['updates'], config)
  const diagnostics = serviceOf(services['diagnostics'], config)
  if (dsh === null || updates === null || diagnostics === null) return null
  // 信任方式按端口区分，dsh 不能与可用系统证书的入口共用端口
  if ([config.port, updates.port, diagnostics.port].includes(dsh.port)) return null
  // 选路按端口查路线，同一端口不能有两份不同的路线
  if (updates.port === diagnostics.port && JSON.stringify(updates.routes) !== JSON.stringify(diagnostics.routes)) return null
  return { dsh, updates, diagnostics }
}

interface Cached {
  discovery: Discovery
  body: string
  etag: string | null
  fetchedAtMs: number
}

export class HomeDirectory {
  static readonly FILE = 'discovery-cache.json'
  readonly connector: HomeConnector
  private readonly path: string
  private cache: Cached | null

  constructor(
    readonly config: ServiceConfig,
    dir: string,
    trust: HomeTrust,
    dial: Dial,
    private readonly clock: () => number,
    onStatus: (port: number, status: RouteStatus) => void,
    timings?: RouteTimings
  ) {
    this.path = join(dir, HomeDirectory.FILE)
    this.cache = this.loadCache()
    this.connector = new HomeConnector((host, port) => this.target(host, port), trust, dial, timings, onStatus)
  }

  get discovery(): Discovery | null {
    return this.cache?.discovery ?? null
  }

  get dshPort(): number {
    return this.discovery?.dsh.port ?? DSH_PORT
  }

  // dshRoutes 是 dsh 现在可走的路线，供测速使用；不刷新发现内容。
  get dshRoutes(): Route[] {
    return this.target(this.config.host, this.dshPort)?.routes ?? []
  }

  // fetched 供界面显示获取时间，以及是否在用旧地址。
  get fetched(): { atMs: number; stale: boolean } | null {
    return this.cache === null ? null : { atMs: this.cache.fetchedAtMs, stale: !this.fresh(this.cache) }
  }

  // discover 缓存新鲜就直接用，否则请求；请求不成时继续用旧内容，没有旧内容才抛错。
  async discover(force = false): Promise<void> {
    const old = this.cache
    if (!force && old !== null && this.fresh(old)) return
    try {
      const fresh = await this.fetch(old)
      this.cache = fresh
      try {
        writeFileAtomic(this.path, `${JSON.stringify({ config: this.config.line, etag: fresh.etag, fetchedAtMs: fresh.fetchedAtMs, body: fresh.body })}\n`)
      } catch {
        // 存不下只影响下次启动，不影响这次使用
      }
    } catch (error) {
      if (old === null) throw error
    }
  }

  static clear(dir: string): void {
    rmSync(join(dir, HomeDirectory.FILE), { force: true })
  }

  private fresh(c: Cached): boolean {
    const age = this.clock() - c.fetchedAtMs
    return age >= 0 && age < TTL_MS
  }

  private async fetch(old: Cached | null): Promise<Cached> {
    const { host, port } = this.config
    const socket = await this.connector.open(host, port)
    const r = await sendOver(socket, { method: 'GET', host, port, path: '/api/discovery/v1', headers: old?.etag == null ? {} : { 'If-None-Match': old.etag } })
    if (r.status === 304 && old !== null) return { ...old, fetchedAtMs: this.clock() }
    if (r.status !== 200) throw gatewayErrorOf(r) ?? new Error(`发现内容 HTTP ${r.status}`)
    const discovery = parseDiscovery(r.body, this.config)
    if (discovery === null) throw new Error('发现内容不合要求')
    return { discovery, body: r.body, etag: headerOf(r, 'etag'), fetchedAtMs: this.clock() }
  }

  // target 决定哪个端口能走哪些路线、经 Tailscale 时认哪种证书（verified-routes 的信任表），以及局域网路线能否改走同机入口（只有 dsh 能）。
  private target(host: string, port: number): HomeTarget | null {
    if (host !== this.config.host) return null
    const d = this.discovery
    if (d !== null && port === d.dsh.port) return { routes: d.dsh.routes, systemTrustOnTailscale: false, lanLoopback: true }
    // 还没取得过发现内容：按约定端口访问 dsh，主机取自配置
    if (d === null && port === DSH_PORT) return { routes: this.configured(DSH_PORT), systemTrustOnTailscale: false, lanLoopback: true }
    const found = d === null ? [] : ([d.updates, d.diagnostics].find((s) => s.port === port)?.routes ?? [])
    if (port !== this.config.port) return found.length === 0 ? null : { routes: found, systemTrustOnTailscale: true, lanLoopback: false }
    // 发现入口：以用户填的配置为准，配置没写的路线用发现内容补上
    const own = this.configured()
    return { routes: byPreference([...own, ...found.filter((f) => !own.some((o) => o.kind === f.kind))]), systemTrustOnTailscale: true, lanLoopback: false }
  }

  private configured(port?: number): Route[] {
    const { host, lan, relay } = this.config
    return [
      ...(lan === null ? [] : [{ kind: 'lan' as const, host: lan.host, port: port ?? lan.port }]),
      ...(relay === null ? [] : [{ kind: 'relay' as const, host: relay.host, port: port ?? relay.port }]),
      { kind: 'tailscale' as const, host, port: port ?? this.config.port }
    ]
  }

  private loadCache(): Cached | null {
    try {
      const m = JSON.parse(readFileSync(this.path, 'utf8')) as { config: unknown; body: string; etag: unknown; fetchedAtMs: unknown }
      const discovery = parseDiscovery(m.body, this.config)
      if (m.config !== this.config.line || discovery === null || typeof m.fetchedAtMs !== 'number') return null
      return { discovery, body: m.body, etag: typeof m.etag === 'string' ? m.etag : null, fetchedAtMs: m.fetchedAtMs }
    } catch {
      return null // 缺失、损坏、属于别的配置，都当作没有缓存
    }
  }
}
