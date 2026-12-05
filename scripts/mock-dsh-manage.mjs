// mock-dsh-server 的 --manage 模式（dsbot-native-manage 里程碑模拟器验收）：可变的内存团队，
// 按 DS-Bot 0.3.10 源码核对的形态实现管理端点（channel.js / roster.js / privacy.js）。每次写入 revision+1
// 并经 feed 推 revision 事件；拒绝时回 {ok:false, error:{code:'bot/refused', message}}（上游 channel.js errorCode 对普通 Error 的映射）。
// 日志只记端点与参数键，不打印正文。
import { createHash } from 'node:crypto'
import { deflateSync } from 'node:zlib'
import { createConnectors } from './mock-dsh-connectors.mjs'
import { createIm } from './mock-dsh-im.mjs'
import { createLocalAgents } from './mock-dsh-local-agents.mjs'
import { createProviders } from './mock-dsh-providers.mjs'
import { createSchedules } from './mock-dsh-schedules.mjs'
import { createSecrets } from './mock-dsh-secrets.mjs'
import { createSystem } from './mock-dsh-system.mjs'
import { createUsage } from './mock-dsh-usage.mjs'
import { createBotTasks } from './mock-dsh-bot-tasks.mjs'
import { createDeepSeekServices } from './mock-dsh-deepseek-services.mjs'
import { createComputer } from './mock-dsh-computer.mjs'
import { createMcp } from './mock-dsh-mcp.mjs'
import { createApi } from './mock-dsh-api.mjs'
import { createAppearance } from './mock-dsh-appearance.mjs'
import { createMemory } from './mock-dsh-memory.mjs'

const MODELS = [
  { ref: 'deepseek/v4', provider: 'deepseek', providerName: 'DeepSeek', id: 'v4', name: 'DeepSeek V4', input: ['text'], reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }, { id: 'max', name: 'Max' }] } },
  { ref: 'deepseek/v4-flash', provider: 'deepseek', providerName: 'DeepSeek', id: 'v4-flash', name: 'DeepSeek V4 Flash', input: ['text'] },
  { ref: 'glm/glm-5.3', provider: 'glm', providerName: 'GLM Coding Plan', id: 'glm-5.3', name: 'GLM 5.3', input: ['text'], needsKey: true },
  { ref: 'local-claude-code/default', provider: 'local-claude-code', providerName: 'Claude Code', id: 'default', name: 'Claude Code' },
]
const EFFORTS = { 'deepseek/v4': { efforts: MODELS[0].reasoning.efforts } }

export function createManageTeam(pushRevision, pushLive = () => {}, { v043 = false, pushFeed = () => {} } = {}) {
  // android-team-home 证据数据：条目 lastAt 新旧梯度（15s 前到 2 天前）
  const nowMs = Date.now()
  const eLastAt = [30_000, 6 * 3_600_000, 90_000, 48 * 3_600_000, 2 * 24 * 3_600_000, 15_000, 5 * 3_600_000, 26 * 3_600_000].map((d) => nowMs - d)
  const team = {
    revision: 100,
    mainBotIds: ['bot-1'],
    bots: {
      'bot-1': { id: 'bot-1', lastAt: eLastAt[0], name: '研究主管', role: '研究', instructions: '负责团队研究计划。', color: 'deepseek', avatar: { shape: 'whale' }, model: 'deepseek/v4', appliedModel: 'deepseek/v4', effort: 'high', capabilities: ['notes', 'web-pack'], packs: [] },
      'bot-2': { id: 'bot-2', lastAt: eLastAt[1], name: '运维值班', role: '运维', instructions: '处理告警。', model: 'deepseek/v4-flash', appliedModel: 'deepseek/v4-flash', workDir: '/work/ops', sectionId: 'sec-1', capabilities: [], packs: ['local-fs'] },
      'bot-3': { id: 'bot-3', lastAt: eLastAt[2], name: '写作搭档', role: '写作', instructions: '', model: 'deepseek/v4', appliedModel: 'deepseek/v4', workDir: '/work/writing', permission: 'workspace-write' },
      'bot-4': { id: 'bot-4', lastAt: eLastAt[3], name: '采购助理', role: '', instructions: '', model: 'deepseek/v4-flash', appliedModel: 'deepseek/v4-flash' },
      // 工作文件夹已在电脑上被删除（不在目录树里）：选择页起点读不到时应退回主目录（dsbot-folders）
      // 私有 Bot：不能进群（dsbot-group-manage 候选列表不显示）
      'bot-6': { id: 'bot-6', lastAt: eLastAt[4], name: '私密助理', role: '', instructions: '', model: 'deepseek/v4-flash', appliedModel: 'deepseek/v4-flash', workDir: '/home/user/notes', private: true },
      'bot-5': { id: 'bot-5', lastAt: eLastAt[5], name: '归档助理', role: '归档', instructions: '', model: 'deepseek/v4-flash', appliedModel: 'deepseek/v4-flash', workDir: '/work/gone' },
    },
    rooms: {
      'room-1': { id: 'room-1', lastAt: eLastAt[6], name: '项目群', named: true, color: 'violet', members: ['bot-1', 'bot-2'], admin: 'bot-1', mode: 'admin', notice: '' },
      'room-2': { id: 'room-2', lastAt: eLastAt[7], name: '闲聊群', named: true, members: ['bot-3', 'bot-4'], admin: null, mode: 'everyone', notice: '周五下午茶' },
    },
    sections: [{ id: 'sec-1', name: '常用' }],
    privateArchives: [{ id: 'old-1', name: '旧私有助理', workDir: '/work/old-private' }],
    seq: 10,
    // 团队的 DSH Agent（dsbot-member-agents）：至多一个；chats 按会话存条目，titles 存会话标题，running 表示工作中
    agents: {},
    agentChats: {},
    agentTitles: {},
    agentRunning: {},
    // 团队偏好（dsbot-prefs-theme）：初始主题 Paper、网页端设过消息宽度 90%（手机改其他项时必须保留）
    prefs: { theme: 'paper', width: 90 },
    // 0.4.3 模型代审批（dsbot043-approval-review）：三种审批状态（普通/reviewing/manual）与审计记录
    approvals: v043 ? [
      { id: 'ap-reviewing', sessionId: 's-bot-2', botId: 'bot-2', tool: 'bash', reason: 'npm run build', at: Date.now() - 15_000, answerable: true, review: { status: 'reviewing', model: 'deepseek/v4' } },
      { id: 'ap-manual', sessionId: 's-bot-1', botId: 'bot-1', tool: 'bash', reason: 'rm -rf dist/', at: Date.now() - 45_000, answerable: true, review: { status: 'manual', reason: 'This is a high-risk action without enough trusted user authorization.', reasonCode: 'authorization-insufficient', model: 'deepseek/v4' } },
      { id: 'ap-plain', sessionId: 's-bot-3', botId: 'bot-3', tool: 'write', reason: 'Update README.md', at: Date.now() - 30_000, answerable: true },
    ] : [],
    approvalReviews: v043 ? [
      { id: 'rev-1', botId: 'bot-1', tool: 'bash', at: Date.now() - 3_600_000, outcome: 'allow', reason: 'The risk review approved this action once.', reasonCode: 'policy-allowed', riskLevel: 'low', authorization: 'medium', model: 'deepseek/v4' },
      { id: 'rev-2', botId: 'bot-2', tool: 'bash', at: Date.now() - 2_400_000, outcome: 'reject', reason: 'A hard safety rule denied this action.', reasonCode: 'hard-denied', riskLevel: 'critical', authorization: 'unknown', model: 'deepseek/v4' },
      { id: 'rev-3', botId: 'bot-1', roomId: 'room-1', tool: 'write', at: Date.now() - 1_200_000, outcome: 'manual', reason: 'This is a high-risk action without enough trusted user authorization.', reasonCode: 'authorization-insufficient', riskLevel: 'high', authorization: 'low', model: 'deepseek/v4-flash' },
      { id: 'rev-4', botId: 'bot-2', tool: 'edit', at: Date.now() - 600_000, outcome: 'cancelled', reason: 'The approval was cancelled.', reasonCode: 'cancelled' },
      { id: 'rev-5', botId: 'bot-1', tool: 'bash', at: Date.now() - 120_000, outcome: 'superseded', reason: 'The automatic review was withdrawn.', reasonCode: 'superseded', model: 'deepseek/v4' },
    ] : null,
  }
  // 0.4.3 暂存图片与文件（dsbot043-attachments）：state.imageLimits、stage-image/stage-file、send(images/files/requestId)、
  // 私聊与群聊 fileRefs/via/files 预置与已发消息、file-download 分块与 image 预览/原图
  const STAGED_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif'])
  const attCfg = {
    enabled: v043,
    fileUploads: true,
    maxImageBytes: 16 * 1024 * 1024,
    maxFileBytes: 16 * 1024 * 1024,
    maxBatchBytes: 64 * 1024 * 1024,
    mediaTypes: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'],
  }
  const stagedImages = new Map()
  const stagedFiles = new Map()
  const storedAttachments = new Map()
  const seenRequestIds = new Set()
  const attStats = { stageImages: 0, stageFiles: 0, sends: [], dedupHits: 0, downloads: 0 }
  const seedPng = makeMockPng(64, 64, [45, 130, 220])
  const seedReport = Buffer.from('# 0.4.3 附件验收文档\n\n这是通过 file-download 分块下载的文本附件内容。\n'.repeat(12), 'utf8')
  const seedGroupDoc = Buffer.from('群聊用户附件：需求清单 v0.4.3\n1. 图片压缩\n2. 文件暂存\n', 'utf8')
  storedAttachments.set('att-seed-img', { name: 'preview.png', mime: 'image/png', data: seedPng })
  storedAttachments.set('att-seed-doc', { name: 'report-043.md', mime: 'text/markdown', data: seedReport })
  storedAttachments.set('att-room-doc', { name: 'group-spec.txt', mime: 'text/plain', data: seedGroupDoc })
  const botChats = {
    'bot-1': v043 ? [
      { kind: 'user', text: '这是从微信转发过来的参考文件', turn: 1, seq: 1, time: Date.now() - 3_600_000, sessionId: 's-bot-1', via: 'weixin',
        imageRefs: [{ attachmentId: 'att-seed-img', mime: 'image/png', name: 'preview.png' }],
        fileRefs: [{ attachmentId: 'att-seed-doc', name: 'report-043.md', bytes: seedReport.length }] },
      { kind: 'bot', text: '已收到来自微信的图片与 report-043.md。', turn: 1, seq: 2, time: Date.now() - 110_000, sessionId: 's-bot-1' },
    ] : [
      { kind: 'user', text: '你好', turn: 1, seq: 1 },
      { kind: 'bot', text: '我是 研究主管。', turn: 1, seq: 2 },
    ],
  }
  const roomChats = {
    'room-1': v043 ? [
      { id: '1', kind: 'user', text: '群里同步一份文档', turn: 1, seq: 1, time: Date.now() - 3_600_000,
        fileRefs: [{ attachmentId: 'att-room-doc', name: 'group-spec.txt', bytes: seedGroupDoc.length }] },
      { id: '2', kind: 'bot', botId: 'bot-1', name: '研究主管', color: 'deepseek', text: '已查看 group-spec.txt，附上汇总报告。', turn: 1, seq: 2, time: Date.now() - 80_000,
        files: [{ name: 'report-043.md', sessionId: 'room-1', seq: 2, index: 0 }] },
    ] : [
      { id: '1', kind: 'user', text: '大家好', turn: 1, seq: 1, time: Date.now() - 90_000 },
      { id: '2', kind: 'bot', botId: 'bot-1', name: '研究主管', color: 'deepseek', text: '群聊已就绪。', turn: 1, seq: 2, time: Date.now() - 80_000 },
    ],
  }
  const botSessions = Object.fromEntries(Object.keys(team.bots).map((id) => [id, 's-' + id]))
  const botParts = {}
  const recCfg = { enabled: v043, readOnly: false }
  const recStats = { newParts: 0, legacyNewParts: 0, recovers: 0 }
  // 0.4.3 统一收件箱与 16 种提醒（dsbot043-inbox）
  const inboxCfg = { enabled: v043, extraItems: [] }
  const noticeLog = { boot: 'manage', seq: 0, list: [] }
  // 0.4.3 增量同步（dsbot043-live-sync）：live.botTails、live.work.activeRooms 与 room-chat {after: tip}
  const liveSync = {
    enabled: v043,
    forceFull: false,
    activeRooms: new Set(),
    botTails: {},
    stats: { roomFull: 0, roomInc: 0, roomFallback: 0 },
  }
  // 0.4.3 暂停工作与群接力暂停（dsbot043-paused-work）
  const pausedWork = {
    items: [],
    roomIdlePaused: {},
    staleNext: false,
    stats: { resumed: [], cancelled: [], roomResumed: [] },
  }
  // 0.4.3 忙碌时排队与插话、转后台（dsbot043-queue-steer）
  const queueSteer = {
    workingBots: {},
    sessionQueues: {},
    canBackground: {},
    queueUpdateEnabled: true,
    stats: { sends: [], steered: [], edited: [], removed: [], steerAll: [], backgrounded: [] },
  }
  // 0.4.3 DSH 提问与计划审阅（dsbot043-user-questions）
  const userQuestions = {
    items: [],
    stats: { answered: [], dismissed: [] },
  }
  const INBOX_GROUP_ORDER = { decide: 0, fix: 1, suggest: 2 }
  function seedInboxItems() {
    const now = Date.now()
    return [
      { id: 'question:q-043', kind: 'question', group: 'decide', ref: 'q-043', at: now - 300_000, botId: 'bot-1', sessionId: botSessions['bot-1'], text: '确认本周发布窗口？' },
      { id: 'approval:ap-task-1', kind: 'approval', group: 'decide', ref: 'ap-task-1', at: now - 260_000, botId: 'bot-1', sessionId: botSessions['bot-1'], taskId: 'task-run-1', taskTitle: 'nightly-audit', tool: 'bash', text: 'bash', note: 'run audit script' },
      { id: 'secret:sr-043', kind: 'secret', group: 'decide', ref: 'sr-043', at: now - 220_000, botId: 'bot-2', sessionId: botSessions['bot-2'], text: 'PROD_API_KEY', need: 'fill' },
      { id: 'connector:cr-043', kind: 'connector', group: 'decide', ref: 'cr-043', at: now - 180_000, botId: 'bot-1', sessionId: botSessions['bot-1'], connectorId: 'github', text: 'GitHub' },
      { id: 'mail:mr-043', kind: 'mail', group: 'decide', ref: 'mr-043', at: now - 150_000, botId: 'bot-3', sessionId: botSessions['bot-3'], text: '周报汇总', to: 'team@example.com' },
      { id: 'handoff:bot-1:browser', kind: 'handoff', group: 'decide', ref: 'bot-1', at: now - 120_000, botId: 'bot-1', sessionId: botSessions['bot-1'], surface: 'browser', reason: '需要扫码登录后台' },
      { id: 'blocked:bot-2', kind: 'blocked', group: 'fix', ref: 'bot-2', at: now - 200_000, botId: 'bot-2', sessionId: botSessions['bot-2'], text: 'MISSING_CREDENTIAL', provider: 'glm', status: 401 },
      { id: 'model:bot-4', kind: 'model', group: 'fix', ref: 'bot-4', at: now - 170_000, botId: 'bot-4', sessionId: botSessions['bot-4'] },
      { id: 'paused:p-043', kind: 'paused', group: 'fix', ref: 'p-043', at: now - 140_000, botId: 'bot-3', sessionId: botSessions['bot-3'], reason: '等待外部接口恢复' },
      { id: 'room-paused:room-1', kind: 'room-paused', group: 'fix', ref: 'room-1', at: now - 110_000, roomId: 'room-1', limit: 20, count: 20 },
      { id: 'learning:lp-043', kind: 'learning', group: 'suggest', ref: 'lp-043', at: now - 90_000, botId: 'bot-1', sessionId: botSessions['bot-1'], proposal: 'skill', text: 'skills/weekly-report.md' },
    ]
  }
  function inboxView() {
    const map = new Map()
    const pushItem = (it) => { if (it?.id && !map.has(it.id)) map.set(it.id, it) }
    for (const a of team.approvals) {
      if (a.answerable === false || a.review?.status === 'reviewing') continue
      pushItem({
        id: `approval:${a.id}`, kind: 'approval', group: 'decide', ref: a.id, at: a.at ?? Date.now(),
        botId: a.botId, ...(a.roomId ? { roomId: a.roomId } : {}), sessionId: a.sessionId,
        tool: a.tool, text: a.tool, ...(a.reason ? { note: a.reason } : {}),
        ...(a.taskId ? { taskId: a.taskId } : {}), ...(a.taskTitle ? { taskTitle: a.taskTitle } : {}),
      })
    }
    for (const pw of pausedWork.items) {
      pushItem({
        id: `paused:${pw.id}`, kind: 'paused', group: 'fix', ref: pw.id, at: pw.at ?? Date.now(),
        botId: pw.from ?? pw.to, ...(pw.roomId ? { roomId: pw.roomId } : {}),
        reason: pw.reason, text: pw.goal ?? pw.question ?? '',
      })
    }
    for (const [rid, ip] of Object.entries(pausedWork.roomIdlePaused)) {
      pushItem({
        id: `room-paused:${rid}`, kind: 'room-paused', group: 'fix', ref: rid, at: ip.at ?? Date.now(),
        roomId: rid, limit: ip.limit, count: ip.count,
      })
    }
    for (const it of inboxCfg.extraItems) pushItem(it)
    const items = Array.from(map.values()).sort((a, b) =>
      (INBOX_GROUP_ORDER[a.group] ?? 1) - (INBOX_GROUP_ORDER[b.group] ?? 1) ||
      (a.at ?? 0) - (b.at ?? 0) ||
      String(a.id).localeCompare(String(b.id)),
    )
    const counts = { decide: 0, fix: 0, suggest: 0 }
    for (const it of items) if (it.group in counts) counts[it.group] += 1
    return { count: items.length, counts, items }
  }
  let chatSeq = 20
  function decodeCanonicalB64(str, maxBytes, allowEmpty) {
    if (typeof str !== 'string') return { invalid: true }
    if (str === '') return allowEmpty ? { bytes: Buffer.alloc(0) } : { invalid: true }
    if (str.length > Math.ceil(maxBytes / 3) * 4) return { tooLarge: true }
    if (str.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(str)) return { invalid: true }
    const bytes = Buffer.from(str, 'base64')
    if (bytes.length > maxBytes) return { tooLarge: true }
    if (bytes.toString('base64') !== str) return { invalid: true }
    return { bytes }
  }
  function sanitizeName(raw) {
    const base = String(raw ?? '').split(/[\\/]/).pop() ?? ''
    const clean = base.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 255)
    return clean === '.' || clean === '..' ? '' : clean
  }
  const library = []
  // 能力库（dsbot-capabilities，ds-bot 0.3.10 capabilities.js 形态）：web-pack 含 search 与 notes；local-fs 为运维值班提议、未批准的 stdio MCP；
  // search 的 mockError 模拟连接失败（live capabilityStatuses 为 error）。enabled=false 时 state 不含能力库字段（旧版远端）
  const caps = {
    enabled: true,
    items: {
      'notes': { name: 'notes', kind: 'skill', description: '记笔记的约定', createdBy: null, createdAt: 1, updatedAt: 1, content: '# 笔记\n把要点写进 notes.md。' },
      'search': { name: 'search', kind: 'mcp', description: '网页搜索', createdBy: null, createdAt: 1, updatedAt: 1, transport: 'streamable-http', url: 'https://mcp.example.com/search', headers: { Authorization: 'Bearer $DSH_SECRET_SEARCH_KEY' }, approved: true, mockError: 'HTTP 401 Unauthorized' },
      'web-pack': { name: 'web-pack', kind: 'pack', description: '上网三件套', createdBy: null, createdAt: 1, updatedAt: 1, items: ['search', 'notes'] },
      'local-fs': { name: 'local-fs', kind: 'mcp', description: '', createdBy: 'bot-2', createdAt: 2, updatedAt: 2, transport: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '/work/ops'], env: {}, approved: false },
    },
    calls: [],
  }
  const CAP_NAME = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/
  const capLeafStatus = (name) => {
    const item = caps.items[name]
    if (!item) return undefined
    if (item.kind === 'mcp' && item.transport === 'stdio' && item.approved !== true) return { state: 'needs-approval' }
    if (item.mockError) return { state: 'error', error: item.mockError }
    return { state: 'ready' }
  }
  const capSeverity = { error: 3, 'needs-approval': 2, connecting: 1, ready: 0 }
  // 上游 capabilityStatusesView：只为常驻挂载生成；能力包取子项最严重者
  function capabilityStatuses() {
    const out = {}
    for (const bot of Object.values(team.bots)) {
      const statuses = {}
      for (const name of bot.capabilities ?? []) {
        const item = caps.items[name]
        if (!item) continue
        const children = item.kind === 'pack' ? (item.items ?? []).map(capLeafStatus).filter(Boolean) : [capLeafStatus(name)].filter(Boolean)
        const worst = children.sort((a, b) => capSeverity[b.state] - capSeverity[a.state])[0]
        if (worst) statuses[name] = worst
      }
      out[bot.id] = statuses
    }
    return out
  }
  const capLibraryView = () => Object.values(caps.items).map(({ mockError, ...item }) => ({ ...item }))
  const agentTimers = {}
  // Bot 浏览器（dsbot-bot-browser，ds-bot 0.3.10 channel.js / browser.js / browser/session.js 形态）
  const browser = {
    mode: 'desktop', // 'off' | 'web' | 'desktop'
    openBots: {
      'bot-1': { url: 'https://example.com/dashboard', title: 'Example Dashboard', rgb: [40, 120, 220] },
    },
    holds: {},
    frameSeq: 0,
    frameCalls: 0,
    stopCalls: 0,
    lastGiveBack: null,
  }
  function makeMockPng(w, h, rgb) {
    const crc = (buf) => { let c = ~0; for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)) } return ~c >>> 0 }
    const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]) }
    const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2
    const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 3).map((_, i) => rgb[i % 3])])
    const raw = Buffer.concat(Array.from({ length: h }, () => row))
    return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
  }
  // live 键随 Agent 工作状态、浏览器持有状态、待审批列表、0.4.3 收件箱、增量同步、暂停工作与排队/转后台变化（上游 liveAnswer 按 live 内容生成键）
  const liveKey = () => 'manage-' + team.revision + '-' + Object.keys(team.agentRunning).sort().join(',') + '-' + JSON.stringify(team.approvals) + '-' + JSON.stringify(browser.holds) + '-' + JSON.stringify(caps.enabled ? capabilityStatuses() : {}) + '-' + conn.liveKey() + '-' + im.liveKey() + '-' + secrets.liveKey() + '-' + mcp.liveKey() + '-' + api.liveKey() + '-' + (inboxCfg.enabled ? JSON.stringify(inboxView()) : 'no-inbox') + '-' + (liveSync.enabled ? JSON.stringify({ botTails: liveSync.botTails, activeRooms: [...liveSync.activeRooms] }) : 'no-live-sync') + '-' + JSON.stringify(pausedWork.items) + '-' + JSON.stringify(pausedWork.roomIdlePaused) + '-' + JSON.stringify(queueSteer.workingBots) + '-' + JSON.stringify(queueSteer.sessionQueues) + '-' + JSON.stringify(queueSteer.canBackground) + '-' + JSON.stringify(userQuestions.items)
  // 工作文件夹（dsbot-folders，ds-bot 0.3.10 folders.js 形态）：内存目录树；/home/user/.dsh 是数据目录（guarded）
  const DIRS = new Set(['/', '/home', '/home/user', '/home/user/projects', '/home/user/projects/alpha', '/home/user/projects/beta',
    '/home/user/notes', '/home/user/.config', '/home/user/.dsh', '/home/user/.dsh/ds-bot', '/home/user/.dsh/ds-bot/workspace',
    '/home/user/big', ...Array.from({ length: 6 }, (_, i) => `/home/user/big/d${i + 1}`),
    '/work', '/work/ops', '/work/writing', '/work/old-private'])
  const DATA = '/home/user/.dsh'
  let teamDir = '/home/user/.dsh/ds-bot/workspace'
  const within = (inner, outer) => inner === outer || inner.startsWith(outer === '/' ? '/' : outer + '/')
  const parentOf = (p) => (p === '/' ? '/' : p.slice(0, p.lastIndexOf('/')) || '/')
  const nameOf = (p) => (p === '/' ? '/' : p.slice(p.lastIndexOf('/') + 1))
  const expand = (t) => (t === '~' ? '/home/user' : t.startsWith('~/') ? '/home/user' + t.slice(1) : t)
  // 上游 cleanWorkDir：完整路径、存在、是文件夹、不含也不在数据目录内（团队工作区在数据目录内是例外）；等于团队工作区时视为未设
  function cleanWorkDir(input) {
    const text = String(input ?? '').trim()
    if (text === '') return undefined
    const path = expand(text).replace(/\/+$/, '') || '/'
    if (!path.startsWith('/')) throw new Error(`Give the full path of the folder, not ${text}`)
    if (!DIRS.has(path)) throw new Error(`There is no folder at ${text}`)
    if (within(DATA, path) || (within(path, DATA) && !within(path, teamDir))) throw new Error(`${path} holds DeepSeek Harness data, so Bots cannot work there`)
    return path === teamDir ? undefined : path
  }
  const ROOM_MODES = ['everyone', 'admin']
  const PRESETS = v043 ? ['read-only', 'workspace-write', 'danger-full-access', 'review'] : ['read-only', 'workspace-write', 'danger-full-access']
  function checkMembers(members) {
    if (members.length < 2) throw new Error('A group chat needs at least two Bots')
    if (members.length > 12) throw new Error('A group chat holds at most 12 Bots')
    const priv = members.map((m) => team.bots[m]).find((b) => b?.private)
    if (priv) throw new Error(`${priv.name} is a private Bot and cannot be in a group chat: what is said in a group is read by every member`)
  }
  function cleanNotice(text) {
    const notice = String(text ?? '').trim()
    if (notice.length > 2000) throw new Error(`A group's notice can hold at most 2000 characters; this one has ${notice.length}`)
    return notice
  }
  function cleanRoomName(text, selfId) {
    const next = String(text ?? '').trim().replace(/\s+/g, ' ').slice(0, 60)
    if (next !== '' && Object.values(team.rooms).some((r) => r.id !== selfId && norm(r.name) === norm(next))) throw new Error(`Another group chat is already called "${next}"`)
    return next
  }
  const autoRoomName = (members) => ['You', ...members.map((m) => team.bots[m]?.name).filter(Boolean)].join(', ')
  const fail = (message) => ({ ok: false, error: { code: 'bot/refused', message, details: {} } })
  const ok = (value) => ({ ok: true, value })
  // 上游 invalid()（参数不合法，如 set-prefs 的取值校验）
  const invalid = (message) => ({ ok: false, error: { code: 'bot/invalid', message, details: {} } })
  const norm = (s) => String(s ?? '').trim().toLowerCase()
  const engine = (ref) => (!ref ? 'model' : String(ref).split('/')[0].startsWith('local-') ? String(ref).split('/')[0] : 'model')
  const inGroup = (id) => Object.values(team.rooms).some((r) => r.members.includes(id))
  // 以 held 开头的名称模拟上游「正在另一处创建中、被保留」的名称（roster.js isHeld）：客户端看不到，只能由服务端拒绝
  const nameTaken = (name, self) => /^held/i.test(String(name).trim()) || Object.values(team.bots).some((b) => b.id !== self && norm(b.name) === norm(name))
  const bump = () => { team.revision += 1; pushRevision(team.revision) }
  // 连接器与邮箱（dsbot-connectors-mail，见 mock-dsh-connectors.mjs）
  const conn = createConnectors({ bump, botExists: (id) => Boolean(team.bots[id]) })
  // 本地 Agent（dsbot-local-agents，见 mock-dsh-local-agents.mjs）：不在 state 中
  const localAgents = createLocalAgents({ v043 })
  // 模型服务商（dsbot-models-providers，见 mock-dsh-providers.mjs）：也是 state.models 目录的来源
  const providers = createProviders({ v043 })
  // DeepSeek 服务（dsbot-deepseek-services，见 mock-dsh-deepseek-services.mjs）：key 状态联动 providers.deepseek
  const deepseekServices = createDeepSeekServices({ bump, isDeepSeekKeyConfigured: () => providers.keyConfigured('deepseek') })
  // 定时任务（dsbot-schedules，见 mock-dsh-schedules.mjs）：不在 state 中
  const schedules = createSchedules({ botExists: (id) => Boolean(team.bots[id]), roomExists: (id) => Boolean(team.rooms[id]) })
  // 密钥设置与落盘加密（dsbot-secrets-settings，见 mock-dsh-secrets.mjs）
  const secrets = createSecrets({ bump, pushLive, botExists: (id) => Boolean(team.bots[id]), v043 })
  // 关于 DS Bot 与诊断（dsbot-system-about，见 mock-dsh-system.mjs）：不在 state 中，--manage 下也应答连接时的 update-check
  const system = createSystem()
  // 语音听写失败注入（dsbot043-voice-input 验收）：/mock/speech?fail=1 让 speech-transcribe 回 bot/unavailable
  let speechFail = false
  const setSpeech = (params) => {
    speechFail = String(params.get('fail') ?? '0') === '1'
    return { fail: speechFail }
  }
  // 用量（dsbot-usage，见 mock-dsh-usage.mjs）：不在 state 中，按团队当前名称描述 owner
  const usage = createUsage({ team })
  // IM 接入（dsbot-im-bridges，见 mock-dsh-im.mjs）
  const im = createIm({ bump, botExists: (id) => Boolean(team.bots[id]), roomExists: (id) => Boolean(team.rooms[id]) })
  const botTasks = createBotTasks({ bump, botExists: (id) => Boolean(team.bots[id]) })
  // 电脑操控设置（dsbot-computer-settings，见 mock-dsh-computer.mjs）：state.computer 与 computer-* 设置端点
  const computer = createComputer({ bump, botIds: () => Object.keys(team.bots) })
  // MCP 访问（dsbot-mcp-access，见 mock-dsh-mcp.mjs）：live mcp 视图与 mcp-* 端点，不推进 revision
  const mcp = createMcp({
    pushLive,
    bots: () => Object.fromEntries(Object.values(team.bots).map((b) => [b.id, { ...b, main: team.mainBotIds.includes(b.id) }])),
    roomExists: (id) => Boolean(team.rooms[id]),
  })
  // 外部 API（dsbot043-api-access，见 mock-dsh-api.mjs）：0.4.3 的 live.api 视图与 api-* 端点，
  // 取代 mcp 视图（上游 0.4.3 不再下发 state.mcp），不推进 revision
  const api = createApi({
    pushLive,
    v043,
    bots: () => Object.fromEntries(Object.values(team.bots).map((b) => [b.id, { ...b, main: team.mainBotIds.includes(b.id) }])),
    roomExists: (id) => Boolean(team.rooms[id]),
  })
  // 外观（dsbot043-appearance，见 mock-dsh-appearance.mjs）：prefs.themes/appearance 与 bots/rooms 的
  // background、set-chat-background（rt.save → bump）与 background-picture（READS），v043=false 不启用
  const appearance = createAppearance({
    pushLive,
    bump,
    v043,
    botsMap: () => team.bots,
    roomsMap: () => team.rooms,
    prefs: () => team.prefs,
    readOnly: () => [mcp.readOnly(), computer.readOnly(), api.readOnly()].find((r) => r !== null) ?? null,
  })
  // 记忆面板（dsbot-memory，见 mock-dsh-memory.mjs）：不在 state 中；state.memory 开关经 stateFields 并入
  const memory = createMemory({ team, botExists: (id) => Boolean(team.bots[id]), roomExists: (id) => Boolean(team.rooms[id]) })

  // 0.4.3 手机 state 的 slim 形态（mobile.js slimAvatars 对 bots 与 rooms 一致处理）：
  // 头像 image 换成 imageRef（内容寻址 ref），照片经 avatar {botId|roomId} 读取
  const slimAvatar = (entry) => {
    if (!v043 || !entry.avatar?.image) return entry
    return { ...entry, avatar: { ...entry.avatar, imageRef: avatarRefOf(entry.avatar.image), image: undefined } }
  }

  function view() {
    return {
      revision: team.revision,
      liveKey: liveKey(),
      mainBotId: team.mainBotIds[0] ?? null,
      mainBotIds: team.mainBotIds,
      bots: Object.values(team.bots).map((b) => {
        const tasks = botTasks.tasksViewOf(b.id)
        return slimAvatar({ ...b, sessionId: botSessions[b.id] ?? ('s-' + b.id), parts: botParts[b.id] ?? [], ...(tasks.length > 0 ? { tasks } : {}) })
      }),
      rooms: Object.values(team.rooms).map((r) => {
        return slimAvatar({ ...r, sessionId: r.id, parts: [], ...(pausedWork.roomIdlePaused[r.id] ? { idlePaused: pausedWork.roomIdlePaused[r.id] } : {}) })
      }),
      sections: team.sections,
      privateArchives: team.privateArchives,
      // 0.4.3 live 视图键（channel.js live() 随 state 应答下发）：speech 表示宿主
      // speechController 存在；mock 按 v043 开关模拟「宿主装了 Voice Input 服务」
      ...(v043 ? { speech: true } : {}),
      models: providers.catalog(),
      modelsKey: providers.modelsKey(),
      defaultModel: 'deepseek/v4',
      permissions: {
        options: [
          { value: 'read-only', name: '只读' },
          { value: 'workspace-write', name: '工作区可写' },
          { value: 'danger-full-access', name: '完全访问' },
          ...(v043 ? [{ value: 'review', name: 'Review for me', description: 'Workspace sandbox with model review; uncertain decisions come back to you.' }] : []),
        ],
        defaultPreset: 'danger-full-access',
      },
      colors: ['deepseek', 'blue', 'violet', 'orange', 'green', 'magenta', 'cyan', 'red', 'yellow', 'brown', 'gray', 'black', 'aurora'],
      prefs: { ...team.prefs },
      ...(attCfg.enabled ? { imageLimits: { maxImageBytes: attCfg.maxImageBytes, maxFileBytes: attCfg.maxFileBytes, maxBatchBytes: attCfg.maxBatchBytes, mediaTypes: [...attCfg.mediaTypes] } } : {}),
      ...(v043 ? { approvalReviews: [...team.approvalReviews] } : {}),
      ...(inboxCfg.enabled ? { inbox: inboxView() } : {}),
      ...(liveSync.enabled ? { botTails: { ...liveSync.botTails } } : {}),
      ...(v043 ? { sessionQueues: queueSteer.sessionQueues, userQuestions: [...userQuestions.items] } : {}),
      browser: browser.mode === 'desktop',
      browserHolds: { ...browser.holds },
      ...memory.stateFields(),
      agents: Object.values(team.agents),
      work: { bots: { ...queueSteer.workingBots }, rooms: {}, ...(liveSync.enabled ? { activeRooms: [...liveSync.activeRooms] } : {}), ...(v043 ? { paused: [...pausedWork.items], canBackground: { ...queueSteer.canBackground } } : {}), approvals: [...team.approvals], agents: Object.fromEntries(Object.keys(team.agentRunning).map((id) => [id, { since: team.agentRunning[id] }])) },
      ...(caps.enabled ? { capabilities: capLibraryView(), capabilityStatuses: capabilityStatuses() } : {}),
      ...conn.view(),
      ...im.view(),
      ...secrets.view(),
      computer: computer.view(),
      // 0.4.3 由 api 视图取代 mcp（dsbot043-api-access 设计决策 api-presence-gating）
      ...(v043 ? {} : mcp.liveFields()),
      ...api.liveFields(),
      // /mock/computer?readOnly=… 与 /mock/mcp?readOnly=…（0.4.3 为 /mock/api?readOnly=…）同时体现在 state.readOnly（上游只有一个只读来源）
      ...(() => {
        const reason = [mcp.readOnly(), computer.readOnly(), api.readOnly()].find((r) => r !== null)
        return reason !== undefined ? { readOnly: reason } : {}
      })(),
    }
  }

  const SECTION_COLORS = ['blue', 'orange', 'green', 'violet', 'rose']
  const SECTION_NAME_MAX = 32
  const unquote = (s) => String(s ?? '').trim().replace(/^["'“”「『《]+|["'“”」』》]+$/g, '').trim()
  function cleanSectionName(text, selfId) {
    const next = unquote(text).replace(/\s+/g, ' ').slice(0, SECTION_NAME_MAX)
    if (next === '') throw new Error('Enter a section name')
    if (team.sections.some((sec) => sec.id !== selfId && norm(sec.name) === norm(next))) {
      throw new Error(`Another section is already called "${next}"`)
    }
    return next
  }
  function freshSectionName(base = 'New section') {
    const stem = unquote(base).replace(/\s+/g, ' ').slice(0, SECTION_NAME_MAX - 4) || 'New section'
    const taken = (n) => team.sections.some((sec) => norm(sec.name) === norm(n))
    if (!taken(stem)) return stem
    let index = 2
    while (taken(`${stem} ${index}`)) index += 1
    return `${stem} ${index}`
  }

  // 0.4.3 Agent 预设样例（roster.js agentPresetRows 形态；broken 为不可用原因）与手机头像引用形态
  const agentPresets = [
    { id: 'standard' },
    { id: 'spike-research', name: 'Spike 研究', description: '带检索与引用的研究流水线' },
    { id: 'spike-broken', broken: 'its persona replaces the Bot identity' },
  ]
  const avatarRefOf = (image) => createHash('sha256').update(image).digest('hex')
  const cleanPresetPick = (value) => {
    if (value === undefined) return undefined
    if (value === null) return null
    const id = String(value).trim()
    return id === '' ? null : id
  }
  // presetUsable 文案（FINDINGS §59 实测/源码核对）
  const checkedPreset = (id) => {
    const row = agentPresets.find((preset) => preset.id === id)
    if (row === undefined) throw new Error(`The agent preset "${id}" is not available in this DeepSeek Harness. Pick another preset in the Bot's settings.`)
    if (row.broken !== undefined) throw new Error(`The agent preset "${id}" cannot run: ${row.broken}. Pick another preset in the Bot's settings.`)
    return id
  }

  function createBot(p) {
    const name = String(p.name ?? '').trim().slice(0, 40)
    if (!name) throw new Error('A Bot needs a name')
    if (nameTaken(name)) throw new Error(`A Bot named ${name} already exists`)
    if (p.effort && !p.model) throw new Error('Pick a model before choosing a thinking level')
    const presetPick = v043 ? cleanPresetPick(p.agentPreset) : undefined
    if (presetPick) checkedPreset(presetPick)
    const id = 'bot-' + ++team.seq
    team.bots[id] = {
      id, name, role: String(p.role ?? '').trim().slice(0, 24), instructions: String(p.instructions ?? '').trim(),
      ...(p.color ? { color: p.color } : {}), ...(p.avatar ? { avatar: p.avatar } : {}),
      model: p.model ?? 'deepseek/v4', appliedModel: p.model ?? 'deepseek/v4', ...(p.effort ? { effort: p.effort } : {}),
      ...(p.workDir ? { workDir: p.workDir } : {}), ...(presetPick ? { agentPreset: presetPick } : {}),
    }
    return team.bots[id]
  }

  function updateBot(p) {
    const bot = team.bots[p.id]
    if (!bot) throw new Error('Unknown Bot')
    // Agent 预设先校验（roster.js:681：checked first，被拒时其余字段也不改）；cleanPreset：undefined 不变、null 清除
    let presetPick
    if (v043 && p.agentPreset !== undefined) {
      presetPick = cleanPresetPick(p.agentPreset)
      if (presetPick) checkedPreset(presetPick)
    }
    // 文件夹先校验（上游先检查，失败时其余字段也不改）
    const moving = p.workDir !== undefined
    const workDir = moving ? cleanWorkDir(p.workDir) : undefined
    if (p.private === true) {
      if (team.mainBotIds.includes(bot.id)) throw new Error(`${bot.name} is a Main Bot and cannot be private`)
      if (inGroup(bot.id)) throw new Error(`${bot.name} is in a group chat and cannot be private`)
      if (!bot.workDir) throw new Error(`${bot.name} needs a working folder of its own to be private`)
    }
    if (p.model !== undefined && p.model !== null && engine(p.model) !== engine(bot.model ?? bot.appliedModel) && p.changeEngine !== true) {
      throw new Error(`Changing what ${bot.name} runs on needs a confirmation in the Bot's settings`)
    }
    if (p.name !== undefined) {
      const next = String(p.name).trim().slice(0, 40)
      if (!next || nameTaken(next, bot.id)) throw new Error(`Name ${next} is not available`)
      bot.name = next
    }
    if (p.role !== undefined) bot.role = String(p.role).trim().slice(0, 24)
    if (p.instructions !== undefined) bot.instructions = String(p.instructions).trim()
    if (p.color !== undefined) { if (p.color === null) delete bot.color; else bot.color = p.color }
    if (p.avatar !== undefined) { if (p.avatar === null) delete bot.avatar; else bot.avatar = p.avatar }
    // 上游换模型保留 effort（新模型不支持时按模型默认）
    if (p.model !== undefined) { bot.model = p.model; bot.appliedModel = p.model }
    if (p.effort !== undefined) { if (p.effort === null || p.effort === '') delete bot.effort; else bot.effort = p.effort }
    if (p.permission !== undefined) bot.permission = p.permission
    if (p.private !== undefined) { if (p.private) bot.private = true; else delete bot.private }
    if (moving) { if (workDir) bot.workDir = workDir; else delete bot.workDir }
    if (presetPick !== undefined) { if (presetPick === null) delete bot.agentPreset; else bot.agentPreset = presetPick }
    return bot
  }

  function handle(endpoint, p) {
    const connected = conn.handle(endpoint, p, ok, fail) ?? im.handle(endpoint, p, ok, fail) ?? localAgents.handle(endpoint, p, ok, fail) ?? providers.handle(endpoint, p, ok, fail) ?? deepseekServices.handle(endpoint, p, ok, fail) ?? schedules.handle(endpoint, p, ok, fail) ?? secrets.handle(endpoint, p, ok, fail) ?? system.handle(endpoint, p, ok, fail) ?? usage.handle(endpoint, p, ok) ?? botTasks.handle(endpoint, p, ok, fail) ?? computer.handle(endpoint, p, ok, fail) ?? mcp.handle(endpoint, p, ok, fail) ?? api.handle(endpoint, p, ok, fail) ?? appearance.handle(endpoint, p, ok, fail) ?? memory.handle(endpoint, p, ok, fail)
    if (connected) return connected
    try {
      switch (endpoint) {
        case 'state':
          // 上游 channel.js：since 命中且 live 键相同只回三键；live 键变了附带 live 字段（work / browserHolds / inbox / secrets / secretStore 等）
          // 上游：since 命中且 models 未给或与当前目录签名相同才回 unchanged
          if (p.since === team.revision && (p.models === undefined || p.models === providers.modelsKey())) return ok(p.live === liveKey() ? { revision: team.revision, unchanged: true, liveKey: liveKey() } : { revision: team.revision, unchanged: true, liveKey: liveKey(), work: view().work, browserHolds: view().browserHolds, ...(inboxCfg.enabled ? { inbox: inboxView() } : {}), ...(liveSync.enabled ? { botTails: { ...liveSync.botTails } } : {}), ...(v043 ? { sessionQueues: queueSteer.sessionQueues, userQuestions: [...userQuestions.items] } : {}), ...(caps.enabled ? { capabilityStatuses: capabilityStatuses() } : {}), ...secrets.liveFields(), ...(v043 ? {} : mcp.liveFields()), ...api.liveFields() })
          return ok(view())
        // DSH Agent（dsbot-member-agents，ds-bot 0.3.10 agents.js / parts.js agentPage / turns.js stopAgent 形态）
        case 'speech-catalog': {
          // 0.4.3 speech-catalog（READS）：宿主转写服务形态（本机真实宿主 bot/unavailable，形态按源码核对合成）
          if (!v043) break
          return ok({ available: true, providers: [{ id: 'deepseek-asr', name: 'DeepSeek 语音' }] })
        }
        case 'speech-transcribe': {
          // 0.4.3 speech-transcribe：audioBase64 必填 + WAV 魔数；回固定可核对文本（真实宿主本机 bot/unavailable，见 FINDINGS §60）。
          // /mock/speech?fail=1 注入 bot/unavailable（验收转写失败提示路径）
          if (!v043) break
          if (speechFail) {
            const e = new Error('Speech recognition service is not available on this host')
            e.code = 'bot/unavailable'
            throw e
          }
          if (typeof p.audioBase64 !== 'string' || p.audioBase64 === '') throw new Error('Audio data is required')
          const wav = Buffer.from(p.audioBase64, 'base64')
          if (wav.length < 44 || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') throw new Error('Audio data is required')
          const rate = wav.readUInt32LE(24)
          const seconds = Math.round(wav.readUInt32LE(40) / 2 / rate)
          return ok({ text: `语音听写 ${seconds} 秒`, audioSeconds: seconds, inferenceSeconds: 0.4 })
        }
        case 'presets': {
          // 0.4.3 presets（READS；0.3.10 无此端点，break 落入 Unknown endpoint）
          if (!v043) break
          return ok({ presets: agentPresets.map((preset) => ({ ...preset })) })
        }
        case 'avatar': {
          // avatar 读取（READS，0.3.10 已有）：{botId|roomId} → {botId|roomId, ref, image}；无头像 ref/image 为 null
          if (p.roomId !== undefined) {
            const room = team.rooms[String(p.roomId)]
            if (!room) throw new Error('Unknown group chat')
            const image = room.avatar?.image ?? null
            return ok({ roomId: room.id, ref: image === null ? null : avatarRefOf(image), image })
          }
          const bot = team.bots[String(p.botId ?? '')]
          if (!bot) throw new Error('Unknown Bot')
          const image = bot.avatar?.image ?? null
          return ok({ botId: bot.id, ref: image === null ? null : avatarRefOf(image), image })
        }
        case 'hello':
          return ok({ api: 1, apiMin: 1, apiMax: 1, plugin: { name: 'ds-bot', version: v043 ? '0.4.3' : '0.3.10' }, capabilities: ['state', 'chat', 'room-chat', 'agents', 'send', ...(v043 ? ['notices', 'send-images', 'images', 'image-preview', 'file-download', 'file-download-chunks', 'room-avatars'] : []), 'feed', 'stop-agent', 'stop-chat', ...(usage.summaryOn() ? ['usage-summary'] : [])], boot: noticeLog.boot, seq: noticeLog.seq, revision: team.revision })
        case 'notices': {
          const sameBoot = p.boot === noticeLog.boot
          const since = Number(p.since ?? 0)
          return ok({
            boot: noticeLog.boot,
            seq: noticeLog.seq,
            reset: !sameBoot,
            notices: sameBoot ? noticeLog.list.filter((n) => n.seq > since) : [],
          })
        }
        case 'approval-answer': {
          const idx = team.approvals.findIndex((a) => a.id === p.id)
          if (idx < 0) return ok(false)
          team.approvals.splice(idx, 1)
          pushLive()
          return ok(true)
        }
        case 'resume-work': {
          if (!v043) return null
          const id = typeof p.id === 'string' ? p.id.trim() : ''
          if (pausedWork.staleNext) {
            pausedWork.staleNext = false
            pausedWork.items = pausedWork.items.filter((it) => it.id !== id)
            pushLive()
            return { ok: false, error: { code: 'bot/stale', message: 'That paused work is no longer open', details: {} } }
          }
          const idx = pausedWork.items.findIndex((it) => it.id === id)
          if (!id || idx < 0) return { ok: false, error: { code: 'bot/stale', message: 'That paused work is no longer open', details: {} } }
          pausedWork.items.splice(idx, 1)
          pausedWork.stats.resumed.push(id)
          pushLive()
          return ok(true)
        }
        case 'cancel-work': {
          if (!v043) return null
          const id = typeof p.id === 'string' ? p.id.trim() : ''
          if (pausedWork.staleNext) {
            pausedWork.staleNext = false
            pausedWork.items = pausedWork.items.filter((it) => it.id !== id)
            pushLive()
            return { ok: false, error: { code: 'bot/stale', message: 'That work is no longer open', details: {} } }
          }
          const idx = pausedWork.items.findIndex((it) => it.id === id)
          if (!id || idx < 0) return { ok: false, error: { code: 'bot/stale', message: 'That work is no longer open', details: {} } }
          pausedWork.items.splice(idx, 1)
          const reason = typeof p.reason === 'string' && p.reason.trim() !== '' ? p.reason.trim() : null
          pausedWork.stats.cancelled.push({ id, reason })
          pushLive()
          return ok(true)
        }
        case 'resume-room-pause': {
          if (!v043) return null
          const rid = typeof p.roomId === 'string' ? p.roomId.trim() : ''
          if (pausedWork.staleNext) {
            pausedWork.staleNext = false
            delete pausedWork.roomIdlePaused[rid]
            bump()
            return { ok: false, error: { code: 'bot/stale', message: 'That group is not paused', details: {} } }
          }
          if (!rid || !pausedWork.roomIdlePaused[rid]) return { ok: false, error: { code: 'bot/stale', message: 'That group is not paused', details: {} } }
          delete pausedWork.roomIdlePaused[rid]
          pausedWork.stats.roomResumed.push(rid)
          bump()
          return ok(true)
        }
        case 'bot-steer-queue': {
          if (!v043) return null
          const sid = typeof p.sessionId === 'string' ? p.sessionId.trim() : ''
          const list = queueSteer.sessionQueues[sid]
          if (!sid || !Array.isArray(list)) return { ok: false, error: { code: 'bot/not-found', message: 'Unknown Bot session', details: {} } }
          const idSet = Array.isArray(p.ids) && p.ids.length > 0 ? new Set(p.ids.map(String)) : null
          const taken = idSet ? list.filter((it) => idSet.has(it.id)) : [...list]
          queueSteer.sessionQueues[sid] = idSet ? list.filter((it) => !idSet.has(it.id)) : []
          if (queueSteer.sessionQueues[sid].length === 0) delete queueSteer.sessionQueues[sid]
          queueSteer.stats.steered.push({ endpoint: 'bot-steer-queue', sessionId: sid, ids: taken.map((it) => it.id) })
          pushLive()
          return ok({ steered: taken.length })
        }
        case 'session-queue-update': {
          if (!v043 || !queueSteer.queueUpdateEnabled) {
            return { ok: false, error: { code: 'bot/not-found', message: 'Unknown endpoint: session-queue-update', details: {} } }
          }
          const sid = typeof p.sessionId === 'string' ? p.sessionId.trim() : ''
          const list = queueSteer.sessionQueues[sid]
          if (!sid || !Array.isArray(list)) return { ok: false, error: { code: 'bot/not-found', message: 'Unknown session', details: {} } }
          const action = p.action && typeof p.action === 'object' ? p.action : null
          if (!action || typeof action.kind !== 'string') return invalid('action.kind required')
          if (action.kind === 'steer-all') {
            const idSet = Array.isArray(p.itemIds) && p.itemIds.length > 0 ? new Set(p.itemIds.map(String)) : null
            const taken = idSet ? list.filter((it) => idSet.has(it.id)) : [...list]
            queueSteer.sessionQueues[sid] = idSet ? list.filter((it) => !idSet.has(it.id)) : []
            if (queueSteer.sessionQueues[sid].length === 0) delete queueSteer.sessionQueues[sid]
            queueSteer.stats.steerAll.push({ sessionId: sid, ids: taken.map((it) => it.id) })
            pushLive()
            return ok({ accepted: true, steered: taken.length })
          }
          const itemId = typeof p.itemId === 'string' ? p.itemId.trim() : ''
          const idx = list.findIndex((it) => it.id === itemId)
          if (!itemId || idx < 0) return { ok: false, error: { code: 'bot/stale', message: 'Queued item no longer exists', details: {} } }
          const item = list[idx]
          if (action.kind === 'remove') {
            list.splice(idx, 1)
            if (list.length === 0) delete queueSteer.sessionQueues[sid]
            queueSteer.stats.removed.push({ sessionId: sid, itemId })
            pushLive()
            return ok({ accepted: true })
          }
          if (action.kind === 'steer') {
            list.splice(idx, 1)
            if (list.length === 0) delete queueSteer.sessionQueues[sid]
            queueSteer.stats.steered.push({ endpoint: 'session-queue-update', sessionId: sid, ids: [itemId] })
            pushLive()
            return ok({ accepted: true, steered: 1 })
          }
          if (action.kind === 'edit') {
            if ((item.content ?? []).some((b) => b.type !== 'text')) return invalid('Queued items with attachments cannot be edited')
            const nextText = typeof action.text === 'string' ? action.text.trim() : ''
            if (!nextText) return invalid('text required')
            item.content = [{ type: 'text', text: nextText }]
            queueSteer.stats.edited.push({ sessionId: sid, itemId, text: nextText })
            pushLive()
            return ok({ accepted: true })
          }
          return invalid('Unsupported queue action')
        }
        case 'bot-move-to-background': {
          if (!v043) return null
          const bid = typeof p.botId === 'string' ? p.botId.trim() : ''
          const sid = typeof p.sessionId === 'string' ? p.sessionId.trim() : (botSessions[bid] ?? '')
          if (!bid || !team.bots[bid]) return { ok: false, error: { code: 'bot/not-found', message: 'Unknown Bot', details: {} } }
          const entry = queueSteer.canBackground[sid]
          if (!entry || entry.botId !== bid) return { ok: false, error: { code: 'bot/stale', message: 'No foreground turn to background', details: {} } }
          delete queueSteer.canBackground[sid]
          delete queueSteer.workingBots[bid]
          queueSteer.stats.backgrounded.push({ botId: bid, sessionId: sid, expectedTurn: p.expectedTurn ?? null, operationId: p.operationId ?? null })
          pushLive()
          return ok(true)
        }
        case 'session-question-answer': {
          if (!v043) return null
          const sid = typeof p.sessionId === 'string' ? p.sessionId.trim() : ''
          const reqId = typeof p.requestId === 'string' ? p.requestId.trim() : ''
          if (!sid) return invalid('sessionId required')
          const knownSession = Object.values(botSessions).includes(sid) || Boolean(team.rooms[sid])
          if (!knownSession) return { ok: false, error: { code: 'bot/not-found', message: 'Unknown session', details: {} } }
          if (!reqId) return invalid('A question id is required')
          const idx = userQuestions.items.findIndex((it) => it.id === reqId && it.sessionId === sid)
          if (idx < 0) return { ok: false, error: { code: 'bot/stale', message: 'This question is no longer open', details: {} } }
          const entry = userQuestions.items[idx]
          if (!Array.isArray(p.answers)) return invalid('Answers must be a list')
          const expected = new Set((entry.questions ?? []).map((q) => q.id))
          const seen = new Set()
          const normalized = []
          for (const a of p.answers) {
            if (!a || typeof a !== 'object' || typeof a.id !== 'string' || !expected.has(a.id) || seen.has(a.id)) {
              return invalid('Answers must match each question once')
            }
            seen.add(a.id)
            normalized.push({
              id: a.id,
              selected: Array.isArray(a.selected) ? a.selected.map(String) : [],
              ...(typeof a.custom === 'string' && a.custom.trim() !== '' ? { custom: a.custom.trim() } : {}),
            })
          }
          if (seen.size !== expected.size) return invalid('Answers must match each question once')
          userQuestions.items.splice(idx, 1)
          userQuestions.stats.answered.push({ sessionId: sid, requestId: reqId, answers: normalized })
          pushLive()
          return ok({ accepted: true })
        }
        case 'session-question-dismiss': {
          if (!v043) return null
          const sid = typeof p.sessionId === 'string' ? p.sessionId.trim() : ''
          const reqId = typeof p.requestId === 'string' ? p.requestId.trim() : ''
          if (!sid) return invalid('sessionId required')
          const knownSession = Object.values(botSessions).includes(sid) || Boolean(team.rooms[sid])
          if (!knownSession) return { ok: false, error: { code: 'bot/not-found', message: 'Unknown session', details: {} } }
          if (!reqId) return invalid('A question id is required')
          const idx = userQuestions.items.findIndex((it) => it.id === reqId && it.sessionId === sid)
          if (idx < 0 || userQuestions.items[idx].mode === 'continued') {
            return { ok: false, error: { code: 'bot/stale', message: 'This question is no longer open', details: {} } }
          }
          userQuestions.items.splice(idx, 1)
          userQuestions.stats.dismissed.push({ sessionId: sid, requestId: reqId })
          pushLive()
          return ok({ accepted: true })
        }
        case 'add-agent': {
          if (Object.keys(team.agents).length > 0) throw new Error('The team already has a DSH Agent')
          const id = 'agent-' + ++team.seq
          const sid = 'as-' + ++team.seq
          team.agents[id] = { id, name: 'DSH Agent', sessions: [sid], createdAt: Date.now() }
          team.agentChats[sid] = []
          bump()
          return ok(team.agents[id])
        }
        case 'agent-chat': {
          const agent = team.agents[p.agentId]
          if (!agent) return { ok: false, error: { code: 'bot/not-found', message: 'Unknown DSH Agent', details: {} } }
          const sid = agent.sessions.at(-1)
          if (sid === undefined) return ok({ items: [], cursor: null })
          return ok({ sessionId: sid, items: team.agentChats[sid] ?? [], cursor: null })
        }
        case 'agent-session': {
          const agent = team.agents[p.agentId]
          if (!agent) throw new Error('Unknown DSH Agent')
          const sid = 'as-' + ++team.seq
          agent.sessions.push(sid)
          team.agentChats[sid] = []
          bump()
          return ok({ sessionId: sid })
        }
        case 'agent-archive': {
          const agent = team.agents[p.agentId]
          if (!agent) throw new Error('Unknown DSH Agent')
          if (!agent.sessions.includes(p.sessionId)) throw new Error('Session does not belong to the DSH Agent')
          agent.sessions = agent.sessions.filter((s) => s !== p.sessionId)
          bump()
          return ok(true)
        }
        case 'agent-rename': {
          const agent = team.agents[p.agentId]
          if (!agent) throw new Error('Unknown DSH Agent')
          if (!agent.sessions.includes(p.sessionId)) throw new Error('Session does not belong to the DSH Agent')
          const title = String(p.title ?? '').trim()
          if (title === '') throw new Error('A session needs a title')
          team.agentTitles[p.sessionId] = title.slice(0, 80)
          return ok(true)
        }
        case 'remove-agent': {
          if (!team.agents[p.agentId]) throw new Error('Unknown DSH Agent')
          delete team.agents[p.agentId]
          delete team.agentRunning[p.agentId]
          bump()
          return ok(view())
        }
        case 'stop-agent': {
          const was = team.agentRunning[p.agentId] !== undefined
          delete team.agentRunning[p.agentId]
          clearTimeout(agentTimers[p.agentId])
          if (was) pushLive()
          return ok(was)
        }
        case 'stage-image': {
          if (!v043) return { ok: false, error: { code: 'bot/not-found', message: 'Unknown endpoint stage-image', details: {} } }
          const mediaType = String(p.mediaType ?? '')
          if (!STAGED_TYPES.has(mediaType)) return invalid('This is not a photo DS Bot can send')
          const dec = decodeCanonicalB64(p.data, attCfg.maxImageBytes, false)
          if (dec.tooLarge) return fail('This file is too large to send')
          if (dec.invalid) return invalid('This is not a photo DS Bot can send')
          const name = p.name === undefined ? '' : sanitizeName(p.name)
          const id = 'stg-img-' + (++chatSeq)
          stagedImages.set(id, { mediaType, bytes: dec.bytes, name: name || 'photo.jpg' })
          attStats.stageImages += 1
          return ok({ id })
        }
        case 'stage-file': {
          if (!v043) return { ok: false, error: { code: 'bot/not-found', message: 'Unknown endpoint stage-file', details: {} } }
          if (!attCfg.fileUploads) return fail('File uploads are not available on this host')
          const name = sanitizeName(p.name)
          if (name === '' || typeof p.data !== 'string') return invalid('This is not a file DS Bot can send')
          const dec = decodeCanonicalB64(p.data, attCfg.maxFileBytes, true)
          if (dec.tooLarge) return fail('This file is too large to send (max 16 MB)')
          if (dec.invalid) return invalid('This is not a file DS Bot can send')
          const id = 'stg-file-' + (++chatSeq)
          stagedFiles.set(id, { name, bytes: dec.bytes })
          attStats.stageFiles += 1
          return ok({ id })
        }
        case 'file-download': {
          if (!v043) return null
          const offset = p.offset ?? 0
          if (!Number.isSafeInteger(offset) || offset < 0) return invalid('Invalid file offset')
          let stored = null
          let version = null
          if (typeof p.attachmentId === 'string') {
            stored = storedAttachments.get(p.attachmentId)
            version = p.attachmentId
          } else if (p.sessionId === 'room-1' && p.seq === 2 && (p.index ?? 0) === 0) {
            stored = storedAttachments.get('att-seed-doc')
            version = 'v-room-1-2-0'
          }
          if (!stored || offset > stored.data.length) return { ok: false, error: { code: 'bot/not-found', message: 'This file is no longer available', details: {} } }
          const part = stored.data.subarray(offset, offset + 512 * 1024)
          attStats.downloads += 1
          return ok({ name: stored.name, mime: stored.mime, bytes: part.toString('base64'), size: stored.data.length, version, nextOffset: offset + part.length, done: offset + part.length === stored.data.length })
        }
        case 'image': {
          if (!v043) return null
          const stored = storedAttachments.get(String(p.attachmentId ?? ''))
          if (!stored) return { ok: false, error: { code: 'bot/not-found', message: 'Unknown attachment', details: {} } }
          return ok({ mime: stored.mime, data: stored.data.toString('base64'), ...(p.preview ? { preview: true } : {}) })
        }
        case 'room-chat': {
          if (!v043) return null
          const roomId = String(p.roomId ?? '')
          if (!team.rooms[roomId]) return { ok: false, error: { code: 'bot/not-found', message: 'Unknown group chat', details: {} } }
          const items = roomChats[roomId] ?? []
          const tip = { boot: noticeLog.boot, sessionId: roomId, part: 0, seq: items.length, roomSeq: items.length, openCounts: {} }
          const running = liveSync.activeRooms.has(roomId)
          if (liveSync.enabled && !p.cursor && p.after && typeof p.after === 'object') {
            const a = p.after
            const matched = !liveSync.forceFull &&
              a.boot === noticeLog.boot &&
              a.sessionId === roomId &&
              a.part === 0 &&
              Number.isInteger(a.seq) && a.seq >= 0 && a.seq <= items.length
            if (matched) {
              liveSync.stats.roomInc += 1
              return ok({ roomId, items: items.slice(a.seq), incremental: true, tip, running, speaking: null })
            }
            liveSync.stats.roomFallback += 1
            return ok({ roomId, running, speaking: null, items, cursor: null, tip })
          }
          liveSync.stats.roomFull += 1
          return ok({ roomId, running, speaking: null, items, cursor: null, ...(liveSync.enabled ? { tip } : {}) })
        }
        case 'send': {
          // 1) Agent 会话（保持 12 秒回复与 stop-agent 守卫不变）
          const agent = Object.values(team.agents).find((a) => a.sessions.includes(p.sessionId))
          if (agent) {
            const chat = team.agentChats[p.sessionId]
            const seq = chat.length + 1
            chat.push({ kind: 'user', text: String(p.text ?? ''), turn: seq, seq, time: Date.now() })
            team.agentRunning[agent.id] = Date.now()
            pushLive()
            // 12 秒后回复（留出经 adb 点停止的时间）；回复后推 live（Agent 会话没有 stream/message）
            agentTimers[agent.id] = setTimeout(() => {
              if (team.agentRunning[agent.id] === undefined) return
              chat.push({ kind: 'bot', text: `收到：${p.text}`, turn: seq, seq: seq + 1, time: Date.now() })
              delete team.agentRunning[agent.id]
              pushLive()
            }, 12000)
            return ok(true)
          }
          // 2) 0.4.3 私聊或群聊带 images/files/requestId 的 send
          if (!v043) return null
          const text = String(p.text ?? '').trim()
          const imgIds = Array.isArray(p.images) ? p.images.map(String) : []
          const fileIds = Array.isArray(p.files) ? p.files.map(String) : []
          if ((text === '' && imgIds.length === 0 && fileIds.length === 0) || typeof p.sessionId !== 'string') return invalid('Nothing to send')
          if (new Set(imgIds).size !== imgIds.length || new Set(fileIds).size !== fileIds.length) return invalid('Duplicate attachment reference')
          const isRoomSend = Boolean(team.rooms[p.sessionId])
          const mode = p.mode === 'steer' || p.mode === 'queue' ? p.mode : null
          // 0.4.3 私聊忙碌时的插话/排队发送（含纯文本与附件）
          if (!isRoomSend && mode !== null) {
            const reqId = typeof p.requestId === 'string' && p.requestId.trim() !== '' ? p.requestId.trim() : null
            if (reqId && seenRequestIds.has(reqId)) {
              attStats.dedupHits += 1
              return ok(true)
            }
            if (reqId) seenRequestIds.add(reqId)
            const botId = Object.entries(botSessions).find(([, s]) => s === p.sessionId)?.[0] ?? (p.sessionId.startsWith('s-') ? p.sessionId.slice(2) : p.sessionId)
            queueSteer.stats.sends.push({ sessionId: p.sessionId, text, mode, images: imgIds.length, files: fileIds.length, requestId: reqId })
            if (mode === 'queue') {
              const content = []
              if (text !== '') content.push({ type: 'text', text })
              for (const id of imgIds) content.push({ type: 'image', attachment: { attachmentId: id } })
              for (const id of fileIds) content.push({ type: 'file', attachment: { attachmentId: id } })
              const qList = (queueSteer.sessionQueues[p.sessionId] ??= [])
              qList.push({ id: 'q-' + (++chatSeq), content, source: { kind: 'user' } })
              pushLive()
              return ok(true)
            }
            // mode === 'steer'：立即作为用户行上屏
            const list = (botChats[botId] ??= [{ kind: 'user', text: '你好', turn: 1, seq: 1 }, { kind: 'bot', text: `我是 ${team.bots[botId]?.name ?? 'Bot'}。`, turn: 1, seq: 2 }])
            const seq = ++chatSeq
            const userItem = { kind: 'user', text, turn: seq, seq, time: Date.now(), sessionId: p.sessionId }
            list.push(userItem)
            setTimeout(() => pushFeed(`event: message\ndata: ${JSON.stringify({ botId, sessionId: p.sessionId, item: userItem })}\n\n`), 40)
            pushLive()
            return ok(true)
          }
          // 私聊纯文本不走附件分支，交回 mock 主体测试长流式轮换（不污染 attStats/seenRequestIds）
          if (!isRoomSend && imgIds.length === 0 && fileIds.length === 0) return null
          const reqId = typeof p.requestId === 'string' && p.requestId.trim() !== '' ? p.requestId.trim() : null
          if (reqId && seenRequestIds.has(reqId)) {
            attStats.dedupHits += 1
            return ok(true)
          }
          const imgs = imgIds.map((id) => stagedImages.get(id))
          if (imgs.some((e) => e === undefined)) return { ok: false, error: { code: 'bot/stale', message: 'A photo did not arrive. Send it again.', details: {} } }
          const fls = fileIds.map((id) => stagedFiles.get(id))
          if (fls.some((e) => e === undefined)) return { ok: false, error: { code: 'bot/stale', message: 'A file did not arrive. Send it again.', details: {} } }
          for (const id of imgIds) stagedImages.delete(id)
          for (const id of fileIds) stagedFiles.delete(id)
          if (reqId) seenRequestIds.add(reqId)
          const imageRefs = imgs.map((img, i) => {
            const aid = 'att-img-' + (++chatSeq) + '-' + i
            storedAttachments.set(aid, { name: img.name, mime: img.mediaType, data: img.bytes })
            return { attachmentId: aid, mime: img.mediaType, name: img.name }
          })
          const fileRefs = fls.map((f, i) => {
            const aid = 'att-file-' + (++chatSeq) + '-' + i
            storedAttachments.set(aid, { name: f.name, mime: 'application/octet-stream', data: f.bytes })
            return { attachmentId: aid, name: f.name, bytes: f.bytes.length }
          })
          attStats.sends.push({ sessionId: p.sessionId, text, images: imageRefs.length, files: fileRefs.length, requestId: reqId })
          // 群聊
          if (isRoomSend) {
            const list = (roomChats[p.sessionId] ??= [])
            const seq = ++chatSeq
            const now = Date.now()
            const userItem = { id: String(seq), kind: 'user', text, turn: seq, seq, time: now, ...(imageRefs.length ? { images: imageRefs.length, imageRefs } : {}), ...(fileRefs.length ? { fileRefs } : {}) }
            list.push(userItem)
            const replySeq = ++chatSeq
            const summary = [imageRefs.length ? `${imageRefs.length} 张图` : '', fileRefs.length ? `${fileRefs.length} 个文件` : ''].filter(Boolean).join('、')
            list.push({ id: String(replySeq), kind: 'bot', botId: 'bot-1', name: '研究主管', color: 'deepseek', text: summary ? `群里已收到附件（${summary}）` : `群里已收到：${text}`, turn: seq, seq: replySeq, time: now + 50 })
            return ok(true)
          }
          const botId = p.sessionId.startsWith('s-') ? p.sessionId.slice(2) : p.sessionId
          const list = (botChats[botId] ??= [{ kind: 'user', text: '你好', turn: 1, seq: 1 }, { kind: 'bot', text: `我是 ${team.bots[botId]?.name ?? 'Bot'}。`, turn: 1, seq: 2 }])
          const seq = ++chatSeq
          const now = Date.now()
          const userItem = { kind: 'user', text, turn: seq, seq, time: now, sessionId: p.sessionId, ...(imageRefs.length ? { images: imageRefs.length, imageRefs } : {}), ...(fileRefs.length ? { fileRefs } : {}) }
          list.push(userItem)
          const replySeq = ++chatSeq
          const summary = [imageRefs.length ? `${imageRefs.length} 张图` : '', fileRefs.length ? `${fileRefs.length} 个文件` : ''].filter(Boolean).join('、')
          const botItem = { kind: 'bot', text: `已收到附件（${summary}）：${[...imageRefs.map(x => x.name), ...fileRefs.map(x => x.name)].join('、')}`, turn: seq, seq: replySeq, time: now + 80, sessionId: p.sessionId }
          list.push(botItem)
          setTimeout(() => {
            pushFeed(`event: message\ndata: ${JSON.stringify({ botId, sessionId: p.sessionId, item: userItem })}\n\n`)
            pushFeed(`event: message\ndata: ${JSON.stringify({ botId, sessionId: p.sessionId, item: botItem })}\n\n`)
          }, 80)
          return ok(true)
        }
        case 'set-prefs': {
          // 按上游 channel.js setPrefs 校验（只实现手机会发的项）；收到的参数打印出来供验收核对「只含改动项」
          console.log('[mock] set-prefs ' + JSON.stringify(p))
          const pr = team.prefs
          if (p.theme !== undefined) { if (typeof p.theme !== 'string' || !/^[a-z][\w-]{0,31}$/.test(p.theme)) return invalid('Unknown theme'); pr.theme = p.theme }
          if (p.accent !== undefined) { if (p.accent === null || p.accent === '') delete pr.accent; else if (/^#[0-9a-f]{6}$/i.test(p.accent)) pr.accent = p.accent; else return invalid('Accent must be a #rrggbb color') }
          if (p.motion !== undefined) { if (p.motion === null || p.motion === 'normal') delete pr.motion; else if (p.motion === 'quiet' || p.motion === 'lively') pr.motion = p.motion; else return invalid('Motion must be quiet, normal or lively') }
          if (p.layout !== undefined) { if (p.layout === null || p.layout === 'bubble') delete pr.layout; else if (p.layout === 'flat') pr.layout = p.layout; else return invalid('Layout must be bubble or flat') }
          if (p.width !== undefined) { if (p.width === null || p.width === 80) delete pr.width; else if (Number.isInteger(p.width) && p.width >= 50 && p.width <= 100) pr.width = p.width; else return invalid('Width must be a whole percent from 50 to 100') }
          if (p.defaultBotModel !== undefined) {
            if (p.defaultBotModel === null || p.defaultBotModel === '') delete pr.defaultBotModel
            else if (engine(p.defaultBotModel) !== 'model') return invalid('A local agent cannot be the default model: a new Bot chooses to run on one when it is created')
            else if (!providers.catalog().some((m) => m.ref === p.defaultBotModel)) return invalid('Unknown model')
            else pr.defaultBotModel = p.defaultBotModel
          }
          if (p.approvalModel !== undefined) {
            if (p.approvalModel === null || p.approvalModel === '') delete pr.approvalModel
            else if (typeof p.approvalModel !== 'string') return invalid('Choose an approval model')
            else if (engine(p.approvalModel) !== 'model') return invalid('Choose a model API for approval review')
            else if (!providers.catalog().some((m) => m.ref === p.approvalModel)) return invalid('Unknown model')
            else pr.approvalModel = p.approvalModel
          }
          if (p.enterToSend !== undefined) { if (p.enterToSend === false) pr.enterToSend = false; else if (p.enterToSend === true || p.enterToSend === null) delete pr.enterToSend }
          if (p.backgroundAfterSec !== undefined) {
            const s = p.backgroundAfterSec
            if (s === null) delete pr.backgroundAfterSec
            else if (Number.isInteger(s) && s >= 0 && s <= 600) pr.backgroundAfterSec = s
            else return invalid('The background wait is 0 to 600 seconds')
          }
          if (p.memoryAutoRecall !== undefined) {
            if (p.memoryAutoRecall === false) pr.memoryAutoRecall = false
            else delete pr.memoryAutoRecall
          }
          if (p.memoryLimits !== undefined) {
            const scopes = new Set(['group', 'bot', 'team'])
            const sizes = Object.entries(p.memoryLimits ?? {}).filter(([k, v]) => scopes.has(k) && Number.isInteger(v) && v >= 1000 && v <= 200000)
            if (sizes.length === 0) delete pr.memoryLimits
            else pr.memoryLimits = { ...pr.memoryLimits, ...Object.fromEntries(sizes) }
          }
          // 外观键（dsbot043-appearance）：themes/appearance 经 appearance 模块按上游 applyPrefs 校验（非法回 bot/invalid）
          try {
            appearance.applyPrefs(p)
          } catch (error) {
            return error.code ? { ok: false, error: { code: error.code, message: error.message, details: {} } } : invalid(error.message)
          }
          bump()
          return ok({ ...pr })
        }
        case 'efforts':
          return ok(EFFORTS[p.ref] ?? { efforts: [] })
        case 'chat': {
          const bid = String(p.botId ?? '')
          const bot = team.bots[bid]
          if (!bot) return { ok: false, error: { code: 'bot/not-found', message: 'Unknown Bot', details: {} } }
          const curSid = botSessions[bid] ?? ('s-' + bid)
          if (bot.sessionMissing === curSid) return fail('This session is no longer available')
          const items = botChats[bid] ?? [{ kind: 'user', text: '你好', turn: 1, seq: 1 }, { kind: 'bot', text: `我是 ${bot.name}。`, turn: 1, seq: 2 }]
          return ok({ sessionId: curSid, items })
        }
        case 'new-part': {
          if (!recCfg.enabled) return { ok: false, error: { code: 'bot/not-found', message: 'Unknown endpoint new-part', details: {} } }
          if (recCfg.readOnly) return fail('DS Bot is read-only in this window')
          const bid = String(p.botId ?? '')
          const bot = team.bots[bid]
          if (!bot) return fail('Unknown Bot')
          const curSid = botSessions[bid] ?? ('s-' + bid)
          const targetSid = typeof p.sessionId === 'string' && p.sessionId.trim() !== '' ? p.sessionId.trim() : curSid
          if (targetSid !== curSid) return fail('Unknown conversation part')
          const hasOverflow = bot.failures?.[targetSid]?.code === 'CONTEXT_WINDOW_EXCEEDED' || bot.blocked?.code === 'CONTEXT_WINDOW_EXCEEDED'
          if (!hasOverflow) return fail('This conversation does not need an overflow recovery switch')
          ;(botParts[bid] ??= []).push(curSid)
          const freshId = curSid + '-p' + (++chatSeq)
          botSessions[bid] = freshId
          delete bot.failures
          if (bot.blocked?.code === 'CONTEXT_WINDOW_EXCEEDED') delete bot.blocked
          botChats[bid] = [{ kind: 'bot', text: '已切换到新的一段，可继续对话。', turn: 1, seq: ++chatSeq, sessionId: freshId }]
          recStats.newParts += 1
          bump()
          return ok({ sessionId: freshId })
        }
        case 'bot-new-part': {
          const bid = String(p.botId ?? '')
          const bot = team.bots[bid]
          if (!bot) return { ok: false, error: { code: 'bot/not-found', message: 'Unknown Bot', details: {} } }
          const curSid = botSessions[bid] ?? ('s-' + bid)
          ;(botParts[bid] ??= []).push(curSid)
          const freshId = 's-' + bid + '-legacy-' + (++chatSeq)
          botSessions[bid] = freshId
          botChats[bid] = [{ kind: 'bot', text: '旧版接口已新开分段。', turn: 1, seq: ++chatSeq, sessionId: freshId }]
          recStats.legacyNewParts += 1
          bump()
          return ok({ sessionId: freshId })
        }
        case 'recover-session': {
          if (!recCfg.enabled) return { ok: false, error: { code: 'bot/not-found', message: 'Unknown endpoint recover-session', details: {} } }
          if (recCfg.readOnly) return { ok: false, error: { code: 'bot/read-only', message: 'DS Bot is read-only in this window', details: {} } }
          const bid = String(p.botId ?? '')
          const bot = team.bots[bid]
          if (!bot) return { ok: false, error: { code: 'bot/not-found', message: 'Unknown Bot', details: {} } }
          const curSid = botSessions[bid] ?? ('s-' + bid)
          recStats.recovers += 1
          if (bot.sessionMissing === curSid) {
            const freshId = 's-' + bid + '-rec-' + (++chatSeq)
            botSessions[bid] = freshId
            delete bot.sessionMissing
            delete bot.failures
            botChats[bid] = [{ kind: 'bot', text: '会话已找回，可以继续聊天了。', turn: 1, seq: ++chatSeq, sessionId: freshId }]
            bump()
            return ok({ sessionId: freshId, recovered: true })
          }
          delete bot.sessionMissing
          bump()
          return ok({ sessionId: curSid, recovered: false })
        }
        case 'create-bot': { const b = createBot(p); bump(); return ok(b) }
        case 'update-bot': { const b = updateBot(p); bump(); return ok(b) }
        case 'duplicate-bot': {
          const src = team.bots[p.id]
          if (!src) throw new Error('Unknown Bot')
          if (src.private) throw new Error(`${src.name} is private, so it cannot be copied`)
          let name = `${src.name} copy`
          for (let i = 2; nameTaken(name); i++) name = `${src.name} copy ${i}`
          const b = createBot({ ...src, name })
          bump()
          return ok(b)
        }
        case 'delete-bot': {
          const bot = team.bots[p.id]
          if (!bot) throw new Error('Unknown Bot')
          if (team.mainBotIds.includes(bot.id)) throw new Error('A Main Bot cannot be deleted; remove its Main Bot role first')
          if (bot.private) team.privateArchives.push({ id: bot.id, name: bot.name, ...(bot.workDir ? { workDir: bot.workDir } : {}) })
          delete team.bots[bot.id]
          for (const r of Object.values(team.rooms)) r.members = r.members.filter((m) => m !== bot.id)
          bump()
          return ok(view())
        }
        case 'private-release': {
          if (!team.privateArchives.some((a) => a.id === p.id)) throw new Error('Nothing kept closed for this Bot')
          team.privateArchives = team.privateArchives.filter((a) => a.id !== p.id)
          bump()
          return ok(view())
        }
        case 'set-main': {
          const bot = team.bots[p.id]
          if (!bot) throw new Error('Unknown Bot')
          const others = team.mainBotIds.filter((x) => x !== bot.id)
          if (p.main !== false) {
            if (bot.private) throw new Error(`${bot.name} is private, so it cannot be a Main Bot`)
            team.mainBotIds = team.mainBotIds.includes(bot.id) ? team.mainBotIds : [...others, bot.id]
            delete bot.hidden
          } else if (team.mainBotIds.includes(bot.id)) {
            if (others.length === 0) throw new Error('The team needs at least one Main Bot')
            team.mainBotIds = others
          }
          if (team.mainBotIds[0] && team.bots[team.mainBotIds[0]]) delete team.bots[team.mainBotIds[0]].sectionId
          bump()
          return ok(view())
        }
        case 'set-flags': {
          const entry = team.bots[p.id] ?? team.rooms[p.id] ?? team.agents[p.id]
          if (!entry) throw new Error('Unknown conversation')
          if (typeof p.pinned === 'boolean') entry.pinned = p.pinned
          if (typeof p.hidden === 'boolean') entry.hidden = p.hidden
          if (p.sectionId !== undefined) {
            if (p.sectionId === null || p.sectionId === '' || p.id === team.mainBotIds[0]) delete entry.sectionId
            else if (typeof p.sectionId === 'string' && team.sections.some((s) => s.id === p.sectionId)) entry.sectionId = p.sectionId
            else throw new Error('Unknown section')
          }
          bump()
          return ok(entry)
        }
        // 团队侧栏分组（dsbot-sidebar-sections，ds-bot 0.3.10 roster.js saveSection/reorderSections/deleteSection 形态）
        case 'section-save': {
          const color = p.color
          if (color !== undefined && color !== null && color !== '' && !SECTION_COLORS.includes(color)) {
            throw new Error('Unknown section color')
          }
          let sec
          if (p.id !== undefined && p.id !== null && p.id !== '') {
            sec = team.sections.find((entry) => entry.id === p.id)
            if (!sec) throw new Error('Unknown section')
            if (p.name !== undefined) sec.name = cleanSectionName(p.name, sec.id)
            if (typeof p.collapsed === 'boolean') {
              if (p.collapsed) sec.collapsed = true
              else delete sec.collapsed
            }
            if (color !== undefined) {
              if (color === null || color === '') delete sec.color
              else sec.color = color
            }
          } else {
            const clean = p.name !== undefined && String(p.name).trim() !== '' ? cleanSectionName(p.name) : freshSectionName()
            sec = {
              id: 'sec-' + ++team.seq,
              name: clean,
              ...(p.collapsed === true ? { collapsed: true } : {}),
              ...(SECTION_COLORS.includes(color) ? { color } : {}),
            }
            team.sections.push(sec)
          }
          const entryOf = (entryId) => (entryId === team.mainBotIds[0] ? undefined : team.bots[entryId] ?? team.rooms[entryId] ?? team.agents[entryId])
          const allEntries = [...Object.values(team.bots), ...Object.values(team.rooms), ...Object.values(team.agents)]
          if (Array.isArray(p.items)) {
            const keep = new Set(p.items)
            for (const entry of allEntries) {
              if (entry.sectionId === sec.id && !keep.has(entry.id)) delete entry.sectionId
            }
            for (const itemId of keep) {
              const entry = entryOf(itemId)
              if (entry !== undefined) entry.sectionId = sec.id
            }
          }
          for (const itemId of p.add ?? []) {
            const entry = entryOf(itemId)
            if (entry !== undefined) entry.sectionId = sec.id
          }
          for (const itemId of p.remove ?? []) {
            const entry = entryOf(itemId)
            if (entry !== undefined && entry.sectionId === sec.id) delete entry.sectionId
          }
          bump()
          return ok(sec)
        }
        case 'section-order': {
          if (!Array.isArray(p.ids)) throw new Error('Section order must be an array of section ids')
          const byId = new Map(team.sections.map((sec) => [sec.id, sec]))
          const next = []
          for (const id of p.ids) {
            const sec = byId.get(id)
            if (sec !== undefined) {
              next.push(sec)
              byId.delete(id)
            }
          }
          for (const sec of byId.values()) next.push(sec)
          team.sections = next
          bump()
          return ok(view())
        }
        case 'section-delete': {
          if (!team.sections.some((sec) => sec.id === p.id)) throw new Error('Unknown section')
          team.sections = team.sections.filter((sec) => sec.id !== p.id)
          for (const entry of [...Object.values(team.bots), ...Object.values(team.rooms), ...Object.values(team.agents)]) {
            if (entry.sectionId === p.id) delete entry.sectionId
          }
          bump()
          return ok(view())
        }
        case 'folders':
          return ok({ team: teamDir, picker: 'browse', folders: [...new Set([...Object.values(team.bots), ...Object.values(team.rooms)].map((e) => e.workDir).filter((p) => p && DIRS.has(p)))].map((path) => ({ path, title: nameOf(path) })) })
        case 'folder-list': {
          const path = (typeof p.path === 'string' && p.path !== '' ? expand(p.path) : '/home/user').replace(/\/+$/, '') || '/'
          if (!DIRS.has(path)) throw new Error(`cannot list ${path}: ENOENT: no such file or directory, opendir '${path}'`)
          const crumbs = []
          for (let at = path; ; at = parentOf(at)) { crumbs.unshift({ name: nameOf(at), path: at, hidden: nameOf(at).startsWith('.') }); if (at === '/') break }
          const entries = [...DIRS].filter((d) => d !== path && parentOf(d) === path).sort().map((d) => ({ name: nameOf(d), path: d, hidden: nameOf(d).startsWith('.') }))
          // /home/user/big 模拟目录太多被截断
          return ok({ path, home: '/home/user', crumbs, entries: path === '/home/user/big' ? entries.slice(0, 3) : entries, truncated: path === '/home/user/big' })
        }
        case 'team-workspace': {
          const text = String(p.path ?? '').trim()
          const path = expand(text).replace(/\/+$/, '') || '/'
          if (!path.startsWith('/')) throw new Error(`Give the full path of the folder, not ${text}`)
          if (within(DATA, path) || (within(path, DATA) && path !== '/home/user/.dsh/ds-bot/workspace')) throw new Error(`${text} holds DeepSeek Harness data, so it cannot be the team workspace`)
          DIRS.add(path)
          teamDir = path
          bump()
          return ok({ team: path })
        }
        // 群管理（dsbot-group-manage，ds-bot 0.3.10 roster.js planRoomChange/updateRoom/createRoom/deleteRoom 形态）
        case 'update-room': {
          const room = team.rooms[p.id]
          if (!room) throw new Error('Unknown group chat')
          // 先完整校验（上游 planRoomChange），失败时什么都不改
          let members = Array.isArray(p.members) ? [...new Set(p.members)] : [...room.members]
          for (const m of p.add ?? []) if (!members.includes(m)) members.push(m)
          members = members.filter((m) => !(p.remove ?? []).includes(m) && team.bots[m])
          // 与仍存在的成员比较（上游 room.members.filter(liveBot)）：被删 Bot 留下的单人群仍可改其他设置
          const current = room.members.filter((m) => team.bots[m])
          if (members.length !== current.length || members.some((m) => !current.includes(m))) checkMembers(members)
          let admin = room.admin ?? null
          if (p.admin !== undefined) {
            admin = p.admin || null
            if (admin !== null && !members.includes(admin)) throw new Error(`${team.bots[admin]?.name ?? 'That Bot'} must be a member to be the admin`)
          }
          if (admin !== null && !members.includes(admin)) admin = null
          if (p.mode !== undefined && !ROOM_MODES.includes(p.mode)) throw new Error(`Reply mode must be one of ${ROOM_MODES.join(', ')}`)
          const notice = p.notice === undefined ? undefined : cleanNotice(p.notice)
          const name = p.name === undefined ? undefined : cleanRoomName(p.name, room.id)
          if (p.permission !== undefined && p.permission !== null && p.permission !== '' && !PRESETS.includes(p.permission)) throw new Error(`Unknown permission preset ${p.permission}`)
          const wd = p.workDir === undefined ? undefined : cleanWorkDir(p.workDir)
          room.members = members
          room.admin = admin
          if (p.mode !== undefined) room.mode = p.mode
          if (notice !== undefined) room.notice = notice
          if (name !== undefined) { if (name) { room.name = name; room.named = true } else delete room.named }
          if (!room.named) room.name = autoRoomName(members)
          if (p.permission !== undefined) { if (p.permission) room.permission = p.permission; else delete room.permission }
          if (p.workDir !== undefined) { if (wd) room.workDir = wd; else delete room.workDir }
          // 群头像（0.4.3 room-avatars；roster.js 不做深校验，仅按 image 有无设置/清除）
          if (v043 && p.avatar !== undefined) { if (p.avatar === null) delete room.avatar; else room.avatar = { image: String(p.avatar?.image ?? '') } }
          bump()
          return ok({ room: view().rooms.find((r) => r.id === room.id), changes: [] })
        }
        case 'create-room': {
          const members = [...new Set(Array.isArray(p.members) ? p.members : [])].filter((m) => team.bots[m])
          checkMembers(members)
          const custom = cleanRoomName(p.name ?? '')
          // 上游 channel 只在 admin 为字符串时转发；mode 与 notice 不转发（新群为 admin 模式、空公告）
          const admin = typeof p.admin === 'string' ? p.admin : members.find((m) => team.mainBotIds.includes(m)) ?? null
          if (admin !== null && !members.includes(admin)) throw new Error('The admin must be a member of the group')
          const id = 'room-' + ++team.seq
          team.rooms[id] = { id, name: custom || autoRoomName(members), ...(custom ? { named: true } : {}), members, admin, mode: 'admin', notice: '', greeted: p.greet === true }
          bump()
          return ok(team.rooms[id])
        }
        case 'delete-room': {
          if (!team.rooms[p.id]) throw new Error('Unknown group chat')
          delete team.rooms[p.id]
          bump()
          return ok(view())
        }
        // 头像库（dsbot-avatars，ds-bot 0.3.10 avatar-library.js / avatar.js 形态）：按字节 sha256 去重，单张上限 119982 字节
        case 'avatar-library': {
          const ordered = [...library].sort((a, b) => b.createdAt - a.createdAt)
          const start = Math.max(0, Math.floor(Number(p.offset)) || 0)
          const count = Math.min(48, Math.max(1, Math.floor(Number(p.limit)) || 48))
          const page = ordered.slice(start, start + count)
          return ok({ items: page, total: ordered.length, next: start + page.length })
        }
        case 'avatar-import': {
          const result = { imported: [], duplicates: [], failed: [] }
          for (const item of Array.isArray(p.items) ? p.items : []) {
            const name = String(item?.name ?? '').trim().slice(0, 120)
            const m = /^data:(image\/(png|jpeg|webp|gif));base64,([A-Za-z0-9+/=]+)$/.exec(String(item?.image ?? ''))
            // 上游按魔数判定格式（avatar-library-endpoints-0310）：字符集合法但字节不是所声明图片的同样拒绝
            const magic = (buf) => buf.length > 12 && (
              (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) ||
              (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) ||
              (buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 && buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50) ||
              (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46)
            )
            const pre = m ? Buffer.from(m[3].slice(0, 32), 'base64') : Buffer.alloc(0)
            if (!m || !magic(pre)) { result.failed.push({ name, message: 'The avatar data URL must hold a PNG, JPEG, WebP, or GIF image.' }); continue }
            const bytes = Buffer.from(m[3], 'base64')
            if (bytes.length > 119982) { result.failed.push({ name, message: `The avatar image is too large: ${bytes.length} bytes, and the limit is 119982 bytes (about 120 KB).` }); continue }
            const id = createHash('sha256').update(bytes).digest('hex')
            const known = library.find((e) => e.id === id)
            if (known) { result.duplicates.push({ id, name: known.name }); continue }
            const entry = { id, name: name || 'photo', mime: m[1], bytes: bytes.length, createdAt: Date.now() + library.length, image: item.image }
            library.push(entry)
            result.imported.push({ id, name: entry.name, mime: entry.mime, bytes: entry.bytes, createdAt: entry.createdAt })
          }
          return ok(result)
        }
        case 'avatar-delete': {
          const at = library.findIndex((e) => e.id === p.id)
          if (at === -1) return ok(false)
          library.splice(at, 1)
          return ok(true)
        }
        // Bot 浏览器（dsbot-bot-browser，ds-bot 0.3.10 channel.js / browser.js / browser/session.js 形态）
        case 'browser-frame': {
          browser.frameCalls += 1
          if (browser.mode === 'off') return { ok: false, error: { code: 'bot/browser-off', message: 'Bot browsers are off on this host', details: {} } }
          const page = browser.openBots[String(p.botId ?? '')]
          if (!page) return { ok: false, error: { code: 'bot/not-found', message: 'This Bot has no open browser', details: {} } }
          browser.frameSeq += 1
          const rgb = [(page.rgb[0] + browser.frameSeq * 17) % 256, page.rgb[1], page.rgb[2]]
          const png = makeMockPng(160, 100, rgb)
          return ok({ mime: 'image/png', data: png.toString('base64'), url: page.url, title: `${page.title} #${browser.frameSeq}` })
        }
        case 'browser-takeover': {
          if (browser.mode !== 'desktop') return { ok: false, error: { code: 'bot/browser-off', message: 'Bot browsers are off on this host', details: {} } }
          const botId = String(p.botId ?? '')
          if (!team.bots[botId]) return { ok: false, error: { code: 'bot/not-found', message: 'Unknown Bot', details: {} } }
          const asked = browser.holds[botId]
          browser.holds[botId] = asked?.callId !== undefined
            ? { by: 'user', reason: asked.reason, note: asked.note, callId: asked.callId, ...(asked.sessionId !== undefined ? { sessionId: asked.sessionId } : {}) }
            : { by: 'user', reason: 'takeover', note: 'The user is controlling this browser.' }
          pushLive()
          return ok(true)
        }
        case 'browser-give-back': {
          if (browser.mode !== 'desktop') return { ok: false, error: { code: 'bot/browser-off', message: 'Bot browsers are off on this host', details: {} } }
          const botId = String(p.botId ?? '')
          if (!team.bots[botId]) return { ok: false, error: { code: 'bot/not-found', message: 'Unknown Bot', details: {} } }
          if (p.outcome !== undefined && !['done', 'skip', 'returned'].includes(p.outcome)) return invalid('Nothing to send')
          const hold = browser.holds[botId] ?? null
          if (hold === null) return { ok: false, error: { code: 'bot/forbidden', message: 'This browser is not held', details: {} } }
          if (p.callId !== undefined && p.callId !== hold.callId) return { ok: false, error: { code: 'bot/stale', message: 'This handoff is no longer open', details: {} } }
          browser.lastGiveBack = { botId, hasOutcome: p.outcome !== undefined, outcome: p.outcome ?? null, hasCallId: p.callId !== undefined }
          delete browser.holds[botId]
          pushLive()
          return ok(true)
        }
        case 'browser-stop': {
          const botId = String(p.botId ?? '')
          if (!team.bots[botId]) return { ok: false, error: { code: 'bot/not-found', message: 'Unknown Bot', details: {} } }
          browser.stopCalls += 1
          if (browser.mode === 'desktop') {
            browser.holds[botId] = { by: 'user', reason: 'stopped', note: 'The user is controlling this browser.' }
          }
          pushLive()
          return ok(true)
        }
        // 能力（dsbot-capabilities）：上游 capabilities.js capabilityEndpoint（界面调用 ui:true）
        case 'capability-save': {
          caps.calls.push({ endpoint, name: p.name, kind: p.kind })
          const name = String(p.name ?? '').trim()
          if (name.length > 32 || !CAP_NAME.test(name) || name === 'github' || name === 'mail') throw new Error('Use a capability name with lowercase letters, digits, and single hyphens; connector names are reserved.')
          if (!['mcp', 'skill', 'pack'].includes(p.kind)) throw new Error('Choose an MCP server, skill, or pack.')
          const previous = caps.items[name]
          if (previous && previous.kind !== p.kind) throw new Error('A capability cannot change its kind. Delete it and save a new one.')
          const now = Date.now()
          const item = { name, kind: p.kind, description: String(p.description ?? '').trim().slice(0, 2000), createdBy: previous?.createdBy ?? null, createdAt: previous?.createdAt ?? now, updatedAt: now }
          const strings = (v) => { if (v === undefined) return []; if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw new Error('Arguments must be a list of text values.'); return [...v] }
          const map = (v, label) => { if (v === undefined) return {}; if (v === null || typeof v !== 'object' || Array.isArray(v) || Object.values(v).some((x) => typeof x !== 'string')) throw new Error(`${label} must contain text values.`); return { ...v } }
          if (p.kind === 'mcp') {
            if (p.transport === 'streamable-http') {
              const url = String(p.url ?? '').trim()
              try { const u = new URL(url); if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error() } catch { throw new Error('Enter a valid HTTP or HTTPS URL.') }
              Object.assign(item, { transport: 'streamable-http', url, headers: map(p.headers, 'Headers'), approved: true })
            } else {
              const command = String(p.command ?? '').trim()
              if (command === '') throw new Error('Enter a command for the MCP server.')
              Object.assign(item, { transport: 'stdio', command, args: strings(p.args), env: map(p.env, 'Environment variables'), approved: true })
            }
          } else if (p.kind === 'skill') {
            item.content = String(p.content ?? '').trim()
          } else {
            const names = [...new Set(strings(p.items))]
            for (const child of names) if (!caps.items[child] || !['mcp', 'skill'].includes(caps.items[child].kind)) throw new Error(`Packs can include only saved MCP servers and skills. ${child} is not one.`)
            item.items = names
          }
          caps.items[name] = item
          bump()
          return ok(item)
        }
        case 'capability-delete': {
          caps.calls.push({ endpoint, name: p.name })
          const item = caps.items[String(p.name ?? '')]
          if (!item) throw new Error(`No capability named ${p.name}.`)
          delete caps.items[item.name]
          for (const pack of Object.values(caps.items)) if (pack.kind === 'pack') pack.items = (pack.items ?? []).filter((c) => c !== item.name)
          for (const bot of Object.values(team.bots)) {
            bot.capabilities = (bot.capabilities ?? []).filter((n) => n !== item.name)
            bot.packs = (bot.packs ?? []).filter((n) => n !== item.name)
          }
          bump()
          return ok(true)
        }
        case 'capability-approve': {
          caps.calls.push({ endpoint, name: p.name })
          const item = caps.items[String(p.name ?? '')]
          if (!item || item.kind !== 'mcp' || item.transport !== 'stdio') throw new Error(`No unapproved stdio MCP named ${p.name}.`)
          item.approved = true
          item.updatedAt = Date.now()
          bump()
          return ok(item)
        }
        case 'bot-capability': {
          caps.calls.push({ endpoint, botId: p.botId, name: p.name, attached: p.attached, mode: p.mode })
          const bot = team.bots[String(p.botId ?? '')]
          if (!bot) throw new Error('Unknown Bot')
          const name = String(p.name ?? '')
          if (!caps.items[name]) throw new Error(`No capability named ${name}.`)
          const mode = p.mode ?? 'always'
          if (!['always', 'catalog'].includes(mode)) throw new Error('Capability mode must be always or catalog.')
          bot.capabilities = (bot.capabilities ?? []).filter((n) => n !== name)
          bot.packs = (bot.packs ?? []).filter((n) => n !== name)
          if (p.attached === true) bot[mode === 'catalog' ? 'packs' : 'capabilities'].push(name)
          bump()
          return ok(bot.capabilities)
        }
        default:
          return null
      }
    } catch (error) {
      // 端点自带错误码（如 speech-transcribe 注入的 bot/unavailable）原样保留，其余按 bot/refused
      return error.code ? { ok: false, error: { code: error.code, message: error.message, details: {} } } : fail(error.message)
    }
  }

  // /mock/capabilities：?library=0|1 切换 state 是否带能力库（旧版远端）；?resetCalls=1 清空调用记录；返回能力库与调用记录
  function setCapabilities(params) {
    const lib = params.get('library')
    if (lib === '0' || lib === '1') { caps.enabled = lib === '1'; bump(); pushLive() }
    if (params.get('resetCalls') === '1') caps.calls = []
    return { enabled: caps.enabled, items: capLibraryView(), bots: Object.fromEntries(Object.values(team.bots).map((b) => [b.id, { capabilities: b.capabilities ?? [], packs: b.packs ?? [] }])), statuses: capabilityStatuses(), calls: caps.calls }
  }

  function setBrowser(params) {
    const mode = params.get('mode')
    if (mode === 'off' || mode === 'web' || mode === 'desktop') {
      browser.mode = mode
      if (mode !== 'desktop') browser.holds = {}
    }
    const botId = params.get('bot') ?? 'bot-1'
    const open = params.get('open')
    if (open === '1') {
      browser.openBots[botId] = {
        url: params.get('url') ?? 'https://example.com/dashboard',
        title: params.get('title') ?? 'Example Dashboard',
        rgb: [40, 120, 220],
      }
    } else if (open === '0') {
      delete browser.openBots[botId]
    }
    const handoff = params.get('handoff')
    if (handoff === '1') {
      browser.holds[botId] = { by: 'bot', reason: 'login', note: '请登录测试后台', callId: 'handoff-1', sessionId: 's-' + botId }
    } else if (handoff === '0') {
      delete browser.holds[botId]
    }
    if (params.get('resetStats') === '1') {
      browser.frameCalls = 0
      browser.stopCalls = 0
      browser.lastGiveBack = null
    }
    bump()
    pushLive()
    return {
      mode: browser.mode,
      openBots: Object.keys(browser.openBots),
      holds: browser.holds,
      frameCalls: browser.frameCalls,
      frameSeq: browser.frameSeq,
      stopCalls: browser.stopCalls,
      lastGiveBack: browser.lastGiveBack,
    }
  }

  function setApprovals(params) {
    const promote = params.get('promote')
    if (promote) {
      const target = team.approvals.find((a) => a.id === promote)
      if (target) {
        target.review = {
          status: 'manual',
          reason: params.get('reason') ?? 'The action or its context is not completely known, so it needs your review.',
          reasonCode: params.get('reasonCode') ?? 'evidence-incomplete',
          model: target.review?.model ?? 'deepseek/v4',
        }
        pushLive()
      }
    }
    const mode = params.get('mode')
    if (mode === 'clear') {
      team.approvals = []
      pushLive()
    } else if (mode === 'reset' && v043) {
      team.approvals = [
        { id: 'ap-reviewing', sessionId: 's-bot-2', botId: 'bot-2', tool: 'bash', reason: 'npm run build', at: Date.now() - 15_000, answerable: true, review: { status: 'reviewing', model: 'deepseek/v4' } },
        { id: 'ap-manual', sessionId: 's-bot-1', botId: 'bot-1', tool: 'bash', reason: 'rm -rf dist/', at: Date.now() - 45_000, answerable: true, review: { status: 'manual', reason: 'This is a high-risk action without enough trusted user authorization.', reasonCode: 'authorization-insufficient', model: 'deepseek/v4' } },
        { id: 'ap-plain', sessionId: 's-bot-3', botId: 'bot-3', tool: 'write', reason: 'Update README.md', at: Date.now() - 30_000, answerable: true },
      ]
      pushLive()
    }
    return { approvals: team.approvals, approvalReviews: team.approvalReviews, approvalModel: team.prefs.approvalModel ?? null }
  }

  function setAttachments(params) {
    if (params.get('imageLimits') === '0') attCfg.enabled = false
    if (params.get('imageLimits') === '1') attCfg.enabled = true
    if (params.get('noFileUploads') === '1') attCfg.fileUploads = false
    if (params.get('noFileUploads') === '0') attCfg.fileUploads = true
    const maxImg = Number(params.get('maxImageBytes'))
    if (Number.isFinite(maxImg) && maxImg > 0) attCfg.maxImageBytes = maxImg
    const maxFile = Number(params.get('maxFileBytes'))
    if (Number.isFinite(maxFile) && maxFile > 0) attCfg.maxFileBytes = maxFile
    const maxBatch = Number(params.get('maxBatchBytes'))
    if (Number.isFinite(maxBatch) && maxBatch > 0) attCfg.maxBatchBytes = maxBatch
    if (params.get('clearStaged') === '1') { stagedImages.clear(); stagedFiles.clear() }
    if (params.get('reset') === '1') {
      attCfg.enabled = v043
      attCfg.fileUploads = true
      attCfg.maxImageBytes = 16 * 1024 * 1024
      attCfg.maxFileBytes = 16 * 1024 * 1024
      attCfg.maxBatchBytes = 64 * 1024 * 1024
      stagedImages.clear()
      stagedFiles.clear()
    }
    bump()
    return { cfg: attCfg, stats: attStats, stagedImages: stagedImages.size, stagedFiles: stagedFiles.size }
  }

  function setRecovery(params) {
    if (params.get('noEndpoints') === '1') recCfg.enabled = false
    if (params.get('noEndpoints') === '0') recCfg.enabled = true
    if (params.get('readOnly') === '1') recCfg.readOnly = true
    if (params.get('readOnly') === '0') recCfg.readOnly = false
    const ov = params.get('overflow')
    if (ov === 'clear') {
      for (const b of Object.values(team.bots)) delete b.failures
    } else if (ov && team.bots[ov]) {
      const sid = botSessions[ov] ?? ('s-' + ov)
      team.bots[ov].failures = { [sid]: { turn: 2, code: 'CONTEXT_WINDOW_EXCEEDED', message: 'Context window exceeded', provider: 'deepseek-official', at: Date.now() } }
    }
    const ms = params.get('missing')
    if (ms === 'clear') {
      for (const b of Object.values(team.bots)) delete b.sessionMissing
    } else if (ms && team.bots[ms]) {
      team.bots[ms].sessionMissing = botSessions[ms] ?? ('s-' + ms)
    }
    if (params.get('reset') === '1') {
      recCfg.enabled = v043
      recCfg.readOnly = false
      for (const b of Object.values(team.bots)) {
        delete b.failures
        delete b.sessionMissing
        botSessions[b.id] = 's-' + b.id
        delete botParts[b.id]
      }
    }
    bump()
    return { cfg: recCfg, stats: recStats, sessions: botSessions }
  }

  function setInbox(params) {
    if (params.get('enabled') === '0') inboxCfg.enabled = false
    if (params.get('enabled') === '1') inboxCfg.enabled = true
    const seed = params.get('seed')
    if (seed === 'all') {
      inboxCfg.enabled = true
      inboxCfg.extraItems = seedInboxItems()
      pushLive()
    } else if (seed === 'clear') {
      team.approvals = []
      inboxCfg.extraItems = []
      pushLive()
    } else if (seed === 'reset') {
      inboxCfg.enabled = v043
      inboxCfg.extraItems = []
      if (v043) {
        team.approvals = [
          { id: 'ap-reviewing', sessionId: 's-bot-2', botId: 'bot-2', tool: 'bash', reason: 'npm run build', at: Date.now() - 15_000, answerable: true, review: { status: 'reviewing', model: 'deepseek/v4' } },
          { id: 'ap-manual', sessionId: 's-bot-1', botId: 'bot-1', tool: 'bash', reason: 'rm -rf dist/', at: Date.now() - 45_000, answerable: true, review: { status: 'manual', reason: 'This is a high-risk action without enough trusted user authorization.', reasonCode: 'authorization-insufficient', model: 'deepseek/v4' } },
          { id: 'ap-plain', sessionId: 's-bot-3', botId: 'bot-3', tool: 'write', reason: 'Update README.md', at: Date.now() - 30_000, answerable: true },
        ]
      }
      pushLive()
    }
    const kind = params.get('notice')
    let emitted = null
    if (kind) {
      const groupOnly = params.get('groupOnly') === '1'
      const roomId = params.get('roomId') || (groupOnly ? 'room-1' : null)
      const botId = groupOnly ? null : (params.get('botId') || 'bot-2')
      const room = roomId ? team.rooms[roomId] : null
      const bot = botId ? team.bots[botId] : null
      emitted = {
        seq: ++noticeLog.seq,
        time: Date.now(),
        ...(botId ? { botId } : {}),
        ...(roomId ? { roomId } : {}),
        name: groupOnly ? (room?.name ?? '项目群') : (bot?.name ?? '运维值班'),
        ...(room ? { title: room.name } : {}),
        kind,
        text: params.get('text') ?? `测试提醒 ${kind}`,
      }
      noticeLog.list.push(emitted)
      if (noticeLog.list.length > 64) noticeLog.list.shift()
      pushFeed(`event: notice\ndata: ${JSON.stringify(emitted)}\n\n`)
    }
    if (params.has('enabled')) bump()
    return { enabled: inboxCfg.enabled, inbox: inboxCfg.enabled ? inboxView() : null, noticeSeq: noticeLog.seq, emitted }
  }

  function setLiveSync(params) {
    if (params.get('enabled') === '0') { liveSync.enabled = false; bump() }
    if (params.get('enabled') === '1') { liveSync.enabled = true; bump() }
    if (params.get('forceFull') === '1') liveSync.forceFull = true
    if (params.get('forceFull') === '0') liveSync.forceFull = false
    const bt = params.get('botTail')
    if (bt && team.bots[bt]) {
      const lastAt = Number(params.get('lastAt')) || Date.now()
      const preview = params.get('preview') ?? '增量更新预览'
      const latestTurn = params.has('latestTurn') ? Number(params.get('latestTurn')) : undefined
      liveSync.botTails[bt] = {
        lastAt,
        lastBotAt: lastAt,
        preview,
        ...(Number.isInteger(latestTurn) ? { latestTurn } : {}),
      }
      pushLive()
    }
    const ar = params.get('activeRoom')
    if (ar && team.rooms[ar]) {
      if (params.get('active') === '0') liveSync.activeRooms.delete(ar)
      else liveSync.activeRooms.add(ar)
      pushLive()
    }
    const rm = params.get('roomMsg')
    let appended = null
    if (rm && team.rooms[rm]) {
      if (!roomChats[rm]) roomChats[rm] = []
      const botId = params.get('botId') || 'bot-2'
      const bot = team.bots[botId]
      const seq = roomChats[rm].length + 1
      appended = {
        id: String(seq),
        messageId: `line:${seq}`,
        turn: seq,
        kind: 'bot',
        botId,
        name: bot?.name ?? '运维值班',
        color: bot?.color ?? 'green',
        text: params.get('text') ?? `增量群消息 #${seq}`,
        time: Date.now(),
        claims: { missingFiles: [] },
        changes: { sessionId: rm, seq, turn: seq, total: 1, added: 1, deleted: 0, files: [{ path: 'README.md' }] },
      }
      roomChats[rm].push(appended)
      pushFeed(`event: room\ndata: ${JSON.stringify({ roomId: rm })}\n\n`)
    }
    if (params.get('reset') === '1') {
      liveSync.enabled = v043
      liveSync.forceFull = false
      liveSync.activeRooms.clear()
      liveSync.botTails = {}
      liveSync.stats = { roomFull: 0, roomInc: 0, roomFallback: 0 }
      pushLive()
    }
    return {
      enabled: liveSync.enabled,
      forceFull: liveSync.forceFull,
      activeRooms: [...liveSync.activeRooms],
      botTails: liveSync.botTails,
      stats: liveSync.stats,
      appended,
    }
  }

  function setPaused(params) {
    const seed = params.get('seed')
    if (seed === 'all') {
      const now = Date.now()
      pausedWork.items = [
        {
          id: 'pw-1', ref: 'W1', from: 'bot-1', fromName: '研究主管', to: 'bot-2', toName: '运维值班',
          reason: 'rework_limit', kind: 'no_progress', bounces: 4,
          goal: '核对生产发布脚本与回滚预案', at: now - 120_000,
        },
        {
          id: 'pw-2', ref: 'W2', from: 'bot-1', fromName: '研究主管', to: 'bot-3', toName: '写作搭档',
          reason: 'ask_back_limit', kind: 'ask_back', rounds: 2,
          goal: '撰写发布公告', question: '是否包含性能基准数据？', at: now - 60_000,
        },
      ]
      pausedWork.roomIdlePaused = { 'room-1': { at: now - 90_000, limit: 12, count: 12 } }
      bump()
    } else if (seed === 'clear' || params.get('reset') === '1') {
      pausedWork.items = []
      pausedWork.roomIdlePaused = {}
      pausedWork.staleNext = false
      if (params.get('reset') === '1') pausedWork.stats = { resumed: [], cancelled: [], roomResumed: [] }
      bump()
    }
    if (params.get('staleNext') === '1') pausedWork.staleNext = true
    if (params.get('staleNext') === '0') pausedWork.staleNext = false
    return {
      paused: pausedWork.items,
      roomIdlePaused: pausedWork.roomIdlePaused,
      staleNext: pausedWork.staleNext,
      stats: pausedWork.stats,
    }
  }

  function setQueue(params) {
    const seed = params.get('seed')
    if (seed === 'busy') {
      const sid1 = botSessions['bot-1'] ?? 's-bot-1'
      queueSteer.workingBots['bot-1'] = { since: Date.now(), note: '分析发布方案' }
      queueSteer.canBackground[sid1] = { botId: 'bot-1', turn: 3 }
      queueSteer.sessionQueues[sid1] = [
        { id: 'q-txt', content: [{ type: 'text', text: '排队第一条纯文本' }], source: { kind: 'user' } },
        { id: 'q-img', content: [{ type: 'text', text: '带图排队项' }, { type: 'image', attachment: { attachmentId: 'att-mock-1' } }], source: { kind: 'user' } },
      ]
      pushLive()
    } else if (seed === 'clear' || params.get('reset') === '1') {
      queueSteer.workingBots = {}
      queueSteer.sessionQueues = {}
      queueSteer.canBackground = {}
      if (params.get('reset') === '1') {
        queueSteer.queueUpdateEnabled = true
        queueSteer.stats = { sends: [], steered: [], edited: [], removed: [], steerAll: [], backgrounded: [] }
      }
      pushLive()
    }
    if (params.get('queueUpdate') === '0') queueSteer.queueUpdateEnabled = false
    if (params.get('queueUpdate') === '1') queueSteer.queueUpdateEnabled = true
    return {
      workingBots: queueSteer.workingBots,
      sessionQueues: queueSteer.sessionQueues,
      canBackground: queueSteer.canBackground,
      queueUpdateEnabled: queueSteer.queueUpdateEnabled,
      stats: queueSteer.stats,
    }
  }

  function setUserQuestions(params) {
    const sid1 = botSessions['bot-1'] ?? 's-bot-1'
    const seed = params.get('seed')
    const now = Date.now()
    if (seed === 'multi') {
      userQuestions.items = [
        {
          id: 'continued:call-multi-1',
          sessionId: sid1,
          callId: 'call-multi-1',
          kind: 'question',
          mode: 'continued',
          at: now - 20_000,
          questions: [
            {
              id: 'q-env',
              header: '发布环境',
              question: '选择目标发布环境',
              options: [{ label: '预发环境', description: '先灰度验证' }, { label: '生产环境' }],
              multiSelect: false,
            },
            {
              id: 'q-checks',
              header: '附加检查',
              question: '需要开启哪些检查项？',
              options: [{ label: '日志监控' }, { label: '告警通知' }],
              multiSelect: true,
            },
          ],
        },
      ]
      pushLive()
    } else if (seed === 'plan') {
      userQuestions.items = [
        {
          id: 'uq-plan-1',
          sessionId: sid1,
          kind: 'plan-review',
          mode: 'blocking',
          at: now - 15_000,
          questions: [
            {
              id: 'p-1',
              header: '版本发布计划',
              question: '请审阅以下发布步骤',
              detail: '1. 运行四端回归\n2. 灰度 10% 流量\n3. 观察指标后全量',
              options: [{ label: '批准执行' }, { label: '提出修改' }],
              intent: { kind: 'plan-review', approveOption: '批准执行', reviseOption: '提出修改' },
            },
          ],
        },
      ]
      pushLive()
    } else if (seed === 'plan-revise') {
      userQuestions.items = [
        {
          id: 'uq-plan-revise',
          sessionId: sid1,
          kind: 'plan-review',
          mode: 'blocking',
          at: now - 12_000,
          questions: [
            {
              id: 'p-revise',
              header: '修改计划',
              question: '确认执行备选方案？',
              detail: '方案详情：切换备用通道',
              options: [{ label: '批准执行' }, { label: '提出修改' }],
              intent: { kind: 'plan-review', approveOption: '批准执行', reviseOption: '提出修改' },
            },
          ],
        },
      ]
      pushLive()
    } else if (seed === 'plan-dismiss') {
      userQuestions.items = [
        {
          id: 'uq-plan-dismiss',
          sessionId: sid1,
          kind: 'plan-review',
          mode: 'blocking',
          at: now - 10_000,
          questions: [
            {
              id: 'p-dismiss',
              header: '待关闭计划',
              question: '是否关闭此计划审阅？',
              detail: '方案详情：验证关闭端点',
              options: [{ label: '批准执行' }, { label: '提出修改' }],
              intent: { kind: 'plan-review', approveOption: '批准执行', reviseOption: '提出修改' },
            },
          ],
        },
      ]
      pushLive()
    } else if (seed === 'timed') {
      const ttlMs = Number(params.get('ttlMs')) || 2500
      userQuestions.items = [
        {
          id: 'uq-timed-1',
          sessionId: sid1,
          kind: 'question',
          mode: 'blocking',
          timed: true,
          deadlineAt: now + ttlMs,
          at: now - 5_000,
          questions: [
            {
              id: 'q-time',
              header: '限时确认',
              question: '请在倒计时内确认',
              options: [{ label: '确认执行' }],
            },
          ],
        },
      ]
      pushLive()
    } else if (seed === 'open') {
      userQuestions.items = [
        {
          id: 'uq-open-1',
          sessionId: sid1,
          kind: 'question',
          mode: 'blocking',
          at: now - 4_000,
          questions: [{ id: 'q-open', header: '自由补充', question: '请说明期望的输出格式' }],
        },
      ]
      pushLive()
    } else if (params.get('reset') === '1' || seed === 'clear') {
      userQuestions.items = []
      if (params.get('reset') === '1') userQuestions.stats = { answered: [], dismissed: [] }
      pushLive()
    }
    return { items: userQuestions.items, stats: userQuestions.stats }
  }

  return { handle, team, browser, setBrowser, setApprovals, setAttachments, setRecovery, setInbox, setLiveSync, setPaused, setQueue, setUserQuestions, noticeSeq: () => noticeLog.seq, setCapabilities, setConnectors: (params) => conn.set(params), setIm: (params) => im.set(params), setLocalAgents: (params) => localAgents.set(params), setDeepSeekServices: (params) => deepseekServices.set(params), setSchedules: (params) => schedules.set(params), setSecrets: (params) => secrets.set(params), setSystem: (params) => system.set(params), setUsage: (params) => usage.set(params), setSpeech, setBotTasks: (params) => botTasks.set(params), setComputer: (params) => computer.set(params), setMcp: (params) => mcp.set(params), setApi: (params) => api.set(params), setAppearance: (params) => appearance.set(params), setMemory: (params) => memory.set(params), setProviders: (params) => {
      const out = providers.set(params)
      // ?block=<botId>&code=<失败代码>&provider=<id>：让该 Bot 处于模型失败阻塞（修复卡验收）；?unblock=<botId> 清除
      const block = params.get('block')
      if (block && team.bots[block]) team.bots[block].blocked = { code: params.get('code') ?? 'MISSING_CREDENTIAL', provider: params.get('provider') ?? 'glm', at: Date.now() }
      const unblock = params.get('unblock')
      if (unblock && team.bots[unblock]) delete team.bots[unblock].blocked
      bump()
      return out
    } }
}
