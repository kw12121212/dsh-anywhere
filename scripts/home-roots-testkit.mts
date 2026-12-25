// 仅供测试：由夹具证书算出固定指纹清单。
import { X509Certificate } from 'node:crypto'
import type { HomeRootFingerprints } from './home-roots.mts'

const sha256 = (pem: string): string => new X509Certificate(pem).fingerprint256.replaceAll(':', '').toLowerCase()

export const pinnedFor = (current: string, backup: string): HomeRootFingerprints => ({ current: sha256(current), backup: sha256(backup) })
