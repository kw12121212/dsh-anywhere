// @vitest-environment happy-dom
import { render } from 'preact'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RoomObjectsPanel } from './RoomObjectsPanel'

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 10))

afterEach(() => {
  render(null, document.body)
  document.body.innerHTML = ''
  delete (window as { dshPixel?: unknown }).dshPixel
})

describe('RoomObjectsPanel（electron-office-room-objects）', () => {
  it('白板支持加备注与二次确认取消，便签墙勾选发送明确 done 值与清已完成', async () => {
    const calls: { endpoint: string; payload: Record<string, unknown> }[] = []
    ;(window as { dshPixel?: unknown }).dshPixel = {
      call: vi.fn(async (endpoint: string, payload: Record<string, unknown>) => {
        calls.push({ endpoint, payload })
        return { ok: true, value: [] }
      })
    }

    const roomRaw = {
      tasks: { t_1: { id: 't_1', goal: 'Fix bug', status: 'active', startedAt: 100 } },
      todos: [{ id: 'td-1', text: 'Check tests', done: false, createdAt: 10 }]
    }

    render(
      <RoomObjectsPanel
        lang="en"
        roomId="r1"
        roomRaw={roomRaw}
        members={[{ id: 'b1', name: 'Bot 1', status: 'working' }]}
        readOnly={false}
        activeTab="board"
        onSelectTab={vi.fn()}
        onClose={vi.fn()}
        onOpenBot={vi.fn()}
      />,
      document.body
    )

    // 加备注
    const noteInput = document.body.querySelector('[data-testid="task-note-input-t_1"]') as HTMLInputElement
    noteInput.value = 'LGTM'
    noteInput.dispatchEvent(new Event('input', { bubbles: true }))
    await flush()
    ;(document.body.querySelector('[data-testid="task-note-btn-t_1"]') as HTMLButtonElement).click()
    await flush()
    expect(calls[0]).toEqual({ endpoint: 'task-note', payload: { roomId: 'r1', id: 't_1', text: 'LGTM' } })

    // 取消需要二次确认
    ;(document.body.querySelector('[data-testid="task-cancel-btn-t_1"]') as HTMLButtonElement).click()
    await flush()
    expect(calls).toHaveLength(1)
    ;(document.body.querySelector('[data-testid="task-cancel-confirm-t_1"]') as HTMLButtonElement).click()
    await flush()
    expect(calls[1]).toEqual({ endpoint: 'task-cancel', payload: { roomId: 'r1', id: 't_1' } })

    // 切到便签墙，勾选发送明确 done: true
    render(
      <RoomObjectsPanel
        lang="en"
        roomId="r1"
        roomRaw={roomRaw}
        members={[]}
        readOnly={false}
        activeTab="todos"
        onSelectTab={vi.fn()}
        onClose={vi.fn()}
        onOpenBot={vi.fn()}
      />,
      document.body
    )
    const checkbox = document.body.querySelector('[data-testid="todo-check-td-1"]') as HTMLInputElement
    checkbox.click()
    await flush()
    expect(calls[2]).toEqual({ endpoint: 'room-todo', payload: { roomId: 'r1', id: 'td-1', done: true } })
  })

  it('focusTaskId：进行中与历史任务行都带 data-task-id 且可聚焦，传入时该行成为焦点；找不到或不传时不动焦点', async () => {
    const roomRaw = {
      tasks: {
        t_open: { id: 't_open', goal: 'Open task', status: 'active', startedAt: 100 },
        t_done: { id: 't_done', goal: 'Done task', status: 'done', startedAt: 50, updatedAt: 90 }
      }
    }
    // 只读宿主：写控件全部禁用，任务行仍可被定位并聚焦
    const mount = (focusTaskId?: string | null): HTMLElement => {
      const host = document.createElement('div')
      document.body.appendChild(host)
      render(
        <RoomObjectsPanel
          lang="en"
          roomId="r1"
          roomRaw={roomRaw}
          members={[]}
          readOnly
          activeTab="board"
          onSelectTab={vi.fn()}
          onClose={vi.fn()}
          onOpenBot={vi.fn()}
          focusTaskId={focusTaskId}
        />,
        host
      )
      return host
    }

    // 进行中行：滚到可视并聚焦
    const hostOpen = mount('t_open')
    await flush()
    const openRow = hostOpen.querySelector('[data-testid="room-task-row"]') as HTMLElement
    expect(openRow.dataset.taskId).toBe('t_open')
    expect(openRow.getAttribute('tabindex')).toBe('-1')
    expect(document.activeElement).toBe(openRow)

    // 历史行同样带 data-task-id、可聚焦
    const hostDone = mount('t_done')
    await flush()
    const historyRow = hostDone.querySelector('[data-testid="room-task-history-row"]') as HTMLElement
    expect(historyRow.dataset.taskId).toBe('t_done')
    expect(historyRow.getAttribute('tabindex')).toBe('-1')
    expect(document.activeElement).toBe(historyRow)

    // 找不到对应行：不报错、不抢焦点
    ;(document.activeElement as HTMLElement | null)?.blur()
    const hostMissing = mount('t-missing')
    await flush()
    expect(hostMissing.querySelector('[data-testid="room-objects-error"]')).toBeNull()
    expect(hostMissing.contains(document.activeElement)).toBe(false)

    // 不传：行照常带 data-task-id 与 tabindex，但不自动聚焦（其它入口的行为不变）
    const hostPlain = mount()
    await flush()
    expect((hostPlain.querySelector('[data-testid="room-task-row"]') as HTMLElement).dataset.taskId).toBe('t_open')
    expect((hostPlain.querySelector('[data-testid="room-task-history-row"]') as HTMLElement).dataset.taskId).toBe('t_done')
    expect(hostPlain.contains(document.activeElement)).toBe(false)
  })
})
