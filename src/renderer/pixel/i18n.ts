// 像素办公室只读骨架的中英双语文案（pixel-office-a11y-minimal：English 模式无未本地化中文）。
// 所有可见文案只从这里取；键与文案一一对应，未本地化中文扫描据此判定。
import { provideShellText } from './shell-text'
import type { CropSpecies } from './farm-crops'

export interface ShellStrings {
  appName: string
  openDesks: string
  /** 小镇全景（两级导航：小镇全景 → 建筑内部）的页面标题；面包屑首项、画布可读名称另有专键。 */
  overviewTitle: string
  /** 面包屑首项「小镇」。 */
  townCrumb: string
  /** 小镇全景画布的可读名称。 */
  townViewLabel: string
  /** 建筑内部画布的可读名称。 */
  roomViewLabel: (room: string) => string
  /** 街区跳转控件的可读名称与三个选项文案（整镇、广场、某街区的建筑数）。 */
  blockJump: string
  townWhole: string
  plazaLabel: string
  blockEntry: (name: string, count: number) => string
  /** 街区在 DOM 列表里的标题与建筑列表的可读名称；街区缺名时的通用名称。 */
  blockFallback: string
  blockListLabel: (block: string) => string
  /** 小镇全景里「有人工作」的列表徽标，与等待处理徽标并列。 */
  workingBadge: string
  /** 面包屑「小镇 › 建筑名」里的分隔符，只作视觉呈现（aria-hidden）。 */
  crumbSeparator: string
  /** 把可读名称的几段拼成一句：中文用全角逗号，English 用逗号加空格（界面代码不硬编码标点）。 */
  joinLabels: (parts: readonly string[]) => string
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
  /** 聊天对话框（electron-office-fullscreen-scene）：可读名称、收起/展开与快捷键提示、页签、头像与建筑招牌。 */
  chatDialogAria: (name: string) => string
  chatDialogToggle: string
  chatDialogCollapse: string
  chatDialogExpand: string
  chatDialogShortcutHint: string
  chatDialogTabsLabel: string
  chatDialogChatTab: string
  chatDialogMembersTab: string
  chatDialogObjectsTab: string
  avatarAria: (name: string) => string
  roomSignAria: (room: string, members: number) => string
  roomListLabel: (floor: string) => string
  memberListLabel: (room: string) => string
  botEntry: (name: string) => string
  /** 房间内部说话气泡的可读名称（electron-office-speech-bubbles）：读出发言者与内容；空白气泡说明正在发言。 */
  speechBubbleAria: (name: string, text: string) => string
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
  /** 离线队列占用（electron-offline-first）：条数 / 上限与附件字节 / 上限。 */
  offlineQueueUsage: (count: number, maxCount: number, bytesText: string, maxBytesText: string) => string
  offlineAttachmentsLabel: string
  offlineRetry: string
  offlineRemove: string
  offlineClearAttachments: string
  offlineClearAttachmentsAsk: string
  offlineClearAttachmentsConfirm: string
  offlineCancel: string
  offlineAttachmentsCleared: string
  shortcutSearch: string
  shortcutNeedsYou: string
  /** 面包屑缺名时的通用名称（房间 / Bot），绝不回退到原始 id。 */
  roomFallback: string
  chatFallback: string
  /** 顶栏「需要你」图标按钮的可读名称（有待处理项时带数量）。 */
  needsYouButton: (n: number | null) => string
  /** 场景可点热区里四类对象的可读名称（electron-office-scene-hit-targets）；房间与 Bot 的可读名称复用 roomEntry 与 botEntry。 */
  hitWhiteboard: string
  hitStickyWall: string
  hitGoalBar: string
  hitNameplate: string
  /** 玩家化身走到村民相邻格时的非聚焦提示（pixel-office-player-avatar）。 */
  avatarTalk: string
  /** 公告栏（pixel-town-bulletin-board）：小镇全景的热区可读名称（含待处理总数）、浮层标题 / 总数 / 空状态、纸条可读名称与只读提示。 */
  bulletinTitle: string
  bulletinBoardLabel: (n: number) => string
  bulletinTotal: (n: number) => string
  bulletinEmpty: string
  bulletinPaperAria: (title: string, kindLabel: string, summary: string) => string
  bulletinReadOnlyHint: string
  /** 玩家化身走到公告栏相邻格时的非聚焦提示。 */
  avatarBulletin: string
  // 小镇发展（pixel-town-development）：社区告示牌热区与化身提示、六个项目名（项目表 nameKey）
  avatarProjects: string
  townProjectFountain: string
  townProjectSlabs: string
  townProjectLamps: string
  townProjectFlowerbeds: string
  townProjectSigns: string
  townProjectArch: string
  /** 社区告示牌热区的可读名称（pixel-town-development）。 */
  projectBoardLabel: string
  /** 社区告示浮层（TownProjectsPanel）：标题、关闭、累计数、已完成标题与门槛、空态、下一个项目、进度可读名与文字、全完成。 */
  projectsTitle: string
  projectsClose: string
  projectsTotal: (total: number) => string
  projectsCompletedHeading: string
  projectsThreshold: (threshold: number) => string
  projectsEmpty: string
  projectsNextHeading: string
  projectsProgressAria: (name: string) => string
  projectsProgressText: (current: number, threshold: number) => string
  projectsAllDone: string
  /** 村民好感度（pixel-town-friendship）：心数的可读名称与可见文字（n/10）、成员名片的两行计数与本机推算说明。 */
  friendshipHeartsAria: (hearts: number) => string
  friendshipHeartsText: (hearts: number) => string
  friendshipCompleted: (count: number) => string
  friendshipInteractionDays: (days: number) => string
  growthLocalNote: string
  /** 小镇日历（pixel-town-calendar）：化身相邻提示，以及移植自 Android core Schedules.kt 的日程时间规则文案（注入 now 与时区）。 */
  avatarCalendar: string
  /** 日程状态：启用 / 已暂停（不只靠颜色表达）。 */
  calendarStatusActive: string
  calendarStatusPaused: string
  /** 周一到周日的星期名（月视图周一起始）。 */
  calendarWeekdays: readonly string[]
  /** 一到十二月的短月份名（中文为「1月」形态）。 */
  calendarMonthShort: readonly string[]
  calendarDateLabel: (month: number, day: number) => string
  calendarDateWithYear: (year: number, month: number, day: number) => string
  /** 月日与时刻（网页端 dayAndTime）。 */
  calendarDayTime: (dateLabel: string, time: string) => string
  /** 多个名字的连接（星期名等）。 */
  calendarJoinNames: (names: readonly string[]) => string
  /** 任务时区与本地时区不同时的时间规则后缀。 */
  calendarZoneSuffix: (zone: string) => string
  calendarEveryDayAt: (time: string) => string
  calendarEveryWeekdayAt: (time: string) => string
  calendarEveryWeekendAt: (time: string) => string
  calendarEveryDaysAt: (names: string, time: string) => string
  calendarOnSchedule: (expression: string) => string
  calendarCustomSchedule: string
  calendarOnceAt: (time: string) => string
  calendarOnce: string
  calendarEveryDay: string
  calendarEveryDays: (n: number) => string
  calendarEveryHour: string
  calendarEveryHours: (n: number) => string
  calendarEveryMinute: string
  calendarEveryMinutes: (n: number) => string
  /** 下次运行（网页端 nextText）：已逾期 / 下次 / 已结束。 */
  calendarOverdueAt: (time: string) => string
  calendarNextAt: (time: string) => string
  calendarFinished: string
  /** 日历浮层（CalendarPanel）：标题、关闭、切月、月份、可读名称、筛选、空态与降级。 */
  calendarTitle: string
  /** 小镇全景日历牌热区的可读名称。 */
  calendarBoardLabel: string
  // 农场（pixel-town-farm-map）：11 个作物与果树形态 labelKey 的文案，以及农场视图、入口、路牌、面包屑、空态、列表、私聊任务卡文案
  farmCropSeedling: string
  farmCropSprout: string
  farmCropLarge: string
  farmCropHeading: string
  farmCropMature: string
  farmCropYellowing: string
  farmCropWithered: string
  farmTreeSapling: string
  farmTreeLeafy: string
  farmTreeBlossom: string
  farmTreeFruiting: string
  farmViewLabel: string
  farmEntry: string
  farmSignLabel: string
  farmCrumb: string
  farmEmpty: string
  farmCropListLabel: string
  farmPlotLabel: (roomName: string) => string
  farmCropAria: (roomName: string, formLabel: string, goal: string) => string
  farmTreeLabel: (roomName: string, treeLabel: string) => string
  farmGardenLabel: string
  farmPrivateCardTitle: string
  farmOpenChat: string
  farmPrivateUntitled: string
  farmTimeUnknown: string
  farmUnknownBot: string
  /** 只读私聊任务卡的字段名与关闭按钮（pixel-town-farm-map）。 */
  farmStatusLabel: string
  farmTimeStarted: string
  farmTimeUpdated: string
  farmOwnerBot: string
  farmCloseCard: string
  // —— 收获与出货箱（pixel-town-harvest）——
  /** 6 种作物名（键按 CROP_SPECIES）。 */
  farmSpecies: Record<CropSpecies, string>
  /** 可收获状态的文字（不只靠颜色）。 */
  farmHarvestable: string
  /** 农场化身相邻成熟作物 / 出货箱时的头顶提示（非聚焦、不进 Tab）。 */
  farmHarvestPrompt: string
  farmBinPrompt: string
  /** 收获按钮的可读名称：含群名（菜园为菜园名）与作物种类。 */
  farmHarvestAria: (roomName: string, species: string) => string
  /** 正常动态效果下收获时的 DOM 动画文字（aria-hidden）；出货箱新增物提示。 */
  farmHarvestEffect: string
  farmBinCue: string
  farmBinButton: string
  farmBinTitle: string
  farmBinToday: string
  farmBinYesterday: string
  /** 出货箱面板的一行：种类名与计数（farm-map 无计数条款的唯一例外）。 */
  farmBinRow: (species: string, count: number) => string
  farmBinEmpty: string
  farmBinClose: string
  calendarClose: string
  calendarPrevMonth: string
  calendarNextMonth: string
  calendarMonthLabel: (year: number, month: number) => string
  /** 日期按钮的可读名称：含日期与日程数（0 项也写明）。 */
  calendarDayAria: (dateLabel: string, count: number) => string
  calendarOwnerFilterLabel: string
  calendarAllOwners: string
  calendarEmptyDay: string
  calendarLoading: string
  calendarUnsupported: string
  calendarDisabled: string
  calendarLoadFailed: string
  /** 日程按钮的可读名称：时刻、标题、所属与状态。 */
  calendarScheduleAria: (title: string, time: string, owner: string, status: string) => string
  calendarUnassigned: string
  /** 带 roomId 的 Bot 任务行内注明所在群聊。 */
  calendarBotInRoom: (botName: string, roomName: string) => string
  /** 信箱与小镇日报（pixel-town-daily-news）：信箱热区的可读名称、化身相邻提示，以及日报浮层的标题、关闭、日期按钮、回看注记、四栏标题与内容、空态与等待时长。 */
  mailboxLabel: string
  avatarMailbox: string
  dailyNewsTitle: string
  dailyNewsClose: string
  dailyNewsDaysLabel: string
  dailyNewsDayTab: (dateLabel: string, isToday: boolean) => string
  dailyNewsLookbackNote: string
  dailyNewsHarvestHeading: string
  dailyNewsPendingHeading: string
  dailyNewsScheduleHeading: string
  dailyNewsNewsHeading: string
  dailyNewsHarvestEmpty: string
  dailyNewsHarvestCount: (count: number) => string
  dailyNewsUnassigned: string
  dailyNewsPendingTotal: (total: number) => string
  dailyNewsPendingWaiting: (duration: string) => string
  dailyNewsDuration: (ms: number) => string
  dailyNewsPendingNone: string
  dailyNewsSchedulesTotal: (count: number) => string
  dailyNewsScheduleNearest: (time: string, title: string) => string
  dailyNewsSchedulesNone: string
  dailyNewsUntitled: string
  dailyNewsHeartNews: (name: string, hearts: number) => string
  dailyNewsNewsEmpty: string
}

/** 等待时长的天 / 小时 / 分钟分解（不足一天、一小时、一分钟的段舍去；非法或负数按 0）。 */
function durationParts(ms: number): { days: number; hours: number; minutes: number } {
  const total = typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 60000) : 0
  return { days: Math.floor(total / 1440), hours: Math.floor((total % 1440) / 60), minutes: total % 60 }
}

export const SHELL_STRINGS: Record<'zh' | 'en', ShellStrings> = {
  zh: {
    appName: 'DSH Office',
    openDesks: '开放工位区',
    overviewTitle: '小镇全景',
    townCrumb: '小镇',
    townViewLabel: '小镇全景',
    roomViewLabel: (room) => `${room} 建筑内部`,
    blockJump: '街区跳转',
    townWhole: '整镇',
    plazaLabel: '广场',
    blockEntry: (name, count) => `${name}，${count} 栋建筑`,
    blockFallback: '街区',
    blockListLabel: (block) => `${block} 的建筑列表`,
    workingBadge: '有人工作',
    crumbSeparator: '›',
    joinLabels: (parts) => parts.filter((part) => part !== '').join('，'),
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
    chatDialogAria: (name) => `${name} 的聊天对话框`,
    chatDialogToggle: '收起或展开聊天对话框',
    chatDialogCollapse: '收起聊天对话框',
    chatDialogExpand: '展开聊天对话框',
    chatDialogShortcutHint: '快捷键 Ctrl/Cmd+Shift+D',
    chatDialogTabsLabel: '聊天对话框页签',
    chatDialogChatTab: '聊天',
    chatDialogMembersTab: '成员',
    chatDialogObjectsTab: '房间对象',
    avatarAria: (name) => `${name} 的头像`,
    roomSignAria: (room, members) => `${room} 的建筑招牌，${members} 名成员`,
    roomListLabel: (floor) => `${floor} 的房间列表`,
    memberListLabel: (room) => `${room} 的成员列表`,
    botEntry: (name) => `${name}（Bot）`,
    speechBubbleAria: (name, text) => (text === '' ? `${name} 正在发言` : `${name} 说：${text}`),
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
    offlineQueueUsage: (count, maxCount, bytesText, maxBytesText) => `队列 ${count}/${maxCount} 条 · 附件 ${bytesText}/${maxBytesText}`,
    offlineAttachmentsLabel: '附件',
    offlineRetry: '重试',
    offlineRemove: '删除',
    offlineClearAttachments: '清除离线附件队列',
    offlineClearAttachmentsAsk: '将删除队列中的全部附件（补发中的保留），文字消息与缓存不受影响。',
    offlineClearAttachmentsConfirm: '确认清除',
    offlineCancel: '取消',
    offlineAttachmentsCleared: '离线附件队列已清除，文字队列与缓存不受影响',
    shortcutSearch: 'Ctrl/Cmd+K 搜索',
    shortcutNeedsYou: 'Ctrl/Cmd+1 需要你',
    roomFallback: '房间',
    chatFallback: 'Bot',
    needsYouButton: (n) => (n === null || n === 0 ? '需要你' : `需要你（${n}）`),
    hitWhiteboard: '白板',
    hitStickyWall: '便签墙',
    hitGoalBar: '目标条',
    hitNameplate: '成员名牌',
    avatarTalk: '对话',
    bulletinTitle: '公告栏',
    bulletinBoardLabel: (n) => (n === 0 ? '公告栏，没有待处理项' : `公告栏，${n} 项待处理`),
    bulletinTotal: (n) => `共 ${n} 项求助`,
    bulletinEmpty: '公告栏上没有求助纸条',
    bulletinPaperAria: (title, kindLabel, summary) => `${title}的${kindLabel}：${summary}`,
    bulletinReadOnlyHint: '此 DSH 为只读',
    avatarBulletin: '查看公告栏',
    avatarProjects: '查看社区告示',
    townProjectFountain: '广场喷泉',
    townProjectSlabs: '主路石板',
    townProjectLamps: '点亮路灯',
    townProjectFlowerbeds: '广场花坛',
    townProjectSigns: '金色招牌',
    townProjectArch: '镇口拱门',
    projectBoardLabel: '社区告示',
    projectsTitle: '社区告示',
    projectsClose: '关闭',
    projectsTotal: (total) => `全镇累计完成任务 ${total} 个`,
    projectsCompletedHeading: '已完成的项目',
    projectsThreshold: (threshold) => `门槛 ${threshold}`,
    projectsEmpty: '还没有完成的项目',
    projectsNextHeading: '下一个项目',
    projectsProgressAria: (name) => `${name} 的进度`,
    projectsProgressText: (current, threshold) => `${current} / ${threshold}`,
    projectsAllDone: '所有项目已完成',
    friendshipHeartsAria: (hearts) => `好感度：${hearts}/10 颗心`,
    friendshipHeartsText: (hearts) => `${hearts}/10`,
    friendshipCompleted: (count) => `一起完成的任务：${count}`,
    friendshipInteractionDays: (days) => `来往天数：${days}`,
    growthLocalNote: '数值来自本机推算',
    avatarCalendar: '查看日历',
    calendarStatusActive: '启用',
    calendarStatusPaused: '已暂停',
    calendarWeekdays: ['周一', '周二', '周三', '周四', '周五', '周六', '周日'],
    calendarMonthShort: ['1月', '2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月', '10月', '11月', '12月'],
    calendarDateLabel: (month, day) => `${month}月${day}日`,
    calendarDateWithYear: (year, month, day) => `${year}年${month}月${day}日`,
    calendarDayTime: (dateLabel, time) => `${dateLabel} ${time}`,
    calendarJoinNames: (names) => names.join('、'),
    calendarZoneSuffix: (zone) => `（${zone}）`,
    calendarEveryDayAt: (time) => `每天 ${time}`,
    calendarEveryWeekdayAt: (time) => `每个工作日 ${time}`,
    calendarEveryWeekendAt: (time) => `每个周末 ${time}`,
    calendarEveryDaysAt: (names, time) => `每${names} ${time}`,
    calendarOnSchedule: (expression) => `按计划 ${expression}`,
    calendarCustomSchedule: '自定义计划',
    calendarOnceAt: (time) => `一次，${time}`,
    calendarOnce: '一次',
    calendarEveryDay: '每天',
    calendarEveryDays: (n) => `每 ${n} 天`,
    calendarEveryHour: '每小时',
    calendarEveryHours: (n) => `每 ${n} 小时`,
    calendarEveryMinute: '每分钟',
    calendarEveryMinutes: (n) => `每 ${n} 分钟`,
    calendarOverdueAt: (time) => `已逾期：${time}`,
    calendarNextAt: (time) => `下次：${time}`,
    calendarFinished: '已结束',
    calendarTitle: '日历',
    calendarBoardLabel: '日历牌',
    farmCropSeedling: '幼苗',
    farmCropSprout: '抽枝',
    farmCropLarge: '大株',
    farmCropHeading: '结穗',
    farmCropMature: '成熟',
    farmCropYellowing: '发黄',
    farmCropWithered: '枯萎',
    farmTreeSapling: '幼苗',
    farmTreeLeafy: '长叶',
    farmTreeBlossom: '开花',
    farmTreeFruiting: '结果',
    farmViewLabel: '农场',
    farmEntry: '进入农场',
    farmSignLabel: '农场路牌',
    farmCrumb: '农场',
    farmEmpty: 'Bot 接到任务后这里会长出作物',
    farmCropListLabel: '农场作物',
    farmPlotLabel: (roomName) => `${roomName}的田垄`,
    farmCropAria: (roomName, formLabel, goal) => `${roomName}的${formLabel}作物：${goal}`,
    farmTreeLabel: (roomName, treeLabel) => `${roomName}的果树（${treeLabel}）`,
    farmGardenLabel: '私聊菜园',
    farmPrivateCardTitle: '私聊任务',
    farmOpenChat: '打开私聊',
    farmPrivateUntitled: '未命名任务',
    farmTimeUnknown: '时间未知',
    farmUnknownBot: '某个 Bot',
    farmStatusLabel: '状态',
    farmTimeStarted: '开始时间',
    farmTimeUpdated: '更新时间',
    farmOwnerBot: '所属 Bot',
    farmCloseCard: '关闭任务卡',
    // —— 收获与出货箱（pixel-town-harvest）——
    farmSpecies: { wheat: '小麦', carrot: '胡萝卜', tomato: '番茄', corn: '玉米', pumpkin: '南瓜', radish: '萝卜' },
    farmHarvestable: '可收获',
    farmHarvestPrompt: '收获',
    farmBinPrompt: '看出货箱',
    farmHarvestAria: (roomName, species) => `收获 ${roomName} 的${species}`,
    farmHarvestEffect: '收获！',
    farmBinCue: '已放进出货箱',
    farmBinButton: '出货箱',
    farmBinTitle: '出货箱',
    farmBinToday: '今天',
    farmBinYesterday: '昨天',
    farmBinRow: (species, count) => `${species} × ${count}`,
    farmBinEmpty: '还没有入箱的作物',
    farmBinClose: '关闭出货箱',
    calendarClose: '关闭',
    calendarPrevMonth: '上个月',
    calendarNextMonth: '下个月',
    calendarMonthLabel: (year, month) => `${year}年${month}月`,
    calendarDayAria: (dateLabel, count) => (count === 0 ? `${dateLabel}，没有日程` : `${dateLabel}，${count} 项日程`),
    calendarOwnerFilterLabel: '按村民或建筑筛选',
    calendarAllOwners: '全部',
    calendarEmptyDay: '这一天没有日程',
    calendarLoading: '正在读取定时日程…',
    calendarUnsupported: '此远端不支持',
    calendarDisabled: '需在 DSH 插件页开启 Automation tasks',
    calendarLoadFailed: '定时日程加载失败',
    calendarScheduleAria: (title, time, owner, status) => `${time} ${title}，${owner}，${status}`,
    calendarUnassigned: '未归属',
    calendarBotInRoom: (botName, roomName) => `${botName}（群聊：${roomName}）`,
    mailboxLabel: '广场信箱',
    avatarMailbox: '查看小镇日报',
    dailyNewsTitle: '小镇日报',
    dailyNewsClose: '关闭',
    dailyNewsDaysLabel: '最近 7 天',
    dailyNewsDayTab: (dateLabel, isToday) => (isToday ? `${dateLabel}（今天）` : dateLabel),
    dailyNewsLookbackNote: '回看只显示昨日收成与小镇新闻',
    dailyNewsHarvestHeading: '昨日收成',
    dailyNewsPendingHeading: '等你处理',
    dailyNewsScheduleHeading: '今日日程',
    dailyNewsNewsHeading: '小镇新闻',
    dailyNewsHarvestEmpty: '昨日没有完成任务',
    dailyNewsHarvestCount: (count) => `完成 ${count} 个任务`,
    dailyNewsUnassigned: '未归属',
    dailyNewsPendingTotal: (total) => `共 ${total} 项待处理`,
    dailyNewsPendingWaiting: (duration) => `最早一项已等待 ${duration}`,
    dailyNewsDuration: (ms) => {
      const { days, hours, minutes } = durationParts(ms)
      if (days >= 1) return `${days} 天 ${hours} 小时`
      if (hours >= 1) return `${hours} 小时 ${minutes} 分钟`
      if (minutes >= 1) return `${minutes} 分钟`
      return '不到 1 分钟'
    },
    dailyNewsPendingNone: '现在没有待处理的委托',
    dailyNewsSchedulesTotal: (count) => `今天有 ${count} 项日程`,
    dailyNewsScheduleNearest: (time, title) => `最近：${time} ${title}`,
    dailyNewsSchedulesNone: '今天没有日程',
    dailyNewsUntitled: '未命名日程',
    dailyNewsHeartNews: (name, hearts) => `${name} 的好感度升到 ${hearts} 颗心`,
    dailyNewsNewsEmpty: '昨日没有新解锁的好感度或小镇项目'
  },
  en: {
    appName: 'DSH Office',
    openDesks: 'Open desks',
    overviewTitle: 'Town',
    townCrumb: 'Town',
    townViewLabel: 'Town panorama',
    roomViewLabel: (room) => `${room} interior`,
    blockJump: 'Jump to a block',
    townWhole: 'Whole town',
    plazaLabel: 'Plaza',
    blockEntry: (name, count) => `${name}, ${count} ${count === 1 ? 'building' : 'buildings'}`,
    blockFallback: 'Block',
    blockListLabel: (block) => `Buildings in ${block}`,
    workingBadge: 'Working',
    crumbSeparator: '›',
    joinLabels: (parts) => parts.filter((part) => part !== '').join(', '),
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
    chatDialogAria: (name) => `${name} chat dialog`,
    chatDialogToggle: 'Collapse or expand the chat dialog',
    chatDialogCollapse: 'Collapse the chat dialog',
    chatDialogExpand: 'Expand the chat dialog',
    chatDialogShortcutHint: 'Shortcut: Ctrl/Cmd+Shift+D',
    chatDialogTabsLabel: 'Chat dialog tabs',
    chatDialogChatTab: 'Chat',
    chatDialogMembersTab: 'Members',
    chatDialogObjectsTab: 'Room objects',
    avatarAria: (name) => `${name} avatar`,
    roomSignAria: (room, members) => `${room} building sign, ${members} members`,
    roomListLabel: (floor) => `Rooms on ${floor}`,
    memberListLabel: (room) => `Members of ${room}`,
    botEntry: (name) => `${name} (bot)`,
    speechBubbleAria: (name, text) => (text === '' ? `${name} is speaking` : `${name}: ${text}`),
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
    offlineQueueUsage: (count, maxCount, bytesText, maxBytesText) => `Queue ${count}/${maxCount} items · attachments ${bytesText}/${maxBytesText}`,
    offlineAttachmentsLabel: 'Attachments',
    offlineRetry: 'Retry',
    offlineRemove: 'Remove',
    offlineClearAttachments: 'Clear offline attachment queue',
    offlineClearAttachmentsAsk: 'This removes every attachment in the queue (in-flight sends are kept); text messages and the cache are untouched.',
    offlineClearAttachmentsConfirm: 'Confirm clear',
    offlineCancel: 'Cancel',
    offlineAttachmentsCleared: 'Offline attachment queue cleared; text queue and cache are untouched',
    shortcutSearch: 'Ctrl/Cmd+K search',
    shortcutNeedsYou: 'Ctrl/Cmd+1 needs you',
    roomFallback: 'Room',
    chatFallback: 'Bot',
    needsYouButton: (n) => (n === null || n === 0 ? 'Needs you' : `Needs you (${n})`),
    hitWhiteboard: 'Whiteboard',
    hitStickyWall: 'Sticky wall',
    hitGoalBar: 'Goal bar',
    hitNameplate: 'Member nameplate',
    avatarTalk: 'Talk',
    bulletinTitle: 'Bulletin board',
    bulletinBoardLabel: (n) => (n === 0 ? 'Bulletin board, no pending items' : `Bulletin board, ${n} pending item${n === 1 ? '' : 's'}`),
    bulletinTotal: (n) => `${n} request${n === 1 ? '' : 's'}`,
    bulletinEmpty: 'No requests on the board',
    bulletinPaperAria: (title, kindLabel, summary) => `${kindLabel} from ${title}: ${summary}`,
    bulletinReadOnlyHint: 'This DSH is read-only',
    avatarBulletin: 'Bulletin board',
    avatarProjects: 'Community board',
    townProjectFountain: 'Plaza fountain',
    townProjectSlabs: 'Paved main road',
    townProjectLamps: 'Lit street lamps',
    townProjectFlowerbeds: 'Plaza flowerbeds',
    townProjectSigns: 'Golden signs',
    townProjectArch: 'Town gate arch',
    projectBoardLabel: 'Community board',
    projectsTitle: 'Community board',
    projectsClose: 'Close',
    projectsTotal: (total) => `${total} ${total === 1 ? 'task' : 'tasks'} completed in town`,
    projectsCompletedHeading: 'Completed projects',
    projectsThreshold: (threshold) => `Threshold ${threshold}`,
    projectsEmpty: 'No projects completed yet',
    projectsNextHeading: 'Next project',
    projectsProgressAria: (name) => `Progress of ${name}`,
    projectsProgressText: (current, threshold) => `${current} / ${threshold}`,
    projectsAllDone: 'All projects completed',
    friendshipHeartsAria: (hearts) => `Affection: ${hearts}/10 hearts`,
    friendshipHeartsText: (hearts) => `${hearts}/10`,
    friendshipCompleted: (count) => `Tasks completed together: ${count}`,
    friendshipInteractionDays: (days) => `Days interacted: ${days}`,
    growthLocalNote: 'Figures are derived on this device',
    avatarCalendar: 'View calendar',
    calendarStatusActive: 'Active',
    calendarStatusPaused: 'Paused',
    calendarWeekdays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
    calendarMonthShort: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
    calendarDateLabel: (month, day) => `${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][month - 1]} ${day}`,
    calendarDateWithYear: (year, month, day) => `${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][month - 1]} ${day}, ${year}`,
    calendarDayTime: (dateLabel, time) => `${dateLabel}, ${time}`,
    calendarJoinNames: (names) => names.join(', '),
    calendarZoneSuffix: (zone) => ` (${zone})`,
    calendarEveryDayAt: (time) => `Every day at ${time}`,
    calendarEveryWeekdayAt: (time) => `Every weekday at ${time}`,
    calendarEveryWeekendAt: (time) => `Every weekend at ${time}`,
    calendarEveryDaysAt: (names, time) => `Every ${names} at ${time}`,
    calendarOnSchedule: (expression) => `On the schedule ${expression}`,
    calendarCustomSchedule: 'Custom schedule',
    calendarOnceAt: (time) => `Once, ${time}`,
    calendarOnce: 'Once',
    calendarEveryDay: 'Every day',
    calendarEveryDays: (n) => `Every ${n} days`,
    calendarEveryHour: 'Every hour',
    calendarEveryHours: (n) => `Every ${n} hours`,
    calendarEveryMinute: 'Every minute',
    calendarEveryMinutes: (n) => `Every ${n} minutes`,
    calendarOverdueAt: (time) => `Overdue: ${time}`,
    calendarNextAt: (time) => `Next: ${time}`,
    calendarFinished: 'Finished',
    calendarTitle: 'Calendar',
    calendarBoardLabel: 'Calendar board',
    farmCropSeedling: 'Seedling',
    farmCropSprout: 'Sprout',
    farmCropLarge: 'Large',
    farmCropHeading: 'Heading',
    farmCropMature: 'Mature',
    farmCropYellowing: 'Yellowing',
    farmCropWithered: 'Withered',
    farmTreeSapling: 'Sapling',
    farmTreeLeafy: 'Leafy',
    farmTreeBlossom: 'Blossom',
    farmTreeFruiting: 'Fruiting',
    farmViewLabel: 'Farm',
    farmEntry: 'Open farm',
    farmSignLabel: 'Farm sign',
    farmCrumb: 'Farm',
    farmEmpty: 'Crops will grow here once Bots get tasks',
    farmCropListLabel: 'Farm crops',
    farmPlotLabel: (roomName) => `${roomName} plot`,
    farmCropAria: (roomName, formLabel, goal) => `${roomName} ${formLabel} crop: ${goal}`,
    farmTreeLabel: (roomName, treeLabel) => `${roomName} fruit tree (${treeLabel})`,
    farmGardenLabel: 'Private garden',
    farmPrivateCardTitle: 'Private task',
    farmOpenChat: 'Open chat',
    farmPrivateUntitled: 'Untitled task',
    farmTimeUnknown: 'Time unknown',
    farmUnknownBot: 'A Bot',
    farmStatusLabel: 'Status',
    farmTimeStarted: 'Started',
    farmTimeUpdated: 'Updated',
    farmOwnerBot: 'Bot',
    farmCloseCard: 'Close task card',
    // —— Harvest and shipping bin (pixel-town-harvest) ——
    farmSpecies: { wheat: 'wheat', carrot: 'carrot', tomato: 'tomato', corn: 'corn', pumpkin: 'pumpkin', radish: 'radish' },
    farmHarvestable: 'Harvestable',
    farmHarvestPrompt: 'Harvest',
    farmBinPrompt: 'Open bin',
    farmHarvestAria: (roomName, species) => `Harvest ${species} for ${roomName}`,
    farmHarvestEffect: 'Harvested!',
    farmBinCue: 'Added to the bin',
    farmBinButton: 'Bin',
    farmBinTitle: 'Shipping bin',
    farmBinToday: 'Today',
    farmBinYesterday: 'Yesterday',
    farmBinRow: (species, count) => `${species} × ${count}`,
    farmBinEmpty: 'Nothing in the bin yet',
    farmBinClose: 'Close bin',
    calendarClose: 'Close',
    calendarPrevMonth: 'Previous month',
    calendarNextMonth: 'Next month',
    calendarMonthLabel: (year, month) => `${['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][month - 1]} ${year}`,
    calendarDayAria: (dateLabel, count) => (count === 0 ? `${dateLabel}, no schedules` : `${dateLabel}, ${count} schedule${count === 1 ? '' : 's'}`),
    calendarOwnerFilterLabel: 'Filter by villager or building',
    calendarAllOwners: 'All',
    calendarEmptyDay: 'No schedules on this day',
    calendarLoading: 'Loading schedules…',
    calendarUnsupported: 'Not supported by this remote',
    calendarDisabled: 'Enable Automation tasks on the DSH plugins page',
    calendarLoadFailed: 'Failed to load schedules',
    calendarScheduleAria: (title, time, owner, status) => `${time} ${title}, ${owner}, ${status}`,
    calendarUnassigned: 'Unassigned',
    calendarBotInRoom: (botName, roomName) => `${botName} (room: ${roomName})`,
    mailboxLabel: 'Town mailbox',
    avatarMailbox: 'Open town daily news',
    dailyNewsTitle: 'Town Daily News',
    dailyNewsClose: 'Close',
    dailyNewsDaysLabel: 'Last 7 days',
    dailyNewsDayTab: (dateLabel, isToday) => (isToday ? `${dateLabel} (Today)` : dateLabel),
    dailyNewsLookbackNote: 'Looking back shows only yesterday\'s harvest and town news',
    dailyNewsHarvestHeading: 'Yesterday\'s harvest',
    dailyNewsPendingHeading: 'Waiting for you',
    dailyNewsScheduleHeading: 'Today\'s schedule',
    dailyNewsNewsHeading: 'Town news',
    dailyNewsHarvestEmpty: 'No tasks were completed yesterday',
    dailyNewsHarvestCount: (count) => `${count} task${count === 1 ? '' : 's'} completed`,
    dailyNewsUnassigned: 'Unassigned',
    dailyNewsPendingTotal: (total) => `${total} item${total === 1 ? '' : 's'} waiting`,
    dailyNewsPendingWaiting: (duration) => `The oldest has been waiting ${duration}`,
    dailyNewsDuration: (ms) => {
      const { days, hours, minutes } = durationParts(ms)
      if (days >= 1) return `${days}d ${hours}h`
      if (hours >= 1) return `${hours}h ${minutes}m`
      if (minutes >= 1) return `${minutes}m`
      return '<1m'
    },
    dailyNewsPendingNone: 'Nothing is waiting for you',
    dailyNewsSchedulesTotal: (count) => `${count} schedule${count === 1 ? '' : 's'} today`,
    dailyNewsScheduleNearest: (time, title) => `Next: ${time} ${title}`,
    dailyNewsSchedulesNone: 'No schedules today',
    dailyNewsUntitled: 'Untitled schedule',
    dailyNewsHeartNews: (name, hearts) => `${name} reached ${hearts} heart${hearts === 1 ? '' : 's'}`,
    dailyNewsNewsEmpty: 'No new hearts or town projects yesterday'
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
  /** 进入对话首屏缓存/首次刷新未落定（all-platform-chat-cache-first）。 */
  loading: string
  /** 在线刷新失败且仍显示缓存内容（all-platform-chat-cache-first）。 */
  syncFailed: string
  /** 无缓存且首次刷新失败时的可读失败提示。 */
  syncFailedNoCache: string
  /** 同步失败提示里的重试可读名称。 */
  syncRetry: string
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
  /** 离线入队失败（electron-offline-first）：limit 为条数或附件达上限，其余为本地写入失败。 */
  offlineQueueFull: string
  offlineQueueFailed: string
  offlineAttachmentTooLarge: string
  pendingAttachments: string
  reasonLabels: Record<string, string>
  fileErrorLabels: Record<string, string>
}

export const CHAT_STRINGS: Record<'zh' | 'en', ChatStrings> = {
  zh: {
    loadEarlier: '加载更早',
    earliest: '已到最早',
    empty: '暂无消息',
    loading: '加载中…',
    syncFailed: '同步失败，正在显示缓存内容',
    syncFailedNoCache: '同步失败，请重试',
    syncRetry: '重试',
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
    },
    offlineQueueFull: '离线队列已满（条数或附件达到上限），消息未入队',
    offlineQueueFailed: '离线入队失败，请重试',
    offlineAttachmentTooLarge: '附件超过离线单条上限（约 18 MiB；按编码后 24 MiB 计），未加入待发送',
    pendingAttachments: '待发送附件'
  },
  en: {
    loadEarlier: 'Load earlier',
    earliest: 'Beginning of history',
    empty: 'No messages yet',
    loading: 'Loading…',
    syncFailed: 'Sync failed, showing cached content',
    syncFailedNoCache: 'Sync failed, please retry',
    syncRetry: 'Retry',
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
    },
    offlineQueueFull: 'The offline queue is full (item or attachment limit reached); the message was not queued',
    offlineQueueFailed: 'Could not queue the message offline; please try again',
    offlineAttachmentTooLarge: 'Attachment exceeds the offline per-item limit (~18 MiB raw; 24 MiB base64-encoded) and was not added',
    pendingAttachments: 'To send'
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

/**
 * 建筑内部只读信息面板（electron-office-inworld-info，规格 pixel-office-inworld-info）的可读名称与状态文字。
 * 任务目标、待办正文、群目标与阶段标题、工具名是数据，不经这里翻译；任务状态标签复用 ROOM_OBJECTS_STRINGS.taskStatus。
 */
export interface InworldStrings {
  /** 四类面板的可读名称（role=group 的 aria-label）。 */
  panelAria: Record<'whiteboard' | 'sticky-wall' | 'goal-bar' | 'monitor', string>
  /** 任务卡条目的可读名称：任务目标与状态标签。 */
  taskAria: (goal: string, statusLabel: string) => string
  /** 待办条目的可读名称：待办正文与完成 / 未完成。 */
  todoAria: (text: string, stateLabel: string) => string
  todoDone: string
  todoOpen: string
  /** 溢出数量的可读文本。 */
  moreTasks: (count: number) => string
  moreTodos: (count: number) => string
  /** 群目标标题的可读名称。 */
  goalTitle: (title: string) => string
  /** 目标条进度文字的可读名称：已完成阶段数 / 总阶段数。 */
  goalProgress: (done: number, total: number) => string
  /** 当前阶段的可读名称：阶段标题与阶段状态。 */
  goalCurrent: (title: string, stateLabel: string) => string
  stageState: Record<'pending' | 'active' | 'done', string>
  /** 显示器工具条目的可读名称。 */
  toolAria: (tool: string) => string
  /** 缩放较小时每个面板的摘要单行。 */
  summaryTasks: (count: number) => string
  summaryTodos: (open: number, total: number) => string
  summaryGoal: (done: number, total: number) => string
}

export const INWORLD_STRINGS: Record<'zh' | 'en', InworldStrings> = {
  zh: {
    panelAria: { 'whiteboard': '白板任务', 'sticky-wall': '便签墙待办', 'goal-bar': '目标条进度', monitor: '显示器工具' },
    taskAria: (goal, statusLabel) => `任务：${goal}（${statusLabel}）`,
    todoAria: (text, stateLabel) => `待办：${text}（${stateLabel}）`,
    todoDone: '已完成',
    todoOpen: '未完成',
    moreTasks: (count) => `还有 ${count} 项任务`,
    moreTodos: (count) => `还有 ${count} 项待办`,
    goalTitle: (title) => `群目标：${title}`,
    goalProgress: (done, total) => `已完成 ${done}/${total} 个阶段`,
    goalCurrent: (title, stateLabel) => `当前阶段：${title}（${stateLabel}）`,
    stageState: { pending: '待开始', active: '进行中', done: '已完成' },
    toolAria: (tool) => `正在使用的工具：${tool}`,
    summaryTasks: (count) => `${count} 项任务`,
    summaryTodos: (open, total) => `${open}/${total} 项未完成`,
    summaryGoal: (done, total) => `${done}/${total}`
  },
  en: {
    panelAria: { 'whiteboard': 'Whiteboard tasks', 'sticky-wall': 'Sticky notes', 'goal-bar': 'Goal progress', monitor: 'Monitor tool' },
    taskAria: (goal, statusLabel) => `Task: ${goal} (${statusLabel})`,
    todoAria: (text, stateLabel) => `To-do: ${text} (${stateLabel})`,
    todoDone: 'Done',
    todoOpen: 'Open',
    moreTasks: (count) => `${count} more tasks`,
    moreTodos: (count) => `${count} more to-dos`,
    goalTitle: (title) => `Group goal: ${title}`,
    goalProgress: (done, total) => `${done} of ${total} stages done`,
    goalCurrent: (title, stateLabel) => `Current stage: ${title} (${stateLabel})`,
    stageState: { pending: 'Pending', active: 'Active', done: 'Done' },
    toolAria: (tool) => `Tool in use: ${tool}`,
    summaryTasks: (count) => `${count} tasks`,
    summaryTodos: (open, total) => `${open}/${total} open`,
    summaryGoal: (done, total) => `${done}/${total}`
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

export interface ManageStrings {
  openManageBots: string
  openManageAgents: string
  manageBotsTitle: string
  manageAgentsTitle: string
  closePanel: string
  tabBots: string
  tabGroups: string
  tabAvatars: string
  tabFolders: string
  tabMemberAgents: string
  tabDshAgents: string
  tabLocalAgents: string
  newBot: string
  editBot: string
  duplicateBot: string
  deleteBot: string
  setMain: string
  setMainConfirm: (name: string, currentMainName?: string | null) => string
  deleteBotConfirm: (name: string) => string
  releasePrivate: string
  releasePrivateConfirm: (name: string) => string
  pinned: string
  pinnedOn: string
  hidden: string
  isPrivate: string
  nameLabel: string
  roleLabel: string
  instructionsLabel: string
  colorLabel: string
  modelLabel: string
  effortLabel: string
  permissionLabel: string
  presetLabel: string
  workDirLabel: string
  sectionLabel: string
  save: string
  cancel: string
  confirm: string
  create: string
  readOnlyHint: string
  duplicateNameError: string
  emptyNameError: string
  groupMembersError: string
  groupPrivateMemberError: string
  newGroup: string
  editGroup: string
  deleteGroup: string
  deleteGroupConfirm: (name: string) => string
  membersLabel: string
  adminLabel: string
  modeLabel: string
  modeAdmin: string
  modeEveryone: string
  noticeLabel: string
  noAdmin: string
  roomAvatarLabel: string
  clearAvatar: string
  avatarLibraryTitle: string
  avatarImport: string
  avatarDelete: string
  deleteAvatarConfirm: (name: string) => string
  avatarEmpty: string
  avatarDuplicateHint: string
  avatarInvalidFormat: string
  avatarTooLarge: string
  applyToBot: string
  applyToGroup: string
  folderTitle: string
  folderRefresh: string
  folderShowHidden: string
  folderNewDir: string
  folderNewDirPlaceholder: string
  folderSelect: string
  folderParent: string
  folderEmpty: string
  cmdBarModel: string
  cmdBarEffort: string
  cmdBarRefreshModels: string
  cmdBarDefaultEffort: string
  dshAgentAdd: string
  dshAgentNewSession: string
  dshAgentRename: string
  dshAgentArchive: string
  dshAgentAdopt: string
  dshAgentStop: string
  dshAgentRemove: string
  dshAgentRemoveConfirm: (name: string) => string
  dshAgentSend: string
  dshAgentInputPlaceholder: string
  dshAgentUnsupported: string
  dshAgentEmpty: string
  /** DSH Agent 会话无消息的空态（all-platform-chat-cache-first R2）：区别于 Agent 列表为空的 dshAgentEmpty。 */
  dshAgentChatEmpty: string
  /** DSH Agent 会话进入加载态/同步失败/重试（all-platform-chat-cache-first）。 */
  loading: string
  syncFailed: string
  syncFailedNoCache: string
  syncRetry: string
  dshAgentWorking: string
  localAgentRefresh: string
  localAgentDetected: string
  localAgentCustom: string
  localAgentAdd: string
  localAgentEdit: string
  localAgentDelete: string
  localAgentDeleteConfirm: (name: string) => string
  localAgentCommand: string
  localAgentArgs: string
  localAgentModels: string
  localAgentUnsupported: string
  localAgentUnavailable: string
  localAgentNameEmpty: string
  localAgentNameTooLong: string
  localAgentCommandEmpty: string
  memberAgentsEmpty: string
  codeLabels: Record<string, string>
}

export const MANAGE_STRINGS: Record<'zh' | 'en', ManageStrings> = {
  zh: {
    openManageBots: 'Bot 与群',
    openManageAgents: 'Agent 管理',
    manageBotsTitle: 'Bot 与群管理',
    manageAgentsTitle: 'Agent 管理',
    closePanel: '关闭面板',
    tabBots: 'Bot',
    tabGroups: '群聊',
    tabAvatars: '头像库',
    tabFolders: '文件夹',
    tabMemberAgents: '成员 Agent',
    tabDshAgents: 'DSH Agent',
    tabLocalAgents: '本地 Agent',
    newBot: '新建 Bot',
    editBot: '编辑',
    duplicateBot: '复制',
    deleteBot: '删除',
    setMain: '设为 Main Bot',
    setMainConfirm: (name, currentMainName) =>
      currentMainName ? `确认将「${name}」设为 Main Bot，并替换现任 Main Bot「${currentMainName}」？` : `确认将「${name}」设为 Main Bot？`,
    deleteBotConfirm: (name) => `确认删除 Bot「${name}」？此操作不可撤销。`,
    releasePrivate: '释放私有归档',
    releasePrivateConfirm: (name) => `确认释放私有归档「${name}」？此操作不可撤销。`,
    pinned: '置顶',
    pinnedOn: '已置顶',
    hidden: '隐藏',
    isPrivate: '私有',
    nameLabel: '名称',
    roleLabel: '角色',
    instructionsLabel: '指令',
    colorLabel: '配色',
    modelLabel: '模型',
    effortLabel: '思考强度',
    permissionLabel: '权限预设',
    presetLabel: 'Agent 预设',
    workDirLabel: '工作目录',
    sectionLabel: '分组',
    save: '保存',
    cancel: '取消',
    confirm: '确认',
    create: '创建',
    readOnlyHint: '只读模式：管理写操作已禁用',
    duplicateNameError: '名称已存在，请换一个名称',
    emptyNameError: '名称不能为空',
    groupMembersError: '群成员需为 2 至 12 个 Bot',
    groupPrivateMemberError: '私有 Bot 不能加入群聊',
    newGroup: '新建群聊',
    editGroup: '编辑群聊',
    deleteGroup: '删除群聊',
    deleteGroupConfirm: (name) => `确认删除群聊「${name}」？此操作不可撤销。`,
    membersLabel: '成员',
    adminLabel: '管理员',
    modeLabel: '回复模式',
    modeAdmin: '管理员优先',
    modeEveryone: '全员轮流',
    noticeLabel: '群公告',
    noAdmin: '无管理员',
    roomAvatarLabel: '群头像',
    clearAvatar: '清除头像',
    avatarLibraryTitle: '头像库',
    avatarImport: '导入头像',
    avatarDelete: '删除头像',
    deleteAvatarConfirm: (name) => `确认从团队头像库删除「${name}」？此操作不可撤销。`,
    avatarEmpty: '头像库为空',
    avatarDuplicateHint: '该头像已存在，未重复导入',
    avatarInvalidFormat: '仅支持 PNG、JPEG、WebP 或 GIF 图片',
    avatarTooLarge: '头像超过大小上限（160,000 字符 / 119,982 字节）',
    applyToBot: '设为 Bot 头像',
    applyToGroup: '设为群头像',
    folderTitle: '服务器工作文件夹',
    folderRefresh: '刷新目录',
    folderShowHidden: '显示隐藏项',
    folderNewDir: '新建子目录',
    folderNewDirPlaceholder: '新文件夹名称',
    folderSelect: '选择此目录',
    folderParent: '上一级',
    folderEmpty: '此目录为空',
    cmdBarModel: '模型',
    cmdBarEffort: '思考强度',
    cmdBarRefreshModels: '刷新模型目录',
    cmdBarDefaultEffort: '默认',
    dshAgentAdd: '添加 DSH Agent',
    dshAgentNewSession: '新建会话',
    dshAgentRename: '重命名',
    dshAgentArchive: '归档会话',
    dshAgentAdopt: '接管会话',
    dshAgentStop: '停止',
    dshAgentRemove: '移除 Agent',
    dshAgentRemoveConfirm: (name) => `确认移除 Agent「${name}」？`,
    dshAgentSend: '发送',
    dshAgentInputPlaceholder: '向 Agent 发送消息…',
    dshAgentUnsupported: '当前远端不支持 DSH Agent',
    dshAgentEmpty: '暂无 DSH Agent',
    dshAgentChatEmpty: '暂无消息',
    loading: '加载中…',
    syncFailed: '同步失败，正在显示缓存内容',
    syncFailedNoCache: '同步失败，请重试',
    syncRetry: '重试',
    dshAgentWorking: '运行中',
    localAgentRefresh: '刷新本地 Agent',
    localAgentDetected: '已检测',
    localAgentCustom: '自定义',
    localAgentAdd: '添加自定义 Agent',
    localAgentEdit: '编辑',
    localAgentDelete: '删除',
    localAgentDeleteConfirm: (name) => `确认删除自定义 Agent「${name}」？`,
    localAgentCommand: '命令',
    localAgentArgs: '参数（空格分隔）',
    localAgentModels: '查看模型',
    localAgentUnsupported: '当前远端不支持本地 Agent',
    localAgentUnavailable: '本机暂不可用本地 Agent',
    localAgentNameEmpty: '名称不能为空',
    localAgentNameTooLong: '名称最多 40 个字符',
    localAgentCommandEmpty: '命令不能为空',
    memberAgentsEmpty: '暂无成员 Agent',
    codeLabels: {
      'bot/invalid': '参数无效，请检查输入',
      'bot/refused': '操作被远端拒绝',
      'bot/not-found': '目标不存在或不支持此操作',
      'bot/stale': '状态已变化，已自动刷新',
      'bot/read-only': '只读模式下无法修改',
      'bot/forbidden': '无权执行此操作',
      'bot/unavailable': '服务暂不可用，请稍后重试',
      'bot/internal': '服务发生内部错误，请稍后重试',
      'bot/error': '操作失败，请稍后重试',
      'bot/browser-off': '远端未启用桌面浏览器通道'
    }
  },
  en: {
    openManageBots: 'Bots & Groups',
    openManageAgents: 'Agents',
    manageBotsTitle: 'Bots & Groups',
    manageAgentsTitle: 'Agents',
    closePanel: 'Close panel',
    tabBots: 'Bots',
    tabGroups: 'Groups',
    tabAvatars: 'Avatars',
    tabFolders: 'Folders',
    tabMemberAgents: 'Member Agents',
    tabDshAgents: 'DSH Agents',
    tabLocalAgents: 'Local Agents',
    newBot: 'New Bot',
    editBot: 'Edit',
    duplicateBot: 'Duplicate',
    deleteBot: 'Delete',
    setMain: 'Set as Main Bot',
    setMainConfirm: (name, currentMainName) =>
      currentMainName
        ? `Set "${name}" as Main Bot and replace current Main Bot "${currentMainName}"?`
        : `Set "${name}" as Main Bot?`,
    deleteBotConfirm: (name) => `Delete Bot "${name}"? This cannot be undone.`,
    releasePrivate: 'Release private archive',
    releasePrivateConfirm: (name) => `Release private archive "${name}"? This cannot be undone.`,
    pinned: 'Pin',
    pinnedOn: 'Pinned',
    hidden: 'Hidden',
    isPrivate: 'Private',
    nameLabel: 'Name',
    roleLabel: 'Role',
    instructionsLabel: 'Instructions',
    colorLabel: 'Color',
    modelLabel: 'Model',
    effortLabel: 'Effort',
    permissionLabel: 'Permission',
    presetLabel: 'Agent preset',
    workDirLabel: 'Working folder',
    sectionLabel: 'Section',
    save: 'Save',
    cancel: 'Cancel',
    confirm: 'Confirm',
    create: 'Create',
    readOnlyHint: 'Read-only mode: management writes are disabled',
    duplicateNameError: 'Name already exists',
    emptyNameError: 'Name is required',
    groupMembersError: 'Group must have 2 to 12 members',
    groupPrivateMemberError: 'Private bots cannot join a group',
    newGroup: 'New Group',
    editGroup: 'Edit Group',
    deleteGroup: 'Delete Group',
    deleteGroupConfirm: (name) => `Delete Group "${name}"? This cannot be undone.`,
    membersLabel: 'Members',
    adminLabel: 'Admin',
    modeLabel: 'Reply mode',
    modeAdmin: 'Admin first',
    modeEveryone: 'Everyone',
    noticeLabel: 'Notice',
    noAdmin: 'No admin',
    roomAvatarLabel: 'Group avatar',
    clearAvatar: 'Clear avatar',
    avatarLibraryTitle: 'Avatar Library',
    avatarImport: 'Import avatar',
    avatarDelete: 'Delete avatar',
    deleteAvatarConfirm: (name) => `Delete "${name}" from team avatar library? This cannot be undone.`,
    avatarEmpty: 'Avatar library is empty',
    avatarDuplicateHint: 'Avatar already exists in library',
    avatarInvalidFormat: 'Only PNG, JPEG, WebP or GIF images are supported',
    avatarTooLarge: 'Avatar exceeds size limit (160,000 chars / 119,982 bytes)',
    applyToBot: 'Set as Bot avatar',
    applyToGroup: 'Set as Group avatar',
    folderTitle: 'Server Working Folders',
    folderRefresh: 'Refresh',
    folderShowHidden: 'Show hidden',
    folderNewDir: 'New folder',
    folderNewDirPlaceholder: 'Folder name',
    folderSelect: 'Select folder',
    folderParent: 'Up',
    folderEmpty: 'Empty folder',
    cmdBarModel: 'Model',
    cmdBarEffort: 'Effort',
    cmdBarRefreshModels: 'Refresh models',
    cmdBarDefaultEffort: 'Default',
    dshAgentAdd: 'Add DSH Agent',
    dshAgentNewSession: 'New session',
    dshAgentRename: 'Rename',
    dshAgentArchive: 'Archive',
    dshAgentAdopt: 'Adopt',
    dshAgentStop: 'Stop',
    dshAgentRemove: 'Remove Agent',
    dshAgentRemoveConfirm: (name) => `Remove Agent "${name}"?`,
    dshAgentSend: 'Send',
    dshAgentInputPlaceholder: 'Send message to agent...',
    dshAgentUnsupported: 'DSH Agents are not supported by this remote',
    dshAgentEmpty: 'No DSH Agents yet',
    dshAgentChatEmpty: 'No messages yet',
    loading: 'Loading…',
    syncFailed: 'Sync failed, showing cached content',
    syncFailedNoCache: 'Sync failed, please retry',
    syncRetry: 'Retry',
    dshAgentWorking: 'Working',
    localAgentRefresh: 'Refresh local agents',
    localAgentDetected: 'Detected',
    localAgentCustom: 'Custom',
    localAgentAdd: 'Add custom agent',
    localAgentEdit: 'Edit',
    localAgentDelete: 'Delete',
    localAgentDeleteConfirm: (name) => `Delete custom agent "${name}"?`,
    localAgentCommand: 'Command',
    localAgentArgs: 'Args (space-separated)',
    localAgentModels: 'Models',
    localAgentUnsupported: 'Local agents are not supported by this remote',
    localAgentUnavailable: 'Local agents are unavailable on this host',
    localAgentNameEmpty: 'Name is required',
    localAgentNameTooLong: 'Name must be at most 40 characters',
    localAgentCommandEmpty: 'Command is required',
    memberAgentsEmpty: 'No member agents',
    codeLabels: {
      'bot/invalid': 'Invalid parameters, please check your input',
      'bot/refused': 'Action refused by remote',
      'bot/not-found': 'Target not found or unsupported',
      'bot/stale': 'State changed; refreshed',
      'bot/read-only': 'Read-only mode: changes disabled',
      'bot/forbidden': 'Permission denied',
      'bot/unavailable': 'Service unavailable, please retry',
      'bot/internal': 'Internal server error, please retry later',
      'bot/error': 'Action failed, please retry',
      'bot/browser-off': 'Desktop browser channel is disabled on remote'
    }
  }
}

export interface ToolsStrings {
  openMemory: string
  openBrowser: string
  memoryTitle: string
  browserTitle: string
  closePanel: string
  tabEntries: string
  tabHistory: string
  tabAsk: string
  addMemory: string
  editMemory: string
  pinMemory: string
  unpinMemory: string
  forgetMemory: string
  forgetConfirm: string
  moveMemory: string
  moveTargetPlaceholder: string
  layerAlways: string
  layerTopic: string
  tidyUndo: string
  tidyUndoConfirm: string
  restoreHistory: string
  loadMoreHistory: string
  historyEmpty: string
  entriesEmpty: string
  askPlaceholder: string
  askSubmit: string
  askThinking: string
  askFailedRetry: string
  askChangesCount: string
  memoryEmptyError: string
  memoryTooLongError: string
  askTooLongError: string
  entryChangedHint: string
  scopeOwn: string
  scopeTeam: string
  scopeGroup: string
  topicLabel: string
  textLabel: string
  save: string
  cancel: string
  confirm: string
  readOnlyHint: string
  browserDisabledHint: string
  browserNotOpenHint: string
  browserOfflineHint: string
  browserStateBotUsing: string
  browserStateHandoff: string
  browserStateUserTaken: string
  browserStateStopped: string
  browserTakeover: string
  browserGiveBack: string
  browserStop: string
  browserSelectBot: string
}

export const TOOLS_STRINGS: Record<'zh' | 'en', ToolsStrings> = {
  zh: {
    openMemory: '记忆管理',
    openBrowser: '浏览器',
    memoryTitle: '记忆管理',
    browserTitle: 'Bot 浏览器查看器',
    closePanel: '关闭面板',
    tabEntries: '记忆条目',
    tabHistory: '变更历史',
    tabAsk: '提问记忆',
    addMemory: '新增记忆',
    editMemory: '编辑',
    pinMemory: '置顶',
    unpinMemory: '取消置顶',
    forgetMemory: '遗忘',
    forgetConfirm: '确认遗忘该记忆条目？此操作可在历史中恢复。',
    moveMemory: '移动',
    moveTargetPlaceholder: '目标位置',
    layerAlways: '设为常驻',
    layerTopic: '移出常驻',
    tidyUndo: '撤销整理',
    tidyUndoConfirm: '确认撤销本次记忆整理批次？',
    restoreHistory: '恢复',
    loadMoreHistory: '加载更多',
    historyEmpty: '暂无变更历史',
    entriesEmpty: '暂无记忆条目',
    askPlaceholder: '输入关于记忆的问题（最多 2000 字）…',
    askSubmit: '提问',
    askThinking: '思考中…',
    askFailedRetry: '提问失败或超时，已保留原问题并刷新视图，请手动重试',
    askChangesCount: '已变更记忆条数：',
    memoryEmptyError: '记忆内容不能为空',
    memoryTooLongError: '记忆内容最多 300 个字符',
    askTooLongError: '提问内容最多 2000 个字符',
    entryChangedHint: '条目已变化，已重新读取最新记忆视图',
    scopeOwn: '自身',
    scopeTeam: '团队',
    scopeGroup: '群聊',
    topicLabel: '主题（可选）',
    textLabel: '内容',
    save: '保存',
    cancel: '取消',
    confirm: '确认',
    readOnlyHint: '只读模式：记忆写操作与历史入口已关闭',
    browserDisabledHint: '远端未启用桌面浏览器通道',
    browserNotOpenHint: '该 Bot 当前未打开浏览器',
    browserOfflineHint: '离线状态下已暂停浏览器画面轮询',
    browserStateBotUsing: 'Bot 使用中',
    browserStateHandoff: '等待用户交接',
    browserStateUserTaken: '用户已接管',
    browserStateStopped: '已停止',
    browserTakeover: '接管',
    browserGiveBack: '交还',
    browserStop: '停止',
    browserSelectBot: '选择 Bot'
  },
  en: {
    openMemory: 'Memory',
    openBrowser: 'Browser',
    memoryTitle: 'Memory Manager',
    browserTitle: 'Bot Browser Viewer',
    closePanel: 'Close panel',
    tabEntries: 'Entries',
    tabHistory: 'History',
    tabAsk: 'Ask Memory',
    addMemory: 'Add memory',
    editMemory: 'Edit',
    pinMemory: 'Pin',
    unpinMemory: 'Unpin',
    forgetMemory: 'Forget',
    forgetConfirm: 'Forget this memory entry? You can restore it from history.',
    moveMemory: 'Move',
    moveTargetPlaceholder: 'Destination',
    layerAlways: 'Set always-on',
    layerTopic: 'Move to topic',
    tidyUndo: 'Undo tidy',
    tidyUndoConfirm: 'Undo this memory tidy batch?',
    restoreHistory: 'Restore',
    loadMoreHistory: 'Load more',
    historyEmpty: 'No history yet',
    entriesEmpty: 'No memory entries',
    askPlaceholder: 'Ask about memory (up to 2000 chars)...',
    askSubmit: 'Ask',
    askThinking: 'Thinking...',
    askFailedRetry: 'Ask failed or timed out; question kept and view refreshed, please retry manually',
    askChangesCount: 'Memory changes: ',
    memoryEmptyError: 'Memory text is required',
    memoryTooLongError: 'Memory text must be at most 300 characters',
    askTooLongError: 'Question must be at most 2000 characters',
    entryChangedHint: 'Entry changed; refreshed memory view',
    scopeOwn: 'Own',
    scopeTeam: 'Team',
    scopeGroup: 'Group',
    topicLabel: 'Topic (optional)',
    textLabel: 'Text',
    save: 'Save',
    cancel: 'Cancel',
    confirm: 'Confirm',
    readOnlyHint: 'Read-only mode: memory writes and history are disabled',
    browserDisabledHint: 'Desktop browser channel is disabled on remote',
    browserNotOpenHint: 'No browser open for this Bot',
    browserOfflineHint: 'Browser polling paused while offline',
    browserStateBotUsing: 'Bot using',
    browserStateHandoff: 'Waiting for handoff',
    browserStateUserTaken: 'Taken over by user',
    browserStateStopped: 'Stopped',
    browserTakeover: 'Take over',
    browserGiveBack: 'Give back',
    browserStop: 'Stop',
    browserSelectBot: 'Select Bot'
  }
}

export interface SettingsStrings {
  openSettings: string
  settingsTitle: string
  closePanel: string
  readOnlyBanner: string
  tabModels: string
  tabIntegrations: string
  tabPrefs: string
  tabAbout: string
  aboutOfficeHeading: string
  aboutOfficeVersion: string
  aboutOfficeDiag: string
  aboutOfficeDiagUnset: string
  aboutOfficeDiagOpen: string
  aboutOfficeSourceLabel: string
  aboutOfficeSourcePlaceholder: string
  aboutOfficeSourceSave: string
  aboutOfficeSourceClear: string
  aboutOfficeSourceSaved: string
  aboutOfficeSourceCleared: string
  aboutOfficeHomeBound: string
  aboutOfficeSourceHttpsOnly: string
  aboutOfficeSourceInvalid: string
  aboutOfficeSourceCreds: string
  aboutOfficeCheck: string
  aboutOfficeChecking: string
  aboutOfficeUpToDate: string
  aboutOfficeAvailable: string
  aboutOfficeDownload: string
  aboutOfficeDownloading: string
  aboutOfficeVerifying: string
  aboutOfficeVerified: string
  aboutOfficeSha256Mismatch: string
  aboutOfficeInstall: string
  aboutOfficeConfirmTitle: string
  aboutOfficeConfirmBody: string
  aboutOfficeConfirmProceed: string
  aboutOfficeConfirmCancel: string
  aboutOfficeInstalled: string
  aboutOfficeCheckFailed: string
  aboutOfficeDownloadFailed: string
  /** 自动重试提示：{attempt} 第几次尝试失败、{seconds} 距下一次重试的秒数（office-update-auto-retry-resume）。 */
  aboutOfficeRetrying: string
  aboutOfficeWaitingNetwork: string
  aboutOfficeAutoChecking: string
  save: string
  cancel: string
  confirm: string
  delete: string
  refresh: string
  add: string
  // Models & Capabilities
  providersHeading: string
  addProvider: string
  providerIdLabel: string
  providerNameLabel: string
  providerBaseUrlLabel: string
  providerApiKeyLabel: string
  providerKeyPlaceholder: string
  setKeyBtn: string
  clearKeyBtn: string
  fetchModelsBtn: string
  saveModelsBtn: string
  removeProviderConfirm: string
  localRouteTag: string
  invalidApiKey: string
  capabilitiesHeading: string
  addCapability: string
  capNameLabel: string
  capKindLabel: string
  capDescLabel: string
  capTransportLabel: string
  capCommandLabel: string
  capUrlLabel: string
  capContentLabel: string
  capEnvHeadersWarning: string
  capEnvHeadersIncomplete: string
  capEnvHeadersPlaceholderError: string
  capApproveBtn: string
  capAttachBtn: string
  capDetachBtn: string
  capDeleteConfirm: string
  capInvalidName: string
  // Integrations & Usage
  imHeading: string
  imAddBtn: string
  imPlatformLabel: string
  imBotLabel: string
  imSecretFieldLabel: string
  imRemoveConfirm: string
  schedulesHeading: string
  scheduleAddBtn: string
  scheduleTitleLabel: string
  schedulePromptLabel: string
  schedulePauseBtn: string
  scheduleResumeBtn: string
  scheduleDeleteConfirm: string
  usageHeading: string
  usageTotalTokens: string
  usageShownInput: string
  usageCacheHitRate: string
  usageScanning: string
  secretsHeading: string
  secretAddBtn: string
  secretNameLabel: string
  secretPurposeLabel: string
  secretValueLabel: string
  secretExternalBadge: string
  secretDeleteConfirm: string
  connectorsHeading: string
  connectorConnectBtn: string
  connectorCopyCodeBtn: string
  connectorClearCodeBtn: string
  connectorImportScanBtn: string
  connectorRemoveConfirm: string
  mailHeading: string
  mailAddBtn: string
  mailAddressLabel: string
  mailPasswordLabel: string
  mailRemoveConfirm: string
  // Prefs, Sections & About
  prefsHeading: string
  themeLabel: string
  layoutLabel: string
  motionLabel: string
  enterToSendLabel: string
  autoRecallLabel: string
  bgAfterSecLabel: string
  memLimitGroupLabel: string
  memLimitBotLabel: string
  memLimitTeamLabel: string
  invalidRangeError: string
  noChangesHint: string
  sectionsHeading: string
  sectionAddBtn: string
  sectionNameLabel: string
  sectionDeleteConfirm: string
  localHeading: string
  appearanceLabel: string
  languageLabel: string
  // Sound controls (electron-office-sound-engine)
  soundHeading: string
  soundMutedLabel: string
  soundVolumeLabel: string
  soundVolumeValue: (volume: number) => string
  // Connection route to the bound home computer (home-route-manual-selection)
  homeRouteHeading: string
  homeRouteCurrent: string
  homeRouteOptions: Record<'auto' | 'lan' | 'relay' | 'tailscale', string>
  homeRouteHint: string
  homeRouteRetry: string
  homeRouteBackToAuto: string
  homeRouteDisabled: string
  homeRouteNotSaved: string
  homeSpeedTestStart: string
  homeSpeedTestCancel: string
  homeSpeedTestRunning: string
  homeSpeedTestCancelled: string
  homeSpeedTestHint: string
  homeSpeedTestDisabled: string
  homeSpeedTestCooldown: (seconds: number) => string
  homeSpeedTestResult: (route: string, connectMs: number, ttfbMs: number, speed: string) => string
  homeSpeedTestFastest: string
  homeSpeedTestFastestTtfb: string
  aboutHeading: string
  aboutCurrentVersion: string
  aboutLatestVersion: string
  aboutUpdateBtn: string
  aboutDshUpdateBtn: string
  aboutUpdateConfirm: string
  diagnosticsHeading: string
  diagnosticsRefreshBtn: string
  diagnosticsClearBtn: string
  diagnosticsClearConfirm: string
  // Chat direct-jump buttons
  openModelsSettings: string
  openConnectorsSettings: string
}

export const SETTINGS_STRINGS: Record<'zh' | 'en', SettingsStrings> = {
  zh: {
    openSettings: '系统设置',
    settingsTitle: '系统设置',
    closePanel: '关闭系统设置',
    readOnlyBanner: '此 DSH 为只读：所有远端写入口已禁用，仅本机外观与语言可切换',
    tabModels: '模型与能力库',
    tabIntegrations: '集成与用量',
    tabPrefs: '偏好与关于',
    tabAbout: '关于 DSH Office',
    aboutOfficeHeading: '关于 DSH Office',
    aboutOfficeVersion: '当前版本',
    aboutOfficeDiag: '诊断上报端点',
    aboutOfficeDiagUnset: '未配置',
    aboutOfficeDiagOpen: '打开连接与诊断设置',
    aboutOfficeSourceLabel: '自托管更新源（仅 HTTPS）',
    aboutOfficeSourcePlaceholder: 'https://updates.example.com/dsh-office',
    aboutOfficeSourceSave: '保存更新源',
    aboutOfficeSourceClear: '清除',
    aboutOfficeSourceSaved: '更新源已保存',
    aboutOfficeSourceCleared: '更新源已清除',
    aboutOfficeHomeBound: '已绑定家里电脑，更新由家里提供。这里填写的更新源在解除绑定后恢复使用。',
    aboutOfficeSourceHttpsOnly: '更新源仅支持 HTTPS 地址',
    aboutOfficeSourceInvalid: '更新源地址格式无效',
    aboutOfficeSourceCreds: '更新源地址不得包含用户名或密码',
    aboutOfficeCheck: '检查更新',
    aboutOfficeChecking: '正在检查更新…',
    aboutOfficeUpToDate: '已是最新版本',
    aboutOfficeAvailable: '发现新版本',
    aboutOfficeDownload: '下载更新',
    aboutOfficeDownloading: '正在下载更新…',
    aboutOfficeVerifying: '正在校验 sha256…',
    aboutOfficeVerified: 'sha256 校验通过，可安装',
    aboutOfficeSha256Mismatch: 'sha256 校验不匹配，已删除临时文件并拒绝安装',
    aboutOfficeInstall: '安装更新',
    aboutOfficeConfirmTitle: '确认安装 DSH Office 更新？',
    aboutOfficeConfirmBody: '将使用已通过 sha256 校验的安装包执行本地更新（Linux AppImage 将替换并重启，其余平台打开所在目录）。',
    aboutOfficeConfirmProceed: '确认安装',
    aboutOfficeConfirmCancel: '取消',
    aboutOfficeInstalled: '已触发本地安装流程',
    aboutOfficeCheckFailed: '检查更新失败',
    aboutOfficeDownloadFailed: '下载更新失败',
    aboutOfficeRetrying: '更新请求临时失败，第 {attempt} 次尝试，{seconds} 秒后自动重试',
    aboutOfficeWaitingNetwork: '网络不可用或重试已用尽，等待网络恢复后自动继续（也可手动重试）',
    aboutOfficeAutoChecking: '正在自动检查更新…',
    save: '保存',
    cancel: '取消',
    confirm: '确认',
    delete: '删除',
    refresh: '刷新',
    add: '新增',
    providersHeading: '模型服务商',
    addProvider: '新增服务商',
    providerIdLabel: '服务商 ID',
    providerNameLabel: '显示名称',
    providerBaseUrlLabel: 'Base URL',
    providerApiKeyLabel: 'API Key',
    providerKeyPlaceholder: '输入新 API Key（提交后清空不回显）',
    setKeyBtn: '保存密钥',
    clearKeyBtn: '清除密钥',
    fetchModelsBtn: '拉取模型',
    saveModelsBtn: '保存模型列表',
    removeProviderConfirm: '确认删除该服务商？此操作不可逆。',
    localRouteTag: '本地路由',
    invalidApiKey: 'API Key 格式无效（须为非空可见 ASCII、无引号、非 NAME=value）',
    capabilitiesHeading: '能力库（MCP / 技能 / 能力包）',
    addCapability: '新增能力',
    capNameLabel: '能力名称',
    capKindLabel: '类型',
    capDescLabel: '说明',
    capTransportLabel: '传输方式',
    capCommandLabel: '启动命令',
    capUrlLabel: '服务 URL',
    capContentLabel: '技能正文',
    capEnvHeadersWarning: '保存会替换全部环境变量和请求头（支持 $DSH_SECRET_<NAME> 引用），请全量重填所有既有键',
    capEnvHeadersIncomplete: '存在未重填的既有环境变量或请求头键，已阻止部分提交',
    capEnvHeadersPlaceholderError: '环境变量或请求头中不得包含占位文字「已设置」',
    capApproveBtn: '批准',
    capAttachBtn: '挂载',
    capDetachBtn: '卸载',
    capDeleteConfirm: '确认删除该能力？此操作不可逆。',
    capInvalidName: '能力名称无效（仅小写字母/数字/连字符，最多 32 字符且非保留名）',
    imHeading: 'IM 接入',
    imAddBtn: '新增 IM',
    imPlatformLabel: '平台',
    imBotLabel: '绑定 Bot',
    imSecretFieldLabel: '凭据 / Token',
    imRemoveConfirm: '确认移除该 IM 接入？',
    schedulesHeading: '定时日程',
    scheduleAddBtn: '新建日程',
    scheduleTitleLabel: '标题',
    schedulePromptLabel: '提示词',
    schedulePauseBtn: '暂停',
    scheduleResumeBtn: '恢复',
    scheduleDeleteConfirm: '确认删除该定时日程？',
    usageHeading: '用量统计',
    usageTotalTokens: '总 Token',
    usageShownInput: '显示输入',
    usageCacheHitRate: '缓存命中率',
    usageScanning: '统计中…',
    secretsHeading: '密钥管理',
    secretAddBtn: '新增密钥',
    secretNameLabel: '密钥名',
    secretPurposeLabel: '用途',
    secretValueLabel: '密钥值',
    secretExternalBadge: '外部密钥（只读）',
    secretDeleteConfirm: '确认删除该密钥？',
    connectorsHeading: '连接器',
    connectorConnectBtn: '连接',
    connectorCopyCodeBtn: '复制设备码',
    connectorClearCodeBtn: '清理剪贴板',
    connectorImportScanBtn: '扫描导入',
    connectorRemoveConfirm: '确认移除该连接器？',
    mailHeading: '邮箱管理',
    mailAddBtn: '新增邮箱',
    mailAddressLabel: '邮箱地址',
    mailPasswordLabel: '密码 / 授权码',
    mailRemoveConfirm: '确认移除该邮箱账号？',
    prefsHeading: '团队偏好',
    themeLabel: '主题',
    layoutLabel: '布局',
    motionLabel: '动效',
    enterToSendLabel: '回车发送',
    autoRecallLabel: '自动召回记忆',
    bgAfterSecLabel: '转后台秒数（0–600）',
    memLimitGroupLabel: '群记忆上限（1000–200000）',
    memLimitBotLabel: 'Bot 记忆上限（1000–200000）',
    memLimitTeamLabel: '团队记忆上限（1000–200000）',
    invalidRangeError: '数值超出允许范围',
    noChangesHint: '当前没有改动',
    sectionsHeading: '分组（楼层）管理',
    sectionAddBtn: '新建分组',
    sectionNameLabel: '分组名',
    sectionDeleteConfirm: '确认删除该分组？',
    localHeading: '本机外观与语言',
    appearanceLabel: '外观',
    languageLabel: '界面语言',
    soundHeading: '音效',
    soundMutedLabel: '静音',
    soundVolumeLabel: '音量',
    soundVolumeValue: (volume: number) => `音量 ${volume}%`,
    homeRouteHeading: '连接路线',
    homeRouteCurrent: '当前路线',
    homeRouteOptions: { auto: '自动（推荐）', lan: '局域网', relay: '公网中转', tailscale: 'Tailscale' },
    homeRouteHint: '更改后下次连接生效，点「立即重连」马上使用。选定一条路线后只走这一条，连不上也不会换到别的路线。',
    homeRouteRetry: '立即重连',
    homeRouteBackToAuto: '切回自动',
    homeRouteDisabled: '先绑定并登记设备证书后才能选择连接路线',
    homeRouteNotSaved: '没有保存连接路线，请重试',
    homeSpeedTestStart: '测速',
    homeSpeedTestCancel: '取消测速',
    homeSpeedTestRunning: '正在测速…',
    homeSpeedTestCancelled: '已取消测速，没有保留结果',
    homeSpeedTestHint: '测速只做参考，不会改变当前路线或已保存的偏好；家里就是这台电脑时，自动模式优先走局域网，不按测速速度排序',
    homeSpeedTestDisabled: '先绑定并登记设备证书后才能测速',
    homeSpeedTestCooldown: (seconds: number) => `${seconds} 秒后可以再次测速`,
    homeSpeedTestResult: (route, connectMs, ttfbMs, speed) => `${route}：建连 ${connectMs} 毫秒，首字节 ${ttfbMs} 毫秒，速度 ${speed}`,
    homeSpeedTestFastest: '平均速度第一',
    homeSpeedTestFastestTtfb: '首字节最快',
    aboutHeading: '关于 DS Bot',
    aboutCurrentVersion: '当前版本',
    aboutLatestVersion: '最新版本',
    aboutUpdateBtn: '安装 DS Bot 更新',
    aboutDshUpdateBtn: '安装 DSH 更新',
    aboutUpdateConfirm: '确认在远端安装更新？安装过程会重启服务。',
    diagnosticsHeading: '诊断日志',
    diagnosticsRefreshBtn: '刷新诊断',
    diagnosticsClearBtn: '清空诊断',
    diagnosticsClearConfirm: '确认清空远端诊断日志？',
    openModelsSettings: '前往模型与能力库设置',
    openConnectorsSettings: '前往连接器设置'
  },
  en: {
    openSettings: 'Settings',
    settingsTitle: 'System Settings',
    closePanel: 'Close settings',
    readOnlyBanner: 'This DSH host is read-only: remote writes are disabled, local appearance and language remain available',
    tabModels: 'Models & Capabilities',
    tabIntegrations: 'Integrations & Usage',
    tabPrefs: 'Preferences & About',
    tabAbout: 'About DSH Office',
    aboutOfficeHeading: 'About DSH Office',
    aboutOfficeVersion: 'Current Version',
    aboutOfficeDiag: 'Diagnostics Endpoint',
    aboutOfficeDiagUnset: 'Not configured',
    aboutOfficeDiagOpen: 'Open Connection & Diagnostics Settings',
    aboutOfficeSourceLabel: 'Self-Hosted Update Source (HTTPS only)',
    aboutOfficeSourcePlaceholder: 'https://updates.example.com/dsh-office',
    aboutOfficeSourceSave: 'Save Source',
    aboutOfficeSourceClear: 'Clear',
    aboutOfficeSourceSaved: 'Update source saved',
    aboutOfficeSourceCleared: 'Update source cleared',
    aboutOfficeHomeBound: 'Bound to your home computer, which now provides updates. The source entered here is used again after you unbind.',
    aboutOfficeSourceHttpsOnly: 'Update source must use HTTPS',
    aboutOfficeSourceInvalid: 'Invalid update source URL',
    aboutOfficeSourceCreds: 'Update source URL must not contain credentials',
    aboutOfficeCheck: 'Check for Updates',
    aboutOfficeChecking: 'Checking for updates…',
    aboutOfficeUpToDate: 'Up to date',
    aboutOfficeAvailable: 'Update available',
    aboutOfficeDownload: 'Download Update',
    aboutOfficeDownloading: 'Downloading update…',
    aboutOfficeVerifying: 'Verifying sha256…',
    aboutOfficeVerified: 'sha256 verified, ready to install',
    aboutOfficeSha256Mismatch: 'sha256 mismatch: temporary file deleted and installation rejected',
    aboutOfficeInstall: 'Install Update',
    aboutOfficeConfirmTitle: 'Confirm DSH Office Update?',
    aboutOfficeConfirmBody: 'Will install the sha256-verified package locally (Linux AppImage replaces & relaunches; others reveal in folder).',
    aboutOfficeConfirmProceed: 'Confirm Install',
    aboutOfficeConfirmCancel: 'Cancel',
    aboutOfficeInstalled: 'Local installation started',
    aboutOfficeCheckFailed: 'Update check failed',
    aboutOfficeDownloadFailed: 'Update download failed',
    aboutOfficeRetrying: 'Temporary failure, attempt {attempt}; retrying automatically in {seconds} s',
    aboutOfficeWaitingNetwork: 'Network unavailable or retries exhausted; will continue automatically once the network is back (manual retry also works)',
    aboutOfficeAutoChecking: 'Checking for updates automatically…',
    save: 'Save',
    cancel: 'Cancel',
    confirm: 'Confirm',
    delete: 'Delete',
    refresh: 'Refresh',
    add: 'Add',
    providersHeading: 'Model Providers',
    addProvider: 'Add Provider',
    providerIdLabel: 'Provider ID',
    providerNameLabel: 'Display Name',
    providerBaseUrlLabel: 'Base URL',
    providerApiKeyLabel: 'API Key',
    providerKeyPlaceholder: 'Enter new API Key (cleared after submit)',
    setKeyBtn: 'Save Key',
    clearKeyBtn: 'Clear Key',
    fetchModelsBtn: 'Fetch Models',
    saveModelsBtn: 'Save Models',
    removeProviderConfirm: 'Remove this provider? This cannot be undone.',
    localRouteTag: 'Local route',
    invalidApiKey: 'Invalid API Key (must be non-empty printable ASCII without quotes or NAME=value)',
    capabilitiesHeading: 'Capabilities (MCP / Skills / Packs)',
    addCapability: 'Add Capability',
    capNameLabel: 'Name',
    capKindLabel: 'Kind',
    capDescLabel: 'Description',
    capTransportLabel: 'Transport',
    capCommandLabel: 'Command',
    capUrlLabel: 'URL',
    capContentLabel: 'Skill Content',
    capEnvHeadersWarning: 'Saving replaces all env and headers ($DSH_SECRET_<NAME> supported); refill all existing keys',
    capEnvHeadersIncomplete: 'Some existing env or header keys were not refilled; partial submit blocked',
    capEnvHeadersPlaceholderError: 'Placeholder value must not be submitted in env or headers',
    capApproveBtn: 'Approve',
    capAttachBtn: 'Attach',
    capDetachBtn: 'Detach',
    capDeleteConfirm: 'Delete this capability? This cannot be undone.',
    capInvalidName: 'Invalid capability name (lowercase alphanumeric/hyphens, <= 32 chars, not reserved)',
    imHeading: 'IM Integrations',
    imAddBtn: 'Add IM',
    imPlatformLabel: 'Platform',
    imBotLabel: 'Bot',
    imSecretFieldLabel: 'Token / Secret',
    imRemoveConfirm: 'Remove this IM integration?',
    schedulesHeading: 'Schedules',
    scheduleAddBtn: 'Add Schedule',
    scheduleTitleLabel: 'Title',
    schedulePromptLabel: 'Prompt',
    schedulePauseBtn: 'Pause',
    scheduleResumeBtn: 'Resume',
    scheduleDeleteConfirm: 'Delete this schedule?',
    usageHeading: 'Usage',
    usageTotalTokens: 'Total Tokens',
    usageShownInput: 'Shown Input',
    usageCacheHitRate: 'Cache Hit Rate',
    usageScanning: 'Scanning...',
    secretsHeading: 'Secrets',
    secretAddBtn: 'Add Secret',
    secretNameLabel: 'Name',
    secretPurposeLabel: 'Purpose',
    secretValueLabel: 'Value',
    secretExternalBadge: 'External (read-only)',
    secretDeleteConfirm: 'Delete this secret?',
    connectorsHeading: 'Connectors',
    connectorConnectBtn: 'Connect',
    connectorCopyCodeBtn: 'Copy Device Code',
    connectorClearCodeBtn: 'Clear Clipboard',
    connectorImportScanBtn: 'Scan Import',
    connectorRemoveConfirm: 'Remove this connector?',
    mailHeading: 'Mail',
    mailAddBtn: 'Add Mail Account',
    mailAddressLabel: 'Address',
    mailPasswordLabel: 'Password / App Token',
    mailRemoveConfirm: 'Remove this mail account?',
    prefsHeading: 'Team Preferences',
    themeLabel: 'Theme',
    layoutLabel: 'Layout',
    motionLabel: 'Motion',
    enterToSendLabel: 'Enter to send',
    autoRecallLabel: 'Memory auto-recall',
    bgAfterSecLabel: 'Background after (0-600s)',
    memLimitGroupLabel: 'Group memory limit (1000-200000)',
    memLimitBotLabel: 'Bot memory limit (1000-200000)',
    memLimitTeamLabel: 'Team memory limit (1000-200000)',
    invalidRangeError: 'Value out of range',
    noChangesHint: 'No changes to save',
    sectionsHeading: 'Sections (Floors)',
    sectionAddBtn: 'Add Section',
    sectionNameLabel: 'Section Name',
    sectionDeleteConfirm: 'Delete this section?',
    localHeading: 'Local Appearance & Language',
    appearanceLabel: 'Appearance',
    languageLabel: 'Language',
    soundHeading: 'Sound',
    soundMutedLabel: 'Mute sounds',
    soundVolumeLabel: 'Volume',
    soundVolumeValue: (volume: number) => `Volume ${volume}%`,
    homeRouteHeading: 'Connection Route',
    homeRouteCurrent: 'Current route',
    homeRouteOptions: { auto: 'Automatic (recommended)', lan: 'LAN', relay: 'Relay', tailscale: 'Tailscale' },
    homeRouteHint: 'Changes apply on the next connection. Use Reconnect now to apply them right away. Once you pick a route, only that one is used, even if it cannot connect.',
    homeRouteRetry: 'Reconnect now',
    homeRouteBackToAuto: 'Back to automatic',
    homeRouteDisabled: 'Bind and register this device first to choose a connection route',
    homeRouteNotSaved: 'The connection route was not saved. Try again',
    homeSpeedTestStart: 'Test speed',
    homeSpeedTestCancel: 'Cancel speed test',
    homeSpeedTestRunning: 'Testing speed…',
    homeSpeedTestCancelled: 'Speed test cancelled. No results were kept',
    homeSpeedTestHint: 'For reference only. This does not change the current route or your saved preference. Auto prefers LAN whenever this computer can reach home directly, regardless of speed-test rankings',
    homeSpeedTestDisabled: 'Bind and register this device first to test speed',
    homeSpeedTestCooldown: (seconds: number) => `You can test again in ${seconds} s`,
    homeSpeedTestResult: (route, connectMs, ttfbMs, speed) => `${route}: connect ${connectMs} ms, first byte ${ttfbMs} ms, speed ${speed}`,
    homeSpeedTestFastest: 'Fastest on average',
    homeSpeedTestFastestTtfb: 'Quickest first byte',
    aboutHeading: 'About DS Bot',
    aboutCurrentVersion: 'Current Version',
    aboutLatestVersion: 'Latest Version',
    aboutUpdateBtn: 'Install DS Bot Update',
    aboutDshUpdateBtn: 'Install DSH Update',
    aboutUpdateConfirm: 'Install remote update? This will restart the service.',
    diagnosticsHeading: 'Diagnostics',
    diagnosticsRefreshBtn: 'Refresh Diagnostics',
    diagnosticsClearBtn: 'Clear Diagnostics',
    diagnosticsClearConfirm: 'Clear remote diagnostics logs?',
    openModelsSettings: 'Open Models & Capabilities Settings',
    openConnectorsSettings: 'Open Connectors Settings'
  }
}

/** 按 tech 登记的结构化 code + reason 映射双语可读文案（bot/internal 只显通用错误，绝不回显原始 message）。 */
export function formatManageError(
  lang: 'zh' | 'en',
  res: { reason?: string; code?: string }
): string {
  const m = MANAGE_STRINGS[lang]
  if (res.code && m.codeLabels[res.code]) {
    return m.codeLabels[res.code]
  }
  const a = APPROVAL_STRINGS[lang]
  if (res.reason && a.reasonLabels[res.reason]) {
    return a.reasonLabels[res.reason]
  }
  return m.codeLabels['bot/error']
}

// 文案表就位后注入给纯视图模型（shell.ts 不能反向 import 文案表，否则循环引用）
provideShellText({ status: STATUS_NAMES, open: OPEN_FLOOR_NAME })
