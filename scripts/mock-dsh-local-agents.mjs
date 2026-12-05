// mock-dsh-server --manage 的本地 Agent（dsbot-local-agents 模拟器验收）：按 ds-bot 0.3.10 local-agents/index.js
//（localAgentsEndpoint、detected、customView）与 engines.js validateCustom 源码核对的形态，用内存数据模拟。
// 0.4.3（--v043）：detected 带 supportsProfiles、顶层 profiles[] 与 local-agent-profile-add/update/remove
//（profileViewOf/findProfile/validateProfile 源码核对；成功会在电脑上建目录——mock 不模拟文件系统，只改内存）。
// 调用记录只记端点与参数键。
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const KNOWN_PROGRAMS = new Set(['gemini', 'opencode', 'qwen'])
const PROFILE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/
// 支持（不支持）配置档的 CLI 与真实 supportsProfiles 可能不同：mock 只保证两种形态都被覆盖
const PROFILE_BASES = new Set(['local-claude-code'])

function validateCustom({ name, command, args }) {
  const clean = {
    name: String(name ?? '').trim().slice(0, 40),
    command: String(command ?? '').trim(),
    args: (Array.isArray(args) ? args : String(args ?? '').split(' ')).map((arg) => String(arg).trim()).filter(Boolean),
  }
  if (clean.name === '') throw new Error('Name is required')
  if (clean.command === '' || /[\s]/.test(clean.command) || !(clean.command.startsWith('/') || clean.command.startsWith('~/') || /^[A-Za-z]:[\\/]/.test(clean.command) || /^[\w.-]+$/.test(clean.command))) {
    throw new Error('Command must be a program name, an absolute path, or a ~/path')
  }
  if (clean.args.some((arg) => arg.includes('\0') || /[\r\n]/.test(arg))) throw new Error('Arguments must not contain newlines')
  return clean
}

export function createLocalAgents({ v043 = false } = {}) {
  let enabled = true
  let available = true
  const calls = []
  let custom = []
  let seq = 0
  // 0.4.3 配置档：retired 记录已删除路由（同 id 不可复用，源码 retiredProfiles）
  let profiles = []
  let retired = []
  const reset = () => {
    custom = [{ id: 'agent-mock1', name: 'Gemini ACP', command: 'gemini', args: ['--experimental-acp'] }]
    profiles = v043 ? [
      { baseRoute: 'local-claude-code', id: 'work', name: 'Work', configDir: null, env: {} },
      { baseRoute: 'local-claude-code', id: 'personal', name: 'Personal', configDir: '/home/user/.claude-personal', env: { SPIKE_FLAG: '1' } },
    ] : []
    retired = []
  }
  reset()
  const detected = () => [
    { route: 'local-claude-code', name: 'Claude Code', path: '/usr/local/bin/claude', version: '2.1.3 (Claude Code)', signIn: 'claude login', signedIn: true, ...(v043 ? { supportsProfiles: true } : {}) },
    { route: 'local-codex-cli', name: 'Codex', path: '/home/user/.local/bin/codex', version: 'codex-cli 0.48.0', signIn: 'codex login', signedIn: false, ...(v043 ? { supportsProfiles: false } : {}) },
  ]
  const customView = () => custom.map((a) => ({ ...a, route: `local-acp-${a.id}`, available }))  // 上游：路由注册与否（supported() 时自定义路由总会注册），与命令是否存在无关
  // profileViewOf（index.js:573-593）：configDir 为实际生效目录（自设或托管缺省）、customConfigDir 标记自设
  const profileViewOf = (p) => {
    const route = `${p.baseRoute}@${p.id}`
    const base = detected().find((d) => d.route === p.baseRoute)
    return {
      id: p.id,
      baseRoute: p.baseRoute,
      route,
      name: p.name,
      displayName: `${base?.name ?? p.baseRoute} (${p.name})`,
      configDir: p.configDir ?? `/home/user/.config/spike/${p.baseRoute.slice('local-'.length)}-${p.id}`,
      customConfigDir: p.configDir ?? null,
      env: p.env ?? {},
      available: Boolean(base),
      path: base?.path ?? null,
      version: base?.version ?? null,
      signIn: base?.signIn ?? null,
      signedIn: base ? base.signedIn : null,
    }
  }
  const profilesView = () => profiles.map(profileViewOf)
  const list = () => ({ available, detected: available ? detected() : [], ...(v043 ? { profiles: profilesView() } : {}), custom: customView() })
  const MODELS = {
    'local-claude-code': [{ provider: 'local-claude-code', id: 'sonnet', name: 'Claude Sonnet' }, { provider: 'local-claude-code', id: 'opus', name: 'Claude Opus' }],
    'local-codex-cli': [{ provider: 'local-codex-cli', id: 'gpt-5-codex', name: 'GPT-5 Codex' }],
  }

  // validateProfile（engines.js:418-470）的 mock 子集：baseRoute/名称/id（含名称 slug 生成 id）；
  // configDir/env 原样透传不做校验——手机端从不发送这两个键，电脑网页端场景不在 mock 范围
  function validateProfile(body) {
    const baseRoute = String(body?.baseRoute ?? '').trim()
    if (!PROFILE_BASES.has(baseRoute)) throw new Error('Choose a built-in local agent')
    const cleanName = String(body?.name ?? '').trim().slice(0, 32)
    if (cleanName === '') throw new Error('Profile name is required')
    let cleanId
    if (body?.id !== undefined && String(body.id).trim() !== '') {
      cleanId = String(body.id).trim().toLowerCase()
      if (!PROFILE_ID_RE.test(cleanId)) throw new Error('Profile ID must start with a lowercase letter or digit and use only a-z, 0-9, -, _')
    } else {
      // 上游 slugifyProfileId：名称转合法 id，冲突时加序号，仍不可用回退随机 p-hex
      const existing = new Set(profiles.filter((x) => x.baseRoute === baseRoute).map((x) => x.id))
      const base = cleanName.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^[^a-z0-9]+/, '').replace(/[^a-z0-9]+$/, '').slice(0, 32)
      cleanId = PROFILE_ID_RE.test(base) && !existing.has(base)
        ? base
        : (() => { for (let i = 2; i < 100; i += 1) { const c = `${base.slice(0, 29) || 'p'}-${i}`; if (PROFILE_ID_RE.test(c) && !existing.has(c)) return c } return `p-${Math.random().toString(16).slice(2, 10)}` })()
    }
    return { baseRoute, id: cleanId, name: cleanName, configDir: body?.configDir ?? null, env: body?.env ?? {} }
  }
  // findProfile（index.js:599-611）：{route} 或 {baseRoute, id}
  const findProfile = (p) => {
    if (typeof p?.route === 'string' && p.route.trim() !== '') {
      const at = p.route.indexOf('@')
      if (at === -1) return undefined
      return profiles.find((x) => x.baseRoute === p.route.slice(0, at) && x.id === p.route.slice(at + 1))
    }
    const baseRoute = typeof p?.baseRoute === 'string' ? p.baseRoute.trim() : ''
    const id = typeof p?.id === 'string' ? p.id.trim().toLowerCase() : ''
    return profiles.find((x) => x.baseRoute === baseRoute && x.id === id)
  }

  const endpoints = {
    async 'local-agents'() { await sleep(400); return list() },
    async 'local-agent-refresh'() { await sleep(2000); return list() },
    async 'local-agent-models'(p) {
      await sleep(1200) // 首次会在电脑上启动 CLI
      const route = String(p.route ?? '')
      if (MODELS[route]) return MODELS[route]
      return route.startsWith('local-acp-') ? [{ provider: route, id: 'default', name: 'Default' }] : []
    },
    async 'local-agent-add'(p) {
      const clean = validateCustom(p)
      await sleep(500)
      if (!KNOWN_PROGRAMS.has(clean.command) && !clean.command.includes('/') && !clean.command.includes('\\')) throw new Error(`No program named ${clean.command} was found`)
      const entry = { id: `agent-m${++seq}`, ...clean }
      custom.push(entry)
      return { ...entry, route: `local-acp-${entry.id}` }
    },
    async 'local-agent-update'(p) {
      const entry = custom.find((a) => a.id === p.id)
      if (!entry) throw new Error('Unknown agent')
      Object.assign(entry, validateCustom({ name: p.name ?? entry.name, command: p.command ?? entry.command, args: p.args ?? entry.args }))
      return { ...entry, route: `local-acp-${entry.id}` }
    },
    async 'local-agent-remove'(p) {
      const at = custom.findIndex((a) => a.id === p.id)
      if (at === -1) throw new Error('Unknown agent')
      custom.splice(at, 1)
      return customView()
    },
    // 0.4.3 配置档端点（真实 0.3.10 不存在；mock 仅在 --v043 下注册，见 handle 的 v043 门控）
    async 'local-agent-profile-add'(p) {
      await sleep(600) // 真实端点会在电脑上建目录并做登录探测
      const clean = validateProfile(p)
      if (profiles.some((x) => x.baseRoute === clean.baseRoute && x.id === clean.id)) throw new Error(`A profile with ID "${clean.id}" already exists for Claude Code`)
      if (retired.includes(`${clean.baseRoute}@${clean.id}`)) throw new Error(`Profile ID "${clean.id}" for Claude Code was previously removed or is still referenced by a Bot; choose a different ID`)
      const entry = { baseRoute: clean.baseRoute, id: clean.id, name: clean.name, configDir: clean.configDir, env: clean.env }
      profiles.push(entry)
      return profileViewOf(entry)
    },
    async 'local-agent-profile-update'(p) {
      await sleep(500)
      const entry = findProfile(p)
      if (!entry) throw new Error('Unknown profile')
      const clean = validateProfile({ baseRoute: entry.baseRoute, id: entry.id, name: p?.name ?? entry.name, configDir: entry.configDir, env: entry.env })
      entry.name = clean.name
      return profileViewOf(entry)
    },
    async 'local-agent-profile-remove'(p) {
      await sleep(400)
      const entry = findProfile(p)
      if (!entry) throw new Error('Unknown profile')
      profiles = profiles.filter((x) => x !== entry)
      const route = `${entry.baseRoute}@${entry.id}`
      if (!retired.includes(route)) retired.push(route)
      return profilesView()
    },
  }

  /** 本模块负责的端点：返回 Promise；其他端点返回 null。enabled=false 时模拟旧版远端（未知端点 bot/not-found）。
   * 0.4.3 配置档端点仅在 v043 下注册（真实 0.3.10 无此端点）。 */
  function handle(endpoint, p, ok, fail) {
    const isProfile = endpoint.startsWith('local-agent-profile-')
    if (isProfile && !v043) return null
    const fn = endpoints[endpoint]
    if (!fn) return null
    calls.push({ endpoint, keys: Object.keys(p ?? {}).sort(), at: Date.now() })
    if (!enabled) return Promise.resolve({ ok: false, error: { code: 'bot/not-found', message: `Unknown endpoint ${endpoint}`, details: {} } })
    return fn(p ?? {}).then((value) => ok(value), (error) => fail(error.message))
  }

  // /mock/local-agents：?enabled=0|1（0 = 旧版远端回 bot/not-found）；?available=0|1；?profiles=0|1（清/种样例配置档）；
  // ?reset=1；?resetCalls=1。retired 在 reset 时一并清零。
  function set(params) {
    const en = params.get('enabled')
    if (en === '0' || en === '1') enabled = en === '1'
    const av = params.get('available')
    if (av === '0' || av === '1') available = av === '1'
    const pr = params.get('profiles')
    if (pr === '0') { profiles = []; retired = [] }
    if (pr === '1') { reset(); retired = [] }
    if (params.get('reset') === '1') reset()
    if (params.get('resetCalls') === '1') calls.length = 0
    return { enabled, available, v043, profiles, retired, custom, calls }
  }

  return { handle, set }
}
