// 仓库外临时 TCP 转发（仅模拟器验收用）：监听 13195 → 127.0.0.1:13191（mock）。
// 停掉本转发即「harness 不可达」，mock 进程与内存会话不受影响；重启本转发即恢复可达。
import { createServer, connect } from 'node:net'
createServer((c) => {
  const u = connect(13191, '127.0.0.1')
  c.pipe(u); u.pipe(c)
  const end = () => { c.destroy(); u.destroy() }
  c.on('error', end); u.on('error', end); c.on('close', end); u.on('close', end)
  console.log(new Date().toISOString(), 'conn')
}).listen(13195, '127.0.0.1', () => console.log('fwd 13195 -> 13191 up'))
