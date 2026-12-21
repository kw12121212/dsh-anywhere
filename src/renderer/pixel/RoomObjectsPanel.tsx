// 像素办公室房间对象面板（electron-office-room-objects）：
// 白板任务看板（加备注、二次确认取消）、便签墙群待办（勾选明确 done 值、增删、清已完成）、
// 目标条与群进度（room-progress）、群公告与成员状态。任务进度只在房间内可见。
import { useEffect, useRef, useState } from 'preact/hooks'
import { FriendshipHearts, normalizeHearts } from './FriendshipHearts'
import { ROOM_OBJECTS_STRINGS, SHELL_STRINGS, STATUS_NAMES } from './i18n'
import { decodeRoomGoal, decodeRoomProgress, decodeRoomTasks, decodeRoomTodos, type RoomProgressRound } from './room-objects'
import type { Lang } from './status'
import { sanitizeCount, type FriendshipState } from './town-friendship'

export type RoomObjectTab = 'board' | 'todos' | 'goal' | 'members'

export interface RoomMemberInfo {
  readonly id: string
  readonly name: string
  readonly status: string
}

export interface RoomObjectsPanelProps {
  lang: Lang
  roomId: string
  roomRaw: Record<string, unknown>
  members: readonly RoomMemberInfo[]
  readOnly: boolean
  activeTab: RoomObjectTab
  onSelectTab(tab: RoomObjectTab): void
  onClose(): void
  onOpenBot(botId: string): void
  /**
   * 打开白板后要定位的任务 id（pixel-town-farm-map）：进行中或历史任务行滚到可视并获得焦点。
   * 可选；不传或找不到对应行时不动焦点，其它入口的行为不变。
   */
  focusTaskId?: string | null
  /**
   * 村民好感度（pixel-town-friendship）：当前主机账本按 Bot 推算的状态映射，成员页签的村民名片据此显示心数与两行计数。
   * 可选；不传或某位成员没有状态时，名片按 0 心与 0 计数显示，原成员按钮的行为与文字不变。
   */
  friendships?: ReadonlyMap<string, FriendshipState>
}

export function RoomObjectsPanel({
  lang,
  roomId,
  roomRaw,
  members,
  readOnly,
  activeTab,
  onSelectTab,
  onClose,
  onOpenBot,
  focusTaskId = null,
  friendships
}: RoomObjectsPanelProps): preact.JSX.Element {
  const s = ROOM_OBJECTS_STRINGS[lang]
  const todos = decodeRoomTodos(roomRaw.todos)
  const board = decodeRoomTasks(roomRaw.tasks)
  const goal = decodeRoomGoal(roomRaw.goal)
  const notice = typeof roomRaw.notice === 'string' && roomRaw.notice.trim().length > 0 ? roomRaw.notice.trim() : null

  const [newTodo, setNewTodo] = useState('')
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({})
  const [confirmCancelId, setConfirmCancelId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [progress, setProgress] = useState<readonly RoomProgressRound[]>([])
  const panelRef = useRef<HTMLElement>(null)

  useEffect(() => {
    if (activeTab !== 'goal') return
    const call = window.dshPixel?.call
    if (!call) return
    void call('room-progress', { roomId }).then((res) => {
      if (res.ok) setProgress(decodeRoomProgress(res.value))
    })
  }, [activeTab, roomId])

  // 定位任务行：只认白板页签里带 data-task-id 的行（进行中与历史都算）；按 id 逐个比对，不把任务 id 拼进选择器。
  const openCount = board.open.length
  const historyCount = board.history.length
  useEffect(() => {
    if (activeTab !== 'board' || focusTaskId === null || focusTaskId === undefined) return
    const rows = panelRef.current?.querySelectorAll('[data-task-id]') ?? []
    const row = Array.from(rows).find((item) => (item as HTMLElement).dataset.taskId === focusTaskId) as HTMLElement | undefined
    if (row === undefined) return
    row.scrollIntoView?.({ block: 'nearest' })
    row.focus({ preventScroll: true })
  }, [activeTab, focusTaskId, openCount, historyCount])

  const callWrite = async (endpoint: string, payload: Record<string, unknown>): Promise<boolean> => {
    const call = window.dshPixel?.call
    if (!call || readOnly) return false
    setError(null)
    const res = await call(endpoint, payload)
    if (!res.ok) {
      setError(res.error ?? res.reason ?? 'error')
      return false
    }
    return true
  }

  return (
    <section ref={panelRef} class="pixel-room-objects" data-testid="room-objects-panel" aria-label={s.boardTab}>
      <div class="pixel-room-objects__tabs" role="tablist">
        <button type="button" role="tab" aria-selected={activeTab === 'board'} onClick={() => onSelectTab('board')} data-testid="tab-board">
          {s.boardTab}
        </button>
        <button type="button" role="tab" aria-selected={activeTab === 'todos'} onClick={() => onSelectTab('todos')} data-testid="tab-todos">
          {s.todosTab}
        </button>
        <button type="button" role="tab" aria-selected={activeTab === 'goal'} onClick={() => onSelectTab('goal')} data-testid="tab-goal">
          {s.goalTab}
        </button>
        <button type="button" role="tab" aria-selected={activeTab === 'members'} onClick={() => onSelectTab('members')} data-testid="tab-members">
          {s.membersTab}
        </button>
        <button type="button" onClick={onClose} aria-label={s.closePanel} data-testid="room-objects-close">
          {s.closePanel}
        </button>
      </div>

      {error !== null && (
        <p class="pixel-room-objects__error" role="alert" data-testid="room-objects-error">
          {error}
        </p>
      )}

      {activeTab === 'board' && (
        <div data-testid="room-board-view">
          <h3>{s.openTasks}</h3>
          {board.open.length === 0 && <p>{s.noTasks}</p>}
          <ul>
            {board.open.map((task) => (
              <li key={task.id} data-testid="room-task-row" data-task-id={task.id} tabIndex={-1} class="pixel-room-objects__row">
                <div>
                  <strong>{task.goal}</strong> · {s.taskStatus[task.status] ?? task.status}
                  {task.progress && <span> ({task.progress})</span>}
                </div>
                {task.blockedCause && <div>{task.blockedCause}</div>}
                {task.latestNote && <div>{task.latestNote}</div>}
                <div>
                  <input
                    type="text"
                    disabled={readOnly}
                    placeholder={s.notePlaceholder}
                    aria-label={s.notePlaceholder}
                    value={noteDrafts[task.id] ?? ''}
                    onInput={(e) => setNoteDrafts((prev) => ({ ...prev, [task.id]: (e.target as HTMLInputElement).value }))}
                    data-testid={`task-note-input-${task.id}`}
                  />
                  <button
                    type="button"
                    disabled={readOnly || (noteDrafts[task.id] ?? '').trim().length === 0}
                    onClick={() => {
                      const text = (noteDrafts[task.id] ?? '').trim()
                      void callWrite('task-note', { roomId, id: task.id, text }).then((ok) => {
                        if (ok) setNoteDrafts((prev) => ({ ...prev, [task.id]: '' }))
                      })
                    }}
                    data-testid={`task-note-btn-${task.id}`}
                  >
                    {s.addNote}
                  </button>
                  {confirmCancelId === task.id ? (
                    <button
                      type="button"
                      disabled={readOnly}
                      onClick={() => {
                        setConfirmCancelId(null)
                        void callWrite('task-cancel', { roomId, id: task.id })
                      }}
                      data-testid={`task-cancel-confirm-${task.id}`}
                    >
                      {s.confirmCancel}
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={readOnly}
                      onClick={() => setConfirmCancelId(task.id)}
                      data-testid={`task-cancel-btn-${task.id}`}
                    >
                      {s.cancelTask}
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
          {board.history.length > 0 && (
            <>
              <h3>{s.historyTasks}</h3>
              <ul>
                {board.history.map((task) => (
                  <li key={task.id} data-testid="room-task-history-row" data-task-id={task.id} tabIndex={-1} class="pixel-room-objects__row">
                    {task.goal} · {s.taskStatus[task.status] ?? task.status}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}

      {activeTab === 'todos' && (
        <div data-testid="room-todos-view">
          <div>
            <input
              type="text"
              disabled={readOnly}
              placeholder={s.todoPlaceholder}
              aria-label={s.todoPlaceholder}
              value={newTodo}
              onInput={(e) => setNewTodo((e.target as HTMLInputElement).value)}
              data-testid="todo-add-input"
            />
            <button
              type="button"
              disabled={readOnly || newTodo.trim().length === 0}
              onClick={() => {
                const text = newTodo.trim()
                void callWrite('room-todo', { roomId, action: 'add', text }).then((ok) => {
                  if (ok) setNewTodo('')
                })
              }}
              data-testid="todo-add-btn"
            >
              {s.addTodo}
            </button>
            <button
              type="button"
              disabled={readOnly}
              onClick={() => void callWrite('room-todo', { roomId, action: 'clear' })}
              data-testid="todo-clear-btn"
            >
              {s.clearDone}
            </button>
          </div>
          {todos.length === 0 && <p>{s.noTodos}</p>}
          <ul>
            {todos.map((todo) => (
              <li key={todo.id} data-testid="room-todo-row">
                <label>
                  <input
                    type="checkbox"
                    checked={todo.done}
                    disabled={readOnly}
                    onChange={() => void callWrite('room-todo', { roomId, id: todo.id, done: !todo.done })}
                    data-testid={`todo-check-${todo.id}`}
                  />
                  <span>{todo.text}</span>
                </label>
                <button
                  type="button"
                  disabled={readOnly}
                  onClick={() => void callWrite('room-todo', { roomId, id: todo.id, action: 'remove' })}
                  data-testid={`todo-remove-${todo.id}`}
                >
                  {s.removeTodo}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {activeTab === 'goal' && (
        <div data-testid="room-goal-view">
          {goal === null ? (
            <p>{s.goalEmpty}</p>
          ) : (
            <div>
              <strong>{goal.title}</strong> ({goal.status})
              <ul>
                {goal.stages.map((st, idx) => (
                  <li key={`${st.title}-${idx}`}>
                    {st.title} · {st.status}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <h3>{s.progressTitle}</h3>
          {progress.length === 0 ? (
            <p>{s.progressEmpty}</p>
          ) : (
            <ul>
              {progress.map((r) => (
                <li key={r.callId}>
                  {r.callId} · {r.replyCount}
                </li>
              ))}
            </ul>
          )}
          <h3>{s.noticeTitle}</h3>
          <p>{notice ?? s.noticeEmpty}</p>
        </div>
      )}

      {activeTab === 'members' && (
        <ul data-testid="room-members-view">
          {members.map((m) => {
            const state = friendships?.get(m.id)
            const hearts = normalizeHearts(state?.hearts)
            return (
              <li key={m.id} data-testid="member-card" data-bot-id={m.id} data-hearts={hearts} class="pixel-member-card">
                <button type="button" onClick={() => onOpenBot(m.id)}>
                  {m.name} · {STATUS_NAMES[lang][m.status] ?? m.status}
                </button>
                {/* 村民名片（pixel-town-friendship）：心数与两行计数都是非交互的只读文本，数值来自本机推算；放在原按钮之外，按钮的行为与文字不变 */}
                <FriendshipHearts lang={lang} hearts={hearts} testId="member-hearts" />
                {/* 两行计数显示前经 sanitizeCount：负数、小数、NaN、无穷都按非负整数显示，与心数同一口径 */}
                <p data-testid="member-completed">{SHELL_STRINGS[lang].friendshipCompleted(sanitizeCount(state?.completed ?? 0))}</p>
                <p data-testid="member-interaction-days">{SHELL_STRINGS[lang].friendshipInteractionDays(sanitizeCount(state?.interactionDays ?? 0))}</p>
                <p data-testid="member-local-note">{SHELL_STRINGS[lang].growthLocalNote}</p>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
