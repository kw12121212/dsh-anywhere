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
}

// 像素资产：经 vite publicDir 拷进 out/renderer/pixel（软链指向 assets/pixel/generated 与
// testdata/pixel-office 的唯一来源，不产生第二份资产）。同源经 app://local 加载。
// 解析在此处（入口）完成：Shell 只接收已解析对象，不在渲染路径上做 I/O。
export async function loadShellAssets(fetcher: typeof fetch = fetch): Promise<ShellAssets | null> {
  try {
    const [frames, spec, bin] = await Promise.all([
      fetcher('./pixel/frames.json').then((r) => r.json() as Promise<unknown>),
      fetcher('./pixel/scene-spec.json').then((r) => r.text()),
      fetcher('./pixel/atlas.bin').then((r) => r.arrayBuffer())
    ])
    return { atlas: parseAtlas(frames, new Uint8Array(bin)), spec: parseSceneSpec(spec) }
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
  const onAction = useCallback((action: Action): void => {
    void (action === 'retry' ? window.dshPixel.retry() : window.dshPixel.openSettings())
  }, [])
  const platform = useRef(navigator.platform.includes('Mac') ? 'darwin' : 'linux').current
  document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN'
  return (
    <div>
      <StatusPanel snapshot={snapshot} lang={lang} onAction={onAction} />
      {assets !== null && <Shell lang={lang} platform={platform} team={team} online={snapshot.status === 'online'} atlas={assets.atlas} spec={assets.spec} />}
    </div>
  )
}

const root = document.getElementById('pixel-root')
if (root !== null) {
  render(<App />, root)
}
