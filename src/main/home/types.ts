// 主进程与渲染页共用的类型，不依赖 Node。

export type RouteKind = 'lan' | 'relay' | 'tailscale'

export interface RouteStatus {
  phase: 'idle' | 'switching' | 'connected' | 'offline' | 'untrusted'
  route: RouteKind | null
}

export type EnrollReason = 'no-lan-address' | 'unreachable' | 'not-home' | 'bad-code' | 'declined' | 'interrupted' | 'bad-reply'

export type BindReason = 'no-roots' | 'no-keyring' | 'no-code' | 'remote-code' | 'other-home' | 'save-failed'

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
