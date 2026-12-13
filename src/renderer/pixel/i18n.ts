// 像素办公室只读骨架的中英双语文案（pixel-office-a11y-minimal：English 模式无未本地化中文）。
// 所有可见文案只从这里取；键与文案一一对应，未本地化中文扫描据此判定。
import { provideShellText } from './shell-text'

export interface ShellStrings {
  appName: string
  openDesks: string
  overviewTitle: string
  floorTitle: (name: string) => string
  roomTitle: (name: string) => string
  back: string
  breadcrumb: string
  members: (n: number) => string
  pendingBadge: string
  scrollable: string
  searchPlaceholder: string
  searchTitle: string
  searchEmpty: string
  needsYouTitle: string
  needsYouTotal: (n: number) => string
  needsYouEmpty: string
  pendingKind: Record<string, string>
  chatPlaceholder: (name: string) => string
  chatPlaceholderBody: string
  roomListLabel: (floor: string) => string
  memberListLabel: (room: string) => string
  floorViewLabel: (floor: string) => string
  botEntry: (name: string) => string
  roomEntry: (name: string, members: number) => string
  statusName: string
  unread: (n: number) => string
  bannerSource: string
  bannerJump: string
  noticeKind: Record<string, string>
  offline: string
  offlinePanelTitle: string
  offlineHint: string
  offlineQueueTitle: string
  offlineQueueEmpty: string
  offlineStatus: Record<string, string>
  offlineSearchTitle: string
  offlineSearchPlaceholder: string
  offlineSearchEmpty: string
  offlineClear: string
  offlineCleared: string
  shortcutSearch: string
  shortcutNeedsYou: string
}

export const SHELL_STRINGS: Record<'zh' | 'en', ShellStrings> = {
  zh: {
    appName: 'DSH Office',
    openDesks: '开放工位区',
    overviewTitle: '整栋楼',
    floorTitle: (name) => `${name} 楼层`,
    roomTitle: (name) => `${name} 房间`,
    back: '返回',
    breadcrumb: '面包屑',
    members: (n) => `${n} 名成员`,
    pendingBadge: '等待处理',
    scrollable: '这一层房间较多，可横向滚动查看全部',
    searchPlaceholder: '搜索房间或 Bot',
    searchTitle: '搜索',
    searchEmpty: '没有匹配的房间或 Bot',
    needsYouTitle: '需要你',
    needsYouTotal: (n) => `共 ${n} 项待处理`,
    needsYouEmpty: '没有待处理的项',
    pendingKind: {
      question: '提问',
      approval: '工具审批',
      secret: '密钥请求',
      connector: '连接器请求',
      learning: '学习审批',
      browser: '浏览器交接'
    },
    chatPlaceholder: (name) => `${name} 的聊天面板`,
    chatPlaceholderBody: '聊天面板由后续变更承接，本阶段只预留位置。',
    roomListLabel: (floor) => `${floor} 的房间列表`,
    memberListLabel: (room) => `${room} 的成员列表`,
    floorViewLabel: (floor) => `${floor} 楼层视图`,
    botEntry: (name) => `${name}（Bot）`,
    roomEntry: (name, members) => `${name}，${members} 名成员`,
    statusName: '状态',
    unread: (n) => `${n} 条未读`,
    bannerSource: '来自',
    bannerJump: '打开',
    noticeKind: { question: '提问', approval: '审批', message: '新消息', group: '群消息', done: '完成' },
    offline: '离线',
    offlinePanelTitle: '离线与缓存',
    offlineHint: '当前离线：发出的消息进入离线队列，恢复在线后按先后顺序补发到原会话。',
    offlineQueueTitle: '离线队列',
    offlineQueueEmpty: '队列是空的',
    offlineStatus: { queued: '排队中', sending: '补发中', failed: '未发出' },
    offlineSearchTitle: '离线消息搜索',
    offlineSearchPlaceholder: '搜索已缓存的消息',
    offlineSearchEmpty: '没有匹配的消息',
    offlineClear: '清除缓存',
    offlineCleared: '缓存已清除，离线队列不受影响',
    shortcutSearch: 'Ctrl/Cmd+K 搜索',
    shortcutNeedsYou: 'Ctrl/Cmd+1 需要你'
  },
  en: {
    appName: 'DSH Office',
    openDesks: 'Open desks',
    overviewTitle: 'Building',
    floorTitle: (name) => `${name} floor`,
    roomTitle: (name) => `${name} room`,
    back: 'Back',
    breadcrumb: 'Breadcrumb',
    members: (n) => `${n} members`,
    pendingBadge: 'Needs you',
    scrollable: 'This floor has many rooms; scroll horizontally to see them all',
    searchPlaceholder: 'Search rooms or bots',
    searchTitle: 'Search',
    searchEmpty: 'No matching room or bot',
    needsYouTitle: 'Needs you',
    needsYouTotal: (n) => `${n} pending item${n === 1 ? '' : 's'}`,
    needsYouEmpty: 'Nothing pending',
    pendingKind: {
      question: 'Question',
      approval: 'Tool approval',
      secret: 'Secret request',
      connector: 'Connector request',
      learning: 'Learning approval',
      browser: 'Browser handoff'
    },
    chatPlaceholder: (name) => `${name} chat panel`,
    chatPlaceholderBody: 'The chat panel arrives in a later change; this stage only reserves the space.',
    roomListLabel: (floor) => `Rooms on ${floor}`,
    memberListLabel: (room) => `Members of ${room}`,
    floorViewLabel: (floor) => `${floor} floor view`,
    botEntry: (name) => `${name} (bot)`,
    roomEntry: (name, members) => `${name}, ${members} members`,
    statusName: 'Status',
    unread: (n) => `${n} unread`,
    bannerSource: 'From',
    bannerJump: 'Open',
    noticeKind: { question: 'Question', approval: 'Approval', message: 'New message', group: 'Room message', done: 'Done' },
    offline: 'Offline',
    offlinePanelTitle: 'Offline & cache',
    offlineHint: 'You are offline. Sent messages join the offline queue and are resent to the same chat in order once back online.',
    offlineQueueTitle: 'Offline queue',
    offlineQueueEmpty: 'The queue is empty',
    offlineStatus: { queued: 'Queued', sending: 'Sending', failed: 'Not sent' },
    offlineSearchTitle: 'Offline message search',
    offlineSearchPlaceholder: 'Search cached messages',
    offlineSearchEmpty: 'No matching message',
    offlineClear: 'Clear cache',
    offlineCleared: 'Cache cleared; the offline queue is untouched',
    shortcutSearch: 'Ctrl/Cmd+K search',
    shortcutNeedsYou: 'Ctrl/Cmd+1 needs you'
  }
}

/** 小人状态的可读名称（与 STATUS_SHAPES 的形状配对，形状加名称双重区分）。 */
export const STATUS_NAMES: Record<'zh' | 'en', Record<string, string>> = {
  zh: { error: '异常', offline: '离线', paused: '暂停', waiting: '等你处理', working: '工作中', done: '完成', idle: '空闲' },
  en: { error: 'Error', offline: 'Offline', paused: 'Paused', waiting: 'Needs you', working: 'Working', done: 'Done', idle: 'Idle' }
}

/** 开放工位区的楼层名。 */
export const OPEN_FLOOR_NAME: Record<'zh' | 'en', string> = { zh: '开放工位区', en: 'Open desks' }

export interface ChatStrings {
  loadEarlier: string
  earliest: string
  empty: string
  inputPlaceholder: string
  send: string
  sending: string
  awaiting: string
  failed: string
  retry: string
  remove: string
  newMessages: (n: number) => string
  jumpBottom: string
  newPart: string
  stats: string
  exchange: string
  close: string
  readOnlyHint: string
  statsEmpty: string
  exchangeEmpty: string
  you: string
  partLabel: (idx: number) => string
  fallbackMember: string
  unknownError: string
  systemEvent: string
  eventLabels: Record<string, string>
  failureLabels: Record<string, string>
  attachFile: string
  downloadFile: string
  loadImage: string
  mentionsLabel: string
  steerSend: string
  stagedCount: (n: number) => string
  stageMissingId: string
  downloadTooLarge: string
  reasonLabels: Record<string, string>
  fileErrorLabels: Record<string, string>
}

export const CHAT_STRINGS: Record<'zh' | 'en', ChatStrings> = {
  zh: {
    loadEarlier: '加载更早',
    earliest: '已到最早',
    empty: '暂无消息',
    inputPlaceholder: '输入消息…',
    send: '发送',
    sending: '发送中',
    awaiting: '已发送等待确认',
    failed: '未发送',
    retry: '点按重试',
    remove: '删除',
    newMessages: (n) => `${n} 条新消息`,
    jumpBottom: '回到最新',
    newPart: '新建分段',
    stats: '运行统计',
    exchange: 'Bot 间消息',
    close: '关闭',
    readOnlyHint: '此 DSH 为只读',
    statsEmpty: '暂无运行统计',
    exchangeEmpty: '暂无 Bot 间消息',
    you: '我',
    partLabel: (idx) => `分段 ${idx + 1}`,
    fallbackMember: '某个 Bot',
    unknownError: '未知错误',
    systemEvent: '系统事件',
    eventLabels: {
      done: '本轮已完成',
      stopped: '本轮已停止',
      working: '成员处理中',
      approval: '等待用户审批',
      failed: '本轮失败',
      missed: '未收到回复',
      lookup: '正在查阅上下文',
      resumed: '已恢复继续',
      cut: '已切入新分段'
    },
    failureLabels: {
      CONTEXT_WINDOW_EXCEEDED: '上下文长度超限',
      RATE_LIMITED: '请求频率受限',
      QUOTA_EXCEEDED: '额度已用尽',
      AUTH_FAILED: '鉴权失败',
      NETWORK_ERROR: '网络异常',
      'bot/unavailable': '服务暂不可用',
      'bot/read-only': '此 DSH 为只读'
    },
    attachFile: '添加附件',
    downloadFile: '下载文件',
    loadImage: '查看图片',
    mentionsLabel: '提及',
    steerSend: '插话发送',
    stagedCount: (n) => `已暂存 ${n} 个附件`,
    stageMissingId: '附件暂存失败：未返回附件标识',
    downloadTooLarge: '文件超过 128 MiB 分块上限，已中止下载',
    reasonLabels: {
      'not-allowed': '请求被拦截或参数无效',
      network: '网络异常，请稍后重试',
      'server-error': '服务端处理失败',
      'auth-expired': '会话已失效，请重新登录',
      forbidden: '无权执行该操作',
      refused: '远端拒绝了该请求',
      timeout: '请求超时'
    },
    fileErrorLabels: {
      'invalid-path': '仅允许访问 /api/file 路径',
      'cross-origin': '已拒绝跨源跳转',
      'redirect-limit': '文件跳转次数过多',
      '413': '文件过大，超出允许上限（413）',
      '404': '文件不存在或已过期（404）',
      '403': '无权访问该文件（403）',
      '401': '会话已失效，请重新登录（401）',
      network: '文件读取失败，请检查网络连接'
    }
  },
  en: {
    loadEarlier: 'Load earlier',
    earliest: 'Beginning of history',
    empty: 'No messages yet',
    inputPlaceholder: 'Type a message...',
    send: 'Send',
    sending: 'Sending',
    awaiting: 'Sent, awaiting confirmation',
    failed: 'Not sent',
    retry: 'Tap to retry',
    remove: 'Delete',
    newMessages: (n) => `${n} new message${n === 1 ? '' : 's'}`,
    jumpBottom: 'Jump to latest',
    newPart: 'New part',
    stats: 'Run stats',
    exchange: 'Bot exchanges',
    close: 'Close',
    readOnlyHint: 'This DSH is read-only',
    statsEmpty: 'No run stats available',
    exchangeEmpty: 'No bot exchanges yet',
    you: 'You',
    partLabel: (idx) => `Part ${idx + 1}`,
    fallbackMember: 'Some Bot',
    unknownError: 'Unknown error',
    systemEvent: 'System event',
    eventLabels: {
      done: 'Round completed',
      stopped: 'Round stopped',
      working: 'Member working',
      approval: 'Waiting for approval',
      failed: 'Round failed',
      missed: 'Reply missed',
      lookup: 'Looking up context',
      resumed: 'Resumed',
      cut: 'Cut to new part'
    },
    failureLabels: {
      CONTEXT_WINDOW_EXCEEDED: 'Context window exceeded',
      RATE_LIMITED: 'Rate limited',
      QUOTA_EXCEEDED: 'Quota exceeded',
      AUTH_FAILED: 'Authentication failed',
      NETWORK_ERROR: 'Network error',
      'bot/unavailable': 'Service unavailable',
      'bot/read-only': 'This DSH is read-only'
    },
    attachFile: 'Attach file',
    downloadFile: 'Download file',
    loadImage: 'View image',
    mentionsLabel: 'Mentions',
    steerSend: 'Steer',
    stagedCount: (n) => `${n} attachment${n === 1 ? '' : 's'} staged`,
    stageMissingId: 'Attachment staging failed: missing attachment ID',
    downloadTooLarge: 'File exceeds 128 MiB chunk limit, download aborted',
    reasonLabels: {
      'not-allowed': 'Request blocked or invalid parameters',
      network: 'Network error, please try again',
      'server-error': 'Server error',
      'auth-expired': 'Session expired, please sign in again',
      forbidden: 'Permission denied',
      refused: 'Request refused by remote',
      timeout: 'Request timed out'
    },
    fileErrorLabels: {
      'invalid-path': 'Only /api/file paths are allowed',
      'cross-origin': 'Cross-origin redirect blocked',
      'redirect-limit': 'Too many redirects',
      '413': 'File too large (413)',
      '404': 'File not found or expired (404)',
      '403': 'Access denied (403)',
      '401': 'Session expired, please sign in again (401)',
      network: 'Failed to fetch file, check network'
    }
  }
}

export interface RoomObjectsStrings {
  boardTab: string
  todosTab: string
  goalTab: string
  membersTab: string
  closePanel: string
  openTasks: string
  historyTasks: string
  noTasks: string
  addNote: string
  notePlaceholder: string
  cancelTask: string
  confirmCancel: string
  todoPlaceholder: string
  addTodo: string
  clearDone: string
  removeTodo: string
  noTodos: string
  goalEmpty: string
  progressTitle: string
  progressEmpty: string
  noticeTitle: string
  noticeEmpty: string
  taskStatus: Record<string, string>
}

export const ROOM_OBJECTS_STRINGS: Record<'zh' | 'en', RoomObjectsStrings> = {
  zh: {
    boardTab: '白板',
    todosTab: '便签墙',
    goalTab: '目标与进度',
    membersTab: '成员',
    closePanel: '收起',
    openTasks: '进行中',
    historyTasks: '历史',
    noTasks: '暂无任务',
    addNote: '加备注',
    notePlaceholder: '输入备注…',
    cancelTask: '取消任务',
    confirmCancel: '确认取消',
    todoPlaceholder: '新增待办…',
    addTodo: '添加',
    clearDone: '清已完成',
    removeTodo: '删除',
    noTodos: '暂无待办',
    goalEmpty: '暂无群目标',
    progressTitle: '群进度',
    progressEmpty: '当前无进行中轮次',
    noticeTitle: '群公告',
    noticeEmpty: '暂无公告',
    taskStatus: { active: '进行中', review: '待复核', blocked: '受阻', done: '已完成', cancelled: '已取消' }
  },
  en: {
    boardTab: 'Whiteboard',
    todosTab: 'Sticky Notes',
    goalTab: 'Goal & Progress',
    membersTab: 'Members',
    closePanel: 'Close',
    openTasks: 'Open',
    historyTasks: 'History',
    noTasks: 'No tasks',
    addNote: 'Add note',
    notePlaceholder: 'Write a note...',
    cancelTask: 'Cancel task',
    confirmCancel: 'Confirm cancel',
    todoPlaceholder: 'Add a to-do...',
    addTodo: 'Add',
    clearDone: 'Clear done',
    removeTodo: 'Remove',
    noTodos: 'No to-dos',
    goalEmpty: 'No group goal',
    progressTitle: 'Room progress',
    progressEmpty: 'No active round',
    noticeTitle: 'Group notice',
    noticeEmpty: 'No notice',
    taskStatus: { active: 'Active', review: 'Review', blocked: 'Blocked', done: 'Done', cancelled: 'Cancelled' }
  }
}

export interface SideChatStrings {
  title: string
  openBtn: string
  newBtn: string
  askPlaceholder: string
  askBtn: string
  cancelBtn: string
  closeBtn: string
  empty: string
  answering: string
  btwLabel: string
  btwDelete: string
}

export const SIDE_CHAT_STRINGS: Record<'zh' | 'en', SideChatStrings> = {
  zh: {
    title: '旁路提问',
    openBtn: '旁路',
    newBtn: '新建旁路',
    askPlaceholder: '向旁路提问…',
    askBtn: '提问',
    cancelBtn: '取消',
    closeBtn: '关闭旁路',
    empty: '暂无旁路问答',
    answering: '作答中…',
    btwLabel: '插话卡',
    btwDelete: '删除插话卡'
  },
  en: {
    title: 'Side chat',
    openBtn: 'Side chat',
    newBtn: 'New side chat',
    askPlaceholder: 'Ask in side chat...',
    askBtn: 'Ask',
    cancelBtn: 'Cancel',
    closeBtn: 'Close side chat',
    empty: 'No side chat entries yet',
    answering: 'Answering...',
    btwLabel: 'BTW card',
    btwDelete: 'Delete BTW card'
  }
}

export interface ViewCardStrings {
  degradedTitle: string
  degradedHint: string
  chartLabel: string
  sourcesLabel: string
  dismissLabel: string
  readOnlyControl: string
}

export const VIEW_CARD_STRINGS: Record<'zh' | 'en', ViewCardStrings> = {
  zh: {
    degradedTitle: '卡片已降级为只读摘要',
    degradedHint: '内容超限或格式不完整，已安全降级显示。',
    chartLabel: '图表',
    sourcesLabel: '来源',
    dismissLabel: '关闭卡片',
    readOnlyControl: '只读预览'
  },
  en: {
    degradedTitle: 'Card degraded to read-only summary',
    degradedHint: 'Content exceeded limits or was malformed; shown safely as summary.',
    chartLabel: 'Chart',
    sourcesLabel: 'Sources',
    dismissLabel: 'Dismiss card',
    readOnlyControl: 'Read-only preview'
  }
}

export interface ApprovalStrings {
  allow: string
  reject: string
  submit: string
  cancel: string
  dismiss: string
  done: string
  skip: string
  deny: string
  once: string
  always: string
  stopComputer: string
  newPart: string
  resume: string
  recoverSession: string
  secretPlaceholder: string
  readOnlyHint: string
  withheldPrefix: string
  stopMember: string
  stopRoom: string
  resumeWork: string
  cancelWork: string
  resumeRoomPause: string
  externalSecretHint: string
  approveMail: string
  rejectMail: string
  approveLearning: string
  rejectLearning: string
  muteSound: string
  unmuteSound: string
  offlineQueued: string
  questionTitle: string
  planReview: string
  reviewing: string
  reviewReturnedPrefix: string
  expired: string
  customAnswerPlaceholder: string
  staleHint: string
  fileTooLong: string
  fileTooShort: string
  controlTitle: string
  computerAsk: (app: string) => string
  computerOperating: (app: string | null) => string
  modelBlocked: (code: string) => string
  contextOverflow: string
  sessionMissing: string
  learningSkill: string
  learningAgents: string
  reasonLabels: Record<string, string>
}

export const APPROVAL_STRINGS: Record<'zh' | 'en', ApprovalStrings> = {
  zh: {
    allow: '允许',
    reject: '拒绝',
    submit: '提交',
    cancel: '取消',
    dismiss: '忽略',
    done: '已完成',
    skip: '跳过',
    deny: '拒绝',
    once: '仅本次',
    always: '始终允许',
    stopComputer: '停止电脑操作',
    newPart: '新建分段',
    resume: '重试',
    recoverSession: '找回会话',
    secretPlaceholder: '输入密钥值（不回显、不落日志）',
    readOnlyHint: '此 DSH 为只读',
    withheldPrefix: '已由外部渠道接管：',
    stopMember: '停止成员工作',
    stopRoom: '停止群工作',
    resumeWork: '继续工作',
    cancelWork: '取消工作',
    resumeRoomPause: '恢复群接力',
    externalSecretHint: '外部托管密钥，不可替换值',
    approveMail: '允许发信',
    rejectMail: '拒绝发信',
    approveLearning: '批准学习',
    rejectLearning: '拒绝学习',
    muteSound: '静音',
    unmuteSound: '取消静音',
    offlineQueued: '离线排队中',
    questionTitle: '提问',
    planReview: '计划审阅',
    reviewing: '正在复核',
    reviewReturnedPrefix: '已退回给你：',
    expired: '已到时限，仅可查看',
    customAnswerPlaceholder: '输入你的回答',
    staleHint: '该项已变化，已为你刷新',
    fileTooLong: '内容超过 16384 字符',
    fileTooShort: '内容不足 4 个字符',
    controlTitle: '工作管控',
    computerAsk: (app) => `请求使用 ${app}`,
    computerOperating: (app) => (app === null ? '正在操作电脑' : `正在操作 ${app}`),
    modelBlocked: (code) => (code === '' ? '模型不可用' : `模型不可用（${code}）`),
    contextOverflow: '上下文已溢出',
    sessionMissing: '会话已丢失',
    learningSkill: '学习：技能',
    learningAgents: '学习：agents 文件',
    reasonLabels: {
      'not-allowed': '请求被拦截或参数无效',
      network: '网络异常，请稍后重试',
      'server-error': '服务端处理失败',
      'auth-expired': '会话已失效，请重新登录',
      'forbidden-host': 'DSH 拒绝了请求的 Host 或 Origin',
      'path-defect': '请求路径构造错误',
      unsupported: '此远端版本不支持',
      refused: '远端拒绝了该请求',
      timeout: '请求超时'
    }
  },
  en: {
    allow: 'Allow',
    reject: 'Reject',
    submit: 'Submit',
    cancel: 'Cancel',
    dismiss: 'Dismiss',
    done: 'Done',
    skip: 'Skip',
    deny: 'Deny',
    once: 'Once',
    always: 'Always',
    stopComputer: 'Stop computer',
    newPart: 'New part',
    resume: 'Retry',
    recoverSession: 'Recover session',
    secretPlaceholder: 'Enter secret value (never echoed or logged)',
    readOnlyHint: 'This DSH is read-only',
    withheldPrefix: 'Withheld by external channel: ',
    stopMember: 'Stop member',
    stopRoom: 'Stop room',
    resumeWork: 'Resume work',
    cancelWork: 'Cancel work',
    resumeRoomPause: 'Resume room',
    externalSecretHint: 'Externally managed secret (value cannot be replaced)',
    approveMail: 'Approve mail',
    rejectMail: 'Reject mail',
    approveLearning: 'Approve learning',
    rejectLearning: 'Reject learning',
    muteSound: 'Mute sound',
    unmuteSound: 'Unmute sound',
    offlineQueued: 'Queued offline',
    questionTitle: 'Question',
    planReview: 'Plan review',
    reviewing: 'Reviewing',
    reviewReturnedPrefix: 'Returned to you: ',
    expired: 'Deadline passed (read-only)',
    customAnswerPlaceholder: 'Type your answer',
    staleHint: 'This item changed; state refreshed',
    fileTooLong: 'Value exceeds 16384 characters',
    fileTooShort: 'Value needs at least 4 characters',
    controlTitle: 'Work control',
    computerAsk: (app) => `Wants to use ${app}`,
    computerOperating: (app) => (app === null ? 'Operating the computer' : `Operating ${app}`),
    modelBlocked: (code) => (code === '' ? 'Model unavailable' : `Model unavailable (${code})`),
    contextOverflow: 'Context overflow',
    sessionMissing: 'Session missing',
    learningSkill: 'Learning: skill',
    learningAgents: 'Learning: agents file',
    reasonLabels: {
      'not-allowed': 'Request blocked or invalid parameters',
      network: 'Network error, please try again',
      'server-error': 'Server error',
      'auth-expired': 'Session expired, please sign in again',
      'forbidden-host': 'DSH rejected the Host or Origin',
      'path-defect': 'Malformed request path',
      unsupported: 'Not supported by this remote version',
      refused: 'Request refused by remote',
      timeout: 'Request timed out'
    }
  }
}

export interface RichStrings {
  toolSteps: (n: number) => string
  readFull: string
  collapse: string
  closeImage: string
  enlargeImage: string
  sandboxTitle: string
  downloadFile: string
}

export const RICH_STRINGS: Record<'zh' | 'en', RichStrings> = {
  zh: {
    toolSteps: (n) => `工具步骤（${n}）`,
    readFull: '阅读全文',
    collapse: '收起',
    closeImage: '关闭大图',
    enlargeImage: '点击放大图片',
    sandboxTitle: '沙箱 HTML 卡片',
    downloadFile: '下载文件'
  },
  en: {
    toolSteps: (n) => `Tool steps (${n})`,
    readFull: 'Read full text',
    collapse: 'Collapse',
    closeImage: 'Close image',
    enlargeImage: 'Click to enlarge image',
    sandboxTitle: 'Sandboxed HTML card',
    downloadFile: 'Download file'
  }
}

// 文案表就位后注入给纯视图模型（shell.ts 不能反向 import 文案表，否则循环引用）
provideShellText({ status: STATUS_NAMES, open: OPEN_FLOOR_NAME })
