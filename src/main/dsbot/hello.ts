// hello 能力握手与 update-check 版本比对（tech/dsbot-api：hello-capabilities、version-baseline-and-degrade）。
// 纯逻辑，与 Android core 的 DsbotHello / DsbotVersions 语义一致。
import { isRecord, type ApiResult } from './api'

// 本客户端理解的 api 版本（与 ds-bot mobile.js 的 API_VERSION 对齐）。
export const CLIENT_API = 1
export const HELLO_PAYLOAD = { api: [CLIENT_API] } as const

// 已测基准（tech/dsbot-api 的 version-baseline-and-degrade；0.4.15 复验见 android/core/src/spike/FINDINGS.md「DS-Bot 0.4.15 与 DSH 0.4.0-rc.1 兼容复验」节）。
export const BASELINE_DS_BOT = '0.4.15'
export const BASELINE_DSH = '0.4.0-rc.1'

// DECLARED：握手成功且协商出共同 api，只认名单内能力；LEGACY：远端无 hello 或读取失败，
// 新能力不可用；INCOMPATIBLE：hello 可用但没有共同 api，新能力不可用并按版本不一致提示。
export type CapabilityMode = 'declared' | 'legacy' | 'incompatible'

export interface Capabilities {
  mode: CapabilityMode
  names: readonly string[]
  boot: string | null
}

export const LEGACY_CAPABILITIES: Capabilities = { mode: 'legacy', names: [], boot: null }

export function capabilitiesFrom(result: ApiResult): Capabilities {
  if (!result.ok || !isRecord(result.value)) {
    return LEGACY_CAPABILITIES
  }
  const value = result.value
  const caps = value['capabilities']
  if (!Array.isArray(caps)) {
    return LEGACY_CAPABILITIES
  }
  const boot = typeof value['boot'] === 'string' ? value['boot'] : null
  const api = typeof value['api'] === 'number' && Number.isInteger(value['api']) ? value['api'] : null
  if (api === null || api > CLIENT_API) {
    return { mode: 'incompatible', names: [], boot }
  }
  return { mode: 'declared', names: caps.filter((c): c is string => typeof c === 'string'), boot }
}

export function hasCapability(caps: Capabilities, name: string): boolean {
  return caps.mode === 'declared' && caps.names.includes(name)
}

// shouldReread：feed 首帧 hello 的 boot 与读取能力时不同即远端已重启；hello 不再带 boot
// 而当前不是 LEGACY，说明远端退回不支持握手的版本，能力集合须作废重读。
export function shouldReread(caps: Capabilities, feedBoot: string | null): boolean {
  return feedBoot === null ? caps.mode !== 'legacy' : feedBoot !== caps.boot
}

export interface RemoteVersions {
  dsBot: string | null
  dsh: string | null
}

export function versionsFrom(result: ApiResult): RemoteVersions | null {
  if (!result.ok || !isRecord(result.value)) {
    return null
  }
  const value = result.value
  const dsh = isRecord(value['dsh']) && typeof value['dsh']['current'] === 'string' ? value['dsh']['current'] : null
  return { dsBot: typeof value['current'] === 'string' ? value['current'] : null, dsh }
}

// versionHint 返回需要显示的版本提示（null 为不提示）：读到的版本与基准不一致，
// 或能力握手不兼容（即使读不到版本也提示）；读不到的一侧显示为 "?"。
export function versionHint(remote: RemoteVersions | null, caps: Capabilities): RemoteVersions | null {
  const mismatch =
    remote !== null &&
    remote.dsBot !== null &&
    remote.dsh !== null &&
    (remote.dsBot !== BASELINE_DS_BOT || remote.dsh !== BASELINE_DSH)
  if (!mismatch && caps.mode !== 'incompatible') {
    return null
  }
  return { dsBot: remote?.dsBot ?? '?', dsh: remote?.dsh ?? '?' }
}
