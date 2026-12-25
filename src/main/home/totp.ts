// 动态码（RFC 6238：SHA-1、6 位、30 秒），与 Android core、tools/dsh-authgw 用同一份 testdata/device-auth-vectors.json 核对。
import { createHmac } from 'node:crypto'

export const STEP_MS = 30_000
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

export const totpStep = (epochMs: number): number => Math.floor(epochMs / STEP_MS)

export function totpCode(secret: Buffer, step: number): string {
  const counter = Buffer.alloc(8)
  counter.writeBigInt64BE(BigInt(step))
  const sum = createHmac('sha1', secret).update(counter).digest()
  const value = sum.readUInt32BE(sum[sum.length - 1]! & 0x0f) & 0x7fffffff
  return String(value % 1_000_000).padStart(6, '0')
}

// decodeTotpSecret 解码无填充的 base32，必须恰好是 160 位。
export function decodeTotpSecret(text: string): Buffer | null {
  if (!/^[A-Z2-7]{32}$/.test(text)) return null
  let bits = 0n
  for (const c of text) bits = (bits << 5n) | BigInt(ALPHABET.indexOf(c))
  return Buffer.from(bits.toString(16).padStart(40, '0'), 'hex')
}
