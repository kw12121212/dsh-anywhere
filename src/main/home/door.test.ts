import { request } from 'node:http'
import { connect } from 'node:net'
import type { Socket } from 'node:net'
import { connect as tlsConnect } from 'node:tls'
import type { TLSSocket } from 'node:tls'
import { StringDecoder } from 'node:string_decoder'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { HomeAccess } from './access'
import { DOOR_USER, LocalDoor } from './door'
import { attachDoor, detachDoor, doorLogin } from './partition'
import type { PartitionSession } from './partition'
import { Computer, FakeHome, HOST, publicCA, serverLeaf } from './testkit'

let home: FakeHome
let pc: Computer
let access: HomeAccess
let door: LocalDoor
beforeEach(async () => {
  home = await FakeHome.start()
  pc = new Computer(home)
  access = await pc.bound()
  door = new LocalDoor(HOST, access.connector)
  await door.start()
  home.seen.length = 0
  pc.dials.length = 0
})
afterEach(() => {
  door.close()
  home.close()
  pc.dispose()
})

const token = (secret = door.secret): string => `Proxy-Authorization: Basic ${Buffer.from(`${DOOR_USER}:${secret}`).toString('base64')}\r\n`

// say 向转发口发一段原文，返回收到的第一段答复与连接。
function say(text: string, socket: Socket = connect(door.port, '127.0.0.1')): Promise<{ status: string; socket: Socket }> {
  return new Promise((resolve, reject) => {
    socket.once('data', (d) => resolve({ status: d.toString('latin1').split('\r\n')[0]!, socket }))
    socket.once('error', reject)
    socket.once('close', () => reject(new Error('closed')))
    socket.write(text)
  })
}
const tunnel = (target = `${HOST}:13080`, auth = token()): Promise<{ status: string; socket: Socket }> => say(`CONNECT ${target} HTTP/1.1\r\nHost: x\r\n${auth}\r\n`)

async function secure(target?: string): Promise<TLSSocket> {
  const { status, socket } = await tunnel(target)
  expect(status).toContain('200')
  const tls = tlsConnect({ socket, servername: HOST, rejectUnauthorized: false, ALPNProtocols: ['h2', 'http/1.1'] })
  await new Promise((resolve, reject) => tls.once('secureConnect', resolve as () => void).once('error', reject))
  return tls
}
const get = (socket: TLSSocket, path: string, headers: Record<string, string> = {}): Promise<{ status: number; body: string }> =>
  new Promise((resolve, reject) => {
    request({ createConnection: () => socket, host: HOST, port: 13080, path, headers: { Connection: 'close', ...headers } }, (r) => {
      let body = ''
      const bodyDecoder = new StringDecoder('utf8')
      r.on('data', (d: Buffer) => (body += bodyDecoder.write(d)))
      r.on('end', () => resolve({ status: r.statusCode!, body: body + bodyDecoder.end() }))
      r.on('error', reject)
    })
      .on('error', reject)
      .end()
  })

describe('本机转发口（local-door-private）', () => {
  it('带口令的连接经选路到达家里，出示设备证书，只用 http/1.1', async () => {
    const tls = await secure()
    expect(tls.getPeerX509Certificate()!.fingerprint256).toBe(door.fingerprint)
    expect(tls.alpnProtocol).toBe('http/1.1')
    const r = await get(tls, '/page', { Cookie: `__Host-dsh_gw_session=${pc.jar.value}` })
    expect(r).toEqual({ status: 200, body: 'dsh' })
    expect(home.seen).toMatchObject([{ line: 'GET /page', device: '0011223344556601', protocol: 'http/1.1' }])
  })

  it('大内容完整到达，家里中途断开时请求失败而不是截断', async () => {
    const big = 'x'.repeat(3_000_000)
    home.dshReply = () => ({ status: 200, body: big })
    const cookie = { Cookie: `__Host-dsh_gw_session=${pc.jar.value}` }
    expect((await get(await secure(), '/big', cookie)).body.length).toBe(big.length)
    home.dshReply = (req) => {
      setTimeout(() => req.socket.destroy(), 20)
      return { status: 200, body: 'half', headers: { 'Content-Length': '4000' } }
    }
    await expect(get(await secure(), '/cut', cookie)).rejects.toThrow()
  })

  it('没有口令、口令不对、目标不是家里的，都拒绝且不连接家里', async () => {
    expect((await tunnel(undefined, '')).status).toContain('407')
    expect((await tunnel(undefined, token('猜的'))).status).toContain('407')
    expect((await tunnel(undefined, token(`${door.secret}x`))).status).toContain('407')
    for (const target of ['example.test:443', `${HOST}:22`, '127.0.0.1:13080']) expect((await tunnel(target)).status, target).toContain('403')
    expect((await say(`GET http://${HOST}:13080/ HTTP/1.1\r\n${token()}\r\n`)).status).toContain('400')
    expect((await say(`CONNECT ${HOST}:13080 HTTP/1.1\r\n${token()}\r\n提前发送`)).status).toContain('400')
    expect((await say('x'.repeat(9000))).status).toContain('431')
    expect(pc.dials).toEqual([])
  })

  it('先被要求口令，再在同一条连接上带口令即可', async () => {
    const first = await tunnel(undefined, '')
    expect(first.status).toContain('407')
    const second = await say(`CONNECT ${HOST}:13080 HTTP/1.1\r\n${token()}\r\n`, first.socket)
    expect(second.status).toContain('200')
  })

  it('连不上与有人冒充时明确失败，对方收不到内容', async () => {
    pc.reachable = () => false
    expect((await tunnel()).status).toContain('502')
    const impostor = await FakeHome.start(serverLeaf(publicCA))
    const other = new Computer(impostor, pc.dir, pc.vault, pc.jar)
    other.reachable = (host) => host !== '192.168.77.1'
    const fooled = new LocalDoor(HOST, (await other.access()).connector)
    await fooled.start()
    const { status } = await say(`CONNECT ${HOST}:13080 HTTP/1.1\r\n${token(fooled.secret)}\r\n`, connect(fooled.port, '127.0.0.1'))
    expect(status).toContain('495')
    expect(impostor.seen).toEqual([])
    fooled.close()
    impostor.close()
  })

  it('每次启动的口令与证书都不同，只在本机监听', async () => {
    const other = new LocalDoor(HOST, access.connector)
    expect(other.secret).not.toBe(door.secret)
    expect(other.fingerprint).not.toBe(door.fingerprint)
    expect((door as unknown as { server: { address(): { address: string } } }).server.address().address).toBe('127.0.0.1')
  })

  it('断开现有连接后仍可用；关闭后不再接受；解除绑定后什么都不认', async () => {
    const tls = await secure()
    const closed = new Promise((resolve) => tls.once('close', resolve))
    door.drop()
    await closed
    await secure()
    await access.unbind()
    expect((await tunnel()).status).toContain('403')
    door.close()
    await expect(tunnel()).rejects.toThrow()
  })
})

describe('会话分区（home-traffic-through-local-door）', () => {
  class FakePartition implements PartitionSession {
    calls: string[] = []
    verify: Parameters<PartitionSession['setCertificateVerifyProc']>[0] = null
    answers: string[] = []
    pac = ''
    setCertificateVerifyProc(proc: Parameters<PartitionSession['setCertificateVerifyProc']>[0]): void {
      this.verify = proc
      this.calls.push(proc === null ? 'verify:default' : 'verify:door')
    }
    async setProxy(c: { mode?: string; pacScript?: string }): Promise<void> {
      this.calls.push(`proxy:${c.mode}`)
      this.pac = Buffer.from(c.pacScript?.split('base64,')[1] ?? '', 'base64').toString()
    }
    async resolveProxy(): Promise<string> {
      this.calls.push('resolve')
      return this.answers.shift() ?? 'DIRECT'
    }
    async closeAllConnections(): Promise<void> {
      this.calls.push('close')
    }
  }
  const judge = (p: FakePartition, hostname: string, data: string): number => {
    let result = 99
    p.verify!({ hostname, certificate: { data } }, (r) => (result = r))
    return result
  }

  it('先换核对方式再设代理，等到生效才算装好；只认转发口的证书', async () => {
    const p = new FakePartition()
    p.answers = ['DIRECT', 'DIRECT', `PROXY 127.0.0.1:${door.port}`]
    await attachDoor(p, door, async () => {})
    expect(p.calls).toEqual(['verify:door', 'proxy:pac_script', 'close', 'resolve', 'resolve', 'resolve'])
    const own = (door as unknown as { cert: string }).cert
    const real = serverLeaf(publicCA).cert
    expect([judge(p, HOST, own), judge(p, HOST.toUpperCase(), own), judge(p, HOST, real), judge(p, HOST, '坏的'), judge(p, 'example.test', real)]).toEqual([0, 0, -2, -2, -3])
    const find = new Function(`${p.pac}; return FindProxyForURL`)() as (url: string, host: string) => string
    expect([find('', HOST), find('', 'HOME.test'), find('', 'example.test'), find('', `x.${HOST}`)]).toEqual([
      `PROXY 127.0.0.1:${door.port}`,
      `PROXY 127.0.0.1:${door.port}`,
      'DIRECT',
      'DIRECT'
    ])
  })

  it('一直没有生效时报错，仍只认转发口的证书', async () => {
    const p = new FakePartition()
    await expect(attachDoor(p, door, async () => {})).rejects.toThrow('没有生效')
    expect(judge(p, HOST, serverLeaf(publicCA).cert)).toBe(-2)
    expect(p.calls).not.toContain('verify:default')
  })

  it('拆下时先断开，再恢复系统代理与默认核对', async () => {
    const p = new FakePartition()
    await detachDoor(p)
    expect(p.calls).toEqual(['close', 'proxy:system', 'verify:default'])
    expect(p.verify).toBeNull()
  })

  it('只对转发口的询问给出口令', () => {
    const ask = (info: object): unknown => doorLogin(door, { isProxy: true, host: '127.0.0.1', port: door.port, ...info })
    expect(ask({})).toEqual({ username: DOOR_USER, password: door.secret })
    expect([ask({ isProxy: false }), ask({ port: 1 }), ask({ host: 'example.test' }), doorLogin(null, { isProxy: true, host: '127.0.0.1', port: 1 })]).toEqual([null, null, null, null])
  })
})
