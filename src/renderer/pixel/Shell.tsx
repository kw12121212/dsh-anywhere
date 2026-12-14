// 像素办公室外壳（electron-office-readonly-shell → electron-office-chat-ops-wiring）：
// 三级导航 + Canvas 楼层 + 会话内的聊天面板与审批/写操作停靠区 + HUD（搜索、需要你、静音、离线与缓存）。
// 导航、总览、搜索、需要你、未读全部由 shell.ts 的纯函数派生；停靠区卡片由 approvals.ts 按 tech 登记的数据源解码，
// 写调用只经 ApprovalDock / ChatPanel 发出。离线时状态条与面包屑同时提示（不在像素场景内画水印）。
import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import type { Atlas } from '../../main/scene/atlas'
import { buildScene, type Scene } from '../../main/scene/scene'
import type { SceneSpec } from '../../main/scene/spec'
import type { PixelNotice, PixelQueuedSend, PixelSearchHit, PixelTeamPayload } from './env'
import { ApprovalDock } from './ApprovalDock'
import { buildControlModel, buildDockModel } from './approvals'
import { ChatPanel } from './ChatPanel'
import type { RosterMember } from './chat'
import { canSteerWhenBusy, decodeImageLimits } from './chat-interaction'
import { APPROVAL_STRINGS, MANAGE_STRINGS, ROOM_OBJECTS_STRINGS, SETTINGS_STRINGS, SHELL_STRINGS, TOOLS_STRINGS } from './i18n'
import { ManageAgentsPanel } from './ManageAgentsPanel'
import { ManageBotsPanel } from './ManageBotsPanel'
import { ManageBrowserPanel } from './ManageBrowserPanel'
import { ManageMemoryPanel } from './ManageMemoryPanel'
import { SettingsPanel, type SettingsTab } from './SettingsPanel'
import { decodeSideChats } from './side-chat'
import { browserSoundHost, createSoundPlayer, soundEventForNotice } from './sound'
import { RoomObjectsPanel, type RoomObjectTab } from './RoomObjectsPanel'
import { createSurface, paint } from './canvas-painter'
import { drawFloor, type Viewport } from './draw-floor'
import { browserEnv, createScheduler, type RepaintScheduler } from './scheduler'
import {
  buildNeedsYou,
  buildOverview,
  buildSearchIndex,
  deriveUnread,
  initialNav,
  integerScale,
  navBack,
  navOpen,
  search,
  shortcutFor,
  visibleRange,
  type Level,
  type NavState
} from './shell'
import type { Lang } from './status'

export interface ShellProps {
  lang: Lang
  platform: string
  team: PixelTeamPayload | null
  online: boolean
  atlas: Atlas
  spec: SceneSpec
}

export interface ShellControl {
  openSearch(): void
  openNeedsYou(): void
  openManageBots(): void
  openManageAgents(): void
  openManageMemory(): void
  openManageBrowser(): void
  pushNotice(notice: PixelNotice): void
}

let control: ShellControl | null = null
/** 供入口把快捷键与推送转给当前挂载的骨架（页面只有一个实例）。 */
export function shellControl(): ShellControl | null {
  return control
}

type Panel = 'none' | 'search' | 'needsyou' | 'offline' | 'manage-bots' | 'manage-agents' | 'manage-memory' | 'manage-browser' | 'settings'

type ChatTarget = { readonly kind: 'room'; readonly id: string } | { readonly kind: 'bot'; readonly id: string }

export function Shell({ lang: propLang, platform, team, online, atlas, spec }: ShellProps): preact.JSX.Element {
  const [langOverride, setLangOverride] = useState<Lang | null>(null)
  const lang: Lang = langOverride ?? propLang
  const s = SHELL_STRINGS[lang]
  const [nav, setNav] = useState<NavState>(initialNav)
  const [panel, setPanel] = useState<Panel>('none')
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('models')
  const [settingsIntSection, setSettingsIntSection] = useState<'im' | 'schedules' | 'usage' | 'secrets' | 'connectors' | 'mail' | undefined>(undefined)
  const [roomObjectTab, setRoomObjectTab] = useState<RoomObjectTab | null>(null)
  const [query, setQuery] = useState('')
  const [notices, setNotices] = useState<PixelNotice[]>([])
  const [soundMuted, setSoundMuted] = useState(false)
  const soundRef = useRef(createSoundPlayer(browserSoundHost(), false))
  const [offlineQuery, setOfflineQuery] = useState('')
  const [offlineQueue, setOfflineQueue] = useState<readonly PixelQueuedSend[]>([])
  const [offlineHits, setOfflineHits] = useState<readonly PixelSearchHit[]>([])
  const [offlineCleared, setOfflineCleared] = useState(false)
  const [helloCaps, setHelloCaps] = useState<string[]>([])
  const offlineSearchSeq = useRef(0)
  const [feedTick, setFeedTick] = useState(0)
  const prevTeamRef = useRef(team)
  useEffect(() => {
    if (team !== null && team !== prevTeamRef.current) {
      setFeedTick((n) => n + 1)
    }
    prevTeamRef.current = team
  }, [team])

  useEffect(() => {
    let alive = true
    const applyCaps = (snap: unknown): void => {
      if (!alive || !snap || typeof snap !== 'object') return
      const caps = (snap as { capabilities?: unknown }).capabilities
      if (Array.isArray(caps)) {
        setHelloCaps(caps.filter((c): c is string => typeof c === 'string'))
      }
    }
    void window.dshPixel?.getSnapshot?.().then(applyCaps).catch(() => {})
    const sub = window.dshPixel?.onSnapshot?.(applyCaps) as (() => void) | { dispose?: () => void } | undefined
    return () => {
      alive = false
      if (typeof sub === 'function') sub()
      else sub?.dispose?.()
    }
  }, [online])
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const schedulerRef = useRef<RepaintScheduler | null>(null)
  // canvas 挂载代次：callback ref 在 canvas 真正挂到 DOM 时递增，驱动重绘 effect 重跑
  const [canvasTick, setCanvasTick] = useState(0)
  const canvasCallback = useRef((node: HTMLCanvasElement | null): void => {
    canvasRef.current = node
    if (node !== null) setCanvasTick((n) => n + 1)
  }).current

  const live = (team?.work ?? {}) as Record<string, unknown>
  const reducedMotion = typeof window !== 'undefined' && (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false)
  const prevSceneRef = useRef<Scene | null>(null)
  const [walkTick, setWalkTick] = useState(0)
  const scene = useMemo(() => {
    const next = reducedMotion
      ? buildScene(spec, atlas, team ?? {}, live, null, 0)
      : buildScene(spec, atlas, team ?? {}, live, prevSceneRef.current, walkTick)
    prevSceneRef.current = next
    return next
  }, [spec, atlas, team, live, reducedMotion, walkTick])

  const hasWalkingBots = scene.bots.some(
    (b) => b.moving || (b.cell !== null && b.targetCell !== null && (b.cell.x !== b.targetCell.x || b.cell.y !== b.targetCell.y))
  )
  useEffect(() => {
    if (reducedMotion || !hasWalkingBots) return
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return
      setWalkTick((t) => t + 1)
    }, 150)
    return () => window.clearInterval(timer)
  }, [reducedMotion, hasWalkingBots])
  const readChats = useMemo(() => new Set(team?.readChats ?? []), [team])
  const overview = useMemo(() => buildOverview(team, live, lang), [team, live, lang])
  const needsYou = useMemo(() => buildNeedsYou(team, live), [team, live])
  const index = useMemo(() => buildSearchIndex(team), [team])
  const unread = useMemo(() => deriveUnread(team, readChats), [team, readChats])
  const hits = useMemo(() => search(index, query), [index, query])

  // 审批/写操作停靠区：全部卡片按 tech/dsbot-api 登记的 state 键解码（live 键已并入顶层的团队快照）
  const dock = useMemo(() => buildDockModel(team ?? {}), [team])
  // 「审批待处理」音效：待处理项比上一份快照多时响一次（首次加载不响）
  const prevPendingRef = useRef<number | null>(null)
  useEffect(() => {
    const prev = prevPendingRef.current
    prevPendingRef.current = dock.pendingCount
    if (prev !== null && dock.pendingCount > prev) soundRef.current.play('approval')
  }, [dock.pendingCount])

  const floorName = (floorId: string): string => overview.find((r) => r.floorId === floorId)?.name ?? floorId
  const currentRoom = nav.roomId === null ? null : (team?.rooms as { id: string; name?: string }[] | undefined)?.find((r) => r.id === nav.roomId)
  const currentBot = nav.roomId === null ? null : (team?.bots as { id: string; name?: string; sessionId?: string; parts?: string[] }[] | undefined)?.find((b) => b.id === nav.roomId)
  const chatTarget: ChatTarget | null =
    nav.level === 'room' && nav.roomId !== null ? (currentRoom !== undefined ? { kind: 'room', id: nav.roomId } : { kind: 'bot', id: nav.roomId }) : null
  const targetKey = chatTarget === null ? '' : `${chatTarget.kind}:${chatTarget.id}`
  // 停止/暂停按钮的门控：仅在当前 Bot/群确有 running/waiting 工作或 paused 项时显示
  //（targetKey 把目标的种类与 id 压成一个稳定依赖）
  const controlModel = useMemo(() => (chatTarget === null ? null : buildControlModel(team ?? {}, chatTarget)), [team, targetKey])
  const roster = useMemo(() => {
    const map = new Map<string, RosterMember>()
    for (const bot of (team?.bots as { id: string; name?: string; color?: string }[] | undefined) ?? []) {
      map.set(bot.id, { name: bot.name ?? bot.id, color: bot.color ?? null })
    }
    return map
  }, [team])
  const botNames = useMemo(() => new Map([...roster].map(([id, member]) => [id, member.name])), [roster])
  // 会话 id → Bot 名：提问卡按 sessionId 归属到 Bot
  const sessionNames = useMemo(() => {
    const map = new Map<string, string>()
    for (const bot of (team?.bots as { id: string; name?: string; sessionId?: unknown; parts?: unknown }[] | undefined) ?? []) {
      const name = bot.name ?? bot.id
      if (typeof bot.sessionId === 'string' && bot.sessionId !== '') map.set(bot.sessionId, name)
      if (Array.isArray(bot.parts)) {
        for (const part of bot.parts) {
          if (typeof part === 'string' && part !== '') map.set(part, name)
        }
      }
    }
    return map
  }, [team])
  const readOnly = Boolean((team as { readOnly?: boolean } | null)?.readOnly)
  // state.browser 字段缺失时不显示浏览器入口不报错；为 true/false 时显示（false 时面板内提示未启用且不轮询）
  const hasBrowserField = team !== null && typeof (team as { browser?: unknown }).browser === 'boolean'
  // 离线搜索命中的归属：群名、Bot 名或会话所属 Bot 名，都没有时显示 id
  const chatTitle = (id: string): string =>
    (team?.rooms as { id: string; name?: string }[] | undefined)?.find((r) => r.id === id)?.name ?? botNames.get(id) ?? sessionNames.get(id) ?? id

  // 快捷键：Ctrl/Cmd+K 搜索、Ctrl/Cmd+1 需要你、Ctrl/Cmd+Shift+B Bot/群管理、Ctrl/Cmd+Shift+A Agent 管理
  const mod = platform === 'darwin' ? 'metaKey' : 'ctrlKey'
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'k' && e[mod] && !e.shiftKey) {
        e.preventDefault()
        setPanel('search')
      } else if (e.key === '1' && e[mod] && !e.shiftKey) {
        e.preventDefault()
        setPanel('needsyou')
      } else if (e.key.toLowerCase() === 'b' && e[mod] && e.shiftKey) {
        e.preventDefault()
        setPanel('manage-bots')
      } else if (e.key.toLowerCase() === 'a' && e[mod] && e.shiftKey) {
        e.preventDefault()
        setPanel('manage-agents')
      } else if (e.key.toLowerCase() === 'm' && e[mod] && e.shiftKey) {
        e.preventDefault()
        setPanel('manage-memory')
      } else if (e.key.toLowerCase() === 'j' && e[mod] && e.shiftKey) {
        if (hasBrowserField) {
          e.preventDefault()
          setPanel('manage-browser')
        }
      } else if (e.key.toLowerCase() === 's' && e[mod] && e.shiftKey) {
        e.preventDefault()
        setSettingsTab('models')
        setSettingsIntSection(undefined)
        setPanel('settings')
      } else if (e.key === 'Escape') {
        setPanel('none')
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [mod, hasBrowserField])

  // 对外控制句柄（入口用它把主进程推送的提醒转进来）；「消息到达」等提醒按 kind 触发对应音效
  useEffect(() => {
    control = {
      openSearch: () => setPanel('search'),
      openNeedsYou: () => setPanel('needsyou'),
      openManageBots: () => setPanel('manage-bots'),
      openManageAgents: () => setPanel('manage-agents'),
      openManageMemory: () => setPanel('manage-memory'),
      openManageBrowser: () => setPanel('manage-browser'),
      pushNotice: (notice) => {
        setNotices((prev) => [...prev.slice(-4), notice])
        const event = soundEventForNotice(notice.kind)
        if (event !== null) soundRef.current.play(event)
      }
    }
    return () => {
      control = null
    }
  }, [])

  // 离线面板的队列：打开时读一次，恢复在线后短时间内再读两次以反映补发结果
  useEffect(() => {
    if (panel !== 'offline') return
    let cancelled = false
    const list = window.dshPixel?.offlineListQueue
    const tick = async (): Promise<void> => {
      if (!list) return
      const items = await list().catch(() => [] as PixelQueuedSend[])
      if (!cancelled) setOfflineQueue(items)
    }
    void tick()
    const timers = [1500, 4000].map((ms) => window.setTimeout(() => void tick(), ms))
    return () => {
      cancelled = true
      for (const timer of timers) window.clearTimeout(timer)
    }
  }, [panel, online])

  // 离线消息搜索（仅当前源）：输入即搜，迟到的旧结果丢弃
  useEffect(() => {
    const q = offlineQuery.trim()
    if (panel !== 'offline' || q === '') {
      setOfflineHits([])
      return
    }
    const run = window.dshPixel?.offlineSearch
    if (!run) return
    const seq = (offlineSearchSeq.current += 1)
    void run(q)
      .then((found) => {
        if (offlineSearchSeq.current === seq) setOfflineHits(found)
      })
      .catch(() => {})
  }, [offlineQuery, panel])

  // Canvas 重绘：楼层视图与房间内部；数据变更或视口变化时排队一帧，隐藏时暂停
  useEffect(() => {
    const canvas = canvasRef.current
    if (canvas === null || nav.level === 'overview') return // canvas 尚未挂载：挂载后 canvasTick 变化会重跑
    const floorId = nav.floorId ?? overview[0]?.floorId
    if (floorId === undefined) return
    const scheduler = createScheduler(browserEnv(), () => {
      const layout = scene.layouts.get(floorId)
      if (layout === undefined) return
      const box = canvas.parentElement?.getBoundingClientRect()
      const cssW = Math.max(64, Math.floor(box?.width ?? 640))
      const cssH = Math.max(64, Math.floor(box?.height ?? 480))
      const dpr = window.devicePixelRatio || 1
      const scale = integerScale(layout.width * 16, layout.height * 16, cssW, cssH, dpr)
      const range = visibleRange(layout.width * 16 * scale, layout.height * 16 * scale, 0, 0, cssW * dpr, cssH * dpr)
      const view: Viewport = { width: cssW * dpr, height: cssH * dpr, scrollX: range.x, scrollY: range.y, scale }
      const buffer = drawFloor({ scene, floorId, atlas, view, background: { r: 6, g: 7, b: 15, a: 255 }, reducedMotion })
      paint(createSurface(canvas, cssW, cssH, dpr), buffer)
    })
    schedulerRef.current = scheduler
    const onVisibility = (): void => {
      if (document.visibilityState === 'hidden') scheduler.pause()
      else scheduler.resume()
    }
    document.addEventListener('visibilitychange', onVisibility)
    scheduler.request()
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      scheduler.dispose()
      schedulerRef.current = null
    }
  }, [nav, scene, atlas, overview, canvasTick])

  const enterFloor = (floorId: string): void => {
    setNav(navOpen(nav, 'floor', floorId))
  }
  const enterRoom = (roomId: string, floorId: string | null): void => {
    const withFloor: NavState = { ...nav, floorId: floorId ?? nav.floorId }
    setNav(navOpen(withFloor, 'room', roomId))
    // 本地未读标记：仅写本地状态文件，不触发远端端点调用，失败静默忽略以免阻塞浏览
    void window.dshPixel?.markRead?.(roomId)?.catch(() => {})
  }

  return (
    <div class="pixel-shell">
      <header class="pixel-shell__bar">
        <nav class="pixel-shell__crumbs" aria-label={s.breadcrumb}>
          <button type="button" class="pixel-shell__crumb" aria-current={nav.level === 'overview' ? 'page' : undefined} onClick={() => setNav(initialNav())} data-testid="crumb-overview">
            {s.appName}
          </button>
          {nav.level !== 'overview' && (
            <button type="button" class="pixel-shell__crumb" aria-current={nav.level === 'floor' ? 'page' : undefined} onClick={() => setNav(navBack(nav))} data-testid="crumb-floor">
              {floorName(nav.floorId ?? '')}
            </button>
          )}
          {nav.level === 'room' && (
            <span class="pixel-shell__crumb" aria-current="page" data-testid="crumb-room">
              {currentRoom?.name ?? currentBot?.name ?? nav.roomId}
            </span>
          )}
          {!online && (
            // 离线提示同时在状态条与面包屑出现；像素场景内不画水印
            <span class="pixel-shell__crumb pixel-shell__crumb--offline" data-testid="crumb-offline">
              {s.offline}
            </span>
          )}
        </nav>
        <div class="pixel-shell__actions">
          {unread.total > 0 && (
            <span class="pixel-shell__unread" data-testid="unread-total">
              {s.unread(unread.total)}
            </span>
          )}
          {!online && (
            <span class="pixel-shell__offline" data-testid="shell-offline-badge">
              {s.offline}
            </span>
          )}
          <button
            type="button"
            data-testid="sound-mute-btn"
            aria-pressed={soundMuted}
            aria-label={soundMuted ? APPROVAL_STRINGS[lang].unmuteSound : APPROVAL_STRINGS[lang].muteSound}
            onClick={() => {
              const next = !soundMuted
              setSoundMuted(next)
              soundRef.current.setMuted(next)
            }}
          >
            {soundMuted ? APPROVAL_STRINGS[lang].unmuteSound : APPROVAL_STRINGS[lang].muteSound}
          </button>
          <button type="button" onClick={() => setPanel('manage-bots')} data-testid="open-manage-bots" title={shortcutFor(platform, 'shift+b')}>
            {MANAGE_STRINGS[lang].openManageBots}
          </button>
          <button type="button" onClick={() => setPanel('manage-agents')} data-testid="open-manage-agents" title={shortcutFor(platform, 'shift+a')}>
            {MANAGE_STRINGS[lang].openManageAgents}
          </button>
          <button type="button" onClick={() => setPanel('manage-memory')} data-testid="open-manage-memory" title={shortcutFor(platform, 'shift+m')}>
            {TOOLS_STRINGS[lang].openMemory}
          </button>
          {hasBrowserField && (
            <button type="button" onClick={() => setPanel('manage-browser')} data-testid="open-manage-browser" title={shortcutFor(platform, 'shift+j')}>
              {TOOLS_STRINGS[lang].openBrowser}
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setSettingsTab('models')
              setSettingsIntSection(undefined)
              setPanel('settings')
            }}
            data-testid="open-settings"
            title={shortcutFor(platform, 'shift+s')}
          >
            {SETTINGS_STRINGS[lang].openSettings}
          </button>
          <button type="button" onClick={() => setPanel('offline')} data-testid="open-offline" title={s.offlinePanelTitle}>
            {s.offlinePanelTitle}
          </button>
          <button type="button" onClick={() => setPanel('search')} data-testid="open-search" title={s.shortcutSearch}>
            {s.searchTitle}
          </button>
          <button type="button" onClick={() => setPanel('needsyou')} data-testid="open-needsyou" title={s.shortcutNeedsYou}>
            {s.needsYouTitle}
            {needsYou.total > 0 && ` (${needsYou.total})`}
          </button>
        </div>
      </header>

      {notices.length > 0 && (
        <div class="pixel-shell__banners" role="status" aria-live="polite" data-testid="notice-banners">
          {notices.map((n) => (
            <button
              type="button"
              class="pixel-shell__banner"
              key={`${n.seq}-${n.botId}`}
              data-testid="notice-banner"
              onClick={() => {
                const roomId = n.roomId
                const floor = roomId === undefined ? null : ((team?.rooms as { id: string; sectionId?: string }[] | undefined)?.find((r) => r.id === roomId)?.sectionId ?? null)
                enterRoom(roomId ?? n.botId, floor)
                setPanel('none')
              }}
            >
              <span class="pixel-shell__banner-kind">{s.noticeKind[n.kind] ?? n.kind}</span>
              <span class="pixel-shell__banner-name">{n.title ?? n.name}</span>
              <span class="pixel-shell__banner-text">{n.text}</span>
              <span class="pixel-shell__banner-jump">{s.bannerJump}</span>
            </button>
          ))}
        </div>
      )}

      {nav.level === 'overview' && (
        <main class="pixel-overview" data-testid="overview">
          <h1>{s.overviewTitle}</h1>
          {overview.map((row) => (
            <section class="pixel-overview__floor" key={row.floorId} data-floor={row.floorId} data-scrolls={row.scrolls ? 'true' : 'false'}>
              <h2>{row.name}</h2>
              <ul class="pixel-overview__rooms" aria-label={s.roomListLabel(row.name)} data-scrolls={row.scrolls ? 'true' : 'false'}>
                {row.rooms.map((cell) => {
                  const roomId = cell.roomId
                  const floorOfRoom = ((team?.rooms as { id: string; sectionId?: string }[] | undefined)?.find((r) => r.id === roomId)?.sectionId ?? null) as string | null
                  return (
                    <li key={cell.roomId}>
                      <button
                        type="button"
                        class="pixel-overview__cell"
                        data-pending={cell.pending ? 'true' : 'false'}
                        aria-label={s.roomEntry(cell.name, cell.memberCount) + (cell.pending ? `，${s.pendingBadge}` : '')}
                        onClick={() => enterRoom(roomId, floorOfRoom)}
                        data-testid="room-cell"
                      >
                        <span class="pixel-overview__cell-name">{cell.name}</span>
                        <span class="pixel-overview__cell-members">{s.members(cell.memberCount)}</span>
                        {cell.pending && (
                          <span class="pixel-overview__badge" role="img" aria-label={s.pendingBadge}>
                            {s.pendingBadge}
                          </span>
                        )}
                      </button>
                    </li>
                  )
                })}
              </ul>
            </section>
          ))}
        </main>
      )}

      {nav.level !== 'overview' && (
        <main class="pixel-floor" data-testid="floor-view" data-level={nav.level}>
          <div class="pixel-floor__stage">
            <canvas ref={canvasCallback} class="pixel-floor__canvas" role="img" aria-label={s.floorViewLabel(floorName(nav.floorId ?? ''))} data-testid="floor-canvas" />
          </div>
          {nav.level === 'room' && nav.roomId !== null && (
            <aside class="pixel-floor__side" data-testid="chat-placeholder" aria-label={s.chatPlaceholder(currentRoom?.name ?? currentBot?.name ?? '')}>
              {currentRoom !== undefined && (
                <div class="pixel-floor__objects-bar" data-testid="room-objects-bar">
                  <button type="button" onClick={() => setRoomObjectTab('board')} data-testid="open-board">
                    {ROOM_OBJECTS_STRINGS[lang].boardTab}
                  </button>
                  <button type="button" onClick={() => setRoomObjectTab('todos')} data-testid="open-todos">
                    {ROOM_OBJECTS_STRINGS[lang].todosTab}
                  </button>
                  <button type="button" onClick={() => setRoomObjectTab('goal')} data-testid="open-goal">
                    {ROOM_OBJECTS_STRINGS[lang].goalTab}
                  </button>
                </div>
              )}
              {currentRoom !== undefined && roomObjectTab !== null ? (
                <RoomObjectsPanel
                  lang={lang}
                  roomId={nav.roomId}
                  roomRaw={currentRoom as Record<string, unknown>}
                  members={((currentRoom as { members?: string[] }).members ?? []).map((botId) => {
                    const bot = (team?.bots as { id: string; name?: string }[] | undefined)?.find((b) => b.id === botId)
                    const sb = scene.bots.find((b) => b.botId === botId)
                    return { id: botId, name: bot?.name ?? botId, status: sb?.status ?? 'idle' }
                  })}
                  readOnly={readOnly}
                  activeTab={roomObjectTab}
                  onSelectTab={setRoomObjectTab}
                  onClose={() => setRoomObjectTab(null)}
                  onOpenBot={(botId) => {
                    setRoomObjectTab(null)
                    enterRoom(botId, nav.floorId)
                  }}
                />
              ) : (
                <>
                  <ApprovalDock
                    lang={lang}
                    readOnly={readOnly}
                    model={dock}
                    control={controlModel}
                    target={chatTarget}
                    botNames={botNames}
                    sessionNames={sessionNames}
                    onSoundEvent={(event) => {
                      soundRef.current.play(event)
                    }}
                    onOpenSettings={(tab, section) => {
                      setSettingsTab(tab)
                      setSettingsIntSection(section)
                      setPanel('settings')
                    }}
                  />
                  <ChatPanel
                    lang={lang}
                    mode={currentRoom !== undefined ? 'room' : 'chat'}
                    targetId={nav.roomId}
                    sessionId={currentBot?.sessionId}
                    title={currentRoom?.name ?? currentBot?.name ?? nav.roomId}
                    readOnly={readOnly}
                    roster={roster}
                    parts={currentBot?.parts ?? []}
                    imageLimits={decodeImageLimits(team)}
                    busy={canSteerWhenBusy(team, nav.roomId)}
                    online={online}
                    feedTick={feedTick}
                    botModel={(currentBot as { model?: string } | undefined)?.model ?? ''}
                    botEffort={(currentBot as { effort?: string } | undefined)?.effort ?? ''}
                    models={((team?.models ?? []) as { ref: string; name?: string }[])}
                    sideSessions={decodeSideChats((team as { sideChats?: unknown } | null)?.sideChats, currentBot?.sessionId ?? nav.roomId)}
                    views={(() => {
                      const rawViews = (team as { views?: Record<string, unknown> } | null)?.views
                      const sessionKey = currentBot?.sessionId ?? currentBot?.parts?.[0] ?? nav.roomId
                      const entry = rawViews?.[sessionKey] ?? rawViews?.[nav.roomId]
                      if (!entry || typeof entry !== 'object') return []
                      const list = Array.isArray(entry) ? entry : [entry]
                      return list
                        .filter((v): v is { id?: string; title?: string; view: unknown } => typeof v === 'object' && v !== null && 'view' in v)
                        .map((v, idx) => ({ id: v.id ?? `${sessionKey}-v-${idx}`, title: v.title, view: v.view }))
                    })()}
                  />
                </>
              )}
              <ul class="pixel-floor__members" aria-label={s.memberListLabel(currentRoom?.name ?? '')}>
                {((team?.rooms as { id: string; members?: string[] }[] | undefined)?.find((r) => r.id === nav.roomId)?.members ?? []).map((botId) => {
                  const bot = (team?.bots as { id: string; name?: string }[] | undefined)?.find((b) => b.id === botId)
                  return (
                    <li key={botId}>
                      <button type="button" onClick={() => enterRoom(botId, nav.floorId)} aria-label={s.botEntry(bot?.name ?? botId)}>
                        {bot?.name ?? botId}
                      </button>
                    </li>
                  )
                })}
                <li>
                  <button type="button" onClick={() => setPanel('manage-bots')} data-testid="member-manage-bots">
                    {MANAGE_STRINGS[lang].openManageBots}
                  </button>
                </li>
                <li>
                  <button type="button" onClick={() => setPanel('manage-agents')} data-testid="member-manage-agents">
                    {MANAGE_STRINGS[lang].openManageAgents}
                  </button>
                </li>
                <li>
                  <button type="button" onClick={() => setPanel('manage-memory')} data-testid="member-manage-memory">
                    {TOOLS_STRINGS[lang].openMemory}
                  </button>
                </li>
                {hasBrowserField && (
                  <li>
                    <button type="button" onClick={() => setPanel('manage-browser')} data-testid="member-manage-browser">
                      {TOOLS_STRINGS[lang].openBrowser}
                    </button>
                  </li>
                )}
              </ul>
            </aside>
          )}
        </main>
      )}

      {panel === 'manage-bots' && (
        <ManageBotsPanel
          lang={lang}
          team={team}
          capabilities={helloCaps}
          readOnly={readOnly}
          onClose={() => setPanel('none')}
          onNavigateTarget={(_kind, id) => {
            enterRoom(id, nav.floorId)
            setPanel('none')
          }}
        />
      )}

      {panel === 'manage-agents' && (
        <ManageAgentsPanel
          lang={lang}
          team={team}
          capabilities={helloCaps}
          readOnly={readOnly}
          onClose={() => setPanel('none')}
        />
      )}

      {panel === 'manage-memory' && (() => {
        const firstBot = (team?.bots as { id: string; name?: string }[] | undefined)?.[0]
        const memTarget = currentRoom
          ? { roomId: currentRoom.id }
          : currentBot
            ? { botId: currentBot.id }
            : firstBot
              ? { botId: firstBot.id }
              : null
        const memName = currentRoom?.name ?? currentBot?.name ?? firstBot?.name ?? ''
        return memTarget ? (
          <ManageMemoryPanel
            lang={lang}
            target={memTarget}
            targetName={memName}
            readOnly={readOnly}
            onClose={() => setPanel('none')}
          />
        ) : null
      })()}

      {panel === 'manage-browser' && hasBrowserField && (
        <ManageBrowserPanel
          lang={lang}
          team={team}
          initialBotId={currentBot?.id}
          online={online}
          readOnly={readOnly}
          onClose={() => setPanel('none')}
        />
      )}

      {panel === 'settings' && (
        <SettingsPanel
          lang={lang}
          team={team}
          readOnly={readOnly}
          initialTab={settingsTab}
          initialIntegrationSection={settingsIntSection}
          onLanguageChange={(next) => setLangOverride(next === 'en' ? 'en' : next === 'zh-CN' ? 'zh' : null)}
          onClose={() => setPanel('none')}
        />
      )}

      {panel === 'search' && (
        <section class="pixel-panel" role="dialog" aria-label={s.searchTitle} data-testid="search-panel">
          <h2>{s.searchTitle}</h2>
          <input type="search" value={query} placeholder={s.searchPlaceholder} aria-label={s.searchPlaceholder} onInput={(e) => setQuery((e.target as HTMLInputElement).value)} data-testid="search-input" autoFocus />
          <ul class="pixel-panel__list">
            {hits.length === 0 && <li class="pixel-panel__empty">{s.searchEmpty}</li>}
            {hits.map((h) => (
              <li key={`${h.kind}-${h.id}`}>
                <button
                  type="button"
                  data-testid="search-hit"
                  onClick={() => {
                    if (h.kind === 'room') enterRoom(h.id, h.floorId)
                    else enterRoom(h.id, h.floorId)
                    setPanel('none')
                    setQuery('')
                  }}
                >
                  {h.kind === 'bot' ? s.botEntry(h.name) : h.name}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {panel === 'needsyou' && (
        <section class="pixel-panel" role="dialog" aria-label={s.needsYouTitle} data-testid="needsyou-panel">
          <h2>{s.needsYouTitle}</h2>
          <p data-testid="needsyou-total">{s.needsYouTotal(needsYou.total)}</p>
          {needsYou.total === 0 && <p class="pixel-panel__empty">{s.needsYouEmpty}</p>}
          {needsYou.sections.map((sec) => (
            <section key={sec.kind} class="pixel-panel__section" data-kind={sec.kind}>
              <h3>{s.pendingKind[sec.kind] ?? sec.kind}</h3>
              <ul class="pixel-panel__list">
                {sec.items.map((item, i) => (
                  <li key={`${sec.kind}-${item.chatId}-${i}`}>
                    <button
                      type="button"
                      data-testid="needsyou-item"
                      onClick={() => {
                        // 只展示 + 跳转：跳到对应聊天，面板先占位；不含任何写操作与作答
                        enterRoom(item.chatId, null)
                        setPanel('none')
                      }}
                    >
                      {item.title}
                      {item.summary !== '' && `：${item.summary}`}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </section>
      )}

      {panel === 'offline' && (
        <section class="pixel-panel" role="dialog" aria-label={s.offlinePanelTitle} data-testid="offline-panel">
          <h2>{s.offlinePanelTitle}</h2>
          {!online && (
            <p data-testid="offline-hint">{s.offlineHint}</p>
          )}
          <section class="pixel-panel__section" data-kind="queue">
            <h3>{s.offlineQueueTitle}</h3>
            {offlineQueue.length === 0 ? (
              <p class="pixel-panel__empty" data-testid="offline-queue-empty">
                {s.offlineQueueEmpty}
              </p>
            ) : (
              <ul class="pixel-panel__list" data-testid="offline-queue">
                {offlineQueue.map((item) => (
                  <li key={item.localId} data-testid="offline-queue-item" data-status={item.status}>
                    {item.text} · {s.offlineStatus[item.status] ?? item.status}
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section class="pixel-panel__section" data-kind="search">
            <h3>{s.offlineSearchTitle}</h3>
            <input
              type="search"
              value={offlineQuery}
              placeholder={s.offlineSearchPlaceholder}
              aria-label={s.offlineSearchPlaceholder}
              onInput={(e) => setOfflineQuery((e.target as HTMLInputElement).value)}
              data-testid="offline-search-input"
            />
            <ul class="pixel-panel__list">
              {offlineQuery.trim() !== '' && offlineHits.length === 0 && <li class="pixel-panel__empty">{s.offlineSearchEmpty}</li>}
              {offlineHits.map((hit) => (
                <li key={`${hit.chatId}-${hit.msgId}`}>
                  <button
                    type="button"
                    data-testid="offline-hit"
                    onClick={() => {
                      enterRoom(hit.chatId, null)
                      setPanel('none')
                    }}
                  >
                    {hit.text}
                    <span class="pixel-panel__hint"> · {chatTitle(hit.chatId)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
          <button
            type="button"
            data-testid="offline-clear-btn"
            onClick={() => {
              // 清缓存只清读缓存、媒体与消息索引；离线发送队列不受影响
              void window.dshPixel
                ?.offlineClearCache?.()
                .then((ok) => {
                  if (ok) setOfflineCleared(true)
                })
                .catch(() => {})
            }}
          >
            {s.offlineClear}
          </button>
          {offlineCleared && <p data-testid="offline-cleared">{s.offlineCleared}</p>}
        </section>
      )}
    </div>
  )
}
