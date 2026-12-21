// @vitest-environment happy-dom
import { render } from 'preact'
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest'
import { RoomObjectsPanel, type RoomObjectsPanelProps } from './RoomObjectsPanel'
import { friendshipOf, type FriendshipState } from './town-friendship'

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

describe('RoomObjectsPanel 村民名片（pixel-town-friendship）', () => {
  const stateOf = (completed: number, interactionDays: number): FriendshipState => friendshipOf({ byBot: { b1: { completed, interactionDays } } }, 'b1')
  const cards = (host: HTMLElement): HTMLElement[] => [...host.querySelectorAll<HTMLElement>('[data-testid="member-card"]')]
  const cardOf = (host: HTMLElement, botId: string): HTMLElement => {
    const found = cards(host).find((el) => el.dataset.botId === botId)
    if (found === undefined) throw new Error(`missing member-card ${botId}`)
    return found
  }
  const within = (root: ParentNode | null, testid: string): HTMLElement | null => root?.querySelector(`[data-testid="${testid}"]`) ?? null
  const focusables = (root: ParentNode | null): Element[] => [...(root?.querySelectorAll('button, a, input, select, textarea, [tabindex]') ?? [])]
  const mount = (props: Partial<RoomObjectsPanelProps>): { host: HTMLElement; onOpenBot: Mock<(botId: string) => void> } => {
    const onOpenBot = vi.fn<(botId: string) => void>()
    const host = document.createElement('div')
    document.body.appendChild(host)
    render(
      <RoomObjectsPanel
        lang="zh"
        roomId="r1"
        roomRaw={{}}
        members={[
          { id: 'b1', name: 'Bot 1', status: 'working' },
          { id: 'b2', name: 'Bot 2', status: 'idle' }
        ]}
        readOnly={false}
        activeTab="members"
        onSelectTab={vi.fn()}
        onClose={vi.fn()}
        onOpenBot={onOpenBot}
        {...props}
      />,
      host
    )
    return { host, onOpenBot }
  }

  it('成员页签的村民名片：心数（role=img、可读名称、n/10）、一起完成的任务与来往天数两行、本机推算说明；原成员按钮的文字与 onOpenBot 不变；映射里没有的成员按 0 心与 0 计数', async () => {
    // 20 个任务 × 2 点 + 3 个往来日 = 43 点 → 4 心
    const { host, onOpenBot } = mount({ friendships: new Map([['b1', stateOf(20, 3)]]) })
    await flush()
    expect(cards(host)).toHaveLength(2)
    const first = cardOf(host, 'b1')
    expect(first.className).toBe('pixel-member-card')
    expect(first.dataset.hearts).toBe('4')
    // 名片内的顺序：原按钮 → 心数 → 两行计数 → 说明
    expect([...first.children].map((el) => (el as HTMLElement).dataset.testid ?? el.tagName)).toEqual(['BUTTON', 'member-hearts', 'member-completed', 'member-interaction-days', 'member-local-note'])
    const hearts = within(first, 'member-hearts')
    expect(hearts?.tagName).toBe('SPAN')
    expect(hearts?.className).toBe('pixel-hearts')
    expect(hearts?.getAttribute('role')).toBe('img')
    expect(hearts?.getAttribute('aria-label')).toBe('好感度：4/10 颗心')
    expect(hearts?.dataset.hearts).toBe('4')
    expect(hearts?.textContent).toBe('4/10')
    expect(hearts?.querySelector('svg.pixel-icon[aria-hidden="true"]')).not.toBeNull()
    expect(hearts?.querySelector('.pixel-hearts__text')?.textContent).toBe('4/10')
    expect(within(first, 'member-completed')?.textContent).toBe('一起完成的任务：20')
    expect(within(first, 'member-interaction-days')?.textContent).toBe('来往天数：3')
    expect(within(first, 'member-local-note')?.textContent).toBe('数值来自本机推算')
    // 映射里没有 b2：按 0 心与 0 计数显示
    const second = cardOf(host, 'b2')
    expect(second.dataset.hearts).toBe('0')
    expect(within(second, 'member-hearts')?.textContent).toBe('0/10')
    expect(within(second, 'member-completed')?.textContent).toBe('一起完成的任务：0')
    expect(within(second, 'member-interaction-days')?.textContent).toBe('来往天数：0')
    expect(within(second, 'member-local-note')?.textContent).toBe('数值来自本机推算')
    // 原按钮：文字与行为不变；名片里只有它是可聚焦元素（心数、两行与说明都不可聚焦）
    const button = first.querySelector('button')
    expect(button?.textContent).toBe('Bot 1 · 工作中')
    expect(focusables(first)).toEqual([button])
    button?.click()
    expect(onOpenBot).toHaveBeenCalledTimes(1)
    expect(onOpenBot).toHaveBeenCalledWith('b1')
  })

  it('不传 friendships：名片照常渲染，全部按 0 心与 0 计数，说明行仍在，原按钮可用', async () => {
    const { host, onOpenBot } = mount({})
    await flush()
    expect(cards(host)).toHaveLength(2)
    for (const botId of ['b1', 'b2']) {
      const card = cardOf(host, botId)
      expect(card.dataset.hearts).toBe('0')
      expect(within(card, 'member-hearts')?.textContent).toBe('0/10')
      expect(within(card, 'member-hearts')?.getAttribute('aria-label')).toBe('好感度：0/10 颗心')
      expect(within(card, 'member-completed')?.textContent).toBe('一起完成的任务：0')
      expect(within(card, 'member-interaction-days')?.textContent).toBe('来往天数：0')
      expect(within(card, 'member-local-note')?.textContent).toBe('数值来自本机推算')
    }
    cardOf(host, 'b2').querySelector('button')?.click()
    expect(onOpenBot).toHaveBeenCalledWith('b2')
  })

  it('两行计数显示前经 sanitizeCount：负数、小数按非负整数显示（与心数同一口径），说明行不变', async () => {
    const { host } = mount({ friendships: new Map([['b1', { ...stateOf(20, 3), completed: -5, interactionDays: 2.9 }]]) })
    await flush()
    const card = cardOf(host, 'b1')
    expect(within(card, 'member-completed')?.textContent).toBe('一起完成的任务：0')
    expect(within(card, 'member-interaction-days')?.textContent).toBe('来往天数：2')
    expect(within(card, 'member-local-note')?.textContent).toBe('数值来自本机推算')
  })

  it('English：可读名称、n/10、两行与说明都是英文且无 CJK；心数越界或非整数时归一到 0..10，名片上的 data-hearts 与显示同口径', async () => {
    // 55 个任务 × 2 点 + 4 天 = 114 点 → 10 心（封顶）
    const full = stateOf(55, 4)
    const { host } = mount({
      lang: 'en',
      members: [
        { id: 'b1', name: 'Bot 1', status: 'working' },
        { id: 'over', name: 'Over', status: 'idle' },
        { id: 'under', name: 'Under', status: 'idle' },
        { id: 'frac', name: 'Frac', status: 'idle' }
      ],
      friendships: new Map([
        ['b1', full],
        ['over', { ...stateOf(0, 0), hearts: 12 }],
        ['under', { ...stateOf(0, 0), hearts: -3 }],
        ['frac', { ...stateOf(0, 0), hearts: 7.9 }]
      ])
    })
    await flush()
    const first = cardOf(host, 'b1')
    expect(first.dataset.hearts).toBe('10')
    expect(within(first, 'member-hearts')?.textContent).toBe('10/10')
    expect(within(first, 'member-hearts')?.getAttribute('aria-label')).toBe('Affection: 10/10 hearts')
    expect(within(first, 'member-completed')?.textContent).toBe('Tasks completed together: 55')
    expect(within(first, 'member-interaction-days')?.textContent).toBe('Days interacted: 4')
    expect(within(first, 'member-local-note')?.textContent).toBe('Figures are derived on this device')
    expect(first.querySelector('button')?.textContent).toBe('Bot 1 · Working')
    const shown = (botId: string): (string | null | undefined)[] => {
      const card = cardOf(host, botId)
      return [card.dataset.hearts, within(card, 'member-hearts')?.dataset.hearts, within(card, 'member-hearts')?.textContent]
    }
    expect(shown('over')).toEqual(['10', '10', '10/10']) // 超上限夹到 10
    expect(shown('under')).toEqual(['0', '0', '0/10']) // 负数按 0
    expect(shown('frac')).toEqual(['7', '7', '7/10']) // 向下取整
    const cjk = /[\u3400-\u9fff\uf900-\ufaff]/
    const view = within(host, 'room-members-view')
    expect(view?.textContent ?? '').not.toMatch(cjk)
    for (const el of view?.querySelectorAll('[aria-label]') ?? []) expect(el.getAttribute('aria-label') ?? '').not.toMatch(cjk)
  })
})
