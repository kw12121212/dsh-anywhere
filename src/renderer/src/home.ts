import type { RoutePreference } from '../../main/home/types'
import type { HomeView } from '../../main/view-state'

// 「家里电脑」区块（desktop-home-access）：首次设置页与设置窗口共用。只显示主进程给出的内容，流程与判断都在主进程。

type Child = Node | string | false

function make<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]>, ...children: Child[]): HTMLElementTagNameMap[K] {
  const node = Object.assign(document.createElement(tag), props)
  node.append(...children.filter((c) => c !== false))
  return node
}

const text = (content: string, className = 'intro'): HTMLElement => make('p', { className }, content)

function button(id: string, label: string, onClick: () => void, secondary = false): HTMLButtonElement {
  const node = make('button', { type: 'button', id, className: secondary ? 'secondary' : '' }, label)
  node.addEventListener('click', onClick)
  return node
}

// pairingText 把 6 位配对码分成两组，便于念和核对。
export const pairingText = (code: string): string => code.replace(/^(\d{3})(\d{3})$/, '$1 $2')

export function addressText(view: Pick<HomeView, 'fetchedAt' | 'stale'>): string {
  if (view.fetchedAt === null) return '家里地址：还没有取得，正在使用绑定时的地址'
  const at = new Date(view.fetchedAt).toLocaleString('zh-CN')
  return view.stale ? `家里地址：${at} 取得的旧地址，连上后会更新` : `家里地址：${at} 取得`
}

const ROUTE_CHOICES: [RoutePreference, string][] = [
  ['auto', '自动（推荐）'],
  ['lan', '局域网'],
  ['relay', '公网中转'],
  ['tailscale', 'Tailscale']
]

// startHomeBlock 接管页面上的区块；onView 供设置窗口同步其他控件。
export async function startHomeBlock(root: HTMLElement, onView: (view: HomeView) => void = () => {}): Promise<void> {
  let view = await window.dsh.getHome()
  let entering = false // 已绑定时点了「重新绑定」
  let confirming = false
  let error = ''

  const input = make('input', {
    className: 'home-code',
    type: 'password', // 里面有注册码，不显示
    autocomplete: 'off',
    spellcheck: false,
    placeholder: '粘贴以 dsh1; 开头的一行文字'
  })
  input.setAttribute('aria-label', '绑定码')
  const submit = button('home-bind', '绑定', () => {
    const raw = input.value
    if (raw.trim() === '') return
    input.value = ''
    error = ''
    void window.dsh
      .bindHome(raw)
      .then((r) => {
        if (!r.ok) error = r.error
        else entering = false
      })
      .catch(() => (error = '没能开始绑定，请重试。'))
      .finally(render)
  })
  input.addEventListener('input', () => (submit.disabled = input.value.trim() === ''))

  const chooseRoute = (preference: RoutePreference): void => {
    error = ''
    void window.dsh
      .setHomeRoute(preference)
      .then((r) => {
        if (!r.ok) error = r.error
      })
      .catch(() => (error = '没有保存连接路线，请重试。'))
      .finally(render)
  }
  // 与绑定码输入框一样只建一次：显示刷新时不丢焦点。
  const routeSelect = make('select', { id: 'home-route-pref' }, ...ROUTE_CHOICES.map(([value, label]) => make('option', { value }, label)))
  routeSelect.addEventListener('change', () => chooseRoute(routeSelect.value as RoutePreference))

  // 连接路线（manual-route-choice）：选择只保存，对下一次连接生效；要马上使用就点「立即重连」。
  const routeChoice = (): Child[] => {
    routeSelect.value = view.routePreference
    routeSelect.disabled = !view.routeSelectable || view.unbinding
    return [
      make('label', { htmlFor: routeSelect.id }, '连接路线'),
      routeSelect,
      view.routeSelectable
        ? text('更改后下次连接生效，点「立即重连」马上使用。选定一条路线后只走这一条，连不上也不会换到别的路线。', 'home-hint')
        : make('p', { id: 'home-route-disabled', className: 'home-hint' }, '先绑定并登记设备证书后才能选择连接路线'),
      view.routeSelectable &&
        make(
          'div',
          { className: 'actions' },
          Object.assign(button('home-retry', '立即重连', () => void window.dsh.retryHome().catch(() => {}), true), { disabled: view.unbinding }),
          view.routePreference !== 'auto' && Object.assign(button('home-route-auto', '切回自动', () => chooseRoute('auto'), true), { disabled: view.unbinding })
        )
    ]
  }

  const codeForm = (): Child[] => {
    submit.disabled = input.value.trim() === ''
    return [
      text('让这台电脑连着家里的网络，在家里电脑上运行 dsh-authgw onboard --label 名称 --text，然后粘贴它显示的一行文字。'),
      text('不在家时：先让这台电脑的系统 Tailscale 已连接，请家里运行远程登记命令（加 --remote），再粘贴它显示的一行文字。'),
      input,
      make('div', { className: 'actions' }, submit, view.host !== null && button('home-back', '返回', () => ((entering = false), (error = ''), render()), true)),
      text('密钥由系统的密码服务加密保存。登录到期后会自动重新登录，不再单独确认，请给系统账号设置密码并开启锁屏。', 'home-hint'),
      ...(view.host === null ? routeChoice() : [])
    ]
  }

  const content = (): Child[] => {
    const failed = error !== '' ? error : view.step.kind === 'failed' ? view.step.message : ''
    const alert = failed !== '' && text(failed, 'error')
    if (view.step.kind === 'waiting' && view.step.pairing !== undefined) {
      const { code, host, label } = view.step.pairing
      return [
        text(`登记目标：${host}，设备名：${label}。目标不对，或不是你自己发起的，请取消。`),
        text('把这 6 位配对码私下交给家里操作终端的人录入，不要发群，也不要截图：'),
        make('code', { id: 'home-pairing', className: 'home-fingerprint' }, pairingText(code)),
        text('录入后家里终端会显示指纹，与这串完全一致再按 y：'),
        make('code', { id: 'home-fingerprint', className: 'home-fingerprint' }, view.step.fingerprint ?? ''),
        text('等待家里确认，最长 5 分 30 秒，且不超过家里的 10 分钟窗口。请保持系统 Tailscale 已连接，不要关闭应用，完成后会自动进入使用。', 'home-hint'),
        button('home-cancel', '取消', () => void window.dsh.cancelBindHome(), true)
      ]
    }
    if (view.step.kind === 'waiting') {
      return [
        ...(view.step.fingerprint === null
          ? [text('正在连接家里电脑…')]
          : [
              text('请在家里电脑上核对这串指纹，一致再按 y：'),
              make('code', { id: 'home-fingerprint', className: 'home-fingerprint' }, view.step.fingerprint),
              text('等待家里电脑确认，最长 5 分钟。', 'home-hint')
            ]),
        button('home-cancel', '取消', () => void window.dsh.cancelBindHome(), true)
      ]
    }
    if (view.host !== null && !entering) {
      return [
        text(`已绑定：${view.host}`),
        make('p', { id: 'home-route', className: 'intro' }, `当前路线：${view.route}`),
        view.routeProblem !== null && make('p', { id: 'home-route-problem', className: 'error' }, view.routeProblem),
        ...routeChoice(),
        text(addressText(view)),
        view.notice !== null && text(view.notice, 'notice'),
        alert,
        confirming && text('解除后会清除这台电脑的登记和登录，恢复使用原来的地址；原来的登录可能需要重新粘贴带 token 的地址。要再次绑定需要回家。家里电脑上还要吊销这台电脑。', 'notice'),
        confirming
          ? make(
              'div',
              { className: 'actions' },
              button('home-unbind-yes', '确认解除', () => ((confirming = false), void window.dsh.unbindHome(), render())),
              button('home-unbind-no', '取消', () => ((confirming = false), render()), true)
            )
          : make(
              'div',
              { className: 'actions' },
              button('home-rebind', '重新绑定', () => ((entering = true), render()), true),
              Object.assign(
                button('home-unbind', view.unbinding ? '正在解除' : '解除绑定', () => ((confirming = true), render()), true),
                { disabled: view.unbinding }
              )
            )
      ]
    }
    if (!view.available) return [text('这个安装包没有内置家里的根证书，不能绑定。')]
    return [view.notice !== null && text(view.notice, 'notice'), alert, ...codeForm()]
  }

  function render(): void {
    const focused = [input, routeSelect].find((node) => document.activeElement === node)
    root.replaceChildren(make('h2', {}, '家里电脑'), ...content().filter((c) => c !== false))
    if (focused?.isConnected) focused.focus()
  }

  const update = (next: HomeView): void => {
    if (next.step.kind !== 'idle') error = ''
    view = next
    render()
    onView(next)
  }
  window.dsh.onHome(update)
  update(view)
}
