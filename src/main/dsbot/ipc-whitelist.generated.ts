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
  { endpoint: 'feed', rule: 'feed-rotation-resume-043', kind: 'sse', payloadKeys: [] },
  { endpoint: 'chat', rule: 'chat-recovery-043', kind: 'post', payloadKeys: ['sessionId', 'cursor', 'deliverables'] },
  { endpoint: 'room-chat', rule: 'live-sync-043', kind: 'post', payloadKeys: ['roomId', 'cursor', 'after', 'deliverables'] },
  { endpoint: 'send', rule: 'dsh-agent-endpoints-0310', kind: 'post', payloadKeys: ['sessionId', 'roomId', 'text', 'requestId'] },
  { endpoint: 'new-part', rule: 'chat-recovery-043', kind: 'post', payloadKeys: ['botId', 'sessionId'] },
  { endpoint: 'bot-new-part', rule: 'chat-recovery-043', kind: 'post', payloadKeys: ['botId'] },
  { endpoint: 'run-stats', rule: 'chat-stats-exchange-and-goal-endpoints', kind: 'post', payloadKeys: ['botId'] },
  { endpoint: 'exchange', rule: 'chat-stats-exchange-and-goal-endpoints', kind: 'post', payloadKeys: ['a', 'b'] },
  { endpoint: 'room-progress', rule: 'chat-stats-exchange-and-goal-endpoints', kind: 'post', payloadKeys: ['roomId'] },
  { endpoint: 'room-todo', rule: 'room-board-endpoints-0310', kind: 'post', payloadKeys: ['roomId', 'id', 'done', 'action', 'text'] },
  { endpoint: 'task-note', rule: 'room-board-endpoints-0310', kind: 'post', payloadKeys: ['roomId', 'id', 'text'] },
  { endpoint: 'task-cancel', rule: 'room-board-endpoints-0310', kind: 'post', payloadKeys: ['roomId', 'id'] },
  { endpoint: 'side-new', rule: 'side-chat-and-btw-endpoints', kind: 'post', payloadKeys: ['sessionId'] },
  { endpoint: 'side-ask', rule: 'side-chat-and-btw-endpoints', kind: 'post', payloadKeys: ['sessionId', 'text', 'chatId', 'recent'] },
  { endpoint: 'side-cancel', rule: 'side-chat-and-btw-endpoints', kind: 'post', payloadKeys: ['chatId', 'entryId'] },
  { endpoint: 'side-close', rule: 'side-chat-and-btw-endpoints', kind: 'post', payloadKeys: ['chatId'] },
  { endpoint: 'btw-delete', rule: 'side-chat-and-btw-endpoints', kind: 'post', payloadKeys: ['sessionId', 'cardId'] },
  { endpoint: 'answer-question', rule: 'dock-fields-0310', kind: 'post', payloadKeys: ['sessionId', 'questionId', 'answer'] },
  { endpoint: 'dismiss-question', rule: 'dock-fields-0310', kind: 'post', payloadKeys: ['sessionId'] },
  { endpoint: 'view-reply', rule: 'dock-fields-0310', kind: 'post', payloadKeys: ['sessionId', 'viewId', 'action', 'values'] },
  { endpoint: 'dismiss-view', rule: 'dock-fields-0310', kind: 'post', payloadKeys: ['sessionId'] },
  { endpoint: 'approval-answer', rule: 'dock-fields-0310', kind: 'post', payloadKeys: ['id', 'choice'] },
  { endpoint: 'secret-set', rule: 'dock-fields-0310', kind: 'post', payloadKeys: ['requestId', 'value'] },
  { endpoint: 'secret-allow', rule: 'dock-fields-0310', kind: 'post', payloadKeys: ['requestId'] },
  { endpoint: 'secret-cancel', rule: 'dock-fields-0310', kind: 'post', payloadKeys: ['requestId'] },
  { endpoint: 'connector-request-cancel', rule: 'dock-fields-0310', kind: 'post', payloadKeys: ['requestId'] },
  { endpoint: 'learning-answer', rule: 'dock-fields-0310', kind: 'post', payloadKeys: ['id', 'approve'] },
  { endpoint: 'browser-give-back', rule: 'dock-fields-0310', kind: 'post', payloadKeys: ['botId', 'outcome'] },
  { endpoint: 'computer-app-answer', rule: 'chat-bars-fields-0310', kind: 'post', payloadKeys: ['id', 'choice'] },
  { endpoint: 'computer-stop', rule: 'chat-bars-fields-0310', kind: 'post', payloadKeys: ['botId'] },
  { endpoint: 'resume', rule: 'chat-bars-fields-0310', kind: 'post', payloadKeys: ['botId', 'roomId'] },
  { endpoint: 'recover-session', rule: 'chat-recovery-043', kind: 'post', payloadKeys: ['botId', 'sessionId'] },
  { endpoint: 'stage-image', rule: 'staged-attachments-043', kind: 'post', payloadKeys: ['dataUrl', 'name'] },
  { endpoint: 'stage-file', rule: 'staged-attachments-043', kind: 'post', payloadKeys: ['dataBase64', 'name', 'mediaType'] },
  { endpoint: 'steer', rule: 'queue-steer-043', kind: 'post', payloadKeys: ['sessionId', 'text'] },
  { endpoint: 'create-bot', rule: 'bot-manage-endpoints-0310', kind: 'post', payloadKeys: ['name', 'role', 'instructions', 'color', 'model', 'effort', 'workDir', 'sectionId'] },
  { endpoint: 'update-bot', rule: 'bot-manage-endpoints-0310', kind: 'post', payloadKeys: ['id', 'name', 'role', 'instructions', 'color', 'avatar', 'model', 'effort', 'permission', 'private', 'workDir', 'changeEngine'] },
  { endpoint: 'duplicate-bot', rule: 'bot-manage-endpoints-0310', kind: 'post', payloadKeys: ['id'] },
  { endpoint: 'delete-bot', rule: 'bot-manage-endpoints-0310', kind: 'post', payloadKeys: ['id'] },
  { endpoint: 'set-main', rule: 'bot-manage-endpoints-0310', kind: 'post', payloadKeys: ['id', 'main', 'primary', 'replace'] },
  { endpoint: 'set-flags', rule: 'bot-manage-endpoints-0310', kind: 'post', payloadKeys: ['id', 'pinned', 'hidden', 'sectionId'] },
  { endpoint: 'efforts', rule: 'bot-manage-endpoints-0310', kind: 'post', payloadKeys: ['ref'] },
  { endpoint: 'create-room', rule: 'room-manage-endpoints-0310', kind: 'post', payloadKeys: ['members', 'name', 'admin', 'section', 'sectionId', 'greet'] },
  { endpoint: 'update-room', rule: 'room-manage-endpoints-0310', kind: 'post', payloadKeys: ['id', 'name', 'notice', 'members', 'add', 'remove', 'admin', 'mode', 'permission', 'workDir', 'sectionId'] },
  { endpoint: 'delete-room', rule: 'room-manage-endpoints-0310', kind: 'post', payloadKeys: ['id'] },
  { endpoint: 'avatar-library', rule: 'avatar-library-endpoints-0310', kind: 'post', payloadKeys: ['offset', 'limit'] },
  { endpoint: 'avatar-import', rule: 'avatar-library-endpoints-0310', kind: 'post', payloadKeys: ['items'] },
  { endpoint: 'avatar-delete', rule: 'avatar-library-endpoints-0310', kind: 'post', payloadKeys: ['id'] },
  { endpoint: 'folders', rule: 'folder-endpoints-0310', kind: 'post', payloadKeys: [] },
  { endpoint: 'folder-list', rule: 'folder-endpoints-0310', kind: 'post', payloadKeys: ['path'] },
  { endpoint: 'team-workspace', rule: 'folder-endpoints-0310', kind: 'post', payloadKeys: ['path'] }
]
