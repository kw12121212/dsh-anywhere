// 绑定与绑定后问题的说明：讲清楚原因和怎么办，不含任何输入原文。主进程与渲染页共用，不依赖 Node。
import type { BindReason, EnrollReason, HomeProblem, HomeProblemKind, RouteKind, RouteReason, RouteStatus } from './types'

type Lang = 'zh' | 'en'

const BIND: Record<BindReason | EnrollReason, string> = {
  'no-roots': '这个安装包没有内置家里的根证书，不能绑定。请换用正式发布的安装包。',
  'no-keyring': '系统没有可用的密钥保管服务，不能绑定。Linux 上请先启用 GNOME 钥匙串或 KWallet，再重新打开应用。',
  'no-code': '这一行只有地址，没有注册码。请在家里电脑上重新运行登记命令。',
  'other-home': '这一行是另一个家的地址，而且没有注册码，没有改动。要换到那个家，请在那边的电脑上运行登记命令。',
  'save-failed': '家里已同意，但本机没能保存，原来的设置没有变。请检查磁盘空间与系统钥匙串，再重新运行登记命令。',
  'no-lan-address': '绑定码里没有家里的局域网地址，请检查家里电脑的设置。',
  unreachable: '连不上家里电脑。请确认这台电脑在家里的网络中，并且登记命令还在运行。',
  'not-home': '对方不是你家的电脑（证书不对），没有提交任何内容。',
  'bad-code': '注册码无效、过期或已经用过，请在家里电脑上重新运行登记命令。',
  'pair-rejected': '配对码不正确或已作废，没有改动。请在家里电脑上重新运行登记命令。',
  declined: '家里电脑没有同意这次绑定。',
  interrupted: '等待中断：超过 5 分钟没有确认，或家里的登记命令已退出。',
  'bad-reply': '家里电脑返回的内容不对，请确认两边都是最新版本。',
  'not-confirmed': '没有确认成功：登记没有完成，原来的绑定不变。请在家里电脑上重新运行登记命令。'
}

const REMOTE_UNREACHABLE = '连不上家里电脑。请确认这台电脑已联网、系统 Tailscale 已连接，并且家里的远程登记命令还在运行。'

// remote 表示用的是远程登记码：连不上时要检查的东西不同。
export const bindMessage = (reason: BindReason | EnrollReason, remote = false): string => (remote && reason === 'unreachable' ? REMOTE_UNREACHABLE : BIND[reason])
export const BAD_CODE_LINE = '绑定码不完整或有误，请完整粘贴登记命令显示的那一行。'
export const NOT_CODE_LINE = '这不是绑定码。请粘贴家里电脑上登记命令显示的、以 dsh1; 开头的一行。'

const ROUTE: Record<Lang, Record<RouteKind, string>> = {
  zh: { lan: '局域网', relay: '公网中转', tailscale: 'Tailscale' },
  en: { lan: 'LAN', relay: 'relay', tailscale: 'Tailscale' }
}

const PHASE: Record<Lang, Record<RouteStatus['phase'], string>> = {
  zh: { idle: '未连接', connected: '未连接', switching: '正在切换', offline: '连不上家里', untrusted: '已停止：对方不是你家的电脑' },
  en: { idle: 'Not connected', connected: 'Not connected', switching: 'Switching', offline: 'Home unreachable', untrusted: 'Stopped: not your home computer' }
}

const FAILURE: Record<Lang, Record<RouteReason, string>> = {
  zh: {
    timeout: '连接超时',
    refused: '拒绝连接',
    dns: '找不到地址',
    untrusted: '证书不受信任，不是你家的电脑',
    other: '连接失败',
    unavailable: '家里没有提供这条路线'
  },
  en: {
    timeout: 'timed out',
    refused: 'refused the connection',
    dns: 'address not found',
    untrusted: 'certificate not trusted, not your home computer',
    other: 'connection failed',
    unavailable: 'your home does not offer this route'
  }
}

export function routeText(s: Pick<RouteStatus, 'phase' | 'route'>): string {
  return s.phase === 'connected' && s.route !== null ? ROUTE.zh[s.route] : PHASE.zh[s.phase]
}

// routeProblemText 说明最近一次没连上时每条路线的原因；没有失败时为 null。
export function routeProblemText(s: Pick<RouteStatus, 'failures'>): string | null {
  const reasons = Object.entries(s.failures).map(([kind, why]) => `${ROUTE.zh[kind as RouteKind]}：${FAILURE.zh[why]}`)
  return reasons.length === 0 ? null : reasons.join('；')
}

// routeTextIn 把上面两个函数给出的说明换成界面语言。主进程不知道像素页选了哪种语言，这些说明又只由固定的几句组成。
export function routeTextIn(text: string, lang: Lang): string {
  if (lang === 'zh') return text
  return [ROUTE, PHASE, FAILURE]
    .flatMap((t) => Object.entries(t.zh).map(([key, zh]) => [zh, (t.en as Record<string, string>)[key]!] as const))
    .reduce((out, [zh, en]) => out.replaceAll(zh, en), text)
    .replaceAll('：', ': ')
    .replaceAll('；', '; ')
}

export const ROUTE_NOT_SELECTABLE = '先绑定并登记设备证书后才能选择连接路线'
export const ROUTE_NOT_SAVED = '没有保存：本机存储出错，请再试一次。'

export interface ProblemText {
  title: string
  detail: string
  // retry：点重试可以继续；settings：需要重新绑定。
  action: 'retry' | 'settings'
}

const PROBLEM: Record<Lang, Record<HomeProblemKind, [title: string, detail: string]>> = {
  zh: {
    'code-rejected': ['动态码没有被接受', '请检查这台电脑的日期和时间是否准确，然后重试。'],
    throttled: ['尝试次数过多', '请稍后重试。'],
    revoked: ['这台电脑已被吊销', '家里电脑已经停用这台电脑。如需继续使用，请回家重新绑定。'],
    'certificate-expired': ['这台电脑的证书已过期', '请回家重新绑定。'],
    'unknown-device': ['家里没有这台电脑的登记', '请回家重新绑定。'],
    'key-lost': ['读不出这台电脑的密钥', '系统钥匙串可能被清空、锁定或换了账号。解锁后重试；仍不行就回家重新绑定。'],
    impostor: ['连接不安全，已停止', '这条路线上的服务器不是你家的电脑，没有发送任何内容。换一个网络再试。']
  },
  en: {
    'code-rejected': ['The code was not accepted', "Check that this computer's date and time are correct, then retry."],
    throttled: ['Too many attempts', 'Retry later.'],
    revoked: ['This computer was revoked', 'Your home computer has disabled this computer. Bind again at home to keep using it.'],
    'certificate-expired': ["This computer's certificate has expired", 'Bind again at home.'],
    'unknown-device': ['This computer is not registered at home', 'Bind again at home.'],
    'key-lost': ["Cannot read this computer's key", 'The system keychain may be cleared, locked, or under another account. Unlock it and retry, or bind again at home.'],
    impostor: ['Connection stopped: not safe', 'The server on this route is not your home computer. Nothing was sent. Try another network.']
  }
}

export function problemText(p: HomeProblem, lang: Lang = 'zh'): ProblemText {
  const [title, plain] = PROBLEM[lang][p.kind]
  let detail = plain
  if (p.kind === 'throttled' && p.retryAfterSeconds !== undefined) {
    detail = lang === 'zh' ? `请 ${p.retryAfterSeconds} 秒后重试。` : `Retry in ${p.retryAfterSeconds} seconds.`
  }
  if (p.kind === 'impostor' && p.route !== undefined) {
    detail = lang === 'zh' ? detail.replace('这条路线', `${ROUTE.zh[p.route]}路线`) : detail.replace('this route', `the ${ROUTE.en[p.route]} route`)
  }
  const retry = p.kind === 'code-rejected' || p.kind === 'throttled' || p.kind === 'impostor' || p.kind === 'key-lost'
  return { title, detail, action: retry ? 'retry' : 'settings' }
}
