// mock-dsh-server --manage --v043 的外部 API（dsbot043-api-access 模拟器验收）：
// 按 ds-bot 0.4.3 src/host/api/index.js（apiView/apiEndpoint/reconcile）与 api/auth.js
// （normalizeConfig/publicTokenMeta/createToken/updateToken/revokeToken/readAudit/clearAudit、
// HIGH_RISK_SCOPES、TOKEN_PREFIX=dsb_live_）源码核对的形态模拟。上游写 api-config.json/api-tokens.json、
// 不调用 rt.save()，视图走 live()（channel.js live() 始终下发 api），这里同样不推进 revision，
// 而是变更 liveKey 并 pushLive()。令牌明文只出现在 api-token-create 的应答中；模块只存摘要，
// 审计条目只记元数据（time/tokenName/method/path/status/durationMs）。
// 0.4.3 形态：v043=false 时本模块不启用（0.3.10 无 api 字段，维持 mock-dsh-mcp 的 mcp 视图）。
import { createHash, randomBytes } from 'node:crypto'

export const DEFAULT_PORT = 17830
export const TOKEN_PREFIX = 'dsb_live_'
export const ALL_SCOPES = ['read', 'message', 'event:ingest', 'memory:write', 'approval', 'team:manage']
export const HIGH_RISK_SCOPES = new Set(['approval', 'team:manage'])
const invalid = (message) => Object.assign(new Error(message), { code: 'bot/invalid' })
const ids = (list) => (Array.isArray(list) ? [...new Set(list.map(String).filter(Boolean))] : [])
const isLoopback = (host) => {
  const clean = String(host ?? '').trim().toLowerCase()
  if (clean === '::1' || clean === 'localhost') return true
  return /^127\./.test(clean)
}

export function createApi({ pushLive, v043 = false, bots, roomExists }) {
  let enabled = false
  let host = '127.0.0.1'
  let port = DEFAULT_PORT
  let boundPort = null
  let openaiCompat = false
  let confirmLan = false
  let busyPort = null
  let readOnly = null
  let tokens = []
  const calls = []
  let audit = []

  function reset() {
    enabled = false
    host = '127.0.0.1'
    port = DEFAULT_PORT
    boundPort = null
    openaiCompat = false
    confirmLan = false
    busyPort = null
    readOnly = null
    tokens = []
    audit = []
  }

  function seedAudit(n) {
    // 与上游 api-audit.jsonl 一致按时间正序存储（最旧在前），readAudit 从末尾向前取 → 返回新到旧
    const now = Date.now()
    audit = Array.from({ length: n }, (_, i) => ({
      time: now - (n - 1 - i) * 61_000,
      tokenId: 'seed01',
      tokenName: 'Claude Code',
      method: i % 3 === 0 ? 'POST' : 'GET',
      path: i % 3 === 0 ? '/v1/bots/bot-1/messages' : '/v1/bots',
      action: i % 3 === 0 ? 'message' : 'list',
      targetKind: 'bot',
      targetId: 'bot-1',
      targetName: '研究主管',
      status: i % 4 === 0 ? 404 : 200,
      durationMs: 40 + i * 7,
    }))
  }

  const publicMeta = (entry) => ({
    keyId: entry.keyId,
    name: entry.name,
    prefix: entry.prefix,
    scopes: [...entry.scopes],
    targetScope: entry.targetScope,
    botIds: [...entry.botIds],
    roomIds: [...entry.roomIds],
    privateBotIds: [...entry.privateBotIds],
    createdAt: entry.createdAt,
    expiresAt: entry.expiresAt,
    lastUsedAt: entry.lastUsedAt,
    paused: entry.paused,
    revoked: entry.revoked,
    maxConcurrentRuns: entry.maxConcurrentRuns ?? 4,
    rateLimitPerMin: entry.rateLimitPerMin ?? 120,
  })

  // api/index.js apiView()：status readonly > running > (enabled && lastError) error > off；
  // running 时 baseUrl/mcpUrl/openaiUrl 非空；lanExposed = !isLoopback(host)
  function view() {
    const running = enabled && readOnly === null && busyPort !== port
    let status = 'off'
    let error = null
    if (readOnly !== null) status = 'readonly'
    else if (running) status = 'running'
    else if (enabled && busyPort === port) {
      status = 'error'
      error = `Port ${port} on ${host} is already in use`
    }
    const activePort = running ? (boundPort ?? port) : null
    const displayHost = host.includes(':') ? `[${host}]` : host
    const baseUrl = running ? `http://${displayHost}:${activePort}` : null
    return {
      enabled,
      host,
      port,
      boundPort: running ? activePort : null,
      openaiCompat,
      lanExposed: !isLoopback(host),
      status,
      ...(readOnly !== null ? { readOnly } : {}),
      ...(error !== null ? { error } : {}),
      baseUrl,
      mcpUrl: baseUrl ? `${baseUrl}/mcp` : null,
      openaiUrl: baseUrl && openaiCompat ? `${baseUrl}/compat/openai/v1` : null,
      endpointPath: '/home/user/.dsh/bot/api-endpoint.json',
      scopes: [...ALL_SCOPES],
      tokens: tokens.filter((t) => t.revoked !== true).map(publicMeta),
    }
  }

  const liveKey = () => createHash('sha256').update(JSON.stringify(view())).digest('hex').slice(0, 12)
  const liveFields = () => (v043 ? { api: view(), apiVia: {} } : {})

  function normalizeScopes(raw) {
    if (!Array.isArray(raw)) return []
    const list = []
    for (const item of raw) {
      const scope = String(item ?? '').trim() === 'events:write' ? 'event:ingest' : String(item ?? '').trim()
      if (scope === '*') {
        for (const known of ALL_SCOPES) if (!list.includes(known)) list.push(known)
        continue
      }
      if (ALL_SCOPES.includes(scope) && !list.includes(scope)) list.push(scope)
    }
    return list
  }

  function validateTargets(p) {
    const all = bots()
    const scope = p.targetScope === 'all_public' ? 'all_public' : 'selected'
    const cleanBots = ids(p.botIds)
    const cleanRooms = ids(p.roomIds).filter((id) => roomExists(id))
    const cleanPrivate = ids(p.privateBotIds)
    const hidden = cleanBots.filter((id) => all[id]?.private === true)
    if ((hidden.length > 0 || cleanPrivate.length > 0) && p.confirmPrivate !== true) {
      throw invalid('Authorizing a private Bot requires explicit confirmation')
    }
    return {
      targetScope: scope,
      botIds: cleanBots.filter((id) => all[id]?.private !== true),
      roomIds: cleanRooms,
      privateBotIds: [...new Set([...cleanPrivate, ...hidden])].filter((id) => all[id]?.private === true),
    }
  }

  function tokenOf(keyId) {
    const entry = tokens.find((t) => t.keyId === String(keyId ?? '') && t.revoked !== true)
    if (entry === undefined) throw Object.assign(new Error('Unknown token'), { code: 'bot/not-found' })
    return entry
  }

  const endpoints = {
    set(p) {
      if (p.port !== undefined) {
        const next = Number(p.port)
        if (!Number.isInteger(next) || next < 0 || next > 65535) throw invalid('Port must be a whole number from 0 to 65535')
        port = next
        if (port === 0) boundPort = 18311 + Math.floor(Math.random() * 100)
      }
      if (p.host !== undefined) {
        const h = String(p.host ?? '').trim()
        if (h === '') {
          host = '127.0.0.1'
          confirmLan = false
        } else {
          if (!isLoopback(h) && p.confirmLan !== true) {
            throw invalid('Binding outside 127.0.0.1 exposes the API to other devices on the network and requires explicit confirmation')
          }
          host = h
          confirmLan = !isLoopback(h)
        }
      }
      if (p.enabled !== undefined) enabled = p.enabled === true
      if (p.openaiCompat !== undefined) openaiCompat = p.openaiCompat === true
      return view()
    },
    'token-create'(p) {
      const name = String(p.name ?? '').trim().slice(0, 80)
      if (name === '') throw invalid('Give the token a name')
      const scopes = normalizeScopes(p.scopes ?? ['read', 'message'])
      if (scopes.length === 0) throw invalid('Select at least one scope')
      if (scopes.some((s) => HIGH_RISK_SCOPES.has(s)) && p.confirmHighRisk !== true) {
        throw invalid('High-risk scopes (approval, team:manage) require explicit confirmation')
      }
      const targets = validateTargets(p)
      let expiresAt = null
      if (p.expiresAt !== undefined && p.expiresAt !== null && p.expiresAt !== '') {
        const ts = typeof p.expiresAt === 'number' ? p.expiresAt : Date.parse(String(p.expiresAt))
        if (!Number.isFinite(ts) || ts <= Date.now()) throw invalid('Expiration time must be in the future')
        expiresAt = Math.floor(ts)
      }
      const keyId = randomBytes(4).toString('hex')
      const secret = randomBytes(32).toString('base64url')
      const entry = {
        keyId,
        name,
        prefix: `${TOKEN_PREFIX}${keyId}`,
        hash: createHash('sha256').update(secret).digest('hex'),
        scopes,
        ...targets,
        createdAt: Date.now(),
        expiresAt,
        lastUsedAt: null,
        paused: false,
        revoked: false,
        maxConcurrentRuns: Number.isInteger(p.maxConcurrentRuns) ? p.maxConcurrentRuns : null,
        rateLimitPerMin: Number.isInteger(p.rateLimitPerMin) ? p.rateLimitPerMin : null,
      }
      tokens.push(entry)
      return { token: `${TOKEN_PREFIX}${keyId}_${secret}`, meta: publicMeta(entry), view: view() }
    },
    'token-update'(p) {
      const entry = tokenOf(p.keyId)
      if (p.name !== undefined) {
        const name = String(p.name ?? '').trim().slice(0, 80)
        if (name === '') throw invalid('Give the token a name')
        entry.name = name
      }
      if (p.paused !== undefined) entry.paused = p.paused === true
      if (p.scopes !== undefined) {
        const scopes = normalizeScopes(p.scopes)
        if (scopes.length === 0) throw invalid('Select at least one scope')
        const addedHighRisk = scopes.some((s) => HIGH_RISK_SCOPES.has(s) && !entry.scopes.includes(s))
        if (addedHighRisk && p.confirmHighRisk !== true) {
          throw invalid('High-risk scopes (approval, team:manage) require explicit confirmation')
        }
        entry.scopes = scopes
      }
      if (p.targetScope !== undefined || p.botIds !== undefined || p.roomIds !== undefined || p.privateBotIds !== undefined) {
        Object.assign(entry, validateTargets(p))
      }
      return { meta: publicMeta(entry), view: view() }
    },
    'token-revoke'(p) {
      const entry = tokenOf(p.keyId)
      entry.revoked = true
      entry.revokedAt = Date.now()
      return { view: view() }
    },
    audit(p) {
      const total = audit.length
      const cap = Math.max(1, Math.min(500, Number(p.limit) || 100))
      const skip = Math.max(0, Number(p.offset) || 0)
      const end = Math.max(0, total - skip)
      const start = Math.max(0, end - cap)
      const entries = []
      for (let i = end - 1; i >= start; i -= 1) entries.push(audit[i])
      return { entries, total }
    },
    'audit-clear'() {
      audit = []
      return { entries: [], total: 0 }
    },
  }

  function handle(endpoint, p, ok, fail) {
    // 0.3.10 没有 api-* 端点：非 v043 一律不接（与真实服务一致返回未知端点，不悄悄变更状态）
    if (!v043) return null
    if (!endpoint.startsWith('api-')) return null
    const sub = endpoint.slice('api-'.length)
    if (!(sub in endpoints)) return null
    calls.push({ endpoint, keys: Object.keys(p ?? {}).sort(), at: Date.now() })
    try {
      // 只有 api-audit 在上游 READS 白名单内；其余写端点在只读宿主上拒绝
      if (readOnly !== null && sub !== 'audit') throw Object.assign(new Error(readOnly), { code: 'bot/read-only' })
      const value = endpoints[sub](p ?? {})
      pushLive()
      return ok(value)
    } catch (error) {
      return error.code ? { ok: false, error: { code: error.code, message: error.message, details: {} } } : fail(error.message)
    }
  }

  // /mock/api：?enabled=0|1；?port=<端口>（直接置位，不校验）；?busy=<端口|空>（模拟该端口被占用）；
  // ?readOnly=<文案或空>；?host=<地址>（模拟局域网暴露，置 lanExposed）；?audit=<n>（种 n 条审计样本）；
  // ?reset=1；?resetCalls=1。只读时也允许 set（管理端点模拟不设防），但端点层照旧拒绝写。
  function set(params) {
    if (params.get('reset') === '1') reset()
    if (params.get('resetCalls') === '1') calls.length = 0
    const e = params.get('enabled')
    if (e === '0' || e === '1') enabled = e === '1'
    const pt = Number(params.get('port'))
    if (params.has('port') && Number.isInteger(pt)) port = pt
    if (params.has('busy')) {
      const b = Number(params.get('busy'))
      busyPort = params.get('busy') && Number.isInteger(b) ? b : null
    }
    if (params.has('readOnly')) {
      const r = params.get('readOnly')
      readOnly = r && r.trim() !== '' ? r : null
    }
    const h = params.get('host')
    if (h && h.trim() !== '') {
      host = h.trim()
      confirmLan = !isLoopback(host)
    }
    if (params.has('audit')) {
      const n = Number(params.get('audit'))
      if (Number.isInteger(n) && n >= 0) seedAudit(n)
    }
    if (!v043) return { v043: false }
    pushLive()
    return { view: view(), readOnly, busyPort, calls }
  }

  return { handle, view, set, liveKey, liveFields, readOnly: () => readOnly }
}
