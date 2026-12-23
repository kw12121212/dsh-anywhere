// 最小的 X.509 签发：Node 没有内置能力，本机转发口每次启动要一张一次性的自签证书。只支持 ECDSA P-256 与 SHA-256。
import { X509Certificate, randomBytes, sign } from 'node:crypto'
import type { KeyObject } from 'node:crypto'

function der(tag: number, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts)
  const n = body.length
  const length = n < 0x80 ? [n] : n < 0x100 ? [0x81, n] : [0x82, n >> 8, n & 0xff]
  return Buffer.concat([Buffer.from([tag, ...length]), body])
}

const oid = (hex: string): Buffer => der(0x06, Buffer.from(hex, 'hex'))
const time = (ms: number): Buffer => der(0x17, Buffer.from(`${new Date(ms).toISOString().replace(/[-:T]/g, '').slice(2, 14)}Z`))
const nameOf = (cn: string): Buffer => der(0x30, der(0x31, der(0x30, oid('550403'), der(0x0c, Buffer.from(cn)))))
const DAY = 86_400_000

export interface CertificateRequest {
  subject: string
  issuer: string
  publicKey: KeyObject
  signWith: KeyObject
  dns?: string
  ca?: boolean
  days?: number
}

// issueCertificate 返回 PEM。issuer 必须与签发者证书的名称相同；自签时等于 subject。
export function issueCertificate(r: CertificateRequest): string {
  const algorithm = der(0x30, oid('2a8648ce3d040302'))
  const serial = randomBytes(16)
  serial[0] = (serial[0]! & 0x7f) | 1
  const extensions = [
    ...(r.dns === undefined ? [] : [der(0x30, oid('551d11'), der(0x04, der(0x30, der(0x82, Buffer.from(r.dns)))))]),
    ...(r.ca === true ? [der(0x30, oid('551d13'), der(0x01, Buffer.from([0xff])), der(0x04, der(0x30, der(0x01, Buffer.from([0xff])))))] : [])
  ]
  const now = Date.now()
  const tbs = der(
    0x30,
    der(0xa0, der(0x02, Buffer.from([2]))),
    der(0x02, serial),
    algorithm,
    nameOf(r.issuer),
    der(0x30, time(now - DAY), time(now + (r.days ?? 30) * DAY)),
    nameOf(r.subject),
    r.publicKey.export({ type: 'spki', format: 'der' }),
    ...(extensions.length === 0 ? [] : [der(0xa3, der(0x30, ...extensions))])
  )
  const cert = der(0x30, tbs, algorithm, der(0x03, Buffer.from([0]), sign('sha256', tbs, r.signWith)))
  return new X509Certificate(cert).toString()
}
