// mock-dsh-server --manage 的记忆面板（dsbot-memory 模拟器验收）：按 ds-bot 0.3.10
// src/host/memory.js / memory-entries.js / memory-tidy.js 源码核对的形态，用内存条目列表模拟。
// 条目以 (scope, topic, text) 定位，已变时回 bot/refused（NO_MATCH 语义）；所有写端点返回最新视图。
// 日志只记端点与参数键，不打印记忆正文。
const refused = (message) => Object.assign(new Error(message), { code: 'bot/refused' })

// 上游 entryId：无 meta.id 时取正文 sha256 前 4 位（同一记忆范围内唯一）
function entryId(text, seq) {
  return 'm-' + String(seq).padStart(3, '0')
}

export function createMemory({ team, botExists, roomExists }) {
  let enabled = true
  let memoryOn = true
  let pageSize = 50
  let askDelayMs = 400
  const calls = []
  let historySeq = 100
  // 记忆键 → 条目列表（own=bot:<id>、group=group:<id>、team=team）
  let memories = {}
  // 面板键 → 变更历史行（新在前）
  let histories = {}
  // 每面板最近一次自动整理（可撤销批次）
  let tidies = {}

  function reset() {
    memories = {
      'bot:bot-1': [
        { scope: 'own', topic: null, text: '用户偏好用中文回复', id: 'm-001', added: '2026-11-20', by: null, until: null, pinned: false, expired: false },
        { scope: 'own', topic: 'work', text: '周报每周五下午发到项目群', id: 'm-002', added: '2026-11-21', by: 'user', until: '2026-12-31', pinned: true, expired: false },
      ],
      'bot:bot-2': [{ scope: 'own', topic: null, text: '告警先看磁盘再查服务', id: 'm-003', added: '2026-11-18', by: null, until: null, pinned: false, expired: false }],
      'bot:bot-3': [],
      'team': [
        { scope: 'team', topic: null, text: '团队仓库在 /work/repo', id: 'm-004', added: '2026-11-01', by: null, until: '2026-11-10', pinned: false, expired: true },
        { scope: 'team', topic: 'shared', text: '发布前要跑完整回归', id: 'm-005', added: '2026-11-02', by: null, until: null, pinned: false, expired: false },
      ],
      'group:room-1': [
        { scope: 'group', topic: null, text: '项目群只谈 alpha 上线', id: 'm-006', added: '2026-11-15', by: 'user', until: null, pinned: false, expired: false },
      ],
      'group:room-2': [],
    }
    histories = {
      'bot:bot-1': [
        { id: 'h-3', time: '2026-11-23T08:00:00.000Z', op: 'replace', scope: 'own', text: '周报每周五下午发到项目群', by: 'user', restored: false },
        { id: 'h-2', time: '2026-11-22T08:00:00.000Z', op: 'add', scope: 'team', text: '发布前要跑完整回归', by: '研究主管', restored: true },
        { id: 'h-1', time: '2026-11-21T08:00:00.000Z', op: 'remove', scope: 'own', text: '旧的会议时间', by: 'user', restored: false },
      ],
    }
    tidies = {
      'bot:bot-1': {
        scope: 'own', batch: 'tidy-1', at: '2026-11-23T02:00:00.000Z', merged: 1, moved: 1, retired: 1,
        items: [
          { op: 'merged', text: '合并了两条重复的偏好' },
          { op: 'moved', text: '把项目细节移到 work' },
          { op: 'retired', text: '过期的会议时间' },
        ],
      },
    }
  }
  reset()

  // 面板键解析：{botId} → 面板 bot:<id>（own + team 两作用域），{roomId} → group:<id>
  function panelOf(p) {
    if (p.botId !== undefined) {
      const id = String(p.botId)
      if (!botExists(id)) throw refused('Unknown Bot')
      return { ownerKey: 'bot:' + id, isBot: true, id }
    }
    if (p.roomId !== undefined) {
      const id = String(p.roomId)
      if (!roomExists(id)) throw refused('No such group')
      return { ownerKey: 'group:' + id, isBot: false, id }
    }
    throw refused('Pick a Bot or a group chat')
  }

  // 面板条目（上游 panelEntries）：Bot 看到 own（自己的键）与 team；群只看到 group（自己的键）
  function panelEntries(panel) {
    if (panel.isBot) {
      return [
        ...(memories[panel.ownerKey] ?? []).map((e) => ({ ...e, scope: 'own' })),
        ...(memories.team ?? []).map((e) => ({ ...e })),
      ]
    }
    return (memories[panel.ownerKey] ?? []).map((e) => ({ ...e }))
  }

  function view(panel) {
    const entries = panelEntries(panel)
    const scopes = [...new Set(entries.map((e) => e.scope))]
    const keys = {}
    for (const s of scopes) keys[s] = s === 'own' ? panel.ownerKey : s === 'group' ? panel.ownerKey : 'team'
    const places = [
      ...Object.values(team.bots).map((b) => ({ key: 'bot:' + b.id, kind: 'bot', name: b.name })),
      ...Object.values(team.rooms).map((r) => ({ key: 'group:' + r.id, kind: 'group', name: r.name })),
    ]
    const tidy = tidies[panel.ownerKey] ? { ...tidies[panel.ownerKey], items: tidies[panel.ownerKey].items.map((i) => ({ ...i })) } : null
    return {
      [panel.isBot ? 'botId' : 'roomId']: panel.id,
      entries: entries.map((e) => ({ source: 'conversation', ...e })),
      sizes: Object.fromEntries(scopes.map((s) => [s, 300])),
      limits: { entry: 300, group: 12000, bot: 8000, team: 4000, topic: 16000, topics: 40, own: 8000 },
      summary: null,
      fresh: false,
      summarizing: false,
      tidy,
      keys,
      places,
      error: null,
    }
  }

  function record(panel, op, entry, before) {
    const rows = (histories[panel.ownerKey] ??= [])
    rows.unshift({ id: 'h-' + ++historySeq, time: new Date().toISOString(), op, scope: entry.scope, text: entry.text, by: 'user', restored: false })
    if (before) rows[0].before = before
  }

  // 条目以 (scope, topic, text) 定位（上游 forget/edit/move/pin/layer 的定位键）
  function findEntry(panel, p) {
    const entries = panelEntries(panel)
    const idx = entries.findIndex((e) => e.scope === p.scope && (e.topic ?? null) === (p.topic ?? null) && e.text === p.text)
    if (idx < 0) throw refused('That memory entry changed. Reload and try again.')
    return entries[idx]
  }

  // scope → 存储键（own 存面板自己的键、team 存 team、group 存面板自己的键）
  function storeKeyOf(panel, scope) {
    if (scope === 'team') return 'team'
    if (panel.isBot && scope === 'own') return panel.ownerKey
    if (!panel.isBot && scope === 'group') return panel.ownerKey
    throw refused('Unknown memory scope')
  }

  let entrySeq = 100

  const endpoints = {
    'memory-view'(p) {
      return view(panelOf(p))
    },
    'memory-ask'(p) {
      const panel = panelOf(p)
      const text = String(p.text ?? '')
      const entries = panelEntries(panel)
      const changes = []
      // 模拟一次成功的编辑：改面板第一条（无条目时不产生变更）
      if (entries.length > 0) {
        const first = entries[0]
        const next = '（模拟修改）' + first.text
        const list = memories[storeKeyOf(panel, first.scope)]
        const stored = list.find((e) => e.text === first.text)
        stored.text = next
        record(panel, 'replace', { scope: first.scope, text: next }, first.text)
        changes.push({ op: 'edit', scope: first.scope, text: next, before: first.text, ok: true })
      }
      // 模拟一条被服务端拒绝的新增（疑似密钥）
      changes.push({ op: 'add', scope: 'team', text: 'x', ok: false, error: 'looks like a key' })
      return { reply: '好的，已按你的要求整理记忆。', changes, view: view(panel) }
    },
    'memory-pin'(p) {
      const panel = panelOf(p)
      const e = findEntry(panel, p)
      const list = memories[storeKeyOf(panel, e.scope)]
      list.find((x) => x.text === e.text).pinned = p.pin === true
      return view(panel)
    },
    'memory-forget'(p) {
      const panel = panelOf(p)
      const e = findEntry(panel, p)
      const list = memories[storeKeyOf(panel, e.scope)]
      list.splice(list.findIndex((x) => x.text === e.text), 1)
      record(panel, 'remove', { scope: e.scope, text: e.text })
      return view(panel)
    },
    'memory-edit'(p) {
      const panel = panelOf(p)
      const e = findEntry(panel, p)
      const next = String(p.next ?? '').trim()
      if (!next) throw refused('Say what it should remember instead')
      const list = memories[storeKeyOf(panel, e.scope)]
      list.find((x) => x.text === e.text).text = next
      record(panel, 'replace', { scope: e.scope, text: next }, e.text)
      return view(panel)
    },
    'memory-add'(p) {
      const panel = panelOf(p)
      const text = String(p.text ?? '').trim()
      if (!text) throw refused('Say what to remember')
      if (text.length > 300) throw refused('A memory entry holds at most 300 characters')
      if (/sk-[a-z0-9]{8,}/i.test(text)) throw refused('That looks like a key; do not store secrets in memory')
      const scope = p.scope === 'team' ? 'team' : panel.isBot ? 'own' : 'group'
      const storeKey = storeKeyOf(panel, scope)
      ;(memories[storeKey] ??= []).unshift({ scope, topic: p.topic ?? null, text, id: entryId(text, ++entrySeq), added: new Date().toISOString().slice(0, 10), by: 'user', until: null, pinned: false, expired: false })
      record(panel, 'add', { scope, text })
      return view(panel)
    },
    'memory-move'(p) {
      const panel = panelOf(p)
      const e = findEntry(panel, p)
      const to = String(p.to ?? '')
      if (to !== 'team' && !to.startsWith('bot:') && !to.startsWith('group:')) throw refused('No such memory to move to')
      if (to.startsWith('bot:') && !botExists(to.slice(4))) throw refused('No such Bot')
      if (to.startsWith('group:') && !roomExists(to.slice(6))) throw refused('No such group')
      const fromKey = storeKeyOf(panel, e.scope)
      const list = memories[fromKey]
      const idx = list.findIndex((x) => x.text === e.text)
      const [entry] = list.splice(idx, 1)
      const targetScope = to === 'team' ? 'team' : to.startsWith('bot:') ? 'own' : 'group'
      ;(memories[to] ??= []).unshift({ ...entry, scope: targetScope, topic: null })
      record(panel, 'remove', { scope: e.scope, text: e.text })
      return view(panel)
    },
    'memory-layer'(p) {
      const panel = panelOf(p)
      // 仅团队条目：always=true 设为所有 Bot 总是读到（topic 置 null），false 放回主题
      const e = panelEntries(panel).find((x) => x.scope === 'team' && x.text === p.text)
      if (!e) throw refused('Only team entries can change layers')
      const list = memories.team
      const stored = list.find((x) => x.text === p.text)
      stored.topic = p.always === true ? null : 'shared'
      return view(panel)
    },
    'memory-history'(p) {
      const panel = panelOf(p)
      const rows = histories[panel.ownerKey] ?? []
      // 上游（实测夹具）：more = 当前页最后一行 id；before=X 返回严格更早的行，取尽后 more=null
      let start = 0
      if (p.before !== undefined && p.before !== null) {
        const idx = rows.findIndex((r) => r.id === p.before)
        start = idx < 0 ? rows.length : idx + 1
      }
      const page = rows.slice(start, start + pageSize)
      return { rows: page.map((r) => ({ ...r })), more: page.length > 0 ? page[page.length - 1].id : null }
    },
    'memory-restore'(p) {
      const panel = panelOf(p)
      const rows = histories[panel.ownerKey] ?? []
      const row = rows.find((r) => r.id === p.id)
      if (!row) throw refused('That change is not in the change log of this memory.')
      row.restored = true
      return view(panel)
    },
    'memory-tidy-undo'(p) {
      const panel = panelOf(p)
      const t = tidies[panel.ownerKey]
      if (!t || t.batch !== p.batch || t.scope !== p.scope) throw refused('That tidy batch is not undoable')
      delete tidies[panel.ownerKey]
      return view(panel)
    },
  }

  // 记忆不在团队 state 中；team.memory 开关由 state.memory 承载（enabled() 按 state.memory !== false）
  function stateFields() {
    return memoryOn ? {} : { memory: false }
  }

  /** 本模块负责的端点；其他端点返回 null（保持同步，?? 链不中断）。memory-ask 带 askDelay 时返回
   * Promise（调用方 await）；enabled=0 模拟无记忆端点的旧版远端（bot/not-found）。 */
  function handle(endpoint, p, ok, fail) {
    const fn = endpoints[endpoint]
    if (!fn) return null
    calls.push({ endpoint, keys: Object.keys(p ?? {}).sort(), at: Date.now() })
    if (!enabled) return { ok: false, error: { code: 'bot/not-found', message: `Unknown endpoint ${endpoint}`, details: {} } }
    const run = () => {
      try {
        return ok(fn(p ?? {}))
      } catch (error) {
        return error.code ? { ok: false, error: { code: error.code, message: error.message, details: {} } } : fail(error.message)
      }
    }
    if (endpoint === 'memory-ask' && askDelayMs > 0) {
      return new Promise((resolve) => setTimeout(() => resolve(run()), askDelayMs))
    }
    return run()
  }

  // /mock/memory：?enabled=0|1；?memory=0|1（团队开关，体现为 state.memory=false）；?askDelay=ms；
  // ?pageSize=n（历史分页大小，验收翻页用）；?reset=1；?resetCalls=1
  function set(params) {
    const en = params.get('enabled')
    if (en === '0' || en === '1') enabled = en === '1'
    const mem = params.get('memory')
    if (mem === '0' || mem === '1') memoryOn = mem === '1'
    const delay = Number(params.get('askDelay'))
    if (Number.isFinite(delay) && delay >= 0) askDelayMs = delay
    const size = Number(params.get('pageSize'))
    if (Number.isInteger(size) && size > 0) pageSize = size
    if (params.get('reset') === '1') reset()
    if (params.get('resetCalls') === '1') calls.length = 0
    return { enabled, memoryOn, askDelayMs, pageSize, calls }
  }

  return { handle, set, stateFields }
}
