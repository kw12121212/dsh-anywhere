// Electron 像素版 Bot 与群管理、头像库与服务器工作文件夹面板（electron-office-manage-core-ui）。
// 严格遵守 manage-write-feedback：写成功后不做本地乐观修改，静默补一次 state；
// 在途键防重复提交；写完仅在用户仍停留在发起页时才跳转；失败不自动重试，按 code+reason 查 i18n 展示双语错误。
import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import type { PixelCallResult } from '../../main/pixel-channels'
import type { PixelTeamPayload } from './env'
import { formatManageError, MANAGE_STRINGS } from './i18n'
import {
  createGenerationGuard,
  detectAvatarMime,
  effectiveRoomMode,
  filterFolderEntries,
  hasDuplicateName,
  validateAvatarUpload,
  type FolderEntry
} from './manage-bots'
import type { Lang } from './status'

export type ManageBotsTab = 'bots' | 'groups' | 'avatars' | 'folders'

export interface ManageBotsPanelProps {
  lang: Lang
  team: PixelTeamPayload | null
  capabilities?: readonly string[]
  readOnly: boolean
  initialTab?: ManageBotsTab
  onClose(): void
  onNavigateTarget?(kind: 'bot' | 'room', id: string): void
  call?: (endpoint: string, payload: Record<string, unknown>) => Promise<PixelCallResult>
}

interface BotRecord {
  id: string
  name: string
  role?: string
  instructions?: string
  color?: string
  model?: string
  effort?: string
  permission?: string
  agentPreset?: string
  workDir?: string
  sectionId?: string
  main?: boolean
  primary?: boolean
  private?: boolean
  pinned?: boolean
  hidden?: boolean
  avatar?: { shape?: string; image?: string; imageRef?: string } | null
}

interface RoomRecord {
  id: string
  name: string
  members: string[]
  admin?: string | null
  mode?: string
  notice?: string
  permission?: string | null
  workDir?: string
  sectionId?: string
  pinned?: boolean
  hidden?: boolean
  avatar?: { image?: string; imageRef?: string } | null
}

interface AvatarLibraryItem {
  id: string
  name: string
  mime?: string
  bytes?: number
  image: string
}

interface PresetItem {
  id: string
  name?: string
  description?: string
  broken?: string
}

interface ConfirmAction {
  key: string
  message: string
  run: () => Promise<void>
}

const BOT_COLORS = ['deepseek', 'blue', 'violet', 'orange', 'green', 'magenta', 'cyan', 'red', 'yellow', 'gray']

function defaultCall(endpoint: string, payload: Record<string, unknown>): Promise<PixelCallResult> {
  return window.dshPixel.call(endpoint, payload)
}

function decodeBase64ToBytes(dataUrl: string): Uint8Array {
  const comma = dataUrl.indexOf(',')
  const b64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i)
  return out
}

export function ManageBotsPanel({
  lang,
  team,
  capabilities = [],
  readOnly,
  initialTab = 'bots',
  onClose,
  onNavigateTarget,
  call = defaultCall
}: ManageBotsPanelProps): preact.JSX.Element {
  const m = MANAGE_STRINGS[lang]
  const [tab, setTab] = useState<ManageBotsTab>(initialTab)
  const tabRef = useRef<ManageBotsTab>(initialTab)
  tabRef.current = tab
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const [inFlight, setInFlight] = useState<ReadonlySet<string>>(() => new Set())
  const inFlightRef = useRef<Set<string>>(new Set())
  const [errorText, setErrorText] = useState<string | null>(null)
  const [infoText, setInfoText] = useState<string | null>(null)
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(null)

  const mainBotIdSet = useMemo(() => {
    const raw = team as Record<string, unknown> | null | undefined
    if (!raw) return new Set<string>()
    const ids = raw['mainBotIds']
    if (Array.isArray(ids)) {
      return new Set(ids.filter((id): id is string => typeof id === 'string' && id.length > 0))
    }
    const single = raw['mainBotId']
    return typeof single === 'string' && single.length > 0 ? new Set([single]) : new Set<string>()
  }, [team])
  const isMainBot = (b: BotRecord): boolean => mainBotIdSet.has(b.id) || Boolean(b.main)

  const bots = useMemo<BotRecord[]>(() => {
    const raw = (team?.bots ?? []) as BotRecord[]
    return Array.isArray(raw) ? raw : []
  }, [team])
  const rooms = useMemo<RoomRecord[]>(() => {
    const raw = (team?.rooms ?? []) as RoomRecord[]
    return Array.isArray(raw) ? raw : []
  }, [team])
  const botIds = useMemo(() => new Set(bots.map((b) => b.id)), [bots])
  const models = useMemo<{ ref: string; name?: string }[]>(() => {
    const raw = (team?.models ?? []) as { ref: string; name?: string }[]
    return Array.isArray(raw) ? raw : []
  }, [team])
  const permissions = useMemo<{ value: string; name: string }[]>(() => {
    const raw = (team?.permissions as { options?: { value: string; name: string }[] } | undefined)?.options
    return Array.isArray(raw) ? raw : []
  }, [team])
  const privateArchives = useMemo<{ id: string; name: string }[]>(() => {
    const raw = (team?.privateArchives ?? []) as { id: string; name: string }[]
    return Array.isArray(raw) ? raw : []
  }, [team])

  // 能力位：优先读 props.capabilities，其次读 team.capabilities
  const effectiveCaps = useMemo(() => {
    if (capabilities.length > 0) return capabilities
    const raw = team?.capabilities
    return Array.isArray(raw) ? (raw as string[]) : []
  }, [capabilities, team])
  const supportsRoomAvatars = effectiveCaps.includes('room-avatars')

  // Presets（按应答降级：bot/not-found 时隐藏）
  const [presets, setPresets] = useState<PresetItem[] | null>(null)
  useEffect(() => {
    let alive = true
    void call('presets', {}).then((res) => {
      if (!alive) return
      if (res.ok && res.value && typeof res.value === 'object') {
        const list = (res.value as { presets?: PresetItem[] }).presets
        if (Array.isArray(list)) {
          setPresets(list.filter((p) => typeof p?.id === 'string' && p.id !== ''))
          return
        }
      }
      setPresets(null)
    })
    return () => {
      alive = false
    }
  }, [call])

  // 服务器工作文件夹能力（严格按 folders.picker === 'browse' 门控，严禁调 folder-pick）
  const [folderPicker, setFolderPicker] = useState<string | null>(null)
  const [folderPath, setFolderPath] = useState('')
  const [folderParentPath, setFolderParentPath] = useState<string | null>(null)
  const [folderEntries, setFolderEntries] = useState<FolderEntry[]>([])
  const [showHiddenFolders, setShowHiddenFolders] = useState(false)
  const [newDirName, setNewDirName] = useState('')
  const folderGenRef = useRef(createGenerationGuard())

  useEffect(() => {
    let alive = true
    void call('folders', {}).then((res) => {
      if (!alive) return
      if (res.ok && res.value && typeof res.value === 'object') {
        const val = res.value as { picker?: string | null; team?: string }
        setFolderPicker(typeof val.picker === 'string' ? val.picker : null)
        if (typeof val.team === 'string' && val.team !== '') {
          setFolderPath(val.team)
        }
      } else {
        setFolderPicker(null)
      }
    })
    return () => {
      alive = false
    }
  }, [call])

  const loadFolderList = async (targetPath?: string): Promise<void> => {
    const gen = folderGenRef.current.next()
    const payload: Record<string, unknown> = targetPath ? { path: targetPath } : {}
    const res = await call('folder-list', payload)
    if (!mountedRef.current || !folderGenRef.current.isLatest(gen)) return
    if (!res.ok) {
      setErrorText(formatManageError(lang, res))
      return
    }
    const val = (res.value ?? {}) as { path?: string; parent?: string | null; entries?: FolderEntry[] }
    if (typeof val.path === 'string') setFolderPath(val.path)
    setFolderParentPath(typeof val.parent === 'string' ? val.parent : null)
    setFolderEntries(Array.isArray(val.entries) ? val.entries : [])
  }

  useEffect(() => {
    if (tab === 'folders' && folderPicker === 'browse') {
      void loadFolderList(folderPath || undefined)
    }
  }, [tab, folderPicker])

  // 头像库
  const [avatars, setAvatars] = useState<AvatarLibraryItem[]>([])
  const [selectedBotForAvatar, setSelectedBotForAvatar] = useState('')
  const [selectedRoomForAvatar, setSelectedRoomForAvatar] = useState('')
  const [previewAvatarUrl, setPreviewAvatarUrl] = useState<string | null>(null)

  const loadAvatarLibrary = async (): Promise<void> => {
    const res = await call('avatar-library', { offset: 0, limit: 48 })
    if (!mountedRef.current) return
    if (!res.ok) {
      setErrorText(formatManageError(lang, res))
      return
    }
    const items = (res.value as { items?: AvatarLibraryItem[] } | null)?.items
    setAvatars(Array.isArray(items) ? items : [])
  }

  useEffect(() => {
    if (tab === 'avatars') {
      void loadAvatarLibrary()
    }
  }, [tab])

  // Bot 表单状态
  const [editingBotId, setEditingBotId] = useState<string | null>(null)
  const [botFormOpen, setBotFormOpen] = useState(false)
  const [botName, setBotName] = useState('')
  const [botRole, setBotRole] = useState('')
  const [botInstructions, setBotInstructions] = useState('')
  const [botColor, setBotColor] = useState('deepseek')
  const [botModel, setBotModel] = useState('')
  const [botEffort, setBotEffort] = useState('')
  const [botPermission, setBotPermission] = useState('')
  const [botPreset, setBotPreset] = useState('')
  const [botWorkDir, setBotWorkDir] = useState('')
  const [botPrivate, setBotPrivate] = useState(false)

  // 群聊表单状态
  const [editingRoomId, setEditingRoomId] = useState<string | null>(null)
  const [roomFormOpen, setRoomFormOpen] = useState(false)
  const [roomName, setRoomName] = useState('')
  const [roomMembers, setRoomMembers] = useState<string[]>([])
  const [roomAdmin, setRoomAdmin] = useState<string>('')
  const [roomMode, setRoomMode] = useState<'admin' | 'everyone'>('admin')
  const [roomNotice, setRoomNotice] = useState('')
  const [roomWorkDir, setRoomWorkDir] = useState('')

  // 通用写包装：在途键防重 + 写后不乐观改本地 + 静默补一次 state + 仅停留在发起页时跳转
  const runWrite = async (
    key: string,
    fn: () => Promise<PixelCallResult>,
    onSuccess?: (value: unknown, stillOnOriginTab: boolean) => void
  ): Promise<void> => {
    if (readOnly || inFlightRef.current.has(key)) return
    const originTab = tabRef.current
    inFlightRef.current.add(key)
    setInFlight(new Set(inFlightRef.current))
    setErrorText(null)
    setInfoText(null)
    try {
      const res = await fn()
      if (!mountedRef.current) return
      if (!res.ok) {
        setErrorText(formatManageError(lang, res))
        return
      }
      // manage-write-feedback：写成功后不做本地乐观修改，由主进程静默补一次带 since 的 state 并经只读通道下发
      const stillOnOrigin = mountedRef.current && tabRef.current === originTab
      onSuccess?.(res.value, stillOnOrigin)
    } finally {
      inFlightRef.current.delete(key)
      if (mountedRef.current) {
        setInFlight(new Set(inFlightRef.current))
      }
    }
  }

  const openNewBotForm = (): void => {
    setEditingBotId(null)
    setBotName('')
    setBotRole('')
    setBotInstructions('')
    setBotColor('deepseek')
    setBotModel('')
    setBotEffort('')
    setBotPermission('')
    setBotPreset('')
    setBotWorkDir('')
    setBotPrivate(false)
    setErrorText(null)
    setBotFormOpen(true)
  }

  const openEditBotForm = (bot: BotRecord): void => {
    setEditingBotId(bot.id)
    setBotName(bot.name)
    setBotRole(bot.role ?? '')
    setBotInstructions(bot.instructions ?? '')
    setBotColor(bot.color ?? '')
    setBotModel(bot.model ?? '')
    setBotEffort(bot.effort ?? '')
    setBotPermission(bot.permission ?? '')
    setBotPreset(bot.agentPreset ?? '')
    setBotWorkDir(bot.workDir ?? '')
    setBotPrivate(Boolean(bot.private))
    setErrorText(null)
    setBotFormOpen(true)
  }

  const submitBotForm = async (): Promise<void> => {
    const trimmed = botName.trim()
    if (trimmed === '') {
      setErrorText(m.emptyNameError)
      return
    }
    if (hasDuplicateName(bots, trimmed, editingBotId ?? undefined)) {
      setErrorText(m.duplicateNameError)
      return
    }
    if (editingBotId === null) {
      const payload: Record<string, unknown> = { name: trimmed }
      if (botColor) payload.color = botColor
      if (botRole.trim()) payload.role = botRole.trim()
      if (botInstructions.trim()) payload.instructions = botInstructions.trim()
      if (botModel) payload.model = botModel
      if (botEffort) payload.effort = botEffort
      if (botWorkDir.trim()) payload.workDir = botWorkDir.trim()
      if (botPreset) payload.agentPreset = botPreset
      await runWrite('create-bot', () => call('create-bot', payload), (val, stillOnOrigin) => {
        setBotFormOpen(false)
        const id = (val as { id?: string } | null)?.id
        if (stillOnOrigin && typeof id === 'string' && id !== '') {
          onNavigateTarget?.('bot', id)
        }
      })
    } else {
      // update-bot 是 patch 语义：只外发与原值不同的字段，未触碰的默认值（如 null 配色）不被整包覆盖
      const original = bots.find((b) => b.id === editingBotId)
      const payload: Record<string, unknown> = { id: editingBotId, name: trimmed }
      const nextRole = botRole.trim()
      const nextInstructions = botInstructions.trim()
      const nextWorkDir = botWorkDir.trim()
      if (original === undefined || nextRole !== (original.role ?? '')) payload.role = nextRole
      if (original === undefined || nextInstructions !== (original.instructions ?? '')) payload.instructions = nextInstructions
      if (original === undefined || botColor !== (original.color ?? '')) payload.color = botColor || null
      if (original === undefined || nextWorkDir !== (original.workDir ?? '')) payload.workDir = nextWorkDir
      if (original === undefined || botPrivate !== Boolean(original.private)) payload.private = botPrivate
      if (botModel && (original === undefined || botModel !== (original.model ?? ''))) payload.model = botModel
      if (botPermission && (original === undefined || botPermission !== (original.permission ?? ''))) payload.permission = botPermission
      if (botPreset && (original === undefined || botPreset !== (original.agentPreset ?? ''))) payload.agentPreset = botPreset
      await runWrite(`update-bot:${editingBotId}`, () => call('update-bot', payload), () => {
        setBotFormOpen(false)
      })
    }
  }

  const openNewRoomForm = (): void => {
    setEditingRoomId(null)
    setRoomName('')
    setRoomMembers([])
    setRoomAdmin('')
    setRoomMode('admin')
    setRoomNotice('')
    setRoomWorkDir('')
    setErrorText(null)
    setRoomFormOpen(true)
  }

  const openEditRoomForm = (room: RoomRecord): void => {
    setEditingRoomId(room.id)
    setRoomName(room.name)
    setRoomMembers([...room.members])
    setRoomAdmin(room.admin ?? '')
    setRoomMode(effectiveRoomMode(room.mode, room.admin, botIds))
    setRoomNotice(room.notice ?? '')
    setRoomWorkDir(room.workDir ?? '')
    setErrorText(null)
    setRoomFormOpen(true)
  }

  const submitRoomForm = async (): Promise<void> => {
    if (roomMembers.length < 2 || roomMembers.length > 12) {
      setErrorText(m.groupMembersError)
      return
    }
    if (roomMembers.some((id) => bots.find((b) => b.id === id)?.private)) {
      setErrorText(m.groupPrivateMemberError)
      return
    }
    const trimmed = roomName.trim()
    if (trimmed !== '' && hasDuplicateName(rooms, trimmed, editingRoomId ?? undefined)) {
      setErrorText(m.duplicateNameError)
      return
    }
    if (editingRoomId === null) {
      const payload: Record<string, unknown> = { members: roomMembers, greet: false }
      if (trimmed) payload.name = trimmed
      if (roomAdmin) payload.admin = roomAdmin
      await runWrite('create-room', () => call('create-room', payload), (val, stillOnOrigin) => {
        setRoomFormOpen(false)
        const id = (val as { id?: string } | null)?.id
        if (stillOnOrigin && typeof id === 'string' && id !== '') {
          onNavigateTarget?.('room', id)
        }
      })
    } else {
      // update-room 是 patch 语义：只外发与原值不同的字段
      const original = rooms.find((r) => r.id === editingRoomId)
      const payload: Record<string, unknown> = { id: editingRoomId }
      const nextAdmin = roomAdmin || null
      const nextNotice = roomNotice.trim()
      const nextWorkDir = roomWorkDir.trim()
      if (original === undefined || trimmed !== (original.name ?? '')) payload.name = trimmed
      if (original === undefined || JSON.stringify(roomMembers) !== JSON.stringify(original.members)) payload.members = roomMembers
      if (original === undefined || nextAdmin !== (original.admin ?? null)) payload.admin = nextAdmin
      if (original === undefined || roomMode !== (original.mode ?? '')) payload.mode = roomMode
      if (original === undefined || nextNotice !== (original.notice ?? '')) payload.notice = nextNotice
      if (original === undefined || nextWorkDir !== (original.workDir ?? '')) payload.workDir = nextWorkDir
      await runWrite(`update-room:${editingRoomId}`, () => call('update-room', payload), () => {
        setRoomFormOpen(false)
      })
    }
  }

  const handleAvatarFileChange = async (file: File | null): Promise<void> => {
    if (!file || readOnly) return
    setErrorText(null)
    setInfoText(null)
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '')
      reader.onerror = () => reject(new Error('read-failed'))
      reader.readAsDataURL(file)
    }).catch(() => '')
    if (!dataUrl) {
      setErrorText(m.avatarInvalidFormat)
      return
    }
    const bytes = decodeBase64ToBytes(dataUrl)
    // 魔数 + 大小上限校验（绝不将 dataUrl 或字节写入日志）
    const mime = detectAvatarMime(bytes)
    const check = validateAvatarUpload(bytes, dataUrl)
    if (!mime || !check.ok) {
      setErrorText(check.ok ? m.avatarInvalidFormat : check.reason === 'unsupported-format' ? m.avatarInvalidFormat : m.avatarTooLarge)
      return
    }
    await runWrite('avatar-import', () => call('avatar-import', { items: [{ name: file.name || 'avatar.png', image: dataUrl }] }), (val) => {
      const res = (val ?? {}) as { duplicates?: unknown[] }
      if (Array.isArray(res.duplicates) && res.duplicates.length > 0) {
        setInfoText(m.avatarDuplicateHint)
      }
      void loadAvatarLibrary()
    })
  }

  const handleReadAvatar = async (kind: 'bot' | 'room', id: string): Promise<void> => {
    const payload = kind === 'bot' ? { botId: id } : { roomId: id }
    const res = await call('avatar', payload)
    if (!mountedRef.current) return
    if (res.ok && res.value && typeof res.value === 'object') {
      const img = (res.value as { image?: string | null }).image
      setPreviewAvatarUrl(typeof img === 'string' ? img : null)
    }
  }

  const visibleFolders = useMemo(() => filterFolderEntries(folderEntries, showHiddenFolders), [folderEntries, showHiddenFolders])

  return (
    <section class="pixel-manage-panel" role="dialog" aria-modal="true" aria-label={m.manageBotsTitle} data-testid="manage-bots-panel">
      <header class="pixel-manage-panel__head">
        <h2>{m.manageBotsTitle}</h2>
        <button type="button" onClick={onClose} aria-label={m.closePanel} data-testid="manage-bots-close">
          ×
        </button>
      </header>

      {readOnly && (
        <p class="pixel-manage-panel__readonly" data-testid="manage-bots-readonly">
          {m.readOnlyHint}
        </p>
      )}
      {errorText && (
        <p class="pixel-manage-panel__error" role="alert" data-testid="manage-bots-error">
          {errorText}
        </p>
      )}
      {infoText && (
        <p class="pixel-manage-panel__info" role="status" data-testid="manage-bots-info">
          {infoText}
        </p>
      )}

      {confirmAction && (
        <div class="pixel-manage-panel__confirm" role="alertdialog" data-testid="manage-bots-confirm">
          <p>{confirmAction.message}</p>
          <button
            type="button"
            disabled={readOnly || inFlight.has(confirmAction.key)}
            data-testid="manage-bots-confirm-ok"
            onClick={() => {
              const act = confirmAction
              setConfirmAction(null)
              void act.run()
            }}
          >
            {m.confirm}
          </button>
          <button type="button" data-testid="manage-bots-confirm-cancel" onClick={() => setConfirmAction(null)}>
            {m.cancel}
          </button>
        </div>
      )}

      <nav class="pixel-manage-panel__tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'bots'} aria-controls="manage-bots-body" autoFocus data-testid="tab-bots" onClick={() => setTab('bots')}>
          {m.tabBots}
        </button>
        <button type="button" role="tab" aria-selected={tab === 'groups'} aria-controls="manage-bots-body" data-testid="tab-groups" onClick={() => setTab('groups')}>
          {m.tabGroups}
        </button>
        <button type="button" role="tab" aria-selected={tab === 'avatars'} aria-controls="manage-bots-body" data-testid="tab-avatars" onClick={() => setTab('avatars')}>
          {m.tabAvatars}
        </button>
        {folderPicker === 'browse' && (
          <button type="button" role="tab" aria-selected={tab === 'folders'} aria-controls="manage-bots-body" data-testid="tab-folders" onClick={() => setTab('folders')}>
            {m.tabFolders}
          </button>
        )}
      </nav>

      {tab === 'bots' && (
        <div id="manage-bots-body" class="pixel-manage-panel__body" data-testid="manage-bots-list">
          <div class="pixel-manage-panel__toolbar">
            <button type="button" disabled={readOnly} data-testid="new-bot-btn" onClick={openNewBotForm}>
              {m.newBot}
            </button>
          </div>

          {botFormOpen && (
            <div class="pixel-manage-panel__form" data-testid="bot-form">
              <label>
                {m.nameLabel}
                <input value={botName} onInput={(e) => setBotName((e.target as HTMLInputElement).value)} data-testid="bot-name-input" />
              </label>
              <label>
                {m.roleLabel}
                <input value={botRole} onInput={(e) => setBotRole((e.target as HTMLInputElement).value)} data-testid="bot-role-input" />
              </label>
              <label>
                {m.instructionsLabel}
                <textarea value={botInstructions} onInput={(e) => setBotInstructions((e.target as HTMLTextAreaElement).value)} data-testid="bot-instructions-input" />
              </label>
              <label>
                {m.colorLabel}
                <select value={botColor} onChange={(e) => setBotColor((e.target as HTMLSelectElement).value)} data-testid="bot-color-select">
                  <option value="">—</option>
                  {BOT_COLORS.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </label>
              {models.length > 0 && (
                <label>
                  {m.modelLabel}
                  <select value={botModel} onChange={(e) => setBotModel((e.target as HTMLSelectElement).value)} data-testid="bot-model-select">
                    <option value="">—</option>
                    {models.map((mod) => (
                      <option key={mod.ref} value={mod.ref}>
                        {mod.name ?? mod.ref}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {permissions.length > 0 && (
                <label>
                  {m.permissionLabel}
                  <select value={botPermission} onChange={(e) => setBotPermission((e.target as HTMLSelectElement).value)} data-testid="bot-permission-select">
                    <option value="">—</option>
                    {permissions.map((p) => (
                      <option key={p.value} value={p.value}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {presets && presets.length > 0 && (
                <label>
                  {m.presetLabel}
                  <select value={botPreset} onChange={(e) => setBotPreset((e.target as HTMLSelectElement).value)} data-testid="bot-preset-select">
                    <option value="">—</option>
                    {presets.map((p) => (
                      <option key={p.id} value={p.id} disabled={Boolean(p.broken)}>
                        {p.name ?? p.id}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label>
                {m.workDirLabel}
                <input value={botWorkDir} onInput={(e) => setBotWorkDir((e.target as HTMLInputElement).value)} data-testid="bot-workdir-input" />
              </label>
              {editingBotId !== null && (
                <label>
                  <input type="checkbox" checked={botPrivate} onChange={(e) => setBotPrivate((e.target as HTMLInputElement).checked)} data-testid="bot-private-checkbox" />
                  {m.isPrivate}
                </label>
              )}
              <div class="pixel-manage-panel__form-actions">
                <button
                  type="button"
                  disabled={readOnly || inFlight.has(editingBotId ? `update-bot:${editingBotId}` : 'create-bot')}
                  data-testid="bot-form-submit"
                  onClick={() => void submitBotForm()}
                >
                  {editingBotId === null ? m.create : m.save}
                </button>
                <button type="button" onClick={() => setBotFormOpen(false)} data-testid="bot-form-cancel">
                  {m.cancel}
                </button>
              </div>
            </div>
          )}

          <ul class="pixel-manage-panel__items">
            {bots.map((bot) => (
              <li key={bot.id} data-testid={`bot-row-${bot.id}`}>
                <span class="pixel-manage-panel__item-name">
                  {bot.name}
                  {isMainBot(bot) ? ' ★' : ''}
                  {bot.private ? ` (${m.isPrivate})` : ''}
                  {bot.role ? <span class="pixel-manage-panel__item-sub">{bot.role}</span> : null}
                </span>
                <div class="pixel-manage-panel__item-actions">
                  <button type="button" disabled={readOnly} data-testid={`bot-edit-${bot.id}`} onClick={() => openEditBotForm(bot)}>
                    {m.editBot}
                  </button>
                  <button
                    type="button"
                    disabled={readOnly || inFlight.has(`dup:${bot.id}`)}
                    data-testid={`bot-dup-${bot.id}`}
                    onClick={() => void runWrite(`dup:${bot.id}`, () => call('duplicate-bot', { id: bot.id }))}
                  >
                    {m.duplicateBot}
                  </button>
                  <button
                    type="button"
                    aria-pressed={Boolean(bot.pinned)}
                    disabled={readOnly || inFlight.has(`pin:${bot.id}`)}
                    data-testid={`bot-pin-${bot.id}`}
                    onClick={() => void runWrite(`pin:${bot.id}`, () => call('set-flags', { id: bot.id, pinned: !bot.pinned }))}
                  >
                    {bot.pinned ? m.pinnedOn : m.pinned}
                  </button>
                  {!isMainBot(bot) && (
                    <button
                      type="button"
                      disabled={readOnly}
                      data-testid={`bot-set-main-${bot.id}`}
                      onClick={() => {
                        const currentMain = bots.find((b) => isMainBot(b) && b.id !== bot.id)
                        const payload: Record<string, unknown> = currentMain
                          ? { id: bot.id, main: true, replace: true }
                          : { id: bot.id, main: true }
                        setConfirmAction({
                          key: `set-main:${bot.id}`,
                          message: m.setMainConfirm(bot.name, currentMain?.name ?? null),
                          run: () => runWrite(`set-main:${bot.id}`, () => call('set-main', payload))
                        })
                      }}
                    >
                      {m.setMain}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={readOnly}
                    data-testid={`bot-delete-${bot.id}`}
                    onClick={() =>
                      setConfirmAction({
                        key: `delete-bot:${bot.id}`,
                        message: m.deleteBotConfirm(bot.name),
                        run: () => runWrite(`delete-bot:${bot.id}`, () => call('delete-bot', { id: bot.id }))
                      })
                    }
                  >
                    {m.deleteBot}
                  </button>
                </div>
              </li>
            ))}
          </ul>

          {privateArchives.length > 0 && (
            <div class="pixel-manage-panel__archives" data-testid="private-archives">
              {privateArchives.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  disabled={readOnly || inFlight.has(`release:${a.id}`)}
                  data-testid={`private-release-${a.id}`}
                  onClick={() =>
                    setConfirmAction({
                      key: `release:${a.id}`,
                      message: m.releasePrivateConfirm(a.name),
                      run: () => runWrite(`release:${a.id}`, () => call('private-release', { id: a.id }))
                    })
                  }
                >
                  {m.releasePrivate}: {a.name}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {tab === 'groups' && (
        <div id="manage-bots-body" class="pixel-manage-panel__body" data-testid="manage-groups-list">
          <div class="pixel-manage-panel__toolbar">
            <button type="button" disabled={readOnly} data-testid="new-group-btn" onClick={openNewRoomForm}>
              {m.newGroup}
            </button>
          </div>

          {roomFormOpen && (
            <div class="pixel-manage-panel__form" data-testid="group-form">
              <label>
                {m.nameLabel}
                <input value={roomName} onInput={(e) => setRoomName((e.target as HTMLInputElement).value)} data-testid="group-name-input" />
              </label>
              <fieldset>
                <legend>{m.membersLabel}</legend>
                {bots.map((b) => (
                  <label key={b.id}>
                    <input
                      type="checkbox"
                      checked={roomMembers.includes(b.id)}
                      onChange={(e) => {
                        const checked = (e.target as HTMLInputElement).checked
                        setRoomMembers((prev) => (checked ? [...prev, b.id] : prev.filter((id) => id !== b.id)))
                      }}
                      data-testid={`group-member-${b.id}`}
                    />
                    <span class="pixel-manage-panel__member-name">{b.name}</span>
                  </label>
                ))}
              </fieldset>
              <label>
                {m.adminLabel}
                <select value={roomAdmin} onChange={(e) => setRoomAdmin((e.target as HTMLSelectElement).value)} data-testid="group-admin-select">
                  <option value="">{m.noAdmin}</option>
                  {roomMembers.map((id) => (
                    <option key={id} value={id}>
                      {bots.find((b) => b.id === id)?.name ?? id}
                    </option>
                  ))}
                </select>
              </label>
              {editingRoomId !== null && (
                <>
                  <label>
                    {m.modeLabel}
                    <select value={roomMode} onChange={(e) => setRoomMode((e.target as HTMLSelectElement).value as 'admin' | 'everyone')} data-testid="group-mode-select">
                      <option value="admin">{m.modeAdmin}</option>
                      <option value="everyone">{m.modeEveryone}</option>
                    </select>
                  </label>
                  <label>
                    {m.noticeLabel}
                    <textarea value={roomNotice} onInput={(e) => setRoomNotice((e.target as HTMLTextAreaElement).value)} data-testid="group-notice-input" />
                  </label>
                  <label>
                    {m.workDirLabel}
                    <input value={roomWorkDir} onInput={(e) => setRoomWorkDir((e.target as HTMLInputElement).value)} data-testid="group-workdir-input" />
                  </label>
                </>
              )}
              <div class="pixel-manage-panel__form-actions">
                <button
                  type="button"
                  disabled={readOnly || inFlight.has(editingRoomId ? `update-room:${editingRoomId}` : 'create-room')}
                  data-testid="group-form-submit"
                  onClick={() => void submitRoomForm()}
                >
                  {editingRoomId === null ? m.create : m.save}
                </button>
                <button type="button" onClick={() => setRoomFormOpen(false)} data-testid="group-form-cancel">
                  {m.cancel}
                </button>
              </div>
            </div>
          )}

          <ul class="pixel-manage-panel__items">
            {rooms.map((room) => {
              const effMode = effectiveRoomMode(room.mode, room.admin, botIds)
              return (
                <li key={room.id} data-testid={`group-row-${room.id}`}>
                  <span class="pixel-manage-panel__item-name">
                    {room.name} ({effMode === 'admin' ? m.modeAdmin : m.modeEveryone})
                  </span>
                  <div class="pixel-manage-panel__item-actions">
                    <button type="button" disabled={readOnly} data-testid={`group-edit-${room.id}`} onClick={() => openEditRoomForm(room)}>
                      {m.editGroup}
                    </button>
                    {supportsRoomAvatars && (
                      <button
                        type="button"
                        disabled={readOnly || inFlight.has(`clear-room-avatar:${room.id}`)}
                        data-testid={`group-clear-avatar-${room.id}`}
                        onClick={() => void runWrite(`clear-room-avatar:${room.id}`, () => call('update-room', { id: room.id, avatar: null }))}
                      >
                        {m.clearAvatar}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={readOnly}
                      data-testid={`group-delete-${room.id}`}
                      onClick={() =>
                        setConfirmAction({
                          key: `delete-room:${room.id}`,
                          message: m.deleteGroupConfirm(room.name),
                          run: () => runWrite(`delete-room:${room.id}`, () => call('delete-room', { id: room.id }))
                        })
                      }
                    >
                      {m.deleteGroup}
                    </button>
                  </div>
                </li>
              )
            })}
          </ul>
        </div>
      )}

      {tab === 'avatars' && (
        <div id="manage-bots-body" class="pixel-manage-panel__body" data-testid="manage-avatars-view">
          <div class="pixel-manage-panel__toolbar">
            <label class="pixel-manage-panel__upload">
              {m.avatarImport}
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                disabled={readOnly}
                data-testid="avatar-file-input"
                onChange={(e) => {
                  const input = e.target as HTMLInputElement
                  void handleAvatarFileChange(input.files?.[0] ?? null)
                  input.value = ''
                }}
              />
            </label>
            <select value={selectedBotForAvatar} onChange={(e) => setSelectedBotForAvatar((e.target as HTMLSelectElement).value)} data-testid="avatar-target-bot">
              <option value="">{m.applyToBot}</option>
              {bots.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
            {supportsRoomAvatars && (
              <select value={selectedRoomForAvatar} onChange={(e) => setSelectedRoomForAvatar((e.target as HTMLSelectElement).value)} data-testid="avatar-target-group">
                <option value="">{m.applyToGroup}</option>
                {rooms.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            )}
          </div>

          {previewAvatarUrl && (
            <div class="pixel-manage-panel__avatar-preview" data-testid="avatar-preview">
              <img src={previewAvatarUrl} alt="" width={48} height={48} />
            </div>
          )}

          {avatars.length === 0 ? (
            <p data-testid="avatar-empty">{m.avatarEmpty}</p>
          ) : (
            <ul class="pixel-manage-panel__avatars">
              {avatars.map((item) => (
                <li key={item.id} data-testid={`avatar-item-${item.id}`}>
                  <img src={item.image} alt={item.name} width={40} height={40} />
                  <span>{item.name}</span>
                  {selectedBotForAvatar && (
                    <button
                      type="button"
                      disabled={readOnly}
                      data-testid={`avatar-apply-bot-${item.id}`}
                      onClick={() =>
                        void runWrite(`avatar-bot:${item.id}`, () => call('update-bot', { id: selectedBotForAvatar, avatar: { image: item.image } }), () => {
                          void handleReadAvatar('bot', selectedBotForAvatar)
                        })
                      }
                    >
                      {m.applyToBot}
                    </button>
                  )}
                  {supportsRoomAvatars && selectedRoomForAvatar && (
                    <button
                      type="button"
                      disabled={readOnly}
                      data-testid={`avatar-apply-group-${item.id}`}
                      onClick={() =>
                        void runWrite(`avatar-room:${item.id}`, () => call('update-room', { id: selectedRoomForAvatar, avatar: { image: item.image } }), () => {
                          void handleReadAvatar('room', selectedRoomForAvatar)
                        })
                      }
                    >
                      {m.applyToGroup}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={readOnly || inFlight.has(`avatar-del:${item.id}`)}
                    data-testid={`avatar-delete-${item.id}`}
                    onClick={() =>
                      setConfirmAction({
                        key: `avatar-del:${item.id}`,
                        message: m.deleteAvatarConfirm(item.name),
                        run: () =>
                          runWrite(`avatar-del:${item.id}`, () => call('avatar-delete', { id: item.id }), () => {
                            void loadAvatarLibrary()
                          })
                      })
                    }
                  >
                    {m.avatarDelete}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {tab === 'folders' && folderPicker === 'browse' && (
        <div id="manage-bots-body" class="pixel-manage-panel__body" data-testid="manage-folders-view">
          <div class="pixel-manage-panel__toolbar">
            <span data-testid="folder-current-path">{folderPath}</span>
            {folderParentPath && (
              <button type="button" data-testid="folder-parent-btn" onClick={() => void loadFolderList(folderParentPath)}>
                {m.folderParent}
              </button>
            )}
            <button type="button" data-testid="folder-refresh-btn" onClick={() => void loadFolderList(folderPath || undefined)}>
              {m.folderRefresh}
            </button>
            <label>
              <input
                type="checkbox"
                checked={showHiddenFolders}
                onChange={(e) => setShowHiddenFolders((e.target as HTMLInputElement).checked)}
                data-testid="folder-show-hidden"
              />
              {m.folderShowHidden}
            </label>
          </div>

          <div class="pixel-manage-panel__mkdir">
            <input
              value={newDirName}
              placeholder={m.folderNewDirPlaceholder}
              onInput={(e) => setNewDirName((e.target as HTMLInputElement).value)}
              data-testid="folder-mkdir-input"
            />
            <button
              type="button"
              disabled={readOnly || !folderPath || newDirName.trim() === '' || inFlight.has('folder-mkdir')}
              data-testid="folder-mkdir-btn"
              onClick={() =>
                void runWrite('folder-mkdir', () => call('folder-mkdir', { path: folderPath, name: newDirName.trim() }), () => {
                  setNewDirName('')
                  void loadFolderList(folderPath)
                })
              }
            >
              {m.folderNewDir}
            </button>
            <button
              type="button"
              disabled={!folderPath}
              data-testid="folder-select-btn"
              onClick={() => {
                setBotWorkDir(folderPath)
                setRoomWorkDir(folderPath)
              }}
            >
              {m.folderSelect}
            </button>
          </div>

          {visibleFolders.length === 0 ? (
            <p data-testid="folder-empty">{m.folderEmpty}</p>
          ) : (
            <ul class="pixel-manage-panel__items" data-testid="folder-entries">
              {visibleFolders.map((entry) => (
                <li key={entry.path}>
                  <button type="button" data-testid={`folder-entry-${entry.name}`} onClick={() => void loadFolderList(entry.path)}>
                    {entry.name}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  )
}
