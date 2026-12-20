// 像素办公室只读通道与未读存储的失败回归族（electron-office-readonly-shell t1）。
// 断言 delta-tech 登记的边界：pixel:team 与 pixel:notices 的 payload 不含凭据与地址、
// 订阅幂等可取消、未读存储按主机隔离且损坏回退。
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { hostId as pureHostId, hostKey as pureHostKey, sha256Hex } from './host-id'
import {
  createSubscriptionRegistry,
  createUnreadStore,
  createUnreadStoreWith,
  hostId,
  hostKey,
  knownChatIds,
  noticePayload,
  teamPayload
} from './pixel-readonly'

const dirs: string[] = []
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'pixel-readonly-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

const SECRET_MARKERS = ['launch-token-abc123', 'dsh-auth', 'dsh_session', 'example.dsh.host', '8443', 'cookie']

// 团队数据里混入不该外泄的键：渲染页订阅面必须把它们滤掉。
function teamWithSecrets(): Record<string, unknown> {
  return {
    revision: 7,
    liveKey: 'lk-1',
    bots: [{ id: 'bot-alice', name: 'Alice', sessionId: 's-a' }],
    rooms: [{ id: 'room-1', name: '平台组', members: ['bot-alice'], admin: 'bot-alice', mode: 'admin', sectionId: 'sec-a' }],
    sections: [{ id: 'sec-a', name: '研发', collapsed: false }],
    agents: [],
    harnessURL: 'https://example.dsh.host:8443/?token=launch-token-abc123',
    cookie: 'dsh_auth=dsh_session-secret',
    auth: { token: 'launch-token-abc123' }
  }
}

describe('pixel-team-payload > 序列化 payload 不含凭据与地址', () => {
  it('过滤后不含 dsh-auth、token、launch-token、cookie 字符串与 harness 主机端口', () => {
    const payload = teamPayload(teamWithSecrets())
    const text = JSON.stringify(payload)
    for (const marker of SECRET_MARKERS) {
      expect(text).not.toContain(marker)
    }
    // 团队数据本体仍在：渲染页靠它画楼层与房间
    expect(JSON.stringify(payload)).toContain('bot-alice')
    expect(JSON.stringify(payload)).toContain('room-1')
  })
})

describe('pixel-team-payload > 审批停靠区的数据源键外发（scene-read-fields delta tech，electron-office-chat-ops-wiring）', () => {
  it('state.questions、state.mailRequests、computerLive 与 userQuestions 原样进入团队快照；未登记的键仍被丢弃', () => {
    // 键与形态取自 tech/dsbot-api 的登记（dock-fields-0310、connector-endpoints-0310、chat-bars-fields-0310）
    const userQuestions: never[] = []
    const questions = { 's-a': { id: 'q-1', callId: 'c-1', question: 'Ship it?', options: [{ label: 'Yes' }, { label: 'No' }], multiSelect: false, askedAt: 1 } }
    const mailRequests = {
      'bot-alice': [{ id: 'ml-1', sessionId: 's-a', to: ['ops@corp.test'], subject: 'Report', body: 'hi', attachments: [], attachmentDetails: [], status: 'pending', askedAt: 1 }]
    }
    const computerLive = { asks: { 'ask-1': { id: 'ask-1', botId: 'bot-alice', sessionId: 's-a', appName: 'Terminal', at: 1 } }, bots: {} }
    const payload = teamPayload({ ...teamWithSecrets(), userQuestions, questions, mailRequests, computerLive, approvals: [], modelRecoveries: [] })
    // 真实 0.4.7：userQuestions 为空数组时也要原样外发（字段存在门控），不能被当成缺失
    expect(payload['userQuestions']).toEqual([])
    expect(payload['questions']).toEqual(questions)
    expect(payload['mailRequests']).toEqual(mailRequests)
    expect(payload['computerLive']).toEqual(computerLive)
    // 没有被任何 tech 登记的自编键不外发
    expect('approvals' in payload).toBe(false)
    expect('modelRecoveries' in payload).toBe(false)
  })

  it('state.models、state.permissions、state.privateArchives、state.browser 四键原样进入团队快照；未登记的键仍被丢弃', () => {
    // 键与形态取自 tech/dsbot-api 的登记（bot-manage-endpoints-0310、browser-endpoints-0310）
    const models = [
      { ref: 'deepseek/chat', provider: 'deepseek', providerName: 'DeepSeek', id: 'deepseek-chat', name: 'DeepSeek Chat', input: ['text'], reasoning: false, needsKey: false }
    ]
    const permissions = { options: [{ value: 'workspace-write', name: 'Workspace Write' }], defaultPreset: 'workspace-write' }
    const privateArchives = [{ id: 'pa-1', name: 'archived-bot', workDir: '/tmp/archived-bot' }]
    const payload = teamPayload({ ...teamWithSecrets(), models, permissions, privateArchives, browser: false, providerKeys: { openai: 'sk-leak' } })
    expect(payload['models']).toEqual(models)
    expect(payload['permissions']).toEqual(permissions)
    expect(payload['privateArchives']).toEqual(privateArchives)
    expect(payload['browser']).toBe(false)
    // 未登记键（含可能带 API key 的自编键）不外发
    expect('providerKeys' in payload).toBe(false)
    expect(JSON.stringify(payload)).not.toContain('sk-leak')
  })

  it('字段缺失时四个键不出现在快照里（下拉与入口按字段存在门控，不报错）', () => {
    const payload = teamPayload(teamWithSecrets())
    expect('models' in payload).toBe(false)
    expect('permissions' in payload).toBe(false)
    expect('privateArchives' in payload).toBe(false)
    expect('browser' in payload).toBe(false)
  })

  it('electron-office-settings-ui 8 个只读设置字段外发（不含 version），且 capabilities 的 MCP env/headers 明文值被投影替换', () => {
    const payload = teamPayload({
      ...teamWithSecrets(),
      version: '0.4.7-should-drop',
      capabilities: [
        {
          name: 'mcp-secret',
          kind: 'mcp',
          transport: 'stdio',
          env: { API_TOKEN: 'MCP_ENV_SECRET_SENTINEL_1' },
          headers: { Authorization: 'Bearer MCP_HEADER_SECRET_SENTINEL_2' }
        }
      ],
      capabilityStatuses: { 'mcp-secret': 'ready' },
      im: { platforms: ['feishu'], accounts: [] },
      imStatus: {},
      secrets: [{ name: 'GH_TOKEN', kind: 'stored' }],
      secretStore: { backend: 'vault' },
      connectors: [{ id: 'github', name: 'GitHub', connected: true }],
      prefs: { theme: 'deepseek', layout: 'bubble' }
    })
    expect('version' in payload).toBe(false)
    expect(payload['capabilityStatuses']).toEqual({ 'mcp-secret': 'ready' })
    expect(payload['im']).toEqual({ platforms: ['feishu'], accounts: [] })
    expect(payload['imStatus']).toEqual({})
    expect(payload['secrets']).toEqual([{ name: 'GH_TOKEN', kind: 'stored' }])
    expect(payload['secretStore']).toEqual({ backend: 'vault' })
    expect(payload['connectors']).toEqual([{ id: 'github', name: 'GitHub', connected: true }])
    expect(payload['prefs']).toEqual({ theme: 'deepseek', layout: 'bubble' })

    const caps = payload['capabilities'] as { env: Record<string, string>; headers: Record<string, string> }[]
    expect(caps[0].env).toEqual({ API_TOKEN: '[SET]' })
    expect(caps[0].headers).toEqual({ Authorization: '[SET]' })
    const serialized = JSON.stringify(payload)
    expect(serialized).not.toContain('MCP_ENV_SECRET_SENTINEL_1')
    expect(serialized).not.toContain('MCP_HEADER_SECRET_SENTINEL_2')
  })
})

describe('pixel-notices-payload > 单条提醒 payload 不含凭据与地址', () => {
  it('只保留 notices-fields-0310 的条目字段，混入的凭据键被丢弃', () => {
    const notice = {
      seq: 12,
      time: '2026-12-12T10:00:00Z',
      botId: 'bot-alice',
      name: 'Alice',
      kind: 'message',
      sessionId: 's-a',
      title: '平台组',
      text: '有一条新消息',
      harnessURL: 'https://example.dsh.host:8443/?token=launch-token-abc123',
      cookie: 'dsh_auth=dsh_session-secret'
    }
    const payload = noticePayload(notice)
    const text = JSON.stringify(payload)
    for (const marker of SECRET_MARKERS) {
      expect(text).not.toContain(marker)
    }
    expect(Object.keys(payload).sort()).toEqual(['botId', 'kind', 'name', 'seq', 'sessionId', 'text', 'time', 'title'])
  })
})

describe('subscription-idempotent > 重复订阅不叠加，取消与卸载后监听器归零', () => {
  it('同一监听器订阅两次只有一份；close 后移除；emit 只触达在役监听器', () => {
    const reg = createSubscriptionRegistry()
    let calls = 0
    const listener = (): void => {
      calls++
    }
    const a = reg.subscribe(listener)
    const b = reg.subscribe(listener) // 同一函数再订阅：不叠加
    expect(reg.listenerCount()).toBe(1)
    reg.emit({ n: 1 })
    expect(calls).toBe(1)
    a.close()
    expect(reg.listenerCount()).toBe(0)
    reg.emit({ n: 2 })
    expect(calls).toBe(1) // 关闭后不再触达
    b.close() // 重复 close 不抛错
    expect(reg.listenerCount()).toBe(0)
  })

  it('页面卸载（dispose）后监听器数为零', () => {
    const reg = createSubscriptionRegistry()
    reg.subscribe(() => undefined)
    reg.subscribe(() => undefined)
    expect(reg.listenerCount()).toBe(2)
    reg.dispose()
    expect(reg.listenerCount()).toBe(0)
  })
})

describe('unread-store > 损坏与主机键不符都回退为全部未读，写入后按主机隔离', () => {
  it('缺失、损坏、主机键不符三种情形都回退为空集合（全部未读）', () => {
    const dir = tempDir()
    const store = createUnreadStore(dir)
    // 缺失
    expect([...store.read('https://a.host')]).toEqual([])
    // 损坏
    writeFileSync(join(dir, 'pixel-unread.json'), '{broken json', 'utf8')
    expect([...createUnreadStore(dir).read('https://a.host')]).toEqual([])
    // 主机键形态不符（非对象 / 键不是主机）
    writeFileSync(join(dir, 'pixel-unread.json'), JSON.stringify({ 'not a host': ['room-1'] }), 'utf8')
    expect([...createUnreadStore(dir).read('https://a.host')]).toEqual([])
  })

  it('写入后按主机隔离读回，文件不含 cookie 与消息正文', () => {
    const dir = tempDir()
    const store = createUnreadStore(dir)
    store.markRead('https://a.host', 'room-1')
    store.markRead('https://a.host', 'room-2')
    store.markRead('https://b.host', 'room-3')
    const reloaded = createUnreadStore(dir)
    expect([...reloaded.read('https://a.host')].sort()).toEqual(['room-1', 'room-2'])
    expect([...reloaded.read('https://b.host')]).toEqual(['room-3'])
    // 隔离：b 主机看不到 a 的已读
    expect(reloaded.read('https://b.host').has('room-1')).toBe(false)
    const text = readFileSync(join(dir, 'pixel-unread.json'), 'utf8')
    expect(text).not.toContain('dsh-auth')
    expect(text).not.toContain('cookie')
    // 只存聊天 id：不存正文（这里没有任何消息字段）
    expect(Object.keys(JSON.parse(text)).sort()).toEqual(['https://a.host', 'https://b.host'])
  })

  it('markRead 幂等：同一 chatId 重复调用不产生额外写入；knownChatIds 提取房间与私聊 id', () => {
    let saved: string | null = null
    let writes = 0
    const store = createUnreadStoreWith(
      {
        read: () => saved,
        write: (_p, text) => {
          saved = text
          writes++
        }
      },
      '/mem/pixel-unread.json'
    )
    store.markRead('https://a.host', 'r1')
    store.markRead('https://a.host', 'r1')
    expect(writes).toBe(1)
    expect([...store.read('https://a.host')]).toEqual(['r1'])

    const ids = knownChatIds({ rooms: [{ id: 'r1' }, { id: '' }], bots: [{ id: 'b1' }, {}] })
    expect([...ids].sort()).toEqual(['b1', 'r1'])
    expect(knownChatIds(null).size).toBe(0)
  })
})

describe('hostId > 主机不透明标识（pixel-town-ledger）', () => {
  it('是 hostKey 规范主机键的 SHA-256 小写十六进制：默认端口、路径、大小写与查询串都归一到同一值', () => {
    expect(hostId('https://dsh.example.test/')).toBe('be3647a503534ca662e5fa55665005aac09a9ed8367851cbaadd1c4e00e5139b')
    expect(hostId('https://dsh.example.test:443/some/path?x=1#frag')).toBe(hostId('https://dsh.example.test/'))
    expect(hostId('https://DSH.Example.Test/')).toBe(hostId('https://dsh.example.test/'))
    expect(hostId('https://user:pw@dsh.example.test/')).toBe(hostId('https://dsh.example.test/'))
  })

  it('不同协议或端口即不同主机；输出恰 64 位小写十六进制且不含主机名、协议或端口明文', () => {
    const https = hostId('https://dsh.example.test/') as string
    const http = hostId('http://dsh.example.test/') as string
    const other = hostId('http://other.example.test:8080/') as string
    expect(http).toBe('b47cdd778e33b8ad07a99aaadfaee06cce9660cf6497f9afdbf158de1aed5724')
    expect(other).toBe('bd2f380035d82b27a7657e4b01cfd65ecbed8a54e0f54c05208252fd40e7de7e')
    expect(new Set([https, http, other]).size).toBe(3)
    for (const id of [https, http, other]) {
      expect(id).toMatch(/^[0-9a-f]{64}$/)
      expect(id).not.toContain('example')
      expect(id).not.toMatch(/https?|443|8080/)
    }
  })

  it('非 http/https、非法或空 base 返回 null，不抛错', () => {
    for (const bad of ['', '   ', 'not a url', 'ftp://dsh.example.test/', 'file:///tmp/x', 'wss://x.y', null, undefined]) expect(hostId(bad)).toBeNull()
  })
})

describe('host-id 纯模块 > sha256Hex 与 node:crypto 逐位一致（pixel-town-ledger t2）', () => {
  const nodeHex = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex')

  it('已知向量：空串与 abc', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  })

  it('覆盖填充边界（55/56/63/64/119/120 字节）、多字节 UTF-8 与长消息时与 node:crypto 一致', () => {
    const samples = ['a'.repeat(55), 'a'.repeat(56), 'a'.repeat(63), 'a'.repeat(64), 'a'.repeat(119), 'a'.repeat(120), '中文与 émoji 混排 🧪', 'x'.repeat(100_000), 'https://dsh.example.test']
    for (const text of samples) expect(sha256Hex(text)).toBe(nodeHex(text))
  })

  it('hostId 是规范 hostKey 的 SHA-256（与 node:crypto 一致）；pixel-readonly 的 hostId 包装与 hostKey 转出同源', () => {
    for (const base of ['https://dsh.example.test/', 'http://other.example.test:8080/', 'https://DSH.Example.Test:443/p']) {
      expect(pureHostId(base)).toBe(nodeHex(pureHostKey(base) as string))
      expect(hostId(base)).toBe(pureHostId(base))
      expect(hostKey(base)).toBe(pureHostKey(base))
    }
    expect(hostKey('ftp://x/')).toBeNull()
    expect(hostId('ftp://x/')).toBeNull()
  })
})
