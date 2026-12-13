// 像素办公室只读骨架（electron-office-readonly-shell）：三级导航 + Canvas 楼层 + 外壳能力。
// 本组件只做组装：导航、总览、搜索、需要你、未读全部由 shell.ts 的纯函数派生；
// Canvas 由 draw-floor 纯逻辑产出缓冲后经 canvas-painter 画上；不含任何写调用。
import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import type { Atlas } from '../../main/scene/atlas'
import { buildScene, type Scene } from '../../main/scene/scene'
import type { SceneSpec } from '../../main/scene/spec'
import type { PixelNotice, PixelTeamPayload } from './env'
import { ChatPanel } from './ChatPanel'
import type { RosterMember } from './chat'
import { canSteerWhenBusy, decodeImageLimits } from './chat-interaction'
import { decodeSideChats } from './side-chat'
import { ROOM_OBJECTS_STRINGS, SHELL_STRINGS } from './i18n'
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
  pushNotice(notice: PixelNotice): void
}

let control: ShellControl | null = null
/** 供入口把快捷键与推送转给当前挂载的骨架（页面只有一个实例）。 */
export function shellControl(): ShellControl | null {
  return control
}

type Panel = 'none' | 'search' | 'needsyou'

export function Shell({ lang, platform, team, online, atlas, spec }: ShellProps): preact.JSX.Element {
  const s = SHELL_STRINGS[lang]
  const [nav, setNav] = useState<NavState>(initialNav)
  const [panel, setPanel] = useState<Panel>('none')
  const [roomObjectTab, setRoomObjectTab] = useState<RoomObjectTab | null>(null)
  const [query, setQuery] = useState('')
  const [notices, setNotices] = useState<PixelNotice[]>([])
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

  const floorName = (floorId: string): string => overview.find((r) => r.floorId === floorId)?.name ?? floorId
  const currentRoom = nav.roomId === null ? null : (team?.rooms as { id: string; name?: string }[] | undefined)?.find((r) => r.id === nav.roomId)
  const currentBot = nav.roomId === null ? null : (team?.bots as { id: string; name?: string; sessionId?: string; parts?: string[] }[] | undefined)?.find((b) => b.id === nav.roomId)
  const roster = useMemo(() => {
    const map = new Map<string, RosterMember>()
    for (const bot of (team?.bots as { id: string; name?: string; color?: string }[] | undefined) ?? []) {
      map.set(bot.id, { name: bot.name ?? bot.id, color: bot.color ?? null })
    }
    return map
  }, [team])
  const readOnly = Boolean((team as { readOnly?: boolean } | null)?.readOnly)

  // 快捷键：Ctrl/Cmd+K 搜索、Ctrl/Cmd+1 需要你（平台修饰键由纯函数判定）
  const mod = platform === 'darwin' ? 'metaKey' : 'ctrlKey'
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'k' && e[mod]) {
        e.preventDefault()
        setPanel('search')
      } else if (e.key === '1' && e[mod]) {
        e.preventDefault()
        setPanel('needsyou')
      } else if (e.key === 'Escape') {
        setPanel('none')
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [mod])

  // 对外控制句柄（入口用它把主进程推送的提醒转进来）
  useEffect(() => {
    control = {
      openSearch: () => setPanel('search'),
      openNeedsYou: () => setPanel('needsyou'),
      pushNotice: (notice) => setNotices((prev) => [...prev.slice(-4), notice])
    }
    return () => {
      control = null
    }
  }, [])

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
              {currentRoom?.name ?? nav.roomId}
            </span>
          )}
        </nav>
        <div class="pixel-shell__actions">
          {unread.total > 0 && (
            <span class="pixel-shell__unread" data-testid="unread-total">
              {s.unread(unread.total)}
            </span>
          )}
          {!online && <span class="pixel-shell__offline">{s.offline}</span>}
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
              </ul>
            </aside>
          )}
        </main>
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
    </div>
  )
}
