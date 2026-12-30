// 主进程与渲染页共用的类型，不依赖 Node。

export type RouteKind = 'lan' | 'relay' | 'tailscale'

// RoutePreference 是用户选的路线偏好（manual-route-choice）：auto 为自动选路，其余只走那一条。
export type RoutePreference = 'auto' | RouteKind

// RouteFailure 是拨号之后的失败；RouteReason 另含 unavailable：用户固定的路线在这个目标上没有地址，没有拨号。
export type RouteFailure = 'timeout' | 'refused' | 'dns' | 'untrusted' | 'other'
export type RouteReason = RouteFailure | 'unavailable'

// route 是当前的路线，固定路线失败时是用户选的那条；failures 是最近一次没连上时各条路线的原因，只在 offline 与 untrusted 时有。
export interface RouteStatus {
  phase: 'idle' | 'switching' | 'connected' | 'offline' | 'untrusted'
  route: RouteKind | null
  preference: RoutePreference
  failures: Partial<Record<RouteKind, RouteReason>>
}

export type EnrollReason =
  | 'no-lan-address'
  | 'unreachable'
  | 'not-home'
  | 'bad-code'
  // 远程登记的配对码录错次数用尽，或窗口在录入之前关闭。
  | 'pair-rejected'
  | 'declined'
  | 'interrupted'
  | 'bad-reply'
  // 远程登记已在本机保存，但没有得到家里的激活确认：绑定没有完成。
  | 'not-confirmed'

// Pairing 是远程登记预检通过后给用户看的配对码与登记目标，只在内存里，离开等待就清除。
export interface Pairing {
  code: string
  host: string
  label: string
}

export type BindReason = 'no-roots' | 'no-keyring' | 'no-code' | 'other-home' | 'save-failed'

export type HomeProblemKind =
  | 'code-rejected'
  | 'throttled'
  | 'revoked'
  | 'certificate-expired'
  | 'unknown-device'
  | 'key-lost'
  | 'impostor'

// HomeProblem 需要用户处理，不自动重试。
export interface HomeProblem {
  kind: HomeProblemKind
  retryAfterSeconds?: number
  route?: RouteKind
}
