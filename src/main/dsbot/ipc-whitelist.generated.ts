// 由 scripts/pixel-ipc-whitelist.mts 生成，勿手工编辑；新增端点须先在 tech/dsbot-api 登记，
// 再改 consumed-endpoints.json 并运行 node scripts/pixel-ipc-whitelist.mts --write。

export interface WhitelistEntry {
  endpoint: string
  rule: string
  kind: 'post' | 'sse'
  payloadKeys: readonly string[]
}

export const IPC_WHITELIST: readonly WhitelistEntry[] = [
  { endpoint: 'hello', rule: 'hello-capabilities', kind: 'post', payloadKeys: ['api'] },
  { endpoint: 'update-check', rule: 'version-baseline-and-degrade', kind: 'post', payloadKeys: [] },
  { endpoint: 'state', rule: 'incremental-sync', kind: 'post', payloadKeys: ['since', 'live'] },
  { endpoint: 'feed', rule: 'feed-rotation-resume-043', kind: 'sse', payloadKeys: [] }
]
