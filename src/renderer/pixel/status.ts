// 像素办公室开发期入口连接状态面板的视图模型：由主进程推送的连接快照派生全部可见文案。
// 纯函数，中英双语（pixel-office-a11y-minimal：English 模式无未本地化中文；状态有文字与形状，不只靠颜色）。
import type { ConnectionSnapshot, ConnectionStatus } from '../../main/dsbot/connection'
import { problemText } from '../../main/home/messages'

export type Lang = 'zh' | 'en'
export type Tone = 'ok' | 'busy' | 'bad'
export type Action = 'open-settings' | 'retry'

interface Strings {
  title: string
  statusLabel: Record<ConnectionStatus, string>
  statusDetail: Record<ConnectionStatus, string>
  configInvalidLabel: string
  configInvalidDetail: string
  versionHint: (dsBot: string, dsh: string) => string
  legacy: string
  counts: { bots: string; rooms: string; sections: string; agents: string }
  lastEvent: (time: string) => string
  actions: Record<Action, string>
  statusName: string
}

export const STRINGS: Record<Lang, Strings> = {
  zh: {
    title: 'DSH Office 连接状态',
    statusLabel: {
      unconfigured: '未配置',
      connecting: '连接中',
      online: '在线',
      reconnecting: '重连中',
      'auth-expired': '会话失效',
      'forbidden-host': '请求被拒'
    },
    statusDetail: {
      unconfigured: '尚未保存 harness 地址，请在设置中粘贴 dsh-url 输出的地址。',
      connecting: '正在与 DSH 握手并同步团队数据。',
      online: '已连接，团队数据随 DSH 推送实时更新。',
      reconnecting: '暂时无法连接 DSH，正在自动重试。',
      'auth-expired': 'DSH 会话已失效。请在 DSH 主机上运行 dsh-url 获取新地址，然后在设置中粘贴并保存。',
      'forbidden-host': 'DSH 拒绝了本次请求的 Host 或 Origin，请确认设置中的地址与 DSH 的受信主机一致。'
    },
    configInvalidLabel: '已有配置无效',
    configInvalidDetail: '已保存的配置文件损坏或地址无效，请在设置中重新输入有效的 harness 地址。',
    versionHint: (dsBot, dsh) => `远端版本 DS-Bot ${dsBot}、dsh ${dsh} 与已测版本不同，部分功能可能不可用。`,
    legacy: '此远端版本不支持能力握手，新能力不可用。',
    counts: { bots: 'Bot', rooms: '群', sections: '分组', agents: 'Agent' },
    lastEvent: (time) => `最近推送：${time}`,
    actions: { 'open-settings': '打开设置', retry: '重试' },
    statusName: '连接状态'
  },
  en: {
    title: 'DSH Office connection',
    statusLabel: {
      unconfigured: 'Not configured',
      connecting: 'Connecting',
      online: 'Online',
      reconnecting: 'Reconnecting',
      'auth-expired': 'Session expired',
      'forbidden-host': 'Request rejected'
    },
    statusDetail: {
      unconfigured: 'No harness address is saved yet. Paste the address printed by dsh-url in Settings.',
      connecting: 'Handshaking with DSH and syncing team data.',
      online: 'Connected. Team data updates live as DSH pushes changes.',
      reconnecting: 'DSH is unreachable for now. Retrying automatically.',
      'auth-expired': 'The DSH session has expired. Run dsh-url on the DSH host to get a new address, then paste it in Settings and save.',
      'forbidden-host': 'DSH rejected the Host or Origin of this request. Make sure the address in Settings matches the trusted host of DSH.'
    },
    configInvalidLabel: 'Saved configuration is invalid',
    configInvalidDetail: 'The saved configuration is corrupted or invalid. Open Settings to enter a valid harness address.',
    versionHint: (dsBot, dsh) => `The remote runs DS-Bot ${dsBot} and dsh ${dsh}, which differ from the tested versions. Some features may be unavailable.`,
    legacy: 'This remote version does not support the capability handshake. New features are unavailable.',
    counts: { bots: 'Bots', rooms: 'Rooms', sections: 'Sections', agents: 'Agents' },
    lastEvent: (time) => `Last update: ${time}`,
    actions: { 'open-settings': 'Open Settings', retry: 'Retry' },
    statusName: 'Connection status'
  }
}

// 每种状态一个不同形状的符号，配合文字标签，不只靠颜色区分。
const ICON: Record<ConnectionStatus, string> = {
  unconfigured: '?',
  connecting: '…',
  online: '✓',
  reconnecting: '↻',
  'auth-expired': '!',
  'forbidden-host': '✕'
}

const TONE: Record<ConnectionStatus, Tone> = {
  unconfigured: 'busy',
  connecting: 'busy',
  online: 'ok',
  reconnecting: 'busy',
  'auth-expired': 'bad',
  'forbidden-host': 'bad'
}

const ACTIONS: Record<ConnectionStatus, Action[]> = {
  unconfigured: ['open-settings'],
  connecting: [],
  online: [],
  reconnecting: ['retry'],
  'auth-expired': ['open-settings'],
  'forbidden-host': ['retry', 'open-settings']
}

export interface StatusView {
  title: string
  statusName: string
  label: string
  icon: string
  tone: Tone
  detail: string
  versionHint: string | null
  legacy: string | null
  counts: { label: string; value: number }[]
  lastEvent: string | null
  actions: { action: Action; label: string }[]
}

export function langFrom(language: string | undefined): Lang {
  return language !== undefined && /^en\b/i.test(language) ? 'en' : 'zh'
}

function clock(at: number): string {
  const d = new Date(at)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

export function statusView(snapshot: ConnectionSnapshot, lang: Lang): StatusView {
  const s = STRINGS[lang]
  const counts = (['bots', 'rooms', 'sections', 'agents'] as const).flatMap((key) => {
    const value = snapshot.counts[key]
    return value === null ? [] : [{ label: s.counts[key], value }]
  })
  const isInvalid = snapshot.status === 'unconfigured' && snapshot.configInvalid === true
  // 绑定了家里电脑时按原因说明（desktop-home-access/problems-are-named），不提示粘贴 dsh-url
  const problem = snapshot.status === 'auth-expired' && snapshot.homeProblem !== undefined ? problemText(snapshot.homeProblem, lang) : null
  const actions: Action[] = problem === null ? ACTIONS[snapshot.status] : problem.action === 'retry' ? ['retry', 'open-settings'] : ['open-settings']
  return {
    title: s.title,
    statusName: s.statusName,
    label: problem?.title ?? (isInvalid ? s.configInvalidLabel : s.statusLabel[snapshot.status]),
    icon: ICON[snapshot.status],
    tone: isInvalid ? 'bad' : TONE[snapshot.status],
    detail: problem?.detail ?? (isInvalid ? s.configInvalidDetail : s.statusDetail[snapshot.status]),
    versionHint: snapshot.versionHint === null ? null : s.versionHint(snapshot.versionHint.dsBot ?? '?', snapshot.versionHint.dsh ?? '?'),
    legacy: snapshot.status === 'online' && snapshot.capabilityMode === 'legacy' ? s.legacy : null,
    counts,
    lastEvent: snapshot.lastEventAt === null ? null : s.lastEvent(clock(snapshot.lastEventAt)),
    actions: actions.map((action) => ({ action, label: s.actions[action] }))
  }
}
