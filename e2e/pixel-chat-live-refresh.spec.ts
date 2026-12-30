import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { _electron as electron, expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { seedPixelMode } from './pixel-mode'

const PIXEL_URL = 'app://local/pixel.html'
const TOKEN = 'live-refresh-test-token'

let userDataDir: string
let app: ElectronApplication | null = null
let server: Server | null = null
let feedClients: ServerResponse[] = []

function launchEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && key !== 'ELECTRON_RENDERER_URL') {
      env[key] = value
    }
  }
  return env
}

async function findPage(launched: ElectronApplication, match: (url: string) => boolean): Promise<Page> {
  let found: Page | undefined
  await expect
    .poll(() => {
      found = launched.windows().find((p) => match(p.url()))
      return found !== undefined
    })
    .toBe(true)
  return found as Page
}

test.afterEach(async () => {
  for (const res of feedClients) {
    try {
      res.end()
    } catch {
      // ignore
    }
  }
  feedClients = []
  try {
    await app?.close()
  } catch {
    // ignore
  }
  app = null
  await new Promise<void>((resolve) => {
    if (!server) return resolve()
    server.close(() => resolve())
  })
  server = null
  if (userDataDir) rmSync(userDataDir, { recursive: true, force: true })
})

test('打开 ChatPanel 后收到 feed revision 推送，无需离开再重进聊天即实时渲染新消息', async () => {
  userDataDir = mkdtempSync(join(tmpdir(), 'dsh-anywhere-e2e-live-'))
  let revision = 1
  const roomItems: Array<Record<string, unknown>> = [
    { id: 'rm-1', kind: 'bot', botId: 'bot-1', name: 'Alpha', text: 'initial-room-msg', seq: 1 }
  ]

  server = createServer((req, res) => {
    const url = req.url ?? '/'
    if (url.startsWith('/?token=')) {
      res.writeHead(302, { 'Set-Cookie': 'dsh_session=ok; Path=/; HttpOnly', Location: '/' })
      res.end()
      return
    }
    if (url === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html' })
      res.end('<html>ok</html>')
      return
    }
    if (url.startsWith('/api/bot/feed')) {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive'
      })
      res.write(`event: hello\ndata: ${JSON.stringify({ revision })}\n\n`)
      feedClients.push(res)
      return
    }
    if (url === '/api/bot' && req.method === 'POST') {
      let body = ''
      const bodyDecoder = new StringDecoder('utf8')
      req.on('data', (c) => {
        body += bodyDecoder.write(c)
      })
      req.on('end', () => {
        body += bodyDecoder.end()
        const parsed = JSON.parse(body || '{}') as { endpoint?: string; payload?: Record<string, unknown> }
        const ep = parsed.endpoint ?? ''
        res.writeHead(200, { 'Content-Type': 'application/json' })
        if (ep === 'hello') {
          res.end(JSON.stringify({ ok: true, value: { api: 1, capabilities: ['feed'] } }))
          return
        }
        if (ep === 'update-check') {
          res.end(JSON.stringify({ ok: true, value: { current: '0.4.7', latest: '0.4.7' } }))
          return
        }
        if (ep === 'state') {
          res.end(
            JSON.stringify({
              ok: true,
              value: {
                revision,
                liveKey: `live-${revision}`,
                bots: [{ id: 'bot-1', name: 'Alpha', color: 'blue', sessionId: 's-bot-1' }],
                rooms: [{ id: 'room-1', name: 'LiveRoom', color: 'violet', members: ['bot-1'], sessionId: 'room-1' }],
                sections: [{ id: 'sec-1', name: 'FloorA', itemIds: ['room-1', 'bot-1'] }],
                work: { approvals: [], bots: {} }
              }
            })
          )
          return
        }
        if (ep === 'room-chat') {
          res.end(
            JSON.stringify({
              ok: true,
              value: {
                roomId: 'room-1',
                items: roomItems,
                tip: { seq: roomItems.length },
                cursor: null
              }
            })
          )
          return
        }
        res.end(JSON.stringify({ ok: true, value: {} }))
      })
      return
    }
    res.writeHead(404)
    res.end()
  })

  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', () => resolve()))
  const port = (server.address() as { port: number }).port
  writeFileSync(join(userDataDir, 'config.json'), JSON.stringify({ harnessURL: `http://127.0.0.1:${port}/?token=${TOKEN}` }))
  seedPixelMode(userDataDir)

  const launched = await electron.launch({
    args: ['.', `--user-data-dir=${userDataDir}`],
    env: { ...launchEnv(), XDG_CONFIG_HOME: userDataDir },
    timeout: 30_000
  })
  app = launched
  expect(realpathSync(await launched.evaluate(({ app }) => app.getPath('userData')))).toBe(realpathSync(userDataDir))

  const page = await findPage(launched, (u) => u.startsWith(PIXEL_URL))
  // 【适配理由：pixel-town-map】小镇全景在画布上给每栋建筑加了 DOM 招牌，按文本取第一个命中的会是不可点的招牌；改点列表里的建筑按钮
  await page.waitForSelector('[data-testid="room-cell"]', { timeout: 10000 })
  await page.locator('[data-testid="room-cell"]', { hasText: 'LiveRoom' }).click()

  const chatList = page.locator('[data-testid="chat-list"]')
  await expect(chatList).toContainText('initial-room-msg', { timeout: 10000 })
  await expect(chatList).not.toContainText('live-pushed-reply')

  // 不离开、不重进聊天：服务端追加消息并推一帧 feed revision
  revision += 1
  roomItems.push({ id: 'rm-2', kind: 'bot', botId: 'bot-1', name: 'Alpha', text: 'live-pushed-reply', seq: 2 })
  for (const client of feedClients) {
    client.write(`event: revision\ndata: ${JSON.stringify({ revision })}\n\n`)
  }

  await expect(chatList).toContainText('live-pushed-reply', { timeout: 8000 })
})
