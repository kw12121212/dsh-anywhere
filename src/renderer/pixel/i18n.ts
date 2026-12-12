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

// 文案表就位后注入给纯视图模型（shell.ts 不能反向 import 文案表，否则循环引用）
provideShellText({ status: STATUS_NAMES, open: OPEN_FLOOR_NAME })
