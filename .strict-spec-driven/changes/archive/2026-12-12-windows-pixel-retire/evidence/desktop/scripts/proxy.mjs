// 一次性 TCP 代理：127.0.0.1:13094 -> 127.0.0.1:13181。
// offline.flag 存在：断开全部连接并拒绝新连接（模拟断网）；slow.flag 存在：含 "endpoint":"send" 的数据块延后 1.5s 转发（便于截到“发送中”）。
import net from 'node:net'
import { existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
const dir = dirname(fileURLToPath(import.meta.url))
const offline = () => existsSync(join(dir, 'offline.flag'))
const slow = () => existsSync(join(dir, 'slow.flag'))
const live = new Set()
setInterval(() => { if (offline()) for (const s of live) s.destroy() }, 200)
net.createServer((c) => {
  if (offline()) { console.log('OFFLINE refuse'); c.destroy(); return }
  const u = net.connect(13181, '127.0.0.1')
  live.add(c); live.add(u)
  let chain = Promise.resolve()
  c.on('data', (d) => {
    const isSend = d.includes('"endpoint":"send"')
    chain = chain.then(async () => {
      if (isSend) { console.log('SEND seen slow=' + slow()); if (slow()) await new Promise((r) => setTimeout(r, 1500)) }
      if (!u.destroyed) u.write(d)
    })
  })
  u.on('data', (d) => { if (!c.destroyed) c.write(d) })
  const end = () => { c.destroy(); u.destroy(); live.delete(c); live.delete(u) }
  c.on('close', end); u.on('close', end); c.on('error', end); u.on('error', end)
}).listen(13094, '127.0.0.1', () => console.log('proxy 13094 -> 13181'))
