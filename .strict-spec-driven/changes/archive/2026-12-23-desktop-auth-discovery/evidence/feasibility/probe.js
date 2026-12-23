const { app, session, net, WebContentsView, BrowserWindow } = require('electron')
const tls = require('tls'), nett = require('net'), fs = require('fs'), crypto = require('crypto')
const log = (...a) => console.log('POC', ...a)
// —— 最小 DER：自签一次性证书
const len = n => n < 128 ? Buffer.from([n]) : n < 256 ? Buffer.from([0x81, n]) : Buffer.from([0x82, n >> 8, n & 255])
const T = (t, ...c) => { const b = Buffer.concat(c); return Buffer.concat([Buffer.from([t]), len(b.length), b]) }
const oid = h => T(6, Buffer.from(h, 'hex')), utc = d => T(0x17, Buffer.from(d.toISOString().replace(/[-:T]/g, '').slice(2, 14) + 'Z'))
function selfSigned(host) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const alg = T(0x30, oid('2a8648ce3d040302')), name = T(0x30, T(0x31, T(0x30, oid('550403'), T(0x0c, Buffer.from('dsh-local')))))
  const serial = crypto.randomBytes(16); serial[0] = (serial[0] & 0x7f) | 1
  const san = T(0x30, oid('551d11'), T(4, T(0x30, T(0x82, Buffer.from(host)))))
  const tbs = T(0x30, T(0xa0, T(2, Buffer.from([2]))), T(2, serial), alg, name, T(0x30, utc(new Date(Date.now() - 864e5)), utc(new Date(Date.now() + 30 * 864e5))), name, publicKey.export({ type: 'spki', format: 'der' }), T(0xa3, T(0x30, san)))
  const sig = crypto.sign('sha256', tbs, privateKey)
  const der = T(0x30, tbs, alg, T(3, Buffer.from([0]), sig))
  return { cert: `-----BEGIN CERTIFICATE-----\n${der.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`, key: privateKey.export({ type: 'pkcs8', format: 'pem' }) }
}
const rd = f => fs.readFileSync(__dirname + '/' + f)
const seen = []
const home = tls.createServer({ key: rd('web.key'), cert: rd('web.pem'), ca: rd('ca.pem'), requestCert: true, rejectUnauthorized: false, ALPNProtocols: ['http/1.1'] }, s => {
  s.on('error', () => {}); let buf = ''
  s.on('data', d => {
    buf += d.toString('latin1'); if (!buf.includes('\r\n\r\n')) return
    const req = buf; buf = ''; const line = req.split('\r\n')[0], cn = s.getPeerCertificate().subject?.CN
    seen.push([line, cn, s.servername, /host: ([^\r]*)/i.exec(req)?.[1], /cookie: ([^\r]*)/i.exec(req)?.[1], /proxy-auth/i.test(req)])
    if (/upgrade: websocket/i.test(req)) {
      const k = /sec-websocket-key: ([^\r]*)/i.exec(req)[1]
      s.write('HTTP/1.1 101 x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + crypto.createHash('sha1').update(k + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64') + '\r\n\r\n')
      s.write(Buffer.concat([Buffer.from([0x81, 5]), Buffer.from('hello')])); return
    }
    const p = line.split(' ')[1]
    if (p === '/feed') { s.write('HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n\r\n'); let i = 0; const t = setInterval(() => { s.write(`data: ${i++}\n\n`); if (i > 3) { clearInterval(t); s.end() } }, 100); return }
    const body = p === '/login' ? '{}' : '<title>home</title>ok'
    s.write(`HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: ${body.length}\r\n${p === '/login' ? 'Set-Cookie: __Host-dsh_gw_session=abcdefghijklmnop; Path=/; Max-Age=2592000; HttpOnly; Secure; SameSite=Strict\r\n' : ''}\r\n${body}`)
  })
})
const get = (ses, url, method = 'GET') => new Promise(r => {
  const q = net.request({ url, session: ses, method, useSessionCookies: true, redirect: 'manual' }); const t0 = Date.now(); const at = []
  q.on('login', (a, cb) => { log('ClientRequest login', a.isProxy); cb('dsh', secret) })
  q.on('response', x => { let b = ''; x.on('data', d => { b += d; at.push(Date.now() - t0) }); x.on('end', () => r([x.statusCode, b, at])) }); q.on('error', e => r(e.message)); q.end()
})
const secret = crypto.randomBytes(24).toString('hex')
app.disableHardwareAcceleration()
app.whenReady().then(async () => {
  await new Promise(r => home.listen(0, '127.0.0.1', r)); const up = home.address().port
  const local = selfSigned('home.test'), fp = 'sha256/' + new crypto.X509Certificate(local.cert).fingerprint256
  let noAuth = 0
  const proxy = nett.createServer(c => {
    c.on('error', () => {}); let b = Buffer.alloc(0)
    const on = d => {
      b = Buffer.concat([b, d]); const i = b.indexOf('\r\n\r\n'); if (i < 0) return
      const h = b.subarray(0, i).toString('latin1'); b = Buffer.alloc(0)
      if (!h.startsWith('CONNECT home.test:13080 ')) { c.end('HTTP/1.1 403 x\r\n\r\n'); return }
      if (!h.includes('Basic ' + Buffer.from('dsh:' + secret).toString('base64'))) { noAuth++; c.write('HTTP/1.1 407 x\r\nProxy-Authenticate: Basic realm="dsh"\r\nContent-Length: 0\r\n\r\n'); return }
      c.off('data', on); c.write('HTTP/1.1 200 OK\r\n\r\n')
      const inside = new tls.TLSSocket(c, { isServer: true, key: local.key, cert: local.cert, ALPNProtocols: ['http/1.1'] })
      const out = tls.connect({ host: '127.0.0.1', port: up, servername: 'home.test', ca: rd('ca.pem'), key: rd('device.key'), cert: rd('device.pem') })
      inside.pipe(out).pipe(inside); inside.on('error', () => out.destroy()); out.on('error', () => inside.destroy())
    }
    c.on('data', on)
  })
  await new Promise(r => proxy.listen(0, '127.0.0.1', r)); const pp = proxy.address().port
  const ses = session.fromPartition('persist:poc')
  const pac = `function FindProxyForURL(u,h){return h==="home.test"?"PROXY 127.0.0.1:${pp}":"DIRECT"}`
  await ses.setProxy({ mode: 'pac_script', pacScript: 'data:application/x-ns-proxy-autoconfig;base64,' + Buffer.from(pac).toString('base64') })
  let trusted = fp
  ses.setCertificateVerifyProc((r, cb) => { const f = 'sha256/' + new crypto.X509Certificate(r.certificate.data).fingerprint256; log('verify', r.hostname, f === trusted); cb(r.hostname === 'home.test' ? (f === trusted ? 0 : -2) : -3) })
  app.on('login', (e, wc, d, a, cb) => { if (a.isProxy && a.port === pp) { log('app login', !!wc); e.preventDefault(); cb('dsh', secret) } })
  log('resolveProxy', await ses.resolveProxy('https://home.test:13080/'), await ses.resolveProxy('https://example.test/'))
  log('login', JSON.stringify(await get(ses, 'https://home.test:13080/login', 'POST')))
  log('feed', JSON.stringify(await get(ses, 'https://home.test:13080/feed')))
  const w = new BrowserWindow({ show: false }), v = new WebContentsView({ webPreferences: { partition: 'persist:poc', sandbox: true } }); w.contentView.addChildView(v)
  await v.webContents.loadURL('https://home.test:13080/').catch(e => log('load', e.message))
  log('title', v.webContents.getTitle())
  log('ws', await v.webContents.executeJavaScript(`new Promise(r=>{const s=new WebSocket('wss://home.test:13080/ws');s.onmessage=e=>r(e.data);s.onerror=()=>r('err')})`))
  log('secure', await v.webContents.executeJavaScript(`isSecureContext+' '+location.origin`))
  for (const s of seen) log('seen', JSON.stringify(s))
  log('无凭据次数', noAuth)
  trusted = 'none'; await ses.closeAllConnections()
  const s2 = session.fromPartition('poc2'); await s2.setProxy({ mode: 'pac_script', pacScript: 'data:application/x-ns-proxy-autoconfig;base64,' + Buffer.from(pac).toString('base64') }); s2.setCertificateVerifyProc((r, cb) => cb(-2))
  log('错误证书', JSON.stringify(await get(s2, 'https://home.test:13080/')))
  const ss = require('electron').safeStorage; log('safeStorage', ss.isEncryptionAvailable(), process.platform === 'linux' ? ss.getSelectedStorageBackend() : '')
  log('async', await ss.isAsyncEncryptionAvailable().catch(e => e.message))
  app.exit(0)
})
