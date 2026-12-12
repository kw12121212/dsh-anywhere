// 像素办公室只读通道与未读存储（delta-tech：electron-layout-security 两条 MODIFIED、
// state-persistence 的 pixel-unread-host-isolated）。t1 空签名；t2/t3 填实现。

export interface UnreadStore {
  read(host: string): ReadonlySet<string>
  markRead(host: string, chatId: string): void
}

export function createUnreadStore(_dir: string): UnreadStore {
  return { read: () => new Set(), markRead: () => undefined }
}

export function teamPayload(state: unknown): Record<string, unknown> { return {} }
export function noticePayload(notice: unknown): Record<string, unknown> { return {} }

export interface Subscription {
  close(): void
}
export interface SubscriptionRegistry {
  subscribe(listener: (payload: unknown) => void): Subscription
  listenerCount(): number
  emit(payload: unknown): void
  dispose(): void
}

export function createSubscriptionRegistry(): SubscriptionRegistry {
  return { subscribe: () => ({ close: () => undefined }), listenerCount: () => 0, emit: () => undefined, dispose: () => undefined }
}
