import { render } from 'preact'
import { useCallback, useEffect, useRef, useState } from 'preact/hooks'
import type { ConnectionSnapshot } from '../../main/dsbot/connection'
import { parseAtlas } from '../../main/scene/atlas'
import { parseSceneSpec } from '../../main/scene/spec'
import { StatusPanel } from './StatusPanel'
import { langFrom } from './status'
import type { Action } from './status'
import { Shell, shellControl } from './PixelShell'
import { applyPixelFontScale } from './font-scale'
import { applyHudTheme, resolveHudTheme } from './hud-theme'
import type { HudThemeInput } from './hud-theme'
import { parseTownProjects, type TownProject } from './town-development'
import { loadLocalAppearance } from './settings-prefs'
// 文案表在加载时把双语名称注入纯视图模型（shell.ts 经 shell-text 读取）
import './i18n'
import type { Atlas } from '../../main/scene/atlas'
import type { PixelNotice, PixelTeamPayload } from './env'
import type { SceneSpec } from '../../main/scene/spec'

const INITIAL: ConnectionSnapshot = {
  status: 'connecting',
  capabilityMode: 'legacy',
  versionHint: null,
  counts: { bots: null, rooms: null, sections: null, agents: null },
  revision: null,
  lastEventAt: null
}

export interface ShellAssets {
  atlas: Atlas
  spec: SceneSpec
  /** 小镇发展项目表（pixel-town-development）：缺失、解析失败或畸形时为空数组，不阻断 Shell 挂载。 */
  projects: readonly TownProject[]
}

// 像素资产：经 vite publicDir 拷进 out/renderer/pixel（软链指向 assets/pixel/generated 与
// testdata/pixel-office 的唯一来源，不产生第二份资产）。同源经 app://local 加载。
// 解析在此处（入口）完成：Shell 只接收已解析对象，不在渲染路径上做 I/O。
export async function loadShellAssets(fetcher: typeof fetch = fetch): Promise<ShellAssets | null> {
  try {
    // 项目表只是成长装饰的数据源：它缺失或畸形只降级为空项目表，不让整页退回连接面板（其余三者缺一仍整体降级）
    const [frames, spec, bin, projects] = await Promise.all([
      fetcher('./pixel/frames.json').then((r) => r.json() as Promise<unknown>),
      fetcher('./pixel/scene-spec.json').then((r) => r.text()),
      fetcher('./pixel/atlas.bin').then((r) => r.arrayBuffer()),
      fetcher('./pixel/town-projects.json')
        .then((r) => r.json() as Promise<unknown>)
        .then(parseTownProjects)
        .catch((): readonly TownProject[] => [])
    ])
    return { atlas: parseAtlas(frames, new Uint8Array(bin)), spec: parseSceneSpec(spec), projects }
  } catch {
    return null // 资产缺失或损坏时只显示连接状态面板，不报错（degrade-missing-field）
  }
}

export function App() {
  const [snapshot, setSnapshot] = useState<ConnectionSnapshot>(INITIAL)
  const [team, setTeam] = useState<PixelTeamPayload | null>(null)
  const [assets, setAssets] = useState<ShellAssets | null>(null)
  const lang = langFrom(navigator.language)
  useEffect(() => {
    const api = window.dshPixel
    api.onSnapshot(setSnapshot)
    void api.getSnapshot().then(setSnapshot)
    // 只读数据订阅：团队数据与提醒都只接收主进程推送；句柄在卸载时取消
    const teamSub = api.onTeam(setTeam)
    const noticeSub = api.onNotices((notice: PixelNotice) => shellControl()?.pushNotice(notice))
    void loadShellAssets().then(setAssets)
    return () => {
      teamSub.close()
      noticeSub.close()
    }
  }, [])
  // 像素字体字号按设备像素比换算（runtime-dpr-update）：挂载时应用，窗口 resize 与设备像素比变化时重算。
  // 只写文档根的 --pixel-font-unit，不进渲染状态、不每次渲染重算、不改 window.devicePixelRatio；卸载时移除监听。
  useEffect(() => {
    const apply = (): void => {
      applyPixelFontScale(document, window.devicePixelRatio)
    }
    let query: MediaQueryList | null = null
    // 设备像素比变化：监听当前分辨率的 matchMedia，变化后按新的 devicePixelRatio 重算并重建监听
    const watch = (): void => {
      query?.removeEventListener('change', onChange)
      query = typeof window.matchMedia === 'function' ? window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`) : null
      query?.addEventListener('change', onChange)
    }
    const onChange = (): void => {
      apply()
      watch()
    }
    apply()
    window.addEventListener('resize', onChange)
    watch()
    return () => {
      window.removeEventListener('resize', onChange)
      query?.removeEventListener('change', onChange)
    }
  }, [])
  // HUD 主题（appearance-precedence-and-events）：按团队偏好（主题/强调色/自定义主题）、本机外观（localStorage 的
  // dsh.pixel.appearance，只决定明暗）与系统 prefers-color-scheme 解析并写到文档根；像素场景 Canvas 不读这些变量。
  // 监听系统外观 change、跨窗口 storage 事件与设置页同页派发的 dsh-pixel-appearance 事件；team 推送变化时重新计算；卸载时移除。
  useEffect(() => {
    const scheme = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: dark)') : null
    const apply = (): void => {
      let appearance: HudThemeInput['appearance'] = 'system'
      try {
        appearance = loadLocalAppearance(window.localStorage)
      } catch {
        // 存储不可用（被禁用或抛错）时按 system 处理
      }
      // 团队载荷只声明了索引签名：这里把 prefs 收窄为主题解析需要的三个字段，非法形态一律按缺省处理。
      const raw: unknown = team?.prefs
      const record = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : null
      const prefs: HudThemeInput['prefs'] =
        record === null
          ? null
          : {
              theme: typeof record.theme === 'string' ? record.theme : null,
              accent: typeof record.accent === 'string' ? record.accent : null,
              themes: typeof record.themes === 'object' && record.themes !== null ? (record.themes as Record<string, unknown>) : undefined
            }
      applyHudTheme(document, resolveHudTheme({ prefs, appearance, systemDark: scheme?.matches === true }))
    }
    const onStorage = (): void => apply()
    apply()
    scheme?.addEventListener('change', apply)
    window.addEventListener('storage', onStorage)
    window.addEventListener('dsh-pixel-appearance', apply)
    return () => {
      scheme?.removeEventListener('change', apply)
      window.removeEventListener('storage', onStorage)
      window.removeEventListener('dsh-pixel-appearance', apply)
    }
  }, [team])
  const onAction = useCallback((action: Action): void => {
    void (action === 'retry' ? window.dshPixel.retry() : window.dshPixel.openSettings())
  }, [])
  const platform = useRef(navigator.platform.includes('Mac') ? 'darwin' : 'linux').current
  document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN'
  // 完整状态面板只承担「确实没有内容可看 / 必须用户操作」的状态（online-status-lamp-layout、pixel-office-hud-skin）：
  // 未配置、会话失效、请求被拒，或本地没有任何可显示内容（没有缓存的团队）且非在线。像素资产缺失时 Shell 不挂载，
  // 此时仍保留完整面板承载状态与操作（degrade-missing-field）。
  // 有本地缓存的团队内容或在线时直接显示 Shell（fix-offline-first-display）：连接中、重连中、离线都不展开完整面板等网络，
  // 缓存内容先上屏，连接状态由外壳顶栏的状态灯如实显示，恢复后原地更新。
  const mustAct = snapshot.status === 'unconfigured' || snapshot.status === 'auth-expired' || snapshot.status === 'forbidden-host'
  const online = snapshot.status === 'online'
  const showStatusPanel = assets === null || mustAct || (!online && team === null)
  // 完整面板与外壳互斥，绝不同时挂载
  const showShell = assets !== null && !showStatusPanel
  return (
    <div>
      {showStatusPanel && <StatusPanel snapshot={snapshot} lang={lang} onAction={onAction} />}
      {showShell && <Shell lang={lang} platform={platform} team={team} online={online} snapshot={snapshot} atlas={assets.atlas} spec={assets.spec} projects={assets.projects} />}
    </div>
  )
}

const root = document.getElementById('pixel-root')
if (root !== null) {
  render(<App />, root)
}
