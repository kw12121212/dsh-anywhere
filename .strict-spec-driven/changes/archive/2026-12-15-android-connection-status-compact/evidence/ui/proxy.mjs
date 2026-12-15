// 仓库外临时代理（仅模拟器验收用）：转发到 mock 13181，只改写 update-check 应答。
// MODE=baseline → 回已测基准 0.4.12 / 0.3.0-rc.1；MODE=unreadable → update-check 回 500（读不到版本）。
import { createServer, request } from 'node:http'
const MODE = process.env.MODE ?? 'baseline'
createServer((req, res) => {
  const chunks = []
  req.on('data', (c) => chunks.push(c))
  req.on('end', () => {
    const body = Buffer.concat(chunks)
    if (req.method === 'POST' && req.url.startsWith('/api/bot') && /"endpoint":"update-check"/.test(body.toString())) {
      if (MODE === 'unreadable') { res.writeHead(500, { 'Content-Type': 'text/plain' }); res.end('unavailable'); return }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: true, value: { current: '0.4.12', dsh: { current: '0.3.0-rc.1' } } }))
      return
    }
    const up = request({ host: '127.0.0.1', port: 13181, path: req.url, method: req.method, headers: req.headers }, (u) => {
      res.writeHead(u.statusCode ?? 502, u.headers); u.pipe(res)
    })
    up.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end() })
    up.end(body)
  })
}).listen(13183, '127.0.0.1', () => console.log(`proxy ${MODE} on 13183`))
